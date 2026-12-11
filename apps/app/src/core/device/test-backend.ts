// For tests only: a backend that stores heads extending its chain and registers devices, checking each with the crypto core as the backend
// does, for a phone's dev device moving to the platform's keys. What it answers a head can change mid-test.
import type { SyloCrypto } from "@sylo/crypto";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { FetchFn } from "./enroll.ts";

/** How the backend answers a posted head: stored when `bundle` is unset, or refused with that status. */
export interface BackendAnswer {
  bundle?: number | undefined;
}

export interface FakeBackend {
  readonly fetch: FetchFn;
  /** The account's chain as the backend holds it. */
  readonly heads: Uint8Array[];
  /** The ids of the devices registered, base64url. */
  readonly registered: string[];
  readonly answer: BackendAnswer;
}

export function fakeBackend(checker: SyloCrypto, genesis: Uint8Array, answer: BackendAnswer = {}): FakeBackend {
  const heads = [genesis];
  const registered: string[] = [];
  const storeHead = (body: string): Response => {
    if (answer.bundle !== undefined) {
      return Response.json({ error: "unavailable" }, { status: answer.bundle });
    }
    const head = decodeBase64url(JSON.parse(body).head) ?? new Uint8Array();
    const decoded = checker.decodeObject("bundle", head);
    // As the backend does: a head at a seq it already holds lost to the one stored there first.
    if (decoded.ok && Number(decoded.object.seq) < heads.length) {
      return Response.json({ error: "head_conflict" }, { status: 409 });
    }
    const opened = checker.openChain({ heads: [...heads, head], pinned: null });
    if (!opened.ok) {
      return Response.json({ error: "bundle_refused", detail: opened.code }, { status: 400 });
    }
    heads.push(head);
    return Response.json({ seq: heads.length - 1, id: "x" });
  };
  const register = (pathname: string, body: string, headers: Headers): Response => {
    const opened = checker.openChain({ heads, pinned: null });
    const proof = decodeBase64url(headers.get("sylo-proof") ?? "") ?? new Uint8Array();
    const request = checker.requestDigest({ method: "PUT", target: pathname, body: new TextEncoder().encode(body) });
    if (!opened.ok || !opened.chain.verifyRequestProof({ proof, request, presence: false }).ok) {
      return Response.json({ error: "proof_refused" }, { status: 401 });
    }
    registered.push(pathname.split("/").at(-1) ?? "");
    return Response.json({ device: "x", platform: "ios", at: 0 });
  };
  const fetch: FetchFn = async (url, init) => {
    const { pathname } = new URL(url);
    if (init.method === "GET" && pathname === "/v1/bundle") {
      return Response.json({ heads: heads.map(encodeBase64url) });
    }
    if (init.method === "POST" && pathname === "/v1/bundle") {
      return storeHead(String(init.body));
    }
    if (init.method === "PUT" && pathname.startsWith("/v1/devices/")) {
      return register(pathname, String(init.body), new Headers(init.headers));
    }
    return Response.json({ error: "not_found" }, { status: 404 });
  };
  return { fetch, heads, registered, answer };
}
