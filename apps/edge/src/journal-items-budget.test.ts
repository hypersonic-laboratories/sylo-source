import { describe, expect, it, vi } from "vitest";
import { type Asked, answerOf, forDay, item, MIN, type Rig, said, summaryAnswer, withRig } from "./journal-items-rig.ts";
import { ALARM_LIMITS, BACKOFF_FIRST_MS, PASS_LIMITS, PassBudget } from "./pass-budget.ts";

vi.mock("./turn-host.ts", () => ({ turnModel: () => undefined, labelModel: () => undefined }));

/** Three conversations on a day, so the day owes a pass. */
async function busyDay(rig: Rig, month: number, dayOfMonth: number): Promise<void> {
  rig.clock.at = Date.UTC(2026, month, dayOfMonth, 10, 0);
  await said(rig, "alpha: fix the gate");
  rig.clock.at += 5 * MIN;
  await said(rig, "beta: order dog food", "t1");
  rig.clock.at += 5 * MIN;
  await said(rig, "gamma: also the gate latch", "t2");
}

describe("a day that makes nothing waits before it is read again", () => {
  it("is not read again by the passes within its wait, and is read, and made, once the wait is over", async () => {
    let healthy = false;
    await withRig(
      "j3-backoff",
      (call) => {
        if (call.kind === "unit") {
          return answerOf(item("Errand alpha"));
        }
        if (call.kind === "day" && !healthy) {
          return "no json here";
        }
        return call.kind === "day"
          ? JSON.stringify({
              items: [item("Fix the gate and its latch", { turns: [1, 3] })],
              summary: { headline: "Gate fixed", bullets: ["Gate fixed"], still_open: [] },
            })
          : summaryAnswer;
      },
      async (rig) => {
        await busyDay(rig, 9, 13);
        rig.clock.at = Date.UTC(2026, 9, 13, 11, 0);
        await rig.desk.alarm();
        const reads = vi.spyOn(rig.items, "forDay");
        const readsOf = () => reads.mock.calls.filter(([day]) => day === "2026-10-13").length;
        rig.clock.at = Date.UTC(2026, 9, 14, 1, 0);
        for (let pass = 0; pass < 4; pass += 1) {
          await rig.desk.alarm();
          rig.clock.at += 11 * MIN;
        }
        // The first passes are the day's own tries; once they are spent the day is not opened at every alarm.
        const during = readsOf();
        expect(during).toBeGreaterThan(0);
        for (let pass = 0; pass < 3; pass += 1) {
          await rig.desk.alarm();
          rig.clock.at += 11 * MIN;
        }
        expect([during, readsOf()]).toEqual([during, during]);
        expect(await rig.items.period("day", "2026-10-13")).toBeUndefined();
        // The desk was asked to wake when the wait ends, so the day is not forgotten.
        expect(rig.wakes.some((at) => at > rig.clock.at - 60 * MIN && at <= rig.clock.at + BACKOFF_FIRST_MS * 2)).toBe(true);
        // Past the wait, and on the next local day with its tries back, the day is read again and its summary lands.
        healthy = true;
        rig.clock.at = Date.UTC(2026, 9, 15, 3, 0);
        await rig.desk.alarm();
        expect(readsOf()).toBeGreaterThan(during);
        expect(await rig.items.period("day", "2026-10-13")).toMatchObject({ headline: "Gate fixed" });
        expect(await forDay(rig, "2026-10-13")).toHaveLength(1);
      },
    );
  });
});

describe("a pass stops once it has opened its budget of records", () => {
  it("makes some days now and the rest over the next passes, none left unmade", async () => {
    await withRig(
      "j3-budget",
      (call: Asked) => {
        if (call.kind === "unit") {
          return answerOf(item("Errand alpha"));
        }
        if (call.kind === "day") {
          // Each day's pass opens its whole record: stand for it in the meter.
          rig3.opened += PASS_LIMITS.opens - 100;
          return JSON.stringify({
            items: [item("Fix the gate and its latch", { turns: [1, 3] })],
            summary: { headline: "Gate fixed", bullets: ["Gate fixed"], still_open: [] },
          });
        }
        return summaryAnswer;
      },
      async (rig) => {
        rig3 = rig.flags;
        for (const dayOfMonth of [5, 6, 7, 8]) {
          await busyDay(rig, 9, dayOfMonth);
        }
        rig.clock.at = Date.UTC(2026, 9, 10, 1, 0);
        const made = async () =>
          (await Promise.all([5, 6, 7, 8].map((day) => rig.items.period("day", `2026-10-0${day}`)))).filter((each) => each !== undefined).length;
        const dayCalls = () => rig.asked.filter((each) => each.kind === "day").length;
        await rig.desk.alarm();
        // 400 opened a day against a budget of 500: two days, then the pass stops
        expect(dayCalls()).toBe(2);
        expect(await made()).toBe(2);
        expect(rig.wakes.some((at) => at > rig.clock.at && at <= rig.clock.at + 11 * MIN)).toBe(true);
        for (let pass = 0; pass < 3; pass += 1) {
          rig.clock.at += 11 * MIN;
          await rig.desk.alarm();
        }
        expect(await made()).toBe(4);
        expect(dayCalls()).toBe(4);
      },
    );
  });
});

describe("the alarm's passes share a budget of records opened", () => {
  it("is over once the meter has moved by a limit since it began, and a pass's budget is over with the event's", () => {
    const meter = { opens: 100, rows: 100 };
    const event = new PassBudget(meter, ALARM_LIMITS, () => 0);
    const pass = event.forPass();
    expect(event.over()).toBe(false);
    meter.opens += PASS_LIMITS.opens;
    expect(pass.over()).toBe(true);
    expect(event.over()).toBe(false);
    meter.opens += ALARM_LIMITS.opens - PASS_LIMITS.opens;
    expect(event.over()).toBe(true);
    expect(event.forPass().over()).toBe(true);
    expect(event.spent().opens).toBe(ALARM_LIMITS.opens);
  });
});

let rig3: Rig["flags"];
