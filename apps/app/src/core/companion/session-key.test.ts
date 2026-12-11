// The browser's session key: made by WebCrypto non-extractable, kept in IndexedDB as the key object, read back on the next visit, and gone once
// deleted. What the browser's storage holds of it can sign and can't be read (crypto objects spec, rule 116).
import { describe, expect, it } from "vitest";
import { indexedDbShelf, type KeptPair, type KeyShelf, keptSessionKey, makeSessionKey, SessionKeyUnavailable } from "./session-key.ts";
import { fakeIndexedDb } from "./test-companion.ts";

const subtle = globalThis.crypto.subtle;

async function verifies(publicKey: Uint8Array, signature: Uint8Array, message: Uint8Array): Promise<boolean> {
  const key = await subtle.importKey("raw", publicKey.slice(), { name: "ECDSA", namedCurve: "P-256" }, true, ["verify"]);
  return subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, signature.slice(), message.slice());
}

describe("the browser's session key", () => {
  it("is made non-extractable, kept in IndexedDB, signs, and comes back on the next visit", async () => {
    const indexedDb = fakeIndexedDb();
    const made = await makeSessionKey(indexedDbShelf(indexedDb.factory), subtle);
    expect(made.publicKey).toHaveLength(65);
    expect(made.publicKey[0]).toBe(4);
    const message = new TextEncoder().encode("a companion proof's message");
    const signature = await made.sign(message);
    expect(signature).toHaveLength(64);
    expect(await verifies(made.publicKey, signature, message)).toBe(true);

    const again = await keptSessionKey(indexedDbShelf(indexedDb.factory), subtle);
    expect(again?.publicKey).toEqual(made.publicKey);
    expect(await verifies(made.publicKey, (await again?.sign(message)) ?? new Uint8Array(), message)).toBe(true);
  });

  it("holds nothing in the browser's storage that gives the key's bytes: only key objects, the private one non-extractable", async () => {
    const indexedDb = fakeIndexedDb();
    await makeSessionKey(indexedDbShelf(indexedDb.factory), subtle);
    const records = indexedDb.records();
    expect(records).toHaveLength(1);
    const kept = records[0] as KeptPair;
    expect(Object.keys(kept).sort()).toEqual(["privateKey", "publicKey"]);
    expect(kept.privateKey).toBeInstanceOf(CryptoKey);
    expect(kept.privateKey.extractable).toBe(false);
    expect(kept.privateKey.usages).toEqual(["sign"]);
    await expect(subtle.exportKey("pkcs8", kept.privateKey)).rejects.toThrow();
    await expect(subtle.exportKey("jwk", kept.privateKey)).rejects.toThrow();
  });

  it("is gone once deleted, and a new one replaces the old", async () => {
    const indexedDb = fakeIndexedDb();
    const shelf = indexedDbShelf(indexedDb.factory);
    const first = await makeSessionKey(shelf, subtle);
    const second = await makeSessionKey(shelf, subtle);
    expect(second.publicKey).not.toEqual(first.publicKey);
    expect((await keptSessionKey(shelf, subtle))?.publicKey).toEqual(second.publicKey);
    expect(indexedDb.records()).toHaveLength(1);
    await shelf.delete();
    expect(await keptSessionKey(shelf, subtle)).toBeUndefined();
    expect(indexedDb.records()).toHaveLength(0);
  });

  it("drops a kept key that isn't one it makes: an extractable one, or one of another curve", async () => {
    const indexedDb = fakeIndexedDb();
    const shelf = indexedDbShelf(indexedDb.factory);
    const extractable = await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    await shelf.put(extractable);
    expect(await keptSessionKey(shelf, subtle)).toBeUndefined();
    expect(indexedDb.records()).toHaveLength(0);
    const otherCurve = await subtle.generateKey({ name: "ECDSA", namedCurve: "P-384" }, false, ["sign", "verify"]);
    await shelf.put(otherCurve);
    expect(await keptSessionKey(shelf, subtle)).toBeUndefined();
  });

  it("can't be made where the browser keeps no IndexedDB or has no WebCrypto", async () => {
    await expect(makeSessionKey(indexedDbShelf(undefined), subtle)).rejects.toBeInstanceOf(SessionKeyUnavailable);
    const shelf: KeyShelf = { get: async () => undefined, put: async () => undefined, delete: async () => undefined };
    await expect(makeSessionKey(shelf, undefined)).rejects.toBeInstanceOf(SessionKeyUnavailable);
    expect(await keptSessionKey(shelf, undefined)).toBeUndefined();
  });
});
