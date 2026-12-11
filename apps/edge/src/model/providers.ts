// The person's own model: one adapter per provider whose API key a person may give. Every address here is fixed in code, a provider's own https
// host: no address ever comes from a device or a record, so the Worker can never be pointed somewhere else with a person's memory in its request.
// A request is built once, in OpenRouter's shape (`request.ts`), and shaped here for the provider it goes to: the fields only OpenRouter reads are
// dropped, the ones a provider names differently are renamed, and the ones a model refuses (a temperature on a reasoning model) are left out.
import {
  type LinkRoute,
  MAX_MODEL_NAME,
  MAX_MODELS,
  MODEL_PROBLEM_WORDS,
  type ModelChoice,
  type ModelCode,
  type ModelProblemKind,
  type ModelProvider,
} from "@sylo/protocol/client/model";
import { DEFAULT_MAX_TOKENS, messagesBody } from "./anthropic.ts";
import { CHATGPT_CODE_RESPONSES_URL, CHATGPT_RESPONSES_URL, responsesBody } from "./chatgpt.ts";
import type { ChatRequestBody, WireMessage } from "./request.ts";

export interface ProviderSpec {
  readonly id: ModelProvider;
  /** A provider's own https address, without a trailing slash. */
  readonly baseUrl: string;
  /** What lists the models, and (OpenRouter) what proves the key is live and has credit. */
  readonly modelsPath: string;
  readonly keyPath: string | undefined;
}

