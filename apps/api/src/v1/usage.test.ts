// The one storage quota and `get_usage` (backend API spec, rules 79 and 145), against the real backend with the real crypto core: records and
// blobs together stop at STORAGE_LIMIT - STORAGE_RESERVE, records keep their own sub-cap, deletes always pass, and the usage a person is told is
// the bytes the quota counts. The sizes of what a person already holds are written to the rows, since a test can't upload gigabytes.
import { STORAGE_EXTRA_MAX } from "@sylo/protocol/api/routes";
import { STORAGE_LIMIT, STORAGE_QUOTA, STORAGE_RESERVE, STORAGE_RESERVE_BLOBS } from "@sylo/protocol/api/rules";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { MAX_ARTIFACTS_TOTAL_BYTES } from "@sylo/protocol/client/artifacts";
import { ATTACH_LIMITS } from "@sylo/protocol/client/attachments";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { memoryStore } from "../blob-store.ts";
import { emailSignIn, type RawAnswer, startBackend, type TestBackend } from "../test/backend.ts";
import { realCore, serviceSigner } from "../test/core.ts";
import { freshNonce, serviceRequest } from "../test/fake-requests.ts";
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
import { storageUsed } from "./usage.ts";

let backend: TestBackend;
let named = 0;
const encoder = new TextEncoder();

beforeAll(async () => {
  backend = await startBackend({ core: await realCore(), blobs: memoryStore(), devNames: Array.from({ length: 30 }, (_, index) => `usage-person-${index}`) });
});
afterAll(() => backend.close());

function newPerson(epochs?: readonly Epoch[]): Promise<Person> {
  named += 1;
  return enrollPerson(backend, `usage-person-${named}`, epochs);
}

/** A person's Sylo with a session intent registered and opened for it. */
async function withSylo(person: Person, scopes?: readonly { scope: string; epoch: number }[]) {
  const sylo = await syloOf(person);
  const { intent, id } = sessionIntent(sylo, { reads: 100, ...(scopes === undefined ? {} : { scopes }) });
  expect((await register(sylo, intent)).status).toBe(200);
  openKeys(sylo, intent);
  return { sylo, id };
}

type Address = { scope: string; kind: string; id: string; version: number };

function sealRecord(person: Person, address: Address, text: string): Uint8Array {
  const ctx = recordContext(address.scope, address.kind, address.id, address.version);
  return ok(person.device.seal({ chain: person.chain, scope: address.scope, ctx, plaintext: encoder.encode(text), now: backend.clock.now })).envelope;
}

function sealBlob(person: Person, id: string, text: string, scope = "conversation"): Uint8Array {
  const ctx = { use: "blob", scope, id };
  return ok(person.device.seal({ chain: person.chain, scope, ctx, plaintext: encoder.encode(text), now: backend.clock.now })).envelope;
}

function writeRecords(person: Person, changes: readonly Record<string, unknown>[]): Promise<RawAnswer> {
  return backend.send(proven(person, request("POST", "/v1/changesets", changeset(changes))));
}

const putRecord = (person: Person, address: Address, text = "x") => ({ op: "put", ...address, envelope: sealRecord(person, address, text) });

function putBlob(person: Person, id: string, envelope: Uint8Array): Promise<RawAnswer> {
  return backend.send(proven(person, request("PUT", `/v1/blobs/${id}`, envelope)));
}

function deleteBlob(person: Person, id: string): Promise<RawAnswer> {
  return backend.send(proven(person, request("DELETE", `/v1/blobs/${id}?idem=${encodeBase64url(freshNonce())}`)));
}

const usageOf = (person: Person) => backend.send(asApp(person, request("GET", "/v1/usage")));
const syloUsage = (sylo: Sylo, intent?: Uint8Array) => backend.send(service(sylo, request("GET", "/v1/usage"), intent === undefined ? {} : { intent }));

/** Sets what the person's one record, or a blob, counts toward the quota, as if it held that many bytes. */
async function holdRecordBytes(person: Person, bytes: number): Promise<void> {
  await backend.pool.query("UPDATE api.records SET size = $2 WHERE user_id = $1", [person.user.user, bytes]);
}
async function holdBlobBytes(person: Person, id: string, bytes: number): Promise<void> {
  await backend.pool.query("UPDATE api.blobs SET payload = $3::bigint - octet_length(header) WHERE user_id = $1 AND id = $2", [person.user.user, id, bytes]);
}

