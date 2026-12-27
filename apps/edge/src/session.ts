// Session tokens at the edge: the backend signs them at sign-in, and the edge checks them here with the backend's public keys, with no round
// trip, to pick the Durable Object a connection reaches (docs/specs/backend-api/v1.md, rule 17). A token opens nothing there by itself: a
// device still proves the connection. Verifying is WebCrypto's Ed25519; session tokens aren't Sylo protocol crypto.
import {
  type Audience,
  CLOSE_TOKEN_LIFETIME_MS,
  checkSessionClaims,
  PURGE_TOKEN_LIFETIME_MS,
  parseSessionKeys,
  parseSessionToken,
  type SessionClaims,
  type SessionClaimsRefusal,
  type Slot,
} from "@sylo/protocol/api/session-token";

/**
 * Why the edge didn't take a token: not one it can check, or one whose user has no account yet, so no Sylo to reach, or a web device's, which
 * opens only a vault connection (backend API spec, rule 148) and is checked where the caller says it takes one.
 */
export type SessionRefusal = "invalid" | "no_account" | "vault";

/**
 * A token the edge takes: the Sylo it reaches, whether its session came from dev sign-in, which alone reaches the dev routes, and for a
 * browser's companion session the id of the grant it was issued for, base64url (backend API spec, rule 134).
 */
export type SessionCheck =
  | { readonly ok: true; readonly name: string; readonly dev: boolean; readonly vault?: true; readonly grant?: string }
  | { readonly ok: false; readonly refusal: SessionRefusal };

/** The name of an account's Sylo in a slot: one to one, the account id first, as base64url of fixed length, then the slot (rule 17). */
export function syloName(account: string, slot: Slot): string {
  return `${account}.${slot}`;
}

/** Whether a token is a session token rather than a dev token: only session tokens hold a `.`. */
export function isSessionToken(token: string): boolean {
  return token.includes(".");
}

/** Whether `SESSION_TOKEN_KEYS` holds 1 or 2 named public keys and nothing else: unset, or null as workerd binds a variable given no value, holds none. */
export function sessionKeysValid(secret: string | null | undefined): boolean {
  return parseSessionKeys(secret ?? undefined) !== undefined;
}

/**
 * The Sylo a session token reaches: an edge token one of `keys` signed, for this environment, valid at `now`, naming an account. The key is
 * picked by the name the token gives, among the backend's keys only, so a name the edge doesn't hold refuses the token. A backend token,
 * which the device sends only to the backend, is refused here, and so is a companion session's unless `companions` says the caller takes one:
 * only where a connection is opened, which passes its grant on (rule 17). A web device's token, which says `vault` (rule 148), is refused
 * `vault` unless `vault` says the caller takes one: only a vault connection from the key page does, so every other use refuses it. One issued
 * before `issuedFrom` (`tokensIssuedFrom`: a standalone server's start, 0 anywhere else) is refused as an invalid one (rule 228).
 */
export async function checkSessionToken(
  token: string,
  keys: string | undefined,
  deployment: string,
  now: number,
  takes: { readonly companions: boolean; readonly vault?: boolean; readonly issuedFrom?: number } = { companions: false, vault: false },
): Promise<SessionCheck> {
  const expected = { env: deployment, aud: "edge" as const, companions: takes.companions, vault: takes.vault === true, issuedFrom: takes.issuedFrom ?? 0 };
  const verified = await verifiedClaims(token, keys, expected, now);
  if (!verified.ok) {
    return { ok: false, refusal: verified.code === "vault" ? "vault" : "invalid" };
  }
  const { acct, slot, dev, vault, grant } = verified.claims;
  if (acct === undefined || slot === undefined) {
    return { ok: false, refusal: "no_account" };
  }
  return {
    ok: true,
    name: syloName(acct, slot),
    dev: dev === true,
    ...(vault === true ? { vault: true as const } : {}),
    ...(grant === undefined ? {} : { grant }),
  };
}

/**
 * The account a purge token names (backend API spec, rule 122), base64url: a token one of `keys` signed for `edge_purge` alone, for this
 * environment, issued for at most a minute and not before `issuedFrom` (as `checkSessionToken`), valid at `now`, naming an account in the slot
 * `main`. Undefined for any other token.
 */
export async function checkPurgeToken(token: string, keys: string | undefined, deployment: string, now: number, issuedFrom = 0): Promise<string | undefined> {
  const verified = await verifiedClaims(token, keys, { env: deployment, aud: "purge", issuedFrom }, now);
  if (!verified.ok || verified.claims.exp - verified.claims.iat > PURGE_TOKEN_LIFETIME_MS || verified.claims.slot !== "main") {
    return undefined;
  }
  return verified.claims.acct;
}

/**
 * The group a close token names (backend API spec, rule 242): a token one of `keys` signed for `edge_close` alone, for this environment, issued for at most
 * `CLOSE_TOKEN_LIFETIME_MS` and not before `issuedFrom` (as `checkPurgeToken`), valid at `now`. Undefined for any other token. Its claims name a group and
 * nobody, which the token format holds to for the audience `close`.
 */
export async function checkCloseToken(token: string, keys: string | undefined, deployment: string, now: number, issuedFrom = 0): Promise<string | undefined> {
  const verified = await verifiedClaims(token, keys, { env: deployment, aud: "close", issuedFrom }, now);
  if (!verified.ok || verified.claims.exp - verified.claims.iat > CLOSE_TOKEN_LIFETIME_MS || verified.claims.sub !== undefined) {
    return undefined;
  }
  return verified.claims.chat;
}

// A token's claims once its signature verifies under the backend's key it names, and they are for `expected`, valid at `now` and issued no earlier than
// `expected.issuedFrom`; else why not (`malformed` for a token or key the edge can't check, `before_start` for one issued earlier, or the claims' own
// refusal, each told only after the signature verified).
async function verifiedClaims(
  token: string,
  keys: string | undefined,
  expected: { readonly env: string; readonly aud: Audience; readonly companions?: boolean; readonly vault?: boolean; readonly issuedFrom: number },
  now: number,
): Promise<{ readonly ok: true; readonly claims: SessionClaims } | { readonly ok: false; readonly code: SessionClaimsRefusal | "malformed" | "before_start" }> {
  const parsed = parseSessionToken(token);
  const key = parsed.ok ? parseSessionKeys(keys)?.get(parsed.kid) : undefined;
  if (!parsed.ok || key === undefined) {
    return { ok: false, code: "malformed" };
  }
  const publicKey = await crypto.subtle.importKey("raw", key, { name: "Ed25519" }, false, ["verify"]);
  if (!(await crypto.subtle.verify({ name: "Ed25519" }, publicKey, parsed.signature, parsed.input))) {
    return { ok: false, code: "malformed" };
  }
  const checked = checkSessionClaims(parsed.claims, expected, now);
  if (!checked.ok) {
    return checked;
  }
  return parsed.claims.iat < expected.issuedFrom ? { ok: false, code: "before_start" } : { ok: true, claims: parsed.claims };
}
