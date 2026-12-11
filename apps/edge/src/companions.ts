// Browsers under a grant, and the device list (client protocol, rules 250 to 260; key release spec, rules 53 to 55). A browser holds no key of
// the person's: its connection opens only once a companion proof its session key signed over the connection's challenge verifies under the
// grant a full device signed for it. Your Sylo then redeems the grant's keys at the key-release Worker for this activation, logs the release
// in the Unlock Log, and holds the keys while a proven connection of that browser is open and two minutes after. A grant ends when a device
// cancels it, at its `exp`, or once its signer is removed, and every connection under it is closed at once.
//
// What this keeps in storage is public or content-free: each grant a connection proved (a signed web intent) with its times, when each full
// device last sent a session, and the release entries this Sylo appends to the Unlock Log, sealed. The keys live only in the `SyloKeys` the
// Durable Object holds in an instance field.
import type { CancelRecord, ChannelOpener } from "@sylo/crypto";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { encodeServerFrame } from "@sylo/protocol/client/codec";
import {
  COMPANION_MINOR,
  type CompanionEndReason,
  type CompanionFrame,
  closeCodes,
  type DevicesFrame,
  type ListedLogin,
  MAX_LISTED_DEVICES,
  MAX_LISTED_LOGINS,
} from "@sylo/protocol/client/frames";
import type { Redeemed, RedeemRequest } from "./keyrelease.ts";
import { HOME_RECEIPTS, type ReceiptKeys } from "./keyrelease.ts";
import type { Log } from "./log.ts";
import { minorOf, phaseOf, speechOf, trySend, whereOf } from "./sockets.ts";
import type { SyloBackend } from "./sylo-backend.ts";
import type { HeadSource, LiveIntent, OpenedRelease, SyloKeys } from "./sylo-keys.ts";

/** Every companion's connection carries this tag, beside the clients' own. */
export const COMPANION_TAG = "companion";
/** How long a grant's keys stay after the last proven connection of its browser closes (rule 252, provisional). */
export const GRANT_KEEP_MS = 2 * 60_000;
/** How long a login stays listed after it ended (rule 256, provisional). */
export const LOGIN_KEPT_MS = 30 * 86_400_000;

/** The tag of every connection opened under the grant whose id is `grant`, base64url. */
export function grantTag(grant: string): string {
  return `grant:${grant}`;
}

const SCHEMA = [
  // A grant a companion's connection proved: its signer, its times, and the signed web intent itself, which is public.
  "CREATE TABLE IF NOT EXISTS logins (grant_id TEXT PRIMARY KEY, device TEXT NOT NULL, exp INTEGER NOT NULL, first_at INTEGER NOT NULL, " +
    "last_at INTEGER, ended_at INTEGER, reason TEXT, intent BLOB NOT NULL, machine TEXT)",
  // When each full device last sent a session intent this Sylo took (rule 256's `seen`).
  "CREATE TABLE IF NOT EXISTS device_seen (device TEXT PRIMARY KEY, seen INTEGER NOT NULL)",
  // A grant's release entry for the Unlock Log, sealed, kept until the backend takes it and sent byte for byte again.
  "CREATE TABLE IF NOT EXISTS grant_logs (receipt TEXT PRIMARY KEY, body BLOB NOT NULL, logged INTEGER NOT NULL DEFAULT 0)",
] as const;

/** Every table this keeps, for checks that read all of it. */
export const COMPANION_TABLES = ["logins", "device_seen", "grant_logs"] as const;

/** What the key-release Worker's refusal of a grant ends it with (key release spec, rule 55); any other code refuses the connection. */
const ENDED_BY: Readonly<Record<string, CompanionEndReason>> = Object.freeze({ cancelled: "ended", expired: "expired", unknown_key: "removed" });

const encoder = new TextEncoder();

/** What became of a companion's proof: the connection opens, is refused with a code, or its grant has ended. */
export type Proved = { readonly ok: true } | { readonly ok: false; readonly refused: string } | { readonly ok: false; readonly ended: CompanionEndReason };

