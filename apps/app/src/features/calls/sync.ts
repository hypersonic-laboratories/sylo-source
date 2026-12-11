/**
 * A kept call's recording and its transcript, moving together (client protocol, rule 712): the WAV built on this device from the opened parts,
 * with silence wherever the stream was lost or a part didn't open, and the scrubber and the lines on one clock, since a line's `at` and a part's
 * `offsetMs` are both milliseconds from the answer. Pure: the shared builder in `@sylo/call/recording` lays the parts out, and this says what
 * the player and the transcript show.
 *
 *   const playback = buildPlayback(opened.parts)        // the WAV, how long it runs, and the breaks to draw
 *   lineAt(playback, lines, positionMs)                 // the line lit while it plays
 *   seekFor(playback, line)                             // where a tap on a line takes the player
 */
import { callTime, lineAtPosition, playbackGaps, playbackPosition, playbackWav, type RecordingIndex } from "@sylo/call/recording";
import type { RecordLine } from "@sylo/protocol/client/call";

import type { PlayedPart } from "@/core/calls/recording";

import { heldLine } from "./history";

/** A break on the scrubber, as fractions of the whole: where the stream was lost, a part didn't open, or both. */
export interface ScrubberBreak {
  readonly from: number;
  readonly to: number;
}

export interface Playback {
  /** A 16-bit stereo WAV at 8 kHz, the business on the left and your Sylo on the right. */
  readonly wav: Uint8Array;
  readonly durationMs: number;
  readonly index: RecordingIndex;
  /** The breaks to draw on the scrubber, in order. */
  readonly breaks: readonly ScrubberBreak[];
}

/** The playback of a recording's parts: every part the record names, each at its place, silence in each gap and for each part not opened. */
export function buildPlayback(parts: readonly PlayedPart[]): Playback {
  const { wav, index } = playbackWav(parts.map((part) => ({ place: part.place, audio: part.audio })));
  const durationMs = Math.max(0, index.endMs - index.startMs);
  const fraction = (ms: number) => (durationMs === 0 ? 0 : Math.min(1, Math.max(0, ms / durationMs)));
  const gaps = playbackGaps(index).map((gap) => ({ from: gap.from, to: gap.to }));
  const unopened = parts
    .filter((part) => part.problem !== undefined)
    .map((part) => ({ from: playbackPosition(index, part.place.offsetMs), to: playbackPosition(index, part.place.offsetMs + part.place.lengthMs) }));
  const breaks = mergeBreaks([...gaps, ...unopened])
    .map((gap) => ({ from: fraction(gap.from), to: fraction(gap.to) }))
    .filter((gap) => gap.to > gap.from);
  return { wav, durationMs, index, breaks };
}

function mergeBreaks(spans: readonly { from: number; to: number }[]): { from: number; to: number }[] {
  const sorted = [...spans].sort((a, b) => a.from - b.from);
  const out: { from: number; to: number }[] = [];
  for (const span of sorted) {
    const last = out.at(-1);
    if (last !== undefined && span.from <= last.to) last.to = Math.max(last.to, span.to);
    else out.push({ ...span });
  }
  return out;
}

/** The id of the line lit at `positionMs` of the playback: the last said, pressed or noted at or before it; undefined before the first. */
export function lineAt(playback: Pick<Playback, "index">, lines: readonly RecordLine[], positionMs: number): number | undefined {
  return lineAtPosition(lines.map(heldLine).map(withText), playback.index, positionMs)?.id;
}

/** Where the player goes for a line tapped in the transcript: the line's time on the call, as a position in the playback. */
export function seekFor(playback: Pick<Playback, "index" | "durationMs">, line: Pick<RecordLine, "at">): number {
  return Math.min(playback.durationMs, playbackPosition(playback.index, line.at));
}

/** Where on the call (ms from the answer) a playback position is: what the clock beside the scrubber reads. */
export function callClockAt(playback: Pick<Playback, "index">, positionMs: number): number {
  return callTime(playback.index, positionMs);
}

/**
 * The clock beside the player, on the call's own time (the one the transcript's lines carry), against the call's one length: where on the call
 * the position is, and how long the call ran. The recording may start after the answer or end before the hang-up, so its own length is never
 * the one shown; a call whose length wasn't kept falls back to where its recording ends.
 */
export function playerClock(
  playback: Pick<Playback, "index" | "durationMs">,
  positionMs: number,
  lengthMs: number,
): { readonly at: number; readonly total: number } {
  const total = lengthMs > 0 ? lengthMs : callTime(playback.index, playback.durationMs);
  return { at: Math.min(total, callTime(playback.index, positionMs)), total };
}

/** A scrubber's fraction from where it was touched along its width, kept off the breaks' far side: a seek into a gap lands at its end. */
export function seekFraction(playback: Pick<Playback, "breaks">, fraction: number): number {
  const at = Math.min(1, Math.max(0, fraction));
  const inBreak = playback.breaks.find((gap) => at > gap.from && at < gap.to);
  return inBreak === undefined ? at : inBreak.to;
}

/**
 * Where a skip of `byMs` from a position lands (the player's back and forward 10 seconds): within the recording, and never inside a break, where
 * only silence plays. A skip forward that falls in one lands at its end; a skip back, at its start (so it still goes back).
 */
export function skipTarget(playback: Pick<Playback, "breaks" | "durationMs">, positionMs: number, byMs: number): number {
  const { durationMs } = playback;
  if (durationMs <= 0) return 0;
  const at = Math.min(durationMs, Math.max(0, positionMs + byMs));
  const fraction = at / durationMs;
  const inBreak = playback.breaks.find((gap) => fraction > gap.from && fraction < gap.to);
  if (inBreak === undefined) return at;
  return (byMs < 0 ? inBreak.from : inBreak.to) * durationMs;
}

// the shared index reads a line's text as a string; a gap's is none
function withText(line: ReturnType<typeof heldLine>) {
  return { ...line, text: line.text ?? "" };
}
