// The shared story pool: one Durable Object, `"global"`, that holds the day's public news for everyone. A cron wakes it every few minutes
// (`refresh`): it polls the outlets' feeds and the aggregators' front pages each time, and GNews's top headlines and a seed list of broad topics every
// fourth or so, keeps the requests inside a daily budget, folds the stories into clusters (one cluster is one event told by many outlets), tags each cluster once,
// scores how much it matters and how sure the pool is that it is real, finds each cluster a picture, and forgets what is a week old.
//
// A person's Sylo reads it through `candidates` and `count` (a Durable Object call) and picks from what comes back inside its own object. The calls take
// a time and a number, nothing else: the pool never learns who asks, what they follow or what they were shown, and it holds no account's data at all.
// Its paid work is its own, under its own caps: GNews's requests a day (`POOL_REQUESTS_A_DAY`) and the embeddings' money a day (`EMBED_USD_A_DAY`), both
// kept in its own storage; nothing it spends is any person's.
//
// What is stored is stories as the outlets and the provider published them (headline, a short description, address, publisher, picture address, when),
// for a week, so a story reaches whoever opens the app in that time. Logs are counts and codes.

import { DurableObject } from "cloudflare:workers";
import { FetchError, type GuardedFetchParts, guardedFetch } from "@sylo/cli/guarded-fetch";
import type { PoolCandidate } from "@sylo/loop/feed-choose";
import { isOffer } from "@sylo/loop/feed-curate";
import { INDEX_DIM } from "@sylo/loop/memory-index";
import { type Log, logEvent } from "./log.ts";
import { EMBED_BATCH, type Embedder, type EmbedEnv, embedderFromEnv } from "./model/embed.ts";
import { GnewsRefused } from "./model/news-gnews.ts";
import type { NewsEnv } from "./model/news-search.ts";
import type { SpendGuard } from "./model/spend.ts";
import {
  FEEDS,
  type Feed,
  type FeedMark,
  GNEWS_JOBS,
  type GnewsJob,
  holdOf,
  outletOf,
  type PoolStory,
  pollFeed,
  runGnewsJob,
  type Send,
  storyUrl,
} from "./news-pool-fetch.ts";
import { HEAD_BYTES_MAX, HEAD_END, leadPicture } from "./news-pool-pictures.ts";
import { embedText, merged, nearest, type Row, SAME_EVENT, TAG_TEXT, tagNames, tagsFor, titleKey, weighCluster } from "./news-pool-weigh.ts";

/** The most GNews requests a UTC day. The cron's runs spread it: 33 requests every 20 minutes is 2,376. */
export const POOL_REQUESTS_A_DAY = 2400;
/** The least time between two GNews rounds; the cron is faster than this, so most runs poll the feeds alone. */
export const GNEWS_EVERY_MS = 19 * 60_000;
/** The most the pool's embeddings may cost in a UTC day (USD): a few hundred new stories a run at a fraction of a cent. */
export const EMBED_USD_A_DAY = 0.5;
const KEEP_MS = 7 * 86_400_000;
const CLUSTER_WINDOW_MS = 48 * 3_600_000;
/** The most article pages a run reads for a picture, and how many at once: each is read once for everyone, its head only, never on a person's open. */
const IMAGES_PER_RUN = 40;
const PAGES_AT_ONCE = 8;
/** The waiting stories a run looks through, a batch at a time, to fill its pages: outlets being left alone are passed over, however many rank above the rest. */
const CANDIDATES_BATCH = IMAGES_PER_RUN * 6;
const CANDIDATES_SCANNED_MAX = CANDIDATES_BATCH * 10;

/** A story whose page is to be read: its address, its publisher (the column), whom its holds are kept under (`holdOf`), and the tries it has had. */
interface Waiting {
  readonly url: string;
  readonly outlet: string;
  readonly hold: string;
  readonly tried: number;
}
const FEED_CONCURRENCY = 8;
const GNEWS_CONCURRENCY = 4;
const PAGE_MS = 5_000;
const PAGE_REDIRECTS_MAX = 3;
/** How many times a story's page is tried when it fails for a reason that may pass (a timeout, a server error); a page that answered is tried once. */
const PAGE_TRIES_MAX = 2;
/** How long an outlet whose pages refuse a read (401, 403, 429) is left alone, and one whose pages fail. */
const PAGE_REFUSED_MS = 6 * 3_600_000;
const PAGE_FAILED_MS = 15 * 60_000;
const RATE_HALT_MS = 5 * 60_000;
/** How long GNews is not asked after the embedder failed: what it gave would be lost, and each request is one of the day's few. */
const EMBED_BACKOFF_MS = 3_600_000;

export interface PoolEnv extends EmbedEnv, NewsEnv {
  /** Optional overrides for a key on a smaller plan (the budget a UTC day, and the minutes between GNews rounds); unset, the constants above. */
  readonly POOL_REQUESTS_A_DAY?: string;
  readonly POOL_GNEWS_EVERY_MINUTES?: string;
}

/** What a run came to, in counts. */
export interface PoolRun {
  readonly skipped: boolean;
  readonly requests: number;
  readonly gnewsRequests: number;
  readonly stories: number;
  readonly newClusters: number;
  readonly errors: number;
  readonly feedsUnchanged: number;
  readonly pictures: number;
  /** The article pages read for a picture, and those that refused to be read. */
  readonly pictureTries: number;
  readonly pictureBlocked: number;
  readonly durationMs: number;
}

