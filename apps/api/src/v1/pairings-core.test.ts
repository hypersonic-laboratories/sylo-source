// Pairings against the real backend and crypto core (rules 132 to 141): place tokens the edge's service key signs, a browser's grant a device
// signs with a presence key, its deposit, the companion session and the login's signer, and a new device's head and registration.
import { generateKeyPairSync } from "node:crypto";
import type { DevDevice, KeyRelease, ServiceKey, SyloCrypto, TapeMap } from "@sylo/crypto";
import { parseSessionToken } from "@sylo/protocol/api/session-token";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { parseKeySet } from "@sylo/protocol/keyrelease/key-set";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bearer, json, type RawRequest, startBackend, type TestBackend } from "../test/backend.ts";
import { instance, realCore, serviceKeyFor } from "../test/core.ts";
import { sha256Of } from "../test/fake-requests.ts";
import { b64, bytesOf, joinerMakes, joinerSend, poll } from "../test/pairing.ts";
import { asApp, enrollPerson, HOUR, ok, type Person, proven, request } from "../test/sylo.ts";

let backend: TestBackend;
let worker: KeyRelease;
let edgeKey: ServiceKey;
let releaseKey: ServiceKey;
let people = 0;

beforeAll(async () => {
  const crypto = await instance("local");
  worker = crypto.importKeyRelease(crypto.createKeyRelease().master);
  const set = parseKeySet(
    JSON.stringify({
      env: "local",
      generations: [{ generation: 1, sign: encodeBase64url(worker.signPk), recipient: encodeBase64url(worker.recipientPk), kem: 32 }],
    }),
    "local",
  );
  backend = await startBackend({
    core: await realCore(),
    keyreleaseKeySet: set,
    devNames: Array.from({ length: 30 }, (_, index) => `dev-${index + 1}`),
  });
  edgeKey = await serviceKeyFor(backend.serviceKey.seed);
  releaseKey = await serviceKeyFor(backend.keyreleaseKey.seed);
});
afterAll(() => backend.close());

/** A person whose dev device enrolled and registered itself. */
async function registered(): Promise<Person> {
  people += 1;
  const person = await enrollPerson(backend, `dev-${people}`);
  const target = `/v1/devices/${encodeBase64url(person.device.info().id)}`;
  expect((await backend.send(proven(person, json("PUT", target, { platform: "ios" })))).status).toBe(200);
  return person;
}

/** An app write with a request proof the person's device signs with its presence key, as a device's approval needs, or with `role` (rule 136). */
function presence(person: Person, sent: RawRequest, role: "passcode" | "background" = "passcode"): RawRequest {
  const body = typeof sent.body === "string" ? new TextEncoder().encode(sent.body) : (sent.body ?? new Uint8Array());
  const digest = person.crypto.requestDigest({ method: sent.method, target: sent.target, bodyDigest: sha256Of(body) });
  const members = { account: person.account, bundle: person.chain.last().head, request: digest, at: backend.clock.now };
  const proof = ok(person.device.sign("request-proof", members, role)).signed;
  return { ...sent, headers: [...(sent.headers ?? []), bearer(person.user.token), ["sylo-proof", encodeBase64url(proof)]] };
}

/** A place token as the edge's `edge_place` answers it, signed with the edge's service key at the backend's clock. */
function place(key: ServiceKey = edgeKey, name = "edge-1") {
  return key.signPlace({ key: name, at: backend.clock.now, country: "DE", region: "Berlin", city: "Berlin" });
}

/** A browser's session key: the public half of a P-256 key pair, uncompressed, as WebCrypto exports it. */
function sessionKey(): Uint8Array {
  const jwk = generateKeyPairSync("ec", { namedCurve: "P-256" }).publicKey.export({ format: "jwk" });
  return Uint8Array.from([4, ...Buffer.from(String(jwk.x), "base64url"), ...Buffer.from(String(jwk.y), "base64url")]);
}

/** A grant: a web intent for 12 hours the person's device signs, naming the browser's session key and four scopes at epoch 1. */
function grantOf(person: Person, role: "passcode" | "background" = "passcode"): { readonly intent: Uint8Array; readonly id: Uint8Array } {
  const now = backend.clock.now;
  const members: TapeMap = {
    kind: "web",
    account: person.account,
    bundle: person.chain.last().head,
    scopes: ["connectors", "conversation", "core", "files"].map((scope) => ({ scope, epoch: 1 })),
    nbf: now,
    exp: now + 12 * HOUR,
    reads: 1_000_000,
    releases: 100_000,
    browser: sessionKey(),
  };
  const intent = ok(person.device.sign("intent", members, role)).signed;
  return { intent, id: ok(person.crypto.decodeObject("intent", intent)).id };
}

function putDeposit(person: Person, intent: Uint8Array) {
  const deposit = ok(person.device.deposit({ keyreleasePk: worker.recipientPk, intent })).deposit;
  const body = JSON.stringify({ intent: encodeBase64url(intent), deposit: encodeBase64url(deposit) });
  return backend.send(proven(person, request("POST", "/v1/deposits", body)));
}

