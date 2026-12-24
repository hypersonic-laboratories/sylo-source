// The person's notes in the sealed store, in workerd, with a real crypto core and a backend that checks every changeset as the real one does:
// what each change seals and sends, what the backend then holds, what a lost storage reads back, and what the outbox does when the backend
// refuses. After each, the backend holds the words the store holds and no others.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { NOTE_PUT_BACK_MS, type Note, NoteRefused } from "@sylo/loop/store";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BackendClient } from "./backend.ts";
import { History, type RestoreOutcome } from "./history.ts";
import { MepediaSeed } from "./mepedia-seed.ts";
import { SCHEMA_STAMP_KEY } from "./migrate-once.ts";
import { NameTokens } from "./name-tokens.ts";
import { type OutboxOutcome, sendOutbox } from "./outbox.ts";
import { SOURCE_ROOM } from "./sealed-sources.ts";
import { NOTE_ROOM, SEALED_TABLES, SealedStore, SealedStoreLocked } from "./sealed-store.ts";
import { coreSigner } from "./service-key.ts";
import { syloStub } from "./sylo.ts";
import { type BackendAnswer, SyloBackend } from "./sylo-backend.ts";
import { type LiveIntent, SyloKeys } from "./sylo-keys.ts";
import { TEST_BACKEND_URL, TEST_SERVICE_KEY_NAME, TestBackend, TestPerson } from "./test-backend.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

const person = new TestPerson();

/** A Sylo object's storage to try a store on, named as an account's. */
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

/** One change of a changeset as it was posted. */
interface Posted {
  readonly op: string;
  /** The note it changes, as `n<id>`, or its kind for any other record. */
  readonly note: string;
  readonly version: number;
  readonly envelope: string | undefined;
}

/** A store of the person's on a storage of its own, with a session's keys, and the way from its outbox to a backend. */
interface World {
  readonly storage: DurableObjectStorage;
  readonly store: SealedStore;
  readonly keys: SyloKeys;
  readonly session: LiveIntent;
  readonly reach: SyloBackend;
  /** What the next changesets are answered, in order, in the backend's place: it never sees those. */
  readonly script: BackendAnswer<unknown>[];
  /** Every changeset posted, the scripted ones included, each with the code it was answered. */
  readonly posted: { readonly changes: readonly Posted[]; readonly code: string; readonly body: Uint8Array }[];
  /** Sends the outbox once. */
  send(): Promise<OutboxOutcome>;
  /** Sends the outbox until it is empty, a few times at most, and says what each send left. */
  drain(): Promise<OutboxOutcome[]>;
}

function localOf(record: string, kind: string): string {
  return kind === "note" ? record.replace(/^.*-(n\d+)$/, "$1") : kind;
}

async function inWorld(backend: TestBackend, use: (world: World) => Promise<void>): Promise<void> {
  await runInDurableObject(anyStorage(), async (_instance, state) => {
    const keys = new SyloKeys(cryptoModule, "local", person.account, state.storage);
    const frame = person.session(keys.activationKey);
    const opened = await keys.openSession(bytes(frame.intent), bytes(frame.sealedKeys), async () => person.heads);
    if (!opened.ok) {
      throw new Error(`the session was refused: ${opened.code}`);
    }
    const session = opened.intent;
    // The tests' service key, a seed of sevens, as the tests' Worker is bound to.
    const signer = coreSigner(cryptoModule, { environment: "local", name: TEST_SERVICE_KEY_NAME, seed: new Uint8Array(32).fill(7) });
    const client = new BackendClient({
      url: TEST_BACKEND_URL,
      account: encodeBase64url(person.account),
      signer,
      fetch: (input, init) => backend.handle(new Request(input, init)),
    });
    const reach = new SyloBackend(client, keys);
    expect(await reach.register(session)).toMatchObject({ ok: true });
    const store = new SealedStore(state.storage, keys);
    const script: BackendAnswer<unknown>[] = [];
    const posted: World["posted"] = [];
    const post = async (body: Uint8Array): Promise<BackendAnswer<unknown>> => {
      const answer = script.shift() ?? (await reach.changeset(session, body));
      const parsed = JSON.parse(new TextDecoder().decode(body)) as { changes: { op: string; kind: string; id: string; version: number; envelope?: string }[] };
      // The sources a note cites go beside it; these tests are about the notes, and sealed-sources.test.ts holds the sources' own.
      const changes = parsed.changes
        .filter(({ kind }) => kind !== "source")
        .map(({ op, kind, id, version, envelope }) => ({ op, note: localOf(id, kind), version, envelope }));
      posted.push({ changes, code: answer.ok ? "ok" : answer.code, body });
      return answer;
    };
    const send = () => sendOutbox(store.outbox, post);
    const drain = async () => {
      const outcomes: OutboxOutcome[] = [];
      for (let tries = 0; tries < 6 && outcomes.at(-1) !== "drained"; tries++) {
        outcomes.push(await send());
      }
      return outcomes;
    };
    await use({ storage: state.storage, store, keys, session, reach, script, posted, send, drain });
  });
}

/** The changesets a world posted, each as its changes: `put n1 v2`. */
function sent(world: World, from = 0): string[][] {
  return world.posted.slice(from).map(({ changes }) => changes.map(({ op, note, version }) => `${op} ${note} v${version}`));
}

/** A changeset's idempotency key, from its body as posted. */
function keyOf(body: Uint8Array | undefined): string {
  return (JSON.parse(new TextDecoder().decode(body)) as { id: string }).id;
}

/** Everything of a note a device could open in the changesets a world posted from `from` on: what left this storage for the backend. */
function wordsPosted(world: World, from = 0): string {
  return world.posted
    .slice(from)
    .flatMap(({ body }) => {
      const { changes } = JSON.parse(new TextDecoder().decode(body)) as { changes: { kind: string; id: string; version: number; envelope?: string }[] };
      return changes
        .filter((change) => change.kind === "note" && change.envelope !== undefined)
        .map((change) => JSON.stringify(payloadOf(change.id, change.version, bytes(change.envelope ?? ""))));
    })
    .join("\n");
}

/** What a note's record holds once a device of the person's opens it under the address and version it has. */
function payloadOf(record: string, version: number, envelope: Uint8Array): Record<string, unknown> {
  return JSON.parse(person.open("core", { use: "record", scope: "core", kind: "note", id: record, version }, envelope)) as Record<string, unknown>;
}

function describeRecord(version: number, payload: Record<string, unknown> | undefined): string {
  if (payload === undefined) {
    return `v${version} deleted`;
  }
  return typeof payload.text === "string" ? `v${version} ${payload.text}` : `v${version} remains`;
}

/** What the backend holds of the person's notes: each record's newest version, as a device reads it. */
function atBackend(backend: TestBackend): Record<string, string> {
  const held: Record<string, string> = {};
  for (const record of backend.recordsOf(person).filter((kept) => kept.kind === "note")) {
    held[localOf(record.id, "note")] = describeRecord(
      record.version,
      record.deleted === true ? undefined : payloadOf(record.id, record.version, record.envelope),
    );
  }
  return held;
}

/** Everything of a note the backend holds that a device could open: every member of every record's payload, as text a word could be found in. */
function wordsAtBackend(backend: TestBackend): string {
  return backend
    .recordsOf(person)
    .filter((record) => record.kind === "note" && record.deleted !== true)
    .map((record) => JSON.stringify(payloadOf(record.id, record.version, record.envelope)))
    .join("\n");
}

/**
 * Everything of a note this storage holds, opened: the rows' envelopes, the changes waiting in the outbox, and the changeset kept until it
 * is answered. What a word is not found in here, the storage no longer holds.
 */
function wordsInStorage(storage: DurableObjectStorage): string {
  const found: string[] = [];
  for (const row of storage.sql.exec("SELECT record, version, sealed FROM notes")) {
    found.push(JSON.stringify(payloadOf(String(row.record), Number(row.version), new Uint8Array(row.sealed as ArrayBuffer))));
  }
  for (const row of storage.sql.exec("SELECT record, version, envelope FROM outbox WHERE op = 'put' AND kind = 'note'")) {
    found.push(JSON.stringify(payloadOf(String(row.record), Number(row.version), new Uint8Array(row.envelope as ArrayBuffer))));
  }
  for (const row of storage.sql.exec("SELECT body FROM outbox_batches")) {
    const body = JSON.parse(new TextDecoder().decode(row.body as ArrayBuffer)) as {
      changes?: { kind: string; id: string; version: number; envelope?: string }[];
    };
    for (const change of body.changes ?? []) {
      if (change.kind === "note" && change.envelope !== undefined) {
        found.push(JSON.stringify(payloadOf(change.id, change.version, bytes(change.envelope))));
      }
    }
  }
  return found.join("\n");
}

/** Everything the storage holds in the clear, every table's every value and every key-value entry, as text a canary could be found in. */
function dump(storage: DurableObjectStorage): string {
  const values: string[] = [];
  const show = (value: unknown): void => {
    values.push(value instanceof ArrayBuffer ? new TextDecoder().decode(value) : (JSON.stringify(value) ?? ""));
  };
  for (const table of SEALED_TABLES) {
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

function texts(notes: readonly Note[]): string[] {
  return notes.map((note) => note.text);
}

/** The store's notes and the backend's are the same words: nothing more is held there, and nothing less. */
async function expectSame(world: World, backend: TestBackend): Promise<void> {
  const kept = await world.store.notes.list({ limit: 100 });
  const held = Object.values(atBackend(backend))
    .filter((record) => !(record.endsWith(" deleted") || record.endsWith(" remains")))
    .map((record) => record.replace(/^v\d+ /, ""));
  expect(held.sort()).toEqual(texts(kept).sort());
}

/** Says a record's newest version at the backend is another than the store thinks, as when the backend moved on, or back, without it. */
function setHeld(backend: TestBackend, note: string, change: { readonly version: number; readonly deleted?: true } | undefined): void {
  const found = [...backend.records].find(([, kept]) => kept.kind === "note" && localOf(kept.id, "note") === note);
  if (found === undefined) {
    throw new Error("the backend holds no such note");
  }
  const [key, record] = found;
  if (change === undefined) {
    backend.records.delete(key);
  } else {
    backend.records.set(key, { ...record, version: change.version, ...(change.deleted === true ? { deleted: true, envelope: new Uint8Array() } : {}) });
  }
}

/** A storage that starts empty reads back what `backend` kept, as a lost storage does. */
async function readBack(backend: TestBackend, use: (world: World, outcome: RestoreOutcome) => Promise<void>): Promise<void> {
  await inWorld(backend, async (world) => use(world, await new History(world.store, world.keys, world.reach).restore(world.session)));
}

/**
 * A storage lost now would read back, from what `backend` holds, exactly the notes `store` keeps, each at its own version, and would give
 * the next note an id never given and a record never written: the backend takes it without a conflict.
 */
async function expectReadsBack(backend: TestBackend, storage: DurableObjectStorage, store: SealedStore): Promise<void> {
  expect(store.outbox.size()).toBe(0);
  const kept = await store.notes.list({ limit: 100 });
  const given = Number(storage.sql.exec("SELECT max(id) AS id FROM notes").one().id ?? 0);
  await readBack(backend, async (back, outcome) => {
    expect(outcome).toMatchObject({ ok: true, notes: kept.length });
    // A store that kept its notes before sources has them backfilled when it reads back, so the sources and weights are left out of the comparison.
    expect((await back.store.notes.list({ limit: 100 })).map(bare)).toEqual(kept.map(bare));
    expect((await back.store.notes.add("After the storage was lost", 9_000_000_000_000, { outside: false })).id).toBeGreaterThan(given);
    expect(await back.drain()).toEqual(["drained"]);
    expect(back.posted.map(({ code }) => code)).toEqual(back.posted.map(() => "ok"));
  });
}

/** A world whose conversation holds a message, which is what a history read back is found by, and whose outbox is empty. */
async function inStartedWorld(backend: TestBackend, use: (world: World) => Promise<void>): Promise<void> {
  await inWorld(backend, async (world) => {
    await world.store.transcript.admit({ from: "person", text: "Hello", clientMessageId: "c-1" }, 500);
    expect(await world.drain()).toEqual(["drained"]);
    world.posted.length = 0;
    await use(world);
  });
}

/** A note without its sources and the weights it was given; these tests are about the rest of it (the sources' own tests hold those). */
function bare<T extends object>(note: T): Omit<T, "sources" | "importance" | "confidence"> {
  const {
    sources: _sources,
    importance: _importance,
    confidence: _confidence,
    ...rest
  } = note as T & { sources?: unknown; importance?: unknown; confidence?: unknown };
  return rest;
}

function outboxRows(storage: DurableObjectStorage): string[] {
  return storage.sql
    .exec("SELECT op, kind, record, version, apart, batch FROM outbox WHERE kind <> 'source' ORDER BY id")
    .toArray()
    .map(
      (row) =>
        `${row.op} ${localOf(String(row.record), String(row.kind))} v${row.version}${row.apart === 1 ? " apart" : ""}${row.batch === null ? "" : " sent"}`,
    );
}

function noteRows(storage: DurableObjectStorage): string[] {
  return storage.sql
    .exec("SELECT id, version, rev, gone, op FROM notes ORDER BY id")
    .toArray()
    .map((row) => `n${row.id} v${row.version} rev${row.rev} ${row.gone === null ? "kept" : "gone"} ${row.op}`);
}

describe("the sealed notes: what each change seals and sends", () => {
  it("seals a note as payload 2 under its record's first version: who wrote it, its topic and where it came from sealed with its words", async () => {
    const [words, topic] = ["cn-51ae harbour", "ct-9d20"];
    await inWorld(new TestBackend(person), async ({ storage, store }) => {
      await store.notes.add(`Keep ${words}`, 1000, { outside: false, by: "you", topic, seq: 4 });
      await store.notes.add("From a file", 2000, { outside: false, by: "import", from: "file", batch: "batch-1" });
      const storeId = String(storage.kv.get("storeId"));
      const [first, second] = store.outbox.next(100, 4_194_304).filter((change) => change.kind === "note");
      expect(first).toMatchObject({ op: "put", scope: "core", kind: "note", record: `${storeId}-n1`, version: 1 });
      expect(payloadOf(`${storeId}-n1`, 1, first?.envelope ?? new Uint8Array())).toEqual({
        v: 2,
        store: storeId,
        id: 1,
        at: 1000,
        by: "you",
        text: `Keep ${words}`,
        topic,
        seq: 4,
        rev: 1,
        sources: [{ source: expect.any(String) }],
      });
      expect(payloadOf(`${storeId}-n2`, 1, second?.envelope ?? new Uint8Array())).toMatchObject({ v: 2, by: "import", from: "file", batch: "batch-1", rev: 1 });
      const stored = dump(storage);
      for (const canary of [words, topic, "From a file"]) {
        expect(stored).not.toContain(canary);
      }
      // What rides in the clear beside the envelope: the import's id, never its source.
      expect(storage.sql.exec("SELECT id, at, version, rev, gone, op, batch FROM notes ORDER BY id").toArray()).toEqual([
        { id: 1, at: 1000, version: 1, rev: 1, gone: null, op: "put", batch: null },
        { id: 2, at: 2000, version: 1, rev: 1, gone: null, op: "put", batch: "batch-1" },
      ]);
    });
  });

  it("seals a correction as the record's next version, and the backend holds the newest words only", async () => {
    const backend = new TestBackend(person);
    await inStartedWorld(backend, async (world) => {
      const { store, storage } = world;
      await store.notes.add("Dentist: Dr Lind", 1000, { outside: false });
      await world.drain();
      await store.notes.edit(1, 1, { text: "Dentist: Dr Lindqvist", topic: "Health" }, 2000, "you");
      expect(outboxRows(storage)).toEqual(["put n1 v2"]);
      expect(wordsInStorage(storage)).not.toContain('Dr Lind"');
      expect(await world.drain()).toEqual(["drained"]);
      expect(atBackend(backend)).toEqual({ n1: "v2 Dentist: Dr Lindqvist" });
      expect(wordsAtBackend(backend)).toContain('"topic":"Health"');
      expect(wordsAtBackend(backend)).toContain('"rev":2');
      await store.notes.edit(1, 2, { topic: "" }, 3000, "you");
      await world.drain();
      expect(atBackend(backend)).toEqual({ n1: "v3 Dentist: Dr Lindqvist" });
      expect(wordsAtBackend(backend)).not.toContain("Health");
      expect(sent(world)).toEqual([["put n1 v1"], ["put n1 v2"], ["put n1 v3"]]);
      await expectReadsBack(backend, storage, store);
    });
  });

  it("lets a change made before the last one was sent take its place and its version: the replaced words leave the storage at once and never reach the backend", async () => {
    const [first, second] = ["cn-first-77c1", "cn-second-0be2"];
    const backend = new TestBackend(person);
    await inStartedWorld(backend, async (world) => {
      const { store, storage } = world;
      await store.notes.add(`Flight ${first}`, 1000, { outside: false });
      await store.notes.edit(1, 1, { text: `Flight ${second}` }, 2000, "you");
      expect(outboxRows(storage)).toEqual(["put n1 v1"]);
      expect(noteRows(storage)).toEqual(["n1 v1 rev2 kept put"]);
      expect(wordsInStorage(storage)).not.toContain(first);
      await store.notes.edit(1, 2, { text: "Flight at ten" }, 3000, "you");
      expect(wordsInStorage(storage)).not.toContain(second);
      expect(await world.drain()).toEqual(["drained"]);
      expect(sent(world)).toEqual([["put n1 v1"]]);
      expect(atBackend(backend)).toEqual({ n1: "v1 Flight at ten" });
      // The note's own version counted every change, though its record took one.
      expect(await store.notes.list({ limit: 1 })).toMatchObject([{ id: 1, version: 3, text: "Flight at ten" }]);
    });
  });

  it("removes a note: its words leave the storage at once, what is left holds none, and the backend's record becomes a deletion", async () => {
    const [words, topic] = ["cn-gone-3e9d", "ct-gone-71f0"];
    const backend = new TestBackend(person);
    await inStartedWorld(backend, async (world) => {
      const { store, storage } = world;
      await store.notes.add(`Middle ${words}`, 1000, { outside: false, by: "import", from: "paste", batch: "batch-1", topic, seq: 2 });
      await store.notes.add("Newest", 2000, { outside: false });
      await world.drain();
      expect(await store.notes.remove({ ids: [1] }, 3000)).toMatchObject([{ id: 1, version: 2, was: { text: `Middle ${words}`, topic } }]);
      const everything = `${wordsInStorage(storage)}\n${dump(storage)}`;
      expect(everything).not.toContain(words);
      expect(everything).not.toContain(topic);
      expect(outboxRows(storage)).toEqual(["delete n1 v2"]);
      expect(noteRows(storage)).toEqual(["n1 v2 rev2 gone delete", "n2 v1 rev1 kept put"]);
      // What is left for the put-back: where it came from and when it went, sealed, and not a word of it.
      const left = storage.sql.exec("SELECT record, version, sealed FROM notes WHERE id = 1").one();
      const storeId = String(storage.kv.get("storeId"));
      expect(payloadOf(String(left.record), 2, new Uint8Array(left.sealed as ArrayBuffer))).toEqual({
        v: 2,
        store: storeId,
        id: 1,
        gone: 3000,
        rev: 2,
        at: 1000,
        by: "import",
        from: "paste",
        batch: "batch-1",
        outside: true,
        seq: 2,
        // The ids of its sources stay, never a quote: they say nothing of the words.
        refs: [expect.any(String)],
      });
      expect(await world.drain()).toEqual(["drained"]);
      expect(atBackend(backend)).toEqual({ n1: "v2 deleted", n2: "v1 Newest" });
      expect(wordsAtBackend(backend)).not.toContain(words);
    });
  });

  it("sends nothing for a note removed before it was ever sent, and puts it back as its record's first version", async () => {
    const backend = new TestBackend(person);
    await inStartedWorld(backend, async (world) => {
      const { store, storage } = world;
      await store.notes.add("Never sent", 1000, { outside: false });
      await store.notes.add("Newest", 2000, { outside: false });
      await store.notes.remove({ ids: [1] }, 3000);
      expect(outboxRows(storage)).toEqual(["put n2 v1"]);
      expect(noteRows(storage)).toEqual(["n1 v1 rev2 gone none", "n2 v1 rev1 kept put"]);
      await world.drain();
      expect(atBackend(backend)).toEqual({ n2: "v1 Newest" });
      expect(await store.notes.restore(1, { text: "Never sent" }, 4000)).toMatchObject({ outcome: "done", note: { id: 1, version: 3 } });
      expect(await world.drain()).toEqual(["drained"]);
      expect(atBackend(backend)).toEqual({ n1: "v1 Never sent", n2: "v1 Newest" });
      expect(world.posted.every(({ code }) => code === "ok")).toBe(true);
    });
  });

  it("overwrites the newest id's record with what is left of it, and takes that back once a note follows: the backend holds one such at most", async () => {
    const words = "cn-newest-5a17";
    const backend = new TestBackend(person);
    await inStartedWorld(backend, async (world) => {
      const { store, storage } = world;
      for (let n = 1; n <= 3; n++) {
        await store.notes.add(n === 3 ? `Third ${words}` : `Note ${n}`, n * 1000, { outside: false });
      }
      await world.drain();
      await store.notes.remove({ ids: [3] }, 4000);
      expect(outboxRows(storage)).toEqual(["put n3 v2"]);
      expect(wordsInStorage(storage)).not.toContain(words);
      await world.drain();
      expect(atBackend(backend)).toEqual({ n1: "v1 Note 1", n2: "v1 Note 2", n3: "v2 remains" });
      expect(wordsAtBackend(backend)).not.toContain(words);
      // The id after the highest ever given, never the removed one's again.
      expect((await store.notes.add("Fourth", 5000, { outside: false })).id).toBe(4);
      expect(outboxRows(storage)).toEqual(["put n4 v1", "delete n3 v3"]);
      expect(noteRows(storage).slice(2)).toEqual(["n3 v3 rev2 gone delete", "n4 v1 rev1 kept put"]);
      await world.drain();
      expect(atBackend(backend)).toEqual({ n1: "v1 Note 1", n2: "v1 Note 2", n3: "v3 deleted", n4: "v1 Fourth" });
      // The fourth goes too: its record holds what is left now, and the third's stays a deletion.
      await store.notes.remove({ ids: [4] }, 6000);
      await world.drain();
      expect(atBackend(backend)).toMatchObject({ n3: "v3 deleted", n4: "v2 remains" });
      expect(world.posted.every(({ code }) => code === "ok")).toBe(true);
      // No record was ever written at its first version twice.
      const firsts = world.posted.flatMap(({ changes }) => changes.filter((change) => change.version === 1).map((change) => change.note));
      expect(firsts).toEqual([...new Set(firsts)]);
      await expectReadsBack(backend, storage, store);
    });
  });

  it("seals a note's day and kind of claim with it: the backend's copy holds neither in the clear, and a history reads both back", async () => {
    const backend = new TestBackend(person);
    await inStartedWorld(backend, async (world) => {
      const { store, storage } = world;
      await store.notes.add("Ana likes tea", 1000, { outside: false, by: "sylo", day: "2031-06-17", claim: "preference" });
      await world.drain();
      // What the backend holds is envelopes: neither is in them as bytes, and both are in the payload they open to.
      const raw = backend
        .recordsOf(person)
        .filter((record) => record.kind === "note")
        .map((record) => new TextDecoder("latin1").decode(record.envelope))
        .join("\n");
      expect(raw).not.toContain("2031-06-17");
      expect(raw).not.toContain("preference");
      expect(wordsAtBackend(backend)).toContain('"day":"2031-06-17"');
      expect(wordsAtBackend(backend)).toContain('"claim":"preference"');
      await readBack(backend, async (back) => {
        const read = await back.store.notes.list({ limit: 10 });
        expect(read).toEqual([expect.objectContaining({ text: "Ana likes tea", day: "2031-06-17", claim: "preference" })]);
      });
      await expectReadsBack(backend, storage, store);
    });
  });

  it("seals a told note's kind with it, and leaves told notes out of every read that does not ask for them", async () => {
    // Break: a told note (something Sylo said) listed among the person's facts, or its kind kept in the clear or lost on a history read.
    const backend = new TestBackend(person);
    await inStartedWorld(backend, async (world) => {
      const { store } = world;
      await store.notes.add("Ana likes tea", 1000, { outside: false, by: "sylo" });
      await store.notes.add("Suggested Roscioli near Campo de' Fiori in Rome", 2000, { outside: true, by: "import", told: "suggested" });
      await world.drain();
      const raw = backend
        .recordsOf(person)
        .filter((record) => record.kind === "note")
        .map((record) => new TextDecoder("latin1").decode(record.envelope))
        .join("\n");
      expect(raw).not.toContain("suggested");
      expect(wordsAtBackend(backend)).toContain('"told":"suggested"');
      expect((await store.notes.list({ limit: 10 })).map((note) => note.text)).toEqual(["Ana likes tea"]);
      expect((await store.notes.list({ limit: 10, leaveOutFaded: true })).map((note) => note.text)).toEqual(["Ana likes tea"]);
      expect((await store.notes.search("Roscioli Rome", 10)).map((note) => note.text)).toEqual([]);
      expect(await store.notes.list({ limit: 10, withTold: true })).toEqual([
        expect.objectContaining({ text: "Suggested Roscioli near Campo de' Fiori in Rome", told: "suggested", outside: true }),
        expect.objectContaining({ text: "Ana likes tea" }),
      ]);
      expect((await store.notes.search("Roscioli Rome", 10, { withTold: true })).map((note) => note.told)).toEqual(["suggested"]);
      await readBack(backend, async (back) => {
        const read = await back.store.notes.list({ limit: 10, withTold: true });
        expect(read.map((note) => note.told)).toEqual(["suggested", undefined]);
      });
    });
  });

  it("seals whether a note is short and the day it lasts until with it, a fade included: the backend holds neither in the clear, and a history reads both back", async () => {
    const backend = new TestBackend(person);
    await inStartedWorld(backend, async (world) => {
      const { store, storage } = world;
      await store.notes.add("They fly to Lisbon on Thursday", 1000, { outside: false, by: "sylo", horizon: "short", until: "2031-06-19", said: true });
      await world.drain();
      const raw = backend
        .recordsOf(person)
        .filter((record) => record.kind === "note")
        .map((record) => new TextDecoder("latin1").decode(record.envelope))
        .join("\n");
      expect(raw).not.toContain("2031-06-19");
      expect(raw).not.toContain("short");
      expect(wordsAtBackend(backend)).toContain('"horizon":"short"');
      expect(wordsAtBackend(backend)).toContain('"until":"2031-06-19"');
      expect(wordsAtBackend(backend)).toContain('"said":true');
      const [kept] = await store.notes.list({ limit: 10 });
      await store.notes.edit(kept?.id ?? 0, kept?.version ?? 0, { faded: true }, 2000, "sylo");
      await world.drain();
      await readBack(backend, async (back) => {
        expect(await back.store.notes.list({ limit: 10 })).toEqual([
          expect.objectContaining({ text: "They fly to Lisbon on Thursday", horizon: "short", until: "2031-06-19", said: true, faded: true }),
        ]);
      });
      await expectReadsBack(backend, storage, store);
    });
  });

  it("puts a note back as its record's next version, over a deletion or over what was left, with the words the device gave", async () => {
    const backend = new TestBackend(person);
    await inStartedWorld(backend, async (world) => {
      const { store, storage } = world;
      await store.notes.add("Middle", 1000, { outside: false, by: "you" });
      await store.notes.add("Newest", 2000, { outside: false });
      await world.drain();
      await store.notes.remove({ ids: [1, 2] }, 3000);
      await world.drain();
      expect(atBackend(backend)).toEqual({ n1: "v2 deleted", n2: "v2 remains" });
      await store.notes.restore(1, { text: "Middle" }, 4000);
      await store.notes.restore(2, { text: "Newest, as the device had it" }, 4000);
      expect(outboxRows(storage)).toEqual(["put n1 v3", "put n2 v3"]);
      await world.drain();
      expect(atBackend(backend)).toEqual({ n1: "v3 Middle", n2: "v3 Newest, as the device had it" });
      // Removed and put back before either was sent: the backend sees one change, the note as it is.
      await store.notes.remove({ ids: [1] }, 5000);
      expect(outboxRows(storage)).toEqual(["delete n1 v4"]);
      await store.notes.restore(1, { text: "Middle again" }, 5001);
      expect(outboxRows(storage)).toEqual(["put n1 v4"]);
      await world.drain();
      expect(atBackend(backend)).toEqual({ n1: "v4 Middle again", n2: "v3 Newest, as the device had it" });
      expect(world.posted.every(({ code }) => code === "ok")).toBe(true);
      await expectSame(world, backend);
      await expectReadsBack(backend, storage, store);
    });
  });

  it("drops what is left of a removed note once its ten minutes passed, all but the newest id's", async () => {
    await inWorld(new TestBackend(person), async ({ store, storage }) => {
      for (let n = 1; n <= 3; n++) {
        await store.notes.add(`Note ${n}`, n, { outside: false });
      }
      await store.notes.remove({ ids: [1, 3] }, 1000);
      await store.notes.edit(2, 1, { topic: "Kept" }, 1000 + NOTE_PUT_BACK_MS - 1, "you");
      expect(noteRows(storage).map((row) => row.slice(0, 2))).toEqual(["n1", "n2", "n3"]);
      await store.notes.edit(2, 2, { topic: "Still kept" }, 1000 + NOTE_PUT_BACK_MS, "you");
      expect(noteRows(storage).map((row) => row.slice(0, 2))).toEqual(["n2", "n3"]);
      // The newest's stays until a note follows it, then goes with its ten minutes long past.
      await store.notes.add("Fourth", 10 * NOTE_PUT_BACK_MS, { outside: false });
      expect(noteRows(storage).map((row) => row.slice(0, 2))).toEqual(["n2", "n4"]);
    });
  });

  it("removes an import or everything for good: a delete for each record the backend holds, no row left but the newest id's, which says nothing of it", async () => {
    const backend = new TestBackend(person);
    await inStartedWorld(backend, async (world) => {
      const { store, storage } = world;
      await store.notes.add("Typed", 1000, { outside: false, by: "you" });
      await store.notes.importLines("batch-1", "paste", ["Line one", "Line two"], 2000);
      await world.drain();
      await store.notes.add("Never sent", 3000, { outside: false });
      await store.notes.remove({ batch: "batch-1" }, 4000);
      expect(outboxRows(storage)).toEqual(["put n4 v1", "delete n2 v2", "delete n3 v2"]);
      expect(noteRows(storage)).toEqual(["n1 v1 rev1 kept put", "n4 v1 rev1 kept put"]);
      await store.notes.remove({ through: 4 }, 5000);
      // The fourth was never sent: what is left of it takes its unsent put's place, at the record's first version.
      expect(outboxRows(storage)).toEqual(["delete n2 v2", "delete n3 v2", "delete n1 v2", "put n4 v1"]);
      expect(noteRows(storage)).toEqual(["n4 v1 rev2 gone put"]);
      const left = storage.sql.exec("SELECT record, sealed FROM notes WHERE id = 4").one();
      expect(Object.keys(payloadOf(String(left.record), 1, new Uint8Array(left.sealed as ArrayBuffer))).sort()).toEqual(["gone", "id", "rev", "store", "v"]);
      expect(wordsInStorage(storage)).not.toMatch(/Typed|Line|Never sent/);
      expect(await world.drain()).toEqual(["drained"]);
      expect(atBackend(backend)).toEqual({ n1: "v2 deleted", n2: "v2 deleted", n3: "v2 deleted", n4: "v1 remains" });
      expect(wordsAtBackend(backend)).not.toMatch(/Typed|Line|Never sent/);
      await expectReadsBack(backend, storage, store);
    });
  });

  it("changes nothing without a key: every change is refused, a removal for good included, and what was kept stays", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const keys = new SyloKeys(cryptoModule, "local", person.account, state.storage);
      const frame = person.session(keys.activationKey);
      expect(await keys.openSession(bytes(frame.intent), bytes(frame.sealedKeys), async () => person.heads)).toMatchObject({ ok: true });
      await new SealedStore(state.storage, keys).notes.add("Kept", 1000, { outside: false });
      const before = [noteRows(state.storage), outboxRows(state.storage)];
      keys.destroy();
      const locked = new SyloKeys(cryptoModule, "local", person.account, state.storage);
      await locked.loadChain(async () => person.heads);
      const { notes } = new SealedStore(state.storage, locked);
      await expect(notes.add("More", 2000, { outside: false })).rejects.toThrow(SealedStoreLocked);
      await expect(notes.edit(1, 1, { text: "Changed" }, 2000, "you")).rejects.toThrow(SealedStoreLocked);
      await expect(notes.remove({ ids: [1] }, 2000)).rejects.toThrow(SealedStoreLocked);
      await expect(notes.remove({ through: 1 }, 2000)).rejects.toThrow(SealedStoreLocked);
      // At a version, whether the note named is kept, at another version, or was never kept: none is looked at without a key.
      await expect(notes.removeSeen([{ id: 1, version: 1 }], 2000)).rejects.toThrow(SealedStoreLocked);
      await expect(notes.removeSeen([{ id: 1, version: 9 }], 2000)).rejects.toThrow(SealedStoreLocked);
      await expect(notes.removeSeen([{ id: 99, version: 1 }], 2000)).rejects.toThrow(SealedStoreLocked);
      await expect(notes.remove({ batch: "batch-1" }, 2000)).rejects.toThrow(SealedStoreLocked);
      await expect(notes.importLines("batch-1", "paste", ["A line"], 2000)).rejects.toThrow(SealedStoreLocked);
      await expect(notes.list({ limit: 10 })).rejects.toThrow(SealedStoreLocked);
      expect(await notes.count()).toBe(1);
      expect([noteRows(state.storage), outboxRows(state.storage)]).toEqual(before);
    });
  });
});

