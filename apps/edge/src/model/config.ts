import type { LocalChoice, ModelProblemKind, ModelProvider } from "@sylo/protocol/client/model";
import type { HomeGateway, HomeGatewayEnv } from "./home-gateway.ts";
import type { LocalEnv, LocalPort } from "./local.ts";
import { chatUrl, credentialHeaders, PROVIDERS } from "./providers.ts";
import type { ModelPrice } from "./uncensored.ts";
import type { ZdrContract } from "./zdr-contracts.ts";

/**
 * Why a call is made: a `turn` is a person waiting on the reply, `background` is work nobody waits on (the memory sweep, the editor-in-chief,
 * journal summaries, feed planning and reading). Background callers pass "background"; only the feed does so far. `uncensored` is a turn on the Uncensored
 * model, which `uncensoredConfig` alone builds: a config of that purpose holds the contract that covers its provider and model.
 */
export type ModelPurpose = "turn" | "background" | "uncensored";

/** The bindings the model reads: vars from `wrangler.jsonc` and the key, a Worker secret set per environment outside the repo. */
export interface ModelEnv extends HomeGatewayEnv, LocalEnv {
  readonly MODEL_ID?: string;
  readonly BACKGROUND_MODEL_ID?: string;
  readonly BACKGROUND_FALLBACK_MODEL_ID?: string;
  /**
   * The model a turn falls back to the moment Sylo's own model refuses it (402, 429, 5xx, no answer): the same endpoint and key, a second model, tried at once
   * because a person is waiting. Unset, `BACKGROUND_FALLBACK_MODEL_ID` stands in; with neither, a turn has none.
   */
  readonly TURN_FALLBACK_MODEL_ID?: string;
  /**
   * The temperature of a turn's reply to the person on Sylo's own models, 0 to 2 (`BuildOptions.replies`). Unset everywhere, so a turn sends none and the provider's
   * default stands: it is here for the bench to try a lower one against the same prompts. Not read for a helper or background call or a person's own model; a home's
   * gateway builds its own request and ignores it; with tools (`require_parameters`) it narrows a turn to the endpoints that take a temperature.
   */
  readonly TURN_TEMPERATURE?: string;
  /**
   * The model of the second article writer's support call (`MEPEDIA_WRITER=2`): a stronger model of another family than the one that writes the page,
   * so the check does not agree with the draft by sharing its habits. Unset, the support call runs on the model that wrote the page.
   */
  readonly MEPEDIA_CHECK_MODEL_ID?: string;
  /**
   * The model the second article writer writes pages and their Abouts with (`MEPEDIA_WRITER=2`), background routing and low thinking. Unset, the
   * turn's model writes them. Measured on the backtest at about five times the turn model's cost per page, for pages that read as an encyclopedia's.
   */
  readonly MEPEDIA_WRITER_MODEL_ID?: string;
  readonly MODEL_BASE_URL?: string;
  /** The providers whose API key a person may give, comma separated: `openrouter` alone when unset (`providers.ts`). */
  readonly MODEL_OWN_PROVIDERS?: string;
  /** How this deployment signs a person in to ChatGPT (rule 940): `local`, `code` (staging and local only) or `off`; unset, `code` on staging, `local` on a local deployment, none in production (`providers.ts`). */
  readonly MODEL_CHATGPT_LINK?: string;
  readonly OPENROUTER_API_KEY?: string;
  /** The Uncensored model and its key (a Worker secret): read only by `uncensored.ts`, and no call is made without a contract on `zdr-contracts.ts`. */
  readonly UNCENSORED_MODEL_ID?: string;
  readonly UNCENSORED_API_KEY?: string;
  readonly UNCENSORED_REGIONS?: string;
  /** Accounts Uncensored reaches while the pinned contract list has no entry or the minors guard is undecided (`uncensored.ts`). */
  readonly UNCENSORED_DEV_ACCOUNTS?: string;
}

/**
 * The model a person chose with their own API key (client protocol, rule 900), opened from their sealed record for the one call that uses it: where
 * it goes is a fixed address per provider (`providers.ts`), never one the record names. Never logged or serialized.
 */
/** What a call on the person's own model came to, content-free: whose model answered, why theirs did not, and whether theirs went through (`ok`). */
export interface OwnOutcome {
  readonly provider: string;
  readonly problem?: ModelProblemKind;
  readonly fellBack: boolean;
  /** A background or helper call, never a reply to the person: it has no Sylo's model behind it and says nothing in the chat (rule 924). */
  readonly background?: true;
  /** The call ended with an answer from the person's own model; a stop, a limit or a failure that is no fault of theirs is not one. */
  readonly ok: boolean;
  /** The HTTP status of the refusal that ended the call, when one did: a number says nothing of the person (it is logged, to tell a plan's refusal from a front door's). */
  readonly status?: number;
}

