// A home's chat call through the gateway (the home spec, rules 27 to 29): the runtime on the person's computer names the messages, the tools and
// the reply's limits, and this layer adds everything else exactly as it does for a Sylo in the cloud: the model and its fallback for the purpose,
// the provider's routing with zero data retention and no data collection (checked by `assertPrivateRequest` on the object it sends), the key,
// the address and the stream's usage. The answer is OpenRouter's event stream, passed on byte for byte as it comes; its usage is read on the way
// so the call is booked in the account's day as a cloud call is. A person's own model never comes here: it goes from the computer itself.
import { countTypedCommands } from "@sylo/loop/typed-command";
import { type ModelConfig, ModelConfigError, type ModelEnv, readModelConfig } from "./config.ts";
import {
  assertPrivateRequest,
  backgroundRoutingFor,
  type ChatRequestBody,
  DEFAULT_MAX_TOKENS,
  type FetchFn,
  isResponseFormat,
  listedEffort,
  type PrivateChatRequest,
  postChatRequest,
  REASONING_HEADROOM,
  requestChars,
  turnRoutingFor,
} from "./request.ts";
import { lostAttemptUsd, type SpendGuard, unpricedUsd } from "./spend.ts";
import { SseParser } from "./sse.ts";

/** The `router` row's model when the deployment names none, and the row's calls in a UTC day (the home spec, rule 28). */
export const DEFAULT_ROUTER_MODEL = "inception/mercury-3";
export const ROUTER_DAILY_CAP = 2_000;
/** The most reads of the shared news pool one home makes in a day (the home spec, rule 28): far past what a Feed asks, as the pool serves everyone. */
export const POOL_DAILY_CAP = 5_000;

export interface RouterModelEnv {
  /** The `router` row's model; `DEFAULT_ROUTER_MODEL` when absent. */
  readonly SKILL_ROUTER_MODEL_ID?: string;
}

/** What a home asks for (the home spec, rule 27's `turn`, `background` and `router` rows), already checked against its row. */
export interface GatewayChatBody {
  readonly messages: readonly unknown[];
  readonly tools?: readonly unknown[];
  readonly tool_choice?: unknown;
  readonly max_tokens?: number;
  readonly temperature?: number;
  readonly stop?: readonly string[];
  readonly response_format?: unknown;
  readonly reasoning?: { readonly effort: "low" | "medium" | "high" };
}

export type GatewayChatPurpose = "turn" | "background" | "router";

/** The call's answer: the provider's status, its body to pass on, and once it ends, whether the stream ended whole. */
export interface GatewayChatAnswer {
  readonly status: number;
  /** Each chunk of the body as it comes; the promise settles once the body ended, was cut off, or `signal` stopped it. */
  readonly relay: (onChunk: (chunk: Uint8Array) => void) => Promise<{ readonly ok: boolean }>;
}

/** What a gateway call's reply did with the tools its request offered: counts and a provider name only, as `ModelCallReport` carries them. */
export interface GatewayToolUse {
  readonly upstream: string | undefined;
  readonly toolsOffered: number;
  readonly toolCalls: number;
  /** `sylo` command lines the reply wrote as text, on a request that offered tools and got no call back. */
  readonly typedCommands: number;
}

export interface GatewayChat {
  call(body: GatewayChatBody, signal: AbortSignal): Promise<GatewayChatAnswer>;
}

/** The most of an error answer passed on: a provider's error body is a short JSON object. */
const MAX_ERROR_BYTES = 65_536;

/**
 * The gateway's chat for `purpose`, or undefined where the deployment has no model configured. Every call asks `guard` first and books what it
 * cost there after: the usage's cost when the stream reported one, else its tokens at the dear rates, else what was sent and streamed. A request
 * that offered tools is counted when its reply ends and told to `observe`: the calls the reply made and the commands it typed instead, by endpoint.
 */
export function gatewayChatFromEnv(
  env: ModelEnv & RouterModelEnv,
  send: FetchFn = (url, init) => fetch(url, init),
  purpose: GatewayChatPurpose = "turn",
  guard?: SpendGuard,
  observe?: (used: GatewayToolUse) => void,
): GatewayChat | undefined {
  let config: ModelConfig;
  try {
    // A home never brings a person's own model here: the env alone, never `own`.
    config = purpose === "router" ? routerConfig(env) : readModelConfig(withoutOwn(env), purpose);
  } catch (error) {
    if (error instanceof ModelConfigError) {
      return undefined;
    }
    throw error;
  }
  return {
    call: async (body, signal) => {
      // The row takes any object (rule 27), so one that is no response format a provider takes is answered as the provider would, 400, with nothing sent or booked.
      if (body.response_format !== undefined && !isResponseFormat(body.response_format)) {
        return { status: 400, relay: async (onChunk) => refusedFormat(onChunk) };
      }
      if (guard !== undefined && !guard.allows()) {
        throw new GatewayChatRefused();
      }
      const request = gatewayRequest(config, body);
      const response = await postChatRequest(send, config, request, signal);
      if (!response.ok || response.body === null) {
        guard?.record(0, 1);
        return { status: response.status, relay: async (onChunk) => relayError(response, onChunk) };
      }
      const stream = response.body;
      const toolsOffered = Array.isArray(request.tools) ? request.tools.length : 0;
      return {
        status: response.status,
        relay: (onChunk) => relayStream(stream, onChunk, signal, requestChars(request), guard, toolsOffered > 0 ? { toolsOffered, observe } : undefined),
      };
    },
  };
}

