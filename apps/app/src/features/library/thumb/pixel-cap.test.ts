// A picture's size is read from its header before anything decodes it, in ./pixel-cap.ts for the service and in the host's script for pictures inside a page's
// markup; the two are held to the same answers here.
import { describe, expect, it } from "vitest";

import { THUMB_PIXELS } from "./host";
import { imageSize, svgSize, svgWithinCap, THUMB_MAX_PIXELS, THUMB_MAX_SIDE, withinPixelCap } from "./pixel-cap";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const { runInNewContext } = node.getBuiltinModule("node:vm") as { runInNewContext(code: string, context?: object): unknown };

const be32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const le32 = (n: number) => be32(n).reverse();
const le16 = (n: number) => [n & 255, (n >> 8) & 255];
const le24 = (n: number) => [n & 255, (n >> 8) & 255, (n >> 16) & 255];
const ascii = (text: string) => [...text].map((c) => c.charCodeAt(0));
const pad = (bytes: number[], to = 64) => new Uint8Array([...bytes, ...new Array(Math.max(0, to - bytes.length)).fill(0)]);

/** The first bytes of each format, declaring a size: what a bomb is (a few bytes of header, gigabytes of pixels). */
const headers = {
  png: (w: number, h: number) => pad([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, ...ascii("IHDR"), ...be32(w), ...be32(h), 8, 6]),
  gif: (w: number, h: number) => pad([...ascii("GIF89a"), ...le16(w), ...le16(h)]),
  jpeg: (w: number, h: number) =>
    pad([0xff, 0xd8, 0xff, 0xe1, 0, 8, 1, 2, 3, 4, 5, 6, 0xff, 0xc2, 0, 17, 8, (h >> 8) & 255, h & 255, (w >> 8) & 255, w & 255, 3]),
  webpX: (w: number, h: number) => pad([...ascii("RIFF"), 0, 0, 0, 0, ...ascii("WEBPVP8X"), 10, 0, 0, 0, 0, 0, 0, 0, ...le24(w - 1), ...le24(h - 1)]),
  webpL: (w: number, h: number) => {
    const bits = (w - 1) | ((h - 1) << 14);
    return pad([...ascii("RIFF"), 0, 0, 0, 0, ...ascii("WEBPVP8L"), 5, 0, 0, 0, 0x2f, ...le32(bits >>> 0)]);
  },
  webpLossy: (w: number, h: number) =>
    pad([...ascii("RIFF"), 0, 0, 0, 0, ...ascii("WEBPVP8 "), 10, 0, 0, 0, 0, 0, 0, 0x9d, 0x01, 0x2a, ...le16(w), ...le16(h)]),
  bmp: (w: number, h: number) => pad([0x42, 0x4d, 0, 0, 0, 0, 0, 0, 0, 0, 54, 0, 0, 0, 40, 0, 0, 0, ...le32(w), ...le32(h)]),
  avif: (w: number, h: number) =>
    pad([0, 0, 0, 24, ...ascii("ftypavif"), 0, 0, 0, 0, ...ascii("avifmif1"), 0, 0, 0, 20, ...ascii("ispe"), 0, 0, 0, 0, ...be32(w), ...be32(h)], 96),
};
const kinds = Object.keys(headers) as (keyof typeof headers)[];

describe("a picture's size from its header", () => {
  it.each(kinds)("is read from the first bytes of a %s", (kind) => {
    expect(imageSize(headers[kind](640, 480))).toEqual({ width: 640, height: 480 });
    // WebP's lossy and lossless headers hold 14 bits a side: the bomb that fits them is 16383 square
    const [w, h] = kind === "webpL" || kind === "webpLossy" ? [16_000, 12_000] : [60_000, 50_000];
    expect(imageSize(headers[kind](w, h))).toEqual({ width: w, height: h });
  });

  it("is undefined for bytes that are no picture, or whose header is cut short", () => {
    expect(imageSize(new TextEncoder().encode("<html><script>alert(1)</script>"))).toBeUndefined();
    expect(imageSize(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]))).toBeUndefined();
    expect(imageSize(new Uint8Array(0))).toBeUndefined();
    expect(imageSize(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0]))).toBeUndefined();
  });

  it("is found past the long segments a phone photo starts with (EXIF with its own thumbnail)", () => {
    const exif = new Array(60_000).fill(7);
    const photo = new Uint8Array([
      0xff,
      0xd8,
      0xff,
      0xe1,
      (exif.length + 2) >> 8,
      (exif.length + 2) & 255,
      ...exif,
      0xff,
      0xc0,
      0,
      17,
      8,
      0x0f,
      0xa0,
      0x0b,
      0xb8,
      3,
      0,
      0,
      0,
      0,
      0,
      0,
    ]);
    expect(imageSize(photo)).toEqual({ width: 0x0bb8, height: 0x0fa0 });
  });
});

