// Open budgets: the sealed store's hot paths held to how many records they open, at the sizes a person reaches (2,000 notes, the most a
// store keeps). Each open is a decrypt, about 150 µs of a Durable Object's CPU with the real crypto core, so a path that opens every note
// costs a third of a second, and one that does so per line of an import runs past a call's limit. A test here fails when a change brings a
// scan back. The sealer counts opens (`CountingSealer`); the storage is a Sylo object's own SQLite, in workerd.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { Activation } from "@sylo/crypto";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { importChunks } from "@sylo/loop/extract";
import { pagePayload } from "@sylo/loop/page-gate";
import type { ExternalRuns } from "@sylo/loop/runs";
import { MAX_PAGES, NOTES_BASE, type Note, type NoteStore, type NoteSubject, type Page } from "@sylo/loop/store";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { LEGACY_SOURCE } from "@sylo/protocol/client/work-source";
import { describe, expect, it, vi } from "vitest";
import { ImportReading } from "./import-read.ts";
import type { LabelModel } from "./note-labels.ts";
import { type AnnouncingNotes, NotesDesk } from "./notes.ts";
import { type RestoredNote, SealedStore } from "./sealed-store.ts";
import { SourcesDesk } from "./sources.ts";
import { SweepDesk } from "./sweep-desk.ts";
import { syloStub } from "./sylo.ts";
import { SyloKeys } from "./sylo-keys.ts";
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

const person = new TestPerson();

/** Real keys for `person`'s account on `storage`, a dev device's session opened. */
async function keysFor(storage: DurableObjectStorage): Promise<SyloKeys> {
  const keys = new SyloKeys(cryptoModule, "local", person.account, storage);
  const frame = person.session(keys.activationKey);
  const opened = await keys.openSession(bytes(frame.intent), bytes(frame.sealedKeys), async () => person.heads);
  if (!opened.ok) {
    throw new Error(`the session was refused: ${opened.code}`);
  }
  return keys;
}

const STORE = "budgetstore00001";
const T0 = 1_800_000_000_000;

/** The subject the `n`th seeded note names, if any: a person for one in three, 500 people in all, so most names are shared by a few notes. */
function seededSubject(n: number): NoteSubject | undefined {
  return n % 3 === 0 ? { name: `Person ${n % 500}`, kind: "person" } : undefined;
}

/**
 * `count` notes read back into the store as a history would bring them, sealed by `sealer`: ids 1 to `count`, every third naming a person.
 * Fast, so a test reaches 2,000 notes without paying for 2,000 writes.
 */
function seed(store: SealedStore, sealer: CountingSealer, count: number, sensitive: (n: number) => boolean = () => false): void {
  const encoder = new TextEncoder();
  const notes: RestoredNote[] = [];
  for (let n = 1; n <= count; n++) {
    const about = seededSubject(n);
    const record = `${STORE}-n${n}`;
    const payload = {
      v: 2,
      store: STORE,
      id: n,
      at: T0 + n,
      by: "sylo",
      text: `Seeded fact number ${n} about something the person said`,
      ...(about === undefined ? {} : { about: [about] }),
      ...(sensitive(n) ? { sensitive: true } : {}),
      rev: 1,
    };
    const envelope = sealer.seal({ use: "record", scope: "core", kind: "note", id: record, version: 1 }, encoder.encode(JSON.stringify(payload)));
    notes.push({ id: n, at: T0 + n, record, version: 1, rev: 1, envelope });
  }
  store.restore(STORE, [], notes, [], undefined, count);
}

/** A store of `count` notes on a storage of its own, with a sealer that counts opens. */
async function withNotes(count: number, use: (store: SealedStore, sealer: CountingSealer, storage: DurableObjectStorage) => Promise<void>): Promise<void> {
  await runInDurableObject(anyStorage(), async (_instance, state) => {
    const sealer = new CountingSealer();
    const store = new SealedStore(state.storage, sealer);
    seed(store, sealer, count);
    await use(store, sealer, state.storage);
  });
}

const BUDGET_MS = 120_000;

