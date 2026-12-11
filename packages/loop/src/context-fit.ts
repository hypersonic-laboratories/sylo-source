// What every run's model reads of the messages it holds, as a pure function over pi's messages: no model call, made before each one. A long
// run carries every command result it ever had, and its calls grow with them; here, once the results come to more than a run can use, the
// older ones are cut to their first few hundred characters and a line saying so, and the run's own words are never touched. A job that reads
// as it goes (a page, a search, a list) keeps what it read for as long as it fits: a bench with the last three steps alone made a research
// job open the same page again and again. Kept whole: the system prompt, every message of the person's and every note, the run's own replies
// and commands, the outcome of a card (an approval must read as it was given), the latest pages (`latestPageOnly`), the manuals most lately
// read, the last steps, and the newest results that fit `RESULTS_KEPT_CHARS`, which, once passed, are cut back to `RESULTS_CUT_BACK_CHARS` at once (not by a step each call, which would move what the model's cache starts to miss on every call). The run's checkpoint keeps the same cut (`AgentRunOptions.savedMessages`),
// so a run carried on after a restart reads what it read before, and its saved row stays small.
// A result has one stand-in (`cutOf`, in browser-context.ts), whichever of the two trims (this one, or the page trim) cuts it, so it is rewritten once over a run.
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, ToolResultMessage } from "@earendil-works/pi-ai";
import { estimateTokens, fitTokens } from "@sylo/protocol/tokens";
import {
  charsBeforeCut,
  cutOf,
  HEAVY_TRIMMED_TO,
  HEAVY_WHOLE_CHARS,
  heavyWeight,
  heldBeforeCut,
  isCut,
  OLD_RESULT_CHARS,
  OLD_RESULT_LINE,
  OUTCOME_ID,
  readsManual,
  standIn,
} from "./browser-context.ts";
import { COMPACT_AT_TOKENS, REPLY_TOKENS } from "./work-history.ts";

export { OUTCOME_ID };

/** The last steps (a model reply that ran commands, with their results) every call reads whole. */
export const KEPT_STEPS = 3;

/** The most characters (about 30,000 tokens at four to a token) of command results that stay whole beside the last steps'; past it the older results are cut, back to `RESULTS_CUT_BACK_CHARS`. */
export const RESULTS_KEPT_CHARS = 120_000;

/** How far back a cut goes once the results pass `RESULTS_KEPT_CHARS`: to this much, so the next cut waits for about this much more (about 15,000 tokens). */
export const RESULTS_CUT_BACK_CHARS = 60_000;

/**
 * How much results stay whole and how far a cut goes back. `FIT` (the default, `RESULTS_KEPT_CHARS` and `RESULTS_CUT_BACK_CHARS`) is what every mode reads, with the
 * default numbers for pages and pictures (`HEAVY_WHOLE_CHARS`, `HEAVY_TRIMMED_TO`). A series that compacts at a mark (`seriesFit`) sets all of them from the mark.
 */
export interface FitLimits {
  readonly kept: number;
  readonly cutBack: number;
  /** The most characters of pages and pictures read whole (`latestPageOnly`); the default's when absent. */
  readonly heavyWhole?: number;
  /** How far back a cut of pages and pictures goes; the default's when absent. */
  readonly heavyTrimmedTo?: number;
}

export const FIT: FitLimits = Object.freeze({ kept: RESULTS_KEPT_CHARS, cutBack: RESULTS_CUT_BACK_CHARS });

/** The most characters of command results a run's save keeps whole: past it the oldest results are cut, so a long run's checkpoint stays far under the 2 MB a Durable Object row holds. */
export const SAVED_RESULT_CHARS = 400_000;

/** Characters to an estimated token, as the marks are counted. */
const CHARS_PER_TOKEN = 4;

