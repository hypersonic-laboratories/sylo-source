/**
 * Where the tab stands in the period and the bars, and what each move does to it. Pure, so the moves are tested without a screen; `useTab`
 * holds one `Place` and applies these.
 *
 *   mode     the pill: the period of the new mode that holds now (Today, This week, This month, This year); no bar is picked or played
 *   step     the period before or after (never past the one holding now); no bar is picked or played
 *   pick     a bar lit and the graph and lists narrowed to it; the same bar again lets go
 *   play     the bars each filling in turn (`playFrame`), the pick let go
 */
import { type Mode, type Period, periodAt, stepPeriod } from "../growth/periods";

export type Place = {
  mode: Mode;
  /** The start of the period on screen. */
  anchor: number;
  /** The bar the person picked, if one. */
  picked: number | null;
  /** The bar a play has reached (-1: not playing). */
  played: number;
};

export function placeAt(init: { mode?: Mode; pick?: number; play?: number; back?: number }, now: number): Place {
  const mode = init.mode ?? "week";
  let p = periodAt(mode, now, now);
  for (let k = 0; k < (init.back ?? 0); k++) p = stepPeriod(p, -1, now);
  return { mode, anchor: p.start, picked: init.pick ?? null, played: init.play ?? -1 };
}

/** The period on screen (never one that starts after now). */
export const periodOf = (place: Place, now: number): Period => periodAt(place.mode, Math.min(place.anchor, now), now);

export function toMode(_place: Place, mode: Mode, now: number): Place {
  // a pill lands on now, whichever period was on screen: from last week to Day is Today, and from a past year to Week is this week
  return { mode, anchor: periodAt(mode, now, now).start, picked: null, played: -1 };
}

export function stepped(place: Place, k: number, now: number): Place {
  return { ...place, anchor: stepPeriod(periodOf(place, now), k, now).start, picked: null, played: -1 };
}

export function toPick(place: Place, i: number | null): Place {
  return { ...place, played: -1, picked: i === null || place.picked === i ? null : i };
}

/** A play begins: no bar is picked. */
export const toPlay = (place: Place): Place => ({ ...place, picked: null });

/** Where a play is `elapsed` ms in: the bar it has filled to, and whether it has run its length. */
export function playFrame(elapsed: number, length: number, last: number): { played: number; done: boolean } {
  const k = Math.min(1, Math.max(0, elapsed) / length);
  return { played: k >= 1 ? -1 : Math.min(last, Math.floor(k * (last + 1))), done: k >= 1 };
}
