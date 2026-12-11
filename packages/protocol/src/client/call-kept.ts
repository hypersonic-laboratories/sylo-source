// What a client holds of the person's kept calls and the call choices around them (docs/specs/client-protocol/v1.md, rules 708 to 720): the
// history read a page at a time (`calls_list`, `call_get`) and a call deleted (`call_delete`); the call settings, read in the sync and set whole
// at the version they were read at; the person's own voice, its take sent in parts with the signed consent on the first, deleted and brought
// back within its undo; and the Transcendence envelope a device signed, set or withdrawn. The session owns one and hands it frames.
//
// Every op is sent once, on a connection that takes it, and answered on that connection alone (rule 708): none is kept for the next one, so a
// connection that closes first tells each still out as `offline`, and the screen that asked may ask again. What it holds is the person's content
// (rule 724): kept in memory for the screens, never told to a log.

import { encodeBase64url } from "../base64url.ts";
import {
  ALLOWED_LINES_MINOR,
  CALL_MINOR,
  type CallRecordFrame,
  type CallResultFrame,
  type CallSettings,
  type CallSettingsFrame,
  type CallSettingsResultFrame,
  type CallsPageFrame,
  type EnvelopeFrame,
  type EnvelopeResultFrame,
  settingsForMinor,
  type VoiceCloneFrame,
  type VoiceCloneResultFrame,
} from "./call.ts";
import { encodeClientFrame, FrameError } from "./codec.ts";
import type { ChatEvent } from "./session.ts";
import { splitTake, type VoiceFormat } from "./voice.ts";

/** The kept-call ops a client sends: a page of the history, one call, a delete, the settings, a take of the voice, its delete and undo, the envelope. */
export type KeptCallOp = "list" | "get" | "delete" | "settings" | "voice_put" | "voice_delete" | "voice_restore" | "envelope";

/** One kept call read whole or in part (rule 711): what its `call_record` holds, without the frame's own members. */
export type CallRecord = Omit<CallRecordFrame, "type" | "opId">;

/**
 * What became of a kept-call op: `sent`; the server's `done` or `refused` with its code; or not sent: `offline` with no connection open,
 * `unsupported` on one below `CALL_MINOR`, `device_required` from a companion for what only a full device sends (rule 723), `malformed`
 * for what the codec refused.
 */
export type KeptCallOutcome = "sent" | "done" | "refused" | "offline" | "unsupported" | "device_required" | "malformed";

/** What the session tells of kept calls and their choices (`ChatEvent` lists each). */
export type KeptCallEvent = Extract<ChatEvent, { readonly kind: "calls_page" | "call_record" | "call_settings" | "voice_clone" | "envelope" | "call_kept_op" }>;

/** What the session lends: the connection as it stands, ids, and where frames and events go. */
export interface KeptCallLink {
  readonly open: () => boolean;
  readonly minor: () => number;
  /** Whether this connection is a companion's, which sends no deletes, settings, voice or envelope (rule 723). */
  readonly companion: () => boolean;
  readonly newId: () => string;
  readonly send: (wire: string) => void;
  readonly tell: (event: KeptCallEvent) => void;
  /** Signs a session first where the connection's Sylo needs one for what is sent next. */
  readonly signIfNeeded: () => void;
}

/** A take of the person's voice as a device recorded it (rule 716): its bytes, container and length, and the consent signed over it. */
export interface VoiceCloneTake {
  readonly bytes: Uint8Array;
  readonly format: VoiceFormat;
  readonly ms: number;
  /** The signed voice consent, base64url (the crypto objects spec's rule 164). */
  readonly consent: string;
}

const DEVICE_ONLY: ReadonlySet<KeptCallOp> = new Set(["delete", "settings", "voice_put", "voice_delete", "voice_restore", "envelope"]);

type ClientWire = Parameters<typeof encodeClientFrame>[0];

export class KeptCalls {
  readonly #link: KeptCallLink;
  /** The ops sent and not yet answered, by `opId`. */
  readonly #ops = new Map<string, { readonly op: KeptCallOp; readonly callId?: string }>();
  #settings: CallSettingsFrame | undefined;
  #voice: VoiceCloneFrame | undefined;
  #envelope: EnvelopeFrame | undefined;

  constructor(link: KeptCallLink) {
    this.#link = link;
  }

