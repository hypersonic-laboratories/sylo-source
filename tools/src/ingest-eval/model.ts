// The provider calls of the eval: the extraction model, the judge and the embedder, all through OpenRouter with the same privacy options every
// Sylo request carries (zero data retention, no data collection). Test data only crosses them. `fetch` is a parameter so the tests send nothing.

export interface Chat {
  readonly system: string;
  readonly user: string;
  readonly maxTokens: number;
}

/** What a call came to: the text of a reply that ended as it should, `answered` when the model ran out of output room first, neither on a failure. */
export interface Reply {
  readonly text?: string;
  readonly answered?: true;
  readonly costUsd: number;
  readonly ms: number;
  /** Why it ended without text, for the report: an HTTP status or a finish reason. */
  readonly ended?: string;
  /** What the provider said about a failed call (its error message, cut short), so a report can say why and not only that. Never the request. */
  readonly detail?: string;
}

export type ChatModel = (call: Chat) => Promise<Reply>;
export interface Embedded {
  readonly vectors: readonly (readonly number[])[];
  readonly costUsd: number;
}

export type Embedder = (texts: readonly string[]) => Promise<Embedded>;

/** The embeddings of `texts`; a function of its own so a caller holding the embedder as an optional setting awaits a plain promise. */
export function embedAll(embed: Embedder, texts: readonly string[]): Promise<Embedded> {
  return embed(texts);
}

export interface Endpoint {
  readonly baseUrl: string;
  readonly key: string;
  readonly fetch?: typeof fetch;
}

/** The routing of a background request in the product (apps/edge/src/model/request.ts): zero retention, endpoints that honour every parameter, the fastest first. */
const ROUTING = Object.freeze({ zdr: true, data_collection: "deny", require_parameters: true, sort: "latency", preferred_min_throughput: 100 });

interface Completion {
  readonly choices?: readonly { readonly message?: { readonly content?: string | null }; readonly finish_reason?: string }[];
  readonly usage?: { readonly cost?: number };
}

/** What a call asks of the model beyond the messages. A parameter left out is not sent, since a model that lacks it is answered with no endpoint (404). */
export interface ChatOptions {
  /** Thinking effort. Left out, the model decides: some (Claude Sonnet 5.5) refuse `none`, and a family's older models may not take the parameter at all. */
  readonly effort?: "none" | "low";
  /** Sampling temperature. Left out for Anthropic models, which OpenRouter lists without it. */
  readonly temperature?: number;
}

/** The extractor, as the product asks for a background read: temperature 0, thinking off. */
export const EXTRACTOR: ChatOptions = Object.freeze({ effort: "none", temperature: 0 });
/** The judge: every model OpenRouter lists for a judge answers a request that holds neither, so it sends neither (a 400 for `none`, a 404 for temperature otherwise). */
export const JUDGE: ChatOptions = Object.freeze({});

/** The message of an error body, cut short: OpenRouter answers `{error: {message}}`. */
async function errorDetail(response: Response): Promise<string | undefined> {
  try {
    const body = (await response.json()) as { error?: { message?: unknown } | string };
    const message = typeof body.error === "string" ? body.error : body.error?.message;
    return typeof message === "string" ? message.slice(0, 200) : undefined;
  } catch {
    return undefined;
  }
}

/** The JSON of a request: a setting `options` leaves out is not in it. */
function requestBody(model: string, { system, user, maxTokens }: Chat, options: ChatOptions): Record<string, unknown> {
  return {
    model,
    messages: [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
    max_tokens: maxTokens,
    ...(options.temperature === undefined ? {} : { temperature: options.temperature }),
    ...(options.effort === undefined ? {} : { reasoning: { effort: options.effort } }),
    usage: { include: true },
    provider: ROUTING,
  };
}

/** What an answered call came to: its text, or that the model ran out of room, or why it said nothing. */
function finished(data: Completion, ms: number): Reply {
  const costUsd = data.usage?.cost ?? 0;
  const choice = data.choices?.[0];
  if (choice?.finish_reason === "length") {
    return { costUsd, ms, answered: true, ended: "length" };
  }
  const text = choice?.message?.content;
  return typeof text === "string" && text !== "" ? { text, costUsd, ms } : { costUsd, ms, ended: choice?.finish_reason ?? "empty" };
}

/** One chat call of `model` with `options` (the extractor's by default): no tools, no streaming. */
export function chatModel(endpoint: Endpoint, model: string, options: ChatOptions = EXTRACTOR): ChatModel {
  const send = endpoint.fetch ?? fetch;
  return async (call): Promise<Reply> => {
    const started = Date.now();
    try {
      const response = await send(`${endpoint.baseUrl}/chat/completions`, {
        method: "POST",
        headers: { authorization: `Bearer ${endpoint.key}`, "content-type": "application/json" },
        body: JSON.stringify(requestBody(model, call, options)),
        signal: AbortSignal.timeout(180_000),
      });
      const ms = Date.now() - started;
      if (!response.ok) {
        const detail = await errorDetail(response);
        return { costUsd: 0, ms, ended: `http_${response.status}`, ...(detail === undefined ? {} : { detail }) };
      }
      return finished((await response.json()) as Completion, ms);
    } catch {
      return { costUsd: 0, ms: Date.now() - started, ended: "network" };
    }
  };
}

/** The embeddings of `texts`, 384 numbers each, in batches. */
export function embedder(endpoint: Endpoint, model = "openai/text-embedding-3-small"): Embedder {
  const send = endpoint.fetch ?? fetch;
  return async (texts) => {
    const vectors: number[][] = [];
    let costUsd = 0;
    for (let from = 0; from < texts.length; from += 256) {
      const response = await send(`${endpoint.baseUrl}/embeddings`, {
        method: "POST",
        headers: { authorization: `Bearer ${endpoint.key}`, "content-type": "application/json" },
        body: JSON.stringify({ model, input: texts.slice(from, from + 256), dimensions: 384, provider: { zdr: true, data_collection: "deny" } }),
        signal: AbortSignal.timeout(120_000),
      });
      if (!response.ok) {
        throw new Error(`the embedder answered ${response.status}`);
      }
      const data = (await response.json()) as { data?: { embedding: number[] }[]; usage?: { cost?: number } };
      vectors.push(...(data.data ?? []).map((entry) => entry.embedding));
      costUsd += data.usage?.cost ?? 0;
    }
    return { vectors, costUsd };
  };
}
