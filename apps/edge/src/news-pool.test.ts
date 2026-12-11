// The shared story pool in workerd with a real SQLite object and the outside faked: the feeds and GNews answer from a table, the embedder is a
// words-to-vector stand-in, and the pages the pictures are found on are made up. What is kept, how stories become clusters, what the day's requests may be,
// what a refusal stops, and what a Sylo is handed.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { INDEX_DIM } from "@sylo/loop/memory-index";
import { describe, expect, it } from "vitest";
import type { LogEvent } from "./log.ts";
import type { Embedder } from "./model/embed.ts";
import { type NewsPool, POOL_REQUESTS_A_DAY, Pool, type PoolHost } from "./news-pool.ts";
import type { PoolStory } from "./news-pool-fetch.ts";
import { FEEDS, GNEWS_JOBS } from "./news-pool-fetch.ts";
import { merged, SAME_EVENT, titleKey, weighCluster } from "./news-pool-weigh.ts";

const NOW = Date.UTC(2026, 9, 24, 21, 0);
const GNEWS_EVERY = 19 * 60_000;

/** The tests' pool namespace: the generated binding types do not list it. */
const poolNamespace = (env as unknown as { NEWS_POOL?: DurableObjectNamespace<NewsPool> }).NEWS_POOL;

/** A word's vector: pseudo-random but fixed, so texts that share words share direction. */
function wordVector(word: string): Float32Array {
  let seed = 2166136261;
  for (const char of word.toLowerCase()) {
    seed = Math.imul(seed ^ char.charCodeAt(0), 16777619) >>> 0;
  }
  const out = new Float32Array(INDEX_DIM);
  for (let at = 0; at < INDEX_DIM; at += 1) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    out[at] = seed / 2 ** 31 - 1;
  }
  return out;
}

function textVector(text: string): Float32Array {
  const sum = new Float32Array(INDEX_DIM);
  for (const word of text.toLowerCase().match(/[a-z0-9]{3,}/gu) ?? []) {
    const one = wordVector(word);
    for (let at = 0; at < INDEX_DIM; at += 1) {
      sum[at] = (sum[at] ?? 0) + (one[at] ?? 0);
    }
  }
  return sum;
}

interface Fakes {
  readonly embedded: string[][];
  embedder: Embedder;
}

function fakeEmbedder(options: { fail?: () => boolean } = {}): Fakes {
  const embedded: string[][] = [];
  const embedder: Embedder = {
    model: "fake-embedding",
    embed: async (texts) => {
      if (options.fail?.() === true) {
        throw new Error("the embedding service didn't answer");
      }
      embedded.push([...texts]);
      return { vectors: texts.map(textVector), tokens: 0, costUsd: 0.00001 };
    },
  };
  return { embedded, embedder };
}

interface Item {
  readonly title: string;
  readonly description: string;
  readonly url: string;
  readonly image?: string;
  readonly at?: number;
}

const rssOf = (items: readonly Item[]): string =>
  `<rss><channel>${items
    .map(
      (item) =>
        `<item><title>${item.title}</title><link>${item.url}</link><description>${item.description}</description><pubDate>${new Date(item.at ?? NOW - 600_000).toUTCString()}</pubDate>${
          item.image === undefined ? "" : `<media:content url="${item.image}" medium="image"/>`
        }</item>`,
    )
    .join("")}</channel></rss>`;

interface Web {
  /** What each feed id answers. */
  feeds: Record<string, string>;
  /** What each GNews request answers, by its job id; a number is a status. */
  gnews: Record<string, readonly Item[] | number>;
  readonly asked: string[];
  readonly gnewsAsked: string[];
  /** When true, every feed carries an ETag and answers 304 to a request that sends it back. */
  etags: boolean;
  readonly send: PoolHost["send"];
}

function web(): Web {
  const made: Web = {
    feeds: {},
    gnews: {},
    asked: [],
    gnewsAsked: [],
    etags: false,
    send: async (url, init) => {
      made.asked.push(url);
      return url.startsWith("https://gnews.io/") ? gnewsAnswer(made, url) : feedAnswer(made, url, init);
    },
  };
  return made;
}

function gnewsAnswer(made: Web, url: string): Response {
  const parsed = new URL(url);
  const job = GNEWS_JOBS.find((each) =>
    "category" in each
      ? parsed.searchParams.get("category") === each.category && parsed.pathname.endsWith("top-headlines")
      : parsed.searchParams.get("q") === each.query,
  );
  made.gnewsAsked.push(job?.id ?? "?");
  const answer = job === undefined ? [] : (made.gnews[job.id] ?? []);
  if (typeof answer === "number") {
    return new Response("{}", { status: answer });
  }
  return Response.json({
    articles: answer.map((item) => ({
      title: item.title,
      description: item.description,
      url: item.url,
      image: item.image ?? null,
      publishedAt: new Date(item.at ?? NOW - 900_000).toISOString(),
      source: { name: "GNews Wire" },
    })),
  });
}

function feedAnswer(made: Web, url: string, init: RequestInit | undefined): Response {
  const feed = FEEDS.find((each) => each.url === url);
  if (made.etags && new Headers(init?.headers).get("if-none-match") === '"v1"') {
    return new Response(null, { status: 304 });
  }
  return new Response(
    feed === undefined ? "" : (made.feeds[feed.id] ?? "<rss><channel></channel></rss>"),
    made.etags ? { headers: { etag: '"v1"' } } : undefined,
  );
}

interface Rig {
  readonly pool: Pool;
  readonly clock: { now: number };
  readonly web: Web;
  readonly fakes: Fakes;
  readonly logs: { event: LogEvent; fields: Record<string, unknown> }[];
  readonly sql: SqlStorage;
}