describe("open budgets at 2,000 notes", { timeout: BUDGET_MS }, () => {
  it("a note written with a subject opens a few records, once the subjects are held", async () => {
    await withNotes(NOTES_BASE - 100, async (store, sealer) => {
      const notes = store.notes;
      // The first write after a read-back reads what the notes name once.
      const first = await sealer.countedAsync(() =>
        notes.add("Ana's birthday is in May", T0 + 10_000, { outside: false, about: [{ name: "Ana", kind: "person" }] }),
      );
      expect(first).toBeLessThanOrEqual(NOTES_BASE);
      const adds: number[] = [];
      for (let n = 0; n < 50; n++) {
        adds.push(
          await sealer.countedAsync(() =>
            notes.add(`Fact ${n} about person ${n}`, T0 + 20_000 + n, { outside: false, about: [{ name: `person ${n}`, kind: "person" }] }),
          ),
        );
      }
      expect(Math.max(...adds)).toBeLessThanOrEqual(2);
      // Held to the spelling and kind the kept notes have: the seeded "Person 3" is a person.
      const kept = await notes.add("Likes tea", T0 + 30_000, { outside: false, about: [{ name: "PERSON 3", kind: "place" }] });
      expect(kept.about).toEqual([{ name: "Person 3", kind: "person" }]);
    });
  });

  it("an edit that files a note under a subject opens a few records", async () => {
    await withNotes(NOTES_BASE, async (store, sealer) => {
      const notes = store.notes;
      await notes.subjects();
      const edits: number[] = [];
      for (let id = 1; id <= 40; id++) {
        const listed = (await notes.list({ limit: 1, before: id + 1 }))[0] as Note;
        edits.push(
          await sealer.countedAsync(() => notes.edit(id, listed.version, { about: [{ name: `Filed ${id}`, kind: "concept" }] }, T0 + 40_000 + id, "sylo")),
        );
      }
      expect(Math.max(...edits)).toBeLessThanOrEqual(3);
      expect(await sealer.countedAsync(() => notes.subjects())).toBe(0);
    });
  });

  it("a put-back that names a subject opens a few records", async () => {
    await withNotes(NOTES_BASE - 1, async (store, sealer) => {
      const notes = store.notes;
      const note = await notes.add("Moved to Lisbon", T0 + 50_000, { outside: false, about: [{ name: "Lisbon", kind: "place" }] });
      await notes.remove({ ids: [note.id] }, T0 + 50_001);
      const restored = await sealer.countedAsync(async () =>
        expect(await notes.restore(note.id, { text: "Moved to Lisbon", about: [{ name: "lisbon", kind: "place" }] }, T0 + 50_002)).toMatchObject({
          outcome: "done",
          note: { about: [{ name: "lisbon", kind: "place" }] },
        }),
      );
      expect(restored).toBeLessThanOrEqual(3);
    });
  });
});

/** The notes whose words hold `phrase` whole: what a search once found, which now reads a query's words apart. */
async function holding(store: SealedStore, phrase: string): Promise<readonly Note[]> {
  return (await store.notes.list({ limit: NOTES_BASE })).filter((note) => note.text.includes(phrase));
}

describe("the notes as a turn reads them", { timeout: BUDGET_MS }, () => {
  it("stop at the limit: a page of the list opens what it shows, a search and the subjects read every note once, at 2,000 notes", async () => {
    await withNotes(NOTES_BASE, async (store, sealer, storage) => {
      const desk = new NotesDesk({
        storage,
        notes: store.notes,
        keeping: async () => ({ state: "default" }),
        now: () => T0,
        ready: () => true,
        broadcast: () => undefined,
        sendTo: () => undefined,
        rekey: () => undefined,
        serialize: (task) => task(),
        changed: () => undefined,
        failed: (error) => {
          throw error;
        },
      });
      const turn = desk.announcing({ source: () => LEGACY_SOURCE, outside: () => false, cause: "turn", thread: () => undefined, seq: () => 1 });
      // A search ranks every note, not the newest, so the first reads each once; what is held of them then ranks the next without opening, and
      // only the notes it answers with are opened.
      const found = await sealer.countedAsync(async () => expect(await turn.search("fact number 19", 5)).toHaveLength(5));
      expect(found).toBeLessThanOrEqual(NOTES_BASE + 5);
      expect(await sealer.countedAsync(async () => expect(await turn.search("fact number 19", 5)).toHaveLength(5))).toBeLessThanOrEqual(5);
      const listed = await sealer.countedAsync(async () => expect(await turn.list({ limit: 20 })).toHaveLength(20));
      expect(listed).toBeLessThanOrEqual(20);
      // The subjects are worked out from what is held of each note: every note read once, then none.
      expect(await sealer.countedAsync(() => turn.subjects())).toBeLessThanOrEqual(NOTES_BASE);
      expect(await sealer.countedAsync(() => turn.subjects())).toBe(0);
    });
  });
});

