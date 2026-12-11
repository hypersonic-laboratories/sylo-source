import { describe, expect, it } from "vitest";

import { columnsIn, evenGrid } from "./columns";

describe("a wide shelf's columns", () => {
  it("holds three where the page has its full width and fewer beside an open sidebar", () => {
    expect(columnsIn(0)).toBe(3);
    expect(columnsIn(912)).toBe(3);
    expect(columnsIn(640)).toBe(2);
    expect(columnsIn(600)).toBe(2);
    expect(columnsIn(560)).toBe(1);
    expect(columnsIn(420)).toBe(1);
  });
  it("never goes under one or over three", () => {
    expect(columnsIn(120)).toBe(1);
    expect(columnsIn(4000)).toBe(3);
  });
});

describe("a wide shelf's grid fills evenly", () => {
  const rows = (count: number, most: number) => {
    const { columns, shown } = evenGrid(count, most);
    return { columns, shown, lastRow: shown - columns * (Math.ceil(shown / columns) - 1) };
  };
  it("never leaves an empty cell in its last row", () => {
    for (let most = 1; most <= 3; most++) {
      for (let count = 1; count <= 9; count++) {
        const { columns, lastRow } = rows(count, most);
        expect(columns, `${count} in ${most}`).toBeLessThanOrEqual(most);
        expect(lastRow, `${count} in ${most}`).toBe(columns);
      }
    }
  });
  it("fills one row with a short shelf, and takes the widest columns a longer one divides into", () => {
    expect(evenGrid(1, 3)).toEqual({ columns: 1, shown: 1 });
    expect(evenGrid(2, 3)).toEqual({ columns: 2, shown: 2 });
    expect(evenGrid(4, 3)).toEqual({ columns: 2, shown: 4 });
    expect(evenGrid(6, 3)).toEqual({ columns: 3, shown: 6 });
    expect(evenGrid(9, 3)).toEqual({ columns: 3, shown: 6 });
  });
  it("hides only what See all reaches: five shows four, three in a room for two stand in one column", () => {
    expect(evenGrid(5, 3)).toEqual({ columns: 2, shown: 4 });
    expect(evenGrid(3, 2)).toEqual({ columns: 1, shown: 3 });
    expect(evenGrid(0, 3)).toEqual({ columns: 1, shown: 0 });
  });
});