let counter = 0;

async function inPool(use: (rig: Rig) => Promise<void>, options: { dailyRequests?: number; pages?: PoolHost["pages"]; embed?: Fakes } = {}): Promise<void> {
  counter += 1;
  const stub = poolNamespace?.get(poolNamespace.idFromName(`pool-test-${counter}-${crypto.randomUUID()}`));
  if (stub === undefined) {
    throw new Error("the tests' Worker has no pool");
  }
  await runInDurableObject(stub, async (_instance, state) => {
    const clock = { now: NOW };
    const sources = web();
    const fakes = options.embed ?? fakeEmbedder();
    const logs: Rig["logs"] = [];
    const pool = new Pool({
      sql: state.storage.sql,
      transaction: (work) => state.storage.transactionSync(work),
      now: () => clock.now,
      send: sources.send,
      pages: options.pages,
      gnewsKey: "test-key-not-a-secret",
      embedder: () => fakes.embedder,
      log: (event, fields) => logs.push({ event, fields }),
      dailyRequests: options.dailyRequests ?? POOL_REQUESTS_A_DAY,
      gnewsEveryMs: GNEWS_EVERY,
    });
    await use({ pool, clock, web: sources, fakes, logs, sql: state.storage.sql });
  });
}

const dessa = (outlet: string, title: string, extra: Partial<Item> = {}): Item => ({
  title,
  description: "Block said on Saturday that it built Dessa, an AI voice system that talks with customers on the phone.",
  url: `https://www.${outlet}.com/block-dessa`,
  ...extra,
});

