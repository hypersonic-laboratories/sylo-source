// Where the shared story pool gets its stories (news-pool.ts): GNews's top headlines by category and its search for a seed list of broad topics, the
// outlets' own RSS feeds, and the aggregators' front pages (Techmeme, Hacker News, Google News), polled every few minutes so a story that breaks is
// in the pool within the hour. Everything here is public data fetched for everyone: no request carries anything about a person, and the module has
// no idea one exists.
//
// A feed's text is untrusted: it is parsed with fixed patterns, cut to length and compared; nothing in it is ever followed. A story needs a headline and
// an https address. The aggregators are signals as much as sources: a story's place on a front page says how much it matters.

import { canonicalUrl } from "@sylo/loop/feed-checks";
import { IMAGE_MIN_HEIGHT, IMAGE_MIN_WIDTH, notTheStory } from "@sylo/loop/feed-media";
import { registrableDomain } from "@sylo/protocol/box/registrable-domain";
import { type GnewsCategory, recentOn, topHeadlines } from "./model/news-gnews.ts";
import type { NewsItem } from "./model/news-search.ts";
import { keptAddress } from "./news-pool-pictures.ts";
import { decode } from "./news-pool-text.ts";

export { decode };

/** Where a story came from: GNews, an outlet's own feed, Techmeme or Hacker News (an aggregator's pick of the day), Google News (a signal only, its addresses redirect). */
export type StoryKind = "gnews" | "rss" | "techmeme" | "hn" | "google";

/** A story as the pool takes it in. Public data. */
export interface PoolStory {
  readonly url: string;
  readonly title: string;
  readonly description: string;
  readonly source: string;
  readonly publishedAt: number;
  readonly image?: string | undefined;
  /** What it was fetched under: a GNews category, a seed topic or a feed's section, as a lower-case label (`iconOf` in feed-choose.ts draws it). */
  readonly topic: string;
  readonly kind: StoryKind;
  /** Its place on the aggregator's page, from 1, for a story an aggregator carries. */
  readonly rank?: number | undefined;
}

export type Send = (url: string, init: RequestInit) => Promise<Response>;

const TITLE_MAX = 200;
const DESCRIPTION_MAX = 600;
const SOURCE_MAX = 80;
const FEED_BYTES_MAX = 900_000;
/** The most items one feed body is read for: a news feed lists a few dozen, and a body of thousands is not one. */
const ITEMS_MAX = 100;
const FEED_TIMEOUT_MS = 10_000;
const USER_AGENT = "Mozilla/5.0 (compatible; SyloNewsPool/1.0)";

// ── GNews ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A GNews request the pool makes in a run. */
export type GnewsJob =
  | { readonly id: string; readonly topic: string; readonly category: GnewsCategory }
  | { readonly id: string; readonly topic: string; readonly query: string };

