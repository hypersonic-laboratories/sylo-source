/**
 * The Library is called Drive. Nothing a person reads in the client says "Library": not a title, a button, a hint, a spoken label, an empty state, a dev lab line
 * or a sample's path. The app id stays `library` (an id is never reused and the sidebar record stores it), so the id, a route folder, a perf mark or a glyph name
 * is an identifier, not a word, and a string with no space in it is never prose. This reads every string, template and bit of JSX text in src with TypeScript's
 * own parser (never a comment, never an import) and fails on the word where a person would read it.
 */
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../test-support/file-path";

// the app's tests have no Node types: the few calls this makes, typed here (as ui/list-place/list-place.guard.test.ts does)
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as {
  readdirSync(path: string): string[];
  readFileSync(path: string, encoding: "utf8"): string;
  statSync(path: string): { isDirectory(): boolean };
};
const SRC = filePathOf(new URL("../", import.meta.url)).replace(/\/$/, "");

function walk(dir: string): string[] {
  return fs.readdirSync(dir).flatMap((name: string) => {
    const path = `${dir}/${name}`;
    if (fs.statSync(path).isDirectory()) return name === "node_modules" || name === "locales" ? [] : walk(path);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

/** "Library" as a word a person reads; a lowercase one only inside a sentence (a string with a space), since `library-wide`, `photo_library` and `library/x` are names. */
const WORD = /\bLibrary\b/;
const PROSE_WORD = /\blibrary\b/;
const isWord = (text: string) => WORD.test(text) || (/\s/.test(text) && PROSE_WORD.test(text));

/** Every string a person can read in a file, with its line. Module specifiers are code, not copy. */
function readable(file: string): { line: number; text: string }[] {
  const source = ts.createSourceFile(
    file,
    fs.readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
    file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const found: { line: number; text: string }[] = [];
  const visit = (n: ts.Node) => {
    const text =
      (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) && !isModuleSpecifier(n)
        ? n.text
        : ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n) || ts.isJsxText(n)
          ? n.text
          : undefined;
    if (text !== undefined && isWord(text))
      found.push({ line: source.getLineAndCharacterOfPosition(n.getStart(source)).line + 1, text: text.replace(/\s+/g, " ").trim() });
    ts.forEachChild(n, visit);
  };
  visit(source);
  return found;
}

function isModuleSpecifier(n: ts.Node): boolean {
  const p = n.parent;
  return (
    ts.isImportDeclaration(p) ||
    ts.isExportDeclaration(p) ||
    ts.isExternalModuleReference(p) ||
    (ts.isCallExpression(p) && p.expression.kind === ts.SyntaxKind.ImportKeyword)
  );
}

/** The words that really are the word "library", each with the reason: a place on the phone, another product's screen, a folder of macOS, or a sample's content. */
const ALLOWED: readonly { file: string; includes: string; exact?: true; why: string }[] = [
  { file: "features/chat/cards/requests/FileCard.tsx", includes: "photo library", why: "the phone's own Photos library, which the picker opens" },
  { file: "features/hands/words.ts", includes: "your Library stay off limits", why: "macOS's own Library folder, which a Mac's host never opens" },
  { file: "features/mepedia/assistants.ts", includes: "Library → System files", why: "where the source app keeps its memory file: its screen, not ours" },
  { file: "features/mepedia/assistants.ts", includes: "from my Library", why: "the message the source app reads: its own Library is where it keeps the zip" },
  { file: "features/mepedia/deep/steps.ts", includes: "your Muse Library", why: "the source app's own name for where its export is" },
  { file: "ui/headlessChrome.ts", includes: "Library/Caches", why: "macOS's cache folder, a path" },
  { file: "features/calls/sample.ts", includes: "Toronto Public Library", why: "sample content: a place in a call" },
  { file: "features/chat/ui/samples.ts", includes: "Library book sale", why: "sample content: a table of events" },
  { file: "features/things/mock.ts", includes: "Library books returned", why: "sample content: a task" },
  { file: "features/mepedia/noted/dev-notes.ts", includes: "City library", why: "sample content: a place a note names" },
  { file: "features/mepedia/pages/dev-worlds.ts", includes: "City library", why: "sample content: a place a page names" },
  { file: "features/mepedia/tab/fixture.ts", includes: "Fairmount Library", why: "sample content: a place" },
  { file: "apps/code/fixture.ts", includes: "photo library script", why: "sample content: the title of a Remote thread about a script of the person's own" },
  { file: "features/chat/ui/reply-format-fixtures.ts", includes: "the courts' own library", why: "sample content: a reply about open-container law" },
  { file: "features/mepedia/tab/fixture.ts", includes: "Library", exact: true, why: "sample content: a kind of place in the sample's places" },
];

const hits = walk(SRC).flatMap((file) => readable(file).map((hit) => ({ file: file.slice(SRC.length + 1), ...hit })));
/** An entry lets through the strings of its file that contain its words, or, with `exact`, only the string that is those words. */
const matches = (a: (typeof ALLOWED)[number], hit: { file: string; text: string }) =>
  a.file === hit.file && (a.exact ? hit.text === a.includes : hit.text.includes(a.includes));
const allowedBy = (hit: { file: string; text: string }) => ALLOWED.find((a) => matches(a, hit));

describe("Drive is never called the Library", () => {
  it("finds the words it is looking for (the check can come back different)", () => {
    expect(isWord("Saved to your Library")).toBe(true);
    expect(isWord("Back to the library")).toBe(true);
    expect(isWord("library-wide")).toBe(false);
    expect(isWord("photo_library")).toBe(false);
    expect(isWord("library")).toBe(false);
    expect(hits.length).toBeGreaterThan(5);
    // an entry for one string does not let a stray sentence in the same file through
    expect(allowedBy({ file: "features/mepedia/tab/fixture.ts", text: "Saved to your Library" })).toBeUndefined();
    expect(allowedBy({ file: "features/mepedia/tab/fixture.ts", text: "Library" })).toBeDefined();
  });

  it("has no string, hint, label or JSX text that says Library, but the ones that are not our Drive", () => {
    expect(hits.filter((hit) => !allowedBy(hit)).map((hit) => `${hit.file}:${hit.line}: ${hit.text.slice(0, 90)}`)).toEqual([]);
  });

  it("keeps no allowance for a word that is gone", () => {
    expect(ALLOWED.filter((a) => !hits.some((hit) => matches(a, hit))).map((a) => `${a.file}: ${a.includes}`)).toEqual([]);
  });

  it("calls the tab, the app and the Plan screen's row Drive", () => {
    const text = (rel: string) => fs.readFileSync(`${SRC}/${rel}`, "utf8");
    expect(text("nav/tab-table.ts")).toMatch(/return t`Drive`/);
    expect(text("apps/registry.ts")).toMatch(/id: "library",\s*get name\(\) \{\s*return t`Drive`;/);
    expect(text("features/settings/PlanScreen.tsx")).toContain("title={t`Drive`}");
  });
});
