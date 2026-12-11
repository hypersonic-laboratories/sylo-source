// When a message that has not been taken counts as "still sending" (./still-sending.ts): 15 s from when it was written, not from when its row mounted,
// and not before the app has been back in front long enough to reach your Sylo again.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NOT_SENT_AFTER_MS, STILL_SENDING_MS } from "./send-foot";
import { sendingFor, stuckIn, unconfirmedIn, watchStuck } from "./still-sending";

const AT = Date.UTC(2026, 9, 27, 12, 0, 0);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(AT);
});
afterEach(() => {
  vi.useRealTimers();
});

const clockAt =
  (written: number, extra: { resumedAt?: number; connecting?: boolean } = {}) =>
  () => ({
    at: written,
    resumedAt: extra.resumedAt ?? 0,
    connecting: extra.connecting ?? false,
    now: Date.now(),
  });

describe("how long a message has been on its way", () => {
  it("counts from when it was written", () => {
    expect(sendingFor({ at: AT - 4000, resumedAt: 0, now: AT })).toBe(4000);
    expect(stuckIn({ at: AT - 4000, resumedAt: 0, connecting: false, now: AT })).toBe(STILL_SENDING_MS - 4000);
  });

  it("is already due for a message written long ago (a row that mounts late is not given a fresh 15 s)", () => {
    expect(stuckIn({ at: AT - 60_000, resumedAt: 0, connecting: false, now: AT })).toBe(0);
  });

  it("counts from the app's return to the front when that is later, so a wake-up does not fire before the connection is back", () => {
    expect(sendingFor({ at: AT - 600_000, resumedAt: AT - 1000, now: AT })).toBe(1000);
    expect(stuckIn({ at: AT - 600_000, resumedAt: AT - 1000, connecting: false, now: AT })).toBe(STILL_SENDING_MS - 1000);
  });

  it("waits while a connection attempt is under way", () => {
    expect(stuckIn({ at: AT - 60_000, resumedAt: 0, connecting: true, now: AT })).toBeNull();
  });
});

describe("the 15 s timer", () => {
  it("fires once, 15 s after the message was written", () => {
    const stuck = vi.fn();
    watchStuck(clockAt(AT), stuck);
    vi.advanceTimersByTime(STILL_SENDING_MS - 1);
    expect(stuck).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(stuck).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(60_000);
    expect(stuck).toHaveBeenCalledTimes(1);
  });

  it("is a row that mounts again counting from the message, not from the mount: 9 s old, it fires 6 s later", () => {
    const stuck = vi.fn();
    watchStuck(clockAt(AT - 9000), stuck);
    vi.advanceTimersByTime(5999);
    expect(stuck).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(stuck).toHaveBeenCalledTimes(1);
  });

  it("fires at once for a message that is already past 15 s", () => {
    const stuck = vi.fn();
    watchStuck(clockAt(AT - 40_000), stuck);
    expect(stuck).toHaveBeenCalledTimes(1);
  });

  it("does not fire when cancelled (the message was taken)", () => {
    const stuck = vi.fn();
    const cancel = watchStuck(clockAt(AT), stuck);
    vi.advanceTimersByTime(10_000);
    cancel();
    vi.advanceTimersByTime(60_000);
    expect(stuck).not.toHaveBeenCalled();
  });

  it("reads the clock again when it fires: a timer that slept in the background does not trust that its time has come", () => {
    const stuck = vi.fn();
    let now = AT;
    let resumedAt = 0;
    let due: (() => void) | undefined;
    const timers = {
      setTimeout: (run: () => void) => {
        due = run;
        return 1;
      },
      clearTimeout: () => {
        due = undefined;
      },
    };
    watchStuck(() => ({ at: AT, resumedAt, connecting: false, now }), stuck, timers);
    // the app slept through the wait and woke at 20 s: the timer fires the moment it is back, with the app only just in front again
    now = AT + 20_000;
    resumedAt = now;
    const wake = due as (() => void) | undefined;
    due = undefined;
    wake?.();
    expect(stuck).not.toHaveBeenCalled();
    // it waits the rest of the 15 s for the connection to come back, and then says it
    const rearmed = due as (() => void) | undefined;
    expect(rearmed).toBeDefined();
    now += STILL_SENDING_MS;
    rearmed?.();
    expect(stuck).toHaveBeenCalledTimes(1);
  });

  it("says nothing while connecting, and is armed again by the caller when the attempt ends", () => {
    const stuck = vi.fn();
    watchStuck(clockAt(AT - 30_000, { connecting: true }), stuck);
    vi.advanceTimersByTime(60_000);
    expect(stuck).not.toHaveBeenCalled();
    watchStuck(clockAt(AT - 30_000), stuck);
    expect(stuck).toHaveBeenCalledTimes(1);
  });
});

describe("unconfirmedIn", () => {
  it("counts NOT_SENT_AFTER_MS from the later of the writing and a Retry, and is 0 once it has passed", () => {
    expect(unconfirmedIn(1000, 0, 1000)).toBe(NOT_SENT_AFTER_MS);
    expect(unconfirmedIn(1000, 0, 1000 + NOT_SENT_AFTER_MS - 1)).toBe(1);
    expect(unconfirmedIn(1000, 0, 1000 + NOT_SENT_AFTER_MS)).toBe(0);
    // a Retry starts it again
    expect(unconfirmedIn(1000, 9000, 9000 + NOT_SENT_AFTER_MS - 1000)).toBe(1000);
    expect(unconfirmedIn(1000, 9000, 9000)).toBe(NOT_SENT_AFTER_MS);
  });
});
