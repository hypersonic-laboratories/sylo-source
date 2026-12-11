import { PROTOCOL_MINOR, type SigninFrame } from "@sylo/protocol/client/frames";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeCache, openCache, readCached, WRITE_AFTER_MS, writeCached } from "../cache/cache.ts";
import type { CacheSealer, CacheShelf } from "../cache/sealed-cache.ts";
import { CHAT_SLOT, isKeptChat, KEPT_VERSION, type KeptChat } from "./kept-chat.ts";
import { ChatStore, type SigninReplies } from "./store.ts";
import {
  DECLINES_KEPT_MS,
  DECLINES_SLOT,
  KEEP_BACK_MS,
  keepChat,
  keepDeclinedWaits,
  keepSigninReplies,
  readKeptChat,
  restoreWhenCacheOpens,
  SIGNIN_REPLIES_KEPT_MS,
  SIGNIN_REPLIES_SLOT,
  writeKeptChat,
} from "./use-chat.ts";

// biome-ignore-start lint/style/useNamingConvention: the modules' own names
vi.mock("react-native", () => ({ AppState: { addEventListener: () => ({ remove: () => undefined }) }, Platform: { OS: "android" } }));
vi.mock("react-native-mmkv", () => ({ createMMKV: () => ({}) }));
// biome-ignore-end lint/style/useNamingConvention: the modules' own names
vi.mock("../diagnostics/start.ts", () => ({ chatObserver: undefined }));

/** A shelf in memory, and a seal that changes nothing. */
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

const AT = Date.UTC(2026, 9, 22, 9, 0, 0);
const kept: KeptChat = {
  v: KEPT_VERSION,
  minor: PROTOCOL_MINOR,
  frames: [{ type: "message", seq: 2, at: AT, from: "sylo", text: "the newest", messageId: "m-2" }],
  reactions: [],
  syloReactions: [],
  threads: [],
  lastSeq: 2,
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  openCache(sealer, shelf());
});
afterEach(() => {
  closeCache({ wipe: true });
  vi.useRealTimers();
});

