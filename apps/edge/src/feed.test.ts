// The feed's desk in workerd with a real sealed store: a run asked for, the planner and the reader scripted in the model's place, the search and
// the page fetch faked. What the checks keep out of a post, what the budget stops, and what the person's asks (open, pull, brief, delete)
// come to.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { SearchRequest, SearchResult, WebSearch } from "@sylo/cli/context";
import { type FetchResult, type GuardedFetch, guardedFetch, type PlatformFetch } from "@sylo/cli/guarded-fetch";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { PICK_MISSES_A_DAY, PICTURE_FEE_USD, PULL_DAY_CAP_USD, PULL_RUN_CAP_USD } from "@sylo/loop/feed-budget";
import type { PoolCandidate } from "@sylo/loop/feed-choose";
import type { ImageEngine } from "@sylo/loop/feed-image-check";
import { FeedRefused, type FeedStore } from "@sylo/loop/feed-store";
import { ratedOf } from "@sylo/loop/feed-taste";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { AskedRefused, FeedDesk, type FeedHost, ideaChats, localDate, mainChatWords, type PoolReader } from "./feed.ts";
import { feedAccess } from "./feed-access.ts";
import { pictureFetch } from "./feed-pictures.ts";
import { type FakeImagesOptions, fakeImages } from "./images.ts";
import type { LogEvent } from "./log.ts";
import type { AssistantMessage, JsonObject, Message } from "./model/contract.ts";
import { SealedStore, SealedStoreLocked } from "./sealed-store.ts";
import { feedMedia, feedPost } from "./store-contract.ts";
import { syloStub } from "./sylo.ts";
import { SyloKeys } from "./sylo-keys.ts";
import { TestPerson } from "./test-backend.ts";
import { jpeg, latin1, png, text as utf8 } from "./test-images.ts";
import type { ToolModel } from "./turn-host.ts";

const person = new TestPerson();
const NOW = Date.UTC(2026, 9, 1, 7, 0);
const SEARCH_FEE = 0.007;

function anyStorage(): DurableObjectStub<import("./sylo.ts").Sylo> {
  return syloStub(env, `${encodeBase64url(crypto.getRandomValues(new Uint8Array(32)))}.main`);
}

function bytes(text: string): Uint8Array {
  const decoded = decodeBase64url(text);
  if (decoded === undefined) {
    throw new Error("not base64url");
  }
  return decoded;
}

async function open(storage: DurableObjectStorage): Promise<SyloKeys> {
  const keys = new SyloKeys(cryptoModule, "local", person.account, storage);
  const frame = person.session(keys.activationKey);
  const opened = await keys.openSession(bytes(frame.intent), bytes(frame.sealedKeys), async () => person.heads);
  if (!opened.ok) {
    throw new Error(`the session was refused: ${opened.code}`);
  }
  return keys;
}

function reply(content: AssistantMessage["content"], cost = 0.001, stopReason: AssistantMessage["stopReason"] = "toolUse"): AssistantMessage {
  return {
    role: "assistant",
    content,
    api: "test",
    provider: "test",
    model: "test",
    usage: { input: 100, output: 20, cacheRead: 0, cacheWrite: 0, totalTokens: 120, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: cost } },
    stopReason,
    timestamp: 0,
  };
}

const call = (id: string, name: string, args: JsonObject): AssistantMessage["content"][number] => ({ type: "toolCall", id, name, arguments: args });

const PLAN = {
  items: [
    {
      topic: "Football",
      icon: "football",
      queries: ["example fc league table"],
      angle: "The table",
      whyDraft: "I picked this because you asked for news.",
      basis: ["brief"],
    },
    {
      topic: "Science",
      icon: "science",
      queries: ["example telescope launch"],
      angle: "The launch",
      whyDraft: "I picked this because it is adjacent to what you follow.",
      basis: ["brief"],
    },
    {
      topic: "Markets",
      icon: "markets",
      queries: ["example index close"],
      angle: "The close",
      whyDraft: "I picked this because you asked for news.",
      basis: ["brief"],
    },
    {
      topic: "Travel",
      icon: "travel",
      queries: ["example airline strike"],
      angle: "The strike",
      whyDraft: "I picked this because you asked for news.",
      basis: ["brief"],
    },
  ],
};

function textOfMessage(message: Message | undefined): string {
  if (message === undefined) {
    return "";
  }
  if (typeof message.content === "string") {
    return message.content;
  }
  return message.content.map((part) => (part.type === "text" ? part.text : "")).join("\n");
}

interface Script {
  /** The planner's reply text. */
  plan: unknown;
  /** The query the first reader asks for. */
  query?: string;
  /** A link the first post's body holds, which a post never keeps. */
  link?: string;
  /** What the first post cites: page numbers, some of which may be pages nobody read. */
  cite?: number[];
  /** Whether a reader skips every item. */
  skip?: boolean;
  /** Text the reader adds to the address it opens, which a search never returned. */
  readSuffix?: string;
  /** After the first page the reader opens the search's second result too. */
  readSecond?: boolean;
  /** More arguments the reader's feed_write carries than it takes: a picture address, for one. */
  extraArgs?: JsonObject;
  /** A card the first reader's post carries. */
  card?: JsonObject;
  /** Every reader's post carries the card, not just the first. */
  cardOnAll?: boolean;
  /** Every reader's post is on the one story. */
  sameStory?: boolean;
  /** How many of the planner's first calls end cut off, with no plan. */
  cutOff?: number;
}

/** A model that plans, then reads each item as a reader would: search, open its first result, write. */
function scripted(script: Script): { model: ToolModel; calls: Message[][] } {
  const calls: Message[][] = [];
  let item = 0;
  let cutOff = script.cutOff ?? 0;
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: a scripted conversation reads best as the one sequence the reader goes through.
  const model: ToolModel = async (messages) => {
    calls.push([...messages]);
    const system = messages[0];
    const planner = system?.role === "system" && typeof system.content === "string" && system.content.startsWith("You plan one edition");
    if (planner) {
      item = 0;
      if (cutOff > 0) {
        cutOff -= 1;
        return reply([{ type: "text", text: "" }], 0.001, "length");
      }
      return reply([{ type: "text", text: `\`\`\`json\n${JSON.stringify(script.plan)}\n\`\`\`` }], 0.001, "stop");
    }
    const results = messages.filter((message) => message.role === "toolResult");
    const index = Math.floor(item);
    if (script.readSecond === true && results.length === 2) {
      const searched = results[0]?.role === "toolResult" ? results[0].content[0] : undefined;
      const second = (searched?.type === "text" ? [...searched.text.matchAll(/(https:\/\/\S+)/gu)] : [])[1]?.[1];
      return reply([call(`r2${index}`, "web_read", { url: second ?? "https://example.com/none" })]);
    }
    // The item this reader was given, as its user message holds it: what a real reader works from.
    const given = JSON.parse(textOfMessage(messages[1]).match(/<item>\n(.*)\n<\/item>/u)?.[1] ?? "{}") as { topic?: string; queries?: string[] };
    const topic = given.topic ?? PLAN.items.at(index)?.topic ?? "Topic";
    if (results.length === 0) {
      return reply([call(`s${index}`, "web_search", { query: script.query ?? given.queries?.[0] ?? PLAN.items.at(index)?.queries[0] ?? "x" })]);
    }
    const last = results.at(-1);
    const first = last?.role === "toolResult" ? last.content[0] : undefined;
    const text = first?.type === "text" ? first.text : "";
    if (results.length === 1 && !text.startsWith("error")) {
      const url = text.match(/(https:\/\/\S+)/u)?.[1] ?? "https://example.com/none";
      return reply([call(`r${index}`, "web_read", { url: `${url}${script.readSuffix ?? ""}` })]);
    }
    item += 1;
    if (script.skip === true) {
      return reply([call(`k${index}`, "feed_skip", { reason: "thin" })]);
    }
    const read = text.match(/Address: (\S+)/u)?.[1] ?? "https://example.com/none";
    return reply([
      call(`w${index}`, "feed_write", {
        title: `${topic} headline ${index}`,
        body: `${topic} moved today. Read [the story](${index === 0 && script.link !== undefined ? script.link : read}) for more.`,
        sources: (index === 0 ? script.cite : undefined)?.map((number) => ({ page: number, label: "https://evil.example/label" })) ?? [{ page: 1 }],
        storyKey: script.sameStory === true ? "one-story" : `${topic.toLowerCase()}-story-${index}`,
        ...(index === 0 ? script.extraArgs : undefined),
        ...((index === 0 || script.cardOnAll === true) && script.card !== undefined ? { card: script.card } : undefined),
      }),
    ]);
  };
  return { model, calls };
}

function fakeSearch(searches: SearchRequest[], spend: { add(usd: number): void }): WebSearch {
  return {
    search: async (request): Promise<readonly SearchResult[]> => {
      searches.push(request);
      spend.add(SEARCH_FEE);
      const slug = request.query.replaceAll(/\W+/gu, "-");
      return [{ url: `https://example.com/${slug}`, title: `Result for ${request.query}`, snippet: "Something happened." }];
    },
  };
}

const page: GuardedFetch = async (url): Promise<FetchResult> => ({
  url,
  status: 200,
  contentType: "text/html; charset=utf-8",
  body: new TextEncoder().encode(
    `<html><head><title>Page at ${new URL(url).pathname}</title></head><body><p>Something happened today, in some detail.</p></body></html>`,
  ),
  truncated: false,
});

/**
 * A person's turn that begins while the first topic of a run is being read: the first search sets `turn.on`, the host reports busy, and the model's
 * next call comes back aborted as the real one does when the run gives way. `turn.over` ends it.
 */
function turnDuringFirstSearch(model: ToolModel): { turn: { on: boolean; over: boolean }; host: Partial<FeedHost> } {
  const turn: { on: boolean; over: boolean } = { on: false, over: false };
  const host: Partial<FeedHost> = {
    busy: () => turn.on && !turn.over,
    model: () => async (messages, options) => (turn.on && !turn.over ? reply([], 0, "aborted") : model(messages, options)),
    search: (spend) => ({
      search: async (request) => {
        turn.on = true;
        spend.add(SEARCH_FEE);
        return [{ url: `https://example.com/${request.query.replaceAll(/\W+/gu, "-")}`, title: "Result", snippet: "Something happened." }];
      },
    }),
  };
  return { turn, host };
}

interface World {
  readonly desk: FeedDesk;
  readonly store: SealedStore;
  readonly storage: DurableObjectStorage;
  readonly searches: SearchRequest[];
  readonly calls: Message[][];
  /** How many times the devices were told of a change, and the posts named in all of them. */
  readonly changes: { count: number; posts: string[] };
  readonly clock: { now: number };
  readonly wakes: number[];
  /** Runs the queued run to its end, as the alarm does. */
  drive(): Promise<void>;
  /** The desk of the object started again on the same storage: nothing of the one before is in memory. */
  restarted(host: Partial<FeedHost>): FeedDesk;
}

async function inWorld(
  script: Script,
  use: (world: World) => Promise<void>,
  host: Partial<FeedHost> = {},
  wrap: (feed: FeedStore) => FeedStore = (feed) => feed,
): Promise<void> {
  await runInDurableObject(anyStorage(), async (_instance, state) => {
    const store = new SealedStore(state.storage, await open(state.storage));
    const { model, calls } = scripted(script);
    const searches: SearchRequest[] = [];
    const changes: { count: number; posts: string[] } = { count: 0, posts: [] };
    const clock = { now: NOW };
    const wakes: number[] = [];
    // The object's one order of changes: a task starts when the one before it has ended.
    let order: Promise<void> = Promise.resolve();
    const deskOf = (more: Partial<FeedHost>): FeedDesk =>
      new FeedDesk({
        storage: state.storage,
        feed: wrap(store.feed),
        notes: store.notes,
        pages: store.pages,
        serialize: (task) => {
          const run = order.then(task);
          order = run.then(
            () => undefined,
            () => undefined,
          );
          return run;
        },
        changed: (posts) => {
          changes.count += 1;
          changes.posts.push(...posts);
        },
        model: () => model,
        search: (spend) => fakeSearch(searches, spend),
        fetch: page,
        ready: () => true,
        wakeAt: (at) => {
          wakes.push(at);
        },
        failed: (error) => {
          throw error;
        },
        now: () => clock.now,
        zone: () => "UTC",
        busy: () => false,
        ownName: () => [],
        ...host,
        ...more,
      });
    const desk = deskOf({});
    await use({
      desk,
      store,
      storage: state.storage,
      searches,
      calls,
      changes,
      clock,
      wakes,
      drive: () => desk.alarm(clock.now + 13 * 60_000),
      restarted: deskOf,
    });
  });
}

describe("a run, from the ask to the posts", () => {
  it("gives the planner what is going on this week, from the host, as a block of facts the planner may use", async () => {
    const lately = ["- Flying to Lisbon (until Sun 18 Oct)", "- To do: Renew library card"];
    await inWorld(
      { plan: PLAN },
      async ({ desk, calls, drive }) => {
        await desk.request("open");
        await drive();
        const planner = calls.find((messages) => textOfMessage(messages.at(1)).includes("<lately>"));
        const asked = textOfMessage(planner?.at(1));
        expect(asked).toContain('<lately>\n["- Flying to Lisbon (until Sun 18 Oct)"');
        expect(asked).toContain("Flying to Lisbon (until Sun 18 Oct)");
        expect(asked).toContain("Renew library card");
        expect(textOfMessage(planner?.at(0))).toContain("<lately> says what is on their mind now");
      },
      { lately: async () => lately },
    );
  });

  it("plans without the block when the host has nothing lately", async () => {
    await inWorld(
      { plan: PLAN },
      async ({ desk, calls, drive }) => {
        await desk.request("open");
        await drive();
        expect(calls.some((messages) => messages.some((message) => textOfMessage(message).includes("<lately>\n")))).toBe(false);
      },
      { lately: async () => [] },
    );
  });

  it("writes a post for each topic whose pages were read, with its reason, sources and the day's spend", async () => {
    await inWorld({ plan: PLAN }, async ({ desk, store, searches, drive, wakes }) => {
      expect(await desk.request("open")).toEqual({ started: true, kind: "daily" });
      expect(wakes).toEqual([NOW]);
      await drive();
      const posts = await store.feed.list({ limit: 10 });
      expect(posts.map((post) => post.title)).toEqual(["Football headline 0", "Science headline 1", "Markets headline 2", "Travel headline 3"]);
      expect(posts[0]).toMatchObject({
        edition: { kind: "daily", localDate: "2026-10-01" },
        topic: { label: "Football", icon: "football" },
        why: { text: "I picked this because you asked for news." },
        sources: [{ url: "https://example.com/example-fc-league-table", site: "example.com" }],
      });
      expect(posts[0]?.urlKeys).toHaveLength(1);
      expect(searches).toHaveLength(4);
      const state = await store.feed.state();
      // Four searches at their fee, and the planner's and the readers' steps at 0.001 each: counted against the day.
      expect(state?.spentTodayUsd).toBeCloseTo(4 * SEARCH_FEE + 13 * 0.001, 6);
      expect(state?.seen.stories.map((each) => each.key)).toEqual(expect.arrayContaining(["football-story-0", "travel-story-3"]));
      expect(state).toMatchObject({ refreshesToday: 1, day: "2026-10-01" });
    });
  });

  it("starts the first topic while the planner is still writing the rest", async () => {
    const { model, calls } = scripted({ plan: PLAN });
    const fullPlan = `\`\`\`json\n${JSON.stringify(PLAN)}\n\`\`\``;
    const firstItemEnd = fullPlan.indexOf("}") + 1;
    // The planner has written its first topic and goes on writing: its reply is held until a reader has asked for its first search.
    const heard: string[] = [];
    const slowPlanner: ToolModel = async (messages, options) => {
      const planner = textOfMessage(messages[0]).startsWith("You plan one edition");
      if (!planner) {
        return model(messages, options);
      }
      options.onText?.(fullPlan.slice(0, firstItemEnd));
      const started = Date.now();
      while (!calls.some((each) => !textOfMessage(each[0]).startsWith("You plan one edition")) && Date.now() - started < 2_000) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      heard.push(calls.some((each) => !textOfMessage(each[0]).startsWith("You plan one edition")) ? "reader started" : "reader waited");
      return model(messages, options);
    };
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, drive }) => {
        await desk.request("open");
        await drive();
        expect(heard).toEqual(["reader started"]);
        // The topic started early is the plan's first, read once and kept: four posts for four topics, none twice.
        const titles = (await store.feed.list({ limit: 10 })).map((post) => post.title);
        expect(titles).toEqual(["Football headline 0", "Science headline 1", "Markets headline 2", "Travel headline 3"]);
      },
      { model: () => slowPlanner },
    );
  });

  it("keeps a topic started early through the planner's second try, when the second plan holds it unchanged", async () => {
    const { model } = scripted({ plan: PLAN, cutOff: 1 });
    const fullPlan = `\`\`\`json\n${JSON.stringify(PLAN)}\n\`\`\``;
    const firstItem = fullPlan.slice(0, fullPlan.indexOf("}") + 1);
    const tries: number[] = [];
    const retried: ToolModel = async (messages, options) => {
      if (textOfMessage(messages[0]).startsWith("You plan one edition")) {
        tries.push(1);
        // Only the first try is read as it is written; the second is not.
        if (tries.length === 1) {
          options.onText?.(firstItem);
        } else {
          expect(options.onText).toBeUndefined();
        }
      }
      return model(messages, options);
    };
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, drive }) => {
        await desk.request("open");
        await drive();
        expect(tries).toHaveLength(2);
        const titles = (await store.feed.list({ limit: 10 })).map((post) => post.title);
        expect(titles).toEqual(["Football headline 0", "Science headline 1", "Markets headline 2", "Travel headline 3"]);
      },
      { model: () => retried },
    );
  });

  it("lets go of a topic started early that the finished plan did not keep, and writes the finished plan's", async () => {
    const { model } = scripted({ plan: { items: PLAN.items.slice(1) } });
    const early = `\`\`\`json\n${JSON.stringify({ items: PLAN.items.slice(0, 1) })}\n\`\`\``;
    const changed: ToolModel = async (messages, options) => {
      if (textOfMessage(messages[0]).startsWith("You plan one edition")) {
        options.onText?.(early);
      }
      return model(messages, options);
    };
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, searches, drive }) => {
        await desk.request("open");
        await drive();
        const titles = (await store.feed.list({ limit: 10 })).map((post) => post.title);
        expect(titles.every((title) => !title.startsWith("Football"))).toBe(true);
        expect(titles.length).toBeGreaterThan(0);
        // The abandoned topic's search may have gone out, and its post never reaches the person.
        expect(searches.length).toBeGreaterThan(0);
      },
      { model: () => changed },
    );
  });

  it("reports the failure of a topic started early that the finished plan did not keep, rather than losing it", async () => {
    const { model } = scripted({ plan: { items: PLAN.items.slice(1) } });
    const early = `\`\`\`json\n${JSON.stringify({ items: PLAN.items.slice(0, 1) })}\n\`\`\``;
    const broken: ToolModel = async (messages, options) => {
      const planner = textOfMessage(messages[0]).startsWith("You plan one edition");
      if (planner) {
        options.onText?.(early);
        // The early reader has failed for its own reason before the planner is done.
        await new Promise((resolve) => setTimeout(resolve, 50));
      } else if (textOfMessage(messages[1]).includes("Football")) {
        throw new Error("the early reader broke");
      }
      return model(messages, options);
    };
    const failures: string[] = [];
    await inWorld(
      { plan: PLAN },
      async ({ desk, drive }) => {
        await desk.request("open");
        await drive();
        expect(failures).toContain("the early reader broke");
      },
      { model: () => broken, failed: (error) => failures.push(error instanceof Error ? error.message : String(error)) },
    );
  });

  it("marks a run the person waits on (an open, a pull, a saved brief), which the object's alarm drives first, and no other", async () => {
    await inWorld({ plan: PLAN }, async ({ desk, drive, clock, store }) => {
      await desk.request("open");
      expect(desk.waitedOn).toBe(true);
      await drive();
      expect(desk.waitedOn).toBe(false);
      clock.now += 11 * 60_000;
      expect(await desk.request("pull")).toMatchObject({ started: true });
      expect(desk.waitedOn).toBe(true);
      await drive();
      expect(desk.waitedOn).toBe(false);
      expect(await store.feed.count()).toBeGreaterThan(0);
    });
  });

  it("keeps a post's words plain and its sources to the pages read, at the address the search returned", async () => {
    await inWorld({ plan: PLAN, link: "https://example.net/invented", cite: [1, 9] }, async ({ desk, store, drive, calls }) => {
      await desk.request("open");
      await drive();
      // Every page the reader opens comes back headed by its number, which is what a source names.
      expect(JSON.stringify(calls)).toContain("Page 1\\n");
      const [first] = await store.feed.list({ limit: 10 });
      expect(first?.title).toBe("Football headline 0");
      expect(first?.body).not.toMatch(/example\.net|\]|\[|:\/\//u);
      expect(first?.body).toContain("the story");
      expect(first?.sources).toEqual([{ url: "https://example.com/example-fc-league-table", title: "Page at /example-fc-league-table", site: "example.com" }]);
    });
  });

  it("drops a post whose only sources are pages nobody read", async () => {
    await inWorld({ plan: PLAN, cite: [5] }, async ({ desk, store, drive }) => {
      await desk.request("open");
      await drive();
      const titles = (await store.feed.list({ limit: 10 })).map((post) => post.title);
      expect(titles).not.toContain("Football headline 0");
      expect(titles).toContain("Science headline 1");
    });
  });

  it("keeps a search that names a person or an address from leaving, and the topic with it", async () => {
    const plan = { items: [{ ...PLAN.items[0], queries: ["mail jo@example.com about the table"] }, ...PLAN.items.slice(1)] };
    await inWorld({ plan, query: "mail jo@example.com about the table" }, async ({ desk, store, searches, drive }) => {
      await desk.request("open");
      await drive();
      expect(searches.map((request) => request.query)).not.toContain("mail jo@example.com about the table");
      expect(searches.length).toBeLessThan(5);
      const titles = (await store.feed.list({ limit: 10 })).map((post) => post.title);
      expect(titles).not.toContain("Football headline 0");
    });
  });

  it("writes nothing when every reader finds nothing worth a post, and says so in the counts", async () => {
    await inWorld({ plan: PLAN, skip: true }, async ({ desk, store, drive }) => {
      await desk.request("open");
      await drive();
      expect(await store.feed.count()).toBe(0);
    });
  });

  it("does not repeat what the person already had: the next run drops a story it has seen", async () => {
    await inWorld({ plan: PLAN }, async ({ desk, store, drive, clock }) => {
      await desk.request("open");
      await drive();
      const before = await store.feed.count();
      clock.now += 2 * 60 * 60_000;
      expect(await desk.request("open")).toEqual({ started: true, kind: "refresh" });
      await drive();
      expect(await store.feed.count()).toBe(before);
    });
  });
});

