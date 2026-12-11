// The person's apps, saved skills and soul in use, in the sealed store, in workerd: sealed under `core` in this object's storage and nowhere else,
// readable only with a released key, and never sent to the backend.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { type AppEntry, DEFAULT_APPS, type KeptApps } from "@sylo/protocol/client/apps";
import { describe, expect, it } from "vitest";
import { AppsRecordRefused } from "./apps-record/record.ts";
import { PlainStore } from "./plain-store.ts";
import { SEALED_TABLES, SealedStore, SealedStoreLocked } from "./sealed-store.ts";
import { syloStub } from "./sylo.ts";
import { SyloKeys } from "./sylo-keys.ts";
import { TestPerson } from "./test-backend.ts";

const person = new TestPerson();
const HASH = "a".repeat(64);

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

/** Everything the sealed tables hold, as text: what a reader of the storage without a key would find. */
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

const kept = (extra: Partial<KeptApps> = {}): KeptApps => ({
  v: 1,
  apps: [...DEFAULT_APPS, { app: "remote", place: "sidebar" }],
  saved: ["canary-skill-zqxk7w2m"],
  soul: { entry: "canary-soul-p9m2x7", hash: HASH, before: "Canary personality ZQXK7W2M9P in plain words." },
  at: 1_791_000_000_000,
  ...extra,
});

describe("the apps record, sealed", () => {
  it("is among the sealed tables, so the check below looks at it", () => {
    expect(SEALED_TABLES).toContain("apps_record");
  });

  it("keeps no word of the record in the clear, and sends nothing to the backend", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const store = new SealedStore(state.storage, await open(state.storage));
      const queued = store.outbox.size();
      await store.appsRecord.set(kept());
      const clear = dump(state.storage);
      for (const word of ["canary-skill", "canary-soul", "ZQXK7W2M9P", "remote", "sidebar", HASH]) {
        expect(clear, word).not.toContain(word);
      }
      expect(store.outbox.size()).toBe(queued);
      expect(await store.appsRecord.get()).toEqual(kept());
    });
  });

  it("seals each change under the record's next version", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const store = new SealedStore(state.storage, await open(state.storage));
      await store.appsRecord.set(kept());
      await store.appsRecord.set(kept({ saved: [] }));
      expect(state.storage.sql.exec("SELECT version FROM apps_record").one().version).toBe(2);
      expect(state.storage.sql.exec("SELECT count(*) AS rows FROM apps_record").one().rows).toBe(1);
      expect((await store.appsRecord.get())?.saved).toEqual([]);
    });
  });

  it("reads and writes nothing without a key, and changes nothing", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const keys = new SyloKeys(cryptoModule, "local", person.account, state.storage);
      await keys.loadChain(async () => person.heads);
      const store = new SealedStore(state.storage, keys);
      await expect(store.appsRecord.set(kept())).rejects.toThrow(SealedStoreLocked);
      expect(state.storage.sql.exec("SELECT count(*) AS rows FROM apps_record").one().rows).toBe(0);
    });
  });

  it("refuses a record the schema refuses, and keeps what it had", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const store = new SealedStore(state.storage, await open(state.storage));
      await store.appsRecord.set(kept());
      // chat not first, a soul hash that isn't one, and a skill twice
      await expect(
        store.appsRecord.set(
          kept({
            apps: [
              { app: "tasks", place: "tab" },
              { app: "chat", place: "tab" },
            ],
          }),
        ),
      ).rejects.toThrow(AppsRecordRefused);
      await expect(store.appsRecord.set(kept({ soul: { entry: "gentle", hash: "short" } }))).rejects.toThrow(AppsRecordRefused);
      await expect(store.appsRecord.set(kept({ saved: ["gentle", "gentle"] }))).rejects.toThrow(AppsRecordRefused);
      expect(await store.appsRecord.get()).toEqual(kept());
    });
  });

  it("passes over a row that doesn't read as the record, tells the log without a word of it, and writes a new one over it", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const logged: { event: string; fields: unknown }[] = [];
      const store = new SealedStore(state.storage, await open(state.storage), (event, fields) => void logged.push({ event, fields }));
      await store.appsRecord.set(kept());
      state.storage.sql.exec("UPDATE apps_record SET sealed = ? WHERE id = 1", new Uint8Array([1, 2, 3]).buffer);
      expect(await store.appsRecord.get()).toBeUndefined();
      expect(logged.map((each) => each.event)).toContain("apps.unread");
      expect(JSON.stringify(logged)).not.toContain("canary");
      await store.appsRecord.set(kept({ saved: [] }));
      expect(await store.appsRecord.get()).toEqual(kept({ saved: [] }));
    });
  });
});

