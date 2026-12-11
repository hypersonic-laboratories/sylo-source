// The call's two directions of audio made into one stereo recording. The line streams both tracks one way to us: `inbound` is what the
// business says (the far end, into the line), `outbound` is what your Sylo says (the line's speech, out to the business). Each `media` event
// carries a track, a timestamp and a chunk of 8 kHz µ-law. The aligner places each chunk by its timestamp on its track's own timeline and
// emits interleaved stereo, the business on the left and your Sylo on the right, as soon as both tracks cover a stretch, or when one track
// has run `LAG_MS` ahead of a silent other (the line may send nothing for a track while it is quiet). A missing stretch is silence; a chunk
// for time already emitted is dropped. Whether the tracks arrive separately and how the timestamps count is the key spike's to confirm: a
// chunk without a timestamp is placed right after its track's last one.

import { decodeBase64url } from "@sylo/protocol/base64url";
import { MULAW_SILENCE } from "./mulaw.ts";

/** Samples a second on the phone network. */
export const SAMPLE_RATE = 8000;
/** How far one track may run ahead of the other before the other's stretch is taken as silence. */
export const LAG_MS = 200;
const LAG_SAMPLES = (LAG_MS * SAMPLE_RATE) / 1000;

export type Track = "inbound" | "outbound";

/** One `media` event of the line's stream, read. */
export interface MediaChunk {
  readonly track: Track;
  /** Ms since the stream began, when the event said. */
  readonly timestamp?: number;
  readonly audio: Uint8Array;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Standard base64 (with `+`, `/` and padding), as the line sends audio, through the base64url decoder. */
export function decodeBase64(text: string): Uint8Array | undefined {
  return decodeBase64url(
    text
      .replace(/\+/gu, "-")
      .replace(/\//gu, "_")
      .replace(/={1,2}$/u, ""),
  );
}

/** Reads a parsed stream message as a media chunk; anything else (`start`, `stop`, a mark, a malformed event) is undefined. */
export function readMediaEvent(message: unknown): MediaChunk | undefined {
  if (!isRecord(message) || message.event !== "media" || !isRecord(message.media)) {
    return undefined;
  }
  const { track, timestamp, payload } = message.media;
  if ((track !== "inbound" && track !== "outbound") || typeof payload !== "string") {
    return undefined;
  }
  const audio = decodeBase64(payload);
  if (audio === undefined || audio.length === 0) {
    return undefined;
  }
  const ms = typeof timestamp === "string" || typeof timestamp === "number" ? Number(timestamp) : Number.NaN;
  return Number.isFinite(ms) && ms >= 0 ? { track, timestamp: ms, audio } : { track, audio };
}

interface Placed {
  readonly start: number;
  readonly audio: Uint8Array;
}

/** Aligns the two tracks into interleaved stereo µ-law (see the file's comment). Holds at most the lag's worth of audio beyond what it emitted. */
export class TrackAligner {
  #cursor = 0;
  readonly #chunks: Record<Track, Placed[]> = { inbound: [], outbound: [] };
  readonly #ends: Record<Track, number> = { inbound: 0, outbound: 0 };

  /** Samples emitted so far, per channel: the recording's length at 8 kHz. */
  get emitted(): number {
    return this.#cursor;
  }

  push(chunk: MediaChunk): void {
    const start = chunk.timestamp === undefined ? this.#ends[chunk.track] : Math.round((chunk.timestamp * SAMPLE_RATE) / 1000);
    const end = start + chunk.audio.length;
    if (end <= this.#cursor) {
      return;
    }
    const audio = start < this.#cursor ? chunk.audio.subarray(this.#cursor - start) : chunk.audio;
    this.#chunks[chunk.track].push({ start: Math.max(start, this.#cursor), audio });
    this.#ends[chunk.track] = Math.max(this.#ends[chunk.track], end);
  }

  /** The stereo audio ready now: up to where both tracks reach, or where the one ahead is past the lag. */
  drain(): Uint8Array {
    const { inbound, outbound } = this.#ends;
    return this.#emit(Math.max(Math.min(inbound, outbound), Math.max(inbound, outbound) - LAG_SAMPLES));
  }

  /** Everything held, the shorter track padded with silence: at the end of the stream, or before a part is closed. */
  drainAll(): Uint8Array {
    return this.#emit(Math.max(this.#ends.inbound, this.#ends.outbound));
  }

  // Both tracks from the cursor up to `ready`, interleaved.
  #emit(ready: number): Uint8Array {
    if (ready <= this.#cursor) {
      return new Uint8Array(0);
    }
    const left = this.#take("inbound", ready);
    const right = this.#take("outbound", ready);
    const out = new Uint8Array(left.length * 2);
    for (let index = 0; index < left.length; index++) {
      out[index * 2] = left[index] ?? MULAW_SILENCE;
      out[index * 2 + 1] = right[index] ?? MULAW_SILENCE;
    }
    this.#cursor = ready;
    return out;
  }

  // One track's samples from the cursor up to `until`, silence where nothing came; chunks used up are let go.
  #take(track: Track, until: number): Uint8Array {
    const out = new Uint8Array(until - this.#cursor).fill(MULAW_SILENCE);
    const kept: Placed[] = [];
    for (const chunk of this.#chunks[track]) {
      const from = Math.max(chunk.start, this.#cursor);
      const to = Math.min(chunk.start + chunk.audio.length, until);
      if (to > from) {
        out.set(chunk.audio.subarray(from - chunk.start, to - chunk.start), from - this.#cursor);
      }
      if (chunk.start + chunk.audio.length > until) {
        kept.push(chunk);
      }
    }
    this.#chunks[track] = kept;
    return out;
  }
}
