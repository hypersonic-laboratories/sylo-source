import { wavDurationMs } from "@sylo/call/wav";
import type { RecordLine } from "@sylo/protocol/client/call";
import { describe, expect, test } from "vitest";

import type { PlayedPart } from "../../core/calls/recording";
import { buildPlayback, callClockAt, lineAt, seekFor, seekFraction, skipTarget } from "./sync";

const BYTES_PER_MS = 16;

const part = (id: string, offsetMs: number, lengthMs: number, fill = 0x10, problem?: PlayedPart["problem"]): PlayedPart => ({
  place: { id, offsetMs, lengthMs },
  audio: problem === undefined ? new Uint8Array(lengthMs * BYTES_PER_MS).fill(fill) : new Uint8Array(),
  ...(problem === undefined ? {} : { problem }),
});

const line = (id: number, at: number, more: Partial<RecordLine> = {}): RecordLine => ({ id, speaker: "them", kind: "said", text: `Line ${id}`, at, ...more });

describe("the recording and its transcript on one clock", () => {
  test("builds one WAV from the parts, silence in the gap, and draws the gap as a break", () => {
    const playback = buildPlayback([part("a", 0, 4000), part("b", 6000, 4000)]);
    expect(playback.durationMs).toBe(10_000);
    expect(wavDurationMs(playback.wav)).toBe(10_000);
    expect(playback.breaks).toEqual([{ from: 0.4, to: 0.6 }]);
    // the gap is silence: µ-law 0xff decodes to 0 in the WAV's 16-bit samples
    const view = new DataView(playback.wav.buffer);
    const gapSample = 44 + Math.round(5000 * 8) * 4;
    expect(view.getInt16(gapSample, true)).toBe(0);
    expect(view.getInt16(44 + 1000 * 4, true)).not.toBe(0);
  });

  test("a part that didn't open plays as silence and is a break too, merged with a gap beside it", () => {
    const playback = buildPlayback([part("a", 0, 4000), part("b", 5000, 3000, 0x10, "unopened"), part("c", 8000, 2000)]);
    expect(playback.durationMs).toBe(10_000);
    expect(playback.breaks).toEqual([{ from: 0.4, to: 0.8 }]);
  });

  test("a recording that starts after the answer starts its playback there", () => {
    const playback = buildPlayback([part("a", 3000, 2000)]);
    expect(playback.durationMs).toBe(2000);
    expect(callClockAt(playback, 500)).toBe(3500);
    expect(seekFor(playback, { at: 1000 })).toBe(0);
    expect(seekFor(playback, { at: 4200 })).toBe(1200);
    expect(seekFor(playback, { at: 99_000 })).toBe(2000);
  });

  test("lights the last line said, pressed or noted by the position, never a filler or a gap", () => {
    const playback = buildPlayback([part("a", 0, 20_000)]);
    const lines = [
      line(1, 1000),
      line(2, 4000, { speaker: "sylo", kind: "filler", text: "One moment." }),
      line(3, 6000, { speaker: "you", kind: "note", text: "Ask about saltwater" }),
      line(4, 9000, { speaker: "sylo", kind: "gap", text: undefined, lengthMs: 2000 }),
      line(5, 12_000, { speaker: "sylo", kind: "press", text: "2" }),
    ];
    expect(lineAt(playback, lines, 500)).toBeUndefined();
    expect(lineAt(playback, lines, 4500)).toBe(1);
    expect(lineAt(playback, lines, 9500)).toBe(3);
    expect(lineAt(playback, lines, 15_000)).toBe(5);
  });

  test("a seek into a break lands at its far side", () => {
    const playback = buildPlayback([part("a", 0, 4000), part("b", 6000, 4000)]);
    expect(seekFraction(playback, 0.5)).toBe(0.6);
    expect(seekFraction(playback, 0.2)).toBe(0.2);
    expect(seekFraction(playback, 1.4)).toBe(1);
  });

  test("a skip never lands inside a break: forward goes to its end, back to its start, and both stay within the recording", () => {
    const playback = buildPlayback([part("a", 0, 4000), part("b", 6000, 4000)]);
    const { durationMs } = playback;
    expect(durationMs).toBe(10_000);
    // 3 s in, 1.5 s on is 4.5 s: inside the break (4 to 6 s)
    expect(skipTarget(playback, 3000, 1500)).toBe(6000);
    expect(skipTarget(playback, 8000, -3000)).toBe(4000);
    expect(skipTarget(playback, 1000, 1000)).toBe(2000);
    expect(skipTarget(playback, 9000, 10_000)).toBe(10_000);
    expect(skipTarget(playback, 2000, -10_000)).toBe(0);
  });
});