/**
 * A call on the person's ChatGPT plan (rule 943): the token comes from their sign-in, refreshed in their own object when it is about to run out, and goes
 * to the address the sign-in's route names. Never logged or serialized.
 */
export interface OwnLink {
  readonly url: string;
  /** The access token; `force` refreshes it, for the one retry after a 401. Throws a `ModelCallError` of kind `signed_out` or `down`. */
  token(force: boolean): Promise<string>;
  /** Headers beyond the token the route names (the device-code route's account id). */
  readonly headers: readonly [string, string][];
  /** ChatGPT said the plan's limit is used up, and when it resets if it said (rule 944). */
  noteLimit(resetAt: number | undefined): void;
  /**
   * The model this call runs on: the one the connection holds while the plan serves it, else one it does serve (the connection is moved to it and the person
   * told once, unless the call is `quiet`: a background call runs on the plan's model without moving the connection or saying a word, rule 924). Never
   * throws and never waits on a list that cannot be had: then the connection's own model stands.
   */
  served(model: string, quiet: boolean): Promise<string>;
}

export interface OwnModel {
  readonly provider: ModelProvider;
  readonly model: string;
  readonly apiKey: string;
  /** For a provider signed in to: the sign-in that stands in for the key. */
  readonly link?: OwnLink | undefined;
  /** Whether Sylo's own model answers a turn when theirs does not: the person's Fallback setting (rule 924). Background calls never fall back. */
  readonly fallback: boolean;
  /** The most the model writes in one reply, when the provider's list said (rule 907); else a call is capped at what every model of the provider takes. */
  readonly maxOutput?: number | undefined;
  /** For a model on the computer their Sylo lives on: the app and the room asked of it (rule 1070). No key, no address. */
  readonly local?: LocalChoice | undefined;
  /**
   * The provider they chose is no longer offered here and they allow no fallback: a call on it fails with a plain reason before anything is sent, so their
   * words go nowhere else (rules 924 and 927). It carries no key.
   */
  readonly unoffered?: true | undefined;
  /** Told, content-free, whose model answered each call and why theirs did not when it did not (rule 903). */
  readonly onOutcome?: ((outcome: OwnOutcome) => void) | undefined;
}

/** How a call on the person's own key is made (rule 903). */
export interface OwnRoute {
  readonly provider: ModelProvider;
  /** Sylo's model behind the person's: only for a reply to the person who allows it. */
  readonly fallback: ModelConfig | undefined;
  /** A reply to the person (a turn); false for a background or helper call, which skips quietly on a failure. */
  readonly reply: boolean;
  readonly maxOutput?: number | undefined;
  /** For a model on the computer their Sylo lives on: what it is asked, and the keeper's way to it, which only a home has (`local.ts`); without it the call fails as `down`. */
  readonly local?: (LocalChoice & { readonly port: LocalPort | undefined }) | undefined;
  /** The call fails at once as `down`: the provider is not offered and the person allows no fallback (`OwnModel.unoffered`). */
  readonly unoffered?: true | undefined;
  /** For a provider signed in to: the sign-in whose token the call carries (rule 943). */
  readonly link?: OwnLink | undefined;
}

/** The bindings and, for a person who chose their own model, that choice: what every builder in `turn-host.ts` reads. */
export type ModelSource = ModelEnv & { readonly own?: OwnModel | undefined };

/** The text bindings the model reads, every member of `ModelEnv` but a home's gateway and its way to a local model. */
type ModelBinding = Exclude<keyof ModelEnv, "HOME_GATEWAY" | "HOME_LOCAL">;

/** A binding is missing or malformed. The message names the binding, never its value. */
export class ModelConfigError extends Error {
  readonly binding: keyof ModelEnv;

  constructor(binding: keyof ModelEnv, problem: string) {
    super(`${binding} ${problem}`);
    this.name = "ModelConfigError";
    this.binding = binding;
  }
}

const MAX_MODEL_ID = 200;
const MODEL_ID_PATTERN = /^[\w.:/-]+$/;

