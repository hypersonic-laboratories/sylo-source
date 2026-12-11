// A person's key-release object (docs/specs/key-release/v1.md, rules 21 to 37 and 53): one Durable Object per account and slot, in its
// deployment's jurisdiction (`personJurisdiction`), reached only over the edge Worker's binding. It keeps only public and content-free state: its pin and the heads of its
// pinned chain, cancel records, the receipt chain's head, budgets, kept receipts and releases (sealed to activations it can't open) and
// last-seen stamps. Each redemption fetches the newest chain and the deposit from the backend, redeems and releases in the crypto core, and
// keeps no deposit, opened deposit or key once the request ends.

import { DurableObject } from "cloudflare:workers";
import { type BundleChain, type CancelRecord, type KeyRelease, type ScopeEpoch, SyloCrypto, type VerifiedIntent } from "@sylo/crypto";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import {
  type BindingErrorCode,
  bindingErrorStatuses,
  type CancelBody,
  type LockPwBody,
  type LockPwSetBody,
  type LockPwStateBody,
  type RedeemBody,
} from "@sylo/protocol/keyrelease/binding";
import { readKeySet } from "@sylo/protocol/keyrelease/key-set";
import { dueCheck } from "@sylo/protocol/keyrelease/schedule";
import { accountOf } from "./address.ts";
import { BackendUnavailable, KeyReleaseBackend } from "./backend.ts";
import { type Deployment, type KeyReleaseEnv, masterSecrets, personNamespace, readDeployment, signingGeneration } from "./env.ts";
import { enrolPassword, LOCK_PW_SCHEMA, lockPwState, nextSeq, tryPassword } from "./lock-pw.ts";
import { logEvent } from "./log.ts";
import { active, leftForRotation, type RootKind, redeemCheck, type Stamp } from "./rules.ts";

/** What the Worker asks of an object: a route of the binding (rule 27) with what its request decoded to. */
export type BindingRequest =
  | { readonly route: "redeem"; readonly body: RedeemBody }
  | { readonly route: "stamp"; readonly body: { readonly intent: Uint8Array } }
  | { readonly route: "cancel"; readonly body: CancelBody }
  | { readonly route: "heads"; readonly query: { readonly from?: number; readonly limit?: number } }
  | { readonly route: "state" }
  | { readonly route: "purge" }
  | { readonly route: "lockpw"; readonly body: LockPwBody }
  | { readonly route: "lockpwset"; readonly body: LockPwSetBody }
  | { readonly route: "lockpwstate"; readonly body: LockPwStateBody };

/** An object's answer: a status, and a JSON body (rule 26). */
export interface BindingAnswer {
  readonly status: number;
  readonly body: Readonly<Record<string, unknown>>;
}

const SINCE = "since";
/** The receipt chain's head as made: the newest receipt this object issued, which the next one names (rule 31). */
const RECEIPTS = "receipts";
/** The newest receipt whose entry the backend took, as the devices are told (rule 37): never ahead of the Unlock Log. */
const PUBLISHED = "published";
/**
 * The rotation record (rule 82): how many rotation heads the pinned chain holds, kept apart from the heads so that a pin reset, which clears
 * them, leaves it. A chain with fewer is refused from then on. Absent until the object first pins a head.
 */
const ROTATIONS = "rotations";
/**
 * The least time between two fetches of the backend's chain that heads on `cancel` ask for (rule 80): 30 seconds. Whoever holds the root key
 * a rotation replaces can still sign a head that asks, so the asking is bounded, not only checked. A redemption's fetch is not counted.
 */
export const LOOK_COOLDOWN_MS = 30_000;
/**
 * After a rotation-shaped head on `cancel` fails the object's own check, how long no other one is checked (rule 80): 5 seconds. The check
 * reads and verifies every head the object keeps up to the head's `prev`, for a request the edge took with no credential.
 */
export const UNVERIFIED_COOLDOWN_MS = 5_000;
const SCHEMA = [
  "CREATE TABLE IF NOT EXISTS heads (seq INTEGER PRIMARY KEY, head BLOB NOT NULL)",
  "CREATE TABLE IF NOT EXISTS cancels (names TEXT NOT NULL, target TEXT NOT NULL, PRIMARY KEY (names, target))",
  // Per root: the occurrences served (a task: its releases made).
  "CREATE TABLE IF NOT EXISTS roots (root BLOB PRIMARY KEY, served INTEGER NOT NULL)",
  // Per root and occurrence (a task: activation): the releases made, until the occurrence's end, and the last receipt and release, kept.
  "CREATE TABLE IF NOT EXISTS served (root BLOB NOT NULL, slot TEXT NOT NULL, made INTEGER NOT NULL, until INTEGER NOT NULL, " +
    "aud BLOB NOT NULL, receipt BLOB NOT NULL, release BLOB NOT NULL, scopes TEXT NOT NULL, PRIMARY KEY (root, slot))",
  "CREATE TABLE IF NOT EXISTS stamps (device BLOB PRIMARY KEY, seen INTEGER NOT NULL)",
  // The receipts made whose entry the backend hasn't taken yet, in `seq` order: nothing is answered, or told to a device, until its receipt is out of here (rule 31).
  "CREATE TABLE IF NOT EXISTS unlogged (seq INTEGER PRIMARY KEY, id BLOB NOT NULL, receipt BLOB NOT NULL)",
  // The deposits answered `rotated_epoch`, by id, for good (rule 81): nothing is released under one again, whatever chain is shown later.
  "CREATE TABLE IF NOT EXISTS spent (deposit BLOB PRIMARY KEY)",
  ...LOCK_PW_SCHEMA,
] as const;
/** A page of heads stops before it would pass this many bytes, but holds at least one (the backend API spec's rule 23, as `edge_heads`). */
const HEADS_PAGE_BYTES = 4_194_304;

const UNAVAILABLE = { status: 503, body: { error: "unavailable" } } as const satisfies BindingAnswer;

function refusal(code: BindingErrorCode, detail?: string): BindingAnswer {
  return { status: bindingErrorStatuses[code], body: detail === undefined ? { error: code } : { error: code, detail } };
}

function answer(body: Readonly<Record<string, unknown>>): BindingAnswer {
  return { status: 200, body };
}

function bytes(value: unknown): Uint8Array {
  if (value instanceof ArrayBuffer) {
    return new Uint8Array(value);
  }
  if (value instanceof Uint8Array) {
    return value;
  }
  throw new Error("a stored value that isn't bytes");
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
}

