// What keeping the chat on the device costs while a reply streams. The kept copy holds only stored messages, their reactions, the thread names and what
// is open (./kept-chat.ts), so a reply being written changes nothing in it: the slot is not written again until something kept changes. On the desktop
// each write seals the whole chat in a synchronous request to the native side, so a write per 800 ms of a stream blocks the page for nothing.
import { decodeClientFrame, encodeServerFrame } from "@sylo/protocol/client/codec";
import type { ClientFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeCache, openCache, WRITE_AFTER_MS } from "../cache/cache.ts";
import type { CacheSealer, CacheShelf } from "../cache/sealed-cache.ts";
import type { SocketLike } from "./connection.ts";
import { CHAT_SLOT } from "./kept-chat.ts";
import { ChatStore } from "./store.ts";
import { keepChat } from "./use-chat.ts";

// biome-ignore-start lint/style/useNamingConvention: the modules' own names
vi.mock("react-native", () => ({ AppState: { addEventListener: () => ({ remove: () => undefined }) }, Platform: { OS: "web" } }));
vi.mock("react-native-mmkv", () => ({ createMMKV: () => ({}) }));
// biome-ignore-end lint/style/useNamingConvention: the modules' own names
vi.mock("../diagnostics/start.ts", () => ({ chatObserver: undefined }));

const AT = Date.UTC(2026, 10, 20, 9, 0, 0);

class FakeSocket implements SocketLike {
  readyState = 0;
  protocol = "";
  readonly sent: ClientFrame[] = [];
  onopen: SocketLike["onopen"] = null;
  onmessage: SocketLike["onmessage"] = null;
  onclose: SocketLike["onclose"] = null;
  onerror: SocketLike["onerror"] = null;
  send(data: string): void {
    const decoded = decodeClientFrame(data);
    if (decoded.ok) {
      this.sent.push(decoded.frame);
    }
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
    for (const frame of frames) {
      this.onmessage?.({ data: encodeServerFrame(frame) });
    }
  }
}

function memoryShelf(): CacheShelf {
  const entries = new Map<string, Uint8Array | string>();
  return {
    getBytes: (key) => {
      const value = entries.get(key);
      return value instanceof Uint8Array ? value : undefined;
    },
    setBytes: (key, value) => void entries.set(key, value),
    getText: (key) => {
      const value = entries.get(key);
      return typeof value === "string" ? value : undefined;
    },
    setText: (key, value) => void entries.set(key, value),
    remove: (key) => void entries.delete(key),
    clear: () => entries.clear(),
  };
}

/** The seals of the chat's slot: one per write of the kept chat. */
let chatSeals = 0;
const sealer: CacheSealer = {
  owner: "a.d1",
  seal: (slot, plaintext) => {
    if (slot === CHAT_SLOT) {
      chatSeals += 1;
    }
    return plaintext.slice();
  },
  open: (_slot, envelope) => envelope.slice(),
};

const message = (seq: number): ServerFrame =>
  (seq % 2 === 0
    ? { type: "message", seq, at: AT + seq, from: "sylo", text: `answer ${seq}`, messageId: `m-${seq}` }
    : { type: "message", seq, at: AT + seq, from: "person", text: `question ${seq}`, clientMessageId: `c-${seq}` }) as ServerFrame;

/** A chat synced with 40 messages and kept once, its Sylo thinking about the next reply. */
async function syncedChat() {
  let socket: FakeSocket | undefined;
  let next = 0;
  const store = new ChatStore({
    url: "wss://edge.example.com/connect",
    token: () => Promise.resolve("t".repeat(40)),
    socket: () => {
      socket = new FakeSocket();
      return socket;
    },
    newId: () => `id-${++next}`,
    random: () => 0.5,
    now: () => AT,
  });
  const stop = keepChat(store);
  store.start();
  await vi.waitFor(() => expect(socket).toBeDefined());
  const open = socket as FakeSocket;
  open.accept();
  open.receive(
    { type: "welcome", minor: 30, latestSeq: 40, serverMinor: 30 },
    ...Array.from({ length: 40 }, (_, n) => message(n + 1)),
    { type: "presence", state: "idle", since: AT },
    { type: "pong" },
  );
  expect(store.getSnapshot().hasSynced).toBe(true);
  open.receive({ type: "presence", state: "thinking", since: AT });
  vi.advanceTimersByTime(WRITE_AFTER_MS);
  return { store, socket: open, stop };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  chatSeals = 0;
  openCache(sealer, memoryShelf());
});
afterEach(() => {
  closeCache({ wipe: true });
  vi.useRealTimers();
});

describe("keeping the chat while a reply streams", () => {
  // breaks when every change of the chat (a streamed word included) arms the write, though nothing kept changed
  it("writes nothing for a reply streamed for 20 seconds, and keeps the reply once it is stored", async () => {
    const { store, socket, stop } = await syncedChat();
    chatSeals = 0;
    // 250 words, one each 80 ms (the chat's draws while a reply streams)
    for (let n = 0; n < 250; n++) {
      socket.receive({ type: "delta", messageId: "m-42", text: `word${n} `, turn: "turn-42" });
      vi.advanceTimersByTime(80);
    }
    expect(store.getSnapshot().items.length).toBe(41);
    expect(chatSeals).toBe(0);
    socket.receive({ type: "message", seq: 42, at: AT + 42, from: "sylo", text: "the whole reply", messageId: "m-42", turn: "turn-42" } as ServerFrame);
    vi.advanceTimersByTime(WRITE_AFTER_MS);
    expect(chatSeals).toBe(1);
    stop();
    store.stop();
  });

  // breaks when the size check and the seal each turn the whole chat into text
  it("turns the kept chat into text once for each write", async () => {
    const { store, socket, stop } = await syncedChat();
    const stringify = vi.spyOn(JSON, "stringify");
    socket.receive(message(42));
    vi.advanceTimersByTime(WRITE_AFTER_MS);
    const ofTheChat = stringify.mock.calls.filter(([value]) => typeof value === "object" && value !== null && "frames" in value).length;
    stringify.mockRestore();
    expect(ofTheChat).toBe(1);
    stop();
    store.stop();
  });
});
