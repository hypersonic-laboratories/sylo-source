// The tools the feed's reader is handed: a web search whose query is checked before it leaves, a page read that opens only an address a search
// returned this run, and a write that is only checked for shape (the post is checked again, against what was read, before it is kept).
// The search provider sees the queries and nothing else, so what the check refuses never leaves: it names the reason, never the query.
import { CommandError } from "@sylo/cli/command";
import type { WebSearch } from "@sylo/cli/context";
import { FetchError, type FetchResult, fetchModelError, type GuardedFetch } from "@sylo/cli/guarded-fetch";
import { describePage, shapeResults } from "@sylo/cli/namespaces/web";
import { canonicalUrl, clip, type QueryContext, queryCheck, type ReadPage } from "@sylo/loop/feed-checks";
import { HTML_MAX, type ImageCandidate, imageCandidates } from "@sylo/loop/feed-media";
import { type ReaderDraft, readerDraftSchema } from "@sylo/loop/feed-plan";
import { ReaderToolError, type ReaderTools } from "./feed-reader.ts";

const SEARCH_RESULTS = 5;
/** The most characters of a page the reader is given: a page is outside text of any size, and every later step carries it again. */
const PAGE_CHARS = 8000;
const TITLE_LINE = /^Title: (.*)$/mu;
export const ACCEPT = "text/html,application/xhtml+xml,application/xml;q=0.9,text/plain;q=0.8,*/*;q=0.5";

export interface ToolsHost {
  readonly search: WebSearch;
  readonly fetch: GuardedFetch;
  readonly query: QueryContext;
  /** The plan item's own queries, each already through the query check: the only ones the reader may search, so a page cannot steer it to others. */
  readonly planned: readonly string[];
  /** Told of each search kept from leaving, by reason code: counts for the log. */
  readonly refused: (reason: string) => void;
  /** Takes the fee of the searches since the last call and counts it against the edition's budget. */
  readonly settle: () => void;
  /** Whether the edition's budget has room for one more search, which this takes the place of until `settle` is called for it. */
  readonly maySearch: () => boolean;
}

/**
 * What one run has seen: the addresses a search returned (the only ones the reader may open), by canonical address and as returned, and the
 * pages it read, in the order it first read them, each at the address the search returned for it. A page is fetched at that address, never at
 * a string the model wrote: the canonical form drops parameters, so the model's own could carry anything out. A source is a number into
 * `pages` (from 1), so no address a post keeps was written by the model.
 *
 * `images` holds what each page offered for a picture, by the address the page was read at (a page's `url`): the address that answered after
 * the guarded redirects, and the candidates read from the page's markup by code. It is for the edition's choice of pictures alone: no tool
 * result carries it, so the model never sees an address of a picture and cannot pick, alter or invent one.
 */
export interface ReadLog {
  readonly found: Map<string, string>;
  readonly pages: ReadPage[];
  readonly numbers: Map<string, number>;
  readonly images: Map<string, PageImages>;
  /** The text the model was given for each page of `pages`, in step with it: what a card's figures are checked against. In memory for the run only. */
  readonly texts: string[];
}

/** The pictures a page read this run offered, and the address that answered for it, which they are judged against. */
export interface PageImages {
  readonly pageUrl: string;
  readonly candidates: readonly ImageCandidate[];
}

export function newReadLog(): ReadLog {
  return { found: new Map(), pages: [], numbers: new Map(), images: new Map(), texts: [] };
}

export function readerTools(host: ToolsHost, log: ReadLog): ReaderTools & { readonly draft: () => ReaderDraft | undefined } {
  let draft: ReaderDraft | undefined;
  return {
    draft: () => draft,
    search: (query, signal) => searchOnce(host, log, query, signal),
    read: (url, signal) => readOnce(host, log, url, signal),
    write(args) {
      const parsed = readerDraftSchema.safeParse(args);
      if (!parsed.success) {
        return { ok: false, problem: "feed_write takes title, body, sources (1 to 3 numbers of pages you read) and storyKey." };
      }
      draft = parsed.data;
      return { ok: true, draft: parsed.data };
    },
  };
}

