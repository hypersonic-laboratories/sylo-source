// The person's feed on the clients' shared side (client protocol, rules 326 to 336): what a session sends for a screen that lists the feed
// and for the four ops, what it holds of every frame your Sylo sends, and what it does across connections, keys and older Sylos.
import { describe, expect, it } from "vitest";
import { decodeClientFrame, encodeServerFrame } from "./codec.ts";
import type { FeedWirePost } from "./feed.ts";
import { type ClientFrame, FEED_MINOR, FEED_RATE_MINOR, FEED_VISUALS_MINOR, PROTOCOL_MINOR, type ServerFrame } from "./frames.ts";
import { ChatSession, SESSION_MINOR, type Step } from "./session.ts";

const AT = Date.UTC(2026, 9, 16, 12, 0, 0);

function session(): ChatSession {
  let next = 0;
  return new ChatSession({
    afterSeq: 0,
    now: () => AT,
    newId: () => {
      next += 1;
      return `id-${next}`;
    },
  });
}

function sent(step: Step): ClientFrame[] {
  return step.frames.flatMap((wire) => {
    const decoded = decodeClientFrame(wire);
    if (!decoded.ok) {
      throw new Error(`the client wrote a frame the server would refuse: ${decoded.code}`);
    }
    return decoded.frame.type === "ping" ? [] : [decoded.frame];
  });
}

function hear(chat: ChatSession, ...frames: ServerFrame[]): Step {
  const steps = frames.map((frame) => chat.received(encodeServerFrame(frame)));
  return { frames: steps.flatMap((step) => step.frames), events: steps.flatMap((step) => step.events), shouldReconnect: false };
}

const ID_A = "01HZZZZZZZZZZZZZZZZZZZZZZA";
const ID_B = "01HZZZZZZZZZZZZZZZZZZZZZZB";
const ID_C = "01HZZZZZZZZZZZZZZZZZZZZZZC";

/** A post written at `minute` past noon. */
function post(id: string, minute: number, title = "A headline"): FeedWirePost {
  return {
    id,
    edition: { id: "edition-1", kind: "daily", localDate: "2026-10-16" },
    topic: { label: "Science", icon: "science" },
    title,
    body: "Two plain sentences. Nothing more.",
    sources: [{ url: "https://example.com/a", title: "A page", site: "example.com" }],
    media: [],
    why: { text: "You asked about this.", basis: [{ kind: "brief" }] },
    createdAt: new Date(Date.UTC(2026, 9, 16, 12, minute, 0)).toISOString(),
  };
}

const feedSync = (changed: number, store = "store-a", count = 2): Extract<ServerFrame, { type: "feed" }> => ({
  type: "feed",
  store,
  count,
  changed,
  generating: false,
});
const CHANGED_1 = Date.UTC(2026, 9, 16, 12, 10);
const CHANGED_2 = Date.UTC(2026, 9, 16, 12, 20);

function onMinor(minor: number, chat = session(), ...sync: ServerFrame[]): ChatSession {
  chat.connected();
  hear(chat, { type: "welcome", minor, latestSeq: 0, serverMinor: Math.max(minor, 10) }, { type: "presence", state: "idle", since: AT }, ...sync, {
    type: "pong",
  });
  return chat;
}