/** The account's day or Sparks were used up between the gateway's check and the call: nothing was sent. */
export class GatewayChatRefused extends Error {
  constructor() {
    super("the account's day of paid work is used up");
    this.name = "GatewayChatRefused";
  }
}

/** The deployment's bindings alone: a person's own model, which a `ModelSource` may carry, never comes through the gateway. */
function withoutOwn(env: ModelEnv & RouterModelEnv): ModelEnv {
  const { own: _, ...rest } = env as ModelEnv & { readonly own?: unknown };
  return rest;
}

/** The router's model, through the same endpoint, key and routing as every Sylo model. */
function routerConfig(env: ModelEnv & RouterModelEnv): ModelConfig {
  const model = env.SKILL_ROUTER_MODEL_ID === undefined || env.SKILL_ROUTER_MODEL_ID === "" ? DEFAULT_ROUTER_MODEL : env.SKILL_ROUTER_MODEL_ID;
  const { BACKGROUND_MODEL_ID: _, ...rest } = withoutOwn(env);
  return readModelConfig({ ...rest, MODEL_ID: model }, "turn");
}

/**
 * The request a cloud Sylo would send for this purpose, from what the home named: its model (and a background call's fallback), the routing,
 * the stream and its usage, a reasoning effort and a cap where the home named none. Checked for privacy before it leaves.
 */
export function gatewayRequest(config: ModelConfig, body: GatewayChatBody): PrivateChatRequest {
  const tools = body.tools !== undefined && body.tools.length > 0;
  const routing =
    config.purpose === "background"
      ? { provider: backgroundRoutingFor(config.model, tools), ...(config.fallbackModel === undefined ? {} : { models: [config.model, config.fallbackModel] }) }
      : { provider: turnRoutingFor(config.model, tools) };
  // A default effort the home never named gets the room a cloud call gets (`buildChatRequest`), so its thinking doesn't take the reply's cap.
  const reasoningDefaulted = body.reasoning?.effort === undefined && config.defaultReasoning !== undefined;
  const request = {
    model: config.model,
    messages: body.messages,
    stream: true,
    stream_options: { include_usage: true },
    ...routing,
    // At the level the model lists nearest to the one named, as a cloud call is sent (`listedEffort`).
    reasoning: { effort: listedEffort(config.model, body.reasoning?.effort ?? config.defaultReasoning ?? "none") },
    ...(tools ? { tools: body.tools } : {}),
    ...(body.tool_choice === undefined ? {} : { tool_choice: body.tool_choice }),
    max_tokens: body.max_tokens === undefined ? DEFAULT_MAX_TOKENS : body.max_tokens + (reasoningDefaulted ? REASONING_HEADROOM : 0),
    ...(body.temperature === undefined ? {} : { temperature: body.temperature }),
    ...(body.stop === undefined ? {} : { stop: body.stop }),
    // What the home named for its answer's form rides every role it may name it for (rule 27), as it would for a cloud Sylo; `call` has already refused one that is no format.
    ...(body.response_format === undefined ? {} : { response_format: body.response_format }),
  } as unknown as ChatRequestBody;
  assertPrivateRequest(request);
  return request;
}

function refusedFormat(onChunk: (chunk: Uint8Array) => void): { readonly ok: boolean } {
  onChunk(
    new TextEncoder().encode(
      JSON.stringify({ error: { code: 400, message: "response_format must be text, json_object or a json_schema with a name and a schema" } }),
    ),
  );
  return { ok: true };
}

async function relayError(response: Response, onChunk: (chunk: Uint8Array) => void): Promise<{ readonly ok: boolean }> {
  const text = await response.text().catch(() => "");
  onChunk(new TextEncoder().encode(text.slice(0, MAX_ERROR_BYTES)));
  return { ok: true };
}