/** What a series that compacts at a mark reads: every limit, from the mark alone. */
export interface SeriesFit extends FitLimits {
  readonly heavyWhole: number;
  readonly heavyTrimmedTo: number;
  /** What the uncut run holds, in characters, past which its older steps are summarised (`RunCompaction.atChars`). */
  readonly compactAtChars: number;
  /** The newest characters of the run a summary leaves whole (`RunCompaction.keepChars`): `RUN_KEEP_CHARS` or a quarter of what is kept, but at most half of `compactAtChars`, so one summary leaves the run well under its mark and the next waits. */
  readonly keepChars: number;
}

/** The newest characters of a run a summary leaves whole, at the least. */
export const RUN_KEEP_CHARS = 40_000;

/**
 * The limits of a series (a conversation's turn, a task) that compacts at `markTokens` estimated tokens: results, pages and pictures stay whole until the
 * run holds about 0.7 of the mark in characters, and are cut once, back to a quarter of that; the run's own summary comes at twice that. A model's cache ends
 * where a call first reads something other than the call before it, so a cut below the mark makes every call after it read all it holds again; here there is
 * one mark, far, and the cuts wait for it. The most a call keeps is what a checkpoint saves (`SAVED_RESULT_CHARS`), so a run carried on after a restart reads
 * the same bytes. `FIT` is what a mode that does not compact reads.
 */
export function seriesFit(markTokens: number = COMPACT_AT_TOKENS): SeriesFit {
  const mark = Math.min(Number.isFinite(markTokens) && markTokens > 0 ? markTokens : COMPACT_AT_TOKENS, COMPACT_AT_TOKENS);
  const kept = Math.floor(Math.min(0.7 * mark * CHARS_PER_TOKEN, SAVED_RESULT_CHARS * 0.9));
  const cutBack = Math.floor(kept / 4);
  return Object.freeze({
    kept,
    cutBack,
    heavyWhole: kept,
    heavyTrimmedTo: cutBack,
    compactAtChars: 2 * kept,
    keepChars: Math.min(Math.max(RUN_KEEP_CHARS, cutBack), kept),
  });
}

export { OLD_RESULT_CHARS, OLD_RESULT_LINE };

/** The most characters, in all, of the manuals most lately read that stay whole; an earlier manual is cut like any result. */
export const MANUALS_KEPT_CHARS = 12_000;

/** A step: the model reply at `start` that ran commands, and the results after it, up to `end`. */
interface Step {
  readonly start: number;
  readonly end: number;
}

/**
 * `messages` as a call reads them: the older pages and pictures cut to their stand-in (`HEAVY_WHOLE_CHARS`, as `latestPageOnly` cuts them) and every other command result
 * outside the kept steps cut to `OLD_RESULT_CHARS`, in one walk (`cutIndexes`). Cutting again changes nothing, so what a checkpoint kept reads as what the run held.
 */
export function fitContext<M extends AgentMessage>(messages: readonly M[], limits: FitLimits = FIT): M[] {
  const cut = cutIndexes(messages, limits);
  return messages.map((message, at) => (cut.has(at) ? cutOf(message) : message));
}

/**
 * The indexes of the command results every call reads as a stand-in (`cutOf`); the others are read whole. The steps are walked oldest first, in two measures. The results over
 * `OLD_RESULT_CHARS` are held up to `RESULTS_KEPT_CHARS`, past which the oldest are cut until it is `RESULTS_CUT_BACK_CHARS` (the last `KEPT_STEPS` steps whole); the pages and
 * pictures up to `HEAVY_WHOLE_CHARS`, past which the oldest are cut until it is `HEAVY_TRIMMED_TO` (the step being walked whole). A page or picture that is cut frees what it held
 * of the first measure too, as it frees the second. The model's cache of its context ends where a call first reads something other than the call before it, so a cut is made
 * rarely and far, not one step at a time: it moves once the results have grown by about the difference of its two marks, and every call between reads the same start. The walk
 * is over the messages alone, with each result as it was before any cut, and it only moves forward, so the messages a checkpoint kept cut are cut at the same place again and
 * a result is cut once and never read whole again. Every result of the steps before the first boundary is cut, and the pages and pictures of those before the second; a card's
 * outcome and the manuals most lately read are never cut.
 */
