// Checks that hold only where their tests reach: each environment the backend runs in, a second session key, header names in any case, one
// user's devices never another's, the lock that takes one of many geneses at once, nonces kept for their whole window, and the guard that
// keeps the core's test build out of the backend; and the core, made for the backend's deployment, replaced after a broken contract.
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { type CompiledModule, SyloCrypto, SyloCryptoError } from "@sylo/crypto";
import { isAcceptableEd25519Key } from "@sylo/protocol/api/session-token";
import { keySetFor } from "@sylo/protocol/keyrelease/key-set";
import { afterEach, describe, expect, it } from "vitest";
import { SessionTokens } from "../auth/tokens.ts";
import { type BackendDeps, createBackend } from "../backend.ts";
import { type Deployment, type Environment, refusedKeyVariables } from "../config.ts";
import type { Core, Pin } from "../core.ts";
import { loadCore, MAX_CALL_BYTES, wasmCore } from "../core-wasm.ts";
import { acceptNonce, NONCE_KEEP_MS, sweepNonces } from "../nonces.ts";
import { bearer, devSignIn, emailSignIn, json, newKeyPair, startBackend, type TestBackend } from "../test/backend.ts";
import { instance, realCore, releaseModule } from "../test/core.ts";
import { FakeCore, fakeHead } from "../test/fake-core.ts";
import { appWrite, deviceId, enroll, freshNonce, postHead } from "../test/fake-requests.ts";

const backends: TestBackend[] = [];
afterEach(async () => {
  await Promise.all(backends.splice(0).map((backend) => backend.close()));
});

async function backendWith(options: Parameters<typeof startBackend>[0] = {}): Promise<TestBackend> {
  const backend = await startBackend({ devNames: ["dev-a", "dev-b"], ...options });
  backends.push(backend);
  return backend;
}

const PHONE = deviceId(1);
const LAPTOP = deviceId(2);

// Production has no dev sign-in: its people sign in by email.
function signIn(backend: TestBackend, name: string) {
  return backend.deployment === "production" ? emailSignIn(backend, `${name}@example.com`) : devSignIn(backend, name);
}

describe.for<Deployment>(["staging", "production"])("a request proof on %s", (deployment) => {
  it("is checked against a digest naming this environment, and no other", async () => {
    const backend = await backendWith({ deployment });
    const user = await signIn(backend, "dev-a");
    await enroll(backend, user, [PHONE]);
    const put = json("PUT", `/v1/devices/${PHONE}`, { platform: "ios" });
    const elsewhere = await backend.send(appWrite({ ...backend, environment: "local" }, user.token, PHONE, put));
    expect(elsewhere.json).toEqual({ error: "proof_refused", detail: "wrong_request" });
    expect((await backend.send(appWrite(backend, user.token, PHONE, put))).status).toBe(200);
  });
});

describe("session tokens under two keys", () => {
  it("are checked with the key each names", async () => {
    const next = newKeyPair();
    const backend = await backendWith({ extraSessionKeys: new Map([["session-2", next.publicKey]]) });
    const user = await devSignIn(backend, "dev-a");
    const [, claims = ""] = user.token.split(".");
    const parsed = JSON.parse(Buffer.from(claims, "base64url").toString()) as Record<string, unknown>;
    const subject = {
      session: Buffer.from(String(parsed.sid), "base64url"),
      user: String(parsed.sub),
      account: null,
      dev: true,
      sessionExpires: Number(parsed.exp),
    };
    const signedByNext = new SessionTokens({ kid: "session-2", signingKey: next.privateKey, keys: new Map() }, "local").issue(subject, backend.clock.now);
    const devices = (token: string) => backend.send({ method: "GET", target: "/v1/devices", headers: [bearer(token)] });
    expect((await devices(signedByNext.backend)).status).toBe(200);
    const misnamed = new SessionTokens({ kid: "session-1", signingKey: next.privateKey, keys: new Map() }, "local").issue(subject, backend.clock.now);
    expect((await devices(misnamed.backend)).json).toEqual({ error: "unauthenticated" });
  });
});