export interface PoolHost {
  readonly sql: SqlStorage;
  /** Runs `work` as one transaction. */
  readonly transaction: <T>(work: () => T) => T;
  readonly now: () => number;
  readonly send: Send;
  /** The guarded fetch an article page is read with, for its picture; none and the pool finds no pictures of its own. */
  readonly pages:
    | ((
        url: string,
        signal: AbortSignal,
      ) => Promise<{ readonly status: number; readonly contentType: string | undefined; readonly body: Uint8Array; readonly url: string }>)
    | undefined;
  readonly gnewsKey: string | undefined;
  /** The embedder, made over the pool's own guard (`Pool.guard`) so its money is the pool's day and no person's. */
  readonly embedder: (guard: SpendGuard) => Embedder | undefined;
  readonly log: Log;
  readonly dailyRequests: number;
  readonly gnewsEveryMs: number;
}

function blobOf(vector: Float32Array): ArrayBuffer {
  return vector.buffer.slice(vector.byteOffset, vector.byteOffset + vector.byteLength) as ArrayBuffer;
}

function vectorOf(value: unknown): Float32Array | undefined {
  if (!(value instanceof ArrayBuffer) || value.byteLength !== INDEX_DIM * 4) {
    return undefined;
  }
  return new Float32Array(value.slice(0));
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");
const number = (value: unknown): number => (typeof value === "number" ? value : 0);

async function mapLimit<T, R>(items: readonly T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  let next = 0;
  const lanes = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const at = next;
      next += 1;
      if (at >= items.length) {
        return;
      }
      out[at] = await work(items[at] as T);
    }
  });
  await Promise.all(lanes);
  return out;
}

function rowOf(each: Record<string, SqlStorageValue>): Row {
  return {
    url: text(each.url),
    cluster: number(each.cluster_id),
    title: text(each.title),
    description: text(each.description),
    source: text(each.source),
    outlet: text(each.outlet),
    kind: text(each.kind),
    publishedAt: number(each.published_at),
    image: typeof each.image === "string" && each.image !== "" ? each.image : undefined,
    agg: typeof each.agg === "string" ? each.agg : undefined,
    aggRank: number(each.agg_rank),
    topic: text(each.topic),
  };
}

/** How long a list handed out is kept for the next asker. */
const LIST_KEPT_MS = 60_000;

export class Pool {
  readonly #host: PoolHost;
  readonly #embedder: Embedder | undefined;
  readonly #state: { running: boolean } = { running: false };
  /** The last list handed out, kept a minute: it is the same for everyone who asks for the same window. */
  #listed: { readonly at: number; readonly since: number; readonly limit: number; readonly list: PoolCandidate[] } | undefined;

  constructor(host: PoolHost) {
    this.#host = host;
    this.#migrate();
    this.#embedder = host.embedder(this.guard);
  }

