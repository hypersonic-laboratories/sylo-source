/**
 * A picture's pixels as a PNG data URI, written by hand (stored, not compressed), so a small picture made in code can be shown as an image on a
 * phone and in a browser alike, with no file and no encoder to load: the blurred copy that fills a window around a background (./import.ts), and a
 * developer's test pictures (dev/backdrop-scenes.ts). For small pictures only: nothing is compressed.
 */
import type { Pixels } from "./measure";

const CRC = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = (CRC[(c ^ (bytes[i] ?? 0)) & 0xff] ?? 0) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function adler32(bytes: Uint8Array): number {
  let a = 1;
  let b = 0;
  for (let i = 0; i < bytes.length; i++) {
    a = (a + (bytes[i] ?? 0)) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

const be32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];

function chunk(type: string, data: Uint8Array): number[] {
  const body = new Uint8Array(4 + data.length);
  for (let i = 0; i < 4; i++) body[i] = type.charCodeAt(i);
  body.set(data, 4);
  return [...be32(data.length), ...body, ...be32(crc32(body))];
}

/** The picture as PNG bytes: 8-bit RGBA, every row unfiltered, the data in stored (uncompressed) deflate blocks. */
export function pngBytes(px: Pixels): Uint8Array {
  const row = px.width * 4 + 1;
  const raw = new Uint8Array(row * px.height);
  for (let y = 0; y < px.height; y++) {
    raw[y * row] = 0;
    for (let x = 0; x < px.width * 4; x++) raw[y * row + 1 + x] = Math.min(255, Math.max(0, Math.round(px.data[y * px.width * 4 + x] ?? 0)));
  }
  const zlib: number[] = [0x78, 0x01];
  for (let at = 0; at < raw.length; at += 65535) {
    const part = raw.subarray(at, Math.min(raw.length, at + 65535));
    const last = at + 65535 >= raw.length ? 1 : 0;
    zlib.push(last, part.length & 255, (part.length >>> 8) & 255, ~part.length & 255, (~part.length >>> 8) & 255, ...part);
  }
  zlib.push(...be32(adler32(raw)));
  const head = new Uint8Array([...be32(px.width), ...be32(px.height), 8, 6, 0, 0, 0]);
  return new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, ...chunk("IHDR", head), ...chunk("IDAT", new Uint8Array(zlib)), ...chunk("IEND", new Uint8Array(0))]);
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

export function base64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i] ?? 0;
    const b = bytes[i + 1];
    const c = bytes[i + 2];
    out += B64[a >> 2];
    out += B64[((a & 3) << 4) | ((b ?? 0) >> 4)];
    out += b === undefined ? "=" : B64[((b & 15) << 2) | ((c ?? 0) >> 6)];
    out += c === undefined ? "=" : B64[c & 63];
  }
  return out;
}

export function pngDataUri(px: Pixels): string {
  return `data:image/png;base64,${base64(pngBytes(px))}`;
}