describe("header names", () => {
  it("are taken in any case, as HTTP has them", async () => {
    const backend = await backendWith();
    const user = await devSignIn(backend, "dev-a");
    await enroll(backend, user, [PHONE]);
    const write = appWrite(backend, user.token, PHONE, json("PUT", `/v1/devices/${PHONE}`, { platform: "ios" }));
    const shouted = (write.headers ?? []).map(([name, value]): [string, string] => [name.toUpperCase(), value]);
    expect((await backend.send({ ...write, headers: shouted })).status).toBe(200);
  });
});

describe("one user's devices", () => {
  it("are listed and removed for that user alone", async () => {
    const backend = await backendWith();
    const a = await devSignIn(backend, "dev-a");
    const b = await devSignIn(backend, "dev-b");
    await enroll(backend, a, [PHONE], "a");
    await enroll(backend, b, [PHONE, LAPTOP], "b");
    expect((await backend.send(appWrite(backend, a.token, PHONE, json("PUT", `/v1/devices/${PHONE}`, { platform: "ios" })))).status).toBe(200);
    const list = (token: string) => backend.send({ method: "GET", target: "/v1/devices", headers: [bearer(token)] });
    expect((await list(b.token)).json).toEqual({ devices: [], logins: [] });
    expect((await backend.send(appWrite(backend, b.token, LAPTOP, { method: "DELETE", target: `/v1/devices/${PHONE}` }))).json).toEqual({});
    expect((await list(a.token)).json).toMatchObject({ devices: [{ device: PHONE, platform: "ios" }] });
  });
});

describe("geneses posted at once", () => {
  it("are taken one at a time under the user's lock: one stored, the rest head_conflict, none failing", async () => {
    const backend = await backendWith();
    const user = await devSignIn(backend, "dev-a");
    const answers = await Promise.all(
      ["1", "2", "3", "4", "5", "6", "7", "8"].map((salt) => postHead(backend, user.token, fakeHead({ seq: 0, devices: [PHONE], salt }))),
    );
    expect(answers.filter((answer) => answer.status === 200)).toHaveLength(1);
    expect(answers.filter((answer) => answer.json?.error === "head_conflict")).toHaveLength(7);
  });
});

describe("the user's row lock", () => {
  /**
   * Holds the user's row from another connection until `release` is called. FOR NO KEY UPDATE conflicts with the routes' FOR UPDATE, but not
   * with the key-share lock an insert's foreign key takes, so only the routes' own lock makes them wait.
   */
  async function holdRow(backend: TestBackend, userId: string) {
    const client = await backend.pool.connect();
    await client.query("BEGIN");
    await client.query("SELECT 1 FROM api.users WHERE id = $1 FOR NO KEY UPDATE", [userId]);
    return async () => {
      await client.query("COMMIT");
      client.release();
    };
  }

  /** Whether a promise is still pending after a while. */
  async function stillWaiting(promise: Promise<unknown>): Promise<boolean> {
    const waited = Symbol("waited");
    return (await Promise.race([promise, new Promise((resolve) => setTimeout(() => resolve(waited), 300))])) === waited;
  }

  it("is taken by a head post and a device registration, which wait while another holds it", async () => {
    const backend = await backendWith();
    const user = await devSignIn(backend, "dev-a");
    await enroll(backend, user, [PHONE]);
    const release = await holdRow(backend, user.user);
    const post = postHead(backend, user.token, fakeHead({ seq: 1, devices: [PHONE] }));
    const register = backend.send(appWrite(backend, user.token, PHONE, json("PUT", `/v1/devices/${PHONE}`, { platform: "ios" })));
    expect(await stillWaiting(post)).toBe(true);
    expect(await stillWaiting(register)).toBe(true);
    await release();
    expect((await post).status).toBe(200);
    expect((await register).status).toBe(200);
  });
});

