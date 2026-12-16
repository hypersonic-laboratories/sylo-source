// The route a standalone server proves its identity on (crypto objects spec, rule 370), asked as a device asks it: the crypto core draws the nonce, the edge
// answers, and the core checks the answer against its pin, the nonce it kept and the origin it dialled. Elsewhere the path is no route at all.
import { env } from "cloudflare:workers";
import { SyloCrypto } from "@sylo/crypto";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { API_VERSION } from "@sylo/protocol/api/routes";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { readServerProofAnswer, SERVER_PROOF_PATH, serverProofRequest } from "@sylo/protocol/server-proof";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { LogEvent, LogFields } from "./log.ts";
import worker, { type EdgeEnv } from "./main.ts";
import { serverProofRoute } from "./server-proof.ts";
import { serverIdentityFor } from "./services/choose.ts";
import { whenOffered } from "./services/services.ts";
import { TEST_SERVER_ORIGIN, TEST_SERVER_RELEASE, type TestServer, testServer } from "./test-server.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

let server: TestServer;
let other: TestServer;

beforeAll(() => {
  server = testServer();
  other = testServer();
});

function edgeOf(overrides: Partial<EdgeEnv> & Record<string, unknown> = {}): EdgeEnv {
  return { ...(env as unknown as EdgeEnv), SYLO_ENV: "standalone", ...server.variables, ...overrides } as EdgeEnv;
}

function asked(nonce: Uint8Array | string, init: { readonly at?: string; readonly method?: string } = {}): Request {
  return new Request(`${init.at ?? TEST_SERVER_ORIGIN}${SERVER_PROOF_PATH}`, {
    method: init.method ?? "POST",
    headers: { "content-type": "application/json" },
    body: serverProofRequest(typeof nonce === "string" ? nonce : encodeBase64url(nonce)),
  });
}

/** A device's check, as the app's client makes it: a nonce from the core, the request, the core's verdict on the answer. */
async function check(client: SyloCrypto, origin: string, bindings: EdgeEnv) {
  const drawn = client.serverChallenge(origin);
  if (!drawn.ok) {
    throw new Error(`the core refused ${origin}: ${drawn.code}`);
  }
  const answer = await worker.fetch(asked(drawn.nonce, { at: origin }), bindings);
  const proof = readServerProofAnswer(answer.status === 200 ? await answer.json() : undefined);
  if (proof === undefined) {
    throw new Error(`no proof came back: ${answer.status}`);
  }
  return { answer, proof, verdict: client.verifyServerProof({ challenge: drawn.challenge, proof: decodeBase64url(proof) ?? new Uint8Array() }) };
}

const unpinned = (environment: "production" | "staging" = "production") => SyloCrypto.instantiate(cryptoModule, { environment });
const pinnedTo = (id: Uint8Array) => SyloCrypto.instantiate(cryptoModule, { environment: "production", server: id });

