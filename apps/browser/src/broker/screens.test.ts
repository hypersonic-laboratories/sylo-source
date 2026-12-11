// The shapes the box's screen takes to follow a viewer (the browser-box spec, rule 126).
import { describe, expect, it } from "vitest";
import { DEFAULT_SCREEN, SCREENS, screenFor } from "./screens.ts";

describe("the screen's shapes", () => {
  it("starts as a desktop's, 1280 by 800 CSS pixels at Chrome's scale of 1.5, and that shape is one of them", () => {
    expect(DEFAULT_SCREEN).toEqual({ width: 1920, height: 1200 });
    expect(DEFAULT_SCREEN.width / 1.5).toBe(1280);
    expect(DEFAULT_SCREEN.height / 1.5).toBe(800);
    expect(SCREENS).toContainEqual(DEFAULT_SCREEN);
  });

  it("gives a desktop window the desktop shape, and a phone's picture a phone's", () => {
    expect(screenFor(1440, 900)).toEqual(DEFAULT_SCREEN);
    expect(screenFor(1366, 768)).toEqual({ width: 1920, height: 1080 });
    expect(screenFor(390, 760)).not.toEqual(DEFAULT_SCREEN);
  });

  it("gives a phone's picture a phone's shape, 768 pixels wide", () => {
    expect(screenFor(358, 640)).toEqual({ width: 768, height: 1368 });
    expect(screenFor(390, 760)).toEqual({ width: 768, height: 1536 });
    expect(screenFor(360, 800)).toEqual({ width: 768, height: 1664 });
  });

  it("gives a wide picture a wide shape", () => {
    expect(screenFor(1280, 720)).toEqual({ width: 1920, height: 1080 });
    expect(screenFor(1000, 800)).toEqual({ width: 1280, height: 1024 });
    expect(screenFor(700, 700)).toEqual({ width: 1024, height: 1024 });
  });

  it("takes no size that is not a viewer's picture", () => {
    for (const bad of [
      [0, 600],
      [50, 600],
      [600, 9000],
      [Number.NaN, 600],
      ["390", 600],
      [390, undefined],
      [-5, 600],
    ] as const) {
      expect(screenFor(bad[0], bad[1])).toBeUndefined();
    }
  });

  it("keeps every shape inside what the box can encode", () => {
    for (const { width, height } of SCREENS) {
      expect(width * height).toBeLessThanOrEqual(DEFAULT_SCREEN.width * DEFAULT_SCREEN.height);
      expect(width % 8).toBe(0);
      expect(height % 8).toBe(0);
    }
  });
});
