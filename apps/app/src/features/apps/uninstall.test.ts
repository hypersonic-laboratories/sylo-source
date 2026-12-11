import { describe, expect, it, vi } from "vitest";

import { podRemoved } from "./uninstall";

describe("podRemoved", () => {
  it("counts a registry-only app (no record entry) as removed without touching the record", () => {
    const remove = vi.fn(() => false);
    expect(podRemoved(true, false, remove)).toBe(true);
    expect(remove).not.toHaveBeenCalled();
  });
  it("needs the record entry out when there is one", () => {
    expect(podRemoved(true, true, () => true)).toBe(true);
    expect(podRemoved(true, true, () => false)).toBe(false);
  });
  it("is not removed when the registry did not take it", () => {
    const remove = vi.fn(() => true);
    expect(podRemoved(false, true, remove)).toBe(false);
    expect(remove).not.toHaveBeenCalled();
  });
});
