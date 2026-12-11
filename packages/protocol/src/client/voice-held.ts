// Voice messages as a client holds them (docs/specs/client-protocol/v1.md, rules 521 to 537): the takes this device sent and your Sylo has not
// acknowledged, each kept as the `voice` frames that carry it and sent again after every `welcome` until it is acknowledged or refused, and the
// clips this device asked to play, put back together from their parts. The session owns one and hands it frames; a screen reads the events.
// A take is held here only while it is unacknowledged: nothing of the audio outlives its message.

import { decodeBase64url, encodeBase64url } from "../base64url.ts";
import { encodeClientFrame } from "./codec.ts";
import { TRANSCRIBE_MINOR, VOICE_MINOR, type VoiceAudioFrame, type VoiceFrame, type VoiceResultFrame, type VoiceTextFrame } from "./frames.ts";
import type { ChatEvent } from "./session.ts";
import { joinTake, MAX_VOICE_BYTES, MAX_VOICE_MS, splitTake, type VoiceAudioCode, type VoiceFormat, type VoiceResultCode } from "./voice.ts";

/** A take as the recorder hands it over: the file's bytes, its container, how long it ran and how loud it was at its loudest (0 to 1, when metered). */
export interface VoiceTake {
  readonly bytes: Uint8Array;
  readonly format: VoiceFormat;
  readonly ms: number;
  readonly peak?: number;
}

/** Why a take was not sent at all (rule 523): no connection that takes it, nothing in it, or longer than a take may be. */
export type VoiceProblem = "unsupported" | "empty" | "too_long" | "too_large";

/** What the session tells of voice (`ChatEvent` lists each). */
export type VoiceEvent = Extract<ChatEvent, { readonly kind: "voice_not_sent" | "voice_refused" | "voice_text" | "voice_clip" | "voice_clip_missing" }>;

/** What the session lends its voice: the connection as it stands, ids, and where frames and events go. */
export interface VoiceLink {
  readonly open: () => boolean;
  readonly minor: () => number;
  readonly newId: () => string;
  readonly send: (wire: string) => void;
  readonly tell: (event: VoiceEvent) => void;
  /** Signs a session first where the connection's Sylo needs one for what is sent next. */
  readonly signIfNeeded: () => void;
}

/** How many times a take is sent again at once because your Sylo lost the parts before it (rule 528); then the take is refused as unavailable. */
export const MAX_RESENDS = 3;

interface Sending {
  readonly frames: readonly VoiceFrame[];
  /** `keys`: your Sylo held none when the take arrived, and asked for a session; it goes again once this device signs one (rule 528). */
  waiting: "result" | "keys";
  resends: number;
}

interface Asked {
  readonly clip: string;
  parts: Map<number, Uint8Array>;
  total: number;
  format: VoiceFormat | undefined;
}

export class HeldVoice {
  readonly #link: VoiceLink;
  readonly #sending = new Map<string, Sending>();
  /** The takes sent as drafts (rule 789) and not answered yet: held and sent again like a take, but never a message, so apart from `#sending`. */
  readonly #drafting = new Map<string, Sending>();
  readonly #asked = new Map<string, Asked>();

  constructor(link: VoiceLink) {
    this.#link = link;
  }

  /** Whether your Sylo takes voice on this connection: it is open, and its `welcome` said the minor that added it. */
  get takes(): boolean {
    return this.#link.open() && this.#link.minor() >= VOICE_MINOR;
  }

