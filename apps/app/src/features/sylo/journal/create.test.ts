// The Journal store over a source of its own: the first page and the days after it, a day's entries when it opens, the live entries and summaries,
// the first page again when a connection syncs, and a read that fails saying why and changing nothing else.
import { describe, expect, it } from "vitest";

import { createJournal } from "./create";
import { type DayEntries, type JournalDay, type JournalEntry, JournalRefusal, type JournalSource, type JournalWhy, type LiveHandlers } from "./types";

const NOW = Date.UTC(2026, 9, 16, 12, 0, 0);
const at = (hours: number) => NOW - hours * 3_600_000;
const e = (seq: number, day: string, hours: number, kind: JournalEntry["kind"] = "task.finished"): JournalEntry => ({
  id: `j${seq}`,
  at: at(hours),
  day,
  kind,
  p: { title: `Thing ${seq}` },
});

class Fake implements JournalSource {
  pages = new Map<string | undefined, JournalDay[]>();
  more = new Map<string | undefined, boolean>();
  days = new Map<string, DayEntries>();
  fail: JournalWhy | undefined;
  listed: (string | undefined)[] = [];
  asked: { day: string; before?: string }[] = [];
  handlers: LiveHandlers | undefined;
  todayIs: string | undefined;
  /** Holds every list read until opened, so the list can change while one is in flight. */
  gate: Promise<void> | undefined;
  list = async (before?: string) => {
    this.listed.push(before);
    await this.gate;
    if (this.fail) throw new JournalRefusal(this.fail);
    return { days: this.pages.get(before) ?? [], more: this.more.get(before) ?? false };
  };
  day = async (day: string, before?: string) => {
    this.asked.push({ day, ...(before ? { before } : {}) });
    if (this.fail) throw new JournalRefusal(this.fail);
    return this.days.get(before ? `${day}:${before}` : day) ?? { entries: [], more: false };
  };
  run = async () => {
    throw new JournalRefusal("unknown");
  };
  today = () => this.todayIs;
  live = (on: LiveHandlers) => {
    this.handlers = on;
    return () => {
      this.handlers = undefined;
    };
  };
}

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function setup() {
  const source = new Fake();
  source.pages.set(undefined, [
    {
      day: "2026-10-16",
      count: 2,
      notable: 2,
      summary: "Today I finished two things.",
      summaryAt: at(1),
      entries: [e(2, "2026-10-16", 1), e(1, "2026-10-16", 3)],
    },
    { day: "2026-10-15", count: 14, notable: 12, summary: "I sent your expenses.", summaryAt: at(20) },
  ]);
  source.more.set(undefined, true);
  source.pages.set("2026-10-15", [{ day: "2026-10-14", count: 1, notable: 1, summary: "I booked a table.", summaryAt: at(40) }]);
  const store = createJournal(
    () => source,
    () => NOW,
  );
  return { source, store };
}

