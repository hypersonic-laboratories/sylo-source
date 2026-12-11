// Sources' "This week" by calendar days in the person's own zone: the last seven days, today among them, whatever the length of a day between
// (the clocks going back give one of 25 hours, going forward one of 23), so it holds exactly the sources whose line says today, yesterday or a
// weekday.
import type { ListedSource } from "@sylo/protocol/client/frames";
import { afterAll, describe, expect, it } from "vitest";

// Toronto, the owner's zone: its clocks go back an hour on 1 November 2026 and forward on 14 March 2027. Each test file runs in a process of
// its own, so the zone is set here before any date is made, and put back after.
const zone = process.env.TZ;
process.env.TZ = "America/Toronto";
afterAll(() => {
  process.env.TZ = zone;
});

const { sourceSections, whenWords } = await import("./view");

function source(id: string, at: number): ListedSource {
  return { source: id, kind: "message", at, version: 1, state: "kept", facts: 2 } as ListedSource;
}

const titles = (sources: readonly ListedSource[], now: number) =>
  sourceSections(sources, now).map((section) => [section.title, section.rows.map((row) => row.id)]);

describe("Sources' This week", () => {
  it("leaves out a source seven calendar days old when a 23-hour day lies between", () => {
    const now = new Date(2027, 2, 20, 9, 0).getTime();
    const six = new Date(2027, 2, 14, 10, 0).getTime();
    const seven = new Date(2027, 2, 13, 10, 0).getTime();
    expect(whenWords(seven, now)).toBe("Mar\u00A013");
    expect(titles([source("six", six), source("seven", seven)], now)).toEqual([
      ["This week", ["six"]],
      ["March", ["seven"]],
    ]);
  });

  it("keeps a source six calendar days old when a 25-hour day lies between, and leaves out one seven days old", () => {
    const now = new Date(2026, 10, 6, 0, 30).getTime();
    expect(titles([source("six", new Date(2026, 9, 31, 23, 30).getTime()), source("seven", new Date(2026, 9, 30, 23, 30).getTime())], now)).toEqual([
      ["This week", ["six"]],
      ["October", ["seven"]],
    ]);
  });
});
