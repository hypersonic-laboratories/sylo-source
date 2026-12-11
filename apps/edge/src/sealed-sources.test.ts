// The person's sources in the sealed store, in workerd, with a real crypto core and a backend that checks every changeset as the real one does:
// what stays in the clear, what an erasure leaves of a quote (here, at the backend, and after a history is read back), and the backfill.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { BackendClient } from "./backend.ts";
import { History, type RestoreOutcome } from "./history.ts";
import { digestsOf } from "./import-read-ledger.ts";
import { sendOutbox } from "./outbox.ts";
import { unsourceNotes } from "./sealed-legacy.ts";
import { SOURCE_KIND } from "./sealed-sources.ts";
import { SealedStore, SealedStoreLocked } from "./sealed-store.ts";
import { coreSigner } from "./service-key.ts";
import { syloStub } from "./sylo.ts";
import { SyloBackend } from "./sylo-backend.ts";
import { type LiveIntent, SyloKeys } from "./sylo-keys.ts";
import { TEST_BACKEND_URL, TEST_SERVICE_KEY_NAME, TestBackend, TestPerson } from "./test-backend.ts";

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

interface World {
  readonly storage: DurableObjectStorage;
  readonly store: SealedStore;
  readonly keys: SyloKeys;
  readonly session: LiveIntent;
  readonly reach: SyloBackend;
  drain(): Promise<string[]>;
}

/** A store of the person's on a storage of its own, with a session's keys, and the way from its outbox to `backend`. */
async function inWorld(backend: TestBackend, use: (world: World) => Promise<void>): Promise<void> {
  await runInDurableObject(anyStorage(), async (_instance, state) => {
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
    await use({ storage: state.storage, store, keys, session, reach, drain });
  });
}

/** A world whose conversation holds a message, which is what a history read back is found by, and whose outbox is empty. */
async function inStartedWorld(backend: TestBackend, use: (world: World) => Promise<void>): Promise<void> {
  await inWorld(backend, async (world) => {
    await world.store.transcript.admit({ from: "person", text: "Hello", clientMessageId: "c-0" }, 500);
    expect(await world.drain()).toEqual(["drained"]);
    await use(world);
  });
}

/** A storage that starts empty reads back what `backend` kept, as a lost storage does. */
async function readBack(backend: TestBackend, use: (world: World, outcome: RestoreOutcome) => Promise<void>): Promise<void> {
  await inWorld(backend, async (world) => use(world, await new History(world.store, world.keys, world.reach).restore(world.session)));
}

type Payload = Record<string, unknown>;

/** What a record holds once a device of the person's opens it under the address and version it has. */
function opened(kind: string, record: string, version: number, envelope: Uint8Array): Payload {
  return JSON.parse(person.open("core", { use: "record", scope: "core", kind, id: record, version }, envelope)) as Payload;
}

/** Every note and source record the backend holds, opened, as text a word could be found in. */
function atBackend(backend: TestBackend, kinds: readonly string[] = ["note", "source"]): string {
  return backend
    .recordsOf(person)
    .filter((record) => kinds.includes(record.kind) && record.deleted !== true)
    .map((record) => JSON.stringify(opened(record.kind, record.id, record.version, record.envelope)))
    .join("\n");
}

/** Every note and source this storage holds or has queued, opened, as text a word could be found in. */
function inStorage(storage: DurableObjectStorage): string {
  const found: string[] = [];
  for (const table of ["notes", "sources"]) {
    const kind = table === "notes" ? "note" : SOURCE_KIND;
    for (const row of storage.sql.exec(`SELECT record, version, sealed FROM ${table}`)) {
      found.push(JSON.stringify(opened(kind, String(row.record), Number(row.version), new Uint8Array(row.sealed as ArrayBuffer))));
    }
  }
  for (const row of storage.sql.exec("SELECT kind, record, version, envelope FROM outbox WHERE op = 'put' AND kind IN ('note', 'source')")) {
    found.push(JSON.stringify(opened(String(row.kind), String(row.record), Number(row.version), new Uint8Array(row.envelope as ArrayBuffer))));
  }
  for (const row of storage.sql.exec("SELECT body FROM outbox_batches")) {
    const body = JSON.parse(new TextDecoder().decode(row.body as ArrayBuffer)) as {
      changes?: { kind: string; id: string; version: number; envelope?: string }[];
    };
    for (const change of body.changes ?? []) {
      if ((change.kind === "note" || change.kind === "source") && change.envelope !== undefined) {
        found.push(JSON.stringify(opened(change.kind, change.id, change.version, bytes(change.envelope))));
      }
    }
  }
  return found.join("\n");
}

