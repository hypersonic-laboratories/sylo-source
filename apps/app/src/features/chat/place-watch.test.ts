import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { newPlacing, nextAim, type PlaceTurn, resetPlacing, watchPlace } from "./place-watch";

const TIMING = { quietMs: 120, untilMs: 5000 } as const;

// A thread left part way up (A) and one that opens at its end (B) share one Transcript: the placing of the list is reset when the list changes, a beat armed for A
// never runs into B, and B goes through the end check it would on its own.
describe("a list is placed by its own beat", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const calls: string[] = [];
  const turnOf = (name: string, atPlace: boolean, there: boolean | "wait" = true): PlaceTurn => ({
    atPlace,
    put: (done) => {
      calls.push(`put ${name}`);
      if (there !== "wait") done(there);
    },
    finish: () => {
      calls.push(`finish ${name}`);
    },
  });
  beforeEach(() => {
    calls.length = 0;
  });

  it("puts a list at its place or end once the rows have been quiet, then shows it", () => {
    const placing = newPlacing();
    watchPlace(placing, () => turnOf("A", true), TIMING);
    expect(calls).toEqual([]);
    vi.advanceTimersByTime(119);
    expect(calls).toEqual([]);
    vi.advanceTimersByTime(2);
    expect(calls).toEqual(["put A", "finish A"]);
    expect(placing.placed).toBe(true);
  });

  it("A part way up is switched away from for B at its end: the beat armed for A never runs, B goes through its end check", () => {
    const placing = newPlacing();
    let latest = turnOf("A", true);
    watchPlace(placing, () => latest, TIMING);
    vi.advanceTimersByTime(60);
    // the thread changes: the Transcript's list-change effect resets the placing, and the new render's turn is B's
    resetPlacing(placing);
    latest = turnOf("B", false);
    vi.advanceTimersByTime(1000);
    expect(calls, "no beat of A's runs into B").toEqual([]);
    watchPlace(placing, () => latest, TIMING);
    vi.advanceTimersByTime(121);
    expect(calls).toEqual(["put B", "finish B"]);
  });

  it("a beat that was pending reads the latest render, not the one that armed it", () => {
    const placing = newPlacing();
    let latest = turnOf("A", true, false);
    watchPlace(placing, () => latest, TIMING);
    vi.advanceTimersByTime(121);
    expect(calls).toEqual(["put A"]);
    // not there yet: another beat is armed; the next render's turn is read when it runs
    latest = turnOf("A2", true, true);
    vi.advanceTimersByTime(121);
    expect(calls).toEqual(["put A", "put A2", "finish A2"]);
  });

  it("a reading under way when the list changes does not place or show the new list", () => {
    const placing = newPlacing();
    let answer: ((there: boolean) => void) | undefined;
    const slow: PlaceTurn = { atPlace: false, put: (done) => (answer = done), finish: () => calls.push("finish old") };
    watchPlace(placing, () => slow, TIMING);
    vi.advanceTimersByTime(121);
    resetPlacing(placing);
    answer?.(true);
    expect(calls).toEqual([]);
    expect(placing.placed).toBe(false);
  });

  it("gives up and shows after the time it is allowed, and a reset starts that over", () => {
    const placing = newPlacing();
    const never = turnOf("A", true, false);
    watchPlace(placing, () => never, TIMING);
    vi.advanceTimersByTime(5200);
    expect(calls.at(-1)).toBe("finish A");
    resetPlacing(placing);
    expect(placing).toMatchObject({ placed: false, since: undefined, sizedAt: 0, aimed: undefined, timer: undefined });
  });
});

// the row a chat came back to, read against where it was left (retain-place.ts `placeError`), and moved by the difference until it stands there
describe("aiming a list at its place", () => {
  const rows = [{ id: "a" }, { id: "b" }, { id: "c" }];
  // the row `b` at 100 from the top of the content, 56 tall; `scroll` is where the list stands
  const view = (scroll: number, rowTop = 100) => ({ scroll, scrollLength: 800, data: rows, positionAtIndex: (i: number) => (i === 1 ? rowTop : i * 50) });
  const at = { id: "b", offset: 40 };

  it("aims by the difference when the row stands elsewhere, and says nothing when it stands where it was left", () => {
    const placing = newPlacing();
    // the row is at 100 - 40 + 0 = 60 from the top of the screen, and belongs at 40: the list moves 20 down the thread
    expect(nextAim(placing, view(40), at, 0)).toBe(60);
    expect(nextAim(newPlacing(), view(60), at, 0)).toBeUndefined();
    expect(nextAim(newPlacing(), view(60.4), at, 0)).toBeUndefined();
  });

  it("is not aimed at a row the list no longer holds", () => {
    expect(nextAim(newPlacing(), view(0), { id: "gone", offset: 0 }, 0)).toBeUndefined();
  });

  it("stops when the last aim moved nothing and left the error where it was (the place is out of reach), so the list shows where it is", () => {
    const placing = newPlacing();
    expect(nextAim(placing, view(0), at, 0)).toBe(60);
    // the list did not move and the error is the same
    expect(nextAim(placing, view(0), at, 0)).toBeUndefined();
    // a list that did move is aimed again
    expect(nextAim(placing, view(30), at, 0)).toBe(60);
  });
});