describe("nonces", () => {
  it(`are kept ${NONCE_KEEP_MS} ms past their time, then swept, and not before`, async () => {
    const backend = await backendWith();
    const nonce = freshNonce();
    const at = backend.clock.now;
    expect(await acceptNonce(backend.pool, "proof", "user-1", nonce, at)).toBe(true);
    expect(await sweepNonces(backend.pool, at + NONCE_KEEP_MS)).toBe(0);
    expect(await acceptNonce(backend.pool, "proof", "user-1", nonce, at)).toBe(false);
    expect(await sweepNonces(backend.pool, at + NONCE_KEEP_MS + 1)).toBe(1);
    expect(NONCE_KEEP_MS).toBe(120_000);
  });
});

describe("an Ed25519 public key's check", () => {
  /** 32 bytes from hex written little-endian, as a key's y is. */
  const key = (hex: string): Uint8Array => Uint8Array.from(Buffer.from(hex, "hex"));
  const signed = (bytes: Uint8Array): Uint8Array => Uint8Array.from(bytes, (byte, index) => (index === 31 ? byte | 0x80 : byte));
  const small = (value: number): Uint8Array => Uint8Array.from({ length: 32 }, (_, index) => (index === 0 ? value : 0));
  // p - less: 0xed - less, thirty 0xff and 0x7f, little-endian.
  const pMinus = (less: number): Uint8Array => {
    const bytes = new Uint8Array(32).fill(0xff);
    bytes[0] = 0xed - less;
    bytes[31] = 0x7f;
    return bytes;
  };
  // y = 2 and y = 7 are no point of the curve: the protocol's check, which reads only the encoding, takes them; the core refuses them.
  const offCurve = [small(2), small(7)];

  it("in the core refuses everything the protocol's check refuses, and more: points that aren't on the curve", async () => {
    const core = await realCore();
    // biome-ignore lint/security/noSecrets: public points of order 8 on the curve, no secrets.
    const order8 = ["26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05", "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a"];
    const edges = [
      ...[0, 1, 3].map(small),
      ...[1, 2, 3].map(pMinus),
      ...[0, -1, -18].map(pMinus),
      ...offCurve,
      ...order8.map(key),
      ...Array.from({ length: 8 }, () => newKeyPair().publicKey),
    ];
    const random = Array.from({ length: 4_000 }, () => crypto.getRandomValues(new Uint8Array(32)));
    const keys = [...edges, ...edges.map(signed), ...random, new Uint8Array(31), new Uint8Array(33)];
    const coreOnly = keys.filter((candidate) => core.checkPublicKey(candidate) && !isAcceptableEd25519Key(candidate));
    expect(coreOnly).toEqual([]);
    for (const point of [...offCurve, ...offCurve.map(signed)]) {
      expect([isAcceptableEd25519Key(point), core.checkPublicKey(point)]).toEqual([true, false]);
    }
    expect(keys.filter((candidate) => core.checkPublicKey(candidate)).length).toBeGreaterThan(1_500);
  });

  it("is made again by the core at start, which names each variable holding a key it refuses: one off the curve, which the reading took", async () => {
    const core = await realCore();
    const good = newKeyPair().publicKey;
    const config = (service: Uint8Array, dev: Uint8Array | undefined) => ({
      serviceKeys: new Map([["edge-1", service]]),
      sessionTokens: { kid: "session-1", signingKey: newKeyPair().privateKey, keys: new Map([["session-1", good]]) },
      devSignInKeys: dev === undefined ? undefined : new Map([["dev-a", dev]]),
    });
    const check = (candidate: Uint8Array) => core.checkPublicKey(candidate);
    expect(refusedKeyVariables(config(good, undefined), check)).toEqual([]);
    expect(refusedKeyVariables(config(small(2), good), check)).toEqual(["SERVICE_KEYS"]);
    expect(refusedKeyVariables(config(good, signed(small(7))), check)).toEqual(["DEV_SIGN_IN_KEYS"]);
    const keyrelease = { keyreleaseServiceKeys: new Map([["keyrelease-1", small(2)]]) };
    expect(refusedKeyVariables({ ...config(good, undefined), ...keyrelease }, check)).toEqual(["KEYRELEASE_SERVICE_KEYS"]);
    const set = { env: "local" as const, generations: [{ generation: 1, sign: small(2), recipient: good, kem: 32 as const }] };
    expect(refusedKeyVariables({ ...config(good, undefined), keyreleaseKeySet: set }, check)).toEqual(["KEYRELEASE_KEY_SET"]);
    // The sets every build carries pass it: a refused signing key would stop that environment's backend at start.
    for (const env of ["staging", "production"] as const) {
      const builtIn = keySetFor(env);
      expect(builtIn?.env, env).toBe(env);
      expect(refusedKeyVariables({ ...config(good, undefined), keyreleaseKeySet: builtIn }, check), env).toEqual([]);
    }
  });
});

