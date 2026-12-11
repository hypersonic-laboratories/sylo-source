import { describe, expect, it } from "vitest";
import { AWAKE, awakeToggle } from "./awake";

describe("keeping the Mac awake", () => {
  it("shows what the Mac said, and the person's choice only while the Mac decides", () => {
    expect(awakeToggle(false, null, null)).toEqual({ value: false, busy: false });
    expect(awakeToggle(true, null, null)).toEqual({ value: true, busy: false });
    expect(awakeToggle(false, true, "awake")).toEqual({ value: true, busy: true });
    // Another control's request leaves it as the Mac said.
    expect(awakeToggle(false, true, "login")).toEqual({ value: false, busy: false });
    expect(awakeToggle(true, null, "awake")).toEqual({ value: true, busy: true });
  });

  it("says it in one short line", () => {
    expect(AWAKE.line.length).toBeLessThan(120);
  });
});
