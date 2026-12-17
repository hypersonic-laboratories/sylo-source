// The backend's sign-in routes, as the app calls them: email codes, session tokens from a session, and signing out. A session's secret and its
// tokens never appear in an error, a log or a message the person reads.
import { i18n } from "@lingui/core";
import {
  type AuthErrorCode,
  accountSchema,
  authErrorStatuses,
  authPaths,
  CODE_DIGITS,
  EMAIL,
  emailStartedSchema,
  holdsDigit,
  phoneSchema,
  readLetterCode,
  type SignInCodeKind,
  signedInSchema,
  tokenSchema,
} from "@sylo/protocol/api/auth";

const REQUEST_TIMEOUT_MS = 15_000;

/**
 * Why a call didn't give what it asked for: the backend's own code, that it couldn't be reached or answered something else, or a code holding a
 * digit, which a server of the person's own is never sent (`digit_code`).
 */
export type SignInProblem = AuthErrorCode | "network" | "unexpected" | "digit_code";

export type SignInResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly problem: SignInProblem };

export interface SessionTokens {
  readonly backendToken: string;
  readonly edgeToken: string;
  readonly expires: number;
}

/** What the backend knows the signed-in user by: the address they sign in with (null for a dev sign-in) and when they last verified a phone number. */
export interface AccountFacts {
  readonly email: string | null;
  readonly phoneVerified: number | null;
}

export interface SignedIn extends SessionTokens {
  /** The session's secret: base64url of 32 bytes, kept on this device and sent only to its backend, to renew and to sign out. */
  readonly session: string;
  readonly user: string;
}

interface Schema<T> {
  safeParse(value: unknown): { readonly success: true; readonly data: T } | { readonly success: false };
}

export type FetchFn = (url: string, init: RequestInit) => Promise<Response>;

export class SignInClient {
  readonly #origin: string;
  readonly #fetch: FetchFn;
  /** The codes the backend takes: Sylo's own service's digits, or the letters of a server of the person's own. */
  readonly codes: SignInCodeKind;

  constructor(origin: string, fetchFn: FetchFn = (url, init) => fetch(url, init), codes: SignInCodeKind = "digits") {
    this.#origin = origin;
    this.#fetch = fetchFn;
    this.codes = codes;
  }

  /** Asks the backend to email a sign-in code; the challenge goes back with the code. */
  async startEmail(email: string): Promise<SignInResult<string>> {
    // why: the email is written before any Sylo exists, so the app's language rides this one request
    const result = await this.#request("POST", authPaths.emailStart, { email: email.trim() }, emailStartedSchema, undefined, {
      "accept-language": i18n.locale || "en",
    });
    return result.ok ? { ok: true, value: result.value.challenge } : result;
  }

  /**
   * `identity` is the identity public key of the device that will start the user's account, when this one will: its genesis must name it. A
   * server of the person's own is sent its letters alone, and never a text holding a digit, not even in part: a code of digits is one Sylo's own
   * service sent, and a server handed it could sign in there as the person.
   */
  verifyEmail(challenge: string, code: string, identity?: string): Promise<SignInResult<SignedIn>> {
    if (this.codes === "letters" && holdsDigit(code)) {
      return Promise.resolve({ ok: false, problem: "digit_code" });
    }
    const sent = this.codes === "letters" ? readLetterCode(code) : code.trim();
    if (sent === undefined) {
      return Promise.resolve({ ok: false, problem: "invalid_request" });
    }
    return this.#post(authPaths.emailVerify, { challenge, code: sent, ...(identity === undefined ? {} : { identity }) }, signedInSchema);
  }

  /** A dev user's ticket, signed with the user's key on a maintainer's computer (core/auth/dev-sign-in.ts); the backend takes it only where it has dev keys. */
  devSignIn(ticket: { readonly name: string; readonly at: number; readonly nonce: string; readonly sig: string }): Promise<SignInResult<SignedIn>> {
    return this.#post(authPaths.dev, ticket, signedInSchema);
  }

  /** A new pair of tokens from the session, which renews it too. */
  renew(session: string): Promise<SignInResult<SessionTokens>> {
    return this.#post(authPaths.token, { session }, tokenSchema);
  }

  /** Ends the session; the backend answers the same whether or not it was live. */
  async signOut(session: string): Promise<void> {
    await this.#post(authPaths.signOut, { session }, { safeParse: () => ({ success: true, data: undefined }) });
  }

  /** When the user last verified a phone number, or null when they never have. */
  async phoneVerified(backendToken: string): Promise<SignInResult<number | null>> {
    const result = await this.#request("GET", authPaths.phone, undefined, phoneSchema, backendToken);
    return result.ok ? { ok: true, value: result.value.phoneVerified } : result;
  }

  /** The address the session's user signs in with (null for a dev sign-in) and when they last verified a phone number. */
  async account(backendToken: string): Promise<SignInResult<AccountFacts>> {
    const result = await this.#request("GET", authPaths.account, undefined, accountSchema, backendToken);
    return result.ok ? { ok: true, value: { email: result.value.email, phoneVerified: result.value.phoneVerified } } : result;
  }

  /** Hands the backend the ID token Firebase's phone check ended with, at once: it takes only a fresh one. */
  async verifyPhone(backendToken: string, idToken: string): Promise<SignInResult<number>> {
    const result = await this.#request("POST", authPaths.phone, { idToken }, phoneSchema, backendToken);
    if (!result.ok) {
      return result;
    }
    const verified = result.value.phoneVerified;
    return verified === null ? { ok: false, problem: "unexpected" } : { ok: true, value: verified };
  }

  #post<T>(path: string, body: unknown, schema: Schema<T>): Promise<SignInResult<T>> {
    return this.#request("POST", path, body, schema, undefined);
  }

  async #request<T>(
    method: "GET" | "POST",
    path: string,
    body: unknown,
    schema: Schema<T>,
    bearer: string | undefined,
    extra: Record<string, string> = {},
  ): Promise<SignInResult<T>> {
    let response: Response;
    try {
      response = await this.#fetch(`${this.#origin}${path}`, {
        method,
        headers: {
          ...(body === undefined ? {} : { "content-type": "application/json" }),
          ...extra,
          ...(bearer === undefined ? {} : { authorization: `Bearer ${bearer}` }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      return { ok: false, problem: "network" };
    }
    const json: unknown = await response.json().catch(() => undefined);
    if (response.status !== 200) {
      return { ok: false, problem: errorCode(json) ?? "unexpected" };
    }
    const parsed = schema.safeParse(json);
    return parsed.success ? { ok: true, value: parsed.data } : { ok: false, problem: "unexpected" };
  }
}

function errorCode(json: unknown): AuthErrorCode | undefined {
  const code = typeof json === "object" && json !== null ? Reflect.get(json, "error") : undefined;
  return typeof code === "string" && Object.hasOwn(authErrorStatuses, code) ? (code as AuthErrorCode) : undefined;
}

/** Whether an address is one email sign-in takes, as the backend checks it. */
export function isEmailAddress(text: string): boolean {
  const trimmed = text.trim();
  return EMAIL.test(trimmed) && /^[^@]{1,64}@/.test(trimmed);
}

/** Whether a code has the shape the backend sends: six digits, or a server of the person's own's letters as a person may type them. */
export function isEmailCode(text: string, codes: SignInCodeKind = "digits"): boolean {
  return codes === "letters" ? readLetterCode(text) !== undefined : new RegExp(`^[0-9]{${CODE_DIGITS}}$`).test(text.trim());
}
