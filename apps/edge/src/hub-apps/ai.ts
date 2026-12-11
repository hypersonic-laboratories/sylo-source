// What a Hub app's AI call is, apart from the sandbox and the desk (the apps spec, rules 17 and 18): the typed refusals an app can catch, the one place a failed
// model call becomes one of them, the host's reading of an answer against the app's schema, and the per-minute breaker. Pure: nothing here calls a model, reads
// a clock or keeps a record, so each rule is tested alone. Nothing a provider or a person wrote ever becomes an app's error: `appAiFailure` reads codes and
// whole numbers only.
import { type AppSchemaNode, checkAgainst, toProviderSchema } from "@sylo/protocol/client/app-schema";
import { MAX_TRACE_TEXT, scrubText } from "../debug-trace-text.ts";
import type { AnswerFailure, LabelAnswer, LabelModel } from "../note-labels.ts";

/** The most characters one AI call may take in (an instruction and its input, or all the messages), and the most it may answer with. */
export const MAX_AI_INPUT = 24_000;
export const MAX_AI_ANSWER = 24_000;
/** The longest instruction of `ask`, and the most messages of `chat`. */
export const MAX_AI_INSTRUCTION = 4000;
export const MAX_AI_MESSAGES = 32;
/** The most AI calls one tool call may make: 3 for a manifest 1 app, 8 for a manifest 2 app. */
export const MAX_AI_CALLS = 3;
export const MAX_AI_CALLS_V2 = 8;
/** The most AI calls an app may make in a sliding minute and in a UTC day, both for a person: loop breakers, not money limits (the account's Sparks are the money limit). */
export const AI_CALLS_A_MINUTE = 60;
export const AI_CALLS_A_DAY = 2000;

/** What an app is told when its AI call is refused: one fixed word (the apps spec, rule 18). */
export const AI_CODES = ["too_large", "rate_limited", "invalid", "out_of_sparks", "model_unavailable", "provider_unavailable", "content_refused"] as const;
export type AiCode = (typeof AI_CODES)[number];

/** One turn of a conversation, as the app wrote it. */
export interface AppTurn {
  readonly role: "user" | "assistant";
  readonly content: string;
}

/** What the isolate asked, once the capability has checked and copied it: an instruction (empty for a conversation), the turns, and the schema if it gave one. */
export interface AppAiCall {
  readonly instruction: string;
  readonly turns: readonly AppTurn[];
  readonly schema?: AppSchemaNode;
}

/** What the host sends the model: the app's words as the system message, the turns, and the schema in the provider's strict form. Nothing else. */
export interface AppAiRequest {
  readonly system: string;
  readonly messages: readonly AppTurn[];
  readonly schema?: { readonly name: "app_answer"; readonly schema: Readonly<Record<string, unknown>> };
}

/**
 * One call answered (its text), or refused with the one code the app is told, how long to wait if known, whether the call counts as the app's own (for the run's
 * standing), and whether the request left the host (`sent`). Only a refusal before it left gives back the app's minute and day; one that left was made and paid for,
 * whatever it came back with, so an app that triggers a refusal itself cannot loop on it.
 */
export type AppAiResult =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly code: AiCode; readonly retryAfter?: number; readonly counts: boolean; readonly sent: boolean };

const SCHEMA_NAME = "app_answer";

/**
 * A text with what may be a one-time code, a card number, a password or a token masked, whole: `scrubText` cuts at its own limit, so a longer text goes through it in pieces
 * cut at line breaks (or at the limit where a line has none). Nothing is dropped.
 */
export function maskAppText(text: string): string {
  if (text.length <= MAX_TRACE_TEXT) {
    return scrubText(text);
  }
  const out: string[] = [];
  let from = 0;
  while (from < text.length) {
    let end = Math.min(text.length, from + MAX_TRACE_TEXT);
    const lineBreak = end < text.length ? text.lastIndexOf("\n", end - 1) : -1;
    if (lineBreak > from) {
      end = lineBreak + 1;
    }
    out.push(scrubText(text.slice(from, end)));
    from = end;
  }
  return out.join("");
}

