import type { ResponseSchema } from "@sylo/loop/ask-readable";
import { untilAborted } from "./abort.ts";
import type { CacheWatch } from "./cache-trace.ts";
import type { ModelConfig, OwnLink } from "./config.ts";
import type {
  AssistantMessage,
  ImageContent,
  Message,
  ModelStreamOptions,
  SystemMessage,
  TextContent,
  ThinkingLevel,
  Tool,
  ToolCall,
  ToolResultMessage,
  Transcript,
  UserMessage,
} from "./contract.ts";
import { carriesPictures } from "./pictures.ts";
import { shapeRequest } from "./providers.ts";
import { isPilotContract, openUncensoredBody } from "./uncensored.ts";
import { contractFor } from "./zdr-contracts.ts";

/**
 * OpenRouter's provider routing on every request: only endpoints that neither keep prompts (`zdr`) nor collect them (`data_collection`).
 * OpenRouter fails the request rather than route around them. The types below pin these values; `assertPrivateRequest` checks them again.
 */
export const PRIVACY_ROUTING = Object.freeze({ data_collection: "deny", zdr: true } as const);

/**
 * A turn that carries tools: the same two guarantees, plus only endpoints that honour every parameter sent. Without it OpenRouter may serve a
 * tool-using turn from a zero-retention endpoint that doesn't list `tools`, which drops the tools and answers in plain text. A turn with no
 * tools keeps the plain routing, so a model with a small endpoint pool isn't narrowed for nothing.
 */
export const TOOL_TURN_ROUTING = Object.freeze({ ...PRIVACY_ROUTING, require_parameters: true } as const);

/**
 * A background call's routing: the same two guarantees as every request, plus only endpoints that honour every parameter sent (so a tool call
 * is never silently served by an endpoint that ignores tools) and the endpoints that answer first, those that stream at 100 tokens a second or
 * more ahead of the rest. `sort: "price"` put a call on the cheapest endpoint, which on the zero-retention list is the slowest (5 to 40 tokens
 * a second): a two-thousand-token plan took over 90 s, longer than any caller waits. `sort`, `preferred_min_throughput` and `require_parameters`
 * only narrow or order what `zdr` already allows; they can't widen it.
 */
export const BACKGROUND_ROUTING = Object.freeze({ ...PRIVACY_ROUTING, require_parameters: true, sort: "latency", preferred_min_throughput: 100 } as const);

/**
 * What a turn that starts fast (`BuildOptions.fast`: a lab run's call) asks of the endpoints Sylo's own model is routed to, softly: 50 tokens a second or more. The router moves endpoints under it to the
 * end of its list and never leaves one out, so nothing a turn could reach before is out of its reach. A turn was routed with no word about speed at all,
 * so the router's own spread could hand a waiting person one of the cheapest zero-retention endpoints, which stream at 5 to 40 tokens a second
 * (`BACKGROUND_ROUTING`). Under a background call's 100 and with no `sort`: a sort sends every turn to the one fastest endpoint, which costs about twice as
 * much, and the floor only has to clear the slow band. The endpoint that served the conversation last is still named first (`order`), where its cached
 * prompt is; if the router ever puts the floor above that, the turn is served by a faster endpoint, which becomes the conversation's endpoint from then on.
 */
export const TURN_MIN_THROUGHPUT = 50;

/** A background request's routing, with the endpoints that stalled earlier in the same call left out (provider slugs, as OpenRouter names them). */
export type BackgroundRouting = typeof BACKGROUND_ROUTING & { readonly ignore?: readonly string[]; readonly order?: readonly string[] };

/**
 * A tool turn's routing with the endpoints to leave out (provider slugs, as OpenRouter names them), and the one to try first (`order`): the endpoint
 * that served the conversation last. OpenRouter then goes to another endpoint only if that one cannot take the request, so a conversation stays where
 * the cache of its prompt and history is, and still fails over.
 */
export type ToolTurnRouting = typeof TOOL_TURN_ROUTING & TurnRoutingChoices;

/** A turn's routing without tools, with the endpoints to leave out and the one to try first, as a tool turn's has (`turnRoutingFor`). */
export type PlainRouting = typeof PRIVACY_ROUTING & TurnRoutingChoices;

/** What a turn's routing may add to the guarantees: endpoints to leave out, the one to try first, and on Sylo's own model the pace it prefers (`TURN_MIN_THROUGHPUT`). */
interface TurnRoutingChoices {
  readonly ignore?: readonly string[];
  readonly order?: readonly string[];
  readonly preferred_min_throughput?: number;
}

export type ProviderRouting = PlainRouting | ToolTurnRouting | BackgroundRouting;

