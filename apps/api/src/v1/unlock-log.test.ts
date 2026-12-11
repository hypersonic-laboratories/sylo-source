// The Unlock Log against the real backend with the real crypto core: entries from devices, from your Sylo and from the backend itself, chained
// and served in order, and checked on the device by the core's `verify_log`, which catches an entry removed or reordered behind its back.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type RawAnswer, startBackend, type TestBackend } from "../test/backend.ts";
import { realCore } from "../test/core.ts";
import { freshNonce } from "../test/fake-requests.ts";
import {
  asApp,
  changeset,
  enrollPerson,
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
import { LOG_CAP_ENTRIES } from "./unlock-log.ts";

let backend: TestBackend;
let named = 0;

beforeAll(async () => {
  backend = await startBackend({ core: await realCore(), devNames: Array.from({ length: 20 }, (_, index) => `log-person-${index}`) });
});
afterAll(() => backend.close());

async function personWithSylo() {
  named += 1;
  const person = await enrollPerson(backend, `log-person-${named}`);
  const sylo = await syloOf(person);
  const { intent, id } = sessionIntent(sylo);
  expect((await register(sylo, intent)).status).toBe(200);
  openKeys(sylo, intent);
  return { person, sylo, intent, id };
}

function append(person: Person, envelope: Uint8Array, key: Uint8Array = freshNonce()): Promise<RawAnswer> {
  return backend.send(proven(person, request("POST", "/v1/unlock-log", JSON.stringify({ id: encodeBase64url(key), envelope: encodeBase64url(envelope) }))));
}

function syloAppend(sylo: Sylo, intent: Uint8Array, envelope: Uint8Array, key: Uint8Array = freshNonce()): Promise<RawAnswer> {
  const body = JSON.stringify({ id: encodeBase64url(key), envelope: encodeBase64url(envelope) });
  return backend.send(service(sylo, request("POST", "/v1/unlock-log", body), { intent }));
}

/** Your Sylo writes a record and reads it back, which the backend logs. */
async function readOnce(sylo: Sylo, intent: Uint8Array, name: string): Promise<void> {
  const address = { scope: "core", kind: "memory", id: name, version: 1 };
  const ctx = recordContext("core", "memory", name, 1);
  const envelope = ok(sylo.activation.seal({ chain: syloChain(sylo), scope: "core", ctx, plaintext: new Uint8Array([1]), now: backend.clock.now })).envelope;
  const write = await backend.send(service(sylo, request("POST", "/v1/changesets", changeset([{ op: "put", ...address, envelope }])), { intent }));
  expect(write.status).toBe(200);
  expect((await backend.send(service(sylo, request("GET", `/v1/records/core/memory/${name}`), { intent }))).status).toBe(200);
}

function bytesOf(text: string): Uint8Array {
  return new Uint8Array(Buffer.from(text, "base64url"));
}

interface Served {
  readonly seq: number;
  readonly at: number;
  readonly writer: string;
  readonly prev: Uint8Array | null;
  readonly envelope: Uint8Array;
}

/** A page of the log as the device reads it: the entries, decoded from the answer, and the head. */
async function page(person: Person, target = "/v1/unlock-log") {
  const answer = await backend.send(asApp(person, request("GET", target)));
  const entries = ((answer.json?.entries ?? []) as { seq: number; at: number; writer: string; prev?: string; envelope: string }[]).map(
    (entry): Served => ({
      seq: entry.seq,
      at: entry.at,
      writer: entry.writer,
      prev: entry.prev === undefined ? null : bytesOf(entry.prev),
      envelope: bytesOf(entry.envelope),
    }),
  );
  const head = answer.json?.head as { seq: number; hash: string } | undefined;
  return { answer, entries, head: head === undefined ? undefined : { seq: head.seq, hash: bytesOf(head.hash) } };
}

/** The device's check of a page (rule 72), through the core. */
function verify(
  person: Person,
  served: Awaited<ReturnType<typeof page>>,
  pin?: { seq: number; hash: Uint8Array },
  kept: { seq: number; hash: Uint8Array }[] = [],
) {
  return person.crypto.verifyLog({
    account: person.account,
    ...(pin === undefined ? {} : { pin }),
    kept,
    ...(served.head === undefined ? {} : { head: served.head }),
    entries: served.entries,
  });
}

describe("the Unlock Log", () => {
  it("takes a device's intent entries and your Sylo's releases, once per key, beside the backend's reads, and serves them as one chain", async () => {
    const { person, sylo, intent, id } = await personWithSylo();
    const now = backend.clock.now;
    const entry = ok(person.device.logEntry({ chain: person.chain, intent, at: now, now })).envelope;
    const key = freshNonce();
    const first = await append(person, entry, key);
    expect(first.json).toMatchObject({ seq: 1, at: now });
    expect((await append(person, entry, key)).json).toEqual(first.json);
    const other = ok(person.device.logEntry({ chain: person.chain, intent, at: now + 1, now })).envelope;
    expect((await append(person, other, key)).json).toEqual({ error: "id_reused" });
    const release = ok(syloChain(sylo).sealLogEntry({ entry: { event: "release", receipt: new Uint8Array(64).fill(3) }, at: now, now })).envelope;
    expect((await syloAppend(sylo, id, release)).json).toMatchObject({ seq: 2 });
    await readOnce(sylo, id, "m1");

    const all = await page(person);
    expect(all.entries.map((served) => [served.seq, served.writer])).toEqual([
      [1, "app"],
      [2, "service"],
      [3, "backend"],
    ]);
    const kept = [{ seq: 1, hash: bytesOf(String(first.json?.hash)) }];
    expect(verify(person, all, undefined, kept)).toEqual({ ok: true, pin: all.head });
    // Page by page, the log pin moving with each.
    const one = await page(person, "/v1/unlock-log?limit=1");
    expect(one.answer.json).toMatchObject({ next: 1, head: { seq: 3 } });
    const pinned = ok(verify(person, one, undefined, kept)).pin ?? undefined;
    const rest = await page(person, "/v1/unlock-log?after=1");
    expect(rest.answer.json?.next).toBeUndefined();
    expect(verify(person, rest, pinned)).toEqual({ ok: true, pin: all.head });
    // The device opens its own entry as authenticated, and the others as what they are.
    const ctx = { use: "unlock-log", account: person.account };
    const opened = ok(
      person.device.open({ chain: person.chain, scope: "core", ctx, envelope: all.entries[0]?.envelope ?? new Uint8Array(), authenticated: true }),
    );
    expect(ok(person.crypto.decodeObject("unlock-log-entry", opened.plaintext)).object).toMatchObject({ event: "intent", intent });
  });

  it("is append-only: the store refuses to change or remove an entry", async () => {
    const { person, sylo, id } = await personWithSylo();
    await readOnce(sylo, id, "m1");
    await expect(backend.pool.query("DELETE FROM api.unlock_log WHERE user_id = $1", [person.user.user])).rejects.toThrow(/append-only/);
    await expect(backend.pool.query("UPDATE api.unlock_log SET at = 0 WHERE user_id = $1", [person.user.user])).rejects.toThrow(/append-only/);
  });

  it("shows the device an entry removed or reordered behind its back: the core's check refuses the page", async () => {
    const { person, sylo, id } = await personWithSylo();
    for (const name of ["a", "b", "c", "d"]) {
      await readOnce(sylo, id, name);
    }
    const honest = await page(person);
    expect(honest.entries).toHaveLength(4);
    const pin = ok(verify(person, await page(person, "/v1/unlock-log?limit=2"))).pin ?? undefined;
    expect(pin?.seq).toBe(2);
    // A backend that wants an entry gone, or two swapped, can only rewrite its own rows.
    const client = await backend.pool.connect();
    try {
      await client.query("ALTER TABLE api.unlock_log DISABLE TRIGGER unlock_log_append_only");
      await client.query("UPDATE api.unlock_log SET envelope = CASE seq WHEN 3 THEN $2::bytea ELSE $3::bytea END WHERE user_id = $1 AND seq IN (3, 4)", [
        person.user.user,
        honest.entries[3]?.envelope,
        honest.entries[2]?.envelope,
      ]);
      const reordered = await page(person);
      expect(verify(person, reordered)).toEqual({ ok: false, code: "log_broken" });
      expect(verify(person, await page(person, "/v1/unlock-log?after=2"), pin)).toEqual({ ok: false, code: "log_broken" });
      await client.query("DELETE FROM api.unlock_log WHERE user_id = $1 AND seq = 3", [person.user.user]);
      expect(verify(person, await page(person))).toEqual({ ok: false, code: "log_broken" });
      expect(verify(person, await page(person, "/v1/unlock-log?after=2"), pin)).toEqual({ ok: false, code: "log_broken" });
      await client.query("DELETE FROM api.unlock_log WHERE user_id = $1 AND seq > 2", [person.user.user]);
      await client.query("DELETE FROM api.unlock_log WHERE user_id = $1 AND seq = 2", [person.user.user]);
      expect(verify(person, await page(person, "/v1/unlock-log?after=2"), pin)).toEqual({ ok: false, code: "log_stale" });
    } finally {
      await client.query("ALTER TABLE api.unlock_log ENABLE TRIGGER unlock_log_append_only");
      client.release();
    }
  });

  it("refuses an entry not sealed to a writable epoch of core with the log's context", async () => {
    const { person, sylo, id } = await personWithSylo();
    const now = backend.clock.now;
    const ctx = { use: "unlock-log", account: person.account };
    const seal = (scope: string, context: Record<string, unknown>) =>
      ok(person.device.seal({ chain: person.chain, scope, ctx: context as Record<string, Uint8Array | string>, plaintext: new Uint8Array([1]), now })).envelope;
    expect((await append(person, new Uint8Array([7]))).json).toEqual({ error: "invalid_envelope", detail: "malformed" });
    expect((await append(person, seal("conversation", ctx))).json).toEqual({ error: "wrong_epoch" });
    expect((await append(person, seal("core", { ...ctx, account: new Uint8Array(32).fill(1) }))).json).toEqual({ error: "wrong_context" });
    expect((await syloAppend(sylo, id, seal("core", recordContext("core", "memory", "m1", 1)))).json).toEqual({ error: "wrong_context" });
    expect((await page(person)).entries).toEqual([]);
  });

  /** A UTC day's worth of entries marked as counting toward `cap`, as the log of an account that reached it holds them. */
  function fillDay(
    person: Person,
    entries: { readonly writer: "app" | "service" | "backend"; readonly cap: "app" | "service"; readonly at: number; readonly from: number },
  ) {
    return backend.pool.query(
      "INSERT INTO api.unlock_log (user_id, seq, at, writer, prev, envelope, hash, cap) " +
        "SELECT $1, n + $5, $2, $3, $4, '\\x01'::bytea, $4, $6 FROM generate_series(1, $7) AS n",
      [person.user.user, entries.at, entries.writer, new Uint8Array(32), entries.from, entries.cap, LOG_CAP_ENTRIES],
    );
  }

  /** The log's entries from `after` on, as the store holds them: who wrote each and the cap it counts toward. */
  async function stored(person: Person, after: number): Promise<{ writer: string; cap: string | null }[]> {
    const { rows } = await backend.pool.query("SELECT writer, cap FROM api.unlock_log WHERE user_id = $1 AND seq > $2 ORDER BY seq", [person.user.user, after]);
    return rows;
  }

  it("caps what each kind of caller appends a day through `post_unlock_log`, each kind its own; the backend's reads never stop for it", async () => {
    const { person, sylo, intent, id } = await personWithSylo();
    const now = backend.clock.now;
    const entry = () => ok(person.device.logEntry({ chain: person.chain, intent, at: backend.clock.now, now: backend.clock.now })).envelope;
    // A full day's worth from the app yesterday counts for nothing today; today's does.
    await fillDay(person, { writer: "app", cap: "app", at: now - 86_400_000, from: 1000 });
    expect((await append(person, entry())).status).toBe(200);
    await fillDay(person, { writer: "app", cap: "app", at: now, from: 100_000 });
    expect((await append(person, entry())).json).toEqual({ error: "quota_exceeded" });
    const release = ok(syloChain(sylo).sealLogEntry({ entry: { event: "release", receipt: new Uint8Array(64) }, at: now, now })).envelope;
    expect((await syloAppend(sylo, id, release)).status).toBe(200);
    await fillDay(person, { writer: "service", cap: "service", at: now, from: 200_000 });
    expect((await syloAppend(sylo, id, release)).json).toEqual({ error: "quota_exceeded" });
    await readOnce(sylo, id, "m1");
  });

  it("applies and logs your Sylo's overwrite and delete with 10,000 entries logged today: no count of the log refuses or holds a write", async () => {
    const { person, sylo, id } = await personWithSylo();
    const now = backend.clock.now;
    await readOnce(sylo, id, "m1");
    // The account at its afternoon: a day of your Sylo's overwrites, logged while they counted, and the service callers' own day used up besides.
    await fillDay(person, { writer: "backend", cap: "service", at: now, from: 1000 });
    await fillDay(person, { writer: "service", cap: "service", at: now, from: 100_000 });
    const head = 100_000 + LOG_CAP_ENTRIES;
    const write = (changes: Parameters<typeof changeset>[0]) =>
      backend.send(service(sylo, request("POST", "/v1/changesets", changeset(changes)), { intent: id }));
    const address = { scope: "core", kind: "memory", id: "m1" };
    const ctx = recordContext("core", "memory", "m1", 2);
    const envelope = ok(sylo.activation.seal({ chain: syloChain(sylo), scope: "core", ctx, plaintext: new Uint8Array([2]), now })).envelope;
    const overwritten = await write([{ op: "put", ...address, version: 2, envelope }]);
    expect(overwritten.status).toBe(200);
    expect((await backend.send(asApp(person, request("GET", "/v1/records/core/memory/m1")))).json).toMatchObject({
      record: { version: 2, envelope: encodeBase64url(envelope) },
    });
    expect(await stored(person, head)).toEqual([{ writer: "backend", cap: null }]);
    expect((await write([{ op: "delete", ...address, version: 3 }])).status).toBe(200);
    expect((await backend.send(asApp(person, request("GET", "/v1/records/core/memory/m1")))).json).toMatchObject({ record: { version: 3, deleted: true } });
    // One `write` entry for each, after everything the day already held, counted toward no cap.
    expect(await stored(person, head)).toEqual([
      { writer: "backend", cap: null },
      { writer: "backend", cap: null },
    ]);
  });

  it("counts no `write` entry toward the service callers' cap, one logged while they counted among them: a day of writes leaves `post_unlock_log` its room", async () => {
    const { person, sylo, id } = await personWithSylo();
    const now = backend.clock.now;
    await fillDay(person, { writer: "backend", cap: "service", at: now, from: 1000 });
    const release = ok(syloChain(sylo).sealLogEntry({ entry: { event: "release", receipt: new Uint8Array(64) }, at: now, now })).envelope;
    expect((await syloAppend(sylo, id, release)).status).toBe(200);
  });
});
