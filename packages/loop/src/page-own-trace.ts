// What a write of the person's own page says of itself: the notes it read, what it placed and left out and why, the unit calls, what the checks found untold, and how it ended.
// Content (note text, model answers): kept only as a sealed diagnostic trace for a traced account (client protocol, rules 649 to 653), never in a log.

/** How long a model answer is kept in a trace, in characters. */
export const TRACE_ANSWER_MAX = 4000;

/** A note the page was handed. */
export interface TracedNote {
  readonly id: number;
  readonly text: string;
}

/** One writing call of a unit of the page: its section, whether it was the second ask, and the model's answer. */
export interface TracedCall {
  readonly kind: "unit";
  readonly unit: string;
  readonly reask: boolean;
  readonly answer: string;
}

/** What the writer knows of one write, whichever way it ended. Built by `writePage`. */
export interface OwnWriteRecord {
  readonly outline: { readonly sections: readonly { readonly title: string; readonly refs: readonly number[] }[]; readonly omit: readonly number[] };
  readonly plan: {
    readonly leadNotes: readonly number[];
    readonly units: readonly { readonly title: string; readonly refs: readonly number[] }[];
    readonly left: readonly { readonly id: number; readonly why: string }[];
  };
  readonly calls: readonly TracedCall[];
  readonly untold: readonly { readonly id: number; readonly clauses: readonly string[] }[];
}

export type OwnPageCause = "early" | "night" | "rewrite" | "upkeep";
export type OwnPageOutcome = "written" | "own_untold" | "gate" | "stopped";
export type NotDueWhy = "quiet" | "settled" | "night" | "no_session" | "busy";

/** The record of one own-page write, or of a refusal to write: the trace's text. */
export interface OwnPageTrace extends Partial<OwnWriteRecord> {
  readonly v: 1;
  readonly kind: "run";
  readonly work: "page-you";
  readonly writer: 2;
  readonly leadRules: number;
  readonly cause: OwnPageCause;
  readonly named: boolean;
  readonly notes: readonly TracedNote[];
  readonly starters: readonly number[];
  /** The note that says whose Sylo the person uses: in `notes`, and no fact of the page. */
  readonly role?: number;
  untold?: readonly { readonly id: number; readonly clauses: readonly string[] }[];
  removed: { readonly by: string; readonly text: string }[];
  gate: { readonly line: number; readonly why: string }[];
  outcome: OwnPageOutcome;
  version: number;
}

/** A pass that elected the own page and did not write it, or an early pass that was refused. No content. */
export interface NotDueTrace {
  readonly v: 1;
  readonly kind: "run";
  readonly work: "page-you";
  readonly writer: 2;
  readonly leadRules: number;
  readonly outcome: "not_due";
  readonly why: NotDueWhy;
}

/** The trace of a page whose input quoted a sensitive fact: what happened and nothing it said. */
export interface SkeletonTrace {
  readonly v: 1;
  readonly kind: "run";
  readonly work: "page-you";
  readonly skeleton: true;
  readonly outcome: string;
  readonly cause?: OwnPageCause;
  readonly version?: number;
}

export type PageTraceRecord = OwnPageTrace | NotDueTrace;

export const cutAnswer = (answer: string): string => (answer.length > TRACE_ANSWER_MAX ? `${answer.slice(0, TRACE_ANSWER_MAX)}...` : answer);

/** The record with no note, answer or text in it. */
export function skeletonOf(record: PageTraceRecord): SkeletonTrace {
  return {
    v: 1,
    kind: "run",
    work: "page-you",
    skeleton: true,
    outcome: record.outcome,
    ...("cause" in record ? { cause: record.cause, version: record.version } : {}),
  };
}
