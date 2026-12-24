// A home's record store on a Durable Object's SQLite, with a real crypto core: the sealed store's outbox drains into it as it drains into the
// backend, with the backend's semantics for keys, versions, conflicts, pages and the change feed, and it keeps nothing of the person's in the clear.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { SyloCrypto } from "@sylo/crypto";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { sendOutbox } from "../outbox.ts";
import { SEALED_TABLES, SealedStore } from "../sealed-store.ts";
import { type Sylo, syloStub } from "../sylo.ts";
import { SyloKeys } from "../sylo-keys.ts";
import { TestPerson } from "../test-backend.ts";
import { envelopeContext } from "./backend.ts";
import { keepDisk } from "./disk.ts";
import { LocalRecords, RECORD_TABLES } from "./records.ts";

const person = new TestPerson();
const context = envelopeContext(SyloCrypto.instantiate(cryptoModule, { environment: "local" }));

function anyStorage(): DurableObjectStub<Sylo> {
  return syloStub(env, `${encodeBase64url(crypto.getRandomValues(new Uint8Array(32)))}.main`);
}

function bytes(text: string): Uint8Array {
  const decoded = decodeBase64url(text);
  if (decoded === undefined) {
    throw new Error("not base64url");
  }
  return decoded;
}

async function keysFor(storage: DurableObjectStorage): Promise<SyloKeys> {
  const keys = new SyloKeys(cryptoModule, "local", person.account, storage);
  const frame = person.session(keys.activationKey);
  const opened = await keys.openSession(bytes(frame.intent), bytes(frame.sealedKeys), async () => person.heads);
  if (!opened.ok) {
    throw new Error(`the session was refused: ${opened.code}`);
  }
  return keys;
}

function changeset(changes: readonly Record<string, unknown>[], id = crypto.getRandomValues(new Uint8Array(16))): Uint8Array {
  return new TextEncoder().encode(JSON.stringify({ id: encodeBase64url(id), changes }));
}

/** A note's record as the person's device seals one: `core/note/<id>` at `version`. */
function notePut(id: string, version: number, text = "Dentist on Monday"): Record<string, unknown> {
  const envelope = person.seal("core", { use: "record", scope: "core", kind: "note", id, version }, JSON.stringify({ text }));
  return { op: "put", scope: "core", kind: "note", id, version, envelope: encodeBase64url(envelope) };
}

/** The first record of a page that holds an envelope, with its envelope's bytes. */
function firstEnvelope(answer: ReturnType<LocalRecords["listRecords"]>): { readonly id: string; readonly version: number; readonly envelope: Uint8Array } {
  const record = answer.ok ? answer.body.records[0] : undefined;
  if (record === undefined || !("envelope" in record) || record.envelope === undefined) {
    throw new Error("no record kept");
  }
  return { id: record.id, version: record.version, envelope: bytes(record.envelope) };
}

/** Every value of every row of the home's tables and the sealed store's, as text a canary could be found in. */
function dump(storage: DurableObjectStorage): string[] {
  return [...RECORD_TABLES, ...SEALED_TABLES].flatMap((table) =>
    storage.sql
      .exec(`SELECT * FROM ${table}`)
      .toArray()
      .flatMap((row) => Object.values(row).map((value) => (value instanceof ArrayBuffer ? new TextDecoder().decode(value) : JSON.stringify(value)))),
  );
}

