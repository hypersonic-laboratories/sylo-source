// The model your Sylo's turns call inside the Worker.
import type { ActionSpec } from "@sylo/cli/command";
import { newModelEventStream, type StreamFn } from "@sylo/loop/agent-run";
import { modelProblemFrom } from "@sylo/protocol/client/model";
import type { ErrorsEnv } from "./errors.ts";
import { type Log, logEvent, microUsd } from "./log.ts";
import { type ModelConfig, ModelConfigError, type ModelPurpose, type ModelSource, readCheckConfig, readModelConfig } from "./model/config.ts";
import type { AssistantMessage, AssistantMessageEvent, Message } from "./model/contract.ts";
import { alertRefusedCredit } from "./model/credit.ts";
import type { PictureSource } from "./model/pictures.ts";
import type { ProviderPin } from "./model/request.ts";
import type { SpendGuard } from "./model/spend.ts";
import { createModelStreamFn, type ModelCallReport, type ModelLimits, providerSlug } from "./model/stream-fn.ts";
import type { AnswerFailure, LabelAnswer, LabelModel, LabelTurn } from "./note-labels.ts";

/**
 * The model config for `purpose`, or undefined where none is configured. Each builder below takes the purpose of its caller: a person-facing
 * turn is the default, and background work passes "background": the feed does, and the memory sweep, the editor-in-chief and journal summaries are to.
 */
function configured(env: ModelSource, log: Log, purpose: ModelPurpose, alone = false, mayFallBack = false): ModelConfig | undefined {
  try {
    return readModelConfig(env, purpose, alone, mayFallBack);
  } catch (error) {
    if (error instanceof ModelConfigError) {
      log("model.unconfigured", { binding: error.binding });
      return undefined;
    }
    throw error;
  }
}

/** A turn on a config the caller built: the Uncensored model's, which `uncensoredConfig` alone makes. Booked and logged as every turn is. */
export function turnModelOn(
  config: ModelConfig,
  env: ModelSource,
  log: Log = logEvent,
  guard?: SpendGuard,
  pictures?: PictureSource,
  commands?: () => readonly ActionSpec[],
): StreamFn {
  return createModelStreamFn({ config, newStream: newModelEventStream, onCallEnd: ended(env, log), guard, pictures, commands, replies: true });
}

/**
 * The model for one turn, or undefined where none is configured (no key, as in the tests): the person's messages then wait in the queue, and
 * the log names the binding to fix, never its value.
 */
export function turnModel(
  env: ModelSource,
  log: Log = logEvent,
  purpose: ModelPurpose = "turn",
  guard?: SpendGuard,
  pictures?: PictureSource,
  pin?: ProviderPin,
  commands?: () => readonly ActionSpec[],
): StreamFn | undefined {
  // Only a turn (the agent loop answering the person) may fall back to Sylo's model on a failure of the person's own (rule 924); the label and tool
  // models below are background and helper calls, which on the person's key skip quietly instead.
  const config = configured(env, log, purpose, false, purpose === "turn");
  if (config === undefined) {
    return undefined;
  }
  return createModelStreamFn({
    config,
    newStream: newModelEventStream,
    onCallEnd: ended(env, log),
    guard,
    pictures,
    pin,
    commands,
    replies: purpose === "turn",
  });
}

/**
 * The model a filing of an import calls, or undefined where none is configured: one call, the fixed instruction as the system message and
 * the fenced data as the person's, no tools, no thinking, at temperature 0. A reply that ends other than as it should (cut short, failed,
 * stopped) answers no text. Logged and metered as every call is (`model.call`); the reply's words go nowhere but back to the caller. `alone` is the
 * background model by itself, thinking off, with no fallback behind it (`readModelConfig`): for a caller whose threshold was measured on that model.
 * `"reading"` is that model first and the full background route after a call that fails outright (`readingModel`). `limits` are the call's own
 * deadlines where the route's are too short for what it reads (the Journal's day pass streams for minutes), on top of the purpose's.
 */
export function labelModel(
  env: ModelSource,
  log: Log = logEvent,
  purpose: ModelPurpose = "turn",
  guard?: SpendGuard,
  alone: boolean | "reading" = false,
  limits?: Partial<ModelLimits>,
): LabelModel | undefined {
  if (alone === "reading") {
    return readingModel(env, log, guard);
  }
  const config = configured(env, log, purpose, alone);
  if (config === undefined) {
    return undefined;
  }
  const call = thinksThrough(config, log, guard, env, limits);
  return async (request): Promise<LabelAnswer> => answerOf(await call(request));
}

