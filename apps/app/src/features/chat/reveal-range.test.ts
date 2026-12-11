// A card that asks for more than it did grows into the room under the composer; the list brings its foot back above it (reveal-range.ts).
import { describe, expect, it } from "vitest";

import { grew, shiftToReveal } from "./reveal-range";

// a 800 pt window: the header's room ends at 100, the composer starts at 700, and a foot keeps 16 pt clear of it
const room = { top: 100, composerTop: 700, clear: 16 };

describe("bringing a span of a row clear of the composer", () => {
  it("leaves a span that is already clear where it is", () => {
    expect(shiftToReveal({ top: 300, bottom: 680 }, room)).toBe(0);
  });

  it("brings the foot of a card that grew under the composer up to 16 pt above it", () => {
    // the card was 380 tall and clear (300 to 680); it grew by 140 to 520, its foot at 820 behind the composer
    expect(shiftToReveal({ top: 300, bottom: 820 }, room)).toBe(136);
  });

  it("never lifts a tall card's top under the header", () => {
    // 700 tall from 150: its foot would want 166 pt, but only 50 keeps its top at the header's room
    expect(shiftToReveal({ top: 150, bottom: 850 }, room)).toBe(50);
  });

  it("does not move for a shift under a point", () => {
    expect(shiftToReveal({ top: 300, bottom: 684.4 }, room)).toBe(0);
  });
});

describe("a row that grew", () => {
  it("is one that is taller than it was laid out, by more than a fraction of a point", () => {
    expect(grew(380, 520)).toBe(true);
    expect(grew(380, 380.4)).toBe(false);
    expect(grew(520, 380)).toBe(false);
  });

  it("is not the first layout: a card arriving is followed by the list itself", () => {
    expect(grew(0, 520)).toBe(false);
  });
});