  #sql(query: string, ...bindings: SqlStorageValue[]): SqlStorageCursor<Record<string, SqlStorageValue>> {
    return this.#host.sql.exec(query, ...bindings);
  }

  #migrate(): void {
    this.#sql(
      "CREATE TABLE IF NOT EXISTS clusters (id INTEGER PRIMARY KEY AUTOINCREMENT, anchor_url TEXT NOT NULL, tags TEXT NOT NULL, importance REAL NOT NULL, confidence REAL NOT NULL, publishers INTEGER NOT NULL, first_seen INTEGER NOT NULL, last_published INTEGER NOT NULL)",
    );
    this.#sql(
      "CREATE TABLE IF NOT EXISTS stories (url TEXT PRIMARY KEY, cluster_id INTEGER NOT NULL, title TEXT NOT NULL, title_key TEXT NOT NULL, description TEXT NOT NULL, source TEXT NOT NULL, outlet TEXT NOT NULL, kind TEXT NOT NULL, published_at INTEGER NOT NULL, image TEXT, image_tried INTEGER NOT NULL DEFAULT 0, topic TEXT NOT NULL, agg TEXT, agg_rank INTEGER NOT NULL DEFAULT 0, vector BLOB, first_seen INTEGER NOT NULL)",
    );
    this.#sql("CREATE INDEX IF NOT EXISTS stories_cluster ON stories (cluster_id)");
    this.#sql("CREATE INDEX IF NOT EXISTS stories_published ON stories (published_at)");
    this.#sql("CREATE INDEX IF NOT EXISTS stories_key ON stories (title_key)");
    this.#sql("CREATE INDEX IF NOT EXISTS clusters_last ON clusters (last_published)");
    this.#sql("CREATE TABLE IF NOT EXISTS tags (tag TEXT PRIMARY KEY, vector BLOB NOT NULL)");
    this.#sql("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  }

  #get(key: string): string | undefined {
    const row = this.#sql("SELECT value FROM meta WHERE key = ?", key).toArray()[0];
    return typeof row?.value === "string" ? row.value : undefined;
  }

  #put(key: string, value: string): void {
    this.#sql("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", key, value);
  }

  /** The day's counter under `key`: its value, reset when the UTC day has turned. */
  #daily(key: string, now: number): number {
    const day = new Date(now).toISOString().slice(0, 10);
    const held = this.#get(key)?.split("|");
    return held?.[0] === day ? Number(held[1] ?? 0) : 0;
  }

  #addDaily(key: string, now: number, by: number): void {
    this.#put(key, `${new Date(now).toISOString().slice(0, 10)}|${this.#daily(key, now) + by}`);
  }

  /** The pool's own embedding money for the day: a guard like the account's, over its own storage. */
  readonly guard: SpendGuard = {
    allows: () => this.#daily("embed_usd", this.#host.now()) < EMBED_USD_A_DAY,
    record: (usd) => {
      if (Number.isFinite(usd) && usd > 0) {
        this.#addDaily("embed_usd", this.#host.now(), usd);
      }
    },
  };

  /** Polls every source that is due, takes the stories in, and tidies. A second call while one is running does nothing. */
  async refresh(): Promise<PoolRun> {
    const started = this.#host.now();
    if (this.#state.running) {
      return {
        skipped: true,
        requests: 0,
        gnewsRequests: 0,
        stories: 0,
        newClusters: 0,
        errors: 0,
        feedsUnchanged: 0,
        pictures: 0,
        pictureTries: 0,
        pictureBlocked: 0,
        durationMs: 0,
      };
    }
    this.#state.running = true;
    const counts = { requests: 0, gnewsRequests: 0, stories: 0, newClusters: 0, errors: 0, feedsUnchanged: 0, pictures: 0, pictureTries: 0, pictureBlocked: 0 };
    try {
      const signal = AbortSignal.timeout(240_000);
      const found: PoolStory[] = [];
      const marks: [string, FeedMark][] = [];
      await Promise.all([this.#feeds(found, counts, marks, signal), this.#gnews(found, counts, signal)]);
      counts.stories = found.length;
      const failedBefore = counts.errors;
      counts.newClusters = await this.#ingest(found, counts);
      // A feed's marks (its ETag and date) are kept only when its stories were taken in: otherwise it is asked for them whole again next run.
      if (counts.errors === failedBefore) {
        for (const [id, mark] of marks) {
          this.#put(`feed:${id}`, JSON.stringify(mark));
        }
      }
      counts.pictures = await this.#pictures(signal, counts);
      this.#prune();
    } catch (error) {
      counts.errors += 1;
      this.#host.log("pool.refused", { reason: error instanceof Error ? error.name : "thrown" });
    } finally {
      this.#listed = undefined;
      this.#state.running = false;
    }
    const run: PoolRun = { skipped: false, ...counts, durationMs: this.#host.now() - started };
    this.#host.log("pool.fetch", {
      requests: run.requests,
      gnews_requests: run.gnewsRequests,
      stories: run.stories,
      new_clusters: run.newClusters,
      errors: run.errors,
      feeds_unchanged: run.feedsUnchanged,
      pictures: run.pictures,
      picture_tries: run.pictureTries,
      picture_blocked: run.pictureBlocked,
      ...this.#shown(),
      duration_ms: run.durationMs,
    });
    return run;
  }

  /** How many of the last day's clusters that a pick can use have a picture, in counts for the log (the share of a person's pick that can have one). */
  #shown(): { readonly recent_clusters: number; readonly recent_with_picture: number } {
    const row = this.#sql(
      `SELECT COUNT(*) AS n, SUM(EXISTS (SELECT 1 FROM stories o WHERE o.cluster_id = c.id AND o.image IS NOT NULL)) AS shown FROM clusters c
       WHERE c.last_published >= ? AND EXISTS (SELECT 1 FROM stories s WHERE s.cluster_id = c.id AND s.kind != 'google' AND s.description != '')`,
      this.#host.now() - 24 * 3_600_000,
    ).one();
    return { recent_clusters: number(row.n), recent_with_picture: number(row.shown) };
  }

  async #feeds(
    into: PoolStory[],
    counts: { requests: number; errors: number; feedsUnchanged: number },
    marks: [string, FeedMark][],
    signal: AbortSignal,
  ): Promise<void> {
    await mapLimit(FEEDS, FEED_CONCURRENCY, async (feed: Feed) => {
      const mark = this.#markOf(feed);
      counts.requests += 1;
      try {
        const answer = await pollFeed(feed, mark, this.#host.send, signal, this.#host.now);
        if (answer.unchanged) {
          counts.feedsUnchanged += 1;
          return;
        }
        marks.push([feed.id, answer.mark]);
        into.push(...answer.stories);
      } catch {
        counts.errors += 1;
      }
    });
  }

  #markOf(feed: Feed): FeedMark {
    try {
      const held: unknown = JSON.parse(this.#get(`feed:${feed.id}`) ?? "{}");
      const r = typeof held === "object" && held !== null ? (held as Record<string, unknown>) : {};
      return { etag: typeof r.etag === "string" ? r.etag : undefined, modified: typeof r.modified === "string" ? r.modified : undefined };
    } catch {
      return {};
    }
  }

  /** The GNews round, when its time has come and the key and the day's requests allow: the jobs from where the last round stopped, as many as the day can pay for. */
  async #gnews(into: PoolStory[], counts: { requests: number; gnewsRequests: number; errors: number }, signal: AbortSignal): Promise<void> {
    const key = this.#host.gnewsKey;
    const now = this.#host.now();
    const due = now - Number(this.#get("gnews_at") ?? 0) >= this.#host.gnewsEveryMs;
    // With no meaning to place them by (no embedder, or the pool's embedding money for the day spent) what GNews gave would be lost: it is not asked.
    if (
      key === undefined ||
      key === "" ||
      !due ||
      now < Number(this.#get("gnews_halt") ?? 0) ||
      now - Number(this.#get("embed_failed_at") ?? 0) < EMBED_BACKOFF_MS ||
      this.#embedder === undefined ||
      !this.guard.allows()
    ) {
      return;
    }
    const used = this.#daily("gnews_requests", now);
    const left = Math.max(0, this.#host.dailyRequests - used);
    const msLeft = new Date(now).setUTCHours(24, 0, 0, 0) - now;
    const roundsLeft = Math.max(1, Math.floor(msLeft / this.#host.gnewsEveryMs));
    const perRound = Math.min(GNEWS_JOBS.length, Math.ceil(left / roundsLeft));
    if (perRound <= 0) {
      return;
    }
    this.#put("gnews_at", String(now));
    const cursor = Number(this.#get("gnews_cursor") ?? 0) % GNEWS_JOBS.length;
    const jobs: GnewsJob[] = Array.from({ length: perRound }, (_, at) => GNEWS_JOBS[(cursor + at) % GNEWS_JOBS.length] as GnewsJob);
    this.#put("gnews_cursor", String((cursor + perRound) % GNEWS_JOBS.length));
    let refused: number | undefined;
    await mapLimit(jobs, GNEWS_CONCURRENCY, async (job) => {
      if (refused !== undefined) {
        return;
      }
      counts.requests += 1;
      counts.gnewsRequests += 1;
      // counted before it is sent: a restart that cuts the round off can only over-count the day's requests
      this.#addDaily("gnews_requests", now, 1);
      try {
        into.push(...(await runGnewsJob(job, key, this.#host.send, signal, this.#host.now)));
      } catch (error) {
        counts.errors += 1;
        if (error instanceof GnewsRefused && (error.status === 403 || error.status === 429)) {
          refused = error.status;
        }
      }
    });
    if (refused !== undefined) {
      // a 403 is the day's requests used up; a 429 is too fast: stop either way and say so, and try again later
      this.#put("gnews_halt", String(refused === 403 ? new Date(now).setUTCHours(24, 0, 0, 0) : now + RATE_HALT_MS));
      this.#host.log("pool.refused", { source: "gnews", status: refused });
    }
  }

  async #tags(): Promise<readonly { readonly tag: string; readonly vector: Float32Array }[]> {
    const held = this.#sql("SELECT tag, vector FROM tags").toArray();
    const have = held.flatMap((row) => {
      const vector = vectorOf(row.vector);
      return vector === undefined ? [] : [{ tag: text(row.tag), vector }];
    });
    if (have.length === tagNames().length && this.#get("tags_model") === this.#embedder?.model) {
      return have;
    }
    const embedder = this.#embedder;
    if (embedder === undefined) {
      return have;
    }
    try {
      const done = await embedder.embed(tagNames().map((tag) => TAG_TEXT[tag] as string));
      this.#host.transaction(() => {
        for (const [at, tag] of tagNames().entries()) {
          const vector = done.vectors[at];
          if (vector !== undefined) {
            this.#sql("INSERT INTO tags (tag, vector) VALUES (?, ?) ON CONFLICT (tag) DO UPDATE SET vector = excluded.vector", tag, blobOf(vector));
          }
        }
        this.#put("tags_model", embedder.model);
      });
      return tagNames().flatMap((tag, at) => {
        const vector = done.vectors[at];
        return vector === undefined ? [] : [{ tag, vector }];
      });
    } catch {
      return have;
    }
  }

  /** Folds stories into clusters; the number of clusters made. */
  async #ingest(incoming: readonly PoolStory[], counts: { errors: number }): Promise<number> {
    const now = this.#host.now();
    const fresh = this.#normalise(incoming, now);
    if (fresh.length === 0) {
      return 0;
    }
    const touched = new Set<number>();
    const needVector = this.#sift(fresh, touched, now);
    let made = 0;
    if (needVector.length > 0 && this.#embedder !== undefined) {
      made = await this.#embedAndPlace(this.#embedder, needVector, touched, counts, now);
    } else if (needVector.length > 0) {
      counts.errors += 1;
    }
    this.#host.transaction(() => {
      for (const cluster of touched) {
        this.#weigh(cluster, now);
      }
    });
    if (made > 0 || touched.size > 0) {
      this.#host.log("pool.cluster", { touched: touched.size, new_clusters: made });
    }
    return made;
  }

  /**
   * By address, then by headline: a story already held only gains the aggregator's mark; one with a held headline joins that cluster with no embedding.
   * What is left needs a meaning to be placed by.
   */
  #sift(fresh: readonly PoolStory[], touched: Set<number>, now: number): { story: PoolStory; key: string }[] {
    const needVector: { story: PoolStory; key: string }[] = [];
    for (const story of fresh) {
      const held = this.#sql("SELECT cluster_id, agg, agg_rank, description, image FROM stories WHERE url = ?", story.url).toArray()[0];
      if (held !== undefined) {
        this.#mark(story, held);
        touched.add(number(held.cluster_id));
        continue;
      }
      const key = titleKey(story.title);
      const same =
        key === ""
          ? undefined
          : this.#sql("SELECT cluster_id FROM stories WHERE title_key = ? AND published_at >= ? LIMIT 1", key, now - CLUSTER_WINDOW_MS).toArray()[0];
      if (same === undefined) {
        needVector.push({ story, key });
        continue;
      }
      this.#insert(story, number(same.cluster_id), key, undefined, now);
      touched.add(number(same.cluster_id));
    }
    return needVector;
  }

  /** Gives each story a meaning, in batches, and puts it in the cluster it is the same event as, or a new one; the number of new clusters. */
  async #embedAndPlace(
    embedder: Embedder,
    needVector: readonly { story: PoolStory; key: string }[],
    touched: Set<number>,
    counts: { errors: number },
    now: number,
  ): Promise<number> {
    const protos = await this.#tags();
    const anchors = this.#anchors(now);
    let made = 0;
    for (let at = 0; at < needVector.length; at += EMBED_BATCH) {
      const batch = needVector.slice(at, at + EMBED_BATCH);
      let vectors: readonly Float32Array[];
      try {
        vectors = (await embedder.embed(batch.map((each) => embedText(each.story.title, each.story.description)))).vectors;
      } catch {
        // these stories wait for the next run; they are not stored without a meaning to cluster them by
        counts.errors += 1;
        this.#put("embed_failed_at", String(this.#host.now()));
        if (!this.guard.allows()) {
          break;
        }
        continue;
      }
      this.#host.transaction(() => {
        for (const [index, each] of batch.entries()) {
          const vector = vectors[index];
          if (vector === undefined) {
            continue;
          }
          const near = nearest(vector, anchors);
          const cluster = near.score >= SAME_EVENT ? near.cluster : this.#newCluster(each.story, tagsFor(each.story, vector, protos), now);
          if (near.score < SAME_EVENT) {
            anchors.push({ cluster, vector });
            made += 1;
          }
          this.#insert(each.story, cluster, each.key, vector, now);
          touched.add(cluster);
        }
      });
    }
    return made;
  }

  /**
   * The stories worth keeping: an https address, a headline, no older than the pool keeps, one of each address (the one with the more to say), and none that is an ad, a deal or a trip or ticket package for sale (`isOffer`). Which of the
   * rest are worth a person's time is the model's call when it chooses (./feed.ts).
   */
  #normalise(incoming: readonly PoolStory[], now: number): PoolStory[] {
    const byUrl = new Map<string, PoolStory>();
    for (const story of incoming) {
      const url = storyUrl(story.url);
      const publishedAt = story.publishedAt > 0 ? Math.min(story.publishedAt, now) : now;
      if (
        !url.startsWith("https://") ||
        story.title === "" ||
        now - publishedAt > KEEP_MS ||
        isOffer({ title: story.title, url, description: story.description })
      ) {
        continue;
      }
      const next: PoolStory = { ...story, url, publishedAt };
      const had = byUrl.get(url);
      byUrl.set(url, had === undefined ? next : merged(had, next));
    }
    return [...byUrl.values()];
  }

  /** A story held already, seen again: an aggregator's place on it is kept (the better of the two), and what it lacked (a description, a picture) is filled from this copy. */
  #mark(story: PoolStory, held: Record<string, SqlStorageValue>): void {
    if (text(held.description) === "" && story.description !== "") {
      this.#sql("UPDATE stories SET description = ? WHERE url = ?", story.description, story.url);
    }
    if (typeof held.image !== "string" && story.image !== undefined) {
      this.#sql("UPDATE stories SET image = ? WHERE url = ?", story.image, story.url);
    }
    if (story.rank === undefined || (story.kind !== "techmeme" && story.kind !== "hn" && story.kind !== "google")) {
      return;
    }
    const was = number(held.agg_rank);
    const better = typeof held.agg !== "string" || was === 0 || story.rank < was;
    if (better) {
      this.#sql("UPDATE stories SET agg = ?, agg_rank = ? WHERE url = ?", story.kind, story.rank, story.url);
    }
  }

  #anchors(now: number): { cluster: number; vector: Float32Array }[] {
    const rows = this.#sql(
      "SELECT c.id AS id, s.vector AS vector FROM clusters c JOIN stories s ON s.url = c.anchor_url WHERE c.last_published >= ? AND s.vector IS NOT NULL",
      now - CLUSTER_WINDOW_MS,
    ).toArray();
    return rows.flatMap((row) => {
      const vector = vectorOf(row.vector);
      return vector === undefined ? [] : [{ cluster: number(row.id), vector }];
    });
  }

  #newCluster(story: PoolStory, tags: readonly string[], now: number): number {
    const row = this.#sql(
      "INSERT INTO clusters (anchor_url, tags, importance, confidence, publishers, first_seen, last_published) VALUES (?, ?, 1, 0.3, 1, ?, ?) RETURNING id",
      story.url,
      JSON.stringify(tags),
      now,
      story.publishedAt,
    ).one();
    return number(row.id);
  }

  #insert(story: PoolStory, cluster: number, key: string, vector: Float32Array | undefined, now: number): void {
    const aggregated = story.kind === "techmeme" || story.kind === "hn" || story.kind === "google";
    this.#sql(
      "INSERT INTO stories (url, cluster_id, title, title_key, description, source, outlet, kind, published_at, image, topic, agg, agg_rank, vector, first_seen) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      story.url,
      cluster,
      story.title,
      key,
      story.description,
      story.source.slice(0, 80),
      story.kind === "google" ? "" : outletOf(story.url),
      story.kind,
      story.publishedAt,
      story.image ?? null,
      story.topic,
      aggregated ? story.kind : null,
      aggregated ? (story.rank ?? 0) : 0,
      vector === undefined ? null : blobOf(vector),
      now,
    );
  }

  #rows(cluster: number): Row[] {
    return this.#sql("SELECT * FROM stories WHERE cluster_id = ?", cluster).toArray().map(rowOf);
  }

  /** The cluster's weights, from what it holds now. */
  #weigh(cluster: number, now: number): void {
    const rows = this.#rows(cluster);
    if (rows.length === 0) {
      return;
    }
    const weight = weighCluster(rows, now);
    const last = Math.max(...rows.map((row) => row.publishedAt));
    this.#sql(
      "UPDATE clusters SET importance = ?, confidence = ?, publishers = ?, last_published = ? WHERE id = ?",
      weight.importance,
      weight.confidence,
      weight.publishers,
      last,
      cluster,
    );
  }

  /**
   * Finds a picture for the clusters with none: the lead picture the article's own head names (Open Graph, Twitter card or link), read once per story for
   * everyone and never on a person's open. At most `IMAGES_PER_RUN` pages a run, only the head of each (`HEAD_BYTES_MAX`), `PAGE_MS` and `PAGE_REDIRECTS_MAX`
   * redirects at most, https only. An outlet whose pages refuse a read is left alone for hours, so its stories cost a run nothing.
   */
  async #pictures(signal: AbortSignal, counts: { pictureTries: number; pictureBlocked: number }): Promise<number> {
    const pages = this.#host.pages;
    if (pages === undefined) {
      return 0;
    }
    const todo = this.#waiting();
    // Publishers are read in parallel, one page after another within each, so a refusal or a failure stops the rest of that publisher's pages in this run too.
    const hosts = new Map<string, Waiting[]>();
    for (const each of todo) {
      hosts.set(each.hold, [...(hosts.get(each.hold) ?? []), each]);
    }
    let found = 0;
    await mapLimit([...hosts], PAGES_AT_ONCE, async ([hold, stories]) => {
      for (const each of stories) {
        if (this.#left(hold)) {
          return;
        }
        counts.pictureTries += 1;
        const read = await this.#read(pages, each, hold, signal, counts);
        found += read.found ? 1 : 0;
        if (read.stop) {
          return;
        }
      }
    });
    return found;
  }

  /** One story's page read and what it came to: whether a picture was kept, and whether to read no more of this publisher's pages in this run (it failed to answer). */
  async #read(
    pages: NonNullable<PoolHost["pages"]>,
    each: Waiting,
    hold: string,
    signal: AbortSignal,
    counts: { pictureBlocked: number },
  ): Promise<{ readonly found: boolean; readonly stop: boolean }> {
    const verdict = await this.#lead(pages, each.url, signal);
    if (verdict.kind === "retry") {
      this.#sql("UPDATE stories SET image_tried = ? WHERE url = ?", each.tried + 1, each.url);
      this.#put(`page_halt:${hold}`, String(this.#host.now() + PAGE_FAILED_MS));
      return { found: false, stop: true };
    }
    if (verdict.kind === "refused") {
      counts.pictureBlocked += 1;
      this.#put(`page_halt:${hold}`, String(this.#host.now() + PAGE_REFUSED_MS));
    }
    const image = verdict.kind === "found" ? this.#unlessDefault(verdict.image, each.outlet) : undefined;
    this.#sql("UPDATE stories SET image = ?, image_tried = ? WHERE url = ?", image ?? null, PAGE_TRIES_MAX, each.url);
    return { found: image !== undefined, stop: false };
  }

  /** Whether a publisher's pages are being left alone now (it refused a read or failed one, in an earlier run or earlier in this). */
  #left(hold: string): boolean {
    return this.#host.now() < Number(this.#get(`page_halt:${hold}`) ?? 0);
  }

  /**
   * The stories whose pages this run reads, at most `IMAGES_PER_RUN`: the best-ranked of each cluster still without a picture, one a cluster (the next of its
   * stories is tried in a later run if this one gives none), none from a publisher that is being left alone.
   * The ranking is read a batch at a time past publishers that are held back, so a long list of them cannot starve the rest of the pool.
   */
  #waiting(): Waiting[] {
    const since = this.#host.now() - 24 * 3_600_000;
    const clusters = new Set<number>();
    const todo: Waiting[] = [];
    for (let offset = 0; offset < CANDIDATES_SCANNED_MAX && todo.length < IMAGES_PER_RUN; offset += CANDIDATES_BATCH) {
      const batch = this.#sql(
        `SELECT s.url AS url, s.cluster_id AS cluster, s.outlet AS outlet, s.image_tried AS tried FROM stories s JOIN clusters c ON c.id = s.cluster_id
         WHERE c.last_published >= ? AND s.kind != 'google' AND s.image IS NULL AND s.image_tried < ? AND s.description != ''
           AND NOT EXISTS (SELECT 1 FROM stories o WHERE o.cluster_id = s.cluster_id AND o.image IS NOT NULL)
         ORDER BY c.importance DESC, c.last_published DESC, s.published_at DESC LIMIT ? OFFSET ?`,
        since,
        PAGE_TRIES_MAX,
        CANDIDATES_BATCH,
        offset,
      ).toArray();
      for (const each of batch) {
        const url = text(each.url);
        const hold = holdOf(url);
        const cluster = number(each.cluster);
        if (todo.length >= IMAGES_PER_RUN) {
          break;
        }
        if (clusters.has(cluster) || this.#left(hold)) {
          continue;
        }
        clusters.add(cluster);
        todo.push({ url, outlet: text(each.outlet), hold, tried: number(each.tried) });
      }
      if (batch.length < CANDIDATES_BATCH) {
        break;
      }
    }
    return todo;
  }

  /** One page's lead picture: found, none on a page that answered, refused (the outlet does not let it be read), or worth another try (it did not answer). */
  async #lead(
    pages: NonNullable<PoolHost["pages"]>,
    url: string,
    signal: AbortSignal,
  ): Promise<{ readonly kind: "found"; readonly image: string } | { readonly kind: "none" | "refused" | "retry" }> {
    try {
      const page = await pages(url, AbortSignal.any([signal, AbortSignal.timeout(PAGE_MS)]));
      if (page.status === 401 || page.status === 403 || page.status === 429) {
        return { kind: "refused" };
      }
      if (page.status >= 500) {
        return { kind: "retry" };
      }
      if (page.status < 200 || page.status > 299 || !/html/iu.test(page.contentType ?? "")) {
        return { kind: "none" };
      }
      const image = leadPicture(new TextDecoder().decode(page.body.subarray(0, HEAD_BYTES_MAX)), page.url);
      return image === undefined ? { kind: "none" } : { kind: "found", image };
    } catch (error) {
      // a refusal of the address is final; a timeout or a network failure may pass
      return error instanceof FetchError && error.code !== "timeout" && error.code !== "network" ? { kind: "none" } : { kind: "retry" };
    }
  }

  /**
   * A picture an outlet puts on a second story is its default (its logo or its share card), not either story's: it is kept by neither, and remembered so a
   * third page naming it gets none either.
   */
  #unlessDefault(image: string, outlet: string): string | undefined {
    if (this.#get(`default:${image}`) !== undefined) {
      return undefined;
    }
    const held = number(this.#sql("SELECT COUNT(*) AS n FROM stories WHERE image = ? AND outlet = ?", image, outlet).one().n);
    if (held === 0) {
      return image;
    }
    this.#put(`default:${image}`, String(this.#host.now()));
    this.#sql("UPDATE stories SET image = NULL WHERE image = ? AND outlet = ?", image, outlet);
    return undefined;
  }

  #prune(): void {
    const cut = this.#host.now() - KEEP_MS;
    this.#host.transaction(() => {
      this.#sql("DELETE FROM stories WHERE published_at < ?", cut);
      this.#sql("DELETE FROM clusters WHERE id NOT IN (SELECT DISTINCT cluster_id FROM stories)");
      // a cluster that outlived its anchor story (an event told for more than a week) is anchored by its newest story that has a meaning
      this.#sql(
        `UPDATE clusters SET anchor_url = (SELECT s.url FROM stories s WHERE s.cluster_id = clusters.id AND s.vector IS NOT NULL ORDER BY s.published_at DESC LIMIT 1)
         WHERE anchor_url NOT IN (SELECT url FROM stories) AND EXISTS (SELECT 1 FROM stories s WHERE s.cluster_id = clusters.id AND s.vector IS NOT NULL)`,
      );
      this.#sql("DELETE FROM clusters WHERE anchor_url NOT IN (SELECT url FROM stories)");
      // an outlet's hold is over when its time is, and a default picture is forgotten with the stories it was seen on
      this.#sql("DELETE FROM meta WHERE key LIKE 'page_halt:%' AND CAST(value AS INTEGER) < ?", this.#host.now());
      this.#sql("DELETE FROM meta WHERE key LIKE 'default:%' AND CAST(value AS INTEGER) < ?", cut);
    });
  }

  /** How many clusters ran since `sinceMs` and have a page to cite. */
  count(sinceMs: number): number {
    const row = this.#sql(
      "SELECT COUNT(*) AS n FROM clusters c WHERE c.last_published >= ? AND EXISTS (SELECT 1 FROM stories s WHERE s.cluster_id = c.id AND s.kind != 'google' AND s.description != '')",
      sinceMs,
    ).one();
    return number(row.n);
  }

  /**
   * The clusters that ran since `sinceMs`, at most `limit` (600 at most): the newest 40%, the most important and recent 20%, and for the rest the newest of
   * each field in turn (the first tag), so a quiet field is not crowded out by a loud one. Each comes with its best page, its picture, its pages to cite and its
   * weights. Public data, the same for everyone: the call says nothing of who asks and the pool is told nothing of what they follow.
   */
  candidates(sinceMs: number, limit: number): PoolCandidate[] {
    const room = Math.max(1, Math.min(Math.floor(limit), 600));
    const at = this.#host.now();
    const held = this.#listed;
    if (held !== undefined && held.limit === room && at - held.at < LIST_KEPT_MS && Math.abs(sinceMs - held.since) < LIST_KEPT_MS) {
      return held.list.slice();
    }
    const list = this.#list(sinceMs, room);
    this.#listed = { at, since: sinceMs, limit: room, list };
    return list.slice();
  }

  #list(sinceMs: number, room: number): PoolCandidate[] {
    const ids = new Set<number>();
    const add = (rows: readonly Record<string, SqlStorageValue>[]): void => {
      for (const row of rows) {
        ids.add(number(row.id));
      }
    };
    add(this.#sql("SELECT id FROM clusters WHERE last_published >= ? ORDER BY last_published DESC LIMIT ?", sinceMs, Math.ceil(room * 0.4)).toArray());
    add(
      this.#sql(
        "SELECT id FROM clusters WHERE last_published >= ? ORDER BY importance / (1.0 + (? - last_published) / 43200000.0) DESC LIMIT ?",
        sinceMs,
        this.#host.now(),
        Math.ceil(room * 0.2),
      ).toArray(),
    );
    const fields = number(
      this.#sql("SELECT COUNT(DISTINCT COALESCE(json_extract(tags, '$[0]'), '')) AS n FROM clusters WHERE last_published >= ?", sinceMs).one().n,
    );
    if (fields > 0) {
      add(
        this.#sql(
          `SELECT id FROM (SELECT id, ROW_NUMBER() OVER (PARTITION BY COALESCE(json_extract(tags, '$[0]'), '') ORDER BY last_published DESC) AS place FROM clusters WHERE last_published >= ?)
           WHERE place <= ? ORDER BY place`,
          sinceMs,
          Math.ceil((room * 0.6) / fields) + Math.ceil(room * 0.1),
        ).toArray(),
      );
    }
    if (ids.size < room) {
      // the strata overlap on a small pool: top the list up with the next newest
      add(this.#sql("SELECT id FROM clusters WHERE last_published >= ? ORDER BY last_published DESC LIMIT ?", sinceMs, room).toArray());
    }
    const out: PoolCandidate[] = [];
    for (const id of ids) {
      if (out.length >= room) {
        break;
      }
      const made = this.#candidate(id);
      if (made !== undefined) {
        out.push(made);
      }
    }
    return out;
  }

  #candidate(id: number): PoolCandidate | undefined {
    const cluster = this.#sql("SELECT * FROM clusters WHERE id = ?", id).toArray()[0];
    if (cluster === undefined) {
      return undefined;
    }
    const all = this.#sql(
      "SELECT url, cluster_id, title, description, source, outlet, kind, published_at, image, agg, agg_rank, topic FROM stories WHERE cluster_id = ?",
      id,
    ).toArray();
    const rows = all.map(rowOf).filter((row) => row.kind !== "google");
    const usable = rows.filter((row) => row.description.length > 0);
    // the page that says the most leads; a tie goes to the one with a picture, then the newest
    const lead = [...(usable.length > 0 ? usable : rows)].sort(
      (a, b) => b.description.length - a.description.length || Number(b.image !== undefined) - Number(a.image !== undefined) || b.publishedAt - a.publishedAt,
    )[0];
    if (lead === undefined) {
      return undefined;
    }
    const cited = [lead, ...rows.filter((row) => row !== lead && row.outlet !== lead.outlet)];
    const links: { url: string; title: string; source: string }[] = [];
    const sites = new Set<string>();
    for (const row of cited) {
      if (!sites.has(row.outlet) && links.length < 3) {
        sites.add(row.outlet);
        links.push({ url: row.url, title: row.title, source: row.source });
      }
    }
    let tags: string[] = [];
    try {
      const parsed: unknown = JSON.parse(text(cluster.tags));
      tags = Array.isArray(parsed) ? parsed.filter((tag): tag is string => typeof tag === "string") : [];
    } catch {
      tags = [];
    }
    const picture = lead.image ?? rows.find((row) => row.image !== undefined)?.image;
    return {
      cluster: String(id),
      title: lead.title,
      description: lead.description,
      source: lead.source,
      url: lead.url,
      ...(picture === undefined ? {} : { image: picture }),
      publishedAt: number(cluster.last_published),
      topic: lead.topic,
      tags,
      publishers: number(cluster.publishers),
      importance: number(cluster.importance),
      confidence: number(cluster.confidence),
      links,
    };
  }
}

