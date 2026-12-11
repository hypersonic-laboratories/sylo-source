// Run by `build:web` after `expo export`: shapes the exported index.html so the browser fetches the app while it is still reading the entry, and the entry does not
// wait for it.
//
//   node scripts/web-preload.mjs [dist/web]
//
// Expo's serializer puts every module that two async chunks share into `__common` and loads it with a script tag before the entry. With the app behind `import()`
// (src/boot/start.web.ts) that is nearly the whole app, and the entry, which draws the kept chat (src/boot/paint), would not run until it was in. So this takes
// the page's scripts other than Metro's runtime and the entry out of the page, names them in `<meta name="sylo-chunks">` (src/boot/chunks.ts brings them in, in order,
// before the first chunk the entry asks for), and adds, all in <head>:
//  - `<link rel="preload" as="script" fetchpriority="high">` for the page's own two scripts, Metro's runtime and the entry, ahead of every other hint (and
//    `fetchpriority="high"` on their tags), so the few kilobytes that draw the kept chat come before the megabytes of the app;
//  - `<link rel="preload" as="script">` for those scripts and for every chunk the entry chunk asks for with `import()` (its dependency map names them:
//    `"paths":{"<id>":"/_expo/static/js/web/<name>-<hash>.js"}`; today src/boot/app.ts). The loader adds a plain same-origin <script src> with no crossorigin
//    attribute, so the hints have none either and the browser uses the preloaded responses: the downloads run side by side with the entry, never after it.
// The crypto core's module gets a copy named by its contents, under /assets (kept for good), named in `<meta name="sylo-crypto">` (copy-crypto.mjs).
// The map's and the terminal's stylesheets leave <head> for `<meta name="sylo-sheets">`: each view adds its own when first drawn (src/boot/sheets.ts).
// Korean's and Spanish's catalog chunks are named in `<meta name="sylo-locales">`: the entry hints the one the app will show (src/boot/language.ts).
// No font hints: the three Inter files compete with the scripts for a phone's bandwidth, and the painted chat does not wait for them (web-boot-3/4 bench). No scripts in the
// page either: the loader adds them once the kept chat is drawn (src/boot/chunks.ts), and a page script cannot be held back.
// It stops the build when the page has no entry script, the entry asks for no chunk, or a file is missing, because a silent miss would put the waterfall back; and
// when the entry is over 64 KiB, because whatever came in with it is downloaded and run before the kept chat can be drawn.

import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { hashCryptoModule } from "./copy-crypto.mjs";
import { writeHeaders } from "./web-headers.mjs";

const SCRIPT_SRC = /<script\b[^>]*\bsrc="([^"]+)"[^>]*>/g;
/** The most the entry may weigh: the paint stage and the chunk loader, about 40 KB. A module of the app or a language catalog reaching it again is megabytes. */
const ENTRY_MAX_BYTES = 64 * 1024;
const RUNTIME = /\/__expo-metro-runtime-[0-9a-f]+\.js$/;
/** Stylesheets no first screen uses, which a view adds when it is first drawn (src/boot/sheets.ts): the map's and the terminal's. Expo names each `<name>-<hash>.css`. */
export const LATER_SHEETS = ["maplibre-gl", "xterm"];
const SHEET = /<link\b[^>]*\brel="stylesheet"[^>]*\bhref="(\/_expo\/static\/css\/([a-z0-9-]+?)-[0-9a-f]{32}\.css)"[^>]*>/g;

/** The page's script URLs, in document order. */
export function scriptSources(html) {
  return [...html.matchAll(SCRIPT_SRC)].map((match) => match[1]);
}

/** The chunks a bundle's code asks for with `import()`: the URLs in its `"paths"` maps. */
export function asyncChunks(bundle) {
  const urls = [];
  for (const map of bundle.matchAll(/"paths":\{([^}]*)\}/g)) {
    for (const url of map[1].matchAll(/:"(\/[^"]+\.js)"/g)) {
      if (!urls.includes(url[1])) {
        urls.push(url[1]);
      }
    }
  }
  return urls;
}

const escaped = (url) => url.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * `html` without the script tags for `first`, and with `<meta name="sylo-chunks">` naming them and the hints before `</head>`; one that is there already is not added
 * again. The page's own scripts (Metro's runtime, then the entry) are asked for first and at high priority, by a hint ahead of the others and on their tags: a
 * deferred script is Low and found after the head's hints, so at the same priority a server sends it after the shared chunk's megabytes, and the kept chat waits.
 */
export function addPreloads(html, { first = [], chunks }) {
  const have = (url) => html.includes(`rel="preload"`) && html.includes(`href="${url}"`);
  let out = html;
  for (const url of first) {
    out = out.replace(new RegExp(`<script\\b[^>]*\\bsrc="${escaped(url)}"[^>]*></script>`), "");
  }
  const own = scriptSources(out);
  for (const url of own) {
    out = out.replace(new RegExp(`<script\\b[^>]*\\bsrc="${escaped(url)}"[^>]*>`), (tag) =>
      tag.includes("fetchpriority=") ? tag : tag.replace(/^<script\b/, '<script fetchpriority="high"'),
    );
  }
  const ownLinks = own.filter((url) => !have(url)).map((url) => `<link rel="preload" as="script" href="${url}" fetchpriority="high">`);
  const meta = first.length > 0 && !out.includes('name="sylo-chunks"') ? [`<meta name="sylo-chunks" content="${first.join(",")}">`] : [];
  const links = [...first, ...chunks].filter((url) => !have(url)).map((url) => `<link rel="preload" as="script" href="${url}">`);
  if (ownLinks.length + meta.length + links.length === 0 && out === html) {
    return html;
  }
  if (!out.includes("</head>")) {
    throw new Error("web-preload: index.html has no </head>");
  }
  return out.replace("</head>", `${[...ownLinks, ...meta, ...links].join("")}</head>`);
}