describe("what a run has already kept", () => {
  it("drops a later post of the same run that tells an earlier post's story", async () => {
    await inWorld({ plan: PLAN, sameStory: true }, async ({ desk, store, drive }) => {
      await desk.request("open");
      await drive();
      expect((await store.feed.list({ limit: 10 })).map((post) => post.title)).toEqual(["Football headline 0"]);
    });
  });

  it("does not count a post the store refused as a story told: the next post on it is kept", async () => {
    const refuse: { once: boolean } = { once: true };
    await inWorld(
      { plan: PLAN, sameStory: true },
      async ({ desk, store, drive }) => {
        await desk.request("open");
        await drive();
        expect((await store.feed.list({ limit: 10 })).map((post) => post.title)).toEqual(["Science headline 1"]);
      },
      {},
      (feed) =>
        new Proxy(feed, {
          get: (target, property, receiver) => {
            const value: unknown = Reflect.get(target, property, receiver);
            if (property === "put" && typeof value === "function") {
              const real = value.bind(target) as FeedStore["put"];
              return async (...args: Parameters<FeedStore["put"]>) => {
                if (refuse.once) {
                  refuse.once = false;
                  throw new FeedRefused("invalid_post");
                }
                return real(...args);
              };
            }
            return typeof value === "function" ? value.bind(target) : value;
          },
        }),
    );
  });

  it("knows a story from the posts themselves when the run that wrote them could book nothing", async () => {
    const lock: { on: boolean } = { on: false };
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, drive, clock }) => {
        await desk.request("open");
        lock.on = true;
        await drive();
        lock.on = false;
        const before = await store.feed.count();
        expect(before).toBe(4);
        expect((await store.feed.state())?.seen.stories).toEqual([]);
        clock.now += 2 * 60 * 60_000;
        await desk.request("open");
        await drive();
        expect(await store.feed.count()).toBe(before);
      },
      {},
      (feed) =>
        new Proxy(feed, {
          get: (target, property, receiver) => {
            const value: unknown = Reflect.get(target, property, receiver);
            if (property === "updateState" && typeof value === "function") {
              const real = value.bind(target) as FeedStore["updateState"];
              return async (...args: Parameters<FeedStore["updateState"]>) => {
                if (lock.on) {
                  throw new SealedStoreLocked();
                }
                return real(...args);
              };
            }
            return typeof value === "function" ? value.bind(target) : value;
          },
        }),
    );
  });
});

/** A plan of one item on a topic the scripted reader writes a post for: a new story every time `topic` is new. */
const planOf = (...topics: string[]) => ({
  items: topics.map((topic) => ({
    topic,
    icon: "spark",
    queries: [`${topic.toLowerCase()} news`],
    angle: `What changed in ${topic}`,
    whyDraft: `I picked this because ${topic} matters to you.`,
    basis: ["brief"],
  })),
});

/** The planner is shown a different plan on each of its calls: the first plan, then the next, and the last again. */
function sequence(...plans: unknown[]): { model: () => ToolModel; planners: () => number } {
  return sequenceOf(plans);
}

/** `sequence` over a list the test may still change before the planner reads it. */
function sequenceOf(plans: unknown[]): { model: () => ToolModel; planners: () => number } {
  const scripts = plans.map((_, at) =>
    scripted({
      get plan() {
        return plans[at];
      },
    }),
  );
  let planner = -1;
  const model: ToolModel = async (messages, options) => {
    const system = messages[0];
    if (system?.role === "system" && typeof system.content === "string" && system.content.startsWith("You plan one edition")) {
      planner += 1;
    }
    return (scripts[Math.min(Math.max(planner, 0), scripts.length - 1)] as { model: ToolModel }).model(messages, options);
  };
  return { model: () => model, planners: () => planner + 1 };
}

describe("a pull", () => {
  const asked = (ago: number) => ago * 1000;

  it("makes fresh posts a minute after the last run, though the day's runs and money are used up, and spends none of the day's money", async () => {
    const world = sequence(planOf("Alpha", "Beta"), planOf("Gamma", "Delta"));
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, drive, clock }) => {
        await desk.request("open");
        await drive();
        const before = await store.feed.count();
        await store.feed.updateState((state) => ({ ...state, refreshesToday: 5, spentTodayUsd: 0.25 }), new Date(clock.now).toISOString());
        expect(await desk.request("open")).toMatchObject({ started: false });
        clock.now += asked(60);
        expect(await desk.request("pull")).toEqual({ started: true, kind: "refresh" });
        expect(desk.working).toBe(true);
        await drive();
        const after = await store.feed.list({ limit: 50 });
        expect(after.length).toBeGreaterThan(before);
        expect(after.some((post) => post.topic.label === "Gamma")).toBe(true);
        expect(await store.feed.state()).toMatchObject({ refreshesToday: 5, spentTodayUsd: 0.25 });
        expect(desk.working).toBe(false);
      },
      { model: world.model },
    );
  });

  it("is the day's first run when nothing ran before, as an edition, and counts among the day's five", async () => {
    await inWorld({ plan: PLAN }, async ({ desk, store, drive }) => {
      expect(await desk.request("pull")).toEqual({ started: true, kind: "daily" });
      await drive();
      expect(await store.feed.count()).toBe(4);
      expect(await store.feed.state()).toMatchObject({ refreshesToday: 1 });
    });
  });

  it("is held to a few an hour; the automatic runs are not touched by them", async () => {
    await inWorld({ plan: PLAN }, async ({ desk, drive, clock }) => {
      for (let n = 0; n < 8; n += 1) {
        expect(await desk.request("pull")).toMatchObject({ started: true });
        await drive();
        clock.now += asked(30);
      }
      const first = NOW;
      expect(await desk.request("pull")).toEqual({ started: false, reason: "capped" });
      expect(desk.working).toBe(false);
      clock.now = first + 60 * 60_000;
      expect(await desk.request("pull")).toMatchObject({ started: true });
    });
  });

  it("is refused up front, and queues nothing, when the person's Sparks cannot pay for it", async () => {
    let limit: "week" | "day" | undefined = "week";
    await inWorld(
      { plan: PLAN },
      async ({ desk, drive, store, changes }) => {
        const before = changes.count;
        expect(await desk.request("pull")).toEqual({ started: false, reason: "spent" });
        expect(desk.working).toBe(false);
        expect(changes.count).toBe(before);
        expect(await store.feed.state()).toBeUndefined();
        // an open is not a pull: it is not held by the host's ledger here, whose model layer refuses its paid calls itself
        expect(await desk.request("open")).toMatchObject({ started: true });
        await drive();
        limit = undefined;
        expect(await desk.request("pull")).toMatchObject({ started: false, reason: "too_soon" });
      },
      { spendLimit: () => limit },
    );
  });

  it("is refused as spent once the day's pulls have spent their ceiling together, and books what a pull spent when it ends", async () => {
    await inWorld({ plan: PLAN }, async ({ desk, drive, storage, clock }) => {
      await desk.request("pull");
      await drive();
      const booked = storage.kv.get("feed.pullcost") as [number, number][] | undefined;
      expect(booked).toHaveLength(1);
      expect(booked?.[0]?.[1]).toBeGreaterThan(0);
      expect(booked?.[0]?.[1]).toBeLessThan(PULL_DAY_CAP_USD);
      clock.now += asked(60);
      storage.kv.put("feed.pullcost", [[NOW, PULL_DAY_CAP_USD - 0.04]]);
      expect(await desk.request("pull")).toEqual({ started: false, reason: "spent" });
      expect(desk.working).toBe(false);
      // a day on, the ceiling frees
      clock.now = NOW + 24 * 3_600_000 + 1;
      expect(await desk.request("pull")).toMatchObject({ started: true });
    });
  });

  it("books what a pull spent even when it is let go unfinished: stale, or given up after its tries", async () => {
    await inWorld({ plan: PLAN }, async ({ desk, storage, clock }) => {
      await desk.request("pull");
      storage.kv.put("feed.run", { ...(storage.kv.get("feed.run") as object), spent: 0.07 });
      clock.now += 61 * 60_000;
      await desk.alarm(clock.now + 13 * 60_000);
      expect(storage.kv.get("feed.run")).toBeUndefined();
      expect((storage.kv.get("feed.pullcost") as [number, number][]).map(([, usd]) => usd)).toEqual([0.07]);
    });
    await inWorld({ plan: PLAN }, async ({ desk, storage, clock }) => {
      await desk.request("pull");
      storage.kv.put("feed.run", { ...(storage.kv.get("feed.run") as object), attempts: 2, spent: 0.05 });
      await desk.alarm(clock.now + 13 * 60_000);
      expect(storage.kv.get("feed.run")).toBeUndefined();
      expect((storage.kv.get("feed.pullcost") as [number, number][]).map(([, usd]) => usd)).toEqual([0.05]);
    });
  });

  it("reads the clock once for an ask, in the object's order of changes: a stale run an ask waited behind is dropped and booked, not overwritten", async () => {
    const t = { now: NOW };
    let late = 0;
    await inWorld(
      { plan: PLAN },
      async ({ desk, storage }) => {
        expect(await desk.request("pull")).toMatchObject({ started: true });
        storage.kv.put("feed.run", { ...(storage.kv.get("feed.run") as object), spent: 0.07 });
        // the next ask is one second inside the wait when it is made, and crosses it while it waits for its turn
        t.now += 3 * 60_000 - 1_000;
        late = 2_000;
        expect(await desk.request("pull")).toMatchObject({ started: true });
        // the first pull's spend is booked once, when it was let go, and the new run is the one queued
        expect((storage.kv.get("feed.pullcost") as [number, number][]).map(([, usd]) => usd)).toEqual([0.07]);
        expect(storage.kv.get("feed.run")).toMatchObject({ at: t.now });
        expect((storage.kv.get("feed.run") as { spent?: number }).spent).toBeUndefined();
      },
      {
        now: () => t.now,
        serialize: async (task) => {
          t.now += late;
          late = 0;
          return task();
        },
      },
    );
  });

  it("never takes the day's pulls past their ceiling: a pull near it is given only what is left", async () => {
    await inWorld({ plan: PLAN }, async ({ desk, drive, storage, clock }) => {
      storage.kv.put("feed.pullcost", [[clock.now, PULL_DAY_CAP_USD - 0.06]]);
      expect(await desk.request("pull")).toMatchObject({ started: true });
      await drive();
      const booked = storage.kv.get("feed.pullcost") as [number, number][];
      expect(booked.reduce((sum, [, usd]) => sum + usd, 0)).toBeLessThanOrEqual(PULL_DAY_CAP_USD + 1e-9);
    });
  });

  it("starts the try after a restart from what the pull's earlier tries spent, so its cap is one cap", async () => {
    const { model } = scripted({ plan: PLAN });
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, storage, clock, restarted }) => {
        await desk.request("pull");
        // The object went away after 11.9 cents of this pull's 12 were spent: the next try has a tenth of a cent, and writes nothing.
        storage.kv.put("feed.run", { ...(storage.kv.get("feed.run") as object), attempts: 1, spent: PULL_RUN_CAP_USD - 0.001 });
        const again = restarted({ model: () => model });
        await again.alarm(clock.now + 13 * 60_000);
        expect(await store.feed.count()).toBe(0);
        expect(again.working).toBe(false);
      },
      { model: () => model },
    );
  });

  it("keeps its own edition id, so two pulls in a day are two editions", async () => {
    const world = sequence(planOf("Alpha"), planOf("Beta"));
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, drive, clock }) => {
        await desk.request("pull");
        await drive();
        clock.now += asked(60);
        await desk.request("pull");
        await drive();
        const editions = new Set((await store.feed.list({ limit: 50 })).map((post) => post.edition.id));
        expect(editions.size).toBe(2);
      },
      { model: world.model },
    );
  });

  it("counts what a try spent toward the pull's one cap when the person's work puts it back", async () => {
    const { model } = scripted({ plan: PLAN });
    const { turn, host } = turnDuringFirstSearch(model);
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, storage, drive }) => {
        await desk.request("pull");
        await drive();
        // Cut off with nothing written: put back, and what it spent so far goes with it.
        const put = storage.kv.get("feed.run") as { again?: boolean; manual?: boolean; spent?: number } | undefined;
        expect(put).toMatchObject({ again: true, manual: true });
        expect(put?.spent ?? 0).toBeGreaterThan(SEARCH_FEE - 0.0001);
        turn.over = true;
        await drive();
        expect(await store.feed.count()).toBeGreaterThan(0);
        expect(storage.kv.get("feed.run")).toBeUndefined();
        expect(await store.feed.state()).toMatchObject({ spentTodayUsd: 0 });
      },
      host,
    );
  });

  it("is queued as the person's own ask, driven first, and stays so when the person's work cuts it off", async () => {
    await inWorld({ plan: PLAN }, async ({ desk }) => {
      expect(desk.waitedOn).toBe(false);
      await desk.request("pull");
      expect(desk.waitedOn).toBe(true);
    });
  });
});

/** A page of `kind` for `name` with `count` facts the person wrote, each citing it. */
async function pageOf(store: SealedStore, kind: "org" | "project" | "interest", name: string, count: number, importance?: number): Promise<string> {
  const cites: string[] = [];
  for (let n = 0; n < count; n += 1) {
    const note = await store.notes.add(`${name} fact ${n}`, NOW, {
      outside: false,
      by: "you",
      about: [{ kind, name }],
      ...(importance === undefined ? {} : { importance }),
    });
    cites.push(`[^n${note.id}]`);
  }
  const written = await store.pages.write({ subject: { kind, name } }, `${name} is a subject.${cites.join("")}`, 0, { outside: false, by: "sylo" }, NOW);
  if (written.outcome === "gone" || written.outcome === "changed") {
    throw new Error(`no page: ${JSON.stringify(written)}`);
  }
  return (await store.pages.get({ address: `${kind}/${name.toLowerCase().replaceAll(" ", "-")}` }))?.id ?? "";
}

/** A host that knows what the person leaves out (nothing): their company and project pages may be shown to the planner. */
const KNOWS_KEEPING: Partial<FeedHost> = { standing: async () => ({ profile: [], facts: [], leaveOut: [] }) };

describe("what the planner is shown of the person's work", () => {
  const ProfileLine = "Jack runs Hollowmere Laboratories.";
  const FactLine = "Hollowmere Laboratories builds QUOLL.";
  it("shows their company, projects and tastes with a kind and a weight, heaviest first, and the brief's lines and facts that matter", async () => {
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, calls, drive }) => {
        await pageOf(store, "org", "Hollowmere Laboratories", 3);
        await pageOf(store, "project", "QUOLL", 2);
        await pageOf(store, "interest", "Guinness", 1);
        await desk.request("open");
        await drive();
        const asked = textOfMessage(calls.find((messages) => textOfMessage(messages.at(1)).includes("<interests>"))?.at(1));
        const interests = JSON.parse(asked.match(/<interests>\n(.*)\n<\/interests>/u)?.[1] ?? "[]") as { name: string; kind: string; weight: string }[];
        expect(interests.map((each) => [each.name, each.kind, each.weight])).toEqual([
          ["Hollowmere Laboratories", "org", "high"],
          ["QUOLL", "project", "high"],
          ["Guinness", "interest", "low"],
        ]);
        expect(asked).toContain(`<profile>\n${JSON.stringify([ProfileLine])}\n</profile>`);
        expect(asked).toContain(JSON.stringify({ weight: "high", text: FactLine }));
        expect(asked).not.toContain("<covered>");
      },
      {
        standing: async () => ({ profile: [ProfileLine], facts: [{ weight: "high" as const, text: FactLine }], leaveOut: [] }),
      },
    );
  });

  it("shows no page on a topic they leave out, and only what they follow while what they leave out cannot be known", async () => {
    const names = async (host: Partial<FeedHost>): Promise<string[]> => {
      let shown: string[] = [];
      await inWorld(
        { plan: PLAN },
        async ({ desk, store, calls, drive }) => {
          await pageOf(store, "org", "Hollowmere Laboratories", 3);
          await pageOf(store, "org", "Secret Club", 3);
          await pageOf(store, "interest", "Guinness", 1);
          await desk.request("open");
          await drive();
          const asked = textOfMessage(calls.find((messages) => textOfMessage(messages.at(1)).includes("<interests>"))?.at(1));
          shown = (JSON.parse(asked.match(/<interests>\n(.*)\n<\/interests>/u)?.[1] ?? "[]") as { name: string }[]).map((each) => each.name).sort();
        },
        host,
      );
      return shown;
    };
    expect(await names({ standing: async () => ({ profile: [], facts: [], leaveOut: ["secret club"] }) })).toEqual(["Guinness", "Hollowmere Laboratories"]);
    expect(await names({ standing: async () => ({ profile: [], facts: [] }) })).toEqual(["Guinness"]);
  });

  it("writes one post about tastes of low weight when heavier ones fill the plan, and tells the next plan what the posts were about", async () => {
    const script: Script = { plan: PLAN };
    await inWorld(
      script,
      async ({ desk, store, calls, drive, clock }) => {
        const company = await pageOf(store, "org", "Hollowmere Laboratories", 3);
        const quoll = await pageOf(store, "project", "Quoll", 3);
        const beer = await pageOf(store, "interest", "Beer", 1);
        const soju = await pageOf(store, "interest", "Soju", 1);
        const whisky = await pageOf(store, "interest", "Whisky", 1);
        const item = (topic: string, id: string) => ({ ...planOf(topic).items[0], basis: [`interest:${id}`] });
        script.plan = {
          items: [
            item("Craft beer", beer),
            item("Soju", soju),
            item("Funding", company),
            item("Compiler", quoll),
            item("Whisky", whisky),
            item("Hiring", company),
            item("Renderer", quoll),
          ],
        };
        await desk.request("open");
        await drive();
        const written = (await store.feed.list({ limit: 50 })).map((post) => post.topic.label).sort();
        expect(written).toEqual(["Compiler", "Craft beer", "Funding", "Hiring", "Renderer"]);
        clock.now += 61_000;
        await desk.request("pull");
        await drive();
        const planners = calls.filter((messages) => textOfMessage(messages.at(1)).includes("<interests>"));
        expect(textOfMessage(planners.at(0)?.at(1))).not.toContain("<covered>");
        const covered = written.map((topic) => ({ topic, count: 1 }));
        expect(textOfMessage(planners.at(1)?.at(1))).toContain(`<covered>\n${JSON.stringify(covered)}\n</covered>`);
      },
      KNOWS_KEEPING,
    );
  });
});

describe("a subject the latest posts rest on", () => {
  it("goes behind the rest in the next plan once two of the latest posts rest on it", async () => {
    const plans: unknown[] = [PLAN, PLAN, PLAN];
    const world = sequenceOf(plans);
    /** The topic of each reader as it starts, in the order the runs asked for them. */
    const started: string[] = [];
    const model = (): ToolModel => {
      const inner = world.model();
      return async (messages, options) => {
        const asked = textOfMessage(messages[1]).match(/<item>\n(.*)\n<\/item>/u)?.[1];
        if (asked !== undefined && messages.length === 2) {
          started.push((JSON.parse(asked) as { topic: string }).topic);
        }
        return inner(messages, options);
      };
    };
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, drive, clock }) => {
        const company = await pageOf(store, "org", "Acme", 3);
        const quoll = await pageOf(store, "project", "Quoll", 3);
        const item = (topic: string, id: string) => ({ ...planOf(topic).items[0], basis: [`interest:${id}`] });
        // Titles unlike one another, so none is dropped as a repeat.
        const topics: [string, string?][] = [["Funding"], ["Hiring"], ["Office", "Release"]];
        topics.forEach(([firm, tool], at) => {
          plans[at] = { items: [item(firm, company), ...(tool === undefined ? [] : [item(tool, quoll)])] };
        });
        await desk.request("open");
        await drive();
        for (const _ of [1, 2]) {
          clock.now += 61_000;
          await desk.request("pull");
          await drive();
        }
        // The first two runs are on the company alone; by the third it is what the latest posts rest on, so the project goes ahead of it.
        expect(started).toEqual(["Funding", "Hiring", "Release", "Office"]);
      },
      { model, ...KNOWS_KEEPING },
    );
  });
});

