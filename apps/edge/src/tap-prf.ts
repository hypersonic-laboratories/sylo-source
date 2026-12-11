// The keyed function the filters of offered quick replies (`tap-offers.ts`) place a label with.
//
// The filters are consulted before a sealed Sylo holds its keys (a tap can arrive first), so they sit in the object's clear storage. What is there must therefore say
// nothing of the words it was made from to someone who can read the storage: where a label's bits fall is a keyed PRF of the label, under a key that is never stored beside
// them, so a guessed label cannot be tested for membership without the key (SipHash-2-4, a PRF made for short inputs under a 128-bit key, sync and small).
//
// The key is the Worker secret `HOME_TOKEN_KEY` that the HMACs of the OAuth codes and refresh tokens are made under (`home/issued.ts`), taken through HMAC-SHA256 with the
// object's id and this purpose, so each Sylo has a key of its own and the secret itself is never used as one. Only a local development edge and a person's own computer, whose storage is
// no one else's to read, keep a random key beside the filters when there is no secret; any other deployment without it (staging and production: `docs/ops/secrets.md`) has no key and
// reads plain-text messages as taps, which fails closed. This is a local index over words
// the object already holds, not Sylo protocol crypto (which stays in the crypto core); it signs, seals and authenticates nothing.

import { readDeployment } from "./env.ts";
import { tokenKeyBytes } from "./home/issued.ts";

const PURPOSE = "sylo.tap-filters.v1";
/** Where a local or home deployment with no secret keeps its random key. */
export const TAP_KEY_KEY = "taps.key";

/** A 64-bit number as two unsigned 32-bit halves: the repository holds no BigInt, and a SipHash needs only adds, rotations and xors. */
export interface Hash64 {
  readonly hi: number;
  readonly lo: number;
}

// The four state words, each as a high and a low half, in this order: v0, v1, v2, v3.
const V0 = 0;
const V1 = 2;
const V2 = 4;
const V3 = 6;

function word(bytes: Uint8Array, at: number, count: number): { hi: number; lo: number } {
  let lo = 0;
  let hi = 0;
  for (let i = 0; i < count; i += 1) {
    const byte = bytes[at + i] ?? 0;
    if (i < 4) {
      lo = (lo | (byte << (8 * i))) >>> 0;
    } else {
      hi = (hi | (byte << (8 * (i - 4)))) >>> 0;
    }
  }
  return { hi, lo };
}

function add(v: Uint32Array, into: number, from: number): void {
  const lo = (v[into + 1] ?? 0) + (v[from + 1] ?? 0);
  v[into + 1] = lo >>> 0;
  v[into] = ((v[into] ?? 0) + (v[from] ?? 0) + (lo > 0xffff_ffff ? 1 : 0)) >>> 0;
}

function xor(v: Uint32Array, into: number, from: number): void {
  v[into] = ((v[into] ?? 0) ^ (v[from] ?? 0)) >>> 0;
  v[into + 1] = ((v[into + 1] ?? 0) ^ (v[from + 1] ?? 0)) >>> 0;
}

/** Rotates the word left by `bits` (1 to 31), or by 32 (the halves swap). */
function rotl(v: Uint32Array, at: number, bits: number): void {
  const hi = v[at] ?? 0;
  const lo = v[at + 1] ?? 0;
  if (bits === 32) {
    v[at] = lo;
    v[at + 1] = hi;
    return;
  }
  v[at] = ((hi << bits) | (lo >>> (32 - bits))) >>> 0;
  v[at + 1] = ((lo << bits) | (hi >>> (32 - bits))) >>> 0;
}

function round(v: Uint32Array): void {
  add(v, V0, V1);
  rotl(v, V1, 13);
  xor(v, V1, V0);
  rotl(v, V0, 32);
  add(v, V2, V3);
  rotl(v, V3, 16);
  xor(v, V3, V2);
  add(v, V0, V3);
  rotl(v, V3, 21);
  xor(v, V3, V0);
  add(v, V2, V1);
  rotl(v, V1, 17);
  xor(v, V1, V2);
  rotl(v, V2, 32);
}

