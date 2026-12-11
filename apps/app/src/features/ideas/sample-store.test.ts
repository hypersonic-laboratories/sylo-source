import { beforeEach, describe, expect, it } from "vitest";

import { sampleSet, useIdeaSamples } from "./sample-store";
import { WORDS } from "./words";

beforeEach(() => useIdeaSamples.getState().load("default"));
const left = () => {
  const s = useIdeaSamples.getState();
  return s.all.filter((i) => !s.gone.includes(i.id)).map((i) => i.id);
};

describe("the sample ideas' states", () => {
  const NOW = Date.parse("2026-10-16T09:00:00Z");
  it("stand a list in each state the screen draws", () => {
    expect(sampleSet("default", NOW).base).toBe("ready");
    expect(sampleSet("new", NOW)).toMatchObject({ base: "new" });
    expect(sampleSet("new", NOW).all.every((i) => i.origin === "start")).toBe(true);
    expect(sampleSet("empty", NOW).all).toEqual([]);
    expect(sampleSet("loading", NOW).base).toBe("loading");
    expect(sampleSet("offline", NOW).readAt).toBe(NOW - 3 * 3_600_000);
    expect(sampleSet("offline", NOW).all.length).toBeGreaterThan(0);
  });
});

describe("acting on a sample idea", () => {
  it("lets one go and Undo brings it back where it was", () => {
    const before = left();
    useIdeaSamples.getState().dismiss(before[1]);
    expect(left()).toEqual([before[0], ...before.slice(2)]);
    expect(useIdeaSamples.getState().undo?.words).toBe(WORDS.dismissed);
    useIdeaSamples.getState().restore();
    expect(left()).toEqual(before);
    expect(useIdeaSamples.getState().undo).toBeNull();
  });

  it("counts Let's do it as a thumbs up, and Undo takes that back with the idea", () => {
    const [first] = left();
    useIdeaSamples.getState().take(first);
    expect(useIdeaSamples.getState().liked).toContain(first);
    expect(useIdeaSamples.getState().undo?.words).toBe(WORDS.took);
    useIdeaSamples.getState().restore();
    expect(left()[0]).toBe(first);
    expect(useIdeaSamples.getState().liked).not.toContain(first);
  });

  it("keeps a thumbs up on the list, and a second one takes it off", () => {
    const [first] = left();
    useIdeaSamples.getState().like(first);
    expect(useIdeaSamples.getState().liked).toEqual([first]);
    expect(left()).toContain(first);
    useIdeaSamples.getState().like(first);
    expect(useIdeaSamples.getState().liked).toEqual([]);
  });

  it('never leaves the line of an earlier act standing under a thumbs up ("fewer like this" after "more like this")', () => {
    const [a, b, c] = left();
    useIdeaSamples.getState().dismiss(a);
    expect(useIdeaSamples.getState().undo?.words).toBe(WORDS.dismissed);
    useIdeaSamples.getState().like(b);
    expect(useIdeaSamples.getState().undo).toBeNull();
    useIdeaSamples.getState().dismiss(c);
    useIdeaSamples.getState().like(b);
    expect(useIdeaSamples.getState().undo).toBeNull();
    expect(WORDS.liked).toMatch(/more like this/u);
    expect(WORDS.dismissed).toMatch(/fewer like this/u);
  });

  it("answers a thumbs up from the hold menu with a line and Undo, and a sheet's thumb stays quiet", () => {
    const [a, b] = left();
    useIdeaSamples.getState().like(a);
    expect(useIdeaSamples.getState().undo).toBeNull();
    useIdeaSamples.getState().like(b, true);
    expect(useIdeaSamples.getState().undo?.words).toBe(WORDS.liked);
    useIdeaSamples.getState().restore();
    expect(useIdeaSamples.getState().liked).toEqual([a]);
    expect(left()).toContain(b);
  });

  it("offers Undo for the last change only", () => {
    const [a, b] = left();
    useIdeaSamples.getState().dismiss(a);
    useIdeaSamples.getState().dismiss(b);
    useIdeaSamples.getState().restore();
    expect(left()).toContain(b);
    expect(left()).not.toContain(a);
  });
});
