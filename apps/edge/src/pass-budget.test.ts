// The budget a background pass is held to and what a unit that made nothing remembers: each fails when its guard is put back to what it was.
import { describe, expect, it, vi } from "vitest";
import { AlarmSteps } from "./alarm-steps.ts";
import { ALARM_LIMITS, BACKOFF_FIRST_MS, BACKOFF_MAX_MS, Backoff, PASS_LIMITS, PassBudget } from "./pass-budget.ts";

const kvOf = () => {
  const held = new Map<string, unknown>();
  return { get: (key: string) => held.get(key), put: (key: string, value: unknown) => void held.set(key, structuredClone(value)) };
};

describe("a pass's budget", () => {
  it("is over on opens or rows, and a pass is over as soon as the event is; time is measured and never a limit", () => {
    const meter = { opens: 0, rows: 0 };
    let at = 0;
    const event = new PassBudget(meter, ALARM_LIMITS, () => at);
    const pass = event.forPass();
    expect(pass.over()).toBe(false);
    meter.rows = PASS_LIMITS.rows;
    expect(pass.over()).toBe(true);
    expect(event.over()).toBe(false);
    meter.rows = 0;
    at = 10 * 60_000;
    expect(event.over()).toBe(false);
    expect(event.spent().ms).toBe(10 * 60_000);
    meter.opens = ALARM_LIMITS.opens;
    expect(event.over()).toBe(true);
    expect(event.forPass().over()).toBe(true);
  });

  it("counts from where it began", () => {
    const meter = { opens: 900, rows: 900 };
    const pass = new PassBudget(meter, PASS_LIMITS, () => 0);
    meter.opens += PASS_LIMITS.opens - 1;
    expect(pass.over()).toBe(false);
    meter.opens += 1;
    expect(pass.over()).toBe(true);
    expect(pass.spent().opens).toBe(PASS_LIMITS.opens);
  });
});

describe("a unit that made nothing waits in storage", () => {
  it("waits an hour, then twice as long up to a day, and is read again by a backoff over the same storage only once the wait is over", () => {
    const kv = kvOf();
    let now = 1_000_000;
    const first = new Backoff(kv, "k", () => now);
    expect(first.until("day:2026-10-13")).toBeUndefined();
    expect(first.failed("day:2026-10-13")).toBe(1);
    // a reset object meets the same storage
    const met = new Backoff(kv, "k", () => now);
    expect(met.until("day:2026-10-13")).toBe(now + BACKOFF_FIRST_MS);
    now += BACKOFF_FIRST_MS + 1;
    expect(met.until("day:2026-10-13")).toBeUndefined();
    expect(met.failed("day:2026-10-13")).toBe(2);
    expect(met.until("day:2026-10-13")).toBe(now + 2 * BACKOFF_FIRST_MS);
    for (let n = 0; n < 10; n += 1) {
      met.failed("day:2026-10-13");
    }
    expect((met.until("day:2026-10-13") ?? 0) - now).toBe(BACKOFF_MAX_MS);
    met.reset(["day:2026-10-13"]);
    expect(met.until("day:2026-10-13")).toBeUndefined();
  });

  it("keeps ids and times only", () => {
    const kv = kvOf();
    new Backoff(kv, "k", () => 5).failed("week:2026-W41");
    expect(kv.get("k")).toEqual({ "week:2026-W41": { fails: 1, until: 5 + BACKOFF_FIRST_MS } });
  });
});

describe("a pass an alarm left running", () => {
  it("holds the next passes back until it ends or is taken for lost, and a step that is not a pass does not", async () => {
    let now = 0;
    const steps = new AlarmSteps({ log: () => undefined, now: () => now, lostMs: 1000 });
    vi.useFakeTimers();
    try {
      const hung = steps.run("pass:sweep", 10, () => new Promise<void>(() => {}));
      await vi.advanceTimersByTimeAsync(20);
      expect(await hung).toBe("overran");
      expect(steps.passRunning).toBe(true);
      now = 2000;
      expect(steps.passRunning).toBe(false);
      const drive = steps.run("drive", 10, () => new Promise<void>(() => {}));
      await vi.advanceTimersByTimeAsync(20);
      expect(await drive).toBe("overran");
      now = 2100;
      expect(steps.passRunning).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
