// The Journal list's steps: pages merge by day, Today is open and the rest closed, a day's entries are wanted when it opens, and an entry written live shows once.
import { describe, expect, it } from "vitest";

import { dayHeading, daysBefore, initial, isOpen, nextCursor, toggled, wantsEntries, withDayEntries, withLiveEntry, withPage, withRefresh } from "./model.ts";
import type { JournalDay, JournalEntry } from "./types.ts";

const entry = (id: string, day: string, at: number, kind: JournalEntry["kind"] = "task.finished"): JournalEntry => ({ id, day, at, kind, p: { title: id } });
const day = (d: string, count: number, notable = count, extra: Partial<JournalDay> = {}): JournalDay => ({ day: d, count, notable, ...extra });

describe("a day's name", () => {
  it("is Today, Yesterday, then the short date, with the year only from another year", () => {
    expect(dayHeading("2026-10-16", "2026-10-16")).toBe("Today");
    expect(dayHeading("2026-10-15", "2026-10-16")).toBe("Yesterday");
    expect(dayHeading("2026-10-14", "2026-10-16")).toBe("Oct 14");
    expect(dayHeading("2025-12-31", "2026-01-02")).toBe("Dec 31, 2025");
  });

  it("counts back across a month and a year", () => {
    expect(daysBefore("2026-03-01", 1)).toBe("2026-02-28");
    expect(daysBefore("2026-01-01", 1)).toBe("2025-12-31");
    expect(daysBefore("2026-10-16", 7)).toBe("2026-10-09");
  });
});

describe("pages", () => {
  it("keep the days newest first, the cursor on the oldest, and ask for the next page from it while there is more", () => {
    let s = initial("2026-10-16");
    s = withPage(s, [day("2026-10-14", 3), day("2026-10-16", 5), day("2026-10-15", 4)], true);
    expect(s.days.map((d) => d.day)).toEqual(["2026-10-16", "2026-10-15", "2026-10-14"]);
    expect(nextCursor(s)).toBe("2026-10-14");
    s = withPage(s, [day("2026-10-13", 2), day("2026-10-12", 1)], false);
    expect(s.days.map((d) => d.day)).toEqual(["2026-10-16", "2026-10-15", "2026-10-14", "2026-10-13", "2026-10-12"]);
    expect(nextCursor(s)).toBeUndefined();
  });

  it("merge a day sent again without losing the entries or summary the list already holds", () => {
    let s = withPage(initial("2026-10-16"), [day("2026-10-15", 2, 2, { summary: "I booked it." })], true);
    s = withDayEntries(s, "2026-10-15", [entry("j1", "2026-10-15", 10), entry("j2", "2026-10-15", 20)], false);
    s = withPage(s, [day("2026-10-15", 3, 3)], true);
    expect(s.days[0]).toMatchObject({ count: 3, summary: "I booked it." });
    expect(s.days[0].entries?.map((e) => e.id)).toEqual(["j2", "j1"]);
  });
});

describe("opening and closing", () => {
  const s0 = withPage(
    initial("2026-10-16"),
    [day("2026-10-16", 2, 2, { entries: [entry("a", "2026-10-16", 5), entry("b", "2026-10-16", 9)] }), day("2026-10-15", 4)],
    false,
  );

  it("starts with Today open and every other day closed", () => {
    expect(isOpen(s0, "2026-10-16")).toBe(true);
    expect(isOpen(s0, "2026-10-15")).toBe(false);
    expect(wantsEntries(s0)).toEqual([]);
  });

  it("asks for a day's entries when it opens, until they are there, and a closed day keeps its summary row", () => {
    const opened = toggled(s0, "2026-10-15");
    expect(isOpen(opened, "2026-10-15")).toBe(true);
    expect(wantsEntries(opened)).toEqual(["2026-10-15"]);
    const there = withDayEntries(opened, "2026-10-15", [entry("c", "2026-10-15", 1)], false);
    expect(wantsEntries(there)).toEqual([]);
    const closed = toggled(there, "2026-10-15");
    expect(isOpen(closed, "2026-10-15")).toBe(false);
    expect(closed.days[1].entries).toHaveLength(1);
  });

  it("lets Today be closed by hand, and opened again", () => {
    expect(isOpen(toggled(s0, "2026-10-16"), "2026-10-16")).toBe(false);
    expect(isOpen(toggled(toggled(s0, "2026-10-16"), "2026-10-16"), "2026-10-16")).toBe(true);
  });

  it("wants nothing from an empty day", () => {
    expect(wantsEntries(toggled(withPage(initial("2026-10-16"), [day("2026-10-15", 0)], false), "2026-10-15"))).toEqual([]);
  });
});

