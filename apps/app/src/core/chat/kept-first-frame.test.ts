import { PROTOCOL_MINOR } from "@sylo/protocol/client/frames";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CacheSealer, CacheShelf } from "../cache/sealed-cache.ts";
import { CHAT_SLOT, KEPT_VERSION, type KeptChat } from "./kept-chat.ts";

// biome-ignore-start lint/style/useNamingConvention: the modules' own names
vi.mock("react-native", () => ({ AppState: { addEventListener: () => ({ remove: () => undefined }) }, Platform: { OS: "android" } }));
vi.mock("react-native-mmkv", () => ({ createMMKV: () => ({}) }));
// biome-ignore-end lint/style/useNamingConvention: the modules' own names
vi.mock("../diagnostics/start.ts", () => ({ chatObserver: undefined }));

function shelf(): CacheShelf {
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
const sealer: CacheSealer = { owner: "a.d1", seal: (_slot, plaintext) => plaintext, open: (_slot, envelope) => envelope };

const kept: KeptChat = {
  v: KEPT_VERSION,
  minor: PROTOCOL_MINOR,
  frames: [{ type: "message", seq: 2, at: Date.UTC(2026, 9, 22, 9, 0, 0), from: "sylo", text: "the newest", messageId: "m-2" }],
  reactions: [],
  syloReactions: [],
  threads: [],
  lastSeq: 2,
};

/** Each test gets the app's own hold fresh: it is one per launch. */
async function launch() {
  vi.resetModules();
  const cache = await import("../cache/cache.ts");
  const hold = await import("./first-frame.ts");
  const chat = await import("./use-chat.ts");
  return { cache, hold, chat };
}

beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
afterEach(() => vi.useRealTimers());

describe("what the launch screen hears from the kept chat", () => {
  it("nothing while the cache is not open: the keys are still opening", async () => {
    const { hold, chat } = await launch();
    expect(chat.readKeptChat()).toBeUndefined();
    expect(hold.firstFrame.state()).toEqual(hold.HOLDING);
  });

  it("that the chat has rows, when the cache opens with a kept chat", async () => {
    const { cache, hold, chat } = await launch();
    cache.openCache(sealer, shelf());
    cache.writeCached(CHAT_SLOT, kept);
    expect(chat.readKeptChat()?.frames).toHaveLength(1);
    expect(hold.firstFrame.state()).toEqual({ ...hold.HOLDING, kept: "found" });
  });

  it("that there is none, when the cache opens with no kept chat", async () => {
    const { cache, hold, chat } = await launch();
    cache.openCache(sealer, shelf());
    expect(chat.readKeptChat()).toBeUndefined();
    expect(hold.firstFrame.state()).toEqual({ kind: "revealed", by: "none" });
  });

  it("that there is none, when the kept chat holds no rows", async () => {
    const { cache, hold, chat } = await launch();
    cache.openCache(sealer, shelf());
    cache.writeCached(CHAT_SLOT, { ...kept, frames: [] });
    chat.readKeptChat();
    expect(hold.firstFrame.state()).toEqual({ kind: "revealed", by: "none" });
  });
});
