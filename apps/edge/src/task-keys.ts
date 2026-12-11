// A task's own key (docs/specs/key-release/v1.md, rules 18 and 69 to 72; client protocol, rules 1022 to 1027). A task started with `--long` is offered to the
// person's devices once; the device that answers signs a task intent with a presence key, and from then on this desk redeems it at the key-release Worker
// whenever the task has work to do and no session is held, so the task goes on through the session's hour, a deploy and a restart with no device connected.
//
// Storage holds content-free state alone: the task and its run, the scopes' names, the signed intent (a public object), its id and times, and the Unlock Log
// entries of the releases. The release's keys live in the activation only, held for that task alone: the object runs nothing else under them (`sylo.ts`).

import type { VerifiedIntent } from "@sylo/crypto";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { ServerFrame, TaskKeyFrame } from "@sylo/protocol/client/frames";
import { MAX_TASK_KEY_DAYS, TASK_KEY_MINOR } from "@sylo/protocol/client/frames";
import { cancelRecords, coreCancelRecords } from "./cancels.ts";
import { HOME_RECEIPTS, type ReceiptKeys, type Redeemed, type RedeemRequest } from "./keyrelease.ts";
import { type Log, logEvent } from "./log.ts";
import type { RegisterAnswer } from "./routines.ts";
import type { HeadSource, LiveIntent, OpenedRelease, SyloKeys } from "./sylo-keys.ts";

/**
 * How long an open request stays open: the minutes a person takes to answer a sheet they just asked for. A request is put to the connections open when the task
 * started and never to a later one (client protocol, rule 1022), so what outlasts these minutes is no live request and is closed.
 */
export const TASK_KEY_ASK_MS = 5 * 60_000;
/** Before a task intent's end this close, it is not redeemed: a release would outlive it. */
const EXPIRY_MARGIN_MS = 60_000;
/** How long to wait before asking again after the Worker or the backend gave no answer, the last repeated. */
export const TASK_REDEEM_RETRY_MS: readonly number[] = Object.freeze([30_000, 60_000, 120_000, 300_000, 900_000]);
/** The longest a task intent may last from its `nbf` (crypto objects spec, rule 69): 31 days. */
const DAY_MS = 86_400_000;
/** What an intent must have left to be taken at all: an hour, so it is worth the release. */
const MIN_LEFT_MS = 60 * 60_000;

/** The scopes a task's key may name, in scope order (crypto objects spec, rule 44: the names' bytes, `conversation` after `connectors`). */
const SCOPE_ORDER = ["connectors", "conversation", "core", "logins", "profile"] as const;

/** What a task needs of the person's keys (key release spec, rule 70): its own state and the conversation, the accounts when any is connected, a browser's profile. */
export function taskKeyScopes(task: {
  readonly browser: boolean;
  readonly connectors: boolean;
  readonly logins?: boolean;
}): readonly (typeof SCOPE_ORDER)[number][] {
  return SCOPE_ORDER.filter(
    (scope) =>
      scope === "core" ||
      scope === "conversation" ||
      (scope === "connectors" && task.connectors) ||
      (scope === "profile" && task.browser) ||
      (scope === "logins" && task.browser && task.logins === true),
  );
}

/**
 * A fresh task id (crypto objects spec, rule 29): 16 random bytes in base64url, the top bit cleared so it never starts with `-`, which the command line
 * reads as a flag. The row ties it to the run it was drawn for.
 */
export function drawTaskId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[0] = (bytes[0] ?? 0) & 0x7f;
  return encodeBase64url(bytes);
}

const cancelKey = (names: string, target: string): string => `${names}:${target}`;

function buffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS task_keys (
    task TEXT PRIMARY KEY,
    run_id TEXT NOT NULL UNIQUE,
    state TEXT NOT NULL CHECK (state IN ('asked', 'held', 'ended')),
    request_id TEXT NOT NULL,
    scopes TEXT NOT NULL,
    days INTEGER NOT NULL,
    asked_at INTEGER NOT NULL,
    intent BLOB,
    intent_id TEXT,
    exp INTEGER,
    idle INTEGER NOT NULL DEFAULT 0 CHECK (idle IN (0, 1)),
    registered INTEGER NOT NULL DEFAULT 0 CHECK (registered IN (0, 1)),
    tries INTEGER NOT NULL DEFAULT 0,
    retry_at INTEGER NOT NULL DEFAULT 0,
    ended_at INTEGER
  );
  CREATE TABLE IF NOT EXISTS task_logs (
    receipt TEXT PRIMARY KEY,
    task TEXT NOT NULL,
    body BLOB NOT NULL,
    logged INTEGER NOT NULL DEFAULT 0 CHECK (logged IN (0, 1))
  );
