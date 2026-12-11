// A dev device enrolls and registers against the real backend with the real crypto core, as the terminal client does, and the backend refuses
// the changes a device or the edge can't make: a head that isn't the identity key's, a fork, a proof replayed, moved or late, and service
// requests unsigned, stale or replayed; and in production, a chain listing a dev device.
import { type DevDevice, SyloCrypto } from "@sylo/crypto";
import { parseSessionToken } from "@sylo/protocol/api/session-token";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { MAX_CALL_BYTES } from "../core-wasm.ts";
import { bearer, devSignIn, emailSignIn, json, type RawRequest, type SignedIn, startBackend, type TestBackend } from "../test/backend.ts";
import { instance, realCore, serviceSigner } from "../test/core.ts";
import { type Signer, serviceRequest } from "../test/fake-requests.ts";

let backend: TestBackend;
let crypto: SyloCrypto;
// The digest a proof signs names the environment of the instance that takes it: one for each backend here.
let productionCrypto: SyloCrypto;
let sign: Signer;

beforeAll(async () => {
  backend = await startBackend({ core: await realCore(), devNames: ["dev-a", "dev-b", "dev-c", "dev-d", "dev-e", "dev-f", "dev-g", "dev-h", "dev-i"] });
  crypto = await instance("local");
  productionCrypto = await instance("production");
  sign = await serviceSigner(backend.serviceKey.seed);
});
afterAll(() => backend.close());

function ok<T extends { readonly ok: boolean }>(result: T): Extract<T, { ok: true }> {
  if (!result.ok) {
    throw new Error(`refused: ${JSON.stringify(result)}`);
  }
  return result as Extract<T, { ok: true }>;
}

interface Enrolled {
  readonly user: SignedIn;
  readonly device: DevDevice;
  readonly genesis: Uint8Array;
  readonly account: Uint8Array;
}

async function enrolled(name: string): Promise<Enrolled> {
  const device = crypto.createDevDevice();
  const user = await devSignIn(backend, name, { identity: device.info().identity });
  const epochs = ["conversation", "core"].map((scope) => ({ scope, epoch: 1, from: backend.clock.now }));
  const { head: genesis } = ok(device.genesis({ at: backend.clock.now, epochs }));
  const posted = await backend.send({
    method: "POST",
    target: "/v1/bundle",
    headers: [bearer(user.token)],
    body: JSON.stringify({ head: encodeBase64url(genesis) }),
  });
  expect(posted.status).toBe(200);
  return { user, device, genesis, account: ok(crypto.openChain({ heads: [genesis], pinned: null })).account };
}

interface ProofOptions {
  readonly at?: number;
  readonly proofFor?: RawRequest;
  /** The backend the request goes to, whose deployment the proof's digest names: the shared one unless given. */
  readonly on?: TestBackend;
}

/** An app write with a request proof the device signs for exactly this request. */
function proven(target: Enrolled, request: RawRequest, options: ProofOptions = {}): RawRequest {
  const on = options.on ?? backend;
  const signed = options.proofFor ?? request;
  const body = typeof signed.body === "string" ? new TextEncoder().encode(signed.body) : (signed.body ?? new Uint8Array());
  const digester = on.deployment === "production" ? productionCrypto : crypto;
  const digest = digester.requestDigest({ method: signed.method, target: signed.target, body });
  const members = { account: target.account, bundle: target.account, request: digest, at: options.at ?? on.clock.now };
  const proof = ok(target.device.sign("request-proof", members, "background")).signed;
  return { ...request, headers: [...(request.headers ?? []), bearer(target.user.token), ["sylo-proof", encodeBase64url(proof)]] };
}

