// Deposits against the real backend and crypto core (backend API spec, rules 99 to 104): a device puts the deposit for its routine, the
// key-release Worker's own key alone reads it back, for its own account; a cancel or the intent's end deletes it. And the receipt of a
// release that Worker signed is checked with the key set the backend's build carries (key release spec, rule 5).
import type { KeyRelease, SyloCrypto, TapeMap } from "@sylo/crypto";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { parseKeySet } from "@sylo/protocol/keyrelease/key-set";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startBackend, type TestBackend } from "../test/backend.ts";
import { instance, realCore, serviceSigner } from "../test/core.ts";
import { freshNonce, type Signer, serviceRequest } from "../test/fake-requests.ts";
import { asApp, enrollPerson, HOUR, ok, type Person, proven, register, request, service, sessionIntent, syloChain, syloOf } from "../test/sylo.ts";
import { sweepDeposits } from "./deposits.ts";
import { LOG_CAP_ENTRIES } from "./unlock-log.ts";

let backend: TestBackend;
let crypto: SyloCrypto;
/** The key-release Worker's keys of generation 1, whose public halves the backend's build carries. */
let worker: KeyRelease;
let signKeyrelease: Signer;
let people = 0;

const generation = (keys: KeyRelease, number: number) => ({
  generation: number,
  sign: encodeBase64url(keys.signPk),
  recipient: encodeBase64url(keys.recipientPk),
  kem: 32,
});

beforeAll(async () => {
  crypto = await instance("local");
  worker = crypto.importKeyRelease(crypto.createKeyRelease().master);
  const set = parseKeySet(JSON.stringify({ env: "local", generations: [generation(worker, 1)] }), "local");
  backend = await startBackend({ core: await realCore(), keyreleaseKeySet: set, devNames: Array.from({ length: 24 }, (_, index) => `dev-${index + 1}`) });
  signKeyrelease = await serviceSigner(backend.keyreleaseKey.seed);
});
afterAll(() => backend.close());

function newPerson(): Promise<Person> {
  people += 1;
  return enrollPerson(backend, `dev-${people}`);
}

/** A routine or task intent, or a renewal, the person's device signs over `core` at epoch 1, and its id. */
function signIntent(person: Person, members: TapeMap): { readonly intent: Uint8Array; readonly id: Uint8Array } {
  const now = backend.clock.now;
  const base = { account: person.account, bundle: person.chain.last().head, scopes: [{ scope: "core", epoch: 1 }], nbf: now, exp: now + 24 * HOUR };
  const role = members.kind === "renewal" ? "background" : "passcode";
  const intent = ok(person.device.sign("intent", { ...base, ...members }, role)).signed;
  return { intent, id: ok(person.crypto.decodeObject("intent", intent)).id };
}

function routineIntent(person: Person, routine: string = encodeBase64url(freshNonce())) {
  return { routine, ...signIntent(person, { kind: "routine", reads: 10, routine, schedule: { tz: "UTC", at: [420] }, releases: 10 }) };
}

/** The deposit a device makes for an intent: its scope keys sealed to the Worker's recipient, with the context naming the intent. */
function depositFor(person: Person, intent: Uint8Array): Uint8Array {
  return ok(person.device.deposit({ keyreleasePk: worker.recipientPk, intent })).deposit;
}

function putDeposit(person: Person, intent: Uint8Array, deposit: Uint8Array = depositFor(person, intent)) {
  const body = JSON.stringify({ intent: encodeBase64url(intent), deposit: encodeBase64url(deposit) });
  return backend.send(proven(person, request("POST", "/v1/deposits", body)));
}

/** `get_deposit` as the key-release Worker asks: signed with its own key, naming the account its object belongs to. */
function getDeposit(account: Uint8Array, id: Uint8Array, key = "keyrelease-1") {
  const target = `/v1/deposits/${encodeBase64url(id)}`;
  return backend.send(serviceRequest(backend, { method: "GET", target, account, key }, key === "keyrelease-1" ? signKeyrelease : undefined));
}

function cancel(person: Person, target: Record<string, unknown>) {
  const statement = ok(
    person.device.sign("cancel", { account: person.account, bundle: person.chain.last().head, at: backend.clock.now, ...target }, "background"),
  ).signed;
  return backend.send(asApp(person, request("POST", "/v1/cancels", JSON.stringify({ cancel: encodeBase64url(statement) }))));
}