describe("LocalRecords", () => {
  it("takes the sealed store's outbox as the backend does, and holds envelopes a device of the account opens under their records' addresses", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const store = new SealedStore(state.storage, await keysFor(state.storage));
      const records = new LocalRecords(state.storage, context);
      await store.transcript.admit({ from: "person", text: "Hello canary-7f3a", clientMessageId: "msg-1" }, 1000);
      await store.notes.add("Dentist canary-7f3a on Monday", 2000, { outside: false });
      expect(await sendOutbox(store.outbox, (body) => records.changeset(body))).toBe("drained");
      expect(store.outbox.size()).toBe(0);

      const message = firstEnvelope(records.listRecords("conversation", "message", undefined));
      const ctx = { use: "record", scope: "conversation", kind: "message", id: message.id, version: message.version };
      expect(JSON.parse(person.open("conversation", ctx, message.envelope))).toMatchObject({ from: "person", text: "Hello canary-7f3a" });
      const notes = records.listRecords("core", "note", undefined);
      expect(notes.ok && notes.body.records.length).toBe(1);
      // Every row of every table, the home's beside the sealed store's: the canary is only ever inside an envelope.
      const values = dump(state.storage);
      expect(values.join("\n")).not.toContain("canary-7f3a");
    });
  });

  it("takes a song's copy under files in a changeset of its own, once an intent naming files is held, and its delete after it", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const mover = new TestPerson(["conversation", "core", "files"]);
      const keys = new SyloKeys(cryptoModule, "local", mover.account, state.storage);
      for (const options of [{}, { kind: "sub" as const, scopes: [mover.current("files")] }]) {
        const frame = mover.session(keys.activationKey, options);
        expect((await keys.openSession(bytes(frame.intent), bytes(frame.sealedKeys), async () => mover.heads)).ok).toBe(true);
      }
      const store = new SealedStore(state.storage, keys);
      const records = new LocalRecords(state.storage, context);
      const ctx = { use: "record", scope: "files", kind: "track", id: "song-1", version: 1 } as const;
      store.copies.put(ctx, keys.seal(ctx, new TextEncoder().encode("a song")));
      await store.transcript.admit({ from: "person", text: "Hello", clientMessageId: "m1" }, 1000);
      expect(await sendOutbox(store.outbox, (body) => records.changeset(body))).toBe("drained");
      expect(records.listRecords("files", "track", undefined)).toMatchObject({ ok: true, body: { records: [] } });
      expect(await sendOutbox(store.outbox, (body) => records.changeset(body), undefined, "files")).toBe("drained");
      expect(records.listRecords("files", "track", undefined)).toMatchObject({ ok: true, body: { records: [{ id: "song-1", version: 1 }] } });
      store.copies.drop(ctx);
      expect(await sendOutbox(store.outbox, (body) => records.changeset(body), undefined, "files")).toBe("drained");
      expect(store.outbox.size()).toBe(0);
      expect(records.listRecords("files", "track", undefined)).toMatchObject({ ok: true, body: { records: [] } });
    });
  });

  it("holds the person's messages in the outbox while the drive is low, dropping none, and writes them once there's room (the home spec, rule 36)", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const store = new SealedStore(state.storage, await keysFor(state.storage));
      const records = new LocalRecords(state.storage, context);
      await store.transcript.admit({ from: "person", text: "Written while the drive is full", clientMessageId: "msg-low" }, 1000);
      keepDisk(state.storage.kv, "low");
      expect(await sendOutbox(store.outbox, (body) => records.changeset(body))).toBe("held");
      expect(store.outbox.size()).toBe(1);
      keepDisk(state.storage.kv, "room");
      expect(await sendOutbox(store.outbox, (body) => records.changeset(body))).toBe("drained");
      const message = firstEnvelope(records.listRecords("conversation", "message", undefined));
      const ctx = { use: "record", scope: "conversation", kind: "message", id: message.id, version: message.version };
      expect(JSON.parse(person.open("conversation", ctx, message.envelope))).toMatchObject({ text: "Written while the drive is full" });
    });
  });

  it("takes an erased thread's messages back: the erasure's record goes in, the sent message's delete leaves a deletion at the next version", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const store = new SealedStore(state.storage, await keysFor(state.storage));
      const records = new LocalRecords(state.storage, context);
      await store.transcript.admit({ from: "person", text: "Aside", clientMessageId: "c-1", thread: "side-1" }, 1000);
      await sendOutbox(store.outbox, (body) => records.changeset(body));
      const sent = records.listRecords("conversation", "message", undefined);
      const id = sent.ok ? sent.body.records[0]?.id : undefined;
      if (id === undefined) {
        throw new Error("nothing sent");
      }
      await store.transcript.erase("side-1", 2000);
      expect(await sendOutbox(store.outbox, (body) => records.changeset(body))).toBe("drained");
      expect(records.getRecord("conversation", "message", id)).toMatchObject({ ok: true, body: { id, version: 2, deleted: true } });
      expect(records.listRecords("conversation", "message", undefined)).toMatchObject({ ok: true, body: { records: [] } });
      expect(records.listRecords("conversation", "erasure", undefined)).toMatchObject({ ok: true, body: { records: [{ version: 1 }] } });
    });
  });

  it("answers a changeset sent again byte for byte as the first time, and refuses its key with another body", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const records = new LocalRecords(state.storage, context);
      const key = crypto.getRandomValues(new Uint8Array(16));
      const first = changeset([notePut("n-1", 1)], key);
      const answer = await records.changeset(first);
      expect(answer).toMatchObject({ ok: true, body: { cursor: 1 } });
      expect(await records.changeset(first)).toEqual(answer);
      expect(await records.changeset(changeset([notePut("n-2", 1)], key))).toMatchObject({ ok: false, status: 409, code: "id_reused" });
      expect(records.getRecord("core", "note", "n-2")).toMatchObject({ ok: false, status: 404, code: "record_not_found" });
    });
  });

  it("counts its records as the backend counts a user's: each newest version, a deletion 256, with memory's share and none of it files", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const records = new LocalRecords(state.storage, context);
      expect(records.counted()).toEqual({ used: 0, memory: 0, files: 0 });
      const kept = notePut("n-1", 1);
      const gone = notePut("n-2", 1, "Call the plumber");
      expect((await records.changeset(changeset([kept, gone]))).ok).toBe(true);
      expect((await records.changeset(changeset([{ op: "delete", scope: "core", kind: "note", id: "n-2", version: 2 }]))).ok).toBe(true);
      const note = bytes(String(kept.envelope)).length;
      expect(records.counted()).toEqual({ used: note + 256, memory: note + 256, files: 0 });
    });
  });

  it("applies a changeset all or nothing, refusing every change whose version doesn't follow, a delete with nothing to delete among them", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const records = new LocalRecords(state.storage, context);
      expect((await records.changeset(changeset([notePut("n-1", 1)]))).ok).toBe(true);
      const refused = await records.changeset(
        changeset([notePut("n-1", 1), notePut("n-2", 1), { op: "delete", scope: "core", kind: "note", id: "n-3", version: 1 }]),
      );
      expect(refused).toEqual({
        ok: false,
        status: 409,
        code: "version_conflict",
        conflicts: [
          { index: 0, version: 1 },
          { index: 2, version: 0 },
        ],
      });
      expect(records.getRecord("core", "note", "n-2")).toMatchObject({ ok: false, code: "record_not_found" });
      expect((await records.changeset(changeset([{ op: "delete", scope: "core", kind: "note", id: "n-1", version: 2 }]))).ok).toBe(true);
      // After a deletion the version goes on: the next put is the one after it, and a second delete has nothing to delete.
      expect(await records.changeset(changeset([{ op: "delete", scope: "core", kind: "note", id: "n-1", version: 3 }]))).toMatchObject({
        code: "version_conflict",
        conflicts: [{ index: 0, version: 2 }],
      });
      expect((await records.changeset(changeset([notePut("n-1", 3)]))).ok).toBe(true);
      expect(records.getRecord("core", "note", "n-1")).toMatchObject({ ok: true, body: { version: 3 } });
    });
  });

  it("takes no changeset that adds while the agent says the drive is low, one that frees space and a retry as before, and all again at room", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const records = new LocalRecords(state.storage, context);
      const long = "A note long enough that a shorter one in its place frees space. ".repeat(40);
      const first = changeset([notePut("n-1", 1, long), notePut("n-2", 1)]);
      const applied = await records.changeset(first);
      keepDisk(state.storage.kv, "low");
      const full = { ok: false, status: 507, code: "disk_full" };
      expect(await records.changeset(changeset([notePut("n-3", 1)]))).toEqual(full);
      expect(await records.changeset(changeset([notePut("n-2", 2, long)]))).toEqual(full);
      expect(await records.changeset(first)).toEqual(applied);
      expect((await records.changeset(changeset([notePut("n-1", 2, "Short")]))).ok).toBe(true);
      expect((await records.changeset(changeset([{ op: "delete", scope: "core", kind: "note", id: "n-2", version: 2 }]))).ok).toBe(true);
      // The move's copy of what the backend holds waits for room as well (the home spec, rule 50).
      const envelope = person.seal("core", { use: "record", scope: "core", kind: "note", id: "n-4", version: 1 }, JSON.stringify({ text: "From the cloud" }));
      expect(records.take({ scope: "core", kind: "note", id: "n-4", version: 1, at: 1000, envelope })).toEqual(full);
      keepDisk(state.storage.kv, "room");
      expect((await records.changeset(changeset([notePut("n-3", 1)]))).ok).toBe(true);
      expect(records.take({ scope: "core", kind: "note", id: "n-4", version: 1, at: 1000, envelope })).toBe("taken");
    });
  });

  it("refuses what isn't an envelope, one sealed under another record's context, one not authenticated, a re-wrap and a body it can't read", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const records = new LocalRecords(state.storage, context);
      const keys = await keysFor(state.storage);
      const other = notePut("n-1", 1);
      const notAnEnvelope = { ...other, envelope: encodeBase64url(new Uint8Array([1, 2, 3])) };
      expect(await records.changeset(changeset([notAnEnvelope]))).toMatchObject({ ok: false, status: 400, code: "invalid_envelope" });
      expect(await records.changeset(changeset([{ ...other, id: "n-2" }]))).toMatchObject({ ok: false, status: 400, code: "wrong_context" });
      expect(await records.changeset(changeset([{ ...other, version: 2 }]))).toMatchObject({ code: "wrong_context" });
      const waiting = keys.sealToWait({ use: "record", scope: "core", kind: "note", id: "n-3", version: 1 }, new TextEncoder().encode("{}"));
      expect(await records.changeset(changeset([{ ...other, id: "n-3", envelope: encodeBase64url(waiting) }]))).toMatchObject({ code: "not_authenticated" });
      const rewrap = { op: "rewrap", scope: "core", kind: "note", id: "n-1", version: 1, header: encodeBase64url(new Uint8Array([1])) };
      expect(await records.changeset(changeset([rewrap]))).toMatchObject({ code: "invalid_request" });
      expect(await records.changeset(new TextEncoder().encode("{"))).toMatchObject({ code: "invalid_request" });
      expect(records.listRecords("core", "note", undefined)).toMatchObject({ ok: true, body: { records: [] } });
    });
  });

  it("lists live records by id in pages, naming the next only while one is left", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const records = new LocalRecords(state.storage, context);
      const ids = ["b", "a", "c", "e", "d"];
      expect((await records.changeset(changeset(ids.map((id) => notePut(id, 1))))).ok).toBe(true);
      expect((await records.changeset(changeset([{ op: "delete", scope: "core", kind: "note", id: "c", version: 2 }]))).ok).toBe(true);
      const first = records.listRecords("core", "note", undefined, 2);
      expect(first.ok && first.body.records.map((record) => record.id)).toEqual(["a", "b"]);
      expect(first.ok && first.body.next).toBe("b");
      const second = records.listRecords("core", "note", "b", 2);
      expect(second.ok && second.body.records.map((record) => record.id)).toEqual(["d", "e"]);
      expect(second.ok && second.body.next).toBeUndefined();
      expect(records.listRecords("core", "page", undefined)).toEqual({ ok: true, body: { records: [] } });
    });
  });

  it("feeds changes by cursor, whole changesets in order, with no envelope", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const records = new LocalRecords(state.storage, context);
      await records.changeset(changeset([notePut("a", 1), notePut("b", 1)]));
      await records.changeset(changeset([{ op: "delete", scope: "core", kind: "note", id: "a", version: 2 }]));
      const all = records.changes(0);
      expect(all).toMatchObject({
        ok: true,
        body: {
          latest: 2,
          changes: [
            { cursor: 1, id: "a", version: 1 },
            { cursor: 1, id: "b", version: 1 },
            { cursor: 2, id: "a", version: 2, deleted: true },
          ],
        },
      });
      expect(JSON.stringify(all)).not.toContain("envelope");
      // A page stops before a changeset that would pass the limit, unless it is the first.
      expect(records.changes(0, 2)).toMatchObject({ ok: true, body: { changes: [{ cursor: 1 }, { cursor: 1 }], next: 1 } });
      expect(records.changes(0, 1)).toMatchObject({ ok: true, body: { changes: [{ cursor: 1 }, { cursor: 1 }], next: 1 } });
      expect(records.changes(2)).toEqual({ ok: true, body: { changes: [], latest: 2 } });
      expect(records.changes(3)).toMatchObject({ ok: false, code: "cursor_expired" });
    });
  });
});
