import { describe, expect, test } from "vitest";
import { encodeMulawSample, MULAW_SILENCE } from "./mulaw.ts";
import { wavDurationMs, wavFromMulaw, wavFromPcm16 } from "./wav.ts";

const text = (bytes: Uint8Array, at: number): string => String.fromCharCode(...bytes.subarray(at, at + 4));

describe("the WAV builder", () => {
  test("writes the RIFF header for 16-bit PCM", () => {
    const wav = wavFromPcm16(Int16Array.from([1, -1, 300, -300]), { channels: 2, sampleRate: 8000 });
    const view = new DataView(wav.buffer);
    expect(wav).toHaveLength(44 + 8);
    expect(text(wav, 0)).toBe("RIFF");
    expect(view.getUint32(4, true)).toBe(36 + 8);
    expect(text(wav, 8)).toBe("WAVE");
    expect(text(wav, 12)).toBe("fmt ");
    expect(view.getUint32(16, true)).toBe(16);
    expect(view.getUint16(20, true)).toBe(1);
    expect(view.getUint16(22, true)).toBe(2);
    expect(view.getUint32(24, true)).toBe(8000);
    expect(view.getUint32(28, true)).toBe(32_000);
    expect(view.getUint16(32, true)).toBe(4);
    expect(view.getUint16(34, true)).toBe(16);
    expect(text(wav, 36)).toBe("data");
    expect(view.getUint32(40, true)).toBe(8);
    expect([view.getInt16(44, true), view.getInt16(46, true), view.getInt16(48, true), view.getInt16(50, true)]).toEqual([1, -1, 300, -300]);
  });

  test("decodes stereo µ-law into it", () => {
    const wav = wavFromMulaw(Uint8Array.from([MULAW_SILENCE, encodeMulawSample(32_767)]), { channels: 2, sampleRate: 8000 });
    const view = new DataView(wav.buffer);
    expect(view.getInt16(44, true)).toBe(0);
    expect(view.getInt16(46, true)).toBe(32_124);
  });

  test("reads back its length in ms", () => {
    const second = wavFromMulaw(new Uint8Array(16_000), { channels: 2, sampleRate: 8000 });
    expect(wavDurationMs(second)).toBe(1000);
    expect(wavDurationMs(new Uint8Array(10))).toBeUndefined();
    expect(wavDurationMs(new Uint8Array(44))).toBeUndefined();
  });
});
