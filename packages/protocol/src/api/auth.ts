// The backend's sign-in: how a person gets a session, and from it the session tokens of session-token.ts. The backend API spec leaves sign-in to
// the backend (its Scope), so these routes sit outside its `/v1/` paths and its route table, and refuse with codes of their own.
import * as z from "zod";
import { decodeBase64url } from "../base64url.ts";
import { DEV_NAME } from "./dev-name.ts";

const BASE64URL = /^[A-Za-z0-9_-]+$/;
const bytes = (length: number) =>
  z
    .string()
    .regex(BASE64URL)
    .refine((text) => decodeBase64url(text)?.length === length, `not base64url of ${length} bytes`);
const time = z.int().min(0).max(Number.MAX_SAFE_INTEGER);

export { DEV_NAME };
/**
 * The addresses email sign-in takes: ASCII, a dot-atom local part of up to 64 characters and a domain of DNS labels with at least one dot, 254
 * characters in all. No quoted local parts, comments or international forms, so an address has one spelling once lower-cased.
 */
export const EMAIL =
  /^(?=.{3,254}$)[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]{1,64}(?:\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]{1,64})*@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
const LOCAL_PART = /^[^@]{1,64}@/;
/** Whether the sign-in form's address check (`emailStartBodySchema`) takes `text`: `EMAIL`, with a local part of up to 64 characters in all. */
export function isSignInEmail(text: string): boolean {
  return EMAIL.test(text) && LOCAL_PART.test(text);
}
export const CODE_DIGITS = 6;

/**
 * Which sign-in codes a deployment makes and takes, and never the other: a standalone server's letters (backend API spec, rule 228), every other
 * deployment's `CODE_DIGITS` digits.
 */
export type SignInCodeKind = "digits" | "letters";

/**
 * A standalone server's codes are `LETTER_CODE_LENGTH` of these 20 consonants (20^8 codes, over 2^34), shown in two groups of four: no vowel, so
 * no code spells a word, and no L, which reads as I or 1. No digit either, so an app on such a server refuses any text holding one: a code of
 * digits is one Sylo's own service sent, and a server handed it could sign in there as the person.
 */
// biome-ignore lint/security/noSecrets: the letter codes' alphabet, which only looks random to the check.
export const LETTER_CODE_ALPHABET = "BCDFGHJKMNPQRSTVWXYZ";
export const LETTER_CODE_LENGTH = 8;
const LETTER_CODE = new RegExp(`^[${LETTER_CODE_ALPHABET}]{${LETTER_CODE_LENGTH}}$`);
// What a person may type between a letter code's letters: spaces, and a hyphen of any of the forms a copy from a page or an email can hold.
const LETTER_CODE_TYPED = /^[A-Za-z\s\-\u00AD\u2010-\u2013\u2212]*$/u;

/** Whether `text` holds a number of any script: ASCII digits, full-width ones, Arabic-Indic ones, superscripts, circled numbers. */
export function holdsDigit(text: string): boolean {
  return /\p{N}/u.test(text);
}

/** A letter code as it is kept and sent: its letters, upper case, with nothing between them. */
export function isLetterCode(text: string): boolean {
  return LETTER_CODE.test(text);
}

/** A letter code as a person reads it: `BCDF-GHJK`. */
export function shownLetterCode(code: string): string {
  const half = LETTER_CODE_LENGTH / 2;
  return `${code.slice(0, half)}-${code.slice(half)}`;
}

/**
 * The letter code in what a person typed or pasted, in lower case or upper, with spaces or a hyphen between its letters; undefined for anything
 * else, and for any text holding a digit, which is never read as a code in part.
 */
export function readLetterCode(text: string): string | undefined {
  if (holdsDigit(text) || !LETTER_CODE_TYPED.test(text)) {
    return undefined;
  }
  const letters = text.replace(/[^A-Za-z]/g, "").toUpperCase();
  return isLetterCode(letters) ? letters : undefined;
}

export const authPaths = {
  dev: "/auth/dev",
  emailStart: "/auth/email/start",
  emailVerify: "/auth/email/verify",
  token: "/auth/token",
  signOut: "/auth/sign-out",
  /** For the demo only, until a sign-in of our own proves a phone number: whether the person has verified one through Firebase's phone step. */
  phone: "/auth/phone",
  /** What the signed-in session's user is known by: the address they sign in with and when they verified a phone, for Settings' Account page. */
  account: "/auth/account",
} as const;

/** The most bytes a sign-in request's body holds. */
export const AUTH_BODY_LIMIT = 1024;
/** The most bytes `/auth/phone`'s body holds: a Firebase ID token runs to a kilobyte or so. */
export const PHONE_BODY_LIMIT = 5120;