const r1: Address = { scope: "core", kind: "memory", id: "r1", version: 1 };
const r2: Address = { scope: "core", kind: "memory", id: "r2", version: 1 };
// A record that fills the Drive, and so waits for the plan's room (an app's saved items); r1 and r2 are living (rule 39.6).
const f1: Address = { scope: "core", kind: "app-kv", id: "f1", version: 1 };
const f2: Address = { scope: "core", kind: "app-kv", id: "f2", version: 1 };

describe("the one quota", () => {
  it("is STORAGE_LIMIT less the reserve, 756 MiB, of the Free plan's decimal 5 GB", () => {
    expect([STORAGE_LIMIT, STORAGE_RESERVE, STORAGE_QUOTA]).toEqual([5_000_000_000, 756 * 1024 * 1024, 4_207_276_544]);
    // the reserve is what the person's object can hold beyond the quota: attachments, documents and pictures, files waiting for a key
    expect(STORAGE_RESERVE).toBe(ATTACH_LIMITS.perPersonBytes + MAX_ARTIFACTS_TOTAL_BYTES + ATTACH_LIMITS.perPersonBytes);
  });

  it("refuses a blob that fits under the old 5 GiB blob cap but would cross the one quota together with the records", async () => {
    const person = await newPerson();
    expect((await writeRecords(person, [putRecord(person, r1)])).status).toBe(200);
    expect((await putBlob(person, "b1", sealBlob(person, "b1", "held"))).status).toBe(200);
    // The records hold their whole sub-cap and the blobs the rest of the quota but one byte less than the next blob needs.
    const next = sealBlob(person, "b2", "one more");
    await holdRecordBytes(person, RECORDS_QUOTA);
    const rest = STORAGE_QUOTA - RECORDS_QUOTA;
    await holdBlobBytes(person, "b1", rest - (next.length - 1));
    // The blobs alone are far under the 5368709120 bytes rule 79 gave them before, and the next one would have fitted.
    expect(rest + next.length).toBeLessThan(5_368_709_120);
    expect((await putBlob(person, "b2", next)).json).toEqual({ error: "quota_exceeded" });
    // One byte more room and it fits exactly.
    await holdBlobBytes(person, "b1", rest - next.length);
    expect((await putBlob(person, "b2", next)).status).toBe(200);
    expect((await usageOf(person)).json).toMatchObject({ used: STORAGE_QUOTA });
    expect((await putBlob(person, "b3", sealBlob(person, "b3", "no room"))).json).toEqual({ error: "quota_exceeded" });
  });

  it("refuses a changeset that crosses the one quota with the records far under their own sub-cap", async () => {
    const person = await newPerson();
    expect((await putBlob(person, "b1", sealBlob(person, "b1", "held"))).status).toBe(200);
    await holdBlobBytes(person, "b1", STORAGE_QUOTA - 50);
    // What fills the Drive (an app's saved items) is held to the one quota.
    const put = putRecord(person, f1);
    expect(put.envelope.length).toBeGreaterThan(50);
    expect((await writeRecords(person, [put])).json).toEqual({ error: "quota_exceeded" });
    // Room for it exactly.
    await holdBlobBytes(person, "b1", STORAGE_QUOTA - put.envelope.length);
    expect((await writeRecords(person, [put])).status).toBe(200);
    expect((await usageOf(person)).json).toMatchObject({ used: STORAGE_QUOTA });
    // A living record (your Sylo's memory) is not stopped by it: it counts in what is kept, past the plan, up to the records' sub-cap (rule 39.6).
    expect((await writeRecords(person, [putRecord(person, r1)])).status).toBe(200);
    expect(((await usageOf(person)).json as { used: number }).used).toBeGreaterThan(STORAGE_QUOTA);
  });

  it("keeps the records' own sub-cap, with the whole quota nearly free", async () => {
    const person = await newPerson();
    expect((await writeRecords(person, [putRecord(person, r1)])).status).toBe(200);
    await holdRecordBytes(person, RECORDS_QUOTA - 10);
    expect((await writeRecords(person, [putRecord(person, r2)])).json).toEqual({ error: "quota_exceeded" });
    // A blob still fits: only the records are at their cap.
    expect((await putBlob(person, "b1", sealBlob(person, "b1", "a blob"))).status).toBe(200);
  });

  it("never refuses a delete, past the quota or not, and lets a write that doesn't grow usage pass past it", async () => {
    const start = backend.clock.now;
    const epochs = [
      { scope: "conversation", epoch: 1, from: start - 2 * HOUR },
      { scope: "core", epoch: 1, from: start - 2 * HOUR },
    ];
    const person = await newPerson(epochs);
    expect((await writeRecords(person, [putRecord(person, r1)])).status).toBe(200);
    // Past the 4096 bytes a header is read from, so the backend reads the payload's first bytes from the bucket to check each header.
    const sealed = sealBlob(person, "b1", "old epoch".padEnd(10_000, "."));
    expect((await putBlob(person, "b1", sealed)).status).toBe(200);
    expect((await putBlob(person, "b2", sealBlob(person, "b2", "to delete"))).status).toBe(200);
    await nextHead(person, [...epochs, { scope: "conversation", epoch: 2, from: start }]);
    const { sylo, id } = await withSylo(person, [
      { scope: "conversation", epoch: 1 },
      { scope: "conversation", epoch: 2 },
      { scope: "core", epoch: 1 },
    ]);
    // Over the quota by a megabyte, in a row of its own so the bucket still holds the bytes b1's re-wrap reads.
    await backend.pool.query(
      "INSERT INTO api.blobs (user_id, id, scope, digest, first_size, first_at, payload, header, kid, object, payload_start, at) " +
        "VALUES ($1, 'filler', 'conversation', $2, 1, 0, $3, $4, $2, 'filler', 1, 0)",
      [person.user.user, Buffer.alloc(32, 1), STORAGE_QUOTA + 1_000_000, Buffer.from([1])],
    );
    const over = (await usageOf(person)).json as { used: number };
    expect(over.used).toBeGreaterThan(STORAGE_QUOTA);
    // A re-wrap that keeps the header's size grows nothing.
    const ctx = { use: "blob", scope: "conversation", id: "b1" };
    const moved = ok(sylo.activation.rewrap({ chain: syloChain(sylo), scope: "conversation", ctx, envelope: sealed, now: start })).envelope;
    if (moved === null) {
      throw new Error("the blob was already in the current epoch");
    }
    const body = JSON.stringify({ id: encodeBase64url(freshNonce()), header: encodeBase64url(headerOf(sylo.crypto, moved)) });
    expect(headerOf(sylo.crypto, moved).length).toBe(headerOf(sylo.crypto, sealed).length);
    expect((await backend.send(service(sylo, request("POST", "/v1/blobs/b1/rewrap", body), { intent: id }))).status).toBe(200);
    // Nothing new fits, and every delete does.
    expect((await putBlob(person, "b3", sealBlob(person, "b3", "no room"))).json).toEqual({ error: "quota_exceeded" });
    expect((await writeRecords(person, [putRecord(person, f2)])).json).toEqual({ error: "quota_exceeded" });
    expect((await deleteBlob(person, "b2")).status).toBe(200);
    expect((await writeRecords(person, [{ op: "delete", ...r1, version: 2 }])).status).toBe(200);
    expect((await deleteBlob(person, "b1")).status).toBe(200);
    // Left: the filler row (its 1 byte of header and its payload) and three tombstones of 256, the record's and both blobs'.
    expect(((await usageOf(person)).json as { used: number }).used).toBe(1 + STORAGE_QUOTA + 1_000_000 + 3 * 256);
  });

  it("counts a blob's tombstone as the smaller of 256 and what the blob first counted, so a delete never grows usage", async () => {
    const person = await newPerson();
    expect((await putBlob(person, "tiny", sealBlob(person, "tiny", "small"))).status).toBe(200);
    expect((await putBlob(person, "big", sealBlob(person, "big", "large"))).status).toBe(200);
    // A blob that counted 100 bytes, as a real envelope's header and payload never do: its tombstone may not count more.
    await backend.pool.query(
      "UPDATE api.blobs SET first_size = 100, payload = 1, header = substring(header FROM 1 FOR 99) WHERE user_id = $1 AND id = 'tiny'",
      [person.user.user],
    );
    const before = ((await usageOf(person)).json as { used: number }).used;
    const big = sealBlob(person, "big", "large").length;
    expect(before).toBe(100 + big);
    expect((await deleteBlob(person, "tiny")).status).toBe(200);
    expect(((await usageOf(person)).json as { used: number }).used).toBe(100 + big);
    expect((await deleteBlob(person, "big")).status).toBe(200);
    expect(((await usageOf(person)).json as { used: number }).used).toBe(100 + Math.min(256, big));
  });

  it("counts a record's deletion as the smaller of 256 and the envelope it replaced", async () => {
    const person = await newPerson();
    expect((await writeRecords(person, [putRecord(person, r1)])).status).toBe(200);
    await holdRecordBytes(person, 100);
    expect((await writeRecords(person, [{ op: "delete", ...r1, version: 2 }])).status).toBe(200);
    expect(((await usageOf(person)).json as { used: number }).used).toBe(100);
  });
});

