// The per-call token: how a turn request proves it belongs to a call we placed, and which person's Sylo it goes to. Your Sylo mints one when
// it places a call and hands it to the line as a dynamic variable; the line sends it back in every turn's metadata. The edge checks it after
// the shared bearer secret and before routing anywhere, so a request with a forged, altered or stale token reaches no one's Sylo.
//
// The token is `v1.<call>.<slot>.<expiry>.<mac>`: the call's id, the account slot that routes to the person's object, the expiry in seconds
// since the epoch, and an HMAC-SHA-256 under `CALL_TOKEN_KEY` over those three with a fixed label. It names no person and holds no secret of
// theirs; it lives only as long as the call can (the cap and ten minutes), and is never stored or logged by us.

import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";

/** A token lives as long as the longest call (15 minutes) and ten more. */
export const CALL_TOKEN_LIFETIME_SECONDS = 25 * 60;
/** The least key length taken, in bytes. */
export const CALL_TOKEN_KEY_MIN_BYTES = 32;
/** Slack for a clock running ahead of the minting one, in seconds. */
const SKEW_SECONDS = 60;

const VERSION = "v1";
const LABEL = "sylo/call-token/v1";
/** A call id: base64url, 16 to 64 characters (ours are 22). */
const CALL_ID = /^[A-Za-z0-9_-]{16,64}$/u;
/** An account slot: what routes to the person's object; base64url-safe, 1 to 128 characters. */
const SLOT = /^[A-Za-z0-9_-]{1,128}$/u;

export interface CallTokenClaims {
  readonly call: string;
  readonly slot: string;
  /** Expiry, seconds since the epoch. */
  readonly expires: number;
}

/** The key from `CALL_TOKEN_KEY` (base64url of at least 32 random bytes), or undefined when it isn't one: calls are then off. */
export function readCallTokenKey(text: string | undefined): Uint8Array | undefined {
  const bytes = text === undefined ? undefined : decodeBase64url(text.trim());
  return bytes !== undefined && bytes.length >= CALL_TOKEN_KEY_MIN_BYTES ? bytes : undefined;
}

function input(claims: CallTokenClaims): Uint8Array {
  return new TextEncoder().encode(`${LABEL}\n${claims.call}\n${claims.slot}\n${claims.expires}`);
}

function hmacKey(key: Uint8Array, usage: "sign" | "verify"): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, [usage]);
}

/** Mints the token for a call placed at `now` (ms since the epoch). Throws on an id or slot of the wrong shape: a bug, not an input. */
export async function mintCallToken(key: Uint8Array, call: string, slot: string, now: number): Promise<string> {
  if (!CALL_ID.test(call) || !SLOT.test(slot)) {
    throw new Error("a call token needs a call id and a slot of the right shape");
  }
  const claims: CallTokenClaims = { call, slot, expires: Math.floor(now / 1000) + CALL_TOKEN_LIFETIME_SECONDS };
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey(key, "sign"), input(claims)));
  return `${VERSION}.${call}.${slot}.${claims.expires}.${encodeBase64url(mac)}`;
}

export type CallTokenResult = { readonly ok: true; readonly claims: CallTokenClaims } | { readonly ok: false; readonly error: "malformed" | "mac" | "expired" };

/**
 * Checks a token at `now`: its shape, its MAC (compared by Web Crypto, in constant time), and that it hasn't expired and doesn't claim to
 * live longer than a token can. The MAC is checked before the expiry, so an attacker learns nothing about timing from a forged token.
 */
export async function verifyCallToken(key: Uint8Array, token: string, now: number): Promise<CallTokenResult> {
  const parts = token.split(".");
  const [version, call = "", slot = "", expiresText = "", macText = ""] = parts;
  const expires = /^[1-9]\d{0,11}$/u.test(expiresText) ? Number(expiresText) : Number.NaN;
  const mac = decodeBase64url(macText);
  if (parts.length !== 5 || version !== VERSION || !CALL_ID.test(call) || !SLOT.test(slot) || Number.isNaN(expires) || mac?.length !== 32) {
    return { ok: false, error: "malformed" };
  }
  const claims: CallTokenClaims = { call, slot, expires };
  if (!(await crypto.subtle.verify("HMAC", await hmacKey(key, "verify"), mac, input(claims)))) {
    return { ok: false, error: "mac" };
  }
  const seconds = Math.floor(now / 1000);
  if (expires <= seconds || expires > seconds + CALL_TOKEN_LIFETIME_SECONDS + SKEW_SECONDS) {
    return { ok: false, error: "expired" };
  }
  return { ok: true, claims };
}