describe("the first page", () => {
  it("opens Today with its entries and its summary, and leaves the other days collapsed to their summary and count", async () => {
    const { store } = setup();
    await store.getState().load();
    const s = store.getState();
    expect(s.days.map((d) => d.day)).toEqual(["2026-10-16", "2026-10-15"]);
    expect(s.days[0]?.entries?.map((x) => x.id)).toEqual(["j2", "j1"]);
    expect(s.days[1]).toMatchObject({ count: 14, notable: 12, summary: "I sent your expenses.", entries: undefined });
    expect(s.expanded).toEqual({});
    expect(s.more).toBe(true);
    expect(s.cursor).toBe("2026-10-15");
  });

  it("asks for a day's entries when it opens, once, and shows the day's own summary all the while", async () => {
    const { store, source } = setup();
    source.days.set("2026-10-15", { entries: [e(9, "2026-10-15", 22)], more: false });
    await store.getState().load();
    store.getState().toggle("2026-10-15");
    store.getState().toggle("2026-10-15");
    store.getState().toggle("2026-10-15");
    expect(store.getState().fetching).toEqual(["2026-10-15"]);
    await tick();
    expect(source.asked).toEqual([{ day: "2026-10-15" }]);
    expect(store.getState().days[1]).toMatchObject({ summary: "I sent your expenses.", entries: [{ id: "j9" }] });
  });

  it("pages seven days at a time from the oldest day it holds, and stops where the end is", async () => {
    const { store, source } = setup();
    await store.getState().load();
    await store.getState().loadMore();
    expect(source.listed).toEqual([undefined, "2026-10-15"]);
    expect(store.getState().days.map((d) => d.day)).toEqual(["2026-10-16", "2026-10-15", "2026-10-14"]);
    expect(store.getState().more).toBe(false);
    await store.getState().loadMore();
    expect(source.listed).toHaveLength(2);
  });

  it("gets the rest of a day that holds more than a page, from the oldest entry read", async () => {
    const { store, source } = setup();
    source.pages.set(undefined, [{ day: "2026-10-16", count: 3, notable: 3, entries: [e(3, "2026-10-16", 1), e(2, "2026-10-16", 2)] }]);
    source.days.set("2026-10-16:j2", { entries: [e(1, "2026-10-16", 3)], more: false });
    await store.getState().load();
    expect(store.getState().days[0]?.moreEntries).toBe(true);
    await store.getState().moreOfDay("2026-10-16");
    expect(source.asked).toEqual([{ day: "2026-10-16", before: "j2" }]);
    expect(store.getState().days[0]).toMatchObject({ moreEntries: false });
    expect(store.getState().days[0]?.entries?.map((x) => x.id)).toEqual(["j3", "j2", "j1"]);
  });
});

describe("what is written while it is open", () => {
  it("puts a new entry first on Today once, whether the page held it or not, and counts it", async () => {
    const { store, source } = setup();
    await store.getState().load();
    const stop = store.getState().listen();
    source.handlers?.entry(e(3, "2026-10-16", 0, "memory.recalled"));
    source.handlers?.entry(e(3, "2026-10-16", 0, "memory.recalled"));
    source.handlers?.entry(e(2, "2026-10-16", 1));
    const today = store.getState().days[0];
    expect(today?.entries?.map((x) => x.id)).toEqual(["j3", "j2", "j1"]);
    expect(today).toMatchObject({ count: 3, notable: 2 });
    stop();
    expect(source.handlers).toBeUndefined();
  });

  it("shows a rewritten summary, and never an older one over a newer", async () => {
    const { store, source } = setup();
    await store.getState().load();
    store.getState().listen();
    source.handlers?.summary("2026-10-16", "Today I finished three things.", at(0));
    expect(store.getState().days[0]?.summary).toBe("Today I finished three things.");
    source.handlers?.summary("2026-10-16", "Today I finished one thing.", at(5));
    expect(store.getState().days[0]?.summary).toBe("Today I finished three things.");
    // a day the list does not hold yet comes with its page
    source.handlers?.summary("2026-10-01", "I did a thing.", at(0));
    expect(store.getState().days.map((d) => d.day)).toEqual(["2026-10-16", "2026-10-15"]);
  });

  it("keeps a summary heard after a page was made when the page is read again", async () => {
    const { store, source } = setup();
    await store.getState().load();
    store.getState().listen();
    source.handlers?.summary("2026-10-15", "I sent your expenses and booked a table.", at(0));
    await store.getState().load();
    expect(store.getState().days[1]?.summary).toBe("I sent your expenses and booked a table.");
  });

  it("reads the first page again when the connection syncs, keeping the older pages already read, and takes the sync's day", async () => {
    const { store, source } = setup();
    await store.getState().load();
    await store.getState().loadMore();
    store.getState().listen();
    source.pages.set(undefined, [
      { day: "2026-10-17", count: 1, notable: 1, entries: [e(5, "2026-10-17", 0)] },
      { day: "2026-10-16", count: 3, notable: 3, entries: [e(4, "2026-10-16", 0), e(2, "2026-10-16", 1), e(1, "2026-10-16", 3)] },
    ]);
    source.handlers?.synced("2026-10-17");
    await tick();
    const s = store.getState();
    expect(s.today).toBe("2026-10-17");
    expect(s.days.map((d) => d.day)).toEqual(["2026-10-17", "2026-10-16", "2026-10-15", "2026-10-14"]);
    expect(s.days[1]?.entries?.map((x) => x.id)).toEqual(["j4", "j2", "j1"]);
    // the pages already read stay where they ended
    expect(s.more).toBe(false);
    expect(s.cursor).toBe("2026-10-14");
  });

  it("does not read again for the sync a source tells as it is listened to", async () => {
    const { store, source } = setup();
    source.live = (on) => {
      on.synced("2026-10-16");
      return () => {};
    };
    await store.getState().load();
    store.getState().listen();
    await tick();
    expect(source.listed).toEqual([undefined]);
  });
});