describe("a dev device enrolling", () => {
  it("starts the account, and the next session token names it and the main slot", async () => {
    const a = await enrolled("dev-a");
    const renewed = await backend.send(json("POST", "/auth/token", { session: a.user.session }));
    const token = parseSessionToken(String(renewed.json?.backendToken));
    expect(token.ok && token.claims).toMatchObject({ acct: encodeBase64url(a.account), slot: "main" });
  });

  it("registers itself with a request proof, and the proof works once, for this request, now", async () => {
    const a = await enrolled("dev-b");
    const id = encodeBase64url(a.device.info().id);
    const put = json("PUT", `/v1/devices/${id}`, { platform: "terminal" });
    const request = proven(a, put);
    const first = await backend.send(request);
    expect(first.json).toEqual({ device: id, platform: "terminal", at: backend.clock.now });
    expect((await backend.send(request)).json).toEqual({ error: "replayed_request" });
    const moved = proven(a, put, { proofFor: json("PUT", `/v1/devices/${id}`, { platform: "windows" }) });
    expect((await backend.send(moved)).json).toEqual({ error: "proof_refused", detail: "wrong_request" });
    expect((await backend.send(proven(a, put, { at: backend.clock.now - 60_001 }))).json).toEqual({ error: "stale_request" });
    const devices = await backend.send({ method: "GET", target: "/v1/devices", headers: [bearer(a.user.token)] });
    const seen = backend.clock.now - (backend.clock.now % 3_600_000);
    expect(devices.json).toEqual({ devices: [{ device: id, platform: "terminal", at: backend.clock.now, listed: true, seen }], logins: [] });
  });

  it("refuses a head the identity key didn't sign, and a fork", async () => {
    const a = await enrolled("dev-c");
    const members = { seq: 1, account: a.account, prev: a.account, at: backend.clock.now, devices: [a.device.deviceEntry()], scopes: [] };
    // A device signs only a head that lists it: the stranger's lists itself, in a's place.
    const stranger = crypto.createDevDevice();
    const forged = ok(stranger.signHead({ ...members, devices: [stranger.deviceEntry()] })).head;
    const post = (head: Uint8Array) =>
      backend.send({ method: "POST", target: "/v1/bundle", headers: [bearer(a.user.token)], body: JSON.stringify({ head: encodeBase64url(head) }) });
    expect((await post(forged)).json).toEqual({ error: "bundle_refused", detail: "bad_signature" });
    const next = ok(a.device.signHead(members)).head;
    expect((await post(next)).json).toMatchObject({ seq: 1 });
    const fork = ok(a.device.signHead({ ...members, at: backend.clock.now + 1 })).head;
    expect((await post(fork)).json).toEqual({ error: "head_conflict" });
    // The next head with one byte of its signature changed: the body still decodes, and only the signature fails.
    const nextId = ok(crypto.openChain({ heads: [a.genesis, next], pinned: null })).head;
    const third = ok(a.device.signHead({ ...members, seq: 2, prev: nextId })).head;
    const { sig } = ok(crypto.decodeObject("bundle", third));
    const at = Buffer.from(third).indexOf(Buffer.from(sig ?? new Uint8Array()));
    const unsigned = Uint8Array.from(third);
    unsigned[at] = (unsigned[at] ?? 0) ^ 1;
    expect((await post(unsigned)).json).toEqual({ error: "bundle_refused", detail: "bad_signature" });
    expect((await post(third)).json).toMatchObject({ seq: 2 });
  });
});

describe("a chain past the core's bounds", () => {
  it("is refused bundle_refused with chain_too_large as its detail, the chain stored before it untouched", async () => {
    const a = await enrolled("dev-i");
    const scopes = (names: readonly string[]) =>
      [...names].sort().map((scope) => ({ scope, epoch: 1, kem: 65535, pk: new Uint8Array(1), from: backend.clock.now }));
    const head = (seq: number, prev: Uint8Array, names: readonly string[]) =>
      ok(a.device.signHead({ seq, account: a.account, prev, at: backend.clock.now, devices: [a.device.deviceEntry()], scopes: scopes(names) } as never)).head;
    const post = (bytes: Uint8Array) =>
      backend.send({ method: "POST", target: "/v1/bundle", headers: [bearer(a.user.token)], body: JSON.stringify({ head: encodeBase64url(bytes) }) });
    // The genesis listed two scopes; 254 more makes the 256 a chain may list over its life, and one more passes it.
    const full = await post(
      head(
        1,
        a.account,
        Array.from({ length: 254 }, (_, index) => `x:${index}`),
      ),
    );
    expect(full.status).toBe(200);
    const past = await post(head(2, Buffer.from(String(full.json?.id), "base64url"), ["x:254"]));
    expect([past.status, past.json]).toEqual([400, { error: "bundle_refused", detail: "chain_too_large" }]);
    const { rows } = await backend.pool.query("SELECT max(seq)::int AS seq FROM api.bundle_heads b JOIN api.users u ON u.id = b.user_id WHERE u.id = $1", [
      a.user.user,
    ]);
    expect(rows[0]).toEqual({ seq: 1 });
  });
});