/** A joiner's pairing of `kind`, answered by the person's device and offered with `token` as its place. */
async function offered(person: Person, kind: "device" | "browser", name: string, token: unknown = place()) {
  const pairing = await joinerMakes(backend, kind, name);
  const found = await backend.send(asApp(person, request("GET", `/v1/pairings/find/${pairing.lookup}`)));
  expect(found.json).toMatchObject({ id: pairing.id, kind });
  const answered = await backend.send(proven(person, json("POST", `/v1/pairings/${pairing.id}/answer`, { share: b64(bytesOf(`${name} Yb`, 32)) })));
  expect(answered.json).toEqual({});
  const offer = await joinerSend(backend, "POST", `/v1/pairings/${pairing.id}/offer`, {
    ticket: pairing.ticket,
    offer: b64(bytesOf(`${name} offer`, 90)),
    place: token,
  });
  return { pairing, offer };
}

function approve(person: Person, id: string, body: Record<string, unknown>, role: "passcode" | "background" = "passcode") {
  return backend.send(presence(person, json("POST", `/v1/pairings/${id}/approval`, { transfer: b64(bytesOf("transfer box", 300)), ...body }), role));
}

describe("a browser logs in, with the real core", () => {
  it("takes the edge's place token, a grant its device signed and deposited, and records its signer; a cancel ends it", async () => {
    const person = await registered();
    const { pairing, offer } = await offered(person, "browser", "chrome");
    expect(offer.json).toEqual({});
    const read = await backend.send(asApp(person, request("GET", `/v1/pairings/${pairing.id}`)));
    expect(read.json).toMatchObject({ state: "offered", place: { country: "DE", region: "Berlin", city: "Berlin" } });

    const grant = grantOf(person);
    expect((await putDeposit(person, grant.intent)).status).toBe(200);
    expect((await approve(person, pairing.id, { grant: encodeBase64url(grant.intent) })).json).toEqual({});
    const claimed = await poll(backend, pairing);
    const session = claimed.json?.session as { readonly backendToken: string; readonly edgeToken: string };
    const edge = parseSessionToken(session.edgeToken);
    expect(edge.ok && edge.claims.grant).toBe(encodeBase64url(grant.id));

    const device = encodeBase64url(person.device.info().id);
    const listed = await backend.send(asApp(person, request("GET", "/v1/devices")));
    expect(listed.json?.logins).toEqual([
      { grant: encodeBase64url(grant.id), by: device, at: backend.clock.now, exp: backend.clock.now + 12 * HOUR, seen: expect.any(Number) },
    ]);

    const statement = ok(
      person.device.sign("cancel", { account: person.account, bundle: person.chain.last().head, at: backend.clock.now, intent: grant.id }, "background"),
    ).signed;
    const cancel = await backend.send(asApp(person, request("POST", "/v1/cancels", JSON.stringify({ cancel: encodeBase64url(statement) }))));
    expect(cancel.json).toEqual({ intent: encodeBase64url(grant.id), recorded: true });
    const after = await backend.send(asApp(person, request("GET", "/v1/devices")));
    expect(after.json?.logins).toMatchObject([{ end: "cancelled" }]);
    const report = json("POST", "/v1/feedback", { kind: "issue", text: "Blank page", build: { platform: "web", version: "1.0.0" } }, [
      bearer(session.backendToken),
    ]);
    expect((await backend.send(report)).json).toEqual({ error: "unauthenticated" });
  });

  it("refuses a place token the key-release Worker's key signed, and a grant with no deposit", async () => {
    const person = await registered();
    const refused = await offered(person, "browser", "firefox", place(releaseKey, "keyrelease-1"));
    expect(refused.offer.json).toEqual({ error: "place_refused" });
    const { pairing, offer } = await offered(person, "browser", "safari");
    expect(offer.json).toEqual({});
    expect((await approve(person, pairing.id, { grant: encodeBase64url(grantOf(person).intent) })).json).toEqual({ error: "deposit_not_found" });
  });

  it("takes a web grant its device's background key signed, with a background key's proof, and no prompt-bearing key is needed", async () => {
    const person = await registered();
    const { pairing } = await offered(person, "browser", "edge");
    const grant = grantOf(person, "background");
    expect((await putDeposit(person, grant.intent)).status).toBe(200);
    expect((await approve(person, pairing.id, { grant: encodeBase64url(grant.intent) }, "background")).json).toEqual({});
    const claimed = await poll(backend, pairing);
    const session = claimed.json?.session as { readonly edgeToken: string };
    const edge = parseSessionToken(session.edgeToken);
    expect(edge.ok && edge.claims.grant).toBe(encodeBase64url(grant.id));
    const device = encodeBase64url(person.device.info().id);
    expect((await backend.send(asApp(person, request("GET", "/v1/devices")))).json?.logins).toMatchObject([{ grant: encodeBase64url(grant.id), by: device }]);
  });

  it("still asks a presence key's proof to add a device: a background key's proof is refused, a presence key's is not", async () => {
    const person = await registered();
    const { pairing } = await offered(person, "device", "second phone");
    const device = encodeBase64url(bytesOf("a new device", 16));
    const refused = await approve(person, pairing.id, { device }, "background");
    expect(refused.status).toBe(401);
    expect(refused.json).toMatchObject({ error: "proof_refused", detail: "wrong_key_role" });
    expect((await approve(person, pairing.id, { device })).json).toEqual({});
  });
});

/** Stores the next head as the person's app posts it, then takes it into their device's own chain. */
async function postHead(person: Person, head: Uint8Array): Promise<void> {
  const posted = await backend.send(asApp(person, json("POST", "/v1/bundle", { head: encodeBase64url(head) })));
  expect([posted.status, posted.json?.error]).toEqual([200, undefined]);
  ok(person.chain.extend(head));
  person.heads.push(head);
}