/** The model for one purpose: an OpenAI-compatible endpoint, a model id and the key. The key is a private field, so the config can be logged or serialized. */
export class ModelConfig {
  readonly model: string;
  readonly purpose: ModelPurpose;
  /** Tried by OpenRouter when `model` fails, inside the same request and the same zero-retention routing. Background only. */
  readonly fallbackModel: string | undefined;
  /**
   * A turn's second route on Sylo's own key: tried at once when the first refuses, because the person is waiting (`stream-fn.ts`, `#attemptOrFallBack`). It never
   * carries the person's own key and has no fallback of its own. Undefined for a background call, which waits and retries on one route instead.
   */
  readonly fallback: ModelConfig | undefined;
  /** This is a turn's second route (`fallback` of another): the provider the conversation was last served by is the first route's, so it is not asked here. */
  readonly alternate: boolean;
  /** The thinking effort when the caller names none; undefined means thinking off. */
  readonly defaultReasoning: "low" | undefined;
  /** The temperature when the caller names none (`TURN_TEMPERATURE`, a turn on Sylo's own models); undefined sends none. */
  readonly temperature: number | undefined;
  readonly baseUrl: string;
  /** For an Uncensored turn: the written zero-retention contract that covers its provider and model, checked again as the request leaves (`postChatRequest`). */
  readonly contract: ZdrContract | undefined;
  /** The price a call is booked at when the provider reports no cost. */
  readonly price: ModelPrice | undefined;
  /**
   * Set when the person's own key makes the call: which provider, Sylo's model behind it when this is a turn and they allow the fallback, whether it is
   * a reply to the person at all (`reply`), and the most the model writes when the provider's list said.
   */
  readonly own: OwnRoute | undefined;
  /** At home, the relay's gateway every call of Sylo's own model goes through (`home-gateway.ts`); never on a person's own model. */
  readonly gateway: HomeGateway | undefined;
  readonly #apiKey: string;

  constructor(settings: {
    model: string;
    baseUrl: string;
    apiKey: string;
    purpose?: ModelPurpose;
    fallbackModel?: string;
    defaultReasoning?: "low";
    temperature?: number;
    modelBinding?: keyof ModelEnv;
    own?: OwnRoute;
    gateway?: HomeGateway;
    fallback?: ModelConfig;
    alternate?: boolean;
    contract?: ZdrContract;
    price?: ModelPrice;
  }) {
    checkModelId(settings.modelBinding ?? "MODEL_ID", settings.model);
    this.model = settings.model;
    this.purpose = settings.purpose ?? "turn";
    if (settings.fallbackModel !== undefined) {
      checkModelId("BACKGROUND_FALLBACK_MODEL_ID", settings.fallbackModel);
    }
    this.fallbackModel = settings.fallbackModel;
    this.fallback = settings.fallback;
    this.alternate = settings.alternate === true;
    this.defaultReasoning = settings.defaultReasoning;
    this.temperature = settings.own === undefined ? settings.temperature : undefined;
    this.own = settings.own;
    this.gateway = settings.own === undefined ? settings.gateway : undefined;
    this.baseUrl = settings.own === undefined ? parseBaseUrl(settings.baseUrl) : settings.baseUrl;
    if (settings.apiKey.trim() === "" || /\s/.test(settings.apiKey)) {
      throw new ModelConfigError("OPENROUTER_API_KEY", "is empty or holds whitespace");
    }
    this.#apiKey = settings.apiKey;
    this.contract = settings.contract;
    this.price = settings.price;
    if ((this.purpose === "uncensored") !== (this.contract !== undefined)) {
      throw new ModelConfigError("UNCENSORED_MODEL_ID", "has no contract, or a contract is held by another purpose");
    }
  }

  /**
   * The same model, route and key with thinking off when the caller names none: for a background answer that thought past its whole budget and wrote
   * nothing (`labelModel`). A config that does not think by default is its own.
   */
  withoutThinking(): ModelConfig {
    if (this.defaultReasoning === undefined) {
      return this;
    }
    return new ModelConfig({
      model: this.model,
      baseUrl: this.baseUrl,
      apiKey: this.#apiKey,
      purpose: this.purpose,
      ...(this.fallbackModel === undefined ? {} : { fallbackModel: this.fallbackModel }),
      ...(this.temperature === undefined ? {} : { temperature: this.temperature }),
      ...(this.own === undefined ? {} : { own: this.own }),
      ...(this.gateway === undefined ? {} : { gateway: this.gateway }),
      ...(this.fallback === undefined ? {} : { fallback: this.fallback }),
      alternate: this.alternate,
    });
  }

  get chatCompletionsUrl(): string {
    if (this.own?.link !== undefined) {
      return this.own.link.url;
    }
    return this.own === undefined ? `${this.baseUrl}/chat/completions` : chatUrl(this.own.provider);
  }

  authorization(): string {
    return `Bearer ${this.#apiKey}`;
  }

