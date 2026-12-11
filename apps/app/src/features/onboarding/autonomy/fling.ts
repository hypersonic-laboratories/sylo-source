/**
 * Where the Autonomy track's thumb comes to rest (./AutonomyTrack), as plain arithmetic the UI thread runs: the track's three stops sit side by side
 * inside its inset, and a thumb let go lands on the stop nearest its PROJECTED release, where it was let go carried on by the hand's velocity
 * (design/motion `project`), held to the ends. A flick heading somewhere lands where it was heading, never a stop short, and a strong one reaches
 * the far end.
 *
 *   stopUnder(centre, width, inset)            // the stop the thumb is over now (the detents while dragging)
 *   flingStop(centre, velocityX, width, inset) // the stop a release lands on
 */
import { project } from "@/design/motion";

/** The track's stops. */
export const STOPS = 3;

/** A stop's width on a track `width` wide, inset `inset` on each side. */
export function stopWidth(width: number, inset: number): number {
  "worklet";
  return (width - inset * 2) / STOPS;
}

/** The stop nearest a thumb centred at `centre` (0 at the start, STOPS − 1 at the end; never past them). */
export function stopUnder(centre: number, width: number, inset: number): number {
  "worklet";
  const sw = stopWidth(width, inset);
  if (!(sw > 0)) return 0;
  return Math.min(STOPS - 1, Math.max(0, Math.round((centre - inset - sw / 2) / sw)));
}

/** The stop a thumb let go at `centre`, moving at `velocity` (pt/s), comes to rest on: the stop under its projected release. */
export function flingStop(centre: number, velocity: number, width: number, inset: number): number {
  "worklet";
  return stopUnder(centre + project(velocity), width, inset);
}

export type ThumbPlace = {
  /** The hand took the thumb there: a stop crossed while dragging, or the stop a release lands on. The index change that follows moves nothing. */
  reached: (stop: number) => void;
  /** The index is now `stop`: the stop the thumb is to be moved from, or undefined when it is there already or on its way. */
  next: (stop: number) => number | undefined;
};

/**
 * Where the thumb is, or is on its way to, as the JS thread knows it, so a change of index moves the thumb only when the hand didn't (a tap, the keys,
 * a level that loaded). The hand's stops arrive from the UI thread a little late: on a fast flick the stop crossed last can arrive after the hand
 * has let go, and moving the thumb to it then would cut the throw short, a stop before where it was heading.
 */
export function thumbPlace(at: number): ThumbPlace {
  let place = at;
  return {
    reached: (stop) => {
      place = stop;
    },
    next: (stop) => {
      const from = place;
      place = stop;
      return from === stop ? undefined : from;
    },
  };
}
