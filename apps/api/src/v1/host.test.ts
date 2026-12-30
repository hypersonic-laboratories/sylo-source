// Host requests and a home account's rules against the real backend and the real crypto core (backend API spec, rules 157 to 167): a person
// takes their Sylo in to their own computer, whose background key then signs the requests its Sylo makes here; each is bound to the newest
// head's home device, or, before that head is stored, to the device a move statement names, for reads alone. The edge's key, which only
// relays for a home account, reads and writes none of its Sylo's records and blobs, nor do the apps but the vault and the packages; no deposit
// outlives the head that names a home; and the computer cleans up what the cloud left.
import type { DevDevice, KeyRelease, SyloCrypto, TapeMap } from "@sylo/crypto";
import { packageBlobId, packageFileId } from "@sylo/protocol/api/routes";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { parseKeySet } from "@sylo/protocol/keyrelease/key-set";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MAX_CALL_BYTES } from "../core-wasm.ts";
import { devSignIn, json, type RawAnswer, type RawRequest, startBackend, type TestBackend } from "../test/backend.ts";
import { instance, realCore, serviceSigner } from "../test/core.ts";
import { freshNonce, type Signer, serviceRequest, sha256Of } from "../test/fake-requests.ts";
import {
  asApp,
  changeset,
  enrollPerson,
  HOUR,
  ok,
  type Person,
  proven,
  recordContext,
  register,
  request,
  service,
  sessionIntent,
  syloOf,
} from "../test/sylo.ts";

const MINUTE = 60_000;
const encoder = new TextEncoder();

let backend: TestBackend;
let crypto: SyloCrypto;
let worker: KeyRelease;
let signKeyrelease: Signer;
let people = 0;
const names = new Map<Person, string>();

const generation = (keys: KeyRelease) => ({ generation: 1, sign: encodeBase64url(keys.signPk), recipient: encodeBase64url(keys.recipientPk), kem: 32 });

beforeAll(async () => {
  crypto = await instance("local");
  worker = crypto.importKeyRelease(crypto.createKeyRelease().master);
  const set = parseKeySet(JSON.stringify({ env: "local", generations: [generation(worker)] }), "local");
  backend = await startBackend({ core: await realCore(), keyreleaseKeySet: set, devNames: Array.from({ length: 40 }, (_, index) => `home-${index}`) });
  signKeyrelease = await serviceSigner(backend.keyreleaseKey.seed);
});
afterAll(() => backend.close());

async function newPerson(): Promise<Person> {
  const name = `home-${people}`;
  people += 1;
  const person = await enrollPerson(backend, name);
  names.set(person, name);
  return person;
}

function send(sent: RawRequest): Promise<RawAnswer> {
  return backend.send(sent);
}

function refused(answer: RawAnswer): unknown {
  return [answer.status, answer.json];
}

async function accepted(sent: RawRequest): Promise<RawAnswer> {
  const answer = await send(sent);
  expect([answer.status, answer.json?.error, answer.json?.detail]).toEqual([200, undefined, undefined]);
  return answer;
}

async function postHead(person: Person, head: Uint8Array): Promise<void> {
  await accepted(asApp(person, json("POST", "/v1/bundle", { head: encodeBase64url(head) })));
  ok(person.chain.extend(head));
  person.heads.push(head);
}

/** The next head takes the Sylo in to `device`, the computer, its own presence key signing the home statement (crypto objects rule 266). */
async function takeIn(person: Person, device: DevDevice = person.device): Promise<void> {
  const last = person.chain.last();
  const to = device.info().id;
  const at = backend.clock.now;
  const statement = ok(device.sign("home", { account: person.account, prev: last.head, seq: last.seq + 1, to, at }, "passcode")).signed;
  await postHead(person, ok(device.signHomeHead({ chain: person.chain, statement, home: to, at })).head);
}

/** The next head brings the Sylo back to the cloud, a full device's presence key signing the statement. */
async function bringBack(person: Person, signer: DevDevice = person.device): Promise<void> {
  const last = person.chain.last();
  const from = person.chain.home() ?? new Uint8Array();
  const at = backend.clock.now;
  const statement = ok(signer.sign("home", { account: person.account, prev: last.head, seq: last.seq + 1, from, at }, "passcode")).signed;
  await postHead(person, ok(signer.signHomeHead({ chain: person.chain, statement, home: null, at })).head);
}

/** The vault's security version, which every head after one that carried it carries on (crypto objects spec, rule 120). */
function vault(person: Person): TapeMap {
  const version = person.chain.last().vault;
  return version === null ? {} : { vault: version };
}

function vaultExt(person: Person): TapeMap {
  const carried = vault(person);
  return Object.keys(carried).length === 0 ? {} : { ext: carried };
}

/** A second device of the person's, joined with the recovery words and listed in a head it signs. */
async function joinSecond(person: Person): Promise<DevDevice> {
  const { words, wrap } = person.device.recovery(person.chain);
  const second = ok(person.crypto.recoverDevDevice({ chain: person.chain, words, wrap })).device;
  await devSignIn(backend, names.get(person) ?? "", { identity: second.info().identity });
  const last = ok(person.crypto.decodeObject("bundle", person.heads.at(-1) ?? new Uint8Array()));
  const devices = [...(last.object.devices as TapeMap[]), second.deviceEntry()].sort((a, b) => Buffer.compare(a.id as Uint8Array, b.id as Uint8Array));
  const members: TapeMap = {
    seq: person.chain.last().seq + 1,
    account: person.account,
    prev: last.id,
    at: backend.clock.now,
    devices,
    scopes: last.object.scopes,
    ...vaultExt(person),
  };
  await postHead(person, ok(second.signHead(members)).head);
  return second;
}

/**
 * The head that removes the home device: `remover`, a full device the head before lists and this one keeps, drops it and the home with it,
 * its presence key signing the statement that brings the Sylo back (crypto objects rule 265).
 */
async function removeHome(person: Person, remover: DevDevice): Promise<void> {
  const last = person.chain.last();
  const from = person.chain.home() ?? new Uint8Array();
  const at = backend.clock.now;
  const homing = ok(remover.sign("home", { account: person.account, prev: last.head, seq: last.seq + 1, from, at }, "passcode")).signed;
  const decoded = ok(person.crypto.decodeObject("bundle", person.heads.at(-1) ?? new Uint8Array()));
  const devices = (decoded.object.devices as TapeMap[]).filter((entry) => !Buffer.from(entry.id as Uint8Array).equals(from));
  const members: TapeMap = {
    seq: last.seq + 1,
    account: person.account,
    prev: last.head,
    at,
    devices,
    scopes: decoded.object.scopes,
    ext: { homing, ...vault(person) },
  };
  await postHead(person, ok(remover.signHead(members)).head);
}

interface HostOptions {
  /** The device whose key signs the proof: the person's own unless given. */
  readonly device?: DevDevice;
  readonly role?: "background" | "passcode";
  readonly move?: Uint8Array;
  readonly account?: Uint8Array;
  readonly time?: number;
  readonly nonce?: Uint8Array;
  /** The proof's own `at` and `nonce`, when they differ from the headers'. */
  readonly proofAt?: number;
  readonly proofNonce?: Uint8Array;
  /** The body the proof is made for, when it differs from the one sent. */
  readonly provenBody?: Uint8Array;
  readonly extra?: readonly (readonly [string, string])[];
}

/** A host request as the keeper signs one (rule 157): a request proof by the computer's background key, in `Sylo-Host-Proof`. */
function host(person: Person, sent: RawRequest, options: HostOptions = {}): RawRequest {
  const device = options.device ?? person.device;
  const body = typeof sent.body === "string" ? encoder.encode(sent.body) : (sent.body ?? new Uint8Array());
  const time = options.time ?? backend.clock.now;
  const nonce = options.nonce ?? freshNonce();
  const digest = person.crypto.requestDigest({ method: sent.method, target: sent.target, bodyDigest: sha256Of(options.provenBody ?? body) });
  const members = {
    account: person.account,
    bundle: person.chain.last().head,
    request: digest,
    at: options.proofAt ?? time,
    nonce: options.proofNonce ?? nonce,
  };
  const proof = ok(device.sign("request-proof", members, options.role ?? "background")).signed;
  const headers: (readonly [string, string])[] = [
    ["sylo-account", encodeBase64url(options.account ?? person.account)],
    ["sylo-time", String(time)],
    ["sylo-nonce", encodeBase64url(nonce)],
    ["sylo-host-proof", encodeBase64url(proof)],
  ];
  if (options.move !== undefined) {
    headers.push(["sylo-move", encodeBase64url(options.move)]);
  }
  return { ...sent, headers: [...(sent.headers ?? []), ...headers, ...(options.extra ?? [])] };
}

/** The move statement the person signs on the computer for a move to it (crypto objects rule 278), by its presence key. */
function moveTo(person: Person, device: DevDevice = person.device, members: TapeMap = {}): Uint8Array {
  const now = backend.clock.now;
  const statement = { account: person.account, bundle: person.chain.last().head, to: device.info().id, nonce: freshNonce(), at: now, exp: now + 30 * MINUTE };
  return ok(device.sign("home-move", { ...statement, ...members }, "passcode")).signed;
}

/** A record of the person's in `scope`, written by their device before the Sylo moved: what the cloud leaves behind. */
async function putRecord(person: Person, scope: string, id: string, version = 1): Promise<void> {
  const ctx = recordContext(scope, "memory", id, version);
  const envelope = ok(person.device.seal({ chain: person.chain, scope, ctx, plaintext: encoder.encode(id), now: backend.clock.now })).envelope;
  await accepted(proven(person, request("POST", "/v1/changesets", changeset([{ op: "put", scope, kind: "memory", id, version, envelope }]))));
}

async function putFile(person: Person, id: string, scope = "core"): Promise<Uint8Array> {
  const ctx = { use: "blob", scope, id };
  const envelope = ok(person.device.seal({ chain: person.chain, scope, ctx, plaintext: encoder.encode(id), now: backend.clock.now })).envelope;
  await accepted(proven(person, request("PUT", `/v1/blobs/${id}`, envelope)));
  return envelope;
}

