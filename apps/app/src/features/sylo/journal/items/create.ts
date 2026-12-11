/**
 * The Journal view's store, made over a source and a clock so it is tested without a screen (./store.ts makes the one the app reads).
 *
 * A screen asks for what it draws: `loadDay` for a day's items, `loadPeriod` for a week, month or year. What is held draws at once and the read
 * refreshes it (a read held within `FRESH_MS` is not asked again), so a launch or a tap never waits on the network to show what was last seen. A read
 * that fails says why in `failed` and changes nothing else.
 *
 * A day's read is the whole day: the wire sends it a page at a time and `loadDay` follows the pages to the end, so a day is either held whole or says
 * `more`. A day not held yet draws its first page at once (and says `more` until the rest is in); a day already held keeps what it has until the whole
 * of the new read can replace it, so a refresh never trims a day back to its first page. `recordOf` is the one question a record asks of it: loading,
 * known, missing or away, and "missing" is said only of a day read whole this session. Items and summaries your Sylo changes (`journal_changed`) are read again if they are held,
 * and everything a screen has asked for is read again when the connection opens.
 */
import { create } from "zustand";

import { dayKey } from "../model";
import { JournalRefusal, type JournalWhy, whyOf } from "../types";
import { weekStart } from "./span";
import type { DayData, DayPage, ItemsSource, JournalItemWire, PeriodData, PeriodKind } from "./types";
import { periodSlot } from "./types";

export const FRESH_MS = 20_000;
/** The most pages one day's read follows (a day holds at most 120 items, 40 to a page): a wire that never says it is done is not followed for ever. */
const MAX_PAGES = 8;

export type ItemsState = {
  /** The person's own day. */
  today: string;
  days: Readonly<Record<string, DayData>>;
  periods: Readonly<Record<string, PeriodData>>;
  /** Slots on their way (a day by its key, a period by `kind:key`). */
  pending: Readonly<Record<string, true>>;
  /** Why the last read of a slot didn't come. */
  failed: Readonly<Record<string, JournalWhy>>;
  /** What is held is what your Sylo last said this session, not what the cache kept from a launch before. */
  live: boolean;
  /** When this session's store began: a day or period read before it is what the cache kept, not yet what your Sylo says. */
  since: number;
  loadDay: (day: string, options?: { fresh?: boolean }) => Promise<void>;
  loadPeriod: (kind: Exclude<PeriodKind, "day">, key: string, options?: { fresh?: boolean }) => Promise<void>;
  /** The reads a launch can make before the tab opens: Today, this week, this month and this year. */
  warm: () => Promise<void>;
  listen: () => () => void;
  reset: () => void;
};

const BLANK = { days: {}, periods: {}, pending: {}, failed: {}, live: false } as const;

/** What a record can be, asked of the store: still on its way, held, said by your Sylo not to be there, or not readable now. */
export type RecordState =
  | { readonly kind: "loading" }
  | { readonly kind: "known"; readonly item: JournalItemWire }
  | { readonly kind: "missing" }
  | { readonly kind: "away"; readonly why: JournalWhy };

/**
 * The one answer to "where is item `id` of `day`?". It is `known` whenever the item is held. It is `missing` only when the day was read whole this
 * session and the item is not in it, with no newer read on its way. A day not held, held only in part, kept from an earlier launch, or being read
 * again is `loading`, and a read that failed with nothing to show is `away` (unless your Sylo itself says there is no such day, which is `missing`).
 */
export function recordOf(s: Pick<ItemsState, "days" | "pending" | "failed" | "since">, day: string, id: string): RecordState {
  const held = s.days[day];
  const item = held?.items.find((i) => i.id === id);
  if (item !== undefined) return { kind: "known", item };
  if (s.pending[`day:${day}`] !== undefined) return { kind: "loading" };
  if (held !== undefined && !held.more && held.at >= s.since) return { kind: "missing" };
  const why = s.failed[`day:${day}`];
  if (why === "unknown") return { kind: "missing" };
  return why === undefined ? { kind: "loading" } : { kind: "away", why };
}

