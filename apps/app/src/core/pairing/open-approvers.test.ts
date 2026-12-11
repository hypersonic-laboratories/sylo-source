import { describe, expect, it } from "vitest";
import type { ApproveStep } from "./approver.ts";
import { type OpenApprover, placeForCode, trackApprover } from "./open-approvers.ts";

function screen(step: ApproveStep, typing = false): OpenApprover {
  return { step: () => step, isTyping: () => typing, takeHanded: () => undefined };
}

describe("where a code the extension handed over goes", () => {
  it("opens a sheet when no approving screen is open", () => {
    expect(placeForCode()).toEqual({ place: "none" });
  });

  it("goes to an approving screen that is open and idle", () => {
    const idle = screen("typing");
    const off = trackApprover(idle);
    expect(placeForCode()).toEqual({ place: "screen", screen: idle });
    off();
    expect(placeForCode()).toEqual({ place: "none" });
  });

  it("waits while a pairing is under way or a sheet is up", () => {
    const off = trackApprover(screen("asking"));
    expect(placeForCode()).toEqual({ place: "busy" });
    off();
  });

  it("takes the code on an ended screen, whatever its last typed code was", () => {
    const off = trackApprover({ step: () => "ended", isTyping: () => false, takeHanded: () => undefined });
    expect(placeForCode().place).toBe("screen");
    off();
  });

  it("waits while the person is part way through typing a code, so it never wipes what they typed", () => {
    const off = trackApprover(screen("typing", true));
    expect(placeForCode()).toEqual({ place: "busy" });
    off();
  });
});
