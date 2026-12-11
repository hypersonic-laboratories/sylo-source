// A pull to refresh, as the signed-in Feed hook (./live.ts) lives it over a fake chat: whatever the edge says, "Refreshing…" ends within the pull's limit, and
// what it ends with is said (nothing new, a few new posts, or a quiet retry). The hooks run as a screen runs them (the same stand-in for React as
// ../../nav/preload-quiet.test.ts); the clock is vitest's, so the limits are the real numbers.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const screen = vi.hoisted(() => ({
  cells: [] as unknown[],
  at: 0,
  queued: [] as { run: () => unknown; deps: readonly unknown[] | undefined }[],
  effects: [] as { deps: readonly unknown[] | undefined; undo: unknown }[],
  session: { chat: undefined as unknown, credential: { kind: "session", user: "person-1" } as unknown },
  ids: 0,
  /** What the Feed did with the connection and the picture store, in order. */
  log: [] as string[],
}));

vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useState: <T>(first: T | (() => T)) => {
    const at = screen.at++;
    if (!(at in screen.cells)) screen.cells[at] = typeof first === "function" ? (first as () => T)() : first;
    const set = (next: T | ((before: T) => T)) => {
      screen.cells[at] = typeof next === "function" ? (next as (before: T) => T)(screen.cells[at] as T) : next;
    };
    return [screen.cells[at] as T, set];
  },
  useRef: <T>(first: T) => {
    const at = screen.at++;
    if (!(at in screen.cells)) screen.cells[at] = { current: first };
    return screen.cells[at] as { current: T };
  },
  useMemo: <T>(make: () => T) => make(),
  useCallback: <T>(fn: T) => fn,
  useEffect: (run: () => unknown, deps?: readonly unknown[]) => {
    screen.queued.push({ run, deps });
  },
  useSyncExternalStore: <T>(_subscribe: unknown, getSnapshot: () => T) => getSnapshot(),
}));
vi.mock("@/session/session", () => ({
  useSession: <T>(pick: (state: typeof screen.session) => T) => pick(screen.session),
}));
vi.mock("@/design", () => ({ useScreenFocused: () => true }));
vi.mock("react-native", () => ({ AppState: { addEventListener: () => ({ remove: () => {} }) }, Platform: { OS: "android" } }));
vi.mock("@/core/auth/setup-words", () => ({ setupLine: () => "" }));
vi.mock("@/core/platform/random", () => ({ newId: () => `op-${++screen.ids}` }));
vi.mock("./media-store", () => ({
  bind: (_: unknown, takes: boolean) => {
    screen.log.push(`bind:${takes}`);
    return () => screen.log.push("unbind");
  },
  hear: () => {},
  retryFailed: () => {},
  takesPictures: (takes: boolean) => screen.log.push(`takes:${takes}`),
}));
vi.mock("./cached", () => ({ noteEdition: () => {}, useRestoredEdition: () => 0 }));

import type { FeedWirePost } from "@sylo/protocol/client/feed";
import { useLiveFeed } from "./live";
import { forgetFeedEdition } from "./memory";
import { PULL_RUN_MAX_MS } from "./pull-run";
import { useFeedThumbs } from "./thumbs";
import { NOTHING_NEW, OUT_OF_SPARKS, REFRESH_TIMED_OUT } from "./words";

function draw<T>(hooks: () => T): T {
  screen.at = 0;
  screen.queued = [];
  const shown = hooks();
  screen.queued.forEach(({ run, deps }, at) => {
    const had = screen.effects[at];
    const isSame = had?.deps !== undefined && deps !== undefined && deps.length === had.deps.length && deps.every((dep, i) => Object.is(dep, had.deps?.[i]));
    if (isSame) return;
    if (typeof had?.undo === "function") had.undo();
    screen.effects[at] = { deps, undo: run() };
  });
  return shown;
}

