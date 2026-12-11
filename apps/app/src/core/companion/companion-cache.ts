// What a web login keeps of the person's data between visits (core/cache): the same cache a device keeps, with its seal done by the browser. A login
// has no device and so no keys of the person's (./companion-core.ts); the cache's shelf (core/cache/idb-shelf.ts) encrypts everything it puts in IndexedDB
// with an AES-GCM key of this login's, made non-extractable by WebCrypto and kept beside the session key in the companion's own database. The key lives
// exactly as long as the login does: every end deletes it first (`CompanionCore.#forget`), so whatever was written is bytes nothing can open.
//
// What it protects: the shelf is not legible to anyone looking through the profile's IndexedDB without running the page's own code, a login's cache
// never opens under another login's key, and deleting one small record makes the whole shelf unreadable at once. What it does not: a reader of the
// profile's files on disk (Chrome keeps a non-extractable key's material in the same place, so the protection there is the account's disk, as for the
// session key), or script running in the page, which already reads the whole history live.

import type { AtRest, Kept } from "../cache/idb-shelf.ts";
import { randomBytes } from "../platform/random.ts";
import { keyStoreOf } from "./session-key.ts";

/** A login with less than this left keeps no cache: a "Shared computer" login (12 hours) never does, so a library's computer left logged in holds nothing. */
export const KEEP_CACHE_LEFT_MS = 24 * 60 * 60 * 1000;

const SLOT = "cache";
const VERSION = 1;
const IV_BYTES = 12;
const HEADER = 2 + IV_BYTES;
const KIND_BYTES = 0;
const KIND_TEXT = 1;
const ALGORITHM = { name: "AES-GCM", length: 256 } as const;

/** The key and whose login it is for: the account and the grant's id, as the login names them. */
export interface CacheKeyRecord {
  readonly key: CryptoKey;
  readonly account: string;
  readonly grant: string;
  readonly made: number;
}

/** Reading the kept key and nothing else: what a page that must never make, replace or delete one holds (the web's paint stage, src/boot/paint). */
export interface CacheKeyReader {
  /** This login's kept key, or undefined when none is kept for it (none, another login's, or one that is not ours). Never makes, replaces or deletes. */
  get(login: { readonly account: string; readonly grant: string }): Promise<CryptoKey | undefined>;
}

export interface CacheKeyShelf {
  /** This login's key: the kept one, or a new one kept (once across tabs); a kept key of another login, or one that is not ours, is replaced. */
  ensure(login: { readonly account: string; readonly grant: string }, subtle: SubtleCrypto, now: number): Promise<CryptoKey>;
  /** Deletes the key: everything it sealed is bytes nothing opens from then on. */
  delete(): Promise<void>;
}

/** A key made as `ensure` makes it and nothing else: AES-GCM 256, not extractable, for encrypting and decrypting only. */
export function isCacheKey(key: unknown): key is CryptoKey {
  return (
    typeof CryptoKey !== "undefined" &&
    key instanceof CryptoKey &&
    key.type === "secret" &&
    !key.extractable &&
    key.algorithm.name === ALGORITHM.name &&
    Reflect.get(key.algorithm, "length") === ALGORITHM.length &&
    key.usages.length === 2 &&
    key.usages.includes("encrypt") &&
    key.usages.includes("decrypt")
  );
}

function recordOf(value: unknown): CacheKeyRecord | undefined {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const key: unknown = Reflect.get(value, "key");
  const account: unknown = Reflect.get(value, "account");
  const grant: unknown = Reflect.get(value, "grant");
  const made: unknown = Reflect.get(value, "made");
  return isCacheKey(key) && typeof account === "string" && typeof grant === "string" && typeof made === "number" ? { key, account, grant, made } : undefined;
}

/** The cache key's shelf: the `cache` record of the companion's IndexedDB, beside the session key's. */
export function indexedDbCacheKeys(factory: IDBFactory | undefined): CacheKeyShelf & CacheKeyReader {
  const { run } = keyStoreOf(factory);
  const isFor = (record: CacheKeyRecord | undefined, login: { readonly account: string; readonly grant: string }): record is CacheKeyRecord =>
    record !== undefined && record.account === login.account && record.grant === login.grant;
  return {
    get: async (login) => {
      const kept = recordOf(await run<unknown>("readonly", (store) => store.get(SLOT)));
      return isFor(kept, login) ? kept.key : undefined;
    },
    ensure: async (login, subtle, now) => {
      const kept = recordOf(await run<unknown>("readonly", (store) => store.get(SLOT)));
      if (isFor(kept, login)) {
        return kept.key;
      }
      const fresh = await subtle.generateKey(ALGORITHM, false, ["encrypt", "decrypt"]);
      let chosen = fresh;
      // one transaction: another tab that made one meanwhile wins, and both end with the same key
      await run<unknown>("readwrite", (store) => {
        const read = store.get(SLOT);
        read.onsuccess = () => {
          const there = recordOf(read.result);
          if (isFor(there, login)) {
            chosen = there.key;
          } else {
            store.put({ key: fresh, account: login.account, grant: login.grant, made: now }, SLOT);
          }
        };
        return read;
      });
      return chosen;
    },
    delete: async () => {
      await run("readwrite", (store) => store.delete(SLOT));
    },
  };
}

const text = new TextEncoder();
const additional = (kind: number, key: string): Uint8Array => text.encode(`sylo-cache/${VERSION}|${kind}|${key}`);

/**
 * The shelf's codec under `key`: `[version][kind][iv][ciphertext and tag]`, the kind saying text or bytes, the authenticated data naming the shelf key
 * and the kind, so a value moved to another key, or from text to bytes, does not open.
 */
export function atRestUnder(subtle: SubtleCrypto, key: CryptoKey): AtRest {
  return {
    seal: async (shelfKey: string, value: Kept) => {
      const kind = typeof value === "string" ? KIND_TEXT : KIND_BYTES;
      const plain = typeof value === "string" ? text.encode(value) : value;
      const iv = randomBytes(IV_BYTES);
      const sealed = new Uint8Array(
        await subtle.encrypt({ name: ALGORITHM.name, iv: iv.slice(), additionalData: additional(kind, shelfKey).slice() }, key, plain.slice()),
      );
      const out = new Uint8Array(HEADER + sealed.length);
      out[0] = VERSION;
      out[1] = kind;
      out.set(iv, 2);
      out.set(sealed, HEADER);
      return out;
    },
    open: async (shelfKey: string, stored: Uint8Array) => {
      const kind = stored[1];
      if (stored.length <= HEADER || stored[0] !== VERSION || (kind !== KIND_BYTES && kind !== KIND_TEXT)) {
        return undefined;
      }
      try {
        const plain = new Uint8Array(
          await subtle.decrypt(
            { name: ALGORITHM.name, iv: stored.slice(2, HEADER), additionalData: additional(kind, shelfKey).slice() },
            key,
            stored.slice(HEADER),
          ),
        );
        return kind === KIND_TEXT ? new TextDecoder().decode(plain) : plain;
      } catch {
        return undefined;
      }
    },
  };
}

/** What the cache opens with for a login: who it belongs to, and the shelf's codec. */
export interface CompanionCache {
  /** `web.<account>.<grant id>`: it can never equal a device's owner (`<account>.<device>`), and names exactly one login. */
  readonly owner: string;
  readonly atRest: AtRest;
}

export const companionOwner = (login: { readonly account: string; readonly id: string }): string => `web.${login.account}.${login.id}`;
