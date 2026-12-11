import { describe, expect, it } from "vitest";

import { coverScale, fit, MAX_ZOOM, MIN_SEEN, seen } from "./fit";

// A good 16:9 background must look right while a desktop or web window is dragged by its corners. The rules, walked through every window.
const PICTURES = {
  "16:9": { width: 2560, height: 1440 },
  "4:3": { width: 2048, height: 1536 },
  "1:1": { width: 2000, height: 2000 },
  "9:16": { width: 1440, height: 2560 },
  "3:1": { width: 2560, height: 853 },
};
const FOCALS = [
  { x: 0.5, y: 0.5 },
  { x: 0.1, y: 0.2 },
  { x: 0.9, y: 0.85 },
  { x: 0, y: 1 },
];

describe("a picture in a window of any shape", () => {
  it("covers a window of its own shape exactly, with no surround", () => {
    const place = fit(PICTURES["16:9"], { width: 1280, height: 720 }, { x: 0.5, y: 0.5 }, 2);
    expect(place).toEqual({ scale: 0.5, x: 0, y: 0, surround: false });
  });

  it("slides around the point the person cares about, as near the window's middle as covering allows", () => {
    // a 16:9 picture in a squarer window: the sides are cropped
    const window = { width: 1200, height: 900 };
    const left = fit(PICTURES["16:9"], window, { x: 0, y: 0.5 }, 2);
    const right = fit(PICTURES["16:9"], window, { x: 1, y: 0.5 }, 2);
    const middle = fit(PICTURES["16:9"], window, { x: 0.5, y: 0.5 }, 2);
    expect(left.x).toBe(0);
    expect(right.x).toBeCloseTo(window.width - PICTURES["16:9"].width * right.scale, 6);
    expect(middle.x).toBeCloseTo((window.width - PICTURES["16:9"].width * middle.scale) / 2, 6);
    expect(left.surround || right.surround || middle.surround).toBe(false);
  });

  it("stops growing in a window nothing like it, and lets its blurred copy fill the rest", () => {
    // a 16:9 picture in a tall narrow window (a window snapped to the side of a screen)
    const window = { width: 500, height: 1200 };
    const place = fit(PICTURES["16:9"], window, { x: 0.5, y: 0.5 }, 2);
    expect(place.surround).toBe(true);
    expect(place.scale).toBeLessThan(coverScale(PICTURES["16:9"], window));
    expect(seen(PICTURES["16:9"], window, place.scale)).toBeGreaterThanOrEqual(MIN_SEEN - 1e-6);
    // whole and centred along the side it does not cover
    expect(place.y).toBeGreaterThan(0);
    expect(place.y).toBeCloseTo((window.height - PICTURES["16:9"].height * place.scale) / 2, 6);
  });

  it("at every window from 480 by 400 to 3440 by 1440, for every shape of picture: never enlarged too far, never cropped too far unless it covers, the point in view, the surround exactly when it does not cover", () => {
    for (const [name, picture] of Object.entries(PICTURES)) {
      for (const density of [1, 2]) {
        for (let width = 480; width <= 3440; width += 148) {
          for (let height = 400; height <= 1440; height += 104) {
            for (const focal of FOCALS) {
              const window = { width, height };
              const place = fit(picture, window, focal, density);
              const at = `${name} ${width}x${height} @${density}x focal ${focal.x},${focal.y}`;
              const w = picture.width * place.scale;
              const h = picture.height * place.scale;
              // a stored pixel is never spread over more than MAX_ZOOM screen pixels
              expect(place.scale * density, at).toBeLessThanOrEqual(MAX_ZOOM + 1e-9);
              // enough of the picture is in the window
              expect(seen(picture, window, place.scale), at).toBeGreaterThanOrEqual(MIN_SEEN - 1e-6);
              // the surround is drawn exactly when the picture leaves some of the window bare
              const covers = w >= width - 0.5 && h >= height - 0.5;
              expect(place.surround, at).toBe(!covers);
              // along a side it covers there is no gap at either edge; along one it does not, it is whole and centred
              if (w >= width) {
                expect(place.x, at).toBeLessThanOrEqual(1e-9);
                expect(place.x + w, at).toBeGreaterThanOrEqual(width - 1e-6);
              } else expect(place.x, at).toBeCloseTo((width - w) / 2, 6);
              if (h >= height) {
                expect(place.y, at).toBeLessThanOrEqual(1e-9);
                expect(place.y + h, at).toBeGreaterThanOrEqual(height - 1e-6);
              } else expect(place.y, at).toBeCloseTo((height - h) / 2, 6);
              // the point the person cares about is inside the window
              const fx = place.x + focal.x * w;
              const fy = place.y + focal.y * h;
              expect(fx, at).toBeGreaterThanOrEqual(-1e-6);
              expect(fx, at).toBeLessThanOrEqual(width + 1e-6);
              expect(fy, at).toBeGreaterThanOrEqual(-1e-6);
              expect(fy, at).toBeLessThanOrEqual(height + 1e-6);
            }
          }
        }
      }
    }
  }, 120_000);

  it("moves smoothly as a window is dragged: a point more of width never jumps the picture", () => {
    const picture = PICTURES["16:9"];
    let before = fit(picture, { width: 480, height: 900 }, { x: 0.3, y: 0.5 }, 2);
    for (let width = 481; width <= 3000; width++) {
      const now = fit(picture, { width, height: 900 }, { x: 0.3, y: 0.5 }, 2);
      expect(Math.abs(now.scale - before.scale), `scale at ${width}`).toBeLessThan(0.004);
      expect(Math.abs(now.x - before.x), `x at ${width}`).toBeLessThan(4);
      expect(Math.abs(now.y - before.y), `y at ${width}`).toBeLessThan(4);
      before = now;
    }
  }, 120_000);

  it("gives a place for nonsense rather than throwing", () => {
    expect(fit({ width: 0, height: 0 }, { width: 800, height: 600 })).toEqual({ scale: 1, x: 0, y: 0, surround: true });
    expect(fit({ width: 100, height: 100 }, { width: 0, height: 600 }).surround).toBe(true);
  });
});
