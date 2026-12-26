// The app's own key-value shelves (MMKV on a phone, IndexedDB on the web and in the desktop window: ./idb-shelf.ts), apart from its settings: where
// the sealed cache (./cache.ts) and the vault's sealed copy of its records (core/vault/vault-copy.ts) lie. Only sealed envelopes are ever put on one,
// but for the one word that a wipe of the chats is owed (core/chats/chat-shelf.ts).
import { createMMKV, type MMKV } from "react-native-mmkv";

import { type AtRest, type IdbFactory, type IdbShelf, loadIdbShelf, pageIdb, wipeIdbShelf } from "./idb-shelf.ts";
// biome-ignore lint/correctness/useImportExtensions: without an extension, Metro takes private-folder.native.ts on phones and private-folder.ts on the web.
import { privateFolder } from "./private-folder";
import type { CacheShelf } from "./sealed-cache.ts";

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
 * The phone's shelf `id` in a folder that no backup of the phone holds, for what must never leave it even sealed. None on the web and on the desktop, and none
 * in a phone build from before that folder: it is never made anywhere else instead.
 */
export function privateShelfNamed(id: string): CacheShelf | undefined {
  if (isWeb()) {
    return;
  }
  if (!shelves.get(id)) {
    const path = privateFolder(id);
    shelves.set(id, path === undefined ? null : (mmkvShelf(id, path) ?? null));
  }
  return shelves.get(id) ?? undefined;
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
}