  /** The headers that carry the key: a bearer token, or Anthropic's `x-api-key` for the person's own key at Anthropic. */
  credentials(): [string, string][] {
    return this.own === undefined ? [["authorization", this.authorization()]] : credentialHeaders(this.own.provider, this.#apiKey);
  }
}

function checkModelId(binding: keyof ModelEnv, value: string): void {
  if (value.length > MAX_MODEL_ID || !MODEL_ID_PATTERN.test(value)) {
    throw new ModelConfigError(binding, "must be a model id such as vendor/model-name");
  }
}

/** A model endpoint's base URL as a plain https address without its trailing slash; throws a `ModelConfigError` for anything else. */
export function parseBaseUrl(value: string): string {
  if (!URL.canParse(value)) {
    throw new ModelConfigError("MODEL_BASE_URL", "is not a URL");
  }
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "") {
    throw new ModelConfigError("MODEL_BASE_URL", "must be a plain https URL");
  }
  return url.href.replace(/\/+$/, "");
}

function required(env: ModelEnv, name: ModelBinding): string {
  const value = env[name];
  if (value === undefined || value === "") {
    throw new ModelConfigError(name, "is not set");
  }
  return value;
}

/**
 * Reads the model's bindings for one purpose. A Worker without the key still deploys and serves; only building the model fails, with this error.
 * A background call uses `BACKGROUND_MODEL_ID` with `BACKGROUND_FALLBACK_MODEL_ID` behind it, at low thinking effort; with no background model
 * set it is exactly a turn's model, so an environment without the vars behaves as before. `alone` is the background model by itself with thinking
 * off, for a caller that wants that model's own quick answer (the ideas round): with a fallback in the `models` list the router serves whichever listed
 * endpoint is faster, and low thinking made it too slow to wait for. A model that refuses effort "none" (gpt-oss: 400, reasoning is mandatory) is asked again at low by `toolModel`.
 */
export function readModelConfig(env: ModelSource, purpose: ModelPurpose = "turn", alone = false, mayFallBack = false): ModelConfig {
  const { own } = env;
  if (own === undefined) {
    return readSyloConfig(env, purpose, alone);
  }
  // Sylo's own model is read only for a turn (`mayFallBack`) of a person who allows it as the fallback (rule 924): their content goes to Sylo's providers
  // on no other call, and a deployment without its key still serves a person with theirs, with no fallback behind it.
  const fallback = mayFallBack && own.fallback ? tryRead(env, purpose, alone) : undefined;
  return new ModelConfig({
    model: own.model,
    baseUrl: PROVIDERS[own.provider].baseUrl,
    // An unoffered provider has no key here: the call is refused before a request is built.
    apiKey: own.unoffered === true ? "not-offered" : own.apiKey,
    // A person's own model runs under a turn's limits and routing: the background limits judge pace against fast endpoints and would give up on a slow model.
    own: {
      provider: own.provider,
      fallback,
      reply: mayFallBack,
      maxOutput: own.maxOutput,
      ...(own.local === undefined ? {} : { local: { ...own.local, port: env.HOME_LOCAL } }),
      ...(own.unoffered === true ? { unoffered: true as const } : {}),
      ...(own.link === undefined ? {} : { link: own.link }),
    },
  });
}

/**
 * The background model with its fallback behind it and thinking off, for a quick judge whose answer is a few words of JSON about a short text: the answer
 * streams in about half a second, where the same model at low thinking wrote 100 to 2,500 tokens of thought first (staging, 2026-11-07: 0.5 to 18 s, 8 s
 * and the check gave up). A model that refuses thinking off (the fallback: 400, reasoning is mandatory) is asked again at low by the stream, so the
 * fallback still answers when the first model cannot. With no background model it is a turn's model, as `readModelConfig` gives.
 */
export function readQuickConfig(env: ModelEnv, thinks: boolean): ModelConfig {
  return readSyloConfig(env, "background", false, thinks);
}

/**
 * The config of the second writer's support call: `MEPEDIA_CHECK_MODEL_ID` through the same endpoint and key as every Sylo model, background routing
 * and low thinking; undefined when the binding is not set. It never reads a person's own model: the check is Sylo's.
 */
export function readCheckConfig(
  env: ModelEnv,
  binding: "MEPEDIA_CHECK_MODEL_ID" | "MEPEDIA_WRITER_MODEL_ID" = "MEPEDIA_CHECK_MODEL_ID",
): ModelConfig | undefined {
  const model = optional(env, binding);
  if (model === undefined) {
    return undefined;
  }
  return new ModelConfig({
    model,
    baseUrl: required(env, "MODEL_BASE_URL"),
    apiKey: required(env, "OPENROUTER_API_KEY"),
    purpose: "background",
    defaultReasoning: "low",
    modelBinding: binding,
    ...gatewayOf(env),
  });
}