describe("the person's feed on a session", () => {
  it("speaks the minor that added the feed or a later one, and takes the feed only on a connection of it", () => {
    expect(SESSION_MINOR).toBeGreaterThanOrEqual(FEED_MINOR);
    const chat = session();
    expect(chat.takesFeed).toBe(false);
    expect(onMinor(FEED_MINOR, chat).takesFeed).toBe(true);
    chat.disconnected();
    expect(chat.takesFeed).toBe(false);
    expect(onMinor(FEED_MINOR - 1).takesFeed).toBe(false);
  });

  it("lists the newest posts when a screen asks, takes the page asked for, and asks for the next after the last one held", () => {
    const chat = onMinor(FEED_MINOR, session(), feedSync(CHANGED_1));
    expect(chat.feed.status).toBe("idle");
    expect(sent(chat.listFeed())).toEqual([{ type: "feed_list", requestId: "id-1" }]);
    expect(chat.feed.status).toBe("loading");
    // a page answering another request is dropped
    hear(chat, { type: "feed_page", requestId: "other", posts: [post(ID_A, 5)], more: false, store: "store-a" });
    expect(chat.feed.posts).toEqual([]);
    const events = hear(chat, { type: "feed_page", requestId: "id-1", posts: [post(ID_B, 8), post(ID_A, 5)], more: true, store: "store-a" }).events;
    expect(events).toContainEqual({ kind: "feed" });
    expect(chat.feed.status).toBe("ready");
    expect(chat.feed.posts.map((each) => each.id)).toEqual([ID_B, ID_A]);
    expect(chat.feed.more).toBe(true);
    const next = sent(chat.moreFeed());
    expect(next).toEqual([{ type: "feed_list", requestId: "id-2", before: { at: Date.parse(post(ID_A, 5).createdAt), post: ID_A } }]);
    expect(chat.feed.loadingMore).toBe(true);
    hear(chat, { type: "feed_page", requestId: "id-2", posts: [post(ID_C, 2)], more: false, store: "store-a" });
    expect(chat.feed.posts.map((each) => each.id)).toEqual([ID_B, ID_A, ID_C]);
    expect(chat.feed.more).toBe(false);
  });

  it("holds a post told of in its place, replaces one of the same id, and takes out one that was deleted", () => {
    const chat = onMinor(FEED_MINOR, session(), feedSync(CHANGED_1));
    chat.listFeed();
    hear(chat, { type: "feed_page", requestId: "id-1", posts: [post(ID_A, 5)], more: false, store: "store-a" });
    hear(chat, { type: "feed_post", post: post(ID_B, 9) });
    expect(chat.feed.posts.map((each) => each.id)).toEqual([ID_B, ID_A]);
    hear(chat, { type: "feed_post", post: post(ID_B, 9, "Changed") });
    expect(chat.feed.posts.map((each) => each.title)).toEqual(["Changed", "A headline"]);
    hear(chat, { type: "feed_post", post: { id: ID_B, deletedAt: "2026-10-16T12:30:00.000Z" } });
    expect(chat.feed.posts.map((each) => each.id)).toEqual([ID_A]);
    // put back
    hear(chat, { type: "feed_post", post: post(ID_B, 9) });
    expect(chat.feed.posts.map((each) => each.id)).toEqual([ID_B, ID_A]);
  });

  it("lists again when a post was told while the list was on its way, so a page read before it never drops it", () => {
    const chat = onMinor(FEED_MINOR, session(), feedSync(CHANGED_1));
    expect(sent(chat.listFeed())).toEqual([{ type: "feed_list", requestId: "id-1" }]);
    // The edition is being written as the Feed opens: its second post is told, with the marker that follows it, before the page that was read without it.
    hear(chat, { type: "feed_post", post: post(ID_B, 9) });
    hear(chat, { ...feedSync(CHANGED_2, "store-a", 2), after: CHANGED_1 });
    const asked = sent(hear(chat, { type: "feed_page", requestId: "id-1", posts: [post(ID_A, 5)], more: false, store: "store-a" }));
    expect(asked).toEqual([{ type: "feed_list", requestId: "id-2" }]);
    expect(chat.feed.status).toBe("stale");
    // What it held meanwhile stays on screen, and the list that answers has both.
    expect(chat.feed.posts.map((each) => each.id)).toEqual([ID_A]);
    expect(sent(hear(chat, { type: "feed_page", requestId: "id-2", posts: [post(ID_B, 9), post(ID_A, 5)], more: false, store: "store-a" }))).toEqual([]);
    expect(chat.feed.posts.map((each) => each.id)).toEqual([ID_B, ID_A]);
    expect(chat.feed.status).toBe("ready");
  });

  it("asks nothing more when nothing was told while the list was on its way", () => {
    const chat = onMinor(FEED_MINOR, session(), feedSync(CHANGED_1));
    chat.listFeed();
    expect(sent(hear(chat, { type: "feed_page", requestId: "id-1", posts: [post(ID_A, 5)], more: false, store: "store-a" }))).toEqual([]);
    hear(chat, { type: "feed_post", post: post(ID_B, 9) });
    expect(chat.feed.posts.map((each) => each.id)).toEqual([ID_B, ID_A]);
  });

  it("leaves a post that sorts after the last one held for its page while more are left", () => {
    const chat = onMinor(FEED_MINOR, session(), feedSync(CHANGED_1));
    chat.listFeed();
    hear(chat, { type: "feed_page", requestId: "id-1", posts: [post(ID_B, 8)], more: true, store: "store-a" });
    const told = hear(chat, { type: "feed_post", post: post(ID_A, 3) });
    expect(chat.feed.posts.map((each) => each.id)).toEqual([ID_B]);
    expect(told.events).toEqual([]);
  });

  it("lists again when your Sylo says a change was missed, and drops all it held for another store", () => {
    const chat = onMinor(FEED_MINOR, session(), feedSync(CHANGED_1));
    chat.listFeed();
    hear(chat, { type: "feed_page", requestId: "id-1", posts: [post(ID_A, 5)], more: false, store: "store-a" });
    // a change it read: nothing to list
    expect(sent(hear(chat, { ...feedSync(CHANGED_2), after: CHANGED_1 }))).toEqual([]);
    // a change it did not read
    expect(sent(hear(chat, feedSync(Date.UTC(2026, 9, 16, 12, 40))))).toEqual([{ type: "feed_list", requestId: "id-2" }]);
    hear(chat, { type: "feed_page", requestId: "id-2", posts: [post(ID_A, 5)], more: false, store: "store-a" });
    // another store
    const again = sent(hear(chat, feedSync(Date.UTC(2026, 9, 16, 12, 50), "store-b")));
    expect(chat.feed.posts).toEqual([]);
    expect(again).toEqual([{ type: "feed_list", requestId: "id-3" }]);
  });

  it("keeps the brief and whether an update is going, as your Sylo last said them", () => {
    const chat = onMinor(FEED_MINOR, session(), feedSync(CHANGED_1));
    expect(chat.feed.brief).toBeUndefined();
    hear(
      chat,
      { type: "feed_brief", brief: { text: "Football and bread", edited: true, at: "2026-10-16T12:10:00.000Z" } },
      { ...feedSync(CHANGED_1), generating: true, lastAt: CHANGED_1 },
    );
    expect(chat.feed.brief).toEqual({ text: "Football and bread", edited: true, at: "2026-10-16T12:10:00.000Z" });
    expect(chat.feed.generating).toBe(true);
    expect(chat.feed.lastAt).toBe(CHANGED_1);
  });

  it("sends each op once, tells its answer once, and drops an answer to an op it did not send", () => {
    const chat = onMinor(FEED_MINOR, session(), feedSync(CHANGED_1));
    expect(sent(chat.refreshFeed("op-1", "pull"))).toEqual([{ type: "feed_refresh", opId: "op-1", trigger: "pull" }]);
    expect(chat.feed.ops.has("op-1")).toBe(true);
    expect(sent(chat.setFeedBrief("op-2", "More F1"))).toEqual([{ type: "feed_brief_set", opId: "op-2", text: "More F1" }]);
    expect(sent(chat.deleteFeedPost("op-3", ID_A))).toEqual([{ type: "feed_delete", opId: "op-3", post: ID_A }]);
    expect(sent(chat.restoreFeedPost("op-4", ID_A))).toEqual([{ type: "feed_restore", opId: "op-4", post: ID_A }]);
    // the same op id again sends nothing
    expect(sent(chat.refreshFeed("op-1", "pull"))).toEqual([]);
    const result = hear(chat, { type: "feed_result", opId: "op-1", outcome: "done", started: false, why: "too_soon", nextAt: CHANGED_2 });
    expect(result.events).toContainEqual({ kind: "feed_result", opId: "op-1", outcome: "done", started: false, why: "too_soon", nextAt: CHANGED_2 });
    expect(chat.feed.ops.has("op-1")).toBe(false);
    expect(hear(chat, { type: "feed_result", opId: "op-1", outcome: "done", started: true }).events).toEqual([]);
    expect(hear(chat, { type: "feed_result", opId: "elsewhere", outcome: "done" }).events).toEqual([]);
    const refused = hear(chat, { type: "feed_result", opId: "op-3", outcome: "refused", code: "not_found" });
    expect(refused.events).toContainEqual({ kind: "feed_result", opId: "op-3", outcome: "refused", code: "not_found" });
  });

  it("refuses a brief with no words in it before it is sent, and says offline or unsupported where it can't ask", () => {
    const chat = onMinor(FEED_MINOR, session(), feedSync(CHANGED_1));
    const step = chat.setFeedBrief("op-1", "   ");
    expect(sent(step)).toEqual([]);
    expect(step.events).toContainEqual({ kind: "feed_result", opId: "op-1", outcome: "refused", code: "malformed" });
    expect(chat.feed.ops.size).toBe(0);
    chat.disconnected();
    expect(chat.refreshFeed("op-2", "open").events).toContainEqual({ kind: "feed_result", opId: "op-2", outcome: "offline" });
    const old = onMinor(FEED_MINOR - 1);
    expect(old.refreshFeed("op-3", "open").events).toContainEqual({ kind: "feed_result", opId: "op-3", outcome: "unsupported" });
    expect(old.listFeed().frames).toEqual([]);
    expect(old.feed.status).toBe("unavailable");
  });

  it("tells an op that was not answered offline when its connection closes, and sends it no more", () => {
    const chat = onMinor(FEED_MINOR, session(), feedSync(CHANGED_1));
    chat.deleteFeedPost("op-1", ID_A);
    const closed = chat.disconnected();
    expect(closed.events).toContainEqual({ kind: "feed_result", opId: "op-1", outcome: "offline" });
    chat.connected();
    const welcomed = hear(chat, { type: "welcome", minor: FEED_MINOR, latestSeq: 0, serverMinor: FEED_MINOR });
    expect(sent(welcomed)).toEqual([]);
  });

  it("asks for a list it was refused for want of keys again when your Sylo wakes, and one refused as busy only when a screen asks", () => {
    const chat = onMinor(FEED_MINOR, session(), feedSync(CHANGED_1));
    chat.listFeed();
    hear(chat, { type: "feed_page", requestId: "id-1", posts: [], more: false, code: "no_keys" });
    expect(chat.feed.status).toBe("locked");
    // its marker, once a device has brought keys, is the cue to list again
    expect(sent(hear(chat, feedSync(CHANGED_2)))).toEqual([{ type: "feed_list", requestId: "id-2" }]);
    hear(chat, { type: "feed_page", requestId: "id-2", posts: [], more: false, code: "busy" });
    expect(chat.feed.status).toBe("busy");
    // busy is not retried by a marker, only by a screen that asks
    expect(sent(hear(chat, feedSync(CHANGED_2 + 1)))).toEqual([]);
    expect(sent(chat.listFeed())).toEqual([{ type: "feed_list", requestId: "id-3" }]);
  });
});

