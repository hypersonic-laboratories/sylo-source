// The person's journal in the sealed store, in workerd, with a real crypto core and a backend that checks every changeset as the real one
// does: sealed under `core` in this object's storage and nowhere else, written without keys and read only with them, bound to its own row,
// taken with an erased thread or by retention at the backend as well, and read back whole from a backend after a storage is lost.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { BackendClient } from "./backend.ts";
import { History } from "./history.ts";
import { sendOutbox } from "./outbox.ts";
import { SEALED_TABLES, SealedStore, SealedStoreLocked } from "./sealed-store.ts";
import { coreSigner } from "./service-key.ts";
import { syloStub } from "./sylo.ts";
import { type BackendAnswer, SyloBackend } from "./sylo-backend.ts";
import { type LiveIntent, SyloKeys } from "./sylo-keys.ts";
import { TEST_BACKEND_URL, TEST_SERVICE_KEY_NAME, TestBackend, TestPerson } from "./test-backend.ts";

const person = new TestPerson();
const DAY = "2026-10-16";
const at = (minute: number) => Date.UTC(2026, 9, 16, 9, minute);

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

/** Keys on `storage`: a session's, opened, unless `locked`. */
async function keysOn(storage: DurableObjectStorage, locked = false): Promise<{ readonly keys: SyloKeys; readonly session: LiveIntent | undefined }> {
  const keys = new SyloKeys(cryptoModule, "local", person.account, storage);
  if (locked) {
    await keys.loadChain(async () => person.heads);
    return { keys, session: undefined };
  }
  return { keys, session: await openSession(keys) };
}

