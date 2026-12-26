/**
 * The sidebar of a tab that keeps its own list (Remote) draws no apps list and no side chats before that tab's slot has arrived: a cold start straight into
 * Remote drew them for a few frames. SidebarBody is drawn here as the browser gets it (react-native-web, server markup), with the shell's tab set and no slot
 * provided; the registry row (`ownSidebar`) is what says the tab is one of those, so the control tabs (the main chat, Drive) still draw the apps list.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

const shell = vi.hoisted(() => ({
  tab: null as string | null,
  slot: undefined as object | undefined,
  launcher: undefined as { own?: { app: string; hint: string } } | undefined,
}));

vi.mock("react-native", async () => await import("react-native-web"));
vi.mock("expo-router", () => ({ router: { push: () => {}, replace: () => {} } }));
vi.mock("expo-symbols", () => ({ SymbolView: () => null }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
vi.mock("react-native-reanimated", async () => {
  const web = await import("react-native-web");
  return { default: { View: web.View }, LayoutAnimationConfig: ({ children }: { children?: unknown }) => children ?? null };
});
vi.mock("@/core/perf/marks", () => ({ markStart: () => {} }));
vi.mock("@/design", async () => {
  const tokens = await import("@/design/tokens");
  return { radius: tokens.radius, useTheme: () => ({ scheme: "light", colors: tokens.colors.light }) };
});
vi.mock("@/features/apps/label", () => ({ appLabel: () => "Main chat" }));
vi.mock("@/features/chat/approval/source", () => ({ useAskThreads: () => () => false }));
vi.mock("@/features/hands/ThisMac", () => ({ ThisMacRow: () => null }));
// the chats with people have tests of their own, and none on the web where this sidebar is drawn
vi.mock("@/features/people-chats/SidebarPeople", () => ({ SidebarPeople: () => null }));
vi.mock("@/features/things/motion", () => ({ useListMotion: () => ({ settle: undefined, enter: undefined, exit: undefined }) }));
vi.mock("@/nav/accessory/store", () => ({ useShell: Object.assign(() => null, { getState: () => ({ tab: shell.tab }), subscribe: () => () => {} }) }));
vi.mock("@/nav/shortcuts", () => ({ ariaKeys: () => "", SHORTCUTS: { sidebar: { key: "b" } } }));
// the registry's reading of a tab is the real one; only where the slot comes from is the test's (a server render reads a store's initial state, not what was set)
vi.mock("@/nav/app-sidebar", async (original) => ({ ...(await original<object>()), useAppSidebar: () => shell.slot }));
vi.mock("@/nav/url-tab", () => ({ currentUrlTab: () => null }));
vi.mock("@/nav/sylonav/AppGlyph", () => ({ AppGlyph: () => null }));
vi.mock("@/nav/sylonav/desk", () => ({ sidebarListsApps: () => true }));
vi.mock("@/presence", () => ({ useAgentName: () => "Sylo" }));
vi.mock("@/state/look", () => ({ useLook: (pick: (s: object) => unknown) => pick({ keyboardShortcuts: false }) }));
vi.mock("@/ui", async () => {
  const web = await import("react-native-web");
  const box = ({ children }: { children?: unknown }) => createElement(web.View, null, children as never);
  return { GlassIconButton: () => null, PressableScale: box, Text: box };
});
vi.mock("@/ui/EdgeFade", () => ({ EdgeFade: () => null }));
vi.mock("./AppsList", async () => {
  const web = await import("react-native-web");
  return { AppsList: () => createElement(web.View, { testID: "apps-list" }), goTab: () => {} };
});
vi.mock("./parts", async () => {
  const web = await import("react-native-web");
  const box = ({ children }: { children?: unknown }) => createElement(web.View, null, children as never);
  return {
    BusyNote: () => null,
    ChatRow: () => createElement(web.View, { testID: "chat-row" }),
    composeChat: () => {},
    openChat: () => {},
    RAISED_H: 48,
    SearchLauncher: (props: { own?: { app: string; hint: string } }) => {
      shell.launcher = props;
      return null;
    },
    SectionLabel: box,
    useBusy: () => false,
  };
});
vi.mock("./store", () => {
  const state = { current: null, threads: [], showArchived: false, mainUnread: false };
  return {
    useSideChats: Object.assign((pick: (s: object) => unknown) => pick(state), { getState: () => ({ setDrawer: () => {}, setShowArchived: () => {} }) }),
  };
});
vi.mock("./ThreadMenu", () => ({ ThreadMenu: () => null }));

import { SidebarBody } from "./SidebarBody";

const draw = (tab: string | null) => {
  shell.tab = tab;
  return renderToStaticMarkup(createElement(SidebarBody, { open: true }));
};

afterEach(() => {
  shell.tab = null;
  shell.slot = undefined;
  shell.launcher = undefined;
});

describe("the sidebar on a tab that keeps its own list, before its slot arrives", () => {
  it("draws a quiet empty section on the Remote tab: no apps list, no side chats", () => {
    const out = draw("remote");
    expect(out).toContain("sidebar-own-pending");
    expect(out).not.toContain("apps-list");
    expect(out).not.toContain("Side chats");
  });

  it("draws the app's own section once its slot is there", () => {
    shell.slot = {
      Section: () => createElement("i", { "data-mark": "remote-section" }),
      ownList: true,
      add: { label: "New session", hint: "Starts a session", run: () => {} },
    };
    const out = draw("remote");
    expect(out).toContain("remote-section");
    expect(out).not.toContain("sidebar-own-pending");
    expect(out).not.toContain("apps-list");
  });

  it("is only for the tabs the registry says keep one: the main chat and Drive draw the apps list and the side chats", () => {
    for (const tab of ["chat", "library"]) {
      const out = draw(tab);
      expect(out, tab).toContain("apps-list");
      expect(out, tab).toContain("Side chats");
      expect(out, tab).not.toContain("sidebar-own-pending");
    }
  });
});

describe("the sidebar's Search field", () => {
  it("opens the app's own search when the app on show has one (Remote's), and the app's one search otherwise", () => {
    shell.slot = {
      Section: () => null,
      ownList: true,
      search: { Screen: () => null, hint: "Searches your sessions" },
      add: { label: "New session", hint: "Starts a session", run: () => {} },
    };
    draw("remote");
    expect(shell.launcher?.own).toEqual({ app: "remote", hint: "Searches your sessions" });
    shell.slot = undefined;
    draw("chat");
    expect(shell.launcher?.own).toBeUndefined();
  });
});
