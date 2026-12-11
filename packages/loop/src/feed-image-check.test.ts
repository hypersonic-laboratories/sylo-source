// What a fetched picture must be before it is kept: the byte checks, the limits, the WebP chunk filter and the whole of it with an engine that is
// told what to answer.
import { describe, expect, it } from "vitest";
import {
  checkDimensions,
  checkFetched,
  type FetchedImage,
  FIRST_ENCODE,
  greyOf,
  IMAGE_BYTES_MAX,
  IMAGE_BYTES_MIN,
  type ImageEngine,
  type ImageInfo,
  isFlat,
  LOOKALIKE_BYTES,
  lookAlike,
  looksLikeMarkup,
  OUTPUT_BYTES_MAX,
  pictureKey,
  processImage,
  SECOND_ENCODE,
  sniffType,
  stillWebp,
  thumbnailOf,
  webpChunks,
  webpSize,
} from "./feed-image-check.ts";

const text = (value: string): Uint8Array => new TextEncoder().encode(value);

function join(...parts: readonly (Uint8Array | readonly number[])[]): Uint8Array {
  const arrays = parts.map((part) => (part instanceof Uint8Array ? part : Uint8Array.from(part)));
  const out = new Uint8Array(arrays.reduce((total, part) => total + part.length, 0));
  let at = 0;
  for (const part of arrays) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

function filler(size: number, seed = 7): Uint8Array {
  const out = new Uint8Array(size);
  let value = seed;
  for (let index = 0; index < size; index++) {
    value = (value * 1103515245 + 12345) & 0x7fffffff;
    out[index] = (value >>> 16) & 0xff;
  }
  return out;
}

const JPEG_HEAD = [0xff, 0xd8, 0xff, 0xe0];
const PNG_HEAD = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const jpegBytes = (size = 4096): Uint8Array => join(JPEG_HEAD, filler(size - 4));
const pngBytes = (size = 4096): Uint8Array => join(PNG_HEAD, filler(size - 8));
const response = (body: Uint8Array, contentType: string | null = "image/jpeg", extra: Partial<FetchedImage> = {}): FetchedImage => ({
  status: 200,
  contentType: contentType ?? undefined,
  body,
  truncated: false,
  ...extra,
});

describe("sniffing the first bytes", () => {
  it.each([
    ["image/jpeg", jpegBytes()],
    ["image/png", pngBytes()],
    ["image/webp", join(text("RIFF"), [0, 0, 0, 0], text("WEBPVP8 "))],
    ["image/avif", join([0, 0, 0, 0x1c], text("ftypavif"))],
    ["image/gif", join(text("GIF89a"), filler(40))],
  ])("reads %s", (type, bytes) => {
    expect(sniffType(bytes)).toBe(type);
  });

  it.each([
    ["an ICO", [0, 0, 1, 0, 1, 0, 16, 16]],
    ["a BMP", text("BM......")],
    ["a TIFF", [0x49, 0x49, 0x2a, 0x00, 8, 0, 0, 0]],
    ["a HEIC", join([0, 0, 0, 0x18], text("ftypheic"))],
    ["an animated AVIF sequence", join([0, 0, 0, 0x1c], text("ftypavis"))],
    ["nothing", []],
  ])("reads %s as none of the five", (_what, bytes) => {
    expect(sniffType(Uint8Array.from(bytes as number[]))).toBeUndefined();
  });
});

describe("markup that wears a picture's header", () => {
  it.each([
    // biome-ignore lint/security/noSecrets: a markup stand-in for a test, not a secret.
    ["an svg", text('<svg xmlns="http://www.w3.org/2000/svg" width="900" height="500"></svg>')],
    ["an xml declaration", text('<?xml version="1.0"?><svg/>')],
    ["an html page", text("<!DOCTYPE html><html><body>hi</body></html>")],
    ["leading white space", text("\n\t  <svg/>")],
    ["a byte-order mark", join([0xef, 0xbb, 0xbf], text("<svg/>"))],
    ["a comment", text("<!-- hi --><svg/>")],
    ["UTF-16 little endian", join([0xff, 0xfe], ...[..."<svg/>"].map((char) => [char.charCodeAt(0), 0]))],
    ["UTF-16 big endian", join([0xfe, 0xff], ...[..."<svg/>"].map((char) => [0, char.charCodeAt(0)]))],
  ])("refuses %s as a png, at any size", (_what, markup) => {
    const padded = join(markup, text(" ".repeat(IMAGE_BYTES_MIN)));
    expect(looksLikeMarkup(padded)).toBe(true);
    for (const type of ["image/png", "image/jpeg", "image/webp", "image/gif", "image/avif"]) {
      expect(checkFetched(response(padded, type))).toEqual({ ok: false, reason: "type" });
    }
  });

  it("refuses a picture's magic under a markup header, and markup under no header", () => {
    for (const type of ["image/svg+xml", "text/xml", "application/xml", "text/html", "application/xhtml+xml", "image/svg+xml; charset=utf-8"]) {
      expect(checkFetched(response(pngBytes(), type))).toEqual({ ok: false, reason: "type" });
    }
    expect(checkFetched(response(text(`<svg>${" ".repeat(3000)}</svg>`), null))).toEqual({ ok: false, reason: "type" });
  });

  it("does not take a picture for markup because its metadata holds an XMP packet", () => {
    const withXmp = join(JPEG_HEAD, text('<?xpacket begin=""?><x:xmpmeta xmlns:x="adobe:ns:meta/"></x:xmpmeta>'), filler(3000));
    expect(looksLikeMarkup(withXmp)).toBe(false);
    expect(checkFetched(response(withXmp))).toEqual({ ok: true, type: "image/jpeg" });
  });
});

describe("the checks before anything decodes the bytes", () => {
  it("accepts each of the five, whatever the case and parameters of the header", () => {
    expect(checkFetched(response(jpegBytes()))).toEqual({ ok: true, type: "image/jpeg" });
    expect(checkFetched(response(pngBytes(), "Image/PNG; charset=binary"))).toEqual({ ok: true, type: "image/png" });
    expect(checkFetched(response(join(text("RIFF"), [0, 0, 0, 0], text("WEBP"), filler(3000)), "image/webp"))).toEqual({ ok: true, type: "image/webp" });
    expect(checkFetched(response(join([0, 0, 0, 0x1c], text("ftypavif"), filler(3000)), "image/avif"))).toEqual({ ok: true, type: "image/avif" });
    expect(checkFetched(response(join(text("GIF89a"), filler(3000)), "image/gif"))).toEqual({ ok: true, type: "image/gif" });
  });

  it("refuses an answer that is not a success as a fetch that failed", () => {
    for (const status of [199, 301, 304, 403, 404, 429, 500]) {
      expect(checkFetched(response(jpegBytes(), "image/jpeg", { status }))).toEqual({ ok: false, reason: "fetch" });
    }
    expect(checkFetched(response(jpegBytes(), "image/jpeg", { status: 206 }))).toEqual({ ok: true, type: "image/jpeg" });
  });

  it("refuses a body cut at the cap, and one under 2 KiB or over 5 MiB", () => {
    expect(checkFetched(response(jpegBytes(), "image/jpeg", { truncated: true }))).toEqual({ ok: false, reason: "size" });
    expect(checkFetched(response(jpegBytes(IMAGE_BYTES_MIN - 1)))).toEqual({ ok: false, reason: "size" });
    expect(checkFetched(response(jpegBytes(IMAGE_BYTES_MIN)))).toEqual({ ok: true, type: "image/jpeg" });
    expect(checkFetched(response(jpegBytes(IMAGE_BYTES_MAX)))).toEqual({ ok: true, type: "image/jpeg" });
    expect(checkFetched(response(jpegBytes(IMAGE_BYTES_MAX + 1)))).toEqual({ ok: false, reason: "size" });
  });

  it("refuses a type outside the five, a missing header, and bytes that disagree with the header", () => {
    expect(checkFetched(response(jpegBytes(), "image/x-icon"))).toEqual({ ok: false, reason: "type" });
    expect(checkFetched(response(jpegBytes(), "image/bmp"))).toEqual({ ok: false, reason: "type" });
    expect(checkFetched(response(jpegBytes(), "image/tiff"))).toEqual({ ok: false, reason: "type" });
    expect(checkFetched(response(jpegBytes(), "image/heic"))).toEqual({ ok: false, reason: "type" });
    expect(checkFetched(response(jpegBytes(), "application/octet-stream"))).toEqual({ ok: false, reason: "type" });
    expect(checkFetched(response(jpegBytes(), null))).toEqual({ ok: false, reason: "type" });
    expect(checkFetched(response(jpegBytes(), "image/png"))).toEqual({ ok: false, reason: "type" });
    expect(checkFetched(response(filler(4096), "image/jpeg"))).toEqual({ ok: false, reason: "type" });
  });
});

describe("the limits once the engine has measured a picture", () => {
  it("takes 400 x 200 and up, a shape from 0.4 to 3.0, and at most 40 megapixels", () => {
    expect(checkDimensions({ width: 400, height: 200 })).toBeUndefined();
    expect(checkDimensions({ width: 1200, height: 630 })).toBeUndefined();
    expect(checkDimensions({ width: 600, height: 1500 })).toBeUndefined();
    expect(checkDimensions({ width: 1200, height: 400 })).toBeUndefined();
    expect(checkDimensions({ width: 8000, height: 5000 })).toBeUndefined();
  });

  it.each([
    ["too narrow", { width: 399, height: 400 }],
    ["too short", { width: 800, height: 199 }],
    ["a banner", { width: 1201, height: 400 }],
    ["a strip", { width: 400, height: 1001 }],
    ["a bomb", { width: 8001, height: 5000 }],
    ["a bomb of a single line of pixels", { width: 65535, height: 65535 }],
    ["nothing", { width: 0, height: 0 }],
    ["not whole", { width: 800.5, height: 600 }],
    ["not a number", { width: Number.NaN, height: 600 }],
    ["negative", { width: -800, height: -600 }],
  ])("refuses %s", (_what, size) => {
    expect(checkDimensions(size)).toBe("dims");
  });
});

// ── The WebP container ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────

const le32 = (value: number): number[] => [value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff];

function chunk(fourcc: string, data: Uint8Array): Uint8Array {
  return join(text(fourcc), le32(data.length), data, data.length % 2 === 1 ? [0] : []);
}

function riff(...chunks: readonly Uint8Array[]): Uint8Array {
  const body = join(...chunks);
  return join(text("RIFF"), le32(4 + body.length), text("WEBP"), body);
}

const vp8 = (size = 600): Uint8Array => join([0x10, 0x02, 0x00, 0x9d, 0x01, 0x2a, 0x40, 0x03, 0xe0, 0x01], filler(size - 10));
const vp8l = (size = 600): Uint8Array => join([0x2f, 0x3f, 0xc0, 0x0f, 0x00], filler(size - 5));
const canvas = (flags: number): Uint8Array => Uint8Array.of(flags, 0, 0, 0, 0x3f, 0x03, 0x00, 0xdf, 0x01, 0x00);
// The word a GPS tag would carry, which must not outlive the filter.
const GPS = "GPSLatitudeRef=N 51.5007";

describe("the WebP chunk filter", () => {
  it("keeps the picture's own chunks and drops EXIF, XMP and the colour profile, writing the headers again", () => {
    const dirty = riff(
      chunk("VP8X", canvas(0x20 | 0x08 | 0x04)),
      chunk("ICCP", filler(333)),
      chunk("VP8 ", vp8(601)),
      chunk("EXIF", text(`Exif\0\0II*\0${GPS}`)),
      // biome-ignore lint/security/noSecrets: a markup stand-in for a test, not a secret.
      chunk("XMP ", text("<x:xmpmeta><rdf:Description exif:GPSLatitude='51'/></x:xmpmeta>")),
    );
    expect(webpChunks(dirty)).toEqual(["VP8X", "ICCP", "VP8 ", "EXIF", "XMP "]);
    const clean = stillWebp(dirty);
    expect(clean).toBeDefined();
    if (clean === undefined) {
      return;
    }
    expect(webpChunks(clean)).toEqual(["VP8X", "VP8 "]);
    const view = new DataView(clean.buffer, clean.byteOffset, clean.byteLength);
    // The RIFF size covers the file; the VP8X flags say nothing of a profile, EXIF, XMP or animation; the canvas size is the one it had.
    expect(view.getUint32(4, true)).toBe(clean.length - 8);
    expect(clean[20]).toBe(0);
    expect([...clean.subarray(24, 30)]).toEqual([0x3f, 0x03, 0x00, 0xdf, 0x01, 0x00]);
    const as = new TextDecoder("latin1").decode(clean);
    for (const gone of ["GPS", "xmpmeta", "Exif", "ICCP", "EXIF", "XMP "]) {
      expect(as).not.toContain(gone);
    }
    // The pixels are the encoder's, untouched.
    expect(as).toContain(new TextDecoder("latin1").decode(vp8(601).subarray(0, 40)));
  });

  it("is a fixed point: a file that holds only its picture comes out as it went in", () => {
    const simple = riff(chunk("VP8 ", vp8(601)));
    const once = stillWebp(simple);
    expect(once).toEqual(simple);
    const extended = riff(chunk("VP8X", canvas(0)), chunk("VP8 ", vp8(600)));
    expect(stillWebp(extended)).toEqual(extended);
    expect(stillWebp(stillWebp(extended) ?? new Uint8Array())).toEqual(extended);
  });

  it("keeps the alpha plane and says so in the header; a lossless picture keeps the alpha flag it had", () => {
    const withAlpha = stillWebp(riff(chunk("VP8X", canvas(0x10 | 0x08)), chunk("ALPH", filler(100)), chunk("VP8 ", vp8()), chunk("EXIF", filler(50))));
    expect(withAlpha && webpChunks(withAlpha)).toEqual(["VP8X", "ALPH", "VP8 "]);
    expect(withAlpha?.[20]).toBe(0x10);
    // A flag for alpha with no plane is not kept.
    const claimed = stillWebp(riff(chunk("VP8X", canvas(0x10)), chunk("VP8 ", vp8())));
    expect(claimed?.[20]).toBe(0);
    const lossless = stillWebp(riff(chunk("VP8X", canvas(0x10 | 0x20)), chunk("ICCP", filler(20)), chunk("VP8L", vp8l())));
    expect(lossless && webpChunks(lossless)).toEqual(["VP8X", "VP8L"]);
    expect(lossless?.[20]).toBe(0x10);
  });

  it("pads an odd-sized chunk and counts the pad in the RIFF size", () => {
    const odd = stillWebp(riff(chunk("VP8 ", vp8(601))));
    expect(odd?.length).toBe(12 + 8 + 602);
    expect(odd?.length === undefined ? 0 : odd.length % 2).toBe(0);
  });

  it("drops what follows the RIFF's own end", () => {
    // biome-ignore lint/security/noSecrets: a markup stand-in for a test, not a secret.
    const clean = stillWebp(join(riff(chunk("VP8 ", vp8())), text("<svg onload=alert(1)>"), filler(500)));
    expect(clean).toBeDefined();
    expect(new TextDecoder("latin1").decode(clean)).not.toContain("<svg");
  });

  it.each([
    ["an animation", riff(chunk("VP8X", canvas(0x02)), chunk("ANIM", filler(6)), chunk("ANMF", filler(40)))],
    ["an ANIM chunk beside a still", riff(chunk("VP8X", canvas(0)), chunk("ANIM", filler(6)), chunk("VP8 ", vp8()))],
    ["no image", riff(chunk("VP8X", canvas(0)), chunk("EXIF", filler(10)))],
    ["two images", riff(chunk("VP8 ", vp8()), chunk("VP8 ", vp8()))],
    ["a VP8X that is not first", riff(chunk("ICCP", filler(10)), chunk("VP8X", canvas(0)), chunk("VP8 ", vp8()))],
    ["an ALPH with no VP8X", riff(chunk("ALPH", filler(10)), chunk("VP8 ", vp8()))],
    ["an ALPH on a lossless picture", riff(chunk("VP8X", canvas(0)), chunk("ALPH", filler(10)), chunk("VP8L", vp8l()))],
    ["a VP8X of the wrong size", riff(chunk("VP8X", filler(12)), chunk("VP8 ", vp8()))],
    ["a lossy frame without its start code", riff(chunk("VP8 ", filler(600)))],
    ["a lossless frame without its signature", riff(chunk("VP8L", filler(600)))],
    ["a chunk that runs past the file", join(riff(chunk("VP8 ", vp8())).subarray(0, 100))],
    ["a chunk larger than the RIFF says", join(text("RIFF"), le32(30), text("WEBP"), text("VP8 "), le32(5000), filler(100))],
    ["a RIFF size past the file", join(text("RIFF"), le32(99999), text("WEBP"), chunk("VP8 ", vp8()))],
    ["a RIFF that is not WebP", join(text("RIFF"), le32(20), text("WAVE"), filler(20))],
    ["a PNG", pngBytes()],
    ["markup", text("<svg xmlns='http://www.w3.org/2000/svg'/>")],
    ["nothing", new Uint8Array(0)],
  ])("refuses %s", (_what, bytes) => {
    expect(stillWebp(bytes)).toBeUndefined();
  });
});

// ── The whole of it ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

interface Script {
  readonly info?: ImageInfo | Error;
  /** What each transform answers, in turn. */
  readonly answers?: readonly (Uint8Array | Error)[];
}

function engine(script: Script): ImageEngine & { readonly asked: { width: number; quality: number }[] } {
  const asked: { width: number; quality: number }[] = [];
  return {
    asked,
    async info() {
      const info = script.info ?? { format: "image/jpeg", width: 1200, height: 630 };
      if (info instanceof Error) {
        throw info;
      }
      return info;
    },
    async transform(_bytes, options) {
      asked.push(options);
      const answer = script.answers?.[asked.length - 1] ?? riff(chunk("VP8 ", vp8()));
      if (answer instanceof Error) {
        throw answer;
      }
      return answer;
    },
  };
}

const allow = () => true;
const small = (): Uint8Array => riff(chunk("VP8 ", vp8(2000)));
const big = (): Uint8Array => riff(chunk("VP8 ", vp8(OUTPUT_BYTES_MAX)));

describe("a fetched picture, start to finish", () => {
  it("stores a picture: one transform at 1080 wide and quality 78, charged once", async () => {
    const eng = engine({ answers: [riff(chunk("VP8X", canvas(0x08)), chunk("VP8 ", vp8()), chunk("EXIF", text(GPS)))] });
    let charged = 0;
    const done = await processImage(response(jpegBytes()), eng, { charge: () => ++charged > 0 });
    expect(done.ok).toBe(true);
    expect(done.transforms).toBe(1);
    expect(charged).toBe(1);
    expect(eng.asked).toEqual([FIRST_ENCODE]);
    expect(done.ok && new TextDecoder("latin1").decode(done.bytes)).not.toContain("GPS");
  });

  it("redoes a picture over 160 KiB once at 720 wide and quality 70, charging again, then refuses one still over", async () => {
    const twice = engine({ answers: [big(), small()] });
    let charged = 0;
    const redone = await processImage(response(jpegBytes()), twice, { charge: () => ++charged > 0 });
    expect(redone).toMatchObject({ ok: true, transforms: 2 });
    expect(twice.asked).toEqual([FIRST_ENCODE, SECOND_ENCODE]);
    expect(charged).toBe(2);
    expect(SECOND_ENCODE).toEqual({ width: 720, quality: 70 });
    const stubborn = engine({ answers: [big(), big(), small()] });
    expect(await processImage(response(jpegBytes()), stubborn, { charge: allow })).toEqual({ ok: false, reason: "size", transforms: 2 });
    expect(stubborn.asked).toHaveLength(2);
  });

  it("measures after the byte checks and before any transform, and stops there for a picture outside the limits", async () => {
    const bomb = engine({ info: { format: "image/jpeg", width: 20000, height: 20000 } });
    expect(await processImage(response(jpegBytes()), bomb, { charge: allow })).toEqual({ ok: false, reason: "dims", transforms: 0 });
    expect(bomb.asked).toEqual([]);
    const banner = engine({ info: { format: "image/jpeg", width: 1600, height: 400 } });
    expect(await processImage(response(jpegBytes()), banner, { charge: allow })).toMatchObject({ ok: false, reason: "dims" });
    // Nothing reaches the engine for a body the byte checks refuse.
    const never = engine({});
    const refused = await processImage(response(text(`<svg>${" ".repeat(3000)}</svg>`), "image/png"), never, { charge: () => assert("charged") });
    expect(refused).toEqual({ ok: false, reason: "type", transforms: 0 });
  });

  it("refuses a picture the engine reads as something else, or can't read", async () => {
    const png = engine({ info: { format: "image/png", width: 1200, height: 630 } });
    expect(await processImage(response(jpegBytes()), png, { charge: allow })).toMatchObject({ ok: false, reason: "type" });
    const svg = engine({ info: { format: "image/svg+xml", width: 0, height: 0 } });
    expect(await processImage(response(jpegBytes()), svg, { charge: allow })).toMatchObject({ ok: false, reason: "type" });
    const polyglot = engine({ info: new Error("9412 not an image") });
    // biome-ignore lint/security/noSecrets: a markup stand-in for a test, not a secret.
    expect(await processImage(response(join(text("GIF89a"), text("<svg onload=alert(1)>"), filler(3000)), "image/gif"), polyglot, { charge: allow })).toEqual({
      ok: false,
      reason: "type",
      transforms: 0,
    });
  });

  it("refuses an answer that is not a still WebP: the original bytes back, an animation, markup, a failure", async () => {
    for (const answer of [
      jpegBytes(),
      riff(chunk("VP8X", canvas(0x02)), chunk("ANIM", filler(6)), chunk("ANMF", filler(40))),
      text("<svg/>"),
      new Error("boom"),
    ]) {
      expect(await processImage(response(jpegBytes()), engine({ answers: [answer] }), { charge: allow })).toEqual({
        ok: false,
        reason: "transcode",
        transforms: 1,
      });
    }
  });

  it("stops as over budget when the charge says no, before the first transform and before the second", async () => {
    const first = engine({});
    expect(await processImage(response(jpegBytes()), first, { charge: () => false })).toEqual({ ok: false, reason: "budget", transforms: 0 });
    expect(first.asked).toEqual([]);
    const second = engine({ answers: [big()] });
    let calls = 0;
    expect(await processImage(response(jpegBytes()), second, { charge: () => ++calls < 2 })).toEqual({ ok: false, reason: "budget", transforms: 1 });
  });

  it("gives the same key to the same picture and another to another", async () => {
    expect(await pictureKey(small())).toBe(await pictureKey(small()));
    expect(await pictureKey(small())).not.toBe(await pictureKey(riff(chunk("VP8 ", vp8(2002)))));
    expect(await pictureKey(small())).toMatch(/^[0-9a-f]{64}$/u);
  });
});

function assert(what: string): never {
  throw new Error(`unexpected: ${what}`);
}

describe("the size a WebP says it has", () => {
  it("reads a lossy picture's, a lossless picture's and an extended file's canvas", () => {
    expect(webpSize(riff(chunk("VP8 ", vp8(601))))).toEqual({ width: 832, height: 480 });
    expect(webpSize(riff(chunk("VP8L", vp8l(601))))).toEqual({ width: 64, height: 64 });
    expect(webpSize(riff(chunk("VP8X", canvas(0)), chunk("VP8 ", vp8(601))))).toEqual({ width: 832, height: 480 });
  });

  it("reads none from a file that is not a well-formed WebP or holds no picture", () => {
    expect(webpSize(text("not a picture at all, but long enough to look at"))).toBeUndefined();
    expect(webpSize(riff(chunk("EXIF", filler(40))))).toBeUndefined();
    expect(webpSize(riff(chunk("VP8 ", join([0, 0, 0], filler(20)))))).toBeUndefined();
    expect(webpSize(riff(chunk("VP8X", filler(4)), chunk("VP8 ", vp8(601))))).toBeUndefined();
  });
});

describe("telling one photo from two by a 16 pixel thumbnail", () => {
  // A thumbnail of a made-up photo: a gradient with a bright patch, in RGB; `noise` stands for compression and a resize, `shift` for a brighter copy.
  const thumb = (patch: number, noise = 0, shift = 0): Uint8Array =>
    Uint8Array.from({ length: LOOKALIKE_BYTES }, (_, at) => {
      const pixel = Math.floor(at / 3);
      const lit = pixel % 16 >= patch && pixel % 16 < patch + 5 ? 90 : 0;
      return Math.min(255, Math.max(0, 40 + (pixel % 16) * 6 + lit + shift + ((at * 7919) % 5) * noise));
    });

  it("calls the same photo again, resized, recompressed or a little brighter, one photo, and another photo another", () => {
    const base = greyOf(thumb(3));
    expect(base).toHaveLength(256);
    expect(lookAlike(base ?? [], greyOf(thumb(3, 1)) ?? [])).toBe(true);
    expect(lookAlike(base ?? [], greyOf(thumb(3, 0, 25)) ?? [])).toBe(true);
    expect(lookAlike(base ?? [], greyOf(thumb(10)) ?? [])).toBe(false);
    expect(lookAlike(base ?? [], greyOf(Uint8Array.from({ length: LOOKALIKE_BYTES }, (_, at) => (at * 37) % 256)) ?? [])).toBe(false);
  });

  it("never calls two nearly flat pictures one: a white page with a little on it is not another with a little elsewhere", () => {
    const white = (marked: number): Uint8Array =>
      Uint8Array.from({ length: LOOKALIKE_BYTES }, (_, at) => (Math.floor(at / 3) >= marked && Math.floor(at / 3) < marked + 4 ? 50 : 250));
    expect(lookAlike(greyOf(white(10)) ?? [], greyOf(white(200)) ?? [])).toBe(false);
  });

  it("reads nothing from bytes of the wrong length, and compares nothing empty", () => {
    expect(greyOf(new Uint8Array(10))).toBeUndefined();
    expect(lookAlike([], [])).toBe(false);
    expect(lookAlike([1, 2], [1])).toBe(false);
  });

  it("asks the engine for one, and gets none where it cannot, takes too long or answers the wrong size", async () => {
    const answers = (thumbnail?: ImageEngine["thumbnail"]): ImageEngine => ({
      info: () => Promise.reject(new Error("unused")),
      transform: () => Promise.reject(new Error("unused")),
      ...(thumbnail === undefined ? {} : { thumbnail }),
    });
    const bytes = new Uint8Array(3000);
    expect(
      await thumbnailOf(
        answers(async () => thumb(3)),
        bytes,
        {},
      ),
    ).toHaveLength(256);
    expect(await thumbnailOf(answers(), bytes, {})).toBeUndefined();
    expect(
      await thumbnailOf(
        answers(async () => new Uint8Array(5)),
        bytes,
        {},
      ),
    ).toBeUndefined();
    expect(
      await thumbnailOf(
        answers(() => Promise.reject(new Error("no"))),
        bytes,
        {},
      ),
    ).toBeUndefined();
    expect(
      await thumbnailOf(
        answers(() => new Promise<Uint8Array>(() => undefined)),
        bytes,
        { callMs: 10 },
      ),
    ).toBeUndefined();
  });
});

describe("a picture too flat to be the story's", () => {
  it("is a logo on a plain ground, not a photo", () => {
    const logo = greyOf(Uint8Array.from({ length: 768 }, (_, at) => (at < 30 ? 120 : 250)));
    const photo = greyOf(Uint8Array.from({ length: 768 }, (_, at) => (at * 37) % 256));
    expect(logo !== undefined && isFlat(logo)).toBe(true);
    expect(photo !== undefined && isFlat(photo)).toBe(false);
  });
});
