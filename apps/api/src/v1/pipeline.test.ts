// Rule 10's order against the real backend: each step refused with one flaw, and next to the step after it so the order shows. The service
// signature and request proofs come from the fake core here; the vector runners check them with the real one.
import { connect } from "node:net";
import { parseSessionToken } from "@sylo/protocol/api/session-token";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SessionTokens } from "../auth/tokens.ts";
import { bearer, devSignIn, json, newKeyPair, type RawRequest, type SignedIn, startBackend, type TestBackend } from "../test/backend.ts";
import { appWrite, deviceId, enroll, freshNonce, serviceRequest } from "../test/fake-requests.ts";
import { DRAIN_CAP_MS } from "./answers.ts";
import { heldRequest, type RawRequest as PipelineRequest } from "./pipeline.ts";

/**
 * One connection sending a chunked body slowly, forever, under a refused token: when its answer's first line comes, and when the backend
 * drops it (or `giveUpMs`, if it never does).
 */
function slowRefused(port: number, giveUpMs: number): Promise<{ readonly answerMs: number; readonly closeMs: number; readonly answer: string }> {
  return new Promise((resolve) => {
    const started = performance.now();
    let answerMs = -1;
    let answer = "";
    let done = false;
    const finish = (closeMs: number): void => {
      if (!done) {
        done = true;
        resolve({ answerMs: Math.round(answerMs), closeMs: Math.round(closeMs), answer });
      }
    };
    const socket = connect(port, "127.0.0.1", () => {
      socket.write("PUT /v1/blobs/b1 HTTP/1.1\r\nHost: a\r\nAuthorization: Bearer x.y.z\r\nTransfer-Encoding: chunked\r\n\r\n");
      const timer = setInterval(() => {
        if (socket.destroyed) {
          clearInterval(timer);
          return;
        }
        socket.write(`400\r\n${"a".repeat(1024)}\r\n`);
      }, 50);
      socket.on("close", () => clearInterval(timer));
    });
    socket.on("data", (data) => {
      if (answerMs < 0) {
        answerMs = performance.now() - started;
        answer = data.toString("latin1").split("\r\n")[0] ?? "";
      }
    });
    socket.on("error", () => undefined);
    socket.on("close", () => finish(performance.now() - started));
    setTimeout(() => {
      finish(giveUpMs);
      socket.destroy();
    }, giveUpMs);
  });
}

let backend: TestBackend;
let enrolled: SignedIn;
let account: Uint8Array;
let fresh: SignedIn;
const PHONE = deviceId(1);

beforeAll(async () => {
  backend = await startBackend({ devNames: ["dev-enrolled", "dev-fresh", "dev-other"] });
  enrolled = await devSignIn(backend, "dev-enrolled");
  account = await enroll(backend, enrolled, [PHONE]);
  fresh = await devSignIn(backend, "dev-fresh");
});
afterAll(() => backend.close());

async function refusedWith(request: RawRequest): Promise<string | undefined> {
  const answer = await backend.send(request);
  expect(answer.headers["sylo-api-version"]).toBe("1.15");
  return answer.json?.error === undefined ? `answered ${answer.status}` : String(answer.json.error);
}

const get = (target: string, ...headers: (readonly [string, string])[]): RawRequest => ({ method: "GET", target, headers });
const devices = (): RawRequest => get("/v1/devices", bearer(enrolled.token));

