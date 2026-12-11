import { describe, expect, it } from "vitest";
import { gathered, RUN_GAP_MS } from "./group";
import type { JournalEntry } from "./types";
import { entryWords } from "./words";

const T = Date.UTC(2026, 9, 19, 14, 22);
let ids = 0;
const entry = (kind: JournalEntry["kind"], at: number, more: Partial<JournalEntry> = {}): JournalEntry => ({
  id: `e${++ids}`,
  at,
  day: "2026-10-19",
  kind,
  ...more,
});

describe("a day's entries, gathered", () => {
  it("draws an import's facts as one row that says how many", () => {
    // as the edge writes a single fact: with its note as `ref`
    const rows = gathered(Array.from({ length: 14 }, (_, i) => entry("memory.added", T - i * 1000, { ref: { note: i + 1 } })));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.at).toBe(T);
    expect(entryWords(rows[0] as JournalEntry).title).toBe("Kept 14 facts");
    expect(rows[0]?.ref).toBeUndefined();
    // it names no single note, but keeps which facts it stands for, newest first as the day holds them
    expect(rows[0]?.notes).toEqual(Array.from({ length: 14 }, (_, i) => i + 1));
  });

  it("keeps each fact the old-hidden-facts check gave back as a row of its own that opens it, and gathers only the count", () => {
    const back = [1, 2, 3].map((note, i) => entry("memory.edited", T - i * 1000, { ref: { note }, p: { reason: "unhid" } }));
    const count = [8, 9].map((n, i) => entry("memory.edited", T - 5000 - i * 1000, { p: { n, reason: "unhid" } }));
    const rows = gathered([...back, ...count]);
    expect(rows.map((row) => row.ref?.note)).toEqual([1, 2, 3, undefined]);
    expect(rows.at(-1)?.p?.n).toBe(17);
    // the count never folds into an edit of a fact, nor an edit into the count
    const mixed = gathered([
      entry("memory.edited", T, { p: { n: 4, reason: "unhid" } }),
      entry("memory.edited", T - 1000, { p: { subject: "Maya", reason: "corrected" } }),
    ]);
    expect(mixed).toHaveLength(2);
    expect(mixed[0]?.p?.n).toBe(4);
  });

  it("keeps a subject or topic only where every fact in the run shares it", () => {
    const shared = gathered([
      entry("memory.added", T, { p: { subject: "Maya", topic: "People" } }),
      entry("memory.added", T - 1000, { p: { subject: "Maya", topic: "People" } }),
    ]);
    expect(entryWords(shared[0] as JournalEntry).title).toBe("Kept 2 facts about Maya");
    expect(entryWords(shared[0] as JournalEntry).line).toBe("In People");
    const mixed = gathered([entry("memory.added", T, { p: { subject: "Maya" } }), entry("memory.added", T - 1000, { p: { subject: "Sam" } })]);
    expect(entryWords(mixed[0] as JournalEntry).title).toBe("Kept 2 facts");
    expect(mixed[0]?.p?.subject).toBeUndefined();
  });

  it("adds up entries that already counted several", () => {
    const rows = gathered([entry("memory.added", T, { p: { n: 3 } }), entry("memory.added", T - 1000, { p: { n: 2 } })]);
    expect(rows[0]?.p?.n).toBe(5);
  });

  it("starts a new row for another kind or a gap", () => {
    const rows = gathered([
      entry("memory.added", T),
      entry("memory.added", T - 1000),
      entry("task.finished", T - 2000, { p: { title: "Booked" } }),
      entry("memory.added", T - 3000),
      entry("memory.added", T - 3000 - RUN_GAP_MS - 1),
      entry("memory.deleted", T - 3000 - RUN_GAP_MS - 2),
    ]);
    expect(rows.map((r) => [r.kind, r.p?.n ?? 1])).toEqual([
      ["memory.added", 2],
      ["task.finished", 1],
      ["memory.added", 1],
      ["memory.added", 1],
      ["memory.deleted", 1],
    ]);
  });

  it("never gathers anything but changes to facts, and leaves a lone entry as it was", () => {
    const finished = [
      entry("task.finished", T, { p: { title: "A" }, ref: { run: "r1" } }),
      entry("task.finished", T - 1000, { p: { title: "B" }, ref: { run: "r2" } }),
    ];
    expect(gathered(finished)).toEqual(finished);
    const one = entry("memory.added", T, { p: { topic: "People" } });
    expect(gathered([one])).toEqual([one]);
  });

  it("keeps a lone fact's note as its target", () => {
    const one = entry("memory.added", T, { ref: { note: 7 } });
    expect(gathered([one])[0]?.ref).toEqual({ note: 7 });
  });
});

describe("a day's entries, one row a task", () => {
  it("never draws a task's start: a task that ended is its ending alone, in its place", () => {
    const rows = gathered([
      entry("task.finished", T, { p: { title: "Finding flights" }, ref: { run: "r1" } }),
      entry("memory.added", T - 1000, { ref: { note: 2 } }),
      entry("task.started", T - 2000, { p: { title: "Finding flights" }, ref: { run: "r1" } }),
    ]);
    expect(rows.map((r) => r.kind)).toEqual(["task.finished", "memory.added"]);
    expect(rows[0]?.ref).toEqual({ run: "r1" });
  });

  it("does not draw a task that is still going: its live row is JournalTab's, from the run book", () => {
    expect(gathered([entry("task.started", T, { p: { title: "Finding flights" }, ref: { run: "r1" } })])).toEqual([]);
  });

  it("keeps one ending a run, the newest, and one row for each of two tasks", () => {
    const rows = gathered([
      entry("task.stopped", T, { ref: { run: "r1" } }),
      entry("task.finished", T - 500, { ref: { run: "r2" } }),
      entry("task.failed", T - 1000, { ref: { run: "r1" } }),
    ]);
    expect(rows.map((r) => [r.kind, r.ref?.run])).toEqual([
      ["task.stopped", "r1"],
      ["task.finished", "r2"],
    ]);
  });

  it("does not draw the reads an older Sylo wrote", () => {
    const rows = gathered([
      entry("memory.recalled", T, { p: { subject: "Maya" } }),
      entry("memory.missed", T - 1000, { p: { query: "dentist" } }),
      entry("memory.added", T - 2000),
    ]);
    expect(rows.map((r) => r.kind)).toEqual(["memory.added"]);
  });
});
