// Deleting the account from this device (backend API spec, rules 117 to 124). Asking and cancelling each sign a request proof with this
// device's presence key, after Face ID or the passcode. Every device of the account reads the deletion and shows it only once its signed
// proof checks out against the device's own chain, and keeps it, so that when the wait has ended and the backend no longer takes the session
// (the purge is done) it erases this account's devices and keys here, and nothing of another account's, keeps that the account was deleted
// for the person to be told once (deleted-notice.ts), then signs out. It reads every minute while a deletion waits, and at once when any of
// the app's calls is refused 401, which is how the app first hears of a purge.
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { DeviceStore } from "../platform/device-store.ts";
import { type BackendTarget, fetchChain } from "../recovery/backend.ts";
import { askDeletion, cancelDeletion, DELETION_PATH, type Deletion, type DeletionAnswer, readDeletion } from "./backend.ts";
import { noteDeleted } from "./deleted-notice.ts";
import { DELETION_WORDS } from "./words.ts";

/** This device, while it is the session's account's: what deleting the account asks of it. */
export interface DeletingDevice {
  /** The account, 32 bytes. */
  account(): Uint8Array;
  presenceRequestProof(
    request: { readonly method: string; readonly target: string; readonly body: Uint8Array },
    prompt: string,
  ): Promise<{ readonly ok: true; readonly proof: Uint8Array } | { readonly ok: false; readonly reason: string }>;
  checkDeletionProof(proof: Uint8Array): { readonly ok: true; readonly device: Uint8Array } | { readonly ok: false; readonly code: string };
  /** Takes newer heads the backend serves, when they extend this device's chain. */
  adoptChain(heads: readonly Uint8Array[]): Promise<boolean>;
}

export interface DeletionSource {
  readonly target: BackendTarget;
  /** This device when it is the account's the session names; undefined otherwise. */
  device(): Promise<DeletingDevice | undefined>;
  /** The account this phone's current device is on, base64url: the one a deletion kept here is looked up by once the session is gone. */
  account(): Promise<string | undefined>;
  /** Erases what this phone keeps of `account` (base64url): its devices and their keys, wherever they are kept, and nothing of another account. */
  erase(account: string): Promise<void>;
  /** Signs the person out once their account is gone. */
  onDeleted(): void;
  /** Where the app hears the backend refuse the session's tokens (core/auth/refusals.ts): each refusal reads the deletion at once. */
  readonly refusals?: { listen(listener: () => void): () => void };
  readonly store: DeviceStore;
  readonly now?: () => number;
}

/**
 * What the screens show: not read yet, or not readable here; no deletion; one waiting (or begun), checked on this device; or the account
 * deleted. `problem` is why the last ask, cancel or read didn't happen, content-free (`words.ts` says it), until the next one.
 */
export type DeletionSnapshot = (
  | { readonly status: "unknown" }
  | { readonly status: "none" }
  | { readonly status: "pending"; readonly requested: number; readonly due: number; readonly started: boolean }
  | { readonly status: "deleted" }
) & { readonly busy?: "asking" | "cancelling"; readonly problem?: string };

/** What asking or cancelling came to: done, or why not, content-free. */
export type DeletionOutcome = { readonly ok: true } | { readonly ok: false; readonly problem: string };

/** How often a deletion is read again while one waits, so this device sees a cancel or the end within a minute; and otherwise. */
const PENDING_MS = 60_000;
const IDLE_MS = 15 * 60_000;
const KEPT_PREFIX = "sylo.deletion.";

/** A deletion this device checked, as it keeps it for its account until the deletion ends. */
interface Kept {
  readonly requested: number;
  readonly due: number;
  readonly proof: string;
}

export class DeletionCore {
  readonly #source: DeletionSource;
  readonly #now: () => number;
  readonly #listeners = new Set<() => void>();
  #snapshot: DeletionSnapshot = { status: "unknown" };
  /** The ask or cancel in progress, which every snapshot carries until it settles, whatever a read sets meanwhile. */
  #busy: "asking" | "cancelling" | undefined;
  /**
   * Bumped as an ask or a cancel starts and as it settles: a read whose answer comes back after either was sent before it, and says what
   * the deletion was, not what it is (a read answered after Keep my account would put the deletion back), so it is not taken.
   */
  #changes = 0;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #reading: Promise<void> | undefined;
  #unlisten: (() => void) | undefined;
  #started: boolean = false;
  #disposed: boolean = false;

