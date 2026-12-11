// The Feed's news source when GNews is the provider: its search endpoint answers a topic query with the stories newest first, each with its headline,
// a short description, the publisher, when it ran, the address and a lead picture, in one request and no model call. Only those fields are read:
// the full article text GNews sells on paid plans (`content`) is neither asked about nor kept. The key is the Worker secret GNEWS_API_KEY.
// What comes back serves the edition being written and the person's own saved editions; the shared story pool (../news-pool.ts) also keeps a week of it
// (headline, short description, publisher, address and picture address, never the article text) as a cache so a Sylo's pick needs no request of its own.
// Publisher and address always travel with a story. The pool asks for `top-headlines` by category and for broad topics through `recentOn`, inside its own
// daily request budget (POOL_REQUESTS_A_DAY, 2,400 of the Business plan's 5,000).

import type { NewsItem, NewsSearch } from "./news-search.ts";

type NewsFetch = (url: string, init: RequestInit) => Promise<Response>;

/** The Business plan: EUR 99.99 a month for 5,000 requests a day is EUR 0.00067 a request at 30 full days, about USD 0.00077, rounded up to cover the exchange rate. */
export const GNEWS_FEE_USD = 0.0008;
const ENDPOINT = "https://gnews.io/api/v4/search";
const HEADLINES_ENDPOINT = "https://gnews.io/api/v4/top-headlines";
/** The most one request returns on the Business plan. */
const MAX_PER_REQUEST = 50;
const SNIPPET_MAX = 400;
const TITLE_MAX = 200;
/** Fewer stories than this in the last day widens the window to the last week, and then the last month (a quiet topic is still a topic). */
const THIN = 3;

/** The query without the words that only say "the news" (GNews matches every word of a query, so they make a quiet topic find nothing), or as it was when nothing else would be left. */
export function plainQuery(query: string): string {
  const plain = query
    .replace(/\b(?:news|today|latest|this week|headlines?|updates?|breaking)\b/giu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  return plain.length >= 3 ? plain : query;
}
const RATE_RETRIES = 6;
const RATE_WAIT_MS = 1100;
const DAY_MS = 86_400_000;
/** The whole of one search, retries included: a provider that does not answer in this time is given up on so the one behind it can be asked. */
const SEARCH_TIMEOUT_MS = 25_000;

/** A search that failed, with the price of the requests GNews did answer before it did (those were counted against the plan). */
export class GnewsFailure extends Error {
  readonly fees: readonly number[];

  constructor(message: string, options: { readonly fees: readonly number[]; readonly cause: unknown }) {
    super(message, { cause: options.cause });
    this.name = "GnewsFailure";
    this.fees = options.fees;
  }
}

const sleep = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });

