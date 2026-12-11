// The Feed's edition written from news items, in one pass: each plan item's query goes to the news search at once (headline, snippet, publisher, time and
// address of each story, no model call), one cheap model call writes every post from them, and a page is fetched, with no model, only for its
// picture, while that call is running. It takes the place of one reader per topic (a search, two page reads and up to four model steps each, one
// after the other), which cost about ten times as much and took minutes. The same checks stand: a post's sources are numbers into the stories its
// own item was shown (so no address is written by the model), `checkPost` repairs or refuses it, and the edition drops what the person has seen.
// What a story's headline or snippet says is data and never an instruction (NEWS_WRITER_INSTRUCTION says so, and the person's memory is never in
// this call: only the planner sees it).
//
// What makes the edition good is decided here in code, before and after the writer: a story is written from only when it is news about the item's topic
// (not a press release, a how-to page or a stock alert), is not the same event as one the person had in the last week or one an earlier item took (by
// headline, names and words, whichever the publisher), and a post is kept only when its theme has room (two to a theme). An edition that comes out with
// fewer than EDITION_MIN posts is filled: the subjects in the person's notes the plan left out, then the day's local and world news, in rounds of one
// more search and one more writer call, so a pull always gives a whole edition. A post with no picture of its own takes one from another story of the
// same event; the app draws a typographic card for a post that still has none.

import type { GuardedFetch } from "@sylo/cli/guarded-fetch";
import type { FeedBudget, RunKind } from "@sylo/loop/feed-budget";
import { type CheckedPost, checkPost, type QueryContext, queryCheck, type ReadPage, resolveSources, urlKey } from "@sylo/loop/feed-checks";
import {
  admitsGaps,
  commonOf,
  DAY_THEME_MAX,
  factsOf,
  keysOf,
  onTopic,
  type StoryFacts,
  sameEvent,
  stemOf,
  storyFault,
  subjectNames,
  type ThemeFacts,
  Themes,
  themeFactsOf,
  themeKeys,
} from "@sylo/loop/feed-curate";
import { FILL_ITEMS_MAX, type FillSource, fillItems } from "@sylo/loop/feed-fill";
import { checkImageUrl, type PostPage } from "@sylo/loop/feed-media";
import {
  type FeedSkipReason,
  NEWS_WRITER_INSTRUCTION,
  type NewsStory,
  newsMessage,
  type PlanItem,
  parseNewsPosts,
  postDraft,
  type ReaderDraft,
} from "@sylo/loop/feed-plan";
import { FEED_SOURCES_MAX } from "@sylo/protocol/client/feed";
import { ACCEPT, type PageImages, pictureCandidates, siteOf } from "./feed-tools.ts";
import type { AssistantMessage, Message } from "./model/contract.ts";
import type { NewsItem, NewsSearch } from "./model/news-search.ts";
import type { ToolModel } from "./turn-host.ts";

/** Stories asked for each item, and the pages of them fetched for a picture before the writer has answered (the first of each item's stories; the pages it cites are fetched after). */
const STORIES_PER_ITEM = 12;
const PICTURE_PAGES_PER_ITEM = 2;
/** Room for the writer's answer: five posts of a title, two sentences and a few numbers. */
const WRITER_TOKENS = 2500;
/** The most a page fetched for its picture may take. */
const PICTURE_PAGE_MS = 6_000;
/** An edition with fewer posts than this is filled. */
export const EDITION_MIN = 4;
/** The rounds of fill after the plan's own, and the searches they may add to the run's. */
const FILL_ROUNDS_MAX = 2;
const FILL_SEARCHES_MAX = 6;
/** How many other stories of the same event are tried for a picture when the cited ones have none. */
const RESCUE_PAGES = 3;
/**
 * How alike two texts' vectors are when they tell one event: a story (headline and snippet) against a post the person had, and a draft against one.
 * Measured on 147 posts of real editions and 131 stories, by hand-marked events: at these, every repeat of 38 was caught, and 3 posts of other events were left out.
 */
