// A call's recording, in parts. The recording is cut into sealed 5-second segments as it arrives, each part's segments under one key of its
// own. A part ends when it is full (`PART_SEGMENTS`), and the next follows with no gap, or when the stream does: at the hang-up, or when a deploy
// or restart drops the stream, after which a new part with a new key starts when the stream comes back. So a recording is one or more parts on the call's timeline, with a gap of a few seconds between two
// parts wherever the stream was lost.
//
// Here: cutting the stereo audio into segments (`Segmenter`), the index of a recording's parts on the call's timeline, and playback, where the
// app builds one WAV from the opened parts with silence in each gap, so a position in the WAV is a time in the call and the scrubber and the
// transcript lines (each said at a time from the answer) move together. Sealing and opening are the crypto core's; nothing here holds a key.

import { MULAW_SILENCE } from "./mulaw.ts";
import { SAMPLE_RATE } from "./tracks.ts";
import type { CallLine } from "./transcript.ts";
import { wavFromMulaw } from "./wav.ts";

/** A segment's length: at most this much audio is ever held unsealed. */
export const SEGMENT_MS = 5000;
/** Stereo µ-law at 8 kHz: a byte a sample, two channels. */
export const BYTES_PER_SECOND = SAMPLE_RATE * 2;
export const SEGMENT_BYTES = (SEGMENT_MS / 1000) * BYTES_PER_SECOND;
/**
 * The most segments one part holds, 2 minutes of audio: so a part, and the blob envelope sealed around it, each fit one call of the crypto core
 * (2,162,688 bytes), on your Sylo and on the device that plays it. The next part starts where a full one ends.
 */
export const PART_SEGMENTS = 24;

/** The ms a run of stereo µ-law bytes lasts. */
export function audioMs(bytes: number): number {
  return (Math.floor(bytes / 2) * 1000) / SAMPLE_RATE;
}

/** One segment cut from a part's audio: its index in the part, from 0, and its bytes, for the core to seal. */
export interface Segment {
  readonly index: number;
  readonly audio: Uint8Array;
}

/** Cuts a part's stereo audio into segments of `SEGMENT_BYTES` as it comes; the last, shorter one at `flush`. */
export class Segmenter {
  readonly #held: Uint8Array[] = [];
  #heldBytes = 0;
  #next = 0;

  /** Segments handed out so far. */
  get count(): number {
    return this.#next;
  }

