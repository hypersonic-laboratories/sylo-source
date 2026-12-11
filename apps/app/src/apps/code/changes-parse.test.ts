import { describe, expect, it } from "vitest";

import { changedFiles, parseNumstat, parsePorcelainV2, parseUnifiedDiff } from "./changes-parse";
import { foldRows, paint, splitAt, wordRanges } from "./diff-paint";

const STATUS = [
  "# branch.oid 1234567",
  "# branch.head lane/x",
  "# branch.upstream origin/lane/x",
  "# branch.ab +2 -1",
  "1 .M N... 100644 100644 100644 aaa bbb src/a file.ts",
  "1 A. N... 000000 100644 100644 000 ccc src/new.ts",
  "1 .D N... 100644 100644 000000 ddd ddd old.ts",
  "2 R. N... 100644 100644 100644 eee eee R100 src/moved.ts",
  "src/was.ts",
  "? notes.md",
  "? build/",
  "",
].join("\0");

describe("what git printed for Changes", () => {
  it("reads the branch, how far ahead and behind, and each change (paths with spaces, renames, untracked files, not folders)", () => {
    const { header, changes } = parsePorcelainV2(STATUS);
    expect(header).toEqual({ branch: "lane/x", ahead: 2, behind: 1 });
    expect(changes).toEqual([
      { path: "src/a file.ts", status: "modified", untracked: false },
      { path: "src/new.ts", status: "added", untracked: false },
      { path: "old.ts", status: "deleted", untracked: false },
      { path: "src/moved.ts", status: "renamed", untracked: false },
      { path: "notes.md", status: "added", untracked: true },
    ]);
  });

  it("says a detached head has no branch", () => {
    expect(parsePorcelainV2("# branch.head (detached)\0").header.branch).toBeNull();
  });

  it("reads the counts, a binary file's as none", () => {
    const counts = parseNumstat("3\t1\tsrc/a file.ts\0-\t-\tlogo.png\0");
    expect(counts.get("src/a file.ts")).toEqual({ added: 3, removed: 1, binary: false });
    expect(counts.get("logo.png")).toEqual({ added: null, removed: null, binary: true });
  });

  it("puts the status and the counts together, by path", () => {
    const { files } = changedFiles(STATUS, "3\t1\tsrc/a file.ts\0");
    expect(files.map((f) => f.path)).toEqual(["notes.md", "old.ts", "src/a file.ts", "src/moved.ts", "src/new.ts"]);
    expect(files.find((f) => f.path === "src/a file.ts")).toMatchObject({ added: 3, removed: 1 });
    expect(files.find((f) => f.path === "notes.md")).toMatchObject({ added: null, untracked: true });
  });

  it("numbers a unified diff's lines, leaving out its headers and notes", () => {
    const diff = ["diff --git a/x b/x", "--- a/x", "+++ b/x", "@@ -1,3 +1,3 @@", " one", "-two", "+TWO", " three", "\\ No newline at end of file"].join("\n");
    expect(parseUnifiedDiff(diff).lines).toEqual([
      { kind: "ctx", old: 1, new: 1, text: "one" },
      { kind: "del", old: 2, text: "two" },
      { kind: "add", new: 2, text: "TWO" },
      { kind: "ctx", old: 3, new: 3, text: "three" },
    ]);
  });

  it("says a binary diff is one, and cuts a long diff", () => {
    expect(parseUnifiedDiff("Binary files a/x and b/x differ").binary).toBe(true);
    const long = ["@@ -1,5 +1,5 @@", " a", " b", " c", " d", " e"].join("\n");
    expect(parseUnifiedDiff(long, 3)).toMatchObject({ truncated: true, lines: { length: 3 } });
  });
});

describe("the diff as drawn", () => {
  const ctx = (n: number) => Array.from({ length: n }, (_, i) => ({ kind: "ctx" as const, old: i + 1, new: i + 1, text: `line ${i + 1}` }));

  it("folds a long run of unchanged lines, keeping three around each change, and opens it when asked", () => {
    const lines = [...ctx(10), { kind: "add" as const, new: 11, text: "new" }, ...ctx(10)];
    const rows = foldRows(lines, new Set());
    expect(rows[0]).toEqual({ kind: "fold", from: 0, to: 7 });
    expect(rows.filter((r) => r.kind === "line")).toHaveLength(7);
    expect(rows.at(-1)).toEqual({ kind: "fold", from: 14, to: 21 });
    expect(foldRows(lines, new Set([0])).filter((r) => r.kind === "fold")).toHaveLength(1);
  });

  it("shows a short run rather than folding it", () => {
    expect(foldRows([...ctx(3), { kind: "del", old: 4, text: "x" }], new Set()).every((r) => r.kind === "line")).toBe(true);
  });

  it("marks the word that changed in a changed line", () => {
    const ranges = wordRanges([
      { kind: "del", old: 1, text: "const width = 12;" },
      { kind: "add", new: 1, text: "const height = 12;" },
    ]);
    expect(ranges.get(0)).toEqual([6, 11]);
    expect(ranges.get(1)).toEqual([6, 12]);
  });

  it("colours code by kind, and cuts the runs where the change starts and ends", () => {
    const runs = paint('const a = "x"; // note', "js");
    expect(runs.find((r) => r.text === "const")?.token).toBe("keyword");
    expect(runs.find((r) => r.text === '"x"')?.token).toBe("string");
    expect(runs.at(-1)).toEqual({ text: "// note", token: "comment" });
    const cut = splitAt([{ text: "abcdef" }], [2, 4]);
    expect(cut).toEqual([{ text: "ab" }, { text: "cd", changed: true }, { text: "ef" }]);
  });

  it("leaves plain text and very long lines uncoloured", () => {
    expect(paint("just words", "plain")).toEqual([{ text: "just words" }]);
    expect(paint("x".repeat(2001), "js")).toHaveLength(1);
  });
});
