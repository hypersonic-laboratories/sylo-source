// Requests the fake core takes, for the backend's own tests: service requests signed with its fake signature, request proofs in its fake
// format, and fake heads to enroll with.
import { createHash } from "node:crypto";
import { serviceString } from "@sylo/protocol/api/service";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { bearer, type RawRequest, type SignedIn, type TestBackend } from "./backend.ts";
import { FakeCore, type FakeHead, fakeHead, fakeHeadId, fakeProof, fakeServiceSignature } from "./fake-core.ts";

/** The SHA-256 of a body, as the backend takes it while the body streams in. */
export function sha256Of(body: Uint8Array): Uint8Array {
  return new Uint8Array(createHash("sha256").update(body).digest());
}

/** A fresh random 16-byte nonce. */
export function freshNonce(): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(16));
}

/** A device id: 16 bytes, from a small number, as base64url. */
export function deviceId(number: number): string {
  return encodeBase64url(new Uint8Array(16).fill(number));
}

export interface ServiceInit {
  readonly method: string;
  readonly target: string;
  readonly account: Uint8Array;
  readonly body?: Uint8Array | string;
  readonly time?: number;
  readonly nonce?: Uint8Array;
  readonly intent?: Uint8Array;
  /** The key that signs it: the edge's `edge-1` unless given, such as the key-release Worker's `keyrelease-1`. */
  readonly key?: string;
  /** Leaves `Sylo-Body-Digest` out, as a caller deployed before the header does. */
  readonly namesNoDigest?: boolean;
  /** Headers after the signed ones, such as a second copy of one. */
  readonly extra?: readonly (readonly [string, string])[];
  /** Change the signed headers before they're sent, as a forger would. */
  readonly tamper?: (headers: [string, string][]) => [string, string][];
}

/** What a service request's signature covers (rule 12), as the core's signer takes it. */
export interface SignedRequest {
  readonly env: string;
  readonly key: string;
  readonly method: string;
  readonly target: string;
  readonly account: string;
  readonly intent: string | undefined;
  readonly time: string;
  readonly nonce: string;
  /** The body's SHA-256, which the signed string holds in its place (rule 12), as the edge hashes it. */
  readonly bodyDigest: Uint8Array;
}

/** Signs a service request: the fake core's signature, unless a test signs with the real core's service key. */
export type Signer = (fields: SignedRequest) => Uint8Array;

/** The fake core's signature under the key the request names: the backend's `edge-1`, its key-release Worker's `keyrelease-1`, or its review page's `review`. */
export function fakeSigner(backend: TestBackend): Signer {
  const keys = new Map([
    ["keyrelease-1", backend.keyreleaseKey],
    ["review", backend.reviewKey],
    ["slack", backend.slackKey],
  ]);
  return (fields) => {
    const key = keys.get(fields.key) ?? backend.serviceKey;
    return fakeServiceSignature(key.publicKey, serviceString({ ...fields, bodyDigest: encodeBase64url(fields.bodyDigest) }));
  };
}

/** A service request as the edge sends one, signed under the backend's `edge-1` key unless it names another: by the fake core, or by `sign`. */
export function serviceRequest(backend: TestBackend, init: ServiceInit, sign: Signer = fakeSigner(backend)): RawRequest {
  const body = typeof init.body === "string" ? new TextEncoder().encode(init.body) : (init.body ?? new Uint8Array());
  const fields: SignedRequest = {
    env: backend.environment,
    key: init.key ?? "edge-1",
    method: init.method,
    target: init.target,
    account: encodeBase64url(init.account),
    intent: init.intent === undefined ? undefined : encodeBase64url(init.intent),
    time: String(init.time ?? backend.clock.now),
    nonce: encodeBase64url(init.nonce ?? freshNonce()),
    bodyDigest: sha256Of(body),
  };
  const signature = encodeBase64url(sign(fields));
  let headers: [string, string][] = [
    ["sylo-key", fields.key],
    ["sylo-account", fields.account],
    ["sylo-time", fields.time],
    ["sylo-nonce", fields.nonce],
    ["sylo-signature", signature],
    ...(init.namesNoDigest === true ? [] : [["sylo-body-digest", encodeBase64url(fields.bodyDigest)] as [string, string]]),
    ...(fields.intent === undefined ? [] : [["sylo-intent", fields.intent] as [string, string]]),
  ];
  headers = init.tamper?.(headers) ?? headers;
  return { method: init.method, target: init.target, headers: [...headers, ...(init.extra ?? [])], ...(init.body === undefined ? {} : { body }) };
}

export interface ProofInit {
  readonly device: string;
  readonly method: string;
  readonly target: string;
  readonly body?: Uint8Array | string;
  readonly at?: number;
  readonly nonce?: Uint8Array;
  readonly refuse?: string;
  /** The role of the key that signs it: `background` unless given, `biometric` for a presence key's. */
  readonly role?: string;
}

/** A `Sylo-Proof` header's value for a request, by a device, in the fake core's format. */
export function proofFor(backend: TestBackend, init: ProofInit): string {
  const body = typeof init.body === "string" ? new TextEncoder().encode(init.body) : (init.body ?? new Uint8Array());
  const request = new FakeCore(backend.environment).requestDigest({ method: init.method, target: init.target, bodyDigest: sha256Of(body) });
  const proof = fakeProof({
    device: init.device,
    request,
    at: init.at ?? backend.clock.now,
    nonce: init.nonce ?? freshNonce(),
    ...(init.refuse === undefined ? {} : { refuse: init.refuse }),
    ...(init.role === undefined ? {} : { role: init.role }),
  });
  return encodeBase64url(proof);
}

/** An app write with its token and a proof by `device`. */
export function appWrite(backend: TestBackend, token: string, device: string, request: RawRequest, proof: Partial<ProofInit> = {}): RawRequest {
  const body = request.body;
  const value = proofFor(backend, { device, method: request.method, target: request.target, ...(body === undefined ? {} : { body }), ...proof });
  return { ...request, headers: [...(request.headers ?? []), bearer(token), ["sylo-proof", value]] };
}

/** Posts a head with an app's token. */
export function postHead(backend: TestBackend, token: string, head: FakeHead | Uint8Array) {
  const bytes = head instanceof Uint8Array ? head : fakeHead(head);
  return backend.send({ method: "POST", target: "/v1/bundle", headers: [bearer(token)], body: JSON.stringify({ head: encodeBase64url(bytes) }) });
}

/** Stores a genesis listing `devices`, and answers the account it starts. */
export async function enroll(
  backend: TestBackend,
  signedIn: SignedIn,
  devices: readonly string[],
  salt = "",
  web: readonly string[] = [],
): Promise<Uint8Array> {
  const genesis = fakeHead({ seq: 0, devices, salt, ...(web.length === 0 ? {} : { web, webUntil: web.map(() => backend.clock.now + 60_000) }) });
  const answer = await postHead(backend, signedIn.token, genesis);
  if (answer.status !== 200) {
    throw new Error(`enrolling answered ${answer.status} ${JSON.stringify(answer.json)}`);
  }
  return fakeHeadId(genesis);
}
