import { describe, expect, it } from "vitest";

import { fillLeftMs, HOLD_FORGET_MS, HOLD_TICKS, type HoldEvent, type HoldPhase, holdNext, isTap, rewindMs, ticksPassed } from "./hold";

/** Runs events from rest and returns the phases and effects on the way. */
function run(events: HoldEvent[], disabled = false) {
  let phase: HoldPhase = "rest";
  const effects: string[] = [];
  for (const event of events) {
    const next = holdNext(phase, event, disabled);
    phase = next.phase;
    effects.push(next.effect);
  }
  return { phase, effects };
}

describe("the hold's phases", () => {
  it("forgets only once the fill is full", () => {
    expect(run(["press"])).toEqual({ phase: "holding", effects: ["fill"] });
    expect(run(["press", "filled"])).toEqual({ phase: "done", effects: ["fill", "commit"] });
  });

  it("cancels on an early let-go with a rewind, and forgets nothing", () => {
    const early = run(["press", "release"]);
    expect(early).toEqual({ phase: "rest", effects: ["fill", "rewind"] });
    expect(early.effects).not.toContain("commit");
    // a fill that ends after the finger left (the timing's callback racing the let-go) commits nothing
    expect(run(["press", "release", "filled"]).effects).not.toContain("commit");
  });

  it("holds again after a cancel, from where the rewind caught it", () => {
    expect(run(["press", "release", "press", "filled"])).toEqual({ phase: "done", effects: ["fill", "rewind", "fill", "commit"] });
  });

  it("commits once: a second fill or press after the act does nothing", () => {
    expect(run(["press", "filled", "filled", "press", "release"]).effects.filter((e) => e === "commit")).toHaveLength(1);
  });

  it("is held again when the act counted for nothing", () => {
    expect(run(["press", "filled", "ignored"])).toEqual({ phase: "rest", effects: ["fill", "commit", "rewind"] });
    expect(run(["press", "filled", "ignored", "press", "filled"]).phase).toBe("done");
  });

  it("takes no press while unavailable, and lets go of one it had", () => {
    expect(run(["press", "filled"], true)).toEqual({ phase: "rest", effects: ["none", "none"] });
    expect(holdNext("holding", "press", true)).toEqual({ phase: "rest", effect: "rewind" });
  });

  it("gives a screen reader the same act, asked first, never in one step", () => {
    expect(run(["activate"])).toEqual({ phase: "asking", effects: ["ask"] });
    expect(run(["activate", "confirm"])).toEqual({ phase: "done", effects: ["ask", "commit"] });
    expect(run(["activate", "keep"])).toEqual({ phase: "rest", effects: ["ask", "none"] });
    // the question isn't a hold: a press or a fill while it is open forgets nothing
    expect(run(["activate", "press", "filled"]).effects).not.toContain("commit");
    expect(run(["activate"], true).phase).toBe("rest");
    // the control went unavailable while asking: the yes does nothing
    expect(holdNext("asking", "confirm", true)).toEqual({ phase: "rest", effect: "none" });
  });
});

describe("the fill's numbers", () => {
  it("takes 1.2 s from empty, and the rest of it from part-way", () => {
    expect(HOLD_FORGET_MS).toBe(1200);
    expect(fillLeftMs(0)).toBe(1200);
    expect(fillLeftMs(0.5)).toBe(600);
    expect(fillLeftMs(1)).toBe(0);
    expect(fillLeftMs(-1)).toBe(1200);
  });

  it("rewinds softly: quicker for a little fill, never instant, never slower than half a second", () => {
    expect(rewindMs(0)).toBe(160);
    expect(rewindMs(1)).toBe(500);
    expect(rewindMs(0.25)).toBeLessThan(rewindMs(0.75));
  });

  it("ticks at each quarter on the way up, never on the way back, and leaves the full mark to the act", () => {
    expect(ticksPassed(0, 0.24, HOLD_TICKS)).toBe(0);
    expect(ticksPassed(0.24, 0.26, HOLD_TICKS)).toBe(1);
    expect(ticksPassed(0, 0.8, HOLD_TICKS)).toBe(3);
    expect(ticksPassed(0.8, 1, HOLD_TICKS)).toBe(0);
    expect(ticksPassed(0.9, 0.1, HOLD_TICKS)).toBe(0);
  });
});

describe("a tap is told to keep holding", () => {
  it("counts a let-go before the first quarter's tick as a tap, and one after it as a hold let go", () => {
    expect(isTap(0)).toBe(true);
    expect(isTap(0.2)).toBe(true);
    expect(isTap(1 / HOLD_TICKS)).toBe(false);
    expect(isTap(0.6)).toBe(false);
    // a press caught before it began, or a value past either end, is still read on the 0..1 fill
    expect(isTap(-0.1)).toBe(true);
    expect(isTap(1.2)).toBe(false);
  });
});
