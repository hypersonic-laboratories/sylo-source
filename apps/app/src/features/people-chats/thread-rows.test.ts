/** A chat's rows from what the chat holds: runs, tails, times and what stands under a message; and that a new message changes two rows of a thousand. */
import { describe, expect, it } from "vitest";

import type { ChatRow, WordsRow } from "@/core/chats/face";
import { createThreadRows } from "./thread-rows";

const MINUTE = 60_000;
const NOW = new Date(2026, 11, 23, 9, 41).getTime();
let made = 0;
const words = (mine: boolean, ago: number, more: Partial<WordsRow> = {}): WordsRow => {
  made += 1;
  return { is: "words", key: `m${made}`, mine, at: NOW - ago * MINUTE, words: "x", ...more };
};
const lay = (rows: readonly ChatRow[]) => {
  const thread = createThreadRows();
  return thread.lay(thread.items(rows), NOW);
};

describe("a run", () => {
  it("is one person's bubbles close together, with the tail on its last alone", () => {
    const rows = lay([words(false, 9), words(false, 8), words(true, 7), words(true, 6), words(false, 5)]);
    expect(rows.map((row) => row.tail)).toEqual([false, true, false, true, true]);
    const [, inRun, turn] = rows.map((row) => row.gap);
    expect(inRun as number).toBeLessThan(turn as number);
    expect(rows[0]?.gap).toBe(0);
  });

  it("ends at a quiet line, at a new time, and at what is said under a message", () => {
    const quiet: ChatRow = { is: "missing", key: "gap", mine: false };
    expect(lay([words(false, 9), quiet, words(false, 8)]).map((row) => row.tail)).toEqual([true, true, true]);
    expect(lay([words(false, 200), words(false, 8)]).map((row) => row.tail)).toEqual([true, true]);
    expect(lay([words(true, 9, { state: "failed" }), words(true, 8, { state: "sent" })]).map((row) => row.tail)).toEqual([true, true]);
  });

  it("goes on over a message whose words can't be shown: it is that person's too", () => {
    expect(lay([words(false, 9), { is: "removed", key: "r", mine: false, at: NOW - 8 * MINUTE }]).map((row) => row.tail)).toEqual([false, true]);
  });
});

describe("the time over a stretch", () => {
  it("stands over the first message and where the chat was quiet for a while, never over a quiet line", () => {
    const quiet: ChatRow = { is: "differs", key: "d", mine: false };
    const rows = lay([quiet, words(false, 200), words(true, 199), quiet, words(false, 8)]);
    expect(rows.map((row) => row.stamp !== undefined)).toEqual([false, true, false, false, true]);
    expect(rows[1]?.stamp).toMatch(/^Today /u);
    expect(rows[4]?.stamp).not.toMatch(/^Today /u);
  });
});

describe("what stands under an own message", () => {
  it("is Sent as it is, one Waiting for several, each that didn't go, and nothing while one is on its way", () => {
    const states = (...of: WordsRow["state"][]) =>
      lay(of.map((state, at) => words(true, 9 - at, state === undefined ? {} : { state }))).map((row) => row.under);
    expect(states(undefined, "sent")).toEqual([false, true]);
    expect(states("waiting", "waiting", "waiting")).toEqual([false, false, true]);
    expect(states("failed", "failed")).toEqual([true, true]);
    expect(states("sent", "sending")).toEqual([true, false]);
  });
});

describe("a thousand messages", () => {
  const talk = (count: number) => Array.from({ length: count }, (_, i) => words(i % 3 === 0, count - i));
  /** What the chat hands over again: the same rows as other objects, as a list worked out anew is. */
  const again = (rows: readonly ChatRow[]) => rows.map((row) => ({ ...row }));

  it("keep every row that draws as it did when one more comes: it is one row more, and the one above it when that goes on into it", () => {
    const thread = createThreadRows();
    // the last of them is one's own
    const rows = talk(1000);
    const first = thread.lay(thread.items(rows), NOW);
    const changed = (next: ReturnType<typeof lay>) => next.filter((row, at) => row !== first[at]).map((row) => next.indexOf(row));
    expect(changed(thread.lay(thread.items([...again(rows), words(false, 0)]), NOW))).toEqual([1000]);
    expect(changed(thread.lay(thread.items([...again(rows), words(true, 0)]), NOW))).toEqual([999, 1000]);
  });

  it("keep them all when nothing did", () => {
    const thread = createThreadRows();
    const rows = talk(1000);
    const first = thread.lay(thread.items(rows), NOW);
    expect(thread.lay(thread.items(again(rows)), NOW).every((row, at) => row === first[at])).toBe(true);
  });

  it("keep what was there when older ones come over it, but the row they land on", () => {
    const thread = createThreadRows();
    const rows = talk(200);
    const [older, newer] = [rows.slice(0, 100), rows.slice(100)];
    const first = thread.lay(thread.items(newer), NOW);
    const next = thread.lay(thread.items(again([...older, ...newer])), NOW).slice(100);
    expect(next.filter((row, at) => row !== first[at])).toHaveLength(1);
  });
});

describe("a change to one message", () => {
  it("is seen, whichever part of it changed", () => {
    const base = words(true, 3, { state: "sending", answers: { key: "q", mine: false, words: "At 7?" } });
    for (const change of [{ words: "y" }, { state: "sent" as const }, { answers: { key: "q", mine: false } }, { at: NOW }]) {
      const thread = createThreadRows();
      const [before] = thread.lay(thread.items([base]), NOW);
      const [after] = thread.lay(thread.items([{ ...base, ...change }]), NOW);
      expect(after, JSON.stringify(change)).not.toBe(before);
    }
  });
});
