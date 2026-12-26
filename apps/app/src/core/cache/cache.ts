/**
 * The app's one cache of the person's data on this device (./sealed-cache.ts), and the way a store keeps itself in it: stale while revalidating.
 * At launch, as soon as this device is open (local, no network), every store that keeps a slot is given what it held when the app last ran,
 * if nothing newer has come yet; from then on each change it makes is written back, a moment later, sealed. Your Sylo's answers replace what was
 * restored, as they always did, so the cache only decides what the first frames show.
 *
 *   const stop = keepInCache(useFeed, "feed", { pick: (s) => s.edition, isValue: isEdition, restore: (edition) => useFeed.setState({ edition }),
 *     hasLive: (s) => s.edition !== null });
 *
 * It lies in MMKV on a phone, and in IndexedDB on the web and in the desktop window (./idb-shelf.ts), sealed the same way on each.
 * Signing out, or another account on this device, wipes it (`closeCache({ wipe: true })`): the shelf, the IndexedDB database on the web, and with it the shell's snapshot (`onCacheWipe`).
 */
import type { AtRest, IdbFactory } from "./idb-shelf.ts";
import { CACHE_LIMITS, type CacheSealer, type CacheShelf, SealedCache } from "./sealed-cache.ts";
import {
  BESIDE_SHELVES,
  type BesideShelf,
  letGoOfShelf,
  loadedWebShelf,
  noteWipe,
  onWipedInAnotherTab,
  prepareShelf as prepareShelfNamed,
  shelfNamed,
  startWebShelvesForTests,
  tellOtherTabsWiped,
  VAULT_COPY_SHELF,
  wipeUnloadedShelf,
  wipeWebShelf,
} from "./shelf.ts";

export { shelfNamed };

/** The MMKV instance the cache lies in, apart from the app's settings. */
const CACHE_ID = "sylo-cache";

/** How long after a change a slot is written: a stream of changes (a reply word by word) is one write. */
export const WRITE_AFTER_MS = 800;

type Keeper = {
  readonly slot: string;
  readonly restore: (cache: SealedCache) => void;
  readonly flush: (cache: SealedCache) => void;
  /** Drops what is waiting and what was restored: after a wipe, nothing of the last owner may reach the next one's shelf. */
  readonly forget: () => void;
};

/** A wipe of the cache, as whoever keeps something beside it hears of it. */
export interface CacheWipe {
  /** Who the cache opens for at once (its sealer's owner): this account's own device too, under the new id a lock-out made here gave it. */
  readonly next?: string | undefined;
  /**
   * It isn't known that the person is gone from here: a launch found no sign-in, or the device wouldn't open. The cache goes, as it is had again; what isn't to be
   * had again stays, for whoever comes next to open or to clear (core/chats/chat-shelf.ts).
   */
  readonly isUnsure?: boolean | undefined;
}

let cache: SealedCache | undefined;
let shelf: CacheShelf | undefined;
let openedWith: CacheSealer | undefined;
/** The codec the open cache's shelf encrypts under, when its sealer seals nothing (a web login's: `openCacheSealedAtRest`). */
let openedAtRest: AtRest | undefined;
/** The sealers that seal nothing (`passThrough`): what one of them is handed must lie on a shelf that encrypts. */
const sealNothing = new WeakSet<CacheSealer>();
const keepers = new Set<Keeper>();
const readyListeners = new Set<() => void>();
const wipeListeners = new Set<(wipe: CacheWipe) => void>();
const sealerListeners = new Set<(sealer: CacheSealer) => void>();

/**
 * Hears every wipe (`closeCache({ wipe: true })`): sign-out, another account on this device, a device that keeps nothing. For what the app keeps of the person
 * outside this shelf and unsealed, which must go in the same breath (state/shell.ts, the shell's snapshot).
 */
export function onCacheWipe(listener: (wipe: CacheWipe) => void): () => void {
  wipeListeners.add(listener);
  return () => wipeListeners.delete(listener);
}

/**
 * Hears every open of the cache with the seal it opened under (or at once when it is open): for a store that keeps a shelf of its own beside this one and must
 * open and close it with this one (Remote's, apps/code/data/cache.ts). Wipes arrive through `onCacheWipe`.
 */
export function onCacheSealer(listener: (sealer: CacheSealer) => void): () => void {
  if (cache !== undefined && openedWith !== undefined) {
    try {
      listener(openedWith);
    } catch {
      // that store keeps nothing this launch
    }
  }
  sealerListeners.add(listener);
  return () => sealerListeners.delete(listener);
}

