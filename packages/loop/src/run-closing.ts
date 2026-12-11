// The one closing call of a run that failed with findings in hand (lab): no tools, the run's brief, what the person said to it since, and the
// newest of what it read, asked to write the answer from what was found. `Runs.#close` makes it before any "got stuck" line; this module holds what it reads and how
// it is asked, so the choice of what to show the model is one place with a budget.
import { type Api, type Message, type Model, normalizeContext } from "@earendil-works/pi-ai";
import type { StreamFn } from "./agent-run.ts";
import type { BlockerClass } from "./failure-outcome.ts";

/** The most the run's results are trimmed to, in estimated tokens, newest first. */
export const CLOSING_RESULT_TOKENS = 24_000;
/** The most a person's words to the run (its brief and steers) take of the call, in characters. */
const CLOSING_SAID_CHARS = 6_000;
/** One result is cut to this many characters before the budget is applied, so a single page cannot take it all. */
const CLOSING_ONE_RESULT_CHARS = 16_000;
/** The call is given up after this long, and the run ends with its notice as before. */
export const CLOSING_MS = 45_000;
export const CLOSING_MAX_TOKENS = 1_500;

/** What the closing call is told: write the answer from what was found, and say in one line what could not be finished. */
export const CLOSING_INSTRUCTION =
  "You are finishing a task for a person. It stopped early. Below are their words to you, in order, and what you found, oldest first. Write the answer to them now, from what was found, in the words you would send them. Use only what was found: invent no price, name, date or link. Then say in one plain line what you could not finish. Do not say you got stuck, do not apologise at length, do not ask them to try again and do not describe how you work. No tools are available.";

/** The model the call is handed: the stream function picks its own, as the run's does. */
const CLOSING_MODEL = Object.freeze({
  id: "unknown",
  name: "unknown",
  api: "unknown",
  provider: "unknown",
  baseUrl: "",
  reasoning: false,
  input: [],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 0,
  maxTokens: 0,
}) as unknown as Model<Api>;

/** The words of a message's content, whatever shape it is in. */
export function wordsOf(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (!Array.isArray(content)) {
    return "";
  }
  return content
    .flatMap((part: unknown) =>
      typeof part === "object" && part !== null && (part as { type?: unknown }).type === "text" ? [String((part as { text?: unknown }).text ?? "")] : [],
    )
    .join("\n");
}

/** What a run read: the text of each command result that came back whole, oldest first. A result that errored read nothing. */
export function readsOf(messages: readonly Message[]): readonly string[] {
  return messages.flatMap((message) => {
    if (message.role !== "toolResult" || (message as { isError?: boolean }).isError === true) {
      return [];
    }
    const text = wordsOf(message.content).trim();
    return text === "" ? [] : [text.slice(0, CLOSING_ONE_RESULT_CHARS)];
  });
}

/**
 * What a run read of pages and the like, whole: the text of each command result that came back without error and did nothing (a read, never a write or a manual), oldest first.
 * What a watch's verdict checks a price against (`watchVerdict`), so nothing the model wrote to a command counts as read.
 */
export function pageReadsOf(messages: readonly Message[]): readonly string[] {
  return messages.flatMap((message) => {
    if (message.role !== "toolResult" || (message as { isError?: boolean }).isError === true) {
      return [];
    }
    const details: unknown = message.details;
    const did = (key: string): boolean => typeof details === "object" && details !== null && Reflect.get(details, key) === true;
    const text = did("acted") || did("manual") || did("touched") ? "" : wordsOf(message.content).trim();
    return text === "" ? [] : [text];
  });
}

/** Whether a run has anything to close with: at least one result that read something. */
export function hasFindings(messages: readonly Message[]): boolean {
  return readsOf(messages).length > 0;
}

/** The newest results that fit the budget, kept in the order they were read. */
export function newestWithin(reads: readonly string[], tokens: number): readonly string[] {
  const kept: string[] = [];
  let used = 0;
  for (const text of [...reads].reverse()) {
    const cost = Math.ceil(text.length / 4);
    if (used + cost > tokens) {
      break;
    }
    used += cost;
    kept.unshift(text);
  }
  return kept;
}

/** The person's words to the run, in order, cut to a fixed size: the brief it began on, then each steer. */
export function saidOf(messages: readonly Message[]): readonly string[] {
  const said: string[] = [];
  let used = 0;
  for (const message of messages) {
    if (message.role !== "user") {
      continue;
    }
    // A long one (the first holds the brief with the task's instructions) is cut to what is left, never skipped: the brief is what the answer is for.
    const text = wordsOf(message.content)
      .trim()
      .slice(0, Math.max(0, CLOSING_SAID_CHARS - used));
    if (text === "") {
      continue;
    }
    used += text.length;
    said.push(text);
  }
  return said;
}

/** The class of the last refusal the run's commands came back with, newest first; "other" when none names one. Only a result that is an error counts: an answer that merely mentions a refusal is content. */
export function blockerOf(messages: readonly Message[]): BlockerClass {
  for (const message of [...messages].reverse()) {
    if (message.role !== "toolResult") {
      continue;
    }
    const blocker: unknown = Reflect.get((message as { details?: object }).details ?? {}, "blocker");
    const found = (message as { isError?: boolean }).isError === true && typeof blocker === "string" ? (blocker as BlockerClass) : undefined;
    if (found !== undefined) {
      return found;
    }
  }
  return "other";
}

/** The call's context, or none when the run read nothing. */
export function closingContext(messages: readonly Message[], now: number): Parameters<typeof normalizeContext>[0] | undefined {
  const reads = newestWithin(readsOf(messages), CLOSING_RESULT_TOKENS);
  if (reads.length === 0) {
    return undefined;
  }
  const said = saidOf(messages);
  const user = [
    "Their words to you, in order:",
    ...said.map((each, at) => `${at + 1}. ${each}`),
    "",
    "What you found, oldest first:",
    ...(reads.length === 0 ? ["(nothing)"] : []),
    ...reads.map((each, at) => `--- result ${at + 1} ---\n${each}`),
  ].join("\n");
  return { systemPrompt: CLOSING_INSTRUCTION, messages: [{ role: "user", content: user, timestamp: now }] };
}

/**
 * One call with no tools. The answer's text, or undefined when the call failed, ran out of `ms`, was stopped or said nothing. It never throws.
 */
export async function askClosing(
  streamFn: StreamFn,
  messages: readonly Message[],
  options: { readonly now: number; readonly ms?: number; readonly signal?: AbortSignal },
): Promise<string | undefined> {
  const context = closingContext(messages, options.now);
  if (context === undefined) {
    return undefined;
  }
  const abort = new AbortController();
  const onStop = (): void => abort.abort();
  options.signal?.addEventListener("abort", onStop, { once: true });
  const timer = setTimeout(() => abort.abort(), options.ms ?? CLOSING_MS);
  try {
    const stream = await streamFn(CLOSING_MODEL, normalizeContext(context), { signal: abort.signal, maxTokens: CLOSING_MAX_TOKENS, toolChoice: "none" });
    let text = "";
    let failed = false;
    let streamed = false;
    for await (const event of stream) {
      if (event.type === "text_delta") {
        streamed = true;
        text += event.delta;
      } else if (event.type === "error") {
        failed = true;
      } else if (event.type === "done" && !streamed) {
        text += wordsOf(event.message.content);
      }
    }
    const answer = text.trim();
    return failed || abort.signal.aborted || answer === "" ? undefined : answer;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onStop);
  }
}
