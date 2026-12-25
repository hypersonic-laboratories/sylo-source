// Deleting an account against the real backend and the real crypto core (backend API spec, rules 117 to 126): asked for and cancelled only
// with a presence key's proof, by any listed device; read, and checked, by every device; waited for; then purged from every table and the
// bucket, the account kept as deleted so its genesis never starts again, the person told by email once, and the edge asked to wipe the
// person's objects until it does.
import { randomUUID } from "node:crypto";
import type { DevDevice, KeyRelease, SyloCrypto, TapeMap } from "@sylo/crypto";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { type BlobStore, memoryStore } from "../blob-store.ts";
import { bearer, devSignIn, emailSignIn, json, type RawAnswer, type RawRequest, type SignedIn, startBackend, type TestBackend } from "../test/backend.ts";
import { instance, realCore } from "../test/core.ts";
import { freshNonce, sha256Of } from "../test/fake-requests.ts";
import { joinerSend } from "../test/pairing.ts";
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
  SCOPES,
  sessionIntent,
  syloOf,
} from "../test/sylo.ts";
import { type EdgeWipe, purgeDue, USER_TABLES, type Wiped } from "./deletion.ts";
import { PAIRING_LIMITS } from "./limits.ts";

const WAIT = 5 * 60_000;
const encoder = new TextEncoder();

let backend: TestBackend;
let crypto: SyloCrypto;
let worker: KeyRelease;
let named = 0;
const memory = memoryStore();
/** The bucket, which a test can make refuse deletes or listings, as a store out of reach does. */
const bucket: { failing: boolean; unlisted: (owner: string) => boolean } = { failing: false, unlisted: () => false };
const store: BlobStore = {
  put: (name, body, length, sha256) => memory.put(name, body, length, sha256),
  get: (name, start, length) => memory.get(name, start, length),
  delete: (name) => (bucket.failing ? Promise.reject(new Error("bucket out of reach")) : memory.delete(name)),
  namesOf: (owner) => (bucket.unlisted(owner) ? Promise.reject(new Error("bucket out of reach")) : memory.namesOf(owner)),
};
/** The edge as the purge reaches it: every wipe asked for, and what it answers now. */
const edge: { wipes: { user: string; account: Uint8Array }[]; answer: Wiped } = { wipes: [], answer: { ok: true } };
const wipe: EdgeWipe = async (purged) => {
  edge.wipes.push(purged);
  return edge.answer;
};

beforeAll(async () => {
  crypto = await instance("local");
  worker = crypto.importKeyRelease(crypto.createKeyRelease().master);
  backend = await startBackend({
    core: await realCore(),
    blobs: store,
    wipe,
    deletionWaitMs: WAIT,
    devNames: Array.from({ length: 24 }, (_, index) => `deleting-${index}`),
  });
});
afterAll(() => backend.close());

/** Each person's dev name, which a second device of theirs signs in with. */
const names = new Map<Person, string>();

async function newPerson(): Promise<Person> {
  named += 1;
  const person = await enrollPerson(backend, `deleting-${named}`);
  names.set(person, `deleting-${named}`);
  return person;
}

/** An app write with a request proof by the person's device, signed with its key of `role`. */
function provenWith(person: Person, sent: RawRequest, role: "background" | "passcode"): RawRequest {
  const body = typeof sent.body === "string" ? encoder.encode(sent.body) : (sent.body ?? new Uint8Array());
  const digest = person.crypto.requestDigest({ method: sent.method, target: sent.target, bodyDigest: sha256Of(body) });
  const members = { account: person.account, bundle: person.chain.last().head, request: digest, at: backend.clock.now };
  const proof = ok(person.device.sign("request-proof", members, role)).signed;
  return { ...sent, headers: [...(sent.headers ?? []), bearer(person.user.token), ["sylo-proof", encodeBase64url(proof)]] };
}

function languageHeader(language: string | undefined): Pick<RawRequest, "headers"> {
  return language === undefined ? {} : { headers: [["accept-language", language]] };
}

function askDeletion(person: Person, role: "background" | "passcode" = "passcode", language?: string): Promise<RawAnswer> {
  return backend.send(provenWith(person, { ...request("POST", "/v1/deletion"), ...languageHeader(language) }, role));
}

function cancelDeletion(person: Person, role: "background" | "passcode" = "passcode", language?: string): Promise<RawAnswer> {
  return backend.send(provenWith(person, { ...request("DELETE", "/v1/deletion"), ...languageHeader(language) }, role));
}

function readDeletion(token: string): Promise<RawAnswer> {
  return backend.send({ method: "GET", target: "/v1/deletion", headers: [bearer(token)] });
}

/** A second device of the person's, joined with the recovery words and listed in a head it signs, as rule 98 has a device join. */
async function joinSecond(person: Person): Promise<Person> {
  const { words, wrap } = person.device.recovery(person.chain);
  const recovered: DevDevice = ok(person.crypto.recoverDevDevice({ chain: person.chain, words, wrap })).device;
  const user: SignedIn = await devSignIn(backend, names.get(person) ?? "", { identity: recovered.info().identity });
  const last = ok(person.crypto.decodeObject("bundle", person.heads.at(-1) ?? new Uint8Array()));
  const devices = [...(last.object.devices as TapeMap[]), recovered.deviceEntry()].sort((a, b) => Buffer.compare(a.id as Uint8Array, b.id as Uint8Array));
  const members: TapeMap = {
    seq: person.chain.last().seq + 1,
    account: person.account,
    prev: last.id,
    at: backend.clock.now,
    devices,
    scopes: last.object.scopes,
    // The vault's security version goes on, as every head after one that carried it must (crypto objects spec, rule 120).
    ...(person.chain.last().vault === null ? {} : { ext: { vault: person.chain.last().vault } }),
  };
  const { head } = ok(recovered.signHead(members));
  expect((await backend.send(json("POST", "/v1/bundle", { head: encodeBase64url(head) }, [bearer(user.token)]))).status).toBe(200);
  ok(person.chain.extend(head));
  person.heads.push(head);
  return { ...person, device: recovered, user };
}

