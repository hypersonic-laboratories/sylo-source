// The string a service request's signature covers (docs/specs/backend-api/v1.md, rules 11 and 12). The Rust core builds, signs and checks it
// itself; this second implementation, with no key, lets the vectors pin the string apart from the core.

export const SERVICE_STRING_VERSION = "sylo-service-request/1";

/** The headers of a service request, as lowercase names. */
export const serviceHeaders = {
  key: "sylo-key",
  account: "sylo-account",
  time: "sylo-time",
  nonce: "sylo-nonce",
  signature: "sylo-signature",
  intent: "sylo-intent",
} as const;

/**
 * The SHA-256 of a service request's body in base64url, as the signed string holds it (rules 11 and 12), as a lowercase name: with it the backend
 * checks the signature before it reads the body, then the body against it.
 */
export const BODY_DIGEST_HEADER = "sylo-body-digest";

/** The headers a request under an intent carries for its activation (rule 82), and an app's request proof (rule 85), as lowercase names. */
export const activationHeaders = {
  activation: "sylo-activation",
  activationRequest: "sylo-activation-request",
  receipt: "sylo-receipt",
} as const;
export const PROOF_HEADER = "sylo-proof";

/**
 * The headers of a host request (rule 157), as lowercase names: the account, time and nonce a service request carries, the request proof the
 * home device's background key made for it, and, while a computer takes a Sylo in before its head is stored, the move statement (rule 160).
 */
export const hostHeaders = {
  account: "sylo-account",
  time: "sylo-time",
  nonce: "sylo-nonce",
  proof: "sylo-host-proof",
  move: "sylo-move",
} as const;

export interface ServiceStringFields {
  /** The backend's environment: `local`, `preview`, `staging` or `production`. */
  readonly env: string;
  readonly key: string;
  readonly method: string;
  /** The path and query, exactly as sent. */
  readonly target: string;
  /** The account id the request acts for, in base64url. */
  readonly account: string;
  /** The `Sylo-Intent` header's value, or undefined when the request has none. */
  readonly intent: string | undefined;
  readonly time: string;
  readonly nonce: string;
  /** Base64url of the SHA-256 of the body's bytes, of no bytes when there is no body. */
  readonly bodyDigest: string;
}

export function serviceString(fields: ServiceStringFields): string {
  const { env, key, method, target, account, intent, time, nonce, bodyDigest } = fields;
  return [SERVICE_STRING_VERSION, env, key, method, target, account, intent ?? "", time, nonce, bodyDigest].join("\n");
}