describe("get_usage", () => {
  it("answers the bytes the quota counts, a deleted record and a blob tombstone each 256, with the limit and the reserve", async () => {
    const person = await newPerson();
    expect((await usageOf(person)).json).toEqual({ used: 0, limit: STORAGE_LIMIT, reserve: STORAGE_RESERVE, memory: 0, files: 0, extra: 0 });
    const live = putRecord(person, r1, "live record");
    const gone = putRecord(person, r2, "deleted record");
    expect((await writeRecords(person, [live, gone])).status).toBe(200);
    const blob = sealBlob(person, "b1", "live blob");
    const dead = sealBlob(person, "b2", "dead blob");
    expect((await putBlob(person, "b1", blob)).status).toBe(200);
    expect((await putBlob(person, "b2", dead)).status).toBe(200);
    expect((await usageOf(person)).json).toMatchObject({
      used: live.envelope.length + gone.envelope.length + blob.length + dead.length,
      limit: 5_000_000_000,
      reserve: 792_723_456,
    });
    expect((await writeRecords(person, [{ op: "delete", ...r2, version: 2 }])).status).toBe(200);
    expect((await deleteBlob(person, "b2")).status).toBe(200);
    expect((await usageOf(person)).json).toMatchObject({ used: live.envelope.length + 256 + blob.length + 256, limit: 5_000_000_000, reserve: 792_723_456 });
  });

  it("tells the share that is memory and the share that is files, and never a vault's, a routine's or any other scope's bytes", async () => {
    const person = await newPerson();
    const note: Address = { scope: "core", kind: "note", id: "n1", version: 1 };
    const noteTwo: Address = { scope: "core", kind: "note", id: "n2", version: 1 };
    const journal: Address = { scope: "core", kind: "journal-entry", id: "j1", version: 1 };
    const run: Address = { scope: "core", kind: "run", id: "u1", version: 1 };
    const message: Address = { scope: "conversation", kind: "message", id: "m1", version: 1 };
    // A note under another scope is not memory, and neither is anything in the vault or a routine's scope, whatever its kind.
    const strayNote: Address = { scope: "conversation", kind: "note", id: "n3", version: 1 };
    const login: Address = { scope: "vault", kind: "login", id: "v1", version: 1 };
    const loginNote: Address = { scope: "vault", kind: "note", id: "v2", version: 1 };
    const fileRecord: Address = { scope: "files", kind: "file", id: "f1", version: 1 };
    const p = {
      note: putRecord(person, note, "a note"),
      noteTwo: putRecord(person, noteTwo, "another note"),
      journal: putRecord(person, journal, "a day"),
      run: putRecord(person, run, "a run"),
      message: putRecord(person, message, "hello"),
      stray: putRecord(person, strayNote, "stray"),
      login: putRecord(person, login, "a login to the bank"),
      loginNote: putRecord(person, loginNote, "a vault note"),
      file: putRecord(person, fileRecord, "a file"),
    };
    expect((await writeRecords(person, Object.values(p))).status).toBe(200);
    const piece = sealBlob(person, "b1", "a piece of a file", "files");
    const vaultBlob = sealBlob(person, "b2", "a vault card photo".repeat(40), "vault");
    expect((await putBlob(person, "b1", piece)).status).toBe(200);
    expect((await putBlob(person, "b2", vaultBlob)).status).toBe(200);
    const size = (put: { readonly envelope: Uint8Array }): number => put.envelope.length;
    const all = Object.values(p).reduce((sum, each) => sum + size(each), 0) + piece.length + vaultBlob.length;
    const first = (await usageOf(person)).json as Record<string, number>;
    expect(first).toEqual({
      used: all,
      limit: STORAGE_LIMIT,
      reserve: STORAGE_RESERVE,
      memory: size(p.note) + size(p.noteTwo) + size(p.journal),
      files: size(p.file) + piece.length,
      extra: 0,
    });
    // The answer has no member that could carry a scope's or a kind's bytes: the vault's go into `used` and into nothing that names them.
    expect(Object.keys(first).sort()).toEqual(["extra", "files", "limit", "memory", "reserve", "used"]);
    expect((await deleteBlob(person, "b2")).status).toBe(200);
    expect((await writeRecords(person, [{ op: "delete", ...login, version: 2 }])).status).toBe(200);
    const vaultMoved = (await usageOf(person)).json as Record<string, number>;
    expect(vaultMoved.used).toBe(all - vaultBlob.length + 256 - size(p.login) + 256);
    expect({ memory: vaultMoved.memory, files: vaultMoved.files }).toEqual({ memory: first.memory, files: first.files });
    // A deleted note and a deleted piece of a file count 256 each, still in their share.
    expect((await writeRecords(person, [{ op: "delete", ...noteTwo, version: 2 }])).status).toBe(200);
    expect((await deleteBlob(person, "b1")).status).toBe(200);
    const last = (await usageOf(person)).json as Record<string, number>;
    expect(last.memory).toBe(size(p.note) + 256 + size(p.journal));
    expect(last.files).toBe(size(p.file) + 256);
    // Nothing but numbers.
    expect(JSON.stringify(last)).not.toMatch(/a note|another|a day|hello|piece/u);
  });

  it("is answered to your Sylo only under an intent, without a Unlock Log entry or a read spent, and never shows another person's bytes", async () => {
    const person = await newPerson();
    const other = await newPerson();
    const { sylo, id } = await withSylo(person);
    const held = putRecord(person, r1, "mine");
    expect((await writeRecords(person, [held])).status).toBe(200);
    expect((await putBlob(other, "b1", sealBlob(other, "b1", "theirs"))).status).toBe(200);
    expect((await syloUsage(sylo)).json).toEqual({ error: "intent_required" });
    const answer = await syloUsage(sylo, id);
    expect(answer.json).toEqual({
      used: held.envelope.length,
      limit: STORAGE_LIMIT,
      reserve: STORAGE_RESERVE,
      memory: 0,
      files: 0,
      extra: 0,
    });
    expect(answer.headers["sylo-reads-used"]).toBeUndefined();
    const log = await backend.send(asApp(person, request("GET", "/v1/unlock-log")));
    expect(log.json).toEqual({ entries: [] });
    const registered = await register(sylo, sessionIntent(sylo, { reads: 100 }).intent);
    expect(registered.status).toBe(200);
    // Another person's Sylo can't use this person's intent, nor does their usage show this person's bytes.
    const theirs = await syloOf(other);
    expect((await backend.send(service(theirs, request("GET", "/v1/usage"), { intent: id }))).json).toEqual({ error: "unknown_intent" });
    expect((await usageOf(other)).json).toMatchObject({ used: expect.any(Number) });
    expect(((await usageOf(other)).json as { used: number }).used).not.toBe(held.envelope.length);
  });

  it("takes no intent from an app, and no caller but a person's app or Sylo", async () => {
    const person = await newPerson();
    const { id } = await withSylo(person);
    const withIntent = asApp(person, { ...request("GET", "/v1/usage"), headers: [["sylo-intent", encodeBase64url(id)]] });
    expect((await backend.send(withIntent)).json).toEqual({ error: "invalid_request" });
    expect((await backend.send(request("GET", "/v1/usage"))).json).toEqual({ error: "unauthenticated" });
  });
});