/** The Worker's keys: each generation it holds, and the one that signs (rules 1 to 3, 6). */
interface WorkerKeys {
  readonly generations: ReadonlyMap<number, KeyRelease>;
  readonly signing: number;
}

/** What a root intent says that budgets and the due check read: its kind, schedule, `nbf`, `exp` and `releases`. */
interface RootInfo {
  readonly kind: RootKind;
  readonly schedule: unknown;
  readonly nbf: number;
  readonly exp: number;
  readonly releases: number;
}

interface ServedRow {
  readonly made: number;
  readonly until: number;
  readonly aud: Uint8Array;
  readonly receipt: Uint8Array;
  readonly release: Uint8Array;
  readonly scopes: readonly ScopeEpoch[];
}

export class PersonObject extends DurableObject<KeyReleaseEnv> {
  /** The account this object's own name gives; undefined for a name no per-person object has. */
  readonly #account: Uint8Array | undefined;
  readonly #crypto: SyloCrypto | undefined;
  readonly #keys: WorkerKeys | undefined;
  readonly #backend: KeyReleaseBackend | undefined;
  /** The pinned chain, held in this object's own crypto instance. */
  #chain: BundleChain | undefined;
  /** One request at a time (rule 34): each waits for the one before, fetches included. */
  #queue: Promise<unknown> = Promise.resolve();
  /** When a head on `cancel` last had this object fetch the backend's chain (rule 80); in memory, so a restart forgets it. */
  #lookedAt: number | undefined;
  /** When a rotation-shaped head on `cancel` last failed this object's own check (rule 80); in memory. */
  #unverifiedAt: number | undefined;

  constructor(ctx: DurableObjectState, env: KeyReleaseEnv) {
    super(ctx, env);
    // Before anything else touches empty storage (crypto objects spec, rule 100).
    this.#begin();
    const name = ctx.id.name;
    const account = name === undefined ? undefined : accountOf(name);
    this.#account = name !== undefined && account !== undefined && personNamespace(env).idFromName(name).equals(ctx.id) ? account : undefined;
    const deployment = readDeployment(env.SYLO_ENV);
    // Never at the Worker's global scope, where workerd gives no randomness; this object's alone.
    this.#crypto = deployment === undefined ? undefined : SyloCrypto.instantiate(cryptoModule, { environment: deployment });
    this.#keys = this.#crypto === undefined || deployment === undefined ? undefined : workerKeys(this.#crypto, env, deployment);
    this.#backend = this.#crypto === undefined || this.#account === undefined ? undefined : backendOf(this.#crypto, env, this.#account);
  }

