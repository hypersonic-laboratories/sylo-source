import { describe, expect, it } from "vitest";

import { MIN_SEEN } from "../design/backdrop/fit";
import { FEATHER, featherOf, photoPlace, surroundPlace } from "./photo-place";

// A good 16:9 background on a computer must look right while a desktop or web window is dragged by its corners.
const wide = { width: 2560, height: 1440, focal: { x: 0.5, y: 0.5 } };
const tall = { width: 1290, height: 2580, focal: { x: 0.5, y: 0.5 } };

/** Window sizes a person reaches by dragging a corner: every shape from a thin strip to a long banner. */
const windows: { width: number; height: number }[] = [];
for (let width = 320; width <= 3200; width += 180) for (let height = 320; height <= 2000; height += 140) windows.push({ width, height });

describe("where a person's picture sits in a window", () => {
  it("a phone's window: the picture covers it, whatever its shape, with no surround", () => {
    for (const photo of [wide, tall])
      for (const w of windows) {
        const at = photoPlace(photo, w.width, w.height);
        expect(at.surround).toBe(false);
        expect(at.x).toBeLessThanOrEqual(0);
        expect(at.y).toBeLessThanOrEqual(0);
        expect(at.x + at.width).toBeGreaterThanOrEqual(w.width - 0.001);
        expect(at.y + at.height).toBeGreaterThanOrEqual(w.height - 0.001);
        expect(at.width / at.height).toBeCloseTo(photo.width / photo.height, 6);
      }
  });

  it("a window of the picture's own shape is covered exactly", () => {
    const at = photoPlace(wide, 1280, 720, true);
    expect([at.x, at.y, at.width, at.height].map(Math.round)).toEqual([0, 0, 1280, 720]);
    expect(at.surround).toBe(false);
  });

  it("a computer's window: never stretched, never cropped past the limit, and wherever it falls short its blurred copy fills the window", () => {
    for (const photo of [wide, tall])
      for (const w of windows) {
        const at = photoPlace(photo, w.width, w.height, true);
        const label = `${photo.width}x${photo.height} in ${w.width}x${w.height}`;
        expect(at.width / at.height, label).toBeCloseTo(photo.width / photo.height, 6);
        const covers = at.x <= 0.001 && at.y <= 0.001 && at.x + at.width >= w.width - 0.001 && at.y + at.height >= w.height - 0.001;
        expect(at.surround, label).toBe(!covers);
        // what the window shows of the picture is never less than the limit
        const shown = (Math.min(w.width, at.width) * Math.min(w.height, at.height)) / (at.width * at.height);
        expect(shown, label).toBeGreaterThanOrEqual(MIN_SEEN - 0.001);
        if (at.surround) {
          const around = surroundPlace(at, w.width, w.height);
          expect(around.x, label).toBeLessThanOrEqual(0.001);
          expect(around.y, label).toBeLessThanOrEqual(0.001);
          expect(around.x + around.width, label).toBeGreaterThanOrEqual(w.width - 0.001);
          expect(around.y + around.height, label).toBeGreaterThanOrEqual(w.height - 0.001);
        }
      }
  });

  it("a wide picture in a tall narrow window stops growing: whole from top to bottom of itself, the window's remainder above and below it", () => {
    const at = photoPlace(wide, 520, 900, true);
    expect(at.surround).toBe(true);
    expect(at.height).toBeLessThan(900);
    expect(at.y).toBeGreaterThan(0);
    // centred along the side it does not cover
    expect(at.y + at.height / 2).toBeCloseTo(450, 3);
    expect(at.x).toBeLessThanOrEqual(0);
    expect(at.x + at.width).toBeGreaterThanOrEqual(520);
  });

  it("the blurred copy keeps the picture's own span along a side the picture covers, so a horizon runs on in line beside it", () => {
    // a tall picture in a wide window: it covers top to bottom, and falls short left and right
    const at = photoPlace(tall, 1400, 800, true);
    expect(at.surround).toBe(true);
    expect(at.x).toBeGreaterThan(0);
    const around = surroundPlace(at, 1400, 800);
    expect([around.y, around.height]).toEqual([at.y, at.height]);
    expect([around.x, around.width]).toEqual([0, 1400]);
    // and a wide picture in a tall window: the same across, the window's span down
    const up = photoPlace(wide, 520, 900, true);
    const beside = surroundPlace(up, 520, 900);
    expect([beside.x, beside.width]).toEqual([up.x, up.width]);
    expect([beside.y, beside.height]).toEqual([0, 900]);
  });

  it("only the edges that end inside the window are feathered, by a share of the picture and never more than the limit", () => {
    const up = photoPlace(wide, 520, 900, true);
    expect(featherOf(up, 520, 900)).toEqual({ x: 0, y: Math.min(FEATHER.most, up.height * FEATHER.share) });
    const side = photoPlace(tall, 1400, 800, true);
    expect(featherOf(side, 1400, 800)).toEqual({ x: Math.min(FEATHER.most, side.width * FEATHER.share), y: 0 });
    expect(featherOf(photoPlace(wide, 1280, 720, true), 1280, 720)).toEqual({ x: 0, y: 0 });
    // a very large window: the limit in points holds, and a feather never reaches the picture's middle
    for (const w of windows) {
      const at = photoPlace(tall, w.width, w.height, true);
      const f = featherOf(at, w.width, w.height);
      expect(f.x).toBeLessThanOrEqual(FEATHER.most);
      expect(f.y).toBeLessThanOrEqual(FEATHER.most);
      expect(f.x).toBeLessThan(at.width / 2);
      expect(f.y).toBeLessThan(at.height / 2);
    }
  });

  it("a window dragged a point at a time never makes the picture jump", () => {
    let was = photoPlace(wide, 400, 900, true);
    for (let width = 401; width <= 2400; width++) {
      const at = photoPlace(wide, width, 900, true);
      expect(Math.abs(at.width - was.width), `at ${width}`).toBeLessThan(4);
      expect(Math.abs(at.x - was.x), `at ${width}`).toBeLessThan(4);
      expect(Math.abs(at.y - was.y), `at ${width}`).toBeLessThan(4);
      was = at;
    }
  });
});

