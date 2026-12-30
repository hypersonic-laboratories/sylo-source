// The app's own key-value shelves (MMKV on a phone, IndexedDB on the web and in the desktop window: ./idb-shelf.ts), apart from its settings: where
// the sealed cache (./cache.ts) and the vault's sealed copy of its records (core/vault/vault-copy.ts) lie, and the private one the chats lie on (in the
// desktop window, the app's own store: ./window-shelf.ts; in a browser with chats, a database of its own in the app origin's IndexedDB, the chats spec,
// rule 55.5). Only sealed envelopes are ever put on one, but for the one word that a wipe of the chats is owed (core/chats/chat-shelf.ts).
import { createMMKV, type MMKV } from "react-native-mmkv";

import { windowNative } from "../desktop/native-window.ts";
import { type AtRest, type IdbFactory, type IdbShelf, loadIdbShelf, pageIdb, wipeIdbShelf } from "./idb-shelf.ts";
// biome-ignore lint/correctness/useImportExtensions: without an extension, Metro takes private-folder.native.ts on phones and private-folder.ts on the web.
import { privateFolder } from "./private-folder";
import type { CacheShelf } from "./sealed-cache.ts";
import { windowShelf } from "./window-shelf.ts";

/** The shelf the vault's copy of its records lies on, apart from the cache's. */
export const VAULT_COPY_SHELF = "sylo-vault-copy";

/**
 * The shelf a person's backgrounds lie on in a browser and in the desktop window (features/settings/background), apart from the cache's: four pictures
 * are more than the cache's bounds hold. A phone keeps them as sealed files instead, so this one is never made there.
 */
export const BACKGROUNDS_SHELF = "sylo-backgrounds";
/**
 * The web's shelves beside the cache's: each is handed out only while the cache is open, with the cache's own seal and codec (./cache.ts
 * `webShelfBeside`), and every wipe of the cache wipes each of them on disk, loaded by this page or not.
 */
export const BESIDE_SHELVES = [BACKGROUNDS_SHELF] as const;
export type BesideShelf = (typeof BESIDE_SHELVES)[number];

/** A web build (the browser, the desktop window): it has a document, which React Native has not. Read here without react-native's module. */
const isWeb = (): boolean => typeof document !== "undefined";

const shelves = new Map<string, CacheShelf | null>();
/** The desktop window's private shelves (./window-shelf.ts), apart from the web's own: none is ever an IndexedDB shelf, nor one of those. */
const windowShelves = new Map<string, CacheShelf | null>();

let wipes = 0;
/**
 * How many times the app's shelves were wiped (signing out, another account). A holder of something that lies on a shelf and writes to it later (the vault's
 * copy) keeps the count it began at: once the count has moved, the shelf is not its to write on, whatever it had under way.
 */
export const wipeCount = (): number => wipes;
/** Said by the wipe itself, before it clears the shelves. */
export function noteWipe(): void {
  wipes += 1;
}

/** The web's shelves being loaded or loaded, by id (`prepareShelf`). */
const webShelves = new Map<string, Promise<CacheShelf | undefined>>();
/** The web's loaded shelves, which can let go of the disk (`letGoOfShelf`). */
const webLoaded = new Map<string, IdbShelf>();
/** The codec each web shelf was loaded with (none: in the clear, as a device's sealed envelopes lie): a shelf is never handed out under another. */
const webCodecs = new Map<string, AtRest | undefined>();
let webIdb: () => IdbFactory | undefined = pageIdb;

/**
 * The app's own shelf `id`: an MMKV instance on a phone; on the web and in the desktop window, IndexedDB, once `prepareShelf` has loaded it, and
 * none before. MMKV is not used there: it keeps bytes as text (lossy for an envelope) in local storage, beside the device's own record. Only the
 * cache's shelf is loaded on the web: the vault keeps no copy of its records there.
 */
export function shelfNamed(id: string): CacheShelf | undefined {
  if (isWeb()) {
    return shelves.get(id) ?? undefined;
  }
  if (!shelves.has(id)) {
    shelves.set(id, mmkvShelf(id) ?? null);
  }
  return shelves.get(id) ?? undefined;
}

