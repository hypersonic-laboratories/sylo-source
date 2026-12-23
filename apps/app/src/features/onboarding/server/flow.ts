// "Use your own server": the person types the address their server gave them, the crypto core checks the server's proof, and the person compares
// the fingerprint with the one the server printed before the install pins it. The same flow changes the address of the server an install is
// pinned to (the same key, at a new origin), and stops when another key answers there. TypeScript decides nothing about the server: the address
// is read by the core's normalisation, and every outcome is the core's verdict or that nothing answered.
import type { Environment } from "@/core/config/endpoints";
import type { RotationStake } from "@/core/device/this-device";
import { type ProvenPin, type ProvenServer, pinOf, type ServerCore } from "@/core/server/core";
import type { ServerOpening } from "@/core/server/entry";
import type { LeftServer, Pin } from "@/core/server/pin";
import { askProof, type ProofOutcome } from "@/core/server/proof";
import { problemOf, type ServerProblem } from "@/core/server/speaks";

/**
 * Why a leave stopped with nothing more erased and the pin kept: a device here keeps a key rotation it hasn't seen through (its new root key may
 * be the account's only copy, so it isn't forgotten), or something else failed.
 */
export type LeaveStop = "rotation" | "failed";

/** The leave's error as the device code reports it: its code, nothing parsed from its words. */
export function leaveStopOf(error: unknown): LeaveStop {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "rotation_kept" ? "rotation" : "failed";
}

/** A line under the address field: a problem the check met, or the core refused the address as typed. */
export type AddressLine = { readonly kind: "problem"; readonly problem: ServerProblem } | { readonly kind: "invalid" };

export type ServerView =
  /** The address field. `checking` while the proof is asked; `before`: this address showed another server before (its old fingerprint). */
  | { readonly step: "address"; readonly text: string; readonly checking: boolean; readonly line?: AddressLine; readonly before?: LeftServer }
  /** "Is this your server?": the address and the fingerprint the core computed, to compare with the server's own output. */
  | { readonly step: "check"; readonly server: ProvenServer; readonly before?: LeftServer; readonly busy: boolean }
  /**
   * Another key answers at the pinned server's address: the pinned fingerprint (and the other one, when the core gave it), and nothing was sent.
   * `stopped`: Leave this server was asked and stopped, with why; `anyway`: leaving anyway is offered for that stop (session/owner.ts), and
   * `stake`, what a kept key rotation puts at stake. `tried`: Try again met a busy server or reached nothing, which says nothing of its key, so the
   * stop stays.
   */
  | {
      readonly step: "changed";
      readonly origin: string;
      readonly pinned: string;
      readonly shown?: string;
      readonly busy: boolean;
      readonly stopped?: LeaveStop;
      readonly anyway?: true;
      readonly stake?: RotationStake;
      readonly tried?: "busy" | "unreachable";
    }
  /**
   * Leave this server, asked from the sign-in screen's label in the desktop window, whose web build has no system alert: what leaving does, then
   * Leave or Cancel. `stopped`, `anyway` and `stake` as on the stop screen, once a leave asked here stopped.
   */
  | {
      readonly step: "leave";
      readonly origin: string;
      readonly busy: boolean;
      readonly stopped?: LeaveStop;
      readonly anyway?: true;
      readonly stake?: RotationStake;
    }
  /**
   * Leave anyway, asked after a leave stopped (`why`): what it does, said before it is done, and the person's confirmation or Cancel.
   * `failed`: it was confirmed and couldn't finish.
   */
  | {
      readonly step: "leave-anyway";
      readonly origin: string;
      readonly why: LeaveStop;
      readonly stake: RotationStake;
      readonly busy: boolean;
      readonly failed?: true;
    };

/** The stop screen's view. */
type StopView = Extract<ServerView, { readonly step: "changed" }>;

/** The leave step's view. */
type LeaveView = Extract<ServerView, { readonly step: "leave" }>;

/** What a leave that stopped says: why, and the owner's word on leaving anyway and what a kept rotation puts at stake. */
type Stopped = { readonly stopped: LeaveStop; readonly anyway?: true; readonly stake?: RotationStake };

/** The stop screen as it stands, without the line the last Try again left. */
function untried(view: StopView): StopView {
  const { tried: _before, ...stop } = view;
  return stop;
}

