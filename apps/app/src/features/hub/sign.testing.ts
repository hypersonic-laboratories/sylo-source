/**
 * Test support: Hub publications signed by a test key, made as the hub spec's rule 4 says (the tool that signs real ones is apps/hub, which an app test does not import). A test
 * that reads them stands the test key in for the build's pin by replacing the pinned-keys module, never by a parameter of the reader.
 */
import type { SyloCrypto } from "@sylo/crypto";
import { vi } from "vitest";

import type { SeedBundle } from "./catalogue";
import type { PinnedKey } from "./pinned-keys";

/** Holds the clock at `now` for a test's own calls (`beforeEach`), so a bundle made and opened inside it is read at the time its head was signed for, not at the wall clock; `releaseClock` in `afterEach`. */
export function holdClock(now: number): void {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
}

export const releaseClock = (): void => {
  vi.useRealTimers();
};

/** Runs `run` with the clock at `now` and puts the clock back: the verifier reads its own clock (`Date.now()`), so a test sets the time it is read at, never passes one. */
export async function at<T>(now: number, run: () => Promise<T> | T): Promise<T> {
  // a test that holds the clock at a time of its own (`holdClock`) gets it back when this ends
  const held = vi.isFakeTimers() ? Date.now() : undefined;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  try {
    return await run();
  } finally {
    if (held === undefined) {
      vi.useRealTimers();
    } else {
      vi.setSystemTime(held);
    }
  }
}

// the app's tests have no Node types: the one module this uses, typed here
type KeyObject = object;
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const nodeCrypto = node.getBuiltinModule("node:crypto") as {
  createHash(alg: string): { update(data: string | Uint8Array): { digest(): Uint8Array } };
  createPrivateKey(options: { key: Uint8Array; format: "der"; type: "pkcs8" }): KeyObject;
  createPublicKey(key: KeyObject): { export(options: { type: "spki"; format: "der" }): Uint8Array };
  sign(alg: null, data: Uint8Array, key: KeyObject): Uint8Array;
};

type Value = number | Uint8Array | string | readonly Value[] | { readonly [member: string]: Value };
const cat = (parts: readonly Uint8Array[]): Uint8Array => Uint8Array.from(parts.flatMap((part) => Array.from(part)));
function lead(major: number, n: number): Uint8Array {
  if (n < 24) return Uint8Array.of((major << 5) | n);
  if (n < 256) return Uint8Array.of((major << 5) | 24, n);
  if (n < 65_536) return Uint8Array.of((major << 5) | 25, n >> 8, n & 255);
  const out = new Uint8Array(9);
  out[0] = (major << 5) | 27;
  const view = new DataView(out.buffer);
  view.setUint32(1, Math.floor(n / 2 ** 32));
  view.setUint32(5, n % 2 ** 32);
  return out;
}
/** Canonical CBOR for what a head holds: integers, bytes, text, arrays and maps, members in the bytewise order of their encoded keys. */
function encode(value: Value): Uint8Array {
  if (typeof value === "number") return lead(0, value);
  if (value instanceof Uint8Array) return cat([lead(2, value.length), value]);
  if (typeof value === "string") {
    const text = new TextEncoder().encode(value);
    return cat([lead(3, text.length), text]);
  }
  if (Array.isArray(value)) return cat([lead(4, value.length), ...value.map(encode)]);
  const pairs = Object.entries(value as { readonly [member: string]: Value }).map(([key, item]) => [encode(key), encode(item)] as const);
  pairs.sort((x, y) => {
    const at = Array.from(x[0]).findIndex((byte, n) => byte !== y[0][n]);
    return at >= 0 && at < y[0].length ? (x[0][at] ?? 0) - (y[0][at] ?? 0) : x[0].length - y[0].length;
  });
  return cat([lead(5, pairs.length), ...pairs.flat()]);
}

export const hex = (bytes: Uint8Array): string => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
/** SHA-256 of a text's UTF-8, or of bytes, as hex: the name a Hub file goes by. */
export const sha256HexOf = (data: string | Uint8Array): string => hex(nodeCrypto.createHash("sha256").update(data).digest());
const base64Of = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes));
/** A text's UTF-8 in base64, as a seed holds a blob. */
export const blobOf = (text: string): string => base64Of(new TextEncoder().encode(text));

// An Ed25519 private key in PKCS #8 is this prefix and the 32-byte seed.
const PKCS8 = Uint8Array.from(Array.from({ length: 16 }, (_, i) => Number.parseInt("302e020100300506032b657004220420".slice(i * 2, i * 2 + 2), 16)));

export interface TestSigner {
  /** The test key's Ed25519 public key. */
  readonly publicKey: Uint8Array;
  /** The test key as a build would pin it, generation 1. */
  readonly pin: readonly PinnedKey[];
  /** A seed whose head this key signed, over `index` (written out as JSON), carrying `blobs`, issued at `issued` and running out at `expires`. */
  seed(index: object, blobs: Readonly<Record<string, string>>, times: { readonly issued: number; readonly expires: number }): SeedBundle;
}

/** A signer whose key is made from `phrase`, so two phrases are two keys. */
export function testSigner(crypto: SyloCrypto, phrase = "hub reader test key"): TestSigner {
  const privateKey = nodeCrypto.createPrivateKey({ key: cat([PKCS8, nodeCrypto.createHash("sha256").update(phrase).digest()]), format: "der", type: "pkcs8" });
  const publicKey = nodeCrypto.createPublicKey(privateKey).export({ type: "spki", format: "der" }).slice(-32);
  const kid = crypto.keyId("ed25519", publicKey);
  const pin = Object.freeze([Object.freeze({ generation: 1, publicKey: hex(publicKey) })]);
  return {
    publicKey,
    pin,
    seed(index, blobs, { issued, expires }) {
      const text = JSON.stringify(index);
      const hash = nodeCrypto.createHash("sha256").update(text).digest();
      const body = encode({ v: 1, type: "hub-head", env: "staging", seq: 1, issued, expires, index: hash, by: kid });
      const head = encode({ body, sig: nodeCrypto.sign(null, encode(["sylo/v1/signed", body]), privateKey) });
      return { env: "staging", keys: [{ generation: 1, publicKey: hex(publicKey) }], issued, head: base64Of(head), index: { hash: hex(hash), text }, blobs };
    },
  };
}
