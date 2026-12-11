// A task's lines as a window of the host's numbering: a page joins where the host's own cursor and first line say it goes, and nothing held is ever lost, moved or
// read twice when more arrives. The host's numbers are raw line numbers, so a page's lines are never the numbers `first` to `cursor` (./task-repeat.test.ts reads a
// whole transcript of that shape).
import { describe, expect, it } from "vitest";

import type { ReadResult } from "./source";
import { aboveOf, briefAndLines, cutTo, endOf, mergePage, SAID, type TaskWindow } from "./task-lines";

const line = (n: number) => `says: line ${n}`;
const run = (from: number, to: number): string[] => Array.from({ length: to - from + 1 }, (_, i) => line(from + i));
const read = (partial: Partial<ReadResult>): ReadResult => ({ lines: [], cursor: 0, state: "working", more: false, ...partial });
/** The newest page of a task whose lines are numbered by the host as `first` to `to`, with the host's cursor at `end` (raw lines lie between). */
const newest = (first: number, to: number, end: number, earlier = first > 1): ReadResult => read({ lines: run(first, to), cursor: end, first, earlier });
/** A window started by the newest page. */
const started = (first: number, to: number, end: number): TaskWindow => mergePage(undefined, newest(first, to, end), { last: true }) as TaskWindow;

describe("the newest page", () => {
  it("starts the window at the page's own first line, with the host's cursor and the line that reads the page above", () => {
    const win = started(41, 100, 340);
    expect(win).toEqual({ top: 41, lines: run(41, 100), hasEarlier: true, cursor: 340, cuts: [{ at: 0, before: 41 }] });
    expect(aboveOf(win)).toBe(41);
    expect(endOf(win)).toBe(100);
  });

  it("takes a host that does not say where the page begins as one that begins at the first line", () => {
    expect(mergePage(undefined, read({ lines: run(1, 5), cursor: 9 }), { last: true })).toMatchObject({ top: 1, hasEarlier: false, cursor: 9 });
  });

  it("takes the place of the window held, and an empty page leaves it as it is", () => {
    const held = started(1, 60, 100);
    expect(mergePage(held, newest(400, 459, 900), { last: true })).toMatchObject({ top: 400, cursor: 900 });
    expect(mergePage(held, read({ cursor: 900 }), { last: true })).toBe(held);
    expect(mergePage(undefined, read({ cursor: 9 }), { last: true })).toBeUndefined();
  });
});

describe("the lines after the cursor", () => {
  it("go on the end, and the cursor is the host's, not the count of lines held", () => {
    const held = started(41, 100, 340);
    const grown = mergePage(held, read({ lines: run(101, 103), cursor: 352 }), { after: 340 }) as TaskWindow;
    expect(grown.lines).toEqual(run(41, 103));
    expect(grown.cursor).toBe(352);
    expect(grown.top).toBe(41);
    expect(grown.hasEarlier).toBe(true);
    // the next read asks from where the host's cursor stands
    expect(aboveOf(grown)).toBe(41);
  });

  it("answer the same window, by identity, when nothing came and the host's cursor did not move", () => {
    const held = started(41, 100, 340);
    expect(mergePage(held, read({ cursor: 340 }), { after: 340 })).toBe(held);
  });

  it("move the cursor on when raw lines came that say nothing, and no line is added", () => {
    const held = started(41, 100, 340);
    const moved = mergePage(held, read({ cursor: 380 }), { after: 340 }) as TaskWindow;
    expect(moved.cursor).toBe(380);
    expect(moved.lines).toBe(held.lines);
  });

  it("join nothing when the window moved on while the read was out", () => {
    const held = started(41, 100, 340);
    expect(mergePage(held, read({ lines: run(101, 103), cursor: 352 }), { after: 300 })).toBe(held);
  });

  it("make a cut at the start of a page only when enough lines have come since the last cut", () => {
    let held = started(1, 10, 30);
    held = mergePage(held, read({ lines: run(11, 15), cursor: 40 }), { after: 30 }) as TaskWindow;
    expect(held.cuts).toEqual([{ at: 0, before: 1 }]);
    // 15 lines since the last cut: no cut for this page either
    held = mergePage(held, read({ lines: run(16, 40), cursor: 60 }), { after: 40 }) as TaskWindow;
    expect(held.cuts).toEqual([{ at: 0, before: 1 }]);
    // 40 lines since it: this page starts a cut, which reads what lies above it from the cursor the page was read after, plus one
    held = mergePage(held, read({ lines: run(41, 42), cursor: 70 }), { after: 60 }) as TaskWindow;
    expect(held.cuts).toEqual([
      { at: 0, before: 1 },
      { at: 40, before: 61 },
    ]);
  });
});