describe("the sealed notes: a changeset already made that carries a note's words", () => {
  /** A note whose first changeset the backend couldn't be reached for, so it waits with its body; `applied` says the backend took it all the same. */
  async function withHeldAdd(
    backend: TestBackend,
    how: { readonly applied: boolean; readonly newest: boolean },
    use: (world: World, words: string) => Promise<void>,
  ): Promise<void> {
    const words = "cn-made-6b1d";
    await inStartedWorld(backend, async (world) => {
      const { store } = world;
      await store.notes.add(`Secret ${words}`, 1000, { outside: false, by: "you", topic: `Topic ${words}` });
      if (!how.newest) {
        await store.notes.add("Newest", 1500, { outside: false });
      }
      await store.transcript.admit({ from: "person", text: "In the same changeset", clientMessageId: "c-made" }, 1600);
      world.script.push({ ok: false, status: 0, code: "unreachable" });
      expect(await world.send()).toBe("held");
      if (how.applied) {
        // The backend took the changeset, and its answer never came.
        expect(await world.reach.changeset(world.session, world.posted[0]?.body ?? new Uint8Array())).toMatchObject({ ok: true });
      }
      await use(world, words);
      // Whatever came between, the message of that changeset is at the backend once, and the store's notes are the backend's.
      expect(backend.recordsOf(person).filter((record) => record.kind === "message")).toHaveLength(2);
      await expectSame(world, backend);
      await expectReadsBack(backend, world.storage, world.store);
    });
  }

  it("puts what is left of a removed note in the place of its words there: they leave the storage at once and are never posted again", async () => {
    const backend = new TestBackend(person);
    await withHeldAdd(backend, { applied: false, newest: true }, async (world, words) => {
      const { store, storage } = world;
      expect(wordsInStorage(storage)).toContain(words);
      await store.notes.remove({ ids: [1] }, 2000);
      // The changeset still waits, with the same changes under the same key; its body holds what is left, and no word.
      expect(outboxRows(storage)).toEqual(["put n1 v1 sent", "put message v1 sent"]);
      expect(noteRows(storage)).toEqual(["n1 v1 rev2 gone put"]);
      expect(`${wordsInStorage(storage)}\n${dump(storage)}`).not.toContain(words);
      expect(await world.drain()).toEqual(["drained"]);
      expect(sent(world)).toEqual([
        ["put n1 v1", "put message v1"],
        ["put n1 v1", "put message v1"],
      ]);
      expect(keyOf(world.posted[1]?.body)).toBe(keyOf(world.posted[0]?.body));
      expect(world.posted[1]?.body).not.toEqual(world.posted[0]?.body);
      expect(wordsPosted(world, 1)).not.toContain(words);
      expect(atBackend(backend)).toEqual({ n1: "v1 remains" });
    });
  });

  it("puts what is left there for a note that isn't the newest too, and its delete follows: the backend never holds its words", async () => {
    const backend = new TestBackend(person);
    await withHeldAdd(backend, { applied: false, newest: false }, async (world, words) => {
      const { store, storage } = world;
      await store.notes.remove({ ids: [1] }, 2000);
      expect(outboxRows(storage)).toEqual(["put n1 v1 sent", "put n2 v1 sent", "put message v1 sent", "delete n1 v2"]);
      expect(noteRows(storage)).toEqual(["n1 v2 rev2 gone delete", "n2 v1 rev1 kept put"]);
      expect(`${wordsInStorage(storage)}\n${dump(storage)}`).not.toContain(words);
      expect(await world.drain()).toEqual(["drained"]);
      expect(wordsPosted(world, 1)).not.toContain(words);
      expect(atBackend(backend)).toEqual({ n1: "v2 deleted", n2: "v1 Newest" });
      // Put back, it follows the deletion.
      expect(await store.notes.restore(1, { text: "Back" }, 2001)).toMatchObject({ outcome: "done", note: { id: 1, by: "you", version: 3 } });
      expect(await world.drain()).toEqual(["drained"]);
      expect(atBackend(backend)).toEqual({ n1: "v3 Back", n2: "v1 Newest" });
    });
  });

  it("puts what is left there for a note removed for good, which keeps no row: the delete follows it", async () => {
    const backend = new TestBackend(person);
    await withHeldAdd(backend, { applied: false, newest: false }, async (world, words) => {
      const { store, storage } = world;
      await store.notes.remove({ through: 1 }, 2000);
      expect(outboxRows(storage)).toEqual(["put n1 v1 sent", "put n2 v1 sent", "put message v1 sent", "delete n1 v2"]);
      expect(noteRows(storage)).toEqual(["n2 v1 rev1 kept put"]);
      expect(`${wordsInStorage(storage)}\n${dump(storage)}`).not.toContain(words);
      expect(await world.drain()).toEqual(["drained"]);
      expect(wordsPosted(world, 1)).not.toContain(words);
      expect(atBackend(backend)).toEqual({ n1: "v2 deleted", n2: "v1 Newest" });
    });
  });

  it("puts a correction there under the same version, so the words it replaced are never posted again, and a second correction after it", async () => {
    const backend = new TestBackend(person);
    await withHeldAdd(backend, { applied: false, newest: false }, async (world, words) => {
      const { store, storage } = world;
      await store.notes.edit(1, 1, { text: "Corrected once", topic: "" }, 2000, "you");
      expect(outboxRows(storage)).toEqual(["put n1 v1 sent", "put n2 v1 sent", "put message v1 sent"]);
      expect(noteRows(storage)).toEqual(["n1 v1 rev2 kept put", "n2 v1 rev1 kept put"]);
      expect(`${wordsInStorage(storage)}\n${dump(storage)}`).not.toContain(words);
      await store.notes.edit(1, 2, { text: "Corrected twice" }, 3000, "you");
      expect(outboxRows(storage)).toEqual(["put n1 v1 sent", "put n2 v1 sent", "put message v1 sent"]);
      expect(wordsInStorage(storage)).not.toContain("Corrected once");
      expect(await world.drain()).toEqual(["drained"]);
      expect(world.posted).toHaveLength(2);
      expect(wordsPosted(world, 1)).not.toMatch(new RegExp(`${words}|Corrected once`));
      expect(atBackend(backend)).toEqual({ n1: "v1 Corrected twice", n2: "v1 Newest" });
      expect(await store.notes.list({ limit: 1, before: 2 })).toMatchObject([{ id: 1, version: 3, text: "Corrected twice" }]);
    });
  });

  it("puts a note that was removed and put back before the backend answered there as it came back", async () => {
    const backend = new TestBackend(person);
    await withHeldAdd(backend, { applied: false, newest: false }, async (world, words) => {
      const { store, storage } = world;
      await store.notes.remove({ ids: [1] }, 2000);
      expect(await store.notes.restore(1, { text: "Back, in other words" }, 2001)).toMatchObject({ outcome: "done", note: { id: 1, version: 3 } });
      expect(outboxRows(storage)).toEqual(["put n1 v1 sent", "put n2 v1 sent", "put message v1 sent"]);
      expect(noteRows(storage)).toEqual(["n1 v1 rev3 kept put", "n2 v1 rev1 kept put"]);
      expect(await world.drain()).toEqual(["drained"]);
      expect(wordsPosted(world, 1)).not.toContain(words);
      expect(atBackend(backend)).toEqual({ n1: "v1 Back, in other words", n2: "v1 Newest" });
    });
  });

  it.for([
    {
      name: "a correction",
      newest: false,
      change: (world: World) => world.store.notes.edit(1, 1, { text: "Corrected", topic: "" }, 2000, "you"),
      held: "v2 Corrected",
    },
    { name: "the newest note's removal", newest: true, change: (world: World) => world.store.notes.remove({ ids: [1] }, 2000), held: "v2 remains" },
    { name: "another note's removal", newest: false, change: (world: World) => world.store.notes.remove({ ids: [1] }, 2000), held: "v2 deleted" },
    { name: "a removal for good", newest: false, change: (world: World) => world.store.notes.remove({ through: 1 }, 2000), held: "v2 deleted" },
  ])(
    "writes $name after the words when the backend had taken that changeset, its answer lost: another body under its key is refused, and says so",
    async ({ newest, change, held }) => {
      const backend = new TestBackend(person);
      await withHeldAdd(backend, { applied: true, newest }, async (world, words) => {
        const { storage } = world;
        expect(wordsAtBackend(backend)).toContain(words);
        await change(world);
        expect(`${wordsInStorage(storage)}\n${dump(storage)}`).not.toContain(words);
        expect(await world.drain()).toEqual(["drained"]);
        expect(world.posted.map(({ code }) => code)).toEqual(["unreachable", "id_reused", "ok"]);
        expect(keyOf(world.posted[1]?.body)).toBe(keyOf(world.posted[0]?.body));
        expect(wordsPosted(world, 1)).not.toContain(words);
        expect(atBackend(backend)).toEqual({ n1: held, ...(newest ? {} : { n2: "v1 Newest" }) });
        expect(wordsAtBackend(backend)).not.toContain(words);
      });
    },
  );

  it("writes a correction and a removal after the words when they were made while the changeset was on its way, and the backend took the body before", async () => {
    const backend = new TestBackend(person);
    const words = "cn-flight-90aa";
    await inStartedWorld(backend, async (world) => {
      const { store, storage } = world;
      await store.notes.add(`Secret ${words}`, 1000, { outside: false });
      await store.notes.add(`Another ${words}`, 1200, { outside: false });
      await store.notes.add("Newest", 1500, { outside: false });
      await store.transcript.admit({ from: "person", text: "In the same changeset", clientMessageId: "c-flight" }, 1600);
      const codes: string[] = [];
      const outcome = await sendOutbox(store.outbox, async (body) => {
        const answer = await world.reach.changeset(world.session, body);
        codes.push(answer.ok ? "ok" : answer.code);
        if (codes.length === 1) {
          // Both come after the backend applied the changeset and before its answer is taken.
          await store.notes.edit(1, 1, { text: "Corrected" }, 2000, "you");
          await store.notes.remove({ ids: [2] }, 2000);
          expect(wordsInStorage(storage)).not.toContain(words);
        }
        return answer;
      });
      expect(outcome).toBe("drained");
      expect(codes).toEqual(["ok", "ok"]);
      expect(atBackend(backend)).toEqual({ n1: "v2 Corrected", n2: "v2 deleted", n3: "v1 Newest" });
      expect(wordsAtBackend(backend)).not.toContain(words);
      expect(backend.recordsOf(person).filter((record) => record.kind === "message")).toHaveLength(2);
      await expectSame(world, backend);
      await expectReadsBack(backend, storage, store);
    });
  });

  it("sends the body made since when the one before was refused while a note in it changed: nothing of it is dropped for that answer", async () => {
    const backend = new TestBackend(person);
    await inStartedWorld(backend, async (world) => {
      const { store, storage } = world;
      await store.notes.add("Old words", 1000, { outside: false });
      await store.transcript.admit({ from: "person", text: "In the same changeset", clientMessageId: "c-flight" }, 1600);
      const codes: string[] = [];
      const outcome = await sendOutbox(store.outbox, async (body) => {
        if (codes.length === 0) {
          codes.push("wrong_epoch");
          await store.notes.edit(1, 1, { text: "New words" }, 2000, "you");
          return { ok: false, status: 400, code: "wrong_epoch" };
        }
        const answer = await world.reach.changeset(world.session, body);
        codes.push(answer.ok ? "ok" : answer.code);
        return answer;
      });
      expect(outcome).toBe("drained");
      expect(codes).toEqual(["wrong_epoch", "ok"]);
      expect(atBackend(backend)).toEqual({ n1: "v1 New words" });
      expect(backend.recordsOf(person).filter((record) => record.kind === "message")).toHaveLength(2);
      await expectReadsBack(backend, storage, store);
    });
  });

  it("keeps the changeset as it is when the body before was applied and no key seals the note again, and settles it once one is held", async () => {
    const backend = new TestBackend(person);
    await withHeldAdd(backend, { applied: true, newest: false }, async (world, words) => {
      const { storage, store } = world;
      await store.notes.edit(1, 1, { text: "Corrected" }, 2000, "you");
      const before = [noteRows(storage), outboxRows(storage)];
      const locked = new SyloKeys(cryptoModule, "local", person.account, storage);
      await locked.loadChain(async () => person.heads);
      const post = (body: Uint8Array) => world.reach.changeset(world.session, body);
      expect(await sendOutbox(new SealedStore(storage, locked).outbox, post)).toBe("held");
      expect([noteRows(storage), outboxRows(storage)]).toEqual(before);
      expect(wordsAtBackend(backend)).toContain(words);
      expect(await world.drain()).toEqual(["drained"]);
      expect(atBackend(backend)).toEqual({ n1: "v2 Corrected", n2: "v1 Newest" });
    });
  });

  it.for([
    { applied: true, ends: { n1: "v2 deleted", n2: "v2 Newest" } },
    { applied: false, ends: { n2: "v1 Newest" } },
  ])(
    "ends with the backend holding no word of a removed note when the body made since is refused for good, the one before applied ($applied) or not",
    async ({ applied, ends }) => {
      const backend = new TestBackend(person);
      await withHeldAdd(backend, { applied, newest: false }, async (world, words) => {
        const { store, storage } = world;
        await store.notes.remove({ ids: [1] }, 2000);
        // A refusal that comes before the backend looks for the changeset's key says nothing of whether the body before was applied.
        world.script.push({ ok: false, status: 400, code: "invalid_request" });
        await world.drain();
        expect(store.outbox.size()).toBe(0);
        expect(atBackend(backend)).toEqual(ends);
        expect(wordsAtBackend(backend)).not.toContain(words);
        expect(wordsPosted(world, 1)).not.toContain(words);
        expect(noteRows(storage)[0]).toBe(applied ? "n1 v2 rev2 gone delete" : "n1 v1 rev2 gone none");
        // The message of that changeset was dropped by that refusal, as any other kind's is; here it is sent again so the checks after hold.
        if (!applied) {
          const message = backend.recordsOf(person).filter((record) => record.kind === "message");
          expect(message).toHaveLength(1);
          await store.transcript.admit({ from: "person", text: "Another", clientMessageId: "c-another" }, 3000);
          await world.drain();
        }
      });
    },
  );

  it("lets the other changes of a body made again go in a new changeset when the backend refuses one for its version, as any changeset's do", async () => {
    const backend = new TestBackend(person);
    await withHeldAdd(backend, { applied: false, newest: false }, async (world) => {
      const { store, storage } = world;
      await store.notes.edit(1, 1, { text: "Corrected" }, 2000, "you");
      expect(
        storage.sql
          .exec("SELECT retaken FROM outbox WHERE kind <> 'source' ORDER BY id")
          .toArray()
          .map((row) => row.retaken),
      ).toEqual([1, 0, 0]);
      // The backend holds the second note already, so its put doesn't follow; the changeset after that one can't be reached.
      const second = storage.sql.exec("SELECT record, envelope FROM outbox WHERE kind <> 'source' ORDER BY id").toArray()[1];
      const body = new TextEncoder().encode(
        JSON.stringify({
          id: encodeBase64url(crypto.getRandomValues(new Uint8Array(16))),
          changes: [
            {
              op: "put",
              scope: "core",
              kind: "note",
              id: second?.record,
              version: 1,
              envelope: encodeBase64url(new Uint8Array(second?.envelope as ArrayBuffer)),
            },
          ],
        }),
      );
      expect(await world.reach.changeset(world.session, body)).toMatchObject({ ok: true });
      world.posted.length = 0;
      let posts = 0;
      const post = async (changeset: Uint8Array): Promise<BackendAnswer<unknown>> => {
        posts += 1;
        return posts === 1 ? world.reach.changeset(world.session, changeset) : { ok: false, status: 0, code: "unreachable" };
      };
      expect(await sendOutbox(store.outbox, post)).toBe("held");
      // Its put followed and so ended; the others wait in a changeset of their own, none of them marked as made again.
      expect(outboxRows(storage)).toEqual(["put n1 v1 sent", "put message v1 sent", "put n2 v2 sent"]);
      expect(
        storage.sql
          .exec("SELECT retaken FROM outbox WHERE kind <> 'source' ORDER BY id")
          .toArray()
          .map((row) => row.retaken),
      ).toEqual([0, 0, 0]);
      expect(await world.drain()).toEqual(["drained"]);
      expect(atBackend(backend)).toEqual({ n1: "v1 Corrected", n2: "v2 Newest" });
    });
  });

  it("leaves a note's put in a changeset more room than any note's envelope takes, so what the note becomes always fits in its place", async () => {
    await inWorld(new TestBackend(person), async ({ store, storage }) => {
      // The longest words, topic, subjects, source, batch and numbers a note holds, each character at its longest once sealed. A topic
      // holds no control character, so its longest is half a surrogate pair, which seals as a six-byte escape too. A subject's name holds
      // neither, nor half a pair, so its longest character is one outside the basic plane, four bytes; three subjects are three such
      // names that differ, each of the longest kind.
      const about = ["\u{1F994}", "\u{1F98A}", "\u{1F989}"].map((each) => ({ name: each.repeat(48), kind: "decision" as const }));
      const longest = { by: "import", topic: "\ud83e".repeat(48), about, from: "f".repeat(32), batch: "b".repeat(64), seq: Number.MAX_SAFE_INTEGER } as const;
      await store.notes.add("\u0001".repeat(2000), Number.MAX_SAFE_INTEGER, { outside: false, ...longest });
      await store.notes.edit(1, 1, { text: "\u0002".repeat(2000) }, Number.MAX_SAFE_INTEGER, "import");
      const [put] = store.outbox.next(100, 4_194_304).filter((change) => change.kind === "note");
      expect(put?.envelope.length).toBeGreaterThan(12_000);
      expect(put?.envelope.length).toBeLessThan(NOTE_ROOM);
      await store.notes.remove({ ids: [1] }, Number.MAX_SAFE_INTEGER);
      expect(Number(storage.sql.exec("SELECT length(sealed) AS size FROM notes").one().size)).toBeLessThan(NOTE_ROOM);
      // Three short notes: each counts as that room, so a changeset with room for two takes two; a message counts as it is.
      await store.notes.add("One", 1000, { outside: false });
      await store.notes.add("Two", 2000, { outside: false });
      await store.notes.add("Three", 2500, { outside: false });
      await store.transcript.admit({ from: "person", text: "A message", clientMessageId: "c-room" }, 3000);
      // The two sources the notes cite (the long one's import and the short ones' conversation) go first, each counted as its own room.
      const room = SOURCE_ROOM * 2;
      expect(store.outbox.next(100, room + NOTE_ROOM * 2).map((change) => change.kind)).toEqual(["source", "source", "note", "note"]);
      expect(store.outbox.next(100, room + NOTE_ROOM * 3).map((change) => change.kind)).toEqual(["source", "source", "note", "note", "note"]);
      expect(store.outbox.next(100, room + NOTE_ROOM * 3 + 1024).map((change) => change.kind)).toEqual(["source", "source", "note", "note", "note", "message"]);
    });
  });

  it("sends a changeset made without that room as it was when what the note becomes might not fit, and the change after it", async () => {
    const backend = new TestBackend(person);
    await inStartedWorld(backend, async (world) => {
      const { store, storage } = world;
      await store.notes.add("Flight at nine", 1000, { outside: false });
      const [put] = store.outbox.next(100, 4_194_304).filter((change) => change.kind === "note");
      // A changeset as full as the route takes, as code from before the room was left could make one: the note's put and three large records.
      const large = new Uint8Array(1_398_000);
      const ids = [put?.id ?? 0];
      for (let n = 1; n <= 3; n++) {
        const row = storage.sql.exec(
          "INSERT INTO outbox (scope, kind, record, version, envelope) VALUES ('conversation', 'message', ?, 1, ?) RETURNING id",
          `large-${n}`,
          large,
        );
        ids.push(Number(row.one().id));
      }
      store.outbox.hold("made-before", new TextEncoder().encode("as it was"), ids);
      await store.notes.remove({ ids: [1] }, 2000);
      expect(outboxRows(storage)).toEqual(["put n1 v1 sent", "put message v1 sent", "put message v1 sent", "put message v1 sent", "put n1 v2"]);
      expect(new TextDecoder().decode(store.outbox.batch()?.body)).toBe("as it was");
      expect(store.outbox.retaken("made-before")).toBe(false);
    });
  });
});