/** A package's parts as a computer writes them with no key (crypto objects rule 282), and the manifest its background key signs (rule 283). */
function makePackage(person: Person, options: { readonly signer?: DevDevice; readonly role?: "background" | "passcode"; readonly id?: Uint8Array } = {}) {
  const id = options.id ?? freshNonce();
  const parts = ["tables", "kv"].map((data, part) => {
    const begun = ok(person.chain.beginPackagePart({ package: id, part, now: backend.clock.now }));
    return new Uint8Array([...begun.header, ...ok(begun.backupSealer.finish(encoder.encode(data))).segment]);
  });
  const members: TapeMap = {
    account: person.account,
    bundle: person.chain.last().head,
    package: id,
    purpose: "backup",
    seq: 1,
    storage: 1,
    parts: parts.map((part, i) => ({ i, size: part.length, hash: sha256Of(part) })),
    at: backend.clock.now,
  };
  const manifest = ok((options.signer ?? person.device).sign("home-manifest", members, options.role ?? "background")).signed;
  return { id, parts, manifest };
}

/** A blob of the computer's store as a package carries it (crypto objects rule 286): its envelope as the store took it, named by its SHA-256. */
function storeFile(person: Person, text: string, ctx: Parameters<DevDevice["seal"]>[0]["ctx"] = { use: "blob", scope: "conversation", id: text }) {
  const scope = String(ctx.scope);
  const bytes = ok(person.device.seal({ chain: person.chain, scope, ctx, plaintext: encoder.encode(text), now: backend.clock.now })).envelope;
  return { bytes, id: packageFileId(sha256Of(bytes)) };
}

/** A package's file list naming `files` (crypto objects rule 286), as the core writes one. */
function fileList(person: Person, files: readonly Uint8Array[]): Uint8Array {
  return ok(person.crypto.packageFileList(files.map((bytes) => ({ hash: sha256Of(bytes), size: bytes.length })))).bytes;
}

function blobPath(id: string): string {
  return `/v1/blobs/${id}`;
}

function deleteTarget(id: string): string {
  return `/v1/blobs/${id}?idem=${encodeBase64url(freshNonce())}`;
}

const GET_BUNDLE = request("GET", "/v1/bundle");

describe("a host request", () => {
  it("acts for the account as its home device, on the routes rule 159 lists, with no intent and no read budget", async () => {
    const person = await newPerson();
    await putRecord(person, "core", "left-1");
    await takeIn(person);
    const heads = await accepted(host(person, GET_BUNDLE));
    expect(heads.json?.heads).toHaveLength(2);
    const usage = await accepted(host(person, request("GET", "/v1/usage")));
    expect(usage.json?.used).toBeGreaterThan(0);
    expect(usage.json).not.toHaveProperty("used_reads");
    expect((await accepted(host(person, request("GET", "/v1/plan")))).json).toEqual({ plan: "free" });
    const listed = await accepted(host(person, request("GET", "/v1/records/core/memory")));
    expect(listed.json).toMatchObject({ records: [{ scope: "core", kind: "memory", id: "left-1", version: 1 }] });
    // A device's answer: no read budget spent, so no `used`.
    expect(listed.json).not.toHaveProperty("used");
    expect((await accepted(host(person, request("GET", "/v1/records/core/memory/left-1")))).json?.record).toMatchObject({ version: 1 });
    expect((await accepted(host(person, request("GET", "/v1/changes")))).json?.latest).toBe(1);
  });

  it("is refused at rule 10's step 5 on a route rule 159 doesn't list, before its proof is read", async () => {
    const person = await newPerson();
    await takeIn(person);
    for (const sent of [
      request("GET", "/v1/epochs"),
      request("GET", "/v1/devices"),
      json("PUT", `/v1/devices/${encodeBase64url(person.device.info().id)}`, { platform: "macos" }),
      request("POST", "/v1/blobs/b1/rewrap", JSON.stringify({ id: encodeBase64url(freshNonce()), header: "AAAA" })),
      json("POST", "/v1/intents", { intent: "AAAA" }),
      request("GET", "/v1/unlock-log"),
    ]) {
      expect(refused(await send(host(person, sent, { proofNonce: freshNonce() })))).toEqual([403, { error: "caller_not_allowed" }]);
    }
  });

  it("carrying another credential too is no kind of request", async () => {
    const person = await newPerson();
    await takeIn(person);
    expect(refused(await send(asApp(person, host(person, GET_BUNDLE))))).toEqual([401, { error: "unauthenticated" }]);
    const signed = service(await syloOf(person), GET_BUNDLE);
    expect(refused(await send(host(person, signed)))).toEqual([401, { error: "unauthenticated" }]);
  });

  it("is refused in rule 158's order: its headers, its time, its account, its proof's form, its nonce, its proof, its device", async () => {
    const person = await newPerson();
    await takeIn(person);
    const sent = host(person, GET_BUNDLE);
    const without = (name: string) => ({ ...sent, headers: (sent.headers ?? []).filter(([header]) => header !== name) });
    for (const name of ["sylo-account", "sylo-time", "sylo-nonce"]) {
      expect(refused(await send(without(name)))).toEqual([401, { error: "service_auth_malformed" }]);
    }
    const malformed = [
      host(person, GET_BUNDLE, { extra: [["sylo-key", "edge-1"]] }),
      host(person, GET_BUNDLE, { extra: [["sylo-intent", encodeBase64url(new Uint8Array(32))]] }),
      host(person, GET_BUNDLE, { extra: [["sylo-proof", "AAAA"]] }),
      host(person, GET_BUNDLE, { extra: [["sylo-activation", "AAAA"]] }),
      host(person, GET_BUNDLE, { extra: [["sylo-nonce", encodeBase64url(freshNonce())]] }),
      host(person, GET_BUNDLE, { move: moveTo(person), extra: [["sylo-move", "AAAA"]] }),
      { ...sent, headers: [...(without("sylo-time").headers ?? []), ["sylo-time", "01"]] as const },
      { ...sent, headers: [...(without("sylo-host-proof").headers ?? []), ["sylo-host-proof", "A".repeat(2732)]] as const },
    ];
    for (const each of malformed) {
      expect(refused(await send(each as RawRequest))).toEqual([401, { error: "service_auth_malformed" }]);
    }
    const now = backend.clock.now;
    expect(refused(await send(host(person, GET_BUNDLE, { time: now - MINUTE - 1 })))).toEqual([401, { error: "stale_request" }]);
    expect(refused(await send(host(person, GET_BUNDLE, { time: now + MINUTE + 1 })))).toEqual([401, { error: "stale_request" }]);
    expect(refused(await send(host(person, GET_BUNDLE, { account: new Uint8Array(32).fill(9) })))).toEqual([404, { error: "unknown_account" }]);
    const garbage = { ...sent, headers: [...(without("sylo-host-proof").headers ?? []), ["sylo-host-proof", "AAAA"]] as const };
    expect(refused(await send(garbage as RawRequest))).toEqual([401, { error: "proof_refused", detail: "malformed" }]);
    expect(refused(await send(host(person, GET_BUNDLE, { proofAt: now - 1 })))).toEqual([401, { error: "proof_refused", detail: "wrong_request" }]);
    expect(refused(await send(host(person, GET_BUNDLE, { proofNonce: freshNonce() })))).toEqual([401, { error: "proof_refused", detail: "wrong_request" }]);
    expect((await send(sent)).status).toBe(200);
    expect(refused(await send(sent))).toEqual([401, { error: "replayed_request" }]);
    expect(refused(await send(host(person, GET_BUNDLE, { role: "passcode" })))).toEqual([401, { error: "proof_refused", detail: "wrong_key_role" }]);
    const body = JSON.stringify({ kind: "message" });
    const otherBody = host(person, request("POST", "/v1/notify", body), { provenBody: encoder.encode(JSON.stringify({ kind: "card" })) });
    expect(refused(await send(otherBody))).toMatchObject([401, { error: "proof_refused" }]);
  });

  it("from a device that isn't the home is refused not_the_home, and a request proof from a removed device is refused", async () => {
    const person = await newPerson();
    const second = await joinSecond(person);
    await takeIn(person);
    expect(refused(await send(host(person, GET_BUNDLE, { device: second })))).toEqual([403, { error: "not_the_home" }]);
    expect((await send(host(person, GET_BUNDLE))).status).toBe(200);
    // The second device removes the home, and the home with it: the computer's key is no longer known.
    await removeHome(person, second);
    expect(person.chain.home()).toBeNull();
    const removed = await send(host(person, GET_BUNDLE));
    expect(refused(removed)).toMatchObject([401, { error: "proof_refused" }]);
    expect(removed.json?.detail).toBe("unknown_key");
  });

  it("after a head drops the home makes only the chain and its packages, and is the home again once a head names it again (from 1.49)", async () => {
    const person = await newPerson();
    const second = await joinSecond(person);
    await takeIn(person);
    expect((await send(host(person, GET_BUNDLE))).status).toBe(200);
    // Another device moves the Sylo back without the computer, which the head still lists: a computer left behind (rule 158, step 7).
    await bringBack(person, second);
    expect((await send(host(person, GET_BUNDLE))).status).toBe(200);
    expect((await send(host(person, request("GET", "/v1/packages")))).status).toBe(200);
    // Its package, its manifest signed by its own background key, is stored, read back and deleted.
    const { id, parts, manifest } = makePackage(person);
    for (const [index, part] of parts.entries()) {
      expect((await send(host(person, request("PUT", blobPath(packageBlobId({ package: id, part: index })), part)))).status).toBe(200);
    }
    const manifestId = packageBlobId({ package: id, part: "manifest" });
    expect((await send(host(person, request("PUT", blobPath(manifestId), manifest)))).status).toBe(200);
    expect(Buffer.from((await accepted(host(person, request("GET", blobPath(manifestId))))).body).equals(manifest)).toBe(true);
    // A manifest by another device's key is refused, as one by the home's would be from anyone else.
    const bySecond = makePackage(person, { signer: second });
    const secondManifest = blobPath(packageBlobId({ package: bySecond.id, part: "manifest" }));
    expect(refused(await send(host(person, request("PUT", secondManifest, bySecond.manifest))))).toEqual([
      400,
      { error: "invalid_envelope", detail: "unknown_key" },
    ]);
    // Nothing else: no other route, and no blob that isn't a package's.
    expect(refused(await send(host(person, request("GET", "/v1/kinds"))))).toEqual([403, { error: "caller_not_allowed" }]);
    expect(refused(await send(host(person, request("GET", blobPath("f-1")))))).toEqual([403, { error: "caller_not_allowed" }]);
    expect(refused(await send(host(person, GET_BUNDLE, { device: second })))).toEqual([403, { error: "not_the_home" }]);
    await accepted(host(person, request("DELETE", deleteTarget(manifestId))));
    await takeIn(person);
    expect((await send(host(person, request("GET", "/v1/kinds")))).status).toBe(200);
  });

  it("for an account whose Sylo was never home is refused not_the_home", async () => {
    const person = await newPerson();
    expect(refused(await send(host(person, GET_BUNDLE)))).toEqual([403, { error: "not_the_home" }]);
  });
});

