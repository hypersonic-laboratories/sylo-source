import { describe, expect, it } from "vitest";
import { BAR_RESERVE, FRAME_HEIGHT, PAGE, PAGE_METRICS, placeAside, WINDOW_MARGIN } from "../src/display.ts";

const screen = (left: number, top: number, width: number, height: number) => ({ workArea: { left, top, width, height } });

describe("the size a page of Sylo's is laid out at", () => {
  it("is one size, whole: 1280x800 at a scale of 1, as a desktop and as the cloud browser's page", () => {
    expect(PAGE_METRICS).toEqual({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false, screenWidth: 1280, screenHeight: 800 });
    expect("scale" in PAGE_METRICS).toBe(false);
  });
});

describe("where Sylo's window goes", () => {
  const tall = PAGE.height + FRAME_HEIGHT + BAR_RESERVE;

  it("is the corner of the screen the person is not on, with room for the page", () => {
    const bounds = placeAside([screen(0, 25, 1512, 944), screen(1512, 0, 2560, 1440)], { left: 0, top: 25, width: 1512, height: 944 });
    expect(bounds).toEqual({
      left: 1512 + 2560 - PAGE.width - WINDOW_MARGIN,
      top: 1440 - tall - WINDOW_MARGIN,
      width: PAGE.width,
      height: tall,
    });
  });

  it("is the corner of their own screen when it is the only one, as large as the display allows", () => {
    expect(placeAside([screen(0, 25, 1512, 944)], { left: 0, top: 25, width: 1512, height: 944 })).toEqual({
      left: 1512 - PAGE.width - WINDOW_MARGIN,
      top: 25 + 944 - tall - WINDOW_MARGIN,
      width: PAGE.width,
      height: tall,
    });
  });

  it("is never larger than the screen", () => {
    expect(placeAside([screen(0, 0, 800, 600)], undefined)).toEqual({ left: 0, top: 0, width: 800, height: 600 });
  });

  it("is left to Chrome when there is no screen to put it on", () => {
    expect(placeAside([], { left: 0, top: 0, width: 1000, height: 800 })).toBeUndefined();
    expect(placeAside(undefined, undefined)).toBeUndefined();
  });
});