function cutIndexes(messages: readonly AgentMessage[], limits: FitLimits): Set<number> {
  const steps = stepsOf(messages);
  const exempt = exemptSteps(messages, steps);
  const { cutBefore, heavyBefore } = boundaries(
    steps.map((step) => messages.slice(step.start + 1, step.end).filter(isResult)),
    limits,
  );
  const cut = new Set<number>();
  const inStep = new Set<number>();
  for (const [at, step] of steps.entries()) {
    for (let index = step.start + 1; index < step.end; index += 1) {
      inStep.add(index);
      const message = messages[index];
      if (!exempt.has(at) && message !== undefined && isResult(message) && (at < cutBefore || (at < heavyBefore && heavyWeight(message) > 0))) {
        cut.add(index);
      }
    }
  }
  // A result that follows no reply that ran commands is no step's, and is cut if it is long.
  for (const [index, message] of messages.entries()) {
    if (isResult(message) && !inStep.has(index)) {
      cut.add(index);
    }
  }
  return cut;
}

/** What the walk holds: the first measure (`held`), the pages and pictures (`heavyHeld`), and how many steps each boundary has passed. */
interface Walk {
  held: number;
  heavyHeld: number;
  cutBefore: number;
  heavyBefore: number;
}

/** What each step holds, in the two measures, and of the first what its pages and pictures do. */
interface Weights {
  readonly sizes: readonly number[];
  readonly heavy: readonly number[];
  readonly heavyPart: readonly number[];
}

/** The steps each boundary of `cutIndexes` has passed at the end of the walk, over the results of each step. */
function boundaries(stepResults: readonly (readonly ToolResultMessage[])[], limits: FitLimits): Walk {
  const weights: Weights = {
    sizes: stepResults.map(cuttableChars),
    heavy: stepResults.map((own) => own.reduce((total, result) => total + heavyWeight(result), 0)),
    // What the pages and pictures of a step hold of the first measure: it is freed when they are cut, before the rest of the step is.
    heavyPart: stepResults.map((own) => cuttableChars(own.filter((result) => heavyWeight(result) > 0))),
  };
  const walk: Walk = { held: 0, heavyHeld: 0, cutBefore: 0, heavyBefore: 0 };
  for (const [at, size] of weights.sizes.entries()) {
    walk.held += size;
    walk.heavyHeld += weights.heavy[at] ?? 0;
    trimHeavy(walk, weights, limits, at);
    trimAll(walk, weights, limits, at);
  }
  return walk;
}

/** Past the pages' mark, the oldest pages and pictures are cut until it is `HEAVY_TRIMMED_TO`, the step being walked never. */
function trimHeavy(walk: Walk, weights: Weights, limits: FitLimits, at: number): void {
  if ((weights.heavy[at] ?? 0) === 0 || walk.heavyHeld <= (limits.heavyWhole ?? HEAVY_WHOLE_CHARS)) {
    return;
  }
  while (walk.heavyHeld > (limits.heavyTrimmedTo ?? HEAVY_TRIMMED_TO) && walk.heavyBefore < at) {
    walk.heavyHeld -= weights.heavy[walk.heavyBefore] ?? 0;
    walk.held -= walk.heavyBefore < walk.cutBefore ? 0 : (weights.heavyPart[walk.heavyBefore] ?? 0);
    walk.heavyBefore += 1;
  }
}

/** Past the results' mark, the oldest steps are cut until it is `RESULTS_CUT_BACK_CHARS`, the last `KEPT_STEPS` never; what is cut whole is cut, pages and pictures too. */
function trimAll(walk: Walk, weights: Weights, limits: FitLimits, at: number): void {
  if (walk.held <= limits.kept) {
    return;
  }
  while (walk.held > limits.cutBack && walk.cutBefore < at - (KEPT_STEPS - 1)) {
    walk.held -= (weights.sizes[walk.cutBefore] ?? 0) - (walk.cutBefore < walk.heavyBefore ? (weights.heavyPart[walk.cutBefore] ?? 0) : 0);
    walk.cutBefore += 1;
  }
  while (walk.heavyBefore < walk.cutBefore) {
    walk.heavyHeld -= weights.heavy[walk.heavyBefore] ?? 0;
    walk.heavyBefore += 1;
  }
}