/** The categories of GNews's top headlines, then about 25 broad topics, each searched over the last 12 hours. A multi-word topic is a phrase. */
export const GNEWS_JOBS: readonly GnewsJob[] = [
  { id: "top:general", topic: "general", category: "general" },
  { id: "top:world", topic: "world", category: "world" },
  { id: "top:business", topic: "business", category: "business" },
  { id: "top:technology", topic: "technology", category: "technology" },
  { id: "top:science", topic: "science", category: "science" },
  { id: "top:entertainment", topic: "entertainment", category: "entertainment" },
  { id: "top:sports", topic: "sports", category: "sports" },
  { id: "top:health", topic: "health", category: "health" },
  { id: "search:ai", topic: "ai", query: "AI" },
  { id: "search:startups", topic: "startups", query: "startups" },
  { id: "search:apple", topic: "apple", query: "Apple" },
  { id: "search:google", topic: "google", query: "Google" },
  { id: "search:microsoft", topic: "microsoft", query: "Microsoft" },
  { id: "search:games", topic: "games", query: "video games" },
  { id: "search:art market", topic: "art market", query: '"art market"' },
  { id: "search:film", topic: "film", query: "film" },
  { id: "search:television", topic: "television", query: "television" },
  { id: "search:music", topic: "music", query: "music" },
  { id: "search:climate", topic: "climate", query: "climate" },
  { id: "search:space", topic: "space", query: "space" },
  { id: "search:london", topic: "london", query: "London" },
  { id: "search:san francisco", topic: "san francisco", query: '"San Francisco"' },
  { id: "search:new york", topic: "new york", query: '"New York"' },
  { id: "search:crypto", topic: "crypto", query: "cryptocurrency" },
  { id: "search:electric vehicles", topic: "electric vehicles", query: '"electric vehicles"' },
  { id: "search:cybersecurity", topic: "cybersecurity", query: "cybersecurity" },
  { id: "search:robotics", topic: "robotics", query: "robotics" },
  { id: "search:formula 1", topic: "formula 1", query: '"Formula 1"' },
  { id: "search:football", topic: "football", query: "football" },
  { id: "search:tennis", topic: "tennis", query: "tennis" },
  { id: "search:food", topic: "food", query: "restaurants" },
  { id: "search:travel", topic: "travel", query: "travel" },
  { id: "search:fashion", topic: "fashion", query: "fashion" },
  { id: "search:design", topic: "design", query: "architecture" },
  { id: "search:books", topic: "books", query: "books" },
  { id: "search:venture capital", topic: "venture capital", query: '"venture capital"' },
  { id: "search:open source", topic: "open source", query: '"open source"' },
] as const;

const SEARCH_WINDOW_MS = 12 * 3_600_000;

function storyOfNews(item: NewsItem, topic: string): PoolStory {
  const at = item.at === undefined ? Number.NaN : Date.parse(item.at);
  return {
    url: item.url,
    title: item.title,
    description: item.snippet,
    source: item.source,
    publishedAt: Number.isNaN(at) ? 0 : at,
    image: pictureAddress(item.image),
    topic,
    kind: "gnews",
  };
}

/** One GNews request: the stories and nothing else. A refusal is thrown as `GnewsRefused`. */
export async function runGnewsJob(job: GnewsJob, key: string, send: Send, signal: AbortSignal, now: () => number): Promise<PoolStory[]> {
  const items =
    "category" in job
      ? await topHeadlines(key, send, { category: job.category, signal })
      : await recentOn(key, send, { query: job.query, windowMs: SEARCH_WINDOW_MS, signal }, now);
  return items.map((item) => storyOfNews(item, job.topic));
}

// ── Feeds ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A feed the pool polls. `topic` is the section's label; `outlet` names the publisher when the feed's items do not. */
export interface Feed {
  readonly id: string;
  readonly url: string;
  readonly kind: Exclude<StoryKind, "gnews">;
  readonly outlet: string;
  readonly topic: string;
}

