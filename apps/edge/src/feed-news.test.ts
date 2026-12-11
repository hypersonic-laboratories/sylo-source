import { FeedBudget } from "@sylo/loop/feed-budget";
import type { CheckedPost } from "@sylo/loop/feed-checks";
import type { PlanItem } from "@sylo/loop/feed-plan";
import { describe, expect, it, vi } from "vitest";

import { type NewsRun, writeFromNews } from "./feed-news.ts";
import type { NewsItem, NewsSearch } from "./model/news-search.ts";

const item = (topic: string, query: string): PlanItem => ({
  topic,
  icon: "spark",
  queries: [query],
  angle: `What changed in ${topic}`,
  whyDraft: `I picked ${topic} because you follow it.`,
  basis: [{ kind: "brief" }],
  scope: "yours",
});

const HEADLINES = [
  "Quartz Harbour opens a vast wind farm",
  "Violet Lantern raises a record round",
  "Meadow Falcon wins the league title",
  "Cobalt Orchard recalls a kettle range",
  "Saffron Tundra signs a trade pact",
  "Granite Bishop unveils a folding phone",
  "Ember Walnut closes two stations",
  "Juniper Anvil extends the school year",
  "Pewter Magpie finds a new comet",
  "Thistle Domino cuts its fares",
];
const story = (n: number, host = "news.example"): NewsItem => ({
  title: HEADLINES[n % HEADLINES.length] ?? "",
  snippet: `Snippet ${n} says a thing happened to agents and guinness.`,
  source: "Example News",
  at: "2026-10-21T10:00:00.000Z",
  url: `https://${host}/story-${n}`,
});

const answer = (json: unknown, cost = 0.0012): never =>
  ({
    role: "assistant",
    content: [{ type: "text", text: `\`\`\`json\n${JSON.stringify(json)}\n\`\`\`` }],
    stopReason: "stop",
    usage: { cost: { total: cost } },
    timestamp: 0,
  }) as never;

function setup(
  over: {
    stories?: Record<string, NewsItem[]>;
    reply?: unknown;
    /** One answer for each writer call, in order; the last repeats. */
    replies?: unknown[];
    /** The page a fetch answers with; the default carries a lead picture. */
    page?: (url: string) => string;
    searchFails?: boolean;
    searchFees?: readonly number[];
    seenUrls?: ReadonlySet<string>;
    recent?: readonly { title: string; storyKey: string }[];
    earlier?: readonly string[];
    past?: NewsRun["past"];
    meaning?: NewsRun["meaning"];
    fill?: NewsRun["fill"];
    limits?: { posts: number; plannerCalls: number; searches: number; reads: number; steps: number };
  } = {},
) {
  const asked: string[] = [];
  const kept: { post: CheckedPost; index: number; pages: readonly { url: string; candidates: readonly unknown[] }[] }[] = [];
  const fees: number[] = [];
  const news: NewsSearch = {
    feeUsd: 0.005,
    search: async (query) => {
      asked.push(query);
      if (over.searchFails === true) {
        throw new Error("news search answered 500");
      }
      return over.searchFees === undefined
        ? { items: over.stories?.[query] ?? [], calls: 1 }
        : { items: over.stories?.[query] ?? [], calls: over.searchFees.length, fees: over.searchFees };
    },
  };
  let calls = 0;
  const model = vi.fn(async () => {
    const replies = over.replies ?? [over.reply ?? { posts: [] }];
    calls += 1;
    return answer(replies[Math.min(calls, replies.length) - 1]);
  });
  const fetch = vi.fn(async (url: string) => ({
    url,
    status: 200,
    contentType: "text/html",
    body: new TextEncoder().encode(
      over.page?.(url) ?? `<html><head><meta property="og:image" content="${new URL(url).origin}/hero.jpg?w=1200"></head><body>x</body></html>`,
    ),
    truncated: false,
  }));
  const tally = { refused: 0, dropped: 0, skips: { stale: 0, thin: 0, duplicate: 0 }, read: { wrote: 0, skipped: 0 } };
  const budget = new FeedBudget(over.limits ?? { posts: 3, plannerCalls: 2, searches: 6, reads: 8, steps: 24 }, 0);
  const run = (items: readonly PlanItem[]): NewsRun => ({
    items,
    news,
    model: model as never,
    fetch: fetch as never,
    query: { personNames: [], cities: [], briefAsksLocal: false },
    budget,
    brief: "global news",
    recent: over.recent ?? [],
    earlier: over.earlier ?? [],
    past: over.past ?? [],
    meaning: over.meaning,
    fill: over.fill ?? { interests: [], used: new Set(), city: undefined },
    seenUrls: over.seenUrls ?? new Set(),
    today: "2026-10-21",
    now: () => Date.parse("2026-10-21T12:00:00.000Z"),
    kind: "refresh",
    signal: new AbortController().signal,
    fee: (usd) => void fees.push(usd),
    book: async () => undefined,
    tally,
    keep: async (candidate, index) => {
      kept.push({ post: candidate.post, index, pages: candidate.pages });
      return true;
    },
  });
  return { run, asked, kept, fees, tally, budget, model, fetch };
}