/** Passes the stream on chunk by chunk, reading its usage on the way, and books it once it ends however it ends. */
async function relayStream(
  stream: ReadableStream<Uint8Array>,
  onChunk: (chunk: Uint8Array) => void,
  signal: AbortSignal,
  sentChars: number,
  guard: SpendGuard | undefined,
  tools: { readonly toolsOffered: number; readonly observe: ((used: GatewayToolUse) => void) | undefined } | undefined,
): Promise<{ readonly ok: boolean }> {
  const parser = new SseParser();
  const seen: ToolWatch = { upstream: undefined, calls: new Set(), text: "" };
  const decoder = new TextDecoder();
  const usage: { cost?: number; input: number; output: number; seen: boolean } = { input: 0, output: 0, seen: false };
  let outputChars = 0;
  let ended = false;
  const reader = stream.getReader();
  const read = (text: string, final: boolean): void => {
    for (const data of parser.feed(text, final)) {
      if (data === "[DONE]") {
        ended = true;
        continue;
      }
      outputChars += data.length;
      readUsage(data, usage);
      if (tools !== undefined) {
        watchTools(data, seen);
      }
    }
  };
  try {
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) {
        read(decoder.decode(), true);
        break;
      }
      onChunk(value);
      read(decoder.decode(value, { stream: true }), false);
    }
  } catch {
    await reader.cancel().catch(() => undefined);
  } finally {
    guard?.record(bookedUsd(usage, sentChars, outputChars), 1);
    if (tools !== undefined) {
      told(tools, seen);
    }
  }
  return { ok: ended || usage.seen };
}

interface ToolWatch {
  upstream: string | undefined;
  /** The tool calls the reply began, by index (or id where a provider names none). */
  readonly calls: Set<string>;
  text: string;
}

/** The most reply text kept to look for typed commands: a command line is short, and the rest of a long reply is not read. */
const MAX_WATCHED_TEXT = 65_536;

/** A value as a plain object, or an empty one: a provider's chunk is read with no trust in its shape. */
function fieldsOf(value: unknown): Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null ? (value as Readonly<Record<string, unknown>>) : {};
}

/** Reads a chunk of the reply for what it did with the tools: the provider that served it, the tool calls it began, and its words. */
function watchTools(data: string, seen: ToolWatch): void {
  let chunk: unknown;
  try {
    chunk = JSON.parse(data);
  } catch {
    return;
  }
  const { provider, choices } = fieldsOf(chunk);
  seen.upstream ??= typeof provider === "string" ? provider : undefined;
  const delta = fieldsOf(Array.isArray(choices) ? fieldsOf(choices[0]).delta : undefined);
  if (Array.isArray(delta.tool_calls)) {
    for (const call of delta.tool_calls) {
      const { index, id } = fieldsOf(call);
      if (typeof index === "number" || typeof id === "string") {
        seen.calls.add(String(index ?? id));
      }
    }
  }
  if (typeof delta.content === "string" && seen.text.length < MAX_WATCHED_TEXT) {
    seen.text += delta.content;
  }
}

function told(tools: { readonly toolsOffered: number; readonly observe: ((used: GatewayToolUse) => void) | undefined }, seen: ToolWatch): void {
  try {
    tools.observe?.({
      upstream: seen.upstream,
      toolsOffered: tools.toolsOffered,
      toolCalls: seen.calls.size,
      typedCommands: seen.calls.size === 0 ? countTypedCommands(seen.text) : 0,
    });
  } catch {
    // An observer failing must not fail a reply already delivered.
  }
}

function readUsage(data: string, usage: { cost?: number; input: number; output: number; seen: boolean }): void {
  let chunk: unknown;
  try {
    chunk = JSON.parse(data);
  } catch {
    return;
  }
  const raw = typeof chunk === "object" && chunk !== null ? (chunk as { usage?: unknown }).usage : undefined;
  if (typeof raw !== "object" || raw === null) {
    return;
  }
  const fields = raw as { cost?: unknown; prompt_tokens?: unknown; completion_tokens?: unknown };
  usage.seen = true;
  usage.input = typeof fields.prompt_tokens === "number" ? fields.prompt_tokens : 0;
  usage.output = typeof fields.completion_tokens === "number" ? fields.completion_tokens : 0;
  if (typeof fields.cost === "number" && Number.isFinite(fields.cost) && fields.cost >= 0) {
    usage.cost = fields.cost;
  }
}

/** The provider's cost when it said one, its tokens at the dear rates when it said only those, and what was sent and streamed otherwise. */
function bookedUsd(usage: { cost?: number; input: number; output: number; seen: boolean }, sentChars: number, outputChars: number): number {
  if (usage.cost !== undefined) {
    return usage.cost;
  }
  return usage.seen ? unpricedUsd(usage.input, usage.output) : lostAttemptUsd(sentChars, outputChars);
}
