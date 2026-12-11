/**
 * A task page seen before opens with every row's height known (./task-sizes.ts), so the list lays the rows out once, at their heights, and is at its end and shown in its
 * first layout: nothing is measured behind a blank page. These are the rules of what is kept, and (below) that the page and the sign-out use them.
 */
import { beforeEach, describe, expect, it } from "vitest";

import { rowKey } from "@/features/chat/held-rows";

import { forgetTaskSizes, KEEP_TASK_SIZES, keptSizesOf, knownTaskRow, MEMORY_SHELVES, noteTaskRow, sameSizes, seedTaskRows, shelfOf } from "./task-sizes";
import { forgetTasks } from "./useTaskLines";

beforeEach(() => forgetTaskSizes());

describe("the heights a task's rows were drawn at", () => {
  it("are known again by the key the row has in the list, and not for a row never drawn", () => {
    const shelf = shelfOf("s1:t1", 390, 1);
    noteTaskRow(shelf, rowKey({ id: "e0-0" }, 0), 96.5);
    noteTaskRow(shelf, rowKey({ id: "598-1" }, 1), 50);
    // the first row's key is its own, so a row drawn first is not the same row drawn under another
    expect(knownTaskRow(shelf, rowKey({ id: "e0-0" }, 0))).toBe(96.5);
    expect(knownTaskRow(shelf, rowKey({ id: "e0-0" }, 1))).toBeUndefined();
    expect(knownTaskRow(shelf, rowKey({ id: "598-1" }, 1))).toBe(50);
    expect(knownTaskRow(shelf, rowKey({ id: "602-0" }, 2))).toBeUndefined();
  });

  it("belong to one task and one window width: the brief of one task is not the brief of another, and a wider window wraps the words again", () => {
    const brief = rowKey({ id: "e0-0" }, 0);
    noteTaskRow(shelfOf("s1:t1", 390, 1), brief, 120);
    noteTaskRow(shelfOf("s1:t2", 390, 1), brief, 80);
    expect(knownTaskRow(shelfOf("s1:t1", 390, 1), brief)).toBe(120);
    expect(knownTaskRow(shelfOf("s1:t2", 390, 1), brief)).toBe(80);
    expect(knownTaskRow(shelfOf("s1:t1", 768, 1), brief)).toBeUndefined();
    // a window a fraction of a point wider is the same width
    expect(knownTaskRow(shelfOf("s1:t1", 390.2, 1), brief)).toBe(120);
  });

  it("belong to one text size: a larger text makes other lines, so a shelf of another size is another set", () => {
    const brief = rowKey({ id: "e0-0" }, 0);
    noteTaskRow(shelfOf("s1:t1", 390, 1), brief, 120);
    expect(knownTaskRow(shelfOf("s1:t1", 390, 1.3), brief)).toBeUndefined();
    expect(knownTaskRow(shelfOf("s1:t1", 390, 1.001), brief)).toBe(120);
    // what the device kept at one text size is not found by a page at another
    forgetTaskSizes();
    seedTaskRows("s1:t1", { w: 390, f: 1.3, h: { [brief]: 150 } });
    expect(knownTaskRow(shelfOf("s1:t1", 390, 1), brief)).toBeUndefined();
    expect(knownTaskRow(shelfOf("s1:t1", 390, 1.3), brief)).toBe(150);
  });

  it("are the list's own rounding of what it measured (an eighth of a point, down), so a row drawn at its hint is a row the list finds unchanged", () => {
    const shelf = shelfOf("s1:t1", 390, 1);
    noteTaskRow(shelf, "k", 50.99);
    expect(knownTaskRow(shelf, "k")).toBe(50.875);
  });

  it("take the newest height of a row, and never a height of nothing", () => {
    const shelf = shelfOf("s1:t1", 390, 1);
    const key = rowKey({ id: "598-1" }, 3);
    noteTaskRow(shelf, key, 50);
    noteTaskRow(shelf, key, 101);
    noteTaskRow(shelf, key, 0);
    noteTaskRow(shelf, key, Number.NaN);
    expect(knownTaskRow(shelf, key)).toBe(101);
  });

  it("are kept for the newest few tasks only, a task opened again being the newest", () => {
    const key = rowKey({ id: "598-1" }, 3);
    for (let i = 0; i < MEMORY_SHELVES; i += 1) noteTaskRow(shelfOf(`s:${i}`, 390, 1), key, 50 + i);
    // the first is opened again, then one more task is: the second is the oldest
    noteTaskRow(shelfOf("s:0", 390, 1), key, 60);
    noteTaskRow(shelfOf("s:new", 390, 1), key, 70);
    expect(knownTaskRow(shelfOf("s:0", 390, 1), key)).toBe(60);
    expect(knownTaskRow(shelfOf("s:1", 390, 1), key)).toBeUndefined();
    expect(knownTaskRow(shelfOf("s:new", 390, 1), key)).toBe(70);
  });

  it("go to the device for the rows named, newest first and at most as many as a slot keeps, and come back to a shelf", () => {
    const shelf = shelfOf("s1:t1", 390, 1);
    expect(keptSizesOf(shelf, 390, 1, ["a"])).toBeUndefined();
    const keys = Array.from({ length: KEEP_TASK_SIZES + 5 }, (_, i) => `${i}-0`);
    for (const key of keys) noteTaskRow(shelf, key, 40);
    noteTaskRow(shelf, "never-named", 77);
    const kept = keptSizesOf(shelf, 390.4, 1.004, keys);
    expect(kept?.w).toBe(390);
    expect(kept?.f).toBe(1);
    expect(Object.keys(kept?.h ?? {})).toHaveLength(KEEP_TASK_SIZES);
    // the oldest rows are the ones left out, and a row not named is not kept
    expect(kept?.h["0-0"]).toBeUndefined();
    expect(kept?.h[`${KEEP_TASK_SIZES + 4}-0`]).toBe(40);
    expect(kept?.h["never-named"]).toBeUndefined();
    forgetTaskSizes();
    seedTaskRows("s1:t1", { w: 390, f: 1, h: { "598-1": 50 } });
    expect(knownTaskRow(shelf, "598-1")).toBe(50);
  });

  it("are the same when no row changed, so nothing is written again", () => {
    expect(sameSizes({ w: 390, f: 1, h: { a: 1, b: 2 } }, { w: 390, f: 1, h: { b: 2, a: 1 } })).toBe(true);
    expect(sameSizes({ w: 390, f: 1, h: { a: 1 } }, { w: 390, f: 1, h: { a: 2 } })).toBe(false);
    expect(sameSizes({ w: 390, f: 1, h: { a: 1 } }, { w: 391, f: 1, h: { a: 1 } })).toBe(false);
    expect(sameSizes({ w: 390, f: 1, h: { a: 1 } }, { w: 390, f: 1.3, h: { a: 1 } })).toBe(false);
    expect(sameSizes({ w: 390, f: 1, h: { a: 1 } }, { w: 390, f: 1, h: { a: 1, b: 1 } })).toBe(false);
    expect(sameSizes(undefined, undefined)).toBe(true);
    expect(sameSizes(undefined, { w: 1, f: 1, h: {} })).toBe(false);
  });

  it("go with what memory holds of the tasks when it is let go (Coding sessions turned off, a sign-out)", () => {
    const shelf = shelfOf("s1:t1", 390, 1);
    noteTaskRow(shelf, "598-1", 50);
    forgetTasks();
    expect(knownTaskRow(shelf, "598-1")).toBeUndefined();
  });
});
