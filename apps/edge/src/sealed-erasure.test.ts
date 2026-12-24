// An erased side thread in the sealed store, in workerd, with a real crypto core and a backend that checks every changeset as the real one
// does: what the erasure sends, what the backend then holds, what the outbox does when the backend refuses, and what a lost storage reads
// back. After each, the backend holds none of the erased words, and no storage read back from it holds them either.

import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { recordedWords } from "@sylo/loop/person-record";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BackendClient } from "./backend.ts";
import { History, type RestoreOutcome } from "./history.ts";
import { SCHEMA_STAMP_KEY } from "./migrate-once.ts";
import { type OutboxOutcome, sendOutbox } from "./outbox.ts";
import { SealedStore } from "./sealed-store.ts";
import { coreSigner } from "./service-key.ts";
import { syloStub } from "./sylo.ts";
import { type BackendAnswer, SyloBackend } from "./sylo-backend.ts";
import { type LiveIntent, SyloKeys } from "./sylo-keys.ts";
import { type KeptRecord, TEST_BACKEND_URL, TEST_SERVICE_KEY_NAME, TestBackend, TestPerson } from "./test-backend.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

const person = new TestPerson();

/** What the person wrote in the side thread, and what their Sylo answered there: words no test may find again once the thread is erased. */
const WORDS = "cn-er-41c7 harbour";
const REPLY = "cn-er-9a30 lighthouse";
const ERASED_WORDS = [WORDS, REPLY] as const;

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
  readonly kind: string;
  /** The record it changes: `m<seq>` for a message, `e<seq>` for an erasure, its kind for any other. */
  readonly record: string;
  readonly id: string;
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
  /** What happens here while the next changeset is on its way: after the backend has answered it, before the outbox reads the answer. */
  readonly meanwhile: (() => Promise<void>)[];
  /** Sends the outbox once. */
  send(): Promise<OutboxOutcome>;
  /** Sends the outbox until it is empty, a few times at most, and says what each send left. */
  drain(): Promise<OutboxOutcome[]>;
}

function localOf(record: string, kind: string): string {
  if (kind === "message") {
    return record.replace(/^.*-(\d+)$/, "m$1");
  }
  return kind === "erasure" ? record.replace(/^.*-(e\d+)$/, "$1") : kind;
}

function changesOf(body: Uint8Array): Posted[] {
  const parsed = JSON.parse(new TextDecoder().decode(body)) as { changes: { op: string; kind: string; id: string; version: number; envelope?: string }[] };
  // The source a note cites goes beside it; these tests are about the erasure, and the source-contract tests hold the sources' own.
  return parsed.changes
    .filter(({ kind }) => kind !== "source")
    .map(({ op, kind, id, version, envelope }) => ({ op, kind, record: localOf(id, kind), id, version, envelope }));
}

async function inWorld(backend: TestBackend, use: (world: World) => Promise<void>, before?: (storage: DurableObjectStorage) => void): Promise<void> {
  await runInDurableObject(anyStorage(), async (_instance, state) => {
    before?.(state.storage);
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
    const meanwhile: World["meanwhile"] = [];
    const post = async (body: Uint8Array): Promise<BackendAnswer<unknown>> => {
      const answer = script.shift() ?? (await reach.changeset(session, body));
      posted.push({ changes: changesOf(body), code: answer.ok ? "ok" : answer.code, body });
      await meanwhile.shift()?.();
      return answer;
    };
    const send = () => sendOutbox(store.outbox, post);
    const drain = async () => {
      const outcomes: OutboxOutcome[] = [];
      for (let tries = 0; tries < 8 && outcomes.at(-1) !== "drained"; tries++) {
        outcomes.push(await send());
      }
      return outcomes;
    };
    await use({ storage: state.storage, store, keys, session, reach, script, posted, meanwhile, send, drain });
  });
}

/** The changesets a world posted, each as its changes: `delete m2 v2`. */
function sent(world: World, from = 0): string[][] {
  // A changeset that carried a source alone has nothing to show here.
  return world.posted
    .slice(from)
    .filter(({ changes }) => changes.length > 0)
    .map(({ changes }) => changes.map(({ op, record, version }) => `${op} ${record} v${version}`));
}

/** A changeset's idempotency key, from its body as posted. */
function keyOf(body: Uint8Array | undefined): string {
  return (JSON.parse(new TextDecoder().decode(body)) as { id: string }).id;
}

/** What each changeset a world posted was answered, in order. */
function codes(world: World): string[] {
  return world.posted.map(({ code }) => code);
}

