import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { MAX_PAGES } from "@sylo/loop/store";
import { describe, expect, it } from "vitest";
import { PlainStore, PlainStoreRefused } from "./plain-store.ts";
import { describeBackfillContract, describeSourceContract, type WithLegacy } from "./source-contract.ts";
import {
  bulkRemoveScans,
  countingStorage,
  describeBackfillChanges,
  describeChatAndNotesContract,
  describeKeptThingsContract,
  describeKeptTotals,
  transcriptThreadPlans,
  type WithStore,
} from "./store-contract.ts";
import { syloStub } from "./sylo.ts";

/** A Durable Object storage of the tests' own Worker that no Sylo runs in: a dev user's Sylo sweeps its sticker book as it starts. */
const persons = (env as unknown as { readonly PERSON: DurableObjectNamespace }).PERSON;

const withStore: WithStore = (use) =>
  runInDurableObject(persons.get(persons.idFromName(`store-${crypto.randomUUID()}`)), (_instance, state) =>
    use(
      Object.assign(new PlainStore(state.storage, "local"), {
        storage: state.storage,
        eraseUnseen: (thread: string, at: number) => void state.storage.sql.exec("INSERT INTO erasures (seq, at, thread) VALUES (?, ?, ?)", 900, at, thread),
      }),
    ),
  );

describeChatAndNotesContract("PlainStore", withStore);
describeKeptThingsContract("PlainStore", withStore);

describeKeptTotals("PlainStore", (totals, use) =>
  runInDurableObject(persons.get(persons.idFromName(`store-${crypto.randomUUID()}`)), async (_instance, state) => {
    const store = new PlainStore(state.storage, "local", totals);
    await use({ artifacts: store.artifacts, attachments: store.attachments, sql: state.storage.sql });
  }),
);

describeSourceContract("PlainStore", (use) =>
  runInDurableObject(persons.get(persons.idFromName(`store-${crypto.randomUUID()}`)), (_instance, state) => use(new PlainStore(state.storage, "local"))),
);

const withLegacy: WithLegacy = (use) =>
  runInDurableObject(persons.get(persons.idFromName(`store-${crypto.randomUUID()}`)), async (_instance, state) => {
    const { sql } = state.storage;
    const store = new PlainStore(state.storage, "local");
    await use({
      store,
      async unsource() {
        sql.exec("UPDATE notes SET refs = NULL, sensitive = NULL, importance = NULL, confidence = NULL, seen = NULL, last_seen = NULL");
        sql.exec("DELETE FROM sources");
        return store;
      },
      failOn(id) {
        sql.exec(`CREATE TRIGGER fail_note BEFORE UPDATE ON notes WHEN NEW.id = ${id} BEGIN SELECT RAISE(ABORT, 'crash'); END`);
        return () => void sql.exec("DROP TRIGGER fail_note");
      },
    });
  });

describeBackfillContract("PlainStore", withLegacy);
describeBackfillChanges("PlainStore", withLegacy);

