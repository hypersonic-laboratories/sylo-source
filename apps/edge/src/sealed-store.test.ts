// The sealed store on a Durable Object's SQLite, with a real crypto core and a dev device's session: it does what every store does, keeps
// nothing of the person's in the clear, and reads and writes only with released keys.

import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { recordedWords } from "@sylo/loop/person-record";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it, vi } from "vitest";
import { logEvent } from "./log.ts";
import { sendOutbox } from "./outbox.ts";
import { unsourceNotes } from "./sealed-legacy.ts";
import { type RecordContext, type Resealed, SEALED_TABLES, SealedStore, SealedStoreLocked, type Sealer } from "./sealed-store.ts";
import storeSource from "./sealed-store.ts?raw";
import { describeBackfillContract, describeSourceContract, type WithLegacy } from "./source-contract.ts";
import {
  bulkRemoveScans,
  countingStorage,
  describeBackfillChanges,
  describeKeptTotals,
  describeStoreContract,
  transcriptThreadPlans,
} from "./store-contract.ts";
import { syloStub } from "./sylo.ts";
import { SyloKeys } from "./sylo-keys.ts";
import { holds } from "./test-absent.ts";
import { TestPerson } from "./test-backend.ts";
import { CountingSealer } from "./test-sealer.ts";

/** A Sylo object's storage to try a store on: named as an account's, so the object itself keeps no plaintext tables there. */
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

/** Keys for `person`'s account on `storage`, with a session's keys opened unless `locked`. */
async function keysFor(owner: TestPerson, storage: DurableObjectStorage, locked = false): Promise<SyloKeys> {
  const keys = new SyloKeys(cryptoModule, "local", owner.account, storage);
  const heads = async () => owner.heads;
  if (locked) {
    await keys.loadChain(heads);
    return keys;
  }
  const frame = owner.session(keys.activationKey);
  const opened = await keys.openSession(bytes(frame.intent), bytes(frame.sealedKeys), heads);
  if (!opened.ok) {
    throw new Error(`the session was refused: ${opened.code}`);
  }
  return keys;
}

/** Everything the storage holds, every table's every value and every key-value entry, as text a canary could be found in. */
function dump(storage: DurableObjectStorage): string {
  const values: string[] = [];
  const show = (value: unknown): void => {
    if (value instanceof ArrayBuffer || value instanceof Uint8Array) {
      values.push(new TextDecoder().decode(value));
    } else {
      values.push(JSON.stringify(value) ?? "");
    }
  };
  for (const table of [...SEALED_TABLES, "chain_heads"]) {
    for (const row of storage.sql.exec(`SELECT * FROM ${table}`)) {
      Object.values(row).forEach(show);
    }
  }
  for (const [key, value] of storage.kv.list()) {
    values.push(key);
    show(value);
  }
  return values.join("\n");
}

const person = new TestPerson();

/** The outbox holds one change: the person's message, sealed authenticated, which their device opens under its record's address. */
function expectSentToBackend(store: SealedStore, text: string): void {
  const [change, ...rest] = store.outbox.next(100, 4_194_304);
  expect(rest).toEqual([]);
  if (change === undefined) {
    throw new Error("nothing to send");
  }
  const ctx = { use: "record", scope: change.scope, kind: change.kind, id: change.record, version: change.version };
  expect(JSON.parse(person.open(change.scope, ctx, change.envelope))).toMatchObject({ from: "person", seq: 1, text });
}

describeStoreContract("SealedStore", (use) =>
  runInDurableObject(anyStorage(), async (_instance, state) =>
    use(
      Object.assign(new SealedStore(state.storage, await keysFor(person, state.storage)), {
        storage: state.storage,
        eraseUnseen: (thread: string, at: number) =>
          void state.storage.sql.exec("INSERT INTO erasures (seq, at, thread, record) VALUES (?, ?, ?, ?)", 900, at, thread, `e900-${thread}`),
      }),
    ),
  ),
);

describeKeptTotals("SealedStore", (totals, use) =>
  runInDurableObject(anyStorage(), async (_instance, state) => {
    const store = new SealedStore(state.storage, await keysFor(person, state.storage), logEvent, totals);
    await use({ artifacts: store.artifacts, attachments: store.attachments, sql: state.storage.sql });
  }),
);

describeSourceContract("SealedStore", (use) =>
  runInDurableObject(anyStorage(), async (_instance, state) => use(new SealedStore(state.storage, await keysFor(person, state.storage)))),
);

const withLegacy: WithLegacy = (use) =>
  runInDurableObject(anyStorage(), async (_instance, state) => {
    const keys = await keysFor(person, state.storage);
    await use({
      store: new SealedStore(state.storage, keys),
      async unsource() {
        unsourceNotes(state.storage, keys);
        return new SealedStore(state.storage, keys);
      },
      failOn(id) {
        const seal = keys.seal.bind(keys);
        const failing = vi.spyOn(keys, "seal").mockImplementation((ctx, plaintext) => {
          if (ctx.use === "record" && ctx.kind === "note" && ctx.id.endsWith(`-n${id}`)) {
            throw new Error("crash");
          }
          return seal(ctx, plaintext);
        });
        return () => failing.mockRestore();
      },
    });
  });

describeBackfillContract("SealedStore", withLegacy);
describeBackfillChanges("SealedStore", withLegacy);

describe("SealedStore: the record of changes and the keys", () => {
  it("outlives the keys: what a long writer recorded before they changed is still there for its one telling", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const sealer = new CountingSealer();
      const store = new SealedStore(state.storage, sealer);
      const kept = await store.notes.add("Ana likes tea", 1000, { outside: false, sourceOrigin: { kind: "link", key: "tea" } });
      expect(kept.sources).toHaveLength(1);
      sealer.lock();
      sealer.unlock();
      expect(store.notes.changes()).toEqual([{ id: 1, before: [], after: kept.sources?.map((ref) => ref.source), how: "target" }]);
      expect(store.notes.changes()).toEqual([]);
    });
  });
});