describe("steps 1 to 5: the request as it came", () => {
  it.for([
    ["a dot segment, which a normalizing router would resolve to another route", "/v1/blobs/../bundle", "invalid_request"],
    ["a percent-escape", "/v1/blobs/b%31", "invalid_request"],
    ["an empty query value", "/v1/bundle?limit=", "invalid_request"],
    ["a path no route has", "/v1/accounts", "not_found"],
    ["another major version", "/v2/bundle", "not_found"],
  ] as const)("refuses %s before looking at credentials", async ([, target, code]) => {
    expect(await refusedWith(get(target))).toBe(code);
  });

  it("refuses a method no route has with that path", async () => {
    expect(await refusedWith({ method: "PUT", target: "/v1/bundle", headers: [bearer(enrolled.token)] })).toBe("not_found");
  });

  it("refuses a body over the route's limit, declared or streamed, before credentials", async () => {
    expect(await refusedWith({ method: "GET", target: "/v1/devices", body: "x" })).toBe("too_large");
    const head = JSON.stringify({ head: encodeBase64url(new Uint8Array(10)) }).padEnd(3_145_729, " ");
    expect(await refusedWith({ method: "POST", target: "/v1/bundle", body: head, chunked: true })).toBe("too_large");
    expect(await refusedWith({ method: "POST", target: "/v1/bundle", body: head.slice(0, 3_145_728) })).toBe("unauthenticated");
  });

  it("refuses both credentials or neither", async () => {
    expect(await refusedWith(get("/v1/bundle"))).toBe("unauthenticated");
    const signed = serviceRequest(backend, { method: "GET", target: "/v1/bundle", account });
    expect(await refusedWith({ ...signed, headers: [...(signed.headers ?? []), bearer(enrolled.token)] })).toBe("unauthenticated");
  });

  it("refuses a caller the route doesn't take, before checking its credentials", async () => {
    expect(await refusedWith(serviceRequest(backend, { method: "GET", target: "/v1/devices", account }))).toBe("caller_not_allowed");
    expect(await refusedWith(json("POST", "/v1/intents", { intent: "AA" }, [bearer("not-a-token")]))).toBe("caller_not_allowed");
  });
});

