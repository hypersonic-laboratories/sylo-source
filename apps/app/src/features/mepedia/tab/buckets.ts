/**
 * The timeline's bars, at the grain of the picked pill: the bars are the period itself (growth/aggregate's `barsOf` is the whole history in
 * slices, which Growth's sheet drew whatever the pill):
 *
 *   Day     24 hourly bars        12a . . . 6a . . . 12p . . . 6p . . .
 *   Week    7 daily bars          M  T  W  T  F  S  S
 *   Month   28 to 31 daily bars   1      8      15      22      29
 *   Year    12 monthly bars       J F M A M J J A S O N D
 *
 * Each bar is `[start, end)`; its facts and the pages born in it come from the growth index's sorted lists by two binary searches, so a
 * period's bars cost O(bars × log facts) whatever the history's size (5,000 facts: microseconds). Bars after `now` are `future` (drawn
 * as a hairline, never played).
 */

import { t } from "@lingui/core/macro";
import { i18n } from "@/i18n";
import { dayWithWeekday, count as number } from "@/i18n/format";
import { DAY, startOfDay } from "../../things/time";
import { type GrowthIndex, lowerBound } from "../growth/aggregate";
import type { Period } from "../growth/periods";

export type Bar = {
  start: number;
  end: number;
  facts: number;
  /** Pages born in the bar. */
  pages: number;
  future: boolean;
  /** What it is called: "9 AM", "Tue, Oct 21", "Oct 21", "October". */
  title: string;
};

export type Marks = { at: number; label: string }[];

/** How wide one bar is: an hour, a day or a month. */
export type Grain = "hour" | "day" | "month";

export type BarSet = {
  bars: readonly Bar[];
  /** The tallest bar's facts, and the label of the gridline drawn at it. */
  max: number;
  marks: Marks;
  /** What one bar is: names the cursor steps in. */
  grain: Grain;
  total: number;
};

const HOUR = 3_600_000;
const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const WD1 = ["S", "M", "T", "W", "T", "F", "S"];
const MO = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MO1 = ["J", "F", "M", "A", "M", "J", "J", "A", "S", "O", "N", "D"];

// English keeps the app's own words for a bar; every other language reads the date through Intl
const english = () => i18n.locale === "en";

function hourWords(h: number, at: Date): string {
  if (!english()) return i18n.date(at, { hour: "numeric" });
  const x = h % 12 === 0 ? 12 : h % 12;
  return `${x} ${h < 12 ? "AM" : "PM"}`;
}

/** The edges of the bars: `count` slices of the period, by the calendar (a month's days, a year's months), never by equal milliseconds. */
function edgesOf(period: Period): { edges: number[]; grain: Grain } {
  const d = new Date(period.start);
  if (period.mode === "day") {
    // an hour after an hour from midnight, so the day the clocks change has the hours it really has (23 or 25), none twice and none empty
    const edges: number[] = [];
    for (let t = period.start; t < period.end; t += HOUR) edges.push(t);
    edges.push(period.end);
    return { edges, grain: "hour" };
  }
  if (period.mode === "week" || period.mode === "month") {
    const edges: number[] = [];
    for (let t = period.start; t < period.end; ) {
      edges.push(t);
      const e = new Date(t);
      e.setDate(e.getDate() + 1);
      t = e.getTime();
    }
    edges.push(period.end);
    return { edges, grain: "day" };
  }
  const edges: number[] = [];
  for (let m = 0; m <= 12; m++) edges.push(new Date(d.getFullYear(), m, 1).getTime());
  return { edges, grain: "month" };
}

export function barsOf(index: GrowthIndex, period: Period): BarSet {
  const { edges, grain } = edgesOf(period);
  const bars: Bar[] = [];
  let max = 0;
  let total = 0;
  for (let i = 0; i + 1 < edges.length; i++) {
    const start = edges[i] as number;
    const end = edges[i + 1] as number;
    const future = start > index.now;
    const facts = future ? 0 : lowerBound(index.times, Math.min(end, index.now + 1)) - lowerBound(index.times, start);
    const pages = future ? 0 : lowerBound(index.births, Math.min(end, index.now + 1)) - lowerBound(index.births, start);
    const d = new Date(start);
    const title =
      grain === "hour"
        ? hourWords(d.getHours(), d)
        : grain === "day"
          ? dayWithWeekday(start, () => `${WD[d.getDay()]}, ${MO[d.getMonth()]} ${d.getDate()}`)
          : english()
            ? `${MO[d.getMonth()]} ${d.getFullYear()}`
            : i18n.date(d, { month: "short", year: "numeric" });
    // the hour the clocks go back is lived twice: the second one says so, so no two bars read the same
    bars.push({ start, end, facts, pages, future, title: grain === "hour" && bars[bars.length - 1]?.title === title ? t`${title} (again)` : title });
    max = Math.max(max, facts);
    total += facts;
  }
  const marks: Marks = [];
  bars.forEach((b, i) => {
    const d = new Date(b.start);
    if (period.mode === "day" && d.getHours() % 6 === 0) marks.push({ at: i, label: hourWords(d.getHours(), d) });
    if (period.mode === "week") marks.push({ at: i, label: english() ? (WD1[d.getDay()] as string) : i18n.date(d, { weekday: "narrow" }) });
    if (period.mode === "month" && [1, 8, 15, 22, 29].includes(d.getDate())) marks.push({ at: i, label: number(d.getDate()) });
    if (period.mode === "year") marks.push({ at: i, label: english() ? (MO1[d.getMonth()] as string) : i18n.date(d, { month: "narrow" }) });
  });
  return { bars, max, marks, grain, total };
}

/** The bar a moment falls in (the last bar for a moment at or past the end). */
export function barAt(set: BarSet, t: number): number {
  let lo = 0;
  for (let i = 0; i < set.bars.length; i++) if ((set.bars[i] as Bar).start <= t) lo = i;
  return lo;
}

/** The last bar play runs to: the latest that is not in the future. */
export function lastBar(set: BarSet): number {
  let last = 0;
  set.bars.forEach((b, i) => {
    if (!b.future) last = i;
  });
  return last;
}

/**
 * The bar a step along the bars lands on, for a screen reader's increment and decrement or the arrow keys: nothing picked starts at the first
 * bar going forward and at the last that is not in the future going back; the ends hold (never a bar in the future).
 */
export function stepPick(set: BarSet, picked: number | null, dir: 1 | -1): number {
  const last = lastBar(set);
  if (picked === null) return dir === 1 ? 0 : last;
  return Math.max(0, Math.min(last, picked + dir));
}

/** Heights 0 to 1 of the bars, against the grid's top (`niceTop`), so the line drawn at the top is the number it says. */
export function heightsOf(set: BarSet): number[] {
  const top = niceTop(set.max);
  return set.bars.map((b) => (b.facts === 0 ? 0 : Math.max(0.03, b.facts / top)));
}

/** A grid's nice top: 5, 10, 20, 50, 100, … at or above `max`. */
export function niceTop(max: number): number {
  const steps = [5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 5000];
  return steps.find((s) => s >= max) ?? Math.ceil(max / 1000) * 1000;
}

export { DAY, startOfDay };
