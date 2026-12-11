/**
 * The placing of one list: when a list that has reported ready is put where it opens (its end, or the place a chat was left at) and shown. Everything the placing keeps
 * (the timer, when it began, when a row last changed size, the last aim, whether it is over) is one object per list (`Placing`), and a timer is of the list that
 * armed it: the Transcript clears the whole of it when its list changes (`resetPlacing`), and each beat reads the latest render's `PlaceTurn` through a getter, so a
 * timer never carries the props of a render that was before (a thread opened at its end after one left part way up was shown by the old one's `startAt`).
 */

import { placeError, type StartAt } from "./retain-place";

/** How far (pt) a row a chat came back to may stand from where it was left and still count as placed. */
export const AIM_SLOP = 0.5;

/** The last aim of a place and where the list stood when it was made: an aim that left the error where it was has nowhere further to go (the room is not there). */
export type Aim = { readonly off: number; readonly scroll: number };

export type Placing = {
  /** Over: placed, or given up on. Rows that grow or arrive after are followed as any are. */
  placed: boolean;
  /** When the list first reported ready; placing gives up PLACE_UNTIL_MS after. */
  since: number | undefined;
  /** When a row of the list last changed size: a place is read after SETTLE_QUIET_MS without one. */
  sizedAt: number;
  timer: ReturnType<typeof setTimeout> | undefined;
  aimed: Aim | undefined;
  /** Counts the lists the placing has been reset for: a reading that was under way when the list changed (the window's measure calls back later) is of the list before and is dropped. */
  list: number;
};

export const newPlacing = (): Placing => ({ placed: false, since: undefined, sizedAt: 0, timer: undefined, aimed: undefined, list: 0 });

/** The list changed: nothing of the one before is kept, and its pending beat never runs. */
export function resetPlacing(placing: Placing): void {
  clearTimeout(placing.timer);
  placing.timer = undefined;
  placing.since = undefined;
  placing.sizedAt = 0;
  placing.aimed = undefined;
  placing.placed = false;
  placing.list += 1;
}

/** What the latest render knows. */
export type PlaceTurn = {
  /** The list opens at a place (a chat left part way up), not at its end. */
  atPlace: boolean;
  /** Reads the list against where it belongs and moves it by the difference; `done(true)` when it is there, `done(false)` after an aim. */
  put: (done: (there: boolean) => void) => void;
  /** Placed, or given up on: the placing is over and the list shows. */
  finish: () => void;
};

export type PlaceTiming = { readonly quietMs: number; readonly untilMs: number };

/** A place is read after the list's rows have been this quiet (ms): none changed size. */
export const SETTLE_QUIET_MS = 120;
/** The longest a list that mounts with its rows stays clear when it never reports ready. */
export const PLACING_MAX_MS = 4000;
/** How long after it reports ready a list stays clear while it is put where it opens, measured on screen. */
export const PLACE_UNTIL_MS = 5000;
export const PLACE_TIMING: PlaceTiming = { quietMs: SETTLE_QUIET_MS, untilMs: PLACE_UNTIL_MS };

/** One beat of the placing; reschedules itself while the list is not there. `turn` is read at every beat, never held. */
export function watchPlace(placing: Placing, turn: () => PlaceTurn, timing: PlaceTiming, now: () => number = Date.now): void {
  clearTimeout(placing.timer);
  placing.timer = undefined;
  if (placing.placed) return;
  const latest = turn();
  const list = placing.list;
  if (placing.since === undefined) {
    placing.since = now();
    // a place is read after the rows around it have had a quiet moment since the list was ready: the rows its first scroll brings into the draw distance are
    // measured then, and a list shown before that is moved by them (a few pt, in the emulator)
    if (latest.atPlace) placing.sizedAt = Math.max(placing.sizedAt, placing.since);
  }
  if (now() - placing.since > timing.untilMs) {
    placing.placed = true;
    latest.finish();
    return;
  }
  const wait = placing.sizedAt + timing.quietMs - now();
  const again = (ms: number) => {
    placing.timer = setTimeout(() => watchPlace(placing, turn, timing, now), ms);
  };
  if (wait > 0) {
    again(wait);
    return;
  }
  latest.put((there) => {
    if (placing.list !== list) return;
    if (there) {
      placing.placed = true;
      latest.finish();
    } else {
      // until the list is there (the composer's room has reached it), it is put there again
      placing.sizedAt = now();
      again(timing.quietMs);
    }
  });
}

/**
 * Where to scroll to put a chat that was left part way up back at its place, read from the rows as the list holds them now (the ones around the place are measured
 * after the list opens, and the header's room may differ from the first guess): undefined when the row stands where it was left (within AIM_SLOP), when the list no
 * longer holds it, or when the last aim moved nothing and left the error where it was (the place is out of the list's reach: less room above or below than when it
 * was kept, so it shows where it is). Each aim is remembered in `placing`.
 */
export function nextAim(placing: Placing, view: Parameters<typeof placeError>[0], at: Pick<StartAt, "id" | "offset">, top: number): number | undefined {
  const off = placeError(view, at, top);
  if (off === undefined || Math.abs(off) <= AIM_SLOP) return undefined;
  const last = placing.aimed;
  if (last !== undefined && Math.abs(view.scroll - last.scroll) <= AIM_SLOP && Math.abs(off - last.off) <= AIM_SLOP) return undefined;
  placing.aimed = { off, scroll: view.scroll };
  return view.scroll + off;
}
