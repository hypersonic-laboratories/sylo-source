import { describe, expect, it } from "vitest";

import { followTarget, keyboardRoom } from "./keyboard-room";

describe("the room the keyboard takes from the list", () => {
  it("is the keyboard less the tab bar's room once it has settled, and nothing when it is down", () => {
    expect(keyboardRoom(300, 70)).toBe(230);
    expect(keyboardRoom(300, 70, 1)).toBe(230);
    expect(keyboardRoom(0, 70, 0)).toBe(0);
    expect(keyboardRoom(40, 70)).toBe(0);
  });

  it("gives the tab bar's room back with the keyboard's progress, so the last row stays on the composer in every frame", () => {
    // the composer's pad shrinks by `offset` over the progress, so the column's padding (the keyboard) less that is what the list lost
    const keyboard = 300;
    const offset = 70;
    for (const progress of [0, 0.1, 0.25, 0.5, 0.75, 1]) {
      const lost = keyboard * progress - offset * progress;
      expect(keyboardRoom(keyboard * progress, offset, progress)).toBeCloseTo(Math.max(0, lost), 6);
    }
    // the old reading (room as if the pad had already shrunk) leaves the row this far under the composer a quarter of the way up
    expect(keyboardRoom(75, 70, 0.25)).toBeGreaterThan(keyboardRoom(75, 70, 1));
  });

  it("grows the room with the pad where there is no tab bar (a negative offset)", () => {
    expect(keyboardRoom(300, -8, 1)).toBe(308);
    expect(keyboardRoom(150, -8, 0.5)).toBe(154);
  });

  it("carries a list's offset by the room gained since the motion began, never below the top", () => {
    expect(followTarget({ y: 100, room: 0 }, 230)).toBe(330);
    expect(followTarget({ y: 100, room: 230 }, 0)).toBe(0);
    expect(followTarget({ y: 500, room: 230 }, 0)).toBe(270);
  });
});
