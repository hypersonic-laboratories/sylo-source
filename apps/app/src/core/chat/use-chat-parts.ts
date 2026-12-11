import { useSyncExternalStore } from "react";
import type { ChatSnapshot, ChatStore } from "./store.ts";

const NO_STORE = (): (() => void) => () => undefined;

/** The last object picked for each set of parts, per chat: the parts are all it holds, so every reader of the same set shares it. */
const kept = new WeakMap<ChatStore, Map<string, object>>();

function pick<K extends keyof ChatSnapshot>(store: ChatStore, keys: readonly K[]): Pick<ChatSnapshot, K> {
  const snapshot = store.getSnapshot();
  let byParts = kept.get(store);
  if (byParts === undefined) {
    byParts = new Map();
    kept.set(store, byParts);
  }
  const id = keys.join(",");
  const before = byParts.get(id) as Pick<ChatSnapshot, K> | undefined;
  if (before !== undefined && keys.every((key) => Object.is(before[key], snapshot[key]))) {
    return before;
  }
  const next = {} as Pick<ChatSnapshot, K>;
  for (const key of keys) {
    next[key] = snapshot[key];
  }
  byParts.set(id, next);
  return next;
}

/**
 * The named parts of the chat's snapshot, as one object that is the last one while every part is the same object: a screen that reads
 * `routineCards` and `routines` draws again when one of those two moves, not on a streamed word, a presence frame or any other part.
 * `fallback` stands for the parts while there is no chat.
 */
export function useChatParts<K extends keyof ChatSnapshot>(
  store: ChatStore | undefined,
  keys: readonly K[],
  fallback: Pick<ChatSnapshot, K>,
): Pick<ChatSnapshot, K> {
  const read = (): Pick<ChatSnapshot, K> => (store === undefined ? fallback : pick(store, keys));
  return useSyncExternalStore(store?.subscribe ?? NO_STORE, read, read);
}