/**
 * The shelf `id` in a folder that no backup holds, for what must never leave the device even sealed: on a phone, an MMKV store in the phone's private folder;
 * in the desktop window, the app's own store in its data folder, which Time Machine leaves out, through its scheme (./window-shelf.ts). None in a phone or
 * desktop build from before that folder: it is never made anywhere else instead.
 *
 * In a browser, which has no such folder, a database of its own in the app origin's IndexedDB, once `preparePrivateShelf` has loaded it, and none before:
 * only a web device with chats asks for it (the chats spec, rule 55.5), and what lies on it lies on the computer's disk with the browser's profile.
 */
export function privateShelfNamed(id: string): CacheShelf | undefined {
  if (isWeb()) {
    if (!windowShelves.get(id)) {
      const native = windowNative();
      if (native === undefined) {
        return browserLoaded.get(id);
      }
      windowShelves.set(id, windowShelf(native.door, id) ?? null);
    }
    return windowShelves.get(id) ?? undefined;
  }
  if (!shelves.get(id)) {
    const path = privateFolder(id);
    shelves.set(id, path === undefined ? null : (mmkvShelf(id, path) ?? null));
  }
  return shelves.get(id) ?? undefined;
}

/** A plain browser's private shelves (never the desktop window's), being loaded and loaded, by id: each is an IndexedDB database of that name. */
const browserLoading = new Map<string, Promise<"ready" | "none" | "elsewhere">>();
const browserLoaded = new Map<string, IdbShelf>();
/** Whether this page holds the browser's lock of each private shelf: one tab at a time keeps it, so two never write one store. */
const browserHeld = new Set<string>();

/** Whether this is a browser, and not the desktop window (whose private shelves are its own store). */
const isPlainBrowser = (): boolean => isWeb() && windowNative() === undefined;

/**
 * Takes the browser's lock of the private shelf `id` for this page's life (the Web Locks API), so another tab of the app never writes the same store; true
 * where it is this page's, or the browser has no such locks (then nothing else can be done), false while another tab holds it.
 */
function lockShelf(id: string): Promise<boolean> {
  if (browserHeld.has(id)) {
    return Promise.resolve(true);
  }
  const locks: unknown = Reflect.get(Reflect.get(globalThis, "navigator") ?? {}, "locks");
  const request: unknown = typeof locks === "object" && locks !== null ? Reflect.get(locks, "request") : undefined;
  if (typeof request !== "function") {
    return Promise.resolve(true);
  }
  return new Promise<boolean>((resolve) => {
    try {
      // held until the page goes: the callback's promise never settles once it was given the lock
      const asked = request.call(locks, `sylo-private-shelf:${id}`, { ifAvailable: true }, (lock: unknown) => {
        if (lock === null) {
          resolve(false);
          return;
        }
        browserHeld.add(id);
        resolve(true);
        return new Promise<void>(() => undefined);
      }) as Promise<unknown>;
      asked.catch(() => resolve(false));
    } catch {
      resolve(false);
    }
  });
}

/** Asks the browser to keep the app origin's storage through a full disk (`navigator.storage.persist`), once: it may still evict it (rule 55.5). */
let persistAsked = false;
function askPersist(): void {
  if (persistAsked) {
    return;
  }
  persistAsked = true;
  try {
    const storage: unknown = Reflect.get(Reflect.get(globalThis, "navigator") ?? {}, "storage");
    const persist: unknown = typeof storage === "object" && storage !== null ? Reflect.get(storage, "persist") : undefined;
    if (typeof persist === "function") {
      void (persist.call(storage) as Promise<unknown>).catch(() => undefined);
    }
  } catch {
    // a browser that won't say keeps the storage as it keeps any site's
  }
}

/**
 * Makes the private shelf `id` ready for `privateShelfNamed` in a browser: its database is read into memory, once, under this tab's lock of it, and the
 * browser is asked to keep it. `ready` once it is; `elsewhere` while another tab of the app holds it; `none` where IndexedDB is missing or refuses. On a
 * phone and in the desktop window, `ready` at once: theirs need no loading. Never throws.
 */