/** The tables and the key-value entries of a storage as text, sealed as they are. */
function clearText(storage: DurableObjectStorage): string {
  const values: string[] = [];
  for (const table of ["notes", "sources", "outbox", "transcript"]) {
    for (const row of storage.sql.exec(`SELECT * FROM ${table}`)) {
      for (const value of Object.values(row)) {
        values.push(value instanceof ArrayBuffer ? new TextDecoder().decode(value) : String(value));
      }
    }
  }
  return values.join("\n");
}

const QUOTE = "cq-erase-91ab harbour";
const TITLE = "ct-title-5d20 contract";

describe("the sealed sources: what is in the clear", () => {
  it("keeps only a source's id, time, version, state and time deleted beside its envelope, and seals the rest", async () => {
    await inWorld(new TestBackend(person), async ({ storage, store }) => {
      await store.notes.add("Cited", 1000, { outside: false, sourceOrigin: { kind: "document", key: "d-1", title: TITLE, mime: "application/pdf" } });
      await store.notes.add("From an import", 1100, { outside: false, by: "import", from: "chatgpt", batch: "batch-1" });
      expect(storage.sql.exec("SELECT * FROM sources").columnNames).toEqual(["id", "at", "record", "sealed", "version", "rev", "state", "deleted_at"]);
      const rows = storage.sql.exec("SELECT * FROM sources").toArray();
      expect(rows).toHaveLength(2);
      const text = rows
        .map((each) =>
          Object.values(each)
            .map((value) => (value instanceof ArrayBuffer ? new TextDecoder().decode(value) : String(value)))
            .join(" "),
        )
        .join("\n");
      for (const word of [TITLE, "application/pdf", "document", "chatgpt", "batch-1"]) {
        expect(text, word).not.toContain(word);
      }
      // Opened, the envelope holds them.
      const document = rows.find(
        (each) => String(opened(SOURCE_KIND, String(each.record), Number(each.version), new Uint8Array(each.sealed as ArrayBuffer)).kind) === "document",
      );
      expect(document).toBeDefined();
      expect(opened(SOURCE_KIND, String(document?.record), Number(document?.version), new Uint8Array(document?.sealed as ArrayBuffer))).toMatchObject({
        title: TITLE,
        mime: "application/pdf",
      });
    });
  });
});

