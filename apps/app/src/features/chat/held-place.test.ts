import { describe, expect, it } from "vitest";
import { BAR_H, barFit, CARD_PAD, EDGE, GAP, heldPlace, ITEM_H } from "./held-place";

const PHONE = { height: 874 };
const INSETS = { top: 62, bottom: 34 };
const SYLO = { withBar: true, items: 5 };
const CARD_H = 5 * ITEM_H + CARD_PAD * 2;
const bubble = (y: number, height = 80) => ({ x: 12, y, width: 300, height });

describe("heldPlace", () => {
  it("leaves a bubble with room for its bar and menu where it was, the bar over it and the menu under it", () => {
    expect(heldPlace(bubble(300), SYLO, PHONE, INSETS)).toEqual({ top: 300, shown: 80, barTop: 300 - GAP - BAR_H, cardTop: 300 + 80 + GAP });
  });

  it("moves a bubble near the bottom up until its menu fits under it, never over the bubble or the bar", () => {
    const place = heldPlace(bubble(760), SYLO, PHONE, INSETS);
    expect(place.cardTop + CARD_H).toBe(PHONE.height - INSETS.bottom - EDGE);
    expect(place.cardTop).toBe(place.top + place.shown + GAP);
    expect(place.barTop + BAR_H + GAP).toBe(place.top);
  });

  it("moves a bubble near the top down until its bar clears the status bar", () => {
    expect(heldPlace(bubble(40), SYLO, PHONE, INSETS).barTop).toBe(INSETS.top + EDGE);
  });

  it("shows the top of a bubble too tall for the room between its bar and its menu", () => {
    const place = heldPlace(bubble(100, 2000), SYLO, PHONE, INSETS);
    expect(place.barTop).toBe(INSETS.top + EDGE);
    expect(place.cardTop + CARD_H).toBe(PHONE.height - INSETS.bottom - EDGE);
    expect(place.shown).toBeLessThan(2000);
  });

  it("needs no room for a bar over your own bubble", () => {
    expect(heldPlace(bubble(20), { withBar: false, items: 2 }, PHONE, INSETS).top).toBe(INSETS.top + EDGE);
  });

  it("keeps the menu above a keyboard that stays up over it", () => {
    const keyboard = 336;
    const place = heldPlace(bubble(420), SYLO, PHONE, { top: INSETS.top, bottom: keyboard });
    expect(place.top).toBe(226);
    expect(place.cardTop + CARD_H).toBe(PHONE.height - keyboard - EDGE);
  });

  it("makes room for rows grown with the text size", () => {
    const place = heldPlace(bubble(760), { withBar: true, items: 5, itemH: 62 }, PHONE, INSETS);
    expect(place.cardTop + 5 * 62 + 2 * CARD_PAD).toBe(PHONE.height - INSETS.bottom - EDGE);
  });
});

describe("barFit", () => {
  it.each([360, 375, 390, 393])("shows seven reactions and the + on a %i pt window, inside its edges", (width) => {
    const fit = barFit(width, 8);
    expect(fit).toEqual({ shown: 7, width: 332 });
    expect(fit.width).toBeLessThanOrEqual(width - 2 * EDGE);
  });

  it("shows all eight from 402 pt", () => {
    expect(barFit(402, 8)).toEqual({ shown: 8, width: 372 });
    expect(barFit(1280, 8)).toEqual({ shown: 8, width: 372 });
  });

  it("always keeps one reaction beside the +", () => {
    expect(barFit(100, 8).shown).toBe(1);
  });
});