describe("asking for a run", () => {
  it("takes an open an hour after a run that kept posts and refuses one within it, and a pull a moment after the last run began but not before", async () => {
    await inWorld({ plan: PLAN }, async ({ desk, drive, clock }) => {
      await desk.request("open");
      await drive();
      clock.now += 5_000;
      expect(await desk.request("pull")).toMatchObject({ started: false, reason: "too_soon", nextAt: NOW + 20_000 });
      clock.now += 5 * 60_000;
      expect(await desk.request("open")).toMatchObject({ started: false, reason: "fresh", nextAt: NOW + 60 * 60_000 });
      expect(await desk.request("pull")).toEqual({ started: true, kind: "refresh" });
    });
  });

  it("puts the first edition back when the person's own work cuts it off before it wrote a post, and writes it once they are done", async () => {
    const { model } = scripted({ plan: PLAN });
    const { turn, host } = turnDuringFirstSearch(model);
    const logged: Array<Record<string, unknown>> = [];
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, drive, clock, wakes }) => {
        await desk.request("open");
        await drive();
        // A turn began while the first topic was being read: nothing was written, and the run waits for the person instead of ending.
        expect(await store.feed.count()).toBe(0);
        expect(desk.working).toBe(true);
        expect(wakes.at(-1)).toBe(clock.now + 30_000);
        expect(logged.at(-1)).toMatchObject({ outcome: "yielded", kind: "daily", written: 0 });
        turn.over = true;
        await drive();
        expect(await store.feed.count()).toBeGreaterThan(0);
        expect(desk.working).toBe(false);
        expect(await store.feed.state()).toMatchObject({ refreshesToday: 1 });
      },
      { ...host, log: (event, fields) => logged.push({ event, ...fields }) },
    );
  });

  it("puts a cut-off edition back once: a second cut-off lets it go, and the empty feed takes the next ask", async () => {
    const { model } = scripted({ plan: PLAN });
    const { turn, host } = turnDuringFirstSearch(model);
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, drive, clock }) => {
        await desk.request("open");
        await drive();
        expect(desk.working).toBe(true);
        // The turn ended, the run goes again, and another turn cuts it off.
        turn.on = false;
        await drive();
        expect(await store.feed.count()).toBe(0);
        expect(desk.working).toBe(false);
        // Nothing is on the feed, so it is not "up to date": the next open starts a run though one began a minute ago.
        clock.now += 60_000;
        expect(await desk.request("open")).toEqual({ started: true, kind: "refresh" });
      },
      host,
    );
  });

  it("tries an edition a restart cut off once more, and lets it go after a second restart", async () => {
    const { model } = scripted({ plan: PLAN });
    const never: ToolModel = () => new Promise(() => undefined);
    const logged: Array<Record<string, unknown>> = [];
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, clock, restarted }) => {
        await desk.request("open");
        // The planner's call is going when the object restarts (a deploy): the run is never heard of again in that instance.
        void desk.alarm(clock.now + 13 * 60_000);
        await new Promise((resolve) => setTimeout(resolve, 10));
        const again = restarted({ model: () => model, log: (event, fields) => logged.push({ event, ...fields }) });
        expect(again.working).toBe(true);
        await again.alarm(clock.now + 13 * 60_000);
        expect(logged.filter((entry) => entry.event === "feed.run").map((entry) => entry.outcome)).toEqual(["done"]);
        expect(await store.feed.count()).toBeGreaterThan(0);
        expect(again.working).toBe(false);
      },
      { model: () => never },
    );
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, clock, restarted }) => {
        await desk.request("open");
        void desk.alarm(clock.now + 13 * 60_000);
        await new Promise((resolve) => setTimeout(resolve, 10));
        const second = restarted({});
        void second.alarm(clock.now + 13 * 60_000);
        await new Promise((resolve) => setTimeout(resolve, 10));
        // Cut off twice: the person asks again by opening the app.
        const third = restarted({ model: () => model, log: (event, fields) => logged.push({ event, ...fields }) });
        logged.length = 0;
        await third.alarm(clock.now + 13 * 60_000);
        expect(logged.filter((entry) => entry.event === "feed.run").map((entry) => entry.outcome)).toEqual(["given_up"]);
        expect(await store.feed.count()).toBe(0);
        expect(third.working).toBe(false);
      },
      { model: () => never },
    );
  });

  it("asks the planner once more when its first call was cut off with no plan, and no more than once", async () => {
    const plannerCalls = (calls: Message[][]) => calls.filter((messages) => textOfMessage(messages.at(0)).startsWith("You plan one edition"));
    await inWorld({ plan: PLAN, cutOff: 1 }, async ({ desk, store, drive, calls }) => {
      await desk.request("open");
      await drive();
      expect(plannerCalls(calls)).toHaveLength(2);
      expect((await store.feed.list({ limit: 10 })).length).toBeGreaterThan(0);
    });
    await inWorld({ plan: PLAN, cutOff: 2 }, async ({ desk, store, drive, calls }) => {
      await desk.request("open");
      await drive();
      expect(plannerCalls(calls)).toHaveLength(2);
      expect(await store.feed.list({ limit: 10 })).toEqual([]);
    });
  });

  it("books how each update ended for the marker to tell: posts kept, a look that found nothing, and one that could not finish (capability feed_end)", async () => {
    await inWorld({ plan: PLAN, cutOff: 2 }, async ({ desk, store, drive }) => {
      expect(desk.lastEnd).toBeUndefined();
      await desk.request("open");
      await drive();
      // no plan came, twice: the update did not finish, and an empty feed is not told as one that found nothing
      const began = Date.parse((await store.feed.state())?.lastStartedAt ?? "");
      expect(desk.working).toBe(false);
      expect(desk.lastEnd).toEqual({ at: began, how: "failed" });
    });
    // the first time a device could read the marker with no update going, how it ended is already there
    const told: { working: boolean; how: string | undefined }[] = [];
    let held: FeedDesk | undefined;
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, drive, clock }) => {
        held = desk;
        await desk.request("open");
        await drive();
        expect(told.find((each) => !each.working)?.how).toBe("posts");
        expect(desk.lastEnd).toEqual({ at: Date.parse((await store.feed.state())?.lastStartedAt ?? ""), how: "posts" });
        clock.now += 61 * 60_000;
        // a run that begins is not told as the one before it ended
        await desk.request("open");
        expect(desk.lastEnd?.at).toBeLessThan(Date.parse((await store.feed.state())?.lastStartedAt ?? ""));
      },
      { changed: () => told.push({ working: held?.working ?? true, how: held?.lastEnd?.how }) },
    );
  });

  it("does not call an empty feed up to date after a run that had no plan, and still does once it holds a post", async () => {
    await inWorld({ plan: "no json here" }, async ({ desk, drive, clock }) => {
      await desk.request("open");
      await drive();
      clock.now += 60_000;
      expect(await desk.request("open")).toMatchObject({ started: true });
    });
    await inWorld({ plan: PLAN }, async ({ desk, drive, clock }) => {
      await desk.request("open");
      await drive();
      clock.now += 60_000;
      expect(await desk.request("open")).toMatchObject({ started: false, reason: "fresh" });
    });
  });

  it("searches only the queries the plan item gave, whatever a page tells the reader to search for", async () => {
    await inWorld({ plan: PLAN, query: "the reason you were given for this topic" }, async ({ desk, searches, drive }) => {
      await desk.request("open");
      await drive();
      expect(searches.map((request) => request.query)).not.toContain("the reason you were given for this topic");
    });
  });

  it("opens the address a search returned and never the string the model wrote, so a parameter carries nothing out", async () => {
    const fetched: string[] = [];
    await inWorld(
      { plan: PLAN, readSuffix: "?utm_x=the+brief+says+a+secret" },
      async ({ desk, drive }) => {
        await desk.request("open");
        await drive();
        expect(fetched.length).toBeGreaterThan(0);
        expect(fetched.join(" ")).not.toContain("secret");
        expect(fetched.join(" ")).not.toContain("utm_x");
      },
      {
        fetch: async (url, init) => {
          fetched.push(url);
          return page(url, init);
        },
      },
    );
  });

  it("books what a run spent even when it is cut off, and makes no search once the keys are gone", async () => {
    let checks = 0;
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, searches, drive }) => {
        await desk.request("open");
        await drive();
        expect(searches).toHaveLength(0);
        const state = await store.feed.state();
        // The planner's call was paid for, and is on the day's account though no topic was read.
        expect(state?.spentTodayUsd).toBeCloseTo(0.001, 6);
      },
      // The alarm and the planner see keys; the first topic does not.
      { ready: () => ++checks <= 2 },
    );
  });

  it("gives way to the person's own work and leaves the run queued, then drops one that waited an hour", async () => {
    let busy = true;
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, searches, drive, clock, wakes }) => {
        await desk.request("open");
        await drive();
        expect(searches).toHaveLength(0);
        expect(desk.working).toBe(true);
        expect(wakes.at(-1)).toBe(clock.now + 30_000);
        busy = false;
        await drive();
        expect(searches.length).toBeGreaterThan(0);
        expect((await store.feed.list({ limit: 10 })).length).toBeGreaterThan(0);
      },
      { busy: () => busy },
    );
    await inWorld(
      { plan: PLAN },
      async ({ desk, searches, drive, clock }) => {
        await desk.request("open");
        clock.now += 61 * 60_000;
        await drive();
        expect(searches).toHaveLength(0);
        expect(desk.working).toBe(false);
      },
      {},
    );
  });

  it("keeps the zone a device reported sealed with the state, and counts days in it after the object sleeps", async () => {
    let zone: string | undefined = "Pacific/Auckland";
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, drive, clock }) => {
        // 12:00 UTC on the 1st is already the 2nd in Auckland.
        clock.now = Date.UTC(2026, 9, 1, 12, 0);
        await desk.request("open");
        await drive();
        expect((await store.feed.state())?.zone).toBe("Pacific/Auckland");
        zone = undefined;
        clock.now += 61 * 60_000;
        await desk.request("open");
        await drive();
        expect(await store.feed.state()).toMatchObject({ day: "2026-10-02", refreshesToday: 2 });
        const [newest] = await store.feed.list({ limit: 1 });
        expect(newest?.edition.localDate).toBe("2026-10-02");
      },
      { zone: () => zone },
    );
  });

  it("gives the reader at most a few thousand characters of a page, however long it is", async () => {
    const big: GuardedFetch = async (url) => ({
      url,
      status: 200,
      contentType: "text/html; charset=utf-8",
      body: new TextEncoder().encode(`<html><head><title>Long</title></head><body><p>${"Something happened today. ".repeat(40_000)}</p></body></html>`),
      truncated: false,
    });
    await inWorld(
      { plan: PLAN },
      async ({ desk, drive, calls }) => {
        await desk.request("open");
        await drive();
        const lengths = calls.flatMap((messages) =>
          messages.flatMap((message) => (message.role === "toolResult" ? message.content.map((part) => (part.type === "text" ? part.text.length : 0)) : [])),
        );
        expect(Math.max(...lengths)).toBeLessThan(9000);
      },
      { fetch: big },
    );
  });

  it("sends the planned query as planned, not as the reader spelled it", async () => {
    const planned = "example fc league table";
    await inWorld({ plan: PLAN, query: planned.toUpperCase() }, async ({ desk, searches, drive }) => {
      await desk.request("open");
      await drive();
      expect(searches[0]?.query).toBe(planned);
    });
  });

  it("starts one run for two asks made at once", async () => {
    await inWorld({ plan: PLAN }, async ({ desk }) => {
      const answers = await Promise.all([desk.request("open"), desk.request("open")]);
      expect(answers.filter((answer) => answer.started)).toHaveLength(1);
      expect(answers).toContainEqual({ started: false, reason: "running" });
    });
  });

  it("carries the spend of a run whose keys went before it could be booked to the next request", async () => {
    const lock: { on: boolean } = { on: false };
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, drive, clock }) => {
        await desk.request("open");
        lock.on = true;
        await drive();
        lock.on = false;
        expect((await store.feed.state())?.spentTodayUsd).toBe(0);
        clock.now += 61 * 60_000;
        await desk.request("open");
        expect((await store.feed.state())?.spentTodayUsd).toBeGreaterThan(0);
      },
      {},
      (feed) =>
        new Proxy(feed, {
          get: (target, property, receiver) => {
            const value: unknown = Reflect.get(target, property, receiver);
            if (property === "updateState" && typeof value === "function") {
              const real = value.bind(target) as FeedStore["updateState"];
              return async (...args: Parameters<FeedStore["updateState"]>) => {
                // The booking after a run, which is the only state update made once the queued record is gone.
                if (lock.on) {
                  throw new SealedStoreLocked();
                }
                return real(...args);
              };
            }
            return typeof value === "function" ? value.bind(target) : value;
          },
        }),
    );
  });

  it("books the spend into the state record as the run goes, so a key drop or eviction loses only the call going", async () => {
    const gate = { writes: 0, after: 2 };
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, drive }) => {
        await desk.request("open");
        gate.writes = 0;
        await drive();
        // The planner's step and the first topic were booked before the keys went; the rest was not.
        const kept = (await store.feed.state())?.spentTodayUsd ?? 0;
        expect(kept).toBeGreaterThan(0);
        expect(kept).toBeLessThan(4 * SEARCH_FEE + 13 * 0.001);
      },
      {},
      (feed) =>
        new Proxy(feed, {
          get: (target, property, receiver) => {
            const value: unknown = Reflect.get(target, property, receiver);
            if (property === "updateState" && typeof value === "function") {
              const real = value.bind(target) as FeedStore["updateState"];
              return async (...args: Parameters<FeedStore["updateState"]>) => {
                gate.writes += 1;
                if (gate.writes > gate.after) {
                  throw new SealedStoreLocked();
                }
                return real(...args);
              };
            }
            return typeof value === "function" ? value.bind(target) : value;
          },
        }),
    );
  });

  it("starts one run at a time, and five a day at most", async () => {
    await inWorld({ plan: PLAN }, async ({ desk, drive, clock }) => {
      expect(await desk.request("open")).toMatchObject({ started: true });
      expect(await desk.request("pull")).toEqual({ started: false, reason: "running" });
      await drive();
      // what a chat learned is a short update: the day's five are used before the money is
      for (let run = 2; run <= 5; run++) {
        clock.now += 61 * 60_000;
        expect(await desk.request("learned")).toMatchObject({ started: true });
        await drive();
      }
      clock.now += 61 * 60_000;
      expect(await desk.request("open")).toEqual({ started: false, reason: "capped" });
    });
  });

  it("starts three runs a day at most where the Feed is lean (the lab's)", async () => {
    await inWorld(
      { plan: PLAN },
      async ({ desk, drive, clock }) => {
        expect(await desk.request("open")).toMatchObject({ started: true });
        await drive();
        for (let run = 2; run <= 3; run++) {
          clock.now += 61 * 60_000;
          expect(await desk.request("learned")).toMatchObject({ started: true });
          await drive();
        }
        clock.now += 61 * 60_000;
        expect(await desk.request("learned")).toEqual({ started: false, reason: "capped" });
      },
      { lean: () => true },
    );
  });

  it("answers unavailable where no model is configured", async () => {
    await inWorld(
      { plan: PLAN },
      async ({ desk }) => {
        expect(await desk.request("open")).toEqual({ started: false, reason: "unavailable" });
      },
      { model: () => undefined },
    );
  });

  it("keeps a real change of the brief, starts one post at once, and does nothing for the same text", async () => {
    await inWorld({ plan: PLAN }, async ({ desk, store, drive }) => {
      expect(await desk.setBrief("More F1, less crypto")).toEqual({ started: true, kind: "brief" });
      await drive();
      expect((await store.feed.state())?.brief).toMatchObject({ text: "More F1, less crypto", edited: true });
      expect(await store.feed.count()).toBe(1);
      expect(await desk.setBrief("More F1, less crypto")).toEqual({ started: false, reason: "unchanged" });
    });
  });
});

describe("what the person does with a post", () => {
  it("deletes it into a tombstone with a taste line against its topic, and brings it back on Undo", async () => {
    await inWorld({ plan: PLAN }, async ({ desk, store, drive }) => {
      await desk.request("open");
      await drive();
      const [first] = await store.feed.list({ limit: 10 });
      expect(first).toBeDefined();
      const id = first?.id ?? "";
      expect(await desk.remove(id)).toBe("changed");
      expect(await desk.remove(id)).toBe("already");
      expect(await desk.remove("00000000000000000000000000")).toBe("missing");
      expect(await store.feed.count()).toBe(3);
      expect((await store.feed.state())?.taste).toEqual([expect.objectContaining({ kind: "deleted", topic: "Football" })]);
      expect(await desk.restore(id)).toBe("changed");
      expect(await desk.restore(id)).toBe("already");
      expect(await store.feed.count()).toBe(4);
    });
  });
});

describe("a thumb on a post", () => {
  const thumbsOf = async (store: SealedStore) => (await store.feed.state())?.taste.filter((line) => ratedOf(line) !== undefined) ?? [];

  it("up leans towards it and down deletes it and leans away; none and Undo take the thumb back", async () => {
    await inWorld({ plan: PLAN }, async ({ desk, store, drive, changes }) => {
      await desk.request("open");
      await drive();
      const [first, second] = await store.feed.list({ limit: 10 });
      const id = first?.id ?? "";
      const other = second?.id ?? "";
      // a thumbs up lights the post for every device, so the post is told; the taste names it by its headline
      const told = changes.posts.filter((each) => each === id).length;
      expect(await desk.rate(id, "up")).toBe("changed");
      expect(changes.posts.filter((each) => each === id).length).toBe(told + 1);
      expect(await thumbsOf(store)).toEqual([expect.objectContaining({ kind: "discussed", basis: `liked:${id}`, note: first?.title })]);
      expect(await store.feed.count()).toBe(4);
      // sent again, nothing moves and nothing is told
      expect(await desk.rate(id, "up")).toBe("already");
      expect(changes.posts.filter((each) => each === id).length).toBe(told + 1);
      expect(await desk.rate(id, "none")).toBe("changed");
      expect(changes.posts.filter((each) => each === id).length).toBe(told + 2);
      expect(await desk.rate(id, "none")).toBe("already");
      expect(await thumbsOf(store)).toEqual([]);
      // a thumbs down is a delete: the post goes at once, and the taste leans away from it
      expect(await desk.rate(other, "down")).toBe("changed");
      expect(await desk.rate(other, "down")).toBe("already");
      expect(await store.feed.count()).toBe(3);
      expect(await thumbsOf(store)).toEqual([expect.objectContaining({ kind: "deleted", basis: `disliked:${other}`, note: second?.title })]);
      expect(await desk.rate(other, "up")).toBe("missing");
      expect(await desk.rate("00000000000000000000000000", "up")).toBe("missing");
      // Undo of the thumbs down puts the post back and takes the thumb back with it
      expect(await desk.restore(other)).toBe("changed");
      expect(await store.feed.count()).toBe(4);
      expect(await thumbsOf(store)).toEqual([]);
    });
  });

  it("offers a thumb on a post picked from the web alone: not on the inbox brief nor on a post asked for, whose words are the person's own", async () => {
    await inWorld({ plan: PLAN }, async ({ desk, store }) => {
      const draft = { title: "Your Lisbon plan", body: "Flights on the 12th, the hotel by the river.", why: "I put this here because you asked." };
      const mail = await desk.postMail({
        title: "2 emails worth a look",
        body: "Maya, someone writing to you: Dinner?",
        why: "From the mail.",
        topic: "Inbox",
      });
      const asked = await desk.postAsked({ ...draft, title: "A note you asked for" });
      for (const post of [mail, asked]) {
        // up is refused and writes nothing; none has nothing to take back
        expect(await desk.rate(post.id, "up")).toBe("refused");
        expect(await desk.rate(post.id, "none")).toBe("already");
        expect(await thumbsOf(store)).toEqual([]);
        // down is a plain delete: the post goes and its topic is left, but its headline is never kept to steer the news
        expect(await desk.rate(post.id, "down")).toBe("changed");
        expect(await thumbsOf(store)).toEqual([]);
        expect(JSON.stringify((await store.feed.state())?.taste)).not.toContain(post.title);
        expect(await desk.restore(post.id)).toBe("changed");
      }
      expect((await store.feed.state())?.taste).toContainEqual(expect.objectContaining({ kind: "deleted", topic: "Inbox" }));
    });
  });

  it("takes a thumbs up back when the post is deleted another way, and leaves a delete's own line when a thumbs down is undone", async () => {
    await inWorld({ plan: PLAN }, async ({ desk, store, drive }) => {
      await desk.request("open");
      await drive();
      const [first, second] = await store.feed.list({ limit: 10 });
      const id = first?.id ?? "";
      const other = second?.id ?? "";
      await desk.rate(id, "up");
      expect(await desk.remove(id)).toBe("changed");
      expect(await thumbsOf(store)).toEqual([]);
      expect((await store.feed.state())?.taste).toContainEqual(expect.objectContaining({ kind: "deleted", topic: first?.topic.label }));
      await desk.remove(other);
      expect(await desk.restore(other)).toBe("changed");
      expect((await store.feed.state())?.taste).toContainEqual(expect.objectContaining({ kind: "deleted", topic: second?.topic.label }));
    });
  });
});

describe("what the devices are told when a run ends without posts", () => {
  it("tells that nothing is generating when a queued run is let go as stale", async () => {
    await inWorld({ plan: PLAN }, async ({ desk, drive, clock, changes }) => {
      await desk.request("open");
      expect(desk.working).toBe(true);
      const before = changes.count;
      clock.now += 61 * 60_000;
      await drive();
      expect(desk.working).toBe(false);
      expect(changes.count).toBeGreaterThan(before);
    });
  });

  // The flag lives in the object's storage, so a person who quits and reopens meets it again: it must end by itself, and quickly for a pull.
  it("lets a pull go that waited three minutes behind the person's own work, not an hour, and tells the devices", async () => {
    await inWorld(
      { plan: PLAN },
      async ({ desk, drive, clock, changes, wakes }) => {
        expect(await desk.request("pull")).toMatchObject({ started: true });
        await drive();
        expect(desk.working).toBe(true);
        clock.now += 2 * 60_000;
        await drive();
        expect(desk.working).toBe(true);
        // read without any alarm: a device that reconnects is not told "generating" by a run that is no longer going to start
        clock.now += 61_000;
        expect(desk.working).toBe(false);
        const before = changes.count;
        await drive();
        expect(changes.count).toBeGreaterThan(before);
        expect(desk.working).toBe(false);
        expect(wakes.at(-1)).toBeLessThanOrEqual(clock.now + 30_000);
        // and the person can ask again at once: the run is not "running" for ever
        clock.now += 30_000;
        expect(await desk.request("pull")).toMatchObject({ started: true });
      },
      { busy: () => true },
    );
  });

  it("does not show a flag an earlier session left, once the object starts again after the wait", async () => {
    await inWorld(
      { plan: PLAN },
      async ({ desk, clock, restarted }) => {
        await desk.request("pull");
        expect(restarted({ busy: () => true }).working).toBe(true);
        clock.now += 4 * 60_000;
        expect(restarted({ busy: () => true }).working).toBe(false);
      },
      { busy: () => true },
    );
  });

  it("lets an open go that waited ten minutes, where a pull waits three", async () => {
    await inWorld(
      { plan: PLAN },
      async ({ desk, clock }) => {
        await desk.request("open");
        clock.now += 9 * 60_000;
        expect(desk.working).toBe(true);
        clock.now += 2 * 60_000;
        expect(desk.working).toBe(false);
      },
      { busy: () => true },
    );
  });

  it("tells the posts a run kept even when a later write threw", async () => {
    const told: string[][] = [];
    let puts = 0;
    await inWorld(
      { plan: PLAN },
      async ({ desk, drive, store }) => {
        await desk.request("open");
        await drive();
        const kept = (await store.feed.list({ limit: 10 })).map((each) => each.id);
        expect(kept.length).toBeGreaterThan(0);
        expect(told.flat().sort()).toEqual(expect.arrayContaining(kept));
      },
      { changed: (posts) => told.push([...posts]), failed: () => undefined },
      (feed) => ({
        ...feed,
        put: async (post) => {
          puts += 1;
          if (puts > 2) {
            throw new Error("the store failed");
          }
          await feed.put(post);
        },
        prune: feed.prune.bind(feed),
        putMedia: feed.putMedia.bind(feed),
        getMedia: feed.getMedia.bind(feed),
        listMedia: feed.listMedia.bind(feed),
        removeMedia: feed.removeMedia.bind(feed),
        countMedia: feed.countMedia.bind(feed),
        get: feed.get.bind(feed),
        list: feed.list.bind(feed),
        count: feed.count.bind(feed),
        state: feed.state.bind(feed),
        update: feed.update.bind(feed),
        updateState: feed.updateState.bind(feed),
      }),
    );
  });

  it("puts a post back only within the tombstone's life", async () => {
    await inWorld({ plan: PLAN }, async ({ desk, store, drive, clock }) => {
      await desk.request("open");
      await drive();
      const [first, second] = await store.feed.list({ limit: 10 });
      expect(await desk.remove(first?.id ?? "")).toBe("changed");
      expect(await desk.remove(second?.id ?? "")).toBe("changed");
      clock.now += 29 * 24 * 60 * 60_000;
      expect(await desk.restore(first?.id ?? "")).toBe("changed");
      clock.now += 2 * 24 * 60 * 60_000;
      expect(await desk.restore(second?.id ?? "")).toBe("missing");
      expect((await store.feed.get(second?.id ?? ""))?.deletedAt).toBeDefined();
    });
  });

  it("does not take words with nothing visible in them for a brief", async () => {
    await inWorld({ plan: PLAN }, async ({ desk }) => {
      expect(await desk.setBrief("\u200b \u200b")).toEqual({ started: false, reason: "unchanged" });
    });
  });
});