  /** The takes sent and not acknowledged yet, by the id they will be acknowledged under. */
  get unacknowledged(): ReadonlySet<string> {
    return new Set(this.#sending.keys());
  }

  /** Whether your Sylo writes a take down without sending it on this connection (rule 789): it is open, and its `welcome` said the minor that added it. */
  get transcribes(): boolean {
    return this.#link.open() && this.#link.minor() >= TRANSCRIBE_MINOR;
  }

  /**
   * Sends a take as a message of the person's (rule 521). Held until acknowledged, and sent again after each `welcome`. Answers its
   * `clientMessageId`, or undefined with a `voice_not_sent` event when it can't go.
   */
  send(take: VoiceTake, where: { readonly thread?: string } = {}): string | undefined {
    return this.#cut(take, where, false);
  }

  /**
   * Has your Sylo write a take down and send the words back, as no message (rule 789). Held until the words or a refusal come, and sent again after
   * each `welcome`. Answers its `clientMessageId`, or undefined with a `voice_not_sent` event when it can't go.
   */
  draft(take: VoiceTake, where: { readonly thread?: string } = {}): string | undefined {
    return this.#cut(take, where, true);
  }

  /** The person let the draft go (discarded it, or sent the take as a message): nothing more is waited for or sent again. */
  drop(clientMessageId: string): void {
    this.#drafting.delete(clientMessageId);
  }

  #cut(take: VoiceTake, where: { readonly thread?: string }, draft: boolean): string | undefined {
    const problem = this.#problem(take, draft);
    if (problem !== undefined) {
      this.#link.tell({ kind: "voice_not_sent", problem });
      return undefined;
    }
    const parts = splitTake(take.bytes);
    if (parts === undefined) {
      this.#link.tell({ kind: "voice_not_sent", problem: take.bytes.length === 0 ? "empty" : "too_large" });
      return undefined;
    }
    const clientMessageId = this.#link.newId();
    const level = take.peak === undefined || !Number.isFinite(take.peak) ? undefined : Math.round(Math.max(0, Math.min(1, take.peak)) * 100);
    const frames = parts.map(
      (bytes, at): VoiceFrame => ({
        type: "voice",
        clientMessageId,
        part: at + 1,
        parts: parts.length,
        format: take.format,
        ms: Math.max(1, Math.round(take.ms)),
        ...(level === undefined ? {} : { level }),
        data: encodeBase64url(bytes),
        ...(where.thread === undefined ? {} : { thread: where.thread }),
        ...(draft ? { draft: true as const } : {}),
      }),
    );
    (draft ? this.#drafting : this.#sending).set(clientMessageId, { frames, waiting: "result", resends: 0 });
    if (this.#link.open()) {
      this.#link.signIfNeeded();
      this.#push(frames);
    }
    return clientMessageId;
  }

  #problem(take: VoiceTake, draft: boolean): VoiceProblem | undefined {
    if (this.#link.open() && this.#link.minor() < (draft ? TRANSCRIBE_MINOR : VOICE_MINOR)) {
      return "unsupported";
    }
    if (take.bytes.length === 0) {
      return "empty";
    }
    if (take.ms > MAX_VOICE_MS) {
      return "too_long";
    }
    return take.bytes.length > MAX_VOICE_BYTES ? "too_large" : undefined;
  }

