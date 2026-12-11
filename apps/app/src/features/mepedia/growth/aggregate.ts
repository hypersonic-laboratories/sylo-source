/**
 * What the growth screen counts, worked out once from the facts and pages the app already holds and then looked up: an index over the facts
 * (sorted by the moment each belongs to: the day it was said, else when it was learned, `frontTime`) and the pages (sorted by when each was born), and, for each period asked about, its numbers, held for as
 * long as the index lives, so stepping back to a week or dragging across a year is a lookup, not a pass over every fact.
 *
 *   const index = buildIndex(facts, pages, now);
 *   const stats = statsOf(index, period);        // the period's facts, how they split by kind, its top and new pages, the change on the one before
 *   const pages = pagesAsOf(index, t);           // the pages that existed at t, in the order they were born: what the graph draws
 *   const bars = barsOf(index, 120);             // facts per slice of the whole history: the timeline
 *
 * A page is born at its first fact (or when it says it began, if that is earlier). Your own page, your Sylo's and the reference articles that
 * come with every account are no news and name no topic. A sensitive fact counts as a fact and names no page and no kind, as it names none
 * anywhere else: it is a "private" slice.
 *
 * Pure: the same facts and pages at the same moment always read the same.
 */
import { t } from "@lingui/core/macro";

import { i18n } from "@/i18n";

import { DAY, startOfDay } from "../../things/time";
import { type FrontFact, frontTime } from "../front/new-view";
import { isGuide } from "../guides";
import { countedPages, hiddenLines } from "../pages/counted";
import type { PageEntry } from "../pages/source";
import type { Kind } from "../types";
import { YOU } from "../types";
import { type Period, shifted, stepPeriod } from "./periods";

/** A fact's kind: the kind of the page it is on, or private for a sensitive one (it names nothing). */
export type KindKey = Kind | "private";

export type PageTouch = { page: PageEntry /** Facts of the period on it. */; n: number /** It was born in the period. */; fresh: boolean };

export type PeriodStats = {
  period: Period;
  /** The period's facts, newest first. */
  facts: readonly FrontFact[];
  /** The facts of the period before. */
  before: number;
  /** How the period's facts split by what they are about, the most first. */
  kinds: readonly { kind: KindKey; n: number }[];
  /** The pages the facts name, the most first: what the period was mostly about. */
  top: readonly PageTouch[];
  /** The pages born in the period. */
  fresh: readonly PageTouch[];
  /** Every page the period touched: new ones first, then by facts. */
  touched: readonly PageTouch[];
  /** Everything as it stood at the period's end (or now): facts kept and pages there. */
  factsThen: number;
  pagesThen: number;
};

export type GrowthIndex = {
  /** The facts, oldest first. */
  facts: readonly FrontFact[];
  times: readonly number[];
  /** The pages, in birth order (yours first), and the moment each was born. */
  pages: readonly PageEntry[];
  births: readonly number[];
  bornOf: ReadonlyMap<string, number>;
  /** Every page each fact sits on (a fact on two pages is on both), by the fact's line: what the period's pages are counted from, as the import's own record counts them. */
  sitsOn: ReadonlyMap<string, readonly PageEntry[]>;
  /** The timeline: from this midnight to `now` (the later of the clock and the newest fact). */
  begin: number;
  now: number;
  stats: Map<string, PeriodStats>;
  slices: Map<number, readonly PageEntry[]>;
};

/** The shortest history the timeline draws (days): a first week is still a line you can drag along. */
export const MIN_SPAN_DAYS = 14;
/** How many page lists the index keeps (each is the graph's pages at one moment). */
const SLICES_KEPT = 8;

