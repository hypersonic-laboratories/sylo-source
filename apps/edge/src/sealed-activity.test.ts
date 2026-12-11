// The person's own activity log in the sealed store, in workerd (client protocol, rules 682 to 686): sealed under `core` in this object's storage
// and nowhere else, readable only with a released key, and returned only under the number its row names.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { AuditEvent } from "@sylo/protocol/client/audit";
import { describe, expect, it } from "vitest";
import { SEALED_TABLES, SealedStore, SealedStoreLocked } from "./sealed-store.ts";
import { syloStub } from "./sylo.ts";
import { SyloKeys } from "./sylo-keys.ts";
import { TestPerson } from "./test-backend.ts";

const person = new TestPerson();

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

const event = (n: number, extra: Partial<AuditEvent> = {}): AuditEvent => ({
  at: 1_000_000 + n,
  actor: "sylo",
  action: "vault.use",
  kind: "login",
  site: "canary-zqx.example.com",
  item: `item-${n}`,
  outcome: "done",
  ...extra,
});

describe("the activity log, sealed", () => {
  it("keeps no word of an event in the clear, and sends nothing to the backend", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const store = new SealedStore(state.storage, await open(state.storage));
      const queued = store.outbox.size();
      await store.activity.append(event(1), 2_000_000);
      const stored = dump(state.storage);
      for (const canary of ["canary-zqx", "vault.use", "item-1", "login"]) {
        expect(stored).not.toContain(canary);
      }
      expect(store.outbox.size()).toBe(queued);
      expect((await store.activity.page(undefined, 10, 2_000_000)).entries).toEqual([{ seq: 1, event: event(1) }]);
    });
  });

  it("writes and reads nothing without a key, and changes nothing", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const keys = new SyloKeys(cryptoModule, "local", person.account, state.storage);
      await keys.loadChain(async () => person.heads);
      const store = new SealedStore(state.storage, keys);
      await expect(store.activity.append(event(1), 2_000_000)).rejects.toThrow(SealedStoreLocked);
      expect(await store.activity.count()).toBe(0);
    });
  });

  it("passes over a row whose sealed event is another's, and tells the log without a word of it", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const logged: string[] = [];
      const store = new SealedStore(state.storage, await open(state.storage), (name) => void logged.push(name));
      await store.activity.append(event(1), 2_000_000);
      await store.activity.append(event(2), 2_000_000);
      // Event 1's sealed words moved onto number 2's row: they open under their own record and name another number.
      const moved = state.storage.sql.exec("SELECT record, sealed FROM activity WHERE seq = 1").one();
      state.storage.sql.exec("DELETE FROM activity WHERE seq = 1");
      state.storage.sql.exec("UPDATE activity SET record = ?, sealed = ? WHERE seq = 2", moved.record, moved.sealed);
      expect((await store.activity.page(undefined, 10, 2_000_000)).entries).toEqual([]);
      expect(logged).toContain("activity.unread");
    });
  });
});