  #push(frames: readonly VoiceFrame[]): void {
    for (const frame of frames) {
      this.#link.send(encodeClientFrame(frame));
    }
  }

  /** The connection is open: what waited goes now (rule 19). */
  welcomed(): void {
    if (this.#link.minor() < VOICE_MINOR) {
      // The connection turned out to be older than voice: the takes held for it can never go, and the person is told so (rule 545).
      for (const clientMessageId of this.#sending.keys()) {
        this.#link.tell({ kind: "voice_refused", clientMessageId, code: "unavailable" });
      }
      this.#sending.clear();
    }
    if (this.#link.minor() < TRANSCRIBE_MINOR) {
      for (const clientMessageId of this.#drafting.keys()) {
        this.#link.tell({ kind: "voice_refused", clientMessageId, code: "unavailable" });
      }
      this.#drafting.clear();
    }
    if (this.#link.minor() < VOICE_MINOR) {
      return;
    }
    for (const sending of [...this.#sending.values(), ...this.#drafting.values()]) {
      sending.waiting = "result";
      sending.resends = 0;
      this.#push(sending.frames);
    }
  }

  /** The connection closed: clips asked for on it will not come (rule 532). The takes stay. */
  disconnected(): void {
    for (const [requestId, asked] of this.#asked) {
      this.#link.tell({ kind: "voice_clip_missing", requestId, clip: asked.clip, code: "offline" });
    }
    this.#asked.clear();
  }

  /** A session this device signed may be what your Sylo waited for: takes that asked for keys go again (rule 528). */
  keysMayHaveCome(): void {
    for (const sending of [...this.#sending.values(), ...this.#drafting.values()]) {
      if (sending.waiting === "keys") {
        sending.waiting = "result";
        this.#push(sending.frames);
      }
    }
  }

  /** Your Sylo acknowledged or showed the message: the take is done with. True when this device held it. */
  settled(clientMessageId: string): boolean {
    return this.#sending.delete(clientMessageId);
  }

  /** The frame was refused (rule 12): not sent, and not to be sent again. */
  refused(clientMessageId: string): boolean {
    return this.#sending.delete(clientMessageId) || this.#drafting.delete(clientMessageId);
  }

  /** The words of a draft (rule 789): the draft is done with. */
  textFrame(frame: VoiceTextFrame): void {
    if (this.#drafting.delete(frame.clientMessageId)) {
      this.#link.tell({ kind: "voice_text", clientMessageId: frame.clientMessageId, text: frame.text });
    }
  }

  resultFrame(frame: VoiceResultFrame): void {
    const draft = this.#drafting.has(frame.clientMessageId);
    const held = draft ? this.#drafting : this.#sending;
    const sending = held.get(frame.clientMessageId);
    if (sending === undefined) {
      return;
    }
    if (frame.code === "no_keys") {
      sending.waiting = "keys";
      return;
    }
    if (frame.code === "resend") {
      // Your Sylo lost the parts it had (a restart): the whole take goes again, a few times at most.
      if (sending.resends < MAX_RESENDS) {
        sending.resends += 1;
        this.#push(sending.frames);
        return;
      }
      held.delete(frame.clientMessageId);
      this.#link.tell({ kind: "voice_refused", clientMessageId: frame.clientMessageId, code: "unavailable" });
      return;
    }
    held.delete(frame.clientMessageId);
    this.#link.tell({ kind: "voice_refused", clientMessageId: frame.clientMessageId, code: frame.code });
  }

  /** Asks for the clip of a voice message (rule 532). Answers the request's id, or undefined with the clip told missing when it can't go. */
  get(clip: string): string | undefined {
    const requestId = this.#link.newId();
    if (!this.takes) {
      this.#link.tell({ kind: "voice_clip_missing", requestId, clip, code: "offline" });
      return undefined;
    }
    this.#link.signIfNeeded();
    this.#asked.set(requestId, { clip, parts: new Map(), total: 0, format: undefined });
    this.#link.send(encodeClientFrame({ type: "voice_get", requestId, clip }));
    return requestId;
  }

  audioFrame(frame: VoiceAudioFrame): void {
    const asked = this.#asked.get(frame.requestId);
    if (asked === undefined || asked.clip !== frame.clip) {
      return;
    }
    if (frame.code !== undefined) {
      this.#asked.delete(frame.requestId);
      this.#link.tell({ kind: "voice_clip_missing", requestId: frame.requestId, clip: frame.clip, code: frame.code });
      return;
    }
    const bytes = frame.data === undefined ? undefined : decodeBase64url(frame.data);
    if (bytes === undefined || frame.part === undefined || frame.parts === undefined || frame.format === undefined) {
      this.#asked.delete(frame.requestId);
      this.#link.tell({ kind: "voice_clip_missing", requestId: frame.requestId, clip: frame.clip, code: "unreadable" });
      return;
    }
    asked.total = frame.parts;
    asked.format = frame.format;
    asked.parts.set(frame.part, bytes);
    if (asked.parts.size < asked.total) {
      return;
    }
    this.#asked.delete(frame.requestId);
    const ordered = Array.from({ length: asked.total }, (_, at) => asked.parts.get(at + 1));
    if (ordered.some((part) => part === undefined)) {
      this.#link.tell({ kind: "voice_clip_missing", requestId: frame.requestId, clip: frame.clip, code: "unreadable" });
      return;
    }
    this.#link.tell({ kind: "voice_clip", requestId: frame.requestId, clip: frame.clip, format: frame.format, bytes: joinTake(ordered as Uint8Array[]) });
  }
}

export type { VoiceAudioCode, VoiceResultCode };