describe("a standalone server's proof, checked by the crypto core as a device checks it", () => {
  it("passes on an install with no pin, and states the server's key, its one origin, its addresses on it, its release, API version, sign-in and proven connections", async () => {
    const { answer, verdict } = await check(unpinned(), TEST_SERVER_ORIGIN, edgeOf());
    expect(answer.status).toBe(200);
    expect(answer.headers.get("content-type")).toBe("application/json");
    expect(answer.headers.get("cache-control")).toBe("no-store");
    expect(answer.headers.get("access-control-allow-origin")).toBe("*");
    expect(verdict).toEqual({
      ok: true,
      server: server.id,
      identity: server.identity,
      fingerprint: server.fingerprint,
      env: "production",
      origin: TEST_SERVER_ORIGIN,
      connect: "wss://server.example.com/connect",
      api: TEST_SERVER_ORIGIN,
      release: TEST_SERVER_RELEASE,
      apiVersion: API_VERSION,
      code: "printed",
      proves: true,
      marked: false,
    });
  });

  it("passes on an install pinned to the server's key, and is server_changed on one pinned to another key, which is shown this key's fingerprint", async () => {
    expect((await check(pinnedTo(server.id), TEST_SERVER_ORIGIN, edgeOf())).verdict.ok).toBe(true);
    expect((await check(pinnedTo(other.id), TEST_SERVER_ORIGIN, edgeOf())).verdict).toEqual({
      ok: false,
      code: "server_changed",
      fingerprint: server.fingerprint,
    });
  });

  it("is wrong_origin at any other address the device dialled, naming the server's own only to an install pinned to its key", async () => {
    const elsewhere = "https://look-alike.example.com";
    expect((await check(unpinned(), elsewhere, edgeOf())).verdict).toEqual({ ok: false, code: "wrong_origin" });
    expect((await check(pinnedTo(server.id), elsewhere, edgeOf())).verdict).toEqual({ ok: false, code: "wrong_origin", origin: TEST_SERVER_ORIGIN });
  });

  it("is wrong_challenge when an answer is replayed for another nonce", async () => {
    const client = pinnedTo(server.id);
    const first = await check(client, TEST_SERVER_ORIGIN, edgeOf());
    const again = client.serverChallenge(TEST_SERVER_ORIGIN);
    if (!again.ok) {
      throw new Error("no second challenge");
    }
    expect(client.verifyServerProof({ challenge: again.challenge, proof: decodeBase64url(first.proof) ?? new Uint8Array() })).toEqual({
      ok: false,
      code: "wrong_challenge",
    });
  });

  it("names the environment the server signs under: a staging server's proof is wrong_env on a production install, and passes on a staging one", async () => {
    const staging = edgeOf({ STANDALONE_ENVIRONMENT: "staging" });
    expect((await check(unpinned(), TEST_SERVER_ORIGIN, staging)).verdict).toEqual({ ok: false, code: "wrong_env" });
    expect((await check(unpinned("staging"), TEST_SERVER_ORIGIN, staging)).verdict).toMatchObject({ ok: true, env: "staging" });
  });

  it("says a code is emailed where the server has a mail sender, and its connection on an origin with a port", async () => {
    const bindings = edgeOf({ SIGN_IN_CODE: "email", SERVER_ORIGIN: "https://192.0.2.7:8443" });
    expect((await check(unpinned(), "https://192.0.2.7:8443", bindings)).verdict).toMatchObject({
      ok: true,
      origin: "https://192.0.2.7:8443",
      connect: "wss://192.0.2.7:8443/connect",
      api: "https://192.0.2.7:8443",
      code: "email",
    });
  });
});