/** What a record of the conversation holds once a device of the person's opens it under the address and version it has; undefined when it doesn't open. */
function payloadOf(kind: string, record: string, version: number, envelope: Uint8Array): Record<string, unknown> | undefined {
  try {
    return JSON.parse(person.open("conversation", { use: "record", scope: "conversation", kind, id: record, version }, envelope)) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

function describeRecord(record: KeptRecord): string {
  if (record.deleted === true) {
    return `v${record.version} deleted`;
  }
  const payload = payloadOf(record.kind, record.id, record.version, record.envelope);
  if (payload === undefined) {
    return `v${record.version} sealed`;
  }
  return record.kind === "erasure" ? `v${record.version} erased ${String(payload.thread)}` : `v${record.version} ${String(payload.text)}`;
}

/** What the backend holds of the person's conversation: each message's and each erasure's newest version, as a device reads it. */
function atBackend(backend: TestBackend): Record<string, string> {
  const held: Record<string, string> = {};
  for (const record of backend.recordsOf(person).filter((kept) => kept.kind === "message" || kept.kind === "erasure")) {
    held[localOf(record.id, record.kind)] = describeRecord(record);
  }
  return held;
}

/** Everything of the conversation a device could open in the changesets a world posted from `from` on: what left this storage for the backend. */
function wordsPosted(world: World, from = 0): string {
  return world.posted
    .slice(from)
    .flatMap(({ changes }) =>
      changes
        .filter((change) => change.kind === "message" && change.envelope !== undefined)
        .map((change) => JSON.stringify(payloadOf(change.kind, change.id, change.version, bytes(change.envelope ?? "")))),
    )
    .join("\n");
}

/**
 * Everything of a message this storage holds, opened: the transcript's rows, the puts waiting in the outbox, and the changeset kept until it
 * is answered. What a word is not found in here, the storage no longer holds.
 */
function wordsInStorage(storage: DurableObjectStorage): string {
  const found: string[] = [];
  for (const row of storage.sql.exec("SELECT record, sealed FROM transcript WHERE waiting = 0")) {
    found.push(JSON.stringify(payloadOf("message", String(row.record), 1, new Uint8Array(row.sealed as ArrayBuffer))));
  }
  for (const row of storage.sql.exec("SELECT record, version, envelope FROM outbox WHERE op = 'put' AND kind = 'message'")) {
    found.push(JSON.stringify(payloadOf("message", String(row.record), Number(row.version), new Uint8Array(row.envelope as ArrayBuffer))));
  }
  for (const row of storage.sql.exec("SELECT body FROM outbox_batches")) {
    for (const change of changesOf(new Uint8Array(row.body as ArrayBuffer))) {
      if (change.kind === "message" && change.envelope !== undefined) {
        found.push(JSON.stringify(payloadOf("message", change.id, change.version, bytes(change.envelope))));
      }
    }
  }
  return found.join("\n");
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

/** The changes set apart that may share a changeset: only an erased message's delete ever may. */
function goTogether(storage: DurableObjectStorage): string[] {
  return storage.sql
    .exec("SELECT op, kind, record, version FROM outbox WHERE together = 1 ORDER BY id")
    .toArray()
    .map((row) => `${row.op} ${localOf(String(row.record), String(row.kind))} v${row.version}`);
}

/** Says a record's newest version at the backend is another than the store thinks, as when the backend moved on, or back, without it. */
function setHeld(backend: TestBackend, local: string, change: { readonly version: number; readonly deleted?: true } | undefined): void {
  const found = [...backend.records].find(([, kept]) => localOf(kept.id, kept.kind) === local);
  if (found === undefined) {
    throw new Error("the backend holds no such record");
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

async function textsOf(store: SealedStore): Promise<string[]> {
  return (await store.transcript.latest(0, 200)).map((message) => recordedWords(message));
}

/**
 * A storage lost now would read back, from what `backend` holds, the main thread alone: none of the erased thread's words, and the erasure
 * that took them, so a device that missed it still hears of it.
 */
async function expectReadsBackErased(backend: TestBackend, main: readonly string[] = ["Hello"]): Promise<void> {
  await readBack(backend, async (back, outcome) => {
    expect(outcome).toMatchObject({ ok: true });
    expect(await textsOf(back.store)).toEqual(main);
    expect((await back.store.transcript.erasures(0)).map((erasure) => erasure.thread)).toEqual(["side-1"]);
    expect(wordsInStorage(back.storage)).not.toContain("cn-er-");
  });
}

/** The backend holds none of the erased thread's words: each of its messages is a deletion there, or was never written. */
function expectGoneAtBackend(backend: TestBackend): void {
  const held = backend.recordsOf(person).filter((record) => record.kind === "message" && record.deleted !== true);
  expect(held.map(describeRecord)).toEqual(["v1 Hello"]);
}

/**
 * A conversation the backend holds: a message in the main thread (`m1`), the person's in a side thread (`m2`) and their Sylo's answer
 * there (`m3`). Then the side thread is erased, under seq 4, and nothing of that has been sent yet.
 */
async function inErasedWorld(backend: TestBackend, use: (world: World) => Promise<void>): Promise<void> {
  await inWorld(backend, async (world) => {
    const { store } = world;
    await store.transcript.admit({ from: "person", text: "Hello", clientMessageId: "c-1" }, 500);
    await store.transcript.admit({ from: "person", text: `Keep ${WORDS}`, clientMessageId: "c-2", thread: "side-1" }, 1000);
    await store.transcript.commit({ from: "sylo", text: `Noted ${REPLY}`, messageId: "s-1", thread: "side-1" }, 1100);
    expect(await world.drain()).toEqual(["drained"]);
    expect(atBackend(backend)).toEqual({ m1: "v1 Hello", m2: `v1 Keep ${WORDS}`, m3: `v1 Noted ${REPLY}` });
    world.posted.length = 0;
    expect((await store.transcript.erase("side-1", 2000)).erasure).toEqual({ seq: 4, at: 2000, thread: "side-1" });
    await use(world);
  });
}

const ERASED = { m1: "v1 Hello", m2: "v2 deleted", m3: "v2 deleted", e4: "v1 erased side-1" } as const;

describe("an erased thread at the backend: no refusal leaves its words there", () => {
  it("deletes each erased message's record at the backend and keeps the erasure there, when the backend takes the changeset", async () => {
    const backend = new TestBackend(person);
    await inErasedWorld(backend, async (world) => {
      expect(await world.drain()).toEqual(["drained"]);
      // One changeset, the erasure's record first in it.
      expect(sent(world)).toEqual([["put e4 v1", "delete m2 v2", "delete m3 v2"]]);
      expect(atBackend(backend)).toEqual(ERASED);
      await expectReadsBackErased(backend);
    });
  });

  // Every refusal the backend API spec lists for a changeset that the outbox doesn't retry as it is, and one it lists nowhere.
  const refusals = [
    { code: "log_unavailable", status: 409 },
    { code: "quota_exceeded", status: 403 },
    { code: "wrong_epoch", status: 400 },
    { code: "not_in_intent", status: 403 },
    { code: "invalid_request", status: 400 },
    { code: "too_large", status: 413 },
    { code: "invalid_envelope", status: 400 },
    { code: "wrong_context", status: 400 },
    { code: "not_authenticated", status: 400 },
    { code: "id_reused", status: 409 },
    { code: "malformed", status: 400 },
    { code: "not_found", status: 404 },
    { code: "caller_not_allowed", status: 403 },
    { code: "a_code_no_spec_lists", status: 418 },
  ] as const;

  it.for(refusals)("still deletes the erased words at the backend after it refused their changeset once: $code", async ({ code, status }) => {
    const backend = new TestBackend(person);
    await inErasedWorld(backend, async (world) => {
      world.script.push({ ok: false, status, code });
      expect((await world.drain()).at(-1)).toBe("drained");
      expect(atBackend(backend)).toEqual(ERASED);
      expectGoneAtBackend(backend);
      await expectReadsBackErased(backend);
    });
  });

  it("still deletes them after a version conflict that names no change of the changeset", async () => {
    for (const conflicts of [[], [{ index: 9, version: 4 }]]) {
      const backend = new TestBackend(person);
      await inErasedWorld(backend, async (world) => {
        world.script.push({ ok: false, status: 409, code: "version_conflict", conflicts });
        expect((await world.drain()).at(-1)).toBe("drained");
        expect(atBackend(backend)).toEqual(ERASED);
        await expectReadsBackErased(backend);
      });
    }
  });

  it("still deletes them when the refusal was about another record in the same changeset: a message written after the erasure", async () => {
    const backend = new TestBackend(person);
    await inErasedWorld(backend, async (world) => {
      await world.store.transcript.admit({ from: "person", text: "Sealed to an epoch that turned", clientMessageId: "c-5" }, 3000);
      world.script.push({ ok: false, status: 400, code: "wrong_epoch" });
      expect((await world.drain()).at(-1)).toBe("drained");
      // The message waited for the turn and went: only the erased words are gone.
      expect(atBackend(backend)).toEqual({ ...ERASED, m5: "v1 Sealed to an epoch that turned" });
    });
  });

  it("deletes an erased message again under the version after the backend's, when the backend's record of it moved on without this store", async () => {
    const backend = new TestBackend(person);
    await inErasedWorld(backend, async (world) => {
      // A device brought the record back from a backup, as the backend API spec lets one: its newest version is no longer the first.
      setHeld(backend, "m2", { version: 3 });
      expect((await world.drain()).at(-1)).toBe("drained");
      expect(atBackend(backend)).toEqual({ ...ERASED, m2: "v4 deleted" });
      expectGoneAtBackend(backend);
    });
  });
});

describe("the outbox and an erasure's changes: none is dropped, and none holds up the rest", () => {
  it("keeps the changeset as it was while the backend can't write its log entry, and sends the same bytes once it can", async () => {
    const backend = new TestBackend(person);
    await inErasedWorld(backend, async (world) => {
      const unavailable = { ok: false, status: 409, code: "log_unavailable" } as const;
      world.script.push(unavailable, unavailable);
      expect(await world.drain()).toEqual(["held", "held", "drained"]);
      const whole = ["put e4 v1", "delete m2 v2", "delete m3 v2"];
      expect(sent(world)).toEqual([whole, whole, whole]);
      expect(world.posted[2]?.body).toEqual(world.posted[0]?.body);
      expect(atBackend(backend)).toEqual(ERASED);
    });
  });

  it("holds what is written behind a changeset the backend can't log, dropping none of it, and sends it all once the backend can", async () => {
    const backend = new TestBackend(person);
    await inErasedWorld(backend, async (world) => {
      const { store } = world;
      const unavailable = { ok: false, status: 409, code: "log_unavailable" } as const;
      const whole = ["put e4 v1", "delete m2 v2", "delete m3 v2"];
      world.script.push(unavailable, unavailable, unavailable);
      expect(await world.send()).toBe("held");
      await store.transcript.admit({ from: "person", text: "Written while it waits", clientMessageId: "c-5" }, 3000);
      await store.notes.add("Kept while it waits", 3100, { outside: false });
      expect(await world.send()).toBe("held");
      expect(await world.send()).toBe("held");
      // The one changeset, at every try: what was written since waits behind it, as this store states.
      expect(sent(world)).toEqual([whole, whole, whole]);
      // Five changes, and the source the note cites.
      expect(store.outbox.size()).toBe(6);
      expect(await world.drain()).toEqual(["drained"]);
      expect(sent(world, 3)).toEqual([whole, ["put m5 v1", "put note v1"]]);
      expect(world.posted[3]?.body).toEqual(world.posted[0]?.body);
      expect(atBackend(backend)).toEqual({ ...ERASED, m5: "v1 Written while it waits" });
      expect(backend.recordsOf(person).filter((record) => record.kind === "note")).toMatchObject([{ version: 1 }]);
    });
  });

  it("keeps an erasure's record through that refusal though nothing it carries is a delete: the thread's one message was never sent", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      await world.store.transcript.admit({ from: "person", text: `Keep ${WORDS}`, clientMessageId: "c-1", thread: "side-1" }, 1000);
      await world.store.transcript.erase("side-1", 2000);
      world.script.push({ ok: false, status: 409, code: "log_unavailable" });
      expect(await world.drain()).toEqual(["held", "drained"]);
      expect(sent(world)).toEqual([["put e2 v1"], ["put e2 v1"]]);
      expect(atBackend(backend)).toEqual({ e2: "v1 erased side-1" });
    });
  });

  it("sets an erasure's changes apart after a refusal for good, its deletes together and its record alone and sealed again, and waits when one is refused again", async () => {
    const backend = new TestBackend(person);
    await inErasedWorld(backend, async (world) => {
      const { store, storage } = world;
      // A message of the main thread rides in the same changeset: refused for the day's cap of log entries, its put is parked (never dropped for storage) and
      // is not sent again with the rest.
      await store.transcript.admit({ from: "person", text: "Dropped with the refusal", clientMessageId: "c-5" }, 3000);
      const refusal = { ok: false, status: 403, code: "quota_exceeded" } as const;
      world.script.push(refusal, refusal);
      expect(await world.send()).toBe("held");
      // Refused apart, the erasure's record goes behind the deletes: one try of it a send, and none of the three is dropped.
      expect(sent(world)).toEqual([["put e4 v1", "delete m2 v2", "delete m3 v2", "put m5 v1"], ["put e4 v1"]]);
      expect(outboxRows(storage)).toEqual(["put m5 v1", "delete m2 v2 apart", "delete m3 v2 apart", "put e4 v1 apart"]);
      // Only the deletes may share a changeset: the erasure's record, a put, goes alone.
      expect(goTogether(storage)).toEqual(["delete m2 v2", "delete m3 v2"]);
      expect(world.posted[1]?.changes[0]?.envelope).not.toBe(world.posted[0]?.changes[0]?.envelope);
      expect(await world.drain()).toEqual(["drained"]);
      // The deletes in one changeset, with nothing else in it; the record in one of its own.
      expect(sent(world, 2)).toEqual([["delete m2 v2", "delete m3 v2"], ["put e4 v1"]]);
      expect(world.posted[3]?.changes[0]?.envelope).not.toBe(world.posted[1]?.changes[0]?.envelope);
      expect(atBackend(backend)).toEqual(ERASED);
      await expectReadsBackErased(backend);
    });
  });

  it("never drops a delete the backend keeps refusing, nor sends it more than once a try: it waits apart, and other records' changes go on", async () => {
    const backend = new TestBackend(person);
    await inErasedWorld(backend, async (world) => {
      const { store, storage } = world;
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
      // The changeset is refused; then the erasure's record goes alone and is taken, and the two deletes together are refused, and wait:
      // each alone from then on.
      expect(await send()).toBe("held");
      expect(posts).toBe(3);
      expect(outboxRows(storage)).toEqual(["delete m2 v2 apart", "delete m3 v2 apart"]);
      expect(goTogether(storage)).toEqual([]);
      for (let tries = 1; tries <= 6; tries++) {
        await store.transcript.admit({ from: "person", text: `Message ${tries}`, clientMessageId: `c-more-${tries}` }, 4000 + tries);
        expect(await send()).toBe("held");
        // The message went first, in a changeset of its own; then one delete, alone, which went behind the other.
        expect(outboxRows(storage)).toEqual(tries % 2 === 1 ? ["delete m3 v2 apart", "delete m2 v2 apart"] : ["delete m2 v2 apart", "delete m3 v2 apart"]);
      }
      expect(posts).toBe(3 + 6 * 2);
      expect(backend.recordsOf(person).filter((record) => record.kind === "message" && record.deleted !== true)).toHaveLength(3 + 6);
      expect(await world.drain()).toEqual(["drained"]);
      expect(atBackend(backend)).toMatchObject(ERASED);
      expect(backend.recordsOf(person).filter((record) => record.kind === "message" && record.deleted !== true)).toHaveLength(1 + 6);
    });
  });

  it("sends each delete of a changeset of them that was refused in a changeset of its own, so one the backend keeps refusing doesn't hold another erased message's delete back", async () => {
    const backend = new TestBackend(person);
    await inErasedWorld(backend, async (world) => {
      const { store, storage } = world;
      // The backend refuses every changeset that deletes the person's message, and takes any other.
      const answered: string[] = [];
      const post = async (body: Uint8Array): Promise<BackendAnswer<unknown>> => {
        const changes = changesOf(body);
        const refused = changes.some((change) => change.record === "m2");
        const answer: BackendAnswer<unknown> = refused ? { ok: false, status: 400, code: "invalid_request" } : await world.reach.changeset(world.session, body);
        answered.push(`${changes.map((change) => change.record).join(" ")} ${answer.ok ? "ok" : answer.code}`);
        return answer;
      };
      // The two deletes went together once, and were refused for the one: each goes alone from then on, the one refused behind the other.
      expect(await sendOutbox(store.outbox, post)).toBe("held");
      expect(answered).toEqual(["e4 m2 m3 invalid_request", "e4 ok", "m2 m3 invalid_request"]);
      expect(await sendOutbox(store.outbox, post)).toBe("held");
      expect(answered.slice(3)).toEqual(["m2 invalid_request"]);
      expect(await sendOutbox(store.outbox, post)).toBe("held");
      expect(answered.slice(4)).toEqual(["m3 ok", "m2 invalid_request"]);
      expect(outboxRows(storage)).toEqual(["delete m2 v2 apart"]);
      expect(atBackend(backend)).toEqual({ ...ERASED, m2: `v1 Keep ${WORDS}` });
      expect(await world.drain()).toEqual(["drained"]);
      expect(atBackend(backend)).toEqual(ERASED);
    });
  });

  it("keeps the changeset as it was when the erasure's record must be sealed again and no key is held, and settles it once one is", async () => {
    const backend = new TestBackend(person);
    await inErasedWorld(backend, async (world) => {
      const { storage, keys } = world;
      const locked = new SyloKeys(cryptoModule, "local", person.account, storage);
      await locked.loadChain(async () => person.heads);
      const refusals = ["quota_exceeded", "version_conflict"];
      const post = async (): Promise<BackendAnswer<unknown>> => {
        const code = refusals.shift() ?? "quota_exceeded";
        return { ok: false, status: 409, code, ...(code === "version_conflict" ? { conflicts: [{ index: 0, version: 3 }] } : {}) };
      };
      for (let tries = 0; tries < 2; tries++) {
        expect(await sendOutbox(new SealedStore(storage, locked).outbox, post)).toBe("held");
        expect(outboxRows(storage)).toEqual(["put e4 v1 sent", "delete m2 v2 sent", "delete m3 v2 sent"]);
      }
      expect(new SealedStore(storage, keys).outbox.batch()).toBeDefined();
      expect(await world.drain()).toEqual(["drained"]);
      expect(atBackend(backend)).toEqual(ERASED);
    });
  });

  it("gets every delete of a thread longer than one changeset to the backend after a refusal for good: those set apart go together, in one changeset", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      const { store } = world;
      await store.transcript.admit({ from: "person", text: "Hello", clientMessageId: "c-1" }, 500);
      for (let index = 0; index < 104; index++) {
        await store.transcript.admit({ from: "person", text: `Keep ${WORDS} ${index}`, clientMessageId: `c-side-${index}`, thread: "side-1" }, 1000 + index);
      }
      expect(await world.drain()).toEqual(["drained"]);
      world.posted.length = 0;
      await store.transcript.erase("side-1", 2000);
      world.script.push({ ok: false, status: 403, code: "quota_exceeded" });
      // The first changeset holds the erasure's record and 99 deletes, refused; the five other deletes go on; then, set apart, the
      // erasure's record alone and the 99 deletes in one changeset.
      expect(await world.drain()).toEqual(["drained"]);
      expect(world.posted.map(({ changes }) => changes.length)).toEqual([100, 5, 1, 99]);
      expect(sent(world)[2]).toEqual(["put e106 v1"]);
      expect(world.posted[3]?.changes.every((change) => change.op === "delete" && change.kind === "message")).toBe(true);
      expectGoneAtBackend(backend);
      expect(backend.recordsOf(person).filter((record) => record.kind === "message" && record.deleted === true)).toHaveLength(104);
      await expectReadsBackErased(backend);
    });
  });
});

