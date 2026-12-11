// What an opening reads of a large object's storage: the statements a session's open and the object's construction run read a few rows, not the table, as the
// rows the platform bills (`sql-rows.ts`) show on a transcript, a record and a runs table of hundreds of rows.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { RECORD_LIMIT, Recorder, TRIM_EVERY } from "./recorder.ts";
import { SealedStore } from "./sealed-store.ts";
import { SqlRows } from "./sql-rows.ts";
import { syloStub } from "./sylo.ts";
import { SyloKeys } from "./sylo-keys.ts";
import { TestPerson } from "./test-backend.ts";

const person = new TestPerson();
const HELD = 600;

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

function object<T>(use: (storage: DurableObjectStorage) => Promise<T>): Promise<T> {
  return runInDurableObject(syloStub(env, `${encodeBase64url(crypto.getRandomValues(new Uint8Array(32)))}.main`), async (_instance, state) =>
    use(state.storage),
  );
}

/** The rows `work` reads, by the platform's count. */
async function rowsRead(storage: DurableObjectStorage, work: () => unknown): Promise<number> {
  const rows = new SqlRows();
  rows.install(storage.sql);
  await work();
  const read = rows.drain();
  return read.total;
}

function plan(storage: DurableObjectStorage, query: string, ...bindings: (string | number)[]): string {
  return storage.sql
    .exec(`EXPLAIN QUERY PLAN ${query}`, ...bindings)
    .toArray()
    .map((row) => String(row.detail))
    .join(" | ");
}

describe("what an opening reads of a large object", () => {
  it("gives the next number from the ends of the transcript and the erasures, not a walk of both", async () => {
    await object(async (storage) => {
      const store = new SealedStore(storage, await keysFor(storage));
      for (let n = 1; n <= HELD; n += 1) {
        storage.sql.exec(
          "INSERT INTO transcript (seq, at, author, record, sealed, waiting) VALUES (?, ?, 'sylo', ?, x'00', 0)",
          n,
          1_000_000 + n * 1000,
          `r${n}`,
        );
      }
      const commit = await rowsRead(storage, () => store.transcript.commit({ from: "sylo", text: "next", messageId: "m-next" }, 2_000_000));
      expect(commit).toBeLessThan(HELD / 4);
    });
  });

  it("reads the waiting messages, the window by time and the ended runs by index", async () => {
    await object(async (storage) => {
      const store = new SealedStore(storage, await keysFor(storage));
      for (let n = 1; n <= HELD; n += 1) {
        storage.sql.exec(
          "INSERT INTO transcript (seq, at, author, record, sealed, waiting) VALUES (?, ?, 'sylo', ?, x'00', 0)",
          n,
          1_000_000 + n * 1000,
          `r${n}`,
        );
        storage.sql.exec(
          "INSERT INTO runs (run_id, kind, status, started_at, ended_at, version, sealed) VALUES (?, 'working', 'done', ?, ?, 1, x'00')",
          `run${n}`,
          n,
          n + 1,
        );
      }
      expect(await rowsRead(storage, () => store.sealWaiting())).toBeLessThan(HELD / 10);
      expect(await rowsRead(storage, () => store.transcript.between(1_000_000 + 300 * 1000, 1_000_000 + 305 * 1000, 50))).toBeLessThan(HELD / 10);
      expect(await rowsRead(storage, () => store.runs.endedBetween(300, 305))).toBeLessThan(HELD / 10);
      expect(await rowsRead(storage, () => store.runs.ended(5))).toBeLessThan(HELD / 10);
    });
  });

  it("finds an item by what it rests on without walking every item", async () => {
    await object(async (storage) => {
      new SealedStore(storage, await keysFor(storage));
      const held = (query: string, ...bindings: (string | number)[]) => plan(storage, query, ...bindings);
      const message = held(
        "SELECT seq FROM journal_items WHERE (scope IN ('unit', 'task') AND thread IS ? AND lo <= ? AND hi >= ?) OR (scope = 'day' AND from_at <= ? AND to_at >= ?) OR (scope IS NULL AND at >= ? AND at <= ?)",
        "t",
        5,
        5,
        5,
        5,
        1,
        9,
      );
      expect(message).not.toMatch(/SCAN journal_items/);
      expect(held("SELECT thread FROM threads ORDER BY at DESC LIMIT 5")).toMatch(/USING INDEX threads_by_at/);
    });
  });

  it("trims the diagnostic record by age at construction, and by count from the entries written; a construction reads no more than a handful of rows", async () => {
    await object(async (storage) => {
      const { sql } = storage;
      new Recorder(storage);
      for (let n = 0; n < 2500; n += 1) {
        sql.exec("INSERT INTO diagnostics (at, event, fields) VALUES (?, 'box.signin', '{}')", Date.now());
      }
      for (let n = 0; n < RECORD_LIMIT + 20; n += 1) {
        sql.exec("INSERT INTO diagnostics (at, event, fields) VALUES (?, 'turn.done', '{}')", Date.now());
      }
      expect(await rowsRead(storage, () => new Recorder(storage))).toBeLessThan(RECORD_LIMIT / 4);
      const recorder = new Recorder(storage);
      const record = () => {
        for (let n = 0; n < TRIM_EVERY; n += 1) {
          recorder.record("rekey.sent", {});
        }
      };
      record();
      // The next hundred, trimmed again: the sign-in class (2,500 rows here) is not walked, as none was written.
      expect(await rowsRead(storage, record)).toBeLessThan(5 * RECORD_LIMIT);
      expect(Number(sql.exec("SELECT count(*) AS n FROM diagnostics WHERE event <> 'box.signin'").one().n)).toBe(RECORD_LIMIT);
    });
  });

  it("leaves a relay's line for every frame out of the record a person reads", async () => {
    await object(async (storage) => {
      const recorder = new Recorder(storage);
      for (let n = 0; n < 3 * TRIM_EVERY; n += 1) {
        recorder.record("remote.stream.blocks", { blocks: 1 });
        recorder.record("remote.stream.part", { bytes: 1 });
      }
      recorder.record("rekey.sent", {});
      expect(Number(storage.sql.exec("SELECT count(*) AS n FROM diagnostics").one().n)).toBe(1);
    });
  });
});