describe("the notes a turn doesn't read", { timeout: BUDGET_MS }, () => {
  it("are left out by a store that holds nothing of them yet, as by one that holds every note", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const sealer = new CountingSealer();
      const store = new SealedStore(state.storage, sealer);
      // Read back as after a restart: nothing held. Every fifth is sensitive, so 15 and 30 name a subject only a sensitive note names.
      seed(store, sealer, 30, (n) => n % 5 === 0);
      const ids = (notes: readonly Note[]) => notes.map((note) => note.id);
      const open = Array.from({ length: 30 }, (_, at) => 30 - at).filter((n) => n % 5 !== 0);
      for (const held of [false, true]) {
        expect(store.holdsNotes()).toBe(held);
        expect(ids(await store.notes.search("seeded fact", 100, { leaveOutSensitive: true }))).toEqual(open);
        expect(ids(await store.notes.list({ limit: 100, leaveOutSensitive: true }))).toEqual(open);
        expect(ids(await store.notes.list({ limit: 3, offset: 2, leaveOutSensitive: true }))).toEqual([27, 26, 24]);
        const named = (await store.notes.subjects()).map((subject) => subject.name);
        expect(named).not.toContain("Person 15");
        expect(named).not.toContain("Person 30");
        expect(named).toContain("Person 3");
      }
      // A note another store made open is shown again: what was held of it is passed over only while it stands for the envelope.
      const other = new SealedStore(state.storage, sealer);
      expect((await other.notes.edit(10, 1, { sensitive: false }, T0 + 90_000, "you")).outcome).toBe("done");
      expect(ids(await store.notes.search("seeded fact", 100, { leaveOutSensitive: true }))).toContain(10);
    });
  });
});

describe("the sweep at a turn's end", { timeout: BUDGET_MS }, () => {
  it("opens the waiting thread's few messages, not every message since an idle side thread's old checkpoint", async () => {
    await withNotes(10, async (store, sealer, storage) => {
      const { transcript } = store;
      // A side thread swept long ago, then 1,500 messages of the main thread, all swept, then one new message of the person's.
      await transcript.admit({ from: "person", text: "Planning the trip", clientMessageId: "c-0", thread: "side-1" }, T0);
      for (let n = 1; n <= 750; n++) {
        await transcript.admit({ from: "person", text: `Message ${n}`, clientMessageId: `c-${n}` }, T0 + n);
        await transcript.commit({ from: "sylo", text: `Reply ${n}`, messageId: `m-${n}` }, T0 + n);
      }
      const swept = await transcript.latestSeq();
      await store.checkpoints.put("sweep", new TextEncoder().encode(JSON.stringify({ main: swept, threads: { "side-1": 1 } })));
      await transcript.admit({ from: "person", text: "My favourite beer is Guinness", clientMessageId: "c-new" }, T0 + 2000);
      const work: Promise<unknown>[] = [];
      const failures: unknown[] = [];
      const desk = new SweepDesk({
        storage,
        checkpoints: store.checkpoints,
        transcript,
        sources: store.sources,
        notes: store.notes,
        // A bare store's step: its told add is its own add, as the desk's writes the note and nothing more.
        step: (_thread, task) =>
          task({
            add: (...given) => store.notes.add(...given),
            edit: (...given) => store.notes.edit(...given),
            addTold: (...given) => store.notes.add(...given),
          }),
        serialize: (task) => task(),
        keeping: async () => ({ state: "default" }),
        marker: () => "store",
        stamp: () => "stamp",
        // A batch of 20 waiting starts a sweep at once; one waiting doesn't, so no call is made.
        model: () => async () => {
          throw new Error("no call is made for one message");
        },
        ready: () => true,
        turning: () => false,
        personName: () => undefined,
        wakeAt: () => undefined,
        keepAlive: (each) => work.push(each),
        failed: (error) => failures.push(error),
        now: () => T0 + 3000,
      });
      const opened = await sealer.countedAsync(async () => {
        desk.turnEnded();
        await Promise.all(work);
      });
      expect(failures).toEqual([]);
      // The checkpoint, the message before the new one, and the new one.
      expect(opened).toBeLessThanOrEqual(3);
    });
  });
});

