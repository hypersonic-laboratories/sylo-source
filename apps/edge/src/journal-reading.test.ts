// What the edge adds to the Journal's reads: the rows of the index named as references, the index's search with references in place of numbers, and what the lines
// a read showed rest on, so that outside words mark the reader.
import { mergeReads } from "@sylo/loop/journal-items-store";
import { describe, expect, it } from "vitest";
import { periodRowId } from "./journal-index-ids.ts";
import { journalRank, refOf, restsOf, rowOf } from "./journal-reading.ts";

describe("the index's rows and the Journal's references", () => {
  it("name an item by its number and a summary by its kind and key, and back", () => {
    expect(rowOf({ kind: "item", seq: 41 })).toBe(41);
    for (const [period, key] of [
      ["day", "2026-11-03"],
      ["week", "2026-11-02"],
      ["month", "2026-10"],
      ["year", "2026"],
    ] as const) {
      const row = rowOf({ kind: "period", period, key });
      expect(row).toBe(periodRowId(period, key));
      expect(row).toBeLessThan(0);
      expect(refOf(row)).toEqual({ kind: "period", period, key });
    }
    expect(refOf(41)).toEqual({ kind: "item", seq: 41 });
  });

  it("name nothing for a number that is neither", () => {
    expect(refOf(0)).toBeUndefined();
    expect(refOf(1.5)).toBeUndefined();
    expect(refOf(Number.NaN)).toBeUndefined();
    expect(refOf(-1)).toBeUndefined();
  });
});

describe("journalRank", () => {
  const found = {
    hits: [
      { seq: 3, how: "words" as const },
      { seq: periodRowId("week", "2026-11-02"), how: "meaning" as const },
      { seq: 0, how: "both" as const },
    ],
    wordsOnly: true,
  };

  it("gives the index's hits as references, drops a number that names none, and passes the words-only mark on", async () => {
    const asked: unknown[] = [];
    const rank = journalRank({
      searchJournal: async (query, limit) => {
        asked.push([query, limit]);
        return found;
      },
    });
    expect(await rank("lisbon", 8)).toEqual({
      hits: [
        { ref: { kind: "item", seq: 3 }, how: "words" },
        { ref: { kind: "period", period: "week", key: "2026-11-02" }, how: "meaning" },
      ],
      wordsOnly: true,
    });
    expect(asked).toEqual([["lisbon", 8]]);
  });

  it("narrows the index to the references it is given: a row that names none is never allowed", async () => {
    let allow: ((row: number) => boolean) | undefined;
    const rank = journalRank({
      searchJournal: async (_query, _limit, allowed) => {
        allow = allowed;
        return { hits: [], wordsOnly: false };
      },
    });
    await rank("x", 5, (ref) => ref.kind === "item" && ref.seq === 7);
    expect(allow?.(7)).toBe(true);
    expect(allow?.(8)).toBe(false);
    expect(allow?.(0)).toBe(false);
    expect(allow?.(periodRowId("day", "2026-11-03"))).toBe(false);
  });
});

