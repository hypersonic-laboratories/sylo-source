// The numbers the memory index files the Journal's words under: an item by its sequence number, a summary by a negative number that names its kind and key.
import { describe, expect, it } from "vitest";
import { periodOfRowId, periodRowId, periodWords } from "./journal-index-ids.ts";

describe("a period's row number", () => {
  const periods = [
    { kind: "day", key: "2026-11-04" },
    { kind: "day", key: "0999-01-01" },
    { kind: "week", key: "2026-11-02" },
    { kind: "month", key: "2026-11" },
    { kind: "year", key: "2026" },
  ] as const;

  it("is below 0, and names the same period back", () => {
    for (const period of periods) {
      const id = periodRowId(period.kind, period.key);
      expect(id).toBeLessThan(0);
      expect(Number.isSafeInteger(id)).toBe(true);
      expect(periodOfRowId(id)).toEqual(period);
    }
  });

  it("is never another period's, and an item's number names no period", () => {
    const ids = periods.map((period) => periodRowId(period.kind, period.key));
    expect(new Set(ids).size).toBe(ids.length);
    expect(periodOfRowId(1)).toBeUndefined();
    expect(periodOfRowId(0)).toBeUndefined();
    expect(periodOfRowId(-1)).toBeUndefined();
    expect(periodOfRowId(Number.NaN)).toBeUndefined();
  });

  it("reads as the headline, the bullets and what is still open", () => {
    expect(periodWords({ headline: "A good week", bullets: ["Gate fixed"], stillOpen: ["Taxes"] })).toBe("A good week. Gate fixed. Taxes");
  });
});