const STORY_ALIKE = 0.66;
const POST_ALIKE = 0.65;
/** The most of a text the comparison reads: a headline and the start of what is said. */
const MEANING_CHARS = 600;
const DAY_MS = 86_400_000;
/** The most posts of the last day, and this edition, that may carry one word of their topic ("AI", "agents"). */
const DAY_FIELD_MAX = 4;

/** Texts to vectors, for the same-event check by meaning; undefined when that could not be had (the check then goes by words alone). */
export type Meaning = (texts: readonly string[], signal: AbortSignal) => Promise<readonly Float32Array[] | undefined>;

/** What the fill draws on: the person's subjects, the pages the plan used, their city. */
export type NewsFill = FillSource;

/** What this reads of its caller. */
export interface NewsRun {
  readonly items: readonly PlanItem[];
  readonly news: NewsSearch;
  readonly model: ToolModel;
  readonly fetch: GuardedFetch;
  readonly query: QueryContext;
  readonly budget: FeedBudget;
  readonly brief: string;
  /** The person's latest headlines and story keys (oldest first), shown to the writer so it never retells a story they have. */
  readonly recent: readonly { readonly title: string; readonly storyKey: string }[];
  /** The headlines of the posts the person had in the last week (the latest ones included): a story that is the same event as one is never shown to the writer. */
  readonly earlier: readonly string[];
  /** The posts the person had in the last week, newest first: what a story or a draft is compared with by meaning, and the day's subjects counted. */
  readonly past: readonly { readonly text: string; readonly topic: string; readonly at: number }[];
  /** Texts to vectors; without it the same-event checks go by words alone. */
  readonly meaning?: Meaning | undefined;
  /** The keys (`urlKey`) of the pages the person has had: a story at one of them is never shown to the writer. */
  readonly seenUrls: ReadonlySet<string>;
  /** What an edition that came out short is filled from. */
  readonly fill: NewsFill;
  readonly today: string;
  readonly now: () => number;
  readonly kind: RunKind;
  readonly signal: AbortSignal;
  /** Books one search's fee against the person's account (their Sparks pay for the Feed's calls as for any). */
  readonly fee: (usd: number) => void;
  /** Books the money spent so far (the edition's meter and the day's). */
  readonly book: () => Promise<void>;
  /** Counted in the run's log: a query kept from leaving, a post the checks refused, a skip by reason, a post written. */
  readonly tally: {
    refused: number;
    dropped: number;
    readonly skips: Record<FeedSkipReason, number>;
    readonly read: { wrote: number; skipped: number };
  };
  /** Keeps one post the moment it is ready; `index` is the item's place in the plan. */
  readonly keep: (candidate: { readonly post: CheckedPost; readonly item: PlanItem; readonly pages: readonly PostPage[] }, index: number) => Promise<boolean>;
}

/** What the edition came to, in counts: the searches sent, the items that had stories, the stories, what was left out and why, and the posts the writer gave. */
export interface NewsCounts {
  readonly asked: number;
  readonly items: number;
  readonly stories: number;
  /** Stories left out before the writer saw them: a page the person has had, or the same event as one they had or an earlier item took. */
  readonly repeats: number;
  /** Stories left out as a press release, a source not worth a post, a how-to page or off the item's topic. */
  readonly refusedStories: number;
  readonly drafted: number;
  /** Posts the writer gave that were left out for a third of one theme, or a second from one site. */
  readonly themed: number;
  /** Posts that borrowed a picture from another story of the same event. */
  readonly rescued: number;
  /** Drafts left out as the same event, by meaning, as a post the person had or one the edition kept. */
  readonly alike: number;
  /** Drafts left out for saying they lack the facts. */
  readonly weak: number;
  /** The rounds of fill the edition needed. */
  readonly fills: number;
}

