// What our OAuth clients gave this account, as the gateway holds a home's token calls to it (the home spec, rule 72): a code's exchange
// and a renewal carry our client's secret, so the gateway makes them only for a code the edge's callback brought this account's relay, and only
// for a refresh token our client issued to this account, here at the gateway or in the cloud before the account moved home. Without that, a
// code or refresh token taken from anyone (a log, another computer) would become fresh tokens through any home account, our secret no control.
//
// Nothing here is kept in the clear: each code and refresh token is kept as an HMAC under the edge's own key (the Worker secret
// `HOME_TOKEN_KEY`), so the relay's storage can't confirm a token it is shown, let alone give one back. A code's is kept ten minutes, as long as
// a provider's code lives, and is taken once; a refresh token's until a revocation, or for a day once a renewal rotated it, or until 512 newer
// push it out. The hour's count of token calls is two numbers. A deployment without the key exchanges and renews nothing for a home.
//
// The HMAC is bookkeeping of the edge's, like a call number's at the phone line: it opens nothing, so it isn't the crypto core's.
import { encodeBase64url } from "@sylo/protocol/base64url";

/** A home's token calls (`oauth_token` and `oauth_revoke`) an account may make in a UTC hour: a renewal an hour for each of a person's
 * connections, with room to spare, and it stops a runtime someone changed from trying tokens without end. */
export const OAUTH_HOURLY_CAP = 60;
/** How long a code the callback brought stays good for its exchange: a provider's code lives about as long (RFC 6749, section 4.1.2). */
export const CODE_KEPT_MS = 10 * 60_000;
/** How long a refresh token a renewal replaced stays good: a renewal whose answer was lost may send it again (connectors rule 100). */
export const SUPERSEDED_KEPT_MS = 86_400_000;
/** The most refresh tokens kept for an account: a few for each connection, the oldest used going first. */
export const MAX_ISSUED = 512;

/**
 * Where the refresh tokens' HMACs are kept: not under the relay's own prefix, as the cloud keeps them too, and they outlive both moves (the
 * wipe after a move home and the import after a move back keep the prefix), so a connection made on either side renews on the other.
 */
export const ISSUED_KEY_PREFIX = "oauth.";
const ISSUED_KEY = `${ISSUED_KEY_PREFIX}issued`;
const CODES_KEY = "relay.gateway.codes";
const HOUR_KEY = "relay.gateway.oauthHour";
const HOUR_MS = 3_600_000;
/** The key's least length: 32 characters (the secret is made as 64 hex characters, 32 random bytes). */
const KEY_CHARACTERS = 32;

/** The binding the key comes from. */
export interface TokenKeyEnv {
  readonly HOME_TOKEN_KEY?: string;
}

/** The part of a Durable Object's synchronous storage this keeps its three keys in. */
export interface IssuedStore {
  get<T>(key: string): T | undefined;
  put(key: string, value: unknown): void;
}

/** A refresh token kept: when it was last issued or used, and, once a renewal rotated it, until when it is still good. */
interface Kept {
  readonly at: number;
  readonly until?: number;
}

/** The key's bytes from the Worker secret (its text, at least 32 characters), or undefined when it isn't set or is too short to be one. */
export function tokenKeyBytes(env: TokenKeyEnv): Uint8Array | undefined {
  const text = env.HOME_TOKEN_KEY?.trim();
  return text !== undefined && text.length >= KEY_CHARACTERS ? new TextEncoder().encode(text) : undefined;
}

export class IssuedTokens {
  readonly #kv: IssuedStore;
  readonly #now: () => number;
  readonly #key: Promise<CryptoKey> | undefined;

