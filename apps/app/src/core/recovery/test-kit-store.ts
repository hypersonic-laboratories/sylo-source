// A JS stand-in for the native Kit store module (modules/sylo-kit-store), for tests: items in memory, keyed by account as the real stores key them
// (one generic-password item per account on iOS, one Block Store entry per account on Android), failing and answering as the test says.
import type { NativeKitStore } from "./kit-store.ts";

export interface FakeNativeKitStore extends NativeKitStore {
  /** What the store holds: account to stored text. A test reads it to say what was kept; a real store has no such view. */
  readonly items: Map<string, string>;
  /** What `availability` answers: "synced", "local", "none", or a word the app doesn't know. */
  kind: string;
  /** Operations that reject, by name. */
  readonly failing: Set<"availability" | "save" | "find" | "forget">;
  /** Whether the window is secure now (`setSecure`'s last call). */
  secure: boolean;
  /** Every call, by name: `save:<account>`, `find:<account>`, `forget:<account>`. Never the words. */
  readonly calls: string[];
}

export function fakeNativeKitStore(kind = "synced"): FakeNativeKitStore {
  const store: FakeNativeKitStore = {
    items: new Map(),
    kind,
    failing: new Set(),
    secure: false,
    calls: [],
    availability: async () => {
      if (store.failing.has("availability")) {
        throw new Error("no store");
      }
      return store.kind;
    },
    save: async (account, words) => {
      store.calls.push(`save:${account}`);
      if (store.failing.has("save")) {
        throw new Error("the store did not take it");
      }
      store.items.set(account, words);
      return store.kind;
    },
    find: async (account) => {
      store.calls.push(`find:${account}`);
      if (store.failing.has("find")) {
        throw new Error("the store could not be read");
      }
      return store.items.get(account) ?? null;
    },
    forget: async (account) => {
      store.calls.push(`forget:${account}`);
      if (store.failing.has("forget")) {
        throw new Error("the store could not delete");
      }
      store.items.delete(account);
    },
    setSecure: (on) => {
      store.secure = on;
    },
  };
  return store;
}
