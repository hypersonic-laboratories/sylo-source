import { describe, expect, it, vi } from "vitest";

import { ANDROID_LINGER_MS, sweepAfterShare, sweepsOnLeaving } from "./kitCopyLinger";

describe("when the Kit's PDF copy is removed after the share sheet", () => {
  it("is at once on iOS, where the sheet has finished when the share resolves", () => {
    const sweep = vi.fn();
    const later = vi.fn();
    sweepAfterShare("ios", sweep, later);
    expect(sweep).toHaveBeenCalledTimes(1);
    expect(later).not.toHaveBeenCalled();
  });

  it("is not within the first minutes on Android, so a slow share target can still read it, and is swept after the linger", () => {
    vi.useFakeTimers();
    try {
      const sweep = vi.fn();
      sweepAfterShare("android", sweep);
      vi.advanceTimersByTime(5 * 60_000);
      expect(sweep).not.toHaveBeenCalled();
      vi.advanceTimersByTime(ANDROID_LINGER_MS);
      expect(sweep).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("is not swept by leaving the Kit screen on Android: the person returns from a share and taps on at once, and a slow target is still reading", () => {
    expect(sweepsOnLeaving("android")).toBe(false);
    expect(sweepsOnLeaving("ios")).toBe(true);
  });
});