/** The tables whose rows hold a `user_id`: every one of them must hold none of a purged user's. */
async function userTables(): Promise<string[]> {
  const { rows } = await backend.pool.query(
    "SELECT table_name FROM information_schema.columns WHERE table_schema = 'api' AND column_name = 'user_id' ORDER BY table_name",
  );
  return rows.map((row: { table_name: string }) => row.table_name);
}

async function rowsOf(userId: string): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const table of await userTables()) {
    const { rows } = await backend.pool.query(`SELECT count(*)::int AS n FROM api.${table} WHERE user_id = $1`, [userId]);
    counts[table] = rows[0].n;
  }
  const nonces = await backend.pool.query("SELECT count(*)::int AS n FROM api.nonces WHERE kind = 'proof' AND owner = $1", [userId]);
  const users = await backend.pool.query("SELECT count(*)::int AS n FROM api.users WHERE id = $1", [userId]);
  return { ...counts, nonces: nonces.rows[0].n, users: users.rows[0].n };
}

/** Something of every kind the backend keeps for a person: a registration with its push token, the recovery wrap, a record, two blobs (one
 * deleted), an Unlock Log entry, an intent your Sylo registered, a cancel record, a routine's deposit, a report to the team, an Apple
 * subscription with the app account token, and a billing count. */
async function fillStores(person: Person): Promise<void> {
  const send = async (sent: RawRequest) => {
    const answer = await backend.send(sent);
    expect([answer.status, answer.json?.error]).toEqual([200, undefined]);
  };
  const device = `/v1/devices/${encodeBase64url(person.device.info().id)}`;
  await send(proven(person, json("PUT", device, { platform: "ios" })));
  await send(proven(person, json("PUT", `${device}/push`, { service: "fcm", token: `token-${named}` })));
  await send(proven(person, json("PUT", "/v1/ark-wrap", { wrap: encodeBase64url(person.device.recovery(person.chain).wrap) })));
  const address = { scope: "core", kind: "memory", id: "m1", version: 1 };
  const ctx = recordContext(address.scope, address.kind, address.id, address.version);
  const envelope = ok(person.device.seal({ chain: person.chain, scope: "core", ctx, plaintext: encoder.encode("noted"), now: backend.clock.now })).envelope;
  await send(proven(person, request("POST", "/v1/changesets", changeset([{ op: "put", ...address, envelope }]))));
  for (const id of ["b1", "b2"]) {
    const blob = ok(
      person.device.seal({
        chain: person.chain,
        scope: "files",
        ctx: { use: "blob", scope: "files", id },
        plaintext: encoder.encode(id),
        now: backend.clock.now,
      }),
    ).envelope;
    await send(proven(person, request("PUT", `/v1/blobs/${id}`, blob)));
  }
  await send(proven(person, request("DELETE", `/v1/blobs/b2?idem=${encodeBase64url(freshNonce())}`)));
  const sylo = await syloOf(person);
  const session = sessionIntent(sylo);
  expect((await register(sylo, session.intent)).status).toBe(200);
  const now = backend.clock.now;
  const entry = ok(person.device.logEntry({ chain: person.chain, intent: session.intent, at: now, now })).envelope;
  await send(proven(person, json("POST", "/v1/unlock-log", { id: encodeBase64url(freshNonce()), envelope: encodeBase64url(entry) })));
  const routine = encodeBase64url(freshNonce());
  const base = { account: person.account, bundle: person.chain.last().head, scopes: [{ scope: "core", epoch: 1 }], nbf: now, exp: now + 24 * HOUR };
  const members = { ...base, kind: "routine", reads: 10, routine, schedule: { tz: "UTC", at: [420] }, releases: 10 };
  const intent = ok(person.device.sign("intent", members, "passcode")).signed;
  const deposit = ok(person.device.deposit({ keyreleasePk: worker.recipientPk, intent })).deposit;
  await send(proven(person, json("POST", "/v1/deposits", { intent: encodeBase64url(intent), deposit: encodeBase64url(deposit) })));
  // Another routine's cancel, as a cancel deletes the deposits of the routine it names (rule 103).
  const stopped = encodeBase64url(freshNonce());
  const statement = ok(
    person.device.sign("cancel", { account: person.account, bundle: person.chain.last().head, at: now, routine: stopped }, "background"),
  ).signed;
  await send(asApp(person, json("POST", "/v1/cancels", { cancel: encodeBase64url(statement) })));
  await send(asApp(person, json("POST", "/v1/feedback", { kind: "issue", text: "The chat stopped loading.", build: { platform: "ios", version: "1.0.0" } })));
  await send(proven(person, json("PUT", "/v1/ai-consent", { version: "2026-01-01" })));
  // What Apple's path keeps of a person, which only the commercial edition writes: their app account token and a subscription bound to them.
  const user = userOf(person);
  await backend.pool.query("INSERT INTO api.apple_accounts (user_id, app_account_token, created) VALUES ($1, $2, $3)", [user, randomUUID(), now]);
  await backend.pool.query(
    `INSERT INTO api.apple_subscriptions (original_transaction_id, user_id, environment, bound_at, state, product, period_end, renews, synced_at)
     VALUES ($1, $2, 'Sandbox', $3, 'active', 'plus', $4, true, $3)`,
    [String(3_000_000_000_000_000 + named), user, now, now + 30 * 24 * HOUR],
  );
  // A count of the person's billing asks this hour, which only the commercial edition's routes take.
  await backend.pool.query("INSERT INTO api.billing_counts (kind, user_id, hour, n) VALUES ('pages', $1, $2, 1)", [user, Math.floor(now / HOUR)]);
}