/**
 * The next head: the Sylo taken in to the person's device as their computer, its presence key signing the home statement, or with `cloud`
 * brought back from it (crypto objects rules 265 and 266).
 */
function homeHead(person: Person, to: "computer" | "cloud"): Uint8Array {
  const last = person.chain.last();
  const at = backend.clock.now;
  const id = person.device.info().id;
  const move = to === "computer" ? { to: id } : { from: person.chain.home() ?? new Uint8Array() };
  const statement = ok(person.device.sign("home", { account: person.account, prev: last.head, seq: last.seq + 1, ...move, at }, "passcode")).signed;
  return ok(person.device.signHomeHead({ chain: person.chain, statement, home: to === "computer" ? id : null, at })).head;
}

/** Waits until `count` of this database's connections wait on a lock. */
async function waitingOnLocks(count: number): Promise<void> {
  for (let tries = 0; tries < 500; tries += 1) {
    const { rows } = await backend.pool.query(
      "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
    );
    if (rows[0].n >= count) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`never ${count} waiting on a lock`);
}

async function registeredIntents(person: Person, id: Uint8Array): Promise<number> {
  const { rows } = await backend.pool.query("SELECT count(*)::int AS n FROM api.intents WHERE user_id = $1 AND id = $2", [person.user.user, id]);
  return rows[0].n;
}

describe("a browser logs in while the Sylo lives on the person's computer (rules 136 and 163)", () => {
  it("is approved with no deposit, its grant registered, its login listed and its session given; a deposit is still refused", async () => {
    const person = await registered();
    await postHead(person, homeHead(person, "computer"));
    const { pairing } = await offered(person, "browser", "home chrome");
    const grant = grantOf(person, "background");
    expect((await putDeposit(person, grant.intent)).json).toEqual({ error: "home_account" });
    expect((await approve(person, pairing.id, { grant: encodeBase64url(grant.intent) }, "background")).json).toEqual({});
    expect(await registeredIntents(person, grant.id)).toBe(1);
    const claimed = await poll(backend, pairing);
    const session = claimed.json?.session as { readonly edgeToken: string };
    const edge = parseSessionToken(session.edgeToken);
    expect(edge.ok && edge.claims.grant).toBe(encodeBase64url(grant.id));
    const device = encodeBase64url(person.device.info().id);
    expect((await backend.send(asApp(person, request("GET", "/v1/devices")))).json?.logins).toMatchObject([{ grant: encodeBase64url(grant.id), by: device }]);
    const { rows } = await backend.pool.query("SELECT count(*)::int AS n FROM api.deposits WHERE user_id = $1", [person.user.user]);
    expect(rows[0].n).toBe(0);
  });

  it("needs the deposit again once the Sylo is back in the cloud", async () => {
    const person = await registered();
    await postHead(person, homeHead(person, "computer"));
    await postHead(person, homeHead(person, "cloud"));
    const { pairing } = await offered(person, "browser", "back chrome");
    const grant = grantOf(person, "background");
    expect((await approve(person, pairing.id, { grant: encodeBase64url(grant.intent) }, "background")).json).toEqual({ error: "deposit_not_found" });
    expect(await registeredIntents(person, grant.id)).toBe(0);
    expect((await putDeposit(person, grant.intent)).status).toBe(200);
    expect((await approve(person, pairing.id, { grant: encodeBase64url(grant.intent) }, "background")).json).toEqual({});
  });

  it("decides under the user's row lock: a head naming the home stored while the approval waits for it lets it in with no deposit", async () => {
    const person = await registered();
    const { pairing } = await offered(person, "browser", "racing chrome");
    const grant = grantOf(person, "background");
    const head = homeHead(person, "computer");
    const holder = await backend.pool.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT 1 FROM api.users WHERE id = $1 FOR UPDATE", [person.user.user]);
      // The head's store queues for the row first, then the approval behind it: the approval reads the chain only once the head is in.
      const stored = postHead(person, head);
      await waitingOnLocks(1);
      const approved = approve(person, pairing.id, { grant: encodeBase64url(grant.intent) }, "background");
      await waitingOnLocks(2);
      await holder.query("COMMIT");
      await stored;
      expect((await approved).json).toEqual({});
    } finally {
      // A test that failed before its COMMIT must not hand the pool a connection that still holds the user's row.
      await holder.query("ROLLBACK").catch(() => undefined);
      holder.release();
    }
  });

  it("decides under the user's row lock: a head bringing the Sylo back stored while the approval waits for it refuses one with no deposit", async () => {
    const person = await registered();
    await postHead(person, homeHead(person, "computer"));
    const { pairing } = await offered(person, "browser", "leaving chrome");
    const grant = grantOf(person, "background");
    const head = homeHead(person, "cloud");
    const holder = await backend.pool.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT 1 FROM api.users WHERE id = $1 FOR UPDATE", [person.user.user]);
      const stored = postHead(person, head);
      await waitingOnLocks(1);
      const approved = approve(person, pairing.id, { grant: encodeBase64url(grant.intent) }, "background");
      await waitingOnLocks(2);
      await holder.query("COMMIT");
      await stored;
      expect((await approved).json).toEqual({ error: "deposit_not_found" });
    } finally {
      // A test that failed before its COMMIT must not hand the pool a connection that still holds the user's row.
      await holder.query("ROLLBACK").catch(() => undefined);
      holder.release();
    }
  });
});

