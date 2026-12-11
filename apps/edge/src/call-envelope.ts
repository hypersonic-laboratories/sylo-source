// The person's Transcendence envelope on your Sylo's side (client protocol, rules 719 and 720; crypto objects spec, rules 166 to 169; commands
// spec, rules 119 and 120). A full device signs it with a presence key and sends it with `envelope_set`; your Sylo checks it in the crypto core,
// keeps it sealed to `core`, and tells every connection that reads it. While the person's level is `transcendence`, the gate places a call it
// covers with no approval card: this desk is the host's side of that row (`Envelopes` in @sylo/cli/transcendence), each answer read now.
//
// Storage holds the envelope sealed, and beside it in the clear only what is content-free: its version, when it was set, its id (which each use
// is recorded under) and when it ends. Each use is the envelope's id, a call's id and a time, recorded durably before the call is dialled, so a
// restart can't give a day's last use twice and no call is placed twice.

import { localMinutes } from "@sylo/call/dial-policy";
import type { Envelopes } from "@sylo/cli/transcendence";
import type { VerifiedEnvelope } from "@sylo/crypto";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { type EnvelopeFrame, type EnvelopeResultFrame, type EnvelopeSetFrame, MAX_ENVELOPE_PER_DAY } from "@sylo/protocol/client/call";
import type { AutonomyLevel, ServerFrame } from "@sylo/protocol/client/frames";
import { type Log, logEvent } from "./log.ts";
import type { RecordContext } from "./sealed-store.ts";
import type { HeadSource, SyloKeys } from "./sylo-keys.ts";
import { synced } from "./within.ts";

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS call_envelope (
    slot INTEGER PRIMARY KEY CHECK (slot = 1),
    version INTEGER NOT NULL,
    at INTEGER NOT NULL,
    envelope_id TEXT,
    expires INTEGER,
    sealed BLOB
  );
  CREATE TABLE IF NOT EXISTS call_envelope_uses (
    call_id TEXT PRIMARY KEY,
    envelope_id TEXT NOT NULL,
    at INTEGER NOT NULL
  );
