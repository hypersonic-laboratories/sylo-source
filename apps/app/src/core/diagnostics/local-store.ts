// Where the developer screen's facts are kept between launches: the app's own MMKV storage (the browser's local storage on the web), apart from
// the person's settings. It holds the app's log, the number of the last entry sent to the person's Sylo, whether this device includes details in
// that log, and the build profile a native build's own bundle named: nothing of the person's.
import { createMMKV, type MMKV } from "react-native-mmkv";
import { sha256 } from "../platform/sha256.ts";
import type { LogStore } from "./app-log.ts";

const LOG_KEY = "sylo.app-log";
const LOG_LAST_KEY = "sylo.app-log-last";
const LOG_SENT_KEY = "sylo.app-log-sent";
const DETAIL_KEY = "sylo.app-log-detail";
const LOG_ACTIVE_KEY = "sylo.app-log-active";
const PROFILE_KEY = "sylo.build-profile";
const STORE_KEY = "sylo.store-build";

let kv: MMKV | null | undefined;

// Storage can be switched off (a private window, blocked site data): the screen then shows this launch alone.
function storage(): MMKV | undefined {
  if (kv === undefined) {
    try {
      kv = createMMKV({ id: "sylo-diagnostics" });
    } catch {
      kv = null;
    }
  }
  return kv ?? undefined;
}

export function logStore(): LogStore | undefined {
  const store = storage();
  return store === undefined
    ? undefined
    : {
        read: () => store.getString(LOG_KEY),
        write: (text) => store.set(LOG_KEY, text),
        readLast: () => store.getNumber(LOG_LAST_KEY),
        writeLast: (n) => store.set(LOG_LAST_KEY, n),
      };
}

/**
 * Where the number of the last log entry sent to `account`'s Sylo is kept (./log-upload): one mark for each account this device has been on,
 * under a hash of the account's id, so one account's entries never go to another's Sylo and no id is written in a key.
 */
export function sentStore(account: string): MarkStore | undefined {
  const store = storage();
  if (store === undefined) {
    return undefined;
  }
  const hash = accountKey(account);
  const key = `${LOG_SENT_KEY}.${hash}`;
  return {
    read: () => store.getNumber(key),
    write: (n) => store.set(key, n),
    isActive: () => store.getString(LOG_ACTIVE_KEY) === hash,
    claim: () => store.set(LOG_ACTIVE_KEY, hash),
  };
}

function accountKey(account: string): string {
  const digest = sha256(new TextEncoder().encode(`sylo.app-log-sent:${account}`));
  return Array.from(digest.slice(0, 8), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Where "Include error text" is kept on this device (./detail-setting): off until the person turns it on. */
export function detailStore(): FlagStore | undefined {
  const store = storage();
  return store === undefined ? undefined : { read: () => store.getBoolean(DETAIL_KEY), write: (on) => store.set(DETAIL_KEY, on) };
}

export interface NumberStore {
  read(): number | undefined;
  write(n: number): void;
}

/** The mark of one account, and whether that account was the last on this device to send. */
export interface MarkStore extends NumberStore {
  /** Whether this account was the last to start sending from this device: if another has since, what the log holds is not all this account's. */
  isActive(): boolean;
  /** This account is the one sending now. */
  claim(): void;
}

export interface FlagStore {
  read(): boolean | undefined;
  write(on: boolean): void;
}

export function rememberedProfile(): { readonly build: string; readonly profile: string } | undefined {
  try {
    const text = storage()?.getString(PROFILE_KEY);
    const value: unknown = text === undefined ? undefined : JSON.parse(text);
    if (typeof value !== "object" || value === null) {
      return undefined;
    }
    const build: unknown = Reflect.get(value, "build");
    const profile: unknown = Reflect.get(value, "profile");
    return typeof build === "string" && typeof profile === "string" ? { build, profile } : undefined;
  } catch {
    return undefined;
  }
}

/** Whether this install's own bundle said it is a build for a store: an update brought to it says nothing, and the Hub stays off in it. */
export function storeMarkerKept(): boolean {
  try {
    return storage()?.getBoolean(STORE_KEY) === true;
  } catch {
    return false;
  }
}

export function keepStoreBuild(on: boolean): void {
  try {
    storage()?.set(STORE_KEY, on);
  } catch {
    // Not kept: a later launch running an update goes by the profile it remembers.
  }
}

export function rememberProfile(remembered: { readonly build: string; readonly profile: string }): void {
  try {
    storage()?.set(PROFILE_KEY, JSON.stringify(remembered));
  } catch {
    // Not kept: a later launch running an update says the profile isn't known.
  }
}
