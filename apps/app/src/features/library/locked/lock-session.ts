/**
 * Whether Locked is open on this device, and when it closes (spec 2.3.3, steps 2 and 7). A tap never opens it: only a passed check (the platform's, through the
 * custody) or the password does. It closes, and drops the lock's secret, every item key and every rendered byte, when the person leaves the view, the app goes to
 * the background, the screen locks, or 5 minutes pass with no touch. A check or a try that answers after any of those opens nothing.
 *
 *   const lock = new LockSession(custody, { now, later, changed });
 *   lock.enter()            // the Locked view is in front (still closed)
 *   await lock.open()       // the platform check, then the items
 *   await lock.openWithPassword(text)
 *   lock.touch()            // any interaction while open: the idle timer starts again
 *   lock.appState("background") / lock.leave() / lock.relock()
 */
import { t } from "@lingui/core/macro";
import { LOCK_IDLE_MS, type PasswordTry } from "./lock-rules";

/** A locked item as the device read it after opening: the names and places are inside the seal, so they exist only here and only while open. */
export type LockedEntry = {
  readonly id: string;
  readonly kind: "file" | "folder";
  readonly name: string;
  readonly parent?: string;
  readonly size: number;
  readonly media?: string;
  readonly at: number;
  /** When it was moved to Trash (ms), on a trash root only: what is under a trashed folder carries nothing and is in Trash by its folder. */
  readonly trashed?: number;
};

/** What the device's own check came to: `none` where this device has no biometric or passcode check (so only the password opens Locked). */
export type CheckResult = "passed" | "cancelled" | "failed" | "none" | "missing" | "unreadable";

/** What the session asks of the device. The keyed work behind each is the crypto core's; none of it is here. */
export interface LockCustody {
  /** Whether this device has a platform check that opens Locked (a phone's, the desktop app's presence key, a web passkey with PRF). */
  hasCheck(): boolean;
  /** Whether the lock has a password set (from the lock's public record). */
  hasPassword(): boolean;
  /** The platform check; on a pass the lock's secret is held in the custody's memory. */
  check(reason: string): Promise<CheckResult>;
  /** A password try, answered by the Worker's limits; on `ok` the lock's secret is held in memory. */
  tryPassword(password: string): Promise<PasswordTry>;
  /** Reads and opens the locked items with the held secret. */
  entries(): Promise<readonly LockedEntry[]>;
  /** Zeroes the lock's secret and every item key. */
  drop(): void;
}

export type LockPhase = "closed" | "checking" | "open";
export type LockWhy = "cancelled" | "failed" | "unreadable" | "missing";

export interface LockClock {
  now: () => number;
  later: (run: () => void, ms: number) => () => void;
  changed: () => void;
  /** Called on every relock so the screen drops what it rendered (memory images, object URLs). */
  dropRenders?: () => void;
}

export class LockSession {
  readonly #custody: LockCustody;
  readonly #clock: LockClock;
  #phase: LockPhase = "closed";
  #entries: readonly LockedEntry[] = [];
  #why: LockWhy | null = null;
  #tried: Exclude<PasswordTry, { kind: "ok" }> | null = null;
  #waitUntil = 0;
  // which opening a late answer belongs to: any relock moves it on
  #turn = 0;
  #cancelIdle: (() => void) | undefined;

  constructor(custody: LockCustody, clock: LockClock) {
    this.#custody = custody;
    this.#clock = clock;
  }

  get phase(): LockPhase {
    return this.#phase;
  }
  /** Empty unless open. */
  get entries(): readonly LockedEntry[] {
    return this.#phase === "open" ? this.#entries : [];
  }
  get why(): LockWhy | null {
    return this.#why;
  }
  get tried(): Exclude<PasswordTry, { kind: "ok" }> | null {
    return this.#tried;
  }
  /** Seconds left of a wrong-try wait, 0 when none. */
  waitLeft(): number {
    return Math.max(0, Math.ceil((this.#waitUntil - this.#clock.now()) / 1000));
  }

  /** The platform check's button, and the first thing a view in front does: asks once. */
  async open(reason = t`Open your Locked folder`): Promise<void> {
    if (this.#phase !== "closed") return;
    if (!this.#custody.hasCheck()) return;
    const turn = this.#begin();
    const checked = await this.#custody.check(reason);
    if (turn !== this.#turn) {
      // a check that passed after a relock may have put the secret in the custody's memory: it goes now
      this.#dropLate();
      return;
    }
    if (checked === "passed") await this.#opened(turn);
    else {
      this.#phase = "closed";
      this.#why = checked === "failed" || checked === "cancelled" || checked === "missing" || checked === "unreadable" ? checked : null;
      this.#clock.changed();
    }
  }

  async openWithPassword(password: string): Promise<void> {
    if (this.#phase !== "closed" || this.waitLeft() > 0) return;
    const turn = this.#begin();
    const tried = await this.#custody.tryPassword(password);
    if (turn !== this.#turn) {
      this.#dropLate();
      return;
    }
    if (tried.kind === "ok") {
      await this.#opened(turn);
      return;
    }
    this.#phase = "closed";
    this.#tried = tried;
    if (tried.kind === "wait") this.#waitUntil = this.#clock.now() + tried.seconds * 1000;
    this.#clock.changed();
  }

  /** Reads the entries again while open, after a write (this device's own, or one the key page relayed): the list is what Locked holds now, not what it held at the opening. */
  async reread(): Promise<void> {
    if (this.#phase !== "open") return;
    const turn = this.#turn;
    let read: readonly LockedEntry[];
    try {
      read = await this.#custody.entries();
    } catch {
      return;
    }
    if (turn !== this.#turn || this.#phase !== "open") return;
    this.#entries = read;
    this.#clock.changed();
  }

  /** Any interaction while open: the idle timer starts again. */
  touch(): void {
    if (this.#phase === "open") this.#arm();
  }

  /** The view is left, or closed. */
  leave(): void {
    this.relock();
  }

  /** `background` is the screen locking or the app leaving; `inactive` is only a system sheet (the check itself), which must not close what it is opening. */
  appState(state: string): void {
    if (state === "background") this.relock();
  }

  relock(): void {
    this.#turn += 1;
    this.#cancelIdle?.();
    this.#cancelIdle = undefined;
    const was = this.#phase !== "closed" || this.#entries.length > 0;
    this.#entries = [];
    this.#custody.drop();
    this.#clock.dropRenders?.();
    this.#phase = "closed";
    this.#why = null;
    if (was) this.#clock.changed();
  }

  /** A late answer's secret goes, unless a newer opening is under way: the custody holds one secret, and zeroing it would take that opening's. The newer one drops it at its own end. */
  #dropLate(): void {
    if (this.#phase === "closed") this.#custody.drop();
  }

  #begin(): number {
    this.#turn += 1;
    this.#phase = "checking";
    this.#why = null;
    this.#tried = null;
    this.#clock.changed();
    return this.#turn;
  }

  async #opened(turn: number): Promise<void> {
    let read: readonly LockedEntry[];
    try {
      read = await this.#custody.entries();
    } catch {
      if (turn === this.#turn) {
        this.#custody.drop();
        this.#phase = "closed";
        this.#why = "unreadable";
        this.#clock.changed();
      }
      return;
    }
    if (turn !== this.#turn) {
      this.#dropLate();
      return;
    }
    this.#entries = read;
    this.#phase = "open";
    this.#arm();
    this.#clock.changed();
  }

  #arm(): void {
    this.#cancelIdle?.();
    this.#cancelIdle = this.#clock.later(() => this.relock(), LOCK_IDLE_MS);
  }
}
