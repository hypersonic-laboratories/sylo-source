// Phone calls for a Sylo on the person's computer, run by its relay (the home spec, rules 55 to 64). The line needs a public address and our
// numbers, keys and money, so a home Sylo's calls run here, in the person's Durable Object in relay mode, for as long as each one lasts:
// - the computer asks for a call's policy and lookup (`call_prepare`), then places it with the device's approval or the person's envelope
//   (`call_place`), which this relay checks itself with the core against its own pinned chain, taking every member it dials and briefs the
//   call with from the signed action object alone, never from the computer's word;
// - the calls desk a Sylo in the cloud uses (../calls.ts) then runs the call: the dial policy again, the dial, the line's events, each turn
//   through Sylo's model under the account's own ledger and Sparks, the caps and the end. Its person-facing side is the computer's: the desk's
//   `call` and `call_line` frames go to the computer (`call_frame`), which keeps the call and tells its devices; its notes, Ends and answers
//   come back (`call_op`, `call_answer`);
// - an ended call's words and record, sealed here with no secret to the `conversation` scope's public key, and its recording's parts, sealed by
//   the call's own object, are held for the computer (`call_ended`) and taken by it a piece at a time (`call_get`) until it answers
//   `call_ack`, or for seven days;
// - a device's End while the computer is away comes to this relay as a request proof (rule 63, `stop`), which ends the call at the line.
//
// The brief and the transcript live in memory, and at rest only in the desk's checkpoint, sealed to the call's own key, which lives in memory
// and at the line alone, and is deleted when the call ends. What this relay seals of a call it seals to the scope's public key, which it can't
// open again: the keyring below remembers, in memory and for this start alone, what it sealed, so the desk reads its own words back while the
// call lasts. What stays in storage after a call is content-free: the columns the person's limits count (when it was dialled, an HMAC of the
// number, the pool number, the line's time and cost), and the envelope's uses and the stops' nonces. Logs hold ids, codes, counts and sizes.

import { readNumber } from "@sylo/call/dial-policy";
import { CommandError } from "@sylo/cli/command";
import { type Envelopes, envelopeRow } from "@sylo/cli/transcendence";
import type { TraceKey } from "@sylo/crypto";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { type CallResultFrame, DEFAULT_CALL_SETTINGS, type CallSettings as KeptSettings, liveCallStates } from "@sylo/protocol/client/call";
import { encodeServerFrame } from "@sylo/protocol/client/codec";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { LEGACY_SOURCE } from "@sylo/protocol/client/work-source";
import { approvedOf } from "../approvals.ts";
import type { CallKeys, CallsDesk, CallsHost, CallWork, RemoteEnding } from "../calls.ts";
import type { Log } from "../log.ts";
import type { CallRecordings } from "../phone/recordings.ts";
import type { Resealed, SealingContext } from "../sealed-store.ts";
import { sparksOf } from "../sparks.ts";
import type { HeadSource, SyloKeys } from "../sylo-keys.ts";
import { synced } from "../within.ts";
import { CALLS_MINOR, DATA_CALL, dataMessage, MAX_MOVE_PIECE_BYTES, type ToHomeFrame, type ToRelayFrame } from "./frames.ts";
import type { RelaySides } from "./relay.ts";

/** How long an ended call waits for the computer to take it (rule 61), as a mailbox item waits (rule 22). */
export const ENDING_KEEP_MS = 7 * 24 * 60 * 60_000;
/** How far a stop's proof's time may be from the relay's clock, and how long its nonce is remembered to refuse it twice (rule 63). */
export const STOP_SKEW_MS = 5 * 60_000;
const STOP_NONCES_KEPT_MS = 2 * STOP_SKEW_MS;
/** How many stops one account may send in a minute (rule 63). */
const STOPS_A_MINUTE = 30;
/** A day, for the envelope's day of uses at the relay, which counts the person's day in UTC (rule 57). */
const DAY_MS = 86_400_000;
const USES_KEPT_MS = 3 * DAY_MS;

