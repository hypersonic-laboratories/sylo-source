// The mark on an opened message: its timing, and that a later one replaces it.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { clearMark, MARK_FADE_MS, MARK_HOLD_MS, markPhase, markTimes, startMark, useMessageMark } from "./open-message-mark";

describe("the mark's timing", () => {
  it("holds a couple of seconds, then eases out", () => {
    expect(markTimes(false)).toEqual({ fadeAt: MARK_HOLD_MS, endAt: MARK_HOLD_MS + MARK_FADE_MS });
    expect(MARK_HOLD_MS).toBeGreaterThanOrEqual(2000);
    expect(markPhase(0, false)).toBe("on");
    expect(markPhase(MARK_HOLD_MS - 1, false)).toBe("on");
    expect(markPhase(MARK_HOLD_MS, false)).toBe("fading");
    expect(markPhase(MARK_HOLD_MS + MARK_FADE_MS - 1, false)).toBe("fading");
    expect(markPhase(MARK_HOLD_MS + MARK_FADE_MS, false)).toBe("off");
  });

  it("has no easing with Reduce Motion: on, then gone", () => {
    expect(markTimes(true)).toEqual({ fadeAt: MARK_HOLD_MS, endAt: MARK_HOLD_MS });
    expect(markPhase(MARK_HOLD_MS - 1, true)).toBe("on");
    expect(markPhase(MARK_HOLD_MS, true)).toBe("off");
  });
});

describe("the mark held in memory", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    clearMark();
  });
  afterEach(() => {
    clearMark();
    vi.useRealTimers();
  });

  it("goes on, eases out and goes", () => {
    startMark("u-1", "my favourite beer", false);
    expect(useMessageMark.getState().mark).toEqual({ id: "u-1", quote: "my favourite beer", fading: false });
    vi.advanceTimersByTime(MARK_HOLD_MS);
    expect(useMessageMark.getState().mark?.fading).toBe(true);
    vi.advanceTimersByTime(MARK_FADE_MS);
    expect(useMessageMark.getState().mark).toBeNull();
  });

  it("never fades with Reduce Motion: it goes at the end of the hold", () => {
    startMark("u-1", undefined, true);
    vi.advanceTimersByTime(MARK_HOLD_MS - 1);
    expect(useMessageMark.getState().mark).toEqual({ id: "u-1", quote: undefined, fading: false });
    vi.advanceTimersByTime(1);
    expect(useMessageMark.getState().mark).toBeNull();
  });

  it("is replaced by a later one, whose time starts afresh", () => {
    startMark("u-1", undefined, false);
    vi.advanceTimersByTime(MARK_HOLD_MS - 100);
    startMark("a-2", undefined, false);
    vi.advanceTimersByTime(200);
    expect(useMessageMark.getState().mark).toEqual({ id: "a-2", quote: undefined, fading: false });
  });

  it("can be taken off at once", () => {
    startMark("u-1", undefined, false);
    clearMark();
    expect(useMessageMark.getState().mark).toBeNull();
    vi.advanceTimersByTime(MARK_HOLD_MS + MARK_FADE_MS);
    expect(useMessageMark.getState().mark).toBeNull();
  });
});
