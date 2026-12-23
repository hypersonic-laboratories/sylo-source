// Reading a lost storage's history back, in workerd, from a backend that serves what another storage of the same account sealed: every page of
// a listing or nothing, and the profile at the version the backend holds, so the next one written follows it rather than conflicting.

import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { recordedWords } from "@sylo/loop/person-record";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { BackendClient } from "./backend.ts";
import { History, MAX_PAGES } from "./history.ts";
import { SealedStore } from "./sealed-store.ts";
import { syloStub } from "./sylo.ts";
import { type RecordAnswer, SyloBackend } from "./sylo-backend.ts";
import { type LiveIntent, SyloKeys } from "./sylo-keys.ts";
import { TestPerson } from "./test-backend.ts";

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

/** Keys for the person's account on `storage`, with a session's keys opened, and that session. */
async function unlocked(storage: DurableObjectStorage): Promise<{ readonly keys: SyloKeys; readonly session: LiveIntent }> {
  const keys = new SyloKeys(cryptoModule, "local", person.account, storage);
  const frame = person.session(keys.activationKey);
  const opened = await keys.openSession(bytes(frame.intent), bytes(frame.sealedKeys), async () => person.heads);
  if (!opened.ok) {
    throw new Error(`the session was refused: ${opened.code}`);
  }
  return { keys, session: opened.intent };
}

/** What the backend keeps of what a store of the person's wrote in another storage: each record's newest version. */
async function keptFrom(write: (store: SealedStore, storage: DurableObjectStorage) => Promise<void>): Promise<RecordAnswer[]> {
  return runInDurableObject(anyStorage(), async (_instance, state) => {
    const store = new SealedStore(state.storage, (await unlocked(state.storage)).keys);
    await write(store, state.storage);
    const newest = new Map<string, RecordAnswer>();
    // A changeset changes each record once, so the outbox is taken a changeset at a time, as the backend would.
    for (let batch = 1; store.outbox.size() > 0; batch++) {
      const changes = store.outbox.next(100, 4_194_304);
      for (const { scope, kind, record: id, version, envelope } of changes) {
        newest.set(`${scope}/${kind}/${id}`, { scope, kind, id, version, at: 1, envelope: encodeBase64url(envelope) });
      }
      store.outbox.hold(
        `batch-${batch}`,
        new Uint8Array(),
        changes.map((change) => change.id),
      );
      store.outbox.settle(`batch-${batch}`);
    }
    return [...newest.values()];
  });
}

/** One page of a listing: its records, and whether another follows. */
type Page = { readonly records: readonly RecordAnswer[]; readonly more: boolean };

/** A backend that answers each listing's pages as `page` gives them, and the listings it was asked for, page by page. */
function backend(keys: SyloKeys, page: (scope: string, kind: string, index: number) => Page): { readonly backend: SyloBackend; readonly asked: string[] } {
  const asked: string[] = [];
  const fetcher = async (input: RequestInfo | URL): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : input);
    const [, , , scope = "", kind = ""] = url.pathname.split("/");
    asked.push(`${scope}/${kind}`);
    const index = Number(url.searchParams.get("after")?.slice(1) ?? 0);
    const { records, more } = page(scope, kind, index);
    return Response.json({ records, ...(more ? { next: `p${index + 1}` } : {}) });
  };
  const signer = { key: "edge-test", sign: async () => new Uint8Array(64) };
  const client = new BackendClient({ url: "https://backend.example.invalid", account: encodeBase64url(person.account), signer, fetch: fetcher });
  return { backend: new SyloBackend(client, keys), asked };
}

const nothing: Page = { records: [], more: false };

function recordsOf(kept: readonly RecordAnswer[], kind: string): RecordAnswer[] {
  return kept.filter((record) => record.kind === kind);
}

