import { describe, expect, it } from "vitest";

import { arrived, begun, drawn, type Layer, mounted, type Stack } from "./pictureLayers";

const at = (n: number): Layer<string> => ({ n, picture: `p${n}` });
const numbers = (stack: Stack<string>) => mounted(stack).map((each) => each.n);

describe("the pictures on a sealed stage", () => {
  it("decodes the first picture, then lays the next over it and takes the one beneath away once the next is drawn", () => {
    let stack = begun(at(1));
    expect(numbers(stack)).toEqual([1]);
    stack = drawn(stack, 1);
    expect(stack.shown?.n).toBe(1);
    stack = arrived(stack, at(2));
    expect(numbers(stack)).toEqual([1, 2]);
    stack = drawn(stack, 2);
    expect(numbers(stack)).toEqual([2]);
  });

  it("never mounts more than two pictures, however many arrive while one is decoding", () => {
    let stack = drawn(begun(at(1)), 1);
    stack = arrived(stack, at(2));
    for (let n = 3; n <= 60; n++) {
      stack = arrived(stack, at(n));
      expect(mounted(stack).length).toBeLessThanOrEqual(2);
    }
    // the decode that began is the one let finish, and the newest that came meanwhile waits behind it
    expect(numbers(stack)).toEqual([1, 2]);
    expect(stack.waiting?.n).toBe(60);
  });

  it("lets a decode finish when pictures arrive faster than the phone draws them: a slow phone keeps moving on, never stuck on the first", () => {
    // a picture every 80 ms, a decode that takes 300 ms: the stage must draw a newer picture every time one has been decoded
    let stack = drawn(begun(at(1)), 1);
    let arrivals = 1;
    let drawnCount = 0;
    let decodingSince = -1;
    for (let ms = 0; ms < 10_000; ms += 20) {
      if (ms % 80 === 0) {
        arrivals += 1;
        stack = arrived(stack, at(arrivals));
      }
      if (stack.loading !== null && decodingSince < 0) {
        decodingSince = ms;
      }
      if (stack.loading !== null && ms - decodingSince >= 300) {
        stack = drawn(stack, stack.loading.n);
        drawnCount += 1;
        decodingSince = -1;
      }
    }
    expect(drawnCount).toBeGreaterThan(25);
    expect(stack.shown?.n).toBeGreaterThan(arrivals - 10);
  });

  it("starts the picture that waited as soon as the one decoding is drawn", () => {
    let stack = arrived(arrived(arrived(drawn(begun(at(1)), 1), at(2)), at(3)), at(4));
    expect(stack.waiting?.n).toBe(4);
    stack = drawn(stack, 2);
    expect(stack.shown?.n).toBe(2);
    expect(stack.loading?.n).toBe(4);
    expect(stack.waiting).toBeNull();
  });

  it("changes nothing for a word about a picture that is not the one decoding, and the same stack comes back", () => {
    const stack = arrived(drawn(begun(at(1)), 1), at(2));
    expect(drawn(stack, 1)).toBe(stack);
    expect(drawn(stack, 7)).toBe(stack);
    expect(drawn(drawn(stack, 2), 2)).toEqual(drawn(stack, 2));
  });
});