describe("the sealed notes: a store from before notes could change", () => {
  it("upgrades in place with nothing lost: its notes read as your Sylo's, never changed, and change, go and come back like any other", async () => {
    const backend = new TestBackend(person);
    await inStartedWorld(backend, async (world) => {
      const { storage, keys } = world;
      const storeId = String(storage.kv.get("storeId"));
      // A store from before has no stamp: the columns migrate only when none says this schema already ran.
      storage.kv.delete(SCHEMA_STAMP_KEY);
      // The tables as that store made them, and its notes as it sealed them: payload 1 under the record's only version.
      storage.sql.exec("DROP TABLE notes");
      storage.sql.exec("DROP TABLE outbox");
      storage.sql.exec("CREATE TABLE notes (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, record TEXT NOT NULL UNIQUE, sealed BLOB NOT NULL)");
      storage.sql.exec(
        "CREATE TABLE outbox (id INTEGER PRIMARY KEY AUTOINCREMENT, op TEXT NOT NULL DEFAULT 'put' CHECK (op IN ('put', 'delete')), scope TEXT NOT NULL, " +
          "kind TEXT NOT NULL, record TEXT NOT NULL, version INTEGER NOT NULL, envelope BLOB NOT NULL, batch TEXT)",
      );
      const old = ["Dentist: Dr Lind", "Passport expires in May", "Gate code 4417"];
      const taken: object[] = [];
      for (const [index, text] of old.entries()) {
        const [id, record] = [index + 1, `${storeId}-n${index + 1}`];
        const sealed = keys.seal(
          { use: "record", scope: "core", kind: "note", id: record, version: 1 },
          new TextEncoder().encode(JSON.stringify({ v: 1, store: storeId, id, at: id * 1000, text })),
        );
        storage.sql.exec("INSERT INTO notes (id, at, record, sealed) VALUES (?, ?, ?, ?)", id, id * 1000, record, sealed);
        // The first two reached the backend then; the third still waits in that store's outbox.
        if (id < 3) {
          taken.push({ op: "put", scope: "core", kind: "note", id: record, version: 1, envelope: encodeBase64url(sealed) });
        } else {
          storage.sql.exec("INSERT INTO outbox (scope, kind, record, version, envelope) VALUES ('core', 'note', ?, 1, ?)", record, sealed);
        }
      }
      const changeset = { id: encodeBase64url(crypto.getRandomValues(new Uint8Array(16))), changes: taken };
      expect(await world.reach.changeset(world.session, new TextEncoder().encode(JSON.stringify(changeset)))).toMatchObject({ ok: true });

      const upgraded = new SealedStore(storage, keys);
      expect(await upgraded.notes.count()).toBe(3);
      expect((await upgraded.notes.list({ limit: 10 })).map(bare)).toEqual([
        { id: 3, at: 3000, by: "sylo", text: "Gate code 4417", version: 1 },
        { id: 2, at: 2000, by: "sylo", text: "Passport expires in May", version: 1 },
        { id: 1, at: 1000, by: "sylo", text: "Dentist: Dr Lind", version: 1 },
      ]);
      expect(await upgraded.notes.search("passport", 10)).toHaveLength(1);
      expect(noteRows(storage)).toEqual(["n1 v1 rev1 kept put", "n2 v1 rev1 kept put", "n3 v1 rev1 kept put"]);
      // Opening it again adds nothing twice.
      const again = new SealedStore(storage, keys);
      expect(await again.notes.edit(1, 1, { text: "Dentist: Dr Lindqvist" }, 5000, "you")).toMatchObject({
        outcome: "done",
        note: { id: 1, at: 1000, by: "you", changed: 5000, version: 2 },
      });
      await again.notes.remove({ ids: [2, 3] }, 6000);
      expect((await again.notes.add("After the upgrade", 7000, { outside: false })).id).toBe(4);
      expect(await again.notes.restore(2, { text: "Passport expires in May" }, 7001)).toMatchObject({
        outcome: "done",
        note: { id: 2, by: "sylo", version: 3 },
      });
      const send = () => sendOutbox(again.outbox, async (body) => world.reach.changeset(world.session, body));
      expect(await send()).toBe("drained");
      // The third was never sent by the old store, so nothing of it is. The second's removal never left either: its return took its place.
      expect(atBackend(backend)).toEqual({ n1: "v2 Dentist: Dr Lindqvist", n2: "v2 Passport expires in May", n4: "v1 After the upgrade" });
      expect(noteRows(storage)).toEqual(["n1 v2 rev2 kept put", "n2 v2 rev3 kept put", "n3 v1 rev2 gone none", "n4 v1 rev1 kept put"]);
      expect(texts(await again.notes.list({ limit: 10 }))).toEqual(["After the upgrade", "Passport expires in May", "Dentist: Dr Lindqvist"]);
      await expectReadsBack(backend, storage, again);
    });
  });
});

