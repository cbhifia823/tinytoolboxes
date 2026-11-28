// Builds the HTML shell for a page: the built dist/index.html with the site
// settings applied and the per-page <title>/description/og tags filled in.
// Shared by server.ts (renders on each request) and scripts/build-static.ts
// (renders every route once at build time for static hosting).
import { escapeHtml, pathToTitle } from "./text";

export interface SiteSettings {
  site_title?: string;
  site_description?: string;
  site_url?: string;
  og_image_url?: string;
  favicon_url?: string;
  custom_head_html?: string;
  robots_txt?: string;
  noindex?: boolean;
  custom_404_route?: string;
  lang?: string;
  hide_handle_overlay?: boolean;
  hide_built_on_zo_badge?: boolean;
}

export interface PageMeta {
  page_title?: string | null;
  page_description?: string | null;
  page_og_image_url?: string | null;
  page_noindex?: "allow" | "block" | null;
}

export async function loadSiteConfig(): Promise<{ siteSettings: SiteSettings; pagesMeta: Record<string, PageMeta> }> {
  let siteSettings: SiteSettings = {};
  try {
    siteSettings = await Bun.file("./space-settings.json").json();
  } catch {
    // No settings file yet — all defaults
  }

  let pagesMeta: Record<string, PageMeta> = {};
  try {
    pagesMeta = await Bun.file("./pages-meta.json").json();
  } catch {
    // No per-page meta file yet — every page inherits space defaults
  }
  return { siteSettings, pagesMeta };
}

/** Apply the site-wide settings to the raw dist/index.html once. */
export function prepareTemplate(template: string, siteSettings: SiteSettings): string {
  let indexTemplate = template;

  if (siteSettings.lang && siteSettings.lang !== "en") {
    indexTemplate = indexTemplate.replace(
      '<html lang="en">',
      `<html lang="${escapeHtml(siteSettings.lang)}">`,
    );
  }
  if (siteSettings.favicon_url) {
    indexTemplate = indexTemplate.replace(
      '<link rel="icon" type="image/svg+xml" href="/favicon.svg" />',
      `<link rel="icon" href="${escapeHtml(siteSettings.favicon_url)}" />`,
    );
  }
  if (siteSettings.custom_head_html) {
    indexTemplate = indexTemplate.replace(
      "</head>",
      `${siteSettings.custom_head_html}\n</head>`,
    );
  }

  const clientSettings = {
    ...(siteSettings.site_title && { site_title: siteSettings.site_title }),
    ...(siteSettings.site_description && {
      site_description: siteSettings.site_description,
    }),
    ...(siteSettings.og_image_url && { og_image_url: siteSettings.og_image_url }),
    ...(siteSettings.custom_404_route && {
      custom_404_route: siteSettings.custom_404_route,
    }),
    ...(siteSettings.hide_built_on_zo_badge && {
      hide_built_on_zo_badge: true,
    }),
  };
  if (Object.keys(clientSettings).length > 0) {
    indexTemplate = indexTemplate.replace(
      "</head>",
      `<script>window.__ZO_SITE_SETTINGS__=${JSON.stringify(clientSettings).replace(/</g, "\\u003c")}</script>\n</head>`,
    );
  }
  return indexTemplate;
}

const PLACEHOLDER_RE = /__ZO_OG_(TITLE|DESCRIPTION|IMAGE|URL)__/g;

export function createMetaInjector(opts: {
  indexTemplate: string;
  siteSettings: SiteSettings;
  pagesMeta: Record<string, PageMeta>;
  /** Zo Space handle (VITE_HANDLE). Empty when hosted elsewhere. */
  rawHandle: string;
}) {
  const { indexTemplate, siteSettings, pagesMeta } = opts;
  const RAW_HANDLE = opts.rawHandle;
  const HANDLE = RAW_HANDLE ? escapeHtml(RAW_HANDLE) : "";

  return function injectMeta(rawPath: string): string {
    const path = escapeHtml(rawPath);
    const isHome = rawPath === "/";
    const pageMeta = pagesMeta[rawPath];

    // Three-tier resolution: per-page override → space default → handle-derived auto.
    const overrideTitle = pageMeta?.page_title?.trim();
    const safeSpaceTitle = siteSettings.site_title
      ? escapeHtml(siteSettings.site_title)
      : undefined;
    const title = overrideTitle
      ? escapeHtml(overrideTitle)
      : safeSpaceTitle
        ? isHome
          ? safeSpaceTitle
          : `${escapeHtml(pathToTitle(rawPath))} — ${safeSpaceTitle}`
        : HANDLE
          ? isHome
            ? `${HANDLE} | Zo Space`
            : `${HANDLE}${path} | Zo Space`
          : isHome
            ? "Zo Space"
            : `${escapeHtml(pathToTitle(rawPath))} — Zo Space`;

    const overrideDescription = pageMeta?.page_description?.trim();
    const description = overrideDescription
      ? escapeHtml(overrideDescription)
      : siteSettings.site_description
        ? escapeHtml(siteSettings.site_description)
        : HANDLE
          ? isHome
            ? `Visit ${HANDLE}'s Zo Space.`
            : `Explore ${HANDLE}'s Zo Space page at ${path}.`
          : isHome
            ? "A Zo Space."
            : `Explore this Zo Space page at ${path}.`;

    const spaceOrigin = RAW_HANDLE
      ? `https://${RAW_HANDLE}.zo.space`
      : "https://zo.space";

    const canonicalOrigin = siteSettings.site_url || spaceOrigin;

    const ogBgUrl =
      pageMeta?.page_og_image_url || siteSettings.og_image_url || "";

    const spaceOgBase = `https://zo.computer/api/space-og?handle=${encodeURIComponent(RAW_HANDLE)}&path=${encodeURIComponent(rawPath)}`;
    const ogWithBg = ogBgUrl
      ? `${spaceOgBase}&bg=${encodeURIComponent(`${spaceOrigin}${ogBgUrl}`)}`
      : spaceOgBase;

    let ogImage: string;
    if (ogBgUrl && !RAW_HANDLE) {
      // Off Zo: link the image directly. Social sites need an absolute URL.
      ogImage = ogBgUrl.startsWith("/") ? `${canonicalOrigin}${ogBgUrl}` : ogBgUrl;
    } else {
      ogImage = ogWithBg;
    }
    const canonicalUrl = `${canonicalOrigin}${path}`;

    const values: Record<string, string> = {
      TITLE: title,
      DESCRIPTION: description,
      IMAGE: escapeHtml(ogImage),
      URL: canonicalUrl,
    };

    let html = indexTemplate.replace(
      PLACEHOLDER_RE,
      (_, key: string) => values[key]!,
    );

    // Per-page noindex overrides the space-wide setting in either direction.
    // 'block' → emit the tag; 'allow' → never emit it; absent → fall back to space.
    let noindex = siteSettings.noindex ?? false;
    if (pageMeta?.page_noindex === "block") noindex = true;
    else if (pageMeta?.page_noindex === "allow") noindex = false;
    if (noindex) {
      html = html.replace(
        "</head>",
        '<meta name="robots" content="noindex, nofollow" />\n</head>',
      );
    }

    return html;
  };
}
