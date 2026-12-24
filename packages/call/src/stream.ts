// The call's media stream as it arrives, one message at a time: what the call's own object runs for every message the line sends, so it is
// the hot path of a call (about a hundred messages a second, both tracks at 20 ms) and kept to plain work on small buffers. Each message is
// read; a track's audio is placed on the part's timeline and aligned with the other track into stereo (`TrackAligner`); the stereo is cut
// into 5-second segments (`Segmenter`), each sealed at once by the part's sealer, which the crypto core holds; and while someone listens, the
// same stereo is raised to 48 kHz PCM and cut into the media server's packets (`Upsampler`, `packetize`).
//
// One `CallStream` is one unbroken stretch of the recording: one part, or, with `partSegments`, one part after another with no audio lost
// between them. Its timeline starts at the first chunk it hears: the line counts timestamps from the stream's start, so a part opened on a
// stream already running (after the object woke without its part) counts from where it joined. A timestamp that runs behind that start, or
// further ahead of the wall clock than the line could send, is taken as missing and the chunk placed right after its track's last one, so one
// bad timestamp can't make the aligner fill minutes of silence. Past `maxMs` of audio the stretch takes no more.

import { audioMs, Segmenter } from "./recording.ts";
import { packetize } from "./sfu-packet.ts";
import { type MediaChunk, readMediaEvent, SAMPLE_RATE, TrackAligner } from "./tracks.ts";
import { Upsampler } from "./upsample.ts";

/** How far ahead of the wall clock since the part's first chunk a timestamp may run before it is taken as missing. */
export const MAX_AHEAD_MS = 2000;
/** The most audio a stretch takes by default: a call's 15 minutes and one more, as the client protocol's `MAX_CALL_AT` bounds a part's place. */
export const DEFAULT_MAX_MS = 16 * 60_000;
/** How far behind the part's first chunk a timestamp may fall (the other track's first chunk can be a little earlier) and still be placed. */
export const MAX_BEHIND_MS = 1000;

/**
 * The part's sealer: the crypto core's open recording part, which seals each segment under the part's key with its index bound in. Undefined
 * for a segment the recording no longer takes, which is let go.
 */
export interface SegmentSealer {
  seal(audio: Uint8Array): { readonly segment: Uint8Array; readonly index: number } | undefined;
}

/** One sealed segment to store, with how much audio it seals. */
export interface SealedPiece {
  readonly index: number;
  readonly segment: Uint8Array;
  readonly audioBytes: number;
}

/** What a message was, and what it gave: segments to store and listen-in packets to send. */
export interface StreamStep {
  readonly event: "connected" | "start" | "media" | "stop" | "other";
  /** The line's id for the stream, when the message named one. */
  readonly stream?: string;
  readonly sealed: readonly SealedPiece[];
  readonly packets: readonly Uint8Array[];
}