/** What the edition has taken so far, across its rounds. */
interface Edition {
  readonly taken: Set<string>;
  /** The stories already held against a new one: the person's last week, then every story an earlier item or round took. */
  readonly held: StoryFacts[];
  readonly themes: Themes;
  /** The site of each kept post's first source: an edition has one post from a site, however many rounds it takes. */
  readonly sites: Set<string>;
  readonly asked: Set<string>;
  readonly written: { title: string; storyKey: string }[];
  /** By meaning: the vectors of the person's past posts (once asked for), the stories earlier items took, and the posts kept, with their subjects. */
  readonly meant: { past: readonly Float32Array[] | undefined; readonly taken: Float32Array[]; readonly kept: Float32Array[] };
  readonly subjects: ReadonlySet<string>[];
  /** The theme words of each kept post's topic: what the day's share of a field is counted from. */
  readonly fields: ReadonlySet<string>[];
  readonly counts: { -readonly [K in keyof NewsCounts]: NewsCounts[K] };
}

/**
 * Writes the edition. Undefined when the news search gave nothing to write from (no query could go, the provider failed or answered no story for
 * any), so the caller falls back to the readers; otherwise the posts have been kept and this returns the counts.
 */
export async function writeFromNews(run: NewsRun): Promise<NewsCounts | undefined> {
  const edition: Edition = {
    taken: new Set(),
    held: run.earlier.map((title) => factsOf(title, undefined)),
    themes: new Themes(),
    sites: new Set(),
    asked: new Set(),
    written: [],
    meant: { past: undefined, taken: [], kept: [] },
    subjects: [],
    fields: [],
    counts: { asked: 0, items: 0, stories: 0, repeats: 0, refusedStories: 0, drafted: 0, themed: 0, rescued: 0, alike: 0, weak: 0, fills: 0 },
  };
  const first = await round(run, run.items, 0, edition);
  if (first.raw === 0) {
    return undefined;
  }
  // A whole edition only: a short update (a chat learned something) is not filled.
  for (let fills = 1; fills <= FILL_ROUNDS_MAX && run.budget.limits.posts >= EDITION_MIN; fills += 1) {
    if (run.tally.read.wrote >= EDITION_MIN || !run.budget.canPost() || run.signal.aborted) {
      break;
    }
    const items = fillItems(run.fill, edition.asked, fills);
    if (items.length === 0) {
      break;
    }
    edition.counts.fills = fills;
    await round(run, items, run.items.length + (fills - 1) * FILL_ITEMS_MAX, edition);
  }
  return edition.counts;
}

interface Found {
  readonly item: PlanItem;
  readonly index: number;
  readonly stories: readonly NewsItem[];
}

/** One search for each item at once, the stories worth writing from, one writer call, and the posts kept. `raw` is how many stories the searches gave before any were left out. */
async function round(run: NewsRun, items: readonly PlanItem[], offset: number, edition: Edition): Promise<{ readonly raw: number }> {
  const { budget, signal } = run;
  const found = await findStories(run, items, offset, edition);
  const { raw } = found;
  const present = await byMeaning(run, found.present, edition);
  if (present.length === 0) {
    return { raw };
  }
  edition.counts.items += present.length;
  edition.counts.stories += present.reduce((sum, each) => sum + each.stories.length, 0);
  // The pictures wait on nothing: the first pages of each item are fetched for what they offer while the writer is working.
  const images: Pictures = new Map();
  const fetching = prefetchPictures(run, present, images);
  const shown = present.map(({ item, stories }) => ({
    item,
    stories: stories.map<NewsStory>((story) => ({ title: story.title, source: story.source, at: story.at, snippet: story.snippet })),
  }));
  const messages: Message[] = [
    { role: "system", content: NEWS_WRITER_INSTRUCTION, timestamp: run.now() },
    { role: "user", content: newsMessage(shown, run.brief, run.today, run.now(), [...run.recent, ...edition.written]), timestamp: run.now() },
  ];
  let reply: AssistantMessage;
  try {
    reply = await run.model(messages, { maxTokens: WRITER_TOKENS, signal });
  } finally {
    // the page fetches are let finish (they are bounded) so none is left going when the run ends
    await fetching;
  }
  budget.step(reply.usage.cost.total);
  await run.book();
  const text = reply.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
  const made = reply.stopReason === "stop" ? parseNewsPosts(text, present.length) : undefined;
  if (made === undefined) {
    return { raw };
  }
  edition.counts.drafted += made.written.length;
  for (const reason of Object.keys(made.skips) as FeedSkipReason[]) {
    run.tally.skips[reason] += made.skips[reason];
    run.tally.read.skipped += made.skips[reason];
  }
  await keepDrafts(run, present, made.written, images, edition);
  return { raw };
}