/**
 * A label call on a config that thinks by default, asked once more with thinking off when its reply thought past the whole budget and wrote nothing
 * (`wroteNothing`): thinking counts against `max_tokens`, and at low effort the background model can think longer than any cap a structured answer has
 * (bench, 2026-11-27, DeepSeek v4.1 flash: the weekly tidy's 600 tokens plus headroom were thought through in 456 of 499 calls, and 3,000-token merges in
 * about a third). What thought it all through had no answer; the same request without thinking gives one. A model that refuses thinking off is asked at
 * low by the stream (`needsThinking`), and later calls skip the second try. A config that does not think by default is one call, as before.
 */
function thinksThrough(config: ModelConfig, log: Log, guard: SpendGuard | undefined, env: ModelSource, limits?: Partial<ModelLimits>): LabelCall {
  const call = labelCall(config, log, guard, env, limits);
  if (config.defaultReasoning === undefined) {
    return call;
  }
  const quiet = labelCall(config.withoutThinking(), log, guard, env, limits);
  let refusesNone = false;
  return async (request) => {
    const first = await call(request);
    if (refusesNone || !wroteNothing(first.reply) || request.signal?.aborted === true) {
      return first;
    }
    const second = await quiet(request);
    if (second.thinkingAsked === true) {
      refusesNone = true;
    }
    return { ...second, earlierUsd: (first.earlierUsd ?? 0) + first.reply.usage.cost.total };
  };
}

/** A reply cut at its length limit before it wrote a word or a call: it spent the budget thinking. */
function wroteNothing(reply: AssistantMessage): boolean {
  return reply.stopReason === "length" && !reply.content.some((part) => (part.type === "text" && part.text.trim() !== "") || part.type === "toolCall");
}

/**
 * The model of the second article writer's support call, or undefined where `MEPEDIA_CHECK_MODEL_ID` is not set, the model is not configured, or the
 * person brought their own model (the fallback on or off): their pages go to their own provider alone, so the check runs on their model too. The same
 * one-call shape as `labelModel`, logged and metered as every call is. It reads Sylo's bindings only, never a person's own model.
 */
export function checkModel(env: ModelSource, log: Log = logEvent, guard?: SpendGuard): LabelModel | undefined {
  return mepediaModel(env, "MEPEDIA_CHECK_MODEL_ID", log, guard);
}

/**
 * The model the second article writer writes its pages and Abouts with, or undefined where `MEPEDIA_WRITER_MODEL_ID` is not set, the model is not
 * configured, or the person brought their own model: their pages are written by their own provider alone. Read as `checkModel` is.
 */
export function writerModel(env: ModelSource, log: Log = logEvent, guard?: SpendGuard): LabelModel | undefined {
  return mepediaModel(env, "MEPEDIA_WRITER_MODEL_ID", log, guard);
}

function mepediaModel(
  env: ModelSource,
  binding: "MEPEDIA_CHECK_MODEL_ID" | "MEPEDIA_WRITER_MODEL_ID",
  log: Log,
  guard: SpendGuard | undefined,
): LabelModel | undefined {
  if (env.own !== undefined) {
    return undefined;
  }
  let config: ModelConfig | undefined;
  try {
    config = readCheckConfig(env, binding);
  } catch (error) {
    if (error instanceof ModelConfigError) {
      log("model.unconfigured", { binding: error.binding });
      return undefined;
    }
    throw error;
  }
  if (config === undefined) {
    return undefined;
  }
  const call = labelCall(config, log, guard, env);
  return async (request): Promise<LabelAnswer> => answerOf(await call(request));
}

/**
 * The model that reads for the memory (an import's chunks, the chat sweep): the background model alone with thinking off first, because a dense
 * chunk of one-line facts made it think past the whole output budget and answer nothing, three calls in three. A call that fails outright (the
 * provider is down, or refuses thinking off) is made once more on the full background route, its fallback model behind it at low effort: an outage
 * of the first model then costs a call, not the reading. A reply that was only cut short (`answered`) is no outage and is not asked again here:
 * the caller reads a smaller piece. Without a background model the turn's model answers, as `labelModel` does.
 */
