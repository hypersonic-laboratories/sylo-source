// Your Sylo reading and writing sealed records under an intent, against the real backend with the real crypto core: a dev device signs the
// intents, the Sylo's activation seals, opens and signs its requests, and the backend checks every one through the core. Without a valid intent
// the backend refuses and serves nothing; every envelope it serves is in the Unlock Log, which the device opens and checks.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RawAnswer, TestBackend } from "../test/backend.ts";
import { startBackend } from "../test/backend.ts";
import { realCore } from "../test/core.ts";
import { freshNonce } from "../test/fake-requests.ts";
import {
  asApp,
  changeset,
  type Epoch,
  enrollPerson,
  HOUR,
  headerOf,
  nextHead,
  ok,
  openKeys,
  type Person,
  proven,
  recordContext,
  register,
  request,
  type Sylo,
  service,
  sessionIntent,
  syloChain,
  syloOf,
} from "../test/sylo.ts";
import { RECORDS_QUOTA } from "./records.ts";

let backend: TestBackend;
let named = 0;
const encoder = new TextEncoder();

beforeAll(async () => {
  backend = await startBackend({ core: await realCore(), devNames: Array.from({ length: 60 }, (_, index) => `person-${index}`) });
});
afterAll(() => backend.close());

function newPerson(epochs?: readonly Epoch[]): Promise<Person> {
  named += 1;
  return enrollPerson(backend, `person-${named}`, epochs);
}

/** A person, their Sylo, and a session intent registered and opened for it. */
async function personWithSylo(options: Parameters<typeof sessionIntent>[1] = {}, epochs?: readonly Epoch[]) {
  const person = await newPerson(epochs);
  const sylo = await syloOf(person);
  const { intent, id } = sessionIntent(sylo, options);
  const registered = await register(sylo, intent);
  expect(registered.status).toBe(200);
  openKeys(sylo, intent);
  return { person, sylo, intent, id };
}

function sealAsSylo(sylo: Sylo, address: { scope: string; kind: string; id: string; version: number }, text: string): Uint8Array {
  const ctx = recordContext(address.scope, address.kind, address.id, address.version);
  return ok(sylo.activation.seal({ chain: syloChain(sylo), scope: address.scope, ctx, plaintext: encoder.encode(text), now: backend.clock.now })).envelope;
}

function sealAsDevice(person: Person, address: { scope: string; kind: string; id: string; version: number }, text: string): Uint8Array {
  const ctx = recordContext(address.scope, address.kind, address.id, address.version);
  return ok(person.device.seal({ chain: person.chain, scope: address.scope, ctx, plaintext: encoder.encode(text), now: backend.clock.now })).envelope;
}

function put(address: { scope: string; kind: string; id: string; version: number }, envelope: Uint8Array) {
  return { op: "put", ...address, envelope };
}

/** A changeset from the Sylo under its intent. */
function syloWrite(sylo: Sylo, intent: Uint8Array, changes: readonly Record<string, unknown>[], id?: Uint8Array): Promise<RawAnswer> {
  return backend.send(service(sylo, request("POST", "/v1/changesets", changeset(changes, id)), { intent }));
}

/** A changeset from the person's device, with its request proof. */
function appWrite(person: Person, changes: readonly Record<string, unknown>[], id?: Uint8Array): Promise<RawAnswer> {
  return backend.send(proven(person, request("POST", "/v1/changesets", changeset(changes, id))));
}

function syloGet(sylo: Sylo, intent: Uint8Array, target: string): Promise<RawAnswer> {
  return backend.send(service(sylo, request("GET", target), { intent }));
}

/** The envelope of the record an answer serves. */
function servedEnvelope(answer: RawAnswer): Uint8Array {
  const record = answer.json?.record as { envelope?: string } | undefined;
  return new Uint8Array(Buffer.from(String(record?.envelope), "base64url"));
}

/** The person's Unlock Log as the backend serves it, each entry opened by the device and its body decoded. */
async function logOf(person: Person) {
  const answer = await backend.send(asApp(person, request("GET", "/v1/unlock-log")));
  const entries = (answer.json?.entries ?? []) as { seq: number; at: number; writer: string; prev?: string; envelope: string }[];
  const ctx = { use: "unlock-log", account: person.account };
  const bodies = entries.map((entry) => {
    const envelope = Buffer.from(entry.envelope, "base64url");
    const opened = ok(person.device.open({ chain: person.chain, scope: "core", ctx, envelope, authenticated: false }));
    return ok(person.crypto.decodeObject("unlock-log-entry", opened.plaintext)).object;
  });
  return { answer, entries, bodies };
}

const m1 = { scope: "core", kind: "memory", id: "m1", version: 1 };