describe("put_deposit, get_deposit and delete_deposit", () => {
  it("keep a routine's deposit as given, which the key-release Worker's key alone reads back, and replace or delete it", async () => {
    const person = await newPerson();
    const { intent, id } = routineIntent(person);
    const deposit = depositFor(person, intent);
    expect((await putDeposit(person, intent, deposit)).json).toEqual({ intent: encodeBase64url(id), at: backend.clock.now });
    expect((await getDeposit(person.account, id)).json).toEqual({ deposit: encodeBase64url(deposit), at: backend.clock.now });
    // Neither the edge's key nor an app reads it (rule 104).
    expect((await getDeposit(person.account, id, "edge-1")).json).toEqual({ error: "caller_not_allowed" });
    const asAppGet = asApp(person, request("GET", `/v1/deposits/${encodeBase64url(id)}`));
    expect((await backend.send(asAppGet)).json).toEqual({ error: "caller_not_allowed" });
    // A key-release request for another account is served that account's deposits alone.
    const other = await newPerson();
    expect((await getDeposit(other.account, id)).json).toEqual({ error: "deposit_not_found" });

    backend.clock.now += 1000;
    const again = depositFor(person, intent);
    expect((await putDeposit(person, intent, again)).json).toEqual({ intent: encodeBase64url(id), at: backend.clock.now });
    expect((await getDeposit(person.account, id)).json).toEqual({ deposit: encodeBase64url(again), at: backend.clock.now });
    const deleted = await backend.send(proven(person, request("DELETE", `/v1/deposits/${encodeBase64url(id)}`)));
    expect([deleted.status, deleted.json]).toEqual([200, {}]);
    expect((await getDeposit(person.account, id)).json).toEqual({ error: "deposit_not_found" });
    // A key-release request reads the chain too, and nothing else.
    const bundle = serviceRequest(backend, { method: "GET", target: "/v1/bundle", account: person.account, key: "keyrelease-1" }, signKeyrelease);
    expect((await backend.send(bundle)).status).toBe(200);
  });

  it("refuse in rule 100's order: the intent's form, its kind, a renewal's root, its verification, then the envelope and its context", async () => {
    const person = await newPerson();
    const sylo = await syloOf(person);
    const { intent, id } = routineIntent(person);
    const deposit = depositFor(person, intent);
    expect((await putDeposit(person, new Uint8Array(40).fill(1), deposit)).json).toMatchObject({ error: "intent_refused" });
    const session = sessionIntent(sylo).intent;
    expect((await putDeposit(person, session, deposit)).json).toEqual({ error: "intent_refused", detail: "wrong_audience" });
    const renewal = signIntent(person, { kind: "renewal", parent: id });
    expect((await putDeposit(person, renewal.intent, depositFor(person, renewal.intent))).json).toEqual({ error: "unknown_intent" });
    const ended = signIntent(person, {
      kind: "task",
      reads: 5,
      task: encodeBase64url(freshNonce()),
      releases: 1,
      nbf: backend.clock.now - 2 * HOUR,
      exp: backend.clock.now - HOUR,
    });
    expect((await putDeposit(person, ended.intent, depositFor(person, ended.intent))).json).toEqual({ error: "intent_refused", detail: "expired" });
    expect((await putDeposit(person, intent, new Uint8Array(64).fill(2))).json).toMatchObject({ error: "invalid_envelope" });
    const another = routineIntent(person);
    expect((await putDeposit(person, intent, depositFor(person, another.intent))).json).toEqual({ error: "wrong_context" });
    expect((await getDeposit(person.account, id)).json).toEqual({ error: "deposit_not_found" });

    // A renewal's deposit goes once its root is registered, as your Sylo does when a device sends it the routine.
    expect((await register(sylo, intent)).status).toBe(200);
    expect((await putDeposit(person, renewal.intent, depositFor(person, renewal.intent))).status).toBe(200);
    expect((await cancel(person, { intent: another.id })).status).toBe(200);
    expect((await putDeposit(person, another.intent)).json).toEqual({ error: "intent_refused", detail: "cancelled" });
  });
});