function readingModel(env: ModelSource, log: Log = logEvent, guard?: SpendGuard): LabelModel | undefined {
  const quick = configured(env, log, "background", true);
  if (quick === undefined) {
    return undefined;
  }
  const routes: LabelCall[] = [labelCall(quick, log, guard, env)];
  const full = env.BACKGROUND_MODEL_ID === undefined || env.BACKGROUND_MODEL_ID === "" ? undefined : configured(env, log, "background");
  if (full !== undefined) {
    routes.push(labelCall(full, log, guard, env));
  }
  return async (request): Promise<LabelAnswer> => {
    let earlier: number | undefined;
    for (const [at, route] of routes.entries()) {
      const called = await route(request);
      if (at === routes.length - 1 || called.reply.stopReason !== "error" || request.signal?.aborted === true) {
        return answerOf(called, earlier);
      }
      earlier = (earlier ?? 0) + called.reply.usage.cost.total;
    }
    return { costUsd: earlier ?? 0 };
  };
}

/** A label call's reply, the endpoint that served it as a slug (`ModelCallReport.upstream`) when the call's report named one, and the report of the call that failed. */
interface Called {
  readonly reply: AssistantMessage;
  readonly provider?: string;
  readonly report?: ModelCallReport;
  /** The model would not run with thinking off and the stream asked it again at low (`ModelCallReport.thinkingAsked`). */
  readonly thinkingAsked?: true;
  /** The cost of a call made before this one for the same request, whose reply thought through its budget (`thinksThrough`). */
  readonly earlierUsd?: number;
}

type LabelCall = (request: Parameters<LabelModel>[0]) => Promise<Called>;

function labelCall(config: ModelConfig, log: Log, guard: SpendGuard | undefined, env: ModelSource, limits?: Partial<ModelLimits>): LabelCall {
  // The call's own report names the endpoint that answered, and the reply it describes by its generation id: calls at once on one model do not mix.
  const upstreams = new Map<string, string>();
  // The report of the call that just ended, for the failure a caller reads (`failureOf`). A label call is made on a model of its own for each use, so the
  // call a report describes is the one whose reply is read next; a caller that makes calls at once on one model reads `failure` of none of them.
  let lastReport: ModelCallReport | undefined;
  const stream = createModelStreamFn({
    config,
    newStream: newModelEventStream,
    onCallEnd: (report) => {
      lastReport = report;
      ended(env, log)(report);
      if (report.responseId !== undefined && report.upstream !== undefined) {
        if (upstreams.size >= 64) {
          upstreams.clear();
        }
        upstreams.set(report.responseId, report.upstream);
      }
    },
    guard,
    ...(limits === undefined ? {} : { limits }),
  });
  return async ({ system, user, maxTokens, signal, schema, before }) => {
    const timestamp = Date.now();
    lastReport = undefined;
    const reply = await stream(
      undefined,
      {
        messages: [
          { role: "system", content: system, timestamp },
          ...(before ?? []).map((turn) => turnMessage(turn, timestamp)),
          { role: "user", content: user, timestamp },
        ],
      },
      { maxTokens, temperature: 0, ...(signal === undefined ? {} : { signal }), ...(schema === undefined ? {} : { schema }) },
    ).result();
    const upstream = reply.responseId === undefined ? undefined : upstreams.get(reply.responseId);
    if (reply.responseId !== undefined) {
      upstreams.delete(reply.responseId);
    }
    return calledOf(reply, upstream === undefined ? "" : providerSlug(upstream), lastReport);
  };
}

/** What a label call came to: its reply, the endpoint that served it as a slug, the report of a call that failed, and whether the stream asked the model again at low. */
function calledOf(reply: AssistantMessage, slug: string, last: ModelCallReport | undefined): Called {
  const report = failedReport(reply.stopReason, last);
  return {
    reply,
    ...(slug === "" ? {} : { provider: slug }),
    ...(report === undefined ? {} : { report }),
    ...(last?.thinkingAsked === true ? { thinkingAsked: true as const } : {}),
  };
}

/** The model layer's report of the call, only for a reply that ended in a failure: a reply that ended as it should needs no reason. */
function failedReport(stopReason: string, report: ModelCallReport | undefined): ModelCallReport | undefined {
  return stopReason === "stop" || stopReason === "length" || stopReason === "toolUse" ? undefined : report;
}