describe("the move window (Sylo-Move)", () => {
  it("lets the computer a move statement names read the chain, the package and the records left, and nothing else, until its head is stored", async () => {
    const person = await newPerson();
    await putRecord(person, "core", "left-1");
    const move = moveTo(person);
    expect((await accepted(host(person, GET_BUNDLE, { move }))).json?.heads).toHaveLength(1);
    expect((await accepted(host(person, request("GET", "/v1/records/core/memory"), { move }))).json?.records).toHaveLength(1);
    expect((await send(host(person, request("GET", "/v1/records/core/memory/left-1"), { move }))).status).toBe(200);
    expect((await send(host(person, request("GET", "/v1/changes"), { move }))).status).toBe(200);
    const pkg = packageBlobId({ package: freshNonce(), part: "manifest" });
    expect(refused(await send(host(person, request("GET", blobPath(pkg)), { move })))).toEqual([404, { error: "blob_not_found" }]);
    for (const sent of [
      request("GET", "/v1/usage"),
      json("POST", "/v1/notify", { kind: "message" }),
      request("PUT", blobPath(pkg), encoder.encode("manifest")),
      request("DELETE", deleteTarget(pkg)),
      request("DELETE", `/v1/deposits/${encodeBase64url(new Uint8Array(32))}`),
      request("POST", "/v1/changesets", changeset([{ op: "delete", scope: "core", kind: "memory", id: "left-1", version: 2 }])),
    ]) {
      expect(refused(await send(host(person, sent, { move })))).toEqual([403, { error: "caller_not_allowed" }]);
    }
    // Without the statement, the computer is no one's home yet.
    expect(refused(await send(host(person, GET_BUNDLE)))).toEqual([403, { error: "not_the_home" }]);
    // Once its head is stored it is the home, and needs no statement.
    await takeIn(person);
    expect((await send(host(person, request("GET", "/v1/usage"), { move }))).status).toBe(200);
    expect((await send(host(person, request("GET", "/v1/usage")))).status).toBe(200);
  });

  it("lets it list the packages and read a package's file list and files, which your Sylo's export wrote", async () => {
    const person = await newPerson();
    const sylo = await syloOf(person);
    const session = sessionIntent(sylo, { scopes: [{ scope: "core", epoch: 1 }] });
    expect((await register(sylo, session.intent)).status).toBe(200);
    const file = storeFile(person, "kept");
    const list = fileList(person, [file.bytes]);
    const listId = packageBlobId({ package: freshNonce(), part: "list" });
    await accepted(service(sylo, request("PUT", blobPath(file.id), file.bytes), { intent: session.id }));
    await accepted(service(sylo, request("PUT", blobPath(listId), list), { intent: session.id }));
    const move = moveTo(person);
    const listed = (await accepted(host(person, request("GET", "/v1/packages"), { move }))).json?.stored as { id: string }[];
    expect(listed.map((entry) => entry.id)).toEqual([file.id, listId]);
    expect(Buffer.from((await accepted(host(person, request("GET", blobPath(listId)), { move }))).body).equals(list)).toBe(true);
    expect(Buffer.from((await accepted(host(person, request("GET", blobPath(file.id)), { move }))).body).equals(file.bytes)).toBe(true);
    expect(refused(await send(host(person, request("DELETE", deleteTarget(file.id)), { move })))).toEqual([403, { error: "caller_not_allowed" }]);
  });

  it("takes only a statement that verifies, for this computer, while no head names a home", async () => {
    const person = await newPerson();
    const second = await joinSecond(person);
    const now = backend.clock.now;
    // Signed by the computer for another device, by another device for the computer, or past its time.
    const forOther = moveTo(person, person.device, { to: second.info().id });
    expect(refused(await send(host(person, GET_BUNDLE, { move: forOther })))).toEqual([403, { error: "not_the_home", detail: "wrong_device" }]);
    expect(refused(await send(host(person, GET_BUNDLE, { move: moveTo(person, second) })))).toEqual([403, { error: "not_the_home" }]);
    const expired = moveTo(person, person.device, { at: now - 31 * MINUTE, exp: now - MINUTE });
    expect(refused(await send(host(person, GET_BUNDLE, { move: expired })))).toEqual([403, { error: "not_the_home", detail: "expired" }]);
    const byBackground = ok(
      person.device.sign(
        "home-move",
        { account: person.account, bundle: person.chain.last().head, to: person.device.info().id, nonce: freshNonce(), at: now, exp: now + MINUTE },
        "background",
      ),
    ).signed;
    expect(refused(await send(host(person, GET_BUNDLE, { move: byBackground })))).toEqual([403, { error: "not_the_home", detail: "wrong_key_role" }]);
    expect(refused(await send(host(person, GET_BUNDLE, { move: encoder.encode("not a statement") })))).toMatchObject([403, { error: "not_the_home" }]);
    // Once another device is the home, a statement takes no computer in beside it.
    await takeIn(person, second);
    expect(refused(await send(host(person, GET_BUNDLE, { move: moveTo(person) })))).toEqual([403, { error: "not_the_home", detail: "already_home" }]);
  });
});

describe("the move's copy (from 1.25)", () => {
  it("lists every kind and blob of the Sylo's scopes, but the vault's and the packages', and reads them under the statement", async () => {
    const person = await newPerson();
    await putRecord(person, "core", "left-1");
    await putRecord(person, "core", "left-2");
    await putRecord(person, "conversation", "said-1");
    await putRecord(person, "vault", "login-1");
    const kept = await putFile(person, "f-core");
    await putFile(person, "f-vault", "vault");
    const sylo = await syloOf(person);
    const session = sessionIntent(sylo, { scopes: [{ scope: "core", epoch: 1 }] });
    expect((await register(sylo, session.intent)).status).toBe(200);
    const file = storeFile(person, "packaged");
    await accepted(service(sylo, request("PUT", blobPath(file.id), file.bytes), { intent: session.id }));
    const move = moveTo(person);
    const kinds = (await accepted(host(person, request("GET", "/v1/kinds"), { move }))).json?.kinds;
    expect(kinds).toEqual([
      { scope: "conversation", kind: "memory", count: 1 },
      { scope: "core", kind: "memory", count: 2 },
    ]);
    const blobs = (await accepted(host(person, request("GET", "/v1/blobs"), { move }))).json?.stored as { id: string; scope: string; size: number }[];
    expect(blobs.map((blob) => [blob.id, blob.scope, blob.size])).toEqual([["f-core", "core", kept.length]]);
    expect(Buffer.from((await accepted(host(person, request("GET", blobPath("f-core")), { move }))).body).equals(kept)).toBe(true);
    // The vault stays at the backend, the devices' own: the computer never reads it, even under the statement.
    expect(refused(await send(host(person, request("GET", blobPath("f-vault")), { move })))).toEqual([403, { error: "caller_not_allowed" }]);
    // A page at a time, by id as text.
    await putFile(person, "f-core-2");
    const first = (await accepted(host(person, request("GET", "/v1/blobs?limit=1"), { move }))).json;
    expect(first).toEqual({ stored: [expect.objectContaining({ id: "f-core" })], next: "f-core" });
    const second = (await accepted(host(person, request("GET", "/v1/blobs?after=f-core"), { move }))).json;
    expect(second).toEqual({ stored: [expect.objectContaining({ id: "f-core-2" })] });
    // The listings are a host's alone.
    expect(refused(await send(asApp(person, request("GET", "/v1/kinds"))))).toEqual([403, { error: "caller_not_allowed" }]);
    expect(refused(await send(service(sylo, request("GET", "/v1/blobs"))))).toEqual([403, { error: "caller_not_allowed" }]);
  });

  it("ends at the commit and at the statement's exp: a request under it after either is refused", async () => {
    const person = await newPerson();
    const second = await joinSecond(person);
    await putFile(person, "f-1");
    const now = backend.clock.now;
    const move = moveTo(person, person.device, { at: now, exp: now + 2 * MINUTE });
    expect((await send(host(person, request("GET", blobPath("f-1")), { move }))).status).toBe(200);
    // Past its exp, the move is over (the cloud's 30 minutes end with it): no read under it.
    backend.clock.now = now + 2 * MINUTE;
    expect(refused(await send(host(person, request("GET", blobPath("f-1")), { move })))).toEqual([403, { error: "not_the_home", detail: "expired" }]);
    backend.clock.now = now;
    // Once a head that names a home is stored, a statement takes no request: the second device's, which isn't the home, is refused.
    const movesSecond = moveTo(person, second);
    expect((await send(host(person, request("GET", "/v1/kinds"), { device: second, move: movesSecond }))).status).toBe(200);
    await takeIn(person);
    expect(refused(await send(host(person, request("GET", "/v1/kinds"), { device: second, move: movesSecond })))).toEqual([
      403,
      { error: "not_the_home", detail: "already_home" },
    ]);
    // The home device itself is the home now, its listings and reads rule 159's.
    expect((await send(host(person, request("GET", "/v1/blobs")))).status).toBe(200);
  });

  it("are not counted: far past the old 120 a minute together all answer", async () => {
    const person = await newPerson();
    const move = moveTo(person);
    for (let index = 0; index < 300; index += 1) {
      expect((await send(host(person, request("GET", index % 2 === 0 ? "/v1/kinds" : "/v1/blobs"), { move }))).status).toBe(200);
    }
  });
});

