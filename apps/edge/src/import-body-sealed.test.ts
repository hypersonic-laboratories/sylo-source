// biome-ignore-all lint/security/noSecrets: markers written out, which only look random.
// The pasted words of an import in the sealed store, in workerd, with a real crypto core and a backend that checks every changeset as the real one
// does (client protocol, rules 461 to 463): the body is kept in parts, each a record of its own sealed through the outbox, nothing of it in the
// clear; deleting it takes every word from the storage, the outbox, a changeset already made and the backend, and the quotes that rested on it;
// a history read back puts a kept body back whole and never a deleted one, and takes a deleted one's parts back from the backend.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { BackendClient } from "./backend.ts";
import { History } from "./history.ts";
import { sendOutbox } from "./outbox.ts";
import { BODY_KIND } from "./sealed-source-body.ts";
import { SOURCE_KIND } from "./sealed-sources.ts";
import { SealedStore } from "./sealed-store.ts";
import { coreSigner } from "./service-key.ts";
import { syloStub } from "./sylo.ts";
import { SyloBackend } from "./sylo-backend.ts";
import { type LiveIntent, SyloKeys } from "./sylo-keys.ts";
import { TEST_BACKEND_URL, TEST_SERVICE_KEY_NAME, TestBackend, TestPerson } from "./test-backend.ts";

const person = new TestPerson();

function bytes(text: string): Uint8Array {
  const decoded = decodeBase64url(text);
  if (decoded === undefined) {
    throw new Error("not base64url");
  }
  return decoded;
}

interface World {
  readonly storage: DurableObjectStorage;
  readonly store: SealedStore;
  readonly keys: SyloKeys;
  readonly session: LiveIntent;
  readonly reach: SyloBackend;
  drain(): Promise<string[]>;
  /** One send that the backend does not answer: the outbox makes its changeset and holds it. */
  hold(): Promise<void>;
}

async function inWorld(backend: TestBackend, use: (world: World) => Promise<void>): Promise<void> {
  await runInDurableObject(syloStub(env, `${encodeBase64url(crypto.getRandomValues(new Uint8Array(32)))}.main`), async (_instance, state) => {
    const keys = new SyloKeys(cryptoModule, "local", person.account, state.storage);
    const frame = person.session(keys.activationKey);
    const released = await keys.openSession(bytes(frame.intent), bytes(frame.sealedKeys), async () => person.heads);
    if (!released.ok) {
      throw new Error(`the session was refused: ${released.code}`);
    }
    const session = released.intent;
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
    const drain = async () => {
      const outcomes: string[] = [];
      for (let tries = 0; tries < 6 && outcomes.at(-1) !== "drained"; tries++) {
        outcomes.push(await sendOutbox(store.outbox, (body) => reach.changeset(session, body)));
      }
      return outcomes;
    };
    const hold = async () => {
      expect(await sendOutbox(store.outbox, async () => ({ ok: false, status: 503, code: "unavailable" }))).toBe("held");
    };
    await use({ storage: state.storage, store, keys, session, reach, drain, hold });
  });
}

async function inStartedWorld(backend: TestBackend, use: (world: World) => Promise<void>): Promise<void> {
  await inWorld(backend, async (world) => {
    await world.store.transcript.admit({ from: "person", text: "Hello", clientMessageId: "c-0" }, 500);
    expect(await world.drain()).toEqual(["drained"]);
    await use(world);
  });
}

type Payload = Record<string, unknown>;

function opened(kind: string, record: string, version: number, envelope: Uint8Array): Payload {
  return JSON.parse(person.open("core", { use: "record", scope: "core", kind, id: record, version }, envelope)) as Payload;
}

/** Every record of the kinds the backend holds that is not deleted, opened, as text a word could be found in. */
function atBackend(backend: TestBackend, kinds: readonly string[]): string {
  return backend
    .recordsOf(person)
    .filter((record) => kinds.includes(record.kind) && record.deleted !== true)
    .map((record) => JSON.stringify(opened(record.kind, record.id, record.version, record.envelope)))
    .join("\n");
}

