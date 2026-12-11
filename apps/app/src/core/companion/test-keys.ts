/**
 * For tests only: the companion's key database (core/companion/session-key.ts `keyStoreOf`) stood in for by the little of IndexedDB it uses, cloning what it keeps as
 * IndexedDB does (a non-extractable key is cloned as one). core/companion/test-companion.ts has the same, but loads the crypto core's WebAssembly module on import.
 */
type Handler = ((event: unknown) => void) | null;

interface Req {
  result: unknown;
  error: unknown;
  onsuccess: Handler;
  onerror: Handler;
  onupgradeneeded: Handler;
}

const tick = (act: () => void) => queueMicrotask(act);

export function fakeKeyDb(): { readonly factory: IDBFactory; records(): unknown[] } {
  const stores = new Map<string, Map<string, unknown>>();
  let created = false;
  const database = {
    createObjectStore: (name: string) => {
      stores.set(name, new Map());
      return {};
    },
    transaction: (name: string) => {
      const store = stores.get(name);
      if (store === undefined) {
        throw new Error(`no object store ${name}`);
      }
      let pending = 0;
      const transaction: { oncomplete: Handler; onerror: Handler; onabort: Handler; error: unknown; objectStore: () => unknown } = {
        oncomplete: null,
        onerror: null,
        onabort: null,
        error: null,
        objectStore: () => ({
          get: (key: string) => op(() => (store.has(key) ? structuredClone(store.get(key)) : undefined)),
          put: (value: unknown, key: string) => {
            const copy = structuredClone(value);
            return op(() => {
              store.set(key, copy);
              return key;
            });
          },
          delete: (key: string) =>
            op(() => {
              store.delete(key);
              return undefined;
            }),
        }),
      };
      const op = (act: () => unknown): Req => {
        const asked: Req = { result: undefined, error: null, onsuccess: null, onerror: null, onupgradeneeded: null };
        pending += 1;
        tick(() => {
          asked.result = act();
          asked.onsuccess?.({ target: asked });
          pending -= 1;
          if (pending === 0) {
            tick(() => transaction.oncomplete?.({}));
          }
        });
        return asked;
      };
      return transaction;
    },
    close: () => undefined,
  };
  const factory = {
    open: () => {
      const opening: Req = { result: undefined, error: null, onsuccess: null, onerror: null, onupgradeneeded: null };
      tick(() => {
        opening.result = database;
        if (!created) {
          created = true;
          opening.onupgradeneeded?.({ target: opening });
        }
        opening.onsuccess?.({ target: opening });
      });
      return opening;
    },
  };
  return { factory: factory as unknown as IDBFactory, records: () => [...stores.values()].flatMap((store) => [...store.values()]) };
}
