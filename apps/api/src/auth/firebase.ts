// Phone verification for the demo, an interim step: the app runs Firebase's phone step, and the backend checks the ID token Firebase gave it
// against Google's published keys. Sign-in and sessions stay ours, and nothing of the token is kept but that it passed, and when.
import { createPublicKey, type KeyObject, verify } from "node:crypto";
import { decodeBase64url } from "@sylo/protocol/base64url";
import { decodeUtf8, parseStrictJson } from "@sylo/protocol/json";
import * as z from "zod";
import { errFields } from "../errors.ts";
import type { Logger } from "../log.ts";

/** Google's keys for Firebase ID tokens, as a JWK set. */
export const FIREBASE_KEYS_URL = "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";
const ISSUER = "https://securetoken.google.com/";

/** How far a token's times may run ahead of the backend's clock. */
const SKEW_S = 60;
/** How long before the check the phone step may have happened: the app sends its token as soon as the person has verified. */
export const MAX_AUTH_AGE_S = 10 * 60;
/** Firebase's ID tokens last an hour; one claiming longer isn't Firebase's. */
const MAX_LIFETIME_S = 60 * 60;
/** Bounds on how long a fetched key set is kept, whatever its Cache-Control says; without a max-age, the least. */
const MIN_KEEP_MS = 60_000;
const MAX_KEEP_MS = 24 * 60 * 60_000;
/** After a fetch fails, how long requests are answered unavailable before another is tried, so an outage isn't met with a fetch per request. */
const RETRY_MS = 10_000;
const FETCH_TIMEOUT_MS = 5_000;
const MIN_RSA_BITS = 2048;
const E164 = /^\+[1-9][0-9]{6,14}$/;

/** Why a token was refused, for the log line: which check failed, never anything the token holds. */
export type PhoneRefusal = "form" | "key" | "signature" | "issuer" | "audience" | "time" | "provider" | "phone";
export type PhoneCheck = { readonly ok: true } | { readonly ok: false; readonly reason: PhoneRefusal };

export interface PhoneVerifier {
  /** Whether `idToken` is a Firebase ID token for this project, from a phone sign-in just made; "unavailable" when Google's keys can't be had. */
  check(idToken: string, now: number): Promise<PhoneCheck | "unavailable">;
}

const headerSchema = z.looseObject({ alg: z.literal("RS256"), kid: z.string().min(1).max(128) });
const seconds = z.int().min(0).max(Number.MAX_SAFE_INTEGER);
const claimsSchema = z.looseObject({
  iss: z.string(),
  aud: z.string(),
  sub: z.string().min(1).max(128),
  iat: seconds,
  exp: seconds,
  auth_time: seconds,
  phone_number: z.string().optional(),
  firebase: z.looseObject({ sign_in_provider: z.string() }).optional(),
});
const keySetSchema = z.looseObject({
  keys: z.array(z.looseObject({ kty: z.string(), kid: z.string().min(1).max(128), alg: z.string().optional(), n: z.string(), e: z.string() })).max(32),
});

function jsonPart(part: string): unknown {
  const bytes = decodeBase64url(part);
  const text = bytes === undefined ? undefined : decodeUtf8(bytes);
  const json = text === undefined ? undefined : parseStrictJson(text);
  return json?.ok === true ? json.value : undefined;
}

/** The RS256 keys of a JWK set by key id: RSA of 2048 bits or more, and none Node can't read. */
function readKeySet(value: unknown): Map<string, KeyObject> | undefined {
  const parsed = keySetSchema.safeParse(value);
  if (!parsed.success) {
    return undefined;
  }
  const keys = new Map<string, KeyObject>();
  for (const jwk of parsed.data.keys) {
    if (jwk.kty !== "RSA" || (jwk.alg !== undefined && jwk.alg !== "RS256")) {
      continue;
    }
    try {
      const key = createPublicKey({ key: { kty: "RSA", n: jwk.n, e: jwk.e }, format: "jwk" });
      if ((key.asymmetricKeyDetails?.modulusLength ?? 0) >= MIN_RSA_BITS) {
        keys.set(jwk.kid, key);
      }
    } catch {
      // A key Node can't read verifies nothing; the set's other keys still do.
    }
  }
  return keys;
}