describe("History", () => {
  it("leaves a history longer than the pages it reads unrestored, adopting nothing, so new records keep the storage's own store id", async () => {
    const kept = await keptFrom(async (store) => {
      await store.transcript.admit({ from: "person", text: "Keep this", clientMessageId: "c-1" }, 1000);
    });
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const { keys, session } = await unlocked(state.storage);
      const store = new SealedStore(state.storage, keys);
      const own = String(state.storage.kv.get("storeId"));
      // The message on the first page, and always another page after it, so the listing never ends within the pages a restore reads.
      const { backend: endless, asked } = backend(keys, (_scope, kind, index) => {
        if (kind !== "message") {
          return nothing;
        }
        return { records: index === 0 ? recordsOf(kept, kind) : [], more: true };
      });
      expect(await new History(store, keys, endless).restore(session)).toEqual({ ok: false, code: "too_many_pages" });
      expect(asked).toEqual(Array(MAX_PAGES).fill("conversation/message"));
      expect(await store.transcript.latestSeq()).toBe(0);
      expect(state.storage.kv.get("storeId")).toBe(own);
      await store.transcript.admit({ from: "person", text: "Starting over", clientMessageId: "c-2" }, 2000);
      expect(store.outbox.next(100, 4_194_304).map((change) => change.record)).toEqual([`${own}-1`]);
    });
  });

  it("restores everything but a journal longer than the pages it reads, and says so in the log by a code alone", async () => {
    const kept = await keptFrom(async (store) => {
      await store.transcript.admit({ from: "person", text: "Keep this", clientMessageId: "c-1" }, 1000);
      await store.journal.append({ at: 1000, day: "2026-10-16", kind: "task.finished", p: { title: "Task" } });
    });
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const { keys, session } = await unlocked(state.storage);
      const store = new SealedStore(state.storage, keys);
      const logged: string[] = [];
      const { backend: endless } = backend(keys, (_scope, kind, index) =>
        kind === "journal-entry" ? { records: index === 0 ? recordsOf(kept, kind) : [], more: true } : { records: recordsOf(kept, kind), more: false },
      );
      expect(await new History(store, keys, endless, (event) => void logged.push(event)).restore(session)).toMatchObject({ ok: true, messages: 1, journal: 0 });
      expect((await store.transcript.latest(0, 10)).map((message) => recordedWords(message))).toEqual(["Keep this"]);
      expect(await store.journal.isEmpty()).toBe(true);
      expect(logged).toContain("history.journal_skipped");
      // The backend still holds entries under the store's numbers, which the skipped read never listed: new ones start from the time, above any.
      await store.journal.append({ at: 3000, day: "2026-10-16", kind: "task.started", p: { title: "After" } });
      const written = store.outbox.next(100, 4_194_304).filter((change) => change.kind === "journal-entry");
      expect(written).toHaveLength(1);
      expect(Number(written[0]?.record.slice((written[0]?.record.lastIndexOf("-j") ?? 0) + 2))).toBeGreaterThan(1_000_000_000_000);
    });
  });

  it("restores the newest of a day's summaries when the backend holds two, and deletes the other again", async () => {
    const kept = await keptFrom(async (store, storage) => {
      await store.journal.append({ at: 1000, day: "2026-10-16", kind: "task.finished", p: { title: "Task" } });
      await store.journal.setSummary({ day: "2026-10-16", summary: "Today I did the first thing.", at: 2000, through: 1 });
      // The first summary's delete never arrived, and a newer one was written under another record.
      storage.sql.exec("DELETE FROM journal_days");
      await store.journal.setSummary({ day: "2026-10-16", summary: "Today I did two things.", at: 3000, through: 1 });
    });
    const days = recordsOf(kept, "journal-day");
    expect(days).toHaveLength(2);
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const { keys, session } = await unlocked(state.storage);
      const store = new SealedStore(state.storage, keys);
      const { backend: served } = backend(keys, (_scope, kind) => ({ records: recordsOf(kept, kind), more: false }));
      expect(await new History(store, keys, served).restore(session)).toMatchObject({ ok: true, journal: 1 });
      expect(await store.journal.summary("2026-10-16")).toMatchObject({ summary: "Today I did two things.", at: 3000 });
      const deletes = store.outbox.next(100, 4_194_304).filter((change) => change.op === "delete" && change.kind === "journal-day");
      expect(deletes).toHaveLength(1);
      const [held] = state.storage.sql.exec("SELECT record FROM journal_days").toArray();
      expect(days.map((record) => record.id).sort()).toEqual([String(held?.record), String(deletes[0]?.record)].sort());
      expect(deletes[0]?.version).toBe(2);
    });
  });

  it("leaves out what the backend relabels or plants, whatever the answer or the envelope says of itself", async () => {
    const kept = await keptFrom(async (store) => {
      for (const [index, text] of ["Moved", "Older", "Kept", "Turned", "Planted"].entries()) {
        await store.transcript.admit({ from: "person", text, clientMessageId: `c-${index}` }, 1000 + index);
      }
      await store.notes.add("Dentist on Monday", 2000, { outside: false });
    });
    const messages = recordsOf(kept, "message");
    const [moved, older, honest, turned, planted] = messages;
    const [note] = recordsOf(kept, "note");
    if (moved === undefined || older === undefined || honest === undefined || turned === undefined || planted === undefined || note === undefined) {
      throw new Error("no records");
    }
    const carrying = (record: RecordAnswer, envelope: string): RecordAnswer => ({
      scope: record.scope,
      kind: record.kind,
      id: record.id,
      version: record.version,
      at: record.at,
      envelope,
    });
    const ctx = (record: RecordAnswer) => ({ use: "record", scope: record.scope, kind: record.kind, id: record.id, version: record.version });
    const words = (record: RecordAnswer) => new TextEncoder().encode(person.open(record.scope, ctx(record), bytes(record.envelope ?? "")));
    const now = Date.now();
    // Sealed by a key holder, naming the message's own address, but to the epoch of another scope.
    const elsewhere = person.device.seal({ chain: person.chain, scope: "core", ctx: ctx(turned), plaintext: words(turned), now });
    // What anyone who knows the epoch's public key can seal, at the message's own address.
    const unsigned = person.chain.sealToCurrent({ scope: "conversation", ctx: ctx(planted), plaintext: words(planted), now });
    if (!elsewhere.ok || !unsigned.ok) {
      throw new Error("not sealed");
    }
    const served = [
      // Another message's envelope, and an older version's under a newer number.
      carrying(moved, honest.envelope ?? ""),
      { ...older, version: older.version + 1 },
      honest,
      carrying(turned, encodeBase64url(elsewhere.envelope)),
      carrying(planted, encodeBase64url(unsigned.envelope)),
    ];
    // Served as they were written, all five come back.
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const { keys, session } = await unlocked(state.storage);
      const { backend: honestly } = backend(keys, (_scope, kind) => ({ records: recordsOf(kept, kind), more: false }));
      expect(await new History(new SealedStore(state.storage, keys), keys, honestly).restore(session)).toMatchObject({ ok: true, messages: 5 });
    });
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const { keys, session } = await unlocked(state.storage);
      const store = new SealedStore(state.storage, keys);
      const { backend: relabelling } = backend(keys, (_scope, kind) => {
        if (kind === "note") {
          return { records: [carrying(note, honest.envelope ?? "")], more: false };
        }
        return kind === "message" ? { records: served, more: false } : nothing;
      });
      expect(await new History(store, keys, relabelling).restore(session)).toMatchObject({ ok: true, messages: 1 });
      expect((await store.transcript.latest(0, 10)).map((message) => recordedWords(message))).toEqual(["Kept"]);
      expect((await store.notes.list({ limit: 10 })).length).toBe(0);
    });
  });

  it("restores a listing that ends on the last page it reads", async () => {
    const kept = await keptFrom(async (store) => {
      await store.transcript.admit({ from: "person", text: "First", clientMessageId: "c-1" }, 1000);
      await store.transcript.commit({ from: "sylo", text: "Last", messageId: "m-1" }, 2000);
    });
    const [first, last] = recordsOf(kept, "message");
    // The first message on the first page, the last on the last, and nothing between.
    const pages = new Map([
      [0, first],
      [MAX_PAGES - 1, last],
    ]);
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const { keys, session } = await unlocked(state.storage);
      const store = new SealedStore(state.storage, keys);
      const { backend: paged } = backend(keys, (_scope, kind, index) => {
        const record = kind === "message" ? pages.get(index) : undefined;
        return { records: record === undefined ? [] : [record], more: kind === "message" && index < MAX_PAGES - 1 };
      });
      expect(await new History(store, keys, paged).restore(session)).toEqual({
        ok: true,
        messages: 2,
        erasures: 0,
        notes: 0,
        pages: 0,
        journal: 0,
        profile: false,
        keeping: false,
        brief: false,
        autonomy: false,
        stickers: false,
        todos: false,
      });
      expect((await store.transcript.latest(0, 10)).map((message) => recordedWords(message))).toEqual(["First", "Last"]);
    });
  });

  it("takes the store that wrote last by its notes too: one that holds notes and no message comes back, an older one with messages doesn't", async () => {
    const older = await keptFrom(async (store) => {
      await store.transcript.admit({ from: "person", text: "Before", clientMessageId: "c-1" }, 500);
      await store.notes.add("the older store's note", 600, { outside: false });
    });
    // A store the person only ever kept notes in, from a device: corrected, and one removed, later than anything the older store wrote.
    const newer = await keptFrom(async (store) => {
      await store.notes.add("kept at 1000", 1000, { outside: false, by: "you" });
      await store.notes.add("kept at 1100", 1100, { outside: false, by: "you" });
      await store.notes.edit(1, 1, { text: "kept at 1000, corrected at 1200" }, 1200, "you");
      await store.notes.remove({ ids: [2] }, 1300);
    });
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const { keys, session } = await unlocked(state.storage);
      const store = new SealedStore(state.storage, keys);
      const { backend: both } = backend(keys, (_scope, kind) => ({ records: recordsOf([...older, ...newer], kind), more: false }));
      expect(await new History(store, keys, both).restore(session)).toEqual({
        ok: true,
        messages: 0,
        erasures: 0,
        notes: 1,
        pages: 0,
        journal: 0,
        profile: false,
        keeping: false,
        brief: false,
        autonomy: false,
        stickers: false,
        todos: false,
      });
      expect((await store.notes.list({ limit: 10 })).map(({ id, version, text }) => ({ id, version, text }))).toEqual([
        { id: 1, version: 2, text: "kept at 1000, corrected at 1200" },
      ]);
      expect(await store.transcript.latestSeq()).toBe(0);
      // What is left of the removed note came back too, so its id is never given again.
      expect((await store.notes.add("kept after the read back", 2000, { outside: false })).id).toBe(3);
    });
    // The other way round: the store with the message wrote last, so its history is this Sylo's and the notes-only store's stays where it is.
    const later = await keptFrom(async (store) => {
      await store.transcript.admit({ from: "person", text: "After", clientMessageId: "c-2" }, 5000);
    });
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const { keys, session } = await unlocked(state.storage);
      const store = new SealedStore(state.storage, keys);
      const { backend: both } = backend(keys, (_scope, kind) => ({ records: recordsOf([...newer, ...later], kind), more: false }));
      expect(await new History(store, keys, both).restore(session)).toEqual({
        ok: true,
        messages: 1,
        erasures: 0,
        notes: 0,
        pages: 0,
        journal: 0,
        profile: false,
        keeping: false,
        brief: false,
        autonomy: false,
        stickers: false,
        todos: false,
      });
      expect(await store.notes.count()).toBe(0);
    });
  });

  it("takes a store whose one note was removed as the newest by when it went, and gives its id to no other note", async () => {
    const older = await keptFrom(async (store) => {
      await store.transcript.admit({ from: "person", text: "Before", clientMessageId: "c-1" }, 500);
    });
    const newer = await keptFrom(async (store) => {
      await store.notes.add("kept at 100, long before", 100, { outside: false, by: "you" });
      await store.notes.remove({ ids: [1] }, 900);
    });
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const { keys, session } = await unlocked(state.storage);
      const store = new SealedStore(state.storage, keys);
      const { backend: both } = backend(keys, (_scope, kind) => ({ records: recordsOf([...older, ...newer], kind), more: false }));
      expect(await new History(store, keys, both).restore(session)).toEqual({
        ok: true,
        messages: 0,
        erasures: 0,
        notes: 0,
        pages: 0,
        journal: 0,
        profile: false,
        keeping: false,
        brief: false,
        autonomy: false,
        stickers: false,
        todos: false,
      });
      expect((await store.notes.add("the next note", 2000, { outside: false })).id).toBe(2);
    });
  });

  it("takes a note's last correction as when its store last wrote, not when the note was first kept", async () => {
    const other = await keptFrom(async (store) => {
      await store.transcript.admit({ from: "person", text: "Written at 500", clientMessageId: "c-1" }, 500);
    });
    const corrected = await keptFrom(async (store) => {
      await store.notes.add("kept at 100", 100, { outside: false, by: "you" });
      await store.notes.edit(1, 1, { text: "kept at 100, corrected at 900" }, 900, "you");
    });
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const { keys, session } = await unlocked(state.storage);
      const store = new SealedStore(state.storage, keys);
      const { backend: both } = backend(keys, (_scope, kind) => ({ records: recordsOf([...other, ...corrected], kind), more: false }));
      expect(await new History(store, keys, both).restore(session)).toEqual({
        ok: true,
        messages: 0,
        erasures: 0,
        notes: 1,
        pages: 0,
        journal: 0,
        profile: false,
        keeping: false,
        brief: false,
        autonomy: false,
        stickers: false,
        todos: false,
      });
      expect((await store.notes.list({ limit: 10 })).map((note) => note.text)).toEqual(["kept at 100, corrected at 900"]);
    });
  });

  it("restores the newest store's profile at the version the backend holds, and writes the next version on from it", async () => {
    const older = await keptFrom(async (store) => {
      await store.transcript.admit({ from: "person", text: "Before", clientMessageId: "c-1" }, 500);
      await store.profile.set({ name: "Qxold", character: "hedgehog", at: 500 });
    });
    const newer = await keptFrom(async (store) => {
      await store.transcript.admit({ from: "person", text: "After", clientMessageId: "c-1" }, 1000);
      await store.profile.set({ name: "Qxpip", character: "hedgehog", at: 1000 });
      await store.profile.set({ name: "Qxwren", character: "hedgehog", at: 1100 });
    });
    const [profile] = recordsOf(newer, "profile");
    expect(profile?.version).toBe(2);
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const { keys, session } = await unlocked(state.storage);
      const store = new SealedStore(state.storage, keys);
      const { backend: both } = backend(keys, (_scope, kind) => ({ records: recordsOf([...older, ...newer], kind), more: false }));
      expect(await new History(store, keys, both).restore(session)).toEqual({
        ok: true,
        messages: 1,
        erasures: 0,
        notes: 0,
        pages: 0,
        journal: 0,
        profile: true,
        keeping: false,
        brief: false,
        autonomy: false,
        stickers: false,
        todos: false,
      });
      expect(await store.profile.get()).toEqual({ name: "Qxwren", character: "hedgehog", at: 1100 });
      expect(store.outbox.size()).toBe(0);
      await store.profile.set({ name: "Qxmoss", character: "hedgehog", at: 2000 });
      const [change, ...rest] = store.outbox.next(100, 4_194_304);
      expect(rest).toEqual([]);
      expect(change).toMatchObject({ op: "put", scope: "core", kind: "profile", record: profile?.id, version: 3 });
      const ctx = { use: "record", scope: "core", kind: "profile", id: profile?.id, version: 3 };
      expect(JSON.parse(person.open("core", ctx, change?.envelope ?? new Uint8Array()))).toMatchObject({ name: "Qxmoss" });
    });
  });

  it("restores the conversation around a name given since a restore that failed, and keeps that name", async () => {
    const kept = await keptFrom(async (store) => {
      await store.transcript.admit({ from: "person", text: "Before", clientMessageId: "c-1" }, 500);
      await store.profile.set({ name: "Qxold", character: "hedgehog", at: 500 });
    });
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const { keys, session } = await unlocked(state.storage);
      const store = new SealedStore(state.storage, keys);
      const own = String(state.storage.kv.get("storeId"));
      await store.profile.set({ name: "Qxnew", character: "hedgehog", at: 1000 });
      const { backend: served } = backend(keys, (_scope, kind) => ({ records: recordsOf(kept, kind), more: false }));
      expect(await new History(store, keys, served).restore(session)).toEqual({
        ok: true,
        messages: 1,
        erasures: 0,
        notes: 0,
        pages: 0,
        journal: 0,
        profile: false,
        keeping: false,
        brief: false,
        autonomy: false,
        stickers: false,
        todos: false,
      });
      expect((await store.transcript.latest(0, 10)).map((message) => recordedWords(message))).toEqual(["Before"]);
      expect(await store.profile.get()).toEqual({ name: "Qxnew", character: "hedgehog", at: 1000 });
      expect(store.outbox.next(100, 4_194_304).map(({ record, version }) => `${record} ${version}`)).toEqual([`${own}-profile 1`]);
    });
  });

  it("leaves out a profile no profile frame could carry", async () => {
    const kept = await keptFrom(async (store) => {
      await store.transcript.admit({ from: "person", text: "Hello", clientMessageId: "c-1" }, 1000);
      await store.profile.set({ name: " Qxpip\n", character: "hedgehog", at: 1000 });
    });
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const { keys, session } = await unlocked(state.storage);
      const store = new SealedStore(state.storage, keys);
      const { backend: served } = backend(keys, (_scope, kind) => ({ records: recordsOf(kept, kind), more: false }));
      expect(await new History(store, keys, served).restore(session)).toMatchObject({ ok: true, messages: 1, profile: false, keeping: false });
      expect(await store.profile.get()).toBeUndefined();
    });
  });
});