/** One earlier turn of a conversation as the transcript carries it: text only, as a person or the model said it. */
function turnMessage(turn: LabelTurn, timestamp: number): Message {
  if (turn.role === "user") {
    return { role: "user", content: turn.content, timestamp };
  }
  return {
    role: "assistant",
    content: [{ type: "text", text: turn.content }],
    api: "",
    provider: "",
    model: "",
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: "stop",
    timestamp,
  };
}

/** Why a reply that was no answer was none, in codes: from the call's report and the reply's content-free stop reason, never from the provider's words. */
function failureOf(reply: AssistantMessage, report: ModelCallReport | undefined): AnswerFailure {
  const problem = modelProblemFrom(reply.rawStopReason);
  const code = report?.errorCode ?? (reply.stopReason === "aborted" ? "aborted" : "request");
  return {
    code,
    ...(report?.status === undefined ? {} : { status: report.status }),
    ...(problem === undefined ? {} : { problem }),
    ...(reply.rawStopReason === "content_filter" ? { refusedContent: true as const } : {}),
  };
}

/** What a reply comes to for a caller: its text if it ended as it should, `answered` if it was cut off, nothing for a failure; `earlier` is the cost of a failed try before it, which made the answer two requests. */
function answerOf({ reply, provider, report, earlierUsd }: Called, earlier?: number): LabelAnswer {
  const costUsd = reply.usage.cost.total + (earlier ?? 0) + (earlierUsd ?? 0);
  const made = 1 + (earlier === undefined ? 0 : 1) + (earlierUsd === undefined ? 0 : 1);
  const calls = { ...(made === 1 ? {} : { calls: made }), ...(provider === undefined ? {} : { provider }) };
  if (reply.stopReason === "length" || reply.stopReason === "toolUse") {
    // What a reply cut at its limit had written is kept apart from `text` (which only a reply that ended as it should has), for a caller that can
    // read the part that is whole: the sweep reads the ops that closed.
    const partial = reply.stopReason === "length" ? reply.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("") : "";
    return { costUsd, answered: true, ...(partial === "" ? {} : { partial }), ...calls };
  }
  if (reply.stopReason !== "stop") {
    return { costUsd, ...calls, failure: failureOf(reply, report) };
  }
  return { text: reply.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join(""), costUsd, ...calls };
}

/** One turn of a phone call: the call's own transcript in, the reply's events out as they stream, and the whole reply at the end. */
export type CallModel = (
  messages: readonly Message[],
  options: { readonly maxTokens: number; readonly signal: AbortSignal },
) => AsyncIterable<AssistantMessageEvent> & { result(): Promise<AssistantMessage> };

/**
 * The model a phone call's turns call, or undefined where none is configured: the turn model, streamed, so the callee hears the first words as
 * they come. Logged and metered as every call is (`model.call`) and booked against the account's day through `guard`; the call's prompt and its
 * tools ride in the transcript's system message.
 */
export function callModel(env: ModelSource, log: Log, guard: SpendGuard): CallModel | undefined {
  const config = configured(env, log, "turn");
  return config === undefined ? undefined : callModelOn(config, env, log, guard);
}

/** `callModel` on a config the caller made (the Uncensored model's, from its boundary): the same stream, logging and booking. */
export function callModelOn(config: ModelConfig, env: ModelSource, log: Log, guard: SpendGuard): CallModel {
  const stream = createModelStreamFn({ config, newStream: newModelEventStream, onCallEnd: ended(env, log), guard });
  return (messages, { maxTokens, signal }) => stream(undefined, { messages }, { maxTokens, temperature: 0.4, signal });
}

/** One call of the model with tools: the transcript so far in, its next reply out. It never throws for a failed call: `stopReason` says so. */
export type ToolModel = (
  messages: readonly Message[],
  options: {
    readonly maxTokens: number;
    readonly signal?: AbortSignal;
    /**
     * The second try of a call that failed or came back unreadable: it runs on the same model again, in a larger room, with the provider that
     * served the first try left out. (The background fallback model hit the planner's cap in six of ten calls, so a retry does not go there.)
     */
    readonly retry?: true;
    /** Told the reply's text so far each time it grows, while the call is still going: the feed's planner starts a topic before its plan ends. */
    readonly onText?: (text: string) => void;
  },
) => Promise<AssistantMessage>;