describe("get_usage's pace", () => {
  it("answers a user's requests far past the old 30 a minute, the apps' and their Sylo's together, and never rate_limited", async () => {
    const person = await newPerson();
    const { sylo, id } = await withSylo(person);
    for (let call = 0; call < 200; call++) {
      expect((await usageOf(person)).status).toBe(200);
    }
    expect((await syloUsage(sylo, id)).status).toBe(200);
  });
});

// The room past the plan a Sparks balance carries (rule 176) and the test limit (staging only): the one quota's `+ extra`, and the only place a write is
// refused for money. The edge sets it; the person's bytes are never deleted for it.
const MB = 1_000_000;
const setRoom = (sylo: Sylo, body: Record<string, unknown>, intent?: Uint8Array) =>
  backend.send(service(sylo, request("PUT", "/v1/usage/room", JSON.stringify(body)), intent === undefined ? {} : { intent }));
const storedRoom = async (person: Person) =>
  (await backend.pool.query('SELECT storage_extra::text AS extra, storage_test_limit::text AS "testLimit" FROM api.users WHERE id = $1', [person.user.user]))
    .rows[0];
const holdFiller = (person: Person, bytes: number) =>
  backend.pool.query(
    "INSERT INTO api.blobs (user_id, id, scope, digest, first_size, first_at, payload, header, kid, object, payload_start, at) " +
      "VALUES ($1, 'filler', 'conversation', $2, 1, 0, $3, $4, $2, 'filler', 1, 0)",
    [person.user.user, Buffer.alloc(32, 1), bytes, Buffer.from([1])],
  );

