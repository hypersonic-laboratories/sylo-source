// The phone check after email sign-in: Firebase Authentication's phone verification, called through Google's Identity Toolkit REST API and used
// only as a checker. No Firebase SDK is loaded, so nothing but these calls (and reCAPTCHA, which Google requires to send a text) reaches Google.
// The ID token it ends with goes to our backend once, and our own session is all the app keeps.
import type { FirebaseSettings } from "../config/firebase.ts";

const IDENTITY_TOOLKIT = "https://identitytoolkit.googleapis.com/v1";
// biome-ignore lint/security/noSecrets: an Identity Toolkit method name, not a secret.
const CONFIRM_METHOD = "accounts:signInWithPhoneNumber";
const REQUEST_TIMEOUT_MS = 15_000;

/** Why a step failed, as the person can act on it. `unavailable` is a fault on our side (the project, its plan or its key): they can only wait. */
export type PhoneProblem =
  | "invalid_number"
  | "invalid_code"
  | "code_expired"
  | "too_many_attempts"
  | "captcha_failed"
  | "unavailable"
  | "network"
  | "unexpected";

export type PhoneResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly problem: PhoneProblem };

export interface PhoneVerified {
  /** A Firebase ID token for the verified number, for our backend to check once. */
  readonly idToken: string;
  readonly phoneNumber: string;
}

/** The Identity Toolkit call a failure came from. */
export type PhoneCall = "site_key" | "send" | "confirm";

/**
 * A failure that isn't the person's, for our error tracker: the call, Google's error code and the HTTP status. It holds nothing else Google
 * was sent or answered, so the number, the reCAPTCHA token, the session info and the key can't reach an event through it.
 */
export interface PhoneFailure {
  readonly call: PhoneCall;
  readonly problem: "unavailable" | "unexpected";
  readonly code: string | undefined;
  readonly status: number;
}

export type FetchFn = (url: string, init: RequestInit) => Promise<Response>;

export interface PhoneCheckOptions {
  /** Hears of each answer that is `unavailable` or `unexpected`. */
  readonly report: (failure: PhoneFailure) => void;
  readonly fetch?: FetchFn;
}

const E164 = /^\+[1-9][0-9]{6,14}$/;

/** A number as Firebase takes it (E.164: a +, then the country code and number), from what the person typed, or undefined. */
export function phoneNumberFrom(text: string): string | undefined {
  const compact = text.replace(/[\s().-]/g, "");
  return E164.test(compact) ? compact : undefined;
}

export class PhoneCheck {
  readonly #settings: Pick<FirebaseSettings, "apiKey">;
  readonly #fetch: FetchFn;
  readonly #report: (failure: PhoneFailure) => void;

  constructor(settings: Pick<FirebaseSettings, "apiKey">, options: PhoneCheckOptions) {
    this.#settings = settings;
    this.#fetch = options.fetch ?? ((url, init) => fetch(url, init));
    this.#report = options.report;
  }

  /** The reCAPTCHA site key the Firebase project uses, which the page's reCAPTCHA widget needs before a text can be sent. */
  recaptchaSiteKey(): Promise<PhoneResult<string>> {
    return this.#call("site_key", "GET", "recaptchaParams", undefined, (answer) => nonEmpty(Reflect.get(answer, "recaptchaSiteKey")));
  }