describe("a read that fails", () => {
  it("says why, calmly, with nothing in the list, and reads again on the next sync", async () => {
    const { store, source } = setup();
    source.fail = "locked";
    await store.getState().load();
    expect(store.getState()).toMatchObject({ failed: "locked", loading: false, days: [] });
    source.fail = undefined;
    store.getState().listen();
    source.handlers?.synced("2026-10-16");
    await tick();
    await tick();
    expect(store.getState().failed).toBeNull();
    expect(store.getState().days).toHaveLength(2);
  });

  it("leaves the list as it was when the next page or the first page again fails", async () => {
    const { store, source } = setup();
    await store.getState().load();
    source.fail = "busy";
    await store.getState().loadMore();
    expect(store.getState()).toMatchObject({ moreFailed: "busy", loading: false, more: true });
    expect(store.getState().days).toHaveLength(2);
    await store.getState().load();
    expect(store.getState().failed).toBeNull();
    expect(store.getState().days).toHaveLength(2);
    source.fail = undefined;
    await store.getState().loadMore();
    expect(store.getState().moreFailed).toBeNull();
  });

  it("says why a day's entries didn't come, asks again only when told to, and clears it then", async () => {
    const { store, source } = setup();
    await store.getState().load();
    source.fail = "offline";
    store.getState().toggle("2026-10-15");
    await tick();
    expect(store.getState().dayFailed).toEqual({ "2026-10-15": "offline" });
    store.getState().toggle("2026-10-15");
    store.getState().toggle("2026-10-15");
    expect(source.asked).toHaveLength(1);
    source.fail = undefined;
    source.days.set("2026-10-15", { entries: [e(9, "2026-10-15", 22)], more: false });
    store.getState().retryDay("2026-10-15");
    await tick();
    expect(store.getState().dayFailed).toEqual({});
    expect(store.getState().days[1]?.entries).toHaveLength(1);
  });

  it("takes the connection's own day for Today when the source knows it", async () => {
    const { store, source } = setup();
    source.todayIs = "2026-10-16";
    await store.getState().load();
    expect(store.getState().today).toBe("2026-10-16");
  });
});