describe("what the lines a read showed rest on", () => {
  const chat = { app: "chat", by: "person" } as const;
  /** The item of one unit, whose reads are everything its call was shown. */
  const unit = { scope: "unit" } as const;

  it("takes a conversation's unit lines as the person's own, with the messages they were read from", () => {
    expect(
      restsOf([
        { source: chat, scope: "unit", reads: [{ unit: "chat:main", lo: 4, hi: 6 }] },
        { source: undefined, scope: "unit" },
      ]),
    ).toEqual({
      outside: false,
      runs: [],
      ranges: [{ lo: 4, hi: 6 }],
    });
  });

  it("takes a Remote session, a call, an import and a hub app's work as outside words outright", () => {
    for (const app of ["remote", "call", "import", "a-booker"] as const) {
      expect(restsOf([{ source: { app, by: "app" }, ...unit }]).outside, app).toBe(true);
    }
  });

  it("takes a task's line as the task's own mark, and a task or routine with no run named as outside", () => {
    expect(restsOf([{ source: { app: "tasks", by: "person", run: "r-1" }, ...unit }])).toEqual({ outside: false, runs: ["r-1"], ranges: [] });
    expect(restsOf([{ source: { app: "tasks", by: "person" }, ...unit }]).outside).toBe(true);
    expect(restsOf([{ source: { app: "routine", by: "sylo" }, ...unit }]).outside).toBe(true);
    expect(restsOf([{ source: { app: "routine", by: "sylo", routine: "r7", run: "r-2" }, ...unit }])).toMatchObject({ outside: false, runs: ["r-2"] });
  });

  it("takes a summary of any work but the conversation's as outside, whatever it said", () => {
    expect(restsOf([{ group: "chat" }]).outside).toBe(false);
    for (const group of ["tasks", "routine", "remote", "import", "call", "app"] as const) {
      expect(restsOf([{ group }]).outside, group).toBe(true);
    }
  });

  it("takes a summary too wide to look at as outside", () => {
    expect(restsOf([{ outside: true }]).outside).toBe(true);
  });

  it("gives the ranges whole, however wide: nothing is expanded into message numbers, so no read is too wide to check", () => {
    expect(restsOf([{ source: chat, ...unit, reads: [{ unit: "run:r-1" }] }]).ranges).toEqual([]);
    expect(restsOf([{ source: chat, ...unit, reads: [{ unit: "chat:main", lo: 1, hi: 5_000 }] }]).ranges).toEqual([{ lo: 1, hi: 5_000 }]);
  });

  it("takes an item whose conversation read names no messages, or an empty range of them, as outside: where provenance is unknown, it marks", () => {
    const rests = (read: { unit: string; lo?: number; hi?: number }) => restsOf([{ source: chat, ...unit, reads: [read] }]);
    expect(rests({ unit: "chat:main" })).toMatchObject({ outside: true, ranges: [] });
    expect(rests({ unit: "chat:main", lo: 4 })).toMatchObject({ outside: true, ranges: [] });
    expect(rests({ unit: "chat:main", lo: 9, hi: 3 })).toMatchObject({ outside: true, ranges: [] });
    expect(rests({ unit: "chat:side-1", lo: 2, hi: 2 })).toMatchObject({ outside: false, ranges: [{ lo: 2, hi: 2, thread: "side-1" }] });
  });

  it("takes the mark of every task an item was read from, wherever the item's own source points: a task folded into a chat item", () => {
    expect(restsOf([{ source: chat, ...unit, reads: [{ unit: "chat:main", lo: 1, hi: 3 }, { unit: "run:r-9" }] }])).toEqual({
      outside: false,
      runs: ["r-9"],
      ranges: [{ lo: 1, hi: 3 }],
    });
    // A routine's run is a task's too; a routine whose run is not named is outside.
    expect(restsOf([{ source: chat, ...unit, reads: [{ unit: "routine:r7:r-4" }] }])).toMatchObject({ outside: false, runs: ["r-4"] });
    expect(restsOf([{ source: chat, ...unit, reads: [{ unit: "routine:r7:" }] }]).outside).toBe(true);
    expect(restsOf([{ source: chat, ...unit, reads: [{ unit: "routine:r7" }] }]).outside).toBe(true);
    expect(restsOf([{ source: chat, ...unit, reads: [{ unit: "run:" }] }]).outside).toBe(true);
  });

  it("takes a read of any other kind of unit as outside words, and a kind it does not know too: an unplaced unit never reads clean", () => {
    for (const kind of ["remote:mac:s1", "call:c1", "import:x", "a-booker:s2", "tasks:", "weird:thing", "task:r-1", ""]) {
      expect(restsOf([{ source: chat, ...unit, reads: [{ unit: kind }] }]).outside, kind).toBe(true);
    }
  });

  // G6: each line of the reading rule (D4).
  it("takes a unit item's reads whole, however many: they are everything its call was shown and are never cut", () => {
    const reads = (count: number) => mergeReads(Array.from({ length: count }, (_, at) => ({ unit: `chat:t${at}`, thread: `t${at}`, lo: 1, hi: 2 }))).reads;
    expect(reads(30)).toHaveLength(30);
    expect(restsOf([{ source: chat, reads: reads(12), scope: "unit" }]).outside).toBe(false);
    expect(restsOf([{ source: chat, reads: reads(12), scope: "unit" }]).ranges).toHaveLength(12);
  });

  it("takes a day item without the flag as outside whatever its reads say: the call that wrote it was shown the whole day", () => {
    const read = [{ unit: "chat:main", lo: 1, hi: 3 }];
    expect(restsOf([{ source: chat, reads: read, scope: "day" }])).toMatchObject({ outside: true });
    expect(restsOf([{ source: chat, scope: "day" }]).outside).toBe(true);
    expect(restsOf([{ source: chat, reads: [], scope: "day" }]).outside).toBe(true);
    expect(restsOf([{ source: chat, reads: read, scope: "day", clean: undefined }]).outside).toBe(true);
  });

  it("takes a day item with the flag as adding nothing, even when its reads name an unknown run or a range", () => {
    const flagged = { source: { app: "tasks", by: "person", run: "r-unknown" } as const, scope: "day", clean: true } as const;
    expect(restsOf([{ ...flagged, reads: [{ unit: "run:r-unknown" }, { unit: "chat:main", lo: 1, hi: 9 }, { unit: "remote:x:y" }] }])).toEqual({
      outside: false,
      runs: [],
      ranges: [],
    });
    // The flag means nothing on another scope: a unit item with it is read by its reads, an unscoped one is outside.
    expect(restsOf([{ source: chat, scope: "unit", clean: true, reads: [{ unit: "run:r-3" }] }]).runs).toEqual(["r-3"]);
    expect(restsOf([{ source: chat, clean: true, reads: [{ unit: "chat:main", lo: 1, hi: 1 }] }]).outside).toBe(true);
  });

  it("takes an item written before provenance as outside outright, with one clean chat read or none", () => {
    expect(restsOf([{ source: chat, reads: [{ unit: "chat:main", lo: 1, hi: 1 }] }]).outside).toBe(true);
    expect(restsOf([{ source: chat }]).outside).toBe(true);
  });

  it("leaves an own item to its source", () => {
    expect(restsOf([{ source: chat, scope: "own" }])).toEqual({ outside: false, runs: [], ranges: [] });
    expect(restsOf([{ source: { app: "remote", by: "app" }, scope: "own" }]).outside).toBe(true);
  });
});
