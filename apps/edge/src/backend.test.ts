// The edge's service requests as they leave the Worker: the headers rule 11 names, a new nonce and time for each, and the signature over the
// fields rule 12 lists. The signer here records what it's asked to sign; the crypto core signs in the Worker.
import { serviceString } from "@sylo/protocol/api/service";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { BackendClient, type ServiceSigner, type SignedFields, TargetError } from "./backend.ts";

const ACCOUNT = encodeBase64url(new Uint8Array(32).fill(7));
const NOW = Date.UTC(2026, 9, 8, 9, 0, 0);
// biome-ignore lint/security/noSecrets: a target, not a secret.
const PAGED = "/v1/bundle?from=2&limit=10";

function client(): { readonly client: BackendClient; readonly signed: SignedFields[]; readonly sent: Request[] } {
  const signed: SignedFields[] = [];
  const sent: Request[] = [];
  const signer: ServiceSigner = {
    key: "edge-2026-10",
    sign: async (fields) => {
      signed.push(fields);
      return new Uint8Array(64).fill(signed.length);
    },
  };
  const fetcher = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    sent.push(new Request(input, init));
    return new Response("{}", { status: 200 });
  };
  return {
    client: new BackendClient({ url: "https://api.example.com", account: ACCOUNT, signer, fetch: fetcher, now: () => NOW }),
    signed,
    sent,
  };
}

describe("BackendClient", () => {
  it("signs the key, method, target, account, time, nonce and body's digest (its instance names the environment), and sends them as rule 11's headers", async () => {
    const { client: backend, signed, sent } = client();
    const body = new TextEncoder().encode('{"intent":"AA"}');
    await backend.send("POST", "/v1/intents", { body });
    const [fields] = signed;
    expect(fields).toMatchObject({ key: "edge-2026-10", method: "POST", target: "/v1/intents", account: ACCOUNT, time: String(NOW) });
    expect(fields?.bodyDigest).toEqual(new Uint8Array(await crypto.subtle.digest("SHA-256", body)));
    expect(fields?.nonce).toMatch(/^[A-Za-z0-9_-]{22}$/);
    const request = sent[0];
    expect(request?.url).toBe("https://api.example.com/v1/intents");
    expect(Object.fromEntries([...(request?.headers.entries() ?? [])].filter(([name]) => name.startsWith("sylo-")))).toEqual({
      "sylo-key": "edge-2026-10",
      "sylo-account": ACCOUNT,
      "sylo-time": String(NOW),
      "sylo-nonce": fields?.nonce,
      "sylo-signature": encodeBase64url(new Uint8Array(64).fill(1)),
      "sylo-body-digest": encodeBase64url(fields?.bodyDigest ?? new Uint8Array()),
    });
    expect(new Uint8Array(await (request?.arrayBuffer() ?? new ArrayBuffer(0)))).toEqual(body);
  });

  it("makes a new nonce for every request, a retry of the same body included", async () => {
    const { client: backend, signed } = client();
    await backend.send("GET", "/v1/bundle");
    await backend.send("GET", "/v1/bundle");
    expect(signed[0]?.nonce).not.toBe(signed[1]?.nonce);
  });

  it("carries an intent in the signed fields and in Sylo-Intent, beside its activation's headers", async () => {
    const { client: backend, signed, sent } = client();
    const intent = encodeBase64url(new Uint8Array(32).fill(3));
    await backend.send("GET", "/v1/records/core/memory/m1", { intent, headers: { "sylo-activation": "AA", "sylo-activation-request": "AA" } });
    expect(signed[0]?.intent).toBe(intent);
    expect(sent[0]?.headers.get("sylo-intent")).toBe(intent);
    expect(sent[0]?.headers.get("sylo-activation")).toBe("AA");
  });

  it("signs what the backend's signed string reads", async () => {
    const { client: backend, signed } = client();
    await backend.send("GET", PAGED);
    const fields = signed[0];
    if (fields === undefined) {
      throw new Error("nothing was signed");
    }
    // The signer's instance names its environment; here the backend's is staging.
    expect(serviceString({ ...fields, env: "staging", bodyDigest: encodeBase64url(fields.bodyDigest) }).split("\n")).toEqual([
      "sylo-service-request/1",
      "staging",
      "edge-2026-10",
      "GET",
      PAGED,
      ACCOUNT,
      "",
      String(NOW),
      fields.nonce,
      // biome-ignore lint/security/noSecrets: SHA-256 of no bytes, in base64url.
      "47DEQpj8HBSa-_TImW-5JCeuQeRkm5NMpJWZG3hSuFU",
    ]);
  });

  it("won't send a target the routes don't have or a URL parser would change", async () => {
    const { client: backend, sent } = client();
    for (const target of ["/v1/blobs/../bundle", "/v1/blobs/b%31", "/v1/accounts", "/v1/bundle#x", "v1/bundle"]) {
      await expect(backend.send("GET", target)).rejects.toThrow(TargetError);
    }
    expect(sent).toHaveLength(0);
  });

  it("gives a request up after its timeout, as a network failure, and bounds every request so", async () => {
    const signer: ServiceSigner = { key: "edge-2026-10", sign: async () => new Uint8Array(64) };
    const options = { url: "https://api.example.com", account: ACCOUNT, signer, timeoutMs: 20 };
    // A backend that never answers, but lets go when the request is aborted, as fetch does.
    const silent = (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> =>
      new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal?.reason)));
    await expect(new BackendClient({ ...options, fetch: silent }).send("GET", "/v1/bundle")).rejects.toMatchObject({ name: "TimeoutError" });
    const signals: (AbortSignal | null | undefined)[] = [];
    const answering = async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      signals.push(init?.signal);
      return new Response("{}", { status: 200 });
    };
    await new BackendClient({ ...options, fetch: answering }).send("GET", "/v1/bundle");
    expect(signals[0]).toBeInstanceOf(AbortSignal);
  });
});
