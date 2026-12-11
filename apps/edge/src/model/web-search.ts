// The command line's web search, through OpenRouter's web search tool on the model's own endpoint and key: one small model call told to
// search once, whose reply is dropped and whose citations are the results. The query reaches OpenRouter and the model's host under the same
// zero-retention routing as every model call, and the search engine under its own terms; nothing in the request names the person.

import { CommandError } from "@sylo/cli/command";
import { NO_SEARCH, type SearchRequest, type SearchResult, type WebSearch } from "@sylo/cli/context";
import { untilAborted } from "./abort.ts";
import { type ModelConfig, type ModelEnv, readModelConfig } from "./config.ts";
import { askJson, categoryOf, type HomeGateway, jsonBody, limited } from "./home-gateway.ts";
import { PRIVACY_ROUTING } from "./request.ts";
import type { SpendGuard } from "./spend.ts";

export interface SearchEnv extends ModelEnv {
  /** The engine OpenRouter searches with; `exa` when absent. */
  readonly SEARCH_ENGINE?: string;
}

/** Engines that answer for any model on one OpenRouter key. Native search would follow the model's vendor, so who sees a query would too. */
export const SEARCH_ENGINES = ["exa", "parallel", "perplexity"] as const;
export type SearchEngine = (typeof SEARCH_ENGINES)[number];

export type SearchFetch = (url: string, init: RequestInit) => Promise<Response>;

/** Where a search reports what it cost, in USD: a run's spend meter. */
export interface SearchSpend {
  add(costUsd: number): void;
}

// OpenRouter's fee for one search, in USD, by engine (its web search page; the dearer mode of an engine where it has two). The fee is billed on
// top of the small model call's tokens, and the response's `usage.cost` may or may not carry it, so the larger of the two is counted.
export const SEARCH_FEE_USD: Readonly<Record<SearchEngine, number>> = Object.freeze({ exa: 0.007, parallel: 0.005, perplexity: 0.005 });

export const SEARCH_TIMEOUT_MS = 30_000;
// Per result: the command shows a few hundred characters of each, and more would only add to the inner call's tokens.
const RESULT_CHARACTERS = 1000;
// Room for the tool call that carries the longest query the command takes, then the one-word reply.
const MAX_TOKENS = 512;
const INSTRUCTION = "Search the web once for the user's message, as written, with the web search tool. Then reply with the single word: done.";

/** The search the command line gets: OpenRouter's, or one that answers `unavailable` while the key or a known engine is missing. */
export function searchFromEnv(env: SearchEnv, send: SearchFetch = (url, init) => fetch(url, init), spend?: SearchSpend, guard?: SpendGuard): WebSearch {
  // At home the gateway searches, with the engine it chooses (the home spec, rule 27).
  if (env.HOME_GATEWAY !== undefined) {
    return homeSearch(env.HOME_GATEWAY, guard);
  }
  const engine = env.SEARCH_ENGINE ?? "exa";
  if (!isEngine(engine)) {
    return NO_SEARCH;
  }
  let config: ModelConfig;
  try {
    config = readModelConfig(env);
  } catch {
    // A deployment without the key still serves; only model calls and searches fail, each with its own fixed error.
    return NO_SEARCH;
  }
  return openRouterSearch(config, engine, send, bookedBy(guard, spend), guard);
}

/** The run's meter, and the account's day behind it: a search's fee is booked once, in both. */
function bookedBy(guard: SpendGuard | undefined, spend: SearchSpend | undefined): SearchSpend | undefined {
  if (guard === undefined) {
    return spend;
  }
  return {
    add: (costUsd) => {
      spend?.add(costUsd);
      guard.record(Number.isFinite(costUsd) && costUsd > 0 ? costUsd : 0, 1);
    },
  };
}

function isEngine(value: string): value is SearchEngine {
  return (SEARCH_ENGINES as readonly string[]).includes(value);
}

/** The request body for one search: the model's privacy routing, and no user or session id. */
export function searchRequestBody(model: string, engine: SearchEngine, request: SearchRequest) {
  const sites = request.sites.length === 0 ? {} : { allowed_domains: request.sites };
  return {
    model,
    messages: [
      { role: "system", content: INSTRUCTION },
      { role: "user", content: request.query },
    ],
    tools: [{ type: "openrouter:web_search", parameters: { engine, max_results: request.limit, max_characters: RESULT_CHARACTERS, ...sites } }],
    max_tool_calls: 1,
    provider: PRIVACY_ROUTING,
    reasoning: { effort: "none" },
    max_tokens: MAX_TOKENS,
    stream: false,
  } as const;
}