describe("the sealed notes: a lost storage reads them back", () => {
  it("brings back each note at the version the backend holds, its newest words only, and writes the next version on from it", async () => {
    const backend = new TestBackend(person);
    await inStartedWorld(backend, async (world) => {
      const { store } = world;
      await store.notes.add("Dentist: Dr Lind", 1000, { outside: false, by: "you", topic: "Health" });
      await store.notes.importLines("batch-1", "file", ["Prefers window seats"], 2000);
      await world.drain();
      await store.notes.edit(1, 1, { text: "Dentist: Dr Lindqvist" }, 3000, "sylo");
      await world.drain();
      await store.notes.edit(1, 2, { text: "Dentist: Dr Lindqvist, Tuesdays" }, 4000, "you");
      await world.drain();
    });
    await readBack(backend, async (world, outcome) => {
      const { store, storage } = world;
      expect(outcome).toMatchObject({ ok: true, notes: 2 });
      expect((await store.notes.list({ limit: 10 })).map(bare)).toEqual([
        { id: 2, at: 2000, by: "import", text: "Prefers window seats", from: "file", batch: "batch-1", outside: true, version: 1 },
        { id: 1, at: 1000, by: "you", text: "Dentist: Dr Lindqvist, Tuesdays", changed: 4000, topic: "Health", version: 3, sensitive: true },
      ]);
      expect(await store.notes.search("Lind", 10)).toHaveLength(1);
      expect(noteRows(storage)).toEqual(["n1 v3 rev3 kept put", "n2 v1 rev1 kept put"]);
      expect(store.outbox.size()).toBe(0);
      // The import is still found by its id, and the next change of each record follows what the backend holds.
      await store.notes.edit(1, 3, { topic: "" }, 5000, "you");
      expect((await store.notes.add("Since", 6000, { outside: false })).id).toBe(3);
      expect(await store.notes.remove({ batch: "batch-1" }, 7000)).toEqual([{ id: 2, version: 2 }]);
      expect(await world.drain()).toEqual(["drained"]);
      expect(sent(world)).toEqual([["put n1 v4", "put n3 v1", "delete n2 v2"]]);
      expect(atBackend(backend)).toEqual({ n1: "v4 Dentist: Dr Lindqvist, Tuesdays", n2: "v2 deleted", n3: "v1 Since" });
    });
  });

  it("never brings back a removed note, nor gives its id again: not a middle one's, and not the newest's, whose record's first version was written once", async () => {
    const words = "cn-removed-88d4";
    const backend = new TestBackend(person);
    await inStartedWorld(backend, async (world) => {
      const { store } = world;
      await store.notes.add("First", 1000, { outside: false });
      await store.notes.add(`Middle ${words}`, 2000, { outside: false });
      await store.notes.add("Third", 3000, { outside: false });
      await store.notes.add(`Newest ${words}`, 4000, { outside: false });
      await world.drain();
      await store.notes.remove({ ids: [2, 4] }, 5000);
      await world.drain();
      expect(atBackend(backend)).toEqual({ n1: "v1 First", n2: "v2 deleted", n3: "v1 Third", n4: "v2 remains" });
    });
    await readBack(backend, async (world, outcome) => {
      const { store, storage } = world;
      expect(outcome).toMatchObject({ ok: true, notes: 2 });
      expect(texts(await store.notes.list({ limit: 10 }))).toEqual(["Third", "First"]);
      expect(await store.notes.count()).toBe(2);
      expect(`${wordsInStorage(storage)}\n${dump(storage)}`).not.toContain(words);
      expect(noteRows(storage)).toEqual(["n1 v1 rev1 kept put", "n3 v1 rev1 kept put", "n4 v2 rev2 gone put"]);
      expect(store.outbox.size()).toBe(0);
      // The next note takes the id after the removed newest: its own record, at its first version, which the backend takes.
      expect((await store.notes.add("Fifth", 6000, { outside: false })).id).toBe(5);
      expect(await world.drain()).toEqual(["drained"]);
      expect(sent(world)).toEqual([["put n5 v1", "delete n4 v3"]]);
      expect(atBackend(backend)).toEqual({ n1: "v1 First", n2: "v2 deleted", n3: "v1 Third", n4: "v3 deleted", n5: "v1 Fifth" });
    });
    // And again, now that a note followed: what was left of the fourth is gone from the backend, and nothing of it comes back.
    await readBack(backend, async ({ store, storage }) => {
      expect(texts(await store.notes.list({ limit: 10 }))).toEqual(["Fifth", "Third", "First"]);
      expect(noteRows(storage)).toEqual(["n1 v1 rev1 kept put", "n3 v1 rev1 kept put", "n5 v1 rev1 kept put"]);
      expect((await store.notes.add("Sixth", 7000, { outside: false })).id).toBe(6);
    });
  });

  it("puts back a newest note removed less than ten minutes before the storage was lost, and no other", async () => {
    const backend = new TestBackend(person);
    await inStartedWorld(backend, async (world) => {
      await world.store.notes.add("First", 1000, { outside: false });
      await world.store.notes.add("Newest", 2000, { outside: false, by: "you", topic: "Trips" });
      await world.drain();
      await world.store.notes.remove({ ids: [1, 2] }, 3000);
      await world.drain();
    });
    await readBack(backend, async (world) => {
      const { store } = world;
      expect(await store.notes.count()).toBe(0);
      expect(await store.notes.restore(1, { text: "First" }, 3001)).toEqual({ outcome: "gone" });
      expect(await store.notes.restore(2, { text: "Newest", topic: "Trips" }, 3001)).toMatchObject({
        outcome: "done",
        note: { id: 2, at: 2000, by: "you", text: "Newest", topic: "Trips", version: 3 },
      });
      expect(await world.drain()).toEqual(["drained"]);
      expect(atBackend(backend)).toEqual({ n1: "v2 deleted", n2: "v3 Newest" });
    });
  });

  it("takes back from the backend what was left of a note that is no longer the newest, when the storage was lost before its delete was sent", async () => {
    const backend = new TestBackend(person);
    await inStartedWorld(backend, async (world) => {
      const { store } = world;
      await store.notes.add("First", 1000, { outside: false });
      await world.drain();
      await store.notes.remove({ ids: [1] }, 2000);
      await world.drain();
      await store.notes.add("Second", 3000, { outside: false });
      // Only the new note's put is taken: the storage is lost with the delete of what was left of the first still waiting.
      const [put] = store.outbox.next(1, 4_194_304);
      const body = new TextEncoder().encode(
        JSON.stringify({
          id: encodeBase64url(crypto.getRandomValues(new Uint8Array(16))),
          changes: [{ op: "put", scope: "core", kind: "note", id: put?.record, version: 1, envelope: encodeBase64url(put?.envelope ?? new Uint8Array()) }],
        }),
      );
      expect(await world.reach.changeset(world.session, body)).toMatchObject({ ok: true });
      expect(atBackend(backend)).toEqual({ n1: "v2 remains", n2: "v1 Second" });
    });
    await readBack(backend, async (world) => {
      expect(noteRows(world.storage)).toEqual(["n2 v1 rev1 kept put"]);
      expect(outboxRows(world.storage)).toEqual(["delete n1 v3"]);
      expect(await world.drain()).toEqual(["drained"]);
      expect(atBackend(backend)).toEqual({ n1: "v3 deleted", n2: "v1 Second" });
    });
  });

  it("gives no new note the id of a record the backend lists but this session couldn't open, and leaves that record as it is", async () => {
    const backend = new TestBackend(person);
    await inStartedWorld(backend, async (world) => {
      for (let n = 1; n <= 3; n++) {
        await world.store.notes.add(`Note ${n}`, n * 1000, { outside: false });
      }
      await world.drain();
    });
    // The newest note's record holds an envelope that doesn't open as its own, as one sealed to an epoch the session doesn't name wouldn't.
    const [second, third] = [...backend.records].filter(([, record]) => record.kind === "note" && /-n[23]$/.test(record.id));
    if (second === undefined || third === undefined) {
      throw new Error("the backend holds no such notes");
    }
    backend.records.set(third[0], { ...third[1], envelope: second[1].envelope });
    await readBack(backend, async (world, outcome) => {
      expect(outcome).toMatchObject({ ok: true, notes: 2 });
      expect(texts(await world.store.notes.list({ limit: 10 }))).toEqual(["Note 2", "Note 1"]);
      // A store opened again on that storage still knows the id was given.
      const again = new SealedStore(world.storage, world.keys);
      expect((await again.notes.add("After the one that didn't open", 5000, { outside: false })).id).toBe(4);
      expect(await world.drain()).toEqual(["drained"]);
      expect(sent(world)).toEqual([["put n4 v1"]]);
      expect(backend.records.get(third[0])).toMatchObject({ version: 1, envelope: second[1].envelope });
    });
  });

  it("leaves an earlier store's notes where they are: none comes back into the newest store, and none of their ids is kept from it", async () => {
    const backend = new TestBackend(person);
    await inStartedWorld(backend, async (world) => {
      for (let n = 1; n <= 3; n++) {
        await world.store.notes.add(`Earlier store's note ${n}`, n * 1000, { outside: false });
      }
      await world.drain();
    });
    // A storage that started over without reading that history back, as after a fresh start: a store of its own, written in since.
    await inWorld(backend, async (world) => {
      await world.store.transcript.admit({ from: "person", text: "Hello again", clientMessageId: "c-2" }, 50_000);
      await world.store.notes.add("Newest store's note", 51_000, { outside: false });
      expect(await world.drain()).toEqual(["drained"]);
    });
    await readBack(backend, async (world, outcome) => {
      expect(outcome).toMatchObject({ ok: true, messages: 1, notes: 1 });
      expect(await world.store.notes.list({ limit: 10 })).toMatchObject([{ id: 1, text: "Newest store's note" }]);
      expect(noteRows(world.storage)).toEqual(["n1 v1 rev1 kept put"]);
      expect((await world.store.notes.add("The next", 52_000, { outside: false })).id).toBe(2);
      expect(await world.drain()).toEqual(["drained"]);
      expect(world.posted.every(({ code }) => code === "ok")).toBe(true);
      // The earlier store's three are still at the backend, untouched: nothing here can change or remove them.
      expect(backend.recordsOf(person).filter((record) => record.kind === "note" && record.deleted !== true)).toHaveLength(5);
    });
  });

  it("measures a read-back leftover's ten minutes from when its note was removed, not from when the storage came back", async () => {
    const removed = 1_800_000_000_000;
    for (const [late, outcome] of [
      [NOTE_PUT_BACK_MS - 1, "done"],
      [NOTE_PUT_BACK_MS, "gone"],
    ] as const) {
      const backend = new TestBackend(person);
      await inStartedWorld(backend, async (world) => {
        await world.store.notes.add("Newest", removed - 5000, { outside: false, by: "you" });
        await world.drain();
        await world.store.notes.remove({ ids: [1] }, removed);
        await world.drain();
      });
      await readBack(backend, async (world) => {
        expect(await world.store.notes.restore(1, { text: "Newest" }, removed + late)).toMatchObject({ outcome });
        // Past them the id still isn't given again.
        expect((await world.store.notes.add("After", removed + late + 1, { outside: false })).id).toBe(2);
      });
    }
  });

  it("reads no history back into a storage that already gave a note an id, kept or removed since: it would give that id to another", async () => {
    const backend = new TestBackend(person);
    await inStartedWorld(backend, async (world) => {
      await world.store.notes.add("The history's first", 1000, { outside: false });
      await world.store.notes.add("The history's second", 2000, { outside: false });
      await world.drain();
    });
    for (const removed of [false, true]) {
      await inWorld(backend, async (world) => {
        const { store, storage } = world;
        // No message yet, so the transcript is empty; the person kept a note all the same, and here took it back.
        await store.notes.add("Kept before any history came back", 5000, { outside: false, by: "you" });
        if (removed) {
          await store.notes.remove({ through: 1 }, 6000);
        }
        const [rows, reads] = [noteRows(storage), backend.reads.length];
        expect(await new History(store, world.keys, world.reach).restore(world.session)).toEqual({ ok: false, code: "not_empty" });
        expect(noteRows(storage)).toEqual(rows);
        expect(backend.reads).toHaveLength(reads);
        expect((await store.notes.add("The next", 7000, { outside: false })).id).toBe(2);
      });
    }
  });

  it("reads back notes sealed before they could change beside those sealed since, and leaves out a record that is neither", async () => {
    const backend = new TestBackend(person);
    await inStartedWorld(backend, async (world) => {
      const { store, storage, keys } = world;
      const storeId = String(storage.kv.get("storeId"));
      await store.notes.add("Sealed since", 1000, { outside: false, by: "you" });
      const seal = (id: number, payload: object) => {
        const ctx = { use: "record", scope: "core", kind: "note", id: `${storeId}-n${id}`, version: 1 } as const;
        const sealed = keys.seal(ctx, new TextEncoder().encode(JSON.stringify(payload)));
        storage.sql.exec("INSERT INTO outbox (scope, kind, record, version, envelope) VALUES ('core', 'note', ?, 1, ?)", ctx.id, sealed);
      };
      seal(2, { v: 1, store: storeId, id: 2, at: 2000, text: "Sealed before" });
      // Neither a note nor what is left of one, and one that says it is another record's.
      seal(3, { v: 2, store: storeId, id: 3, at: 3000 });
      seal(4, { v: 2, store: storeId, id: 5, at: 4000, by: "you", text: "Another record's" });
      await world.drain();
    });
    await readBack(backend, async ({ store }, outcome) => {
      expect(outcome).toMatchObject({ ok: true, notes: 2 });
      expect((await store.notes.list({ limit: 10 })).map(bare)).toEqual([
        { id: 2, at: 2000, by: "sylo", text: "Sealed before", version: 1 },
        { id: 1, at: 1000, by: "you", text: "Sealed since", version: 1 },
      ]);
    });
  });
});

describe("the outbox and a note's changes: none is dropped, and none is sent for ever", () => {
  /** One note the backend holds, and a newer one, so the first's removal is a delete; then `change`, and the outbox sent as `answers` say. */
  async function afterRefusal(
    backend: TestBackend,
    change: (world: World) => Promise<void>,
    refusal: (world: World) => void,
    check: (world: World, outcomes: OutboxOutcome[]) => Promise<void>,
  ): Promise<void> {
    await inStartedWorld(backend, async (world) => {
      await world.store.notes.add("Old words cn-old-41c7", 1000, { outside: false });
      await world.store.notes.add("Newest", 2000, { outside: false });
      await world.drain();
      world.posted.length = 0;
      await change(world);
      refusal(world);
      const outcomes = await world.drain();
      await check(world, outcomes);
      await expectSame(world, backend);
      await expectReadsBack(backend, world.storage, world.store);
    });
  }

  const add = async (world: World) => void (await world.store.notes.add("Added cn-new-9a30", 3000, { outside: false }));
  const edit = async (world: World) => void (await world.store.notes.edit(1, 1, { text: "New words cn-new-9a30" }, 3000, "you"));
  const remove = async (world: World) => void (await world.store.notes.remove({ ids: [1] }, 3000));
  const changes = [
    { name: "an add", change: add, first: "put n3 v1", held: { n1: "v1 Old words cn-old-41c7", n2: "v1 Newest", n3: "v1 Added cn-new-9a30" } },
    { name: "a correction", change: edit, first: "put n1 v2", held: { n1: "v2 New words cn-new-9a30", n2: "v1 Newest" } },
    { name: "a removal", change: remove, first: "delete n1 v2", held: { n1: "v2 deleted", n2: "v1 Newest" } },
  ] as const;

  it.for(changes)("keeps $name, with its changeset, while the backend can't log it, and sends the same bytes once it can", async ({ change, first, held }) => {
    const backend = new TestBackend(person);
    await afterRefusal(
      backend,
      change,
      (world) => world.script.push({ ok: false, status: 503, code: "log_unavailable" }, { ok: false, status: 503, code: "log_unavailable" }),
      async (world, outcomes) => {
        expect(outcomes).toEqual(["held", "held", "drained"]);
        expect(sent(world)).toEqual([[first], [first], [first]]);
        expect(world.posted[2]?.body).toEqual(world.posted[0]?.body);
        expect(atBackend(backend)).toEqual(held);
      },
    );
  });

  it.for(changes)("seals $name again under the current epoch when the backend refuses its epoch, and sends it apart", async ({ change, first, held }) => {
    const backend = new TestBackend(person);
    await afterRefusal(
      backend,
      async (world) => {
        await change(world);
        // A message in the same changeset waits for the turn to be known here, and goes at the next try.
        await world.store.transcript.admit({ from: "person", text: "Sealed to the old epoch too", clientMessageId: "c-2" }, 3500);
      },
      (world) => world.script.push({ ok: false, status: 400, code: "wrong_epoch" }),
      async (world, outcomes) => {
        expect(outcomes).toEqual(["held", "drained"]);
        expect(sent(world)).toEqual([[first, "put message v1"], ["put message v1"], [first]]);
        if (first.startsWith("put")) {
          expect(world.posted[2]?.changes[0]?.envelope).not.toBe(world.posted[0]?.changes[0]?.envelope);
        }
        expect(atBackend(backend)).toEqual(held);
        expect(backend.recordsOf(person).filter((record) => record.kind === "message")).toHaveLength(2);
      },
    );
  });

  it.for(changes)("keeps $name through a refusal for good, sends it apart, and waits when it is refused again", async ({ change, first, held }) => {
    const backend = new TestBackend(person);
    const refusal = { ok: false, status: 507, code: "quota_exceeded" } as const;
    await afterRefusal(
      backend,
      change,
      (world) => world.script.push(refusal, refusal, refusal),
      async (world, outcomes) => {
        // The first send is refused, then refused again apart, and waits; the second is refused apart, and waits; the third is taken.
        expect(outcomes).toEqual(["held", "held", "drained"]);
        expect(sent(world)).toEqual([[first], [first], [first], [first]]);
        expect(atBackend(backend)).toEqual(held);
      },
    );
  });

  it("never drops a removal the backend keeps refusing, nor sends it more than once a try: it waits apart, and other records' changes go on", async () => {
    const backend = new TestBackend(person);
    await inStartedWorld(backend, async (world) => {
      const { store, storage } = world;
      await store.notes.add("Old words", 1000, { outside: false });
      await store.notes.add("Newest", 2000, { outside: false });
      await world.drain();
      world.posted.length = 0;
      await store.notes.remove({ ids: [1] }, 3000);
      const post = async (body: Uint8Array): Promise<BackendAnswer<unknown>> => {
        const refused = new TextDecoder().decode(body).includes('"op":"delete"');
        return refused ? { ok: false, status: 400, code: "invalid_request" } : world.reach.changeset(world.session, body);
      };
      let posts = 0;
      const send = () =>
        sendOutbox(store.outbox, (body) => {
          posts += 1;
          return post(body);
        });
      expect(await send()).toBe("held");
      expect(posts).toBe(2);
      for (let tries = 1; tries <= 5; tries++) {
        await store.transcript.admit({ from: "person", text: `Message ${tries}`, clientMessageId: `c-more-${tries}` }, 4000 + tries);
        expect(await send()).toBe("held");
        expect(outboxRows(storage)).toEqual(["delete n1 v2 apart"]);
      }
      // One changeset for the message and one for the removal, each try: never more.
      expect(posts).toBe(2 + 5 * 2);
      expect(backend.recordsOf(person).filter((record) => record.kind === "message")).toHaveLength(6);
      expect(await sendOutbox(store.outbox, (body) => world.reach.changeset(world.session, body))).toBe("drained");
      expect(atBackend(backend)).toEqual({ n1: "v2 deleted", n2: "v1 Newest" });
    });
  });

  it("keeps a note's change apart when the note changes again before the backend takes it: refused again, it still takes no other record's change with it", async () => {
    const backend = new TestBackend(person);
    await inStartedWorld(backend, async (world) => {
      const { store, storage } = world;
      await store.notes.add("Old words", 1000, { outside: false });
      await store.notes.add("Newest", 1500, { outside: false });
      await world.drain();
      const refusal = { ok: false, status: 507, code: "quota_exceeded" } as const;
      await store.notes.edit(1, 1, { text: "New words" }, 2000, "you");
      world.script.push(refusal, refusal);
      expect(await world.send()).toBe("held");
      expect(outboxRows(storage)).toEqual(["put n1 v2 apart"]);
      // Corrected again, then removed and put back: each takes the waiting change's place, and its being apart.
      await store.notes.edit(1, 2, { text: "Newer words" }, 3000, "you");
      expect(outboxRows(storage)).toEqual(["put n1 v2 apart"]);
      await store.notes.remove({ ids: [1] }, 3100);
      expect(outboxRows(storage)).toEqual(["delete n1 v2 apart"]);
      await store.notes.restore(1, { text: "Newest words" }, 3200);
      expect(outboxRows(storage)).toEqual(["put n1 v2 apart"]);
      await store.transcript.admit({ from: "person", text: "A message", clientMessageId: "c-apart" }, 3500);
      // The message goes first, in a changeset of its own, and is taken; the note's change is refused alone, and waits.
      const post = async (body: Uint8Array): Promise<BackendAnswer<unknown>> =>
        new TextDecoder().decode(body).includes('"kind":"note"') ? refusal : world.reach.changeset(world.session, body);
      expect(await sendOutbox(store.outbox, post)).toBe("held");
      expect(outboxRows(storage)).toEqual(["put n1 v2 apart"]);
      expect(backend.recordsOf(person).filter((record) => record.kind === "message")).toHaveLength(2);
      expect(await world.drain()).toEqual(["drained"]);
      expect(atBackend(backend)).toEqual({ n1: "v2 Newest words", n2: "v1 Newest" });
      await expectReadsBack(backend, storage, store);
    });
  });

  it("sends each change set apart in a changeset of its own, so one the backend keeps refusing doesn't hold another note's back", async () => {
    const backend = new TestBackend(person);
    await inStartedWorld(backend, async (world) => {
      const { store, storage } = world;
      await store.notes.add("First, old", 1000, { outside: false });
      await store.notes.add("Second, old", 2000, { outside: false });
      await world.drain();
      await store.notes.edit(1, 1, { text: "First, new" }, 3000, "you");
      await store.notes.edit(2, 1, { text: "Second, new" }, 3000, "you");
      // The backend refuses every changeset that carries the first note's change, and takes any other.
      const answered: string[] = [];
      const post = async (body: Uint8Array): Promise<BackendAnswer<unknown>> => {
        const posted = JSON.parse(new TextDecoder().decode(body)) as { changes: { id: string }[] };
        const refused = posted.changes.some((change) => change.id.endsWith("-n1"));
        const answer: BackendAnswer<unknown> = refused ? { ok: false, status: 400, code: "invalid_request" } : await world.reach.changeset(world.session, body);
        answered.push(`${posted.changes.length} ${answer.ok ? "ok" : answer.code}`);
        return answer;
      };
      expect(await sendOutbox(store.outbox, post)).toBe("held");
      expect(answered).toEqual(["2 invalid_request", "1 invalid_request"]);
      expect(outboxRows(storage)).toEqual(["put n2 v2 apart", "put n1 v2 apart"]);
      expect(await sendOutbox(store.outbox, post)).toBe("held");
      expect(answered.slice(2)).toEqual(["1 ok", "1 invalid_request"]);
      expect(outboxRows(storage)).toEqual(["put n1 v2 apart"]);
      expect(atBackend(backend)).toEqual({ n1: "v1 First, old", n2: "v2 Second, new" });
      expect(await world.drain()).toEqual(["drained"]);
      expect(atBackend(backend)).toEqual({ n1: "v2 First, new", n2: "v2 Second, new" });
    });
  });

  it("drops a changeset that carries no note's change when the backend can't log it or refuses it for good, as it always did", async () => {
    const backend = new TestBackend(person);
    await inStartedWorld(backend, async (world) => {
      // `quota_exceeded` and `wrong_epoch` are not here: nothing is dropped for storage or for an epoch's turn (`outbox.test.ts`, `outbox-scopes-wire.test.ts`).
      for (const code of ["log_unavailable", "invalid_request"]) {
        await world.store.transcript.admit({ from: "person", text: `After ${code}`, clientMessageId: `c-${code}` }, 1000);
        world.script.push({ ok: false, status: 400, code });
        expect(await world.send()).toBe("drained");
        expect(world.store.outbox.size()).toBe(0);
      }
      expect(backend.recordsOf(person).filter((record) => record.kind === "message")).toHaveLength(1);
    });
  });

  it("seals a correction again under the version after the backend's, whichever way they differ, so the backend ends holding the new words", async () => {
    for (const version of [5, 1]) {
      const backend = new TestBackend(person);
      await afterRefusal(
        backend,
        async (world) => {
          await world.store.notes.edit(1, 1, { text: "Second words" }, 3000, "you");
          await world.drain();
          await world.store.notes.edit(1, 2, { text: "New words cn-new-9a30" }, 4000, "you");
          world.posted.length = 0;
        },
        () => setHeld(backend, "n1", { version }),
        async (world, outcomes) => {
          expect(outcomes).toEqual(["drained"]);
          expect(sent(world)).toEqual([["put n1 v3"], [`put n1 v${version + 1}`]]);
          expect(atBackend(backend)).toEqual({ n1: `v${version + 1} New words cn-new-9a30`, n2: "v1 Newest" });
          // The note's own version didn't move with its record's.
          expect(await world.store.notes.list({ limit: 1, before: 2 })).toMatchObject([{ id: 1, version: 3 }]);
        },
      );
    }
  });

  it("writes a correction as the record's first version when the backend never held the note, so a note dropped once is there after its next change", async () => {
    const backend = new TestBackend(person);
    await afterRefusal(
      backend,
      edit,
      () => setHeld(backend, "n1", undefined),
      async (world, outcomes) => {
        expect(outcomes).toEqual(["drained"]);
        expect(sent(world)).toEqual([["put n1 v2"], ["put n1 v1"]]);
        expect(atBackend(backend)).toEqual({ n1: "v1 New words cn-new-9a30", n2: "v1 Newest" });
      },
    );
  });

  it("writes an add over whatever the backend holds under its record, at the version after it", async () => {
    const backend = new TestBackend(person);
    await afterRefusal(
      backend,
      async (world) => {
        await add(world);
        await world.drain();
        // The backend moved on without the store, which then corrects the note.
        setHeld(backend, "n3", { version: 4, deleted: true });
        await world.store.notes.edit(3, 1, { topic: "Added" }, 4000, "you");
        world.posted.length = 0;
      },
      () => undefined,
      async (world, outcomes) => {
        expect(outcomes).toEqual(["drained"]);
        expect(sent(world)).toEqual([["put n3 v2"], ["put n3 v5"]]);
        expect(atBackend(backend)).toMatchObject({ n3: "v5 Added cn-new-9a30" });
      },
    );
  });

  it("deletes again under the version after the backend's when a removal's version doesn't follow, and ends once nothing is left there to delete", async () => {
    // The backend holds a later envelope: the delete goes again after it.
    const later = new TestBackend(person);
    await afterRefusal(
      later,
      remove,
      () => setHeld(later, "n1", { version: 6 }),
      async (world, outcomes) => {
        expect(outcomes).toEqual(["drained"]);
        expect(sent(world)).toEqual([["delete n1 v2"], ["delete n1 v7"]]);
        expect(atBackend(later)).toEqual({ n1: "v7 deleted", n2: "v1 Newest" });
      },
    );
    // It holds a deletion already, at another version: the delete goes again, conflicts though its version follows, and ends.
    const deleted = new TestBackend(person);
    await afterRefusal(
      deleted,
      remove,
      () => setHeld(deleted, "n1", { version: 4, deleted: true }),
      async (world, outcomes) => {
        expect(outcomes).toEqual(["drained"]);
        expect(sent(world)).toEqual([["delete n1 v2"], ["delete n1 v5"]]);
        expect(atBackend(deleted)).toEqual({ n1: "v4 deleted", n2: "v1 Newest" });
        // Put back, it follows the deletion the backend holds.
        expect(await world.store.notes.restore(1, { text: "Back" }, 3001)).toMatchObject({ outcome: "done" });
        expect(await world.drain()).toEqual(["drained"]);
        expect(atBackend(deleted)).toEqual({ n1: "v5 Back", n2: "v1 Newest" });
        await world.store.notes.remove({ ids: [1] }, 3002);
        await world.drain();
      },
    );
    // It never held the note: nothing is sent again.
    const never = new TestBackend(person);
    await afterRefusal(
      never,
      remove,
      () => setHeld(never, "n1", undefined),
      async (world, outcomes) => {
        expect(outcomes).toEqual(["drained"]);
        expect(sent(world)).toEqual([["delete n1 v2"]]);
        expect(atBackend(never)).toEqual({ n2: "v1 Newest" });
        expect(await world.store.notes.restore(1, { text: "Back" }, 3001)).toMatchObject({ outcome: "done" });
        expect(await world.drain()).toEqual(["drained"]);
        expect(atBackend(never)).toEqual({ n1: "v1 Back", n2: "v1 Newest" });
        await world.store.notes.remove({ ids: [1] }, 3002);
        await world.drain();
      },
    );
  });

  it("writes what is left of the newest note under the version after the backend's, and a removal sent before a conflicting correction still wins", async () => {
    const backend = new TestBackend(person);
    await inStartedWorld(backend, async (world) => {
      const { store } = world;
      await store.notes.add("Old words cn-old-41c7", 1000, { outside: false });
      await world.drain();
      world.posted.length = 0;
      // A correction is on its way when the note is removed; the backend then refuses the correction for its version.
      await store.notes.edit(1, 1, { text: "Corrected cn-new-9a30" }, 2000, "you");
      world.script.push({ ok: false, status: 0, code: "unreachable" });
      expect(await world.send()).toBe("held");
      await store.notes.remove({ ids: [1] }, 3000);
      setHeld(backend, "n1", { version: 3 });
      expect(await world.drain()).toEqual(["drained"]);
      expect(sent(world)).toEqual([["put n1 v2"], ["put n1 v2"], ["put n1 v4"]]);
      expect(atBackend(backend)).toEqual({ n1: "v4 remains" });
      expect(wordsAtBackend(backend)).not.toMatch(/cn-old|cn-new/);
      expect(wordsInStorage(world.storage)).not.toMatch(/cn-old|cn-new/);
    });
  });

  it("asks a backend that refuses a correction's version though it follows again apart, and waits: never at once, and never dropping it", async () => {
    const backend = new TestBackend(person);
    await inStartedWorld(backend, async (world) => {
      const { store, storage } = world;
      await store.notes.add("Old words", 1000, { outside: false });
      await world.drain();
      world.posted.length = 0;
      await store.notes.edit(1, 1, { text: "New words" }, 2000, "you");
      // The backend says the record's newest is 1, which the correction's version 2 follows: no rule gives that answer.
      const wrong = { ok: false, status: 409, code: "version_conflict", conflicts: [{ index: 0, version: 1 }] } as const;
      world.script.push(wrong, wrong, wrong);
      expect(await world.send()).toBe("held");
      expect(await world.send()).toBe("held");
      expect(sent(world)).toEqual([["put n1 v2"], ["put n1 v2"], ["put n1 v2"]]);
      expect(outboxRows(storage)).toEqual(["put n1 v2 apart"]);
      expect(await world.send()).toBe("drained");
      expect(atBackend(backend)).toEqual({ n1: "v2 New words" });
    });
  });

  it("keeps the changeset as it was when a note must be sealed again and no key is held, and settles it once one is", async () => {
    const backend = new TestBackend(person);
    await inStartedWorld(backend, async (world) => {
      const { store, storage, keys } = world;
      await store.notes.add("Old words", 1000, { outside: false });
      await world.drain();
      await store.notes.edit(1, 1, { text: "New words" }, 2000, "you");
      setHeld(backend, "n1", { version: 3 });
      const before = [noteRows(storage), outboxRows(storage)];
      const locked = new SyloKeys(cryptoModule, "local", person.account, storage);
      await locked.loadChain(async () => person.heads);
      const post = (body: Uint8Array) => world.reach.changeset(world.session, body);
      expect(await sendOutbox(new SealedStore(storage, locked).outbox, post)).toBe("held");
      expect([noteRows(storage), outboxRows(storage).map((row) => row.replace(" sent", ""))]).toEqual(before);
      expect(new SealedStore(storage, keys).outbox.batch()).toBeDefined();
      expect(await world.drain()).toEqual(["drained"]);
      expect(atBackend(backend)).toEqual({ n1: "v4 New words" });
    });
  });

  it("puts none of a note's words in a log line or an error's words, whatever is done to it and however the backend answers", async () => {
    const canaries = ["cn-log-1f6b", "ct-log-e2a0", "cn-log-77d9", "cn-log-c41e"];
    const [words, topic, corrected, line] = canaries;
    const logged = vi.spyOn(console, "log");
    const errors: string[] = [];
    const backend = new TestBackend(person);
    await inStartedWorld(backend, async (world) => {
      const { store } = world;
      await store.notes.add(`Keep ${words}`, 1000, { outside: false, topic: `${topic}` });
      await store.notes.importLines("batch-1", "paste", [`Line ${line}`, `Line ${line}`], 1500);
      world.script.push({ ok: false, status: 503, code: "log_unavailable" }, { ok: false, status: 400, code: "wrong_epoch" });
      await world.drain();
      await store.notes.edit(1, 1, { text: `Keep ${corrected}` }, 2000, "you");
      setHeld(backend, "n1", { version: 7 });
      await world.drain();
      await store.notes.remove({ ids: [1] }, 3000);
      world.script.push({ ok: false, status: 507, code: "quota_exceeded" });
      await world.drain();
      await store.notes.restore(1, { text: `Keep ${corrected}`, topic: `${topic}` }, 4000);
      await store.notes.remove({ batch: "batch-1" }, 5000);
      await world.drain();
      // A changeset the backend took without its answer coming, a note in it corrected since: its body is made again, and refused for its key.
      const more = await store.notes.add(`Keep ${words} too`, 5100, { outside: false, topic: `${topic}` });
      world.script.push({ ok: false, status: 0, code: "unreachable" });
      await world.send();
      await world.reach.changeset(world.session, world.posted.at(-1)?.body ?? new Uint8Array());
      await store.notes.edit(more.id, 1, { text: `Keep ${corrected} too` }, 5200, "you");
      await world.drain();
      expect(world.posted.map(({ code }) => code)).toContain("id_reused");
      for (const failing of [
        () => store.notes.add(`Keep ${words}`, 6000, { outside: false, from: `Keep ${words}` }),
        () => store.notes.importLines(`Keep ${words}`, "paste", [`Line ${line}`], 6000),
        () => store.notes.edit(1, 9, { text: `Keep ${words}` }, 6000, "nobody" as "you"),
      ]) {
        const error = await failing().catch((reason: unknown) => reason);
        expect(error).toBeInstanceOf(Error);
        errors.push(String(error), (error as Error).stack ?? "");
      }
    });
    const lines = logged.mock.calls.map((call) => call.map(String).join(" "));
    expect(lines.some((text) => text.includes("outbox.conflicted"))).toBe(true);
    expect(lines.some((text) => text.includes("outbox.dropped"))).toBe(true);
    expect(lines.some((text) => text.includes("outbox.held"))).toBe(true);
    for (const canary of canaries) {
      expect(lines.join("\n")).not.toContain(canary);
      expect(errors.join("\n")).not.toContain(canary);
    }
  });
});

