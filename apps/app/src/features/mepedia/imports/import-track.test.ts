// The import's own timeline: the clock it runs on, the graph and breakdown at a cursor, the caption.
import { describe, expect, it } from "vitest";

import type { PageEntry } from "../pages/source";
import { barsOf, clockWords, factsAt, fractionOf, kindsAt, MIN_SPAN, marksOf, momentAt, pagesAt, replayOf, trackOf } from "./import-track";
import type { Moment } from "./live-view";
import { BEGAN, ENDED, NOW, X25 } from "./status.fixtures";
import { statusView } from "./status-view";

const page = (id: string): PageEntry =>
  ({ id, kind: "person", name: id, ring: 3, lines: [], links: [], at: 0, second: "", preview: "" }) as unknown as PageEntry;
const PAGES = [page("old"), page("mara"), page("lisbon"), page("work")];
const MOMENTS: Moment[] = [
  { at: 1_000, kind: "person" },
  { at: 11_000, kind: "person" },
  { at: 21_000, kind: "place" },
  { at: 31_000, kind: "private" },
  { at: 41_000 },
];
const born = new Map([
  ["mara", 1_000],
  ["lisbon", 21_000],
]);
const NEUTRAL = statusView(undefined);
const track = trackOf({ moments: MOMENTS, born, status: NEUTRAL, going: false }, PAGES);

describe("the import's clock", () => {
  it("runs from its first fact to its last, so a two minute read is a two minute timeline", () => {
    expect(track.begin).toBe(1_000);
    expect(track.end).toBe(41_000);
    expect(fractionOf(track, 21_000)).toBe(0.5);
    expect(momentAt(track, 0.5)).toBe(21_000);
    expect(momentAt(track, 7)).toBe(41_000);
  });

  it("is never shorter than a burst of facts is long, and has a clock with no facts at all", () => {
    const burst = trackOf({ moments: [{ at: 5_000 }, { at: 5_001 }], born: new Map(), status: NEUTRAL, going: false }, []);
    expect(burst.end - burst.begin).toBe(MIN_SPAN);
    const none = trackOf({ moments: [], born: new Map(), status: NEUTRAL, going: false }, PAGES);
    expect(none.times).toEqual([]);
    expect(barsOf(none, 4)).toEqual([0, 0, 0, 0]);
  });

  it("is drawn as facts in each slice, and worded as elapsed time with Now at the end while it goes", () => {
    expect(barsOf(track, 4)).toEqual([1, 1, 1, 2]);
    expect(marksOf(track, true)).toEqual(["0:00", "0:10", "0:20", "0:30", "Now"]);
    expect(marksOf(track, false)).toEqual(["0:00", "0:10", "0:20", "0:30", "0:40"]);
    expect(clockWords(3_725_000)).toBe("1:02:05");
  });
});

describe("the clock is the reading's own (status.reading), never an update time (C5)", () => {
  const status = statusView(X25);
  it("runs from when the reading began to when it ended, however long ago the record is opened", () => {
    const opened = trackOf({ moments: MOMENTS, born, status, going: false }, PAGES, NOW);
    expect(opened.begin).toBe(BEGAN);
    expect(opened.end).toBe(ENDED);
    expect(marksOf(opened, false)).toEqual(["0:00", "0:09", "0:18", "0:27", "0:36"]);
    // re-told 49 minutes later: the same clock, not "49:36"
    const later = trackOf({ moments: MOMENTS, born, status, going: false }, PAGES, NOW + 49 * 60_000);
    expect(later.end - later.begin).toBe(36_000);
    expect(clockWords(later.end - later.begin)).toBe("0:36");
  });
  it("runs to now while it goes", () => {
    const going = statusView({ ...X25, phase: "reading", reading: { began: BEGAN } });
    const live = trackOf({ moments: MOMENTS, born, status: going, going: true }, PAGES, NOW);
    expect(live.begin).toBe(BEGAN);
    expect(live.end).toBe(NOW);
  });
});

describe("the graph and the breakdown at the cursor", () => {
  it("starts with the pages that were there, and grows by the pages the import made, as it made them", () => {
    // "old" and "work" were there before the import: they are in the graph from its first moment, never born by it
    expect(pagesAt(track, 500).map((p) => p.id)).toEqual(["old", "work"]);
    expect(pagesAt(track, 1_000).map((p) => p.id)).toEqual(["old", "work", "mara"]);
    expect(pagesAt(track, 20_000).map((p) => p.id)).toEqual(["old", "work", "mara"]);
    expect(pagesAt(track, 41_000).map((p) => p.id)).toEqual(["old", "work", "mara", "lisbon"]);
  });

  it("hands the graph the same array for the same set, so it is told only what changed", () => {
    expect(pagesAt(track, 22_000)).toBe(pagesAt(track, 30_000));
  });

  it("counts the facts by the cursor and what they were about, the most first, leaving out one no page holds yet", () => {
    expect(factsAt(track, 11_000)).toBe(2);
    expect(kindsAt(track, 11_000)).toEqual([{ kind: "person", n: 2 }]);
    expect(kindsAt(track, 41_000)).toEqual([
      { kind: "person", n: 2 },
      { kind: "place", n: 1 },
      { kind: "private", n: 1 },
    ]);
    expect(factsAt(track, 41_000)).toBe(5);
  });
});

describe("replayOf", () => {
  it("says it is now while it goes and the end after, with the cursor at the end", () => {
    expect(replayOf(track, track.end, true, true).caption).toBe("5 new facts · now");
    expect(replayOf(track, track.end, true, false).caption).toBe("5 new facts · end");
  });

  it("says how far in a moved cursor is, and what the graph held then", () => {
    const at = replayOf(track, 11_000, false, true);
    expect(at.caption).toBe("2 new facts · at 0:10");
    expect(at.shown.map((p) => p.id)).toEqual(["old", "work", "mara"]);
    expect(at.kinds).toEqual([{ kind: "person", n: 2 }]);
  });

  it("says the facts the server counted at the end of a settled import, and only at the end", () => {
    expect(replayOf(track, track.end, true, false, { facts: 8 }).caption).toBe("8 new facts · end");
    expect(replayOf(track, 11_000, false, false, { facts: 8 }).caption).toBe("2 new facts · at 0:10");
  });

  it("once it has ended says the numbers every screen says, with no floor from the facts the track holds", () => {
    expect(replayOf(track, track.end, true, false, { facts: 3 }).caption).toBe("3 new facts · end");
    // while it goes, the server has not counted: the track's own
    expect(replayOf(track, track.end, true, true, { facts: 3 }).caption).toBe("5 new facts · now");
  });

  it("is singular for one", () => {
    expect(replayOf(track, 1_000, false, false).caption).toBe("1 new fact · at 0:00");
  });
});
