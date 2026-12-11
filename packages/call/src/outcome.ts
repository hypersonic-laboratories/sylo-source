// How a call went, as one outcome, and the facts its card shows after it. The outcome is decided by what happened, not by what the model says
// happened, wherever the two can differ: a call that never connected is `busy`, `no_answer` or `failed` whatever came before; one that reached a
// machine is `voicemail`; one the person ended is `you`; one cut by their Sparks is `sparks`. Only a conversation that ran its course takes the
// model's own outcome from `end_call` (`done`, `booked` or `failed`).

import type { Ask } from "./asks.ts";
import { FACT_MAX, FACTS_MAX, type ModelOutcome, SUMMARY_MAX } from "./completions.ts";
import { oneLine } from "./text.ts";

/** Every way a placed call can end. (A call refused before the dial, or never approved, is the card's `refused` or `expired`, not a call.) */
export type CallOutcome = ModelOutcome | "voicemail" | "no_answer" | "busy" | "sparks" | "you";

/** What ended the call on our side, if we ended it. */
export type EndedBy =
  /** The model called `end_call`. */
  | "model"
  /** The person pressed End. */
  | "person"
  /** The Sparks wrap-up's hang-up. */
  | "sparks"
  /** The time cap's hang-up. */
  | "cap"
  /** A technical failure: the model failed twice, or the line did. */
  | "failure"
  /** The hold ran past the person's limit (the `hold` setting). */
  | "hold";

export interface EndFacts {
  readonly answered: boolean;
  /** Whether the answering-machine check said a machine answered, or the line detected a voicemail. */
  readonly machine: boolean;
  /** The line's hang-up cause (`user_busy`, `no_answer`, `normal_clearing`...), when it gave one. */
  readonly hangupCause?: string;
  /** What ended the call on our side; undefined when the callee hung up or the line dropped. */
  readonly endedBy?: EndedBy;
  /** The outcome the model gave with `end_call`, if it did. */
  readonly modelOutcome?: ModelOutcome;
  /** Whether the callee said anything at all. */
  readonly calleeSpoke: boolean;
}

const BUSY: ReadonlySet<string> = new Set(["user_busy", "busy"]);
const NO_ANSWER: ReadonlySet<string> = new Set(["no_answer", "timeout", "originator_cancel", "normal_clearing", "time_limit"]);

/** The outcome of a call that ended (see the file's comment for the order). */
export function classifyOutcome(facts: EndFacts): CallOutcome {
  if (!facts.answered) {
    return unansweredOutcome(facts);
  }
  if (facts.machine) {
    return "voicemail";
  }
  // No end of ours means the callee hung up (or the line dropped).
  switch (facts.endedBy ?? "callee") {
    case "callee":
      // A conversation that went somewhere keeps the model's outcome; one that never started failed.
      return facts.modelOutcome ?? (facts.calleeSpoke ? "done" : "failed");
    case "person":
      return "you";
    case "sparks":
      return "sparks";
    case "failure":
      return "failed";
    case "hold":
      return facts.modelOutcome ?? "failed";
    case "model":
    case "cap":
      return facts.modelOutcome ?? "done";
  }
}

/** The outcome of a call the business never answered: ended by the person, busy, no answer, or failed. */
function unansweredOutcome(facts: EndFacts): CallOutcome {
  if (facts.endedBy === "person") {
    return "you";
  }
  const cause = (facts.hangupCause ?? "").toLowerCase();
  if (BUSY.has(cause)) {
    return "busy";
  }
  return NO_ANSWER.has(cause) ? "no_answer" : "failed";
}

/** What the card shows of an ask after the call. */
export interface AskFact {
  readonly question: string;
  /** The answer, when it came in time. */
  readonly answer?: string;
  /** True when no answer came in time (a late one went to the chat). */
  readonly unanswered: boolean;
}

export interface CardFacts {
  readonly outcome: CallOutcome;
  readonly summary?: string;
  /** Up to `FACTS_MAX` facts, each one line. */
  readonly facts: readonly string[];
  readonly asks: readonly AskFact[];
  /** Length from the answer, whole seconds; 0 for a call never answered. */
  readonly seconds: number;
}

export interface CardInput {
  readonly outcome: CallOutcome;
  readonly summary?: string;
  readonly facts: readonly string[];
  readonly asks: readonly Ask[];
  readonly answeredAt?: number;
  readonly endedAt: number;
}

/** The card's facts after the call: the summary and facts cut to their limits and one line each, every ask with its answer or none, the length. */
export function cardFacts(input: CardInput): CardFacts {
  const summary = input.summary === undefined ? "" : oneLine(input.summary, SUMMARY_MAX);
  const facts = input.facts
    .map((fact) => oneLine(fact, FACT_MAX))
    .filter((fact) => fact !== "")
    .slice(0, FACTS_MAX);
  const asks = input.asks.map((ask): AskFact => {
    const inTime = ask.status === "answered" && ask.answer !== undefined;
    return inTime ? { question: ask.question, answer: ask.answer, unanswered: false } : { question: ask.question, unanswered: true };
  });
  const seconds = input.answeredAt === undefined ? 0 : Math.max(0, Math.round((input.endedAt - input.answeredAt) / 1000));
  return { outcome: input.outcome, ...(summary === "" ? {} : { summary }), facts, asks, seconds };
}

/** A length as the card says it: `m:ss`. */
export function lengthText(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}