describe("the feed's order, moves and pictures on a session", () => {
  it("is in the protocol's minor, and offered by the session, as the app draws pictures and moves", () => {
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(FEED_VISUALS_MINOR);
    expect(SESSION_MINOR).toBeGreaterThanOrEqual(FEED_VISUALS_MINOR);
  });

  it("puts a post the person moved in its place, by place and then id, and pages on from its place", () => {
    const chat = onMinor(FEED_VISUALS_MINOR, session(), feedSync(CHANGED_1));
    chat.listFeed();
    hear(chat, { type: "feed_page", requestId: "id-1", posts: [post(ID_C, 9), post(ID_B, 8)], more: true, store: "store-a" });
    // The older post is moved above: its place is past the newest's createdAt.
    const moved = { ...post(ID_B, 8), place: Date.parse(post(ID_C, 9).createdAt) + 1 };
    hear(chat, { type: "feed_post", post: moved });
    expect(chat.feed.posts.map((each) => each.id)).toEqual([ID_B, ID_C]);
    // The next page goes on from the last post held, by its place, which is its createdAt for a post nobody moved.
    expect(sent(chat.moreFeed())).toEqual([{ type: "feed_list", requestId: "id-2", before: { at: Date.parse(post(ID_C, 9).createdAt), post: ID_C } }]);
    hear(chat, { type: "feed_page", requestId: "id-2", posts: [post(ID_A, 5)], more: false, store: "store-a" });
    expect(chat.feed.posts.map((each) => each.id)).toEqual([ID_B, ID_C, ID_A]);
    // Moved below the last post held, with no more to list, it goes last.
    const last = { ...post(ID_B, 8), place: Date.parse(post(ID_A, 5).createdAt) - 1 };
    hear(chat, { type: "feed_post", post: last });
    expect(chat.feed.posts.map((each) => each.id)).toEqual([ID_C, ID_A, ID_B]);
  });

  it("names a cursor by createdAt on a connection before places, as it always did", () => {
    const chat = onMinor(FEED_MINOR, session(), feedSync(CHANGED_1));
    chat.listFeed();
    hear(chat, { type: "feed_page", requestId: "id-1", posts: [post(ID_B, 8)], more: true, store: "store-a" });
    expect(sent(chat.moreFeed())).toEqual([{ type: "feed_list", requestId: "id-2", before: { at: Date.parse(post(ID_B, 8).createdAt), post: ID_B } }]);
  });

  it("sends a move once, says unsupported where it can't, and tells its answer", () => {
    const chat = onMinor(FEED_VISUALS_MINOR, session(), feedSync(CHANGED_1));
    expect(sent(chat.moveFeedPost("op-1", ID_A, "up"))).toEqual([{ type: "feed_move", opId: "op-1", post: ID_A, how: "up" }]);
    expect(chat.feed.ops.has("op-1")).toBe(true);
    // A move is relative, so the same op id again sends nothing.
    expect(sent(chat.moveFeedPost("op-1", ID_A, "up"))).toEqual([]);
    const done = hear(chat, { type: "feed_result", opId: "op-1", outcome: "done" });
    expect(done.events).toContainEqual({ kind: "feed_result", opId: "op-1", outcome: "done" });
    for (const how of ["down", "top"] as const) {
      expect(sent(chat.moveFeedPost(`op-${how}`, ID_B, how))).toEqual([{ type: "feed_move", opId: `op-${how}`, post: ID_B, how }]);
    }
    const old = onMinor(FEED_VISUALS_MINOR - 1, session(), feedSync(CHANGED_1));
    const step = old.moveFeedPost("op-2", ID_A, "top");
    expect(sent(step)).toEqual([]);
    expect(step.events).toContainEqual({ kind: "feed_result", opId: "op-2", outcome: "unsupported" });
    chat.disconnected();
    expect(chat.moveFeedPost("op-3", ID_A, "up").events).toContainEqual({ kind: "feed_result", opId: "op-3", outcome: "offline" });
  });

  it("sends a thumb only where it is taken, says unsupported below it, and tells its answer", () => {
    const chat = onMinor(FEED_RATE_MINOR, session(), feedSync(CHANGED_1));
    expect(chat.takesFeedRate).toBe(true);
    expect(sent(chat.rateFeedPost("op-1", ID_A, "up"))).toEqual([{ type: "feed_rate", opId: "op-1", post: ID_A, rating: "up" }]);
    expect(hear(chat, { type: "feed_result", opId: "op-1", outcome: "done" }).events).toContainEqual({ kind: "feed_result", opId: "op-1", outcome: "done" });
    expect(sent(chat.rateFeedPost("op-2", ID_B, "down"))).toEqual([{ type: "feed_rate", opId: "op-2", post: ID_B, rating: "down" }]);
    const old = onMinor(FEED_RATE_MINOR - 1, session(), feedSync(CHANGED_1));
    expect(old.takesFeedRate).toBe(false);
    const step = old.rateFeedPost("op-3", ID_A, "up");
    expect(sent(step)).toEqual([]);
    expect(step.events).toContainEqual({ kind: "feed_result", opId: "op-3", outcome: "unsupported" });
  });

  it("asks for pictures eight at a time, none twice, only where they are taken, and tells each answer", () => {
    const chat = onMinor(FEED_VISUALS_MINOR, session(), feedSync(CHANGED_1));
    const many = Array.from({ length: 10 }, (_, index) => `01HZZZZZZZZZZZZZZZZZZZZZ${String(index).padStart(2, "0")}`);
    expect(sent(chat.requestFeedMedia([many[0] ?? "", many[0] ?? "", ...many.slice(1, 8)]))).toEqual([{ type: "feed_media_get", ids: many.slice(0, 8) }]);
    expect(sent(chat.requestFeedMedia([]))).toEqual([]);
    const bytes = hear(chat, { type: "feed_media", id: many[0] ?? "", mime: "image/webp", data: "UklGRg" });
    expect(bytes.events).toContainEqual({ kind: "feed_media", id: many[0], mime: "image/webp", data: "UklGRg" });
    expect(hear(chat, { type: "feed_media", id: many[1] ?? "", gone: true }).events).toContainEqual({ kind: "feed_media", id: many[1], gone: true });
    expect(hear(chat, { type: "feed_media", id: many[2] ?? "", busy: true }).events).toContainEqual({ kind: "feed_media", id: many[2], busy: true });
    const old = onMinor(FEED_VISUALS_MINOR - 1, session(), feedSync(CHANGED_1));
    const step = old.requestFeedMedia([many[0] ?? ""]);
    expect(sent(step)).toEqual([]);
    expect(step.events).toContainEqual({ kind: "feed_media", id: many[0], unavailable: true });
  });

  it("answers at once as unavailable, never throwing, for more than eight ids, an id that is no ulid, or no connection", () => {
    const chat = onMinor(FEED_VISUALS_MINOR, session(), feedSync(CHANGED_1));
    const many = Array.from({ length: 10 }, (_, index) => `01HZZZZZZZZZZZZZZZZZZZZZ${String(index).padStart(2, "0")}`);
    const tooMany = chat.requestFeedMedia(many);
    expect(sent(tooMany)).toEqual([]);
    expect(tooMany.events.filter((event) => event.kind === "feed_media" && event.unavailable)).toHaveLength(10);
    const bad = chat.requestFeedMedia([many[0] ?? "", "not a ulid"]);
    expect(sent(bad)).toEqual([]);
    expect(bad.events).toContainEqual({ kind: "feed_media", id: "not a ulid", unavailable: true });
    chat.disconnected();
    expect(chat.requestFeedMedia([many[0] ?? ""]).events).toContainEqual({ kind: "feed_media", id: many[0], unavailable: true });
  });

  it("takes the order and the pictures only at the minor that added them, and never on a closed connection", () => {
    expect(onMinor(FEED_VISUALS_MINOR, session(), feedSync(CHANGED_1)).takesFeedVisuals).toBe(true);
    expect(onMinor(FEED_VISUALS_MINOR - 1, session(), feedSync(CHANGED_1)).takesFeedVisuals).toBe(false);
    expect(onMinor(FEED_MINOR, session(), feedSync(CHANGED_1)).takesFeed).toBe(true);
    const chat = onMinor(FEED_VISUALS_MINOR, session(), feedSync(CHANGED_1));
    chat.disconnected();
    expect(chat.takesFeedVisuals).toBe(false);
  });
});