/** Each item's first query that passes the check goes to the news search, all at once; the items that came back with stories worth writing from, and how many stories came. */
async function findStories(
  run: NewsRun,
  items: readonly PlanItem[],
  offset: number,
  edition: Edition,
): Promise<{ readonly present: Found[]; readonly raw: number }> {
  const { budget, signal } = run;
  const queries = items.map((item) => {
    for (const query of item.queries) {
      const checked = queryCheck(query, run.query);
      if (checked.ok) {
        return checked.query;
      }
      run.tally.refused += 1;
    }
    return undefined;
  });
  // What a search may spend is what the day has left: a query the cap could not pay for is never sent. The room counts queries, not the requests a provider makes
  // to answer one (GNews asks again over a wider window when a topic is quiet); the spend cap bounds those. A whole edition has room for its fill.
  const room = budget.limits.searches + (budget.limits.posts >= EDITION_MIN ? FILL_SEARCHES_MAX : 0);
  let sent = 0;
  const found = await Promise.all(
    queries.map(async (query): Promise<readonly NewsItem[]> => {
      if (query === undefined || edition.counts.asked + sent >= room || budget.capReached((sent + 1) * run.news.feeUsd)) {
        return [];
      }
      sent += 1;
      edition.asked.add(query.toLowerCase());
      try {
        const answer = await run.news.search(query, STORIES_PER_ITEM, signal);
        // each request at its own price: a topic GNews could not answer and Brave did cost both
        for (const fee of answer.fees ?? Array.from({ length: answer.calls }, () => run.news.feeUsd)) {
          budget.search(fee);
          run.fee(fee);
        }
        return answer.items;
      } catch {
        // one topic's search failing leaves that topic out; the status is all the provider's error says
        return [];
      }
    }),
  );
  edition.counts.asked += sent;
  const raw = found.reduce((sum, each) => sum + each.length, 0);
  const fresh = await worthWriting(run, items, found, edition);
  const present = items.flatMap((item, index): Found[] =>
    (fresh[index]?.length ?? 0) === 0 ? [] : [{ item, index: offset + index, stories: fresh[index] ?? [] }],
  );
  return { present, raw };
}

/** The common words and names that are the item's own subject: what its topic and queries say. */
function subjectOf(item: PlanItem, common: ReadonlySet<string>): ReadonlySet<string> {
  const asked = [item.topic, ...item.queries].join(" ");
  const subject = new Set([...keysOf(asked), ...asked.toLowerCase().split(/\W+/u)]);
  return new Set([...common].filter((each) => subject.has(each) || subject.has(each.toLowerCase()) || subject.has(stemOf(each))));
}

/**
 * The stories each item may be written from: news about the item's topic (not a press release, a how-to page or a source not worth a post), not a page
 * the person has had, not a page an earlier item took, and not the same event as one the person had in the last week or an earlier item's story,
 * however another publisher words it. The earlier item keeps the story, so the order planned decides, as it does for the checks on the posts.
 */