/**
 * A slot that was kept and read back as nothing the store takes. Said on the console (`SYLO_CACHE rejected <kind>`, ReactNativeJS in logcat), because it is
 * silent otherwise: the screen just waits for the network, which looks like a slow launch, not a cache that never restores. Only the slot's kind is said
 * (`mepedia-page`, not `mepedia-page:<address>`): a slot's full name may name what it holds, and nothing of the person's goes to a log.
 */
function reportRejected(slot: string): void {
  // biome-ignore lint/suspicious/noConsole: the speed harness and a person with logcat read these
  console.log(`SYLO_CACHE rejected ${slot.split(":")[0]}`);
}

/** Opens the cache with this device's seal: every store that keeps a slot gets what it held, unless something newer came first. */
export function openCache(sealer: CacheSealer, given?: CacheShelf): boolean {
  return opened(sealer, given, undefined);
}

function opened(sealer: CacheSealer, given: CacheShelf | undefined, atRest: AtRest | undefined): boolean {
  const where = given ?? shelfNamed(CACHE_ID);
  if (where === undefined) {
    return false;
  }
  if (cache !== undefined && cache.owner === sealer.owner) {
    return true;
  }
  // another account or device on this phone now: what was kept for the last one goes before anything is read
  if (cache !== undefined) {
    closeCache({ wipe: true, next: sealer.owner });
  }
  try {
    cache = new SealedCache(where, sealer, CACHE_LIMITS);
    shelf = where;
    openedWith = sealer;
    openedAtRest = atRest;
  } catch {
    return false;
  }
  const open = cache;
  for (const listener of [...sealerListeners]) {
    // a store beside this one that fails to open must not stop the others, nor this cache's own restore
    try {
      listener(sealer);
    } catch {
      // that store keeps nothing this launch
    }
  }
  for (const keeper of keepers) {
    keeper.restore(open);
  }
  for (const listener of readyListeners) {
    listener();
  }
  return true;
}

/**
 * Opens the cache of a page with no device keys (a web login, core/companion/companion-cache.ts): the shelf encrypts everything it puts on disk under
 * `atRest`, and the sealer between it and the cache seals nothing of its own. That is the one place a cache is opened over a shelf that holds what it
 * is given as it is, so the one place that makes sure the shelf encrypts: it loads the shelf itself, with this codec, and a shelf another
 * load read without one is let go of first (`prepareShelf`). The sealer is never made, nor handed out, anywhere else.
 */
export async function openCacheSealedAtRest(input: { readonly owner: string; readonly atRest: AtRest }): Promise<boolean> {
  await prepareShelfNamed(CACHE_ID, input.atRest);
  const where = shelfNamed(CACHE_ID);
  // a shelf the web could not load (no IndexedDB, blocked) keeps nothing: the page has no cache, and never one in the clear
  if (where === undefined) {
    return false;
  }
  return opened(passThrough(input.owner), where, input.atRest);
}

/** A web shelf beside the cache's, as it is handed out: the shelf with its names, and the seal for what goes on it. */
export interface ShelfBeside {
  readonly shelf: CacheShelf & { keys(): string[]; settled(): Promise<void>; reload(): Promise<boolean> };
  readonly sealer: CacheSealer;
}

/**
 * The web's shelf `id` beside the cache's (./shelf.ts `BESIDE_SHELVES`), for a store too large for the cache's bounds (a person's backgrounds). Handed out
 * only while the cache is open, with the cache's seal, and loaded the way the cache's own shelf is, so that what is put on it never lies on the disk in the
 * clear, whichever kind of page this is:
 *
 * - a device's page: the seal is the device's (./device-sealer.ts), and the shelf keeps its envelopes as they are, as the cache's does;
 * - a web login's page: the seal seals nothing, so the shelf is loaded under the login's own codec, the one the cache's shelf encrypts with. This is the
 *   one other place that codec goes, and it goes from here only: a caller never holds it.
 *
 * Undefined off the web, with the cache closed, where IndexedDB is missing or refuses, or when the cache closed or changed hands while the shelf loaded.
 * Every wipe of the cache wipes it (`closeCache({ wipe: true })`), loaded or not.
 */
