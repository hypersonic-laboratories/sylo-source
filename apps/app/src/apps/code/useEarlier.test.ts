// When the pages above a session's lines are read: ahead of the reader (about two screens before the first row), one at a time, the next as soon as one has
// entered while the reader is still near, and never by a button.
import { describe, expect, it } from "vitest";

import { READ_AHEAD_ROWS } from "@/features/chat/scroll-history";

import { aheadStep, CHAIN_AFTER_MS, fillsNothing, MAX_PAGE_ROWS, nearTop, READ_AHEAD_SCREENS, RETRY_AFTER_MS, timeToAsk, wantsEarlier } from "./useEarlier";

const rows = Array.from({ length: 80 }, (_, i) => ({ id: `row-${i}` }));
const ids = (from: number, count: number) => Array.from({ length: count }, (_, i) => `row-${from + i}`);

describe("reading the page above", () => {
  it("wants it when a row among the first few is on screen and lines lie above", () => {
    expect(wantsEarlier(rows, ["row-3", "row-4"], true, false)).toBe(true);
    expect(wantsEarlier(rows, [`row-${READ_AHEAD_ROWS - 1}`], true, false)).toBe(true);
  });

  it("reads ahead by about two screens: a screen of 10 rows in view, the first 20 rows above it are near", () => {
    // 10 rows in view starting at row 20: two screens (20 rows) lie above, and the page is asked for
    expect(nearTop(rows, ids(20, 10))).toBe(true);
    expect(wantsEarlier(rows, ids(20, 10), true, false)).toBe(true);
    // one row further down it is not yet
    expect(nearTop(rows, ids(READ_AHEAD_SCREENS * 10 + 1, 10))).toBe(false);
    // a taller screen (more rows in view) reaches further: the distance is in screens, not a fixed number of rows
    expect(nearTop(rows, ids(30, 15))).toBe(true);
    expect(nearTop(rows, ids(31, 15))).toBe(false);
    expect(nearTop(rows, ids(31, 10))).toBe(false);
  });

  it("keeps one page of rows read above the reader: a page takes about 3 s to come, and two screens are crossed in under one by a flick", () => {
    // 10 rows in view, two screens is 20 rows; a page of 30 rows reaches 10 rows further
    expect(nearTop(rows, ids(30, 10), 30)).toBe(true);
    expect(nearTop(rows, ids(31, 10), 30)).toBe(false);
    expect(nearTop(rows, ids(30, 10))).toBe(false);
    // a page is no more than MAX_PAGE_ROWS rows of look-ahead
    expect(nearTop(rows, ids(MAX_PAGE_ROWS + 1, 10), 500)).toBe(false);
    expect(wantsEarlier(rows, ids(30, 10), true, false, 30)).toBe(true);
    expect(wantsEarlier(rows, ids(30, 10), true, true, 30)).toBe(false);
  });

  it("never reads less ahead than the chat's own few rows, for a screen of a few tall rows", () => {
    expect(nearTop(rows, ids(READ_AHEAD_ROWS, 2))).toBe(true);
    expect(nearTop(rows, ids(READ_AHEAD_ROWS + 1, 2))).toBe(false);
  });

  it("does not want it while the person is further down, or while one is on its way, or when nothing lies above", () => {
    expect(wantsEarlier(rows, ids(60, 10), true, false)).toBe(false);
    expect(wantsEarlier(rows, ["row-0"], true, true)).toBe(false);
    expect(wantsEarlier(rows, ["row-0"], false, false)).toBe(false);
    expect(wantsEarlier([], [], true, false)).toBe(false);
    expect(wantsEarlier(rows, [], true, false)).toBe(false);
  });

  it("does not ask again in a tight loop after a page that did not come, nor while the rows of one that came are still settling", () => {
    const long = 1_000_000;
    expect(timeToAsk(long, 0, 0)).toBe(true);
    // a page that did not come a moment ago: not yet, then again after the pause
    expect(timeToAsk(long + 100, 0, long)).toBe(false);
    expect(timeToAsk(long + RETRY_AFTER_MS - 1, 0, long)).toBe(false);
    expect(timeToAsk(long + RETRY_AFTER_MS, 0, long)).toBe(true);
    // a page that just landed
    expect(timeToAsk(long + CHAIN_AFTER_MS - 1, long, 0)).toBe(false);
    expect(timeToAsk(long + CHAIN_AFTER_MS, long, 0)).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------------------
// Chaining: the next page without a new scroll

describe("the pages ahead of the reader", () => {
  const base = { hasEarlier: true, busy: false, reached: true, placed: false, now: 1_000_000, landedAt: 0, failedAt: 0 };

  it("waits for the list to reach where it opens: its first rows in view on the way down are no one's doing", () => {
    const early = ids(0, 10);
    expect(aheadStep({ ...base, rows, visibleIds: early, reached: false }).ask).toBe(false);
    expect(aheadStep({ ...base, rows, visibleIds: early, reached: false }).reached).toBe(false);
    // the last row in view: it has reached the end
    const atEnd = aheadStep({ ...base, rows, visibleIds: ids(70, 10), reached: false });
    expect(atEnd).toEqual({ reached: true, ask: false });
    // opened where it was left, part way up and near the top: reached at once, and the page is asked for
    expect(aheadStep({ ...base, rows, visibleIds: ids(5, 10), reached: false, placed: true })).toEqual({ reached: true, ask: true });
  });

  it("asks for the next page as soon as one has entered, with the same rows in view and no new scroll", () => {
    // 10 rows in view, 16 rows above them: near. A page of 30 rows lands above: 46 rows above them, no longer near, so no chain
    let held = rows.slice(16);
    const view = held.slice(0, 10).map((row) => row.id);
    expect(aheadStep({ ...base, rows: held, visibleIds: view }).ask).toBe(true);
    const page = Array.from({ length: 6 }, (_, i) => ({ id: `above-${i}` }));
    // a short page lands: the reader is still within two screens, so the very next step (the page has entered, the hold is over) asks again
    held = [...page, ...held];
    expect(aheadStep({ ...base, rows: held, visibleIds: view, landedAt: base.now - CHAIN_AFTER_MS }).ask).toBe(true);
    // a long page lands: the reader is far from the top and nothing is asked for until they come near again
    held = [...Array.from({ length: 60 }, (_, i) => ({ id: `far-${i}` })), ...held];
    expect(aheadStep({ ...base, rows: held, visibleIds: view, landedAt: base.now - CHAIN_AFTER_MS }).ask).toBe(false);
  });

  it("holds the next page while one is being read or measured, and while the rows of one that landed are still settling", () => {
    const view = ids(2, 10);
    expect(aheadStep({ ...base, rows, visibleIds: view, busy: true }).ask).toBe(false);
    expect(aheadStep({ ...base, rows, visibleIds: view, landedAt: base.now - 10 }).ask).toBe(false);
    expect(aheadStep({ ...base, rows, visibleIds: view, landedAt: base.now - CHAIN_AFTER_MS }).ask).toBe(true);
  });

  it("asks nothing once nothing lies above, and a refused page waits before it is asked for again", () => {
    expect(aheadStep({ ...base, rows, visibleIds: ids(0, 10), hasEarlier: false }).ask).toBe(false);
    expect(aheadStep({ ...base, rows, visibleIds: ids(0, 10), failedAt: base.now - 100 }).ask).toBe(false);
    expect(aheadStep({ ...base, rows, visibleIds: ids(0, 10), failedAt: base.now - RETRY_AFTER_MS }).ask).toBe(true);
  });
});

describe("a list that does not fill its viewport", () => {
  const base = { hasEarlier: true, busy: false, reached: false, placed: false, now: 1_000_000, landedAt: 0, failedAt: 0 };
  const few = rows.slice(0, 6);

  it("asks at once with nothing reached yet and a page that has just landed, and again while rows still all fit", () => {
    const all = few.map((row) => row.id);
    expect(fillsNothing(few, all)).toBe(true);
    expect(aheadStep({ ...base, rows: few, visibleIds: all })).toEqual({ reached: true, ask: true });
    expect(aheadStep({ ...base, rows: few, visibleIds: all, landedAt: base.now - 1 }).ask).toBe(true);
    // one in flight, nothing above, a page that did not come a moment ago: no ask
    expect(aheadStep({ ...base, rows: few, visibleIds: all, busy: true }).ask).toBe(false);
    expect(aheadStep({ ...base, rows: few, visibleIds: all, hasEarlier: false }).ask).toBe(false);
    expect(aheadStep({ ...base, rows: few, visibleIds: all, failedAt: base.now - 10 }).ask).toBe(false);
  });

  it("is not the case once a row is out of view, or with nothing held", () => {
    expect(
      fillsNothing(
        few,
        few.slice(1).map((row) => row.id),
      ),
    ).toBe(false);
    expect(fillsNothing([], [])).toBe(false);
  });
});
