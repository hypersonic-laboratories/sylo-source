import { describe, expect, test } from "vitest";
import { decodeMulaw, decodeMulawSample, encodeMulaw, encodeMulawSample, MULAW_SILENCE } from "./mulaw.ts";

describe("µ-law", () => {
  test("decodes the standard's fixed points", () => {
    expect(decodeMulawSample(MULAW_SILENCE)).toBe(0);
    expect(decodeMulawSample(0x7f)).toBe(0);
    expect(decodeMulawSample(0x80)).toBe(32_124);
    expect(decodeMulawSample(0x00)).toBe(-32_124);
    expect(decodeMulawSample(0xfe)).toBe(8);
    expect(decodeMulawSample(0x7e)).toBe(-8);
  });

  test("encodes silence, the extremes and the sign as the standard does", () => {
    expect(encodeMulawSample(0)).toBe(MULAW_SILENCE);
    expect(encodeMulawSample(32_767)).toBe(0x80);
    expect(encodeMulawSample(-32_768)).toBe(0x00);
    expect(encodeMulawSample(100) & 0x80).toBe(0x80);
    expect(encodeMulawSample(-100) & 0x80).toBe(0);
  });

  test("round-trips every byte but negative zero, which encodes as silence", () => {
    for (let byte = 0; byte < 256; byte++) {
      expect(encodeMulawSample(decodeMulawSample(byte))).toBe(byte === 0x7f ? MULAW_SILENCE : byte);
    }
  });

  test("keeps a sample within its segment's step when encoded and decoded", () => {
    for (let sample = -32_000; sample <= 32_000; sample += 97) {
      const back = decodeMulawSample(encodeMulawSample(sample));
      // The step doubles each segment; the largest is 1,024, so the error is at most half that plus the bias' rounding.
      expect(Math.abs(back - sample)).toBeLessThanOrEqual(Math.max(8, Math.abs(sample) / 16));
    }
  });

  test("converts whole buffers in order", () => {
    const samples = Int16Array.from([0, 1000, -1000, 32_000]);
    const bytes = encodeMulaw(samples);
    expect(bytes).toHaveLength(4);
    expect(decodeMulaw(bytes)[0]).toBe(0);
    expect(Array.from(decodeMulaw(bytes), (each) => Math.sign(each))).toEqual([0, 1, -1, 1]);
  });
});
