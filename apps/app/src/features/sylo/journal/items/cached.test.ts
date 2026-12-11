// What the Journal view keeps for its next launch: the newest days and periods, within a size, read back through the wire's own schemas.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { closeCache, openCache } from "../../../../core/cache/cache.ts";
import type { CacheSealer, CacheShelf } from "../../../../core/cache/sealed-cache.ts";
import { ITEMS_SLOT, type ItemsLike, isKeptItems, itemsToKeep, KEEP_BYTES, KEEP_DAYS, KEEP_PERIODS, KEPT_VERSION, keepItems } from "./cached";
import type { DayData, PeriodData } from "./types";

vi.mock("react-native-mmkv", () => ({ createMMKV: () => ({}) }));

function shelf(): CacheShelf {
  const bytes = new Map<string, Uint8Array>();
  const texts = new Map<string, string>();
  return {
    getBytes: (key) => bytes.get(key),
    setBytes: (key, value) => void bytes.set(key, value),
    getText: (key) => texts.get(key),
    setText: (key, value) => void texts.set(key, value),
    remove: (key) => void (bytes.delete(key), texts.delete(key)),
    clear: () => (bytes.clear(), texts.clear()),
  };
}
const sealer: CacheSealer = { owner: "a.d1", seal: (_slot, plain) => plain, open: (_slot, envelope) => envelope };
const TODAY = "2026-11-04";

const day = (d: string, n = 2, over: Partial<DayData> = {}): DayData => ({
  day: d,
  items: Array.from({ length: n }, (_, i) => ({ id: `i${i + 1}`, day: d, at: 5, updatedAt: 5, ask: `Ask ${i + 1}`, state: "done" as const, n: 1 })),
  more: false,
  live: [{ group: "tasks", line: "Comparing baggage fees", since: 3 }],
  at: 9,
  ...over,
});
const period = (kind: PeriodData["kind"], key: string): PeriodData => ({
  kind,
  key,
  state: "ready",
  summary: { kind, key, headline: "Settled in", bullets: ["One thing"], stillOpen: [], at: 7 },
  days: [{ day: "2026-11-02", count: 3, groups: { chat: 2, tasks: 1 } }],
  parts: [{ kind: "day", key: "2026-11-02", count: 3, headline: "A day" }],
  at: 9,
});

describe("what the Journal view keeps", () => {
  it("keeps the newest days and periods, and never what is still going", () => {
    const days = Object.fromEntries(["2026-11-04", "2026-11-03", "2026-11-02", "2026-11-01", "2026-10-31"].map((d) => [d, day(d)]));
    const kept = itemsToKeep(days, { "year:2026": period("year", "2026") }, TODAY);
    expect(kept.v).toBe(KEPT_VERSION);
    expect(kept.days.map((d) => d.day)).toEqual(["2026-11-04", "2026-11-03", "2026-11-02"]);
    expect(kept.days).toHaveLength(KEEP_DAYS);
    expect(kept.days.every((d) => d.live.length === 0)).toBe(true);
    expect(isKeptItems(kept)).toBe(true);
  });

  it("keeps the year, then the months, then the weeks, at most KEEP_PERIODS", () => {
    const periods: Record<string, PeriodData> = { "year:2026": period("year", "2026") };
    for (let m = 1; m <= 12; m++) periods[`month:2026-${String(m).padStart(2, "0")}`] = period("month", `2026-${String(m).padStart(2, "0")}`);
    for (let w = 0; w < 10; w++) {
      const monday = new Date(Date.UTC(2026, 9, 5 + 7 * w)).toISOString().slice(0, 10);
      periods[`week:${monday}`] = period("week", monday);
    }
    const kept = itemsToKeep({}, periods, TODAY);
    expect(kept.periods).toHaveLength(KEEP_PERIODS);
    expect(kept.periods[0]?.kind).toBe("year");
    expect(kept.periods.slice(1, 13).every((p) => p.kind === "month")).toBe(true);
  });

  it("stops at KEEP_BYTES, letting the oldest days go first", () => {
    const fat = "x".repeat(150);
    const days = Object.fromEntries(
      ["2026-11-04", "2026-11-03", "2026-11-02"].map((d) => [
        d,
        day(d, 40, {
          items: Array.from({ length: 40 }, (_, i) => ({
            id: `i${i + 1}`,
            day: d,
            at: 5,
            updatedAt: 5,
            ask: fat,
            done: fat.repeat(3),
            state: "done" as const,
            n: 1,
          })),
        }),
      ]),
    );
    const kept = itemsToKeep(days, {}, TODAY);
    expect(JSON.stringify(kept).length).toBeLessThanOrEqual(KEEP_BYTES + 200);
    expect(kept.days[0]?.day).toBe("2026-11-04");
  });

  it("keeps a period's apps, its parts' groups, a summary made again and a summary being made, as the wire has them", () => {
    const apps = {
      ...period("month", "2026-10"),
      state: "making" as const,
      summary: undefined,
      days: [{ day: "2026-10-05", count: 3, groups: { app: 3 }, apps: { "a-expenses": 3 } }],
      parts: [{ kind: "week" as const, key: "2026-10-05", count: 3, groups: { app: 3 }, apps: { "a-expenses": 3 } }],
    };
    const stale = {
      ...period("week", "2026-10-26"),
      summary: { kind: "week" as const, key: "2026-10-26", headline: "Settled in", bullets: [], stillOpen: [], at: 7, stale: true as const },
    };
    const kept = itemsToKeep({}, { "month:2026-10": apps, "week:2026-10-26": stale }, TODAY);
    expect(isKeptItems(JSON.parse(JSON.stringify(kept)))).toBe(true);
    expect(kept.periods.find((p) => p.kind === "month")?.parts[0]?.apps).toEqual({ "a-expenses": 3 });
    expect(kept.periods.find((p) => p.kind === "week")?.summary?.stale).toBe(true);
    // apps that are not a hub app's, or more than the group holds, are not the wire's
    expect(
      isKeptItems({
        v: KEPT_VERSION,
        days: [],
        periods: [{ ...apps, days: [{ day: "2026-10-05", count: 3, groups: { app: 1 }, apps: { "a-expenses": 3 } }] }],
      }),
    ).toBe(false);
    expect(
      isKeptItems({ v: KEPT_VERSION, days: [], periods: [{ ...apps, days: [{ day: "2026-10-05", count: 3, groups: { app: 3 }, apps: { tasks: 3 } }] }] }),
    ).toBe(false);
  });

  it("refuses a shape the wire would not take", () => {
    expect(isKeptItems({ v: KEPT_VERSION, days: [{ ...day(TODAY), items: [{ id: "x" }] }], periods: [] })).toBe(false);
    expect(isKeptItems({ v: 0, days: [], periods: [] })).toBe(false);
    expect(isKeptItems(null)).toBe(false);
    expect(isKeptItems({ v: KEPT_VERSION, days: [], periods: [{ ...period("week", "2026-11-02"), kind: "day" }] })).toBe(false);
  });

  it("holds a kept period to the wire's own rules: a summary exactly when ready, and the period's own", () => {
    const ready = period("week", "2026-11-02");
    const check = (periods: unknown[], days: unknown[] = []) => isKeptItems({ v: KEPT_VERSION, days, periods });
    expect(check([ready])).toBe(true);
    expect(check([{ ...ready, summary: undefined }])).toBe(false);
    expect(check([{ ...ready, state: "none" }])).toBe(false);
    expect(check([{ ...ready, state: "none", summary: undefined }])).toBe(true);
    expect(check([{ ...ready, summary: { ...ready.summary, key: "2026-10-26" } }])).toBe(false);
    expect(check([{ ...ready, summary: { ...ready.summary, kind: "month", key: "2026-11" } }])).toBe(false);
    expect(check([{ ...ready, key: "2026-11-03", summary: { ...ready.summary, key: "2026-11-03" } }])).toBe(false);
    // a day's items are its own and its summary is the day's
    expect(check([], [{ ...day(TODAY), items: day("2026-11-03").items }])).toBe(false);
    expect(check([], [{ ...day(TODAY), summary: { ...ready.summary, kind: "day", key: "2026-11-03" } }])).toBe(false);
    expect(check([], [{ ...day(TODAY), summary: { ...ready.summary, kind: "day", key: TODAY } }])).toBe(true);
  });
});

