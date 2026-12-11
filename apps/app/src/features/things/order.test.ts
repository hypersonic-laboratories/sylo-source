// The To Do section's order and a drag over it (./order.ts).
import { describe, expect, test } from "vitest";

import { dropIndex, mergeOrder, moveKey, orderKeyOf, placeByOrder, shiftOf, travelTo, withHeight } from "./order";
import type { Thing } from "./types";

const todo = (id: string, _parent?: string): Thing => ({ id, title: id, state: "watching", todo: {} as Thing["todo"] });
const ids = (things: readonly Thing[]) => things.map((t) => t.id);

describe("the keys", () => {
  test("a to-do the person wrote has a key; a starter, which stands in its own order, and a run do not", () => {
    expect(orderKeyOf(todo("t-a"))).toBe("t:t-a");
    expect(orderKeyOf(todo("t-b", "t-a"))).toBe("t:t-b");
    expect(orderKeyOf({ id: "t-c", title: "x", state: "watching", todo: { starter: "brief", addedAt: 0, description: "", cta: null } })).toBeNull();
    expect(orderKeyOf({ id: "run-1", title: "x", state: "on" })).toBeNull();
  });

  test("keys the order lacks go on top and keys that name nothing leave", () => {
    expect(mergeOrder(["a", "b", "gone"], ["a", "b", "new"])).toEqual(["new", "a", "b"]);
  });

  test("things follow the order, those with no key after them", () => {
    const run: Thing = { id: "run-1", title: "run", state: "watching" };
    expect(ids(placeByOrder([todo("t-a"), run, todo("t-b")], ["t:t-b", "t:t-a"]))).toEqual(["t-b", "t-a", "run-1"]);
  });

  test("moving a key", () => {
    expect(moveKey(["a", "b", "c"], 0, 2)).toEqual(["b", "c", "a"]);
    expect(moveKey(["a", "b", "c"], 2, 0)).toEqual(["c", "a", "b"]);
    const same = ["a", "b"];
    expect(moveKey(same, 1, 1)).toBe(same);
    expect(moveKey(["a", "b"], 0, 9)).toEqual(["b", "a"]);
  });
});

describe("a drag", () => {
  // three rows of 80, 60 and 100 points
  const h = [80, 60, 100];

  test("a row lands in the place its middle is over", () => {
    // places: 0 to 80, 80 to 140, 140 to 240; the first row's middle is at 40, the last one's at 190
    expect(dropIndex(h, 0, 0)).toBe(0);
    expect(dropIndex(h, 0, 30)).toBe(0);
    expect(dropIndex(h, 0, 41)).toBe(1);
    expect(dropIndex(h, 0, 99)).toBe(1);
    expect(dropIndex(h, 0, 101)).toBe(2);
    expect(dropIndex(h, 0, 400)).toBe(2);
    expect(dropIndex(h, 2, -90)).toBe(1);
    expect(dropIndex(h, 2, -111)).toBe(0);
    expect(dropIndex(h, 2, -400)).toBe(0);
  });

  test("a row dragged to the middle of a place lands in it, up or down, whatever its height", () => {
    const rows = [44, 44, 44, 44, 44];
    for (let from = 0; from < rows.length; from++) {
      for (let to = 0; to < rows.length; to++) expect(dropIndex(rows, from, (to - from) * 44)).toBe(to);
    }
  });

  test("the rows it passes move aside by its height, the rest stay", () => {
    expect(shiftOf(h, 0, 2, 1)).toBe(-80);
    expect(shiftOf(h, 0, 2, 2)).toBe(-80);
    expect(shiftOf(h, 2, 0, 0)).toBe(100);
    expect(shiftOf(h, 2, 0, 1)).toBe(100);
    expect(shiftOf(h, 0, 1, 2)).toBe(0);
    expect(shiftOf(h, 1, 1, 0)).toBe(0);
    expect(shiftOf(h, 1, 0, 1)).toBe(0);
  });

  test("the held row travels the heights of the rows it passes", () => {
    expect(travelTo(h, 0, 2)).toBe(160);
    expect(travelTo(h, 2, 0)).toBe(-140);
    expect(travelTo(h, 1, 1)).toBe(0);
  });
});

describe("rows laid out in one tick", () => {
  test("every height is kept, in any order of arrival", () => {
    for (const arrival of [
      [0, 1, 2, 3, 4],
      [4, 3, 2, 1, 0],
      [2, 0, 4, 1, 3],
    ]) {
      let known: number[] = [];
      for (const i of arrival) known = withHeight(known, i, 44) ?? known;
      expect(known).toEqual([44, 44, 44, 44, 44]);
    }
  });
  test("a row whose height has not changed reports nothing", () => {
    expect(withHeight([44, 44], 1, 44)).toBeNull();
    expect(withHeight([44, 44], 1, 52)).toEqual([44, 52]);
  });
  test("a drag over rows laid out together lands where the finger is", () => {
    let known: number[] = [];
    for (const i of [0, 1, 2, 3, 4]) known = withHeight(known, i, 44) ?? known;
    expect(dropIndex(known, 2, 0)).toBe(2);
    expect(dropIndex(known, 0, 100)).toBe(2);
    expect(dropIndex(known, 4, -100)).toBe(2);
  });
});
