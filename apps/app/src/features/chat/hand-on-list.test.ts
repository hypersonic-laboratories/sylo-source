import { describe, expect, it } from "vitest";

import { type PinState, scrollStart, scrollStep } from "./end-follow";
import { HAND_NEAR_MS, type HandEl, handFell, handNear, keyIsHand, pressIsScrollbar, scrollerOfWheelUp, wheelIsHand } from "./hand-on-list";

// a tree of stand-in elements: the list, a row inside it, a wide table inside the row (scrolls sideways), a code block (scrolls both ways)
const el = (parent: HandEl | null, o: Partial<HandEl> = {}): HandEl => ({ parentElement: parent, scrollTop: 0, scrollHeight: 100, clientHeight: 100, ...o });
const list = el(null, { scrollTop: 4000, scrollHeight: 9000, clientHeight: 800 });
const row = el(list);
const table = el(row, { scrollHeight: 120, clientHeight: 120 }); // overflow-x: auto; no vertical room
const code = el(row, { scrollTop: 30, scrollHeight: 400, clientHeight: 200 }); // a tall block that can still go up
const codeAtTop = el(row, { scrollTop: 0, scrollHeight: 400, clientHeight: 200 });
const styleOf = (e: HandEl) => (e === list || e === code || e === codeAtTop ? "auto" : e === table ? "auto" : "visible");

const wheel = (deltaX: number, deltaY: number, ctrlKey = false) => ({ deltaX, deltaY, ctrlKey });
const hand = (w: { deltaX: number; deltaY: number; ctrlKey: boolean }, target: HandEl | null) => wheelIsHand(w, scrollerOfWheelUp(target, list, styleOf), list);

describe("a hand on the web's list: the wheel", () => {
  it("is a notch toward the top over the list", () => {
    expect(hand(wheel(0, -100), row)).toBe(true);
    expect(hand(wheel(0, -4), list)).toBe(true);
  });
  it("is not a wheel toward the bottom, a pinch (ctrl), or noise", () => {
    expect(hand(wheel(0, 100), row)).toBe(false);
    expect(hand(wheel(0, 0), row)).toBe(false);
    expect(hand(wheel(0, -100, true), row)).toBe(false);
    expect(hand(wheel(0, -1), row)).toBe(false);
  });
  it("is not a horizontal trackpad swipe over a wide table, whose vertical component is noise", () => {
    // mostly sideways with a point of upward drift
    expect(hand(wheel(-60, -1), table)).toBe(false);
    expect(hand(wheel(60, -2), table)).toBe(false);
    // even a few points of vertical, when the sideways motion is larger
    expect(hand(wheel(-40, -6), table)).toBe(false);
    // and the same swipe over the rows themselves
    expect(hand(wheel(-60, -1), row)).toBe(false);
  });
  it("is not a wheel that a nested scroller takes: a tall block that can still go up scrolls, not the list", () => {
    expect(scrollerOfWheelUp(code, list, styleOf)).toBe(code);
    expect(hand(wheel(0, -100), code)).toBe(false);
    // at its own top it passes the wheel on to the list
    expect(scrollerOfWheelUp(codeAtTop, list, styleOf)).toBe(list);
    expect(hand(wheel(0, -100), codeAtTop)).toBe(true);
  });
  it("is not a wheel over a list that cannot go up (at its top), nor over something outside the list", () => {
    const top = el(null, { scrollTop: 0, scrollHeight: 9000, clientHeight: 800 });
    expect(
      wheelIsHand(
        wheel(0, -100),
        scrollerOfWheelUp(el(top), top, () => "auto"),
        top,
      ),
    ).toBe(false);
    const outside = el(null);
    expect(scrollerOfWheelUp(outside, list, styleOf)).toBe(null);
    expect(wheelIsHand(wheel(0, -100), null, list)).toBe(false);
  });
});

