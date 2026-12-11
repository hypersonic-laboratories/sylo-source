import { describe, expect, it } from "vitest";

import {
  carriesGhost,
  clearHandoff,
  eggEndScale,
  flightAt,
  ghostSize,
  HANDOFF_MS,
  inOutCubic,
  leaveHandoff,
  peekHandoff,
  podStartScale,
  podWindow,
  ROUND_ZOOM,
} from "./handoff";

const SPOT = { cx: 195, cy: 260, size: 176, canvas: "#0B0B0C", frame: "#282421", round: true };

describe("the hatchling's handoff", () => {
  it("is empty until the egg leaves one", () => {
    clearHandoff();
    expect(peekHandoff()).toBeNull();
  });

  it("is read without being taken: a render that runs twice sees the same spot", () => {
    leaveHandoff(SPOT);
    expect(peekHandoff()?.cy).toBe(260);
    expect(peekHandoff()?.cy).toBe(260);
    clearHandoff();
    expect(peekHandoff()).toBeNull();
  });

  it("goes stale: a page opened long after never carries a creature that is not there", () => {
    leaveHandoff(SPOT);
    expect(peekHandoff(Date.now() + 10_000)).toBeNull();
    clearHandoff();
  });
});

describe("the way from the egg to the pod", () => {
  it("runs 0 to 1 on one curve for both sides, and never leaves the range", () => {
    expect(inOutCubic(0)).toBe(0);
    expect(inOutCubic(1)).toBe(1);
    expect(inOutCubic(0.5)).toBeCloseTo(0.5, 6);
    expect(inOutCubic(-3)).toBe(0);
    expect(inOutCubic(7)).toBe(1);
    let last = -1;
    for (let p = 0; p <= 1; p += 0.05) {
      const m = inOutCubic(p);
      expect(m).toBeGreaterThanOrEqual(last);
      last = m;
    }
  });

  it("draws the creature in the pod's window at its zoomed size", () => {
    // a 160 pod: a 6 pt ring and gap each side, so a 148 window, zoomed 1.25
    expect(ghostSize(160)).toBe(185);
  });
});

describe("the ghost over the pod", () => {
  it("is needed unless the creature stood in the pod's own plate", () => {
    expect(carriesGhost("#282421", "#EAE5E0")).toBe(true);
    expect(carriesGhost("#FFFFFF", "#EAE5E0")).toBe(true);
    expect(carriesGhost("#EAE5E0", "#EAE5E0")).toBe(false);
  });
});

describe("the cut from the egg to the pod: the same creature on both sides of it", () => {
  const EGG = 176;
  const POD = 160;
  // what is on screen at a scale: the round window's side, and the creature in it (FilmedCreature zooms it ROUND_ZOOM in a round window)
  const podShows = (k: number) => ({ window: podWindow(POD) * k, creature: podWindow(POD) * ROUND_ZOOM * k });
  const eggShows = (k: number, round: boolean) => ({ window: EGG * k, creature: EGG * (round ? ROUND_ZOOM : 1) * k });

  it("opens a filmed creature's pod at the egg's round window, its creature zoomed alike (no shrink on the first frame)", () => {
    const k0 = podStartScale(EGG, POD, true);
    expect(podShows(k0).window).toBeCloseTo(eggShows(1, true).window, 6);
    expect(podShows(k0).creature).toBeCloseTo(eggShows(1, true).creature, 6);
  });

  it("flies the egg's filmed creature to the pod's window, where the pod ends", () => {
    const k1 = eggEndScale(EGG, POD, true);
    expect(eggShows(k1, true).window).toBeCloseTo(podShows(1).window, 6);
    expect(eggShows(k1, true).creature).toBeCloseTo(podShows(1).creature, 6);
  });

  it("keeps a drawn rig or bot (no window of its own) matched on the creature, as before", () => {
    expect(podShows(podStartScale(EGG, POD, false)).creature).toBeCloseTo(EGG, 6);
    expect(EGG * eggEndScale(EGG, POD, false)).toBeCloseTo(ghostSize(POD), 6);
  });

  it("draws a filmed ghost as the egg's round window: at the pod's window size, scaled with the pod", () => {
    // the ghost is drawn at podWindow(POD) with framing round, inside the pod's scale
    const k0 = podStartScale(EGG, POD, true);
    expect(podWindow(POD) * k0).toBeCloseTo(EGG, 6);
  });
});

describe("where the pod picks the creature up", () => {
  it("is how far the egg's creature has flown since Next, read when asked", () => {
    expect(flightAt(1000, 1000)).toBe(0);
    expect(flightAt(1000, 1000 + HANDOFF_MS / 2)).toBeCloseTo(0.5, 6);
    expect(flightAt(1000, 1000 + HANDOFF_MS * 3)).toBe(1);
    expect(flightAt(1000, 900)).toBe(0);
  });
});
