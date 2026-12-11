// Old replies were stored one message per paragraph (the loop before 2026-11-05T09:42:06Z). The thread puts such a reply back together as one item, and
// only such a reply: each case that must never join stays separate here.

import type { ArtifactRef } from "@sylo/protocol/client/artifacts";
import { describe, expect, test } from "vitest";
import type { ThreadItem } from "@/core/chat/thread";
import { filePathOf } from "../../../test-support/file-path";
import { readFileSync } from "../../ui/headlessChrome";
import { joinLegacySplit, LEGACY_SPLIT_UNTIL, partsOf, reactionsTold, rowHolds } from "./legacy-split";
import { ONE_BLOCK } from "./one-bubble.fixtures";

const OLD = LEGACY_SPLIT_UNTIL - 86_400_000;
type Patch = { turn?: string | undefined; thread?: string; runId?: string; at?: number; isStreaming?: boolean; reaction?: string; seq?: number | undefined };
const part = (n: number, text: string, patch: Patch = {}): ThreadItem => {
  const { turn = "t1", seq = n, at = OLD + n, ...rest } = patch;
  const base = { kind: "sylo", key: `s:m${n}`, text, isStreaming: false, seq, at, turn, ...rest } as Record<string, unknown>;
  // an explicit `undefined` in the patch means the field is absent
  for (const key of ["turn", "seq", "at"] as const) if (key in patch && patch[key] === undefined) delete base[key];
  return base as unknown as ThreadItem;
};
const person = (n: number): ThreadItem => ({ kind: "person", key: `p:c${n}`, text: "hi", status: "sent", seq: n, at: OLD + n });
const texts = (items: readonly ThreadItem[]) => items.map((it) => (it.kind === "gap" ? "" : it.text));

// A reported reply: an intro, a rule paragraph, a heading, paragraphs
const AUDIT = ["Here is the audit.", "The rule: one reply is one message.", "# Audit", "First finding.", "Second finding."];

describe("an old split reply is one item", () => {
  test("a reported reply's shape: intro, rule paragraph, heading and paragraphs join with the blank line the cut removed", () => {
    const joined = joinLegacySplit(AUDIT.map((text, i) => part(i + 1, text)));
    expect(joined).toHaveLength(1);
    expect(texts(joined)).toEqual([AUDIT.join("\n\n")]);
    expect(joined[0]).toMatchObject({ kind: "sylo", key: "s:m1", seq: 1, at: OLD + 5, isStreaming: false });
    expect(partsOf(joined[0] as ThreadItem)).toEqual({ seqs: [1, 2, 3, 4, 5], keys: ["s:m1", "s:m2", "s:m3", "s:m4", "s:m5"], reactedSeqs: [] });
  });

  test("the first part's steps and the first reaction are kept, every part's documents are", () => {
    const doc = (id: string): ArtifactRef => ({ id, at: "2026-11-04T10:00:00Z" }) as unknown as ArtifactRef;
    const first = { ...part(1, "One."), steps: [{ stepId: "a" }], artifacts: [doc("d1")] } as unknown as ThreadItem;
    const second = { ...part(2, "Two."), reaction: "❤️", artifacts: [doc("d2")], goneArtifacts: ["d2"] } as unknown as ThreadItem;
    const third = { ...part(3, "Three."), reaction: "👍" } as unknown as ThreadItem;
    const [one] = joinLegacySplit([first, second, third]) as unknown as [Record<string, unknown>];
    expect(one).toMatchObject({ key: "s:m1", steps: [{ stepId: "a" }], reaction: "❤️", goneArtifacts: ["d2"] });
    expect((one.artifacts as { id: string }[]).map((a) => a.id)).toEqual(["d1", "d2"]);
  });

  test("two replies of one thread, a person's message between, stay two", () => {
    const items = [part(1, "A."), part(2, "B."), person(3), part(4, "C", { turn: "t2" }), part(5, "D", { turn: "t2" })];
    expect(texts(joinLegacySplit(items))).toEqual(["A.\n\nB.", "hi", "C\n\nD"]);
  });

  test("the same items give the same joined object, so a row built from it is kept", () => {
    const items = AUDIT.map((text, i) => part(i + 1, text));
    expect(joinLegacySplit(items)[0]).toBe(joinLegacySplit([...items])[0]);
  });

  test("nothing to join returns the very same array", () => {
    const items = [part(1, "Only one."), person(2)];
    expect(joinLegacySplit(items)).toBe(items);
  });
});