/** How long to keep a key set, from its answer's Cache-Control max-age, within bounds. */
export function keepFor(cacheControl: string | null): number {
  const maxAge = cacheControl?.match(/(?:^|[,\s])max-age=([0-9]{1,9})(?:$|[,\s])/)?.[1];
  return maxAge === undefined ? MIN_KEEP_MS : Math.min(Math.max(Number(maxAge) * 1000, MIN_KEEP_MS), MAX_KEEP_MS);
}

/**
 * Google's keys, fetched when first needed and again once the set's Cache-Control max-age has passed; fetches running at once are one. A key id
 * the kept set lacks is refused without a fetch, so a token naming made-up ids can't make the backend fetch per request.
 */
class GoogleKeys {
  readonly #fetch: typeof fetch;
  readonly #log: Logger;
  #keys: ReadonlyMap<string, KeyObject> | undefined;
  #until = 0;
  #retryAt = 0;
  #pending: Promise<ReadonlyMap<string, KeyObject> | undefined> | undefined;

  constructor(send: typeof fetch, log: Logger) {
    this.#fetch = send;
    this.#log = log;
  }

  async keys(now: number): Promise<ReadonlyMap<string, KeyObject> | undefined> {
    if (this.#keys !== undefined && now < this.#until) {
      return this.#keys;
    }
    if (now < this.#retryAt) {
      return undefined;
    }
    this.#pending ??= this.#refresh(now).finally(() => {
      this.#pending = undefined;
    });
    return this.#pending;
  }

  async #refresh(now: number): Promise<ReadonlyMap<string, KeyObject> | undefined> {
    const started = performance.now();
    try {
      const response = await this.#fetch(FIREBASE_KEYS_URL, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
      const keys = response.ok ? readKeySet(await response.json().catch(() => undefined)) : undefined;
      this.#log.event("phone.keys", { status: response.status, keys: keys?.size, ms: Math.round(performance.now() - started) });
      if (keys === undefined || keys.size === 0) {
        this.#retryAt = now + RETRY_MS;
        return undefined;
      }
      this.#keys = keys;
      this.#until = now + keepFor(response.headers.get("cache-control"));
      return keys;
    } catch (error) {
      this.#log.event("phone.keys", { status: 0, ...errFields(error), ms: Math.round(performance.now() - started) });
      this.#retryAt = now + RETRY_MS;
      return undefined;
    }
  }
}

/** Checks Firebase ID tokens for `projectId` with Google's published keys (Firebase's "verify ID tokens using a third-party JWT library"). */
export function firebaseVerifier(projectId: string, log: Logger, send: typeof fetch = fetch): PhoneVerifier {
  const google = new GoogleKeys(send, log);
  return {
    async check(idToken, now) {
      const [headerPart = "", claimsPart = "", signaturePart = "", ...rest] = idToken.split(".");
      const header = headerSchema.safeParse(jsonPart(headerPart));
      const claims = claimsSchema.safeParse(jsonPart(claimsPart));
      const signature = decodeBase64url(signaturePart);
      if (rest.length > 0 || !header.success || !claims.success || signature === undefined || signature.length === 0) {
        return { ok: false, reason: "form" };
      }
      const keys = await google.keys(now);
      if (keys === undefined) {
        return "unavailable";
      }
      const key = keys.get(header.data.kid);
      if (key === undefined) {
        return { ok: false, reason: "key" };
      }
      if (!verify("sha256", Buffer.from(`${headerPart}.${claimsPart}`, "ascii"), key, signature)) {
        return { ok: false, reason: "signature" };
      }
      return checkClaims(claims.data, projectId, Math.floor(now / 1000));
    },
  };
}

function checkClaims(claims: z.infer<typeof claimsSchema>, projectId: string, nowS: number): PhoneCheck {
  if (claims.iss !== `${ISSUER}${projectId}`) {
    return { ok: false, reason: "issuer" };
  }
  if (claims.aud !== projectId) {
    return { ok: false, reason: "audience" };
  }
  const { iat, exp, auth_time: authTime } = claims;
  const timely = exp > nowS && iat <= nowS + SKEW_S && exp - iat <= MAX_LIFETIME_S && authTime <= iat && authTime >= nowS - MAX_AUTH_AGE_S;
  if (!timely) {
    return { ok: false, reason: "time" };
  }
  if (claims.firebase?.sign_in_provider !== "phone") {
    return { ok: false, reason: "provider" };
  }
  if (claims.phone_number === undefined || !E164.test(claims.phone_number)) {
    return { ok: false, reason: "phone" };
  }
  return { ok: true };
}
