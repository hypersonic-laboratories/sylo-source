// The specs' cases the backend runs through the crypto core, against its real code: every service request signature through rule 15 as the
// backend checks it, nonce store included, in memory and over Node's HTTP where HTTP can carry the case; every bundle head decoded; every chain
// a verifier with no pin checks, posted head by head to `post_bundle_head`, and every other chain through the adapter's pinned open; request
// proofs through the pipeline's own check against the chain as stored; request digests through the adapter, from the body's SHA-256; every
// envelope decoded whole and as a blob streams in, from its first bytes and its length; and the checks the backend makes of intents (in the
// reader role), activation requests and cancel statements (against the chain it stores), and the Unlock Log's entry hashes.
import { readFileSync } from "node:fs";
import { createServer, request as httpRequest, type Server } from "node:http";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import coverage from "@sylo/vectors/coverage.json" with { type: "json" };
import { claimedCases, parseVectorFile, type VectorCase, VectorFields, type VectorValue, vectorFilePaths } from "@sylo/vectors/vectors";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { ENVIRONMENTS, type Environment } from "../config.ts";
import type { Core, Pin } from "../core.ts";
import { bearer, devSignIn, emailSignIn, startBackend, type TestBackend } from "../test/backend.ts";
import { realCore } from "../test/core.ts";
import { sha256Of } from "../test/fake-requests.ts";
import { headerValues, heldBody, readBody } from "./answers.ts";
import { postCancel } from "./cancels.ts";
import { ChainCache } from "./chains.ts";
import { checkProofOf, type RouteContext, type Signed, verifyService } from "./pipeline.ts";
import { putScopeWrap } from "./scope-wraps.ts";

const repoRoot = new URL("../../../../", import.meta.url);
const read = (spec: string) =>
  parseVectorFile(
    vectorFilePaths(spec, 1).map((path) => readFileSync(new URL(path, repoRoot), "utf8")),
    spec,
    1,
  );
const api = read("backend-api");
const objects = read("crypto-objects");
/** This runner's name in packages/vectors/coverage.json. */
const RUNNER = "backend's crypto core (apps/api)";
const has = (fields: VectorFields, name: string): boolean => fields.names().includes(name);

/** Every service request case; every bundle head decoded, as the backend decodes each head it's given; every chain; every proof that needs no
 * presence key; every request digest. */
function runs(vector: VectorCase): boolean {
  const { inputs } = vector;
  // A case of a verifier with no clock, to which a web entry's keys are never known (crypto objects rule 251): the backend always reads its own.
  if (vector.id.endsWith("-no-clock")) {
    return false;
  }
  switch (vector.operation) {
    case "verify_request":
    case "request_digest":
    case "verify_bundle":
    case "verify_activation_request":
    case "log_hash":
      return true;
    case "decode_object":
      return inputs.text("type") === "bundle" || inputs.text("type") === "envelope";
    case "verify_request_proof":
      return !inputs.boolean("presence");
    case "verify_intent":
      return inputs.text("as") === "reader";
    // An object that kept a pin checks a statement against the heads sent with it; the backend checks against the chain it stores.
    case "verify_cancel":
      return !has(inputs, "pinned");
    default:
      return false;
  }
}

const ran = { api: api.cases.filter(runs), objects: objects.cases.filter(runs) };
const byOperation = (operation: string) => [...ran.api, ...ran.objects].filter((vector) => vector.operation === operation);

let core: Core;
let productionCore: Core;
let backend: TestBackend;
let production: TestBackend;
// A core for each environment: its instance's environment is the one every signature and digest it checks names.
const cores = new Map<Environment, Core>();

beforeAll(async () => {
  core = await realCore();
  productionCore = await realCore("production");
  cores.set("local", core);
  cores.set("production", productionCore);
  for (const environment of ENVIRONMENTS.filter((name) => !cores.has(name))) {
    cores.set(environment, await realCore(environment));
  }
  backend = await startBackend({ core });
  // Production has no dev sign-in, so each chain case on it signs in by email, from one source to one mailbox: more cases than an hour's codes.
  production = await startBackend({ core: productionCore, deployment: "production", codeSends: "raised" });
});

