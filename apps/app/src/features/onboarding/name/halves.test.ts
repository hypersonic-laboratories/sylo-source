import { describe, expect, it } from "vitest";

import { KEYBOARD_DOWN, keepsLift, LIFT_HOLD_MS, restAt, risenAt } from "./halves.ts";

describe("the words of a half of Make it yours, on the one stage", () => {
  it("the first half shown reads the stage's reveal as it is: 0 to 1 as it arrives from the egg, 1 when the step opens at rest", () => {
    expect(restAt(0)).toBe(1);
    expect(risenAt(0, 0)).toBe(0);
    expect(risenAt(0.4, 0)).toBeCloseTo(0.4, 6);
    expect(risenAt(1, 0)).toBe(1);
  });

  it("a half that comes in for the other mounts at the start of its rise, with nothing to set first", () => {
    // the commit that puts the second half on screen: the reveal rests where the first half left it
    for (let turn = 1; turn <= 4; turn++) {
      const atCommit = restAt(turn - 1);
      expect(risenAt(atCommit, turn), `turn ${turn}`).toBe(0);
      // and it ends whole
      expect(risenAt(restAt(turn), turn), `turn ${turn}`).toBe(1);
    }
  });

  it("rises once, and stays whole while later halves come and go", () => {
    let last = -1;
    for (let reveal = 1; reveal <= 2; reveal += 0.05) {
      const r = risenAt(reveal, 1);
      expect(r).toBeGreaterThanOrEqual(last);
      last = r;
    }
    // the first half's wash and colour: whole from then on, whatever the reveal goes on to
    expect(risenAt(2, 0)).toBe(1);
    expect(risenAt(3.7, 0)).toBe(1);
  });

  it("a half changed again before the last had finished coming in still starts from nothing", () => {
    // the second half was half way in (reveal 1.5) when Back was pressed: the third starts at 0, and comes in as the reveal passes 2
    expect(risenAt(1.5, 2)).toBe(0);
    expect(risenAt(2.5, 2)).toBeCloseTo(0.5, 6);
  });
});

describe("the page's lift as a half comes in with the keyboard up", () => {
  it("keeps the edges it had while the keyboard is up or on its way down, so a taller entry never lifts the page again", () => {
    expect(keepsLift(true, 336)).toBe(true);
    expect(keepsLift(true, 120)).toBe(true);
    expect(keepsLift(true, KEYBOARD_DOWN + 0.1)).toBe(true);
  });

  it("takes the new edges once the keyboard is down, where they move nothing", () => {
    expect(keepsLift(true, KEYBOARD_DOWN)).toBe(false);
    expect(keepsLift(true, 0)).toBe(false);
  });

  it("reads the entry as measured at every other time: typing on a half lifts the page for that half's own entry", () => {
    expect(keepsLift(false, 336)).toBe(false);
    expect(keepsLift(false, 0)).toBe(false);
  });

  it("is let go after a moment in any case, longer than the keyboard takes to leave", () => {
    // the keyboard's exit and the page's settle behind it are over well inside this
    expect(LIFT_HOLD_MS).toBeGreaterThanOrEqual(500);
    expect(LIFT_HOLD_MS).toBeLessThanOrEqual(1000);
  });
});
