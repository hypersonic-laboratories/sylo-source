// Asking a server to prove itself (crypto objects spec, rules 363 and 364): the crypto core makes the nonce, the server signs a proof for it
// with its identity key, and the core checks the answer and spends the nonce. This file only carries bytes between the two: it reads no member
// of the proof and decides nothing about it. Nothing of the person's goes with the request: no cookie, no token, no header of ours.
import { readServerProofAnswer, SERVER_PROOF_PATH, serverProofRequest } from "@sylo/protocol/server-proof";
import type { FetchFn } from "../device/enroll.ts";
import type { ProofVerdict, ServerCore } from "./core.ts";

/** The route every server answers its proof on (crypto objects spec, rule 370), as the server's edge serves it. */
export const PROOF_PATH = SERVER_PROOF_PATH;
const PROOF_TIMEOUT_MS = 10_000;

/** What asking came to: the core's verdict, or that nothing that could be a proof came back. */
export type ProofOutcome =
  | ProofVerdict
  /** The core refused the address before anything was sent. */
  | { readonly ok: false; readonly code: "invalid_address" }
  /** No answer in time, no route, TLS refused, or a redirect, which is never followed: it would carry the request elsewhere. */
  | { readonly ok: false; readonly code: "unreachable" }
  /** Something answered, but not with a proof. */
  | { readonly ok: false; readonly code: "not_a_server" };

export interface AskProof {
  /** The core's part, on an instance that names the pinned server where the install holds one: the proof must be signed by its key. */
  readonly core: ServerCore;
  /** The address to dial: the core normalises it and keeps it, and the proof must name it. */
  readonly origin: string;
  readonly fetch?: FetchFn;
}

/** One proof, for one nonce: a retry is a new call, with a new nonce. */
export async function askProof({ core, origin, fetch: given }: AskProof): Promise<ProofOutcome> {
  const send: FetchFn = given ?? ((target, init) => fetch(target, init));
  const challenge = core.challenge(origin);
  if (challenge === undefined) {
    return { ok: false, code: "invalid_address" };
  }
  let response: Response;
  const url = `${challenge.origin}${PROOF_PATH}`;
  try {
    response = await send(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: serverProofRequest(challenge.nonce),
      redirect: "error",
      credentials: "omit",
      cache: "no-store",
      signal: AbortSignal.timeout(PROOF_TIMEOUT_MS),
    }).then((answer) => answeredHere(url, answer));
  } catch {
    core.drop(challenge);
    return { ok: false, code: "unreachable" };
  }
  const body: unknown = response.status === 200 ? await response.json().catch(() => undefined) : await response.body?.cancel().catch(() => undefined);
  // what a server sends, read as the server's side writes it: 1 to 5462 characters of base64url, a proof's 4096 bytes at most (rule 363)
  const proof = readServerProofAnswer(body);
  if (proof === undefined) {
    core.drop(challenge);
    return { ok: false, code: "not_a_server" };
  }
  return core.verify(challenge, proof);
}

/**
 * The response, unless it came from another origin than `url`: a browser refuses a redirect for `redirect: "error"`, but a phone's fetch (React
 * Native's, over its XMLHttpRequest) follows one whatever it says, and only `response.url` tells where the answer came from. An answer from
 * elsewhere is never used. The request itself, its body included on a 307 or 308, has already gone where the redirect sent it.
 */
export async function answeredHere(url: string, response: Response): Promise<Response> {
  const from = response.url === "" ? undefined : URL.parse(response.url);
  if (from !== undefined && (from === null || from.origin !== URL.parse(url)?.origin)) {
    await response.body?.cancel().catch(() => undefined);
    throw new TypeError("a pinned install's call was answered from another place");
  }
  return response;
}