describe("the pool's run", () => {
  it("makes one cluster of one event told by two outlets, however each words it, and counts the outlets", async () => {
    await inPool(async ({ pool, web: sources }) => {
      sources.feeds.verge = rssOf([dessa("verge", "Block unveils Dessa, an AI voice system")]);
      sources.feeds.techcrunch = rssOf([dessa("techcrunch", "Block announces Dessa AI voice system for calls")]);
      sources.feeds["nyt-world"] = rssOf([
        {
          title: "Floods close roads across northern Italy overnight",
          description: "Heavy rain closed roads and rail lines across the north of Italy on Saturday night.",
          url: "https://www.nyt.example.com/floods",
        },
      ]);
      const run = await pool.refresh();
      expect(run).toMatchObject({ skipped: false, stories: 3, newClusters: 2 });
      const found = pool.candidates(0, 50);
      const voice = found.find((each) => each.title.includes("Dessa"));
      expect(voice).toMatchObject({ publishers: 2, tags: expect.arrayContaining(["tech"]) });
      expect(voice?.links.map((link) => link.url)).toHaveLength(2);
      expect(found).toHaveLength(2);
    });
  });

  it("does not keep an ad: a trip or ticket package sold in the headline never enters the pool, and a news story that names a price does", async () => {
    await inPool(async ({ pool, web: sources }) => {
      sources.feeds.verge = rssOf([
        {
          title: "Miami Grand Prix tickets plus cruise in Caribbean to paradise islands from just \u00a32,579",
          description: "Fly to Miami for the race weekend and then sail the Caribbean on a seven night cruise with a hotel included.",
          url: "https://www.thesun.co.uk/travel/33001/miami-grand-prix-cruise/",
        },
        {
          title: "Apple's OLED touchscreen MacBook Pro could cost $2,899",
          description: "Analysts expect the first OLED MacBook Pro with a touchscreen to start at $2,899 when it arrives next year.",
          url: "https://www.macrumors.example.com/oled-macbook-pro",
        },
      ]);
      const run = await pool.refresh();
      expect(run).toMatchObject({ skipped: false, newClusters: 1 });
      expect(pool.candidates(0, 50).map((each) => each.title)).toEqual(["Apple's OLED touchscreen MacBook Pro could cost $2,899"]);
    });
  });

  it("joins a story whose headline is a held one without asking for a meaning, and drops an address it holds", async () => {
    await inPool(async ({ pool, web: sources, fakes }) => {
      const same = dessa("verge", "Block unveils Dessa voice system today");
      sources.feeds.verge = rssOf([same]);
      await pool.refresh();
      const embeddedOnce = fakes.embedded.slice(1).flat().length;
      expect(embeddedOnce).toBe(1);
      // a second outlet's identical headline joins the held cluster with no embedding at all
      sources.feeds.techcrunch = rssOf([{ ...same, url: "https://www.techcrunch.com/other" }]);
      const next = await pool.refresh();
      expect(next.newClusters).toBe(0);
      expect(fakes.embedded.slice(1).flat()).toHaveLength(embeddedOnce);
      expect(pool.candidates(0, 10)).toHaveLength(1);
      expect(pool.candidates(0, 10)[0]?.publishers).toBe(2);
      // the same pages again are nothing new
      const again = await pool.refresh();
      expect(again.newClusters).toBe(0);
      expect(fakes.embedded.slice(1).flat()).toHaveLength(embeddedOnce);
    });
  });

  it("keeps two stories of different events apart, and only joins at the same-event bar by meaning", async () => {
    expect(SAME_EVENT).toBe(0.66);
    await inPool(async ({ pool, web: sources }) => {
      sources.feeds.verge = rssOf([
        {
          title: "Whisky distillery in Japan opens a new warehouse",
          description: "A distillery in Japan opened a new maturation warehouse on the coast this week for its single malts.",
          url: "https://www.verge.example.com/whisky",
        },
        {
          title: "Chip makers report record orders for data centres",
          description: "Chip makers reported record orders for data centre processors as demand for computing keeps rising.",
          url: "https://www.verge.example.com/chips",
        },
      ]);
      const run = await pool.refresh();
      expect(run.newClusters).toBe(2);
    });
  });

  it("scores an event by its outlets, the aggregators carrying it and how lately it spread, and how sure the pool is of it", async () => {
    await inPool(async ({ pool, web: sources, sql }) => {
      sources.feeds.verge = rssOf([dessa("verge", "Block unveils Dessa, an AI voice system")]);
      await pool.refresh();
      const single = pool.candidates(0, 10)[0];
      expect(single).toMatchObject({ publishers: 1, importance: 1.13, confidence: 0.3 });
      sources.feeds.techcrunch = rssOf([dessa("techcrunch", "Block announces Dessa AI voice system for calls")]);
      sources.feeds.techmeme = `<rss><channel><item><title>x</title><link>https://www.techmeme.com/1</link><description><![CDATA[<A HREF="https://verge.com/block-dessa">x</A><B><A HREF="https://verge.com/block-dessa">Block unveils Dessa, an AI voice system</A></B> &mdash; Block built Dessa.]]></description></item></channel></rss>`;
      sources.feeds.hn = JSON.stringify({
        hits: [{ title: "Block unveils Dessa, an AI voice system", url: "https://verge.com/block-dessa", created_at_i: NOW / 1000 - 300 }],
      });
      await pool.refresh();
      const widely = pool.candidates(0, 10)[0];
      expect(widely?.publishers).toBe(2);
      expect(widely?.importance).toBeGreaterThan(single?.importance ?? 99);
      expect(widely?.confidence).toBeGreaterThanOrEqual(0.7);
      // the aggregators' marks are kept on the story they carry
      expect(sql.exec("SELECT agg, agg_rank FROM stories WHERE url = 'https://verge.com/block-dessa'").one()).toMatchObject({ agg: "techmeme", agg_rank: 1 });
    });
  });

  it("weighs a cluster from its rows: outlets, aggregator places, recency, and caps the figures", () => {
    const row = (outlet: string, extra: Record<string, unknown> = {}) => ({
      url: `https://${outlet}/x`,
      cluster: 1,
      title: "t",
      description: "d",
      source: outlet,
      outlet,
      kind: "rss",
      publishedAt: NOW - 60_000,
      image: undefined,
      agg: undefined,
      aggRank: 0,
      topic: "technology",
      ...extra,
    });
    const alone = weighCluster([row("a.com")] as never, NOW);
    expect(alone).toEqual({ publishers: 1, importance: 1.13, confidence: 0.3 });
    const many = weighCluster(["a.com", "b.com", "c.com", "d.com", "e.com", "f.com", "g.com", "h.com"].map((outlet) => row(outlet)) as never, NOW);
    expect(many.publishers).toBe(8);
    expect(many.importance).toBeLessThanOrEqual(6);
    expect(many.confidence).toBe(1);
    // a Google signal is not an outlet
    const signalled = weighCluster([row("a.com"), row("", { kind: "google", agg: "google", aggRank: 3, outlet: "" })] as never, NOW);
    expect(signalled.publishers).toBe(1);
    expect(signalled.importance).toBeGreaterThan(alone.importance);
  });

  it("tags a cluster once: its section's label first, then the nearest by meaning", async () => {
    await inPool(async ({ pool, web: sources, sql }) => {
      sources.feeds["bbc-sport"] = rssOf([
        {
          title: "Arsenal win a late derby at home",
          description: "Arsenal won a late derby at home on Saturday with a goal in the last minute of play.",
          url: "https://www.bbc.example.com/arsenal",
        },
      ]);
      await pool.refresh();
      const [first] = pool.candidates(0, 5);
      expect(first?.tags[0]).toBe("sports");
      expect(first?.tags.length).toBeGreaterThan(0);
      expect(first?.tags.length).toBeLessThanOrEqual(3);
      const stored = sql.exec("SELECT tags FROM clusters").one();
      // tags are fixed when the cluster is made: a later story joining it does not change them
      sources.feeds.techcrunch = rssOf([
        { title: "Arsenal win a late derby at home today", description: "Arsenal won a late derby at home.", url: "https://www.tc.example.com/arsenal" },
      ]);
      await pool.refresh();
      expect(sql.exec("SELECT tags FROM clusters").one()).toEqual(stored);
    });
  });
});