export function createItems(source: () => ItemsSource, now: () => number) {
  return create<ItemsState>()((set, get) => {
    const asked = new Set<string>();
    const inflight = new Map<string, Promise<void>>();
    /** Whose store it is: `reset()` moves it on so an answer to an earlier person's read is never kept. */
    let epoch = 0;
    /** Slots whose read was asked to refresh while one was already on its way: that read may have started before the change, so another follows it. */
    const again = new Set<string>();

    const mark = (slot: string, on: boolean) =>
      set((s) => {
        const pending = { ...s.pending };
        if (on) pending[slot] = true;
        else delete pending[slot];
        return { pending };
      });
    const fail = (slot: string, why: JournalWhy | undefined) =>
      set((s) => {
        const failed = { ...s.failed };
        if (why === undefined) delete failed[slot];
        else failed[slot] = why;
        return { failed };
      });

    /**
     * One read per slot at a time. A plain ask joins the read on its way; a refresh (a change your Sylo told of) joins it too, but a read that began
     * before the change may have missed it, so one more read follows when that one ends: a refresh is never dropped.
     */
    const once = (slot: string, refresh: boolean, run: (mine: number) => Promise<void>): Promise<void> => {
      const held = inflight.get(slot);
      if (held !== undefined) {
        if (refresh) again.add(slot);
        return held;
      }
      const mine = epoch;
      mark(slot, true);
      const p = run(mine)
        .catch((error: unknown) => {
          if (mine === epoch) fail(slot, whyOf(error));
        })
        .finally(() => {
          inflight.delete(slot);
          if (again.delete(slot) && mine === epoch) void once(slot, false, run);
          else if (mine === epoch) mark(slot, false);
        });
      inflight.set(slot, p);
      return p;
    };

    const fresh = (at: number | undefined) => at !== undefined && now() - at < FRESH_MS;

    const loadDay: ItemsState["loadDay"] = (day, options) => {
      asked.add(`day:${day}`);
      const held = get().days[day];
      // a day restored from before this session is read again however new it is: it may not hold the record a link opens (`recordOf` waits on this read)
      if (!options?.fresh && get().live && fresh(held?.at) && held?.more !== true && held !== undefined && held.at >= get().since) return Promise.resolve();
      return once(`day:${day}`, options?.fresh === true, async (mine) => {
        // your Sylo says a day it holds nothing of is `unknown` (rule 1046), and a day with nothing in it is an empty day, never a failure: one that
        // answers so is held as empty, so stepping back through the days never ends in an error screen
        const first = await source()
          .day(day)
          .catch((error: unknown): DayPage => {
            if (error instanceof JournalRefusal && error.why === "unknown") return { items: [], more: false, live: [] };
            throw error;
          });
        if (mine !== epoch) return;
        let items = [...first.items];
        let page = first;
        const put = (more: boolean) =>
          set((s) => ({
            live: true,
            days: {
              ...s.days,
              [day]: { day, items, more, live: first.live, at: now(), ...(first.summary === undefined ? {} : { summary: first.summary }) },
            },
          }));
        // a day not held yet draws its first page at once; a day held keeps its own until the whole of this read can take its place
        if (held === undefined && page.more) put(true);
        for (let pages = 1; page.more && pages < MAX_PAGES; pages += 1) {
          const last = items.at(-1);
          if (last === undefined) break;
          page = await source().day(day, Number(last.id.slice(1)));
          if (mine !== epoch) return;
          const known = new Set(items.map((i) => i.id));
          items = [...items, ...page.items.filter((i) => !known.has(i.id))];
          if (held === undefined && page.more) put(true);
        }
        // the wire was still saying more after the pages this follows: the day is held in part, and says so rather than being taken for whole
        fail(`day:${day}`, page.more ? "unavailable" : undefined);
        put(page.more);
      });
    };

    const loadPeriod: ItemsState["loadPeriod"] = (kind, key, options) => {
      const slot = periodSlot(kind, key);
      asked.add(slot);
      const held = get().periods[slot];
      if (!options?.fresh && get().live && fresh(held?.at)) return Promise.resolve();
      return once(slot, options?.fresh === true, async (mine) => {
        const page = await source().period(kind, key);
        if (mine !== epoch) return;
        fail(slot, undefined);
        set((s) => ({ live: true, periods: { ...s.periods, [slot]: { ...page, at: now() } } }));
      });
    };

    return {
      ...BLANK,
      today: dayKey(now()),
      since: now(),
      loadDay,
      loadPeriod,
      warm: async () => {
        const today = source().today?.() ?? dayKey(now());
        set({ today });
        await Promise.all([
          loadDay(today),
          loadPeriod("week", weekStart(today)),
          loadPeriod("month", today.slice(0, 7)),
          loadPeriod("year", today.slice(0, 4)),
        ]);
      },
      listen: () =>
        source().changed((change) => {
          const today = source().today?.() ?? dayKey(now());
          if (today !== get().today) set({ today });
          if (change === "open") {
            for (const slot of asked) {
              if (slot.startsWith("day:")) void loadDay(slot.slice(4), { fresh: true });
              else {
                const [kind, key] = slot.split(":") as [Exclude<PeriodKind, "day">, string];
                void loadPeriod(kind, key, { fresh: true });
              }
            }
            return;
          }
          for (const day of change.days) if (get().days[day] !== undefined || asked.has(`day:${day}`)) void loadDay(day, { fresh: true });
          for (const p of change.periods) {
            const slot = periodSlot(p.kind, p.key);
            if (get().periods[slot] !== undefined || asked.has(slot)) void loadPeriod(p.kind, p.key, { fresh: true });
          }
        }),
      reset: () => {
        epoch += 1;
        asked.clear();
        inflight.clear();
        again.clear();
        set({ ...BLANK, today: dayKey(now()), since: now() });
      },
    };
  });
}
