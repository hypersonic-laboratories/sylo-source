// Text to vectors, through OpenRouter on the model's own endpoint and key: the only code that sends text to be embedded. The words reach OpenRouter
// and the host that embeds them under the same zero-retention routing as every model call; nothing in the request names the person, and no error
// carries a word of the text.

import { INDEX_DIM } from "@sylo/loop/memory-index";
import { untilAborted } from "./abort.ts";
import { ModelConfig, type ModelEnv } from "./config.ts";
import { askJson, categoryOf, type HomeGateway, jsonBody, limited, signalOf } from "./home-gateway.ts";
import { PRIVACY_ROUTING, PrivacyOptionsError } from "./request.ts";
import type { SpendGuard } from "./spend.ts";

export interface EmbedEnv extends ModelEnv {
  /** The embedding model; `DEFAULT_EMBEDDING_MODEL` when absent. It must be able to answer with `INDEX_DIM` numbers (a truncation the model supports). */
  readonly EMBEDDING_MODEL_ID?: string;
}

/** Picked on the recall set (docs/architecture/memory-search.md): the best of eight on questions asked in other words, at 384 numbers a vector. */
export const DEFAULT_EMBEDDING_MODEL = "openai/text-embedding-3-small";
export const EMBED_TIMEOUT_MS = 20_000;
/** The most texts one request carries. */
export const EMBED_BATCH = 64;

export type EmbedFetch = (url: string, init: RequestInit) => Promise<Response>;

export interface Embedded {
  /** One vector of `INDEX_DIM` numbers for each text, in order. */
  readonly vectors: readonly Float32Array[];
  readonly tokens: number;
  readonly costUsd: number;
}

export interface Embedder {
  /** The model's id, kept with the index so a change of model builds it again. */
  readonly model: string;
  embed(texts: readonly string[], signal?: AbortSignal): Promise<Embedded>;
}

export type EmbedCode = "unavailable" | "busy" | "day_limit" | "invalid" | "too_large";

const MESSAGES = Object.freeze({
  unavailable: "The embedding service didn't answer.",
  busy: "The embedding service is busy.",
  day_limit: "The account's day of paid work is used up.",
  invalid: "The embedding service could not read the text.",
  too_large: "There is too much text to embed at once.",
} as const satisfies Record<EmbedCode, string>);

/** Texts that could not be turned into vectors. The message is fixed per code and holds nothing of the words. */
export class EmbedError extends Error {
  readonly code: EmbedCode;

  constructor(code: EmbedCode, options?: { cause?: unknown }) {
    super(MESSAGES[code], options);
    this.name = "EmbedError";
    this.code = code;
  }
}

// The dearest embedding route's price per million tokens (Gemini embedding: $0.15), so a call the provider didn't price is never under-counted.
export const ESTIMATE_USD_PER_MILLION_TOKENS = 0.15;
const CHARS_PER_TOKEN = 4;

/** The embedder for the index and for recall, or undefined while the key or the endpoint is not set (search then goes by words alone). */
export function embedderFromEnv(
  env: EmbedEnv,
  send: EmbedFetch = (url, init) => fetch(url, init),
  spend?: { add(costUsd: number): void },
  guard?: SpendGuard,
): Embedder | undefined {
  // At home the gateway embeds, with the model it chooses (the home spec, rule 27).
  if (env.HOME_GATEWAY !== undefined) {
    return homeEmbedder(env.HOME_GATEWAY, guard);
  }
  if (!present(env.MODEL_BASE_URL) || !present(env.OPENROUTER_API_KEY)) {
    return undefined;
  }
  let config: ModelConfig;
  try {
    // ModelConfig checks the endpoint, the key and the model id and keeps the key private; MODEL_ID is only the binding its id errors name.
    config = new ModelConfig({ model: env.EMBEDDING_MODEL_ID || DEFAULT_EMBEDDING_MODEL, baseUrl: env.MODEL_BASE_URL, apiKey: env.OPENROUTER_API_KEY });
  } catch {
    return undefined;
  }
  return { model: config.model, embed: (texts, signal) => embedOnce(config, send, spend, guard, texts, signal) };
}

