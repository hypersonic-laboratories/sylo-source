import { describe, expect, it } from "vitest";
import { BESIDE_W, besidePlace, CARD_PAD, CARD_W, cardPlace, GAP, ITEM_H, itemHeight } from "./menu-place";

const PHONE = { width: 402, height: 874 };
const INSETS = { top: 62, bottom: 34 };
const row = (y: number, x = 12) => ({ x, y, width: 300, height: 48 });

describe("cardPlace", () => {
  it("hangs the card below a held row, left-aligned with it", () => {
    expect(cardPlace(row(240), 4, PHONE, INSETS)).toEqual({ top: 240 + 48 + GAP, left: 12, above: false });
  });

  it("puts it above a row near the bottom, where it wouldn't fit below", () => {
    const h = 4 * ITEM_H + CARD_PAD * 2;
    expect(cardPlace(row(700), 4, PHONE, INSETS)).toEqual({ top: 700 - GAP - h, left: 12, above: true });
  });

  it("never lets the card under the status bar or off the screen's edges", () => {
    const tall = { width: 402, height: 300 };
    expect(cardPlace(row(150), 4, tall, INSETS).top).toBe(INSETS.top + 12);
    expect(cardPlace(row(240, 0), 4, PHONE, INSETS).left).toBe(12);
    expect(cardPlace(row(240, 300), 4, PHONE, INSETS).left).toBe(PHONE.width - CARD_W - 12);
  });

  it("makes room for every item: a shorter menu fits below where a longer one doesn't", () => {
    const y = PHONE.height - INSETS.bottom - 12 - 48 - GAP - (3 * ITEM_H + CARD_PAD * 2);
    expect(cardPlace(row(y), 3, PHONE, INSETS).above).toBe(false);
    expect(cardPlace(row(y), 4, PHONE, INSETS).above).toBe(true);
  });

  it("makes room for items grown with the text size: near the bottom, a card that fits below at the default size goes above", () => {
    const y = PHONE.height - INSETS.bottom - 12 - 48 - GAP - (4 * ITEM_H + CARD_PAD * 2);
    expect(cardPlace(row(y), 4, PHONE, INSETS).above).toBe(false);
    const itemH = itemHeight(2, 22);
    const place = cardPlace(row(y), 4, PHONE, INSETS, itemH);
    expect(place).toEqual({ top: y - GAP - (4 * itemH + CARD_PAD * 2), left: 12, above: true });
  });
});

describe("itemHeight", () => {
  it("keeps the compact height at the default text size and below it", () => {
    expect(itemHeight(1, 22)).toBe(ITEM_H);
    expect(itemHeight(0.82, 22)).toBe(ITEM_H);
  });

  it("grows with the text, up to the label's own 2× cap", () => {
    expect(itemHeight(1.5, 22)).toBe(51);
    expect(itemHeight(2, 22)).toBe(62);
    expect(itemHeight(3.1, 22)).toBe(62);
  });
});

describe("besidePlace (the rail's menu)", () => {
  const WIDE = { width: 1440, height: 900 };
  const NONE = { top: 0, bottom: 0 };
  const button = { x: 16, y: 836, width: 44, height: 44 };
  it("opens past the button's far side, its bottom on the button's bottom", () => {
    expect(besidePlace(button, 300, WIDE, NONE)).toEqual({ top: 836 + 44 - 300, left: 16 + 44 + GAP });
  });
  it("opens on the other side in a right-to-left window", () => {
    const right = { ...button, x: 1440 - 60 };
    expect(besidePlace(right, 300, WIDE, NONE, true).left).toBe(1440 - 60 - GAP - BESIDE_W);
  });
  it("stays inside the window: a tall card is held below the top, one near the edge is held in", () => {
    expect(besidePlace({ ...button, y: 40 }, 300, WIDE, NONE).top).toBeGreaterThanOrEqual(12);
    expect(besidePlace({ ...button, x: 1400 }, 300, WIDE, NONE).left).toBe(1440 - BESIDE_W - 12);
  });
  it("is wider than a held row's card, for its keys at the rows' ends", () => {
    expect(BESIDE_W).toBeGreaterThan(CARD_W);
  });
});