describe("SealedStore", () => {
  it("finds a thread's messages through a (thread, seq) index, makes it for a transcript made without one, and passes over waiting messages for the newest readable ones", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const keys = await keysFor(person, state.storage);
      const store = new SealedStore(state.storage, keys);
      const { sql } = state.storage;
      for (let n = 1; n <= 40; n++) {
        await store.transcript.admit(
          { from: "person", text: `Message ${n}`, clientMessageId: `msg-${n}`, ...(n % 4 === 0 ? { thread: "side-1" } : {}) },
          n * 1000,
        );
      }
      const using = (plan: string) => expect(plan).toMatch(/SEARCH transcript USING (COVERING )?INDEX transcript_by_thread/);
      for (const plan of Object.values(transcriptThreadPlans(sql))) {
        using(plan);
      }
      sql.exec("DROP INDEX transcript_by_thread");
      state.storage.kv.delete("schema.stamp");
      expect(transcriptThreadPlans(sql).newest).not.toContain("transcript_by_thread");
      const reopened = new SealedStore(state.storage, keys);
      using(transcriptThreadPlans(sql).newest);
      expect((await reopened.transcript.newest("side-1", 3)).messages.map((message) => message.seq)).toEqual([32, 36, 40]);
      expect((await reopened.transcript.newest(undefined, 2)).messages.map((message) => message.seq)).toEqual([38, 39]);
      // the newest 21 rows of a thread waiting for a key are passed over, not taken for a thread with nothing: older readable ones are found
      sql.exec("UPDATE transcript SET waiting = 1 WHERE thread = 'side-1' AND seq > 12");
      const passed = await reopened.transcript.newest("side-1", 5);
      expect(passed.held).toBe(true);
      expect(passed.messages.map((message) => message.seq)).toEqual([4, 8, 12]);
      // a thread whose every message waits is held, with nothing to read: not `gone`
      sql.exec("UPDATE transcript SET waiting = 1 WHERE thread = 'side-1'");
      expect(await reopened.transcript.newest("side-1", 5)).toEqual({ held: true, messages: [], moreBefore: false, moreAfter: false });
      expect((await reopened.transcript.newest("nowhere", 5)).held).toBe(false);
    });
  });

  it("forgets the words of the steer steps a message or a thread names, in every run it keeps, and none of the plaintext shows", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const store = new SealedStore(state.storage, await keysFor(person, state.storage));
      const step = (stepId: string, label: string, seq: number, thread?: string) => ({
        stepId,
        label,
        state: "done" as const,
        at: 5,
        kind: "steer" as const,
        mail: seq,
        seq,
        ...(thread === undefined ? {} : { thread }),
      });
      await store.runs.put({
        runId: "run1",
        kind: "working",
        status: "done",
        startedAt: 1,
        endedAt: 9,
        title: "A",
        steps: [step("a", "cs-aa11", 1), step("b", "cs-bb22", 2, "side-9")],
      });
      await store.runs.put({ runId: "run2", kind: "working", status: "running", startedAt: 2, title: "B", steps: [step("c", "cs-cc33", 3)] });
      await store.runs.scrubSteers({ seqs: [1] });
      await store.runs.scrubSteers({ thread: "side-9" });
      expect((await store.runs.get("run1"))?.steps?.map((read) => read.label)).toEqual(["Deleted message", "Deleted message"]);
      expect((await store.runs.get("run2"))?.steps?.map((read) => read.label)).toEqual(["cs-cc33"]);
      const stored = dump(state.storage);
      expect(stored).not.toContain("cs-aa11");
      expect(stored).not.toContain("cs-bb22");
    });
  });

  it("keeps nothing of the person's in the clear: every canary written through it is only in envelopes", async () => {
    const [message, reply, title, label, relay, note, checkpoint, reaction, site] = [
      "cm-3f9a",
      "cr-77b1",
      "ct-c04e",
      "cl-5d2a",
      "cy-e8f3",
      "cn-1b6c",
      "cc-a9d0",
      "cx-6e2b",
      "cs-2d7e.example",
    ] as const;
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const store = new SealedStore(state.storage, await keysFor(person, state.storage));
      await store.transcript.admit({ from: "person", text: `Remember ${message}`, clientMessageId: "msg-1" }, 1000);
      await store.transcript.commit({ from: "sylo", text: `Sure: ${reply}`, messageId: "m-1" }, 2000);
      await store.runs.put({ runId: "run1", kind: "working", status: "running", startedAt: 3000, title, label });
      await store.runs.put({ runId: "run2", kind: "working", status: "done", startedAt: 3100, endedAt: 3200, title: "Browse", browsed: true, sites: [site] });
      await store.mail.relay("run1", `Pass on ${relay}`, 4000);
      await store.notes.add(`Keep ${note}`, 5000, { outside: false });
      await store.checkpoints.put("front-turn", new TextEncoder().encode(checkpoint));
      await store.reactions.set({ seq: 2, at: 6000, from: "person", emoji: reaction });
      const stored = dump(state.storage);
      for (const canary of [message, reply, title, label, relay, note, checkpoint, reaction, site]) {
        expect(stored).not.toContain(canary);
      }
      // What it wrote reads back whole.
      expect((await store.transcript.latest(0, 10)).map((read) => recordedWords(read))).toEqual([`Remember ${message}`, `Sure: ${reply}`]);
      expect(await store.runs.get("run1")).toMatchObject({ title, label });
      expect(await store.runs.get("run2")).toMatchObject({ browsed: true, sites: [site] });
      expect(new TextDecoder().decode(await store.checkpoints.get("front-turn"))).toBe(checkpoint);
      expect(await store.reactions.latest(10)).toEqual([{ seq: 2, at: 6000, from: "person", emoji: reaction }]);
    });
  });

  it("leaves a browser task that won't open out of the list, and still lists the others", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const store = new SealedStore(state.storage, await keysFor(person, state.storage));
      const task = (runId: string, endedAt: number) =>
        store.runs.put({ runId, kind: "working", status: "done", startedAt: endedAt - 10, endedAt, title: runId, browsed: true, sites: ["a.example"] });
      await task("run-good-1", 1000);
      await task("run-broken", 2000);
      await task("run-unknown", 3000);
      await task("run-good-2", 4000);
      // one whose envelope no longer opens, one sealed for another version of its record
      state.storage.sql.exec("UPDATE runs SET sealed = X'00010203' WHERE run_id = 'run-broken'");
      state.storage.sql.exec("UPDATE runs SET version = 99 WHERE run_id = 'run-unknown'");
      expect((await store.runs.browserTasks(20)).map((run) => run.runId)).toEqual(["run-good-2", "run-good-1"]);
      // no key is still no answer, not an empty list
      const locked = new SealedStore(state.storage, await keysFor(person, state.storage, true));
      await expect(locked.runs.browserTasks(20)).rejects.toThrow(SealedStoreLocked);
    });
  });

  it("keeps what a helper found, the words and sites of its steps, its Sparks and its helpers sealed, and reads them back whole", async () => {
    const [summary, stepLabel, site, helper] = ["cs-5c19", "cp-84e2", "cq-2f7a", "ch-d601"] as const;
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const store = new SealedStore(state.storage, await keysFor(person, state.storage));
      const run = {
        runId: "run1",
        kind: "working",
        status: "done",
        startedAt: 3000,
        endedAt: 9000,
        title: "Finding flights",
        summary: `Found ${summary}.`,
        sparks: 4200,
        parentRunId: "run0",
        helpers: [helper],
        steps: [{ stepId: "s1", state: "done", label: `Reading ${stepLabel}`, at: 4000, kind: "read", site: `${site}.example.com` }],
      } as const;
      await store.runs.put(run);
      const stored = dump(state.storage);
      for (const canary of [summary, stepLabel, site, helper]) {
        expect(stored).not.toContain(canary);
      }
      // The sparks are a number in the same sealed payload: no column of the run table holds them.
      expect(holds(JSON.stringify(state.storage.sql.exec("SELECT run_id, kind, status, started_at, ended_at FROM runs").toArray()), "4200")).toBe(false);
      expect(await store.runs.get("run1")).toEqual(run);
    });
  });

  it("keeps reactions in its own storage only, sealed: none goes to the outbox, and none is kept without keys", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const keys = await keysFor(person, state.storage, true);
      const store = new SealedStore(state.storage, keys);
      await store.transcript.admit({ from: "person", text: "Hello", clientMessageId: "msg-1" }, 1000);
      await expect(store.reactions.set({ seq: 1, at: 2000, from: "person", emoji: "👍" })).rejects.toThrow(SealedStoreLocked);
      expect(state.storage.sql.exec("SELECT count(*) AS kept FROM reactions").one().kept).toBe(0);

      const frame = person.session(keys.activationKey);
      expect(await keys.openSession(bytes(frame.intent), bytes(frame.sealedKeys), async () => person.heads)).toMatchObject({ ok: true });
      store.sealWaiting();
      const queued = store.outbox.size();
      await store.reactions.set({ seq: 1, at: 3000, from: "person", emoji: "👍" });
      await store.reactions.set({ seq: 1, at: 4000, from: "person" });
      expect(store.outbox.size()).toBe(queued);
      expect(state.storage.sql.exec("SELECT version FROM reactions WHERE seq = 1").one().version).toBe(2);
      expect(await store.reactions.latest(10)).toEqual([{ seq: 1, at: 4000, from: "person" }]);
    });
  });

  it("leaves out a reaction whose sealed payload names another message", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const store = new SealedStore(state.storage, await keysFor(person, state.storage));
      await store.transcript.admit({ from: "person", text: "One", clientMessageId: "msg-1" }, 1000);
      await store.transcript.admit({ from: "person", text: "Two", clientMessageId: "msg-2" }, 2000);
      await store.reactions.set({ seq: 1, at: 3000, from: "person", emoji: "👍" });
      await store.reactions.set({ seq: 2, at: 4000, from: "person", emoji: "❤️" });
      // Message 1's sealed reaction, moved onto message 2's row: it opens under its own record, and says it is message 1's.
      const moved = state.storage.sql.exec("SELECT record, version, sealed FROM reactions WHERE seq = 1").one();
      state.storage.sql.exec("DELETE FROM reactions WHERE seq = 1");
      state.storage.sql.exec("UPDATE reactions SET record = ?, version = ?, sealed = ? WHERE seq = 2", moved.record, moved.version, moved.sealed);
      expect(await store.reactions.latest(10)).toEqual([]);
    });
  });

  it("keeps your Sylo's own reaction as it keeps the person's: sealed, in a table of its own, never in the outbox, and not without keys", async () => {
    const [persons, own] = ["cx-2a9f", "cw-83d0"];
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const keys = await keysFor(person, state.storage, true);
      const store = new SealedStore(state.storage, keys);
      await store.transcript.admit({ from: "person", text: "Hello", clientMessageId: "msg-1" }, 1000);
      await expect(store.reactions.set({ seq: 1, at: 2000, from: "sylo", emoji: own })).rejects.toThrow(SealedStoreLocked);
      await expect(store.reactions.between(1, 1)).resolves.toEqual([]);
      expect(state.storage.sql.exec("SELECT count(*) AS kept FROM sylo_reactions").one().kept).toBe(0);

      const frame = person.session(keys.activationKey);
      expect(await keys.openSession(bytes(frame.intent), bytes(frame.sealedKeys), async () => person.heads)).toMatchObject({ ok: true });
      store.sealWaiting();
      const queued = store.outbox.size();
      await store.reactions.set({ seq: 1, at: 3000, from: "person", emoji: persons });
      await store.reactions.set({ seq: 1, at: 4000, from: "sylo", emoji: "👍" });
      await store.reactions.set({ seq: 1, at: 5000, from: "sylo", emoji: own });
      expect(store.outbox.size()).toBe(queued);
      const stored = dump(state.storage);
      expect(stored).not.toContain(persons);
      expect(stored).not.toContain(own);
      // One row each, under records of their own; your Sylo's second reaction is its record's second version, and the person's is untouched.
      const rows = (table: string) => state.storage.sql.exec(`SELECT seq, at, record, version FROM ${table}`).toArray();
      const storeId = String(state.storage.kv.get("storeId"));
      expect(rows("reactions")).toEqual([{ seq: 1, at: 3000, record: `${storeId}-r1`, version: 1 }]);
      expect(rows("sylo_reactions")).toEqual([{ seq: 1, at: 5000, record: `${storeId}-y1`, version: 2 }]);
      expect(await store.reactions.latest(10)).toEqual([
        { seq: 1, at: 3000, from: "person", emoji: persons },
        { seq: 1, at: 5000, from: "sylo", emoji: own },
      ]);
    });
    // Without keys again, as after a restart, neither is read.
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const opened = new SealedStore(state.storage, await keysFor(person, state.storage));
      await opened.transcript.admit({ from: "person", text: "Hello", clientMessageId: "msg-1" }, 1000);
      await opened.reactions.set({ seq: 1, at: 2000, from: "sylo", emoji: own });
      const locked = new SealedStore(state.storage, await keysFor(person, state.storage, true));
      await expect(locked.reactions.latest(10)).rejects.toThrow(SealedStoreLocked);
      await expect(locked.reactions.between(1, 1)).rejects.toThrow(SealedStoreLocked);
    });
  });

  it("reads the reactions sealed before your Sylo had its own as the person's, and keeps them through what comes after", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const keys = await keysFor(person, state.storage);
      const store = new SealedStore(state.storage, keys);
      await store.transcript.admit({ from: "person", text: "One", clientMessageId: "msg-1" }, 1000);
      await store.transcript.commit({ from: "sylo", text: "Two", messageId: "m-2" }, 2000);
      // Written as the store wrote them then, by hand: the row, the record's id, the context and the payload, with no word of whose it is.
      const storeId = String(state.storage.kv.get("storeId"));
      const before = (seq: number, at: number, version: number, payload: object): void => {
        const record = `${storeId}-r${seq}`;
        const sealed = keys.seal(
          { use: "record", scope: "conversation", kind: "reaction", id: record, version },
          new TextEncoder().encode(JSON.stringify(payload)),
        );
        state.storage.sql.exec("INSERT INTO reactions (seq, at, record, version, sealed) VALUES (?, ?, ?, ?, ?)", seq, at, record, version, sealed);
      };
      before(1, 3000, 1, { v: 1, seq: 1, emoji: "👍" });
      before(2, 4000, 3, { v: 1, seq: 2 });

      // A store opened on that storage, as after the deploy that brought your Sylo's own.
      const after = new SealedStore(state.storage, keys);
      const kept = [
        { seq: 1, at: 3000, from: "person", emoji: "👍" },
        { seq: 2, at: 4000, from: "person" },
      ];
      expect(await after.reactions.latest(10)).toEqual(kept);
      expect(await after.reactions.between(1, 2)).toEqual([kept[0]]);
      expect(state.storage.sql.exec("SELECT count(*) AS kept FROM sylo_reactions").one().kept).toBe(0);
      // Your Sylo's own beside them changes neither, and the person's next change is the same record's next version.
      await after.reactions.set({ seq: 1, at: 5000, from: "sylo", emoji: "❤️" });
      expect(await after.reactions.latest(10)).toEqual([kept[0], { seq: 1, at: 5000, from: "sylo", emoji: "❤️" }, kept[1]]);
      await after.reactions.set({ seq: 2, at: 6000, from: "person", emoji: "🎉" });
      expect(state.storage.sql.exec("SELECT record, version FROM reactions WHERE seq = 2").one()).toEqual({ record: `${storeId}-r2`, version: 4 });
      expect(await after.reactions.latest(10)).toEqual([
        kept[0],
        { seq: 1, at: 5000, from: "sylo", emoji: "❤️" },
        { seq: 2, at: 6000, from: "person", emoji: "🎉" },
      ]);
    });
  });

  it("never reads one author's sealed reaction as the other's, wherever its row is put", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const keys = await keysFor(person, state.storage);
      const store = new SealedStore(state.storage, keys);
      await store.transcript.admit({ from: "person", text: "One", clientMessageId: "msg-1" }, 1000);
      await store.transcript.admit({ from: "person", text: "Two", clientMessageId: "msg-2" }, 2000);
      await store.reactions.set({ seq: 1, at: 3000, from: "person", emoji: "👍" });
      await store.reactions.set({ seq: 2, at: 4000, from: "sylo", emoji: "❤️" });
      const { sql } = state.storage;
      // The person's row put among your Sylo's, and back: its envelope was sealed as the person's record, so it doesn't open as your Sylo's.
      sql.exec("INSERT INTO sylo_reactions SELECT * FROM reactions WHERE seq = 1");
      await expect(store.reactions.latest(10)).rejects.toThrow();
      await expect(store.reactions.between(1, 1)).rejects.toThrow();
      sql.exec("DELETE FROM sylo_reactions WHERE seq = 1");
      // Your Sylo's row put among the person's: the same.
      sql.exec("INSERT INTO reactions SELECT * FROM sylo_reactions WHERE seq = 2");
      await expect(store.reactions.latest(10)).rejects.toThrow();
      sql.exec("DELETE FROM reactions WHERE seq = 2");
      expect(await store.reactions.latest(10)).toEqual([
        { seq: 1, at: 3000, from: "person", emoji: "👍" },
        { seq: 2, at: 4000, from: "sylo", emoji: "❤️" },
      ]);

      // Sealed under the right record but saying another author, or none: left out, as one naming another message is.
      const storeId = String(state.storage.kv.get("storeId"));
      const reseal = (table: string, kind: string, record: string, seq: number, payload: object): void => {
        const sealed = keys.seal({ use: "record", scope: "conversation", kind, id: record, version: 9 }, new TextEncoder().encode(JSON.stringify(payload)));
        sql.exec(`UPDATE ${table} SET version = 9, sealed = ? WHERE seq = ?`, sealed, seq);
      };
      reseal("sylo_reactions", "sylo-reaction", `${storeId}-y2`, 2, { v: 1, seq: 2, emoji: "❤️" });
      reseal("reactions", "reaction", `${storeId}-r1`, 1, { v: 1, seq: 1, from: "sylo", emoji: "👍" });
      expect(await store.reactions.latest(10)).toEqual([]);
      expect(await store.reactions.between(1, 2)).toEqual([]);
    });
  });

  it("leaves no row of either author's reactions once their thread is erased", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const store = new SealedStore(state.storage, await keysFor(person, state.storage));
      await store.transcript.admit({ from: "person", text: "Aside", clientMessageId: "msg-1", thread: "side-1" }, 1000);
      await store.transcript.commit({ from: "sylo", text: "Yes?", messageId: "m-2", thread: "side-1" }, 2000);
      await store.reactions.set({ seq: 1, at: 3000, from: "sylo", emoji: "❤️" });
      await store.reactions.set({ seq: 1, at: 3500, from: "person", emoji: "👍" });
      await store.reactions.set({ seq: 2, at: 4000, from: "person", emoji: "👍" });
      await store.transcript.erase("side-1", 5000);
      for (const table of ["reactions", "sylo_reactions"]) {
        expect(state.storage.sql.exec(`SELECT count(*) AS kept FROM ${table}`).one().kept).toBe(0);
      }
      expect(await store.reactions.latest(10)).toEqual([]);
    });
  });

  it("lets your Sylo's reaction go with its message's row, so code from before them still erases a thread whole and leaves none behind", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const store = new SealedStore(state.storage, await keysFor(person, state.storage));
      await store.transcript.admit({ from: "person", text: "Aside", clientMessageId: "msg-1", thread: "side-1" }, 1000);
      await store.transcript.admit({ from: "person", text: "Here", clientMessageId: "msg-2" }, 2000);
      await store.reactions.set({ seq: 1, at: 3000, from: "sylo", emoji: "❤️" });
      await store.reactions.set({ seq: 1, at: 3500, from: "person", emoji: "👍" });
      await store.reactions.set({ seq: 2, at: 4000, from: "sylo", emoji: "🎉" });
      const { sql } = state.storage;
      // What the store ran for each message of an erased thread before your Sylo had reactions, in its order: it names no table of theirs.
      state.storage.transactionSync(() => {
        for (const table of ["run_mail", "queue", "reactions", "transcript"]) {
          sql.exec(`DELETE FROM ${table} WHERE seq = 1`);
        }
      });
      const seqs = (table: string) =>
        sql
          .exec(`SELECT seq FROM ${table} ORDER BY seq`)
          .toArray()
          .map((row) => row.seq);
      expect(["transcript", "reactions", "sylo_reactions"].map(seqs)).toEqual([[2], [], [2]]);
      // The edge rolled forward again reads what is left, and nothing of the erased message.
      expect(await new SealedStore(state.storage, await keysFor(person, state.storage)).reactions.latest(10)).toEqual([
        { seq: 2, at: 4000, from: "sylo", emoji: "🎉" },
      ]);
    });
  });

  it("keeps side threads' titles, pins and archives sealed in its own storage only: none in the clear or the outbox, none without keys", async () => {
    const title = "ct-8a5f";
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const keys = await keysFor(person, state.storage, true);
      const store = new SealedStore(state.storage, keys);
      await expect(store.sideThreads.set({ thread: "side-1", at: 1000, title, pinned: true })).rejects.toThrow(SealedStoreLocked);
      expect(state.storage.sql.exec("SELECT count(*) AS kept FROM threads").one().kept).toBe(0);

      const frame = person.session(keys.activationKey);
      expect(await keys.openSession(bytes(frame.intent), bytes(frame.sealedKeys), async () => person.heads)).toMatchObject({ ok: true });
      await store.sideThreads.set({ thread: "side-1", at: 2000, title, pinned: true });
      await store.sideThreads.set({ thread: "side-1", at: 3000, archived: true });
      expect(store.outbox.size()).toBe(0);
      expect(state.storage.sql.exec("SELECT version FROM threads WHERE thread = 'side-1'").one().version).toBe(2);
      expect(dump(state.storage)).not.toContain(title);
      expect(await store.sideThreads.latest(10)).toEqual([{ thread: "side-1", at: 3000, title, pinned: true, archived: true }]);
    });
  });

  it("leaves out a side thread whose sealed payload names another thread", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const store = new SealedStore(state.storage, await keysFor(person, state.storage));
      await store.sideThreads.set({ thread: "side-1", at: 1000, title: "Lisbon weekend" });
      await store.sideThreads.set({ thread: "side-2", at: 2000, pinned: true });
      // Side thread 1's sealed record, moved onto side thread 2's row: it opens under its own record, and says it is side thread 1's.
      const moved = state.storage.sql.exec("SELECT record, version, sealed FROM threads WHERE thread = 'side-1'").one();
      state.storage.sql.exec("DELETE FROM threads WHERE thread = 'side-1'");
      state.storage.sql.exec("UPDATE threads SET record = ?, version = ?, sealed = ? WHERE thread = 'side-2'", moved.record, moved.version, moved.sealed);
      expect(await store.sideThreads.latest(10)).toEqual([]);
    });
  });

  it("merges facts only with keys: a locked store answers SealedStoreLocked and writes nothing", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const store = new SealedStore(state.storage, await keysFor(person, state.storage));
      const [one, two] = [
        await store.notes.add("Keeps replies short", 1000, { outside: false }),
        await store.notes.add("Wants short replies", 1100, { outside: false }),
      ];
      const plan = { shown: [one, two].map(({ id, version }) => ({ id, version })), same: [[one.id, two.id]], newer: [] };
      const locked = new SealedStore(state.storage, await keysFor(person, state.storage, true));
      await expect(locked.notes.merge(plan, 2000)).rejects.toThrow(SealedStoreLocked);
      expect((await store.notes.list({ limit: 10 })).filter((note) => note.faded === true)).toEqual([]);
      expect(await store.notes.merge(plan, 2100)).toEqual({ outcome: "done", archived: 1, combined: 0 });
    });
  });

  it("without keys stores the person's message sealed to the public key and refuses everything else, then seals it again once keys come", async () => {
    const canary = "cw-31c8";
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const keys = await keysFor(person, state.storage, true);
      const store = new SealedStore(state.storage, keys);
      const admitted = await store.transcript.admit({ from: "person", text: `Are you there? ${canary}`, clientMessageId: "msg-1" }, 1000);
      expect(admitted).toMatchObject({ created: true, message: { seq: 1, text: `Are you there? ${canary}` } });
      expect(state.storage.sql.exec("SELECT waiting FROM transcript").one().waiting).toBe(1);
      expect(dump(state.storage)).not.toContain(canary);
      // Its words wait sealed, and nothing can be read or written until a key comes.
      expect(await store.queue.pending()).toEqual([]);
      await expect(store.notes.add("Gate code", 2000, { outside: false })).rejects.toThrow(SealedStoreLocked);
      await expect(store.transcript.commit({ from: "sylo", text: "Yes", messageId: "m-1" }, 2000)).rejects.toThrow(SealedStoreLocked);
      expect(store.outbox.size()).toBe(0);
      // A repeat is answered with its seq and at while its words stay sealed.
      expect(await store.transcript.admit({ from: "person", text: "Are you there?", clientMessageId: "msg-1" }, 3000)).toMatchObject({
        created: false,
        message: { seq: 1, at: 1000 },
      });

      const frame = person.session(keys.activationKey);
      expect(await keys.openSession(bytes(frame.intent), bytes(frame.sealedKeys), async () => person.heads)).toMatchObject({ ok: true });
      expect(store.sealWaiting()).toBe(0);
      expect(state.storage.sql.exec("SELECT waiting FROM transcript").one().waiting).toBe(0);
      expect((await store.queue.pending()).map((message) => recordedWords(message))).toEqual([`Are you there? ${canary}`]);
      expectSentToBackend(store, `Are you there? ${canary}`);
      expect(dump(state.storage)).not.toContain(canary);
    });
  });

  it("seals again, under a new activation's keys, a message that waited across a restart", async () => {
    const canary = "cw-9e04";
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const before = await keysFor(person, state.storage, true);
      await new SealedStore(state.storage, before).transcript.admit({ from: "person", text: `Still there? ${canary}`, clientMessageId: "msg-1" }, 1000);
      // A restart: the activation and everything in memory go, and only the storage is left.
      before.destroy();
      const after = await keysFor(person, state.storage);
      const store = new SealedStore(state.storage, after);
      expect(store.sealWaiting()).toBe(0);
      expect((await store.transcript.latest(0, 10)).map((message) => recordedWords(message))).toEqual([`Still there? ${canary}`]);
      expect((await store.queue.pending()).map((message) => message.seq)).toEqual([1]);
      expectSentToBackend(store, `Still there? ${canary}`);
      expect(dump(state.storage)).not.toContain(canary);
    });
  });

  it("keeps a message waiting while the keys held don't open it, and leaves it out of what's read until they do", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const keys = await keysFor(person, state.storage, true);
      const store = new SealedStore(state.storage, keys);
      await store.transcript.admit({ from: "person", text: "Waiting words", clientMessageId: "msg-1" }, 1000);
      const coreOnly = person.session(keys.activationKey, { scopes: [{ scope: "core", epoch: 1 }] });
      expect(await keys.openSession(bytes(coreOnly.intent), bytes(coreOnly.sealedKeys), async () => person.heads)).toMatchObject({ ok: true });
      expect(store.sealWaiting()).toBe(1);
      expect(await store.transcript.latest(0, 10)).toEqual([]);
      expect(await store.transcript.admit({ from: "person", text: "Waiting words", clientMessageId: "msg-1" }, 2000)).toMatchObject({
        created: false,
        message: { seq: 1, at: 1000 },
      });
      const full = person.session(keys.activationKey);
      expect(await keys.openSession(bytes(full.intent), bytes(full.sealedKeys), async () => person.heads)).toMatchObject({ ok: true });
      expect(store.sealWaiting()).toBe(0);
      expect((await store.transcript.latest(0, 10)).map((message) => recordedWords(message))).toEqual(["Waiting words"]);
    });
  });

  it("queues the records the backend keeps, messages and notes, as envelopes a device of the account opens under the record's address", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const store = new SealedStore(state.storage, await keysFor(person, state.storage));
      await store.transcript.admit({ from: "person", text: "Hello", clientMessageId: "msg-1" }, 1000);
      await store.transcript.commit({ from: "sylo", text: "Hi there", messageId: "m-1" }, 2000);
      await store.notes.add("Dentist on Monday", 3000, { outside: false });
      await store.runs.put({ runId: "run1", kind: "working", status: "running", startedAt: 3000, title: "Checking" });
      await store.checkpoints.put("front-turn", new Uint8Array([1]));
      const changes = store.outbox.next(100, 4_194_304);
      expect(changes.map((change) => `${change.scope}/${change.kind}/${change.version}`)).toEqual([
        "conversation/message/1",
        "conversation/message/1",
        "core/source/1",
        "core/note/1",
      ]);
      const [first] = changes;
      if (first === undefined) {
        throw new Error("no change");
      }
      expect(first.record).toMatch(/^[A-Za-z0-9_-]{22}-1$/);
      const ctx = { use: "record", scope: first.scope, kind: first.kind, id: first.record, version: first.version };
      expect(JSON.parse(person.open(first.scope, ctx, first.envelope))).toMatchObject({ v: 1, seq: 1, from: "person", text: "Hello" });
      expect(() => person.open(first.scope, { ...ctx, version: 2 }, first.envelope)).toThrow(/wrong_context/);
    });
  });

  it("sends the outbox a changeset at a time, kept with its key until answered", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const store = new SealedStore(state.storage, await keysFor(person, state.storage));
      for (let index = 1; index <= 3; index++) {
        await store.notes.add(`Note ${index}`, index, { outside: false });
      }
      const first = store.outbox.next(2, 4_194_304);
      store.outbox.hold(
        "batch-1",
        new Uint8Array([1, 2]),
        first.map((change) => change.id),
      );
      expect(store.outbox.batch()).toEqual({ id: "batch-1", body: new Uint8Array([1, 2]), changes: first.map((change) => change.id) });
      // The three notes cite one source: it is the first change, and the notes follow it.
      expect(store.outbox.next(100, 4_194_304)).toHaveLength(2);
      store.outbox.settle("batch-1");
      expect(store.outbox.batch()).toBeUndefined();
      expect(store.outbox.size()).toBe(2);
    });
  });

  it("takes an erased thread's messages back from the backend: a put still waiting goes, a sent one gets its delete, and one in a changeset already made leaves it", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const store = new SealedStore(state.storage, await keysFor(person, state.storage));
      const side = { from: "person", thread: "side-1" } as const;
      await store.transcript.admit({ from: "person", text: "Main", clientMessageId: "c-1" }, 1000);
      await store.transcript.admit({ ...side, text: "Sent", clientMessageId: "c-2" }, 2000);
      const sent = store.outbox.next(2, 4_194_304);
      store.outbox.hold("batch-1", new Uint8Array([1]), [sent[0]?.id ?? 0, sent[1]?.id ?? 0]);
      store.outbox.settle("batch-1");
      await store.transcript.admit({ ...side, text: "In flight", clientMessageId: "c-3" }, 3000);
      const inFlight = store.outbox.next(1, 4_194_304);
      store.outbox.hold("batch-2", new Uint8Array([2]), [inFlight[0]?.id ?? 0]);
      await store.transcript.admit({ ...side, text: "Waiting", clientMessageId: "c-4" }, 4000);

      expect((await store.transcript.erase("side-1", 5000)).erasure).toEqual({ seq: 5, at: 5000, thread: "side-1" });
      // The one never sent has nothing to delete; the one in flight may have been taken, so its delete follows the changeset it was in.
      const changes = store.outbox.next(100, 4_194_304);
      expect(changes.map(({ op, kind, record, version, envelope }) => ({ op, kind, record, version, size: envelope.length }))).toEqual([
        { op: "delete", kind: "message", record: sent[1]?.record, version: 2, size: 0 },
        { op: "delete", kind: "message", record: inFlight[0]?.record, version: 2, size: 0 },
      ]);
      // The changeset already made keeps its key and loses the erased message: the erasure's own record is what it carries now.
      const batch = store.outbox.batch();
      expect(batch?.id).toBe("batch-2");
      const body = JSON.parse(new TextDecoder().decode(batch?.body)) as { id: string; changes: Record<string, unknown>[] };
      expect(body).toMatchObject({ id: "batch-2", changes: [{ op: "put", scope: "conversation", kind: "erasure", version: 1 }] });
      const [erasure] = body.changes;
      const ctx = { use: "record", scope: "conversation", kind: "erasure", id: String(erasure?.id), version: 1 };
      expect(String(erasure?.id)).toMatch(/-e5$/);
      expect(JSON.parse(person.open("conversation", ctx, bytes(String(erasure?.envelope))))).toMatchObject({ v: 1, seq: 5, at: 5000, thread: "side-1" });
    });
  });

  it("sends a changeset again without the deletes the backend found nothing to delete for, once the put they followed was dropped", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const store = new SealedStore(state.storage, await keysFor(person, state.storage));
      await store.transcript.admit({ from: "person", text: "Never kept", clientMessageId: "c-1", thread: "side-1" }, 1000);
      const sent: { op: string; kind: string }[][] = [];
      const answers = [
        { ok: false, status: 400, code: "invalid_request" },
        { ok: false, status: 409, code: "version_conflict", conflicts: [{ index: 1, version: 0 }] },
        { ok: true, body: {} },
      ] as const;
      const post = async (body: Uint8Array) => {
        sent.push((JSON.parse(new TextDecoder().decode(body)).changes ?? []).map(({ op, kind }: { op: string; kind: string }) => ({ op, kind })));
        return answers[sent.length - 1] ?? { ok: true, body: {} };
      };
      // A message's put is dropped by a refusal for good, as it always was: the backend never holds it.
      await sendOutbox(store.outbox, post);
      expect(store.outbox.size()).toBe(0);
      await store.transcript.erase("side-1", 2000);
      await sendOutbox(store.outbox, post);
      expect(sent).toEqual([
        [{ op: "put", kind: "message" }],
        [
          { op: "put", kind: "erasure" },
          { op: "delete", kind: "message" },
        ],
        [{ op: "put", kind: "erasure" }],
      ]);
      expect(store.outbox.size()).toBe(0);
    });
  });

  it("tells what a send left: held on a refusal that says try later, the changeset kept to send again byte for byte, drained once the backend takes it", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const store = new SealedStore(state.storage, await keysFor(person, state.storage));
      await store.transcript.admit({ from: "person", text: "While the backend is away", clientMessageId: "c-1" }, 1000);
      const posted: Uint8Array[] = [];
      const answers = [
        { ok: false, status: 0, code: "unreachable" },
        { ok: true, body: {} },
      ] as const;
      const post = async (body: Uint8Array) => {
        posted.push(body);
        return answers[posted.length - 1] ?? { ok: true, body: {} };
      };
      expect(await sendOutbox(store.outbox, post)).toBe("held");
      expect(store.outbox.size()).toBe(1);
      expect(store.outbox.batch()?.body).toEqual(posted[0]);
      expect(await sendOutbox(store.outbox, post)).toBe("drained");
      expect(posted).toHaveLength(2);
      expect(posted[1]).toEqual(posted[0]);
      expect(store.outbox.size()).toBe(0);
      expect(await sendOutbox(store.outbox, post)).toBe("drained");
      expect(posted).toHaveLength(2);
    });
  });

  it("says more waits once a call has sent as many changesets as it may", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const store = new SealedStore(state.storage, await keysFor(person, state.storage));
      // Each version of the one profile record goes in a changeset of its own.
      for (let at = 1; at <= 21; at++) {
        await store.profile.set({ name: `Pip ${at}`, character: "hedgehog", at });
      }
      let posts = 0;
      const post = async () => {
        posts += 1;
        return { ok: true, body: {} } as const;
      };
      expect(await sendOutbox(store.outbox, post)).toBe("more");
      expect(posts).toBe(20);
      expect(store.outbox.size()).toBe(1);
      expect(await sendOutbox(store.outbox, post)).toBe("drained");
      expect(posts).toBe(21);
    });
  });

  it("restores erasures the backend kept with the messages, and gives seqs on from the highest of them", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const store = new SealedStore(state.storage, await keysFor(person, state.storage));
      const message = { from: "person", text: "Kept", clientMessageId: "c-1", seq: 1, at: 1000 } as const;
      store.restore(
        "store-1",
        [{ value: message, record: "store-1-1", envelope: new Uint8Array([1]) }],
        [],
        [{ value: { seq: 7, at: 7000, thread: "side-1" }, record: "store-1-e7", envelope: new Uint8Array([2]) }],
      );
      expect(await store.transcript.erasures(0)).toEqual([{ seq: 7, at: 7000, thread: "side-1" }]);
      expect(await store.transcript.latestSeq()).toBe(7);
      expect((await store.transcript.admit({ from: "person", text: "Next", clientMessageId: "c-2" }, 8000)).message.seq).toBe(8);
      expect(store.outbox.next(100, 4_194_304).map((change) => change.record)).toEqual(["store-1-8"]);
    });
  });

  it("opens nothing with another account's keys, though they're held in the same isolate", async () => {
    const other = new TestPerson();
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const store = new SealedStore(state.storage, await keysFor(person, state.storage));
      await store.transcript.admit({ from: "person", text: "Mine alone", clientMessageId: "msg-1" }, 1000);
      const theirs = new SealedStore(state.storage, await keysFor(other, state.storage));
      await expect(theirs.transcript.latest(0, 10)).rejects.toThrow(/wrong_recipient/);
    });
  });
});