function present(value: string | undefined): value is string {
  return value !== undefined && value !== "";
}

interface EmbeddingsBody {
  readonly model: string;
  readonly input: readonly string[];
  readonly dimensions: number;
  readonly encoding_format: "float";
  readonly provider: typeof EMBEDDING_ROUTING;
}

// An endpoint that ignores `dimensions` would answer vectors of another length, so only endpoints that honour every parameter are used.
const EMBEDDING_ROUTING = Object.freeze({ ...PRIVACY_ROUTING, require_parameters: true } as const);

/**
 * The request body for a batch of texts. A text cut by UTF-16 units (a feed's headline) can end in half a character, a lone surrogate, which the
 * gateway's row refuses and a provider may not read: it goes as U+FFFD instead, the same wherever the Sylo lives.
 */
export function embeddingsBody(model: string, input: readonly string[]): EmbeddingsBody {
  return { model, input: wellFormed(input), dimensions: INDEX_DIM, encoding_format: "float", provider: EMBEDDING_ROUTING };
}

function wellFormed(texts: readonly string[]): readonly string[] {
  return texts.map((text) => text.toWellFormed());
}

/** What no embedder sends, in the cloud or at home: no texts, an empty one (`invalid`), more than `EMBED_BATCH` (`too_large`). */
function refusedTexts(texts: readonly string[]): EmbedError | undefined {
  if (texts.length === 0 || texts.some((text) => text === "")) {
    return new EmbedError("invalid");
  }
  return texts.length > EMBED_BATCH ? new EmbedError("too_large") : undefined;
}

/** The runtime half of the guarantee, as `assertPrivateRequest` is for a chat: the exact object about to be sent holds the routing and no identifier. */
export function assertPrivateEmbedding(body: EmbeddingsBody): void {
  const { zdr, data_collection: collection } = body.provider;
  if (zdr !== true || collection !== "deny") {
    throw new PrivacyOptionsError("the request allows data collection or retention");
  }
  for (const field of ["user", "session_id", "metadata", "trace"]) {
    if (field in body) {
      throw new PrivacyOptionsError(`the request carries \`${field}\``);
    }
  }
}

async function embedOnce(
  config: ModelConfig,
  send: EmbedFetch,
  spend: { add(costUsd: number): void } | undefined,
  guard: SpendGuard | undefined,
  texts: readonly string[],
  signal: AbortSignal | undefined,
): Promise<Embedded> {
  const refused = refusedTexts(texts);
  if (refused !== undefined) {
    throw refused;
  }
  // The account's day of paid work is used up (the ceiling every model call and search is held to): refused before anything leaves.
  if (guard?.allows() === false) {
    throw new EmbedError("day_limit");
  }
  const body = embeddingsBody(config.model, texts);
  assertPrivateEmbedding(body);
  const deadline = AbortSignal.any([AbortSignal.timeout(EMBED_TIMEOUT_MS), ...(signal === undefined ? [] : [signal])]);
  const headers = new Headers([
    ["authorization", config.authorization()],
    ["content-type", "application/json"],
  ]);
  const estimate = (): number =>
    Math.max(1, Math.round((texts.reduce((all, text) => all + text.length, 0) / CHARS_PER_TOKEN) * ESTIMATE_USD_PER_MILLION_TOKENS)) / 1e6;
  // Past this point the provider may have billed the call, so every way out books it: at its cost if it said, else at an estimate.
  let booked = false;
  const book = (usd: number): void => {
    booked = true;
    spend?.add(usd);
    guard?.record(usd, 1);
  };
  try {
    const response = await untilAborted(
      send(`${config.baseUrl}/embeddings`, { method: "POST", headers, body: JSON.stringify(body), signal: deadline }),
      deadline,
    );
    if (!response.ok) {
      await response.body?.cancel();
      throw refusal(response.status);
    }
    const payload: unknown = await untilAborted(response.json(), deadline);
    const costUsd = reportedCost(payload) ?? estimate();
    book(costUsd);
    return { vectors: vectorsOf(payload, texts.length), tokens: reportedTokens(payload), costUsd };
  } catch (error) {
    // A refusal the provider made before it did any work costs nothing; anything else may have been billed, so it is booked at the estimate.
    if (!booked && !(error instanceof Refusal)) {
      book(estimate());
    }
    throw error instanceof EmbedError ? error : new EmbedError("unavailable", { cause: error });
  }
}

