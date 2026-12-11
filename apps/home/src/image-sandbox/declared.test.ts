// What a picture's header says, read without a decoder: each kind of lie a file can tell, and that a file can only lie its way to a refusal.
import { pictureBytes } from "@sylo/edge/src/test-image-engine.ts";
import { describe, expect, it } from "vitest";
import { declaredPicture, decodable, MAX_JPEG_SCANS, PictureRefused } from "./declared.ts";

function refusedWith(work: () => unknown): string {
  try {
    work();
  } catch (error) {
    return error instanceof PictureRefused ? error.code : `threw ${String(error)}`;
  }
  return "not refused";
}

const be32 = (value: number): number[] => [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];
const ascii = (text: string): number[] => [...text].map((char) => char.charCodeAt(0));
const pngSaying = (width: number, height: number): Uint8Array =>
  Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...be32(13), ...ascii("IHDR"), ...be32(width), ...be32(height), 8, 6, 0, 0, 0]);

describe("what a picture's header says", () => {
  it.each(["jpeg", "png", "webp", "gif", "avif"] as const)("reads a real %s", (name) => {
    expect(declaredPicture(pictureBytes(name))).toMatchObject({ width: 64, height: 48 });
  });

  it("finds a GIF's largest frame, as a frame may say it's bigger than the screen it sits on", () => {
    const frame = [0x2c, 0, 0, 0, 0, 0xff, 0xff, 0xff, 0xff, 0];
    const gif = Uint8Array.from([...ascii("GIF89a"), 10, 0, 10, 0, 0, 0, 0, ...frame]);
    expect(declaredPicture(gif)).toMatchObject({ width: 65_535, height: 65_535 });
    expect(refusedWith(() => decodable(gif))).toBe("dims");
  });

  it("walks a GIF's extensions, stopping at its end", () => {
    const extension = [0x21, 0xf9, 4, 0, 0, 0, 0, 0];
    expect(declaredPicture(Uint8Array.from([...ascii("GIF89a"), 10, 0, 10, 0, 0, 0, 0, ...extension]))).toMatchObject({ width: 10, height: 10 });
    expect(declaredPicture(Uint8Array.from([...ascii("GIF89a"), 10, 0, 10, 0, 0, 0, 0, 0x21, 0xf9, 200]))).toMatchObject({ width: 10, height: 10 });
  });

  it("refuses a picture that says it holds more than the limit, on any side, before any decoder is asked", () => {
    expect(refusedWith(() => decodable(pngSaying(65_535, 65_535)))).toBe("dims");
    expect(refusedWith(() => decodable(pngSaying(40_000_001, 1)))).toBe("dims");
    expect(decodable(pngSaying(8000, 5000))).toMatchObject({ width: 8000, height: 5000 });
  });

  it("refuses a picture that says it holds nothing, or doesn't say", () => {
    expect(refusedWith(() => decodable(pngSaying(0, 10)))).toBe("unreadable");
    expect(refusedWith(() => decodable(pictureBytes("jpeg").subarray(0, 12)))).toBe("unreadable");
    expect(refusedWith(() => decodable(Uint8Array.of(0x89, 0x50, 0x4e, 0x47)))).toBe("unreadable");
    expect(refusedWith(() => decodable(pictureBytes("avif").subarray(0, 24)))).toBe("unreadable");
  });

  it("refuses what no first bytes make a picture", () => {
    expect(refusedWith(() => decodable(new TextEncoder().encode("<svg/>")))).toBe("type");
    expect(refusedWith(() => decodable(new Uint8Array(0)))).toBe("type");
  });

  it("counts a JPEG's scans, up to what real ones have", () => {
    const jpeg = pictureBytes("jpeg");
    const scans = (count: number): Uint8Array =>
      Uint8Array.from([...jpeg.subarray(0, -2), ...Array.from({ length: count }, () => [0xff, 0xda, 0, 2]).flat(), 0xff, 0xd9]);
    expect(decodable(scans(MAX_JPEG_SCANS - 1))).toMatchObject({ format: "image/jpeg" });
    expect(refusedWith(() => decodable(scans(MAX_JPEG_SCANS + 1)))).toBe("scans");
  });

  it("can't be walked past its end or round in circles, whatever an AVIF's boxes say", () => {
    const box = (size: number, kind: string, rest: readonly number[] = []): number[] => [...be32(size), ...ascii(kind), ...rest];
    const brand = box(16, "ftyp", [...ascii("avif"), 0, 0, 0, 0]);
    for (const lie of [box(0, "meta"), box(4, "meta"), box(0xffffffff, "meta"), box(12, "meta", [0, 0, 0, 0, ...box(0, "iprp")])]) {
      expect(refusedWith(() => decodable(Uint8Array.from([...brand, ...lie])))).toBe("unreadable");
    }
  });
});