/** The request the model gets for a call. An `ask` with no input sends a short word in its place, as a provider refuses an empty message. */
export function requestOf(call: AppAiCall): AppAiRequest {
  return {
    system: call.instruction,
    messages: call.turns.map((turn) => ({ role: turn.role, content: turn.content === "" ? "(none)" : turn.content })),
    ...(call.schema === undefined ? {} : { schema: { name: SCHEMA_NAME, schema: toProviderSchema(call.schema) } }),
  };
}

/** The shortest key value taken as one worth finding in text: anything shorter is not a token and would match ordinary words. */
export const MIN_SECRET_FIND = 4;

/** Whether any of `values` (an app's keys, as set) is in the words a request would send the model: such a request is refused before it leaves (a key never reaches a provider). */
export function holdsSecret(request: AppAiRequest, values: readonly string[]): boolean {
  const found = values.filter((value) => value.length >= MIN_SECRET_FIND);
  return found.some((value) => request.system.includes(value) || request.messages.some((turn) => turn.content.includes(value)));
}

/** The whole seconds to wait for a time in ms: at least 1, at most a day (the longest an app is told). */
function wholeSeconds(ms: number): number {
  return Math.min(86_400, Math.max(1, Math.ceil(ms / 1000)));
}

/**
 * Whether a call that answered no text had its request leave the host. Only three endings are certain it did not: no model at all, the account's day spent (which books
 * nothing), and the person's own provider no longer offered (`request` with the `down` problem, thrown before anything is built). Every other ending, a request that
 * could not be built included, is booked by the model layer as a call, so it is taken as sent.
 */
function leftTheHost(answer: LabelAnswer): boolean {
  const failure = answer.failure;
  if (failure === undefined) {
    return true;
  }
  return !(failure.code === "unconfigured" || failure.code === "day_limit" || (failure.code === "request" && failure.problem === "down"));
}

type Refuse = (code: AiCode, ms?: number) => Extract<AppAiResult, { ok: false }>;

/** Why the person's own model did not answer, as the one code the app is told (client protocol, rule 923, gives the reasons). */
function ownFailure(failure: AnswerFailure, refuse: Refuse): Extract<AppAiResult, { ok: false }> {
  switch (failure.problem) {
    case "refused":
    case "no_money":
    case "bad_model":
    case "signed_out":
    case "not_eligible":
      return refuse("model_unavailable");
    case "rate_limited":
    case "plan_limit":
      return refuse("rate_limited", failure.retryAfterMs);
    case "overloaded":
    case "down":
      return refuse("provider_unavailable");
    default:
      return failure.status === 429 ? refuse("rate_limited", failure.retryAfterMs) : refuse("provider_unavailable");
  }
}

/**
 * Why a call that answered no text answered none, as the one code its app is told (2.3 of the spec), and whether the call is the app's own for counting its
 * day and its run. `own` is whether the person's own model made the call. A call cut at its token limit is the app's (`too_large`); every other refusal is
 * Sylo's or the provider's and is not.
 */
export function appAiFailure(answer: LabelAnswer, own: boolean): Extract<AppAiResult, { ok: false }> {
  const sent = leftTheHost(answer);
  const refuse: Refuse = (code, ms) => ({
    ok: false,
    code,
    counts: false,
    sent,
    ...(ms === undefined || ms <= 0 ? {} : { retryAfter: wholeSeconds(ms) }),
  });
  if (answer.answered === true) {
    return { ok: false, code: "too_large", counts: true, sent: true };
  }
  const failure = answer.failure;
  if (failure === undefined) {
    return refuse("provider_unavailable");
  }
  if (failure.code === "unconfigured") {
    return refuse("model_unavailable");
  }
  if (failure.code === "day_limit") {
    // The account's Sparks (Sylo's model) or its day of own-model calls are spent.
    return own ? refuse("rate_limited") : refuse("out_of_sparks");
  }
  if (failure.refusedContent === true) {
    return refuse("content_refused");
  }
  if (own) {
    return ownFailure(failure, refuse);
  }
  if (failure.status === 402) {
    return refuse("out_of_sparks");
  }
  if (failure.status === 429 || failure.problem === "rate_limited") {
    return refuse("rate_limited", failure.retryAfterMs);
  }
  return failure.status === 403 ? refuse("content_refused") : refuse("provider_unavailable");
}