/**
 * The head that adds `entry` after the person's newest, as the approving phone makes it: a device-change statement signed with `signer`'s
 * presence key, carried by a head the person's identity key signs (crypto objects rules 111 and 114).
 */
function addingHead(
  person: Person,
  entry: TapeMap,
  signer: DevDevice = person.device,
  made: { readonly role?: "passcode" | "background"; readonly at?: number } = {},
): Uint8Array {
  const at = made.at ?? backend.clock.now;
  const change = ok(person.chain.changeMembers({ add: entry, at }));
  const statement = ok(signer.sign("device-change", change.members, made.role ?? "passcode")).signed;
  return ok(person.device.signChangeHead({ chain: person.chain, statement, entry, at })).head;
}

/**
 * The head that adds `entry` with a statement `signer` signs with `role`, put together here and signed with the identity key: what
 * `signChangeHead` refuses to make when the core would refuse the statement, so a test can send what an attacker would.
 */
function craftedHead(person: Person, entry: TapeMap, signer: DevDevice, role: "passcode" | "background"): Uint8Array {
  const at = backend.clock.now;
  const change = ok(person.chain.changeMembers({ add: entry, at }));
  const statement = ok(signer.sign("device-change", change.members, role)).signed;
  const last = person.chain.last();
  const members: TapeMap = {
    seq: last.seq + 1,
    account: person.account,
    prev: last.head,
    at,
    devices: [person.device.deviceEntry(), entry].sort((a, b) => Buffer.compare(a.id as Uint8Array, b.id as Uint8Array)),
    scopes: person.epochs.map((epoch) => person.device.epochEntry(epoch)),
    ext: { change: statement, ...(last.vault === null ? {} : { vault: last.vault }) },
  };
  return ok(person.device.signHead(members)).head;
}

/** The head that lists `entry` after the person's newest, signed with the identity key alone: it carries no statement (crypto objects rule 115). */
function bareHead(person: Person, entry: TapeMap): Uint8Array {
  const last = person.chain.last();
  const members: TapeMap = {
    seq: last.seq + 1,
    account: person.account,
    prev: last.head,
    at: backend.clock.now,
    devices: [person.device.deviceEntry(), entry].sort((a, b) => Buffer.compare(a.id as Uint8Array, b.id as Uint8Array)),
    scopes: person.epochs.map((epoch) => person.device.epochEntry(epoch)),
    ...(last.vault === null ? {} : { ext: { vault: last.vault } }),
  };
  return ok(person.device.signHead(members)).head;
}