describe("a listing of the pages", { timeout: BUDGET_MS }, () => {
  it("weighs each note it cites once, from what is held of it, at 500 pages and 2,000 notes", async () => {
    await withNotes(NOTES_BASE, async (store, sealer) => {
      const encoder = new TextEncoder();
      store.restorePages(
        Array.from({ length: 500 }, (_, k) => {
          const id = `page${String(k).padStart(4, "0")}`;
          // Each cites the seeded notes about its person, cited twice.
          const cited = [k, k + 500, k + 1000, k + 1500].find((n) => n > 0 && n % 3 === 0) as number;
          const page: Page = {
            id,
            address: `person/person-${k}`,
            title: `Person ${k}`,
            article: `Person ${k} likes things.[^n${cited}] They like more things.[^n${cited}] And more.[^n${cited}]`,
            version: 1,
            by: "sylo",
            at: T0 + 100_000 + k,
            pins: [],
            conflicts: 0,
          };
          const record = `${STORE}-p${id}`;
          const envelope = sealer.seal(
            { use: "record", scope: "core", kind: "page", id: record, version: 1 },
            encoder.encode(JSON.stringify(pagePayload(STORE, page))),
          );
          return { id, at: page.at, record, version: 1, rev: 1, envelope };
        }),
      );
      // The pages themselves, and each note they cite once: not one open per citation.
      const cold = await sealer.countedAsync(async () => expect(await store.pages.list({ limit: MAX_PAGES })).toHaveLength(500));
      expect(cold).toBeLessThanOrEqual(500 + 500);
      // Once the notes are held, only the pages.
      const warm = await sealer.countedAsync(() => store.pages.list({ limit: MAX_PAGES }));
      expect(warm).toBe(500);
    });
  });
});

describe("a paste's lines", { timeout: BUDGET_MS }, () => {
  it("open no note per batch once the notes are held, at 900 notes and 1,000 lines", async () => {
    await withNotes(900, async (store, sealer) => {
      const perBatch: number[] = [];
      for (let batch = 0; batch < 20; batch++) {
        const lines = Array.from({ length: 50 }, (_, n) => `Imported fact number ${batch * 50 + n} about something`);
        perBatch.push(
          await sealer.countedAsync(async () =>
            expect(await store.notes.importLines(`batch-${batch}`, "paste", lines, T0 + 80_000 + batch)).toMatchObject({ outcome: "done", same: 0 }),
          ),
        );
      }
      expect(perBatch[0]).toBeLessThanOrEqual(900);
      expect(Math.max(...perBatch.slice(1))).toBe(0);
      // Compared with every note kept, the seeded and the imported, as before.
      const again = await store.notes.importLines(
        "batch-again",
        "paste",
        ["  seeded FACT number 7 about something the person said ", "Imported fact number 12 about something", "A new line"],
        T0 + 90_000,
      );
      expect(again).toMatchObject({ outcome: "done", same: 2 });
    });
  });
});