describe("the body, only once the headers' credentials pass", () => {
  /** A request held in memory that records whether its body was read, kept or counted, and what for. */
  function watched(request: RawRequest, chunked = false) {
    const headers = new Map<string, string[]>();
    for (const [name, value] of request.headers ?? []) {
      headers.set(name.toLowerCase(), [...(headers.get(name.toLowerCase()) ?? []), value]);
    }
    const body = typeof request.body === "string" ? new TextEncoder().encode(request.body) : (request.body ?? new Uint8Array());
    const held = heldRequest({ method: request.method, target: request.target, headers, body, chunked });
    const seen = { kept: false, counted: false };
    const uses: string[] = [];
    const raw: PipelineRequest = {
      ...held,
      body: (limit, use) => {
        seen.kept = true;
        uses.push(use);
        return held.body(limit, use);
      },
      count: (limit) => {
        seen.counted = true;
        return held.count(limit);
      },
    };
    return { raw, seen, uses };
  }

  const head = JSON.stringify({ head: encodeBase64url(new Uint8Array(10)) });

  it("keeps no byte of a body whose credentials fail: none, a bad token, an edge token, or a service key it doesn't know", async () => {
    const unknownKey = serviceRequest(backend, { method: "GET", target: "/v1/bundle", account });
    const cases: [RawRequest, string][] = [
      [{ method: "POST", target: "/v1/bundle", body: head }, "unauthenticated"],
      [json("POST", "/v1/bundle", { head: "AA" }, [bearer("not-a-token")]), "unauthenticated"],
      [json("POST", "/v1/bundle", { head: "AA" }, [bearer(enrolled.edgeToken)]), "unauthenticated"],
      [
        { ...unknownKey, headers: (unknownKey.headers ?? []).map(([name, value]): [string, string] => [name, name === "sylo-key" ? "edge-9" : value]) },
        "unknown_service_key",
      ],
    ];
    for (const [request, code] of cases) {
      const { raw, seen } = watched(request);
      expect((await backend.check(raw)).answer.body).toEqual({ error: code });
      expect(seen).toEqual({ kept: false, counted: false });
    }
  });

  it("spools a blob's bytes as they come, never holding them whole, and keeps a JSON body, which it decodes", async () => {
    const proof = ["sylo-proof", encodeBase64url(new Uint8Array(64))] as const;
    const blob = watched({ method: "PUT", target: "/v1/blobs/b1", headers: [bearer(enrolled.token), proof], body: "x".repeat(4096) }, true);
    expect((await backend.check(blob.raw)).answer.body).toEqual({ error: "proof_refused", detail: "malformed" });
    expect(blob.uses).toEqual(["spool"]);
    const decoded = watched(json("POST", "/v1/bundle", { head: "AA" }, [bearer(fresh.token)]), true);
    await backend.check(decoded.raw);
    expect(decoded.uses).toEqual(["bytes"]);
  });

  it("checks a service request's whole signature, its time, nonce and account before a byte of the body its digest names", async () => {
    const body = new Uint8Array(6_291_456).fill(1);
    const post = { method: "POST", target: "/v1/changesets", account, intent: new Uint8Array(32).fill(5), body };
    const named = (value: string) => (headers: [string, string][]) =>
      headers.map(([name, old]): [string, string] => [name, name === "sylo-body-digest" ? value : old]);
    const forged = (headers: [string, string][]) =>
      headers.map(([name, old]): [string, string] => [name, name === "sylo-signature" ? encodeBase64url(new Uint8Array(64)) : old]);
    const once = serviceRequest(backend, post);
    const first = watched(once);
    expect((await backend.check(first.raw)).answer.body).toEqual({ error: "malformed" });
    expect(first.seen.kept).toBe(true);
    const refused: [string, RawRequest][] = [
      ["bad_signature", serviceRequest(backend, { ...post, tamper: forged })],
      ["bad_signature", serviceRequest(backend, { ...post, tamper: named(encodeBase64url(new Uint8Array(32))) })],
      ["service_auth_malformed", serviceRequest(backend, { ...post, tamper: named("AAAA") })],
      ["service_auth_malformed", serviceRequest(backend, { ...post, extra: [["sylo-body-digest", encodeBase64url(new Uint8Array(32))]] })],
      ["stale_request", serviceRequest(backend, { ...post, time: backend.clock.now - 60_001 })],
      ["replayed_request", once],
      ["unknown_account", serviceRequest(backend, { ...post, account: new Uint8Array(32).fill(9) })],
    ];
    for (const [code, request] of refused) {
      const { raw, seen } = watched(request);
      expect((await backend.check(raw)).answer.body, code).toEqual({ error: code });
      expect(seen, code).toEqual({ kept: false, counted: false });
    }
  });

  it("refuses a body that isn't the one the signed digest names, once it is read, also over HTTP and from the review page", async () => {
    const swapped = (request: RawRequest): RawRequest => ({ ...request, body: "{}" });
    const signed = () => serviceRequest(backend, { method: "POST", target: "/v1/changesets", account, intent: new Uint8Array(32).fill(5), body: "{ }" });
    const { raw, seen } = watched(swapped(signed()));
    expect((await backend.check(raw)).answer.body).toEqual({ error: "bad_signature" });
    expect(seen.kept).toBe(true);
    expect(await refusedWith(swapped(signed()))).toBe("bad_signature");
    const lift = `/v1/ops/restrictions/${encodeBase64url(account)}/lift`;
    const review = serviceRequest(backend, { method: "POST", target: lift, account: new Uint8Array(32), key: "review", body: "{ }" });
    expect(await refusedWith(swapped(review))).toBe("bad_signature");
  });

  it("reads the body of a service request that names no digest to its route's limit before checking the signature, and refuses a forged one", async () => {
    const body = new Uint8Array(6_291_456).fill(1);
    const post = { method: "POST", target: "/v1/changesets", account, intent: new Uint8Array(32).fill(5), body, namesNoDigest: true };
    const forge = (request: RawRequest): RawRequest => ({
      ...request,
      headers: (request.headers ?? []).map(([name, value]): [string, string] => [
        name,
        name === "sylo-signature" ? encodeBase64url(new Uint8Array(64)) : value,
      ]),
    });
    for (const chunked of [false, true]) {
      const read = watched(serviceRequest(backend, post), chunked);
      expect((await backend.check(read.raw)).answer.body).toEqual({ error: "malformed" });
      const refused = watched(forge(serviceRequest(backend, post)), chunked);
      expect((await backend.check(refused.raw)).answer.body).toEqual({ error: "bad_signature" });
      expect([read.seen.kept, refused.seen.kept]).toEqual([true, true]);
    }
    const over = watched(serviceRequest(backend, { ...post, body: new Uint8Array(6_291_457) }), true);
    expect((await backend.check(over.raw)).answer.body).toEqual({ error: "too_large" });
  });

  it("keeps no byte of a body for a route this backend doesn't serve, as blobs without a bucket", async () => {
    const unserved = await startBackend({ blobs: null });
    try {
      const proof = ["sylo-proof", encodeBase64url(new Uint8Array(64))] as const;
      const signedIn = await devSignIn(unserved);
      const blob = watched({ method: "PUT", target: "/v1/blobs/b1", headers: [bearer(signedIn.token), proof], body: "x".repeat(4096) }, true);
      expect((await unserved.check(blob.raw)).answer.body).toEqual({ error: "unavailable" });
      expect(blob.seen.kept).toBe(false);
    } finally {
      await unserved.close();
    }
  });

  it("answers a body that never ends, under a refused token, after the drain's second, and drops it a second later", async () => {
    // The body never ends and the client holds the connection for `GIVE_UP_MS` (a minute): an answer, and a drop, at all are the drain's cap letting go of it. Load only ever
    // adds time, so what is asserted of real time is a floor (the drain waited its second) and ceilings far below the minute that is the alternative.
    const GiveUpMs = 60_000;
    const timing = await slowRefused(Number(new URL(backend.url).port), GiveUpMs);
    expect(timing.answer).toBe("HTTP/1.1 401 Unauthorized");
    expect(timing.answerMs).toBeGreaterThanOrEqual(DRAIN_CAP_MS - 100);
    expect(timing.answerMs).toBeLessThan(GiveUpMs / 2);
    expect(timing.closeMs - timing.answerMs).toBeGreaterThanOrEqual(DRAIN_CAP_MS - 100);
    expect(timing.closeMs).toBeLessThan(GiveUpMs / 2);
    expect(DRAIN_CAP_MS).toBe(1_000);
  }, 120_000);

  it("counts a chunked body under a refused credential without keeping it, to answer too_large first when it is", async () => {
    const over = watched({ method: "POST", target: "/v1/bundle", body: head.padEnd(3_145_729, " ") }, true);
    expect((await backend.check(over.raw)).answer.body).toEqual({ error: "too_large" });
    expect(over.seen).toEqual({ kept: false, counted: true });
    const within = watched({ method: "POST", target: "/v1/bundle", body: head }, true);
    expect((await backend.check(within.raw)).answer.body).toEqual({ error: "unauthenticated" });
    expect(within.seen).toEqual({ kept: false, counted: true });
  });

  it("refuses a declared length past the limit before reading anything; once a token passes, reads the body, up to the limit", async () => {
    const declared = watched({ method: "POST", target: "/v1/bundle", headers: [bearer(enrolled.token)], body: head.padEnd(3_145_729, " ") });
    expect((await backend.check(declared.raw)).answer.body).toEqual({ error: "too_large" });
    expect(declared.seen).toEqual({ kept: false, counted: false });
    const streamed = watched({ method: "POST", target: "/v1/bundle", headers: [bearer(enrolled.token)], body: head.padEnd(3_145_729, " ") }, true);
    expect((await backend.check(streamed.raw)).answer.body).toEqual({ error: "too_large" });
    expect(streamed.seen).toEqual({ kept: true, counted: false });
    const passed = watched(json("POST", "/v1/bundle", { head: "AA" }, [bearer(fresh.token)]));
    expect((await backend.check(passed.raw)).answer.body).toMatchObject({ error: "bundle_refused" });
    expect(passed.seen.kept).toBe(true);
  });

  it("refuses a streamed body one byte past the limit under a token that passes, and takes one at the limit, over HTTP", async () => {
    const at = (bytes: number) => head.padEnd(bytes, " ");
    const send = (body: string) => backend.send({ method: "POST", target: "/v1/bundle", headers: [bearer(enrolled.token)], body, chunked: true });
    expect((await send(at(3_145_729))).json).toEqual({ error: "too_large" });
    expect((await send(at(3_145_728))).json).not.toEqual({ error: "too_large" });
  });

  it("answers an anonymous 60 MiB upload with its refusal rather than a connection cut under it, and reads none of it into memory", async () => {
    const target = `/v1/blobs/${encodeBase64url(new Uint8Array(32))}`;
    const body = new Uint8Array(60 * 1024 * 1024);
    // what is kept: the request never asks for its body, whole or in part (this is the claim; how fast the answer comes is not asserted, since a wall-clock bound measures the runner)
    const held = watched({ method: "PUT", target, body });
    expect((await backend.check(held.raw)).answer.body).toEqual({ error: "unauthenticated" });
    expect(held.seen.kept).toBe(false);
    expect(held.uses).toEqual([]);
    // over HTTP, the client sees the answer rather than a connection cut under its upload
    const answer = await backend.send({ method: "PUT", target, body });
    expect([answer.status, answer.json]).toEqual([401, { error: "unauthenticated" }]);
  });
});