function userOf(person: Person): string {
  return person.user.user;
}

/** A person who signed in by email, so the backend holds an address to write to, with the account their first device started. */
async function emailPerson(address: string): Promise<Person> {
  const device = crypto.createDevDevice();
  const user = await emailSignIn(backend, address, { identity: device.info().identity });
  const { head } = ok(device.genesis({ at: backend.clock.now, epochs: SCOPES.map((scope) => ({ scope, epoch: 1, from: backend.clock.now })) }));
  expect((await backend.send(json("POST", "/v1/bundle", { head: encodeBase64url(head) }, [bearer(user.token)]))).status).toBe(200);
  const chain = ok(crypto.openChain({ heads: [head], pinned: null })).chain;
  return { backend, crypto, device, user, account: chain.last().account, heads: [head], chain, epochs: [] };
}

/** The purged users whose sweep of the bucket still waits, with when each was last tried. */
async function sweepsWaiting(): Promise<unknown[]> {
  return (await backend.pool.query("SELECT user_id, tried FROM api.purge_sweeps ORDER BY purged, user_id")).rows;
}

/** The `deletion.notice` lines about one kind of email, from the log's line `from` on. */
function noticesOf(kind: "requested" | "cancelled" | "deleted", from = 0) {
  return backend.logged.slice(from).filter((line) => line.event === "deletion.notice" && line.fields.kind === kind);
}

