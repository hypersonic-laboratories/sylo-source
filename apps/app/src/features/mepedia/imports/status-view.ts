/**
 * An import's status, drawn: the one place the app turns what the server says of an import (`ListedSource.status`, client protocol change `import_status`)
 * into what a screen shows. The server makes the status once, from the notes and pages it holds, the person's zone and the reading's own numbers, and stores
 * it on the source; the chat card's second line, the record's head, counts row and Facts tab, the Sources row, the Mepedia bar, the hold's label and
 * the "Forgotten later" note under Sylo's end message are all this module reading the same object. It counts nothing and words nothing of an import itself:
 * the title, the line and the quiet second line arrive as the server wrote them, and the few words below are the names of the columns of a counts row.
 *
 *   statusView(status)        // a StatusView: phase, title, line, detail, tone, quiet, counts (only when settled), carry on, the reading's span
 *   countsRow(view)           // [{ n, words }] the record's stat row: new facts, already there; nothing while it reads or is hushed
 *   secondLine(view)          // the line a screen draws under the title, or nothing where the counts row already says it
 *   holdFacts(view)           // the facts the hold names ("Hold to forget 23 new facts"), or undefined until the counts are settled
 *
 * With no status (a server that does not speak `import_status`, or a source nothing has read) a screen shows the neutral state: no count, no state line,
 * and the title of the source's kind. There is no counting fallback: a second copy of the counting is how two screens came to say two numbers (SPEC-4).
 */
import { plural, t } from "@lingui/core/macro";
import type { ListedSource } from "@sylo/protocol/client/frames";

import { count } from "@/i18n/format";

export type WireStatus = NonNullable<ListedSource["status"]>;
export type StatusPhase = WireStatus["phase"];
export type StatusCounts = NonNullable<WireStatus["counts"]>;

/** How a line is drawn: the cut and failed ones warn. */
export type Tone = "plain" | "warn";

export type StatusView = {
  /** The server said how the import stands. False: the neutral state, which draws no count and no state line. */
  readonly known: boolean;
  readonly phase?: StatusPhase;
  /** What the import is called right now ("Imported your ChatGPT history", "Importing from ChatGPT", "Import stopped"). */
  readonly title?: string;
  /** The one line under the title: how far it has got, or what came of it. */
  readonly line?: string;
  /** The quiet second line (the messages brought in before): never with `quiet`. */
  readonly detail?: string;
  /** The note under Sylo's end message of a forgotten import. */
  readonly later?: string;
  /** Draw the title and `line` only: no counts, no holds, no tab words (forgetting, forgotten). */
  readonly quiet: boolean;
  /** Sylo is at work on it: reading, waiting by itself, or forgetting. */
  readonly going: boolean;
  /** The import stopped for want of its allowance and messages are left: Carry on is offered. Only the server says so. */
  readonly carryOn: boolean;
  readonly tone: Tone;
  /** The counts the server told, none while it is hushed, and the facts and again only once it has settled. */
  readonly counts?: StatusCounts;
  /** The facts are counted (an import that has ended and been settled): the numbers a screen says. */
  readonly settled: boolean;
  /** The reading's own span, the first begin and the end that made it done, stopped or failed: the record's timeline is drawn from it, never from an update time. */
  readonly span?: { readonly began: number; readonly ended?: number };
};

const NEUTRAL: StatusView = { known: false, quiet: false, going: false, carryOn: false, tone: "plain", settled: false };

/**
 * What the app says before the server has: the title of a source of this kind, and the line of one that is on its way. They are the neutral state's, and
 * the only words of an import's the app has of its own besides the few of the device's own work (sending the parts, a forget on its way).
 */
export const neutralTitle = (): string => t`Import`;
export const neutralGoing = (): string => t`Reading…`;
/** What the device calls an import it has no title for yet: one it is sending the parts of, or writing the pages of. */
export const incoming = (): string => t`Importing memories`;
/** The device's own: a forget on its way, said from the hold to the answer (the server's `forgetting` status says the same once it arrives). */
export const forgetting = (): string => t`Forgetting…`;

const GOING: readonly StatusPhase[] = ["reading", "paused", "forgetting"];
const DONE: readonly StatusPhase[] = ["brought", "nothing_new", "in_forgotten", "none_kept", "already_there", "not_about_you"];

/** The structural reason a reading was cut (`extraction.cut`), when the app holds it: only to tell a stop by the person from one that was not. */
export type StopCause = "spend" | "calls" | "keys" | "person" | "failed";