/**
 * One metered call of the model for an app: the request in, a result out, and never a throw for a model that failed. The request has no tools, no history and
 * nothing of the person; `own` is whether the person's own model is in force (so a spent day reads as a rate limit and not as spent Sparks).
 */
export async function askApp(model: LabelModel | undefined, own: boolean, request: AppAiRequest, maxTokens: number, signal: AbortSignal): Promise<AppAiResult> {
  if (model === undefined) {
    return appAiFailure({ costUsd: 0, failure: { code: "unconfigured" } }, own);
  }
  const last = request.messages.at(-1);
  if (last === undefined) {
    // Nothing to send: the gate never lets this through, and if it did the model would not be asked.
    return { ...appAiFailure({ costUsd: 0, failure: { code: "request" } }, own), sent: false };
  }
  // Everything an app sends the model passes the masker first (a fetched page or a file the app read may hold a code or a token): the one place a Hub or pod app's words leave.
  const before = request.messages.slice(0, -1).map((turn) => ({ role: turn.role, content: maskAppText(turn.content) }));
  // biome-ignore lint/nursery/useAwaitThenable: `LabelModel` answers a promise; the linter's types do not follow the alias through the optional parameter.
  const answer = await model({
    system: maskAppText(request.system),
    user: maskAppText(last.content),
    ...(request.messages.length > 1 ? { before } : {}),
    maxTokens,
    signal,
    ...(request.schema === undefined ? {} : { schema: request.schema }),
  });
  return answer.text === undefined ? appAiFailure(answer, own) : { ok: true, text: answer.text };
}

/** The text of an answer with one fenced block round it taken out of the fence (```` ```json ```` or ```` ``` ````), or the answer trimmed. */
function unfenced(text: string): string {
  const trimmed = text.trim();
  const fenced = /^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n?```$/u.exec(trimmed);
  // biome-ignore lint/suspicious/noUnnecessaryConditions: `exec` answers null when the text is not a fenced block.
  return fenced?.[1] !== undefined && !fenced[1].includes("```") ? fenced[1] : trimmed;
}

/**
 * An answer read against the app's schema: the parsed value, or `undefined` for text that is not JSON or does not match. There is no second try of any kind
 * here or after it: the call was made and paid for, and the app decides what to do (the apps spec, rule 18).
 */
export function readAnswer(text: string, schema: AppSchemaNode): { readonly ok: true; readonly value: unknown } | { readonly ok: false } {
  if (text.length > MAX_AI_ANSWER) {
    return { ok: false };
  }
  let value: unknown;
  try {
    value = JSON.parse(unfenced(text));
  } catch {
    return { ok: false };
  }
  return checkAgainst(schema, value) ? { ok: true, value } : { ok: false };
}

/** An app's AI calls in the last minute, for the person: a sliding window in memory, as the saved items' minute is. */
export class AiMinute {
  readonly #times = new Map<string, number[]>();
  readonly #limit: number;
  readonly #window: number;

  constructor(limit: number = AI_CALLS_A_MINUTE, windowMs = 60_000) {
    this.#limit = limit;
    this.#window = windowMs;
  }

  /** Takes one call of `app`'s minute at `now`: undefined when it is taken, or the whole seconds until the oldest call leaves the window when the minute is full. */
  take(app: string, now: number): number | undefined {
    const times = (this.#times.get(app) ?? []).filter((at) => now - at < this.#window);
    const oldest = times[0];
    if (oldest !== undefined && times.length >= this.#limit) {
      this.#times.set(app, times);
      return wholeSeconds(oldest + this.#window - now);
    }
    times.push(now);
    this.#times.set(app, times);
    return undefined;
  }

  /** Gives back the call taken at `at`, for one that was never made (refused before it left). Only that call's own entry goes, never a later one's. */
  give(app: string, at: number): void {
    const times = this.#times.get(app);
    const index = times?.lastIndexOf(at) ?? -1;
    if (index >= 0) {
      times?.splice(index, 1);
    }
  }

  forget(): void {
    this.#times.clear();
  }
}

/** The whole seconds from `now` to the end of its UTC day. */
export function secondsToDayEnd(now: number): number {
  const day = 86_400_000;
  return wholeSeconds(day - (now % day));
}
