// biome-ignore-all lint/security/noSecrets: made-up lines that spell the mark in each way a reader could name it.
// SPEC-3B-REVISED v3.11 G2, closed by v3.12. The address a page was written with, and the tab lines of `tabs_list`, are read once, by `readObservation`, `currentTab` and `readTabLines` in the
// protocol package, which take the sign-in mark off and tell it as `signInMark`. This scans the non-test sources that could grow a second reader (`*.fixture.ts` included) and fails when
// one of them names the mark, holds its characters, names `TAB_LINE`, reads a `(this one)` (either spelling), or builds a reader of a look's `URL: ` line. The only files it lets by are
// the four writers of those lines, in a fixed list that no one extends without a spec: a diff to that list is a BLOCK.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../../..");
const SCANNED = ["apps/edge/src", "packages/cli/src", "apps/browser/src"];

// The files that WRITE the look's and the tab list's lines. None of them may parse.
const WRITERS = [
  "apps/browser/src/broker/observation.ts",
  "apps/edge/src/box/chrome-window-stand-in.ts",
  "apps/edge/src/box/test-signin.ts",
  "apps/edge/src/box/fake-box.fixture.ts",
];
// The same list as a literal the guard is held against: a file added to or taken from `WRITERS` turns this red.
const PINNED_WRITERS = [
  "apps/browser/src/broker/observation.ts",
  "apps/edge/src/box/chrome-window-stand-in.ts",
  "apps/edge/src/box/test-signin.ts",
  "apps/edge/src/box/fake-box.fixture.ts",
];

function sources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      return entry.name === "node_modules" ? [] : sources(path);
    }
    return /\.(?:ts|tsx)$/u.test(entry.name) && !/\.test\.tsx?$/u.test(entry.name) ? [path] : [];
  });
}