export function statusView(status: WireStatus | undefined, cut?: StopCause): StatusView {
  if (status === undefined) return NEUTRAL;
  const quiet = status.quiet === true;
  const counts = quiet ? undefined : status.counts;
  return {
    known: true,
    phase: status.phase,
    title: status.title,
    ...(status.line === undefined ? {} : { line: status.line }),
    ...(status.detail === undefined || quiet ? {} : { detail: status.detail }),
    ...(status.later === undefined ? {} : { later: status.later }),
    quiet,
    going: GOING.includes(status.phase),
    carryOn: status.carryOn === true && status.phase === "stopped",
    // a read that failed, and a stop that was not the person's (the allowance, the keys, an error), warn; the person's own stop is plain
    tone: status.phase === "failed" || (status.phase === "stopped" && cut !== "person") ? "warn" : "plain",
    ...(counts === undefined ? {} : { counts }),
    settled: counts?.facts !== undefined,
    ...(status.reading === undefined ? {} : { span: status.reading }),
  };
}

/** The import has ended, whatever came of it (not reading, paused or forgetting). */
export const isOver = (view: StatusView): boolean => view.known && !view.going;

/** Done, and by what came of it: a phase that read the history to the end. */
export const isDone = (view: StatusView): boolean => view.phase !== undefined && DONE.includes(view.phase);

/** Nothing was read again, or the import is forgotten: no facts, pages or graph to list. */
export const isRepeat = (view: StatusView): boolean => view.phase === "nothing_new" || view.phase === "in_forgotten" || view.phase === "forgotten";

/** Whether the record offers the one hold that removes a repeat (nothing rests on it) instead of the two a fresh import has. */
export const isEmptyRepeat = (view: StatusView): boolean => view.phase === "nothing_new" || view.phase === "in_forgotten";

/** A paste that was read and was not about the person can be sent on as a message. */
export const isNotAboutYou = (view: StatusView): boolean => view.phase === "not_about_you";

/** "23 new facts": the facts an import made, wherever a screen says them beside a number it holds (the timeline's caption, the breakdown's head). */
export const newFacts = (n: number): string => plural(n, { one: "# new fact", other: "# new facts" });

/** The timeline's caption at its cursor: "23 new facts · end". */
export const captionOf = (facts: number, when: string): string => {
  const made = newFacts(facts);
  return t`${made} · ${when}`;
};

export type CountCell = {
  readonly key: "facts" | "again";
  readonly n: number;
  /** What the number counts, under it: "new facts", "already there". */
  readonly label: string;
  /** The number and its word, whole, for a screen reader: "23 new facts". */
  readonly words: string;
};

/**
 * The record's counts row. What the import made and what it only said again are told apart and never added. No pages: Mepedia counts its own, and an older
 * server's page members are not read here. Nothing while it reads (the server counts facts only when it settles), and nothing at all when the status is
 * hushed (forgetting, forgotten) or neutral.
 */
export function countsRow(view: StatusView): CountCell[] {
  const counts = view.settled ? view.counts : undefined;
  if (counts === undefined) return [];
  const facts = counts.facts ?? 0;
  const again = counts.again ?? 0;
  const out: CountCell[] = [];
  if (facts > 0 || again === 0) out.push({ key: "facts", n: facts, label: plural(facts, { one: "new fact", other: "new facts" }), words: newFacts(facts) });
  if (again > 0) {
    const there = count(again);
    out.push({ key: "again", n: again, label: t`already there`, words: t`${there} already there` });
  }
  return out;
}

/**
 * The line a screen draws under the title. Where the counts row beside it already says what came of the import ("23 new facts"), it says nothing more;
 * hushed and still-going statuses are their line.
 */
export function secondLine(view: StatusView): string | undefined {
  if (view.line === undefined) return undefined;
  return view.phase === "brought" && view.settled ? undefined : view.line;
}

/** The facts the hold names: what the import made, once the server has counted them. Undefined while it has not (the hold then promises no number). */
export const holdFacts = (view: StatusView): number | undefined => (view.settled ? view.counts?.facts : undefined);

/**
 * What the import made, once settled, for the timeline's caption at its end: the facts, the server's number, the same as the counts row. Undefined while it
 * has not settled.
 */
export function settledTotals(view: StatusView): { readonly facts: number } | undefined {
  const counts = view.settled ? view.counts : undefined;
  return counts === undefined ? undefined : { facts: counts.facts ?? 0 };
}

/** The facts that stay though the import goes: those it only said again. */
export const holdStays = (view: StatusView): number => (view.settled ? (view.counts?.again ?? 0) : 0);

/** "Hold to forget 23 new facts". */
export const holdLabel = (facts: number): string => plural(facts, { one: "Hold to forget # new fact", other: "Hold to forget # new facts" });

/** The cards, rows and bars under a message: the second line of the chat card and what the Sources row says. Plain words as the server wrote them. */
export function cardLine(view: StatusView): { readonly text: string; readonly tone: Tone } | undefined {
  return view.line === undefined ? undefined : { text: view.line, tone: view.tone };
}

/** Two statuses say the same: what a held reading compares to know it has not changed. */
export function sameStatus(a: WireStatus | undefined, b: WireStatus | undefined): boolean {
  return a === b || (a !== undefined && b !== undefined && JSON.stringify(a) === JSON.stringify(b));
}