/**
 * Endpoints that list `tools` (so `require_parameters` lets them through) and still lose the tool call, by the models they do it for. Measured
 * 2026-11-01 with the turn's real system prompt and `sylo` tool, the routine and reminder sentences of the evals, zero-retention and
 * `require_parameters` set, tool calls out of 20 per endpoint pinned in turn (`only`), effort low, `deepseek/deepseek-v4.1-flash-1017`:
 * OpenInference 3, and 20 of 20 on each of the other 32 endpoints that answered (Ionstream, DeepInfra, Fireworks, Together, Novita, Nebius, Cohere, Wafer,
 * Relace and Sail Research among them; Fireworks spot answered every call with an error). The 17 others from OpenInference were `sylo ...` lines typed as text,
 * which the loop strips, so the person got "on it." and nothing was done. It is the endpoint and the model together, not quantization (Relace, Sail
 * Research and Wafer are fp4 and call the tool every time) and not the provider (OpenInference serves `z-ai/glm-5.3-flash` 20 of 20), and
 * `deepseek/deepseek-v4.1-flash` does it too (2 of 20). OpenRouter routed all traffic to it for stretches, so this was seen in production's own routing.
 * Seed data, not the mechanism: a reply that offered tools and typed commands is retried once without the endpoint that served it (a background call
 * in the model layer, a turn by the loop passing `avoid`), so the next endpoint to do this heals itself and only shows in the `model.typed_commands`
 * log. A pair here spares the first bad reply on an endpoint already measured; add one when that log names an endpoint, with the count that shows it.
 */
const DROPS_TOOL_CALLS: readonly { readonly model: RegExp; readonly endpoints: readonly string[] }[] = Object.freeze([
  Object.freeze({ model: /^deepseek\/deepseek-v4\.1-flash(?:-\d+)?$/u, endpoints: Object.freeze(["open-inference"]) }),
]);

/**
 * Endpoints that answer a background call for `model` with an empty result: well-formed JSON in the schema asked for, holding nothing, whatever the request
 * says. Measured 2026-11-26 with the memory sweep's real request (lab's stored voice, one conversation of a long-term-memory question set's histories at a
 * time, each with facts the person stated, zero-retention and `require_parameters` set, effort none, `deepseek/deepseek-v4.1-flash-1017`), ten conversations
 * pinned to each in turn (`order`, no fallbacks): Wafer answered `{"ops":[{"op":"none"}]}` ten times of ten, with its prompt cache warm and cold, while the
 * endpoints the router chose with Wafer left out kept 36 facts and answered none for no conversation. A short request with a short instruction is answered
 * right there, so it is the endpoint with the long instruction. Under `BACKGROUND_ROUTING`'s `sort: "latency"` an endpoint that answers in 11 tokens is the
 * fastest, and the router sent nearly every background call to it for stretches: a local bench saw every deep import in such a stretch keep no fact at all,
 * with no error, no retry and nothing in the log but the `upstream` and the output tokens. Left out of every background call of the model, not only those
 * with a schema, since a call without one may be read the same way and the pool loses one endpoint of many.
 */
const EMPTY_BACKGROUND_ANSWERS: readonly { readonly model: RegExp; readonly endpoints: readonly string[] }[] = Object.freeze([
  Object.freeze({ model: /^deepseek\/deepseek-v4\.1-flash(?:-\d+)?$/u, endpoints: Object.freeze(["wafer"]) }),
]);

/** The endpoints every background call for `model` leaves out: those measured to answer it with nothing (`EMPTY_BACKGROUND_ANSWERS`). */
export function backgroundEndpointsToSkip(model: string): readonly string[] {
  return EMPTY_BACKGROUND_ANSWERS.filter((entry) => entry.model.test(model)).flatMap((entry) => entry.endpoints);
}

/** The endpoints a request that carries tools leaves out for `model`: those measured to drop its tool calls, then `avoid` (the stalled ones), at most `MAX_IGNORED`. */
export function toolEndpointsToSkip(model: string, avoid: readonly string[] = []): readonly string[] {
  const dropping = DROPS_TOOL_CALLS.filter((entry) => entry.model.test(model)).flatMap((entry) => entry.endpoints);
  return [...new Set([...dropping, ...avoid])].slice(0, MAX_IGNORED);
}

/** The routing with its skip list, the one place the list is made: no repeats and at most `MAX_IGNORED`, earliest first, so a long list can never fail the call. */
function skipping<R extends object>(routing: R, skip: readonly string[]): R | (R & { readonly ignore: readonly string[] }) {
  const ignore = [...new Set(skip)].slice(0, MAX_IGNORED);
  return ignore.length === 0 ? routing : { ...routing, ignore };
}

/**
 * A turn's routing for `model`: the plain one without tools, and with them the requirement plus the endpoints measured to drop that model's tool
 * calls and the ones the caller names in `avoid` (an endpoint whose last reply typed commands, for the loop's re-ask of a turn). With or without tools,
 * `prefer` (where the series was last served) is the endpoint to try first, unless it is one to leave out or not a slug.
 */
export function turnRoutingFor(model: string, withTools: boolean, avoid: readonly string[] = [], prefer?: string): ProviderRouting {
  const skip = withTools ? toolEndpointsToSkip(model, avoid) : avoid;
  const routing = skipping(withTools ? TOOL_TURN_ROUTING : PRIVACY_ROUTING, skip);
  return prefer === undefined || skip.includes(prefer) || !PROVIDER_SLUG.test(prefer) ? routing : { ...routing, order: [prefer] };
}

/** The routing of a turn that starts fast on Sylo's own model: `turnRoutingFor`, and the pace it prefers of an endpoint (`TURN_MIN_THROUGHPUT`). Every other turn, and a person's own key, is routed without it. */
export function syloTurnRoutingFor(model: string, withTools: boolean, avoid: readonly string[] = [], prefer?: string): ProviderRouting {
  return { ...turnRoutingFor(model, withTools, avoid, prefer), preferred_min_throughput: TURN_MIN_THROUGHPUT };
}