describe("a home account", () => {
  it("refuses the edge's key its Sylo's records and blobs, its intents, its notifications and its packages", async () => {
    const person = await newPerson();
    await putRecord(person, "core", "left-1");
    await putFile(person, "f1");
    const sylo = await syloOf(person);
    const session = sessionIntent(sylo);
    expect((await register(sylo, session.intent)).status).toBe(200);
    const under = (sent: RawRequest) => service(sylo, sent, { intent: session.id });
    expect((await send(under(request("GET", "/v1/records/core/memory/left-1")))).status).toBe(200);
    const another = sessionIntent(sylo, { reads: 50 });
    await takeIn(person);
    for (const sent of [
      request("GET", "/v1/records/core/memory/left-1"),
      request("GET", "/v1/records/core/memory"),
      request("GET", "/v1/changes"),
      request("GET", "/v1/usage"),
      request("GET", blobPath("f1")),
      request("DELETE", deleteTarget("f1")),
      request("POST", "/v1/changesets", changeset([{ op: "delete", scope: "core", kind: "memory", id: "left-1", version: 2 }])),
      // Nor may it write a file, or re-wrap one to a key of its own.
      request("PUT", blobPath("f2"), encoder.encode("bytes")),
      request("POST", "/v1/blobs/f1/rewrap", JSON.stringify({ id: encodeBase64url(freshNonce()), header: "AAAA" })),
    ]) {
      expect(refused(await send(under(sent)))).toEqual([409, { error: "home_account" }]);
    }
    expect(refused(await register(sylo, another.intent))).toEqual([409, { error: "home_account" }]);
    for (const kind of ["message", "card", "task"]) {
      expect(refused(await send(service(sylo, json("POST", "/v1/notify", { kind }))))).toEqual([409, { error: "home_account" }]);
    }
    // But the alert that another person sent something, which the relay stored and nothing else would tell of (a chat's, in the next test).
    expect((await send(service(sylo, json("POST", "/v1/notify", { kind: "people" })))).status).toBe(200);
    // What the relay still may: read the chain and pass on a cancel.
    expect((await send(service(sylo, GET_BUNDLE))).status).toBe(200);
    // Its relay's gateway holds the account to its plan (rule 174).
    expect((await send(service(sylo, request("GET", "/v1/plan")))).json).toEqual({ plan: "free" });
    // From 1.29 nor a package's blobs: an edge that kept a scope secret from before the move reads no backup the home made, and deletes none.
    const made = makePackage(person);
    const part = packageBlobId({ package: made.id, part: 0 });
    await accepted(host(person, request("PUT", blobPath(part), made.parts[0])));
    for (const id of [
      part,
      packageBlobId({ package: made.id, part: "manifest" }),
      packageBlobId({ package: made.id, part: "list" }),
      packageFileId(new Uint8Array(32)),
    ]) {
      expect(refused(await send(under(request("GET", blobPath(id)))))).toEqual([409, { error: "home_account" }]);
      expect(refused(await send(under(request("DELETE", deleteTarget(id)))))).toEqual([409, { error: "home_account" }]);
    }
    // The home itself still reads its backup, and the person's apps still see it.
    expect((await accepted(host(person, request("GET", blobPath(part))))).body).toEqual(made.parts[0]);
    // Back in the cloud, the same intent reads again, the package the home made among it, which the cloud then deletes.
    await bringBack(person);
    expect((await send(under(request("GET", "/v1/records/core/memory/left-1")))).status).toBe(200);
    expect((await accepted(under(request("GET", blobPath(part))))).body).toEqual(made.parts[0]);
    expect((await send(under(request("DELETE", deleteTarget(part))))).status).toBe(200);
  });

  it("takes the edge's `chat` alert, as in the cloud, since its relay serves the person's chats; and still not the computer's own", async () => {
    const person = await newPerson();
    const sylo = await syloOf(person);
    const chat = () => json("POST", "/v1/notify", { kind: "chat", alert: Buffer.alloc(2304).toString("base64url") });
    // In the cloud the edge asks it for the person's own object (rule 238).
    expect((await accepted(service(sylo, chat()))).json).toEqual({ tokens: 0, sent: 0 });
    await takeIn(person);
    // At home the relay takes a chat's bells, with the computer on or off, and asks for the same alert (rule 161, step 1).
    expect((await accepted(service(sylo, chat()))).json).toEqual({ tokens: 0, sent: 0 });
    // The relay's `people` alert is taken as before, and every other kind is still the home's.
    expect((await accepted(service(sylo, json("POST", "/v1/notify", { kind: "people" })))).json).toEqual({ tokens: 0, sent: 0 });
    for (const kind of ["message", "card", "task"]) {
      expect(refused(await send(service(sylo, json("POST", "/v1/notify", { kind }))))).toEqual([409, { error: "home_account" }]);
    }
    // The computer itself may not ask it: the alert is sealed by the sender's device and passed on by our edge alone.
    expect(refused(await send(host(person, chat())))).toEqual([409, { error: "home_account" }]);
    // Back in the cloud, the edge asks it as before.
    await bringBack(person);
    expect((await accepted(service(sylo, chat()))).json).toEqual({ tokens: 0, sent: 0 });
  });

  it("refuses the apps the Sylo's scopes, which they reach through the channel, but the vault and the packages", async () => {
    const person = await newPerson();
    await putRecord(person, "core", "left-1");
    await putRecord(person, "vault", "login-1");
    await putFile(person, "f1");
    await takeIn(person);
    for (const sent of [
      proven(person, request("POST", "/v1/changesets", changeset([{ op: "delete", scope: "core", kind: "memory", id: "left-1", version: 2 }]))),
      asApp(person, request("GET", "/v1/records/core/memory/left-1")),
      asApp(person, request("GET", "/v1/records/core/memory")),
      asApp(person, request("GET", blobPath("f1"))),
      proven(person, request("DELETE", deleteTarget("f1"))),
      proven(person, request("POST", "/v1/blobs/f1/rewrap", JSON.stringify({ id: encodeBase64url(freshNonce()), header: "AAAA" }))),
      proven(person, request("PUT", blobPath("f2"), encoder.encode("bytes"))),
    ]) {
      expect(refused(await send(sent))).toEqual([409, { error: "home_account" }]);
    }
    // The vault stays here: its records, read and changed by the device.
    expect((await accepted(asApp(person, request("GET", "/v1/records/vault/memory")))).json?.records).toHaveLength(1);
    expect((await send(asApp(person, request("GET", "/v1/records/vault/memory/login-1")))).status).toBe(200);
    await accepted(proven(person, request("POST", "/v1/changesets", changeset([{ op: "delete", scope: "vault", kind: "memory", id: "login-1", version: 2 }]))));
    // A package's read and delete.
    const { id, manifest } = makePackage(person);
    const manifestId = packageBlobId({ package: id, part: "manifest" });
    await accepted(host(person, request("PUT", blobPath(manifestId), manifest)));
    expect(Buffer.from((await accepted(asApp(person, request("GET", blobPath(manifestId))))).body).equals(manifest)).toBe(true);
    await accepted(proven(person, request("DELETE", deleteTarget(manifestId))));
    // A file list and a file alike, which the apps list too.
    const file = storeFile(person, "kept");
    const listId = packageBlobId({ package: id, part: "list" });
    await accepted(host(person, request("PUT", blobPath(file.id), file.bytes)));
    await accepted(host(person, request("PUT", blobPath(listId), fileList(person, [file.bytes]))));
    const listed = (await accepted(asApp(person, request("GET", "/v1/packages")))).json?.stored as { id: string }[];
    expect(listed.map((entry) => entry.id)).toEqual([file.id, listId]);
    expect(Buffer.from((await accepted(asApp(person, request("GET", blobPath(file.id))))).body).equals(file.bytes)).toBe(true);
    await accepted(proven(person, request("DELETE", deleteTarget(file.id))));
    await accepted(proven(person, request("DELETE", deleteTarget(listId))));
    expect(refused(await send(proven(person, request("PUT", blobPath(file.id), file.bytes))))).toEqual([409, { error: "home_account" }]);
    // Writing one is the computer's.
    const other = makePackage(person);
    const otherId = packageBlobId({ package: other.id, part: "manifest" });
    expect(refused(await send(proven(person, request("PUT", blobPath(otherId), other.manifest))))).toEqual([409, { error: "home_account" }]);
  });

  it("answers the apps' change feed with the vault's changes alone, paging across a changeset that holds both (from 1.45)", async () => {
    const person = await newPerson();
    const put = (scope: string, id: string) => {
      const envelope = ok(
        person.device.seal({ chain: person.chain, scope, ctx: recordContext(scope, "memory", id, 1), plaintext: encoder.encode(id), now: backend.clock.now }),
      ).envelope;
      return { op: "put", scope, kind: "memory", id, version: 1, envelope };
    };
    // In the cloud: a changeset holding both the vault and the Sylo's scopes, one of the Sylo's alone, and one of the vault's.
    await accepted(proven(person, request("POST", "/v1/changesets", changeset([put("vault", "login-1"), put("core", "left-1")]))));
    await accepted(proven(person, request("POST", "/v1/changesets", changeset([put("conversation", "left-2")]))));
    await accepted(proven(person, request("POST", "/v1/changesets", changeset([put("vault", "login-2")]))));
    const feedOf = async (sent: RawRequest) => {
      const answer = (await accepted(sent)).json as { changes: { cursor: number; scope: string; id: string; deleted?: true }[]; latest: number; next?: number };
      return { ...answer, changes: answer.changes.map(({ cursor, scope, id, deleted }) => [cursor, scope, id, deleted === true]) };
    };
    expect((await feedOf(asApp(person, request("GET", "/v1/changes")))).changes.map(([, scope]) => scope)).toEqual(["vault", "core", "conversation", "vault"]);
    await takeIn(person);
    // At home: the computer deletes what the cloud left (rule 166), and the apps change the vault.
    const deletes = [
      { op: "delete", scope: "core", kind: "memory", id: "left-1", version: 2 },
      { op: "delete", scope: "conversation", kind: "memory", id: "left-2", version: 2 },
    ];
    await accepted(host(person, request("POST", "/v1/changesets", changeset(deletes))));
    await accepted(proven(person, request("POST", "/v1/changesets", changeset([put("vault", "login-3")]))));
    await accepted(proven(person, request("POST", "/v1/changesets", changeset([{ op: "delete", scope: "vault", kind: "memory", id: "login-1", version: 2 }]))));
    const vaultChanges = [
      [1, "vault", "login-1", false],
      [3, "vault", "login-2", false],
      [5, "vault", "login-3", false],
      [6, "vault", "login-1", true],
    ];
    expect(await feedOf(asApp(person, request("GET", "/v1/changes")))).toEqual({ changes: vaultChanges, latest: 6 });
    // A page at a time, as the app's vault sync reads it: the changesets left out are still read, so `next` and `latest` are the feed's own.
    const pages: unknown[] = [];
    for (let after: number | undefined = 0; after !== undefined; ) {
      const page = await feedOf(asApp(person, request("GET", `/v1/changes?after=${after}&limit=1`)));
      pages.push([after, page.changes, page.latest, page.next]);
      after = page.next;
    }
    expect(pages).toEqual([
      [0, [vaultChanges[0]], 6, 2],
      [2, [vaultChanges[1]], 6, 4],
      [4, [vaultChanges[2]], 6, 5],
      [5, [vaultChanges[3]], 6, undefined],
    ]);
    expect(await feedOf(asApp(person, request("GET", "/v1/changes?after=6")))).toEqual({ changes: [], latest: 6 });
    // The computer reads the whole feed, and once the head drops the home the apps do again.
    expect((await feedOf(host(person, request("GET", "/v1/changes?after=3")))).changes).toEqual([
      [4, "core", "left-1", true],
      [4, "conversation", "left-2", true],
      [5, "vault", "login-3", false],
      [6, "vault", "login-1", true],
    ]);
    await bringBack(person);
    expect((await feedOf(asApp(person, request("GET", "/v1/changes?after=3")))).changes.map(([cursor]) => cursor)).toEqual([4, 4, 5, 6]);
  });

  it("answers get_epochs only for what the backend holds of it, the vault and the packages", async () => {
    const person = await newPerson();
    await putRecord(person, "core", "left-1");
    await putRecord(person, "vault", "login-1");
    await putFile(person, "f1");
    const before = (await accepted(asApp(person, request("GET", "/v1/epochs")))).json?.epochs as { records: number; blobs: number }[];
    expect(before.reduce((sum, epoch) => sum + epoch.records + epoch.blobs, 0)).toBe(3);
    await takeIn(person);
    const { id, parts, manifest } = makePackage(person);
    for (const [index, part] of parts.entries()) {
      await accepted(host(person, request("PUT", blobPath(packageBlobId({ package: id, part: index })), part)));
    }
    await accepted(host(person, request("PUT", blobPath(packageBlobId({ package: id, part: "manifest" })), manifest)));
    const after = (await accepted(asApp(person, request("GET", "/v1/epochs")))).json?.epochs as { scope: string; records: number; blobs: number }[];
    expect(after.map(({ scope, records, blobs }) => ({ scope, records, blobs })).sort((a, b) => a.scope.localeCompare(b.scope))).toEqual([
      { scope: "core", records: 0, blobs: 2 },
      { scope: "vault", records: 1, blobs: 0 },
    ]);
  });
});

