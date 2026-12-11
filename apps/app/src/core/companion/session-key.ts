// A browser's session key (crypto objects spec, rules 116 and 117): an ECDSA P-256 key the browser's WebCrypto makes non-extractable, kept in
// IndexedDB as the key object itself, so the page signs with it and can never read it. It is the one thing a grant binds the browser by, and
// it signs companion proofs, channel proofs and the offers of a view of the person's own Chrome (rule 287), each only as the core made the message, and nothing else. Made once per login; gone at sign-out and at the login's end.

/** The kept pair: the private half can't leave WebCrypto, the public half is what the offer names. */
export interface KeptPair {
  readonly privateKey: CryptoKey;
  readonly publicKey: CryptoKey;
}

/** Where the pair is kept between visits: IndexedDB in a browser, which keeps a key object without its bytes ever reaching the page. */
export interface KeyShelf {
  get(): Promise<KeptPair | undefined>;
  put(pair: KeptPair): Promise<void>;
  delete(): Promise<void>;
}

export interface SessionKey {
  /** The public half, 65 bytes uncompressed (`0x04`, x and y): what the offer names and the grant binds. */
  readonly publicKey: Uint8Array;
  /** WebCrypto's ECDSA signature over SHA-256 of `message`: r and s, 32 bytes each, any s (the core makes s low). */
  sign(message: Uint8Array): Promise<Uint8Array>;
}

/** This browser can't make or keep a session key: no WebCrypto, or no IndexedDB (a private window may switch it off). */
export class SessionKeyUnavailable extends Error {
  override readonly name = "SessionKeyUnavailable";
}

const ALGORITHM = { name: "ECDSA", namedCurve: "P-256" } as const;
const SIGNING = { name: "ECDSA", hash: "SHA-256" } as const;

/** Makes a new session key, replacing any kept one: its private half non-extractable from the moment it exists. */
export async function makeSessionKey(shelf: KeyShelf, subtle: SubtleCrypto | undefined): Promise<SessionKey> {
  if (subtle === undefined) {
    throw new SessionKeyUnavailable("this browser has no WebCrypto");
  }
  const pair = await subtle.generateKey(ALGORITHM, false, ["sign", "verify"]);
  await shelf.put({ privateKey: pair.privateKey, publicKey: pair.publicKey });
  return sessionKey(subtle, pair, new Uint8Array(await subtle.exportKey("raw", pair.publicKey)));
}

/**
 * The kept session key, or undefined when there is none. A kept key that isn't what `makeSessionKey` makes (extractable, another curve,
 * another use) is no session key of ours and is dropped.
 */
export async function keptSessionKey(shelf: KeyShelf, subtle: SubtleCrypto | undefined): Promise<SessionKey | undefined> {
  if (subtle === undefined) {
    return undefined;
  }
  const pair = await shelf.get();
  if (pair === undefined) {
    return undefined;
  }
  if (!isSessionPair(pair)) {
    await shelf.delete();
    return undefined;
  }
  return sessionKey(subtle, pair, new Uint8Array(await subtle.exportKey("raw", pair.publicKey)));
}

function sessionKey(subtle: SubtleCrypto, pair: KeptPair, publicKey: Uint8Array): SessionKey {
  return {
    publicKey,
    sign: async (message) => new Uint8Array(await subtle.sign(SIGNING, pair.privateKey, message.slice())),
  };
}

function isSessionPair(pair: KeptPair): boolean {
  const { privateKey, publicKey } = pair;
  const isP256 = (key: CryptoKey) => key.algorithm.name === ALGORITHM.name && Reflect.get(key.algorithm, "namedCurve") === ALGORITHM.namedCurve;
  return (
    privateKey.type === "private" &&
    !privateKey.extractable &&
    privateKey.usages.length === 1 &&
    privateKey.usages[0] === "sign" &&
    publicKey.type === "public" &&
    isP256(privateKey) &&
    isP256(publicKey)
  );
}

const DATABASE = "sylo-companion";
const STORE = "keys";
const SLOT = "session";

/**
 * The companion's key store in this browser's IndexedDB: one database of its own, a record per slot (the session key, and the cache's, ./companion-cache.ts),
 * the key objects as WebCrypto made them. IndexedDB clones a non-extractable key as one, so nothing that reads the database gets a key's bytes either.
 * `run` makes one transaction on the store: what `act` asks of it is one unit, and `act` may ask more from a request's `onsuccess`.
 */
export function keyStoreOf(factory: IDBFactory | undefined): {
  readonly run: <T>(mode: IDBTransactionMode, act: (store: IDBObjectStore) => IDBRequest<T>) => Promise<T>;
} {
  const open = () =>
    new Promise<IDBDatabase>((resolve, reject) => {
      if (factory === undefined) {
        reject(new SessionKeyUnavailable("this browser keeps no IndexedDB"));
        return;
      }
      const request = factory.open(DATABASE, 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore(STORE);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(new SessionKeyUnavailable("couldn't open the browser's key store", { cause: request.error }));
    });
  const run = async <T>(mode: IDBTransactionMode, act: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
    const database = await open();
    try {
      return await new Promise<T>((resolve, reject) => {
        const transaction = database.transaction(STORE, mode);
        const request = act(transaction.objectStore(STORE));
        transaction.oncomplete = () => resolve(request.result);
        transaction.onerror = () => reject(new SessionKeyUnavailable("the browser's key store refused", { cause: transaction.error }));
        transaction.onabort = () => reject(new SessionKeyUnavailable("the browser's key store refused", { cause: transaction.error }));
      });
    } finally {
      database.close();
    }
  };
  return { run };
}

/** The session key's shelf in this browser's IndexedDB: one record, under the slot `session`. */
export function indexedDbShelf(factory: IDBFactory | undefined): KeyShelf {
  const { run } = keyStoreOf(factory);
  return {
    get: async () => pairOf(await run<unknown>("readonly", (store) => store.get(SLOT))),
    put: async (pair) => {
      await run("readwrite", (store) => store.put({ privateKey: pair.privateKey, publicKey: pair.publicKey }, SLOT));
    },
    delete: async () => {
      await run("readwrite", (store) => store.delete(SLOT));
    },
  };
}

/** This browser's WebCrypto, or undefined where there is none (a phone, or a page served without TLS). */
export function browserSubtle(): SubtleCrypto | undefined {
  // biome-ignore lint/plugin/app-web-crypto: the session key is WebCrypto's by the spec (crypto objects rule 117), and only the web build makes one.
  return globalThis.crypto?.subtle;
}

/** This browser's IndexedDB, or undefined where it keeps none. */
export function browserIndexedDb(): IDBFactory | undefined {
  // Site data can be switched off, which makes even reading the global throw.
  try {
    return globalThis.indexedDB;
  } catch {
    return undefined;
  }
}

function pairOf(value: unknown): KeptPair | undefined {
  if (typeof value !== "object" || value === null || typeof CryptoKey === "undefined") {
    return undefined;
  }
  const privateKey: unknown = Reflect.get(value, "privateKey");
  const publicKey: unknown = Reflect.get(value, "publicKey");
  return privateKey instanceof CryptoKey && publicKey instanceof CryptoKey ? { privateKey, publicKey } : undefined;
}
