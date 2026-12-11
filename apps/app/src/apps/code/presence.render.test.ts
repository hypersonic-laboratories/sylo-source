/**
 * A known session never vanishes because its computer is away. The one thread (thread/ThreadView, react-dom/server over react-native-web, its list, header and composer
 * replaced by probes): a session the list or the sessions store names stays, composer and all, while its computer is off or not answering; one nothing names holds the
 * canvas while its computer is away, and says "That session isn’t here" only once its own computer answered a list that leaves it out, or it is no longer linked.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const kept = vi.hoisted(() => ({ host: undefined as string | undefined }));

vi.stubGlobal("__DEV__", false);
vi.mock("./Banners", () => ({ CodeSwitchHere: () => null, useThisMac: () => false }));
vi.mock("@/features/chat/use-selecting-ends", () => ({ useSelectingEnds: () => {} }));
vi.mock("@/i18n/updates", () => ({ useActiveLocale: () => "en", useLanguageUpdates: () => {} }));
vi.mock("react-native", async () => ({
  ...(await import("react-native-web")),
  AppState: { currentState: "active", addEventListener: () => ({ remove() {} }) },
}));
vi.mock("react-native-keyboard-controller", () => ({ KeyboardController: { isVisible: () => false } }));
vi.mock("expo", () => ({ requireNativeView: () => () => null, requireOptionalNativeModule: () => null }));
vi.mock("expo-image", () => ({ Image: () => null }));
vi.mock("expo-secure-store", () => ({}));
vi.mock("react-native-mmkv", () => ({
  createMMKV: () => ({ getString: () => undefined, getNumber: () => undefined, getBoolean: () => undefined, set() {}, remove() {}, delete() {} }),
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
vi.mock("expo-router", () => ({ router: { replace() {}, push() {} } }));
vi.mock("expo-symbols", () => ({ SymbolView: () => null }));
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
vi.mock("@/design", () => ({ useReducedMotion: () => false, useTheme: () => ({ colors: { bg: { canvas: "#fff" } } }), announce: () => {}, haptic: () => {} }));
vi.mock("@/ui", async () => {
  const { createElement: h } = await import("react");
  return { Text: ({ children }: { children?: unknown }) => h("span", null, children as never) };
});
vi.mock("react-native-reanimated", async () => {
  const { View } = await import("react-native-web");
  return { default: { View } };
});
vi.mock("@/features/chat/store", () => ({ useChat: () => false }));
vi.mock("@/features/chat/jump-to-replied", () => ({ NOT_FOUND_SAID: () => "" }));
vi.mock("./SessionSettings", () => ({ SessionSettingsButton: () => null, useModelWords: () => undefined, useSettingsOffered: () => false }));
// the computer the cache's index names for the session, for a launch that has no row of it yet
vi.mock("./kept", async () => ({ ...(await vi.importActual<typeof import("./kept")>("./kept")), keptHostOf: () => kept.host }));
vi.mock("./thread/Row", () => ({ ThreadRow: () => null }));
vi.mock("./thread/ChatList", () => ({ ChatList: () => null }));
vi.mock("./CodeComposer", async () => {
  const { createElement: h } = await import("react");
  return { CodeComposer: ({ session }: { session: { hostId: string } }) => h("div", { "data-composer": session.hostId }) };
});
vi.mock("./CodeHeader", async () => {
  const { createElement: h } = await import("react");
  return { CodeHeader: () => h("div", { "data-header": "" }) };
});
vi.mock("./Parts", async () => {
  const { createElement: h } = await import("react");
  return {
    icons: new Proxy({}, { get: () => "x" }),
    Mark: () => null,
    Notice: ({ title }: { title: string }) => h("div", { "data-notice": title }, title),
  };
});
vi.mock("@/features/chat/ThreadFrame", async () => {
  const { createElement: h } = await import("react");
  return { ThreadFrame: ({ children }: { children?: unknown }) => h("div", null, children as never) };
});
vi.mock("@/features/chat/JumpToLatest", () => ({ JumpToLatest: () => null }));
vi.mock("@/features/chat/loop-owner", () => ({ LoopOwnerProvider: ({ children }: { children?: unknown }) => children }));
vi.mock("@/features/chat/useChatColumn", () => ({ useChatMax: () => 700 }));
vi.mock("@/features/chat/composer-fade", () => ({ COMPOSER_TOP_PAD: 0 }));
vi.mock("@/features/vault/passkey", () => ({ confirmWithPasskey: async () => "no" }));
vi.mock("@/features/sidechats/deskSidebar", () => ({ useDeskShown: () => false }));
vi.mock("@/features/sidechats/store", () => ({
  useSideChats: Object.assign((pick: (s: unknown) => unknown) => pick({ drawer: false }), { getState: () => ({ setDrawer() {} }) }),
}));
vi.mock("@/nav/barInset", () => ({ useBarInset: () => 0 }));
vi.mock("@/nav/desktop", () => ({ DESKTOP: false }));
vi.mock("@/nav/PageSteps", () => ({ ToolbarButton: () => null, usePageSteps: () => false }));
vi.mock("./thread/ThreadColumn", async () => {
  const { createElement: h } = await import("react");
  return { KeyboardColumn: ({ children }: { children?: unknown }) => h("div", null, children as never), useComposerPad: () => ({}) };
});
vi.mock("./thread/StillReading", () => ({ StillReading: () => null }));
vi.mock("./thread/HeldAllow", () => ({ HeldAllow: () => null }));
vi.mock("./thread/UpdateHost", () => ({ UpdateHost: () => null }));
vi.mock("./SessionRail", () => ({ SessionRail: () => null }));
vi.mock("./PanelDock", () => ({ PanelDock: () => null, useSidePanelOpen: () => false, toggleSidePanel: () => undefined }));
vi.mock("./EarlierNote", () => ({ EarlierNote: () => null }));
vi.mock("./TasksSheet", () => ({ SessionTasks: () => null }));
vi.mock("./useSessionTasks", () => ({ useSessionTasks: () => [] }));
vi.mock("./useSessionMenu", () => ({ useSessionMenu: () => ({ menu: null, open: () => {} }) }));
vi.mock("./FileHost", () => ({ FileHost: () => null, fileOpenerOf: () => undefined }));
vi.mock("./chrome", () => ({
  useThreadChrome: () => ({ insets: { top: 0, bottom: 0 }, headerH: 0, bottomInset: 0, backdrop: undefined, onHeaderLayout: () => {} }),
}));

import type { Host, Session } from "./model";

const KEY = "00000000-0000-4000-8000-0000000000a1";
const session: Session = {
  key: KEY,
  hostId: "h1",
  run: undefined,
  session: KEY,
  folder: "~/work",
  title: "Fix",
  state: "waiting",
  at: Date.now(),
  harness: "claude",
};
const host = (patch: Partial<Host> = {}): Host => ({ id: "h1", label: "Bison", online: true, harnesses: [{ id: "claude" }], ...patch });

/** The one thread over a store told this list, with the sessions store holding `known` (what the last visit kept). */
async function draw({ hosts, sessions, known = [], wait = 0 }: { hosts: Host[]; sessions: Session[]; known?: Session[]; wait?: number }) {
  vi.resetModules();
  const [{ ThreadView }, store, sessionsStore, gone] = await Promise.all([
    import("./thread/ThreadView"),
    import("./store"),
    import("./data/sessions"),
    import("./gone"),
  ]);
  // the wait before "not here" (./gone.ts, its own tests) taken as over: what is drawn once the computer's answers have left it out long enough
  gone.goneWait.ms = wait;
  store.useCode.setState({ snapshot: { hosts, sessions, asks: [], loaded: true, unavailable: false }, source: undefined });
  sessionsStore.useSessions.setState({ byKey: Object.fromEntries(known.map((s) => [s.key, s])), order: known.map((s) => s.key) });
  // a computer that answered with a list is the plane's list: the sessions it names are in the store too
  if (sessions.length > 0 && known.length === 0)
    sessionsStore.useSessions.setState({ byKey: Object.fromEntries(sessions.map((s) => [s.key, s])), order: sessions.map((s) => s.key) });
  return renderToStaticMarkup(createElement(ThreadView, { sessionKey: KEY, onOpen: () => {}, live: false }));
}