/**
 * The model the feed's reader calls, or undefined where none is configured: the transcript carries its own system message and tool
 * declarations (`toolsAdded`), the reply may call them, and the caller runs them. Logged and metered as every call is (`model.call`) and booked against the account's day through
 * `guard`. `alone` is the ideas round's: the background model alone, thinking off (`readModelConfig`).
 */
export function toolModel(env: ModelSource, log: Log = logEvent, purpose: ModelPurpose = "turn", guard?: SpendGuard, alone = false): ToolModel | undefined {
  const config = configured(env, log, purpose, alone);
  if (config === undefined) {
    return undefined;
  }
  // The provider that last served the model's own call, so a retry can leave it out.
  let lastUpstream: string | undefined;
  // A model that refuses thinking off (400, "reasoning is mandatory") is asked again at low effort, once, and then every later call goes straight to low.
  let needsThinking = false;
  const stream = createModelStreamFn({
    config,
    newStream: newModelEventStream,
    guard,
    onCallEnd: (report) => {
      ended(env, log)(report);
      lastUpstream = report.upstream;
      // The stream already asked again at low once: later calls of this model go straight to low.
      if (alone && report.thinkingAsked === true) {
        needsThinking = true;
      }
    },
  });
  return async (messages, { maxTokens, signal, retry, onText }) => {
    const skip = retry === true && lastUpstream !== undefined ? providerSlug(lastUpstream) : "";
    const options = {
      maxTokens,
      temperature: 0.4,
      ...(signal === undefined ? {} : { signal }),
      ...(skip === "" ? {} : { avoid: [skip] }),
      ...(onText === undefined ? {} : { onText }),
    };
    const first = await stream(undefined, { messages }, needsThinking ? { ...options, reasoning: "low" } : options).result();
    if (!alone || needsThinking || !requiresThinking(first)) {
      return first;
    }
    needsThinking = true;
    return stream(undefined, { messages }, { ...options, reasoning: "low" }).result();
  };
}