export interface CompanionsHost {
  readonly storage: DurableObjectStorage;
  readonly keys: SyloKeys;
  readonly log: Log;
  readonly now: () => number;
  readonly heads: HeadSource;
  /** The cancel records this Sylo keeps (crypto objects spec, rule 98). */
  readonly cancelled: () => readonly CancelRecord[];
  readonly redeem: (request: RedeemRequest) => Promise<Redeemed>;
  /** The key set this build carries, which a release's receipt is checked with; without one, no grant is redeemed. */
  /** What receipts are checked against: the build's key set, or at home the home device's key. */
  readonly keySet: ReceiptKeys | undefined;
  readonly backend: SyloBackend | undefined;
  /** Registers an intent with the backend before anything is read or written under it; false when the backend didn't take it. */
  readonly register: (intent: LiveIntent) => Promise<boolean>;
  /** Every connection of this object carrying `tag`. */
  readonly sockets: (tag: string) => readonly WebSocket[];
  /** A release moved the account's receipt chain on: `routines` lists its head (key release spec, rule 37). */
  readonly receiptTaken: (head: { readonly seq: number; readonly id: string }) => void;
  /** What the device list holds changed: every full client of minor 20 or more is told (rule 256). */
  readonly changed: () => void;
  /** A connection a grant's end closes: whatever it opened here, a live view among it, ends with it (rule 728). */
  readonly connectionEnded?: (socket: WebSocket) => void;
  /** A grant ended or was removed (rule 255): whatever it started that is not finished, a connection flow among it, ends with it. */
  readonly grantEnded?: (grant: string) => void;
}

interface LoginRow {
  readonly grant: string;
  readonly device: string;
  readonly exp: number;
  readonly first: number;
  readonly last: number | undefined;
  readonly machine: string | undefined;
  readonly ended: number | undefined;
  readonly reason: CompanionEndReason | undefined;
}

export class Companions {
  readonly #host: CompanionsHost;

  constructor(host: CompanionsHost) {
    this.#host = host;
    for (const statement of SCHEMA) {
      host.storage.sql.exec(statement);
    }
    // The computer a browser said it runs on (client protocol, rule 1103); a table made before it has no such column.
    if (
      !host.storage.sql
        .exec("PRAGMA table_info(logins)")
        .toArray()
        .some((column) => column.name === "machine")
    ) {
      host.storage.sql.exec("ALTER TABLE logins ADD COLUMN machine TEXT");
    }
  }