/**
 * The endpoint a conversation was last served by, which its next request asks for first (`ToolTurnRouting.order`): the same endpoint holds the
 * prompt and history already read, where another reads them again at full price. Kept by the caller, from one call to the next.
 */
export interface ProviderPin {
  get(): string | undefined;
  set(slug: string): void;
  /** Lets go of `slug` if it is the one held: it stalled, and the next call should not be sent back to it. A series' pin need not have one. */
  leave?(slug: string): void;
  /** What the series' calls sent last (`cache-trace.ts`): a conversation's turns, one task's steps. A pin without one reports each call as the first. */
  readonly watch?: CacheWatch;
}

/**
 * A background call's routing for `model`, leaving out those measured to answer it with nothing (`backgroundEndpointsToSkip`), the endpoints that stalled
 * (`avoid`) and, when it carries tools, those measured to drop its tool calls.
 */
export function backgroundRoutingFor(model: string, withTools: boolean, avoid: readonly string[] = [], prefer?: string): BackgroundRouting {
  const skip = [...backgroundEndpointsToSkip(model), ...(withTools ? toolEndpointsToSkip(model, avoid) : avoid)];
  const routing = skipping(BACKGROUND_ROUTING, skip);
  // a call asked again goes to the endpoint that wrote the first reply, which holds the prompt it read, unless that endpoint is one to leave out
  return prefer === undefined || skip.includes(prefer) || !PROVIDER_SLUG.test(prefer) ? routing : { ...routing, order: [prefer] };
}

/** The tokens added to a caller's cap when it gets a default reasoning effort it never asked for: thinking counts against `max_tokens`. */
export const REASONING_HEADROOM = 1024;

export type ReasoningEffort = ThinkingLevel | "none";

/**
 * The thinking levels each model lists, by model id: OpenRouter's model list (`GET /api/v1/models`, `reasoning.supported_efforts`), read 2026-12-03.
 * DeepSeek V4.1 Flash lists none, low, high and max, and no medium (which lab's chat turns ask for); a zero-retention probe the same day (66 calls) gave the same
 * thinking at low, medium and high, and only none changed anything. Claude Haiku 5.5 lists every level but minimal and follows them. gpt-oss-120b lists low,
 * medium and high, and its thinking can't be turned off (a request at none is refused with a 400). A model not here is sent the level as asked.
 */
const LISTED_EFFORTS: readonly { readonly model: RegExp; readonly efforts: readonly ReasoningEffort[] }[] = Object.freeze([
  Object.freeze({ model: /^deepseek\/deepseek-v4\.1-flash(?:-\d+)?$/u, efforts: Object.freeze(["none", "low", "high", "max"] as const) }),
  Object.freeze({ model: /^anthropic\/claude-haiku-5\.5$/u, efforts: Object.freeze(["none", "low", "medium", "high", "xhigh", "max"] as const) }),
  Object.freeze({ model: /^openai\/gpt-oss-120b$/u, efforts: Object.freeze(["low", "medium", "high"] as const) }),
]);

/** The levels from least thinking to most: what "nearest" is measured on. */
const EFFORT_ORDER: readonly ReasoningEffort[] = Object.freeze(["none", "minimal", "low", "medium", "high", "xhigh", "max"]);

/**
 * The level `model` is sent for `asked`: as asked when the model lists it or is not measured (`LISTED_EFFORTS`), else the listed level nearest to it, the
 * lower of two as near (it costs less, and DeepSeek's measured levels think alike). A level that asks for thinking never becomes none: minimal goes up to low.
 */
export function listedEffort(model: string, asked: ReasoningEffort): ReasoningEffort {
  const listed = LISTED_EFFORTS.find((entry) => entry.model.test(model))?.efforts;
  if (listed === undefined || listed.includes(asked)) {
    return asked;
  }
  const at = EFFORT_ORDER.indexOf(asked);
  const rank = (effort: ReasoningEffort): number => EFFORT_ORDER.indexOf(effort);
  const options = listed.filter((effort) => asked === "none" || effort !== "none");
  const [nearest] = [...options].sort((a, b) => Math.abs(rank(a) - at) - Math.abs(rank(b) - at) || rank(a) - rank(b));
  return nearest ?? asked;
}

export type WireContentPart = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };

export interface WireToolCall {
  readonly id: string;
  readonly type: "function";
  readonly function: { readonly name: string; readonly arguments: string };
}

export interface WireAssistantMessage {
  readonly role: "assistant";
  readonly content: string | null;
  readonly tool_calls?: readonly WireToolCall[];
  readonly reasoning?: string;
  readonly reasoning_content?: string;
  readonly reasoning_details?: readonly unknown[];
}

export type WireMessage =
  | { readonly role: "system"; readonly content: string }
  | { readonly role: "user"; readonly content: string | readonly WireContentPart[] }
  | WireAssistantMessage
  | { readonly role: "tool"; readonly tool_call_id: string; readonly content: string };

export interface WireTool {
  readonly type: "function";
  readonly function: { readonly name: string; readonly description: string; readonly parameters: unknown };
}

/** The wire form of a `ResponseSchema`: structured output, strict. */
export interface ResponseFormat {
  readonly type: "json_schema";
  readonly json_schema: { readonly name: string; readonly strict: true; readonly schema: Readonly<Record<string, unknown>> };
}

