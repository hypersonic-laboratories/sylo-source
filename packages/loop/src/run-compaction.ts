// Compaction inside one long run, for a loop mode that keeps its work. `fitContext` cuts a run's older results to their
// first few hundred characters once they pass what a call can hold, so a task hundreds of steps long lost what its early steps found past that
// head. Here, once what a call reads of the run passes `RUN_COMPACT_AT_CHARS`, its older steps are written into one summary by the model, with the
// fixed template every summary has (`SUMMARY_INSTRUCTION`), and the run reads the summary in their place; the run's brief and the person's words it
// started on stay where they were, ahead of it, and the newest steps stay whole. It happens rarely and far, so the calls between read the same start.
//
// Work that read or wrote a sensitive fact is never summarised (`RunCompaction.allowed`): it keeps `fitContext`'s cut, and no summary or background
// model reads what it read. The results of `vault` and `details` never go into a summary whatever the run.
//
// Before a summary is asked for, the heads of the results it will cover are written into a notebook (`notebookOf`, no model call) that is kept in the
// run's note beside the summary, so a value the summary left out is still there to read. At its end a run hands the conversation what it ran
// (`taskWorkOf`), from the same messages, so the turn that tells its result can say what it found and not only the words the task wrote.
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import { OUTCOME_ID, RUN_KEEP_CHARS } from "./context-fit.ts";
import {
  NOTEBOOK_HEAD,
  namespaceOf,
  newestLines,
  notebookLine,
  notebookOf,
  PRIVATE_RESULT_LINE,
  privateCall,
  SUMMARY_INSTRUCTION,
  type SummaryRequest,
  summaryWithin,
} from "./work-history.ts";

/** What a run holds since its last summary, in characters, past which its older steps are summarised. About 35,000 tokens. */
export const RUN_COMPACT_AT_CHARS = 140_000;
export { RUN_KEEP_CHARS };
/** How long a run's summary call may take before the run goes on without it. */
export const RUN_SUMMARY_MS = 60_000;
/** The most a run's summary request carries. */
const RUN_SUMMARY_INPUT_CHARS = 160_000;
/** The most of one result a run's summary request carries. */
const RESULT_IN_SUMMARY_CHARS = 4_000;

/** The most characters of what a task ran that its result carries. */
export const TASK_WORK_CHARS = 12_000;
/** The most of a run's summary one result of its work carries. */
const TASK_SUMMARY_CHARS = 4_000;
/** The most of a run's notebook one result of its work carries: the newest lines. */
const TASK_NOTEBOOK_CHARS = 3_000;
/** The least of one result a task's work keeps before the calls in the middle go. */
const TASK_RESULT_MIN_CHARS = 200;

/** Heads a run's summary as the run reads it. */
export const RUN_SUMMARY_HEAD =
  "(Your own summary of the earlier steps of this work, written as it grew long. Those steps are no longer shown. Run a command again if you need an exact value it does not hold.)";

/** What a run is given to compact with. */
export interface RunCompaction {
  /** One call of the summarising model; undefined or a throw is no summary, and the run goes on with `fitContext`'s cut. */
  readonly summarise: (request: SummaryRequest, signal: AbortSignal) => Promise<string | undefined>;
  /** Whether this run may be summarised now: false once it read or wrote a sensitive fact. */
  readonly allowed: () => boolean;
  readonly now: () => number;
  /** In place of `RUN_COMPACT_AT_CHARS` and `RUN_KEEP_CHARS`, for tests. */
  readonly atChars?: number;
  readonly keepChars?: number;
  /** In a small room (a model on the person's computer), the most estimated tokens the run's note takes: half for the summary, half for the notebook's newest lines. */
  readonly noteTokens?: number;
}

function replyPartChars(part: AssistantMessage["content"][number]): number {
  if (part.type === "text") {
    return part.text.length;
  }
  return part.type === "toolCall" ? JSON.stringify(part.arguments).length : 0;
}

function charsOf(message: AgentMessage): number {
  if (message.role === "user") {
    return typeof message.content === "string"
      ? message.content.length
      : message.content.reduce((sum, part) => sum + (part.type === "text" ? part.text.length : 1_000), 0);
  }
  if (message.role === "assistant") {
    return message.content.reduce((sum, part) => sum + replyPartChars(part), 0);
  }
  if (message.role === "toolResult") {
    return message.content.reduce((sum, part) => sum + (part.type === "text" ? part.text.length : 1_000), 0);
  }
  return 0;
}