/** What a later build kept: eight docked apps and a member of its own that this build does not know. */
const DOCKED: AppEntry[] = [
  ...["chat", "tasks", "feed", "ideas", "mepedia", "remote", "drive", "notes"].map((app) => ({ app, place: "tab" as const })),
  { app: "library", place: "sidebar" },
];
const later = (): Record<string, unknown> => ({
  ...kept({ apps: DOCKED, seeded: ["audit"], grants: { remote: ["ai"] }, shown: { remote: HASH } }),
  pastBar: ["drive", "notes"],
  futureMarker: ["drive"],
});

describe("a record a later build kept (a rollback reads what the build before it never wrote)", () => {
  it("is read by the sealed store whole, with its member it does not know ignored and nothing else lost, and the next change keeps the skills, soul, grants and shown hashes", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const keys = await open(state.storage);
      const logged: string[] = [];
      const store = new SealedStore(state.storage, keys, (event) => void logged.push(event));
      await store.appsRecord.set(kept());
      const row = state.storage.sql.exec("SELECT record, version FROM apps_record WHERE id = 1").one();
      const ctx = { use: "record", scope: "core", kind: "apps", id: String(row.record), version: Number(row.version) } as const;
      const sealed = keys.seal(ctx, new TextEncoder().encode(JSON.stringify(later())));
      state.storage.sql.exec("UPDATE apps_record SET sealed = ? WHERE id = 1", sealed.buffer.slice(sealed.byteOffset, sealed.byteOffset + sealed.byteLength));
      const read = await store.appsRecord.get();
      expect(read).toEqual(kept({ apps: DOCKED, seeded: ["audit"], grants: { remote: ["ai"] }, shown: { remote: HASH }, pastBar: ["drive", "notes"] }));
      expect(logged).not.toContain("apps.unread");
      // what this build writes back over it holds all of that, so a rollback loses the docking past the fifth and nothing else
      await store.appsRecord.set({ ...(read as KeptApps), saved: ["canary-skill-zqxk7w2m", "more"] });
      expect(await store.appsRecord.get()).toMatchObject({
        saved: ["canary-skill-zqxk7w2m", "more"],
        soul: kept().soul,
        grants: { remote: ["ai"] },
        shown: { remote: HASH },
      });
    });
  });

  it("is read by the plaintext store the same way", async () => {
    await runInDurableObject(syloStub(env, `apps-plain-later-${crypto.randomUUID()}`), async (_instance, state) => {
      const store = new PlainStore(state.storage, "local");
      await store.appsRecord.set(kept());
      state.storage.sql.exec("UPDATE apps_record SET state = ? WHERE id = 1", JSON.stringify(later()));
      expect(await store.appsRecord.get()).toEqual(
        kept({ apps: DOCKED, seeded: ["audit"], grants: { remote: ["ai"] }, shown: { remote: HASH }, pastBar: ["drive", "notes"] }),
      );
    });
  });
});

describe("the apps record, in plaintext for local development", () => {
  it("keeps the record, versioned, and refuses what the schema refuses", async () => {
    await runInDurableObject(syloStub(env, `apps-plain-${crypto.randomUUID()}`), async (_instance, state) => {
      const store = new PlainStore(state.storage, "local");
      expect(await store.appsRecord.get()).toBeUndefined();
      await store.appsRecord.set(kept());
      await store.appsRecord.set(kept({ saved: [] }));
      expect(await store.appsRecord.get()).toEqual(kept({ saved: [] }));
      expect(state.storage.sql.exec("SELECT version FROM apps_record").one().version).toBe(2);
      await expect(store.appsRecord.set(kept({ saved: ["gentle", "gentle"] }))).rejects.toThrow(AppsRecordRefused);
    });
  });
});
