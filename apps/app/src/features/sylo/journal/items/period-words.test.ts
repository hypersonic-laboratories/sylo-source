// The header's words are Mepedia's, over the Journal's days.

import { describe, expect, it } from "vitest";

import { periodAt } from "../../../mepedia/growth/periods";
import { periodWords } from "./period-words";

const TODAY = "2026-11-11";
const noon = (y: number, m: number, d: number) => new Date(y, m - 1, d, 12).getTime();

describe("the Journal header's words", () => {
  it("say a day as Mepedia does: a title and the date under it", () => {
    expect(periodWords("day", TODAY, TODAY)).toMatchObject({ title: "Today", sub: "Wed, Nov 11", current: true });
    expect(periodWords("day", "2026-11-10", TODAY)).toMatchObject({ title: "Yesterday", sub: "Tue, Nov 10", current: false });
    expect(periodWords("day", "2026-11-03", TODAY)).toMatchObject({ title: "Tue, Nov 3", sub: "8 days ago" });
  });

  it("say a week, a month and a year as Mepedia does", () => {
    expect(periodWords("week", TODAY, TODAY)).toMatchObject({ title: "This week", sub: "Nov 9 - 15" });
    expect(periodWords("month", "2026-10-20", TODAY)).toMatchObject({ title: "October", sub: "2026", last: true });
    expect(periodWords("year", TODAY, TODAY)).toMatchObject({ title: "2026", sub: "So far this year" });
  });

  it("are the very words Mepedia's growth screen reads, so the two headers cannot drift apart", () => {
    for (const range of ["day", "week", "month", "year"] as const) {
      expect(periodWords(range, "2026-09-14", TODAY)).toEqual(periodAt(range, noon(2026, 9, 14), noon(2026, 11, 11)));
    }
  });
});
