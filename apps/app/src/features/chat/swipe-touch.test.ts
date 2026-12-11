/**
 * Which row has the finger, in a headless React root: only the row named (and its leaf) draws on a touch, the name stays `MARK_LINGER_MS` after the
 * finger lifts, a touch on another row moves it, and a completed swipe replies for the row that has it (../../fx/test-hook-root).
 */
import { createElement, memo, type ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { hookRoot } from "../../fx/test-hook-root";
import { MARK_LINGER_MS, REVEAL_LINGER_MS, revealFlag, type SwipeTouches, swipeTouches, useHeld } from "./swipe-touch";

let touches: SwipeTouches;
let switched = 0;
const rowDraws: Record<string, number> = {};
const leafDraws: Record<string, number> = {};
const held: Record<string, boolean> = {};

function Leaf({ id }: { id: string }) {
  leafDraws[id] = (leafDraws[id] ?? 0) + 1;
  held[id] = useHeld(touches, id);
  return null;
}
// a row is memo'd, as the app's are: it draws once; the leaf under it follows the name
const Row = memo(function Row({ id }: { id: string }) {
  rowDraws[id] = (rowDraws[id] ?? 0) + 1;
  return createElement(Leaf, { id });
});
const list = (): ReactElement => createElement("div", null, createElement(Row, { id: "a" }), createElement(Row, { id: "b" }));

let root: ReturnType<typeof hookRoot>;
beforeEach(() => {
  vi.useFakeTimers();
  switched = 0;
  touches = swipeTouches(() => void (switched += 1));
  for (const k of Object.keys(rowDraws)) delete rowDraws[k];
  for (const k of Object.keys(leafDraws)) delete leafDraws[k];
  for (const k of Object.keys(held)) delete held[k];
  root = hookRoot();
});
afterEach(() => {
  root.unmount();
  vi.useRealTimers();
});

describe("which row has the finger", () => {
  test("names the row on touch-down and drops it MARK_LINGER_MS after the finger lifts", () => {
    root.render(list());
    expect(held).toEqual({ a: false, b: false });
    touches.touch("a", () => undefined);
    root.flush();
    expect(held).toEqual({ a: true, b: false });
    touches.release();
    vi.advanceTimersByTime(MARK_LINGER_MS - 1);
    root.flush();
    expect(held.a).toBe(true);
    vi.advanceTimersByTime(1);
    root.flush();
    expect(held.a).toBe(false);
  });

  test("a touch draws the leaf of the row that has it, not the rows or the other leaf", () => {
    root.render(list());
    touches.touch("a", () => undefined);
    root.flush();
    expect(rowDraws).toEqual({ a: 1, b: 1 });
    expect(leafDraws.a).toBe(2);
    expect(leafDraws.b).toBe(1);
    // the same row touched again changes nothing
    touches.touch("a", () => undefined);
    root.flush();
    expect(leafDraws.a).toBe(2);
  });

  test("a second touch inside the linger keeps the name, and the first release's timer does not take it away", () => {
    root.render(list());
    touches.touch("a", () => undefined);
    touches.release();
    vi.advanceTimersByTime(MARK_LINGER_MS - 100);
    touches.touch("a", () => undefined);
    root.flush();
    vi.advanceTimersByTime(1000);
    root.flush();
    expect(held.a).toBe(true);
    touches.release();
    vi.advanceTimersByTime(MARK_LINGER_MS);
    root.flush();
    expect(held.a).toBe(false);
  });

  test("a touch on another row moves the name, and says so once", () => {
    root.render(list());
    touches.touch("a", () => undefined);
    expect(switched).toBe(0);
    touches.touch("b", () => undefined);
    root.flush();
    expect(switched).toBe(1);
    expect(held).toEqual({ a: false, b: true });
  });

  test("a completed swipe replies for the row that has the finger, and for no row after the name is dropped", () => {
    const a = vi.fn();
    const b = vi.fn();
    touches.touch("a", a);
    touches.touch("b", b);
    touches.reply();
    expect(a).not.toHaveBeenCalled();
    expect(b).toHaveBeenCalledTimes(1);
    touches.release();
    vi.advanceTimersByTime(MARK_LINGER_MS);
    touches.reply();
    expect(b).toHaveBeenCalledTimes(1);
  });

  test("a release with no touch does nothing and sets no timer", () => {
    touches.release();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("the times are drawn only while the swipe to the left has them out", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  test("on when it takes hold, off a moment after the finger lets go, and a new swipe in that moment keeps them", () => {
    const flag = revealFlag();
    const seen: boolean[] = [];
    flag.subscribe(() => seen.push(flag.get()));
    expect(flag.get()).toBe(false);
    flag.start();
    expect(flag.get()).toBe(true);
    flag.end();
    vi.advanceTimersByTime(REVEAL_LINGER_MS - 1);
    expect(flag.get()).toBe(true);
    flag.start();
    vi.advanceTimersByTime(REVEAL_LINGER_MS * 2);
    expect(flag.get()).toBe(true);
    flag.end();
    vi.advanceTimersByTime(REVEAL_LINGER_MS);
    expect(flag.get()).toBe(false);
    expect(seen).toEqual([true, false]);
  });

  test("a finger that never took hold draws nothing", () => {
    const flag = revealFlag();
    flag.end();
    vi.advanceTimersByTime(REVEAL_LINGER_MS * 2);
    expect(flag.get()).toBe(false);
  });
});
