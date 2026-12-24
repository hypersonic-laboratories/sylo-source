// The person's own voice for calls on your Sylo's side (client protocol, rules 716 to 718; design: "Your voice"). A full device records the
// person reading the passage, signs a voice consent over the take with its background key, and sends the take in parts with the consent
// on the first. Once every part is here your Sylo checks, in the spec's order: the consent verifies in the crypto core and names this take and
// passage, the person has no voice already, and the take, heard by the transcription model (metered against the account's day), is the
// passage. A take that passes is sealed to `core` and kept here, and the line's provider makes the clone from it (Telnyx Ultra), polled until
// it is ready. A clone the provider lets lapse is made again from the kept take, without asking the person.
//
// Deleting waits ten seconds for an undo, then deletes the clone at the provider and the kept take. The account's purge deletes every clone
// the same way and fails until the provider has, so the backend asks again. A companion never reaches here (rule 723).
//
// Where things are. The take is plain only in memory while it is checked and while the clone is made from it; at rest it is sealed to `core`,
// in 1 MB chunks. The signed consent (no audio) is kept sealed until the account goes. In the clear: the voice's state and times, the
// provider's clone id and our random name for it, and the times of takes heard (for the three a day). Logs hold states, codes, counts, sizes
// and durations, never a sound or a word heard.