describe("deposits end with what they serve (rule 103)", () => {
  it("a cancel naming a routine deletes its deposits and its renewals'; one naming an intent, that intent's and its renewals'", async () => {
    const person = await newPerson();
    const sylo = await syloOf(person);
    const first = routineIntent(person);
    const second = routineIntent(person);
    expect((await register(sylo, first.intent)).status).toBe(200);
    expect((await register(sylo, second.intent)).status).toBe(200);
    const renewals = [signIntent(person, { kind: "renewal", parent: first.id }), signIntent(person, { kind: "renewal", parent: second.id })];
    for (const { intent } of [first, second, ...renewals]) {
      expect((await putDeposit(person, intent)).status).toBe(200);
    }
    const held = async () => {
      const ids = [first, second, ...renewals].map(({ id }) => id);
      return Promise.all(ids.map(async (id) => (await getDeposit(person.account, id)).status === 200));
    };
    expect(await held()).toEqual([true, true, true, true]);
    expect((await cancel(person, { routine: first.routine })).json).toEqual({ routine: first.routine, recorded: true });
    expect(await held()).toEqual([false, true, false, true]);
    expect((await cancel(person, { intent: second.id })).json).toEqual({ intent: encodeBase64url(second.id), recorded: true });
    expect(await held()).toEqual([false, false, false, false]);
  });

  it("the sweep deletes a deposit once its intent has ended, and not before", async () => {
    const person = await newPerson();
    const { intent, id } = routineIntent(person);
    expect((await putDeposit(person, intent)).status).toBe(200);
    const exp = backend.clock.now + 24 * HOUR;
    expect(await sweepDeposits(backend.pool, exp)).toBe(0);
    expect(await sweepDeposits(backend.pool, exp + 1)).toBeGreaterThanOrEqual(1);
    expect((await getDeposit(person.account, id)).json).toEqual({ error: "deposit_not_found" });
  });
});

describe("a receipt of the key-release Worker's", () => {
  it("lets your Sylo read under a routine once released to its activation, checked with the generation the receipt names", async () => {
    const person = await newPerson();
    const sylo = await syloOf(person);
    const { intent, id } = routineIntent(person);
    expect((await register(sylo, intent)).status).toBe(200);
    const deposit = depositFor(person, intent);
    expect((await putDeposit(person, intent, deposit)).status).toBe(200);

    const chain = ok(crypto.openChain({ heads: person.heads, pinned: null })).chain;
    const now = backend.clock.now;
    const scopes = [{ scope: "core", epoch: 1 }];
    const released = worker.release({ chain, intent, now, deposit, cancelled: [], activationKey: sylo.activation.keyObject, seq: 1, scopes, due: now });
    const { receipt, release } = ok(released);
    ok(sylo.activation.openRelease({ chain: syloChain(sylo), keyreleasePk: worker.signPk, receipt, intent, release }));
    const read = await backend.send(service(sylo, request("GET", "/v1/records/core/memory/m1"), { intent: id, receipt }));
    expect(read.json).toEqual({ error: "record_not_found" });

    // A receipt signed by a key the build doesn't carry is refused: the set's newest is passed, and the receipt's `by` isn't its key.
    const stranger = crypto.importKeyRelease(crypto.createKeyRelease().master);
    const forged = ok(
      stranger.release({
        chain,
        intent,
        now,
        deposit: ok(person.device.deposit({ keyreleasePk: stranger.recipientPk, intent })).deposit,
        cancelled: [],
        activationKey: sylo.activation.keyObject,
        seq: 1,
        scopes,
        due: now,
      }),
    );
    const refused = await backend.send(service(sylo, request("GET", "/v1/records/core/memory/m1"), { intent: id, receipt: forged.receipt }));
    expect(refused.json).toEqual({ error: "activation_refused", detail: "unknown_key" });
  });
});