/** SipHash-2-4 of `data` under the 16-byte `key`. */
export function sipHash24(key: Uint8Array, data: Uint8Array): Hash64 {
  if (key.length !== 16) {
    throw new Error("a SipHash key is 16 bytes");
  }
  const k0 = word(key, 0, 8);
  const k1 = word(key, 8, 8);
  const v = Uint32Array.of(
    k0.hi ^ 0x736f6d65,
    k0.lo ^ 0x70736575,
    k1.hi ^ 0x646f7261,
    k1.lo ^ 0x6e646f6d,
    k0.hi ^ 0x6c796765,
    k0.lo ^ 0x6e657261,
    k1.hi ^ 0x74656462,
    k1.lo ^ 0x79746573,
  );
  const mix = (m: { hi: number; lo: number }): void => {
    v[V3] = ((v[V3] ?? 0) ^ m.hi) >>> 0;
    v[V3 + 1] = ((v[V3 + 1] ?? 0) ^ m.lo) >>> 0;
    round(v);
    round(v);
    v[V0] = ((v[V0] ?? 0) ^ m.hi) >>> 0;
    v[V0 + 1] = ((v[V0 + 1] ?? 0) ^ m.lo) >>> 0;
  };
  const whole = data.length - (data.length % 8);
  for (let at = 0; at < whole; at += 8) {
    mix(word(data, at, 8));
  }
  const rest = word(data, whole, data.length - whole);
  mix({ hi: (rest.hi | ((data.length & 0xff) << 24)) >>> 0, lo: rest.lo });
  v[V2 + 1] = ((v[V2 + 1] ?? 0) ^ 0xff) >>> 0;
  round(v);
  round(v);
  round(v);
  round(v);
  const at = (i: number): number => v[i] ?? 0;
  return { hi: (at(V0) ^ at(V1) ^ at(V2) ^ at(V3)) >>> 0, lo: (at(V0 + 1) ^ at(V1 + 1) ^ at(V2 + 1) ^ at(V3 + 1)) >>> 0 };
}

/** A hash as 16 hex digits. */
export function hex64(hash: Hash64): string {
  return hash.hi.toString(16).padStart(8, "0") + hash.lo.toString(16).padStart(8, "0");
}

/** The key a Sylo's filters are placed under: HMAC-SHA256 of this purpose and the object's id under the deployment's secret, cut to 16 bytes. */
export async function deriveTapKey(secret: Uint8Array, syloId: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", secret, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${PURPOSE}\n${syloId}`));
  return new Uint8Array(mac).slice(0, 16);
}

/** The storage a local or home deployment keeps its random key in. */
export interface TapKeyStorage {
  get(key: string): unknown;
  put(key: string, value: unknown): void;
  delete(key: string): void;
}

/**
 * The key this Sylo's filters are placed under: derived from the deployment's secret (`HOME_TOKEN_KEY`) wherever it has one, and a random key kept in `kv` (made once) only where the
 * storage is no one else's to read, a local development edge and a person's own computer (`home`). Any other deployment with no usable secret, staging and production and one that
 * is not named, has no key: it never keeps one beside the filters, because the storage and a guessed label would then be all it took to test the label, so it returns nothing and the
 * filters read every plain-text message from a device below `TAPPED_MINOR` as a tap on an outside offer (`Placing`), never as typed. A random key that an earlier start made is
 * deleted as soon as the secret is there. Called once as the object starts, before any message is judged.
 */
export async function tapKey(
  env: { readonly HOME_TOKEN_KEY?: string; readonly SYLO_ENV?: string },
  syloId: string,
  kv: TapKeyStorage,
): Promise<Uint8Array | undefined> {
  const secret = tokenKeyBytes(env);
  if (secret !== undefined) {
    kv.delete(TAP_KEY_KEY);
    return await deriveTapKey(secret, syloId);
  }
  const deployment = readDeployment(env.SYLO_ENV);
  if (deployment !== "local" && deployment !== "home") {
    kv.delete(TAP_KEY_KEY);
    return undefined;
  }
  const held = kv.get(TAP_KEY_KEY);
  if (held instanceof Uint8Array && held.length === 16) {
    return held;
  }
  const made = crypto.getRandomValues(new Uint8Array(16));
  kv.put(TAP_KEY_KEY, made);
  return made;
}
