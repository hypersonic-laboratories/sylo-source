// The JWTs the push services take as proof that a request is ours (RFC 7519): ES256 for APNs, RS256 for Google's OAuth. This is provider
// authentication with keys the providers issue us, not Sylo protocol crypto, so Node's crypto signs it; no key of a person's is involved.
import { type KeyObject, sign } from "node:crypto";

export type JwtAlg = "ES256" | "RS256";

function part(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

/** A compact JWT: the header with `alg` and `extra`, the claims, and the signature, ECDSA's as r and s of 32 bytes each (RFC 7518). */
export function signJwt(alg: JwtAlg, key: KeyObject, claims: Readonly<Record<string, unknown>>, extra: Readonly<Record<string, string>> = {}): string {
  const input = `${part({ alg, ...extra })}.${part(claims)}`;
  const signature = alg === "ES256" ? sign("sha256", Buffer.from(input), { key, dsaEncoding: "ieee-p1363" }) : sign("sha256", Buffer.from(input), key);
  return `${input}.${signature.toString("base64url")}`;
}
