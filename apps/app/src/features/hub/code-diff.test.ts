// What changed between two versions of a Hub tool app: the lines of the code and the manifest in words.
import { type AppManifest, readAppManifest } from "@sylo/protocol/client/hub-app";
import { describe, expect, test } from "vitest";

import type { IsolateParts } from "./catalogue";
import { codeChange, compareVersions, countsOf, hunksOf, lineDiff, linesOf, manifestChanges } from "./code-diff";

const rows = (before: string, after: string) => lineDiff(before, after).map((line) => `${{ ctx: " ", add: "+", del: "-" }[line.kind]}${line.text}`);

describe("the lines of a text", () => {
  test("take any line break as one, and the one a file ends with is no line", () => {
    expect(linesOf("a\r\nb\rc\n")).toEqual(["a", "b", "c"]);
    expect(linesOf("")).toEqual([]);
    expect(linesOf("\n")).toEqual([]);
  });
});

describe("the difference of two versions' code", () => {
  test("marks the lines added and removed, and keeps the rest", () => {
    expect(rows("one\ntwo\nthree\nfour", "one\n2\nthree\nfour\nfive")).toEqual([" one", "-two", "+2", " three", " four", "+five"]);
  });

  test("is only context when nothing changed, and has no hunk", () => {
    expect(countsOf(lineDiff("a\nb", "a\nb"))).toEqual({ added: 0, removed: 0 });
    expect(hunksOf(lineDiff("a\nb", "a\nb"))).toEqual([]);
    expect(codeChange("a\nb\n", "a\nb", "app.js")).toBeUndefined();
  });

  test("finds the shortest change when lines move apart", () => {
    const before = ["a", "b", "c", "d", "e", "f", "g"].join("\n");
    const after = ["a", "c", "d", "x", "e", "g", "h"].join("\n");
    expect(rows(before, after)).toEqual([" a", "-b", " c", " d", "+x", " e", "-f", " g", "+h"]);
    expect(countsOf(lineDiff(before, after))).toEqual({ added: 2, removed: 2 });
  });

  test("shows a whole new or emptied file as all added or all removed", () => {
    expect(rows("", "a\nb")).toEqual(["+a", "+b"]);
    expect(rows("a\nb", "")).toEqual(["-a", "-b"]);
  });

  test("reads back to both texts: kept and removed lines are the old one, kept and added the new one", () => {
    const before = Array.from({ length: 200 }, (_, i) => `line ${i}`).join("\n");
    const after = Array.from({ length: 200 }, (_, i) => (i % 7 === 0 ? `changed ${i}` : `line ${i}`))
      .concat("tail")
      .join("\n");
    const lines = lineDiff(before, after);
    expect(lines.filter((line) => line.kind !== "add").map((line) => line.text)).toEqual(linesOf(before));
    expect(lines.filter((line) => line.kind !== "del").map((line) => line.text)).toEqual(linesOf(after));
  });

  test("a rewrite past what the search looks for is lines removed, then lines added", () => {
    const before = Array.from({ length: 1000 }, (_, i) => `old ${i}`).join("\n");
    const after = Array.from({ length: 1000 }, (_, i) => `new ${i}`).join("\n");
    const lines = lineDiff(before, after);
    expect(countsOf(lines)).toEqual({ added: 1000, removed: 1000 });
    expect(lines[0]?.kind).toBe("del");
    expect(lines[1000]?.kind).toBe("add");
  });
});

