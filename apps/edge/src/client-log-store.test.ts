// The devices' own diagnostic log in both stores (client protocol, rules 809 and 812): numbered from one, listed newest first, held to its
// three days, its 2,000 entries and its MiB, the oldest going first; sealed in the person's object with nothing of an entry in the clear.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { CLIENT_LOG_AGE_MS, type ClientLogStore, type KeptClientLog, MAX_CLIENT_LOG_BYTES, MAX_CLIENT_LOG_ENTRIES } from "@sylo/loop/client-log-store";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { PlainStore } from "./plain-store.ts";
import { SEALED_TABLES, SealedStore, SealedStoreLocked } from "./sealed-store.ts";
import { syloStub } from "./sylo.ts";
import { SyloKeys } from "./sylo-keys.ts";
import { TestPerson } from "./test-backend.ts";

const person = new TestPerson();
const persons = (env as unknown as { readonly PERSON: DurableObjectNamespace }).PERSON;
const APP = { platform: "android", version: "4.0.3", build: "5012", model: "Pixel 7" } as const;
const CANARY = "canary-words-of-a-detail";

function bytes(text: string): Uint8Array {
  const decoded = decodeBase64url(text);
  if (decoded === undefined) {
    throw new Error("not base64url");
  }
  return decoded;
}

async function keysFor(storage: DurableObjectStorage, locked: boolean): Promise<SyloKeys> {
  const keys = new SyloKeys(cryptoModule, "local", person.account, storage);
  const heads = async () => person.heads;
  if (locked) {
    await keys.loadChain(heads);
    return keys;
  }
  const frame = person.session(keys.activationKey);
  const opened = await keys.openSession(bytes(frame.intent), bytes(frame.sealedKeys), heads);
  if (!opened.ok) {
    throw new Error(`the session was refused: ${opened.code}`);
  }
  return keys;
}

const entry = (n: number, extra: Partial<KeptClientLog> = {}): KeptClientLog => ({
  at: 1_000_000 + n,
  level: "warn",
  event: "frame.slow",
  fields: { ms: 250 + n, screen: "chat" },
  device: "dev-1",
  app: APP,
  ...extra,
});

type WithLog = (use: (log: ClientLogStore, storage: DurableObjectStorage) => Promise<void>) => Promise<void>;

const stores: readonly (readonly [string, WithLog])[] = [
  [
    "SealedStore",
    (use) =>
      runInDurableObject(syloStub(env, `${encodeBase64url(crypto.getRandomValues(new Uint8Array(32)))}.main`), async (_instance, state) =>
        use(new SealedStore(state.storage, await keysFor(state.storage, false)).clientLog, state.storage),
      ),
  ],
  [
    "PlainStore",
    (use) =>
      runInDurableObject(persons.get(persons.idFromName(`store-${crypto.randomUUID()}`)), (_instance, state) =>
        use(new PlainStore(state.storage, "local").clientLog, state.storage),
      ),
  ],
];

for (const [name, withLog] of stores) {
  describe(`${name}: the devices' own diagnostic log`, () => {
    it("numbers entries from one in the order kept, lists them newest first, and pages below a number", async () => {
      await withLog(async (log) => {
        const now = 2_000_000;
        expect(await log.page(undefined, undefined, 10, now)).toEqual({ entries: [], more: false });
        expect(await log.append([entry(1), entry(2), entry(3)], now)).toBe(3);
        expect(await log.append([entry(4), entry(5, { level: "error", event: "error.reported", detail: CANARY })], now)).toBe(2);
        const first = await log.page(undefined, undefined, 2, now);
        expect(first.entries.map((each) => each.seq)).toEqual([5, 4]);
        expect(first.entries[0]).toEqual({ ...entry(5, { level: "error", event: "error.reported", detail: CANARY }), seq: 5 });
        expect(first.more).toBe(true);
        const next = await log.page(4, undefined, 2, now);
        expect(next.entries.map((each) => each.seq)).toEqual([3, 2]);
        const last = await log.page(2, undefined, 2, now);
        expect(last).toMatchObject({ more: false });
        expect(last.entries.map((each) => each.seq)).toEqual([1]);
        expect((await log.usage()).count).toBe(5);
      });
    });

    it("lists from a time on, saying no more remain before it", async () => {
      await withLog(async (log) => {
        const now = 2_000_000;
        await log.append([entry(1), entry(2), entry(3), entry(4)], now);
        const since = await log.page(undefined, entry(3).at, 10, now);
        expect(since.entries.map((each) => each.seq)).toEqual([4, 3]);
        expect(since.more).toBe(false);
        expect((await log.page(undefined, entry(3).at, 1, now)).more).toBe(true);
      });
    });

    it("keeps an entry three days, listing none older and dropping them as the next is kept", async () => {
      await withLog(async (log) => {
        const start = 10 * CLIENT_LOG_AGE_MS;
        await log.append([entry(1, { at: start }), entry(2, { at: start + 1000 })], start + 1000);
        const later = start + CLIENT_LOG_AGE_MS + 500;
        expect((await log.page(undefined, undefined, 10, later)).entries.map((each) => each.seq)).toEqual([2]);
        expect((await log.usage()).count).toBe(2);
        await log.append([entry(3, { at: later })], later);
        expect((await log.usage()).count).toBe(2);
        expect((await log.page(undefined, undefined, 10, later)).entries.map((each) => each.seq)).toEqual([3, 2]);
      });
    });

    it("keeps at most 2,000 entries, the oldest dropped first, and never gives a number twice", { timeout: 60_000 }, async () => {
      await withLog(async (log) => {
        const now = 2_000_000;
        for (let batch = 0; batch < MAX_CLIENT_LOG_ENTRIES / 25 + 1; batch += 1) {
          await log.append(
            Array.from({ length: 25 }, (_, index) => entry(batch * 25 + index + 1)),
            now,
          );
        }
        expect((await log.usage()).count).toBe(MAX_CLIENT_LOG_ENTRIES);
        expect((await log.page(undefined, undefined, 1, now)).entries[0]?.seq).toBe(MAX_CLIENT_LOG_ENTRIES + 25);
        const oldest = await log.page(51, undefined, 25, now);
        expect(oldest.entries.at(-1)?.seq).toBe(26);
        expect(oldest.more).toBe(false);
      });
    });

    it("keeps at most a MiB of entries, the oldest dropped first", { timeout: 60_000 }, async () => {
      await withLog(async (log) => {
        const now = 2_000_000;
        const big = (n: number) => entry(n, { detail: "x".repeat(500) });
        for (let batch = 0; batch < 80; batch += 1) {
          await log.append(
            Array.from({ length: 25 }, (_, index) => big(batch * 25 + index + 1)),
            now,
          );
        }
        const { count, bytes: held } = await log.usage();
        expect(held).toBeLessThanOrEqual(MAX_CLIENT_LOG_BYTES);
        expect(held).toBeGreaterThan(MAX_CLIENT_LOG_BYTES - 1000);
        expect(count).toBeLessThan(MAX_CLIENT_LOG_ENTRIES);
        expect((await log.page(undefined, undefined, 1, now)).entries[0]?.seq).toBe(2000);
      });
    });
  });
}

