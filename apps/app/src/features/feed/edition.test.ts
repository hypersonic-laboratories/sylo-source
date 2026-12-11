import type { FeedWirePost } from "@sylo/protocol/client/feed";
import type { FeedStatus, FeedView } from "@sylo/protocol/client/feed-held";
import { describe, expect, it } from "vitest";

import { type Kept, keep, OPEN_FLOOR_MS, OPEN_REPEAT_MS, OpenAsker, openDue, openDueIn, settle, UNHELD } from "./edition";
import { phaseOf } from "./model";

const post = (id: string): FeedWirePost =>
  ({
    id,
    edition: { id: "e1", kind: "daily", localDate: "2026-10-16" },
    topic: { label: "Rail", icon: "transport" },
    title: `Post ${id}`,
    body: "Words.",
    sources: [],
    media: [],
    createdAt: "2026-10-16T07:04:00.000Z",
  }) as FeedWirePost;

const view = (status: FeedStatus, posts: FeedWirePost[] = [], over: Partial<FeedView> = {}): FeedView => ({
  status,
  store: "store-1",
  posts,
  more: false,
  loadingMore: false,
  count: undefined,
  generating: false,
  lastAt: undefined,
  brief: { text: "Trains", edited: true, at: 1 } as unknown as FeedView["brief"],
  ops: new Set(),
  ...over,
});

const chat = {};
const A = post("a");
const B = post("b");

/** What the person sees through a sequence of the session's views, the way ./live.ts feeds them: keep after each draw. */
function walk(views: FeedView[], owner: object = chat, start?: Kept) {
  let kept = start;
  return views.map((v) => {
    const shown = settle(v, kept, owner);
    kept = keep(kept, owner, shown);
    return { phase: phaseOf(shown), titles: shown.posts.map((p) => p.title) };
  });
}

describe("coming back to the Feed", () => {
  it("keeps the last edition on screen through offline, locked and stale: never an offline page, a waiting page or a skeleton in its place", () => {
    const seen = walk([view("ready", [A, B]), view("offline", [A, B]), view("locked", [A, B]), view("stale", [A, B]), view("ready", [A, B])]);
    expect(seen.map((s) => s.phase)).toEqual(["ready", "ready", "ready", "ready", "ready"]);
    expect(seen.every((s) => s.titles.join() === "Post a,Post b")).toBe(true);
  });

  it("keeps it when the screen went and came back to a list that was let go (idle, then loading, then the page)", () => {
    const seen = walk([view("ready", [A, B]), view("idle"), view("offline"), view("locked"), view("loading"), view("stale"), view("ready", [B, A])]);
    expect(seen.map((s) => s.phase)).toEqual(["ready", "ready", "ready", "ready", "ready", "ready", "ready"]);
    // the fresh list replaces it the moment it lands
    expect(seen.at(-1)?.titles).toEqual(["Post b", "Post a"]);
    expect(seen[1].titles).toEqual(["Post a", "Post b"]);
  });

  it("says offline or waiting only when there is nothing at all to show", () => {
    expect(walk([view("offline"), view("locked"), view("loading")]).map((s) => s.phase)).toEqual(["offline", "locked", "loading"]);
  });

  it("shows a current list that is empty as empty, whatever was kept (the person deleted their posts, here or on another device)", () => {
    const seen = walk([view("ready", [A]), view("offline"), view("ready", [])]);
    expect(seen.map((s) => s.phase)).toEqual(["ready", "ready", "empty"]);
    // and what was kept is gone: a later blip does not bring the deleted post back
    expect(walk([view("offline")], chat, keep(keep(undefined, chat, view("ready", [A])), chat, view("ready", []))).map((s) => s.phase)).toEqual(["offline"]);
  });

  it("drops what was kept when the feed is another store's", () => {
    const kept = keep(undefined, chat, view("ready", [A]));
    const other = settle(view("loading", [], { store: "store-2" }), kept, chat);
    expect(other.posts).toEqual([]);
    expect(keep(kept, chat, view("loading", [], { store: "store-2" }))).toBeUndefined();
  });

  it("never shows one chat's posts to another (a different sign-in)", () => {
    const kept = keep(undefined, chat, view("ready", [A]));
    expect(settle(view("offline"), kept, {}).posts).toEqual([]);
  });

  it("lets an unavailable feed win: the connection's Sylo has no feed to show", () => {
    const kept = keep(undefined, chat, view("ready", [A]));
    const shown = settle(view("unavailable"), kept, chat);
    expect(phaseOf(shown)).toBe("unavailable");
  });

  it("keeps the brief while the held one is not read yet, so Customize never flickers back to its first state", () => {
    const first = keep(undefined, chat, view("ready", [A]));
    const shown = settle(view("idle", [], { brief: undefined }), first, chat);
    expect(shown.brief).toBeDefined();
  });
});

