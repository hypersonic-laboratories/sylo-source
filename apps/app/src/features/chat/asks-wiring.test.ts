// The screen's wiring of the asks, through the real `linkChat` -> `mirrorNow` -> `useChat` path (features/chat/link.ts), with the native modules a screen
// reaches stood in for: where a question shows is decided from the conversation's own snapshot (core/chat/asks-by-chat.ts), whatever the sidebar's list
// holds when the app launches, and each reader (the rows, the dock) is handed that same reading.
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

import { decodeClientFrame, encodeServerFrame } from "@sylo/protocol/client/codec";
import type { ClientFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { SocketLike } from "../../core/chat/connection.ts";
import { ChatStore } from "../../core/chat/store.ts";
import { useSideChats } from "../sidechats/store";
import { useOpenThreads } from "./approval/source";
import { linkChat } from "./link";
import { endLive, sendLive, showThread } from "./live-chat";
import { useChat } from "./store";

const AT = Date.UTC(2026, 9, 6, 12, 0, 0);
const MINOR = 201;

class FakeSocket implements SocketLike {
  readyState = 0;
  protocol = "";
  readonly sent: ClientFrame[] = [];
  onopen: SocketLike["onopen"] = null;
  onmessage: SocketLike["onmessage"] = null;
  onclose: SocketLike["onclose"] = null;
  onerror: SocketLike["onerror"] = null;
  readonly url: string;
  readonly protocols: string[];
  constructor(url: string, protocols: string[]) {
    this.url = url;
    this.protocols = protocols;
  }
  send(data: string): void {
    const decoded = decodeClientFrame(data);
    if (!decoded.ok) throw new Error(`refused: ${decoded.code}`);
    this.sent.push(decoded.frame);
  }
  close(): void {
    this.readyState = 3;
  }
  accept(): void {
    this.readyState = 1;
    this.protocol = "sylo";
    this.onopen?.({});
  }
  receive(...frames: ServerFrame[]): void {
    for (const frame of frames) this.onmessage?.({ data: encodeServerFrame(frame, MINOR) });
  }
}

const said = (seq: number, text: string, thread?: string): ServerFrame =>
  ({ type: "message", seq, at: AT + seq, from: "sylo", text, messageId: `m-${seq}`, ...(thread === undefined ? {} : { thread }) }) as ServerFrame;
const wrote = (seq: number, text: string, thread?: string): ServerFrame =>
  ({ type: "message", seq, at: AT + seq, from: "person", text, clientMessageId: `c-${seq}`, ...(thread === undefined ? {} : { thread }) }) as ServerFrame;
const question = (cardId: string, thread?: string): ServerFrame =>
  ({
    type: "card",
    cardId,
    kind: "choice",
    state: "open",
    title: "Which table?",
    options: [
      { id: "a", label: "Window" },
      { id: "b", label: "Bar" },
    ],
    multiple: false,
    ...(thread === undefined ? {} : { thread }),
  }) as ServerFrame;

/** The app launched on the main chat: side-1 holds a question, `cards` are the ones open, and the sidebar's list is still empty, as it is at launch. */
async function launched(cards: ServerFrame[] = [question("q-side", "side-1")]) {
  const sockets: FakeSocket[] = [];
  const store = new ChatStore({
    url: "wss://edge.example.com/connect",
    token: () => Promise.resolve("t".repeat(40)),
    socket: (url, protocols) => {
      const socket = new FakeSocket(url, protocols);
      sockets.push(socket);
      return socket;
    },
    newId: () => "msg",
    random: () => 0.5,
    now: () => AT,
  });
  store.start();
  await vi.waitFor(() => expect(sockets.at(-1)).toBeDefined());
  const socket = sockets.at(-1) as FakeSocket;
  socket.accept();
  socket.receive(
    { type: "welcome", minor: MINOR, latestSeq: 4, serverMinor: MINOR },
    { type: "presence", state: "idle", since: AT },
    wrote(1, "Anything today?"),
    said(2, "Nothing yet."),
    wrote(3, "Plan a dinner", "side-1"),
    said(4, "Which table?", "side-1"),
    ...cards,
    { type: "pong" },
  );
  useSideChats.setState({ threads: [], current: null });
  const unlink = linkChat(store, "acct");
  return { store, socket, unlink };
}

/** The open questions in the rows on screen: the reply each sits under, the question's id, and the words of that reply. */
const questions = () =>
  useChat
    .getState()
    .items.flatMap((row) =>
      row.kind === "assistant" ? (row.requests ?? []).filter((r) => r.answer === undefined).map((r) => [row.id, r.request.id, row.text] as const) : [],
    );

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval", "Date"] });
  vi.setSystemTime(AT);
});
afterEach(() => {
  endLive();
  vi.useRealTimers();
});

describe("the app launching with a side chat's question open and the sidebar's list still empty", () => {
  it("shows nothing of it in the main chat, and shows it under its own chat's reply once that chat is on screen", async () => {
    const t = await launched();
    expect(questions()).toEqual([]);
    expect(useChat.getState().asks).toBe(0);
    useSideChats.setState({ current: "side-1" });
    showThread("side-1");
    expect(questions()).toEqual([["s:m-4", "q-side", "Which table?"]]);
    expect(useChat.getState().asks).toBe(1);
    t.unlink();
  });

  it("is not settled by words written in the main chat: the server closes a chat's questions by the chat the words go to (rule 222)", async () => {
    const t = await launched();
    sendLive("Not today, thanks.");
    expect(t.store.getSnapshot().cards.map((card) => card.cardId)).toEqual(["q-side"]);
    expect([...t.store.getSnapshot().settledCards]).toEqual([]);
    t.unlink();
  });
});

describe("a question in a chat nobody can open", () => {
  it("shows in the chat on screen, where it can be answered: the rows are given the chats the conversation holds, not every chat", async () => {
    const t = await launched([question("q-lost", "side-9")]);
    expect(questions()).toEqual([["s:m-2", "q-lost", "Nothing yet."]]);
    expect(useChat.getState().asks).toBe(1);
    t.unlink();
  });
});

describe("the dock's reading of which chats can be opened", () => {
  /** What the dock's hook reads for this chat, as a render with no screen gives it. */
  const dockReads = (store: ChatStore) => {
    let seen: string[] = [];
    const Probe = () => {
      seen = [...useOpenThreads(store)];
      return null;
    };
    renderToStaticMarkup(createElement(Probe));
    return seen;
  };

  it("is the chats the conversation holds, and drops one being erased", async () => {
    const t = await launched();
    expect(dockReads(t.store)).toEqual(["side-1"]);
    t.store.eraseThread("side-1");
    expect(dockReads(t.store)).toEqual([]);
    t.unlink();
  });

  it("is read the same on the client, where a screen draws it: from the snapshot, and again whenever the conversation changes", async () => {
    const t = await launched();
    const Probe = () => {
      useOpenThreads(t.store);
      return null;
    };
    externalStoreCalls.length = 0;
    renderToStaticMarkup(createElement(Probe));
    const [subscribe, clientRead, serverRead] = externalStoreCalls.at(-1) as [
      (onChange: () => void) => () => void,
      () => ReadonlySet<string>,
      () => ReadonlySet<string>,
    ];
    expect([...clientRead()]).toEqual(["side-1"]);
    expect([...serverRead()]).toEqual(["side-1"]);
    const changed = vi.fn();
    const stop = subscribe(changed);
    t.socket.receive(said(5, "Anything else?", "side-2"));
    expect(changed).toHaveBeenCalled();
    expect([...clientRead()].sort()).toEqual(["side-1", "side-2"]);
    stop();
    t.unlink();
  });
});