describe("storage.full-readonly", () => {
  it("refuses a blob and a growing record past the limit when the balance carries nothing, allows them with room, and never refuses a delete", async () => {
    const person = await newPerson();
    const sylo = await syloOf(person);
    expect((await setRoom(sylo, { extra: 0, test_limit: 10 * MB })).json).toEqual({ extra: 0, limit: 10 * MB, reserve: 0 });
    expect((await writeRecords(person, [putRecord(person, r1)])).status).toBe(200);
    // 25 MB kept against a 10 MB limit: over the plan, with no room paid for.
    await holdFiller(person, 25 * MB);
    const over = (await usageOf(person)).json as Record<string, number>;
    expect([over.limit, over.reserve, over.extra]).toEqual([10 * MB, 0, 0]);
    expect(over.used).toBeGreaterThan(25 * MB);
    expect((await putBlob(person, "more", sealBlob(person, "more", "more"))).json).toEqual({ error: "quota_exceeded" });
    const grow = putRecord(person, f2, "a second record");
    expect((await writeRecords(person, [grow])).json).toEqual({ error: "quota_exceeded" });
    // Your Sylo's own records are not growth the plan's room refuses: a message or a note is kept past the limit (rule 39.6).
    expect((await writeRecords(person, [putRecord(person, r2, "a living record")])).status).toBe(200);
    // Reads, deletes and a record that does not grow still pass: nothing is held back but growth.
    expect((await backend.send(asApp(person, request("GET", `/v1/records/${r1.scope}/${r1.kind}/${r1.id}`)))).status).toBe(200);
    expect((await writeRecords(person, [{ op: "delete", ...r1, version: 2 }])).status).toBe(200);
    // Room for 15 MB and a bit more is paid for: the same writes pass.
    expect((await setRoom(sylo, { extra: 16 * MB })).json).toEqual({ extra: 16 * MB, limit: 10 * MB, reserve: 0 });
    expect((await putBlob(person, "more", sealBlob(person, "more", "more"))).status).toBe(200);
    expect((await writeRecords(person, [grow])).status).toBe(200);
    // The balance runs out: growth is refused again, and what is kept is kept.
    expect((await setRoom(sylo, { extra: 0 })).json).toEqual({ extra: 0, limit: 10 * MB, reserve: 0 });
    expect((await putBlob(person, "again", sealBlob(person, "again", "again"))).json).toEqual({ error: "quota_exceeded" });
    expect((await deleteBlob(person, "more")).status).toBe(200);
    expect((await backend.pool.query("SELECT count(*)::int AS n FROM api.blobs WHERE user_id = $1", [person.user.user])).rows[0].n).toBe(2);
  });

  it("counts the room past the plan on a plan's own limit, with the plan's reserve, and says it in get_usage", async () => {
    const person = await newPerson();
    const sylo = await syloOf(person);
    await holdFiller(person, STORAGE_QUOTA + 10);
    expect((await putBlob(person, "no-room", sealBlob(person, "no-room", "x"))).json).toEqual({ error: "quota_exceeded" });
    expect((await setRoom(sylo, { extra: 5 * MB })).json).toEqual({ extra: 5 * MB, limit: STORAGE_LIMIT, reserve: STORAGE_RESERVE });
    expect((await usageOf(person)).json).toMatchObject({ limit: STORAGE_LIMIT, reserve: STORAGE_RESERVE, extra: 5 * MB });
    expect((await putBlob(person, "room", sealBlob(person, "room", "x"))).status).toBe(200);
  });
});

