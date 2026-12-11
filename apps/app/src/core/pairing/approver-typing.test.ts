import { describe, expect, it } from "vitest";
import { ApproveCore } from "./approver.ts";

describe("a code typed before the typing wait has started", () => {
  it("is taken, not dropped", () => {
    const core = new ApproveCore({ device: async () => undefined, backend: {} as never });
    expect(core.getSnapshot().step).toBe("idle");
    core.setTyped("K7MPQ-9");
    expect(core.getSnapshot()).toMatchObject({ step: "typing", typed: "K7MPQ-9" });
  });
});

describe("Back from the field to Add a device's first page", () => {
  it("leaves the core idle, ready to type or show again", () => {
    const core = new ApproveCore({ device: async () => undefined, backend: {} as never });
    core.type();
    core.setTyped("K7MPQ-9");
    core.stop();
    expect(core.getSnapshot()).toEqual({ step: "idle", typed: "" });
    core.type();
    expect(core.getSnapshot()).toMatchObject({ step: "typing", typed: "" });
  });
  it("does nothing once the core is past the field", () => {
    const core = new ApproveCore({ device: async () => undefined, backend: {} as never });
    core.stop();
    expect(core.getSnapshot().step).toBe("idle");
  });
});