  push(audio: Uint8Array): Segment[] {
    this.#held.push(audio);
    this.#heldBytes += audio.length;
    const out: Segment[] = [];
    while (this.#heldBytes >= SEGMENT_BYTES) {
      out.push({ index: this.#next++, audio: this.#take(SEGMENT_BYTES) });
    }
    return out;
  }

  /** What is left as the last segment, or undefined when nothing is. */
  flush(): Segment | undefined {
    return this.#heldBytes === 0 ? undefined : { index: this.#next++, audio: this.#take(this.#heldBytes) };
  }

  #take(length: number): Uint8Array {
    const out = new Uint8Array(length);
    let at = 0;
    while (at < length) {
      const first = this.#held[0];
      if (first === undefined) {
        break;
      }
      const used = Math.min(first.length, length - at);
      out.set(first.subarray(0, used), at);
      at += used;
      if (used === first.length) {
        this.#held.shift();
      } else {
        this.#held[0] = first.subarray(used);
      }
    }
    this.#heldBytes -= length;
    return out;
  }
}

/** Where one recording part sits on the call's timeline, as the call record names it. */
export interface PartPlace {
  /** The part's id. */
  readonly id: string;
  /** Its start, in ms from the call's answer. */
  readonly offsetMs: number;
  /** Its length, ms. */
  readonly lengthMs: number;
}

/** A stretch of the call's timeline: a part's audio, or a gap where the stream was lost. Times in ms from the answer. */
export type Stretch =
  | { readonly kind: "audio"; readonly part: PartPlace; readonly from: number; readonly to: number }
  | { readonly kind: "gap"; readonly from: number; readonly to: number };

export interface RecordingIndex {
  /** Where the recording starts on the call's timeline (its first part's offset): position 0 of the playback. */
  readonly startMs: number;
  /** Where it ends. */
  readonly endMs: number;
  readonly stretches: readonly Stretch[];
}

/**
 * The parts placed on the call's timeline, in order, with the gaps between them. Parts that overlap (a part's stated length running past the
 * next one's start) are cut at the next start, so every time belongs to one stretch. Empty parts are left out.
 */
export function recordingIndex(parts: readonly PartPlace[]): RecordingIndex {
  const sorted = parts.filter((part) => part.lengthMs > 0).sort((a, b) => a.offsetMs - b.offsetMs);
  const stretches: Stretch[] = [];
  let at: number | undefined;
  sorted.forEach((part, index) => {
    const nextStart = sorted[index + 1]?.offsetMs ?? Number.POSITIVE_INFINITY;
    const from = Math.max(part.offsetMs, at ?? part.offsetMs);
    const to = Math.min(part.offsetMs + part.lengthMs, nextStart);
    if (at !== undefined && from > at) {
      stretches.push({ kind: "gap", from: at, to: from });
    }
    if (to > from) {
      stretches.push({ kind: "audio", part, from, to });
      at = to;
    }
  });
  const first = stretches[0];
  return { startMs: first?.from ?? 0, endMs: at ?? 0, stretches };
}

/** The stretch a time on the call's timeline falls in, or undefined outside the recording. */
export function stretchAt(index: RecordingIndex, callMs: number): Stretch | undefined {
  return index.stretches.find((stretch) => callMs >= stretch.from && callMs < stretch.to);
}

/** An opened part: its place and its stereo µ-law audio. */
export interface OpenedPart {
  readonly place: PartPlace;
  readonly audio: Uint8Array;
}

/**
 * The playback WAV (16-bit stereo, 8 kHz) of a recording's opened parts: each part's audio at its place, silence in each gap, from the first
 * part's start. A part's audio past the next part's start is cut there; a part shorter than its stated length is padded with silence.
 */
export function playbackWav(parts: readonly OpenedPart[]): { readonly wav: Uint8Array; readonly index: RecordingIndex } {
  const index = recordingIndex(parts.map((part) => part.place));
  const frames = Math.round(((index.endMs - index.startMs) * SAMPLE_RATE) / 1000);
  const audio = new Uint8Array(frames * 2).fill(MULAW_SILENCE);
  for (const stretch of index.stretches) {
    if (stretch.kind !== "audio") {
      continue;
    }
    const opened = parts.find((part) => part.place.id === stretch.part.id);
    if (opened === undefined) {
      continue;
    }
    const skip = Math.round(((stretch.from - stretch.part.offsetMs) * SAMPLE_RATE) / 1000) * 2;
    const length = Math.round(((stretch.to - stretch.from) * SAMPLE_RATE) / 1000) * 2;
    const target = Math.round(((stretch.from - index.startMs) * SAMPLE_RATE) / 1000) * 2;
    const piece = opened.audio.subarray(skip, skip + length);
    audio.set(piece.subarray(0, Math.max(0, audio.length - target)), target);
  }
  return { wav: wavFromMulaw(audio, { channels: 2, sampleRate: SAMPLE_RATE }), index };
}

/** A time on the call's timeline as a position in the playback, ms; times before the recording start at 0. */
export function playbackPosition(index: RecordingIndex, callMs: number): number {
  return Math.max(0, Math.min(callMs, index.endMs) - index.startMs);
}

/** A position in the playback as a time on the call's timeline, ms. */
export function callTime(index: RecordingIndex, positionMs: number): number {
  return index.startMs + Math.max(0, positionMs);
}

/** The lines a scrubber follows: words said, keys pressed, the person's notes; not fillers or gaps. */
function followed(line: CallLine): boolean {
  return line.kind === "said" || line.kind === "press" || line.kind === "note";
}

/** The line being said at a playback position: the last followed line said at or before it; undefined before the first. */
export function lineAtPosition(lines: readonly CallLine[], index: RecordingIndex, positionMs: number): CallLine | undefined {
  const at = callTime(index, positionMs);
  let current: CallLine | undefined;
  for (const line of lines) {
    if (followed(line) && line.at <= at && (current === undefined || line.at >= current.at)) {
      current = line;
    }
  }
  return current;
}

/** Where the playback seeks for a line tapped in the transcript. */
export function positionOfLine(index: RecordingIndex, line: CallLine): number {
  return playbackPosition(index, line.at);
}

/** The gaps as playback positions, for the scrubber to draw as breaks. */
export function playbackGaps(index: RecordingIndex): { readonly from: number; readonly to: number }[] {
  return index.stretches.filter((stretch) => stretch.kind === "gap").map((gap) => ({ from: gap.from - index.startMs, to: gap.to - index.startMs }));
}