describe("deposits", () => {
  function routineIntent(person: Person): Uint8Array {
    const now = backend.clock.now;
    const members = {
      kind: "routine",
      account: person.account,
      bundle: person.chain.last().head,
      scopes: [{ scope: "core", epoch: 1 }],
      nbf: now,
      exp: now + 24 * HOUR,
      reads: 10,
      routine: encodeBase64url(freshNonce()),
      schedule: { tz: "UTC", at: [420] },
      releases: 10,
    };
    return ok(person.device.sign("intent", members, "passcode")).signed;
  }

  function putDeposit(person: Person, intent: Uint8Array): Promise<RawAnswer> {
    const deposit = ok(person.device.deposit({ keyreleasePk: worker.recipientPk, intent })).deposit;
    return send(proven(person, json("POST", "/v1/deposits", { intent: encodeBase64url(intent), deposit: encodeBase64url(deposit) })));
  }

  function getDeposit(person: Person, intent: Uint8Array): Promise<RawAnswer> {
    const id = ok(person.crypto.decodeObject("intent", intent)).id;
    return send(
      serviceRequest(backend, { method: "GET", target: `/v1/deposits/${encodeBase64url(id)}`, account: person.account, key: "keyrelease-1" }, signKeyrelease),
    );
  }

  async function heldDeposits(person: Person): Promise<number> {
    const { rows } = await backend.pool.query("SELECT count(*)::int AS n FROM api.deposits WHERE user_id = $1", [person.user.user]);
    return rows[0].n;
  }

  it("are deleted when a home head is stored, and none is taken for a home; the computer deletes one by its own request", async () => {
    const person = await newPerson();
    const [first, second] = [routineIntent(person), routineIntent(person)];
    expect((await putDeposit(person, first)).status).toBe(200);
    expect((await putDeposit(person, second)).status).toBe(200);
    expect(await heldDeposits(person)).toBe(2);
    await takeIn(person);
    expect(await heldDeposits(person)).toBe(0);
    expect(refused(await getDeposit(person, first))).toEqual([404, { error: "deposit_not_found" }]);
    expect(refused(await putDeposit(person, routineIntent(person)))).toEqual([409, { error: "home_account" }]);
    const id = ok(person.crypto.decodeObject("intent", first)).id;
    await accepted(host(person, request("DELETE", `/v1/deposits/${encodeBase64url(id)}`)));
    // Back in the cloud, a device deposits again.
    await bringBack(person);
    expect((await putDeposit(person, routineIntent(person))).status).toBe(200);
  });
});