describe("an entry for a release the key-release Worker made", () => {
  /** A routine the Worker released to this activation, and the entry the Durable Object makes for the receipt. */
  async function released() {
    const person = await newPerson();
    const sylo = await syloOf(person);
    const { intent, id, routine } = routineIntent(person);
    expect((await register(sylo, intent)).status).toBe(200);
    const deposit = depositFor(person, intent);
    expect((await putDeposit(person, intent, deposit)).status).toBe(200);
    const chain = ok(crypto.openChain({ heads: person.heads, pinned: null })).chain;
    const now = backend.clock.now;
    const { receipt, release } = ok(
      worker.release({
        chain,
        intent,
        now,
        deposit,
        cancelled: [],
        activationKey: sylo.activation.keyObject,
        seq: 1,
        scopes: [{ scope: "core", epoch: 1 }],
        due: now,
      }),
    );
    ok(sylo.activation.openRelease({ chain: syloChain(sylo), keyreleasePk: worker.signPk, receipt, intent, release }));
    const entry = ok(syloChain(sylo).sealLogEntry({ entry: { event: "release", receipt }, at: now, now })).envelope;
    const other = ok(syloChain(sylo).sealLogEntry({ entry: { event: "release", receipt }, at: now + 1, now })).envelope;
    const log = (key: Uint8Array = freshNonce(), sent: Uint8Array | null = receipt, sealed: Uint8Array = entry) => {
      const body = JSON.stringify({ id: encodeBase64url(key), envelope: encodeBase64url(sealed) });
      return backend.send(service(sylo, request("POST", "/v1/unlock-log", body), { intent: id, ...(sent === null ? {} : { receipt: sent }) }));
    };
    return { person, sylo, intent, id, routine, receipt, log, other };
  }

  it("is taken after the person cancelled the intent, which the Worker's receipt shows was released first, and is not taken without that receipt", async () => {
    const { person, id, log, sylo } = await released();
    expect((await cancel(person, { intent: id })).status).toBe(200);
    // The same intent no longer reads or writes (rule 26, step 3): only the record of the release is still taken.
    const read = await backend.send(service(sylo, request("GET", "/v1/records/core/memory/m1"), { intent: id }));
    expect(read.json).toMatchObject({ error: "intent_refused", detail: "cancelled" });
    expect((await log()).json).toMatchObject({ seq: 1 });
    // A request with no receipt of a release is no record of one, under an intent that has ended.
    expect((await log(freshNonce(), null)).json).toMatchObject({ error: "activation_refused" });
  });

  it("is taken after the person cancelled the routine by its id, and answered as the first time when sent again with its key", async () => {
    const { person, routine, log } = await released();
    expect((await cancel(person, { routine })).status).toBe(200);
    const key = freshNonce();
    const first = await log(key);
    expect(first.json).toMatchObject({ seq: 1 });
    expect((await log(key)).json).toEqual(first.json);
  });

  it("is taken once for a receipt after the intent ended, whatever id it carries, and a second entry for it is refused", async () => {
    const { person, id, log, other } = await released();
    expect((await cancel(person, { intent: id })).status).toBe(200);
    const first = await log();
    expect(first.json).toMatchObject({ seq: 1 });
    // The same entry under another id is the same entry: answered as then, not appended again.
    expect((await log()).json).toEqual(first.json);
    // Another entry for the same receipt, under yet another id, is not taken: the ended intent appended its one.
    expect((await log(freshNonce(), undefined, other)).json).toMatchObject({ error: "id_reused" });
    expect((await log(freshNonce(), undefined, other)).json).toMatchObject({ error: "id_reused" });
  });

  it("keeps the one entry a live intent was taken for, and takes its repeat after the intent ended", async () => {
    const { person, id, log } = await released();
    const key = freshNonce();
    const first = await log(key);
    expect(first.json).toMatchObject({ seq: 1 });
    expect((await cancel(person, { intent: id })).status).toBe(200);
    expect((await log(key)).json).toEqual(first.json);
  });
});

