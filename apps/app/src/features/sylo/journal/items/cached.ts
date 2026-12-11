/**
 * What the Journal view keeps for its next launch (core/cache), in one slot, so Your Sylo's Journal draws from it at once and your Sylo's read then takes
 * its place:
 *
 *   journal-items   the newest days read (Today's and the two before: their items and summary), and the newest periods (this year, the last
 *                   months, the last weeks: summary, day counts and parts). KEEP_BYTES stops it: the oldest days go first, then the oldest periods.
 *
 * NOT kept: older days (read when asked), what is still going (a task kept as "Working now" would still say so on a launch hours later, offline), a read that
 * failed. Only what your Sylo has said this session is
 * kept (`live`): a restore never writes itself back, and an empty store never replaces a kept one. The content is the person's own words, so the slot is
 * sealed like the rest of the cache (core/cache) and wiped at sign-out. What comes back is read through the wire's own schemas, so a shape this build no
 * longer takes is refused and the launch waits for the network instead.
 */
import { dayCountSchema, isPeriodKey, journalItemSchema, liveLineSchema, periodPartSchema, periodSummarySchema } from "@sylo/protocol/client/journal-items";

import { keepInCache } from "../../../../core/cache/cache.ts";
import type { DayData, PeriodData } from "./types";

export const ITEMS_SLOT = "journal-items";
export const KEPT_VERSION = 1;
export const KEEP_DAYS = 3;
export const KEEP_PERIODS = 18;
export const KEEP_BYTES = 150_000;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const all = (value: unknown, ok: (each: unknown) => boolean): boolean => Array.isArray(value) && value.every(ok);
const parses = (schema: { safeParse: (value: unknown) => { success: boolean } }) => (value: unknown) => schema.safeParse(value).success;
const isItem = parses(journalItemSchema);
const isSummary = parses(periodSummarySchema);
const isCount = parses(dayCountSchema);
const isPart = parses(periodPartSchema);
const isLine = parses(liveLineSchema);

/** A day as the wire says it: its items are its own, and a summary is its own day's. */
const isDay = (value: unknown): boolean =>
  isRecord(value) &&
  typeof value.day === "string" &&
  typeof value.more === "boolean" &&
  typeof value.at === "number" &&
  all(value.items, isItem) &&
  (value.items as { day: string }[]).every((item) => item.day === value.day) &&
  all(value.live, isLine) &&
  (value.summary === undefined || (isSummary(value.summary) && isOwn(value.summary, "day", value.day)));
/** A period as the wire says it (rule 1048): a key of its kind, a summary exactly when it is ready, and that summary the period's own. */
const isPeriod = (value: unknown): boolean =>
  isRecord(value) &&
  (value.kind === "week" || value.kind === "month" || value.kind === "year") &&
  typeof value.key === "string" &&
  isPeriodKey(value.kind, value.key) &&
  (value.state === "ready" || value.state === "none" || value.state === "making" || value.state === "capped") &&
  typeof value.at === "number" &&
  all(value.days, isCount) &&
  all(value.parts, isPart) &&
  (value.state === "ready") === (value.summary !== undefined) &&
  (value.summary === undefined || (isSummary(value.summary) && isOwn(value.summary, value.kind, value.key)));
const isOwn = (summary: unknown, kind: string, key: string): boolean => isRecord(summary) && summary.kind === kind && summary.key === key;
export type KeptItems = { readonly v: typeof KEPT_VERSION; readonly days: readonly DayData[]; readonly periods: readonly PeriodData[] };

export const isKeptItems = (value: unknown): value is KeptItems =>
  isRecord(value) && value.v === KEPT_VERSION && all(value.days, isDay) && all(value.periods, isPeriod);

/** The newest days and periods, as many as fit: newest first, trimmed from the old end. */
export function itemsToKeep(days: Readonly<Record<string, DayData>>, periods: Readonly<Record<string, PeriodData>>, today: string): KeptItems {
  let keptDays = Object.values(days)
    .filter((d) => d.day <= today)
    .sort((a, b) => (a.day < b.day ? 1 : -1))
    .slice(0, KEEP_DAYS);
  let keptPeriods = Object.values(periods)
    .sort((a, b) => rank(a.kind) - rank(b.kind) || (a.key < b.key ? 1 : -1))
    .slice(0, KEEP_PERIODS);
  const size = () => JSON.stringify({ days: keptDays, periods: keptPeriods }).length;
  while (size() > KEEP_BYTES && (keptDays.length > 1 || keptPeriods.length > 1)) {
    if (keptDays.length > 1) keptDays = keptDays.slice(0, -1);
    else keptPeriods = keptPeriods.slice(0, -1);
  }
  return {
    v: KEPT_VERSION,
    // what is still going is never kept: it is only true while your Sylo is saying it
    days: keptDays.map((d) => ({ ...d, live: [] })),
    periods: keptPeriods,
  };
}
const rank = (kind: PeriodData["kind"]) => (kind === "year" ? 0 : kind === "month" ? 1 : 2);

export type ItemsLike = {
  getState(): {
    readonly days: Readonly<Record<string, DayData>>;
    readonly periods: Readonly<Record<string, PeriodData>>;
    readonly live: boolean;
    readonly today: string;
  };
  setState(partial: { days: Record<string, DayData>; periods: Record<string, PeriodData> }): void;
  subscribe(
    listener: (
      state: {
        readonly days: Readonly<Record<string, DayData>>;
        readonly periods: Readonly<Record<string, PeriodData>>;
        readonly live: boolean;
        readonly today: string;
      },
      previous: {
        readonly days: Readonly<Record<string, DayData>>;
        readonly periods: Readonly<Record<string, PeriodData>>;
        readonly live: boolean;
        readonly today: string;
      },
    ) => void,
  ): () => void;
};

const NOT_YOURS: KeptItems = { v: KEPT_VERSION, days: [], periods: [] };

/** Keeps the days and periods in their slot: restored when the cache opens (unless your Sylo's read is here already), written a moment after each change. */
export function keepItems(store: ItemsLike): () => void {
  let last: { days: object; periods: object; value: KeptItems } | undefined;
  return keepInCache(store, ITEMS_SLOT, {
    pick: (state): KeptItems => {
      if (!state.live) return NOT_YOURS;
      if (last?.days !== state.days || last.periods !== state.periods)
        last = { days: state.days, periods: state.periods, value: itemsToKeep(state.days, state.periods, state.today) };
      return last.value;
    },
    isValue: isKeptItems,
    restore: (value) =>
      store.setState({
        // a slot an earlier build wrote may still hold live lines: they are never drawn from the cache
        days: Object.fromEntries(value.days.map((d) => [d.day, { ...d, live: [] }])),
        periods: Object.fromEntries(value.periods.map((p) => [`${p.kind}:${p.key}`, p])),
      }),
    hasLive: (state) => state.live,
    worth: (value) => value !== NOT_YOURS && (value.days.length > 0 || value.periods.length > 0),
  });
}