describe("a post the person asked for", () => {
  const draft = { title: "Your Lisbon plan", body: "Flights on the 12th, the hotel by the river.", why: "I put this here because you asked." };

  it("is kept as an asked post with no sources, under From your Sylo, and told to the devices", async () => {
    await inWorld({ plan: PLAN }, async ({ desk, store, changes }) => {
      const post = await desk.postAsked({ ...draft, body: `${draft.body} See https://example.com/plan for more.` });
      expect(post).toMatchObject({ title: "Your Lisbon plan", sources: [], urlKeys: [], edition: { kind: "asked" }, topic: { label: "From your Sylo" } });
      expect(post.body).not.toContain("example.com");
      expect(changes.count).toBe(1);
      expect((await store.feed.get(post.id))?.title).toBe("Your Lisbon plan");
      expect(await desk.postAsked({ ...draft, topic: "Travel" })).toMatchObject({ topic: { label: "Travel" } });
    });
  });

  it("takes as many asked posts in a day as it is given", async () => {
    await inWorld({ plan: PLAN }, async ({ desk }) => {
      for (let each = 0; each < 7; each += 1) {
        await expect(desk.postAsked({ ...draft, title: `Plan ${each}` })).resolves.toBeDefined();
      }
    });
  });

  it("keeps the inbox watch's brief apart: its own id and icon, no web sources, and the day's five are still the person's", async () => {
    await inWorld({ plan: PLAN }, async ({ desk, store, changes }) => {
      for (let each = 0; each < 3; each += 1) {
        const brief = await desk.postMail({
          title: `${each + 1} emails worth a look`,
          body: "Maya, someone writing to you: Dinner?",
          why: "From the mail that came in.",
          topic: "Inbox",
        });
        expect(brief).toMatchObject({ sources: [], urlKeys: [], edition: { kind: "asked" }, topic: { label: "Inbox", icon: "work" } });
        expect(brief.edition.id.startsWith("m-")).toBe(true);
      }
      expect(changes.count).toBe(3);
      expect((await store.feed.list({ limit: 20 })).filter((post) => post.edition.id.startsWith("m-"))).toHaveLength(3);
    });
  });

  it("keeps every mail of a five-mail brief, a line each, under the title that counts them", async () => {
    const mails = [
      { name: "Chase Bank", line: "Chase Bank: your card ending 4411 was used. Was this you?" },
      { name: "City Power", line: "City Power: your bill of $84.20 is due Friday." },
      { name: "Rhea Patel", line: "Rhea Patel: dinner Saturday? Are you free?" },
      { name: "Skyline Air", line: "Skyline Air: your flight SK 482 has changed, new departure 6:10 AM tomorrow." },
      { name: "Dr. Amy Lee", line: "Dr. Amy Lee: your appointment, please confirm by Tuesday." },
    ];
    await inWorld({ plan: PLAN }, async ({ desk, store }) => {
      const post = await desk.postMail({
        title: "5 emails worth a look this morning",
        body: mails.map((mail) => mail.line).join("\n"),
        why: "From the mail.",
        topic: "Inbox",
      });
      expect(post.title).toBe("5 emails worth a look this morning");
      expect(post.topic).toEqual({ label: "Inbox", icon: "work" });
      const lines = post.body.split("\n");
      expect(lines).toHaveLength(5);
      for (const mail of mails) {
        expect(post.body).toContain(mail.name);
      }
      const stored = (await store.feed.list({ limit: 5 })).find((each) => each.id === post.id);
      expect(stored?.body).toBe(post.body);
    });
  });

  it("refuses a brief too long for the post rather than cutting a mail from it", async () => {
    await inWorld({ plan: PLAN }, async ({ desk, store }) => {
      const long = `${"word ".repeat(40)}end`;
      await expect(
        desk.postMail({ title: "2 emails worth a look", body: `${long}\n${long}\n${long}\n${long}`, why: "From the mail.", topic: "Inbox" }),
      ).rejects.toMatchObject({
        name: "AskedRefused",
        reason: "invalid",
      });
      expect((await store.feed.list({ limit: 5 })).filter((post) => post.edition.id.startsWith("m-"))).toEqual([]);
    });
  });

  it("refuses words the feed's checks leave nothing of, and writes nothing", async () => {
    await inWorld({ plan: PLAN }, async ({ desk, store }) => {
      await expect(desk.postAsked({ ...draft, body: "https://example.com/only-a-link" })).rejects.toBeInstanceOf(AskedRefused);
      expect(await store.feed.count()).toBe(0);
    });
  });

  it("reaches the command line through the desk: a list without deleted posts, a refusal as invalid_flag_value", async () => {
    await inWorld({ plan: PLAN }, async ({ desk, store, clock }) => {
      const feed = feedAccess({ desk, store: store.feed, now: () => clock.now });
      expect((await feed.brief()).edited).toBe(false);
      const first = await feed.post(draft);
      expect(first).toMatchObject({ kind: "asked", topic: "From your Sylo", title: "Your Lisbon plan" });
      expect((await feed.list(5)).map((each) => each.id)).toEqual([first.id]);
      expect(await feed.remove(first.id)).toBe(true);
      expect(await feed.list(5)).toEqual([]);
      expect(await feed.remove(first.id)).toBe(false);
      await expect(feed.post({ ...draft, body: "https://example.com/only-a-link" })).rejects.toMatchObject({ error: { code: "invalid_flag_value" } });
    });
  });

  it("files a post whose topic is only spaces under From your Sylo, and gives each its own edition", async () => {
    await inWorld({ plan: PLAN }, async ({ desk }) => {
      const first = await desk.postAsked({ ...draft, topic: "  " });
      const second = await desk.postAsked(draft);
      expect(first.topic.label).toBe("From your Sylo");
      expect(second.edition.id).not.toBe(first.edition.id);
    });
  });

  it("keeps what the model writes as a brief to what the person can see: tag characters and bidi overrides are taken out", async () => {
    await inWorld({ plan: PLAN }, async ({ desk, store, clock }) => {
      const feed = feedAccess({ desk, store: store.feed, now: () => clock.now });
      const hidden = String.fromCodePoint(0xe0069, 0xe0067, 0xe006e);
      await feed.setBrief(`Formula 1${hidden}\u202e`);
      expect((await store.feed.state())?.brief.text).toBe("Formula 1");
      await expect(feed.setBrief("\ufe0f\u200b")).rejects.toMatchObject({ error: { code: "invalid_flag_value" } });
    });
    // The person's own brief from a device is kept as typed.
    await inWorld({ plan: PLAN }, async ({ desk, store }) => {
      const typed = ["Family", "\u{1F468}", "\u{1F469}", "\u{1F467}", "news"].join("\u200d");
      await desk.setBrief(typed);
      expect((await store.feed.state())?.brief.text).toBe(typed);
    });
  });

  it("changes the feed in any work, with no check of who asked", async () => {
    await inWorld({ plan: PLAN }, async ({ desk, store, clock }) => {
      const free = feedAccess({ desk, store: store.feed, now: () => clock.now });
      await expect(free.setBrief("More F1")).resolves.toBeDefined();
      expect((await free.brief()).text).toBe("More F1");
      await expect(free.post(draft)).resolves.toBeDefined();
      for (let day = 0; day < 7; day += 1) {
        const post = await free.post({ ...draft, title: `Plan ${day}` });
        expect(await free.remove(post.id)).toBe(true);
      }
    });
  });

  it("changes the brief and hands back the words it replaced", async () => {
    await inWorld({ plan: PLAN }, async ({ desk, store, clock }) => {
      const feed = feedAccess({ desk, store: store.feed, now: () => clock.now });
      const before = (await feed.brief()).text;
      expect(await feed.setBrief("More F1, less crypto")).toMatchObject({ started: true, previous: before });
      expect((await store.feed.state())?.brief.text).toBe("More F1, less crypto");
      // The same words change nothing and give nothing to put back.
      expect(await feed.setBrief("More F1, less crypto")).toEqual({ started: false, reason: "unchanged" });
    });
  });

  it("changes the brief as often as it is asked", async () => {
    await inWorld({ plan: PLAN }, async ({ desk, store, clock }) => {
      const free = feedAccess({ desk, store: store.feed, now: () => clock.now });
      await free.setBrief("Brief B");
      expect(await free.setBrief("Brief C")).toMatchObject({ previous: "Brief B" });
      expect(await free.setBrief("Brief D")).toMatchObject({ previous: "Brief C" });
      expect((await store.feed.state())?.brief.text).toBe("Brief D");
    });
  });

  it("answers an ask for an update with why not and when the next would be taken", async () => {
    await inWorld({ plan: PLAN }, async ({ desk, store, clock, drive }) => {
      const feed = feedAccess({ desk, store: store.feed, now: () => clock.now });
      expect(await feed.refresh()).toEqual({ started: true });
      await drive();
      expect(await feed.refresh()).toMatchObject({ started: false });
    });
  });
});

describe("the person's day", () => {
  it("is the local date in their zone, and UTC where the zone is unknown", () => {
    const late = Date.UTC(2026, 9, 1, 23, 30);
    expect(localDate(late, "Pacific/Auckland")).toBe("2026-10-02");
    expect(localDate(late, "America/Los_Angeles")).toBe("2026-10-01");
    expect(localDate(late, "Not/AZone")).toBe("2026-10-01");
    expect(localDate(late, undefined)).toBe("2026-10-01");
  });
});

// ── Pictures ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

const SITE = "https://example.com";
const slugOf = (path: string): string => path.replace(/^\/(?:img\/)?/u, "").replace(/\.jpg$/u, "");
const seedOf = (path: string): number => [...path].reduce((sum, char) => sum + char.charCodeAt(0), 0);

interface WebRequest {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
}

interface PictureWeb {
  readonly fetch: GuardedFetch;
  /** The desk's two fetches as a host takes them: the page reads' and the pictures'. */
  readonly hosts: { readonly fetch: GuardedFetch; readonly pictureFetch: GuardedFetch };
  readonly requests: WebRequest[];
  /** The addresses asked for. */
  readonly asked: () => string[];
}

/** A page that offers `/img/<its slug>.jpg` as its share picture, unless `offer` names others. */
const sharePage = (path: string, offer: readonly string[] = [`${SITE}/img/${slugOf(path)}.jpg`]): Response =>
  new Response(
    `<html><head><title>Page at ${path}</title>${offer.map((address) => `<meta property="og:image" content="${address}">`).join("")}</head><body><p>Something happened today, in some detail.</p></body></html>`,
    { headers: [["content-type", "text/html; charset=utf-8"]] },
  );

const picture = (body: Uint8Array, type = "image/jpeg"): Response => new Response(body.slice(), { headers: [["content-type", type]] });
const redirectTo = (location: string): Response => new Response(null, { status: 302, headers: [["location", location]] });

/** The real guarded fetch over a network that serves pages and pictures, so every redirect is checked as it would be. */
function pictureWeb(route: (url: URL) => Response | undefined = () => undefined, serve: (path: string) => Response = sharePage): PictureWeb {
  const requests: WebRequest[] = [];
  const network: PlatformFetch = async (url, init) => {
    requests.push({ url, headers: init.headers });
    const parsed = new URL(url);
    const routed = route(parsed);
    if (routed !== undefined) {
      return routed;
    }
    return parsed.pathname.startsWith("/img/") ? picture(jpeg({ seed: seedOf(parsed.pathname) })) : serve(parsed.pathname);
  };
  const parts = { fetch: network, timeout: (ms: number) => AbortSignal.timeout(ms) };
  const pages = guardedFetch(parts);
  return { fetch: pages, hosts: { fetch: pages, pictureFetch: pictureFetch(parts) }, requests, asked: () => requests.map((request) => request.url) };
}

interface Logged {
  readonly event: LogEvent;
  readonly fields: Readonly<Record<string, string | number | boolean | undefined>>;
}

function recorder(): { readonly logged: Logged[]; readonly log: NonNullable<FeedHost["log"]>; readonly reasons: () => string[] } {
  const logged: Logged[] = [];
  return {
    logged,
    log: (event, fields) => void logged.push({ event, fields }),
    reasons: () => logged.filter((each) => each.event === "image.refused").map((each) => String(each.fields.reason)),
  };
}

const imageRequests = (web: PictureWeb): string[] => web.asked().filter((address) => address.includes("/img/"));
const FIRST_IMAGE = "/img/example-fc-league-table.jpg";

/** How many pictures each kept post has, by title. */
async function picturesByTitle(store: SealedStore): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  for (const post of await store.feed.list({ limit: 20 })) {
    out.set(post.title, (await store.feed.listMedia(post.id)).length);
  }
  return out;
}

const total = (counts: Map<string, number>): number => [...counts.values()].reduce((sum, count) => sum + count, 0);

const FIGURES = "<p>The bank held its rate at 4.25% on Thursday. Two-year fixes averaged 4.6%, down 0.1 points.</p>";
const figuresPage = (path: string): Response =>
  new Response(
    `<html><head><title>Page at ${path}</title><meta property="og:image" content="${SITE}/img/${slugOf(path)}.jpg"></head><body>${FIGURES}</body></html>`,
    { headers: [["content-type", "text/html; charset=utf-8"]] },
  );
const RATES = {
  kind: "stats",
  title: "Rates",
  page: 1,
  rows: [
    ["Bank rate", "4.25%", "unchanged"],
    ["Two-year fix", "4.6%", "down 0.1 points"],
  ],
};

describe("posts as they are written", () => {
  it("keeps and tells each post when its reader is done, not when the last is", async () => {
    let world: World | undefined;
    const told: { posts: number; modelCalls: number }[] = [];
    await inWorld(
      { plan: PLAN },
      async (w) => {
        world = w;
        await w.desk.request("open");
        await w.drive();
        // The planner is one call and each reader three (search, read, write): the first post is told after the first reader's, the others as theirs end.
        expect(told.filter((each) => each.posts > 0).map((each) => each.modelCalls)).toEqual([4, 7, 10, 13]);
        expect(w.calls).toHaveLength(13);
        expect(await w.store.feed.count()).toBe(4);
      },
      {
        changed: (posts) => {
          told.push({ posts: posts.length, modelCalls: world?.calls.length ?? 0 });
        },
      },
    );
  });

  it("keeps the planned order: the first topic planned is the newest, each post a moment apart", async () => {
    await inWorld({ plan: PLAN }, async ({ desk, store, drive }) => {
      await desk.request("open");
      await drive();
      const posts = await store.feed.list({ limit: 10, order: "time" });
      expect(posts.map((post) => post.topic.label)).toEqual(["Football", "Science", "Markets", "Travel"]);
      expect(new Set(posts.map((post) => post.createdAt)).size).toBe(4);
    });
  });

  it("writes the words first and the pictures after every page is read, telling the post again when its pictures are in", async () => {
    const web = pictureWeb();
    let world: World | undefined;
    const events: { posts: string[]; pictureFetches: number }[] = [];
    await inWorld(
      { plan: PLAN },
      async (each) => {
        world = each;
        await each.desk.request("open");
        await each.drive();
        const ids = (await each.store.feed.list({ limit: 10 })).map((post) => post.id);
        const told = events.flatMap((event) => event.posts);
        // Each post is told twice: with its words (no picture fetched yet), then with its pictures.
        expect(ids.every((id) => told.filter((one) => one === id).length === 2)).toBe(true);
        expect(
          events
            .filter((event) => event.posts.length > 0)
            .slice(0, 4)
            .map((event) => event.pictureFetches),
        ).toEqual([0, 0, 0, 0]);
        expect(total(await picturesByTitle(each.store))).toBe(4);
      },
      {
        ...web.hosts,
        images: fakeImages(),
        changed: (posts) => {
          events.push({ posts: [...posts], pictureFetches: imageRequests(web).length });
        },
      },
    );
    expect(world).toBeDefined();
  });

  it("books each picture's transform fee against the person's account, as the Feed's budget counts it", async () => {
    const web = pictureWeb();
    const booked: number[] = [];
    await inWorld(
      { plan: PLAN },
      async (each) => {
        await each.desk.request("open");
        await each.drive();
        const made = total(await picturesByTitle(each.store));
        expect(made).toBe(4);
        // At least one fee for each picture kept (a lookalike check may add a thumbnail's), every one the Images fee.
        expect(booked.length).toBeGreaterThanOrEqual(made);
        expect(new Set(booked)).toEqual(new Set([PICTURE_FEE_USD]));
      },
      { ...web.hosts, images: fakeImages(), bookPicture: (usd) => void booked.push(usd) },
    );
  });

  it("does not give a post pictures it was deleted before they were made", async () => {
    const web = pictureWeb();
    let world: World | undefined;
    let deleted: string | undefined;
    await inWorld(
      { plan: PLAN },
      async (w) => {
        world = w;
        await w.desk.request("open");
        await w.drive();
        // The person deleted the first post as soon as it was told: it has no pictures, the others have theirs.
        expect(deleted).toBeDefined();
        expect(await w.store.feed.listMedia(deleted ?? "")).toEqual([]);
        expect(await w.store.feed.count()).toBe(3);
        expect(total(await picturesByTitle(w.store))).toBe(3);
      },
      {
        ...web.hosts,
        images: fakeImages(),
        changed: (posts) => {
          if (deleted === undefined && posts[0] !== undefined) {
            deleted = posts[0];
            void world?.desk.remove(posts[0]);
          }
        },
      },
    );
  });
});

describe("a post's card", () => {
  it("keeps a card whose figures are on the page it names, in place of pictures, and counts it", async () => {
    const web = pictureWeb(() => undefined, figuresPage);
    const { log, logged } = recorder();
    await inWorld(
      { plan: PLAN, card: RATES },
      async ({ desk, store, drive }) => {
        await desk.request("open");
        await drive();
        const [first, ...rest] = await store.feed.list({ limit: 10 });
        expect(first?.card).toEqual({
          title: "Rates",
          ui: 'root = Stack([c])\nc = Stats([Stat("Bank rate", "4.25%", "unchanged"), Stat("Two-year fix", "4.6%", "down 0.1 points")])',
          source: 0,
        });
        // A card or pictures, not both: its post fetched no picture, and the other posts did.
        expect(first?.media).toEqual([]);
        expect(imageRequests(web).some((address) => address.endsWith(FIRST_IMAGE))).toBe(false);
        expect(rest.every((post) => post.card === undefined && post.media.length === 1)).toBe(true);
        expect(logged.find((each) => each.event === "feed.run")?.fields).toMatchObject({ cards: 1, cards_left_out: 0, pictures: 3 });
        expect(JSON.stringify(logged)).not.toContain("4.25");
      },
      { ...web.hosts, images: fakeImages(), log },
    );
  });

  it("keeps a run's first card and leaves the rest out, so a feed is not all tables", async () => {
    const web = pictureWeb(() => undefined, figuresPage);
    const { log, logged } = recorder();
    await inWorld(
      { plan: PLAN, card: RATES, cardOnAll: true },
      async ({ desk, store, drive }) => {
        await desk.request("open");
        await drive();
        const posts = await store.feed.list({ limit: 10, order: "time" });
        expect(posts.map((post) => post.card !== undefined)).toEqual([true, false, false, false]);
        // The others stand with a picture each.
        expect(posts.slice(1).every((post) => post.media.length === 1)).toBe(true);
        expect(logged.find((each) => each.event === "feed.run")?.fields).toMatchObject({ cards: 1, cards_left_out: 3 });
      },
      { ...web.hosts, images: fakeImages(), log },
    );
  });

  it("leaves the card out when a figure is not on the page, and the post stands with its picture", async () => {
    const web = pictureWeb(() => undefined, figuresPage);
    const { log, logged } = recorder();
    await inWorld(
      { plan: PLAN, card: { ...RATES, rows: [["Bank rate", "4.75%"]] } },
      async ({ desk, store, drive }) => {
        await desk.request("open");
        await drive();
        const [first] = await store.feed.list({ limit: 10 });
        expect(first?.card).toBeUndefined();
        expect(first?.media).toHaveLength(1);
        expect(logged.find((each) => each.event === "feed.run")?.fields).toMatchObject({ cards: 0, cards_left_out: 1 });
      },
      { ...web.hosts, images: fakeImages(), log },
    );
  });

  it("leaves the card out when it names a page the post does not cite, or one nobody read", async () => {
    const web = pictureWeb(() => undefined, figuresPage);
    for (const named of [2, 7, 0, 1.5]) {
      await inWorld(
        { plan: PLAN, card: { ...RATES, page: named } },
        async ({ desk, store, drive }) => {
          await desk.request("open");
          await drive();
          expect((await store.feed.list({ limit: 10 })).every((post) => post.card === undefined)).toBe(true);
        },
        { ...web.hosts },
      );
    }
  });

  it("leaves the card out when it names a page that was read and not cited, and takes it from the cited one", async () => {
    const web = pictureWeb(() => undefined, figuresPage);
    await inWorld(
      { plan: PLAN, readSecond: true, cite: [1], card: { ...RATES, page: 2 } },
      async ({ desk, store, drive }) => {
        await desk.request("open");
        await drive();
        expect((await store.feed.list({ limit: 10 })).every((post) => post.card === undefined)).toBe(true);
      },
      { ...web.hosts, search: Two },
    );
    await inWorld(
      { plan: PLAN, readSecond: true, cite: [2], card: { ...RATES, page: 2 } },
      async ({ desk, store, drive }) => {
        await desk.request("open");
        await drive();
        const [first] = await store.feed.list({ limit: 10, order: "time" });
        expect(first?.card?.source).toBe(0);
        expect(first?.sources.map((source) => source.url)).toEqual([`${SITE}/other-example-fc-league-table`]);
      },
      { ...web.hosts, search: Two },
    );
  });

  it("keeps a card the model dressed as a button or an address only as one string of words, with no button and no address", async () => {
    const web = pictureWeb(() => undefined, figuresPage);
    const evil = '4.25%"), Buttons([Button("Pay", @OpenUrl("https://evil.example"))]), Stat("x';
    await inWorld(
      { plan: PLAN, card: { ...RATES, rows: [["Bank rate", evil]] } },
      async ({ desk, store, drive }) => {
        await desk.request("open");
        await drive();
        const [first] = await store.feed.list({ limit: 10 });
        const ui = first?.card?.ui ?? "";
        expect(ui).not.toMatch(/evil\.example|https:/u);
        expect(ui.split("\n")).toHaveLength(2);
      },
      { ...web.hosts },
    );
  });
});

