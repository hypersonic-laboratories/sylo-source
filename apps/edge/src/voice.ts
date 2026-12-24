// Voice messages (client protocol, rules 521 to 537): a take comes in as `voice` parts and waits in memory, plain, only until its last part
// arrives; the speech-to-text provider (zero data retention, the account's guard asked first) writes it down, the person's custom words are put
// right in what came back, and the words become the person's message, as if typed, which your Sylo answers. The audio is kept only as a sealed
// clip for playing the message back, when the caps allow, and not when a password is cut out of the words, which the clip would still say. A
// take sent as a draft (rule 789) is written down the same way, but no message is made and no clip is kept: the words go back to the connection
// that sent it alone, to read and edit. Nothing of a take, a transcript or a word is logged: the log holds sizes and codes.
import type { PersonRecord } from "@sylo/loop/store";
import { findTypedSecrets } from "@sylo/loop/typed-secret";
import type { VoiceStore } from "@sylo/loop/voice-store";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { MAX_TEXT, type ServerFrame, type VoiceFrame, type VoiceGetFrame } from "@sylo/protocol/client/frames";
import {
  type CustomWord,
  joinTake,
  MAX_VOICE_BYTES,
  MAX_VOICE_MS,
  nothingHeard,
  SILENT_PEAK,
  splitTake,
  VOICE_PART_BYTES,
  type VoiceFormat,
  type VoiceResultCode,
} from "@sylo/protocol/client/voice";
import { applyWords, compileWords, wordsPrompt } from "@sylo/protocol/client/words";
import { type Log, logEvent } from "./log.ts";
import { TranscribeError, type Transcriber } from "./model/transcribe.ts";
import { Allowance } from "./notes.ts";
import { SealedStoreLocked } from "./sealed-store.ts";

/** The most takes your Sylo hears for one person in any minute, all their connections together (rule 526): a loop guard, never a limit a person meets. */
export const VOICE_TAKES_A_MINUTE = 30;
/** The most clips sent back in any minute (rule 532). */
export const VOICE_CLIPS_A_MINUTE = 60;
/** The most takes being put together at once; the oldest is dropped for a newer (rule 525). */
export const MAX_UPLOADS = 4;
/** How long a take may take to arrive, from its first part (rule 525). */
export const UPLOAD_WAIT_MS = 5 * 60_000;
/** How many finished takes are remembered by their id, so a take sent again is acknowledged and not heard twice (rule 527). */
const SETTLED_KEPT = 16;
/** How many drafts' words are remembered by their id, so a draft sent again after a reconnect is answered and not paid for twice (rule 789). */
const DRAFTS_KEPT = 4;
/** The most takes written down at once: each holds the audio and its copies in memory while the provider answers (rule 524). */
export const MAX_HEARING = 2;
/** How many takes' lost parts are remembered as told, so a device is told once and not once for each part still in flight. */
const LOST_KEPT = 16;

export interface VoiceHost {
  readonly log?: Log;
  readonly voice: VoiceStore;
  readonly now: () => number;
  /** Whether the person's words can be opened now: always for a plaintext Sylo, and for a sealed one while it holds a session's keys. */
  readonly ready: () => boolean;
  /** The person's custom words, as the profile holds them. */
  readonly words: () => readonly CustomWord[];
  /** The speech-to-text call, built with the account's guard; none when this deployment has no key. */
  readonly transcriber: () => Transcriber | undefined;
  /** A fresh id for a clip. */
  readonly newId: () => string;
  readonly sendTo: (socket: WebSocket, frame: ServerFrame) => void;
  /** Where the person's message of this id was committed, if one is kept (rule 527). */
  readonly acked: (clientMessageId: string) => Promise<{ readonly seq: number; readonly at: number } | undefined>;
  /** Asks the person's devices for a session. */
  readonly rekey: () => void;
  /**
   * Puts the message in the transcript as `send` does (acknowledged, told to every connection, started as a turn). `repeat`: it was there already.
   * `unstored`: a sealed Sylo with no chain could not keep it, and has neither acknowledged nor told it.
   */
  readonly admit: (socket: WebSocket, message: PersonRecord) => Promise<"created" | "repeat" | "unstored">;
  /** Runs a task in the order the connection's frames are handled: hearing a take is slow, and the thread never blocks on it (hard rail). */
  readonly serialize: <T>(task: () => Promise<T>) => Promise<T>;
  /** Keeps the object alive until the work ends. */
  readonly keepAlive: (work: Promise<unknown>) => void;
  /** Something failed that the person can't see, for the error tracker. */
  readonly failed: (error: unknown) => void;
}

