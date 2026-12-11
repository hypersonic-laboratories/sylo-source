// A row pressed twice in quick succession (./ThingsScreen.tsx `open`): the second press must not push the same page again, or pop the list under a
// back that has not landed. The address the screen reads (./press-from.ts) lags a navigation by a frame or a lazy chunk, so the first press holds the
// gate until the address has changed from where it was, or `HOLD_MS` has passed (a navigation that went nowhere must not leave rows dead); a press
// that goes back and then pushes holds it until the push is made (`pin`, `unpin`).

export const HOLD_MS = 700;

export type OpenGate = {
  /** True when this press may navigate; false while the one before it is still on its way. */
  enter: () => boolean;
  /** The press goes on in a later frame (a back, then a push): nothing enters until `unpin`. */
  pin: () => void;
  unpin: () => void;
};

export function openGate(clock: () => number, path: () => string): OpenGate {
  let held: { from: string; at: number } | null = null;
  let pinned = false;
  return {
    enter() {
      if (pinned) return false;
      if (held !== null && path() === held.from && clock() - held.at < HOLD_MS) return false;
      held = { from: path(), at: clock() };
      return true;
    },
    pin() {
      pinned = true;
    },
    unpin() {
      pinned = false;
    },
  };
}