function coreFor(name: string): Core {
  const found = ENVIRONMENTS.find((environment) => environment === name);
  const named = found === undefined ? undefined : cores.get(found);
  if (named === undefined) {
    throw new Error("a case for an environment the backend doesn't know");
  }
  return named;
}

/** A case's pin: its account, and its `seq` and `head` when it has them. */
function pinOf(inputs: VectorFields): Pin | null {
  if (!has(inputs, "pinned")) {
    return null;
  }
  const pinned = inputs.object("pinned");
  const account = pinned.bytes("account");
  return has(pinned, "seq") ? { account, seq: pinned.integer("seq"), head: pinned.bytes("head") } : { account };
}
afterAll(async () => {
  await backend.close();
  await production.close();
});

/** A vector's value, or a decoded one, as plain data: objects for fields and maps, arrays, and the rest as they are. */
function plain(value: VectorValue | Readonly<Record<string, unknown>>): unknown {
  if (value instanceof VectorFields) {
    return Object.fromEntries(value.names().map((name) => [name, plain(value.get(name))]));
  }
  if (Array.isArray(value)) {
    return value.map((item: VectorValue) => plain(item));
  }
  if (typeof value === "object" && value !== null && !(value instanceof Uint8Array)) {
    return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, plain(item as VectorValue)]));
  }
  return value;
}

function bytesList(values: readonly VectorValue[]): Uint8Array[] {
  return values.map((value) => {
    if (!(value instanceof Uint8Array)) {
      throw new Error("expected bytes");
    }
    return value;
  });
}

