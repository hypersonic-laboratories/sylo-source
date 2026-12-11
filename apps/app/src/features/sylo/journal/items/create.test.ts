// The Journal view's store: what a read holds, how it refreshes, how it fails, and what a change on your Sylo's side reads again.
import { describe, expect, it, vi } from "vitest";

import { JournalRefusal } from "../types";
import { createItems, FRESH_MS, recordOf } from "./create";
import type { Changed, DayPage, ItemsSource, PeriodPage } from "./types";

const NOW = Date.UTC(2026, 10, 4, 12);
const item = (n: number) => ({ id: `i${n}`, day: "2026-11-04", at: NOW, updatedAt: NOW, ask: `Ask ${n}`, state: "done" as const, n: 1 });

function setup(over: Partial<ItemsSource> = {}) {
  let clock = NOW;
  const reads: string[] = [];
  const listeners = new Set<(c: Changed | "open") => void>();
  const source: ItemsSource = {
    day: async (day, after) => {
      reads.push(`day ${day}${after === undefined ? "" : ` after ${after}`}`);
      return after === undefined ? { items: [item(1), item(2)], more: true, live: [] } : { items: [item(2), item(3)], more: false, live: [] };
    },
    period: async (kind, key): Promise<PeriodPage> => {
      reads.push(`${kind} ${key}`);
      return { kind, key, state: "none", days: [], parts: [] };
    },
    changed: (on) => {
      listeners.add(on);
      return () => listeners.delete(on);
    },
    ...over,
  };
  const store = createItems(
    () => source,
    () => clock,
  );
  return { store, reads, tell: (c: Changed | "open") => listeners.forEach((l) => l(c)), tick: (ms: number) => (clock += ms), listeners };
}

