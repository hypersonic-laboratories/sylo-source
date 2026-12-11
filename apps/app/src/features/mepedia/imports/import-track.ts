/**
 * The import's own timeline: the facts it brought, on the clock they landed by, worked out from `ImportLive` and the pages Mepedia holds, so the
 * Importing view can show it the way the growth view shows a day (a timeline you can drag or play, the graph as it stood at the cursor, what the
 * facts were about) with the same pieces. Pure.
 *
 *   const track = trackOf(live, pages);    // begin and end (ms), the facts' times, the pages that were there and the ones the import made
 *   pagesAt(track, t)                       // the graph at t: what was there before, and the pages the import had made by t
 *   factsAt(track, t)  kindsAt(track, t)    // how many facts by t, and what they were about (the breakdown's slices)
 *   barsOf(track, 48)  fractionOf(track, t)  momentAt(track, f)  marksOf(track)    // the timeline's bars, cursor and words
 *
 * The clock is the reading's own, as the server says it (`status.reading`: when the reading began and when it ended; a reading still going ends at now), so a
 * paste read in two minutes is a timeline of two minutes, not a day, and it reads the same when the record is opened an hour later. Never a source's update
 * time. With no status (the neutral state) it starts at the first fact and ends at the last.
 */
import { t } from "@lingui/core/macro";

import type { PageEntry } from "../pages/source";
import type { Kind } from "../types";
import type { ImportLive } from "./live-view";
import { captionOf } from "./status-view";

export type Track = {
  readonly begin: number;
  readonly end: number;
  /** The facts' times, oldest first, and what each was about (undefined while no page holds it). */
  readonly times: readonly number[];
  readonly kinds: readonly (Kind | "private" | undefined)[];
  /** The pages that were there before the import, then the ones it made, in the order it made them. */
  readonly before: readonly PageEntry[];
  readonly made: readonly PageEntry[];
  readonly births: readonly number[];
  readonly slices: Map<number, readonly PageEntry[]>;
};

/** The shortest clock the timeline draws (ms): one burst of facts is still a line you can drag along. */
export const MIN_SPAN = 4_000;
/** How many page lists a track keeps (each is the graph's pages at one moment). */
const SLICES_KEPT = 6;

export function trackOf(live: Pick<ImportLive, "moments" | "born" | "status" | "going">, pages: readonly PageEntry[], now: number = Date.now()): Track {
  const times = live.moments.map((moment) => moment.at);
  const span = live.status.span;
  const begin = span?.began ?? times[0] ?? 0;
  const end = Math.max(
    begin + MIN_SPAN,
    span === undefined ? (times[times.length - 1] ?? 0) : (span.ended ?? (live.going ? now : (times[times.length - 1] ?? 0))),
  );
  const made = pages
    .filter((page) => live.born.has(page.id))
    .map((page) => ({ page, at: live.born.get(page.id) as number }))
    .sort((a, b) => a.at - b.at || (a.page.id < b.page.id ? -1 : 1));
  return {
    begin,
    end,
    times,
    kinds: live.moments.map((moment) => moment.kind),
    before: pages.filter((page) => !live.born.has(page.id)),
    made: made.map((each) => each.page),
    births: made.map((each) => each.at),
    slices: new Map(),
  };
}

/** How many of an ascending list are at or before `t`. */
function upTo(list: readonly number[], t: number): number {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((list[mid] as number) <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** The pages at `t`: the same array back for the same set, so the graph is handed only what changed. */
export function pagesAt(track: Track, t: number): readonly PageEntry[] {
  const n = upTo(track.births, t);
  const held = track.slices.get(n);
  if (held !== undefined) return held;
  const out = [...track.before, ...track.made.slice(0, n)];
  track.slices.set(n, out);
  if (track.slices.size > SLICES_KEPT) track.slices.delete(track.slices.keys().next().value as number);
  return out;
}

export const factsAt = (track: Track, t: number): number => upTo(track.times, t);

/** What the facts by `t` were about, the most first: the breakdown's kinds. A fact no page holds yet is counted in none. */
export function kindsAt(track: Track, t: number): { kind: Kind | "private"; n: number }[] {
  const count = new Map<Kind | "private", number>();
  const n = factsAt(track, t);
  for (let i = 0; i < n; i += 1) {
    const kind = track.kinds[i];
    if (kind !== undefined) count.set(kind, (count.get(kind) ?? 0) + 1);
  }
  return [...count].map(([kind, k]) => ({ kind, n: k })).sort((a, b) => b.n - a.n || (a.kind < b.kind ? -1 : 1));
}

/** Facts in each of `count` equal slices of the clock: the timeline's bars. */
export function barsOf(track: Track, count: number): number[] {
  const span = Math.max(1, track.end - track.begin);
  const out = new Array<number>(Math.max(1, count)).fill(0);
  for (const at of track.times) out[Math.min(out.length - 1, Math.max(0, Math.floor(((at - track.begin) / span) * out.length)))] += 1;
  return out;
}

/** Where a moment falls on the timeline, 0 at the first fact and 1 at the last. */
export const fractionOf = (track: Track, t: number): number => Math.max(0, Math.min(1, (t - track.begin) / Math.max(1, track.end - track.begin)));

/** The moment a place on the timeline stands for. */
export const momentAt = (track: Track, f: number): number => track.begin + Math.max(0, Math.min(1, f)) * (track.end - track.begin);

/** "0:41", "12:05", "1:02:09": a length of the import's own clock. */
export function clockWords(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const two = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`;
}

/** The words under the timeline: five evenly spaced moments of the clock, the last "Now" while it goes. */
export function marksOf(track: Track, going: boolean, count = 5): string[] {
  const span = track.end - track.begin;
  return Array.from({ length: count }, (_, i) => (i === count - 1 && going ? t`Now` : clockWords((span * i) / (count - 1))));
}

/**
 * What the timeline shows at its cursor, all in one: the facts so far, what they were about, the pages the graph draws, and the caption under it
 * ("75 new facts · now"). `atEnd`: the cursor is resting at the end (live while it goes, "end" after); otherwise it says how far in it is.
 * `settled`: the facts the import made, as the server counted them (./status-view `settledTotals`): the caption at the end says exactly that, the same
 * number as the counts row. At the end of an import that has not settled, or while the cursor is elsewhere, they are the facts the track holds up to the
 * cursor. The caption says no pages.
 */
export function replayOf(track: Track, cursor: number, atEnd: boolean, going: boolean, settled?: { readonly facts: number }) {
  const here = factsAt(track, cursor);
  const shown = pagesAt(track, cursor);
  const totals = atEnd && settled !== undefined && !going ? settled : undefined;
  const facts = totals?.facts ?? here;
  const into = clockWords(cursor - track.begin);
  const when = atEnd ? (going ? t`now` : t`end`) : t`at ${into}`;
  return { facts, kinds: kindsAt(track, cursor), shown, caption: captionOf(facts, when) };
}