const SCHEMA_NAME = /^[A-Za-z0-9_-]{1,64}$/u;
/** The most a schema may weigh on the wire: they are constants beside their readers, a few kilobytes, and a request never carries a person's words in one. */
const MAX_SCHEMA_CHARS = 16_000;

/** A schema as the request carries it. The schema's words are a constant of the code; nothing of a person's is ever written into one. */
export function responseFormatOf(schema: ResponseSchema): ResponseFormat {
  return { type: "json_schema", json_schema: { name: schema.name, strict: true, schema: schema.schema } };
}

/** An OpenRouter chat completions request. It can't carry a user or session id, which would let OpenRouter link one person's requests. */
export interface ChatRequestBody {
  readonly model: string;
  readonly messages: readonly WireMessage[];
  readonly stream: true;
  readonly stream_options: { readonly include_usage: true };
  readonly provider: ProviderRouting;
  /** Background only: the model and its fallback, which OpenRouter tries in order under the one `provider` block. */
  readonly models?: readonly string[];
  readonly reasoning: { readonly effort: ReasoningEffort };
  readonly tools?: readonly WireTool[];
  readonly tool_choice?: "auto" | "none";
  readonly max_tokens?: number;
  readonly temperature?: number;
  /** Sylo's own background call carries its schema in the strict form (`buildChatRequest`); a home's call carries the format it named (`HomeResponseFormat`). */
  readonly response_format?: ResponseFormat | HomeResponseFormat;
  readonly user?: never;
  readonly session_id?: never;
}

declare const privacyChecked: unique symbol;

/** A request that passed `assertPrivateRequest`. Only this type reaches `fetch`. */
export type PrivateChatRequest = ChatRequestBody & { readonly [privacyChecked]: true };

/** A request is missing the privacy options or carries an identifier. Never sent. */
export class PrivacyOptionsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PrivacyOptionsError";
  }
}

/** A provider named in `provider.ignore`: what OpenRouter calls a slug, at most this many of them. */
const PROVIDER_SLUG = /^[a-z0-9-]{1,64}$/u;
const MAX_IGNORED = 8;

const FORBIDDEN_FIELDS = Object.freeze(["user", "session_id", "metadata"] as const);

function assertToolsRequireSupport(body: ChatRequestBody, routing: object): void {
  const carriesTools = "tools" in body && Array.isArray(body.tools) && body.tools.length > 0;
  if (carriesTools && !("require_parameters" in routing && routing.require_parameters === true)) {
    throw new PrivacyOptionsError("the request carries tools but doesn't require endpoints that support them");
  }
}

/** What a home may name (the home spec, rule 27: `response_format`, an object): a text, a JSON object, or a schema with a name, whatever its strictness. */
export type HomeResponseFormat =
  | { readonly type: "text" | "json_object" }
  | {
      readonly type: "json_schema";
      readonly json_schema: {
        readonly name: string;
        readonly description?: string;
        readonly strict?: boolean;
        readonly schema: Readonly<Record<string, unknown>>;
      };
    };

function isPlainObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Whether `value` has no member but those named. */
function onlyMembers(value: Readonly<Record<string, unknown>>, names: readonly string[]): boolean {
  return Object.keys(value).every((name) => names.includes(name));
}

/**
 * Whether `format` is one of the three response formats a provider takes (`text`, `json_object`, `json_schema`) in a form the code can stand behind: no
 * member but the format's own, a safe schema name, a schema that is an object, and a size the code set. The one test both the privacy check and the
 * home gateway use, so a format the gateway takes is a format the check passes, and one it does not take is refused before any request is built.
 */
export function isResponseFormat(format: unknown): format is HomeResponseFormat {
  if (!isPlainObject(format) || JSON.stringify(format).length > MAX_SCHEMA_CHARS) {
    return false;
  }
  if (format.type === "text" || format.type === "json_object") {
    return onlyMembers(format, ["type"]);
  }
  if (format.type !== "json_schema" || !onlyMembers(format, ["type", "json_schema"])) {
    return false;
  }
  const inner = format.json_schema;
  return (
    isPlainObject(inner) &&
    onlyMembers(inner, ["name", "description", "strict", "schema"]) &&
    typeof inner.name === "string" &&
    SCHEMA_NAME.test(inner.name) &&
    (inner.description === undefined || typeof inner.description === "string") &&
    (inner.strict === undefined || typeof inner.strict === "boolean") &&
    isPlainObject(inner.schema)
  );
}

/**
 * A response format is data the provider reads, never a routing or privacy field, so it may ride any request in one of the three known forms. Sylo's
 * own background calls always carry the strict one (`buildChatRequest` is the only place that adds it); a home names its own (`gatewayRequest`).
 */
function assertResponseFormat(body: ChatRequestBody): void {
  if (!("response_format" in body) || body.response_format === undefined) {
    return;
  }
  if (!isResponseFormat(body.response_format)) {
    throw new PrivacyOptionsError("the request's response format is malformed");
  }
}

/** The skip list and the order of a request's routing are provider slugs, and few. */
function assertRoutingLists(routing: object): void {
  if (
    "ignore" in routing &&
    (!Array.isArray(routing.ignore) || routing.ignore.length > MAX_IGNORED || !routing.ignore.every((id) => typeof id === "string" && PROVIDER_SLUG.test(id)))
  ) {
    throw new PrivacyOptionsError("the request's provider skip list is malformed");
  }
  if (
    "order" in routing &&
    (!Array.isArray(routing.order) || routing.order.length > 1 || !routing.order.every((id) => typeof id === "string" && PROVIDER_SLUG.test(id)))
  ) {
    throw new PrivacyOptionsError("the request's provider order is malformed");
  }
}