describe("a connection that is replaced by another of the same account", () => {
  const account = "account-a";

  it("keeps the held edition on screen, with no loading frame: the new connection's list is not held yet, the edition stands in", () => {
    const kept = keep(undefined, account, view("ready", [A, B]));
    // the chat goes (no list held) and another comes (its list is idle, then offline, then loading): never the skeleton or an offline page
    const frames = [UNHELD, view("idle"), view("offline"), view("locked"), view("loading"), view("stale"), view("ready", [A, B])].map((v) =>
      settle(v, kept, account),
    );
    expect(frames.map((f) => phaseOf(f))).toEqual(["ready", "ready", "ready", "ready", "ready", "ready", "ready"]);
    expect(frames.every((f) => f.posts.length === 2)).toBe(true);
  });

  it("shows another account nothing of it, even with no list held", () => {
    const kept = keep(undefined, account, view("ready", [A]));
    expect(settle(UNHELD, kept, "account-b").posts).toEqual([]);
    expect(phaseOf(settle(UNHELD, kept, "account-b"))).toBe("loading");
  });

  it("is not asked for an update again just for the new connection", () => {
    const sent: object[] = [];
    const a = new OpenAsker<object>((c) => sent.push(c));
    const first = {};
    const second = {};
    const nine = new Date(2026, 9, 16, 9, 0).getTime();
    a.check(first, { status: "ready", lastAt: undefined }, nine, account);
    a.check(second, { status: "stale", lastAt: undefined }, nine + 5_000, account);
    a.check(second, { status: "ready", lastAt: nine }, nine + 6_000, account);
    expect(sent).toEqual([first]);
  });
});

