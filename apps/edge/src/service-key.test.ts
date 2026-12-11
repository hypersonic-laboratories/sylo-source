// The edge's service signature through the crypto core in workerd, as the Worker makes it: every sign_request case of the backend API spec
// through the edge's signer, and a request the edge's client sends checked by the core as the backend checks it.
import { type Environment, SyloCrypto } from "@sylo/crypto";
import { encodeBase64url } from "@sylo/protocol/base64url";
import coverage from "@sylo/vectors/coverage.json" with { type: "json" };
import { claimedCases, parseVectorFile } from "@sylo/vectors/vectors";
import { describe, expect, it, test } from "vitest";
import release from "../../../crypto/wasm/dist/wasm/sylo_crypto.wasm";
import backendApi from "../../../docs/specs/backend-api/v1.vectors.json?raw";
import { BackendClient } from "./backend.ts";
import { coreSigner, readServiceKey } from "./service-key.ts";

const file = parseVectorFile(backendApi, "backend-api", 1);
/** This runner's name in packages/vectors/coverage.json. */
const RUNNER = "edge (apps/edge)";
const cases = file.cases.filter((vector) => vector.operation === "sign_request");
const ENVIRONMENTS: readonly Environment[] = ["local", "preview", "staging", "production"];

describe("the edge's service key", () => {
  test.for(cases)("$id", async (vector) => {
    if ("error" in vector) {
      throw new Error("sign_request never fails");
    }
    const { inputs } = vector;
    // The signed string names the signer's environment: each case signs with an instance made for the case's.
    const environment = ENVIRONMENTS.find((name) => name === inputs.text("env"));
    if (environment === undefined) {
      throw new Error("a case for an environment the core doesn't know");
    }
    const signer = coreSigner(release, { environment, name: inputs.text("key"), seed: new Uint8Array(inputs.bytes("secret")) });
    const intent = inputs.text("intent");
    const signature = await signer.sign({
      key: inputs.text("key"),
      method: inputs.text("method"),
      target: inputs.text("target"),
      account: inputs.text("account"),
      intent: intent === "" ? undefined : intent,
      time: inputs.text("time"),
      nonce: inputs.text("nonce"),
      bodyDigest: new Uint8Array(await crypto.subtle.digest("SHA-256", inputs.bytes("body"))),
    });
    expect(signature).toEqual(vector.expected.bytes("signature"));
  });

  it("claims exactly the cases it runs", () => {
    expect(claimedCases(coverage, RUNNER, file)).toEqual(cases.map((vector) => vector.id));
  });

  it("reads the Worker secret as a name and a private key, and wipes the key once the core holds it", () => {
    const seed = new Uint8Array(32).fill(7);
    expect(readServiceKey(`edge-2026-10:${encodeBase64url(seed)}`)).toEqual({ name: "edge-2026-10", seed });
    for (const secret of [undefined, "", encodeBase64url(seed), `edge:${encodeBase64url(seed)}A`, `edge 1:${encodeBase64url(seed)}`]) {
      expect(readServiceKey(secret)).toBeUndefined();
    }
    const held = new Uint8Array(seed);
    coreSigner(release, { environment: "staging", name: "edge-2026-10", seed: held });
    expect(held).toEqual(new Uint8Array(32));
  });

  it("keeps the key in an instance of its own, which a Durable Object dropping everything in its instance doesn't touch", async () => {
    const signer = coreSigner(release, { environment: "staging", name: "edge-1", seed: new Uint8Array(32).fill(9) });
    const fields = {
      env: "staging",
      key: "edge-1",
      method: "GET",
      target: "/v1/bundle",
      intent: undefined,
      time: "1",
      nonce: "AAAAAAAAAAAAAAAAAAAAAA",
      bodyDigest: new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array())),
    };
    const account = encodeBase64url(new Uint8Array(32).fill(4));
    const before = await signer.sign({ ...fields, account });
    const yours = SyloCrypto.instantiate(release, { environment: "staging" });
    const held = yours.importServiceKey(new Uint8Array(32).fill(9));
    yours.dropAll();
    expect(() => held.publicKey()).toThrow();
    expect(await signer.sign({ ...fields, account })).toEqual(before);
  });

  it("signs what the edge's client sends so that the core, checking as the backend does, accepts it, and refuses it moved", async () => {
    const core = SyloCrypto.instantiate(release, { environment: "staging" });
    const publicKey = core.importServiceKey(new Uint8Array(32).fill(9)).publicKey();
    const signer = coreSigner(release, { environment: "staging", name: "edge-1", seed: new Uint8Array(32).fill(9) });
    const sent: Request[] = [];
    const account = encodeBase64url(new Uint8Array(32).fill(4));
    const now = Date.UTC(2026, 9, 8, 9, 0, 0);
    const client = new BackendClient({
      url: "https://api.example.com",
      account,
      signer,
      now: () => now,
      fetch: async (input, init) => {
        sent.push(new Request(input, init));
        return new Response("{}");
      },
    });
    const body = new TextEncoder().encode('{"intent":"AA"}');
    await client.send("POST", "/v1/intents", { body });
    const request = sent[0];
    if (request === undefined) {
      throw new Error("nothing was sent");
    }
    const headers = Object.fromEntries([...request.headers.entries()].filter(([name]) => name.startsWith("sylo-")).map(([name, value]) => [name, [value]]));
    const sentBody = new Uint8Array(await request.arrayBuffer());
    const received = (target: string) => ({ keys: { "edge-1": publicKey }, now, method: "POST", target, headers, body: sentBody, seen: [] });
    expect(core.verifyRequest(received("/v1/intents"))).toMatchObject({ ok: true, key: "edge-1", account, intent: null });
    expect(core.verifyRequest(received("/v1/intents?x=1"))).toEqual({ ok: false, code: "bad_signature" });
    // The signature names staging: a production backend's core refuses it.
    expect(SyloCrypto.instantiate(release, { environment: "production" }).verifyRequest(received("/v1/intents"))).toEqual({ ok: false, code: "bad_signature" });
    // A body past one core call's bytes, signed from its digest: the client never hands the core the body.
    const large = new Uint8Array(2_162_688 + 1).fill(1);
    await client.send("POST", "/v1/changesets", { body: large });
    const second = sent[1];
    if (second === undefined) {
      throw new Error("nothing was sent");
    }
    const secondHeaders = Object.fromEntries(
      [...second.headers.entries()].filter(([name]) => name.startsWith("sylo-")).map(([name, value]) => [name, [value]]),
    );
    const bodyDigest = new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(await second.arrayBuffer())));
    const largeReceived = { keys: { "edge-1": publicKey }, now, method: "POST", target: "/v1/changesets", headers: secondHeaders, bodyDigest, seen: [] };
    expect(core.verifyRequest(largeReceived)).toMatchObject({ ok: true, key: "edge-1" });
  });
});
