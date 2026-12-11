/**
 * Which running copy of the app this is: one random id, 16 bytes in base64url (22 characters), made on first use and never shown. A hold of a browser task names it (client
 * protocol, capability `screen_holds`), so every screen of the person words a hold as its own or another screen's from the same fact, and a reload of this one is still it.
 *
 * A web tab keeps it in `sessionStorage`: kept across a reload, its own per tab, and not copied with the site's local storage or IndexedDB (a clone of a screen's storage is
 * a second screen). The phone apps and the desktop app (one window) keep it per install in the app's small key-value store, so the app started again is the same screen.
 * It is words only: no control path reads it.
 */

import { encodeBase64url } from "@sylo/protocol/base64url";
import { createMMKV, type MMKV } from "react-native-mmkv";
import { randomBytes } from "../platform/random.ts";

const KEY = "sylo.screen";
const SHAPE = /^[A-Za-z0-9_-]{22}$/u;

/** Where a screen id is kept: a string for a key, and a way to set it. */
export interface ScreenShelf {
  get(key: string): string | undefined;
  set(key: string, value: string): void;
}

/** The id `shelf` keeps, made and kept on first use (or when what it holds is not an id). */
export function screenFrom(shelf: ScreenShelf, random: (length: number) => Uint8Array = randomBytes): string {
  const kept = shelf.get(KEY);
  if (kept !== undefined && SHAPE.test(kept)) {
    return kept;
  }
  const made = encodeBase64url(random(16));
  shelf.set(KEY, made);
  return made;
}

/** The desktop app's window is Tauri's own origin; a browser tab is anything else with a `sessionStorage`. */
function tabShelf(): ScreenShelf | undefined {
  try {
    const storage: Storage | undefined = Reflect.get(globalThis, "sessionStorage");
    const where: { protocol?: unknown; hostname?: unknown } | undefined = Reflect.get(globalThis, "location");
    const desktop = where !== undefined && (where.protocol === "tauri:" || where.hostname === "tauri.localhost");
    if (storage === undefined || desktop) {
      return undefined;
    }
    return { get: (key) => storage.getItem(key) ?? undefined, set: (key, value) => storage.setItem(key, value) };
  } catch {
    // site data switched off: this tab then falls back to the install's own store
    return undefined;
  }
}

let store: MMKV | undefined;
function installStore(): MMKV {
  store ??= createMMKV({ id: "sylo-screen" });
  return store;
}
const installShelf: ScreenShelf = { get: (key) => installStore().getString(key), set: (key, value) => installStore().set(key, value) };

let known: string | undefined;

/** This screen's id (22 base64url characters), stable across a reload of a tab and across a restart of an app. */
export function thisScreen(): string {
  known ??= screenFrom(tabShelf() ?? installShelf);
  return known;
}

/** Forgets the id held in memory (tests). */
export function forgetScreen(): void {
  known = undefined;
}