describe("what is never joined", () => {
  const apart = (a: ThreadItem, b: ThreadItem) => expect(joinLegacySplit([a, b])).toHaveLength(2);

  test("two different turns", () => apart(part(1, "A.", { turn: "t1" }), part(2, "B.", { turn: "t2" })));
  test("messages with no turn", () => apart(part(1, "A.", { turn: undefined }), part(2, "B.", { turn: undefined })));
  test("two threads", () => apart(part(1, "A.", { thread: "x" }), part(2, "B.")));
  test("a run's message", () => apart(part(1, "A.", { runId: "r1" }), part(2, "B.", { runId: "r1" })));
  test("a message still being written", () => apart(part(1, "A."), part(2, "B", { isStreaming: true })));
  test("a message written after the cutover, even when its turn matches an old one", () => {
    apart(part(1, "A."), part(2, "B.", { at: LEGACY_SPLIT_UNTIL }));
    apart(part(1, "A.", { at: LEGACY_SPLIT_UNTIL + 1 }), part(2, "B.", { at: LEGACY_SPLIT_UNTIL + 2 }));
  });
  test("a message with no time or no seq", () => {
    apart(part(1, "A."), part(2, "B.", { at: undefined }));
    apart(part(1, "A."), part(2, "B.", { seq: undefined }));
  });
  test("a message that holds a sylo-ui block", () => {
    apart(part(1, "A."), part(2, ONE_BLOCK));
    apart(part(1, ONE_BLOCK), part(2, "B."));
  });
  test("a gap between", () => {
    const joined = joinLegacySplit([part(1, "A."), { kind: "gap", key: "g", missing: 3 }, part(2, "B.")]);
    expect(joined).toHaveLength(3);
  });
  test("an item of another kind between", () => expect(joinLegacySplit([part(1, "A."), person(2), part(3, "B.")])).toHaveLength(3));
});

describe("the menu on a joined row", () => {
  test("the bubble hands its seqs to the menu, so Delete names every message", () => {
    expect(readFileSync(new URL("./Messages.tsx", import.meta.url), "utf8")).toMatch(/seqs: turn\.seqs/);
  });
});

describe("a reaction on a joined row", () => {
  test("it is shown from the first part that holds one, and the row names every part that holds one", () => {
    const [row] = joinLegacySplit([
      part(1, "A."),
      { ...part(2, "B."), reaction: "👍" } as ThreadItem,
      { ...part(3, "C."), reaction: "❤️" } as ThreadItem,
    ]) as unknown as [Record<string, unknown>];
    expect(row).toMatchObject({ reaction: "👍" });
    expect(partsOf(row as unknown as ThreadItem)?.reactedSeqs).toEqual([2, 3]);
  });

  test("taking it back tells your Sylo to clear the row's own message and every other part that holds one", () => {
    expect(reactionsTold({ seq: 1, reactedSeqs: [2, 3] }, null)).toEqual([
      [1, null],
      [2, null],
      [3, null],
    ]);
  });

  test("a new reaction goes on the row's own message and clears the others, so the row holds one", () => {
    expect(reactionsTold({ seq: 1, reactedSeqs: [1, 3] }, "👍")).toEqual([
      [1, "👍"],
      [3, null],
    ]);
  });

  test("a message that is one message is told once", () => {
    expect(reactionsTold({ seq: 5 }, null)).toEqual([[5, null]]);
  });

  test("the chat's react goes through it", () => {
    expect(readFileSync(new URL("./store.ts", import.meta.url), "utf8")).toMatch(
      /reactionsTold\(\{ seq: turn\.seq, reactedSeqs: turn\.reactedSeqs \}, reaction\)/,
    );
  });
});

