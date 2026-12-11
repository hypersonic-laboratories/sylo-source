// Pressing the main chat's row from a side chat: the main chat is what's on screen after it, and the app goes to Chat.
import { beforeEach, describe, expect, test, vi } from "vitest";

const calls: string[] = [];
const begun: string[] = [];
const shown: Array<string | null> = [];
vi.stubGlobal("__DEV__", false);
vi.mock("expo-router", () => ({ router: { navigate: (href: string) => calls.push(`navigate ${href}`) } }));
vi.mock("@/design", () => ({ haptic: (kind: string) => calls.push(`haptic ${kind}`) }));
vi.mock("@/core/perf/marks", () => ({ markFrame: () => {}, markStart: () => {} }));
vi.mock("@/features/chat/draft", () => ({ getDraft: () => "", setDraft: () => {} }));
vi.mock("@/features/chat/live-chat", () => ({
  isLive: () => true,
  eraseLive: () => {},
  liveChat: () => null,
  setThreadLive: () => {},
  showThread: (id: string | null) => shown.push(`${begun.length > 0 ? "begun " : ""}${id}`),
  beginThread: (id: string) => begun.push(id),
}));
vi.mock("@/features/chat/store", () => ({ useChat: { getState: () => ({ activeTurnId: null }), subscribe: () => () => {} } }));
vi.mock("@/nav/accessory/store", () => ({ useShell: { getState: () => ({ tab: "chat" }), setState: () => {} } }));
vi.mock("@/nav/back", () => ({ chatMoved: (from: string | null, to: string | null) => calls.push(`moved ${from} ${to}`) }));
vi.mock("@/state/storage", () => ({ kv: { getString: () => undefined, set: () => {}, remove: () => {} } }));
vi.mock("./drawer-motion", () => ({ moveDrawer: () => {} }));
let motion = "system";
vi.mock("@/state/look", () => ({ useLook: { getState: () => ({ motion }) } }));
vi.mock("@/presence/media/oneshot", () => ({ playCreatureOneShot: (shot: string) => calls.push(`play ${shot}`) }));

const { composeChat, openChat } = await import("./open-chat");
const { useSideChats } = await import("./store");

const side = {
  id: "side-a",
  title: "Lisbon",
  named: true,
  createdAt: 1,
  updatedAt: 1,
  pinned: false,
  archived: false,
  unread: false,
  parked: { items: [], conversationId: null, draft: "" },
};

beforeEach(() => {
  calls.length = 0;
  shown.length = 0;
  begun.length = 0;
  motion = "system";
  useSideChats.setState({ threads: [side], current: "side-a", drawer: true });
});

describe("the main chat's row", () => {
  test("one press from a side chat opens the main chat and goes to Chat", () => {
    expect(openChat(null)).toBe(true);
    expect(useSideChats.getState().current).toBeNull();
    expect(shown).toEqual(["null"]);
    expect(calls).toEqual(["moved side-a null", "navigate /chat"]);
    expect(useSideChats.getState().drawer).toBe(false);
  });
});

describe("a side chat just begun", () => {
  test("is told to the chat as begun, before it is put on screen, so it is drawn empty and not as one still being read", () => {
    expect(composeChat()).toBe(true);
    const id = useSideChats.getState().current as string;
    expect(id).toMatch(/^side-/);
    expect(begun).toEqual([id]);
    // begun first: the screen that shows it would otherwise ask for its newest page
    expect(shown).toEqual([`begun ${id}`]);
  });

  test("opening an existing side chat does not mark it begun", () => {
    useSideChats.setState({ threads: [side, { ...side, id: "side-b" }], current: "side-a" });
    expect(openChat("side-b")).toBe(true);
    expect(begun).toEqual([]);
  });
});

describe("your Sylo on a new side chat", () => {
  test("greets once when a side chat is started", () => {
    expect(composeChat()).toBe(true);
    expect(calls.filter((c) => c.startsWith("play"))).toEqual(["play greeting"]);
  });

  test("does not greet when the person chose Reduced, or when a chat is only opened", () => {
    motion = "reduce";
    expect(composeChat()).toBe(true);
    motion = "system";
    useSideChats.setState({ threads: [side, { ...side, id: "side-b" }], current: "side-a" });
    expect(openChat("side-b")).toBe(true);
    expect(calls.filter((c) => c.startsWith("play"))).toEqual([]);
  });
});