/**
 * The identity public key of the device signing in, when it will make the user's account: its genesis must name it (the backend refuses any
 * other), so a session token taken from the person can't start their account under someone else's identity.
 */
const identity = bytes(32).exactOptional();

export const devSignInBodySchema = z.strictObject({ name: z.string().regex(DEV_NAME), at: time, nonce: bytes(16), identity, sig: bytes(64) });
export const emailStartBodySchema = z.strictObject({
  email: z
    .string()
    .regex(EMAIL)
    .refine((text) => LOCAL_PART.test(text), "a local part of up to 64 characters"),
});
export const emailVerifyBodySchema = z.strictObject({ challenge: bytes(16), code: z.string().regex(new RegExp(`^[0-9]{${CODE_DIGITS}}$`)), identity });
/** A standalone server's verify: the code as `readLetterCode` gives it, so a code of digits is refused before any challenge is looked at. */
export const letterVerifyBodySchema = z.strictObject({ challenge: bytes(16), code: z.string().regex(LETTER_CODE), identity });
/** The verify body each kind of code is sent in: a deployment reads its own kind's alone. */
export const verifyBodySchemas = { digits: emailVerifyBodySchema, letters: letterVerifyBodySchema } as const;
/** `/auth/token` and `/auth/sign-out`: the session's secret, which only the device that signed in holds. */
export const sessionBodySchema = z.strictObject({ session: bytes(32) });
/** `POST /auth/phone`, with the person's backend token: the ID token Firebase gave the app at the end of its phone step. */
export const phoneBodySchema = z.strictObject({
  idToken: z
    .string()
    .max(4096)
    .regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/),
});

const token = z.string().min(1).max(1024);
/**
 * A pair of session tokens, with one end: `backendToken` for the backend's app requests, and `edgeToken` for the edge's connections, which
 * the device sends nowhere else. Each is refused by the other side.
 */
export const tokenSchema = z.looseObject({ backendToken: token, edgeToken: token, expires: time });
/** A new session: its secret, which never leaves the device, and its first pair of tokens. */
export const signedInSchema = z.looseObject({ session: bytes(32), backendToken: token, edgeToken: token, expires: time, user: z.string().regex(DEV_NAME) });
export const emailStartedSchema = z.looseObject({ challenge: bytes(16) });
/** `/auth/phone`'s answer: when the person last verified a phone number, or null when they never have. The number itself is never kept. */
export const phoneSchema = z.looseObject({ phoneVerified: time.nullable() });
/** `/auth/account`'s answer: the user's sign-in address, or null for a dev sign-in, and `/auth/phone`'s `phoneVerified`. */
export const accountSchema = z.looseObject({ email: z.string().max(254).nullable(), phoneVerified: time.nullable() });

/** The sign-in routes' refusals and their statuses. */
export const authErrorStatuses = {
  invalid_request: 400,
  malformed: 400,
  not_found: 404,
  too_large: 413,
  unauthenticated: 401,
  stale_request: 401,
  replayed_request: 401,
  wrong_code: 401,
  code_expired: 401,
  rate_limited: 429,
  email_unavailable: 503,
  email_failed: 502,
  phone_refused: 400,
  phone_unavailable: 503,
} as const;
export type AuthErrorCode = keyof typeof authErrorStatuses;

/** What a dev sign-in signs. `origin` is the backend's, as the device addresses it: a backend whose own origin differs refuses it. */
export interface DevSignInFields {
  readonly origin: string;
  readonly env: string;
  readonly name: string;
  readonly at: number;
  readonly nonce: string;
  /** base64url, or none. */
  readonly identity: string | undefined;
}

const PRINTABLE = /^[\x20-\x7e]*$/;

/**
 * The bytes a dev sign-in signs: the backend's origin, the environment, the dev user's name, its time and nonce, and the identity key or
 * nothing, one per line (ASCII). The origin stops a host the device was pointed at from passing its sign-in on to the real backend.
 */
export function devSignInInput(fields: DevSignInFields): Uint8Array {
  const lines = ["sylo-dev-sign-in/1", fields.origin, fields.env, fields.name, String(fields.at), fields.nonce, fields.identity ?? ""];
  if (!lines.every((line) => PRINTABLE.test(line))) {
    throw new RangeError("a dev sign-in's fields are printable ASCII");
  }
  return Uint8Array.from(lines.join("\n"), (char) => char.charCodeAt(0));
}

/** An address as sign-in keeps and matches it: lower-cased, which the pattern above leaves as the only difference between spellings. */
export function normalizeEmail(email: string): string {
  return email.toLowerCase();
}
