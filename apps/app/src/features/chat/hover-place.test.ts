import { describe, expect, it, vi } from "vitest";

import { EDGE, GAP, menuPlace, pickerPlace, pillPlace } from "./hover-place";
import { hoverRow, LINGER_MS, useHoverRow } from "./hover-row";

// A message's actions on a computer (./HoverActions.tsx): where what they open lands, and how long they stay.
const VIEW = { width: 1280, height: 800 };
const PILL = { width: 300, height: 52 };
const PICKER = { width: 324, height: 360 };
const MENU = { width: 220, height: 170 };
const button = (left: number, top: number) => ({ left, top, right: left + 32, bottom: top + 32 });

describe("what a message's actions open", () => {
  it("the pill opens over its button, starting a little before it; under it with no room over it", () => {
    const over = pillPlace(button(600, 400), PILL, VIEW);
    expect(over).toEqual({ left: 594, top: 400 - GAP - PILL.height, above: true });
    const under = pillPlace(button(600, 20), PILL, VIEW);
    expect(under.above).toBe(false);
    expect(under.top).toBe(52 + GAP);
  });

  it("never past the window's edges, whatever the button's place", () => {
    for (const [x, y] of [
      [0, 0],
      [1270, 790],
      [1250, 30],
      [3, 700],
    ] as const) {
      for (const [spot, box] of [
        [pillPlace(button(x, y), PILL, VIEW), PILL],
        [menuPlace(button(x, y), MENU, VIEW), MENU],
        [menuPlace({ x, y }, MENU, VIEW), MENU],
      ] as const) {
        expect(spot.left).toBeGreaterThanOrEqual(EDGE);
        expect(spot.top).toBeGreaterThanOrEqual(EDGE);
        expect(spot.left + box.width).toBeLessThanOrEqual(VIEW.width - EDGE);
        expect(spot.top + box.height).toBeLessThanOrEqual(VIEW.height - EDGE);
      }
    }
  });

  it("the picker starts where the pill starts, on the side away from the button where it fits, else the other", () => {
    const pill = pillPlace(button(600, 500), PILL, VIEW);
    const picker = pickerPlace(pill, PILL, PICKER, VIEW);
    expect(picker.left).toBe(pill.left);
    expect(picker.top + PICKER.height).toBe(pill.top - GAP);
    // a pill over a button near the top: no room for the picker over it, so under it
    const high = pillPlace(button(600, 130), PILL, VIEW);
    expect(pickerPlace(high, PILL, PICKER, VIEW).top).toBe(high.top + PILL.height + GAP);
  });

  it("the menu hangs under its button, ending at its end; over it near the window's foot; from the pointer on a right-click", () => {
    expect(menuPlace(button(600, 300), MENU, VIEW)).toEqual({ left: 632 - MENU.width, top: 338 });
    expect(menuPlace(button(600, 700), MENU, VIEW).top).toBe(700 - 6 - MENU.height);
    expect(menuPlace({ x: 400, y: 300 }, MENU, VIEW)).toEqual({ left: 400, top: 300 });
    // near the window's end and foot: it opens back toward the pointer's other side
    expect(menuPlace({ x: 1200, y: 760 }, MENU, VIEW)).toEqual({ left: 1200 - MENU.width, top: 760 - MENU.height });
  });
});

describe("how long a message's actions stay", () => {
  it("one message's at a time; a moment after the pointer leaves; while a pill or menu of theirs is open", () => {
    vi.useFakeTimers();
    hoverRow.enter("a");
    expect(useHoverRow.getState().shown).toBe("a");
    // crossing to the row beside the bubble, or overshooting it: back before the linger is up, nothing changes
    hoverRow.leave("a");
    vi.advanceTimersByTime(LINGER_MS - 50);
    hoverRow.enter("a");
    vi.advanceTimersByTime(LINGER_MS * 2);
    expect(useHoverRow.getState().shown).toBe("a");
    // another message takes them at once
    hoverRow.leave("a");
    hoverRow.enter("b");
    expect(useHoverRow.getState().shown).toBe("b");
    vi.advanceTimersByTime(LINGER_MS * 2);
    expect(useHoverRow.getState().shown).toBe("b");
    // left for good: gone after the linger, not before
    hoverRow.leave("b");
    vi.advanceTimersByTime(LINGER_MS - 1);
    expect(useHoverRow.getState().shown).toBe("b");
    vi.advanceTimersByTime(2);
    expect(useHoverRow.getState().shown).toBe(null);
    // a pin holds them whatever the pointer does
    hoverRow.pin("c");
    expect(useHoverRow.getState().pinned).toBe("c");
    hoverRow.pin(null);
    vi.useRealTimers();
  });
});
