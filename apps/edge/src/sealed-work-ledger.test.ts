// The work ledger in the sealed store, in workerd (client protocol, rules 1033 to 1035): every word of a row sealed under `core` in this object's storage and
// nowhere else, nothing read or written without a key, a row moved onto another id's passed over, and the rows of an erased thread gone with it.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import type { SaidFrom } from "@sylo/loop/work-ledger-store";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { AskRow, LaneRow } from "@sylo/protocol/work-ledger";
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

const saidNothing: SaidFrom = async () => undefined;
const ask = (n: number, extra: Partial<AskRow> = {}): AskRow => ({
  kind: "ask",
  seqs: [1],
  id: `a${n}`,
  words: `canary-zqx the money type ${n}`,
  status: "open",
  lanes: [],
  again: 0,
  at: 1_000_000 + n,
  updated: 1_000_000 + n,
  ...extra,
});

describe("the work ledger, sealed", () => {
  it("keeps no word of a row in the clear, and sends nothing to the backend", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const store = new SealedStore(state.storage, await open(state.storage));
      const queued = store.outbox.size();
      const lane: LaneRow = {
        kind: "lane",
        id: "t1",
        title: "canary-zqx fixing money",
        status: "going",
        files: ["canary-zqx/money.py"],
        asks: ["a1"],
        at: 1,
        updated: 1,
      };
      await store.workLedger.put(ask(1, { outcome: "canary-zqx done", outcomeSeqs: [6], thread: "side-1", seq: 4, seqs: [4, 5] }), 2_000_000);
      await store.workLedger.put(lane, 2_000_000);
      const stored = dump(state.storage);
      for (const canary of ["canary-zqx", "money", "fixing"]) {
        expect(stored).not.toContain(canary);
      }
      // Only what is content-free is in the clear: the id, the kind, whether it is open, the thread and the numbers of the messages the words came from.
      const clear = state.storage.sql.exec("SELECT id, kind, open, thread, froms FROM work_ledger ORDER BY id").toArray();
      expect(clear).toEqual([
        { id: "a1", kind: "ask", open: 1, thread: "side-1", froms: "[4,5,6]" },
        { id: "t1", kind: "lane", open: 1, thread: null, froms: "[]" },
      ]);
      expect(store.outbox.size()).toBe(queued);
      expect((await store.workLedger.open()).map((row) => row.id).sort()).toEqual(["a1", "t1"]);
    });
  });

  it("writes and reads nothing without a key, and changes nothing", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const keys = new SyloKeys(cryptoModule, "local", person.account, state.storage);
      await keys.loadChain(async () => person.heads);
      const store = new SealedStore(state.storage, keys);
      await expect(store.workLedger.put(ask(1), 2_000_000)).rejects.toThrow(SealedStoreLocked);
      expect((await store.workLedger.counts()).open).toBe(0);
    });
  });

  it("passes over a row whose sealed words are another's, and tells the log without a word of it", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const logged: string[] = [];
      const store = new SealedStore(state.storage, await open(state.storage), (name) => void logged.push(name));
      await store.workLedger.put(ask(1), 2_000_000);
      await store.workLedger.put(ask(2), 2_000_000);
      // Ask 1's sealed words moved onto ask 2's row: they open under their own record and name another id.
      const moved = state.storage.sql.exec("SELECT record, sealed FROM work_ledger WHERE id = 'a1'").one();
      state.storage.sql.exec("DELETE FROM work_ledger WHERE id = 'a1'");
      state.storage.sql.exec("UPDATE work_ledger SET record = ?, sealed = ? WHERE id = 'a2'", moved.record, moved.sealed);
      expect(await store.workLedger.open()).toEqual([]);
      expect(logged).toContain("work_ledger.unread");
    });
  });

  it("skips and counts a row it cannot parse, such as a coding session lane after a rollback, and still gives the rest of the board", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const logged: string[] = [];
      const store = new SealedStore(state.storage, await open(state.storage), (name) => void logged.push(name));
      await store.workLedger.put(ask(1), 2_000_000);
      // A row written by a newer edge carries a member this one does not know: the strict schema refuses it on read.
      const future = {
        kind: "lane",
        id: "c1",
        title: "x",
        status: "going",
        files: [],
        asks: [],
        at: 1,
        updated: 1,
        remote: { unknownMember: true },
      } as unknown as LaneRow;
      await store.workLedger.put(future, 2_000_000);
      expect((await store.workLedger.open()).map((row) => row.id)).toEqual(["a1"]);
      expect(logged).toContain("work_ledger.unread");
    });
  });

  it("goes with the thread that was erased, in the same step as its messages", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const store = new SealedStore(state.storage, await open(state.storage));
      await store.workLedger.put(ask(1, { thread: "side-1" }), 2_000_000);
      await store.workLedger.put(ask(2), 2_000_000);
      expect(await store.workLedger.eraseThread("side-1", saidNothing)).toBe(1);
      expect((await store.workLedger.open()).map((row) => row.id)).toEqual(["a2"]);
    });
  });

  it("cuts the words of a deleted message out of sealed rows, and takes a row whole when it has no key to cut it", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const keys = await open(state.storage);
      const store = new SealedStore(state.storage, keys);
      await store.workLedger.put(ask(1, { seqs: [5], seq: 5, added: [{ say: "canary-zqx from nine", seqs: [9] }] }), 2_000_000);
      await store.workLedger.put(
        ask(2, { seqs: [6], seq: 6, outcome: "canary-zqx seven", outcomeSeqs: [7], status: "answered", closedAt: 1, updated: 1 }),
        2_000_000,
      );
      // With the key a row loses only the words of the message, sealed again under its own record.
      expect(await store.workLedger.eraseMessage(9, saidNothing)).toBe(1);
      expect(await store.workLedger.get("a1")).toEqual(ask(1, { seqs: [5], seq: 5 }));
      expect(dump(state.storage)).not.toContain("nine");
      expect(state.storage.sql.exec("SELECT froms FROM work_ledger WHERE id = 'a1'").one().froms).toBe("[5]");
      // With none the row cannot be cut, so it goes whole: an erasure that waits for a key has not happened.
      const locked = new SyloKeys(cryptoModule, "local", person.account, state.storage);
      await locked.loadChain(async () => person.heads);
      const without = new SealedStore(state.storage, locked);
      expect(await without.workLedger.eraseMessage(7, saidNothing)).toBe(1);
      expect(state.storage.sql.exec("SELECT id FROM work_ledger ORDER BY id").toArray()).toEqual([{ id: "a1" }]);
    });
  });
});
