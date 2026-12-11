// A fake of Google's key set for Firebase ID tokens, and tokens signed as Firebase signs them (RS256 over base64url header and claims), so
// tests can make good ones and every kind of bad one.
import { generateKeyPairSync, type KeyObject, sign } from "node:crypto";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { FIREBASE_KEYS_URL } from "../auth/firebase.ts";

export const FIREBASE_PROJECT = "sylo-test-1a2b";
export const PHONE_NUMBER = "+15555550123";

export interface SigningKey {
  readonly kid: string;
  readonly privateKey: KeyObject;
  readonly jwk: Record<string, unknown>;
}

export function signingKey(kid: string, modulusLength = 2048): SigningKey {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength });
  return { kid, privateKey, jwk: { ...publicKey.export({ format: "jwk" }), kid, alg: "RS256", use: "sig" } };
}

/** Google's endpoint as a fetch: the key set it holds now, with that Cache-Control, counting each fetch; `down` makes it fail. */
export function googleKeys(keys: readonly SigningKey[], cacheControl = "public, max-age=21600, must-revalidate, no-transform") {
  const state: { keys: SigningKey[]; cacheControl: string; fetches: number; down: boolean } = { keys: [...keys], cacheControl, fetches: 0, down: false };
  const send: typeof fetch = async (url) => {
    state.fetches += 1;
    if (String(url) !== FIREBASE_KEYS_URL) {
      throw new Error("not Google's key set");
    }
    if (state.down) {
      throw new TypeError("fetch failed");
    }
    return new Response(JSON.stringify({ keys: state.keys.map((key) => key.jwk) }), {
      status: 200,
      headers: { "content-type": "application/json", "cache-control": state.cacheControl },
    });
  };
  return { send, state };
}

export interface TokenOptions {
  /** Seconds since 1970 the token is issued at; the phone step happened then too, unless `authTime` says otherwise. */
  readonly at: number;
  readonly key: SigningKey;
  readonly kid?: string;
  readonly alg?: string;
  readonly claims?: Record<string, unknown>;
}

/** A Firebase ID token from a phone sign-in, for FIREBASE_PROJECT, lasting an hour; `claims` replaces or adds claims (undefined drops one). */
export function firebaseToken(options: TokenOptions): string {
  const header = { alg: options.alg ?? "RS256", kid: options.kid ?? options.key.kid, typ: "JWT" };
  const claims = {
    iss: `https://securetoken.google.com/${FIREBASE_PROJECT}`,
    aud: FIREBASE_PROJECT,
    auth_time: options.at,
    user_id: "firebase-user-1",
    sub: "firebase-user-1",
    iat: options.at,
    exp: options.at + 3600,
    phone_number: PHONE_NUMBER,
    firebase: { identities: { phone: [PHONE_NUMBER] }, sign_in_provider: "phone" },
    ...options.claims,
  };
  const encode = (value: unknown) => encodeBase64url(new TextEncoder().encode(JSON.stringify(value)));
  const input = `${encode(header)}.${encode(claims)}`;
  return `${input}.${encodeBase64url(sign("sha256", Buffer.from(input, "ascii"), options.key.privateKey))}`;
}