describe("what is the list's own and what is kept", () => {
  it("is your Sylo's list (live) once a read answered, and not before", async () => {
    const { store } = setup();
    expect(store.getState().live).toBe(false);
    await store.getState().load();
    expect(store.getState().live).toBe(true);
  });

  it("refreshes quietly over days restored from the cache, and then they are your Sylo's", async () => {
    const { store, source } = setup();
    store.setState({ days: [{ day: "2026-10-15", count: 1, notable: 0, moreEntries: false }], more: false, cursor: "2026-10-15", live: false, loading: false });
    await store.getState().load();
    expect(store.getState().loading).toBe(false);
    expect(source.listed).toEqual([undefined]);
    expect(store.getState().live).toBe(true);
    expect(store.getState().days.map((d) => d.day)).toEqual(["2026-10-16", "2026-10-15"]);
  });

  it("drops restored days a fresh page does not reach, so no gap is left in the list", async () => {
    const { store, source } = setup();
    const old = (d: string) => ({ day: d, count: 1, notable: 0, moreEntries: false });
    store.setState({ days: ["2026-10-07", "2026-10-06", "2026-10-05"].map(old), more: false, cursor: "2026-10-05", live: false, loading: false });
    source.pages.set(
      undefined,
      ["2026-10-16", "2026-10-15", "2026-10-14"].map((d) => ({ day: d, count: 1, notable: 0 })),
    );
    source.more.set(undefined, true);
    await store.getState().load();
    expect(store.getState().days.map((d) => d.day)).toEqual(["2026-10-16", "2026-10-15", "2026-10-14"]);
    expect(store.getState().cursor).toBe("2026-10-14");
    expect(store.getState().more).toBe(true);
  });

  it("empties restored days when the fresh page is empty", async () => {
    const { store, source } = setup();
    store.setState({ days: [{ day: "2026-10-07", count: 1, notable: 0, moreEntries: false }], more: false, cursor: "2026-10-07", live: false, loading: false });
    source.pages.set(undefined, []);
    await store.getState().load();
    expect(store.getState().days).toEqual([]);
    expect(store.getState().live).toBe(true);
  });

  it("keeps restored days that the fresh page reaches, with their cursor", async () => {
    const { store, source } = setup();
    const old = (d: string) => ({ day: d, count: 1, notable: 0, moreEntries: false });
    store.setState({ days: ["2026-10-15", "2026-10-14", "2026-10-13"].map(old), more: true, cursor: "2026-10-13", live: false, loading: false });
    source.pages.set(
      undefined,
      ["2026-10-16", "2026-10-15", "2026-10-14"].map((d) => ({ day: d, count: 1, notable: 0 })),
    );
    source.more.set(undefined, true);
    await store.getState().load();
    expect(store.getState().days.map((d) => d.day)).toEqual(["2026-10-16", "2026-10-15", "2026-10-14", "2026-10-13"]);
    expect(store.getState().cursor).toBe("2026-10-13");
  });

  it("drops days restored while the first read is in flight when the page does not reach them, so no gap is left", async () => {
    const { store, source } = setup();
    const old = (d: string) => ({ day: d, count: 1, notable: 0, moreEntries: false });
    let open!: () => void;
    source.gate = new Promise<void>((resolve) => (open = resolve));
    const read = store.getState().load(); // the list is empty when the read starts
    store.setState({ days: ["2026-10-07", "2026-10-06", "2026-10-05"].map(old), more: false, cursor: "2026-10-05", live: false });
    open();
    await read;
    expect(store.getState().days.map((d) => d.day)).toEqual(["2026-10-16", "2026-10-15"]);
    expect(store.getState().cursor).toBe("2026-10-15");
    expect(store.getState().more).toBe(true);
    await store.getState().loadMore();
    expect(store.getState().days.map((d) => d.day)).toEqual(["2026-10-16", "2026-10-15", "2026-10-14"]);
  });

  it("keeps days restored while the first read is in flight when the page reaches them, and never shows them gone", async () => {
    const { store, source } = setup();
    const old = (d: string) => ({ day: d, count: 1, notable: 0, moreEntries: false });
    let open!: () => void;
    source.gate = new Promise<void>((resolve) => (open = resolve));
    const read = store.getState().load();
    store.setState({ days: ["2026-10-15", "2026-10-14", "2026-10-13"].map(old), more: true, cursor: "2026-10-13", live: false });
    const seen: string[][] = [];
    store.subscribe((s) => seen.push(s.days.map((d) => d.day)));
    open();
    await read;
    expect(store.getState().days.map((d) => d.day)).toEqual(["2026-10-16", "2026-10-15", "2026-10-14", "2026-10-13"]);
    expect(store.getState().cursor).toBe("2026-10-13");
    for (const days of seen) expect(days).toContain("2026-10-15");
  });

  it("goes back to nothing when the session ends: no days, not live, the first page still to read", async () => {
    const { store } = setup();
    await store.getState().load();
    store.getState().toggle("2026-10-15");
    store.getState().reset();
    expect(store.getState()).toMatchObject({ days: [], live: false, more: true, cursor: null, expanded: {}, loading: false, failed: null });
  });
});