describe("an entry written live", () => {
  const s0 = withPage(initial("2026-10-16"), [day("2026-10-16", 1, 1, { entries: [entry("a", "2026-10-16", 5)] })], false);

  it("goes first on its day and counts, notable only when it is", () => {
    const s = withLiveEntry(withLiveEntry(s0, entry("b", "2026-10-16", 9)), entry("s", "2026-10-16", 12, "memory.recalled"));
    expect(s.days[0].entries?.map((e) => e.id)).toEqual(["s", "b", "a"]);
    expect(s.days[0]).toMatchObject({ count: 3, notable: 2 });
  });

  it("shows once, whether the page or the frame came first", () => {
    const paged = withDayEntries(s0, "2026-10-16", [entry("b", "2026-10-16", 9)], false);
    const again = withLiveEntry(paged, entry("b", "2026-10-16", 9));
    expect(again).toBe(paged);
    const live = withLiveEntry(s0, entry("c", "2026-10-16", 11));
    const after = withDayEntries(live, "2026-10-16", [entry("c", "2026-10-16", 11), entry("a", "2026-10-16", 5)], false);
    expect(after.days[0].entries?.map((e) => e.id)).toEqual(["c", "a"]);
  });

  it("starts a new day when the first of it arrives", () => {
    const s = withLiveEntry(s0, entry("z", "2026-10-17", 100));
    expect(s.days.map((d) => d.day)).toEqual(["2026-10-17", "2026-10-16"]);
  });

  it("counts into a day whose entries weren't fetched without listing it, so opening it brings them complete", () => {
    const base = withPage(initial("2026-10-16"), [day("2026-10-16", 4)], false);
    const s = withLiveEntry(base, entry("n", "2026-10-16", 50));
    expect(s.days[0]).toMatchObject({ count: 5, entries: undefined });
  });
});

describe("the first page again over days held", () => {
  const dd = (from: number, to: number) => Array.from({ length: from - to + 1 }, (_, i) => day(`2026-10-${String(from - i).padStart(2, "0")}`, 1));
  const held = (days: JournalDay[], more = false, cursor = days.at(-1)?.day ?? null) => ({ ...withPage(initial("2026-10-21"), days, more), cursor });

  it("drops restored days a fresh page does not reach back to, and uses the page's own cursor", () => {
    const s = withRefresh(held(dd(7, 1)), dd(21, 15), true, true);
    expect(s.days.map((d) => d.day)).toEqual(dd(21, 15).map((d) => d.day));
    expect(s.cursor).toBe("2026-10-15");
    expect(nextCursor(s)).toBe("2026-10-15");
  });

  it("drops live days the same way when the page does not reach them", () => {
    const s = withRefresh(held(dd(7, 1), true), dd(21, 15), true);
    expect(s.days.map((d) => d.day)).toEqual(dd(21, 15).map((d) => d.day));
    expect(s.cursor).toBe("2026-10-15");
  });

  it("keeps the older days, the cursor and the end when the page reaches the newest day held", () => {
    const old = held([...dd(14, 8), ...dd(7, 1)], true);
    const s = withRefresh(old, dd(21, 14), true, true);
    expect(s.days.map((d) => d.day)).toEqual(dd(21, 1).map((d) => d.day));
    expect(s.cursor).toBe("2026-10-01");
    expect(s.more).toBe(true);
  });

  it("keeps older days when the page's oldest day is the newest held", () => {
    const s = withRefresh(held(dd(10, 5), false), dd(14, 10), true, true);
    expect(s.days.map((d) => d.day)).toEqual(dd(14, 5).map((d) => d.day));
    expect(s.cursor).toBe("2026-10-05");
    expect(s.more).toBe(false);
  });

  it("drops a restored day the server no longer has, in the page's range or newer than it", () => {
    const old = held([day("2026-10-20", 1), day("2026-10-18", 1), day("2026-10-16", 1), day("2026-10-14", 1)], true);
    const s = withRefresh(old, [day("2026-10-19", 1), day("2026-10-16", 2), day("2026-10-15", 1)], true, true);
    expect(s.days.map((d) => d.day)).toEqual(["2026-10-19", "2026-10-16", "2026-10-15", "2026-10-14"]);
    expect(s.days.find((d) => d.day === "2026-10-16")?.count).toBe(2);
  });

  it("keeps a live day newer than the page: it is an entry written since the page was read", () => {
    const s = withRefresh(withLiveEntry(held(dd(20, 14), true), entry("a", "2026-10-21", 1)), dd(20, 14), true);
    expect(s.days[0].day).toBe("2026-10-21");
  });

  it("keeps nothing older than a page that is the end of the list, for restored days", () => {
    const s = withRefresh(held(dd(10, 1), true), dd(12, 9), false, true);
    expect(s.days.map((d) => d.day)).toEqual(dd(12, 9).map((d) => d.day));
    expect(s.more).toBe(false);
  });

  it("empties restored days on an empty page, and leaves live ones", () => {
    const s = withRefresh(held(dd(7, 1), true), [], false, true);
    expect(s).toMatchObject({ days: [], cursor: null, more: false });
    expect(withRefresh(held(dd(7, 1), true), [], false).days).toHaveLength(7);
  });

  it("keeps entries already read for a day the page also has", () => {
    const old = withDayEntries(held(dd(14, 8), true), "2026-10-14", [entry("x", "2026-10-14", 5)], false);
    const s = withRefresh(old, dd(21, 14), true, true);
    expect(s.days.find((d) => d.day === "2026-10-14")?.entries?.map((e) => e.id)).toEqual(["x"]);
  });
});