async function searchOnce(host: ToolsHost, log: ReadLog, query: string, signal: AbortSignal): Promise<string> {
  const checked = queryCheck(query, host.query);
  if (!checked.ok) {
    host.refused(checked.reason);
    throw new ReaderToolError("error not_allowed: That search can't go out. Search for the topic alone, in a few words, naming no person or place.");
  }
  const planned = host.planned.find((each) => each.toLowerCase() === checked.query.toLowerCase());
  if (planned === undefined) {
    host.refused("unplanned");
    throw new ReaderToolError("error not_allowed: Search only the queries in the plan item, written exactly as given.");
  }
  // Asked last, and answered by `settle` once it is out: the two are a pair, which the budget counts searches in the air by.
  if (!host.maySearch()) {
    throw new ReaderToolError("error spent: No more searches in this edition.");
  }
  let found: Awaited<ReturnType<WebSearch["search"]>>;
  try {
    // The planned string itself goes out, not the reader's spelling of it, which could carry something in its capitals.
    found = await host.search.search({ query: planned, limit: SEARCH_RESULTS, sites: [] }, signal);
  } catch (error) {
    throw toolError(error);
  } finally {
    host.settle();
  }
  const results = shapeResults(found, SEARCH_RESULTS);
  for (const result of results) {
    const key = canonicalUrl(result.url);
    if (key !== undefined && !log.found.has(key)) {
      log.found.set(key, result.url);
    }
  }
  return results.length === 0
    ? "No results."
    : results.map((result, index) => `${index + 1}. ${result.title}\n   ${result.url}${result.snippet === "" ? "" : `\n   ${result.snippet}`}`).join("\n\n");
}

async function readOnce(host: ToolsHost, log: ReadLog, url: string, signal: AbortSignal): Promise<string> {
  const key = canonicalUrl(url);
  const returned = key === undefined ? undefined : log.found.get(key);
  if (key === undefined || returned === undefined) {
    throw new ReaderToolError("error not_allowed: Open only a page a search of yours returned.");
  }
  let text: string;
  let offered: PageImages | undefined;
  try {
    const page = await host.fetch(returned, { signal, accept: ACCEPT });
    // The raw markup, before `describePage` turns it into the text the model gets.
    offered = pictureCandidates(page);
    text = clip(describePage(page), PAGE_CHARS);
  } catch (error) {
    throw toolError(error);
  }
  if (offered !== undefined && !log.images.has(returned)) {
    log.images.set(returned, offered);
  }
  let number = log.numbers.get(key);
  if (number === undefined) {
    const title = text.match(TITLE_LINE)?.[1] ?? "";
    log.pages.push({ url: returned, title, site: siteOf(returned) });
    // The page's own words, not the Title and Address lines above them: a number in the address would ground a figure the page never says.
    log.texts.push(text.includes("\n\n") ? text.slice(text.indexOf("\n\n") + 2) : text);
    number = log.pages.length;
    log.numbers.set(key, number);
  }
  return `Page ${number}\n${text}`;
}

// The candidates of a page that answered with HTML, judged against the address that answered. Reading them never fails the page read.
export function pictureCandidates(page: FetchResult): PageImages | undefined {
  if (page.status < 200 || page.status > 299 || !/html/iu.test(page.contentType ?? "")) {
    return undefined;
  }
  try {
    const html = new TextDecoder().decode(page.body.subarray(0, HTML_MAX));
    const candidates = imageCandidates(html, page.url);
    return candidates.length === 0 ? undefined : { pageUrl: page.url, candidates };
  } catch {
    return undefined;
  }
}

// What the model is told of a failed call: the refusal's code and message, nothing of the address or query.
function toolError(error: unknown): unknown {
  if (error instanceof FetchError) {
    const refusal = fetchModelError(error);
    return new ReaderToolError(`error ${refusal.code}: ${refusal.message}`, { cause: error });
  }
  if (error instanceof CommandError) {
    return new ReaderToolError(`error ${error.error.code}: ${error.error.message}`, { cause: error });
  }
  return error;
}

export function siteOf(address: string): string {
  try {
    return new URL(address).hostname.replace(/^www\./u, "");
  } catch {
    return "";
  }
}