describe("the slot", () => {
  type S = { days: Readonly<Record<string, DayData>>; periods: Readonly<Record<string, PeriodData>>; live: boolean; today: string };
  function fake(initial: S): ItemsLike & { set: (next: Partial<S>) => void; state: () => S } {
    let state = initial;
    const listeners = new Set<(s: S, p: S) => void>();
    return {
      getState: () => state,
      setState: (p) => void (state = { ...state, ...p }),
      subscribe: (l) => (listeners.add(l), () => listeners.delete(l)),
      set: (next) => {
        const prev = state;
        state = { ...state, ...next };
        for (const l of listeners) l(state, prev);
      },
      state: () => state,
    };
  }
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    closeCache({ wipe: false });
    vi.useRealTimers();
  });

  it("restores what was kept when nothing live is here, and writes only what your Sylo said", () => {
    const shared = shelf();
    const first = fake({ days: {}, periods: {}, live: false, today: TODAY });
    keepItems(first);
    openCache(sealer, shared);
    first.set({ days: { [TODAY]: day(TODAY) }, periods: { "week:2026-11-02": period("week", "2026-11-02") }, live: true });
    vi.advanceTimersByTime(2_000);
    closeCache({ wipe: false });

    const next = fake({ days: {}, periods: {}, live: false, today: TODAY });
    keepItems(next);
    openCache(sealer, shared);
    expect(next.state().days[TODAY]?.items).toHaveLength(2);
    // "Working now" is only true while your Sylo is saying it: an offline launch hours later must not draw it
    expect(next.state().days[TODAY]?.live).toEqual([]);
    expect(next.state().periods["week:2026-11-02"]?.summary?.headline).toBe("Settled in");
    // a restore is not your Sylo's word: it is never written back as if it were
    expect(next.state().live).toBe(false);
    expect(ITEMS_SLOT).toBe("journal-items");
  });

  it("does not put the cache over what your Sylo already said", () => {
    const shared = shelf();
    const first = fake({ days: {}, periods: {}, live: false, today: TODAY });
    keepItems(first);
    openCache(sealer, shared);
    first.set({ days: { [TODAY]: day(TODAY, 5) }, live: true });
    vi.advanceTimersByTime(2_000);
    closeCache({ wipe: false });
    const live = fake({ days: { [TODAY]: day(TODAY, 1) }, periods: {}, live: true, today: TODAY });
    keepItems(live);
    openCache(sealer, shared);
    expect(live.state().days[TODAY]?.items).toHaveLength(1);
  });
});