/** The feeds polled every run: tech, AI, business, world and sport outlets, a few for each of the topics a new person can pick, then the aggregators. Each is an outlet's own public feed. */
export const FEEDS: readonly Feed[] = [
  { id: "verge", url: "https://www.theverge.com/rss/index.xml", kind: "rss", outlet: "The Verge", topic: "technology" },
  { id: "techcrunch", url: "https://techcrunch.com/feed/", kind: "rss", outlet: "TechCrunch", topic: "technology" },
  { id: "ars", url: "https://feeds.arstechnica.com/arstechnica/index", kind: "rss", outlet: "Ars Technica", topic: "technology" },
  { id: "wired", url: "https://www.wired.com/feed/rss", kind: "rss", outlet: "Wired", topic: "technology" },
  { id: "engadget", url: "https://www.engadget.com/rss.xml", kind: "rss", outlet: "Engadget", topic: "technology" },
  { id: "mit", url: "https://www.technologyreview.com/feed/", kind: "rss", outlet: "MIT Technology Review", topic: "ai" },
  // biome-ignore lint/security/noSecrets: a public feed address, not a secret.
  { id: "cnbc", url: "https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=100003114", kind: "rss", outlet: "CNBC", topic: "business" },
  { id: "bloomberg", url: "https://feeds.bloomberg.com/markets/news.rss", kind: "rss", outlet: "Bloomberg", topic: "business" },
  { id: "wsj-world", url: "https://feeds.a.dj.com/rss/RSSWorldNews.xml", kind: "rss", outlet: "The Wall Street Journal", topic: "world" },
  { id: "wsj-tech", url: "https://feeds.a.dj.com/rss/RSSWSJD.xml", kind: "rss", outlet: "The Wall Street Journal", topic: "technology" },
  { id: "bbc-world", url: "https://feeds.bbci.co.uk/news/world/rss.xml", kind: "rss", outlet: "BBC News", topic: "world" },
  { id: "bbc-tech", url: "https://feeds.bbci.co.uk/news/technology/rss.xml", kind: "rss", outlet: "BBC News", topic: "technology" },
  { id: "bbc-business", url: "https://feeds.bbci.co.uk/news/business/rss.xml", kind: "rss", outlet: "BBC News", topic: "business" },
  { id: "bbc-sport", url: "https://feeds.bbci.co.uk/sport/rss.xml", kind: "rss", outlet: "BBC Sport", topic: "sports" },
  { id: "guardian-world", url: "https://www.theguardian.com/world/rss", kind: "rss", outlet: "The Guardian", topic: "world" },
  { id: "guardian-tech", url: "https://www.theguardian.com/technology/rss", kind: "rss", outlet: "The Guardian", topic: "technology" },
  { id: "guardian-business", url: "https://www.theguardian.com/business/rss", kind: "rss", outlet: "The Guardian", topic: "business" },
  { id: "nyt-world", url: "https://rss.nytimes.com/services/xml/rss/nyt/World.xml", kind: "rss", outlet: "The New York Times", topic: "world" },
  { id: "nyt-tech", url: "https://rss.nytimes.com/services/xml/rss/nyt/Technology.xml", kind: "rss", outlet: "The New York Times", topic: "technology" },
  { id: "nyt-business", url: "https://rss.nytimes.com/services/xml/rss/nyt/Business.xml", kind: "rss", outlet: "The New York Times", topic: "business" },
  { id: "npr", url: "https://feeds.npr.org/1001/rss.xml", kind: "rss", outlet: "NPR", topic: "general" },
  { id: "aljazeera", url: "https://www.aljazeera.com/xml/rss/all.xml", kind: "rss", outlet: "Al Jazeera", topic: "world" },
  { id: "espn", url: "https://www.espn.com/espn/rss/news", kind: "rss", outlet: "ESPN", topic: "sports" },
  // The topics a new person can pick on the Feed's first day (Technology, Science, Business, Money, Sports, Music, Movies and TV, Food, Travel, Health, Games, World
  // news): the outlets above are tech, business, world and sport, so the rest were left to GNews's seeded searches, a few stories a round. Each is an outlet's own public feed.
  { id: "guardian-food", url: "https://www.theguardian.com/food/rss", kind: "rss", outlet: "The Guardian", topic: "food" },
  { id: "nyt-dining", url: "https://rss.nytimes.com/services/xml/rss/nyt/DiningandWine.xml", kind: "rss", outlet: "The New York Times", topic: "food" },
  { id: "bon-appetit", url: "https://www.bonappetit.com/feed/rss", kind: "rss", outlet: "Bon Appétit", topic: "food" },
  { id: "nyt-travel", url: "https://rss.nytimes.com/services/xml/rss/nyt/Travel.xml", kind: "rss", outlet: "The New York Times", topic: "travel" },
  { id: "cntraveler", url: "https://www.cntraveler.com/feed/rss", kind: "rss", outlet: "Condé Nast Traveler", topic: "travel" },
  { id: "skift", url: "https://skift.com/feed/", kind: "rss", outlet: "Skift", topic: "travel" },
  { id: "guardian-music", url: "https://www.theguardian.com/music/rss", kind: "rss", outlet: "The Guardian", topic: "music" },
  { id: "pitchfork", url: "https://pitchfork.com/feed/feed-news/rss", kind: "rss", outlet: "Pitchfork", topic: "music" },
  { id: "variety", url: "https://variety.com/feed/", kind: "rss", outlet: "Variety", topic: "film" },
  { id: "nyt-movies", url: "https://rss.nytimes.com/services/xml/rss/nyt/Movies.xml", kind: "rss", outlet: "The New York Times", topic: "film" },
  { id: "guardian-health", url: "https://www.theguardian.com/society/health/rss", kind: "rss", outlet: "The Guardian", topic: "health" },
  { id: "nyt-health", url: "https://rss.nytimes.com/services/xml/rss/nyt/Health.xml", kind: "rss", outlet: "The New York Times", topic: "health" },
  { id: "guardian-games", url: "https://www.theguardian.com/games/rss", kind: "rss", outlet: "The Guardian", topic: "games" },
  { id: "nyt-science", url: "https://rss.nytimes.com/services/xml/rss/nyt/Science.xml", kind: "rss", outlet: "The New York Times", topic: "science" },
  { id: "techmeme", url: "https://www.techmeme.com/feed.xml", kind: "techmeme", outlet: "Techmeme", topic: "technology" },
  // biome-ignore lint/security/noSecrets: a public feed address, not a secret.
  { id: "hn", url: "https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=30", kind: "hn", outlet: "Hacker News", topic: "technology" },
  { id: "google-top", url: "https://news.google.com/rss?hl=en-US&gl=US&ceid=US:en", kind: "google", outlet: "Google News", topic: "general" },
  {
    id: "google-tech",
    url: "https://news.google.com/rss/headlines/section/topic/TECHNOLOGY?hl=en-US&gl=US&ceid=US:en",
    kind: "google",
    outlet: "Google News",
    topic: "technology",
  },
  {
    id: "google-business",
    url: "https://news.google.com/rss/headlines/section/topic/BUSINESS?hl=en-US&gl=US&ceid=US:en",
    kind: "google",
    outlet: "Google News",
    topic: "business",
  },
] as const;