describe("your Sylo under a session intent", () => {
  it("registers it, writes what it sealed, reads it back, and every read is in the Unlock Log the device checks", async () => {
    const person = await newPerson();
    const sylo = await syloOf(person);
    const { intent, id } = sessionIntent(sylo, { reads: 10 });
    const registered = await register(sylo, intent);
    const now = backend.clock.now;
    expect(registered.json).toEqual({
      id: encodeBase64url(id),
      kind: "session",
      scopes: [
        { scope: "conversation", epoch: 1 },
        { scope: "core", epoch: 1 },
      ],
      nbf: now,
      exp: now + HOUR,
      reads: 10,
      used: 0,
    });
    expect((await register(sylo, intent)).json).toEqual(registered.json);
    openKeys(sylo, intent);
    const envelope = sealAsSylo(sylo, m1, "likes tea");
    expect((await syloWrite(sylo, id, [put(m1, envelope)])).json).toEqual({ cursor: 1, at: now });

    const read = await syloGet(sylo, id, "/v1/records/core/memory/m1");
    expect(read.json).toEqual({ record: { ...m1, at: now, envelope: encodeBase64url(envelope) }, used: 1 });
    const served = servedEnvelope(read);
    const opened = ok(sylo.activation.open({ chain: syloChain(sylo), scope: "core", ctx: recordContext("core", "memory", "m1", 1), envelope: served, now }));
    expect(new TextDecoder().decode(opened.plaintext)).toBe("likes tea");

    const list = await syloGet(sylo, id, "/v1/records/core/memory");
    expect(list.json).toEqual({ records: [{ ...m1, at: now, envelope: encodeBase64url(envelope) }], used: 2 });

    const log = await logOf(person);
    expect(log.entries.map((entry) => [entry.seq, entry.writer])).toEqual([
      [1, "backend"],
      [2, "backend"],
    ]);
    for (const body of log.bodies) {
      expect(body).toMatchObject({ event: "read", intent: id, items: [{ scope: "core", kind: "memory", id: "m1", version: 1 }] });
    }
    const served64 = log.entries.map((entry) => ({ ...entry, prev: entry.prev === undefined ? null : Buffer.from(entry.prev, "base64url") }));
    const head = log.answer.json?.head as { seq: number; hash: string };
    const checked = person.crypto.verifyLog({
      account: person.account,
      kept: [],
      head: { seq: head.seq, hash: Buffer.from(head.hash, "base64url") },
      entries: served64.map((entry) => ({
        seq: entry.seq,
        at: entry.at,
        writer: entry.writer,
        prev: entry.prev,
        envelope: Buffer.from(entry.envelope, "base64url"),
      })),
    });
    expect(checked).toMatchObject({ ok: true, pin: { seq: 2 } });
  });

  it("an app reads with its token alone, unbudgeted and unlogged, and writes only with a request proof", async () => {
    const { person, sylo, id } = await personWithSylo();
    const envelope = sealAsDevice(person, m1, "from the phone");
    const unproven = await backend.send(asApp(person, request("POST", "/v1/changesets", changeset([put(m1, envelope)]))));
    expect(unproven.json).toEqual({ error: "proof_required" });
    expect((await appWrite(person, [put(m1, envelope)])).status).toBe(200);
    const read = await backend.send(asApp(person, request("GET", "/v1/records/core/memory/m1")));
    expect(read.json).toEqual({ record: { ...m1, at: backend.clock.now, envelope: encodeBase64url(envelope) } });
    expect((await logOf(person)).entries).toEqual([]);
    // The Sylo opens what the device sealed, as authenticated.
    const served = await syloGet(sylo, id, "/v1/records/core/memory/m1");
    const bytes = servedEnvelope(served);
    const opened = ok(
      sylo.activation.open({ chain: syloChain(sylo), scope: "core", ctx: recordContext("core", "memory", "m1", 1), envelope: bytes, now: backend.clock.now }),
    );
    expect(opened.authenticated).toBe(true);
  });
});