async function worthWriting(run: NewsRun, items: readonly PlanItem[], found: readonly (readonly NewsItem[])[], edition: Edition): Promise<NewsItem[][]> {
  // what too many of this round's stories hold is the search's own subject and tells no two of them apart; a word of the day's big story is as common, and
  // is exactly what tells it from another, so only the words the item itself asked for are left out of the comparison
  const common = commonOf(found.flat().map((story) => factsOf(story.title, story.snippet)));
  const kept: NewsItem[][] = [];
  for (const [index, stories] of found.entries()) {
    const item = items[index];
    const ignore = item === undefined ? common : subjectOf(item, common);
    const verdicts = item === undefined ? [] : await Promise.all(stories.map((story) => judged(run, story, item, edition, ignore)));
    const mine = stories.filter((_, at) => typeof verdicts[at] === "object");
    const claimed = verdicts.flatMap((each) => (typeof each === "object" ? [each] : []));
    edition.counts.refusedStories += verdicts.filter((each) => each === "refused").length;
    edition.counts.repeats += verdicts.filter((each) => each === "repeat").length;
    // an item's own stories are kept whole; only what the later items may not take is recorded once the item is done
    for (const each of claimed) {
      edition.taken.add(each.key);
      edition.held.push(each.facts);
    }
    kept.push(mine);
  }
  return kept;
}

/** One story against the item and the edition: left out as not worth a post, left out as a repeat, or its key and facts to hold against what follows. */
async function judged(
  run: NewsRun,
  story: NewsItem,
  item: PlanItem,
  edition: Edition,
  ignore: ReadonlySet<string>,
): Promise<"refused" | "repeat" | { readonly key: string; readonly facts: StoryFacts }> {
  if (storyFault(story) !== undefined || !onTopic(story, item)) {
    return "refused";
  }
  const key = await urlKey(story.url);
  const facts = factsOf(story.title, story.snippet);
  return run.seenUrls.has(key) || edition.taken.has(key) || edition.held.some((held) => sameEvent(facts, held, ignore, true)) ? "repeat" : { key, facts };
}

/** The pictures each page offered, by the page's address: a fetch is made once, and whoever needs the page's picture waits on it. */
type Pictures = Map<string, Promise<PageImages | undefined>>;

function hostOf(address: string): string {
  try {
    return new URL(address).hostname;
  } catch {
    return "";
  }
}

/** The lead picture the news provider named for a story, when its address passes the rules a page's own picture does (the provider's CDN is trusted for it alone). */
function providedPicture(story: NewsItem): PageImages | undefined {
  const checked = story.image === undefined ? undefined : checkImageUrl(story.image, story.url, [hostOf(story.image)]);
  return checked === undefined ? undefined : { pageUrl: story.url, candidates: [{ url: checked, kind: "og" }] };
}

/**
 * A story's lead picture (the provider's, else its page's own og, twitter, JSON-LD or link image), fetched at most once; a page that fails has none.
 * Only the lead is kept: a picture found in the body of an article is as often an advert or another story's.
 */
function pictureOf(run: NewsRun, story: NewsItem, pictures: Pictures): Promise<PageImages | undefined> {
  const had = pictures.get(story.url);
  if (had !== undefined) {
    return had;
  }
  const given = providedPicture(story);
  const fetching = (async (): Promise<PageImages | undefined> => {
    if (given !== undefined) {
      return given;
    }
    try {
      const page = await run.fetch(story.url, { signal: AbortSignal.any([run.signal, AbortSignal.timeout(PICTURE_PAGE_MS)]), accept: ACCEPT });
      run.budget.read();
      const offered = pictureCandidates(page);
      const lead = offered?.candidates.filter((each) => each.kind !== "article") ?? [];
      return offered === undefined || lead.length === 0 ? undefined : { pageUrl: offered.pageUrl, candidates: lead };
    } catch {
      // a page that cannot be fetched has no picture, and the post is still a post
      return undefined;
    }
  })();
  pictures.set(story.url, fetching);
  return fetching;
}