describe("what a stranger can ask of the route", () => {
  const nonce = new Uint8Array(32).fill(5);

  it("makes one crypto instance for each proof, and none for a request it refuses", async () => {
    const made = vi.spyOn(SyloCrypto, "instantiate");
    expect((await worker.fetch(asked(nonce), edgeOf())).status).toBe(200);
    expect(made).toHaveBeenCalledTimes(1);
    expect(made.mock.calls[0]?.[1]).toEqual({ environment: "production", server: server.id });
    made.mockClear();
    for (const request of [
      asked(nonce, { method: "PUT" }),
      new Request(`${TEST_SERVER_ORIGIN}${SERVER_PROOF_PATH}`, { method: "OPTIONS" }),
      new Request(`${TEST_SERVER_ORIGIN}${SERVER_PROOF_PATH}`, { method: "POST", body: "{}" }),
      new Request(`${TEST_SERVER_ORIGIN}${SERVER_PROOF_PATH}`, { method: "POST", body: "x".repeat(257) }),
    ]) {
      await worker.fetch(request, edgeOf());
    }
    expect(made).not.toHaveBeenCalled();
  });

  it("refuses a body past 256 bytes, declared or streamed, before reading the rest of it", async () => {
    const declared = await worker.fetch(new Request(`${TEST_SERVER_ORIGIN}${SERVER_PROOF_PATH}`, { method: "POST", body: "x".repeat(257) }), edgeOf());
    expect([declared.status, await declared.json()]).toEqual([413, { error: "too_large" }]);
    let pulled = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(new Uint8Array(100).fill(0x20));
      },
    });
    const streamed = new Request(`${TEST_SERVER_ORIGIN}${SERVER_PROOF_PATH}`, { method: "POST", body: endless, duplex: "half" } as RequestInit);
    const answer = await worker.fetch(streamed, edgeOf());
    expect([answer.status, await answer.json()]).toEqual([413, { error: "too_large" }]);
    expect(pulled).toBeLessThanOrEqual(4);
    const exactly = `{"nonce":"${encodeBase64url(nonce)}"}`.padEnd(256, " ");
    expect((await worker.fetch(new Request(`${TEST_SERVER_ORIGIN}${SERVER_PROOF_PATH}`, { method: "POST", body: exactly }), edgeOf())).status).toBe(200);
  });

  it("refuses what is not strict JSON holding an object, and anything but one canonical nonce, each with its code and nothing of the request", async () => {
    const answers: unknown[] = [];
    for (const body of ["", "nonce", "[1]", '{"nonce":1,"nonce":2}', new Uint8Array([0x7b, 0xff, 0x7d]), `﻿{"nonce":"${encodeBase64url(nonce)}"}`]) {
      const answer = await worker.fetch(new Request(`${TEST_SERVER_ORIGIN}${SERVER_PROOF_PATH}`, { method: "POST", body }), edgeOf());
      answers.push([answer.status, await answer.json()]);
    }
    for (const body of ["{}", `{"nonce":"${encodeBase64url(nonce)}","origin":"https://example.com"}`, `{"nonce":"${encodeBase64url(new Uint8Array(31))}"}`]) {
      const answer = await worker.fetch(new Request(`${TEST_SERVER_ORIGIN}${SERVER_PROOF_PATH}`, { method: "POST", body }), edgeOf());
      answers.push([answer.status, await answer.json()]);
    }
    expect(answers).toEqual([
      ...Array.from({ length: 6 }, () => [400, { error: "malformed" }]),
      ...Array.from({ length: 3 }, () => [400, { error: "invalid_request" }]),
    ]);
  });

  it("answers a browser's preflight for the desktop window's JSON post, and any other method as no route, every answer open to any page and kept by none", async () => {
    const preflight = await worker.fetch(new Request(`${TEST_SERVER_ORIGIN}${SERVER_PROOF_PATH}`, { method: "OPTIONS" }), edgeOf());
    expect([preflight.status, Object.fromEntries(preflight.headers), await preflight.text()]).toEqual([
      204,
      {
        "access-control-allow-headers": "content-type",
        "access-control-allow-methods": "POST",
        "access-control-allow-origin": "*",
        "access-control-max-age": "600",
        "cache-control": "no-store",
      },
      "",
    ]);
    for (const method of ["GET", "PUT", "DELETE"]) {
      const answer = await worker.fetch(new Request(`${TEST_SERVER_ORIGIN}${SERVER_PROOF_PATH}`, { method }), edgeOf());
      expect([answer.status, await answer.json(), answer.headers.get("access-control-allow-origin"), answer.headers.get("cache-control")], method).toEqual([
        404,
        { error: "not_found" },
        "*",
        "no-store",
      ]);
    }
  });

  it("answers 503 when the core makes no proof, as for a key that isn't the one the configuration names", async () => {
    const answer = await worker.fetch(asked(nonce), edgeOf({ SERVER_KEY_ID: other.variables.SERVER_KEY_ID }));
    expect([answer.status, await answer.json()]).toEqual([503, { error: "unavailable" }]);
  });

  it("drops the proof's crypto instance, and the key's handle with it, after a proof, a proof the core refuses and a throw", () => {
    const made = vi.spyOn(SyloCrypto, "instantiate");
    const dropped = vi.spyOn(SyloCrypto.prototype, "dropAll");
    const prove = (overrides: Partial<EdgeEnv> & Record<string, unknown> = {}) => whenOffered(serverIdentityFor(edgeOf(overrides)))?.prove(cryptoModule, nonce);
    expect(prove()?.ok).toBe(true);
    expect(prove({ SYLO_RELEASE: "x".repeat(65) })).toEqual({ ok: false, code: expect.any(String) });
    expect(prove({ SERVER_KEY_ID: other.variables.SERVER_KEY_ID })).toEqual({ ok: false, code: "refused" });
    vi.spyOn(SyloCrypto.prototype, "importServerKey").mockImplementation(() => {
      throw new RangeError("out of memory");
    });
    expect(() => prove()).toThrow("out of memory");
    // How many times each instance a proof made was dropped: once, on every path.
    expect(made.mock.results.map((result) => dropped.mock.contexts.filter((instance) => instance === result.value).length)).toEqual([1, 1, 1, 1]);
  });

  it("logs the status alone: never the nonce, the proof or an address", async () => {
    const lines: { readonly event: LogEvent; readonly fields: LogFields }[] = [];
    const log = (event: LogEvent, fields: LogFields) => {
      lines.push({ event, fields });
    };
    const identity = whenOffered(serverIdentityFor(edgeOf()));
    if (identity === undefined) {
      throw new Error("the test server has no identity");
    }
    const answers = [
      await serverProofRoute(asked(nonce), identity, cryptoModule, log),
      await serverProofRoute(new Request(`${TEST_SERVER_ORIGIN}${SERVER_PROOF_PATH}`, { method: "POST", body: "{}" }), identity, cryptoModule, log),
    ];
    expect(answers.map((answer) => answer.status)).toEqual([200, 400]);
    expect(lines).toEqual([
      { event: "server_proof.answered", fields: { status: 200 } },
      { event: "server_proof.answered", fields: { status: 400 } },
    ]);
  });
});