/** Whether a call failed because the model will not run with thinking off: a 400 whose text says reasoning is mandatory or cannot be disabled. */
function requiresThinking(reply: AssistantMessage): boolean {
  const text = reply.errorMessage ?? "";
  return (
    reply.stopReason === "error" &&
    text.includes("HTTP 400") &&
    /reasoning[^.]*(mandatory|required|cannot be disabled|can't be disabled|not optional)/iu.test(text)
  );
}

/**
 * What happens when a call ends: it is logged, and a call made with the person's own key tells their Sylo whose model answered and why theirs did not
 * (`OwnModel.onOutcome`), which keeps the choice's status line true.
 */
function ended(env: ModelSource, log: Log): (report: ModelCallReport) => void {
  return (report) => {
    logModelCall(report, log);
    // Sylo's model account was refused payment: the error tracker hears of it once an hour, from here so that a deployment with no cron hears too.
    if (report.creditRefused === true) {
      try {
        // The object's env is the Worker's whole env, which carries the tracker's binding; `ModelSource` types only what the model reads.
        alertRefusedCredit(env as ErrorsEnv, Date.now());
      } catch {
        // The reply is delivered; the alert failing can't change it.
      }
    }
    if (report.own !== undefined) {
      try {
        env.own?.onOutcome?.(report.own);
      } catch {
        // The reply is delivered; a failing observer can't change it.
      }
    }
  };
}

export function logModelCall(report: ModelCallReport, log: Log): void {
  // A reply that wrote commands as text where a tool call belonged runs nothing, and the person is told "on it." It is its own event so a rate of them
  // by `upstream` shows a regression (an endpoint that loses tool calls) without reading every call; `request.ts` lists the ones skipped.
  // A background call asks again without that endpoint: the event names the endpoint that typed them (`upstream`), `retried: true`, the endpoint
  // that answered next and whether that answer called the tool. The reply the report itself describes is the last one.
  if (report.typedRetry !== undefined) {
    log("model.typed_commands", {
      purpose: report.purpose,
      upstream: report.typedRetry.upstream,
      commands: report.typedRetry.commands,
      tools_offered: report.toolsOffered,
      retried: true,
      retry_upstream: report.upstream,
      recovered: report.toolCalls > 0,
    });
  }
  if (report.typedCommands > 0) {
    log("model.typed_commands", {
      purpose: report.purpose,
      upstream: report.upstream,
      commands: report.typedCommands,
      tools_offered: report.toolsOffered,
      retried: false,
    });
  }
  log("model.call", {
    purpose: report.purpose,
    outcome: report.outcome,
    stop_reason: report.stopReason,
    error_code: report.errorCode,
    status: report.status,
    attempts: report.attempts,
    duration_ms: report.durationMs,
    upstream: report.upstream,
    input_tokens: report.usage.input,
    output_tokens: report.usage.output,
    cache_read_tokens: report.usage.cacheRead,
    cost_micro_usd: microUsd(report.usage.cost.total),
    ...(report.own === undefined ? {} : { own_provider: report.own.provider, own_problem: report.own.problem, own_fell_back: report.own.fellBack }),
    // Whose words the reply holds, on every call, and 16th at the latest: the person's record keeps the first 16 fields, so a call there with no mark is an older edge's.
    answered_by: report.answeredBy,
    reasoning_tokens: report.usage.reasoning,
    // After the cost, so the person's record (which keeps the first 16 fields) keeps what it kept before.
    tools_offered: report.toolsOffered,
    tool_calls: report.toolCalls,
    ...(report.markup === undefined ? {} : { markup: report.markup }),
    ...(report.markupAsked === true ? { markup_asked: true } : {}),
    ...(report.wentOn === true ? { went_on: true } : {}),
    // How long the model took to begin, and with what (thinking, text or tool): absent for a call no delta came from.
    ...(report.firstDeltaMs === undefined ? {} : { first_delta_ms: report.firstDeltaMs, first_delta: report.firstDelta }),
    // When the first words came, past the first delta by the model's thinking.
    ...(report.firstTextMs === undefined ? {} : { first_text_ms: report.firstTextMs }),
    ...(report.schemaDropped === true ? { schema_dropped: true } : {}),
    // The prompt cache's share read, here; its cause is its own event below, which the record's 16-field cap would not reach from this one.
    ...(report.cache === undefined ? {} : { cache_hit_pct: report.cache.hit }),
    // Past what the record keeps when the rest is there: a typed command has its own event above, and the record has the cost in millionths.
    typed_commands: report.typedCommands,
    cost_usd: report.usage.cost.total,
    // A turn's second route answered because the first refused it: the model that did, a model id. After the rest, so the person's record keeps what it kept before.
    ...(report.fellBack === true ? { fell_back: true, model: report.model } : {}),
    ...(report.creditRefused === true ? { credit_refused: true } : {}),
    // The thinking effort the request was sent at and which of the loop's calls it was (a code each): after every field above, so the person's record keeps what it kept.
    ...(report.effort === undefined ? {} : { effort: report.effort }),
    ...(report.kind === undefined ? {} : { call_kind: report.kind }),
  });
  logCacheCause(report, log);
}

/**
 * The prompt cache's cause for a call, as an event of its own (a `model.call` fills the record's 16 fields before the cache's). Only a call that missed
 * for a reason worth reading: a part of the request changed from the series' last call, or the same prompt went to another endpoint. A call that only
 * grew on the same endpoint adds no row. `pinned` says where the call's first endpoint came from (`own`, `seed` or `none`). Codes and whole numbers only, never a part's text.
 */
function logCacheCause(report: ModelCallReport, log: Log): void {
  const cache = report.cache;
  // `changed` is "first" for a series' first call (nothing before it) and "none" for a request that only grew: neither names a cause. A first call that was sent
  // to the endpoint the person's tasks were last served by (`pinned: "seed"`) is logged all the same: what it read of the shared head says whether the seed holds.
  const seededFirst = cache?.changed === "first" && cache.pinned === "seed";
  if (cache === undefined || (!seededFirst && (cache.changed === "first" || cache.changed === "none") && cache.sameEndpoint !== false)) {
    return;
  }
  log("model.cache", {
    purpose: report.purpose,
    upstream: report.upstream,
    input_tokens: report.usage.input,
    cache_read_tokens: report.usage.cacheRead,
    cache_hit_pct: cache.hit,
    cache_stable_pct: cache.stable,
    cache_changed: cache.changed,
    cache_same_endpoint: cache.sameEndpoint,
    cache_gap_s: cache.gapSeconds,
    pinned: cache.pinned,
  });
}
