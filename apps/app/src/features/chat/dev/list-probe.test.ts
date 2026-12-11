import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

// the rig's probe reads the transcript only in the sample-data build; these hold that, and the two small checks the rig's numbers lean on
const flags = vi.hoisted(() => ({ mock: false }));
vi.mock("@/api", () => ({
  get MOCK() {
    return flags.mock;
  },
}));

import { checkRows, probeOf, startProbe, uncoveredShare } from "./list-probe.ts";

const g = globalThis as { __DEV__?: boolean; __syloProbe?: unknown };

beforeEach(() => {
  g.__DEV__ = true;
  g.__syloProbe = undefined;
});
afterEach(() => {
  g.__DEV__ = undefined;
  g.__syloProbe = undefined;
  flags.mock = false;
});

describe("the list probe", () => {
  test("is inert in a build that is not the sample-data build, even if something set it up", () => {
    flags.mock = false;
    startProbe();
    expect(g.__syloProbe).toBeDefined();
    expect(probeOf()).toBeUndefined();
  });

  test("is inert in a release build whatever the sample-data flag says", () => {
    flags.mock = true;
    startProbe();
    g.__DEV__ = false;
    expect(probeOf()).toBeUndefined();
  });

  test("is there for the sample-data build once a dev state started it", () => {
    flags.mock = true;
    expect(probeOf()).toBeUndefined();
    const probe = startProbe();
    expect(probeOf()).toBe(probe);
  });
});

describe("checkRows", () => {
  test("finds a repeated id, a repeated seq, a seq out of order and a hole", () => {
    const rows = [
      { id: "a", seq: 1 },
      { id: "b", seq: 2 },
      { id: "b", seq: 2 },
      { id: "c", seq: 5 },
      { id: "d", seq: 4 },
    ];
    const c = checkRows(rows);
    expect(c.dupIds).toEqual(["b"]);
    expect(c.dupSeqs).toEqual([2]);
    expect(c.gaps).toEqual([[2, 5]]);
    expect(c.outOfOrder).toEqual([4]);
    expect([c.firstSeq, c.lastSeq]).toEqual([1, 4]);
  });

  test("a clean run has nothing to report, and rows without a seq are left alone", () => {
    const c = checkRows([{ id: "x" }, { id: "a", seq: 7 }, { id: "b", seq: 8 }, { id: "y" }]);
    expect([c.dupIds, c.dupSeqs, c.outOfOrder, c.gaps]).toEqual([[], [], [], []]);
  });
});

describe("uncoveredShare", () => {
  test("is the share of the band no row covers", () => {
    expect(uncoveredShare(0, 100, [[0, 100]])).toBe(0);
    expect(uncoveredShare(0, 100, [])).toBe(1);
    expect(uncoveredShare(0, 100, [[0, 30]])).toBeCloseTo(0.7);
    expect(
      uncoveredShare(0, 100, [
        [0, 40],
        [30, 60],
        [80, 100],
      ]),
    ).toBeCloseTo(0.2);
    expect(uncoveredShare(10, 10, [])).toBe(0);
  });
});
