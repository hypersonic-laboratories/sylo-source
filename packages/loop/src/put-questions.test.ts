// A question a turn took is marked as put to the person only when the turn spoke or put a card (rules-audit R3, the #2895 follow-up): a turn that ended
// without saying anything leaves it open, so the board raises it again instead of holding the task for good.
import { describe, expect, test } from "vitest";
import { putQuestions } from "./turns.ts";

describe("putQuestions", () => {
  test("a turn that answered, ended well and kept nothing back put them", () => {
    expect(putQuestions({ outcome: "done", answered: true }, undefined, false)).toBe(true);
  });

  test("a turn that said nothing put none", () => {
    expect(putQuestions({ outcome: "done", answered: false }, undefined, false)).toBe(false);
  });

  test("a failed turn, one that ended on a notice and one that put messages back put none", () => {
    expect(putQuestions({ outcome: "failed", answered: true }, undefined, false)).toBe(false);
    expect(putQuestions({ outcome: "done", answered: true }, { kind: "x" }, false)).toBe(false);
    expect(putQuestions({ outcome: "done", answered: true }, undefined, true)).toBe(false);
  });
});
