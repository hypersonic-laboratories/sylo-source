import { describe, expect, it } from "vitest";
import { DESIRED_TYPE, desiredFrame, MAX_DESIRED, readDesired, readDesiredFrame } from "./desired.ts";

describe("the desired state of a Chrome", () => {
  it("round-trips a state through its frame", () => {
    const desired = {
      views: [
        { id: "cabc", holder: "person" as const, shape: "390x560" },
        { id: "cdef", holder: "sylo" as const },
      ],
      windows: ["w1", "w2"],
    };
    expect(JSON.parse(desiredFrame(desired))).toMatchObject({ v: 1, type: DESIRED_TYPE });
    expect(readDesiredFrame(desiredFrame(desired))).toEqual(desired);
  });

  it("reads an empty state, which closes everything", () => {
    expect(readDesired({ views: [], windows: [] })).toEqual({ views: [], windows: [] });
  });

  it("carries the edge's sequence, and reads a state without one (an older edge)", () => {
    const desired = { seq: 7, views: [], windows: ["w1"] };
    expect(readDesiredFrame(desiredFrame(desired))).toEqual(desired);
    expect(readDesired({ views: [], windows: [] })).toEqual({ views: [], windows: [] });
    expect(readDesired({ seq: 0, views: [], windows: [] })).toEqual({ views: [], windows: [] });
    expect(readDesired({ seq: "9", views: [], windows: [] })).toEqual({ views: [], windows: [] });
  });

  it("a holder word it does not know is Sylo's: the view is kept and no hold is granted by it", () => {
    expect(readDesired({ views: [{ id: "cabc", holder: "nobody-yet" }], windows: [] })).toEqual({ views: [{ id: "cabc", holder: "sylo" }], windows: [] });
  });

  it("one bad name never blocks the whole state: the entry that is no entry is left out and the rest is read", () => {
    expect(
      readDesired({
        views: [
          { id: "a b", holder: "person" },
          { id: "good", holder: "sylo", shape: "0x5" },
        ],
        windows: ["w1", "w 2", 7, "w3"],
      }),
    ).toEqual({
      views: [{ id: "good", holder: "sylo" }],
      windows: ["w1", "w3"],
    });
  });

  it("is undefined for anything not shaped as a state, never partly read", () => {
    for (const bad of [
      undefined,
      null,
      [],
      "x",
      { views: [], windows: "w1" },
      { views: Array.from({ length: MAX_DESIRED + 1 }, (_, i) => ({ id: `v${i}`, holder: "sylo" })), windows: [] },
    ]) {
      expect(readDesired(bad)).toBeUndefined();
    }
  });

  it("does not read another frame's member", () => {
    expect(readDesiredFrame(JSON.stringify({ type: "box_admitted", desired: { views: [], windows: [] } }))).toBeUndefined();
    expect(readDesiredFrame("not json")).toBeUndefined();
  });

  it("keeps the word that no phone is attached to a view, and nothing else of that member", () => {
    const state = readDesired({
      views: [
        { id: "v1", holder: "person", attached: false },
        { id: "v2", holder: "sylo", attached: true },
        { id: "v3", holder: "sylo" },
      ],
      windows: [],
    });
    expect(state?.views).toEqual([
      { id: "v1", holder: "person", attached: false },
      { id: "v2", holder: "sylo" },
      { id: "v3", holder: "sylo" },
    ]);
  });
  it("carries the windows whose task is asking for the person, only those the same state lists, and reads a state without them (an older edge)", () => {
    const desired = { seq: 3, views: [], windows: ["w1", "w2"], asking: ["w2"] };
    expect(readDesiredFrame(desiredFrame(desired))).toEqual(desired);
    // Present and empty is the edge's word that none asks; absent is that it cannot say.
    expect(readDesired({ views: [], windows: ["w1"], asking: [] })).toEqual({ views: [], windows: ["w1"], asking: [] });
    expect(readDesired({ views: [], windows: ["w1"] })).toEqual({ views: [], windows: ["w1"] });
    // A name outside the state's own windows, a bad name and a repeat hold nothing.
    expect(readDesired({ views: [], windows: ["w1", "w2"], asking: ["w9", "w 2", 7, "w2", "w2"] })?.asking).toEqual(["w2"]);
    // Not an array, or more than a state may list: absent, so the extension keeps what it had.
    for (const bad of ["w1", { w1: true }, null, Array.from({ length: MAX_DESIRED + 1 }, (_, i) => `w${i}`)]) {
      expect(readDesired({ views: [], windows: ["w1"], asking: bad })).toEqual({ views: [], windows: ["w1"] });
    }
  });

  it("is read by the reader from before it as the same views and windows", () => {
    // That reader destructured `views`, `windows` and `seq` and ignored every other member.
    const older = (value: { views: unknown[]; windows: unknown[]; seq?: unknown }) => ({ views: value.views.length, windows: value.windows });
    const state = JSON.parse(desiredFrame({ seq: 4, views: [], windows: ["w1"], asking: ["w1"] })).desired;
    expect(older(state)).toEqual({ views: 0, windows: ["w1"] });
  });
});