describe("PlainStore", () => {
  it("finds a thread's messages through a (thread, seq) index, and makes it for a transcript made without one", async () => {
    await runInDurableObject(syloStub(env, "plain-thread-index"), async (_instance, state) => {
      const { sql } = state.storage;
      const store = new PlainStore(state.storage, "local");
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
      // a transcript an earlier build made has no such index: opening the store makes it, over the messages it holds, and none is lost
      sql.exec("DROP INDEX transcript_by_thread");
      expect(transcriptThreadPlans(sql).newest).not.toContain("transcript_by_thread");
      const reopened = new PlainStore(state.storage, "local");
      using(transcriptThreadPlans(sql).newest);
      expect((await reopened.transcript.newest("side-1", 3)).messages.map((message) => message.seq)).toEqual([32, 36, 40]);
      expect((await reopened.transcript.newest(undefined, 2)).messages.map((message) => message.seq)).toEqual([38, 39]);
    });
  });

  it("opens only where dev users' test data lives: local dev and the tests", async () => {
    await runInDurableObject(syloStub(env, "plain"), (_instance, state) => {
      expect(new PlainStore(state.storage, "local")).toBeInstanceOf(PlainStore);
      for (const deployment of ["staging", "production", undefined] as const) {
        expect(() => new PlainStore(state.storage, deployment)).toThrow(PlainStoreRefused);
      }
    });
  });

  it("keeps what it stored across a fresh instance on the same storage", async () => {
    const stub = syloStub(env, "reopened");
    await runInDurableObject(stub, async (_instance, state) => {
      const store = new PlainStore(state.storage, "local");
      await store.transcript.admit({ from: "person", text: "Hello", clientMessageId: "msg-1" }, 1000);
      await store.notes.add("Gate code 4417", 1000, { outside: false });
    });
    await runInDurableObject(stub, async (_instance, state) => {
      const store = new PlainStore(state.storage, "local");
      expect(await store.transcript.latestSeq()).toBe(1);
      expect((await store.queue.pending()).map((message) => message.clientMessageId)).toEqual(["msg-1"]);
      expect(await store.notes.list({ limit: 10, offset: 0 })).toEqual([
        { id: 1, at: 1000, by: "sylo", text: "Gate code 4417", sources: [expect.objectContaining({ source: expect.any(String) })], version: 1 },
      ]);
    });
  });

  it("keeps none of a removed note's words, topic or subjects, by id or for good, and reads a table from before notes could change", async () => {
    await runInDurableObject(syloStub(env, `notes-${crypto.randomUUID()}`), async (_instance, state) => {
      const { sql } = state.storage;
      // The table as the store made it before, with a note of then.
      sql.exec("DROP TABLE IF EXISTS notes");
      sql.exec("CREATE TABLE notes (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, text TEXT NOT NULL)");
      sql.exec("INSERT INTO notes (id, at, text) VALUES (1, 1000, 'From before')");
      const { notes } = new PlainStore(state.storage, "local");
      expect(await notes.list({ limit: 10 })).toEqual([{ id: 1, at: 1000, by: "sylo", text: "From before", version: 1 }]);
      // A note from before takes subjects like any other, and they are kept in a column of their own, added in place.
      const about = [{ name: "House cs-plain-51ae", kind: "decision" }] as const;
      expect(await notes.edit(1, 1, { about }, 1500, "you")).toMatchObject({ outcome: "done", note: { about, version: 2 } });
      await notes.add("Gate code cn-plain-4417", 2000, {
        outside: false,
        by: "you",
        topic: "ct-plain-home",
        about: [{ name: "HOUSE CS-PLAIN-51AE", kind: "interest" }],
      });
      expect(sql.exec("SELECT about FROM notes ORDER BY id").toArray()).toEqual([{ about: JSON.stringify(about) }, { about: JSON.stringify(about) }]);
      await notes.importLines("batch-1", "paste", ["Line cn-plain-one", "Line cn-plain-two"], 3000);
      await notes.add("The newest cn-plain-last", 3500, { outside: false, by: "import", from: "paste", batch: "batch-1", about });
      await notes.remove({ ids: [1, 2] }, 4000);
      await notes.remove({ batch: "batch-1" }, 5000);
      const held = JSON.stringify(sql.exec("SELECT * FROM notes ORDER BY id").toArray());
      expect(held).not.toMatch(/cn-plain|ct-plain|cs-plain|decision|interest|From before/i);
      // What is left: the two put-backs, where each came from, and the newest id, which says only that it was given.
      expect(sql.exec("SELECT id, by, source, batch, version FROM notes ORDER BY id").toArray()).toEqual([
        { id: 1, by: "sylo", source: null, batch: null, version: 3 },
        { id: 2, by: "you", source: null, batch: null, version: 2 },
        { id: 5, by: null, source: null, batch: "batch-1", version: 2 },
      ]);
      // A column that holds what no store keeps as subjects reads as none, as a sealed payload's would.
      await notes.add("Read as about nothing", 6000, { outside: false });
      sql.exec("UPDATE notes SET about = ? WHERE id = 6", JSON.stringify([{ name: "Ana", kind: "friend" }]));
      expect(await notes.list({ limit: 10 })).toEqual([
        { id: 6, at: 6000, by: "sylo", text: "Read as about nothing", sources: [expect.objectContaining({ source: expect.any(String) })], version: 1 },
      ]);
      sql.exec("UPDATE notes SET about = 'not a list' WHERE id = 6");
      expect(await notes.subjects()).toEqual([]);
      await notes.remove({ ids: [6] }, 7000);
      expect(await new PlainStore(state.storage, "local").notes.count()).toBe(0);
    });
  });

  it("keeps no subject of a note removed as it was seen: its row holds no name and no kind, and its put-back has only what is given", async () => {
    await runInDurableObject(syloStub(env, `notes-seen-${crypto.randomUUID()}`), async (_instance, state) => {
      const { notes } = new PlainStore(state.storage, "local");
      await notes.add("Ana has the keys", 1000, { outside: false, by: "you", about: [{ name: "Ana cs-seen-51ae", kind: "decision" }] });
      await notes.add("The newest", 2000, { outside: false, about: [{ name: "Rex cs-seen-7d20", kind: "interest" }] });
      expect(await notes.removeSeen([{ id: 1, version: 1 }], 3000)).toMatchObject({ outcome: "done", removed: [{ id: 1, version: 2 }] });
      expect(await notes.removeSeen([{ id: 2, version: 1 }], 3000)).toMatchObject({ outcome: "done", removed: [{ id: 2, version: 2 }] });
      const held = JSON.stringify(state.storage.sql.exec("SELECT * FROM notes ORDER BY id").toArray());
      expect(held).not.toMatch(/cs-seen|decision|interest/i);
      expect(await notes.restore(1, { text: "Ana has the keys" }, 4000)).toMatchObject({ outcome: "done", note: { id: 1, version: 3 } });
      expect((await notes.list({ limit: 10 }))[0]).not.toHaveProperty("about");
    });
  });

  it("lets your Sylo's reaction go with its message's row, so code from before them still erases a thread whole and leaves none behind", async () => {
    await runInDurableObject(syloStub(env, `before-own-reactions-${crypto.randomUUID()}`), async (_instance, state) => {
      const store = new PlainStore(state.storage, "local");
      await store.transcript.admit({ from: "person", text: "Aside", clientMessageId: "msg-1", thread: "side-1" }, 1000);
      await store.transcript.admit({ from: "person", text: "Here", clientMessageId: "msg-2" }, 2000);
      await store.reactions.set({ seq: 1, at: 3000, from: "sylo", emoji: "❤️" });
      await store.reactions.set({ seq: 1, at: 3500, from: "person", emoji: "👍" });
      await store.reactions.set({ seq: 2, at: 4000, from: "sylo", emoji: "🎉" });
      const { sql } = state.storage;
      // What the store ran to erase a thread's messages before your Sylo had reactions, in its order: it names no table of theirs.
      state.storage.transactionSync(() => {
        for (const table of ["queue", "reactions"]) {
          sql.exec(`DELETE FROM ${table} WHERE seq IN (SELECT seq FROM transcript WHERE thread = ?)`, "side-1");
        }
        sql.exec("DELETE FROM transcript WHERE thread = ?", "side-1");
      });
      expect(await store.reactions.latest(10)).toEqual([{ seq: 2, at: 4000, from: "sylo", emoji: "🎉" }]);
      expect(sql.exec("SELECT count(*) AS kept FROM sylo_reactions").one().kept).toBe(1);
    });
  });

  it("keeps no more pages than a store holds: a new subject's page is refused past them, and a kept page is still written", async () => {
    await runInDurableObject(syloStub(env, `pages-${crypto.randomUUID()}`), async (_instance, state) => {
      const store = new PlainStore(state.storage, "local");
      await store.notes.add("Ana sings", 1000, { outside: false, about: [{ name: "Ana", kind: "person" }] });
      await store.notes.add("Tom runs", 1100, { outside: false, about: [{ name: "Tom", kind: "person" }] });
      const made = await store.pages.write({ subject: { name: "Ana", kind: "person" } }, "Ana sings.[^n1]", 0, { outside: false, by: "sylo" }, 2000);
      const kept = made.outcome === "done" ? made.page : undefined;
      // Pages of the tests' own, as many as a store holds with Ana's, put in the table as the store writes it.
      for (let index = 1; index < MAX_PAGES; index++) {
        const id = `filler${String(index).padStart(16, "0")}`;
        const page = {
          v: 1,
          store: "plain",
          id,
          address: `concept/filler-${index}`,
          title: `Filler ${index}`,
          article: "x",
          by: "you",
          at: 1,
          pins: [],
          conflicts: 0,
          rev: 1,
        };
        state.storage.sql.exec("INSERT INTO pages (id, at, version, page) VALUES (?, 1, 1, ?)", id, JSON.stringify(page));
      }
      expect(await store.pages.count()).toBe(MAX_PAGES);
      const refused = await store.pages
        .write({ subject: { name: "Tom", kind: "person" } }, "Tom runs.[^n2]", 0, { outside: false, by: "sylo" }, 3000)
        .catch((error: unknown) => error);
      expect(refused).toMatchObject({ name: "PageRefused", code: "pages_full" });
      expect(await store.pages.write({ id: kept?.id ?? "" }, "Ana sings well.[^n1]", 1, { outside: false, by: "sylo" }, 4000)).toMatchObject({
        outcome: "done",
      });
      expect(await store.pages.count()).toBe(MAX_PAGES);
    });
  });

  it("forgets a note all the same when a page doesn't read: that page goes whole", async () => {
    await runInDurableObject(syloStub(env, `pages-unread-${crypto.randomUUID()}`), async (_instance, state) => {
      const store = new PlainStore(state.storage, "local");
      await store.notes.add("Ana sings", 1000, { outside: false, about: [{ name: "Ana", kind: "person" }] });
      await store.notes.add("Tom runs", 1100, { outside: false, about: [{ name: "Tom", kind: "person" }] });
      const made = await store.pages.write({ subject: { name: "Ana", kind: "person" } }, "Ana sings.[^n1]", 0, { outside: false, by: "sylo" }, 2000);
      const id = made.outcome === "done" ? made.page.id : "";
      state.storage.sql.exec('UPDATE pages SET page = \'{"article":"Ana sings cp-plain-0b1e.[^n1]"}\' WHERE id = ?', id);
      await store.notes.remove({ ids: [2] }, 3000);
      expect(state.storage.sql.exec("SELECT count(*) AS kept FROM pages").one().kept).toBe(0);
    });
  });

  it("reads a brief that isn't one as unavailable, never as an empty brief, and writes nothing over it until the person starts it over", async () => {
    await runInDurableObject(syloStub(env, `brief-unread-${crypto.randomUUID()}`), async (_instance, state) => {
      const store = new PlainStore(state.storage, "local");
      await store.brief.add("identity", "Goes by Sam.", "you", 1000);
      for (const payload of ["not json", '{"v":2,"rev":1,"at":1000,"entries":[],"removed":[]}']) {
        state.storage.sql.exec("UPDATE brief SET payload = ?", payload);
        expect(await store.brief.get()).toEqual({ state: "unavailable", version: 1 });
        expect(await store.brief.add("identity", "Lives in Porto.", "you", 2000)).toEqual({ outcome: "unavailable", version: 1 });
      }
      expect(await store.brief.mend(1, 3000)).toMatchObject({ outcome: "done", brief: { entries: [], version: 2 } });
      expect(await store.brief.get()).toMatchObject({ state: "set", brief: { version: 2 } });
    });
  });

  it("tells its watcher of each page kept, changed or removed, the cascade's included, as the sealed store does", async () => {
    await runInDurableObject(syloStub(env, `pages-watch-${crypto.randomUUID()}`), async (_instance, state) => {
      const store = new PlainStore(state.storage, "local");
      const told: unknown[] = [];
      store.watchPages((page, gone) => told.push(gone === undefined ? [page] : [page, gone]));
      await store.notes.add("Ana sings", 1000, { outside: false, about: [{ name: "Ana", kind: "person" }] });
      await store.notes.add("Ana runs", 1100, { outside: false, about: [{ name: "Ana", kind: "person" }] });
      await store.notes.add("Tom runs", 1200, { outside: false, about: [{ name: "Tom", kind: "person" }] });
      const made = await store.pages.write(
        { subject: { name: "Ana", kind: "person" } },
        "Ana sings.[^n1]\n\nAna runs.[^n2]",
        0,
        { outside: false, by: "sylo" },
        2000,
      );
      const tom = await store.pages.write({ subject: { name: "Tom", kind: "person" } }, "Tom runs.[^n3]", 0, { outside: false, by: "sylo" }, 2100);
      const id = made.outcome === "done" ? made.page.id : "";
      const tomId = tom.outcome === "done" ? tom.page.id : "";
      expect(told).toEqual([[id], [tomId]]);
      await store.notes.remove({ ids: [1] }, 3000);
      expect(told.at(-1)).toEqual([id]);
      await store.notes.remove({ ids: [2] }, 3100);
      expect(told.at(-1)).toEqual([id, 3]);
      // a page that doesn't read goes whole when a note is forgotten, at the version after the row's
      state.storage.sql.exec('UPDATE pages SET page = \'{"article":"Tom"}\' WHERE id = ?', tomId);
      await store.notes.add("Ana is back", 3200, { outside: false, about: [{ name: "Ana", kind: "person" }] });
      await store.notes.remove({ ids: [4] }, 3300);
      expect(told.at(-1)).toEqual([tomId, 2]);
      const mine = await store.pages.write({ subject: "you" }, "I like walks.", 0, { outside: false, by: "you" }, 3400);
      const mineId = mine.outcome === "done" ? mine.page.id : "";
      expect(await store.pages.remove(mineId, 1, { outside: false, by: "you" }, 3500)).toEqual({ outcome: "done", id: mineId, version: 2 });
      expect(told.slice(-2)).toEqual([[mineId], [mineId, 2]]);
    });
  });

  it("gives a transcript made before threads its thread column, keeping what it held", async () => {
    await runInDurableObject(syloStub(env, `before-threads-${crypto.randomUUID()}`), async (_instance, state) => {
      await state.storage.deleteAll();
      state.storage.sql.exec(
        "CREATE TABLE transcript (seq INTEGER PRIMARY KEY, at INTEGER NOT NULL, author TEXT NOT NULL, client_message_id TEXT UNIQUE, message_id TEXT UNIQUE, run_id TEXT, card_id TEXT, text TEXT NOT NULL)",
      );
      state.storage.sql.exec("INSERT INTO transcript (seq, at, author, client_message_id, text) VALUES (1, 1000, 'person', 'msg-1', 'Hello')");
      const store = new PlainStore(state.storage, "local");
      const side = await store.transcript.admit({ from: "person", text: "In a side chat", clientMessageId: "msg-2", thread: "side-1" }, 2000);
      expect(await store.transcript.latest(0, 10)).toEqual([{ from: "person", text: "Hello", clientMessageId: "msg-1", seq: 1, at: 1000 }, side.message]);
      expect(new PlainStore(state.storage, "local")).toBeInstanceOf(PlainStore);
    });
  });

  it("gives a runs table made before threads its thread column, keeping what it held", async () => {
    await runInDurableObject(syloStub(env, `runs-before-threads-${crypto.randomUUID()}`), async (_instance, state) => {
      await state.storage.deleteAll();
      state.storage.sql.exec(
        "CREATE TABLE runs (run_id TEXT PRIMARY KEY, kind TEXT NOT NULL, status TEXT NOT NULL, started_at INTEGER NOT NULL, ended_at INTEGER, title TEXT NOT NULL, label TEXT)",
      );
      state.storage.sql.exec("INSERT INTO runs (run_id, kind, status, started_at, title) VALUES ('run-1', 'working', 'running', 1000, 'Finding flights')");
      const store = new PlainStore(state.storage, "local");
      await store.runs.put({ runId: "run-2", kind: "working", status: "running", startedAt: 2000, title: "Comparing prices", thread: "side-1" });
      expect(await store.runs.unfinished()).toEqual([
        { runId: "run-1", kind: "working", status: "running", startedAt: 1000, title: "Finding flights" },
        { runId: "run-2", kind: "working", status: "running", startedAt: 2000, title: "Comparing prices", thread: "side-1" },
      ]);
    });
  });

  it("gives a feed made before the person could move posts a unique place for each, from its time and in the order it had", async () => {
    await runInDurableObject(syloStub(env, `feed-before-places-${crypto.randomUUID()}`), async (_instance, state) => {
      await state.storage.deleteAll();
      const { sql } = state.storage;
      sql.exec("CREATE TABLE feed_posts (id TEXT PRIMARY KEY, at INTEGER NOT NULL, gone INTEGER, version INTEGER NOT NULL, post TEXT NOT NULL)");
      sql.exec(
        "INSERT INTO feed_posts (id, at, gone, version, post) VALUES ('a', 5000, NULL, 1, '{}'), ('b', 5000, NULL, 1, '{}'), ('c', 5000, 1, 1, '{}'), ('d', 4000, NULL, 1, '{}')",
      );
      new PlainStore(state.storage, "local");
      const places = () =>
        Object.fromEntries(
          sql
            .exec("SELECT id, place FROM feed_posts")
            .toArray()
            .map((row) => [row.id, row.place]),
        );
      const first = places();
      expect(new Set(Object.values(first)).size).toBe(4);
      expect(first.d).toBe(4000);
      // Posts that shared a time keep the order the list gave them, newest id first, each below the last.
      expect(first.c as number).toBeGreaterThan(first.b as number);
      expect(first.b as number).toBeGreaterThan(first.a as number);
      expect(first.c).toBe(5000);
      // A second start changes nothing.
      new PlainStore(state.storage, "local");
      expect(places()).toEqual(first);
      // A post written with none after a rollback to code that knew no places is given one at the next start, and the others keep theirs.
      sql.exec("INSERT INTO feed_posts (id, at, gone, version, post) VALUES ('e', 5000, NULL, 1, '{}')");
      new PlainStore(state.storage, "local");
      const after = places();
      expect(Object.values(after).every((place) => typeof place === "number")).toBe(true);
      expect(new Set(Object.values(after)).size).toBe(5);
      expect(after.d).toBe(4000);
    });
  });
});

describe("PlainStore: the age of the store", () => {
  it("does not scan the notes for their oldest time once per note added or removed", async () => {
    await runInDurableObject(persons.get(persons.idFromName(`store-${crypto.randomUUID()}`)), async (_instance, state) => {
      const counted = countingStorage(state.storage, "min(at)");
      await bulkRemoveScans(new PlainStore(counted.storage, "local").notes, 60, counted.count);
    });
  }, 60_000);
});
