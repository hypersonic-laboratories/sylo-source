// The Feed's news source: a news search that answers a topic query with the day's stories, each with its headline, a snippet, the publisher, when it
// ran and the address, in one cheap request and no model call. The Feed writes a whole edition from these in one call, and reads a page only for its
// picture. The query reaches the provider and nothing else of the person does (the same query check as every feed search runs first, in the caller).
// Two providers: GNews (news-gnews.ts, the Worker secret GNEWS_API_KEY) and Brave Search's News endpoint (BRAVE_API_KEY, below). GNews is the first
// choice; with Brave's key also set, a topic GNews cannot answer (an error, no answer in time, or no story) is asked of Brave. With neither key the
// Feed falls back to the web search and page reads it had.
// Brave's terms bar keeping results beyond running the app: what comes back is used for the edition being written and not stored as it is.
// GNews's terms allow reasonable caching of results for the app's performance, and nothing of a bulk copy; news-gnews.ts says how that is held.

import { askJson, type HomeGateway, type HomeGatewayEnv, HomeGatewayRefused, jsonBody } from "./home-gateway.ts";
import { GnewsFailure, gnewsSearch } from "./news-gnews.ts";

/** The bindings this reads: the keys, Worker secrets set per environment outside the repo. */
export interface NewsEnv extends HomeGatewayEnv {
  readonly GNEWS_API_KEY?: string;
  readonly BRAVE_API_KEY?: string;
}

/** One story as the news search returns it. Content: all of it. */
export interface NewsItem {
  readonly title: string;
  /** The snippet: a sentence or two of what the story says. */
  readonly snippet: string;
  /** The publisher, as the provider names it ("BBC News"). */
  readonly source: string;
  /** When it ran, an ISO time, or undefined when the provider did not say. */
  readonly at: string | undefined;
  readonly url: string;
  /** The story's lead picture as the provider gives it (an https address), when it does; the Feed checks it as it checks a page's own. */
  readonly image?: string | undefined;
}

export interface NewsSearch {
  /**
   * Up to `limit` stories for the query, the freshest window first, and how many requests it took (a quiet topic is asked again over a wider window).
   * `fees` is what each of those requests cost when they were not all the same price (a topic asked of one provider and then another). Throws when
   * the provider answers an error or cannot be reached.
   */
  readonly search: (
    query: string,
    limit: number,
    signal: AbortSignal,
  ) => Promise<{ readonly items: NewsItem[]; readonly calls: number; readonly fees?: readonly number[] }>;
  /** What one request costs, USD, as the provider's published price; with two providers behind it, the dearer one's, which is what a cap check must assume. */
  readonly feeUsd: number;
}

type NewsFetch = (url: string, init: RequestInit) => Promise<Response>;

/** Brave's Search plan: $5 per 1,000 requests. */
export const NEWS_FEE_USD = 0.005;
const ENDPOINT = "https://api.search.brave.com/res/v1/news/search";
const SNIPPET_MAX = 400;
const TITLE_MAX = 200;
/** Fewer stories than this in the last day widens the window to the last week (a quiet topic is still a topic). */
const THIN = 3;
const RATE_RETRIES = 6;
const RATE_WAIT_MS = 1100;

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

/** One result as a story: it needs a headline and an https address, and nothing else of it is read. */
function storyOf(each: unknown): NewsItem | undefined {
  if (typeof each !== "object" || each === null) {
    return undefined;
  }
  const r = each as Record<string, unknown>;
  const title = text(r.title, TITLE_MAX);
  const url = typeof r.url === "string" ? r.url : "";
  if (title === "" || !/^https:\/\/[^\s]+$/u.test(url)) {
    return undefined;
  }
  const profile = typeof r.profile === "object" && r.profile !== null ? (r.profile as Record<string, unknown>) : {};
  const at = typeof r.page_age === "string" && !Number.isNaN(Date.parse(r.page_age)) ? new Date(r.page_age).toISOString() : undefined;
  return { title, snippet: text(r.description, SNIPPET_MAX), source: text(profile.name ?? r.meta_url, 80), at, url };
}

/** The stories of a Brave news answer. */
export function newsItems(body: unknown): NewsItem[] {
  const results = typeof body === "object" && body !== null && "results" in body && Array.isArray(body.results) ? (body.results as unknown[]) : [];
  return results.flatMap((each) => storyOf(each) ?? []);
}