describe("the outbox and a long erased thread: its deletes set apart go together", () => {
  /** A thread of `count` messages the backend holds, erased; nothing of the erasure sent yet. Its changes: the erasure's record and `count` deletes. */
  async function inLongErasedWorld(backend: TestBackend, count: number, use: (world: World) => Promise<void>): Promise<void> {
    await inWorld(backend, async (world) => {
      const { store } = world;
      await store.transcript.admit({ from: "person", text: "Hello", clientMessageId: "c-1" }, 500);
      for (let index = 0; index < count; index++) {
        await store.transcript.admit({ from: "person", text: `Keep ${WORDS} ${index}`, clientMessageId: `c-side-${index}`, thread: "side-1" }, 1000 + index);
      }
      expect(await world.drain()).toEqual(["drained"]);
      world.posted.length = 0;
      await store.transcript.erase("side-1", 2000);
      await use(world);
    });
  }

  const refusal = { ok: false, status: 403, code: "quota_exceeded" } as const;
  /** A refusal that may be about one change of the changeset, for all the outbox can tell. */
  const forItself = { ok: false, status: 400, code: "invalid_request" } as const;

  function expectAllDeleted(backend: TestBackend, count: number): void {
    expectGoneAtBackend(backend);
    expect(backend.recordsOf(person).filter((record) => record.kind === "message" && record.deleted === true)).toHaveLength(count);
  }

  it("costs thirteen changesets for a thread of a thousand messages whose first changeset the backend refused, not a hundred and eleven", async () => {
    const backend = new TestBackend(person);
    await inLongErasedWorld(backend, 1000, async (world) => {
      world.script.push(refusal);
      expect(await world.drain()).toEqual(["drained"]);
      // Refused: the erasure's record and 99 deletes. Then the 901 other deletes, as they were; the record, alone; and the 99, together.
      expect(world.posted.map(({ changes }) => changes.length)).toEqual([100, ...Array.from({ length: 9 }, () => 100), 1, 1, 99]);
      expect(codes(world).filter((code) => code === "ok")).toHaveLength(12);
      expectAllDeleted(backend, 1000);
      await expectReadsBackErased(backend);
    });
  }, 60_000);

  it("costs twenty-two changesets when every changeset of that thread was refused once: the thousand deletes set apart go a hundred a changeset", async () => {
    const backend = new TestBackend(person);
    await inLongErasedWorld(backend, 1000, async (world) => {
      world.script.push(...Array.from({ length: 11 }, () => refusal));
      const outcomes = await world.drain();
      expect(outcomes.at(-1)).toBe("drained");
      const taken = world.posted.filter(({ code }) => code === "ok").map(({ changes }) => changes.length);
      expect(taken).toEqual([1, ...Array.from({ length: 10 }, () => 100)]);
      expect(world.posted).toHaveLength(22);
      // No changeset of deletes set apart carries anything else.
      expect(world.posted.slice(12).every(({ changes }) => changes.every((change) => change.op === "delete" && change.kind === "message"))).toBe(true);
      expectAllDeleted(backend, 1000);
    });
  }, 60_000);

  it("sends nothing else with the deletes set apart: a note's change set apart by the same refusal goes alone, and a message written since goes first", async () => {
    const backend = new TestBackend(person);
    await inErasedWorld(backend, async (world) => {
      const { store, storage } = world;
      await store.notes.add("A note beside the erasure", 2500, { outside: false });
      world.script.push(refusal);
      world.meanwhile.push(async () => void (await store.transcript.admit({ from: "person", text: "Written since", clientMessageId: "c-6" }, 3000)));
      expect(await world.drain()).toEqual(["drained"]);
      expect(sent(world)).toEqual([
        ["put e4 v1", "delete m2 v2", "delete m3 v2", "put note v1"],
        ["put m5 v1"],
        ["put e4 v1"],
        ["delete m2 v2", "delete m3 v2"],
        ["put note v1"],
      ]);
      expect(storage.sql.exec("SELECT count(*) AS left FROM outbox").one().left).toBe(0);
      expect(atBackend(backend)).toEqual({ ...ERASED, m5: "v1 Written since" });
    });
  });

  it("sends each delete alone once a changeset of deletes set apart was refused again, dropping none, and waits for the next try", async () => {
    const backend = new TestBackend(person);
    await inLongErasedWorld(backend, 3, async (world) => {
      const { storage } = world;
      world.script.push(refusal, { ok: true, body: {} }, forItself);
      expect(await world.send()).toBe("held");
      expect(sent(world)).toEqual([
        ["put e5 v1", "delete m2 v2", "delete m3 v2", "delete m4 v2"],
        ["put e5 v1"],
        ["delete m2 v2", "delete m3 v2", "delete m4 v2"],
      ]);
      expect(outboxRows(storage)).toEqual(["delete m2 v2 apart", "delete m3 v2 apart", "delete m4 v2 apart"]);
      expect(goTogether(storage)).toEqual([]);
      world.posted.length = 0;
      world.script.push(forItself);
      // One refused again alone: it goes behind the others, once a try, and the others go on, a changeset each.
      expect(await world.send()).toBe("held");
      expect(sent(world)).toEqual([["delete m2 v2"]]);
      expect(outboxRows(storage)).toEqual(["delete m3 v2 apart", "delete m4 v2 apart", "delete m2 v2 apart"]);
      expect(await world.drain()).toEqual(["drained"]);
      expect(sent(world, 1)).toEqual([["delete m3 v2"], ["delete m4 v2"], ["delete m2 v2"]]);
      expectAllDeleted(backend, 3);
    });
  });

  it("takes apart only the changeset of deletes that was refused, while the refusal lasts: its deletes are asked one a try, ahead of the changesets still whole", async () => {
    const backend = new TestBackend(person);
    await inLongErasedWorld(backend, 250, async (world) => {
      const { store, storage } = world;
      // The backend refuses every changeset that deletes, with a code that may be about one of its deletes, for twelve tries.
      const cap: { reached: boolean } = { reached: true };
      const sizes: number[] = [];
      const post = async (body: Uint8Array): Promise<BackendAnswer<unknown>> => {
        const changes = changesOf(body);
        if (cap.reached && changes.some((change) => change.op === "delete")) {
          sizes.push(-changes.length);
          return forItself;
        }
        sizes.push(changes.length);
        return world.reach.changeset(world.session, body);
      };
      const count = (where: string) => Number(storage.sql.exec(`SELECT count(*) AS rows FROM outbox WHERE ${where}`).one().rows);
      // The first try: the three changesets as they were, refused; the erasure's record alone, taken; the first hundred deletes
      // together, refused, and from then on alone.
      expect(await sendOutbox(store.outbox, post)).toBe("held");
      expect(sizes).toEqual([-100, -100, -51, 1, -100]);
      expect([count("together = 1"), count("apart = 1 AND together = 0")]).toEqual([150, 100]);
      for (let tries = 0; tries < 11; tries++) {
        expect(await sendOutbox(store.outbox, post)).toBe("held");
      }
      // Eleven more tries asked eleven deletes of that changeset, one each; the other two changesets of deletes are whole.
      expect(sizes.slice(5)).toEqual(Array.from({ length: 11 }, () => -1));
      expect([count("together = 1"), count("apart = 1 AND together = 0")]).toEqual([150, 100]);
      cap.reached = false;
      sizes.length = 0;
      let outcome = "more";
      for (let sends = 0; sends < 10 && outcome !== "drained"; sends++) {
        outcome = await sendOutbox(store.outbox, post);
      }
      expect(outcome).toBe("drained");
      // 89 deletes alone, the 150 in two changesets, and the eleven that had been asked and went behind them: 102 changesets, not 250.
      expect(sizes).toEqual([...Array.from({ length: 89 }, () => 1), 100, 50, ...Array.from({ length: 11 }, () => 1)]);
      expectAllDeleted(backend, 250);
    });
  }, 60_000);

  it.for(["quota_exceeded", "not_in_intent"] as const)(
    "costs eleven changesets for a thread of a thousand messages however long every changeset that deletes is refused %s: 130 tries, none taken apart",
    { timeout: 60_000 },
    async (code) => {
      const backend = new TestBackend(person);
      await inLongErasedWorld(backend, 1000, async (world) => {
        const { store, storage } = world;
        // As when the day's cap of Unlock Log entries is spent: every changeset that deletes is refused, and any other is taken.
        const cap: { reached: boolean } = { reached: true };
        const sizes: number[] = [];
        const post = async (body: Uint8Array): Promise<BackendAnswer<unknown>> => {
          const changes = changesOf(body);
          if (cap.reached && changes.some((change) => change.op === "delete")) {
            sizes.push(-changes.length);
            return { ok: false, status: 403, code };
          }
          sizes.push(changes.length);
          return world.reach.changeset(world.session, body);
        };
        const count = (where: string) => Number(storage.sql.exec(`SELECT count(*) AS rows FROM outbox WHERE ${where}`).one().rows);
        // The first try: the eleven changesets as they were, refused; the erasure's record alone, taken; a hundred deletes together, refused.
        expect(await sendOutbox(store.outbox, post)).toBe("held");
        expect(sizes).toEqual([...Array.from({ length: 10 }, () => -100), -1, 1, -100]);
        for (let tries = 1; tries < 130; tries++) {
          expect(await sendOutbox(store.outbox, post)).toBe("held");
        }
        // One changeset a try, the same hundred deletes, and every delete still one that goes together.
        expect(sizes.slice(13)).toEqual(Array.from({ length: 129 }, () => -100));
        expect([count("together = 1"), count("apart = 1 AND together = 0"), store.outbox.size()]).toEqual([1000, 0, 1000]);
        cap.reached = false;
        sizes.length = 0;
        expect(await sendOutbox(store.outbox, post)).toBe("drained");
        expect(sizes).toEqual(Array.from({ length: 10 }, () => 100));
        expectAllDeleted(backend, 1000);
      });
    },
  );

  it.for(["quota_exceeded", "not_in_intent"] as const)(
    "keeps a changeset of deletes set apart whole when the store is told it was refused %s, which is about none of them: they wait together",
    async (code) => {
      const backend = new TestBackend(person);
      await inLongErasedWorld(backend, 3, async (world) => {
        const { store, storage } = world;
        world.script.push({ ok: false, status: 400, code: "invalid_request" }, { ok: true, body: {} }, { ok: false, status: 0, code: "unreachable" });
        expect(await world.send()).toBe("held");
        const together = ["delete m2 v2", "delete m3 v2", "delete m4 v2"];
        const batch = store.outbox.batch();
        expect(sent(world).at(-1)).toEqual(together);
        expect(store.outbox.refuse(batch?.id ?? "", code)).toEqual({ dropped: 0, kept: 3, again: true });
        expect(store.outbox.batch()).toBeUndefined();
        expect(goTogether(storage)).toEqual(together);
        // The next try makes one changeset of them again, under another key.
        world.posted.length = 0;
        expect(await world.drain()).toEqual(["drained"]);
        expect(sent(world)).toEqual([together]);
        expect(keyOf(world.posted[0]?.body)).not.toBe(batch?.id);
        expectAllDeleted(backend, 3);
      });
    },
  );

  it("takes a changeset of deletes set apart to pieces for any other refusal the store is told of, and for one it is told nothing of", async () => {
    for (const code of ["invalid_request", "wrong_epoch", "id_reused", undefined]) {
      const backend = new TestBackend(person);
      await inLongErasedWorld(backend, 3, async (world) => {
        const { store, storage } = world;
        world.script.push({ ok: false, status: 400, code: "invalid_request" }, { ok: true, body: {} }, { ok: false, status: 0, code: "unreachable" });
        expect(await world.send()).toBe("held");
        expect(store.outbox.refuse(store.outbox.batch()?.id ?? "", code)).toEqual({ dropped: 0, kept: 3, again: true });
        expect(goTogether(storage)).toEqual([]);
        expect(outboxRows(storage)).toEqual(["delete m2 v2 apart", "delete m3 v2 apart", "delete m4 v2 apart"]);
      });
    }
  });

  it("sends a put alone though its row were marked as one that may go with others: only deletes ever share a changeset set apart", async () => {
    const backend = new TestBackend(person);
    await inErasedWorld(backend, async (world) => {
      const { storage } = world;
      // Refused with the deletes, then again alone: the erasure's record waits behind them.
      world.script.push(refusal, refusal);
      expect(await world.send()).toBe("held");
      expect(outboxRows(storage)).toEqual(["delete m2 v2 apart", "delete m3 v2 apart", "put e4 v1 apart"]);
      // No code marks a put so. Were one marked, it must neither ride with the deletes nor be passed over once it is the oldest.
      storage.sql.exec("UPDATE outbox SET together = 1");
      expect(await world.drain()).toEqual(["drained"]);
      expect(sent(world, 2)).toEqual([["delete m2 v2", "delete m3 v2"], ["put e4 v1"]]);
      expect(world.store.outbox.size()).toBe(0);
      expect(atBackend(backend)).toEqual(ERASED);
    });
  });

  it("sends a delete set apart by a store from before deletes could go together alone, as that store did: the column is added in place", async () => {
    const backend = new TestBackend(person);
    await inWorld(
      backend,
      async (world) => {
        const { store, storage } = world;
        const columns = storage.sql
          .exec("PRAGMA table_info(outbox)")
          .toArray()
          .map((column) => column.name);
        expect(columns).toEqual(["id", "op", "scope", "kind", "record", "version", "envelope", "batch", "apart", "retaken", "together", "parked_at"]);
        await store.transcript.admit({ from: "person", text: "Hello", clientMessageId: "c-1" }, 500);
        await store.transcript.admit({ from: "person", text: `Keep ${WORDS}`, clientMessageId: "c-2", thread: "side-1" }, 1000);
        await store.transcript.commit({ from: "sylo", text: `Noted ${REPLY}`, messageId: "s-1", thread: "side-1" }, 1100);
        expect(await world.drain()).toEqual(["drained"]);
        await store.transcript.erase("side-1", 2000);
        world.posted.length = 0;
        world.script.push(refusal);
        world.meanwhile.push(
          async () => {},
          // While the erasure's record is on its way, alone: the deletes as the store before left them, set apart and nothing more said.
          async () => {
            expect(goTogether(storage)).toEqual(["delete m2 v2", "delete m3 v2"]);
            storage.sql.exec("UPDATE outbox SET together = 0");
          },
        );
        expect(await world.drain()).toEqual(["drained"]);
        expect(sent(world, 1)).toEqual([["put e4 v1"], ["delete m2 v2"], ["delete m3 v2"]]);
        expect(atBackend(backend)).toEqual(ERASED);
      },
      (storage) => {
        // The outbox as the store before made it, whatever made the one that may be there.
        // A store from before has no stamp: the columns migrate only when none says this schema already ran.
        storage.kv.delete(SCHEMA_STAMP_KEY);
        storage.sql.exec("DROP TABLE IF EXISTS outbox");
        storage.sql.exec(`CREATE TABLE outbox (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          op TEXT NOT NULL DEFAULT 'put' CHECK (op IN ('put', 'delete')),
          scope TEXT NOT NULL,
          kind TEXT NOT NULL,
          record TEXT NOT NULL,
          version INTEGER NOT NULL,
          envelope BLOB NOT NULL,
          batch TEXT,
          apart INTEGER NOT NULL DEFAULT 0 CHECK (apart IN (0, 1)),
          retaken INTEGER NOT NULL DEFAULT 0 CHECK (retaken IN (0, 1))
        )`);
      },
    );
  });
});