describe("which messages a row holds", () => {
  const joined = { kind: "assistant", id: "s:1", seq: 1, seqs: [1, 2, 3], serverId: "s:1", serverIds: ["s:1", "s:2", "s:3"] };
  const single = { kind: "assistant", id: "row-7", seq: 7, serverId: "s:7" };
  const mine = { kind: "user", id: "p:c-4", seq: 4 };

  test("a joined row holds every part, by seq, by the id a reply names and by key", () => {
    for (const n of [1, 2, 3]) {
      expect(rowHolds(joined, { seq: n })).toBe(true);
      expect(rowHolds(joined, { messageId: String(n) })).toBe(true);
      expect(rowHolds(joined, { key: `s:${n}` })).toBe(true);
    }
    expect(rowHolds(joined, { seq: 4 })).toBe(false);
    expect(rowHolds(joined, { messageId: "4" })).toBe(false);
    expect(rowHolds(joined, { key: "s:4" })).toBe(false);
  });

  test("a row that is one message holds that one, as the plain checks said", () => {
    expect(rowHolds(single, { seq: 7 })).toBe(true);
    expect(rowHolds(single, { messageId: "7" })).toBe(true);
    expect(rowHolds(single, { key: "s:7" })).toBe(true);
    expect(rowHolds(single, { seq: 8 })).toBe(false);
    expect(rowHolds(single, { messageId: "8" })).toBe(false);
    expect(rowHolds(mine, { seq: 4 })).toBe(true);
    expect(rowHolds(mine, { messageId: "c-4" })).toBe(true);
    // yours is never held as one of your Sylo's, nor the reverse
    expect(rowHolds(mine, { messageId: "7" })).toBe(false);
    expect(rowHolds({ kind: "user", id: "s:7" }, { messageId: "7" })).toBe(false);
  });
});

// The chat finds a row by a message's seq, id or key in one place, `rowHolds`. A lookup that compares `.seq ===` or `serverId ===` itself would find only the
// first part of a joined row again, so this holds every chat file to it. The page sheet's list is raw stored messages, not rows, and the sample-data
// builds (./dev) pretend messages that are never joined.
describe("every lookup of a row by a message goes through rowHolds", () => {
  // the app's tests have no Node types: the few calls this makes, typed here (as ui/font-scale.guard.test.ts does)
  const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
  const fs = node.getBuiltinModule("node:fs") as {
    readdirSync(path: string): string[];
    readFileSync(path: string, encoding: "utf8"): string;
    statSync(path: string): { isDirectory(): boolean };
  };
  const here = filePathOf(new URL(".", import.meta.url)).replace(/\/$/, "");
  const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const files = (dir: string): string[] =>
    fs.readdirSync(dir).flatMap((name) => {
      const path = `${dir}/${name}`;
      if (fs.statSync(path).isDirectory()) return name === "dev" ? [] : files(path);
      return /\.tsx?$/.test(name) && !/\.(test|fixtures)\.tsx?$/.test(name) ? [path] : [];
    });
  const RAW_STORED = new Set(["OpenMessagePage.tsx", "legacy-split.ts"]);
  const DIRECT = /\.seq ===(?! undefined)|\.seq !==(?! undefined)|serverId ===(?! undefined)|serverId !==(?! undefined)|=== [\w.?]*\.serverId\b/;

  test("no chat file compares a row's seq or serverId to find a message", () => {
    const found = files(here).flatMap((path) =>
      RAW_STORED.has(path.slice(path.lastIndexOf("/") + 1))
        ? []
        : code(fs.readFileSync(path, "utf8"))
            .split("\n")
            .flatMap((line, at) => (DIRECT.test(line) ? [`${path.slice(here.length + 1)}:${at + 1}: ${line.trim()}`] : [])),
    );
    expect(found).toEqual([]);
  });
});