describe("a picture for every story that has one", () => {
  const page =
    (html: string): NonNullable<PoolHost["pages"]> =>
    async (url) => ({ url, status: 200, contentType: "text/html", body: new TextEncoder().encode(html) });

  it("takes the provider's picture, else the article's own lead (og, then twitter), once per story", async () => {
    const asked: string[] = [];
    const pages: NonNullable<PoolHost["pages"]> = async (url, signal) => {
      asked.push(url);
      return page('<html><head><meta property="og:image" content="https://cdn.example.com/lead.jpg"></head><body></body></html>')(url, signal);
    };
    await inPool(
      async ({ pool, web: sources }) => {
        sources.feeds.verge = rssOf([dessa("verge", "Block unveils Dessa, an AI voice system", { image: "https://cdn.example.com/given.jpg" })]);
        sources.feeds.wired = rssOf([
          {
            title: "Dockworkers strike closes a port for a third day",
            description: "Dockworkers closed the port for a third day as talks over pay broke down on Saturday afternoon.",
            url: "https://www.wired.example.com/strike",
          },
        ]);
        const run = await pool.refresh();
        const byTitle = new Map(pool.candidates(0, 10).map((each) => [each.title, each.image]));
        expect(byTitle.get("Block unveils Dessa, an AI voice system")).toBe("https://cdn.example.com/given.jpg");
        expect(byTitle.get("Dockworkers strike closes a port for a third day")).toBe("https://cdn.example.com/lead.jpg");
        expect(run.pictures).toBe(1);
        // a story with a picture is not fetched, and one fetched is not fetched again
        expect(asked).toEqual(["https://wired.example.com/strike"]);
        await pool.refresh();
        expect(asked).toHaveLength(1);
      },
      { pages },
    );
  });

  it("does not try again for a page with none, and a page that cannot be read costs the story its picture alone", async () => {
    const asked: string[] = [];
    const pages: NonNullable<PoolHost["pages"]> = async (url) => {
      asked.push(url);
      if (url.includes("broken")) {
        throw new Error("down");
      }
      return { url, status: 200, contentType: "text/html", body: new TextEncoder().encode("<html><body>no picture here</body></html>") };
    };
    await inPool(
      async ({ pool, web: sources }) => {
        sources.feeds.verge = rssOf([
          {
            title: "Story about the first thing that happened today",
            description: "The first thing that happened today was reported at length by the outlet on its site.",
            url: "https://www.verge.example.com/first",
          },
          {
            title: "Story about the second broken page on a site",
            description: "A second story whose page cannot be fetched at all by the pool when it asks for it.",
            url: "https://www.verge.example.com/broken",
          },
        ]);
        await pool.refresh();
        await pool.refresh();
        expect(asked.sort()).toEqual(["https://verge.example.com/broken", "https://verge.example.com/first"]);
        expect(pool.candidates(0, 10).every((each) => each.image === undefined)).toBe(true);
      },
      { pages },
    );
  });
});