`;

/** The tables the desk writes, for checks that read all of a Sylo's storage. */
export const ENVELOPE_TABLES = ["call_envelope", "call_envelope_uses"] as const;

/** How many `envelope_set` a person may send in any 60 seconds (rule 719). */
const SETS_PER_MINUTE = 30;
/** The version of the envelope whose end every connection was told of, in the clear: a number alone. */
const TOLD_KEY = "call.envelope.told";
/** Uses older than this are of no day the gate counts, and go. */
const USES_KEPT_MS = 3 * 24 * 60 * 60_000;

export type EnvelopeKeys = Pick<SyloKeys, "holds" | "seal" | "open" | "verifyEnvelope" | "coversCall">;

export interface EnvelopeHost {
  readonly storage: DurableObjectStorage;
  readonly keys: EnvelopeKeys;
  readonly heads: HeadSource;
  readonly log?: Log;
  now(): number;
  /** The person's time zone, for the start of their day; UTC when unknown. */
  zone(): string | undefined;
  /** The person's level as the server reads it now; undefined when it can't be read (client protocol, rule 227). */
  level(): Promise<AutonomyLevel | undefined>;
  /** Sends a frame to every connection whose minor reads it. */
  broadcast(frame: ServerFrame): void;
  sendTo(socket: WebSocket, frame: ServerFrame): void;
  /** The devices are asked for a session: an `envelope_set` came while no keys were held. */
  rekey(): void;
  /** Asks to be called back (`alarm`) at `at`: when the envelope held ends. */
  wakeAt(at: number): void;
  /** The envelope held changed, or ended: what `autonomy` says the server acts at may have too. */
  changed(): void;
}

/** What is kept of the envelope: content-free metadata, and the envelope sealed when one is held. */
interface Held {
  readonly version: number;
  readonly at: number;
  readonly id?: string;
  readonly expires?: number;
  readonly sealed?: Uint8Array;
}

/** What the envelope's sealed record holds: the signed envelope as the device sent it, and its call part and end as the core read them. */
interface Opened {
  readonly bytes: Uint8Array;
  readonly call: VerifiedEnvelope["call"];
  readonly exp: number;
}

export class EnvelopeDesk {
  readonly #host: EnvelopeHost;
  readonly #log: Log;
  readonly #sql: SqlStorage;
  #sets: number[] = [];

  constructor(host: EnvelopeHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
    this.#sql = host.storage.sql;
    this.#sql.exec(SCHEMA);
  }

  /** A device's `envelope_set` (rule 719): checked in the core, kept sealed to `core`, told to every connection, answered on the sender's. */
  async set(socket: WebSocket, frame: EnvelopeSetFrame): Promise<void> {
    const answer = (code?: EnvelopeResultFrame["code"]): void => {
      this.#host.sendTo(socket, { type: "envelope_result", opId: frame.opId, ...(code === undefined ? { outcome: "done" } : { outcome: "refused", code }) });
    };
    if (!this.#host.keys.holds("core")) {
      this.#host.rekey();
      answer("no_keys");
      return;
    }
    const now = this.#host.now();
    this.#sets = [...this.#sets.filter((at) => at > now - 60_000), now];
    if (this.#sets.length > SETS_PER_MINUTE) {
      answer("busy");
      return;
    }
    const held = this.#held();
    if (frame.envelope === undefined) {
      if (held.sealed !== undefined) {
        this.#keep({ version: held.version + 1, at: now });
        this.#log("envelope.set", { outcome: "withdrawn" });
        await this.tell();
        this.#host.changed();
      }
      answer();
      return;
    }
    const bytes = decodeBase64url(frame.envelope);
    const verified = bytes === undefined ? undefined : await this.#host.keys.verifyEnvelope(bytes, this.#host.heads);
    if (bytes === undefined || verified === undefined || !verified.ok) {
      const code = verified !== undefined && !verified.ok && verified.code === "expired" ? "expired" : "invalid";
      this.#log("envelope.set", { outcome: "refused", code: verified !== undefined && !verified.ok ? verified.code : "malformed" });
      answer(code);
      return;
    }
    const version = held.version + 1;
    const plaintext = JSON.stringify({ envelope: encodeBase64url(bytes), call: verified.call, exp: verified.exp });
    const sealed = this.#host.keys.seal(context(version), new TextEncoder().encode(plaintext));
    this.#keep({ version, at: now, id: encodeBase64url(verified.id), expires: verified.exp, sealed });
    this.#log("envelope.set", { outcome: "kept", per_day: verified.call.perDay, minutes: verified.call.minutes });
    await this.tell();
    this.#host.changed();
    this.#host.wakeAt(verified.exp);
    answer();
  }

  /** The alarm: once the envelope held passes its time, every connection hears so, once. Answers when to wake for it, if it hasn't yet. */
  async alarm(): Promise<number | undefined> {
    const held = this.#held();
    if (held.sealed === undefined || held.expires === undefined) {
      return undefined;
    }
    if (held.expires > this.#host.now()) {
      return held.expires;
    }
    if (this.#host.storage.kv.get(TOLD_KEY) !== held.version && (await this.tell())) {
      this.#host.storage.kv.put(TOLD_KEY, held.version);
      this.#host.changed();
    }
    return undefined;
  }

  /** Tells every connection the envelope as it is now; nothing while the keys that open it aren't held. Answers whether it told them. */
  async tell(): Promise<boolean> {
    const frame = this.frame();
    if (frame !== undefined) {
      this.#host.broadcast(frame);
    }
    return frame !== undefined;
  }

  /** The `envelope` frame (rule 720), or undefined while the keys that open it aren't held. */
  frame(): EnvelopeFrame | undefined {
    const held = this.#held();
    const versioned = { version: held.version, ...(held.version === 0 ? {} : { at: held.at }) };
    if (held.sealed === undefined) {
      return { type: "envelope", state: "none", ...versioned };
    }
    const opened = this.#opened(held);
    if (opened === undefined) {
      return undefined;
    }
    const call = { ...opened.call };
    if (opened.exp <= this.#host.now()) {
      return { type: "envelope", state: "expired", ...versioned, expires: opened.exp, call };
    }
    const used = Math.min(call.perDay, MAX_ENVELOPE_PER_DAY, held.id === undefined ? 0 : this.#usedToday(held.id));
    return { type: "envelope", state: "active", ...versioned, expires: opened.exp, call, used };
  }

  /** Whether an envelope is held and in force by its time; the gate checks it against the chain again at each use. */
  inForce(): boolean {
    const held = this.#held();
    return held.sealed !== undefined && held.expires !== undefined && held.expires > this.#host.now();
  }

  /** The gate's host for one call's row (commands spec, rule 119): each answer read now, never cached across calls. */
  envelopes(): Envelopes {
    let current: { readonly bytes: Uint8Array; readonly id: string } | undefined;
    return {
      level: () => this.#host.level(),
      current: async () => {
        const held = this.#held();
        if (held.sealed === undefined || held.id === undefined) {
          return undefined;
        }
        const opened = this.#opened(held);
        if (opened === undefined) {
          return undefined;
        }
        // Checked again now against the pinned chain, a newer head first: a device the chain no longer lists stops its envelope (rule 168).
        const verified = await this.#host.keys.verifyEnvelope(opened.bytes, this.#host.heads);
        if (!verified.ok || encodeBase64url(verified.id) !== held.id) {
          this.#log("envelope.refused", { code: verified.ok ? "changed" : verified.code });
          return undefined;
        }
        current = { bytes: opened.bytes, id: held.id };
        return held.id;
      },
      used: async (envelope) => this.#usedToday(envelope),
      covers: async (envelope, action, used) => {
        if (current === undefined || current.id !== envelope) {
          throw new Error("an envelope's cover was asked for one the row didn't read");
        }
        const covered = this.#host.keys.coversCall({ envelope: current.bytes, action, used });
        if (!covered.ok) {
          throw new Error(`the crypto core refused an envelope's cover: ${covered.code}`);
        }
        return covered.covers || covered.why === null ? { covers: true } : { covers: false, why: covered.why };
      },
      record: async (envelope, call, used) => {
        const now = this.#host.now();
        const since = this.#dayStart(now);
        const recorded = this.#host.storage.transactionSync((): "recorded" | "placed" | "moved" => {
          if (this.#sql.exec("SELECT 1 FROM call_envelope_uses WHERE call_id = ?", call).toArray().length > 0) {
            return "placed";
          }
          const count = Number(this.#sql.exec("SELECT count(*) AS n FROM call_envelope_uses WHERE envelope_id = ? AND at >= ?", envelope, since).one().n);
          if (count !== used) {
            return "moved";
          }
          this.#sql.exec("INSERT INTO call_envelope_uses (call_id, envelope_id, at) VALUES (?, ?, ?)", call, envelope, now);
          this.#sql.exec("DELETE FROM call_envelope_uses WHERE at < ?", now - USES_KEPT_MS);
          return "recorded";
        });
        if (recorded === "recorded") {
          // The use is on disk before the call can be dialled (rule 119).
          await synced(this.#host.storage);
          this.#log("envelope.used", { used: used + 1 });
          await this.tell();
        }
        return recorded;
      },
    };
  }

  /** The envelope held as the device signed it, while it is in force and the keys that open it are held: what a home's relay checks again (the home spec, rule 57). */
  signed(): Uint8Array | undefined {
    const held = this.#held();
    if (!this.inForce()) {
      return undefined;
    }
    return this.#opened(held)?.bytes;
  }

  /** Whether the call `call` was placed under an envelope: its use is recorded. */
  placedUnder(call: string): boolean {
    return this.#sql.exec("SELECT 1 FROM call_envelope_uses WHERE call_id = ?", call).toArray().length > 0;
  }

  /** The account's purge or a wipe: the envelope and its uses go. */
  forget(): void {
    this.#sql.exec("DELETE FROM call_envelope");
    this.#sql.exec("DELETE FROM call_envelope_uses");
    this.#host.storage.kv.delete(TOLD_KEY);
  }

  #usedToday(envelope: string): number {
    const since = this.#dayStart(this.#host.now());
    return Number(this.#sql.exec("SELECT count(*) AS n FROM call_envelope_uses WHERE envelope_id = ? AND at >= ?", envelope, since).one().n);
  }

  /** The start of the person's day at `now`, in their time zone (UTC when unknown), to the minute. */
  #dayStart(now: number): number {
    let minutes: number;
    try {
      minutes = localMinutes(this.#host.zone() ?? "UTC", now);
    } catch {
      minutes = localMinutes("UTC", now);
    }
    return now - (now % 60_000) - minutes * 60_000;
  }

  #opened(held: Held): Opened | undefined {
    if (held.sealed === undefined || !this.#host.keys.holds("core")) {
      return undefined;
    }
    const parsed: unknown = JSON.parse(new TextDecoder().decode(this.#host.keys.open(context(held.version), held.sealed)));
    const record = typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
    const bytes = typeof record.envelope === "string" ? decodeBase64url(record.envelope) : undefined;
    const call = readCaps(record.call);
    if (bytes === undefined || call === undefined || typeof record.exp !== "number") {
      throw new Error("a sealed envelope lacks its members");
    }
    return { bytes, call, exp: record.exp };
  }

  #held(): Held {
    const row = this.#sql.exec("SELECT * FROM call_envelope WHERE slot = 1").toArray()[0];
    if (row === undefined) {
      return { version: 0, at: 0 };
    }
    return {
      version: Number(row.version),
      at: Number(row.at),
      ...(typeof row.envelope_id === "string" ? { id: row.envelope_id } : {}),
      ...(typeof row.expires === "number" ? { expires: row.expires } : {}),
      ...(row.sealed instanceof ArrayBuffer ? { sealed: new Uint8Array(row.sealed) } : {}),
    };
  }

  #keep(held: Held): void {
    this.#sql.exec(
      `INSERT INTO call_envelope (slot, version, at, envelope_id, expires, sealed) VALUES (1, ?, ?, ?, ?, ?)
       ON CONFLICT (slot) DO UPDATE SET version = excluded.version, at = excluded.at, envelope_id = excluded.envelope_id,
       expires = excluded.expires, sealed = excluded.sealed`,
      held.version,
      held.at,
      held.id ?? null,
      held.expires ?? null,
      held.sealed === undefined ? null : held.sealed.slice().buffer,
    );
  }
}

function readCaps(value: unknown): VerifiedEnvelope["call"] | undefined {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const { perDay, minutes, own, share } = value as Record<string, unknown>;
  return typeof perDay === "number" && typeof minutes === "number" && typeof own === "boolean" && typeof share === "boolean"
    ? { perDay, minutes, own, share }
    : undefined;
}

function context(version: number): RecordContext {
  return { use: "record", scope: "core", kind: "envelope", id: "transcendence", version };
}
