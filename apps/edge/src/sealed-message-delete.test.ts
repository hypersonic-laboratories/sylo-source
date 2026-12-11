// One deleted message in the sealed store, in workerd, with a real crypto core and a backend that checks every changeset as the real one does
// (client protocol, rules 643 to 648): the deletion's record and the message's delete reach the backend together, the backend then holds none
// of the deleted words, and a storage lost and read back never brings the message back, whether or not the backend had its delete.

import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { recordedWords } from "@sylo/loop/person-record";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BackendClient } from "./backend.ts";
import { History, type RestoreOutcome } from "./history.ts";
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

/** Words no test may find again once their message is deleted. */
const WORDS = "cn-er-41c7 harbour";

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
function _keyOf(body: Uint8Array | undefined): string {
  return (JSON.parse(new TextDecoder().decode(body)) as { id: string }).id;
}

/** What each changeset a world posted was answered, in order. */
function _codes(world: World): string[] {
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

function _outboxRows(storage: DurableObjectStorage): string[] {
  return storage.sql
    .exec("SELECT op, kind, record, version, apart, batch FROM outbox WHERE kind <> 'source' ORDER BY id")
    .toArray()
    .map(
      (row) =>
        `${row.op} ${localOf(String(row.record), String(row.kind))} v${row.version}${row.apart === 1 ? " apart" : ""}${row.batch === null ? "" : " sent"}`,
    );
}

/** The changes set apart that may share a changeset: only an erased message's delete ever may. */
function _goTogether(storage: DurableObjectStorage): string[] {
  return storage.sql
    .exec("SELECT op, kind, record, version FROM outbox WHERE together = 1 ORDER BY id")
    .toArray()
    .map((row) => `${row.op} ${localOf(String(row.record), String(row.kind))} v${row.version}`);
}

/** Says a record's newest version at the backend is another than the store thinks, as when the backend moved on, or back, without it. */
function _setHeld(backend: TestBackend, local: string, change: { readonly version: number; readonly deleted?: true } | undefined): void {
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
async function _expectReadsBackErased(backend: TestBackend, main: readonly string[] = ["Hello"]): Promise<void> {
  await readBack(backend, async (back, outcome) => {
    expect(outcome).toMatchObject({ ok: true });
    expect(await textsOf(back.store)).toEqual(main);
    expect((await back.store.transcript.erasures(0)).map((erasure) => erasure.thread)).toEqual(["side-1"]);
    expect(wordsInStorage(back.storage)).not.toContain("cn-er-");
  });
}

/** The backend holds none of the erased thread's words: each of its messages is a deletion there, or was never written. */
function _expectGoneAtBackend(backend: TestBackend): void {
  const held = backend.recordsOf(person).filter((record) => record.kind === "message" && record.deleted !== true);
  expect(held.map(describeRecord)).toEqual(["v1 Hello"]);
}

/** A conversation the backend holds: three messages (`m1` the person's, `m2` their Sylo's answer, `m3` the person's again). Then `m2` is deleted, under seq 4. */
async function inDeletedWorld(backend: TestBackend, use: (world: World) => Promise<void>): Promise<void> {
  await inWorld(backend, async (world) => {
    const { store } = world;
    await store.transcript.admit({ from: "person", text: "Hello", clientMessageId: "c-1" }, 500);
    await store.transcript.commit({ from: "sylo", text: `Noted ${WORDS}`, messageId: "s-1" }, 1000);
    await store.transcript.admit({ from: "person", text: "Thanks", clientMessageId: "c-2" }, 1100);
    expect(await world.drain()).toEqual(["drained"]);
    expect(atBackend(backend)).toEqual({ m1: "v1 Hello", m2: `v1 Noted ${WORDS}`, m3: "v1 Thanks" });
    world.posted.length = 0;
    expect(await world.store.transcript.deleteMessage(2, 2000)).toEqual({ deletion: { seq: 4, at: 2000, message: 2 }, created: true });
    await use(world);
  });
}

async function readsBackWithout(backend: TestBackend): Promise<void> {
  await readBack(backend, async (back, outcome) => {
    expect(outcome).toMatchObject({ ok: true });
    expect(await textsOf(back.store)).toEqual(["Hello", "Thanks"]);
    expect(await back.store.transcript.deletions(0)).toEqual([{ seq: 4, at: 2000, message: 2 }]);
    expect(await back.store.transcript.erasures(0)).toEqual([]);
    expect(wordsInStorage(back.storage)).not.toContain(WORDS);
    // The seq the message had is never given again.
    expect(await back.store.transcript.latestSeq()).toBe(4);
  });
}

describe("a deleted message at the backend", () => {
  it("deletes the message's record there and keeps the deletion's, and a storage read back from it holds neither the message nor a thread erased", async () => {
    const backend = new TestBackend(person);
    await inDeletedWorld(backend, async (world) => {
      expect(await world.drain()).toEqual(["drained"]);
      expect(sent(world)).toEqual([["put e4 v1", "delete m2 v2"]]);
      expect(atBackend(backend)).toEqual({ m1: "v1 Hello", m2: "v2 deleted", m3: "v1 Thanks", e4: "v1 erased ~2" });
      expect(wordsPosted(world)).not.toContain(WORDS);
      await readsBackWithout(backend);
    });
  });

  it("leaves a message the backend still holds out of a storage read back, when its delete never arrived but the deletion's record did", async () => {
    const backend = new TestBackend(person);
    await inDeletedWorld(backend, async (world) => {
      // The backend took the deletion's record and not the message's delete: the delete is made again at the restore.
      world.storage.sql.exec("DELETE FROM outbox WHERE op = 'delete' AND kind = 'message'");
      expect(await world.drain()).toEqual(["drained"]);
      expect(atBackend(backend)).toEqual({ m1: "v1 Hello", m2: `v1 Noted ${WORDS}`, m3: "v1 Thanks", e4: "v1 erased ~2" });
      await readsBackWithout(backend);
    });
  });

  it("never posts the deleted words: a message still unsent when it is deleted leaves nothing in the outbox", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      await world.store.transcript.admit({ from: "person", text: `Secret ${WORDS}`, clientMessageId: "c-1" }, 500);
      expect(await world.store.transcript.deleteMessage(1, 600)).toMatchObject({ created: true });
      expect(wordsInStorage(world.storage)).not.toContain(WORDS);
      expect(await world.drain()).toEqual(["drained"]);
      expect(wordsPosted(world)).not.toContain(WORDS);
      expect(backend.recordsOf(person).filter((record) => record.kind === "message" && record.deleted !== true)).toEqual([]);
    });
  });
});
