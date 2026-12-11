// The pace of one turn's answer, as pure state. A callee waits about a second for an answer before the silence feels wrong, and much less
// patience is left after a few of those. So: when the model's first words haven't come within `FILLER_MS`, a fixed filler is said first ("Mm-hm,
// one moment."), and the model's words follow in the same answer. When the model fails, or says nothing within `SILENCE_MS`, it is tried once
// more while "Sorry, one moment." is said; when that try fails too, the apology is said and the line hangs up, rather than leaving the callee
// in silence.
//
// Once words have started, a failure or a stall ends the turn with what was said: words heard can't be taken back, and a second try would
// start the sentence over. The callee's next words make the next turn.
//
// The host drives it: `start` when the turn begins, `step` with each event (a token, an error, a tick at `nextDeadline`), and it does what the
// actions say. Nothing here reads a clock.

import { FAILURE_LINE, FILLER_LINE, RETRY_LINE } from "./lines.ts";

/** No first word within this long: say the filler. */
export const FILLER_MS = 1200;
/** No first word within this long, or no further word for this long once speaking: the try has failed. */
export const SILENCE_MS = 4000;
/** Tries of the model a turn gets: the first and one retry. */
export const TRIES = 2;

export type PacePhase = "waiting" | "speaking" | "done" | "failed";

export interface PaceState {
  readonly phase: PacePhase;
  /** Which try is running, from 1. */
  readonly attempt: number;
  /** When the running try began, ms. */
  readonly attemptAt: number;
  /** When the last word came, ms (the try's start until one does). */
  readonly lastWordAt: number;
  /** Whether a filler was said this turn: one turn says at most one of each. */
  readonly fillerSaid: boolean;
}

export type PaceEvent =
  | { readonly type: "token"; readonly at: number }
  | { readonly type: "error"; readonly at: number }
  | { readonly type: "tick"; readonly at: number }
  /** The model finished its answer. */
  | { readonly type: "end"; readonly at: number };

export type PaceAction =
  /** Say these fixed words now, before anything else still to come. */
  | { readonly type: "say"; readonly text: string }
  /** Drop the running model call and make the next try. */
  | { readonly type: "retry" }
  /** End the turn: with the apology said, the line hangs up. */
  | { readonly type: "hangup" }
  /** End the turn with what was said. */
  | { readonly type: "finish" };

export interface PaceStep {
  readonly state: PaceState;
  readonly actions: readonly PaceAction[];
}

/** A turn's pace when its first try begins at `at`. */
export function startPace(at: number): PaceState {
  return { phase: "waiting", attempt: 1, attemptAt: at, lastWordAt: at, fillerSaid: false };
}

/** When the host should next `tick`, or undefined when the turn is over. */
export function nextDeadline(state: PaceState): number | undefined {
  switch (state.phase) {
    case "waiting":
      return state.fillerSaid || state.attempt > 1 ? state.attemptAt + SILENCE_MS : state.attemptAt + FILLER_MS;
    case "speaking":
      return state.lastWordAt + SILENCE_MS;
    default:
      return undefined;
  }
}

// The running try failed while no word had been said: try again with the retry line, or give up with the apology.
function failWaiting(state: PaceState, at: number): PaceStep {
  if (state.attempt < TRIES) {
    return {
      state: { ...state, attempt: state.attempt + 1, attemptAt: at, lastWordAt: at },
      actions: [{ type: "say", text: RETRY_LINE }, { type: "retry" }],
    };
  }
  return { state: { ...state, phase: "failed" }, actions: [{ type: "say", text: FAILURE_LINE }, { type: "hangup" }] };
}

/** The pace after `event`, and what the host must do now. */
export function stepPace(state: PaceState, event: PaceEvent): PaceStep {
  if (state.phase === "done" || state.phase === "failed") {
    return { state, actions: [] };
  }
  switch (event.type) {
    case "token":
      return { state: { ...state, phase: "speaking", lastWordAt: event.at }, actions: [] };
    case "end":
      // Words or none (the model only called a tool), the answer is whole.
      return { state: { ...state, phase: "done" }, actions: [{ type: "finish" }] };
    case "error":
      return state.phase === "speaking" ? { state: { ...state, phase: "done" }, actions: [{ type: "finish" }] } : failWaiting(state, event.at);
    case "tick": {
      const deadline = nextDeadline(state);
      if (deadline === undefined || event.at < deadline) {
        return { state, actions: [] };
      }
      if (state.phase === "speaking") {
        return { state: { ...state, phase: "done" }, actions: [{ type: "finish" }] };
      }
      if (state.attempt === 1 && !state.fillerSaid) {
        return { state: { ...state, fillerSaid: true }, actions: [{ type: "say", text: FILLER_LINE }] };
      }
      return failWaiting(state, event.at);
    }
  }
}