describe("step 6: a service request's signature (rule 15)", () => {
  const signed = (init: Partial<Parameters<typeof serviceRequest>[1]> = {}) =>
    serviceRequest(backend, { method: "GET", target: "/v1/bundle", account, ...init });

  it("serves a signed request for the account it names", async () => {
    const answer = await backend.send(signed());
    expect(answer.status).toBe(200);
    expect(answer.json).toMatchObject({ heads: [expect.any(String)] });
  });

  it("refuses a header missing or sent twice", async () => {
    expect(await refusedWith(signed({ tamper: (headers) => headers.filter(([name]) => name !== "sylo-time") }))).toBe("service_auth_malformed");
    expect(await refusedWith(signed({ extra: [["sylo-nonce", encodeBase64url(freshNonce())]] }))).toBe("service_auth_malformed");
  });

  it("refuses a key it doesn't know, then a signature that doesn't hold", async () => {
    const renamed = signed({ tamper: (headers) => headers.map(([name, value]): [string, string] => [name, name === "sylo-key" ? "edge-2" : value]) });
    expect(await refusedWith(renamed)).toBe("unknown_service_key");
    const moved: RawRequest = { ...signed({ target: "/v1/bundle?limit=1" }), target: "/v1/bundle?limit=2" };
    expect(await refusedWith(moved)).toBe("bad_signature");
  });

  it("refuses a time more than a minute off, and a nonce it accepted before", async () => {
    expect(await refusedWith(signed({ time: backend.clock.now - 60_001 }))).toBe("stale_request");
    expect((await backend.send(signed({ time: backend.clock.now + 60_000 }))).status).toBe(200);
    const once = signed();
    expect((await backend.send(once)).status).toBe(200);
    expect(await refusedWith(once)).toBe("replayed_request");
  });

  it("takes exactly one of two copies sent at once", async () => {
    const once = signed();
    const answers = await Promise.all(Array.from({ length: 6 }, () => backend.send(once)));
    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 401, 401, 401, 401, 401]);
  });

  it("refuses an account it doesn't hold, before the query", async () => {
    expect(await refusedWith(signed({ account: new Uint8Array(32).fill(9), target: "/v1/bundle?limit=0" }))).toBe("unknown_account");
    expect(await refusedWith(signed({ target: "/v1/bundle?limit=0" }))).toBe("invalid_request");
  });

  it("checks a route that takes an intent after the stateless checks: the activation's headers, then an intent registered for the account", async () => {
    const intent = new Uint8Array(32).fill(3);
    expect(await refusedWith(signed({ target: "/v1/records/core/memory/m1", intent }))).toBe("activation_required");
    const headers: [string, string][] = [
      ["sylo-activation", "AA"],
      ["sylo-activation-request", "AA"],
    ];
    const answer = await backend.send(signed({ target: "/v1/records/core/memory/m1", intent, extra: headers }));
    expect([answer.status, answer.json]).toEqual([403, { error: "unknown_intent" }]);
  });
});