describe("packages", () => {
  it("are stored from the computer as blobs checked with no key, served as written, counted in the one quota, and deleted", async () => {
    const person = await newPerson();
    await takeIn(person);
    const usedBefore = (await accepted(host(person, request("GET", "/v1/usage")))).json?.used as number;
    const { id, parts, manifest } = makePackage(person);
    for (const [index, part] of parts.entries()) {
      const target = blobPath(packageBlobId({ package: id, part: index }));
      expect((await accepted(host(person, request("PUT", target, part)))).json).toMatchObject({ scope: "core", size: part.length });
      // The same bytes again answer as the first time.
      expect((await send(host(person, request("PUT", target, part)))).status).toBe(200);
    }
    const manifestId = packageBlobId({ package: id, part: "manifest" });
    await accepted(host(person, request("PUT", blobPath(manifestId), manifest)));
    const total = parts.reduce((sum, part) => sum + part.length, 0) + manifest.length;
    expect((await accepted(host(person, request("GET", "/v1/usage")))).json?.used).toBe(usedBefore + total);
    for (const [index, part] of parts.entries()) {
      expect(Buffer.from((await accepted(host(person, request("GET", blobPath(packageBlobId({ package: id, part: index })))))).body).equals(part)).toBe(true);
    }
    expect(Buffer.from((await accepted(host(person, request("GET", blobPath(manifestId))))).body).equals(manifest)).toBe(true);
    await accepted(host(person, request("DELETE", deleteTarget(manifestId))));
    expect(refused(await send(host(person, request("GET", blobPath(manifestId)))))).toEqual([404, { error: "blob_not_found" }]);
    // A package is never wrapped again.
    const part0 = packageBlobId({ package: id, part: 0 });
    const rewrap = proven(person, request("POST", `${blobPath(part0)}/rewrap`, JSON.stringify({ id: encodeBase64url(freshNonce()), header: "AAAA" })));
    await bringBack(person);
    expect(refused(await send(rewrap))).toMatchObject([400, { error: "invalid_envelope" }]);
  });

  it("refuse a part or manifest that isn't this account's, this package's, or signed by the home device's background key", async () => {
    const person = await newPerson();
    const other = await newPerson();
    await takeIn(person);
    const pkg = makePackage(person);
    const put = (part: number | "manifest", bytes: Uint8Array) => send(host(person, request("PUT", blobPath(packageBlobId({ package: pkg.id, part })), bytes)));
    const [first = new Uint8Array(), second = new Uint8Array()] = pkg.parts;
    expect(refused(await put(1, first))).toEqual([400, { error: "wrong_context" }]);
    expect(refused(await put(0, encoder.encode("not a part")))).toMatchObject([400, { error: "invalid_envelope" }]);
    const envelope = ok(
      person.device.seal({
        chain: person.chain,
        scope: "core",
        ctx: { use: "blob", scope: "core", id: "x" },
        plaintext: encoder.encode("x"),
        now: backend.clock.now,
      }),
    ).envelope;
    expect(refused(await put(0, envelope))).toEqual([400, { error: "invalid_envelope", detail: "wrong_type" }]);
    expect((await put(1, second)).status).toBe(200);
    const elsewhere = makePackage(person);
    expect(refused(await put("manifest", elsewhere.manifest))).toEqual([400, { error: "wrong_context" }]);
    const byPresence = makePackage(person, { id: pkg.id, role: "passcode" });
    expect(refused(await put("manifest", byPresence.manifest))).toEqual([400, { error: "invalid_envelope", detail: "unknown_key" }]);
    expect(refused(await put("manifest", encoder.encode("not a manifest")))).toMatchObject([400, { error: "invalid_envelope" }]);
    const othersPart = makePackage(other, { id: pkg.id });
    expect(refused(await put(0, othersPart.parts[0] ?? new Uint8Array()))).toEqual([400, { error: "wrong_context" }]);
    expect((await put("manifest", pkg.manifest)).status).toBe(200);
  });

  it("take a file list read with no key, and files checked against their ids, each stored and counted once, and again after its delete", async () => {
    const person = await newPerson();
    await takeIn(person);
    const put = (id: string, bytes: Uint8Array) => send(host(person, request("PUT", blobPath(id), bytes)));
    const usage = async () => (await accepted(host(person, request("GET", "/v1/usage")))).json?.used as number;
    const before = await usage();
    const file = storeFile(person, "a photo");
    const first = await accepted(host(person, request("PUT", blobPath(file.id), file.bytes)));
    expect(first.json).toEqual({ id: file.id, scope: "core", size: file.bytes.length, at: backend.clock.now });
    // Listed by a second package, it is the same bytes again: answered as the first upload, stored and counted once.
    backend.clock.now += 1000;
    expect((await accepted(host(person, request("PUT", blobPath(file.id), file.bytes)))).json).toEqual(first.json);
    expect(await usage()).toBe(before + file.bytes.length);
    const listId = packageBlobId({ package: freshNonce(), part: "list" });
    const list = fileList(person, [file.bytes]);
    expect((await accepted(host(person, request("PUT", blobPath(listId), list)))).json).toMatchObject({ scope: "core", size: list.length });
    expect(Buffer.from((await accepted(host(person, request("GET", blobPath(listId))))).body).equals(list)).toBe(true);
    expect(Buffer.from((await accepted(host(person, request("GET", blobPath(file.id))))).body).equals(file.bytes)).toBe(true);
    expect(await usage()).toBe(before + file.bytes.length + list.length);

    // A file's bytes must hash to its id, be an envelope, and a blob's.
    const other = storeFile(person, "another");
    expect(refused(await put(other.id, file.bytes))).toEqual([400, { error: "wrong_context" }]);
    const record = storeFile(person, "a record", recordContext("core", "memory", "m1", 1));
    expect(refused(await put(record.id, record.bytes))).toEqual([400, { error: "wrong_context" }]);
    const garbage = encoder.encode("not an envelope");
    expect(refused(await put(packageFileId(sha256Of(garbage)), garbage))).toMatchObject([400, { error: "invalid_envelope" }]);

    // A file list as rule 286 reads it, the core's code as the detail.
    const [low, high] = [file, other]
      .map((entry) => ({ hash: sha256Of(entry.bytes), size: entry.bytes.length }))
      .sort((a, b) => Buffer.compare(a.hash, b.hash));
    const unordered = ok(person.crypto.encodeCbor([high, low] as unknown as TapeMap[])).bytes;
    expect(refused(await put(packageBlobId({ package: freshNonce(), part: "list" }), unordered))).toEqual([
      400,
      { error: "invalid_envelope", detail: "invalid_object" },
    ]);
    // One entry whose size is written in two bytes where one holds it.
    const loose = Uint8Array.from([
      0x81,
      0xa2,
      0x64,
      ...encoder.encode("hash"),
      0x58,
      0x20,
      ...sha256Of(file.bytes),
      0x64,
      ...encoder.encode("size"),
      0x18,
      0x05,
    ]);
    expect(refused(await put(packageBlobId({ package: freshNonce(), part: "list" }), loose))).toEqual([
      400,
      { error: "invalid_envelope", detail: "non_canonical" },
    ]);
    expect(refused(await put(packageBlobId({ package: freshNonce(), part: "list" }), new Uint8Array(33_554_433)))).toEqual([413, { error: "too_large" }]);

    // Deleted once no package lists it, it is stored again when a package lists it again.
    await accepted(host(person, request("DELETE", deleteTarget(file.id))));
    expect(refused(await send(host(person, request("GET", blobPath(file.id)))))).toEqual([404, { error: "blob_not_found" }]);
    const again = await accepted(host(person, request("PUT", blobPath(file.id), file.bytes)));
    expect(again.json).toEqual({ id: file.id, scope: "core", size: file.bytes.length, at: backend.clock.now });
    expect(Buffer.from((await accepted(host(person, request("GET", blobPath(file.id))))).body).equals(file.bytes)).toBe(true);
    expect(await usage()).toBe(before + file.bytes.length + list.length);
    const listed = (await accepted(host(person, request("GET", "/v1/packages")))).json?.stored;
    expect(listed).toEqual([
      { id: file.id, size: file.bytes.length, at: backend.clock.now },
      { id: listId, size: list.length, at: backend.clock.now },
    ]);

    // Neither is ever wrapped again.
    const rewrap = (id: string) =>
      proven(person, request("POST", `${blobPath(id)}/rewrap`, JSON.stringify({ id: encodeBase64url(freshNonce()), header: "AAAA" })));
    await bringBack(person);
    for (const id of [file.id, listId]) {
      expect(refused(await send(rewrap(id)))).toEqual([400, { error: "invalid_envelope", detail: "wrong_type" }]);
    }
  });

  it("take a file list of 60,000 files, more than one call to the core carries whole, read in pieces", async () => {
    const person = await newPerson();
    await takeIn(person);
    const files = Array.from({ length: 60_000 }, (_, index) => ({ hash: sha256Of(encoder.encode(`file ${index}`)), size: 1 + index }));
    const list = ok(person.crypto.packageFileList(files)).bytes;
    expect(list.length).toBeGreaterThan(MAX_CALL_BYTES);
    const listId = packageBlobId({ package: freshNonce(), part: "list" });
    expect((await accepted(host(person, request("PUT", blobPath(listId), list)))).json).toMatchObject({ scope: "core", size: list.length });
    const cut = list.subarray(0, list.length - 1);
    expect(refused(await send(host(person, request("PUT", blobPath(packageBlobId({ package: freshNonce(), part: "list" })), cut))))).toEqual([
      400,
      { error: "invalid_envelope", detail: "malformed" },
    ]);
  });

  it("from your Sylo's export of a move are its activation's, under an intent naming core, and an app writes none", async () => {
    const person = await newPerson();
    const sylo = await syloOf(person);
    const session = sessionIntent(sylo, { scopes: [{ scope: "core", epoch: 1 }] });
    expect((await register(sylo, session.intent)).status).toBe(200);
    const pkg = makePackage(person);
    const parts = pkg.parts;
    const at = backend.clock.now;
    const signed = ok(
      sylo.activation.signManifest({
        account: person.account,
        bundle: person.chain.last().head,
        package: pkg.id,
        move: new Uint8Array(32).fill(3),
        seq: 1,
        storage: 1,
        parts: parts.map((part) => ({ size: part.length, hash: sha256Of(part) })),
        at,
      }),
    ).manifest;
    const manifestId = packageBlobId({ package: pkg.id, part: "manifest" });
    // The computer's manifest is not the activation's.
    expect(refused(await send(service(sylo, request("PUT", blobPath(manifestId), pkg.manifest), { intent: session.id })))).toEqual([
      400,
      { error: "invalid_envelope", detail: "unknown_key" },
    ]);
    await accepted(service(sylo, request("PUT", blobPath(manifestId), signed), { intent: session.id }));
    await accepted(service(sylo, request("PUT", blobPath(packageBlobId({ package: pkg.id, part: 0 })), parts[0] ?? new Uint8Array()), { intent: session.id }));
    expect(refused(await send(proven(person, request("PUT", blobPath(packageBlobId({ package: pkg.id, part: 1 })), parts[1] ?? new Uint8Array()))))).toEqual([
      403,
      { error: "caller_not_allowed" },
    ]);
  });
});

describe("list_packages", () => {
  async function listAll(person: Person, limit: number): Promise<{ id: string; size: number; at: number }[]> {
    const all: { id: string; size: number; at: number }[] = [];
    let after: string | undefined;
    for (;;) {
      const query = `?limit=${limit}${after === undefined ? "" : `&after=${after}`}`;
      const page = (await accepted(host(person, request("GET", `/v1/packages${query}`)))).json as { stored: typeof all; next?: string };
      expect(page.stored.length).toBeLessThanOrEqual(limit);
      all.push(...page.stored);
      if (page.next === undefined) {
        return all;
      }
      expect(page.next).toBe(page.stored.at(-1)?.id);
      after = page.next;
    }
  }

  it("pages through the package blobs and files stored now, by id as text, tombstones and other blobs left out, until none is left", async () => {
    const person = await newPerson();
    await putFile(person, "f1");
    await takeIn(person);
    const { id, parts, manifest } = makePackage(person);
    const files = [storeFile(person, "one"), storeFile(person, "two")];
    const list = fileList(
      person,
      files.map((file) => file.bytes),
    );
    const blobs = new Map<string, Uint8Array>([
      ...parts.map((part, index) => [packageBlobId({ package: id, part: index }), part] as const),
      [packageBlobId({ package: id, part: "manifest" }), manifest],
      [packageBlobId({ package: id, part: "list" }), list],
      ...files.map((file) => [file.id, file.bytes] as const),
    ]);
    for (const [blob, bytes] of blobs) {
      await accepted(host(person, request("PUT", blobPath(blob), bytes)));
    }
    const ids = [...blobs.keys()].sort();
    const expected = ids.map((blob) => ({ id: blob, size: blobs.get(blob)?.length, at: backend.clock.now }));
    expect(await listAll(person, 1000)).toEqual(expected);
    expect(await listAll(person, 2)).toEqual(expected);
    expect(await listAll(person, 1)).toEqual(expected);
    // An app reads the same; a page after the last id is empty.
    expect((await accepted(asApp(person, request("GET", "/v1/packages")))).json).toEqual({ stored: expected });
    expect((await accepted(host(person, request("GET", `/v1/packages?after=${ids.at(-1)}`)))).json).toEqual({ stored: [] });
    // A deleted one is left out.
    const [gone = "", ...rest] = ids;
    await accepted(host(person, request("DELETE", deleteTarget(gone))));
    expect((await listAll(person, 2)).map((entry) => entry.id)).toEqual(rest);
    // What turning backups off does: delete every listed one, listing again until the list is empty.
    for (const entry of await listAll(person, 1000)) {
      await accepted(host(person, request("DELETE", deleteTarget(entry.id))));
    }
    expect((await accepted(host(person, request("GET", "/v1/packages")))).json).toEqual({ stored: [] });
    // The blob the cloud left is no package's.
    expect((await send(host(person, request("GET", blobPath("f1"))))).status).toBe(200);
  });

  it("answers for an account whose Sylo is in the cloud, refuses a service request and a limit out of range, and never limits the count", async () => {
    const person = await newPerson();
    expect((await accepted(asApp(person, request("GET", "/v1/packages")))).json).toEqual({ stored: [] });
    const sylo = await syloOf(person);
    const session = sessionIntent(sylo, { scopes: [{ scope: "core", epoch: 1 }] });
    expect((await register(sylo, session.intent)).status).toBe(200);
    // From 1.28 your Sylo lists them under an intent naming `core` (rule 171), and never without one.
    expect(refused(await send(service(sylo, request("GET", "/v1/packages"))))).toEqual([403, { error: "intent_required" }]);
    expect((await accepted(service(sylo, request("GET", "/v1/packages"), { intent: session.id }))).json).toEqual({ stored: [] });
    for (const query of ["limit=0", "limit=1001", "limit=01"]) {
      expect(refused(await send(asApp(person, request("GET", `/v1/packages?${query}`))))).toEqual([400, { error: "invalid_request" }]);
    }
    const counted = await newPerson();
    for (let sent = 0; sent < 100; sent++) {
      await accepted(asApp(counted, request("GET", "/v1/packages")));
    }
  });
});