describe("without a valid intent the backend refuses, and serves and logs nothing", () => {
  it("no intent, one never registered, one expired, another activation's request, or a request it wasn't made for", async () => {
    const { person, sylo, id } = await personWithSylo();
    expect((await syloWrite(sylo, id, [put(m1, sealAsSylo(sylo, m1, "x"))])).status).toBe(200);
    const target = "/v1/records/core/memory/m1";
    expect((await backend.send(service(sylo, request("GET", target)))).json).toEqual({ error: "intent_required" });
    const unregistered = sessionIntent(sylo, { reads: 5 });
    expect((await syloGet(sylo, unregistered.id, target)).json).toEqual({ error: "unknown_intent" });
    const stranger = (await syloOf(person)).activation;
    expect((await backend.send(service(sylo, request("GET", target), { intent: id, activation: stranger }))).json).toEqual({
      error: "activation_refused",
      detail: "wrong_audience",
    });
    // The activation request signed for one target, sent with another.
    const signed = service(sylo, request("GET", target), { intent: id });
    const moved = service(sylo, request("GET", "/v1/records/core/memory/m2"), { intent: id });
    const swapped = (moved.headers ?? []).map(([name, value]): [string, string] => [
      name,
      name === "sylo-activation-request" ? String((signed.headers ?? []).find(([other]) => other === name)?.[1]) : value,
    ]);
    expect((await backend.send({ ...moved, headers: swapped })).json).toEqual({ error: "activation_refused", detail: "wrong_request" });
    backend.clock.now += HOUR;
    try {
      expect((await syloGet(sylo, id, target)).json).toEqual({ error: "intent_refused", detail: "expired" });
    } finally {
      backend.clock.now -= HOUR;
    }
    expect((await logOf(person)).entries).toEqual([]);
  });

  it("one person's Sylo can't read another's records, with its own intent or the other's", async () => {
    const a = await personWithSylo();
    const b = await personWithSylo();
    expect((await syloWrite(a.sylo, a.id, [put(m1, sealAsSylo(a.sylo, m1, "a's"))])).status).toBe(200);
    const target = "/v1/records/core/memory/m1";
    // B's Sylo naming A's account, with B's own intent: not registered for A.
    const ownIntent = service(b.sylo, request("GET", target), { intent: b.id, account: a.person.account });
    expect((await backend.send(ownIntent)).json).toEqual({ error: "unknown_intent" });
    // A's intent id, which isn't secret, from B's activation: only A's activation may use it.
    const othersIntent = service(b.sylo, request("GET", target), { intent: a.id, account: a.person.account });
    expect((await backend.send(othersIntent)).json).toEqual({ error: "activation_refused", detail: "wrong_audience" });
    // A's intent registered under B's account.
    expect((await register(b.sylo, a.intent)).json).toEqual({ error: "intent_refused", detail: "wrong_account" });
    expect((await logOf(a.person)).entries).toEqual([]);
  });

  it("reads under a routine intent need a receipt the key-release Worker signed, and none is built in yet", async () => {
    const person = await newPerson();
    const sylo = await syloOf(person);
    const now = backend.clock.now;
    const routine = encodeBase64url(freshNonce());
    const members = {
      kind: "routine",
      account: person.account,
      bundle: person.chain.last().head,
      scopes: [{ scope: "core", epoch: 1 }],
      nbf: now,
      exp: now + 24 * HOUR,
      reads: 10,
      routine,
      schedule: { every: "day" },
      releases: 10,
    };
    const intent = ok(person.device.sign("intent", members, "passcode")).signed;
    const id = ok(person.crypto.decodeObject("intent", intent)).id;
    expect((await register(sylo, intent)).json).toMatchObject({ kind: "routine", reads: 10, used: 0 });
    const target = "/v1/records/core/memory/m1";
    expect((await syloGet(sylo, id, target)).json).toEqual({ error: "activation_refused", detail: "wrong_audience" });
    const withReceipt = service(sylo, request("GET", target), { intent: id, receipt: new Uint8Array(200).fill(1) });
    expect((await backend.send(withReceipt)).json).toEqual({ error: "activation_refused", detail: "invalid_key" });
    // A receipt under a session intent is no part of its request.
    const session = await personWithSylo();
    const stray = service(session.sylo, request("GET", target), { intent: session.id, receipt: new Uint8Array(10) });
    expect((await backend.send(stray)).json).toEqual({ error: "invalid_request" });
  });
});

describe("cancel statements", () => {
  it("stop a routine for good, at registration and at every use; a cancel naming a session intent changes nothing", async () => {
    const { person, sylo, id: session } = await personWithSylo();
    const now = backend.clock.now;
    const routine = encodeBase64url(freshNonce());
    const members = {
      kind: "routine",
      account: person.account,
      bundle: person.chain.last().head,
      scopes: [{ scope: "core", epoch: 1 }],
      nbf: now,
      exp: now + 24 * HOUR,
      reads: 10,
      routine,
      schedule: { every: "day" },
      releases: 10,
    };
    const intent = ok(person.device.sign("intent", members, "passcode")).signed;
    expect((await register(sylo, intent)).status).toBe(200);
    const cancel = (target: Record<string, unknown>) =>
      ok(person.device.sign("cancel", { account: person.account, bundle: person.chain.last().head, at: now, ...target }, "background")).signed;
    const post = (statement: Uint8Array) => backend.send(asApp(person, request("POST", "/v1/cancels", JSON.stringify({ cancel: encodeBase64url(statement) }))));
    expect((await post(cancel({ routine }))).json).toEqual({ routine, recorded: true });
    expect((await post(cancel({ routine }))).json).toEqual({ routine, recorded: true });
    expect((await register(sylo, intent)).json).toEqual({ error: "intent_refused", detail: "cancelled" });
    const routineId = ok(person.crypto.decodeObject("intent", intent)).id;
    expect((await syloGet(sylo, routineId, "/v1/records/core/memory/m1")).json).toEqual({ error: "intent_refused", detail: "cancelled" });
    // From your Sylo too, passing on what a device sent it.
    const fromSylo = await backend.send(
      service(sylo, request("POST", "/v1/cancels", JSON.stringify({ cancel: encodeBase64url(cancel({ intent: session })) }))),
    );
    expect(fromSylo.json).toEqual({ intent: encodeBase64url(session), recorded: true });
    expect((await syloWrite(sylo, session, [put(m1, sealAsSylo(sylo, m1, "still"))])).status).toBe(200);
    const stranger = await newPerson();
    const foreign = ok(
      stranger.device.sign("cancel", { account: stranger.account, bundle: stranger.chain.last().head, at: now, routine }, "background"),
    ).signed;
    expect((await post(foreign)).json).toEqual({ error: "cancel_refused", detail: "wrong_account" });
  });
});