  constructor(source: DeletionSource) {
    this.#source = source;
    this.#now = source.now ?? Date.now;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly getSnapshot = (): DeletionSnapshot => this.#snapshot;

  /**
   * Reads now, then again every minute while a deletion waits (from the moment one is asked for or read) and every quarter hour otherwise,
   * and at once each time the backend refuses the session's tokens, until disposed.
   */
  start(): void {
    this.#started = true;
    this.#unlisten = this.#source.refusals?.listen(() => {
      if (!this.#disposed && this.#snapshot.status !== "deleted") {
        void this.refresh();
      }
    });
    void this.refresh().finally(() => this.#schedule());
  }

  dispose(): void {
    this.#disposed = true;
    this.#unlisten?.();
    if (this.#timer !== undefined) {
      clearTimeout(this.#timer);
    }
    this.#listeners.clear();
  }

  /** Reads the deletion; a read asked for while one runs joins it. Settles, never rejecting. */
  refresh(): Promise<void> {
    this.#reading ??= this.#read()
      .catch(() => undefined)
      .finally(() => {
        this.#reading = undefined;
      });
    return this.#reading;
  }

  /** Asks for the account's deletion, signed after the person's check on this device. */
  ask(): Promise<DeletionOutcome> {
    return this.#change("asking", "POST", DELETION_WORDS.askPrompt, async (answer) => {
      if (answer.kind !== "deletion" || answer.deletion === undefined) {
        return { ok: false, problem: problemOf(answer) };
      }
      return (await this.#take(answer.deletion)) ? { ok: true } : { ok: false, problem: "unverified" };
    });
  }