/** The first pages of each item's stories, started while the writer is working. Settles when every fetch has. */
function prefetchPictures(run: NewsRun, present: readonly Found[], pictures: Pictures): Promise<unknown> {
  return Promise.all(present.flatMap(({ stories }) => stories.slice(0, PICTURE_PAGES_PER_ITEM).map((story) => pictureOf(run, story, pictures))));
}

/**
 * The number of another story of the item that is the same event as a draft and has a picture, for a draft whose own sources have none; none when
 * the draft's sources have no room. It is a real source of the same event, so the post cites it and the picture belongs to what it says.
 */
async function rescue(run: NewsRun, from: Found, draft: ReaderDraft, images: Pictures): Promise<readonly number[]> {
  if (draft.sources.length >= FEED_SOURCES_MAX) {
    return [];
  }
  const cited = new Set(draft.sources.map((source) => source.page));
  // the event is what the post's own sources say, as well as what the post says
  const facts = [
    factsOf(draft.title, undefined),
    ...draft.sources.flatMap((source) => from.stories.slice(source.page - 1, source.page).map((story) => factsOf(story.title, story.snippet))),
  ];
  const near = from.stories.flatMap((story, index) => {
    const other = factsOf(story.title, story.snippet);
    return cited.has(index + 1) || !facts.some((each) => sameEvent(other, each)) ? [] : [index + 1];
  });
  const tried = near.slice(0, RESCUE_PAGES);
  const seen = await Promise.all(tried.map((number) => pictureOf(run, from.stories[number - 1] as NewsItem, images)));
  return tried.filter((_, index) => seen[index] !== undefined).slice(0, 1);
}

/** Which of a draft's stories have a picture, and, when none has, another story of the same event that does, added as a source. Counted in `rescued`. */
async function withPicture(run: NewsRun, from: Found, draft: ReaderDraft, images: Pictures, edition: Edition): Promise<ReaderDraft> {
  const own = await Promise.all(
    draft.sources.map(async (source) => {
      const story = from.stories[source.page - 1];
      return story === undefined ? undefined : await pictureOf(run, story, images);
    }),
  );
  if (!own.every((seen) => seen === undefined)) {
    return draft;
  }
  const more = await rescue(run, from, draft, images);
  if (more.length === 0) {
    return draft;
  }
  edition.counts.rescued += 1;
  return { ...draft, sources: [...draft.sources, ...more.map((page) => ({ page }))] };
}

/** The pages a kept post cites, each with the picture candidates its story gave. */
function citedPages(run: NewsRun, from: Found, post: CheckedPost, images: Pictures): Promise<PostPage[]> {
  return Promise.all(
    post.sources.map(async (source) => {
      const story = from.stories.find((each) => each.url === source.url);
      const seen = story === undefined ? undefined : await pictureOf(run, story, images);
      return { url: seen?.pageUrl ?? source.url, candidates: seen?.candidates ?? [] };
    }),
  );
}

/** Whether the edition already has a post from `site`: a second one is left out, counted as a theme's third is. */
function siteHeld(run: NewsRun, edition: Edition, site: string): boolean {
  if (site === "" || !edition.sites.has(site)) {
    return false;
  }
  edition.counts.themed += 1;
  run.tally.dropped += 1;
  return true;
}

/** Every page a draft cites is fetched at once for its picture, whichever of the item's stories it is, so the first post waits only on its own. */
function fetchCitedPictures(
  run: NewsRun,
  present: readonly Found[],
  written: readonly { readonly item: number; readonly draft: ReaderDraft }[],
  images: Pictures,
): void {
  for (const story of written.flatMap(({ item, draft }) => draft.sources.map((source) => present[item - 1]?.stories[source.page - 1]))) {
    if (story !== undefined) {
      void pictureOf(run, story, images);
    }
  }
}