describe("the subjects held in memory", { timeout: BUDGET_MS }, () => {
  it("stay exact when a write is rolled back with its transaction", async () => {
    await withNotes(30, async (store, _sealer, storage) => {
      await store.notes.subjects();
      expect(() =>
        storage.transactionSync(() => {
          void store.notes.add("Ana Lima is a dentist", T0 + 60_000, { outside: false, about: [{ name: "Ana Lima", kind: "person" }] });
          throw new Error("rolled back");
        }),
      ).toThrow("rolled back");
      // The rolled-back note never named her: a new one spells her its own way.
      const note = await store.notes.add("ANA LIMA called", T0 + 60_001, { outside: false, about: [{ name: "ANA LIMA", kind: "org" }] });
      expect(note.about).toEqual([{ name: "ANA LIMA", kind: "org" }]);
      expect((await store.notes.subjects()).find((subject) => subject.name.toLowerCase() === "ana lima")).toEqual({
        name: "ANA LIMA",
        kind: "org",
        notes: 1,
      });
    });
  });

  it("follow a change another store made to the same storage", async () => {
    await withNotes(30, async (store, sealer, storage) => {
      await store.notes.add("Ana is my sister", T0 + 70_000, { outside: false, about: [{ name: "Ana", kind: "person" }] });
      expect((await store.notes.subjects()).some((subject) => subject.name === "Ana")).toBe(true);
      // Another store on the same storage, as after a restart, removes the only note that names her.
      const other = new SealedStore(storage, sealer);
      const named = (await other.notes.search("Ana is my sister", 1))[0] as Note;
      await other.notes.remove({ ids: [named.id] }, T0 + 70_001);
      expect((await store.notes.subjects()).some((subject) => subject.name === "Ana")).toBe(false);
      const again = await store.notes.add("ANA moved", T0 + 70_002, { outside: false, about: [{ name: "ANA", kind: "place" }] });
      expect(again.about).toEqual([{ name: "ANA", kind: "place" }]);
    });
  });

  it("answer what a note is now, never what was held of it, once another store made it sensitive and renamed its subject", async () => {
    await withNotes(30, async (store, sealer, storage) => {
      // What the page gate reads of a cited note: whether it is sensitive decides whether your Sylo may cite it.
      const live = (id: number) => (store.notes as unknown as { live(id: number): Pick<Note, "about" | "sensitive"> | undefined }).live(id);
      expect(live(3)).toEqual({ by: "sylo", about: [{ name: "Person 3", kind: "person" }] });
      expect((await store.notes.subjects()).some((subject) => subject.name === "Person 3")).toBe(true);
      const other = new SealedStore(storage, sealer);
      const edit = await other.notes.edit(3, 1, { sensitive: true, about: [{ name: "Rui", kind: "person" }] }, T0 + 90_000, "you");
      expect(edit.outcome).toBe("done");
      // Each read asked of what this store still holds from before the change: the subjects, then the note itself.
      const named = (await store.notes.subjects()).map((subject) => subject.name);
      expect(named).not.toContain("Person 3");
      expect(named).not.toContain("Rui");
      const again = await other.notes.edit(3, 2, { about: [{ name: "Rui Costa", kind: "person" }] }, T0 + 90_001, "you");
      expect(again.outcome).toBe("done");
      expect(live(3)).toMatchObject({ sensitive: true, about: [{ name: "Rui Costa", kind: "person" }] });
    });
  });

  it("are dropped when the keys go, and read again when they come back", async () => {
    await withNotes(30, async (store, sealer) => {
      await store.notes.subjects();
      expect(store.holdsNotes()).toBe(true);
      sealer.lock();
      expect(store.holdsNotes()).toBe(false);
      await expect(store.notes.subjects()).rejects.toThrow("your Sylo holds no keys");
      sealer.unlock();
      expect(await sealer.countedAsync(() => store.notes.subjects())).toBe(30);
      expect(await sealer.countedAsync(() => store.notes.subjects())).toBe(0);
    });
  });

  it("are dropped when a session's real keys go, by the idle tail or every key at once", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const keys = await keysFor(state.storage);
      const store = new SealedStore(state.storage, keys);
      await store.notes.add("Ana is my sister", T0, { outside: false, about: [{ name: "Ana", kind: "person" }] });
      expect(store.holdsNotes()).toBe(true);
      keys.dropSessions();
      expect(store.holdsNotes()).toBe(false);
      const again = await keysFor(state.storage);
      const reopened = new SealedStore(state.storage, again);
      expect(await reopened.notes.subjects()).toEqual([{ name: "Ana", kind: "person", notes: 1 }]);
      expect(reopened.holdsNotes()).toBe(true);
      again.dropKeys();
      expect(reopened.holdsNotes()).toBe(false);
    });
  });

  it("are dropped when a history is read back", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const sealer = new CountingSealer();
      const store = new SealedStore(state.storage, sealer);
      expect(await store.notes.subjects()).toEqual([]);
      seed(store, sealer, 30);
      expect(store.holdsNotes()).toBe(false);
      expect((await store.notes.subjects()).length).toBe(10);
      // Held, then the notes lost and read back again: none of what was held is kept.
      expect(store.holdsNotes()).toBe(true);
      state.storage.sql.exec("DELETE FROM notes");
      seed(store, sealer, 30);
      expect(store.holdsNotes()).toBe(false);
      expect((await store.notes.subjects()).length).toBe(10);
    });
  });

  it("are dropped by every way keys go: a cancel, a removed device, a release dropped, the instance wiped", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const owner = new TestPerson();
      const joined = owner.join();
      const keys = new SyloKeys(cryptoModule, "local", owner.account, state.storage);
      const store = new SealedStore(state.storage, keys);
      const open = async (device = owner.device) => {
        const frame = owner.session(keys.activationKey, { device });
        const opened = await keys.openSession(bytes(frame.intent), bytes(frame.sealedKeys), async () => owner.heads);
        if (!opened.ok) {
          throw new Error(`the session was refused: ${opened.code}`);
        }
        if ((await store.notes.count()) === 0) {
          await store.notes.add("Ana is my sister", T0, { outside: false, about: [{ name: "Ana", kind: "person" }] });
        }
        expect(await store.notes.subjects()).toEqual([{ name: "Ana", kind: "person", notes: 1 }]);
        expect(store.holdsNotes()).toBe(true);
        return { frame, live: opened.intent };
      };
      // A cancel naming the session intent.
      const { frame } = await open();
      expect(keys.takeCancel(owner.cancel({ intent: frame.id })).ok).toBe(true);
      expect(store.holdsNotes()).toBe(false);
      // A removed device's sessions.
      await open(joined);
      expect(keys.dropSignedBy([encodeBase64url(joined.deviceEntry().id as Uint8Array)])).toBe(true);
      expect(store.holdsNotes()).toBe(false);
      // A release's keys dropped as its run ends.
      const { live } = await open();
      keys.dropRelease(live);
      expect(store.holdsNotes()).toBe(false);
      // The instance wiped.
      await open();
      keys.destroy();
      expect(store.holdsNotes()).toBe(false);
    });
  });

  it("are dropped when the chain's new head leaves a device out and its keys are forgotten, and are never answered without them", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const owner = new TestPerson();
      const joined = owner.join();
      const keys = new SyloKeys(cryptoModule, "local", owner.account, state.storage);
      const frame = owner.session(keys.activationKey, { device: joined });
      expect((await keys.openSession(bytes(frame.intent), bytes(frame.sealedKeys), async () => owner.heads)).ok).toBe(true);
      const store = new SealedStore(state.storage, keys);
      await store.notes.add("Ana is my sister", T0, { outside: false, about: [{ name: "Ana", kind: "person" }] });
      expect(store.holdsNotes()).toBe(true);
      // The head that removes the device is pinned, and the next tick forgets the keys only it gave: the intent itself hasn't expired.
      expect(await keys.takeHead(owner.remove(joined), async () => [])).toBe("taken");
      keys.forgetExpired();
      expect(keys.heldScopes()).toEqual([]);
      expect(store.holdsNotes()).toBe(false);
      await expect(store.notes.subjects()).rejects.toThrow();
    });
  });

  it("are never answered once the session has expired, before anything forgets it", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      let now = Date.now();
      const keys = new SyloKeys(cryptoModule, "local", person.account, state.storage, () => now);
      const frame = person.session(keys.activationKey);
      expect((await keys.openSession(bytes(frame.intent), bytes(frame.sealedKeys), async () => person.heads)).ok).toBe(true);
      const store = new SealedStore(state.storage, keys);
      const note = await store.notes.add("Ana is my sister", T0, { outside: false, about: [{ name: "Ana", kind: "person" }] });
      expect(store.holdsNotes()).toBe(true);
      now += 2 * 60 * 60_000;
      expect(keys.unlocked).toBe(false);
      // Each read that could answer from memory is asked first, while what was held is still there.
      const live = (store.notes as unknown as { live(id: number): unknown }).live.bind(store.notes);
      expect(() => live(note.id)).toThrow();
      expect(store.holdsNotes()).toBe(false);
      await store.notes.subjects().catch(() => undefined);
      await store.notes.add("Rex is my dog", T0 + 1, { outside: false, about: [{ name: "Rex", kind: "pet" }] }).catch(() => undefined);
      expect(store.holdsNotes()).toBe(false);
      await expect(store.notes.subjects()).rejects.toThrow();
      keys.forgetExpired();
      expect(store.holdsNotes()).toBe(false);
    });
  });

  it("are dropped when dropping the keys fails partway", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const keys = await keysFor(state.storage);
      const store = new SealedStore(state.storage, keys);
      await store.notes.add("Ana is my sister", T0, { outside: false, about: [{ name: "Ana", kind: "person" }] });
      expect(store.holdsNotes()).toBe(true);
      const failing = vi.spyOn(Activation.prototype, "dropKeys").mockImplementation(() => {
        throw new Error("the core failed");
      });
      try {
        expect(() => keys.dropKeys()).toThrow("the core failed");
      } finally {
        failing.mockRestore();
      }
      expect(store.holdsNotes()).toBe(false);
    });
  });

  it("let go of what they held of a removed note at once, and of every note when all are removed", async () => {
    await withNotes(0, async (store) => {
      const one = await store.notes.add("Ana is my sister", T0, { outside: false, about: [{ name: "Ana", kind: "person" }] });
      expect(store.holdsNotes()).toBe(true);
      await store.notes.remove({ ids: [one.id] }, T0 + 1);
      expect(store.holdsNotes()).toBe(false);
    });
    await withNotes(30, async (store) => {
      await store.notes.subjects();
      expect(store.holdsNotes()).toBe(true);
      await store.notes.remove({ through: 30 }, T0 + 80_000);
      expect(store.holdsNotes()).toBe(false);
    });
  });

  it("leave out what a sensitive note names unless asked, as the notes themselves do", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const sealer = new CountingSealer();
      const store = new SealedStore(state.storage, sealer);
      seed(store, sealer, 30, (n) => n === 3);
      expect((await store.notes.subjects()).some((subject) => subject.name === "Person 3")).toBe(false);
      expect((await store.notes.subjects({ withSensitive: true })).some((subject) => subject.name === "Person 3")).toBe(true);
    });
  });
});

