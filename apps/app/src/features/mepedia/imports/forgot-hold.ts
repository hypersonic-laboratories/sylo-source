/**
 * The Importing view's hold on "this import was forgotten". The sources store says it (`forgetting.kind === "done"`), but only until a screen
 * settles it, and the record that asked settles it whenever it mounts or leaves, which it does when the view swaps itself for the "gone" page.
 * So the view takes the word once, as it is said, and keeps it itself: the page stays, and the toast and the announcement are not lost.
 *
 *   const held = holdForgotten(held, state.forgetting, source, seenAtStart);   // { source, removed } once the import's forgetting is done
 */
import type { SourceAct } from "../sources/source";

/** `said`: the words the hold named for the end (its count, not the op's: ../sources/view `forgetView`). */
export type Forgotten = { readonly source: string; readonly removed: number; readonly said?: string };

/**
 * `held`: what was taken already (kept as it is). `forgetting`: the store's last forgetting. `target`: the import this view is of.
 * `stale`: the forgetting the store already held when the view came (a visit's leftover that nobody settled), never taken.
 */
export function holdForgotten(
  held: Forgotten | undefined,
  forgetting: SourceAct | undefined,
  target: string | undefined,
  stale: SourceAct | undefined,
): Forgotten | undefined {
  if (held !== undefined) return held;
  if (forgetting === undefined || forgetting === stale || forgetting.kind !== "done" || target === undefined || forgetting.source !== target) return held;
  return { source: forgetting.source, removed: forgetting.removed, ...(forgetting.said === undefined ? {} : { said: forgetting.said }) };
}