describe("the outbox and an erasure's changes: each is made right against what the backend holds", () => {
  it("ends a delete the backend never had anything to delete for: its message's put was dropped by a refusal before", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      const { store } = world;
      await store.transcript.admit({ from: "person", text: `Keep ${WORDS}`, clientMessageId: "c-1", thread: "side-1" }, 1000);
      world.script.push({ ok: false, status: 400, code: "invalid_request" });
      expect(await world.drain()).toEqual(["drained"]);
      expect(atBackend(backend)).toEqual({});
      await store.transcript.erase("side-1", 2000);
      expect(await world.drain()).toEqual(["drained"]);
      expect(sent(world, 1)).toEqual([["put e2 v1", "delete m1 v2"], ["put e2 v1"]]);
      expect(codes(world).slice(1)).toEqual(["version_conflict", "ok"]);
      expect(world.store.outbox.size()).toBe(0);
      expect(atBackend(backend)).toEqual({ e2: "v1 erased side-1" });
    });
  });

  it("deletes nothing for a message's put that conflicts: only an erasure's delete of a message is kept, and the put is let go as before", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      await world.store.transcript.admit({ from: "person", text: "Held there already", clientMessageId: "c-1" }, 500);
      // The backend took the put and its answer never came; it answers the retry as a new changeset, whose version doesn't follow.
      world.script.push({ ok: false, status: 0, code: "unreachable" });
      expect(await world.send()).toBe("held");
      expect(await world.reach.changeset(world.session, world.posted[0]?.body ?? new Uint8Array())).toMatchObject({ ok: true });
      world.script.push({ ok: false, status: 409, code: "version_conflict", conflicts: [{ index: 0, version: 1 }] });
      expect(await world.drain()).toEqual(["drained"]);
      expect(sent(world)).toEqual([["put m1 v1"], ["put m1 v1"]]);
      expect(world.store.outbox.size()).toBe(0);
      expect(atBackend(backend)).toEqual({ m1: "v1 Held there already" });
    });
  });

  it("asks a backend that refuses the erasure's record for its version though it follows again apart, and waits: never at once, and never dropping it", async () => {
    const backend = new TestBackend(person);
    await inErasedWorld(backend, async (world) => {
      const conflict = { ok: false, status: 409, code: "version_conflict", conflicts: [{ index: 0, version: 0 }] } as const;
      world.script.push(conflict, { ok: true, body: {} }, conflict);
      expect(await world.send()).toBe("held");
      // The deletes went on in a changeset of their own (answered here in the backend's place); the record was asked once more, alone.
      expect(sent(world)).toEqual([["put e4 v1", "delete m2 v2", "delete m3 v2"], ["delete m2 v2", "delete m3 v2"], ["put e4 v1"]]);
      expect(outboxRows(world.storage)).toEqual(["put e4 v1 apart"]);
      world.script.push(conflict);
      expect(await world.send()).toBe("held");
      expect(sent(world, 3)).toEqual([["put e4 v1"]]);
      expect(outboxRows(world.storage)).toEqual(["put e4 v1 apart"]);
    });
  });

  /** A backend that names one record's change at every try, with a version no change of it made here will follow; it takes any other changeset. */
  function namingAlways(world: World, local: string, posts: string[][]): (body: Uint8Array) => Promise<BackendAnswer<unknown>> {
    return async (body) => {
      const changes = changesOf(body);
      posts.push(changes.map(({ op, record, version }) => `${op} ${record} v${version}`));
      const index = changes.findIndex((change) => change.record === local);
      if (index < 0) {
        return world.reach.changeset(world.session, body);
      }
      return { ok: false, status: 409, code: "version_conflict", conflicts: [{ index, version: (changes[index]?.version ?? 0) + 1 }] };
    };
  }

  it("asks a delete the backend names at every try once a try, alone, so the erasure's other changes reach the backend and the send waits", async () => {
    const backend = new TestBackend(person);
    await inErasedWorld(backend, async (world) => {
      const posts: string[][] = [];
      const post = namingAlways(world, "m2", posts);
      expect(await sendOutbox(world.store.outbox, post)).toBe("held");
      // Named once beside the others, it is made again apart: the others go on without it, and it is asked once more, alone.
      expect(posts).toEqual([["put e4 v1", "delete m2 v2", "delete m3 v2"], ["put e4 v1", "delete m3 v2"], ["delete m2 v4"]]);
      expect(atBackend(backend)).toEqual({ ...ERASED, m2: `v1 Keep ${WORDS}` });
      expect(outboxRows(world.storage)).toEqual(["delete m2 v6 apart"]);
      for (let tries = 0; tries < 3; tries++) {
        expect(await sendOutbox(world.store.outbox, post)).toBe("held");
      }
      // One post a try, never dropped.
      expect(posts).toHaveLength(3 + 3);
      expect(outboxRows(world.storage)).toEqual(["delete m2 v12 apart"]);
      expect(goTogether(world.storage)).toEqual([]);
    });
  });

  it("asks an erasure's record the backend names at every try once a try, alone, so its deletes reach the backend and the send waits", async () => {
    const backend = new TestBackend(person);
    await inErasedWorld(backend, async (world) => {
      const posts: string[][] = [];
      const post = namingAlways(world, "e4", posts);
      expect(await sendOutbox(world.store.outbox, post)).toBe("held");
      expect(posts).toEqual([["put e4 v1", "delete m2 v2", "delete m3 v2"], ["delete m2 v2", "delete m3 v2"], ["put e4 v3"]]);
      expect(atBackend(backend)).toEqual({ m1: "v1 Hello", m2: "v2 deleted", m3: "v2 deleted" });
      for (let tries = 0; tries < 3; tries++) {
        expect(await sendOutbox(world.store.outbox, post)).toBe("held");
      }
      expect(posts).toHaveLength(3 + 3);
      expect(outboxRows(world.storage)).toEqual(["put e4 v11 apart"]);
    });
  });

  it("takes a delete the backend names out of the deletes that went together, makes it again alone, and sends the others on at once", async () => {
    const backend = new TestBackend(person);
    await inErasedWorld(backend, async (world) => {
      world.script.push({ ok: false, status: 403, code: "quota_exceeded" });
      // A device brought one record back from a backup while its delete waited apart: its newest version is no longer the first.
      world.meanwhile.push(async () => setHeld(backend, "m2", { version: 3 }));
      expect(await world.drain()).toEqual(["drained"]);
      expect(sent(world)).toEqual([
        ["put e4 v1", "delete m2 v2", "delete m3 v2"],
        ["put e4 v1"],
        ["delete m2 v2", "delete m3 v2"],
        ["delete m3 v2"],
        ["delete m2 v4"],
      ]);
      expect(codes(world)).toEqual(["quota_exceeded", "ok", "version_conflict", "ok", "ok"]);
      expect(atBackend(backend)).toEqual({ ...ERASED, m2: "v4 deleted" });
    });
  });

  it("writes the erasure's record after whatever the backend holds under its id, and a storage read back still knows the thread was erased", async () => {
    const backend = new TestBackend(person);
    await inErasedWorld(backend, async (world) => {
      // The backend took the changeset and its answer never came; by the retry it had forgotten the changeset's key, which it keeps for a
      // time only, and checks the same changes as new ones.
      world.script.push({ ok: false, status: 0, code: "unreachable" });
      expect(await world.send()).toBe("held");
      const first = world.posted[0];
      expect(await world.reach.changeset(world.session, first?.body ?? new Uint8Array())).toMatchObject({ ok: true });
      const conflicts = (first?.changes ?? []).map((change, index) => ({ index, version: change.kind === "erasure" ? 1 : 2 }));
      world.script.push({ ok: false, status: 409, code: "version_conflict", conflicts });
      expect(await world.drain()).toEqual(["drained"]);
      expect(world.store.outbox.size()).toBe(0);
      // The erasure is sealed again from its row under the version after the backend's; each delete finds a deletion there, and ends.
      expect(atBackend(backend)).toEqual({ ...ERASED, e4: "v2 erased side-1" });
      await expectReadsBackErased(backend);
    });
  });
});

