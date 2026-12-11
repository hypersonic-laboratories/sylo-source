// Blobs against the real backend with the real crypto core: uploads spooled as they stream in and checked by the core before the bucket gets
// them, reads by your Sylo budgeted and logged, re-wraps that replace only the header, and deletes that leave a tombstone for good.
import { createHash } from "node:crypto";
import type { TapeMap } from "@sylo/crypto";
import { isPackageId } from "@sylo/protocol/api/routes";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { memoryStore } from "../blob-store.ts";
import { type RawAnswer, type RawRequest, startBackend, type TestBackend } from "../test/backend.ts";
import { realCore } from "../test/core.ts";
import { freshNonce } from "../test/fake-requests.ts";
import {
  asApp,
  type Epoch,
  enrollPerson,
  HOUR,
  headerOf,
  nextHead,
  ok,
  openKeys,
  type Person,
  proven,
  register,
  request,
  type Sylo,
  service,
  sessionIntent,
  syloChain,
  syloOf,
} from "../test/sylo.ts";
import { PACKAGE_ID } from "./blobs.ts";
import { LOG_CAP_ENTRIES } from "./unlock-log.ts";

let backend: TestBackend;
const store = memoryStore();
let named = 0;
const encoder = new TextEncoder();

beforeAll(async () => {
  backend = await startBackend({ core: await realCore(), blobs: store, devNames: Array.from({ length: 30 }, (_, index) => `blob-person-${index}`) });
});
afterAll(() => backend.close());

function newPerson(epochs?: readonly Epoch[]): Promise<Person> {
  named += 1;
  return enrollPerson(backend, `blob-person-${named}`, epochs);
}

async function withSylo(person: Person, scopes?: readonly { scope: string; epoch: number }[], reads = 100) {
  const sylo = await syloOf(person);
  const { intent, id } = sessionIntent(sylo, { reads, ...(scopes === undefined ? {} : { scopes }) });
  expect((await register(sylo, intent)).status).toBe(200);
  openKeys(sylo, intent);
  return { sylo, id };
}

function blobContext(scope: string, id: string) {
  return { use: "blob", scope, id };
}

function sealBlob(person: Person, scope: string, id: string, text: string): Uint8Array {
  return ok(person.device.seal({ chain: person.chain, scope, ctx: blobContext(scope, id), plaintext: encoder.encode(text), now: backend.clock.now })).envelope;
}

function upload(person: Person, id: string, bytes: Uint8Array, chunked = false): Promise<RawAnswer> {
  const sent: RawRequest = { ...proven(person, request("PUT", `/v1/blobs/${id}`, bytes)), chunked };
  return backend.send(sent);
}