export const PROVIDERS = {
  openrouter: { id: "openrouter", baseUrl: "https://openrouter.ai/api/v1", modelsPath: "/models", keyPath: "/key" },
  openai: { id: "openai", baseUrl: "https://api.openai.com/v1", modelsPath: "/models", keyPath: undefined },
  // Anthropic's own Messages API (`anthropic.ts`), not its OpenAI-compatibility layer, which has no prompt caching. A list is asked for 1000 at a time.
  anthropic: { id: "anthropic", baseUrl: "https://api.anthropic.com/v1", modelsPath: "/models?limit=1000", keyPath: undefined },
  google: { id: "google", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", modelsPath: "/models", keyPath: undefined },
  xai: { id: "xai", baseUrl: "https://api.x.ai/v1", modelsPath: "/models", keyPath: undefined },
  // The person's ChatGPT plan (rule 945): OpenAI's API host, called with their sign-in's token in place of a key (`chatgpt.ts`, `chatgpt-link.ts`).
  chatgpt: { id: "chatgpt", baseUrl: "https://api.openai.com/v1", modelsPath: "/models", keyPath: undefined },
  // A model on the computer a home's Sylo lives on (rule 1070): a reserved address that never resolves, which only `localSend` takes a request to and which goes to
  // the computer's keeper (`local.ts`). It is no address of the person's, and no list is asked of it from here.
  local: { id: "local", baseUrl: "https://local.model.invalid/v1", modelsPath: "/models", keyPath: undefined },
} as const satisfies Readonly<Record<ModelProvider, ProviderSpec>>;

/** The providers this adapter can reach. */
export const SPOKEN_PROVIDERS = ["openrouter", "openai", "anthropic", "google", "xai"] as const satisfies readonly ModelProvider[];

/**
 * How this deployment signs a person in to ChatGPT (rule 940), or undefined where it does not. `MODEL_CHATGPT_LINK` names it: `local` (OpenAI's Sign in
 * with ChatGPT on the person's own device, for a self-hosted or local deployment), `code` (a device code, which only staging and local take; production
 * never does), or `off`. Unset, staging uses `code` (the route the app can run), a local deployment `local`, and production none, so production offers ChatGPT only where it is named.
 */
export function chatgptRoute(env: { readonly MODEL_CHATGPT_LINK?: string | undefined; readonly SYLO_ENV?: string | undefined }): LinkRoute | undefined {
  const named = env.MODEL_CHATGPT_LINK?.trim();
  const deployment = env.SYLO_ENV;
  if (named === "off") {
    return undefined;
  }
  if (named === "code") {
    return deployment === "staging" || deployment === "local" ? "code" : undefined;
  }
  if (named === "local") {
    return "local";
  }
  if (deployment === "staging") {
    return "code";
  }
  return deployment === "local" ? "local" : undefined;
}

/** OpenRouter's public list of models, which needs no key: the fallback when a provider's own list cannot be had (rule 904). A constant, like every address here. */
export const PUBLIC_CATALOGUE_URL = "https://openrouter.ai/api/v1/models";

/**
 * The providers a deployment offers: `MODEL_OWN_PROVIDERS` (comma separated) narrowed to the spoken ones; OpenRouter alone when it is unset, so a provider
 * is offered only where the deployment names it (none of the others has been tried with a live key yet). `local` is added when the place has a model on
 * the person's own computer (`local`, rule 1070): the caller asks the place's services, never where the deployment runs (`services/services.ts`).
 */
export function offeredProviders(
  env: {
    readonly MODEL_OWN_PROVIDERS?: string | undefined;
    readonly MODEL_CHATGPT_LINK?: string | undefined;
    readonly SYLO_ENV?: string | undefined;
  },
  local = false,
): readonly ModelProvider[] {
  const named = (env.MODEL_OWN_PROVIDERS ?? "openrouter")
    .split(",")
    .map((name) => name.trim())
    .filter((name) => name !== "");
  const keyed: ModelProvider[] = SPOKEN_PROVIDERS.filter((provider) => named.includes(provider));
  const linked: ModelProvider[] = chatgptRoute(env) === undefined ? keyed : [...keyed, "chatgpt"];
  return local ? [...linked, "local"] : linked;
}

/** The reserved address a local model's calls are made to: `localSend` takes a request to it, to the keeper, and nothing else does. */
export const LOCAL_ORIGIN = PROVIDERS.local.baseUrl;

export function chatUrl(provider: ModelProvider, route?: LinkRoute): string {
  if (provider === "chatgpt") {
    return route === "code" ? CHATGPT_CODE_RESPONSES_URL : CHATGPT_RESPONSES_URL;
  }
  return provider === "anthropic" ? `${PROVIDERS.anthropic.baseUrl}/messages` : `${PROVIDERS[provider].baseUrl}/chat/completions`;
}

/** The version of Anthropic's API the adapter is written for; a constant, and pinned by Anthropic, never moved under a client. */
const ANTHROPIC_VERSION = "2023-06-01";

/** The headers a provider reads its key from: a bearer token, except Anthropic's `x-api-key`. The key is in no other header and no URL. */
export function credentialHeaders(provider: ModelProvider, apiKey: string): [string, string][] {
  // A model on the person's own computer takes no key (rule 1070).
  if (provider === "local") {
    return [];
  }
  return provider === "anthropic"
    ? [
        ["x-api-key", apiKey],
        ["anthropic-version", ANTHROPIC_VERSION],
      ]
    : [["authorization", `Bearer ${apiKey}`]];
}

/** The name a person hears for a provider's models (rule 925). */
export const PROVIDER_NAMES: Readonly<Record<ModelProvider, string>> = Object.freeze({
  openrouter: "OpenRouter",
  openai: "OpenAI",
  anthropic: "Claude",
  google: "Gemini",
  xai: "Grok",
  chatgpt: "ChatGPT",
  local: "Local model",
});

// A model that reasons by default refuses a temperature, and wants `max_completion_tokens` (OpenAI's o-series, GPT-5 and later).
const REASONING_FAMILY = /^(?:o\d|gpt-[5-9])/i;

type WireRecord = Record<string, unknown>;

/** The assistant messages' reasoning replay is OpenRouter's and DeepSeek's: a provider's own API refuses an unknown member. */
function plainMessages(messages: readonly WireMessage[]): WireMessage[] {
  return messages.map((message) => {
    if (message.role !== "assistant") {
      return message;
    }
    const { reasoning: _a, reasoning_content: _b, reasoning_details: _c, ...rest } = message;
    return rest;
  });
}

/** The reasoning effort a provider is told: OpenAI's own API refuses the member on a model that does not reason and tops out at high. */
function effortFor(provider: ModelProvider, effort: string, reasons: boolean, model = ""): string | undefined {
  // xAI refuses the member on every model but Grok 3 mini; Anthropic's thinking is not asked for (anthropic.ts).
  if (effort === "none" || (provider === "openai" && !reasons) || (provider === "xai" && !/^grok-3-mini/i.test(model))) {
    return undefined;
  }
  return provider === "openai" && (effort === "max" || effort === "xhigh") ? "high" : effort;
}

/**
 * The most a reply to a model of Anthropic's is asked to write when its list gave no limit: Claude's smaller models stop at 8,192 (the oldest at 4,096, which
 * a connect check refuses), and Anthropic refuses a request that asks for more than the model writes.
 */
export const SAFE_ANTHROPIC_OUTPUT = 8_192;

/**
 * How many tokens a call may ask the model to write (rule 907): what the call asks for, held to the model's own limit when the provider's list gave one,
 * and for Anthropic, which needs a number on every request, to `SAFE_ANTHROPIC_OUTPUT` when it did not. The connect check sends the same number a turn does.
 */
export function outputCap(provider: ModelProvider, asked: number, limit: number | undefined): number {
  if (limit !== undefined) {
    return Math.min(asked, limit);
  }
  return provider === "anthropic" ? Math.min(asked, SAFE_ANTHROPIC_OUTPUT) : asked;
}

// Read by the computer's own app: nothing of OpenRouter's (routing, models), no reasoning effort, and a temperature stays since no model of this kind refuses one.
function localBody(body: ChatRequestBody): unknown {
  const { provider: _routing, models: _models, reasoning: _effort, ...kept } = body;
  return { ...kept, messages: plainMessages(body.messages) };
}

/**
 * The request body as `provider` reads it. For OpenRouter it is the body as built, with the one change a Claude model needs through it: a breakpoint
 * after the tools and the system prompt, so the prefix a turn repeats is read from cache; the person's words that change every turn come after it.
 */
export function shapeRequest(provider: ModelProvider, request: ChatRequestBody, limit?: number): unknown {
  // Anthropic needs a number on every request; for the others a call that asks for none keeps asking for none.
  const asked = request.max_tokens ?? (provider === "anthropic" ? DEFAULT_MAX_TOKENS : undefined);
  const body = asked === undefined ? request : { ...request, max_tokens: outputCap(provider, asked, limit) };
  if (provider === "openrouter") {
    return /^anthropic\//i.test(body.model) ? { ...body, messages: withBreakpoint(body.messages) } : body;
  }
  if (provider === "anthropic") {
    return messagesBody(body);
  }
  if (provider === "chatgpt") {
    // No token cap: the plan route refuses one (rule 945).
    return responsesBody(request);
  }
  if (provider === "local") {
    return localBody(body);
  }
  return compatibleBody(provider, body);
}

// The OpenAI-compatible providers (OpenAI, Google, xAI): nothing of OpenRouter's, the effort and the cap named as each reads them.
function compatibleBody(provider: ModelProvider, body: ChatRequestBody): unknown {
  const { provider: _routing, models: _models, reasoning, max_tokens: maxTokens, temperature, ...rest } = body;
  const reasons = REASONING_FAMILY.test(body.model);
  const shaped: WireRecord = { ...rest, messages: plainMessages(body.messages) };
  const effort = effortFor(provider, reasoning.effort, reasons, body.model);
  if (effort !== undefined) {
    shaped.reasoning_effort = effort;
  }
  if (maxTokens !== undefined) {
    shaped[provider === "openai" && reasons ? "max_completion_tokens" : "max_tokens"] = maxTokens;
  }
  if (temperature !== undefined && !reasons) {
    shaped.temperature = temperature;
  }
  return shaped;
}

/** Anthropic's cache breakpoint on the system prompt's last block, the one place a repeated prefix ends (tools come before it, per turn data after). */
function withBreakpoint(messages: readonly WireMessage[]): WireMessage[] {
  return messages.map((message, at) =>
    at === 0 && message.role === "system"
      ? ({ role: "system", content: [{ type: "text", text: message.content, cache_control: { type: "ephemeral" } }] } as unknown as WireMessage)
      : message,
  );
}

// ─── what a provider's refusal means ──────────────────────────────────────────────────────────────────────────────────────────────────

// A key the provider does not know. OpenAI says `invalid_api_key`, Anthropic "invalid x-api-key", Google `API_KEY_INVALID` or "Please pass a valid API key"
// (its OpenAI-compatible endpoint, as a 400), xAI "Incorrect API key provided" (also a 400), OpenRouter "No auth credentials" / "User not found".
const KEY_INVALID =
  /API_KEY_INVALID|API key (?:not valid|expired)|valid API key|Incorrect API key|invalid[_ -]api[_ -]key|invalid x-api-key|authentication_error|No auth credentials|Missing Authentication|User not found/i;
// An account without money: OpenAI `insufficient_quota`, Anthropic "credit balance is too low" (a 400) or `billing_error` or "usage limits", xAI "any credits or licenses",
// Google's billing notes, OpenRouter "Insufficient credits" and its key limit.
const MONEY =
  /insufficient[_ ]quota|insufficient[_ ]credits?|billing|credit balance|credits? or licen|out of (?:credits|funds)|payment|usage limits?|spend(?:ing)? limit|key limit|limit exceeded|quota|exceeded your current/i;
// A pace, not an account: Anthropic `rate_limit_error`, OpenAI `rate_limit_exceeded` and "per min", Google's per-minute quota ids and `retryDelay`.
const PACE = /rate[_ -]?limit|too many requests|per[ _]?min|PerMinute|requests per|tokens per|try again in|slow down|RESOURCE_EXHAUSTED.*(?:minute|second)/i;
// A provider that says it has too much to do, as opposed to being unreachable.
const BUSY = /overload|slow down|at capacity|high demand|temporarily unavailable|UNAVAILABLE|busy/i;

// A request the provider took as too long for the model's window (OpenAI `context_length_exceeded`, Anthropic "prompt is too long" and `request_too_large`, Google
// "input token count exceeds the maximum", xAI "maximum prompt length", OpenRouter "maximum context length"): the conversation's trouble, not the key's, the
// account's or the model's.
const TOO_LONG =
  /context[_ ]length|context[_ ]window|maximum context|prompt is too long|input is too long|too many (?:input )?tokens|token count[^.]{0,40}exceeds|request[_ ]too[_ ]large|maximum prompt length|reduce the length|exceeds the (?:maximum|limit) (?:number )?of (?:input )?tokens/i;
// A body that says the model is the trouble: the id unknown or retired, not run for this key. A 400 that names something else (a schema, a parameter, a size)
// is the request's.
const MODEL_GONE =
  /model[_ ]not[_ ]found|no endpoints found|not a valid model|(?:unknown|invalid|no such|unsupported) model|model[^.\n]{0,80}(?:not found|does not exist|doesn'?t exist|is not valid|not supported|not available|decommissioned|deprecated|retired|no longer)/i;

/**
 * What an HTTP answer from a provider came to (rule 923): one of the six kinds, `too_long` for a request the model's window cannot hold, or `undefined` for a
 * success and for any other answer, a refusal of the request's own shape among them. Never keeps the body: a provider's text can quote the key. The same
 * classifier reads the person's provider and Sylo's own: what means "money" or "key" there is read by the caller as unreachable.
 */
export function readAnswer(status: number, body: string): ModelProblemKind | "too_long" | undefined {
  if (status === 529 || (status === 503 && BUSY.test(body))) {
    return "overloaded";
  }
  switch (status) {
    case 402:
      return "no_money";
    case 401:
      return "refused";
    case 403:
      return MONEY.test(body) ? "no_money" : "refused";
    case 413:
      return "too_long";
    case 429:
      return limitKind(body);
    case 400:
    case 404:
    case 422:
      return requestKind(status, body);
    default:
      // A provider that answers with a redirect is not answering: no address is ever taken from its reply.
      return status >= 500 || status === 408 || (status >= 300 && status < 400) ? "down" : undefined;
  }
}

/** The kind of trouble with the person's model that an answer is (rule 923), or `undefined` when it is a success or the request's own trouble (`readAnswer`). */
export function classifyAnswer(status: number, body: string): ModelProblemKind | undefined {
  const read = readAnswer(status, body);
  return read === "too_long" ? undefined : read;
}

/** A 429: an account with no quota left is out of money; anything that reads as a pace, or says nothing of money, is a rate limit. */
function limitKind(body: string): ModelProblemKind {
  if (/insufficient[_ ]quota/i.test(body)) {
    return "no_money";
  }
  return PACE.test(body) || !MONEY.test(body) ? "rate_limited" : "no_money";
}

/**
 * A 400, 404 or 422 (rule 923): a key the provider does not know, an empty balance (Anthropic answers a 400), a request too long for the window, a model the
 * provider does not run, or else the request's own shape (a schema, a parameter), which is no trouble of the model's. A 404 is the model: every address here is fixed.
 */
function requestKind(status: number, body: string): ModelProblemKind | "too_long" | undefined {
  if (KEY_INVALID.test(body)) {
    return "refused";
  }
  if (TOO_LONG.test(body)) {
    return "too_long";
  }
  if (status === 400 && MONEY.test(body)) {
    return "no_money";
  }
  return status === 404 || MODEL_GONE.test(body) ? "bad_model" : undefined;
}

/** The kind of an error a provider sent inside a stream that had already begun (an Anthropic `error` event, an OpenRouter `error` chunk), by its type or code and text. */
export function classifyStreamError(code: string | number | undefined, message: string): ModelProblemKind | undefined {
  if (typeof code === "number") {
    return classifyAnswer(code, message);
  }
  const text = `${code ?? ""} ${message}`;
  if (TOO_LONG.test(text)) {
    return undefined;
  }
  if (/overloaded/i.test(text)) {
    return "overloaded";
  }
  if (/rate_limit|rate limit|RESOURCE_EXHAUSTED/i.test(text)) {
    return /insufficient[_ ]quota/i.test(text) ? "no_money" : "rate_limited";
  }
  if (/billing|insufficient[_ ]quota|credit/i.test(text)) {
    return "no_money";
  }
  if (/authentication|permission|invalid[_ ]api[_ ]key/i.test(text)) {
    return "refused";
  }
  if (/not_found|model_not_found/i.test(text)) {
    return "bad_model";
  }
  return /server_error|api_error|internal|unavailable|timeout|timed out/i.test(text) ? "down" : undefined;
}

/** A problem as the code a device is told in a result. */
export function kindOfCode(code: ModelCode): ModelProblemKind | undefined {
  switch (code) {
    case "key_refused":
      return "refused";
    case "no_money":
    case "rate_limited":
    case "overloaded":
    case "bad_model":
    case "signed_out":
    case "not_eligible":
    case "plan_limit":
      return code;
    case "provider_down":
      return "down";
    default:
      return undefined;
  }
}

export function codeOf(kind: ModelProblemKind): ModelCode {
  switch (kind) {
    case "refused":
      return "key_refused";
    case "no_money":
      return "no_money";
    case "rate_limited":
      return "rate_limited";
    case "overloaded":
      return "overloaded";
    case "down":
      return "provider_down";
    case "bad_model":
      return "bad_model";
    case "signed_out":
      return "signed_out";
    case "not_eligible":
      return "not_eligible";
    case "plan_limit":
      return "plan_limit";
  }
}

/** What a person hears for a kind (rule 925), in the words of the Model screen. */
export const PROBLEM_WORDS = MODEL_PROBLEM_WORDS;

// ─── the models a key can run ─────────────────────────────────────────────────────────────────────────────────────────────────────────

// Slow and costly: the kind of model the person is warned about when they pick it (the most capable of a family, or a "pro" tier).
const COSTLY = /astra|opus|-pro\b|\bpro-|o\d+-pro|ultra|max\b/i;
// A model fast enough to talk with on the phone (a call needs the first words within a second or two): the small and flash tiers.
const FAST_WORDS = ["flash", "mini", "nano", "haiku", "luna", "lite", "small", "instant", "turbo"] as const;
// A small open model by its size in billions of parameters: 1b to 39b.
const SMALL_SIZE = /^(?:[1-9]|[1-3]\d)b$/;
// OpenAI's o-series "mini" models think before they speak, so their first words come too late for a call.
const THINKS_FIRST = /(?:^|[^a-z0-9])o\d(?:[^a-z0-9]|$)/;
// Not a chat model that can run Sylo, whatever the provider lists it as.
const NOT_CHAT =
  /audio|realtime|transcribe|tts|image|imagen|imagine|video|embed|moderation|search|whisper|dall|vision-preview|robotics|aqa|live|computer-use|codex|instruct|davinci|babbage/i;
const VENDORS = /^(?:openai|anthropic|google|deepseek|x-ai|meta-llama|qwen|mistralai|moonshotai|z-ai|minimax)\//i;

/** Whether the person's own model is quick enough for a phone call to run on (rule 903): the fast list. */
export function isFastModel(model: string): boolean {
  const id = model.toLowerCase();
  // Whole words only: "gemini" holds "mini" and "minimax" begins with it.
  const words = id.split(/[^a-z0-9]+/);
  const small = words.some((word) => (FAST_WORDS as readonly string[]).includes(word) || SMALL_SIZE.test(word));
  return small && !COSTLY.test(id) && !THINKS_FIRST.test(id);
}

function readList(body: unknown): unknown[] {
  return typeof body === "object" && body !== null && "data" in body && Array.isArray(body.data) ? body.data : [];
}

function field(value: unknown, name: string): unknown {
  return typeof value === "object" && value !== null && name in value ? (value as WireRecord)[name] : undefined;
}

function nameOf(raw: unknown, id: string): string | undefined {
  // Anthropic's list says `display_name`; the others `name`, or nothing (xAI, OpenAI).
  const name = field(raw, "name") ?? field(raw, "display_name");
  if (typeof name !== "string") {
    return undefined;
  }
  const clean = name.replace(/\p{Cc}/gu, "").trim();
  return clean === "" || clean === id || [...clean].length > MAX_MODEL_NAME ? undefined : clean;
}

/** Whether a provider's listed model is one that can run Sylo: OpenRouter says which take tools and write text, the others are told by their ids. */
function runsSylo(provider: ModelProvider, raw: unknown, id: string): boolean {
  if (NOT_CHAT.test(id)) {
    return false;
  }
  if (provider === "openrouter") {
    const params = field(raw, "supported_parameters");
    const modalities = field(field(raw, "architecture"), "output_modalities");
    const writesText = !Array.isArray(modalities) || modalities.includes("text");
    return Array.isArray(params) && params.includes("tools") && writesText && !id.endsWith(":free") && !id.endsWith(":batch");
  }
  switch (provider) {
    case "openai":
      return /^(?:gpt-|o\d|chatgpt)/i.test(id);
    case "anthropic":
      return /^claude-/i.test(id);
    case "xai":
      return /^grok-/i.test(id);
    case "google":
      return /^gemini-/i.test(id);
    default:
      return true;
  }
}

function choiceOf(provider: ModelProvider, raw: unknown): ModelChoice | undefined {
  const rawId = field(raw, "id");
  if (typeof rawId !== "string") {
    return undefined;
  }
  const id = provider === "google" ? rawId.replace(/^models\//, "") : rawId;
  if (!/^[\w.:/-]{1,200}$/.test(id) || !runsSylo(provider, raw, id)) {
    return undefined;
  }
  const name = nameOf(raw, id);
  return { id, ...(name === undefined ? {} : { name }), ...(COSTLY.test(id) ? { costly: true as const } : {}) };
}

/** A positive whole number a list gives for what a model writes at most, else nothing. */
function limitOf(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

/**
 * The most each listed model writes in one reply, where the provider's list says (rule 907): Anthropic's `max_tokens`, OpenRouter's
 * `top_provider.max_completion_tokens`, Google's `outputTokenLimit`. OpenAI's and xAI's lists do not say. By the id the list gives, as `parseModels` reads it.
 */
export function outputLimits(provider: ModelProvider, body: unknown): ReadonlyMap<string, number> {
  const limits = new Map<string, number>();
  for (const raw of readList(body)) {
    const rawId = field(raw, "id");
    const limit =
      limitOf(field(raw, "max_tokens")) ?? limitOf(field(field(raw, "top_provider"), "max_completion_tokens")) ?? limitOf(field(raw, "outputTokenLimit"));
    if (typeof rawId === "string" && limit !== undefined) {
      limits.set(provider === "google" ? rawId.replace(/^models\//, "") : rawId, limit);
    }
  }
  return limits;
}

/**
 * The models a key can run, from a provider's list: only those that take tools (OpenRouter says so), none of the audio, image, embedding or other kinds,
 * the well known vendors first on OpenRouter, at most `MAX_MODELS`. The first is marked recommended; the slow and dear ones carry `costly`.
 */
export function parseModels(provider: ModelProvider, body: unknown): ModelChoice[] {
  const found = readList(body).flatMap((raw) => choiceOf(provider, raw) ?? []);
  const ordered = provider === "openrouter" ? [...found.filter((model) => VENDORS.test(model.id)), ...found.filter((model) => !VENDORS.test(model.id))] : found;
  const cut = ordered.slice(0, MAX_MODELS);
  // The one to start with: the balanced kind a provider names (not its smallest, not its dearest), else the first that is not costly.
  const calm = cut.filter((model) => model.costly === undefined);
  const first = calm.find((model) => BALANCED[provider]?.test(model.id)) ?? calm[0];
  return cut.map((model) => (model === first ? { ...model, recommended: true as const } : model));
}

// The balanced model of each provider, by the word its ids carry: Claude's Sonnet, Gemini's Flash (not its lite kind), Grok and GPT's plain numbered ids.
const BALANCED: Readonly<Partial<Record<ModelProvider, RegExp>>> = Object.freeze({
  anthropic: /sonnet/i,
  google: /^gemini-[\d.]+-flash$/i,
  openai: /^gpt-[\d.]+$/i,
  xai: /^grok-[\d.]+$/i,
});

// ─── the public list, when a provider's own cannot be had ─────────────────────────────────────────────────────────────────────────────

// OpenRouter's vendor prefix for each provider whose key a person may give. OpenRouter itself is listed with its own ids and needs no mapping.
const VENDOR_PREFIX: Readonly<Partial<Record<ModelProvider, string>>> = Object.freeze({
  openai: "openai/",
  anthropic: "anthropic/",
  google: "google/",
  xai: "x-ai/",
});

// OpenRouter says when each model was added: the newest come first, which is the order a person looks for them in.
function newestFirst(list: readonly unknown[]): unknown[] {
  const added = (raw: unknown): number => {
    const created = field(raw, "created");
    return typeof created === "number" ? created : 0;
  };
  return [...list].sort((a, b) => added(b) - added(a));
}

/** An OpenRouter id as the provider itself names the model: the prefix goes, and Anthropic's version dots become dashes (`claude-sonnet-4.5` is `claude-sonnet-4-5`). */
function nativeId(provider: ModelProvider, openRouterId: string, prefix: string): string {
  const bare = openRouterId.slice(prefix.length);
  return provider === "anthropic" ? bare.replace(/\./g, "-") : bare;
}

/**
 * The models of one provider from OpenRouter's public list, which needs no key (rule 904): used only when the provider's own list could not be had for a key
 * that was not refused, and marked `public`. The ids are the provider's guess made from OpenRouter's, so they are checked by the test call a connect makes.
 */
export function parsePublicModels(provider: ModelProvider, body: unknown): ModelChoice[] {
  const prefix = VENDOR_PREFIX[provider];
  if (prefix === undefined) {
    // OpenRouter's own ids are the public list's ids.
    return provider === "openrouter" ? parseModels(provider, { data: newestFirst(readList(body)) }) : [];
  }
  const own = newestFirst(readList(body)).flatMap((raw) => {
    const id = field(raw, "id");
    if (typeof id !== "string" || !id.startsWith(prefix) || /:(?:batch|free|extended|thinking|online)$/.test(id)) {
      return [];
    }
    const params = field(raw, "supported_parameters");
    if (!Array.isArray(params) || !params.includes("tools")) {
      return [];
    }
    const name = field(raw, "name");
    const shown = typeof name === "string" ? name.replace(/^[^:]*:\s*/, "") : undefined;
    return [{ id: nativeId(provider, id, prefix), ...(shown === undefined ? {} : { name: shown }) }];
  });
  return parseModels(provider, { data: own });
}
