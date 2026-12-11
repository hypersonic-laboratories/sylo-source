/**
 * The Keys step on the device really being made: what the screen holds and does, apart from how it looks (Keys.tsx draws it on the designed
 * forge). It watches src/core's report of the device being made for the account (core/device/making.ts) and never asks it for anything: the
 * keys are made at sign-in, before this screen can exist, so the forge plays as a receipt of what happened, waiting on the real result when
 * it isn't in yet, never on a timer pretending.
 *
 *   explain ─Continue─► forge ─┬─ made (in this run) ─► the keys fuse ─► done (the receipt) ─Continue─► the walk goes on
 *      │                        ├─ under way ─► orbiting, "Making your keys…" until it's made or fails
 *      │                        └─ failed ─► the core's own sentence; Try again where the core retries, Continue always
 *      └─ the report silent in this run (a relaunch):
 *           the device made before (this device kept when) or found on the account ─► done at once: the receipt, nothing replayed
 *           neither ─► not ready (no sentence of the core's to give), Continue always, Try again while the chat can try
 *
 * A device's custody alone never says it was made for the account: the app reads it whenever it opens the device, enrolled or not.
 * Try again is the core's own retry (the chat's connection tries the enrolment again, as it does when the app returns to the foreground),
 * shown only while there is a chat to ask and asked once per failure told; nothing here makes, posts or keeps anything.
 */
import { t } from "@lingui/core/macro";
import { unnamedSylo } from "@/i18n/words";
import { setupLine } from "../../../core/auth/setup-words";
import { statusLine } from "../../../core/chat/copy";
import type { Custody } from "../../../core/device/app-device";
import { deviceProblemOf } from "../../../core/device/enroll";
import type { DeviceMaking, EnrollFailure, MadeHow } from "../../../core/device/making";

/** What this device kept of the Keys step (state/onboarding.ts `keys`): when its device was made (null for a failure), and how. */
export interface KeysKept {
  readonly at: number | null;
  readonly how: MadeHow;
}

/** What the screen reads: src/core's report, the device as the app last saw it, what this device kept, and the core's retry. */
export interface KeysSource {
  /** The report of the device being made for the account, in this run of the app. */
  making(): DeviceMaking;
  /** This device's custody as the app last saw it (core/device/custody-state.ts), for a device made before this launch. */
  custody(): Custody | undefined;
  /** Hears each change to the report. */
  watch(listener: () => void): () => void;
  /** What this device kept of the step from an earlier run: a device made then (its day, and how), or a failure; null where nothing. */
  kept?(): KeysKept | null;
  /** Whether the session found this device on the account (its standing `on`): its enrolment or join landed, in whatever run. */
  onAccount?(): boolean;
  /** Whether the core's retry can be asked now (a chat to ask): Try again is shown only then. Absent: whenever `retry` is given. */
  canRetry?(): boolean;
  /** The core's own retry of a failed enrolment, where it offers one now: whether it was asked. */
  retry?(): boolean;
}

export type KeysTruthState =
  | { readonly kind: "making" }
  | {
      readonly kind: "made";
      readonly how: MadeHow;
      readonly custody: Custody | undefined;
      /** Made in this run of the app: the forge plays it. A device kept from before goes straight to the receipt. */
      readonly fresh: boolean;
      readonly at?: number;
      readonly tookMs?: number;
      readonly keysMs?: number;
    }
  /**
   * Not made for the account: the enrolment's failure in the core's own sentence, or, the report silent in this run and nothing saying the
   * device is on the account, no sentence (`line` null: the core said nothing this run to quote).
   */
  | { readonly kind: "failed"; readonly line: string | null; readonly canRetry: boolean };

export type KeysPhase = "explain" | "forge" | "done";

export interface KeysView {
  readonly phase: KeysPhase;
  readonly truth: KeysTruthState;
  /** Try again was asked for the failure shown: it isn't asked again until the core tells something new. */
  readonly retried: boolean;
}

function cantReach(): string {
  const name = unnamedSylo();
  return t`Can't reach ${name} right now. Trying again.`;
}

/** The core's sentence for an enrolment that failed: the chat's own for the same failure (core/auth/session-tokens.ts maps them). */
export function failureLine(failure: EnrollFailure): string {
  switch (failure.problem) {
    case "no_device":
      return setupLine(deviceProblemOf(failure.code));
    case "identity_mismatch":
      return setupLine("sign_in_again");
    case "account_exists":
      return setupLine("no_account");
    case "network":
    case "refused":
    case "account_taken":
      // the chat's connection tries again by itself, as it says
      return statusLine({ kind: "retrying", attempt: 2, delayMs: 0, wasOpened: false }, false, false) ?? cantReach();
  }
}

/** Whether the core tries a failure again: a failure that waits on the network or the backend; the others wait on the person. */
export function retries(failure: EnrollFailure): boolean {
  return failure.problem === "network" || failure.problem === "refused" || failure.problem === "account_taken";
}

/** What the step knows besides the report: what this device kept, whether it's on the account, whether the core's retry can be asked. */
export interface KeysContext {
  readonly kept?: KeysKept | null;
  readonly onAccount?: boolean;
  readonly canRetry?: boolean;
}