/** The steps never cut: a card's outcome, and the manuals most lately read (to `MANUALS_KEPT_CHARS`). */
function exemptSteps(messages: readonly AgentMessage[], steps: readonly Step[]): Set<number> {
  const exempt = new Set<number>();
  let manuals = 0;
  for (let at = steps.length - 1; at >= 0; at -= 1) {
    const step = steps[at];
    const results = step === undefined ? [] : messages.slice(step.start + 1, step.end).filter(isResult);
    if (results.some((result) => result.toolCallId.startsWith(OUTCOME_ID))) {
      exempt.add(at);
    } else if (manuals < MANUALS_KEPT_CHARS && results.some(readsManual)) {
      manuals += results.reduce((total, result) => total + charsBeforeCut(result), 0);
      exempt.add(at);
    }
  }
  return exempt;
}

/** The model replies that ran commands, each with the results that follow it. */
function stepsOf(messages: readonly AgentMessage[]): Step[] {
  const steps: Step[] = [];
  for (let at = 0; at < messages.length; at += 1) {
    const message = messages[at];
    if (message?.role !== "assistant" || !message.content.some((part) => part.type === "toolCall")) {
      continue;
    }
    let end = at + 1;
    while (messages[end]?.role === "toolResult") {
      end += 1;
    }
    steps.push({ start: at, end });
    at = end - 1;
  }
  return steps;
}

function isResult(message: AgentMessage): message is ToolResultMessage {
  return message.role === "toolResult";
}

/** What cutting these results frees: the characters of those that are long enough to be cut, as they were before any cut. */
function cuttableChars(results: readonly ToolResultMessage[]): number {
  return results.reduce((total, result) => total + heldBeforeCut(result), 0);
}

/**
 * What a result holds whole, in the measure the limits count in: its characters when it is long enough to be cut and is not cut already (a cut head, the
 * 600 characters a cut leaves, counts as nothing, so a long run's heads never push the whole ones out). A checkpoint's own budget (`SAVED_RESULT_CHARS`) counts in
 * this same measure, so what a call reads whole and what a save keeps whole are the same results and a run carried on after a restart reads the same bytes.
 */
export function heldChars(result: ToolResultMessage): number {
  return isCut(result) ? 0 : heldBeforeCut(result);
}

/** What a picture counts as in a small room's sum, in estimated tokens: about what a request books for one. */
const PICTURE_TOKENS = 1_500;
/** What a message adds to a request beside its parts, in estimated tokens: its role and the template's marks around it. */
const MESSAGE_TOKENS = 4;

/** A part of a message as pi holds it: words, a reply's thinking or command, a picture. */
type Part = AssistantMessage["content"][number] | ToolResultMessage["content"][number];

/** What one part of a message sends: its words, a command's name and arguments, a reply's thinking, a picture as `PICTURE_TOKENS`. */
function partTokens(part: Part): number {
  switch (part.type) {
    case "text":
      return estimateTokens(part.text);
    case "thinking":
      return estimateTokens(part.thinking);
    case "toolCall":
      return estimateTokens(`${part.name}${JSON.stringify(part.arguments)}`);
    case "image":
      return PICTURE_TOKENS;
    default:
      return 0;
  }
}

