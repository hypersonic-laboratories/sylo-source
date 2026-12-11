import { describe, expect, it } from "vitest";
import { BLUR_BELOW, BLUR_DIM, BLUR_STEPS, dimmedStops, drawnStops, fadeHeight, heldStrip } from "./edgeFadeCurve";

// In other chat apps' headers a message under the clock is still seen, out of focus; ours was covered by
// the page's colour. So an iPhone's header blurs what passes under it (EdgeBlur.ios.tsx) and draws its colour thinner.
describe("an iPhone header's blur", () => {
  it("grows toward the window's top: each blur reaches less far down than the one before and is no weaker", () => {
    for (let i = 1; i < BLUR_STEPS.length; i++) {
      expect(BLUR_STEPS[i].reach).toBeLessThan(BLUR_STEPS[i - 1].reach);
      expect(BLUR_STEPS[i].intensity).toBeGreaterThanOrEqual(BLUR_STEPS[i - 1].intensity);
    }
    expect(BLUR_STEPS[0].reach).toBe(1);
  });

  it("begins without an edge: the lowest blurs are the lightest (a first step of 4 drew a line across a bubble)", () => {
    expect(BLUR_STEPS[0].intensity).toBeLessThanOrEqual(1);
    expect(BLUR_STEPS[1].intensity).toBeLessThanOrEqual(2);
    // and no step adds more than the two before it together, so no one boundary is the blur's edge
    for (let i = 2; i < BLUR_STEPS.length; i++) {
      expect(BLUR_STEPS[i].intensity).toBeLessThanOrEqual(BLUR_STEPS[i - 1].intensity + BLUR_STEPS[i - 2].intensity);
    }
  });

  it("is a handful of small views, not a blur per point", () => {
    expect(BLUR_STEPS.length).toBeLessThanOrEqual(8);
    expect(BLUR_BELOW).toBeLessThanOrEqual(40);
  });

  it("leaves a message to be seen under the clock: the colour over the blur is a dim, never a cover, and the same curve", () => {
    expect(BLUR_DIM).toBeGreaterThanOrEqual(0.4);
    expect(BLUR_DIM).toBeLessThanOrEqual(0.7);
    const safe = 62;
    const stops = drawnStops("top", heldStrip(safe), fadeHeight(safe, safe + 80));
    const dim = dimmedStops(stops);
    expect(dim).toHaveLength(stops.length);
    expect(Math.max(...dim.map((s) => s.alpha))).toBeCloseTo(BLUR_DIM, 4);
    expect(dim.at(-1)?.alpha).toBe(0);
    for (let i = 0; i < dim.length; i++) {
      expect(dim[i].at).toBe(stops[i].at);
      if (i > 0) expect(dim[i].alpha).toBeLessThanOrEqual(dim[i - 1].alpha);
    }
  });
});