describe("keeping the chat", () => {
  it("puts a chat drawn from what was kept back on the shelf once its first frames are drawn, though nothing changed", () => {
    expect(isKeptChat(kept)).toBe(true);
    writeCached(CHAT_SLOT, kept);
    const restored = readKeptChat();
    expect(restored).toBeDefined();
    // taken off the shelf as it was read
    expect(readCached(CHAT_SLOT, isKeptChat)).toBeUndefined();
    const store = new ChatStore({
      url: "wss://edge.test/connect",
      token: async () => "t",
      newId: () => "id",
      random: () => 0.5,
      kept: restored,
    } as unknown as ConstructorParameters<typeof ChatStore>[0]);
    expect(store.getSnapshot().isRestored).toBe(true);
    const stop = keepChat(store);
    vi.advanceTimersByTime(KEEP_BACK_MS - 1);
    expect(readCached(CHAT_SLOT, isKeptChat)).toBeUndefined();
    vi.advanceTimersByTime(1);
    expect(readCached(CHAT_SLOT, isKeptChat)?.lastSeq).toBe(2);
    stop();
  });

  /** Just enough of a chat store to be kept: a snapshot that changes by reference, and what it would keep. */
  function fakeStore() {
    let snapshot = { isRestored: false, deletedMessages: [] as readonly unknown[], erasures: new Map<string, number>() };
    const listeners = new Set<() => void>();
    let lastSeq = 1;
    const store = {
      isKeepable: true,
      getSnapshot: () => snapshot,
      keepable: () => ({ ...kept, lastSeq }),
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    const change = (next: Partial<typeof snapshot>) => {
      snapshot = { ...snapshot, ...next };
      lastSeq += 1;
      for (const listener of listeners) {
        listener();
      }
    };
    return { store: store as unknown as ChatStore, change };
  }

  it("keeps a chat change a moment later, and a deleted message or an erased thread at once", () => {
    const { store, change } = fakeStore();
    const stop = keepChat(store);
    change({ isRestored: false });
    expect(readCached(CHAT_SLOT, isKeptChat)).toBeUndefined();
    vi.advanceTimersByTime(WRITE_AFTER_MS);
    expect(readCached(CHAT_SLOT, isKeptChat)?.lastSeq).toBe(2);
    change({ deletedMessages: [{ id: "m-1", words: "gone" }] });
    expect(readCached(CHAT_SLOT, isKeptChat)?.lastSeq).toBe(3);
    change({ erasures: new Map([["side", 4]]) });
    expect(readCached(CHAT_SLOT, isKeptChat)?.lastSeq).toBe(4);
    stop();
  });

  it("gives a chat that started before the cache opened what was kept, once it opens", () => {
    closeCache({ wipe: true });
    const keptShelf = shelf();
    openCache(sealer, keptShelf);
    writeCached(CHAT_SLOT, kept);
    closeCache({ wipe: false });
    const store = new ChatStore({
      url: "wss://edge.test/connect",
      token: async () => "t",
      newId: () => "id",
      random: () => 0.5,
    } as unknown as ConstructorParameters<typeof ChatStore>[0]);
    const stop = restoreWhenCacheOpens(store);
    expect(store.getSnapshot().isRestored).toBe(false);
    openCache(sealer, keptShelf);
    expect(store.getSnapshot().isRestored).toBe(true);
    expect(store.keepable(20).frames.map((frame) => frame.seq)).toEqual([2]);
    stop();
  });

  it("gives a chat what was kept when the cache opened between the chat's start and this hook", () => {
    writeCached(CHAT_SLOT, kept);
    const store = new ChatStore({
      url: "wss://edge.test/connect",
      token: async () => "t",
      newId: () => "id",
      random: () => 0.5,
    } as unknown as ConstructorParameters<typeof ChatStore>[0]);
    const stop = restoreWhenCacheOpens(store);
    expect(store.getSnapshot().isRestored).toBe(true);
    stop();
  });

  it("leaves no older copy on the shelf when the chat is now too large to keep", () => {
    expect(writeKeptChat(() => kept)).toBe(true);
    expect(readCached(CHAT_SLOT, isKeptChat)).toBeDefined();
    const huge = { ...kept, frames: [{ ...kept.frames[0], text: "x".repeat(1_000_000) }] } as KeptChat;
    expect(writeKeptChat(() => huge)).toBe(false);
    expect(readCached(CHAT_SLOT, isKeptChat)).toBeUndefined();
  });

  it("keeps the words, with nothing open, when what is open alone is too large for the chat to be kept with it", () => {
    const open = Array.from({ length: 12 }, (_, index) => ({
      type: "card",
      cardId: `card-${index}`,
      kind: "approval",
      state: "open",
      action: "A".repeat(80_000),
    }));
    const asked: (number | undefined)[] = [];
    // a chat that cannot give its open items a budget: the last try asks for none
    const keep = (_side: number, openBudget?: number) => {
      asked.push(openBudget);
      return openBudget === 0 ? kept : { ...kept, open };
    };
    expect(writeKeptChat(keep)).toBe(true);
    expect(asked.at(-1)).toBe(0);
    const stored = readCached(CHAT_SLOT, isKeptChat);
    expect(stored?.frames).toEqual(kept.frames);
    expect(stored?.open).toBeUndefined();
  });
});

describe("what the kept chat gives up first when it does not all fit", () => {
  const card = (index: number, size = 160_000) => ({ type: "card", cardId: `card-${index}`, kind: "approval", state: "open", action: "A".repeat(size) });
  const side = (size: number) =>
    Array.from({ length: size }, (_, index) => ({
      type: "message",
      seq: 100 + index,
      at: AT,
      from: "sylo",
      text: "x".repeat(16_000),
      messageId: `s-${index}`,
      thread: "side-1",
    }));

  it("trades the older side messages for the open items first (20, then 6 a thread), then the open items for the words", () => {
    const asked: [number, number | undefined][] = [];
    // 20 side messages and 4 open cards are too large together; 6 side messages and the cards fit
    const keep = (sideCount: number, openBudget?: number) => {
      asked.push([sideCount, openBudget]);
      const frames = [...kept.frames, ...side(sideCount)] as KeptChat["frames"];
      return { ...kept, frames, ...(openBudget === 0 ? {} : { open: [card(1), card(2), card(3), card(4)] }) };
    };
    expect(writeKeptChat(keep as never)).toBe(true);
    expect(asked).toEqual([
      [20, undefined],
      [6, undefined],
    ]);
    const stored = readCached(CHAT_SLOT, isKeptChat);
    expect(stored).toBeDefined();
    expect(stored?.open).toHaveLength(4);
    expect(stored?.frames.filter((frame) => (frame as { thread?: string }).thread === "side-1")).toHaveLength(6);
  });

  it("drops the open items and keeps six side messages when the cards alone would not fit, and keeps nothing when the words alone do not", () => {
    const asked: [number, number | undefined][] = [];
    const open = Array.from({ length: 12 }, (_, index) => card(index, 80_000));
    const keep = (sideCount: number, openBudget?: number) => {
      asked.push([sideCount, openBudget]);
      return { ...kept, frames: [...kept.frames, ...side(sideCount)] as KeptChat["frames"], ...(openBudget === 0 ? {} : { open }) };
    };
    expect(writeKeptChat(keep as never)).toBe(true);
    expect(asked).toEqual([
      [20, undefined],
      [6, undefined],
      [6, 0],
    ]);
    const stored = readCached(CHAT_SLOT, isKeptChat);
    expect(stored).toBeDefined();
    expect(stored?.open).toBeUndefined();
    expect(stored?.frames.filter((frame) => (frame as { thread?: string }).thread === "side-1")).toHaveLength(6);
    // the words alone past the budget: nothing is kept, the older copy goes
    const words = { ...kept, frames: [{ ...kept.frames[0], text: "x".repeat(1_000_000) }] } as KeptChat;
    expect(writeKeptChat(() => words)).toBe(false);
    expect(readCached(CHAT_SLOT, isKeptChat)).toBeUndefined();
  });
});

describe("keeping a Not now across a restart of the app", () => {
  /** A store as far as the keeping goes: it tells the waits it holds and takes back what it is given. */
  function fake() {
    let tell: (waits: Readonly<Record<string, string>>) => void = () => undefined;
    const restored: Record<string, string>[] = [];
    const store = {
      watchDeclinedWaits: (listener: typeof tell) => {
        tell = listener;
        listener({});
        return () => undefined;
      },
      restoreDeclinedWaits: (waits: Record<string, string>) => void restored.push(waits),
    } as unknown as ChatStore;
    return { store, tell: (waits: Record<string, string>) => tell(waits), restored };
  }

  it("writes a held Not now, takes it back at the next launch, and lets go of it once settled", () => {
    let now = AT;
    const first = fake();
    const stop = keepDeclinedWaits(first.store, () => now);
    first.tell({ "run-1": "handover" });
    expect(readCached(DECLINES_SLOT, (value): value is object => typeof value === "object")).toEqual({ "run-1": { wait: "handover", at: AT } });
    stop();
    // the app was killed and opened again a minute later: the Not now comes back with the wait it was about
    now += 60_000;
    const second = fake();
    const stopSecond = keepDeclinedWaits(second.store, () => now);
    expect(second.restored).toEqual([{ "run-1": "handover" }]);
    // settled by a sync: nothing is kept
    second.tell({});
    expect(readCached(DECLINES_SLOT, (value): value is object => typeof value === "object")).toBeUndefined();
    stopSecond();
  });

  it("does not take back a Not now an hour old", () => {
    let now = AT;
    const first = fake();
    keepDeclinedWaits(first.store, () => now);
    first.tell({ "run-1": "handover" });
    now += DECLINES_KEPT_MS + 1;
    const second = fake();
    keepDeclinedWaits(second.store, () => now);
    expect(second.restored).toEqual([{}]);
  });
});

describe("keeping the person's answers and Not nows to sign-in requests across a restart", () => {
  /** A store as far as the keeping goes: it tells the replies it holds and takes back what it is given. */
  function fake() {
    let tell: (replies: SigninReplies) => void = () => undefined;
    const restored: SigninReplies[] = [];
    const store = {
      watchSigninReplies: (listener: typeof tell) => {
        tell = listener;
        listener({});
        return () => undefined;
      },
      // as the store does: what is taken back is held, and told
      restoreSigninReplies: (replies: SigninReplies) => {
        restored.push(replies);
        tell(replies);
      },
    } as unknown as ChatStore;
    return { store, tell: (replies: SigninReplies) => tell(replies), restored };
  }
  const reply = { "req-1": { kind: "decline" as const, wire: '{"type":"signin_decline","requestId":"req-1"}' } };
  const slot = () => readCached(SIGNIN_REPLIES_SLOT, (value): value is object => typeof value === "object");

  it("writes a held reply, takes it back at the next launch, and lets go of it once the request settles", () => {
    let now = AT;
    const first = fake();
    const stop = keepSigninReplies(first.store, () => now);
    first.tell(reply);
    expect(slot()).toEqual({ "req-1": { ...reply["req-1"], at: AT } });
    stop();
    now += 60_000;
    const second = fake();
    const stopSecond = keepSigninReplies(second.store, () => now);
    expect(second.restored).toEqual([reply]);
    second.tell({});
    expect(slot()).toBeUndefined();
    stopSecond();
  });

  it("does not take back a reply older than a request can stay open", () => {
    let now = AT;
    const first = fake();
    keepSigninReplies(first.store, () => now);
    first.tell(reply);
    now += SIGNIN_REPLIES_KEPT_MS + 1;
    const second = fake();
    keepSigninReplies(second.store, () => now);
    expect(second.restored).toEqual([{}]);
  });

  it("keeps how an answer was given beside its frame, and takes it back with it", () => {
    const now = AT;
    const answer = { "req-2": { kind: "answer" as const, how: "saved" as const, wire: '{"type":"signin_answer","requestId":"req-2","sealed":"x"}' } };
    const first = fake();
    keepSigninReplies(first.store, () => now);
    first.tell(answer);
    expect(slot()).toEqual({ "req-2": { ...answer["req-2"], at: AT } });
    const second = fake();
    keepSigninReplies(second.store, () => now);
    expect(second.restored).toEqual([answer]);
  });

  it("takes back a long-kept answer with the choice behind it, 25 minutes on, and an hour and a day on: a request lives as long as its task waits", () => {
    const choice = { item: "login-9", exp: AT + 10 * 60_000, checked: AT };
    const answer = {
      "req-2": { kind: "answer" as const, how: "saved" as const, wire: '{"type":"signin_answer","requestId":"req-2","sealed":"x"}', kept: choice },
    };
    const first = fake();
    keepSigninReplies(first.store, () => AT);
    first.tell(answer);
    expect(slot()).toEqual({ "req-2": { ...answer["req-2"], at: AT } });
    for (const later of [25 * 60_000, 3 * 3_600_000, SIGNIN_REPLIES_KEPT_MS - 1_000]) {
      const again = fake();
      keepSigninReplies(again.store, () => AT + later);
      expect(again.restored, String(later)).toEqual([answer]);
    }
  });

  it("keeps the request beside the word, as the server last said it, and takes it back with the word while the request has time", () => {
    const now = AT;
    const request = { type: "signin", requestId: "req-2", state: "open", runId: "run-7", expires: AT + 60_000 } as unknown as SigninFrame;
    const answer = { "req-2": { kind: "answer" as const, how: "saved" as const, wire: '{"type":"signin_answer","requestId":"req-2","sealed":"x"}', request } };
    const first = fake();
    keepSigninReplies(first.store, () => now);
    first.tell(answer);
    expect(slot()).toEqual({ "req-2": { ...answer["req-2"], at: AT } });
    const second = fake();
    keepSigninReplies(second.store, () => now + 1000);
    expect(second.restored).toEqual([answer]);
  });

  it("takes back the word alone once its request has lapsed: the server says how that ended, and no card is drawn for it", () => {
    const request = { type: "signin", requestId: "req-2", state: "open", runId: "run-7", expires: AT + 30_000 } as unknown as SigninFrame;
    const answer = { "req-2": { kind: "answer" as const, how: "saved" as const, wire: '{"type":"signin_answer","requestId":"req-2","sealed":"x"}', request } };
    const first = fake();
    keepSigninReplies(first.store, () => AT);
    first.tell(answer);
    const second = fake();
    keepSigninReplies(second.store, () => AT + 30_000);
    expect(second.restored).toEqual([{ "req-2": { kind: "answer", how: "saved", wire: answer["req-2"].wire } }]);
  });

  it("clears the slot when the last word's time is up, whether or not the app is opened again", () => {
    let now = AT;
    const first = fake();
    keepSigninReplies(first.store, () => now);
    first.tell(reply);
    expect(slot()).toBeDefined();
    now += SIGNIN_REPLIES_KEPT_MS + 1;
    vi.advanceTimersByTime(SIGNIN_REPLIES_KEPT_MS + 5);
    expect(slot()).toBeUndefined();
  });

  it("clears what is past its time from the slot when the cache opens, keeping a word still good", () => {
    let now = AT;
    const first = fake();
    keepSigninReplies(first.store, () => now);
    first.tell(reply);
    now += SIGNIN_REPLIES_KEPT_MS - 1000;
    first.tell({ ...reply, "req-9": { kind: "decline" as const, wire: '{"type":"signin_decline","requestId":"req-9"}' } });
    now += 2000;
    const second = fake();
    keepSigninReplies(second.store, () => now);
    expect(second.restored).toEqual([{ "req-9": { kind: "decline", wire: '{"type":"signin_decline","requestId":"req-9"}' } }]);
    expect(Object.keys(slot() ?? {})).toEqual(["req-9"]);
  });
});
