// The package's own API, in whichever runtime imports this: what the edge, the backend and the terminal client call, on the release build.

import { encodeBase64url } from "@sylo/protocol/base64url";
import { parseVectorFile, type VectorCase, VectorFields, type VectorValue } from "@sylo/vectors/vectors";
import { describe, expect, test } from "vitest";
import {
  type CompiledModule,
  type DepositInput,
  type Environment,
  isDropped,
  type KeyRelease,
  type Result,
  SyloCrypto,
  SyloCryptoError,
} from "../../ts/index.ts";
import { wasm } from "../../ts/runtime.ts";
import type { TapeMap, TapeValue } from "../../ts/tape.ts";

/** The modules and vector files the tests read, as each runtime reaches them. */
export interface Fixtures {
  readonly release: () => Promise<CompiledModule>;
  readonly vectors: () => Promise<CompiledModule>;
  /** The crypto objects vector file's parts, in order. */
  readonly cryptoObjects: readonly string[];
  readonly backendApi: string;
}

const encoder = new TextEncoder();
const T0 = 1_790_000_000_000;
const DAY = 86_400_000;
const ROUTINE = "AAECAwQFBgcICQoLDA0ODw";

function ok<T>(outcome: Result<T>): T {
  if (!outcome.ok) {
    throw new Error(`refused: ${outcome.code}`);
  }
  return outcome;
}

/** What a call throws for a member the caller's object holds only through a prototype or a class's getter. */
function inherited(name: string): SyloCryptoError {
  return new SyloCryptoError(`${name} comes from a prototype or a class's getter, not the object itself: give it as the object's own member`);
}

function find(cases: readonly VectorCase[], id: string): VectorFields {
  const found = cases.find((vector) => vector.id === id);
  if (found === undefined) {
    throw new Error(`no vector case ${id}`);
  }
  return found.inputs;
}

/** A vector's value as the package takes one: an object's fields as a map. */
function asTape(value: VectorValue): TapeValue {
  if (value instanceof VectorFields) {
    return Object.fromEntries(value.names().map((name) => [name, asTape(value.get(name))]));
  }
  return Array.isArray(value) ? value.map(asTape) : (value as TapeValue);
}

function bytesList(fields: VectorFields, name: string): Uint8Array[] {
  return (fields.array(name) as readonly unknown[]).map((item) => {
    if (!(item instanceof Uint8Array)) {
      throw new Error(`${name} holds a non-bytes item`);
    }
    return item;
  });
}