/** What a feed said last time it answered: sent back so an unchanged feed costs a 304. */
export interface FeedMark {
  readonly etag?: string | undefined;
  readonly modified?: string | undefined;
}

export interface FeedAnswer {
  readonly stories: PoolStory[];
  readonly mark: FeedMark;
  /** The feed said nothing had changed. */
  readonly unchanged: boolean;
}

/** One poll of a feed. Throws on a refusal or a feed that cannot be read; the caller counts it and goes on. */
/** A response's text, read until `max` bytes and no further: a feed that goes on is cut off, not held in memory. */
async function readCapped(response: Response, max: number): Promise<string> {
  const reader = response.body?.getReader();
  if (reader === undefined) {
    return "";
  }
  const decoder = new TextDecoder();
  let out = "";
  let read = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    read += value.byteLength;
    out += decoder.decode(value, { stream: true });
    if (read >= max) {
      await reader.cancel();
      break;
    }
  }
  return out + decoder.decode();
}

export async function pollFeed(feed: Feed, mark: FeedMark, send: Send, signal: AbortSignal, now: () => number): Promise<FeedAnswer> {
  const headers: Record<string, string> = {
    accept: "application/rss+xml, application/atom+xml, application/xml, application/json;q=0.9, */*;q=0.5",
    "user-agent": USER_AGENT,
  };
  if (mark.etag !== undefined) {
    headers["if-none-match"] = mark.etag;
  }
  if (mark.modified !== undefined) {
    headers["if-modified-since"] = mark.modified;
  }
  const response = await send(feed.url, { headers, signal: AbortSignal.any([signal, AbortSignal.timeout(FEED_TIMEOUT_MS)]), redirect: "follow" });
  if (response.status === 304) {
    await response.body?.cancel();
    return { stories: [], mark, unchanged: true };
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`feed answered ${response.status}`);
  }
  const text = await readCapped(response, FEED_BYTES_MAX);
  const next = { etag: response.headers.get("etag") ?? undefined, modified: response.headers.get("last-modified") ?? undefined };
  const stories = storiesOf(text, feed, now());
  return { stories, mark: next, unchanged: false };
}