describe("what your Sylo reads", () => {
  it("never a scope its intent doesn't name, vault above all; it writes there neither", async () => {
    const { person, sylo, id } = await personWithSylo();
    const files = { scope: "files", kind: "doc", id: "d1", version: 1 };
    const vault = { scope: "vault", kind: "login", id: "l1", version: 1 };
    expect((await appWrite(person, [put(files, sealAsDevice(person, files, "doc")), put(vault, sealAsDevice(person, vault, "pw"))])).status).toBe(200);
    expect((await syloGet(sylo, id, "/v1/records/files/doc/d1")).json).toEqual({ error: "not_in_intent" });
    expect((await syloGet(sylo, id, "/v1/records/vault/login")).json).toEqual({ error: "not_in_intent" });
    const vault2 = { ...vault, id: "l2" };
    expect((await syloWrite(sylo, id, [put(vault2, sealAsDevice(person, vault2, "pw"))])).json).toEqual({ error: "not_in_intent" });
    expect((await syloWrite(sylo, id, [{ op: "delete", ...vault, version: 2 }])).json).toEqual({ error: "not_in_intent" });
    expect((await logOf(person)).entries).toEqual([]);
  });

  it("withholds, uncounted, a record sealed to an epoch its intent doesn't name", async () => {
    const now = backend.clock.now;
    const epochs = [
      { scope: "conversation", epoch: 1, from: now },
      { scope: "conversation", epoch: 2, from: now + HOUR },
      { scope: "core", epoch: 1, from: now },
    ];
    const person = await newPerson(epochs);
    const turn = { scope: "conversation", kind: "turn", id: "t1", version: 1 };
    expect((await appWrite(person, [put(turn, sealAsDevice(person, turn, "hi"))])).status).toBe(200);
    const sylo = await syloOf(person);
    const { intent, id } = sessionIntent(sylo, { scopes: [{ scope: "conversation", epoch: 2 }] });
    expect((await register(sylo, intent)).status).toBe(200);
    const one = await syloGet(sylo, id, "/v1/records/conversation/turn/t1");
    expect(one.json).toEqual({ record: { ...turn, at: now, withheld: "epoch_not_granted" }, used: 0 });
    const page = await syloGet(sylo, id, "/v1/records/conversation/turn");
    expect(page.json).toEqual({ records: [{ ...turn, at: now, withheld: "epoch_not_granted" }], used: 0 });
    expect((await logOf(person)).entries).toEqual([]);
  });

  it("stops at its root's read budget: a page served up to what's left, then read_budget_exhausted", async () => {
    const { person, sylo, id } = await personWithSylo({ reads: 2 });
    const changes = ["a", "b", "c"].map((name) => {
      const address = { ...m1, id: name };
      return put(address, sealAsSylo(sylo, address, name));
    });
    expect((await syloWrite(sylo, id, changes)).status).toBe(200);
    const page = await syloGet(sylo, id, "/v1/records/core/memory");
    expect(((page.json?.records ?? []) as { id: string }[]).map((record) => record.id)).toEqual(["a", "b"]);
    expect(page.json).toMatchObject({ next: "b", used: 2 });
    expect((await syloGet(sylo, id, "/v1/records/core/memory?after=b")).json).toEqual({ error: "read_budget_exhausted" });
    expect((await syloGet(sylo, id, "/v1/records/core/memory/c")).json).toEqual({ error: "read_budget_exhausted" });
    const log = await logOf(person);
    expect(log.bodies).toHaveLength(1);
    expect(log.bodies[0]).toMatchObject({ event: "read", items: [{ id: "a" }, { id: "b" }] });
  });

  it("never spends past the budget under concurrent reads", async () => {
    const { person, sylo, id } = await personWithSylo({ reads: 3 });
    expect((await syloWrite(sylo, id, [put(m1, sealAsSylo(sylo, m1, "x"))])).status).toBe(200);
    const answers = await Promise.all(Array.from({ length: 8 }, () => syloGet(sylo, id, "/v1/records/core/memory/m1")));
    const codes = answers.map((answer) => (answer.status === 200 ? "served" : String(answer.json?.error))).sort();
    expect(codes).toEqual([...Array(5).fill("read_budget_exhausted"), ...Array(3).fill("served")]);
    expect((await logOf(person)).entries).toHaveLength(3);
  });

  it("serves nothing when its read can't be logged: no current epoch of core to seal the entry to", async () => {
    const now = backend.clock.now;
    const epochs = [
      { scope: "conversation", epoch: 1, from: now },
      { scope: "core", epoch: 1, from: now + HOUR },
    ];
    const { person, sylo, id } = await personWithSylo({}, epochs);
    const turn = { scope: "conversation", kind: "turn", id: "t1", version: 1 };
    expect((await syloWrite(sylo, id, [put(turn, sealAsSylo(sylo, turn, "hi"))])).status).toBe(200);
    expect((await syloGet(sylo, id, "/v1/records/conversation/turn/t1")).json).toEqual({ error: "log_unavailable" });
    expect((await syloWrite(sylo, id, [{ op: "delete", ...turn, version: 2 }])).json).toEqual({ error: "log_unavailable" });
    expect((await register(sylo, sessionIntent(sylo).intent)).json).toMatchObject({ used: 0 });
    const { rows } = await backend.pool.query("SELECT count(*)::int AS n FROM api.unlock_log WHERE user_id = $1", [person.user.user]);
    expect(rows[0]).toEqual({ n: 0 });
  });
});