describe("put_storage_room", () => {
  it("is the edge's alone: an app, an intent and no credentials are refused", async () => {
    const person = await newPerson();
    const sylo = await syloOf(person);
    const { id } = sessionIntent(sylo, { reads: 1 });
    const body = JSON.stringify({ extra: 1 });
    expect((await backend.send(asApp(person, request("PUT", "/v1/usage/room", body)))).json).toEqual({ error: "caller_not_allowed" });
    expect((await setRoom(sylo, { extra: 1 }, id)).json).toEqual({ error: "invalid_request" });
    expect((await backend.send(request("PUT", "/v1/usage/room", body))).json).toEqual({ error: "unauthenticated" });
    expect(await storedRoom(person)).toEqual({ extra: "0", testLimit: null });
  });

  it("storage.extra-bounded: refuses an extra past 1 TB, a fraction, a negative and a test limit under 1 MB, and the column's check holds the same", async () => {
    const person = await newPerson();
    const sylo = await syloOf(person);
    for (const bad of [{ extra: STORAGE_EXTRA_MAX + 1 }, { extra: -1 }, { extra: 1, test_limit: 999_999 }, { extra: 1, extra2: 1 }, {}]) {
      expect((await setRoom(sylo, bad)).json).toEqual({ error: "invalid_request" });
    }
    // A fraction is not a whole number at all, which the decoder answers as a body it cannot read.
    expect((await setRoom(sylo, { extra: 1.5 })).json).toEqual({ error: "malformed" });
    expect((await setRoom(sylo, { extra: STORAGE_EXTRA_MAX })).status).toBe(200);
    await expect(backend.pool.query("UPDATE api.users SET storage_extra = $2 WHERE id = $1", [person.user.user, STORAGE_EXTRA_MAX + 1])).rejects.toThrow();
    await expect(backend.pool.query("UPDATE api.users SET storage_extra = -1 WHERE id = $1", [person.user.user])).rejects.toThrow();
    await expect(backend.pool.query("UPDATE api.users SET storage_test_limit = 999999 WHERE id = $1", [person.user.user])).rejects.toThrow();
    expect(await storedRoom(person)).toEqual({ extra: String(STORAGE_EXTRA_MAX), testLimit: null });
  });

  it("keeps a test limit until another body clears it, and leaves it alone when the body names none", async () => {
    const person = await newPerson();
    const sylo = await syloOf(person);
    expect((await setRoom(sylo, { extra: 0, test_limit: 10 * MB })).json).toEqual({ extra: 0, limit: 10 * MB, reserve: 0 });
    expect((await setRoom(sylo, { extra: 7 })).json).toEqual({ extra: 7, limit: 10 * MB, reserve: 0 });
    expect((await setRoom(sylo, { extra: 7, test_limit: null })).json).toEqual({ extra: 7, limit: STORAGE_LIMIT, reserve: STORAGE_RESERVE });
    expect(await storedRoom(person)).toEqual({ extra: "7", testLimit: null });
  });
});

