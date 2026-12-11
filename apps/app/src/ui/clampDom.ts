/**
 * The web's way to cut a text to `limit` lines at a word, on the element the browser has laid out (no estimate: the browser's own line breaking decides what
 * fits). Self-contained on purpose (it reads nothing but its arguments), so the browser test can run these very functions in a real page.
 *
 * The element is a line-clamped box (react-native-web draws `numberOfLines` as `-webkit-line-clamp`, and one line as no wrapping, hidden overflow and an
 * ellipsis), so a text that does not fit leaves it taller inside than it is (`scrollHeight` over `clientHeight`), or wider (`scrollWidth` over `clientWidth`) for
 * one line.
 */

/** The text node React keeps in the element, with whatever `announce` added after it removed. */
function textNode(el: HTMLElement): Node | null {
  const node = el.firstChild;
  if (node === null || node.nodeType !== 3) return null;
  while (el.lastChild !== node && el.lastChild !== null) el.lastChild.remove();
  el.style.removeProperty("text-overflow");
  return node;
}

/** The width the text of `el` takes, whatever the box clips. */
function textWidth(el: HTMLElement): number {
  const range = el.ownerDocument.createRange();
  range.selectNodeContents(el);
  return range.getBoundingClientRect().width;
}

/** A one-line cut that keeps less than this share of its room is poor: a cut at a seam, or at a letter, is tried (clamp.ts `POOR` and `TIERS`, repeated here: this file reads nothing). */
const POOR_SHARE = 0.5;
const TIER_COUNT = 3;

/** One element to cut: its `limit` lines, its text (`bounded`: the text, or its start when it is longer than the box can ever hold, `clipped`), and where it may end. */
export type Fit = {
  readonly el: HTMLElement;
  readonly limit: number;
  readonly bounded: string;
  readonly clipped: boolean;
  /** The places a cut may fall, ascending, worked out only when the text overflows; a higher `tier` allows more (clamp.ts `cutIndices`). */
  readonly cutsOf: (tier: number) => readonly number[];
  /** The text up to a cut, closed with "…". */
  readonly ended: (end: number) => string;
};

/**
 * Cuts the text of every element of `fits` to the longest of its candidates that does not overflow it (the text up to one of its cuts, closed with "…"), and
 * leaves each showing it. Returns what each shows. The bisection of all of them runs side by side: every round writes each element's next candidate, then
 * reads every element's overflow, so a list of a few hundred rows costs the few layouts of one row (a write and a read per element would lay the list out
 * again for each of them). A text that fits is only read; one that is `clipped` overflows without being tried.
 */
export function fitAll(fits: readonly Fit[]): string[] {
  const nodes = fits.map((f) => textNode(f.el));
  const put = (i: number, s: string) => {
    const node = nodes[i] as Node | null;
    const el = (fits[i] as Fit).el;
    if (node === null) el.textContent = s;
    // not written over when it is what is there, so a text that fits dirties no layout
    else if (node.nodeValue !== s) node.nodeValue = s;
  };
  const overflows = (i: number) => {
    const { el, limit } = fits[i] as Fit;
    return limit === 1 ? el.scrollWidth > el.clientWidth + 1 : el.scrollHeight > el.clientHeight + 1;
  };
  fits.forEach((f, i) => put(i, f.bounded));
  const shown = fits.map((f) => f.bounded);
  // the room of a one-line text: its width with the whole text in it
  const room = fits.map((f) => (f.limit === 1 ? f.el.clientWidth : 0));
  const todo: number[] = [];
  fits.forEach((f, i) => {
    if (f.clipped || overflows(i)) todo.push(i);
  });
  // each round of cuts is made for the texts that have not got one yet; a one-line text whose cut keeps under half of its room is made again with more places to cut
  let tier = 0;
  let pending = todo;
  while (pending.length > 0 && tier < TIER_COUNT) {
    const cuts = new Map<number, readonly number[]>();
    const range = new Map<number, { lo: number; hi: number; best: number }>();
    let active: number[] = [];
    for (const i of pending) {
      const at = (fits[i] as Fit).cutsOf(tier);
      if (at.length === 0) continue;
      cuts.set(i, at);
      range.set(i, { lo: 0, hi: at.length - 1, best: 0 });
      active.push(i);
    }
    while (active.length > 0) {
      const mids = active.map((i) => {
        const r = range.get(i) as { lo: number; hi: number };
        return (r.lo + r.hi) >> 1;
      });
      active.forEach((i, k) => put(i, (fits[i] as Fit).ended((cuts.get(i) as readonly number[])[mids[k] as number] as number)));
      const next: number[] = [];
      active.forEach((i, k) => {
        const r = range.get(i) as { lo: number; hi: number; best: number };
        const mid = mids[k] as number;
        if (overflows(i)) r.hi = mid - 1;
        else {
          r.best = mid;
          r.lo = mid + 1;
        }
        if (r.lo <= r.hi) next.push(i);
      });
      active = next;
    }
    for (const [i, r] of range) {
      shown[i] = (fits[i] as Fit).ended((cuts.get(i) as readonly number[])[r.best] as number);
      put(i, shown[i] as string);
    }
    // read what each one-line cut keeps of its room (all written, then all read); only those with a longer cut to try go on, the others keep the cut they have
    tier += 1;
    pending = [...range.keys()].filter((i) => {
      const f = fits[i] as Fit;
      if (f.limit !== 1 || textWidth(f.el) >= POOR_SHARE * (room[i] as number)) return false;
      const kept = (cuts.get(i) as readonly number[])[(range.get(i) as { best: number }).best] as number;
      return f.cutsOf(tier).some((c) => c > kept);
    });
  }
  return shown;
}