describe("a picture for the stories whose feed gave none", () => {
  const lead = (name: string): string => `<html><head><meta property="og:image" content="https://img.example.net/${name}.jpg"></head><body></body></html>`;
  const answer =
    (html: string, status = 200): NonNullable<PoolHost["pages"]> =>
    async (url) => ({
      url,
      status,
      contentType: "text/html",
      body: new TextEncoder().encode(html),
    });
  const story = (outlet: string, path: string, headline: string): Item => ({
    title: headline,
    description: `${headline}, said officials on Saturday, in a statement that ran to several paragraphs on the outlet's site.`,
    // each outlet is a site of its own, as a refusal is held against a site
    url: `https://www.${outlet}-news.com/${path}`,
  });

  it("reads no more than the run's cap of pages, one a cluster, the most important first", async () => {
    const asked: string[] = [];
    const pages: NonNullable<PoolHost["pages"]> = async (url, signal) => {
      asked.push(url);
      return await answer(lead(String(asked.length)))(url, signal);
    };
    await inPool(
      async ({ pool, web: sources }) => {
        sources.feeds.verge = rssOf(Array.from({ length: 60 }, (_, at) => story(`site${at}`, `s${at}`, `Zq${at}alpha Zq${at}beta Zq${at}gamma Zq${at}delta`)));
        const run = await pool.refresh();
        expect(run.pictureTries).toBe(40);
        expect(asked).toHaveLength(40);
        expect(new Set(asked).size).toBe(40);
        expect(run.pictures).toBe(40);
        // the rest wait for the next run
        expect((await pool.refresh()).pictureTries).toBe(20);
      },
      { pages },
    );
  });

  it("leaves an outlet alone for hours when its pages refuse a read, and counts it", async () => {
    const asked: string[] = [];
    const pages: NonNullable<PoolHost["pages"]> = async (url, signal) => {
      asked.push(url);
      return await answer("<html></html>", 403)(url, signal);
    };
    await inPool(
      async ({ pool, web: sources, clock, logs }) => {
        sources.feeds.verge = rssOf([story("walled", "a", "First walled story about a harbour"), story("walled", "b", "Second walled story about a bridge")]);
        const first = await pool.refresh();
        expect(first).toMatchObject({ pictureTries: 1, pictureBlocked: 1, pictures: 0 });
        clock.now += 3_600_000;
        await pool.refresh();
        expect(asked).toHaveLength(1);
        clock.now += 6 * 3_600_000;
        sources.feeds.verge = rssOf([story("walled", "b", "Second walled story about a bridge"), story("walled", "c", "Third walled story about a tunnel")]);
        await pool.refresh();
        expect(asked.length).toBeGreaterThan(1);
        expect(logs.find((each) => each.event === "pool.fetch")?.fields).toMatchObject({ picture_tries: 1, picture_blocked: 1 });
      },
      { pages },
    );
  });

  it("forgets an outlet's hold and a default picture with the week's stories", async () => {
    const pages: NonNullable<PoolHost["pages"]> = async (url, signal) =>
      await answer(url.includes("walled") ? "<html></html>" : lead("share-card"), url.includes("walled") ? 403 : 200)(url, signal);
    await inPool(
      async ({ pool, web: sources, clock, sql }) => {
        sources.feeds.verge = rssOf([
          story("walled", "a", "Gateway harbour closes after storm damage"),
          story("shop", "b", "Senate passes a budget after marathon session"),
          story("shop", "c", "Glacier lake flood threatens Himalayan villages"),
        ]);
        await pool.refresh();
        await pool.refresh();
        const held = (like: string): number => Number(sql.exec("SELECT COUNT(*) AS n FROM meta WHERE key LIKE ?", like).one().n);
        expect(held("page_halt:%")).toBeGreaterThan(0);
        expect(held("default:%")).toBe(1);
        clock.now += 8 * 86_400_000;
        sources.feeds.verge = rssOf([]);
        await pool.refresh();
        expect([held("page_halt:%"), held("default:%")]).toEqual([0, 0]);
      },
      { pages },
    );
  });

  it("does not try an outlet again in the same run once it has refused or failed, and goes on with the others", async () => {
    for (const failure of ["refused", "down"] as const) {
      const asked: string[] = [];
      const pages: NonNullable<PoolHost["pages"]> = async (url, signal) => {
        asked.push(url);
        if (url.includes("walled")) {
          if (failure === "down") {
            throw new Error("down");
          }
          return await answer("<html></html>", 403)(url, signal);
        }
        return await answer(lead(String(asked.length)))(url, signal);
      };
      await inPool(
        async ({ pool, web: sources }) => {
          const words = (at: number): string => `Zq${at}alpha Zq${at}beta Zq${at}gamma Zq${at}delta`;
          sources.feeds.verge = rssOf([
            ...Array.from({ length: 10 }, (_, at) => story("walled", `s${at}`, words(at))),
            ...Array.from({ length: 3 }, (_, at) => story("open", `s${at}`, words(20 + at))),
          ]);
          const run = await pool.refresh();
          expect(
            asked.filter((url) => url.includes("walled")),
            failure,
          ).toHaveLength(1);
          expect(
            asked.filter((url) => url.includes("open")),
            failure,
          ).toHaveLength(3);
          expect(run.pictureTries, failure).toBe(4);
          expect(run.pictureBlocked, failure).toBe(failure === "refused" ? 1 : 0);
          expect(run.pictures, failure).toBe(3);
        },
        { pages },
      );
    }
  });

  it("holds back a tenant of a shared host by its own name, not the whole host", async () => {
    const asked: string[] = [];
    const pages: NonNullable<PoolHost["pages"]> = async (url, signal) => {
      asked.push(url);
      return await answer(url.includes("//walled.github.io") ? "<html></html>" : lead(String(asked.length)), url.includes("//walled.github.io") ? 403 : 200)(
        url,
        signal,
      );
    };
    const on = (host: string, path: string, headline: string): Item => ({ ...story("x", path, headline), url: `https://${host}/${path}` });
    await inPool(
      async ({ pool, web: sources, clock }) => {
        sources.feeds.verge = rssOf([
          on("walled.github.io", "a", "Zq1alpha Zq1beta Zq1gamma Zq1delta"),
          on("open.github.io", "b", "Zq2alpha Zq2beta Zq2gamma Zq2delta"),
        ]);
        expect(await pool.refresh()).toMatchObject({ pictureTries: 2, pictureBlocked: 1, pictures: 1 });
        clock.now += 60_000;
        sources.feeds.verge = rssOf([
          on("walled.github.io", "c", "Zq3alpha Zq3beta Zq3gamma Zq3delta"),
          on("other.github.io", "d", "Zq4alpha Zq4beta Zq4gamma Zq4delta"),
        ]);
        await pool.refresh();
        expect(asked).toContain("https://other.github.io/d");
        expect(asked).not.toContain("https://walled.github.io/c");
      },
      { pages },
    );
  });

  it("is not starved by outlets held back that rank above every other story", async () => {
    const asked: string[] = [];
    const pages: NonNullable<PoolHost["pages"]> = async (url, signal) => {
      asked.push(url);
      return await (url.includes("walled") ? answer("<html></html>", 403) : answer(lead("open")))(url, signal);
    };
    await inPool(
      async ({ pool, web: sources, clock }) => {
        const words = (at: number): string => `Zq${at}alpha Zq${at}beta Zq${at}gamma Zq${at}delta`;
        sources.feeds.verge = rssOf([story("walled", "first", words(0))]);
        await pool.refresh();
        clock.now += 60_000;
        // 270 newer stories of the held outlet outrank the one story of another, and fill more than the 240 rows a run first looks at
        const newer = (from: number): Item[] =>
          Array.from({ length: 90 }, (_, at) => ({ ...story("walled", `n${from + at}`, words(from + at)), at: NOW - 30_000 }));
        sources.feeds.verge = rssOf([...newer(1), story("open", "lone", words(500))]);
        sources.feeds.techcrunch = rssOf(newer(100));
        sources.feeds.wired = rssOf(newer(200));
        const run = await pool.refresh();
        expect(asked).toContain("https://open-news.com/lone");
        expect(run.pictures).toBe(1);
      },
      { pages },
    );
  });

  it("tries a page that did not answer once more, then stops", async () => {
    let calls = 0;
    const pages: NonNullable<PoolHost["pages"]> = async () => {
      calls += 1;
      throw new Error("down");
    };
    await inPool(
      async ({ pool, web: sources, clock }) => {
        sources.feeds.verge = rssOf([story("flaky", "a", "A story whose page does not answer today")]);
        for (let round = 0; round < 5; round += 1) {
          await pool.refresh();
          clock.now += 20 * 60_000;
        }
        expect(calls).toBe(2);
      },
      { pages },
    );
  });

  it("keeps a picture only the first story of an outlet names, and drops one the outlet puts on another story too", async () => {
    const pages: NonNullable<PoolHost["pages"]> = async (url, signal) =>
      await answer(lead(url.includes("shared") ? "share-card" : (url.split("/").pop() ?? "x")))(url, signal);
    await inPool(
      async ({ pool, web: sources }) => {
        sources.feeds.verge = rssOf([
          story("shop", "shared-1", "Warehouse fire guts a textile mill overnight"),
          story("shop", "own", "Senate passes a budget after marathon session"),
          story("shop", "shared-2", "Glacier lake flood threatens Himalayan villages"),
        ]);
        await pool.refresh();
        await pool.refresh();
        const byTitle = new Map(pool.candidates(0, 10).map((each) => [each.title, each.image]));
        expect(byTitle.get("Senate passes a budget after marathon session")).toBe("https://img.example.net/own.jpg");
        expect(byTitle.get("Warehouse fire guts a textile mill overnight")).toBeUndefined();
        expect(byTitle.get("Glacier lake flood threatens Himalayan villages")).toBeUndefined();
      },
      { pages },
    );
  });

  it("counts the last day's clusters and those with a picture", async () => {
    await inPool(
      async ({ pool, web: sources, logs }) => {
        sources.feeds.verge = rssOf([
          { ...story("one", "a", "A story that comes with a picture"), image: "https://img.example.net/given.jpg" },
          story("two", "b", "A story whose page has none"),
        ]);
        await pool.refresh();
        expect(logs.find((each) => each.event === "pool.fetch")?.fields).toMatchObject({ recent_clusters: 2, recent_with_picture: 1 });
      },
      { pages: answer("<html><head></head></html>") },
    );
  });
});

