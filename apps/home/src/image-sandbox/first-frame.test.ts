// The first frame of an animated WebP, taken out so that no decoder sees the others.

import { pictureBytes } from "@sylo/edge/src/test-image-engine.ts";
import { stillWebp, webpChunks, webpSize } from "@sylo/loop/feed-image-check";
import { describe, expect, it } from "vitest";
import { firstFrameOfWebp, isAnimatedWebp } from "./first-frame.ts";

const ascii = (text: string): number[] => [...text].map((char) => char.charCodeAt(0));
const le32 = (value: number): number[] => [value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, value >>> 24];
const riff = (...chunks: readonly (readonly number[])[]): Uint8Array => {
  const body = chunks.flat();
  return Uint8Array.from([...ascii("RIFF"), ...le32(4 + body.length), ...ascii("WEBP"), ...body]);
};

describe("an animated WebP's first frame", () => {
  it("tells an animation from a still", () => {
    expect(isAnimatedWebp(pictureBytes("animatedWebp"))).toBe(true);
    expect(isAnimatedWebp(pictureBytes("webp"))).toBe(false);
  });

  it("comes out as a still WebP of its own, with the frame's place on the canvas", () => {
    const frame = firstFrameOfWebp(pictureBytes("animatedWebp"));
    expect(frame).toMatchObject({ x: 0, y: 0, width: 64, height: 48 });
    const still = frame?.still ?? new Uint8Array(0);
    expect(stillWebp(still)).toBeDefined();
    expect(webpSize(still)).toEqual({ width: 64, height: 48 });
    expect(webpChunks(still)).not.toContain("ANMF");
  });

  it("is smaller than the animation it came from, as the others are left behind", () => {
    const whole = pictureBytes("animatedWebp");
    expect(firstFrameOfWebp(whole)?.still.length).toBeLessThan(whole.length);
  });

  it("gives nothing for a file that holds no frame whole", () => {
    const frame = (size: number, rest: readonly number[]): number[] => [...ascii("ANMF"), ...le32(size), ...rest];
    expect(firstFrameOfWebp(riff(frame(200, [1, 2, 3])))).toBeUndefined();
    expect(firstFrameOfWebp(riff(frame(4, [1, 2, 3, 4])))).toBeUndefined();
    expect(firstFrameOfWebp(riff([...ascii("ANIM"), ...le32(6), 0, 0, 0, 0, 0, 0]))).toBeUndefined();
    expect(firstFrameOfWebp(riff())).toBeUndefined();
  });

  it("isn't fooled by a size past the RIFF's end", () => {
    const bytes = pictureBytes("animatedWebp").slice();
    bytes.set(le32(0xffffffff), 4);
    const whole = firstFrameOfWebp(bytes);
    expect(whole?.width).toBe(64);
    expect(firstFrameOfWebp(bytes.subarray(0, 40))).toBeUndefined();
  });
});