/** `fitAll` of one element. */
export function fitToLines(
  el: HTMLElement,
  limit: number,
  bounded: string,
  clipped: boolean,
  cutsOf: (tier: number) => readonly number[],
  ended: (end: number) => string,
): string {
  return fitAll([{ el, limit, bounded, clipped, cutsOf, ended }])[0] as string;
}

/**
 * Lets a screen reader read the whole `full` text of an element that shows `shown`, a cut of it ending in "…": the element reads as the cut head, then the rest
 * unseen (clipped to a point, out of the flow, so it moves nothing), and the "…" is not read. An element has its own `aria-label` only where a caller set one
 * (an `aria-label` on a role-less element is ignored by many readers, so it could not do this). `fitToLines` takes it away again before it measures.
 *
 * A text of one line also keeps `ghost`, the text after the cut, in the flow but unseen and clipped to the box (`visibility: hidden`, no ellipsis of the
 * browser's): the box is as wide as the whole text would make it, in the room its parent gives it, so a chip or a centred title that hugs its words grows
 * back when its row widens, and the cut never depends on the cut.
 *
 * A text of several lines (no `ghost`) keeps its "…" directly after the cut and the unseen rest after it: the rest is a box out of the flow, which a line may
 * break at, so between the cut and its "…" it let a cut that filled its last line drop the "…" onto a line of its own.
 */
export function announce(el: HTMLElement, full: string, shown: string, ghost?: string): void {
  const node = textNode(el);
  if (node === null || shown === full || !shown.endsWith("\u2026")) return;
  const head = shown.slice(0, -1);
  node.nodeValue = head;
  const rest = el.ownerDocument.createElement("span");
  rest.textContent = full.slice(head.length);
  rest.style.cssText = "position:absolute;top:0;left:0;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap";
  const ellipsis = el.ownerDocument.createElement("span");
  ellipsis.setAttribute("aria-hidden", "true");
  ellipsis.textContent = "…";
  // A text of one line never wraps, so the unseen rest may stand between the cut and its "…". In several lines it may not: a box that is not in the flow is
  // a place a line can break, so a cut that fills its last line to the edge let the "…" drop to a line of its own (a third one), where the browser's own clamp
  // drew a second "…" of its own ("which models it......"). The "…" follows the cut directly, as it did when it was measured, and the rest comes after.
  if (ghost === undefined) el.append(ellipsis, rest);
  else el.append(rest, ellipsis);
  if (ghost !== undefined) {
    const room = el.ownerDocument.createElement("span");
    room.setAttribute("aria-hidden", "true");
    room.style.visibility = "hidden";
    room.textContent = ghost.slice(head.length);
    el.append(room);
    el.style.textOverflow = "clip";
  }
}