describe("a device is approved with one presence signature, with the real core", () => {
  let joinings = 0;
  async function joining(person: Person) {
    const crypto: SyloCrypto = await instance(backend.environment);
    const joiner: DevDevice = crypto.createDevDevice();
    joinings += 1;
    const { pairing } = await offered(person, "device", `one-prompt ${joinings}`);
    return { joiner, id: encodeBase64url(joiner.info().id), pairing, entry: joiner.deviceEntry() };
  }

  const signedWith = (person: Person, id: string, body: Record<string, unknown>, role: "passcode" | "background") => approve(person, id, body, role);

  it("takes a background key's proof when the head adds exactly that device, and the new device then stores that very head", async () => {
    const person = await registered();
    const { joiner, id, pairing, entry } = await joining(person);
    const head = addingHead(person, entry);
    const approved = await signedWith(person, pairing.id, { device: id, head: b64(head) }, "background");
    expect(approved.json).toEqual({});
    const session = (await poll(backend, pairing)).json?.session as { readonly backendToken: string };
    const posted = await backend.send({
      method: "POST",
      target: "/v1/bundle",
      headers: [bearer(session.backendToken)],
      body: JSON.stringify({ head: b64(head) }),
    });
    expect(posted.status).toBe(200);
    ok(person.chain.extend(head));
    const registeredJoiner = json("PUT", `/v1/devices/${id}`, { platform: "android" });
    const digest = person.crypto.requestDigest({
      method: registeredJoiner.method,
      target: registeredJoiner.target,
      bodyDigest: sha256Of(new TextEncoder().encode(String(registeredJoiner.body))),
    });
    const proof = ok(
      joiner.sign("request-proof", { account: person.account, bundle: person.chain.last().head, request: digest, at: backend.clock.now }, "background"),
    ).signed;
    expect(
      (await backend.send({ ...registeredJoiner, headers: [...(registeredJoiner.headers ?? []), bearer(session.backendToken), ["sylo-proof", b64(proof)]] }))
        .status,
    ).toBe(200);
  });

  it("takes a presence key's proof with the head too, and still takes it with no head, as an app before this version sends it", async () => {
    const person = await registered();
    const first = await joining(person);
    expect((await signedWith(person, first.pairing.id, { device: first.id, head: b64(addingHead(person, first.entry)) }, "passcode")).json).toEqual({});
    const second = await joining(person);
    expect((await signedWith(person, second.pairing.id, { device: second.id }, "passcode")).json).toEqual({});
  });

  it("refuses a background key's proof with no head, as before", async () => {
    const person = await registered();
    const { id, pairing } = await joining(person);
    const refused = await signedWith(person, pairing.id, { device: id }, "background");
    expect(refused.status).toBe(401);
    expect(refused.json).toMatchObject({ error: "proof_refused", detail: "wrong_key_role" });
  });

  it("refuses a head that adds another device than the one named", async () => {
    const person = await registered();
    const { id, pairing } = await joining(person);
    const other = (await instance(backend.environment)).createDevDevice();
    const refused = await signedWith(person, pairing.id, { device: id, head: b64(addingHead(person, other.deviceEntry())) }, "background");
    expect(refused.status).toBe(401);
    expect(refused.json).toMatchObject({ error: "proof_refused", detail: "change_mismatch" });
    const stored = await backend.send(asApp(person, request("GET", `/v1/pairings/${pairing.id}`)));
    expect(stored.json).toMatchObject({ state: "offered" });
  });

  it("refuses a head that adds the device and another with it", async () => {
    const person = await registered();
    const { id, pairing, entry } = await joining(person);
    const other = (await instance(backend.environment)).createDevDevice();
    const last = person.chain.last();
    const devices = [person.device.deviceEntry(), entry, other.deviceEntry()].sort((a, b) => Buffer.compare(a.id as Uint8Array, b.id as Uint8Array));
    const members: TapeMap = {
      seq: last.seq + 1,
      account: person.account,
      prev: last.head,
      at: backend.clock.now,
      devices,
      scopes: person.epochs.map((epoch) => person.device.epochEntry(epoch)),
      ...(last.vault === null ? {} : { ext: { vault: last.vault } }),
    };
    const head = ok(person.device.signHead(members)).head;
    const refused = await signedWith(person, pairing.id, { device: id, head: b64(head) }, "background");
    expect(refused.json).toMatchObject({ error: "proof_refused", detail: "change_mismatch" });
  });

  it("refuses a head that does not extend the newest head", async () => {
    const person = await registered();
    const { id, pairing, entry } = await joining(person);
    const head = addingHead(person, entry);
    // Another head lands first, so the one the person signed no longer follows the newest.
    const last = person.chain.last();
    const sibling = ok(
      person.device.signHead({
        seq: last.seq + 1,
        account: person.account,
        prev: last.head,
        at: backend.clock.now,
        devices: [person.device.deviceEntry()],
        scopes: person.epochs.map((epoch) => person.device.epochEntry(epoch)),
        ...(last.vault === null ? {} : { ext: { vault: last.vault } }),
      }),
    ).head;
    const landed = await backend.send({
      method: "POST",
      target: "/v1/bundle",
      headers: [bearer(person.user.token)],
      body: JSON.stringify({ head: b64(sibling) }),
    });
    expect(landed.status).toBe(200);
    const refused = await signedWith(person, pairing.id, { device: id, head: b64(head) }, "background");
    expect(refused.status).toBe(401);
    expect(refused.json).toMatchObject({ error: "proof_refused", detail: "chain_broken" });
  });

  it("refuses a head with no presence statement", async () => {
    const person = await registered();
    const { id, pairing, entry } = await joining(person);
    const refused = await signedWith(person, pairing.id, { device: id, head: b64(bareHead(person, entry)) }, "background");
    expect(refused.status).toBe(401);
    expect(refused.json).toMatchObject({ error: "proof_refused", detail: "wrong_key_role" });
  });

  it("refuses a head whose statement another device of the account signed", async () => {
    const person = await registered();
    const crypto: SyloCrypto = await instance(backend.environment);
    // A second device joins first, with a presence statement of the person's own.
    const second = crypto.createDevDevice();
    const joined = addingHead(person, second.deviceEntry());
    expect(
      (await backend.send({ method: "POST", target: "/v1/bundle", headers: [bearer(person.user.token)], body: JSON.stringify({ head: b64(joined) }) })).status,
    ).toBe(200);
    ok(person.chain.extend(joined));
    person.heads.push(joined);
    const { id, pairing, entry } = await joining(person);
    // The head for the third is signed with the second device's presence key; the proof comes from the first.
    const refused = await signedWith(person, pairing.id, { device: id, head: b64(addingHead(person, entry, second)) }, "background");
    expect(refused.status).toBe(401);
    expect(refused.json).toMatchObject({ error: "proof_refused", detail: "wrong_device" });
  });

  it("refuses a head whose statement the approver's own background key signed: one fingerprint cannot be skipped altogether", async () => {
    const person = await registered();
    const { id, pairing, entry } = await joining(person);
    const head = craftedHead(person, entry, person.device, "background");
    const refused = await signedWith(person, pairing.id, { device: id, head: b64(head) }, "background");
    expect(refused.status).toBe(401);
    expect(refused.json).toMatchObject({ error: "proof_refused", detail: "wrong_key_role" });
    const stored = await backend.send(asApp(person, request("GET", `/v1/pairings/${pairing.id}`)));
    expect(stored.json).toMatchObject({ state: "offered" });
  });

  it("refuses a head whose statement the joining device signed for itself", async () => {
    const person = await registered();
    const { id, joiner, pairing, entry } = await joining(person);
    const refused = await signedWith(person, pairing.id, { device: id, head: b64(craftedHead(person, entry, joiner, "passcode")) }, "background");
    expect(refused.status).toBe(401);
    expect(refused.json).toMatchObject({ error: "proof_refused", detail: "unknown_key" });
  });

  it("takes a head for one pairing only: the second pairing with the same head is refused, and the first still joins", async () => {
    const person = await registered();
    const first = await joining(person);
    const second = await joining(person);
    const head = b64(addingHead(person, first.entry));
    expect((await signedWith(person, first.pairing.id, { device: first.id, head }, "background")).json).toEqual({});
    const reused = await signedWith(person, second.pairing.id, { device: first.id, head }, "background");
    expect(reused.status).toBe(401);
    expect(reused.json).toMatchObject({ error: "proof_refused", detail: "head_used" });
    const session = (await poll(backend, first.pairing)).json?.session as { readonly backendToken: string } | undefined;
    expect(session?.backendToken).toBeDefined();
    const none = await backend.send(asApp(person, request("GET", `/v1/pairings/${second.pairing.id}`)));
    expect(none.json).toMatchObject({ state: "offered" });
  });

  it("refuses a head whose statement was made more than two minutes before or after now", async () => {
    const person = await registered();
    backend.clock.now += 120_000;
    const { id, pairing, entry } = await joining(person);
    for (const at of [backend.clock.now - 121_000, backend.clock.now + 121_000]) {
      const refused = await signedWith(person, pairing.id, { device: id, head: b64(addingHead(person, entry, person.device, { at })) }, "background");
      expect(refused.status).toBe(401);
      expect(refused.json).toMatchObject({ error: "proof_refused", detail: "stale_statement" });
    }
    expect(
      (
        await signedWith(
          person,
          pairing.id,
          { device: id, head: b64(addingHead(person, entry, person.device, { at: backend.clock.now - 119_000 })) },
          "background",
        )
      ).json,
    ).toEqual({});
  });

  it("answers the same approval again as the first time when the chain has moved on since, as an approver whose answer was lost sends it", async () => {
    const person = await registered();
    const { id, pairing, entry } = await joining(person);
    const body = { device: id, head: b64(addingHead(person, entry)) };
    expect((await signedWith(person, pairing.id, body, "background")).json).toEqual({});
    // Another head lands first, so the one in the body no longer follows the newest.
    const last = person.chain.last();
    const sibling = ok(
      person.device.signHead({
        seq: last.seq + 1,
        account: person.account,
        prev: last.head,
        at: backend.clock.now,
        devices: [person.device.deviceEntry()],
        scopes: person.epochs.map((epoch) => person.device.epochEntry(epoch)),
        ...(last.vault === null ? {} : { ext: { vault: last.vault } }),
      }),
    ).head;
    expect(
      (await backend.send({ method: "POST", target: "/v1/bundle", headers: [bearer(person.user.token)], body: JSON.stringify({ head: b64(sibling) }) })).status,
    ).toBe(200);
    const again = await signedWith(person, pairing.id, body, "background");
    expect(again.status).toBe(200);
    expect(again.json).toEqual({});
  });

  it("answers the next request that needs the person's chain correctly after a head it refused was checked", async () => {
    const person = await registered();
    const crypto: SyloCrypto = await instance(backend.environment);
    const second = crypto.createDevDevice();
    const joined = addingHead(person, second.deviceEntry());
    expect(
      (await backend.send({ method: "POST", target: "/v1/bundle", headers: [bearer(person.user.token)], body: JSON.stringify({ head: b64(joined) }) })).status,
    ).toBe(200);
    ok(person.chain.extend(joined));
    person.heads.push(joined);
    const { id, pairing, entry } = await joining(person);
    const wrong = await signedWith(person, pairing.id, { device: id, head: b64(addingHead(person, entry, second)) }, "background");
    expect(wrong.json).toMatchObject({ error: "proof_refused", detail: "wrong_device" });
    // The core's copy of the chain went one head ahead of storage on that refusal; the next requests open it again and find the right answer.
    expect((await signedWith(person, pairing.id, { device: id, head: b64(addingHead(person, entry)) }, "background")).json).toEqual({});
    const third = await joining(person);
    expect((await signedWith(person, third.pairing.id, { device: third.id }, "passcode")).json).toEqual({});
  });

  it("refuses a head with a browser's grant", async () => {
    const person = await registered();
    const { pairing } = await offered(person, "browser", "one-prompt laptop");
    const refused = await approve(person, pairing.id, { grant: b64(grantOf(person, "background").intent), head: b64(new Uint8Array(40)) }, "background");
    expect(refused.status).toBe(400);
    expect(refused.json).toMatchObject({ error: "invalid_request" });
  });
});