describe("the first genesis, bound to sign-in", () => {
  const epochs = () => ["conversation", "core"].map((scope) => ({ scope, epoch: 1, from: backend.clock.now }));
  const post = (user: SignedIn, head: Uint8Array) =>
    backend.send({ method: "POST", target: "/v1/bundle", headers: [bearer(user.token)], body: JSON.stringify({ head: encodeBase64url(head) }) });

  it("refuses a thief's genesis posted with the person's token, then takes the person's own", async () => {
    const own = crypto.createDevDevice();
    const person = await devSignIn(backend, "dev-f", { identity: own.info().identity });
    const thief = crypto.createDevDevice();
    const stolen = await post(person, ok(thief.genesis({ at: backend.clock.now, epochs: epochs() })).head);
    expect([stolen.status, stolen.json]).toEqual([400, { error: "bundle_refused", detail: "key_mismatch" }]);
    const genesis = ok(own.genesis({ at: backend.clock.now, epochs: epochs() })).head;
    expect((await post(person, genesis)).json).toMatchObject({ seq: 0 });
    const renewed = await backend.send(json("POST", "/auth/token", { session: person.session }));
    const token = parseSessionToken(String(renewed.json?.backendToken));
    const account = ok(crypto.openChain({ heads: [genesis], pinned: null })).account;
    expect(token.ok && token.claims.acct).toBe(encodeBase64url(account));
  });

  it("starts no account under a sign-in that named no identity", async () => {
    const device = crypto.createDevDevice();
    const user = await devSignIn(backend, "dev-g", { identity: null });
    const answer = await post(user, ok(device.genesis({ at: backend.clock.now, epochs: epochs() })).head);
    expect(answer.json).toEqual({ error: "bundle_refused", detail: "key_mismatch" });
    const { rows } = await backend.pool.query("SELECT account FROM api.users WHERE id = $1", [user.user]);
    expect(rows).toEqual([{ account: null }]);
  });
});

describe("a long chain", () => {
  /** The fastest of the samples: load only ever adds time, so the least of them is the nearest to the work itself. */
  const fastest = (values: readonly number[]) => Math.min(...values);

  it("costs about as much to extend at seq 400 as at seq 10: the core holds the chain and checks each head alone", async () => {
    const opened = vi.spyOn(SyloCrypto.prototype, "openChain");
    const device = crypto.createDevDevice();
    const user = await devSignIn(backend, "dev-h", { identity: device.info().identity });
    const epochs = ["conversation", "core"].map((scope) => ({ scope, epoch: 1, from: backend.clock.now }));
    const post = (head: Uint8Array) =>
      backend.send({ method: "POST", target: "/v1/bundle", headers: [bearer(user.token)], body: JSON.stringify({ head: encodeBase64url(head) }) });
    const genesis = ok(device.genesis({ at: backend.clock.now, epochs })).head;
    const account = ok(crypto.openChain({ heads: [genesis], pinned: null })).account;
    expect((await post(genesis)).status).toBe(200);
    const backendOpens = opened.mock.calls.length;
    let prev = account;
    const times: number[] = [];
    for (let seq = 1; seq <= 400; seq++) {
      const head = ok(device.signHead({ seq, account, prev, at: backend.clock.now, devices: [device.deviceEntry()], scopes: [] })).head;
      const started = performance.now();
      const answer = await post(head);
      times.push(performance.now() - started);
      expect(answer.status).toBe(200);
      prev = Buffer.from(String(answer.json?.id), "base64url");
    }
    // Each post here signed its head with the test's own instance, which opens nothing; the backend opened the chain once.
    expect(opened.mock.calls.length - backendOpens).toBe(1);
    expect(fastest(times.slice(390))).toBeLessThan(fastest(times.slice(0, 10)) * 3 + 5);
    opened.mockRestore();
  }, 120_000);
});

