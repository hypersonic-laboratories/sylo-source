/**
 * The web's "a hand is on the list": the one input path that breaks the pin on a browser, as a finger landing does on a phone (./useEndFollower.ts usePinLatch).
 *
 * Why input and not only scroll events: the browser reports the person's move and the app's own as one scroll event, so a follow that runs in the same frame
 * (a row measured, a reply growing) can hide a single notch from `scrollStep` (./end-follow.ts), and an instant `scrollToEnd` cancels a smooth scroll the browser
 * has only just begun (a scroll key, the scrollbar). Only the input itself is early enough. It decides nothing about later events: those are
 * scrollStep's, and reaching the end brings the pin back as ever. The input only tells scrollStep whether a hand is near (`handNear`, a short window after the last input).
 *
 * Each kind below says what a hand on THIS list is, so something that only looks like one does not break the pin:
 * - a wheel toward the top whose motion is mostly vertical (a trackpad's sideways swipe over a wide table carries a point or two of vertical noise), more than
 *   noise, and that the list is what scrolls (a nested scroller that can still go up takes the event; so does nothing at all when the list is at its top);
 * - a scroll key toward the top, outside a field, while the focus is on the page or in the list;
 * - a press on the list's own scrollbar (a drag of its thumb, a click in its track), which holds the follow until it is let go;
 * - a finger on the list (touch devices' browsers), which holds the follow until it lifts.
 */

/** A wheel's vertical motion under this (px) is noise, not a hand. */
export const HAND_MIN_DY = 2;

/** The part of an element these rules read (the DOM's own, or a stand-in in tests). */
export type HandEl = { parentElement: HandEl | null; scrollTop: number; scrollHeight: number; clientHeight: number };

const SCROLLS = new Set(["auto", "scroll", "overlay"]);

/**
 * What the browser scrolls for a wheel toward the top over `target`: the nearest ancestor (the list included) that scrolls vertically and has room to go up,
 * and null when the target is not in the list or nothing can go up.
 */
export function scrollerOfWheelUp(target: HandEl | null, list: HandEl, overflowY: (el: HandEl) => string): HandEl | null {
  for (let el = target; el; el = el.parentElement) {
    const scrollable = SCROLLS.has(overflowY(el)) && el.scrollHeight > el.clientHeight + 1;
    if (el === list) return el.scrollTop > 0 ? el : null;
    if (scrollable && el.scrollTop > 0) return el;
  }
  return null;
}

/** Whether a wheel event is a hand on the list: toward the top, mostly vertical, more than noise, and the list is what it scrolls. */
export function wheelIsHand(e: { deltaX: number; deltaY: number; ctrlKey: boolean }, scroller: HandEl | null, list: HandEl): boolean {
  if (e.ctrlKey || !(e.deltaY < 0)) return false;
  if (-e.deltaY < HAND_MIN_DY || -e.deltaY <= Math.abs(e.deltaX)) return false;
  return scroller === list;
}

/** Whether a key press is a hand on the list: a key that scrolls toward the top, not meant for a field or a shortcut, with the focus on the page or in the list. */
export function keyIsHand(
  e: { key: string; shiftKey: boolean; ctrlKey: boolean; metaKey: boolean; altKey: boolean; defaultPrevented: boolean; isComposing: boolean },
  where: { editable: boolean; inListOrPage: boolean },
): boolean {
  if (e.defaultPrevented || e.isComposing || e.ctrlKey || e.metaKey || e.altKey || where.editable || !where.inListOrPage) return false;
  return e.key === "ArrowUp" || e.key === "PageUp" || e.key === "Home" || (e.key === " " && e.shiftKey);
}

/** Whether a press at `clientX` on the list element itself is on its vertical scrollbar (the gutter right of the content box). */
export function pressIsScrollbar(e: { targetIsList: boolean; clientX: number }, list: { left: number; right: number; clientWidth: number }): boolean {
  return e.targetIsList && list.clientWidth < list.right - list.left && e.clientX >= list.left + list.clientWidth && e.clientX <= list.right;
}

/**
 * A fall (the offset went down and the end moved away) while a hand holds the list on the scrollbar or a finger: the person's, whatever the size of the step.
 * Pure so the pairing with ./end-follow.ts scrollStep is tested: the hand's own rule has no threshold, since the hand is the evidence.
 */
export function handFell(hand: boolean, before: { y: number | null; gap: number }, now: { y: number; gap: number }): boolean {
  return hand && before.y !== null && now.y < before.y && now.gap > before.gap;
}

/** How long (ms) after the last input of a hand on the list (a wheel over it, a scroll key, a press on its scrollbar, a finger) a scroll still counts as the person's: a trackpad's glide and a key's smooth scroll go on after the input. */
export const HAND_NEAR_MS = 1200;

/**
 * Whether a person's input is at hand: one holds the list now (`holding`: the scrollbar or a finger), or the last came within HAND_NEAR_MS. The web hands it to
 * ./end-follow.ts scrollStep (`person`), so an offset that fell with the end moved too, with no hand near, is the browser's clamp and a reply's growth in one event, not a scroll up.
 */
export function handNear(holding: boolean, lastInputAt: number | null, now: number): boolean {
  return holding || (lastInputAt !== null && now - lastInputAt <= HAND_NEAR_MS);
}
