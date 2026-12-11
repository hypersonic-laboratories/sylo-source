import { describe, expect, it } from "vitest";

import { receiptShown, receiptStart, receiptStep } from "./receipt-fold";

describe("receiptStep", () => {
  it("shows a word and keeps the same state for the same word", () => {
    const shown = receiptStep(receiptStart(undefined), "Read");
    expect(shown).toEqual({ word: "Read", folding: false });
    expect(receiptStep(shown, "Read")).toBe(shown);
  });
  it("folds the line that held a word when the word goes (Sylo answered), keeping the word to draw while it folds", () => {
    const folding = receiptStep(receiptStart("Read"), undefined);
    expect(folding).toEqual({ word: "Read", folding: true });
    expect(receiptShown(folding)).toBe(true);
    expect(receiptStep(folding, undefined)).toBe(folding);
  });
  it("has nothing to fold where no word stood", () => {
    const none = receiptStart(undefined);
    expect(receiptStep(none, undefined)).toBe(none);
    expect(receiptShown(none)).toBe(false);
  });
  it("unfolds when a word comes back or changes", () => {
    const folding = receiptStep(receiptStart("Delivered"), undefined);
    expect(receiptStep(folding, "Read")).toEqual({ word: "Read", folding: false });
  });
});