  /** Whether this connection carries kept calls: open, of `CALL_MINOR` or more (rule 723). */
  get takes(): boolean {
    return this.#link.open() && this.#link.minor() >= CALL_MINOR;
  }

  /** The call settings as the server last sent them (rule 714), or undefined before its sync names them. */
  get settings(): CallSettingsFrame | undefined {
    return this.#settings;
  }

  /** Where the person's own voice stands (rule 717), or undefined before the sync names it. */
  get voice(): VoiceCloneFrame | undefined {
    return this.#voice;
  }

  /** The Transcendence envelope as the server holds it (rule 720), or undefined before the sync names it. */
  get envelope(): EnvelopeFrame | undefined {
    return this.#envelope;
  }

  /** A page of the kept calls, those opened before `before` (rule 710). */
  list(before?: number, limit?: number): string | undefined {
    return this.#send("list", undefined, (opId) => ({
      type: "calls_list",
      opId,
      ...(before === undefined ? {} : { before }),
      ...(limit === undefined ? {} : { limit }),
    }));
  }

  /** One kept call, its transcript from line `from` on (rule 711). */
  get(callId: string, from?: number): string | undefined {
    return this.#send("get", callId, (opId) => ({ type: "call_get", opId, callId, ...(from === undefined ? {} : { from }) }));
  }

  /** Deletes one kept call, its transcript and its recording (rule 713). */
  delete(callId: string): string | undefined {
    return this.#send("delete", callId, (opId) => ({ type: "call_delete", opId, callId }));
  }

  /**
   * Sets the call settings whole, from those read at `version` (rule 715). On a connection below `ALLOWED_LINES_MINOR` they go without the
   * numbers the person allows, which it may not send and whose list the server keeps as it holds it (rule 920).
   */
  setSettings(version: number, settings: CallSettings): string | undefined {
    const sent = settingsForMinor(settings, this.#link.minor());
    return this.#send("settings", undefined, (opId) => ({ type: "call_settings_set", opId, version, settings: sent }));
  }

  /** Whether this connection carries the numbers the person allows (rules 919 to 921): it carries calls, at `ALLOWED_LINES_MINOR` or more. */
  get takesAllowedLines(): boolean {
    return this.takes && this.#link.minor() >= ALLOWED_LINES_MINOR;
  }

  /** Sends a take of the person's voice in its parts, the consent on the first (rule 716): one op, one `opId` in every part. */
  putVoice(take: VoiceCloneTake): string | undefined {
    const parts = splitTake(take.bytes);
    const opId = this.#link.newId();
    if (parts === undefined) {
      this.#link.tell({ kind: "call_kept_op", op: "voice_put", opId, outcome: "malformed" });
      return undefined;
    }
    return this.#sendMany("voice_put", undefined, opId, () =>
      parts.map((part, index) => ({
        type: "voice_clone_put",
        opId,
        part: index + 1,
        parts: parts.length,
        format: take.format,
        ms: take.ms,
        data: encodeBase64url(part),
        ...(index === 0 ? { consent: take.consent } : {}),
      })),
    );
  }

  /** Deletes the person's own voice, which waits for an undo (rule 718). */
  deleteVoice(): string | undefined {
    return this.#send("voice_delete", undefined, (opId) => ({ type: "voice_clone_delete", opId }));
  }

  /** Brings back the voice being deleted, while its undo lasts (rule 718). */
  restoreVoice(): string | undefined {
    return this.#send("voice_restore", undefined, (opId) => ({ type: "voice_clone_restore", opId }));
  }

  /** Sets the signed Transcendence envelope (base64url), or withdraws the one held when `envelope` is undefined (rule 719). */
  setEnvelope(envelope: string | undefined): string | undefined {
    return this.#send("envelope", undefined, (opId) => ({ type: "envelope_set", opId, ...(envelope === undefined ? {} : { envelope }) }));
  }

  #send(op: KeptCallOp, callId: string | undefined, frame: (opId: string) => ClientWire): string | undefined {
    const opId = this.#link.newId();
    return this.#sendMany(op, callId, opId, () => [frame(opId)]);
  }

  #sendMany(op: KeptCallOp, callId: string | undefined, opId: string, frames: () => ClientWire[]): string | undefined {
    const named = callId === undefined ? {} : { callId };
    const not = (outcome: KeptCallOutcome) => {
      this.#link.tell({ kind: "call_kept_op", op, opId, ...named, outcome });
      return undefined;
    };
    if (DEVICE_ONLY.has(op) && this.#link.companion()) {
      return not("device_required");
    }
    if (!this.takes) {
      return not(this.#link.open() ? "unsupported" : "offline");
    }
    let wires: string[];
    try {
      wires = frames().map((frame) => encodeClientFrame(frame));
    } catch (error) {
      if (!(error instanceof FrameError)) {
        throw error;
      }
      return not("malformed");
    }
    this.#ops.set(opId, { op, ...named });
    this.#link.signIfNeeded();
    for (const wire of wires) {
      this.#link.send(wire);
    }
    this.#link.tell({ kind: "call_kept_op", op, opId, ...named, outcome: "sent" });
    return opId;
  }

  /** An op's answer: told, and the op let go. Returns false for an `opId` this holder didn't send, which the live calls' holder may own. */
  #answered(opId: string, outcome: "done" | "refused", code: string | undefined): boolean {
    const op = this.#ops.get(opId);
    if (op === undefined) {
      return false;
    }
    this.#ops.delete(opId);
    this.#link.tell({
      kind: "call_kept_op",
      op: op.op,
      opId,
      ...(op.callId === undefined ? {} : { callId: op.callId }),
      outcome,
      ...(code === undefined ? {} : { code }),
    });
    return true;
  }

  /** A `call_result` (rule 708): true when it answered an op of this holder's. */
  callResultFrame(frame: CallResultFrame): boolean {
    return this.#answered(frame.opId, frame.outcome, frame.code);
  }

  callsPageFrame(frame: CallsPageFrame): void {
    if (this.#ops.get(frame.opId)?.op !== "list") {
      return;
    }
    this.#ops.delete(frame.opId);
    this.#link.tell({ kind: "calls_page", opId: frame.opId, calls: frame.calls, more: frame.more });
  }

  callRecordFrame(frame: CallRecordFrame): void {
    const op = this.#ops.get(frame.opId);
    // a record of another call than the one asked for answers nothing (rule 711)
    if (op?.op !== "get" || op.callId !== frame.callId) {
      return;
    }
    this.#ops.delete(frame.opId);
    const { type: _type, opId, ...record } = frame;
    this.#link.tell({ kind: "call_record", opId, record });
  }

  callSettingsFrame(frame: CallSettingsFrame): void {
    this.#settings = frame;
    this.#link.tell({ kind: "call_settings" });
  }

  callSettingsResultFrame(frame: CallSettingsResultFrame): void {
    this.#answered(frame.opId, frame.outcome, frame.code);
  }

  voiceCloneFrame(frame: VoiceCloneFrame): void {
    this.#voice = frame;
    this.#link.tell({ kind: "voice_clone" });
  }

  voiceCloneResultFrame(frame: VoiceCloneResultFrame): void {
    this.#answered(frame.opId, frame.outcome, frame.code);
  }

  envelopeFrame(frame: EnvelopeFrame): void {
    this.#envelope = frame;
    this.#link.tell({ kind: "envelope" });
  }

  envelopeResultFrame(frame: EnvelopeResultFrame): void {
    this.#answered(frame.opId, frame.outcome, frame.code);
  }

  /** The connection closed: no answer to an op still out will come, so each is told `offline`, for the screen to ask again. */
  disconnected(): void {
    for (const [opId, op] of [...this.#ops]) {
      this.#ops.delete(opId);
      this.#link.tell({ kind: "call_kept_op", op: op.op, opId, ...(op.callId === undefined ? {} : { callId: op.callId }), outcome: "offline" });
    }
  }

  /**
   * A `welcome` opened the connection: the sync names the settings, the voice and the envelope again (rule 709). A connection below
   * `CALL_MINOR` names none, so what was read on an earlier one is let go: none of it is the server's word there.
   */
  welcomed(): void {
    if (this.#link.minor() >= CALL_MINOR) {
      return;
    }
    const held = [this.#settings, this.#voice, this.#envelope];
    this.#settings = undefined;
    this.#voice = undefined;
    this.#envelope = undefined;
    if (held[0] !== undefined) {
      this.#link.tell({ kind: "call_settings" });
    }
    if (held[1] !== undefined) {
      this.#link.tell({ kind: "voice_clone" });
    }
    if (held[2] !== undefined) {
      this.#link.tell({ kind: "envelope" });
    }
  }
}