describe("the route where no server identity is", () => {
  /** The answer, whole, as bytes a device could compare. */
  async function whole(response: Response): Promise<unknown> {
    return [response.status, [...response.headers].sort(), new Uint8Array(await response.arrayBuffer())];
  }

  it("is no route on Sylo's own deployments and at a home: every method answered byte for byte as an unknown path is, whatever variables are set", async () => {
    const cloud = env as unknown as EdgeEnv;
    for (const deployment of ["local", "staging", "production", "home", undefined]) {
      for (const handed of [{}, server.variables]) {
        const bindings = { ...cloud, ...handed, SYLO_ENV: deployment } as EdgeEnv;
        for (const method of ["POST", "GET", "OPTIONS", "PUT"]) {
          const body = method === "POST" || method === "PUT" ? serverProofRequest(encodeBase64url(new Uint8Array(32))) : null;
          const proof = await worker.fetch(new Request(`https://edge.example.com${SERVER_PROOF_PATH}`, { method, body }), bindings);
          const unknown = await worker.fetch(new Request("https://edge.example.com/.well-known/nothing-here", { method, body }), bindings);
          const answer = await whole(proof);
          expect(answer, `${deployment} ${method}`).toEqual(await whole(unknown));
          expect(answer, `${deployment} ${method}`).toEqual([404, [["content-type", "text/plain;charset=UTF-8"]], new TextEncoder().encode("Not found\n")]);
        }
      }
    }
  });

  it("is no route on a standalone server whose identity is missing or out of form", async () => {
    const { SERVER_KEY: _key, ...keyless } = edgeOf();
    for (const bindings of [keyless as EdgeEnv, edgeOf({ SERVER_KEY_ID: "short" }), edgeOf({ SIGN_IN_CODE: "post" }), edgeOf({ SYLO_RELEASE: "" })]) {
      const answer = await worker.fetch(asked(new Uint8Array(32)), bindings);
      expect([answer.status, await answer.text()]).toEqual([404, "Not found\n"]);
    }
  });
});
