// What pairing left in the extension for the sealed view: the account's head pinned in `chrome.storage.local`, and the session key the pairing
// named, a non-extractable ECDSA key in the extension's own IndexedDB (the companion's key shelf: database `sylo-companion`, store `keys`, record
// `session`), which signs without the page or anything else ever reading it.
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { ViewKeys } from "./view-session.ts";

/** Where pairing keeps the pinned head (base64url of the signed head). */
const HEAD_KEY = "pairing.head";
const DATABASE = "sylo-companion";
const STORE = "keys";
const SLOT = "session";
/** Where the ids of the offers taken are kept: `chrome.storage.session`, which outlives the worker's restarts and not the browser's. */
const SEEN_KEY = "view.seen";
/** How many offers' ids are kept: far more than the views one browser session sees in an offer's two minutes of life. */
const SEEN_MAX = 256;

async function keptPair(): Promise<{ readonly privateKey: CryptoKey; readonly publicKey: CryptoKey } | undefined> {
  const database = await new Promise<IDBDatabase | undefined>((resolve) => {
    const request = indexedDB.open(DATABASE, 1);
    // A store that was never made is no session key: the upgrade is aborted rather than creating an empty one.
    request.onupgradeneeded = () => request.transaction?.abort();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(undefined);
  });
  if (database === undefined) {
    return undefined;
  }
  try {
    const read = database.transaction(STORE).objectStore(STORE).get(SLOT);
    const value = await new Promise<unknown>((resolve) => {
      read.onsuccess = () => resolve(read.result);
      read.onerror = () => resolve(undefined);
    });
    const privateKey: unknown = value === null || typeof value !== "object" ? undefined : Reflect.get(value, "privateKey");
    const publicKey: unknown = value === null || typeof value !== "object" ? undefined : Reflect.get(value, "publicKey");
    // Only a key as pairing makes it: ECDSA P-256, the private half unextractable and for signing alone.
    const sound =
      privateKey instanceof CryptoKey &&
      publicKey instanceof CryptoKey &&
      !privateKey.extractable &&
      privateKey.type === "private" &&
      privateKey.usages.length === 1 &&
      privateKey.usages[0] === "sign" &&
      Reflect.get(privateKey.algorithm, "namedCurve") === "P-256";
    return sound ? { privateKey, publicKey } : undefined;
  } catch {
    return undefined;
  } finally {
    database.close();
  }
}

export const chromeViewKeys: ViewKeys = {
  async head() {
    const stored = (await chrome.storage.local.get([HEAD_KEY]))[HEAD_KEY];
    return typeof stored === "string" ? decodeBase64url(stored) : undefined;
  },
  async seen(offer) {
    const id = encodeBase64url(offer);
    const stored = (await chrome.storage.session.get([SEEN_KEY]))[SEEN_KEY];
    const ids = Array.isArray(stored) ? stored.filter((each): each is string => typeof each === "string") : [];
    if (ids.includes(id)) {
      return true;
    }
    await chrome.storage.session.set({ [SEEN_KEY]: [...ids, id].slice(-SEEN_MAX) });
    return false;
  },
  async session() {
    const pair = await keptPair();
    if (pair === undefined) {
      return undefined;
    }
    const pk = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
    return {
      pk,
      sign: async (message) => new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, message.slice())),
    };
  },
};