describe("the backend's core", () => {
  const file = new URL("dist/wasm/sylo_crypto_vectors.wasm", import.meta.resolve("@sylo/crypto/package.json"));
  // biome-ignore lint/style/noProcessEnv: one switch prepush sets for its test run; no Config reaches a test file.
  const fromPrepush = process.env.PREPUSH_TESTS === "1";
  it.skipIf(fromPrepush && !existsSync(file))("is never the test build, whose test-only inputs it refuses to run", async () => {
    // The test build isn't among the package's exports: only vector tests load it, by path, and only they may let it in.
    const wasm = Reflect.get(globalThis, "WebAssembly") as { compile(bytes: Uint8Array): Promise<CompiledModule> };
    const testBuild = SyloCrypto.instantiate(await wasm.compile(await readFile(file)), { environment: "local", allowTestInputs: true });
    expect(() => wasmCore(testBuild)).toThrow("test build");
    const release = await instance("local");
    expect(() => wasmCore(release)).not.toThrow();
  });

  it("is made for the environment the backend checks under, or the backend doesn't start", async () => {
    const deps = (environment: Environment, core: Core) => ({ config: { environment }, core }) as unknown as BackendDeps;
    expect(() => createBackend(deps("production", new FakeCore("local")))).toThrow("another environment");
    expect(() => createBackend(deps("production", new FakeCore("staging")))).toThrow("another environment");
    expect((await realCore("production")).environment).toBe("production");
    expect((await loadCore({ environment: "staging", standalone: undefined })).environment).toBe("staging");
  });

  it("is never one made for an environment the core knows but the backend doesn't run in", async () => {
    const preview = SyloCrypto.instantiate(await releaseModule(), { environment: "preview", maxCallBytes: MAX_CALL_BYTES });
    expect(() => wasmCore(preview)).toThrow("doesn't run in");
  });

  it("refuses half a pin as a broken contract, never taking it for an account-only one", async () => {
    const core = await realCore();
    const half = { account: new Uint8Array(32), seq: 0 } as unknown as Pin;
    await expect(core.verifyBundle([new Uint8Array(1)], half)).rejects.toThrow("but not both");
  });

  it("is replaced after a broken contract, and the chains the old instance held die with it, never taking the new one down", async () => {
    const crypto = await instance("local");
    const core = wasmCore(crypto);
    const device = crypto.createDevDevice();
    const epochs = [{ scope: "core", epoch: 1, from: 0 }];
    const made = device.genesis({ at: 0, epochs });
    if (!made.ok) {
      throw new Error("no genesis");
    }
    const held = await core.openChain([made.head], null);
    if (!held.ok) {
      throw new Error("the core refused its own genesis");
    }
    expect(held.chain.alive).toBe(true);
    // A call past the instance's cap is a broken contract: the core throws, and the adapter replaces the instance it threw from.
    expect(() => core.decodeBundleHead(new Uint8Array(MAX_CALL_BYTES + 1))).toThrow(SyloCryptoError);
    expect(() => crypto.decodeObject("bundle", made.head)).toThrow(SyloCryptoError);
    expect(held.chain.alive).toBe(false);
    expect(() => held.chain.extend(made.head)).toThrow("replaced");
    expect(() => held.chain.extend(made.head)).not.toThrow(SyloCryptoError);
    held.chain.drop();
    // The new instance works, and a chain opened on it lives.
    const again = await core.openChain([made.head], null);
    expect(again.ok && again.chain.alive).toBe(true);
    expect(await core.verifyBundle([made.head], null)).toMatchObject({ ok: true, seq: 0 });
  });
});