describe("the sealed notes: who or what a note is about", () => {
  // Names that are found nowhere else, and kinds no other column or id of the storage spells.
  const move = { name: "Moving cs-51ae", kind: "decision" } as const;
  const rex = { name: "Rex cs-7d20", kind: "interest" } as const;
  const ana = { name: "Ana cs-b3c9", kind: "person" } as const;
  const canaries = ["cs-51ae", "cs-7d20", "cs-b3c9", "decision", "interest"];

  /** Seals `payload` in a kept note's place, as code that wrote another payload would have left it. */
  function sealInPlace(world: Pick<World, "storage" | "keys">, id: number, payload: Record<string, unknown>): void {
    const storeId = String(world.storage.kv.get("storeId"));
    const ctx = { use: "record", scope: "core", kind: "note", id: `${storeId}-n${id}`, version: 1 } as const;
    const sealed = world.keys.seal(ctx, new TextEncoder().encode(JSON.stringify({ store: storeId, id, ...payload })));
    world.storage.sql.exec("UPDATE notes SET sealed = ? WHERE id = ?", sealed, id);
  }

  it("seals a note's subjects inside its record, a member added to payload 2, and holds nothing of a name or a kind beside it", async () => {
    await inWorld(new TestBackend(person), async ({ storage, store }) => {
      const kept = await store.notes.add("Rex comes along in March", 1000, { outside: false, by: "you", about: [move, rex] });
      expect(bare(kept)).toEqual({ id: 1, at: 1000, by: "you", text: "Rex comes along in March", about: [move, rex], version: 1 });
      await store.notes.add("About nothing", 2000, { outside: false });
      const storeId = String(storage.kv.get("storeId"));
      const [first, second] = store.outbox.next(100, 4_194_304).filter((change) => change.kind === "note");
      expect(payloadOf(`${storeId}-n1`, 1, first?.envelope ?? new Uint8Array())).toEqual({
        v: 2,
        store: storeId,
        id: 1,
        at: 1000,
        by: "you",
        text: "Rex comes along in March",
        about: [move, rex],
        rev: 1,
        sources: [{ source: expect.any(String) }],
      });
      // A note about nothing is sealed member for member as one was before notes had subjects.
      expect(payloadOf(`${storeId}-n2`, 1, second?.envelope ?? new Uint8Array())).toEqual({
        v: 2,
        store: storeId,
        id: 2,
        at: 2000,
        by: "sylo",
        text: "About nothing",
        rev: 1,
        sources: [{ source: expect.any(String) }],
      });
      // Every table this storage holds, whoever made it, and every key-value entry: a table added for subjects would be read here too.
      const tables = storage.sql
        .exec("SELECT name FROM sqlite_master WHERE type = 'table'")
        .toArray()
        .map((table) => String(table.name))
        .filter((name) => !(name.startsWith("_cf_") || name.startsWith("sqlite_")));
      expect(tables).toEqual(expect.arrayContaining([...SEALED_TABLES]));
      const everywhere = tables.flatMap((table) =>
        storage.sql
          .exec(`SELECT * FROM ${table}`)
          .toArray()
          .flatMap((row) => Object.values(row).map((value) => (value instanceof ArrayBuffer ? new TextDecoder().decode(value) : String(value)))),
      );
      const stored = `${dump(storage)}\n${everywhere.join("\n")}`;
      for (const canary of canaries) {
        expect(stored, canary).not.toContain(canary);
      }
      // No column was added for them: the clear beside a note holds what it held.
      const columns = storage.sql.exec("PRAGMA table_info(notes)").toArray();
      expect(columns.map((column) => column.name)).toEqual(["id", "at", "record", "sealed", "version", "rev", "gone", "op", "batch"]);
    });
  });

  it("reads a note sealed before notes had subjects as about none, and subjects no store would keep as none, never as half of them", async () => {
    await inWorld(new TestBackend(person), async (world) => {
      const { store } = world;
      for (let n = 1; n <= 6; n++) {
        await store.notes.add(`Note ${n}`, n * 1000, { outside: false, by: "you" });
      }
      // What code from before sealed: payload 2 with no such member, and payload 1.
      sealInPlace(world, 1, { v: 2, at: 1000, by: "you", text: "Sealed before", topic: "Old", rev: 1 });
      sealInPlace(world, 2, { v: 1, at: 2000, text: "Sealed long before" });
      // What no store keeps: a kind outside the ten, a value that is no list, one subject twice.
      sealInPlace(world, 3, { v: 2, at: 3000, by: "you", text: "A kind of its own", about: [ana, { name: "Lisbon", kind: "city" }], rev: 1 });
      sealInPlace(world, 4, { v: 2, at: 4000, by: "you", text: "No list", about: ana.name, rev: 1 });
      sealInPlace(world, 5, { v: 2, at: 5000, by: "you", text: "Twice", about: [ana, { name: ana.name.toUpperCase(), kind: "place" }], rev: 1 });
      sealInPlace(world, 6, { v: 2, at: 6000, by: "you", text: "As kept", about: [ana, move], rev: 1 });
      const listed = await store.notes.list({ limit: 10 });
      expect(listed).toEqual([
        { id: 6, at: 6000, by: "you", text: "As kept", about: [ana, move], version: 1 },
        { id: 5, at: 5000, by: "you", text: "Twice", version: 1 },
        { id: 4, at: 4000, by: "you", text: "No list", version: 1 },
        { id: 3, at: 3000, by: "you", text: "A kind of its own", version: 1 },
        { id: 2, at: 2000, by: "sylo", text: "Sealed long before", version: 1 },
        { id: 1, at: 1000, by: "you", text: "Sealed before", topic: "Old", version: 1 },
      ]);
      expect(await store.notes.subjects()).toEqual([
        { ...ana, notes: 1 },
        { ...move, notes: 1 },
      ]);
      // A note from before takes subjects like any other, and one that has them keeps them when its words change.
      expect(await store.notes.edit(1, 1, { about: [{ name: "ANA CS-B3C9", kind: "place" }] }, 7000, "you")).toMatchObject({
        note: { about: [ana], version: 2 },
      });
      expect(await store.notes.edit(6, 1, { text: "As kept, corrected" }, 8000, "you")).toMatchObject({ note: { about: [ana, move], version: 2 } });
    });
  });

  it("keeps no name and no kind of a removed note's subjects: not in what is left of it, not in the outbox, not at the backend", async () => {
    const backend = new TestBackend(person);
    await inStartedWorld(backend, async (world) => {
      const { store, storage } = world;
      const storeId = String(storage.kv.get("storeId"));
      const middle = await store.notes.add("Middle", 1000, { outside: false, by: "you", about: [move, rex], seq: 2 });
      const newest = await store.notes.add("Newest", 2000, { outside: false, about: [ana, move] });
      await world.drain();
      expect(wordsAtBackend(backend)).toContain(JSON.stringify([move, rex]));
      const leftOf = (id: number) => {
        const row = storage.sql.exec("SELECT record, version, sealed FROM notes WHERE id = ?", id).one();
        return payloadOf(String(row.record), Number(row.version), new Uint8Array(row.sealed as ArrayBuffer));
      };
      // One that isn't the newest: the answer hands its subjects back once, and what is left says where it came from and nothing more.
      expect(await store.notes.remove({ ids: [1] }, 3000)).toEqual([{ id: 1, version: 2, was: middle }]);
      expect(leftOf(1)).toEqual({ v: 2, store: storeId, id: 1, gone: 3000, rev: 2, at: 1000, by: "you", seq: 2, refs: [expect.any(String)] });
      expect(await store.notes.subjects()).toEqual([
        { ...ana, notes: 1 },
        { ...move, notes: 1 },
      ]);
      // The newest: what is left overwrites its record at the backend, and holds none either.
      expect(await store.notes.removeSeen([{ id: 2, version: 1 }], 4000)).toEqual({ outcome: "done", removed: [{ id: 2, version: 2, was: newest }] });
      expect(leftOf(2)).toEqual({ v: 2, store: storeId, id: 2, gone: 4000, rev: 2, at: 2000, by: "sylo", refs: [expect.any(String)] });
      const everything = `${wordsInStorage(storage)}\n${dump(storage)}`;
      for (const canary of [...canaries, "about"]) {
        expect(everything, canary).not.toContain(canary);
      }
      expect(await store.notes.subjects()).toEqual([]);
      expect(await world.drain()).toEqual(["drained"]);
      expect(atBackend(backend)).toEqual({ n1: "v2 deleted", n2: "v2 remains" });
      for (const canary of [...canaries, "about"]) {
        expect(wordsAtBackend(backend), canary).not.toContain(canary);
      }
      // A put-back has the subjects the device gives it, since none were kept, and none when it gives none.
      expect(await store.notes.restore(1, { text: "Middle", about: [rex] }, 5000)).toMatchObject({
        outcome: "done",
        note: { id: 1, at: 1000, by: "you", text: "Middle", about: [rex], seq: 2, version: 3 },
      });
      expect(await store.notes.restore(2, { text: "Newest" }, 5000)).toMatchObject({
        outcome: "done",
        note: { id: 2, at: 2000, by: "sylo", text: "Newest", version: 3 },
      });
      // Removed for good, the one row left says only that its id was given.
      await store.notes.remove({ through: 2 }, 6000);
      expect(leftOf(2)).toEqual({ v: 2, store: storeId, id: 2, gone: 6000, rev: 4 });
      expect(`${wordsInStorage(storage)}\n${dump(storage)}`).not.toContain("cs-7d20");
      expect(await world.drain()).toEqual(["drained"]);
      expect(wordsAtBackend(backend)).not.toContain("cs-7d20");
      await expectReadsBack(backend, storage, store);
    });
  });

  it("seals a change of subjects alone as the record's next version, and the names it replaced leave the storage and the backend", async () => {
    const backend = new TestBackend(person);
    await inStartedWorld(backend, async (world) => {
      const { store, storage } = world;
      const kept = await store.notes.add("Rex comes along in March", 1000, { outside: false, by: "you", about: [rex] });
      await world.drain();
      const filed = await store.notes.edit(1, 1, { about: [move, ana] }, 2000, "sylo");
      // Who wrote the words, and when they last changed, are as they were: only the subjects and the version moved.
      expect(filed).toEqual({ outcome: "done", note: { ...kept, about: [move, ana], version: 2 }, was: kept });
      expect(outboxRows(storage)).toEqual(["put n1 v2"]);
      expect(noteRows(storage)).toEqual(["n1 v2 rev2 kept put"]);
      expect(wordsInStorage(storage)).not.toContain("cs-7d20");
      // One made before the last was sent takes its place: the names in between are never posted.
      await store.notes.edit(1, 2, { about: [] }, 3000, "you");
      expect(outboxRows(storage)).toEqual(["put n1 v2"]);
      expect(wordsInStorage(storage)).not.toContain("about");
      expect(await world.drain()).toEqual(["drained"]);
      expect(wordsPosted(world)).not.toContain("cs-51ae");
      expect(atBackend(backend)).toEqual({ n1: "v2 Rex comes along in March" });
      for (const canary of [...canaries, "about"]) {
        expect(wordsAtBackend(backend), canary).not.toContain(canary);
      }
      await expectReadsBack(backend, storage, store);
    });
  });

  it("puts a note as it is now, subjects and all, in a changeset already made, and none of the names it had there before is posted again", async () => {
    const backend = new TestBackend(person);
    await inStartedWorld(backend, async (world) => {
      const { store, storage } = world;
      await store.notes.add("Rex comes along in March", 1000, { outside: false, by: "you", about: [rex, ana] });
      await store.notes.add("To be removed", 1500, { outside: false, about: [move] });
      world.script.push({ ok: false, status: 0, code: "unreachable" });
      expect(await world.send()).toBe("held");
      // Words alone change: the note takes its put's place in the changeset with the subjects it has.
      await store.notes.edit(1, 1, { text: "Rex comes along in April" }, 2000, "you");
      expect(outboxRows(storage)).toEqual(["put n1 v1 sent", "put n2 v1 sent"]);
      expect(wordsInStorage(storage)).toContain(JSON.stringify([rex, ana]));
      // Then its subjects, and the other note goes: the names taken back are in no body made since.
      await store.notes.edit(1, 2, { about: [ana] }, 3000, "you");
      await store.notes.remove({ ids: [2] }, 3500);
      expect(outboxRows(storage)).toEqual(["put n1 v1 sent", "put n2 v1 sent"]);
      for (const gone of ["cs-7d20", "cs-51ae", "decision", "interest"]) {
        expect(`${wordsInStorage(storage)}\n${dump(storage)}`, gone).not.toContain(gone);
      }
      expect(await world.drain()).toEqual(["drained"]);
      expect(keyOf(world.posted[1]?.body)).toBe(keyOf(world.posted[0]?.body));
      for (const gone of ["cs-7d20", "cs-51ae"]) {
        expect(wordsPosted(world, 1), gone).not.toContain(gone);
        expect(wordsAtBackend(backend), gone).not.toContain(gone);
      }
      expect((await store.notes.list({ limit: 10 })).map(bare)).toEqual([
        { id: 1, at: 1000, by: "you", text: "Rex comes along in April", changed: 2000, about: [ana], version: 3 },
      ]);
      expect(wordsAtBackend(backend)).toContain(JSON.stringify([ana]));
      await expectSame(world, backend);
      await expectReadsBack(backend, storage, store);
    });
  });

  it("keeps a note's subjects through everything the outbox does to its record: a wait, a refusal, a conflict, a body made again", async () => {
    const backend = new TestBackend(person);
    await inStartedWorld(backend, async (world) => {
      const { store, storage } = world;
      const about = [rex, ana];
      const subjectsAtBackend = () => {
        const record = backend.recordsOf(person).find((kept) => kept.kind === "note" && localOf(kept.id, "note") === "n1");
        return record === undefined || record.deleted === true ? undefined : payloadOf(record.id, record.version, record.envelope).about;
      };
      const held = async () => (await store.notes.list({ limit: 10 })).find((note) => note.id === 1)?.about;
      await store.notes.add("Rex comes along in March", 1000, { outside: false, by: "you", about });
      await store.notes.add("Newest", 1500, { outside: false });
      // The backend can't log it, then refuses its epoch: it waits as it was, then is sealed again and sent apart.
      world.script.push({ ok: false, status: 503, code: "log_unavailable" }, { ok: false, status: 400, code: "wrong_epoch" });
      expect(await world.drain()).toEqual(["held", "drained"]);
      expect(subjectsAtBackend()).toEqual(about);
      // A correction the backend is ahead of: sealed again under the version after the backend's.
      await store.notes.edit(1, 1, { text: "Rex comes along in April" }, 2000, "you");
      setHeld(backend, "n1", { version: 7 });
      expect(await world.drain()).toEqual(["drained"]);
      expect(atBackend(backend)).toMatchObject({ n1: "v8 Rex comes along in April" });
      expect(subjectsAtBackend()).toEqual(about);
      // A refusal for good of a change of the subjects alone: kept, apart, and taken at the next try.
      await store.notes.edit(1, 2, { about: [ana, move] }, 3000, "sylo");
      world.script.push({ ok: false, status: 507, code: "quota_exceeded" }, { ok: false, status: 507, code: "quota_exceeded" });
      expect(await world.drain()).toEqual(["held", "drained"]);
      expect(subjectsAtBackend()).toEqual([ana, move]);
      // A changeset the backend took without its answer coming, the note corrected since: written again after it, as it is.
      await store.notes.edit(1, 3, { topic: "Pets" }, 4000, "you");
      world.script.push({ ok: false, status: 0, code: "unreachable" });
      expect(await world.send()).toBe("held");
      expect(await world.reach.changeset(world.session, world.posted.at(-1)?.body ?? new Uint8Array())).toMatchObject({ ok: true });
      await store.notes.edit(1, 4, { text: "Rex comes along in May" }, 5000, "you");
      expect(await world.drain()).toEqual(["drained"]);
      expect(world.posted.map(({ code }) => code)).toContain("id_reused");
      expect(await held()).toEqual([ana, move]);
      expect(subjectsAtBackend()).toEqual([ana, move]);
      expect(wordsAtBackend(backend)).not.toContain("cs-7d20");
      expect(noteRows(storage)[0]).toMatch(/^n1 v\d+ rev5 kept put$/);
      await expectSame(world, backend);
      await expectReadsBack(backend, storage, store);
    });
  });

  it("reads a history back with each note's subjects as they were, and holds a note that names one afterwards to the spelling and kind read back", async () => {
    const backend = new TestBackend(person);
    await inStartedWorld(backend, async (world) => {
      const { store } = world;
      await store.notes.add("Rex comes along in March", 1000, { outside: false, by: "you", about: [rex, ana], topic: "Pets" });
      await store.notes.add("About nothing", 2000, { outside: false });
      await store.notes.add("Ana has the keys", 3000, { outside: false, about: [{ name: "ANA CS-B3C9", kind: "place" }] });
      await store.notes.add("The newest, removed", 4000, { outside: false, about: [move] });
      await world.drain();
      await store.notes.edit(1, 1, { text: "Rex comes along in April" }, 5000, "sylo");
      await store.notes.remove({ ids: [4] }, 6000);
      await world.drain();
    });
    await readBack(backend, async (world, outcome) => {
      const { store, storage } = world;
      expect(outcome).toMatchObject({ ok: true, notes: 3 });
      expect((await store.notes.list({ limit: 10 })).map(bare)).toEqual([
        { id: 3, at: 3000, by: "sylo", text: "Ana has the keys", about: [ana], version: 1 },
        { id: 2, at: 2000, by: "sylo", text: "About nothing", version: 1 },
        { id: 1, at: 1000, by: "sylo", text: "Rex comes along in April", changed: 5000, topic: "Pets", about: [rex, ana], version: 2 },
      ]);
      expect(await store.notes.subjects()).toEqual([
        { ...ana, notes: 2 },
        { ...rex, notes: 1 },
      ]);
      // What came back of the removed note names nothing, and its put-back takes what the device gives, held to what is kept.
      expect(`${wordsInStorage(storage)}\n${dump(storage)}`).not.toContain("cs-51ae");
      expect(await store.notes.restore(4, { text: "The newest, back", about: [move, { name: "rex cs-7d20", kind: "pet" }] }, 6001)).toMatchObject({
        outcome: "done",
        note: { id: 4, about: [move, rex], version: 3 },
      });
      expect(await store.notes.add("Ana again", 7000, { outside: false, about: [{ name: "ana cs-b3c9", kind: "org" }] })).toMatchObject({
        id: 5,
        about: [ana],
      });
      expect(await world.drain()).toEqual(["drained"]);
      await expectSame(world, backend);
      await expectReadsBack(backend, storage, store);
    });
  });

  it("opens no note to keep one about no subject, and only a note changed since it was last read to keep one that names a subject or to list the subjects", async () => {
    await inWorld(new TestBackend(person), async ({ storage, store, keys }) => {
      await store.notes.add("First", 1000, { outside: false, about: [ana] });
      await store.notes.add("Removed", 1500, { outside: false, about: [rex] });
      await store.notes.add("Second", 2000, { outside: false });
      await store.notes.add("Third", 3000, { outside: false });
      // One removed by its id keeps a row for its put-back. It names no subject, and nothing that counts them opens it.
      await store.notes.remove({ ids: [2] }, 3500);
      const opened = vi.spyOn(keys, "open");
      const opens = async (change: () => Promise<unknown>): Promise<number> => {
        opened.mockClear();
        await change();
        return opened.mock.calls.length;
      };
      expect(await opens(() => store.notes.add("About nothing", 4000, { outside: false, topic: "Plain" }))).toBe(0);
      expect(await opens(() => store.notes.add("About nothing either", 4500, { outside: false, about: [] }))).toBe(0);
      // What each kept note names is held from when it was written: nothing is opened for it.
      expect(await opens(() => store.notes.add("About Ana", 5000, { outside: false, about: [ana] }))).toBe(0);
      // An edit reads its own note, and nothing else when it names a subject; a note opened since its envelope last changed is not opened again.
      expect(await opens(() => store.notes.edit(3, 1, { text: "Second, corrected" }, 6000, "you"))).toBe(1);
      expect(await opens(() => store.notes.edit(3, 2, { about: [] }, 6500, "you"))).toBe(1);
      expect(await opens(() => store.notes.edit(3, 2, { about: [rex] }, 7000, "you"))).toBe(0);
      expect(await opens(() => store.notes.subjects())).toBe(0);
      expect(await opens(() => store.notes.count())).toBe(0);
      // A note whose envelope changed under the store, as a write another instance made would change it, is read again, and only it.
      const [row] = storage.sql.exec("SELECT record, sealed, version FROM notes WHERE id = 1").toArray();
      const ctx = { use: "record" as const, scope: "core" as const, kind: "note", id: String(row?.record), version: Number(row?.version) };
      storage.sql.exec("UPDATE notes SET sealed = ? WHERE id = 1", keys.seal(ctx, keys.open(ctx, new Uint8Array(row?.sealed as ArrayBuffer))));
      expect(await opens(() => store.notes.subjects())).toBe(1);
      expect(await opens(() => store.notes.subjects())).toBe(0);
    });
  });

  it("counts told notes past one that won't open, which counts as a fact, and never throws for it", async () => {
    // Break: counting told notes by opening every note, so one that won't open makes every add and the devices' count throw.
    await inWorld(new TestBackend(person), async ({ storage, store }) => {
      await store.notes.add("First", 1000, { outside: false });
      await store.notes.add("Won't open", 2000, { outside: false });
      await store.notes.add("Suggested Roscioli in Rome", 3000, { outside: true, by: "import", from: "chatgpt", told: "suggested" });
      storage.sql.exec("UPDATE notes SET sealed = ? WHERE id = 2", crypto.getRandomValues(new Uint8Array(96)));
      expect(await store.notes.count()).toBe(2);
      expect(await store.notes.add("Fourth", 4000, { outside: false })).toMatchObject({ id: 4 });
      expect(await store.notes.count()).toBe(3);
    });
  });

  it("lets one note that won't open hold back what names a subject and the list of them, and never a removal or a note about nothing", async () => {
    await inWorld(new TestBackend(person), async ({ storage, store }) => {
      await store.notes.add("First", 1000, { outside: false, about: [ana] });
      await store.notes.add("Won't open", 2000, { outside: false, about: [rex] });
      await store.notes.add("Third", 3000, { outside: false });
      // Sealed bytes this session can't open, as a record sealed to an epoch it doesn't name would be.
      storage.sql.exec("UPDATE notes SET sealed = ? WHERE id = 2", crypto.getRandomValues(new Uint8Array(96)));
      const before = outboxRows(storage);
      const failed = [
        await store.notes.subjects().catch((reason: unknown) => reason),
        await store.notes.add("Names one", 4000, { outside: false, about: [move] }).catch((reason: unknown) => reason),
        await store.notes.edit(1, 1, { about: [move] }, 4000, "you").catch((reason: unknown) => reason),
      ];
      for (const error of failed) {
        expect(error).toBeInstanceOf(Error);
        expect(`${String(error)} ${(error as Error).stack}`).not.toMatch(/cs-|decision|interest/);
      }
      expect(outboxRows(storage)).toEqual(before);
      // A note about nothing, a change that names none, and every removal go as before: the one that won't open among them, for good.
      expect(await store.notes.add("About nothing", 5000, { outside: false })).toMatchObject({ id: 4 });
      expect(await store.notes.edit(1, 1, { text: "First, corrected" }, 5000, "you")).toMatchObject({ outcome: "done", note: { about: [ana] } });
      expect(await store.notes.edit(1, 2, { about: [] }, 5000, "you")).toMatchObject({ outcome: "done", note: { version: 3 } });
      expect(await store.notes.remove({ ids: [3] }, 6000)).toMatchObject([{ id: 3 }]);
      expect(await store.notes.remove({ through: 2 }, 7000)).toMatchObject([{ id: 1 }, { id: 2 }]);
      expect(await store.notes.subjects()).toEqual([]);
      expect(await store.notes.add("Names one again", 8000, { outside: false, about: [move] })).toMatchObject({ about: [move] });
    });
  });

  it("lets one note that won't open hold back neither a merge of other facts nor the return of the copies folded behind a removed fact", async () => {
    await inWorld(new TestBackend(person), async ({ storage, store }) => {
      const [keeper, copy] = [
        await store.notes.add("Keeps replies short", 1000, { outside: false }),
        await store.notes.add("Wants short replies", 1100, { outside: false }),
      ];
      await store.notes.add("Won't open", 2000, { outside: false });
      storage.sql.exec("UPDATE notes SET sealed = ? WHERE id = 3", crypto.getRandomValues(new Uint8Array(96)));
      const shown = [keeper, copy].map(({ id, version }) => ({ id, version }));
      expect(await store.notes.merge({ shown, same: [[keeper.id, copy.id]], newer: [] }, 3000)).toEqual({ outcome: "done", archived: 1, combined: 0 });
      expect(await store.notes.remove({ ids: [keeper.id] }, 4000)).toMatchObject([{ id: keeper.id }]);
      expect((await store.notes.list({ limit: 1, before: 3 })).map((note) => ({ id: note.id, faded: note.faded, replacedBy: note.replacedBy }))).toEqual([
        { id: 2 },
      ]);
    });
  });

  it("names no subject without a key: the subjects in use aren't listed, and no note comes to name one", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const keys = new SyloKeys(cryptoModule, "local", person.account, state.storage);
      const frame = person.session(keys.activationKey);
      expect(await keys.openSession(bytes(frame.intent), bytes(frame.sealedKeys), async () => person.heads)).toMatchObject({ ok: true });
      await new SealedStore(state.storage, keys).notes.add("Kept", 1000, { outside: false, about: [ana] });
      const before = [noteRows(state.storage), outboxRows(state.storage)];
      keys.destroy();
      const locked = new SyloKeys(cryptoModule, "local", person.account, state.storage);
      await locked.loadChain(async () => person.heads);
      const { notes } = new SealedStore(state.storage, locked);
      await expect(notes.subjects()).rejects.toThrow(SealedStoreLocked);
      await expect(notes.add("More", 2000, { outside: false, about: [ana] })).rejects.toThrow(SealedStoreLocked);
      await expect(notes.edit(1, 1, { about: [rex] }, 2000, "you")).rejects.toThrow(SealedStoreLocked);
      await expect(notes.edit(1, 1, { about: [] }, 2000, "you")).rejects.toThrow(SealedStoreLocked);
      await expect(notes.search(ana.name, 10)).rejects.toThrow(SealedStoreLocked);
      expect([noteRows(state.storage), outboxRows(state.storage)]).toEqual(before);
    });
  });

  it("puts nothing of a subject's name or kind in a log line, an error's words or a key-value entry, whatever is done and however the backend answers", async () => {
    const logged = vi.spyOn(console, "log");
    const errors: string[] = [];
    const backend = new TestBackend(person);
    let kept = "";
    await inStartedWorld(backend, async (world) => {
      const { store, storage } = world;
      await store.notes.add("First", 1000, { outside: false, about: [move, rex] });
      await store.notes.add("Second", 1500, { outside: false, about: [{ name: "MOVING CS-51AE", kind: "interest" }, ana] });
      world.script.push({ ok: false, status: 503, code: "log_unavailable" }, { ok: false, status: 400, code: "wrong_epoch" });
      await world.drain();
      await store.notes.edit(1, 1, { about: [rex, ana] }, 2000, "you");
      setHeld(backend, "n1", { version: 7 });
      await world.drain();
      await store.notes.remove({ ids: [1] }, 3000);
      world.script.push({ ok: false, status: 507, code: "quota_exceeded" });
      await world.drain();
      await store.notes.restore(1, { text: "First", about: [rex, move] }, 4000);
      await store.notes.search("cs-7d20", 10);
      await store.notes.subjects();
      await store.notes.remove({ through: 1 }, 5000);
      await world.drain();
      const more = await store.notes.add("Third", 5100, { outside: false, about: [rex] });
      world.script.push({ ok: false, status: 0, code: "unreachable" });
      await world.send();
      await world.reach.changeset(world.session, world.posted.at(-1)?.body ?? new Uint8Array());
      await store.notes.edit(more.id, 1, { about: [move] }, 5200, "you");
      await world.drain();
      expect(world.posted.map(({ code }) => code)).toContain("id_reused");
      const lines = `${rex.name}\n${move.name}`;
      const refusals: [() => Promise<unknown>, string][] = [
        [() => store.notes.add("Refused", 6000, { outside: false, about: [{ name: lines, kind: "interest" }] }), "about_name_not_one_line"],
        [() => store.notes.add("Refused", 6000, { outside: false, about: [{ name: rex.name, kind: "cs-kind-0e1f" as "pet" }] }), "about_kind"],
        [() => store.notes.add("Refused", 6000, { outside: false, about: [rex, { name: rex.name.toUpperCase(), kind: "decision" }] }), "about_twice"],
        [() => store.notes.add("Refused", 6000, { outside: false, about: [rex, move, ana, { name: "One cs-more-77aa", kind: "interest" }] }), "about_too_many"],
        [() => store.notes.edit(2, 1, { about: [{ name: `${rex.name} `.repeat(8), kind: "interest" }] }, 6000, "you"), "about_name_too_long"],
        [() => store.notes.edit(2, 1, { about: `${rex.name}` as unknown as [] }, 6000, "you"), "about_malformed"],
        [() => store.notes.restore(1, { text: "Back", about: [{ name: " You ", kind: "decision" }] }, 6000), "about_you"],
        [() => store.notes.restore(1, { text: "Back", about: [{ name: "​", kind: "interest" }] }, 6000), "about_name_empty"],
      ];
      for (const [refused, code] of refusals) {
        const error = await refused().catch((reason: unknown) => reason);
        expect(error, code).toBeInstanceOf(NoteRefused);
        expect(error).toMatchObject({ code, message: `a note was refused: ${code}` });
        errors.push(String(error), (error as Error).stack ?? "");
      }
      kept = [...storage.kv.list()].map(([key, value]) => `${key} ${JSON.stringify(value)}`).join("\n");
    });
    const lines = logged.mock.calls.map((call) => call.map(String).join(" "));
    expect(lines.some((text) => text.includes("outbox.conflicted"))).toBe(true);
    expect(lines.some((text) => text.includes("outbox.dropped"))).toBe(true);
    expect(lines.some((text) => text.includes("outbox.held"))).toBe(true);
    for (const canary of [...canaries, "cs-kind-0e1f", "cs-more-77aa", "CS-51AE", "CS-7D20"]) {
      expect(lines.join("\n"), canary).not.toContain(canary);
      expect(errors.join("\n"), canary).not.toContain(canary);
      expect(kept, canary).not.toContain(canary);
    }
  });
});