describe("service requests signed by the edge's key in the core", () => {
  it("are served once, and refused unsigned, stale or replayed", async () => {
    const a = await enrolled("dev-d");
    const get = { method: "GET", target: "/v1/bundle", account: a.account };
    const signed = serviceRequest(backend, get, sign);
    expect((await backend.send(signed)).status).toBe(200);
    expect((await backend.send(signed)).json).toEqual({ error: "replayed_request" });
    expect((await backend.send(serviceRequest(backend, { ...get, time: backend.clock.now - 60_001 }, sign))).json).toEqual({ error: "stale_request" });
    const unsigned = serviceRequest(backend, get, sign);
    const withoutSignature = { ...unsigned, headers: (unsigned.headers ?? []).filter(([name]) => name !== "sylo-signature") };
    expect((await backend.send(withoutSignature)).json).toEqual({ error: "unauthenticated" });
    const tampered = {
      ...unsigned,
      headers: (unsigned.headers ?? []).map(([name, value]): [string, string] => [
        name,
        name === "sylo-signature" ? `${value.startsWith("A") ? "B" : "A"}${value.slice(1)}` : value,
      ]),
    };
    expect((await backend.send(tampered)).json).toEqual({ error: "bad_signature" });
  });

  it("to a route with a body are checked over the body's hash, up to the route's whole 6 MiB, which no call to the core carries", async () => {
    const a = await enrolled("dev-e");
    const body = new Uint8Array(6_291_456).fill(7);
    const post = { method: "POST", target: "/v1/changesets", account: a.account, intent: new Uint8Array(32).fill(5), body };
    const forge = (request: RawRequest): RawRequest => ({
      ...request,
      headers: (request.headers ?? []).map(([name, value]): [string, string] => [
        name,
        name === "sylo-signature" ? `${value.startsWith("A") ? "B" : "A"}${value.slice(1)}` : value,
      ]),
    });
    for (const chunked of [false, true]) {
      expect((await backend.send({ ...serviceRequest(backend, post, sign), chunked })).json).toEqual({ error: "malformed" });
      expect((await backend.send({ ...forge(serviceRequest(backend, post, sign)), chunked })).json).toEqual({ error: "bad_signature" });
    }
    expect(MAX_CALL_BYTES).toBeLessThan(body.length);
  });
});

describe("a dev device and production", () => {
  let production: TestBackend;
  beforeAll(async () => {
    production = await startBackend({ core: await realCore("production"), deployment: "production" });
  });
  afterAll(() => production.close());

  function postHead(on: TestBackend, user: SignedIn, head: Uint8Array) {
    return on.send({ method: "POST", target: "/v1/bundle", headers: [bearer(user.token)], body: JSON.stringify({ head: encodeBase64url(head) }) });
  }

  it("refuses its genesis in production, and its request proof against a chain stored before", async () => {
    const device = crypto.createDevDevice();
    const user = await emailSignIn(production, "dev-device@example.com", { identity: device.info().identity });
    const epochs = ["conversation", "core"].map((scope) => ({ scope, epoch: 1, from: production.clock.now }));
    const { head: genesis } = ok(device.genesis({ at: production.clock.now, epochs }));
    expect((await postHead(production, user, genesis)).json).toEqual({ error: "bundle_refused", detail: "dev_device" });
    // A chain the backend didn't take in production (written here as a restore or a mistaken copy could): it still trusts none of it there.
    const { account, head: id } = ok(crypto.openChain({ heads: [genesis], pinned: null }));
    await production.pool.query("UPDATE api.users SET account = $2 WHERE id = $1", [user.user, account]);
    await production.pool.query("INSERT INTO api.bundle_heads (user_id, seq, id, head, stored) VALUES ($1, 0, $2, $3, $4)", [
      user.user,
      id,
      genesis,
      production.clock.now,
    ]);
    const deviceId = encodeBase64url(device.info().id);
    const put = proven({ user, device, genesis, account }, json("PUT", `/v1/devices/${deviceId}`, { platform: "terminal" }), { on: production });
    expect((await production.send(put)).json).toEqual({ error: "proof_refused", detail: "dev_device" });
  });
});