describe("step 6: an app request's session token (rule 18)", () => {
  function tokenFrom(options: { readonly env?: string; readonly kid?: string; readonly key?: ReturnType<typeof newKeyPair>; readonly user?: string }) {
    const key = options.key ?? backend.sessionKey;
    const kid = options.kid ?? "session-1";
    const tokens = new SessionTokens({ kid, signingKey: key.privateKey, keys: new Map([[kid, key.publicKey]]) }, options.env ?? "local");
    const claims = parseSessionToken(enrolled.token);
    if (!claims.ok || claims.claims.sub === undefined) {
      throw new Error("the token didn't parse, or names no user");
    }
    const subject = {
      session: Buffer.from(claims.claims.sid, "base64url"),
      user: options.user ?? claims.claims.sub,
      account,
      dev: true,
      sessionExpires: claims.claims.exp,
    };
    return tokens.issue(subject, backend.clock.now).backend;
  }

  it("takes a token it signed for a live session", async () => {
    expect((await backend.send(devices())).status).toBe(200);
    expect((await backend.send(get("/v1/devices", bearer(tokenFrom({}))))).status).toBe(200);
  });

  it("refuses a token naming a live session with another user than the session's", async () => {
    expect(await refusedWith(get("/v1/devices", bearer(tokenFrom({ user: fresh.user }))))).toBe("unauthenticated");
  });

  it("refuses a foreign token: another key under our key's name, a name it doesn't hold, another environment", async () => {
    expect(await refusedWith(get("/v1/devices", bearer(tokenFrom({ key: newKeyPair() }))))).toBe("unauthenticated");
    expect(await refusedWith(get("/v1/devices", bearer(tokenFrom({ kid: "session-9", key: newKeyPair() }))))).toBe("unauthenticated");
    expect(await refusedWith(get("/v1/devices", bearer(tokenFrom({ env: "staging" }))))).toBe("unauthenticated");
  });

  it("refuses a token with a byte changed, a second Authorization header, and other schemes", async () => {
    const [kid, payload, signature] = enrolled.token.split(".");
    const flipped = `${kid}.${payload}.${signature?.startsWith("A") ? "B" : "A"}${signature?.slice(1)}`;
    expect(await refusedWith(get("/v1/devices", bearer(flipped)))).toBe("unauthenticated");
    expect(await refusedWith(get("/v1/devices", bearer(enrolled.token), bearer(enrolled.token)))).toBe("unauthenticated");
    expect(await refusedWith(get("/v1/devices", ["authorization", `bearer ${enrolled.token}`]))).toBe("unauthenticated");
  });
});

