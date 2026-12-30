/** The app with no chats (`chats` undefined, as it is until they are switched on, and on the web and the desktop): nothing of them is drawn, marked or asked for. */
import { createElement, type ReactElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ExampleChats } from "@/core/chats/example-chats";
import { useUnsentMessages } from "@/core/chats/use-chats";
import { type HookRoot, hookRoot } from "@/fx/test-hook-root";
import { RELEASE } from "@/release";
import { filePathOf } from "../../../test-support/file-path";
import { ChatsScreen } from "./ChatsScreen";
import { unsentWords } from "./chat-words";
import { GroupChatScreen } from "./GroupChatScreen";
import { GroupInviteScreen } from "./GroupInviteScreen";
import { GroupPageScreen } from "./GroupPageScreen";
import { NewGroupScreen } from "./NewGroupScreen";
import { NewMessageScreen } from "./NewMessageScreen";
import { PersonChatScreen } from "./PersonChatScreen";
import { SidebarPeople } from "./SidebarPeople";
import { usePeopleUnread } from "./use-people-unread";

const at = vi.hoisted(() => {
  const drawn: string[] = [];
  const part = (name: string) => () => {
    drawn.push(name);
    return null;
  };
  /** A module of parts, each kept by its name as it is drawn. */
  const parts = (...names: string[]) => Object.fromEntries(names.map((name) => [name, part(name)]));
  return { drawn, parts, went: [] as string[], session: { chats: undefined as unknown, links: undefined } };
});

