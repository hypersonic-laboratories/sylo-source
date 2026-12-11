import { describe, expect, test } from "vitest";
import {
  audioMs,
  BYTES_PER_SECOND,
  callTime,
  lineAtPosition,
  type PartPlace,
  playbackGaps,
  playbackPosition,
  playbackWav,
  positionOfLine,
  recordingIndex,
  SEGMENT_BYTES,
  Segmenter,
  stretchAt,
} from "./recording.ts";
import type { CallLine } from "./transcript.ts";
import { wavDurationMs } from "./wav.ts";

const part = (id: string, offsetMs: number, lengthMs: number): PartPlace => ({ id, offsetMs, lengthMs });
const stereo = (ms: number, value: number): Uint8Array => new Uint8Array((ms / 1000) * BYTES_PER_SECOND).fill(value);

describe("segments", () => {
  test("are 5 seconds of stereo µ-law, 80,000 bytes, numbered from 0", () => {
    expect(SEGMENT_BYTES).toBe(80_000);
    const segmenter = new Segmenter();
    expect(segmenter.push(new Uint8Array(50_000))).toEqual([]);
    const out = segmenter.push(new Uint8Array(120_000).fill(1));
    expect(out.map((segment) => [segment.index, segment.audio.length])).toEqual([
      [0, 80_000],
      [1, 80_000],
    ]);
    expect(segmenter.flush()).toMatchObject({ index: 2, audio: { length: 10_000 } });
    expect(segmenter.flush()).toBeUndefined();
    expect(segmenter.count).toBe(3);
  });

  test("keep the audio's order across pushes", () => {
    const segmenter = new Segmenter();
    segmenter.push(new Uint8Array(SEGMENT_BYTES - 1).fill(7));
    const [segment] = segmenter.push(Uint8Array.from([8, 9]));
    expect(segment?.audio[SEGMENT_BYTES - 2]).toBe(7);
    expect(segment?.audio[SEGMENT_BYTES - 1]).toBe(8);
    expect(segmenter.flush()?.audio).toEqual(Uint8Array.from([9]));
  });

  test("measure their audio in ms", () => {
    expect(audioMs(SEGMENT_BYTES)).toBe(5000);
    expect(audioMs(16)).toBe(1);
  });
});

describe("the recording's index", () => {
  test("places parts on the call's timeline with the gaps between them", () => {
    const index = recordingIndex([part("b", 64_000, 30_000), part("a", 400, 60_000)]);
    expect(index.startMs).toBe(400);
    expect(index.endMs).toBe(94_000);
    expect(index.stretches.map((stretch) => [stretch.kind, stretch.from, stretch.to])).toEqual([
      ["audio", 400, 60_400],
      ["gap", 60_400, 64_000],
      ["audio", 64_000, 94_000],
    ]);
    expect(stretchAt(index, 62_000)?.kind).toBe("gap");
    expect(stretchAt(index, 70_000)).toMatchObject({ kind: "audio", part: { id: "b" } });
    expect(stretchAt(index, 100_000)).toBeUndefined();
  });

  test("cuts a part that runs past the next one's start, and leaves out empty parts", () => {
    const index = recordingIndex([part("a", 0, 10_000), part("b", 8000, 5000), part("c", 20_000, 0)]);
    expect(index.stretches.map((stretch) => [stretch.kind, stretch.from, stretch.to])).toEqual([
      ["audio", 0, 8000],
      ["audio", 8000, 13_000],
    ]);
  });

  test("is empty for no parts", () => {
    expect(recordingIndex([])).toEqual({ startMs: 0, endMs: 0, stretches: [] });
  });
});

describe("playback", () => {
  test("builds one WAV with silence in each gap, from the first part's start", () => {
    const { wav, index } = playbackWav([
      { place: part("a", 1000, 2000), audio: stereo(2000, 0x11) },
      { place: part("b", 4000, 1000), audio: stereo(1000, 0x22) },
    ]);
    expect(wavDurationMs(wav)).toBe(4000);
    expect(index.startMs).toBe(1000);
    const view = new DataView(wav.buffer);
    const sampleAt = (ms: number): number => view.getInt16(44 + ((ms * 8000) / 1000) * 4, true);
    expect(sampleAt(500)).not.toBe(0);
    expect(sampleAt(2500)).toBe(0);
    expect(sampleAt(3500)).not.toBe(0);
    expect(sampleAt(500)).not.toBe(sampleAt(3500));
  });

  test("pads a part shorter than its stated length with silence", () => {
    const { wav } = playbackWav([{ place: part("a", 0, 2000), audio: stereo(1000, 0x11) }]);
    expect(wavDurationMs(wav)).toBe(2000);
    const view = new DataView(wav.buffer);
    expect(view.getInt16(44 + 8000 * 4 + 400, true)).toBe(0);
  });

  test("maps the call's timeline to playback positions and back", () => {
    const index = recordingIndex([part("a", 1000, 2000), part("b", 4000, 1000)]);
    expect(playbackPosition(index, 1500)).toBe(500);
    expect(playbackPosition(index, 0)).toBe(0);
    expect(playbackPosition(index, 99_000)).toBe(4000);
    expect(callTime(index, 500)).toBe(1500);
    expect(playbackGaps(index)).toEqual([{ from: 2000, to: 3000 }]);
  });
});

describe("the scrubber and the lines", () => {
  const line = (id: number, at: number, kind: CallLine["kind"] = "said"): CallLine => ({ id, at, kind, speaker: "them", text: `l${id}`, final: true });
  const lines = [line(1, 1000), line(2, 2500, "filler"), line(3, 3200), line(4, 4100, "note"), line(5, 4600)];
  const index = recordingIndex([part("a", 1000, 5000)]);

  test("highlight the line being said at the position", () => {
    expect(lineAtPosition(lines, index, 0)?.id).toBe(1);
    expect(lineAtPosition(lines, index, 1999)?.id).toBe(1);
    expect(lineAtPosition(lines, index, 2200)?.id).toBe(3);
    expect(lineAtPosition(lines, index, 3150)?.id).toBe(4);
    expect(lineAtPosition(lines, index, 4999)?.id).toBe(5);
  });

  test("seek to a line tapped", () => {
    expect(positionOfLine(index, line(3, 3200))).toBe(2200);
    expect(positionOfLine(index, line(0, 200))).toBe(0);
  });

  test("show nothing before the first line", () => {
    expect(lineAtPosition([line(1, 2000)], index, 500)).toBeUndefined();
  });
});
