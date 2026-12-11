import { wavFromPcm16 } from "@sylo/call/wav";
import { describe, expect, test } from "vitest";

import { wavePeaks } from "./wave";

/** One second per entry, 8 kHz stereo: `[left, right]` amplitudes held for the whole second. */
function wav(seconds: readonly (readonly [number, number])[]): Uint8Array {
  const samples = new Int16Array(seconds.length * 8000 * 2);
  seconds.forEach(([l, r], s) => {
    for (let i = 0; i < 8000; i++) {
      samples[(s * 8000 + i) * 2] = l;
      samples[(s * 8000 + i) * 2 + 1] = r;
    }
  });
  return wavFromPcm16(samples, { channels: 2, sampleRate: 8000 });
}

describe("a recording as bars", () => {
  test("says whose side was louder in each slice, the business on the left and your Sylo on the right", () => {
    const bars = wavePeaks(
      wav([
        [12000, 0],
        [0, 12000],
        [12000, 0],
        [0, 12000],
      ]),
      4,
    );
    expect(bars.map((b) => b.who)).toEqual(["them", "sylo", "them", "sylo"]);
    expect(bars.every((b) => b.level > 0.9)).toBe(true);
  });

  test("silence draws as nothing, and the loudest slice is the full bar", () => {
    const bars = wavePeaks(
      wav([
        [0, 0],
        [20000, 0],
        [0, 0],
        [0, 5000],
      ]),
      4,
    );
    expect(bars[0]?.level).toBe(0);
    expect(bars[1]?.level).toBe(1);
    expect(bars[2]?.level).toBe(0);
    // quieter, but a soft talker still draws (the square root lifts it)
    expect(bars[3]?.level).toBeGreaterThan(0.4);
    expect(bars[3]?.level).toBeLessThan(1);
  });

  test("a recording that is silent throughout is all quiet bars, and the hiss under a call is not a voice", () => {
    expect(
      wavePeaks(
        wav([
          [0, 0],
          [0, 0],
        ]),
        3,
      ).every((b) => b.level === 0),
    ).toBe(true);
    const hiss = wavePeaks(
      wav([
        [200, 150],
        [20000, 0],
      ]),
      2,
    );
    expect(hiss[0]?.level).toBe(0);
    expect(hiss[1]?.level).toBe(1);
  });

  test("no bars for a file that holds no audio, and the count asked for otherwise", () => {
    expect(wavePeaks(new Uint8Array(10), 8)).toEqual([]);
    expect(wavePeaks(wav([[1000, 1000]]), 0)).toEqual([]);
    expect(
      wavePeaks(
        wav([
          [9000, 0],
          [0, 9000],
          [9000, 0],
        ]),
        7,
      ),
    ).toHaveLength(7);
  });

  test("a file that is not a stereo 16-bit WAV the app wrote draws no bars", () => {
    const good = wav([[12000, 0]]);
    expect(wavePeaks(good, 4)).toHaveLength(4);
    const notRiff = good.slice();
    notRiff[0] = 0x58;
    expect(wavePeaks(notRiff, 4)).toEqual([]);
    const notWave = good.slice();
    notWave[8] = 0x58;
    expect(wavePeaks(notWave, 4)).toEqual([]);
    const noData = good.slice();
    noData[36] = 0x58;
    expect(wavePeaks(noData, 4)).toEqual([]);
    const mono = wavFromPcm16(new Int16Array(16000), { channels: 1, sampleRate: 8000 });
    expect(wavePeaks(mono, 4)).toEqual([]);
    expect(wavePeaks(new Uint8Array(200), 4)).toEqual([]);
  });
});
