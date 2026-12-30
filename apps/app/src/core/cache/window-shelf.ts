// The desktop window's private shelf (./shelf.ts `privateShelfNamed`): the store of the person's chats with people that the app keeps in its own data folder,
// out of Time Machine on a Mac, reached through the app's own scheme (apps/desktop/src-tauri/src/chats/shelf.rs, native.rs `shelf/`; the chats spec, rule
// 54.1). It holds what a phone's MMKV store in its private folder holds: envelopes this device sealed under the chats scope, and the shelf's owner word.
// Nothing is sealed or opened here or on the native side. A browser has no such door, so it gets none; a desktop build from before the store answers no
// route, so it gets none either, as a phone without its private folder does. Pure: the door is given, so the tests run it against a stand-in.
import { decodeBase64url } from "@sylo/protocol/base64url";
import { type Door, NativeUnavailable } from "../desktop/native-door.ts";
import type { CacheShelf } from "./sealed-cache.ts";

/** The shelves the app keeps (its `SHELVES`): a shelf of another name is never asked for. */
export const WINDOW_SHELVES: readonly string[] = ["sylo-chats"];
/** A key the app takes: one or two parts of lower-case letters, digits and `-` (the app's `is_key`), as the sealed cache's own keys are (`owner`, `index`, `s:17`). */
const KEY = /^[a-z0-9-]{1,64}(?::[a-z0-9-]{1,64})?$/;

/**
 * The shelf `id` through `door`, once the app says it keeps it; undefined for a shelf it doesn't keep, or a door that doesn't answer for one. Every call is a
 * synchronous request, and throws (`NativeUnavailable`) where the app refused it: the sealed cache takes a refused write as nothing kept, and the chats' store
 * a refused read or wipe as a store that can't be had just now.
 */
export function windowShelf(door: Door, id: string): CacheShelf | undefined {
  if (!WINDOW_SHELVES.includes(id)) {
    return;
  }
  try {
    if (door(`shelf/open/${id}`, "").status !== 200) {
      return;
    }
  } catch {
    return;
  }
  const ask = (act: string, key: string | undefined, body: Uint8Array | string = ""): string => {
    if (key !== undefined && !KEY.test(key)) {
      throw new NativeUnavailable("the app keeps no value of that name");
    }
    const path = key === undefined ? `shelf/${act}/${id}` : `shelf/${act}/${id}/${key}`;
    const answer = door(path, body);
    if (answer.status !== 200) {
      throw new NativeUnavailable(`the app refused shelf/${act} (HTTP ${answer.status})`);
    }
    return answer.text;
  };
  const getBytes = (key: string): Uint8Array | undefined => {
    const text = ask("get", key);
    if (text === "0") {
      return;
    }
    const value = text.startsWith("1") ? decodeBase64url(text.slice(1)) : undefined;
    if (value === undefined) {
      throw new NativeUnavailable("the app answered a read without the value it owes");
    }
    return value;
  };
  return {
    getBytes,
    setBytes: (key, value) => {
      ask("set", key, value);
    },
    getText: (key) => {
      const value = getBytes(key);
      return value === undefined ? undefined : new TextDecoder().decode(value);
    },
    setText: (key, value) => {
      ask("set", key, new TextEncoder().encode(value));
    },
    remove: (key) => {
      ask("remove", key);
    },
    clear: () => {
      ask("clear", undefined);
    },
  };
}
