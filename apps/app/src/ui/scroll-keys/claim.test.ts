import { describe, expect, it, vi } from "vitest";
import { claimScrollKeys } from "./claim";

describe("which lists take the scroll keys", () => {
  it("names the list while its screen is in front and releases it when the screen goes", () => {
    const native = { setTargets: vi.fn() };
    const release = claimScrollKeys(native, 41, true);
    expect(native.setTargets).toHaveBeenLastCalledWith([41]);
    release?.();
    expect(native.setTargets).toHaveBeenLastCalledWith([]);
  });

  it("names nothing for a list on a screen that is not in front (another tab, a covered screen)", () => {
    const native = { setTargets: vi.fn() };
    expect(claimScrollKeys(native, 41, false)).toBeUndefined();
    expect(native.setTargets).not.toHaveBeenCalled();
  });

  it("names nothing before the list's view exists, and nothing where the native side does not (the web, iOS, an older build)", () => {
    const native = { setTargets: vi.fn() };
    expect(claimScrollKeys(native, null, true)).toBeUndefined();
    expect(native.setTargets).not.toHaveBeenCalled();
    expect(claimScrollKeys(null, 41, true)).toBeUndefined();
    expect(claimScrollKeys(undefined, 41, true)).toBeUndefined();
  });

  it("restores the thread's keys when a detail opened over it closes: claim A, claim B, release B, A takes them again, release A last names none", () => {
    const native = { setTargets: vi.fn() };
    const releaseA = claimScrollKeys(native, 41, true);
    const releaseB = claimScrollKeys(native, 52, true);
    // the list that came in front last is first
    expect(native.setTargets).toHaveBeenLastCalledWith([52, 41]);
    releaseB?.();
    expect(native.setTargets).toHaveBeenLastCalledWith([41]);
    releaseA?.();
    expect(native.setTargets).toHaveBeenLastCalledWith([]);
  });

  it("releases only its own, whatever order the screens go in", () => {
    const native = { setTargets: vi.fn() };
    const first = claimScrollKeys(native, 41, true);
    const second = claimScrollKeys(native, 52, true);
    first?.();
    expect(native.setTargets).toHaveBeenLastCalledWith([52]);
    second?.();
    expect(native.setTargets).toHaveBeenLastCalledWith([]);
  });

  it("a list that comes in front again (its screen regained the focus) goes first, once", () => {
    const native = { setTargets: vi.fn() };
    const a = claimScrollKeys(native, 41, true);
    const b = claimScrollKeys(native, 52, true);
    const again = claimScrollKeys(native, 41, true);
    expect(native.setTargets).toHaveBeenLastCalledWith([41, 52]);
    again?.();
    expect(native.setTargets).toHaveBeenLastCalledWith([52]);
    a?.();
    b?.();
    expect(native.setTargets).toHaveBeenLastCalledWith([]);
  });
});