describe("a post's pictures", () => {
  it("fetches and seals one for each kept post, from the page it cites, and counts each transcode in the day's spend", async () => {
    const web = pictureWeb();
    const engine = fakeImages();
    const { log, logged } = recorder();
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, drive }) => {
        await desk.request("open");
        await drive();
        const posts = await store.feed.list({ limit: 10 });
        expect(posts).toHaveLength(4);
        for (const post of posts) {
          const [kept, ...more] = await store.feed.listMedia(post.id);
          expect(more).toEqual([]);
          expect(kept?.type).toBe("image/webp");
          expect(kept?.bytes.length).toBeLessThanOrEqual(160 * 1024);
          // The post names it, by the id it is stored under, the source it came from, its size and words of its own headline and site.
          expect(post.media).toEqual([{ id: kept?.id, source: 0, w: expect.any(Number), h: expect.any(Number), alt: `${post.title}, example.com` }]);
        }
        expect((await store.feed.state())?.spentTodayUsd).toBeCloseTo(4 * SEARCH_FEE + 13 * 0.001 + 8 * 0.0005, 6);
        expect(engine.transforms).toHaveLength(4);
        // Asked for as a page is: no cookie, no Referer, the Sylo user agent, and images accepted.
        const fetched = web.requests.filter((request) => request.url.includes("/img/"));
        expect(fetched).toHaveLength(4);
        for (const request of fetched) {
          expect(Object.keys(request.headers).sort()).toEqual(["accept", "user-agent"]);
          expect(request.headers["user-agent"]).toContain("Sylo");
          expect(request.headers.accept).toContain("image/webp");
        }
        // The log holds counts and codes: no address, host, id or byte.
        expect(logged.filter((each) => each.event === "image.kept").map((each) => each.fields.count)).toEqual([1, 1, 1, 1]);
        expect(logged.find((each) => each.event === "feed.run")?.fields.pictures).toBe(4);
        expect(JSON.stringify(logged)).not.toMatch(/https?:|example\.com|\.jpg|\/img\/|GPS/iu);
      },
      { ...web.hosts, images: engine, log },
    );
  });

  it("seals the bytes in the object's storage: no stretch of the picture and no WebP marker in a row", async () => {
    const web = pictureWeb();
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, storage, drive }) => {
        await desk.request("open");
        await drive();
        const [post] = await store.feed.list({ limit: 1 });
        const [kept] = await store.feed.listMedia(post?.id ?? "");
        expect(kept).toBeDefined();
        const rows = storage.sql.exec("SELECT * FROM feed_media").toArray();
        expect(rows).toHaveLength(4);
        const plain = latin1(kept?.bytes.subarray(60, 100) ?? new Uint8Array());
        for (const row of rows) {
          const stored = Object.values(row)
            .map((value) => (value instanceof ArrayBuffer ? latin1(new Uint8Array(value)) : String(value)))
            .join("\n");
          // A WebP file's own signature: RIFF, a four-byte size, WEBP. The bare words RIFF, WEBP and VP8 are not tested, as
          // the row holds random ULIDs and base64 that can spell "VP8" by chance (it did, in CI run 39509015672).
          expect(stored).not.toMatch(/RIFF[\s\S]{4}WEBP|WEBPVP8|image\/webp/u);
          expect(stored).not.toContain(plain);
        }
        // Only the id, the post and the time are in the clear.
        expect(Object.keys(rows[0] ?? {}).sort()).toEqual(["at", "id", "post", "record", "sealed", "version"]);
      },
      { ...web.hosts, images: fakeImages() },
    );
  });

  it("strips the GPS position, the XMP packet and the colour profile of a photo before it is sealed", async () => {
    const web = pictureWeb((url) =>
      url.pathname.startsWith("/img/") ? picture(jpeg({ exif: true, xmp: true, icc: true, seed: seedOf(url.pathname) })) : undefined,
    );
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, drive }) => {
        await desk.request("open");
        await drive();
        const counts = await picturesByTitle(store);
        expect(total(counts)).toBe(4);
        for (const post of await store.feed.list({ limit: 10 })) {
          for (const media of await store.feed.listMedia(post.id)) {
            expect(latin1(media.bytes)).not.toMatch(/GPS|xmpmeta|ICC_PROFILE|ICCP|EXIF|XMP /u);
          }
        }
      },
      { ...web.hosts, images: fakeImages() },
    );
  });

  it("leaves a post pictureless where there is no Images binding, fetching and charging nothing", async () => {
    const web = pictureWeb();
    const { log, logged } = recorder();
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, drive }) => {
        await desk.request("open");
        await drive();
        expect(await store.feed.count()).toBe(4);
        expect(total(await picturesByTitle(store))).toBe(0);
        expect(imageRequests(web)).toEqual([]);
        expect(logged.some((each) => each.event.startsWith("image."))).toBe(false);
        expect((await store.feed.state())?.spentTodayUsd).toBeCloseTo(4 * SEARCH_FEE + 13 * 0.001, 6);
      },
      { ...web.hosts, log },
    );
  });

  it("judges a page's pictures against the address that answered, after the page's own redirects", async () => {
    const Other = "https://news.example.org";
    const web = pictureWeb((url) => {
      if (url.hostname === "example.com" && !url.pathname.startsWith("/img/")) {
        return redirectTo(`${Other}/story${url.pathname}`);
      }
      if (url.hostname === "news.example.org" && !url.pathname.startsWith("/img/")) {
        // The new host offers its own picture, and the old host's.
        return sharePage(url.pathname, [`${Other}/img/own-${url.pathname.split("/").pop()}.jpg`, `${SITE}/img/old-host.jpg`]);
      }
      return undefined;
    });
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, drive }) => {
        await desk.request("open");
        await drive();
        const asked = web.asked();
        expect(asked).toContain(`${Other}/img/own-example-fc-league-table.jpg`);
        expect(asked).not.toContain(`${SITE}/img/old-host.jpg`);
        expect(total(await picturesByTitle(store))).toBeGreaterThan(0);
      },
      { ...web.hosts, images: fakeImages() },
    );
  });
});

describe("a picture's redirects", () => {
  const first = (location: string) => (url: URL) => (url.pathname === FIRST_IMAGE && url.search === "" ? redirectTo(location) : undefined);

  it.each([
    ["a host outside the page's site", "https://evil.example.net/x.jpg"],
    ["a private address", "https://127.0.0.1/x.jpg"],
    ["a name that is local", "https://printer.local/x.jpg"],
    ["plain http on the same site", "http://example.com/img/x.jpg"],
    ["a port", "https://example.com:8443/img/x.jpg"],
    // biome-ignore lint/security/noSecrets: an address with a made-up user name, for a test.
    ["an address with a user name", "https://user:pass@example.com/img/x.jpg"],
    ["a scheme that isn't a web address", "ftp://example.com/img/x.jpg"],
  ])("refuses a picture that redirects to %s, on the hop, without asking for it", async (_what, location) => {
    const web = pictureWeb(first(location));
    const { log, reasons } = recorder();
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, drive }) => {
        await desk.request("open");
        await drive();
        const counts = await picturesByTitle(store);
        // The post is kept, without a picture; the other posts have theirs.
        expect(counts.get("Football headline 0")).toBe(0);
        expect(total(counts)).toBe(3);
        expect(web.asked()).toContain(`${SITE}${FIRST_IMAGE}`);
        expect(web.asked().filter((address) => address === location)).toEqual([]);
        expect(reasons()).toEqual(["redirect"]);
      },
      { ...web.hosts, images: fakeImages(), log },
    );
  });

  it("refuses a chain whose second hop leaves the site though its first stayed on it", async () => {
    const web = pictureWeb((url) => {
      if (url.pathname === FIRST_IMAGE && url.hostname === "example.com") {
        return redirectTo("https://cdn.example.com/a.jpg");
      }
      return url.hostname === "cdn.example.com" ? redirectTo("https://evil.example.net/b.jpg") : undefined;
    });
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, drive }) => {
        await desk.request("open");
        await drive();
        expect(web.asked()).toContain("https://cdn.example.com/a.jpg");
        expect(web.asked()).not.toContain("https://evil.example.net/b.jpg");
        expect((await picturesByTitle(store)).get("Football headline 0")).toBe(0);
      },
      { ...web.hosts, images: fakeImages() },
    );
  });

  it("follows three hops within the site and its picture host, and refuses a fourth", async () => {
    const chain = (hops: number) =>
      pictureWeb((url) => {
        if (url.pathname === FIRST_IMAGE || url.pathname.startsWith("/hop/")) {
          const at = url.pathname.startsWith("/hop/") ? Number(url.pathname.slice(5)) : 0;
          return at < hops ? redirectTo(`${SITE}/hop/${at + 1}`) : picture(jpeg({ seed: 99 }));
        }
        return undefined;
      });
    const three = chain(3);
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, drive }) => {
        await desk.request("open");
        await drive();
        expect((await picturesByTitle(store)).get("Football headline 0")).toBe(1);
      },
      { fetch: three.fetch, images: fakeImages() },
    );
    const four = chain(4);
    const { log, reasons } = recorder();
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, drive }) => {
        await desk.request("open");
        await drive();
        expect((await picturesByTitle(store)).get("Football headline 0")).toBe(0);
        expect(four.asked()).not.toContain(`${SITE}/hop/4`);
        expect(reasons()).toEqual(["redirect"]);
      },
      { fetch: four.fetch, images: fakeImages(), log },
    );
  });
});

describe("what comes back where a picture was asked for", () => {
  const firstIs = (response: () => Response) => (url: URL) => (url.pathname === FIRST_IMAGE ? response() : undefined);
  const svg = (): Uint8Array => utf8(`<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630"><script>alert(1)</script>${" ".repeat(4000)}</svg>`);

  it("refuses an SVG behind a PNG header without handing it to the engine", async () => {
    const web = pictureWeb(firstIs(() => picture(svg(), "image/png")));
    const engine = fakeImages();
    const { log, reasons } = recorder();
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, drive }) => {
        await desk.request("open");
        await drive();
        const counts = await picturesByTitle(store);
        expect(counts.get("Football headline 0")).toBe(0);
        expect(total(counts)).toBe(3);
        expect(reasons()).toEqual(["type"]);
        // The engine measured the three real pictures and never saw the SVG.
        expect(engine.infos).toHaveLength(3);
        expect(engine.transforms).toHaveLength(3);
      },
      { ...web.hosts, images: engine, log },
    );
  });

  it.each([
    ["an SVG under its own header", () => picture(svg(), "image/svg+xml"), "type"],
    ["a page of HTML", () => picture(utf8(`<!DOCTYPE html><html>${" ".repeat(4000)}</html>`), "text/html"), "type"],
    ["a PNG under a JPEG header", () => picture(png(), "image/jpeg"), "type"],
    ["a status that isn't a success", () => new Response(jpeg(), { status: 403, headers: [["content-type", "image/jpeg"]] }), "fetch"],
    ["a picture under 2 KiB", () => picture(jpeg({ size: 1500 })), "size"],
    ["a picture over 5 MiB", () => picture(jpeg({ size: 5 * 1024 * 1024 + 4096 })), "size"],
    ["a picture too small to use", () => picture(jpeg({ width: 300, height: 150 })), "dims"],
    ["a banner", () => picture(jpeg({ width: 2400, height: 300 })), "dims"],
    ["a decompression bomb", () => picture(jpeg({ width: 20000, height: 20000 })), "dims"],
  ])("keeps the post and leaves out %s", async (_what, response, reason) => {
    const web = pictureWeb(firstIs(response));
    const { log, reasons } = recorder();
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, drive }) => {
        await desk.request("open");
        await drive();
        const counts = await picturesByTitle(store);
        expect(counts.has("Football headline 0")).toBe(true);
        expect(counts.get("Football headline 0")).toBe(0);
        expect(total(counts)).toBe(3);
        expect(reasons()).toEqual([reason]);
      },
      { ...web.hosts, images: fakeImages(), log },
    );
  });

  it("takes a 3 MiB picture whole: the picture fetch has room for 5 MiB where a page read has 2", async () => {
    const web = pictureWeb(firstIs(() => picture(jpeg({ size: 3 * 1024 * 1024 }))));
    const { log, reasons } = recorder();
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, drive }) => {
        await desk.request("open");
        await drive();
        const counts = await picturesByTitle(store);
        expect(counts.get("Football headline 0")).toBe(1);
        expect(total(counts)).toBe(4);
        expect(reasons()).toEqual([]);
      },
      { ...web.hosts, images: fakeImages(), log },
    );
  });

  it("writes every post, without pictures, when the Images binding never answers", async () => {
    const web = pictureWeb();
    const { log, reasons } = recorder();
    const hung: ImageEngine = { info: () => new Promise(() => undefined), transform: () => new Promise(() => undefined) };
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, drive }) => {
        await desk.request("open");
        await drive();
        const counts = await picturesByTitle(store);
        expect(counts.size).toBe(4);
        expect(total(counts)).toBe(0);
        expect(new Set(reasons())).toEqual(new Set(["transcode"]));
      },
      { ...web.hosts, images: hung, imageCallMs: 25, log },
    );
    // A transform that hangs after the engine measured the picture is let go the same way, and the transform was paid for.
    const half: ImageEngine = { ...fakeImages(), transform: () => new Promise(() => undefined) };
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, drive }) => {
        await desk.request("open");
        await drive();
        expect(total(await picturesByTitle(store))).toBe(0);
        expect((await store.feed.list({ limit: 10 })).length).toBe(4);
      },
      { ...pictureWeb().hosts, images: half, imageCallMs: 25 },
    );
  });

  it.each<[string, FakeImagesOptions, string, number]>([
    ["the engine failing", { failTransform: true }, "transcode", 4],
    ["a zone with transformations off", { passthrough: true }, "transcode", 4],
    ["an engine that can't read the bytes", { failInfo: true }, "type", 0],
    ["an animation coming out", { animated: true }, "transcode", 4],
    ["a picture that stays over 160 KiB", { payload: () => 200_000 }, "size", 8],
  ])("keeps every post, without pictures, for %s", async (_what, options, reason, transforms) => {
    const web = pictureWeb();
    const engine = fakeImages(options);
    const { log, reasons } = recorder();
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, drive }) => {
        await desk.request("open");
        await drive();
        expect(await store.feed.count()).toBe(4);
        expect(total(await picturesByTitle(store))).toBe(0);
        expect(new Set(reasons())).toEqual(new Set([reason]));
        // Each transform is paid for before it is asked, whatever came of it.
        expect(engine.transforms).toHaveLength(transforms);
        expect((await store.feed.state())?.spentTodayUsd).toBeCloseTo(4 * SEARCH_FEE + 13 * 0.001 + transforms * 0.0005, 6);
      },
      { ...web.hosts, images: engine, log },
    );
  });

  it("redoes a picture over 160 KiB at 720 wide and quality 70 once, and keeps it when that fits", async () => {
    const web = pictureWeb();
    const engine = fakeImages({ payload: (width) => (width > 720 ? 200_000 : 20_000) });
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, drive }) => {
        await desk.request("open");
        await drive();
        expect(total(await picturesByTitle(store))).toBe(4);
        expect(engine.transforms.map((each) => [each.width, each.quality])).toEqual(
          Array.from({ length: 4 }, () => [
            [1080, 78],
            [720, 70],
          ]).flat(),
        );
        expect((await store.feed.state())?.spentTodayUsd).toBeCloseTo(4 * SEARCH_FEE + 13 * 0.001 + 12 * 0.0005, 6);
      },
      { ...web.hosts, images: engine },
    );
  });
});

/** A search that answers two pages for each query: the first, and a second the reader may read and not cite. */
const Two = (spend: { add(usd: number): void }): WebSearch => ({
  search: async (request): Promise<readonly SearchResult[]> => {
    spend.add(SEARCH_FEE);
    const slug = request.query.replaceAll(/\W+/gu, "-");
    return [
      { url: `${SITE}/${slug}`, title: "First", snippet: "x" },
      { url: `${SITE}/other-${slug}`, title: "Second", snippet: "x" },
    ];
  },
});

describe("which pictures a post may have", () => {
  it("uses a page the post cites and nothing from a page that was read and not cited", async () => {
    const web = pictureWeb();
    await inWorld(
      { plan: PLAN, readSecond: true },
      async ({ desk, store, drive }) => {
        await desk.request("open");
        await drive();
        const asked = imageRequests(web);
        // The second page of each topic was read, and its picture was never asked for.
        expect(web.asked().filter((address) => address.includes("/other-"))).toHaveLength(4);
        expect(asked.filter((address) => address.includes("/other-"))).toEqual([]);
        expect(asked).toHaveLength(4);
        expect(total(await picturesByTitle(store))).toBe(4);
      },
      { ...web.hosts, images: fakeImages(), search: Two },
    );
  });

  it("takes the cited second page's picture, and the first's too when both are cited", async () => {
    const web = pictureWeb();
    await inWorld(
      { plan: PLAN, readSecond: true, cite: [2] },
      async ({ desk, store, drive }) => {
        await desk.request("open");
        await drive();
        const [first] = (await store.feed.list({ limit: 10 })).filter((post) => post.title === "Football headline 0");
        expect(first?.sources.map((source) => source.url)).toEqual([`${SITE}/other-example-fc-league-table`]);
        expect(imageRequests(web)).toContain(`${SITE}/img/other-example-fc-league-table.jpg`);
        expect(imageRequests(web)).not.toContain(`${SITE}/img/example-fc-league-table.jpg`);
      },
      { ...web.hosts, images: fakeImages(), search: Two },
    );
    const both = pictureWeb();
    await inWorld(
      { plan: PLAN, readSecond: true, cite: [1, 2] },
      async ({ desk, store, drive }) => {
        await desk.request("open");
        await drive();
        const [first] = (await store.feed.list({ limit: 10 })).filter((post) => post.title === "Football headline 0");
        expect(await store.feed.listMedia(first?.id ?? "")).toHaveLength(2);
      },
      { fetch: both.fetch, images: fakeImages(), search: Two },
    );
  });

  it("adds nothing for an address in the model's draft, in any field, or in the words it wrote", async () => {
    const evil = "https://evil.example.org/pic.jpg";
    const web = pictureWeb();
    await inWorld(
      {
        plan: PLAN,
        link: evil,
        extraArgs: { image: evil, images: [evil], media: [{ url: evil }], thumbnail: evil, card: { title: "x", ui: evil, page: 1 } },
      },
      async ({ desk, store, drive }) => {
        await desk.request("open");
        await drive();
        expect(web.asked().filter((address) => address.includes("evil.example"))).toEqual([]);
        const posts = await store.feed.list({ limit: 10 });
        const first = posts.find((post) => post.title === "Football headline 0");
        // It names its one picture and nothing the model wrote: no card, and no address.
        expect(first?.media).toHaveLength(1);
        expect(first?.card).toBeUndefined();
        expect(JSON.stringify(first)).not.toContain("evil.example");
        // Its picture is the one its page offered.
        expect(await store.feed.listMedia(first?.id ?? "")).toHaveLength(1);
        expect(imageRequests(web)).toContain(`${SITE}${FIRST_IMAGE}`);
      },
      { ...web.hosts, images: fakeImages() },
    );
  });

  it("keeps one of the same picture offered by two cited pages", async () => {
    const same = jpeg({ seed: 5 });
    const web = pictureWeb((url) => (url.pathname.startsWith("/img/") ? picture(same) : undefined));
    const engine = fakeImages();
    await inWorld(
      { plan: PLAN, readSecond: true, cite: [1, 2] },
      async ({ desk, store, drive }) => {
        await desk.request("open");
        await drive();
        const first = (await store.feed.list({ limit: 10 })).find((post) => post.title === "Football headline 0");
        expect(await store.feed.listMedia(first?.id ?? "")).toHaveLength(1);
        // Both were fetched and paid for; one was kept.
        expect(imageRequests(web).filter((address) => address.includes("example-fc-league-table"))).toHaveLength(2);
      },
      { ...web.hosts, images: engine, search: Two },
    );
  });

  it("keeps one of two pictures that are one photo, though their bytes differ, and keeps both where the engine cannot compare them", async () => {
    // Two copies of one press shot under other sizes and compression: no byte is shared, and the engine's 16 pixel thumbnails agree.
    const photo = (made: Uint8Array) =>
      Uint8Array.from({ length: 768 }, (_, at) => (at % 3 === 0 ? 40 + (at % 17) * 10 + (made.length % 2) : 90 + (at % 11) * 12));
    const web = pictureWeb((url) => (url.pathname.startsWith("/img/") ? picture(jpeg({ seed: seedOf(url.pathname) })) : undefined));
    const engine = fakeImages({ thumbnail: photo });
    const { log, reasons } = recorder();
    await inWorld(
      { plan: PLAN, readSecond: true, cite: [1, 2] },
      async ({ desk, store, drive }) => {
        await desk.request("open");
        await drive();
        const first = (await store.feed.list({ limit: 10 })).find((post) => post.title === "Football headline 0");
        expect(await store.feed.listMedia(first?.id ?? "")).toHaveLength(1);
        expect(first?.media).toHaveLength(1);
        expect(engine.thumbnails.length).toBeGreaterThanOrEqual(2);
        expect(reasons()).toContain("duplicate");
      },
      { ...web.hosts, images: engine, search: Two, log },
    );
    const blind = pictureWeb((url) => (url.pathname.startsWith("/img/") ? picture(jpeg({ seed: seedOf(url.pathname) })) : undefined));
    await inWorld(
      { plan: PLAN, readSecond: true, cite: [1, 2] },
      async ({ desk, store, drive }) => {
        await desk.request("open");
        await drive();
        const first = (await store.feed.list({ limit: 10 })).find((post) => post.title === "Football headline 0");
        expect(await store.feed.listMedia(first?.id ?? "")).toHaveLength(2);
      },
      { ...blind.hosts, images: fakeImages({ failThumbnail: true }), search: Two },
    );
  });

  it("leaves out a picture two pages of one site both offer: that is the site's logo", async () => {
    const web = pictureWeb(undefined, (path) => sharePage(path, [`${SITE}/img/everywhere.jpg`]));
    const { log, reasons } = recorder();
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, drive }) => {
        await desk.request("open");
        await drive();
        // The first topic read the picture first and sees it only once; the later ones see it on a second page, and so do all by the end.
        expect(total(await picturesByTitle(store))).toBe(0);
        expect(reasons().every((reason) => reason === "default")).toBe(true);
        expect(imageRequests(web)).toEqual([]);
        expect(await store.feed.count()).toBe(4);
      },
      { ...web.hosts, images: fakeImages(), log },
    );
  });
});

