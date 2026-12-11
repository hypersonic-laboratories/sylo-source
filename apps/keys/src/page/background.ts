// The background key (crypto objects rules 246 and 253): a WebCrypto ECDSA P-256 key the key page makes at the join, not extractable, kept in
// the origin's storage as a key object. It signs the request and connection proofs and the retire statement, and needs no passkey: the
// allow-list of routes it may reach, and the sealed token, are what bound it. Its signature is WebCrypto's raw r followed by s.

const ALGORITHM = { name: "ECDSA", namedCurve: "P-256" } as const;

/** A background key: the private key, which can sign and never be exported, and its public half, 65 bytes from `0x04`. */
export interface Background {
  readonly key: CryptoKey;
  readonly pk: Uint8Array;
}

/** A fresh P-256 pair whose private half is not extractable. */
export async function makeBackground(subtle: SubtleCrypto = globalThis.crypto.subtle): Promise<Background> {
  const pair = await subtle.generateKey(ALGORITHM, false, ["sign"]);
  return { key: pair.privateKey, pk: new Uint8Array(await subtle.exportKey("raw", pair.publicKey)) };
}

/** `message` signed under `key`, as raw r and s (64 bytes). */
export async function sign(key: CryptoKey, message: Uint8Array, subtle: SubtleCrypto = globalThis.crypto.subtle): Promise<Uint8Array> {
  return new Uint8Array(await subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, new Uint8Array(message)));
}

/** A pair for one unlock (rule 296): sign-only, not extractable, its public half raw; held in memory until the page locks. */
export const makeUnlockKey = makeBackground;