function syloRead(sylo: Sylo, intent: Uint8Array, id: string): Promise<RawAnswer> {
  return backend.send(service(sylo, request("GET", `/v1/blobs/${id}`), { intent }));
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function logBodies(person: Person) {
  const answer = await backend.send(asApp(person, request("GET", "/v1/unlock-log")));
  const entries = (answer.json?.entries ?? []) as { envelope: string }[];
  const ctx = { use: "unlock-log", account: person.account };
  return entries.map((entry) => {
    const envelope = Buffer.from(entry.envelope, "base64url");
    const opened = ok(person.device.open({ chain: person.chain, scope: "core", ctx, envelope, authenticated: false }));
    return ok(person.crypto.decodeObject("unlock-log-entry", opened.plaintext)).object;
  });
}

describe("a blob", () => {
  it("is uploaded once by an app, read by your Sylo under its intent and logged, and opened by the Sylo", async () => {
    const person = await newPerson();
    const { sylo, id } = await withSylo(person);
    const envelope = sealBlob(person, "conversation", "b1", "a photo");
    const now = backend.clock.now;
    const first = await upload(person, "b1", envelope, true);
    expect(first.json).toEqual({ id: "b1", scope: "conversation", size: envelope.length, at: now });
    backend.clock.now += 1000;
    try {
      expect((await upload(person, "b1", envelope)).json).toEqual(first.json);
      expect((await upload(person, "b1", sealBlob(person, "conversation", "b1", "another"))).json).toEqual({ error: "blob_exists" });
    } finally {
      backend.clock.now -= 1000;
    }
    const read = await syloRead(sylo, id, "b1");
    expect([read.status, read.headers["content-type"], read.headers["sylo-reads-used"]]).toEqual([200, "application/octet-stream", "1"]);
    expect(read.body).toEqual(envelope);
    const opened = ok(
      sylo.activation.open({ chain: syloChain(sylo), scope: "conversation", ctx: blobContext("conversation", "b1"), envelope: read.body, now }),
    );
    expect(new TextDecoder().decode(opened.plaintext)).toBe("a photo");
    const appRead = await backend.send(asApp(person, request("GET", "/v1/blobs/b1")));
    expect(appRead.body).toEqual(envelope);
    expect(await logBodies(person)).toEqual([expect.objectContaining({ event: "read", intent: id, items: [{ scope: "conversation", blob: "b1" }] })]);
  });

  it("of 20 MiB streams in and out whole, the bucket keeping exactly the bytes checked; one past 64 MiB is too large", async () => {
    const person = await newPerson();
    // A real header with a payload framed as 320 whole pieces: the backend checks the framing, and never opens a blob.
    const header = headerOf(person.crypto, sealBlob(person, "conversation", "big", "x"));
    const envelope = new Uint8Array(header.length + 320 * 65_552);
    envelope.set(header);
    envelope.fill(9, header.length);
    const answer = await upload(person, "big", envelope, true);
    expect(answer.json).toMatchObject({ id: "big", size: envelope.length });
    const objects = [...store.objects.values()].filter((bytes) => bytes.length === envelope.length);
    expect(objects.map(sha256)).toEqual([sha256(envelope)]);
    const read = await backend.send(asApp(person, request("GET", "/v1/blobs/big")));
    expect([read.body.length, sha256(read.body)]).toEqual([envelope.length, sha256(envelope)]);
    const misframed = new Uint8Array(header.length + 2 * 65_552 + 15);
    misframed.set(header);
    expect((await upload(person, "misframed", misframed)).json).toEqual({ error: "invalid_envelope", detail: "invalid_object" });
    const over = new Uint8Array(67_108_865);
    expect((await upload(person, "over", over, true)).json).toEqual({ error: "too_large" });
  });

  it("is refused when the backend can tell it's wrong: not an envelope, another id's, another scope's epoch, unauthenticated", async () => {
    const person = await newPerson();
    expect((await upload(person, "b1", new Uint8Array([1, 2, 3]))).json).toEqual({ error: "invalid_envelope", detail: "malformed" });
    expect((await upload(person, "b1", sealBlob(person, "conversation", "b2", "x"))).json).toEqual({ error: "wrong_context" });
    const crossed = ok(
      person.device.seal({
        chain: person.chain,
        scope: "core",
        ctx: blobContext("conversation", "b1"),
        plaintext: encoder.encode("x"),
        now: backend.clock.now,
      }),
    );
    expect((await upload(person, "b1", crossed.envelope)).json).toEqual({ error: "wrong_epoch" });
    const unauthenticated = ok(
      person.chain.sealToCurrent({ scope: "conversation", ctx: blobContext("conversation", "b1"), plaintext: encoder.encode("x"), now: backend.clock.now }),
    );
    expect((await upload(person, "b1", unauthenticated.envelope)).json).toEqual({ error: "not_authenticated" });
    const unproven = await backend.send(asApp(person, request("PUT", "/v1/blobs/b1", sealBlob(person, "conversation", "b1", "x"))));
    expect(unproven.json).toEqual({ error: "proof_required" });
  });

  it("is kept from your Sylo outside its intent: another scope, an epoch it doesn't name, past its budget", async () => {
    const now = backend.clock.now;
    const person = await newPerson([
      { scope: "conversation", epoch: 1, from: now },
      { scope: "conversation", epoch: 2, from: now + HOUR },
      { scope: "core", epoch: 1, from: now },
      { scope: "files", epoch: 1, from: now },
    ]);
    expect((await upload(person, "f1", sealBlob(person, "files", "f1", "doc"))).status).toBe(200);
    expect((await upload(person, "c1", sealBlob(person, "conversation", "c1", "pic"))).status).toBe(200);
    const narrow = await withSylo(person, [{ scope: "conversation", epoch: 2 }]);
    expect((await syloRead(narrow.sylo, narrow.id, "f1")).json).toEqual({ error: "not_in_intent" });
    expect((await syloRead(narrow.sylo, narrow.id, "c1")).json).toEqual({ error: "epoch_not_granted" });
    expect((await syloRead(narrow.sylo, narrow.id, "none")).json).toEqual({ error: "blob_not_found" });
    const once = await withSylo(person, undefined, 1);
    expect((await syloRead(once.sylo, once.id, "c1")).status).toBe(200);
    expect((await syloRead(once.sylo, once.id, "c1")).json).toEqual({ error: "read_budget_exhausted" });
    const written = sealBlob(person, "files", "f2", "x");
    expect((await backend.send(service(once.sylo, request("PUT", "/v1/blobs/f2", written), { intent: once.id }))).json).toEqual({ error: "not_in_intent" });
    expect(await logBodies(person)).toHaveLength(1);
  });

  it("is re-wrapped by replacing its header alone, once per key, logged for your Sylo; reads serve the new header and the same bytes", async () => {
    const start = backend.clock.now;
    const epochs = [
      { scope: "conversation", epoch: 1, from: start - 2 * HOUR },
      { scope: "core", epoch: 1, from: start - 2 * HOUR },
    ];
    const person = await newPerson(epochs);
    // Past the 4096 bytes a header is read from, so the backend reads the payload's first bytes from the bucket to check each header.
    const text = "old epoch".padEnd(10_000, ".");
    const sealed = sealBlob(person, "conversation", "b1", text);
    expect((await upload(person, "b1", sealed)).status).toBe(200);
    await nextHead(person, [...epochs, { scope: "conversation", epoch: 2, from: start }]);
    const scopes = [
      { scope: "conversation", epoch: 1 },
      { scope: "conversation", epoch: 2 },
      { scope: "core", epoch: 1 },
    ];
    const { sylo, id } = await withSylo(person, scopes);
    const ctx = blobContext("conversation", "b1");
    const moved = ok(sylo.activation.rewrap({ chain: syloChain(sylo), scope: "conversation", ctx, envelope: sealed, now: start })).envelope;
    if (moved === null) {
      throw new Error("the blob was already in the current epoch");
    }
    const header = headerOf(sylo.crypto, moved);
    const key = freshNonce();
    const body = JSON.stringify({ id: encodeBase64url(key), header: encodeBase64url(header) });
    const rewrap = () => backend.send(service(sylo, request("POST", "/v1/blobs/b1/rewrap", body), { intent: id }));
    const first = await rewrap();
    expect(first.json).toEqual({ id: "b1", scope: "conversation", size: moved.length, at: start });
    expect((await rewrap()).json).toEqual(first.json);
    const other = JSON.stringify({ id: encodeBase64url(key), header: encodeBase64url(headerOf(sylo.crypto, sealed)) });
    expect((await backend.send(service(sylo, request("POST", "/v1/blobs/b1/rewrap", other), { intent: id }))).json).toEqual({ error: "id_reused" });
    const read = await backend.send(asApp(person, request("GET", "/v1/blobs/b1")));
    expect(read.body).toEqual(moved);
    const opened = ok(sylo.activation.open({ chain: syloChain(sylo), scope: "conversation", ctx, envelope: read.body, now: start }));
    expect(new TextDecoder().decode(opened.plaintext)).toBe(text);
    // Back to the epoch it left, by a device: re-wraps only move forward.
    const back = JSON.stringify({ id: encodeBase64url(freshNonce()), header: encodeBase64url(headerOf(sylo.crypto, sealed)) });
    expect((await backend.send(proven(person, request("POST", "/v1/blobs/b1/rewrap", back)))).json).toEqual({ error: "wrong_epoch" });
    expect(await logBodies(person)).toEqual([expect.objectContaining({ event: "write", intent: id, items: [{ scope: "conversation", blob: "b1" }] })]);
  });

  it("is deleted for good: a tombstone keeps the id, retries answer as the first delete, and the bytes leave the bucket", async () => {
    const person = await newPerson();
    const { sylo, id } = await withSylo(person);
    const envelope = sealBlob(person, "conversation", "b1", "gone soon");
    expect((await upload(person, "b1", envelope)).status).toBe(200);
    const before = store.objects.size;
    const idem = encodeBase64url(freshNonce());
    const remove = (blob: string, key = idem) => backend.send(service(sylo, request("DELETE", `/v1/blobs/${blob}?idem=${key}`), { intent: id }));
    expect((await remove("b1")).json).toEqual({});
    expect(store.objects.size).toBe(before - 1);
    expect((await syloRead(sylo, id, "b1")).json).toEqual({ error: "blob_not_found" });
    expect((await remove("b1")).json).toEqual({});
    expect((await remove("b2")).json).toEqual({ error: "id_reused" });
    // The same bytes again get the first upload's answer and stay deleted; other bytes never take the id.
    expect((await upload(person, "b1", envelope)).json).toMatchObject({ id: "b1" });
    expect((await syloRead(sylo, id, "b1")).json).toEqual({ error: "blob_not_found" });
    expect((await upload(person, "b1", sealBlob(person, "conversation", "b1", "new"))).json).toEqual({ error: "blob_exists" });
    // An id never stored: answered, and the key kept for nothing, so it still deletes the blob once that lands.
    const early = encodeBase64url(freshNonce());
    expect((await backend.send(proven(person, request("DELETE", `/v1/blobs/b3?idem=${early}`)))).json).toEqual({});
    expect((await upload(person, "b3", sealBlob(person, "conversation", "b3", "late"))).status).toBe(200);
    expect((await backend.send(proven(person, request("DELETE", `/v1/blobs/b3?idem=${early}`)))).json).toEqual({});
    expect((await backend.send(asApp(person, request("GET", "/v1/blobs/b3")))).json).toEqual({ error: "blob_not_found" });
    expect(await logBodies(person)).toEqual([expect.objectContaining({ event: "write", intent: id, items: [{ scope: "conversation", blob: "b1" }] })]);
  });

  it("is deleted by your Sylo with 10,000 entries logged today, and the delete logged: no count of the log refuses or holds it", async () => {
    const person = await newPerson();
    const { sylo, id } = await withSylo(person);
    expect((await upload(person, "b1", sealBlob(person, "conversation", "b1", "gone soon"))).status).toBe(200);
    // A day of your Sylo's overwrites, logged while they counted toward the service callers' cap.
    await backend.pool.query(
      "INSERT INTO api.unlock_log (user_id, seq, at, writer, prev, envelope, hash, cap) " +
        "SELECT $1, n + 1000, $2, 'backend', $3, '\\x01'::bytea, $3, 'service' FROM generate_series(1, $4) AS n",
      [person.user.user, backend.clock.now, new Uint8Array(32), LOG_CAP_ENTRIES],
    );
    const removed = await backend.send(service(sylo, request("DELETE", `/v1/blobs/b1?idem=${encodeBase64url(freshNonce())}`), { intent: id }));
    expect([removed.status, removed.json]).toEqual([200, {}]);
    expect((await backend.send(asApp(person, request("GET", "/v1/blobs/b1")))).json).toEqual({ error: "blob_not_found" });
    const { rows } = await backend.pool.query("SELECT writer, cap FROM api.unlock_log WHERE user_id = $1 AND seq > $2", [
      person.user.user,
      1000 + LOG_CAP_ENTRIES,
    ]);
    expect(rows).toEqual([{ writer: "backend", cap: null }]);
  });

  it("is deleted once when the same keyed delete is sent several times at once: one tombstone and one removal of the bytes per blob, one log entry", async () => {
    const person = await newPerson();
    const { sylo, id } = await withSylo(person);
    expect((await upload(person, "b1", sealBlob(person, "conversation", "b1", "gone soon"))).status).toBe(200);
    expect((await upload(person, "b2", sealBlob(person, "conversation", "b2", "gone too"))).status).toBe(200);
    const before = store.objects.size;
    const removing = vi.spyOn(store, "delete");
    try {
      // The Sylo's copies also share its intent's row; the app's take only the user's row, so that batch is held by that lock alone.
      const idem = encodeBase64url(freshNonce());
      const appIdem = encodeBase64url(freshNonce());
      const answers = await Promise.all([
        ...Array.from({ length: 3 }, () => backend.send(service(sylo, request("DELETE", `/v1/blobs/b1?idem=${idem}`), { intent: id }))),
        ...Array.from({ length: 3 }, () => backend.send(proven(person, request("DELETE", `/v1/blobs/b2?idem=${appIdem}`)))),
      ]);
      expect(answers.map((answer) => [answer.status, answer.json])).toEqual(Array(6).fill([200, {}]));
      expect(removing).toHaveBeenCalledTimes(2);
    } finally {
      removing.mockRestore();
    }
    expect(store.objects.size).toBe(before - 2);
    const kept = await backend.pool.query(
      "SELECT (SELECT count(*)::int FROM api.blob_deletes WHERE user_id = $1) AS keys, (SELECT count(*)::int FROM api.blobs WHERE user_id = $1 AND object IS NULL) AS tombstones",
      [person.user.user],
    );
    expect(kept.rows[0]).toEqual({ keys: 2, tombstones: 2 });
    expect(await logBodies(person)).toEqual([expect.objectContaining({ event: "write", intent: id, items: [{ scope: "conversation", blob: "b1" }] })]);
  });

  it("of `profile` on an account made before the scope is stored once a device's head adds its epoch, and read under a sub-intent naming it", async () => {
    const start = backend.clock.now;
    const epochs = ["connectors", "conversation", "core"].map((scope) => ({ scope, epoch: 1, from: start - HOUR }));
    const person = await newPerson(epochs);
    // The head adds the scope's first epoch and leaves every other as it was (crypto objects spec, rules 61 and 65).
    await nextHead(person, [...epochs, { scope: "profile", epoch: 1, from: start - 120_000 }]);
    const envelope = sealBlob(person, "profile", "p1", "site logins");
    expect((await upload(person, "p1", envelope)).json).toMatchObject({ id: "p1", scope: "profile" });
    const sylo = await syloOf(person);
    const members: TapeMap = {
      kind: "sub",
      account: person.account,
      bundle: person.chain.last().head,
      scopes: [{ scope: "profile", epoch: 1 }],
      nbf: start,
      exp: start + HOUR,
      reads: 10,
      aud: sylo.activation.id,
      parent: new Uint8Array(32),
    };
    const intent = ok(person.device.sign("intent", members, "background")).signed;
    expect((await register(sylo, intent)).status).toBe(200);
    openKeys(sylo, intent);
    const read = await syloRead(sylo, ok(person.crypto.decodeObject("intent", intent)).id, "p1");
    expect(read.status).toBe(200);
    const opened = ok(sylo.activation.open({ chain: syloChain(sylo), scope: "profile", ctx: blobContext("profile", "p1"), envelope: read.body, now: start }));
    expect(new TextDecoder().decode(opened.plaintext)).toBe("site logins");
  });

  it("counts toward the epochs a device re-wraps from", async () => {
    const person = await newPerson();
    expect((await upload(person, "b1", sealBlob(person, "conversation", "b1", "x"))).status).toBe(200);
    const kid = person.chain.last().scopes.find((entry) => entry.scope === "conversation")?.kid ?? new Uint8Array();
    const answer = await backend.send(asApp(person, request("GET", "/v1/epochs")));
    expect(answer.json).toEqual({ epochs: [{ kid: encodeBase64url(kid), records: 0, blobs: 1, scope: "conversation", epoch: 1 }] });
  });
});

describe("the package ids Postgres matches", () => {
  // Every last character of a package's 16 bytes and a file's 32, written one way or not, and the forms beside them.
  const alphabet = Array.from({ length: 64 }, (_, value) => encodeBase64url(Uint8Array.of(value << 2)).charAt(0));
  const ids = alphabet.flatMap((last) => [
    `pkg-${"A".repeat(21)}${last}-0`,
    `pkg-${"A".repeat(21)}${last}-m`,
    `pkg-${"A".repeat(21)}${last}-f`,
    `pkg-${"A".repeat(21)}${last}-01`,
    `pkf-${"A".repeat(42)}${last}`,
    `pkf-${"A".repeat(43)}${last}`,
    `blob-${last}`,
  ]);

  it("are exactly the ids a package's blobs and files take", () => {
    const pattern = new RegExp(PACKAGE_ID);
    for (const id of ids) {
      expect(pattern.test(id), id).toBe(isPackageId(id));
    }
    expect(ids.filter((id) => isPackageId(id))).toHaveLength(4 * 3 + 16);
  });
});