describe("storage.test-limit-staging-only", () => {
  it("refuses a test limit on production, and ignores a stored one", async () => {
    const production = await startBackend({ core: await realCore("production"), blobs: memoryStore(), deployment: "production" });
    try {
      const user = await emailSignIn(production, "usage-production@example.com");
      const account = crypto.getRandomValues(new Uint8Array(32));
      await production.pool.query("UPDATE api.users SET account = $2 WHERE id = $1", [user.user, account]);
      const sign = await serviceSigner(production.serviceKey.seed, "production");
      const put = (body: Record<string, unknown>) =>
        production.send(serviceRequest(production, { method: "PUT", target: "/v1/usage/room", account, body: JSON.stringify(body) }, sign));
      expect((await put({ extra: 0, test_limit: 10 * MB })).json).toEqual({ error: "caller_not_allowed" });
      expect((await put({ extra: 3 * MB })).json).toEqual({ extra: 3 * MB, limit: STORAGE_LIMIT, reserve: STORAGE_RESERVE });
      // Set underneath the route, as a stray write would: the quota and get_usage read the plan's limit and not the column.
      await production.pool.query("UPDATE api.users SET storage_test_limit = $2 WHERE id = $1", [user.user, 10 * MB]);
      expect(await storageUsed(production.pool, user.user, "plan")).toMatchObject({ limit: STORAGE_LIMIT, reserve: STORAGE_RESERVE, extra: 3 * MB });
      expect(await storageUsed(production.pool, user.user, "plan_or_test")).toMatchObject({ limit: 10 * MB, reserve: 0, extra: 3 * MB });
    } finally {
      await production.close();
    }
  });
});

// Where an account's documents are held (rule 176's `docs`, from 1.47): a staging aid the edge sets before it puts a document's first blob. Held as blobs, the documents'
// 256 MiB leave the reserve; the member is the edge's alone, and refused anywhere that is production.
const storedDocs = async (person: Person) =>
  (await backend.pool.query("SELECT docs_in_blobs AS docs FROM api.users WHERE id = $1", [person.user.user])).rows[0].docs as boolean;