describe("the feed on a sealed Sylo whose keys went", () => {
  /** A device that signs for any key, naming it. */
  const signer = { session: (activationKey: string) => ({ type: "session" as const, intent: activationKey, sealedKeys: "AA" }) };

  const clock = { at: AT };

  /** Connected to a sealed Sylo that holds keys, as a device that signed at the welcome. */
  function sealed(): ChatSession {
    let next = 0;
    clock.at = AT;
    const chat = new ChatSession({ afterSeq: 0, now: () => clock.at, signer, newId: () => `id-${++next}` });
    chat.connected();
    hear(
      chat,
      { type: "welcome", minor: FEED_MINOR, latestSeq: 0, serverMinor: FEED_MINOR, activationKey: "key-1" },
      { type: "presence", state: "idle", since: AT },
      feedSync(CHANGED_1),
      { type: "pong" },
      { type: "pong" },
    );
    return chat;
  }

  const types = (step: Step): string[] => sent(step).map((frame) => frame.type);

  it("sends an update again once the session it asked for is signed, and tells the person nothing of the refusal", () => {
    const chat = sealed();
    expect(types(chat.refreshFeed("op-1", "pull"))).toEqual(["feed_refresh"]);
    // The Sylo dropped its keys without this client hearing it: it refuses, then asks for a session.
    expect(hear(chat, { type: "feed_result", opId: "op-1", outcome: "refused", code: "no_keys" }).events).toEqual([]);
    expect(chat.feed.ops.has("op-1")).toBe(true);
    expect(types(hear(chat, { type: "rekey", activationKey: "key-1" }))).toEqual(["session", "feed_refresh"]);
    const done = hear(chat, { type: "feed_result", opId: "op-1", outcome: "done", started: true });
    expect(done.events).toContainEqual({ kind: "feed_result", opId: "op-1", outcome: "done", started: true });
    expect(chat.feed.ops.size).toBe(0);
  });

  it("does the same for a delete and a put-back, and tells a second refusal as it is", () => {
    const chat = sealed();
    chat.deleteFeedPost("op-1", ID_A);
    hear(chat, { type: "feed_result", opId: "op-1", outcome: "refused", code: "no_keys" });
    expect(types(hear(chat, { type: "rekey", activationKey: "key-1" }))).toEqual(["session", "feed_delete"]);
    const again = hear(chat, { type: "feed_result", opId: "op-1", outcome: "refused", code: "no_keys" });
    expect(again.events).toContainEqual({ kind: "feed_result", opId: "op-1", outcome: "refused", code: "no_keys" });
    // A refusal for another reason is told at once.
    chat.restoreFeedPost("op-2", ID_A);
    expect(hear(chat, { type: "feed_result", opId: "op-2", outcome: "refused", code: "not_found" }).events).toContainEqual({
      kind: "feed_result",
      opId: "op-2",
      outcome: "refused",
      code: "not_found",
    });
  });

  it("sends the op again when another device wakes the Sylo, and as offline when the connection closes first", () => {
    const chat = sealed();
    chat.refreshFeed("op-1", "open");
    hear(chat, { type: "feed_result", opId: "op-1", outcome: "refused", code: "no_keys" });
    hear(chat, { type: "presence", state: "sleeping", since: AT });
    expect(types(hear(chat, { type: "presence", state: "idle", since: AT }))).toEqual(["feed_refresh"]);
    const waiting = sealed();
    waiting.refreshFeed("op-1", "open");
    hear(waiting, { type: "feed_result", opId: "op-1", outcome: "refused", code: "no_keys" });
    expect(waiting.disconnected().events).toContainEqual({ kind: "feed_result", opId: "op-1", outcome: "offline" });
  });

  it("sends the op again at once when the rekey and its session came before the refusal, as a Sylo that restarted sends them", () => {
    const chat = sealed();
    // The device had heard the Sylo sleep, so it signs for the key it knows before the op: the restarted Sylo drops that one, asks again, then refuses.
    hear(chat, { type: "presence", state: "sleeping", since: AT });
    expect(types(chat.refreshFeed("op-1", "pull"))).toEqual(["session", "feed_refresh"]);
    expect(types(hear(chat, { type: "rekey", activationKey: "key-2" }))).toEqual(["session"]);
    const refused = hear(chat, { type: "feed_result", opId: "op-1", outcome: "refused", code: "no_keys" });
    expect(refused.events).toEqual([]);
    expect(types(refused)).toEqual(["feed_refresh"]);
    // Once only: a second refusal is told as it is, and a wake after it sends nothing more.
    expect(hear(chat, { type: "feed_result", opId: "op-1", outcome: "refused", code: "no_keys" }).events).toContainEqual({
      kind: "feed_result",
      opId: "op-1",
      outcome: "refused",
      code: "no_keys",
    });
    expect(types(hear(chat, { type: "presence", state: "idle", since: AT }))).toEqual([]);
  });

  it("tells an op that waited thirty seconds for keys as refused, and sends nothing of it when the Sylo wakes later", () => {
    const chat = sealed();
    chat.refreshFeed("op-1", "pull");
    hear(chat, { type: "feed_result", opId: "op-1", outcome: "refused", code: "no_keys" });
    clock.at += 29_999;
    expect(hear(chat, { type: "pong" }).events).toEqual([]);
    clock.at += 1;
    expect(hear(chat, { type: "pong" }).events).toContainEqual({ kind: "feed_result", opId: "op-1", outcome: "refused", code: "no_keys" });
    expect(chat.feed.ops.size).toBe(0);
    hear(chat, { type: "presence", state: "sleeping", since: AT });
    expect(types(hear(chat, { type: "presence", state: "idle", since: AT }))).toEqual([]);
  });
});
