/**
 * Where Sylo's bubble gets its colour (Messages: GrowingBubble).
 *
 * Always on its own box, the view that wraps its words, streaming or whole: layout sizes that box in the same commit that lays out the
 * words, so the colour is never smaller than the words, not even for a frame. A new line grows the bubble with its line, at once; the
 * words' own ink veil (StreamingText) is what softens their arrival.
 *
 * Why not a layer eased behind the words (as until Oct 15): its size came from the words' measured layout, which arrives a frame after
 * the words draw, and then eased over 160 ms, so on a phone each new line stood outside the bubble for a moment, a visible stutter as a
 * reply streamed. A size held in a shared value can also go stale (Reanimated hands settled values back to React on a poll, and a later
 * commit can apply an older one): a finished reply once showed its words over a dots-sized blob of colour. A box sized by layout has
 * neither problem.
 *
 * What stays of the movement: a reply that takes over the typing dots' bubble starts from the dots' size. Where the dots' bubble was
 * larger than the first words (a reply that opens "Hi"), a layer at that size eases down into the box over BUBBLE_GROW_MS, drawn no
 * smaller than the box in either direction, so it reads as one bubble shrinking to fit, never two shapes; it is gone after
 * BUBBLE_SETTLE_MS. Where the words are already larger, there is nothing to ease: the box simply is the bubble. Reduce Motion: no layer.
 */

/** How long the dots' bubble takes to ease into the reply's. */
export const BUBBLE_GROW_MS = 160;
/** How long the easing layer lives (a little past its movement, so the movement is never cut short), then only the box is drawn. */
export const BUBBLE_SETTLE_MS = BUBBLE_GROW_MS + 90;

export type BubbleSize = { width: number; height: number };

/** Whether the dots' bubble eases into the reply's box: only when it was larger in some direction, and never under Reduce Motion. */
export function easesFromDots({ from, box, reduced }: { from: BubbleSize | undefined; box: BubbleSize; reduced: boolean }): boolean {
  if (reduced || !from) return false;
  return from.width > box.width + 0.5 || from.height > box.height + 0.5;
}

/** The easing layer's drawn size: never smaller than the box in either direction (a worklet: it runs on the UI thread every frame). */
export function drawnSize(eased: BubbleSize, box: BubbleSize): BubbleSize {
  "worklet";
  return { width: Math.max(eased.width, box.width), height: Math.max(eased.height, box.height) };
}
