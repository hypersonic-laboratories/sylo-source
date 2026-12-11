import { describe, expect, it } from "vitest";
import { isThisMac, REMOTE_SWITCH, remoteToggle } from "./remote";

describe("Code on this Mac", () => {
  it("shows what the Mac said, and the person's choice only while the Mac decides", () => {
    expect(remoteToggle(false, null, null)).toEqual({ value: false, busy: false });
    expect(remoteToggle(true, null, null)).toEqual({ value: true, busy: false });
    expect(remoteToggle(false, true, "remote")).toEqual({ value: true, busy: true });
    expect(remoteToggle(false, true, "awake")).toEqual({ value: false, busy: false });
  });

  it("says it plainly", () => {
    expect(REMOTE_SWITCH.title).toBe("Code on this Mac");
    expect(`${REMOTE_SWITCH.title} ${REMOTE_SWITCH.line}`).not.toMatch(/agent|assistant|bot|—/i);
  });

  it("offers the switch on the page of this Mac only, while it is linked", () => {
    expect(isThisMac({ linked: true, machine: "m1" }, { machine: "m1" })).toBe(true);
    expect(isThisMac({ linked: true, machine: "m1" }, { machine: "m2" })).toBe(false);
    expect(isThisMac({ linked: true }, {})).toBe(false);
    expect(isThisMac({ linked: false, machine: "m1" }, { machine: "m1" })).toBe(false);
    expect(isThisMac(null, { machine: "m1" })).toBe(false);
  });
});