describe("an erased thread at the backend: words taken back are not posted after they were", () => {
  it("never posts a message that was still waiting unsent when its thread was erased, and queues nothing to delete for it", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      const { store, storage } = world;
      await store.transcript.admit({ from: "person", text: "Hello", clientMessageId: "c-1" }, 500);
      await store.transcript.admit({ from: "person", text: `Keep ${WORDS}`, clientMessageId: "c-2", thread: "side-1" }, 1000);
      await store.transcript.erase("side-1", 2000);
      expect(wordsInStorage(storage)).not.toContain("cn-er-");
      expect(await world.drain()).toEqual(["drained"]);
      expect(sent(world)).toEqual([["put m1 v1", "put e3 v1"]]);
      expect(wordsPosted(world)).not.toContain("cn-er-");
      expect(atBackend(backend)).toEqual({ m1: "v1 Hello", e3: "v1 erased side-1" });
      await expectReadsBackErased(backend);
    });
  });

  it("queues nothing to delete for a message that still waited for keys when its thread was erased: sealed to the public key, it was never sent", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      const { store, storage } = world;
      const locked = new SyloKeys(cryptoModule, "local", person.account, storage);
      await locked.loadChain(async () => person.heads);
      await new SealedStore(storage, locked).transcript.admit({ from: "person", text: `Keep ${WORDS}`, clientMessageId: "c-1", thread: "side-1" }, 1000);
      expect(storage.sql.exec("SELECT waiting FROM transcript").toArray()).toEqual([{ waiting: 1 }]);
      expect(store.outbox.size()).toBe(0);
      await store.transcript.erase("side-1", 2000);
      expect(outboxRows(storage)).toEqual(["put e2 v1"]);
      expect(storage.sql.exec("SELECT count(*) AS left FROM transcript").one().left).toBe(0);
      expect(await world.drain()).toEqual(["drained"]);
      expect(atBackend(backend)).toEqual({ e2: "v1 erased side-1" });
    });
  });

  it("deletes a message the backend had answered for before its thread was erased", async () => {
    const backend = new TestBackend(person);
    await inErasedWorld(backend, async (world) => {
      expect(wordsInStorage(world.storage)).not.toContain("cn-er-");
      expect(await world.drain()).toEqual(["drained"]);
      expect(wordsPosted(world)).not.toContain("cn-er-");
      expect(atBackend(backend)).toEqual(ERASED);
    });
  });

  type First = "never arrived" | "applied, its answer lost";

  /**
   * The main thread's message at the backend; then the side thread's two, in a changeset the backend hasn't answered: `first` says why. With
   * `beside`, a message of the main thread (`m4`) rides in that changeset too. The world then holds that changeset's key in `key`.
   */
  async function withUnanswered(
    backend: TestBackend,
    first: First,
    use: (world: World, key: string) => Promise<void>,
    how: { readonly beside: boolean } = { beside: false },
  ): Promise<void> {
    await inWorld(backend, async (world) => {
      const { store } = world;
      await store.transcript.admit({ from: "person", text: "Hello", clientMessageId: "c-1" }, 500);
      expect(await world.drain()).toEqual(["drained"]);
      await store.transcript.admit({ from: "person", text: `Keep ${WORDS}`, clientMessageId: "c-2", thread: "side-1" }, 1000);
      await store.transcript.commit({ from: "sylo", text: `Noted ${REPLY}`, messageId: "s-1", thread: "side-1" }, 1100);
      if (how.beside) {
        await store.transcript.admit({ from: "person", text: "Beside", clientMessageId: "c-4" }, 1200);
      }
      world.script.push({ ok: false, status: 0, code: "unreachable" });
      expect(await world.send()).toBe("held");
      const body = world.posted.at(-1)?.body ?? new Uint8Array();
      if (first === "applied, its answer lost") {
        expect(await world.reach.changeset(world.session, body)).toMatchObject({ ok: true });
      }
      world.posted.length = 0;
      await use(world, keyOf(body));
    });
  }

  it("takes an erased message's words out of a changeset already made, so they leave this storage at once and are never posted again", async () => {
    const backend = new TestBackend(person);
    await withUnanswered(backend, "never arrived", async (world, key) => {
      const { store, storage } = world;
      expect(wordsInStorage(storage)).toContain(WORDS);
      await store.transcript.erase("side-1", 2000);
      expect(wordsInStorage(storage)).not.toContain("cn-er-");
      // Nothing else was in that changeset: the erasure's own record is what it carries now, and each delete waits behind it.
      expect(outboxRows(storage)).toEqual(["put e4 v1 sent", "delete m2 v2", "delete m3 v2"]);
      expect(await world.drain()).toEqual(["drained"]);
      expect(wordsPosted(world)).not.toContain("cn-er-");
      // Under the same key, so the backend takes this body or the one before, never both. It never held the words: nothing to delete.
      expect(keyOf(world.posted[0]?.body)).toBe(key);
      expect(sent(world)).toEqual([["put e4 v1"], ["delete m2 v2", "delete m3 v2"]]);
      expect(codes(world)).toEqual(["ok", "version_conflict"]);
      expect(atBackend(backend)).toEqual({ m1: "v1 Hello", e4: "v1 erased side-1" });
      await expectReadsBackErased(backend);
    });
  });

  it("deletes an erased message the backend had taken in a changeset whose answer never came, without posting its words again", async () => {
    const backend = new TestBackend(person);
    await withUnanswered(backend, "applied, its answer lost", async (world, key) => {
      const { store, storage } = world;
      expect(atBackend(backend)).toMatchObject({ m2: `v1 Keep ${WORDS}`, m3: `v1 Noted ${REPLY}` });
      await store.transcript.erase("side-1", 2000);
      expect(wordsInStorage(storage)).not.toContain("cn-er-");
      expect(await world.drain()).toEqual(["drained"]);
      expect(wordsPosted(world)).not.toContain("cn-er-");
      // The body made again is refused for its key, which says the one before was applied: the erasure's record goes again with the deletes.
      expect(keyOf(world.posted[0]?.body)).toBe(key);
      expect(sent(world)).toEqual([["put e4 v1"], ["put e4 v1", "delete m2 v2", "delete m3 v2"]]);
      expect(codes(world)).toEqual(["id_reused", "ok"]);
      expect(atBackend(backend)).toEqual(ERASED);
      await expectReadsBackErased(backend);
    });
  });

  it.for(["never arrived", "applied, its answer lost"] as const)(
    "leaves the other changes of a changeset already made in it, without the erased messages: the first body %s",
    async (first) => {
      const backend = new TestBackend(person);
      await withUnanswered(
        backend,
        first,
        async (world, key) => {
          const { store, storage } = world;
          await store.transcript.erase("side-1", 2000);
          expect(wordsInStorage(storage)).not.toContain("cn-er-");
          expect(outboxRows(storage)).toEqual(["put m4 v1 sent", "put e5 v1", "delete m2 v2", "delete m3 v2"]);
          expect(await world.drain()).toEqual(["drained"]);
          expect(wordsPosted(world)).not.toContain("cn-er-");
          expect(keyOf(world.posted[0]?.body)).toBe(key);
          expect(sent(world)[0]).toEqual(["put m4 v1"]);
          expect(codes(world)[0]).toBe(first === "never arrived" ? "ok" : "id_reused");
          const gone = first === "never arrived" ? {} : { m2: "v2 deleted", m3: "v2 deleted" };
          expect(atBackend(backend)).toEqual({ m1: "v1 Hello", m4: "v1 Beside", e5: "v1 erased side-1", ...gone });
          await expectReadsBackErased(backend, ["Hello", "Beside"]);
        },
        { beside: true },
      );
    },
  );

  it("takes the other changes of a changeset made again as done when the backend had applied the one before: a note beside the erased message is written once", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      const { store } = world;
      await store.transcript.admit({ from: "person", text: "Hello", clientMessageId: "c-1" }, 500);
      expect(await world.drain()).toEqual(["drained"]);
      await store.transcript.admit({ from: "person", text: `Keep ${WORDS}`, clientMessageId: "c-2", thread: "side-1" }, 1000);
      await store.notes.add("A note beside it", 1100, { outside: false });
      world.script.push({ ok: false, status: 0, code: "unreachable" });
      expect(await world.send()).toBe("held");
      expect(await world.reach.changeset(world.session, world.posted.at(-1)?.body ?? new Uint8Array())).toMatchObject({ ok: true });
      world.posted.length = 0;
      await store.transcript.erase("side-1", 2000);
      expect(await world.drain()).toEqual(["drained"]);
      // The note's put, never dropped by a refusal, is not sent again for this one: `id_reused` says the body that held it was applied.
      expect(sent(world)).toEqual([["put note v1"], ["put e3 v1", "delete m2 v2"]]);
      expect(codes(world)).toEqual(["id_reused", "ok"]);
      expect(backend.recordsOf(person).filter((record) => record.kind === "note")).toMatchObject([{ version: 1 }]);
      expect(atBackend(backend)).toEqual({ m1: "v1 Hello", m2: "v2 deleted", e3: "v1 erased side-1" });
    });
  });

  it("deletes a message erased while its changeset was on its way, when the backend took the body before", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      const { store, storage } = world;
      await store.transcript.admit({ from: "person", text: "Hello", clientMessageId: "c-1" }, 500);
      expect(await world.drain()).toEqual(["drained"]);
      await store.transcript.admit({ from: "person", text: `Keep ${WORDS}`, clientMessageId: "c-2", thread: "side-1" }, 1000);
      await store.transcript.commit({ from: "sylo", text: `Noted ${REPLY}`, messageId: "s-1", thread: "side-1" }, 1100);
      world.posted.length = 0;
      world.meanwhile.push(async () => {
        await store.transcript.erase("side-1", 2000);
        expect(wordsInStorage(storage)).not.toContain("cn-er-");
      });
      expect(await world.drain()).toEqual(["drained"]);
      // The answer was to the body that held the words: they are at the backend, the erasure's record is not, and both are put right.
      expect(sent(world)).toEqual([
        ["put m2 v1", "put m3 v1"],
        ["put e4 v1", "delete m2 v2", "delete m3 v2"],
      ]);
      expect(codes(world)).toEqual(["ok", "ok"]);
      expect(atBackend(backend)).toEqual(ERASED);
      await expectReadsBackErased(backend);
    });
  });

  it("sends the body made again when the one before was refused while its messages were erased: the backend never holds their words", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      const { store } = world;
      await store.transcript.admit({ from: "person", text: "Hello", clientMessageId: "c-1" }, 500);
      expect(await world.drain()).toEqual(["drained"]);
      await store.transcript.admit({ from: "person", text: `Keep ${WORDS}`, clientMessageId: "c-2", thread: "side-1" }, 1000);
      await store.transcript.commit({ from: "sylo", text: `Noted ${REPLY}`, messageId: "s-1", thread: "side-1" }, 1100);
      world.posted.length = 0;
      world.script.push({ ok: false, status: 400, code: "wrong_epoch" });
      world.meanwhile.push(async () => void (await store.transcript.erase("side-1", 2000)));
      expect(await world.drain()).toEqual(["drained"]);
      expect(sent(world)).toEqual([["put m2 v1", "put m3 v1"], ["put e4 v1"], ["delete m2 v2", "delete m3 v2"]]);
      expect(codes(world)).toEqual(["wrong_epoch", "ok", "version_conflict"]);
      expect(keyOf(world.posted[1]?.body)).toBe(keyOf(world.posted[0]?.body));
      expect(wordsPosted(world, 1)).not.toContain("cn-er-");
      expect(atBackend(backend)).toEqual({ m1: "v1 Hello", e4: "v1 erased side-1" });
    });
  });

  it.for(["never arrived", "applied, its answer lost"] as const)(
    "ends with no erased word at the backend when the body made again is refused for good: the first body %s",
    async (first) => {
      const backend = new TestBackend(person);
      await withUnanswered(backend, first, async (world) => {
        await world.store.transcript.erase("side-1", 2000);
        // A refusal that comes before the backend looks for the changeset's key says nothing of whether the body before was applied.
        world.script.push({ ok: false, status: 400, code: "invalid_request" });
        expect(await world.drain()).toEqual(["drained"]);
        expect(wordsPosted(world)).not.toContain("cn-er-");
        // The erasure's record was in no body before, so nothing of it applied either way: it goes again at its first version, apart.
        expect(sent(world)).toEqual([["put e4 v1"], ["delete m2 v2", "delete m3 v2"], ["put e4 v1"]]);
        expect(codes(world)).toEqual(["invalid_request", first === "never arrived" ? "version_conflict" : "ok", "ok"]);
        const gone = first === "never arrived" ? {} : { m2: "v2 deleted", m3: "v2 deleted" };
        expect(atBackend(backend)).toEqual({ m1: "v1 Hello", e4: "v1 erased side-1", ...gone });
        await expectReadsBackErased(backend);
      });
    },
  );

  it("keeps the deletes of the next changeset when the backend answers it `id_reused` too: the erasure's record that filled the one before carries no mark on", async () => {
    const backend = new TestBackend(person);
    await withUnanswered(backend, "applied, its answer lost", async (world) => {
      await world.store.transcript.erase("side-1", 2000);
      // The body made again is refused for its key, in truth. Then the next changeset, never made again, is answered the same, which says
      // nothing was applied of it: its changes are an erasure's, and none may be taken as done.
      world.meanwhile.push(async () => void world.script.push({ ok: false, status: 409, code: "id_reused" }));
      expect(await world.drain()).toEqual(["drained"]);
      expect(sent(world)).toEqual([["put e4 v1"], ["put e4 v1", "delete m2 v2", "delete m3 v2"], ["put e4 v1"], ["delete m2 v2", "delete m3 v2"]]);
      expect(codes(world)).toEqual(["id_reused", "id_reused", "ok", "ok"]);
      expect(atBackend(backend)).toEqual(ERASED);
    });
  });

  it("holds an erased message at the backend when the body before reaches it only after it refused the body made again, until a storage read back deletes it", async () => {
    // The one order this store leaves open, pinned so it can't drift unnoticed. A refusal claims no key, so the body before, received
    // after it, is applied as new (the backend takes a request for 60 seconds from when it was signed), and the delete behind has ended.
    const backend = new TestBackend(person);
    let first: Uint8Array = new Uint8Array();
    await inWorld(backend, async (world) => {
      const { store } = world;
      await store.transcript.admit({ from: "person", text: "Hello", clientMessageId: "c-1" }, 500);
      expect(await world.drain()).toEqual(["drained"]);
      await store.transcript.admit({ from: "person", text: `Keep ${WORDS}`, clientMessageId: "c-2", thread: "side-1" }, 1000);
      world.script.push({ ok: false, status: 0, code: "unreachable" });
      expect(await world.send()).toBe("held");
      first = world.posted.at(-1)?.body ?? first;
      world.posted.length = 0;
      await store.transcript.erase("side-1", 2000);
      world.script.push({ ok: false, status: 403, code: "quota_exceeded" });
      expect(await world.drain()).toEqual(["drained"]);
      expect(sent(world)).toEqual([["put e3 v1"], ["delete m2 v2"], ["put e3 v1"]]);
      expect(codes(world)).toEqual(["quota_exceeded", "version_conflict", "ok"]);
      expect(wordsPosted(world)).not.toContain("cn-er-");
      expect(atBackend(backend)).toEqual({ m1: "v1 Hello", e3: "v1 erased side-1" });
      // The first try, on its way all this time, arrives.
      expect(await world.reach.changeset(world.session, first)).toMatchObject({ ok: true });
      expect(store.outbox.size()).toBe(0);
    });
    expect(atBackend(backend)).toEqual({ m1: "v1 Hello", m2: `v1 Keep ${WORDS}`, e3: "v1 erased side-1" });
    // The erasure's record is there, so the words never come back to a Sylo, and a storage read back takes them from the backend.
    await readBack(backend, async (back, outcome) => {
      expect(outcome).toMatchObject({ ok: true, messages: 1, erasures: 1 });
      expect(await textsOf(back.store)).toEqual(["Hello"]);
      expect(await back.drain()).toEqual(["drained"]);
    });
    expect(atBackend(backend)).toEqual({ m1: "v1 Hello", m2: "v2 deleted", e3: "v1 erased side-1" });
  });

  it("takes two threads' messages out of one changeset already made, one erasure after the other, and deletes both threads' at the backend", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      const { store, storage } = world;
      await store.transcript.admit({ from: "person", text: "Hello", clientMessageId: "c-1" }, 500);
      expect(await world.drain()).toEqual(["drained"]);
      await store.transcript.admit({ from: "person", text: `Keep ${WORDS}`, clientMessageId: "c-2", thread: "side-1" }, 1000);
      await store.transcript.admit({ from: "person", text: `Keep ${REPLY}`, clientMessageId: "c-3", thread: "side-2" }, 1100);
      world.script.push({ ok: false, status: 0, code: "unreachable" });
      expect(await world.send()).toBe("held");
      expect(await world.reach.changeset(world.session, world.posted.at(-1)?.body ?? new Uint8Array())).toMatchObject({ ok: true });
      world.posted.length = 0;
      await store.transcript.erase("side-1", 2000);
      expect(outboxRows(storage)).toEqual(["put m3 v1 sent", "put e4 v1", "delete m2 v2"]);
      await store.transcript.erase("side-2", 3000);
      // Left with no change, the changeset carries the second erasure's record; the first one's still waits behind.
      expect(outboxRows(storage)).toEqual(["put e4 v1", "delete m2 v2", "put e5 v1 sent", "delete m3 v2"]);
      expect(wordsInStorage(storage)).not.toContain("cn-er-");
      expect(await world.drain()).toEqual(["drained"]);
      expect(wordsPosted(world)).not.toContain("cn-er-");
      expect(codes(world)).toEqual(["id_reused", "ok"]);
      expect(atBackend(backend)).toEqual({ m1: "v1 Hello", m2: "v2 deleted", m3: "v2 deleted", e4: "v1 erased side-1", e5: "v1 erased side-2" });
    });
  });

  it("makes a changeset again for an erased message in a storage from before one could be: the table gains what marks it, in place", async () => {
    const backend = new TestBackend(person);
    await inWorld(
      backend,
      async (world) => {
        const { store, storage } = world;
        const columns = () =>
          storage.sql
            .exec("PRAGMA table_info(outbox_batches)")
            .toArray()
            .map((column) => column.name);
        expect(columns()).toEqual(["id", "body", "remade"]);
        await store.transcript.admit({ from: "person", text: "Hello", clientMessageId: "c-1" }, 500);
        await store.transcript.admit({ from: "person", text: `Keep ${WORDS}`, clientMessageId: "c-2", thread: "side-1" }, 1000);
        world.script.push({ ok: false, status: 0, code: "unreachable" });
        expect(await world.send()).toBe("held");
        expect(await world.reach.changeset(world.session, world.posted.at(-1)?.body ?? new Uint8Array())).toMatchObject({ ok: true });
        world.posted.length = 0;
        await store.transcript.erase("side-1", 2000);
        expect(await world.drain()).toEqual(["drained"]);
        expect(codes(world)).toEqual(["id_reused", "ok"]);
        expect(wordsPosted(world)).not.toContain("cn-er-");
        expect(atBackend(backend)).toEqual({ m1: "v1 Hello", m2: "v2 deleted", e3: "v1 erased side-1" });
      },
      (storage) => {
        // The table as code from before made it, whatever made the one that may be there.
        // A store from before has no stamp: the columns migrate only when none says this schema already ran.
        storage.kv.delete(SCHEMA_STAMP_KEY);
        storage.sql.exec("DROP TABLE IF EXISTS outbox_batches");
        storage.sql.exec("CREATE TABLE outbox_batches (id TEXT PRIMARY KEY, body BLOB NOT NULL)");
      },
    );
  });
});

