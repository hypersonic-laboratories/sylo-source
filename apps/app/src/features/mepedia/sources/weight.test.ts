import { describe, expect, test } from "vitest";

import { IMPORTANCE_STEPS, importanceFill, importanceView, sensitiveLine, sensitiveWords, stepOf } from "./weight";

describe("how much a fact matters", () => {
  test("a figure falls in one of three steps, and each step sets a figure that reads back as itself", () => {
    expect([0, 10, 34, 35, 50, 64, 65, 70, 90, 100].map(stepOf)).toEqual([0, 0, 0, 1, 1, 1, 2, 2, 2, 2]);
    expect(IMPORTANCE_STEPS.map((step) => step.label)).toEqual(["A little", "Some", "A lot"]);
    for (const [i, step] of IMPORTANCE_STEPS.entries()) expect(stepOf(step.value)).toBe(i);
  });

  test("the bar is a third for each step, and never past its ends", () => {
    expect([importanceFill(-3), importanceFill(10), importanceFill(50), importanceFill(90), importanceFill(140)]).toEqual([1 / 3, 1 / 3, 2 / 3, 1, 1]);
  });

  test("says whose word it is, in plain words and with no number", () => {
    expect(importanceView(70, "you", "your Sylo", "fact")).toMatchObject({ word: "A lot", by: "Set by you", step: 2 });
    const guess = importanceView(50, undefined, "your Sylo", "page");
    expect(guess.by).toBe("Your Sylo’s guess");
    expect(guess.heard).toBe("How much this page matters: some. Your Sylo’s guess.");
    expect(guess.heard).not.toMatch(/\d/);
  });

  test("the sensitive act says what it will do", () => {
    expect(sensitiveWords(false).label).toBe("Mark sensitive");
    expect(sensitiveWords(true).label).toBe("Unmark sensitive");
    expect(`${sensitiveWords(false).label} ${sensitiveWords(true).label}`).not.toMatch(/not sensitive/i);
    expect(sensitiveLine()).toBe("Hidden on screen and kept out of anything your Sylo does on its own. Ask, and it can still read it.");
  });
});