const COMMENT = /^\s*(?:\/\/|\/\*|\*)/u;
const MARK_NAME = /\bSIGN_IN_MARK\b/u;
// the mark's two characters, written literally, as an escape or by code
const MARK_CHARACTERS = /……|\\u\{?2026\}?|fromCharCode\(\s*8230|fromCodePoint\(\s*8230|\\u\{?0*2026/u;
const TAB_LINE_NAME = /TAB_LINE/u;
const THIS_ONE = /\\*\(this one\\*\)/u;
const LOOK_LINE = /URL: /u;
// something that reads a string (a regexp, a search, a cut)
const READS =
  /RegExp|\.match\(|\.matchAll\(|\.exec\(|\.test\(|startsWith\(|endsWith\(|includes\(|indexOf\(|split\(|replace(?:All)?\(|slice\(|after\(|\/[^/\s][^/]*\/[dgimsuvy]*\s*[.,;)]/u;

// Whether one line of code reads the mark or a line format. A writer may name what it writes, but may not read it.
function offending(line: string, writer: boolean): boolean {
  if (COMMENT.test(line)) {
    return false;
  }
  // a template that writes a line (`URL: ${url}`) is a writer; a regexp or a search over one is a reader
  const readsLook = LOOK_LINE.test(line) && READS.test(line) && !line.includes("${");
  const readsTab = THIS_ONE.test(line) && READS.test(line);
  if (writer) {
    return readsLook || readsTab;
  }
  return MARK_NAME.test(line) || MARK_CHARACTERS.test(line) || TAB_LINE_NAME.test(line) || readsLook || readsTab;
}

/** Each line of the scanned sources that reads the mark or the look's and the tab list's line formats, as `file:line`. */
export function offences(files: ReadonlyArray<{ readonly name: string; readonly text: string }>, writers: readonly string[] = WRITERS): string[] {
  return files.flatMap(({ name, text }) =>
    text.split("\n").flatMap((line, index) => (offending(line, writers.includes(name)) ? [`${name}:${index + 1}`] : [])),
  );
}

describe("the sign-in mark is read in one place (G2)", () => {
  const files = SCANNED.flatMap((directory) => sources(join(ROOT, directory))).map((path) => ({
    name: relative(ROOT, path),
    text: readFileSync(path, "utf8"),
  }));

  it("scans the sources it names, the fixtures among them, and the four writers exist", () => {
    expect(files.length).toBeGreaterThan(300);
    const names = files.map((file) => file.name);
    expect(names).toEqual(expect.arrayContaining(["apps/edge/src/box/browser-tasks.ts", "apps/browser/src/broker/observation.ts", ...PINNED_WRITERS]));
    expect(names.some((name) => name.endsWith(".fixture.ts") && !PINNED_WRITERS.includes(name))).toBe(true);
  });

  it("the list of writers it lets by is the pinned literal of four, and none of them is a reader", () => {
    expect(WRITERS).toEqual(PINNED_WRITERS);
    expect(WRITERS).toHaveLength(4);
  });

  it("finds no mark name, no mark characters, no TAB_LINE, no reader of `(this one)` and no reader of a look's lines, outside the writers, and no parsing in a writer", () => {
    expect(offences(files)).toEqual([]);
  });

  // B17: each way of growing a second reader, or of widening the list, turns it red.
  const at = (text: string, name = "apps/edge/src/box/new-reader.ts") => offences([{ name, text }]);

  it("B17: turns red for a private regexp on `(this one)`", () => {
    expect(at('const line = /^ {2}t\\d+ \\(this one\\) "(.*)" (\\S+)$/u.exec(text);')).toHaveLength(1);
    expect(at('const current = text.split("\\n").find((each) => each.includes("(this one)"));')).toHaveLength(1);
  });

  it("B17: turns red for a regexp on the escaped `\\(this one\\)`, however it is split", () => {
    expect(at('const TAB = new RegExp("^ {2}(t[1-9][0-9]*)( \\\\(this one\\\\))? (.*)$");')).toHaveLength(1);
    expect(at("const current = /^ {2}t[1-9][0-9]* \\(this one\\) /.test(line);")).toHaveLength(1);
  });

  it("B17: turns red for a copy of TAB_LINE", () => {
    expect(at("const TAB_LINE = /^ {2}(t[1-9][0-9]*) (.*)$/;")).toHaveLength(1);
  });

  it("B17: turns red for a search of `URL: `, the mark's name, or its characters in any spelling", () => {
    expect(at('const url = text.split("\\n").find((each) => each.startsWith("URL: "));')).toHaveLength(1);
    expect(at('import { SIGN_IN_MARK } from "@sylo/protocol/box/identity-pages";')).toHaveLength(1);
    expect(at('const marked = url.endsWith("……");')).toHaveLength(1);
    expect(at('const marked = url.endsWith("\\u2026\\u2026");')).toHaveLength(1);
    expect(at("const marked = url.endsWith(String.fromCharCode(8230, 8230));")).toHaveLength(1);
  });

  it("B17: turns red for an extra entry in the list of writers, because the list is held to its literal", () => {
    const widened = [...WRITERS, "apps/edge/src/box/browser-tasks.ts"];
    expect(widened).not.toEqual(PINNED_WRITERS);
    // and the entry would let a reader by, which is what the pin is for
    expect(offences([{ name: "apps/edge/src/box/browser-tasks.ts", text: "const c = /\\(this one\\)/.test(line);" }], widened)).toHaveLength(1);
    expect(offences([{ name: "apps/edge/src/box/browser-tasks.ts", text: "const c = line.includes(SIGN_IN_MARK);" }], widened)).toEqual([]);
  });

  it("a writer may name what it writes but not read it; comments and a template that writes a line are no reader", () => {
    const writer = "apps/edge/src/box/test-signin.ts";
    expect(at(["const written = `URL: ", "{url}`;"].join("$"), writer)).toEqual([]);
    expect(at(['const tab = `  t1 (this one) "x" ', "{url}`;"].join("$"), writer)).toEqual([]);
    expect(at("const line = /^ {2}t\\d+ \\(this one\\) /.test(text);", writer)).toHaveLength(1);
    expect(at("// a look's `URL: ` line and a tab's `(this one)`, read once by readObservation")).toEqual([]);
    expect(at(["const written = `URL: ", "{url}`;"].join("$"))).toEqual([]);
  });
});