  constructor(kv: IssuedStore, env: TokenKeyEnv, now: () => number) {
    this.#kv = kv;
    this.#now = now;
    const bytes = tokenKeyBytes(env);
    this.#key = bytes === undefined ? undefined : crypto.subtle.importKey("raw", bytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  }

  /** Whether the edge holds its key: without it nothing is kept, and the gateway makes no token call. */
  get keyed(): boolean {
    return this.#key !== undefined;
  }

  /** Takes one token call of this UTC hour's, or answers false once the hour holds `cap` of them (the gateway's `OAUTH_HOURLY_CAP`). */
  takeCall(cap: number): boolean {
    const hour = Math.floor(this.#now() / HOUR_MS);
    const held = this.#kv.get<{ readonly hour: number; readonly calls: number }>(HOUR_KEY);
    const calls = held?.hour === hour ? held.calls : 0;
    if (calls >= cap) {
      return false;
    }
    this.#kv.put(HOUR_KEY, { hour, calls: calls + 1 });
    return true;
  }

  // Codes.

  /**
   * A code the callback brought, which the runtime took: good for one exchange in the next ten minutes. `release` runs once its HMAC is made,
   * with nothing awaited before it is kept, and keeps it only when it answers true (the code is still the relay's to hand on, unexchanged).
   */
  async holdCode(code: string, release: () => boolean): Promise<void> {
    const mac = await this.#mac("code", "", code);
    if (!release() || mac === undefined) {
      return;
    }
    const now = this.#now();
    this.#kv.put(CODES_KEY, { ...this.#codes(now), [mac]: now + CODE_KEPT_MS });
  }

  /** Whether `code` is one held and not lapsed: taken once, so a second exchange of it is refused. */
  async takeCode(code: string): Promise<boolean> {
    const mac = await this.#mac("code", "", code);
    if (mac === undefined) {
      return false;
    }
    // Read and written with nothing awaited between, so two exchanges of one code can't both take it.
    const { [mac]: held, ...rest } = this.#codes(this.#now());
    if (held === undefined) {
      return false;
    }
    this.#kv.put(CODES_KEY, rest);
    return true;
  }

  // Refresh tokens.

  /** Whether `token` is a refresh token our client issued to this account for `provider` and that still holds; a use keeps it among the newest. */
  async refreshIssued(provider: string, token: string): Promise<boolean> {
    const mac = await this.#mac("refresh", provider, token);
    if (mac === undefined) {
      return false;
    }
    const now = this.#now();
    const issued = this.#issued(now);
    const held = issued[mac];
    if (held === undefined) {
      return false;
    }
    this.#putIssued({ ...issued, [mac]: { ...held, at: now } });
    return true;
  }

  /**
   * A token endpoint's answer for `provider` (`text`, its body as it came): the refresh token it issued is kept; when it renewed `sent` with
   * another, `sent` stays good for a day only. An answer that isn't JSON or holds no refresh token changes nothing but `sent`'s use.
   */
  async took(provider: string, sent: string | undefined, text: string): Promise<void> {
    const issued = refreshTokenOf(text);
    const [issuedMac, sentMac] = await Promise.all([
      issued === undefined ? undefined : this.#mac("refresh", provider, issued),
      sent === undefined ? undefined : this.#mac("refresh", provider, sent),
    ]);
    if (issuedMac === undefined && sentMac === undefined) {
      return;
    }
    const now = this.#now();
    const kept: Record<string, Kept> = { ...this.#issued(now) };
    if (sentMac !== undefined) {
      kept[sentMac] = issuedMac === undefined || issuedMac === sentMac ? { at: now } : { at: now, until: now + SUPERSEDED_KEPT_MS };
    }
    if (issuedMac !== undefined) {
      kept[issuedMac] = { at: now };
    }
    this.#putIssued(kept);
  }

  /** A token the provider revoked for `provider`: no longer renewed. */
  async revoked(provider: string, token: string): Promise<void> {
    const mac = await this.#mac("refresh", provider, token);
    if (mac === undefined) {
      return;
    }
    const { [mac]: _, ...rest } = this.#issued(this.#now());
    this.#putIssued(rest);
  }

  async #mac(purpose: "code" | "refresh", provider: string, token: string): Promise<string | undefined> {
    if (this.#key === undefined) {
      return undefined;
    }
    const signed = await crypto.subtle.sign("HMAC", await this.#key, new TextEncoder().encode(`sylo/home-${purpose}/v1\n${provider}\n${token}`));
    return encodeBase64url(new Uint8Array(signed));
  }

  #codes(now: number): Record<string, number> {
    const held = this.#kv.get<Record<string, number>>(CODES_KEY) ?? {};
    return Object.fromEntries(Object.entries(held).filter(([, until]) => until > now));
  }

  #issued(now: number): Record<string, Kept> {
    const held = this.#kv.get<Record<string, Kept>>(ISSUED_KEY) ?? {};
    return Object.fromEntries(Object.entries(held).filter(([, kept]) => kept.until === undefined || kept.until > now));
  }

  #putIssued(entries: Record<string, Kept>): void {
    const kept = Object.entries(entries)
      .sort(([, a], [, b]) => b.at - a.at)
      .slice(0, MAX_ISSUED);
    this.#kv.put(ISSUED_KEY, Object.fromEntries(kept));
  }
}

/** The refresh token a token endpoint's JSON answer names, or undefined. */
function refreshTokenOf(text: string): string | undefined {
  try {
    const json = JSON.parse(text) as unknown;
    const token = typeof json === "object" && json !== null ? (json as { refresh_token?: unknown }).refresh_token : undefined;
    return typeof token === "string" && token.length > 0 ? token : undefined;
  } catch {
    return undefined;
  }
}