function storiesOf(text: string, feed: Feed, now: number): PoolStory[] {
  if (feed.kind === "hn") {
    return parseHn(text, feed, now);
  }
  return feed.kind === "techmeme" ? parseTechmeme(text, feed, now) : parseFeed(text, feed, now);
}

// ── Reading text ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * `text` up to the end of its last `closing` match. With a close ahead of every opening, a lazy match ends at the first one after it, so no start scans to the
 * end of the text and fails: a body of unclosed openings costs its length, not its square.
 */
function upToLastClose(text: string, closing: string): string {
  let end = 0;
  for (const found of text.matchAll(new RegExp(closing, "giu"))) {
    end = found.index + found[0].length;
  }
  return text.slice(0, end);
}

/** `pattern` replaced by `by` in `text`, where a close of the pattern lies ahead of every opening (the rest is left as it is). */
function replaceClosed(text: string, closing: string, pattern: RegExp, by: string): string {
  const head = upToLastClose(text, closing);
  return head.replace(pattern, by) + text.slice(head.length);
}

/** Markup to plain text: tags gone, entities read, space made single. */
export function plainOf(markup: string, max: number): string {
  const unwrapped = replaceClosed(markup, "\\]\\]>", /<!\[CDATA\[([\s\S]*?)\]\]>/gu, "$1");
  const unscripted = replaceClosed(decode(unwrapped), "</script>", /<script[\s\S]*?<\/script>/giu, " ");
  const once = replaceClosed(unscripted, "</style>", /<style[\s\S]*?<\/style>/giu, " ");
  // an entity-escaped tag (as a feed that escaped its markup writes it) is read once more
  const stripped = once.replace(/<\/?(?:p|br|div|li|ul|ol|h[1-6]|tr|td|table|blockquote|figure|figcaption)(?:\s[^<>]*)?\/?>/giu, " ").replace(/<[^<>]*>/gu, "");
  return decode(stripped).replace(/\s+/gu, " ").trim().slice(0, max);
}

const https = (value: string | undefined): string | undefined => {
  if (value === undefined) {
    return undefined;
  }
  const cleaned = decode(value).trim();
  return /^https:\/\/[^\s]+$/u.test(cleaned) && cleaned.length <= 2000 ? cleaned : undefined;
};

/** The base an address is judged against: a feed's picture must be absolute, so none of this is used to resolve one. */
const FEED_BASE = "https://feed.invalid/";

/**
 * A picture address a feed (or an item's markup) offers, if it may be kept: absolute https, and held to the rules every picture address of the pool is held to
 * (`keptAddress`: a public name, no port, no credentials, no markup, a file a photo can be, not a logo) so an address no person's copy can use is never counted as a picture.
 */
function pictureAddress(raw: string | undefined): string | undefined {
  return https(raw) === undefined ? undefined : keptAddress(raw ?? "", FEED_BASE);
}

/** The groups of a pattern's first match in `text`, none when it doesn't match. */
function groupsOf(pattern: RegExp, text: string): readonly (string | undefined)[] {
  return text.match(pattern) ?? [];
}

function elementOf(block: string, name: string): string | undefined {
  return groupsOf(new RegExp(`<${name}(?:\\s[^<>]*)?>([\\s\\S]*?)</${name}>`, "iu"), upToLastClose(block, `</${name}>`))[1];
}

