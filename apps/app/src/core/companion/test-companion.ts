// For tests only: a browser's IndexedDB stood in for by the little of it the session key's shelf uses, cloning what it keeps as IndexedDB does,
// and an account whose dev device signs a web login's grant, with your Sylo's side checking the proofs a companion makes.
import { type Result, SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { CompanionLogin } from "./login.ts";

type Handler = ((event: unknown) => void) | null;

interface FakeRequest {
  result: unknown;
  error: unknown;
  onsuccess: Handler;
  onerror: Handler;
  onupgradeneeded: Handler;
}

interface FakeTransaction {
  error: unknown;
  oncomplete: Handler;
  onerror: Handler;
  onabort: Handler;
  objectStore(name: string): FakeObjectStore;
}

interface FakeObjectStore {
  get(key: string): FakeRequest;
  put(value: unknown, key: string): FakeRequest;
  delete(key: string): FakeRequest;
}

export interface FakeIndexedDb {
  readonly factory: IDBFactory;
  /** Every value every database holds, as IndexedDB would hand it back. */
  records(): unknown[];
}

const later = (act: () => void) => setTimeout(act, 0);

function request(): FakeRequest {
  return { result: undefined, error: null, onsuccess: null, onerror: null, onupgradeneeded: null };
}

export function fakeIndexedDb(): FakeIndexedDb {
  const databases = new Map<string, Map<string, Map<string, unknown>>>();
  // IndexedDB runs one readwrite transaction at a time on a database: the next waits for the one before it to complete
  let writing: Promise<void> = Promise.resolve();
  const database = (stores: Map<string, Map<string, unknown>>) => ({
    createObjectStore: (name: string) => {
      stores.set(name, new Map());
      return {};
    },
    transaction: (name: string, mode?: IDBTransactionMode): FakeTransaction => {
      const gate = mode === "readwrite" ? writing : Promise.resolve();
      let release = () => {};
      if (mode === "readwrite") {
        writing = new Promise<void>((resolve) => {
          release = resolve;
        });
      }
      const store = stores.get(name);
      if (store === undefined) {
        throw new Error(`no object store ${name}`);
      }
      let pending = 0;
      const transaction: FakeTransaction = {
        error: null,
        oncomplete: null,
        onerror: null,
        onabort: null,
        objectStore: () => ({
          get: (key) => op(() => (store.has(key) ? structuredClone(store.get(key)) : undefined)),
          put: (value, key) => {
            const copy = structuredClone(value);
            return op(() => {
              store.set(key, copy);
              return key;
            });
          },
          delete: (key) =>
            op(() => {
              store.delete(key);
              return undefined;
            }),
        }),
      };
      const op = (act: () => unknown): FakeRequest => {
        const asked = request();
        pending += 1;
        void gate.then(() =>
          later(() => {
            asked.result = act();
            asked.onsuccess?.({ target: asked });
            pending -= 1;
            if (pending === 0) {
              later(() => {
                release();
                transaction.oncomplete?.({});
              });
            }
          }),
        );
        return asked;
      };
      return transaction;
    },
    close: () => undefined,
  });
  const factory = {
    open: (name: string) => {
      const opening = request();
      later(() => {
        const known = databases.get(name);
        const stores = known ?? new Map<string, Map<string, unknown>>();
        databases.set(name, stores);
        opening.result = database(stores);
        if (known === undefined) {
          opening.onupgradeneeded?.({ target: opening });
        }
        opening.onsuccess?.({ target: opening });
      });
      return opening;
    },
  };
  const records = () =>
    [...databases.values()].flatMap((stores) => [...stores.values()].flatMap((store) => [...store.values()].map((value) => structuredClone(value))));
  return { factory: factory as unknown as IDBFactory, records };
}

export const T0 = Date.UTC(2026, 9, 15, 9, 0, 0);
export const HOURS_12 = 43_200_000;
const module = await loadModule();

/** A crypto core instance as the browser opens one, in staging. */
export function browserCrypto(): Promise<SyloCrypto> {
  return Promise.resolve(SyloCrypto.instantiate(module, { environment: "staging" }));
}

function ok<T>(outcome: Result<T>): T {
  if (!outcome.ok) {
    throw new Error(`refused: ${outcome.code}`);
  }
  return outcome;
}

/**
 * An account whose one device is a dev device, and your Sylo's side of it: the chain pinned from the genesis and an activation, as a sealed
 * Sylo holds them. `grant` signs a web login's grant naming a browser's session key, as the approving device does (crypto objects, rule 116).
 */
export function accountAndSylo() {
  const phone = SyloCrypto.instantiate(module, { environment: "staging" });
  const device = phone.createDevDevice();
  const epochs = ["connectors", "conversation", "core", "files"].map((scope) => ({ scope, epoch: 1, from: T0 }));
  const { head } = ok(device.genesis({ at: T0, epochs }));
  const opened = ok(phone.openChain({ heads: [head], pinned: null }));
  const sylo = SyloCrypto.instantiate(module, { environment: "staging" });
  const syloChain = ok(sylo.openChain({ heads: [head], pinned: null })).chain;
  const activation = sylo.createActivation();
  const grant = (browser: Uint8Array, exp = T0 + HOURS_12): { readonly bytes: Uint8Array; readonly id: Uint8Array } => {
    const scopes = ["connectors", "conversation", "core", "files"].map((scope) => ({ scope, epoch: 1 }));
    const members = {
      kind: "web",
      account: opened.account,
      bundle: opened.chain.last().head,
      scopes,
      nbf: T0,
      exp,
      reads: 1_000_000,
      releases: 100_000,
      browser,
    };
    const signed = ok(device.sign("intent", members, "passcode")).signed;
    return { bytes: signed, id: ok(phone.decodeObject("intent", signed)).id };
  };
  /** A login as the pairing would give it, for a grant `grant` made. */
  const login = (made: { readonly bytes: Uint8Array; readonly id: Uint8Array }, exp = T0 + HOURS_12): CompanionLogin => ({
    account: encodeBase64url(opened.account),
    grant: encodeBase64url(made.bytes),
    id: encodeBase64url(made.id),
    exp,
    session: encodeBase64url(new Uint8Array(32).fill(5)),
    user: "user-1",
  });
  return { account: opened.account, sylo, syloChain, activation, grant, login };
}
