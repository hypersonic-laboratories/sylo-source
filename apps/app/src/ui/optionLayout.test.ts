import { describe, expect, it } from "vitest";

import { fitsEqualRow, gridRows, labelWidth, MAX_ROWS, narrowestWidth, optionLayout } from "./optionLayout.ts";

const GAP = 8;
const PHONE = 343; // a 375 pt phone's column, inside its 16 pt gutters
const same = (count: number, width: number) => Array.from({ length: count }, () => width);

describe("optionLayout", () => {
  it("lays one option, or none, on its own line", () => {
    expect(optionLayout({ widths: [], room: PHONE, gap: GAP })).toEqual({ kind: "row" });
    expect(optionLayout({ widths: [400], room: PHONE, gap: GAP })).toEqual({ kind: "row" });
  });

  it("keeps a group on one line when it fits there at its own widths", () => {
    expect(optionLayout({ widths: [60, 80, 130], room: PHONE, gap: GAP })).toEqual({ kind: "row" });
    // exactly the room
    expect(optionLayout({ widths: [100, 100, 127], room: PHONE, gap: GAP })).toEqual({ kind: "row" });
  });

  it("never leaves three as two and one: they scroll on one line", () => {
    // the routines' three starters at a phone's width: 2 + 1 was the ragged case
    expect(optionLayout({ widths: [160, 150, 145], room: PHONE, gap: GAP })).toEqual({ kind: "scroll" });
  });

  it("fills four as two full rows of two", () => {
    expect(optionLayout({ widths: [160, 160, 150, 145], room: PHONE, gap: GAP })).toEqual({ kind: "grid", columns: 2 });
  });

  it("puts four on one row in a wide window", () => {
    expect(optionLayout({ widths: [160, 160, 150, 145], room: 720, gap: GAP })).toEqual({ kind: "row" });
  });

  it("takes the most to a row that divides the group evenly and fits at the widest option's width", () => {
    // eight: four to a row where four fit, two where only two do
    expect(optionLayout({ widths: same(8, 120), room: 520, gap: GAP })).toEqual({ kind: "grid", columns: 4 });
    expect(optionLayout({ widths: same(8, 160), room: PHONE, gap: GAP })).toEqual({ kind: "grid", columns: 2 });
    // six: three to a row, not two
    expect(optionLayout({ widths: same(6, 100), room: PHONE, gap: GAP })).toEqual({ kind: "grid", columns: 3 });
    // one wide option sets every cell's width
    expect(optionLayout({ widths: same(8, 60), room: PHONE, gap: GAP })).toEqual({ kind: "grid", columns: 4 });
    expect(optionLayout({ widths: [...same(7, 60), 150], room: PHONE, gap: GAP })).toEqual({ kind: "grid", columns: 2 });
  });

  it("scrolls a group with no even rows", () => {
    expect(optionLayout({ widths: same(5, 120), room: PHONE, gap: GAP })).toEqual({ kind: "scroll" });
    expect(optionLayout({ widths: same(7, 150), room: PHONE, gap: GAP })).toEqual({ kind: "scroll" });
  });

  it("scrolls rather than build a wall of rows", () => {
    expect(optionLayout({ widths: same(10, 160), room: PHONE, gap: GAP })).toEqual({ kind: "scroll" });
    expect(optionLayout({ widths: same(10, 160), room: PHONE, gap: GAP, maxRows: 5 })).toEqual({ kind: "grid", columns: 2 });
    expect(MAX_ROWS).toBe(4);
  });

  it("stacks one to a row when not even two fit side by side", () => {
    // the largest text sizes
    expect(optionLayout({ widths: same(4, 200), room: PHONE, gap: GAP })).toEqual({ kind: "grid", columns: 1 });
    expect(optionLayout({ widths: same(7, 200), room: PHONE, gap: GAP })).toEqual({ kind: "grid", columns: 1 });
  });

  it("scrolls on one line until the room is measured, so nothing shows ragged first", () => {
    expect(optionLayout({ widths: same(3, 100), room: 0, gap: GAP })).toEqual({ kind: "scroll" });
    expect(optionLayout({ widths: same(3, 100), room: Number.NaN, gap: GAP })).toEqual({ kind: "scroll" });
  });

  it("is never ragged at any count from one to nine, at any room", () => {
    for (let count = 1; count <= 9; count += 1) {
      for (const room of [120, 200, PHONE, 520, 720, 1200]) {
        for (const width of [40, 90, 160, 260]) {
          const shape = optionLayout({ widths: same(count, width), room, gap: GAP });
          if (shape.kind === "grid") {
            expect(count % shape.columns, `${count} at ${width} in ${room}`).toBe(0);
            expect(count / shape.columns).toBeLessThanOrEqual(shape.columns === 1 ? count : MAX_ROWS);
          }
          if (shape.kind === "row" && count > 1) expect(count * width + (count - 1) * GAP).toBeLessThanOrEqual(room);
        }
      }
    }
  });

  it("lets words wrap inside equal cells before it scrolls or stacks, for options that can wrap", () => {
    // Eight pills on a 375 pt phone: "Something else" is a hair too wide for half the column on one line
    const widths = [94, 107, 101, 98, 136, 108, 125, 178];
    const narrowest = [94, 107, 101, 98, 136, 108, 125, 136];
    expect(optionLayout({ widths, room: PHONE, gap: GAP })).toEqual({ kind: "grid", columns: 1 });
    expect(optionLayout({ widths, narrowest, room: PHONE, gap: GAP })).toEqual({ kind: "grid", columns: 2 });
    // where they fit unwrapped, the most to a row unwrapped still wins over more to a row wrapped
    expect(optionLayout({ widths: same(6, 160), narrowest: same(6, 80), room: PHONE, gap: GAP })).toEqual({ kind: "grid", columns: 2 });
    // and one line still wins over any grid
    expect(optionLayout({ widths: same(4, 60), narrowest: same(4, 40), room: PHONE, gap: GAP })).toEqual({ kind: "row" });
    // five have no even rows, wrapped or not
    expect(optionLayout({ widths: same(5, 160), narrowest: same(5, 80), room: PHONE, gap: GAP })).toEqual({ kind: "scroll" });
    // wrapping can't help a word wider than half the room
    expect(optionLayout({ widths: same(4, 260), narrowest: same(4, 200), room: PHONE, gap: GAP })).toEqual({ kind: "grid", columns: 1 });
  });

  it("stacks instead of scrolling for a group that must stay in view", () => {
    // the live browser's three keys at the largest text sizes: Delete is never off the edge
    expect(optionLayout({ widths: [150, 150, 150], room: PHONE, gap: GAP, overflow: "stack" })).toEqual({ kind: "grid", columns: 1 });
    expect(optionLayout({ widths: same(5, 120), room: PHONE, gap: GAP, overflow: "stack" })).toEqual({ kind: "grid", columns: 1 });
    // an even grid or one line still wins
    expect(optionLayout({ widths: same(4, 150), room: PHONE, gap: GAP, overflow: "stack" })).toEqual({ kind: "grid", columns: 2 });
    expect(optionLayout({ widths: same(3, 90), room: PHONE, gap: GAP, overflow: "stack" })).toEqual({ kind: "row" });
    // before the room is measured it stacks too, rather than scroll
    expect(optionLayout({ widths: same(3, 90), room: 0, gap: GAP, overflow: "stack" })).toEqual({ kind: "grid", columns: 1 });
  });
});