function close(): void {
  for (const effect of screen.effects) {
    if (typeof effect.undo === "function") effect.undo();
  }
  screen.cells = [];
  screen.effects = [];
}

const WIRE = (id: string, createdAt: string): FeedWirePost => ({
  id,
  edition: { id: "e1", kind: "daily", localDate: "2026-10-26" },
  topic: { label: "Rail", icon: "transport" },
  title: `Post ${id}`,
  body: "Fewer delays than usual.",
  sources: [],
  media: [],
  createdAt,
});

type Listener = (event: { kind: string; opId?: string; outcome?: string; started?: boolean; why?: string }) => void;

/** A chat holding a ready list, which records what the person's pulls ask and lets the test tell the Feed what the edge answers and what it is doing. */
function fakeChat(held: { generating: boolean; posts: FeedWirePost[] }) {
  const listeners: Listener[] = [];
  const asked: { id: string; trigger: string }[] = [];
  const rated: { id: string; post: string; rating: string }[] = [];
  const chat = {
    takesFeed: true,
    takesFeedRate: true,
    feed: {
      status: "ready",
      store: "s",
      posts: held.posts,
      more: false,
      loadingMore: false,
      count: held.posts.length,
      generating: held.generating,
      lastAt: 1,
      ended: undefined as "posts" | "nothing" | "failed" | undefined,
      brief: undefined,
      ops: new Set(),
    },
    onFeed: (listener: Listener) => {
      screen.log.push("onFeed");
      listeners.push(listener);
      return () => {};
    },
    getSnapshot: () => ({ hasEnded: false, status: { kind: "ready" }, isOutdated: false }),
    subscribe: () => () => {},
    listFeed: () => {},
    forgetFeed: () => {},
    refreshFeed: (id: string, trigger: string) => asked.push({ id, trigger }),
    rateFeedPost: (id: string, post: string, rating: string) => rated.push({ id, post, rating }),
  };
  /** The edge's frame: a marker that says whether an update is going, or an answer to the pull. */
  const tell = (event: Parameters<Listener>[0]) => {
    for (const listener of listeners) listener(event);
  };
  const pullId = () => asked.filter((ask) => ask.trigger === "pull").at(-1)?.id;
  const openId = () => asked.filter((ask) => ask.trigger === "open").at(-1)?.id;
  return { chat, tell, pullId, openId, rated };
}

let shown: ReturnType<typeof useLiveFeed>;
const look = () => {
  shown = draw(useLiveFeed);
  return shown;
};
/** Time passes, and the screen draws what timers and events changed (twice: an effect may change what the next one reads). */
const pass = (ms: number) => {
  vi.advanceTimersByTime(ms);
  look();
  look();
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 9, 26, 15, 20));
  screen.cells = [];
  screen.effects = [];
  screen.log = [];
  forgetFeedEdition();
  useFeedThumbs.getState().clear();
});
afterEach(() => {
  close();
  vi.useRealTimers();
});

const OLD = [WIRE("p1", "2026-10-26T10:00:00.000Z")];

describe("the pictures and the connection", () => {
  test("the Feed listens for the pictures' answers before it binds the store, which asks for them at once", () => {
    const { chat } = fakeChat({ generating: false, posts: OLD });
    screen.session.chat = chat;
    look();
    expect(screen.log.slice(0, 2)).toEqual(["onFeed", "bind:true"]);
  });

  test("the store is told whether the connection takes pictures: not while the list is offline, and it is told again as the state changes", () => {
    const { chat, tell } = fakeChat({ generating: false, posts: OLD });
    chat.feed = { ...chat.feed, status: "offline" };
    screen.session.chat = chat;
    look();
    expect(screen.log.slice(0, 2)).toEqual(["onFeed", "bind:false"]);
    chat.feed = { ...chat.feed, status: "loading" };
    tell({ kind: "feed" });
    chat.feed = { ...chat.feed, status: "offline" };
    tell({ kind: "feed" });
    expect(screen.log.filter((line) => line.startsWith("takes:"))).toEqual(["takes:true", "takes:false"]);
  });
});