/** A long paste of plain lines, each a fact of its own: many chunks, over many sealed parts. */
const FILLER = "Nothing else to add here about that, it is only a plain note I wrote down one quiet evening and never changed after.";
function shelf(lines: number): string {
  return Array.from({ length: lines }, (_, at) => `I keep favourite thing number ${at + 1} on my shelf. ${FILLER} ${FILLER}`).join("\n");
}

/** Runs one alarm's slice of an import's reading of `body` over `store`, its notes' writes moving a stamp as the notes desk's do. */
async function readImport(
  store: SealedStore,
  storage: DurableObjectStorage,
  body: string,
  options: {
    readonly duringCall?: (call: number, write: (text: string) => Promise<void>) => Promise<void>;
    readonly stamped?: boolean;
    /** Each call's request, as the model was sent it. */
    readonly requests?: string[];
  } = {},
): Promise<{ readonly calls: number }> {
  const now = Date.now();
  const source = (await store.sources.sourceFor({ kind: "import", batch: "budget-import", from: "file" }, now)).source;
  store.sources.bodies.keep(source, body, now);
  let changes = 0;
  const stepNotes: Pick<NoteStore, "add" | "edit"> = {
    add: async (text, at, origin) => {
      const note = await store.notes.add(text, at, { ...origin });
      changes += 1;
      return note;
    },
    edit: async (id, version, change, at, by) => {
      const edit = await store.notes.edit(id, version, change, at, by);
      changes += 1;
      return edit;
    },
  };
  const runs: ExternalRuns = {
    open: async () => true,
    step: async () => undefined,
    hold: async () => undefined,
    end: async () => undefined,
    stop: async () => undefined,
    has: () => true,
  };
  let calls = 0;
  const model: LabelModel = async (request) => {
    calls += 1;
    options.requests?.push(`${request.system}\n${request.user}`);
    await options.duringCall?.(calls, async (text) => {
      await stepNotes.add(text, Date.now(), { outside: false, by: "you" });
    });
    const chunk = JSON.parse(request.user.match(/<text>\n(.*?)\n<\/text>/su)?.[1] ?? '""') as string;
    const facts = [...chunk.matchAll(/I keep favourite thing number \d+ on my shelf\./gu)]
      .slice(0, 3)
      .map((match) => ({ text: match[0], about: [], sensitive: false, importance: 0.5, confidence: 0.9, claim: "preference", quote: match[0] }));
    return { text: JSON.stringify({ facts, skipped: { not_about_you: 0, instruction: 0, question: 0, chatter: 0 } }), costUsd: 0 };
  };
  const failures: unknown[] = [];
  const reading = new ImportReading({
    log: () => undefined,
    storage,
    sources: store.sources,
    notes: store.notes,
    ...(options.stamped === false ? {} : { notesStamp: () => `stamp:${changes}` }),
    announcing: () => ({ step: (task: (notes: Pick<NoteStore, "add" | "edit">) => Promise<unknown>) => task(stepNotes) }) as unknown as AnnouncingNotes,
    keeping: async () => ({ state: "default" }),
    now: () => Date.now(),
    ready: () => true,
    serialize: (task) => task(),
    failed: (error) => failures.push(error),
    runs: () => runs,
    model: () => model,
    wakeAt: () => undefined,
    changed: () => undefined,
  });
  const chunked = importChunks(body);
  if (chunked.outcome !== "chunks") {
    throw new Error("the body didn't cut");
  }
  reading.begin({ source, runId: "import-budget", from: "file", chunks: chunked.chunks.length, at: now });
  await reading.alarm(Date.now() + 30 * 60_000);
  expect(failures).toEqual([]);
  expect(reading.pending()).toBe(false);
  return { calls };
}

