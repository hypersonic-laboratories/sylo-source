// The journal's items and period summaries in the sealed store, in workerd, with a real crypto core and a backend that checks every changeset as
// the real one does: sealed under `core` in this object's storage and nowhere else, read only with the keys, bound to their own row, taken with an
// erased thread or by retention at the backend as well, kept right after a refusal, and read back from a backend after a storage is lost.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import type { JournalItem, NewItem, PeriodKind, PeriodRecord } from "@sylo/loop/journal-items-store";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { UNREADABLE_SOURCE } from "@sylo/protocol/client/work-source";
import { describe, expect, it } from "vitest";
import { BackendClient } from "./backend.ts";
import { History } from "./history.ts";
import { sendOutbox } from "./outbox.ts";
import { itemPayload, readItem } from "./sealed-journal-items.ts";
import { SEALED_TABLES, SealedStore, SealedStoreLocked } from "./sealed-store.ts";
import { coreSigner } from "./service-key.ts";
import { syloStub } from "./sylo.ts";
import { type BackendAnswer, SyloBackend } from "./sylo-backend.ts";
import { type LiveIntent, SyloKeys } from "./sylo-keys.ts";
import { TEST_BACKEND_URL, TEST_SERVICE_KEY_NAME, TestBackend, TestPerson } from "./test-backend.ts";

const person = new TestPerson();
const DAY = "2026-10-16";
const MONDAY = "2026-10-12";
const at = (minute: number, day = 16) => Date.UTC(2026, 9, day, 9, minute);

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
  const frame = person.session(keys.activationKey);
  const opened = await keys.openSession(bytes(frame.intent), bytes(frame.sealedKeys), async () => person.heads);
  if (!opened.ok) {
    throw new Error(`the session was refused: ${opened.code}`);
  }
  return { keys, session: opened.intent };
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

const item = (n: number, extra: Partial<NewItem> = {}): NewItem => ({
  unit: `thread:main:${n}`,
  day: DAY,
  at: at(n),
  ask: `Book the dentist ${n}`,
  state: "done",
  n: 1,
  scope: "unit",
  ...extra,
});

const summary = (kind: PeriodKind, key: string, made: number, extra: Partial<PeriodRecord> = {}): PeriodRecord => ({
  kind,
  key,
  headline: `A ${kind} of work`,
  bullets: ["Booked the dentist"],
  stillOpen: [],
  at: made,
  ...extra,
});

