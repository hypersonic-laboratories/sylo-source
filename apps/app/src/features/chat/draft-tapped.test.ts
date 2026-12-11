// An unedited draft a quick reply offered is a tap, however it is sent (client protocol, rule 269): the composer marks it, an edit, a clear or words joined to
// another draft are the person's own, and the send from the composer (the real `useChat.send`) names the block the words came from. The native modules a screen
// reaches are stood in for, as in ./asks-wiring.test.ts.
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
import { type ClientFrame, type ServerFrame, TAPPED_MINOR } from "@sylo/protocol/client/frames";
import type { SocketLike } from "../../core/chat/connection.ts";
import { ChatStore, type ChatStore as CoreChat } from "../../core/chat/store.ts";
import { draftTappedOn, markDraftOffered, setDraft } from "./draft";
import { attach, endLive } from "./live-chat.ts";
import { useChat } from "./store";

beforeEach(() => setDraft(""));
afterEach(() => endLive());

describe("the composer's offered words", () => {
  it("are a tap while the field holds exactly them", () => {
    setDraft("Book it.");
    markDraftOffered("s:said-2:0", "Book it.");
    expect(draftTappedOn()).toBe("s:said-2:0");
  });

  it("are the person's own once edited, emptied or replaced", () => {
    setDraft("Book it.");
    markDraftOffered("s:said-2:0", "Book it.");
    setDraft("Book it for two.");
    expect(draftTappedOn()).toBeUndefined();
    setDraft("Book it.");
    expect(draftTappedOn()).toBeUndefined();
    markDraftOffered("s:said-2:0", "Book it.");
    setDraft("");
    setDraft("Book it.");
    expect(draftTappedOn()).toBeUndefined();
  });

  it("are not marked when they were joined to a draft the person was writing", () => {
    setDraft("mine\nBook it.");
    markDraftOffered("s:said-2:0", "Book it.");
    expect(draftTappedOn()).toBeUndefined();
  });
});

describe("sending the composer", () => {
  const linked = () => {
    const send = vi.fn();
    attach({ send, steer: vi.fn(), getSnapshot: () => ({ items: [], cards: [], runs: [] }) } as unknown as CoreChat, vi.fn(), "user-1");
    return send;
  };

  it("sends an unedited offered draft marked as a tap on the block that offered it", () => {
    const send = linked();
    setDraft("Book it.");
    markDraftOffered("s:said-2:0", "Book it.");
    useChat.getState().send();
    expect(send.mock.calls).toEqual([["Book it.", { tapped: "said-2", clientMessageId: expect.any(String) }]]);
  });

  it("sends the same words as typed once the person has touched them", () => {
    const send = linked();
    setDraft("Book it.");
    markDraftOffered("s:said-2:0", "Book it.");
    setDraft("Book it!");
    useChat.getState().send();
    expect(send.mock.calls).toEqual([["Book it!", { clientMessageId: expect.any(String) }]]);
  });
});

// On the wire: a real chat connection of the minor that says what it tapped, and the frame the composer's send puts on the socket.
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
    for (const frame of frames) this.onmessage?.({ data: encodeServerFrame(frame, TAPPED_MINOR) });
  }
}

describe("the frame an offered draft goes out as", () => {
  const AT = Date.UTC(2026, 10, 5, 12, 0, 0);
  async function connected() {
    const sockets: FakeSocket[] = [];
    const store = new ChatStore({
      url: "wss://edge.example.com/connect",
      token: () => Promise.resolve("t".repeat(40)),
      socket: (url, protocols) => {
        const socket = new FakeSocket(url, protocols);
        sockets.push(socket);
        return socket;
      },
      newId: () => "c-1",
      random: () => 0.5,
      now: () => AT,
    });
    store.start();
    await vi.waitFor(() => expect(sockets.at(-1)).toBeDefined());
    const socket = sockets.at(-1) as FakeSocket;
    socket.accept();
    socket.receive(
      { type: "welcome", minor: TAPPED_MINOR, latestSeq: 1, serverMinor: TAPPED_MINOR },
      { type: "presence", state: "idle", since: AT },
      { type: "message", seq: 1, at: AT, from: "sylo", text: "Shall I book it?", messageId: "m-1" } as ServerFrame,
      { type: "pong" },
    );
    attach(store, vi.fn(), "acct");
    return socket;
  }
  const sends = (socket: FakeSocket) => socket.sent.filter((frame) => frame.type === "send");

  it("says it is a tap on the message that offered it, while the words are as offered", async () => {
    const socket = await connected();
    setDraft("Book it for two, in my name.");
    markDraftOffered("s:m-1:0", "Book it for two, in my name.");
    useChat.getState().send();
    expect(sends(socket)).toMatchObject([{ type: "send", text: "Book it for two, in my name.", tapped: "m-1" }]);
  });

  it("says nothing of a tap once the person has changed a word of it", async () => {
    const socket = await connected();
    setDraft("Book it for two, in my name.");
    markDraftOffered("s:m-1:0", "Book it for two, in my name.");
    setDraft("Book it for three, in my name.");
    useChat.getState().send();
    expect(sends(socket)).toHaveLength(1);
    expect(sends(socket)[0]).not.toHaveProperty("tapped");
  });
});
