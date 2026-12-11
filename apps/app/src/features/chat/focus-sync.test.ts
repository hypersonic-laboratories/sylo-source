import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FOCUS_SYNC_MS, syncFocusedLayout } from "./focus-sync";

describe("syncFocusedLayout", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("is true once the keyboard controller has measured the field again", async () => {
    await expect(syncFocusedLayout(async () => undefined)).resolves.toBe(true);
  });

  it("waits out a measure that never comes back, and goes on", async () => {
    const synced = syncFocusedLayout(() => new Promise<void>(() => undefined));
    await vi.advanceTimersByTimeAsync(FOCUS_SYNC_MS);
    await expect(synced).resolves.toBe(false);
  });

  // GlitchTip 13: the command went to the provider's view after it was gone, `dispatchCommand(null)` threw a TypeError inside the
  // controller's async `update`, and Chat's reveal, which nothing awaits, rejected unhandled
  it("never rejects when the measure fails", async () => {
    const rejected = syncFocusedLayout(() => Promise.reject(new TypeError("Cannot read property '_nativeTag' of null")));
    await expect(rejected).resolves.toBe(false);
  });

  it("never throws when the measure throws before it returns a promise", async () => {
    const thrown = syncFocusedLayout(() => {
      throw new TypeError("Cannot read property '_nativeTag' of null");
    });
    await expect(thrown).resolves.toBe(false);
  });

  it("leaves no timer behind once the measure came back", async () => {
    await syncFocusedLayout(async () => undefined);
    expect(vi.getTimerCount()).toBe(0);
  });
});