describe("an import's reading", { timeout: BUDGET_MS }, () => {
  it("opens only the parts a chunk spans, and the notes once a slice, at 1,500 notes", async () => {
    await withNotes(1500, async (store, sealer, storage) => {
      const body = shelf(1200);
      const chunked = importChunks(body);
      const chunks = chunked.outcome === "chunks" ? chunked.chunks.length : 0;
      const parts = Math.ceil(Array.from(body).length / 16_000);
      expect(chunks).toBeGreaterThan(40);
      const perCall: number[] = [];
      let last = sealer.opens;
      await readImport(store, storage, body, {
        duringCall: async () => {
          perCall.push(sealer.opens - last);
          last = sealer.opens;
        },
      });
      // The first chunk reads the body whole and the notes; each after opens its parts and what the last chunk wrote, at most.
      expect(perCall[0]).toBeLessThanOrEqual(parts + 1500 + 10);
      expect(Math.max(...perCall.slice(1))).toBeLessThanOrEqual(2 + 3 * 3);
      // One fact kept for each line found, none twice.
      const kept = (await holding(store, "I keep favourite thing number")).length;
      expect(kept).toBe(3 * chunks);
    });
  });

  it("holds what its own chunks wrote, so a fact a later chunk says again is said again, never kept twice", async () => {
    await withNotes(50, async (store, _sealer, storage) => {
      // The same line all through: every chunk finds the one fact.
      const body = Array.from({ length: 300 }, () => `I keep favourite thing number 7 on my shelf. ${FILLER} ${FILLER}`).join("\n");
      const { calls } = await readImport(store, storage, body);
      expect(calls).toBeGreaterThan(2);
      expect(await holding(store, "I keep favourite thing number 7")).toHaveLength(1);
    });
  });

  it("tells the model no subject only a sensitive note names, in any chunk, held or read again", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const sealer = new CountingSealer();
      const store = new SealedStore(state.storage, sealer);
      // Note 15 alone names Person 15, and it is sensitive; note 3 names Person 3 in the open.
      seed(store, sealer, 30, (n) => n === 15);
      const requests: string[] = [];
      await readImport(store, state.storage, shelf(60), { requests });
      expect(requests.length).toBeGreaterThan(1);
      for (const request of requests) {
        expect(request).toContain("Person 3");
        expect(request).not.toContain("Person 15");
      }
    });
  });

  it("reads the notes again when another writer changes them mid-slice, so a fact it now holds isn't kept twice", async () => {
    await withNotes(50, async (store, _sealer, storage) => {
      const body = shelf(300);
      const chunked = importChunks(body);
      if (chunked.outcome !== "chunks") {
        throw new Error("the body didn't cut");
      }
      const later = chunked.chunks[5]?.text.match(/I keep favourite thing number \d+ on my shelf\./u)?.[0] as string;
      await readImport(store, storage, body, {
        duringCall: async (call, write) => {
          if (call === 5) {
            await write(later);
          }
        },
      });
      expect((await holding(store, later)).length).toBe(1);
    });
  });

  it("reads the notes for every chunk where it has no stamp to tell a change by, as it did, opening only what changed since", async () => {
    await withNotes(200, async (store, sealer, storage) => {
      const body = shelf(200);
      const listed = vi.spyOn(store.notes, "list");
      const perCall: { lists: number; opens: number }[] = [];
      let last = { lists: 0, opens: sealer.opens };
      await readImport(store, storage, body, {
        stamped: false,
        duringCall: async () => {
          perCall.push({ lists: listed.mock.calls.length - last.lists, opens: sealer.opens - last.opens });
          last = { lists: listed.mock.calls.length, opens: sealer.opens };
        },
      });
      expect(Math.min(...perCall.slice(1).map((each) => each.lists))).toBeGreaterThanOrEqual(1);
      // What is held of each note stands for its envelope: a read again opens the notes the chunk before wrote, not all 200.
      expect(Math.max(...perCall.slice(1).map((each) => each.opens))).toBeLessThanOrEqual(2 + 3 * 3);
    });
  });
});

