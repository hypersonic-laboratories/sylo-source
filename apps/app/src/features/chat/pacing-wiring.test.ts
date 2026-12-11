// The pacing of what arrives (features/chat/pacing.ts) as link.ts wires it to the app leaving and coming back, through the real `linkChat` -> `mirrorNow` -> `useChat`
// path: a burst of your Sylo's whole messages that arrives while the app is out of sight (or is drawn first after the return) shows at once; a live one while it is
// in front keeps its beats, also after a trip that kept the connection and changed nothing in the snapshot.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const appState = vi.hoisted(() => ({ listener: undefined as ((state: string) => void) | undefined }));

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

vi.mock("@/core/app-presence-platform", async () => {
  const { createAppPresence } = await import("@/core/app-presence");
  return {
    appPresence: createAppPresence({
      onState: (listener) => {
        appState.listener = listener;
        return () => undefined;
      },
      later: (ms, run) => {
        const timer = setTimeout(run, ms);
        return () => clearTimeout(timer);
      },
    }),
  };
});

import { decodeClientFrame, encodeServerFrame } from "@sylo/protocol/client/codec";
import type { ClientFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { appPresence } from "@/core/app-presence-platform";
import type { SocketLike } from "../../core/chat/connection.ts";
import { ChatStore } from "../../core/chat/store.ts";
import { useSideChats } from "../sidechats/store";
import { linkChat } from "./link";
import { endLive } from "./live-chat";
import { BEAT_MS } from "./pacing";
import { useChat } from "./store";

const AT = Date.UTC(2026, 9, 6, 12, 0, 0);
const MINOR = 201;

class FakeSocket implements SocketLike {
  readyState = 0;
  protocol = "";
  onopen: SocketLike["onopen"] = null;
  onmessage: SocketLike["onmessage"] = null;
  onclose: SocketLike["onclose"] = null;
  onerror: SocketLike["onerror"] = null;
  send(data: string): void {
    const decoded = decodeClientFrame(data);
    if (!decoded.ok) throw new Error(`refused: ${decoded.code}`);
    void (decoded.frame satisfies ClientFrame);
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

const said = (seq: number, text: string): ServerFrame => ({ type: "message", seq, at: AT + seq, from: "sylo", text, messageId: `m-${seq}` }) as ServerFrame;
/** Three whole messages of your Sylo's, as a burst. */
const burst = (): ServerFrame[] => [said(5, "One."), said(6, "Two."), said(7, "Three.")];
/** The replies on screen. */
const replies = () => useChat.getState().items.filter((row) => row.id.startsWith("s:m-")).length;

/** A caught-up chat that has been drawn once, linked to the screen. */
async function launched() {
  const sockets: FakeSocket[] = [];
  const store = new ChatStore({
    url: "wss://edge.example.com/connect",
    token: () => Promise.resolve("t".repeat(40)),
    socket: () => {
      const socket = new FakeSocket();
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
    { type: "welcome", minor: MINOR, latestSeq: 2, serverMinor: MINOR },
    { type: "presence", state: "idle", since: AT },
    said(1, "Hello."),
    said(2, "Nothing yet."),
    { type: "pong" },
  );
  useSideChats.setState({ threads: [], current: null });
  const unlink = linkChat(store, "acct");
  vi.advanceTimersByTime(100);
  return { socket, unlink };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval", "Date"] });
  vi.setSystemTime(AT);
});
afterEach(() => {
  endLive();
  vi.useRealTimers();
});

describe("a burst of your Sylo's messages and the app leaving and coming back", () => {
  it("keeps its beats while the app is in front", async () => {
    const t = await launched();
    expect(replies()).toBe(2);
    t.socket.receive(...burst());
    vi.advanceTimersByTime(100);
    expect(replies()).toBe(3);
    vi.advanceTimersByTime(3 * BEAT_MS);
    expect(replies()).toBe(5);
    t.unlink();
  });

  it("shows at once what is drawn while the app is out of sight", async () => {
    const t = await launched();
    appState.listener?.("background");
    t.socket.receive(...burst());
    vi.advanceTimersByTime(100);
    expect(replies()).toBe(5);
    appState.listener?.("active");
    t.unlink();
  });

  it("shows at once what first draws in the frame after the return: the app was out of sight when it arrived", async () => {
    const t = await launched();
    appState.listener?.("background");
    t.socket.receive(...burst());
    appState.listener?.("active");
    vi.advanceTimersByTime(100);
    expect(replies()).toBe(5);
    t.unlink();
  });

  it("is live again after a trip that kept the connection and changed nothing in the snapshot: the return itself is drawn", async () => {
    const unkeep = appPresence.keep(() => true);
    const unneed = appPresence.needs(() => true);
    const t = await launched();
    appState.listener?.("background");
    expect(appPresence.isHidden()).toBe(true);
    appState.listener?.("active");
    vi.advanceTimersByTime(2000);
    t.socket.receive(...burst());
    vi.advanceTimersByTime(100);
    expect(replies()).toBe(3);
    t.unlink();
    unkeep();
    unneed();
  });
});