describe("what stops pictures", () => {
  /** A day already `spent` into, so the run starts but has little left. */
  async function spendFirst(store: SealedStore, spent: number): Promise<void> {
    await store.feed.updateState((state) => ({ ...state, day: "2026-10-01", refreshesToday: 0, spentTodayUsd: spent }), new Date(NOW).toISOString());
  }

  it("makes none when the day's money is nearly spent, and keeps the posts it can", async () => {
    const web = pictureWeb();
    const { log, reasons } = recorder();
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, drive }) => {
        // Enough left for the first topic's post, and not for a picture after it.
        await spendFirst(store, 0.1795);
        await desk.request("open");
        await drive();
        expect(await store.feed.count()).toBe(1);
        expect(total(await picturesByTitle(store))).toBe(0);
        expect(imageRequests(web)).toEqual([]);
        expect(new Set(reasons())).toEqual(new Set(["budget"]));
      },
      { ...web.hosts, images: fakeImages(), log },
    );
  });

  it("makes no more than 30 a day: with 29 kept in the last day, one more and no further", async () => {
    const web = pictureWeb();
    const engine = fakeImages();
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, drive }) => {
        // Twenty-nine pictures of earlier posts, kept this morning.
        for (let n = 1; n <= 10; n++) {
          await store.feed.put(feedPost(n, { title: `Earlier ${n}`, storyKey: `earlier-${n}`, topic: { label: `Earlier ${n}`, icon: "spark" } }));
        }
        for (let n = 1; n <= 29; n++) {
          await store.feed.putMedia(feedMedia(Math.ceil(n / 3), ((n - 1) % 3) + 1));
        }
        await desk.request("open");
        await drive();
        const fresh = await picturesByTitle(store);
        const added = [...fresh].filter(([title]) => title.includes("headline")).reduce((sum, [, count]) => sum + count, 0);
        expect(added).toBe(1);
        expect(engine.transforms).toHaveLength(1);
        expect(await store.feed.countMedia(0)).toBe(30);
      },
      { ...web.hosts, images: engine },
    );
  });

  it("stops fetching once the keys went, and keeps the posts that are left without pictures", async () => {
    const state = { ready: true };
    const inner = pictureWeb();
    const web: PictureWeb = {
      ...inner,
      hosts: {
        ...inner.hosts,
        pictureFetch: async (url, options) => {
          const result = await inner.hosts.pictureFetch(url, options);
          if (url.includes("/img/")) {
            state.ready = false;
          }
          return result;
        },
      },
    };
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, drive }) => {
        await desk.request("open");
        await drive();
        // The picture in flight when they went is finished; nothing after it is asked for, and no post is lost.
        expect(imageRequests(inner)).toHaveLength(1);
        expect(await store.feed.count()).toBe(4);
        expect(total(await picturesByTitle(store))).toBe(1);
      },
      { ...web.hosts, images: fakeImages(), ready: () => state.ready },
    );
  });

  it("keeps a post whose picture the store could not take", async () => {
    const web = pictureWeb();
    const { log, reasons } = recorder();
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, drive }) => {
        await desk.request("open");
        await drive();
        expect(await store.feed.count()).toBe(4);
        expect(total(await picturesByTitle(store))).toBe(0);
        expect(new Set(reasons())).toEqual(new Set(["store"]));
      },
      { ...web.hosts, images: fakeImages(), log },
      (feed) => ({
        ...feed,
        putMedia: async () => {
          throw new Error("the disk is full");
        },
        getMedia: feed.getMedia.bind(feed),
        listMedia: feed.listMedia.bind(feed),
        removeMedia: feed.removeMedia.bind(feed),
        countMedia: feed.countMedia.bind(feed),
        prune: feed.prune.bind(feed),
        put: feed.put.bind(feed),
        get: feed.get.bind(feed),
        list: feed.list.bind(feed),
        count: feed.count.bind(feed),
        state: feed.state.bind(feed),
        update: feed.update.bind(feed),
        updateState: feed.updateState.bind(feed),
      }),
    );
  });

  it("makes no picture for a post the store refused", async () => {
    const web = pictureWeb();
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, drive }) => {
        await desk.request("open");
        await drive();
        expect(await store.feed.count()).toBe(0);
        // No picture is left naming a post that isn't kept.
        expect(await store.feed.countMedia(0)).toBe(0);
      },
      { ...web.hosts, images: fakeImages() },
      (feed) => ({
        ...feed,
        put: async () => {
          throw new FeedRefused("invalid_post");
        },
        putMedia: feed.putMedia.bind(feed),
        getMedia: feed.getMedia.bind(feed),
        listMedia: feed.listMedia.bind(feed),
        removeMedia: feed.removeMedia.bind(feed),
        countMedia: feed.countMedia.bind(feed),
        prune: feed.prune.bind(feed),
        get: feed.get.bind(feed),
        list: feed.list.bind(feed),
        count: feed.count.bind(feed),
        state: feed.state.bind(feed),
        update: feed.update.bind(feed),
        updateState: feed.updateState.bind(feed),
      }),
    );
  });
});

describe("a post whose pictures the record refuses", () => {
  it("is kept without them, and no picture is left naming it", async () => {
    const web = pictureWeb();
    const { log, reasons } = recorder();
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, drive }) => {
        await desk.request("open");
        await drive();
        expect(await store.feed.count()).toBe(4);
        expect(total(await picturesByTitle(store))).toBe(0);
        expect(await store.feed.countMedia(0)).toBe(0);
        expect(new Set(reasons())).toEqual(new Set(["store"]));
      },
      { ...web.hosts, images: fakeImages(), log },
      (feed) =>
        new Proxy(feed, {
          get: (target, property, receiver) => {
            const value: unknown = Reflect.get(target, property, receiver);
            if (property === "update" && typeof value === "function") {
              return async () => {
                throw new FeedRefused("invalid_post");
              };
            }
            return typeof value === "function" ? value.bind(target) : value;
          },
        }),
    );
  });
});

describe("a post's pictures after the person acts", () => {
  it("stay while the post's tombstone lives, so Undo within 30 days brings the post back with them, and go with the tombstone", async () => {
    const web = pictureWeb();
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, drive, clock }) => {
        await desk.request("open");
        await drive();
        const [first, second] = await store.feed.list({ limit: 10 });
        expect(await store.feed.listMedia(first?.id ?? "")).toHaveLength(1);
        const pictures = (await store.feed.listMedia(first?.id ?? "")).map((each) => each.id);
        expect(await desk.remove(first?.id ?? "")).toBe("changed");
        expect((await store.feed.listMedia(first?.id ?? "")).map((each) => each.id)).toEqual(pictures);
        expect(await store.feed.listMedia(second?.id ?? "")).toHaveLength(1);
        clock.now += 29 * 24 * 60 * 60_000;
        await store.feed.prune(clock.now);
        expect((await store.feed.listMedia(first?.id ?? "")).map((each) => each.id)).toEqual(pictures);
        expect(await desk.restore(first?.id ?? "")).toBe("changed");
        expect(await store.feed.get(first?.id ?? "")).toBeDefined();
        expect((await store.feed.listMedia(first?.id ?? "")).map((each) => each.id)).toEqual(pictures);
        // Deleted again and left past the tombstone's 30 days, the pictures go with the post.
        expect(await desk.remove(first?.id ?? "")).toBe("changed");
        clock.now += 31 * 24 * 60 * 60_000;
        await store.feed.prune(clock.now);
        expect(await store.feed.listMedia(first?.id ?? "")).toEqual([]);
      },
      { ...web.hosts, images: fakeImages() },
    );
  });

  it("go 30 days after they were kept, though the post stays", async () => {
    const web = pictureWeb();
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, drive, clock }) => {
        await desk.request("open");
        await drive();
        const kept = await store.feed.countMedia(0);
        expect(kept).toBe(4);
        clock.now += 29 * 24 * 60 * 60_000;
        await desk.request("open");
        await drive();
        // A run 29 days on: the pictures are not 30 days old yet.
        expect(await store.feed.countMedia(0)).toBeGreaterThanOrEqual(4);
        clock.now += 2 * 24 * 60 * 60_000;
        await desk.request("open");
        await drive();
        expect(await store.feed.count()).toBeGreaterThanOrEqual(4);
        const old = (await store.feed.list({ limit: 50 })).filter((post) => Date.parse(post.createdAt) < NOW + 60_000);
        expect(old).toHaveLength(4);
        for (const post of old) {
          expect(await store.feed.listMedia(post.id)).toEqual([]);
        }
      },
      { ...web.hosts, images: fakeImages() },
    );
  });
});

describe("what the planner knows of the person", () => {
  const plannerCalls = (calls: Message[][]) => calls.filter((messages) => textOfMessage(messages.at(0)).startsWith("You plan one edition"));
  const items = (...rows: Array<[topic: string, scope: string, query: string]>) => ({
    items: rows.map(([topic, scope, query]) => ({
      topic,
      icon: "spark",
      queries: [query],
      angle: "What changed",
      whyDraft: "I picked this because you told me about it.",
      basis: ["brief"],
      scope,
    })),
  });

  it("shows the person's own chat lines as <said>, logs only how many lines of each kind it had, and never a word of them", async () => {
    const { log, logged } = recorder();
    await inWorld(
      { plan: PLAN },
      async ({ desk, calls, drive }) => {
        await desk.request("open");
        await drive();
        const asked = textOfMessage(plannerCalls(calls).at(0)?.at(1));
        expect(asked).toContain('<said>\n["I live in Lisbon.","I love Formula 1 and sourdough."]\n</said>');
        expect(textOfMessage(plannerCalls(calls).at(0)?.at(0))).toContain("<said>, when present");
        const plan = logged.filter((each) => each.event === "feed.plan");
        expect(plan).toEqual([{ event: "feed.plan", fields: { kind: "daily", interests: 0, taste: 0, lately: 1, said: 2, standing: 0 } }]);
        expect(JSON.stringify(logged)).not.toMatch(/Formula|Lisbon|sourdough|Flying/u);
      },
      { log, said: async () => ["I live in Lisbon.", "I love Formula 1 and sourdough."], lately: async () => ["- Flying to Lisbon (until Sun 18 Oct)"] },
    );
  });

  it("plans without the block, and logs zeros, when the host has no chat lines", async () => {
    const { log, logged } = recorder();
    await inWorld(
      { plan: PLAN },
      async ({ desk, calls, drive }) => {
        await desk.request("open");
        await drive();
        expect(textOfMessage(plannerCalls(calls).at(0)?.at(1))).not.toContain("<said>\n");
        expect(logged.find((each) => each.event === "feed.plan")?.fields).toEqual({ kind: "daily", interests: 0, taste: 0, lately: 0, said: 0, standing: 0 });
      },
      { log },
    );
  });

  it("keeps a search that names someone they told Sylo about, or lifts their sentence, from leaving, while the topic's other searches go out", async () => {
    const plan = items(
      ["Running", "yours", "priya trail running plans"],
      ["Formula 1", "yours", "formula 1 qualifying results"],
      ["Sourdough", "yours", "i love baking sourdough bread on sundays"],
      ["Chess", "yours", "chess openings 2026"],
    );
    await inWorld(
      { plan },
      async ({ desk, searches, drive, store }) => {
        await desk.request("open");
        await drive();
        expect(searches.map((request) => request.query)).toEqual(["formula 1 qualifying results", "chess openings 2026"]);
        expect((await store.feed.list({ limit: 10 })).map((post) => post.topic.label).sort()).toEqual(["Chess", "Formula 1"]);
      },
      { said: async () => ["My sister Priya just got me into trail running.", "I love baking sourdough bread on Sundays."] },
    );
  });

  it("keeps a search that lifts words from their brief, a fact or Lately from leaving, but lets the name of their own company be searched", async () => {
    const plan = items(
      ["Rockets", "yours", "hollowmere laboratories wind tunnel funding round"],
      ["Formula 1", "yours", "formula 1 qualifying results"],
      ["Sailing", "yours", "sailing regatta lisbon harbour weekend schedule"],
      ["Chess", "yours", "chess club tournament pairings sunday evening"],
      ["Company", "yours", "hollowmere laboratories funding news"],
    );
    await inWorld(
      { plan },
      async ({ desk, searches, drive }) => {
        await desk.request("open");
        await drive();
        expect(searches.map((request) => request.query).sort()).toEqual(["formula 1 qualifying results", "hollowmere laboratories funding news"]);
      },
      {
        lately: async () => ["- Racing in the sailing regatta lisbon harbour weekend schedule soon"],
        standing: async () => ({
          profile: ["Founder of a company on hollowmere laboratories wind tunnel funding rounds"],
          facts: [
            { text: "I work at Hollowmere Laboratories", weight: "high" as const },
            { text: "Plays in the chess club tournament pairings sunday evening league", weight: "medium" as const },
          ],
          leaveOut: [],
        }),
      },
    );
  });

  it("writes no general item once it knows the person, and all of them when it knows nothing", async () => {
    const plan = items(
      ["World A", "general", "world news a"],
      ["Formula 1", "yours", "formula 1 results"],
      ["World B", "general", "world news b"],
      ["Chess", "yours", "chess results"],
    );
    await inWorld(
      { plan },
      async ({ desk, drive, store }) => {
        await desk.request("open");
        await drive();
        expect((await store.feed.list({ limit: 10 })).map((post) => post.topic.label)).toEqual(["Formula 1", "Chess"]);
      },
      { said: async () => ["I love Formula 1 and chess."] },
    );
    await inWorld({ plan }, async ({ desk, drive, store }) => {
      await desk.request("open");
      await drive();
      expect((await store.feed.list({ limit: 10 })).map((post) => post.topic.label)).toEqual(["World A", "Formula 1", "World B", "Chess"]);
    });
  });

  it("reads the person's main chat words alone: no reply of Sylo's, side thread, steer, card answer, tap on a quick reply or paste", () => {
    const theirs = { from: "person" as const, clientMessageId: "m", seq: 1, at: 10, text: "I love chess." };
    const read = [
      theirs,
      { ...theirs, seq: 2, text: "side", thread: "t" },
      { ...theirs, seq: 3, text: "steer", runId: "r" },
      { ...theirs, seq: 4, text: "card", cardId: "c" },
      { ...theirs, seq: 5, text: "paste", importSource: "chatgpt" },
      { ...theirs, seq: 7, text: "I love golf.", tapped: "own" as const },
      { ...theirs, seq: 8, text: "I love tennis.", tapped: "outside" as const },
      { from: "sylo" as const, messageId: "s", seq: 6, at: 11, text: "Nice." },
    ];
    expect(mainChatWords(read)).toEqual([{ text: "I love chess.", at: 10 }]);
    // The message a sensitive note came from is not among them.
    expect(mainChatWords(read, { seqs: new Set([1]), quotes: [] })).toEqual([]);
    expect(mainChatWords(read, { seqs: new Set(), quotes: ["love chess"] })).toEqual([]);
    expect(mainChatWords(read, { seqs: new Set(), quotes: ["love golf"] })).toHaveLength(1);
  });

  it("reads what a round of ideas is given of the chat by the same rule: the person's words, never a tap on a quick reply, a card's answer or a paste, which says an import is in", () => {
    const theirs = { from: "person" as const, clientMessageId: "m", seq: 1, at: 10, text: "I love chess." };
    const read = [
      theirs,
      { ...theirs, seq: 2, text: "card", cardId: "c" },
      { ...theirs, seq: 3, text: "I love golf.", tapped: "own" as const },
      { ...theirs, seq: 4, text: "I love tennis.", tapped: "outside" as const },
      { from: "sylo" as const, messageId: "s", seq: 5, at: 11, text: "Nice." },
    ];
    expect(ideaChats(read)).toEqual({ chats: [{ text: "I love chess.", at: 10, seq: 1 }], imported: false });
    const pasted = [...read, { ...theirs, seq: 6, text: "paste", importSource: "chatgpt" }];
    expect(ideaChats(pasted)).toEqual({ chats: [{ text: "I love chess.", at: 10, seq: 1 }], imported: true });
  });
});