function lineOf(message: AgentMessage, calls: Map<string, Record<string, unknown>>): string | undefined {
  if (message.role === "user") {
    const text =
      typeof message.content === "string" ? message.content : message.content.map((part) => (part.type === "text" ? part.text : "[a picture]")).join("\n");
    return `note or message: ${summaryOfNote(text)}`;
  }
  if (message.role === "assistant") {
    const parts = message.content.flatMap((part) => {
      if (part.type === "text" && part.text.trim() !== "") {
        return [`you wrote: ${part.text}`];
      }
      if (part.type === "toolCall") {
        calls.set(part.id, part.arguments);
        return [`you ran: ${JSON.stringify(part.arguments)}`];
      }
      return [];
    });
    return parts.length === 0 ? undefined : parts.join("\n");
  }
  if (message.role === "toolResult") {
    const args = calls.get(message.toolCallId) ?? {};
    const text = privateCall(args) ? PRIVATE_RESULT_LINE : message.content.map((part) => (part.type === "text" ? part.text : "[a picture]")).join("\n");
    return `result${message.isError ? " (failed)" : ""}: ${text.length > RESULT_IN_SUMMARY_CHARS ? `${text.slice(0, RESULT_IN_SUMMARY_CHARS)} ...` : text}`;
  }
  return undefined;
}

/** A run's note as the next summary reads it: the summary alone, without the notebook beside it (that notebook's lines were read by the summary they sit beside). */
function summaryOfNote(text: string): string {
  const at = text.startsWith(RUN_SUMMARY_HEAD) ? text.indexOf(`\n\n${NOTEBOOK_HEAD}\n`) : -1;
  return at < 0 ? text : text.slice(0, at);
}

/** The notebook lines a run's note carries after its summary. */
function notebookLinesOfNote(text: string): string[] {
  const marker = `\n\n${NOTEBOOK_HEAD}\n`;
  const at = text.indexOf(marker);
  return at < 0 ? [] : text.slice(at + marker.length).split("\n");
}

function wordsOf(message: AgentMessage): string {
  if (message.role !== "user") {
    return "";
  }
  return typeof message.content === "string" ? message.content : message.content.map((part) => (part.type === "text" ? part.text : "")).join("\n");
}

/** One result of a run's work: the command, what it returned (the Vault's and Personal Info's already blank), and whether it failed. */
interface RunResult {
  readonly args: Record<string, unknown>;
  readonly text: string;
  readonly failed: boolean;
  readonly blank: boolean;
}

/** The run's summary note, if one is among `messages` (the newest). */
function noteOf(messages: readonly AgentMessage[]): string | undefined {
  return messages.map(wordsOf).findLast((words) => words.startsWith(RUN_SUMMARY_HEAD));
}

/**
 * The results of the commands `messages` hold, oldest first, with the rules of a record: `vault` and `details` give the blank line, the work ledger's and
 * the calls made in the model's place (`OUTCOME_ID`) are left out.
 */
function resultsOf(messages: readonly AgentMessage[]): readonly RunResult[] {
  const calls = new Map<string, Record<string, unknown>>();
  for (const part of messages.flatMap((message) => (message.role === "assistant" ? message.content : []))) {
    if (part.type === "toolCall") {
      calls.set(part.id, part.arguments);
    }
  }
  return messages.flatMap((message): RunResult[] => {
    const args = message.role === "toolResult" ? calls.get(message.toolCallId) : undefined;
    if (message.role !== "toolResult" || args === undefined || message.toolCallId.startsWith(OUTCOME_ID) || namespaceOf(args) === "ledger") {
      return [];
    }
    const blank = privateCall(args);
    const text = blank ? PRIVATE_RESULT_LINE : message.content.map((part) => (part.type === "text" ? part.text : "[a picture]")).join("\n");
    return [{ args, text, failed: message.isError, blank }];
  });
}

/** The lines a run's summary note leads a task's work with: its summary, then the newest lines of the notebook beside it. */
function leadOf(note: string | undefined): string[] {
  if (note === undefined) {
    return [];
  }
  const marker = `\n\n${NOTEBOOK_HEAD}\n`;
  const at = note.indexOf(marker);
  const summary = (at < 0 ? note : note.slice(0, at)).slice(RUN_SUMMARY_HEAD.length).trim();
  const lead =
    summary === "" ? [] : [`summary of its earlier steps: ${summary.length > TASK_SUMMARY_CHARS ? `${summary.slice(0, TASK_SUMMARY_CHARS)} ...` : summary}`];
  let size = 0;
  const newest: string[] = [];
  for (const line of at < 0
    ? []
    : note
        .slice(at + marker.length)
        .split("\n")
        .reverse()) {
    size += line.length + 1;
    if (size > TASK_NOTEBOOK_CHARS) {
      break;
    }
    newest.unshift(line);
  }
  return [...lead, ...newest];
}

