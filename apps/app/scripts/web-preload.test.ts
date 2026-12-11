// The post-export step that has the browser fetch the app's chunk at once, without the fonts. It runs on a fixture export shaped as `expo export -p web` writes one.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
// @ts-expect-error: a plain ES module the build also runs, with no declaration file.
import { addPreloads, asyncChunks, LATER_SHEETS, plan, preloadExport, scriptSources } from "./web-preload.mjs";

const JS = "/_expo/static/js/web";
const COMMON = `${JS}/__common-bb.js`;
const APP = `${JS}/app-0123456789abcdef0123456789abcdef.js`;
const ENTRY = `${JS}/index-fedcba9876543210fedcba9876543210.js`;
const FONT = "/assets/assets/fonts/inter-regular-web.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.woff2";
const RUNTIME = `${JS}/__expo-metro-runtime-aa.js`;
const XTERM = "/_expo/static/css/xterm-8a7c4e0dca731c11dbe6bdff98fb667c.css";
const MAP = "/_expo/static/css/maplibre-gl-251fdbfda84eb147f0a36795135ef43b.css";
// What Expo writes in <head> for a stylesheet a module imports: a preload and the sheet itself.
const SHEETS = `<link rel="preload" href="${XTERM}" as="style"><link rel="stylesheet" href="${XTERM}"><link rel="preload" href="${MAP}" as="style"><link rel="stylesheet" href="${MAP}">`;
/** The WebAssembly header: the crypto core's module as the fixture serves it. Its SHA-256 starts 93a44bbb96c751218e4c00d479e4c143. */
const WASM = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);

const INDEX = `<!doctype html><html lang="en"><head><meta charset="utf-8"/><title>Sylo</title><link rel="icon" href="/favicon.ico"/></head><body><div id="root"></div>
<script src="${JS}/__expo-metro-runtime-aa.js" defer></script><script src="${COMMON}" defer></script><script src="${ENTRY}" defer></script></body></html>`;
// What Metro writes where a module asks for a chunk: the dependency map names the file for the chunk's id.
const ENTRY_CODE = `__d(function(g,r,i,a,m,e,d){r(d[0])},1,[2,{"paths":{"2":"${APP}"}}]);__r(1);`;