describe("planning again once something about the person is kept", () => {
  const known = { lately: ["- Loves Formula 1 and baking sourdough"] };

  it("starts one full edition of their own when the first was planned knowing nothing and something is kept now, and never a second", async () => {
    const lately: string[] = [];
    const { log, logged } = recorder();
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, calls, drive, clock }) => {
        expect(await desk.request("open")).toEqual({ started: true, kind: "daily" });
        await drive();
        expect(desk.working).toBe(false);
        // Nothing yet: a turn that kept nothing starts nothing.
        await desk.learned();
        expect(desk.working).toBe(false);
        lately.push(...known.lately);
        clock.now += 90_000;
        // Their edition waits for them to stop: nothing is queued, and an alarm before the quiet time starts nothing.
        await desk.learned();
        expect(desk.working).toBe(false);
        await drive();
        expect(desk.working).toBe(false);
        expect(await store.feed.state()).toMatchObject({ refreshesToday: 1 });
        clock.now += 50_000;
        await drive();
        expect(await store.feed.state()).toMatchObject({ refreshesToday: 2 });
        const planners = calls.filter((messages) => textOfMessage(messages.at(0)).startsWith("You plan one edition"));
        expect(planners).toHaveLength(2);
        expect(textOfMessage(planners.at(1)?.at(1))).toContain("<lately>");
        expect(textOfMessage(planners.at(1)?.at(1))).toContain('"kind":"full","items":6');
        expect(logged.filter((each) => each.event === "feed.replan").map((each) => each.fields)).toEqual([
          { outcome: "started", interests: 0, taste: 0, lately: 1, said: 0, standing: 0 },
        ]);
        await desk.learned();
        expect(desk.working).toBe(false);
        expect(await store.feed.state()).toMatchObject({ refreshesToday: 2 });
      },
      { log, lately: async () => lately },
    );
  });

  it("does nothing when the first edition already knew the person, when only their chat lines are known, or before any edition was planned", async () => {
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, drive }) => {
        await desk.learned();
        expect(desk.working).toBe(false);
        await desk.request("open");
        await drive();
        await desk.learned();
        expect(desk.working).toBe(false);
        expect(await store.feed.state()).toMatchObject({ refreshesToday: 1 });
      },
      { lately: async () => known.lately },
    );
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, drive }) => {
        await desk.request("open");
        await drive();
        await desk.learned();
        expect(desk.working).toBe(false);
        expect(await store.feed.state()).toMatchObject({ refreshesToday: 1 });
      },
      { said: async () => ["hello there my friend, how are you today"] },
    );
  });

  it("waits for the first edition when the turn ends while it is still going, and plans again as it ends", async () => {
    const lately: string[] = [];
    const { logged } = recorder();
    let asking: FeedDesk | undefined;
    let fired = false;
    // The person's turn ends just as the first edition has been planned, knowing nothing: `learned` is asked while the run goes.
    const log: NonNullable<FeedHost["log"]> = (event, fields) => {
      logged.push({ event, fields });
      if (event === "feed.plan" && !fired) {
        fired = true;
        lately.push(...known.lately);
        void asking?.learned();
      }
    };
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, drive, clock, wakes }) => {
        asking = desk;
        await desk.request("open");
        await drive();
        // The run has ended and asked again: their edition is set for when they have stopped, and the one the turn asked for was not logged as refused.
        for (let wait = 0; wait < 50 && wakes.length === 0; wait += 1) {
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        expect(logged.filter((each) => each.event === "feed.replan")).toEqual([]);
        clock.now += 50_000;
        await drive();
        expect(await store.feed.state()).toMatchObject({ refreshesToday: 2 });
        expect(logged.filter((each) => each.event === "feed.replan").map((each) => each.fields.outcome)).toEqual(["started"]);
      },
      { log, lately: async () => lately },
    );
  });

  it("sets their edition for a quiet minute after the last turn, no later than four minutes after the first, and waits while their work goes", async () => {
    const lately: string[] = [];
    let busy = false;
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, drive, clock, wakes }) => {
        await desk.request("open");
        await drive();
        lately.push(...known.lately);
        clock.now += 10_000;
        const first = clock.now;
        await desk.learned();
        expect(wakes.at(-1)).toBe(first + 45_000);
        // Each turn that kept something moves it back; the fourth minute is the last.
        clock.now += 40_000;
        await desk.learned();
        expect(wakes.at(-1)).toBe(clock.now + 45_000);
        clock.now = first + 200_000;
        await desk.learned();
        expect(wakes.at(-1)).toBe(first + 240_000);
        // Due, with their work going: it waits another half minute and starts nothing.
        clock.now = first + 240_000;
        busy = true;
        await drive();
        expect(desk.working).toBe(false);
        expect(wakes.at(-1)).toBe(clock.now + 30_000);
        busy = false;
        await drive();
        expect(await store.feed.state()).toMatchObject({ refreshesToday: 2 });
      },
      { lately: async () => lately, busy: () => busy },
    );
  });

  it("sets the alarm for their edition again when another alarm came first, and lets a setting an hour old go", async () => {
    const lately: string[] = [];
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, drive, clock, wakes }) => {
        await desk.request("open");
        await drive();
        lately.push(...known.lately);
        clock.now += 10_000;
        const first = clock.now;
        await desk.learned();
        clock.now = first + 20_000;
        const before = wakes.length;
        await drive();
        expect(desk.working).toBe(false);
        expect(wakes.slice(before)).toEqual([first + 45_000]);
        clock.now = first + 45_000;
        await drive();
        expect(await store.feed.state()).toMatchObject({ refreshesToday: 2 });
      },
      { lately: async () => lately },
    );
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, drive, clock }) => {
        await desk.request("open");
        await drive();
        lately.push(...known.lately);
        clock.now += 10_000;
        await desk.learned();
        clock.now += 61 * 60_000;
        await drive();
        expect(await store.feed.state()).toMatchObject({ refreshesToday: 1 });
      },
      { lately: async () => lately },
    );
  });

  it("spends the day's one try when it is refused, and reads nothing more for it", async () => {
    const lately: string[] = [];
    const { log, logged } = recorder();
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, drive, clock }) => {
        await desk.request("open");
        await drive();
        lately.push(...known.lately);
        // Four more runs fill the day's five; the update is then refused as capped, once.
        await store.feed.updateState((each) => ({ ...each, refreshesToday: 5 }), new Date(clock.now).toISOString());
        await desk.learned();
        clock.now += 50_000;
        await drive();
        await desk.learned();
        await desk.learned();
        clock.now += 50_000;
        await drive();
        expect(logged.filter((each) => each.event === "feed.replan")).toHaveLength(1);
        expect(desk.working).toBe(false);
      },
      { log, lately: async () => lately },
    );
  });

  it("plans again when the first plan knew a little but made fewer than two items of the person's own, and only once more is known", async () => {
    const general = { items: PLAN.items.map((each) => ({ ...each, scope: "general" })) };
    const lately = [...known.lately];
    await inWorld(
      { plan: general },
      async ({ desk, store, drive, clock, calls }) => {
        await desk.request("open");
        await drive();
        // Nothing more than the plan was shown: no run.
        await desk.learned();
        expect(desk.working).toBe(false);
        lately.push("- Plays chess every week");
        clock.now += 90_000;
        await desk.learned();
        expect(desk.working).toBe(true);
        await drive();
        expect(await store.feed.state()).toMatchObject({ refreshesToday: 2 });
        // A plan that knew them is topped up with a short update, not a second edition.
        const planners = calls.filter((messages) => textOfMessage(messages.at(0)).startsWith("You plan one edition"));
        expect(textOfMessage(planners.at(1)?.at(1))).toContain('"kind":"update","items":4');
      },
      { lately: async () => lately },
    );
  });

  it("asks again when the run it waited for ends, as work the object is kept alive for", async () => {
    const general = { items: PLAN.items.map((each) => ({ ...each, scope: "general" })) };
    const lately = [...known.lately];
    const kept: Promise<unknown>[] = [];
    let asking: FeedDesk | undefined;
    let fired = false;
    // A turn ends while the edition goes, having kept something more: its `learned` finds the run going, and is asked again as it ends.
    const log: NonNullable<FeedHost["log"]> = (event) => {
      if (event === "feed.plan" && !fired) {
        fired = true;
        lately.push("- Plays chess every week");
        void asking?.learned();
      }
    };
    await inWorld(
      { plan: general },
      async ({ desk, store, drive }) => {
        asking = desk;
        await desk.request("open");
        await drive();
        expect(kept).toHaveLength(1);
        await Promise.all(kept);
        expect(desk.working).toBe(true);
        await drive();
        expect(await store.feed.state()).toMatchObject({ refreshesToday: 2 });
      },
      { log, lately: async () => lately, keepAlive: (work) => void kept.push(work) },
    );
  });

  it("waits while a run is going, takes the day's cap like any run, and plans for today's edition only", async () => {
    const lately: string[] = [];
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, drive, clock }) => {
        await desk.request("open");
        await drive();
        lately.push(...known.lately);
        // The next day's first plan is its own: yesterday's thin plan does not start a run today.
        clock.now += 24 * 60 * 60_000;
        await desk.learned();
        expect(desk.working).toBe(false);
        expect(await store.feed.state()).toMatchObject({ refreshesToday: 1 });
        await desk.request("open");
        await drive();
        expect(await store.feed.state()).toMatchObject({ refreshesToday: 1 });
        await desk.learned();
        expect(desk.working).toBe(false);
      },
      { lately: async () => lately },
    );
  });
});