export function preparePrivateShelf(id: string): Promise<"ready" | "none" | "elsewhere"> {
  if (!isPlainBrowser()) {
    return Promise.resolve("ready");
  }
  if (browserLoaded.has(id)) {
    return Promise.resolve("ready");
  }
  let loading = browserLoading.get(id);
  if (loading === undefined) {
    const load: Promise<"ready" | "none" | "elsewhere"> = lockShelf(id).then(async (isMine) => {
      if (!isMine) {
        return "elsewhere";
      }
      askPersist();
      const loaded = await loadIdbShelf(id, webIdb());
      // a wipe while it loaded cleared the disk itself: what was read is the last owner's, and this connection lets go without writing
      if (browserLoading.get(id) !== load) {
        loaded?.close();
        return "none";
      }
      browserLoading.delete(id);
      if (loaded === undefined) {
        return "none";
      }
      browserLoaded.set(id, loaded);
      return "ready";
    });
    loading = load;
    browserLoading.set(id, load);
    // one that didn't come to a shelf is tried again at the next ask
    void load.then((outcome) => {
      if (outcome !== "ready" && browserLoading.get(id) === load) {
        browserLoading.delete(id);
      }
    });
  }
  return loading;
}

/**
 * Wipes a browser's private shelf `id`: through itself where this page loaded it, in order with its own writes, and on disk where it did not (its database
 * is deleted, so none is made where there was none); a load under way gives nothing. True in a browser, where that is all a wipe takes; false elsewhere,
 * where the shelf is the phone's or the window's own and `privateShelfNamed` reaches it.
 */
export function wipeBrowserShelf(id: string): boolean {
  if (!isPlainBrowser()) {
    return false;
  }
  browserLoading.delete(id);
  const loaded = browserLoaded.get(id);
  if (loaded !== undefined) {
    try {
      loaded.clear();
    } catch {
      // a shelf that can't be cleared holds only envelopes the key page sealed, which open for this device alone
    }
    return true;
  }
  try {
    const idb = webIdb() as (IdbFactory & Partial<Pick<IDBFactory, "deleteDatabase">>) | undefined;
    idb?.deleteDatabase?.(id);
  } catch {
    // storage switched off: there is nothing on it
  }
  return true;
}

/** An MMKV store as a shelf: in its own folder, or in MMKV's, which a phone's backups take in. */
function mmkvShelf(id: string, path?: string): CacheShelf | undefined {
  try {
    const kv: MMKV = createMMKV(path === undefined ? { id } : { id, path });
    return {
      getBytes: (key) => {
        const buffer = kv.getBuffer(key);
        return buffer === undefined ? undefined : new Uint8Array(buffer);
      },
      setBytes: (key, value) => kv.set(key, value.slice().buffer),
      getText: (key) => kv.getString(key),
      setText: (key, value) => kv.set(key, value),
      remove: (key) => {
        kv.remove(key);
      },
      clear: () => kv.clearAll(),
    };
  } catch {
    return;
  }
}

/**
 * Makes the shelf `id` ready for `shelfNamed`: on the web its IndexedDB is read into memory, once (a phone's MMKV is ready at once). Resolves
 * whether or not the web has a shelf to give; never throws.
 */
export function prepareShelf(id: string, atRest?: AtRest): Promise<void> {
  if (!isWeb()) {
    return Promise.resolve();
  }
  // a shelf loaded under one codec is never handed out under another, or under none: what the first read in the clear is not this one's. A plain
  // request for a shelf that has a codec (a device's page asks for the shelf, a web login's has its own) leaves it as it is.
  if (atRest !== undefined && webShelves.has(id) && webCodecs.get(id) !== atRest) {
    letGoOfShelf(id);
  }
  let loading = webShelves.get(id);
  if (loading === undefined) {
    webCodecs.set(id, atRest);
    // this tab hears another one wipe the shelves from now on (`onWipedInAnotherTab`)
    otherTabs();
    loading = loadIdbShelf(id, webIdb(), atRest).then((loaded) => {
      // a wipe while it loaded took this load off the list and cleared the disk itself: what it read is the last owner's, and this connection
      // lets go without writing, so a clear of its own can never land after the next account's first writes
      if (webShelves.get(id) !== loading) {
        loaded?.close();
        return undefined;
      }
      shelves.set(id, loaded ?? null);
      if (loaded !== undefined) {
        webLoaded.set(id, loaded);
      }
      return loaded;
    });
    webShelves.set(id, loading);
  }
  return loading.then(() => undefined);
}