describe("GNews", () => {
  it("is asked for the categories and the seed topics, spread over the day, no more than the day's requests", async () => {
    await inPool(
      async ({ pool, clock, web: sources }) => {
        const first = await pool.refresh();
        // 12 requests a day over the 75 rounds left in it is one a round, from the top of the list
        expect(first.gnewsRequests).toBeGreaterThanOrEqual(1);
        expect(first.gnewsRequests).toBeLessThanOrEqual(2);
        let asked = sources.gnewsAsked.length;
        for (let round = 0; round < 9; round += 1) {
          clock.now += GNEWS_EVERY;
          await pool.refresh();
        }
        asked = sources.gnewsAsked.length;
        expect(asked).toBeLessThanOrEqual(12);
        expect(asked).toBeGreaterThanOrEqual(10);
      },
      { dailyRequests: 12 },
    );
  });

  it("asks every job in one round when the day can pay for them, and the next round starts where this one stopped", async () => {
    await inPool(async ({ pool, clock, web: sources }) => {
      const run = await pool.refresh();
      expect(run.gnewsRequests).toBe(Math.min(GNEWS_JOBS.length, Math.ceil(POOL_REQUESTS_A_DAY / Math.floor((86_400_000 - (NOW % 86_400_000)) / GNEWS_EVERY))));
      expect(new Set(sources.gnewsAsked).size).toBe(sources.gnewsAsked.length);
      // within the round's interval the feeds are polled and GNews is not
      const before = sources.gnewsAsked.length;
      clock.now += 5 * 60_000;
      await pool.refresh();
      expect(sources.gnewsAsked.length).toBe(before);
    });
  });

  it("stops the run at a 403 and does not ask again until the UTC day turns, saying so in its log", async () => {
    await inPool(async ({ pool, clock, web: sources, logs }) => {
      sources.gnews["top:general"] = 403;
      const run = await pool.refresh();
      expect(run.gnewsRequests).toBeLessThan(GNEWS_JOBS.length);
      expect(run.errors).toBeGreaterThan(0);
      expect(logs.some((each) => each.event === "pool.refused" && each.fields.status === 403)).toBe(true);
      const asked = sources.gnewsAsked.length;
      clock.now += GNEWS_EVERY + 60_000;
      await pool.refresh();
      expect(sources.gnewsAsked.length).toBe(asked);
      // the next day it asks again
      clock.now = Date.UTC(2026, 9, 25, 0, 5);
      await pool.refresh();
      expect(sources.gnewsAsked.length).toBeGreaterThan(asked);
    });
  });

  it("stops at a 429 and tries again in five minutes", async () => {
    await inPool(async ({ pool, clock, web: sources, logs }) => {
      sources.gnews["top:general"] = 429;
      await pool.refresh();
      expect(logs.some((each) => each.event === "pool.refused" && each.fields.status === 429)).toBe(true);
      const asked = sources.gnewsAsked.length;
      clock.now += 4 * 60_000;
      await pool.refresh();
      expect(sources.gnewsAsked.length).toBe(asked);
      sources.gnews["top:general"] = [];
      clock.now += 2 * GNEWS_EVERY;
      await pool.refresh();
      expect(sources.gnewsAsked.length).toBeGreaterThan(asked);
    });
  });

  it("does not ask for an hour after the embedder failed, as what it gave could not be placed, and asks again once the hour is over", async () => {
    let down = false;
    const fakes = fakeEmbedder({ fail: () => down });
    await inPool(
      async ({ pool, clock, web: sources }) => {
        sources.feeds.verge = rssOf([dessa("verge", "Block unveils Dessa, an AI voice system")]);
        await pool.refresh();
        expect(sources.gnewsAsked.length).toBeGreaterThan(0);
        down = true;
        sources.feeds.verge = rssOf([dessa("verge", "A different story about something else entirely", { url: "https://www.verge.com/something-else" })]);
        clock.now += GNEWS_EVERY;
        const failed = await pool.refresh();
        expect(failed.errors).toBeGreaterThan(0);
        const asked = sources.gnewsAsked.length;
        // the rounds that come within the hour are not made
        for (const minutes of [19, 38, 57]) {
          clock.now = NOW + GNEWS_EVERY + minutes * 60_000 - 1_000;
          await pool.refresh();
          expect(sources.gnewsAsked.length).toBe(asked);
        }
        down = false;
        // an hour from the last failure, which the rounds above each made again
        clock.now += 61 * 60_000;
        await pool.refresh();
        expect(sources.gnewsAsked.length).toBeGreaterThan(asked);
      },
      { embed: fakes, dailyRequests: 12 },
    );
  });

  it("counts each request in the day before it is sent, so a run cut off can only over-count", async () => {
    await inPool(async ({ pool, web: sources, sql }) => {
      const counted: number[] = [];
      sources.gnews = new Proxy<Web["gnews"]>(
        {},
        {
          get: () => {
            const row = sql.exec("SELECT value FROM meta WHERE key = 'gnews_requests'").toArray()[0];
            counted.push(Number(String(row?.value ?? "|0").split("|")[1]));
            return [];
          },
        },
      );
      const run = await pool.refresh();
      expect(run.gnewsRequests).toBeGreaterThan(0);
      // at the first request the day already held it; at the last, all of them
      expect(counted[0]).toBeGreaterThanOrEqual(1);
      expect(counted.at(-1)).toBe(run.gnewsRequests);
    });
  });

  it("takes its stories into the pool like any other, with the section it was asked under as the tag", async () => {
    await inPool(async ({ pool, web: sources }) => {
      sources.gnews["top:health"] = [
        {
          title: "Hospitals open a new ward for children this winter",
          description: "Hospitals will open a new ward for children this winter after a long campaign by families and doctors.",
          url: "https://www.gnewswire.example.com/ward",
        },
      ];
      await pool.refresh();
      expect(pool.candidates(0, 5)[0]?.tags[0]).toBe("health");
    });
  });
});

