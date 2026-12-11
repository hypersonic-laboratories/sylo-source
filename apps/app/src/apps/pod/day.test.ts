import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { msToMidnight, watchDay } from "./day";

const ZONE = "America/Los_Angeles";
// the person's day by the zone, from the fake clock: what the pod's `context` answers
const dayIn = (now: number) => new Intl.DateTimeFormat("en-CA", { timeZone: ZONE }).format(now);

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

describe("an open app's day", () => {
  const setup = () => {
    vi.setSystemTime(new Date("2026-11-20T07:59:00Z")); // 11:59 PM on the 19th in Los Angeles
    const onChange = vi.fn();
    const listeners = new Set<() => void>();
    const stop = watchDay({
      read: async () => ({ timeZone: ZONE, today: dayIn(Date.now()), now: Date.now() }),
      now: () => Date.now(),
      onChange,
      onForeground: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    });
    return { onChange, stop, foreground: () => listeners.forEach((each) => each()) };
  };

  it("counts the time to the zone's own midnight", () => {
    expect(msToMidnight(Date.parse("2026-11-20T07:59:00Z"), ZONE)).toBe(60_000);
    expect(msToMidnight(Date.parse("2026-11-20T07:59:00Z"), "Not/AZone")).toBe(16 * 3_600_000 + 1 * 60_000);
  });

  it("tells once when the clock crosses the person's midnight, and not before", async () => {
    const { onChange, stop } = setup();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(onChange).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(31_000);
    expect(dayIn(Date.now())).toBe("2026-11-20");
    expect(onChange).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(onChange).toHaveBeenCalledTimes(1);
    stop();
  });

  it("is not moved by UTC's midnight, which is not the person's", async () => {
    vi.setSystemTime(new Date("2026-11-19T23:59:00Z")); // 3:59 PM on the 19th in Los Angeles
    const onChange = vi.fn();
    const stop = watchDay({ read: async () => ({ timeZone: ZONE, today: dayIn(Date.now()) }), now: () => Date.now(), onChange });
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(onChange).not.toHaveBeenCalled();
    stop();
  });

  it("tells when the app returns to the foreground on a new day, though its timer slept through it", async () => {
    const { onChange, stop, foreground } = setup();
    await vi.advanceTimersByTimeAsync(0);
    vi.setSystemTime(new Date("2026-11-20T15:00:00Z")); // the timer was frozen with the app in the background
    foreground();
    await vi.advanceTimersByTimeAsync(0);
    expect(onChange).toHaveBeenCalledTimes(1);
    stop();
  });

  it("says nothing on a return the same day, and stops when stopped", async () => {
    const { onChange, stop, foreground } = setup();
    foreground();
    await vi.advanceTimersByTimeAsync(0);
    expect(onChange).not.toHaveBeenCalled();
    stop();
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(onChange).not.toHaveBeenCalled();
  });
});
