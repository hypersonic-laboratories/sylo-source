// Words sent while no chat is linked (a cold start's wait for the cache, before the connection is made) are kept in memory, drawn as messages on their way, and
// sent once, in order, by the chat that links; sign-out drops them. The composer's own send (the real `useChat.send`) is run, the native modules a screen reaches
// are stood in for as in ./draft-tapped.test.ts, and the app is a release build, whose send never falls into the sample chat.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// the app is a release build here (the code behind `__DEV__`, the sample data, stays off), and the pictures it `require`s are stand-ins
await vi.hoisted(async () => {
  (globalThis as { __DEV__?: boolean }).__DEV__ = false;
  (await import("./asset-requires.fixtures.ts")).stubAssetRequires();
});
vi.mock("@legendapp/list/keyboard", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("@legendapp/list/react-native", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("@shopify/react-native-skia", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-application", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-asset", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-audio", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-blur", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-camera", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-clipboard", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-constants", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-device", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-document-picker", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-file-system", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-font", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-localization", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-glass-effect", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-haptics", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-image", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-image-manipulator", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-linear-gradient", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-linking", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-local-authentication", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-notifications", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-router", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-router/build/fork/getStateFromPath-forks", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-router/build/global-state/routeInfoCache", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-router/build/global-state/routing", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-router/build/global-state/store", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-router/build/react-navigation/routers/TabRouter", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-router/ui", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-router/unstable-native-tabs", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-screen-orientation", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-secure-store", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-sharing", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-splash-screen", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-status-bar", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-symbols", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-updates", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-video", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo-web-browser", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("expo/dom", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("react-native", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("react-native-gesture-handler", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("react-native-keyboard-controller", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("react-native-reanimated", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("react-native-safe-area-context", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("react-native-screens", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("react-native-svg", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("react-native-web", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("react-native-webrtc", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("react-native-worklets", async () => (await import("./native-stand-in.fixtures.ts")).any);
vi.mock("@/features/mepedia/mock", async () => (await import("./native-stand-in.fixtures.ts")).any);
// every call of the hook that reads a store, kept so a test can run the read a client render makes (renderToStaticMarkup runs only the server's)
const externalStoreCalls = vi.hoisted(() => [] as unknown[][]);
vi.mock("react", async (original) => {
  const actual = await original<typeof import("react")>();
  const useSyncExternalStore = ((...args: Parameters<typeof actual.useSyncExternalStore>) => {
    externalStoreCalls.push(args);
    return actual.useSyncExternalStore(...args);
  }) as typeof actual.useSyncExternalStore;
  return { ...actual, default: { ...actual, useSyncExternalStore }, useSyncExternalStore };
});

import type { ChatStore as CoreChat } from "../../core/chat/store.ts";
import { useSession } from "../../session/session.ts";
import { getDraft, setDraft } from "./draft";
import { attach, endLive, HELD_SENDS_LIMIT, heldSends, isLive, showThread } from "./live-chat.ts";
import "./link.ts";
import { useChat } from "./store";

const linkable = () => {
  const send = vi.fn();
  const live = { send, steer: vi.fn(), getSnapshot: () => ({ items: [], cards: [], runs: [] }) } as unknown as CoreChat;
  return { send, live };
};

function say(text: string) {
  setDraft(text);
  useChat.getState().send();
}

beforeEach(() => {
  endLive();
  setDraft("");
  useChat.setState({ items: [], activeTurnId: null, queue: [] });
  useSession.setState({ loaded: false, credential: undefined });
});
afterEach(() => endLive());

describe("words sent with no chat linked go once it links, once", () => {
  it("keeps two sends, draws each as a message on its way, empties the field, and never takes the sample chat's branch", () => {
    expect(isLive()).toBe(false);
    say("one");
    say("two");
    expect(heldSends().map((held) => held.text)).toEqual(["one", "two"]);
    expect(getDraft()).toBe("");
    const rows = useChat.getState().items;
    expect(rows.map((row) => [row.kind, row.kind === "user" ? row.text : "", row.kind === "user" ? row.delivery : ""])).toEqual([
      ["user", "one", "sending"],
      ["user", "two", "sending"],
    ]);
    // the sample chat would have started a turn for them
    expect(useChat.getState().activeTurnId).toBeNull();
    expect(useChat.getState().queue).toEqual([]);
  });

  it("sends them in order to the chat that links, and a second link sends nothing", () => {
    say("one");
    say("two");
    const ids = heldSends().map((held) => held.clientMessageId);
    expect(new Set(ids).size).toBe(2);
    const first = linkable();
    attach(first.live, vi.fn(), "user-1");
    // each goes under the id it was held with, the id its kept copy has (core/chat/kept-outbox.ts)
    expect(first.send.mock.calls).toEqual([
      ["one", { clientMessageId: ids[0] }],
      ["two", { clientMessageId: ids[1] }],
    ]);
    expect(heldSends()).toEqual([]);
    const second = linkable();
    attach(second.live, vi.fn(), "user-1");
    expect(second.send).not.toHaveBeenCalled();
    expect(first.send).toHaveBeenCalledTimes(2);
  });

  it("keeps the words selected in the message it answers, from the composer's strip to the chat that links", () => {
    useChat.setState({ reference: { kind: "reply", label: "for 8", chat: "main", messageId: "s:said-2", who: "sylo", selected: "for\n8" } });
    say("make it 9");
    const send = vi.fn();
    attach(
      { send, steer: vi.fn(), getSnapshot: () => ({ items: [{ key: "s:said-2", seq: 2 }], cards: [], runs: [] }) } as unknown as CoreChat,
      vi.fn(),
      "user-1",
    );
    expect(send.mock.calls[0]?.[1]).toMatchObject({ replyTo: { messageId: "said-2", quote: "for 8", selected: "for\n8" } });
  });

  it("ends Select with a send, and with it the reply to the words selected", () => {
    const reply = vi.fn();
    useChat.getState().setSelecting("s:said-2", null, null, reply);
    expect(useChat.getState()).toMatchObject({ selecting: "s:said-2", selectReply: reply });
    say("make it 9");
    expect(useChat.getState()).toMatchObject({ selecting: null, selectReply: null });
  });

  it("goes to the side chat it was written in", () => {
    showThread("side-1");
    say("one");
    expect(heldSends()[0]?.thread).toBe("side-1");
    const id = heldSends()[0]?.clientMessageId;
    const chat = linkable();
    attach(chat.live, vi.fn(), "user-1");
    expect(chat.send.mock.calls).toEqual([["one", { thread: "side-1", clientMessageId: id }]]);
  });

  it("drops what was held at sign-out, and holds nothing for a signed-out person", () => {
    useSession.setState({ loaded: true, credential: { kind: "session", session: "s", user: "u" } });
    say("mine");
    expect(heldSends()).toHaveLength(1);
    endLive();
    expect(heldSends()).toEqual([]);
    useSession.setState({ loaded: true, credential: undefined });
    say("nobody's");
    expect(heldSends()).toEqual([]);
    const next = linkable();
    attach(next.live, vi.fn(), "user-2");
    expect(next.send).not.toHaveBeenCalled();
  });

  it("keeps no more than a cold start could say", () => {
    for (let at = 0; at < HELD_SENDS_LIMIT + 5; at += 1) say(`m${at}`);
    expect(heldSends()).toHaveLength(HELD_SENDS_LIMIT);
    expect(heldSends()[0]?.text).toBe("m0");
  });
});
