// The person's feed on the wire (client protocol, rules 326 to 336): the page that fits a frame, then end to end in workerd on a dev user's own
// Durable Object. A device of minor 26 gets `feed` and `feed_brief` in its sync and after each change, pages the posts in, asks for an update,
// changes the brief, deletes a post and puts it back, each answered on its own connection after the telling; a device of minor 25 gets none.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { FeedMedia, FeedStore } from "@sylo/loop/feed-store";
import { decodeBase64url } from "@sylo/protocol/base64url";
import type { FeedPost } from "@sylo/protocol/client/feed";
import {
  FEED_MEDIA_A_MINUTE,
  FEED_MINOR,
  FEED_PAGE_BYTES,
  FEED_RATE_MINOR,
  FEED_VISUALS_MINOR,
  type FeedPageFrame,
  type FeedPostFrame,
  MAX_FEED_POSTS,
  PROTOCOL_MINOR,
  type ServerFrame,
} from "@sylo/protocol/client/frames";
import { utf8Length } from "@sylo/protocol/json";
import { describe, expect, it } from "vitest";
import { FeedWire, type FeedWireHost } from "./feed-wire.ts";
import { Allowance, NOTE_LISTS_A_MINUTE, NOTE_OPS_A_MINUTE } from "./notes.ts";
import { PlainStore } from "./plain-store.ts";
import { SealedStoreLocked } from "./sealed-store.ts";
import { syloStub } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";

const AT = Date.UTC(2026, 9, 20, 7, 0);
const ID = (n: number) => `01J9Z3K8M0Q5R7S2T4V6W8X${String(n).padStart(3, "0")}`;

function post(n: number, extra: Partial<FeedPost> = {}, words = 40): FeedPost {
  return {
    v: 2,
    id: ID(n),
    edition: { id: "e-2026-10-20-1", kind: "daily", localDate: "2026-10-20" },
    topic: { label: "Football", icon: "football" },
    title: `Headline ${n}`,
    body: `Example FC won ${"again ".repeat(words)}`.trim(),
    sources: [{ url: `https://example.com/story-${n}`, title: "Story", site: "example.com" }],
    media: [],
    why: { text: "I put this here because you follow football.", basis: [{ kind: "brief" }] },
    storyKey: `story-${n}`,
    urlKeys: [n.toString(16).padStart(32, "0")],
    createdAt: new Date(AT - n * 60_000).toISOString(),
    ...extra,
  };
}