/** The provider answered, but not with vectors: a status that says whose fault it is. Not billed. */
class Refusal extends EmbedError {}

function refusal(status: number): EmbedError {
  if (status === 429) {
    return new Refusal("busy");
  }
  if (status === 413) {
    return new Refusal("too_large");
  }
  if (status === 400 || status === 422) {
    return new Refusal("invalid");
  }
  // Anything else, a 5xx above all, may have been billed or not; the caller books it as lost.
  return new EmbedError("unavailable");
}

function vectorsOf(payload: unknown, count: number): Float32Array[] {
  const data = member(payload, "data");
  if (!Array.isArray(data) || data.length !== count) {
    throw new EmbedError("unavailable");
  }
  const vectors: (Float32Array | undefined)[] = new Array<Float32Array | undefined>(count).fill(undefined);
  for (const item of data) {
    const at = member(item, "index");
    const embedding = member(item, "embedding");
    if (typeof at !== "number" || !Number.isInteger(at) || at < 0 || at >= count || !Array.isArray(embedding) || embedding.length !== INDEX_DIM) {
      throw new EmbedError("unavailable");
    }
    if (!embedding.every((value) => typeof value === "number" && Number.isFinite(value))) {
      throw new EmbedError("unavailable");
    }
    vectors[at] = Float32Array.from(embedding as number[]);
  }
  if (vectors.some((vector) => vector === undefined)) {
    throw new EmbedError("unavailable");
  }
  return vectors as Float32Array[];
}

function reportedCost(payload: unknown): number | undefined {
  const cost = member(member(payload, "usage"), "cost");
  return typeof cost === "number" && Number.isFinite(cost) && cost >= 0 ? cost : undefined;
}

function reportedTokens(payload: unknown): number {
  const tokens = member(member(payload, "usage"), "prompt_tokens");
  return typeof tokens === "number" && Number.isFinite(tokens) && tokens >= 0 ? tokens : 0;
}

function member(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null && Object.hasOwn(value, key) ? Reflect.get(value, key) : undefined;
}

/**
 * Embeddings at home, through the gateway's `embedding` row (the home spec, rule 27): `input` alone, the model chosen there. What the cloud's embedder
 * refuses before it calls is refused here with its code, before anything crosses the tunnel.
 */
function homeEmbedder(gateway: HomeGateway, guard: SpendGuard | undefined): Embedder {
  return {
    model: "home/embedding",
    async embed(texts, signal): Promise<Embedded> {
      const refused = refusedTexts(texts);
      if (refused !== undefined) {
        throw refused;
      }
      const call = {
        role: "embedding",
        category: categoryOf(guard, "other"),
        feature: "embedding",
        body: jsonBody({ input: wellFormed(texts) }),
        ...signalOf(signal),
      } as const;
      const answer = await askJson(gateway, call).catch((error: unknown) => {
        throw new EmbedError(limited(error) ? "day_limit" : "unavailable", { cause: error });
      });
      const { vectors } = answer;
      if (!Array.isArray(vectors) || vectors.length !== texts.length || !vectors.every((vector) => Array.isArray(vector))) {
        throw new EmbedError("invalid");
      }
      return { vectors: vectors.map((vector) => Float32Array.from(vector as number[])), tokens: 0, costUsd: 0 };
    },
  };
}
