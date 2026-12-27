// Session tokens as the backend issues and checks them: Ed25519 with Node's crypto, in the format @sylo/protocol/api/session-token fixes, which
// the edge verifies with the same public keys. Session tokens aren't Sylo protocol crypto, so the backend signs them itself (AGENTS.md).
import { createPublicKey, type KeyObject, randomBytes, sign, verify } from "node:crypto";
import {
  type Audience,
  CLOSE_TOKEN_LIFETIME_MS,
  checkSessionClaims,
  encodeSessionClaims,
  joinSessionToken,
  PURGE_TOKEN_LIFETIME_MS,
  parseSessionToken,
  type SessionClaims,
  sessionTokenInput,
} from "@sylo/protocol/api/session-token";
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { SessionTokenConfig } from "../config.ts";
import type { Session } from "./sessions.ts";

/** How long a session token lasts: the edge checks it with no round trip, so a revoked session's tokens last at most this long there. */
export const SESSION_TOKEN_LIFETIME_MS = 15 * 60_000;

/** A session's tokens, one for each side and both with one end: neither side takes the other's. */
export interface IssuedTokens {
  readonly backend: string;
  readonly edge: string;
  readonly expires: number;
}

export interface TokenSubject {
  readonly session: Uint8Array;
  readonly user: string;
  readonly account: Uint8Array | null;
  /** Whether the session came from dev sign-in, which only then reaches the edge's dev routes. */
  readonly dev: boolean;
  /** When the session itself ends: no token outlives it. */
  readonly sessionExpires: number;
  /** A companion session's grant, which its tokens name (rule 134); null for any other session. */
  readonly grant?: Uint8Array | null;
  /** A web device's session (rule 148): its tokens say `vault`, which the edge takes only for a vault connection. */
  readonly vault?: boolean;
}

export class SessionTokens {
  readonly #config: SessionTokenConfig;
  readonly #env: string;
  readonly #publicKeys: ReadonlyMap<string, KeyObject>;

  constructor(config: SessionTokenConfig, env: string) {
    this.#config = config;
    this.#env = env;
    this.#publicKeys = new Map(
      [...config.keys].map(([kid, key]) => [kid, createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: encodeBase64url(key) }, format: "jwk" })]),
    );
  }

  issue(subject: TokenSubject, now: number): IssuedTokens {
    const expires = Math.min(now + SESSION_TOKEN_LIFETIME_MS, subject.sessionExpires);
    return { backend: this.#sign(subject, "backend", now, expires), edge: this.#sign(subject, "edge", now, expires), expires };
  }

  /**
   * A purge token for the edge's `edge_purge` (rule 122): the purged user and account, for a minute, with a session id of its own, as no
   * session of the user's is left. Only the edge takes it, and only there.
   */
  purgeToken(purged: { readonly user: string; readonly account: Uint8Array }, now: number): string {
    const subject = { session: randomBytes(16), user: purged.user, account: purged.account, dev: false, sessionExpires: now + PURGE_TOKEN_LIFETIME_MS };
    return this.#sign(subject, "purge", now, now + PURGE_TOKEN_LIFETIME_MS);
  }

  /**
   * A close token for the edge's `edge_close` (rule 242): the group a reviewer closed, for a minute, with a session id of its own, naming no user and
   * no account. Only the edge takes it, and only there.
   */
  closeToken(chat: string, now: number): string {
    const claims: SessionClaims = {
      sid: encodeBase64url(randomBytes(16)),
      chat,
      aud: "close",
      env: this.#env,
      iat: now,
      exp: now + CLOSE_TOKEN_LIFETIME_MS,
    };
    return this.#signed(claims);
  }

  #sign(subject: TokenSubject, aud: Audience, now: number, expires: number): string {
    const account = subject.account === null ? {} : { acct: encodeBase64url(subject.account), slot: "main" as const };
    const grant = subject.grant === undefined || subject.grant === null ? {} : { grant: encodeBase64url(subject.grant) };
    const dev = subject.dev ? { dev: true as const } : {};
    const vault = subject.vault === true ? { vault: true as const } : {};
    const claims: SessionClaims = {
      sid: encodeBase64url(subject.session),
      sub: subject.user,
      ...account,
      ...grant,
      aud,
      ...dev,
      ...vault,
      env: this.#env,
      iat: now,
      exp: expires,
    };
    return this.#signed(claims);
  }

  #signed(claims: SessionClaims): string {
    const payload = encodeSessionClaims(claims);
    const signature = sign(null, sessionTokenInput(this.#config.kid, payload), this.#config.signingKey);
    return joinSessionToken(this.#config.kid, payload, signature);
  }

  /**
   * The claims of a backend token this environment's backend signed that is valid at `now`, or undefined: an edge token is no credential
   * here. A companion session's is taken, for its one route to refuse the rest (rule 134). Its session's state is the caller's to check.
   */
  check(token: string, now: number): (SessionClaims & { readonly sub: string }) | undefined {
    const parsed = parseSessionToken(token);
    const key = parsed.ok ? this.#publicKeys.get(parsed.kid) : undefined;
    if (!parsed.ok || key === undefined || !verify(null, parsed.input, key, parsed.signature)) {
      return undefined;
    }
    // A backend token names its user: only a close token names none, and its audience is refused here first.
    const { claims } = parsed;
    const checked = checkSessionClaims(claims, { env: this.#env, aud: "backend", companions: true, vault: true }, now);
    return checked.ok && claims.sub !== undefined ? { ...claims, sub: claims.sub } : undefined;
  }
}

/** What a session's tokens name: its session, user and account, whether dev sign-in made it, its end, a companion session's grant, and whether it is a web device's. */
export function tokenSubject(session: Session): TokenSubject {
  const { id, user, method, expires, grant, web } = session;
  return { session: id, user: user.id, account: user.account, dev: method === "dev", sessionExpires: expires, grant, vault: web };
}