describe("the page", () => {
  function hostOf(posts: readonly FeedPost[], sent: ServerFrame[]): FeedWireHost {
    const feed = {
      state: () => Promise.resolve(undefined),
      count: () => Promise.resolve(posts.length),
      get: (id: string) => Promise.resolve(posts.find((each) => each.id === id)),
      list: (page: { limit: number }) => Promise.resolve(posts.slice(0, page.limit)),
    } as unknown as FeedStore;
    return {
      feed,
      desk: {
        working: false,
        lastEnd: undefined,
        request: () => Promise.reject(new Error("unused")),
        setBrief: () => Promise.reject(new Error("unused")),
        remove: () => Promise.resolve("missing"),
        restore: () => Promise.resolve("missing"),
        move: () => Promise.resolve("missing"),
        rate: () => Promise.resolve("missing" as const),
      },
      marker: () => "store-a",
      storage: { kv: { get: () => undefined, put: () => undefined } } as unknown as Pick<DurableObjectStorage, "kv">,
      now: () => AT,
      ready: () => true,
      ops: new Allowance(NOTE_OPS_A_MINUTE),
      lists: new Allowance(NOTE_LISTS_A_MINUTE),
      serialize: (task) => task(),
      broadcast: (frame) => sent.push(frame),
      sendTo: (_socket, frame) => sent.push(frame),
      rekey: () => undefined,
      failed: (error) => {
        throw error;
      },
      log: () => undefined,
    };
  }

  it("holds at most 50 posts, and stops before a frame's worth: the next page goes on from the last post", async () => {
    const sent: ServerFrame[] = [];
    const many = Array.from({ length: 80 }, (_, index) => post(index + 1, {}, 5));
    await new FeedWire(hostOf(many, sent)).list({} as WebSocket, "list-1", undefined);
    const small = sent[0] as FeedPageFrame;
    expect(small.posts).toHaveLength(MAX_FEED_POSTS);
    expect(small.more).toBe(true);
    expect(small.store).toBe("store-a");
    const bulky = Array.from({ length: 30 }, (_, index) => post(index + 1, { body: "x".repeat(600), sources: [] }, 0)).map((each) => ({
      ...each,
      sources: [1, 2, 3].map((n) => ({ url: `https://example.com/${"a".repeat(1900)}${n}`, title: "t".repeat(190), site: "s".repeat(90) })),
    }));
    sent.length = 0;
    await new FeedWire(hostOf(bulky, sent)).list({} as WebSocket, "list-2", undefined);
    const page = sent[0] as FeedPageFrame;
    expect(page.posts.length).toBeGreaterThan(0);
    expect(page.posts.length).toBeLessThan(30);
    expect(page.more).toBe(true);
    expect(utf8Length(JSON.stringify(page))).toBeLessThan(FEED_PAGE_BYTES + 5_000);
  });

  it("logs for an update ask its trigger, whether it started, why it was held and when it would be taken, and for a brief the same, with no words of a post or the brief", async () => {
    const sent: ServerFrame[] = [];
    const lines: { event: string; fields: Record<string, unknown> }[] = [];
    const host = hostOf([], sent);
    const answers = [
      { started: false as const, reason: "fresh" as const, nextAt: AT + 40 * 60_000 },
      { started: true as const, kind: "refresh" as const },
      { started: false as const, reason: "capped" as const },
      { started: false as const, reason: "unchanged" as const },
    ];
    const wire = new FeedWire({
      ...host,
      log: (event, fields) => lines.push({ event, fields }),
      desk: {
        ...host.desk,
        request: () => Promise.resolve(answers.shift() ?? { started: false, reason: "unavailable" }),
        setBrief: () => Promise.resolve(answers.shift() ?? { started: false, reason: "unavailable" }),
      },
    });
    await wire.refresh({} as WebSocket, "o-1", "open");
    await wire.refresh({} as WebSocket, "o-2", "open");
    await wire.refresh({} as WebSocket, "p-1", "pull");
    await wire.setBrief({} as WebSocket, "b-1", "Secret words of a brief");
    const ops = lines.filter((line) => line.event === "feed.op").map((line) => line.fields);
    expect(ops).toEqual([
      { op: "refresh", outcome: "done", trigger: "open", started: false, why: "fresh", next_at_ms: AT + 40 * 60_000 },
      { op: "refresh", outcome: "done", trigger: "open", started: true },
      { op: "refresh", outcome: "done", trigger: "pull", started: false, why: "capped" },
      { op: "brief", outcome: "done", started: false, why: "unchanged" },
    ]);
    expect(JSON.stringify(lines)).not.toContain("Secret");
  });

  it("tells a locked feed nothing and answers a list with the code", async () => {
    const sent: ServerFrame[] = [];
    let locked = true;
    const host = hostOf([], sent);
    const wire = new FeedWire({ ...host, ready: () => !locked });
    expect(await wire.syncFrames()).toEqual([]);
    await wire.list({} as WebSocket, "list-1", undefined);
    expect(sent).toEqual([{ type: "feed_page", requestId: "list-1", posts: [], more: false, code: "no_keys" }]);
    locked = false;
    const reading = new FeedWire({ ...host, feed: { ...host.feed, count: () => Promise.reject(new SealedStoreLocked()) } as FeedStore });
    expect(await reading.syncFrames()).toEqual([]);
  });

  it("answers a picture busy, asking the devices for a session once, when the keys are missing or the store locks mid-request", async () => {
    const sent: ServerFrame[] = [];
    const host = hostOf([], sent);
    // biome-ignore lint/security/noSecrets: an id, which only looks random.
    const id = "01J9Z3K8M0Q5R7S2T4V6W8X0P1";
    let rekeyed = 0;
    // No keys at all: nothing is looked up.
    const lookups: string[] = [];
    const without = new FeedWire({
      ...host,
      ready: () => false,
      rekey: () => (rekeyed += 1),
      feed: { ...host.feed, mediaPost: (picture: string) => Promise.resolve(lookups.push(picture) && undefined) } as unknown as FeedStore,
    });
    await without.media({} as WebSocket, [id]);
    expect(sent).toEqual([{ type: "feed_media", id, busy: true }]);
    expect(lookups).toEqual([]);
    expect(rekeyed).toBe(1);
    // Keys at the start and a store that locks while the picture is looked up: busy, and the failure is not reported as a fault.
    sent.length = 0;
    const faults: unknown[] = [];
    const locking = new FeedWire({
      ...host,
      rekey: () => (rekeyed += 1),
      failed: (error) => faults.push(error),
      feed: { ...host.feed, mediaPost: () => Promise.reject(new SealedStoreLocked()) } as unknown as FeedStore,
    });
    await locking.media({} as WebSocket, [id]);
    expect(sent).toEqual([{ type: "feed_media", id, busy: true }]);
    expect(faults).toEqual([]);
    expect(rekeyed).toBe(2);
    // Any other failure is a fault, reported, and still answers busy.
    sent.length = 0;
    const broken = new FeedWire({
      ...host,
      failed: (error) => faults.push(error),
      feed: { ...host.feed, mediaPost: () => Promise.reject(new Error("disk")) } as unknown as FeedStore,
    });
    await broken.media({} as WebSocket, [id]);
    expect(sent).toEqual([{ type: "feed_media", id, busy: true }]);
    expect(faults).toHaveLength(1);
  });
});