describe("post_release: the receipt of a release, logged by the Worker that made it before it answers", () => {
  /** A release the Worker has made for a routine of this person's: its receipt, which only the Worker has seen so far. */
  async function made(person?: Person) {
    const owner = person ?? (await newPerson());
    const sylo = await syloOf(owner);
    const { intent, id } = routineIntent(owner);
    expect((await register(sylo, intent)).status).toBe(200);
    const deposit = depositFor(owner, intent);
    const chain = ok(crypto.openChain({ heads: owner.heads, pinned: null })).chain;
    const now = backend.clock.now;
    const { receipt } = ok(
      worker.release({
        chain,
        intent,
        now,
        deposit,
        cancelled: [],
        activationKey: sylo.activation.keyObject,
        seq: 1,
        scopes: [{ scope: "core", epoch: 1 }],
        due: now,
      }),
    );
    return { person: owner, id, receipt };
  }

  /** `post_release` as the Worker asks: signed with its own key, naming the account its object belongs to. */
  function postRelease(account: Uint8Array, receipt: Uint8Array, key = "keyrelease-1") {
    const body = JSON.stringify({ receipt: encodeBase64url(receipt) });
    return backend.send(
      serviceRequest(backend, { method: "POST", target: "/v1/releases", account, key, body }, key === "keyrelease-1" ? signKeyrelease : undefined),
    );
  }

  async function logOf(person: Person) {
    const answer = await backend.send(asApp(person, request("GET", "/v1/unlock-log")));
    return (answer.json?.entries ?? []) as { seq: number; writer: string }[];
  }

  it("is logged as a `release` entry the backend seals, once for a receipt however often the Worker hands it over", async () => {
    const { person, receipt } = await made();
    const first = await postRelease(person.account, receipt);
    expect(first.json).toMatchObject({ seq: 1 });
    expect((await postRelease(person.account, receipt)).json).toEqual(first.json);
    const log = await logOf(person);
    expect(log.map((entry) => [entry.seq, entry.writer])).toEqual([[1, "service"]]);
  });

  it("is taken whatever has happened to the intent since, and with the intent's own entry for the same receipt taken as the same one", async () => {
    const { person, id, receipt } = await made();
    expect((await cancel(person, { intent: id })).status).toBe(200);
    expect((await postRelease(person.account, receipt)).json).toMatchObject({ seq: 1 });
    expect(await logOf(person)).toHaveLength(1);
  });

  it("refuses a receipt that is not the Worker's for this account, and one that is not a receipt, logging nothing", async () => {
    const { person, receipt } = await made();
    const stranger = await newPerson();
    // The Worker asking for another account: the receipt names the account it was made for.
    const wrongAccount = await postRelease(stranger.account, receipt);
    expect([wrongAccount.status, wrongAccount.json]).toMatchObject([403, { error: "receipt_refused" }]);
    const garbled = await postRelease(person.account, new Uint8Array(receipt.length).fill(7));
    expect([garbled.status, garbled.json]).toMatchObject([403, { error: "receipt_refused" }]);
    // A receipt signed by a key the build does not carry.
    const forger = crypto.importKeyRelease(crypto.createKeyRelease().master);
    const sylo = await syloOf(person);
    const { intent } = routineIntent(person);
    const chain = ok(crypto.openChain({ heads: person.heads, pinned: null })).chain;
    const now = backend.clock.now;
    const forged = ok(
      forger.release({
        chain,
        intent,
        now,
        deposit: ok(person.device.deposit({ keyreleasePk: forger.recipientPk, intent })).deposit,
        cancelled: [],
        activationKey: sylo.activation.keyObject,
        seq: 1,
        scopes: [{ scope: "core", epoch: 1 }],
        due: now,
      }),
    ).receipt;
    expect((await postRelease(person.account, forged)).json).toMatchObject({ error: "receipt_refused" });
    expect(await logOf(person)).toEqual([]);
  });

  it("is the Worker's alone: the edge's key and an app are refused", async () => {
    const { person, receipt } = await made();
    expect((await postRelease(person.account, receipt, "edge-1")).json).toEqual({ error: "caller_not_allowed" });
    const body = JSON.stringify({ receipt: encodeBase64url(receipt) });
    expect((await backend.send(asApp(person, request("POST", "/v1/releases", body)))).json).toEqual({ error: "caller_not_allowed" });
    expect(await logOf(person)).toEqual([]);
  });

  /** A day of your Sylo's overwrites, each the backend's own `write` entry, up to the service callers' cap: what an app saving once a minute makes by the afternoon. */
  function fillServiceCap(person: Person) {
    return backend.pool.query(
      "INSERT INTO api.unlock_log (user_id, seq, at, writer, prev, envelope, hash, cap) " +
        "SELECT $1, n + 1000, $2, 'backend', $3, '\\x01'::bytea, $3, 'service' FROM generate_series(1, $4) AS n",
      [person.user.user, backend.clock.now, new Uint8Array(32), LOG_CAP_ENTRIES],
    );
  }

  it("is logged with the service callers' cap used up: a day of writes never stands between a person and a release", async () => {
    const { person, receipt } = await made();
    await fillServiceCap(person);
    const answer = await postRelease(person.account, receipt);
    expect(answer.status).toBe(200);
    expect(answer.json).toMatchObject({ seq: LOG_CAP_ENTRIES + 1001 });
    expect((await postRelease(person.account, receipt)).json).toEqual(answer.json);
  });

  it("counts toward no cap: the entry it appends leaves the service callers' day as it was", async () => {
    const { person, receipt } = await made();
    expect((await postRelease(person.account, receipt)).status).toBe(200);
    const { rows } = await backend.pool.query("SELECT writer, cap FROM api.unlock_log WHERE user_id = $1", [person.user.user]);
    expect(rows).toEqual([{ writer: "service", cap: null }]);
  });

  it("answers a receipt it already holds as then, with the log full (the Worker hands it over again on every retry)", async () => {
    const { person, receipt } = await made();
    const first = await postRelease(person.account, receipt);
    expect(first.status).toBe(200);
    await backend.pool.query(
      "INSERT INTO api.unlock_log (user_id, seq, at, writer, prev, envelope, hash, cap) " +
        "SELECT $1, n + 1000, $2, 'service', $3, '\\x01'::bytea, $3, 'service' FROM generate_series(1, $4) AS n",
      [person.user.user, backend.clock.now, new Uint8Array(32), LOG_CAP_ENTRIES],
    );
    expect((await postRelease(person.account, receipt)).json).toEqual(first.json);
  });
});