/** `lines` within `room` characters: the calls in the middle go, outward from the centre, and one line says how many; the first and the last stay. */
function withoutMiddle(lines: readonly string[], room: number): string[] {
  const total = lines.reduce((sum, line) => sum + line.length + 1, 0);
  let size = total;
  let from = Math.floor(lines.length / 2);
  let to = from;
  while (size > room) {
    const after = to < lines.length - 1;
    if (!after && from <= 1) {
      break;
    }
    if (after && ((to - from) % 2 === 0 || from <= 1)) {
      size -= (lines[to]?.length ?? 0) + 1;
      to += 1;
    } else {
      from -= 1;
      size -= (lines[from]?.length ?? 0) + 1;
    }
  }
  return to === from ? [...lines] : [...lines.slice(0, from), `(${to - from} commands in the middle left out)`, ...lines.slice(to)];
}

/**
 * What a task ran, for its result (`TaskReport.work`): its commands and what they returned as lines, `ran <command> -> <head of the result>`, oldest
 * first, from the messages the run saved. Within `TASK_WORK_CHARS`: each result gets its share of the room (at least `TASK_RESULT_MIN_CHARS`), and if the
 * calls still do not fit, the middle ones go with one line saying how many. A summary note of its earlier steps leads. The results of `vault` and `details`
 * are blank, and the work ledger's and the model-less calls are left out.
 *
 * THE boundary of what a task's results reach the conversation as: undefined unless `sensitive` is the literal `false` (the host said the work read and
 * wrote nothing sensitive); anything else, `true`, no answer, a word, returns nothing.
 */
export function taskWorkOf(messages: readonly AgentMessage[], held: { readonly sensitive: unknown }): string | undefined {
  if (held.sensitive !== false) {
    return undefined;
  }
  const results = resultsOf(messages);
  const lead = leadOf(noteOf(messages));
  const room = Math.max(0, TASK_WORK_CHARS - lead.reduce((sum, line) => sum + line.length + 1, 0));
  const share = Math.max(TASK_RESULT_MIN_CHARS, Math.floor(room / Math.max(1, results.length)));
  const lines = results.map((each) => notebookLine(each.args, each.failed ? `(failed) ${each.text}` : each.text, share));
  const work = [...lead, ...withoutMiddle(lines, room)].join("\n");
  return work === "" ? undefined : work;
}

/** The request that summarises `messages`, a run's older steps (an earlier summary among them), with the fixed template. */
export function runSummaryRequest(messages: readonly AgentMessage[]): SummaryRequest {
  const calls = new Map<string, Record<string, unknown>>();
  const body = messages.flatMap((message) => lineOf(message, calls) ?? []).join("\n");
  const fitted = body.length > RUN_SUMMARY_INPUT_CHARS ? body.slice(body.length - RUN_SUMMARY_INPUT_CHARS) : body;
  return {
    system: SUMMARY_INSTRUCTION,
    prompt: `These are the earlier steps of one piece of work you are doing, oldest first. Summarise them so the work can go on without them.\n${fitted}\n\nWrite the summary now.`,
  };
}

/**
 * One run's compaction: which of its messages a summary stands for, by identity, and the summary. Every call reads the run's messages through
 * `view`, which leaves those out and puts the summary where they began; the run's own messages are never changed, so a save keeps them as they are.
 */
export class RunCompactor {
  readonly #compaction: RunCompaction;
  readonly #covered = new WeakSet<object>();
  #note: Message | undefined;
  /** The heads of the results the summaries so far stand for (`notebookOf`), kept in the note beside the summary. */
  #notebook: string | undefined;
  /** No summary is tried again for this many calls after one failed. */
  #restUntil = 0;
  #calls = 0;

  constructor(compaction: RunCompaction) {
    this.#compaction = compaction;
  }

  /** The summaries made so far. */
  summaries = 0;

