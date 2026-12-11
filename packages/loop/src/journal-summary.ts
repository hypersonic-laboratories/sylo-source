// A day's summary (client protocol, rule 318; design 3.7): the one thing in the journal a model writes. The model is never trusted:
//
// - It sees exactly the Sylo's name, the person's name, the day, and at most 60 of that day's notable entries as plain lines of at most 120
//   code points, nothing else: no note, no message, no transcript. The lines go as data in the user message, each block fenced and written as
//   JSON with `<`, `>` and `&` escaped, so no line can close its fence or open another; the instruction is one fixed text
//   (`SUMMARY_INSTRUCTION`) that nothing a line says can change.
// - What it answers is held to the protocol's `checkJournalSummary` (plain text, one or two sentences, at most 220 characters, "Today I" or
//   "I", no link, no markup, no name that is not in the input). An answer that fails is replaced by the template (`fallbackSummary`): the day's
//   first two notable things joined, from the entries' own params.
// - The calls are limited per person per local day by their number and by their cost as the provider reports it (`SummaryBudget`).
//
// Nothing here logs or touches a store: a line's words, a name and the model's answer are the person's content.

import { checkJournalSummary, isNotable, type JournalEntry, type JournalKind, type SummaryCheck } from "@sylo/protocol/client/journal";

import { SUMMARY_INSTRUCTION } from "./journal-summary-prompt.ts";

export { SUMMARY_INSTRUCTION };

/** The most lines one call reads (design 3.7): the day's newest notable entries, oldest first. */
export const SUMMARY_MAX_LINES = 60;
/** The most code points of one line. */
export const SUMMARY_LINE_POINTS = 120;
/** The most tokens one call may answer with: about 80 are wanted, a summary is at most 220 characters. */
export const SUMMARY_MAX_TOKENS = 120;
/** The most calls a person's days use together in one local day. */
export const SUMMARY_CALLS_A_DAY = 8;
/** What a person's calls may cost in one local day, in USD as the provider reports it: a call starts only below it. */
export const SUMMARY_COST_CEILING_USD = 0.01;
/** The fewest notable entries a day needs before a call is made for it: with fewer, the one entry says it all. */
export const SUMMARY_MIN_ENTRIES = 2;
/** Today's summary after a list: this many new notable entries since the last, and this long since it. */
export const SUMMARY_LIST_NEW = 2;
export const SUMMARY_LIST_AFTER_MS = 15 * 60_000;
/** Today's summary after a run ended: this many new notable entries since the last, and this long since it. */
export const SUMMARY_RUN_NEW = 3;
export const SUMMARY_RUN_AFTER_MS = 60 * 60_000;
/** The most finished days one pass summarizes (a page of older days without summaries gets up to three). */
export const SUMMARY_FINISHED_PER_PASS = 3;

/** What set a pass off. */
export type SummaryTrigger = "list" | "run" | "keys";

/** What one call is asked: the fixed instruction, and the user message holding the data. */
export interface SummaryRequest {
  readonly system: string;
  readonly user: string;
}

/** Whether today's summary is due (design 3.7): `since` new notable entries since the last, `elapsed` ms since the last summary or try. */
export function todayDue(trigger: SummaryTrigger, since: number, elapsed: number): boolean {
  switch (trigger) {
    case "list":
      return since >= SUMMARY_LIST_NEW && elapsed >= SUMMARY_LIST_AFTER_MS;
    case "run":
      return since >= SUMMARY_RUN_NEW && elapsed >= SUMMARY_RUN_AFTER_MS;
    case "keys":
      return false;
  }
}

/** The calls a local day has used: their number and cost. */
export interface SummaryBudget {
  readonly calls: number;
  readonly costUsd: number;
}

/** Whether another call may start (design 3.7): below the number of calls and below the cost, counted from what the provider reported. */
export function mayCall(budget: SummaryBudget): boolean {
  return budget.calls < SUMMARY_CALLS_A_DAY && budget.costUsd < SUMMARY_COST_CEILING_USD;
}

type Params = NonNullable<JournalEntry["p"]>;