describe("gridRows", () => {
  it("cuts the items into full rows, in order", () => {
    expect(gridRows([1, 2, 3, 4], 2)).toEqual([
      [1, 2],
      [3, 4],
    ]);
    expect(gridRows(["a", "b", "c"], 1)).toEqual([["a"], ["b"], ["c"]]);
    expect(gridRows([], 3)).toEqual([]);
    expect(gridRows([1, 2], 0)).toEqual([[1], [2]]);
  });
});

describe("narrowestWidth", () => {
  it("is the option at its longest word, so a label wraps no tighter than that", () => {
    expect(narrowestWidth("Something else", { size: 15, chrome: 60 })).toBe(labelWidth("Something", { size: 15, chrome: 60 }));
    expect(narrowestWidth("Home", { size: 15, chrome: 60 })).toBe(labelWidth("Home", { size: 15, chrome: 60 }));
    expect(narrowestWidth("Every  evening", { size: 15, scale: 2, chrome: 60 })).toBe(labelWidth("evening", { size: 15, scale: 2, chrome: 60 }));
  });
});

describe("labelWidth", () => {
  it("grows with the words, the text size and what the option draws around them", () => {
    const short = labelWidth("Home", { size: 15, chrome: 60 });
    const long = labelWidth("Something else", { size: 15, chrome: 60 });
    expect(long).toBeGreaterThan(short);
    expect(labelWidth("Home", { size: 15, scale: 2, chrome: 60 })).toBeGreaterThan(short);
    expect(labelWidth("", { size: 15, chrome: 60 })).toBe(60);
    // the text size never shrinks a guess below its default
    expect(labelWidth("Home", { size: 15, scale: 0.8, chrome: 60 })).toBe(short);
  });
});

describe("fitsEqualRow", () => {
  it("takes one row of equal cells when the widest option fits its share, gaps between", () => {
    // a setting's three choices on a phone: each has 109 of the 343
    expect(fitsEqualRow([90, 100, 70], PHONE, GAP)).toBe(true);
    expect(fitsEqualRow([90, 110, 70], PHONE, GAP)).toBe(false);
    expect(fitsEqualRow(same(4, 79), PHONE, GAP)).toBe(true);
    expect(fitsEqualRow(same(4, 80), PHONE, GAP)).toBe(false);
    expect(fitsEqualRow([], PHONE, GAP)).toBe(false);
    expect(fitsEqualRow([10], 0, GAP)).toBe(false);
  });
});
