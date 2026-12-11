/**
 * When a finger on a node holds it (the phone's gesture rule, pure so it is tested without a screen). Two kinds of screen:
 *
 *   a page that scrolls (the graph's card)   the page's scroll wins every touch that moves first. A node is held only by a finger that has
 *                                            stayed within HOLD_SLOP for HOLD_MS (a frame says so: "arm", and a haptic tells the person), and
 *                                            whose next move goes past ARMED_SLOP. A finger that moves before that fails the grab for good.
 *   a screen of its own                      no rest: the node is held as soon as the finger goes past GRAB_SLOP.
 *
 * "Still" is judged by frames, never by when a move happens to be handled: a thread that was stuck (a slow frame, a busy emulator) handles
 * a swipe's first move late, and that must not read as a finger that rested. A frame that is later than STALL_MS after the one before it
 * starts the hold again.
 *
 * A finger that held the node is not also a tap (`holdTaps`), so a jittery tap on a node opens or picks it and never also moves it.
 */
/** A finger that already rested holds the node once it moves this far (dp); on a screen of its own, with no rest, this far (the tap's own slop, so a tap and a hold never both happen). */
export const ARMED_SLOP = 3;
export const GRAB_SLOP = 5;
/** A finger that moves this far before the hold time is over is not holding anything. */
export const HOLD_SLOP = 6;
export const HOLD_MS = 320;
export const STALL_MS = 80;

export type Hold = {
  phase: "idle" | "resting" | "armed" | "taken" | "failed";
  x: number;
  y: number;
  /** When the hold (re)started (ms). */
  at: number;
};

export function makeHold(): Hold {
  "worklet";
  return { phase: "idle", x: 0, y: 0, at: 0 };
}

/** A finger went down. */
export function holdDown(h: Hold, x: number, y: number, now: number, onNode: boolean): void {
  "worklet";
  h.phase = onNode ? "resting" : "failed";
  h.x = x;
  h.y = y;
  h.at = now;
}

/** A frame ran (`gap` ms after the one before it): "arm" the first time the finger has stayed still for the hold time, else null. */
export function holdFrame(h: Hold, now: number, gap: number): "arm" | null {
  "worklet";
  if (h.phase !== "resting") return null;
  if (gap > STALL_MS) {
    h.at = now;
    return null;
  }
  if (now - h.at < HOLD_MS) return null;
  h.phase = "armed";
  return "arm";
}

/** The finger moved to (x, y): keep waiting, give the touch up (the page's or the pan's), or take the node. */
export function holdMove(h: Hold, x: number, y: number, now: number, needsRest: boolean): "wait" | "fail" | "take" {
  "worklet";
  void now;
  if (h.phase === "failed") return "fail";
  if (h.phase === "taken") return "take";
  const d = Math.hypot(x - h.x, y - h.y);
  if (h.phase === "armed" || !needsRest) {
    if (d <= (needsRest ? ARMED_SLOP : GRAB_SLOP)) return "wait";
    h.phase = "taken";
    return "take";
  }
  if (d <= HOLD_SLOP) return "wait";
  h.phase = "failed";
  return "fail";
}

/** The finger lifted or the touch was cancelled: a rest that was still waiting never arms. */
export function holdUp(h: Hold): void {
  "worklet";
  if (h.phase === "resting" || h.phase === "armed") h.phase = "idle";
}

/** Whether this touch may still end as a tap: not once it held the node. */
export function holdTaps(h: Hold): boolean {
  "worklet";
  return h.phase !== "taken";
}