describe("asking for a deletion and cancelling it", () => {
  it("answers a read from a user with no key bundle yet with none, not no_bundle", async () => {
    const user = await emailSignIn(backend, "fresh-reader@example.com");
    const answer = await readDeletion(user.token);
    expect(answer.status).toBe(200);
    expect(answer.json).toEqual({});
  });

  it("takes a presence key's proof alone, answers the deletion with its due time, and gives a retry the first one", async () => {
    const person = await newPerson();
    const background = await askDeletion(person, "background");
    expect([background.status, background.json]).toEqual([401, { error: "proof_refused", detail: "wrong_key_role" }]);
    expect((await readDeletion(person.user.token)).json).toEqual({});

    const requested = backend.clock.now;
    const asked = await askDeletion(person);
    const device = encodeBase64url(person.device.info().id);
    expect(asked.json).toEqual({ deletion: { requested, due: requested + WAIT, device, proof: expect.any(String), started: false } });
    backend.clock.now += 60_000;
    expect((await askDeletion(person)).json).toEqual(asked.json);
    expect((await readDeletion(person.user.token)).json).toEqual(asked.json);
    expect((await cancelDeletion(person)).json).toEqual({});
  });

  it("answers every device of the account a proof each checks against its own chain, as a presence key's for this route", async () => {
    const person = await newPerson();
    const asked = await askDeletion(person);
    const second = await joinSecond(person);
    const read = await readDeletion(second.user.token);
    expect(read.json).toEqual(asked.json);
    const deletion = read.json?.deletion as { readonly proof: string } | undefined;
    const proof = new Uint8Array(Buffer.from(String(deletion?.proof), "base64url"));
    const digest = second.crypto.requestDigest({ method: "POST", target: "/v1/deletion", bodyDigest: sha256Of(new Uint8Array()) });
    const verified = ok(second.chain.verifyRequestProof({ proof, request: digest, presence: true }));
    expect([verified.device, verified.role]).toEqual([person.device.info().id, "passcode"]);
    const otherRoute = second.crypto.requestDigest({ method: "DELETE", target: "/v1/deletion", bodyDigest: sha256Of(new Uint8Array()) });
    expect(second.chain.verifyRequestProof({ proof, request: otherRoute, presence: true })).toEqual({ ok: false, code: "wrong_request" });
    expect((await cancelDeletion(second)).json).toEqual({});
  });

  it("is cancelled by another listed device with its presence key, never its background key; a cancel with none pending changes nothing", async () => {
    const person = await newPerson();
    const second = await joinSecond(person);
    await askDeletion(person);
    const background = await cancelDeletion(second, "background");
    expect([background.status, background.json]).toEqual([401, { error: "proof_refused", detail: "wrong_key_role" }]);
    expect((await readDeletion(person.user.token)).json).toHaveProperty("deletion");
    expect((await cancelDeletion(second)).json).toEqual({});
    expect((await readDeletion(person.user.token)).json).toEqual({});
    expect((await cancelDeletion(second)).json).toEqual({});
    backend.clock.now += WAIT;
    await backend.purge();
    expect((await readDeletion(person.user.token)).status).toBe(200);
  });

  it("tells the person by email when a deletion is asked for and when it's cancelled, once each, with no link and no id", async () => {
    const address = "deleting@example.com";
    // Forward from where the tests' clock is, and before the sign-in, so the session's tokens are fresh at it.
    backend.clock.now = Date.UTC(2026, 9, 14, 23, 43, 10);
    const person = await emailPerson(address);
    const from = backend.logged.length;
    const sent = () => backend.emails.filter((email) => email.to === address && email.subject !== "Your Sylo sign-in code");

    expect((await askDeletion(person)).status).toBe(200);
    await expect.poll(() => sent()).toHaveLength(1);
    // The due time to the minute, in UTC: the wait here is five minutes.
    expect(sent()[0]).toEqual({
      to: address,
      subject: "Your Sylo account will be deleted",
      text: expect.stringContaining(
        "Your account will be deleted\n\nYour Sylo account will be deleted on 14 October 2026 at 23:48 UTC.\n\nChanged your mind? Open Sylo on any of your devices and tap Keep my account.\n",
      ),
      html: expect.stringContaining(">Changed your mind? Open Sylo on any of your devices and tap Keep my account.</p>"),
      attachments: [expect.objectContaining({ content_id: "sylo-mark", disposition: "inline" })],
    });
    expect(sent()[0]?.html).not.toContain("href=");
    // A retry whose answer was lost changes nothing, and tells nothing again.
    backend.clock.now += 60_000;
    expect((await askDeletion(person)).status).toBe(200);

    expect((await cancelDeletion(person)).status).toBe(200);
    await expect.poll(() => sent()).toHaveLength(2);
    expect(sent()[1]).toEqual({
      to: address,
      subject: "Your Sylo account will no longer be deleted",
      text: expect.stringContaining("Your account is staying\n\nYour Sylo account will no longer be deleted.\n"),
      html: expect.stringContaining(">Your Sylo account will no longer be deleted.</p>"),
      attachments: [expect.objectContaining({ content_id: "sylo-mark", disposition: "inline" })],
    });
    expect(sent()[1]?.html).not.toContain("href=");
    expect((await cancelDeletion(person)).status).toBe(200);
    expect(sent()).toHaveLength(2);

    expect([...noticesOf("requested", from), ...noticesOf("cancelled", from)]).toEqual([
      { event: "deletion.notice", fields: { user: userOf(person), kind: "requested", outcome: "sent" } },
      { event: "deletion.notice", fields: { user: userOf(person), kind: "cancelled", outcome: "sent" } },
    ]);
    expect(JSON.stringify(backend.logged)).not.toContain(address);
    // Nothing in them acts on the account: no link of any kind, and no id of the user's, the account's or the device's.
    const words = JSON.stringify(sent());
    for (const absent of ["href", "http", "<a ", userOf(person), encodeBase64url(person.account), encodeBase64url(person.device.info().id)]) {
      expect(words).not.toContain(absent);
    }
  });

  it("writes the requested and cancelled notices in the language the request asks for", async () => {
    backend.clock.now = Date.UTC(2026, 9, 14, 23, 43, 10);
    const person = await emailPerson("deleting-ko@example.com");
    const sent = () => backend.emails.filter((email) => email.to === "deleting-ko@example.com" && email.subject !== "Your Sylo sign-in code");
    expect((await askDeletion(person, "passcode", "ko-KR")).status).toBe(200);
    await expect.poll(() => sent()).toHaveLength(1);
    expect(sent()[0]).toMatchObject({ subject: "사일로 계정이 삭제될 예정이에요", text: expect.stringContaining("2026년 10월 14일 23:48 UTC") });
    expect((await cancelDeletion(person, "passcode", "es-MX,es;q=0.9,en;q=0.8")).status).toBe(200);
    await expect.poll(() => sent()).toHaveLength(2);
    expect(sent()[1]).toMatchObject({ subject: "Tu cuenta de Sylo ya no se eliminará" });
    expect(JSON.stringify(backend.logged)).not.toMatch(/ko-KR|es-MX/);
  });

  it("asks and cancels all the same when an email fails or never answers, and tells a user with no address nothing", async () => {
    const person = await emailPerson("unlucky@example.com");
    const from = backend.logged.length;
    try {
      backend.sending.outcome = "never";
      expect((await askDeletion(person)).json).toHaveProperty("deletion");
      expect((await cancelDeletion(person)).json).toEqual({});
      expect((await readDeletion(person.user.token)).json).toEqual({});
      backend.sending.outcome = "refused";
      expect((await askDeletion(person)).json).toHaveProperty("deletion");
      await expect
        .poll(() => noticesOf("requested", from))
        .toEqual([{ event: "deletion.notice", fields: { user: userOf(person), kind: "requested", outcome: "refused" } }]);
    } finally {
      backend.sending.outcome = "sent";
    }
    expect((await readDeletion(person.user.token)).json).toHaveProperty("deletion");
    expect((await cancelDeletion(person)).json).toEqual({});

    const devUser = await newPerson();
    const devFrom = backend.logged.length;
    await askDeletion(devUser);
    await cancelDeletion(devUser);
    expect([...noticesOf("requested", devFrom), ...noticesOf("cancelled", devFrom)]).toEqual([
      { event: "deletion.notice", fields: { user: userOf(devUser), kind: "requested", outcome: "no_address" } },
      { event: "deletion.notice", fields: { user: userOf(devUser), kind: "cancelled", outcome: "no_address" } },
    ]);
  });

  it("refuses an app token without a proof, and every caller but an app", async () => {
    const person = await newPerson();
    const bare = await backend.send(asApp(person, request("POST", "/v1/deletion")));
    expect([bare.status, bare.json]).toEqual([401, { error: "proof_required" }]);
    expect((await readDeletion(person.user.token)).json).toEqual({});
  });
});