  /** Cancels the account's pending deletion, signed after the person's check on this device. */
  cancel(): Promise<DeletionOutcome> {
    return this.#change("cancelling", "DELETE", DELETION_WORDS.cancelPrompt, async (answer) => {
      if (answer.kind === "deletion") {
        await this.#forget();
        this.#set({ status: "none" });
        return { ok: true };
      }
      if (answer.kind === "refused" && answer.code === "deletion_started") {
        // a read already on its way was sent before this cancel and isn't taken: read again once it has settled
        await this.#reading;
        await this.refresh();
      }
      return { ok: false, problem: problemOf(answer) };
    });
  }

  async #change(
    busy: "asking" | "cancelling",
    method: "POST" | "DELETE",
    prompt: string,
    then: (answer: DeletionAnswer) => Promise<DeletionOutcome>,
  ): Promise<DeletionOutcome> {
    this.#busy = busy;
    this.#changes += 1;
    this.#set(withoutExtras(this.#snapshot));
    const outcome = await this.#sign(method, prompt)
      .then(async (proof) => ("problem" in proof ? proof : then(await (method === "POST" ? askDeletion : cancelDeletion)(this.#source.target, proof.proof))))
      .catch((): DeletionOutcome => ({ ok: false, problem: "failed" }));
    this.#busy = undefined;
    this.#changes += 1;
    const now = this.#snapshot;
    this.#set(outcome.ok ? withoutExtras(now) : { ...withoutExtras(now), problem: outcome.problem });
    return outcome;
  }

  async #sign(method: "POST" | "DELETE", prompt: string): Promise<{ readonly proof: Uint8Array } | { readonly ok: false; readonly problem: string }> {
    const device = await this.#source.device();
    if (device === undefined) {
      return { ok: false, problem: "no_device" };
    }
    const signed = await device.presenceRequestProof({ method, target: DELETION_PATH, body: new Uint8Array() }, prompt);
    return signed.ok ? { proof: signed.proof } : { ok: false, problem: signed.reason };
  }

  async #read(): Promise<void> {
    const sent = this.#changes;
    const stale = () => this.#changes !== sent;
    const answer = await readDeletion(this.#source.target);
    if (answer.kind === "signed_out") {
      await this.#ended();
      return;
    }
    if (stale()) {
      return;
    }
    if (answer.kind !== "deletion") {
      this.#set({ ...withoutExtras(this.#snapshot), problem: problemOf(answer) });
      return;
    }
    if (answer.deletion === undefined) {
      await this.#forget();
      if (!stale()) {
        this.#set({ status: "none" });
      }
      return;
    }
    if (!(await this.#take(answer.deletion, stale)) && !stale()) {
      this.#set({ status: "unknown", problem: "unverified" });
    }
  }

  /**
   * A deletion the backend answered: shown and kept only once its proof checks out here, after newer heads once if it names one; never once
   * the answer is `stale` (an ask or a cancel went after its read).
   */
  async #take(deletion: Deletion, stale: () => boolean = () => false): Promise<boolean> {
    const device = await this.#source.device();
    if (device === undefined) {
      return false;
    }
    let checked = device.checkDeletionProof(deletion.proof);
    if (
      !checked.ok &&
      checked.code === "unknown_bundle_head" &&
      (await fetchChain(this.#source.target).then(
        (heads) => device.adoptChain(heads),
        () => false,
      ))
    ) {
      checked = device.checkDeletionProof(deletion.proof);
    }
    if (!checked.ok || stale()) {
      return false;
    }
    const kept: Kept = { requested: deletion.requested, due: deletion.due, proof: encodeBase64url(deletion.proof) };
    await this.#source.store.set(`${KEPT_PREFIX}${encodeBase64url(device.account())}`, JSON.stringify(kept)).catch(() => undefined);
    if (stale()) {
      return false;
    }
    this.#set({ status: "pending", requested: deletion.requested, due: deletion.due, started: deletion.started });
    return true;
  }

  /**
   * The backend no longer takes the session. Once the wait of a deletion this device checked has ended, that is the purge: this account's
   * devices and keys are erased here and the person signed out. Otherwise nothing is erased: the session ended some other way.
   */
  async #ended(): Promise<void> {
    const account = await this.#source.account();
    const kept = account === undefined ? undefined : await this.#kept(account);
    if (account === undefined || kept === undefined || this.#now() < kept.due) {
      this.#set({ status: "unknown" });
      return;
    }
    await this.#source.erase(account);
    // Kept before the deletion it came from is forgotten, so an app ended between the two still tells the person at its next launch.
    await noteDeleted(this.#source.store);
    await this.#source.store.delete(`${KEPT_PREFIX}${account}`).catch(() => undefined);
    this.#set({ status: "deleted" });
    this.#source.onDeleted();
  }

  async #kept(account: string): Promise<Kept | undefined> {
    const text = await this.#source.store.get(`${KEPT_PREFIX}${account}`).catch(() => undefined);
    try {
      const value: unknown = text === undefined ? undefined : JSON.parse(text);
      const due = typeof value === "object" && value !== null ? Reflect.get(value, "due") : undefined;
      return typeof due === "number" ? (value as Kept) : undefined;
    } catch {
      return undefined;
    }
  }

  async #forget(): Promise<void> {
    const account = await this.#source.account();
    if (account !== undefined) {
      await this.#source.store.delete(`${KEPT_PREFIX}${account}`).catch(() => undefined);
    }
  }

  /** Sets the one timer for the next read, by what the snapshot is now, in place of any set before. */
  #schedule(): void {
    if (!this.#started || this.#disposed) {
      return;
    }
    clearTimeout(this.#timer);
    this.#timer = undefined;
    if (this.#snapshot.status === "deleted") {
      return;
    }
    const wait = this.#snapshot.status === "pending" ? PENDING_MS : IDLE_MS;
    this.#timer = setTimeout(() => void this.refresh().finally(() => this.#schedule()), wait);
  }

  #set(snapshot: DeletionSnapshot): void {
    const wasPending = this.#snapshot.status === "pending";
    this.#snapshot = this.#busy === undefined ? snapshot : { ...snapshot, busy: this.#busy };
    // A deletion asked for here, or first read, moves the next read to a minute away, rather than the quarter hour the timer was set for.
    if (wasPending !== (snapshot.status === "pending")) {
      this.#schedule();
    }
    for (const listener of this.#listeners) {
      listener();
    }
  }
}

function withoutExtras(snapshot: DeletionSnapshot): DeletionSnapshot {
  const { busy: _busy, problem: _problem, ...rest } = snapshot;
  return rest as DeletionSnapshot;
}

function problemOf(answer: DeletionAnswer): string {
  switch (answer.kind) {
    case "refused":
      return answer.detail === undefined ? answer.code : `${answer.code}:${answer.detail}`;
    case "deletion":
      return "unexpected";
    default:
      return answer.kind;
  }
}
