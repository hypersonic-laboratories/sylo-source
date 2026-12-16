// The route a server a person runs by themselves proves its identity on (crypto objects spec, rule 370): what a device sends and what the server
// answers, written once for both sides. The crypto core draws the nonce and checks the proof; this file only carries their bytes, and reads no member
// of a proof.
import { decodeBase64url, encodeBase64url } from "./base64url.ts";
import { parseStrictJson } from "./json.ts";

/** The path a server answers its proof on, at the origin the device dials. */
export const SERVER_PROOF_PATH = "/.well-known/sylo-server";

/** The most bytes a request's body takes, refused before more of it is read: `{"nonce":"<43 characters>"}` is 55. */
export const SERVER_PROOF_REQUEST_BYTES = 256;

/** The most characters an answer's proof takes: base64url of a server proof's limit, 4096 bytes (crypto objects spec, rule 49). */
export const SERVER_PROOF_CHARS = 5462;

const NONCE_BYTES = 32;
const B64U = /^[A-Za-z0-9_-]+$/;

/** A request's body, as a device sends it: the nonce its core drew, in base64url, and nothing else. */
export function serverProofRequest(nonce: string): string {
  return JSON.stringify({ nonce });
}

/** Why a server refuses a request's body: not strict JSON holding an object, or anything but one canonical base64url nonce of 32 bytes. */
export type ServerProofRequestRefusal = "malformed" | "invalid_request";

/** The nonce a request's body carries, or why it is refused. The body's size is the reader's to bound before it reads it. */
export function readServerProofRequest(
  body: string,
): { readonly ok: true; readonly nonce: Uint8Array } | { readonly ok: false; readonly code: ServerProofRequestRefusal } {
  const parsed = parseStrictJson(body);
  if (!parsed.ok || typeof parsed.value !== "object" || parsed.value === null || Array.isArray(parsed.value)) {
    return { ok: false, code: "malformed" };
  }
  const nonce: unknown = Object.hasOwn(parsed.value, "nonce") ? Reflect.get(parsed.value, "nonce") : undefined;
  const bytes = typeof nonce === "string" ? decodeBase64url(nonce) : undefined;
  if (Object.keys(parsed.value).length !== 1 || bytes?.length !== NONCE_BYTES) {
    return { ok: false, code: "invalid_request" };
  }
  return { ok: true, nonce: bytes };
}

/** An answer's body, as a server sends it with a 200: the proof its core made, in base64url. */
export function serverProofAnswer(proof: Uint8Array): string {
  return JSON.stringify({ proof: encodeBase64url(proof) });
}

/**
 * The proof a 200's parsed body carries, in base64url, as a device reads it: 1 to 5462 characters of base64url in `proof`. Anything else is no proof,
 * undefined, and the device's core is not asked to check it.
 */
export function readServerProofAnswer(body: unknown): string | undefined {
  const proof: unknown = typeof body === "object" && body !== null ? Reflect.get(body, "proof") : undefined;
  return typeof proof === "string" && proof.length > 0 && proof.length <= SERVER_PROOF_CHARS && B64U.test(proof) ? proof : undefined;
}
