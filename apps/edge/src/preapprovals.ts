// A connection's pre-approval (the commands spec, rules 159 to 162; the client protocol, rules 801 to 808; the crypto objects spec, rules 220
// to 224). A device signs one for a connected account with a presence key, and renews it with a device key while the person uses the app;
// this desk keeps the newest of each, checks each consequential action of the person's own work against it through the crypto core, and holds
// a covered action 20 seconds, which any device may cancel, before it goes out with no card. Anything else is proposed with its approval card,
// which offers Always approve where a pre-approval could cover it.
//
// Storage holds content-free metadata in the clear: the signed pre-approvals and renewals (an account's id, a version, counts and times, no
// words of the person's), each use (the action object's id, the connection, the pre-approval's id, when), and each hold's state; a hold's action
// object is sealed, as an approval card's is.

import { localMinutes } from "@sylo/call/dial-policy";
import { type ApprovedAction, holdsCard } from "@sylo/cli/approval";
import { CommandError } from "@sylo/cli/command";
import type { Outcome } from "@sylo/cli/command-line";
import type { Approvals, PendingApproval, PlacedAction, Proposal } from "@sylo/cli/context";
import { formatError } from "@sylo/cli/output";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import {
  type HeldCancelFrame,
  type HeldFrame,
  HOLD_MS,
  MAX_PREAPPROVALS,
  PREAPPROVAL_CEILING_MS,
  type PreapprovalDismissFrame,
  type PreapprovalItem,
  type PreapprovalRenewFrame,
  type PreapprovalResultFrame,
  type PreapprovalSetFrame,
} from "@sylo/protocol/client/preapproval";
import { approvedOf, asTape, CARRY_OUT_MS, type Work } from "./approvals.ts";
import type { Standing } from "./connectors/connectors.ts";
import { errorName, type Log, logEvent } from "./log.ts";
import type { RecordContext, Sealer } from "./sealed-store.ts";
import type { HeadSource, SyloKeys } from "./sylo-keys.ts";
import { synced } from "./within.ts";

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS preapprovals (
    connection TEXT PRIMARY KEY,
    id TEXT NOT NULL,
    object BLOB NOT NULL,
    renewal BLOB,
    first INTEGER NOT NULL,
    period INTEGER NOT NULL,
    per_day INTEGER NOT NULL,
    perms INTEGER NOT NULL,
    exp INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS preapproval_uses (
    action_id TEXT PRIMARY KEY,
    connection TEXT NOT NULL,
    preapproval TEXT NOT NULL,
    at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS preapproval_uses_by_connection ON preapproval_uses (connection, at);
  CREATE TABLE IF NOT EXISTS preapproval_holds (
    held_id TEXT PRIMARY KEY,
    state TEXT NOT NULL CHECK (state IN ('holding', 'sending', 'cancelled', 'sent', 'stopped')),
    outcome TEXT CHECK (outcome IN ('done', 'failed', 'interrupted')),
    connection TEXT NOT NULL,
    origin TEXT NOT NULL CHECK (origin IN ('turn', 'run')),
    work TEXT NOT NULL,
    thread TEXT,
    until INTEGER NOT NULL,
    ended_at INTEGER,
    scope TEXT NOT NULL CHECK (scope IN ('conversation', 'core')),
    sealed BLOB NOT NULL
  );
`;

/** The tables the desk writes, for checks that read all of a Sylo's storage. */
export const PREAPPROVAL_TABLES = ["preapprovals", "preapproval_uses", "preapproval_holds"] as const;

/** Uses and ended holds older than this count toward no day in any zone and are shown in no sync, and go. */
const KEPT_MS = 3 * 24 * 60 * 60_000;
/** How long an ended hold is still in each sync (client protocol, rule 806). */
const HELD_SYNC_MS = 24 * 60 * 60_000;
/** How often the uses are counted again when another use came in between the count and the record; then the card settles it (rule 161). */
const RECOUNTS = 3;
const IDEM_BYTES = 16;
const HELD_ID_BYTES = 12;
const RECORD_KIND = "approval";

/** What a call reads of an action whose use was recorded before: never carried out twice (rule 161). */
const CARRIED_OUT_ALREADY = Object.freeze({
  code: "interrupted",
  message: "This action was carried out already, so it wasn't again.",
  hint: "Check whether it went through before proposing it again.",
});

/** The core's refusals that end a pre-approval for good: its window passed, its signer's device was removed, or its renewal no longer fits. */
const ENDING_CODES: readonly string[] = Object.freeze(["expired", "unknown_key", "wrong_parent", "bad_signature", "wrong_key_role", "wrong_account"]);

export type PreapprovalKeys = Pick<
  SyloKeys,
  "account" | "encodeAction" | "decodeObject" | "useKey" | "verifyPreapproval" | "coversPreapprovedAction" | "holds"
> &
  Sealer;

export interface PreapprovalHost {
  /** Where events go: Workers Logs, and your Sylo's record (client protocol, rule 166). Workers Logs alone when absent. */
  readonly log?: Log;
  readonly storage: DurableObjectStorage;
  readonly keys: PreapprovalKeys;
  /** Where newer heads of the account's chain come from, for a pre-approval naming a head the pin hasn't reached. */
  readonly heads: HeadSource;
  now(): number;
  /** The person's time zone, as a device reported it, where their day starts; UTC's while there is none. */
  zone(): string | undefined;
  /** Sends a frame to every connection whose minor reads it. */
  broadcast(frame: ServerFrame): void;
  /** Sends a frame to one connection. */
  sendTo(socket: WebSocket, frame: ServerFrame): void;
  /** Where a connection stands now: its permissions version and whether its `act` class is allowed and covered (connectors.ts). */
  standing(connection: string, signal: AbortSignal): Promise<Standing>;
  /** How long an action waits before it goes out: 20 seconds (rule 160); a test's shorter. */
  readonly holdMs?: number;
}

/** Carries out an action's second step with the use's idempotency key; an outcome, never a rejection but on abort. */
export type CarryOut = (command: string, action: ApprovedAction, key: string, signal: AbortSignal) => Promise<Outcome>;

/** Who started the work an action is proposed in (rule 159): the person, or outside content, whose work no pre-approval covers. */
export type Started = "person" | "outside";

interface Held {
  readonly connection: string;
  readonly id: string;
  readonly object: Uint8Array;
  readonly renewal: Uint8Array | undefined;
  readonly first: number;
  readonly period: number;
  readonly perDay: number;
  readonly perms: number;
  readonly exp: number;
}

type HoldState = "holding" | "sending" | "cancelled" | "sent" | "stopped";
type HoldEnd = "passed" | "cancelled" | "stopped";

interface Hold {
  readonly heldId: string;
  readonly state: HoldState;
  readonly outcome: HeldFrame["outcome"];
  readonly origin: Work["origin"];
  readonly work: string;
  readonly thread: string | undefined;
  readonly until: number;
  readonly scope: "conversation" | "core";
  readonly sealed: Uint8Array;
}

/** What `record` made of a use: recorded, the action carried out already, or another use came in since the count. */
type Recorded = "recorded" | "twice" | "moved";

/**
 * Whether a card of `proposal` offers Always approve: work the person started (`started`), an action a pre-approval could cover, and its connection holding
 * none now (`held`). An action that holds its card whatever covers it (`card`: an edit card, a change in HQ) is never held under a pre-approval, so it offers none.
 */
export function offersAlways(proposal: Proposal, started: Started, held: boolean): boolean {
  if (!holdsCard(proposal) || proposal.card === true || started !== "person" || proposal.kind === "purchase" || proposal.kind === "call") {
    return false;
  }
  if (proposal.kind === "send" && proposal.members.attachments !== undefined) {
    return false;
  }
  return !held;
}

export class Preapprovals {
  readonly #host: PreapprovalHost;
  readonly #log: Log;
  readonly #sql: SqlStorage;
  /** The holds this instance waits on, by id: ending one ends its wait. Memory only, so a restart sends nothing it held (rule 160). */
  readonly #waiting = new Map<string, (end: HoldEnd) => void>();

  constructor(host: PreapprovalHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
    this.#sql = host.storage.sql;
    this.#sql.exec(SCHEMA);
    this.#recover();
  }

  /**
   * The approvals a turn's or run's commands reach (`ctx.approvals`): in work the person started (`started`, read as each action is proposed),
   * an action a pre-approval covers is held, then carried out by `carryOut` with no card; any other goes to `cards`.
   */
  approvalsFor(work: Work, started: () => Started, cards: Approvals, carryOut: CarryOut): Approvals {
    return {
      propose: async (proposal, signal) => {
        // An action that reaches no one else and pays nothing opens no card, so no pre-approval holds it back (commands spec, rule 37).
        if (!holdsCard(proposal)) {
          return cards.propose(proposal, signal);
        }
        const placed = started() === "person" ? await this.#underPreapproval(work, proposal, carryOut, signal) : undefined;
        return placed ?? (await cards.propose(proposal, signal));
      },
    };
  }

  /**
   * Whether a card of `proposal` offers Always approve (client protocol, rule 807): work the person started, an action a pre-approval could
   * cover, and its connection holding none now.
   */
  offers(started: () => Started): (proposal: Proposal) => boolean {
    return (proposal) => offersAlways(proposal, started(), this.#live(proposal.connection) !== undefined);
  }

  /**
   * A device's `preapproval_set` (rule 801): the pre-approval checked against the chain, its connection's permissions version and its `act`
   * class read under a sub-intent, then kept in place of any held for that connection.
   */
  async set(socket: WebSocket, frame: PreapprovalSetFrame): Promise<void> {
    const { requestId, connection } = frame;
    const fail = (code: string): void => this.#result(socket, { type: "preapproval_result", requestId, connection, outcome: "failed", code });
    const object = decodeBase64url(frame.preapproval);
    if (object === undefined) {
      fail("malformed");
      return;
    }
    const verified = await this.#host.keys.verifyPreapproval({ preapproval: object }, this.#host.heads);
    if (!verified.ok) {
      fail(verified.code);
      return;
    }
    const value = verified;
    if (value.connection !== connection) {
      fail("wrong_connection");
      return;
    }
    const standing = await this.#host.standing(connection, new AbortController().signal);
    if (!standing.ok) {
      fail(standing.code);
      return;
    }
    if (!standing.act) {
      fail("level_too_low");
      return;
    }
    if (standing.version !== value.perms) {
      fail("stale");
      return;
    }
    this.#sql.exec(
      `INSERT INTO preapprovals (connection, id, object, renewal, first, period, per_day, perms, exp) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?)
       ON CONFLICT (connection) DO UPDATE SET id = excluded.id, object = excluded.object, renewal = NULL, first = excluded.first,
         period = excluded.period, per_day = excluded.per_day, perms = excluded.perms, exp = excluded.exp`,
      connection,
      encodeBase64url(value.id),
      buffer(object),
      value.first,
      value.exp - value.first,
      value.perDay,
      value.perms,
      value.exp,
    );
    this.#log("preapproval.set", { days: Math.round((value.exp - value.first) / 86_400_000), perDay: value.perDay, role: value.role });
    this.#result(socket, { type: "preapproval_result", requestId, connection, outcome: "set" });
    this.#tellAll();
  }

  /**
   * A device's `preapproval_renew` (rule 802): only while the window in force holds, checked with the pre-approval it names; kept in place
   * of the renewal held when it ends later. Never past 30 days from the pre-approval, which the core holds it to.
   */
  async renew(socket: WebSocket, frame: PreapprovalRenewFrame): Promise<void> {
    const { requestId, connection } = frame;
    const fail = (code: string): void => this.#result(socket, { type: "preapproval_result", requestId, connection, outcome: "failed", code });
    const held = this.#row(connection);
    if (held === undefined) {
      fail("not_found");
      return;
    }
    if (held.exp <= this.#host.now()) {
      this.#end(connection, "expired");
      fail("expired");
      return;
    }
    const renewal = decodeBase64url(frame.renewal);
    if (renewal === undefined) {
      fail("malformed");
      return;
    }
    const verified = await this.#host.keys.verifyPreapproval({ preapproval: held.object, renewal }, this.#host.heads);
    if (!verified.ok) {
      fail(verified.code);
      return;
    }
    // Checked again after the wait on the chain: a dismissal, a change of permissions or another renewal may have come meanwhile.
    const now = this.#row(connection);
    if (now === undefined || now.id !== held.id) {
      fail("not_found");
      return;
    }
    const later = verified.exp > now.exp;
    if (later) {
      this.#sql.exec("UPDATE preapprovals SET renewal = ?, exp = ? WHERE connection = ?", buffer(renewal), verified.exp, connection);
    }
    this.#log("preapproval.renewed", { later, role: verified.role });
    this.#result(socket, { type: "preapproval_result", requestId, connection, outcome: "renewed" });
    if (later) {
      this.#tellAll();
    }
  }

  /** A client's `preapproval_dismiss` (rule 804): it only takes away, so nothing is signed or checked. */
  dismiss(socket: WebSocket, frame: PreapprovalDismissFrame): void {
    this.#end(frame.connection, "dismissed");
    this.#result(socket, { type: "preapproval_result", requestId: frame.requestId, connection: frame.connection, outcome: "dismissed" });
  }

  /**
   * A client's `held_cancel` (rule 806): a hold still waiting ends `cancelled` and nothing goes out; one that isn't is sent back as it is.
   * `unknown` for a hold this desk doesn't keep, which the frame's sender is refused.
   */
  cancel(socket: WebSocket, frame: HeldCancelFrame): "taken" | "unknown" {
    const hold = this.#hold(frame.heldId);
    if (hold === undefined) {
      return "unknown";
    }
    const waiting = this.#waiting.get(frame.heldId);
    if (hold.state !== "holding" || waiting === undefined) {
      const shown = this.#frame(hold);
      if (shown !== undefined) {
        this.#host.sendTo(socket, shown);
      }
      return "taken";
    }
    waiting("cancelled");
    return "taken";
  }

  /** What rests on a connection's permissions ends with any change of them (connectors spec, rule 92). */
  permissionsChanged(connection: string): void {
    this.#end(connection, "permissions");
  }

  /** A connection removed takes its pre-approval with it (rule 804). */
  removed(connection: string): void {
    this.#end(connection, "removed");
  }

  /** The account purged: everything this desk keeps goes. */
  forget(): void {
    this.#sql.exec("DELETE FROM preapprovals");
    this.#sql.exec("DELETE FROM preapproval_uses");
    this.#sql.exec("DELETE FROM preapproval_holds");
  }

  /** What a connection's sync holds (rules 805 and 806): the pre-approvals that hold now, then the holds waiting and those ended lately. */
  syncFrames(): ServerFrame[] {
    const since = this.#host.now() - HELD_SYNC_MS;
    const holds = this.#holds("state IN ('holding', 'sending') OR ended_at >= ?", since).flatMap((hold) => {
      const frame = this.#frame(hold);
      return frame === undefined ? [] : [frame];
    });
    return [{ type: "preapprovals", items: this.#items() }, ...holds];
  }

  /**
   * Rule 159's check, before any card: the action held then carried out with no card when the connection's pre-approval covers it, or
   * undefined when it opens its card after all. A refusal of the core's, or a count that keeps moving, is a card too: the safe side.
   */
  async #underPreapproval(work: Work, proposal: Proposal, carryOut: CarryOut, signal: AbortSignal): Promise<PendingApproval | PlacedAction | undefined> {
    const held = this.#live(proposal.connection);
    // An action the person asked to see on a card (`sylo mail send --edit`) is never held, whatever the pre-approval covers.
    if (held === undefined || proposal.card === true || proposal.kind === "purchase" || proposal.kind === "call") {
      return undefined;
    }
    const host = this.#host;
    const encoded = host.keys.encodeAction({
      ...asTape(proposal.members),
      kind: proposal.kind,
      account: host.keys.account,
      run: work.id,
      idem: crypto.getRandomValues(new Uint8Array(IDEM_BYTES)),
      connection: proposal.connection,
    });
    if (!encoded.ok) {
      // The card's own path refuses an object the core won't encode, as it would anywhere.
      return undefined;
    }
    const standing = await host.standing(proposal.connection, signal);
    if (!standing.ok || !standing.act) {
      this.#log("preapproval.card", { why: standing.ok ? "level" : standing.code });
      return undefined;
    }
    const covered = await this.#covered(held, standing.version, { bytes: encoded.bytes, id: encodeBase64url(encoded.id) });
    if (!covered) {
      return undefined;
    }
    const command = `${proposal.namespace} ${proposal.action}`;
    return { placed: true, under: "preapproval", result: await this.#holdThenCarry(work, proposal.connection, command, encoded.bytes, carryOut, signal) };
  }

  /**
   * Whether the pre-approval covers the action, and its use recorded and on disk when it does. Counted again when another use came in
   * between the count and the record (rule 161). A pre-approval the core refuses for good, or whose permissions changed, ends here.
   */
  async #covered(held: Held, perms: number, action: { readonly bytes: Uint8Array; readonly id: string }): Promise<boolean> {
    for (let count = 0; count < RECOUNTS; count++) {
      const since = this.#dayStart();
      const used = this.#used(held.connection, since);
      if (!(await this.#covers(held, perms, action.bytes, used))) {
        return false;
      }
      const recorded = this.#record(held, action.id, used, since);
      if (recorded === "twice") {
        throw new CommandError(CARRIED_OUT_ALREADY);
      }
      if (recorded === "recorded") {
        // The use is on disk before the hold begins, so a restart can't send it again (rule 161).
        await synced(this.#host.storage);
        this.#tellAll();
        return true;
      }
    }
    this.#log("preapproval.card", { why: "moved" });
    return false;
  }

  /** The core's `covers_preapproved_action` with the day's uses so far; a refusal for good, or a change of permissions, ends the pre-approval. */
  async #covers(held: Held, perms: number, action: Uint8Array, used: number): Promise<boolean> {
    const covered = await this.#host.keys.coversPreapprovedAction(
      {
        preapproval: held.object,
        ...(held.renewal === undefined ? {} : { renewal: held.renewal }),
        action,
        perms,
        used,
        // Only work the person started reaches this check (rule 159); outside content's goes to its card before it.
        started: "person",
      },
      this.#host.heads,
    );
    if (covered.ok && covered.covers) {
      return true;
    }
    const why = covered.ok ? covered.why : covered.code;
    this.#log("preapproval.card", { why });
    if (why === "permissions") {
      this.#end(held.connection, "permissions");
    } else if (!covered.ok && ENDING_CODES.includes(why)) {
      this.#end(held.connection, why === "expired" ? "expired" : "refused");
    }
    return false;
  }

  /**
   * Rule 160's hold: shown to every device, then carried out once it passes, unless a device cancels it or the work that asked stops. What the
   * model reads of it, or the call's `declined` when cancelled.
   */
  async #holdThenCarry(work: Work, connection: string, command: string, bytes: Uint8Array, carryOut: CarryOut, signal: AbortSignal): Promise<string> {
    const host = this.#host;
    const heldId = encodeBase64url(crypto.getRandomValues(new Uint8Array(HELD_ID_BYTES)));
    const until = host.now() + (host.holdMs ?? HOLD_MS);
    const scope = host.keys.holds("conversation") ? "conversation" : "core";
    const sealed = host.keys.seal(context(heldId, scope), bytes);
    this.#sql.exec(
      `INSERT INTO preapproval_holds (held_id, state, connection, origin, work, thread, until, scope, sealed) VALUES (?, 'holding', ?, ?, ?, ?, ?, ?, ?)`,
      heldId,
      connection,
      work.origin,
      work.id,
      work.thread() ?? null,
      until,
      scope,
      buffer(sealed),
    );
    this.#told(heldId);
    const end = await this.#wait(heldId, until, signal);
    if (end !== "passed") {
      this.#settle(heldId, end === "cancelled" ? "cancelled" : "stopped");
      this.#log("preapproval.held_end", { state: end });
      if (end === "stopped") {
        throw signal.reason ?? new Error("the work that asked stopped");
      }
      throw new CommandError({
        code: "declined",
        message: `The person cancelled sylo ${command} before it went out, so nothing was sent.`,
        hint: "Don't do it again unless they ask.",
      });
    }
    this.#sql.exec("UPDATE preapproval_holds SET state = 'sending' WHERE held_id = ?", heldId);
    const approved = approvedOf(host.keys, bytes);
    const key = encodeBase64url(host.keys.useKey(approved.idem, 1));
    let outcome: Outcome;
    try {
      outcome = await carryOut(command, approved.action, key, AbortSignal.any([signal, AbortSignal.timeout(CARRY_OUT_MS)]));
    } catch (error) {
      this.#log("preapproval.cut", { error: errorName(error) });
      outcome = {
        text: formatError({
          code: "interrupted",
          message: "A restart or a lost answer cut this off, so it may or may not have taken effect.",
          hint: "Check whether it did before proposing it again.",
        }),
        error: "interrupted",
        action: command,
      };
    }
    const result = heldOutcome(outcome);
    this.#settle(heldId, "sent", result);
    this.#log("preapproval.held_end", { state: "sent", outcome: result });
    return outcome.text;
  }

  /** Waits for a hold's end: its time passing, a device's cancel, or the work that asked stopping. */
  #wait(heldId: string, until: number, signal: AbortSignal): Promise<HoldEnd> {
    return new Promise<HoldEnd>((resolve) => {
      const done = (end: HoldEnd): void => {
        clearTimeout(timer);
        signal.removeEventListener("abort", aborted);
        this.#waiting.delete(heldId);
        resolve(end);
      };
      const aborted = (): void => done("stopped");
      const timer = setTimeout(() => done("passed"), Math.max(0, until - this.#host.now()));
      this.#waiting.set(heldId, done);
      if (signal.aborted) {
        done("stopped");
        return;
      }
      signal.addEventListener("abort", aborted, { once: true });
    });
  }

  /** A hold ended: kept so, and sent to every device. */
  #settle(heldId: string, state: "cancelled" | "sent" | "stopped", outcome?: NonNullable<HeldFrame["outcome"]>): void {
    this.#sql.exec("UPDATE preapproval_holds SET state = ?, outcome = ?, ended_at = ? WHERE held_id = ?", state, outcome ?? null, this.#host.now(), heldId);
    this.#told(heldId);
  }

  /** Holds a restart cut off: one still waiting sent nothing, and one being carried out may or may not have taken effect. */
  #recover(): void {
    const now = this.#host.now();
    this.#sql.exec("UPDATE preapproval_holds SET state = 'stopped', ended_at = ? WHERE state = 'holding'", now);
    this.#sql.exec("UPDATE preapproval_holds SET state = 'sent', outcome = 'interrupted', ended_at = ? WHERE state = 'sending'", now);
    this.#sql.exec("DELETE FROM preapproval_holds WHERE ended_at < ?", now - KEPT_MS);
  }

  #told(heldId: string): void {
    const hold = this.#hold(heldId);
    const frame = hold === undefined ? undefined : this.#frame(hold);
    if (frame !== undefined) {
      this.#host.broadcast(frame);
    }
  }

  /** A hold as `held` says it; none when the keys its action object is sealed to aren't held now. */
  #frame(hold: Hold): HeldFrame | undefined {
    let action: Uint8Array;
    try {
      action = this.#host.keys.open(context(hold.heldId, hold.scope), hold.sealed);
    } catch {
      return undefined;
    }
    const state = hold.state === "sending" ? "holding" : hold.state;
    return {
      type: "held",
      heldId: hold.heldId,
      action: encodeBase64url(action),
      until: hold.until,
      state,
      ...(hold.outcome === undefined || state !== "sent" ? {} : { outcome: hold.outcome }),
      ...(hold.origin === "run" ? { runId: hold.work } : {}),
      ...(hold.thread === undefined ? {} : { thread: hold.thread }),
    };
  }

  /** Forgets a connection's pre-approval, if it holds one, and tells every device. */
  #end(connection: string, why: "dismissed" | "permissions" | "removed" | "expired" | "refused"): void {
    const ended = this.#sql.exec("DELETE FROM preapprovals WHERE connection = ?", connection).rowsWritten;
    if (ended > 0) {
      this.#log("preapproval.ended", { why });
      this.#tellAll();
    }
  }

  #tellAll(): void {
    this.#host.broadcast({ type: "preapprovals", items: this.#items() });
  }

  /** The pre-approvals that hold now, each with today's uses (rule 805); those whose window ended go first. */
  #items(): PreapprovalItem[] {
    const now = this.#host.now();
    const ended = this.#sql.exec("DELETE FROM preapprovals WHERE exp <= ?", now).rowsWritten;
    if (ended > 0) {
      this.#log("preapproval.ended", { why: "expired", count: ended });
    }
    const since = this.#dayStart();
    return this.#rows("1 = 1")
      .slice(0, MAX_PREAPPROVALS)
      .map((held) => ({
        connection: held.connection,
        id: held.id,
        perDay: held.perDay,
        used: this.#used(held.connection, since),
        perms: held.perms,
        first: held.first,
        period: held.period,
        ceiling: held.first + PREAPPROVAL_CEILING_MS,
        exp: held.exp,
      }));
  }

  #result(socket: WebSocket, frame: PreapprovalResultFrame): void {
    if (frame.outcome === "failed") {
      this.#log("preapproval.refused", { code: frame.code });
    }
    this.#host.sendTo(socket, frame);
  }

  /** The connection's pre-approval while its window holds. */
  #live(connection: string): Held | undefined {
    const held = this.#row(connection);
    return held !== undefined && held.exp > this.#host.now() ? held : undefined;
  }

  #row(connection: string): Held | undefined {
    return this.#rows("connection = ?", connection)[0];
  }

  #rows(where: string, ...values: SqlStorageValue[]): Held[] {
    return this.#sql
      .exec(`SELECT * FROM preapprovals WHERE ${where} ORDER BY connection`, ...values)
      .toArray()
      .map((row) => ({
        connection: String(row.connection),
        id: String(row.id),
        object: bytesOf(row.object),
        renewal: row.renewal === null ? undefined : bytesOf(row.renewal),
        first: Number(row.first),
        period: Number(row.period),
        perDay: Number(row.per_day),
        perms: Number(row.perms),
        exp: Number(row.exp),
      }));
  }

  #hold(heldId: string): Hold | undefined {
    return this.#holds("held_id = ?", heldId)[0];
  }

  #holds(where: string, ...values: SqlStorageValue[]): Hold[] {
    return this.#sql
      .exec(`SELECT * FROM preapproval_holds WHERE ${where} ORDER BY until`, ...values)
      .toArray()
      .map((row) => ({
        heldId: String(row.held_id),
        state: (["holding", "sending", "cancelled", "sent", "stopped"] as const).find((each) => each === row.state) ?? "stopped",
        outcome: (["done", "failed", "interrupted"] as const).find((each) => each === row.outcome),
        origin: row.origin === "run" ? "run" : "turn",
        work: String(row.work),
        thread: row.thread === null ? undefined : String(row.thread),
        until: Number(row.until),
        scope: row.scope === "core" ? "core" : "conversation",
        sealed: bytesOf(row.sealed),
      }));
  }

  /** The uses under pre-approvals of `connection` since `since`, the start of the person's day. */
  #used(connection: string, since: number): number {
    return Number(this.#sql.exec("SELECT count(*) AS n FROM preapproval_uses WHERE connection = ? AND at >= ?", connection, since).one().n);
  }

  /**
   * Records a use in one step, before the hold begins, when the day's uses are still `used`: so two actions at once can't both take the last
   * one (rule 161). An action whose id has a use already is `twice`, never carried out again.
   */
  #record(held: Held, actionId: string, used: number, since: number): Recorded {
    const now = this.#host.now();
    return this.#host.storage.transactionSync((): Recorded => {
      if (this.#sql.exec("SELECT 1 FROM preapproval_uses WHERE action_id = ?", actionId).toArray().length > 0) {
        return "twice";
      }
      if (this.#used(held.connection, since) !== used) {
        return "moved";
      }
      this.#sql.exec("INSERT INTO preapproval_uses (action_id, connection, preapproval, at) VALUES (?, ?, ?, ?)", actionId, held.connection, held.id, now);
      this.#sql.exec("DELETE FROM preapproval_uses WHERE at < ?", now - KEPT_MS);
      return "recorded";
    });
  }

  /** The start of the person's day at now: midnight in their zone, to the minute; UTC's for none or a zone the runtime doesn't know. */
  #dayStart(): number {
    const now = this.#host.now();
    let minutes: number;
    try {
      minutes = localMinutes(this.#host.zone() ?? "UTC", now);
    } catch {
      minutes = localMinutes("UTC", now);
    }
    return now - (now % 60_000) - minutes * 60_000;
  }
}

/** How carrying a held action out ended, as an approval card says it (client protocol, rule 95). */
function heldOutcome(outcome: Outcome): NonNullable<HeldFrame["outcome"]> {
  if (outcome.error === undefined) {
    return "done";
  }
  return outcome.error === "interrupted" ? "interrupted" : "failed";
}

function context(heldId: string, scope: "conversation" | "core"): RecordContext {
  if (scope === "core") {
    return { use: "record", scope: "core", kind: RECORD_KIND, id: `held-${heldId}`, version: 1 };
  }
  return { use: "record", scope: "conversation", kind: RECORD_KIND, id: `held-${heldId}`, version: 1 };
}

function bytesOf(value: SqlStorageValue | undefined): Uint8Array {
  return value instanceof ArrayBuffer ? new Uint8Array(value) : new Uint8Array();
}

function buffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.slice().buffer;
}
