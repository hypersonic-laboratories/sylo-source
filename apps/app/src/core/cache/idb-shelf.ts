/**
 * The cache's shelf on the web and in the desktop window (./sealed-cache.ts `CacheShelf`): IndexedDB, which keeps bytes as bytes, in a database
 * of its own per shelf, apart from the page's local storage. The shelf is synchronous and IndexedDB is not, so the whole shelf (at most
 * `CACHE_LIMITS.total` of sealed envelopes) is read once into memory when it is loaded; reads are answered from there, and each change is made
 * there at once and written to IndexedDB a moment later, the changes of one tick in one transaction, in order. Everything on it is an envelope
 * the device sealed, or the owner's name (an account and device id, as on the phone's shelf).
 */
import type { CacheShelf } from "./sealed-cache.ts";

/** The one object store of a shelf's database. */
const STORE = "shelf";
const VERSION = 1;

export type Kept = Uint8Array | string;

/**
 * A shelf that encrypts what it keeps on disk, for a page whose cache has no sync seal of its own (a web login, core/companion/companion-cache.ts): every
 * value is encrypted before the transaction that writes it opens, and decrypted when the shelf is loaded. `open` answers undefined for a value that
 * does not open (another key, another place), which is then left out of the shelf. Fixed for the life of a loaded shelf: never added or swapped later.
 */
export interface AtRest {
  seal(key: string, value: Kept): Promise<Uint8Array>;
  open(key: string, stored: Uint8Array): Promise<Kept | undefined>;
}

type Change =
  | { readonly kind: "put"; readonly key: string; readonly value: Kept }
  | { readonly kind: "delete"; readonly key: string }
  | { readonly kind: "clear" };

/** The part of IndexedDB this shelf uses: the browser's own, or a stand-in in tests. */
export type IdbFactory = Pick<IDBFactory, "open">;

/** The page's IndexedDB, or none (a browser that has none, or storage switched off: reading `indexedDB` can throw). */
export function pageIdb(): IdbFactory | undefined {
  try {
    return globalThis.indexedDB ?? undefined;
  } catch {
    return undefined;
  }
}

function opened(idb: IdbFactory, name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = idb.open(name, VERSION);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) {
        request.result.createObjectStore(STORE);
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      // a newer page asking for a new version of the shelf gets it: this connection lets go, and writes nothing more
      db.onversionchange = () => db.close();
      resolve(db);
    };
    request.onerror = () => reject(request.error ?? new Error("indexeddb open failed"));
    request.onblocked = () => reject(new Error("indexeddb blocked"));
  });
}

function done(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error("indexeddb write failed"));
    transaction.onabort = () => reject(transaction.error ?? new Error("indexeddb write aborted"));
  });
}

/** A value read back as the shelf keeps it: text, or bytes (some engines give an ArrayBuffer back). */
function asKept(value: unknown): Kept | undefined {
  if (typeof value === "string" || value instanceof Uint8Array) {
    return value;
  }
  return value instanceof ArrayBuffer ? new Uint8Array(value) : undefined;
}

function everything(db: IDBDatabase): Promise<Map<string, Kept>> {
  return new Promise((resolve, reject) => {
    const store = db.transaction(STORE, "readonly").objectStore(STORE);
    const keys = store.getAllKeys();
    const values = store.getAll();
    values.onsuccess = () => {
      const kept = new Map<string, Kept>();
      const names = keys.result;
      values.result.forEach((value: unknown, n) => {
        const key = names[n];
        const one = asKept(value);
        if (typeof key === "string" && one !== undefined) {
          kept.set(key, one);
        }
      });
      resolve(kept);
    };
    values.onerror = () => reject(values.error ?? new Error("indexeddb read failed"));
  });
}

/** The values `stored` holds, opened: one that is not encrypted by this key (in the clear, or another login's) is left out. */
async function unsealed(stored: Map<string, Kept>, atRest: AtRest): Promise<Map<string, Kept>> {
  const kept = new Map<string, Kept>();
  for (const [key, value] of stored) {
    if (value instanceof Uint8Array) {
      const plain = await atRest.open(key, value).catch(() => undefined);
      if (plain !== undefined) {
        kept.set(key, plain);
      }
    }
  }
  return kept;
}

/** `changes` with each put's value encrypted, in order (as they are when the shelf keeps its values in the clear). */
async function sealed(changes: readonly Change[], atRest: AtRest | undefined): Promise<readonly Change[]> {
  if (atRest === undefined) {
    return changes;
  }
  const out: Change[] = [];
  for (const change of changes) {
    out.push(change.kind === "put" ? { kind: "put", key: change.key, value: await atRest.seal(change.key, change.value) } : change);
  }
  return out;
}

/** `changes` written to the shelf's store in one transaction, in order. */
function written(db: IDBDatabase, changes: readonly Change[]): Promise<void> {
  let transaction: IDBTransaction;
  try {
    transaction = db.transaction(STORE, "readwrite");
  } catch (error) {
    // a connection closed (a newer version asked for it, or the shelf let go) takes no more writes
    return Promise.reject(error);
  }
  const store = transaction.objectStore(STORE);
  for (const change of changes) {
    if (change.kind === "clear") {
      store.clear();
    } else if (change.kind === "delete") {
      store.delete(change.key);
    } else {
      store.put(change.value, change.key);
    }
  }
  return done(transaction);
}