describe("dragging the picture in the editor", () => {
  it("moves the focal point so the picture lands where it was dragged, and stops at its edges", async () => {
    const { focalAfter, photoPlace, slackOf } = await import("./photo-place");
    for (const photo of [
      { width: 2560, height: 1440, focal: { x: 0.5, y: 0.5 } },
      { width: 1440, height: 2560, focal: { x: 0.3, y: 0.7 } },
      { width: 2000, height: 2000, focal: { x: 0.5, y: 0.5 } },
    ]) {
      for (const [w, h] of [
        [390, 844],
        [1440, 900],
        [600, 800],
      ] as const) {
        for (const shaped of [false, true]) {
          const at = photoPlace(photo, w, h, shaped, 2);
          const slack = slackOf(at, w, h);
          for (const [dx, dy] of [
            [0, 0],
            [40, -30],
            [-500, 500],
            [9999, -9999],
          ] as const) {
            const focal = focalAfter(at, photo.focal, w, h, dx, dy);
            const after = photoPlace({ ...photo, focal }, w, h, shaped, 2);
            // the picture is where the drag put it, held to its slack
            const wantX = at.x + Math.min(slack.x[1], Math.max(slack.x[0], dx));
            const wantY = at.y + Math.min(slack.y[1], Math.max(slack.y[0], dy));
            expect(Math.abs(after.x - wantX)).toBeLessThan(0.51);
            expect(Math.abs(after.y - wantY)).toBeLessThan(0.51);
            expect(focal.x).toBeGreaterThanOrEqual(0);
            expect(focal.x).toBeLessThanOrEqual(1);
            // and never a gap along a side it covers
            if (at.width > w + 0.5) {
              expect(after.x).toBeLessThanOrEqual(0.01);
              expect(after.x + after.width).toBeGreaterThanOrEqual(w - 0.01);
            }
          }
        }
      }
    }
  });
});