describe("the computer's own requests", () => {
  it("append Unlock Log entries as host, ask for notifications, pass on cancels, and delete what the cloud left, deletes only", async () => {
    const person = await newPerson();
    await putRecord(person, "core", "left-1");
    await putRecord(person, "conversation", "left-2");
    await putRecord(person, "vault", "login-1");
    await putFile(person, "f1");
    const sylo = await syloOf(person);
    const session = sessionIntent(sylo);
    await takeIn(person);
    const now = backend.clock.now;
    const entry = ok(person.device.logEntry({ chain: person.chain, intent: session.intent, at: now, now })).envelope;
    const appended = await accepted(host(person, json("POST", "/v1/unlock-log", { id: encodeBase64url(freshNonce()), envelope: encodeBase64url(entry) })));
    expect(appended.json).toMatchObject({ seq: 1 });
    const log = await accepted(asApp(person, request("GET", "/v1/unlock-log")));
    expect(log.json?.entries).toMatchObject([{ seq: 1, writer: "host" }]);
    const { rows } = await backend.pool.query("SELECT cap FROM api.unlock_log WHERE user_id = $1", [person.user.user]);
    expect(rows).toEqual([{ cap: "service" }]);
    expect((await accepted(host(person, json("POST", "/v1/notify", { kind: "message" })))).json).toEqual({ tokens: 0, sent: 0 });
    // But not a chat's alert: the edge alone asks for one (rule 238), and no chat of a home account takes a message.
    const chat = { kind: "chat", alert: Buffer.alloc(2304).toString("base64url") };
    expect(refused(await send(host(person, json("POST", "/v1/notify", chat))))).toEqual([409, { error: "home_account" }]);
    const statement = ok(
      person.device.sign(
        "cancel",
        { account: person.account, bundle: person.chain.last().head, at: now, routine: encodeBase64url(freshNonce()) },
        "background",
      ),
    ).signed;
    expect((await accepted(host(person, json("POST", "/v1/cancels", { cancel: encodeBase64url(statement) })))).json).toMatchObject({ recorded: true });
    // A put, a re-wrap's place or a change in the vault is the home's to keep at home.
    const ctx = recordContext("core", "memory", "left-1", 2);
    const envelope = ok(person.device.seal({ chain: person.chain, scope: "core", ctx, plaintext: encoder.encode("x"), now })).envelope;
    for (const changes of [
      [{ op: "put", scope: "core", kind: "memory", id: "left-1", version: 2, envelope }],
      [{ op: "delete", scope: "vault", kind: "memory", id: "login-1", version: 2 }],
    ]) {
      expect(refused(await send(host(person, request("POST", "/v1/changesets", changeset(changes)))))).toEqual([409, { error: "home_account" }]);
    }
    expect(refused(await send(host(person, request("PUT", blobPath("f2"), envelope))))).toEqual([409, { error: "home_account" }]);
    await accepted(
      host(
        person,
        request(
          "POST",
          "/v1/changesets",
          changeset([
            { op: "delete", scope: "core", kind: "memory", id: "left-1", version: 2 },
            { op: "delete", scope: "conversation", kind: "memory", id: "left-2", version: 2 },
          ]),
        ),
      ),
    );
    await accepted(host(person, request("DELETE", deleteTarget("f1"))));
    expect((await accepted(host(person, request("GET", "/v1/records/core/memory")))).json?.records).toEqual([]);
    expect(refused(await send(host(person, request("GET", blobPath("f1")))))).toEqual([404, { error: "blob_not_found" }]);
    // The deletions keep their rows, so no version is written twice if the Sylo moves back.
    const kept = await backend.pool.query("SELECT scope, version, envelope IS NULL AS deleted FROM api.records WHERE user_id = $1 ORDER BY scope", [
      person.user.user,
    ]);
    expect(kept.rows).toEqual([
      { scope: "conversation", version: 2, deleted: true },
      { scope: "core", version: 2, deleted: true },
      { scope: "vault", version: 1, deleted: false },
    ]);
  });

  it("are logged by their route, status and caller kind, never by the proof, the nonce or the device", async () => {
    const person = await newPerson();
    await takeIn(person);
    const sent = host(person, GET_BUNDLE);
    await accepted(sent);
    const line = backend.logged.filter((logged) => logged.event === "request").at(-1);
    expect(line?.fields).toMatchObject({ route: "get_bundle", caller: "host", status: 200 });
    const text = JSON.stringify(line?.fields);
    for (const [name, value] of sent.headers ?? []) {
      if (name.startsWith("sylo-") && name !== "sylo-time") {
        expect(text).not.toContain(value);
      }
    }
    expect(text).not.toContain(encodeBase64url(person.device.info().id));
  });
});

/** A record envelope of `scope` at `version`, sealed by the person's device: what a computer's store keeps, and puts back. */
function recordEnvelope(person: Person, scope: string, id: string, version: number, text = id): Uint8Array {
  const ctx = recordContext(scope, "memory", id, version);
  return ok(person.device.seal({ chain: person.chain, scope, ctx, plaintext: encoder.encode(text), now: backend.clock.now })).envelope;
}

/** Your Sylo back in the cloud, its session naming every scope it puts back. */
async function backSylo(person: Person) {
  const sylo = await syloOf(person);
  const session = sessionIntent(sylo, {
    scopes: [
      { scope: "conversation", epoch: 1 },
      { scope: "core", epoch: 1 },
    ],
  });
  expect((await register(sylo, session.intent)).status).toBe(200);
  return { sylo, id: session.id };
}

function backRecords(records: readonly { scope: string; id: string; envelope: Uint8Array }[]): RawRequest {
  return json("POST", "/v1/back/records", { records: records.map((record) => ({ ...record, kind: "memory", envelope: encodeBase64url(record.envelope) })) });
}