export interface ServerFlowDeps {
  readonly environment: Environment;
  /** The core's part, on an instance that names the pinned server for a change and none for a first setup; undefined where it can't check one. */
  readonly core: () => Promise<ServerCore | undefined>;
  /** The server the install is pinned to, for an address change and the stop screen; none when choosing. */
  readonly pin?: Pin;
  /** The server left last, kept with its fingerprint, so a setup at its address that meets another key says so first. */
  readonly left?: LeftServer;
  readonly ask?: typeof askProof;
  /** Pins the server: only a pin made from the core's verdict (`pinOf`) is taken. */
  readonly choose: (proven: ProvenPin) => Promise<void>;
  readonly change: (proven: ProvenPin) => Promise<void>;
  readonly leave: () => Promise<void>;
  /** The owner's word on the last stopped leave: whether leaving anyway is offered for it, and what a kept rotation puts at stake. */
  readonly stopped?: () => { readonly anyway: boolean; readonly stake: RotationStake } | undefined;
  /** Leaves anyway (session/owner.ts `leaveServerAnyway`): called only from the confirmation, after a leave stopped. */
  readonly leaveAnyway: () => Promise<void>;
  /** Cancel on a confirmation the screen was opened on: back where the person came from. */
  readonly close: () => void;
}

/** What the screen knows, as it opens, of the install's last proof and of a leave that stopped on this run. */
export interface OpeningFacts {
  /** The other key's fingerprint, only as the core reported it with a refusal (`server_changed`), which the gate hands on whole. */
  readonly shown?: string | undefined;
  /** The owner's last stopped leave on this run (session/owner.ts `leaveStopped`): its code and what a kept rotation puts at stake. */
  readonly stopped?: { readonly code: string; readonly stake: RotationStake } | undefined;
}

/**
 * The view the server screen opens on, from how it was opened (core/server/entry.ts) on an install pinned to `pin`: the stop screen, Leave anyway's
 * confirmation, or the desktop window's leave step. The address field otherwise, and always with no pin.
 */
export function openingView(opening: ServerOpening, pin: Pin | undefined, facts: OpeningFacts = {}): ServerView | undefined {
  if (pin === undefined) {
    return undefined;
  }
  switch (opening) {
    case "stop":
      return { step: "changed", origin: pin.origin, pinned: pin.fingerprint, busy: false, ...(facts.shown === undefined ? {} : { shown: facts.shown }) };
    case "leave-anyway":
      return {
        step: "leave-anyway",
        origin: pin.origin,
        why: leaveStopOf({ code: facts.stopped?.code }),
        stake: facts.stopped?.stake ?? "unknown",
        busy: false,
      };
    case "leave":
      return { step: "leave", origin: pin.origin, busy: false };
    default:
      return undefined;
  }
}

/**
 * The address as the person typed it, trimmed and in lower case: the core's normalisation rewrites nothing (it refuses an upper-case host) and
 * takes a bare host as https, so this is all the app does to it.
 */
export function asTyped(text: string): string {
  return text.trim().toLowerCase();
}

export class ServerFlow {
  #view: ServerView;
  /** The stopped leave a confirmation was asked from, for its Cancel. */
  #asked: ServerView | undefined;
  readonly #deps: ServerFlowDeps;
  readonly #listeners = new Set<() => void>();
  #gen = 0;

  constructor(deps: ServerFlowDeps, start?: ServerView) {
    this.#deps = deps;
    this.#view = start ?? { step: "address", text: "", checking: false };
  }

  get view(): ServerView {
    return this.#view;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  #set(view: ServerView): void {
    this.#view = view;
    for (const listener of this.#listeners) {
      listener();
    }
  }

