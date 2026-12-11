/**
 * Just enough of IndexedDB for the web shelf's tests (./idb-shelf.ts): databases by name, object stores of string keys, requests answered on a
 * later tick, values copied in and out as the browser's structured clone does. `disk` is what a later launch would read.
 */
import type { IdbFactory } from "./idb-shelf.ts";

type Disk = Map<string, Map<string, Map<string, unknown>>>;

export interface FakeIdb extends IdbFactory {
  /** Every database, store and value written so far (committed transactions only). */
  readonly disk: Disk;
  /** Every value lying in the store `store` of database `name`. */
  values(name: string, store?: string): unknown[];
  /** A newer page asks for a new version: every open connection hears `versionchange`. */
  upgradeElsewhere(): void;
  /** The next `open` is answered only once the function returned is called (a slow disk under a load). */
  holdNextOpen(): () => void;
}

// microtasks, not timers: the tests fake their timers, and the browser answers IndexedDB whatever the page's timers do
const later = (run: () => void) => queueMicrotask(run);

function request<T>(compute: () => T): IDBRequest<T> {
  const req = { result: undefined as T | undefined, error: null, onsuccess: null as (() => void) | null, onerror: null } as unknown as IDBRequest<T> & {
    result: T;
  };
  later(() => {
    req.result = compute();
    req.onsuccess?.call(req, {} as Event);
  });
  return req;
}

/** A transaction on one store: each request is answered on a later tick, and the transaction completes once none is left. */
function transactionOn(live: Map<string, unknown>): IDBTransaction {
  let pending = 0;
  const transaction = { oncomplete: null, onerror: null, onabort: null, error: null, objectStore: () => objectStore } as unknown as IDBTransaction;
  const track = <T>(compute: () => T): IDBRequest<T> => {
    pending += 1;
    return request(() => {
      const result = compute();
      pending -= 1;
      later(() => {
        if (pending === 0) {
          transaction.oncomplete?.call(transaction, {} as Event);
        }
      });
      return result;
    });
  };
  const objectStore = {
    getAllKeys: () => track(() => [...live.keys()]),
    getAll: () => track(() => [...live.values()].map((value) => structuredClone(value))),
    put: (value: unknown, key: string) =>
      track(() => {
        live.set(key, structuredClone(value));
        return key;
      }),
    delete: (key: string) => track(() => void live.delete(key)),
    clear: () => track(() => void live.clear()),
  };
  return transaction;
}

export function fakeIdb(): FakeIdb {
  const disk: Disk = new Map();
  const connections: IDBDatabase[] = [];
  let hold: { release?: () => void; isReleased: boolean } | undefined;
  const database = (name: string): IDBDatabase => {
    const stores = disk.get(name) ?? new Map<string, Map<string, unknown>>();
    disk.set(name, stores);
    let isClosed = false;
    const db = {
      objectStoreNames: { contains: (store: string) => stores.has(store) },
      createObjectStore: (store: string) => {
        stores.set(store, new Map());
      },
      onversionchange: null as (() => void) | null,
      close: () => {
        isClosed = true;
      },
      transaction: (store: string) => {
        if (isClosed) {
          throw new Error("InvalidStateError: the connection is closed");
        }
        const live = stores.get(store);
        if (live === undefined) {
          throw new Error(`no store ${store}`);
        }
        return transactionOn(live);
      },
    };
    connections.push(db as unknown as IDBDatabase);
    return db as unknown as IDBDatabase;
  };
  return {
    disk,
    holdNextOpen: () => {
      const held: { release?: () => void; isReleased: boolean } = { isReleased: false };
      hold = held;
      return () => {
        held.isReleased = true;
        held.release?.();
      };
    },
    upgradeElsewhere: () => {
      for (const db of connections) {
        db.onversionchange?.call(db, {} as IDBVersionChangeEvent);
      }
    },
    values: (name, store = "shelf") => [...(disk.get(name)?.get(store)?.values() ?? [])],
    open: (name: string) => {
      const isNew = !disk.get(name)?.size;
      const req = { result: undefined, error: null, onsuccess: null, onerror: null, onblocked: null, onupgradeneeded: null } as unknown as IDBOpenDBRequest & {
        result: IDBDatabase;
      };
      const answer = () =>
        later(() => {
          req.result = database(name);
          if (isNew) {
            req.onupgradeneeded?.call(req, {} as IDBVersionChangeEvent);
          }
          req.onsuccess?.call(req, {} as Event);
        });
      const held = hold;
      hold = undefined;
      if (held === undefined || held.isReleased) {
        answer();
      } else {
        held.release = answer;
      }
      return req;
    },
  };
}