describe("the sealed sources: what an import has read", () => {
  it("G4: keeps the digests only inside their envelopes, never in the outbox or at the backend, and opens them only with the keys", async () => {
    const backend = new TestBackend(person);
    await inStartedWorld(backend, async ({ storage, store, drain }) => {
      const marker = "cq-read-77ce zebra";
      const source = (await store.sources.sourceFor({ kind: "import", batch: "read-1", from: "chatgpt" }, 1000)).source;
      const digests = await digestsOf([
        { at: 1000, t: `I enjoy ${marker}.` },
        { at: 1001, t: "I enjoy tea." },
      ]);
      store.sources.read.add(source, 4, digests);
      store.sources.read.keep(source, [{ start: 0, count: 2 }]);
      expect(await drain()).toEqual(["drained"]);
      const [hex, url] = [[...digests].map((byte) => byte.toString(16).padStart(2, "0")).join(""), encodeBase64url(digests)];
      // In the clear: the source's id and the row's number, nothing else; the line numbers skipped, as numbers.
      expect(storage.sql.exec("SELECT * FROM import_read").columnNames).toEqual(["source", "seq", "sealed"]);
      expect(storage.sql.exec("SELECT * FROM import_known").columnNames).toEqual(["source", "start", "count"]);
      const [row] = storage.sql.exec("SELECT source, seq, sealed FROM import_read").toArray();
      const sealed = new Uint8Array(row?.sealed as ArrayBuffer);
      const clear = new TextDecoder("latin1").decode(sealed);
      for (const word of [marker, hex, url, "enjoy"]) {
        expect(clear, word).not.toContain(word);
      }
      expect(indexOfBytes(sealed, digests.subarray(0, 16))).toBe(-1);
      // Opened with the keys, it holds them.
      expect(opened("import-read", `${source}.4`, 1, sealed)).toMatchObject({ source, seq: 4, d: url });
      // Never queued, sent or held at the backend, and not in anything the outbox made.
      expect(storage.sql.exec("SELECT count(*) AS n FROM outbox WHERE kind = 'import-read'").one().n).toBe(0);
      expect(backend.recordsOf(person).filter((record) => record.kind === "import-read")).toEqual([]);
      const sent = [...storage.sql.exec("SELECT envelope FROM outbox"), ...storage.sql.exec("SELECT body AS envelope FROM outbox_batches")].map(
        (each) => new Uint8Array(each.envelope as ArrayBuffer),
      );
      for (const held of sent) {
        expect(indexOfBytes(held, digests.subarray(0, 16))).toBe(-1);
      }
      // Without the keys it opens nothing and keeps nothing.
      const locked = new SyloKeys(cryptoModule, "local", person.account, storage);
      await locked.loadChain(async () => person.heads);
      const shut = new SealedStore(storage, locked);
      expect(() => shut.sources.read.known("someone-else", digests)).toThrow(SealedStoreLocked);
      expect(() => shut.sources.read.add(source, 9, digests)).toThrow(SealedStoreLocked);
    });
  });
});

function indexOfBytes(haystack: Uint8Array, needle: Uint8Array): number {
  outer: for (let at = 0; at + needle.length <= haystack.length; at += 1) {
    for (let each = 0; each < needle.length; each += 1) {
      if (haystack[at + each] !== needle[each]) {
        continue outer;
      }
    }
    return at;
  }
  return -1;
}

describe("the sealed sources: erasing a side thread", () => {
  /** A side thread whose message the person's words are in, and a note that quotes them; the backend holds both. */
  async function quoted(world: World): Promise<number> {
    const side = await world.store.transcript.admit({ from: "person", text: `Remember ${QUOTE}`, clientMessageId: "c-side", thread: "side-1" }, 1000);
    await world.store.notes.add("Ana sails from the harbour", 1100, { outside: false, seq: side.message.seq, quote: QUOTE });
    await world.store.notes.add("Ana likes tea", 1200, { outside: false, by: "you" });
    expect(await world.drain()).toEqual(["drained"]);
    return side.message.seq;
  }

  it("leaves no word of the quote in the storage, the outbox or the backend, and the facts stay", async () => {
    const backend = new TestBackend(person);
    await inStartedWorld(backend, async (world) => {
      await quoted(world);
      expect(inStorage(world.storage)).toContain(QUOTE);
      expect(atBackend(backend)).toContain(QUOTE);
      const erased = await world.store.transcript.erase("side-1", 2000);
      expect(erased.sources).toHaveLength(1);
      expect(erased.notesChanged).toBe(true);
      // Before anything is sent: the storage and the outbox hold none of it.
      expect(inStorage(world.storage)).not.toContain(QUOTE);
      expect(await world.drain()).toEqual(["drained"]);
      expect(atBackend(backend)).not.toContain(QUOTE);
      expect(await world.store.notes.count()).toBe(2);
      const deleted = backend.recordsOf(person).filter((record) => record.kind === SOURCE_KIND && record.version === 2);
      expect(deleted).toHaveLength(1);
      expect(opened(SOURCE_KIND, deleted[0]?.id ?? "", 2, deleted[0]?.envelope ?? new Uint8Array())).toMatchObject({ state: "deleted", deletedAt: 2000 });
    });
  });

  it("does not bring the quote back when a history is read back, even from a backend that still holds it", async () => {
    const backend = new TestBackend(person);
    await inStartedWorld(backend, async (world) => {
      await quoted(world);
      await world.store.transcript.erase("side-1", 2000);
      // The changes of the notes and sources were lost with the storage; the erasure itself reached the backend.
      world.storage.sql.exec("DELETE FROM outbox WHERE kind IN ('note', 'source')");
      world.storage.sql.exec("DELETE FROM outbox_batches");
      expect(await world.drain()).toEqual(["drained"]);
      expect(atBackend(backend)).toContain(QUOTE);
    });
    await readBack(backend, async (world, outcome) => {
      expect(outcome).toMatchObject({ ok: true, notes: 2 });
      expect(inStorage(world.storage)).not.toContain(QUOTE);
      const notes = await world.store.notes.list({ limit: 10 });
      expect(JSON.stringify(notes)).not.toContain(QUOTE);
      const harbour = notes.find((note) => note.text.startsWith("Ana sails"));
      expect(harbour?.sources).toHaveLength(1);
      expect(harbour?.sources?.[0]).not.toHaveProperty("quote");
      expect(await world.store.sources.get(harbour?.sources?.[0]?.source ?? "")).toMatchObject({ state: "deleted", kind: "message" });
      // What it repaired reaches the backend, so the quote is gone from there too.
      expect(await world.drain()).toEqual(["drained"]);
      expect(atBackend(backend)).not.toContain(QUOTE);
    });
  });
});

