import { serveStatic } from "hono/bun";
import config from "./zosite.json";
import { Hono } from "hono";
import { apiRoutes, loadApiRoutes } from "./routes/api";
import { writeError, clearError } from "./lib/errors";
import { createMetaInjector, loadSiteConfig, prepareTemplate } from "./lib/site-html";

const app = new Hono();

const ASSETS_DIR = process.env.SPACE_ASSETS_DIR || "./assets";
const RAW_HANDLE = process.env.VITE_HANDLE || "";

const { siteSettings, pagesMeta } = await loadSiteConfig();
const indexTemplate = prepareTemplate(await Bun.file("./dist/index.html").text(), siteSettings);
const injectMeta = createMetaInjector({ indexTemplate, siteSettings, pagesMeta, rawHandle: RAW_HANDLE });

await loadApiRoutes(writeError, clearError);

process.on("uncaughtException", (error) => {
  writeError("_server", "uncaught", error).catch(() => {});
});

process.on("unhandledRejection", (reason) => {
  writeError("_server", "uncaught", reason).catch(() => {});
});

app.onError(async (error, c) => {
  const route = c.req.path;
  await writeError(route, "runtime", error);
  return c.json({ error: `Internal server error` }, 500);
});

app.get("/api/_health", (c) => c.json({ status: "ok" }));

// Internal endpoint for client-side error reporting (React ErrorBoundary)
app.post("/api/_error", async (c) => {
  try {
    const body = await c.req.json();
    const { route, error, stack } = body;
    if (route && error) {
      await writeError(route, "runtime", { message: error, stack });
    }
    return c.json({ ok: true });
  } catch (e) {
    console.error("[_error] Malformed error report:", e);
    return c.json({ ok: false }, 400);
  }
});

for (const [path, routeConfig] of Object.entries(apiRoutes)) {
  app.all(path, async (c) => {
    try {
      const response = await routeConfig.handler(c);
      await clearError(path);
      return response;
    } catch (error) {
      await writeError(path, "runtime", error);
      return c.json({ error: `Route ${path} encountered an error` }, 500);
    }
  });
}

app.get("/robots.txt", (c) => {
  const body = siteSettings.robots_txt || "User-agent: *\nAllow: /\n";
  return c.text(body);
});

app.use("/assets/*", serveStatic({ root: "./dist" }));

app.use("/assets/*", async (c, next) => {
  try {
    const staticFile = Bun.file(`${ASSETS_DIR}${c.req.path}`);
    if (await staticFile.exists()) {
      const stat = await staticFile.stat();
      if (stat && !stat.isDirectory()) {
        return new Response(staticFile.stream(), {
          headers: {
            "Content-Type": staticFile.type,
            "Content-Length": String(staticFile.size),
          },
        });
      }
    }
  } catch {}
  return next();
});

app.get("/favicon.ico", (c) => {
  const target = siteSettings.favicon_url || "/favicon.svg";
  return c.redirect(target, 302);
});

app.use(async (c, next) => {
  if (c.req.method !== "GET" && c.req.method !== "HEAD") return next();

  const path = c.req.path;
  if (path.startsWith("/api/") || path.startsWith("/assets/")) return next();

  // Check agent-uploaded static files first (e.g., /images/logo.png)
  try {
    const staticFile = Bun.file(`${ASSETS_DIR}${path}`);
    if (await staticFile.exists()) {
      const stat = await staticFile.stat();
      if (stat && !stat.isDirectory()) {
        await clearError(path);
        return new Response(staticFile.stream(), {
          headers: {
            "Content-Type": staticFile.type,
            "Content-Length": String(staticFile.size),
          },
        });
      }
    }
  } catch (error) {
    await writeError(path, "asset", error);
    return c.notFound();
  }

  // Then check dist (Vite built files)
  try {
    const file = Bun.file(`./dist${path}`);
    if (await file.exists()) {
      const stat = await file.stat();
      if (stat && !stat.isDirectory()) {
        return new Response(file);
      }
    }
  } catch (error) {
    await writeError(path, "asset", error);
  }

  // If path looks like a static asset but wasn't found, return 404
  if (
    /\.(png|jpe?g|gif|webp|svg|ico|woff2?|ttf|eot|mp[34]|webm|pdf)$/i.test(path)
  ) {
    return c.notFound();
  }

  // SPA fallback with server-side meta injection
  return c.html(injectMeta(path));
});

const port = process.env.PORT
  ? parseInt(process.env.PORT, 10)
  : (config.publish?.published_port ?? config.local_port);

export default { fetch: app.fetch, port, idleTimeout: 255 };