describe("changesets", () => {
  it("apply once: a retry with the same body answers as the first, another body under the key is id_reused", async () => {
    const { person, sylo, id } = await personWithSylo();
    const key = freshNonce();
    const envelope = sealAsSylo(sylo, m1, "x");
    const first = await syloWrite(sylo, id, [put(m1, envelope)], key);
    backend.clock.now += 1000;
    try {
      expect((await syloWrite(sylo, id, [put(m1, envelope)], key)).json).toEqual(first.json);
      expect((await syloWrite(sylo, id, [put({ ...m1, id: "m2" }, sealAsSylo(sylo, { ...m1, id: "m2" }, "y"))], key)).json).toEqual({ error: "id_reused" });
    } finally {
      backend.clock.now -= 1000;
    }
    const appKey = freshNonce();
    const m3 = { ...m1, id: "m3" };
    const appEnvelope = sealAsDevice(person, m3, "z");
    const applied = await appWrite(person, [put(m3, appEnvelope)], appKey);
    expect((await appWrite(person, [put(m3, appEnvelope)], appKey)).json).toEqual(applied.json);
  });

  it("apply once under concurrent retries: copies sent at once, each overlapping the first attempt, answer as one apply", async () => {
    const { person, sylo, id } = await personWithSylo();
    const key = freshNonce();
    const envelope = sealAsSylo(sylo, m1, "x");
    const answers = await Promise.all(Array.from({ length: 6 }, () => syloWrite(sylo, id, [put(m1, envelope)], key)));
    expect(answers.map((answer) => answer.status)).toEqual(Array(6).fill(200));
    for (const answer of answers) {
      expect(answer.json).toEqual(answers[0]?.json);
    }
    const stored = await backend.pool.query(
      "SELECT (SELECT count(*)::int FROM api.changesets WHERE user_id = $1) AS changesets, (SELECT max(version) FROM api.records WHERE user_id = $1) AS version",
      [person.user.user],
    );
    expect(stored.rows[0]).toEqual({ changesets: 1, version: 1 });
    // A different body under the same key, sent while copies of the first are in flight, is refused and changes nothing.
    const other = { ...m1, id: "m2" };
    const mixed = await Promise.all([
      syloWrite(sylo, id, [put(m1, envelope)], key),
      syloWrite(sylo, id, [put(other, sealAsSylo(sylo, other, "y"))], key),
      syloWrite(sylo, id, [put(m1, envelope)], key),
    ]);
    expect(mixed.map((answer) => answer.json)).toEqual([answers[0]?.json, { error: "id_reused" }, answers[0]?.json]);
    expect((await backend.pool.query("SELECT count(*)::int AS n FROM api.records WHERE user_id = $1", [person.user.user])).rows[0]).toEqual({ n: 1 });
  });

  it("compare-and-set: each change that doesn't follow its record's newest version is named", async () => {
    const { person } = await personWithSylo();
    const a = { ...m1, id: "a" };
    const b = { ...m1, id: "b" };
    expect((await appWrite(person, [put(a, sealAsDevice(person, a, "a1"))])).status).toBe(200);
    const stale = await appWrite(person, [put({ ...a, version: 1 }, sealAsDevice(person, a, "again")), { op: "delete", ...b, version: 1 }]);
    expect([stale.status, stale.json]).toEqual([
      409,
      {
        error: "version_conflict",
        conflicts: [
          { index: 0, version: 1 },
          { index: 1, version: 0 },
        ],
      },
    ]);
    expect((await appWrite(person, [{ op: "delete", ...a, version: 2 }])).status).toBe(200);
    expect((await appWrite(person, [{ op: "delete", ...a, version: 3 }])).json).toMatchObject({ error: "version_conflict" });
    const a3 = { ...a, version: 3 };
    expect((await appWrite(person, [put(a3, sealAsDevice(person, a3, "back"))])).status).toBe(200);
    const read = await backend.send(asApp(person, request("GET", "/v1/records/core/memory/a")));
    expect(read.json?.record).toMatchObject({ version: 3 });
  });

  it("refuses envelopes the backend can tell are wrong: not one, another address's, another scope's epoch, unauthenticated", async () => {
    const { person, sylo, id } = await personWithSylo();
    expect((await syloWrite(sylo, id, [put(m1, new Uint8Array([1, 2, 3]))])).json).toEqual({ error: "invalid_envelope", detail: "malformed" });
    expect((await syloWrite(sylo, id, [put(m1, sealAsSylo(sylo, { ...m1, version: 2 }, "x"))])).json).toEqual({ error: "wrong_context" });
    const ctx = recordContext("core", "memory", "m1", 1);
    const conversationKey = ok(person.device.seal({ chain: person.chain, scope: "conversation", ctx, plaintext: encoder.encode("x"), now: backend.clock.now }));
    expect((await appWrite(person, [put(m1, conversationKey.envelope)])).json).toEqual({ error: "wrong_epoch" });
    const unauthenticated = ok(syloChain(sylo).sealToCurrent({ scope: "core", ctx, plaintext: encoder.encode("x"), now: backend.clock.now })).envelope;
    expect((await syloWrite(sylo, id, [put(m1, unauthenticated)])).json).toEqual({ error: "not_authenticated" });
    expect((await appWrite(person, [put(m1, unauthenticated)])).json).toEqual({ error: "not_authenticated" });
  });

  it("logs your Sylo's deletes and overwrites as write entries, and not its new records nor an app's writes", async () => {
    const { person, sylo, id } = await personWithSylo();
    expect((await syloWrite(sylo, id, [put(m1, sealAsSylo(sylo, m1, "v1"))])).status).toBe(200);
    const m2 = { ...m1, version: 2 };
    expect((await syloWrite(sylo, id, [put(m2, sealAsSylo(sylo, m2, "v2"))])).status).toBe(200);
    expect((await syloWrite(sylo, id, [{ op: "delete", ...m1, version: 3 }])).status).toBe(200);
    const deleted = await backend.send(asApp(person, request("GET", "/v1/records/core/memory/m1")));
    expect(deleted.json).toEqual({ record: { ...m1, version: 3, at: backend.clock.now, deleted: true } });
    const d = { ...m1, id: "d" };
    expect((await appWrite(person, [put(d, sealAsDevice(person, d, "1"))])).status).toBe(200);
    expect((await appWrite(person, [{ op: "delete", ...d, version: 2 }])).status).toBe(200);
    const log = await logOf(person);
    expect(log.bodies).toEqual([
      expect.objectContaining({ event: "write", intent: id, items: [{ scope: "core", kind: "memory", id: "m1", version: 1 }] }),
      expect.objectContaining({ event: "write", intent: id, items: [{ scope: "core", kind: "memory", id: "m1", version: 2 }] }),
    ]);
  });

  it("re-wraps forward to a newer epoch, logged, keeping the version; the Sylo opens the moved envelope", async () => {
    const start = backend.clock.now;
    const epochs = [
      { scope: "conversation", epoch: 1, from: start - 2 * HOUR },
      { scope: "core", epoch: 1, from: start - 2 * HOUR },
    ];
    const person = await newPerson(epochs);
    const turn = { scope: "conversation", kind: "turn", id: "t1", version: 1 };
    const sealed = sealAsDevice(person, turn, "old epoch");
    expect((await appWrite(person, [put(turn, sealed)])).status).toBe(200);
    await nextHead(person, [...epochs, { scope: "conversation", epoch: 2, from: start }]);
    const sylo = await syloOf(person);
    const scopes = [
      { scope: "conversation", epoch: 1 },
      { scope: "conversation", epoch: 2 },
      { scope: "core", epoch: 1 },
    ];
    const { intent, id } = sessionIntent(sylo, { scopes });
    expect((await register(sylo, intent)).status).toBe(200);
    openKeys(sylo, intent);
    const ctx = recordContext("conversation", "turn", "t1", 1);
    const moved = ok(sylo.activation.rewrap({ chain: syloChain(sylo), scope: "conversation", ctx, envelope: sealed, now: start })).envelope;
    if (moved === null) {
      throw new Error("the envelope was already in the current epoch");
    }
    const header = headerOf(sylo.crypto, moved);
    // An intent naming only the epoch it moves to doesn't cover the one it moves from.
    const narrow = sessionIntent(sylo, { scopes: [{ scope: "conversation", epoch: 2 }] });
    expect((await register(sylo, narrow.intent)).status).toBe(200);
    expect((await syloWrite(sylo, narrow.id, [{ op: "rewrap", ...turn, header }])).json).toEqual({ error: "not_in_intent" });
    expect((await syloWrite(sylo, id, [{ op: "rewrap", ...turn, header }])).status).toBe(200);
    const read = await syloGet(sylo, id, "/v1/records/conversation/turn/t1");
    expect(read.json?.record).toMatchObject({ version: 1, envelope: encodeBase64url(moved) });
    const opened = ok(sylo.activation.open({ chain: syloChain(sylo), scope: "conversation", ctx, envelope: moved, now: start }));
    expect(new TextDecoder().decode(opened.plaintext)).toBe("old epoch");
    // Moved already: the same move again goes nowhere forward.
    expect((await syloWrite(sylo, id, [{ op: "rewrap", ...turn, header }])).json).toEqual({ error: "wrong_epoch" });
    const log = await logOf(person);
    expect(log.bodies.map((body) => body.event)).toEqual(["write", "read"]);
    expect(log.bodies[0]).toMatchObject({ items: [{ scope: "conversation", kind: "turn", id: "t1", version: 1 }] });
    const changes = await backend.send(asApp(person, request("GET", "/v1/changes")));
    expect(((changes.json?.changes ?? []) as unknown[]).at(-1)).toMatchObject({ id: "t1", version: 1, rewrapped: true });
  });

  it("are never refused for the quota when they don't grow usage, and are when they would pass it", async () => {
    const { person } = await personWithSylo();
    const a = { ...m1, id: "a" };
    expect((await appWrite(person, [put(a, sealAsDevice(person, a, "a"))])).status).toBe(200);
    // What the person holds already, as the backend counts it: all but a few bytes of the quota.
    await backend.pool.query("UPDATE api.records SET size = $2 WHERE user_id = $1", [person.user.user, RECORDS_QUOTA - 10]);
    const b = { ...m1, id: "b" };
    expect((await appWrite(person, [put(b, sealAsDevice(person, b, "b"))])).json).toEqual({ error: "quota_exceeded" });
    expect((await appWrite(person, [{ op: "delete", ...a, version: 2 }])).status).toBe(200);
  });

  // records.full-drive-chat: a Drive full to the plan's wall stops what fills it and never the records that are your Sylo (rule 39.6).
  it("records.full-drive-chat: at the plan's wall a message and a memory note are taken, and a file record and an app's saved items are refused", async () => {
    const { person, sylo, id } = await personWithSylo();
    const a = { ...m1, id: "a" };
    expect((await appWrite(person, [put(a, sealAsDevice(person, a, "a"))])).status).toBe(200);
    // The whole of a 10 MB test limit held by one record: the one quota has nothing left, the records' sub-cap has room.
    await backend.pool.query("UPDATE api.users SET storage_test_limit = $2 WHERE id = $1", [person.user.user, 10_485_760]);
    await backend.pool.query("UPDATE api.records SET size = $2 WHERE user_id = $1", [person.user.user, 10_485_760]);
    const message = { scope: "conversation", kind: "message", id: "c1", version: 1 };
    const note = { ...m1, id: "n1" };
    expect((await syloWrite(sylo, id, [put(message, sealAsSylo(sylo, message, "hello"))])).status).toBe(200);
    expect((await syloWrite(sylo, id, [put(note, sealAsSylo(sylo, note, "a note"))])).status).toBe(200);
    const file = { scope: "files", kind: "file", id: "f1", version: 1 };
    const saved = { scope: "core", kind: "app-kv", id: "k1", version: 1 };
    expect((await appWrite(person, [put(file, sealAsDevice(person, file, "f"))])).json).toEqual({ error: "quota_exceeded" });
    expect((await appWrite(person, [put(saved, sealAsDevice(person, saved, "k"))])).json).toEqual({ error: "quota_exceeded" });
    // One changeset holding both is refused whole: the filling record decides.
    const both = { ...message, id: "c2" };
    expect((await appWrite(person, [put(both, sealAsDevice(person, both, "again")), put(file, sealAsDevice(person, file, "f"))])).json).toEqual({
      error: "quota_exceeded",
    });
    // Freed, the file record is taken.
    await backend.pool.query("UPDATE api.records SET size = 300 WHERE user_id = $1 AND id = 'a'", [person.user.user]);
    expect((await appWrite(person, [put(file, sealAsDevice(person, file, "f"))])).status).toBe(200);
  });
});

