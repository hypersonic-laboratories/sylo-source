// The logo strip of Import (ProviderRow) at the narrow phones and text sizes it was cramped at: six on a line only where six ringed logos fit side by
// side, else full rows, and every cell as wide as its ringed logo and its name, so no ring overlaps the next and no name is cut.
import { describe, expect, test } from "vitest";

import { labelWidth, optionLayout } from "@/ui/optionLayout";
import { IMPORT_PICK } from "../assistants";
import { logoCellWidth, RINGED, STRIP_GAP } from "./logo-strip";

const CAPTION = 12;
const GUTTERS = 32;
const NAMES = IMPORT_PICK.map((f) => (f === "Another app" ? "Other" : f));

function strip(window: number, scale: number) {
  const room = window - GUTTERS;
  const cell = logoCellWidth(NAMES, { size: CAPTION, scale });
  const widths = NAMES.map(() => cell);
  // as EvenOptions with fillRow: one row of equal cells when each fits its share, else the one rule
  const share = (room - STRIP_GAP * (NAMES.length - 1)) / NAMES.length;
  const shape = cell <= share ? { kind: "grid" as const, columns: NAMES.length } : optionLayout({ widths, room, gap: STRIP_GAP, overflow: "stack" });
  const columns = shape.kind === "grid" ? shape.columns : NAMES.length;
  return { cell, columns, drawn: (room - STRIP_GAP * (columns - 1)) / columns };
}

describe("the logo strip fits narrow phones", () => {
  test.each([
    [411, 1, 6],
    [411, 1.3, 3],
    [411, 2, 3],
    [360, 1, 3],
    [360, 1.3, 3],
    [360, 2, 3],
    [320, 1, 3],
    [320, 1.3, 3],
    [320, 2, 2],
  ])("%i pt at %sx text: %i to a row", (window, scale, columns) => {
    expect(strip(window, scale).columns).toBe(columns);
  });

  test.each([320, 360, 411])("at %i pt no ring overlaps the next and no name is cut, at any text size", (window) => {
    for (const scale of [1, 1.15, 1.3, 1.5, 2, 2.5]) {
      const { cell, drawn } = strip(window, scale);
      expect(drawn).toBeGreaterThanOrEqual(RINGED);
      expect(drawn).toBeGreaterThanOrEqual(cell);
      for (const name of NAMES) expect(drawn).toBeGreaterThanOrEqual(labelWidth(name, { size: CAPTION, scale, chrome: 0 }));
    }
  });

  test("a cell is the ringed logo where every name is narrower", () => {
    expect(logoCellWidth(NAMES, { size: CAPTION, scale: 1 })).toBe(RINGED);
    expect(logoCellWidth(NAMES, { size: CAPTION, scale: 2 })).toBeGreaterThan(RINGED);
  });
});
