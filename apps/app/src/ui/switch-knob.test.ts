import { describe, expect, test } from "vitest";

import { KNOB_STRETCH, knobEdges, knobFrame } from "./switch-knob";

describe("the switch's knob", () => {
  test("rests at the end its value puts it, 24 across", () => {
    expect(knobEdges(false, false)).toEqual({ start: 0, end: 24 });
    expect(knobEdges(true, false)).toEqual({ start: 20, end: 44 });
  });

  test("held down, it stretches toward the way it will go: the far edge leads, the near one stays", () => {
    const off = knobEdges(false, true);
    expect(off.start).toBe(0);
    expect(off.end - off.start).toBeCloseTo(24 * KNOB_STRETCH, 5);
    const on = knobEdges(true, true);
    expect(on.end).toBe(44);
    expect(on.end - on.start).toBeCloseTo(24 * KNOB_STRETCH, 5);
    expect(KNOB_STRETCH).toBeGreaterThanOrEqual(1.12);
    expect(KNOB_STRETCH).toBeLessThanOrEqual(1.15);
  });

  test("drawn from where it is and how stretched: the edges it rests and is held at, and never wider than its stretch on the way", () => {
    expect(knobFrame(0, 0)).toEqual({ start: 0, width: 24 });
    expect(knobFrame(1, 0)).toEqual({ start: 20, width: 24 });
    const heldOff = knobFrame(0, 1);
    expect({ start: heldOff.start, end: heldOff.start + heldOff.width }).toEqual(knobEdges(false, true));
    const heldOn = knobFrame(1, 1);
    expect(heldOn.start + heldOn.width).toBeCloseTo(knobEdges(true, true).end, 5);
    expect(heldOn.start).toBeCloseTo(knobEdges(true, true).start, 5);
    for (let at = 0; at <= 1; at += 0.1) {
      const f = knobFrame(at, 1 - at);
      expect(f.width).toBeLessThanOrEqual(24 * KNOB_STRETCH + 1e-9);
      expect(f.start).toBeGreaterThanOrEqual(0);
      expect(f.start + f.width).toBeLessThanOrEqual(44 + 1e-9);
    }
  });
});
