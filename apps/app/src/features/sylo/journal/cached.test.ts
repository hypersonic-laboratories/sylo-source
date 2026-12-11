// The Journal's kept list: what is kept, what a reading back takes, and when the cache's days give way to your Sylo's.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { closeCache, openCache } from "../../../core/cache/cache.ts";
import type { CacheSealer, CacheShelf } from "../../../core/cache/sealed-cache.ts";
import { isKeptJournal, type JournalLike, journalToKeep, KEEP_BYTES, KEEP_DAYS, KEEP_ENTRIES, KEPT_VERSION, keepJournal } from "./cached";
import type { DayState } from "./model";
import type { JournalEntry } from "./types";

// the cache's own shelf (MMKV) is a native module; these tests hand it an in-memory one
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
const NOW = Date.UTC(2026, 9, 24, 12);

const entry = (n: number, day = "2026-10-23"): JournalEntry => ({ id: `e${n}`, at: 1_000_000 - n, day, kind: "memory.added", p: { subject: "Mira", n } });
const day = (d: number, entries?: JournalEntry[], over: Partial<DayState> = {}): DayState => ({
  day: `2026-10-${String(30 - d).padStart(2, "0")}`,
  count: entries?.length ?? 3,
  notable: 1,
  summary: `Summary ${d}`,
  summaryAt: 5,
  ...(entries ? { entries } : {}),
  moreEntries: false,
  ...over,
});

describe("what the Journal keeps", () => {
  it("keeps the first days, with their counts, summaries and Today's entries", () => {
    const days = [day(0, [entry(1), entry(2)]), day(1), day(2)];
    const kept = journalToKeep(days, true);
    expect(kept.v).toBe(KEPT_VERSION);
    expect(kept.days.map((d) => d.day)).toEqual(days.map((d) => d.day));
    expect(kept.days[0]?.entries).toHaveLength(2);
    expect(kept.days[1]?.summary).toBe("Summary 1");
    expect(kept.more).toBe(true);
    expect(isKeptJournal(kept)).toBe(true);
  });

  it("stops at KEEP_DAYS days and says there are more", () => {
    const days = Array.from({ length: KEEP_DAYS + 3 }, (_, i) => day(i));
    const kept = journalToKeep(days, false);
    expect(kept.days).toHaveLength(KEEP_DAYS);
    expect(kept.more).toBe(true);
  });

  it("keeps at most KEEP_ENTRIES entries in all, newest first, and says the rest are still to come", () => {
    const many = Array.from({ length: 200 }, (_, i) => entry(i));
    const kept = journalToKeep([day(0, many, { count: 200 }), day(1, [entry(500, "2026-10-29")])], false);
    expect(kept.days[0]?.entries).toHaveLength(KEEP_ENTRIES);
    expect(kept.days[0]?.entries?.[0]?.id).toBe("e0");
    expect(kept.days[0]?.moreEntries).toBe(true);
    expect(kept.days[1]?.entries).toHaveLength(0);
  });

  it("fits KEEP_BYTES by dropping the oldest kept days", () => {
    const fat = "x".repeat(20_000);
    const days = [
      day(0, undefined, { summary: fat }),
      day(1, undefined, { summary: fat }),
      day(2, undefined, { summary: fat }),
      day(3, undefined, { summary: fat }),
    ];
    const kept = journalToKeep(days, false);
    expect(JSON.stringify(kept.days).length).toBeLessThanOrEqual(KEEP_BYTES);
    expect(kept.days.length).toBeLessThan(4);
    expect(kept.more).toBe(true);
  });
});

describe("reading it back", () => {
  it("takes what was kept", () => {
    expect(isKeptJournal(JSON.parse(JSON.stringify(journalToKeep([day(0, [entry(1)])], false))))).toBe(true);
  });

  it("refuses another version, a day without a count, and an entry of a kind it does not know", () => {
    const good = journalToKeep([day(0, [entry(1)])], false);
    expect(isKeptJournal({ ...good, v: 2 })).toBe(false);
    expect(isKeptJournal({ ...good, days: [{ day: "2026-10-23", notable: 1, moreEntries: false }] })).toBe(false);
    expect(isKeptJournal({ ...good, days: [{ ...good.days[0], entries: [{ ...entry(1), kind: "made.up" }] }] })).toBe(false);
    expect(isKeptJournal(null)).toBe(false);
  });
});

type Held = { days: DayState[]; more: boolean; live: boolean; cursor?: string | null; today?: string; loading?: boolean };
function store(initial: Held): JournalLike & { state: () => Held } {
  let state: Held = initial;
  const listeners = new Set<(s: Held, p: Held) => void>();
  return {
    state: () => state,
    getState: () => state,
    setState: (partial) => {
      const previous = state;
      state = { ...state, ...partial };
      for (const l of [...listeners]) l(state, previous);
    },
    subscribe: (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
}

describe("keeping the list between launches", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    closeCache({ wipe: false });
    vi.useRealTimers();
  });

  const lastLaunch = (where: CacheShelf) => {
    const first = store({ days: [], more: false, live: false });
    const stop = keepJournal(first, () => NOW);
    openCache(sealer, where);
    first.setState({ days: [day(0, [entry(1), entry(2)]), day(1)], more: true, live: true });
    vi.advanceTimersByTime(1_000);
    closeCache({ wipe: false });
    stop();
  };

  it("draws the days at once on the next launch, as not yet your Sylo's, and today is the device's own", () => {
    const where = shelf();
    lastLaunch(where);
    const next = store({ days: [], more: true, live: false });
    const stop = keepJournal(next, () => NOW);
    openCache(sealer, where);
    expect(next.state().days).toHaveLength(2);
    expect(next.state().days[0]?.entries).toHaveLength(2);
    expect(next.state().live).toBe(false);
    expect(next.state().loading).toBe(false);
    expect(next.state().today).toBe("2026-10-24");
    expect(next.state().cursor).toBe(next.state().days[1]?.day);
    stop();
  });

  it("is not restored over your Sylo's list", () => {
    const where = shelf();
    lastLaunch(where);
    const next = store({ days: [day(5)], more: false, live: true });
    const stop = keepJournal(next, () => NOW);
    openCache(sealer, where);
    expect(next.state().days).toHaveLength(1);
    stop();
  });

  it("never writes an empty or unsent list over a kept one", () => {
    const where = shelf();
    lastLaunch(where);
    const next = store({ days: [], more: true, live: false });
    const stop = keepJournal(next, () => NOW);
    openCache(sealer, where);
    next.setState({ days: [], more: false, live: true });
    vi.advanceTimersByTime(1_000);
    closeCache({ wipe: false });
    stop();
    const again = store({ days: [], more: true, live: false });
    const stop2 = keepJournal(again, () => NOW);
    openCache(sealer, where);
    expect(again.state().days).toHaveLength(2);
    stop2();
  });
});