describe("what the thumbnailer decodes", () => {
  it("takes a phone photo and a screenshot, and refuses a side over the cap, a frame over the pixels, or no size", () => {
    expect(withinPixelCap({ width: 4032, height: 3024 })).toBe(true);
    expect(withinPixelCap({ width: THUMB_MAX_SIDE, height: THUMB_MAX_PIXELS / THUMB_MAX_SIDE })).toBe(true);
    expect(withinPixelCap({ width: THUMB_MAX_SIDE + 1, height: 10 })).toBe(false);
    expect(withinPixelCap({ width: 8000, height: 8000 })).toBe(false);
    expect(withinPixelCap({ width: 0, height: 10 })).toBe(false);
    expect(withinPixelCap(undefined)).toBe(false);
  });
});

describe("an SVG's declared size", () => {
  it("is in pixels whatever unit it is written in, and 0 for a side it leaves to the drawing", () => {
    expect(svgSize('<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"/>')).toEqual({ width: 200, height: 100 });
    expect(svgSize("<svg width='2in' height='1cm'/>")).toEqual({ width: 192, height: 96 / 2.54 });
    expect(svgSize('<svg width="100%" viewBox="0 0 999999 999999"/>')).toEqual({ width: 0, height: 0 });
    expect(svgSize("<p>not an svg</p>")).toEqual({ width: 0, height: 0 });
  });

  it("refuses a drawing that declares a bomb, and takes any other, a viewBox however large included", () => {
    expect(svgWithinCap('<svg width="100000" height="100000"/>')).toBe(false);
    expect(svgWithinCap('<svg width="90000000em" height="10"/>')).toBe(false);
    expect(svgWithinCap('<svg width="8000" height="8000"/>')).toBe(false);
    expect(svgWithinCap('<svg width="960" height="960" viewBox="0 0 1000000 1000000"/>')).toBe(true);
    expect(svgWithinCap("<svg><circle r='4'/></svg>")).toBe(true);
  });
});

describe("the host's reading of the same headers", () => {
  type Size = { width: number; height: number } | null;
  const host = runInNewContext(
    `${THUMB_PIXELS}; ({ imageSize: imageSize, sizeOk: sizeOk, svgOk: svgOk, dataImageOk: dataImageOk, capAddresses: capAddresses, addressesOk: addressesOk })`,
    { atob, TextDecoder, Uint8Array },
  ) as {
    imageSize(b: Uint8Array): Size;
    sizeOk(s: Size): boolean;
    svgOk(text: string): boolean;
    dataImageOk(address: string): boolean;
    capAddresses(text: string): string;
    addressesOk(text: string): boolean;
  };
  const uri = (bytes: Uint8Array, type = "image/png") => `data:${type};base64,${btoa(String.fromCharCode(...bytes))}`;

  it.each(kinds)("answers as the service's does for a %s, inside the cap and over it", (kind) => {
    for (const [w, h] of [
      [640, 480],
      [16_000, 12_000],
      [8192, 4880],
      [8192, 8192],
    ] as const) {
      const bytes = headers[kind](w, h);
      expect(host.imageSize(bytes)).toEqual(imageSize(bytes) ?? null);
      expect(host.sizeOk(host.imageSize(bytes)), `${kind} ${w}x${h}`).toBe(withinPixelCap(imageSize(bytes)));
    }
  });

  it("answers for an SVG as the service does", () => {
    for (const text of ['<svg width="100000" height="1"/>', '<svg width="960" height="960"/>', "<svg/>", "<svg width='2in' height='90000cm'/>"]) {
      expect(host.svgOk(text), text).toBe(svgWithinCap(text));
    }
  });

  it("takes a picture held in a page's markup by its header, and drops a bomb, a picture it can not read and a drawing that declares one", () => {
    expect(host.dataImageOk(uri(headers.png(640, 480)))).toBe(true);
    expect(host.dataImageOk(uri(headers.png(60_000, 60_000)))).toBe(false);
    expect(host.dataImageOk(uri(headers.gif(50_000, 50_000), "image/gif"))).toBe(false);
    expect(host.dataImageOk(uri(new TextEncoder().encode("not a picture")))).toBe(false);
    expect(host.dataImageOk("data:image/png;base64,@@@@")).toBe(false);
    expect(host.dataImageOk("data:image/png,%89PNG")).toBe(false);
    expect(host.dataImageOk(`data:image/svg+xml,${encodeURIComponent('<svg width="9999999" height="9"/>')}`)).toBe(false);
    expect(host.dataImageOk(`data:image/svg+xml,${encodeURIComponent('<svg width="40" height="40"/>')}`)).toBe(true);
    expect(host.dataImageOk(uri(new TextEncoder().encode('<svg width="40" height="40"/>'), "image/svg+xml"))).toBe(true);
  });

  it("empties the addresses of a bomb in a style and keeps the others", () => {
    const bomb = uri(headers.png(60_000, 60_000));
    const fine = uri(headers.png(64, 64));
    const capped = host.capAddresses(`a{background:url(${bomb})}b{background:url("${fine}")}`);
    expect(capped).toContain("url(data:,)");
    expect(capped).toContain(fine);
    expect(capped).not.toContain(bomb);
    expect(host.addressesOk(`${fine} 1x`)).toBe(true);
    expect(host.addressesOk(`${fine} 1x, ${bomb} 2x`)).toBe(false);
  });
});