describe("what the pool does with trouble and time", () => {
  it("stores nothing it could not give a meaning, tries it again next run, and goes on when a feed fails", async () => {
    let down = true;
    const fakes = fakeEmbedder({ fail: () => down });
    await inPool(
      async ({ pool, web: sources }) => {
        sources.feeds.verge = rssOf([dessa("verge", "Block unveils Dessa, an AI voice system")]);
        const first = await pool.refresh();
        expect(first.errors).toBeGreaterThan(0);
        expect(pool.candidates(0, 10)).toEqual([]);
        down = false;
        const second = await pool.refresh();
        expect(second.newClusters).toBe(1);
      },
      { embed: fakes },
    );
  });

  it("does not remember a feed's ETag until its stories are in, so a failed embed does not hide them behind a 304", async () => {
    let down = true;
    const fakes = fakeEmbedder({ fail: () => down });
    await inPool(
      async ({ pool, web: sources }) => {
        sources.etags = true;
        sources.feeds.verge = rssOf([dessa("verge", "Block unveils Dessa, an AI voice system")]);
        await pool.refresh();
        down = false;
        const second = await pool.refresh();
        expect(second.newClusters).toBe(1);
        const third = await pool.refresh();
        expect(third.newClusters).toBe(0);
        expect(third.feedsUnchanged).toBeGreaterThan(0);
      },
      { embed: fakes },
    );
  });

  it("forgets a story a week old and a cluster with none left", async () => {
    await inPool(async ({ pool, clock, web: sources, sql }) => {
      sources.feeds.verge = rssOf([dessa("verge", "Block unveils Dessa, an AI voice system", { at: NOW - 60_000 })]);
      await pool.refresh();
      expect(sql.exec("SELECT COUNT(*) AS n FROM stories").one().n).toBe(1);
      sources.feeds.verge = "<rss><channel></channel></rss>";
      clock.now += 8 * 86_400_000;
      await pool.refresh();
      expect(sql.exec("SELECT COUNT(*) AS n FROM stories").one().n).toBe(0);
      expect(sql.exec("SELECT COUNT(*) AS n FROM clusters").one().n).toBe(0);
    });
  });

  it("logs the run in counts and codes only", async () => {
    await inPool(async ({ pool, web: sources, logs }) => {
      sources.feeds.verge = rssOf([dessa("verge", "Block unveils Dessa, an AI voice system")]);
      await pool.refresh();
      const line = logs.find((each) => each.event === "pool.fetch");
      expect(Object.keys(line?.fields ?? {}).sort()).toEqual([
        "duration_ms",
        "errors",
        "feeds_unchanged",
        "gnews_requests",
        "new_clusters",
        "picture_blocked",
        "picture_tries",
        "pictures",
        "recent_clusters",
        "recent_with_picture",
        "requests",
        "stories",
      ]);
      expect(JSON.stringify(logs)).not.toContain("Dessa");
      expect(JSON.stringify(logs)).not.toContain("test-key");
    });
  });

  it("runs once at a time", async () => {
    await inPool(async ({ pool, web: sources }) => {
      sources.feeds.verge = rssOf([dessa("verge", "Block unveils Dessa, an AI voice system")]);
      const [one, two] = await Promise.all([pool.refresh(), pool.refresh()]);
      expect([one.skipped, two.skipped].sort()).toEqual([false, true]);
    });
  });

  it("keeps the embedding money of the day under its own cap, which no person's account pays", async () => {
    await inPool(async ({ pool }) => {
      expect(pool.guard.allows()).toBe(true);
      pool.guard.record(0.49);
      expect(pool.guard.allows()).toBe(true);
      pool.guard.record(0.02);
      expect(pool.guard.allows()).toBe(false);
    });
  });
});