/** A fact edited: the pass that let go old hidden facts words itself, and any other edit names its subject. */
function editedTitle(p: Params): string {
  if (p.reason === "unhid") {
    if (p.n !== undefined) {
      return p.n > 1 ? `Un-hid ${p.n} more facts that I judged were not sensitive` : "Un-hid 1 more fact that I judged was not sensitive";
    }
    return "Un-hid a fact that I judged was not sensitive";
  }
  return p.subject === undefined ? "Updated a note" : `Updated a note about ${p.subject}`;
}

// The title of each kind, as the app words it (design 3.2), in the first person; a param the entry lacks is a plain word.
const TITLES = {
  "memory.recalled": (p) => `Recalled what I know about ${p.subject ?? "something"}`,
  "memory.missed": (p) => `Couldn't recall anything about ${p.query ?? "something"}`,
  "memory.added": (p) => (p.subject === undefined ? "Noted something" : `Noted something about ${p.subject}`),
  "memory.edited": (p) => editedTitle(p),
  "memory.deleted": (p) => (p.subject === undefined ? "Forgot a note" : `Forgot a note about ${p.subject}`),
  "task.created": (p) => `Took on ${p.title ?? "a task"}`,
  "task.started": (p) => `Started on ${p.title ?? "a task"}`,
  "task.finished": (p) => `Finished ${p.title ?? "a task"}`,
  "task.failed": (p) => `Couldn't finish ${p.title ?? "a task"}`,
  "task.stopped": (p) => `Stopped ${p.title ?? "a task"}`,
  "task.completed": (p) => `Marked ${p.title ?? "a task"} complete`,
  "routine.fired": (p) => `Ran ${p.title ?? "a routine"}`,
  "routine.skipped": (p) => `Skipped ${p.title ?? "a routine"}`,
  "connector.connected": (p) => `Connected to your ${p.provider ?? "account"}`,
  "connector.disconnected": (p) => `Disconnected your ${p.provider ?? "account"}`,
  "connector.sent": (p) => `Sent your email to ${p.to ?? "someone"}`,
  "connector.event": (p) => `Added ${p.what ?? "an event"} to your calendar`,
  "connector.purchase": (p) => `Paid ${p.merchant ?? "a shop"}${p.amount === undefined ? "" : ` ${p.amount}`}`,
  "connector.deleted": (p) => `Deleted ${p.what ?? "something"}`,
  "connector.shared": (p) => `Shared ${p.what ?? "something"}${p.who === undefined ? "" : ` with ${p.who}`}`,
  "approval.given": (p) => `Asked before ${p.act ?? "acting"}, and you said yes`,
  "approval.declined": (p) => `Asked before ${p.act ?? "acting"}; you said no`,
  "approval.expired": (p) => `Asked before ${p.act ?? "acting"}; no answer came`,
} as const satisfies Record<JournalKind, (p: Params) => string>;

// The muted line of each kind that has one: the param it shows.
const DETAILS = {
  "memory.added": (p) => p.topic,
  "task.failed": (p) => p.reason,
  "routine.fired": (p) => p.outcome,
  "routine.skipped": (p) => p.reason,
  "connector.connected": (p) => p.what,
  "connector.sent": (p) => p.what,
  "connector.event": (p) => p.when,
  "connector.purchase": (p) => p.what,
  "approval.given": (p) => p.outcome,
} as const satisfies Partial<Record<JournalKind, (p: Params) => string | undefined>>;

/** The title of an entry, as the app words it. Content: it holds the entry's params. */
export function entryTitle(entry: Pick<JournalEntry, "kind" | "p">): string {
  return TITLES[entry.kind](entry.p ?? {});
}

/** An entry as one plain line for the model: its title, and its detail after a dash when it has one; at most `SUMMARY_LINE_POINTS` code points. */
export function entryLine(entry: Pick<JournalEntry, "kind" | "p">): string {
  const detail = (DETAILS as Partial<Record<JournalKind, (p: Params) => string | undefined>>)[entry.kind]?.(entry.p ?? {});
  const line = oneLine(detail === undefined ? entryTitle(entry) : `${entryTitle(entry)} - ${detail}`);
  return [...line].slice(0, SUMMARY_LINE_POINTS).join("");
}

