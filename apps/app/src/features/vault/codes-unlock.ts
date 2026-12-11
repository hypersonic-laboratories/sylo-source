/**
 * The Codes tab's one check (crypto objects spec, rule 229): opening the tab asks once (Face ID, a fingerprint or the passcode; the browser's
 * own check on the web), then every code shows until the tab is left, the app leaves the foreground, or the Vault's cap ends it. Every way out
 * locks the Vault's side too (`lockCodes`), so nothing here can keep codes showing; the Vault's own end time backs that up.
 *
 *   const unlock = new CodesUnlock(lock, { reason, now, later, changed });
 *   unlock.enter()            // the tab is in front: asks once
 *   unlock.unlock()           // the prompt's button, after a check was dismissed
 *   unlock.appState("background")
 *   unlock.leave()            // another tab or page in front, or the page closed
 */
import { useEffect, useRef, useState } from "react";
import { AppState } from "react-native";

/** The Vault's own cap (vault-core's `CODES_UNLOCK_MS`): the screen never keeps codes up longer, even if a clock moved. */
export const CODES_UNLOCK_MS = 5 * 60_000;

export type CodesPhase = "locked" | "checking" | "open";

/** Why the tab stayed locked: said under its prompt (`unlockLine`). */
export type CodesRefusal = "cancelled" | "failed" | "passcode" | "offline";

export type CodesUnlocked = { ok: true; until: number } | { ok: false; reason: CodesRefusal };

/** What the tab asks of the Vault's store. */
export interface CodesLock {
  unlockCodes: (reason: string) => Promise<CodesUnlocked>;
  lockCodes: () => void;
}

export interface CodesUnlockClock {
  reason: string;
  now: () => number;
  /** Runs `run` after `ms`; the function it gives back cancels it. */
  later: (run: () => void, ms: number) => () => void;
  changed: () => void;
  /** Whether being in front asks by itself (the Codes tab), or only Unlock does (a login's own page, which is opened for other things too). */
  askOnEnter?: boolean;
}

export class CodesUnlock {
  readonly #lock: CodesLock;
  readonly #clock: CodesUnlockClock;
  #phase: CodesPhase = "locked";
  #refused: CodesRefusal | null = null;
  #front = false;
  // which showing a check belongs to: one that comes back after the tab was left, or locked, opens nothing
  #turn = 0;
  #cancelCap: (() => void) | undefined;
  // the codes were showing when the app left: coming back to the tab asks again, as opening it does
  #askOnReturn = false;
  // the app's last foreground state: a check that passes while the app is away shows nothing until it is back
  #active = true;
  // a passed check waiting for the app to be in front again, and until when it holds
  #heldUntil = 0;

  constructor(lock: CodesLock, clock: CodesUnlockClock) {
    this.#lock = lock;
    this.#clock = clock;
  }

  get phase(): CodesPhase {
    return this.#phase;
  }

  get refused(): CodesRefusal | null {
    return this.#refused;
  }

  /** The tab is in front: asks once. A check the person dismissed is not asked again until they press Unlock. */
  enter(): void {
    if (this.#front) return;
    this.#front = true;
    this.#refused = null;
    if (this.#clock.askOnEnter !== false) void this.#ask();
  }

  /** The prompt's button. */
  async unlock(): Promise<void> {
    if (!this.#front || this.#phase !== "locked") return;
    await this.#ask();
  }

  /** The person's own Lock, or anything else that hides the codes while the tab stays in front. */
  lock(): void {
    this.#end();
  }

  /** Another tab or page is in front, or the page closed. */
  leave(): void {
    this.#front = false;
    this.#askOnReturn = false;
    this.#end();
  }

  /** The app's foreground state. The check's own sheet (Face ID, the device credential) takes the app out of "active" while it is open: that is not leaving. */
  appState(state: string): void {
    this.#active = state === "active";
    if (state === "active") {
      if (this.#heldUntil > 0 && this.#phase === "checking") {
        const until = this.#heldUntil;
        this.#heldUntil = 0;
        this.#open(until);
        return;
      }
      if (this.#askOnReturn && this.#front && this.#phase === "locked" && this.#clock.askOnEnter !== false) {
        this.#askOnReturn = false;
        void this.#ask();
      }
      return;
    }
    if (this.#phase === "open") {
      this.#askOnReturn = true;
      this.#end();
    }
  }

  async #ask(): Promise<void> {
    if (this.#phase !== "locked") return;
    const turn = ++this.#turn;
    this.#refused = null;
    this.#set("checking");
    const unlocked = await this.#lock.unlockCodes(this.#clock.reason);
    if (turn !== this.#turn) return;
    if (!this.#front) {
      this.#end();
      return;
    }
    if (!unlocked.ok) {
      this.#refused = unlocked.reason;
      this.#set("locked");
      return;
    }
    if (!this.#active) {
      this.#heldUntil = unlocked.until;
      return;
    }
    this.#open(unlocked.until);
  }

  #open(until: number): void {
    // never longer than the cap from now, whatever the clock did meanwhile; the Vault holds its own end time too
    const left = Math.min(CODES_UNLOCK_MS, until - this.#clock.now());
    if (left <= 0) {
      this.#end();
      return;
    }
    this.#cancelCap = this.#clock.later(() => this.#end(), left);
    this.#set("open");
  }

  #end(): void {
    this.#turn += 1;
    this.#heldUntil = 0;
    this.#cancelCap?.();
    this.#cancelCap = undefined;
    this.#lock.lockCodes();
    this.#set("locked");
  }

  #set(phase: CodesPhase): void {
    this.#phase = phase;
    this.#clock.changed();
  }
}

/**
 * The tab's unlock while `front` (the Codes tab chosen and its page focused): its phase and why it stayed locked, re-rendered as they change.
 * Locks on leaving, on the app leaving the foreground and on unmount.
 */
export function useCodesUnlock(lock: CodesLock, front: boolean, reason: string, askOnEnter = true) {
  const [, setTick] = useState(0);
  const ref = useRef<CodesUnlock | null>(null);
  if (ref.current === null) {
    ref.current = new CodesUnlock(lock, {
      reason,
      now: Date.now,
      later: (run, ms) => {
        const t = setTimeout(run, ms);
        return () => clearTimeout(t);
      },
      changed: () => setTick((n) => n + 1),
      askOnEnter,
    });
  }
  const unlock = ref.current;
  useEffect(() => {
    if (front) unlock.enter();
    else unlock.leave();
  }, [front, unlock]);
  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => unlock.appState(state));
    return () => {
      sub.remove();
      unlock.leave();
    };
  }, [unlock]);
  return unlock;
}