/** The runtime half of the guarantee: types can be cast around, so the exact object about to be sent is checked too. */
export function assertPrivateRequest(body: ChatRequestBody): asserts body is PrivateChatRequest {
  const routing: unknown = body.provider;
  if (typeof routing !== "object" || routing === null || !("data_collection" in routing) || !("zdr" in routing)) {
    throw new PrivacyOptionsError("the request has no provider routing");
  }
  if (routing.data_collection !== "deny" || routing.zdr !== true) {
    throw new PrivacyOptionsError("the request allows data collection or retention");
  }
  assertRoutingLists(routing);
  if ("models" in body && (!Array.isArray(body.models) || body.models.length === 0 || !body.models.every((id) => typeof id === "string"))) {
    throw new PrivacyOptionsError("the request's model list is malformed");
  }
  assertToolsRequireSupport(body, routing);
  assertResponseFormat(body);
  for (const field of FORBIDDEN_FIELDS) {
    if (field in body) {
      throw new PrivacyOptionsError(`the request carries \`${field}\``);
    }
  }
}

/**
 * The most a reply may run to when the caller names no cap (a turn's, whose replies and tool-call arguments are as long as they are): well above
 * any reply or document a turn writes, and the end of a reply that would otherwise run to the provider's own maximum, billed in full.
 */
export const DEFAULT_MAX_TOKENS = 16_384;

export interface BuildOptions {
  /**
   * The schema a background call's JSON answer is held to. Sent only on a background request (`config.purpose`) of Sylo's own model, whose endpoints
   * are then required to honour it (`require_parameters`); a conversation's request, and a person's own model, never carry one.
   */
  readonly schema?: ResponseSchema;
  /** Drop every replayed reasoning block: the fallback when the provider rejects the replay. */
  readonly stripReasoning?: boolean;
  /** Provider slugs to leave out, as OpenRouter names them: those that stalled or typed commands earlier in this call, or that the caller named. A turn honours them when it carries tools. */
  readonly avoid?: readonly string[];
  /** The provider slug to try first on a turn: where the conversation, the task or the one-shot call's instruction was last served (`ProviderPin`). */
  readonly prefer?: string;
  /** The call said it may start fast (`startsFast` in `@sylo/loop/agent-run`, a lab run's): a turn on Sylo's own model then names the pace it prefers (`TURN_MIN_THROUGHPUT`). */
  readonly fast?: boolean;
  /**
   * The call is a reply of a turn the person reads (the turn's own stream function, `turnModel`): it alone takes the deployment's turn temperature
   * (`ModelConfig.temperature`). A helper call on the turn's model (a look at a picture, a label) never does.
   */
  readonly replies?: boolean;
  /**
   * The call said a command with no recorded result is told as unknown (`orphansUnknown` in `@sylo/loop/agent-run`, a lab run's): such a call is closed with
   * `UNKNOWN_RESULT`. Without it the call is closed with the words it always was.
   */
  readonly orphansUnknown?: boolean;
}

/** What closes a call the transcript holds no result for, as every request has always said it. */
const NO_RESULT = "No result provided";

/**
 * What closes such a call for a run that asked for it (`BuildOptions.orphansUnknown`): what is true of it. The call was cut off (a stop, a restart, a failed
 * step) before its result was kept, so nobody knows whether it ran, and "no result" read as "it did nothing": a send was made a second time. A transcript does
 * not say which of those cut it off (a stopped reply and a failed one are both left out of it), so the words cover a stop by the person too. The words only
 * inform the model; what stops a send from going twice is still code (the ledger of commands, the bar on acts already made).
 */
export const UNKNOWN_RESULT =
  "error interrupted: No result was recorded for this call, so it may or may not have run. If it only reads, run it again. If it sends or changes something, check how things stand first, and repeat it only if that shows it did not happen and the person still wants it: if they stopped you, do not repeat it unless they ask.";

/**
 * The provider block for one call, and for a background call the model and its fallback. A request that carries a picture names no fallback model:
 * the fallback reads text only, so a picture sent there is refused (400) or dropped, and an answer given without it would read as if the picture had been
 * seen. It is retried on the same model, on another zero-retention provider, instead (`avoid`).
 */
function routingFor(config: ModelConfig, withTools: boolean, build: BuildOptions, pictures: boolean): Pick<ChatRequestBody, "provider" | "models"> {
  if (config.purpose !== "background") {
    const route = config.own === undefined && build.fast === true ? syloTurnRoutingFor : turnRoutingFor;
    return { provider: route(config.model, withTools, build.avoid, build.prefer) };
  }
  return {
    provider: backgroundRoutingFor(config.model, withTools, build.avoid, build.prefer),
    ...(config.fallbackModel === undefined || pictures ? {} : { models: [config.model, config.fallbackModel] }),
  };
}

/** What a picture in a request is counted as when a lost attempt is booked: about 1,500 tokens, not the base64 characters it is sent as. */
const PICTURE_CHARS = 6000;