const DAY = 24 * HOUR;
/** The longest a hands grant that carries `!lasting` lasts (crypto objects rule 264). */
const LASTING = 3650 * DAY;

/** A hands grant: an extension's, for 7 days, or with `lasting` for 3650 days marked `!lasting`, with no scope and no budget, naming the session key and a label. */
function handsOf(
  person: Person,
  role: "passcode" | "background" = "passcode",
  options: { readonly lasting?: boolean } = {},
): { readonly intent: Uint8Array; readonly id: Uint8Array } {
  const now = backend.clock.now;
  const members: TapeMap = {
    kind: "hands",
    account: person.account,
    bundle: person.chain.last().head,
    scopes: [],
    nbf: now,
    exp: now + (options.lasting === true ? LASTING : 7 * DAY),
    browser: sessionKey(),
    ext: options.lasting === true ? { label: "Work laptop", "!lasting": true } : { label: "Work laptop" },
  };
  const intent = ok(person.device.sign("intent", members, role)).signed;
  return { intent, id: ok(person.crypto.decodeObject("intent", intent)).id };
}

describe("an extension is paired for hands, with the real core", () => {
  it("takes a hands grant with no deposit, lists it as one, and a cancel naming it ends it", async () => {
    const person = await registered();
    const { pairing } = await offered(person, "browser", "extension");
    const hands = handsOf(person);
    expect((await approve(person, pairing.id, { grant: encodeBase64url(hands.intent) })).json).toEqual({});
    const claimed = await poll(backend, pairing);
    const session = claimed.json?.session as { readonly edgeToken: string };
    const edge = parseSessionToken(session.edgeToken);
    expect(edge.ok && edge.claims.grant).toBe(encodeBase64url(hands.id));

    const device = encodeBase64url(person.device.info().id);
    const listed = await backend.send(asApp(person, request("GET", "/v1/devices")));
    expect(listed.json?.logins).toEqual([
      { grant: encodeBase64url(hands.id), kind: "hands", by: device, at: backend.clock.now, exp: backend.clock.now + 7 * 24 * HOUR, seen: expect.any(Number) },
    ]);
    // It opens no data: it is registered as no intent, and keeps no deposit.
    expect((await backend.pool.query("SELECT 1 FROM api.intents WHERE id = $1", [hands.id])).rowCount).toBe(0);
    const statement = ok(
      person.device.sign("cancel", { account: person.account, bundle: person.chain.last().head, at: backend.clock.now, intent: hands.id }, "background"),
    ).signed;
    const cancel = await backend.send(asApp(person, request("POST", "/v1/cancels", JSON.stringify({ cancel: encodeBase64url(statement) }))));
    expect(cancel.json).toEqual({ intent: encodeBase64url(hands.id), recorded: true });
    expect((await backend.send(asApp(person, request("GET", "/v1/devices")))).json?.logins).toMatchObject([{ kind: "hands", end: "cancelled" }]);
  });

  it("takes a hands grant a background key signed, with a background key's proof, and takes it as no deposit's intent", async () => {
    const person = await registered();
    const { pairing } = await offered(person, "browser", "extension-two");
    const background = handsOf(person, "background");
    expect((await approve(person, pairing.id, { grant: encodeBase64url(background.intent) }, "background")).json).toEqual({});
    const hands = handsOf(person);
    // No device makes a deposit for it (the core refuses), and the backend refuses one made by hand before it looks at the envelope.
    const body = JSON.stringify({ intent: encodeBase64url(hands.intent), deposit: encodeBase64url(bytesOf("a deposit", 200)) });
    const put = await backend.send(proven(person, request("POST", "/v1/deposits", body)));
    expect(put.json).toMatchObject({ error: "intent_refused", detail: "wrong_audience" });
  });
});

