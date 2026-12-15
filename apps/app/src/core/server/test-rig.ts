// What the tests of a server the person chose stand on: a sample pin, and (below) a crypto core and a server that answer with canned verdicts.
// Nothing here checks anything: the real check is the crypto core's, and these only say what it would have said.
import type { FetchFn } from "../device/enroll.ts";
import type { ProofVerdict, ProvenServer, ServerCore } from "./core.ts";
import type { Pin } from "./pin.ts";
import { PROOF_PATH } from "./proof.ts";

export const SAMPLE_PIN: Pin = {
  env: "production",
  identity: "aN0tReAlK3y-ofAnyS3rver_justTheR1ghtLengthQ",
  keyId: "Kq3vX9-fT2_mZ8yLpW4nR7sB1cD5eH0jA6gU-oVxYiQ",
  fingerprint: "K7MPQ-9WX4J-3HDRT-ZB8EN",
  origin: "https://sylo.example.com",
  connect: "wss://sylo.example.com/connect",
  api: "https://sylo.example.com:8443",
  release: "2026.12.1",
  apiVersion: "1.70",
  code: "printed",
};

/** What the fake core was asked, and the verdict it gives: canned, and decided by the test, never by checking anything. */
export interface FakeCore extends ServerCore {
  readonly nonces: string[];
  readonly verified: { readonly nonce: string; readonly proof: string; readonly origin: string }[];
  readonly dropped: string[];
}

/** The server a passing verdict describes, from the sample pin. */
export const SAMPLE_SERVER: ProvenServer = {
  identity: SAMPLE_PIN.identity,
  keyId: SAMPLE_PIN.keyId,
  fingerprint: SAMPLE_PIN.fingerprint,
  origin: SAMPLE_PIN.origin,
  connect: SAMPLE_PIN.connect,
  api: SAMPLE_PIN.api,
  release: SAMPLE_PIN.release,
  apiVersion: SAMPLE_PIN.apiVersion,
  code: SAMPLE_PIN.code,
};

/** A passing verdict for `server`, as the core gives one: on an instance not started with the wiring of connection proofs, nothing is marked. */
export const passing = (server: ProvenServer = SAMPLE_SERVER): ProofVerdict => ({ ok: true, server, proves: false, marked: false });

/**
 * A stand-in for the crypto core's part: addresses taken as written when they look like an https origin, nonces counted up, and each proof given
 * the verdict `verdict` returns. A proof that is not the one `fakeServer` answers for this nonce is `wrong_challenge`, as a replayed one would
 * be; nothing else is looked at.
 */
export function fakeCore(verdict: (proof: string) => ProofVerdict = () => passing()): FakeCore {
  let count = 0;
  const nonces: string[] = [];
  const verified: FakeCore["verified"] = [];
  const dropped: string[] = [];
  const normalise = (address: string): string | undefined => (/^https:\/\/[a-z0-9.:[\]-]+$/.test(address) ? address : undefined);
  return {
    nonces,
    verified,
    dropped,
    normalise,
    challenge: (origin) => {
      const normal = normalise(origin);
      if (normal === undefined) {
        return undefined;
      }
      count += 1;
      const nonce = `n${String(count).padStart(42, "0")}`;
      nonces.push(nonce);
      return { nonce, origin: normal };
    },
    verify: (challenge, proof) => {
      verified.push({ nonce: challenge.nonce, proof, origin: challenge.origin });
      return proof === proofFor(challenge.nonce) ? verdict(proof) : { ok: false, code: "wrong_challenge" };
    },
    drop: (challenge) => void dropped.push(challenge.nonce),
  };
}

/** The proof the fake server answers for a nonce: only the fake core reads it. */
export const proofFor = (nonce: string): string => `p${nonce}`;

/** A request the fake server saw: where, how, and whether it carried a bearer token or a body. */
export interface SeenRequest {
  readonly url: string;
  readonly method: string;
  readonly redirect: RequestRedirect | undefined;
  readonly bearer: boolean;
  readonly body: string | undefined;
}

/**
 * A person's server in memory: the proof route answers each nonce, `/health` answers, and every other route answers what `routes` gives
 * (404 otherwise). It records every request, so a test can say what reached the server and in which order.
 */
export function fakeServer(routes: Readonly<Record<string, unknown>> = {}): { readonly fetch: FetchFn; readonly seen: SeenRequest[] } {
  const seen: SeenRequest[] = [];
  const fetch: FetchFn = async (url, init) => {
    const headers = new Headers(init.headers);
    const body = typeof init.body === "string" ? init.body : undefined;
    seen.push({ url, method: init.method ?? "GET", redirect: init.redirect, bearer: headers.has("authorization"), body });
    const path = new URL(url).pathname;
    if (path === PROOF_PATH) {
      const nonce = JSON.parse(body ?? "{}").nonce as string;
      return Response.json({ proof: proofFor(nonce) });
    }
    if (path === "/health") {
      return new Response("ok");
    }
    return path in routes ? Response.json(routes[path]) : Response.json({ error: "not_found" }, { status: 404 });
  };
  return { fetch, seen };
}