  /** The messages as a call reads them, `head` (the history before the run) untouched; compacting first when the run has grown past its mark. */
  async view(messages: readonly AgentMessage[], head: number): Promise<AgentMessage[]> {
    this.#calls += 1;
    const current = this.#shown(messages, head);
    const at = this.#compaction.atChars ?? RUN_COMPACT_AT_CHARS;
    const run = current.slice(head);
    // Measured before `fitContext`'s cut, which holds a run's results near its own ceiling and would never let the run reach this mark.
    if (this.#calls < this.#restUntil || !this.#compaction.allowed() || run.reduce((sum, message) => sum + charsOf(message), 0) <= at) {
      return current;
    }
    const range = this.#range(run);
    if (range === undefined) {
      return current;
    }
    const covering = run.slice(range.from, range.to);
    // The order: the cut of `fitContext` is already made, then the notebook (no model), then the summary.
    const notebook = notebookOf(
      this.#notebook,
      resultsOf(covering)
        .filter((each) => !each.blank)
        .map((each) => notebookLine(each.args, each.text)),
    );
    const text = await this.#summarised(covering);
    if (text === undefined) {
      this.#restUntil = this.#calls + 5;
      return current;
    }
    // The note before is covered too: one carried over from a save is among the run's own messages, and the new note takes its place.
    for (const message of covering) {
      this.#covered.add(message);
    }
    const room = this.#compaction.noteTokens;
    const share = room === undefined ? undefined : Math.floor(room / 2);
    this.#notebook = share === undefined ? notebook : newestLines(notebook, share);
    const beside = this.#notebook === undefined ? "" : `\n\n${NOTEBOOK_HEAD}\n${this.#notebook}`;
    const words = share === undefined ? text : summaryWithin(text, share);
    this.#note = { role: "user", content: `${RUN_SUMMARY_HEAD}\n${words}${beside}`, timestamp: this.#compaction.now() };
    this.summaries += 1;
    return this.#shown(messages, head);
  }

  /**
   * A run carried on from a save (the next slice of a task, a restart) reads its summary as one of its own messages: it is taken as this compactor's note, so the
   * next summary starts at it and folds it in, and its notebook goes on from that note's lines. The first note leads the range; the notebooks of every note are kept.
   */
  restore(messages: readonly AgentMessage[]): void {
    const notes = messages.filter((message) => message.role === "user" && wordsOf(message).startsWith(RUN_SUMMARY_HEAD));
    const first = notes[0];
    if (first === undefined || first.role !== "user") {
      return;
    }
    this.#note = first;
    this.#notebook = notes.reduce<string | undefined>((notebook, note) => notebookOf(notebook, notebookLinesOfNote(wordsOf(note))), undefined);
  }

  /** What a save keeps: the run's messages with the summary in place of those it stands for, so a run carried on reads the same. */
  saved(messages: readonly Message[]): Message[] {
    return this.#note === undefined ? [...messages] : (this.#shown(messages, 0) as Message[]);
  }

  #shown<M extends AgentMessage>(messages: readonly M[], head: number): M[] {
    const note = this.#note;
    if (note === undefined) {
      return [...messages];
    }
    const shown: M[] = [];
    let placed = false;
    for (const [index, message] of messages.entries()) {
      if (index >= head && this.#covered.has(message)) {
        if (!placed) {
          shown.push(note as M);
          placed = true;
        }
        continue;
      }
      shown.push(message);
    }
    return shown;
  }

  /**
   * The run's older steps: from its first model reply (the brief and the words it started on stay ahead) to the start of the step where the
   * newest `keepChars` begin. Undefined when that leaves too little to summarise.
   */
  #range(run: readonly AgentMessage[]): { readonly from: number; readonly to: number } | undefined {
    const keep = this.#compaction.keepChars ?? RUN_KEEP_CHARS;
    const from = run.findIndex((message) => message === this.#note || message.role === "assistant");
    if (from < 0) {
      return undefined;
    }
    let kept = 0;
    let to = run.length;
    while (to > from && kept < keep) {
      to -= 1;
      kept += charsOf(run[to] as AgentMessage);
    }
    // The cut is at a step's start: a model reply, so no result is read apart from its call.
    while (to > from && run[to]?.role !== "assistant") {
      to -= 1;
    }
    return to - from < 4 ? undefined : { from, to };
  }

  async #summarised(messages: readonly AgentMessage[]): Promise<string | undefined> {
    const call = new AbortController();
    const timer = setTimeout(() => call.abort(), RUN_SUMMARY_MS);
    try {
      const text = await this.#compaction.summarise(runSummaryRequest(messages), call.signal);
      return text === undefined || text.trim() === "" ? undefined : text.trim();
    } catch {
      return undefined;
    } finally {
      clearTimeout(timer);
    }
  }
}