/** Writes behind: the changes of one tick go in one transaction, after the last one's, in order. */
function writeBehind(
  db: IDBDatabase,
  atRest: AtRest | undefined,
): {
  readonly schedule: (change: Change) => void;
  readonly settled: () => Promise<void>;
  readonly close: () => void;
} {
  let queue: Change[] = [];
  let writing: Promise<void> = Promise.resolve();
  let isScheduled = false;
  let isClosed = false;
  const schedule = (change: Change) => {
    if (isClosed) {
      return;
    }
    // a clear makes every change waiting before it moot: they never reach the disk
    queue = change.kind === "clear" ? [change] : [...queue, change];
    if (isScheduled) {
      return;
    }
    isScheduled = true;
    writing = writing.then(
      () =>
        new Promise<void>((resolve) => {
          queueMicrotask(() => {
            isScheduled = false;
            const changes = queue;
            queue = [];
            if (isClosed || changes.length === 0) {
              resolve();
              return;
            }
            // a write that fails leaves this page's mirror ahead of the disk: the next launch reads what the disk has, and a slot that doesn't open is dropped
            sealed(changes, atRest)
              // encrypting takes a turn: a shelf closed or wiped meanwhile writes nothing, and a transaction never waits on anything but IndexedDB
              .then((ready) => (isClosed ? undefined : written(db, ready)))
              .then(resolve, () => resolve());
          });
        }),
    );
  };
  const settled = async () => {
    // a change made while the last batch was being written schedules one more: wait until nothing is left
    while (isScheduled || queue.length > 0) {
      await writing;
    }
    await writing;
  };
  const close = () => {
    isClosed = true;
    queue = [];
    db.close();
  };
  return { schedule, settled, close };
}

/** A loaded IndexedDB shelf: the `CacheShelf`, `settled()`, which resolves once every change made so far is written (or failed), and `close()`. */
export interface IdbShelf extends CacheShelf {
  /** The names of everything on the shelf now. */
  keys(): string[];
  settled(): Promise<void>;
  /**
   * Reads the shelf from the disk again, once this page's own changes are written: what another tab of this app wrote since is then here too. The
   * same database, read and opened the way it was loaded. False when the disk refused (the page keeps what it had). Never throws.
   */
  reload(): Promise<boolean>;
  /** Lets go of the shelf on disk: what is still waiting is never written, and no later change is (another tab wiped it, or this load was dropped). */
  close(): void;
}

/** Loads the shelf `name`; undefined where IndexedDB is missing or refuses (a private window, blocked site data): then the page keeps nothing. */
export async function loadIdbShelf(name: string, idb: IdbFactory | undefined = pageIdb(), atRest?: AtRest): Promise<IdbShelf | undefined> {
  if (idb === undefined) {
    return undefined;
  }
  let db: IDBDatabase;
  let mirror: Map<string, Kept>;
  try {
    db = await opened(idb, name);
    mirror = await everything(db);
    if (atRest !== undefined) {
      mirror = await unsealed(mirror, atRest);
    }
  } catch {
    return undefined;
  }
  const { schedule: write, settled, close } = writeBehind(db, atRest);
  // every change made here, counted: a reload that finds one made while it read reads again, so it never puts the page behind its own writes
  let changes = 0;
  const schedule = (change: Parameters<typeof write>[0]) => {
    changes += 1;
    write(change);
  };
  const reload = async (): Promise<boolean> => {
    try {
      for (let tries = 0; tries < 4; tries++) {
        await settled();
        const before = changes;
        let fresh = await everything(db);
        if (atRest !== undefined) {
          fresh = await unsealed(fresh, atRest);
        }
        if (changes !== before) {
          continue;
        }
        mirror.clear();
        for (const [key, value] of fresh) {
          mirror.set(key, value);
        }
        return true;
      }
    } catch {
      // the page keeps what it had
    }
    return false;
  };
  return {
    getBytes: (key) => {
      const value = mirror.get(key);
      // a copy, as MMKV gives: a caller that changes it never changes the shelf
      return value instanceof Uint8Array ? value.slice() : undefined;
    },
    setBytes: (key, value) => {
      const copy = value.slice();
      mirror.set(key, copy);
      schedule({ kind: "put", key, value: copy });
    },
    getText: (key) => {
      const value = mirror.get(key);
      return typeof value === "string" ? value : undefined;
    },
    setText: (key, value) => {
      mirror.set(key, value);
      schedule({ kind: "put", key, value });
    },
    remove: (key) => {
      mirror.delete(key);
      schedule({ kind: "delete", key });
    },
    clear: () => {
      mirror.clear();
      schedule({ kind: "clear" });
    },
    keys: () => [...mirror.keys()],
    settled,
    reload,
    close,
  };
}

/** Empties the shelf `name` on disk without loading it (a signed-out launch wipes what an earlier one kept). Never throws. */
export async function wipeIdbShelf(name: string, idb: IdbFactory | undefined = pageIdb()): Promise<void> {
  if (idb === undefined) {
    return;
  }
  try {
    const db = await opened(idb, name);
    const transaction = db.transaction(STORE, "readwrite");
    transaction.objectStore(STORE).clear();
    await done(transaction);
    db.close();
  } catch {
    // a shelf that can't be cleared holds only envelopes this device sealed, which nothing else opens
  }
}