/**
 * `html` without the <head> links (the sheet and its preload) of the sheets in `LATER_SHEETS`, named instead in `<meta name="sylo-sheets">` (`name=url`): a
 * stylesheet in <head> holds the page's first paint until it is in.
 */
export function holdSheets(html) {
  const held = [];
  let out = html;
  for (const [, url, name] of html.matchAll(SHEET)) {
    if (LATER_SHEETS.includes(name)) {
      held.push(`${name}=${url}`);
      out = out.replace(new RegExp(`<link\\b[^>]*\\bhref="${escaped(url)}"[^>]*>`, "g"), "");
    }
  }
  return held.length === 0 ? out : out.replace("</head>", `<meta name="sylo-sheets" content="${held.join(",")}"></head>`);
}

/** `html` with `<meta name="sylo-crypto">` naming where the crypto core's module is (src/core/device/crypto.ts reads it); as it is with no module, or one named. */
export function nameCryptoModule(html, path) {
  if (path === undefined || html.includes('name="sylo-crypto"')) {
    return html;
  }
  return html.replace("</head>", `<meta name="sylo-crypto" content="${path}"></head>`);
}

/** A language catalog's chunk (src/i18n/catalog-<language>.ts, fetched by src/i18n/catalogs.web.ts), as Expo names it. */
const LOCALE_CHUNK = /^catalog-(ko|es)-[0-9a-f]{32}\.js$/;

/** `html` with `<meta name="sylo-locales">` naming each language catalog's chunk in `dist` (`ko=<url>,es=<url>`); as it is when there are none. */
export function nameLocaleChunks(html, dist) {
  const dir = join(dist, "_expo/static/js/web");
  const named = existsSync(dir)
    ? readdirSync(dir)
        .map((file) => LOCALE_CHUNK.exec(file))
        .filter((match) => match !== null)
        .map((match) => `${match[1]}=/_expo/static/js/web/${match[0]}`)
        .sort()
    : [];
  if (named.length === 0 || html.includes('name="sylo-locales"')) {
    return html;
  }
  return html.replace("</head>", `<meta name="sylo-locales" content="${named.join(",")}"></head>`);
}

/** Reads the export in `dist`, returns what to preload. Throws when the export is not shaped as the split expects. */
export function plan(dist, html) {
  const scripts = scriptSources(html);
  const entry = scripts.at(-1);
  if (!entry) {
    throw new Error("web-preload: index.html loads no script");
  }
  const entryFile = join(dist, entry);
  if (!existsSync(entryFile)) {
    throw new Error(`web-preload: the entry ${entry} is not in ${dist}`);
  }
  const size = statSync(entryFile).size;
  if (size > ENTRY_MAX_BYTES) {
    throw new Error(
      `web-preload: the entry ${entry} is ${size} bytes, over its ${ENTRY_MAX_BYTES}: a static import brought more in (src/boot/entry-graph.guard.test.ts)`,
    );
  }
  const first = scripts.filter((url) => url !== entry && !RUNTIME.test(url));
  const chunks = asyncChunks(readFileSync(entryFile, "utf8")).filter((url) => !scripts.includes(url));
  if (chunks.length === 0) {
    throw new Error(`web-preload: the entry ${entry} asks for no chunk; the app is not split from it (src/boot/start.web.ts)`);
  }
  for (const url of [...first, ...chunks]) {
    if (!existsSync(join(dist, url))) {
      throw new Error(`web-preload: ${url} is named by the entry and missing from ${dist}`);
    }
  }
  return { first, chunks };
}

/** Adds the hints to `dist`/index.html in place; returns what was added. */
export function preloadExport(dist) {
  const file = join(dist, "index.html");
  const html = readFileSync(file, "utf8");
  const found = plan(dist, html);
  writeFileSync(file, addPreloads(holdSheets(nameLocaleChunks(nameCryptoModule(html, hashCryptoModule(dist)), dist)), found));
  return found;
}

if (import.meta.main) {
  const dist = resolve(process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), "../dist/web"));
  const { first, chunks } = preloadExport(dist);
  process.stdout.write(`web-preload: ${first.length} first chunk(s) and ${chunks.length} chunk(s) preloaded in ${join(dist, "index.html")}\n`);
  // The export's last step too, so no build is served with another deployment's policy: a production build's `_headers` (web-headers.mjs).
  // biome-ignore lint/style/noProcessEnv: the build's own settings, the ones the bundle is made with, name its deployment and its addresses.
  const settings = process.env;
  if (writeHeaders(dist, settings.EXPO_PUBLIC_SYLO_ENV, settings)) {
    process.stdout.write(`web-headers: ${join(dist, "_headers")} written for production\n`);
  }
}
