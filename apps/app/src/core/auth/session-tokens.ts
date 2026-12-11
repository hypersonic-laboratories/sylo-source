// Edge tokens from a signed-in session. They last minutes, so they're kept in memory only and renewed from the session as they near their end;
// the session's secret is what the device keeps. A token whose user has no account yet reaches no Sylo: the edge refuses it until a device
// enrolls, which comes with the device keys.
import { parseSessionToken } from "@sylo/protocol/api/session-token";
import { NoCredentials } from "../chat/connection.ts";
import { deviceProblemOf, type EnrollResult } from "../device/enroll.ts";
import type { SessionTokens, SignInClient } from "./sign-in-client.ts";

/** Enrolls this device as the account's first, with the session's backend token: undefined where this device can't enroll. */
export type Enroll = (backendToken: string) => Promise<EnrollResult | undefined>;

/** Renew a token this long before it expires, so one never runs out mid-handshake. */
const RENEW_BEFORE_MS = 60_000;

/** The app asks for a renewal as it goes to the background when the token held has less than this left, so the return finds one held. */
const RENEW_AHEAD_MS = 10 * 60_000;

/** Couldn't get a token this time; asking again later may work. */
export class TokensUnavailable extends Error {
  override readonly name = "TokensUnavailable";
}

export class SessionTokenSource {
  readonly #client: SignInClient;
  readonly #session: string;
  readonly #now: () => number;
  readonly #enroll: Enroll | undefined;
  #current: SessionTokens | undefined;
  #ahead: Promise<void> | undefined;

  constructor(client: SignInClient, session: string, options: { readonly now?: () => number; readonly enroll?: Enroll } = {}) {
    this.#client = client;
    this.#session = session;
    this.#now = options.now ?? Date.now;
    this.#enroll = options.enroll;
  }

  /**
   * An edge token valid for at least another minute, naming the user's account. A user with no account yet gets one from this device's
   * enrollment, where it can enroll; the token renewed after it names the account.
   */
  async edgeToken(): Promise<string> {
    let tokens = await this.#fresh();
    if (accountOf(tokens.edgeToken) === undefined && this.#enroll !== undefined) {
      await enrolled(this.#enroll, tokens.backendToken);
      tokens = await this.#renew();
    }
    if (accountOf(tokens.edgeToken) === undefined) {
      throw new NoCredentials("no_account");
    }
    return tokens.edgeToken;
  }

  /**
   * The edge token this source already holds, when it names an account and is valid for more than another minute (what `edgeToken` would hand
   * back with no network): undefined otherwise. It never waits, renews or enrolls, so a connection can open its socket in the same turn.
   */
  held(): string | undefined {
    const current = this.#current;
    if (current === undefined || current.expires - RENEW_BEFORE_MS <= this.#now()) {
      return undefined;
    }
    return accountOf(current.edgeToken) === undefined ? undefined : current.edgeToken;
  }

  /**
   * As the app goes to the background, with the network still up: renews the held token if it has under ten minutes left, so the return finds a
   * fresh one in hand. At most one renewal at a time; a failure is ignored (the return renews as it does today), and the token held stays
   * until the renewal replaces it. Holds nothing it did not hold, and enrolls nothing.
   */
  renewAhead(): void {
    const current = this.#current;
    if (this.#ahead !== undefined || current === undefined || accountOf(current.edgeToken) === undefined) {
      return;
    }
    if (current.expires - this.#now() >= RENEW_AHEAD_MS) {
      return;
    }
    const askedAt = this.#now();
    const ahead: Promise<void> = this.#client.renew(this.#session).then(
      (renewed) => {
        if (renewed.ok && this.#current === current) {
          this.#current = onOwnClock(renewed.value, askedAt);
        }
      },
      () => undefined,
    );
    this.#ahead = ahead;
    void ahead.finally(() => {
      if (this.#ahead === ahead) {
        this.#ahead = undefined;
      }
    });
  }