async function openSession(keys: SyloKeys): Promise<LiveIntent> {
  const frame = person.session(keys.activationKey);
  const opened = await keys.openSession(bytes(frame.intent), bytes(frame.sealedKeys), async () => person.heads);
  if (!opened.ok) {
    throw new Error(`the session was refused: ${opened.code}`);
  }
  return opened.intent;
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

function entry(minute: number, extra: Record<string, unknown> = {}) {
  return { at: at(minute), day: DAY, kind: "task.finished" as const, ref: { run: `run-${minute}` }, p: { title: `Task ${minute}` }, ...extra };
}

/** What a device of the person's opens a core record to, under the address and version it has; undefined when it doesn't open. */
function openedAs(kind: string, record: string, version: number, envelope: Uint8Array): Record<string, unknown> | undefined {
  try {
    return JSON.parse(person.open("core", { use: "record", scope: "core", kind, id: record, version }, envelope)) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

interface World {
  readonly storage: DurableObjectStorage;
  readonly store: SealedStore;
  readonly keys: SyloKeys;
  readonly session: LiveIntent;
  readonly reach: SyloBackend;
  readonly logged: string[];
  /** What the next changesets are answered, in order, in the backend's place: it never sees those. */
  readonly script: BackendAnswer<unknown>[];
  /** Sends the outbox until it is empty, a few times at most. */
  drain(): Promise<void>;
}

async function inWorld(backend: TestBackend, use: (world: World) => Promise<void>): Promise<void> {
  await runInDurableObject(anyStorage(), async (_instance, state) => {
    const { keys, session } = await keysOn(state.storage);
    if (session === undefined) {
      throw new Error("no session");
    }
    const signer = coreSigner(cryptoModule, { environment: "local", name: TEST_SERVICE_KEY_NAME, seed: new Uint8Array(32).fill(7) });
    const client = new BackendClient({
      url: TEST_BACKEND_URL,
      account: encodeBase64url(person.account),
      signer,
      fetch: (input, init) => backend.handle(new Request(input, init)),
    });
    const reach = new SyloBackend(client, keys);
    expect(await reach.register(session)).toMatchObject({ ok: true });
    const logged: string[] = [];
    const store = new SealedStore(state.storage, keys, (event) => void logged.push(event));
    const script: BackendAnswer<unknown>[] = [];
    const drain = async () => {
      for (let tries = 0; tries < 12; tries++) {
        if ((await sendOutbox(store.outbox, async (body) => script.shift() ?? (await reach.changeset(session, body)))) === "drained") {
          return;
        }
      }
      throw new Error("the outbox did not drain");
    };
    await use({ storage: state.storage, store, keys, session, reach, logged, script, drain });
  });
}

/** The journal records the backend holds that are live, by record id: what a device would read. */
function liveAtBackend(backend: TestBackend, kind: "journal-entry" | "journal-day"): Record<string, Record<string, unknown> | undefined> {
  const held: Record<string, Record<string, unknown> | undefined> = {};
  for (const record of backend.recordsOf(person).filter((kept) => kept.kind === kind && kept.deleted !== true)) {
    const payload = openedAs(record.kind, record.id, record.version, record.envelope);
    held[kind === "journal-entry" ? record.id.replace(/^.*-(j\d+)$/, "$1") : String(payload?.day)] = payload;
  }
  return held;
}

describe("the journal, sealed", () => {
  it("keeps no word of an entry or a summary in the clear, only what the clear columns are for", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const { keys } = await keysOn(state.storage);
      const store = new SealedStore(state.storage, keys);
      await store.journal.append(entry(1, { p: { title: "Canary title ZQXK7W2M9P" }, ref: { run: "canary-run-ZQRK7W2M9P" } }));
      await store.journal.append(entry(2, { kind: "memory.recalled", p: { subject: "Canary subject ZQSK7W2M9P", n: 2 } }));
      await store.journal.setSummary({ day: DAY, summary: "Canary summary ZQYK7W2M9P.", at: at(5), through: 2 });
      const stored = dump(state.storage);
      // Canaries are ten characters: a three-letter one turned up by chance in a random record id or the ciphertext.
      for (const canary of ["ZQXK7W2M9P", "ZQRK7W2M9P", "ZQSK7W2M9P", "ZQYK7W2M9P", "task.finished", "memory.recalled"]) {
        expect(stored).not.toContain(canary);
      }
      // The clear columns are a number, a time, a day, a thread, whether it is notable, whether it waits, a record id and a version.
      const columns = state.storage.sql.exec("SELECT * FROM journal").columnNames;
      expect([...columns].sort()).toEqual(["at", "day", "notable", "record", "sealed", "seq", "thread", "version", "waiting"]);
      expect((await store.journal.entries(DAY, undefined)).entries.map((one) => one.p)).toEqual([
        { subject: "Canary subject ZQSK7W2M9P", n: 2 },
        { title: "Canary title ZQXK7W2M9P" },
      ]);
      expect((await store.journal.summary(DAY))?.summary).toBe("Canary summary ZQYK7W2M9P.");
    });
  });

  it("pads each entry to 512 bytes and each summary to 1 KiB, so the length says little", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const { keys } = await keysOn(state.storage);
      const store = new SealedStore(state.storage, keys);
      await store.journal.append(entry(1, { p: { title: "a" } }));
      await store.journal.append(entry(2, { p: { title: "a much longer title that says a good deal more about the work than the first one did" } }));
      await store.journal.setSummary({ day: DAY, summary: "Short.", at: at(5), through: 2 });
      const lengths = state.storage.sql.exec("SELECT length(sealed) AS size FROM journal ORDER BY seq").toArray();
      expect(lengths[0]?.size).toBe(lengths[1]?.size);
      const entrySize = Number(lengths[0]?.size);
      // The words are padded to a multiple of 512 bytes (the envelope adds a fixed overhead): both fit one step, so both are the same size.
      const overhead = entrySize - 512;
      expect(overhead).toBeGreaterThan(0);
      expect(overhead).toBeLessThan(512);
      const summarySize = Number(state.storage.sql.exec("SELECT length(sealed) AS size FROM journal_days").one().size);
      expect(Math.abs(summarySize - (1024 + overhead))).toBeLessThan(32);
    });
  });

  it("writes an entry without keys, readable only once they come, and then sends it to the backend", async () => {
    const backend = new TestBackend(person);
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const { keys } = await keysOn(state.storage, true);
      const store = new SealedStore(state.storage, keys);
      const written = await store.journal.append(entry(1, { p: { title: "Canary ZQWK7W2M9P" } }));
      expect(written).toMatchObject({ outcome: "written", waiting: true });
      expect(store.outbox.size()).toBe(0);
      expect(await store.journal.counts(DAY)).toMatchObject({ count: 1, notable: 1 });
      expect(dump(state.storage)).not.toContain("ZQWK7W2M9P");
      await expect(store.journal.entries(DAY, undefined)).rejects.toThrow(SealedStoreLocked);
      await expect(store.journal.notableEntries(DAY, 10)).rejects.toThrow(SealedStoreLocked);
      await expect(store.journal.setSummary({ day: DAY, summary: "No.", at: at(2), through: 1 })).rejects.toThrow(SealedStoreLocked);
      expect(state.storage.sql.exec("SELECT count(*) AS kept FROM journal_days").one().kept).toBe(0);

      const session = await openSession(keys);
      expect(store.sealWaiting()).toBe(0);
      expect(store.outbox.size()).toBe(1);
      expect((await store.journal.entries(DAY, undefined)).entries.map((one) => one.p)).toEqual([{ title: "Canary ZQWK7W2M9P" }]);
      const signer = coreSigner(cryptoModule, { environment: "local", name: TEST_SERVICE_KEY_NAME, seed: new Uint8Array(32).fill(7) });
      const client = new BackendClient({
        url: TEST_BACKEND_URL,
        account: encodeBase64url(person.account),
        signer,
        fetch: (input, init) => backend.handle(new Request(input, init)),
      });
      const reach = new SyloBackend(client, keys);
      expect(await reach.register(session)).toMatchObject({ ok: true });
      expect(await sendOutbox(store.outbox, (body) => reach.changeset(session, body))).toBe("drained");
      expect(liveAtBackend(backend, "journal-entry")).toEqual({
        j1: expect.objectContaining({ v: 1, kind: "task.finished", p: { title: "Canary ZQWK7W2M9P" } }),
      });
    });
  });

  it("sends each entry and summary to the backend sealed under core, bound to its record and version", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      await world.store.journal.append(entry(1));
      await world.store.journal.append(entry(2, { kind: "memory.recalled", p: { subject: "Maya" } }));
      await world.store.journal.setSummary({ day: DAY, summary: "I did a thing.", at: at(5), through: 2 });
      await world.store.journal.setSummary({ day: DAY, summary: "I did two things.", at: at(9), through: 2 });
      await world.drain();
      expect(Object.keys(liveAtBackend(backend, "journal-entry")).sort()).toEqual(["j1", "j2"]);
      expect(liveAtBackend(backend, "journal-day")).toEqual({ [DAY]: expect.objectContaining({ summary: "I did two things.", day: DAY }) });
      const records = backend.recordsOf(person).filter((kept) => kept.kind === "journal-entry");
      expect(records.every((kept) => kept.version === 1)).toBe(true);
      // An envelope doesn't open under another record's address.
      const [first, second] = records;
      if (first === undefined || second === undefined) {
        throw new Error("no records");
      }
      expect(openedAs("journal-entry", second.id, 1, first.envelope)).toBeUndefined();
      expect(openedAs("journal-day", first.id, 1, first.envelope)).toBeUndefined();
    });
  });

  it("passes over a row whose sealed entry is another's, and tells the log without a word of it", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const logged: string[] = [];
      const { keys } = await keysOn(state.storage);
      const store = new SealedStore(state.storage, keys, (event) => void logged.push(event));
      await store.journal.append(entry(1));
      await store.journal.append(entry(2));
      const moved = state.storage.sql.exec("SELECT sealed FROM journal WHERE seq = 1").one().sealed;
      state.storage.sql.exec("UPDATE journal SET sealed = ? WHERE seq = 2", moved);
      expect((await store.journal.entries(DAY, undefined)).entries.map((one) => one.id)).toEqual(["j1"]);
      expect(logged).toContain("journal.unread");
    });
  });

  it("takes a thread's entries with the thread, and deletes them at the backend", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      const { store } = world;
      await store.transcript.admit({ from: "person", text: "Hello", clientMessageId: "c-1", thread: "side-1" }, 500);
      await store.journal.append(entry(1, { thread: "side-1" }));
      await store.journal.append(entry(2));
      await world.drain();
      expect(Object.keys(liveAtBackend(backend, "journal-entry")).sort()).toEqual(["j1", "j2"]);
      await store.transcript.erase("side-1", 2000);
      expect((await store.journal.entries(DAY, undefined)).entries.map((one) => one.id)).toEqual(["j2"]);
      await world.drain();
      expect(Object.keys(liveAtBackend(backend, "journal-entry"))).toEqual(["j2"]);
      // A late entry of the erased thread writes nothing.
      expect((await store.journal.append(entry(3, { thread: "side-1" }))).outcome).toBe("full");
      expect(store.outbox.size()).toBe(0);
    });
  });

  it("deletes at the backend what retention lets go of, a summary with the last entry of its day", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      const { store } = world;
      const now = Date.UTC(2026, 9, 16, 12);
      const old = now - 401 * 86_400_000;
      const oldDay = new Date(old).toISOString().slice(0, 10);
      await store.journal.append(entry(1, { at: old, day: oldDay }));
      await store.journal.append(entry(2));
      await store.journal.setSummary({ day: oldDay, summary: "Long ago.", at: old, through: 1 });
      await store.journal.setSummary({ day: DAY, summary: "Today.", at: at(3), through: 2 });
      await world.drain();
      expect(await store.journal.prune(now)).toBe(1);
      await world.drain();
      expect(Object.keys(liveAtBackend(backend, "journal-entry"))).toEqual(["j2"]);
      expect(Object.keys(liveAtBackend(backend, "journal-day"))).toEqual([DAY]);
    });
  });

  it("reads the journal back whole from the backend after a storage is lost, without an erased thread's entries", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      const { store } = world;
      await store.transcript.admit({ from: "person", text: "Hello", clientMessageId: "c-1" }, 500);
      await store.transcript.admit({ from: "person", text: "Side", clientMessageId: "c-2", thread: "side-1" }, 600);
      await store.journal.append(entry(1));
      await store.journal.append(entry(2, { kind: "memory.recalled", p: { subject: "Maya" } }));
      await store.journal.append(entry(3, { thread: "side-1" }));
      await store.journal.setSummary({ day: DAY, summary: "I did things.", at: at(5), through: 3 });
      await world.drain();
    });
    await inWorld(backend, async (back) => {
      expect(await back.store.journal.isEmpty()).toBe(true);
      expect(await new History(back.store, back.keys, back.reach).restore(back.session)).toMatchObject({ ok: true, journal: 3 });
      const page = await back.store.journal.entries(DAY, undefined);
      expect(page.entries.map((one) => [one.id, one.kind])).toEqual([
        ["j3", "task.finished"],
        ["j2", "memory.recalled"],
        ["j1", "task.finished"],
      ]);
      expect(await back.store.journal.summary(DAY)).toMatchObject({ summary: "I did things.", through: 3 });
      // Writing on goes on from the highest number and doesn't collide with one that came back.
      const next = await back.store.journal.append(entry(6));
      expect(next).toMatchObject({ outcome: "written" });
      if (next.outcome === "written") {
        expect(Number(next.entry.id.slice(1))).toBeGreaterThan(3);
      }
    });
  });

  it("restores nothing of an entry of a thread an erasure took, and has its delete queued", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      const { store } = world;
      await store.transcript.admit({ from: "person", text: "Hello", clientMessageId: "c-1" }, 500);
      await store.transcript.admit({ from: "person", text: "Side", clientMessageId: "c-2", thread: "side-1" }, 600);
      await store.journal.append(entry(1));
      await store.journal.append(entry(3, { thread: "side-1" }));
      await world.drain();
      await store.transcript.erase("side-1", 2000);
      await world.drain();
    });
    // Put the entry back at the backend as if its delete had never arrived, then read the journal back.
    const entryRecord = backend.recordsOf(person).find((kept) => kept.kind === "journal-entry" && kept.id.endsWith("-j2"));
    expect(entryRecord?.deleted).toBe(true);
    await inWorld(backend, async (back) => {
      expect(await new History(back.store, back.keys, back.reach).restore(back.session)).toMatchObject({ ok: true });
      expect((await back.store.journal.entries(DAY, undefined)).entries.map((one) => one.id)).toEqual(["j1"]);
    });
  });

  it("keeps two people's journals apart: one's sealed entry doesn't open on another's row", async () => {
    let theirs: ArrayBuffer | undefined;
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const store = new SealedStore(state.storage, (await keysOn(state.storage)).keys);
      await store.journal.append(entry(1, { p: { title: "Mine ZQMK7W2M9P" } }));
      theirs = state.storage.sql.exec("SELECT sealed FROM journal").one().sealed as ArrayBuffer;
    });
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const store = new SealedStore(state.storage, (await keysOn(state.storage)).keys);
      expect(await store.journal.isEmpty()).toBe(true);
      await store.journal.append(entry(1, { p: { title: "Theirs" } }));
      state.storage.sql.exec("UPDATE journal SET sealed = ? WHERE seq = 1", theirs);
      expect((await store.journal.entries(DAY, undefined)).entries).toEqual([]);
      expect(dump(state.storage)).not.toContain("ZQMK7W2M9P");
    });
  });
  it("keeps keeping an erased thread's entry deletes at the backend after it refused them", async () => {
    for (const refusal of [
      { status: 409, code: "log_unavailable" },
      { status: 403, code: "quota_exceeded" },
      { status: 400, code: "wrong_epoch" },
      { status: 418, code: "a_code_no_spec_lists" },
    ] as const) {
      const backend = new TestBackend(person);
      await inWorld(backend, async (world) => {
        const { store } = world;
        await store.transcript.admit({ from: "person", text: "Hello", clientMessageId: "c-1", thread: "side-1" }, 500);
        await store.journal.append(entry(1, { thread: "side-1", p: { title: "Erased ZQEK7W2M9P" } }));
        await store.journal.append(entry(2));
        await world.drain();
        await store.transcript.erase("side-1", 2000);
        world.script.push({ ok: false, ...refusal });
        await world.drain();
        expect(Object.keys(liveAtBackend(backend, "journal-entry"))).toEqual(["j2"]);
      });
    }
  });

  it("keeps a day's summary right at the backend after a refusal or a version it didn't expect", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      const { store } = world;
      await store.journal.append(entry(1));
      await store.journal.setSummary({ day: DAY, summary: "I did a thing.", at: at(5), through: 1 });
      await world.drain();
      await store.journal.setSummary({ day: DAY, summary: "I did two things.", at: at(9), through: 1 });
      world.script.push({ ok: false, status: 403, code: "quota_exceeded" });
      await world.drain();
      expect(liveAtBackend(backend, "journal-day")[DAY]?.summary).toBe("I did two things.");
      // The backend moved on without this store: it holds the record at a later version than the store thinks.
      const [kept] = backend.recordsOf(person).filter((record) => record.kind === "journal-day");
      if (kept === undefined) {
        throw new Error("no summary at the backend");
      }
      const key = [...backend.records].find(([, record]) => record === kept)?.[0] ?? "";
      backend.records.set(key, { ...kept, version: kept.version + 3 });
      await store.journal.setSummary({ day: DAY, summary: "I did three things.", at: at(12), through: 1 });
      await world.drain();
      const after = backend.recordsOf(person).find((record) => record.kind === "journal-day");
      expect(after?.version).toBeGreaterThan(kept.version + 3);
      expect(await store.journal.summary(DAY)).toMatchObject({ summary: "I did three things." });
    });
  });

  it("deletes at the backend a summary retention lets go of while a newer version still waits unsent", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      const { store } = world;
      const now = Date.UTC(2026, 9, 16, 12);
      const old = now - 401 * 86_400_000;
      const oldDay = new Date(old).toISOString().slice(0, 10);
      await store.journal.append(entry(1, { at: old, day: oldDay }));
      await store.journal.setSummary({ day: oldDay, summary: "Long ago.", at: old, through: 1 });
      await world.drain();
      await store.journal.setSummary({ day: oldDay, summary: "Long ago, again.", at: old + 1, through: 1 });
      expect(await store.journal.prune(now)).toBe(1);
      await world.drain();
      expect(liveAtBackend(backend, "journal-day")).toEqual({});
      expect(liveAtBackend(backend, "journal-entry")).toEqual({});
    });
  });

  it("lets go of a record in a changeset already made on the next pass, not under the changeset", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      const { store } = world;
      const now = Date.UTC(2026, 9, 16, 12);
      const old = now - 401 * 86_400_000;
      await store.journal.append(entry(1, { at: old, day: new Date(old).toISOString().slice(0, 10) }));
      // Made into a changeset and held, as when the answer hasn't come.
      const changes = store.outbox.next(100, 4_194_304);
      store.outbox.hold(
        "in-flight",
        new Uint8Array(),
        changes.map((change) => change.id),
      );
      expect(await store.journal.prune(now)).toBe(0);
      store.outbox.settle("in-flight");
      expect(await store.journal.prune(now)).toBe(1);
    });
  });

  it("lets go of a day's summary when a thread it was made from is erased, here and at the backend", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      const { store } = world;
      await store.transcript.admit({ from: "person", text: "Hello", clientMessageId: "c-1", thread: "side-1" }, 500);
      await store.journal.append(entry(1, { thread: "side-1", p: { title: "Erased ZQEK7W2M9P" } }));
      await store.journal.append(entry(2));
      await store.journal.setSummary({ day: DAY, summary: "I did two things.", at: at(5), through: 2 });
      await world.drain();
      expect(Object.keys(liveAtBackend(backend, "journal-day"))).toEqual([DAY]);
      await store.transcript.erase("side-1", 2000);
      expect(await store.journal.summary(DAY)).toBeUndefined();
      expect(await store.journal.notableSince(DAY)).toBe(1);
      await world.drain();
      expect(liveAtBackend(backend, "journal-day")).toEqual({});
    });
  });

  it("names a day's summary record so the backend can't read the day from it", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      await world.store.journal.append(entry(1));
      await world.store.journal.setSummary({ day: DAY, summary: "I did a thing.", at: at(5), through: 1 });
      await world.drain();
      const record = backend.recordsOf(person).find((kept) => kept.kind === "journal-day");
      expect(record?.id).toMatch(/-s[0-9a-f]{16}$/);
      // The 16 hex digits are random, so a short run of the day's digits turns up in them now and then; the day itself never may.
      expect(record?.id).not.toContain(DAY);
      expect(record?.id).not.toContain(DAY.replaceAll("-", ""));
    });
  });

  it("refuses a summary for something that isn't a day, and an entry of a thread with a name that isn't one", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const store = new SealedStore(state.storage, (await keysOn(state.storage)).keys);
      await expect(store.journal.setSummary({ day: "not a day", summary: "I did a thing.", at: at(5), through: 1 })).rejects.toThrow(TypeError);
      await expect(store.journal.append(entry(1, { thread: "no spaces allowed here" }))).rejects.toThrow(TypeError);
      expect(await store.journal.isEmpty()).toBe(true);
    });
  });

  it("reads the journal back into a storage that wrote entries meanwhile, moving them above, and gives no number twice", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      await world.store.transcript.admit({ from: "person", text: "Hello", clientMessageId: "c-1" }, 500);
      for (let n = 1; n <= 3; n += 1) {
        await world.store.journal.append(entry(n));
      }
      await world.drain();
    });
    await inWorld(backend, async (back) => {
      // More entries written here, before the history came back, than the restored ones hold numbers: they would have collided.
      for (let n = 10; n < 160; n += 1) {
        await back.store.journal.append(entry(n % 60, { at: at(0) + n }));
      }
      expect(await new History(back.store, back.keys, back.reach).restore(back.session)).toMatchObject({ ok: true, journal: 3 });
      expect((await back.store.journal.counts(DAY)).count).toBe(153);
      const written = await back.store.journal.append(entry(30));
      const seqs = (await back.store.journal.entries(DAY, undefined, 100)).entries.map((one) => Number(one.id.slice(1)));
      expect(new Set(seqs).size).toBe(seqs.length);
      if (written.outcome === "written") {
        expect(Number(written.entry.id.slice(1))).toBeGreaterThan(150);
      }
    });
  });

  it("starts its numbers above every entry the backend lists, one of an erased thread whose delete never arrived included", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      const { store } = world;
      await store.transcript.admit({ from: "person", text: "Hello", clientMessageId: "c-1" }, 500);
      await store.transcript.admit({ from: "person", text: "Side", clientMessageId: "c-2", thread: "side-1" }, 600);
      for (let n = 1; n <= 150; n += 1) {
        await store.journal.append(entry(n % 60, { at: at(0) + n, ...(n === 150 ? { thread: "side-1" } : {}) }));
      }
      await world.drain();
      const [erased] = backend.recordsOf(person).filter((kept) => kept.kind === "journal-entry" && kept.id.endsWith("-j150"));
      if (erased === undefined) {
        throw new Error("no entry 150 at the backend");
      }
      const key = [...backend.records].find(([, record]) => record === erased)?.[0] ?? "";
      await store.transcript.erase("side-1", 2000);
      await world.drain();
      // The delete is lost on its way: the backend still holds the entry of the erased thread.
      backend.records.set(key, erased);
    });
    await inWorld(backend, async (back) => {
      expect(await new History(back.store, back.keys, back.reach).restore(back.session)).toMatchObject({ ok: true, journal: 149 });
      const written = await back.store.journal.append(entry(30));
      expect(written.outcome).toBe("written");
      if (written.outcome === "written") {
        expect(Number(written.entry.id.slice(1))).toBeGreaterThan(150);
      }
      // Its delete is queued again and reaches the backend.
      await back.drain();
      expect(Object.keys(liveAtBackend(backend, "journal-entry")).includes("j150")).toBe(false);
    });
  });
});
