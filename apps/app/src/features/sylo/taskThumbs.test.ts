import { afterEach, describe, expect, it } from "vitest";

import { isStale, MAX_THUMBS, STALE_MS, STILL_EVERY_MS, STILL_IMAGE_PROPS, staleAfter, useTaskThumbs } from "./taskThumbs.ts";

const meta = (at: number) => ({ at, w: 90, h: 180 });

afterEach(() => useTaskThumbs.getState().reset());

describe("the stills held in memory", () => {
  it("keeps the newest still of a task and ignores an older or equal one", () => {
    const { set } = useTaskThumbs.getState();
    set("r1", "data:new", meta(200));
    set("r1", "data:old", meta(100));
    set("r1", "data:same", meta(200));
    expect(useTaskThumbs.getState().thumbs.r1).toBe("data:new");
    set("r1", "data:newer", meta(300));
    expect(useTaskThumbs.getState()).toMatchObject({ thumbs: { r1: "data:newer" }, meta: { r1: meta(300) } });
  });

  it("holds at most MAX_THUMBS tasks, the one with the oldest still going first", () => {
    const { set } = useTaskThumbs.getState();
    for (let i = 1; i <= MAX_THUMBS; i += 1) set(`r${i}`, `data:${i}`, meta(1000 + i));
    set("fresh", "data:fresh", meta(5000));
    const held = Object.keys(useTaskThumbs.getState().thumbs);
    expect(held).toHaveLength(MAX_THUMBS);
    expect(held).not.toContain("r1");
    expect(held).toContain("fresh");
    expect(Object.keys(useTaskThumbs.getState().meta).sort()).toEqual([...held].sort());
  });

  it("never drops the still just set, even when it is the oldest", () => {
    const { set } = useTaskThumbs.getState();
    for (let i = 1; i <= MAX_THUMBS; i += 1) set(`r${i}`, `data:${i}`, meta(1000 + i));
    set("late", "data:late", meta(1));
    expect(Object.keys(useTaskThumbs.getState().thumbs)).toContain("late");
    expect(Object.keys(useTaskThumbs.getState().thumbs)).toHaveLength(MAX_THUMBS);
  });

  it("drops a task's still and its time together, and all of them with the chat", () => {
    const { set, drop, reset } = useTaskThumbs.getState();
    set("r1", "data:1", meta(1));
    set("r2", "data:2", meta(2));
    drop("r1");
    expect(useTaskThumbs.getState()).toMatchObject({ thumbs: { r2: "data:2" }, meta: { r2: meta(2) } });
    expect(Object.keys(useTaskThumbs.getState().meta)).toEqual(["r2"]);
    reset();
    expect(useTaskThumbs.getState()).toMatchObject({ thumbs: {}, meta: {} });
  });
});

describe("how long a working task's still may be before it is stale", () => {
  it("is 20 s for a few tasks, and grows with the tasks taking turns (the box pictures one at a time, each at most every 4 s)", () => {
    expect([0, 1, 2, 3].map(staleAfter)).toEqual([STALE_MS, STALE_MS, STALE_MS, STALE_MS]);
    expect(staleAfter(5)).toBe(28_000);
    expect(staleAfter(10)).toBe(48_000);
    // a task's turn comes about every STILL_EVERY_MS * working: its still is never stale in steady state
    for (const n of [1, 4, 8, 12, 20]) expect(staleAfter(n)).toBeGreaterThan(STILL_EVERY_MS * n);
  });

  it("is judged against the limit it is given", () => {
    const at = 1_000;
    expect(isStale(at, true, at + 30_000, staleAfter(5))).toBe(true);
    expect(isStale(at, true, at + 28_000, staleAfter(5))).toBe(false);
    expect(isStale(at, true, at + 21_000)).toBe(true);
  });
});

describe("a still gone stale", () => {
  it("is a running task's still older than the limit, and nothing else", () => {
    const at = 1_000_000;
    expect(isStale(at, true, at + STALE_MS)).toBe(false);
    expect(isStale(at, true, at + STALE_MS + 1)).toBe(true);
    // a task that ended keeps its last frame as it is
    expect(isStale(at, false, at + 10 * STALE_MS)).toBe(false);
    // a still with no time (a dev state) is never stale
    expect(isStale(undefined, true, at + 10 * STALE_MS)).toBe(false);
  });
});

describe("a still is never put in the image cache", () => {
  it("is drawn with no cache, which StillImage spreads onto the one image every screen draws it with", () => {
    // expo-image caches a data address on disk unless told not to: a still would then outlive the screen and the chat (rules 867 and 871)
    expect(STILL_IMAGE_PROPS.cachePolicy).toBe("none");
    expect(STILL_IMAGE_PROPS).toMatchObject({ contentFit: "cover", contentPosition: "top", transition: 0 });
  });
});