describe("what a Sylo is handed", () => {
  it("is clusters since a time, newest and most important, with a count it can ask first, and nothing about who asks", async () => {
    await inPool(async ({ pool, clock, web: sources }) => {
      sources.feeds.verge = rssOf([
        dessa("verge", "Block unveils Dessa, an AI voice system", { at: NOW - 30 * 3_600_000 }),
        {
          title: "Fresh story about a harbour festival in the north",
          description: "A harbour festival opened in the north this weekend with boats, music and food stalls along the quay.",
          url: "https://www.verge.example.com/harbour",
          at: NOW - 600_000,
        },
      ]);
      await pool.refresh();
      expect(pool.count(NOW - 60 * 60_000)).toBe(1);
      expect(pool.count(NOW - 48 * 3_600_000)).toBe(2);
      expect(pool.candidates(NOW - 60 * 60_000, 10).map((each) => each.title)).toEqual(["Fresh story about a harbour festival in the north"]);
      expect(pool.candidates(0, 1)).toHaveLength(1);
      clock.now += 1;
    });
  });

  it("hands over a spread, not only the newest: an older event many outlets ran is in a short list beside the freshest ones", async () => {
    await inPool(async ({ pool, web: sources }) => {
      const fresh = ["quasar", "tundra", "velvet", "walrus", "yonder", "zephyr", "amber", "bishop", "cobalt", "dahlia", "ember", "fjord"].map((word, at) => ({
        title: `${word} ${word}s ${word}ing ${word}ed`,
        description: `${word}s ${word}ing ${word}ed ${word}ly ${word}ness`,
        url: `https://www.fresh${at}.com/${word}`,
        at: NOW - 60_000 * (at + 1),
      }));
      sources.feeds.verge = rssOf(fresh);
      for (const id of ["bbc-tech", "guardian-tech", "nyt-tech", "cnbc"]) {
        sources.feeds[id] = rssOf([dessa(id, "Block unveils Dessa, an AI voice system", { at: NOW - 6 * 3_600_000 })]);
      }
      await pool.refresh();
      const short = pool.candidates(0, 6);
      expect(short).toHaveLength(6);
      expect(short.some((each) => /Dessa/u.test(each.title))).toBe(true);
      expect(short.some((each) => each.title.startsWith("quasar"))).toBe(true);
    });
  });

  it("hands the same list to whoever asks the same thing within the minute, and a fresh one once the pool has taken in more", async () => {
    await inPool(async ({ pool, clock, web: sources }) => {
      sources.feeds.verge = rssOf([dessa("verge", "Block unveils Dessa, an AI voice system")]);
      await pool.refresh();
      const first = pool.candidates(NOW - 2 * 86_400_000, 10);
      expect(pool.candidates(NOW - 2 * 86_400_000 + 5_000, 10)).toEqual(first);
      // what a caller does to its copy does not reach the next asker's
      first.pop();
      expect(pool.candidates(NOW - 2 * 86_400_000, 10)).toHaveLength(1);
      clock.now += 61_000;
      const second = pool.candidates(NOW - 2 * 86_400_000, 10);
      sources.feeds["bbc-tech"] = rssOf([
        {
          title: "Fresh story about a harbour festival in the north",
          description: "A harbour festival opened in the north this weekend with boats, music and food stalls along the quay.",
          url: "https://www.bbc.example.com/harbour",
          at: clock.now - 60_000,
        },
      ]);
      await pool.refresh();
      expect(pool.candidates(NOW - 2 * 86_400_000, 10).length).toBe(second.length + 1);
    });
  });

  it("leaves out a cluster that only Google News carries, as there is no page to cite", async () => {
    await inPool(async ({ pool, web: sources }) => {
      sources.feeds["google-top"] =
        `<rss><channel><item><title>Parliament votes on a long awaited budget - Example Wire</title><link>https://news.google.com/rss/articles/CBMi123</link><pubDate>${new Date(NOW - 60_000).toUTCString()}</pubDate></item></channel></rss>`;
      await pool.refresh();
      expect(pool.candidates(0, 10)).toEqual([]);
      expect(pool.count(0)).toBe(0);
    });
  });

  it("crosses the call whole: vectors arrive as vectors", async () => {
    counter += 1;
    const stub = poolNamespace?.get(poolNamespace.idFromName(`pool-rpc-${counter}`));
    if (stub === undefined) {
      throw new Error("the tests' Worker has no pool");
    }
    await runInDurableObject(stub, async (_instance, state) => {
      const sources = web();
      sources.feeds.verge = rssOf([dessa("verge", "Block unveils Dessa, an AI voice system")]);
      const fakes = fakeEmbedder();
      const pool = new Pool({
        sql: state.storage.sql,
        transaction: (work) => state.storage.transactionSync(work),
        now: () => NOW,
        send: sources.send,
        pages: undefined,
        gnewsKey: undefined,
        embedder: () => fakes.embedder,
        log: () => undefined,
        dailyRequests: 0,
        gnewsEveryMs: GNEWS_EVERY,
      });
      await pool.refresh();
    });
    expect(await stub.count(0)).toBe(1);
    const [only] = await stub.candidates(0, 5);
    expect(only?.links[0]?.url).toBe("https://verge.com/block-dessa");
  });
});

describe("two copies of one page", () => {
  const copy = (extra: Partial<PoolStory>): PoolStory => ({
    url: "https://www.example.com/a",
    title: "Headline",
    description: "short",
    source: "example.com",
    publishedAt: NOW,
    image: undefined,
    topic: "technology",
    kind: "rss",
    ...extra,
  });

  it("merge the same whichever came first: the outlet's headline, the longer text, any picture, and the aggregator's place", () => {
    const outlet = copy({ title: "The outlet's own headline", description: "a longer description than the other", image: "https://cdn.example.com/p.jpg" });
    const aggregator = copy({ title: "Aggregator headline", description: "tiny", kind: "techmeme", rank: 3, source: "techmeme" });
    const one = merged(outlet, aggregator);
    const other = merged(aggregator, outlet);
    expect(one).toEqual(other);
    expect(one).toMatchObject({
      title: "The outlet's own headline",
      description: "a longer description than the other",
      image: "https://cdn.example.com/p.jpg",
      rank: 3,
      kind: "techmeme",
    });
  });
});

describe("headline keys", () => {
  it("are the sorted stems of the meaningful words, and empty for a headline too short to tell from another", () => {
    expect(titleKey("Block unveils Dessa voice system")).toBe(titleKey("Voice system Dessa: Block unveils"));
    expect(titleKey("Apple earnings")).toBe("");
  });
});
