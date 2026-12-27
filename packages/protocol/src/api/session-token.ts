// Session tokens: what the backend signs at sign-in, so the edge can route a connection with no round trip to the backend (rule 17), and what an
// app sends the backend on every request (rule 18), of docs/specs/backend-api/v1.md; and the purge token the backend sends the edge's
// `edge_purge` (rule 122), and from change `groups` the close token it sends the edge's `edge_close` (rule 242). Each token is for one of them, its
// `aud`, and each refuses the others', so a token the edge reads off a connection is no credential at the backend, and neither wipes or closes anything. They aren't Sylo protocol crypto: each side signs or verifies Ed25519 with its platform's own crypto, and this module holds only the format.
//
// A token is `<kid>.<payload>.<signature>`: the name of the backend key that signed it (id text), the claims as base64url of a JSON object,
// and base64url of the 64-byte Ed25519 signature over the ASCII of `sylo-session-token/1.<kid>.<payload>`. Neither id text nor base64url holds
// a `.`, so a token splits one way only, and the signature covers the key's name: a verifier picks the key by name among its own, and a name it
// doesn't hold refuses the token.
import * as z from "zod";
import { decodeBase64url, encodeBase64url } from "../base64url.ts";
import { parseStrictJson } from "../json.ts";

export const SESSION_TOKEN_TAG = "sylo-session-token/1";
/** The Sylo slots a token may name: `main`, the only one in this version (rule 17). */
export const SLOTS = ["main"] as const;
export type Slot = (typeof SLOTS)[number];
/**
 * Who a token is for: the edge, which routes a connection with it; the backend, which takes it on an app request; the edge's `edge_purge`,
 * which the backend alone calls once it purged an account (rule 122); or, from change `groups`, the edge's `edge_close`, which the backend alone
 * calls once a reviewer closed a group (rule 242). Each takes only its own.
 */
export const AUDIENCES = ["edge", "backend", "purge", "close"] as const;
export type Audience = (typeof AUDIENCES)[number];
/** The longest a purge token is issued for: the backend makes one for each call. */
export const PURGE_TOKEN_LIFETIME_MS = 60_000;
/** The longest a close token is issued for (rule 242): the backend makes one for each call, as for a purge. */
export const CLOSE_TOKEN_LIFETIME_MS = 60_000;
/** A group's name (crypto objects rule 377): `g.` and base64url of its 16 random bytes, 22 characters. A close token names one. */
export const GROUP_NAME = /^g\.[A-Za-z0-9_-]{22}$/;
/** The longest lifetime a verifier accepts, whatever the backend issues: one hour. */
export const MAX_SESSION_TOKEN_LIFETIME_MS = 3_600_000;
/** How far ahead of a verifier's clock a token may say it was issued. */
export const SESSION_TOKEN_SKEW_MS = 60_000;
/** The longest token a verifier reads: the claims fit in well under half of it. */
export const MAX_SESSION_TOKEN_LENGTH = 1024;
/** A backend keeps 1 or 2 public keys named for its session tokens: two while one replaces the other. */
export const MAX_SESSION_KEYS = 2;

const ID_TEXT = /^[A-Za-z0-9_-]{1,64}$/;
const BASE64URL = /^[A-Za-z0-9_-]+$/;
const TOKEN = /^([A-Za-z0-9_-]{1,64})\.([A-Za-z0-9_-]{1,800})\.([A-Za-z0-9_-]{86})$/;
const ASCII_ENCODER = (text: string): Uint8Array => Uint8Array.from(text, (char) => char.charCodeAt(0));

const bytesText = (length: number) =>
  z
    .string()
    .regex(BASE64URL)
    .refine((text) => decodeBase64url(text)?.length === length, `not base64url of ${length} bytes`);
const time = z.int().min(0).max(Number.MAX_SAFE_INTEGER);

/**
 * What a session token says. `acct` and `slot` come together, once the user's account exists (rule 20). A close token (rule 242) names a group,
 * `chat`, and no user, account, grant or mark; every other token names a user and no group.
 */