/** The size of a request in characters for booking an attempt that was cut off: its words, and each picture at a fixed size rather than its encoding. */
export function requestChars(body: unknown): number {
  const pictures: string[] = [];
  const text = JSON.stringify(body, (_key, value: unknown) => {
    if (typeof value === "string" && value.startsWith("data:image/")) {
      pictures.push(value);
      return "";
    }
    return value;
  });
  return text.length + pictures.length * PICTURE_CHARS;
}

/** Builds the request for one model call from pi's transcript. The privacy options are part of the type and are checked before returning. */
export function buildChatRequest(config: ModelConfig, context: Transcript, options: ModelStreamOptions, build: BuildOptions = {}): PrivateChatRequest {
  const tools = currentTools(context.messages);
  const pictures = carriesPictures(context.messages);
  // Thinking counts against `max_tokens`, so a default effort the caller never asked for gets room that the reply's own cap doesn't lose to it.
  const reasoningDefaulted = options.reasoning === undefined && config.defaultReasoning !== undefined;
  const replay: ReplayRule = { stripReasoning: build.stripReasoning === true, needsReasoningContent: needsReasoningContent(config.model) };
  // The caller's, else the one the deployment names for a turn's reply on Sylo's own models (`TURN_TEMPERATURE`, unset everywhere: none is sent).
  const temperature = options.temperature ?? (build.replies === true ? config.temperature : undefined);
  const body: ChatRequestBody = {
    model: config.model,
    messages: convertMessages(context.messages, replay, build.orphansUnknown === true ? UNKNOWN_RESULT : NO_RESULT),
    stream: true,
    stream_options: { include_usage: true },
    ...routingFor(config, tools.length > 0, build, pictures),
    reasoning: { effort: listedEffort(config.model, options.reasoning ?? config.defaultReasoning ?? "none") },
    ...(tools.length > 0 ? { tools: tools.map(wireTool) } : {}),
    ...(options.toolChoice === undefined ? {} : { tool_choice: options.toolChoice }),
    max_tokens: options.maxTokens === undefined ? DEFAULT_MAX_TOKENS : options.maxTokens + (reasoningDefaulted ? REASONING_HEADROOM : 0),
    ...(temperature === undefined ? {} : { temperature }),
    ...(build.schema !== undefined && config.purpose === "background" && config.own === undefined ? { response_format: responseFormatOf(build.schema) } : {}),
  };
  assertPrivateRequest(body);
  return body;
}

export type FetchFn = (url: string, init: RequestInit) => Promise<Response>;

/**
 * The only path to the network. It checks the privacy options again on the exact object it serializes and sends no identifying headers:
 * no session id, no app attribution.
 */
export async function postChatRequest(send: FetchFn, config: ModelConfig, body: PrivateChatRequest, signal: AbortSignal): Promise<Response> {
  assertPrivateRequest(body);
  signal.throwIfAborted();
  // A person's own key goes to its provider's fixed address, in the shape that provider reads (`providers.ts`); the check above was of the request as built.
  const link = config.own?.link;
  // A plan serves some models and not others, and which moves: the model a sign-in's call runs is one its plan serves (`chatgpt-plan.ts`).
  const asked = link === undefined ? body : { ...body, model: await link.served(body.model, config.own?.reply === false) };
  signal.throwIfAborted();
  // An Uncensored call leaves only while the pinned contract list still holds its pair: a provider with no request flag has this check in its place.
  if (config.contract !== undefined && contractFor(config.contract.provider, config.model) === undefined && !isPilotContract(config.contract)) {
    throw new PrivacyOptionsError("the model has no zero-retention contract");
  }
  const wire = JSON.stringify(config.contract !== undefined ? openUncensoredBody(body) : wireBody(config, body, asked));
  if (link !== undefined) {
    return postSignedIn(send, config.chatCompletionsUrl, link, wire, signal);
  }
  const headers = new Headers([...config.credentials(), ["content-type", "application/json"], ["accept", "text/event-stream"]]);
  return untilAborted(send(config.chatCompletionsUrl, { method: "POST", headers, body: wire, signal, redirect: "manual" }), signal);
}

// Sylo's own model takes the request as built; a person's own key takes it as that provider reads it.
function wireBody(config: ModelConfig, body: ChatRequestBody, asked: ChatRequestBody): unknown {
  return config.own === undefined ? body : shapeRequest(config.own.provider, asked, config.own.maxOutput);
}

/**
 * A call on the person's ChatGPT plan (rule 943): with the sign-in's token, and once more with a refreshed one when the first is refused with a 401. A
 * refresh that fails for good throws `signed_out`; a second 401 is answered as it is, and reads as signed out too.
 */
async function postSignedIn(send: FetchFn, url: string, link: OwnLink, wire: string, signal: AbortSignal): Promise<Response> {
  const post = async (force: boolean): Promise<Response> => {
    const token = await link.token(force);
    signal.throwIfAborted();
    const headers = new Headers([["authorization", `Bearer ${token}`], ...link.headers, ["content-type", "application/json"], ["accept", "text/event-stream"]]);
    return untilAborted(send(url, { method: "POST", headers, body: wire, signal, redirect: "manual" }), signal);
  };
  const first = await post(false);
  if (first.status !== 401) {
    return first;
  }
  await first.body?.cancel();
  return post(true);
}