/** Every note, source and body part this storage keeps, has queued or has in a changeset made, opened, as text a word could be found in. */
function inStorage(storage: DurableObjectStorage): string {
  const found: string[] = [];
  const keptBy = [
    ["notes", "note"],
    ["sources", SOURCE_KIND],
    ["source_bodies", BODY_KIND],
  ] as const;
  for (const [table, kind] of keptBy) {
    for (const row of storage.sql.exec(`SELECT record, version, sealed FROM ${table}`)) {
      found.push(JSON.stringify(opened(kind, String(row.record), Number(row.version), new Uint8Array(row.sealed as ArrayBuffer))));
    }
  }
  for (const row of storage.sql.exec("SELECT kind, record, version, envelope FROM outbox WHERE op = 'put'")) {
    if (["note", SOURCE_KIND, BODY_KIND].includes(String(row.kind))) {
      found.push(JSON.stringify(opened(String(row.kind), String(row.record), Number(row.version), new Uint8Array(row.envelope as ArrayBuffer))));
    }
  }
  for (const row of storage.sql.exec("SELECT body FROM outbox_batches")) {
    const body = JSON.parse(new TextDecoder().decode(row.body as ArrayBuffer)) as {
      changes?: { kind: string; id: string; version: number; envelope?: string }[];
    };
    for (const change of body.changes ?? []) {
      if (["note", SOURCE_KIND, BODY_KIND].includes(change.kind) && change.envelope !== undefined) {
        found.push(JSON.stringify(opened(change.kind, change.id, change.version, bytes(change.envelope))));
      }
    }
  }
  return found.join("\n");
}

/** The tables of the storage as text, sealed as they are: where a word would show if anything were in the clear. */
function clearText(storage: DurableObjectStorage): string {
  const values: string[] = [];
  const tables = storage.sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '_cf_%'").toArray() as { name: string }[];
  for (const { name } of tables) {
    for (const row of storage.sql.exec(`SELECT * FROM "${name}"`)) {
      for (const value of Object.values(row)) {
        values.push(value instanceof ArrayBuffer ? new TextDecoder().decode(value) : String(value));
      }
    }
  }
  return values.join("\n");
}

const MARK = "cb-paste-9c41 harbour";
const QUOTE = `${MARK} and the lighthouse`;
/** About 40000 characters: three parts of at most 16000. */
const BODY = Array.from({ length: 500 }, (_, at) => `Line ${at}: ${MARK} number ${at}, and nothing else of note on this line at all.`).join("\n");

/** An import source holding BODY, and a note citing it with a quote. */
async function pasted(world: World): Promise<string> {
  const source = await world.store.sources.sourceFor({ kind: "import", batch: "B-1", from: "chatgpt", recognised: "sure" }, 1000);
  expect(world.store.sources.bodies.keep(source.source, BODY, 1000)).toBe(3);
  await world.store.sources.amend(source.source, { hasBody: true });
  await world.store.notes.add("Ana sails from the harbour", 1100, { outside: false, by: "import", sources: [{ source: source.source, quote: QUOTE }] });
  return source.source;
}