/** A page is read over https at every hop, redirects included. */
const onlyHttps = (address: string): boolean => address.startsWith("https://");

/** What the pool asks of a page: only its HTML, and only the part of it that holds the head. */
export const PAGE_ACCEPT = "text/html,application/xhtml+xml;q=0.9";

/**
 * The pool's page read, as the Durable Object builds it: the guarded fetch with the page limits (head only: `HEAD_BYTES_MAX`, `PAGE_MS`, `PAGE_REDIRECTS_MAX`),
 * https at every hop, a stop at the end of the head, and the one fixed `accept`. A function of its platform parts so a test can hold the wiring to what the
 * security notes say it is.
 */
export function poolPageFetch(parts: Pick<GuardedFetchParts, "fetch" | "timeout">): NonNullable<PoolHost["pages"]> {
  const fetchPage = guardedFetch({ ...parts, limits: { maxBytes: HEAD_BYTES_MAX, timeoutMs: PAGE_MS, maxRedirects: PAGE_REDIRECTS_MAX } });
  return (url, signal) => fetchPage(url, { signal, maxBytes: HEAD_BYTES_MAX, stopAfter: HEAD_END, accept: PAGE_ACCEPT, vet: onlyHttps });
}

export interface NewsPoolEnv extends PoolEnv {
  readonly GNEWS_API_KEY?: string;
}