describe("a song's and a playlist's copy, as the outbox sends them", () => {
  it("are taken under an intent naming files alone, in changesets of their own, versions and deletes in order; mixed or under the session's, nothing is", async () => {
    const { person, sylo, intent, id: session } = await personWithSylo();
    const sub = ok(
      person.device.sign(
        "intent",
        {
          kind: "sub",
          account: person.account,
          bundle: person.chain.last().head,
          scopes: [{ scope: "files", epoch: 1 }],
          nbf: backend.clock.now,
          exp: backend.clock.now + HOUR / 2,
          reads: 100,
          aud: sylo.activation.id,
          parent: ok(person.crypto.decodeObject("intent", intent)).id,
        },
        "background",
      ),
    ).signed;
    expect((await register(sylo, sub)).status).toBe(200);
    openKeys(sylo, sub);
    const files = ok(person.crypto.decodeObject("intent", sub)).id;
    const track = { scope: "files", kind: "track", id: `f${"A".repeat(21)}`, version: 1 };
    const playlist = { scope: "files", kind: "playlist", id: `l${"A".repeat(21)}`, version: 1 };
    const message = { scope: "conversation", kind: "message", id: "c1", version: 1 };
    const [song, list, said] = [track, playlist, message].map((address) => put(address, sealAsSylo(sylo, address, "words"))) as [
      ReturnType<typeof put>,
      ReturnType<typeof put>,
      ReturnType<typeof put>,
    ];
    // Together, neither intent names both scopes: the whole changeset is refused, the message with it.
    expect((await syloWrite(sylo, session, [song, said])).json).toEqual({ error: "not_in_intent" });
    expect((await syloWrite(sylo, files, [song, said])).json).toEqual({ error: "not_in_intent" });
    expect((await syloWrite(sylo, session, [song])).json).toEqual({ error: "not_in_intent" });

    expect((await syloWrite(sylo, session, [said])).status).toBe(200);
    expect((await syloWrite(sylo, files, [song, list])).status).toBe(200);
    const played = { ...track, version: 2 };
    expect((await syloWrite(sylo, files, [put(played, sealAsSylo(sylo, played, "played"))])).status).toBe(200);
    expect((await syloGet(sylo, files, `/v1/records/files/track/${track.id}`)).json).toMatchObject({ record: { ...played } });
    expect((await syloGet(sylo, session, `/v1/records/files/track/${track.id}`)).json).toEqual({ error: "not_in_intent" });
    expect((await syloWrite(sylo, files, [{ op: "delete", ...track, version: 3 }])).status).toBe(200);
    expect((await syloWrite(sylo, files, [{ op: "delete", ...track, version: 3 }])).json).toMatchObject({ error: "version_conflict" });
  });
});