/** Time passes in steps, and the person's own session is used at each, as a phone in use is; the person at the end, with a token that works. */
async function passing(person: Person, days: number): Promise<Person> {
  for (let left = days; left > 0; left -= 20) {
    backend.clock.now += Math.min(left, 20) * DAY;
    await backend.send(json("POST", "/auth/token", { session: person.user.session }));
  }
  const renewed = await backend.send(json("POST", "/auth/token", { session: person.user.session }));
  return { ...person, user: { ...person.user, token: String(renewed.json?.backendToken) } };
}

const extensionToken = (secret: string) => backend.send(json("POST", "/auth/token", { session: secret }));

/** An extension paired with a hands grant (marked `!lasting` or a week): its pairing claimed, with the session's secret. */
async function paired(person: Person, name: string, options: { readonly lasting?: boolean } = {}) {
  const { pairing } = await offered(person, "browser", name);
  const hands = handsOf(person, "passcode", options);
  expect((await approve(person, pairing.id, { grant: encodeBase64url(hands.intent) })).json).toEqual({});
  const claimed = await poll(backend, pairing);
  const session = claimed.json?.session as { readonly session: string };
  return { hands, secret: String(session.session) };
}

function cancelOf(person: Person, id: Uint8Array) {
  const statement = ok(
    person.device.sign("cancel", { account: person.account, bundle: person.chain.last().head, at: backend.clock.now, intent: id }, "background"),
  ).signed;
  return backend.send(asApp(person, request("POST", "/v1/cancels", JSON.stringify({ cancel: encodeBase64url(statement) }))));
}

