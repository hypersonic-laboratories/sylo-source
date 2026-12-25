/**
 * Where a reply to the words selected in a message is offered: in Chat, whose store takes one (./store.ts `selectReply`), beside Done. A coding session draws
 * its messages with the same parts, and its store has no such member: its Select has Done alone and its replies quote the message, whatever is selected.
 * Android's bar has Done alone too.
 */
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type HookRoot, hookRoot } from "../../fx/test-hook-root";

type Press = { accessibilityLabel?: string; onPressIn?: () => void; onPress?: () => void };
const drawn = vi.hoisted(() => ({ buttons: [] as Press[], platform: { OS: "web" } }));

vi.mock("react-native", async () => {
  const { createElement: h } = await import("react");
  const { any } = await import("./native-stand-in.fixtures.ts");
  const View = (props: { children?: unknown }) => h("view", null, props.children as never);
  return { ...any, View, Platform: drawn.platform, StyleSheet: { create: <T>(s: T) => s } };
});
vi.mock("@/ui", async () => {
  const { createElement: h } = await import("react");
  return {
    Text: () => null,
    PressableScale: (props: Press & { children?: unknown }) => {
      drawn.buttons.push(props);
      return h("view", null, props.children as never);
    },
  };
});
for (const each of ["expo-router", "expo-symbols", "react-native-reanimated", "react-native-safe-area-context", "react-native-worklets"])
  vi.doMock(each, async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("@/design", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("@/core/platform/device-clipboard", () => ({ writeDeviceClipboard: () => undefined }));
vi.mock("@/i18n/Provider", () => ({ useLanguageUpdates: () => undefined }));
vi.mock("@/nav/accessory/store", () => ({ useShell: { setState: () => undefined } }));
vi.mock("@/release", () => ({ RELEASE: { chat: { reactions: true } } }));
vi.mock("@/state/celebration-holds", () => ({ useHoldCelebrations: () => undefined }));
vi.mock("@/features/sidechats/store", () => ({ useSideChats: { getState: () => ({ current: null }) } }));
vi.mock("../../ui/useFontScale", () => ({ useFontScale: () => 1 }));
vi.mock("../../../modules/sylo-select", () => ({ SyloSelect: {} }));
vi.mock("./copy-message", () => ({ copyMessageWords: () => undefined }));
vi.mock("./delete-message", () => ({ deleteItems: () => [] }));
vi.mock("./hold-motion", () => ({}));
vi.mock("./jump-to-replied", () => ({ jumpToReplied: () => undefined }));
vi.mock("./live-chat", () => ({ canDeleteLive: () => false }));
vi.mock("./MenuRow", () => ({ MenuRow: () => null, menuKeys: () => undefined, useFirstItemFocus: () => undefined }));
vi.mock("./store", async () => {
  const { create } = await import("zustand");
  return {
    // Chat's own store, as far as a reply and Select go into it
    useChat: create((set) => ({
      reference: null,
      selecting: null,
      selectReply: null,
      setReference: (reference: unknown) => set({ reference }),
      setSelecting: (id: string | null, _at: unknown, _from: unknown, reply?: unknown) => set({ selecting: id, selectReply: id === null ? null : reply }),
    })),
  };
});

const { createThreadStore } = await import("@/apps/code/data/scopeStore");
const { messageActions, replyTo } = await import("./MessageMenu");
const { offerSelected } = await import("./selected-words");
const { SelectingDone } = await import("./SelectingDone");
const { useChat } = await import("./store");
const { ThreadScope } = await import("./thread-scope");

type Store = ReturnType<typeof createThreadStore>;
const chat = useChat as unknown as Store;
const message = { id: "s:m-1", who: "sylo" as const, text: "Booked for 8, by the window." };
const threadOf = (store: Store) => ({
  store,
  can: { hold: true, report: false, remove: false },
  reference: () => (store === chat ? undefined : { store, chat: "session-1" }),
  focus: () => undefined,
  jump: () => undefined,
});
const select = (store: Store) =>
  messageActions(message, threadOf(store))
    .find((action) => action.key === "select")
    ?.run();

let root: HookRoot;
let stop: () => void;
beforeEach(() => {
  drawn.platform.OS = "web";
  drawn.buttons = [];
  chat.setState({ reference: null, selecting: null });
  root = hookRoot();
  stop = offerSelected(() => "for 8");
});
afterEach(() => {
  stop();
  root.unmount();
});

/** The bar Select turns the composer of `store`'s thread into: its buttons, by name. */
const bar = (store: Store): Map<string | undefined, Press> => {
  drawn.buttons = [];
  root.render(createElement(ThreadScope.Provider, { value: { store, trusted: store === chat } }, createElement(SelectingDone)));
  return new Map(drawn.buttons.map((button) => [button.accessibilityLabel, button]));
};

describe("Reply in Chat's Select", () => {
  it("stands beside Done, ends Select, and quotes the words selected", () => {
    select(chat);
    const buttons = bar(chat);
    expect([...buttons.keys()]).toEqual(["Reply", "Done selecting"]);
    buttons.get("Reply")?.onPressIn?.();
    stop();
    buttons.get("Reply")?.onPress?.();
    expect(chat.getState().selecting).toBeNull();
    expect(chat.getState().reference).toMatchObject({ messageId: "s:m-1", label: "for 8", selected: "for 8" });
  });

  it("is not on Android, where Done is alone and a reply from the menu quotes the message", () => {
    drawn.platform.OS = "android";
    select(chat);
    expect([...bar(chat).keys()]).toEqual(["Done selecting"]);
    messageActions(message, threadOf(chat))
      .find((action) => action.key === "reply")
      ?.run();
    expect(chat.getState().reference).toMatchObject({ messageId: "s:m-1", label: message.text });
    expect(chat.getState().reference).not.toHaveProperty("selected");
  });
});

describe("a coding session, whose store takes no reply to a part of a message", () => {
  it("has Done alone in Select", () => {
    const session = createThreadStore([]);
    select(session);
    expect(session.getState().selecting).toBe("s:m-1");
    expect(session.getState()).not.toHaveProperty("selectReply");
    const buttons = bar(session);
    expect([...buttons.keys()]).toEqual(["Done selecting"]);
    buttons.get("Done selecting")?.onPress?.();
    expect(session.getState().selecting).toBeNull();
  });

  it("quotes the message whatever is selected in it, as the Reply beside a bubble asks", () => {
    const session = createThreadStore([]);
    replyTo(message, threadOf(session), "for 8");
    expect(session.getState().reference).toMatchObject({ messageId: "s:m-1", label: message.text });
    expect(session.getState().reference).not.toHaveProperty("selected");
    replyTo(message, threadOf(chat), "for 8");
    expect(chat.getState().reference).toMatchObject({ label: "for 8", selected: "for 8" });
  });
});