describe("an edition written from news in one pass", () => {
  it("books each request of a search at the price it was asked at, when a second provider answered after the first", async () => {
    const t = setup({ stories: { "ai agents": [story(1), story(2), story(3)] }, searchFees: [0.0008, 0.005], reply: { posts: [] } });
    await writeFromNews(t.run([item("AI agents", "ai agents")]));
    expect(t.fees).toEqual([0.0008, 0.005]);
    expect(t.budget.state.searches).toBe(2);
  });

  it("writes every post from one model call, in plan order, with each source a story of its own item", async () => {
    const t = setup({
      stories: { "ai agents": [story(1), story(2), story(3)], "guinness news": [story(4, "drinks.example"), story(5, "drinks.example")] },
      reply: {
        posts: [
          {
            item: 2,
            title: "Guinness opens a new taproom",
            body: "Guinness has opened a taproom. It seats two hundred.",
            sources: [2, 1],
            storyKey: "guinness-taproom",
          },
          { item: 1, title: "Agents ship a new release", body: "A new release of an agent kit shipped today.", sources: [1], storyKey: "agent-kit-release" },
        ],
      },
    });
    const done = await writeFromNews(t.run([item("AI agents", "ai agents"), item("Guinness", "guinness news")]));
    expect(done).toMatchObject({ asked: 2, items: 2, stories: 5, repeats: 0, drafted: 2, fills: 0 });
    expect(t.model).toHaveBeenCalledTimes(1);
    // one query for each item, nothing else leaves
    expect(t.asked.sort()).toEqual(["ai agents", "guinness news"]);
    expect(t.kept.map((each) => [each.index, each.post.title])).toEqual([
      [0, "Agents ship a new release"],
      [1, "Guinness opens a new taproom"],
    ]);
    // a post's sources are story addresses the search returned for that item, in the order the writer numbered them
    expect(t.kept[1]?.post.sources.map((s) => s.url)).toEqual(["https://drinks.example/story-5", "https://drinks.example/story-4"]);
    // a picture comes only from a page fetched by code: no model step, no model-written address
    expect(t.kept[0]?.pages[0]?.candidates.length).toBeGreaterThan(0);
    expect(t.tally.read.wrote).toBe(2);
    // two searches and the one writer call are what the budget counts; the fee goes to the account
    expect(t.budget.state.searches).toBe(2);
    expect(t.budget.state.steps).toBe(1);
    expect(t.fees).toEqual([0.005, 0.005]);
    expect(t.budget.state.spentUsd).toBeCloseTo(0.0112, 4);
  });

  it("drops a source number that is not a story of its item, and a post left with no source", async () => {
    const t = setup({
      stories: { "ai agents": [story(1)] },
      reply: { posts: [{ item: 1, title: "Agents ship", body: "Words that say a thing.", sources: [7], storyKey: "agents-ship" }] },
    });
    await writeFromNews(t.run([item("AI agents", "ai agents")]));
    expect(t.kept).toEqual([]);
    expect(t.tally.dropped).toBe(1);
  });

  it("counts the writer's skips by reason, and writes nothing for them", async () => {
    const t = setup({
      stories: { a: [story(1)], b: [story(2)] },
      reply: {
        posts: [
          { item: 1, skip: "stale" },
          { item: 2, skip: "thin" },
        ],
      },
    });
    await writeFromNews(t.run([item("A", "a"), item("B", "b")]));
    expect(t.tally.skips).toEqual({ stale: 1, thin: 1, duplicate: 0 });
    expect(t.kept).toEqual([]);
  });

  it("leaves an item with no stories out of the writer's list, and numbers the rest as the writer saw them", async () => {
    const t = setup({
      stories: { b: [story(9, "b.example")] },
      reply: { posts: [{ item: 1, title: "B happened", body: "B happened today for real.", sources: [1], storyKey: "b-happened" }] },
    });
    await writeFromNews(t.run([item("A", "a"), item("B", "b")]));
    // the writer's item 1 is the plan's second: it keeps its place in the plan
    expect(t.kept.map((each) => each.index)).toEqual([1]);
  });

  it("answers undefined when no story came, so the readers can have the plan", async () => {
    expect(await writeFromNews(setup({ stories: {} }).run([item("A", "a")]))).toBeUndefined();
    const failed = setup({ searchFails: true });
    expect(await writeFromNews(failed.run([item("A", "a")]))).toBeUndefined();
    expect(failed.model).not.toHaveBeenCalled();
  });

  it("never sends a query the budget could not pay for", async () => {
    const t = setup({ stories: { a: [story(1)], b: [story(2)], c: [story(3)] }, reply: { posts: [] } });
    const run = t.run([item("A", "a"), item("B", "b"), item("C", "c")]);
    const tight = new FeedBudget({ posts: 3, plannerCalls: 2, searches: 2, reads: 8, steps: 24 }, 0);
    await writeFromNews({ ...run, budget: tight });
    expect(t.asked).toHaveLength(2);
  });
  it("never shows the writer a page the person has had, a page an earlier item took, or the same headline told again", async () => {
    const shared = story(1);
    const again = { ...story(2), title: shared.title, url: "https://other.example/again" };
    const t = setup({
      stories: { a: [shared, story(3)], b: [shared, again, story(4)], c: [story(5), story(6)] },
      seenUrls: new Set(),
      reply: { posts: [] },
    });
    const done = await writeFromNews(t.run([item("A", "a"), item("B", "b"), item("C", "c")]));
    // item B keeps only its own new story; the shared page and the retold headline went to item A
    expect(done).toMatchObject({ stories: 5, repeats: 2 });
    const asked = (t.model.mock.calls as unknown as { content: string }[][][])[0]?.[0] ?? [];
    const text = asked[1]?.content ?? "";
    expect(text.match(/"headline"/gu)).toHaveLength(5);
  });

  it("leaves out a story whose page the person has had, and hands the writer their recent headlines", async () => {
    const had = story(1);
    const { urlKey } = await import("@sylo/loop/feed-checks");
    const t = setup({
      stories: { a: [had, story(2)] },
      seenUrls: new Set([await urlKey(had.url)]),
      recent: [{ title: "Meta Pip hits 10M", storyKey: "meta-pip-10m" }],
      reply: { posts: [] },
    });
    const done = await writeFromNews(t.run([item("A", "a")]));
    expect(done).toMatchObject({ stories: 1, repeats: 1 });
    const asked = (t.model.mock.calls as unknown as { content: string }[][][])[0]?.[0] ?? [];
    const text = asked[1]?.content ?? "";
    expect(text).toContain("<recent>");
    expect(text).toContain("meta-pip-10m");
  });

  it("fetches the page of a story the writer cites for its picture, whichever of the item's stories it is, and keeps only a lead picture", async () => {
    const t = setup({
      stories: { a: [1, 2, 3, 4, 5, 6].map((n) => story(n)) },
      reply: { posts: [{ item: 1, title: "Fifth story news", body: "Something happened in the fifth story.", sources: [5], storyKey: "fifth" }] },
    });
    await writeFromNews(t.run([item("A", "a")]));
    const fetched = t.fetch.mock.calls.map(([url]) => url);
    expect(fetched).toContain("https://news.example/story-5");
    // each page is fetched once, though it is wanted twice (the prefetch and the post)
    expect(new Set(fetched).size).toBe(fetched.length);
    expect(t.kept[0]?.pages[0]?.url).toBe("https://news.example/story-5");
    expect(t.kept[0]?.pages[0]?.candidates.length).toBeGreaterThan(0);
  });
  it("never shows the writer a press release, a how-to page, a stock-alert source or a story that is off the item's topic", async () => {
    const t = setup({
      stories: {
        "ai agents": [
          { ...story(1), url: "https://www.prnewswire.com/news/1", source: "PR Newswire" },
          { ...story(2), title: "Agents setup guide for beginners | Docs" },
          { ...story(3), url: "https://www.marketbeat.com/instant-alerts/3" },
          { ...story(4), title: "Violet Lantern wins a prize", snippet: "A prize for a lantern maker in Kent." },
          { ...story(5), snippet: "Agents did a thing in a fresh way." },
        ],
      },
      reply: { posts: [] },
    });
    const done = await writeFromNews(t.run([item("AI agents", "ai agents")]));
    expect(done).toMatchObject({ stories: 1, refusedStories: 4 });
  });

  it("shows the writer one story of an event however two publishers word it, and none the person had last week", async () => {
    const one = {
      ...story(1),
      title: "Dark.ai raises 40 million for agent security",
      snippet: "Dark.ai, a London startup, raised 40 million from Northstar for agent security.",
    };
    const two = {
      ...story(2),
      url: "https://other.example/dark",
      title: "London's Dark.ai lands Northstar funding for agents",
      snippet: "Dark.ai has raised 40 million led by Northstar to secure agents.",
    };
    const old = { ...story(3), title: "Cobalt Orchard recalls a kettle range", snippet: "Cobalt Orchard has pulled kettles for agents." };
    const t = setup({
      stories: { "ai agents": [one, two, old, story(4)] },
      earlier: ["Cobalt Orchard recalls its kettle range"],
      reply: { posts: [] },
    });
    const done = await writeFromNews(t.run([item("AI agents", "ai agents")]));
    // item keeps its own stories whole when they are one event (the writer may cite both); the old kettle story is the person's from last week
    expect(done).toMatchObject({ repeats: 1, stories: 3 });
    const two2 = setup({ stories: { "ai agents": [one], b: [two, story(4)] }, reply: { posts: [] } });
    const second = await writeFromNews(two2.run([item("AI agents", "ai agents"), item("Agent security", "b")]));
    // an earlier item took the event: the later item does not get it again
    expect(second).toMatchObject({ repeats: 1, stories: 2 });
  });

  it("knows the day's big story from the person's earlier post however many publishers tell it, and leaves it out", async () => {
    // so many stories hold the same words that a search's own subject would be ignored; only what the item asked for is
    const big = [
      "Attackers hit leaked PHP2Shell flaws within hours, Cloudflare reports",
      "Cloudflare reports early attacks on the leaked PHP2Shell flaws",
      "Leaked PHP2Shell flaws draw attacks Cloudflare says",
      "Cloudflare sees millions of PHP2Shell attacks on leaked flaws",
      "PHP2Shell flaws leaked: Cloudflare reports attacks",
      "Cloudflare warns of attacks on the leaked PHP2Shell flaws",
    ].map((title, n) => ({ ...story(n + 10, `pub${n}.example`), title, snippet: "Attacks on the leaked PHP2Shell flaws were seen by Cloudflare." }));
    const other = {
      ...story(30, "other.example"),
      title: "Cloudflare opens a new data centre in Lagos",
      snippet: "Cloudflare opened a site in Lagos for its network.",
    };
    const t = setup({
      stories: { "cloudflare news": [...big, other] },
      earlier: ["Cloudflare reports attacks on leaked PHP2Shell flaws"],
      reply: { posts: [] },
    });
    const done = await writeFromNews(t.run([item("Cloudflare", "cloudflare news")]));
    expect(done).toMatchObject({ repeats: 6, stories: 1 });
  });

  it("keeps two posts of a theme and leaves the third out", async () => {
    const posts = [1, 2, 3].map((n) => ({
      item: n,
      title: `Agents get a permission ${n}`,
      body: `Permission ${n} for agents shipped today.`,
      sources: [1],
      storyKey: `permission-${n}`,
      theme: "agent permissions",
    }));
    const t = setup({
      stories: { a: [story(1, "one.example")], b: [story(2, "two.example")], c: [story(3, "three.example")] },
      reply: { posts },
      limits: { posts: 3, plannerCalls: 2, searches: 6, reads: 8, steps: 24 },
    });
    const done = await writeFromNews(t.run([item("A", "a"), item("B", "b"), item("C", "c")]));
    expect(t.kept).toHaveLength(2);
    expect(done).toMatchObject({ drafted: 3, themed: 1 });
  });

  it("leaves out a second post from one site, whichever round it came in", async () => {
    const posts = [1, 2].map((n) => ({
      item: n,
      title: `Whisky story ${n}`,
      body: `Whisky story number ${n} for you.`,
      sources: [1],
      storyKey: `whisky-${n}`,
      theme: `topic ${n}`,
    }));
    const t = setup({ stories: { a: [story(1)], b: [story(2)] }, reply: { posts } });
    const done = await writeFromNews(t.run([item("A", "a"), item("B", "b")]));
    expect(t.kept).toHaveLength(1);
    expect(done).toMatchObject({ drafted: 2, themed: 1 });
  });

  const whisky = {
    pageId: "p1",
    name: "Japanese whisky",
    kind: "interest" as const,
    importance: 60,
    lead: "",
    noteCount: 2,
    changedAt: "2026-10-01T00:00:00.000Z",
  };
  const kit = {
    posts: [{ item: 1, title: "Agents ship a kit", body: "A kit for agents shipped today.", sources: [1], storyKey: "agents-kit", theme: "agents" }],
  };

  it("fills an edition that came out short from the person's subjects, asked another way, in one more search and one more writer call", async () => {
    const second = {
      posts: [
        { item: 1, title: "Whisky prices climb", body: "Japanese whisky prices climbed again.", sources: [1], storyKey: "whisky-prices", theme: "whisky" },
        { item: 2, title: "A distillery opens", body: "A new distillery opened in Hokkaido.", sources: [1], storyKey: "distillery", theme: "distilleries" },
      ],
    };
    const t = setup({
      stories: {
        a: [story(1, "one.example")],
        "Japanese whisky news": [{ ...story(2, "two.example"), snippet: "Japanese whisky prices rose." }],
        "Japanese whisky report": [{ ...story(3, "three.example"), snippet: "A Japanese whisky distillery opened." }],
      },
      replies: [kit, second],
      limits: { posts: 5, plannerCalls: 2, searches: 6, reads: 8, steps: 24 },
      fill: { interests: [whisky], used: new Set(), city: undefined },
    });
    const done = await writeFromNews(t.run([item("Agents", "a")]));
    expect(t.model).toHaveBeenCalledTimes(2);
    expect(t.asked).toContain("Japanese whisky news");
    expect(t.asked).toContain("Japanese whisky report");
    expect(t.asked).not.toContain("scientists discover");
    expect(t.kept.map((each) => each.post.title)).toEqual(["Agents ship a kit", "Whisky prices climb", "A distillery opens"]);
    expect(done).toMatchObject({ fills: 2 });
    // the second writer call is told what the first wrote, so it does not retell it
    const asked = (t.model.mock.calls as unknown as { content: string }[][][])[1]?.[0] ?? [];
    expect(asked[1]?.content).toContain("agents-kit");
  });

  it("fills from the day's news only for a person whose notes say nothing", async () => {
    const second = {
      posts: [{ item: 1, title: "A comet is found", body: "Astronomers found a comet.", sources: [1], storyKey: "comet-found", theme: "space" }],
    };
    const t = setup({
      stories: { a: [story(1, "one.example")], "scientists discover": [{ ...story(4, "four.example"), snippet: "A science story." }] },
      replies: [kit, second],
      limits: { posts: 5, plannerCalls: 2, searches: 6, reads: 8, steps: 24 },
      fill: { interests: [], used: new Set(), city: undefined },
    });
    await writeFromNews(t.run([item("Agents", "a")]));
    expect(t.asked).toContain("scientists discover");
  });

  it("does not fill a short update", async () => {
    const t = setup({ stories: { a: [story(1)] }, reply: { posts: [] } });
    await writeFromNews(t.run([item("A", "a")]));
    expect(t.model).toHaveBeenCalledTimes(1);
    expect(t.asked).toEqual(["a"]);
  });

  it("offers the picture the news provider gave without fetching the story's page", async () => {
    const t = setup({
      stories: { a: [{ ...story(1), image: "https://cdn.example/photos/lead.jpg" }] },
      reply: { posts: [{ item: 1, title: "Agents ship", body: "A kit for agents shipped today.", sources: [1], storyKey: "agents-ship", theme: "agents" }] },
    });
    await writeFromNews(t.run([item("A", "a")]));
    expect(t.kept[0]?.pages[0]?.candidates).toEqual([{ url: "https://cdn.example/photos/lead.jpg", kind: "og" }]);
    expect(t.fetch).not.toHaveBeenCalled();
  });

  it("gives a post with no picture of its own another story of the same event that has one, as a source", async () => {
    const own = { ...story(1), title: "Dark.ai raises 40 million for agent security", snippet: "Dark.ai raised 40 million from Northstar." };
    const twin = {
      ...story(2),
      url: "https://twin.example/dark",
      title: "London's Dark.ai lands Northstar funding",
      snippet: "Dark.ai has raised 40 million led by Northstar.",
    };
    const t = setup({
      stories: { a: [own, twin] },
      page: (url) =>
        url.startsWith("https://twin.example")
          ? '<html><head><meta property="og:image" content="https://twin.example/hero.jpg?w=1200"></head></html>'
          : "<html><head></head></html>",
      reply: {
        posts: [
          {
            item: 1,
            title: "Dark.ai raises 40 million",
            body: "Dark.ai raised 40 million from Northstar.",
            sources: [1],
            storyKey: "dark-ai-funding",
            theme: "funding",
          },
        ],
      },
    });
    const done = await writeFromNews(t.run([item("A", "a")]));
    expect(done).toMatchObject({ rescued: 1 });
    expect(t.kept[0]?.post.sources.map((source) => source.url)).toEqual(["https://news.example/story-1", "https://twin.example/dark"]);
    expect(t.kept[0]?.pages[1]?.candidates.length).toBeGreaterThan(0);
  });
});

