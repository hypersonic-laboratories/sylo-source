/**
 * The clips of voice messages, held in memory only: asked of your Sylo the first time one is played, kept for the next play, and let go when
 * the app is. Nothing is written to disk; a cache that outgrew MAX_HELD lets its oldest clip go (it is asked for again if played again).
 *
 *   const clips = new ClipStore(ports);
 *   const { bytes, format } = await clips.get(clipId);   // rejects with a ClipMissing
 *   clips.hear(event);                                    // each voice event of the chat's `onVoice`
 *
 * A clip put here under an id of the app's own (a take recorded in the sample-data build) is played the same way and never asked for.
 */
import type { VoiceFormat } from "@sylo/protocol/client/voice";

import type { VoiceEvent } from "@/core/chat/store";

/** The most bytes of clips held at once. */
export const MAX_HELD = 16 * 1024 * 1024;
/** How long a clip may take to come before it is called missing. */
export const CLIP_WAIT_MS = 30_000;

export type Clip = { readonly bytes: Uint8Array; readonly format: VoiceFormat };

/** Why a clip is not coming: your Sylo has none, nothing could ask, or the answer never came. */
export class ClipMissing extends Error {
  readonly reason: "gone" | "offline" | "late";
  constructor(reason: "gone" | "offline" | "late") {
    super(reason);
    this.name = "ClipMissing";
    this.reason = reason;
  }
}

export type ClipPorts = {
  /** Asks your Sylo for a clip; the request's id, or undefined when nothing could ask. */
  ask(clip: string): string | undefined;
};

type Waiting = {
  readonly clip: string;
  readonly settle: Array<{ ok: (clip: Clip) => void; no: (error: ClipMissing) => void }>;
  timer: ReturnType<typeof setTimeout>;
};

export class ClipStore {
  readonly #ports: ClipPorts;
  readonly #held = new Map<string, Clip>();
  #size = 0;
  readonly #waiting = new Map<string, Waiting>();
  readonly #byRequest = new Map<string, string>();

  constructor(ports: ClipPorts) {
    this.#ports = ports;
  }

  /** Whether the clip is in hand: playing it needs no asking. */
  has(clip: string): boolean {
    return this.#held.has(clip);
  }

  /** Keeps a clip under an id. */
  put(clip: string, data: Clip): void {
    this.#drop(clip);
    this.#held.set(clip, data);
    this.#size += data.bytes.length;
    while (this.#size > MAX_HELD && this.#held.size > 1) {
      const oldest = this.#held.keys().next().value;
      if (oldest === undefined || oldest === clip) break;
      this.#drop(oldest);
    }
  }

  /** The clip, from memory or from your Sylo. */
  get(clip: string): Promise<Clip> {
    const held = this.#held.get(clip);
    if (held !== undefined) {
      // used last: it is the one to keep longest
      this.#held.delete(clip);
      this.#held.set(clip, held);
      return Promise.resolve(held);
    }
    return new Promise((ok, no) => {
      const waiting = this.#waiting.get(clip);
      if (waiting !== undefined) {
        waiting.settle.push({ ok, no });
        return;
      }
      const requestId = this.#ports.ask(clip);
      if (requestId === undefined) {
        no(new ClipMissing("offline"));
        return;
      }
      const timer = setTimeout(() => this.#fail(clip, "late"), CLIP_WAIT_MS);
      this.#waiting.set(clip, { clip, settle: [{ ok, no }], timer });
      this.#byRequest.set(requestId, clip);
    });
  }

  /** What your Sylo says of a clip asked for. */
  hear(event: VoiceEvent): void {
    if (event.kind === "voice_clip") {
      const clip = this.#byRequest.get(event.requestId);
      if (clip === undefined) return;
      const data = { bytes: event.bytes, format: event.format };
      this.put(clip, data);
      this.#finish(clip, (each) => each.ok(data));
    } else if (event.kind === "voice_clip_missing") {
      const clip = this.#byRequest.get(event.requestId);
      if (clip !== undefined) this.#fail(clip, event.code === "offline" ? "offline" : "gone");
    }
  }

  /** Lets everything go, and fails what is waiting: the chat was let go. */
  reset(): void {
    for (const clip of [...this.#waiting.keys()]) this.#fail(clip, "offline");
    this.#held.clear();
    this.#size = 0;
  }

  #drop(clip: string): void {
    const had = this.#held.get(clip);
    if (had !== undefined) this.#size -= had.bytes.length;
    this.#held.delete(clip);
  }

  #fail(clip: string, reason: ClipMissing["reason"]): void {
    this.#finish(clip, (each) => each.no(new ClipMissing(reason)));
  }

  #finish(clip: string, tell: (each: Waiting["settle"][number]) => void): void {
    const waiting = this.#waiting.get(clip);
    if (waiting === undefined) return;
    clearTimeout(waiting.timer);
    this.#waiting.delete(clip);
    for (const [requestId, id] of this.#byRequest) if (id === clip) this.#byRequest.delete(requestId);
    for (const each of waiting.settle) tell(each);
  }
}