describe("whether an account was purged", () => {
  /** A phone with no session asks: the account's id and its address, and no credential. */
  const ask = (account: Uint8Array | string, source = "192.0.2.40") =>
    joinerSend(backend, "GET", `/v1/purged/${typeof account === "string" ? account : encodeBase64url(account)}`, undefined, source);

  it("is said of the account once it is purged, and of none that waits, was kept, or never was", async () => {
    const [going, staying] = [await newPerson(), await newPerson()];
    await askDeletion(going);
    await askDeletion(staying);
    await cancelDeletion(staying);
    backend.clock.now += WAIT - 1;
    expect((await ask(going.account)).json).toEqual({ purged: false });
    backend.clock.now += 1;
    // Due, and not purged yet: the answer is the record of the purge, never the clock.
    expect((await ask(going.account)).json).toEqual({ purged: false });
    expect(await backend.purge()).toMatchObject({ purged: 1 });
    const answers = await Promise.all([ask(going.account), ask(staying.account), ask(new Uint8Array(32).fill(9))]);
    expect(answers.map((answer) => [answer.status, answer.json])).toEqual([
      [200, { purged: true }],
      [200, { purged: false }],
      [200, { purged: false }],
    ]);
  });

  it("takes no session's token, refuses what is no account's id, and counts toward the limit of requests with no credential", async () => {
    const person = await newPerson();
    const signed = await backend.send({ method: "GET", target: `/v1/purged/${encodeBase64url(person.account)}`, headers: [bearer(person.user.token)] });
    expect([signed.status, signed.json]).toEqual([403, { error: "caller_not_allowed" }]);
    expect((await ask("short")).status).toBe(400);
    const statuses: number[] = [];
    for (let asked = 0; asked <= PAIRING_LIMITS.joinerPerMinute; asked += 1) {
      statuses.push((await ask(person.account, "192.0.2.41")).status);
    }
    expect([statuses.at(0), statuses.at(-1)]).toEqual([200, 429]);
  });
});