function openRouterSearch(
  config: ModelConfig,
  engine: SearchEngine,
  send: SearchFetch,
  spend: SearchSpend | undefined,
  guard: SpendGuard | undefined,
): WebSearch {
  return {
    search: async (request, signal) => {
      // The day's spend is used up: refused before the request leaves, and in the person's words, not an error's.
      if (guard?.allows() === false) {
        throw new CommandError({ code: "limit_reached", message: "I've reached my limit for today, so no more searching until tomorrow." });
      }
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(SEARCH_TIMEOUT_MS)]);
      const headers = new Headers([
        ["authorization", config.authorization()],
        ["content-type", "application/json"],
      ]);
      const body = JSON.stringify(searchRequestBody(config.model, engine, request));
      const payload = await networkStep(signal, async () => {
        const response = await untilAborted(send(config.chatCompletionsUrl, { method: "POST", headers, body, signal: deadline }), deadline);
        if (!response.ok) {
          await response.body?.cancel();
          throw statusFailure(response.status);
        }
        // The service answered 2xx, so it ran the search and billed it, though the answer never reached us whole.
        const json: unknown = await untilAborted(response.json(), deadline).catch((error: unknown) => {
          spend?.add(SEARCH_FEE_USD[engine]);
          throw error;
        });
        return json;
      });
      // Counted once the service answered, whatever the answer holds: it ran the search and billed it.
      spend?.add(searchCost(payload, engine));
      return citations(payload);
    },
  };
}

// The run's own abort passes through as it is; anything else the network does becomes a fixed error, and the provider's words stay out of it.
async function networkStep<T>(signal: AbortSignal, step: () => Promise<T>): Promise<T> {
  try {
    return await step();
  } catch (error) {
    if (signal.aborted || error instanceof CommandError || error instanceof SearchRequestError) {
      throw error;
    }
    throw new CommandError({ code: "unavailable", message: "The search service didn't answer.", hint: "Try again shortly." }, { cause: error });
  }
}

/** A search the service refused as malformed or unauthorised: a fault of ours, so the model sees `internal_error` and the error tracker hears. */
export class SearchRequestError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`web search refused with status ${status}`);
    this.name = "SearchRequestError";
    this.status = status;
  }
}

function statusFailure(status: number): Error {
  if (status === 402) {
    return new CommandError({ code: "limit_reached", message: "Web search is out of credit for now." });
  }
  if (status === 429) {
    return new CommandError({ code: "limit_reached", message: "Too many searches just now.", hint: "Try again in a minute." });
  }
  if (status === 408 || status >= 500) {
    return new CommandError({ code: "unavailable", message: "The search service didn't answer.", hint: "Try again shortly." });
  }
  return new SearchRequestError(status);
}

/** What one answered search cost in USD: the larger of the reported cost and the engine's fee (the request allows one search). */
export function searchCost(payload: unknown, engine: SearchEngine): number {
  const reported = member(member(payload, "usage"), "cost");
  return Math.max(SEARCH_FEE_USD[engine], typeof reported === "number" && Number.isFinite(reported) && reported > 0 ? reported : 0);
}

/** The `url_citation` annotations on the reply, as results; the reply's own text is dropped. */
export function citations(payload: unknown): SearchResult[] {
  const choices = member(payload, "choices");
  if (!Array.isArray(choices)) {
    throw new CommandError({ code: "unavailable", message: "The search service didn't answer as expected.", hint: "Try again shortly." });
  }
  const annotations = member(member(choices[0], "message"), "annotations");
  if (!Array.isArray(annotations)) {
    return [];
  }
  return annotations.flatMap((annotation: unknown) => {
    const citation = member(annotation, "url_citation");
    const url = member(citation, "url");
    if (member(annotation, "type") !== "url_citation" || typeof url !== "string") {
      return [];
    }
    return [{ url, title: text(member(citation, "title")), snippet: text(member(citation, "content")) }];
  });
}

function member(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null && Object.hasOwn(value, key) ? Reflect.get(value, key) : undefined;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** The command line's web search at home, through the gateway's `search` row of kind `web` (the home spec, rule 27). */
function homeSearch(gateway: HomeGateway, guard: SpendGuard | undefined): WebSearch {
  return {
    async search(request: SearchRequest, signal): Promise<readonly SearchResult[]> {
      const body = {
        query: request.query,
        kind: "web",
        count: Math.max(1, Math.min(20, request.limit)),
        ...(request.sites.length === 0 ? {} : { sites: request.sites }),
      };
      const answer = await askJson(gateway, {
        role: "search",
        category: categoryOf(guard, "other"),
        feature: "web-search",
        body: jsonBody(body),
        signal,
      }).catch((error: unknown) => {
        if (limited(error)) {
          throw new CommandError({ code: "limit_reached", message: "I've reached my limit for today, so no more searching until tomorrow." }, { cause: error });
        }
        throw new CommandError({ code: "unavailable", message: "The search service didn't answer.", hint: "Try again shortly." }, { cause: error });
      });
      const { results } = answer;
      if (!Array.isArray(results)) {
        throw new CommandError({ code: "unavailable", message: "The search service didn't answer as expected.", hint: "Try again shortly." });
      }
      return results.filter(isHomeResult);
    },
  };
}

function isHomeResult(value: unknown): value is SearchResult {
  const each = value as Partial<SearchResult> | null;
  return typeof each?.title === "string" && typeof each.url === "string" && typeof each.snippet === "string";
}
