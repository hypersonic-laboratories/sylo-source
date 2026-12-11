import { describe, expect, it } from "vitest";

import { frontMove, leavesAfter } from "./locked-front";

const base = { face: "closed", phase: "closed", hasCheck: true, hasPassword: true, asked: false } as const;

describe("what Locked does as it comes to the front", () => {
  it("asks the device's check first, the password where there is no check", () => {
    expect(frontMove(base)).toBe("check");
    expect(frontMove({ ...base, hasCheck: false })).toBe("password");
    expect(frontMove({ ...base, hasCheck: false, hasPassword: false })).toBe("stay");
  });
  it("waits for the record, and asks nothing once asked, open or checking", () => {
    for (const face of ["starting", "checking", "waiting"] as const) expect(frontMove({ ...base, face })).toBe("wait");
    expect(frontMove({ ...base, asked: true })).toBe("stay");
    expect(frontMove({ ...base, phase: "open" })).toBe("stay");
    expect(frontMove({ ...base, phase: "checking" })).toBe("stay");
  });
  it("never asks where the view says something else (set-up, a reason, not here)", () => {
    for (const face of ["setup", "why", "elsewhere", "none"] as const) expect(frontMove({ ...base, face })).toBe("stay");
  });
  it("leaves only after a cancelled check", () => {
    expect(leavesAfter("cancelled")).toBe(true);
    for (const why of ["failed", "unreadable", "missing", null] as const) expect(leavesAfter(why)).toBe(false);
  });
});