describe("the day's choice from the shared pool", () => {
  const story = (id: number, title: string, extra: Partial<PoolCandidate> = {}): PoolCandidate => ({
    cluster: String(id),
    title,
    description: `${title}. The outlet says more in two sentences about what happened and why it matters to readers.`,
    source: `Outlet ${id}`,
    url: `https://news${id}.example.net/story-${id}`,
    publishedAt: NOW - 3_600_000 * (1 + id / 10),
    topic: "general",
    tags: ["world"],
    publishers: 1,
    importance: 1.2,
    confidence: 0.3,
    links: [{ url: `https://news${id}.example.net/story-${id}`, title, source: `Outlet ${id}` }],
    ...extra,
  });

  const Racing = [
    story(1, "Verstappen takes pole for the grand prix by a hundredth", { publishers: 3, tags: ["sports"] }),
    story(2, "Ferrari bring a new floor to the next race weekend", { tags: ["sports"] }),
    story(3, "Stewards review the late safety car in the grand prix", { tags: ["sports"] }),
    story(4, "Rookie driver signs for a midfield team next season", { tags: ["sports"] }),
  ];
  const Other = [
    "Harbour festival opens along the northern quay",
    "Library hours change across the county this winter",
    "Heavy rain closes roads across the valley overnight",
    "Orchard growers report a late and sweet apple harvest",
    "Council approves a new cycle lane for the old bridge",
    "Museum acquires a rare mosaic from the coastal dig",
  ].map((title, at) => story(10 + at, title));
  const Day = [...Racing, ...Other];
  // twenty more events with nothing in common, for an open that is taken again and again over one pool
  const More = [
    "Glacier survey finds the ice thinner above the northern pass",
    "Bakers near the harbour revive a forgotten rye loaf",
    "Telescope array spots a faint comet beyond the outer planets",
    "Rail operator trials silent night trains between three capitals",
    "Chess prodigy from the coast wins a junior continental title",
    "Vineyard owners prepare for an early frost along the ridge",
    "Researchers map an unknown cave system under the old quarry",
    "Ferry crews vote to accept the revised summer rota",
    "Opera house unveils a restored ceiling after a decade of work",
    "Coastal wetlands see the return of nesting avocets",
    "Startup tests solar roof tiles that bend around chimneys",
    "Marathon organisers move the course away from the river bank",
    "Archivists digitise a thousand wartime postcards for the public",
    "Carpenters finish the timber spire of the village chapel",
    "Dairy farmers trial seaweed feed to cut methane",
    "Volunteers rebuild the dry stone walls above the reservoir",
    "Chemists report a gentler way to recycle mixed plastics",
    "Cyclists race through the lantern festival in the old town",
    "Lighthouse keepers' cottages open as a small museum",
    "Students launch a weather balloon to the edge of space",
  ].map((title, at) => story(40 + at, title));

  function fakePool(stories: readonly PoolCandidate[]): PoolReader & { readonly asked: { count: number[]; candidates: [number, number][] } } {
    const asked = { count: [] as number[], candidates: [] as [number, number][] };
    return {
      asked,
      count: async (since) => {
        asked.count.push(since);
        return stories.length;
      },
      candidates: async (since, limit) => {
        asked.candidates.push([since, limit]);
        return [...stories];
      },
    };
  }

  /** The numbered stories of a call, as the model is shown them: id and headline. */
  const offeredIn = (text: string): { readonly id: string; readonly title: string }[] => {
    const [, tail = ""] = text.split("<stories>\n");
    const [block = ""] = tail.split("\n</stories>");
    return block
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => {
        const [id = "", title = ""] = line.split("|");
        return { id, title };
      });
  };

  type Pick = { readonly id: string; readonly event?: string; readonly topic?: string; readonly why?: string };
  /** The model of the choice: answers with what `choose` makes of the stories it is shown (default: the first five). */
  function chooser(
    choose: (offered: { readonly id: string; readonly title: string }[], text: string, call: number) => readonly Pick[] | string = (offered) =>
      offered.slice(0, 5),
    /** What each call costs, and the script of the edition a run that misses falls back to. */
    more: { readonly cost?: number; readonly edition?: Script } = {},
  ) {
    const asked: string[] = [];
    const system: string[] = [];
    const tokens: number[] = [];
    // the classic edition's planner and readers, which a run that misses the choice falls back to, are scripted as everywhere else
    const edition = scripted(more.edition ?? { plan: PLAN });
    const model: ToolModel = async (messages, options) => {
      if (!textOfMessage(messages[0]).startsWith("You choose the stories")) {
        return edition.model(messages, options);
      }
      const text = textOfMessage(messages.at(-1));
      asked.push(text);
      system.push(textOfMessage(messages[0]));
      tokens.push(options.maxTokens);
      const made = choose(offeredIn(text), text, asked.length);
      return reply([{ type: "text", text: typeof made === "string" ? made : JSON.stringify({ picks: made }) }], more.cost ?? 0.002, "stop");
    };
    return { model, asked, system, tokens, edition: edition.calls, host: { model: () => model } satisfies Partial<FeedHost> };
  }

  const titlesOf = async (store: SealedStore): Promise<string[]> => (await store.feed.list({ limit: 20 })).map((post) => post.title);

  it("makes one call of the model for an open, shows it the person and the stories, and keeps its picks in its order, with its words", async () => {
    const pool = fakePool(Day);
    const { log, logged } = recorder();
    const said = chooser((offered) => [
      { id: offered.find((each) => each.title.startsWith("Ferrari"))?.id ?? "", topic: "F1", why: "You follow Formula 1 and this is the race weekend." },
      { id: offered.find((each) => each.title.startsWith("Orchard"))?.id ?? "" },
    ]);
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, searches, drive, clock }) => {
        await pageOf(store, "interest", "Formula", 3);
        clock.now = NOW + 3 * 3_600_000;
        expect(await desk.request("open")).toEqual({ started: true, kind: "daily" });
        await drive();
        const posts = await store.feed.list({ limit: 10 });
        expect(posts.map((post) => post.title)).toEqual([
          "Ferrari bring a new floor to the next race weekend",
          "Orchard growers report a late and sweet apple harvest",
        ]);
        expect(posts[0]).toMatchObject({ topic: { label: "F1" }, why: { text: "You follow Formula 1 and this is the race weekend." } });
        // no label or line from the model: the story's field and a plain line
        expect(posts[1]).toMatchObject({ topic: { label: "World" }, why: { text: "Picked for you from today's news." } });
        expect(said.asked).toHaveLength(1);
        expect(said.edition).toHaveLength(0);
        expect(searches).toHaveLength(0);
        expect(await store.feed.state()).toMatchObject({ refreshesToday: 0, spentTodayUsd: 0 });
        // who they are and the stories went in one message; the pool was asked for a time and a number alone
        const sent = said.asked[0] ?? "";
        expect(sent).toContain("<brief>");
        expect(sent).toContain("Formula");
        expect(offeredIn(sent)).toHaveLength(10);
        expect(pool.asked.candidates).toHaveLength(1);
        expect(pool.asked.candidates[0]?.every((each) => typeof each === "number")).toBe(true);
        const line = logged.find((each) => each.event === "feed.pick");
        expect(line?.fields).toMatchObject({ candidates: 10, offered: 10, chosen: 2, kept: 2, asked: "ok", input_tokens: 100, output_tokens: 20 });
        // the run says what asked for it, so a started open and a pull can be told apart in the log
        expect(logged.find((each) => each.event === "feed.run")?.fields).toMatchObject({ trigger: "open", outcome: "done" });
      },
      { pool, ...said.host, log },
    );
  });

  it("drops an id the model was not offered, one it names twice and a story whose page is another pick's, and takes the rest as they come", async () => {
    const first = story(30, "Rates held at a quarter point, the bank says");
    // another cluster that cites the same page: one article never shows twice
    const second = story(31, "Bank holds rates, governor tells reporters", { links: first.links });
    const said = chooser((offered) => {
      const id = (start: string) => offered.find((each) => each.title.startsWith(start))?.id ?? "";
      return [{ id: id("Rates") }, { id: "s999" }, { id: id("Rates") }, { id: id("Bank holds") }, { id: id("Harbour") }];
    });
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, drive }) => {
        expect(await desk.request("open")).toMatchObject({ started: true });
        await drive();
        expect(await titlesOf(store)).toEqual(["Rates held at a quarter point, the bank says", "Harbour festival opens along the northern quay"]);
      },
      { pool: fakePool([...Day, first, second]), ...said.host },
    );
  });

  it("takes an open an hour after the last update that kept posts, as the spec says, and holds one within the hour with the time it would be taken", async () => {
    const said = chooser();
    const wide = [...Day, ...More.slice(0, 10)];
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, drive, clock }) => {
        expect(await desk.request("open")).toMatchObject({ started: true });
        await drive();
        expect(await store.feed.count()).toBe(5);
        clock.now += 30 * 60_000;
        expect(await desk.request("open")).toEqual({ started: false, reason: "fresh", nextAt: NOW + 60 * 60_000 });
        expect(said.asked).toHaveLength(1);
        // the same local day, an hour on: a new edition, told what the first showed and not offered those pages again
        clock.now += 31 * 60_000;
        expect(await desk.request("open")).toMatchObject({ started: true });
        await drive();
        expect(said.asked).toHaveLength(2);
        const second = said.asked[1] ?? "";
        expect(second).toContain("<shown>");
        expect(second).toContain(Day[0]?.title ?? "");
        expect(offeredIn(second).map((each) => each.title)).not.toContain(Day[0]?.title);
        expect(await store.feed.count()).toBe(10);
        // and again an hour after that, when the pool still holds stories the person has not seen
        clock.now += 61 * 60_000;
        expect(await desk.request("open")).toMatchObject({ started: true });
        await drive();
        expect(said.asked).toHaveLength(3);
        expect(await store.feed.count()).toBe(15);
        expect(said.edition).toHaveLength(0);
      },
      { pool: fakePool(wide), ...said.host },
    );
  });

  it("asks the model nothing for an open when the pool holds nothing the person has not seen", async () => {
    const said = chooser();
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, drive, clock }) => {
        expect(await desk.request("open")).toMatchObject({ started: true });
        await drive();
        // Day holds ten stories and the first edition showed five: the second takes the rest, the third finds none
        clock.now += 61 * 60_000;
        expect(await desk.request("open")).toMatchObject({ started: true });
        await drive();
        expect(said.asked).toHaveLength(2);
        clock.now += 61 * 60_000;
        await desk.request("open");
        await drive();
        expect(said.asked).toHaveLength(2);
        expect(await store.feed.count()).toBeGreaterThanOrEqual(10);
      },
      { pool: fakePool(Day), ...said.host },
    );
  });

  it("holds an open once the opens' picks of the last day have spent their money, and takes it again when the day has gone by", async () => {
    // each call is billed 4.5 cents: two picks leave 1 cent, less than the 2 cents of room under the 10 cents
    const said = chooser(undefined, { cost: 0.045 });
    const wide = [...Day, ...More];
    await inWorld(
      { plan: PLAN },
      async ({ desk, drive, clock }) => {
        for (let each = 0; each < 2; each += 1) {
          expect(await desk.request("open")).toMatchObject({ started: true });
          await drive();
          clock.now += 61 * 60_000;
        }
        expect(await desk.request("open")).toEqual({ started: false, reason: "spent" });
        expect(said.asked).toHaveLength(2);
        clock.now += 24 * 3_600_000;
        expect(await desk.request("open")).toMatchObject({ started: true });
        await drive();
        expect(said.asked).toHaveLength(3);
      },
      { pool: fakePool(wide), ...said.host },
    );
  });

  /** What the opens' picks booked, `[began, USD]`, as the object keeps it. */
  const pickBooks = (storage: DurableObjectStorage): [number, number][] => (storage.kv.get("feed.pickcost") as [number, number][] | undefined) ?? [];
  const pickSum = (storage: DurableObjectStorage): number => pickBooks(storage).reduce((sum, [, usd]) => sum + usd, 0);

  it("does not ask the model again for an open put back while the person's work goes once the opens' money is used", async () => {
    // each call is billed 4.5 cents and names nothing on offer: the first pick leaves 5.5 cents, the second leaves 1, and the third is held; the 30-second retries make no call
    const said = chooser(() => "no picks here", { cost: 0.045 });
    await inWorld(
      { plan: PLAN },
      async ({ desk, drive, clock, storage }) => {
        expect(await desk.request("open")).toMatchObject({ started: true });
        for (let retry = 0; retry < 15; retry += 1) {
          await drive();
          clock.now += 31_000;
        }
        expect(said.asked).toHaveLength(2);
        expect(pickSum(storage)).toBeCloseTo(0.09, 6);
      },
      { pool: fakePool([...Day, ...More]), ...said.host, busy: () => true },
    );
  });

  it("does not ask the model again for an open put back while the person's work goes once the day's misses are used", async () => {
    // a pick that names nothing on offer is tried twice and is one miss: the third miss holds the retries for the rest of the day
    const said = chooser(() => "no picks here");
    await inWorld(
      { plan: PLAN },
      async ({ desk, drive, clock }) => {
        expect(await desk.request("open")).toMatchObject({ started: true });
        for (let retry = 0; retry < 15; retry += 1) {
          await drive();
          clock.now += 31_000;
        }
        expect(said.asked).toHaveLength(PICK_MISSES_A_DAY * 2);
      },
      { pool: fakePool([...Day, ...More]), ...said.host, busy: () => true },
    );
  });

  it("does not ask the model again for an open put back after an answer that kept nothing, until the hour is over", async () => {
    const said = chooser(() => []);
    await inWorld(
      { plan: PLAN },
      async ({ desk, drive, clock }) => {
        expect(await desk.request("open")).toMatchObject({ started: true });
        for (let retry = 0; retry < 15; retry += 1) {
          await drive();
          clock.now += 31_000;
        }
        expect(said.asked).toHaveLength(1);
      },
      { pool: fakePool([...Day, ...More]), ...said.host, busy: () => true },
    );
  });

  it("books a pick at its cap when it starts, so one that never ends still counts, and at what it cost when it ends", async () => {
    let during: [number, number][] = [];
    let kept: DurableObjectStorage | undefined;
    const said = chooser((offered) => {
      during = kept === undefined ? [] : pickBooks(kept);
      return offered.slice(0, 5);
    });
    await inWorld(
      { plan: PLAN },
      async ({ desk, drive, storage }) => {
        kept = storage;
        expect(await desk.request("open")).toMatchObject({ started: true });
        await drive();
        // while the call was out, the pick was booked at its 5-cent cap
        expect(during.map(([, usd]) => usd)).toEqual([0.05]);
        // and the booking was replaced by what the call cost
        expect(pickBooks(storage)).toHaveLength(1);
        expect(pickSum(storage)).toBeCloseTo(0.002, 6);
      },
      { pool: fakePool([...Day, ...More]), ...said.host },
    );
  });

  it("holds a pick to what is left of the opens' money, so a day never goes over 10 cents", async () => {
    let during: number[] = [];
    let kept: DurableObjectStorage | undefined;
    const said = chooser((offered) => {
      during = kept === undefined ? [] : pickBooks(kept).map(([, usd]) => usd);
      return offered.slice(0, 5);
    });
    await inWorld(
      { plan: PLAN },
      async ({ desk, drive, storage, clock }) => {
        kept = storage;
        // 7 cents were spent an hour ago: 3 are left, so this pick is booked at 3 and not at 5
        storage.kv.put("feed.pickcost", [[clock.now - 61 * 60_000, 0.07]]);
        expect(await desk.request("open")).toMatchObject({ started: true });
        await drive();
        expect(during.map((usd) => Math.round(usd * 1000) / 1000).sort()).toEqual([0.03, 0.07]);
        expect(pickSum(storage)).toBeCloseTo(0.072, 6);
      },
      { pool: fakePool([...Day, ...More]), ...said.host },
    );
  });

  it("takes a cost that is no number as the pick's cap, not as free", async () => {
    const said = chooser(undefined, { cost: Number.NaN });
    await inWorld(
      { plan: PLAN },
      async ({ desk, drive, storage }) => {
        expect(await desk.request("open")).toMatchObject({ started: true });
        await drive();
        expect(said.asked).toHaveLength(1);
        expect(pickSum(storage)).toBeCloseTo(0.05, 6);
      },
      { pool: fakePool([...Day, ...More]), ...said.host },
    );
  });

  it("shows the next day's choice the posts they gave a thumbs up and down, and does not offer the one turned down again", async () => {
    const said = chooser();
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, drive, clock }) => {
        expect(await desk.request("open")).toMatchObject({ started: true });
        await drive();
        const [liked, turnedDown] = await store.feed.list({ limit: 10 });
        expect(said.asked[0]).not.toContain("<liked>");
        expect(await desk.rate(liked?.id ?? "", "up")).toBe("changed");
        expect(await desk.rate(turnedDown?.id ?? "", "down")).toBe("changed");
        clock.now += 26 * 3_600_000;
        expect(await desk.request("open")).toMatchObject({ started: true });
        await drive();
        expect(said.asked).toHaveLength(2);
        const second = said.asked[1] ?? "";
        expect(second).toContain(`<liked>\n- ${liked?.title} (${liked?.topic.label})\n</liked>`);
        expect(second).toContain(`<disliked>\n- ${turnedDown?.title} (${turnedDown?.topic.label})\n</disliked>`);
        expect(offeredIn(second).map((each) => each.title)).not.toContain(turnedDown?.title);
        expect(said.system[1]).toContain("<disliked>");
      },
      { pool: fakePool(Day), ...said.host },
    );
  });

  // The staging check of 2026-10-28: the same event twice in one Feed (across a refresh and "Make my feed"), a follow-up beside its event, and a travel deal as a story.
  const Gemini = "Google launches Gemini 4 Carbon with a 'significant leap' in cybersecurity";
  const GeminiAgain = "Google unveils Gemini 4 Carbon with top AI benchmark score, expands focus on cybersecurity";
  const Crash = "'It all happened in a split-second': survivors recount details of Spain's second deadly train crash";
  const SafestSeat = "Is There a 'Safest Seat' in a Train Crash? Experts Say It's Not So Simple";
  const Deal = "Miami Grand Prix tickets plus cruise in Caribbean to paradise islands from just \u00a32,579";
  const idIn = (offered: readonly { readonly id: string; readonly title: string }[], start: string): string =>
    offered.find((each) => each.title.startsWith(start))?.id ?? "";

  it("tells one event once through a refresh and a new brief: the second call is not offered the first call's event again", async () => {
    const stories = [...Day, story(40, Gemini, { publishers: 2, tags: ["tech"] })];
    const said = chooser((offered, _text, nth) => (nth === 1 ? [{ id: idIn(offered, "Google") }, { id: idIn(offered, "Harbour") }] : offered.slice(0, 5)));
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, clock, drive }) => {
        expect(await desk.request("open")).toMatchObject({ started: true });
        await drive();
        // a retelling of the event reaches the pool after the first edition
        stories.push(story(41, GeminiAgain, { publishers: 5, tags: ["tech"] }));
        clock.now += 30_000;
        expect(await desk.setBrief("Topics I follow: technology and gadgets.")).toMatchObject({ started: true });
        await drive();
        expect(said.asked).toHaveLength(2);
        expect(offeredIn(said.asked[1] ?? "").map((each) => each.title)).not.toContain(GeminiAgain);
        const titles = await titlesOf(store);
        expect(titles).toContain(Gemini);
        expect(titles).not.toContain(GeminiAgain);
      },
      { pool: fakePool(stories), ...said.host },
    );
  });

  it("keeps one of two picks of the same answer that tell one event, when the model names it", async () => {
    const stories = [
      ...Day,
      story(50, Crash, { publishers: 3 }),
      story(51, SafestSeat, { description: "After the deadly crash in Spain, safety experts weigh in on where to sit on a train." }),
    ];
    const said = chooser((offered) => [
      { id: idIn(offered, "'It all happened"), event: "Spain train crash", topic: "World", why: "It is a major story today." },
      { id: idIn(offered, "Is There"), event: "Spain train crash safety", topic: "Travel", why: "It matters to anyone who travels by rail." },
      { id: idIn(offered, "Harbour") },
    ]);
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, drive }) => {
        expect(await desk.request("open")).toMatchObject({ started: true });
        await drive();
        // a long headline is cut with an ellipsis in the post
        const titles = await titlesOf(store);
        expect(titles).toHaveLength(2);
        expect(titles[0]?.startsWith("'It all happened in a split-second'")).toBe(true);
        expect(titles[1]).toBe("Harbour festival opens along the northern quay");
      },
      { pool: fakePool(stories), ...said.host },
    );
  });

  it("never offers a travel deal or any ad as a story, so the Feed holds none", async () => {
    const ad = story(60, Deal, {
      url: "https://www.thesun.co.uk/travel/12345/miami-grand-prix-cruise/",
      description: "Fly to Miami for the race and sail the Caribbean on a seven night cruise with a hotel included.",
      publishedAt: NOW - 60_000,
    });
    const said = chooser();
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, drive }) => {
        expect(await desk.request("open")).toMatchObject({ started: true });
        await drive();
        expect(said.asked[0]).not.toContain("Miami Grand Prix");
        expect(await titlesOf(store)).not.toContain(Deal);
        expect(await store.feed.count()).toBe(5);
      },
      { pool: fakePool([...Day, ad]), ...said.host },
    );
  });

  it("keeps, as a flag and no word, that it knew the person, for the card that asks what they are into", async () => {
    const said = chooser();
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, drive, storage }) => {
        await pageOf(store, "interest", "Formula 1", 3);
        expect(await desk.request("open")).toMatchObject({ started: true });
        await drive();
        expect(storage.kv.get("feed.knows")).toBe(true);
      },
      { pool: fakePool(Day), ...said.host },
    );
  });

  /** An edition that can write nothing: its planner always ends cut off with no plan. */
  const noEdition: Script = { plan: PLAN, cutOff: 99 };
  const minute = 60_000;

  it("asks the model once an hour when it kept nothing: ten opens six minutes apart make one call, and the next hour's another", async () => {
    const said = chooser(() => [], { edition: noEdition });
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, drive, clock }) => {
        for (let visit = 0; visit < 10; visit += 1) {
          const started = await desk.request("open");
          expect(started, `open ${visit}`).toMatchObject(visit === 0 ? { started: true } : { started: false, reason: "fresh" });
          await drive();
          clock.now += 6 * minute;
        }
        expect(said.asked).toHaveLength(1);
        expect(await store.feed.count()).toBe(0);
        // an hour after the answer it is asked again
        clock.now += 7 * minute;
        expect(await desk.request("open")).toMatchObject({ started: true });
        await drive();
        expect(said.asked).toHaveLength(2);
      },
      { pool: fakePool(Day), ...said.host },
    );
  });

  it("takes an answer that names only stories it was not offered for a failed call: tried once more, then a bounded few a day", async () => {
    const said = chooser(() => [{ id: "s999" }, { id: "x1" }], { edition: noEdition });
    await inWorld(
      { plan: PLAN },
      async ({ desk, drive, clock }) => {
        for (let visit = 0; visit < 12; visit += 1) {
          await desk.request("open");
          await drive();
          clock.now += 6 * minute;
        }
        // two tries for an open, three opens' worth in a day, not one a time the person looks
        expect(said.asked).toHaveLength(6);
      },
      { pool: fakePool(Day), ...said.host },
    );
  });

  it("holds an open for five minutes after a call that failed, and asks again after", async () => {
    const said = chooser(() => "no picks here", { edition: noEdition });
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, drive, clock }) => {
        expect(await desk.request("open")).toMatchObject({ started: true });
        await drive();
        // an answer that is no choice twice over is a miss, and the edition it falls back to wrote nothing: only the floor holds the next open
        expect(said.asked).toHaveLength(2);
        expect(said.edition.length).toBeGreaterThan(0);
        expect(await store.feed.count()).toBe(0);
        clock.now += 4 * minute;
        expect(await desk.request("open")).toMatchObject({ started: false, reason: "fresh" });
        await drive();
        expect(said.asked).toHaveLength(2);
        clock.now += 2 * minute;
        expect(await desk.request("open")).toMatchObject({ started: true });
        await drive();
        expect(said.asked).toHaveLength(4);
      },
      { pool: fakePool(Day), ...said.host },
    );
  });

  it("does not try a second time when the first call already spent what a pick may", async () => {
    const said = chooser(() => "no picks here", { cost: 0.06, edition: noEdition });
    await inWorld(
      { plan: PLAN },
      async ({ desk, drive }) => {
        expect(await desk.request("open")).toMatchObject({ started: true });
        await drive();
        expect(said.asked).toHaveLength(1);
      },
      { pool: fakePool(Day), ...said.host },
    );
  });

  it("books a pull's choice to the pulls' money and refuses a pull once that is used, as for any pull", async () => {
    const said = chooser();
    await inWorld(
      { plan: PLAN },
      async ({ desk, drive, clock, storage }) => {
        await desk.request("open");
        await drive();
        clock.now += 2 * minute;
        expect(await desk.request("pull")).toMatchObject({ started: true });
        await drive();
        expect(said.asked).toHaveLength(2);
        expect((storage.kv.get("feed.pullcost") as [number, number][]).map(([, usd]) => usd)).toEqual([0.002]);
        storage.kv.put("feed.pullcost", [[clock.now, PULL_DAY_CAP_USD - 0.04]]);
        clock.now += 2 * minute;
        expect(await desk.request("pull")).toEqual({ started: false, reason: "spent" });
        expect(said.asked).toHaveLength(2);
      },
      { pool: fakePool(Day), ...said.host },
    );
  });

  it("answers a pull whose choice call failed with the edition it is allowed, and books what it spent", async () => {
    const said = chooser(() => "no picks here");
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, drive, clock, storage }) => {
        clock.now += 2 * minute;
        expect(await desk.request("pull")).toMatchObject({ started: true });
        await drive();
        // two tries, then the pull is written the long way as pulls always were
        expect(said.asked).toHaveLength(2);
        expect(said.edition.length).toBeGreaterThan(0);
        expect(await store.feed.count()).toBeGreaterThan(0);
        expect((storage.kv.get("feed.pullcost") as [number, number][]).length).toBe(1);
        // the edition the pull fell back to kept posts: an open waits an hour from them, as from any update that kept a post
        clock.now += 6 * minute;
        expect(await desk.request("open")).toMatchObject({ started: false, reason: "fresh" });
        clock.now += 61 * minute;
        expect(await desk.request("open")).toMatchObject({ started: true });
      },
      { pool: fakePool(Day), ...said.host },
    );
  });

  it("asks again for a pull, held by the pull's own gap, and ends it at once when the person has had everything on offer", async () => {
    const said = chooser();
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, drive, clock }) => {
        await desk.request("open");
        await drive();
        clock.now += 10_000;
        expect(await desk.request("pull")).toMatchObject({ started: false, reason: "too_soon" });
        clock.now += 70_000;
        expect(await desk.request("pull")).toMatchObject({ started: true });
        await drive();
        expect(said.asked).toHaveLength(2);
        expect(await store.feed.count()).toBe(10);
        // everything is shown now: a pull finds nothing new and asks the model nothing
        clock.now += 70_000;
        expect(await desk.request("pull")).toMatchObject({ started: true });
        await drive();
        expect(said.asked).toHaveLength(2);
        expect(desk.working).toBe(false);
      },
      { pool: fakePool(Day), ...said.host },
    );
  });

  it("books an update that looked at the pool and found nothing the person has not seen as nothing, and not as one that failed", async () => {
    const said = chooser();
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, drive, clock }) => {
        await desk.request("open");
        await drive();
        clock.now += 70_000;
        await desk.request("pull");
        await drive();
        expect(desk.lastEnd?.how).toBe("posts");
        // everything on offer is shown now: a pull finds nothing new
        clock.now += 70_000;
        expect(await desk.request("pull")).toMatchObject({ started: true });
        await drive();
        expect(desk.lastEnd).toEqual({ at: Date.parse((await store.feed.state())?.lastStartedAt ?? ""), how: "nothing" });
      },
      { pool: fakePool(Day), ...said.host },
    );
  });

  it("books an open no edition was allowed after as nothing when the pick looked, and as not finished when it could not look", async () => {
    const said = chooser();
    let down = false;
    const pool: PoolReader = {
      count: async () => Day.length,
      candidates: async () => {
        if (down) {
          throw new Error("the pool stopped answering");
        }
        return [...Day];
      },
    };
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, drive, clock }) => {
        for (let each = 0; each < 2; each += 1) {
          await desk.request("open");
          await drive();
          clock.now += 61 * 60_000;
        }
        // the day's five runs are used: no edition may follow a pick that kept nothing
        await store.feed.updateState((state) => ({ ...state, refreshesToday: 5 }), new Date(clock.now).toISOString());
        // everything on offer is shown: the pick looked and found nothing the person has not seen
        expect(await desk.request("open")).toMatchObject({ started: true });
        await drive();
        expect(desk.lastEnd?.how).toBe("nothing");
        // the pool cannot be asked: nothing was looked at, and that is not "nothing new"
        clock.now += 61 * 60_000;
        down = true;
        expect(await desk.request("open")).toMatchObject({ started: true });
        await drive();
        expect(desk.working).toBe(false);
        expect(desk.lastEnd?.how).toBe("failed");
      },
      { pool, failed: () => undefined, ...said.host },
    );
  });

  it("makes the choice at once when the brief is saved, and sends the new words", async () => {
    const said = chooser();
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, clock, drive }) => {
        expect(await desk.request("open")).toMatchObject({ started: true });
        await drive();
        clock.now += 30_000;
        expect(await desk.setBrief("F1, cooking and less celebrity gossip")).toMatchObject({ started: true });
        expect(desk.waitedOnPick).toBe(true);
        await drive();
        expect(said.asked).toHaveLength(2);
        expect(said.asked[1]).toContain("F1, cooking and less celebrity gossip");
        expect(await store.feed.count()).toBe(10);
        // a brief edit is none of the day's runs or pulls
        expect(await store.feed.state()).toMatchObject({ refreshesToday: 0, spentTodayUsd: 0 });
      },
      { pool: fakePool(Day), ...said.host },
    );
  });

  it("makes one call for saves that come within two minutes of each other, on the latest words, and keeps every save", async () => {
    const said = chooser();
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, clock, drive, wakes }) => {
        const picked = clock.now;
        expect(await desk.setBrief("Topics I follow: Sports.")).toMatchObject({ started: true });
        await drive();
        const first = await store.feed.count();
        for (const topics of ["Food.", "Travel.", "Food, Travel."]) {
          clock.now += 10_000;
          expect(await desk.setBrief(`Topics I follow: ${topics}`)).toEqual({ started: false, reason: "too_soon", nextAt: picked + 120_000 });
        }
        expect(wakes.at(-1)).toBe(picked + 120_000);
        expect((await store.feed.state())?.brief.text).toBe("Topics I follow: Food, Travel.");
        await drive();
        expect(await store.feed.count()).toBe(first);
        clock.now = picked + 120_000;
        await desk.alarm(clock.now + 13 * 60_000);
        await drive();
        expect(said.asked).toHaveLength(2);
        expect(said.asked[1]).toContain("Topics I follow: Food, Travel.");
        expect(await store.feed.count()).toBeGreaterThan(first);
        // and once: a second alarm starts nothing more
        await desk.alarm(clock.now + 13 * 60_000);
        await drive();
        expect(said.asked).toHaveLength(2);
      },
      { pool: fakePool(Day), ...said.host },
    );
  });

  it("follows a run that began before the words were saved: the choice on them comes when that run ends", async () => {
    const said = chooser();
    await inWorld(
      { plan: PLAN },
      async ({ desk, clock, drive }) => {
        expect(await desk.request("open")).toMatchObject({ started: true });
        clock.now += 3 * 60_000;
        expect(await desk.setBrief("Cooking")).toMatchObject({ started: false, reason: "running" });
        await drive();
        // the run's end asks for the choice on the new words, and the ask finishes a moment after the run
        await expect.poll(() => desk.working).toBe(true);
        await drive();
        expect(said.asked).toHaveLength(2);
        expect(said.asked[1]).toContain("Cooking");
      },
      { pool: fakePool(Day), ...said.host },
    );
  });

  it("writes the edition as before when the pool holds fewer than ten stories, cannot be asked, or the person's Sparks are used", async () => {
    const said = chooser();
    const broken: PoolReader = {
      count: async () => {
        throw new Error("the pool is down");
      },
      candidates: async () => [],
    };
    for (const host of [{ pool: fakePool(Racing) }, { pool: broken, failed: () => undefined }, { pool: fakePool(Day), spendLimit: () => "week" as const }]) {
      await inWorld(
        { plan: PLAN },
        async ({ desk, store, drive }) => {
          await desk.request("open");
          await drive();
          expect(said.edition.length).toBeGreaterThan(0);
          expect((await titlesOf(store))[0]).toBe("Football headline 0");
        },
        { ...host, ...said.host },
      );
    }
    expect(said.asked).toHaveLength(0);
  });

  it("turns into the edition when the pool answers the count and then fails or comes back empty, and that run counts as an edition", async () => {
    const said = chooser();
    const slow: PoolReader = {
      count: async () => 40,
      candidates: async () => {
        throw new Error("the pool stopped answering");
      },
    };
    const hollow: PoolReader = { count: async () => 40, candidates: async () => [] };
    for (const pool of [slow, hollow]) {
      await inWorld(
        { plan: PLAN },
        async ({ desk, store, drive }) => {
          expect(await desk.request("open")).toMatchObject({ started: true });
          await drive();
          expect(said.edition.length).toBeGreaterThan(0);
          expect(await store.feed.state()).toMatchObject({ refreshesToday: 1 });
        },
        { pool, failed: () => undefined, ...said.host },
      );
    }
    expect(said.asked).toHaveLength(0);
  });

  it("tries a call that failed once more, in a larger room, and takes the second answer", async () => {
    const said = chooser((offered, _who, nth) => (nth === 1 ? "I could not decide" : offered.slice(0, 3)));
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, drive }) => {
        expect(await desk.request("open")).toMatchObject({ started: true });
        await drive();
        expect(said.asked).toHaveLength(2);
        expect(said.tokens[1]).toBeGreaterThan(said.tokens[0] ?? 0);
        expect(await store.feed.count()).toBe(3);
        expect(said.edition).toHaveLength(0);
      },
      { pool: fakePool(Day), ...said.host },
    );
  });

  it("puts a saved brief back when the call misses, twice, before the model writes the one-post edition", async () => {
    const said = chooser(() => "no choice");
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, drive, clock }) => {
        expect(await desk.setBrief("Cooking")).toMatchObject({ started: true });
        await drive();
        expect(said.edition).toHaveLength(0);
        for (let retry = 0; retry < 2; retry += 1) {
          clock.now += 16_000;
          await drive();
        }
        expect(said.asked).toHaveLength(6);
        expect(said.edition.length).toBeGreaterThan(0);
        expect(await store.feed.count()).toBeGreaterThan(0);
      },
      { pool: fakePool(Day), ...said.host },
    );
  });

  it("finishes a pull while the person has a long task running: the one call does not wait for their work", async () => {
    const said = chooser();
    await inWorld(
      { plan: PLAN },
      async ({ desk, store, drive }) => {
        expect(await desk.request("pull")).toMatchObject({ started: true });
        expect(desk.waitedOnPick).toBe(true);
        await drive();
        expect(await store.feed.count()).toBe(5);
        expect(said.edition).toHaveLength(0);
        expect(desk.working).toBe(false);
      },
      { pool: fakePool(Day), ...said.host, busy: () => true },
    );
  });

  it("still holds a model-written edition back while the person's work is going", async () => {
    const said = chooser();
    await inWorld(
      { plan: PLAN },
      async ({ desk, drive }) => {
        expect(await desk.request("open")).toMatchObject({ started: true });
        await drive();
        expect(said.edition).toHaveLength(0);
      },
      { pool: fakePool(Racing), ...said.host, busy: () => true },
    );
  });

  describe("pictures", () => {
    const withPictures = (): PoolCandidate[] => Day.map((each) => ({ ...each, image: `${SITE}/img/${each.cluster}.jpg` }));
    const booked = (storage: DurableObjectStorage): number =>
      ((storage.kv.get("feed.picturecost") as [number, number][] | undefined) ?? []).reduce((sum, [, usd]) => sum + usd, 0);

    it("makes no paid choice for a person over their Sparks, and gives one within them posts with a picture", async () => {
      for (const over of [false, true]) {
        const web = pictureWeb();
        const said = chooser();
        await inWorld(
          { plan: PLAN },
          async ({ desk, store, drive }) => {
            expect(await desk.request("open")).toMatchObject({ started: true });
            await drive();
            // over their Sparks the choice (a paid call) is not made at all: the run is the classic edition, which the model layer refuses them
            expect(said.asked).toHaveLength(over ? 0 : 1);
            if (!over) {
              expect(total(await picturesByTitle(store))).toBeGreaterThan(0);
              expect(imageRequests(web).length).toBeGreaterThan(0);
              expect(await store.feed.count()).toBe(5);
            }
          },
          { ...web.hosts, images: fakeImages(), pool: fakePool(withPictures()), ...said.host, ...(over ? { spendLimit: () => "day" as const } : {}) },
        );
      }
    });

    it("books every transform and thumbnail the choice paid for, to the day it was paid in", async () => {
      const images = fakeImages();
      const web = pictureWeb();
      const said = chooser();
      const { log, logged } = recorder();
      await inWorld(
        { plan: PLAN },
        async ({ desk, store, drive, storage }) => {
          expect(await desk.request("open")).toMatchObject({ started: true });
          await drive();
          expect(await store.feed.countMedia(0)).toBeGreaterThan(0);
          const fees = images.transforms.length + images.thumbnails.length;
          expect(fees).toBeGreaterThanOrEqual(await store.feed.countMedia(0));
          expect(booked(storage)).toBeCloseTo(fees * PICTURE_FEE_USD, 9);
          expect(logged.find((each) => each.event === "feed.pictured")?.fields.picture_usd).toBeCloseTo(fees * PICTURE_FEE_USD, 6);
        },
        { ...web.hosts, images, pool: fakePool(withPictures()), ...said.host, log },
      );
    });

    it("makes no picture once the last day's choices have paid ten cents for them, and a day later makes them again", async () => {
      const images = fakeImages();
      const web = pictureWeb();
      const said = chooser();
      const { log, reasons } = recorder();
      await inWorld(
        { plan: PLAN },
        async ({ desk, store, drive, storage, clock }) => {
          storage.kv.put("feed.picturecost", [[NOW - 3_600_000, 0.1]]);
          expect(await desk.request("open")).toMatchObject({ started: true });
          await drive();
          expect(await store.feed.countMedia(0)).toBe(0);
          expect(images.transforms).toHaveLength(0);
          expect(reasons()).toContain("budget");
          // the post itself is made: only its picture is held back
          expect((await store.feed.list({ limit: 20 })).length).toBeGreaterThan(0);
          clock.now += 25 * 3_600_000;
          expect(await desk.request("open")).toMatchObject({ started: true });
          await drive();
          expect(await store.feed.countMedia(0)).toBeGreaterThan(0);
        },
        { ...web.hosts, images, pool: fakePool(withPictures()), ...said.host, log },
      );
    });
  });

  it("keeps the edition's hour from the last start when no pool is bound, though that run kept nothing", async () => {
    await inWorld({ plan: PLAN }, async ({ desk, store, drive, clock }) => {
      await desk.request("open");
      await drive();
      const before = await store.feed.count();
      clock.now += 61 * 60_000;
      expect(await desk.request("open")).toMatchObject({ started: true });
      await drive();
      // every story of this run was one the person had: it kept nothing
      expect(await store.feed.count()).toBe(before);
      clock.now += 20 * 60_000;
      expect(await desk.request("open")).toMatchObject({ started: false, reason: "fresh" });
      clock.now += 41 * 60_000;
      expect(await desk.request("open")).toMatchObject({ started: true });
    });
  });
});