  /** Texts a code to the number; the session info it gives back goes with the code. */
  sendCode(phoneNumber: string, recaptchaToken: string): Promise<PhoneResult<string>> {
    return this.#call("send", "POST", "accounts:sendVerificationCode", { phoneNumber, recaptchaToken }, (answer) =>
      nonEmpty(Reflect.get(answer, "sessionInfo")),
    );
  }

  /** Confirms the code. Firebase also returns a refresh token, which is dropped: the app keeps no Firebase session. */
  confirmCode(sessionInfo: string, code: string): Promise<PhoneResult<PhoneVerified>> {
    return this.#call("confirm", "POST", CONFIRM_METHOD, { sessionInfo, code: code.trim() }, (answer) => {
      const idToken = Reflect.get(answer, "idToken");
      const phoneNumber = Reflect.get(answer, "phoneNumber");
      return typeof idToken === "string" && typeof phoneNumber === "string" ? { idToken, phoneNumber } : undefined;
    });
  }

  async #call<T>(call: PhoneCall, method: "GET" | "POST", path: string, body: unknown, read: (answer: object) => T | undefined): Promise<PhoneResult<T>> {
    let response: Response;
    try {
      response = await this.#fetch(`${IDENTITY_TOOLKIT}/${path}?key=${encodeURIComponent(this.#settings.apiKey)}`, {
        method,
        ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      return { ok: false, problem: "network" };
    }
    const json: unknown = await response.json().catch(() => undefined);
    if (!response.ok) {
      const code = googleCode(json);
      const problem = problemOf(code);
      if (problem === "unavailable" || problem === "unexpected") {
        this.#report({ call, problem, code, status: response.status });
      }
      return { ok: false, problem };
    }
    const value = typeof json === "object" && json !== null ? read(json) : undefined;
    if (value === undefined) {
      this.#report({ call, problem: "unexpected", code: undefined, status: response.status });
      return { ok: false, problem: "unexpected" };
    }
    return { ok: true, value };
  }
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

const PROBLEMS: Readonly<Record<string, PhoneProblem>> = {
  INVALID_PHONE_NUMBER: "invalid_number",
  MISSING_PHONE_NUMBER: "invalid_number",
  INVALID_CODE: "invalid_code",
  MISSING_CODE: "invalid_code",
  SESSION_EXPIRED: "code_expired",
  INVALID_SESSION_INFO: "code_expired",
  TOO_MANY_ATTEMPTS_TRY_LATER: "too_many_attempts",
  CAPTCHA_CHECK_FAILED: "captcha_failed",
  INVALID_RECAPTCHA_TOKEN: "captcha_failed",
  MISSING_RECAPTCHA_TOKEN: "captcha_failed",
  // The project's: its plan, its settings (a region it doesn't text to is OPERATION_NOT_ALLOWED too) and its SMS quota, not the person's rate.
  BILLING_NOT_ENABLED: "unavailable",
  OPERATION_NOT_ALLOWED: "unavailable",
  QUOTA_EXCEEDED: "unavailable",
  CONFIGURATION_NOT_FOUND: "unavailable",
  UNAUTHORIZED_DOMAIN: "unavailable",
  // Google's API front door: the project's billing, its access to the API, its standing and its quota (API_KEY_* below, for the key).
  SERVICE_DISABLED: "unavailable",
  BILLING_DISABLED: "unavailable",
  CONSUMER_INVALID: "unavailable",
  CONSUMER_SUSPENDED: "unavailable",
  RATE_LIMIT_EXCEEDED: "unavailable",
  RESOURCE_QUOTA_EXCEEDED: "unavailable",
};

function problemOf(code: string | undefined): PhoneProblem {
  if (code === undefined) {
    return "unexpected";
  }
  if (code.startsWith("API_KEY_")) {
    return "unavailable";
  }
  return (Object.hasOwn(PROBLEMS, code) ? PROBLEMS[code] : undefined) ?? "unexpected";
}

// Identity Toolkit puts its code first in `error.message`, alone or before " : " and a detail. Google's API front door (the key, the project) puts
// a sentence there, which can name the page's address, and its code in an ErrorInfo detail's `reason`. Only a code's shape is taken from either.
const TOOLKIT_CODE = /^([A-Z][A-Z0-9_]{1,63})(?:$| ?:)/;
const REASON = /^[A-Z][A-Z0-9_]{1,63}$/;

/** Google's code for a failed call, or undefined when the answer names none. */
function googleCode(json: unknown): string | undefined {
  const error = typeof json === "object" && json !== null ? Reflect.get(json, "error") : undefined;
  if (typeof error !== "object" || error === null) {
    return undefined;
  }
  const message = Reflect.get(error, "message");
  const toolkit = typeof message === "string" ? TOOLKIT_CODE.exec(message) : null;
  if (toolkit !== null) {
    return toolkit[1];
  }
  const details: unknown = Reflect.get(error, "details");
  const reasons = Array.isArray(details)
    ? details.map((detail: unknown) => (typeof detail === "object" && detail !== null ? Reflect.get(detail, "reason") : undefined))
    : [];
  return reasons.find((reason): reason is string => typeof reason === "string" && REASON.test(reason));
}
