// The device being made for the account, for the onboarding's Keys step to watch without a debugger: the enrolment under way (the device
// that starts the account posting its genesis and registering), the device made (where its keys are, what an approval asks for, how long it
// took), or the enrolment's failure as its own result says it. this-device.ts tells it at the points where it already enrols and joins, after
// each step's own work: nothing here is read back by the device code, and nothing in it opens, makes, posts, keeps or retries anything.
// Content-free: no key or account is kept here, and a device's id only to match the time its keys took to the device that enrolled.
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { Custody } from "./app-device.ts";
import type { EnrollResult } from "./enroll.ts";

/** How the device became the account's: it started the account with its genesis, or joined it with the recovery words. */
/** How this device came to be on the account: it started it, its recovery words added it (`join`), or another of its devices did (`pair`). */
export type MadeHow = "start" | "join" | "pair";

/** An enrolment that didn't start the account, exactly as enroll.ts said it (`no_device` with its content-free code). */
export type EnrollFailure = Exclude<EnrollResult, { readonly ok: true }>;

export type DeviceMaking =
  /** Nothing made for an account in this run of the app: no sign-in started one, or the device was made and kept before this launch. */
  | { readonly kind: "none" }
  /** The device that starts the account is enrolling: its genesis posted, the device registered (its keys made first, if not already). */
  | { readonly kind: "making"; readonly how: "start"; readonly since: number }
  | {
      readonly kind: "made";
      readonly how: MadeHow;
      /** Where its keys are and what an approval asks for, read from it as it was made; undefined only where it couldn't be read. */
      readonly custody: Custody | undefined;
      /** When it was done, ms since the epoch. */
      readonly at: number;
      /** How long it took, ms: the enrolment (genesis posted, device registered), or the join (keys made, its head posted, kept). */
      readonly tookMs: number;
      /** How long making its keys took, ms, where they were made in this run of the app (a first device's, as the sign-in named it). */
      readonly keysMs?: number;
    }
  | { readonly kind: "failed"; readonly how: "start"; readonly failure: EnrollFailure; readonly at: number };

/** Hears the report. What it returns is never read or waited on: a promise it returns is dropped, its failure with it. */
export type MakingListener = (making: DeviceMaking) => void;

const NONE: DeviceMaking = { kind: "none" };

/** What a device that enrolled or joined gives the report: its id, and its custody, read only when it's told. */
export interface MadeDevice {
  readonly id: Uint8Array;
  readonly custody: () => Custody;
}

/**
 * The report this-device.ts tells and the app watches. Every tell runs to its end whatever a listener does: a listener's throw is dropped,
 * and a tell never throws into the device code that made it.
 */
export class MakingReport {
  #now: DeviceMaking = NONE;
  readonly #listeners = new Set<MakingListener>();
  /** How long each device made in this run took to make, by its id (base64url), for the one that enrols. */
  readonly #keys = new Map<string, number>();
  readonly #clock: () => number;
  /** When the last join began making its device: a join's start is never shown, as the Join screen shows its own. */
  #joinSince: number | undefined;

  constructor(clock: () => number = Date.now) {
    this.#clock = clock;
  }

  /** What is known now. */
  get(): DeviceMaking {
    return this.#now;
  }

  /** Hears each change from now on; returns the way to stop hearing. */
  watch(listener: MakingListener): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  /** A device was made and kept (app-device.ts `onMade`). */
  keysMade(id: Uint8Array, ms: number): void {
    this.#quietly(() => this.#keys.set(encodeBase64url(id), ms));
  }

  /** The device that starts the account begins enrolling. Returns when, for `enrolled`. */
  enrolling(): number {
    const since = this.#clock();
    this.#tell({ kind: "making", how: "start", since });
    return since;
  }

  /** The enrolment ended with `result`, `sent` being the device it last sent (none when it had no device to send). */
  enrolled(result: EnrollResult | undefined, since: number, sent: MadeDevice | undefined): void {
    const at = this.#clock();
    if (result === undefined) {
      this.#tell(NONE);
    } else if (!result.ok) {
      this.#tell({ kind: "failed", how: "start", failure: result, at });
    } else {
      this.#tell(this.#made("start", since, at, sent));
    }
  }

  /** A join began making its device with the recovery words. */
  joining(): void {
    this.#joinSince = this.#clock();
  }

  /** The joined device is kept as this device: added with the recovery words (`join`), or by another of the person's devices (`pair`). */
  joined(device: MadeDevice, how: "join" | "pair" = "join"): void {
    const at = this.#clock();
    const since = this.#joinSince ?? at;
    this.#joinSince = undefined;
    this.#tell(this.#made(how, since, at, device));
  }

  #made(how: MadeHow, since: number, at: number, device: MadeDevice | undefined): DeviceMaking {
    let custody: Custody | undefined;
    let keysMs: number | undefined;
    this.#quietly(() => {
      custody = device?.custody();
    });
    this.#quietly(() => {
      keysMs = device === undefined ? undefined : this.#keys.get(encodeBase64url(device.id));
    });
    return { kind: "made", how, custody, at, tookMs: Math.max(0, at - since), ...(keysMs === undefined ? {} : { keysMs }) };
  }

  #tell(next: DeviceMaking): void {
    this.#now = next;
    for (const listener of [...this.#listeners]) {
      this.#quietly(() => dropped(listener(next)));
    }
  }

  #quietly(run: () => void): void {
    try {
      run();
    } catch {
      // the report's onlookers and reads never reach the device code that told it
    }
  }
}

/** A listener's returned promise, never waited on: its failure is caught here, so an async listener's throw is unhandled nowhere. */
function dropped(returned: unknown): void {
  if (typeof returned === "object" && returned !== null && typeof Reflect.get(returned, "then") === "function") {
    Promise.resolve(returned).catch(() => undefined);
  }
}

/** The app's one report, told by this device (this-device.ts). */
export const deviceMakingReport = new MakingReport();

/** What the app knows now of the device being made for the account. */
export function deviceMaking(): DeviceMaking {
  return deviceMakingReport.get();
}

/** Hears each change to it; returns the way to stop. */
export function watchDeviceMaking(listener: MakingListener): () => void {
  return deviceMakingReport.watch(listener);
}