  type(text: string): void {
    if (this.#view.step !== "address" || this.#view.checking) return;
    this.#set({ step: "address", text, checking: false });
  }

  /** Continue: the address checked against the pinned key on an address change, against its own key at a first setup. */
  async submit(): Promise<void> {
    const view = this.#view;
    if (view.step !== "address" || view.checking || view.text.trim() === "") return;
    await this.#check(view.text);
  }

  /** The address asked; `stop`, the stop screen Try again was pressed on, which a busy answer or none leaves as it was. */
  async #check(text: string, stop?: StopView): Promise<void> {
    const gen = ++this.#gen;
    this.#set({ step: "address", text, checking: true });
    const core = await this.#deps.core().catch(() => undefined);
    if (gen !== this.#gen) return;
    if (core === undefined) {
      this.#set({ step: "address", text, checking: false, line: { kind: "problem", problem: "no_core" } });
      return;
    }
    const origin = core.normalise(asTyped(text));
    if (origin === undefined) {
      this.#set({ step: "address", text, checking: false, line: { kind: "invalid" } });
      return;
    }
    const ask = this.#deps.ask ?? askProof;
    const outcome = await ask({ core, origin });
    if (gen !== this.#gen) return;
    await this.#took(text, origin, outcome, stop);
  }

  async #took(text: string, origin: string, outcome: ProofOutcome, stop?: StopView): Promise<void> {
    if (stop !== undefined && !outcome.ok && (outcome.code === "busy" || outcome.code === "unreachable")) {
      this.#set({ ...stop, tried: outcome.code });
      return;
    }
    const pin = this.#deps.pin;
    if (!outcome.ok && outcome.code === "server_changed" && pin !== undefined) {
      const shown = outcome.fingerprint;
      this.#set({ step: "changed", origin, pinned: pin.fingerprint, busy: false, ...(shown === undefined ? {} : { shown }) });
      return;
    }
    const problem = problemOf(outcome);
    if (!outcome.ok || problem !== undefined) {
      this.#set({ step: "address", text, checking: false, line: { kind: "problem", problem: problem ?? "not_a_server" } });
      return;
    }
    if (pin !== undefined) {
      // the same key at a new address: no new fingerprint to compare, the core checked it against the pin
      await this.#deps.change(pinOf(this.#deps.environment, outcome.server));
      return;
    }
    const left = this.#deps.left;
    const before = left !== undefined && left.origin === outcome.server.origin && left.fingerprint !== outcome.server.fingerprint ? left : undefined;
    this.#set({ step: "check", server: outcome.server, busy: false, ...(before === undefined ? {} : { before }) });
  }

  /** "Use this server": the person compared the fingerprint; the install pins this server. */
  async use(): Promise<void> {
    const view = this.#view;
    if (view.step !== "check" || view.busy) return;
    this.#set({ ...view, busy: true });
    await this.#deps.choose(pinOf(this.#deps.environment, view.server)).catch(() => this.#set({ ...view, busy: false }));
  }

  /** Back to the address field from the check, as typed. */
  back(): void {
    const view = this.#view;
    if (view.step === "check") this.#set({ step: "address", text: view.server.origin, checking: false });
  }

  /** "Try again" on the stop screen: the address asked once more, against the pin. */
  async again(): Promise<void> {
    const view = this.#view;
    if (view.step !== "changed" || view.busy) return;
    const { tried: _before, ...stop } = view;
    await this.#check(view.origin, stop);
  }

  /** "Leave this server" on the stop screen: the install's server is cleared, its old fingerprint kept. */
  async leaveServer(): Promise<void> {
    const view = this.#view;
    if (view.step !== "changed" || view.busy) return;
    // what the last Try again met is no longer the news: the leave says its own
    const stop = untried(view);
    this.#set({ ...stop, busy: true });
    await this.#deps.leave().catch((error: unknown) => this.#set({ ...stop, busy: false, ...this.#stoppedBy(error) }));
  }

  /** The leave step's Leave: the same leave as the stop screen's. One that stops says why here, and offers Leave anyway where the owner does. */
  async confirmLeave(): Promise<void> {
    const view = this.#view;
    if (view.step !== "leave" || view.busy) return;
    // a reason from a leave before is not this one's: none shows while it runs
    const asked: LeaveView = { step: "leave", origin: view.origin, busy: false };
    this.#set({ ...asked, busy: true });
    await this.#deps.leave().catch((error: unknown) => this.#set({ ...asked, ...this.#stoppedBy(error) }));
  }

  /** The leave step's Cancel: nothing is left, and the screen goes back where the person came from. */
  cancelLeave(): void {
    const view = this.#view;
    if (view.step !== "leave" || view.busy) return;
    this.#deps.close();
  }

  /** What a leave that stopped with `error` says, by the device's code and the owner's word on it. */
  #stoppedBy(error: unknown): Stopped {
    const said = this.#deps.stopped?.();
    return {
      stopped: leaveStopOf(error),
      ...(said?.anyway === true ? { anyway: true as const } : {}),
      ...(said === undefined ? {} : { stake: said.stake }),
    };
  }

  /** "Leave anyway" under a leave that stopped: the confirmation, which says what it does. Nothing is done until it is confirmed. */
  askLeaveAnyway(): void {
    const view = this.#view;
    if ((view.step !== "changed" && view.step !== "leave") || view.busy || view.stopped === undefined || view.anyway !== true) return;
    this.#asked = view.step === "changed" ? untried(view) : view;
    this.#set({ step: "leave-anyway", origin: view.origin, why: view.stopped, stake: view.stake ?? "unknown", busy: false });
  }

  /** The confirmation's "Leave anyway": the one call that leaves anyway. */
  async leaveAnyway(): Promise<void> {
    const view = this.#view;
    if (view.step !== "leave-anyway" || view.busy) return;
    const { failed: _before, ...asked } = view;
    this.#set({ ...asked, busy: true });
    await this.#deps.leaveAnyway().catch(() => this.#set({ ...asked, busy: false, failed: true }));
  }

  /** The confirmation's Cancel: back to the stopped leave it was asked from, or out of a screen opened on the confirmation itself. */
  cancelLeaveAnyway(): void {
    const view = this.#view;
    if (view.step !== "leave-anyway" || view.busy) return;
    const asked = this.#asked;
    this.#asked = undefined;
    if (asked === undefined) {
      this.#deps.close();
      return;
    }
    this.#set(asked);
  }
}
