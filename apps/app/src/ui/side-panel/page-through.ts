/**
 * A panel opened as a route (a task, an idea, the live browser) is asked for in that route's layer. The router draws a route as a box laid over the whole
 * window, often in two or three boxes inside one another, and each takes every click, so the page beside the panel (the nav bar, the sidebar, the list the
 * task came from) would be dead. The panel itself is drawn on the body, apart from those layers, and `anchor` is where it was asked for.
 *
 * Climbing from the anchor, each absolutely placed box that holds nothing to press and no words (the panel is no longer in it) is such a layer: it stops
 * catching clicks, so a click on the page beside the panel goes through. The climb stops at the first box that does hold something, which is part of the
 * page (a panel asked for inside the page, the reader, a file, a picture, has no layer of its own, and the first absolute box around it is such a box,
 * left alone). Returns the undo, or null when no layer was found.
 *
 * Pure of the page: the caller hands in the window's `getComputedStyle` and the body, so the climb is tested on plain objects (./page-through.test.ts).
 */

/** What can be pressed, or is a tab stop. */
export const INTERACTIVE = "a,button,input,textarea,select,[role=button],[role=link],[tabindex]";

/** The part of an element the climb reads and writes. */
export type LayerNode = {
  readonly parentElement: LayerNode | null;
  readonly textContent: string | null;
  readonly style: { pointerEvents: string };
  querySelector(selector: string): unknown;
};

export function letPageThrough(anchor: LayerNode, body: LayerNode, positionOf: (node: LayerNode) => string): (() => void) | null {
  const undo: (() => void)[] = [];
  for (let node = anchor.parentElement; node !== null && node !== body; node = node.parentElement) {
    if (positionOf(node) !== "absolute") continue;
    // a route's layer holds the route's own page and nothing else: with the panel drawn apart, nothing of the page is left in it
    if (node.querySelector(INTERACTIVE) !== null || (node.textContent ?? "").trim() !== "") break;
    const layer = node;
    const before = layer.style.pointerEvents;
    layer.style.pointerEvents = "none";
    undo.push(() => {
      layer.style.pointerEvents = before;
    });
  }
  return undo.length === 0 ? null : () => undo.forEach((restore) => restore());
}