  /**
   * The edge may have refused `token`: its socket closed before it opened, and a WebSocket can't say why. The token held is let go of if it is that
   * one, so the next connection asks for a new one rather than offering it again until it ends.
   */
  letGo(token: string): void {
    if (this.#current?.edgeToken === token) {
      this.#current = undefined;
    }
  }

  /**
   * Whether the session's user already has an account: one this device signed in to, or joined by pairing, or started on another device. A
   * user with none is signing up, which is all the phone check is for.
   */
  async hasAccount(): Promise<boolean> {
    return accountOf((await this.#fresh()).edgeToken) !== undefined;
  }

  /** A backend token valid for at least another minute, for the backend's routes that take the person's session. */
  async backendToken(): Promise<string> {
    return (await this.#fresh()).backendToken;
  }

  async #fresh(): Promise<SessionTokens> {
    const current = this.#current;
    return current !== undefined && current.expires - RENEW_BEFORE_MS > this.#now() ? current : await this.#renew();
  }

  async #renew(): Promise<SessionTokens> {
    this.#current = undefined;
    const askedAt = this.#now();
    const renewed = await this.#client.renew(this.#session);
    if (!renewed.ok) {
      // A session the backend no longer takes (signed out elsewhere, expired) won't come back by asking again.
      if (renewed.problem === "unauthenticated") {
        throw new NoCredentials("signed_out");
      }
      throw new TokensUnavailable(renewed.problem);
    }
    const current = onOwnClock(renewed.value, askedAt);
    this.#current = current;
    return current;
  }
}

/**
 * The tokens with their end on this device's own clock: when they were asked for, plus the lifetime the backend gave them (`exp` less `iat`). The
 * backend's `expires` is on its clock, and a device clock a minute slow would hold a token the edge already refuses. Asked, not received: the
 * token was issued in between, so this end never comes after the edge's. Tokens whose claims don't read keep the backend's word.
 */
function onOwnClock(tokens: SessionTokens, askedAt: number): SessionTokens {
  const parsed = parseSessionToken(tokens.edgeToken);
  return parsed.ok ? { ...tokens, expires: askedAt + parsed.claims.exp - parsed.claims.iat } : tokens;
}

/** Enrolls this device, or throws what the connection should do instead. */
async function enrolled(enroll: Enroll, backendToken: string): Promise<void> {
  const result = await enroll(backendToken);
  if (result === undefined) {
    throw new NoCredentials("no_account");
  }
  if (!result.ok) {
    throw enrollFailure(result);
  }
}

function enrollFailure(failed: Exclude<EnrollResult, { readonly ok: true }>): Error {
  switch (failed.problem) {
    // The sign-in named no identity, or another device's: only signing in again from this device can start the account here (rule 22).
    case "identity_mismatch":
      return new NoCredentials("sign_in_again");
    // This phone couldn't make its device: nothing to enroll until it can, whatever the sign-in.
    case "no_device":
      return new NoCredentials(deviceProblemOf(failed.code));
    // The account began on another device; adding this one needs that device, which comes later.
    case "account_exists":
      return new NoCredentials("no_account");
    // This phone's device is another person's and no other could take its place yet (this device's enroll sets it aside): a later try may.
    case "account_taken":
    case "network":
    case "refused":
      return new TokensUnavailable(failed.problem);
  }
}

/** The account a session token names, read without checking its signature: only the edge's check counts, and this decides nothing it trusts. */
export function accountOf(token: string): string | undefined {
  const parsed = parseSessionToken(token);
  return parsed.ok ? parsed.claims.acct : undefined;
}

/** The backend session a token was issued for (its `sid`, base64url), the same across renewals and relaunches of one sign-in; undefined when it doesn't read. */
export function sessionOf(token: string): string | undefined {
  const parsed = parseSessionToken(token);
  return parsed.ok ? parsed.claims.sid : undefined;
}