describe("put_storage_room docs", () => {
  it("storage.docs-reserve: held as blobs the reserve is 500 MiB, back in the object it is 756 MiB, and a body that names none leaves it alone", async () => {
    const person = await newPerson();
    const sylo = await syloOf(person);
    expect(STORAGE_RESERVE - STORAGE_RESERVE_BLOBS).toBe(256 * 1024 * 1024);
    expect(await storedDocs(person)).toBe(false);
    expect((await setRoom(sylo, { extra: 0, docs: "blobs" })).json).toEqual({ extra: 0, limit: STORAGE_LIMIT, reserve: STORAGE_RESERVE_BLOBS });
    expect(await storedDocs(person)).toBe(true);
    expect((await usageOf(person)).json).toMatchObject({ limit: STORAGE_LIMIT, reserve: STORAGE_RESERVE_BLOBS });
    // The same body gives the same state and answer, and a body with no `docs` leaves where the documents are held as it was.
    expect((await setRoom(sylo, { extra: 0, docs: "blobs" })).json).toEqual({ extra: 0, limit: STORAGE_LIMIT, reserve: STORAGE_RESERVE_BLOBS });
    expect((await setRoom(sylo, { extra: 9 })).json).toEqual({ extra: 9, limit: STORAGE_LIMIT, reserve: STORAGE_RESERVE_BLOBS });
    // The quota follows the reserve: the room it holds is the plan's less the smaller reserve.
    const held = await storageUsed(backend.pool, person.user.user, "plan_or_test");
    expect(held.limit - held.reserve + held.extra).toBe(STORAGE_LIMIT - STORAGE_RESERVE_BLOBS + 9);
    expect((await setRoom(sylo, { extra: 9, docs: "object" })).json).toEqual({ extra: 9, limit: STORAGE_LIMIT, reserve: STORAGE_RESERVE });
    expect(await storedDocs(person)).toBe(false);
  });

  it("storage.docs-reserve: a test limit has no reserve either way, and a body's other words are refused", async () => {
    const person = await newPerson();
    const sylo = await syloOf(person);
    expect((await setRoom(sylo, { extra: 0, test_limit: 10 * MB, docs: "blobs" })).json).toEqual({ extra: 0, limit: 10 * MB, reserve: 0 });
    expect((await setRoom(sylo, { extra: 0, test_limit: null })).json).toEqual({ extra: 0, limit: STORAGE_LIMIT, reserve: STORAGE_RESERVE_BLOBS });
    for (const bad of [
      { extra: 0, docs: "elsewhere" },
      { extra: 0, docs: true },
      { extra: 0, docs: null },
      { extra: 0, docs: "" },
    ]) {
      expect((await setRoom(sylo, bad)).json, JSON.stringify(bad)).toEqual({ error: "invalid_request" });
    }
  });

  it("storage.docs-authz: an app, an intent and no credentials are refused it, as they are the rest of the route", async () => {
    const person = await newPerson();
    const sylo = await syloOf(person);
    const { id } = sessionIntent(sylo, { reads: 1 });
    const body = JSON.stringify({ extra: 0, docs: "blobs" });
    expect((await backend.send(asApp(person, request("PUT", "/v1/usage/room", body)))).json).toEqual({ error: "caller_not_allowed" });
    expect((await setRoom(sylo, { extra: 0, docs: "blobs" }, id)).json).toEqual({ error: "invalid_request" });
    expect((await backend.send(request("PUT", "/v1/usage/room", body))).json).toEqual({ error: "unauthenticated" });
    expect(await storedDocs(person)).toBe(false);
  });

  it("docs.production-off: production refuses it, changes nothing, and reads the plan's reserve whatever a stray write left in the column", async () => {
    const production = await startBackend({ core: await realCore("production"), blobs: memoryStore(), deployment: "production" });
    try {
      const user = await emailSignIn(production, "usage-docs-production@example.com");
      const account = crypto.getRandomValues(new Uint8Array(32));
      await production.pool.query("UPDATE api.users SET account = $2 WHERE id = $1", [user.user, account]);
      const sign = await serviceSigner(production.serviceKey.seed, "production");
      const put = (body: Record<string, unknown>) =>
        production.send(serviceRequest(production, { method: "PUT", target: "/v1/usage/room", account, body: JSON.stringify(body) }, sign));
      for (const docs of ["blobs", "object"]) {
        expect((await put({ extra: 3 * MB, docs })).json, docs).toEqual({ error: "caller_not_allowed" });
      }
      // Nothing was kept of the refused body, the extra included, and a body without `docs` is taken as it was.
      expect(
        (await production.pool.query("SELECT docs_in_blobs AS docs, storage_extra::text AS extra FROM api.users WHERE id = $1", [user.user])).rows[0],
      ).toEqual({
        docs: false,
        extra: "0",
      });
      expect((await put({ extra: 3 * MB })).json).toEqual({ extra: 3 * MB, limit: STORAGE_LIMIT, reserve: STORAGE_RESERVE });
      // Set underneath the route, as a stray write would: the quota reads the plan's reserve in production and the stored word only where docs may be moved.
      await production.pool.query("UPDATE api.users SET docs_in_blobs = true WHERE id = $1", [user.user]);
      expect(await storageUsed(production.pool, user.user, "plan")).toMatchObject({ limit: STORAGE_LIMIT, reserve: STORAGE_RESERVE, extra: 3 * MB });
      expect(await storageUsed(production.pool, user.user, "plan_or_test")).toMatchObject({
        limit: STORAGE_LIMIT,
        reserve: STORAGE_RESERVE_BLOBS,
        extra: 3 * MB,
      });
    } finally {
      await production.close();
    }
  });
});
