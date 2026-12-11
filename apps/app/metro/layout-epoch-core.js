// biome-ignore-all lint/style/noCommonJs: Metro bundles this for the Android Text stand-in (android-font-scale.js), which is CommonJS-shaped, and the app imports it too.
/**
 * The count of layout changes: one number that goes up each time the window's width or the system text size changes, however fast and however it
 * comes back. It exists because a layout VALUE cannot say "something changed": 1.0 -> 2.0 -> 1.0 read at once is the value it was, and every cache of
 * heights, every nudge to a native text and every list that keeps its reading place would conclude that nothing happened (the rapid-flip defect).
 * A count has no such blind spot: A -> B -> A is two.
 *
 * The rule, pure and with its sources injected so a test needs no React Native:
 * - A change event counts when its width or text size differs from the PREVIOUS EVENT's, not from what anything last drew. A no-op event does not.
 * - On a phone it also counts once more, two frames after the last counted event (the trailing count): text that a commit put back stale while
 *   the layout was moving is then measured again.
 * - On the web a window is dragged a pixel at a time: the count goes up once, when the window has held still for the settle time.
 */

/** Two frames at 60 Hz: long enough for the commit that follows the last change event, short enough not to be seen. */
const TRAILING_BUMP_MS = 34;
/** The web's window is dragged a pixel at a time: its layout counts as changed once it has held still this long. */
const WEB_SETTLE_MS = 250;

/** The layout to a point of width and a hundredth of a text size: smaller than that is noise, not a change. */
function layoutOf(window) {
  return { width: Math.round(window.width), fontScale: Math.round(window.fontScale * 100) };
}

/**
 * @param {{
 *   read: () => { width: number, fontScale: number },
 *   subscribe: (onEvent: (window?: { width: number, fontScale: number }) => void) => () => void,
 *   setTimer: (fn: () => void, ms: number) => unknown,
 *   clearTimer: (timer: unknown) => void,
 *   web?: boolean,
 *   trailingMs?: number,
 *   settleMs?: number,
 * }} source
 */
function createLayoutEpoch(source) {
  const trailingMs = source.trailingMs ?? TRAILING_BUMP_MS;
  const settleMs = source.settleMs ?? WEB_SETTLE_MS;
  const listeners = new Set();
  let epoch = 0;
  let last = layoutOf(source.read());
  let timer;

  function bump() {
    epoch += 1;
    for (const listener of [...listeners]) {
      listener();
    }
  }

  function arm(ms) {
    if (timer !== undefined) {
      source.clearTimer(timer);
    }
    timer = source.setTimer(() => {
      timer = undefined;
      bump();
    }, ms);
  }

  const stop = source.subscribe((window) => {
    const now = layoutOf(window ?? source.read());
    if (now.width === last.width && now.fontScale === last.fontScale) {
      return;
    }
    last = now;
    if (source.web) {
      arm(settleMs);
      return;
    }
    bump();
    arm(trailingMs);
  });

  return {
    get: () => epoch,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dispose() {
      if (timer !== undefined) {
        source.clearTimer(timer);
      }
      timer = undefined;
      listeners.clear();
      stop();
    },
  };
}

module.exports = { createLayoutEpoch, TRAILING_BUMP_MS, WEB_SETTLE_MS };
