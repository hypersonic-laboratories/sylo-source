// Picture bytes for tests: small files that read as the kind they claim to the checks and to the fake image engine, not pictures a decoder could
// draw. A JPEG can carry the EXIF (with a GPS position), XMP packet and colour profile a phone's photo does, so a test can follow them through.

const encoder = new TextEncoder();

export const text = (value: string): Uint8Array => encoder.encode(value);

export function join(...parts: readonly (Uint8Array | readonly number[])[]): Uint8Array {
  const arrays = parts.map((part) => (part instanceof Uint8Array ? part : Uint8Array.from(part)));
  const out = new Uint8Array(arrays.reduce((total, part) => total + part.length, 0));
  let at = 0;
  for (const part of arrays) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** Bytes that are the same for the same `seed`, and differ for another: stand-in picture data. */
export function filler(size: number, seed = 1): Uint8Array {
  const out = new Uint8Array(size);
  let value = seed;
  for (let index = 0; index < size; index++) {
    value = (value * 1103515245 + 12345) & 0x7fffffff;
    out[index] = (value >>> 16) & 0xff;
  }
  return out;
}

/** What a phone writes into a photo, as plain words a test can look for. */
export const GPS_WORDS = "GPSLatitudeRef N 51.5007 GPSLongitudeRef W 0.1246";
// biome-ignore lint/security/noSecrets: a markup stand-in for a test, not a secret.
export const XMP_WORDS = "<x:xmpmeta xmlns:x='adobe:ns:meta/'><rdf:Description exif:GPSLatitude='51,30.04N'/></x:xmpmeta>";
export const ICC_WORDS = "ICC_PROFILE-DisplayP3-Canary";

const be16 = (value: number): number[] => [(value >>> 8) & 0xff, value & 0xff];

function segment(marker: number, body: Uint8Array): Uint8Array {
  return join([0xff, marker], be16(body.length + 2), body);
}

export interface JpegOptions {
  readonly width?: number;
  readonly height?: number;
  /** Bytes in all, at least. */
  readonly size?: number;
  readonly seed?: number;
  readonly exif?: boolean;
  readonly xmp?: boolean;
  readonly icc?: boolean;
}

/** A JPEG of the size it declares, with the metadata asked for. */
export function jpeg(options: JpegOptions = {}): Uint8Array {
  const { width = 1200, height = 630, size = 6000, seed = 1 } = options;
  const parts: Uint8Array[] = [Uint8Array.of(0xff, 0xd8)];
  if (options.exif === true) {
    parts.push(segment(0xe1, join(text("Exif\0\0"), text("II*\0"), text(GPS_WORDS))));
  }
  if (options.xmp === true) {
    parts.push(segment(0xe1, join(text("http://ns.adobe.com/xap/1.0/\0"), text(XMP_WORDS))));
  }
  if (options.icc === true) {
    parts.push(segment(0xe2, join(text("ICC_PROFILE\0"), text(ICC_WORDS))));
  }
  parts.push(segment(0xc0, join([8], be16(height), be16(width), [1, 1, 0x11, 0])));
  parts.push(segment(0xda, join([1, 1, 0, 0, 0x3f, 0])));
  const used = parts.reduce((total, part) => total + part.length, 0);
  parts.push(filler(Math.max(16, size - used - 2), seed), Uint8Array.of(0xff, 0xd9));
  return join(...parts);
}

const be32 = (value: number): number[] => [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];

/** A PNG of the size it declares. */
export function png(width = 1200, height = 630, size = 6000, seed = 1): Uint8Array {
  return join(
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    be32(13),
    text("IHDR"),
    be32(width),
    be32(height),
    [8, 2, 0, 0, 0],
    filler(Math.max(16, size - 33), seed),
  );
}

/** A GIF of the size it declares. */
export function gif(width = 1200, height = 630, size = 6000, seed = 1): Uint8Array {
  return join(text("GIF89a"), [width & 0xff, width >>> 8, height & 0xff, height >>> 8], filler(Math.max(16, size - 10), seed));
}

/** The text of bytes, one character to a byte, to look for words in them. */
export function latin1(bytes: Uint8Array): string {
  return new TextDecoder("latin1").decode(bytes);
}