describe("steps 8 to 11", () => {
  it("refuses an intent header or a repeated proof header from an app", async () => {
    expect(await refusedWith(get("/v1/devices", bearer(enrolled.token), ["sylo-intent", encodeBase64url(new Uint8Array(32))]))).toBe("invalid_request");
    const write = appWrite(backend, enrolled.token, PHONE, json("PUT", `/v1/devices/${PHONE}`, { platform: "ios" }));
    const proof = write.headers?.find(([name]) => name === "sylo-proof");
    expect(await refusedWith({ ...write, headers: [...(write.headers ?? []), ...(proof === undefined ? [] : [proof])] })).toBe("invalid_request");
  });

  it("refuses a body that isn't strict JSON, then one with a member the route doesn't list", async () => {
    const base = { method: "PUT", target: `/v1/devices/${PHONE}`, headers: [bearer(enrolled.token)] };
    expect(await refusedWith({ ...base, body: '{"platform":"ios","platform":"ios"}' })).toBe("malformed");
    expect(await refusedWith({ ...base, body: '{"platform":"ios","extra":1}' })).toBe("invalid_request");
    expect(await refusedWith({ ...base, body: '{"platform":"ios"}' })).toBe("proof_required");
  });

  it("refuses a user with no account where the route needs one: after a missing proof (step 9), before checking one (step 11)", async () => {
    expect(await refusedWith(get("/v1/bundle", bearer(fresh.token)))).toBe("no_bundle");
    const put = json("PUT", `/v1/devices/${PHONE}`, { platform: "ios" }, [bearer(fresh.token)]);
    expect(await refusedWith(put)).toBe("proof_required");
    expect(await refusedWith({ ...put, headers: [...(put.headers ?? []), ["sylo-proof", "AAAA"]] })).toBe("no_bundle");
    expect((await backend.send(get("/v1/devices", bearer(fresh.token)))).json).toEqual({ devices: [], logins: [] });
  });

  it("checks the proof: the core's refusal as detail, then its time, then its nonce", async () => {
    const put = json("PUT", `/v1/devices/${PHONE}`, { platform: "ios" });
    const refused = await backend.send(appWrite(backend, enrolled.token, PHONE, put, { refuse: "bad_signature" }));
    expect([refused.status, refused.json]).toEqual([401, { error: "proof_refused", detail: "bad_signature" }]);
    const elsewhere = await backend.send(appWrite(backend, enrolled.token, PHONE, put, { target: "/v1/devices/AAAAAAAAAAAAAAAAAAAAAA" }));
    expect(elsewhere.json).toEqual({ error: "proof_refused", detail: "wrong_request" });
    expect(await refusedWith(appWrite(backend, enrolled.token, PHONE, put, { at: backend.clock.now + 60_001 }))).toBe("stale_request");
    const nonce = freshNonce();
    expect((await backend.send(appWrite(backend, enrolled.token, PHONE, put, { nonce }))).status).toBe(200);
    expect(await refusedWith(appWrite(backend, enrolled.token, PHONE, put, { nonce }))).toBe("replayed_request");
  });

  it("keeps a proof's nonce per user: another user's proof may carry the same one", async () => {
    const other = await devSignIn(backend, "dev-other");
    const laptop = deviceId(7);
    await enroll(backend, other, [laptop]);
    const nonce = freshNonce();
    const mine = await backend.send(appWrite(backend, enrolled.token, PHONE, json("PUT", `/v1/devices/${PHONE}`, { platform: "ios" }), { nonce }));
    const theirs = await backend.send(appWrite(backend, other.token, laptop, json("PUT", `/v1/devices/${laptop}`, { platform: "macos" }), { nonce }));
    expect([mine.status, theirs.status]).toEqual([200, 200]);
  });
});

describe("logs", () => {
  it("hold routes, codes, callers and user ids; never a token, an account id or a header's value", async () => {
    await backend.send(devices());
    await backend.send(serviceRequest(backend, { method: "GET", target: "/v1/bundle", account }));
    const lines = backend.logged.filter((line) => line.event === "request");
    expect(lines.at(-1)?.fields).toMatchObject({ route: "get_bundle", caller: "service", status: 200, ms: expect.any(Number) });
    const text = JSON.stringify(backend.logged);
    for (const secret of [enrolled.token, enrolled.session, encodeBase64url(account), PHONE]) {
      expect(text).not.toContain(secret);
    }
  });
});