  get #sql(): SqlStorage {
    return this.#host.storage.sql;
  }

  /**
   * A companion's `companion` frame on a connection waiting for it (rule 251), checked in order: the grant's id against the one the edge
   * passed, then the proof against this connection's challenge, then, unless this activation holds the grant's keys, its redemption with the
   * proof at the key-release Worker, whose release is checked and logged before it is held.
   */
  async prove(frame: CompanionFrame, connection: { readonly grant?: string; readonly challenge?: string }): Promise<Proved> {
    const host = this.#host;
    const grant = decodeBase64url(frame.grant) ?? new Uint8Array();
    const proof = decodeBase64url(frame.proof) ?? new Uint8Array();
    const challenge = decodeBase64url(connection.challenge ?? "");
    const decoded = host.keys.decodeObject("intent", grant);
    // A grant that doesn't decode has no id to compare: the proof's check refuses it with the decoding's code.
    if (connection.grant === undefined || challenge === undefined || (decoded.ok && encodeBase64url(decoded.id) !== connection.grant)) {
      return this.#refused("wrong_intent");
    }
    const verified = await host.keys.verifyCompanion({ grant, proof, challenge, cancelled: host.cancelled() }, host.heads);
    if (!verified.ok) {
      return this.#refused(verified.code === "no_chain" ? "unavailable" : verified.code);
    }
    const id = encodeBase64url(verified.id);
    const held = host.keys.grants().some((live) => live.idText === id);
    if (!held) {
      const redeemed = await this.#redeem(id, grant, proof);
      if (!redeemed.ok) {
        return redeemed;
      }
    }
    this.#listed(id, verified.device, verified.exp, grant);
    host.log("companion.opened", { redeemed: !held });
    return { ok: true };
  }

  /**
   * At home, a browser's channel whose proof verified with the grant its inner `hello` brought (client protocol, rule 979): unless this
   * activation holds the grant's keys, the keeper releases them with the channel proof and the channel's hash (key release spec, rule 60),
   * then the login is listed as a connection's proof lists it in the cloud. The grant and the proof were checked before this is asked.
   */
  async proveChannel(input: {
    readonly opener: Extract<ChannelOpener, { readonly by: "grant" }>;
    readonly grant: Uint8Array;
    readonly proof: Uint8Array;
    readonly hash: Uint8Array;
  }): Promise<Proved> {
    const host = this.#host;
    const id = encodeBase64url(input.opener.grant);
    const held = host.keys.grants().some((live) => live.idText === id);
    if (!held) {
      const redeemed = await this.#redeem(id, input.grant, input.proof, input.hash);
      if (!redeemed.ok) {
        return redeemed;
      }
    }
    this.#listed(id, input.opener.device, input.opener.exp, input.grant);
    host.log("companion.opened", { redeemed: !held, through: "channel" });
    return { ok: true };
  }

  #listed(id: string, device: Uint8Array, exp: number, grant: Uint8Array): void {
    this.#sql.exec(
      "INSERT INTO logins (grant_id, device, exp, first_at, intent) VALUES (?, ?, ?, ?, ?) ON CONFLICT (grant_id) DO UPDATE SET last_at = NULL",
      id,
      encodeBase64url(device),
      exp,
      this.#host.now(),
      grant.slice().buffer,
    );
  }

  /** The grant's release for this activation, checked and logged (key release spec, rules 48 and 55), or what refused it. */
  async #redeem(id: string, grant: Uint8Array, proof: Uint8Array, hash?: Uint8Array): Promise<Proved> {
    const host = this.#host;
    const keySet = host.keySet;
    if (keySet === undefined || host.backend === undefined) {
      return this.#refused("unavailable");
    }
    const redeemed = await host.redeem({ intent: grant, activation: host.keys.activationKeyObject, proof, ...(hash === undefined ? {} : { hash }) });
    if (redeemed.kind === "unanswered") {
      return this.#refused("unavailable");
    }
    if (redeemed.kind === "refused") {
      const ended = redeemed.code === "intent_refused" && redeemed.detail !== undefined ? ENDED_BY[redeemed.detail] : undefined;
      if (ended === undefined) {
        return this.#refused(redeemed.code);
      }
      this.end(id, ended);
      return { ok: false, ended };
    }
    const opened = host.keys.openRelease({ receipt: redeemed.receipt, release: redeemed.release, intent: grant, keySet });
    if (!opened.ok) {
      return this.#refused(opened.code);
    }
    // At home the keeper logged the release before it answered (key release spec, rules 63 and 67), and so did a Worker that says so (rule 31).
    if (!(await host.register(opened.live)) || !(keySet === HOME_RECEIPTS || redeemed.logged || (await this.#logged(opened)))) {
      host.keys.dropRelease(opened.live);
      return this.#refused("unavailable");
    }
    host.receiptTaken({ seq: opened.seq, id: encodeBase64url(opened.receiptId) });
    return { ok: true };
  }

  /** The release's entry in the Unlock Log (backend API spec, rules 68 and 76): kept here until taken, and sent byte for byte again. */
  async #logged(opened: OpenedRelease): Promise<boolean> {
    const host = this.#host;
    const receipt = encodeBase64url(opened.receiptId);
    let [row] = this.#sql.exec("SELECT body, logged FROM grant_logs WHERE receipt = ?", receipt).toArray();
    if (row === undefined) {
      const sealed = host.keys.sealReleaseEntry(opened.live.receipt ?? new Uint8Array());
      if (!sealed.ok) {
        host.log("companion.unlogged", { code: sealed.code });
        return false;
      }
      const id = encodeBase64url(crypto.getRandomValues(new Uint8Array(16)));
      const body = encoder.encode(JSON.stringify({ id, envelope: encodeBase64url(sealed.envelope) }));
      this.#sql.exec("INSERT INTO grant_logs (receipt, body) VALUES (?, ?)", receipt, body.slice().buffer);
      row = { body: body.slice().buffer, logged: 0 };
    }
    if (row.logged === 1) {
      return true;
    }
    const answer = await host.backend?.appendLog(opened.live, row.body instanceof ArrayBuffer ? new Uint8Array(row.body) : new Uint8Array());
    if (answer?.ok !== true) {
      host.log("companion.unlogged", { code: answer?.ok === false ? answer.code : "no_backend" });
      return false;
    }
    this.#sql.exec("UPDATE grant_logs SET logged = 1 WHERE receipt = ?", receipt);
    return true;
  }

  #refused(code: string): Proved {
    this.#host.log("companion.refused", { code });
    return { ok: false, refused: code };
  }

  /** How many proven connections under the grant are open now, `closing` aside. */
  openUnder(grant: string, closing?: WebSocket): number {
    return this.#host.sockets(grantTag(grant)).filter((socket) => socket !== closing && phaseOf(socket) === "open" && socket.readyState === WebSocket.OPEN)
      .length;
  }

  /** A browser's companion under `grant` said the computer it runs on (client protocol, rule 1103): its id is kept with the grant, and the list is told. */
  said(grant: string, machine: string): void {
    const kept = this.#sql.exec("SELECT machine FROM logins WHERE grant_id = ?", grant).toArray()[0];
    if (kept !== undefined && kept.machine !== machine) {
      this.#sql.exec("UPDATE logins SET machine = ? WHERE grant_id = ?", machine, grant);
    }
    this.#host.changed();
  }

  /** The name the first open connection under `grant` gave its computer, which lasts as long as that connection. */
  #computerOf(grant: string): string | undefined {
    for (const socket of this.#host.sockets(grantTag(grant))) {
      const computer = socket.readyState === WebSocket.OPEN && phaseOf(socket) === "open" ? whereOf(socket)?.computer : undefined;
      if (computer !== undefined) {
        return computer;
      }
    }
    return undefined;
  }

  /** Whether `grant` is live now: a connection proved it, and it has not ended, been cancelled or removed, nor passed its `exp` (rule 255). */
  live(grant: string): boolean {
    return this.#rows("grant_id = ? AND ended_at IS NULL AND exp > ?", grant, this.#host.now()).length > 0;
  }

  /** A proven connection under `grant` closed: once none is left, the login's last close is now, and the two minutes start (rule 252). */
  closed(grant: string, closing: WebSocket): void {
    if (this.openUnder(grant, closing) > 0) {
      return;
    }
    this.#sql.exec("UPDATE logins SET last_at = ? WHERE grant_id = ? AND last_at IS NULL", this.#host.now(), grant);
    this.#host.changed();
  }

  /**
   * The awake timer's check of the grants, at `now`: one past its `exp` ends (rule 255), and the keys of one whose browser has had no proven
   * connection open for two minutes are dropped (rule 252). Answers whether any grant's keys went.
   */
  settle(now: number): boolean {
    const host = this.#host;
    let dropped = false;
    for (const row of this.#rows("ended_at IS NULL AND exp <= ?", now)) {
      dropped = this.end(row.grant, "expired") || dropped;
    }
    for (const live of host.keys.grants()) {
      const row = this.#rows("grant_id = ?", live.idText).at(0);
      if (live.exp <= now) {
        dropped = this.end(live.idText, "expired") || dropped;
      } else if (this.openUnder(live.idText) === 0 && now - (row?.last ?? 0) >= GRANT_KEEP_MS) {
        host.keys.dropRelease(live);
        host.log("companion.left", {});
        dropped = true;
      }
    }
    return dropped;
  }

  /**
   * Ends a grant (rule 255): each connection under it is told why and closed, its keys are dropped at once, and its login listed as ended. A
   * grant this Sylo never saw a connection prove is ended by none. Answers whether its keys were held.
   */
  end(grant: string, reason: CompanionEndReason): boolean {
    const host = this.#host;
    const sockets = host.sockets(grantTag(grant));
    for (const socket of sockets) {
      if (minorOf(socket) >= COMPANION_MINOR) {
        trySend(socket, encodeServerFrame({ type: "companion_end", reason }, speechOf(socket)));
      }
      tryClose(socket);
      host.connectionEnded?.(socket);
    }
    const live = host.keys.grants().find((held) => held.idText === grant);
    if (live !== undefined) {
      host.keys.dropRelease(live);
    }
    host.grantEnded?.(grant);
    const now = host.now();
    const marked = this.#sql.exec(
      "UPDATE logins SET ended_at = ?, reason = ?, last_at = coalesce(last_at, ?) WHERE grant_id = ? AND ended_at IS NULL",
      now,
      reason,
      now,
      grant,
    );
    if (marked.rowsWritten > 0 || sockets.length > 0 || live !== undefined) {
      host.log("companion.ended", { reason, connections: sockets.length });
      host.changed();
    }
    return live !== undefined;
  }

  /** The devices that signed the live grants, base64url: one the newest head doesn't list was removed, whatever list was kept of the head before. */
  signers(): string[] {
    return [...new Set(this.#rows("ended_at IS NULL").map((row) => row.device))];
  }

  /** The newest head no longer lists `devices`: every grant one of them signed ends (rule 258). Answers whether any grant's keys were held. */
  removed(devices: readonly string[]): boolean {
    let held = false;
    for (const device of devices) {
      for (const row of this.#rows("device = ? AND ended_at IS NULL", device)) {
        held = this.end(row.grant, "removed") || held;
      }
    }
    return held;
  }

  /**
   * A rotation was pinned: every live grant ends, whichever device id signed it, the kept device's own among them (crypto objects spec,
   * rules 52 and 341). An id decides nothing at a rotation, since the kept entry's id may have been listed before by whoever held the old
   * root key. Answers whether any grant's keys were held.
   */
  removedAll(): boolean {
    let held = false;
    for (const row of this.#rows("ended_at IS NULL")) {
      held = this.end(row.grant, "removed") || held;
    }
    return held;
  }

  /** This Sylo took a session intent `device` signed (rule 47): the device list's `seen` for it moves on. */
  sessionTaken(device: Uint8Array): void {
    this.#sql.exec(
      "INSERT INTO device_seen (device, seen) VALUES (?, ?) ON CONFLICT (device) DO UPDATE SET seen = max(seen, excluded.seen)",
      encodeBase64url(device),
      this.#host.now(),
    );
    this.#host.changed();
  }

  /**
   * The device list (rule 256): each full device the pinned head lists, with when it last sent a session, and the logins of the last 30
   * days, newest first, a login past its `exp` listed as expired. Ids, counts and times alone.
   */
  devicesFrame(): DevicesFrame {
    const now = this.#host.now();
    this.#sql.exec("DELETE FROM logins WHERE ended_at IS NOT NULL AND ended_at < ?", now - LOGIN_KEPT_MS);
    this.#sql.exec("UPDATE logins SET ended_at = exp, reason = 'expired', last_at = coalesce(last_at, exp) WHERE ended_at IS NULL AND exp <= ?", now);
    const seen = new Map(
      this.#sql
        .exec("SELECT device, seen FROM device_seen")
        .toArray()
        .map((row) => [String(row.device), Number(row.seen)] as const),
    );
    const devices = this.#host.keys
      .listedDevices()
      .slice(0, MAX_LISTED_DEVICES)
      .map((id) => {
        const device = encodeBase64url(id);
        const at = seen.get(device);
        return at === undefined ? { device } : { device, seen: at };
      });
    const logins = this.#rows("1 = 1 ORDER BY first_at DESC, grant_id LIMIT ?", MAX_LISTED_LOGINS).map((row): ListedLogin => {
      const open = row.ended === undefined ? this.openUnder(row.grant) : 0;
      const computer = open > 0 ? this.#computerOf(row.grant) : undefined;
      return {
        grant: row.grant,
        device: row.device,
        exp: row.exp,
        first: row.first,
        ...(open > 0 || row.last === undefined ? {} : { last: row.last }),
        open,
        ...(row.machine === undefined ? {} : { machine: row.machine }),
        ...(computer === undefined ? {} : { computer }),
        ...(row.ended === undefined || row.reason === undefined ? {} : { ended: row.ended, reason: row.reason }),
      };
    });
    return { type: "devices", devices, logins };
  }

  #rows(where: string, ...bindings: (string | number)[]): LoginRow[] {
    return this.#sql
      .exec(`SELECT grant_id, device, exp, first_at, last_at, ended_at, reason, machine FROM logins WHERE ${where}`, ...bindings)
      .toArray()
      .map((row) => ({
        grant: String(row.grant_id),
        device: String(row.device),
        exp: Number(row.exp),
        first: Number(row.first_at),
        last: row.last_at === null ? undefined : Number(row.last_at),
        machine: row.machine === null || row.machine === undefined ? undefined : String(row.machine),
        ended: row.ended_at === null ? undefined : Number(row.ended_at),
        reason: row.reason === "ended" || row.reason === "expired" || row.reason === "removed" ? row.reason : undefined,
      }));
  }
}

/** Closes a connection with 1008 (client protocol, rule 255), one that is closing already included. */
function tryClose(socket: WebSocket): void {
  try {
    socket.close(closeCodes.policy, "grant ended");
  } catch {
    // Closed meanwhile: its close event follows.
  }
}