describe("the sealed sources: one nothing cites any more", () => {
  it("is deleted at the backend as well, record and words, when the last note citing it is gone past its put-back", async () => {
    const backend = new TestBackend(person);
    await inStartedWorld(backend, async (world) => {
      const { store, storage } = world;
      await store.notes.add("Ana moved", 1000, { outside: false });
      const entry = await store.notes.add("Gate code is 4417", 1100, { outside: false, by: "you", sensitive: true });
      await world.drain();
      expect(backend.recordsOf(person).filter((record) => record.kind === SOURCE_KIND && record.deleted !== true)).toHaveLength(2);
      await store.notes.remove({ ids: [entry.id] }, 2000);
      // What is left of the note for its put-back is sealed: the mark is in it, and no clear column says it.
      const left = storage.sql.exec("SELECT * FROM notes WHERE id = ?", entry.id).one();
      expect(Object.keys(left)).not.toContain("sensitive");
      expect(opened("note", String(left.record), Number(left.version), new Uint8Array(left.sealed as ArrayBuffer))).toMatchObject({
        sensitive: true,
        refs: [entry.sources?.[0]?.source],
      });
      await world.drain();
      await store.notes.add("Later", 2000 + 10 * 60_000 + 1, { outside: false });
      expect(await world.drain()).toEqual(["drained"]);
      const held = backend.recordsOf(person).filter((record) => record.kind === SOURCE_KIND);
      expect(held.filter((record) => record.deleted !== true)).toHaveLength(1);
      expect(held.filter((record) => record.deleted === true)).toHaveLength(1);
      expect(await store.sources.count()).toBe(1);
    });
  });
});