function attributeOf(block: string, name: string, attribute: string, filter?: RegExp): string | undefined {
  for (const tag of block.matchAll(new RegExp(`<${name}\\s[^<>]*?>`, "giu"))) {
    if (filter !== undefined && !filter.test(tag[0])) {
      continue;
    }
    const value = groupsOf(new RegExp(`\\s${attribute}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "iu"), tag[0]);
    const text = value[1] ?? value[2];
    if (text !== undefined) {
      return text;
    }
  }
  return undefined;
}

/** The least width the feed card's picture is kept at (`IMAGE_MIN_WIDTH`): a smaller one is refused when a person's copy is made, so the pool does not offer it. */
const PICTURE_WIDTH_MIN = IMAGE_MIN_WIDTH;
/** Among pictures wide enough, the one nearest this is taken: a card shows one at the column's width, and a larger file only costs more to move. */
const PICTURE_WIDTH_WANTED = 1000;

interface Offered {
  readonly url: string;
  readonly width: number | undefined;
}

function numberAttribute(tag: string, attribute: string): number | undefined {
  const value = groupsOf(new RegExp(`\\s${attribute}\\s*=\\s*(?:"(\\d{1,5})"|'(\\d{1,5})')`, "iu"), tag);
  const parsed = Number(value[1] ?? value[2]);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

/** The pictures a block's own fields offer: a media element or an enclosure, each with the width it says. */
function offeredBy(block: string): Offered[] {
  const offered: Offered[] = [];
  for (const [name, filter] of [
    ["media:content", /medium="image"|type="image|\.(?:jpe?g|png|webp)/iu],
    ["media:thumbnail", undefined],
    ["enclosure", /type="image/iu],
  ] as const) {
    for (const tag of block.matchAll(new RegExp(`<${name}\\s[^<>]*?>`, "giu"))) {
      if (filter !== undefined && !filter.test(tag[0])) {
        continue;
      }
      const url = pictureAddress(attributeOf(tag[0], name, "url"));
      if (url !== undefined) {
        offered.push({ url, width: numberAttribute(tag[0], "width") });
      }
    }
  }
  return offered;
}

/** BBC's feed offers its 240 pixel picture; the same file at 800 is its own size for a card, and what a width of 800 stands for. */
function widened(each: Offered): Offered {
  const wider = each.url.replace(/(^https:\/\/ichef\.bbci\.co\.uk\/ace\/standard\/)(\d+)(\/)/u, (whole, head: string, size: string, tail: string) =>
    Number(size) < 800 ? `${head}800${tail}` : whole,
  );
  return wider === each.url ? each : { url: wider, width: 800 };
}

/** Whether a picture's address is a logo, an icon or a stock library's, by the same rule the choice of a post's picture applies. */
function usable(url: string | undefined): string | undefined {
  return url === undefined || notTheStory(url) ? undefined : url;
}

/** The picture of a block's own fields: the one nearest a card's width among those that are wide enough, one of unsaid width when none says. */
function namedImage(block: string): string | undefined {
  const offered = offeredBy(block)
    .map(widened)
    .filter((each) => usable(each.url) !== undefined);
  const wide = offered.filter((each) => each.width !== undefined && each.width >= PICTURE_WIDTH_MIN);
  if (wide.length > 0) {
    return wide.sort((a, b) => Math.abs((a.width ?? 0) - PICTURE_WIDTH_WANTED) - Math.abs((b.width ?? 0) - PICTURE_WIDTH_WANTED))[0]?.url;
  }
  return offered.find((each) => each.width === undefined)?.url;
}

/**
 * An element's body as markup: the entities of text outside a CDATA section read, and the content of a CDATA section taken as it is. Inside CDATA an entity is
 * literal text, so `&lt;img src=...&gt;` there is a sample of markup in an article about markup, not an image of the item. A CDATA section with no end is text.
 */
function markupOf(body: string): string {
  const open = "<![CDATA[";
  const close = "]]>";
  let out = "";
  let at = 0;
  for (;;) {
    const start = body.indexOf(open, at);
    const end = start < 0 ? -1 : body.indexOf(close, start + open.length);
    if (end < 0) {
      return out + decode(body.slice(at));
    }
    out += decode(body.slice(at, start)) + body.slice(start + open.length, end);
    at = end + close.length;
  }
}

/** The first picture in an item's own markup that is wide enough, in whichever of its bodies carries one (a feed's summary may be bare where its content is not). */
function markupImage(block: string): string | undefined {
  for (const name of ["content:encoded", "description", "summary", "content"]) {
    const markup = markupOf(elementOf(block, name) ?? "");
    for (const tag of markup.matchAll(/<img\s[^<>]*>/giu)) {
      const width = numberAttribute(tag[0], "width");
      const height = numberAttribute(tag[0], "height");
      if ((width !== undefined && width < PICTURE_WIDTH_MIN) || (height !== undefined && height < IMAGE_MIN_HEIGHT)) {
        continue;
      }
      const found = usable(pictureAddress(groupsOf(/\ssrc\s*=\s*["']([^"']+)["']/iu, tag[0])[1]));
      if (found !== undefined) {
        return found;
      }
    }
  }
  return undefined;
}

function imageOf(block: string): string | undefined {
  return namedImage(block) ?? markupImage(block);
}

function timeOf(value: string | undefined, now: number): number {
  const at = value === undefined ? Number.NaN : Date.parse(decode(value).trim());
  return Number.isNaN(at) ? now : Math.min(at, now);
}

/**
 * The bodies of a feed's `tag` elements, at most `ITEMS_MAX`. The text is cut after its last closing tag first: an opening tag with no close behind it
 * makes the lazy match scan to the end of the body, once per opening tag, so a body of unclosed tags could cost the square of its size.
 */
function blocksOf(xml: string, tag: "item" | "entry"): string[] {
  const pattern = new RegExp(`<${tag}(?:\\s[^<>]*)?>([\\s\\S]*?)</${tag}>`, "giu");
  const found: string[] = [];
  const cut = upToLastClose(xml, `</${tag}>`);
  for (const each of cut.matchAll(pattern)) {
    found.push(each[1] ?? "");
    if (found.length >= ITEMS_MAX) {
      break;
    }
  }
  return found;
}

function blocks(xml: string): string[] {
  const items = blocksOf(xml, "item");
  return items.length > 0 ? items : blocksOf(xml, "entry");
}

function linkOf(block: string): string | undefined {
  const text = elementOf(block, "link");
  const plain = text === undefined ? undefined : plainOf(text, 2000);
  if (plain !== undefined && plain !== "") {
    return https(plain);
  }
  return https(attributeOf(block, "link", "href", /rel=["']alternate["']/iu) ?? attributeOf(block, "link", "href"));
}

/** The stories of an RSS or Atom document; an item without a headline or an https address is skipped. */
export function parseFeed(xml: string, feed: Feed, now: number): PoolStory[] {
  const stories: PoolStory[] = [];
  for (const block of blocks(xml)) {
    const title = plainOf(elementOf(block, "title") ?? "", TITLE_MAX);
    const url = linkOf(block);
    if (title === "" || url === undefined) {
      continue;
    }
    const said = elementOf(block, "description") ?? elementOf(block, "summary") ?? elementOf(block, "content:encoded") ?? elementOf(block, "content") ?? "";
    const when = elementOf(block, "pubDate") ?? elementOf(block, "published") ?? elementOf(block, "updated") ?? elementOf(block, "dc:date");
    if (feed.kind === "google") {
      stories.push(...googleStory(block, title, url, plainOf(said, DESCRIPTION_MAX), feed, timeOf(when, now), stories.length + 1));
      continue;
    }
    stories.push({
      url,
      title,
      description: plainOf(said, DESCRIPTION_MAX),
      source: feed.outlet,
      publishedAt: timeOf(when, now),
      image: imageOf(block),
      topic: feed.topic,
      kind: feed.kind,
    });
  }
  return stories;
}

// Google News's items read "Headline - Publisher" and link to a redirect page of its own: a signal of what matters, with the publisher named, not a page to cite.
function googleStory(block: string, title: string, url: string, said: string, feed: Feed, publishedAt: number, rank: number): PoolStory[] {
  const split = groupsOf(/^(.*\S)\s+-\s+([^-]{2,60})$/u, title);
  const publisher = plainOf(elementOf(block, "source") ?? "", SOURCE_MAX) || (split[2] ?? "").trim();
  return [
    {
      url,
      title: split[1] ?? title,
      description: said.startsWith(title.slice(0, 20)) ? "" : said,
      source: publisher || feed.outlet,
      publishedAt,
      topic: feed.topic,
      kind: "google",
      rank,
    },
  ];
}

/** The stories of Techmeme's feed: the page it links to (not its own permalink), the headline as the page's publisher wrote it and the lead after it. */
export function parseTechmeme(xml: string, feed: Feed, now: number): PoolStory[] {
  const stories: PoolStory[] = [];
  for (const block of blocks(xml)) {
    const markup = decode(elementOf(block, "description") ?? "").replace(/<!\[CDATA\[|\]\]>/gu, "");
    const target = [...markup.matchAll(/<a\s[^<>]*?href\s*=\s*["']([^"']+)["']/giu)].map((each) => each[1] ?? "").find((href) => !/techmeme\.com/iu.test(href));
    const url = https(target);
    const title = plainOf(
      groupsOf(/<b>\s*<a\s[^<>]*>([\s\S]*?)<\/a>\s*<\/b>/iu, upToLastClose(markup, "</a>\\s*</b>"))[1] ?? elementOf(block, "title") ?? "",
      TITLE_MAX,
    );
    if (url === undefined || title === "") {
      continue;
    }
    const after = markup.split(/&mdash;|—/u)[1] ?? "";
    stories.push({
      url,
      title,
      description: plainOf(after, DESCRIPTION_MAX),
      source: outletOf(url),
      publishedAt: timeOf(elementOf(block, "pubDate"), now),
      topic: feed.topic,
      kind: "techmeme",
      rank: stories.length + 1,
    });
  }
  return stories;
}

/** The stories on Hacker News's front page, from its search API: a headline and an address, with the page's place. */
export function parseHn(json: string, feed: Feed, now: number): PoolStory[] {
  let body: unknown;
  try {
    body = JSON.parse(json);
  } catch {
    return [];
  }
  const hits = typeof body === "object" && body !== null && "hits" in body && Array.isArray(body.hits) ? (body.hits as unknown[]) : [];
  return hits.flatMap((hit, index) => hnStory(hit, index, feed, now));
}

function hnStory(hit: unknown, index: number, feed: Feed, now: number): PoolStory[] {
  const r = typeof hit === "object" && hit !== null ? (hit as Record<string, unknown>) : {};
  const url = https(typeof r.url === "string" ? r.url : undefined);
  const title = plainOf(typeof r.title === "string" ? r.title : "", TITLE_MAX);
  if (url === undefined || title === "") {
    return [];
  }
  const seconds = typeof r.created_at_i === "number" ? r.created_at_i * 1000 : Number.NaN;
  return [
    {
      url,
      title,
      description: "",
      source: outletOf(url),
      publishedAt: Number.isNaN(seconds) ? now : Math.min(seconds, now),
      topic: feed.topic,
      kind: "hn",
      rank: index + 1,
    },
  ];
}

// ── Keys ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** One page, one key: the canonical address, so a tracking parameter or an AMP form is the same story. */
export function storyUrl(url: string): string {
  return canonicalUrl(url) ?? url;
}

const SECOND_LEVEL = ["co", "com", "org", "gov", "ac", "net"] as const;

/** The publisher an address belongs to: its site without `www`, and for `bbc.co.uk` or `news.bbc.co.uk` the same `bbc.co.uk`. */
export function outletOf(url: string): string {
  try {
    const labels = new URL(url).hostname
      .toLowerCase()
      .replace(/^www\./u, "")
      .split(".");
    const last = labels.at(-1) ?? "";
    const second = labels.at(-2) ?? "";
    const keep = last.length === 2 && (SECOND_LEVEL as readonly string[]).includes(second) ? 3 : 2;
    return labels.slice(-keep).join(".");
  } catch {
    return "";
  }
}

/**
 * Whose pages are left alone together when one refuses or fails: the publisher, except on a host many people share (`github.io`, `substack.com`, `medium.com` and
 * the like, by the picture rules' list of shared suffixes), where one tenant's refusal says nothing of the next and the key is the whole host.
 */
export function holdOf(url: string): string {
  try {
    return registrableDomain(new URL(url).hostname.toLowerCase()) ?? outletOf(url);
  } catch {
    return outletOf(url);
  }
}