interface Upload {
  readonly first: number;
  readonly parts: Map<number, Uint8Array>;
  readonly total: number;
  readonly format: VoiceFormat;
  readonly ms: number;
  readonly level: number | undefined;
  readonly thread: string | undefined;
  readonly draft: boolean;
  bytes: number;
}

export class VoiceDesk {
  readonly #host: VoiceHost;
  readonly #log: Log;
  readonly #uploads = new Map<string, Upload>();
  /** The takes being written down now. */
  readonly #hearing = new Set<string>();
  readonly #settled = new Map<string, PersonRecord>();
  /** The words of the latest drafts, in memory alone, so a draft sent again is answered with the same words (rule 789). */
  readonly #drafted = new Map<string, string>();
  readonly #lost = new Set<string>();
  readonly #takes = new Allowance(VOICE_TAKES_A_MINUTE);
  readonly #clips = new Allowance(VOICE_CLIPS_A_MINUTE);

  constructor(host: VoiceHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
  }

  /** One part of a take (rule 522). The take is heard once its last part is here; a part sent again changes nothing. */
  async receive(socket: WebSocket, frame: VoiceFrame): Promise<void> {
    const id = frame.clientMessageId;
    const now = this.#host.now();
    this.#expire(now);
    if (await this.#answered(socket, id)) {
      return;
    }
    if (this.#hearing.has(id)) {
      return;
    }
    const bytes = decodeBase64url(frame.data);
    if (bytes === undefined || bytes.length > VOICE_PART_BYTES) {
      this.#refuse(socket, id, "invalid");
      return;
    }
    let upload = this.#uploads.get(id);
    if (upload === undefined) {
      // A take heard before the object restarted, or whose message is kept: acknowledged again, and never written down, or paid for, twice.
      const kept = frame.draft === true ? undefined : await this.#host.acked(id);
      if (kept !== undefined) {
        this.#host.sendTo(socket, { type: "ack", clientMessageId: id, seq: kept.seq, at: kept.at });
        return;
      }
      if (frame.part > 1) {
        // The parts before this one went with the object's memory: the device sends the whole take again, told once for all that were in flight.
        this.#tellLost(socket, id);
        return;
      }
      this.#lost.delete(id);
      upload = {
        first: now,
        parts: new Map(),
        total: frame.parts,
        format: frame.format,
        ms: frame.ms,
        level: frame.level,
        thread: frame.thread,
        draft: frame.draft === true,
        bytes: 0,
      };
      this.#uploads.set(id, upload);
      this.#dropOldest();
    } else if (!agrees(upload, frame)) {
      // The parts of one take agree on what the take is (rule 522).
      this.#uploads.delete(id);
      this.#refuse(socket, id, "invalid");
      return;
    }
    if (!upload.parts.has(frame.part)) {
      upload.parts.set(frame.part, bytes);
      upload.bytes += bytes.length;
    }
    if (upload.bytes > MAX_VOICE_BYTES) {
      this.#uploads.delete(id);
      this.#refuse(socket, id, "too_large");
      return;
    }
    if (upload.parts.size < upload.total) {
      return;
    }
    this.#uploads.delete(id);
    // Not awaited: the provider takes seconds, and the frames after this one (the person typing, sending, stopping) are handled meanwhile.
    this.#host.keepAlive(this.#hear(socket, id, upload).catch((error: unknown) => this.#host.failed(error)));
  }