describe("what a telling holds back", () => {
  function world() {
    const sent: ServerFrame[] = [];
    const kv = new Map<string, unknown>();
    const posts: FeedPost[] = [post(1)];
    const live = {
      brief: "Football",
      edited: true as boolean,
      ready: true as boolean,
      locked: false as boolean,
      working: false as boolean,
      end: undefined as { at: number; how: "posts" | "nothing" | "failed" } | undefined,
      began: undefined as string | undefined,
      bad: undefined as string | undefined,
    };
    const clock = { now: AT };
    const feed = {
      state: () =>
        Promise.resolve({
          brief: { text: live.brief, edited: live.edited, updatedAt: new Date(AT).toISOString() },
          ...(live.began === undefined ? {} : { lastStartedAt: live.began }),
        } as unknown as Awaited<ReturnType<FeedStore["state"]>>),
      count: () => Promise.resolve(posts.length),
      get: (id: string) => (live.locked ? Promise.reject(new SealedStoreLocked()) : Promise.resolve(posts.find((each) => each.id === id))),
      list: () => Promise.resolve(posts),
    } as unknown as FeedStore;
    const host: FeedWireHost = {
      feed,
      desk: {
        get working() {
          return live.working;
        },
        get lastEnd() {
          return live.end;
        },
        request: () => Promise.reject(new Error("unused")),
        setBrief: () => Promise.reject(new Error("unused")),
        remove: () => Promise.resolve("missing"),
        restore: () => Promise.resolve("missing"),
        move: () => Promise.resolve("missing"),
        rate: () => Promise.resolve("missing" as const),
      },
      marker: () => "store-a",
      storage: { kv: { get: (key: string) => kv.get(key), put: (key: string, value: unknown) => kv.set(key, value) } } as unknown as Pick<
        DurableObjectStorage,
        "kv"
      >,
      now: () => clock.now,
      ready: () => live.ready,
      ops: new Allowance(NOTE_OPS_A_MINUTE),
      lists: new Allowance(NOTE_LISTS_A_MINUTE),
      serialize: (task) => task(),
      broadcast: (frame) => sent.push(frame),
      sendTo: (_socket, frame) => sent.push(frame),
      rekey: () => undefined,
      failed: (error) => {
        throw error;
      },
      log: () => undefined,
    };
    return { wire: new FeedWire(host), host, sent, kv, live, posts, clock };
  }

  it("tells how the last update ended (feed_end) only while it is over and is still the last one that began", async () => {
    const { wire, live } = world();
    const marker = async () => (await wire.syncFrames()).find((frame) => frame.type === "feed");
    live.began = new Date(AT).toISOString();
    live.end = { at: AT, how: "failed" };
    expect(await marker()).toMatchObject({ lastAt: AT, generating: false, ended: "failed" });
    // one going is not over, whatever the last said
    live.working = true;
    expect(await marker()).not.toHaveProperty("ended");
    live.working = false;
    // an update that began since is not the one that was told: never an earlier end as the last one's
    live.began = new Date(AT + 60_000).toISOString();
    expect(await marker()).not.toHaveProperty("ended");
    live.end = undefined;
    expect(await marker()).not.toHaveProperty("ended");
  });

  it("tells the starting words as the person's own once a pick knew them, so the card that asks what they are into is not opened first, and their own words as they are", async () => {
    const { wire, kv, live } = world();
    live.edited = false;
    live.brief = "Useful global or local news and areas of interest for me";
    const brief = async () => (await wire.syncFrames()).find((frame) => frame.type === "feed_brief");
    expect(await brief()).toMatchObject({ brief: { text: live.brief, edited: false } });
    kv.set("feed.knows", true);
    expect(await brief()).toMatchObject({ brief: { text: live.brief, edited: true } });
    live.edited = true;
    live.brief = "More Formula 1";
    expect(await brief()).toMatchObject({ brief: { text: "More Formula 1", edited: true } });
  });

  it("is not made to forget a change by a device that says hello between the change and its telling", async () => {
    const { wire, sent, live } = world();
    await wire.tell();
    sent.length = 0;
    live.brief = "Football and F1";
    live.working = true;
    // A hello lands after the desk changed and before the telling ran: it must not take the others' baseline with it.
    expect((await wire.syncFrames()).map((frame) => frame.type)).toEqual(["feed", "feed_brief"]);
    await wire.tell();
    expect(sent.map((frame) => frame.type)).toEqual(["feed_brief", "feed"]);
    expect(sent[1]).toMatchObject({ generating: true });
  });

  it("moves the time of a change it could not tell, so a device that comes back lists for it", async () => {
    const { wire, sent, kv, live, clock } = world();
    live.ready = false;
    await wire.tell([ID(1)]);
    expect(sent).toEqual([]);
    expect(kv.get("feed.changed")).toBe(AT);
    live.ready = true;
    live.locked = true;
    clock.now += 1000;
    await wire.tell([ID(1)]);
    expect(kv.get("feed.changed")).toBe(AT + 1000);
    // A change that touched no post has no time of its own to keep.
    live.ready = false;
    clock.now += 1000;
    await wire.tell();
    expect(kv.get("feed.changed")).toBe(AT + 1000);
  });

  it("passes over a stored post the wire refuses, in a list and in a telling, and tells the rest", async () => {
    const { wire, sent, posts } = world();
    posts.push({ ...post(2), createdAt: "2026-10-20T07:00:00Z" });
    await wire.list({} as WebSocket, "list-1", undefined);
    expect((sent[0] as FeedPageFrame).posts.map((each) => each.title)).toEqual(["Headline 1"]);
    sent.length = 0;
    await wire.tell([ID(1), ID(2)]);
    expect(sent.filter((frame) => frame.type === "feed_post")).toHaveLength(1);
    expect(sent.some((frame) => frame.type === "feed")).toBe(true);
  });

  it("treats a key it lacks the epoch of like a locked store", async () => {
    const { host } = world();
    const refused = Object.assign(new Error("wrong recipient"), { code: "wrong_recipient" });
    const reading = new FeedWire({ ...host, feed: { state: () => Promise.reject(refused), count: () => Promise.resolve(0) } as unknown as FeedStore });
    expect(await reading.syncFrames()).toEqual([]);
  });
});