import { VOICE_PASSAGE } from "@sylo/call/passage";
import { heardPassage } from "@sylo/call/passage-check";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import {
  VOICE_UNDO_MS,
  type VoiceCloneDeleteFrame,
  type VoiceCloneFrame,
  type VoiceClonePutFrame,
  type VoiceCloneRestoreFrame,
  type VoiceCloneResultFrame,
} from "@sylo/protocol/client/call";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { joinTake, MAX_VOICE_BYTES, VOICE_PART_BYTES, type VoiceFormat } from "@sylo/protocol/client/voice";
import { errorName, type Log, logEvent } from "./log.ts";
import { TranscribeError, type Transcriber } from "./model/transcribe.ts";
import { TelnyxError, type TelnyxLine, type VoiceClone } from "./phone/telnyx.ts";
import type { RecordContext } from "./sealed-store.ts";
import type { HeadSource, SyloKeys } from "./sylo-keys.ts";

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS call_voice (
    slot INTEGER PRIMARY KEY CHECK (slot = 1),
    state TEXT NOT NULL CHECK (state IN ('making', 'ready', 'failed', 'deleting')),
    made_at INTEGER,
    until INTEGER,
    clone_id TEXT,
    clone_name TEXT,
    voice TEXT,
    asked_at INTEGER,
    polled_at INTEGER,
    take_version INTEGER,
    take_format TEXT
  );
  CREATE TABLE IF NOT EXISTS call_voice_take (idx INTEGER PRIMARY KEY, bytes BLOB NOT NULL);
  CREATE TABLE IF NOT EXISTS call_voice_consents (id TEXT PRIMARY KEY, at INTEGER NOT NULL, sealed BLOB NOT NULL);
  CREATE TABLE IF NOT EXISTS call_voice_takes (at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS call_voice_gone (clone_id TEXT PRIMARY KEY, at INTEGER NOT NULL);
`;

/** The tables the desk writes, for checks that read all of a Sylo's storage. */
export const VOICE_TABLES = ["call_voice", "call_voice_take", "call_voice_consents", "call_voice_takes", "call_voice_gone"] as const;

/**
 * What a relay keeps of the person's voice once a computer took the Sylo (the home spec, rule 13): the clones, by the line's own ids or our names for
 * them, which the account's purge deletes there. No computer reaches the line's provider, so without them nothing would.
 */
export const RELAY_VOICE_TABLES: readonly (typeof VOICE_TABLES)[number][] = ["call_voice_gone"] as const;

/**
 * Names the voice's clone among those to delete at the provider: by the provider's id, or, asked for with no answer kept yet, by our own name for it
 * (`cloneName`). The wipe after a move's tail takes the voice's own row, and an account's purge comes with it still there.
 */
export function nameClone(sql: SqlStorage, now: number): void {
  sql.exec(
    "INSERT OR IGNORE INTO call_voice_gone (clone_id, at) SELECT coalesce(clone_id, clone_name), ? FROM call_voice WHERE coalesce(clone_id, clone_name) IS NOT NULL",
    now,
  );
}

/** How our name for a clone begins, which no id of the provider's does. */
const CLONE_NAME_PREFIX = "sylo-";

/** Takes heard a day (rule 716): more is `busy`. */
const TAKES_A_DAY = 3;
/** How long a take may take to arrive, from its first part (rule 716). */
const UPLOAD_WAIT_MS = 60_000;
/** Voice ops (deletes and undos) a person may send in any minute. */
const OPS_A_MINUTE = 30;
/** How often a clone being made is asked about, and how long it may take before it is called failed. */
const POLL_MS = 10_000;
const MAKING_MS = 10 * 60_000;
/** How often a ready clone is asked whether the provider still keeps it. */
const KEPT_CHECK_MS = 24 * 60 * 60_000;
/** The soonest a call's proposal asks the provider about the clone again. */
const REFRESH_MS = 10 * 60_000;
/** The bytes of one stored chunk of the sealed take, under SQLite's 2 MB a row. */
const CHUNK_BYTES = 1_048_576;
/** The take's record id: one a person, a fixed word. */
const TAKE_ID = "voice-take";

/** The provider takes these containers; a take is sent as the device recorded it. */
const CONTENT_TYPES: Readonly<Record<VoiceFormat, string>> = Object.freeze({
  webm: "audio/webm",
  m4a: "audio/mp4",
  ogg: "audio/ogg",
  wav: "audio/wav",
  mp3: "audio/mpeg",
});

export type VoiceKeys = Pick<SyloKeys, "holds" | "seal" | "open" | "verifyVoiceConsent">;

export interface VoiceCloneHost {
  readonly storage: DurableObjectStorage;
  readonly keys: VoiceKeys;
  readonly heads: HeadSource;
  readonly log?: Log;
  /** The line, where calls are on; the clone is made and asked about through it. */
  line(): TelnyxLine | undefined;
  /** A client for the provider wherever its key is set, calls on or not, for the account's purge. */
  purgeLine(): TelnyxLine | undefined;
  /** The transcription model, metered against the account's day; none where this deployment has no key. */
  transcriber(): Transcriber | undefined;
  /** Whether the account's day allows paid work now. */
  allows(): boolean;
  now(): number;
  broadcast(frame: ServerFrame): void;
  sendTo(socket: WebSocket, frame: ServerFrame): void;
  rekey(): void;
  /** Asks to be called back (`alarm`) at `at`. */
  wakeAt(at: number): void;
  /** Keeps the object alive until the work ends. */
  keepAlive(work: Promise<unknown>): void;
}

/** A take arriving in parts, in memory only until the last part. */
interface Upload {
  readonly socket: WebSocket;
  readonly first: number;
  readonly parts: Map<number, Uint8Array>;
  readonly total: number;
  readonly format: VoiceFormat;
  readonly ms: number;
  readonly consent: Uint8Array;
  bytes: number;
}

interface Row {
  readonly state: "making" | "ready" | "failed" | "deleting";
  readonly madeAt: number | undefined;
  readonly until: number | undefined;
  readonly cloneId: string | undefined;
  readonly cloneName: string | undefined;
  readonly voice: string | undefined;
  readonly askedAt: number | undefined;
  readonly polledAt: number | undefined;
  readonly takeVersion: number | undefined;
  readonly takeFormat: VoiceFormat | undefined;
}

type ResultCode = NonNullable<VoiceCloneResultFrame["code"]>;

function takeContext(version: number): RecordContext {
  return { use: "record", scope: "core", kind: "voice-take", id: TAKE_ID, version };
}

function consentContext(id: string): RecordContext {
  return { use: "record", scope: "core", kind: "voice-consent", id, version: 1 };
}

export class VoiceCloneDesk {
  readonly #host: VoiceCloneHost;
  readonly #log: Log;
  readonly #sql: SqlStorage;
  readonly #uploads = new Map<string, Upload>();
  /** The take being checked now, by its op: one at a time. */
  #checkingOp: string | undefined;
  #ops: number[] = [];
  #refreshedAt = 0;

  constructor(host: VoiceCloneHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
    this.#sql = host.storage.sql;
    this.#sql.exec(SCHEMA);
  }

  /** The `voice_clone` frame (rule 717), for the sync and each change. */
  frame(): VoiceCloneFrame {
    if (this.#checkingOp !== undefined) {
      return { type: "voice_clone", state: "checking" };
    }
    const row = this.#row();
    if (row === undefined) {
      return { type: "voice_clone", state: "none" };
    }
    switch (row.state) {
      case "ready":
        return { type: "voice_clone", state: "ready", at: row.madeAt ?? 0 };
      case "deleting":
        return { type: "voice_clone", state: "deleting", at: row.madeAt ?? 0, until: row.until ?? 0 };
      default:
        return { type: "voice_clone", state: row.state };
    }
  }

  /** The voice a call speaks in for `own`, while the person's voice is ready; undefined otherwise. */
  ownVoice(): string | undefined {
    const row = this.#row();
    return row?.state === "ready" ? row.voice : undefined;
  }

  /** Whether the person's voice is ready for a call to speak in. */
  ready(): boolean {
    return this.ownVoice() !== undefined;
  }

  // --- The take ------------------------------------------------------------------------------------------------------------------------------

  /** One part of a take (rule 716); the take is checked once its last part is here. */
  async put(socket: WebSocket, frame: VoiceClonePutFrame): Promise<void> {
    const now = this.#host.now();
    this.#expire(now);
    if (!this.#host.keys.holds("core")) {
      this.#host.rekey();
      this.#answer(socket, frame.opId, "no_keys");
      return;
    }
    const data = decodeBase64url(frame.data);
    let upload = this.#uploads.get(frame.opId);
    if (upload === undefined) {
      if (this.#takesToday(now) >= TAKES_A_DAY) {
        this.#answer(socket, frame.opId, "busy");
        return;
      }
      const consent = frame.consent === undefined ? undefined : decodeBase64url(frame.consent);
      if (consent === undefined) {
        // A take whose first part isn't here first can't be checked: its consent rides on the first.
        this.#answer(socket, frame.opId, "incomplete");
        return;
      }
      upload = { socket, first: now, parts: new Map(), total: frame.parts, format: frame.format, ms: frame.ms, consent, bytes: 0 };
      this.#uploads.set(frame.opId, upload);
      this.#host.wakeAt(now + UPLOAD_WAIT_MS);
    } else if (upload.socket !== socket) {
      this.#drop(frame.opId, "device");
      return;
    }
    if (data === undefined || data.length > VOICE_PART_BYTES || frame.parts !== upload.total || frame.format !== upload.format || frame.ms !== upload.ms) {
      this.#drop(frame.opId, "too_large");
      return;
    }
    if (!upload.parts.has(frame.part)) {
      upload.parts.set(frame.part, data);
      upload.bytes += data.length;
    }
    if (upload.bytes > MAX_VOICE_BYTES) {
      this.#drop(frame.opId, "too_large");
      return;
    }
    if (upload.parts.size < upload.total) {
      return;
    }
    this.#uploads.delete(frame.opId);
    const take = joinTake([...upload.parts.entries()].sort(([a], [b]) => a - b).map(([, part]) => part));
    const held = upload;
    // Hearing the take is slow: the frames after it are read meanwhile (the thread never blocks), and one take is checked at a time.
    this.#host.keepAlive(
      this.#check(held, frame.opId, take).catch((error: unknown) => {
        this.#checkingOp = undefined;
        this.#log("voice.check", { outcome: "failed", error: errorName(error) });
        this.#answer(held.socket, frame.opId, "refused");
        this.#host.broadcast(this.frame());
      }),
    );
  }

  /** The checks of rule 716, in its order, then the take kept sealed and the clone asked for. */
  async #check(upload: Upload, opId: string, take: Uint8Array): Promise<void> {
    const now = this.#host.now();
    const row = this.#row();
    if (this.#checkingOp !== undefined || (row !== undefined && row.state !== "failed")) {
      this.#answer(upload.socket, opId, "exists");
      return;
    }
    this.#checkingOp = opId;
    this.#host.broadcast(this.frame());
    this.#sql.exec("INSERT INTO call_voice_takes (at) VALUES (?)", now);
    const refusal = await this.#refusal(upload, take);
    if (refusal !== undefined) {
      this.#checkingOp = undefined;
      this.#log("voice.check", { outcome: "refused", code: refusal, ms: upload.ms, size: take.length });
      this.#answer(upload.socket, opId, refusal);
      this.#host.broadcast(this.frame());
      return;
    }
    this.#keepTake(upload, take, now);
    this.#checkingOp = undefined;
    this.#log("voice.check", { outcome: "passed", ms: upload.ms, size: take.length });
    this.#answer(upload.socket, opId);
    this.#host.broadcast(this.frame());
    await this.#make(take);
  }

  /** Why a whole take isn't taken: the consent, then the passage. Undefined when it passes. */
  async #refusal(upload: Upload, take: Uint8Array): Promise<ResultCode | undefined> {
    const verified = await this.#host.keys.verifyVoiceConsent({ consent: upload.consent, take, passage: VOICE_PASSAGE }, this.#host.heads);
    if (!verified.ok || verified.ms !== upload.ms) {
      this.#log("voice.consent", { outcome: "refused", code: verified.ok ? "wrong_ms" : verified.code });
      return "consent";
    }
    const transcriber = this.#host.transcriber();
    if (transcriber === undefined || !this.#host.allows()) {
      return "refused";
    }
    try {
      const heard = await transcriber.transcribe(take, { format: upload.format, language: "en" });
      return heardPassage(heard.text) ? undefined : "passage";
    } catch (error) {
      this.#log("voice.heard", { outcome: "failed", code: error instanceof TranscribeError ? error.code : errorName(error) });
      return "refused";
    }
  }

  /** The take sealed to `core` and kept, with its consent; the voice is `making`. One transaction: never a voice without its take. */
  #keepTake(upload: Upload, take: Uint8Array, now: number): void {
    const version = (this.#sql.exec("SELECT coalesce(max(take_version), 0) AS v FROM call_voice").one().v as number) + 1;
    const sealed = this.#host.keys.seal(takeContext(version), take);
    const consentId = encodeBase64url(crypto.getRandomValues(new Uint8Array(16)));
    const consent = this.#host.keys.seal(consentContext(consentId), upload.consent);
    this.#host.storage.transactionSync(() => {
      this.#sql.exec("DELETE FROM call_voice_take");
      for (let at = 0, idx = 0; at < sealed.length; at += CHUNK_BYTES, idx++) {
        this.#sql.exec("INSERT INTO call_voice_take (idx, bytes) VALUES (?, ?)", idx, sealed.slice(at, at + CHUNK_BYTES).buffer);
      }
      this.#sql.exec("INSERT INTO call_voice_consents (id, at, sealed) VALUES (?, ?, ?)", consentId, now, consent.slice().buffer);
      this.#sql.exec("DELETE FROM call_voice");
      this.#sql.exec(
        "INSERT INTO call_voice (slot, state, clone_name, asked_at, take_version, take_format) VALUES (1, 'making', ?, ?, ?, ?)",
        cloneName(),
        now,
        version,
        upload.format,
      );
    });
  }

  // --- The clone -----------------------------------------------------------------------------------------------------------------------------

  /** Asks the provider for the clone from the take; polled until ready. A failure the provider may get over is tried again from the alarm. */
  async #make(take?: Uint8Array): Promise<void> {
    const row = this.#row();
    const line = this.#host.line();
    if (row?.state !== "making" || row.cloneName === undefined) {
      return;
    }
    const audio = take ?? this.#openTake(row);
    if (line === undefined || audio === undefined || row.takeFormat === undefined) {
      // No line to make it on, or the take can't be opened now: tried again from the alarm, until the making's time is up.
      this.#host.wakeAt(this.#host.now() + POLL_MS);
      return;
    }
    let clone: VoiceClone;
    try {
      clone = await line.createVoiceClone({ audio, contentType: CONTENT_TYPES[row.takeFormat], name: row.cloneName, gender: "neutral" });
    } catch (error) {
      const final = error instanceof TelnyxError && error.status >= 400 && error.status < 500;
      this.#log("voice.clone", { outcome: final ? "refused" : "held", code: error instanceof TelnyxError ? error.status : "network" });
      if (final) {
        this.#fail();
      } else {
        this.#host.wakeAt(this.#host.now() + POLL_MS);
      }
      return;
    }
    this.#update({ clone_id: clone.id, voice: clone.voice, polled_at: this.#host.now() });
    this.#log("voice.clone", { outcome: "asked", status: clone.status });
    this.#saw(clone);
  }

  /** What the provider said of the clone being made or kept: ready, failed, lapsed (made again), or still being made. */
  #saw(clone: VoiceClone | undefined): void {
    const row = this.#row();
    if (row === undefined || row.state === "deleting") {
      return;
    }
    const now = this.#host.now();
    if (clone?.status === "active") {
      if (row.state !== "ready") {
        this.#update({ state: "ready", made_at: now, voice: clone.voice, polled_at: now });
        this.#log("voice.clone", { outcome: "ready", ms: row.askedAt === undefined ? undefined : now - row.askedAt });
        this.#told();
      } else {
        this.#update({ polled_at: now });
      }
      this.#host.wakeAt(now + KEPT_CHECK_MS);
      return;
    }
    if (clone === undefined || clone.status === "expired") {
      // The provider let it lapse, or it is gone: made again from the kept take, without asking the person (rule 717).
      this.#gone(row.cloneId);
      this.#update({ state: "making", clone_id: null, voice: null, clone_name: cloneName(), asked_at: now, polled_at: null });
      this.#log("voice.clone", { outcome: "remade", was: clone?.status ?? "gone" });
      this.#told();
      this.#host.keepAlive(this.#make());
      return;
    }
    if (clone.status === "failed" || (row.askedAt !== undefined && now - row.askedAt > MAKING_MS)) {
      this.#fail();
      return;
    }
    this.#update({ polled_at: now });
    this.#host.wakeAt(now + POLL_MS);
  }

  /** The clone can't be made: the take goes, the clone if any is deleted at the provider, and the person may record again. */
  #fail(): void {
    const row = this.#row();
    this.#gone(row?.cloneId);
    this.#host.storage.transactionSync(() => {
      this.#sql.exec("DELETE FROM call_voice_take");
      this.#sql.exec(
        "UPDATE call_voice SET state = 'failed', clone_id = NULL, voice = NULL, take_version = NULL, take_format = NULL, made_at = NULL WHERE slot = 1",
      );
    });
    this.#log("voice.clone", { outcome: "failed" });
    this.#told();
  }

  /**
   * A call is being proposed in the person's own voice: the provider is asked whether it still keeps the clone, at most once in a while, so a
   * lapsed one is made again. The call itself never waits on this.
   */
  refresh(): void {
    const now = this.#host.now();
    if (now - this.#refreshedAt < REFRESH_MS || this.#row()?.state !== "ready") {
      return;
    }
    this.#refreshedAt = now;
    this.#host.keepAlive(this.#poll());
  }

  async #poll(): Promise<void> {
    const row = this.#row();
    const line = this.#host.line();
    if (row?.cloneId === undefined || row.cloneName === undefined || line === undefined) {
      return;
    }
    try {
      this.#saw(await line.voiceClone(row.cloneId, row.cloneName));
    } catch (error) {
      this.#log("voice.poll", { outcome: "failed", code: error instanceof TelnyxError ? error.status : "network" });
      this.#host.wakeAt(this.#host.now() + POLL_MS);
    }
  }

  // --- Deleting ------------------------------------------------------------------------------------------------------------------------------

  /** `voice_clone_delete` (rule 718): a ready voice waits ten seconds for an undo; one being made or failed goes at once. */
  async delete(socket: WebSocket, frame: VoiceCloneDeleteFrame): Promise<void> {
    if (!this.#takeOp()) {
      this.#answer(socket, frame.opId, "busy");
      return;
    }
    const row = this.#row();
    if (row === undefined || row.state === "deleting") {
      this.#answer(socket, frame.opId, "no_voice");
      return;
    }
    const now = this.#host.now();
    if (row.state === "ready") {
      this.#update({ state: "deleting", until: now + VOICE_UNDO_MS });
      this.#host.wakeAt(now + VOICE_UNDO_MS);
      this.#log("voice.delete", { outcome: "waiting" });
    } else {
      this.#erase();
    }
    this.#answer(socket, frame.opId);
    this.#told();
  }

  /** `voice_clone_restore` (rule 718): a voice deleting brought back ready, while its undo lasts. */
  async restore(socket: WebSocket, frame: VoiceCloneRestoreFrame): Promise<void> {
    if (!this.#takeOp()) {
      this.#answer(socket, frame.opId, "busy");
      return;
    }
    const row = this.#row();
    if (row?.state !== "deleting" || (row.until !== undefined && row.until <= this.#host.now())) {
      this.#answer(socket, frame.opId, "no_voice");
      return;
    }
    this.#update({ state: "ready", until: null });
    this.#log("voice.delete", { outcome: "restored" });
    this.#answer(socket, frame.opId);
    this.#told();
  }

  /** The voice goes here: the take, and the clone named for deleting at the provider, which `#sweep` does. */
  #erase(): void {
    const row = this.#row();
    this.#gone(row?.cloneId);
    this.#host.storage.transactionSync(() => {
      this.#sql.exec("DELETE FROM call_voice_take");
      this.#sql.exec("DELETE FROM call_voice");
    });
    this.#log("voice.delete", { outcome: "deleted" });
  }

  #gone(cloneId: string | undefined): void {
    if (cloneId !== undefined) {
      this.#sql.exec("INSERT OR IGNORE INTO call_voice_gone (clone_id, at) VALUES (?, ?)", cloneId, this.#host.now());
    }
  }

  /** Deletes at the provider every clone named gone; answers whether none is left. `line` is the client to do it with. */
  async #sweep(line: TelnyxLine | undefined): Promise<boolean> {
    const gone = this.#sql
      .exec("SELECT clone_id FROM call_voice_gone")
      .toArray()
      .map((row) => String(row.clone_id));
    if (gone.length === 0) {
      return true;
    }
    if (line === undefined) {
      return false;
    }
    let left = 0;
    for (const id of gone) {
      try {
        for (const each of id.startsWith(CLONE_NAME_PREFIX) ? await line.voiceClonesNamed(id) : [id]) {
          await line.deleteVoiceClone(each);
        }
        this.#sql.exec("DELETE FROM call_voice_gone WHERE clone_id = ?", id);
      } catch (error) {
        left += 1;
        this.#log("voice.delete", { outcome: "held", code: error instanceof TelnyxError ? error.status : "network" });
      }
    }
    return left === 0;
  }

  // --- The alarm, the purge ------------------------------------------------------------------------------------------------------------------

  /** The desk's part of the object's alarm: uploads that ran out, an undo's end, a clone being made or kept asked about, clones to delete. */
  async alarm(): Promise<void> {
    const now = this.#host.now();
    this.#expire(now);
    const row = this.#row();
    if (row?.state === "deleting" && row.until !== undefined && row.until <= now) {
      this.#erase();
      this.#told();
    } else if (row?.state === "making" && row.cloneId === undefined) {
      if (row.askedAt !== undefined && now - row.askedAt > MAKING_MS) {
        this.#fail();
      } else {
        await this.#make();
      }
    } else if (row?.state === "making" || (row?.state === "ready" && (row.polledAt ?? 0) + KEPT_CHECK_MS <= now)) {
      await this.#poll();
    }
    if (!(await this.#sweep(this.#host.line()))) {
      this.#host.wakeAt(now + POLL_MS * 6);
    }
    this.#wake();
  }

  /** The account's purge (rule 718): every clone deleted at the provider first, the purge failing until it has, so the backend asks again. */
  async purge(): Promise<void> {
    nameClone(this.#sql, this.#host.now());
    const line = this.#host.purgeLine();
    if (!(await this.#sweep(line))) {
      if (line === undefined) {
        // No key for the provider is set here at all, so nothing can be asked of it: logged, and the purge goes on.
        this.#log("voice.purge", { outcome: "no_line", clones: this.#sql.exec("SELECT count(*) AS n FROM call_voice_gone").one().n as number });
        return;
      }
      throw new Error("a voice clone couldn't be deleted at the line's provider");
    }
    this.#log("voice.purge", { outcome: "done" });
  }

  /** Every voice's state goes here: the purge (after `purge`), or a wipe. */
  forget(): void {
    this.#uploads.clear();
    for (const table of VOICE_TABLES) {
      this.#sql.exec(`DELETE FROM ${table}`);
    }
  }

  #wake(): void {
    const row = this.#row();
    const now = this.#host.now();
    if (row?.state === "deleting" && row.until !== undefined) {
      this.#host.wakeAt(Math.max(now, row.until));
    } else if (row?.state === "making") {
      this.#host.wakeAt(now + POLL_MS);
    } else if (row?.state === "ready") {
      this.#host.wakeAt(Math.max(now, (row.polledAt ?? now) + KEPT_CHECK_MS));
    }
    const first = [...this.#uploads.values()].reduce<number | undefined>((soonest, upload) => Math.min(soonest ?? Infinity, upload.first), undefined);
    if (first !== undefined) {
      this.#host.wakeAt(first + UPLOAD_WAIT_MS);
    }
  }

  // --- Helpers -------------------------------------------------------------------------------------------------------------------------------

  /** Takes that never arrived whole within their minute are refused `incomplete` to the connection that began them. */
  #expire(now: number): void {
    for (const [opId, upload] of this.#uploads) {
      if (now - upload.first >= UPLOAD_WAIT_MS) {
        this.#drop(opId, "incomplete");
      }
    }
  }

  #drop(opId: string, code: ResultCode): void {
    const upload = this.#uploads.get(opId);
    this.#uploads.delete(opId);
    if (upload !== undefined) {
      this.#log("voice.take", { outcome: "refused", code, parts: upload.parts.size });
      this.#answer(upload.socket, opId, code);
    }
  }

  #openTake(row: Row): Uint8Array | undefined {
    if (row.takeVersion === undefined || !this.#host.keys.holds("core")) {
      return undefined;
    }
    const chunks = this.#sql
      .exec("SELECT bytes FROM call_voice_take ORDER BY idx")
      .toArray()
      .map((each) => (each.bytes instanceof ArrayBuffer ? new Uint8Array(each.bytes) : new Uint8Array()));
    if (chunks.length === 0) {
      return undefined;
    }
    try {
      return this.#host.keys.open(takeContext(row.takeVersion), joinTake(chunks));
    } catch (error) {
      this.#log("voice.take", { outcome: "unread", error: errorName(error) });
      return undefined;
    }
  }

  #takesToday(now: number): number {
    this.#sql.exec("DELETE FROM call_voice_takes WHERE at < ?", now - 24 * 60 * 60_000);
    return Number(this.#sql.exec("SELECT count(*) AS n FROM call_voice_takes").one().n);
  }

  #takeOp(): boolean {
    const now = this.#host.now();
    this.#ops = [...this.#ops.filter((at) => at > now - 60_000), now];
    return this.#ops.length <= OPS_A_MINUTE;
  }

  #answer(socket: WebSocket, opId: string, code?: ResultCode): void {
    this.#host.sendTo(socket, { type: "voice_clone_result", opId, ...(code === undefined ? { outcome: "done" } : { outcome: "refused", code }) });
  }

  #told(): void {
    this.#host.broadcast(this.frame());
  }

  #row(): Row | undefined {
    const row = this.#sql.exec("SELECT * FROM call_voice WHERE slot = 1").toArray()[0];
    if (row === undefined) {
      return undefined;
    }
    const num = (value: SqlStorageValue | undefined): number | undefined => (value === null || value === undefined ? undefined : Number(value));
    const str = (value: SqlStorageValue | undefined): string | undefined => (value === null || value === undefined ? undefined : String(value));
    const formats: readonly VoiceFormat[] = ["webm", "m4a", "ogg", "wav", "mp3"];
    return {
      state: (["making", "ready", "failed", "deleting"] as const).find((each) => each === row.state) ?? "failed",
      madeAt: num(row.made_at),
      until: num(row.until),
      cloneId: str(row.clone_id),
      cloneName: str(row.clone_name),
      voice: str(row.voice),
      askedAt: num(row.asked_at),
      polledAt: num(row.polled_at),
      takeVersion: num(row.take_version),
      takeFormat: formats.find((each) => each === row.take_format),
    };
  }

  #update(changes: Record<string, SqlStorageValue>): void {
    const names = Object.keys(changes);
    if (names.length > 0) {
      this.#sql.exec(`UPDATE call_voice SET ${names.map((name) => `${name} = ?`).join(", ")} WHERE slot = 1`, ...names.map((name) => changes[name] ?? null));
    }
  }
}

/** Our name for a clone at the provider: random, never the person's, and how a clone is found again while it is made. */
function cloneName(): string {
  return `${CLONE_NAME_PREFIX}${encodeBase64url(crypto.getRandomValues(new Uint8Array(12)))}`;
}