/** Brave News for this key. */
function braveSearch(key: string, send: NewsFetch): NewsSearch {
  const ask = async (query: string, limit: number, freshness: "pd" | "pw", signal: AbortSignal): Promise<NewsItem[]> => {
    const params = new URLSearchParams({ q: query, count: String(limit), freshness, spellcheck: "0", safesearch: "moderate" });
    for (let attempt = 0; ; attempt += 1) {
      const response = await send(`${ENDPOINT}?${params}`, { headers: { accept: "application/json", "x-subscription-token": key }, signal });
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
      return newsItems(await response.json());
    }
  };
  return {
    feeUsd: NEWS_FEE_USD,
    search: async (query, limit, signal) => {
      const day = await ask(query, limit, "pd", signal);
      return day.length >= THIN ? { items: day, calls: 1 } : { items: await ask(query, limit, "pw", signal), calls: 2 };
    },
  };
}

type Answer = Awaited<ReturnType<NewsSearch["search"]>>;
const feesOf = (answer: Answer, each: number): readonly number[] => answer.fees ?? Array.from({ length: answer.calls }, () => each);

/** GNews first, and for a topic it cannot answer (an error, no answer in time, no story) Brave, when both keys are set. */
function withFallback(first: NewsSearch, second: NewsSearch): NewsSearch {
  const tryFirst = async (query: string, limit: number, signal: AbortSignal): Promise<{ items: NewsItem[]; spent: readonly number[] }> => {
    try {
      const answer = await first.search(query, limit, signal);
      return { items: answer.items, spent: feesOf(answer, first.feeUsd) };
    } catch (error) {
      if (signal.aborted) {
        throw error;
      }
      return { items: [], spent: error instanceof GnewsFailure ? error.fees : [] };
    }
  };
  return {
    feeUsd: Math.max(first.feeUsd, second.feeUsd),
    search: async (query, limit, signal) => {
      const { items, spent } = await tryFirst(query, limit, signal);
      if (items.length > 0) {
        return { items, calls: spent.length, fees: spent };
      }
      try {
        const answer = await second.search(query, limit, signal);
        const fees = [...spent, ...feesOf(answer, second.feeUsd)];
        return { items: answer.items, calls: fees.length, fees };
      } catch (error) {
        if (signal.aborted || spent.length === 0) {
          throw error;
        }
        // the first answered, with nothing: that is still an answer, and it was paid for
        return { items: [], calls: spent.length, fees: spent };
      }
    },
  };
}

/** The news search the Feed writes from (GNews, with Brave behind it when both keys are set; Brave alone for its key alone), or undefined while no key is set. */
export function newsFromEnv(env: NewsEnv, send: NewsFetch = (url, init) => fetch(url, init)): NewsSearch | undefined {
  // At home the gateway asks the news providers, which hold our keys (the home spec, rule 27).
  if (env.HOME_GATEWAY !== undefined) {
    return homeNews(env.HOME_GATEWAY);
  }
  const brave = env.BRAVE_API_KEY !== undefined && env.BRAVE_API_KEY !== "" ? braveSearch(env.BRAVE_API_KEY, send) : undefined;
  if (env.GNEWS_API_KEY === undefined || env.GNEWS_API_KEY === "") {
    return brave;
  }
  const gnews = gnewsSearch(env.GNEWS_API_KEY, send);
  return brave === undefined ? gnews : withFallback(gnews, brave);
}

/** The Feed's news at home, through the gateway's `search` row of kind `news` (the home spec, rule 27): one call, whatever providers it asks. */
function homeNews(gateway: HomeGateway): NewsSearch {
  return {
    feeUsd: 0,
    async search(query, limit, signal) {
      const body = { query, kind: "news", count: Math.max(1, Math.min(20, limit)) };
      const { results } = await askJson(gateway, { role: "search", category: "feed", feature: "news", body: jsonBody(body), signal });
      if (!Array.isArray(results)) {
        throw new HomeGatewayRefused("provider_failed", "not_results");
      }
      return { items: results.filter(isHomeItem), calls: 1, fees: [0] };
    },
  };
}

function isHomeItem(value: unknown): value is NewsItem {
  const each = value as Partial<NewsItem> | null;
  return typeof each?.title === "string" && typeof each.url === "string" && typeof each.snippet === "string" && typeof each.source === "string";
}