function numberVar(value: string | undefined, fallback: number, min: number): number {
  const parsed = value === undefined ? Number.NaN : Number(value);
  return Number.isFinite(parsed) && parsed >= min ? parsed : fallback;
}

/** The Durable Object: one, named `"global"`. Its calls are the cron's `refresh` and a Sylo's `candidates` and `count`. */
export class NewsPool extends DurableObject<NewsPoolEnv> {
  readonly #pool: Pool;

  constructor(ctx: DurableObjectState, env: NewsPoolEnv) {
    super(ctx, env);
    const send: Send = (url, init) => fetch(url, init);
    this.#pool = new Pool({
      sql: ctx.storage.sql,
      transaction: (work) => ctx.storage.transactionSync(work),
      now: () => Date.now(),
      send,
      pages: poolPageFetch({ fetch: (address, init) => fetch(address, init), timeout: (ms) => AbortSignal.timeout(ms) }),
      gnewsKey: env.GNEWS_API_KEY,
      embedder: (guard) => embedderFromEnv(env, undefined, undefined, guard),
      log: logEvent,
      dailyRequests: numberVar(env.POOL_REQUESTS_A_DAY, POOL_REQUESTS_A_DAY, 0),
      gnewsEveryMs: numberVar(env.POOL_GNEWS_EVERY_MINUTES, GNEWS_EVERY_MS / 60_000, 1) * 60_000,
    });
  }

  refresh(): Promise<PoolRun> {
    return this.#pool.refresh();
  }

  candidates(sinceMs: number, limit: number): PoolCandidate[] {
    return this.#pool.candidates(sinceMs, limit);
  }

  count(sinceMs: number): number {
    return this.#pool.count(sinceMs);
  }
}

/** The pool's one object, named `"global"`. */

export const POOL_NAME = "global";

/** The pool as a Sylo reads it (the feed's `PoolReader`): undefined where the deployment has no pool. A call carries a time and a number. */
export function poolReader(
  namespace: DurableObjectNamespace<NewsPool> | undefined,
): { count(sinceMs: number): Promise<number>; candidates(sinceMs: number, limit: number): Promise<PoolCandidate[]> } | undefined {
  if (namespace === undefined) {
    return undefined;
  }
  const stub = (): DurableObjectStub<NewsPool> => namespace.get(namespace.idFromName(POOL_NAME));
  return { count: (sinceMs) => stub().count(sinceMs), candidates: (sinceMs, limit) => stub().candidates(sinceMs, limit) };
}

/** The cron: one refresh of the pool, which the scheduled handler keeps the invocation alive for. */
export async function refreshPool(namespace: DurableObjectNamespace<NewsPool> | undefined): Promise<PoolRun | undefined> {
  return namespace === undefined ? undefined : await namespace.get(namespace.idFromName(POOL_NAME)).refresh();
}
