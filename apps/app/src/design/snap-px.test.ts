/** `snapPx` (design/motion.ts): the grid an animated shadow's transform has to land on for Android to reuse one blur mask. */
import { describe, expect, it, vi } from "vitest";

vi.mock("react-native-reanimated", () => ({ ReduceMotion: { Never: "never" }, Easing: { bezier: () => () => 0 }, cubicBezier: () => ({}) }));

/** Motion reads the platform and its density once, at module load: load it as a device of that kind would. */
async function snapOn(os: string, density: number): Promise<(v: number) => number> {
  vi.resetModules();
  vi.doMock("react-native", () => ({ Platform: { OS: os }, PixelRatio: { get: () => density } }));
  return (await import("./motion")).snapPx;
}

describe("snapPx", () => {
  it("lands an Android transform on whole device pixels", async () => {
    const snapPx = await snapOn("android", 3.5);
    for (const v of [-2.4, -0.31, 0, 0.1, 0.287, 0.5, 12.34]) {
      const pixels = snapPx(v) * 3.5;
      expect(Math.abs(pixels - Math.round(pixels)), `${v} → ${snapPx(v)}`).toBeLessThan(1e-9);
    }
    // two offsets inside one device pixel become the same transform, so the mask is reused
    expect(snapPx(0.28)).toBe(snapPx(0.31));
    expect(snapPx(0.5)).toBeCloseTo(2 / 3.5, 10);
    expect(snapPx(0)).toBe(0);
  });

  it("leaves the value alone where no mask is keyed per fraction (not Android) or the screen is already 1x", async () => {
    for (const [os, density] of [
      ["ios", 3],
      ["web", 2],
      ["android", 1],
    ] as const) {
      const snapPx = await snapOn(os, density);
      expect(snapPx(0.287), `${os} @${density}`).toBe(0.287);
    }
  });
});