/** The index of the first item at or after `t` in an ascending list. */
export function lowerBound(list: readonly number[], t: number): number {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (list[mid] < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** How many items are at or before `t` in an ascending list. */
export function countUpTo(list: readonly number[], t: number): number {
  return lowerBound(list, t + 1);
}

/** Whether a page is no news and names no topic: yours, your Sylo's, or a reference article. */
export function isOwnPage(page: PageEntry): boolean {
  return page.id === YOU || page.own === "sylo" || isGuide(page);
}

/**
 * Whether every page there is is one no list names (yours, your Sylo's, the guide): the count over the lists then counts only those, so an empty Pages list
 * says there are none beside them, where "none started or changed" would read against that count.
 */
export function onlyOwnPages(pages: readonly PageEntry[]): boolean {
  return pages.length > 0 && pages.every(isOwnPage);
}

/** The pages a fact sits on: the one it names and every other that holds its line. */
function pagesOf(sitsOn: ReadonlyMap<string, readonly PageEntry[]>, fact: FrontFact): readonly PageEntry[] {
  const held = sitsOn.get(fact.lineId) ?? [];
  return fact.page === undefined || held.some((page) => page.id === fact.page?.id) ? held : [fact.page, ...held];
}

export function buildIndex(allFacts: readonly FrontFact[], allPages: readonly PageEntry[], clock: number): GrowthIndex {
  // one rule for every count of pages: a page whose every line is a sensitive fact is none (../pages/counted), so the caption, the graph and the lists agree.
  // The facts say which are sensitive: a live source's pages do not carry the mark on their lines
  const pages = countedPages(allPages, hiddenLines(allFacts.map((fact) => ({ id: fact.lineId, sensitive: fact.sensitive }))));
  const facts = [...allFacts].sort((a, b) => frontTime(a) - frontTime(b) || a.at - b.at);
  const times = facts.map(frontTime);
  const latest = times.length > 0 ? times[times.length - 1] : 0;
  const now = Math.max(clock, latest);
  const first = times.length > 0 ? times[0] : now;
  const begin = startOfDay(Math.min(first, shifted("day", startOfDay(now), -(MIN_SPAN_DAYS - 1))));
  // a fact sits on every page that holds its line, not only the first (the import's own record counts them all): a page is no less new for its first fact being
  // on another page too
  const sitsOn = new Map<string, PageEntry[]>();
  for (const page of pages) {
    for (const each of page.lines) {
      const held = sitsOn.get(each.id);
      if (held === undefined) sitsOn.set(each.id, [page]);
      else held.push(page);
    }
  }
  // a page is born at its first fact, or when it says it began if that is sooner; a sensitive fact names no page, so it is no page's birth
  const firstFact = new Map<string, number>();
  for (const fact of facts) {
    if (fact.sensitive) continue;
    for (const page of pagesOf(sitsOn, fact)) if (!firstFact.has(page.id)) firstFact.set(page.id, frontTime(fact));
  }
  const bornOf = new Map<string, number>();
  for (const page of pages) {
    if (page.id === YOU) {
      bornOf.set(page.id, begin);
      continue;
    }
    const own = firstFact.get(page.id) ?? Number.POSITIVE_INFINITY;
    const said = page.createdAt ?? Number.POSITIVE_INFINITY;
    const born = Math.min(own, said);
    bornOf.set(page.id, Number.isFinite(born) ? Math.min(born, now) : page.at > 0 ? Math.min(page.at, now) : begin);
  }
  const sorted = [...pages].sort((a, b) => (bornOf.get(a.id) as number) - (bornOf.get(b.id) as number) || (a.id < b.id ? -1 : 1));
  return {
    facts,
    times,
    pages: sorted,
    births: sorted.map((page) => bornOf.get(page.id) as number),
    bornOf,
    sitsOn,
    begin,
    now,
    stats: new Map(),
    slices: new Map(),
  };
}

/** The pages that existed at `t`, in birth order: the same array back for the same set, so a graph is handed only what changed. */
export function pagesAsOf(index: GrowthIndex, t: number): readonly PageEntry[] {
  const n = countUpTo(index.births, t);
  const held = index.slices.get(n);
  if (held !== undefined) return held;
  const made = index.pages.slice(0, n);
  index.slices.set(n, made);
  if (index.slices.size > SLICES_KEPT) index.slices.delete(index.slices.keys().next().value as number);
  return made;
}

function kindOf(fact: FrontFact): KindKey {
  return fact.sensitive || fact.page === undefined ? "private" : fact.page.kind;
}

/** The facts that belong to [start, end) (said then, or learned then when no earlier day was said), from the sorted list. */
function between(index: GrowthIndex, start: number, end: number): readonly FrontFact[] {
  const from = lowerBound(index.times, start);
  const to = lowerBound(index.times, Math.min(end, index.now + 1));
  return index.facts.slice(from, Math.max(from, to));
}

/**
 * The pages a stretch of time's facts sit on, by page: how many of its facts are on each and whether the page was born in it. A fact is on every page that holds
 * its line, counted once a page; a sensitive fact names no page, and your own pages are no news. The one place it is counted (the growth screen and the tab's scope).
 */
export function touchedPages(index: GrowthIndex, inside: readonly FrontFact[], start: number, end: number): Map<string, PageTouch> {
  const named = new Map<string, PageTouch>();
  const counted = new Set<string>();
  for (const fact of inside) {
    if (fact.sensitive) continue;
    for (const page of pagesOf(index.sitsOn, fact)) {
      if (isOwnPage(page) || counted.has(`${page.id}/${fact.lineId}`)) continue;
      counted.add(`${page.id}/${fact.lineId}`);
      const born = index.bornOf.get(page.id) as number;
      const each = named.get(page.id) ?? { page, n: 0, fresh: born >= start && born < end };
      each.n += 1;
      named.set(page.id, each);
    }
  }
  return named;
}

export function statsOf(index: GrowthIndex, period: Period): PeriodStats {
  const key = `${period.mode}:${period.start}`;
  const held = index.stats.get(key);
  if (held !== undefined) return held;
  const inside = between(index, period.start, period.end);
  const before = stepPeriod(period, -1, index.now);
  const kinds = new Map<KindKey, number>();
  for (const fact of inside) kinds.set(kindOf(fact), (kinds.get(kindOf(fact)) ?? 0) + 1);
  const named = touchedPages(index, inside, period.start, period.end);
  const byCount = (a: PageTouch, b: PageTouch) => b.n - a.n || a.page.name.localeCompare(b.page.name);
  const touched = [...named.values()].sort((a, b) => (a.fresh === b.fresh ? byCount(a, b) : a.fresh ? -1 : 1));
  const reach = Math.min(period.end - 1, index.now);
  const stats: PeriodStats = {
    period,
    facts: [...inside].reverse(),
    before: between(index, before.start, before.end).length,
    kinds: [...kinds].map(([kind, n]) => ({ kind, n })).sort((a, b) => b.n - a.n || (a.kind < b.kind ? -1 : 1)),
    top: [...named.values()].sort(byCount),
    fresh: touched.filter((each) => each.fresh).sort(byCount),
    touched,
    factsThen: countUpTo(index.times, reach),
    pagesThen: countUpTo(index.births, reach),
  };
  index.stats.set(key, stats);
  return stats;
}

/** The whole history as bars for the timeline: facts in each of `count` equal slices from `begin` to `now`. */
export function barsOf(index: GrowthIndex, count: number): number[] {
  const span = Math.max(1, index.now - index.begin);
  const bars = Math.max(1, Math.min(count, Math.ceil(span / DAY)));
  const out = new Array<number>(bars).fill(0);
  for (const at of index.times) {
    if (at < index.begin) continue;
    out[Math.min(bars - 1, Math.floor(((at - index.begin) / span) * bars))] += 1;
  }
  return out;
}

/** Where a moment falls on the timeline, 0 at the start and 1 at now. */
export function fractionOf(index: GrowthIndex, t: number): number {
  return Math.max(0, Math.min(1, (t - index.begin) / Math.max(1, index.now - index.begin)));
}

/** The moment a place on the timeline stands for. */
export function momentAt(index: GrowthIndex, f: number): number {
  return index.begin + Math.max(0, Math.min(1, f)) * (index.now - index.begin);
}

/** "+10%", "−25%", or the plain word where there was nothing to compare with: how this period's facts moved on the last one's. */
export function changeWords(now: number, before: number): string | undefined {
  if (before === 0) return now > 0 ? t`New` : undefined;
  const pct = Math.round(((now - before) / before) * 100);
  if (pct === 0) return t`Same as before`;
  return `${pct > 0 ? "+" : "−"}${Math.abs(pct)}%`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * The words under the timeline: `count` evenly spaced moments from the first to now, as "Oct 11" over a few weeks or months, as "Mar" over most
 * of a year and as "Mar ’25" over longer; the last is "Now".
 */
export function marksOf(begin: number, now: number, count = 5): string[] {
  const span = (now - begin) / DAY;
  return Array.from({ length: count }, (_, i) => {
    if (i === count - 1) return t`Now`;
    const at = begin + ((now - begin) * i) / (count - 1);
    const d = new Date(at);
    if (i18n.locale !== "en")
      return i18n.date(at, span <= 75 ? { month: "short", day: "numeric" } : span > 330 ? { month: "short", year: "2-digit" } : { month: "short" });
    if (span <= 75) return `${MONTHS[d.getMonth()]} ${d.getDate()}`;
    return span > 330 ? `${MONTHS[d.getMonth()]} ’${String(d.getFullYear()).slice(2)}` : MONTHS[d.getMonth()];
  });
}

/** The fewest facts a day must hold to fill the track: a first fact or two is a small mark, not a wall. */
const BUSY_FLOOR = 6;
/** The tallest a bar gets, of the track's height: the bars are the backdrop, the playhead is the point. */
const BAR_MAX = 0.8;

/** Heights 0 to 1: the square root of each bar's share of a busy day (the 97th percentile, never under BUSY_FLOOR), so one huge day leaves the rest readable. */
export function barHeights(bars: readonly number[]): number[] {
  const sorted = [...bars].sort((a, b) => a - b);
  const top = Math.max(BUSY_FLOOR, sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.97))] ?? 1);
  return bars.map((n) => (n === 0 ? 0 : BAR_MAX * Math.sqrt(Math.min(n, top) / top)));
}