export const sessionClaimsSchema = z
  .strictObject({
    /** The session it was issued for: base64url of 16 bytes. A close token's is its own, as a purge token's is. */
    sid: bytesText(16),
    /** The user it acts for: absent from a close token alone. */
    sub: z.string().regex(ID_TEXT).exactOptional(),
    /** The user's account id, base64url of 32 bytes. */
    acct: bytesText(32).exactOptional(),
    slot: z.enum(SLOTS).exactOptional(),
    /** A companion session's grant (rule 134): base64url of the web intent's 32-byte id. Only a verifier that takes companions takes it. */
    grant: bytesText(32).exactOptional(),
    /** The group a close token closes (rule 242), written one way: only a close token names one. */
    chat: z
      .string()
      .regex(GROUP_NAME)
      .refine((text) => encodeBase64url(decodeBase64url(text.slice(2)) ?? new Uint8Array()) === text.slice(2), "a group's name written one way")
      .exactOptional(),
    /** Who it's for: a verifier takes only its own. */
    aud: z.enum(AUDIENCES),
    /** Present, and true, when the session came from dev sign-in: only such a session reaches the edge's dev routes. */
    dev: z.literal(true).exactOptional(),
    /** Present, and true, for a web device's session (rule 148): a verifier takes it only where it says it takes such a token (the key page's vault connection). */
    vault: z.literal(true).exactOptional(),
    /** The environment whose backend issued it: a token is taken only there. */
    env: z.string().regex(/^[a-z]{1,16}$/),
    iat: time,
    exp: time,
  })
  .refine((claims) => (claims.acct === undefined) === (claims.slot === undefined), "acct and slot come together")
  .refine(
    (claims) =>
      claims.aud === "close"
        ? claims.chat !== undefined &&
          claims.sub === undefined &&
          claims.acct === undefined &&
          claims.grant === undefined &&
          claims.dev === undefined &&
          claims.vault === undefined
        : claims.chat === undefined && claims.sub !== undefined,
    "a close token names a group and nobody; any other names a user and no group",
  )
  .refine((claims) => claims.exp > claims.iat && claims.exp - claims.iat <= MAX_SESSION_TOKEN_LIFETIME_MS, "a lifetime of up to an hour");

export type SessionClaims = z.infer<typeof sessionClaimsSchema>;

/** The bytes a token's signature covers. */
export function sessionTokenInput(kid: string, payload: string): Uint8Array {
  return ASCII_ENCODER(`${SESSION_TOKEN_TAG}.${kid}.${payload}`);
}

/** The claims as a token carries them, members in a fixed order. */
export function encodeSessionClaims(claims: SessionClaims): string {
  const { sid, sub, acct, slot, grant, chat, aud, dev, vault, env, iat, exp } = sessionClaimsSchema.parse(claims);
  const ordered = {
    sid,
    ...(sub === undefined ? {} : { sub }),
    ...(acct === undefined ? {} : { acct, slot }),
    ...(grant === undefined ? {} : { grant }),
    ...(chat === undefined ? {} : { chat }),
    aud,
    ...(dev === undefined ? {} : { dev }),
    ...(vault === undefined ? {} : { vault }),
    env,
    iat,
    exp,
  };
  return encodeBase64url(ASCII_ENCODER(JSON.stringify(ordered)));
}

export function joinSessionToken(kid: string, payload: string, signature: Uint8Array): string {
  if (!ID_TEXT.test(kid) || signature.length !== 64) {
    throw new RangeError("a session token's key name is id text and its signature 64 bytes");
  }
  return `${kid}.${payload}.${encodeBase64url(signature)}`;
}

export type ParsedSessionToken =
  | { readonly ok: true; readonly kid: string; readonly input: Uint8Array; readonly signature: Uint8Array; readonly claims: SessionClaims }
  | { readonly ok: false; readonly code: "malformed" };

/**
 * Splits a token and reads its claims, checking nothing that needs a key or a clock. The claims are untrusted until the signature over `input`
 * verifies under the key named `kid`, and `checkSessionClaims` passes.
 */
export function parseSessionToken(token: string): ParsedSessionToken {
  const parts = token.length <= MAX_SESSION_TOKEN_LENGTH ? TOKEN.exec(token) : null;
  const [, kid = "", payload = "", signatureText = ""] = parts ?? [];
  const signature = decodeBase64url(signatureText);
  const payloadBytes = decodeBase64url(payload);
  if (parts === null || signature === undefined || payloadBytes === undefined || payloadBytes.some((byte) => byte > 0x7e || byte < 0x20)) {
    return { ok: false, code: "malformed" };
  }
  const json = parseStrictJson(String.fromCharCode(...payloadBytes));
  const claims = json.ok ? sessionClaimsSchema.safeParse(json.value) : undefined;
  if (claims?.success !== true) {
    return { ok: false, code: "malformed" };
  }
  return { ok: true, kid, input: sessionTokenInput(kid, payload), signature, claims: claims.data };
}