describe("rule 15 through the core and the nonce store", () => {
  /** What one case gives the backend's rule 15: its environment, keys and clock. */
  let current: Pick<Signed, "now"> & { readonly env: Environment; readonly keys: ReadonlyMap<string, Uint8Array> };
  let server: Server;
  let port = 0;

  /** A case's request, with its body's bytes: hashed here in memory, and as it streams in over HTTP. */
  type Sent = Omit<Signed, "now" | "bodyDigest"> & { readonly body: Uint8Array };

  function verify(request: Omit<Signed, "now">) {
    const config = { deployment: current.env, serviceKeys: current.keys };
    return verifyService({ core: coreFor(current.env), pool: backend.pool, config }, { ...request, now: current.now });
  }

  // Node's own HTTP server, reading the request as the backend does: its header reader and its target as the request line carried it.
  beforeAll(async () => {
    server = createServer((incoming, outgoing) => {
      void readBody(incoming, 1_048_576, "digest").then(async (body) => {
        const verified = await verify({
          method: incoming.method ?? "",
          target: incoming.url ?? "",
          headers: headerValues(incoming),
          bodyDigest: body === "too_large" ? new Uint8Array() : body.digest,
        });
        const json =
          "code" in verified
            ? verified
            : { key: verified.key, account: encodeBase64url(verified.account), intent: verified.intent === null ? null : encodeBase64url(verified.intent) };
        outgoing.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(json));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    port = typeof address === "object" && address !== null ? address.port : 0;
  });
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

  function overHttp(request: Sent): Promise<unknown> {
    const raw = ["host", `127.0.0.1:${port}`, ...[...request.headers].flatMap(([name, values]) => values.flatMap((value) => [name, value]))];
    return new Promise((resolve, reject) => {
      const outgoing = httpRequest({ host: "127.0.0.1", port, method: request.method, path: request.target, headers: raw, agent: false }, (response) => {
        let text = "";
        response.on("data", (chunk: Buffer) => {
          text += chunk.toString();
        });
        response.on("end", () => resolve(JSON.parse(text)));
      });
      outgoing.on("error", reject);
      outgoing.end(Buffer.from(request.body));
    });
  }

  // HTTP/1.1 can carry a header value of printable ASCII, empty included; a trailing newline it can't.
  const carried = (request: Sent) => [...request.headers.values()].flat().every((value) => /^[\x20-\x7e]*$/.test(value));

  test.for(byOperation("verify_request"))("$id", async (vector) => {
    const { inputs } = vector;
    const env = ENVIRONMENTS.find((environment) => environment === inputs.text("env"));
    if (env === undefined) {
      throw new Error("a case for an environment the backend doesn't know");
    }
    const keys = inputs.object("keys");
    current = { env, keys: new Map(keys.names().map((name) => [name, keys.bytes(name)])), now: inputs.integer("now") };
    const headers = inputs.object("headers");
    const request: Sent = {
      method: inputs.text("method"),
      target: inputs.text("target"),
      headers: new Map(headers.names().map((name) => [name, headers.array(name).map(String)])),
      body: inputs.bytes("body"),
    };
    // The nonces the backend's shared store already holds: base64url, as Sylo-Nonce carries them.
    const seen = async () => {
      await backend.pool.query("DELETE FROM api.nonces");
      for (const nonce of inputs.array("seen").map((text) => decodeBase64url(String(text)))) {
        await backend.pool.query("INSERT INTO api.nonces (kind, owner, nonce, expires) VALUES ('service', '', $1, $2)", [
          nonce,
          inputs.integer("now") + 120_000,
        ]);
      }
    };
    await seen();
    const { body, ...signed } = request;
    const verified = await verify({ ...signed, bodyDigest: heldBody(body, "digest").digest });
    if ("error" in vector) {
      expect(verified).toEqual({ code: vector.error });
    } else {
      const intent = vector.expected.get("intent");
      expect(verified).toEqual({
        key: vector.expected.text("key"),
        account: decodeBase64url(vector.expected.text("account")),
        intent: intent === null ? null : decodeBase64url(String(intent)),
      });
    }
    if (carried(request)) {
      await seen();
      const sent = await overHttp(request);
      const asJson =
        "code" in verified
          ? verified
          : { key: verified.key, account: encodeBase64url(verified.account), intent: verified.intent === null ? null : encodeBase64url(verified.intent) };
      expect(sent).toEqual(asJson);
    }
  });
});

describe("bundle heads decoded by the backend's adapter", () => {
  test.for(byOperation("decode_object").filter((vector) => vector.inputs.text("type") === "bundle"))("$id", (vector) => {
    // `pad` zero bytes after the bytes given, as the core's own runner reads a case at the size limit.
    const pad = vector.inputs.names().includes("pad") ? vector.inputs.integer("pad") : 0;
    const given = vector.inputs.bytes("bytes");
    const bytes = new Uint8Array(given.length + pad);
    bytes.set(given);
    const decoded = core.decodeBundleHead(bytes);
    if ("error" in vector) {
      expect(decoded).toEqual({ ok: false, code: vector.error });
      return;
    }
    const object = vector.expected.object("object");
    const devices = object.array("devices").map((device) => {
      if (!(device instanceof VectorFields)) {
        throw new Error("a device entry that isn't an object");
      }
      return device.bytes("id");
    });
    // The web entries (crypto objects rule 246): their ids, which a request proof that adds a device or connects a browser may not come from (rules 32
    // and 250); their `until`, which rule 22's step 5 holds to the backend's clock; and their recipient's KEM and key id, which a scope wrap is sealed to
    // (rule 149).
    const web = object.array("devices").flatMap((device) => {
      if (!(device instanceof VectorFields) || !device.names().includes("web")) {
        return [];
      }
      const recipient = device.object("recipient");
      return [
        {
          id: device.bytes("id"),
          until: device.integer("until"),
          recipient: { kem: recipient.integer("kem"), kid: core.keyId(recipient.integer("kem"), recipient.bytes("pk")) },
        },
      ];
    });
    // The scope and epoch of each epoch entry, which a scope wrap may name (rule 149).
    const epochs = object.array("scopes").map((entry) => {
      if (!(entry instanceof VectorFields)) {
        throw new Error("an epoch entry that isn't an object");
      }
      return { scope: entry.text("scope"), epoch: entry.integer("epoch") };
    });
    const seq = object.integer("seq");
    // What a root key rotation reads (rules 196 to 200): the head before, the wrap named, whether `recovery` or `!rotate` is carried, and
    // one label for each known key (crypto objects rule 58), which the reserved space counts.
    const names = object.names();
    const ext = names.includes("ext") ? object.object("ext").names() : [];
    const keys = object.array("devices").flatMap((device) => {
      if (!(device instanceof VectorFields)) {
        return [];
      }
      return device.array("keys").flatMap((key) => {
        if (!(key instanceof VectorFields)) {
          return [];
        }
        const alg = key.text("alg");
        const role = key.text("role");
        const known = (alg === "es256" && ["background", "biometric", "passcode"].includes(role)) || (alg === "webauthn-es256" && role === "passkey");
        return known ? [`${alg}:${encodeBase64url(key.bytes("pk"))}`] : [];
      });
    });
    expect(decoded).toEqual({
      ok: true,
      seq,
      devices,
      identity: seq === 0 ? object.bytes("identity") : null,
      web,
      epochs,
      prev: names.includes("prev") ? object.bytes("prev") : null,
      wrap: names.includes("wrap") ? object.bytes("wrap") : null,
      recovery: ext.includes("recovery"),
      signers: ext.includes("signers"),
      change: ext.includes("change"),
      rotation: ext.includes("!rotate"),
      keys,
    });
  });
});

// Chains with a trusted signer whose plain heads pass the reserved space (rule 200): more than 240 distinct scopes or known keys, or a
// 16th device. A verifier takes them up to the full caps, as each vector says; the backend refuses the plain head `quota_exceeded`.
const RESERVED = new Set([
  "chain-bound-scopes-256",
  "chain-bound-scopes-257",
  "chain-order-dev-before-too-large",
  "chain-bound-keys-256",
  "chain-bound-keys-257",
]);

describe("chains posted to the backend, head by head", () => {
  async function clear(target: TestBackend): Promise<void> {
    await target.pool.query("TRUNCATE api.users, api.bundle_heads, api.devices, api.sessions, api.email_codes CASCADE");
  }

  // Signed in naming the genesis's identity, as the device that made it would: by email on production, which has no dev sign-in.
  function signInFor(target: TestBackend, heads: readonly Uint8Array[]) {
    const genesis = heads[0] === undefined ? undefined : core.decodeBundleHead(heads[0]);
    const identity = genesis?.ok === true ? genesis.identity : null;
    return target === production ? emailSignIn(target, "chain@example.com", { identity }) : devSignIn(target, "dev-test", { identity });
  }

  // The chain itself is as the vector says, by the backend's own verifier; the backend stops at the plain head that passes the reserve.
  async function reserved(vector: VectorCase, heads: readonly Uint8Array[], answers: readonly { readonly status: number; readonly json: unknown }[]) {
    const verified = await (vector.inputs.boolean("production") ? productionCore : core).verifyBundle(heads, null);
    expect(verified.ok ? "accepted" : verified.code).toBe("error" in vector ? vector.error : "accepted");
    expect(answers.at(-1)?.json).toEqual({ error: "quota_exceeded" });
    expect(answers.slice(0, -1).every((answer) => answer.status === 200)).toBe(true);
  }

  const posted = byOperation("verify_bundle").filter((vector) => pinOf(vector.inputs) === null && vector.inputs.array("heads").length > 0);
  test.for(posted)("$id", async (vector) => {
    const { inputs } = vector;
    const target = inputs.boolean("production") ? production : backend;
    await clear(target);
    const heads = bytesList(inputs.array("heads"));
    const user = await signInFor(target, heads);
    const answers: { readonly status: number; readonly json: Record<string, unknown> | undefined }[] = [];
    for (const head of heads) {
      const answer = await target.send({
        method: "POST",
        target: "/v1/bundle",
        headers: [bearer(user.token)],
        body: JSON.stringify({ head: encodeBase64url(head) }),
      });
      answers.push(answer);
      if (answer.status !== 200) {
        break;
      }
    }
    if (RESERVED.has(vector.id)) {
      await reserved(vector, heads, answers);
    } else if ("error" in vector) {
      expect(answers.at(-1)?.json).toEqual({ error: "bundle_refused", detail: vector.error });
      expect(answers.slice(0, -1).every((answer) => answer.status === 200)).toBe(true);
    } else {
      expect(answers.map((answer) => answer.status)).toEqual(heads.map(() => 200));
      expect(answers.at(-1)?.json).toEqual({ seq: vector.expected.integer("seq"), id: encodeBase64url(vector.expected.bytes("head")) });
      const { rows } = await target.pool.query("SELECT account FROM api.users WHERE id = $1", [user.user]);
      expect(new Uint8Array(rows[0]?.account)).toEqual(vector.expected.bytes("account"));
    }
  });
});

// A verifier's pin, or no head at all, the backend never meets on its own route: these go through the adapter's open, head by head with the
// pin checked once the chain is whole, which must answer as the core's one call does.
describe("chains through the adapter's pinned open", () => {
  const opened = byOperation("verify_bundle").filter((vector) => pinOf(vector.inputs) !== null || vector.inputs.array("heads").length === 0);
  test.for(opened)("$id", async (vector) => {
    const { inputs } = vector;
    const verifier = inputs.boolean("production") ? productionCore : core;
    const verified = await verifier.verifyBundle(bytesList(inputs.array("heads")), pinOf(inputs));
    if ("error" in vector) {
      expect(verified).toEqual({ ok: false, code: vector.error });
    } else {
      const { expected } = vector;
      expect(verified).toEqual({ ok: true, account: expected.bytes("account"), seq: expected.integer("seq"), head: expected.bytes("head") });
    }
  });
});

describe("a genesis alone, pinned", () => {
  test("opens in one call with its pin: another account's is refused, its own taken", async () => {
    const pinned = objects.cases.find((vector) => vector.id === "chain-pinned");
    const genesis = bytesList(pinned?.inputs.array("heads") ?? []).slice(0, 1);
    const own = await core.verifyBundle(genesis, null);
    if (!own.ok) {
      throw new Error("the vectors' genesis doesn't verify");
    }
    expect(await core.verifyBundle(genesis, { account: own.account })).toMatchObject({ ok: true, seq: 0 });
    expect(await core.verifyBundle(genesis, { account: new Uint8Array(32).fill(7) })).toEqual({ ok: false, code: "wrong_account" });
    expect(await core.openChain(genesis, { account: own.account, seq: 0, head: new Uint8Array(32).fill(7) })).toEqual({ ok: false, code: "bundle_fork" });
  });
});

describe("a core made for production", () => {
  const caseOf = (id: string): VectorCase => {
    const found = objects.cases.find((vector) => vector.id === id);
    if (found === undefined) {
      throw new Error(`no case ${id}`);
    }
    return found;
  };

  test("refuses a dev device on every chain path, where another deployment's core takes it", async () => {
    // A genesis no dev device signed, then a head that lists one.
    const heads = bytesList(caseOf("chain-dev-later-production").inputs.array("heads"));
    expect(await productionCore.verifyBundle(heads, null)).toEqual({ ok: false, code: "dev_device" });
    expect(await core.verifyBundle(heads, null)).toMatchObject({ ok: true, seq: 1 });
    const opened = await productionCore.openChain(heads.slice(0, 1), null);
    if (!opened.ok) {
      throw new Error("production refused a genesis no dev device signed");
    }
    expect(opened.chain.extend(heads[1] ?? new Uint8Array())).toEqual({ ok: false, code: "dev_device" });
    expect(opened.chain.seq).toBe(0);
    opened.chain.drop();
    const proven = caseOf("verify-request-dev-production").inputs;
    const proofOn = (on: Core) => on.verifyRequestProof(bytesList(proven.array("heads")), null, proven.bytes("proof"), proven.bytes("request"));
    expect(await proofOn(productionCore)).toEqual({ ok: false, code: "dev_device" });
    expect(await proofOn(core)).not.toMatchObject({ code: "dev_device" });
  });
});

describe("request proofs through the pipeline's own check, and request digests through the adapter", () => {
  /**
   * A user whose stored chain is `heads`, written as the backend writes heads, with the account its genesis gives. Where the chain doesn't
   * verify, stand-ins take the ids and the account; the check then opens it from the database, and the chain's refusal comes before the pin's.
   */
  async function storedChain(target: TestBackend, heads: readonly Uint8Array[], verifier: Core) {
    await target.pool.query("TRUNCATE api.users, api.bundle_heads, api.devices, api.sessions, api.email_codes, api.nonces CASCADE");
    const userId = encodeBase64url(crypto.getRandomValues(new Uint8Array(16)));
    const ids: Uint8Array[] = [];
    let account: Uint8Array = new Uint8Array(32).fill(255);
    for (const seq of heads.keys()) {
      const prefix = await verifier.verifyBundle(heads.slice(0, seq + 1), null);
      ids.push(prefix.ok ? prefix.head : new Uint8Array(32).fill(seq + 1));
      account = seq === 0 && prefix.ok ? prefix.account : account;
    }
    await target.pool.query("INSERT INTO api.users (id, dev_name, created, account) VALUES ($1, $1, 0, $2)", [userId, account]);
    for (const [seq, head] of heads.entries()) {
      await target.pool.query("INSERT INTO api.bundle_heads (user_id, seq, id, head, stored) VALUES ($1, $2, $3, $4, 0)", [userId, seq, ids[seq], head]);
    }
    return { id: userId, account };
  }

  // Through the pipeline's own proof check, against the case's chain stored for a user as the backend stores one, on the backend whose
  // verifier the case names.
  test.for(byOperation("verify_request_proof"))("$id", async (vector) => {
    const { inputs } = vector;
    const target = inputs.boolean("production") ? production : backend;
    const verifier = target === production ? productionCore : core;
    const heads = bytesList(inputs.array("heads"));
    const user = await storedChain(target, heads, verifier);
    const chains = new ChainCache(verifier);
    // The proof's own time, so the check of its time, made before the chain is read, passes and the chain's answer is the one compared.
    const form = verifier.decodeRequestProof(inputs.bytes("proof"));
    const now = form.ok ? form.at : 0;
    const deps = { chains, pool: target.pool, core: verifier };
    const checked = await checkProofOf(deps, user, { proof: inputs.bytes("proof"), digest: inputs.bytes("request"), now });
    if ("error" in vector) {
      expect("answer" in checked && checked.answer.body).toEqual({ error: "proof_refused", detail: vector.error });
    } else {
      const { expected } = vector;
      expect("proof" in checked && checked.proof).toEqual({
        ok: true,
        device: expected.bytes("device"),
        role: expected.text("role"),
        at: expected.integer("at"),
        nonce: expected.bytes("nonce"),
      });
    }
  });

  const objectCase = (id: string): VectorCase => {
    const found = objects.cases.find((vector) => vector.id === id);
    if (found === undefined) {
      throw new Error(`no case ${id}`);
    }
    return found;
  };

  // The runner above sets the clock to the proof's own time, which is also what a backend that checked at the client's time would read, so
  // nothing there tells the two apart. A web entry's key is known only before its `until` (crypto objects rule 251) at the backend's clock.
  test("checks a web entry's proof at the backend's clock, never at the time the proof says", async () => {
    const { inputs } = objectCase("verify-request-proof-web-last-moment");
    const heads = bytesList(inputs.array("heads"));
    const user = await storedChain(backend, heads, core);
    const form = core.decodeRequestProof(inputs.bytes("proof"));
    if (!form.ok) {
      throw new Error("the case's proof doesn't decode");
    }
    // A second after the proof was made, which is 1 ms before the entry's `until` plus a second, and well inside the proof's skew.
    const deps = { chains: new ChainCache(core), pool: backend.pool, core };
    const late = await checkProofOf(deps, user, { proof: inputs.bytes("proof"), digest: inputs.bytes("request"), now: form.at + 1000 });
    expect("answer" in late && late.answer.body).toEqual({ error: "proof_refused", detail: "unknown_key" });
  });

  // The cancel route reads its own clock for the same reason. The runner above calls the chain directly, with the case's `now`.
  test("a web entry's key signing a cancel is refused for its role, which takes the backend's clock to find the key", async () => {
    const { inputs } = objectCase("verify-cancel-web-routine");
    const user = await storedChain(backend, bytesList(inputs.array("heads")), core);
    const context = { user, body: { cancel: inputs.bytes("cancel") }, now: inputs.integer("now") } as unknown as RouteContext;
    const answer = await postCancel(backend.pool, new ChainCache(core))(context);
    expect(answer.body).toEqual({ error: "cancel_refused", detail: "wrong_key_role" });
  });

  // A web device's retire (crypto objects rule 258) through the backend's own route, on the real core and the cases' chains: recorded for good as the
  // device's, with the core's refusals passed on as `cancel_refused` (rule 150).
  test.for([
    "verify-cancel-device",
    "verify-cancel-device-past-until",
    "verify-cancel-device-passkey",
    "verify-cancel-device-other",
    "verify-cancel-device-full-device",
  ])("%s, through post_cancel", async (id) => {
    const vector = objectCase(id);
    const { inputs } = vector;
    const user = await storedChain(production, bytesList(inputs.array("heads")), productionCore);
    const context = { user, body: { cancel: inputs.bytes("cancel") }, now: inputs.integer("now") } as unknown as RouteContext;
    const answer = await postCancel(production.pool, new ChainCache(productionCore))(context);
    const retired = await production.pool.query("SELECT device FROM api.retired_devices WHERE user_id = $1", [user.id]);
    if ("error" in vector) {
      expect(answer.body).toEqual({ error: "cancel_refused", detail: vector.error });
      expect(retired.rows).toEqual([]);
    } else {
      expect(answer.body).toEqual({ device: encodeBase64url(vector.expected.bytes("device")), recorded: true });
      expect(retired.rows).toEqual([{ device: Buffer.from(vector.expected.bytes("device")) }]);
    }
  });

  // A scope wrap (crypto objects rule 256) put through the backend's own route, on the real core and the cases' real chain with a real web entry and a
  // real wrap: the backend checks what it can without a key, the place, the context and the recipient the head lists, and stores a wrap whose secret only
  // the device can tell is planted (rule 149).
  const wraps: Readonly<Record<string, unknown>> = {
    "open-scope-wrap-vault": {},
    "open-scope-wrap-planted": {},
    "open-scope-wrap-two-keys": {},
    // The scope the key inside names is not the context's: only the device that opens the wrap can tell.
    "open-scope-wrap-other-scope": {},
    "open-scope-wrap-other-device": { error: "wrong_context" },
    "open-scope-wrap-other-recipient": { error: "wrong_recipient" },
    "open-scope-wrap-workspace": { error: "invalid_request" },
    "open-scope-wrap-epoch-unlisted": { error: "invalid_request" },
  };
  test.for(Object.entries(wraps))("%s, through put_scope_wrap", async ([id, answer]) => {
    const { inputs } = objectCase(id);
    const user = await storedChain(production, bytesList(inputs.array("heads")), productionCore);
    const context = {
      user,
      params: { device: encodeBase64url(inputs.bytes("device")), scope: inputs.text("scope"), epoch: inputs.integer("epoch") },
      body: { envelope: inputs.bytes("envelope") },
      now: 1,
    } as unknown as RouteContext;
    const put = await putScopeWrap(production.pool, productionCore)(context);
    expect(put.body).toEqual(answer);
    const kept = await production.pool.query("SELECT count(*)::int AS n FROM api.scope_wraps WHERE user_id = $1", [user.id]);
    expect(kept.rows).toEqual([{ n: Object.keys(answer as object).length === 0 ? 1 : 0 }]);
  });

  test.for(byOperation("request_digest"))("$id", (vector) => {
    const { inputs } = vector;
    if ("error" in vector) {
      throw new Error("request_digest never fails");
    }
    const request = { method: inputs.text("method"), target: inputs.text("target"), bodyDigest: sha256Of(inputs.bytes("body")) };
    const digest = coreFor(inputs.text("environment")).requestDigest(request);
    expect(digest).toEqual(vector.expected.bytes("request"));
  });
});

describe("envelopes decoded by the backend's adapter, whole and as a blob streams in", () => {
  // The bytes of the case, with `pad` zero bytes after them, as the core's own runner reads a case past the size it writes out.
  function bytesOf(inputs: VectorFields): Uint8Array {
    const given = inputs.bytes("bytes");
    const bytes = new Uint8Array(given.length + (has(inputs, "pad") ? inputs.integer("pad") : 0));
    bytes.set(given);
    return bytes;
  }

  test.for(byOperation("decode_object").filter((vector) => vector.inputs.text("type") === "envelope"))("$id", (vector) => {
    const bytes = bytesOf(vector.inputs);
    // A blob's first 4096 bytes are all the backend keeps of it in memory: its header is among them (rule 33).
    for (const decoded of [core.decodeEnvelope(bytes, bytes.length), core.decodeEnvelope(bytes.subarray(0, 4096), bytes.length)]) {
      if ("error" in vector) {
        expect(decoded).toEqual({ ok: false, code: vector.error });
      } else {
        expect(decoded.ok && { header: plain(decoded.header), payload: bytes.length - decoded.headerLength }).toEqual({
          header: plain(vector.expected.get("object")),
          payload: vector.expected.integer("payload_length"),
        });
      }
    }
  });
});

describe("intents, activation requests and cancel statements, against a chain the adapter holds", () => {
  async function held(inputs: VectorFields) {
    const verifier = inputs.boolean("production") ? productionCore : core;
    return verifier.openChain(bytesList(inputs.array("heads")), null);
  }

  test.for(byOperation("verify_intent"))("$id", async (vector) => {
    const { inputs } = vector;
    const opened = await held(inputs);
    const cancelled = has(inputs, "cancelled")
      ? inputs.array("cancelled").map((record) => {
          if (!(record instanceof VectorFields)) {
            throw new Error("a cancel record that isn't an object");
          }
          if (has(record, "intent")) {
            return { intent: record.bytes("intent") };
          }
          return has(record, "routine") ? { routine: record.text("routine") } : { task: record.text("task") };
        })
      : [];
    const check = { intent: inputs.bytes("intent"), now: inputs.integer("now"), parent: has(inputs, "parent") ? inputs.bytes("parent") : null, cancelled };
    const verified = opened.ok ? opened.chain.verifyIntent(check) : opened;
    if ("error" in vector) {
      expect(verified).toEqual({ ok: false, code: vector.error });
      return;
    }
    const { expected } = vector;
    expect(verified.ok && { id: verified.id, kind: verified.kind, scopes: plain(verified.scopes as unknown as VectorValue) }).toEqual({
      id: expected.bytes("id"),
      kind: expected.text("kind"),
      scopes: plain(expected.get("scopes")),
    });
    if (has(expected, "renews") && verified.ok) {
      expect(verified.root).toEqual(expected.bytes("renews"));
    }
  });

  test.for(byOperation("verify_activation_request"))("$id", async (vector) => {
    const { inputs } = vector;
    const opened = await held(inputs);
    const receipt = has(inputs, "receipt") ? { receipt: inputs.bytes("receipt"), keyreleasePk: inputs.bytes("keyrelease_pk") } : null;
    const check = {
      intent: inputs.bytes("intent"),
      activation: inputs.bytes("activation"),
      request: inputs.bytes("proof"),
      digest: inputs.bytes("request"),
      receipt,
    };
    const verified = opened.ok ? opened.chain.verifyActivationRequest(check) : opened;
    if ("error" in vector) {
      expect(verified).toEqual({ ok: false, code: vector.error });
    } else {
      const { expected } = vector;
      expect(verified).toEqual({ ok: true, activation: expected.bytes("activation"), at: expected.integer("at"), nonce: expected.bytes("nonce") });
    }
  });

  test.for(byOperation("verify_cancel"))("$id", async (vector) => {
    const { inputs } = vector;
    const opened = await held(inputs);
    const verified = opened.ok ? opened.chain.verifyCancel(inputs.bytes("cancel"), has(inputs, "now") ? inputs.integer("now") : undefined) : opened;
    if ("error" in vector) {
      expect(verified).toEqual({ ok: false, code: vector.error });
      return;
    }
    const names = ["intent", "routine", "task", "reset", "device"].find((name) => has(vector.expected, name));
    const target = names === "routine" || names === "task" ? vector.expected.text(names) : vector.expected.bytes(names ?? "");
    expect(verified).toEqual({ ok: true, names, target });
  });
});

describe("Unlock Log entry hashes through the adapter", () => {
  test.for(byOperation("log_hash"))("$id", (vector) => {
    const { inputs } = vector;
    if ("error" in vector) {
      throw new Error("log_hash never fails");
    }
    const prev = inputs.bytes("prev");
    const fields = { account: inputs.bytes("account"), seq: inputs.integer("seq"), at: inputs.integer("at"), writer: inputs.text("writer") };
    expect(core.logHash({ ...fields, prev: prev.length === 0 ? null : prev, envelope: inputs.bytes("envelope") })).toEqual(vector.expected.bytes("hash"));
  });
});

describe("what this runner claims", () => {
  test("exactly the cases it runs, of each spec", () => {
    const ids = (cases: readonly VectorCase[]) => cases.map((vector) => vector.id);
    expect(claimedCases(coverage, RUNNER, api)).toEqual(ids(ran.api));
    expect(claimedCases(coverage, RUNNER, objects)).toEqual(ids(ran.objects));
  });
});
