import { describe, expect, it } from "vitest";

import { artHue, artName, COVER_SIZE, coverPng, STORED_BLOCK_MAX } from "./art";

const be32 = (bytes: Uint8Array, at: number): number =>
  (((bytes[at] as number) << 24) | ((bytes[at + 1] as number) << 16) | ((bytes[at + 2] as number) << 8) | (bytes[at + 3] as number)) >>> 0;

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) {
    c ^= b;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

/** The PNG read back: its chunks with their checksums verified, and the pixels out of the stored deflate blocks. */
function decode(png: Uint8Array) {
  const chunks: { type: string; data: Uint8Array }[] = [];
  let at = 8;
  while (at < png.length) {
    const length = be32(png, at);
    const body = png.subarray(at + 4, at + 8 + length);
    expect(be32(png, at + 8 + length)).toBe(crc32(body));
    chunks.push({ type: String.fromCharCode(...body.subarray(0, 4)), data: body.subarray(4) });
    at += 12 + length;
  }
  const idat = chunks.find((c) => c.type === "IDAT")?.data as Uint8Array;
  const parts: Uint8Array[] = [];
  const blockSizes: number[] = [];
  let p = 2;
  for (;;) {
    const last = (idat[p] as number) & 1;
    const n = (idat[p + 1] as number) | ((idat[p + 2] as number) << 8);
    expect(((idat[p + 3] as number) | ((idat[p + 4] as number) << 8)) & 0xffff).toBe(~n & 0xffff);
    parts.push(idat.subarray(p + 5, p + 5 + n));
    blockSizes.push(n);
    p += 5 + n;
    if (last) {
      break;
    }
  }
  const raw = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let o = 0;
  for (const part of parts) {
    raw.set(part, o);
    o += part.length;
  }
  return { chunks, raw, blockSizes, adler: be32(idat, p), idatEnd: p + 4 === idat.length };
}

describe("the generated cover", () => {
  const png = coverPng(200);
  const read = decode(png);

  it("is a 320 x 320 8-bit RGB PNG with valid checksums", () => {
    expect(Array.from(png.subarray(0, 8))).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const header = read.chunks[0] as { type: string; data: Uint8Array };
    expect(header.type).toBe("IHDR");
    expect([be32(header.data, 0), be32(header.data, 4), header.data[8], header.data[9]]).toEqual([COVER_SIZE, COVER_SIZE, 8, 2]);
    expect(COVER_SIZE).toBe(320);
    expect(read.chunks.at(-1)?.type).toBe("IEND");
    expect(read.raw.length).toBe(COVER_SIZE * (1 + COVER_SIZE * 3));
    let a = 1;
    let b = 0;
    for (const byte of read.raw) {
      a = (a + byte) % 65521;
      b = (b + a) % 65521;
    }
    expect(read.adler).toBe(((b << 16) | a) >>> 0);
    expect(read.idatEnd).toBe(true);
  });

  it("stores every deflate block within 65,535 bytes", () => {
    expect(read.blockSizes.length).toBeGreaterThan(1);
    for (const size of read.blockSizes) {
      expect(size).toBeLessThanOrEqual(STORED_BLOCK_MAX);
    }
  });

  it("draws the note: pixels at its head differ from the corner's gradient, and are near white", () => {
    const pixel = (x: number, y: number) => Array.from(read.raw.subarray(y * (1 + COVER_SIZE * 3) + 1 + x * 3, y * (1 + COVER_SIZE * 3) + 1 + x * 3 + 3));
    const head = pixel(Math.round(0.43 * COVER_SIZE), Math.round(0.67 * COVER_SIZE));
    const stem = pixel(Math.round(0.55 * COVER_SIZE), Math.round(0.45 * COVER_SIZE));
    const corner = pixel(4, 4);
    expect(head).not.toEqual(corner);
    expect(Math.min(...head)).toBeGreaterThan(220);
    expect(Math.min(...stem)).toBeGreaterThan(220);
  });

  it("gives one hue one key, and a title only its hue", () => {
    expect(artName(200)).toBe(artName(200));
    expect(artName(200)).not.toBe(artName(201));
    expect(artName(artHue("Hello, my prompt: a secret"))).toMatch(/^art-v2-\d{1,3}\.png$/);
    expect(artHue("Same")).toBe(artHue("Same"));
    expect(artHue("x")).toBeLessThan(360);
  });
});