describe("a Sylo back in the cloud (from 1.28)", () => {
  it("lists the packages under an intent naming core once the home is dropped, and a home account's relay never does", async () => {
    const person = await newPerson();
    const back = await backSylo(person);
    await takeIn(person);
    expect(refused(await send(service(back.sylo, request("GET", "/v1/packages"), { intent: back.id })))).toEqual([409, { error: "home_account" }]);
    const made = makePackage(person);
    await accepted(host(person, request("PUT", blobPath(packageBlobId({ package: made.id, part: 0 })), made.parts[0])));
    await bringBack(person);
    const listed = await accepted(service(back.sylo, request("GET", "/v1/packages"), { intent: back.id }));
    expect((listed.json?.stored as { id: string }[] | undefined)?.map((entry) => entry.id)).toEqual([packageBlobId({ package: made.id, part: 0 })]);
    const other = sessionIntent(back.sylo, { scopes: [{ scope: "conversation", epoch: 1 }] });
    expect((await register(back.sylo, other.intent)).status).toBe(200);
    expect(refused(await send(service(back.sylo, request("GET", "/v1/packages"), { intent: other.id })))).toEqual([403, { error: "not_in_intent" }]);
  });

  it("refuses the edge's key the packages until the backend stores the head that drops the home, though the object pinned it first", async () => {
    const person = await newPerson();
    const back = await backSylo(person);
    await takeIn(person);
    const made = makePackage(person);
    const part = packageBlobId({ package: made.id, part: 0 });
    await accepted(host(person, request("PUT", blobPath(part), made.parts[0])));
    // The device signed the head that drops the home, and the cloud's object took it, but the backend hasn't stored it yet.
    const last = person.chain.last();
    const from = person.chain.home() ?? new Uint8Array();
    const at = backend.clock.now;
    const statement = ok(person.device.sign("home", { account: person.account, prev: last.head, seq: last.seq + 1, from, at }, "passcode")).signed;
    const head = ok(person.device.signHomeHead({ chain: person.chain, statement, home: null, at })).head;
    const under = (sent: RawRequest) => service(back.sylo, sent, { intent: back.id });
    expect(refused(await send(under(request("GET", "/v1/packages"))))).toEqual([409, { error: "home_account" }]);
    expect(refused(await send(under(request("GET", blobPath(part)))))).toEqual([409, { error: "home_account" }]);
    await postHead(person, head);
    expect((await accepted(under(request("GET", blobPath(part))))).body).toEqual(made.parts[0]);
  });

  it("serves what a take-in's links reach from the epoch an intent names, and never a newer epoch from an older one (from 1.29)", async () => {
    const person = await newPerson();
    await putRecord(person, "core", "kept-1");
    await putFile(person, "kept-f");
    await takeIn(person);
    await bringBack(person);
    expect(person.chain.links()).toContainEqual({ scope: "core", epoch: 1, to: 2 });
    const sylo = await syloOf(person);
    const current = sessionIntent(sylo, {
      scopes: [
        { scope: "conversation", epoch: 2 },
        { scope: "core", epoch: 2 },
      ],
    });
    expect((await register(sylo, current.intent)).status).toBe(200);
    const under = (sent: RawRequest) => service(sylo, sent, { intent: current.id });
    const record = (await accepted(under(request("GET", "/v1/records/core/memory/kept-1")))).json?.record as { withheld?: string; envelope?: string };
    expect([record.withheld, typeof record.envelope]).toEqual([undefined, "string"]);
    const listed = (await accepted(under(request("GET", "/v1/records/core/memory")))).json?.records as { withheld?: string }[];
    expect(listed.map((each) => each.withheld)).toEqual([undefined]);
    expect((await accepted(under(request("GET", blobPath("kept-f"))))).status).toBe(200);
    // Written since in the cloud, once the turned epoch is current: an intent naming only the epoch before it doesn't get it.
    backend.clock.now += 1000;
    await putRecord(person, "core", "new-1");
    const older = sessionIntent(sylo, { scopes: [{ scope: "core", epoch: 1 }] });
    expect((await register(sylo, older.intent)).status).toBe(200);
    const withheld = (await accepted(service(sylo, request("GET", "/v1/records/core/memory/new-1"), { intent: older.id }))).json?.record as {
      withheld?: string;
    };
    expect(withheld.withheld).toBe("epoch_not_granted");
  });

  it("puts a record back at its own version where the move deleted it, the same content alone at the deleted version, and nothing else", async () => {
    const person = await newPerson();
    await putRecord(person, "core", "kept");
    await putRecord(person, "core", "edited");
    await putRecord(person, "core", "mine");
    await putRecord(person, "conversation", "live");
    const original = recordEnvelope(person, "core", "kept", 1);
    // The person deletes one in the cloud, before any move: that deletion isn't the move's, and nothing brings the record back.
    await accepted(proven(person, request("POST", "/v1/changesets", changeset([{ op: "delete", scope: "core", kind: "memory", id: "mine", version: 2 }]))));
    const stored = await backend.pool.query("SELECT envelope FROM api.records WHERE user_id = $1 AND id = 'kept'", [person.user.user]);
    const keptEnvelope = new Uint8Array(stored.rows[0].envelope);
    const back = await backSylo(person);
    await takeIn(person);
    // While the account is a home account, nothing is put back.
    expect(refused(await send(service(back.sylo, backRecords([{ scope: "core", id: "kept", envelope: keptEnvelope }]), { intent: back.id })))).toEqual([
      409,
      { error: "home_account" },
    ]);
    // The computer's cleanup deletes what the cloud left (rule 166), keeping moved marks.
    await accepted(
      host(
        person,
        request(
          "POST",
          "/v1/changesets",
          changeset([
            { op: "delete", scope: "core", kind: "memory", id: "kept", version: 2 },
            { op: "delete", scope: "core", kind: "memory", id: "edited", version: 2 },
          ]),
        ),
      ),
    );
    await bringBack(person);
    const answer = await accepted(
      service(
        back.sylo,
        backRecords([
          // The same content at the deleted version comes back.
          { scope: "core", id: "kept", envelope: keptEnvelope },
          // Another content at the deleted version would give version 1 two contents: refused.
          { scope: "core", id: "edited", envelope: recordEnvelope(person, "core", "edited", 1, "something else") },
          // Deleted by the person, not the move.
          { scope: "core", id: "mine", envelope: recordEnvelope(person, "core", "mine", 3) },
          // Live: no put-back over it.
          { scope: "conversation", id: "live", envelope: recordEnvelope(person, "conversation", "live", 2) },
          // Made at home, never here: written at its own version.
          { scope: "core", id: "new", envelope: recordEnvelope(person, "core", "new", 4) },
        ]),
        { intent: back.id },
      ),
    );
    expect(answer.json).toEqual({
      taken: 2,
      refused: [
        { index: 1, code: "version_conflict", version: 2 },
        { index: 2, code: "not_moved" },
        { index: 3, code: "not_moved" },
      ],
    });
    expect(original.length).toBeGreaterThan(0);
    // The record edited at home comes back at the deletion's own version or later, which no content held.
    const edited = await accepted(
      service(back.sylo, backRecords([{ scope: "core", id: "edited", envelope: recordEnvelope(person, "core", "edited", 2, "edited") }]), { intent: back.id }),
    );
    expect(edited.json).toEqual({ taken: 1, refused: [] });
    const rows = await backend.pool.query(
      "SELECT id, version, envelope IS NOT NULL AS live, moved_version FROM api.records WHERE user_id = $1 AND scope = 'core' ORDER BY id",
      [person.user.user],
    );
    expect(rows.rows).toEqual([
      { id: "edited", version: 2, live: true, moved_version: null },
      { id: "kept", version: 1, live: true, moved_version: null },
      { id: "mine", version: 2, live: false, moved_version: null },
      { id: "new", version: 4, live: true, moved_version: null },
    ]);
    // Put back once, a record takes no second put-back: it is live now.
    const again = await accepted(service(back.sylo, backRecords([{ scope: "core", id: "kept", envelope: keptEnvelope }]), { intent: back.id }));
    expect(again.json).toEqual({ taken: 0, refused: [{ index: 0, code: "not_moved" }] });
  });

  it("names the move's deletion a record written afresh at home is below, takes it sealed again after it, and a live one is not_moved", async () => {
    const person = await newPerson();
    await putRecord(person, "core", "forked");
    await putRecord(person, "core", "rewritten");
    const back = await backSylo(person);
    const cleanup = (id: string) =>
      accepted(host(person, request("POST", "/v1/changesets", changeset([{ op: "delete", scope: "core", kind: "memory", id, version: 2 }]))));
    // A move in deletes the backend's copy, keeping its moved marks, and the Sylo comes back with nothing of it (a move without the computer).
    await takeIn(person);
    await cleanup("forked");
    await bringBack(person);
    // The next move in finds that deletion no live record, so leaves it, and deletes the other; the computer, not holding the first, writes it
    // afresh from version 1.
    await takeIn(person);
    await cleanup("rewritten");
    await bringBack(person);
    // While the cloud puts back, a device writes the other over the move's deletion, as an ordinary write may: the row is live, its marks gone.
    const written = recordEnvelope(person, "core", "rewritten", 3, "written by a device");
    await accepted(
      proven(
        person,
        request("POST", "/v1/changesets", changeset([{ op: "put", scope: "core", kind: "memory", id: "rewritten", version: 3, envelope: written }])),
      ),
    );
    const answer = await accepted(
      service(
        back.sylo,
        backRecords([
          { scope: "core", id: "forked", envelope: recordEnvelope(person, "core", "forked", 1, "written at home") },
          { scope: "core", id: "rewritten", envelope: recordEnvelope(person, "core", "rewritten", 1) },
        ]),
        { intent: back.id },
      ),
    );
    expect(answer.json).toEqual({
      taken: 0,
      refused: [
        { index: 0, code: "version_conflict", version: 2 },
        { index: 1, code: "not_moved" },
      ],
    });
    // Sealed again at the version after the deletion it was below, the computer's content is written there, and the marks go.
    const resealed = await accepted(
      service(back.sylo, backRecords([{ scope: "core", id: "forked", envelope: recordEnvelope(person, "core", "forked", 3, "written at home") }]), {
        intent: back.id,
      }),
    );
    expect(resealed.json).toEqual({ taken: 1, refused: [] });
    const rows = await backend.pool.query(
      "SELECT id, version, envelope IS NOT NULL AS live, moved_version FROM api.records WHERE user_id = $1 AND scope = 'core' ORDER BY id",
      [person.user.user],
    );
    expect(rows.rows).toEqual([
      { id: "forked", version: 3, live: true, moved_version: null },
      { id: "rewritten", version: 3, live: true, moved_version: null },
    ]);
  });

  it("puts a blob back over the move's tombstone only with the content it deleted, and never over another's", async () => {
    const person = await newPerson();
    const moved = await putFile(person, "moved-file");
    const changed = await putFile(person, "changed-file");
    await putFile(person, "deleted-file");
    await accepted(proven(person, request("DELETE", deleteTarget("deleted-file"))));
    const back = await backSylo(person);
    await takeIn(person);
    await accepted(host(person, request("DELETE", deleteTarget("moved-file"))));
    await accepted(host(person, request("DELETE", deleteTarget("changed-file"))));
    await bringBack(person);
    const put = (id: string, bytes: Uint8Array) => send(service(back.sylo, request("PUT", `/v1/back/blobs/${id}`, bytes), { intent: back.id }));
    const brought = await put("moved-file", moved);
    expect([brought.status, brought.json?.id]).toEqual([200, "moved-file"]);
    expect((await accepted(asApp(person, request("GET", blobPath("moved-file"))))).body).toEqual(moved);
    // Another content under a tombstone the move left: refused, so the id never names two contents.
    const other = ok(
      person.device.seal({
        chain: person.chain,
        scope: "core",
        ctx: { use: "blob", scope: "core", id: "changed-file" },
        plaintext: encoder.encode("other"),
        now: backend.clock.now,
      }),
    ).envelope;
    expect(changed.length).toBeGreaterThan(0);
    expect(refused(await put("changed-file", other))).toEqual([409, { error: "blob_exists" }]);
    // A tombstone the person made: refused, whatever the bytes.
    const deleted = ok(
      person.device.seal({
        chain: person.chain,
        scope: "core",
        ctx: { use: "blob", scope: "core", id: "deleted-file" },
        plaintext: encoder.encode("x"),
        now: backend.clock.now,
      }),
    ).envelope;
    expect(refused(await put("deleted-file", deleted))).toEqual([409, { error: "blob_exists" }]);
    // A blob the computer made, never here: stored as new; a package's id is never put back this way.
    const fresh = ok(
      person.device.seal({
        chain: person.chain,
        scope: "core",
        ctx: { use: "blob", scope: "core", id: "fresh-file" },
        plaintext: encoder.encode("y"),
        now: backend.clock.now,
      }),
    ).envelope;
    expect((await put("fresh-file", fresh)).status).toBe(200);
    expect(refused(await put(packageBlobId({ package: freshNonce(), part: 0 }), fresh))).toEqual([400, { error: "wrong_context" }]);
  });

  it("stores box pieces from the computer alone, at most 32 MiB each, as package blobs", async () => {
    const person = await newPerson();
    await takeIn(person);
    const piece = `pkb-${encodeBase64url(freshNonce())}-0`;
    const bytes = encoder.encode("the box's sealed bytes");
    expect((await accepted(host(person, request("PUT", blobPath(piece), bytes)))).json).toMatchObject({ id: piece, scope: "core" });
    expect((await accepted(host(person, request("PUT", blobPath(piece), bytes)))).json).toMatchObject({ id: piece });
    expect(refused(await send(host(person, request("PUT", blobPath(piece), encoder.encode("other bytes")))))).toEqual([409, { error: "blob_exists" }]);
    const listed = await accepted(asApp(person, request("GET", "/v1/packages")));
    expect((listed.json?.stored as { id: string }[] | undefined)?.map((entry) => entry.id)).toEqual([piece]);
    expect(refused(await send(proven(person, request("PUT", blobPath(`pkb-${encodeBase64url(freshNonce())}-1`), bytes))))).toEqual([
      409,
      { error: "home_account" },
    ]);
  });
});