/** The report, as the step reads it. */
export function truthOf(making: DeviceMaking, custody: Custody | undefined, context: KeysContext = {}): KeysTruthState {
  const canRetry = context.canRetry ?? true;
  switch (making.kind) {
    case "making":
      return { kind: "making" };
    case "made":
      return {
        kind: "made",
        how: making.how,
        custody: making.custody ?? custody,
        fresh: true,
        at: making.at,
        tookMs: making.tookMs,
        ...(making.keysMs === undefined ? {} : { keysMs: making.keysMs }),
      };
    case "failed":
      return { kind: "failed", line: failureLine(making.failure), canRetry: retries(making.failure) && canRetry };
    case "none": {
      // nothing told in this run: a device made before it (as this device kept, or as the session found it on the account) is its receipt;
      // its custody alone says nothing of that, as the app reads it from any device it opens
      const kept = context.kept ?? null;
      const madeAt = kept?.at ?? null;
      if (madeAt !== null || context.onAccount === true) {
        return { kind: "made", how: kept?.how ?? "start", custody, fresh: false, ...(madeAt === null ? {} : { at: madeAt }) };
      }
      return { kind: "failed", line: null, canRetry };
    }
  }
}

export class KeysFlow {
  #view: KeysView;
  readonly #source: KeysSource;
  readonly #onLeft: () => void;
  readonly #listeners = new Set<() => void>();
  #unwatch: (() => void) | undefined;
  #left = false;

  constructor(source: KeysSource, onLeft: () => void, seed: Partial<KeysView> = {}) {
    this.#source = source;
    this.#onLeft = onLeft;
    const truth = seed.truth ?? this.#read();
    this.#view = { phase: seed.phase ?? openingPhase(truth), truth, retried: seed.retried ?? false };
  }

  get view(): KeysView {
    return this.#view;
  }

  getView = (): KeysView => this.#view;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  #set(patch: Partial<KeysView>) {
    this.#view = { ...this.#view, ...patch };
    for (const listener of this.#listeners) listener();
  }

  #read(): KeysTruthState {
    const source = this.#source;
    return truthOf(source.making(), source.custody(), {
      kept: source.kept?.() ?? null,
      onAccount: source.onAccount?.() ?? false,
      canRetry: source.retry !== undefined && (source.canRetry?.() ?? true),
    });
  }

  /** Starts hearing the report (and reads it again: the session may have moved since the screen opened). Idempotent. */
  start() {
    if (this.#left) return;
    this.#unwatch ??= this.#source.watch(() => this.#heard());
    this.#heard();
  }

  /** The report changed, or was read again. */
  #heard() {
    if (this.#left) return;
    const truth = this.#read();
    const v = this.#view;
    // what the core tells anew may be asked to try again once more
    const retried = v.retried && sameTruth(v.truth, truth);
    // the receipt stays a receipt: once done, nothing the report says later takes it back; a kept receipt's custody, read late, fills in
    if (v.phase === "done") {
      if (v.truth.kind === "made" && v.truth.custody === undefined && truth.kind === "made" && truth.custody !== undefined) {
        this.#set({ truth: { ...v.truth, custody: truth.custody } });
      }
      return;
    }
    // a failure is shown where the forge is: the explainer's claims ("made here") aren't true of it
    if (truth.kind === "failed") {
      this.#set({ truth, phase: "forge", retried });
      return;
    }
    // a device made before this launch, found after the screen opened on nothing known: its receipt, nothing replayed
    if (truth.kind === "made" && !truth.fresh && v.truth.kind === "failed" && v.truth.line === null) {
      this.#set({ truth, phase: "done", retried: false });
      return;
    }
    this.#set({ truth, retried });
  }

  /** Continue on the explainer: the forge, which plays what the report says. */
  go() {
    if (this.#left || this.#view.phase !== "explain") return;
    this.#set({ phase: "forge" });
  }

  /** The keys fused on screen: the receipt. Only once the report says the device is made. */
  fused() {
    if (this.#left || this.#view.phase !== "forge" || this.#view.truth.kind !== "made") return;
    this.#set({ phase: "done" });
  }

  /** Try again, on a failure the core retries: asks the core's own retry, once for each failure it tells. Whether it was asked. */
  retry(): boolean {
    const { truth: t, retried } = this.#view;
    if (this.#left || t.kind !== "failed" || !t.canRetry || retried) return false;
    const asked = this.#source.retry?.() ?? false;
    if (asked) this.#set({ retried: true });
    return asked;
  }

  /** Continue from the receipt, or from a failure: the walk goes on, once. */
  goOn() {
    const { phase, truth } = this.#view;
    if (this.#left) return;
    if (phase !== "done" && truth.kind !== "failed") return;
    this.#left = true;
    this.#stop();
    this.#onLeft();
  }

  /** The screen went. */
  leave() {
    this.#stop();
  }

  #stop() {
    this.#unwatch?.();
    this.#unwatch = undefined;
  }
}

/** Whether the core said nothing new: the same state, and for a failure the same sentence and retry. */
function sameTruth(a: KeysTruthState, b: KeysTruthState): boolean {
  if (a.kind !== b.kind) return false;
  return a.kind !== "failed" || b.kind !== "failed" || (a.line === b.line && a.canRetry === b.canRetry);
}

/** Where the step opens: a failure (or nothing known) at the forge, a device kept from before at its receipt, anything else at the explainer. */
function openingPhase(truth: KeysTruthState): KeysPhase {
  if (truth.kind === "failed") return "forge";
  if (truth.kind === "made" && !truth.fresh) return "done";
  return "explain";
}