/** What one message sends, in estimated tokens: its parts, the tools a system message declares, and its own marks. */
export function messageTokens(message: AgentMessage): number {
  const content: unknown = Reflect.get(message, "content");
  const tools: unknown = Reflect.get(message, "toolsAdded");
  let size = MESSAGE_TOKENS + (tools === undefined ? 0 : estimateTokens(JSON.stringify(tools)));
  if (typeof content === "string") {
    return size + estimateTokens(content);
  }
  for (const part of Array.isArray(content) ? (content as readonly Part[]) : []) {
    size += partTokens(part);
  }
  return size;
}

/** A result as the line that says it was left out, with nothing of it: what a small room reads of an older result once even its head does not fit. */
function bareOf<M extends AgentMessage>(message: M): M {
  return isCut(message) ? { ...message, content: [{ type: "text", text: OLD_RESULT_LINE }] } : standIn(message, OLD_RESULT_LINE);
}

/** What ends the newest step's result where a small room holds only its start: the model asked for it just now, so it is told what it has, not to ask again. */
export const ROOM_CUT_LINE = "(The rest of this result does not fit in what this model can read at once.)";

/** What a small room reads of the run's commands: whether a call only reads. Anything else (a send, a booking, a write) keeps its result whole. */
export interface RoomFitOptions {
  /** Whether the call these arguments make only reads (its action's gate is `read`); false for a call it cannot name. */
  readonly reads: (args: unknown) => boolean;
}

/** The indexes of the results a small room may cut, the newest step's apart: results of calls that only read, never a card's outcome nor the manuals a run read last. */
interface Cuttable {
  readonly older: readonly number[];
  readonly newest: readonly number[];
}

/**
 * One run's calls within a small room (a model on the person's computer): what each sends, counted with `estimateTokens`, and the reply (`REPLY_TOKENS`) within the
 * room, so the model's app has nothing to drop (it drops the oldest messages, the summary first). Only when a call does not fit, and only when cutting can make it fit,
 * results are cut, and only those of calls that only read: a send's or a booking's is never, nor a card's outcome or the manuals a run read last (as `fitContext`
 * spares them). The older ones go first, oldest first, to their head and then to the line that says so where that is shorter, and the cuts stop as soon as the call fits;
 * the newest step's are cut only when the call does not fit without that, to as much of their start as fits. A result cut stays cut for the calls after it.
 */
export class RoomFit {
  readonly #budget: number;
  readonly #reads: (args: unknown) => boolean;
  readonly #heads = new WeakSet<object>();
  readonly #bare = new WeakSet<object>();
  /** The newest step's results cut to their start, by the result: what is left of them, which the calls after read too. */
  readonly #started = new WeakMap<object, AgentMessage>();
  readonly #tokens = new WeakMap<object, number>();

  constructor(room: number, options: RoomFitOptions = { reads: () => false }) {
    this.#budget = room - REPLY_TOKENS;
    this.#reads = options.reads;
  }