// DeepSeek in thinking mode wants `reasoning_content` on every replayed assistant message, empty when there's none (pi's catalog flags the same).
function needsReasoningContent(model: string): boolean {
  return /deepseek/i.test(model);
}

interface ReplayRule {
  readonly stripReasoning: boolean;
  readonly needsReasoningContent: boolean;
}

function wireTool(tool: Tool): WireTool {
  // The round trip drops TypeBox's symbol keys and undefined fields, leaving plain JSON Schema.
  const parameters: unknown = JSON.parse(JSON.stringify(tool.parameters ?? { type: "object", properties: {} }));
  return { type: "function", function: { name: tool.name, description: tool.description, parameters } };
}

function isSystem(message: Message): message is SystemMessage {
  return message.role === "system";
}

function textOf(content: string | readonly (TextContent | ImageContent)[]): string {
  if (typeof content === "string") {
    return content;
  }
  return content
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("\n");
}

/** The tools in force after replaying every system message's additions and removals in order. */
export function currentTools(messages: readonly Message[]): Tool[] {
  const tools = new Map<string, Tool>();
  for (const message of messages.filter(isSystem)) {
    for (const removed of message.toolsRemoved ?? []) {
      tools.delete(removed.name);
    }
    for (const added of message.toolsAdded ?? []) {
      tools.set(added.name, added);
    }
  }
  return [...tools.values()];
}

/**
 * The model takes no system messages mid-conversation, so the system messages before the conversation begins make one leading prompt, with the
 * sections of every system message patched in by name. The words of a system message past the first message of the conversation are not in it: they
 * are notes, which `convertMessages` puts where they were written (`notesInPlace`), so the prompt, and the cache of it a provider keeps, does not change
 * as a run goes on. The text of the notes in `told` goes elsewhere.
 */
export function systemPrompt(messages: readonly Message[], told: ReadonlySet<Message> = new Set()): string {
  const first = messages.findIndex((message) => message.role !== "system");
  const content: string[] = [];
  const sections = new Map<string, string>();
  for (const [at, message] of messages.entries()) {
    if (isSystem(message)) {
      const text = (first < 0 || at < first) && !told.has(message) ? textOf(message.content) : "";
      if (text !== "") {
        content.push(text);
      }
      patchSections(sections, message.sections);
    }
  }
  return [content.join("\n\n"), ...sections.values()].filter((part) => part !== "").join("\n\n");
}

function patchSections(sections: Map<string, string>, patch: Readonly<Record<string, string | null>> | undefined): void {
  for (const [name, value] of Object.entries(patch ?? {})) {
    if (value === null) {
      sections.delete(name);
    } else {
      sections.set(name, value);
    }
  }
}

/** What a note that ends the request opens with, as it goes to the model in a user message: who wrote it, and that the person never sees it. */
export const NOTE_MARK = "[A note from the system that runs you, not a message from them: they never see it. Do what it asks, and never mention it to them.]";

/**
 * The notes written after the conversation's last message, when that is the model's reply that ran no command (the nudge after a promise)
 * or a command's result (the wrap-up's note, a task's last-step note): they end the request, right where the model writes next. With
 * nothing after it, a request would end on the reply, which OpenRouter takes as a prefill to carry on, writing more text and calling no
 * tool; and a note folded into the prompt reads far from there, and changes the prompt's cached prefix.
 */
function notesAfterLast(messages: readonly Message[]): SystemMessage[] {
  const last = messages.findLastIndex((message) => message.role !== "system" && !isDroppedReply(message));
  const tail = messages[last];
  const afterReply = tail?.role === "assistant" && !tail.content.some((part) => part.type === "toolCall");
  if (!afterReply && tail?.role !== "toolResult") {
    return [];
  }
  return messages
    .slice(last + 1)
    .filter(isSystem)
    .filter((message) => textOf(message.content) !== "");
}

function isDroppedReply(message: Message): boolean {
  return message.role === "assistant" && (message.stopReason === "error" || message.stopReason === "aborted");
}

/**
 * The notes written between the conversation's messages, as the person-side notes they read as at the end of a request (`NOTE_MARK`), each where it
 * was written: a note folded into the leading prompt changed the prompt for every call after it. The notes at the end (`notes`) are not these.
 */
function notesInPlace(messages: readonly Message[], notes: ReadonlySet<Message>): Message[] {
  const first = messages.findIndex((message) => message.role !== "system");
  return messages.map((message, at): Message => {
    const text = message.role === "system" && at > first && first >= 0 && !notes.has(message) ? textOf(message.content) : "";
    return text === "" ? message : { role: "user", content: `${NOTE_MARK}\n${text}`, timestamp: message.timestamp };
  });
}

