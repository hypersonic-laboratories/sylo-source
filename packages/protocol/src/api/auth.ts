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
