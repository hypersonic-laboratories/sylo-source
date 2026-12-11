// What couldn't be had for a passing reason is asked for again by one rule (client protocol, rule 444): at each opening, and twice while the connection
// stays open (5 s, then 30 s), counted afresh by an opening or a good answer, and never for a final answer.
import { describe, expect, it, vi } from "vitest";

import { askAgain } from "./ask-again.ts";

function rig() {
  const heard = new Set<() => void>();
  const retry = vi.fn();
  const watch = vi.fn((opened: () => void) => {
    heard.add(opened);
    return () => heard.delete(opened);
  });
  vi.useFakeTimers();
  const again = askAgain(watch, retry);
  return {
    again,
    retry,
    watch,
    heard,
    open: () => {
      for (const h of [...heard]) {
        h();
      }
    },
  };
}

describe("asking again", () => {
  it("asks once at 5 s and once at 30 s after a failure on an open connection, then no more", () => {
    const r = rig();
    r.again.phase("failed");
    vi.advanceTimersByTime(4_999);
    expect(r.retry).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(r.retry).toHaveBeenCalledTimes(1);
    r.again.phase("loading");
    r.again.phase("failed");
    vi.advanceTimersByTime(29_999);
    expect(r.retry).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(r.retry).toHaveBeenCalledTimes(2);
    r.again.phase("loading");
    r.again.phase("failed");
    vi.advanceTimersByTime(10 * 60_000);
    expect(r.retry).toHaveBeenCalledTimes(2);
    r.again.stop();
    vi.useRealTimers();
  });

  it("asks at once each time the connection opens, with a fresh count", () => {
    const r = rig();
    r.again.phase("failed");
    r.open();
    expect(r.retry).toHaveBeenCalledTimes(1);
    r.again.phase("loading");
    r.again.phase("failed");
    vi.advanceTimersByTime(5_000);
    expect(r.retry).toHaveBeenCalledTimes(2);
    r.again.phase("loading");
    r.again.phase("failed");
    r.open();
    r.again.phase("loading");
    r.again.phase("failed");
    vi.advanceTimersByTime(5_000);
    expect(r.retry).toHaveBeenCalledTimes(4);
    r.again.stop();
    vi.useRealTimers();
  });

  it("asks for nothing while loading, once ready, or on a final answer, and lets go of the watch", () => {
    const r = rig();
    r.again.phase("loading");
    expect(r.watch).not.toHaveBeenCalled();
    r.again.phase("failed");
    expect(r.heard.size).toBe(1);
    r.again.phase("gone");
    expect(r.heard.size).toBe(0);
    vi.advanceTimersByTime(60_000);
    r.open();
    expect(r.retry).not.toHaveBeenCalled();
    r.again.phase("failed");
    r.again.phase("ready");
    r.again.phase("failed");
    vi.advanceTimersByTime(5_000);
    expect(r.retry).toHaveBeenCalledTimes(1);
    r.again.stop();
    expect(r.heard.size).toBe(0);
    vi.useRealTimers();
  });

  it("a failure that answers before the screen shows loading is armed again by the next call", () => {
    const r = rig();
    r.again.phase("failed");
    vi.advanceTimersByTime(5_000);
    expect(r.retry).toHaveBeenCalledTimes(1);
    r.again.phase("failed");
    vi.advanceTimersByTime(30_000);
    expect(r.retry).toHaveBeenCalledTimes(2);
    r.again.stop();
    vi.useRealTimers();
  });
});