describe("a pull to refresh always ends", () => {
  test("a flag an earlier session left (the edge still says an update is going) is never shown after a relaunch, and a pull on it ends within its limit", () => {
    // the app was quit with an update going; reopened, the edge's marker still says `generating`, and there is no pull in this session
    const { chat, tell, pullId } = fakeChat({ generating: true, posts: OLD });
    screen.session.chat = chat;
    look();
    look();
    expect(shown.refreshing).toBe(false);
    expect(shown.notice).toBeNull();

    // the person pulls: the edge answers that an update is already running, and it is watched, not for ever
    shown.refresh("pull");
    look();
    tell({ kind: "feed_result", opId: pullId(), outcome: "done", started: false, why: "running" });
    look();
    look();
    expect(shown.refreshing).toBe(true);
    pass(PULL_RUN_MAX_MS - 1_000);
    expect(shown.refreshing).toBe(true);
    pass(2_000);
    expect(shown.refreshing).toBe(false);
    expect(shown.notice).toBe(REFRESH_TIMED_OUT());
    expect(shown.noticeRetry).toBe(true);
  });

  test("a marker that goes and comes back does not make the wait longer", () => {
    const { chat, tell, pullId } = fakeChat({ generating: true, posts: OLD });
    screen.session.chat = chat;
    look();
    shown.refresh("pull");
    look();
    tell({ kind: "feed_result", opId: pullId(), outcome: "done", started: true });
    look();
    pass(60_000);
    // the update is let go of and taken up again by the edge: the marker flaps, nothing new is written
    chat.feed = { ...chat.feed, generating: false };
    tell({ kind: "feed" });
    pass(0);
    expect(shown.refreshing).toBe(false);
    expect(shown.notice).toBe(NOTHING_NEW());
  });

  test("an update that ends with no new post, over posts, says only that nothing new came, and the line fades", () => {
    const { chat, tell, pullId } = fakeChat({ generating: false, posts: OLD });
    screen.session.chat = chat;
    look();
    shown.refresh("pull");
    look();
    tell({ kind: "feed_result", opId: pullId(), outcome: "done", started: true });
    chat.feed = { ...chat.feed, generating: true };
    tell({ kind: "feed" });
    pass(0);
    expect(shown.refreshing).toBe(true);
    pass(40_000);
    chat.feed = { ...chat.feed, generating: false };
    tell({ kind: "feed" });
    pass(0);
    expect(shown.refreshing).toBe(false);
    expect(shown.notice).toBe(NOTHING_NEW());
    expect(shown.notice).not.toMatch(/up to date|checked/i);
    expect(shown.noticeRetry).toBe(false);
    pass(9_000);
    expect(shown.notice).toBeNull();
  });

  test("an update that ends with no post over an empty feed never says up to date: it did not finish, with a way to ask again", () => {
    const { chat, tell, pullId } = fakeChat({ generating: false, posts: [] });
    screen.session.chat = chat;
    look();
    shown.refresh("pull");
    look();
    tell({ kind: "feed_result", opId: pullId(), outcome: "done", started: true });
    chat.feed = { ...chat.feed, generating: true };
    tell({ kind: "feed" });
    pass(0);
    expect(shown.refreshing).toBe(true);
    // the edition ended with no post (the model failed, Sparks ran short, or it threw): the edge only lets the marker go
    pass(20_000);
    chat.feed = { ...chat.feed, generating: false };
    tell({ kind: "feed" });
    pass(0);
    expect(shown.refreshing).toBe(false);
    expect(shown.notice).toBe(REFRESH_TIMED_OUT());
    expect(shown.notice).not.toMatch(/up to date|checked|nothing new/i);
    expect(shown.noticeRetry).toBe(true);
    // like the other lines, it fades after a few seconds
    pass(60_000);
    expect(shown.notice).toBeNull();
  });

  test("a failed update over posts (the run threw, the model failed) is not told as up to date or checked", () => {
    const { chat, tell, pullId } = fakeChat({ generating: false, posts: OLD });
    screen.session.chat = chat;
    look();
    shown.refresh("pull");
    look();
    tell({ kind: "feed_result", opId: pullId(), outcome: "done", started: true });
    chat.feed = { ...chat.feed, generating: true };
    tell({ kind: "feed" });
    pass(5_000);
    chat.feed = { ...chat.feed, generating: false };
    tell({ kind: "feed" });
    pass(0);
    expect(shown.notice).not.toMatch(/up to date|checked/i);
    expect(shown.noticeRetry).toBe(false);
  });

  test("an update the edge says did not finish is never told as nothing new: a pull says it could not, with a way to ask again", () => {
    const { chat, tell, pullId } = fakeChat({ generating: false, posts: OLD });
    screen.session.chat = chat;
    look();
    shown.refresh("pull");
    look();
    tell({ kind: "feed_result", opId: pullId(), outcome: "done", started: true });
    chat.feed = { ...chat.feed, generating: true, lastAt: 2, ended: undefined };
    tell({ kind: "feed" });
    pass(0);
    expect(shown.refreshing).toBe(true);
    pass(3_000);
    chat.feed = { ...chat.feed, generating: false, ended: "failed" };
    tell({ kind: "feed" });
    pass(0);
    expect(shown.refreshing).toBe(false);
    expect(shown.notice).toBe(REFRESH_TIMED_OUT());
    expect(shown.notice).not.toBe(NOTHING_NEW());
    expect(shown.noticeRetry).toBe(true);
  });

  test("an update the edge says looked and found nothing is told as nothing new", () => {
    const { chat, tell, pullId } = fakeChat({ generating: false, posts: OLD });
    screen.session.chat = chat;
    look();
    shown.refresh("pull");
    look();
    tell({ kind: "feed_result", opId: pullId(), outcome: "done", started: true });
    chat.feed = { ...chat.feed, generating: true, lastAt: 2, ended: undefined };
    tell({ kind: "feed" });
    pass(0);
    pass(3_000);
    chat.feed = { ...chat.feed, generating: false, ended: "nothing" };
    tell({ kind: "feed" });
    pass(0);
    expect(shown.notice).toBe(NOTHING_NEW());
  });

  test("the update the app asks for on opening says nothing when it did not finish, and nothing new only when the edge says it found nothing", () => {
    for (const [ended, line] of [
      ["failed", null],
      ["nothing", NOTHING_NEW()],
    ] as const) {
      close();
      forgetFeedEdition();
      const { chat, tell, openId } = fakeChat({ generating: false, posts: OLD });
      screen.session.chat = chat;
      look();
      expect(openId()).toBeDefined();
      // the edge started it: the marker says so, then that it ended
      tell({ kind: "feed_result", opId: openId(), outcome: "done", started: true });
      chat.feed = { ...chat.feed, generating: true, lastAt: 2, ended: undefined };
      tell({ kind: "feed" });
      pass(0);
      pass(2_000);
      chat.feed = { ...chat.feed, generating: false, ended };
      tell({ kind: "feed" });
      pass(0);
      expect(shown.refreshing).toBe(false);
      expect(shown.notice).toBe(line);
    }
  });

  test("a pull the edge held back for Sparks says so, never up to date", () => {
    const { chat, tell, pullId } = fakeChat({ generating: false, posts: [] });
    screen.session.chat = chat;
    look();
    shown.refresh("pull");
    look();
    tell({ kind: "feed_result", opId: pullId(), outcome: "done", started: false, why: "spent" });
    pass(0);
    expect(shown.notice).toBe(OUT_OF_SPARKS());
    expect(shown.notice).not.toMatch(/up to date|checked/i);
    // it fades like the other lines, and nothing else takes its place
    pass(20_000);
    expect(shown.notice).toBeNull();
  });

  test("an update too quick to be seen going, over posts, ends as nothing new", () => {
    const { chat, tell, pullId } = fakeChat({ generating: false, posts: OLD });
    screen.session.chat = chat;
    look();
    shown.refresh("pull");
    look();
    tell({ kind: "feed_result", opId: pullId(), outcome: "done", started: true });
    look();
    expect(shown.refreshing).toBe(true);
    pass(9_000);
    expect(shown.refreshing).toBe(false);
    expect(shown.notice).toBe(NOTHING_NEW());
  });

  test("new posts end the label and nothing more is said", () => {
    const { chat, tell, pullId } = fakeChat({ generating: false, posts: OLD });
    screen.session.chat = chat;
    look();
    shown.refresh("pull");
    look();
    tell({ kind: "feed_result", opId: pullId(), outcome: "done", started: true });
    chat.feed = { ...chat.feed, generating: true };
    tell({ kind: "feed" });
    pass(0);
    expect(shown.refreshing).toBe(true);
    chat.feed = { ...chat.feed, posts: [WIRE("p2", new Date(Date.now() + 1_000).toISOString()), ...OLD] };
    tell({ kind: "feed" });
    pass(2_000);
    expect(shown.refreshing).toBe(false);
    expect(shown.notice).toBeNull();
  });

  test("an error ends the pull with a quiet retry", () => {
    for (const outcome of ["refused", "offline"] as const) {
      close();
      const { chat, tell, pullId } = fakeChat({ generating: false, posts: OLD });
      screen.session.chat = chat;
      look();
      shown.refresh("pull");
      look();
      tell({ kind: "feed_result", opId: pullId(), outcome });
      look();
      expect(shown.refreshing).toBe(false);
      expect(shown.notice).not.toBeNull();
      expect(shown.noticeRetry).toBe(true);
    }
  });

  test("an answer that never comes ends the pull with a quiet retry, not with silence", () => {
    const { chat } = fakeChat({ generating: false, posts: OLD });
    screen.session.chat = chat;
    look();
    shown.refresh("pull");
    look();
    expect(shown.refreshing).toBe(true);
    pass(11_000);
    expect(shown.refreshing).toBe(false);
    expect(shown.notice).toBe(REFRESH_TIMED_OUT());
    expect(shown.noticeRetry).toBe(true);
  });
});