function tryRead(env: ModelEnv, purpose: ModelPurpose, alone: boolean): ModelConfig | undefined {
  try {
    return readSyloConfig(env, purpose, alone);
  } catch (error) {
    if (error instanceof ModelConfigError) {
      return undefined;
    }
    throw error;
  }
}

function readSyloConfig(env: ModelEnv, purpose: ModelPurpose, alone: boolean, thinks = true): ModelConfig {
  const baseUrl = required(env, "MODEL_BASE_URL");
  const apiKey = required(env, "OPENROUTER_API_KEY");
  const background = purpose === "background" ? optional(env, "BACKGROUND_MODEL_ID") : undefined;
  if (background === undefined) {
    // With no background model this is exactly a turn's model and routing, so the purpose is the turn's.
    const model = required(env, "MODEL_ID");
    const warmth = purpose === "turn" ? turnTemperature(env) : {};
    const fallback = turnFallback(env, model, baseUrl, apiKey, warmth);
    return new ModelConfig({ model, baseUrl, apiKey, ...warmth, ...(fallback === undefined ? {} : { fallback }), ...gatewayOf(env) });
  }
  const fallbackModel = optional(env, "BACKGROUND_FALLBACK_MODEL_ID");
  if (alone) {
    return new ModelConfig({ model: background, baseUrl, apiKey, purpose, modelBinding: "BACKGROUND_MODEL_ID", ...gatewayOf(env) });
  }
  // "low", not off: the fallback model refuses effort "none" (400, reasoning is mandatory), which would fail the very request it backs up. A caller that
  // asks for no thinking (`readQuickConfig`) gets the fallback asked again at low by the stream (`needsThinking`), only when the first model could not answer.
  return new ModelConfig({
    model: background,
    baseUrl,
    apiKey,
    purpose,
    ...(thinks ? { defaultReasoning: "low" as const } : {}),
    modelBinding: "BACKGROUND_MODEL_ID",
    ...(fallbackModel === undefined ? {} : { fallbackModel }),
    ...gatewayOf(env),
  });
}

/**
 * A turn's second route: `TURN_FALLBACK_MODEL_ID`, else `BACKGROUND_FALLBACK_MODEL_ID`, on the same endpoint and key (only OpenRouter exists here), at low thinking
 * effort (the fallback model refuses "none"), under the turn's own limits and with no provider pin: the pin is the first model's. The same model as the first
 * is no second route, and a malformed id leaves a turn without one rather than without a model.
 */
function turnFallback(env: ModelEnv, primary: string, baseUrl: string, apiKey: string, warmth: { readonly temperature?: number }): ModelConfig | undefined {
  const binding = optional(env, "TURN_FALLBACK_MODEL_ID") === undefined ? "BACKGROUND_FALLBACK_MODEL_ID" : "TURN_FALLBACK_MODEL_ID";
  const model = optional(env, "TURN_FALLBACK_MODEL_ID") ?? optional(env, "BACKGROUND_FALLBACK_MODEL_ID");
  if (model === undefined || model === primary) {
    return undefined;
  }
  try {
    return new ModelConfig({ model, baseUrl, apiKey, defaultReasoning: "low", modelBinding: binding, alternate: true, ...warmth, ...gatewayOf(env) });
  } catch (error) {
    if (error instanceof ModelConfigError) {
      return undefined;
    }
    throw error;
  }
}

/** A turn's temperature as `TURN_TEMPERATURE` names it, or none: a value that is no number from 0 to 2 fails the build of the model, as a bad model id does. */
function turnTemperature(env: ModelEnv): { readonly temperature?: number } {
  const named = optional(env, "TURN_TEMPERATURE");
  if (named === undefined) {
    return {};
  }
  const temperature = Number(named);
  if (named.trim() === "" || !Number.isFinite(temperature) || temperature < 0 || temperature > 2) {
    throw new ModelConfigError("TURN_TEMPERATURE", "is not a number from 0 to 2");
  }
  return { temperature };
}

/** At home, the gateway Sylo's own model is reached through: the env's, which only a home's runtime sets. */
function gatewayOf(env: ModelEnv): { readonly gateway?: HomeGateway } {
  return env.HOME_GATEWAY === undefined ? {} : { gateway: env.HOME_GATEWAY };
}

function optional(env: ModelEnv, name: ModelBinding): string | undefined {
  const value = env[name];
  return value === undefined || value === "" ? undefined : value;
}
