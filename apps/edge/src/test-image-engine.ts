// The suite every image engine runs, for the cloud's service and for the library a person's own computer runs, as feature code can't tell which it has. Its promises are what the
// pictures' path relies on: the size a picture says it has, a still WebP never enlarged, upright, in sRGB, only its first frame, and a refusal for what isn't a picture.
import { type ImageEngine, LOOKALIKE_BYTES, LOOKALIKE_SIDE, stillWebp, webpChunks, webpSize } from "@sylo/loop/feed-image-check";
import { decodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { PICTURES } from "./test-image-pictures.ts";

export type PictureName = keyof typeof PICTURES;

export interface ImageEngineHarness {
  /** What the engine is called in the test names. */
  readonly name: string;
  /** The engine, once it has started. */
  readonly engine: () => ImageEngine;
  /** The first 16 hex of the SHA-256 each picture's WebP has, for an engine whose bytes are the same on every system. Quality 80, inside 1568 square. */
  readonly madeBytes?: Readonly<Partial<Record<PictureName, string>>>;
  /** How far a colour may be from what's asked for, by channel. Default 14: a lossy WebP's own error, twice, on a flat picture. */
  readonly tolerance?: number;
  /**
   * The test pool's stand-in for the cloud's service, the real one being out of a test's reach: it makes no thumbnail, reads no EXIF and renders markup. What needs those is
   * left out, so the suite's other promises hold of the adapter over it.
   */
  readonly standIn?: true;
}

const WIDTH = 64;
const HEIGHT = 48;
const RED = [200, 40, 40] as const;
const BLUE = [40, 60, 200] as const;
const TYPES = [
  ["jpeg", "image/jpeg"],
  ["png", "image/png"],
  ["webp", "image/webp"],
  ["gif", "image/gif"],
  ["avif", "image/avif"],
] as const;

/** One of the suite's pictures, for an engine's own tests. */
export function pictureBytes(name: PictureName): Uint8Array {
  const bytes = decodeBase64url(PICTURES[name]);
  if (bytes === undefined) {
    throw new Error(`the picture ${name} isn't base64url`);
  }
  return bytes;
}

/** A pixel of a `LOOKALIKE_SIDE` square thumbnail. */
function pixelAt(rgb: Uint8Array, x: number, y: number): readonly number[] {
  const at = (y * LOOKALIKE_SIDE + x) * 3;
  return [rgb[at] ?? -1, rgb[at + 1] ?? -1, rgb[at + 2] ?? -1];
}

async function hex16(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes)));
  return [...digest.subarray(0, 8)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function runImageEngineConformance(harness: ImageEngineHarness): void {
  const tolerance = harness.tolerance ?? 14;
  const real = harness.standIn !== true;
  const near = (got: readonly number[], wanted: readonly number[], what: string): void => {
    for (const [index, value] of wanted.entries()) {
      expect(Math.abs((got[index] ?? 999) - value), `${what}: got ${got.join(",")}, wanted about ${wanted.join(",")}`).toBeLessThanOrEqual(tolerance);
    }
  };
  /** The picture as a still WebP inside the box, as every caller reads one. */
  const made = async (bytes: Uint8Array, box: { readonly width: number; readonly height?: number; readonly quality: number }): Promise<Uint8Array> => {
    const still = stillWebp(await harness.engine().transform(bytes, box));
    if (still === undefined) {
      throw new Error("the engine's answer isn't a still WebP");
    }
    return still;
  };
  /** The picture's colours as they come out: a thumbnail of the WebP that's kept. */
  const seen = async (name: PictureName): Promise<Uint8Array> => {
    const engine = harness.engine();
    return engine.thumbnail?.(await made(pictureBytes(name), { width: 1568, height: 1568, quality: 90 })) ?? new Uint8Array(0);
  };

  describe(`the image engine: ${harness.name}`, () => {
    it.each(TYPES)("measures a %s", async (name, format) => {
      expect(await harness.engine().info(pictureBytes(name))).toEqual({ format, width: WIDTH, height: HEIGHT });
    });

    it.each(TYPES)("makes a %s again as a still WebP in its own colours", async (name) => {
      const still = await made(pictureBytes(name), { width: 1568, height: 1568, quality: 90 });
      expect(webpSize(still)).toEqual({ width: WIDTH, height: HEIGHT });
      if (real) {
        const rgb = await harness.engine().thumbnail?.(still);
        near(pixelAt(rgb ?? new Uint8Array(0), 8, 8), RED, name);
      }
    });

    it("fits a picture inside the box, keeping its shape, and never enlarges it", async () => {
      const bytes = pictureBytes("png");
      expect(webpSize(await made(bytes, { width: 32, quality: 80 }))).toEqual({ width: 32, height: 24 });
      expect(webpSize(await made(bytes, { width: 200, height: 24, quality: 80 }))).toEqual({ width: 32, height: 24 });
      expect(webpSize(await made(bytes, { width: 1000, height: 1000, quality: 80 }))).toEqual({ width: WIDTH, height: HEIGHT });
    });

    it.runIf(real)("turns a picture upright by what its EXIF says", async () => {
      const still = await made(pictureBytes("rotatedJpeg"), { width: 1568, height: 1568, quality: 90 });
      expect(webpSize(still)).toEqual({ width: HEIGHT, height: WIDTH });
      const rgb = (await harness.engine().thumbnail?.(still)) ?? new Uint8Array(0);
      // Orientation 6 is a quarter turn clockwise: what was on the left is on top.
      near(pixelAt(rgb, 8, 2), RED, "the top");
      near(pixelAt(rgb, 8, LOOKALIKE_SIDE - 3), BLUE, "the bottom");
    });

    it("leaves nothing of a file but its pixels", async () => {
      for (const name of ["rotatedJpeg", "wideJpeg"] as const) {
        const chunks = webpChunks(await made(pictureBytes(name), { width: 1568, height: 1568, quality: 90 })) ?? [];
        expect(
          chunks.filter((chunk) => ["EXIF", "XMP ", "ICCP"].includes(chunk)),
          name,
        ).toEqual([]);
      }
    });

    it.each([["animatedGif"], ["animatedWebp"]] as const)("keeps the first frame of %s, and no animation", async (name) => {
      const still = await made(pictureBytes(name), { width: 1568, height: 1568, quality: 90 });
      expect(webpSize(still)).toEqual({ width: WIDTH, height: HEIGHT });
      if (real) {
        near(pixelAt((await harness.engine().thumbnail?.(still)) ?? new Uint8Array(0), 8, 8), RED, name);
        // Directly too: the Feed compares pictures by a thumbnail of what it fetched.
        near(pixelAt((await harness.engine().thumbnail?.(pictureBytes(name))) ?? new Uint8Array(0), 8, 8), RED, `${name}, its thumbnail`);
      }
    });

    it("keeps a picture's transparency", async () => {
      const chunks = webpChunks(await made(pictureBytes("alphaPng"), { width: 1568, height: 1568, quality: 90 })) ?? [];
      expect(chunks.includes("ALPH") || chunks.includes("VP8L"), chunks.join(",")).toBe(true);
    });

    it.runIf(real)("converts a wide-colour picture to sRGB, so it looks as it should once its profile is gone", async () => {
      near(pixelAt(await seen("wideJpeg"), 8, 8), [219, 38, 49], "a Display P3 JPEG");
      near(pixelAt(await seen("widePng"), 8, 8), [1, 185, 46], "a Display P3 PNG");
    });

    it("reads a CMYK JPEG", async () => {
      expect(webpSize(await made(pictureBytes("cmykJpeg"), { width: 1568, height: 1568, quality: 90 }))).toEqual({ width: WIDTH, height: HEIGHT });
    });

    it.runIf(real)("makes a thumbnail of the agreed size, squeezing the picture's shape", async () => {
      const rgb = await harness.engine().thumbnail?.(pictureBytes("jpeg"));
      expect(rgb?.length).toBe(LOOKALIKE_BYTES);
      near(pixelAt(rgb ?? new Uint8Array(0), 0, 0), RED, "a corner");
      near(pixelAt(rgb ?? new Uint8Array(0), LOOKALIKE_SIDE - 1, LOOKALIKE_SIDE - 1), RED, "the far corner");
    });

    it.each([
      [
        "junk after a PNG's magic bytes",
        () => Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26),
      ],
      ["a JPEG cut off in its header", () => pictureBytes("jpeg").subarray(0, 12)],
      ["a PNG's bytes under a JPEG's magic", () => Uint8Array.of(0xff, 0xd8, 0xff, ...pictureBytes("png"))],
    ] as const)("refuses %s", async (_name, bytes) => {
      await expect(harness.engine().transform(bytes(), { width: 100, quality: 80 })).rejects.toThrow();
    });

    if (harness.madeBytes !== undefined) {
      it.each(Object.entries(harness.madeBytes))("makes the same bytes of %s on every system", async (name, wanted) => {
        const out = await harness.engine().transform(pictureBytes(name as PictureName), { width: 1568, height: 1568, quality: 80 });
        expect(await hex16(out)).toBe(wanted);
      });
    }
  });
}