describe("a hand on the web's list: keys and the scrollbar", () => {
  const key = (k: string, o: Partial<Parameters<typeof keyIsHand>[0]> = {}) => ({
    key: k,
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    defaultPrevented: false,
    isComposing: false,
    ...o,
  });
  const page = { editable: false, inListOrPage: true };
  it("are the keys that scroll toward the top, with the focus on the page or in the list", () => {
    for (const k of ["ArrowUp", "PageUp", "Home"]) expect(keyIsHand(key(k), page)).toBe(true);
    expect(keyIsHand(key(" ", { shiftKey: true }), page)).toBe(true);
  });
  it("are not the keys that scroll down, Space alone, a shortcut, a key a field owns or one something else took", () => {
    for (const k of ["ArrowDown", "PageDown", "End", "a", " "]) expect(keyIsHand(key(k), page)).toBe(false);
    expect(keyIsHand(key("ArrowUp", { metaKey: true }), page)).toBe(false);
    expect(keyIsHand(key("ArrowUp", { altKey: true }), page)).toBe(false);
    expect(keyIsHand(key("PageUp"), { editable: true, inListOrPage: true })).toBe(false);
    expect(keyIsHand(key("PageUp"), { editable: false, inListOrPage: false })).toBe(false);
    expect(keyIsHand(key("PageUp", { defaultPrevented: true }), page)).toBe(false);
    expect(keyIsHand(key("Home", { isComposing: true }), page)).toBe(false);
  });
  const box = { left: 100, right: 900, clientWidth: 785 };
  it("a press on the list's own scrollbar is a hand: the gutter right of the content, on the list itself", () => {
    expect(pressIsScrollbar({ targetIsList: true, clientX: 890 }, box)).toBe(true);
    expect(pressIsScrollbar({ targetIsList: true, clientX: 500 }, box)).toBe(false);
    expect(pressIsScrollbar({ targetIsList: false, clientX: 890 }, box)).toBe(false);
    // a list with no scrollbar gutter has none to press
    expect(pressIsScrollbar({ targetIsList: true, clientX: 899 }, { left: 100, right: 900, clientWidth: 800 })).toBe(false);
  });
  it("a fall of any size under a hand is the person's; with no hand, or a rise, it is not", () => {
    expect(handFell(true, { y: 4000, gap: 800 }, { y: 3999, gap: 801 })).toBe(true);
    expect(handFell(false, { y: 4000, gap: 800 }, { y: 3999, gap: 801 })).toBe(false);
    expect(handFell(true, { y: 4000, gap: 800 }, { y: 4001, gap: 799 })).toBe(false);
    expect(handFell(true, { y: null, gap: 0 }, { y: 3999, gap: 801 })).toBe(false);
    // the browser's own correction under a hand (the offset falls with the content, the gap stays) is not
    expect(handFell(true, { y: 4000, gap: 800 }, { y: 3900, gap: 800 })).toBe(false);
  });
});

describe("a horizontal swipe does not break the web's pin", () => {
  it("the wheel path and the scroll events agree: a sideways swipe over a wide table moves the list by nothing, and the pin holds", () => {
    // the swipe reaches no input rule (above), and the list's own scroll events are not moved by it: nothing at all happens to the pin
    const pin: PinState = { pinned: true, touch: 0 };
    const mem = scrollStart("k", 8200, 0);
    const after = scrollStep(pin, mem, "k", { y: 8200, gap: 0, at: 1, back: 80 });
    expect(after.pin.pinned).toBe(true);
    expect(hand(wheel(-60, -1), table)).toBe(false);
  });
});

describe("a fall that comes with the end moving, with no hand near, is no scroll up", () => {
  // the list stood at its end (offset 3000, gap 0). The composer got 48 pt shorter, so the browser clamped the offset to 2952, and a reply's room then grew the content by 148 before the
  // scroll event was dispatched: one event, offset 2952 and the end 148 away. That is the numbers of a scroll up of 48 that raised the gap by 148.
  const pin: PinState = { pinned: true, touch: 0 };
  const at = (person?: boolean) =>
    scrollStep(pin, scrollStart("k", 3000, 0), "k", { y: 2952, gap: 148, at: 1, back: 80, ...(person === undefined ? {} : { person }) });

  it("keeps the pin when no hand is near, and breaks it when one is (or when nothing says: a phone's own events)", () => {
    expect(at(false).pin.pinned).toBe(true);
    expect(at(true).pin.pinned).toBe(false);
    expect(at().pin.pinned).toBe(false);
  });

  it("does not count the fall toward breaking the pin later", () => {
    expect(at(false).memory.fall).toBe(0);
    expect(at(true).memory.fall).toBe(48);
  });

  it("is still a scroll up when the end stayed where it was, hand or no hand (the content did not change: a screen reader's scroll, a find in the page)", () => {
    const up = scrollStep(pin, scrollStart("k", 3000, 0), "k", { y: 2500, gap: 500, at: 1, back: 80, person: false });
    expect(up.pin.pinned).toBe(false);
  });

  it("a hand is near while one holds the list and for HAND_NEAR_MS after the last input, and not before any", () => {
    expect(handNear(true, null, 5000)).toBe(true);
    expect(handNear(false, null, 5000)).toBe(false);
    expect(handNear(false, 1000, 1000 + HAND_NEAR_MS)).toBe(true);
    expect(handNear(false, 1000, 1000 + HAND_NEAR_MS + 1)).toBe(false);
  });
});