export type SessionClaimsRefusal = "wrong_env" | "wrong_audience" | "companion" | "vault" | "expired" | "not_yet_valid";

/**
 * Whether verified claims are for this environment and this verifier, and valid at `now`, in that order. A companion session's token, which
 * names a grant, passes only a verifier that says it takes companions: one that doesn't know them would take a browser for a device. A web
 * device's token, which says `vault`, passes only a verifier that says it takes one: a vault connection's, or the backend's, which judges the session by its row.
 */
export function checkSessionClaims(
  claims: SessionClaims,
  expected: { readonly env: string; readonly aud: Audience; readonly companions?: boolean; readonly vault?: boolean },
  now: number,
): { readonly ok: true } | { readonly ok: false; readonly code: SessionClaimsRefusal } {
  if (claims.env !== expected.env) {
    return { ok: false, code: "wrong_env" };
  }
  if (claims.aud !== expected.aud) {
    return { ok: false, code: "wrong_audience" };
  }
  if (claims.grant !== undefined && expected.companions !== true) {
    return { ok: false, code: "companion" };
  }
  if (claims.vault === true && expected.vault !== true) {
    return { ok: false, code: "vault" };
  }
  if (now >= claims.exp) {
    return { ok: false, code: "expired" };
  }
  return claims.iat > now + SESSION_TOKEN_SKEW_MS ? { ok: false, code: "not_yet_valid" } : { ok: true };
}

// The encodings of the eight points of small order (orders 1, 2, 4 and 8), with the sign bit cleared: a key among them lets some
// verifiers take one signature for every message (workerd's WebCrypto takes R = identity, S = 0 under the identity key).
const SMALL_ORDER = [
  "0000000000000000000000000000000000000000000000000000000000000000",
  "0100000000000000000000000000000000000000000000000000000000000000",
  "ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
  // biome-ignore lint/security/noSecrets: a public point of order 8 on the curve, not a secret.
  "26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05",
  // biome-ignore lint/security/noSecrets: a public point of order 8 on the curve, not a secret.
  "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a",
];

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Whether 32 bytes may be an Ed25519 public key a verifier takes: y, the low 255 bits read little-endian, below p = 2^255 - 19 (one
 * encoding per point), and not a point of small order whichever its sign bit. Session tokens aren't Sylo protocol crypto, but their keys
 * still get RFC 8032's and rule 14's checks at load, so a key set by mistake fails the health check rather than taking forgeries.
 */
export function isAcceptableEd25519Key(key: Uint8Array): boolean {
  if (key.length !== 32) {
    return false;
  }
  const y = Uint8Array.from(key);
  y[31] = (y[31] ?? 0) & 0x7f;
  // y >= p only as ed..ff..7f and above: the top byte 0x7f, the middle all 0xff, the lowest at least 0xed.
  const atLeastP = y[31] === 0x7f && y.subarray(1, 31).every((byte) => byte === 0xff) && (y[0] ?? 0) >= 0xed;
  return !atLeastP && !SMALL_ORDER.includes(hex(y));
}

/**
 * Reads the public keys a verifier takes, by name: a JSON object from each key's name to base64url of its 32-byte Ed25519 public key, 1 or 2
 * of them, each one `isAcceptableEd25519Key` takes. Anything else is no keys, so a typo refuses every token rather than half-working.
 */
export function parseSessionKeys(text: string | undefined): ReadonlyMap<string, Uint8Array> | undefined {
  const json = text === undefined || text.length > 4096 ? undefined : parseStrictJson(text);
  if (json?.ok !== true || typeof json.value !== "object" || json.value === null || Array.isArray(json.value)) {
    return undefined;
  }
  const entries = Object.entries(json.value);
  const keys = new Map<string, Uint8Array>();
  for (const [kid, value] of entries) {
    const key = typeof value === "string" && BASE64URL.test(value) ? decodeBase64url(value) : undefined;
    if (!ID_TEXT.test(kid) || key === undefined || !isAcceptableEd25519Key(key)) {
      return undefined;
    }
    keys.set(kid, key);
  }
  return keys.size >= 1 && keys.size <= MAX_SESSION_KEYS ? keys : undefined;
}
