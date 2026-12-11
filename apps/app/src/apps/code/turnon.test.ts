import { describe, expect, it, vi } from "vitest";

import { turnOn } from "./turnon";

describe("turning Remote on", () => {
  it("on a Mac with Sylo's own window, asks the Mac first and adds Remote only once it said yes", async () => {
    const add = vi.fn();
    const set = vi.fn(() => Promise.resolve({ ok: true, saved: true }));
    expect(await turnOn(add, { here: true, on: false, set })).toBe(true);
    expect(set).toHaveBeenCalledWith(true);
    expect(add).toHaveBeenCalledTimes(1);
  });

  it("changes nothing when the Mac says no, does not keep it, or cannot be asked", async () => {
    for (const answer of [{ ok: false }, { ok: true, saved: false }, null]) {
      const add = vi.fn();
      expect(await turnOn(add, { here: true, on: false, set: () => Promise.resolve(answer) })).toBe(false);
      expect(add).not.toHaveBeenCalled();
    }
  });

  it("does not ask a Mac that already has it on, nor a phone or a browser, which have no switch of their own", async () => {
    for (const mac of [
      { here: true, on: true },
      { here: false, on: false },
    ]) {
      const add = vi.fn();
      const set = vi.fn(() => Promise.resolve({ ok: true, saved: true }));
      expect(await turnOn(add, { ...mac, set })).toBe(true);
      expect(set).not.toHaveBeenCalled();
      expect(add).toHaveBeenCalledTimes(1);
    }
  });
});
