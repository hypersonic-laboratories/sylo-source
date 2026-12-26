// The decisions of a chat's object that need no object: what is kept of a line an own object told, and when a bell may ring (docs/specs/chats/v1.md, rules 15
// and 31).
import { describe, expect, it } from "vitest";
import { BELL_GAP_MS, bellDue, heardLine } from "./chat-rules.ts";
import type { AccountLine } from "./own-object.ts";

const id = (byte: number): Uint8Array => new Uint8Array(32).fill(byte);
const line = (first: number, rotations: number, tip?: number): AccountLine => ({
  first: id(first),
  rotations,
  ...(tip === undefined ? {} : { tip: { n: tip, id: id(100 + tip) } }),
});

describe("the line a chat keeps of an account", () => {
  const kept = line(1, 2, 5);

  it("goes up in its count and its statement, each by itself, whether it was asked for or told", () => {
    for (const asked of [true, false]) {
      expect(heardLine(kept, line(1, 3, 6), asked)).toEqual(line(1, 3, 6));
      expect(heardLine(kept, line(1, 1, 6), asked)).toEqual(line(1, 2, 6));
      expect(heardLine(kept, line(1, 3, 4), asked)).toEqual(line(1, 3, 5));
      expect(heardLine(kept, line(1, 3), asked)).toEqual(line(1, 3, 5));
      expect(heardLine(kept, { rotations: 3 }, asked)).toEqual(line(1, 3, 5));
      // The same number under another id: the first one stays, and an entry that ends at the other is refused.
      expect(heardLine(kept, { ...line(1, 2), tip: { n: 5, id: id(9) } }, asked)).toEqual(kept);
    }
  });

  it("is another line only by an answer it asked for, with the statement or the none that came with it, and never fewer lock-outs", () => {
    expect(heardLine(kept, line(2, 0, 0), false)).toEqual(kept);
    expect(heardLine(kept, line(2, 3, 9), false)).toEqual(line(1, 3, 5));
    expect(heardLine(kept, line(2, 0, 0), true)).toEqual(line(2, 2, 0));
    expect(heardLine(kept, line(2, 0), true)).toEqual(line(2, 2));
    // The first answer had none yet: a notice alone brings no line in, and the next ask does.
    expect(heardLine({ rotations: 0 }, line(1, 1, 1), false)).toEqual({ rotations: 1 });
    expect(heardLine({ rotations: 1 }, line(1, 1, 1), true)).toEqual(line(1, 1, 1));
  });
});

describe("a bell", () => {
  it("may ring at once, or once its gap is over; a clock that went back holds it no longer", () => {
    expect(bellDue(undefined, 1000)).toBe(1000);
    expect(bellDue(1000, 1000)).toBe(1000 + BELL_GAP_MS);
    expect(bellDue(1000, 1000 + BELL_GAP_MS - 1)).toBe(1000 + BELL_GAP_MS);
    expect(bellDue(1000, 9000)).toBe(9000);
    expect(bellDue(9000, 1000)).toBe(1000);
  });
});
