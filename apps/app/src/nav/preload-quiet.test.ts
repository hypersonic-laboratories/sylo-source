// A tab mounted ahead of its first visit (./TabScreens preloads Feed, Ideas, Tasks and Mepedia once Chat has settled on Android and the
// web; iOS's NativeTabs mounts every tab at launch) starts no work for your Sylo: the Feed reads its list (a read, so the first visit
// shows posts at once) but sends its "open" update (which can start a paid run) only while its tab is focused, and the Ideas list (whose
// ask lets your Sylo begin a round) waits for the first focus. The signed-in hooks (features/feed/live.ts, features/ideas/live.ts) run here as a screen runs
// them, over a fake chat that counts what it is asked; nothing draws.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

// A screen's hooks, kept between calls as React keeps them: state and refs by the order they are asked for, effects run after each call
// when what they depend on changed.
const screen = vi.hoisted(() => ({
  cells: [] as unknown[],
  at: 0,
  queued: [] as { run: () => unknown; deps: readonly unknown[] | undefined }[],
  effects: [] as { deps: readonly unknown[] | undefined; undo: unknown }[],
  session: { chat: undefined as unknown },
  focused: false,
  ids: 0,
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
// the app state the Feed also listens to
vi.mock("react-native", () => ({ AppState: { addEventListener: () => ({ remove: () => {} }) }, Platform: { OS: "android" } }));
// the real latch, fed the focus the test sets (the rest of @/design needs React Native)
vi.mock("@/design", async () => {
  const { useSeen } = await import("../design/seen");
  return { useFirstFocus: () => useSeen(screen.focused), useScreenFocused: () => screen.focused };
});
vi.mock("@/core/auth/setup-words", () => ({ setupLine: () => "" }));
vi.mock("@/core/platform/random", () => ({ newId: () => `op-${++screen.ids}` }));
// the device's own record of ideas taken up or turned down: empty here (a zustand store, which reads React itself)
vi.mock("../features/ideas/live-store", () => {
  const local = { hidden: [], rated: {}, undo: null, forgetUndo: () => {}, sent: () => {}, settle: () => {}, unhide: () => {} };
  return { useLocalIdeas: Object.assign(() => local, { getState: () => local }), onSessionEnd: () => {} };
});
// the starter ideas the device has turned down: none here (a zustand store, which reads React itself)
vi.mock("../features/ideas/starter-state", () => {
  const state = { gone: [], liked: [], leave: () => {}, bring: () => {}, like: () => {} };
  return { useStarterState: Object.assign(() => state, { getState: () => state }) };
});
// the connect source the starters read (it reads the session and the device)
vi.mock("../features/onboarding/connect/use-connectors", () => ({ useConnectorsSource: () => ({}), useConnectorsState: () => undefined }));
vi.mock("../features/feed/media-store", () => ({ bind: () => () => {}, hear: () => {}, retryFailed: () => {}, takesPictures: () => {} }));
// what the Feed and Ideas keep in the device's sealed cache for the next launch (it reads the device's MMKV file, which needs React Native): nothing is kept or restored here
vi.mock("../features/feed/cached", () => ({ noteEdition: () => {}, useRestoredEdition: () => 0 }));
vi.mock("../features/ideas/cached", () => ({ noteIdeas: () => {}, useKeptIdeas: () => null, standIn: (view: unknown) => view }));

import { useLiveFeed } from "../features/feed/live";
import { forgetFeedEdition } from "../features/feed/memory";
import { useLiveIdeas } from "../features/ideas/live";

/** Calls the screen's hooks once more and runs the effects whose dependencies changed. */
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

/** A chat that answers each list at once with a ready one, and counts every ask. */
function fakeChat() {
  const asked: string[] = [];
  const chat = {
    feed: undefined as { status: string; lastAt?: number; posts: never[] } | undefined,
    ideas: undefined as { status: string; ideas: never[] } | undefined,
    onFeed: () => () => {},
    onIdeas: () => () => {},
    getSnapshot: () => ({ hasEnded: false, status: { kind: "ready" }, isOutdated: false }),
    subscribe: () => () => {},
    listFeed: () => {
      asked.push("listFeed");
      chat.feed = { status: "ready", posts: [] };
    },
    refreshFeed: (_id: string, trigger: string) => asked.push(`refreshFeed:${trigger}`),
    forgetFeed: () => asked.push("forgetFeed"),
    listIdeas: () => {
      asked.push("listIdeas");
      chat.ideas = { status: "ready", ideas: [] };
    },
    forgetIdeas: () => asked.push("forgetIdeas"),
  };
  return { chat, asked };
}

beforeEach(() => {
  screen.cells = [];
  screen.effects = [];
  screen.focused = false;
  forgetFeedEdition();
});
afterEach(() => close());

describe("a tab mounted ahead of its first visit starts no work for your Sylo", () => {
  test("the Feed: its list read while preloaded but no open update, which goes once it is first seen; nothing more when it is left", () => {
    const { chat, asked } = fakeChat();
    screen.session.chat = chat;
    for (let i = 0; i < 3; i++) draw(useLiveFeed);
    expect(asked).toEqual(["listFeed"]);

    screen.focused = true;
    draw(useLiveFeed);
    draw(useLiveFeed);
    expect(asked).toEqual(["listFeed", "refreshFeed:open"]);

    // left for another tab: it stays mounted and keeps what it holds, asking nothing more
    screen.focused = false;
    draw(useLiveFeed);
    screen.focused = true;
    draw(useLiveFeed);
    expect(asked).toEqual(["listFeed", "refreshFeed:open"]);
  });

  test("Ideas: no list (which would let a round begin) while preloaded, then once it is first seen", () => {
    const { chat, asked } = fakeChat();
    screen.session.chat = chat;
    for (let i = 0; i < 3; i++) draw(useLiveIdeas);
    expect(asked).toEqual([]);

    screen.focused = true;
    draw(useLiveIdeas);
    screen.focused = false;
    draw(useLiveIdeas);
    expect(asked).toEqual(["listIdeas"]);
  });

  test("a screen that is focused when it mounts (a tab you open, an idea's sheet) asks at once, as before", () => {
    const { chat, asked } = fakeChat();
    screen.session.chat = chat;
    screen.focused = true;
    draw(useLiveFeed);
    draw(useLiveFeed);
    expect(asked).toEqual(["listFeed", "refreshFeed:open"]);
    close();
    draw(useLiveIdeas);
    expect(asked).toContain("listIdeas");
  });
});
