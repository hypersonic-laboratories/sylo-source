import { describe, expect, it } from "vitest";
import { relayoutAt } from "./relayout";

describe("when a list measures its rows again", () => {
  it("does once for each count of the layout epoch, and never for the epoch it was drawn at", () => {
    let seen = 4;
    const calls: boolean[] = [];
    for (const epoch of [4, 5, 5, 6, 7, 7]) {
      const next = relayoutAt(seen, epoch, true);
      calls.push(next.clear);
      seen = next.seen;
    }
    expect(calls).toEqual([false, true, false, true, true, false]);
  });

  it("does for each change of 1.0 -> 2.0 -> 1.0 although the layout ends where it began: epochs 1 -> 2 -> 3 are values A, B, A", () => {
    // The values (width|text size) are A, B, A: a key built from them is A, B, A and a list that missed B sees no change. The epoch has no such gap.
    const values = ["412|100", "412|200", "412|100"];
    expect(values[0]).toBe(values[2]);
    let seen = 1;
    const calls: boolean[] = [];
    for (const epoch of [2, 3]) {
      const next = relayoutAt(seen, epoch, true);
      calls.push(next.clear);
      seen = next.seen;
    }
    expect(calls).toEqual([true, true]);
  });

  it("does once when the list is next drawn after the layout went A -> B -> A without it hearing (the epoch jumped by two)", () => {
    expect(relayoutAt(1, 3, true)).toEqual({ seen: 3, clear: true });
  });

  it("waits while the screen is not in front, and does once when it is, however many times the epoch went up meanwhile", () => {
    let seen = 1;
    for (const epoch of [2, 3, 4]) {
      const next = relayoutAt(seen, epoch, false);
      expect(next.clear).toBe(false);
      seen = next.seen;
    }
    const back = relayoutAt(seen, 4, true);
    expect(back).toEqual({ seen: 4, clear: true });
    expect(relayoutAt(back.seen, 4, true).clear).toBe(false);
  });

  it("does not for the epoch the list already knows", () => {
    expect(relayoutAt(7, 7, true).clear).toBe(false);
  });
});
