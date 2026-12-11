// The source of the app is scanned for what SPEC-4 deleted (C1, C4): no screen words or counts an import its own way outside the renderer (./status-view), and no
// code reads an id to find an import. Read as text, like the other guards on screens; comments and tests are not code.
import { describe, expect, test } from "vitest";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as {
  readFileSync(path: string | URL, encoding: "utf8"): string;
  readdirSync(path: string | URL, options: { withFileTypes: true }): { name: string; isDirectory(): boolean }[];
};

const ROOT = new URL("../../../", import.meta.url);

function sources(dir: URL = ROOT, out: { path: string; text: string }[] = []): { path: string; text: string }[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const next = new URL(entry.isDirectory() ? `${entry.name}/` : entry.name, dir);
    if (entry.isDirectory()) {
      if (entry.name !== "node_modules") sources(next, out);
    } else if (/\.tsx?$/u.test(entry.name) && !/\.(test|fixtures)\.tsx?$/u.test(entry.name)) {
      out.push({ path: next.pathname.slice(ROOT.pathname.length), text: fs.readFileSync(next, "utf8") });
    }
  }
  return out;
}

/** The code of a file: its comments dropped (a comment may say what it replaced). */
const codeOf = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//gu, "").replace(/(^|[^:"'`])\/\/.*$/gmu, "$1");

const ALL = sources();
/** The dev worlds draw stand-in statuses in the server's words: they are the server's, not the app's. */
const isDev = (path: string): boolean => /(^|\/)dev[-.][^/]*\.tsx?$/u.test(path);
const code = ALL.filter((each) => !isDev(each.path)).map((each) => ({ path: each.path, text: codeOf(each.text) }));
const where = (pattern: RegExp, skip: (path: string) => boolean = () => false): string[] =>
  code.filter((each) => !skip(each.path) && pattern.test(each.text)).map((each) => each.path);

const IMPORT_SCREENS = /^features\/(mepedia\/imports|mepedia\/sources|chat\/paste)\//u;

describe("no screen words or counts an import its own way (C1)", () => {
  test("the scan sees the app", () => {
    expect(code.length).toBeGreaterThan(500);
    expect(code.some((each) => each.path === "features/mepedia/imports/status-view.ts")).toBe(true);
  });

  const outside = (path: string): boolean => path === "features/mepedia/imports/status-view.ts";

  test.each([
    ["importStatus", /\bimportStatus\b/u],
    ["importBrought", /\bimportBrought\b/u],
    ["a count of the facts an import made", /factsMadeBy\([^)]*\)\.length/u],
    ["alreadyThere counted", /alreadyThere\([^)]*\)\.length/u],
  ])("%s is not built in the app", (_name, pattern) => {
    expect(where(pattern, outside)).toEqual([]);
  });

  test.each([
    // (a refusal says Remember is off, "isn’t keeping new facts": that is no import's count)
    ["new facts", /(?<!keeping )new facts?\b/u],
    ["Nothing new", /Nothing new/u],
    ["Imported part", /Imported part/u],
    ["No facts were kept", /No facts were kept/u],
    ["pages updated", /pages updated/u],
    ["Imported a paste", /Imported a paste/u],
    ["Stopped after", /Stopped after/u],
    ["Read part of it", /Read (part of it|as far as)/u],
  ])("the words %s are only the renderer's, in the screens of an import", (_name, pattern) => {
    expect(where(pattern, (path) => outside(path) || !IMPORT_SCREENS.test(path))).toEqual([]);
  });

  // SPEC-5 B1: the record shows facts and repeats; it counts no pages (Mepedia keeps its own count), and an older server's page members are not read
  test.each([
    ["new page", /new pages?\b/u],
    ["page updated", /pages? updated/u],
    ["pagesNew", /\bpagesNew\b/u],
    ["pagesUpdated", /\bpagesUpdated\b/u],
  ])("the record has no page count: %s is nowhere in the screens of an import", (_name, pattern) => {
    expect(where(pattern, (path) => !/^features\/mepedia\/imports\//u.test(path))).toEqual([]);
  });

  test("the files SPEC-4 deleted are gone", () => {
    const paths = ALL.map((each) => each.path);
    for (const gone of ["import-state.ts", "import-result.ts"]) expect(paths.filter((path) => path.endsWith(`/${gone}`))).toEqual([]);
  });
});

describe("no code reads an id to find an import (C4)", () => {
  test.each([
    ["startsWith(import-", /startsWith\(\s*["'`]import-/u],
    ["slice(IMPORT", /slice\(\s*IMPORT/u],
    ["IMPORT_RUN", /\bIMPORT_RUN\b/u],
    ["isImportEnd", /\bisImportEnd/u],
    ["runTag", /\brunTag\b/u],
    ["bubbleWay", /\bbubbleWay\b/u],
    ["importWayOf", /\bimportWayOf\b/u],
    ["importEndedMessageId", /\bimportEndedMessageId\b/u],
    ["beatMessageId", /\bbeatMessageId\b/u],
    ["import-message-ids", /import-message-ids/u],
    ["useAskAfterImportRuns", /\buseAskAfterImportRuns\b/u],
  ])("%s is not in the app", (_name, pattern) => {
    expect(where(pattern)).toEqual([]);
  });
});