function oneLine(text: string): string {
  return text.replace(/\s+/gu, " ").trim();
}

/** The notable entries a summary is made from: the newest `SUMMARY_MAX_LINES`, oldest first, as the store gave them. */
export function summarized(entries: readonly JournalEntry[]): JournalEntry[] {
  return entries.filter((entry) => isNotable(entry.kind)).slice(-SUMMARY_MAX_LINES);
}

/**
 * The request for one call: the fixed instruction, and the data fenced in the user message: the names (an empty string for one not held), the
 * day and whether it is today, and the lines. `entries` are the entries `summarized` kept.
 */
export function summaryRequest(input: {
  readonly syloName: string | undefined;
  readonly personName: string | undefined;
  readonly day: string;
  readonly today: boolean;
  readonly entries: readonly JournalEntry[];
}): SummaryRequest {
  const names = { sylo: oneLine(input.syloName ?? ""), person: oneLine(input.personName ?? "") };
  const user = [
    `<names>\n${fenced(names)}\n</names>`,
    `<day>\n${fenced({ day: input.day, today: input.today })}\n</day>`,
    `<entries>\n${fenced(input.entries.map(entryLine))}\n</entries>`,
  ].join("\n");
  return { system: SUMMARY_INSTRUCTION, user };
}

// JSON a fence can't be closed from inside: no `<` or `>` is left to write a tag with, nor `&`, nor a line or paragraph separator.
function fenced(value: unknown): string {
  return JSON.stringify(value).replace(/[<>&\u2028\u2029]/gu, (char) => `\\u${(char.codePointAt(0) ?? 0).toString(16).padStart(4, "0")}`);
}

/** The words a summary of these entries may name: the two names and the lines it was made from (rule 318). */
export function allowedNames(input: {
  readonly syloName: string | undefined;
  readonly personName: string | undefined;
  readonly entries: readonly JournalEntry[];
}): string[] {
  return [input.syloName ?? "", input.personName ?? "", ...input.entries.map(entryLine)];
}

/** What the model answered, held to the protocol's check; `ok` with the words to keep, or why not. */
export function readSummary(
  answer: string,
  input: { readonly today: boolean; readonly syloName: string | undefined; readonly personName: string | undefined; readonly entries: readonly JournalEntry[] },
): SummaryCheck {
  return checkJournalSummary(answer, { today: input.today, allowed: allowedNames(input) });
}

// What the person's Sylo did, as a clause after "I": the title with its first letter lower-case, for the template fallback.
function clause(entry: JournalEntry): string {
  const title = oneLine(entryTitle(entry));
  const [first = "", ...rest] = [...title];
  return [first.toLowerCase(), ...rest].join("");
}

/** The entries the template reads its words from: the day's first two notable ones. A summary kept only while these are still held. */
export function templateEntries(entries: readonly JournalEntry[]): JournalEntry[] {
  return entries.filter((entry) => isNotable(entry.kind)).slice(0, 2);
}

/**
 * The template for a day when no model words are kept: its first two notable things joined ("I finished Lisbon flights and sent your expenses."),
 * or, when those don't pass the check (a title with a link or a stray full stop), only how many things there were. `entries` are the day's
 * notable entries, oldest first; none gives undefined.
 */
export function fallbackSummary(
  entries: readonly JournalEntry[],
  input: { readonly today: boolean; readonly syloName: string | undefined; readonly personName: string | undefined },
): string | undefined {
  const notable = entries.filter((entry) => isNotable(entry.kind));
  if (notable.length === 0) {
    return undefined;
  }
  const start = input.today ? "Today I" : "I";
  const names = { ...input, entries: notable };
  const told = templateEntries(notable).map(clause);
  const template = `${start} ${told.join(" and ")}.`;
  const checked = checkJournalSummary(template, { today: input.today, allowed: allowedNames(names) });
  if (checked.ok) {
    return checked.summary;
  }
  const count = `${start} did ${notable.length === 1 ? "one thing" : `${notable.length} things`} for you.`;
  const counted = checkJournalSummary(count, { today: input.today, allowed: [String(notable.length)] });
  return counted.ok ? counted.summary : undefined;
}