const NONE: readonly never[] = Object.freeze([]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function streamOf(message: Record<string, unknown>): string | undefined {
  const id = message.stream_id;
  return typeof id === "string" && id.length > 0 && id.length <= 128 ? id : undefined;
}

export interface CallStreamOptions {
  /** The part's sealer; without one (a stream kept for listen-in alone) nothing is sealed or kept. */
  readonly sealer?: SegmentSealer;
  /** How many segments the sealer puts in one part before it starts the next, whose indexes count from 0 again; without it, one part takes all. */
  readonly partSegments?: number;
  /** The most audio the stretch takes, ms: the call's cap and a minute, by default. */
  readonly maxMs?: number;
}

/** One stretch's stream: reads each message and gives back what to store and what to send (see the file's comment). */
export class CallStream {
  readonly #sealer: SegmentSealer | undefined;
  readonly #partSegments: number;
  readonly #maxSamples: number;
  readonly #aligner = new TrackAligner();
  readonly #segmenter = new Segmenter();
  #base: number | undefined;
  #firstAt = 0;
  #full: boolean = false;
  /** Stereo bytes taken from the aligner, sealed or held for the next segment. */
  #taken = 0;
  #audioBytes = 0;
  #listening: boolean = false;
  #upsampler = new Upsampler();
  #sequence = 0;
  #timestamp = 0;

  constructor(options: CallStreamOptions = {}) {
    this.#sealer = options.sealer;
    this.#partSegments = options.partSegments ?? Number.POSITIVE_INFINITY;
    this.#maxSamples = Math.floor(((options.maxMs ?? DEFAULT_MAX_MS) * SAMPLE_RATE) / 1000);
  }

  /** Whether the part has heard any audio yet. */
  get started(): boolean {
    return this.#base !== undefined;
  }

  /** The stereo audio sealed so far, ms. */
  get sealedMs(): number {
    return audioMs(this.#audioBytes);
  }

  /** Starts or stops making listen-in packets; a feed started again starts from silence, as a new track. */
  listen(on: boolean): void {
    if (on && !this.#listening) {
      this.#upsampler = new Upsampler();
      this.#sequence = 0;
      this.#timestamp = 0;
    }
    this.#listening = on;
  }

  /** One message of the line's stream, as text, read at `now` (ms since the epoch). Unreadable messages are `other` and change nothing. */
  receive(text: string, now: number): StreamStep {
    let message: unknown;
    try {
      message = JSON.parse(text);
    } catch {
      return { event: "other", sealed: NONE, packets: NONE };
    }
    if (!isRecord(message)) {
      return { event: "other", sealed: NONE, packets: NONE };
    }
    const stream = streamOf(message);
    const withStream = stream === undefined ? {} : { stream };
    switch (message.event) {
      case "media":
        return { event: "media", ...withStream, ...this.#media(message, now) };
      case "start":
      case "stop":
      case "connected":
        return { event: message.event, ...withStream, sealed: NONE, packets: NONE };
      default:
        return { event: "other", ...withStream, sealed: NONE, packets: NONE };
    }
  }

  /** Ends the part: everything held is aligned (the shorter track padded with silence), cut and sealed. Listen-in packets are left unsent. */
  close(): readonly SealedPiece[] {
    const rest = this.#full ? new Uint8Array(0) : this.#aligner.drainAll();
    const sealed = this.#seal(this.#segmenter.push(this.#cap(rest)));
    const last = this.#segmenter.flush();
    return last === undefined ? sealed : [...sealed, ...this.#seal([last])];
  }

  #media(message: Record<string, unknown>, now: number): Pick<StreamStep, "sealed" | "packets"> {
    const chunk = readMediaEvent(message);
    if (chunk === undefined || this.#full) {
      return { sealed: NONE, packets: NONE };
    }
    this.#aligner.push(this.#placed(chunk, now));
    const stereo = this.#cap(this.#aligner.drain());
    if (stereo.length === 0) {
      return { sealed: NONE, packets: NONE };
    }
    const sealed = this.#sealer === undefined ? NONE : this.#seal(this.#segmenter.push(stereo));
    return { sealed, packets: this.#listening ? this.#packets(stereo) : NONE };
  }

  // The chunk on the part's timeline: its timestamp from the part's first, or none when that is out of reach (see the file's comment).
  #placed(chunk: MediaChunk, now: number): MediaChunk {
    if (chunk.timestamp === undefined) {
      return chunk;
    }
    if (this.#base === undefined) {
      this.#base = chunk.timestamp;
      this.#firstAt = now;
    }
    const at = chunk.timestamp - this.#base;
    if (at < -MAX_BEHIND_MS || at > now - this.#firstAt + MAX_AHEAD_MS) {
      return { track: chunk.track, audio: chunk.audio };
    }
    return { track: chunk.track, timestamp: Math.max(0, at), audio: chunk.audio };
  }

  // The stereo up to the part's cap; once it is reached, the part takes no more.
  #cap(stereo: Uint8Array): Uint8Array {
    const room = this.#maxSamples * 2 - this.#taken;
    const out = stereo.length < room ? stereo : stereo.subarray(0, Math.max(0, room));
    this.#taken += out.length;
    this.#full = this.#taken >= this.#maxSamples * 2;
    return out;
  }

  #seal(segments: readonly { readonly index: number; readonly audio: Uint8Array }[]): readonly SealedPiece[] {
    const sealer = this.#sealer;
    if (sealer === undefined || segments.length === 0) {
      return NONE;
    }
    return segments.flatMap((segment) => {
      const sealed = sealer.seal(segment.audio);
      if (sealed === undefined) {
        return [];
      }
      const index = segment.index % this.#partSegments;
      if (sealed.index !== index) {
        throw new Error(`the sealer gave index ${sealed.index} to segment ${index}`);
      }
      this.#audioBytes += segment.audio.length;
      return [{ index, segment: sealed.segment, audioBytes: segment.audio.length }];
    });
  }

  #packets(stereo: Uint8Array): readonly Uint8Array[] {
    const made = packetize(this.#upsampler.push(stereo), this.#sequence, this.#timestamp);
    this.#sequence = made.sequence;
    this.#timestamp = made.timestamp;
    return made.packets;
  }
}
