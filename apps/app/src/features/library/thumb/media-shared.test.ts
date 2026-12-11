// What is worth decoding for a thumbnail, and that the JPEG kept fits the wire's limits: the first try that does, or none.
import { describe, expect, it } from "vitest";

import { fitJpeg, frameAt, lengthMs, MEDIA_SIDE, mediaKind, TRIES, thumbOfMade } from "./media-shared";

describe("mediaKind", () => {
  it("says a picture, a video or a PDF by its type, and by its name when the type is a guess", () => {
    expect(mediaKind("image/heic", "IMG_1.HEIC")).toBe("image");
    expect(mediaKind("application/octet-stream", "shot.jpeg")).toBe("image");
    expect(mediaKind("video/mp4", "clip.mp4")).toBe("video");
    expect(mediaKind("", "clip.MOV")).toBe("video");
    expect(mediaKind("application/pdf", "lease")).toBe("pdf");
    expect(mediaKind("", "lease.pdf")).toBe("pdf");
  });

  it("is none for an SVG, which the thumbnailer draws with its own checks, and for anything else", () => {
    expect(mediaKind("image/svg+xml", "logo.svg")).toBeUndefined();
    expect(mediaKind("text/plain", "logo.svg")).toBeUndefined();
    expect(mediaKind("text/csv", "data.csv")).toBeUndefined();
  });
});

describe("fitJpeg", () => {
  const sized = (n: number) => ({ bytes: new Uint8Array(n), w: 384, h: 216 });

  it("keeps the first try that fits the 49,152 bytes and draws no more", async () => {
    const asked: [number, number][] = [];
    const made = await fitJpeg(async (side, quality) => {
      asked.push([side, quality]);
      return sized(asked.length === 1 ? 60_000 : 40_000);
    });
    expect(made?.bytes.length).toBe(40_000);
    expect(asked).toEqual([
      [MEDIA_SIDE, 0.7],
      [MEDIA_SIDE, 0.5],
    ]);
  });

  it("is none when no try fits, or a draw fails or answers nothing", async () => {
    let drawn = 0;
    expect(
      await fitJpeg(async () => {
        drawn += 1;
        return sized(50_000);
      }),
    ).toBeUndefined();
    expect(drawn).toBe(TRIES.length);
    expect(await fitJpeg(async () => undefined)).toBeUndefined();
    expect(
      await fitJpeg(async () => {
        throw new Error("no decoder");
      }),
    ).toBeUndefined();
  });
});

describe("a video's length and frame", () => {
  it("is whole milliseconds from 1 to a day, and none for what a stream or a failed read says", () => {
    expect(lengthMs(42.4)).toBe(42_400);
    expect(lengthMs(0.0004)).toBeUndefined();
    expect(lengthMs(Number.NaN)).toBeUndefined();
    expect(lengthMs(Number.POSITIVE_INFINITY)).toBeUndefined();
    expect(lengthMs(0)).toBeUndefined();
    expect(lengthMs(86_401)).toBeUndefined();
  });

  it("takes the frame a second in, or a tenth of the way for a short clip", () => {
    expect(frameAt(42)).toBe(1);
    expect(frameAt(5)).toBe(0.5);
  });

  it("carries the length on the thumbnail it makes", () => {
    expect(thumbOfMade({ bytes: Uint8Array.of(1, 2), w: 1, h: 1, ms: 42_000 }, () => "AQI=")).toEqual({
      t: "image",
      uri: "data:image/jpeg;base64,AQI=",
      ms: 42_000,
    });
    expect(thumbOfMade({ bytes: Uint8Array.of(1, 2), w: 1, h: 1 }, () => "AQI=")).toEqual({ t: "image", uri: "data:image/jpeg;base64,AQI=" });
  });
});