/** What a kept post holds against what follows in the edition: its site, theme, subjects, event and meaning. */
function holdKept(
  edition: Edition,
  post: CheckedPost,
  by: {
    readonly site: string;
    readonly themed: ThemeFacts;
    readonly subjects: ReadonlySet<string>;
    readonly topic: string;
    readonly vector: Float32Array | undefined;
  },
): void {
  edition.sites.add(by.site);
  edition.themes.add(by.themed);
  edition.written.push({ title: post.title, storyKey: post.storyKey });
  edition.held.push(factsOf(post.title, post.body));
  edition.subjects.push(by.subjects);
  edition.fields.push(themeKeys(by.topic));
  if (by.vector !== undefined) {
    edition.meant.kept.push(by.vector);
  }
}

/** The writer's drafts, in the order planned: each checked against the stories of its own item and the theme count, then kept the moment it passes. */
async function keepDrafts(
  run: NewsRun,
  present: readonly Found[],
  written: readonly { readonly item: number; readonly draft: ReaderDraft; readonly theme: string }[],
  images: Pictures,
  edition: Edition,
): Promise<void> {
  const ordered = [...written].sort((a, b) => a.item - b.item);
  fetchCitedPictures(run, present, ordered, images);
  const vectors = await meaningOf(
    run,
    ordered.map(({ draft }) => postText(draft.title, draft.body)),
  );
  for (const [at, { item: number, draft: first, theme }] of ordered.entries()) {
    const from = present[number - 1];
    if (from === undefined || !run.budget.canPost()) {
      continue;
    }
    const vector = vectors?.[at];
    const subjects = subjectNames(from.item.topic);
    const themed = themeFactsOf(theme, first.title, first.body);
    const fault = faultOf(run, edition, { draft: first, vector, subjects, themed, topic: from.item.topic });
    if (fault !== undefined) {
      edition.counts[fault] += 1;
      run.tally.dropped += 1;
      continue;
    }
    const draft = await withPicture(run, from, first, images, edition);
    const pages: ReadPage[] = from.stories.map((story) => ({ url: story.url, title: story.title, site: siteOf(story.url) }));
    const checked = await checkPost(postDraft(draft, from.item, resolveSources(draft.sources, pages).sources), run.kind);
    if (!checked.ok) {
      run.tally.dropped += 1;
      continue;
    }
    const site = checked.post.sources[0]?.site ?? "";
    if (siteHeld(run, edition, site)) {
      continue;
    }
    run.budget.post();
    const cited = await citedPages(run, from, checked.post, images);
    if (await run.keep({ post: checked.post, item: from.item, pages: cited }, from.index)) {
      run.tally.read.wrote += 1;
      holdKept(edition, checked.post, { site, themed, subjects, topic: from.item.topic, vector });
    }
  }
}

/** The text a story or a post is compared by: its headline and what it says. */
function postText(title: string, said: string | undefined): string {
  return (said === undefined || said === "" ? title : `${title}. ${said}`).slice(0, MEANING_CHARS);
}

/** The vectors of `texts`, or undefined where there is no meaning to ask or it failed. */
async function meaningOf(run: NewsRun, texts: readonly string[]): Promise<readonly Float32Array[] | undefined> {
  if (run.meaning === undefined || texts.length === 0 || run.signal.aborted) {
    return undefined;
  }
  const asked: Promise<readonly Float32Array[] | undefined> = run.meaning(texts, run.signal);
  const vectors = await asked;
  return vectors?.length === texts.length ? vectors : undefined;
}

function cosine(a: Float32Array, b: Float32Array): number {
  let dot = 0;
  let left = 0;
  let right = 0;
  for (let at = 0; at < a.length && at < b.length; at += 1) {
    const x = a[at] ?? 0;
    const y = b[at] ?? 0;
    dot += x * y;
    left += x * x;
    right += y * y;
  }
  return left === 0 || right === 0 ? 0 : dot / Math.sqrt(left * right);
}

