// The autonomy track's keys on the web (./keys): the arrows move the stop, as a radio group's do, and stop at the ends of the dial.
import { describe, expect, test } from "vitest";

import { stopAfterKey } from "./keys";

describe("the track's arrow keys", () => {
  test("right and down go to the next stop, left and up to the one before", () => {
    expect(stopAfterKey("ArrowRight", 0)).toBe(1);
    expect(stopAfterKey("ArrowDown", 1)).toBe(2);
    expect(stopAfterKey("ArrowLeft", 2)).toBe(1);
    expect(stopAfterKey("ArrowUp", 1)).toBe(0);
  });

  test("Home and End go to the ends", () => {
    expect(stopAfterKey("Home", 2)).toBe(0);
    expect(stopAfterKey("End", 0)).toBe(2);
  });

  test("the ends of the dial hold: the creature never jumps across it", () => {
    expect(stopAfterKey("ArrowLeft", 0)).toBeUndefined();
    expect(stopAfterKey("ArrowRight", 2)).toBeUndefined();
    expect(stopAfterKey("End", 2)).toBeUndefined();
  });

  test("any other key is not the track's", () => {
    expect(stopAfterKey("Enter", 1)).toBeUndefined();
    expect(stopAfterKey("a", 1)).toBeUndefined();
  });

  test("with no stop shown yet, an arrow starts from the first or the last", () => {
    expect(stopAfterKey("ArrowRight", -1)).toBe(0);
    expect(stopAfterKey("ArrowLeft", -1)).toBe(2);
  });
});
