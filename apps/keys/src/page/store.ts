// The key page's storage: its own origin's IndexedDB, one object store by name, of byte strings and, for the background key, one WebCrypto key
// (non-extractable, stored by structured clone). The app's origin can't read it, and a write of several names is one transaction, so a join is
// stored whole or not at all. A few names are rewritten as the page goes on (the head, the sealed session, the sealed scopes, the sealed talk
// secrets and the refusal of a device's talk wraps once its chats were taken back); the rest are add-only.
//
// The page's keys live in memory while its storage lives here, and the two must not part: when the database is deleted, upgraded or closed
// under the page (another tab's sign-out, the person clearing site data, the browser evicting it), the store says so (`onLost`), and the page
// locks. Every call has a deadline, so a store that hangs ends a ceremony as a failure rather than holding the keys open.

/** What the store holds: bytes, or a WebCrypto key. */
export type Value = Uint8Array | CryptoKey;

/** The names rewritten in place by `replace`; every other name is written once. */
export const REPLACEABLE: ReadonlySet<string> = new Set([
  "head",
  "sealed-session",
  "sealed-scopes",
  "sealed-seen",
  "byitself-times",
  "pending-retire",
  "lock-ls",
  "sealed-talk",
  "talk-refused",
  "talk-newest",
]);

/** The origin's own storage, by name. */
export interface Store {
  get(name: string): Promise<Uint8Array | undefined>;
  /** A stored WebCrypto key, or undefined. */
  getKey(name: string): Promise<CryptoKey | undefined>;
  /** Writes `entries` as one transaction, add-only: if any of the names is stored already, none is written and it fails. A join is written once,
   * so a late write of an old one (a lock freed its slot, a newer join took it) can't replace the newer. */
  put(entries: Readonly<Record<string, Value>>): Promise<void>;
  /** Rewrites names of `REPLACEABLE`, as one transaction (any other name fails it). */
  replace(entries: Readonly<Record<string, Uint8Array>>): Promise<void>;
  /** Deletes names of `REPLACEABLE`, as one transaction (any other name fails it): what a page clears of its own, leaving the rest. */
  remove(names: readonly string[]): Promise<void>;
  /** Deletes the whole database: every name, the keys with them. */
  wipe(): Promise<void>;
  /** Calls `listener` whenever the storage goes from under the page: the database deleted or upgraded by another tab, or closed by the
   * browser. The page locks then, whatever else it believes about what is stored. */
  onLost?(listener: () => void): void;
}

/** The database and its one object store. A new version of what is stored takes a new database version and its upgrade. */
export const DATABASE = "sylo-keys";
const VERSION = 2;
const OBJECTS = "keys";

/** How long an open, a read or a write may take before it fails. */
export const DEADLINE_MS = 10_000;

/** A failure of the store itself. Its name is its own, so a browser's `AbortError` from a forced close is never taken for the person's cancel. */
export class StoreError extends Error {
  override readonly name = "StoreError";
}

function request<T>(asked: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    asked.onsuccess = () => resolve(asked.result);
    asked.onerror = () => reject(asked.error ?? new Error("IndexedDB request failed"));
  });
}

function isKey(value: unknown): value is CryptoKey {
  return typeof CryptoKey !== "undefined" && value instanceof CryptoKey;
}

function finished(transaction: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error("IndexedDB write failed"));
    transaction.onabort = () => reject(transaction.error ?? new Error("IndexedDB write aborted"));
  });
}

function bytesOf(value: unknown): Uint8Array | undefined {
  if (value instanceof Uint8Array) {
    return new Uint8Array(value);
  }
  return value instanceof ArrayBuffer ? new Uint8Array(value.slice(0)) : undefined;
}

export interface StoreOptions {
  /** The deadline of an open, a read and a write, in milliseconds. */
  readonly deadlineMs?: number;
}

/** The store in `factory`'s database, opened at its first use. A connection that goes (the database deleted or upgraded by another tab, or
 * closed by the browser) is let go and opened again at the next use, and `onLost` listeners are told. */