describe("the change feed and the epochs", () => {
  it("pages the feed by changesets, shows your Sylo only its scopes, and refuses a cursor past the latest", async () => {
    const { person, sylo, id } = await personWithSylo();
    const files = { scope: "files", kind: "doc", id: "d1", version: 1 };
    expect((await appWrite(person, [put(m1, sealAsDevice(person, m1, "1")), put(files, sealAsDevice(person, files, "f"))])).status).toBe(200);
    const m2 = { ...m1, id: "m2" };
    expect((await syloWrite(sylo, id, [put(m2, sealAsSylo(sylo, m2, "2"))])).status).toBe(200);
    expect((await appWrite(person, [{ op: "delete", ...files, version: 2 }])).status).toBe(200);
    const now = backend.clock.now;
    const all = await backend.send(asApp(person, request("GET", "/v1/changes")));
    expect(all.json).toEqual({
      changes: [
        { cursor: 1, ...m1, at: now },
        { cursor: 1, ...files, at: now },
        { cursor: 2, ...m2, at: now },
        { cursor: 3, ...files, version: 2, at: now, deleted: true },
      ],
      latest: 3,
    });
    // biome-ignore lint/security/noSecrets: a route's target, not a secret.
    const paged = await backend.send(asApp(person, request("GET", "/v1/changes?limit=1")));
    expect(paged.json).toEqual({
      changes: [
        { cursor: 1, ...m1, at: now },
        { cursor: 1, ...files, at: now },
      ],
      latest: 3,
      next: 1,
    });
    const sylos = await syloGet(sylo, id, "/v1/changes?after=1");
    expect(sylos.json).toEqual({ changes: [{ cursor: 2, ...m2, at: now }], latest: 3 });
    expect((await backend.send(asApp(person, request("GET", "/v1/changes?after=4")))).json).toEqual({ error: "cursor_expired" });
  });

  it("counts what each key id seals, with the epoch the newest head gives it", async () => {
    const { person } = await personWithSylo();
    expect(
      (await appWrite(person, [put(m1, sealAsDevice(person, m1, "1")), put({ ...m1, id: "m2" }, sealAsDevice(person, { ...m1, id: "m2" }, "2"))])).status,
    ).toBe(200);
    const kid = person.chain.last().scopes.find((entry) => entry.scope === "core")?.kid ?? new Uint8Array();
    const answer = await backend.send(asApp(person, request("GET", "/v1/epochs")));
    expect(answer.json).toEqual({ epochs: [{ kid: encodeBase64url(kid), records: 2, blobs: 0, scope: "core", epoch: 1 }] });
  });
});