describe("the purge", () => {
  it("waits, then empties every table of the user's and their bucket objects, keeps the account as deleted, and has the edge wipe it", async () => {
    const person = await newPerson();
    const user = userOf(person);
    await fillStores(person);
    const before = await rowsOf(user);
    for (const table of ["bundle_heads", "devices", "sessions", "intents", "cancels", "records", "changesets", "changes", "blobs", "blob_deletes"]) {
      expect([table, before[table]]).not.toEqual([table, 0]);
    }
    for (const table of ["unlock_log", "ark_wraps", "deposits", "feedback", "ai_consent", "apple_accounts", "apple_subscriptions", "nonces", "users"]) {
      expect([table, before[table]]).not.toEqual([table, 0]);
    }
    expect(before.billing_counts).toBe(1);
    const objects = () => [...memory.objects.keys()].filter((name) => name.startsWith(`${user}/`));
    expect(objects()).toHaveLength(1);

    await askDeletion(person);
    backend.clock.now += WAIT - 1;
    expect(await backend.purge()).toMatchObject({ purged: 0 });
    expect((await rowsOf(user)).users).toBe(1);

    backend.clock.now += 1;
    edge.wipes = [];
    expect(await backend.purge()).toMatchObject({ purged: 1, wiped: 1 });
    expect(Object.entries(await rowsOf(user)).filter(([, count]) => count > 0)).toEqual([]);
    expect(objects()).toEqual([]);
    expect(edge.wipes).toEqual([{ user, account: person.account }]);
    const kept = await backend.pool.query("SELECT deleted, user_id, wiped FROM api.deleted_accounts WHERE account = $1", [person.account]);
    expect(kept.rows).toEqual([{ deleted: backend.clock.now, user_id: null, wiped: backend.clock.now }]);

    // The purged session is no credential; a new sign-in is a new user, whose genesis of the deleted account is refused.
    expect((await readDeletion(person.user.token)).status).toBe(401);
    const again = await devSignIn(backend, names.get(person) ?? "", { identity: person.device.info().identity });
    expect(again.user).not.toBe(user);
    const genesis = await backend.send(json("POST", "/v1/bundle", { head: encodeBase64url(person.heads[0] ?? new Uint8Array()) }, [bearer(again.token)]));
    expect([genesis.status, genesis.json]).toEqual([409, { error: "account_deleted" }]);
    expect(await backend.purge()).toMatchObject({ purged: 0, wiped: 0, waiting: 0 });
  });

  it("refuses a cancel that waited on the purge's rows as unauthenticated, never answering that the account stays", async () => {
    const person = await newPerson();
    const user = userOf(person);
    await askDeletion(person);
    // The purge's step 3 holds the user's row while it deletes every row of theirs.
    const purge = await backend.pool.connect();
    try {
      await purge.query("BEGIN");
      await purge.query("SELECT 1 FROM api.users WHERE id = $1 FOR UPDATE", [user]);
      const cancel = cancelDeletion(person);
      // The cancel passed its checks and waits for the row.
      await vi.waitFor(
        async () => {
          const { rows } = await backend.pool.query(
            "SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE 'SELECT 1 FROM api.users%'",
          );
          expect(rows[0]?.waiting).toBe(1);
        },
        { timeout: 5000 },
      );
      await purge.query("SELECT set_config('sylo.purging', $1, true)", [user]);
      for (const table of USER_TABLES) {
        await purge.query(`DELETE FROM api.${table} WHERE user_id = $1`, [user]);
      }
      await purge.query("DELETE FROM api.nonces WHERE kind = 'proof' AND owner = $1", [user]);
      await purge.query("DELETE FROM api.users WHERE id = $1", [user]);
      await purge.query("COMMIT");
      const answer = await cancel;
      expect([answer.status, answer.json]).toEqual([401, { error: "unauthenticated" }]);
    } finally {
      purge.release();
    }
  });

  it("refuses a read of the deletion that waited on the purge as unauthenticated, never answering that there is none", async () => {
    const person = await newPerson();
    const user = userOf(person);
    const registered = await backend.send(proven(person, json("PUT", `/v1/devices/${encodeBase64url(person.device.info().id)}`, { platform: "ios" })));
    expect(registered.status).toBe(200);
    await askDeletion(person);
    // The read marks the device seen, as the first request of an hour does, which waits on the purge's delete of the device's row.
    await backend.pool.query("UPDATE api.devices SET seen = NULL WHERE user_id = $1", [user]);
    const purge = await backend.pool.connect();
    try {
      await purge.query("BEGIN");
      await purge.query("SELECT 1 FROM api.users WHERE id = $1 FOR UPDATE", [user]);
      await purge.query("SELECT set_config('sylo.purging', $1, true)", [user]);
      for (const table of USER_TABLES) {
        await purge.query(`DELETE FROM api.${table} WHERE user_id = $1`, [user]);
      }
      await purge.query("DELETE FROM api.nonces WHERE kind = 'proof' AND owner = $1", [user]);
      await purge.query("DELETE FROM api.users WHERE id = $1", [user]);
      const read = readDeletion(person.user.token);
      await vi.waitFor(
        async () => {
          const { rows } = await backend.pool.query("SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE wait_event_type = 'Lock'");
          expect(rows[0]?.waiting).toBe(1);
        },
        { timeout: 5000 },
      );
      await purge.query("COMMIT");
      const answer = await read;
      expect([answer.status, answer.json]).toEqual([401, { error: "unauthenticated" }]);
    } finally {
      purge.release();
    }
  });

  it("carries on from where a pass stopped, and refuses a cancel once the purge started", async () => {
    const person = await newPerson();
    await fillStores(person);
    await askDeletion(person);
    backend.clock.now += WAIT;
    bucket.failing = true;
    try {
      expect(await backend.purge()).toMatchObject({ purged: 0 });
    } finally {
      bucket.failing = false;
    }
    expect((await readDeletion(person.user.token)).json).toMatchObject({ deletion: { started: true } });
    const from = backend.logged.length;
    const cancel = await cancelDeletion(person);
    expect([cancel.status, cancel.json]).toEqual([409, { error: "deletion_started" }]);
    expect(noticesOf("cancelled", from)).toEqual([]);
    expect(backend.logged.some((line) => line.event === "deletion.failed" && line.fields.user === userOf(person))).toBe(true);
    expect(await backend.purge()).toMatchObject({ purged: 1 });
    expect((await rowsOf(userOf(person))).users).toBe(0);
  });

  it("removes the objects under a purged user's id that no row names, and nothing under any other id", async () => {
    const person = await newPerson();
    const user = userOf(person);
    const waiting = await newPerson();
    await fillStores(person);
    const bytes = new Uint8Array([1, 2, 3]);
    // An upload cut short before its row was written, for the purged user; the same for a user who stays, and names that only begin like the purged one's.
    const left = `${user}/${"a".repeat(22)}`;
    const others = [
      `${userOf(waiting)}/${"b".repeat(22)}`,
      `${user}x/${"c".repeat(22)}`,
      `${user}-/${"d".repeat(22)}`,
      `${user.slice(0, -1)}/${"e".repeat(22)}`,
      user,
    ];
    for (const name of [left, ...others]) {
      memory.objects.set(name, bytes);
    }
    const before = [...memory.objects.keys()].filter((name) => !name.startsWith(`${user}/`)).sort();

    // Nothing is swept for a user whose purge has not completed: neither one who only asked, nor one whose purge stopped before its rows went.
    await askDeletion(person);
    await backend.purge();
    expect(memory.objects.has(left)).toBe(true);
    backend.clock.now += WAIT;
    bucket.failing = true;
    try {
      expect(await backend.purge()).toMatchObject({ purged: 0 });
    } finally {
      bucket.failing = false;
    }
    expect(memory.objects.has(left)).toBe(true);

    expect(await backend.purge()).toMatchObject({ purged: 1, wiped: 1 });
    expect([...memory.objects.keys()].sort()).toEqual(before);
    expect(await sweepsWaiting()).toEqual([]);
    expect(backend.logged.filter((line) => line.event === "deletion.swept")).toContainEqual({ event: "deletion.swept", fields: { user, objects: 1 } });
    for (const name of others) {
      memory.objects.delete(name);
    }
  });

  it("removes an object that landed between the bucket's removal and the rows' delete", async () => {
    const person = await newPerson();
    const user = userOf(person);
    await askDeletion(person);
    backend.clock.now += WAIT;
    const late = `${user}/${"f".repeat(22)}`;
    // The billing step runs after the bucket's removal and before the rows go.
    await backend.pool.query("INSERT INTO api.billing_accounts (user_id, customer_id, created) VALUES ($1, 'cus_late', $2)", [user, backend.clock.now]);
    const purged = await purgeDue(
      {
        pool: backend.pool,
        blobs: store,
        wipe,
        email: undefined,
        log: { event: () => undefined },
        endCustomer: async () => void memory.objects.set(late, new Uint8Array([1])),
        endRenewal: "closed",
      },
      backend.clock.now,
    );
    expect(purged).toMatchObject({ purged: 1, wiped: 1 });
    expect(memory.objects.has(late)).toBe(false);
  });

  it("wipes at the edge whether or not the bucket lists, and sweeps again each pass until it does, keeping the user's id for the sweep only until then", async () => {
    const person = await newPerson();
    const user = userOf(person);
    const left = `${user}/${"g".repeat(22)}`;
    memory.objects.set(left, new Uint8Array([1]));
    await askDeletion(person);
    backend.clock.now += WAIT;
    const now = backend.clock.now;
    const kept = async () => (await backend.pool.query("SELECT user_id, wiped FROM api.deleted_accounts WHERE account = $1", [person.account])).rows;
    edge.wipes = [];
    bucket.unlisted = () => true;
    try {
      expect(await backend.purge()).toMatchObject({ purged: 1, wiped: 1, waiting: 0 });
      expect(await kept()).toEqual([{ user_id: null, wiped: now }]);
      expect(await sweepsWaiting()).toEqual([{ user_id: user, tried: now }]);
      expect(backend.logged).toContainEqual({ event: "deletion.sweep_failed", fields: { user, err_name: "Error" } });
      backend.clock.now += 60_000;
      expect(await backend.purge()).toMatchObject({ purged: 0, wiped: 0, waiting: 0 });
      expect(await sweepsWaiting()).toEqual([{ user_id: user, tried: now + 60_000 }]);
    } finally {
      bucket.unlisted = () => false;
    }
    expect(edge.wipes).toEqual([{ user, account: person.account }]);
    expect(memory.objects.has(left)).toBe(true);

    await backend.purge();
    expect(memory.objects.has(left)).toBe(false);
    expect(await sweepsWaiting()).toEqual([]);
  });

  it("sweeps while the edge can't wipe: neither step waits on the other", async () => {
    const person = await newPerson();
    const left = `${userOf(person)}/${"h".repeat(22)}`;
    memory.objects.set(left, new Uint8Array([1]));
    await askDeletion(person);
    backend.clock.now += WAIT;
    edge.answer = { ok: false, status: 503 };
    try {
      expect(await backend.purge()).toMatchObject({ purged: 1, wiped: 0, waiting: 1 });
    } finally {
      edge.answer = { ok: true };
    }
    expect(memory.objects.has(left)).toBe(false);
    expect(await sweepsWaiting()).toEqual([]);
    expect(await backend.purge()).toMatchObject({ wiped: 1, waiting: 0 });
  });

  it("lets no failing sweep hold up a newer deletion: 120 that can't be listed, and the newer one is wiped, then swept; once the bucket lists, all are", async () => {
    const stuck = Array.from({ length: 120 }, () => encodeBase64url(freshNonce()));
    const nameOf = (user: string): string => `${user}/${"i".repeat(22)}`;
    for (const [index, user] of stuck.entries()) {
      memory.objects.set(nameOf(user), new Uint8Array([1]));
      // Purged and wiped long ago, each sweep tried since and failed.
      await backend.pool.query("INSERT INTO api.purge_sweeps (user_id, purged, tried) VALUES ($1, $2, $3)", [user, index, backend.clock.now - 1000 + index]);
    }
    const person = await newPerson();
    memory.objects.set(nameOf(userOf(person)), new Uint8Array([1]));
    await askDeletion(person);
    backend.clock.now += WAIT;
    edge.wipes = [];
    try {
      bucket.unlisted = () => true;
      expect(await backend.purge()).toMatchObject({ purged: 1, wiped: 1, waiting: 0 });
      expect(edge.wipes).toEqual([{ user: userOf(person), account: person.account }]);
      expect(await sweepsWaiting()).toHaveLength(121);

      // The bucket lists again, but for the 120: a deletion not tried yet goes before every one that failed.
      const newer = await newPerson();
      memory.objects.set(nameOf(userOf(newer)), new Uint8Array([1]));
      await askDeletion(newer);
      backend.clock.now += WAIT;
      bucket.unlisted = (owner) => stuck.includes(owner);
      const from = backend.logged.length;
      expect(await backend.purge()).toMatchObject({ purged: 1, wiped: 1, waiting: 0 });
      expect(memory.objects.has(nameOf(userOf(newer)))).toBe(false);
      // One failure ends the step, and the next pass starts with another user's: the one longest since its last try.
      backend.clock.now += 60_000;
      await backend.purge();
      const failed = backend.logged.slice(from).filter((line) => line.event === "deletion.sweep_failed");
      expect(failed.map((line) => line.fields.user)).toEqual(stuck.slice(0, 2));
    } finally {
      bucket.unlisted = () => false;
    }

    await backend.purge();
    await backend.purge();
    expect(await sweepsWaiting()).toEqual([]);
    expect([...stuck, userOf(person)].filter((user) => memory.objects.has(nameOf(user)))).toEqual([]);
  });

  it("keeps no purged user's id for a sweep where there is no store to sweep", async () => {
    const person = await newPerson();
    await askDeletion(person);
    backend.clock.now += WAIT;
    const deps = {
      pool: backend.pool,
      blobs: undefined,
      wipe: () => Promise.resolve({ ok: true } as const),
      email: undefined,
      log: { event: () => undefined },
      endCustomer: "closed",
      endRenewal: "closed",
    } as const;
    expect(await purgeDue(deps, backend.clock.now)).toMatchObject({ purged: 1, wiped: 1, waiting: 0 });
    expect(await sweepsWaiting()).toEqual([]);
  });

  it("asks the edge again each pass until it wipes, keeping the purged user's id only until then", async () => {
    const person = await newPerson();
    await askDeletion(person);
    backend.clock.now += WAIT;
    edge.answer = { ok: false, status: 503 };
    try {
      expect(await backend.purge()).toMatchObject({ purged: 1, wiped: 0, waiting: 1 });
      expect(await backend.purge()).toMatchObject({ purged: 0, wiped: 0, waiting: 1 });
      const waiting = await backend.pool.query("SELECT user_id, wiped FROM api.deleted_accounts WHERE account = $1", [person.account]);
      expect(waiting.rows).toEqual([{ user_id: userOf(person), wiped: null }]);
    } finally {
      edge.answer = { ok: true };
    }
    expect(await backend.purge()).toMatchObject({ wiped: 1, waiting: 0 });
    const wiped = await backend.pool.query("SELECT user_id FROM api.deleted_accounts WHERE account = $1", [person.account]);
    expect(wiped.rows).toEqual([{ user_id: null }]);
  });

  it("confirms by email, once the rows are gone: when, in UTC, and that signing up again starts anew; once only, and none without an address", async () => {
    const address = "confirmed@example.com";
    const device = crypto.createDevDevice();
    const user = await emailSignIn(backend, address, { identity: device.info().identity });
    const { head } = ok(device.genesis({ at: backend.clock.now, epochs: SCOPES.map((scope) => ({ scope, epoch: 1, from: backend.clock.now })) }));
    expect((await backend.send(json("POST", "/v1/bundle", { head: encodeBase64url(head) }, [bearer(user.token)]))).status).toBe(200);
    const chain = ok(crypto.openChain({ heads: [head], pinned: null })).chain;
    const person: Person = { backend, crypto, device, user, account: chain.last().account, heads: [head], chain, epochs: [] };
    const devUser = await newPerson();
    await askDeletion(person);
    await askDeletion(devUser);
    const confirmations = () => backend.emails.filter((email) => email.subject === "Your Sylo account was deleted");
    const notices = () => noticesOf("deleted");
    backend.clock.now = Date.UTC(2026, 9, 21, 9, 41, 30) + WAIT;
    const sentBefore = confirmations().length;
    const noticesBefore = notices().length;

    expect(await backend.purge()).toMatchObject({ purged: 2 });
    await expect.poll(() => notices().length).toBe(noticesBefore + 2);
    expect(confirmations().slice(sentBefore)).toEqual([
      {
        to: address,
        subject: "Your Sylo account was deleted",
        text: expect.stringContaining(
          "Your account was deleted\n\nYour Sylo account and everything in it were deleted on 21 October 2026 at 09:46 UTC.\n\nIf you sign up again with this address, you start a new, empty account.\n",
        ),
        html: expect.stringContaining("were deleted on 21 October 2026 at"),
        attachments: [expect.objectContaining({ content_id: "sylo-mark", disposition: "inline" })],
      },
    ]);
    expect(notices().slice(noticesBefore)).toEqual(
      expect.arrayContaining([
        { event: "deletion.notice", fields: { user: user.user, kind: "deleted", outcome: "sent" } },
        { event: "deletion.notice", fields: { user: userOf(devUser), kind: "deleted", outcome: "no_address" } },
      ]),
    );
    expect(JSON.stringify(backend.logged)).not.toContain(address);
    // The confirmation names nothing of the account: no id of the user's, the account's or a device's.
    const sent = JSON.stringify(confirmations().slice(sentBefore));
    for (const id of [user.user, encodeBase64url(person.account), encodeBase64url(device.info().id)]) {
      expect(sent).not.toContain(id);
    }

    // The purge goes on to its last step and is done: nothing sends a second confirmation.
    expect(await backend.purge()).toMatchObject({ purged: 0, waiting: 0 });
    expect(confirmations()).toHaveLength(sentBefore + 1);
    expect(notices()).toHaveLength(noticesBefore + 2);
  });

  it("neither waits on the confirmation's send nor stops for it: a send that never answers leaves the purge done", async () => {
    const address = "unanswered@example.com";
    const device = crypto.createDevDevice();
    const user = await emailSignIn(backend, address, { identity: device.info().identity });
    const { head } = ok(device.genesis({ at: backend.clock.now, epochs: SCOPES.map((scope) => ({ scope, epoch: 1, from: backend.clock.now })) }));
    expect((await backend.send(json("POST", "/v1/bundle", { head: encodeBase64url(head) }, [bearer(user.token)]))).status).toBe(200);
    const chain = ok(crypto.openChain({ heads: [head], pinned: null })).chain;
    const person: Person = { backend, crypto, device, user, account: chain.last().account, heads: [head], chain, epochs: [] };
    await askDeletion(person);
    backend.clock.now += WAIT;
    const asked: string[] = [];
    const silent = {
      send: (message: { readonly to: string | readonly string[] }) => {
        asked.push(String(message.to));
        return new Promise<never>(() => undefined);
      },
    };
    const purged = await purgeDue(
      { pool: backend.pool, blobs: store, wipe, email: silent, log: { event: () => undefined }, endCustomer: "closed", endRenewal: "closed" },
      backend.clock.now,
    );
    expect(purged).toMatchObject({ purged: 1 });
    expect(asked).toEqual([address]);
    expect((await rowsOf(user.user)).users).toBe(0);
  });

  it("removes the sign-in codes sent to a purged user's address, and leaves the Unlock Log append-only to anyone else", async () => {
    const device = crypto.createDevDevice();
    const user = await emailSignIn(backend, "deleted@example.com", { identity: device.info().identity });
    const { head } = ok(device.genesis({ at: backend.clock.now, epochs: SCOPES.map((scope) => ({ scope, epoch: 1, from: backend.clock.now })) }));
    expect((await backend.send(json("POST", "/v1/bundle", { head: encodeBase64url(head) }, [bearer(user.token)]))).status).toBe(200);
    const chain = ok(crypto.openChain({ heads: [head], pinned: null })).chain;
    const person: Person = { backend, crypto, device, user, account: chain.last().account, heads: [head], chain, epochs: [] };
    const codes = () => backend.pool.query("SELECT count(*)::int AS n FROM api.email_codes WHERE email = 'deleted@example.com'");
    expect((await codes()).rows[0].n).toBe(1);
    const now = backend.clock.now;
    const entry = ok(device.logEntry({ chain, intent: sessionIntent(await syloOf(person)).intent, at: now, now })).envelope;
    expect(
      (await backend.send(proven(person, json("POST", "/v1/unlock-log", { id: encodeBase64url(freshNonce()), envelope: encodeBase64url(entry) })))).status,
    ).toBe(200);
    await expect(backend.pool.query("DELETE FROM api.unlock_log WHERE user_id = $1", [user.user])).rejects.toThrow(/append-only/);

    await askDeletion(person);
    backend.clock.now += WAIT;
    expect(await backend.purge()).toMatchObject({ purged: 1 });
    expect((await codes()).rows[0].n).toBe(0);
    expect((await rowsOf(user.user)).unlock_log).toBe(0);
  });
});
