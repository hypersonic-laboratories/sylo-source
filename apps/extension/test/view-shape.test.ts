// How a picture's pixels and its label are kept one size.
import { describe, expect, it } from "vitest";
import { pictureGeometry, sameSize, showsWhole } from "../src/view-shape.ts";

describe("sizes", () => {
  it("tells one viewport from another", () => {
    expect(sameSize(undefined, undefined)).toBe(true);
    expect(sameSize({ width: 512, height: 800 }, { width: 512, height: 800 })).toBe(true);
    expect(sameSize({ width: 512, height: 800 }, { width: 512, height: 816 })).toBe(false);
    expect(sameSize({ width: 512, height: 800 }, undefined)).toBe(false);
  });
});

describe("a picture's geometry", () => {
  it("is the viewport the page has, cut to exactly that and scaled to the longest side asked", () => {
    const geometry = pictureGeometry({ cssVisualViewport: { pageX: 0, pageY: 480, clientWidth: 1920, clientHeight: 1200 } }, 1024);
    expect(geometry).toMatchObject({ width: 1920, height: 1200, clip: { x: 0, y: 480, width: 1920, height: 1200 } });
    expect(geometry?.clip.scale).toBeCloseTo(1024 / 1920, 6);
    // a page smaller than the longest side is never scaled up
    expect(pictureGeometry({ cssVisualViewport: { clientWidth: 512, clientHeight: 800 } }, 1024)?.clip).toEqual({
      x: 0,
      y: 0,
      width: 512,
      height: 800,
      scale: 1,
    });
  });

  it("rounds a fractional viewport to the size it is labelled with, and never past what the protocol carries", () => {
    expect(pictureGeometry({ cssVisualViewport: { clientWidth: 411.4, clientHeight: 892.6 } }, 4096)).toMatchObject({ width: 411, height: 893 });
    expect(pictureGeometry({ cssVisualViewport: { clientWidth: 70_000, clientHeight: 800 } }, 1024)?.width).toBe(0xffff);
  });

  it("is none when the page says nothing usable", () => {
    expect(pictureGeometry(undefined, 1024)).toBeUndefined();
    expect(pictureGeometry({}, 1024)).toBeUndefined();
    expect(pictureGeometry({ cssVisualViewport: { clientWidth: 0, clientHeight: 800 } }, 1024)).toBeUndefined();
    expect(pictureGeometry({ cssVisualViewport: { clientWidth: Number.NaN, clientHeight: 800 } }, 1024)).toBeUndefined();
  });
});

describe("whether a picture shows the whole page", () => {
  it("does when its pixels are the page's shape, scaled", () => {
    expect(showsWhole({ width: 1024, height: 640 }, { width: 1920, height: 1200 })).toBe(true);
    expect(showsWhole({ width: 1024, height: 639 }, { width: 1920, height: 1200 })).toBe(true);
    expect(showsWhole({ width: 512, height: 1024 }, { width: 512, height: 1024 })).toBe(true);
  });

  it("does not when it is a window's corner of a larger viewport", () => {
    expect(showsWhole({ width: 900, height: 700 }, { width: 1512, height: 944 })).toBe(false);
    expect(showsWhole({ width: 450, height: 700 }, { width: 1000, height: 800 })).toBe(false);
  });

  it("is not doubted for a size nobody gave", () => {
    expect(showsWhole({ width: 450, height: 700 }, { width: 0, height: 0 })).toBe(true);
  });
});