/** The relay's own tables: what it holds for the computer, the envelope's uses it counts, and the stops' nonces (rule 13). */
export const RELAY_CALL_TABLES = ["relay_call_endings", "relay_call_envelopes", "relay_call_stops"] as const;

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS relay_call_endings (
    call_id TEXT PRIMARY KEY,
    at INTEGER NOT NULL,
    outcome TEXT NOT NULL,
    seconds INTEGER NOT NULL,
    ended INTEGER NOT NULL,
    answered INTEGER,
    placed TEXT,
    voicemail INTEGER NOT NULL,
    usd REAL NOT NULL,
    version INTEGER NOT NULL,
    audio INTEGER NOT NULL,
    words BLOB NOT NULL,
    record BLOB
  );
  CREATE TABLE IF NOT EXISTS relay_call_envelopes (call_id TEXT PRIMARY KEY, envelope_id TEXT NOT NULL, at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS relay_call_stops (nonce TEXT PRIMARY KEY, at INTEGER NOT NULL);
`;

/** What the desk at the relay is built on, which the person's object gives: the line, the meter, the model, the call's own media. */
export type RelayDeskBase = Pick<
  CallsHost,
  "storage" | "log" | "slot" | "line" | "rates" | "ops" | "media" | "spend" | "now" | "model" | "serialize" | "failed"
>;

export interface RelayCallsSides {
  readonly base: RelayDeskBase;
  /** The object's chain, in an instance that makes no activation: it verifies, and seals to public keys, and holds no key of the person's. */
  readonly keys: SyloKeys;
  readonly heads: HeadSource;
  readonly log: Log;
  /** When this object's storage began, which a call's approval is checked against (crypto objects rule 78). */
  readonly since: () => number;
  /** The recordings the call's own object handed over, kept here until the computer takes them. */
  readonly recordings: Pick<CallRecordings, "parts" | "partBytes" | "forget">;
  /** Sends a frame on the open tunnel when its minor carries calls; false when none is open. */
  readonly toHome: (frame: ToHomeFrame) => boolean;
  /** Sends a data message on the open tunnel. */
  readonly toHomeData: (bytes: Uint8Array) => void;
  /** Sets the object's alarm again, which asks `due` when the calls next need it: the relay owns the alarm in relay mode. */
  readonly schedule: () => void;
  /** Makes the desk over its host (../calls.ts): a function, so a test builds the same desk. */
  readonly desk: (host: CallsHost) => CallsDesk;
}

/** Thrown when the desk asks to read words this relay sealed before it last started: they are gone, and the desk goes on without them. */
export class RelayWordsGone extends Error {
  constructor() {
    super("words sealed before this start are no longer held");
    this.name = "RelayWordsGone";
  }
}

/**
 * The desk's keys at a relay: the call's own key, made and used in the core as everywhere; and the `conversation` scope's public key, which
 * seals with no secret (crypto objects rule 23's sealing to the current epoch), so the person's computer and devices can open what it seals and
 * this relay can't. What it sealed in this start it keeps in memory, to give back the desk's own words while the call lasts; a call's go once
 * it ends.
 */
export class RelayCallKeys implements CallKeys {
  readonly #keys: SyloKeys;
  readonly #sealed = new Map<string, { readonly envelope: Uint8Array; readonly plaintext: Uint8Array; readonly id: string }>();

  constructor(keys: SyloKeys) {
    this.#keys = keys;
  }

  holds(scope: Parameters<SyloKeys["holds"]>[0]): boolean {
    return scope === "conversation" && this.#keys.conversationKey() !== undefined;
  }

  seal(ctx: SealingContext, plaintext: Uint8Array): Uint8Array {
    const envelope = this.#keys.sealToWait(ctx, plaintext);
    this.#sealed.set(nameOf(ctx), { envelope, plaintext: plaintext.slice(), id: "id" in ctx ? ctx.id : "" });
    return envelope;
  }

  sealToWait(ctx: SealingContext, plaintext: Uint8Array): Uint8Array {
    return this.seal(ctx, plaintext);
  }

  sealWaiting(): Resealed {
    return { ok: false, code: "scope_not_granted" };
  }

  open(ctx: SealingContext, envelope: Uint8Array): Uint8Array {
    const held = this.#sealed.get(nameOf(ctx));
    if (held === undefined || !sameBytes(held.envelope, envelope)) {
      throw new RelayWordsGone();
    }
    return held.plaintext.slice();
  }

  createCallKey(): TraceKey {
    return this.#keys.createCallKey();
  }

  importCallKey(file: Uint8Array): TraceKey | undefined {
    return this.#keys.importCallKey(file);
  }

  sealCallCheckpoint(key: TraceKey, id: string, plaintext: Uint8Array): Uint8Array {
    return this.#keys.sealCallCheckpoint(key, id, plaintext);
  }

  openCallCheckpoint(key: TraceKey, id: string, envelope: Uint8Array): Uint8Array | undefined {
    return this.#keys.openCallCheckpoint(key, id, envelope);
  }

  /** The call ended: what was sealed of it is no longer held, here or anywhere this relay can read. */
  forget(callId: string): void {
    for (const [name, held] of this.#sealed) {
      if (held.id === callId || held.id.startsWith(`${callId}-`)) {
        this.#sealed.delete(name);
      }
    }
  }
}

type PlaceOutcome = Extract<ToHomeFrame, { type: "call_placed" }>["outcome"];
type PlaceExtra = { readonly run?: string; readonly refusal?: string; readonly code?: string };

/** A held ending's row, as `relay_call_endings` keeps it. */
interface HeldEnding {
  readonly callId: string;
  readonly at: number;
  readonly ending: RemoteEnding;
}

/** A call's piece the computer asks for (rule 62): its record, or one of its recording's parts with what the record names it by. */
type Piece =
  | {
      readonly ok: true;
      readonly bytes: Uint8Array;
      readonly part?: { readonly id: string; readonly blob: string; readonly sequence: number; readonly offsetMs: number; readonly lengthMs: number };
    }
  | { readonly ok: false; readonly code: string };

export class RelayCalls {
  readonly #sides: RelayCallsSides;
  readonly #keyring: RelayCallKeys;
  readonly desk: CallsDesk;
  readonly #sql: SqlStorage;
  /** The ask wait each call was placed with (rule 57), for as long as this start holds the call. */
  readonly #askWaits = new Map<string, number>();
  /** Numbers on the person's own list as the computer says (rule 56): taken only where this deployment honours the list (client protocol, rule 921). */
  readonly #allowed = new Set<string>();
  #stops: number[] = [];
  #wordsGoneLogged: boolean = false;
  /** When the desk last asked to be woken: the earliest of its live calls' deadlines, as it reckons them each time. */
  #due: number | undefined;

  constructor(sides: RelayCallsSides) {
    this.#sides = sides;
    this.#keyring = new RelayCallKeys(sides.keys);
    this.#sql = sides.base.storage.sql;
    this.#sql.exec(SCHEMA);
    const base = sides.base;
    this.desk = sides.desk({
      ...base,
      keys: this.#keyring,
      envelopes: { placedUnder: (call) => this.#sql.exec("SELECT 1 FROM relay_call_envelopes WHERE call_id = ?", call).toArray().length > 0 },
      settings: {
        current: () => this.#settings(),
        autoDelete: () => DEFAULT_CALL_SETTINGS.autoDelete,
        askWait: (callId) => this.#askWaits.get(callId),
      },
      // The person's own voice is made and kept by the computer's Sylo, which doesn't make one yet: a call there speaks in Sylo's first voice.
      voice: { ready: () => false, ownVoice: () => undefined, refresh: () => undefined },
      // The call's run, its messages, its outcome and its pushes are the computer's, from the frames and the ending it is handed.
      runs: { open: async () => true, end: async () => undefined, has: () => true, hold: async () => undefined },
      say: async () => undefined,
      notifyAsk: () => undefined,
      rekey: () => undefined,
      sent: () => undefined,
      deleteBlob: async () => true,
      personName: () => undefined,
      toRun: async () => true,
      toTurns: () => undefined,
      notify: () => undefined,
      broadcast: (frame) => this.#broadcast(frame),
      sendTo: () => undefined,
      wakeAt: (at) => {
        this.#due = this.#due === undefined ? at : Math.min(this.#due, at);
        sides.schedule();
      },
      ended: (callId) => this.#ended(callId),
      failed: (error) => this.#failed(error),
    });
  }

  /** Whether this relay places calls: the line is configured here (rule 55). */
  get offered(): boolean {
    return this.desk.offered;
  }

  /** A frame of the computer's about a call (rules 56, 57, 60, 61 and 62). */
  async frame(frame: Extract<ToRelayFrame, { type: `call_${string}` }>): Promise<void> {
    switch (frame.type) {
      case "call_prepare":
        await this.#prepare(frame);
        return;
      case "call_place":
        await this.#place(frame);
        return;
      case "call_op":
        await this.#op(frame);
        return;
      case "call_answer":
        await this.desk.answered({ callId: frame.call, askId: frame.ask }, frame.text, frame.chosen?.split(","));
        return;
      case "call_ack":
        this.#acked(frame.call, frame.refused);
        return;
      case "call_get":
        this.#piece(frame.id, frame.call, frame.piece, frame.offset);
        return;
    }
  }

  /** A tunnel whose minor carries calls opened (rules 59 and 61): each live call as it stands now, then every ending held. */
  tunnelOpened(minor: number): void {
    if (minor < CALLS_MINOR) {
      return;
    }
    for (const frame of this.desk.syncFrames(Number.MAX_SAFE_INTEGER)) {
      if ((frame.type === "call" && liveCallStates.has(frame.state)) || frame.type === "call_line") {
        this.#broadcast(frame);
      }
    }
    for (const held of this.#held()) {
      this.#offer(held);
    }
  }

  /** When the calls next need the object's alarm: the desk's next deadline, or the oldest ending's seven days. */
  due(): number | undefined {
    const oldest = this.#held()[0];
    const times = [this.#due, oldest === undefined ? undefined : oldest.at + ENDING_KEEP_MS].filter((at): at is number => at !== undefined);
    return times.length === 0 ? undefined : Math.min(...times);
  }

  /** The object's alarm: the desk's live calls, then endings past their seven days (rule 61). */
  async alarm(): Promise<void> {
    // The desk asks again for what it still needs, as it reckons it now.
    this.#due = undefined;
    await this.desk.alarm();
    const now = this.#sides.base.now();
    for (const held of this.#held().filter((each) => each.at <= now - ENDING_KEEP_MS)) {
      this.#drop(held.callId);
      this.#sides.log("home.call", { step: "ending_expired" });
    }
    this.#sql.exec("DELETE FROM relay_call_stops WHERE at < ?", now - STOP_NONCES_KEPT_MS);
    this.#sql.exec("DELETE FROM relay_call_envelopes WHERE at < ?", now - USES_KEPT_MS);
    this.#sides.schedule();
  }

  /**
   * Rule 63: a device's End while the computer may be away, as a request proof by a device the newest head lists, made for this route, this
   * call and an empty body, its time within five minutes of this relay's clock and its nonce never seen. It ends the call as End does.
   */
  async stop(input: { readonly call: string; readonly proof: Uint8Array; readonly method: string; readonly target: string }): Promise<{
    readonly status: number;
    readonly body: Readonly<Record<string, string>>;
  }> {
    const now = this.#sides.base.now();
    this.#stops = [...this.#stops.filter((at) => at > now - 60_000), now];
    if (this.#stops.length > STOPS_A_MINUTE) {
      return { status: 429, body: { error: "rate_limited" } };
    }
    const keys = this.#sides.keys;
    // The body's own hash, which the request digest covers; not Sylo protocol crypto.
    const bodyDigest = new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array()));
    const check = () => keys.verifyRequestProof({ proof: input.proof, method: input.method, target: input.target, bodyDigest });
    if (!(await keys.loadChain(this.#sides.heads))) {
      return { status: 503, body: { error: "unavailable" } };
    }
    let verified = check();
    if (!verified.ok && verified.code === "unknown_bundle_head" && (await keys.loadChain(this.#sides.heads, true))) {
      verified = check();
    }
    if (!verified.ok) {
      this.#sides.log("home.call", { step: "stop_refused", code: verified.code });
      return { status: 401, body: { error: "unauthenticated", detail: verified.code } };
    }
    if (Math.abs(verified.at - now) > STOP_SKEW_MS) {
      this.#sides.log("home.call", { step: "stop_refused", code: "stale" });
      return { status: 401, body: { error: "unauthenticated", detail: "stale" } };
    }
    const taken = this.#sql.exec("INSERT OR IGNORE INTO relay_call_stops (nonce, at) VALUES (?, ?)", encodeBase64url(verified.nonce), now);
    if (taken.rowsWritten === 0) {
      this.#sides.log("home.call", { step: "stop_refused", code: "replayed" });
      return { status: 409, body: { error: "replayed" } };
    }
    let answer: CallResultFrame | undefined;
    await this.desk.endCall(
      (frame) => {
        answer = frame;
      },
      { type: "call_end", opId: "stop", callId: input.call },
    );
    this.#sides.log("home.call", { step: "stop", outcome: answer?.outcome ?? "none", code: answer?.code });
    return { status: 200, body: answer?.outcome === "done" ? { outcome: "done" } : { outcome: "refused", code: answer?.code ?? "not_found" } };
  }

  /** The account's purge, or a wipe: every call's state goes, and what was held for the computer. */
  async forget(): Promise<void> {
    await this.desk.forget();
    for (const held of this.#held()) {
      this.#sides.recordings.forget(held.callId);
    }
    for (const table of RELAY_CALL_TABLES) {
      this.#sql.exec(`DELETE FROM ${table}`);
    }
  }

  // Inside.

  /** Rule 56: the desk's policy and the paid lookup, booked in the ledger here; nothing about the call is kept but what the desk counts. */
  async #prepare(frame: Extract<ToRelayFrame, { type: "call_prepare" }>): Promise<void> {
    const answer = (members: Omit<Extract<ToHomeFrame, { type: "call_prepared" }>, "type" | "id">) =>
      this.#sides.toHome({ type: "call_prepared", id: frame.id, ...members });
    if (!this.desk.offered) {
      answer({ error: "unavailable" });
      return;
    }
    const read = readNumber(frame.to);
    if (frame.allowed && read.ok) {
      this.#allowed.add(read.number.e164);
    }
    try {
      const prepared = await this.desk
        .phoneFor(NO_WORK)
        .prepare({ to: frame.to, name: frame.name, ...(frame.key === undefined ? {} : { key: frame.key }) }, AbortSignal.timeout(60_000));
      if (prepared.ok) {
        answer({ call: prepared.call, to: prepared.to, line: prepared.line, records: this.#sides.base.media.records() });
      } else {
        answer({ refused: prepared.refusal });
      }
    } catch (error) {
      if (!(error instanceof CommandError)) {
        this.#failed(error);
      }
      answer({ error: "unavailable" });
    }
  }

  /**
   * Rule 57: what placed the call checked here, in the core, against this relay's pinned chain, before anything is dialled. With an approval,
   * crypto objects rule 163's checks for this call's id and one use; under an envelope, the commands spec's rule 119 row with this relay's own
   * count of the day's uses, recorded before the dial. Every member the desk dials and briefs the call with is the signed object's.
   */
  async #place(frame: Extract<ToRelayFrame, { type: "call_place" }>): Promise<void> {
    const answer = (outcome: PlaceOutcome, extra: PlaceExtra = {}) => this.#placed(frame.id, outcome, extra);
    if (!this.desk.offered) {
      answer("unavailable");
      return;
    }
    const keys = this.#sides.keys;
    const action = decodeBase64url(frame.action);
    let approved: ReturnType<typeof approvedOf>;
    try {
      approved = approvedOf(keys, action ?? new Uint8Array());
    } catch {
      answer("not_approved", { code: "malformed" });
      return;
    }
    if (action === undefined || approved.action.kind !== "call" || approved.action.connection !== frame.call) {
      answer("not_approved", { code: "wrong_call" });
      return;
    }
    const refusal = await this.#proven(frame, action, approved.action.run);
    if (refusal !== undefined) {
      if (refusal === "twice") {
        answer("interrupted");
      } else {
        answer("not_approved", { code: refusal });
      }
      return;
    }
    await this.#dial(frame, approved);
  }

  /** The desk's dial of a call whose proof passed (rule 57), under the use's key the signed object gives, answered as it ended. */
  async #dial(frame: Extract<ToRelayFrame, { type: "call_place" }>, approved: ReturnType<typeof approvedOf>): Promise<void> {
    const answer = (outcome: PlaceOutcome, extra: PlaceExtra = {}) => this.#placed(frame.id, outcome, extra);
    const keys = this.#sides.keys;
    const { members } = approved.action;
    if (members.line === "allowed" && typeof members.to === "string") {
      // The device approved this call as one to a number on the person's own list; the desk still asks whether this deployment honours it.
      this.#allowed.add(members.to);
    }
    this.#askWaits.set(frame.call, frame.askWait);
    // No run is opened here (`runs.open` is the computer's), so nothing reads the source: the computer's Sylo stamps the call's run, from the card it opened.
    const work: CallWork = { origin: frame.origin, id: approved.action.run, thread: () => frame.thread, source: () => LEGACY_SOURCE };
    const key = encodeBase64url(keys.useKey(approved.idem, 1));
    let dialled: Awaited<ReturnType<ReturnType<CallsDesk["phoneFor"]>["dial"]>>;
    try {
      dialled = await this.desk.phoneFor(work).dial({ id: frame.call, run: approved.action.run, members }, key, AbortSignal.timeout(60_000));
    } catch (error) {
      if (!(error instanceof CommandError)) {
        this.#failed(error);
      }
      this.#settled(frame.call);
      answer("unavailable");
      return;
    }
    switch (dialled.outcome) {
      case "dialled": {
        const run = this.desk.runOf(frame.call);
        answer("dialled", run === undefined ? {} : { run });
        return;
      }
      case "refused":
        this.#settled(frame.call);
        answer("refused", { refusal: dialled.refusal });
        return;
      case "interrupted":
        this.#settled(frame.call);
        answer("interrupted");
        return;
    }
  }

  /** The answer to a place (rule 57), and its content-free line. */
  #placed(id: number, outcome: PlaceOutcome, extra: PlaceExtra): void {
    this.#sides.toHome({ type: "call_placed", id, outcome, ...extra });
    this.#sides.log("home.call", {
      step: "place",
      outcome,
      ...(extra.code === undefined ? {} : { code: extra.code }),
      ...(extra.refusal === undefined ? {} : { refusal: extra.refusal }),
    });
  }

  /** The proof's checks (rule 57): undefined when it places the call, `twice` for a call placed already, or the refusal's code. */
  async #proven(frame: Extract<ToRelayFrame, { type: "call_place" }>, action: Uint8Array, run: string): Promise<string | undefined> {
    const keys = this.#sides.keys;
    if (frame.approval !== undefined) {
      const approval = decodeBase64url(frame.approval);
      if (approval === undefined) {
        return "malformed";
      }
      const verified = await keys.verifyCallApproval({ approval, action, call: frame.call, run, used: 0, since: this.#sides.since() }, this.#sides.heads);
      return verified.ok ? undefined : verified.code;
    }
    const envelope = decodeBase64url(frame.envelope ?? "");
    if (envelope === undefined) {
      return "malformed";
    }
    const row = await envelopeRow({ kind: "call", connection: frame.call, encoded: action, outside: false }, this.#envelopes(envelope));
    if (row.row === "place") {
      return undefined;
    }
    return row.row === "twice" ? "twice" : `envelope_${row.why}`;
  }

  /**
   * The commands spec's rule 119 row with what this relay can see: the envelope the device signed, checked now against the pinned chain, its caps
   * against this relay's own count of the calls placed under it today. The person's level and where the work came from are the computer's word,
   * and only an envelope the person signed, unexpired and within its caps, places anything.
   */
  #envelopes(bytes: Uint8Array): Envelopes {
    const keys = this.#sides.keys;
    const used = (envelope: string): number => {
      const now = this.#sides.base.now();
      return Number(this.#sql.exec("SELECT count(*) AS n FROM relay_call_envelopes WHERE envelope_id = ? AND at >= ?", envelope, now - (now % DAY_MS)).one().n);
    };
    return {
      level: async () => "transcendence",
      current: async () => {
        const verified = await keys.verifyEnvelope(bytes, this.#sides.heads);
        if (!verified.ok) {
          this.#sides.log("home.call", { step: "envelope_refused", code: verified.code });
          return undefined;
        }
        return encodeBase64url(verified.id);
      },
      used: async (envelope) => used(envelope),
      covers: async (_envelope, action, count) => {
        const covered = keys.coversCall({ envelope: bytes, action, used: count });
        if (!covered.ok) {
          throw new Error(`the crypto core refused an envelope's cover: ${covered.code}`);
        }
        return covered.covers || covered.why === null ? { covers: true } : { covers: false, why: covered.why };
      },
      record: async (envelope, call, count) => {
        const storage = this.#sides.base.storage;
        const recorded = storage.transactionSync((): "recorded" | "placed" | "moved" => {
          if (this.#sql.exec("SELECT 1 FROM relay_call_envelopes WHERE call_id = ?", call).toArray().length > 0) {
            return "placed";
          }
          if (used(envelope) !== count) {
            return "moved";
          }
          this.#sql.exec("INSERT INTO relay_call_envelopes (call_id, envelope_id, at) VALUES (?, ?, ?)", call, envelope, this.#sides.base.now());
          return "recorded";
        });
        if (recorded === "recorded") {
          // The use is on disk before the call can be dialled (rule 119).
          await synced(storage);
        }
        return recorded;
      },
    };
  }

  /** Rule 60: a note or End from the computer, answered with the desk's own result. */
  async #op(frame: Extract<ToRelayFrame, { type: "call_op" }>): Promise<void> {
    const reply = (result: CallResultFrame) => {
      this.#sides.toHome({ type: "call_result", id: frame.id, outcome: result.outcome, ...(result.code === undefined ? {} : { code: result.code }) });
    };
    const opId = `relay-${frame.id}`;
    if (frame.op === "end") {
      await this.desk.endCall(reply, { type: "call_end", opId, callId: frame.call });
    } else if (frame.text === undefined) {
      this.#sides.toHome({ type: "call_result", id: frame.id, outcome: "refused", code: "refused" });
    } else {
      await this.desk.note(reply, { type: "call_note", opId, callId: frame.call, text: frame.text });
    }
  }

  /** The desk's frames: a call's and its lines go to the computer, which tells its devices (rule 59); the rest are the computer's own to make. */
  #broadcast(frame: ServerFrame): void {
    if (frame.type === "call" || frame.type === "call_line") {
      this.#sides.toHome({ type: "call_frame", frame: encodeServerFrame(frame) });
    }
  }

  /**
   * A call ended (rule 61): its words and record copied into the relay's own table, as the desk sealed them with no secret, and the desk's own
   * copies dropped at once with what it remembered of them; the computer is offered it now, or on its next tunnel.
   */
  #ended(callId: string): void {
    const ending = this.desk.handoff(callId);
    this.#keyring.forget(callId);
    this.#askWaits.delete(callId);
    if (ending !== undefined) {
      this.#sql.exec(
        `INSERT OR IGNORE INTO relay_call_endings (call_id, at, outcome, seconds, ended, answered, placed, voicemail, usd, version, audio, words, record)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        callId,
        this.#sides.base.now(),
        ending.outcome,
        ending.seconds,
        ending.endedAt,
        ending.answeredAt ?? null,
        ending.placed ?? null,
        ending.leftVoicemail ? 1 : 0,
        ending.usd,
        ending.version,
        ending.audio ? 1 : 0,
        ending.words.slice().buffer,
        ending.record === undefined ? null : ending.record.slice().buffer,
      );
    }
    this.desk.release(callId);
    const held = this.#held().find((each) => each.callId === callId);
    if (held !== undefined) {
      this.#offer(held);
    }
    this.#sides.schedule();
  }

  /** A call that never went out, or was cut off at its dial: its words go, and the computer's answer to the place says how it ended. */
  #settled(callId: string): void {
    if (!this.desk.isLive(callId)) {
      this.#keyring.forget(callId);
      this.#askWaits.delete(callId);
      this.desk.release(callId);
    }
  }

  #offer(held: HeldEnding): void {
    const { ending } = held;
    const parts = this.#sides.recordings.parts(held.callId).length;
    this.#sides.toHome({
      type: "call_ended",
      call: held.callId,
      outcome: ending.outcome,
      seconds: ending.seconds,
      ended: ending.endedAt,
      version: ending.version,
      words: encodeBase64url(ending.words),
      record: ending.record?.length ?? 0,
      parts,
      sparks: sparksOf(ending.usd),
      ...(ending.answeredAt === undefined ? {} : { answered: ending.answeredAt }),
      ...(ending.placed === undefined ? {} : { placed: ending.placed }),
      ...(ending.leftVoicemail ? { voicemail: true } : {}),
    });
  }

  /** Rule 62: a piece of an ended call held here, from `offset`; piece 0 is its record, piece n its recording's n-th part. */
  #piece(id: number, callId: string, index: number, offset: number): void {
    const piece = this.#pieceOf(callId, index);
    if (!piece.ok || offset >= piece.bytes.length) {
      this.#sides.toHome({ type: "call_piece", id, refused: piece.ok ? "out_of_range" : piece.code });
      return;
    }
    const part = piece.part;
    this.#sides.toHome({
      type: "call_piece",
      id,
      size: piece.bytes.length,
      ...(part === undefined ? {} : { part: part.id, blob: part.blob, sequence: part.sequence, offsetMs: part.offsetMs, lengthMs: part.lengthMs }),
    });
    this.#sides.toHomeData(dataMessage(DATA_CALL, id, piece.bytes.subarray(offset, offset + MAX_MOVE_PIECE_BYTES)));
  }

  #pieceOf(callId: string, index: number): Piece {
    const held = this.#held().find((each) => each.callId === callId);
    if (held === undefined) {
      return { ok: false, code: "no_call" };
    }
    if (index === 0) {
      return held.ending.record === undefined ? { ok: false, code: "no_part" } : { ok: true, bytes: held.ending.record };
    }
    const part = this.#sides.recordings.parts(callId)[index - 1];
    const bytes = part === undefined ? undefined : this.#sides.recordings.partBytes(callId, part.id);
    if (part === undefined || bytes === undefined) {
      return { ok: false, code: "no_part" };
    }
    return { ok: true, bytes, part: { id: part.id, blob: part.blob, sequence: index - 1, offsetMs: part.offsetMs, lengthMs: part.lengthMs } };
  }

  /** `call_ack` (rule 61): the computer kept the call, or won't; either way the relay lets go of it. */
  #acked(callId: string, refused: string | undefined): void {
    if (this.#held().some((each) => each.callId === callId)) {
      this.#drop(callId);
      this.#sides.log("home.call", { step: refused === undefined ? "ending_taken" : "ending_refused", ...(refused === undefined ? {} : { code: refused }) });
    }
  }

  #drop(callId: string): void {
    this.#sql.exec("DELETE FROM relay_call_endings WHERE call_id = ?", callId);
    this.#sides.recordings.forget(callId);
  }

  #held(): HeldEnding[] {
    return this.#sql
      .exec("SELECT * FROM relay_call_endings ORDER BY at")
      .toArray()
      .map((row) => ({
        callId: String(row.call_id),
        at: Number(row.at),
        ending: {
          callId: String(row.call_id),
          outcome: String(row.outcome) as RemoteEnding["outcome"],
          seconds: Number(row.seconds),
          endedAt: Number(row.ended),
          leftVoicemail: row.voicemail === 1,
          usd: Number(row.usd),
          version: Number(row.version),
          audio: row.audio === 1,
          words: row.words instanceof ArrayBuffer ? new Uint8Array(row.words) : new Uint8Array(),
          record: row.record instanceof ArrayBuffer ? new Uint8Array(row.record) : undefined,
          ...(typeof row.answered === "number" ? { answeredAt: row.answered } : {}),
          ...(row.placed === "approval" || row.placed === "envelope" ? { placed: row.placed } : {}),
        },
      }));
  }

  /** The settings the desk proposes and places a call with at the relay: the defaults, with the numbers the computer said are on the person's list. */
  #settings(): KeptSettings {
    const allowed = [...this.#allowed].map((number) => ({ number, label: "Allowed", agreed: 0 }));
    return { ...DEFAULT_CALL_SETTINGS, ...(allowed.length === 0 ? {} : { allowed }) };
  }

  #failed(error: unknown): void {
    if (error instanceof RelayWordsGone) {
      // Words sealed before this start: the desk goes on without them (a restart mid-call), said once.
      if (!this.#wordsGoneLogged) {
        this.#wordsGoneLogged = true;
        this.#sides.log("home.call", { step: "words_gone" });
      }
      return;
    }
    this.#sides.base.failed(error);
  }
}

/** The relay's prepare names no turn or run: the computer's own does, and a call's work is the one it is placed with (rule 57). */
const NO_WORK: CallWork = Object.freeze({ origin: "turn", id: "relay", thread: () => undefined, source: () => LEGACY_SOURCE });

function nameOf(ctx: SealingContext): string {
  return JSON.stringify(ctx);
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
}

/** The relay's view of the calls (../home/relay.ts): their frames, each tunnel it may tell, and when they next need the alarm. */
export function relayCallsPlug(calls: RelayCalls): NonNullable<RelaySides["calls"]> {
  return {
    get offered() {
      return calls.offered;
    },
    frame: (frame) => calls.frame(frame),
    tunnelOpened: (minor) => calls.tunnelOpened(minor),
    due: () => calls.due(),
  };
}