async function written(added: ReturnType<SealedStore["journalItems"]["add"]>): Promise<JournalItem> {
  const result = await added;
  if (result.outcome !== "written") {
    throw new Error("the item was not written");
  }
  return result.item;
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

type Kind = "journal-item" | "journal-period";

/** The records of `kind` the backend holds that are live, by record id: what a device would read. */
function liveAtBackend(backend: TestBackend, kind: Kind): Record<string, Record<string, unknown> | undefined> {
  const held: Record<string, Record<string, unknown> | undefined> = {};
  for (const record of backend.recordsOf(person).filter((kept) => kept.kind === kind && kept.deleted !== true)) {
    held[record.id] = openedAs(record.kind, record.id, record.version, record.envelope);
  }
  return held;
}

/** The numbers of the items the backend holds live, from their record ids, in order. */
function itemsAtBackend(backend: TestBackend): string[] {
  return Object.keys(liveAtBackend(backend, "journal-item"))
    .map((id) => id.replace(/^.*-(i\d+)$/, "$1"))
    .sort();
}

const periodsAtBackend = (backend: TestBackend): string[] =>
  Object.values(liveAtBackend(backend, "journal-period"))
    .map((payload) => `${String(payload?.kind)}:${String(payload?.key)}`)
    .sort();

describe("the journal's items and periods, sealed", () => {
  // G12: the flag a day's partition sets is sealed with a day item and is no other item's.
  it("seals the flag a day's partition sets on a day item, refuses it on any other scope, and drops it when a payload holds it off a day item", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const { keys } = await keysOn(state.storage);
      const store = new SealedStore(state.storage, keys);
      const day = { scope: "day", window: { from: at(0), to: at(30) } } as const;
      const clean = await written(store.journalItems.add(item(1, { ...day, clean: true })));
      expect(clean.clean).toBe(true);
      expect((await store.journalItems.get(clean.id))?.clean).toBe(true);
      expect((await written(store.journalItems.add(item(2, day)))).clean).toBeUndefined();
      await expect(store.journalItems.add(item(3, { clean: true }))).rejects.toThrow(TypeError);
      await expect(store.journalItems.add(item(4, { scope: "own", clean: true }))).rejects.toThrow(TypeError);
      await expect(store.journalItems.add(item(5, { ...day, clean: false as never }))).rejects.toThrow(TypeError);
      // the flag is in the sealed payload, with no clear column of its own
      expect(dump(state.storage)).not.toContain("clean");
    });
    const columns = { seq: 1, day: DAY, at: at(1), updatedAt: at(1) };
    const held = (extra: Record<string, unknown>) => ({
      ...itemPayload(
        { id: "i1", unit: "thread:main:1", day: DAY, at: at(1), updatedAt: at(1), ask: "Book", state: "done", n: 1, ...extra } as JournalItem,
        undefined,
      ),
      clean: true,
    });
    expect(readItem(held({ scope: "day" }), columns)?.clean).toBe(true);
    // A source this version cannot read is the conversation's by your Sylo, never the person's; none stays none.
    expect(readItem(held({ source: { app: "chat", by: "person", future: 1 } }), columns)?.source).toEqual(UNREADABLE_SOURCE);
    expect(readItem(held({}), columns)?.source).toBeUndefined();
    expect(readItem(held({ scope: "unit" }), columns)?.clean).toBeUndefined();
    expect(readItem(held({ scope: "own" }), columns)?.clean).toBeUndefined();
    expect(readItem(held({}), columns)?.clean).toBeUndefined();
  });

  it("keeps no word of an item or a summary in the clear, only what the clear columns are for", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const { keys } = await keysOn(state.storage);
      const store = new SealedStore(state.storage, keys);
      await store.journalItems.add(
        item(1, {
          unit: "task:ZQUK7W2M9P",
          label: "Canary label ZQLK7W2M9P",
          ask: "Canary ask ZQXK7W2M9P",
          done: "Canary done ZQDK7W2M9P",
          source: { app: "tasks", by: "sylo", run: "canary-run-ZQRK7W2M9P" },
        }),
      );
      await store.journalItems.setPeriod(summary("day", DAY, at(5), { headline: "Canary headline ZQHK7W2M9P", bullets: ["Canary bullet ZQBK7W2M9P"] }), at(1));
      const stored = dump(state.storage);
      // Canaries are ten characters: a three-letter one turned up by chance in a random record id or the ciphertext.
      for (const canary of ["ZQUK7W2M9P", "ZQLK7W2M9P", "ZQXK7W2M9P", "ZQDK7W2M9P", "ZQRK7W2M9P", "ZQHK7W2M9P", "ZQBK7W2M9P"]) {
        expect(stored).not.toContain(canary);
      }
      // The clear columns are a number, a day, two times, a thread, the group, the scope with its entry range and window (numbers, no words), a record id and a version; a kind, a key, a time and the stale flag.
      expect([...state.storage.sql.exec("SELECT * FROM journal_items").columnNames].sort()).toEqual([
        "at",
        "day",
        "from_at",
        "grp",
        "hi",
        "lo",
        "record",
        "scope",
        "sealed",
        "seq",
        "thread",
        "to_at",
        "updated_at",
        "version",
      ]);
      expect([...state.storage.sql.exec("SELECT * FROM journal_periods").columnNames].sort()).toEqual([
        "at",
        "key",
        "kind",
        "record",
        "sealed",
        "stale",
        "version",
      ]);
      expect(state.storage.sql.exec("SELECT grp FROM journal_items").one().grp).toBe("tasks");
      expect(await store.journalItems.get("i1")).toMatchObject({
        unit: "task:ZQUK7W2M9P",
        ask: "Canary ask ZQXK7W2M9P",
        done: "Canary done ZQDK7W2M9P",
        label: "Canary label ZQLK7W2M9P",
      });
      expect(await store.journalItems.period("day", DAY)).toMatchObject({ headline: "Canary headline ZQHK7W2M9P", bullets: ["Canary bullet ZQBK7W2M9P"] });
    });
  });

  it("pads each item to 1 KiB and each summary to 2 KiB, so the length says little", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const { keys } = await keysOn(state.storage);
      const store = new SealedStore(state.storage, keys);
      await store.journalItems.add(item(1, { ask: "a" }));
      await store.journalItems.add(
        item(2, { ask: "a much longer ask that says a good deal more about the work than the first one did", done: "And what came of it, too" }),
      );
      await store.journalItems.setPeriod(summary("day", DAY, at(5), { headline: "Short" }), at(2));
      const lengths = state.storage.sql.exec("SELECT length(sealed) AS size FROM journal_items ORDER BY seq").toArray();
      expect(lengths[0]?.size).toBe(lengths[1]?.size);
      // The words are padded to a multiple of 1024 bytes (the envelope adds a fixed overhead): both fit one step, so both are the same size.
      const overhead = Number(lengths[0]?.size) - 1024;
      expect(overhead).toBeGreaterThan(0);
      expect(overhead).toBeLessThan(512);
      const periodSize = Number(state.storage.sql.exec("SELECT length(sealed) AS size FROM journal_periods").one().size);
      expect(Math.abs(periodSize - (2048 + overhead))).toBeLessThan(32);
    });
  });

  it("reads the counts, the newest change and the summary lines and marks summaries stale without keys, and every word only with them", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const { keys } = await keysOn(state.storage);
      const store = new SealedStore(state.storage, keys);
      await store.journalItems.add(item(1));
      await store.journalItems.setPeriod(summary("day", DAY, at(5)), at(1));
      const { keys: bare } = await keysOn(state.storage, true);
      const locked = new SealedStore(state.storage, bare);
      expect(await locked.journalItems.counts(DAY, DAY)).toEqual([{ day: DAY, count: 1, groups: { chat: 1 } }]);
      expect(await locked.journalItems.newestChange(DAY, DAY)).toBe(at(1));
      expect(await locked.journalItems.isEmpty()).toBe(false);
      expect(await locked.journalItems.periodLines("day", DAY, DAY)).toEqual([{ kind: "day", key: DAY, at: at(5), stale: false }]);
      expect((await locked.journalItems.markStale(DAY)).map((line) => line.stale)).toEqual([true]);
      await expect(locked.journalItems.add(item(2))).rejects.toThrow(SealedStoreLocked);
      await expect(locked.journalItems.update("i1", { ask: "No", state: "done", n: 1 }, at(2))).rejects.toThrow(SealedStoreLocked);
      await expect(locked.journalItems.get("i1")).rejects.toThrow(SealedStoreLocked);
      await expect(locked.journalItems.forDay(DAY)).rejects.toThrow(SealedStoreLocked);
      await expect(locked.journalItems.period("day", DAY)).rejects.toThrow(SealedStoreLocked);
      await expect(locked.journalItems.setPeriod(summary("day", DAY, at(6)), at(1))).rejects.toThrow(SealedStoreLocked);
      expect(state.storage.sql.exec("SELECT count(*) AS kept FROM journal_items").one().kept).toBe(1);
      expect(locked.outbox.size()).toBe(store.outbox.size());
    });
  });

  it("sends each item and summary to the backend sealed under core, bound to its record and version, an unsent change replaced in place", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      const { store } = world;
      const first = await written(store.journalItems.add(item(1, { ask: "Water the plants", state: "in_progress" })));
      await written(store.journalItems.add(item(2)));
      // Still unsent: the update takes the put's place, so the backend sees the one version.
      await store.journalItems.update(first.id, { ask: "Water the plants", done: "Done in the kitchen", state: "done", n: 1 }, at(9));
      await store.journalItems.setPeriod(summary("day", DAY, at(10)), at(9));
      await store.journalItems.setPeriod(summary("day", DAY, at(11), { headline: "A busier day" }), at(9));
      await world.drain();
      expect(itemsAtBackend(backend)).toEqual(["i1", "i2"]);
      const records = backend.recordsOf(person).filter((kept) => kept.kind === "journal-item");
      expect(records.every((kept) => kept.version === 1)).toBe(true);
      const held = liveAtBackend(backend, "journal-item");
      expect(Object.values(held).find((payload) => payload?.ask === "Water the plants")).toMatchObject({
        v: 1,
        done: "Done in the kitchen",
        state: "done",
        day: DAY,
      });
      expect(Object.values(liveAtBackend(backend, "journal-period"))).toEqual([
        expect.objectContaining({ v: 1, kind: "day", key: DAY, headline: "A busier day" }),
      ]);
      expect(backend.recordsOf(person).filter((kept) => kept.kind === "journal-period")).toHaveLength(1);
      // Once sent, a change is a new version of the same record.
      await store.journalItems.update(first.id, { ask: "Water the plants", done: "Done, and the ferns", state: "done", n: 2 }, at(20));
      await world.drain();
      const again = backend.recordsOf(person).find((kept) => kept.kind === "journal-item" && kept.id.endsWith("-i1"));
      expect(again?.version).toBe(2);
      // An envelope doesn't open under another record's address, or another kind's.
      const [one, other] = records;
      if (one === undefined || other === undefined) {
        throw new Error("no records");
      }
      expect(openedAs("journal-item", other.id, 1, one.envelope)).toBeUndefined();
      expect(openedAs("journal-period", one.id, 1, one.envelope)).toBeUndefined();
    });
  });

  it("passes over a row whose sealed item is another's, and tells the log without a word of it", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const logged: string[] = [];
      const { keys } = await keysOn(state.storage);
      const store = new SealedStore(state.storage, keys, (event) => void logged.push(event));
      await store.journalItems.add(item(1));
      await store.journalItems.add(item(2));
      await store.journalItems.setPeriod(summary("day", DAY, at(5)), at(2));
      await store.journalItems.setPeriod(summary("week", MONDAY, at(5)), at(2));
      const moved = state.storage.sql.exec("SELECT sealed FROM journal_items WHERE seq = 1").one().sealed;
      state.storage.sql.exec("UPDATE journal_items SET sealed = ? WHERE seq = 2", moved);
      expect((await store.journalItems.forDay(DAY)).items.map((one) => one.id)).toEqual(["i1"]);
      expect(await store.journalItems.get("i2")).toBeUndefined();
      expect(logged).toContain("journal.unread");
      const week = state.storage.sql.exec("SELECT sealed FROM journal_periods WHERE kind = 'week'").one().sealed;
      state.storage.sql.exec("UPDATE journal_periods SET sealed = ? WHERE kind = 'day'", week);
      expect(await store.journalItems.period("day", DAY)).toBeUndefined();
      expect(await store.journalItems.period("week", MONDAY)).toBeDefined();
    });
  });

  it("takes a thread's items and the summaries made from them with the thread, and deletes them at the backend", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      const { store } = world;
      await store.transcript.admit({ from: "person", text: "Hello", clientMessageId: "c-1", thread: "side-1" }, 500);
      await store.journalItems.add(item(1, { thread: "side-1" }));
      await store.journalItems.add(item(2));
      await store.journalItems.add(item(3, { day: "2026-03-03", at: at(3, 3) }));
      await store.journalItems.setPeriod(summary("day", DAY, at(5)), at(2));
      await store.journalItems.setPeriod(summary("month", "2026-10", at(5)), at(2));
      await store.journalItems.setPeriod(summary("day", "2026-03-03", at(5, 3)), at(3, 3));
      await world.drain();
      expect(itemsAtBackend(backend)).toEqual(["i1", "i2", "i3"]);
      expect(periodsAtBackend(backend)).toEqual(["day:2026-03-03", "day:2026-10-16", "month:2026-10"]);
      await store.transcript.erase("side-1", at(30));
      expect((await store.journalItems.forDay(DAY)).items.map((one) => one.id)).toEqual(["i2"]);
      await world.drain();
      expect(itemsAtBackend(backend)).toEqual(["i2", "i3"]);
      expect(periodsAtBackend(backend)).toEqual(["day:2026-03-03"]);
      // A late item of the erased thread writes nothing.
      expect((await store.journalItems.add(item(4, { thread: "side-1" }))).outcome).toBe("full");
      expect(store.outbox.size()).toBe(0);
    });
  });

  it("deletes at the backend an item and a summary an erasure takes before they were ever sent", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      const { store } = world;
      await store.journalItems.add(item(1, { thread: "side-2", ask: "Canary ZQKK7W2M9P" }));
      await store.journalItems.setPeriod(summary("day", DAY, at(5)), at(1));
      await store.transcript.erase("side-2", at(30));
      await world.drain();
      expect(itemsAtBackend(backend)).toEqual([]);
      expect(periodsAtBackend(backend)).toEqual([]);
      expect(dump(world.storage)).not.toContain("ZQKK7W2M9P");
      for (const record of backend.recordsOf(person).filter((kept) => kept.kind === "journal-item" || kept.kind === "journal-period")) {
        expect(new TextDecoder().decode(record.envelope)).not.toContain("ZQKK7W2M9P");
      }
    });
  });

  it("removes items without keys, deleting them at the backend and keeping nothing of them", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      const { store } = world;
      await store.journalItems.add(item(1, { ask: "Canary ZQVK7W2M9P", from: ["task:ZQJK7W2M9P"], keep: true }));
      await store.journalItems.add(item(2));
      await store.journalItems.add(item(3));
      await store.journalItems.setPeriod(summary("day", DAY, at(5)), at(3));
      await world.drain();
      expect(dump(world.storage)).not.toContain("ZQJK7W2M9P");
      // One is still unsent when it goes, so the backend never sees it.
      await store.journalItems.add(item(4, { ask: "Canary ZQWK7W2M9P" }));
      const { keys: bare } = await keysOn(world.storage, true);
      const locked = new SealedStore(world.storage, bare);
      expect(await locked.journalItems.remove(["i1", "i4"])).toBe(2);
      expect(await locked.journalItems.periodLines("day", DAY, DAY)).toEqual([{ kind: "day", key: DAY, at: at(5), stale: true }]);
      await world.drain();
      expect(itemsAtBackend(backend)).toEqual(["i2", "i3"]);
      expect(backend.recordsOf(person).some((kept) => kept.id.endsWith("-i4"))).toBe(false);
      expect(dump(world.storage)).not.toContain("ZQVK7W2M9P");
    });
  });

  it("deletes at the backend what retention lets go of: an item after 400 days, a summary once its span is past that", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      const { store } = world;
      const now = Date.UTC(2026, 9, 16, 12);
      const old = now - 401 * 86_400_000;
      const oldDay = new Date(old).toISOString().slice(0, 10);
      await store.journalItems.add(item(1, { at: old, day: oldDay }));
      await store.journalItems.add(item(2));
      await store.journalItems.setPeriod(summary("day", oldDay, old), old);
      await store.journalItems.setPeriod(summary("day", DAY, at(3)), at(2));
      await store.journalItems.setPeriod(summary("year", "2024", at(3)), 0);
      await world.drain();
      expect(await store.journalItems.prune(now)).toBe(1);
      await world.drain();
      expect(itemsAtBackend(backend)).toEqual(["i2"]);
      expect(periodsAtBackend(backend)).toEqual([`day:${DAY}`]);
    });
  });

  it("keeps an erased thread's item and summary deletes at the backend after it refused them", async () => {
    for (const refusal of [
      { status: 409, code: "log_unavailable" },
      { status: 403, code: "quota_exceeded" },
      { status: 400, code: "wrong_epoch" },
      { status: 418, code: "a_code_no_spec_lists" },
    ] as const) {
      const backend = new TestBackend(person);
      await inWorld(backend, async (world) => {
        const { store } = world;
        await store.journalItems.add(item(1, { thread: "side-1", ask: "Erased ZQEK7W2M9P" }));
        await store.journalItems.add(item(2));
        await store.journalItems.setPeriod(summary("day", DAY, at(5)), at(2));
        await world.drain();
        await store.transcript.erase("side-1", at(30));
        world.script.push({ ok: false, ...refusal });
        await world.drain();
        expect(itemsAtBackend(backend)).toEqual(["i2"]);
        expect(periodsAtBackend(backend)).toEqual([]);
      });
    }
  });

  it("keeps an item and a summary right at the backend after a refusal or a version it didn't expect", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      const { store } = world;
      const first = await written(store.journalItems.add(item(1, { state: "in_progress" })));
      await store.journalItems.setPeriod(summary("day", DAY, at(5)), at(1));
      await world.drain();
      await store.journalItems.update(first.id, { ask: first.ask, done: "Done in time", state: "done", n: 1 }, at(9));
      await store.journalItems.setPeriod(summary("day", DAY, at(9), { headline: "Two things" }), at(9));
      world.script.push({ ok: false, status: 403, code: "quota_exceeded" });
      await world.drain();
      expect(Object.values(liveAtBackend(backend, "journal-item"))[0]).toMatchObject({ done: "Done in time" });
      expect(Object.values(liveAtBackend(backend, "journal-period"))[0]).toMatchObject({ headline: "Two things" });
      // The backend moved on without this store: it holds each record at a later version than the store thinks.
      for (const kind of ["journal-item", "journal-period"] as const) {
        const kept = backend.recordsOf(person).find((record) => record.kind === kind);
        if (kept === undefined) {
          throw new Error(`no ${kind} at the backend`);
        }
        const key = [...backend.records].find(([, record]) => record === kept)?.[0] ?? "";
        backend.records.set(key, { ...kept, version: kept.version + 3 });
      }
      const before = backend.recordsOf(person).map((record) => record.version);
      await store.journalItems.update(first.id, { ask: first.ask, done: "Done, and then some", state: "done", n: 2 }, at(12));
      await store.journalItems.setPeriod(summary("day", DAY, at(12), { headline: "Three things" }), at(12));
      await world.drain();
      for (const kind of ["journal-item", "journal-period"] as const) {
        const after = backend.recordsOf(person).find((record) => record.kind === kind);
        expect(after?.version).toBeGreaterThan(Math.max(...before) - 1);
        expect(after?.version).toBeGreaterThan(4);
      }
      expect(await store.journalItems.get(first.id)).toMatchObject({ done: "Done, and then some", n: 2 });
      expect(await store.journalItems.period("day", DAY)).toMatchObject({ headline: "Three things" });
      expect(Object.values(liveAtBackend(backend, "journal-item"))[0]).toMatchObject({ done: "Done, and then some" });
    });
  });

  it("reads the items and summaries back whole from the backend after a storage is lost, and writes on above the highest number", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      const { store } = world;
      await store.transcript.admit({ from: "person", text: "Hello", clientMessageId: "c-1" }, 500);
      await store.journalItems.add(item(1, { label: "Home", source: { app: "routine", by: "sylo", routine: "r-1" } }));
      const second = await written(store.journalItems.add(item(2, { state: "in_progress" })));
      await store.journalItems.add(item(3, { day: "2026-10-17", at: at(3, 17) }));
      await store.journalItems.update(second.id, { ask: second.ask, done: "Done at last", state: "done", n: 2 }, at(40));
      await store.journalItems.setPeriod(summary("day", DAY, at(50)), at(40));
      await store.journalItems.setPeriod(summary("week", MONDAY, at(51)), at(3, 17) - 1);
      await world.drain();
    });
    await inWorld(backend, async (back) => {
      expect(await back.store.journalItems.isEmpty()).toBe(true);
      expect(await new History(back.store, back.keys, back.reach).restore(back.session)).toMatchObject({ ok: true });
      const items = back.store.journalItems;
      expect((await items.forDay(DAY)).items).toEqual([
        {
          id: "i1",
          unit: "thread:main:1",
          day: DAY,
          at: at(1),
          updatedAt: at(1),
          label: "Home",
          ask: "Book the dentist 1",
          state: "done",
          n: 1,
          scope: "unit",
          source: { app: "routine", by: "sylo", routine: "r-1" },
        },
        {
          id: "i2",
          unit: "thread:main:2",
          day: DAY,
          at: at(2),
          updatedAt: at(40),
          ask: "Book the dentist 2",
          done: "Done at last",
          state: "done",
          n: 2,
          scope: "unit",
        },
      ]);
      expect((await items.forDay("2026-10-17")).items.map((one) => one.id)).toEqual(["i3"]);
      expect(await items.counts("2026-10-01", "2026-10-31")).toEqual([
        { day: DAY, count: 2, groups: { chat: 1, routine: 1 } },
        { day: "2026-10-17", count: 1, groups: { chat: 1 } },
      ]);
      expect(await items.period("day", DAY)).toEqual(summary("day", DAY, at(50)));
      expect(await items.period("week", MONDAY)).toEqual(summary("week", MONDAY, at(51)));
      // Nothing of a restore goes to the backend again.
      expect(back.store.outbox.size()).toBe(0);
      // Writing on goes on above the highest number, and doesn't collide with one that came back.
      const next = await written(items.add(item(6)));
      expect(Number(next.id.slice(1))).toBeGreaterThan(3);
      await back.drain();
      expect(itemsAtBackend(backend)).toHaveLength(4);
    });
  });

  const seedLegacy = async (world: World) => {
    const { store, storage } = world;
    await store.transcript.admit({ from: "person", text: "Hello", clientMessageId: "c-1" }, at(1));
    await store.transcript.admit({ from: "person", text: "Hi", clientMessageId: "c-2", thread: "side-1" }, at(2));
    await store.journalItems.add(item(1, { unit: "chat:main", reads: [{ unit: "chat:main", lo: 1, hi: 1 }] }));
    await store.journalItems.add(item(2, { unit: "chat:side-1", thread: "side-1", reads: [{ unit: "chat:side-1", thread: "side-1", lo: 2, hi: 2 }] }));
    await store.journalItems.add(item(3, { day: "2026-10-20", at: at(3, 20) }));
    await store.journalItems.add(item(4));
    // written before provenance: the clear columns say nothing
    storage.sql.exec("UPDATE journal_items SET scope = NULL, lo = NULL, hi = NULL, from_at = NULL, to_at = NULL");
  };

  it("takes an item written before provenance as it would be classified: by what it was read from, or by the day it was made in when that is not known", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      await seedLegacy(world);
      await world.store.transcript.deleteMessage(1, at(10));
      // the item read from the message goes, and so does one that says nothing of what it was read from, being made the same day; another conversation's and another day's stay
      expect((await world.store.journalItems.forDay(DAY)).items.map((one) => one.ask)).toEqual(["Book the dentist 2"]);
      expect((await world.store.journalItems.forDay("2026-10-20")).items.map((one) => one.id)).toEqual(["i3"]);
    });
  });

  it("classifies the items written before provenance once, and a message deleted afterwards takes only what rests on it", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      await seedLegacy(world);
      expect(await world.store.journalItems.classify()).toBe(4);
      expect(await world.store.journalItems.classify()).toBe(0);
      expect(world.storage.sql.exec("SELECT scope, lo, hi FROM journal_items WHERE day = ? ORDER BY seq", DAY).toArray()).toEqual([
        { scope: "unit", lo: 1, hi: 1 },
        { scope: "unit", lo: 2, hi: 2 },
        { scope: "day", lo: null, hi: null },
      ]);
      await world.store.transcript.deleteMessage(1, at(10));
      // the day item whose record holds the message's time goes with it, the other conversation's unit item stays
      expect((await world.store.journalItems.forDay(DAY)).items.map((one) => one.ask)).toEqual(["Book the dentist 2"]);
    });
  });

  it("rebuilds the clear columns of the items that come back from the backend, so a message deleted afterwards finds them", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      await world.store.transcript.admit({ from: "person", text: "Hello", clientMessageId: "c-1" }, 500);
      await world.store.journalItems.add(item(1, { unit: "chat:main", reads: [{ unit: "chat:main", lo: 4, hi: 6 }], window: { from: at(0), to: at(9) } }));
      await world.drain();
    });
    await inWorld(backend, async (back) => {
      expect(await new History(back.store, back.keys, back.reach).restore(back.session)).toMatchObject({ ok: true });
      expect(back.storage.sql.exec("SELECT scope, lo, hi, from_at, to_at FROM journal_items").toArray()).toEqual([
        { scope: "unit", lo: 4, hi: 6, from_at: at(0), to_at: at(9) },
      ]);
    });
  });

  it("restores nothing an erasure took, and has the deletes of what the backend still holds of it queued again", async () => {
    const backend = new TestBackend(person);
    let before: Map<string, ReturnType<TestBackend["recordsOf"]>[number]> = new Map();
    await inWorld(backend, async (world) => {
      const { store } = world;
      await store.transcript.admit({ from: "person", text: "Hello", clientMessageId: "c-1" }, 500);
      await store.transcript.admit({ from: "person", text: "Side", clientMessageId: "c-2", thread: "side-1" }, 600);
      await store.journalItems.add(item(1));
      await store.journalItems.add(item(2, { thread: "side-1", ask: "Canary ZQAK7W2M9P" }));
      await store.journalItems.add(item(3, { day: "2026-03-03", at: at(3, 3) }));
      // made in the main thread, but drawn from the side thread too: the erasure takes it as well
      await store.journalItems.add(item(4, { ask: "Canary ZQBL8X3N0Q", reads: [{ unit: "chat:side-1", thread: "side-1", lo: 2, hi: 2 }] }));
      await store.journalItems.setPeriod(summary("day", DAY, at(5)), at(2));
      await store.journalItems.setPeriod(summary("month", "2026-10", at(6)), at(2));
      await store.journalItems.setPeriod(summary("day", "2026-03-03", at(6, 3)), at(3, 3));
      await world.drain();
      before = new Map([...backend.records].filter(([, record]) => record.kind === "journal-item" || record.kind === "journal-period"));
      await store.transcript.erase("side-1", at(30));
      // A summary made again after the erasure, from what is left.
      await store.journalItems.setPeriod(summary("day", DAY, at(35), { headline: "From what is left" }), at(1));
      await world.drain();
    });
    // As if the deletes had never arrived: the backend holds the erased item and the summaries made from it, beside the erasure.
    for (const [key, record] of before) {
      backend.records.set(key, record);
    }
    expect(itemsAtBackend(backend)).toEqual(["i1", "i2", "i3", "i4"]);
    await inWorld(backend, async (back) => {
      expect(await new History(back.store, back.keys, back.reach).restore(back.session)).toMatchObject({ ok: true });
      const items = back.store.journalItems;
      expect((await items.forDay(DAY)).items.map((one) => one.id)).toEqual(["i1"]);
      expect(await items.get("i2")).toBeUndefined();
      expect(await items.get("i4")).toBeUndefined();
      expect(await items.period("day", DAY)).toMatchObject({ headline: "From what is left" });
      expect(await items.period("month", "2026-10")).toBeUndefined();
      expect(await items.period("day", "2026-03-03")).toBeDefined();
      expect(dump(back.storage)).not.toContain("ZQAK7W2M9P");
      expect(dump(back.storage)).not.toContain("ZQBL8X3N0Q");
      await back.drain();
      expect(itemsAtBackend(backend)).toEqual(["i1", "i3"]);
      expect(periodsAtBackend(backend)).toEqual(["day:2026-03-03", "day:2026-10-16"]);
    });
  });

  it("restores everything but items the backend wouldn't list, and says so in the log by a code alone", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      await world.store.transcript.admit({ from: "person", text: "Hello", clientMessageId: "c-1" }, 500);
      await world.store.journalItems.add(item(1));
      await world.drain();
    });
    await inWorld(backend, async (back) => {
      const refusing = {
        listRecords: (session: LiveIntent, scope: "conversation" | "core", kind: string, after?: string) =>
          kind === "journal-item"
            ? Promise.resolve({ ok: false as const, status: 500, code: "unavailable" })
            : back.reach.listRecords(session, scope, kind, after),
      } as unknown as SyloBackend;
      expect(await new History(back.store, back.keys, refusing, (event) => void back.logged.push(event)).restore(back.session)).toMatchObject({
        ok: true,
        messages: 1,
      });
      expect(back.logged).toContain("history.journal_skipped");
      expect(await back.store.journalItems.isEmpty()).toBe(true);
      // The backend still holds an item under number 1, which the skipped read never listed: new ones start from the time, above any.
      const next = await written(back.store.journalItems.add(item(2)));
      expect(Number(next.id.slice(1))).toBeGreaterThan(1_000_000_000_000);
    });
  });

  it("keeps two people's items apart: one's sealed item doesn't open on another's row", async () => {
    let theirs: ArrayBuffer | undefined;
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const store = new SealedStore(state.storage, (await keysOn(state.storage)).keys);
      await store.journalItems.add(item(1, { ask: "Mine ZQMK7W2M9P" }));
      theirs = state.storage.sql.exec("SELECT sealed FROM journal_items").one().sealed as ArrayBuffer;
    });
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const store = new SealedStore(state.storage, (await keysOn(state.storage)).keys);
      expect(await store.journalItems.isEmpty()).toBe(true);
      await store.journalItems.add(item(1, { ask: "Theirs" }));
      state.storage.sql.exec("UPDATE journal_items SET sealed = ? WHERE seq = 1", theirs);
      expect((await store.journalItems.forDay(DAY)).items).toEqual([]);
      expect(dump(state.storage)).not.toContain("ZQMK7W2M9P");
    });
  });
});