  /** `shown` (a call's messages as the fit made them) within the room; `raw` is the same messages before the fit, which name each result from one call to the next. */
  fit<M extends AgentMessage>(raw: readonly M[], shown: readonly M[]): M[] {
    const keys = raw.length === shown.length ? raw : shown;
    const out = shown.map((message, at) => this.#kept(message, keys[at] ?? message));
    const sizes = out.map((message) => this.#size(message));
    const total = sizes.reduce((sum, size) => sum + size, 0);
    if (this.#budget <= 0 || total <= this.#budget) {
      return out;
    }
    const { older, newest } = this.#cuttable(out);
    const least = (at: number): number => Math.min(sizes[at] ?? 0, ...this.#forms(keys[at] as M, older.includes(at)).map((form) => this.#size(form)));
    const floor = total - [...older, ...newest].reduce((sum, at) => sum + (sizes[at] ?? 0) - least(at), 0);
    // A call no cut can bring within the room is sent as it is: cutting it would lose what the model reads and still not fit.
    if (floor > this.#budget) {
      return out;
    }
    const over = this.#cutOlder(out, sizes, keys, older, total - this.#budget);
    this.#cutNewest(out, sizes, keys, newest, over);
    return out;
  }

  /** The older results cut, oldest first, to their head and then to the line where each is smaller, until `over` is made up: what is still over. */
  #cutOlder<M extends AgentMessage>(out: M[], sizes: number[], keys: readonly M[], older: readonly number[], over: number): number {
    let left = over;
    for (const [marks, cut] of [
      [this.#heads, cutOf],
      [this.#bare, bareOf],
    ] as const) {
      for (const at of older) {
        const key = keys[at] as M;
        const smaller = cut(key);
        const saved = (sizes[at] ?? 0) - this.#size(smaller);
        if (left <= 0 || saved <= 0) {
          continue;
        }
        out[at] = smaller;
        sizes[at] = this.#size(smaller);
        marks.add(key);
        left -= saved;
      }
    }
    return left;
  }

  /** The newest step's results, the largest first, cut to as much of their start as makes up what is still `over`. */
  #cutNewest<M extends AgentMessage>(out: M[], sizes: readonly number[], keys: readonly M[], newest: readonly number[], over: number): void {
    let left = over;
    for (const at of newest.toSorted((a, b) => (sizes[b] ?? 0) - (sizes[a] ?? 0))) {
      if (left <= 0) {
        return;
      }
      const key = keys[at] as M;
      const started = this.#start(key, Math.max(0, this.#size(key) - left));
      left -= (sizes[at] ?? 0) - this.#size(started);
      out[at] = started;
      this.#started.set(key, started);
    }
  }

  /** The results that may be cut: of calls that only read, not a card's outcome nor a manual a run read last (`exemptSteps`), the newest step's apart. */
  #cuttable(messages: readonly AgentMessage[]): Cuttable {
    const steps = stepsOf(messages);
    const spared = exemptSteps(messages, steps);
    const calls = new Map<string, unknown>();
    for (const message of messages) {
      if (message.role === "assistant") {
        for (const part of message.content) {
          if (part.type === "toolCall") {
            calls.set(part.id, part.arguments);
          }
        }
      }
    }
    const of = (step: Step | undefined, at: number): number[] =>
      step === undefined || spared.has(at)
        ? []
        : Array.from({ length: step.end - step.start - 1 }, (_, offset) => step.start + 1 + offset).filter((index) => {
            const message = messages[index];
            return message !== undefined && isResult(message) && !message.toolCallId.startsWith(OUTCOME_ID) && this.#reads(calls.get(message.toolCallId));
          });
    const last = steps.length - 1;
    return { older: steps.slice(0, -1).flatMap((step, at) => of(step, at)), newest: of(steps[last], last) };
  }

  /** The smaller forms an older result may take (its head, the line), and a newest result's least (its start, empty). */
  #forms<M extends AgentMessage>(key: M, old: boolean): M[] {
    return old ? [cutOf(key), bareOf(key)] : [this.#start(key, 0)];
  }

  /** A result of the newest step cut to as much of its start as `tokens` holds with the line that says the rest did not fit; itself when it is a stand-in already. */
  #start<M extends AgentMessage>(key: M, tokens: number): M {
    if (key.role !== "toolResult" || isCut(key)) {
      return key;
    }
    const text = key.content.map((part) => (part.type === "text" ? part.text : "")).join("");
    const room = Math.max(0, tokens - this.#size(standIn(key, ROOM_CUT_LINE)));
    return standIn(key, `${fitTokens(text, room)}\n${ROOM_CUT_LINE}`.trimStart());
  }

  /** A message as an earlier call cut it, or as it is. */
  #kept<M extends AgentMessage>(message: M, key: M): M {
    if (this.#bare.has(key)) {
      return bareOf(key);
    }
    if (this.#heads.has(key)) {
      return cutOf(key);
    }
    return (this.#started.get(key) as M | undefined) ?? message;
  }

  #size(message: AgentMessage): number {
    const known = this.#tokens.get(message);
    if (known !== undefined) {
      return known;
    }
    const size = messageTokens(message);
    this.#tokens.set(message, size);
    return size;
  }
}
