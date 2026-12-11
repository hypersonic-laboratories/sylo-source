// The words a fill's `detail` may be, and the one reader that keeps them (browser-box spec, rule 80).
import { describe, expect, it } from "vitest";
import { FILL_STEPS, FOCUS_HOLDERS, fillStepWord, holderOfStep, THIEF_HOLDERS } from "./fill-steps.ts";

describe("the words a fill stopped at", () => {
  it("keeps every step word and every focus_ready holder word as it is", () => {
    for (const step of FILL_STEPS) {
      expect(fillStepWord(step), step).toBe(step);
    }
    for (const holder of FOCUS_HOLDERS) {
      expect(fillStepWord(`focus_ready.${holder}`), holder).toBe(`focus_ready.${holder}`);
    }
  });

  it("keeps nothing else: no empty holder, no field, no other step's holder, no extra part, no value-shaped string", () => {
    const refused = [
      "focus_ready.",
      "focus_ready.field",
      "focus_ready.bogus",
      "focus_insert.page",
      "focus_ready.closed_shadow.x",
      "look_top.page",
      "look_top ",
      "look_field",
      "focus_ready.closed_shadow ",
      " focus_ready.closed_shadow",
      "focus_ready.closed shadow",
      "focus_ready.ana@example.com",
      "focus_ready./path",
      "https://example.com/focus_ready",
      "a@b.c",
      "",
      "page_moved",
    ];
    for (const detail of refused) {
      expect(fillStepWord(detail), detail).toBeUndefined();
    }
    for (const detail of [undefined, null, 4, {}, ["focus_ready"]]) {
      expect(fillStepWord(detail)).toBeUndefined();
    }
  });

  it("names a thief only for a closed shadow root or a frame the box can't enter", () => {
    expect([...THIEF_HOLDERS]).toEqual(["closed_shadow", "frame_unreachable"]);
    expect(holderOfStep("focus_ready.closed_shadow")).toBe("closed_shadow");
    expect(holderOfStep("focus_ready")).toBeUndefined();
    expect(holderOfStep("focus_ready.bogus")).toBeUndefined();
    expect(holderOfStep(undefined)).toBeUndefined();
  });
});