  /**
   * The storage of an object that starts: its `since`, its tables, and the head the devices are told. A receipt made before this version is taken as logged (its
   * entry was the Durable Object's to make, as it was), so that head starts where the head made stands; from then on it moves only past a receipt the backend took.
   */
  #begin(): void {
    const { kv, sql } = this.ctx.storage;
    if (kv.get(SINCE) === undefined) {
      kv.put(SINCE, Date.now());
    }
    for (const statement of SCHEMA) {
      sql.exec(statement);
    }
    // Nothing told yet, a head made, and no receipt of this version waiting for its entry: the head made is an older Worker's.
    const made = this.#madeHead();
    if (made !== undefined && kv.get(PUBLISHED) === undefined && [...sql.exec("SELECT 1 FROM unlogged LIMIT 1")].length === 0) {
      kv.put(PUBLISHED, made);
    }
  }

  /** The binding's routes, one request at a time. */
  serve(request: BindingRequest): Promise<BindingAnswer> {
    const next = this.#queue.then(() => this.#serve(request));
    this.#queue = next.catch(() => undefined);
    return next;
  }

  #serve(request: BindingRequest): Promise<BindingAnswer> | BindingAnswer {
    const crypto = this.#crypto;
    if (this.#account === undefined) {
      return refusal("invalid_request");
    }
    if (crypto === undefined) {
      return UNAVAILABLE;
    }
    switch (request.route) {
      case "redeem":
        return this.#redeem(crypto, request.body);
      case "stamp":
        return this.#stamp(request.body.intent);
      case "cancel":
        return this.#cancel(crypto, request.body);
      case "heads":
        return this.#heads(request.query.from ?? 0, request.query.limit ?? 100);
      case "state":
        return this.#state();
      case "purge":
        return this.#purge();
      case "lockpw":
        return this.#lockPw(request.body);
      case "lockpwset":
        return this.#lockPwSet(request.body);
      case "lockpwstate":
        return this.#lockPwState(request.body);
    }
  }

  /** Whether the lock has a password the Worker will test, and what the next enrolment is numbered (rule 75). */
  #lockPwState(body: LockPwStateBody): BindingAnswer {
    return answer(lockPwState(this.#sql, body.lock, body.kid, Date.now()));
  }

  /** One try at the password (rule 74): the object's one request at a time, and `tryPassword`'s steps with no wait between reading the row and writing it. */
  #lockPw(body: LockPwBody): BindingAnswer {
    const done = tryPassword(this.#sql, this.#account === undefined ? undefined : this.#keys?.generations, this.#account, body, Date.now());
    if (done.kind === "answer") {
      return answer(done.body);
    }
    return done.kind === "unavailable" ? UNAVAILABLE : refusal("invalid_request");
  }

  /**
   * Sets, changes or removes the password (rule 75). Nothing counts without a `lock-pw` statement the person's own device signed with a presence key, checked against
   * the newest chain and numbered as the next enrolment, so a compromised object can neither put in a verifier nor take one out nor reset the count.
   */
  async #lockPwSet(body: LockPwSetBody): Promise<BindingAnswer> {
    const account = this.#account;
    const worker = this.#keys?.generations.get(body.generation);
    if (account === undefined || this.#keys === undefined) {
      return UNAVAILABLE;
    }
    if (worker === undefined) {
      return refusal("lock_refused", "unknown_generation");
    }
    const requested = body.request === undefined ? undefined : new Uint8Array(await crypto.subtle.digest("SHA-256", body.request));
    const newest = await this.#newest();
    if (!newest.ok) {
      return newest.code === "unavailable" ? UNAVAILABLE : refusal("chain_refused", newest.code);
    }
    // Synchronous from here to the write.
    const verified = newest.chain.verifyLockPw({
      statement: body.statement,
      now: Date.now(),
      lock: body.lock,
      kid: body.kid,
      seq: nextSeq(this.#sql, body.lock),
    });
    if (!verified.ok) {
      return refusal("lock_refused", verified.code);
    }
    const enrolled = enrolPassword(this.#sql, worker, account, body, verified, requested);
    return enrolled.ok ? answer(enrolled.answer === undefined ? {} : { answer: enrolled.answer }) : refusal("lock_refused", enrolled.detail);
  }

  get #since(): number {
    const since = this.ctx.storage.kv.get(SINCE);
    return typeof since === "number" ? since : 0;
  }

  get #sql(): SqlStorage {
    return this.ctx.storage.sql;
  }

  /** The pinned chain, opened from the heads kept, if there are any. */
  #held(): BundleChain | undefined {
    if (this.#chain === undefined && this.#crypto !== undefined && this.#account !== undefined) {
      const heads = [...this.#sql.exec("SELECT head FROM heads ORDER BY seq")].map((row) => bytes(row.head));
      if (heads.length > 0) {
        const opened = openHeads(this.#crypto, heads, { account: this.#account });
        if (!opened.ok) {
          throw new Error(`the heads this object kept no longer open: ${opened.code}`);
        }
        this.#chain = opened.chain;
      }
    }
    return this.#chain;
  }

  #pin(): { readonly seq: number; readonly id: string } | undefined {
    const last = this.#held()?.last();
    return last === undefined ? undefined : { seq: last.seq, id: encodeBase64url(last.head) };
  }

  /** The rotation record (rule 82); 0 for an object that has pinned no head yet, which any chain satisfies. */
  #rotations(): number {
    const kept = this.ctx.storage.kv.get(ROTATIONS);
    return typeof kept === "number" ? kept : 0;
  }

  // The record follows the pinned chain, and never goes down: a pin reset clears the heads and leaves it.
  #record(chain: BundleChain): void {
    const rotations = chain.state().rotations;
    if (this.ctx.storage.kv.get(ROTATIONS) === undefined || rotations > this.#rotations()) {
      this.ctx.storage.kv.put(ROTATIONS, rotations);
    }
  }

  /**
   * The pin moves to `chain`, whose heads are `heads`: those past the kept ones are added, and, where `chain` parts from the kept heads (a
   * plain fork a rotation replaces, crypto objects rule 341), the kept heads from there on give way to it. One write, with the record.
   */
  #advance(chain: BundleChain, heads: readonly Uint8Array[]): void {
    const held = this.#held();
    const kept = [...this.#sql.exec("SELECT seq, head FROM heads ORDER BY seq")].map((row) => bytes(row.head));
    const parted = heads.findIndex((head, seq) => {
      const at = kept[seq];
      return at === undefined || !sameBytes(at, head);
    });
    const from = parted < 0 ? heads.length : parted;
    this.ctx.storage.transactionSync(() => {
      if (from < kept.length) {
        this.#sql.exec("DELETE FROM heads WHERE seq >= ?", from);
      }
      for (const [seq, head] of heads.entries()) {
        if (seq >= from) {
          this.#sql.exec("INSERT INTO heads (seq, head) VALUES (?, ?)", seq, head);
        }
      }
      this.#record(chain);
    });
    if (held !== chain) {
      held?.drop();
    }
    this.#chain = chain;
  }

  /**
   * The newest chain the backend serves, checked from its genesis and then against what this object holds (rule 30, step 2; rule 80): one
   * that follows on from the pin moves it forward; one that parts from it is taken only where a rotation replaces a plain fork (crypto
   * objects rule 341), `bundle_fork` otherwise; and one with fewer rotation heads than the rotation record is `stale_bundle`, a pin or none
   * (rule 82). `unavailable` when the backend couldn't be had.
   */
  async #newest(): Promise<{ readonly ok: true; readonly chain: BundleChain } | { readonly ok: false; readonly code: string }> {
    const crypto = this.#crypto;
    const backend = this.#backend;
    if (crypto === undefined || backend === undefined || this.#account === undefined) {
      return { ok: false, code: "unavailable" };
    }
    let heads: Uint8Array[];
    try {
      heads = await backend.chain();
    } catch (error) {
      if (error instanceof BackendUnavailable) {
        return { ok: false, code: "unavailable" };
      }
      throw error;
    }
    const opened = openHeads(crypto, heads, { account: this.#account });
    if (!opened.ok) {
      return opened;
    }
    const taken = opened.chain.replaceFork({ kept: this.#held() ?? null, rotations: this.#rotations() });
    if (!taken.ok) {
      opened.chain.drop();
      return taken;
    }
    this.#advance(opened.chain, heads);
    return opened;
  }

  /**
   * The cancel records, for good (crypto objects spec, rule 98). A web device's retire (rule 258) is kept in the same table and read by no check here:
   * it names no intent, routine or task, and a vault-only device signs no intent, so nothing was released under it to stop.
   */
  #cancelled(): CancelRecord[] {
    return [...this.#sql.exec("SELECT names, target FROM cancels WHERE names != 'device'")].map((row): CancelRecord => {
      const target = String(row.target);
      if (row.names === "intent") {
        return { intent: decodeBase64url(target) ?? new Uint8Array() };
      }
      return row.names === "routine" ? { routine: target } : { task: target };
    });
  }

  #stamps(): Stamp[] {
    return [...this.#sql.exec("SELECT device, seen FROM stamps")].map((row) => ({ device: bytes(row.device), seen: Number(row.seen) }));
  }

  #servedRow(root: Uint8Array, slot: string): ServedRow | undefined {
    const [row] = [...this.#sql.exec("SELECT made, until, aud, receipt, release, scopes FROM served WHERE root = ? AND slot = ?", root, slot)];
    if (row === undefined) {
      return undefined;
    }
    const scopes = JSON.parse(String(row.scopes)) as ScopeEpoch[];
    return { made: Number(row.made), until: Number(row.until), aud: bytes(row.aud), receipt: bytes(row.receipt), release: bytes(row.release), scopes };
  }

  /** The receipt chain's head as made, which the next receipt names. */
  #madeHead(): { readonly seq: number; readonly id: string } | undefined {
    return this.#headOf(RECEIPTS);
  }

  /** The receipt chain's head as the devices are told (rule 37): the newest receipt whose entry the backend took. */
  #publishedHead(): { readonly seq: number; readonly id: string } | undefined {
    return this.#headOf(PUBLISHED);
  }

  #headOf(key: string): { readonly seq: number; readonly id: string } | undefined {
    const head = this.ctx.storage.kv.get(key);
    return typeof head === "object" && head !== null && "seq" in head && "id" in head ? { seq: Number(head.seq), id: String(head.id) } : undefined;
  }

  /**
   * Rule 31: hands the backend, in `seq` order, the receipts made whose entry it hasn't taken, and moves the head the devices are told past each once it has. False
   * when it could not be had, a refusal among them: nothing is answered past a receipt the log lacks.
   */
  async #publish(): Promise<boolean> {
    const backend = this.#backend;
    if (backend === undefined) {
      return false;
    }
    for (const row of [...this.#sql.exec("SELECT seq, id, receipt FROM unlogged ORDER BY seq")]) {
      if (!(await this.#hand(backend, bytes(row.receipt), Number(row.seq)))) {
        return false;
      }
      this.ctx.storage.transactionSync(() => {
        this.#sql.exec("DELETE FROM unlogged WHERE seq = ?", row.seq);
        this.ctx.storage.kv.put(PUBLISHED, { seq: Number(row.seq), id: encodeBase64url(bytes(row.id)) });
      });
    }
    return true;
  }

  /**
   * Hands the backend one receipt (rule 31) and says whether it took it: true only on its 200, which is the one thing `logged` stands for. A receipt it did not take is
   * in the Worker's log with the backend's status and code, content-free, so that a refusal that no retry mends (`receipt_refused`: a build whose key set lacks the
   * Worker's current key) is seen by whoever watches the logs and is not only a 503 to the edge.
   */
  async #hand(backend: KeyReleaseBackend, receipt: Uint8Array, seq?: number): Promise<boolean> {
    try {
      await backend.logRelease(receipt);
      return true;
    } catch (error) {
      if (!(error instanceof BackendUnavailable)) {
        throw error;
      }
      const refused = error.status !== undefined && error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429;
      logEvent(refused ? "keyrelease.release_refused" : "keyrelease.release_unlogged", { seq, status: error.status, code: error.code, detail: error.detail });
      return false;
    }
  }

  /** Rules 30 to 33: a redemption, checked in order, then a release made afresh or a kept one served again. */
  async #redeem(crypto: SyloCrypto, body: RedeemBody): Promise<BindingAnswer> {
    const keys = this.#keys;
    if (keys === undefined || this.#backend === undefined) {
      return UNAVAILABLE;
    }
    const now = Date.now();
    // A kept receipt lapses at its occurrence's end (rule 33), and the releases counted for that occurrence with it (rule 35).
    this.#sql.exec("DELETE FROM served WHERE until <= ?", now);
    const cancelled = this.#cancelled();
    const parent = body.parent === undefined ? {} : { parent: body.parent };
    const state: {
      activation?: Uint8Array;
      chain?: BundleChain;
      intent?: VerifiedIntent;
      root?: RootInfo;
      until?: number;
      deposit?: Uint8Array;
      worker?: KeyRelease;
      releasable?: readonly ScopeEpoch[];
      rotated?: boolean;
      row?: ServedRow | undefined;
    } = {};
    const need = <T>(value: T | undefined): T => {
      if (value === undefined) {
        throw new Error("a step read before the step that finds it");
      }
      return value;
    };
    // A routine's releases are kept by occurrence; a task's and a web intent's by the activation they go to (rules 18 and 53).
    const slot = (): string => (need(state.root).kind === "routine" ? String(body.occurrence) : `activation:${encodeBase64url(need(state.activation))}`);
    const row = (): ServedRow | undefined => {
      if (!("row" in state)) {
        state.row = this.#servedRow(need(state.intent).root, slot());
      }
      return state.row;
    };
    const kept = (): boolean => {
      const found = row();
      return found !== undefined && sameBytes(found.aud, need(state.activation));
    };

    const decision = await redeemCheck({
      activation: () => {
        const decoded = crypto.decodeObject("activation-key", body.activation);
        if (!decoded.ok) {
          return decoded.code;
        }
        state.activation = decoded.id;
        return "ok";
      },
      chain: async () => {
        const newest = await this.#newest();
        if (!newest.ok) {
          return newest.code;
        }
        state.chain = newest.chain;
        // Rule 30's step 2 from version 1.5: a home account's deposits open nothing, whatever the backend still holds (rule 61).
        return newest.chain.home() === null ? "ok" : "home";
      },
      intent: async () => {
        const found = rootOf(crypto, body);
        if (!found.ok) {
          return found.code;
        }
        const verified = need(state.chain).verifyIntent({ intent: body.intent, now, cancelled, as: "background", ...parent });
        if (!verified.ok) {
          return verified.code;
        }
        state.intent = verified;
        state.root = found.root;
        return "ok";
      },
      kind: () => need(state.root).kind,
      occurrence: body.occurrence ?? null,
      due: () => {
        const root = need(state.root);
        const due = dueCheck({ schedule: root.schedule, nbf: root.nbf, since: this.#since, occurrence: body.occurrence ?? 0, now });
        if (!due.ok) {
          return due.code;
        }
        state.until = due.until;
        return "ok";
      },
      proofSent: body.proof !== undefined,
      // Without a challenge, which only your Sylo knows: the proof must name the activation this request presents (rule 54).
      proof: () => {
        const verified = need(state.chain).verifyCompanion({
          intent: body.intent,
          now,
          cancelled,
          proof: body.proof ?? new Uint8Array(),
          activation: need(state.activation),
        });
        return verified.ok ? "ok" : verified.code;
      },
      active: () =>
        active(
          this.#stamps(),
          need(state.chain)
            .last()
            .devices.map((device) => device.id),
          now,
        ),
      kept,
      known: () => row() !== undefined,
      served: () => {
        const [found] = [...this.#sql.exec("SELECT served FROM roots WHERE root = ?", need(state.intent).root)];
        return found === undefined ? 0 : Number(found.served);
      },
      releases: () => need(state.root).releases,
      made: () => row()?.made ?? 0,
      deposit: async () => {
        let deposit: Uint8Array | undefined;
        try {
          deposit = await need(this.#backend).deposit(need(state.intent).id);
        } catch (error) {
          if (error instanceof BackendUnavailable) {
            return "unavailable";
          }
          throw error;
        }
        if (deposit === undefined) {
          return "none";
        }
        const worker = generationFor(crypto, keys, deposit);
        if (!worker.ok) {
          return worker.code;
        }
        const redeemed = worker.worker.redeem({ chain: need(state.chain), intent: body.intent, ...parent, cancelled, now, deposit });
        if (!redeemed.ok) {
          return redeemed.code;
        }
        state.deposit = deposit;
        state.worker = worker.worker;
        const left = this.#leftOf(need(state.chain), redeemed);
        state.releasable = left.releasable;
        state.rotated = left.rotated;
        return "ok";
      },
      left: () => need(state.releasable).length,
      rotated: () => need(state.rotated),
      covered: () => {
        const releasable = need(state.releasable);
        return (row()?.scopes ?? []).every((scope) => releasable.some((given) => given.scope === scope.scope && given.epoch === scope.epoch));
      },
    });
    if (!decision.ok) {
      return decision.code === "unavailable" ? UNAVAILABLE : refusal(decision.code, decision.detail);
    }
    if (decision.outcome === "retry") {
      const found = need(row());
      // A kept receipt is answered only once the backend has said it holds its entry (rule 31): what a restart or an outage kept from the first answer is handed over
      // now, and then this receipt once more, which the backend answers from the entry it holds (idempotent by the receipt's key). Whoever made the receipt, and
      // however it came to be kept, `logged` is the backend's 200 for it just now and not a guess from where it falls in the chain.
      if (!(await this.#publish()) || !(await this.#hand(need(this.#backend), found.receipt))) {
        return UNAVAILABLE;
      }
      return answer({ receipt: encodeBase64url(found.receipt), release: encodeBase64url(found.release), retry: true, logged: true });
    }
    return await this.#release(crypto, {
      chain: need(state.chain),
      body,
      cancelled,
      now,
      deposit: need(state.deposit),
      worker: need(state.worker),
      scopes: need(state.releasable),
      intent: need(state.intent),
      root: need(state.root),
      activation: need(state.activation),
      slot: slot(),
      row: row(),
      until: need(state.root).kind === "routine" ? need(state.until) : need(state.root).exp,
    });
  }

  /**
   * Rule 81: what a redemption leaves to release, and whether an epoch was left out for a rotation. A deposit that gives nothing for that
   * reason is spent, recorded by its id for good: answered `rotated_epoch` before, it gives nothing again, whatever chain it is shown.
   */
  #leftOf(
    chain: BundleChain,
    redeemed: { readonly deposit: Uint8Array; readonly scopes: readonly ScopeEpoch[]; readonly releasable: readonly ScopeEpoch[] },
  ): { readonly releasable: readonly ScopeEpoch[]; readonly rotated: boolean } {
    if ([...this.#sql.exec("SELECT 1 FROM spent WHERE deposit = ?", redeemed.deposit)].length > 0) {
      return { releasable: [], rotated: true };
    }
    const rotated = leftForRotation(chain.state().floors, redeemed.scopes, redeemed.releasable);
    if (rotated && redeemed.releasable.length === 0) {
      this.#sql.exec("INSERT INTO spent (deposit) VALUES (?) ON CONFLICT DO NOTHING", redeemed.deposit);
    }
    return { releasable: redeemed.releasable, rotated };
  }

  /**
   * Rule 31: the release and its receipt, made in one step with a redemption of the core's own, recorded in one write, and the receipt handed to the backend for the
   * Unlock Log, before the answer. The record comes first and the head the devices are told last: a crash between leaves a receipt that was never answered and is
   * handed over by the next request, never an entry in the log for a receipt this object has no record of.
   */
  async #release(
    crypto: SyloCrypto,
    made: {
      readonly chain: BundleChain;
      readonly body: RedeemBody;
      readonly cancelled: readonly CancelRecord[];
      readonly now: number;
      readonly deposit: Uint8Array;
      readonly worker: KeyRelease;
      readonly scopes: readonly ScopeEpoch[];
      readonly intent: VerifiedIntent;
      readonly root: RootInfo;
      readonly activation: Uint8Array;
      readonly slot: string;
      readonly row: ServedRow | undefined;
      readonly until: number;
    },
  ): Promise<BindingAnswer> {
    const { body, now, root } = made;
    // Nothing is made while a receipt made before still waits for its entry (rule 31): what waits is handed over first, and a backend that cannot take it answers 503
    // before a receipt exists. At most one receipt per object is ever unanswered and unlogged, so a `post_release` outage cannot fill the log with releases nobody was
    // answered, and a request refused here has spent nothing from any budget.
    // A release counts toward the budgets (rules 14, 15 and 18) once it can be answered. The receipt this one replaces for its occurrence (a routine's), or for its
    // activation (a task's or a web intent's), may never have been: it was waiting for its entry when this request came, so nothing was answered with it, and the
    // replacement leaves it nothing to be answered to. Its count is this one's, so a backend that cannot log makes the Worker's budget no shorter.
    const replaced = made.row !== undefined && [...this.#sql.exec("SELECT 1 FROM unlogged WHERE receipt = ?", made.row.receipt)].length > 0;
    if (!(await this.#publish())) {
      return UNAVAILABLE;
    }
    const head = this.#madeHead();
    const seq = (head?.seq ?? 0) + 1;
    const prev = head === undefined ? {} : { prev: decodeBase64url(head.id) ?? new Uint8Array() };
    const parent = body.parent === undefined ? {} : { parent: body.parent };
    const due = root.kind === "routine" ? (body.occurrence ?? now) : now;
    const input = { chain: made.chain, intent: body.intent, ...parent, cancelled: made.cancelled, now, deposit: made.deposit };
    const released = made.worker.release({ ...input, activationKey: body.activation, seq, ...prev, scopes: made.scopes, due });
    if (!released.ok) {
      return refusal("deposit_refused", released.code);
    }
    const decoded = crypto.decodeObject("receipt", released.receipt);
    if (!decoded.ok) {
      throw new Error("the core made a receipt it can't decode");
    }
    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.kv.put(RECEIPTS, { seq, id: encodeBase64url(decoded.id) });
      this.#sql.exec("INSERT INTO unlogged (seq, id, receipt) VALUES (?, ?, ?)", seq, decoded.id, released.receipt);
      // A routine's budget counts occurrences, the first release of each; a task's and a web intent's count releases (rules 14, 18 and 53).
      if (!replaced && (root.kind !== "routine" || made.row === undefined)) {
        this.#sql.exec("INSERT INTO roots (root, served) VALUES (?, 1) ON CONFLICT (root) DO UPDATE SET served = served + 1", made.intent.root);
      }
      this.#sql.exec(
        "INSERT INTO served (root, slot, made, until, aud, receipt, release, scopes) VALUES (?, ?, 1, ?, ?, ?, ?, ?) " +
          `ON CONFLICT (root, slot) DO UPDATE SET made = made${replaced ? "" : " + 1"}, until = excluded.until, aud = excluded.aud, receipt = excluded.receipt, ` +
          "release = excluded.release, scopes = excluded.scopes",
        made.intent.root,
        made.slot,
        made.until,
        made.activation,
        released.receipt,
        released.release,
        JSON.stringify(made.scopes.map(({ scope, epoch }) => ({ scope, epoch }))),
      );
    });
    if (!(await this.#publish())) {
      return UNAVAILABLE;
    }
    return answer({ receipt: encodeBase64url(released.receipt), release: encodeBase64url(released.release), retry: false, logged: true });
  }

  /**
   * Rule 21: a session intent as its device's stamp. It is checked against the pinned chain, and once against the newest the backend serves
   * when it names a head the object doesn't hold. The stamp keeps the earlier of its `nbf` and the object's clock, and only moves forward.
   */
  async #stamp(intent: Uint8Array): Promise<BindingAnswer> {
    const now = Date.now();
    const check = (chain: BundleChain) => chain.verifyIntent({ intent, now, cancelled: [], as: "reader" });
    const held = this.#held();
    let verified = held === undefined ? undefined : check(held);
    if (verified === undefined || (!verified.ok && verified.code === "unknown_bundle_head")) {
      const newest = await this.#newest();
      if (!newest.ok) {
        return newest.code === "unavailable" ? UNAVAILABLE : refusal("stamp_refused", newest.code);
      }
      verified = check(newest.chain);
    }
    if (!verified.ok) {
      return refusal("stamp_refused", verified.code);
    }
    if (verified.kind !== "session") {
      return refusal("stamp_refused", "wrong_audience");
    }
    const seen = Math.min(verified.nbf, now);
    this.#sql.exec("INSERT INTO stamps (device, seen) VALUES (?, ?) ON CONFLICT (device) DO UPDATE SET seen = max(seen, excluded.seen)", verified.device, seen);
    const pin = this.#pin();
    return answer(pin === undefined ? {} : { pin });
  }

  /**
   * Rule 27's `cancel` (crypto objects spec, rule 98): a head that extends the pin, then a statement checked against the kept heads. A
   * rotation head that follows on from no pin has the object fetch the backend's chain (rule 80), which may not be had: the device sends again.
   */
  async #cancel(crypto: SyloCrypto, body: CancelBody): Promise<BindingAnswer> {
    const taken = body.head === undefined ? undefined : await this.#takeHead(crypto, body.head);
    if (taken === "unavailable") {
      return UNAVAILABLE;
    }
    const head = taken === undefined ? {} : { head: taken };
    const cancel = body.cancel === undefined ? {} : { cancel: this.#takeCancel(body.cancel) };
    const pin = this.#pin();
    return answer({ ...(pin === undefined ? {} : { pin }), ...head, ...cancel });
  }

  async #takeHead(crypto: SyloCrypto, head: Uint8Array): Promise<string> {
    const decoded = crypto.decodeObject("bundle", head);
    if (!decoded.ok) {
      return decoded.code;
    }
    const seq = Number(decoded.object.seq);
    // The route takes no credential, so a head has the object fetch the backend's chain only once the object verified it itself, and at
    // most once in the cooldown (rule 80; the backend API spec's rule 202). After a pin reset left a rotation record, one head can't show
    // the record met (rule 82): only this account's own genesis, which verifies alone, asks for the fetch.
    if (this.#held() === undefined && this.#rotations() > 0) {
      return seq === 0 && this.#verifiesAfter(crypto, [], head) ? this.#lookFor(head, seq, "stale_bundle") : "stale_bundle";
    }
    const followed = this.#followOn(crypto, head, seq);
    if (followed.follows || !isRotation(decoded.object)) {
      return followed.code;
    }
    // A rotation head that follows on from no pin: verified on the heads kept up to its `prev`, signature and authority included. One whose
    // `prev` the object doesn't keep, or that doesn't verify, is refused with no fetch.
    // After one fails, no other such head is read or verified for a few seconds: junk shaped like a rotation costs one check, then nothing.
    const now = Date.now();
    if (this.#unverifiedAt !== undefined && now - this.#unverifiedAt < UNVERIFIED_COOLDOWN_MS && now >= this.#unverifiedAt) {
      return followed.code;
    }
    const kept = [...this.#sql.exec("SELECT head FROM heads WHERE seq < ? ORDER BY seq", seq)].map((row) => bytes(row.head));
    const prev = kept.at(-1);
    const prior = prev === undefined ? undefined : crypto.decodeObject("bundle", prev);
    const named = decoded.object.prev;
    const follows = kept.length === seq && prior?.ok === true && named instanceof Uint8Array && sameBytes(named, prior.id);
    if (!(follows && this.#verifiesAfter(crypto, kept, head))) {
      this.#unverifiedAt = now;
      return followed.code;
    }
    return this.#lookFor(head, seq, followed.code);
  }

  // Whether `head` verifies as the next head after `kept`, heads of this account from its genesis (crypto objects rule 65, every step), on
  // a chain opened apart from the pinned one and dropped. With no `kept`, whether it is this account's genesis.
  #verifiesAfter(crypto: SyloCrypto, kept: readonly Uint8Array[], head: Uint8Array): boolean {
    if (this.#account === undefined) {
      return false;
    }
    const opened = openHeads(crypto, kept.length === 0 ? [head] : kept, { account: this.#account });
    if (!opened.ok) {
      return false;
    }
    try {
      return kept.length === 0 || opened.chain.extend(head).ok;
    } finally {
      opened.chain.drop();
    }
  }

  // The backend's chain, fetched for a head this object verified, at most once in the cooldown; within it the head keeps `refused`, the code
  // it had with no fetch. Then `taken` when the chain taken holds the head, `bundle_fork` when it holds another there.
  async #lookFor(head: Uint8Array, seq: number, refused: string): Promise<string> {
    const now = Date.now();
    if (this.#lookedAt !== undefined && now - this.#lookedAt < LOOK_COOLDOWN_MS) {
      return refused;
    }
    const newest = await this.#newest();
    // The cooldown starts once the backend has answered: a fetch that fails costs the next head no wait.
    if (newest.ok || newest.code !== "unavailable") {
      this.#lookedAt = now;
    }
    if (!newest.ok) {
      return newest.code;
    }
    const [kept] = [...this.#sql.exec("SELECT head FROM heads WHERE seq = ?", seq)];
    return kept !== undefined && sameBytes(bytes(kept.head), head) ? "taken" : "bundle_fork";
  }

  // A head taken as it follows on from the pin (rule 98): `follows` is false for one that neither extends the pin nor is a head the object holds.
  #followOn(crypto: SyloCrypto, head: Uint8Array, seq: number): { readonly follows: boolean; readonly code: string } {
    const held = this.#held();
    if (held === undefined) {
      // From the genesis when the object has none (rule 98).
      if (seq !== 0 || this.#account === undefined) {
        return { follows: false, code: "chain_broken" };
      }
      const opened = crypto.openChain({ heads: [head], pinned: { account: this.#account } });
      if (!opened.ok) {
        return { follows: true, code: opened.code };
      }
      this.#advance(opened.chain, [head]);
      return { follows: true, code: "taken" };
    }
    const last = held.last().seq;
    if (seq <= last) {
      // One it already holds is dropped, at the cost of a lookup.
      const [kept] = [...this.#sql.exec("SELECT head FROM heads WHERE seq = ?", seq)];
      const same = kept !== undefined && sameBytes(bytes(kept.head), head);
      return same ? { follows: true, code: "taken" } : { follows: false, code: "bundle_fork" };
    }
    if (seq !== last + 1) {
      return { follows: false, code: "chain_broken" };
    }
    const extended = held.extend(head);
    if (!extended.ok) {
      // A head at the next place whose `prev` is another head's follows on from no pin; any other refusal is the head's own.
      return { follows: extended.code !== "chain_broken", code: extended.code };
    }
    this.ctx.storage.transactionSync(() => {
      this.#sql.exec("INSERT INTO heads (seq, head) VALUES (?, ?)", seq, head);
      this.#record(held);
    });
    return { follows: true, code: "taken" };
  }

  #takeCancel(cancel: Uint8Array): string {
    const held = this.#held();
    if (held === undefined) {
      return "unknown_bundle_head";
    }
    const verified = held.verifyCancel(cancel);
    if (!verified.ok) {
      return verified.code;
    }
    if (verified.names !== "reset") {
      const target = verified.target instanceof Uint8Array ? encodeBase64url(verified.target) : verified.target;
      this.#sql.exec("INSERT INTO cancels (names, target) VALUES (?, ?) ON CONFLICT DO NOTHING", verified.names, target);
    }
    return "recorded";
  }

  /** Rule 27's `heads`, as the backend API spec's `edge_heads` (its rule 94): the kept heads from `from`, a page at a time. */
  #heads(from: number, limit: number): BindingAnswer {
    const rows = [...this.#sql.exec("SELECT seq, head FROM heads WHERE seq >= ? ORDER BY seq LIMIT ?", from, limit + 1)];
    const heads: string[] = [];
    let total = 0;
    let next: number | undefined;
    for (const row of rows) {
      const head = bytes(row.head);
      if (heads.length === limit || (heads.length > 0 && total + head.length > HEADS_PAGE_BYTES)) {
        next = Number(row.seq);
        break;
      }
      total += head.length;
      heads.push(encodeBase64url(head));
    }
    return answer(next === undefined ? { heads } : { heads, next });
  }

  /** Rule 27's `state`: the object's public, content-free data. */
  /**
   * `purge` (rule 52): the backend deleted this account, so everything kept goes, and the object starts again as one whose storage was lost
   * (rule 36), with a new `since` before anything else touches its empty storage. Nothing rebuilds, as the backend serves nothing of the account.
   */
  async #purge(): Promise<BindingAnswer> {
    this.#chain?.drop();
    this.#chain = undefined;
    this.#lookedAt = undefined;
    this.#unverifiedAt = undefined;
    await this.ctx.storage.deleteAll();
    this.#begin();
    return answer({});
  }

  #state(): BindingAnswer {
    const held = this.#held();
    const last = held?.last();
    const [pinned] = last === undefined ? [] : [...this.#sql.exec("SELECT head FROM heads WHERE seq = ?", last.seq)];
    const receipts = this.#publishedHead();
    const rotations = this.ctx.storage.kv.get(ROTATIONS);
    return answer({
      since: this.#since,
      ...(last === undefined ? {} : { pin: { seq: last.seq, id: encodeBase64url(last.head) }, identity: encodeBase64url(last.identity) }),
      ...(held === undefined ? {} : { trusted: this.#trusted(held) }),
      ...(typeof rotations === "number" ? { rotations } : {}),
      ...(pinned === undefined ? {} : { head: encodeBase64url(bytes(pinned.head)) }),
      ...(receipts === undefined ? {} : { receipts }),
    });
  }

  /**
   * The pinned chain's trusted set as `state` gives it (rule 80): the committed recovery key, and each trusted `biometric` key's public
   * key. The core keeps the set by key id; a key the last head no longer lists is read from the newest kept head that lists it.
   */
  #trusted(held: BundleChain): { readonly recovery?: string; readonly keys: readonly string[] } {
    const state = held.state();
    const found = new Map<string, Uint8Array>();
    const wanted = new Set(state.trusted.map((kid) => encodeBase64url(kid)));
    const take = (key: { readonly kid: Uint8Array; readonly pk: Uint8Array }): void => {
      const kid = encodeBase64url(key.kid);
      if (wanted.has(kid) && !found.has(kid)) {
        found.set(kid, key.pk);
      }
    };
    for (const device of held.last().devices) {
      device.keys.forEach(take);
    }
    if (found.size < wanted.size && this.#crypto !== undefined) {
      const crypto = this.#crypto;
      for (const row of this.#sql.exec("SELECT head FROM heads ORDER BY seq DESC")) {
        for (const key of listedKeys(crypto, bytes(row.head))) {
          take(key);
        }
        if (found.size === wanted.size) {
          break;
        }
      }
    }
    const keys = state.trusted.flatMap((kid) => {
      const pk = found.get(encodeBase64url(kid));
      return pk === undefined ? [] : [encodeBase64url(pk)];
    });
    return { ...(state.recovery === null ? {} : { recovery: encodeBase64url(state.recovery) }), keys };
  }
}

/** Whether a decoded head carries `!rotate` (crypto objects spec, rule 336): a rotation head, once its chain verifies. */
function isRotation(head: Readonly<Record<string, unknown>>): boolean {
  const ext = head.ext;
  return typeof ext === "object" && ext !== null && Reflect.get(ext, "!rotate") !== undefined;
}

// The `es256` keys a head's device entries list, each with its key id: where a trusted key that the last head dropped is found.
function listedKeys(crypto: SyloCrypto, head: Uint8Array): { readonly kid: Uint8Array; readonly pk: Uint8Array }[] {
  const decoded = crypto.decodeObject("bundle", head);
  const devices = decoded.ok && Array.isArray(decoded.object.devices) ? decoded.object.devices : [];
  return devices.flatMap((device: unknown) => {
    const keys: unknown = typeof device === "object" && device !== null ? Reflect.get(device, "keys") : undefined;
    return (Array.isArray(keys) ? keys : []).flatMap((key: unknown) => {
      const pk: unknown = typeof key === "object" && key !== null ? Reflect.get(key, "pk") : undefined;
      const alg: unknown = typeof key === "object" && key !== null ? Reflect.get(key, "alg") : undefined;
      return pk instanceof Uint8Array && alg === "es256" ? [{ kid: crypto.keyId("es256", pk), pk }] : [];
    });
  });
}

/** A chain from its genesis, head by head so no call passes the core's cap, then its pin (rule 66). A refusal drops what was opened. */
function openHeads(
  crypto: SyloCrypto,
  heads: readonly Uint8Array[],
  pinned: { readonly account: Uint8Array } | { readonly account: Uint8Array; readonly seq: number; readonly head: Uint8Array },
): { readonly ok: true; readonly chain: BundleChain } | { readonly ok: false; readonly code: string } {
  const [genesis, ...rest] = heads;
  if (genesis === undefined) {
    return { ok: false, code: "chain_broken" };
  }
  const opened = crypto.openChain({ heads: [genesis], pinned: null });
  if (!opened.ok) {
    return opened;
  }
  for (const head of rest) {
    const extended = opened.chain.extend(head);
    if (!extended.ok) {
      opened.chain.drop();
      return extended;
    }
  }
  const checked = opened.chain.checkPin(pinned);
  if (!checked.ok) {
    opened.chain.drop();
    return checked;
  }
  return { ok: true, chain: opened.chain };
}

/** What the root intent says that the due check and budgets read: the intent itself, or the routine or task intent a renewal renews. */
function rootOf(crypto: SyloCrypto, body: RedeemBody): { readonly ok: true; readonly root: RootInfo } | { readonly ok: false; readonly code: string } {
  const decoded = crypto.decodeObject("intent", body.intent);
  if (!decoded.ok) {
    return decoded;
  }
  const renewal = decoded.object.kind === "renewal";
  // A parent goes with a renewal alone (rule 30, step 3).
  if (renewal !== (body.parent !== undefined)) {
    return { ok: false, code: "wrong_parent" };
  }
  const root = renewal && body.parent !== undefined ? crypto.decodeObject("intent", body.parent) : decoded;
  if (!root.ok) {
    return { ok: false, code: "wrong_parent" };
  }
  const { kind, schedule, nbf, exp, releases } = root.object;
  if ((kind !== "routine" && kind !== "task" && kind !== "web") || typeof nbf !== "number" || typeof exp !== "number" || typeof releases !== "number") {
    // A session or sub-intent, which the background role refuses (crypto objects spec, rule 70, step 10), or a hands intent, which opens no data (rule 200).
    return { ok: false, code: "wrong_audience" };
  }
  return { ok: true, root: { kind, schedule, nbf, exp, releases } };
}

/**
 * The generation a deposit is sealed to, by its header's key id (rule 3). Releasing under one generation while signing with another, as a
 * rotation's first steps need (rule 6), isn't built: a deposit sealed to a generation that doesn't sign is refused `wrong_recipient`.
 */
function generationFor(
  crypto: SyloCrypto,
  keys: WorkerKeys,
  deposit: Uint8Array,
): { readonly ok: true; readonly worker: KeyRelease } | { readonly ok: false; readonly code: string } {
  const header = crypto.decodeObject("envelope", deposit);
  if (!header.ok) {
    return header;
  }
  const kid = header.object.kid;
  const signing = keys.generations.get(keys.signing);
  if (!(kid instanceof Uint8Array) || signing === undefined || !sameBytes(signing.recipientKid, kid)) {
    return { ok: false, code: "wrong_recipient" };
  }
  return { ok: true, worker: signing };
}

/**
 * The generations the Worker holds and the one it signs with, from its secrets; undefined, and every redemption unavailable, while the
 * signing generation's secret isn't bound or its keys aren't the ones the build's key set lists for it.
 */
function workerKeys(crypto: SyloCrypto, env: KeyReleaseEnv & { readonly KEYRELEASE_KEY_SET?: string }, deployment: Deployment): WorkerKeys | undefined {
  const signing = signingGeneration(env);
  const generations = new Map<number, KeyRelease>();
  for (const [generation, text] of masterSecrets(env)) {
    const master = decodeBase64url(text);
    if (master?.length === 32) {
      generations.set(generation, crypto.importKeyRelease(master));
      master.fill(0);
    }
  }
  const signer = signing === undefined ? undefined : generations.get(signing);
  const set = readKeySet(deployment, deployment === "local" ? env.KEYRELEASE_KEY_SET : undefined);
  const listed = set.ok ? set.set?.generations.find((entry) => entry.generation === signing) : undefined;
  if (signing === undefined || signer === undefined || !set.ok || (set.set !== undefined && (listed === undefined || !sameBytes(listed.sign, signer.signPk)))) {
    return undefined;
  }
  return { generations, signing };
}

const SERVICE_KEY = /^([A-Za-z0-9_-]{1,64}):([A-Za-z0-9_-]{43})$/;

/** The backend, reached with the Worker's own service key, for this object's account; undefined while either isn't configured. */
function backendOf(crypto: SyloCrypto, env: KeyReleaseEnv, account: Uint8Array): KeyReleaseBackend | undefined {
  const [, keyName, seedText] = (env.KEYRELEASE_SERVICE_KEY ?? "").match(SERVICE_KEY) ?? [];
  const seed = seedText === undefined ? undefined : decodeBase64url(seedText);
  const url = env.BACKEND_URL;
  if (keyName === undefined || seed?.length !== 32 || url === undefined || URL.parse(url) === null) {
    return undefined;
  }
  const key = crypto.importServiceKey(seed);
  seed.fill(0);
  return new KeyReleaseBackend({ url, account, keyName, key });
}