export async function webShelfBeside(id: BesideShelf): Promise<ShelfBeside | undefined> {
  const sealer = openedWith;
  const atRest = openedAtRest;
  if (cache === undefined || sealer === undefined) {
    return undefined;
  }
  // a seal that seals nothing over a shelf that keeps what it is given as it is would be a picture in the clear: never
  if (sealNothing.has(sealer) && atRest === undefined) {
    return undefined;
  }
  await prepareShelfNamed(id, atRest);
  if (cache === undefined || openedWith !== sealer || openedAtRest !== atRest) {
    return undefined;
  }
  const where = loadedWebShelf(id);
  return where === undefined ? undefined : { shelf: where, sealer };
}

/** Wipes what an earlier run kept on the web's shelf, when this page has not loaded it: a web login that keeps no cache this time leaves none behind. */
export function wipeKeptShelf(): void {
  wipeUnloadedShelf(CACHE_ID);
  for (const beside of BESIDE_SHELVES) {
    wipeWebShelf(beside);
  }
}

/** A sealer that seals nothing: only for a shelf that encrypts what it keeps (`openCacheSealedAtRest`). */
function passThrough(owner: string): CacheSealer {
  const sealer: CacheSealer = { owner, seal: (_slot, plaintext) => plaintext.slice(), open: (_slot, envelope) => envelope.slice() };
  sealNothing.add(sealer);
  return sealer;
}

/** Closes the cache: written first, or wiped (signing out, another account) so nothing of the person's stays on the device. */
export function closeCache({ wipe, next, isUnsure }: { readonly wipe: boolean } & CacheWipe): void {
  const open = cache;
  cache = undefined;
  openedWith = undefined;
  openedAtRest = undefined;
  if (open !== undefined && !wipe) {
    for (const keeper of keepers) {
      keeper.flush(open);
    }
  }
  if (wipe) {
    // first: what writes to the vault's shelf later (its copy) sees the count move and writes nothing, whatever it had under way
    noteWipe();
    // what else the app keeps of the person on this device goes with the sealed shelf (the shell's snapshot, state/shell.ts)
    for (const listener of [...wipeListeners]) {
      listener({ next, isUnsure });
    }
    for (const keeper of keepers) {
      keeper.forget();
    }
    try {
      // the vault's copy of its records (core/vault/vault-copy.ts) is sealed by the same keys and goes with the rest
      for (const each of new Set([shelf, shelfNamed(CACHE_ID), shelfNamed(VAULT_COPY_SHELF)])) {
        each?.clear();
      }
    } catch {
      // a shelf that can't be cleared holds only envelopes no other account opens
    }
    // the web's shelf on disk too, when this page never loaded it
    wipeUnloadedShelf(CACHE_ID);
    // and the web's shelves beside it (a person's backgrounds), loaded or not
    for (const beside of BESIDE_SHELVES) {
      wipeWebShelf(beside);
    }
    // and the app's other tabs stop writing to it: what they hold is the last owner's
    tellOtherTabsWiped();
  }
}

/**
 * Another tab wiped the shelf (signed out, another account): this one closes its cache without writing anything more, and lets go of the disk
 * without touching it (the other tab cleared it, and may be writing the next owner's there now).
 */
function letGoAfterWipeElsewhere(): void {
  cache = undefined;
  openedWith = undefined;
  openedAtRest = undefined;
  noteWipe();
  for (const keeper of keepers) {
    keeper.forget();
  }
  letGoOfShelf(CACHE_ID);
  for (const beside of BESIDE_SHELVES) {
    letGoOfShelf(beside);
  }
  shelf = undefined;
}
onWipedInAnotherTab(letGoAfterWipeElsewhere);

/** Makes the cache's shelf ready to open: on the web it is read from IndexedDB, once; a phone's is ready at once. Never throws. */
export function prepareShelf(): Promise<void> {
  return prepareShelfNamed(CACHE_ID);
}

/** For tests: a page that just started on the web, its shelves kept in `idb` and none of them loaded yet. Call with the cache closed. */
export function startPageForTests(idb: () => IdbFactory | undefined): void {
  startWebShelvesForTests(idb);
  shelf = undefined;
}

/** Writes every change still waiting (the app going to the background). */
export function flushCache(): void {
  if (cache === undefined) {
    return;
  }
  for (const keeper of keepers) {
    keeper.flush(cache);
  }
}

/**
 * Writes every change still waiting, and resolves once the shelf has them on its disk: for a change that must be kept before something that cannot be taken back
 * is done (words sent). A phone's shelf is on disk when it is written; the web's is written behind (./idb-shelf.ts `settled`), so a page that dies a moment
 * after `flushCache` can still lose it.
 */
