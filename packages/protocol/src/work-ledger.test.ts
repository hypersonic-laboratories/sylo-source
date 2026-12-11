// The stretches a ledger row's words were written in (client protocol, rule 1033), kept apart and folded only past what a row can name.
import { describe, expect, it } from "vitest";
import type { AskRow } from "./work-ledger.ts";
import { askDone, askRowSchema, MAX_ASK_DONE, MAX_SEEN, mergeSeen, withoutMessage } from "./work-ledger.ts";

describe("mergeSeen", () => {
  it("keeps stretches apart, and joins only those that overlap or touch", () => {
    expect(mergeSeen({ from: 1, to: 40 }, { from: 1960, to: 2000 })).toEqual([
      { from: 1, to: 40 },
      { from: 1960, to: 2000 },
    ]);
    expect(mergeSeen([{ from: 1, to: 40 }], { from: 41, to: 50 }, { from: 30, to: 45 })).toEqual([{ from: 1, to: 50 }]);
    expect(mergeSeen(undefined, undefined)).toBeUndefined();
  });

  it("folds the two nearest stretches past the most a row names, which only widens", () => {
    const many = Array.from({ length: MAX_SEEN + 1 }, (_, n) => ({ from: n * 100 + 1, to: n * 100 + 10 }));
    // The gap between the first two is the smallest, so they fold.
    many[1] = { from: 105, to: 110 };
    const merged = mergeSeen(...many) ?? [];
    expect(merged).toHaveLength(MAX_SEEN);
    for (const each of many) {
      expect(merged.some((range) => range.from <= each.from && each.to <= range.to)).toBe(true);
    }
  });
});

describe("withoutMessage over separate stretches", () => {
  const ask: AskRow = {
    kind: "ask",
    id: "a1",
    words: "renew the passport",
    status: "open",
    seqs: [5],
    seen: [
      { from: 1, to: 40 },
      { from: 1960, to: 2000 },
    ],
    lanes: [],
    again: 0,
    at: 1,
    updated: 1,
  };

  it("finds a message in a stretch and not one between them", () => {
    expect(withoutMessage(ask, 1000, "x")).toBe(ask);
    expect(withoutMessage(ask, 20, "they said")).toMatchObject({ words: "they said" });
    expect(withoutMessage(ask, 1999, undefined)).toBeNull();
  });
});

describe("an ask's done-when line", () => {
  const base: AskRow = { kind: "ask", id: "a1", words: "book a table", status: "open", seqs: [5], lanes: [], again: 0, at: 1, updated: 1 };

  it("parses with and without one, on the ask and on a line they added, and refuses a line past its size", () => {
    expect(askRowSchema.safeParse(base).success).toBe(true);
    expect(askRowSchema.safeParse({ ...base, done: "Book a table for 2" }).success).toBe(true);
    expect(askRowSchema.safeParse({ ...base, added: [{ say: "make it 4", done: "Book a table for 4", seqs: [9] }] }).success).toBe(true);
    expect(askRowSchema.safeParse({ ...base, done: "x".repeat(MAX_ASK_DONE * 4 + 1) }).success).toBe(false);
    expect(askRowSchema.safeParse({ ...base, done: "" }).success).toBe(false);
  });

  it("is the newest correction's line that gave one, else the ask's own", () => {
    expect(askDone(base)).toBeUndefined();
    const own = { ...base, done: "Book for 2" };
    expect(askDone(own)).toBe("Book for 2");
    const later = { ...own, added: [{ say: "4", done: "Book for 4" }, { say: "at 8" }] };
    expect(askDone(later)).toBe("Book for 4");
  });

  it("goes with the ask's words when a message that fed them is deleted, and with a line when its message is", () => {
    const ask = { ...base, done: "Book for 2", added: [{ say: "make it 4", done: "Book for 4", seqs: [9] }] };
    expect(withoutMessage(ask, 5, "x")).toBeNull();
    const cutLine = withoutMessage(ask, 9) as AskRow;
    expect(cutLine.added).toBeUndefined();
    expect(askDone(cutLine)).toBe("Book for 2");
    const { added: _added, ...bare } = ask;
    const seen = { ...bare, seen: [{ from: 1, to: 40 }] };
    const reworded = withoutMessage(seen, 20, "they said") as AskRow;
    expect(reworded).toMatchObject({ words: "they said" });
    expect(reworded).not.toHaveProperty("done");
    expect(withoutMessage(seen, 99)).toMatchObject({ done: "Book for 2" });
  });
});
