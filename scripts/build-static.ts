// Turns the Vite build in dist/ into a site any static host can serve
// (used for Cloudflare Pages). Run after `vite build`: `bun run build:static`.
//
// What server.ts does on every request, this does once:
//   - writes one HTML file per page with its <title>, description and og tags
//   - writes sitemap.xml, robots.txt, ads.txt and the IndexNow key file
//   - copies assets/ (images, breeds-data.json) next to the build
// The only dynamic route, /api/rhyme-zone, lives in functions/api/.
import { cp, mkdir, readdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import breedsData from "../assets/breeds-data.json" with { type: "json" };
import { pageRoutes } from "../routes/pages/index";
import { apiRouteManifest } from "../routes/api/index";
import { createMetaInjector, loadSiteConfig, prepareTemplate } from "../lib/site-html";

const DIST = "./dist";
const CANONICAL_HOST = "www.tinytoolboxes.com";

const { siteSettings, pagesMeta } = await loadSiteConfig();
const rawTemplate = await Bun.file(join(DIST, "index.html")).text();
if (!rawTemplate.includes("__ZO_OG_TITLE__")) {
  throw new Error("dist/index.html is not a fresh Vite build. Run `bun run build` first.");
}

// Send visitors on any other tinytoolboxes.com host (pets., the bare domain)
// to the same page on www. Preview hosts such as *.pages.dev are left alone.
const hostRedirect = `<script>(function(l){var h=l.hostname;if(h!=="${CANONICAL_HOST}"&&/(^|\\.)tinytoolboxes\\.com$/.test(h)){l.replace("https://${CANONICAL_HOST}"+l.pathname+l.search+l.hash)}})(location)</script>`;
const template = prepareTemplate(rawTemplate, siteSettings).replace("<head>", `<head>\n    ${hostRedirect}`);
const injectMeta = createMetaInjector({ indexTemplate: template, siteSettings, pagesMeta, rawHandle: "" });

// Cloudflare Pages serves dist/foo.html at /foo (no trailing slash), which
// matches the canonical URLs. "/" is dist/index.html.
function fileFor(path: string): string {
  return path === "/" ? join(DIST, "index.html") : join(DIST, `${path.slice(1)}.html`);
}

const pagePaths = [
  ...Object.keys(pageRoutes).filter((p) => !p.includes(":")),
  ...Object.keys(breedsData as Record<string, unknown>).map((slug) => `/breed/${slug}`),
];
if (pageRoutes["/breed/:slug"] === undefined) {
  throw new Error("Expected a /breed/:slug route; check routes/pages/index.ts.");
}
const otherDynamic = Object.keys(pageRoutes).filter((p) => p.includes(":") && p !== "/breed/:slug");
if (otherDynamic.length) {
  throw new Error(`Don't know how to pre-render ${otherDynamic.join(", ")}. Add its URLs to scripts/build-static.ts.`);
}

for (const path of pagePaths) {
  const file = fileFor(path);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, injectMeta(path));
}

// Unknown URLs get a real 404 status. The app still loads and shows its 404 page.
await writeFile(
  join(DIST, "404.html"),
  injectMeta("/404").replace("</head>", '<meta name="robots" content="noindex" />\n</head>'),
);

// Plain-text routes that server.ts answers from routes/api/.
for (const [route, manifest] of Object.entries(apiRouteManifest)) {
  if (route.startsWith("/api/")) continue; // dynamic; see functions/api/
  const mod = await import(`../routes/api/${manifest.file}.ts`);
  const res: Response = await mod.default({});
  await writeFile(join(DIST, route.slice(1)), await res.text());
}

// Images and data that server.ts serves from assets/ at the site root.
for (const entry of await readdir("./assets")) {
  await cp(join("./assets", entry), join(DIST, entry), { recursive: true, force: false, errorOnExist: false });
}

await writeFile(join(DIST, "_redirects"), "/favicon.ico /favicon.svg 302\n");
await writeFile(
  join(DIST, "_headers"),
  // Vite's hashed bundles never change, so browsers can keep them for a year.
  "/assets/*\n  Cache-Control: public, max-age=31536000, immutable\n",
);

console.log(`build-static: wrote ${pagePaths.length} pages, 404.html and ${Object.keys(apiRouteManifest).length - 1} text files to ${DIST}/`);