describe("the sealed body of an import", () => {
  it("is kept in parts as records of its own, sealed, with nothing in the clear, and read back whole", async () => {
    const backend = new TestBackend(person);
    await inStartedWorld(backend, async (world) => {
      const source = await pasted(world);
      expect(clearText(world.storage)).not.toContain(MARK);
      expect(inStorage(world.storage)).toContain(MARK);
      expect(world.store.sources.bodies.body(source)).toBe(BODY);
      expect(world.store.sources.bodies.part(source, 2)).toMatchObject({ part: 2, parts: 3 });
      expect(await world.drain()).toEqual(["drained"]);
      const kept = backend.recordsOf(person).filter((record) => record.kind === BODY_KIND && record.deleted !== true);
      expect(kept).toHaveLength(3);
      expect(atBackend(backend, [BODY_KIND])).toContain(MARK);
    });
  });

  it("leaves no word of the paste in the storage, the outbox, a changeset made or the backend once it is deleted, and the facts stay", async () => {
    const backend = new TestBackend(person);
    await inStartedWorld(backend, async (world) => {
      const source = await pasted(world);
      expect(await world.drain()).toEqual(["drained"]);
      // A second body, still waiting in the outbox in a changeset already made: that changeset must not be sent as it was.
      const other = await world.store.sources.sourceFor({ kind: "import", batch: "B-2", from: "claude", recognised: "asked" }, 1200);
      world.store.sources.bodies.keep(other.source, `${MARK} the second paste`, 1200);
      await world.store.sources.amend(other.source, { hasBody: true });
      await world.hold();
      expect(inStorage(world.storage)).toContain("the second paste");
      expect(await world.store.sources.deleteWords(other.source, 1300)).toMatchObject({ outcome: "done" });
      const second = await world.store.sources.deleteWords(source, 2000);
      expect(second).toMatchObject({ outcome: "done", notesChanged: true });
      // Before anything more is sent: no word anywhere in the storage or its queue.
      expect(inStorage(world.storage)).not.toContain(MARK);
      expect(clearText(world.storage)).not.toContain(MARK);
      expect(world.store.sources.bodies.has(source)).toBe(false);
      expect(world.store.sources.bodies.part(source, 1)).toBeUndefined();
      expect(await world.drain()).toEqual(["drained"]);
      expect(atBackend(backend, [BODY_KIND, SOURCE_KIND, "note"])).not.toContain(MARK);
      expect(backend.recordsOf(person).filter((record) => record.kind === BODY_KIND && record.deleted !== true)).toHaveLength(0);
      // The fact stays, without the quote; the source stays, deleted, without a body.
      const notes = await world.store.notes.list({ limit: 10 });
      expect(notes).toHaveLength(1);
      expect(notes[0]?.text).toBe("Ana sails from the harbour");
      expect(notes[0]?.sources?.[0]).not.toHaveProperty("quote");
      expect(await world.store.sources.get(source)).toMatchObject({ state: "deleted", kind: "import" });
      expect(await world.store.sources.get(source)).not.toHaveProperty("hasBody");
    });
  });

  it("is put back whole by a history read from the backend, and a deleted one's parts are never put back and are taken back from the backend", async () => {
    const backend = new TestBackend(person);
    let kept = "";
    let gone = "";
    await inStartedWorld(backend, async (world) => {
      kept = await pasted(world);
      const other = await world.store.sources.sourceFor({ kind: "import", batch: "B-3", from: "chatgpt", recognised: "sure" }, 1500);
      gone = other.source;
      world.store.sources.bodies.keep(gone, `${MARK} to be deleted`, 1500);
      await world.store.sources.amend(gone, { hasBody: true });
      expect(await world.drain()).toEqual(["drained"]);
      // The source's deletion reaches the backend, but the take-back of its body's part is lost with the storage.
      await world.store.sources.deleteWords(gone, 1600);
      world.storage.sql.exec("DELETE FROM outbox WHERE kind = ?", BODY_KIND);
      expect(await world.drain()).toEqual(["drained"]);
      expect(backend.recordsOf(person).filter((record) => record.kind === BODY_KIND && record.deleted !== true)).toHaveLength(4);
    });
    await inWorld(backend, async (world) => {
      const outcome = await new History(world.store, world.keys, world.reach).restore(world.session);
      expect(outcome).toMatchObject({ ok: true });
      expect(world.store.sources.bodies.body(kept)).toBe(BODY);
      expect(world.store.sources.bodies.has(gone)).toBe(false);
      expect(inStorage(world.storage)).not.toContain("to be deleted");
      // What it found of the deleted body goes back from the backend.
      expect(await world.drain()).toEqual(["drained"]);
      expect(atBackend(backend, [BODY_KIND])).not.toContain("to be deleted");
      expect(atBackend(backend, [BODY_KIND])).toContain(MARK);
    });
  });
});