describe("hunks", () => {
  const body = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`);

  test("keep three lines of context and number them from where each starts", () => {
    const after = [...body];
    after[9] = "ten";
    const hunks = hunksOf(lineDiff(body.join("\n"), after.join("\n")));
    expect(hunks).toHaveLength(1);
    expect(hunks[0]).toMatchObject({ header: "@@ -7,7 +7,7 @@", oldStart: 7, newStart: 7 });
    expect(hunks[0]?.lines.map((line) => line.text)).toEqual(["line 7", "line 8", "line 9", "line 10", "ten", "line 11", "line 12", "line 13"]);
  });

  test("join changes whose context meets, and part those that are further apart", () => {
    const near = [...body];
    near[9] = "a";
    near[15] = "b";
    expect(hunksOf(lineDiff(body.join("\n"), near.join("\n")))).toHaveLength(1);
    const far = [...body];
    far[2] = "a";
    far[25] = "b";
    const hunks = hunksOf(lineDiff(body.join("\n"), far.join("\n")));
    expect(hunks.map((hunk) => hunk.header)).toEqual(["@@ -1,6 +1,6 @@", "@@ -23,7 +23,7 @@"]);
  });

  test("count the lines of an addition at the end of a file", () => {
    const hunks = hunksOf(lineDiff("a\nb", "a\nb\nc"));
    expect(hunks).toEqual([
      {
        header: "@@ -1,2 +1,3 @@",
        oldStart: 1,
        newStart: 1,
        lines: [
          { kind: "ctx", text: "a" },
          { kind: "ctx", text: "b" },
          { kind: "add", text: "c" },
        ],
      },
    ]);
  });

  test("a change that is a whole file counts none on the side it lacks", () => {
    expect(hunksOf(lineDiff("", "x"))[0]?.header).toBe("@@ -0,0 +1,1 @@");
  });
});

function manifest(change: (m: AppManifest) => AppManifest = (m) => m): AppManifest {
  const read = readAppManifest(
    JSON.stringify({
      manifest: 1,
      tools: [
        {
          name: "summarize",
          says: "Turn rough notes into decisions",
          about: "Reads notes.",
          takes: [{ name: "notes", about: "The notes.", max: 8000, required: true }],
          output: 4000,
        },
      ],
      uses: [{ api: "ai", why: "To read your notes and sort them." }],
    }),
  );
  if (!read.ok) throw new Error(read.problem);
  return change(read.manifest);
}

describe("the changes to a manifest, in words", () => {
  test("say nothing when nothing changed", () => {
    expect(manifestChanges(manifest(), manifest())).toEqual([]);
  });

  test("name a tool that is added and one that is gone", () => {
    const added = manifest((m) => ({ ...m, tools: [...m.tools, { name: "actions", says: "List the actions", about: "Lists.", takes: [], output: 100 }] }));
    expect(manifestChanges(manifest(), added)).toEqual([{ text: "A new tool, actions: List the actions" }]);
    expect(manifestChanges(added, manifest())).toEqual([{ text: "The tool actions is gone" }]);
  });

  test("say what a tool takes now, and what it no longer takes", () => {
    const changed = manifest((m) => ({
      ...m,
      tools: [
        {
          ...(m.tools[0] as AppManifest["tools"][number]),
          takes: [{ name: "tone", about: "How to sound.", max: 40 }],
          says: "Turn notes into a short summary",
        },
      ],
    }));
    expect(manifestChanges(manifest(), changed).map((change) => change.text)).toEqual([
      "The tool summarize now reads: Turn notes into a short summary",
      "The tool summarize now takes --tone",
      "The tool summarize no longer takes --notes",
    ]);
  });

  test("mark a new permission as one to look at, with the reason it gives", () => {
    const wider = manifest((m) => ({ ...m, uses: [...m.uses, { api: "task", why: "To start a task for you when you ask." }] }));
    expect(manifestChanges(manifest(), wider)).toEqual([{ text: "Now asks for Your tasks", note: "To start a task for you when you ask.", care: true }]);
    expect(manifestChanges(wider, manifest())).toEqual([{ text: "No longer asks for Your tasks" }]);
  });

  test("say when only the reason for a permission changed, without marking it", () => {
    const reworded = manifest((m) => ({ ...m, uses: [{ api: "ai", why: "To sort your notes." }] }));
    expect(manifestChanges(manifest(), reworded)).toEqual([{ text: "Its reason for using Sylo's AI changed", note: "To sort your notes." }]);
  });

  test("say when a flag becomes needed or optional, or takes more", () => {
    const looser = manifest((m) => ({
      ...m,
      tools: [{ ...(m.tools[0] as AppManifest["tools"][number]), takes: [{ name: "notes", about: "The notes.", max: 16000 }] }],
    }));
    expect(manifestChanges(manifest(), looser).map((change) => change.text)).toEqual([
      "--notes of the tool summarize is now optional",
      "--notes of the tool summarize now takes up to 16000 characters",
    ]);
  });
});

test("never uses the words a person is not told", () => {
  const all = JSON.stringify(
    manifestChanges(
      manifest(),
      manifest((m) => ({ ...m, uses: [] })),
    ),
  );
  expect(all).not.toMatch(/agent|assistant|bot\b|—/i);
});

describe("the versions set against the one on the page", () => {
  const at = (version: number, code: string, tone = false): IsolateParts["past"][number] => ({
    version,
    code,
    codeHash: `${version}`.repeat(64).slice(0, 64),
    manifestHash: "f".repeat(64),
    manifest: manifest((m) => (tone ? { ...m, tools: [{ ...(m.tools[0] as AppManifest["tools"][number]), takes: [] }] } : m)),
  });
  const isolate = {
    code: "a\nb\nc\nd",
    codeHash: "9".repeat(64),
    manifest: manifest(),
    manifestHash: "e".repeat(64),
    manifestText: "",
    bytes: 7,
    past: [at(2, "a\nb\nc"), at(1, "a\nx\nc", true)],
  } satisfies Omit<IsolateParts, "run">;

  test("compare the newest earlier version by default, and list every version with the one on the page first", () => {
    const compared = compareVersions(3, isolate);
    expect(compared).toMatchObject({ since: 2, at: 0, code: { added: 1, removed: 0 }, asks: [] });
    expect(compared?.rows).toEqual([
      { version: 3, hash: "99999999", current: true },
      { version: 2, hash: "22222222", current: false },
      { version: 1, hash: "11111111", current: false },
    ]);
  });

  test("compare another earlier version when it is picked", () => {
    const compared = compareVersions(3, isolate, 1);
    expect(compared).toMatchObject({ since: 1, at: 1, code: { added: 2, removed: 1 } });
    expect(compared?.asks).toEqual([{ text: "The tool summarize now takes --notes" }]);
  });

  test("keep to the versions there are, and say nothing for an app with one", () => {
    expect(compareVersions(3, isolate, 9)?.since).toBe(1);
    expect(compareVersions(3, isolate, -2)?.since).toBe(2);
    expect(compareVersions(1, { ...isolate, past: [] })).toBeUndefined();
  });

  test("have no code change to show when the code is the same", () => {
    expect(compareVersions(3, { ...isolate, past: [at(2, isolate.code)] })?.code).toBeUndefined();
  });
});