describe("an erased thread and a lost storage: a read-back never brings back what was erased", () => {
  /**
   * The backend as a storage lost with an erasure's deletes still waiting leaves it: the erasure's record is there, and the thread's two
   * messages as they were. `between` runs in the storage before it is lost, once its outbox has drained.
   */
  async function lostBeforeDeletes(backend: TestBackend, between?: (world: World) => Promise<void>): Promise<void> {
    let undeleted: [string, KeptRecord][] = [];
    await inErasedWorld(backend, async (world) => {
      undeleted = [...backend.records].filter(([, record]) => record.kind === "message" && record.id.match(/-[23]$/) !== null);
      expect(await world.drain()).toEqual(["drained"]);
      await between?.(world);
    });
    for (const [key, record] of undeleted) {
      backend.records.set(key, record);
    }
    expect(atBackend(backend)).toMatchObject({ m1: "v1 Hello", m2: `v1 Keep ${WORDS}`, m3: `v1 Noted ${REPLY}`, e4: "v1 erased side-1" });
  }

  it("leaves out a message whose thread's erasure the backend holds though its delete never arrived, and deletes it there", async () => {
    const backend = new TestBackend(person);
    await lostBeforeDeletes(backend);
    const logged = vi.spyOn(console, "log");
    await readBack(backend, async (back, outcome) => {
      expect(outcome).toMatchObject({ ok: true, messages: 1, erasures: 1 });
      expect(await textsOf(back.store)).toEqual(["Hello"]);
      expect(wordsInStorage(back.storage)).not.toContain("cn-er-");
      expect(outboxRows(back.storage)).toEqual(["delete m2 v2", "delete m3 v2"]);
      expect(await back.drain()).toEqual(["drained"]);
      expect(atBackend(backend)).toEqual(ERASED);
      // The next message takes the seq after the erasure's, and the backend takes it without a conflict.
      expect((await back.store.transcript.admit({ from: "person", text: "After", clientMessageId: "c-9" }, 9000)).message.seq).toBe(5);
      expect(await back.drain()).toEqual(["drained"]);
      expect(codes(back)).toEqual(["ok", "ok"]);
    });
    expect(logged.mock.calls.map((call) => String(call[0]))).toContain('{"event":"history.erased","messages":2,"unread":0,"hidden":0}');
  });

  it("keeps what was written in the thread after its erasure, and leaves out only what the erasure took", async () => {
    const backend = new TestBackend(person);
    await lostBeforeDeletes(backend, async (world) => {
      await world.store.transcript.admit({ from: "person", text: "Written there since", clientMessageId: "c-5", thread: "side-1" }, 3000);
      expect(await world.drain()).toEqual(["drained"]);
    });
    await readBack(backend, async (back, outcome) => {
      expect(outcome).toMatchObject({ ok: true, messages: 2, erasures: 1 });
      expect(await textsOf(back.store)).toEqual(["Hello", "Written there since"]);
      expect(outboxRows(back.storage)).toEqual(["delete m2 v2", "delete m3 v2"]);
    });
  });

  it("leaves out what a thread's second erasure took, when the thread was erased, written in again and erased again", async () => {
    const backend = new TestBackend(person);
    let undeleted: [string, KeptRecord] | undefined;
    await inErasedWorld(backend, async (world) => {
      const { store } = world;
      await store.transcript.admit({ from: "person", text: `Again ${WORDS}`, clientMessageId: "c-5", thread: "side-1" }, 3000);
      expect(await world.drain()).toEqual(["drained"]);
      undeleted = [...backend.records].find(([, record]) => record.kind === "message" && record.id.endsWith("-5"));
      expect((await store.transcript.erase("side-1", 4000)).erasure.seq).toBe(6);
      expect(await world.drain()).toEqual(["drained"]);
    });
    if (undeleted === undefined) {
      throw new Error("the backend never held the message");
    }
    backend.records.set(...undeleted);
    expect(atBackend(backend)).toEqual({ ...ERASED, m5: `v1 Again ${WORDS}`, e6: "v1 erased side-1" });
    await readBack(backend, async (back, outcome) => {
      expect(outcome).toMatchObject({ ok: true, messages: 1, erasures: 2 });
      expect(await textsOf(back.store)).toEqual(["Hello"]);
      expect(outboxRows(back.storage)).toEqual(["delete m5 v2"]);
    });
  });

  it("leaves another side thread's messages where they are, though they are older than the erasure: it took its own thread's alone", async () => {
    const backend = new TestBackend(person);
    let undeleted: [string, KeptRecord] | undefined;
    await inWorld(backend, async (world) => {
      const { store } = world;
      await store.transcript.admit({ from: "person", text: "Hello", clientMessageId: "c-1" }, 500);
      await store.transcript.admit({ from: "person", text: "Another thread", clientMessageId: "c-2", thread: "side-2" }, 600);
      await store.transcript.admit({ from: "person", text: `Keep ${WORDS}`, clientMessageId: "c-3", thread: "side-1" }, 1000);
      expect(await world.drain()).toEqual(["drained"]);
      undeleted = [...backend.records].find(([, record]) => record.kind === "message" && record.id.endsWith("-3"));
      expect((await store.transcript.erase("side-1", 2000)).erasure.seq).toBe(4);
      expect(await world.drain()).toEqual(["drained"]);
    });
    if (undeleted === undefined) {
      throw new Error("the backend never held the message");
    }
    backend.records.set(...undeleted);
    await readBack(backend, async (back, outcome) => {
      expect(outcome).toMatchObject({ ok: true, messages: 2, erasures: 1 });
      expect(await textsOf(back.store)).toEqual(["Hello", "Another thread"]);
      expect(outboxRows(back.storage)).toEqual(["delete m3 v2"]);
      expect(await back.drain()).toEqual(["drained"]);
    });
    expect(atBackend(backend)).toEqual({ m1: "v1 Hello", m2: "v1 Another thread", m3: "v2 deleted", e4: "v1 erased side-1" });
  });

  it("says nothing of erasures in the log when it left nothing out: an earlier store's erasure that doesn't open is not this store's", async () => {
    const backend = new TestBackend(person);
    await inErasedWorld(backend, async (world) => void (await world.drain()));
    // The earlier store's erasure can't be opened; a later store, which read nothing back, wrote the newest history.
    setHeld(backend, "e4", { version: 2 });
    await inWorld(backend, async (world) => {
      await world.store.transcript.admit({ from: "person", text: "A later store", clientMessageId: "c-1" }, 5000);
      await world.store.transcript.admit({ from: "person", text: "Its own thread", clientMessageId: "c-2", thread: "side-1" }, 5100);
      expect(await world.drain()).toEqual(["drained"]);
    });
    const logged = vi.spyOn(console, "log");
    await readBack(backend, async (back, outcome) => {
      expect(outcome).toMatchObject({ ok: true, messages: 2, erasures: 0 });
      expect(await textsOf(back.store)).toEqual(["A later store", "Its own thread"]);
    });
    expect(logged.mock.calls.map((call) => String(call[0])).filter((line) => line.includes("history.erased"))).toEqual([]);
  });

  it("leaves a thread's messages where they are when the erasure of a thread of that id is another store's", async () => {
    const backend = new TestBackend(person);
    // An earlier store erased a thread under seq 4; a later one, which read nothing back, wrote in a thread of the same id under seq 2.
    await inErasedWorld(backend, async (world) => void (await world.drain()));
    await inWorld(backend, async (world) => {
      await world.store.transcript.admit({ from: "person", text: "A later store", clientMessageId: "c-1" }, 5000);
      await world.store.transcript.admit({ from: "person", text: "Its own thread", clientMessageId: "c-2", thread: "side-1" }, 5100);
      expect(await world.drain()).toEqual(["drained"]);
    });
    await readBack(backend, async (back, outcome) => {
      expect(outcome).toMatchObject({ ok: true, messages: 2, erasures: 0 });
      expect(await textsOf(back.store)).toEqual(["A later store", "Its own thread"]);
      expect(back.store.outbox.size()).toBe(0);
    });
  });

  it("queues no delete for an earlier store's message in a thread of the id this store erased: its seqs are another store's, and it stays where it is", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      await world.store.transcript.admit({ from: "person", text: "An earlier store", clientMessageId: "c-1" }, 100);
      await world.store.transcript.admit({ from: "person", text: "Its own thread", clientMessageId: "c-2", thread: "side-1" }, 200);
      expect(await world.drain()).toEqual(["drained"]);
    });
    await inErasedWorld(backend, async (world) => void (await world.drain()));
    const held = () =>
      backend
        .recordsOf(person)
        .filter((record) => record.kind === "message" && record.deleted !== true)
        .map(describeRecord);
    expect(held().sort()).toEqual(["v1 An earlier store", "v1 Hello", "v1 Its own thread"]);
    await readBack(backend, async (back, outcome) => {
      expect(outcome).toMatchObject({ ok: true, messages: 1, erasures: 1 });
      expect(await textsOf(back.store)).toEqual(["Hello"]);
      expect(back.store.outbox.size()).toBe(0);
    });
    expect(held().sort()).toEqual(["v1 An earlier store", "v1 Hello", "v1 Its own thread"]);
  });

  it("leaves out the rest of a thread longer than one changeset, when the storage was lost after the first: the erasure's record went with it", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      const { store } = world;
      await store.transcript.admit({ from: "person", text: "Hello", clientMessageId: "c-1" }, 500);
      for (let index = 0; index < 104; index++) {
        await store.transcript.admit({ from: "person", text: `Keep ${WORDS} ${index}`, clientMessageId: `c-side-${index}`, thread: "side-1" }, 1000 + index);
      }
      expect(await world.drain()).toEqual(["drained"]);
      world.posted.length = 0;
      await store.transcript.erase("side-1", 2000);
      // The first changeset is taken, the second never arrives, and the storage is lost there.
      world.meanwhile.push(async () => void world.script.push({ ok: false, status: 0, code: "unreachable" }));
      expect(await world.send()).toBe("held");
      expect(world.posted.map(({ changes }) => changes.length)).toEqual([100, 5]);
    });
    expect(backend.recordsOf(person).filter((record) => record.kind === "message" && record.deleted !== true)).toHaveLength(1 + 5);
    await readBack(backend, async (back, outcome) => {
      expect(outcome).toMatchObject({ ok: true, messages: 1, erasures: 1 });
      expect(await textsOf(back.store)).toEqual(["Hello"]);
      expect(back.store.outbox.size()).toBe(5);
      expect(await back.drain()).toEqual(["drained"]);
      expectGoneAtBackend(backend);
    });
  });

  it("keeps which erasures a history read back couldn't read, by record id and seq, and gives no seq at or below one of theirs again", async () => {
    await inWorld(new TestBackend(person), async (world) => {
      const { store, storage, keys } = world;
      expect(store.unreadErasures()).toEqual([]);
      const unread = [
        { record: "store-before-e7", seq: 7 },
        { record: "store-before-e4", seq: 4 },
      ];
      store.restore("store-before", [], [], [], undefined, 0, [], unread);
      expect(store.unreadErasures()).toEqual(unread);
      // In the storage, so a restart keeps both.
      const again = new SealedStore(storage, keys);
      expect(again.unreadErasures()).toEqual(unread);
      expect(await again.transcript.latestSeq()).toBe(7);
      expect((await again.transcript.admit({ from: "person", text: "After", clientMessageId: "c-1" }, 9000)).message.seq).toBe(8);
      expect((await again.transcript.erase("side-9", 9100)).erasure.seq).toBe(9);
    });
  });

  it("holds the erased thread again when the erasure never reached the backend before the storage was lost: nothing there says it went", async () => {
    const backend = new TestBackend(person);
    // Erased, and the storage lost before the backend took the changeset: the limit this store states, and the history shown as lagging.
    await inErasedWorld(backend, async (world) => {
      world.script.push({ ok: false, status: 0, code: "unreachable" });
      expect(await world.send()).toBe("held");
    });
    await readBack(backend, async (back, outcome) => {
      expect(outcome).toMatchObject({ ok: true, messages: 3, erasures: 0 });
      expect(await textsOf(back.store)).toEqual(["Hello", `Keep ${WORDS}`, `Noted ${REPLY}`]);
    });
  });

  /** The lines the read-back logged of what it left out. */
  function erasedLines(logged: { readonly mock: { readonly calls: readonly unknown[][] } }): string[] {
    return logged.mock.calls.map((call) => String(call[0])).filter((line) => line.includes("history.erased"));
  }

  it("brings back none of an erased thread when its erasure's record doesn't open under the session, deletes nothing on its word, and gives its seq to nothing", async () => {
    const backend = new TestBackend(person);
    await lostBeforeDeletes(backend);
    // Sealed under another version than the backend answers: it opens as nothing, as one sealed to an epoch the session doesn't name.
    setHeld(backend, "e4", { version: 2 });
    const before = atBackend(backend);
    const logged = vi.spyOn(console, "log");
    await readBack(backend, async (back, outcome) => {
      expect(outcome).toMatchObject({ ok: true, messages: 1, erasures: 0 });
      expect(await textsOf(back.store)).toEqual(["Hello"]);
      expect(wordsInStorage(back.storage)).not.toContain("cn-er-");
      // Nothing says which thread it took, so nothing is deleted for it: the backend holds what it held.
      expect(back.store.outbox.size()).toBe(0);
      expect(back.store.unreadErasures()).toEqual([{ record: expect.stringMatching(/-e4$/), seq: 4 }]);
      expect((await back.store.transcript.admit({ from: "person", text: "After", clientMessageId: "c-9" }, 9000)).message.seq).toBe(5);
      expect(await back.drain()).toEqual(["drained"]);
      expect(codes(back)).toEqual(["ok"]);
    });
    expect(atBackend(backend)).toEqual({ ...before, m5: "v1 After" });
    expect(erasedLines(logged)).toEqual(['{"event":"history.erased","messages":0,"unread":1,"hidden":2}']);
  });

  it("leaves out for an erasure it can't read every side-thread message older than it, and keeps the main thread's and what was written since", async () => {
    const backend = new TestBackend(person);
    let undeleted: [string, KeptRecord] | undefined;
    await inWorld(backend, async (world) => {
      const { store } = world;
      await store.transcript.admit({ from: "person", text: "Hello", clientMessageId: "c-1" }, 500);
      await store.transcript.admit({ from: "person", text: "Another thread", clientMessageId: "c-2", thread: "side-2" }, 600);
      await store.transcript.admit({ from: "person", text: `Keep ${WORDS}`, clientMessageId: "c-3", thread: "side-1" }, 1000);
      expect(await world.drain()).toEqual(["drained"]);
      undeleted = [...backend.records].find(([, record]) => record.kind === "message" && record.id.endsWith("-3"));
      expect((await store.transcript.erase("side-1", 2000)).erasure.seq).toBe(4);
      await store.transcript.admit({ from: "person", text: "Written there since", clientMessageId: "c-5", thread: "side-1" }, 3000);
      await store.transcript.commit({ from: "sylo", text: "And in the other", messageId: "s-6", thread: "side-2" }, 3100);
      await store.transcript.admit({ from: "person", text: "Main since", clientMessageId: "c-7" }, 3200);
      expect(await world.drain()).toEqual(["drained"]);
    });
    if (undeleted === undefined) {
      throw new Error("the backend never held the message");
    }
    backend.records.set(...undeleted);
    setHeld(backend, "e4", { version: 2 });
    const before = atBackend(backend);
    expect(before).toMatchObject({ m2: "v1 Another thread", m3: `v1 Keep ${WORDS}` });
    const logged = vi.spyOn(console, "log");
    await readBack(backend, async (back, outcome) => {
      expect(outcome).toMatchObject({ ok: true, messages: 4, erasures: 0 });
      // The erased message stays out. So does the other thread's older one, which was never erased: the price of not knowing the thread.
      expect(await textsOf(back.store)).toEqual(["Hello", "Written there since", "And in the other", "Main since"]);
      expect(back.store.outbox.size()).toBe(0);
    });
    // Both are still at the backend, as they were: hidden from the Sylo, not deleted.
    expect(atBackend(backend)).toEqual(before);
    expect(erasedLines(logged)).toEqual(['{"event":"history.erased","messages":0,"unread":1,"hidden":2}']);
  });

  it("leaves the same out for an erasure that opens and doesn't read as one: it names no thread either", async () => {
    const backend = new TestBackend(person);
    await lostBeforeDeletes(backend);
    const found = [...backend.records].find(([, record]) => record.kind === "erasure");
    if (found === undefined) {
      throw new Error("the backend holds no erasure");
    }
    const [key, erasure] = found;
    await inWorld(backend, async (world) => {
      // As a later build might write one: sealed by the person's keys under the record's own address, and holding no thread.
      const store = erasure.id.replace(/-e4$/, "");
      const ctx = { use: "record", scope: "conversation", kind: "erasure", id: erasure.id, version: 1 } as const;
      const envelope = world.keys.seal(ctx, new TextEncoder().encode(JSON.stringify({ v: 2, store, seq: 4, at: 2000, threads: ["side-1"] })));
      backend.records.set(key, { ...erasure, envelope });
    });
    const logged = vi.spyOn(console, "log");
    await readBack(backend, async (back, outcome) => {
      expect(outcome).toMatchObject({ ok: true, messages: 1, erasures: 0 });
      expect(await textsOf(back.store)).toEqual(["Hello"]);
      expect(back.store.outbox.size()).toBe(0);
      expect(back.store.unreadErasures()).toHaveLength(1);
    });
    expect(erasedLines(logged)).toEqual(['{"event":"history.erased","messages":0,"unread":1,"hidden":2}']);
  });

  it("deletes what an erasure it read took and only leaves out what one it couldn't read may have taken, in one read-back", async () => {
    const backend = new TestBackend(person);
    const undeleted: [string, KeptRecord][] = [];
    await inErasedWorld(backend, async (world) => {
      const { store } = world;
      undeleted.push(...[...backend.records].filter(([, record]) => record.kind === "message" && record.id.match(/-[23]$/) !== null));
      await store.transcript.admit({ from: "person", text: "Another thread", clientMessageId: "c-5", thread: "side-2" }, 3000);
      await store.transcript.admit({ from: "person", text: `Also ${REPLY}`, clientMessageId: "c-6", thread: "side-3" }, 3100);
      expect(await world.drain()).toEqual(["drained"]);
      undeleted.push(...[...backend.records].filter(([, record]) => record.kind === "message" && record.id.endsWith("-6")));
      expect((await store.transcript.erase("side-3", 4000)).erasure.seq).toBe(7);
      expect(await world.drain()).toEqual(["drained"]);
    });
    for (const [key, record] of undeleted) {
      backend.records.set(key, record);
    }
    setHeld(backend, "e7", { version: 2 });
    const logged = vi.spyOn(console, "log");
    await readBack(backend, async (back, outcome) => {
      expect(outcome).toMatchObject({ ok: true, messages: 1, erasures: 1 });
      expect(await textsOf(back.store)).toEqual(["Hello"]);
      expect(wordsInStorage(back.storage)).not.toContain("cn-er-");
      // Only the first erasure's messages are deleted: it was read. The second's, and the thread it may have been, are left where they are.
      expect(outboxRows(back.storage)).toEqual(["delete m2 v2", "delete m3 v2"]);
      expect(await back.drain()).toEqual(["drained"]);
      expect((await back.store.transcript.erasures(0)).map((each) => each.thread)).toEqual(["side-1"]);
      expect(back.store.unreadErasures()).toEqual([{ record: expect.stringMatching(/-e7$/), seq: 7 }]);
    });
    expect(atBackend(backend)).toMatchObject({ m2: "v2 deleted", m3: "v2 deleted", m5: "v1 Another thread", m6: `v1 Also ${REPLY}` });
    expect(erasedLines(logged)).toEqual(['{"event":"history.erased","messages":2,"unread":1,"hidden":2}']);
  });
});

