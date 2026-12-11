// Finding the message to open among the rows held, and marking its quote.
import { describe, expect, it } from "vitest";

import { hasQuote, markRuns, placeTarget, rowFor } from "./open-message-find";

const rows = [{ kind: "user", seq: 41 }, { kind: "assistant", seq: 42 }, { kind: "user" }, { kind: "assistant", seq: 44 }];

describe("the row for a message", () => {
  it("is the one holding that seq, whoever wrote it", () => {
    expect(rowFor(rows, 41)).toBe(0);
    expect(rowFor(rows, 44)).toBe(3);
  });

  it("is none for a seq the device doesn't hold, or a row not yet seated", () => {
    expect(rowFor(rows, 7)).toBe(-1);
    expect(rowFor([{ kind: "user" }], 0)).toBe(-1);
    expect(rowFor([], 41)).toBe(-1);
  });

  it("ignores a row that is not a message", () => {
    expect(rowFor([{ kind: "gap", seq: 41 }], 41)).toBe(-1);
  });

  it("is the sample conversation's row by its id when the target names one, whatever its seq", () => {
    const sample = [
      { kind: "user", id: "u-1" },
      { kind: "assistant", id: "a-2" },
      { kind: "gap", id: "g-3" },
    ];
    expect(rowFor(sample, 1, "a-2")).toBe(1);
    expect(rowFor(sample, 1, "g-3")).toBe(-1);
    expect(placeTarget(sample, { seq: 1, row: "u-1" }, true)).toEqual({ place: "held", index: 0 });
    expect(placeTarget(sample, { seq: 1, row: "u-9" }, true)).toEqual({ place: "older" });
  });
});

describe("where the message is", () => {
  it("is held when a row has it, caught up or not", () => {
    expect(placeTarget(rows, { seq: 42 }, true)).toEqual({ place: "held", index: 1 });
    expect(placeTarget(rows, { seq: 42 }, false)).toEqual({ place: "held", index: 1 });
  });

  it("waits for the history when it is not there yet", () => {
    expect(placeTarget([], { seq: 3 }, false)).toEqual({ place: "wait" });
  });

  it("is older once the chat has caught up and still lacks it", () => {
    expect(placeTarget(rows, { seq: 3 }, true)).toEqual({ place: "older" });
  });
});

describe("the quote marked in a message", () => {
  it("splits the words into plain and marked runs", () => {
    expect(markRuns("Honestly, my favourite beer is Guinness, but only cold.", "my favourite beer is Guinness")).toEqual([
      { text: "Honestly, ", marked: false, start: 0 },
      { text: "my favourite beer is Guinness", marked: true, start: 10 },
      { text: ", but only cold.", marked: false, start: 39 },
    ]);
  });

  it("marks the first match only", () => {
    const runs = markRuns("ab ab ab", "ab");
    expect(runs.filter((run) => run.marked)).toEqual([{ text: "ab", marked: true, start: 0 }]);
    expect(runs.map((run) => run.text).join("")).toBe("ab ab ab");
  });

  it("matches exactly, with case", () => {
    expect(markRuns("My favourite beer", "my favourite")).toEqual([{ text: "My favourite beer", marked: false, start: 0 }]);
  });

  it("has no empty run when the quote is the whole message or at an end", () => {
    expect(markRuns("Guinness", "Guinness")).toEqual([{ text: "Guinness", marked: true, start: 0 }]);
    expect(markRuns("I like Guinness", "Guinness")).toEqual([
      { text: "I like ", marked: false, start: 0 },
      { text: "Guinness", marked: true, start: 7 },
    ]);
  });

  it("leaves the words whole with no quote, an empty one, or one that isn't there", () => {
    const whole = [{ text: "I like Guinness", marked: false, start: 0 }];
    expect(markRuns("I like Guinness", undefined)).toEqual(whole);
    expect(markRuns("I like Guinness", "")).toEqual(whole);
    expect(markRuns("I like Guinness", "Stella")).toEqual(whole);
  });

  it("says whether there is something to mark", () => {
    expect(hasQuote("I like Guinness", "Guinness")).toBe(true);
    expect(hasQuote("I like Guinness", "guinness")).toBe(false);
    expect(hasQuote("I like Guinness", undefined)).toBe(false);
  });
});
