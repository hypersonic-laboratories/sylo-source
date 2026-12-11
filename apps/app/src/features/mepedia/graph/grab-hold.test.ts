import { describe, expect, it } from "vitest";

import { ARMED_SLOP, GRAB_SLOP, HOLD_MS, HOLD_SLOP, holdDown, holdFrame, holdMove, holdTaps, holdUp, makeHold, STALL_MS } from "./grab-hold";

/** A finger goes down at (100, 100) at time t, on a node or not. */
const touch = (onNode: boolean, t = 0) => {
  const h = makeHold();
  holdDown(h, 100, 100, t, onNode);
  return h;
};
/** Frames from `from` to `to` (ms) `gap` apart; what each returned that was not nothing. */
const frames = (h: ReturnType<typeof makeHold>, from: number, to: number, gap = 16) => {
  const out: string[] = [];
  for (let t = from; t <= to; t += gap) {
    const r = holdFrame(h, t, gap);
    if (r !== null) out.push(`${r}@${t}`);
  }
  return out;
};

describe("on a page that scrolls, a node is held only after a still hold", () => {
  it("a swipe that moves before the hold is over is the page's", () => {
    const h = touch(true);
    expect(holdMove(h, 100, 100 + HOLD_SLOP + 4, 40, true)).toBe("fail");
    expect(holdTaps(h)).toBe(true);
  });
  it("however late the first move is handled, it is not a hold: the thread that handled it late was not watching the finger", () => {
    const h = touch(true);
    // the UI thread was stuck for 400 ms, longer than the hold: that one frame is the first it ran
    expect(holdFrame(h, 400, 400)).toBeNull();
    expect(holdMove(h, 100, 160, 400, true)).toBe("fail");
  });
  it("a late frame starts the hold again", () => {
    const h = touch(true);
    expect(holdFrame(h, HOLD_MS + 5, STALL_MS + 1)).toBeNull();
    expect(holdFrame(h, HOLD_MS + 21, 16)).toBeNull();
    expect(frames(h, HOLD_MS + 37, HOLD_MS + 5 + HOLD_MS + 60)).toHaveLength(1);
  });
  it("a finger within the slop for the hold time arms once, and the next move past the take slop holds the node", () => {
    const h = touch(true);
    expect(holdMove(h, 102, 101, 100, true)).toBe("wait");
    const armed = frames(h, 16, HOLD_MS + 80);
    expect(armed).toHaveLength(1);
    expect(armed[0]).toMatch(/^arm@/);
    expect(holdMove(h, 100, 100 + ARMED_SLOP + 1, HOLD_MS + 100, true)).toBe("take");
    expect(holdTaps(h)).toBe(false);
  });
  it("a hold lifted without moving takes nothing", () => {
    const h = touch(true);
    frames(h, 16, HOLD_MS + 80);
    expect(holdTaps(h)).toBe(true);
  });
  it("a finger lifted before the hold time never arms, however late a frame comes after", () => {
    const h = touch(true);
    expect(frames(h, 16, HOLD_MS - 40)).toEqual([]);
    holdUp(h);
    expect(frames(h, HOLD_MS - 24, 2000)).toEqual([]);
    expect(holdFrame(h, 5000, 16)).toBeNull();
    expect(holdTaps(h)).toBe(true);
  });
  it("a lift after the arm ends the hold too", () => {
    const h = touch(true);
    frames(h, 16, HOLD_MS + 80);
    holdUp(h);
    expect(holdMove(h, 100, 100 + HOLD_SLOP + 2, 3000, true)).toBe("fail");
  });
  it("off a node it never arms, and any move there fails", () => {
    const h = touch(false);
    expect(frames(h, 16, 2000)).toEqual([]);
    expect(holdMove(h, 100, 200, 100, true)).toBe("fail");
  });
  it("a move before the arm fails for good: no later frame arms it", () => {
    const h = touch(true);
    expect(holdMove(h, 100, 140, 100, true)).toBe("fail");
    expect(frames(h, 116, 2000)).toEqual([]);
  });
});

describe("on a screen of its own, no rest is needed", () => {
  it("the node is held as soon as the finger passes the take slop", () => {
    const h = touch(true);
    expect(holdMove(h, 100 + GRAB_SLOP - 1, 100, 30, false)).toBe("wait");
    expect(holdMove(h, 100 + GRAB_SLOP + 1, 100, 40, false)).toBe("take");
  });
  it("a tap never both holds and taps: a finger that stayed within the slop taps, one that left it held the node and does not", () => {
    const tap = touch(true);
    expect(holdMove(tap, 102, 101, 40, false)).toBe("wait");
    expect(holdTaps(tap)).toBe(true);
    const drag = touch(true);
    expect(holdMove(drag, 100 + GRAB_SLOP + 5, 100, 40, false)).toBe("take");
    expect(holdTaps(drag)).toBe(false);
    // and the next touch is a new one
    holdDown(drag, 50, 50, 500, true);
    expect(holdTaps(drag)).toBe(true);
  });
});