// Vectors by the event a text names, whatever its words: a text about the flaw, the store, or neither (each such text its own direction).
const EVENTS = [/php|flaw|exploit/iu, /walmart|shopping agent/iu];
const meaning = (asked: string[][] = []): NonNullable<NewsRun["meaning"]> => {
  const others = new Map<string, number>();
  return async (texts) => {
    asked.push([...texts]);
    return texts.map((text) => {
      const vector = new Float32Array(256);
      const event = EVENTS.findIndex((each) => each.test(text));
      const other = others.get(text) ?? EVENTS.length + others.size;
      others.set(text, other);
      vector[event >= 0 ? event : other] = 1;
      return vector;
    });
  };
};
const at = Date.parse("2026-10-21T12:00:00.000Z");

describe("an edition held to what the person had, by meaning", () => {
  const flaw = (n: number, title: string): NewsItem => ({
    ...story(n),
    title,
    snippet: "Web security teams patched servers after the PHP flaw.",
    url: `https://news.example/flaw-${n}`,
  });
  const on = (n: number, words: string, host = "news.example"): NewsItem => ({ ...story(n, host), snippet: `Snippet ${n} says a thing happened in ${words}.` });

  it("leaves out a story that tells an event the person had in other words, and asks for the past posts once", async () => {
    const asked: string[][] = [];
    const t = setup({
      stories: { "web security": [flaw(1, "Hosts race to block php2shell attacks"), on(2, "web security")] },
      past: [{ text: "Cloudflare sees early attacks on leaked PHP flaws. It blocked millions of exploit attempts.", topic: "Cloudflare", at: at - 3_600_000 }],
      meaning: meaning(asked),
      reply: {
        posts: [
          {
            item: 1,
            title: "Violet Lantern raises a record round",
            body: "Violet Lantern raised a round. It is a record.",
            sources: [1],
            storyKey: "violet-round",
            theme: "funding",
          },
        ],
      },
    });
    const done = await writeFromNews(t.run([item("Web security", "web security")]));
    expect(done?.repeats).toBe(1);
    const shown = JSON.stringify(t.model.mock.calls[0]);
    expect(shown).not.toContain("php2shell");
    expect(asked).toHaveLength(2);
    expect(asked[0]?.[0]).toContain("Cloudflare sees early attacks");
    expect(t.kept.map(({ post }) => post.title)).toEqual(["Violet Lantern raises a record round"]);
  });

  it("leaves out a draft that is the same event as a post the edition kept, in other words", async () => {
    const t = setup({
      stories: {
        "retail news": [on(1, "retail news"), on(2, "retail news")],
        "agent news": [on(3, "agent news", "other.example"), on(4, "agent news", "other.example")],
      },
      meaning: meaning(),
      limits: { posts: 6, plannerCalls: 2, searches: 6, reads: 8, steps: 24 },
      reply: {
        posts: [
          {
            item: 1,
            title: "Walmart opens its store to AI agents",
            body: "Walmart lets shopping agents buy for you.",
            sources: [1],
            storyKey: "walmart-a",
            theme: "retail",
          },
          {
            item: 2,
            title: "Agents can now shop at Walmart",
            body: "The retailer opened its catalog to agents.",
            sources: [3],
            storyKey: "walmart-b",
            theme: "agents",
          },
        ],
      },
    });
    const done = await writeFromNews(t.run([item("Retail", "retail news"), item("Agents", "agent news")]));
    expect(done?.alike).toBe(1);
    expect(t.kept.map(({ post }) => post.storyKey)).toEqual(["walmart-a"]);
  });

  it("keeps a subject to three posts over the day, counting the person's earlier editions", async () => {
    const past = [1, 2, 3].map((n) => ({
      text: `Cloudflare news ${n}. Something else ${n}.`,
      topic: n === 2 ? "Cloudflare developer news" : "Cloudflare",
      at: at - n * 3_600_000,
    }));
    const t = setup({
      stories: { cloudflare: [on(1, "cloudflare")], guinness: [on(4, "guinness", "drinks.example")] },
      past,
      meaning: meaning(),
      reply: {
        posts: [
          {
            item: 1,
            title: "Violet Lantern raises a record round",
            body: "Violet Lantern raised a round.",
            sources: [1],
            storyKey: "violet",
            theme: "cloudflare",
          },
          {
            item: 2,
            title: "Cobalt Orchard recalls a kettle range",
            body: "Cobalt Orchard recalled kettles.",
            sources: [1],
            storyKey: "kettles",
            theme: "guinness",
          },
        ],
      },
    });
    const done = await writeFromNews(t.run([item("Cloudflare for builders", "cloudflare"), item("Guinness", "guinness")]));
    expect(done?.themed).toBe(1);
    expect(t.kept.map(({ post }) => post.storyKey)).toEqual(["kettles"]);
  });

  it("keeps a field to four posts over the day, whatever their named subjects", async () => {
    const past = ["AI agent funding", "Agent frameworks", "Agent reliability", "Agent app pricing"].map((topic, n) => ({
      text: `${topic} story ${n}. Something else ${n}.`,
      topic,
      at: at - (n + 1) * 3_600_000,
    }));
    const t = setup({
      stories: { "ai agents": [on(1, "ai agents")], guinness: [on(4, "guinness", "drinks.example")] },
      past,
      meaning: meaning(),
      reply: {
        posts: [
          { item: 1, title: "Violet Lantern raises a record round", body: "Violet Lantern raised a round.", sources: [1], storyKey: "violet", theme: "ai" },
          {
            item: 2,
            title: "Cobalt Orchard recalls a kettle range",
            body: "Cobalt Orchard recalled kettles.",
            sources: [1],
            storyKey: "kettles",
            theme: "guinness",
          },
        ],
      },
    });
    const done = await writeFromNews(t.run([item("AI agent security", "ai agents"), item("Guinness", "guinness")]));
    expect(done?.themed).toBe(1);
    expect(t.kept.map(({ post }) => post.storyKey)).toEqual(["kettles"]);
  });

  it("does not count posts older than a day toward the subject's day", async () => {
    const past = [1, 2, 3].map((n) => ({ text: `Cloudflare news ${n}.`, topic: "Cloudflare", at: at - (24 + n) * 3_600_000 }));
    const t = setup({
      stories: { cloudflare: [on(1, "cloudflare")] },
      past,
      meaning: meaning(),
      reply: {
        posts: [
          { item: 1, title: "Violet Lantern raises a record round", body: "Violet Lantern raised a round.", sources: [1], storyKey: "violet", theme: "x" },
        ],
      },
    });
    await writeFromNews(t.run([item("Cloudflare", "cloudflare")]));
    expect(t.kept).toHaveLength(1);
  });

  it("refuses a draft that says it lacks the facts", async () => {
    const t = setup({
      stories: { "ai agents": [story(1), story(2)] },
      reply: {
        posts: [
          {
            item: 1,
            title: "Meadow Falcon wins the league title",
            body: "A ranking came out. The snippet did not name the winner.",
            sources: [1],
            storyKey: "ranking",
            theme: "x",
          },
        ],
      },
    });
    const done = await writeFromNews(t.run([item("AI agents", "ai agents")]));
    expect(done?.weak).toBe(1);
    expect(t.kept).toHaveLength(0);
  });

  it("goes by words alone when the vectors can't be had", async () => {
    const t = setup({
      stories: { "web security": [flaw(1, "Hosts race to block php2shell attacks")] },
      past: [{ text: "Cloudflare sees early attacks on leaked PHP flaws.", topic: "Cloudflare", at: at - 3_600_000 }],
      meaning: async () => undefined,
      reply: {
        posts: [
          { item: 1, title: "Hosts race to block php2shell attacks", body: "Hosts are blocking the attacks.", sources: [1], storyKey: "php2shell", theme: "x" },
        ],
      },
    });
    const done = await writeFromNews(t.run([item("Web security", "web security")]));
    expect(done?.alike).toBe(0);
    expect(t.kept).toHaveLength(1);
  });
});