export async function flushedCache(): Promise<void> {
  flushCache();
  const behind = (shelf as { readonly settled?: () => Promise<void> } | undefined)?.settled;
  if (typeof behind === "function") {
    await behind.call(shelf);
  }
}

export function isCacheOpen(): boolean {
  return cache !== undefined;
}

/** Hears the cache open (or at once when it is). */
export function onCacheOpen(listener: () => void): () => void {
  if (cache !== undefined) {
    listener();
  }
  readyListeners.add(listener);
  return () => readyListeners.delete(listener);
}

/** What `slot` held at the last write, when the cache is open and it reads as `isValue` says. */
export function readCached<T>(slot: string, isValue: (value: unknown) => value is T): T | undefined {
  return cache?.read(slot, isValue);
}

/** Drops what `slot` holds. */
export function dropCached(slot: string): void {
  cache?.drop(slot);
}

/** Keeps `value` in `slot` now, sealed; false when the cache is closed or doesn't keep it. Callers that change often write a moment later. */
export function writeCached(slot: string, value: unknown): boolean {
  return cache?.write(slot, value) ?? false;
}

/** `writeCached` of a value already turned into JSON's UTF-8 bytes (./sealed-cache.ts `writeJson`). */
export function writeCachedJson(slot: string, json: Uint8Array): boolean {
  return cache?.writeJson(slot, json) ?? false;
}

export interface KeepOptions<S, T> {
  /** The part of the state kept: written whenever it changes (by reference). */
  readonly pick: (state: S) => T;
  /** Whether a value read back is one `restore` takes. */
  readonly isValue: (value: unknown) => value is T;
  /** Puts what was kept back in the store. */
  readonly restore: (kept: T) => void;
  /** Whether the store already holds something newer than the cache (it heard from your Sylo first): then nothing is restored. */
  readonly hasLive: (state: S) => boolean;
  /** Whether a state is worth keeping (an empty one isn't written over a kept one). Default: always. */
  readonly worth?: (value: T) => boolean;
  /**
   * The slot this one was called before: read once when this one holds nothing, written under this one and dropped, so a rename loses nothing a person kept.
   * Never read again once the old slot is gone, so it is safe to leave for good.
   */
  readonly renamedFrom?: string;
}

interface Subscribable<S> {
  getState(): S;
  subscribe(listener: (state: S, previous: S) => void): () => void;
}

/** Keeps part of `store` in `slot`: restored when the cache opens, written a moment after each change. */
export function keepInCache<S, T>(store: Subscribable<S>, slot: string, options: KeepOptions<S, T>): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending: { value: T } | undefined;
  let restored: T | undefined;
  const write = (open: SealedCache) => {
    clearTimeout(timer);
    timer = undefined;
    const due = pending;
    pending = undefined;
    if (due !== undefined) {
      open.write(slot, due.value);
    }
  };
  const keeper: Keeper = {
    slot,
    restore: (open) => {
      if (options.hasLive(store.getState())) {
        return;
      }
      if (options.renamedFrom !== undefined && !open.has(slot) && open.has(options.renamedFrom)) {
        const old = open.read(options.renamedFrom, options.isValue);
        if (old !== undefined && open.write(slot, old)) {
          open.drop(options.renamedFrom);
        }
      }
      const held = open.has(slot);
      const kept = open.read(slot, options.isValue);
      if (kept === undefined) {
        // something was kept and could not be drawn (a shape the app no longer takes): the launch waits for the network instead, so say so where it can be seen
        if (held) {
          reportRejected(slot);
        }
        return;
      }
      restored = kept;
      options.restore(kept);
    },
    flush: write,
    forget: () => {
      clearTimeout(timer);
      timer = undefined;
      pending = undefined;
      restored = undefined;
    },
  };
  keepers.add(keeper);
  if (cache !== undefined) {
    keeper.restore(cache);
  }
  const unsubscribe = store.subscribe((state, previous) => {
    const value = options.pick(state);
    // what was just restored is what the cache holds already; an unworthy value (an emptied list at sign-in) never replaces a kept one
    if (value === options.pick(previous) || value === restored || (options.worth !== undefined && !options.worth(value))) {
      return;
    }
    pending = { value };
    timer ??= setTimeout(() => {
      timer = undefined;
      if (cache !== undefined) {
        write(cache);
      } else {
        // closed (signed out, wiped): what was waiting is the old owner's, and no later open writes it
        pending = undefined;
      }
    }, WRITE_AFTER_MS);
  });
  return () => {
    unsubscribe();
    clearTimeout(timer);
    keepers.delete(keeper);
  };
}
