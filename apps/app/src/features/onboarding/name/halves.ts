// Pure, no imports: node tests load it by relative path, and the stage's worklets read it on the UI thread.
/**
 * The two halves of Make it yours on one stage (./NameStage.tsx): your name, then your Sylo's name and look. The stage (the wash, the pod and
 * the creature in it, the keyboard's lift) stays as one half gives way to the other; only the words change. Each half was a stage of its own
 * before, so the change mounted a second pod (its picture drawn again, its clip from the start) and a second reading of the keyboard, which
 * began at "down" with the keyboard still up: the creature jumped to full size, then up with the page, then came down with the keyboard.
 *
 * One number drives what rises in: the stage's `reveal`. It rests at 1 once the first half is in, and goes on to 2, 3, … as each half comes
 * in for the other (`restAt`). The words of the half shown after `turn` changes read it less `turn` (`risenAt`), so at the commit that puts
 * them on screen they are at 0, the start of their rise, with nothing to set first; the words they replace left in that same commit.
 *
 *   reveal.set(withTiming(restAt(turn), …));                 // the half that came in rises
 *   rise(risenAt(reveal.get(), turn), 0.2, travel)            // its entry, a little after its heading
 */

/** Where the stage's reveal rests once the half shown after `turn` changes is in. */
export function restAt(turn: number): number {
  return turn + 1;
}

/** How far the words of the half shown after `turn` changes have risen (0 to 1), from the stage's one reveal. */
export function risenAt(reveal: number, turn: number): number {
  "worklet";
  return Math.min(1, Math.max(0, reveal - turn));
}

/** Under this much keyboard (pt) the page has come down: nothing is lifted. */
export const KEYBOARD_DOWN = 0.5;

/**
 * Whether the lift keeps the entry's edges it had, rather than the ones just measured. A half that comes in while the keyboard is up or on
 * its way down (`held`) is taller or shorter than the one it replaces; read at once, its edges moved the whole page in a frame (Your Sylo's
 * name, with its chips and look row, lifted the page some 200 pt as the keyboard was leaving). So the page keeps coming down as it was, and
 * takes the new edges once the keyboard is down, where they change nothing on screen.
 */
export function keepsLift(held: boolean, keyboard: number): boolean {
  "worklet";
  return held && keyboard > KEYBOARD_DOWN;
}

/** A half's edges are held for this long at most (ms): past it the field was taken again before the keyboard went down, and the page eases to the new entry. */
export const LIFT_HOLD_MS = 700;