`;

/** How many times an entry the backend answered and would not take is sent again. An outage costs none: only an answer does. */
const OWED_TRIES = 5;
/**
 * The longest an entry the backend gave no answer for is sent again, the receipt's own day: after it the entry is let go of and the person's devices show it as
 * missing. The entry is owed only for an answer without `logged`, a receipt of a key-release Worker from before it logged its receipts itself (key release spec,
 * rules 31 and 72): a release the Worker logged owes the log nothing. For such an answer this is a ceiling for an object that stays in memory the whole time: the
 * entry lives only in this object and is bound to this activation's key, so an eviction, a restart or a deploy ends the sending sooner, and a release whose
 * entry was not yet kept when the object died is never sent.
 */
const OWED_KEEP_MS = 86_400_000;
/** What the backend answers an entry that the same bytes will never be taken for: a refusal that no later try changes, so it is not tried again. */
const FINAL_REFUSALS: readonly string[] = Object.freeze([
  "activation_refused",
  "intent_refused",
  "unknown_intent",
  "invalid_envelope",
  "invalid_request",
  "wrong_context",
  "wrong_epoch",
  "id_reused",
]);

/** What the backend did with an entry: took it, gave no answer or one that says to wait (nothing is spent on it), or answered and would not take it. */
export type LogOutcome = { readonly kind: "taken" } | { readonly kind: "outage" } | { readonly kind: "refused"; readonly code: string };

/** An answer of `post_unlock_log` as the desk reads it: no answer, a server's failure, a rate or quota limit and a service that is not there are outages. */
export function logOutcomeOf(answer: { readonly ok: true } | { readonly ok: false; readonly status: number; readonly code: string }): LogOutcome {
  if (answer.ok) {
    return { kind: "taken" };
  }
  const waits =
    answer.status === 0 ||
    answer.status >= 500 ||
    answer.status === 429 ||
    ["quota_exceeded", "rate_limited", "unavailable", "unreachable"].includes(answer.code);
  return waits ? { kind: "outage" } : { kind: "refused", code: answer.code };
}

/** The tables this desk writes, for checks that read all of a Sylo's storage. */
export const TASK_KEY_TABLES = ["task_keys", "task_logs"] as const;

/** The keys' part: checking an intent, the epochs the chain lists, and opening and dropping a release. */
export type TaskKeysKeys = Pick<
  SyloKeys,
  "decodeObject" | "verifyBackground" | "listedEpochs" | "activationKeyObject" | "openRelease" | "dropRelease" | "sealReleaseEntry"
>;

export interface TaskKeysHost {
  readonly storage: DurableObjectStorage;
  readonly log?: Log;
  readonly keys: TaskKeysKeys;
  readonly heads: HeadSource;
  /** The key-release Worker's public keys this build carries; none until the environment has the Worker. */
  readonly keySet: ReceiptKeys | undefined;
  readonly now: () => number;
  /**
   * Counts every moment the keys held for this activation were dropped or revoked (the object sealed, a device was removed): a redemption that began under
   * one number and finds another when its answer comes is stale, and is never held (key release spec, rule 71).
   */
  epoch(): number;
  /**
   * Whether the run waits on the person (key release spec, rule 71), as the run is now: true or false while the object has read its runs, undefined while it
   * has not (sealed, or not yet ready), when the stored state is all there is.
   */
  waiting(runId: string): boolean | undefined;
  /** Whether the object may hold a release at all now: not while it is a relay, and not while a move or a hand-over holds it. */
  holdable(): boolean;
  register(intent: Uint8Array): Promise<RegisterAnswer>;
  /** Appends a release's entry to the Unlock Log (backend API spec, rules 68 and 76), and says what the backend did with it. */
  appendLog(live: LiveIntent, body: Uint8Array): Promise<LogOutcome>;
  redeem(request: RedeemRequest): Promise<Redeemed>;
  /** Whether a full device of minor 222 or more is connected to be asked (client protocol, rule 1022). */
  capable(): boolean;
  broadcast(frame: ServerFrame): void;
  /** Asks the alarm to come at `at`. */
  wakeAt(at: number): void;
  /** The held list changed: presence follows. */
  changed(): void;
}

/** A row of the desk, as it is read. */
export interface TaskKeyRow {
  readonly task: string;
  readonly runId: string;
  readonly state: "asked" | "held" | "ended";
  readonly requestId: string;
  readonly scopes: readonly string[];
  readonly days: number;
  readonly askedAt: number;
  readonly intent: Uint8Array | undefined;
  readonly intentId: string | undefined;
  readonly exp: number | undefined;
  /** The task waits on the person, so it needs no key until a session comes (key release spec, rule 71). */
  readonly idle: boolean;
  readonly registered: boolean;
  readonly tries: number;
  readonly retryAt: number;
}

/** What a lease came to: the releases opened, one for each task due, or that nothing could be had yet. */
export type Leased =
  | { readonly kind: "leased"; readonly opened: readonly { readonly task: string; readonly runId: string; readonly release: OpenedRelease }[] }
  | { readonly kind: "none" };

export class TaskKeys {
  readonly #host: TaskKeysHost;
  readonly #log: Log;
  readonly #sql: SqlStorage;

  constructor(host: TaskKeysHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
    this.#sql = host.storage.sql;
    this.#sql.exec(SCHEMA);
  }

  /**
   * A task the person's own live request started with `--long` asks the devices open now for its own key (client protocol, rule 1022). True when a device was
   * asked: one that can sign it is connected now. With none nothing is kept, and the task works as it did: a phone opened later is never asked about a job it
   * saw no one ask for, as the confirmation is the person's yes to a request they have just made.
   */
  offer(input: { readonly runId: string; readonly browser: boolean; readonly connectors: boolean; readonly logins?: boolean }): boolean {
    if (this.#rowOfRun(input.runId) !== undefined) {
      return false;
    }
    const capable = this.#host.capable();
    this.#log("taskkey.asked", { capable });
    if (!capable) {
      return false;
    }
    const task = drawTaskId();
    const requestId = crypto.randomUUID();
    const scopes = taskKeyScopes(input);
    this.#sql.exec(
      "INSERT INTO task_keys (task, run_id, state, request_id, scopes, days, asked_at) VALUES (?, ?, 'asked', ?, ?, ?, ?)",
      task,
      input.runId,
      requestId,
      JSON.stringify(scopes),
      MAX_TASK_KEY_DAYS,
      this.#host.now(),
    );
    this.#host.broadcast(this.#openFrame(this.#row(task) as TaskKeyRow));
    this.#host.wakeAt(this.#host.now() + TASK_KEY_ASK_MS);
    return true;
  }

  /**
   * A device's task intent for an open request (client protocol, rule 1023): the checks of crypto objects rule 70 in the background role, then these. Answers
   * `unknown` for a request that isn't open, and otherwise settles it: held, or closed with the code.
   */
  async take(requestId: string, intent: Uint8Array): Promise<"taken" | "refused" | "unknown"> {
    const row = this.#byRequest(requestId);
    if (row === undefined || row.state !== "asked" || this.#host.now() - row.askedAt >= TASK_KEY_ASK_MS) {
      return "unknown";
    }
    const checked = await this.#check(row, intent);
    if (typeof checked === "string") {
      this.#log("taskkey.refused", { code: checked });
      this.#settleRequest(row, "refused");
      return "refused";
    }
    // Another device answered first, or the run ended while the check ran.
    if (this.#row(row.task)?.state !== "asked") {
      return "unknown";
    }
    this.#sql.exec(
      "UPDATE task_keys SET state = 'held', intent = ?, intent_id = ?, exp = ?, idle = 0, registered = 0, tries = 0, retry_at = 0 WHERE task = ?",
      buffer(intent),
      encodeBase64url(checked.id),
      checked.exp,
      row.task,
    );
    // Whether it waits is the run's, as it is now: a task that asked before its key came is idle from the start.
    this.setIdle(row.runId, this.#host.waiting(row.runId) === true);
    this.#log("taskkey.taken", {});
    // Registered as a routine's intent is (client protocol, rule 1023); one the backend didn't take is asked again when the key is first redeemed.
    const registered = await this.#host.register(intent);
    if (registered.ok) {
      this.#sql.exec("UPDATE task_keys SET registered = 1 WHERE task = ?", row.task);
    }
    // It names the intent kept, so a device that signed another cancels its own (client protocol, rule 1024).
    this.#host.broadcast({ type: "task_key", state: "closed", requestId, code: "taken", intent: encodeBase64url(checked.id) });
    this.#tell(row.task);
    this.#host.wakeAt(this.#host.now());
    return "taken";
  }

  /** The person's no, or a device that couldn't sign (client protocol, rule 1022): nothing is held, and the task works as it did. */
  decline(requestId: string): boolean {
    const row = this.#byRequest(requestId);
    if (row === undefined || row.state !== "asked") {
      return false;
    }
    this.#settleRequest(row, "declined");
    return true;
  }

  /**
   * The checks of rule 1023 after the signature's (crypto objects spec, rule 70, in the background role): a task intent whose `task` is the request's, naming
   * exactly the scopes asked at epochs the pinned chain lists, ending within the days asked and not sooner than an hour from now, with budgets of one or
   * more, and cancelled by no record. The first failure's code, or the intent as verified.
   */
  async #check(row: TaskKeyRow, intent: Uint8Array): Promise<VerifiedIntent | string> {
    const verified = await this.#host.keys.verifyBackground({ intent, cancelled: coreCancelRecords(this.#host.storage) }, this.#host.heads);
    if (!verified.ok) {
      return verified.code;
    }
    const now = this.#host.now();
    const names = verified.scopes.map((each) => each.scope);
    const asked = new Set(row.scopes);
    const listed = this.#host.keys.listedEpochs();
    const epochsListed = verified.scopes.every((each) =>
      listed.some((has) => has.scope === each.scope && (has.epoch === each.epoch || has.epoch === each.epoch + 1)),
    );
    if (verified.kind !== "task") {
      return "wrong_kind";
    }
    if (verified.task !== row.task) {
      return "wrong_task";
    }
    // `logins` is asked of every device and a device that does not speak `vault_pod` is not told it (client protocol, rule 1093): its intent without it is taken, with it only when asked.
    const required = [...asked].filter((scope) => scope !== "logins");
    if (new Set(names).size !== names.length || names.some((scope) => !asked.has(scope)) || required.some((scope) => !names.includes(scope)) || !epochsListed) {
      return "wrong_scopes";
    }
    if (verified.exp - verified.nbf > row.days * DAY_MS || verified.exp - now < MIN_LEFT_MS) {
      return "wrong_lifetime";
    }
    if ((verified.reads ?? 0) < 1 || (verified.releases ?? 0) < 1) {
      return "wrong_budget";
    }
    if (this.#cancels().has(cancelKey("task", row.task)) || this.#cancels().has(cancelKey("intent", encodeBase64url(verified.id)))) {
      return "cancelled";
    }
    return verified;
  }

  /** What the cancel records name (crypto objects spec, rule 98), read each time: a record is final. */
  #cancels(): Set<string> {
    return new Set(cancelRecords(this.#host.storage).map((record) => cancelKey(record.names, record.target)));
  }

  #settleRequest(row: TaskKeyRow, code: "declined" | "refused" | "taken" | "ended" | "expired"): void {
    if (row.state !== "asked") {
      return;
    }
    this.#sql.exec("DELETE FROM task_keys WHERE task = ?", row.task);
    this.#host.broadcast({ type: "task_key", state: "closed", requestId: row.requestId, code });
  }

  /** A run ended (done, failed, stopped): an open request closes, a held key ends, its intent owing a device's cancel (client protocol, rule 1024). */
  runEnded(runId: string): void {
    const row = this.#rowOfRun(runId);
    if (row === undefined) {
      return;
    }
    if (row.state === "asked") {
      this.#settleRequest(row, "ended");
      return;
    }
    if (row.state === "held") {
      this.#end(row);
    }
  }

  /**
   * A held key's task ended or its intent passed: the row stays as `ended` until a cancel naming the intent is recorded, and the devices are told. It keeps the
   * intent's id and not its bytes, which the `ended` frame does not need and nothing may redeem again.
   */
  #end(row: TaskKeyRow): void {
    if (this.#row(row.task)?.state !== "held") {
      return;
    }
    this.#sql.exec("UPDATE task_keys SET state = 'ended', ended_at = ?, idle = 1, intent = NULL WHERE task = ?", this.#host.now(), row.task);
    this.#log("taskkey.ended", {});
    this.#tell(row.task);
  }

  /** Whether a run's key is waiting on nothing to redeem for: it waits on the person, and so needs no key until a session comes (key release spec, rule 71). */
  setIdle(runId: string, idle: boolean): boolean {
    const row = this.#rowOfRun(runId);
    if (row === undefined || row.state !== "held" || row.idle === idle) {
      return false;
    }
    this.#sql.exec("UPDATE task_keys SET idle = ? WHERE task = ?", idle ? 1 : 0, row.task);
    return true;
  }

  /**
   * A session came: a key waiting out a retry is asked for again when the keys next lapse. Whether a task waits on the person is the run's alone: a session that
   * comes while it waits does not change it, and the object reads it once its runs are read (`setIdle`).
   */
  sessionCame(): void {
    this.#sql.exec("UPDATE task_keys SET retry_at = 0, tries = 0 WHERE state = 'held'");
  }

  /** Whether a held key's task waits on the person: the run's own state when the object reads its runs, else the state kept when it last did. */
  #idle(row: TaskKeyRow): boolean {
    return this.#host.waiting(row.runId) ?? row.idle;
  }

  /** The runs whose key is held and not ended, for the runs the object may drive without a session. */
  keyedRuns(): ReadonlySet<string> {
    return new Set(this.#rows("state = 'held'").map((row) => row.runId));
  }

  /** Whether `runId` holds a key now. */
  holds(runId: string): boolean {
    return this.#rowOfRun(runId)?.state === "held";
  }

  /** When a key is due or ends, so the alarm comes after a restart or a deploy (key release spec, rule 71). */
  wake(): void {
    const now = this.#host.now();
    const due = this.due(now);
    if (due.length > 0) {
      this.#host.wakeAt(Math.max(now, Math.min(...due.map((row) => row.retryAt))));
    }
    for (const row of this.#rows("state = 'held'")) {
      if (row.exp !== undefined) {
        this.#host.wakeAt(Math.max(now, row.exp - EXPIRY_MARGIN_MS));
      }
    }
    for (const row of this.#rows("state = 'asked'")) {
      this.#host.wakeAt(Math.max(now, row.askedAt + TASK_KEY_ASK_MS));
    }
    // An entry the Unlock Log still owes is sent again when its time comes, though no key is due: the alarm is set for it, never left to another alarm.
    for (const owed of this.#owed()) {
      this.#host.wakeAt(Math.max(now, owed.kept.next));
    }
  }

  /** The keys with work that may be redeemed now: held, not waiting on the person, not past their end, not waiting out a retry. */
  due(now: number): readonly TaskKeyRow[] {
    return this.#rows("state = 'held' AND exp > ?", now + EXPIRY_MARGIN_MS).filter((row) => row.retryAt <= now && !this.#idle(row));
  }

  /** Keys past their end or cancelled end here, and requests past their day close (client protocol, rule 1024). Returns the runs whose key ended. */
  expire(now: number): readonly string[] {
    const ended: string[] = [];
    const cancels = this.#cancels();
    for (const row of this.#rows("state = 'held'")) {
      const cancelled = cancels.has(cancelKey("task", row.task)) || (row.intentId !== undefined && cancels.has(cancelKey("intent", row.intentId)));
      if (cancelled || (row.exp ?? 0) <= now + EXPIRY_MARGIN_MS) {
        this.#end(row);
        ended.push(row.runId);
      }
    }
    for (const row of this.#rows("state = 'asked'")) {
      if (now - row.askedAt >= TASK_KEY_ASK_MS) {
        this.#settleRequest(row, "expired");
      }
    }
    return ended;
  }

  /**
   * Redeems every key due, one release each (key release spec, rule 71): the intent registered with the backend once, verified as the Worker verifies it,
   * redeemed for this activation, the release opened and its entry put in the Unlock Log before anything is opened with its keys. A key whose redemption
   * came to nothing waits out a retry; a refusal ends it. Returns the releases now held.
   */
  async lease(held: ReadonlySet<string>, only?: ReadonlySet<string>): Promise<Leased> {
    const host = this.#host;
    const keySet = host.keySet;
    const opened: { row: TaskKeyRow; release: OpenedRelease }[] = [];
    if (keySet === undefined) {
      return { kind: "none" };
    }
    // What an earlier look could not put in the Unlock Log, a release the key never used among it, is sent again first.
    await this.#payOwed();
    const epoch = host.epoch();
    for (const row of this.due(host.now())) {
      // The keys went while an earlier key was asked for: nothing more is asked of this look, which the next one makes afresh.
      if (host.epoch() !== epoch) {
        this.#unused("keys_went");
        break;
      }
      if ((row.intentId !== undefined && held.has(row.intentId)) || (only !== undefined && !only.has(row.runId))) {
        continue;
      }
      const release = await this.#one(row, keySet, epoch);
      if (release !== undefined) {
        opened.push({ row, release });
      }
    }
    const standing = this.#standing(opened, epoch);
    return standing.length === 0 ? { kind: "none" } : { kind: "leased", opened: standing };
  }

  /** What was opened first stands only if it is still wanted after the later asks: the keys held, and no cancel, end or wait came for it meanwhile. */
  #standing(opened: readonly { row: TaskKeyRow; release: OpenedRelease }[], epoch: number): { task: string; runId: string; release: OpenedRelease }[] {
    const standing: { task: string; runId: string; release: OpenedRelease }[] = [];
    for (const each of opened) {
      const why = this.#unwanted(each.row, epoch);
      if (why === undefined) {
        standing.push({ task: each.row.task, runId: each.row.runId, release: each.release });
      } else {
        this.#host.keys.dropRelease(each.release.live);
        this.#unused(why);
      }
    }
    return standing;
  }

  /**
   * Why a release may not be held now, whatever its key: the object's keys went since `epoch` (it sealed, a device was removed), or a move or a hand-over holds
   * it. Undefined when it may.
   */
  #unheld(epoch: number): "keys_went" | "moving" | undefined {
    if (this.#host.epoch() !== epoch) {
      return "keys_went";
    }
    return this.#host.holdable() ? undefined : "moving";
  }

  /**
   * Why a release for `row` is not wanted any more, read afresh from the store and the object, with nothing awaited before the caller acts on it: the keys went,
   * a move holds the object, the key ended, its run waits on the person (rule 71) or its intent was cancelled or lapsed. Undefined when it is wanted.
   */
  #unwanted(row: TaskKeyRow, epoch: number): string | undefined {
    const unheld = this.#unheld(epoch);
    if (unheld !== undefined) {
      return unheld;
    }
    const current = this.#row(row.task);
    if (current === undefined || current.state !== "held" || current.intentId !== row.intentId) {
      return "ended";
    }
    if (this.#idle(current)) {
      return "idle";
    }
    if (
      this.#cancels().has(cancelKey("task", current.task)) ||
      (current.intentId !== undefined && this.#cancels().has(cancelKey("intent", current.intentId)))
    ) {
      return "cancelled";
    }
    return (current.exp ?? 0) <= this.#host.now() + EXPIRY_MARGIN_MS ? "expired" : undefined;
  }

  /**
   * Looks again at every held key's intent against the heads and cancels as they are now, and ends the ones that no longer pass for a reason that can't change
   * (a removed device's `unknown_key`, a cancel, an end): a release a removed device's intent gave is not held on, and is never redeemed again. A check that could
   * not be made (no chain yet) ends nothing. Returns the runs whose key ended.
   */
  async reverify(): Promise<readonly string[]> {
    const ended: string[] = [];
    for (const row of this.#rows("state = 'held'")) {
      if (row.intent === undefined) {
        continue;
      }
      const refused = await this.#verify(row.intent);
      const current = this.#row(row.task);
      if (refused !== undefined && refused.code !== undefined && !isRetryable(refused.code) && current?.state === "held" && current.intentId === row.intentId) {
        this.#end(current);
        ended.push(row.runId);
      }
    }
    return ended;
  }

  /** The ids of the intents of the keys held, base64url: a task key released here for none of them is let go of. */
  heldIntents(): ReadonlySet<string> {
    return new Set(this.#rows("state = 'held'").flatMap((row) => (row.intentId === undefined ? [] : [row.intentId])));
  }

  /** The id of the held key's intent for a run, base64url. */
  intentOf(runId: string): string | undefined {
    const row = this.#rowOfRun(runId);
    return row?.state === "held" ? row.intentId : undefined;
  }

  async #one(row: TaskKeyRow, keySet: ReceiptKeys, epoch: number): Promise<OpenedRelease | undefined> {
    const host = this.#host;
    const intent = row.intent;
    if (intent === undefined) {
      return undefined;
    }
    const blocked = await this.#prepared(row, intent);
    if (blocked !== undefined) {
      return this.#backoff(row, blocked.code);
    }
    // The keys went, or the task began to wait, while it was registered and checked: nothing is asked of the Worker for it.
    const before = this.#unwanted(row, epoch);
    if (before !== undefined) {
      return this.#unused(before);
    }
    const redeemed = await host.redeem({ intent, activation: host.keys.activationKeyObject });
    if (redeemed.kind === "unanswered") {
      return this.#backoff(row, undefined);
    }
    if (redeemed.kind === "refused") {
      return this.#backoff(row, redeemed.code);
    }
    // The answer may come long after the ask, with the object sealed, a device removed, the intent cancelled, the task waiting or ended, or a move begun in
    // between. It is looked at once more, and then opened or let go of with nothing awaited between that look and what is done with it.
    const refused = await this.#verify(intent);
    const unwanted = refused === undefined ? this.#unwanted(row, epoch) : "refused";
    const opened = host.keys.openRelease({ intent, receipt: redeemed.receipt, release: redeemed.release, keySet });
    if (!opened.ok) {
      this.#log("taskkey.release_refused", { code: opened.code });
      return this.#backoff(row, "release_refused");
    }
    this.#log("taskkey.released", { retry: redeemed.retry, seq: opened.seq });
    if (unwanted !== undefined) {
      // The Worker answered, so its receipt is in its chain and the person's devices look for it in the Unlock Log: it is logged though it is not used (key release
      // spec, rule 37). Its keys are dropped in the turn they were opened in, so nothing reads under them.
      host.keys.dropRelease(opened.live);
      if (!this.#loggedAlready(redeemed, keySet)) {
        await this.#logged(row.task, opened);
      }
      this.#unused(unwanted);
      return refused === undefined ? undefined : this.#backoff(row, refused.code);
    }
    // At home the keeper logged the release before it answered (key release spec, rules 63 and 67), and so did a Worker that says so (rule 31): it opens at once.
    const logged = this.#loggedAlready(redeemed, keySet) || (await this.#logged(row.task, opened));
    if (!logged) {
      host.keys.dropRelease(opened.live);
      return this.#backoff(row, undefined);
    }
    // Logging took its time too: the release is held only if the key is still wanted now.
    const later = this.#unwanted(row, epoch);
    if (later !== undefined) {
      host.keys.dropRelease(opened.live);
      return this.#unused(later);
    }
    this.#sql.exec("UPDATE task_keys SET tries = 0, retry_at = 0 WHERE task = ?", row.task);
    return opened;
  }

  /**
   * Whether the release's entry is in the Unlock Log already: the keeper at home logs it before it answers (rules 63 and 67), and so does a Worker that says it
   * did (rule 31). One that doesn't say, a Worker from before, leaves the entry to this object (rule 48).
   */
  #loggedAlready(redeemed: { readonly logged: boolean }, keySet: ReceiptKeys): boolean {
    return keySet === HOME_RECEIPTS || redeemed.logged;
  }

  /**
   * A release the Worker gave that is not held, as the key is wanted no more or the object may not hold one: the Unlock Log keeps what it has (an entry is true
   * whether or not the release was used), and the next look at the keys asks again for a key still due, with the kept receipt the Worker answers within the window
   * (rule 33).
   */
  #unused(reason: string): undefined {
    this.#log("taskkey.release_unused", { reason });
    if (this.due(this.#host.now()).length > 0) {
      this.#host.wakeAt(this.#host.now() + RESTART_MS);
    }
    return undefined;
  }

  /**
   * What a redemption needs first: the intent registered with the backend once, and good as the Worker will check it (crypto objects spec, rule 70), which a key a
   * device cancelled since is not (key release spec, rule 51). Undefined when it is; otherwise the code, undefined for no answer to ask again for.
   */
  async #prepared(row: TaskKeyRow, intent: Uint8Array): Promise<{ readonly code: string | undefined } | undefined> {
    const host = this.#host;
    if (!row.registered) {
      const registered = await host.register(intent);
      if (!registered.ok) {
        return { code: registered.code === "unavailable" || registered.code === "rate_limited" ? undefined : registered.code };
      }
      this.#sql.exec("UPDATE task_keys SET registered = 1 WHERE task = ?", row.task);
    }
    return this.#verify(intent);
  }

  /** The intent as the Worker will check it against the heads and cancels now (crypto objects spec, rule 70): undefined when it passes, else the code, undefined for no answer to ask again for. */
  async #verify(intent: Uint8Array): Promise<{ readonly code: string | undefined } | undefined> {
    const host = this.#host;
    const verified = await host.keys.verifyBackground({ intent, cancelled: coreCancelRecords(host.storage) }, host.heads);
    if (verified.ok) {
      return undefined;
    }
    return { code: verified.code === "no_chain" ? undefined : verified.code };
  }

  /**
   * A redemption that came to nothing: asked again after the next of the retry times; a refusal that can't change (the Worker's or the check's code) ends the
   * key, as no release will come. `code` undefined is no answer, which is asked again.
   */
  #backoff(row: TaskKeyRow, code: string | undefined): undefined {
    if (code !== undefined && !isRetryable(code)) {
      this.#log("taskkey.refused_by_worker", { code });
      this.#end(row);
      return undefined;
    }
    const wait = TASK_REDEEM_RETRY_MS[Math.min(row.tries, TASK_REDEEM_RETRY_MS.length - 1)] ?? 900_000;
    const at = this.#host.now() + wait;
    this.#sql.exec("UPDATE task_keys SET tries = tries + 1, retry_at = ? WHERE task = ?", at, row.task);
    this.#host.wakeAt(at);
    return undefined;
  }

  /** The release's `release` entry in the Unlock Log, kept until the backend took it and sent byte for byte again (backend API spec, rules 68 and 76). */
  async #logged(task: string, opened: OpenedRelease): Promise<boolean> {
    const receipt = encodeBase64url(opened.receiptId);
    let [row] = this.#sql.exec("SELECT body, logged FROM task_logs WHERE receipt = ?", receipt).toArray();
    if (row === undefined) {
      const sealed = this.#host.keys.sealReleaseEntry(opened.live.receipt ?? new Uint8Array());
      if (!sealed.ok) {
        this.#log("taskkey.unlogged", { code: sealed.code });
        return false;
      }
      // The receipt, the intent it names and the sends so far ride beside the entry, so one still owed once its key has ended, or the task's row is gone, can be
      // sent again under its intent.
      const kept: KeptEntry = {
        id: encodeBase64url(crypto.getRandomValues(new Uint8Array(16))),
        envelope: encodeBase64url(sealed.envelope),
        receipt: encodeBase64url(opened.live.receipt ?? new Uint8Array()),
        intent: opened.live.idText,
        sent: 0,
        outages: 0,
        since: this.#host.now(),
        next: 0,
      };
      this.#sql.exec("INSERT INTO task_logs (receipt, task, body) VALUES (?, ?, ?)", receipt, task, buffer(entryRow(kept)));
      row = { body: buffer(entryRow(kept)), logged: 0 };
    }
    if (row.logged === 1) {
      return true;
    }
    const kept = keptEntry(row.body);
    return kept !== undefined && (await this.#send(receipt, kept, opened.live));
  }

  /**
   * Sends an entry and keeps what came of it. A backend that gave no answer (an outage) costs no try: the entry is sent again with growing waits and the alarm
   * is set for it, for a day at most, and only while this object stays in memory: an eviction, a restart or a deploy loses the entry, as the activation it is bound
   * to goes with it. That only matters for a receipt the Worker did not log itself (`logged` absent, key release spec, rules 31 and 72); the others are in the log already. An answer that refuses it costs one of five, and one that no later try changes (the activation this receipt was bound to is gone,
   * the intent is not the backend's) ends the sending. An entry let go of is the person's devices' to show as missing from the log (key release spec, rule 37).
   */
  async #send(receipt: string, kept: KeptEntry, live: LiveIntent): Promise<boolean> {
    const outcome = await this.#host.appendLog(live, entryBody(kept));
    if (outcome.kind === "taken") {
      this.#sql.exec("UPDATE task_logs SET logged = 1 WHERE receipt = ?", receipt);
      return true;
    }
    const now = this.#host.now();
    let next: KeptEntry;
    if (outcome.kind === "outage") {
      const lapsed = now - kept.since > OWED_KEEP_MS;
      next = { ...kept, outages: kept.outages + 1, next: now + owedWait(kept.outages), sent: lapsed ? OWED_TRIES : kept.sent };
      this.#log("taskkey.unlogged", { code: lapsed ? "outage_lapsed" : "outage", outages: next.outages });
    } else {
      const sent = FINAL_REFUSALS.includes(outcome.code) ? OWED_TRIES : kept.sent + 1;
      next = { ...kept, sent, next: now + owedWait(sent) };
      this.#log("taskkey.unlogged", { code: sent >= OWED_TRIES ? "refused_for_good" : "refused", answer: outcome.code });
    }
    this.#sql.exec("UPDATE task_logs SET body = ? WHERE receipt = ?", buffer(entryRow(next)), receipt);
    if (next.sent < OWED_TRIES) {
      this.#host.wakeAt(next.next);
    }
    return false;
  }

  /** The entries the Unlock Log still owes and that are still sent: not taken, and not let go of. */
  #owed(): readonly { readonly receipt: string; readonly task: string; readonly kept: KeptEntry }[] {
    return this.#sql
      .exec("SELECT receipt, task, body FROM task_logs WHERE logged = 0")
      .toArray()
      .flatMap((row) => {
        const kept = keptEntry(row.body);
        return kept === undefined || kept.sent >= OWED_TRIES ? [] : [{ receipt: String(row.receipt), task: String(row.task), kept }];
      });
  }

  /**
   * The entries a release's log still owes whose time has come, sent again under the intent they were made for: a release the key never used, or one whose key
   * ended before the backend took its entry, has no later redemption to carry it. The backend takes such an entry under an intent cancelled or ended since (backend
   * API spec, rule 26), so what is left owed is an outage, which is waited out, and an entry bound to an activation that is gone, which is refused for good.
   */
  async #payOwed(): Promise<void> {
    for (const { receipt, task, kept } of this.#owed()) {
      if (kept.next > this.#host.now()) {
        continue;
      }
      const stored = this.#sql.exec("SELECT intent_id FROM task_keys WHERE task = ?", task).toArray()[0]?.intent_id;
      const intentText = kept.intent ?? (typeof stored === "string" ? stored : undefined);
      const id = intentText === undefined ? undefined : decodeBase64url(intentText);
      const bound = kept.receipt === undefined ? undefined : decodeBase64url(kept.receipt);
      if (intentText === undefined || id === undefined || bound === undefined) {
        continue;
      }
      await this.#send(receipt, kept, { id, idText: intentText, kind: "task", bytes: new Uint8Array(), exp: 0, scopes: [], receipt: bound });
    }
  }

  /**
   * What the sync tells a connection of this desk (client protocol, rule 1024): each held key, and each ended one still owing a cancel; one whose cancel is
   * recorded is gone. Never an open request, which only the connections open at the start are asked (rule 1022). Nothing below minor 222 or to a companion.
   */
  syncFrames(minor: number, role: "client" | "companion"): readonly TaskKeyFrame[] {
    if (minor < TASK_KEY_MINOR || role === "companion") {
      return [];
    }
    const frames: TaskKeyFrame[] = [];
    for (const row of this.#rows("1 = 1")) {
      if (row.state === "ended" && row.intentId !== undefined && this.#cancels().has(cancelKey("intent", row.intentId))) {
        this.#sql.exec("DELETE FROM task_keys WHERE task = ?", row.task);
        continue;
      }
      const frame = row.state === "asked" ? undefined : this.#stateFrame(row);
      if (frame !== undefined) {
        frames.push(frame);
      }
    }
    return frames;
  }

  #openFrame(row: TaskKeyRow): TaskKeyFrame {
    return {
      type: "task_key",
      state: "open",
      requestId: row.requestId,
      task: row.task,
      run: row.runId,
      scopes: row.scopes as NonNullable<TaskKeyFrame["scopes"]>,
      days: row.days,
    };
  }

  #stateFrame(row: TaskKeyRow): TaskKeyFrame | undefined {
    if (row.state === "held" && row.exp !== undefined) {
      return { type: "task_key", state: "held", task: row.task, run: row.runId, until: row.exp };
    }
    if (row.state === "ended" && row.intentId !== undefined) {
      return { type: "task_key", state: "ended", task: row.task, run: row.runId, intent: row.intentId };
    }
    return undefined;
  }

  #tell(task: string): void {
    const row = this.#row(task);
    const frame = row === undefined ? undefined : this.#stateFrame(row);
    if (frame !== undefined) {
      this.#host.broadcast(frame);
    }
    this.#host.changed();
  }

  #byRequest(requestId: string): TaskKeyRow | undefined {
    return this.#rows("request_id = ?", requestId)[0];
  }

  #rowOfRun(runId: string): TaskKeyRow | undefined {
    return this.#rows("run_id = ?", runId)[0];
  }

  #row(task: string): TaskKeyRow | undefined {
    return this.#rows("task = ?", task)[0];
  }

  #rows(where: string, ...values: SqlStorageValue[]): TaskKeyRow[] {
    return this.#sql
      .exec(`SELECT * FROM task_keys WHERE ${where} ORDER BY asked_at`, ...values)
      .toArray()
      .map((row) => ({
        task: String(row.task),
        runId: String(row.run_id),
        state: stateOf(row.state),
        requestId: String(row.request_id),
        scopes: JSON.parse(String(row.scopes)) as string[],
        days: Number(row.days),
        askedAt: Number(row.asked_at),
        intent: row.intent instanceof ArrayBuffer ? new Uint8Array(row.intent) : undefined,
        intentId: row.intent_id === null ? undefined : String(row.intent_id),
        exp: row.exp === null ? undefined : Number(row.exp),
        idle: row.idle === 1,
        registered: row.registered === 1,
        tries: Number(row.tries),
        retryAt: Number(row.retry_at),
      }));
  }
}

/** What a log entry's row keeps: the entry as it is sent, the receipt and intent it names, and how it has fared: answers that refused it, outages, when it began and when it is next sent. */
interface KeptEntry {
  readonly id: string;
  readonly envelope: string;
  readonly receipt?: string;
  readonly intent?: string;
  readonly sent: number;
  readonly outages: number;
  readonly since: number;
  readonly next: number;
}

/** Rows from before carry less of it: the entry alone, then its receipt and the count of sends. */
function keptEntry(stored: SqlStorageValue | undefined): KeptEntry | undefined {
  try {
    const kept = JSON.parse(new TextDecoder().decode(stored instanceof ArrayBuffer ? new Uint8Array(stored) : new Uint8Array())) as Record<string, unknown>;
    if (typeof kept.id !== "string" || typeof kept.envelope !== "string") {
      return undefined;
    }
    const count = (name: string): number => (typeof kept[name] === "number" ? kept[name] : 0);
    return {
      id: kept.id,
      envelope: kept.envelope,
      ...(typeof kept.receipt === "string" ? { receipt: kept.receipt } : {}),
      ...(typeof kept.intent === "string" ? { intent: kept.intent } : {}),
      sent: count("sent"),
      outages: count("outages"),
      since: count("since"),
      next: count("next"),
    };
  } catch {
    return undefined;
  }
}

function entryRow(kept: KeptEntry): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(kept));
}

/** The body an entry is sent with, byte for byte the same each time (backend API spec, rule 76): its id and envelope as first made. */
function entryBody(kept: KeptEntry): Uint8Array {
  return new TextEncoder().encode(JSON.stringify({ id: kept.id, envelope: kept.envelope }));
}

/** How long an entry waits before it is sent again after the `n`th time it was not taken: the key redemption's waits, the last repeated. */
function owedWait(n: number): number {
  return TASK_REDEEM_RETRY_MS[Math.min(n, TASK_REDEEM_RETRY_MS.length - 1)] ?? 900_000;
}

/** The Worker's and the check's codes that are worth asking again for: the rest can't change, so the key ends. */
const RETRYABLE = ["unavailable", "no_chain", "not_due", "clock_skew", "release_refused"] as const;

function isRetryable(code: string): boolean {
  return (RETRYABLE as readonly string[]).includes(code);
}

/** How soon the alarm looks again at a key whose release was let go of unused: a moment, for the keys that came back or the task that works again. */
const RESTART_MS = 1000;

function stateOf(state: SqlStorageValue | undefined): TaskKeyRow["state"] {
  if (state === "held" || state === "ended") {
    return state;
  }
  return "asked";
}