describe("on the wire", () => {
  async function joined(userId: string, minor = FEED_MINOR): Promise<{ readonly device: Device; readonly sync: ServerFrame[] }> {
    const device = await connect(userId);
    device.send({ type: "hello", minor, afterSeq: 0, client: "test/1.0" });
    return { device, sync: await device.drain() };
  }

  async function keep(userId: string, ...posts: FeedPost[]): Promise<void> {
    await runInDurableObject(syloStub(env, userId), async (_instance, state) => {
      const store = new PlainStore(state.storage, "local");
      for (const each of posts) {
        await store.feed.put(each);
      }
    });
  }

  async function keepMedia(userId: string, ...media: FeedMedia[]): Promise<void> {
    await runInDurableObject(syloStub(env, userId), async (_instance, state) => {
      const store = new PlainStore(state.storage, "local");
      for (const each of media) {
        await store.feed.putMedia(each);
      }
    });
  }

  const picture = (n: number, postN = 1, size = 3000): FeedMedia => {
    const bytes = new Uint8Array(size);
    bytes.set([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
    bytes.fill(n, 12);
    return { v: 1, id: `000000000000000000000000${String(n).padStart(2, "0")}`, post: ID(postN), type: "image/webp", bytes, at: new Date(AT).toISOString() };
  };

  it("syncs the marker and the brief to a device of minor 26, and nothing to one of 25", async () => {
    const userId = `feed-sync-${crypto.randomUUID()}`;
    const { sync } = await joined(userId);
    expect(sync.find((frame) => frame.type === "feed")).toMatchObject({ count: 0, changed: 0, generating: false });
    expect(sync.find((frame) => frame.type === "feed_brief")).toMatchObject({ brief: { edited: false } });
    const older = await joined(userId, FEED_MINOR - 1);
    expect(older.sync.some((frame) => frame.type.startsWith("feed"))).toBe(false);
  });

  it("lists the posts, newest first, and pages on from the last", async () => {
    const userId = `feed-list-${crypto.randomUUID()}`;
    await joined(userId);
    await keep(userId, post(1), post(2), post(3));
    const { device, sync } = await joined(userId);
    expect(sync.find((frame) => frame.type === "feed")).toMatchObject({ count: 3 });
    device.send({ type: "feed_list", requestId: "l-1" });
    const [first] = (await device.take(1)) as [FeedPageFrame];
    expect(first.posts.map((each) => each.title)).toEqual(["Headline 1", "Headline 2", "Headline 3"]);
    expect(first.posts[0]).not.toHaveProperty("urlKeys");
    expect(first.posts[0]).not.toHaveProperty("storyKey");
    device.send({ type: "feed_list", requestId: "l-2", before: { at: Date.parse(post(2).createdAt), post: ID(2) } });
    const [second] = (await device.take(1)) as [FeedPageFrame];
    expect(second.posts.map((each) => each.title)).toEqual(["Headline 3"]);
  });

  it("deletes and puts back a post: every device is told before the answer, and each op is done once", async () => {
    const userId = `feed-delete-${crypto.randomUUID()}`;
    await joined(userId);
    await keep(userId, post(1), post(2));
    const mine = await joined(userId);
    const other = await joined(userId);
    mine.device.send({ type: "feed_delete", opId: "d-1", post: ID(1) });
    // The first telling since the object woke also tells the brief: only a telling knows what every connection holds.
    const told = await mine.device.take(4);
    expect(told.map((frame) => frame.type)).toEqual(["feed_post", "feed_brief", "feed", "feed_result"]);
    expect((told[0] as FeedPostFrame).post).toEqual({ id: ID(1), deletedAt: expect.any(String) });
    expect(told[2]).toMatchObject({ count: 1, after: expect.any(Number) });
    expect(told[3]).toEqual({ type: "feed_result", opId: "d-1", outcome: "done" });
    expect((await other.device.take(3)).map((frame) => frame.type)).toEqual(["feed_post", "feed_brief", "feed"]);
    // Done once: deleted again it is done, and nothing is told.
    mine.device.send({ type: "feed_delete", opId: "d-2", post: ID(1) }, { type: "feed_delete", opId: "d-3", post: ID(9) });
    expect(await mine.device.take(2)).toEqual([
      { type: "feed_result", opId: "d-2", outcome: "done" },
      { type: "feed_result", opId: "d-3", outcome: "refused", code: "not_found" },
    ]);
    mine.device.send({ type: "feed_restore", opId: "r-1", post: ID(1) });
    const back = await mine.device.take(3);
    expect(back.map((frame) => frame.type)).toEqual(["feed_post", "feed", "feed_result"]);
    expect((back[0] as FeedPostFrame).post).toMatchObject({ id: ID(1), title: "Headline 1" });
    mine.device.send({ type: "feed_restore", opId: "r-2", post: ID(1) });
    expect(await mine.device.take(1)).toEqual([{ type: "feed_result", opId: "r-2", outcome: "done" }]);
  });

  it("changes the brief for every device and says an update can't start where no model is configured", async () => {
    const userId = `feed-brief-${crypto.randomUUID()}`;
    const { device } = await joined(userId);
    device.send({ type: "feed_brief_set", opId: "b-1", text: "  More Formula 1, less crypto  " });
    const frames = await device.take(3);
    expect(frames.map((frame) => frame.type)).toEqual(["feed_brief", "feed", "feed_result"]);
    expect(frames[0]).toMatchObject({ type: "feed_brief", brief: { text: "More Formula 1, less crypto", edited: true } });
    expect(frames[2]).toEqual({ type: "feed_result", opId: "b-1", outcome: "done", started: false, why: "unavailable" });
    device.send({ type: "feed_brief_set", opId: "b-2", text: "More Formula 1, less crypto" });
    expect(await device.take(1)).toEqual([{ type: "feed_result", opId: "b-2", outcome: "done", started: false, why: "unchanged" }]);
    device.send({ type: "feed_refresh", opId: "u-1", trigger: "pull" });
    expect(await device.take(1)).toEqual([{ type: "feed_result", opId: "u-1", outcome: "done", started: false, why: "unavailable" }]);
  });

  it("moves a post for every device: both posts that swapped are told before the answer, a legacy connection keeps its order, and nothing moves twice", async () => {
    const userId = `feed-move-${crypto.randomUUID()}`;
    await joined(userId);
    await keep(userId, post(1), post(2), post(3));
    const mine = await joined(userId, FEED_VISUALS_MINOR);
    const other = await joined(userId, FEED_VISUALS_MINOR);
    const legacy = await joined(userId, FEED_VISUALS_MINOR - 1);
    mine.device.send({ type: "feed_move", opId: "m-1", post: ID(1), how: "down" });
    const told = await mine.device.take(5);
    expect(told.map((frame) => frame.type)).toEqual(["feed_post", "feed_post", "feed_brief", "feed", "feed_result"]);
    const moved = told.slice(0, 2).map((frame) => (frame as FeedPostFrame).post);
    expect(moved.map((each) => each.id)).toEqual([ID(1), ID(2)]);
    // The two traded places, and only a moved post carries one.
    expect(moved[0]).toMatchObject({ place: Date.parse(post(2).createdAt) });
    expect(moved[1]).toMatchObject({ place: Date.parse(post(1).createdAt) });
    expect(told[4]).toEqual({ type: "feed_result", opId: "m-1", outcome: "done" });
    expect((await other.device.take(4)).map((frame) => frame.type)).toEqual(["feed_post", "feed_post", "feed_brief", "feed"]);
    const legacyTold = await legacy.device.take(4);
    // A connection before places is told the same posts without a place, and lists them in the order it knows.
    expect((legacyTold[0] as FeedPostFrame).post).not.toHaveProperty("place");
    mine.device.send({ type: "feed_list", requestId: "l-1" });
    const [page] = (await mine.device.take(1)) as [FeedPageFrame];
    expect(page.posts.map((each) => each.id)).toEqual([ID(2), ID(1), ID(3)]);
    legacy.device.send({ type: "feed_list", requestId: "l-2" });
    const [old] = (await legacy.device.take(1)) as [FeedPageFrame];
    expect(old.posts.map((each) => each.id)).toEqual([ID(1), ID(2), ID(3)]);
    // Already there: done, nothing told. Not kept: not_found.
    mine.device.send(
      { type: "feed_move", opId: "m-2", post: ID(3), how: "down" },
      { type: "feed_move", opId: "m-3", post: ID(2), how: "top" },
      { type: "feed_move", opId: "m-4", post: ID(9), how: "up" },
    );
    expect(await mine.device.take(3)).toEqual([
      { type: "feed_result", opId: "m-2", outcome: "done" },
      { type: "feed_result", opId: "m-3", outcome: "done" },
      { type: "feed_result", opId: "m-4", outcome: "refused", code: "not_found" },
    ]);
    mine.device.send({ type: "feed_move", opId: "m-5", post: ID(3), how: "top" });
    const topped = await mine.device.take(3);
    expect(topped.map((frame) => frame.type)).toEqual(["feed_post", "feed", "feed_result"]);
    expect((topped[0] as FeedPostFrame).post).toMatchObject({ id: ID(3), place: expect.any(Number) });
  });

  it("does not take feed_move on a connection before it was added", async () => {
    const userId = `feed-move-old-${crypto.randomUUID()}`;
    const { device } = await joined(userId, FEED_VISUALS_MINOR - 1);
    device.send({ type: "feed_move", opId: "m-1", post: ID(1), how: "up" }, { type: "feed_media_get", ids: [ID(1)] });
    expect(await device.take(2)).toEqual([
      { type: "error", code: "unknown_frame", version: expect.any(String) },
      { type: "error", code: "unknown_frame", version: expect.any(String) },
    ]);
  });

  it("takes a thumbs up or down from a connection that speaks the minor that added it, and refuses it from one below", async () => {
    const userId = `feed-rate-${crypto.randomUUID()}`;
    await joined(userId);
    await keep(
      userId,
      post(1),
      post(2),
      post(3, { edition: { id: "a-2026-10-20-3", kind: "asked", localDate: "2026-10-20" }, sources: [], urlKeys: [], storyKey: "asked" }),
    );
    const older = await joined(userId, FEED_RATE_MINOR - 1);
    older.device.send({ type: "feed_rate", opId: "r-0", post: ID(1), rating: "up" });
    expect(await older.device.take(1)).toEqual([{ type: "error", code: "unknown_frame", version: expect.any(String) }]);
    // the edge speaks the minor that added thumbs: a connection asking for more is told it, and the thumbs are taken
    const { device, sync } = await joined(userId, PROTOCOL_MINOR + 3);
    expect(sync).toContainEqual(expect.objectContaining({ type: "welcome", minor: PROTOCOL_MINOR }));
    device.send({ type: "feed_rate", opId: "r-1", post: ID(1), rating: "up" });
    // a thumbs up is told as the post now stands, lit, to every device; the answer follows the telling
    const lit = await device.drain();
    expect(lit.map((frame) => frame.type)).toEqual(["feed_post", "feed_brief", "feed", "feed_result"]);
    expect((lit[0] as FeedPostFrame).post).toMatchObject({ id: ID(1), rating: "up" });
    expect(lit[3]).toEqual({ type: "feed_result", opId: "r-1", outcome: "done" });
    // a device below the minor is told the post as it knew it, and a device that lists after reads it lit (a relaunch)
    const oldTold = await older.device.drain();
    expect((oldTold[0] as FeedPostFrame).post).toMatchObject({ id: ID(1) });
    expect((oldTold[0] as FeedPostFrame).post).not.toHaveProperty("rating");
    device.send({ type: "feed_list", requestId: "l-0" });
    const [first] = (await device.take(1)) as [FeedPageFrame];
    expect(first.posts.map((each) => [each.id, each.rating])).toEqual([
      [ID(1), "up"],
      [ID(2), undefined],
      [ID(3), undefined],
    ]);
    older.device.send({ type: "feed_list", requestId: "l-old" });
    const [oldPage] = (await older.device.take(1)) as [FeedPageFrame];
    expect(oldPage.posts[0]).not.toHaveProperty("rating");
    // sent again it is done and told to no one; taken back it is told unlit
    device.send({ type: "feed_rate", opId: "r-1b", post: ID(1), rating: "up" });
    expect(await device.drain()).toEqual([{ type: "feed_result", opId: "r-1b", outcome: "done" }]);
    device.send({ type: "feed_rate", opId: "r-1c", post: ID(1), rating: "none" });
    const unlit = await device.drain();
    expect(unlit.map((frame) => frame.type)).toEqual(["feed_post", "feed", "feed_result"]);
    expect((unlit[0] as FeedPostFrame).post).not.toHaveProperty("rating");
    device.send({ type: "feed_rate", opId: "r-1d", post: ID(1), rating: "up" });
    await device.drain();
    device.send({ type: "feed_rate", opId: "r-2", post: ID(9), rating: "up" });
    expect(await device.take(1)).toEqual([{ type: "feed_result", opId: "r-2", outcome: "refused", code: "not_found" }]);
    // a post that is not news takes no thumbs up
    device.send({ type: "feed_rate", opId: "r-4", post: ID(3), rating: "up" });
    expect(await device.take(1)).toEqual([{ type: "feed_result", opId: "r-4", outcome: "refused", code: "refused" }]);
    device.send({ type: "feed_rate", opId: "r-3", post: ID(2), rating: "down" });
    const down = await device.drain();
    expect(down.at(-1)).toEqual({ type: "feed_result", opId: "r-3", outcome: "done" });
    device.send({ type: "feed_list", requestId: "l-1" });
    const [page] = (await device.take(1)) as [FeedPageFrame];
    expect(page.posts.map((each) => each.id)).toEqual([ID(1), ID(3)]);
  });

  it("writes a post with pictures and a newer icon down for a connection before them", async () => {
    const userId = `feed-down-${crypto.randomUUID()}`;
    await joined(userId);
    await keep(
      userId,
      post(1, {
        topic: { label: "Space", icon: "rocket" },
        media: [{ id: picture(1).id, source: 0, w: 1080, h: 720, alt: "Headline 1, example.com" }],
      }),
    );
    const { device } = await joined(userId, FEED_VISUALS_MINOR);
    device.send({ type: "feed_list", requestId: "l-1" });
    const [page] = (await device.take(1)) as [FeedPageFrame];
    expect(page.posts[0]).toMatchObject({ topic: { icon: "rocket" }, media: [{ id: picture(1).id, w: 1080 }] });
    const old = await joined(userId, FEED_MINOR);
    old.device.send({ type: "feed_list", requestId: "l-2" });
    const [down] = (await old.device.take(1)) as [FeedPageFrame];
    expect(down.posts[0]).toMatchObject({ topic: { label: "Space", icon: "space" }, media: [] });
    expect(down.posts[0]).not.toHaveProperty("card");
  });

  it("gives a picture's bytes for a post that is kept, says gone for any other, and answers every id", async () => {
    const userId = `feed-media-${crypto.randomUUID()}`;
    await joined(userId);
    await keep(userId, post(1), post(2));
    await keepMedia(userId, picture(1, 1), picture(2, 2), picture(3, 9));
    const { device } = await joined(userId, FEED_VISUALS_MINOR);
    device.send({ type: "feed_media_get", ids: [picture(1).id, picture(3).id, ID(7)] });
    const [kept, orphan, none] = (await device.take(3)) as [ServerFrame, ServerFrame, ServerFrame];
    expect(kept).toMatchObject({ type: "feed_media", id: picture(1).id, mime: "image/webp" });
    expect(decodeBase64url((kept as { data: string }).data)).toEqual(picture(1).bytes);
    // A picture whose post is not kept, and an id nothing holds, are gone alike.
    expect(orphan).toEqual({ type: "feed_media", id: picture(3).id, gone: true });
    expect(none).toEqual({ type: "feed_media", id: ID(7), gone: true });
    device.send({ type: "feed_delete", opId: "d-1", post: ID(2) });
    await device.take(4);
    device.send({ type: "feed_media_get", ids: [picture(2).id] });
    expect(await device.take(1)).toEqual([{ type: "feed_media", id: picture(2).id, gone: true }]);
  });

  it("gives at most 120 pictures a minute to a connection, and says busy to the rest", async () => {
    const userId = `feed-media-rate-${crypto.randomUUID()}`;
    await joined(userId);
    await keep(userId, post(1));
    await keepMedia(userId, picture(1, 1, 200));
    const { device } = await joined(userId, FEED_VISUALS_MINOR);
    const asked = FEED_MEDIA_A_MINUTE + 8;
    for (let sent = 0; sent < asked; sent += 8) {
      device.send({ type: "feed_media_get", ids: Array.from({ length: 8 }, (_, index) => ID(100 + ((sent + index) % 8))) });
    }
    const answers = (await device.take(asked)) as { type: string; busy?: true; gone?: true; data?: string }[];
    expect(answers.filter((each) => each.busy === true)).toHaveLength(8);
    expect(answers.slice(0, FEED_MEDIA_A_MINUTE).every((each) => each.busy === undefined)).toBe(true);
  });
});