function convertMessages(all: readonly Message[], replay: ReplayRule, noResult: string): WireMessage[] {
  const notes = notesAfterLast(all);
  const prompt = systemPrompt(all, new Set(notes));
  const messages = notesInPlace(all, new Set(notes));
  const wire: WireMessage[] = prompt === "" ? [] : [{ role: "system", content: prompt }];
  // Tool messages take only text, so the images of a run of tool results follow it as one user message, as pi's own adapter does; placed
  // any earlier, they would split the results from the calls they answer.
  let images: WireContentPart[] = [];
  const flushImages = (): void => {
    if (images.length > 0) {
      wire.push({ role: "user", content: [{ type: "text", text: "Attached image(s) from tool result:" }, ...images] });
      images = [];
    }
  };
  for (const message of closeOrphanedToolCalls(messages, noResult)) {
    if (message.role === "toolResult") {
      wire.push(toolResult(message));
      images.push(...message.content.filter((part) => part.type === "image").map(wirePart));
      continue;
    }
    flushImages();
    wire.push(message.role === "user" ? userMessage(message) : assistantMessage(message, replay));
  }
  flushImages();
  // The model's next turn follows a user message, so the call is a normal one: tools in force, as the call allows, and the note right before it.
  // Marked as the system's: unmarked, it reads as the person's own words, and the model answers them about a note they never sent or saw.
  // One message for each note, as `notesInPlace` renders it once a reply follows: a note's bytes never depend on whether the reply has come, so the
  // next request still begins with this one.
  for (const note of notes) {
    wire.push({ role: "user", content: `${NOTE_MARK}\n${textOf(note.content)}` });
  }
  return wire;
}

function userMessage(message: UserMessage): WireMessage {
  return { role: "user", content: typeof message.content === "string" ? message.content : message.content.map(wirePart) };
}

function wirePart(part: TextContent | ImageContent): WireContentPart {
  return part.type === "text" ? { type: "text", text: part.text } : { type: "image_url", image_url: { url: `data:${part.mimeType};base64,${part.data}` } };
}

function toolResult(message: ToolResultMessage): WireMessage {
  const text = textOf(message.content);
  const placeholder = message.content.some((part) => part.type === "image") ? "(see attached image)" : "(no tool output)";
  return { role: "tool", tool_call_id: message.toolCallId, content: text === "" ? placeholder : text };
}

/**
 * Pi keeps failed and cut-off replies in the transcript and leaves the provider adapter to cope: those aren't replayed, and a tool call left
 * without a result gets an error result, since OpenAI-compatible APIs refuse a call with no answer.
 */
function closeOrphanedToolCalls(messages: readonly Message[], noResult: string): Exclude<Message, SystemMessage>[] {
  const out: Exclude<Message, SystemMessage>[] = [];
  let pending: ToolCall[] = [];
  const answered = new Set<string>();
  const close = (): void => {
    for (const call of pending.filter((candidate) => !answered.has(candidate.id))) {
      const content: TextContent[] = [{ type: "text", text: noResult }];
      out.push({ role: "toolResult", toolCallId: call.id, toolName: call.name, content, isError: true, timestamp: 0 });
    }
    pending = [];
    answered.clear();
  };
  for (const message of messages) {
    if (message.role === "system") {
      continue;
    }
    if (message.role === "toolResult") {
      answered.add(message.toolCallId);
      out.push(message);
      continue;
    }
    close();
    if (isDroppedReply(message)) {
      continue;
    }
    if (message.role === "assistant") {
      pending = message.content.filter((part) => part.type === "toolCall");
    }
    out.push(message);
  }
  close();
  return out;
}

/**
 * Reasoning replay. DeepSeek in thinking mode fails a tool-loop follow-up (400, "reasoning ... must be passed back") unless each assistant
 * message carries the reasoning it was sent with, so every one goes back verbatim: OpenRouter's `reasoning_details` when the stream had them,
 * else the plaintext under the field it arrived in. Across user turns DeepSeek ignores it. The signature format is pi's, so transcripts replay
 * the same through pi's own adapter.
 */
function assistantMessage(message: AssistantMessage, replay: ReplayRule): WireAssistantMessage {
  const text = message.content
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .filter((part) => part.trim() !== "")
    .join("");
  const calls = message.content.filter((part) => part.type === "toolCall").map(wireToolCall);
  const reasoning = replay.stripReasoning ? {} : replayedReasoning(message);
  const filler = replay.needsReasoningContent && !("reasoning_content" in reasoning) ? { reasoning_content: "" } : {};
  return { role: "assistant", content: text === "" ? null : text, ...(calls.length > 0 ? { tool_calls: calls } : {}), ...reasoning, ...filler };
}

function wireToolCall(call: ToolCall): WireToolCall {
  return { id: call.id, type: "function", function: { name: call.name, arguments: JSON.stringify(call.arguments) } };
}

type ReplayedReasoning = Pick<WireAssistantMessage, "reasoning" | "reasoning_content" | "reasoning_details">;

function replayedReasoning(message: AssistantMessage): ReplayedReasoning {
  const thinking = message.content.filter((part) => part.type === "thinking");
  for (const part of thinking) {
    const details = parseReasoningDetails(part.thinkingSignature);
    if (details !== undefined) {
      return { reasoning_details: details };
    }
  }
  const nonEmpty = thinking.filter((part) => part.thinking.trim() !== "");
  const first = nonEmpty[0];
  if (first === undefined) {
    return {};
  }
  const text = nonEmpty.map((part) => part.thinking).join("\n");
  return first.thinkingSignature === "reasoning_content" ? { reasoning_content: text } : { reasoning: text };
}

function parseReasoningDetails(signature: string | undefined): unknown[] | undefined {
  if (signature === undefined || !signature.startsWith("[")) {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(signature);
    return Array.isArray(parsed) && parsed.length > 0 && parsed.every(isReasoningDetail) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function isReasoningDetail(value: unknown): boolean {
  return typeof value === "object" && value !== null && "type" in value && typeof value.type === "string" && value.type.startsWith("reasoning.");
}