/**
 * Wipes the web's shelf `id` on disk when this page has not loaded it (a launch signed out clears what an earlier one kept, and a load still
 * under way is dropped when it ends). A loaded shelf is cleared through itself, in order with its own writes, and stays loaded, empty.
 */
export function wipeUnloadedShelf(id: string): void {
  if (!isWeb() || shelves.get(id)) {
    return;
  }
  webShelves.delete(id);
  void wipeIdbShelf(id, webIdb());
}

/** The web's shelf `id` as this page loaded it (`prepareShelf`), with its names; none before, or off the web. */
export function loadedWebShelf(id: string): IdbShelf | undefined {
  return isWeb() ? webLoaded.get(id) : undefined;
}

/**
 * Wipes the web's shelf `id`: through itself where this page loaded it (in order with its own writes), on disk where it did not. Nothing off the
 * web, where a shelf of that name was never made.
 */
export function wipeWebShelf(id: string): void {
  if (!isWeb()) {
    return;
  }
  try {
    webLoaded.get(id)?.clear();
  } catch {
    // a shelf that can't be cleared holds only what nothing else opens
  }
  wipeUnloadedShelf(id);
}

/**
 * Lets go of the web's loaded shelf `id` without touching the disk: nothing still waiting is written, nor anything later, and the next
 * `prepareShelf` reads the disk again. For a tab that heard another one wipe the shelf (signing out, another account).
 */
export function letGoOfShelf(id: string): void {
  webLoaded.get(id)?.close();
  webLoaded.delete(id);
  webShelves.delete(id);
  webCodecs.delete(id);
  shelves.delete(id);
}

/** What another tab of this app says on the channel when it wiped the shelves. */
const WIPED = "wiped";
let channel: BroadcastChannel | null | undefined;
const wipedElsewhere = new Set<() => void>();

/** The channel this app's tabs (and the desktop's window, alone) speak on; none where the platform has none. */
function otherTabs(): BroadcastChannel | undefined {
  if (channel === undefined) {
    channel = null;
    if (isWeb() && typeof BroadcastChannel === "function") {
      try {
        const opened = new BroadcastChannel("sylo-cache");
        opened.onmessage = (event: MessageEvent) => {
          if (event.data === WIPED) {
            for (const listener of wipedElsewhere) {
              listener();
            }
          }
        };
        // never what keeps a process alive (Node, in tests)
        (opened as { unref?: () => void }).unref?.();
        channel = opened;
      } catch {
        channel = null;
      }
    }
  }
  return channel ?? undefined;
}

/** Tells this app's other tabs that the shelves were wiped here: they let go of theirs and write no more of the last owner's. */
export function tellOtherTabsWiped(): void {
  try {
    otherTabs()?.postMessage(WIPED);
  } catch {
    // a channel closed under us: the other tabs wipe at their next signed-out launch
  }
}

/** Hears another tab of this app wipe the shelves. */
export function onWipedInAnotherTab(listener: () => void): () => void {
  wipedElsewhere.add(listener);
  return () => wipedElsewhere.delete(listener);
}

/** For tests: a page that just started on the web, its shelves kept in `idb` and none of them loaded yet. */
export function startWebShelvesForTests(idb: () => IdbFactory | undefined): void {
  webIdb = idb;
  webShelves.clear();
  webLoaded.clear();
  webCodecs.clear();
  shelves.clear();
  browserLoading.clear();
  browserLoaded.clear();
  browserHeld.clear();
}
