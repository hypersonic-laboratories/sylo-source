/**
 * What the Journal keeps for its next launch (core/cache), in one slot:
 *
 *   journal   the first days of the list as your Sylo last read it: each day's count, notable count and summary, and the entries of the days that were
 *             open (Today's), the newest few. A launch draws Your Sylo's Journal from it at once, with no bones, and your Sylo's read then takes its place.
 *             About 150 bytes an entry and 200 a day: KEEP_DAYS days and KEEP_ENTRIES entries are about 20 KB; KEEP_BYTES stops it at 60 KB.
 *
 * NOT kept: older pages (read when asked), a day's entries beyond the newest few, a run's detail. Only a list your Sylo has sent is kept (`live` in
 * ./create.ts): the sample build's days never are, and an empty list never replaces a kept one. The content is the person's own (what their Sylo did), so
 * the slot is sealed like the rest of the cache (core/cache) and is wiped at sign-out.
 */
import { keepInCache } from "../../../core/cache/cache.ts";

import { type DayState, dayKey } from "./model";
import { JOURNAL_KINDS, type JournalEntry } from "./types";

export const JOURNAL_SLOT = "journal";
export const KEPT_VERSION = 1;

/** The days and the entries kept, and the most bytes the slot takes. */
export const KEEP_DAYS = 7;
export const KEEP_ENTRIES = 60;
export const KEEP_BYTES = 60_000;

export interface KeptJournal {
  readonly v: typeof KEPT_VERSION;
  readonly days: readonly DayState[];
  /** Your Sylo had days before the oldest kept. */
  readonly more: boolean;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isString = (value: unknown): value is string => typeof value === "string";
const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const KINDS: ReadonlySet<string> = new Set(JOURNAL_KINDS);

const isEntry = (value: unknown): value is JournalEntry =>
  isRecord(value) &&
  isString(value.id) &&
  isNumber(value.at) &&
  isString(value.day) &&
  isString(value.kind) &&
  KINDS.has(value.kind) &&
  (value.p === undefined || isRecord(value.p)) &&
  (value.ref === undefined || isRecord(value.ref));

const isDay = (value: unknown): value is DayState =>
  isRecord(value) &&
  isString(value.day) &&
  isNumber(value.count) &&
  isNumber(value.notable) &&
  (value.summary === undefined || isString(value.summary)) &&
  (value.summaryAt === undefined || isNumber(value.summaryAt)) &&
  typeof value.moreEntries === "boolean" &&
  (value.entries === undefined || (Array.isArray(value.entries) && value.entries.every(isEntry)));

export function isKeptJournal(value: unknown): value is KeptJournal {
  return isRecord(value) && value.v === KEPT_VERSION && typeof value.more === "boolean" && Array.isArray(value.days) && value.days.every(isDay);
}

/** The first days as kept: Today's newest entries among them (KEEP_ENTRIES in all), fewer days when they come to more than KEEP_BYTES. */
export function journalToKeep(days: readonly DayState[], more: boolean): KeptJournal {
  let room = KEEP_ENTRIES;
  const first = days.slice(0, KEEP_DAYS).map((d): DayState => {
    const entries = d.entries?.slice(0, room);
    room -= entries?.length ?? 0;
    return {
      day: d.day,
      count: d.count,
      notable: d.notable,
      ...(d.summary === undefined ? {} : { summary: d.summary }),
      ...(d.summaryAt === undefined ? {} : { summaryAt: d.summaryAt }),
      ...(entries === undefined ? {} : { entries }),
      moreEntries: entries === undefined ? d.moreEntries : entries.length < d.count,
    };
  });
  let kept = first;
  while (kept.length > 0 && JSON.stringify(kept).length > KEEP_BYTES) kept = kept.slice(0, kept.length - 1);
  return { v: KEPT_VERSION, days: kept, more: more || days.length > kept.length };
}

/** What the Journal's store is, as far as keeping its list goes (./store.ts `useJournal`). */
export interface JournalLike {
  getState(): { readonly days: DayState[]; readonly more: boolean; readonly live: boolean };
  setState(partial: Partial<{ days: DayState[]; more: boolean; cursor: string | null; today: string; live: boolean; loading: boolean; failed: null }>): void;
  subscribe(
    listener: (
      state: { readonly days: DayState[]; readonly more: boolean; readonly live: boolean },
      previous: { readonly days: DayState[]; readonly more: boolean; readonly live: boolean },
    ) => void,
  ): () => void;
}

const NOT_YOURS: KeptJournal = { v: KEPT_VERSION, days: [], more: false };

/**
 * Keeps the list in its slot: restored when the cache opens, unless your Sylo's list is here already; written a moment after each change to a list that
 * is your Sylo's. Today is the device's own day at the restore, so a list kept yesterday reads "Yesterday" under it, not "Today".
 */
export function keepJournal(store: JournalLike, now: () => number): () => void {
  const wrapped = new WeakMap<readonly DayState[], KeptJournal>();
  return keepInCache(store, JOURNAL_SLOT, {
    pick: (state): KeptJournal => {
      if (!state.live) return NOT_YOURS;
      let kept = wrapped.get(state.days);
      if (kept === undefined) {
        kept = journalToKeep(state.days, state.more);
        wrapped.set(state.days, kept);
      }
      return kept;
    },
    isValue: isKeptJournal,
    restore: (kept) =>
      store.setState({
        days: [...kept.days],
        more: kept.more,
        cursor: kept.days.at(-1)?.day ?? null,
        today: dayKey(now()),
        live: false,
        loading: false,
        failed: null,
      }),
    hasLive: (state) => state.live,
    // an empty list (nothing yet, or before the first read) never replaces a kept one
    worth: (value) => value !== NOT_YOURS && value.days.length > 0,
  });
}
