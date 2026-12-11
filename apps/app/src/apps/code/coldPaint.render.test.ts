/**
 * Remote's first frame after a cold start, drawn by the screens themselves (react-dom/server over react-native-web, with the leaves stubbed): with the list of
 * sessions kept from the last run (./listKept.ts) and no source attached yet, the screen draws the thread of the session left open and the sidebar draws the
 * kept sessions, where it used to draw a bare canvas. A Remote that is off still offers to turn it on.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const record = vi.hoisted(() => ({ added: true, ready: true }));
const cache = vi.hoisted(() => ({ open: true }));
const plane = vi.hoisted(() => ({ live: false, list: (): readonly unknown[] => [] }));

vi.mock("@/i18n/updates", () => ({ useActiveLocale: () => "en", useLanguageUpdates: () => {} }));
vi.mock("react-native", async () => ({
  ...(await import("react-native-web")),
  AppState: { currentState: "active", addEventListener: () => ({ remove() {} }) },
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
vi.mock("expo-router", () => ({ router: { replace() {}, push() {} }, useIsFocused: () => true }));
vi.mock("expo-symbols", () => ({ SymbolView: () => null }));
// react's server render reads a store's state as it was made (`getInitialState`); the render here is of the state the launch has by then, as the app's own renders read it
vi.mock("zustand", async () => {
  const { createStore } = await vi.importActual<typeof import("zustand/vanilla")>("zustand/vanilla");
  const { useSyncExternalStore } = await import("react");
  const make = (init: unknown) => {
    const api = (createStore as unknown as (init: unknown) => { subscribe: (l: () => void) => () => void; getState: () => unknown })(init);
    const hook = (select: (state: unknown) => unknown = (state) => state) =>
      useSyncExternalStore(
        api.subscribe,
        () => select(api.getState()),
        () => select(api.getState()),
      );
    return Object.assign(hook, api);
  };
  return { create: (init?: unknown) => (init ? make(init) : make) };
});
vi.mock("react-native-mmkv", () => ({ createMMKV: () => ({}) }));
// the app's cache: open (a launch reads the kept list out of it) unless a test says it has not opened yet
vi.mock("@/core/cache/cache", async () => ({
  ...(await vi.importActual<typeof import("@/core/cache/cache")>("@/core/cache/cache")),
  isCacheOpen: () => cache.open,
  onCacheOpen: () => () => {},
}));
vi.mock("@/apps/record", () => ({ useAppsRecord: () => ({ added: () => record.added, ready: record.ready, add: () => true }) }));
vi.mock("@/session/session", () => ({ useSession: () => undefined }));
vi.mock("@/core/chat/use-chat", () => ({ useIsCompanion: () => false }));
vi.mock("@/design", () => ({ useTheme: () => ({ colors: { bg: { canvas: "#000" }, text: { secondary: "#999", tertiary: "#777" } } }) }));
vi.mock("@/nav/under-bar", () => ({ useBarClaim: () => {} }));
// a phone's top row over the off page and the waits (nav/TabHeader.tsx) needs the device's creature player: what these frames read is Code's own
vi.mock("@/nav/TabHeader", () => ({ TabHeaderRow: () => null }));
vi.mock("@/nav/TabTitle", () => ({ TITLE_TOP: 12 }));
vi.mock("@/nav/use-wide", () => ({ useWideShell: () => false }));
vi.mock("@/features/hands/store", () => ({ HANDS_HERE: false, setRemote: () => {}, useHands: { getState: () => ({ state: undefined }) } }));
vi.mock("@/ui", async () => {
  const { createElement: h } = await import("react");
  return {
    Text: ({ children }: { children?: unknown }) => h("span", null, children as never),
    Button: ({ label }: { label: string }) => h("button", null, label),
    SwipeGroup: ({ children }: { children?: unknown }) => h("div", null, children as never),
    SwipeRow: ({ children }: { children?: unknown }) => h("div", null, children as never),
  };
});
vi.mock("@/features/sidechats/parts", async () => {
  const { createElement: h } = await import("react");
  return {
    ChatRow: ({ label, detail }: { label: string; detail?: string }) => h("div", { "data-row": label }, label, detail),
    SectionLabel: ({ children }: { children?: unknown }) => h("h4", null, children as never),
  };
});
vi.mock("@/features/sidechats/ThreadMenu", () => ({ ThreadMenu: () => null }));
vi.mock("@/features/sidechats/deskSidebar", () => ({ useDeskShown: () => false }));
vi.mock("@/features/sidechats/store", () => ({
  useSideChats: Object.assign((pick: (s: unknown) => unknown) => pick({ drawer: false }), { getState: () => ({ setDrawer() {} }) }),
}));
vi.mock("@/features/things/time", () => ({ clockNow: () => Date.now() }));
vi.mock("./Banners", async () => {
  const { createElement: h } = await import("react");
  return { Loading: () => h("div", { "data-loading": "" }), StateCard: () => null };
});
// the computer picker is drawn by its own tests; the sidebar here only needs it not to be a bare canvas
vi.mock("./MachinePicker", () => ({ MachinePicker: () => null }));
vi.mock("./script", () => ({ useScript: () => undefined, useScriptOptions: () => undefined, setScript: () => {} }));
vi.mock("./folders", () => ({ useOffHosts: () => new Set<string>() }));
vi.mock("./journalSwitch", () => ({ useRemoteJournalSync: () => {} }));
vi.mock("./computersPage", () => ({ openComputers: () => {} }));
vi.mock("./Parts", async () => {
  const { createElement: h } = await import("react");
  return {
    icons: new Proxy({}, { get: () => "x" }),
    Mark: () => null,
    Notice: ({ title }: { title: string }) => h("div", { "data-notice": title }, title),
  };
});
// the thread is not under test here (the first frame is): its own tests are in data/ and thread/
vi.mock("./thread/ThreadView", async () => {
  const { createElement: h } = await import("react");
  return { ThreadView: ({ sessionKey, live }: { sessionKey: string; live?: boolean }) => h("div", { "data-view": sessionKey, "data-live": String(live) }) };
});
vi.mock("./data/transport", () => ({
  getTransport: () => (plane.live ? {} : undefined),
  onTransportChange: () => () => {},
  streamPathFor: () => plane.live,
}));
vi.mock("./data/cache", () => ({ cacheIdOf: () => "", cachedThread: () => null, isCodeCacheOpen: () => true, onCodeCacheOpen: () => () => {} }));
vi.mock("./data/sessions", async () => {
  // the list the screens read is the store's own; here the kept list of this launch (set by coldStart, as a mock factory is not run again after a reset) stands in for it
  return {
    sessionsOf: () => plane.list(),
    useSessionListWhile: () => plane.list(),
    sessionList: () => plane.list(),
    isEcho: () => false,
    noteShown() {},
    takeEcho: () => false,
    useSessions: Object.assign(
      (select: (s: { openKey: undefined; byKey: Record<string, unknown> }) => unknown) =>
        select({ openKey: undefined, byKey: Object.fromEntries(plane.list().map((x) => [(x as { key: string }).key, x])) }),
      {
        getState: () => ({ open() {}, openKey: undefined }),
        setState() {},
      },
    ),
  };
});
// the thread's bones (./ThreadWait.tsx), which every step before the thread draws
vi.mock("@/features/chat/ThreadWait", async () => {
  const { createElement: h } = await import("react");
  return { ThreadWait: () => h("div", { "data-wait": "" }) };
});
vi.mock("./NewThread", async () => {
  const { createElement: h } = await import("react");
  return { NewThread: () => h("div", { "data-new": "" }) };
});

import type { Host, Session } from "./model";

const NOW = Date.now();
const session = (key: string, title: string, at = NOW): Session => ({
  key,
  hostId: "h1",
  run: undefined,
  session: key,
  folder: "~/work",
  title,
  state: "waiting",
  at,
  harness: "claude",
});
const host: Host = { id: "h1", label: "Bison", online: true, harnesses: [{ id: "claude" }] };

/**
 * A launch: the modules are loaded fresh, and the cache hands the kept list back before the first render, which is what a cold start with a warm cache is (react's
 * server render reads a store's state as it was made, so the list is in before the store is). `open`: the session left open.
 */