describe("the Journal view's store", () => {
  it("holds a day once read, and does not ask again within the freshness window", async () => {
    const { store, reads, tick } = setup();
    await store.getState().loadDay("2026-11-04");
    expect(store.getState().days["2026-11-04"]?.items).toHaveLength(3);
    expect(store.getState().live).toBe(true);
    await store.getState().loadDay("2026-11-04");
    expect(reads).toHaveLength(2);
    tick(FRESH_MS + 1);
    await store.getState().loadDay("2026-11-04");
    expect(reads).toHaveLength(4);
  });

  it("holds a past day your Sylo holds nothing of as an empty day, not a failure: stepping back through empty days never ends in an error", async () => {
    const { store } = setup({
      day: async () => {
        throw new JournalRefusal("unknown");
      },
    });
    await store.getState().loadDay("2026-11-03");
    expect(store.getState().days["2026-11-03"]).toMatchObject({ items: [], more: false, live: [] });
    expect(store.getState().failed).toEqual({});
    expect(store.getState().pending).toEqual({});
    expect(recordOf(store.getState(), "2026-11-03", "i1")).toEqual({ kind: "missing" });
  });

  it("keeps one day's failure to that day: another day and the periods read on", async () => {
    let fail = true;
    const { store } = setup({
      day: async (day) => {
        if (day === "2026-11-03" && fail) throw new JournalRefusal("unavailable");
        return { items: [item(1)], more: false, live: [] };
      },
    });
    await store.getState().loadDay("2026-11-03");
    await store.getState().loadDay("2026-11-04");
    await store.getState().loadPeriod("week", "2026-11-02");
    expect(store.getState().failed).toEqual({ "day:2026-11-03": "unavailable" });
    expect(store.getState().days["2026-11-04"]?.items).toHaveLength(1);
    expect(store.getState().periods["week:2026-11-02"]).toBeDefined();
    // Try again asks that day again and clears the failure
    fail = false;
    await store.getState().loadDay("2026-11-03", { fresh: true });
    expect(store.getState().failed).toEqual({});
    expect(store.getState().days["2026-11-03"]?.items).toHaveLength(1);
  });

  it("reads a day whole: it follows the pages after the last item and never repeats one", async () => {
    const { store, reads } = setup();
    await store.getState().loadDay("2026-11-04");
    expect(reads).toEqual(["day 2026-11-04", "day 2026-11-04 after 2"]);
    expect(store.getState().days["2026-11-04"]?.items.map((i) => i.id)).toEqual(["i1", "i2", "i3"]);
    expect(store.getState().days["2026-11-04"]?.more).toBe(false);
    expect(store.getState().pending).toEqual({});
  });

  it("draws a day's first page while the rest is on its way, and says it holds more", async () => {
    let release: (page: DayPage) => void = () => undefined;
    const { store } = setup({
      day: async (_day, after) =>
        after === undefined ? { items: [item(1), item(2)], more: true, live: [] } : new Promise<DayPage>((resolve) => (release = resolve)),
    });
    const reading = store.getState().loadDay("2026-11-04");
    await new Promise((r) => setTimeout(r, 0));
    expect(store.getState().days["2026-11-04"]).toMatchObject({ more: true });
    expect(store.getState().days["2026-11-04"]?.items).toHaveLength(2);
    expect(store.getState().pending["day:2026-11-04"]).toBe(true);
    release({ items: [item(3)], more: false, live: [] });
    await reading;
    expect(store.getState().days["2026-11-04"]).toMatchObject({ more: false });
    expect(store.getState().days["2026-11-04"]?.items).toHaveLength(3);
  });

  it("never trims a held day back to its first page while it is read again", async () => {
    let release: (page: DayPage) => void = () => undefined;
    let second = false;
    const { store } = setup({
      day: async (_day, after) => {
        if (after === undefined) return { items: [item(1), item(2)], more: true, live: [] };
        return second ? new Promise<DayPage>((resolve) => (release = resolve)) : { items: [item(3)], more: false, live: [] };
      },
    });
    await store.getState().loadDay("2026-11-04");
    expect(store.getState().days["2026-11-04"]?.items).toHaveLength(3);
    second = true;
    const again = store.getState().loadDay("2026-11-04", { fresh: true });
    await new Promise((r) => setTimeout(r, 0));
    // the refresh's first page has come and the rest has not: the day still holds all three
    expect(store.getState().days["2026-11-04"]?.items).toHaveLength(3);
    release({ items: [item(3), item(4)], more: false, live: [] });
    await again;
    expect(store.getState().days["2026-11-04"]?.items.map((i) => i.id)).toEqual(["i1", "i2", "i3", "i4"]);
  });

  it("reads a held day that is only part of the day again, even inside the freshness window", async () => {
    let calls = 0;
    const reads: string[] = [];
    const { store } = setup({
      day: async (day, after) => {
        calls += 1;
        reads.push(`day ${day}${after === undefined ? "" : ` after ${after}`}`);
        if (calls === 2) throw new JournalRefusal("busy");
        return after === undefined ? { items: [item(1), item(2)], more: true, live: [] } : { items: [item(3)], more: false, live: [] };
      },
    });
    await store.getState().loadDay("2026-11-04");
    expect(store.getState().days["2026-11-04"]).toMatchObject({ more: true });
    expect(store.getState().failed["day:2026-11-04"]).toBe("busy");
    reads.length = 0;
    await store.getState().loadDay("2026-11-04");
    expect(reads[0]).toBe("day 2026-11-04");
    expect(store.getState().days["2026-11-04"]).toMatchObject({ more: false });
  });

  it("reads a period under its own slot, one read at a time", async () => {
    const { store, reads } = setup();
    await Promise.all([store.getState().loadPeriod("week", "2026-11-02"), store.getState().loadPeriod("week", "2026-11-02")]);
    expect(reads).toEqual(["week 2026-11-02"]);
    expect(store.getState().periods["week:2026-11-02"]?.key).toBe("2026-11-02");
    expect(store.getState().pending).toEqual({});
  });

  it("says why a read failed, keeps what it held, and takes the answer once it comes", async () => {
    let fail = false;
    const { store } = setup({
      day: async (): Promise<DayPage> => {
        if (fail) throw new JournalRefusal("locked");
        return { items: [item(1)], more: false, live: [] };
      },
    });
    await store.getState().loadDay("2026-11-04");
    fail = true;
    await store.getState().loadDay("2026-11-04", { fresh: true });
    expect(store.getState().failed["day:2026-11-04"]).toBe("locked");
    expect(store.getState().days["2026-11-04"]?.items).toHaveLength(1);
    fail = false;
    await store.getState().loadDay("2026-11-04", { fresh: true });
    expect(store.getState().failed).toEqual({});
  });

  it("reads again what your Sylo says changed, if held, and everything asked for when the connection opens", async () => {
    const { store, reads, tell } = setup();
    store.getState().listen();
    await store.getState().loadDay("2026-11-04");
    await store.getState().loadPeriod("month", "2026-11");
    reads.length = 0;
    tell({
      days: ["2026-11-04", "2026-10-01"],
      periods: [
        { kind: "month", key: "2026-11" },
        { kind: "year", key: "2020" },
      ],
    });
    await new Promise((r) => setTimeout(r, 0));
    expect(reads.sort()).toEqual(["day 2026-11-04", "day 2026-11-04 after 2", "month 2026-11"]);
    reads.length = 0;
    tell("open");
    await new Promise((r) => setTimeout(r, 0));
    expect(reads.sort()).toEqual(["day 2026-11-04", "day 2026-11-04 after 2", "month 2026-11"]);
  });

  it("lets nothing of one person stay for the next, even a read still on its way", async () => {
    let release: (page: DayPage) => void = () => undefined;
    const { store } = setup({ day: () => new Promise<DayPage>((resolve) => (release = resolve)) });
    const reading = store.getState().loadDay("2026-11-04");
    store.getState().reset();
    release({ items: [item(1)], more: false, live: [] });
    await reading;
    expect(store.getState().days).toEqual({});
    expect(store.getState().live).toBe(false);
  });

  it("reads a day again when a change arrives while its read is on its way: the answer that began before the change is not the last word", async () => {
    const live = [{ id: "l1" }] as unknown as DayPage["live"];
    const releases: ((page: DayPage) => void)[] = [];
    const { store, reads, tell } = setup({
      day: (day) => {
        reads.push(`day ${day}`);
        return new Promise<DayPage>((resolve) => releases.push(resolve));
      },
    });
    store.getState().listen();
    const first = store.getState().loadDay("2026-11-04");
    expect(releases).toHaveLength(1);
    // the turn ends on your Sylo's side while the read that began with it is still out
    tell({ days: ["2026-11-04"], periods: [] });
    expect(releases).toHaveLength(1);
    releases[0]?.({ items: [item(1)], more: false, live });
    await first;
    expect(store.getState().days["2026-11-04"]?.live).toEqual(live);
    await vi.waitFor(() => expect(releases).toHaveLength(2));
    expect(store.getState().pending["day:2026-11-04"]).toBe(true);
    releases[1]?.({ items: [item(1)], more: false, live: [] });
    await vi.waitFor(() => expect(store.getState().pending).toEqual({}));
    expect(store.getState().days["2026-11-04"]?.live).toEqual([]);
    expect(reads).toEqual(["day 2026-11-04", "day 2026-11-04"]);
  });

  it("reads a period again the same way, and reads once more however many changes arrived while it was out", async () => {
    const releases: ((page: PeriodPage) => void)[] = [];
    const { store, tell } = setup({ period: () => new Promise<PeriodPage>((resolve) => releases.push(resolve)) });
    store.getState().listen();
    void store.getState().loadPeriod("month", "2026-11");
    for (let n = 0; n < 3; n += 1) tell({ days: [], periods: [{ kind: "month", key: "2026-11" }] });
    releases[0]?.({ kind: "month", key: "2026-11", state: "none", days: [], parts: [] });
    await vi.waitFor(() => expect(releases).toHaveLength(2));
    releases[1]?.({ kind: "month", key: "2026-11", state: "ready", days: [], parts: [] });
    await vi.waitFor(() => expect(store.getState().periods["month:2026-11"]?.state).toBe("ready"));
    await new Promise((r) => setTimeout(r, 0));
    expect(releases).toHaveLength(2);
  });

  it("does not read again for a plain ask that joins a read on its way", async () => {
    const releases: ((page: DayPage) => void)[] = [];
    const { store } = setup({ day: () => new Promise<DayPage>((resolve) => releases.push(resolve)) });
    const a = store.getState().loadDay("2026-11-04");
    const b = store.getState().loadDay("2026-11-04");
    releases[0]?.({ items: [item(1)], more: false, live: [] });
    await Promise.all([a, b]);
    await new Promise((r) => setTimeout(r, 0));
    expect(releases).toHaveLength(1);
  });

  it("drops a refresh waiting on a read when the person changes: nothing is read for the next person", async () => {
    const releases: ((page: DayPage) => void)[] = [];
    const { store, tell } = setup({ day: () => new Promise<DayPage>((resolve) => releases.push(resolve)) });
    store.getState().listen();
    const first = store.getState().loadDay("2026-11-04");
    tell({ days: ["2026-11-04"], periods: [] });
    store.getState().reset();
    releases[0]?.({ items: [item(1)], more: false, live: [] });
    await first;
    await new Promise((r) => setTimeout(r, 0));
    expect(releases).toHaveLength(1);
    expect(store.getState().days).toEqual({});
    expect(store.getState().pending).toEqual({});
  });

  it("warms Today, this week, this month and this year", async () => {
    const { store, reads } = setup({ today: () => "2026-11-04" });
    await store.getState().warm();
    expect(reads.sort()).toEqual(["day 2026-11-04", "day 2026-11-04 after 2", "month 2026-11", "week 2026-11-02", "year 2026"]);
    expect(store.getState().today).toBe("2026-11-04");
  });

  describe("where a record is", () => {
    const D = "2026-11-04";
    const id = "i2";

    it("is loading until the day has been read, then known", async () => {
      const { store } = setup();
      expect(recordOf(store.getState(), D, id)).toEqual({ kind: "loading" });
      const reading = store.getState().loadDay(D);
      expect(recordOf(store.getState(), D, id)).toEqual({ kind: "loading" });
      await reading;
      expect(recordOf(store.getState(), D, id)).toMatchObject({ kind: "known" });
    });

    it("is not missing while the item sits on a page not read yet, only once the whole day has", async () => {
      let release: (page: DayPage) => void = () => undefined;
      const { store } = setup({
        day: async (_day, after) => (after === undefined ? { items: [item(1)], more: true, live: [] } : new Promise<DayPage>((resolve) => (release = resolve))),
      });
      const reading = store.getState().loadDay(D);
      await new Promise((r) => setTimeout(r, 0));
      // the first page is held and the item is on a later one
      expect(recordOf(store.getState(), D, "i3")).toEqual({ kind: "loading" });
      release({ items: [item(2), item(3)], more: false, live: [] });
      await reading;
      expect(recordOf(store.getState(), D, "i3")).toMatchObject({ kind: "known" });
      expect(recordOf(store.getState(), D, "i9")).toEqual({ kind: "missing" });
    });

    it("is not missing in a day the cache kept, until your Sylo has been asked", async () => {
      const { store } = setup();
      // what a restore puts in: complete, but from an earlier launch
      store.setState({ days: { [D]: { day: D, items: [item(1)], more: false, live: [], at: NOW - 86_400_000 } } });
      expect(recordOf(store.getState(), D, "i2")).toEqual({ kind: "loading" });
      await store.getState().loadDay(D);
      expect(recordOf(store.getState(), D, "i2")).toMatchObject({ kind: "known" });
    });

    it("reads a day restored a moment before this launch, so a link to an item it lacks is not loading for good", async () => {
      const { store, reads } = setup();
      // restored: complete and only seconds old, but from before this session started; another read has already made the store live
      store.setState({ days: { [D]: { day: D, items: [item(1)], more: false, live: [], at: NOW - 5_000 } } });
      await store.getState().loadDay("2026-11-03");
      expect(store.getState().live).toBe(true);
      expect(recordOf(store.getState(), D, "i2")).toEqual({ kind: "loading" });
      await store.getState().loadDay(D);
      expect(reads.some((r) => r.startsWith(`day ${D}`))).toBe(true);
      expect(recordOf(store.getState(), D, "i2")).toMatchObject({ kind: "known" });
    });

    it("keeps a known record known while the day is read again, and does not call a new one missing mid-read", async () => {
      let release: (page: DayPage) => void = () => undefined;
      let hold = false;
      const { store } = setup({
        day: (): Promise<DayPage> =>
          hold ? new Promise<DayPage>((resolve) => (release = resolve)) : Promise.resolve({ items: [item(1), item(2)], more: false, live: [] }),
      });
      await store.getState().loadDay(D);
      hold = true;
      const again = store.getState().loadDay(D, { fresh: true });
      expect(recordOf(store.getState(), D, "i2")).toMatchObject({ kind: "known" });
      expect(recordOf(store.getState(), D, "i5")).toEqual({ kind: "loading" });
      release({ items: [item(1), item(2), item(5)], more: false, live: [] });
      await again;
      expect(recordOf(store.getState(), D, "i5")).toMatchObject({ kind: "known" });
    });

    it("is away, not missing, when the day could not be read", async () => {
      const { store } = setup({
        day: async () => {
          throw new JournalRefusal("offline");
        },
      });
      await store.getState().loadDay(D);
      expect(recordOf(store.getState(), D, id)).toEqual({ kind: "away", why: "offline" });
    });

    it("is missing when your Sylo says there is no such day", async () => {
      const { store } = setup({
        day: async () => {
          throw new JournalRefusal("unknown");
        },
      });
      await store.getState().loadDay(D);
      expect(recordOf(store.getState(), D, id)).toEqual({ kind: "missing" });
    });
  });
});