const roots: string[] = [];
function exportOf(entryCode: string, { files = [COMMON, APP], index = INDEX } = {}): string {
  const dist = mkdtempSync(join(tmpdir(), "web-preload-"));
  roots.push(dist);
  mkdirSync(join(dist, JS), { recursive: true });
  mkdirSync(join(dist, "assets/assets/fonts"), { recursive: true });
  mkdirSync(join(dist, "_expo/static/css"), { recursive: true });
  writeFileSync(join(dist, "index.html"), index);
  writeFileSync(join(dist, ENTRY), entryCode);
  for (const file of files) {
    writeFileSync(join(dist, file), "x");
  }
  writeFileSync(join(dist, FONT), "x");
  return dist;
}
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe("web-preload", () => {
  it("lists the page's scripts in order and the chunks the entry asks for", () => {
    expect(scriptSources(INDEX)).toEqual([`${JS}/__expo-metro-runtime-aa.js`, COMMON, ENTRY]);
    expect(asyncChunks(ENTRY_CODE)).toEqual([APP]);
    expect(asyncChunks(`${ENTRY_CODE}${ENTRY_CODE}`)).toEqual([APP]);
    expect(asyncChunks("no chunks here")).toEqual([]);
  });

  it("takes the shared chunk's script tag out of the page, names it for the entry, and preloads it and the app chunk, and no font, before </head>", () => {
    const dist = exportOf(ENTRY_CODE);
    const added = preloadExport(dist);
    expect(added).toEqual({ first: [COMMON], chunks: [APP] });
    const html = readFileSync(join(dist, "index.html"), "utf8");
    // the page keeps Metro's runtime and the entry as scripts; the shared chunk is the entry's to load, in order, before the app
    expect(scriptSources(html)).toEqual([`${JS}/__expo-metro-runtime-aa.js`, ENTRY]);
    expect(html).toContain(`<meta name="sylo-chunks" content="${COMMON}">`);
    expect(html.indexOf(`href="${COMMON}"`)).toBeLessThan(html.indexOf(`href="${APP}"`));
    expect(html).toContain(`<link rel="preload" as="script" href="${COMMON}">`);
    expect(html).toContain(`<link rel="preload" as="script" href="${APP}">`);
    // fonts competing with the scripts for a phone's bandwidth lost more than they won
    expect(html).not.toContain('as="font"');
    expect(html).not.toContain(".woff2");
    expect(html.indexOf('rel="preload"')).toBeLessThan(html.indexOf("</head>"));
    // the script hint carries no crossorigin: Metro's loader adds a plain same-origin <script src>, so the hint must be the same kind of request
    expect(html.match(/<link rel="preload" as="script"[^>]*>/)?.[0]).not.toContain("crossorigin");
  });

  it("is idempotent", () => {
    const dist = exportOf(ENTRY_CODE);
    preloadExport(dist);
    const once = readFileSync(join(dist, "index.html"), "utf8");
    preloadExport(dist);
    expect(readFileSync(join(dist, "index.html"), "utf8")).toBe(once);
    expect(addPreloads(once, { first: [], chunks: [APP] })).toBe(once);
  });

  it("does not hint a chunk the page already loads as a script", () => {
    const dist = exportOf(`"paths":{"2":"${JS}/__common-bb.js"}`);
    expect(() => plan(dist, INDEX)).toThrow(/asks for no chunk/);
  });

  // breaks when the entry carries the app's modules or the language catalogs again: the painted chat waits for every byte of it, and a catalog changes each deploy
  it("stops the build when the entry is over 64 KiB", () => {
    const sized = (bytes: number) => ENTRY_CODE + " ".repeat(bytes - ENTRY_CODE.length);
    expect(() => plan(exportOf(sized(70_000)), INDEX)).toThrow(/70000 bytes/);
    expect(plan(exportOf(sized(60_000)), INDEX)).toEqual({ first: [COMMON], chunks: [APP] });
  });

  // breaks when the entry is asked for after the preloads at their priority (a deferred script is Low): it then comes after the shared chunk's megabytes
  it("has the browser fetch Metro's runtime and the entry first and at high priority, then the chunks it preloads", () => {
    const dist = exportOf(ENTRY_CODE);
    preloadExport(dist);
    const html = readFileSync(join(dist, "index.html"), "utf8");
    const runtimeHint = html.indexOf(`<link rel="preload" as="script" href="${RUNTIME}" fetchpriority="high">`);
    const entryHint = html.indexOf(`<link rel="preload" as="script" href="${ENTRY}" fetchpriority="high">`);
    expect(runtimeHint).toBeGreaterThan(-1);
    expect(entryHint).toBeGreaterThan(runtimeHint);
    expect(html.indexOf(`<link rel="preload" as="script" href="${COMMON}">`)).toBeGreaterThan(entryHint);
    expect(entryHint).toBeLessThan(html.indexOf("</head>"));
    // the page's own tags ask at the same priority, so the browser takes the hinted response for them
    for (const url of [RUNTIME, ENTRY]) {
      expect(html.match(new RegExp(`<script\\b[^>]*\\bsrc="${url}"[^>]*>`))?.[0]).toContain('fetchpriority="high"');
    }
  });

  // breaks when the map's and the terminal's sheets stay in <head>: a stylesheet there holds the page's first paint until it is in, and neither is on the first screen
  it("takes the map's and the terminal's sheets out of <head>, and names them for the views that load them", () => {
    const dist = exportOf(ENTRY_CODE, { index: INDEX.replace("</head>", `${SHEETS}</head>`), files: [COMMON, APP, XTERM, MAP] });
    preloadExport(dist);
    const html = readFileSync(join(dist, "index.html"), "utf8");
    expect(html).not.toContain('rel="stylesheet"');
    expect(html).not.toContain('as="style"');
    expect(html).toContain(`<meta name="sylo-sheets" content="xterm=${XTERM},maplibre-gl=${MAP}">`);
  });

  // breaks when a sheet is held back from <head> and the view that imports it doesn't add it: the map or the terminal drawn unstyled
  it("holds back only sheets whose view adds them itself when first drawn", () => {
    const src = join(import.meta.dirname, "../src");
    const sources = (readdirSync(src, { recursive: true }) as string[]).filter((path) => /\.tsx?$/.test(path) && !/\.test\.tsx?$/.test(path));
    for (const name of LATER_SHEETS as string[]) {
      const importers = sources.filter((path) => new RegExp(`^import "[^"]*/${name}\\.css";$`, "m").test(readFileSync(join(src, path), "utf8")));
      expect(importers.length, name).toBeGreaterThan(0);
      for (const path of importers) {
        expect(readFileSync(join(src, path), "utf8"), path).toContain(`sheet("${name}")`);
      }
    }
  });

  // breaks when the crypto core's module keeps one fixed name: it can't be kept for good, so each load asks the server for it again
  it("names the crypto core's module by its contents, where the build's files are kept for good, tells the page that name, and keeps the plain one", () => {
    const dist = exportOf(ENTRY_CODE);
    writeFileSync(join(dist, "sylo_crypto.wasm"), WASM);
    preloadExport(dist);
    const named = "/assets/crypto/sylo_crypto-93a44bbb96c751218e4c00d479e4c143.wasm";
    expect(readFileSync(join(dist, "index.html"), "utf8")).toContain(`<meta name="sylo-crypto" content="${named}">`);
    expect(new Uint8Array(readFileSync(join(dist, named)))).toEqual(WASM);
    // breaks when the plain name goes: a tab left open across a deploy, and the dev server's fallback, still ask for /sylo_crypto.wasm
    expect(new Uint8Array(readFileSync(join(dist, "sylo_crypto.wasm")))).toEqual(WASM);
    // a build without the module (no crypto core built) names none
    const bare = exportOf(ENTRY_CODE);
    preloadExport(bare);
    expect(readFileSync(join(bare, "index.html"), "utf8")).not.toContain("sylo-crypto");
  });

  it("names Korean's and Spanish's catalog chunks for the entry's language hint, and nothing in a build without them", () => {
    const ko = `${JS}/catalog-ko-0123456789abcdef0123456789abcdef.js`;
    const es = `${JS}/catalog-es-fedcba9876543210fedcba9876543210.js`;
    const dist = exportOf(ENTRY_CODE, { files: [COMMON, APP, ko, es] });
    preloadExport(dist);
    const html = readFileSync(join(dist, "index.html"), "utf8");
    expect(html).toContain(`<meta name="sylo-locales" content="es=${es},ko=${ko}">`);
    // the page hints only the one the app will show (src/boot/language.ts), never both
    expect(html).not.toContain(`rel="preload" as="script" href="${ko}"`);
    const bare = exportOf(ENTRY_CODE);
    preloadExport(bare);
    expect(readFileSync(join(bare, "index.html"), "utf8")).not.toContain("sylo-locales");
  });

  it("stops the build when the app is not split from the entry, or a file is missing", () => {
    expect(() => plan(exportOf("__r(1);"), INDEX)).toThrow(/asks for no chunk/);
    expect(() => plan(exportOf(ENTRY_CODE, { files: [COMMON] }), INDEX)).toThrow(/missing/);
    expect(() => plan(exportOf(ENTRY_CODE, { files: [APP] }), INDEX)).toThrow(/missing/);
    expect(() => plan(exportOf(ENTRY_CODE), "<html><head></head><body></body></html>")).toThrow(/no script/);
  });
});
