/**
 * Where a streaming block's words end, web: read from the DOM in the frame that adds the next words, once laid out
 * (a Range over the last character on screen). It reads the layout with the new words in place, so
 * even a word that re-wraps is placed right. No marker: `row` holds the block's Text as its last
 * child (after a list marker); `box` is the veils' frame. Native: textEnd.native.ts.
 *
 * A link's site label (" booking.com ↗", drawn after a link whose words don't name it) is on screen but
 * not in the block's words: its text nodes carry `data-site` and `textEndAt` doesn't count them, so a
 * length in words lands where those words end (counting the label put each veil after a link early,
 * over words already shown, which blinked out and faded in again).
 */
import type { TextEnd, TextRefs } from "./textEnd.native";

/** The mark on a site label's Text (`dataSet={{ site: "1" }}`, StreamingText's `drawSite`). */
const SITE = "[data-site]";

/** The text nodes of the block's Text, in order, each with whether it is a site label's. */
function textNodes(row: unknown): { text: HTMLElement; nodes: { node: Text; site: boolean }[] } | null {
  if (typeof HTMLElement === "undefined" || !(row instanceof HTMLElement)) return null;
  const text = row.lastElementChild;
  if (!(text instanceof HTMLElement)) return null;
  const walk = document.createTreeWalker(text, NodeFilter.SHOW_TEXT);
  const nodes: { node: Text; site: boolean }[] = [];
  for (let n = walk.nextNode(); n; n = walk.nextNode()) nodes.push({ node: n as Text, site: !!n.parentElement?.closest(SITE) });
  return { text, nodes };
}

/** Where the character at `at` - 1 of `node` ends, relative to `box`. */
function endIn(text: HTMLElement, box: HTMLElement, node: Text, at: number): TextEnd {
  // the last character on screen: the veil starts at its trailing edge, on its line
  const range = document.createRange();
  range.setStart(node, at - 1);
  range.setEnd(node, at);
  const rects = range.getClientRects();
  const r = rects.length ? rects[rects.length - 1] : range.getBoundingClientRect();
  const b = box.getBoundingClientRect();
  const k = b.width ? box.offsetWidth / b.width : 1; // undo an ancestor's scale
  const lineHeight = parseFloat(getComputedStyle(text).lineHeight);
  const height = Number.isFinite(lineHeight) ? lineHeight : r.height * k;
  // the glyph box sits centred in its line box (half-leading above and below)
  return { x: (r.right - b.left) * k, y: (r.top + r.height / 2 - b.top) * k - height / 2, height };
}

/**
 * Where its first `len` characters of words end now, relative to `box`. Site labels don't count; one right after those words was on screen
 * with them, so the end is after it.
 */
export function textEndAt({ box, row }: TextRefs, len: number): TextEnd | null {
  const found = textNodes(row);
  if (!found || !(box instanceof HTMLElement) || len <= 0) return null;
  const { nodes } = found;
  let left = len;
  for (let i = 0; i < nodes.length; i++) {
    const { node, site } = nodes[i] as { node: Text; site: boolean };
    if (site) continue;
    const n = node.data.length;
    if (left > n) {
      left -= n;
      continue;
    }
    if (left < n) return endIn(found.text, box, node, left);
    // the words end with this node: a site label right after it showed with them
    let j = i;
    while (nodes[j + 1]?.site && (nodes[j + 1] as { node: Text }).node.data.length > 0) j++;
    const last = (nodes[j] as { node: Text }).node;
    return endIn(found.text, box, last, j === i ? left : last.data.length);
  }
  return null;
}

/** Where all of the block's text ends now, site labels included. */
export function textEndNow({ box, row }: TextRefs): TextEnd | null {
  const found = textNodes(row);
  if (!found || !(box instanceof HTMLElement)) return null;
  for (let i = found.nodes.length - 1; i >= 0; i--) {
    const { node } = found.nodes[i] as { node: Text };
    if (node.data.length > 0) return endIn(found.text, box, node, node.data.length);
  }
  return null;
}
