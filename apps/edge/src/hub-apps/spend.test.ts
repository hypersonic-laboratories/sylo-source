// What each Hub tool app's AI calls cost, by UTC day: numbers only, the last 14 days, said once per ended day, in Sparks at the account's one rate.
import { describe, expect, it } from "vitest";
import type { LogFields } from "../log.ts";
import { SPARKS_PER_USD } from "../sparks.ts";
import { APP_SPEND_DAYS_KEPT, AppSpendLog } from "./spend.ts";

const DAY = 86_400_000;
const START = Date.UTC(2026, 10, 1, 12);

function rig() {
  const store = new Map<string, unknown>();
  const logged: { event: string; fields: LogFields }[] = [];
  const clock = { now: START };
  const log = new AppSpendLog(
    { get: (key) => store.get(key), put: (key, value) => void store.set(key, structuredClone(value)) },
    () => clock.now,
    (event, fields) => logged.push({ event, fields }),
  );
  return { log, store, logged, clock };
}

describe("the cost of an app's AI calls by day", () => {
  it("adds a day's calls for an app, and tells them in Sparks at the account's rate, today", () => {
    const { log, clock } = rig();
    log.book("meeting-notes", 0.002, 1);
    log.book("meeting-notes", 0.001, 1);
    log.book("other-app", 0.5, 1);
    expect(log.today("meeting-notes")).toBe(Math.ceil(0.003 * SPARKS_PER_USD));
    clock.now += 3 * DAY;
    expect(log.today("meeting-notes")).toBe(0);
    log.book("meeting-notes", 0.004, 1);
    expect(log.today("meeting-notes")).toBe(Math.ceil(0.004 * SPARKS_PER_USD));
    expect(log.today("nothing-yet")).toBe(0);
  });

  it("says each ended day once, as numbers and the app's id only, on the first booking after it", () => {
    const { log, logged, clock } = rig();
    log.book("meeting-notes", 0.002, 2);
    log.book("meeting-notes", 0.001, 1);
    expect(logged).toEqual([]);
    clock.now += DAY;
    log.book("meeting-notes", 0.01, 1);
    expect(logged).toEqual([{ event: "hubapp.spend", fields: { day: "2026-11-01", app: "meeting-notes", micro_usd: 3000, usd: 0.003, calls: 3 } }]);
    log.book("meeting-notes", 0.01, 1);
    expect(logged).toHaveLength(1);
  });

  it("keeps the last 14 days and no more", () => {
    const { log, store, clock } = rig();
    for (let day = 0; day < APP_SPEND_DAYS_KEPT + 6; day += 1) {
      log.book("meeting-notes", 0.001, 1);
      clock.now += DAY;
    }
    const held = store.get("hubapp.spend") as { days: Record<string, unknown> };
    expect(Object.keys(held.days)).toHaveLength(APP_SPEND_DAYS_KEPT);
    expect(Object.keys(held.days).sort()[0]).toBe("2026-11-07");
  });

  it("counts a call that cost nothing, and counts a bad number as nothing", () => {
    const { log, store } = rig();
    log.book("meeting-notes", 0, 1);
    log.book("meeting-notes", Number.NaN, 0);
    log.book("meeting-notes", -3, Number.NaN);
    log.book("Not An Id", 1, 1);
    const held = store.get("hubapp.spend") as { days: Record<string, Record<string, number[]>> };
    expect(held.days["2026-11-01"]).toEqual({ "meeting-notes": [0, 1] });
    expect(log.today("meeting-notes")).toBe(0);
  });

  it("reads a damaged value as nothing rather than failing", () => {
    const { log, store } = rig();
    store.set("hubapp.spend", { days: { "2026-11-01": { "meeting-notes": ["x", -1], bad: 3 }, nonsense: {} }, said: 4 });
    expect(log.today("meeting-notes")).toBe(0);
    log.book("meeting-notes", 0.001, 1);
    expect(log.today("meeting-notes")).toBeGreaterThan(0);
  });
});
