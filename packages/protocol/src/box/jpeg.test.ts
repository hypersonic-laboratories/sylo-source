// A picture's size from its own bytes (the browser-box spec, rule 157): the width and height a still is reported with are the picture's, never the page's.
import { describe, expect, it } from "vitest";
import { jpegSize } from "./jpeg.ts";

/** A JPEG's start, a comment segment and an SOF0 frame header of `w` by `h`. */
function jpeg(w: number, h: number, marker = 0xc0, before: number[] = []): Uint8Array {
  return Uint8Array.from([0xff, 0xd8, ...before, 0xff, marker, 0x00, 0x11, 0x08, h >> 8, h & 0xff, w >> 8, w & 0xff, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
}

describe("jpegSize", () => {
  it("reads the width and height of the first frame header, baseline or progressive", () => {
    expect(jpegSize(jpeg(128, 90))).toEqual({ w: 128, h: 90 });
    expect(jpegSize(jpeg(256, 1024, 0xc2))).toEqual({ w: 256, h: 1024 });
  });

  it("skips the segments before it", () => {
    const comment = [0xff, 0xfe, 0x00, 0x06, 0x61, 0x62, 0x63, 0x64];
    expect(jpegSize(jpeg(64, 40, 0xc0, comment))).toEqual({ w: 64, h: 40 });
  });

  it("reads none from what is not a picture, a header of no size, a table that is not a frame, or bytes that stop short", () => {
    expect(jpegSize(new Uint8Array())).toBeUndefined();
    expect(jpegSize(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0, 0, 0, 0]))).toBeUndefined();
    expect(jpegSize(jpeg(0, 90))).toBeUndefined();
    expect(jpegSize(jpeg(128, 0))).toBeUndefined();
    expect(jpegSize(jpeg(128, 90, 0xc4))).toBeUndefined();
    expect(jpegSize(jpeg(128, 90).slice(0, 8))).toBeUndefined();
  });
});

describe("a picture checked against its size", () => {
  const whole = (w: number, h: number): Uint8Array => Uint8Array.from([...jpeg(w, h), 0xff, 0xd9]);

  it("takes a JPEG of the size said, start to end marker", async () => {
    const { isJpegOfSize } = await import("./jpeg.ts");
    expect(isJpegOfSize(whole(128, 72), 128, 72)).toBe(true);
  });

  it("refuses another size, no end marker, no start marker, and bytes that are not a picture", async () => {
    const { isJpegOfSize } = await import("./jpeg.ts");
    expect(isJpegOfSize(whole(128, 72), 128, 73)).toBe(false);
    expect(isJpegOfSize(jpeg(128, 72), 128, 72)).toBe(false);
    expect(isJpegOfSize(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, ...whole(128, 72).slice(4)]), 128, 72)).toBe(false);
    expect(isJpegOfSize(new TextEncoder().encode("<svg onload=alert(1)/>"), 128, 72)).toBe(false);
    expect(isJpegOfSize(new Uint8Array(0), 1, 1)).toBe(false);
  });
});
