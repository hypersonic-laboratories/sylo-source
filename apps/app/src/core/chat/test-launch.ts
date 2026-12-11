// One launch of the app's chat, for tests of what outlives the app being killed: the app's own wiring (./use-chat.ts `chatStore`) run in a host
// (session/host.ts) on a shelf in memory, with the platform's WebSocket stood in for. A kill runs no cleanup and none of the launch's timers, and the next
// launch is a fresh module graph. The test file mocks `react-native` (with `Platform.OS`), the app's presence, the diagnostics and the health check.
import { ADVERTISED_CAPS, CAP_NAMES } from "@sylo/protocol/client/caps";
import { decodeClientFrame, encodeServerFrame } from "@sylo/protocol/client/codec";
import type { ClientFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { SESSION_MINOR } from "@sylo/protocol/client/session";
import { expect, vi } from "vitest";
import type { CacheSealer, CacheShelf } from "../cache/sealed-cache.ts";
import type { ChatStore } from "./store.ts";

export const AT = Date.UTC(2026, 11, 4, 9, 0, 0);
export const DAY_MS = 24 * 60 * 60 * 1000;
const URL_ = "wss://edge.example.com/connect";

/** A WebSocket that never touches the network: the platform's, as `new WebSocket(url, protocols)` makes it. */
export class FakeWebSocket {
  readyState = 0;
  protocol = "";
  binaryType = "arraybuffer";
  readonly sent: ClientFrame[] = [];
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  send(data: string): void {
    const decoded = decodeClientFrame(data);
    if (!decoded.ok) {
      throw new Error(`the app wrote a frame the server would refuse: ${decoded.code}`);
    }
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
    for (const frame of frames) {
      this.onmessage?.({ data: encodeServerFrame(frame, { minor: SESSION_MINOR, caps: new Set(CAP_NAMES) }) });
    }
  }
}

export function memoryShelf(): CacheShelf {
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
export const SEALER: CacheSealer = { owner: "account-a.device-1", seal: (_slot, plaintext) => plaintext, open: (_slot, envelope) => envelope };

export const welcome = (latestSeq = 0): ServerFrame[] => [
  { type: "welcome", minor: SESSION_MINOR, latestSeq, serverMinor: SESSION_MINOR, caps: ADVERTISED_CAPS.filter((cap) => cap !== "guest_view") },
  { type: "presence", state: "idle", since: AT },
  { type: "pong" },
];

/** Every microtask queued so far has run: a token's answer, a socket made after it. */
export async function settle(): Promise<void> {
  for (let n = 0; n < 50; n += 1) {
    await Promise.resolve();
  }
}

/**
 * One launch of the app on `shelf`: the cache opened with this device's seal (or, with `cacheLater`, only when `openCache` is called, as a device slow to open
 * its keys does), and (unless `chat` is false) the chat built and started as the app builds it.
 */
export async function launch(shelf: CacheShelf, { chat = true, cacheLater = false }: { readonly chat?: boolean; readonly cacheLater?: boolean } = {}) {
  vi.resetModules();
  const sockets: FakeWebSocket[] = [];
  vi.stubGlobal(
    "WebSocket",
    class extends FakeWebSocket {
      constructor() {
        super();
        sockets.push(this);
      }
    },
  );
  const cache = await import("../cache/cache.ts");
  const openCache = () => expect(cache.openCache(SEALER, shelf)).toBe(true);
  if (!cacheLater) {
    openCache();
  }
  let store: ChatStore | undefined;
  if (chat) {
    const { createHost } = await import("../../session/host.ts");
    const { chatStore } = await import("./use-chat.ts");
    createHost((h) => {
      store = chatStore(h, { url: URL_, token: async () => "t".repeat(40) });
    }).run();
    await settle();
  }
  const sent = (type: ClientFrame["type"]) => sockets.flatMap((socket) => socket.sent.filter((frame) => frame.type === type));
  return {
    cache,
    openCache,
    sockets,
    sent,
    get store(): ChatStore {
      if (store === undefined) {
        throw new Error("this launch built no chat");
      }
      return store;
    },
    /** The process ends here: no cleanup runs, no timer of it fires, no socket of it says another word. */
    kill: () => {
      // clearing the fake timers puts their clock back to the wall clock it started from: the test's own time goes on as it was
      const now = Date.now();
      vi.clearAllTimers();
      vi.setSystemTime(now);
      for (const socket of sockets) {
        socket.onopen = null;
        socket.onmessage = null;
        socket.onclose = null;
        socket.onerror = null;
      }
    },
  };
}

/** The ids of the person's rows on their way, with their words. */
export const onTheirWay = (store: ChatStore) =>
  store.getSnapshot().items.flatMap((item) => (item.kind === "person" && item.status === "sending" ? [{ id: item.key.slice(2), text: item.text }] : []));