describe("an erased thread: nothing of its words in a log line or an error", () => {
  it("puts none of an erased message's words in a log line or an error's words, however the backend answers", async () => {
    const logged = vi.spyOn(console, "log");
    const errors: string[] = [];
    const backend = new TestBackend(person);
    await inErasedWorld(backend, async (world) => {
      world.script.push(
        { ok: false, status: 409, code: "log_unavailable" },
        { ok: false, status: 400, code: "wrong_epoch" },
        { ok: false, status: 403, code: "quota_exceeded" },
      );
      setHeld(backend, "m3", { version: 5 });
      const held = [...backend.records].filter(([, record]) => record.kind === "message");
      for (let tries = 0; tries < 6; tries++) {
        await world.send().catch((reason: unknown) => errors.push(String(reason), (reason as Error).stack ?? ""));
      }
      // A storage lost here reads back a backend that holds the erasure and, their deletes undone, the erased messages too.
      for (const [key, record] of held) {
        backend.records.set(key, { ...record, version: 1 });
      }
      await readBack(backend, async (back) => void (await back.drain()));
    });
    // A changeset already made that carried the words, taken by the backend with its answer lost; then an erase with no key held.
    await inWorld(new TestBackend(person), async (world) => {
      const { store, storage } = world;
      await store.transcript.admit({ from: "person", text: `Keep ${WORDS}`, clientMessageId: "c-1", thread: "side-1" }, 1000);
      await store.transcript.admit({ from: "person", text: `Keep ${REPLY}`, clientMessageId: "c-2", thread: "side-2" }, 1100);
      world.script.push({ ok: false, status: 0, code: "unreachable" });
      await world.send();
      await world.reach.changeset(world.session, world.posted.at(-1)?.body ?? new Uint8Array());
      await store.transcript.erase("side-1", 2000);
      await world.drain();
      expect(codes(world)).toContain("id_reused");
      const locked = new SyloKeys(cryptoModule, "local", person.account, storage);
      await locked.loadChain(async () => person.heads);
      const error = await new SealedStore(storage, locked).transcript.erase("side-2", 3000).catch((reason: unknown) => reason);
      expect(error).toBeInstanceOf(Error);
      errors.push(String(error), (error as Error).stack ?? "");
    });
    const lines = logged.mock.calls.map((call) => call.map(String).join(" "));
    for (const event of ["outbox.held", "outbox.dropped", "outbox.conflicted", "outbox.sent", "history.erased"]) {
      expect(lines.some((text) => text.includes(event))).toBe(true);
    }
    expect(errors.length).toBeGreaterThan(0);
    for (const canary of [...ERASED_WORDS, "cn-er-"]) {
      expect(lines.join("\n")).not.toContain(canary);
      expect(errors.join("\n")).not.toContain(canary);
    }
  });
});