describe("an extension's link does not end for time, with the real core", () => {
  it("keeps a lasting hands login's session for months and years unused, and ends it only at its grant's end", async () => {
    const person = await registered();
    const { hands, secret } = await paired(person, "lasting-chrome", { lasting: true });
    const exp = backend.clock.now + LASTING;
    const row = await backend.pool.query("SELECT ends, expires FROM api.sessions WHERE grant_id = $1", [hands.id]);
    expect(row.rows).toEqual([{ ends: exp, expires: exp }]);
    // Left unused for 40 days, and then for two years: the sign-in's 30 days unused and its year do not end it.
    await passing(person, 40);
    expect((await extensionToken(secret)).status).toBe(200);
    await passing(person, 730);
    expect((await extensionToken(secret)).status).toBe(200);
    // Its end is the grant's.
    backend.clock.now = exp;
    expect((await extensionToken(secret)).json).toEqual({ error: "unauthenticated" });
  });

  it("still cuts a lasting hands login off at once when a device cancels the grant, and when the extension disconnects (a removed device is logins.test.ts's)", async () => {
    const person = await registered();
    const cancelled = await paired(person, "cancelled-chrome", { lasting: true });
    const later = await passing(person, 100);
    expect((await extensionToken(cancelled.secret)).status).toBe(200);
    expect((await cancelOf(later, cancelled.hands.id)).json).toEqual({ intent: encodeBase64url(cancelled.hands.id), recorded: true });
    expect((await extensionToken(cancelled.secret)).json).toEqual({ error: "unauthenticated" });
    expect((await backend.send(asApp(later, request("GET", "/v1/devices")))).json?.logins).toMatchObject([{ kind: "hands", end: "cancelled" }]);

    // And a sign-out is the extension's own Disconnect.
    const leaving = await paired(later, "signed-out-chrome", { lasting: true });
    const out = await backend.send(json("POST", "/auth/sign-out", { session: leaving.secret }));
    expect(out.status).toBe(200);
    expect((await extensionToken(leaving.secret)).json).toEqual({ error: "unauthenticated" });
  });

  it("leaves a web login as it was: its session ends with its 30 days, a week's hands grant with its week, and a month unused still ends a sign-in's", async () => {
    const first = await registered();
    const week = await paired(first, "week-chrome");
    const rows = await backend.pool.query("SELECT ends, expires FROM api.sessions WHERE grant_id = $1", [week.hands.id]);
    expect(rows.rows).toEqual([{ ends: backend.clock.now + 7 * DAY, expires: backend.clock.now + 7 * DAY }]);
    const person = await passing(first, 8);
    expect((await extensionToken(week.secret)).json).toEqual({ error: "unauthenticated" });

    // A web login of 30 days: renewed within each week it lives, and at the end it is over, as before.
    const { pairing } = await offered(person, "browser", "web-chrome");
    const now = backend.clock.now;
    const members: TapeMap = {
      kind: "web",
      account: person.account,
      bundle: person.chain.last().head,
      scopes: ["connectors", "conversation", "core", "files"].map((scope) => ({ scope, epoch: 1 })),
      nbf: now,
      exp: now + 30 * DAY,
      reads: 1_000_000,
      releases: 100_000,
      browser: sessionKey(),
    };
    const web = ok(person.device.sign("intent", members, "passcode")).signed;
    expect((await putDeposit(person, web)).status).toBe(200);
    expect((await approve(person, pairing.id, { grant: encodeBase64url(web) })).json).toEqual({});
    const claimed = (await poll(backend, pairing)).json?.session as { readonly session: string };
    const secret = String(claimed.session);
    const stored = await backend.pool.query("SELECT ends, expires FROM api.sessions WHERE grant_id = $1", [ok(person.crypto.decodeObject("intent", web)).id]);
    expect(stored.rows).toEqual([{ ends: now + 30 * DAY, expires: now + 7 * DAY }]);
    // Used every few days it lives to its end; a week unused would end it sooner.
    for (const days of [6, 6, 6, 6, 5]) {
      await passing(person, days);
      expect((await extensionToken(secret)).status).toBe(200);
    }
    await passing(person, 2);
    expect((await extensionToken(secret)).json).toEqual({ error: "unauthenticated" });
  });
});

describe("a new device joins, with the real core", () => {
  it("claims a session as a sign-in's, posts the head its approver signed, and registers with its own proof", async () => {
    const person = await registered();
    const crypto: SyloCrypto = await instance(backend.environment);
    const joiner: DevDevice = crypto.createDevDevice();
    const id = encodeBase64url(joiner.info().id);
    const { pairing, offer } = await offered(person, "device", "tablet");
    expect(offer.json).toEqual({});
    expect((await approve(person, pairing.id, { device: id })).json).toEqual({});
    const session = (await poll(backend, pairing)).json?.session as { readonly backendToken: string };

    const last = person.chain.last();
    const members: TapeMap = {
      seq: last.seq + 1,
      account: person.account,
      prev: last.head,
      at: backend.clock.now,
      // Devices in id order, as a head lists them.
      devices: [person.device.deviceEntry(), joiner.deviceEntry()].sort((a, b) => Buffer.compare(a.id as Uint8Array, b.id as Uint8Array)),
      scopes: person.epochs.map((epoch) => person.device.epochEntry(epoch)),
      // The vault's security version goes on, as every head after one that carried it must (crypto objects spec, rule 120).
      ...(last.vault === null ? {} : { ext: { vault: last.vault } }),
    };
    const { head } = ok(person.device.signHead(members));
    const posted = await backend.send({
      method: "POST",
      target: "/v1/bundle",
      headers: [bearer(session.backendToken)],
      body: JSON.stringify({ head: b64(head) }),
    });
    expect(posted.status).toBe(200);
    const extended = ok(person.chain.extend(head));

    const put = json("PUT", `/v1/devices/${id}`, { platform: "android" });
    const digest = crypto.requestDigest({ method: put.method, target: put.target, bodyDigest: sha256Of(new TextEncoder().encode(String(put.body))) });
    const proof = ok(
      joiner.sign("request-proof", { account: person.account, bundle: extended.head, request: digest, at: backend.clock.now }, "background"),
    ).signed;
    const registeredJoiner = await backend.send({ ...put, headers: [...(put.headers ?? []), bearer(session.backendToken), ["sylo-proof", b64(proof)]] });
    expect(registeredJoiner.status).toBe(200);
    const listed = await backend.send(asApp(person, request("GET", "/v1/devices")));
    expect(listed.json?.devices).toContainEqual(
      expect.objectContaining({ device: id, platform: "android", added: backend.clock.now, by: encodeBase64url(person.device.info().id) }),
    );
  });
});