const text = (value: unknown, max: number): string =>
  typeof value === "string"
    ? value
        .replace(/<[^>]*>/gu, "")
        .replace(/&(?:amp|quot|#x27|#39|nbsp);/gu, (each) => ({ "&amp;": "&", "&quot;": '"', "&#x27;": "'", "&#39;": "'", "&nbsp;": " " })[each] ?? " ")
        .replace(/\s+/gu, " ")
        .trim()
        .slice(0, max)
    : "";

const https = (value: unknown): string | undefined => (typeof value === "string" && /^https:\/\/[^\s]+$/u.test(value) ? value : undefined);

/** One article as a story: it needs a headline and an https address, and nothing else of it is read. */
function storyOf(each: unknown): NewsItem | undefined {
  if (typeof each !== "object" || each === null) {
    return undefined;
  }
  const r = each as Record<string, unknown>;
  const title = text(r.title, TITLE_MAX);
  const url = https(r.url);
  if (title === "" || url === undefined) {
    return undefined;
  }
  const source = typeof r.source === "object" && r.source !== null ? (r.source as Record<string, unknown>) : {};
  const at = typeof r.publishedAt === "string" && !Number.isNaN(Date.parse(r.publishedAt)) ? new Date(r.publishedAt).toISOString() : undefined;
  return { title, snippet: text(r.description, SNIPPET_MAX), source: text(source.name, 80), at, url, image: https(r.image) };
}

/** The stories of a GNews answer. */
export function gnewsItems(body: unknown): NewsItem[] {
  const articles = typeof body === "object" && body !== null && "articles" in body && Array.isArray(body.articles) ? (body.articles as unknown[]) : [];
  return articles.flatMap((each) => storyOf(each) ?? []);
}

/** The GNews search for this key. */
export function gnewsSearch(key: string, send: NewsFetch, now: () => number = Date.now): NewsSearch {
  const ask = async (query: string, limit: number, windowMs: number, signal: AbortSignal, fees: number[]): Promise<NewsItem[]> => {
    const params = new URLSearchParams({
      q: plainQuery(query),
      max: String(Math.min(Math.max(limit, 1), MAX_PER_REQUEST)),
      from: new Date(now() - windowMs).toISOString(),
      sortby: "publishedAt",
      nullable: "description,image",
    });
    for (let attempt = 0; ; attempt += 1) {
      // the key rides in a header, never in the address, so no log or error line of a request can carry it
      const response = await send(`${ENDPOINT}?${params}`, { headers: { accept: "application/json", "x-api-key": key }, signal });
      if (response.status === 429 && attempt < RATE_RETRIES) {
        await response.body?.cancel();
        await sleep(RATE_WAIT_MS + attempt * 100, signal);
        continue;
      }
      if (!response.ok) {
        await response.body?.cancel();
        // the status alone: nothing of the request or the key is in an error
        throw new Error(`news search answered ${response.status}`);
      }
      fees.push(GNEWS_FEE_USD);
      return gnewsItems(await response.json());
    }
  };
  return {
    feeUsd: GNEWS_FEE_USD,
    search: async (query, limit, signal) => {
      const fees: number[] = [];
      const late = new AbortController();
      const timer = setTimeout(() => late.abort(new Error("news search timed out")), SEARCH_TIMEOUT_MS);
      const guard = AbortSignal.any([signal, late.signal]);
      try {
        let found = await ask(query, limit, DAY_MS, guard, fees);
        for (const days of [7, 30]) {
          if (found.length >= THIN) {
            break;
          }
          found = await ask(query, limit, days * DAY_MS, guard, fees);
        }
        return { items: found, calls: fees.length, fees };
      } catch (error) {
        if (signal.aborted) {
          throw error;
        }
        throw new GnewsFailure(error instanceof Error && /^news search answered \d+$/u.test(error.message) ? error.message : "news search failed", {
          fees,
          cause: error,
        });
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

/** GNews would not answer a request: the status alone, so a caller can stop at a 403 (the day's requests used) or a 429 (too fast). */
export class GnewsRefused extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`news search answered ${status}`);
    this.name = "GnewsRefused";
    this.status = status;
  }
}

/** The categories GNews's top headlines come in. */
export const GNEWS_CATEGORIES = ["general", "world", "business", "technology", "science", "entertainment", "sports", "health"] as const;
export type GnewsCategory = (typeof GNEWS_CATEGORIES)[number];

async function once(url: string, key: string, send: NewsFetch, signal: AbortSignal): Promise<NewsItem[]> {
  // the key rides in a header, never in the address, so no log or error line of a request can carry it
  const response = await send(url, { headers: { accept: "application/json", "x-api-key": key }, signal });
  if (!response.ok) {
    await response.body?.cancel();
    throw new GnewsRefused(response.status);
  }
  return gnewsItems(await response.json());
}

/**
 * One request for the day's top headlines in a category, newest first: public stories for the shared pool, not for any person. One request is one
 * fee and no retry: a refusal is thrown as it came (`GnewsRefused`) so the pool can stop for the day at a 403.
 */
export function topHeadlines(
  key: string,
  send: NewsFetch,
  ask: { readonly category: GnewsCategory; readonly max?: number; readonly signal: AbortSignal },
): Promise<NewsItem[]> {
  const params = new URLSearchParams({
    category: ask.category,
    lang: "en",
    max: String(Math.min(Math.max(ask.max ?? MAX_PER_REQUEST, 1), MAX_PER_REQUEST)),
    nullable: "description,image",
  });
  return once(`${HEADLINES_ENDPOINT}?${params}`, key, send, ask.signal);
}

/** One request for the stories on a topic in the last `windowMs`, newest first, with no widening and no retry (for the shared pool). */
export function recentOn(
  key: string,
  send: NewsFetch,
  ask: { readonly query: string; readonly windowMs: number; readonly max?: number; readonly signal: AbortSignal },
  now: () => number = Date.now,
): Promise<NewsItem[]> {
  const params = new URLSearchParams({
    q: ask.query,
    lang: "en",
    max: String(Math.min(Math.max(ask.max ?? MAX_PER_REQUEST, 1), MAX_PER_REQUEST)),
    from: new Date(now() - ask.windowMs).toISOString(),
    sortby: "publishedAt",
    nullable: "description,image",
  });
  return once(`${ENDPOINT}?${params}`, key, send, ask.signal);
}