export function indexedStore(factory: IDBFactory, options: StoreOptions = {}): Store {
  const deadline = options.deadlineMs ?? DEADLINE_MS;
  const lost = new Set<() => void>();
  let opened: Promise<IDBDatabase> | undefined;

  /** The connection `attempt` made is gone: the next use opens again, and the page is told. */
  const release = (attempt: Promise<IDBDatabase>): void => {
    if (opened === attempt) {
      opened = undefined;
    }
    for (const listener of [...lost]) {
      listener();
    }
  };

  /** A transaction on `attempt`'s connection; a connection already closed under us (no event reached us) is released. */
  const transact = (attempt: Promise<IDBDatabase>, db: IDBDatabase, mode: IDBTransactionMode, init?: IDBTransactionOptions): IDBTransaction => {
    try {
      return db.transaction(OBJECTS, mode, init);
    } catch (error) {
      release(attempt);
      throw error;
    }
  };

  const database = (): Promise<IDBDatabase> => {
    if (opened !== undefined) {
      return opened;
    }
    const attempt: Promise<IDBDatabase> = new Promise<IDBDatabase>((resolve, reject) => {
      let settled = false;
      // The request goes on after an attempt is given up on: a connection it makes later is closed, and no state of ours is touched.
      const giveUp = (error: Error): void => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          if (opened === attempt) {
            opened = undefined;
          }
          reject(error);
        }
      };
      const timer = setTimeout(() => giveUp(new StoreError("IndexedDB open timed out")), deadline);
      let asked: IDBOpenDBRequest;
      try {
        asked = factory.open(DATABASE, VERSION);
      } catch (error) {
        giveUp(new StoreError("IndexedDB open failed", { cause: error }));
        return;
      }
      // Version 2 drops version 1's store (a registration of the first design, never deployed) and makes a fresh one.
      asked.onupgradeneeded = (event) => {
        const was = (event as IDBVersionChangeEvent | undefined)?.oldVersion ?? 0;
        if (was === 1 && asked.result.objectStoreNames.contains(OBJECTS)) {
          asked.result.deleteObjectStore(OBJECTS);
        }
        if (!asked.result.objectStoreNames.contains(OBJECTS)) {
          asked.result.createObjectStore(OBJECTS);
        }
      };
      asked.onsuccess = () => {
        const db = asked.result;
        if (settled) {
          db.close();
          return;
        }
        settled = true;
        clearTimeout(timer);
        db.onversionchange = () => {
          db.close();
          release(attempt);
        };
        // The browser closed it: the origin's data cleared, or evicted, or the disk failed.
        db.onclose = () => release(attempt);
        resolve(db);
      };
      asked.onerror = () => giveUp(new StoreError("IndexedDB open failed", { cause: asked.error }));
      asked.onblocked = () => giveUp(new StoreError("IndexedDB open blocked"));
    });
    opened = attempt;
    return attempt;
  };

  /** `work`, failing at the deadline (`overdue` then runs, to abandon what it started) and with a `StoreError` for anything else. */
  const within = <T>(what: string, work: (overdue: (undo: () => void) => void) => Promise<T>): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      let undo: (() => void) | undefined;
      const timer = setTimeout(() => {
        try {
          undo?.();
        } catch {
          // Already over.
        }
        reject(new StoreError(`IndexedDB ${what} timed out`));
      }, deadline);
      work((abandon) => {
        undo = abandon;
      }).then(
        (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        (error: unknown) => {
          clearTimeout(timer);
          reject(error instanceof StoreError ? error : new StoreError(`IndexedDB ${what} failed`, { cause: error }));
        },
      );
    });

  return {
    get: (name) =>
      within("read", async () => {
        const attempt = database();
        const db = await attempt;
        return bytesOf(await request(transact(attempt, db, "readonly").objectStore(OBJECTS).get(name)));
      }),
    getKey: (name) =>
      within("read", async () => {
        const attempt = database();
        const db = await attempt;
        const value: unknown = await request(transact(attempt, db, "readonly").objectStore(OBJECTS).get(name));
        return isKey(value) ? value : undefined;
      }),
    put: (entries) =>
      within("write", async (overdue) => {
        const attempt = database();
        const db = await attempt;
        const transaction = transact(attempt, db, "readwrite", { durability: "strict" });
        overdue(() => transaction.abort());
        const objects = transaction.objectStore(OBJECTS);
        // Add-only: a name that is stored already fails the whole transaction (ConstraintError), so a join whose write landed late
        // never replaces the one the page now holds a key for.
        for (const [name, value] of Object.entries(entries)) {
          objects.add(value instanceof Uint8Array ? new Uint8Array(value) : value, name);
        }
        await finished(transaction);
      }),
    replace: (entries) =>
      within("write", async (overdue) => {
        const names = Object.keys(entries);
        if (names.some((name) => !REPLACEABLE.has(name))) {
          throw new StoreError("IndexedDB write refused: a name that is written once");
        }
        const attempt = database();
        const db = await attempt;
        const transaction = transact(attempt, db, "readwrite", { durability: "strict" });
        overdue(() => transaction.abort());
        const objects = transaction.objectStore(OBJECTS);
        for (const [name, bytes] of Object.entries(entries)) {
          objects.put(new Uint8Array(bytes), name);
        }
        await finished(transaction);
      }),
    remove: (names) =>
      within("write", async (overdue) => {
        if (names.some((name) => !REPLACEABLE.has(name))) {
          throw new StoreError("IndexedDB delete refused: a name that is written once");
        }
        const attempt = database();
        const db = await attempt;
        const transaction = transact(attempt, db, "readwrite", { durability: "strict" });
        overdue(() => transaction.abort());
        const objects = transaction.objectStore(OBJECTS);
        for (const name of names) {
          objects.delete(name);
        }
        await finished(transaction);
      }),
    wipe: () =>
      within("wipe", async () => {
        // Our own connection hears `versionchange`, closes and lets go (the page locks, as it must); the deletion then goes through.
        const asked = factory.deleteDatabase(DATABASE);
        await new Promise<void>((resolve, reject) => {
          asked.onsuccess = () => resolve();
          asked.onerror = () => reject(asked.error ?? new Error("IndexedDB delete failed"));
        });
      }),
    onLost: (listener) => {
      lost.add(listener);
    },
  };
}