describe("a session the list does not name", { timeout: 30_000 }, () => {
  it("stays, with its composer, while its computer is off, from the sessions the last visit kept", async () => {
    const html = await draw({ hosts: [host({ online: false })], sessions: [], known: [session] });
    expect(html).toContain('data-composer="h1"');
    expect(html).not.toContain("isn’t here");
  });

  it("stays while the list could not hear from its computer, which is up", async () => {
    const html = await draw({ hosts: [host({ away: "no_answer" })], sessions: [], known: [session] });
    expect(html).toContain('data-composer="h1"');
    expect(html).not.toContain("isn’t here");
  });

  it("is “not here” once its own computer answered a list that leaves it out, and its thread holds nothing", async () => {
    const html = await draw({ hosts: [host()], sessions: [] });
    expect(html).toContain("That session isn’t here");
    expect(html).not.toContain("data-composer");
  });

  it("is “not here” when nothing says which computer it is on, whatever computer is away", async () => {
    kept.host = undefined;
    expect(await draw({ hosts: [host({ online: false })], sessions: [] })).toContain("That session isn’t here");
  });

  it("holds the canvas, with no notice, in the first frames of a gap: a start before the list names its run, a list asked again", async () => {
    kept.host = "h1";
    const html = await draw({ hosts: [host()], sessions: [], wait: 5000 });
    expect(html).not.toContain("isn’t here");
    expect(html).not.toContain("data-composer");
  });

  it("holds the canvas, with no notice, while the computer that would name it is away", async () => {
    kept.host = "h1";
    const html = await draw({ hosts: [host({ online: false })], sessions: [] });
    expect(html).not.toContain("isn’t here");
    expect(html).not.toContain("data-composer");
  });

  it("is “not here” when its computer is no longer linked", async () => {
    kept.host = "h1";
    const html = await draw({ hosts: [], sessions: [] });
    expect(html).toContain("That session isn’t here");
  });

  it("is drawn from the list while it names it, away or not", async () => {
    const html = await draw({ hosts: [host({ online: false })], sessions: [session] });
    expect(html).toContain('data-composer="h1"');
    expect(html).not.toContain("isn’t here");
  });
});