describe("SealedStore: the age of the store", () => {
  it("does not scan the notes for their oldest time once per note added or removed", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const counted = countingStorage(state.storage, "min(at)");
      await bulkRemoveScans(new SealedStore(counted.storage, await keysFor(person, state.storage)).notes, 60, counted.count);
    });
  }, 60_000);
});

describe("SealedStore: a note kept with the person's name as a token", () => {
  const At = Date.UTC(2026, 10, 19, 12);

  it("reads as the name held now, with no write between a name, none and a rename, and keeps following it after an edit by code", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const store = new SealedStore(state.storage, await keysFor(person, state.storage));
      await store.profile.set({ name: "Juno", character: "hedgehog", at: At });
      const added = await store.notes.add("The person is vegetarian.", At, { by: "sylo", outside: false, stored: "{user} is vegetarian." });
      expect(added.text).toBe("The person is vegetarian.");
      const read = async (): Promise<string | undefined> => (await store.notes.list({ limit: 5 })).find((note) => note.id === added.id)?.text;
      expect(await read()).toBe("The person is vegetarian.");
      const versionBefore = (await store.notes.list({ limit: 1 }))[0]?.version;
      await store.profile.set({ name: "Juno", character: "hedgehog", personName: "Mira", at: At + 1 });
      expect(await read()).toBe("Mira is vegetarian.");
      await store.profile.set({ name: "Juno", character: "hedgehog", personName: "Mira K", at: At + 2 });
      expect(await read()).toBe("Mira K is vegetarian.");
      // a rename is no write to the note
      expect((await store.notes.list({ limit: 1 }))[0]?.version).toBe(versionBefore);
      // a correction in words by code keeps the token, so the next rename still reaches it
      const edited = await store.notes.edit(added.id, versionBefore ?? 1, { text: "Mira K is vegetarian and eats fish." }, At + 3, "sylo");
      expect(edited.outcome).toBe("done");
      await store.profile.set({ name: "Juno", character: "hedgehog", personName: "Ana", at: At + 4 });
      expect(await read()).toBe("Ana is vegetarian and eats fish.");
      // the person's own edit comes back as plain words and stays as they wrote it
      const mine = (await store.notes.list({ limit: 1 }))[0];
      await store.notes.edit(added.id, mine?.version ?? 1, { text: "Ana is a vegetarian." }, At + 5, "you");
      await store.profile.set({ name: "Juno", character: "hedgehog", personName: "Zed", at: At + 6 });
      expect(await read()).toBe("Ana is a vegetarian.");
    });
  });

  it("keeps code's own correction in token form when it names it, so a person's own edit by 'you' is the only plain one", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const store = new SealedStore(state.storage, await keysFor(person, state.storage));
      await store.profile.set({ name: "Juno", character: "hedgehog", personName: "Mira", at: At });
      const added = await store.notes.add("Mira's locker is A4.", At, { by: "sylo", outside: false, stored: "{user}'s locker is A4." });
      await store.notes.edit(added.id, 1, { text: "Mira's locker is B12.", stored: "{user}'s locker is B12." }, At + 1, "you");
      await store.profile.set({ name: "Juno", character: "hedgehog", personName: "Zed", at: At + 2 });
      expect((await store.notes.list({ limit: 1 }))[0]?.text).toBe("Zed's locker is B12.");
    });
  });

  it("keeps a token only for words that read back as the ones given, and a plain note is never read for tokens", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const store = new SealedStore(state.storage, await keysFor(person, state.storage));
      await store.profile.set({ name: "Juno", character: "hedgehog", personName: "Mira", at: At });
      const other = await store.notes.add("Ana is vegetarian.", At, { by: "sylo", outside: false, stored: "{user} is vegetarian." });
      const literal = await store.notes.add("The tag {user} is a placeholder.", At, { by: "sylo", outside: false });
      await store.profile.set({ name: "Juno", character: "hedgehog", personName: "Zed", at: At + 1 });
      const live = await store.notes.list({ limit: 5 });
      expect(live.find((note) => note.id === other.id)?.text).toBe("Ana is vegetarian.");
      expect(live.find((note) => note.id === literal.id)?.text).toBe("The tag {user} is a placeholder.");
    });
  });

  // A note's words are read at one place, which expands the token; a seventh place that opens a note's payload must route through it (or read no words) and be counted here.
  it("opens a note's payload at six places only, and only one of them reads its words", () => {
    expect(storeSource.match(/openJson\(noteContext\(/gu)).toHaveLength(6);
    expect(storeSource.match(/this\.#words\(payload,/gu)).toHaveLength(1);
  });
});

/** A sealer that fails every use, as keys that are not there: a place kept or dropped must never reach it. */
class UnusableSealer implements Sealer {
  readonly unlocked = false;
  seal(_ctx: RecordContext, _plaintext: Uint8Array): Uint8Array {
    throw new Error("the sealer was used");
  }
  sealToWait(_ctx: RecordContext, _plaintext: Uint8Array): Uint8Array {
    throw new Error("the sealer was used");
  }
  sealWaiting(_ctx: RecordContext, _envelope: Uint8Array): Resealed {
    throw new Error("the sealer was used");
  }
  open(_ctx: RecordContext, _envelope: Uint8Array): Uint8Array {
    throw new Error("the sealer was used");
  }
}

describe("SealedStore: a kept place in the chat", () => {
  const Words = "Reminder: take the pills rx-77a2";
  const sylo = (text: string, messageId: string) => ({ from: "sylo", text, messageId }) as const;
  const rowOf = (storage: DurableObjectStorage, messageId: string) =>
    storage.sql.exec("SELECT seq, at, waiting, length(sealed) AS size, thread, run_id FROM transcript WHERE message_id = ?", messageId).toArray()[0];

  it("is kept with no keys and no sealer, sends nothing, and is left out of every read and of sealing again", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const store = new SealedStore(state.storage, new UnusableSealer());
      expect(store.keepPlace("reminder-a-1000", 1000)).toBe(true);
      expect(rowOf(state.storage, "reminder-a-1000")).toMatchObject({ seq: 1, at: 1000, waiting: 1, size: 0, thread: null });
      // The same id again is the same place, not another row.
      expect(store.keepPlace("reminder-a-1000", 1000)).toBe(true);
      expect(state.storage.sql.exec("SELECT count(*) AS n FROM transcript").one().n).toBe(1);
      expect(store.outbox.size()).toBe(0);
      expect(await store.transcript.latest(0, 10)).toEqual([]);
      expect(await store.transcript.heads(0, 10)).toEqual([]);
      // Locked, sealing again passes it over without a call to the sealer and counts nothing waiting.
      expect(store.sealWaiting()).toBe(0);
      expect(rowOf(state.storage, "reminder-a-1000")).toMatchObject({ waiting: 1, size: 0 });
      // It is no message: the latest seq and what is kept leave it out, so a mark taken now is below the message that fills it.
      expect(await store.transcript.latestSeq()).toBe(0);
      expect(await store.transcript.exists([1])).toEqual(new Set());
    });
  });

  it("is passed over when keys come and the person's waiting messages are sealed again: it stays a place and nothing is sent for it", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const sealer = new CountingSealer();
      const store = new SealedStore(state.storage, sealer);
      sealer.lock();
      store.keepPlace("reminder-a-1000", 1000);
      await store.transcript.admit({ from: "person", text: "Are you there?", clientMessageId: "c-1" }, 2000);
      sealer.unlock();
      expect(store.sealWaiting()).toBe(0);
      expect(rowOf(state.storage, "reminder-a-1000")).toMatchObject({ waiting: 1, size: 0 });
      expect(store.outbox.next(100, 4_194_304)).toHaveLength(1);
    });
  });

  it("is not filled while locked: the commit throws, the place stays, and nothing is sent", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const sealer = new CountingSealer();
      const store = new SealedStore(state.storage, sealer);
      sealer.lock();
      store.keepPlace("reminder-a-1000", 1000);
      await expect(store.transcript.commit(sylo(Words, "reminder-a-1000"), 5000)).rejects.toThrow(SealedStoreLocked);
      expect(rowOf(state.storage, "reminder-a-1000")).toMatchObject({ seq: 1, at: 1000, waiting: 1, size: 0 });
      expect(store.outbox.size()).toBe(0);
    });
  });

  it("is filled where it is once keys come: the same seq and time, one change for the backend, the words sealed", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const sealer = new CountingSealer();
      const store = new SealedStore(state.storage, sealer);
      sealer.lock();
      store.keepPlace("reminder-a-1000", 1000);
      sealer.unlock();
      const filled = await store.transcript.commit(sylo(Words, "reminder-a-1000"), 900_000);
      expect(filled).toMatchObject({ created: true, message: { seq: 1, at: 1000, text: Words } });
      expect(rowOf(state.storage, "reminder-a-1000")).toMatchObject({ seq: 1, at: 1000, waiting: 0 });
      expect(rowOf(state.storage, "reminder-a-1000")?.size).toBeGreaterThan(0);
      expect(store.outbox.next(100, 4_194_304).map((change) => change.record)).toHaveLength(1);
      expect((await store.transcript.latest(0, 10)).map((message) => recordedWords(message))).toEqual([Words]);
      // Said again, it is the message already there.
      expect(await store.transcript.commit(sylo(Words, "reminder-a-1000"), 900_001)).toMatchObject({ created: false, message: { seq: 1, at: 1000 } });
      expect(store.outbox.next(100, 4_194_304)).toHaveLength(1);
    });
  });

  it("is let go and the message appended when a message or an erasure sits above it", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const store = new SealedStore(state.storage, new CountingSealer());
      // A message the thread took meanwhile.
      store.keepPlace("reminder-a-1000", 1000);
      await store.transcript.commit(sylo("Hello", "m-1"), 2000);
      const appended = await store.transcript.commit(sylo(Words, "reminder-a-1000"), 3000);
      expect(appended).toMatchObject({ created: true, message: { seq: 3, at: 3000 } });
      expect(state.storage.sql.exec("SELECT count(*) AS n FROM transcript WHERE message_id = 'reminder-a-1000'").one().n).toBe(1);
      expect(state.storage.sql.exec("SELECT count(*) AS n FROM transcript WHERE waiting = 1").one().n).toBe(0);
      // An erasure above a place, stored or unread.
      store.keepPlace("reminder-b-4000", 4000);
      state.storage.sql.exec("INSERT INTO erasures (seq, at, thread, record) VALUES (?, ?, ?, ?)", 90, 4500, "side-1", "e90-side-1");
      const second = await store.transcript.commit(sylo("Second", "reminder-b-4000"), 5000);
      expect(second).toMatchObject({ created: true, message: { seq: 91, at: 5000 } });
      store.keepPlace("reminder-c-6000", 6000);
      state.storage.kv.put("erasuresUnread", [{ record: "x-e200", seq: 200 }]);
      store.keepPlace("reminder-d-7000", 7000);
      // The unread erasure is above the first place, which is let go though only a place is above it otherwise; the second took a seq after it.
      expect(rowOf(state.storage, "reminder-c-6000")).toMatchObject({ seq: 92 });
      expect(rowOf(state.storage, "reminder-d-7000")).toMatchObject({ seq: 201 });
      expect(await store.transcript.commit(sylo("Third", "reminder-c-6000"), 8000)).toMatchObject({ message: { seq: 202, at: 8000 } });
      store.keepPlace("reminder-e-9000", 9000);
      expect(await store.transcript.commit(sylo("Fourth", "reminder-e-9000"), 9500)).toMatchObject({ message: { seq: 203, at: 9000 } });
    });
  });

  it("is no message to delete or react to: either answers as for a seq that holds none, and the place stays to be filled", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const store = new SealedStore(state.storage, new CountingSealer());
      await store.transcript.commit(sylo("Hello", "m-1"), 500);
      store.keepPlace("reminder-a-1000", 1000);
      expect(await store.transcript.deleteMessage(2, 2000)).toBeUndefined();
      expect(await store.transcript.deleteMessage(9, 2000)).toBeUndefined();
      expect(await store.reactions.set({ seq: 2, at: 2000, from: "person", emoji: "👍" })).toBeUndefined();
      expect(await store.reactions.set({ seq: 9, at: 2000, from: "person", emoji: "👍" })).toBeUndefined();
      expect(state.storage.sql.exec("SELECT count(*) AS n FROM erasures").one().n).toBe(0);
      expect(state.storage.sql.exec("SELECT count(*) AS n FROM reactions").one().n).toBe(0);
      expect(rowOf(state.storage, "reminder-a-1000")).toMatchObject({ seq: 2, waiting: 1, size: 0 });
      expect(await store.transcript.commit(sylo(Words, "reminder-a-1000"), 3000)).toMatchObject({ message: { seq: 2, at: 1000 } });
    });
  });

  it("takes the reactions kept on its seq when it is let go, whichever way, so a seq given again starts bare", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const store = new SealedStore(state.storage, new CountingSealer());
      const reactOn = (seq: number) => {
        state.storage.sql.exec("INSERT INTO reactions (seq, at, record, version, sealed) VALUES (?, 1, ?, 1, x'00')", seq, `r${seq}`);
        state.storage.sql.exec("INSERT INTO sylo_reactions (seq, at, record, version, sealed) VALUES (?, 1, ?, 1, x'00')", seq, `y${seq}`);
      };
      const kept = () => state.storage.sql.exec("SELECT (SELECT count(*) FROM reactions) + (SELECT count(*) FROM sylo_reactions) AS n").one().n;
      store.keepPlace("reminder-a-1000", 1000);
      reactOn(1);
      store.dropPlace("reminder-a-1000");
      expect(kept()).toBe(0);
      store.keepPlace("reminder-b-2000", 2000);
      reactOn(1);
      store.dropPlaces();
      expect(kept()).toBe(0);
      store.keepPlace("reminder-c-3000", 3000);
      reactOn(1);
      await store.transcript.commit(sylo("Hello", "m-1"), 3500);
      // Let go by its own message, which is appended below nothing it reacted to.
      expect(await store.transcript.commit(sylo(Words, "reminder-c-3000"), 4000)).toMatchObject({ message: { seq: 3 } });
      expect(kept()).toBe(0);
    });
  });

  it("keeps two places in order, fills both in place, and lets go of one or all on request", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const store = new SealedStore(state.storage, new CountingSealer());
      store.keepPlace("reminder-a-1000", 1000);
      store.keepPlace("reminder-b-2000", 2000);
      // A place with a place above it stands; the first filled leaves the second at the end of the thread still.
      expect(await store.transcript.commit(sylo("One", "reminder-a-1000"), 9000)).toMatchObject({ message: { seq: 1, at: 1000 } });
      expect(await store.transcript.commit(sylo("Two", "reminder-b-2000"), 9000)).toMatchObject({ message: { seq: 2, at: 2000 } });
      expect((await store.transcript.latest(0, 10)).map((message) => message.seq)).toEqual([1, 2]);
      store.keepPlace("reminder-c-3000", 3000);
      store.keepPlace("reminder-d-4000", 4000);
      store.dropPlace("reminder-c-3000");
      expect(rowOf(state.storage, "reminder-c-3000")).toBeUndefined();
      expect(rowOf(state.storage, "reminder-d-4000")).toBeDefined();
      store.dropPlaces();
      expect(state.storage.sql.exec("SELECT count(*) AS n FROM transcript").one().n).toBe(2);
      // A message that is not a place is never taken by a drop, and its id is not kept as a place.
      store.dropPlace("reminder-a-1000");
      expect(rowOf(state.storage, "reminder-a-1000")).toMatchObject({ waiting: 0 });
      expect(store.keepPlace("reminder-a-1000", 1000)).toBe(false);
    });
  });

  it("leaves a place nothing in the clear: only ids, times and an empty envelope, whatever the words", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const store = new SealedStore(state.storage, new UnusableSealer());
      store.keepPlace("reminder-a-1000", 1000);
      expect(dump(state.storage)).not.toContain("rx-77a2");
      expect(state.storage.sql.exec("SELECT author, record, run_id, card_id, client_message_id FROM transcript").one()).toMatchObject({
        author: "sylo",
        record: expect.stringMatching(/-1$/u),
        run_id: null,
      });
    });
  });
});