describe("a thumbs up your Sylo holds", () => {
  const HELD = [{ ...WIRE("p1", "2026-10-26T10:00:00.000Z"), rating: "up" as const }, WIRE("p2", "2026-10-26T09:00:00.000Z")];

  test("is lit on the post after a relaunch, though this session lit nothing", () => {
    const { chat } = fakeChat({ generating: false, posts: HELD });
    screen.session.chat = chat;
    look();
    look();
    expect(shown.posts.map((row) => [row.id, row.lit])).toEqual([
      ["p1", true],
      ["p2", false],
    ]);
    expect([...shown.liked]).toEqual(["p1"]);
  });

  test("is taken off with `none` on the next tap, and stays off while the edge still lists it lit; a new one is sent as `up` and put back when refused", () => {
    const { chat, tell, rated } = fakeChat({ generating: false, posts: HELD });
    screen.session.chat = chat;
    look();
    shown.like?.("p1");
    look();
    expect(rated).toEqual([{ id: expect.any(String), post: "p1", rating: "none" }]);
    expect(shown.liked.has("p1")).toBe(false);
    shown.like?.("p2");
    look();
    expect(rated.at(-1)).toEqual({ id: expect.any(String), post: "p2", rating: "up" });
    expect(shown.liked.has("p2")).toBe(true);
    tell({ kind: "feed_result", opId: rated.at(-1)?.id, outcome: "refused" });
    look();
    expect(shown.liked.has("p2")).toBe(false);
    expect(shown.liked.has("p1")).toBe(false);
  });
});
