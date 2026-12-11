// Session tokens for the edge's tests, signed as the backend signs them, with a key pair each test makes.
import { encodeSessionClaims, joinSessionToken, type SessionClaims, sessionTokenInput } from "@sylo/protocol/api/session-token";
import { encodeBase64url } from "@sylo/protocol/base64url";

export interface SessionKey {
  readonly kid: string;
  readonly privateKey: CryptoKey;
  readonly publicKey: Uint8Array;
}

export async function sessionKey(kid = "session-1"): Promise<SessionKey> {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const raw = (await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer;
  return { kid, privateKey: pair.privateKey, publicKey: new Uint8Array(raw) };
}

/** `SESSION_TOKEN_KEYS` as the backend's public keys make it. */
export function keysSecret(...keys: readonly SessionKey[]): string {
  return JSON.stringify(Object.fromEntries(keys.map((key) => [key.kid, encodeBase64url(key.publicKey)])));
}

/** An account id, base64url of 32 bytes, from a small number. */
export function accountOf(number: number): string {
  return encodeBase64url(new Uint8Array(32).fill(number));
}

/** Claims to change; one given as undefined is left out. */
export type ClaimsOverride = { readonly [Name in keyof SessionClaims]?: SessionClaims[Name] | undefined };

/**
 * An edge token from a dev sign-in with these claims, valid for local unless they say otherwise, signed with `key` and naming `kid` (the key's
 * own, unless given).
 */
export async function mintToken(key: SessionKey, claims: ClaimsOverride = {}, kid = key.kid): Promise<string> {
  const now = Date.now();
  const full = {
    sid: encodeBase64url(new Uint8Array(16).fill(5)),
    sub: "user-1",
    acct: accountOf(1),
    slot: "main" as const,
    aud: "edge" as const,
    dev: true as const,
    env: "local",
    iat: now,
    exp: now + 15 * 60_000,
    ...claims,
  };
  // A claim given as undefined is left out, as a token for a user with no account leaves out acct and slot.
  const payload = encodeSessionClaims(Object.fromEntries(Object.entries(full).filter(([, value]) => value !== undefined)) as SessionClaims);
  const signature = await crypto.subtle.sign({ name: "Ed25519" }, key.privateKey, sessionTokenInput(kid, payload));
  return joinSessionToken(kid, payload, new Uint8Array(signature));
}