describe("SealedStore: the devices' own diagnostic log is sealed", () => {
  it("keeps no word of an entry in the clear: only its number, time and size", async () => {
    await runInDurableObject(syloStub(env, `${encodeBase64url(crypto.getRandomValues(new Uint8Array(32)))}.main`), async (_instance, state) => {
      const store = new SealedStore(state.storage, await keysFor(state.storage, false));
      await store.clientLog.append([entry(1, { level: "error", event: "error.reported", detail: CANARY, fields: { site: "chat.send" } })], 2_000_000);
      expect(SEALED_TABLES).toContain("client_logs");
      const rows = [...state.storage.sql.exec("SELECT * FROM client_logs")];
      expect(rows).toHaveLength(1);
      const clear = rows
        .map((row) =>
          Object.values(row)
            .map((value) => (value instanceof ArrayBuffer ? new TextDecoder().decode(value) : String(value)))
            .join("\n"),
        )
        .join("\n");
      for (const word of [CANARY, "error.reported", "chat.send", "Pixel 7", "dev-1"]) {
        expect(clear).not.toContain(word);
      }
      // Nothing of it waits to go to the backend.
      expect(store.outbox.next(100, 4_194_304)).toEqual([]);
    });
  });

  it("passes over a row that doesn't open and fills the page from below it", async () => {
    await runInDurableObject(syloStub(env, `${encodeBase64url(crypto.getRandomValues(new Uint8Array(32)))}.main`), async (_instance, state) => {
      const store = new SealedStore(state.storage, await keysFor(state.storage, false));
      await store.clientLog.append([entry(1), entry(2), entry(3), entry(4)], 2_000_000);
      // Another row's sealed bytes: bound to that row's record, so they don't open here.
      state.storage.sql.exec("UPDATE client_logs SET sealed = (SELECT sealed FROM client_logs WHERE seq = 1) WHERE seq = 3");
      const first = await store.clientLog.page(undefined, undefined, 2, 2_000_000);
      expect(first.entries.map((each) => each.seq)).toEqual([4, 2]);
      expect(first.more).toBe(true);
      const next = await store.clientLog.page(2, undefined, 2, 2_000_000);
      expect(next).toMatchObject({ more: false });
      expect(next.entries.map((each) => each.seq)).toEqual([1]);
    });
  });

  it("refuses to keep or read without the keys", async () => {
    await runInDurableObject(syloStub(env, `${encodeBase64url(crypto.getRandomValues(new Uint8Array(32)))}.main`), async (_instance, state) => {
      const open = new SealedStore(state.storage, await keysFor(state.storage, false));
      await open.clientLog.append([entry(1)], 2_000_000);
      const locked = new SealedStore(state.storage, await keysFor(state.storage, true));
      await expect(locked.clientLog.append([entry(2)], 2_000_000)).rejects.toBeInstanceOf(SealedStoreLocked);
      await expect(locked.clientLog.page(undefined, undefined, 10, 2_000_000)).rejects.toBeInstanceOf(SealedStoreLocked);
    });
  });
});
