import { describe, expect, it } from "vitest";

import { carriedFocus, hasKeyboard, heardFocus, type StepFocus } from "./focus.ts";

type Step = "email" | "code";
const none: StepFocus<Step> = { step: "email", on: false };

describe("which of sign-in's steps has the keyboard", () => {
  it("a field takes it and loses it", () => {
    const typing = heardFocus(none, "email", true);
    expect(hasKeyboard(typing, "email")).toBe(true);
    expect(hasKeyboard(heardFocus(typing, "email", false), "email")).toBe(false);
  });

  it("a loss said late by the step that has gone never untucks the one come in", () => {
    const onCode = heardFocus(none, "code", true);
    expect(heardFocus(onCode, "email", false)).toBe(onCode);
    expect(hasKeyboard(onCode, "code")).toBe(true);
  });
});

describe("the keyboard handed from the address to the code", () => {
  const typing: StepFocus<Step> = { step: "email", on: true };

  it("is the code's from the render that shows the code, before its field has said so: the companion never untucks in between", () => {
    const now = carriedFocus(typing, "code", true);
    expect(now).toEqual({ step: "code", on: true });
    expect(hasKeyboard(now, "code")).toBe(true);
    // without the hand-over, the render that shows the code had no keyboard on record
    expect(hasKeyboard(typing, "code")).toBe(false);
  });

  it("changes nothing while the step stays, so a render never sets it again", () => {
    expect(carriedFocus(typing, "email", false)).toBe(typing);
    const onCode = carriedFocus(typing, "code", true);
    expect(carriedFocus(onCode, "code", true)).toBe(onCode);
  });

  it("is not made up where there was none: the code opened with the keyboard down waits for its own field", () => {
    expect(carriedFocus(none, "code", true)).toBe(none);
    expect(hasKeyboard(carriedFocus(none, "code", true), "code")).toBe(false);
  });

  it("is not handed back: the address never takes the keyboard by itself, so Wrong email? lets it go", () => {
    const onCode: StepFocus<Step> = { step: "code", on: true };
    const back = carriedFocus(onCode, "email", false);
    expect(back).toBe(onCode);
    expect(hasKeyboard(back, "email")).toBe(false);
  });

  it("then follows the code's own field: its blur at the end untucks the companion, and the address's late blur does not", () => {
    const onCode = carriedFocus(typing, "code", true);
    expect(heardFocus(onCode, "email", false)).toBe(onCode);
    expect(hasKeyboard(heardFocus(onCode, "code", false), "code")).toBe(false);
  });
});