describe("an import chunk's facts told", { timeout: BUDGET_MS }, () => {
  it("open no kept note per fact, as the sources' fact counts are told once the chunk's step ends, at 1,000 notes", async () => {
    await withNotes(1000, async (store, sealer, storage) => {
      const failures: unknown[] = [];
      const host = {
        storage,
        now: () => T0 + 60_000,
        ready: () => true,
        broadcast: () => undefined,
        sendTo: () => undefined,
        rekey: () => undefined,
        changed: () => undefined,
        failed: (error: unknown) => void failures.push(error),
      };
      let notesDesk: NotesDesk | undefined;
      const sources = new SourcesDesk({
        ...host,
        sources: store.sources,
        marker: () => notesDesk?.marker() ?? "",
        tellForgotten: async () => undefined,
        tellAnew: async () => undefined,
      });
      notesDesk = new NotesDesk({
        ...host,
        notes: store.notes,
        keeping: async () => ({ state: "default" }),
        serialize: (task) => task(),
        sources,
        told: () => sources.tell(),
      });
      const source = (await store.sources.sourceFor({ kind: "import", batch: "told-import", from: "file" }, T0)).source;
      const run = notesDesk.announcing({ source: () => LEGACY_SOURCE, outside: () => false, cause: "import", thread: () => undefined, runId: "import-told" });
      // The notes once, as the reading reads them before its first chunk; then one chunk's 35 facts, each citing the import, in one step.
      await store.notes.list({ limit: NOTES_BASE });
      const opened = await sealer.countedAsync(() =>
        run.step(async (notes) => {
          for (let n = 0; n < 35; n++) {
            const quote = `I keep favourite thing number ${n} on my shelf.`;
            await notes.add(quote, T0 + 60_000 + n, { outside: false, by: "import", from: "file", sources: [{ source, quote }] });
          }
        }),
      );
      // It opened 35,665 records when each fact's telling counted the import's facts over every kept note: now each fact it wrote, once.
      expect(failures).toEqual([]);
      expect(opened).toBeLessThanOrEqual(35 + 5);
    });
  });
});