  /** A take heard already is answered again as it was, and never heard or paid for twice (rules 527 and 789). */
  async #answered(socket: WebSocket, id: string): Promise<boolean> {
    const done = this.#settled.get(id);
    if (done !== undefined) {
      await this.#host.admit(socket, done);
      return true;
    }
    const words = this.#drafted.get(id);
    if (words !== undefined) {
      this.#host.sendTo(socket, { type: "voice_text", clientMessageId: id, text: words });
      return true;
    }
    return false;
  }

  async #hear(socket: WebSocket, id: string, upload: Upload): Promise<void> {
    const ordered = Array.from({ length: upload.total }, (_, at) => upload.parts.get(at + 1));
    if (ordered.some((part) => part === undefined)) {
      this.#refuse(socket, id, "invalid");
      return;
    }
    const audio = joinTake(ordered as Uint8Array[]);
    if (audio.length === 0 || upload.ms > MAX_VOICE_MS) {
      this.#refuse(socket, id, "invalid");
      return;
    }
    // Silence the meter saw is silence, and costs nothing to know (rule 531).
    if (upload.level !== undefined && upload.level / 100 < SILENT_PEAK) {
      this.#log("voice.refused", { code: "nothing_heard", bytes: audio.length, ms: upload.ms });
      this.#refuse(socket, id, "nothing_heard");
      return;
    }
    // The person's words open with the keys, and the take waits for the person's device to send them again (rule 528).
    if (!this.#host.ready()) {
      this.#host.rekey();
      this.#refuse(socket, id, "no_keys");
      return;
    }
    const transcriber = this.#host.transcriber();
    if (transcriber === undefined) {
      this.#refuse(socket, id, "unavailable");
      return;
    }
    const now = this.#host.now();
    if (this.#hearing.size >= MAX_HEARING || !this.#takes.take(now)) {
      this.#refuse(socket, id, "busy");
      return;
    }
    await this.#write(socket, id, upload, audio, transcriber);
  }

  /** Has the provider write the take down and makes its message; a break leaves no clip behind and tells the person it did not work. */
  async #write(socket: WebSocket, id: string, upload: Upload, audio: Uint8Array, transcriber: Transcriber): Promise<void> {
    this.#hearing.add(id);
    let clip: string | undefined;
    try {
      const words = this.#host.words();
      const heard = await transcriber.transcribe(audio, { format: upload.format, terms: wordsPrompt(words) });
      const signal = { durationMs: upload.ms, peak: (upload.level ?? 0) / 100, metered: upload.level !== undefined };
      if (nothingHeard(heard.text, signal)) {
        this.#log("voice.refused", { code: "nothing_heard", bytes: audio.length, ms: upload.ms });
        this.#refuse(socket, id, "nothing_heard");
        return;
      }
      const text = wellFormedCut(applyWords(compileWords(words), wellFormedCut(heard.text.trim(), MAX_TEXT)).text, MAX_TEXT);
      if (upload.draft) {
        this.#log("voice.drafted", { bytes: audio.length, ms: upload.ms, parts: upload.total, words: words.length });
        keepNewest(this.#drafted, id, text, DRAFTS_KEPT);
        this.#host.sendTo(socket, { type: "voice_text", clientMessageId: id, text });
        return;
      }
      const message = await this.#message(id, text, audio, upload);
      clip = message.voice?.clip;
      this.#log("voice.heard", { bytes: audio.length, ms: upload.ms, parts: upload.total, kept: clip !== undefined, words: words.length });
      const admitted = await this.#host.serialize(() => this.#host.admit(socket, message));
      // A message that was there already keeps its own clip, and one that could not be kept is sent again by the device: either way this clip has no message.
      if (admitted !== "created" && clip !== undefined) {
        await this.#host.voice.remove(clip);
      }
      if (admitted !== "unstored") {
        this.#remember(id, message);
      }
    } catch (error) {
      if (clip !== undefined) {
        await this.#host.voice.remove(clip).catch(() => undefined);
      }
      if (error instanceof TranscribeError) {
        this.#log("voice.refused", { code: error.code });
        this.#refuse(socket, id, error.code);
        return;
      }
      // Something broke that the person can't see: they are told it did not work, and may say it again.
      this.#refuse(socket, id, "unavailable");
      throw error;
    } finally {
      this.#hearing.delete(id);
    }
  }

  #tellLost(socket: WebSocket, id: string): void {
    if (this.#lost.has(id)) {
      return;
    }
    this.#lost.add(id);
    const oldest = this.#lost.values().next().value;
    if (this.#lost.size > LOST_KEPT && oldest !== undefined) {
      this.#lost.delete(oldest);
    }
    this.#refuse(socket, id, "resend");
  }

  // The message as the person said it, with the clip kept beside it when the caps allow, the keys are held and no password was said.
  async #message(id: string, text: string, audio: Uint8Array, upload: Upload): Promise<PersonRecord> {
    const clip = this.#host.newId();
    const kept = await this.#keep(clip, text, audio, upload);
    return {
      from: "person",
      text,
      clientMessageId: id,
      ...(upload.thread === undefined ? {} : { thread: upload.thread }),
      voice: { ms: upload.ms, ...(kept ? { clip } : {}) },
    };
  }

  // Words the message will have a password cut out of, one found only by its place included, keep no clip: it would still say what the text leaves out.
  // Decided before the clip is written, as one written and then deleted stays in the storage's recovery history.
  #keep(clip: string, text: string, audio: Uint8Array, upload: Upload): Promise<boolean> {
    if (findTypedSecrets(text).length > 0) {
      return Promise.resolve(false);
    }
    return this.#host.voice
      .put({
        id: clip,
        format: upload.format,
        ms: upload.ms,
        bytes: audio,
        at: this.#host.now(),
        ...(upload.thread === undefined ? {} : { thread: upload.thread }),
      })
      .catch((error: unknown) => {
        if (error instanceof SealedStoreLocked) {
          return false;
        }
        throw error;
      });
  }

  /** A device asks for a clip to play (rule 532): sent back in parts on that connection alone, or why not. */
  async get(socket: WebSocket, frame: VoiceGetFrame): Promise<void> {
    if (!this.#host.ready()) {
      this.#host.rekey();
      this.#host.sendTo(socket, { type: "voice_audio", requestId: frame.requestId, clip: frame.clip, code: "no_keys" });
      return;
    }
    if (!this.#clips.take(this.#host.now())) {
      this.#host.sendTo(socket, { type: "voice_audio", requestId: frame.requestId, clip: frame.clip, code: "not_found" });
      return;
    }
    const clip = await this.#host.voice.get(frame.clip).catch((error: unknown) => {
      if (error instanceof SealedStoreLocked) {
        return undefined;
      }
      throw error;
    });
    const parts = clip === undefined ? undefined : splitTake(clip.bytes);
    if (clip === undefined || parts === undefined) {
      this.#host.sendTo(socket, { type: "voice_audio", requestId: frame.requestId, clip: frame.clip, code: "not_found" });
      return;
    }
    this.#log("voice.played", { bytes: clip.bytes.length, parts: parts.length });
    for (const [at, bytes] of parts.entries()) {
      this.#host.sendTo(socket, {
        type: "voice_audio",
        requestId: frame.requestId,
        clip: frame.clip,
        part: at + 1,
        parts: parts.length,
        format: clip.format,
        data: encodeBase64url(bytes),
      });
    }
  }

  /** The person's keys are gone or the object restarts: nothing of a take waits. */
  forget(): void {
    this.#uploads.clear();
    this.#settled.clear();
    this.#drafted.clear();
    this.#lost.clear();
  }

  #refuse(socket: WebSocket, clientMessageId: string, code: VoiceResultCode): void {
    this.#host.sendTo(socket, { type: "voice_result", clientMessageId, code });
  }

  #remember(id: string, message: PersonRecord): void {
    keepNewest(this.#settled, id, message, SETTLED_KEPT);
  }

  #expire(now: number): void {
    for (const [id, upload] of this.#uploads) {
      if (now - upload.first > UPLOAD_WAIT_MS) {
        this.#uploads.delete(id);
      }
    }
  }

  #dropOldest(): void {
    while (this.#uploads.size > MAX_UPLOADS) {
      const oldest = this.#uploads.keys().next().value;
      if (oldest === undefined) {
        return;
      }
      this.#uploads.delete(oldest);
    }
  }
}

// The parts of one take agree on what the take is (rule 522).
function agrees(upload: Upload, frame: VoiceFrame): boolean {
  return (
    upload.total === frame.parts &&
    upload.format === frame.format &&
    upload.ms === frame.ms &&
    upload.level === frame.level &&
    upload.thread === frame.thread &&
    upload.draft === (frame.draft === true)
  );
}

function keepNewest<T>(kept: Map<string, T>, id: string, value: T, limit: number): void {
  kept.set(id, value);
  const oldest = kept.keys().next().value;
  if (kept.size > limit && oldest !== undefined) {
    kept.delete(oldest);
  }
}

// A cut to `max` code units that never leaves half a surrogate pair, which a frame refuses.
function wellFormedCut(text: string, max: number): string {
  const cut = text.slice(0, max);
  const last = cut.charCodeAt(cut.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
}