function alike(vector: Float32Array, held: readonly Float32Array[], at: number): boolean {
  return held.some((each) => cosine(vector, each) >= at);
}

/**
 * The stories each item may still be written from, by meaning: none that tells the same event as a post the person had in the last week, or as a
 * story an earlier item took, however it is worded. An item's own stories are kept whole (the writer cites several of one event). The person's past
 * posts are asked for once an edition, with the first round's stories, in one call.
 */
async function byMeaning(run: NewsRun, present: readonly Found[], edition: Edition): Promise<Found[]> {
  const texts = present.flatMap((found) => found.stories.map((story) => postText(story.title, story.snippet)));
  const past = edition.meant.past === undefined ? run.past.map(({ text }) => text.slice(0, MEANING_CHARS)) : [];
  const vectors = await meaningOf(run, [...past, ...texts]);
  if (vectors === undefined) {
    return [...present];
  }
  edition.meant.past ??= vectors.slice(0, past.length);
  const pastVectors = edition.meant.past;
  let next = past.length;
  const kept: Found[] = [];
  for (const found of present) {
    const mine: NewsItem[] = [];
    const claimed: Float32Array[] = [];
    for (const story of found.stories) {
      const vector = vectors[next] as Float32Array;
      next += 1;
      if (alike(vector, pastVectors, STORY_ALIKE) || alike(vector, edition.meant.taken, STORY_ALIKE)) {
        edition.counts.repeats += 1;
        continue;
      }
      mine.push(story);
      claimed.push(vector);
    }
    edition.meant.taken.push(...claimed);
    if (mine.length > 0) {
      kept.push({ ...found, stories: mine });
    }
  }
  return kept;
}

/**
 * Whether a post on these subjects would make more than the day's share of one: the person's posts of the last day and this edition's, counted by
 * their topics' named subjects. Counted with a theme's third in `themed`.
 */
function dayIsFull(run: NewsRun, edition: Edition, subjects: ReadonlySet<string>): boolean {
  if (subjects.size === 0) {
    return false;
  }
  const since = run.now() - DAY_MS;
  const day = [...run.past.filter(({ at }) => at >= since).map(({ topic }) => subjectNames(topic)), ...edition.subjects];
  return [...subjects].some((name) => day.filter((each) => each.has(name)).length >= DAY_THEME_MAX);
}

/**
 * Whether the day already holds its share of a field: a word of the topic ("AI", "agents", "startups") that four posts of the last day and this edition
 * carry, however their named subjects differ. A person who talks of one field all day is still shown what else they follow.
 */
function fieldIsFull(run: NewsRun, edition: Edition, topic: string): boolean {
  const keys = themeKeys(topic);
  const since = run.now() - DAY_MS;
  const day = [...run.past.filter(({ at }) => at >= since).map((each) => themeKeys(each.topic)), ...edition.fields];
  return [...keys].some((key) => day.filter((each) => each.has(key)).length >= DAY_FIELD_MAX);
}

/** Why a draft is left out before its checks, counted by that name: it admits it lacks the facts, it is an event the person had or the edition kept, or its theme or its subject's day is full. */
function faultOf(
  run: NewsRun,
  edition: Edition,
  draft: {
    readonly draft: ReaderDraft;
    readonly vector: Float32Array | undefined;
    readonly subjects: ReadonlySet<string>;
    readonly themed: ThemeFacts;
    readonly topic: string;
  },
): "weak" | "alike" | "themed" | undefined {
  if (admitsGaps(draft.draft.title, draft.draft.body)) {
    return "weak";
  }
  const { vector } = draft;
  if (vector !== undefined && (alike(vector, edition.meant.past ?? [], POST_ALIKE) || alike(vector, edition.meant.kept, POST_ALIKE))) {
    return "alike";
  }
  return edition.themes.fits(draft.themed) && !dayIsFull(run, edition, draft.subjects) && !fieldIsFull(run, edition, draft.topic) ? undefined : "themed";
}
