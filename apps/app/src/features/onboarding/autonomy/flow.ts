/**
 * The Autonomy step, onboarding's last: what the screen holds and does, apart from how it looks (screens/(onboarding)/autonomy.tsx draws it,
 * your Sylo on the dial). It reads the level from the source every screen reads (features/autonomy/source.ts) and sets it through it.
 *
 *   reading ─ a level held already (chosen on another device, or here before a quit) ─► onward, nothing shown
 *      │    ─ an older Sylo, which has no level ─► onward
 *      └─► choosing (Proactive, or the level your Sylo holds, picked) ─Continue─► setting ─ done ─► onward (Chat)
 *                                                                                     └─ refused, not connected, no answer ─► failed
 *          failed: the reason in one line; Try again sends it again, Not now goes on with the level your Sylo holds
 *          setting, and not landing (slow, not connected, your Sylo asleep): said in one line, with Not now; it still goes
 *
 * Nothing here moves on before your Sylo said the level is set, but Not now always does: the step is never a dead end. A level held
 * already only moves on while the person hasn't touched the dial; once they have, what they pick is what goes.
 */
import type { AutonomySource, AutonomyState } from "@/features/autonomy/source";
import type { Autonomy } from "@/state/onboarding";
import { heldLine, statusLine, whyLine } from "../../autonomy/words";

export type AutonomyStepPhase = "reading" | "choosing" | "setting" | "failed";

export interface AutonomyStepView {
  readonly phase: AutonomyStepPhase;
  /** The stop the dial sits on. */
  readonly picked: Autonomy;
  /** Why it didn't go (with `failed`), or why it hasn't landed yet (with `setting`: slow, not connected, asleep), in one line. */
  readonly line?: string;
}

export class AutonomyStep {
  readonly #source: AutonomySource;
  readonly #onward: () => void;
  readonly #name: string;
  readonly #listeners = new Set<() => void>();
  #unwatch: (() => void) | undefined;
  #view: AutonomyStepView = { phase: "reading", picked: "proactive" };
  #touched = false;
  /** Continue was pressed and the level is to go once it can: the `said` seq it went from. */
  #going: { readonly from: number; sent: boolean } | undefined;
  #left = false;

  constructor(source: AutonomySource, onward: () => void, name: string) {
    this.#source = source;
    this.#onward = onward;
    this.#name = name;
  }

  get view(): AutonomyStepView {
    return this.#view;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  start(): void {
    this.#unwatch ??= this.#source.subscribe(() => this.#read());
    this.#read();
  }

  stop(): void {
    this.#unwatch?.();
    this.#unwatch = undefined;
  }

  /** The dial moved to `level`: nothing is sent until Continue. */
  pick(level: Autonomy): void {
    if (this.#view.phase === "setting" || this.#left) return;
    this.#touched = true;
    this.#set({ phase: this.#view.phase === "reading" ? "reading" : "choosing", picked: level });
  }

  /** Continue (or Try again): sets the level picked, and goes on once your Sylo says it is set. */
  go(): void {
    if (this.#left || this.#view.phase === "setting") return;
    this.#touched = true;
    this.#source.does.settle();
    this.#going = { from: this.#source.getState().said?.seq ?? 0, sent: false };
    this.#set({ phase: "setting", picked: this.#view.picked });
    this.#read();
  }

  /** Not now: on, with the level your Sylo holds. */
  notNow(): void {
    this.#leave();
  }

  #read(): void {
    if (this.#left) return;
    const state = this.#source.getState();
    const going = this.#going;
    if (going === undefined) {
      this.#idle(state);
      return;
    }
    const said = state.said;
    if (said !== undefined && said.seq > going.from && said.kind === "done" && said.level === this.#view.picked) {
      this.#leave();
      return;
    }
    if (state.status === "older") {
      this.#leave();
      return;
    }
    if (!going.sent) {
      if (state.status === "loading") return;
      if ((state.status === "ready" || state.status === "unavailable") && state.shown !== undefined) {
        going.sent = true;
        this.#source.does.choose(state.shown, this.#view.picked);
        // an answer at once (not connected, or already so) is read now
        this.#read();
        return;
      }
      this.#fail(statusLine(state.status, this.#name) ?? whyLine("unknown", this.#name));
      return;
    }
    if (state.doing !== undefined) {
      // on its way and not landing yet (slow, not connected, a Sylo asleep): said, with Not now beside it; it still goes, and still moves
      // the step on if it lands while the person is here
      const line = state.doing.held === undefined ? undefined : heldLine(state.doing.held, this.#name);
      if (line !== this.#view.line) this.#set({ phase: "setting", picked: this.#view.picked, ...(line === undefined ? {} : { line }) });
      return;
    }
    if (state.failed !== undefined) {
      this.#fail(whyLine(state.failed.why, this.#name));
    }
  }

  /** Before Continue: a level held already moves on (while untouched); otherwise the dial sits on what your Sylo holds. */
  #idle(state: AutonomyState): void {
    if (state.status === "older" && !this.#touched) {
      this.#leave();
      return;
    }
    if (state.status === "ready" && state.shown?.at !== undefined && !this.#touched) {
      this.#leave();
      return;
    }
    if (this.#view.phase !== "reading") return;
    if (state.status === "loading") return;
    const held = state.status === "ready" ? state.shown?.level : undefined;
    this.#set({ phase: "choosing", picked: this.#touched ? this.#view.picked : (held ?? "proactive") });
  }

  #fail(line: string): void {
    this.#going = undefined;
    this.#set({ phase: "failed", picked: this.#view.picked, line });
  }

  #leave(): void {
    if (this.#left) return;
    this.#left = true;
    this.stop();
    this.#onward();
  }

  #set(view: AutonomyStepView): void {
    this.#view = view;
    for (const listener of [...this.#listeners]) listener();
  }
}