export function defineApiTests(runtime: string, fixtures: Fixtures): void {
  const objects = parseVectorFile(fixtures.cryptoObjects, "crypto-objects", 1).cases;
  const api = parseVectorFile(fixtures.backendApi, "backend-api", 1).cases;

  describe(`@sylo/crypto in ${runtime}`, () => {
    test("the release build has no test-only inputs, and the test build has them", async () => {
      expect(SyloCrypto.instantiate(await fixtures.release(), { environment: "staging" }).testInputs).toBe(false);
      expect(SyloCrypto.instantiate(await fixtures.vectors(), { environment: "local", allowTestInputs: true }).testInputs).toBe(true);
    });

    test("both builds say the core's own version, which a device reports with its registration (backend API rule 24)", async () => {
      expect(SyloCrypto.instantiate(await fixtures.release(), { environment: "production" }).coreVersion).toBe(5);
      expect(SyloCrypto.instantiate(await fixtures.vectors(), { environment: "local", allowTestInputs: true }).coreVersion).toBe(5);
    });

    test("the release module exports the ABI and nothing else, and imports only its randomness", async () => {
      const module = await fixtures.release();
      const exports = wasm.Module.exports(module).map((entry) => entry.name);
      expect(exports.sort()).toEqual(["call", "clear", "dropAll", "input", "memory", "output", "outputLength", "stackHigh", "stackLow"]);
      expect(wasm.Module.imports(module).every((entry) => entry.module === "sylo" && entry.name === "random")).toBe(true);
    });

    test("the key-release Worker's keys come from a master secret, as the dispatcher derives them; a new one imports to the same keys", async () => {
      const crypto = SyloCrypto.instantiate(await fixtures.release(), { environment: "staging" });
      const vectors = SyloCrypto.instantiate(await fixtures.vectors(), { environment: "local", allowTestInputs: true });
      const keysOf = (worker: KeyRelease) => ({
        sign: worker.signPk,
        sign_kid: worker.signKid,
        recipient: worker.recipientPk,
        recipient_kid: worker.recipientKid,
      });
      const master = new Uint8Array(32).fill(9);
      const derived = ok(vectors.runVector("key-release", "derive_keyrelease", { secret: master })).outputs;
      expect(keysOf(crypto.importKeyRelease(master))).toEqual(derived);

      const { master: made, keyRelease } = crypto.createKeyRelease();
      expect(made).toHaveLength(32);
      expect(keysOf(crypto.importKeyRelease(made))).toEqual(keysOf(keyRelease));
      expect(crypto.keyId("ed25519", keyRelease.signPk)).toEqual(keyRelease.signKid);
      expect(crypto.keyId(32, keyRelease.recipientPk)).toEqual(keyRelease.recipientKid);
      expect(() => crypto.importKeyRelease(new Uint8Array(31))).toThrow(SyloCryptoError);
      expect(() => crypto.keyId(0, keyRelease.recipientPk)).toThrow(SyloCryptoError);
    });

    test("a service key signs requests the backend's check accepts, and the check refuses each changed part", async () => {
      const crypto = SyloCrypto.instantiate(await fixtures.release(), { environment: "staging" });
      const signing = find(api, "sign-get");
      const key = crypto.importServiceKey(signing.bytes("secret"));
      const request = {
        key: "edge-1",
        method: "POST",
        target: "/v1/changesets",
        account: signing.text("account"),
        intent: encodeBase64url(encoder.encode("The intent's id is 32 bytes long")),
        time: "1790000000000",
        nonce: encodeBase64url(new Uint8Array(16).fill(5)),
        body: encoder.encode('{"id":"x"}'),
      };
      const signature = key.sign(request);
      const { body: requestBody, ...requestHeaders } = request;
      const requestDigest = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", requestBody));
      expect(key.sign({ ...requestHeaders, bodyDigest: requestDigest })).toEqual(signature);
      const headers = (overrides: Record<string, string[]> = {}): Record<string, string[]> => ({
        "sylo-key": [request.key],
        "sylo-account": [request.account],
        "sylo-intent": [request.intent],
        "sylo-time": [request.time],
        "sylo-nonce": [request.nonce],
        "sylo-signature": [encodeBase64url(signature)],
        ...overrides,
      });
      const received = {
        keys: { "edge-1": key.publicKey() },
        now: 1_790_000_030_000,
        method: "POST",
        target: request.target,
        body: request.body,
        seen: [],
      };
      const accepted = crypto.verifyRequest({ ...received, headers: headers() });
      expect(accepted).toMatchObject({ ok: true, key: "edge-1", account: request.account, intent: request.intent, time: 1_790_000_000_000 });
      expect(crypto.verifyRequest({ ...received, headers: headers(), target: "/v1/changesets?x=y" })).toEqual({ ok: false, code: "bad_signature" });
      expect(crypto.verifyRequest({ ...received, headers: headers(), body: encoder.encode('{"id":"y"}') })).toEqual({ ok: false, code: "bad_signature" });
      // Signed as staging's edge signs, checked as production's backend checks: another signed string.
      const production = SyloCrypto.instantiate(await fixtures.release(), { environment: "production" });
      expect(production.verifyRequest({ ...received, headers: headers() })).toEqual({ ok: false, code: "bad_signature" });
      expect(crypto.verifyRequest({ ...received, headers: headers({ "sylo-key": ["edge-2"] }) })).toEqual({ ok: false, code: "unknown_service_key" });
      expect(crypto.verifyRequest({ ...received, headers: headers({ "sylo-key": ["edge-1", "edge-1"] }) })).toEqual({
        ok: false,
        code: "service_auth_malformed",
      });
      expect(crypto.verifyRequest({ ...received, headers: headers(), now: 1_790_000_060_001 })).toEqual({ ok: false, code: "stale_request" });
      const nonce = accepted.ok ? accepted.nonce : new Uint8Array();
      expect(crypto.verifyRequest({ ...received, headers: headers(), seen: [nonce] })).toEqual({ ok: false, code: "replayed_request" });

      // The body's SHA-256 instead of its bytes, as a backend that hashes a body while it streams in gives it: the same check.
      const { body, ...withoutBody } = received;
      const bodyDigest = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", body));
      expect(crypto.verifyRequest({ ...withoutBody, bodyDigest, headers: headers() })).toEqual(accepted);
      const otherDigest = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", encoder.encode('{"id":"y"}')));
      expect(crypto.verifyRequest({ ...withoutBody, bodyDigest: otherDigest, headers: headers() })).toEqual({ ok: false, code: "bad_signature" });
      expect(() => crypto.verifyRequest({ ...withoutBody, bodyDigest: bodyDigest.subarray(1), headers: headers() })).toThrow(SyloCryptoError);
    });

    test("a place token the edge signs is the vectors' and verifies at the backend, which refuses another caller's, a changed one and an old one", async () => {
      const crypto = SyloCrypto.instantiate(await fixtures.release(), { environment: "staging" });
      const key = crypto.importServiceKey(find(api, "sign-get").bytes("secret"));
      const verifies = find(api, "place-verifies");
      const token = key.signPlace({ key: "edge-1", at: T0, country: "ES", region: "Comunidad de Madrid", city: "Madrid" });
      const placed = verifies.object("place");
      expect(token).toEqual(Object.fromEntries(placed.names().map((name) => [name, placed.get(name)])));
      const keys = { "edge-1": { pk: key.publicKey(), caller: "edge" as const } };
      expect(crypto.verifyPlace({ keys, now: T0 + 120_000, place: token })).toEqual({ ok: true, country: "ES", region: "Comunidad de Madrid", city: "Madrid" });
      const refused = { ok: false, code: "place_refused" };
      expect(crypto.verifyPlace({ keys: { "edge-1": { pk: key.publicKey(), caller: "keyrelease" } }, now: T0, place: token })).toEqual(refused);
      expect(crypto.verifyPlace({ keys, now: T0 + 120_001, place: token })).toEqual(refused);
      expect(crypto.verifyPlace({ keys, now: T0, place: { ...token, city: "Toledo" } })).toEqual(refused);
      expect(crypto.verifyPlace({ keys, now: T0, place: { ...token, ip: "192.0.2.1" } as typeof token })).toEqual(refused);
      const production = SyloCrypto.instantiate(await fixtures.release(), { environment: "production" });
      expect(production.verifyPlace({ keys, now: T0, place: token })).toEqual(refused);
      // A region or city past 64 code points is left out, as the edge leaves out what doesn't fit; a country that isn't two characters is a bug.
      const bare = key.signPlace({ key: "edge-1", at: T0, country: "XX", region: "r".repeat(65), city: "Lisboa" });
      expect(bare).toEqual({ country: "XX", city: "Lisboa", at: T0, key: "edge-1", sig: expect.any(String) as string });
      expect(crypto.verifyPlace({ keys, now: T0, place: bare })).toEqual({ ok: true, country: "XX", region: null, city: "Lisboa" });
      expect(() => key.signPlace({ key: "edge-1", at: T0, country: "ESP" })).toThrow(SyloCryptoError);
    });

    test("a service key the core makes signs what the backend's check accepts, and its secret imports back", async () => {
      const crypto = SyloCrypto.instantiate(await fixtures.release(), { environment: "staging" });
      const made = crypto.createServiceKey();
      expect(made.secret).toHaveLength(32);
      expect(made.publicKey).toHaveLength(32);
      expect(crypto.createServiceKey().publicKey).not.toEqual(made.publicKey);
      const key = crypto.importServiceKey(made.secret);
      made.secret.fill(0);
      expect(key.publicKey()).toEqual(made.publicKey);
      expect(crypto.checkEd25519PublicKey(made.publicKey)).toEqual({ ok: true });
      const request = {
        key: "edge-1",
        method: "GET",
        target: "/v1/bundle",
        account: encodeBase64url(new Uint8Array(32).fill(1)),
        time: "1790000000000",
        nonce: encodeBase64url(new Uint8Array(16).fill(2)),
        body: new Uint8Array(),
      };
      const headers = {
        "sylo-key": [request.key],
        "sylo-account": [request.account],
        "sylo-time": [request.time],
        "sylo-nonce": [request.nonce],
        "sylo-signature": [encodeBase64url(key.sign(request))],
      };
      const received = { keys: { "edge-1": made.publicKey }, now: 1_790_000_000_000, method: "GET", target: "/v1/bundle", headers, seen: [] };
      expect(crypto.verifyRequest({ ...received, body: request.body })).toMatchObject({ ok: true, key: "edge-1" });
      // A line feed in a field would let two requests share one signed string: signing one is a broken contract, and so is checking one.
      expect(() => key.sign({ ...request, target: "/v1/bundle\n" })).toThrow(SyloCryptoError);
      expect(() => key.sign({ ...request, method: "GET\n/v1/bundle", target: "" })).toThrow(SyloCryptoError);
      expect(() => crypto.verifyRequest({ ...received, target: "/v1/bundle\n", body: request.body })).toThrow(SyloCryptoError);
    });

    test("rule 14's check of an Ed25519 public key refuses what the vectors refuse", async () => {
      const crypto = SyloCrypto.instantiate(await fixtures.release(), { environment: "staging" });
      const identity = crypto.createDevDevice().info().identity;
      expect(crypto.checkEd25519PublicKey(identity)).toEqual({ ok: true });
      // The identity point (small order), a y at p (non-canonical), and a key one byte short.
      const smallOrder = new Uint8Array(32);
      smallOrder[0] = 1;
      const atP = new Uint8Array(32).fill(0xff);
      atP[0] = 0xed;
      atP[31] = 0x7f;
      for (const key of [smallOrder, atP, identity.subarray(1)]) {
        expect(crypto.checkEd25519PublicKey(key)).toEqual({ ok: false, code: "invalid_key" });
      }
    });

    test("a signature matches the vector's, made with the same key by an instance of the vector's environment", async () => {
      const vector = api.find((entry) => entry.id === "sign-get");
      if (vector === undefined || "error" in vector) {
        throw new Error("no sign-get case");
      }
      const inputs = vector.inputs;
      const crypto = SyloCrypto.instantiate(await fixtures.release(), { environment: inputs.text("env") as Environment });
      const key = crypto.importServiceKey(inputs.bytes("secret"));
      const intent = inputs.text("intent");
      const signature = key.sign({
        key: inputs.text("key"),
        method: inputs.text("method"),
        target: inputs.text("target"),
        account: inputs.text("account"),
        ...(intent === "" ? {} : { intent }),
        time: inputs.text("time"),
        nonce: inputs.text("nonce"),
        body: inputs.bytes("body"),
      });
      expect(signature).toEqual(vector.expected.bytes("signature"));
    });

    test("a chain verifies, keeps, extends and checks a pin, and refuses what rules 65 and 66 refuse", async () => {
      const crypto = SyloCrypto.instantiate(await fixtures.release(), { environment: "staging" });
      const inputs = find(objects, "verify-approval-removed-device");
      const heads = bytesList(inputs, "heads");
      const [genesis, next] = heads;
      if (genesis === undefined || next === undefined) {
        throw new Error("the case has two heads");
      }
      const whole = crypto.verifyBundle({ heads, pinned: null });
      expect(whole).toMatchObject({ ok: true, seq: 1 });
      const opened = crypto.openChain({ heads: [genesis], pinned: null });
      if (!opened.ok) {
        throw new Error(`refused: ${opened.code}`);
      }
      const extended = opened.chain.extend(next);
      expect(extended).toEqual(whole);
      expect(opened.chain.extend(next)).toEqual({ ok: false, code: "chain_broken" });
      if (whole.ok) {
        expect(opened.chain.checkPin({ account: whole.account, seq: 1, head: whole.head })).toEqual({ ok: true });
        expect(opened.chain.checkPin({ account: whole.head })).toEqual({ ok: false, code: "wrong_account" });
        expect(crypto.verifyBundle({ heads: [genesis], pinned: { account: whole.account, seq: 1, head: whole.head } })).toEqual({
          ok: false,
          code: "stale_bundle",
        });
      }
      expect(crypto.verifyBundle({ heads: [], pinned: null })).toEqual({ ok: false, code: "chain_broken" });
      expect(crypto.verifyBundle({ heads: [next], pinned: null })).toEqual({ ok: false, code: "chain_broken" });
    });

    test("a chain lists at most 256 scopes and 256 known keys over its life, and counts what it holds as it grows", async () => {
      const crypto = SyloCrypto.instantiate(await fixtures.release(), { environment: "staging" });
      const small = ok(crypto.openChain({ heads: bytesList(find(objects, "chain-genesis"), "heads"), pinned: null })).chain;
      for (const bounded of ["scopes", "keys"]) {
        const heads = bytesList(find(objects, `chain-bound-${bounded}-257`), "heads");
        const last = heads.at(-1) ?? new Uint8Array();
        expect(crypto.verifyBundle({ heads, pinned: null })).toEqual({ ok: false, code: "chain_too_large" });
        // The head past a bound is refused on extend too, and the chain stays as it was.
        const { chain } = ok(crypto.openChain({ heads: heads.slice(0, -1), pinned: null }));
        const before = { seq: chain.last().seq, bytes: chain.bytes() };
        expect(chain.extend(last)).toEqual({ ok: false, code: "chain_too_large" });
        expect({ seq: chain.last().seq, bytes: chain.bytes() }).toEqual(before);
        // The heads at the bound pass, and the count grows with what each head adds.
        const at = bytesList(find(objects, `chain-bound-${bounded}-256`), "heads");
        const first = ok(crypto.openChain({ heads: at.slice(0, 1), pinned: null })).chain;
        const grown = ok(crypto.openChain({ heads: at, pinned: null })).chain;
        expect(grown.bytes()).toBeGreaterThan(first.bytes());
        expect(grown.bytes()).toBeGreaterThan(small.bytes() * 4);
        expect(grown.bytes()).toBeLessThan(100_000);
      }
    });

    test("a request proof verifies against a kept chain", async () => {
      const crypto = SyloCrypto.instantiate(await fixtures.release(), { environment: "staging" });
      const inputs = find(objects, "verify-request");
      const opened = crypto.openChain({ heads: bytesList(inputs, "heads"), pinned: null });
      if (!opened.ok) {
        throw new Error(`refused: ${opened.code}`);
      }
      const digest = crypto.requestDigest({ method: "POST", target: "/v1/records?scope=core", body: encoder.encode('{"id":"n_1"}') });
      expect(digest).toEqual(inputs.bytes("request"));
      const proof = { proof: inputs.bytes("proof"), request: digest, presence: false };
      expect(opened.chain.verifyRequestProof(proof)).toMatchObject({ ok: true, role: "background" });
      expect(opened.chain.verifyRequestProof({ ...proof, presence: true })).toEqual({ ok: false, code: "wrong_key_role" });
      expect(opened.chain.verifyRequestProof({ ...proof, request: new Uint8Array(32) })).toEqual({ ok: false, code: "wrong_request" });
    });

    test("a request digest is the same from the body's bytes as from their SHA-256, in every vector case, by an instance of its environment", async () => {
      const module = await fixtures.release();
      const cases = objects.filter((vector) => vector.operation === "request_digest");
      expect(cases.length).toBeGreaterThan(0);
      for (const vector of cases) {
        if ("error" in vector) {
          throw new Error(`${vector.id} is a refusal`);
        }
        const inputs = vector.inputs;
        const crypto = SyloCrypto.instantiate(module, { environment: inputs.text("environment") as Environment });
        const [request, body] = [{ method: inputs.text("method"), target: inputs.text("target") }, inputs.bytes("body")];
        const bodyDigest = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", new Uint8Array(body)));
        expect(crypto.requestDigest({ ...request, body }), vector.id).toEqual(vector.expected.bytes("request"));
        expect(crypto.requestDigest({ ...request, bodyDigest }), vector.id).toEqual(vector.expected.bytes("request"));
        expect(() => crypto.requestDigest({ ...request, bodyDigest: bodyDigest.subarray(1) }), vector.id).toThrow(SyloCryptoError);
      }
    });

    test("a dev device refuses, with its reason, a head that doesn't list it and an unauthenticated read of anything but a log entry", async () => {
      const crypto = SyloCrypto.instantiate(await fixtures.release(), { environment: "staging" });
      const device = crypto.createDevDevice();
      const other = crypto.createDevDevice();
      const unlisted = new SyloCryptoError("a dev device signs only a head that lists it, with `dev`: add its `deviceEntry()` to `devices`");
      for (const members of [{}, { devices: [] }, { devices: [other.deviceEntry()] }, { seq: 1, devices: [{ ...device.deviceEntry(), dev: false }] }]) {
        expect(() => device.signHead(members)).toThrow(unlisted);
      }
      // Past that check, the rules a head is held to refuse it with their own code.
      expect(device.signHead({ devices: [device.deviceEntry()] })).toEqual({ ok: false, code: "invalid_object" });

      const genesis = device.genesis({ at: 1_790_000_000_000, epochs: [{ scope: "core", epoch: 1, from: 1_790_000_000_000 }] });
      const opened = crypto.openChain({ heads: genesis.ok ? [genesis.head] : [], pinned: null });
      if (!opened.ok) {
        throw new Error(`refused: ${opened.code}`);
      }
      const { chain, account } = opened;
      const ctx = { use: "record", scope: "core", kind: "k", id: "i", version: 1 };
      const sealed = device.seal({ chain, scope: "core", ctx, plaintext: encoder.encode("hello"), now: 1_790_000_000_001 });
      const envelope = sealed.ok ? sealed.envelope : new Uint8Array();
      const unauthenticated = new SyloCryptoError("a device reads only an Unlock Log entry unauthenticated: open anything else with `authenticated: true`");
      expect(() => device.open({ chain, scope: "core", ctx, envelope, authenticated: false })).toThrow(unauthenticated);
      expect(device.open({ chain, scope: "core", ctx, envelope, authenticated: true })).toMatchObject({ ok: true, authenticated: true });
      const entry = chain.sealLogEntry({ entry: { event: "release", receipt: new Uint8Array(32) }, at: 1_790_000_000_000, now: 1_790_000_000_001 });
      const log = { chain, scope: "core", ctx: { use: "unlock-log", account }, envelope: entry.ok ? entry.envelope : new Uint8Array(), authenticated: false };
      expect(device.open(log)).toMatchObject({ ok: true, authenticated: false });
    });

    test("what sealToCurrent seals waits unauthenticated, no call opens it as data, and sealWaiting seals it again authenticated", async () => {
      const crypto = SyloCrypto.instantiate(await fixtures.release(), { environment: "staging" });
      const device = crypto.createDevDevice();
      const epochs = ["conversation", "core"].map((scope) => ({ scope, epoch: 1, from: T0 }));
      const genesis = ok(device.genesis({ at: T0, epochs })).head;
      const { chain, account, head } = ok(crypto.openChain({ heads: [genesis], pinned: null }));
      const activation = crypto.createActivation();
      const scopes = [{ scope: "core", epoch: 1 }];
      const session = { kind: "session", account, bundle: head, scopes, nbf: T0, exp: T0 + 3_600_000, reads: 10, aud: activation.id };
      const intent = ok(device.sign("intent", session, "background")).signed;
      ok(activation.openIntentKeys({ chain, intent, now: T0 + 1, sealed: ok(device.sealIntentKeys({ activationKey: activation.keyObject, intent })).sealed }));
      const ctx = { use: "record", scope: "core", kind: "message", id: "m1", version: 1 };
      const { envelope } = ok(chain.sealToCurrent({ scope: "core", ctx, plaintext: encoder.encode("before the keys came"), now: T0 + 2 }));
      // Sealed to the epoch the chain's last head makes current, and unauthenticated: its writer held only the public key.
      const header = ok(crypto.decodeObject("envelope", envelope)).object;
      expect(header.kid).toEqual(ok(chain.currentEpoch("core", T0 + 2)).kid);
      expect(header).not.toHaveProperty("auth");
      // Every reader here requires authentication of a record, the activation included, though it holds the epoch's secret: what waits is
      // sealed again, authenticated, by your Sylo, which recorded it (backend API spec, rule 34), never read as data.
      const sealed = ok(activation.seal({ chain, scope: "core", ctx, plaintext: encoder.encode("after"), now: T0 + 2 })).envelope;
      expect(activation.open({ chain, scope: "core", ctx, envelope: sealed, now: T0 + 3 })).toMatchObject({ ok: true, authenticated: true });
      expect(activation.open({ chain, scope: "core", ctx, envelope, now: T0 + 3 })).toEqual({ ok: false, code: "not_authenticated" });
      // Nor does a re-wrap pass it as one already in the current epoch.
      expect(activation.rewrap({ chain, scope: "core", ctx, envelope, now: T0 + 3 })).toEqual({ ok: false, code: "not_authenticated" });
      expect(device.open({ chain, scope: "core", ctx, envelope, authenticated: true })).toEqual({ ok: false, code: "not_authenticated" });
      // A device reads unauthenticated only an Unlock Log entry: what waits never reaches it.
      expect(() => device.open({ chain, scope: "core", ctx, envelope, authenticated: false })).toThrow(
        new SyloCryptoError("a device reads only an Unlock Log entry unauthenticated: open anything else with `authenticated: true`"),
      );
      // Holding the epoch's secret, your Sylo seals it again, authenticated, and reads that as any record.
      const again = ok(activation.sealWaiting({ chain, scope: "core", ctx, envelope, now: T0 + 3 })).envelope;
      expect(ok(crypto.decodeObject("envelope", again)).object).toMatchObject({ auth: true, kid: header.kid });
      const read = ok(activation.open({ chain, scope: "core", ctx, envelope: again, now: T0 + 3 }));
      expect(read).toEqual({ ok: true, plaintext: encoder.encode("before the keys came"), authenticated: true });
      expect(() => activation.sealWaiting({ chain, scope: "core", ctx, envelope: again, now: T0 + 3 })).toThrow(
        new SyloCryptoError("an authenticated envelope doesn't wait: open it, or rewrap it"),
      );
      const elsewhere = { ...ctx, id: "m2" };
      expect(activation.sealWaiting({ chain, scope: "core", ctx: elsewhere, envelope, now: T0 + 3 })).toEqual({ ok: false, code: "wrong_context" });
    });

    test("an intent verifies in each role, and a cancel record stops a routine's in the reader role", async () => {
      const crypto = SyloCrypto.instantiate(await fixtures.release(), { environment: "staging" });
      const session = find(objects, "verify-intent-session");
      const opened = crypto.openChain({ heads: bytesList(session, "heads"), pinned: null });
      if (!opened.ok) {
        throw new Error(`refused: ${opened.code}`);
      }
      const now = session.integer("now");
      const activation = session.bytes("activation");
      const verified = opened.chain.verifyIntent({ intent: session.bytes("intent"), now, as: "activation", activation, cancelled: [] });
      expect(verified).toMatchObject({ ok: true, kind: "session", role: "background", renews: null, reads: expect.any(Number) as number });
      expect(opened.chain.verifyIntent({ intent: session.bytes("intent"), now, as: "background", cancelled: [] })).toEqual({
        ok: false,
        code: "wrong_audience",
      });
      expect(opened.chain.verifyIntent({ intent: session.bytes("intent"), now, as: "reader", cancelled: [] })).toMatchObject({ ok: true });
      const routine = find(objects, "deposit");
      const routineIntent = routine.bytes("intent");
      const reader = opened.chain.verifyIntent({ intent: routineIntent, now, as: "reader", cancelled: [] });
      expect(reader).toMatchObject({ ok: true, kind: "routine" });
      const routineId = reader.ok ? reader.routine : null;
      expect(opened.chain.verifyIntent({ intent: routineIntent, now, as: "reader", cancelled: [{ routine: routineId ?? "" }] })).toEqual({
        ok: false,
        code: "cancelled",
      });
      expect(opened.chain.verifyIntent({ intent: routineIntent, now, as: "reader", cancelled: [{ task: routineId ?? "" }] })).toMatchObject({ ok: true });
    });

    test("a web intent verifies in the background and reader roles, never for an activation, and gives the browser's session key", async () => {
      const crypto = SyloCrypto.instantiate(await fixtures.release(), { environment: "staging" });
      const web = find(objects, "verify-intent-web");
      const opened = ok(crypto.openChain({ heads: bytesList(web, "heads"), pinned: null }));
      const intent = web.bytes("intent");
      const browser = ok(crypto.decodeObject("intent", intent)).object.browser;
      const now = web.integer("now");
      expect(opened.chain.verifyIntent({ intent, now, as: "background", cancelled: [] })).toMatchObject({ ok: true, kind: "web", role: "biometric", browser });
      expect(opened.chain.verifyIntent({ intent, now, as: "reader", cancelled: [] })).toMatchObject({ ok: true, aud: null, browser });
      const activation = find(objects, "verify-intent-session").bytes("activation");
      expect(opened.chain.verifyIntent({ intent, now, as: "activation", activation, cancelled: [] })).toEqual({ ok: false, code: "wrong_audience" });
      const session = find(objects, "verify-intent-session");
      expect(opened.chain.verifyIntent({ intent: session.bytes("intent"), now, as: "activation", activation, cancelled: [] })).toMatchObject({
        ok: true,
        browser: null,
      });
    });

    test("a head carrying a device-change statement extends a kept chain, and one whose statement fails leaves the chain as it was", async () => {
      const crypto = SyloCrypto.instantiate(await fixtures.release(), { environment: "staging" });
      const [genesis, paired] = bytesList(find(objects, "change-add-biometric"), "heads");
      const [, refused] = bytesList(find(objects, "change-background-key"), "heads");
      const opened = ok(crypto.openChain({ heads: [genesis ?? new Uint8Array()], pinned: null }));
      expect(opened.chain.extend(refused ?? new Uint8Array())).toEqual({ ok: false, code: "wrong_key_role" });
      expect(opened.chain.last().seq).toBe(0);
      expect(opened.chain.extend(paired ?? new Uint8Array())).toMatchObject({ ok: true, seq: 1 });
      expect(opened.chain.last().devices).toHaveLength(3);
      const ext = ok(crypto.decodeObject("bundle", paired ?? new Uint8Array())).object.ext as TapeMap;
      expect(crypto.decodeObject("device-change", ext.change as Uint8Array)).toMatchObject({ ok: true, object: { type: "device-change", seq: 1 } });
    });

    test("cancel records and seen nonces from a class's getter throw: read as absent, they'd release a cancelled routine's keys or pass a replay", async () => {
      const crypto = SyloCrypto.instantiate(await fixtures.release(), { environment: "staging" });
      const device = crypto.createDevDevice();
      const genesis = ok(device.genesis({ at: T0, epochs: [{ scope: "core", epoch: 1, from: T0 }] })).head;
      const { chain, account, head } = ok(crypto.openChain({ heads: [genesis], pinned: null }));
      const scopes = [{ scope: "core", epoch: 1 }];
      const members = { kind: "routine", account, bundle: head, scopes, nbf: T0, exp: T0 + 30 * DAY, reads: 10, routine: ROUTINE, releases: 5 };
      const intent = ok(device.sign("intent", { ...members, schedule: { every: "weekday" } }, "passcode")).signed;
      const worker = crypto.importKeyRelease(new Uint8Array(32).fill(1));
      const deposit = ok(device.deposit({ keyreleasePk: worker.recipientPk, intent })).deposit;
      const activation = crypto.createActivation();
      // The Worker's own records, kept by a class whose getter reads them.
      class Redemption {
        readonly chain = chain;
        readonly intent = intent;
        readonly now = T0 + DAY;
        readonly deposit = deposit;
        readonly activationKey = activation.keyObject;
        readonly seq = 1;
        readonly scopes = scopes;
        readonly due = T0 + DAY;
        readonly #records = [{ routine: ROUTINE }];
        get cancelled(): { routine: string }[] {
          return this.#records;
        }
      }
      const request = new Redemption();
      expect(worker.release({ ...request, cancelled: request.cancelled })).toEqual({ ok: false, code: "cancelled" });
      expect(() => worker.release(request)).toThrow(inherited("cancelled"));
      expect(() => worker.redeem(request as DepositInput)).toThrow(inherited("cancelled"));
      expect(() => worker.openDeposit(request as DepositInput)).toThrow(inherited("cancelled"));
      expect(() => chain.verifyIntent(Object.assign(new Redemption(), { as: "reader" as const }))).toThrow(inherited("cancelled"));
      expect(chain.verifyIntent({ intent, now: T0 + DAY, as: "reader", cancelled: [{ routine: ROUTINE }] })).toEqual({ ok: false, code: "cancelled" });

      // The nonces a request's checker has seen, from a class's getter: the replay is refused by a throw, never passed.
      const key = crypto.importServiceKey(new Uint8Array(32).fill(5));
      const nonce = new Uint8Array(16).fill(6);
      const fields = { key: "edge", method: "GET", target: "/v1/x", account: encodeBase64url(account), time: String(T0), nonce: encodeBase64url(nonce) };
      const signature = encodeBase64url(key.sign({ ...fields, body: new Uint8Array() }));
      const headers = {
        "sylo-key": ["edge"],
        "sylo-account": [fields.account],
        "sylo-time": [fields.time],
        "sylo-nonce": [fields.nonce],
        "sylo-signature": [signature],
      };
      const received = { keys: { edge: key.publicKey() }, now: T0, method: "GET", target: "/v1/x", headers, body: new Uint8Array() };
      expect(crypto.verifyRequest({ ...received, seen: [nonce] })).toEqual({ ok: false, code: "replayed_request" });
      expect(crypto.verifyRequest({ ...received, seen: [] })).toMatchObject({ ok: true });
      class Seen {
        get seen(): Uint8Array[] {
          return [nonce];
        }
      }
      expect(() => crypto.verifyRequest(Object.assign(new Seen(), received))).toThrow(inherited("seen"));
      expect(() => crypto.verifyRequest(received as unknown as Parameters<SyloCrypto["verifyRequest"]>[0])).toThrow(SyloCryptoError);
    });

    test("an activation request verifies against its intent's audience, and the Durable Object's own requests decode as rule 103 says", async () => {
      const crypto = SyloCrypto.instantiate(await fixtures.release(), { environment: "staging" });
      const inputs = find(objects, "verify-activation-request");
      const opened = crypto.openChain({ heads: bytesList(inputs, "heads"), pinned: null });
      if (!opened.ok) {
        throw new Error(`refused: ${opened.code}`);
      }
      const presented = {
        intent: inputs.bytes("intent"),
        activation: inputs.bytes("activation"),
        proof: inputs.bytes("proof"),
        request: inputs.bytes("request"),
      };
      expect(opened.chain.verifyActivationRequest(presented)).toMatchObject({ ok: true });
      expect(opened.chain.verifyActivationRequest({ ...presented, request: new Uint8Array(32) })).toEqual({ ok: false, code: "wrong_request" });
      const activation = crypto.createActivation();
      expect(crypto.decodeObject("activation-key", activation.keyObject)).toMatchObject({ ok: true, id: activation.id });
      const fields = {
        account: new Uint8Array(32).fill(1),
        intent: new Uint8Array(32).fill(2),
        request: new Uint8Array(32).fill(3),
        at: 1_790_000_000_000,
        nonce: new Uint8Array(16).fill(4),
      };
      const request = activation.signRequest(fields);
      const decoded = crypto.decodeObject("activation-request", request);
      expect(decoded).toMatchObject({
        ok: true,
        object: { account: fields.account, intent: fields.intent, request: fields.request, at: fields.at, nonce: fields.nonce },
      });
      const signed = { ...presented, activation: activation.keyObject, proof: request };
      expect(opened.chain.verifyActivationRequest(signed)).toEqual({ ok: false, code: "wrong_audience" });
      activation.drop();
      expect(() => activation.signRequest(fields)).toThrow(SyloCryptoError);
    });

    test("a cancel statement verifies against a kept chain", async () => {
      const crypto = SyloCrypto.instantiate(await fixtures.release(), { environment: "staging" });
      const inputs = find(objects, "verify-cancel-intent");
      const opened = crypto.openChain({ heads: bytesList(inputs, "heads"), pinned: null });
      if (!opened.ok) {
        throw new Error(`refused: ${opened.code}`);
      }
      expect(opened.chain.verifyCancel(inputs.bytes("cancel"))).toMatchObject({ ok: true, names: "intent", role: "background" });
      const other = find(objects, "verify-cancel-other-account");
      expect(opened.chain.verifyCancel(other.bytes("cancel"))).toEqual({ ok: false, code: "wrong_account" });
    });

    test("an object decodes as rule 48 says, refusals by code", async () => {
      const crypto = SyloCrypto.instantiate(await fixtures.release(), { environment: "staging" });
      const head = bytesList(find(objects, "verify-request"), "heads")[0] ?? new Uint8Array();
      expect(crypto.decodeObject("bundle", head)).toMatchObject({ ok: true, headerLength: 0 });
      expect(crypto.decodeObject("intent", head)).toEqual({ ok: false, code: "wrong_type" });
      expect(crypto.decodeObject("bundle", new Uint8Array([0xff]))).toEqual({ ok: false, code: "malformed" });
    });

    test("a passkey-signed object decodes with its signature apart from sig, which only a plain object's fills (rule 248)", async () => {
      const crypto = SyloCrypto.instantiate(await fixtures.release(), { environment: "staging" });
      const passkeySigned = find(objects, "decode-passkey-signed-approval").bytes("bytes");
      const decoded = ok(crypto.decodeObject("approval", passkeySigned));
      expect(decoded.sig).toBeNull();
      expect(decoded.passkey?.sig).toHaveLength(64);
      expect(decoded.passkey?.ad.length).toBeGreaterThanOrEqual(37);
      expect(decoded.object).toMatchObject({ type: "approval" });
      const plain = ok(crypto.decodeObject("web-join", find(objects, "decode-web-join-plain").bytes("bytes")));
      expect(plain.sig).toHaveLength(64);
      expect(plain.passkey).toBeNull();
    });

    test("a value encodes as canonical CBOR, the vectors' bytes, and decodes back only when it is canonical and within its limit", async () => {
      const crypto = SyloCrypto.instantiate(await fixtures.release(), { environment: "staging" });
      const encodes = objects.filter((each) => each.operation === "cbor_encode" && "expected" in each);
      expect(encodes.length).toBeGreaterThan(0);
      for (const vector of encodes) {
        const value = asTape(vector.inputs.get("value"));
        const encoded = ok(crypto.encodeCbor(value)).bytes;
        expect(encoded, vector.id).toEqual("expected" in vector ? vector.expected.bytes("bytes") : undefined);
        expect(ok(crypto.decodeCbor(encoded, encoded.length)).value, vector.id).toEqual(value);
      }
      // Members in any order come out in the profile's: shorter keys first, so {"aa": 2, "b": 1} is written "b" first.
      expect(ok(crypto.encodeCbor({ aa: 2, b: 1 })).bytes).toEqual(new Uint8Array([0xa2, 0x61, 0x62, 0x01, 0x62, 0x61, 0x61, 0x02]));
      const place = { label: "Pixel 9 on Android 17", place: { region: "Jalisco", country: "MX", city: "Guadalajara" } };
      const bytes = ok(crypto.encodeCbor(place)).bytes;
      expect(ok(crypto.decodeCbor(bytes, bytes.length)).value).toEqual(place);
      expect(crypto.decodeCbor(bytes, bytes.length - 1)).toEqual({ ok: false, code: "too_large" });
      // {"b": 1, "a": 2}: keys out of order.
      expect(crypto.decodeCbor(new Uint8Array([0xa2, 0x61, 0x62, 0x01, 0x61, 0x61, 0x02]), 64)).toEqual({ ok: false, code: "non_canonical" });
      expect(crypto.decodeCbor(new Uint8Array([0xa1]), 64)).toEqual({ ok: false, code: "malformed" });
      expect(() => crypto.encodeCbor({ label: null })).toThrow(SyloCryptoError);
    });

    test("an app seal is drawn a fresh r each time, opens only for its app, key id, folder key and context, and refuses a malformed header by code", async () => {
      const crypto = SyloCrypto.instantiate(await fixtures.release(), { environment: "staging" });
      const fk = new Uint8Array(32).fill(0x11);
      const kid = new Uint8Array(16).fill(0x22);
      const ctx = { use: "record", scope: "core", kind: "app-kv", id: "bucket-1", version: 3 };
      const plaintext = new TextEncoder().encode("remember the dentist");
      const one = ok(crypto.appSeal({ fk, app: "meeting-notes", kid, ctx, plaintext })).sealed;
      const two = ok(crypto.appSeal({ fk, app: "meeting-notes", kid, ctx, plaintext })).sealed;
      expect(one).not.toEqual(two);
      expect(ok(crypto.appOpen({ fk, app: "meeting-notes", kid, ctx, sealed: one })).plaintext).toEqual(plaintext);
      expect(ok(crypto.appOpen({ fk, app: "meeting-notes", kid, ctx, sealed: two })).plaintext).toEqual(plaintext);
      expect(crypto.appOpen({ fk, app: "other-app", kid, ctx, sealed: one })).toEqual({ ok: false, code: "wrong_item" });
      expect(crypto.appOpen({ fk, app: "meeting-notes", kid: new Uint8Array(16).fill(0x23), ctx, sealed: one })).toEqual({ ok: false, code: "key_mismatch" });
      expect(crypto.appOpen({ fk: new Uint8Array(32).fill(0x12), app: "meeting-notes", kid, ctx, sealed: one })).toEqual({ ok: false, code: "open_failed" });
      expect(crypto.appOpen({ fk, app: "meeting-notes", kid, ctx: { ...ctx, id: "bucket-2" }, sealed: one })).toEqual({ ok: false, code: "open_failed" });
      expect(crypto.appOpen({ fk, app: "meeting-notes", kid, ctx, sealed: one.slice(0, 10) })).toEqual({ ok: false, code: "malformed" });
      expect(crypto.appSeal({ fk: fk.slice(0, 31), app: "meeting-notes", kid, ctx, plaintext })).toEqual({ ok: false, code: "invalid_key" });
      expect(crypto.appSeal({ fk, app: "", kid, ctx, plaintext })).toEqual({ ok: false, code: "invalid_object" });
    });

    test("a lock opens its items' wraps and seals only for its own lock, key id and item, never as an app's seal, and its password wrap needs the Worker's answer", async () => {
      const crypto = SyloCrypto.instantiate(await fixtures.release(), { environment: "staging" });
      const made = ok(crypto.lockMake());
      expect(ok(crypto.lockPublic({ ls: made.ls })).lp).toEqual(made.lp);
      const account = new Uint8Array(32).fill(0x01);
      const ik = ok(crypto.lockItemKey()).ik;
      const item = "locked-file-1";
      const wrap = ok(crypto.lockItemWrap({ lp: made.lp, account, lock: made.lock, kid: made.kid, item, ik })).wrap;
      expect(wrap.length).toBe(80);
      expect(ok(crypto.lockItemUnwrap({ ls: made.ls, account, lock: made.lock, kid: made.kid, item, wrap })).ik).toEqual(ik);
      expect(crypto.lockItemUnwrap({ ls: made.ls, account, lock: made.lock, kid: made.kid, item: "another", wrap })).toEqual({
        ok: false,
        code: "open_failed",
      });
      expect(crypto.lockItemUnwrap({ ls: made.ls, account, lock: made.lock, kid: new Uint8Array(16), item, wrap })).toEqual({ ok: false, code: "open_failed" });
      const ctx = { use: "blob", scope: "files", id: "piece-1" };
      const plaintext = new TextEncoder().encode("passport scan");
      const sealed = ok(crypto.lockSeal({ ik, lock: made.lock, item, kid: made.kid, ctx, plaintext })).sealed;
      expect(ok(crypto.lockOpen({ ik, lock: made.lock, item, kid: made.kid, ctx, sealed })).plaintext).toEqual(plaintext);
      expect(crypto.lockOpen({ ik, lock: made.lock, item: "another", kid: made.kid, ctx, sealed })).toEqual({ ok: false, code: "wrong_item" });
      expect(crypto.lockOpen({ ik, lock: made.lock, item, kid: new Uint8Array(16), ctx, sealed })).toEqual({ ok: false, code: "key_mismatch" });
      expect(crypto.lockOpen({ ik, lock: made.lock, item, kid: made.kid, ctx: { ...ctx, id: "piece-2" }, sealed })).toEqual({ ok: false, code: "open_failed" });
      // The same key bytes under an app's seal: neither opens as the other.
      const appSealed = ok(crypto.appSeal({ fk: ik, app: "meeting-notes", kid: made.kid, ctx, plaintext })).sealed;
      expect(crypto.lockOpen({ ik, lock: made.lock, item, kid: made.kid, ctx, sealed: appSealed })).toEqual({ ok: false, code: "wrong_type" });
      expect(crypto.appOpen({ fk: ik, app: "meeting-notes", kid: made.kid, ctx, sealed })).toEqual({ ok: false, code: "wrong_type" });
      const one = ok(crypto.lockItemsDigest({ items: ["b", "a"] })).items;
      expect(ok(crypto.lockItemsDigest({ items: ["a", "b"] })).items).toEqual(one);
      expect(crypto.lockItemsDigest({ items: ["a", "a"] })).toEqual({ ok: false, code: "invalid_object" });
      const t = new Uint8Array(32).fill(0x31);
      const salt = ok(crypto.lockPasswordSalt()).salt;
      expect(crypto.lockPasswordHash({ password: "short", salt })).toEqual({ ok: false, code: "invalid_object" });
      const h = ok(crypto.lockPasswordHash({ password: "correct horse battery", salt })).h;
      const pw = ok(crypto.lockPasswordWrap({ ls: made.ls, t, h, account, lock: made.lock, kid: made.kid })).wrap;
      expect(ok(crypto.lockPasswordUnwrap({ t, h, account, lock: made.lock, kid: made.kid, wrap: pw })).ls).toEqual(made.ls);
      expect(crypto.lockPasswordUnwrap({ t: new Uint8Array(32).fill(0x32), h, account, lock: made.lock, kid: made.kid, wrap: pw })).toEqual({
        ok: false,
        code: "open_failed",
      });
    });

    test("a password request is answered only by a Worker holding the master secret, in a call that never gives out the answer's key", async () => {
      const crypto = SyloCrypto.instantiate(await fixtures.release(), { environment: "staging" });
      const worker = crypto.importKeyRelease(new Uint8Array(32).fill(0x61));
      const other = crypto.importKeyRelease(new Uint8Array(32).fill(0x62));
      expect(worker.lockPk).toHaveLength(32);
      expect(Array.from(worker.lockPk)).not.toEqual(Array.from(worker.recipientPk));
      const [account, lock, kid, h] = [new Uint8Array(32).fill(1), new Uint8Array(16).fill(2), new Uint8Array(16).fill(3), new Uint8Array(32).fill(4)];
      const request = ok(crypto.lockPasswordRequest({ workerPk: worker.lockPk, account, lock, kid, h, at: 1_700_000_000_000 }));
      expect(request.sealed).toHaveLength(120);
      expect(ok(worker.lockPwPeek({ account, lock, kid, request: request.sealed })).at).toBe(1_700_000_000_000);
      // An enrolment gives the verifier to keep and the answer; a try compares it, and gives the answer only for a match.
      const enrolled = ok(worker.lockPwEnrol({ account, lock, kid, request: request.sealed }));
      const t = ok(crypto.lockPasswordAnswerOpen({ reply: request.reply, account, lock, kid, answer: enrolled.answer })).t;
      const right = ok(worker.lockPwAttempt({ account, lock, kid, request: request.sealed, verifier: enrolled.verifier }));
      expect(right.matched).toBe(true);
      expect(ok(crypto.lockPasswordAnswerOpen({ reply: request.reply, account, lock, kid, answer: right.answer ?? new Uint8Array() })).t).toEqual(t);
      const wrong = ok(worker.lockPwAttempt({ account, lock, kid, request: request.sealed, verifier: new Uint8Array(32) }));
      expect(wrong.matched).toBe(false);
      expect(wrong.answer).toBeUndefined();
      // Another Worker's key opens nothing, and a request for another lock or account is refused.
      expect(other.lockPwAttempt({ account, lock, kid, request: request.sealed, verifier: enrolled.verifier })).toEqual({ ok: false, code: "open_failed" });
      expect(worker.lockPwAttempt({ account, lock: new Uint8Array(16).fill(9), kid, request: request.sealed, verifier: enrolled.verifier })).toEqual({
        ok: false,
        code: "open_failed",
      });
      expect(worker.lockPwAttempt({ account, lock, kid, request: request.sealed.slice(1), verifier: enrolled.verifier })).toEqual({
        ok: false,
        code: "invalid_object",
      });
      // A statement's members: a set names its request by its hash and a removal none.
      const bundle = new Uint8Array(32).fill(5);
      const device = new Uint8Array(16).fill(6);
      const base = { account, bundle, device, lock, kid, seq: 1, generation: 1, nbf: 1000, exp: 2000 };
      expect(ok(crypto.lockPwMembers({ ...base, op: "set", request: new Uint8Array(32).fill(7) })).members).toMatchObject({ op: "set", seq: 1 });
      expect(crypto.lockPwMembers({ ...base, op: "set" })).toEqual({ ok: false, code: "invalid_object" });
      expect(crypto.lockPwMembers({ ...base, op: "remove", request: new Uint8Array(32) })).toEqual({ ok: false, code: "invalid_object" });
      expect(ok(crypto.lockPwMembers({ ...base, op: "remove" })).members).toMatchObject({ op: "remove" });
    });

    test("an envelope's header decodes from its first bytes and its length as the whole envelope does, however large the envelope", async () => {
      const crypto = SyloCrypto.instantiate(await fixtures.release(), { environment: "staging" });
      const device = crypto.createDevDevice();
      const { chain } = ok(crypto.openChain({ heads: [ok(device.genesis({ at: T0, epochs: [{ scope: "core", epoch: 1, from: T0 }] })).head], pinned: null }));
      const ctx = { use: "record", scope: "core", kind: "message", id: "m1", version: 1 };
      const sealed = (size: number): Uint8Array => ok(chain.sealToCurrent({ scope: "core", ctx, plaintext: new Uint8Array(size), now: T0 + 1 })).envelope;
      const large = sealed(100_000);
      const whole = ok(crypto.decodeObject("envelope", large));
      const prefix = large.subarray(0, 4096);
      expect(crypto.decodeEnvelopeHeader(prefix, large.length)).toEqual({ ok: true, object: whole.object, headerLength: whole.headerLength });
      // A blob of 1024 whole 64 KiB chunks, which no call could carry: framed as rule 39 says, and refused with a bare tag after them.
      const blob = whole.headerLength + 1024 * 65_552;
      expect(crypto.decodeEnvelopeHeader(prefix, blob)).toEqual({ ok: true, object: whole.object, headerLength: whole.headerLength });
      expect(crypto.decodeEnvelopeHeader(prefix, blob + 16)).toEqual({ ok: false, code: "invalid_object" });
      // An envelope of 4096 bytes or fewer is given whole.
      const small = sealed(10);
      const smallWhole = ok(crypto.decodeObject("envelope", small));
      expect(crypto.decodeEnvelopeHeader(small, small.length)).toEqual({ ok: true, object: smallWhole.object, headerLength: smallWhole.headerLength });
      expect(() => crypto.decodeEnvelopeHeader(large.subarray(0, 4095), large.length)).toThrow(SyloCryptoError);
      expect(() => crypto.decodeEnvelopeHeader(small, small.length - 1)).toThrow(SyloCryptoError);
      expect(() => crypto.decodeEnvelopeHeader(small.subarray(1), small.length)).toThrow(SyloCryptoError);
    });

    test("dropping every object wipes the keys, and a dropped handle refuses", async () => {
      const crypto = SyloCrypto.instantiate(await fixtures.release(), { environment: "staging" });
      const key = crypto.importServiceKey(new Uint8Array(32).fill(7));
      key.publicKey();
      expect(isDropped(key)).toBe(false);
      crypto.dropAll();
      expect(isDropped(key)).toBe(true);
      expect(() => key.publicKey()).toThrow(SyloCryptoError);
      // dropAll dropped it already: dropping it again does nothing, and every other call still refuses.
      key.drop();
      expect(() => key.publicKey()).toThrow(SyloCryptoError);
      const again = crypto.importServiceKey(new Uint8Array(32).fill(7));
      expect(isDropped(again)).toBe(false);
      again.drop();
      expect(isDropped(again)).toBe(true);
      expect(() => again.publicKey()).toThrow(SyloCryptoError);
      again.drop();
    });

    test("two instances share no memory: one's handle names nothing in the other", async () => {
      const module = await fixtures.release();
      const first = SyloCrypto.instantiate(module, { environment: "staging" });
      const second = SyloCrypto.instantiate(module, { environment: "staging" });
      const key = first.importServiceKey(new Uint8Array(32).fill(9));
      const public1 = key.publicKey();
      second.dropAll();
      expect(key.publicKey()).toEqual(public1);
      first.dropAll();
      expect(() => key.publicKey()).toThrow(SyloCryptoError);
    });
  });
}
