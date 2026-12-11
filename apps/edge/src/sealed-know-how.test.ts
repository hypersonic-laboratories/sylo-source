// What your Sylo learned about working with the person, in the sealed store, in workerd: sealed under `core` in this object's storage and nowhere else,
// readable only with a released key, and never sent to the backend.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { KnowHowRefused } from "@sylo/loop/know-how";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { type KnowHowRecord, newKnowHow } from "@sylo/protocol/client/know-how";
import { describe, expect, it } from "vitest";
import { PlainStore } from "./plain-store.ts";
import { SEALED_TABLES, SealedStore, SealedStoreLocked } from "./sealed-store.ts";
import { syloStub } from "./sylo.ts";
import { SyloKeys } from "./sylo-keys.ts";
import { TestPerson } from "./test-backend.ts";

const person = new TestPerson();
const STAMP = "2026-10-22T12:00:00.000Z";

function anyStorage(): DurableObjectStub<import("./sylo.ts").Sylo> {
  return syloStub(env, `${encodeBase64url(crypto.getRandomValues(new Uint8Array(32)))}.main`);
}

function bytes(text: string): Uint8Array {
  const decoded = decodeBase64url(text);
  if (decoded === undefined) {
    throw new Error("not base64url");
  }
  return decoded;
}

async function open(storage: DurableObjectStorage): Promise<SyloKeys> {
  const keys = new SyloKeys(cryptoModule, "local", person.account, storage);
  const frame = person.session(keys.activationKey);
  const opened = await keys.openSession(bytes(frame.intent), bytes(frame.sealedKeys), async () => person.heads);
  if (!opened.ok) {
    throw new Error(`the session was refused: ${opened.code}`);
  }
  return keys;
}

function dump(storage: DurableObjectStorage): string {
  const values: string[] = [];
  for (const table of SEALED_TABLES) {
    for (const row of storage.sql.exec(`SELECT * FROM ${table}`)) {
      for (const value of Object.values(row)) {
        values.push(value instanceof ArrayBuffer ? new TextDecoder().decode(value) : (JSON.stringify(value) ?? ""));
      }
    }
  }
  return values.join("\n");
}

function withLine(text: string): (record: KnowHowRecord) => KnowHowRecord {
  return (record) => ({ ...record, next: 2, lines: [{ id: 1, kind: "way", text, at: STAMP, last: STAMP, seen: 1 }], cursor: 7 });
}

describe("what was learned, sealed", () => {
  it("keeps no word of a line in the clear, and sends nothing to the backend", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const store = new SealedStore(state.storage, await open(state.storage));
      const queued = store.outbox.size();
      await store.knowHow.update(withLine("Canary guidance ZQXK7W2M9P in plain words."));
      expect(dump(state.storage)).not.toContain("ZQXK7W2M9P");
      expect(store.outbox.size()).toBe(queued);
      expect((await store.knowHow.get())?.lines[0]?.text).toBe("Canary guidance ZQXK7W2M9P in plain words.");
      expect((await store.knowHow.get())?.cursor).toBe(7);
    });
  });

  it("seals each change under its record's next version", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const store = new SealedStore(state.storage, await open(state.storage));
      await store.knowHow.update(withLine("Keep replies short."));
      await store.knowHow.update((record) => ({ ...record, cursor: 8 }));
      expect(state.storage.sql.exec("SELECT version FROM know_how").one().version).toBe(2);
    });
  });

  it("reads and writes nothing without a key, and changes nothing", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const keys = new SyloKeys(cryptoModule, "local", person.account, state.storage);
      await keys.loadChain(async () => person.heads);
      const store = new SealedStore(state.storage, keys);
      await expect(store.knowHow.update(withLine("Keep replies short."))).rejects.toThrow(SealedStoreLocked);
      expect(state.storage.sql.exec("SELECT count(*) AS kept FROM know_how").one().kept).toBe(0);
    });
  });

  it("refuses a record the schema refuses, and keeps what it had", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const store = new SealedStore(state.storage, await open(state.storage));
      await store.knowHow.update(withLine("Keep replies short."));
      await expect(
        store.knowHow.update((record) => ({ ...record, lines: [{ ...(record.lines[0] as never as object), text: "see https://example.com/x" } as never] })),
      ).rejects.toThrow(KnowHowRefused);
      expect((await store.knowHow.get())?.lines[0]?.text).toBe("Keep replies short.");
    });
  });

  it("passes over a row that doesn't read as the record, tells the log without a word of it, and writes a new one over it", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const logged: string[] = [];
      const store = new SealedStore(state.storage, await open(state.storage), (event) => void logged.push(event));
      await store.knowHow.update(withLine("Keep replies short."));
      state.storage.sql.exec("UPDATE know_how SET sealed = ? WHERE id = 1", new Uint8Array([1, 2, 3]).buffer);
      expect(await store.knowHow.get()).toBeUndefined();
      expect(logged).toContain("know_how.unread");
      const fresh = await store.knowHow.update((record) => ({ ...record, next: 5 }));
      expect(fresh).toEqual({ ...newKnowHow(), next: 5 });
    });
  });
});

describe("what was learned, in plaintext for local development", () => {
  it("keeps the record, versioned, and refuses what the schema refuses", async () => {
    await runInDurableObject(syloStub(env, `know-how-plain-${crypto.randomUUID()}`), async (_instance, state) => {
      const store = new PlainStore(state.storage, "local");
      expect(await store.knowHow.get()).toBeUndefined();
      await store.knowHow.update(withLine("Keep replies short."));
      await store.knowHow.update((record) => ({ ...record, cursor: 9 }));
      expect(await store.knowHow.get()).toMatchObject({ cursor: 9, lines: [{ text: "Keep replies short." }] });
      expect(state.storage.sql.exec("SELECT version FROM know_how").one().version).toBe(2);
      await expect(store.knowHow.update((record) => ({ ...record, next: 0 }))).rejects.toThrow(KnowHowRefused);
    });
  });
});
