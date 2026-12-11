import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// A shortcut's label says ⌘ on a Mac and Ctrl elsewhere (nav/shortcuts.ts `MOD`, `chord`): the keys work with either, so a label written with ⌘ or ⇧ tells a
// person on Windows or Linux a key their keyboard doesn't have. Only nav/shortcuts.ts writes the Mac's glyphs; two places read `MOD`'s own "⌘" to tell a Mac.
// Dev-only pages (`dev/`, devRoutes.ts) are not read. Comments are not text: this reads the source's strings, templates and JSX text.

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..", "src");
const GLYPHS = /[⌘⇧⌥⌃]/u;
const HOME = "nav/shortcuts.ts";
/** Where the app tells a Mac by the modifier's glyph itself: Look's shortcut line keeps its own `MOD`, and the sidebar's key handler compares with `MOD`. */
const READS_MOD = ["features/settings/words.ts: ⌘", "nav/sylonav/SyloNav.web.tsx: ⌘"];

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === "dev" || entry.name === "locales" ? [] : sources(path);
    }
    return /\.tsx?$/.test(entry.name) && !/\.test\./.test(entry.name) && entry.name !== "devRoutes.ts" ? [path] : [];
  });
}

/** Each string, template part and JSX text in a file that holds a modifier's glyph, as `file: text`. */
function glyphTexts(path: string): string[] {
  const source = readFileSync(path, "utf8");
  // most files hold no glyph at all, comments included: only those are parsed
  if (!GLYPHS.test(source)) {
    return [];
  }
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, path.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    const text =
      ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateLiteralToken(node) || ts.isJsxText(node) ? node.text : undefined;
    if (text !== undefined && GLYPHS.test(text)) {
      found.push(`${relative(SRC, path)}: ${text.trim()}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

describe("a shortcut's label", () => {
  // breaks if a label or tooltip writes ⌘ or ⇧ itself: it then shows on Windows and Linux too
  it("names a modifier only through nav/shortcuts.ts, so Windows and Linux read Ctrl and Shift", () => {
    const found = sources(SRC)
      .filter((path) => relative(SRC, path) !== HOME)
      .flatMap(glyphTexts);
    expect(found.sort()).toEqual(READS_MOD);
  });
});
