import { describe, expect, test } from "vitest";
import { decodeMulawSample, encodeMulawSample } from "./mulaw.ts";
import { UPSAMPLE_FACTOR, Upsampler } from "./upsample.ts";

function samples(pcm: Uint8Array): number[] {
  const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  return Array.from({ length: pcm.length / 2 }, (_, index) => view.getInt16(index * 2, true));
}

describe("upsampling to 48 kHz", () => {
  test("makes six stereo frames of s16le from each 8 kHz frame", () => {
    const out = new Upsampler().push(new Uint8Array([0xff, 0xff, 0xff, 0xff]));
    expect(out).toHaveLength(2 * UPSAMPLE_FACTOR * 4);
    expect(samples(out).every((each) => each === 0)).toBe(true);
  });

  test("ramps on a straight line from the previous sample, per channel", () => {
    const high = encodeMulawSample(6000);
    const level = decodeMulawSample(high);
    const out = samples(new Upsampler().push(new Uint8Array([high, 0xff])));
    const left = out.filter((_, index) => index % 2 === 0);
    const right = out.filter((_, index) => index % 2 === 1);
    expect(left).toEqual([1, 2, 3, 4, 5, 6].map((step) => Math.round((level * step) / 6)));
    expect(right).toEqual([0, 0, 0, 0, 0, 0]);
  });

  test("joins frames across calls without a jump", () => {
    const high = encodeMulawSample(6000);
    const level = decodeMulawSample(high);
    const upsampler = new Upsampler();
    upsampler.push(new Uint8Array([high, high]));
    const next = samples(upsampler.push(new Uint8Array([high, high])));
    expect(next.every((each) => each === level)).toBe(true);
  });

  test("drops a trailing odd byte", () => {
    expect(new Upsampler().push(new Uint8Array(3))).toHaveLength(UPSAMPLE_FACTOR * 4);
  });
});