async function coldStart(list: { hosts: Host[]; sessions: Session[] } | undefined, open?: string) {
  vi.resetModules();
  const kept = await import("./listKept");
  if (list) kept.useListKept.getState().keep(list);
  if (open) (await import("./kept")).useKept.setState({ open });
  const [{ CodeScreen }, { CodeSidebarSection }, { useCode }] = await Promise.all([import("./CodeScreen"), import("./CodeSidebarColumn"), import("./store")]);
  plane.list = () => useCode.getState().snapshot.sessions;
  return {
    screen: () => renderToStaticMarkup(createElement(CodeScreen, { sessionKey: undefined })),
    sidebar: () => renderToStaticMarkup(createElement(CodeSidebarSection)),
    source: () => useCode.getState().source,
  };
}

beforeEach(() => {
  record.added = true;
  record.ready = true;
  cache.open = true;
  plane.live = false;
});

describe("a cold start with a kept list and no source", () => {
  it("draws the thread of the newest session, not a bare canvas", async () => {
    const run = await coldStart({ hosts: [host], sessions: [session("b", "Older", NOW - 9000), session("a", "Newest")] });
    expect(run.source()).toBeUndefined();
    const html = run.screen();
    expect(html).toContain('data-view="a"');
    expect(html).not.toContain("Code is off");
  });

  it("draws the kept rows in the sidebar with no off line and no unreachable banner: a computer not heard from yet is not off", async () => {
    const run = await coldStart({ hosts: [host], sessions: [session("a", "Newest")] });
    const html = run.sidebar();
    expect(html).toContain("Newest");
    expect(html).not.toContain("is off");
    expect(html).not.toContain("can’t be reached");
  });

  it("draws the thread from what was kept, not live, before the connection speaks the data plane, and live once it does", async () => {
    const run = await coldStart({ hosts: [host], sessions: [session("a", "Newest")] });
    const html = run.screen();
    expect(html).toContain('data-view="a"');
    expect(html).toContain('data-live="false"');
    plane.live = true;
    expect((await coldStart({ hosts: [host], sessions: [session("a", "Newest")] })).screen()).toContain('data-live="true"');
  });

  it("draws the session that was left open", async () => {
    const run = await coldStart({ hosts: [host], sessions: [session("b", "Older", NOW - 9000), session("a", "Newest")] }, "b");
    expect(run.screen()).toContain('data-view="b"');
  });

  it("does not choose the newest session while the cache that holds the one left open has not opened: a list that comes first must not flash it", async () => {
    cache.open = false;
    const run = await coldStart({ hosts: [host], sessions: [session("b", "Older", NOW - 9000), session("a", "Newest")] });
    const html = run.screen();
    expect(html).not.toContain("data-view");
    expect(html).not.toContain("data-new");
    // while it waits the layout's layer is over the canvas (no bones of the screen's own)
    expect(html).not.toContain("data-wait");
    // the cache open, with a session left open: that one
    cache.open = true;
    expect((await coldStart({ hosts: [host], sessions: [session("b", "Older", NOW - 9000), session("a", "Newest")] }, "b")).screen()).toContain(
      'data-view="b"',
    );
  });

  it("draws the new-session screen when the kept list holds no session, and still not a bare canvas", async () => {
    expect((await coldStart({ hosts: [host], sessions: [] })).screen()).toContain("data-new");
  });

  it("draws no bones of its own for a Remote that is on with nothing kept yet (the layout's layer is over it), and not a screen that is not the person's", async () => {
    const html = (await coldStart(undefined)).screen();
    expect(html).not.toContain("data-wait");
    expect(html).not.toContain("data-new");
    expect(html).not.toContain("data-view");
    expect(html).not.toContain("Code is off");
  });

  it("offers to turn Remote on when it is off, and a kept list does not say otherwise once the record is the person's word", async () => {
    record.added = false;
    expect((await coldStart(undefined)).screen()).toContain("Code is off");
    expect((await coldStart({ hosts: [host], sessions: [session("a", "Newest")] })).screen()).toContain("Code is off");
  });

  it("draws the thread while the record has not come yet, when a list was kept from a Remote that was on", async () => {
    record.added = false;
    record.ready = false;
    expect((await coldStart({ hosts: [host], sessions: [session("a", "Newest")] })).screen()).toContain('data-view="a"');
  });

  it("draws the sidebar's first frame with the kept sessions in it", async () => {
    const html = (await coldStart({ hosts: [host], sessions: [session("a", "Fix the sync bug"), session("b", "Write the docs", NOW - 5000)] })).sidebar();
    expect(html).toContain("Fix the sync bug");
    expect(html).toContain("Write the docs");
    expect(html).toContain("Bison");
    expect(html).not.toContain("Link a computer");
    // no skeleton above the kept rows
    expect(html).not.toContain("data-loading");
  });

  it("draws the sidebar with no kept list as it does before the first list: waiting, no sessions", async () => {
    const html = (await coldStart(undefined)).sidebar();
    expect(html).toContain("data-loading");
    expect(html).not.toContain('data-row="Fix');
  });
});
