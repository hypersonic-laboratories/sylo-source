/**
 * The autonomy track's keys on the web: the three stops are a radio group, so Tab reaches the stop picked and the arrows move it, as a
 * radio group's do (Home and End to the ends). They stop at the ends rather than wrap around: on a dial, wrapping would carry the
 * creature from Transcendence across to Conservative in one press.
 *
 *   const to = stopAfterKey(event.key, index);   // the stop to choose, or undefined: not the track's key, or nowhere to go
 */

/** How many stops the track has. */
const STOPS = 3;

/** The stop a key moves to from `at` (-1: no stop shown yet), or undefined. */
export function stopAfterKey(key: string, at: number): number | undefined {
  let to: number;
  switch (key) {
    case "ArrowRight":
    case "ArrowDown":
      to = at < 0 ? 0 : at + 1;
      break;
    case "ArrowLeft":
    case "ArrowUp":
      to = at < 0 ? STOPS - 1 : at - 1;
      break;
    case "Home":
      to = 0;
      break;
    case "End":
      to = STOPS - 1;
      break;
    default:
      return undefined;
  }
  return to < 0 || to >= STOPS || to === at ? undefined : to;
}