describe("the page above", () => {
  it("goes on the front and every line held stays, in the same order, under the same keys", () => {
    const held = started(101, 160, 400);
    const merged = mergePage(held, newest(41, 100, 400), { before: 101 }) as TaskWindow;
    expect(merged.lines).toEqual(run(41, 160));
    expect(merged.lines.slice(60)).toEqual(held.lines);
    expect(merged.hasEarlier).toBe(true);
    // a row held was at key `top + index`, and is still
    expect(merged.top + 60).toBe(held.top);
    expect(merged.cursor).toBe(400);
    expect(aboveOf(merged)).toBe(41);
  });

  it("reaches the start when the page begins at it, and says nothing lies above", () => {
    const merged = mergePage(started(31, 90, 200), newest(1, 30, 200, false), { before: 31 }) as TaskWindow;
    expect(merged.lines).toEqual(run(1, 90));
    expect(merged.hasEarlier).toBe(false);
  });

  it("is of raw lines: a page of fewer lines than the numbers it spans goes above all the same", () => {
    // the page above covers raw lines 100 to 140 of which the host described 12, and the window begins at raw line 141
    const held = started(141, 160, 400);
    const merged = mergePage(held, read({ lines: run(1, 12), cursor: 400, first: 100, earlier: true }), { before: 141 }) as TaskWindow;
    expect(merged.lines).toEqual([...run(1, 12), ...run(141, 160)]);
    expect(aboveOf(merged)).toBe(100);
    expect(merged.top).toBe(141 - 12);
  });

  it("is asked on from where the host looked when it looked further up and found nothing to say", () => {
    const held = started(141, 160, 400);
    const moved = mergePage(held, read({ cursor: 400, first: 50, earlier: true }), { before: 141 }) as TaskWindow;
    expect(moved.lines).toBe(held.lines);
    expect(moved.hasEarlier).toBe(true);
    expect(aboveOf(moved)).toBe(50);
  });

  it("says nothing lies above when nothing came, or it came no further up, and joins nothing the window did not ask for", () => {
    const held = started(41, 100, 340);
    expect(mergePage(held, read({ cursor: 340, first: 41, earlier: true }), { before: 41 })).toEqual({ ...held, hasEarlier: false });
    expect(mergePage(held, newest(1, 40, 340, false), { before: 7 })).toBe(held);
  });
});

describe("many pages above and after", () => {
  it("end as the one run, each line once, ascending", () => {
    let held = started(541, 600, 900);
    for (const first of [481, 421, 361, 301, 241, 181, 121, 61, 1])
      held = mergePage(held, newest(first, first + 59, 900, first > 1), { before: first + 60 }) as TaskWindow;
    held = mergePage(held, read({ lines: run(601, 612), cursor: 940 }), { after: 900 }) as TaskWindow;
    held = mergePage(held, read({ lines: run(613, 614), cursor: 950 }), { after: 940 }) as TaskWindow;
    expect(held.lines).toEqual(run(1, 614));
    expect(held.hasEarlier).toBe(false);
    expect(held.cursor).toBe(950);
  });
});

describe("cutting the window short", () => {
  const long = (): TaskWindow => {
    let held = started(1000, 1059, 5000);
    for (let n = 0; n < 5; n += 1) {
      held = mergePage(held, read({ lines: run(1060 + n * 60, 1119 + n * 60), cursor: 5100 + n * 100 }), { after: held.cursor }) as TaskWindow;
    }
    return held;
  };

  it("starts at the first page boundary from the index asked, and still reads the page above from that boundary's own line", () => {
    const held = long();
    expect(held.lines).toHaveLength(360);
    const cut = cutTo(held, 100);
    // the cuts are at the start of each page: 0, 60, 120, ...
    expect(cut.lines).toEqual(held.lines.slice(120));
    expect(cut.top).toBe(held.top + 120);
    expect(cut.hasEarlier).toBe(true);
    expect(cut.cursor).toBe(held.cursor);
    expect(aboveOf(cut)).toBe(5101);
    expect(cut.cuts[0]?.at).toBe(0);
  });

  it("keeps the window when nothing is to be cut, and the last page boundary when none lies at or after the index", () => {
    const held = long();
    expect(cutTo(held, 0)).toBe(held);
    expect(cutTo(held, 359).lines).toEqual(held.lines.slice(300));
  });
});

describe("the brief", () => {
  const brief = `${SAID}walk the queue`;

  it("is the window's first line once the window reaches the start, and is held apart before", () => {
    const reached = { top: 1, lines: [brief, line(2), line(3)], hasEarlier: false };
    expect(briefAndLines(reached, undefined)).toEqual({ brief, lines: [line(2), line(3)], top: 2 });
    expect(briefAndLines({ top: 41, lines: run(41, 50), hasEarlier: true }, brief)).toEqual({ brief, lines: run(41, 50), top: 41 });
    expect(briefAndLines({ top: 41, lines: run(41, 50), hasEarlier: true }, undefined).brief).toBeUndefined();
  });

  it("is the first line of a window that reached the start by lines above its key 1, and one row whichever way it came", () => {
    const reached = { top: -57, lines: [brief, line(2)], hasEarlier: false };
    expect(briefAndLines(reached, brief)).toEqual({ brief, lines: [line(2)], top: -56 });
  });

  it("is left in the lines of a task that began with something else", () => {
    const shell = { top: 1, lines: ["output: > vite", "output: ready"], hasEarlier: false };
    expect(briefAndLines(shell, undefined)).toEqual({ brief: undefined, lines: shell.lines, top: 1 });
  });
});