describe("the sealed pages: the generator's pages keep the names as tokens, and what a person or the model wrote is kept as written", () => {
  /** What the storage keeps of a note or a page, opened: its `text` or `article` as kept (any tokens in it) and the `tk` mark. */
  const keptRow = (world: Pick<World, "storage" | "keys">, table: "notes" | "pages", where: string): Record<string, unknown> => {
    const [row] = world.storage.sql.exec(`SELECT record, sealed, version FROM ${table} WHERE ${where}`).toArray();
    const ctx = {
      use: "record" as const,
      scope: "core" as const,
      kind: table === "notes" ? "note" : "page",
      id: String(row?.record),
      version: Number(row?.version),
    };
    return JSON.parse(new TextDecoder().decode(world.keys.open(ctx, new Uint8Array(row?.sealed as ArrayBuffer)))) as Record<string, unknown>;
  };
  const keptPage = (world: Pick<World, "storage" | "keys">, address: string): { readonly article: unknown; readonly tk?: unknown } => {
    const [row] = world.storage.sql.exec("SELECT id FROM pages ORDER BY id").toArray();
    expect(row).toBeDefined();
    for (const each of world.storage.sql.exec("SELECT id FROM pages ORDER BY id").toArray()) {
      const { article, tk, address: at } = keptRow(world, "pages", `id = '${String(each.id)}'`);
      if (at === address || (at === undefined && address === "")) {
        return { article, tk };
      }
    }
    const { article, tk } = keptRow(world, "pages", `id = '${String(row?.id)}'`);
    return { article, tk };
  };
  /** The generator's write: the words, and the same article with the names as tokens, by the seed alone (`system`). */
  const generated = (template: string) => ({ by: "sylo" as const, outside: false, system: true as const, template, names: ["Jack"] });
  const YouWords = "Jack is the main user of [[concept/your-sylo|Max]]. Jack started using Sylo on Oct 20, 2026.[^n1]";
  const YouTemplate = "{user} is the main user of [[concept/your-sylo|{sylo}]]. {user} started using Sylo on Oct 20, 2026.[^n1]";

  async function withYouPage(run: (world: World) => Promise<void>): Promise<void> {
    await inWorld(new TestBackend(person), async (world) => {
      await world.store.profile.set({ name: "Max", character: "fox", personName: "Jack", at: 1 });
      await world.store.notes.add("Jack started using Sylo on Oct 20, 2026.", 1000, { outside: false, by: "sylo" });
      const made = await world.store.pages.write({ subject: "you" }, YouWords, 0, generated(YouTemplate), 2000);
      expect(made.outcome).toBe("done");
      await run(world);
    });
  }

  it("keeps the tokens of the generator's template, sealed with the mark, and reads the names held now so a rename follows at once", async () => {
    await withYouPage(async (world) => {
      const { store, storage } = world;
      expect(keptPage(world, "person/you")).toEqual({ article: YouTemplate, tk: 1 });
      expect(dump(storage)).not.toContain("Jack is the main user");
      expect((await store.pages.get({ address: "person/you" }))?.article).toBe(YouWords);
      await store.profile.set({ name: "Pip", character: "fox", personName: "Ana Lee", at: 2 });
      expect((await store.pages.get({ address: "person/you" }))?.article).toBe(
        "Ana Lee is the main user of [[concept/your-sylo|Pip]]. Ana Lee started using Sylo on Oct 20, 2026.[^n1]",
      );
      await store.profile.set({ name: "Pip", character: "fox", at: 3 });
      expect((await store.pages.get({ address: "person/you" }))?.article).toBe(
        "The person is the main user of [[concept/your-sylo|Pip]]. The person started using Sylo on Oct 20, 2026.[^n1]",
      );
    });
  });

  it("takes a template from the seed alone, and only when it reads as exactly the words written", async () => {
    await inWorld(new TestBackend(person), async (world) => {
      const { store } = world;
      await store.profile.set({ name: "Max", character: "fox", personName: "Jack", at: 1 });
      await store.notes.add("Jack started using Sylo on Oct 20, 2026.", 1000, { outside: false, by: "sylo" });
      // a template that reads as the words: the tokens are kept
      const made = await store.pages.write({ subject: "you" }, YouWords, 0, generated(YouTemplate), 2000);
      expect(made.outcome).toBe("done");
      expect(keptPage(world, "person/you")).toEqual({ article: YouTemplate, tk: 1 });
      // the seed's next write with a template that says something else than the words: the words are kept as written
      await store.notes.add("Jack likes tea.", 1100, { outside: false, by: "you" });
      const page = await store.pages.get({ address: "person/you" });
      const more = `${YouWords} Jack likes tea.[^n2]`;
      const stray = await store.pages.write({ id: page?.id ?? "" }, more, page?.version ?? 0, generated("{user} is someone else.[^n2]"), 2100);
      expect(stray.outcome).toBe("done");
      expect(keptPage(world, "person/you")).toEqual({ article: more, tk: undefined });
    });
  });

  it("ignores a template on a write that is not the seed's: the words are kept as written", async () => {
    await inWorld(new TestBackend(person), async (world) => {
      const { store } = world;
      await store.profile.set({ name: "Max", character: "fox", personName: "Jack", at: 1 });
      await store.notes.add("Jack started using Sylo on Oct 20, 2026.", 1000, { outside: false, by: "sylo" });
      const theirs = await store.pages.write({ subject: "you" }, YouWords, 0, { by: "you", template: YouTemplate } as never, 2000);
      expect(theirs.outcome).toBe("done");
      expect(keptPage(world, "person/you")).toEqual({ article: YouWords, tk: undefined });
    });
  });

  it("keeps the template the model wrote the person's own page with, so a rename follows it, and keeps no other page's", async () => {
    await inWorld(new TestBackend(person), async (world) => {
      const { store } = world;
      await store.profile.set({ name: "Max", character: "fox", personName: "Nora", at: 1 });
      await store.notes.add("Nora has a sister.", 1000, { outside: false, by: "sylo" });
      const about = [{ name: "Nora Kim", kind: "person" as const }];
      await store.notes.add("Nora Kim is the mother of Nora.", 1001, { outside: false, by: "you", about });
      const template = "{user} is a person whose family lives in Porto.[^n1]";
      const words = "Nora is a person whose family lives in Porto.[^n1]";
      expect((await store.pages.write({ subject: "you" }, words, 0, { outside: false, by: "sylo", names: ["Nora"], template }, 2000)).outcome).toBe("done");
      expect(keptPage(world, "person/you")).toEqual({ article: template, tk: 1 });
      // a relative who shares the name: her page is the words as written, whatever template is handed
      const mother = "Nora Kim is the mother of Nora.[^n2]";
      const other = { outside: false, by: "sylo" as const, names: ["Nora Kim"], template: "{user} Kim is the mother of {user}.[^n2]" };
      expect((await store.pages.write({ subject: { name: "Nora Kim", kind: "person" } }, mother, 0, other, 2100)).outcome).toBe("done");
      await store.profile.set({ name: "Max", character: "fox", personName: "Rowan", at: 2 });
      expect((await store.pages.get({ address: "person/you" }))?.article).toBe("Rowan is a person whose family lives in Porto.[^n1]");
      expect((await store.pages.get({ address: "person/nora-kim" }))?.article).toBe(mother);
    });
  });

  it("keeps a template of the model's own page only when it reads back as the words", async () => {
    await inWorld(new TestBackend(person), async (world) => {
      const { store } = world;
      await store.profile.set({ name: "Max", character: "fox", personName: "Nora", at: 1 });
      await store.notes.add("Nora has a sister.", 1000, { outside: false, by: "sylo" });
      const words = "Nora has a sister.[^n1]";
      expect(
        (await store.pages.write({ subject: "you" }, words, 0, { outside: false, by: "sylo", names: ["Nora"], template: "{user} has two sisters.[^n1]" }, 2000))
          .outcome,
      ).toBe("done");
      expect(keptPage(world, "person/you")).toEqual({ article: words, tk: undefined });
    });
  });

  it("keeps the tokens when the page is sealed again with the words it already reads as, even while no name is held, and drops them for words that are new", async () => {
    await withYouPage(async (world) => {
      const { store } = world;
      await store.profile.set({ name: "Max", character: "fox", at: 2 });
      const page = await store.pages.get({ address: "person/you" });
      expect(page?.article).toContain("The person is the main user");
      expect((await store.pages.setImportance(page?.id ?? "", page?.version ?? 0, 70)).outcome).toBe("done");
      expect(keptPage(world, "person/you")).toEqual({ article: YouTemplate, tk: 1 });
      await store.profile.set({ name: "Max", character: "fox", personName: "Ana", at: 3 });
      expect((await store.pages.get({ address: "person/you" }))?.article).toContain("Ana is the main user");

      // the person edits the words: what they wrote is kept as they wrote it, their name in it included
      const now = await store.pages.get({ address: "person/you" });
      const edited = `${now?.article ?? ""} I like it here.`;
      const done = await store.pages.write({ id: now?.id ?? "" }, edited, now?.version ?? 0, { outside: false, by: "you" }, 3000);
      expect(done.outcome).toBe("done");
      expect(keptPage(world, "person/you")).toEqual({ article: edited, tk: undefined });
      await store.profile.set({ name: "Max", character: "fox", personName: "Zed", at: 4 });
      expect((await store.pages.get({ address: "person/you" }))?.article).toBe(edited);
    });
  });

  it("says a note to its owner from the token while no name is held: 'Your ...' for what is theirs, and words that only say 'the person's' as they are", async () => {
    await inWorld(new TestBackend(person), async (world) => {
      const { store } = world;
      await store.profile.set({ name: "Max", character: "fox", at: 1 });
      await store.notes.add("The person's locker is A4.", 1000, { outside: false, by: "sylo", stored: "{user}'s locker is A4." });
      await store.notes.add("Ana met a man; the person's name is Tom. The person's bus is the 12.", 1001, {
        outside: false,
        by: "sylo",
        stored: "Ana met a man; the person's name is Tom. {user}'s bus is the 12.",
      });
      // no token: someone's words, and a note of code's from before the token, which is read by its opening words alone
      await store.notes.add("The person's coming at 5.", 1002, { outside: false, by: "sylo" });
      await store.notes.add("The person's gym bag is blue.", 1003, { outside: false, by: "sylo" });
      await store.notes.add("The person's gym bag is red.", 1004, { outside: false, by: "you" });
      const notes = [...(await store.notes.list({ limit: 10 }))].reverse();
      // what every other reader gets is as it was
      expect(texts(notes)[0]).toBe("The person's locker is A4.");
      expect(store.notes.ownerWords?.(notes)).toEqual([
        "Your locker is A4.",
        "Ana met a man; the person's name is Tom. Your bus is the 12.",
        undefined,
        "Your gym bag is blue.",
        undefined,
      ]);
      // with a name held every note is said as it reads
      await store.profile.set({ name: "Max", character: "fox", personName: "Sam Rivera", at: 2 });
      const named = [...(await store.notes.list({ limit: 10 }))].reverse();
      expect(texts(named)[0]).toBe("Sam Rivera's locker is A4.");
      expect(store.notes.ownerWords?.(named)).toEqual([undefined, undefined, undefined, undefined, undefined]);
    });
  });

  it("reads a note kept as 'The person's ...' with the name, and seals it again in token form", async () => {
    await inWorld(new TestBackend(person), async (world) => {
      const { store } = world;
      await store.profile.set({ name: "Max", character: "fox", personName: "Mira", at: 1 });
      await store.notes.add("The person's locker is B12.", 1000, { outside: false, by: "sylo" });
      const id = world.storage.sql.exec("SELECT id FROM notes ORDER BY id").toArray()[0]?.id;
      expect(texts(await store.notes.list({ limit: 10 }))).toEqual(["Mira's locker is B12."]);
      expect(store.names.tokeniseNotes()).toMatchObject({ done: true, resealed: 1 });
      expect(keptRow(world, "notes", `id = ${String(id)}`)).toMatchObject({ text: "{user}'s locker is B12.", tk: 1 });
      expect(texts(await store.notes.list({ limit: 10 }))).toEqual(["Mira's locker is B12."]);
    });
  });

  it("moves the notes kept before the tokens to the token once, leaves the person's own words as typed, and then follows a rename", async () => {
    await inWorld(new TestBackend(person), async (world) => {
      const { store } = world;
      await store.notes.add("Jack met Medlyn on Hinge", 1000, { outside: false, by: "sylo" });
      await store.notes.add("Jack's own words about Jack", 1100, { outside: false, by: "you" });
      // no name held yet: nothing moves, and the pass is not marked done
      expect(store.names.tokeniseNotes()).toEqual({ done: false, resealed: 0, skipped: 0 });
      await store.profile.set({ name: "Max", character: "fox", personName: "Jack", at: 1 });
      const [first, second] = [0, 1].map((at) => world.storage.sql.exec("SELECT id FROM notes ORDER BY id").toArray()[at]?.id);
      expect(keptRow(world, "notes", `id = ${String(first)}`).tk).toBeUndefined();
      expect(store.names.tokeniseNotes()).toEqual({ done: true, resealed: 1, skipped: 0 });
      expect(keptRow(world, "notes", `id = ${String(first)}`)).toMatchObject({ text: "{user} met Medlyn on Hinge", tk: 1 });
      expect(keptRow(world, "notes", `id = ${String(second)}`)).toMatchObject({ text: "Jack's own words about Jack" });
      expect(keptRow(world, "notes", `id = ${String(second)}`).tk).toBeUndefined();
      // a second run seals nothing
      expect(store.names.tokeniseNotes()).toEqual({ done: true, resealed: 0, skipped: 0 });
      await store.profile.set({ name: "Max", character: "fox", personName: "Mira", at: 2 });
      const read = texts(await store.notes.list({ limit: 10 }));
      expect(read).toContain("Mira met Medlyn on Hinge");
      expect(read).toContain("Jack's own words about Jack");
      expect(dump(world.storage)).not.toContain("met Medlyn");
    });
  });

  describe("the move of older notes to the token, when it fails", () => {
    const Mark = "notes.tokenized";
    const Cursor = "notes.tokenized.at";
    const rowsOf = (world: World) =>
      world.storage.sql
        .exec("SELECT id, sealed, version, rev FROM notes ORDER BY id")
        .toArray()
        .map((row) => JSON.stringify([row.id, [...new Uint8Array(row.sealed as ArrayBuffer)], row.version, row.rev]));
    const outboxOf = (world: World) =>
      JSON.stringify(
        world.storage.sql
          .exec("SELECT * FROM outbox ORDER BY id")
          .toArray()
          .map((row) => [row.id, row.op, row.version, [...new Uint8Array((row.envelope as ArrayBuffer | null) ?? new ArrayBuffer(0))]]),
      );
    /** The same storage and keys as `world`'s store, behind a sealer that can be locked and unlocked at will (a locked one refuses to open anything, as a store without keys does). */
    const gated = (world: World) => {
      const state: { locked: boolean } = { locked: false };
      const sealer = new Proxy(world.keys, {
        get(target, key) {
          if (state.locked && key === "unlocked") {
            return false;
          }
          if (state.locked && key === "open") {
            // the profile still opens (its name is what a running object holds); a note does not
            return (ctx: { readonly kind: string }, envelope: Uint8Array) => {
              if (ctx.kind === "note") {
                throw new SealedStoreLocked();
              }
              return (target.open as (ctx: unknown, envelope: Uint8Array) => Uint8Array)(ctx, envelope);
            };
          }
          const value = Reflect.get(target, key) as unknown;
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      return { store: new SealedStore(world.storage, sealer), state };
    };
    const seed = async (world: World, count: number) => {
      await world.store.profile.set({ name: "Max", character: "fox", personName: "Jack", at: 1 });
      for (let at = 0; at < count; at++) {
        await world.store.notes.add(`Jack has kept thing number ${String(at)}`, 1000 + at, { outside: false, by: "sylo" });
      }
    };

    it("leaves the mark and the cursor unset when the store is locked, and a later keyed run finishes", async () => {
      await inWorld(new TestBackend(person), async (world) => {
        await seed(world, 3);
        const before = rowsOf(world);
        const { store, state } = gated(world);
        state.locked = true;
        expect(() => store.names.tokeniseNotes()).toThrow(SealedStoreLocked);
        expect(world.storage.kv.get(Mark)).toBeUndefined();
        expect(world.storage.kv.get(Cursor)).toBeUndefined();
        expect(rowsOf(world)).toEqual(before);
        state.locked = false;
        expect(store.names.tokeniseNotes()).toEqual({ done: true, resealed: 3, skipped: 0 });
        expect(world.storage.kv.get(Mark)).toBe(2);
      });
    });

    it("rolls the whole batch back when a write fails after an update, and a rerun finishes", async () => {
      await inWorld(new TestBackend(person), async (world) => {
        await seed(world, 3);
        const before = [rowsOf(world), outboxOf(world)];
        const real = world.storage.sql.exec.bind(world.storage.sql);
        let writes = 0;
        const spy = vi.spyOn(world.storage.sql, "exec").mockImplementation(((query: string, ...bindings: unknown[]) => {
          if (/^(?:INSERT INTO outbox|UPDATE outbox SET envelope)/u.test(query)) {
            writes += 1;
            if (writes === 2) {
              throw new Error("outbox broke");
            }
          }
          return real(query, ...bindings);
        }) as typeof world.storage.sql.exec);
        expect(() => world.store.names.tokeniseNotes()).toThrow("outbox broke");
        spy.mockRestore();
        expect([rowsOf(world), outboxOf(world)]).toEqual(before);
        expect(world.storage.kv.get(Mark)).toBeUndefined();
        expect(world.storage.kv.get(Cursor)).toBeUndefined();
        expect(keptRow(world, "notes", "id = 1").tk).toBeUndefined();
        expect((await world.store.notes.list({ limit: 10 })).map((note) => note.text)).toContain("Jack has kept thing number 0");
        expect(world.store.names.tokeniseNotes()).toEqual({ done: true, resealed: 3, skipped: 0 });
        expect(world.storage.kv.get(Mark)).toBe(2);
      });
    });

    it("skips one note that will not open, counts it, leaves its bytes, and finishes the rest", async () => {
      await inWorld(new TestBackend(person), async (world) => {
        await seed(world, 2);
        const [bad] = world.storage.sql.exec("SELECT id FROM notes ORDER BY id").toArray();
        world.storage.sql.exec("UPDATE notes SET sealed = ? WHERE id = ?", new Uint8Array(64).buffer, bad?.id as number);
        const [damaged] = rowsOf(world);
        const done = world.store.names.tokeniseNotes();
        expect(done).toEqual({ done: true, resealed: 1, skipped: 1 });
        expect(rowsOf(world)[0]).toBe(damaged);
        expect(world.storage.kv.get(Mark)).toBe(2);
      });
    });

    it("stops at a lock between batches: the first batch stays, the cursor is at its end, and the mark is unset", async () => {
      await inWorld(new TestBackend(person), async (world) => {
        await seed(world, 205);
        const { store, state } = gated(world);
        const realPut = world.storage.kv.put.bind(world.storage.kv);
        const spy = vi.spyOn(world.storage.kv, "put").mockImplementation(((key: string, value: unknown) => {
          realPut(key, value);
          if (key === Cursor) {
            state.locked = true;
          }
        }) as typeof world.storage.kv.put);
        expect(() => store.names.tokeniseNotes()).toThrow(SealedStoreLocked);
        spy.mockRestore();
        expect(world.storage.kv.get(Cursor)).toBe(200);
        expect(world.storage.kv.get(Mark)).toBeUndefined();
        expect(keptRow(world, "notes", "id = 1")).toMatchObject({ tk: 1 });
        state.locked = false;
        expect(store.names.tokeniseNotes()).toMatchObject({ done: true, resealed: 5 });
      });
    });
  });

  it("gives each page that keeps a token one version more on a rename, and no other, so a device reads it again", async () => {
    await withYouPage(async (world) => {
      const { store } = world;
      await store.notes.add("Oslo is a city in Norway.", 1100, {
        outside: false,
        by: "import",
        from: "file",
        batch: "b",
        about: [{ name: "Oslo", kind: "place" as const }],
      });
      await store.pages.write({ subject: { name: "Oslo", kind: "place" } }, "Oslo is a city in Norway.[^n2]", 0, { outside: false, by: "sylo" }, 2100);
      const you = await store.pages.get({ address: "person/you" });
      const oslo = await store.pages.get({ address: "place/oslo" });
      const told: string[] = [];
      store.watchPages((id) => told.push(id));
      await store.profile.set({ name: "Pip", character: "fox", personName: "Ana", at: 2 });
      expect(told).toEqual([]);
      expect(store.names.renamed()).toEqual([{ id: you?.id, was: you?.version, now: (you?.version ?? 0) + 1 }]);
      expect(told).toEqual([you?.id]);
      expect((await store.pages.get({ address: "place/oslo" }))?.version).toBe(oslo?.version);
      expect(keptPage(world, "person/you")).toEqual({ article: YouTemplate, tk: 1 });
    });
  });

  it("keeps a {user} or {sylo} the generator's text holds as words, escaped, and reads it back as written through a rename", async () => {
    await inWorld(new TestBackend(person), async (world) => {
      const { store } = world;
      await store.profile.set({ name: "Max", character: "fox", personName: "Jack", at: 1 });
      await store.notes.add("Jack likes the {user} template.", 1000, { outside: false, by: "sylo" });
      const words = "Jack likes the {user} template, and {user.first} and {sylo}.[^n1]";
      const template = "{user} likes the {\u2060user} template, and {\u2060user.first} and {\u2060sylo}.[^n1]";
      expect((await store.pages.write({ subject: "you" }, words, 0, generated(template), 2000)).outcome).toBe("done");
      expect(keptPage(world, "person/you")).toEqual({ article: template, tk: 1 });
      expect((await store.pages.get({ address: "person/you" }))?.article).toBe(words);
      await store.profile.set({ name: "Pip", character: "fox", personName: "Ana", at: 2 });
      expect((await store.pages.get({ address: "person/you" }))?.article).toBe("Ana likes the {user} template, and {user.first} and {sylo}.[^n1]");
    });
  });

  it("keeps a page the person or the model wrote exactly as written: names, braces and ordinary words alike", async () => {
    await inWorld(new TestBackend(person), async (world) => {
      const { store } = world;
      await store.profile.set({ name: "Max", character: "fox", personName: "May Chen", at: 1 });
      await store.notes.add("May 3 is the deadline.", 1000, { outside: false, by: "you" });
      const words = "May 3 is the deadline. May Chen moved to Porto in May 2024. The person is {user}.[^n1] Max texts May.";
      expect((await store.pages.write({ subject: "you" }, words, 0, { outside: false, by: "sylo", names: ["May Chen", "Max"] }, 2000)).outcome).toBe("done");
      expect(keptPage(world, "person/you")).toEqual({ article: words, tk: undefined });
      await store.profile.set({ name: "Pip", character: "fox", personName: "Mia Lee", at: 2 });
      expect((await store.pages.get({ address: "person/you" }))?.article).toBe(words);
      await store.profile.set({ name: "Pip", character: "fox", at: 3 });
      expect((await store.pages.get({ address: "person/you" }))?.article).toBe(words);
      expect(store.names.renamed()).toEqual([]);
    });
  });

  it("moves only the pages the seed names, and only those still at the version it wrote and still reading the same: a dry run writes nothing, an apply seals once, nothing a reader sees changes", async () => {
    await inWorld(new TestBackend(person), async (world) => {
      const { store } = world;
      // written before the tokens were on: the words as they were said
      await store.profile.set({ name: "Max", character: "fox", personName: "Jack", at: 1 });
      await store.notes.add("Jack started using Sylo on Oct 20, 2026.", 1000, { outside: false, by: "sylo" });
      await store.notes.add("Max works for Jack.", 1100, { outside: false, by: "sylo", about: [{ name: "Your Sylo", kind: "concept" as const }] });
      await store.notes.add("Jack likes sushi.", 1200, { outside: false, by: "you", about: [{ name: "Sushi", kind: "interest" as const }] });
      await store.pages.write({ subject: "you" }, YouWords, 0, { outside: false, by: "sylo", system: true }, 2000);
      await store.pages.write(
        { subject: { name: "Your Sylo", kind: "concept" } },
        "Max is [[person/you|Jack]]'s primary Sylo.[^n2]",
        0,
        { outside: false, by: "sylo", system: true },
        2100,
      );
      await store.pages.write({ subject: { name: "Sushi", kind: "interest" } }, "Jack likes sushi.[^n3]", 0, { outside: false, by: "you" }, 2200);
      const you = await store.pages.get({ address: "person/you" });
      const sylo = await store.pages.get({ address: "concept/your-sylo" });
      const sushi = await store.pages.get({ address: "interest/sushi" });
      const seeded = [
        { id: you?.id ?? "", version: you?.version ?? 0, template: YouTemplate },
        { id: sylo?.id ?? "", version: sylo?.version ?? 0, template: "{sylo} is [[person/you|{user}]]'s primary Sylo.[^n2]" },
        // a page the person wrote is not the seed's, and the template does not read as its words either
        { id: sushi?.id ?? "", version: (sushi?.version ?? 0) + 1, template: "{user} likes sushi.[^n3]" },
        // nor is a template that says something else
        { id: "nowhere", version: 1, template: "{user}" },
      ];
      const read = async () => (await store.pages.list({ limit: 10 })).map((page) => [page.address, page.version, page.article]);
      const before = await read();

      expect(store.names.tokenisePages(false, seeded)).toBe(2);
      expect(keptPage(world, "person/you")).toEqual({ article: YouWords, tk: undefined });

      expect(store.names.tokenisePages(true, seeded)).toBe(2);
      expect(keptPage(world, "person/you")).toEqual({ article: YouTemplate, tk: 1 });
      expect(await read()).toEqual(before);
      // the sushi page stays as the person wrote it, whatever the template said
      const [last] = (await store.pages.list({ limit: 10 })).filter((page) => page.address === "interest/sushi");
      expect(last?.article).toBe("Jack likes sushi.[^n3]");
      expect(store.names.tokenisePages(true, seeded)).toBe(0);

      await store.profile.set({ name: "Pip", character: "fox", personName: "Ana", at: 3 });
      const after = await store.pages.list({ limit: 10 });
      expect(after.find((page) => page.address === "person/you")?.article).toContain("Ana is the main user");
      expect(after.find((page) => page.address === "interest/sushi")?.article).toBe("Jack likes sushi.[^n3]");
    });
  });
});

describe("the sealed notes: what a person or the model wrote is kept as written", () => {
  const keptText = (world: Pick<World, "storage" | "keys">, id: number): Record<string, unknown> => {
    const [row] = world.storage.sql.exec(`SELECT record, sealed, version FROM notes WHERE id = ${id}`).toArray();
    const ctx = { use: "record" as const, scope: "core" as const, kind: "note", id: String(row?.record), version: Number(row?.version) };
    return JSON.parse(new TextDecoder().decode(world.keys.open(ctx, new Uint8Array(row?.sealed as ArrayBuffer)))) as Record<string, unknown>;
  };
  interface SealedNotesInner {
    trim(id: number, sources: readonly never[]): void;
    give(id: number, sources: readonly never[], weights: { readonly importance: number; readonly confidence: number }, at: number): void;
    stripQuotes(deleted: readonly string[]): boolean;
  }

  it("seals the words as they are: no token, no mark, a name or a brace or 'the person' or 'May 3' alike, through a rename and a removed name", async () => {
    await inWorld(new TestBackend(person), async (world) => {
      const { store } = world;
      await store.profile.set({ name: "Max", character: "fox", personName: "May Chen", at: 1 });
      const samples = [
        "May Chen likes sushi.",
        "May 3 is the deadline.",
        "Jack met the person who runs the bakery.",
        "Max works for May Chen, and {user} and {user.first} and {sylo} are words.",
        "Max is a friend from school.",
      ];
      for (const text of samples) {
        const note = await store.notes.add(text, 1000, { outside: false, by: "you" });
        expect(note.text).toBe(text);
        expect(keptText(world, note.id)).toMatchObject({ text });
        expect(keptText(world, note.id).tk).toBeUndefined();
      }
      await store.profile.set({ name: "Pip", character: "fox", personName: "Mia Lee", at: 2 });
      await store.profile.set({ name: "Pip", character: "fox", at: 3 });
      expect((await store.notes.list({ limit: 10 })).map((note) => note.text).toReversed()).toEqual(samples);
    });
  });

  it("keeps a note literal through a reseal and an edit made while no name is held: 'the person' is never turned into a name", async () => {
    await inWorld(new TestBackend(person), async (world) => {
      const { store } = world;
      await store.profile.set({ name: "Max", character: "fox", personName: "Jack", at: 1 });
      await store.notes.add("Jack met the person who runs the bakery.", 1000, { outside: false, by: "you" });
      await store.notes.add("May 3 is the deadline.", 1100, { outside: false, by: "you" });
      await store.profile.set({ name: "Max", character: "fox", at: 2 });
      expect((await store.notes.edit(1, 1, { text: "Jack met the person who runs the bakery. Again today." }, 2000, "you")).outcome).toBe("done");
      const inner = store.notes as unknown as SealedNotesInner;
      inner.trim(2, []);
      inner.give(2, [], { importance: 0.5, confidence: 0.5 }, 2100);
      inner.stripQuotes(["nobody"]);
      await store.profile.set({ name: "Max", character: "fox", personName: "Mia", at: 3 });
      expect((await store.notes.list({ limit: 10 })).map((note) => note.text).toReversed()).toEqual([
        "Jack met the person who runs the bakery. Again today.",
        "May 3 is the deadline.",
      ]);
      expect(keptText(world, 1).text).toBe("Jack met the person who runs the bakery. Again today.");
      expect(keptText(world, 2).text).toBe("May 3 is the deadline.");
      expect(keptText(world, 2).tk).toBeUndefined();
    });
  });

  // Probes run against the real sealed store. They found a name turned into a token where it was an ordinary
  // word, "the person" turned back into a name, and a surname or a first name cut in two. Notes are kept as written now, so each reads as written.
  describe("the review's probes", () => {
    const prof = (personName: string | undefined, at: number, name = "Max") =>
      ({ name, character: "fox", ...(personName === undefined ? {} : { personName }), at }) as const;
    const readAll = async (store: SealedStore) => (await store.notes.list({ limit: 50 })).map((note) => note.text).toReversed();

    it("P1 a first name that is an ordinary word is only a word: a rename or a removed name changes none of these notes", async () => {
      const cases: [string, string[]][] = [
        ["Will Smith", ["Will you call mom tomorrow?", "Will it rain on Friday?", "Will Smith likes tea."]],
        ["May Chen", ["May 3 is the deadline.", "May I bring a friend?", "In May, we go to Porto."]],
        ["Bill Gates", ["Bill is due Friday.", "Pay the electricity bill. Bill arrives Monday."]],
        ["Grace Park", ["Grace periods end in June.", "Hope you are well."]],
        ["Mark Lee", ["Mark it done when finished.", "Mark the date."]],
      ];
      for (const [name, notes] of cases) {
        await inWorld(new TestBackend(person), async (world) => {
          const { store } = world;
          await store.profile.set(prof(name, 1));
          for (const [at, text] of notes.entries()) {
            await store.notes.add(text, 1000 + at, { outside: false, by: "you" });
          }
          expect(await readAll(store)).toEqual(notes);
          await store.profile.set(prof("Mia Lee", 2));
          expect(await readAll(store)).toEqual(notes);
          await store.profile.set(prof(undefined, 3));
          expect(await readAll(store)).toEqual(notes);
          for (const [at, text] of notes.entries()) {
            expect(keptText(world, at + 1)).toMatchObject({ text });
          }
        });
      }
    });

    it("P2 the person's own page, written by the model with a month for a name: kept as written, a rename changes nothing in it", async () => {
      await inWorld(new TestBackend(person), async (world) => {
        const { store } = world;
        await store.profile.set(prof("May Chen", 1));
        await store.notes.add("May moved to Porto in May 2024.", 1000, { outside: false, by: "you" });
        const words = "May Chen moved to Porto in May 2024.[^n1] May will visit Will in June.[^n1]";
        expect((await store.pages.write({ subject: "you" }, words, 0, { outside: false, by: "sylo", names: ["May Chen"] }, 2000)).outcome).toBe("done");
        await store.profile.set(prof("Mia Lee", 2));
        expect((await store.pages.get({ address: "person/you" }))?.article).toBe(words);
      });
    });

    it("P3 a name goes to another, to none and back: every note reads exactly what was written, after a background reseal too", async () => {
      await inWorld(new TestBackend(person), async (world) => {
        const { store } = world;
        const words = ["Jack likes tea. Jack Kim's car is red.", "Jack's sister Ana met Jack at noon, and Jack Kim paid.", "JACK KIM signed. jack likes tea."];
        await store.profile.set(prof("Jack Kim", 1));
        for (const [at, text] of words.entries()) {
          await store.notes.add(text, 1000 + at, { outside: false, by: "you" });
        }
        await store.profile.set(prof("John", 2));
        expect(await readAll(store)).toEqual(words);
        await store.profile.set(prof(undefined, 3));
        (store.notes as unknown as SealedNotesInner).give(2, [], { importance: 0.5, confidence: 0.5 }, 2100);
        expect(await readAll(store)).toEqual(words);
        await store.profile.set(prof("Jack Kim", 4));
        expect(await readAll(store)).toEqual(words);
      });
    });

    it("P5 notes and a page about a relative who shares the surname are as written, and so is every other page", async () => {
      await inWorld(new TestBackend(person), async (world) => {
        const { store } = world;
        await store.profile.set(prof("Jack Kim", 1));
        const about = [{ name: "Sarah Kim", kind: "person" as const }];
        await store.notes.add("Sarah Kim is married to Jack.", 1000, { outside: false, by: "you", about });
        await store.notes.add("Jack's wife Sarah loves tea.", 1001, { outside: false, by: "you", about });
        const article = "Sarah Kim is married to Jack.[^n1] Jack's wife Sarah loves tea.[^n2]";
        expect((await store.pages.write({ subject: { name: "Sarah Kim", kind: "person" } }, article, 0, { outside: false, by: "sylo" }, 2000)).outcome).toBe(
          "done",
        );
        await store.profile.set(prof("John Kim", 2));
        expect((await store.pages.get({ address: "person/sarah-kim" }))?.article).toBe(article);
        expect(await readAll(store)).toEqual(["Sarah Kim is married to Jack.", "Jack's wife Sarah loves tea."]);
      });
    });

    it("P6 braces a person or the model wrote reach every reader as written, with a name and without, and no word joiner shows", async () => {
      await inWorld(new TestBackend(person), async (world) => {
        const { store } = world;
        await store.profile.set(prof("Jack", 1));
        const notes = ["Template: Hello {user}, I am {sylo}. Jack wrote it.", "Max says {user.first} hi."];
        await store.notes.add(notes[0] as string, 1000, { outside: false, by: "you" });
        await store.notes.add(notes[1] as string, 1001, { outside: false, by: "sylo", about: [{ name: "Your Sylo", kind: "concept" as const }] });
        const article = "Jack keeps a template: Hello {user}.[^n1]";
        expect((await store.pages.write({ subject: "you" }, article, 0, { outside: false, by: "sylo", names: ["Jack"] }, 2000)).outcome).toBe("done");
        for (const at of [2, 3]) {
          await store.profile.set(prof(at === 2 ? undefined : "Ana", at));
          expect(await readAll(store)).toEqual(notes);
          expect((await store.notes.search("template", 5)).map((note) => note.text)).toEqual([notes[0]]);
          expect((await store.pages.get({ address: "person/you" }))?.article).toBe(article);
        }
        expect(JSON.stringify(await readAll(store))).not.toContain("\u2060");
      });
    });

    it("P7 a note from before is the words it holds: sealed again it stays so, and a rename leaves it", async () => {
      await inWorld(new TestBackend(person), async (world) => {
        const { store } = world;
        await store.profile.set(prof("Jack", 1));
        await store.notes.add("Jack likes {user} tea.", 1000, { outside: false, by: "you" });
        (store.notes as unknown as SealedNotesInner).give(1, [], { importance: 0.5, confidence: 0.5 }, 2100);
        expect(keptText(world, 1)).toMatchObject({ text: "Jack likes {user} tea." });
        expect(keptText(world, 1).tk).toBeUndefined();
        await store.profile.set(prof("John", 2));
        expect(await readAll(store)).toEqual(["Jack likes {user} tea."]);
      });
    });

    it("P8 a name of three words, and a first name of two, are cut nowhere: the words stay whole through a rename", async () => {
      await inWorld(new TestBackend(person), async (world) => {
        const { store } = world;
        await store.profile.set(prof("Mary Ann Lee", 1));
        const text = "Mary Ann likes tea. Mary likes coffee. Mary Ann Lee likes water.";
        await store.notes.add(text, 1000, { outside: false, by: "you" });
        await store.profile.set(prof("Jo Park", 2));
        expect(await readAll(store)).toEqual([text]);
      });
    });
  });
});

describe("the seed over the sealed store, with the names as tokens", () => {
  const stored = (world: Pick<World, "storage" | "keys">, address: string): { readonly article: unknown; readonly tk: unknown } => {
    for (const row of world.storage.sql.exec("SELECT id, record, sealed, version FROM pages ORDER BY id").toArray()) {
      const ctx = { use: "record" as const, scope: "core" as const, kind: "page", id: String(row.record), version: Number(row.version) };
      const payload = JSON.parse(new TextDecoder().decode(world.keys.open(ctx, new Uint8Array(row.sealed as ArrayBuffer)))) as Record<string, unknown>;
      if (payload.address === address) {
        return { article: payload.article, tk: payload.tk };
      }
    }
    throw new Error(`no page at ${address}`);
  };

  /** The seed on a sealed store with its names and the operator's flag in the test's hands. */
  function seedOn(world: World, start: { tokens: boolean; person?: string | undefined; sylo?: string | undefined }) {
    const kv = new Map<string, unknown>();
    const held = { ...start };
    const failures: unknown[] = [];
    const logs: [string, Record<string, unknown>][] = [];
    const { store } = world;
    const seed = new MepediaSeed({
      kept: { get: (key) => kv.get(key), put: (key, value) => void kv.set(key, value) },
      ready: () => true,
      named: () => true,
      names: () => ({ person: held.person, sylo: held.sylo }),
      startedAt: () => Date.UTC(2026, 9, 20, 12),
      now: () => Date.UTC(2026, 9, 21),
      dayOf: async () => "2026-10-20",
      keeping: async () => ({ state: "default" }),
      pages: store.pages,
      notes: store.notes,
      addNote: (text, at, origin) => store.notes.add(text, at, origin),
      notesChanged: async () => {},
      serialize: (task) => task(),
      tell: async () => {},
      settle: async () => {},
      nameTokens: () => held.tokens,
      log: (event, fields) => void logs.push([event, fields ?? {}]),
      failed: (error) => void failures.push(error),
    });
    const tokens = new NameTokens({
      store: store.names,
      seeded: () => seed.tokenForms(),
      names: () => ({ person: held.person, sylo: held.sylo }),
      kept: { get: (key) => kv.get(key), put: (key, value) => void kv.set(key, value) },
      marker: () => "store-1",
      serialize: (task) => task(),
      ready: () => true,
      log: (event, fields) => void logs.push([event, fields ?? {}]),
      failed: (error) => void failures.push(error),
    });
    /** A new name pair kept the way a profile frame keeps it: the profile, the pages that keep a token a version more, the seed told and sweeping. */
    const rename = async (personName: string | undefined, sylo: string, at: number) => {
      held.person = personName;
      held.sylo = sylo;
      await store.profile.set({ name: sylo, character: "fox", ...(personName === undefined ? {} : { personName }), at });
      seed.moved(store.names.renamed());
      seed.sweep();
      await seed.settled();
    };
    return { seed, tokens, held, failures, logs, rename, kv };
  }

  const read = async (world: World, address: string) => (await world.store.pages.get({ address }))?.article ?? "";

  it("writes the person's page and the Sylo's with tokens, leaves the reference article as words, and a rename follows with no page written again", async () => {
    await inWorld(new TestBackend(person), async (world) => {
      const run = seedOn(world, { tokens: true, person: "Jack", sylo: "Max" });
      await world.store.profile.set({ name: "Max", character: "fox", personName: "Jack", at: 1 });
      run.seed.sweep();
      await run.seed.settled();
      expect(run.failures).toEqual([]);
      expect(stored(world, "person/you")).toMatchObject({ tk: 1 });
      expect(stored(world, "concept/your-sylo")).toMatchObject({ tk: 1 });
      expect(String(stored(world, "concept/your-sylo").article)).toContain("{sylo} is [[person/you|{user}]]'s primary [[concept/sylo|Sylo]].");
      expect(String(stored(world, "person/you").article)).not.toMatch(/Jack|Max/);
      expect(stored(world, "concept/sylo").tk).toBeUndefined();
      expect(await read(world, "concept/your-sylo")).toContain("Max is [[person/you|Jack]]'s primary [[concept/sylo|Sylo]].");

      const before = await world.store.pages.get({ address: "person/you" });
      await run.rename("Ana Lee", "Pip", 2);
      expect(await read(world, "concept/your-sylo")).toContain("Pip is [[person/you|Ana Lee]]'s primary");
      expect(await read(world, "person/you")).toContain("Ana Lee is the main user of [[concept/your-sylo|Pip]]");
      // the rename gave each token page one version, and the seed wrote nothing: the versions are the ones the rename gave
      expect((await world.store.pages.get({ address: "person/you" }))?.version).toBe((before?.version ?? 0) + 1);
      expect(stored(world, "person/you")).toMatchObject({ tk: 1 });
      // and the page is still the seed's: a second rename follows too
      await run.rename("Zed", "Rex", 3);
      expect(await read(world, "person/you")).toContain("Zed is the main user of [[concept/your-sylo|Rex]]");
      expect(run.failures).toEqual([]);
    });
  });

  it("writes the words when the tokens are off, and a Sylo that goes by Sylo reads in its plain words after a rename to it and back", async () => {
    await inWorld(new TestBackend(person), async (world) => {
      const run = seedOn(world, { tokens: false, person: "Jack", sylo: "Max" });
      await world.store.profile.set({ name: "Max", character: "fox", personName: "Jack", at: 1 });
      run.seed.sweep();
      await run.seed.settled();
      expect(stored(world, "person/you")).toMatchObject({
        tk: undefined,
        article: expect.stringContaining("Jack is the main user of [[concept/your-sylo|Max]]"),
      });
      expect(run.failures).toEqual([]);

      // on again: a rename writes the page anew, with its tokens, and a Sylo that goes by Sylo changes the words around the name, which a rename alone could not
      run.held.tokens = true;
      await run.rename("Jack", "Sylo", 2);
      expect(await read(world, "person/you")).toContain("chose how their Sylo looks");
      expect(stored(world, "person/you")).toMatchObject({ tk: 1 });
      await run.rename("Jack", "Max", 3);
      expect(await read(world, "person/you")).toContain("named Max and chose how Max looks");
      expect(stored(world, "person/you")).toMatchObject({ tk: 1 });
    });
  });

  it("turning the tokens off writes no new ones, keeps reading and following the ones written, and a page written again after that is words", async () => {
    await inWorld(new TestBackend(person), async (world) => {
      const run = seedOn(world, { tokens: true, person: "Jack", sylo: "Max" });
      await world.store.profile.set({ name: "Max", character: "fox", personName: "Jack", at: 1 });
      run.seed.sweep();
      await run.seed.settled();
      run.held.tokens = false;
      // reads are not behind the flag
      expect(await read(world, "person/you")).toContain("Jack is the main user");
      await run.rename("Ana", "Pip", 2);
      expect(await read(world, "person/you")).toContain("Ana is the main user of [[concept/your-sylo|Pip]]");
      // nothing needed writing: the page that keeps tokens still does, and still follows
      expect(stored(world, "person/you")).toMatchObject({ tk: 1 });
      // a change the words themselves need (a Sylo that goes by Sylo) is written anew, as words
      await run.rename("Ana", "Sylo", 3);
      expect(await read(world, "person/you")).toContain("chose how their Sylo looks");
      expect(stored(world, "person/you")).toMatchObject({ tk: undefined, article: expect.stringContaining("Ana is the main user") });
      expect(run.failures).toEqual([]);
    });
  });

  it("moves the seed's own pages written as words and no other: dry counts and writes nothing and is not counted again, apply seals once, a page the person edited stays as written", async () => {
    await inWorld(new TestBackend(person), async (world) => {
      const run = seedOn(world, { tokens: false, person: "Jack", sylo: "Max" });
      await world.store.profile.set({ name: "Max", character: "fox", personName: "Jack", at: 1 });
      run.seed.sweep();
      await run.seed.settled();
      const versions = async () => (await world.store.pages.list({ limit: 20 })).map((page) => [page.address, page.version, page.article]);
      const before = await versions();
      expect(stored(world, "person/you").tk).toBeUndefined();

      // the flag is off: the migration does nothing, whatever the operator set
      await run.tokens.wake("apply", false);
      expect(stored(world, "person/you").tk).toBeUndefined();
      run.held.tokens = true;
      await run.tokens.wake("dry", true);
      await run.tokens.wake("dry", true);
      expect(run.logs.filter(([event]) => event === "names.tokenise")).toEqual([["names.tokenise", { dry: 1, pages: 2, seen: 2 }]]);
      expect(stored(world, "person/you").tk).toBeUndefined();

      // the person edits the Sylo's page: it is theirs now
      const sylo = await world.store.pages.get({ address: "concept/your-sylo" });
      const edited = `${sylo?.article ?? ""} Max is my favourite.`;
      expect(
        (await world.store.pages.write({ id: sylo?.id ?? "" }, edited, sylo?.version ?? 0, { outside: false, by: "you", names: ["Max"] }, 5000)).outcome,
      ).toBe("done");
      const mid = await versions();

      await run.tokens.wake("apply", true);
      await run.tokens.wake("apply", true);
      expect(stored(world, "person/you")).toMatchObject({ tk: 1 });
      expect(stored(world, "concept/your-sylo")).toMatchObject({ tk: undefined, article: edited });
      expect(stored(world, "concept/sylo").tk).toBeUndefined();
      // what a reader sees and every version is what it was before the move
      expect(await versions()).toEqual(mid);
      expect(mid.length).toBe(before.length);
      expect(run.logs.filter(([event]) => event === "names.tokenise").at(-1)).toEqual(["names.tokenise", { dry: 0, pages: 1, seen: 1 }]);

      await run.rename("Ana", "Pip", 6);
      expect(await read(world, "person/you")).toContain("Ana is the main user");
      expect(await read(world, "concept/your-sylo")).toBe(edited);
      expect(run.failures).toEqual([]);
    });
  });
});