describe("the update asked as the feed opens", () => {
  // 2026-10-16 09:00 local
  const nine = new Date(2026, 9, 16, 9, 0).getTime();
  const MIN = 60_000;

  /** An asker whose sends are counted, on a chat. */
  const asker = () => {
    const sent: object[] = [];
    return { sent, asker: new OpenAsker((c) => sent.push(c)) };
  };

  it("follows the edge's quarter of an hour: the app's own repeat is the same, and its floor is shorter than the edge's five minutes", () => {
    expect(OPEN_REPEAT_MS).toBe(15 * MIN);
    expect(OPEN_FLOOR_MS).toBeLessThan(5 * MIN);
  });

  it("is asked when the list can first be read, and never while the connection is down", () => {
    for (const status of ["offline", "locked", "loading", "idle", "busy", "unavailable"] as const) {
      expect(openDue(undefined, chat, { status, lastAt: undefined }, nine)).toBe(false);
    }
    expect(openDue(undefined, chat, { status: "stale", lastAt: undefined }, nine)).toBe(true);
    expect(openDue(undefined, chat, { status: "ready", lastAt: undefined }, nine)).toBe(true);
  });

  it("asks on every opening of the app, whatever the edge's marker says: the edge decides, not an hour on the device", () => {
    const { sent, asker: a } = asker();
    // another device's update 10 minutes ago, and the edition of a day ago: both are asked for, and the edge answers
    expect(a.check(chat, { status: "ready", lastAt: nine - 10 * MIN }, nine)).toBe(true);
    const other = {};
    expect(a.check(other, { status: "ready", lastAt: nine - 24 * 60 * MIN }, nine + 1_000)).toBe(true);
    expect(sent).toEqual([chat, other]);
  });

  it("asks nothing again within the floor, however often the connection flickers", () => {
    const { sent, asker: a } = asker();
    a.check(chat, { status: "ready", lastAt: undefined }, nine);
    for (const status of ["offline", "locked", "stale", "ready", "ready", "stale"] as const) a.check(chat, { status, lastAt: nine }, nine + 30_000);
    expect(sent).toHaveLength(1);
  });

  it("asks again on coming back to the front once the floor has passed, if the edge named no time", () => {
    const { sent, asker: a } = asker();
    a.check(chat, { status: "ready", lastAt: nine }, nine);
    a.answered(chat, { started: true }, nine + 2_000);
    // back to the front 2 minutes later, and again at 7: each is asked, and the edge decides
    expect(a.check(chat, { status: "ready", lastAt: nine }, nine + 2 * MIN)).toBe(true);
    expect(a.check(chat, { status: "ready", lastAt: nine }, nine + 7 * MIN)).toBe(true);
    expect(sent).toHaveLength(3);
  });

  it("waits for the time the edge named when it held an ask back, and asks then", () => {
    const { sent, asker: a } = asker();
    a.check(chat, { status: "ready", lastAt: nine }, nine);
    // the edge: fresh, the same ask would be taken at nine twelve
    a.answered(chat, { started: false, why: "fresh", nextAt: nine + 12 * MIN }, nine + 500);
    expect(a.check(chat, { status: "ready", lastAt: nine }, nine + 5 * MIN)).toBe(false);
    expect(a.check(chat, { status: "ready", lastAt: nine }, nine + 12 * MIN - 1)).toBe(false);
    expect(a.dueIn(chat, { status: "ready", lastAt: nine }, nine + 5 * MIN)).toBe(7 * MIN);
    expect(a.check(chat, { status: "ready", lastAt: nine }, nine + 12 * MIN)).toBe(true);
    expect(sent).toHaveLength(2);
  });

  it("waits for a time named by too_soon too, and for nothing the edge did not hold back", () => {
    const { asker: a } = asker();
    a.check(chat, { status: "ready", lastAt: nine }, nine);
    a.answered(chat, { started: false, why: "too_soon", nextAt: nine + 3 * MIN }, nine + 500);
    expect(a.dueIn(chat, { status: "ready", lastAt: nine }, nine + MIN)).toBe(2 * MIN);
    // an ask the edge took names no time; neither does a held one whose reason is not a gap
    a.check(chat, { status: "ready", lastAt: nine }, nine + 3 * MIN);
    a.answered(chat, { started: true, nextAt: nine + 60 * MIN }, nine + 3 * MIN);
    expect(a.dueIn(chat, { status: "ready", lastAt: nine }, nine + 3 * MIN + 1_000)).toBe(OPEN_REPEAT_MS - 1_000);
    a.check(chat, { status: "ready", lastAt: nine }, nine + 30 * MIN);
    a.answered(chat, { started: false, why: "capped", nextAt: nine + 90 * MIN }, nine + 30 * MIN);
    expect(a.dueIn(chat, { status: "ready", lastAt: nine }, nine + 30 * MIN + 1_000)).toBe(OPEN_REPEAT_MS - 1_000);
  });

  it("does not wait for a time that is the two clocks apart: one already past, or further off than a gap can be", () => {
    const { sent, asker: a } = asker();
    a.check(chat, { status: "ready", lastAt: nine }, nine);
    a.answered(chat, { started: false, why: "fresh", nextAt: nine - 10 * MIN }, nine + 500);
    expect(a.check(chat, { status: "ready", lastAt: nine }, nine + 2 * MIN)).toBe(true);
    a.answered(chat, { started: false, why: "fresh", nextAt: nine + 24 * 60 * MIN }, nine + 2 * MIN);
    expect(a.dueIn(chat, { status: "ready", lastAt: nine }, nine + 2 * MIN)).toBe(OPEN_REPEAT_MS);
    expect(sent).toHaveLength(2);
  });

  it("ignores an answer for a chat it did not ask", () => {
    const { asker: a } = asker();
    a.check(chat, { status: "ready", lastAt: nine }, nine);
    a.answered({}, { started: false, why: "fresh", nextAt: nine + 10 * MIN }, nine + 500);
    expect(a.dueIn(chat, { status: "ready", lastAt: nine }, nine + MIN)).toBe(OPEN_REPEAT_MS - MIN);
    const fresh = asker().asker;
    fresh.answered(chat, { started: false, why: "fresh", nextAt: nine + 10 * MIN }, nine);
    expect(fresh.dueIn(chat, { status: "ready", lastAt: nine }, nine)).toBeUndefined();
  });

  it("asks again when the first ask never left (the connection dropped before it went)", () => {
    const { sent, asker: a } = asker();
    a.check(chat, { status: "stale", lastAt: undefined }, nine);
    a.unsent(chat);
    a.check(chat, { status: "ready", lastAt: undefined }, nine + 1_000);
    expect(sent).toHaveLength(2);
  });

  it("asks a new chat (another sign-in) afresh, and a chat's ask is not another's", () => {
    const { sent, asker: a } = asker();
    a.check(chat, { status: "ready", lastAt: undefined }, nine);
    const other = {};
    a.check(other, { status: "ready", lastAt: undefined }, nine + 1_000);
    expect(sent).toEqual([chat, other]);
  });

  it("sets the timer of a window left open a quarter of an hour on when the edge named nothing, and asks at that moment", () => {
    const { sent, asker: a } = asker();
    a.check(chat, { status: "ready", lastAt: nine }, nine);
    expect(sent).toHaveLength(1);
    // nothing else happens: no status change, no foreground; the timer set after the look fires at the due moment
    const wait = a.dueIn(chat, { status: "ready", lastAt: nine }, nine);
    expect(wait).toBe(OPEN_REPEAT_MS);
    a.check(chat, { status: "ready", lastAt: nine }, nine + (wait ?? 0));
    expect(sent).toHaveLength(2);
    // and the timer set after that look waits another quarter of an hour
    expect(a.dueIn(chat, { status: "ready", lastAt: nine }, nine + OPEN_REPEAT_MS)).toBe(OPEN_REPEAT_MS);
  });

  it("sets no timer while the list can't be read, or before anything was asked", () => {
    expect(openDueIn(undefined, chat, { status: "offline", lastAt: nine }, nine)).toBeUndefined();
    expect(openDueIn(undefined, chat, { status: "ready", lastAt: undefined }, nine)).toBeUndefined();
    // due now: the look asks, nothing to wait for
    const asked = { owner: chat, at: nine };
    expect(openDueIn(asked, chat, { status: "ready", lastAt: nine }, nine + OPEN_REPEAT_MS)).toBeUndefined();
    expect(openDueIn(asked, chat, { status: "offline", lastAt: nine }, nine)).toBeUndefined();
  });

  it("forgets what was asked: the same chat is asked again, and no timer is owed", () => {
    const { sent, asker: a } = asker();
    a.check(chat, { status: "ready", lastAt: undefined }, nine);
    a.forget();
    expect(a.dueIn(chat, { status: "ready", lastAt: undefined }, nine)).toBeUndefined();
    a.check(chat, { status: "ready", lastAt: undefined }, nine + 1_000);
    expect(sent).toHaveLength(2);
  });
});