vi.mock("react-native", () => ({
  AppState: { currentState: "active", addEventListener: () => ({ remove: () => undefined }) },
  Platform: { OS: "ios" },
  StyleSheet: { create: (sheet: object) => sheet },
  useWindowDimensions: () => ({ width: 390, height: 844 }),
  ...at.parts("View", "FlatList"),
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
vi.mock("expo-symbols", () => ({ SymbolView: () => null }));
vi.mock("expo-router", () => ({
  router: { push: (to: string) => at.went.push(to), replace: (to: string) => at.went.push(`replace ${to}`) },
  useLocalSearchParams: () => ({ id: "c1" }),
}));
vi.mock("@/session/session", () => ({ useSession: (pick: (session: object) => unknown) => pick(at.session) }));
vi.mock("@/i18n/updates", () => ({ useLanguageUpdates: () => undefined }));
vi.mock("@/design", () => ({
  layout: { hit: 44, gutter: { compact: 16 }, sheetPad: 20 },
  space: { 24: 24 },
  useTheme: () => ({ colors: { bg: {}, text: {}, accent: {} } }),
  useReducedMotion: () => true,
  useScreenFocused: () => true,
  announce: () => undefined,
}));
vi.mock("@/nav/PageTop", () => ({ pageTopInset: () => 0, popOr: () => () => undefined }));
vi.mock("@/nav/TabTitle", () => at.parts("ScrollEdge"));
vi.mock("@/nav/useScrollEdge", () => ({ useScrollEdge: () => ({}) }));
vi.mock("@/core/platform/device-clipboard", () => ({ writeDeviceClipboard: async () => true }));
vi.mock("@/features/chat/copy-message", () => ({ copyMessageWords: async () => undefined }));
vi.mock("@/features/chat/open-message-mark", () => ({ startMark: () => undefined, clearMark: () => undefined }));
vi.mock("@/features/chat/KeyboardColumn", () => at.parts("KeyboardColumn"));
vi.mock("@/features/chat/ThreadFrame", () => at.parts("ThreadFrame"));
vi.mock("@/features/chat/Transcript", () => at.parts("Transcript"));
vi.mock("@/features/sidechats/rows", () => ({ chatListRows: () => [] }));
vi.mock("@/features/sidechats/title", () => ({ threadTitle: (title: string) => title }));
vi.mock("@/features/sidechats/parts", () => at.parts("SectionLabel"));
vi.mock("@/features/sidechats/store", () => ({ useSideChats: (pick: (state: object) => unknown) => pick({ threads: [], drawer: true }) }));
vi.mock("@/ui", () => ({
  ...at.parts("Text", "Button", "GlassIconButton", "PressableScale", "DetailSheet", "Field", "Segmented", "SheetCard", "SheetSection"),
  useSheetClose: () => ({ leaving: false, close: () => undefined }),
}));
vi.mock("@/ui/BackButton", () => at.parts("BackButton"));
vi.mock("@/ui/scroll-inset", () => ({ NEVER_INSET: "never" }));
vi.mock("@/ui/Toast", () => at.parts("Toast"));
vi.mock("./ChatSearch", () => ({ ...at.parts("ChatSearch"), SEARCH_ROOM: 76 }));
vi.mock("./ChatMenu", () => at.parts("ChatMenu"));
vi.mock("./ChatParts", () => at.parts("Bones", "FirstMessage", "InBoxPlace"));
vi.mock("./go-to-chat", () => ({ goToSylo: () => undefined }));
vi.mock("./ListRows", () => at.parts("ListedRow", "SideChatRow", "SyloListRow", "ContactRow", "GroupListRow", "InviteRow"));
vi.mock("./PersonComposer", () => at.parts("PersonComposer"));
vi.mock("./PersonHeader", () => at.parts("PersonHeader"));
vi.mock("./PersonRow", () => at.parts("PersonRow"));
vi.mock("./GroupComposer", () => at.parts("GroupComposer"));
vi.mock("./GroupFaces", () => at.parts("FacesPlate", "GroupDisc"));
vi.mock("./GroupHeader", () => at.parts("GroupHeader"));
vi.mock("./GroupParts", () => at.parts("Choose", "Confirm", "MemberRow", "PickRow", "Problem"));
vi.mock("./GroupRow", () => at.parts("GroupRow"));
vi.mock("./use-sylo-row", () => ({ useSyloRow: () => ({ name: "Sylo", unread: false }) }));

let root: HookRoot;
let told: unknown;
const draw = (what: ReactElement) => {
  root.render(what);
  root.flush();
};
/** What a hook gives, drawn by itself. */
const given = (hook: () => unknown) => {
  const Probe = (): ReactNode => {
    told = hook();
    return null;
  };
  draw(createElement(Probe));
  return told;
};

beforeEach(() => {
  at.drawn.length = 0;
  at.went.length = 0;
  at.session.chats = undefined;
  root = hookRoot();
});
afterEach(() => root.unmount());

describe("with no chats", () => {
  it("they are switched off", () => {
    expect(RELEASE.chats).toBe(false);
  });

  it("the sidebar has no People", () => {
    draw(createElement(SidebarPeople, { open: true }));
    expect(at.drawn).toEqual([]);
  });

  it("nothing is marked unread, and sign-out has nothing more to say", () => {
    expect(given(usePeopleUnread)).toBe(false);
    expect(unsentWords(given(() => useUnsentMessages(undefined)) as number)).toBeUndefined();
  });

  it("their addresses lead to Chat and draw nothing", () => {
    for (const screen of [ChatsScreen, NewMessageScreen, PersonChatScreen, GroupChatScreen, NewGroupScreen, GroupPageScreen, GroupInviteScreen]) {
      at.went.length = 0;
      draw(createElement(screen));
      expect([screen.name, ...at.went]).toEqual([screen.name, "replace /chat"]);
    }
    expect(at.drawn).toEqual([]);
  });

  it("each of these does show with chats, so the ones above can fail", () => {
    at.session.chats = new ExampleChats();
    draw(createElement(SidebarPeople, { open: true }));
    expect(at.drawn).toContain("View");
    expect(given(usePeopleUnread)).toBe(true);
    expect(unsentWords(given(() => useUnsentMessages(at.session.chats as ExampleChats)) as number)).toBeDefined();
  });
});

// The rest of the app knows of these screens in a few places, each of which shows what it did without them while there are no chats.
describe("where the rest of the app leads to them", () => {
  const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
  const fs = node.getBuiltinModule("node:fs") as {
    readdirSync(path: string, options: { recursive: true }): string[];
    readFileSync(path: string, encoding: "utf8"): string;
  };
  const SRC = filePathOf(new URL("../..", import.meta.url));
  const sources = fs.readdirSync(SRC, { recursive: true }).filter((file) => /\.tsx?$/u.test(file) && !/\.test\.tsx?$/u.test(file));
  const read = (file: string) => fs.readFileSync(`${SRC}/${file}`, "utf8");
  const takes = new Map(
    sources
      .filter((file) => !file.startsWith("features/people-chats/"))
      .flatMap((file) => {
        const from = [...read(file).matchAll(/from "@\/features\/people-chats\/([\w-]+)"/gu)].map((found) => found[1] as string);
        return from.length === 0 ? [] : [[file, from] as const];
      }),
  );

  it("is these places, and each takes the part that is nothing with no chats", () => {
    // the routes' own screens (over the app on a phone, in Chat's main column in the desktop window) are this folder's screens, each nothing with no chats
    expect(
      Object.fromEntries([...takes].filter(([file]) => !file.startsWith("screens/chats/") && !file.startsWith("screens/(app)/chat/people/")).sort()),
    ).toEqual({
      "app/(app)/chat/index.tsx": ["use-people-unread"],
      "features/hub/HubHome.tsx": ["use-people-unread"],
      "features/people/ContactScreen.tsx": ["ContactChat"],
      "features/people/blocks.ts": ["groups-follow-people"],
      "features/people/people-stores.ts": ["groups-follow-people"],
      "features/people/report-chat.ts": ["chat-address", "group-address", "group-people"],
      "features/people/requests/request-menu.ts": ["groups-follow-people"],
      "features/settings/LogOutScreen.tsx": ["chat-words"],
      "features/settings/hand-on.ts": ["group-words"],
      "features/sidechats/SidebarBody.tsx": ["desk-pane", "SidebarPeople"],
      "nav/TabHeader.tsx": ["use-people-unread"],
      "nav/sylonav/useBar.ts": ["use-people-unread"],
      // the desktop window's alerts, linked only where the session has chats (./desk-alerts.test.ts)
      "session/owner.ts": ["desk-alerts-here"],
    });
  });

  it("is on a contact's page only where the session has chats", () => {
    expect(read("features/people/ContactScreen.tsx")).toMatch(/if \(chats !== undefined && [^{]+\{\s*const chat = \{ message: <ContactMessage/u);
  });
});