describe("the sealed sources: a history read back", () => {
  it("brings back the sources, the refs with their quotes, the weights and the sensitivity of the notes", async () => {
    const backend = new TestBackend(person);
    let before: readonly unknown[] = [];
    let sources: readonly unknown[] = [];
    await inStartedWorld(backend, async ({ store, drain }) => {
      const main = await store.transcript.admit({ from: "person", text: `Remember ${QUOTE}`, clientMessageId: "c-main" }, 1000);
      await store.notes.add("Ana sails from the harbour", 1100, { outside: false, seq: main.message.seq, quote: QUOTE, importance: 0.8, confidence: 0.9 });
      await store.notes.add("Dentist is Dr Lind", 1200, { outside: false, by: "you", topic: "Health" });
      await store.notes.importLines("batch-1", "chatgpt", ["Vegetarian"], 1300);
      await drain();
      before = await store.notes.list({ limit: 10 });
      sources = await store.sources.list({ limit: 10 });
    });
    expect(before).toHaveLength(3);
    await readBack(backend, async (world, outcome) => {
      expect(outcome).toMatchObject({ ok: true, notes: 3 });
      expect(await world.store.notes.list({ limit: 10 })).toEqual(before);
      expect(await world.store.sources.list({ limit: 10 })).toEqual(sources);
      expect(await world.store.sources.count()).toBe(sources.length);
      expect(world.store.outbox.size()).toBe(0);
    });
  });

  it("gives the notes the backend holds from before sources theirs, and sends what it made", async () => {
    const backend = new TestBackend(person);
    await inStartedWorld(backend, async (world) => {
      await world.store.notes.add("Ana moved to Lisbon", 1000, { outside: false });
      await world.store.notes.add("Gate code is 4417", 1100, { outside: false, by: "you" });
      unsourceNotes(world.storage, world.keys);
      expect(await world.drain()).toEqual(["drained"]);
      expect(atBackend(backend, ["source"])).toBe("");
      expect(atBackend(backend, ["note"])).not.toContain("sources");
    });
    await readBack(backend, async (world, outcome) => {
      expect(outcome).toMatchObject({ ok: true, notes: 2 });
      const notes = await world.store.notes.list({ limit: 10 });
      expect(notes.map((note) => note.sources?.length)).toEqual([1, 1]);
      expect(notes.map((note) => [note.importance, note.confidence])).toEqual([
        [0.5, 1],
        [0.5, 0.7],
      ]);
      expect(await world.store.sources.count()).toBe(2);
      expect(await world.drain()).toEqual(["drained"]);
      expect(atBackend(backend, ["source"]).split("\n")).toHaveLength(2);
      expect(atBackend(backend, ["note"])).toContain("sources");
      // And again, nothing more is made.
      expect(await world.store.sources.backfill(Date.now())).toEqual({ notes: 0, sources: 0 });
    });
  });
});

describe("the sealed sources: the first wake with keys", () => {
  it("gives the notes written before sources theirs once, and again only after a history is read back", async () => {
    await inWorld(new TestBackend(person), async ({ storage, store, keys }) => {
      await store.notes.add("Ana moved to Lisbon", 1000, { outside: false });
      await store.notes.add("Gate code is 4417", 1100, { outside: false, by: "you" });
      unsourceNotes(storage, keys);
      const woken = new SealedStore(storage, keys);
      expect(await woken.sources.count()).toBe(0);
      woken.sealWaiting();
      expect(await woken.sources.count()).toBe(2);
      expect((await woken.notes.list({ limit: 10 })).every((note) => note.sources?.length === 1)).toBe(true);
      // The marker keeps a second wake from opening a note.
      const size = woken.outbox.size();
      woken.sealWaiting();
      expect(woken.outbox.size()).toBe(size);
    });
  });
});

describe("the sealed pages: the person's importance", () => {
  it("is sealed with the page, comes back with it, and is not in the clear", async () => {
    const backend = new TestBackend(person);
    const ana = { name: "Ana Lima", kind: "person" } as const;
    let id = "";
    await inStartedWorld(backend, async ({ store, drain, storage }) => {
      await store.notes.add("Ana is a product designer", 1000, { outside: false, about: [ana], importance: 0.8 });
      const written = await store.pages.write({ subject: ana }, "Ana is a product designer.[^n1]", 0, { outside: false, by: "sylo" }, 2000);
      id = written.outcome === "done" ? written.page.id : "";
      expect(await store.pages.setImportance(id, 1, 30)).toMatchObject({ outcome: "done", page: { importance: 30, importanceBy: "you", version: 2 } });
      await drain();
      expect(clearText(storage)).not.toContain("importanceBy");
      expect(atBackend(backend, ["page"])).toContain("importanceBy");
    });
    await readBack(backend, async ({ store }) => {
      expect(await store.pages.get({ id })).toMatchObject({ importance: 30, importanceBy: "you", version: 2 });
    });
  });
});
