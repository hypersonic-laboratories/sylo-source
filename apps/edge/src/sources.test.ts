// The person's sources over the wire, in workerd (client protocol, rules 359 to 369 and 375): a dev user's Sylo, whose store is plaintext, tells
// every connection of minor 29 or more of each change in the order the rules give (a note's frames, the pages, the sources, then the sender's
// answer), lists and reads sources, forgets everything that rests on one with the page cascade and no `note` frame, and sends an older
// connection none of it. At the desk: the limits shared with the notes' and the pages', a Sylo without keys, and no word in a log line.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { SourceStore } from "@sylo/loop/sources";
import type { NoteSubject } from "@sylo/loop/store";
import {
  type ClientFrame,
  type NoteResultFrame,
  type NotesFrame,
  type ServerFrame,
  SOURCES_MINOR,
  type SourcesFrame,
  type SourcesPageFrame,
  type SourceViewFrame,
} from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import type { LogEvent, LogFields } from "./log.ts";
import { NOTE_LISTS_A_MINUTE, NOTE_OPS_A_MINUTE, NOTE_OPS_REMEMBERED, newAllowances } from "./notes.ts";
import { PlainStore } from "./plain-store.ts";
import { SealedStoreLocked } from "./sealed-store.ts";
import { MAX_SOURCES_TOLD, SourcesDesk, type SourcesHost } from "./sources.ts";
import { SERVER_VERSION, syloStub } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";

const NEWER = SOURCES_MINOR;
const OLDER = SOURCES_MINOR - 1;
const ana: NoteSubject = { name: "Ana", kind: "person" };

/** A device on a connection of `minor` whose sync is read, the marker it names, and its sync. */
async function open(name: string, minor: number): Promise<{ readonly device: Device; readonly store: string; readonly sync: ServerFrame[] }> {
  const device = await connect(name);
  const sync = await device.open(0, minor);
  const named = sync.find((frame) => frame.type === "notes");
  return { device, store: named?.type === "notes" ? named.store : "", sync };
}

/** What the object sent a device that asked for nothing, but for the stickers it awards beside. */
async function heard(device: Device): Promise<ServerFrame[]> {
  return (await device.drain()).filter((frame) => frame.type !== "stickers");
}

/** What the object sent in answer, but for the stickers it awards beside: they have their own tests. */
async function ask(device: Device, ...frames: ClientFrame[]): Promise<ServerFrame[]> {
  device.send(...frames);
  return (await device.drain()).filter((frame) => frame.type !== "stickers");
}

const typesOf = (frames: readonly ServerFrame[]): string[] => frames.map((frame) => frame.type);

function resultOf(frames: readonly ServerFrame[], opId: string): NoteResultFrame {
  const found = frames.find((frame) => frame.type === "note_result" && frame.opId === opId);
  if (found?.type !== "note_result") {
    throw new Error(`no answer to ${opId} among ${typesOf(frames).join(", ")}`);
  }
  return found;
}

function pageOf(frames: readonly ServerFrame[], requestId: string): SourcesPageFrame {
  const found = frames.find((frame) => frame.type === "sources_page" && frame.requestId === requestId);
  if (found?.type !== "sources_page") {
    throw new Error(`no sources_page for ${requestId}`);
  }
  return found;
}

function viewOf(frames: readonly ServerFrame[], requestId: string): SourceViewFrame {
  const found = frames.find((frame) => frame.type === "source_view" && frame.requestId === requestId);
  if (found?.type !== "source_view") {
    throw new Error(`no source_view for ${requestId}`);
  }
  return found;
}

function sourcesFrames(frames: readonly ServerFrame[]): SourcesFrame[] {
  return frames.filter((frame) => frame.type === "sources");
}

function notesFrames(frames: readonly ServerFrame[]): NotesFrame[] {
  return frames.filter((frame) => frame.type === "notes");
}

/** The id of the source the note `id` cites first, read from a `note` frame that tells it. */
function citedFirst(frames: readonly ServerFrame[], id: number): string {
  const told = frames.find((frame) => frame.type === "note" && frame.note === id && frame.sources !== undefined);
  const source = told?.type === "note" ? told.sources?.[0]?.source : undefined;
  if (source === undefined) {
    throw new Error(`no citation told for note ${id}`);
  }
  return source;
}

/** `base` with the members of `patch` in place of its own, the rest still its own: a store handed in that does one thing differently. */
function over<T extends object>(base: T, patch: Partial<T>): T {
  return new Proxy(base, {
    get: (target, key) => {
      if (key in patch) {
        return Reflect.get(patch, key);
      }
      const value: unknown = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/** Runs `task` with a store over the very storage `name`'s Sylo keeps, to seed what no frame can make. */
function seed<T>(name: string, task: (store: PlainStore) => Promise<T>): Promise<T> {
  return runInDurableObject(syloStub(env, name), (_instance, state) => task(new PlainStore(state.storage, "local")));
}

describe("the person's sources over the wire", () => {
  it("are in the sync of a connection of minor 29 or more after the notes' marker, and in none of an older one", async () => {
    const { sync, store } = await open("sources-sync", NEWER);
    expect(sourcesFrames(sync)).toEqual([{ type: "sources", store, count: 0, changed: 0 }]);
    expect(typesOf(sync).indexOf("sources")).toBeGreaterThan(typesOf(sync).indexOf("notes"));
    const older = await open("sources-sync", OLDER);
    expect(older.sync.some((frame) => frame.type === "sources")).toBe(false);
  });

  it("tell every connection of the source a fact made, after the note's frames and before the sender's answer, and an older one nothing of it", async () => {
    const first = await open("sources-add", NEWER);
    const second = await open("sources-add", NEWER);
    const older = await open("sources-add", OLDER);
    const answered = await ask(first.device, { type: "note_add", opId: "add-1", text: "Ana likes jasmine tea" });
    expect(typesOf(answered)).toEqual(["note", "notes", "source", "sources", "note_result"]);
    const [kept, , source, sources] = answered;
    const cited = kept?.type === "note" ? kept.sources?.[0]?.source : undefined;
    expect(cited).toMatch(/^[\w-]{22}$/);
    expect(kept).toMatchObject({ type: "note", by: "you", importance: 50, confidence: 100, sources: [{ source: cited }] });
    expect(source).toEqual({ type: "source", source: cited, kind: "entry", at: expect.any(Number), version: 1, state: "kept", facts: 1 });
    expect(sources).toEqual({ type: "sources", store: first.store, count: 1, changed: expect.any(Number), after: 0 });
    // the other connection of the minor reads the same, up to the answer
    expect(await heard(second.device)).toEqual(answered.slice(0, -1));
    // a connection below the minor reads the note without a citation, a weight or a mark, and the `notes`, and nothing of sources
    const told = await heard(older.device);
    expect(typesOf(told)).toEqual(["note", "notes"]);
    expect(told[0]).not.toHaveProperty("sources");
    expect(told[0]).not.toHaveProperty("importance");
    expect(told[0]).not.toHaveProperty("confidence");
  });

  it("count a second fact on the same source as a change of that source, and tell its count anew", async () => {
    const { device, store } = await open("sources-facts", NEWER);
    const first = await ask(device, { type: "note_add", opId: "add-1", text: "Ana likes jasmine tea" });
    const cited = citedFirst(first, 1);
    // a fact a turn of the person's message 4 kept cites the message; two facts of that message share its source
    await seed("sources-facts", async (seeded) => {
      await seeded.notes.add("Ana is allergic to nuts", 5000, { outside: false, sourceOrigin: { kind: "message", seq: 4 } });
      await seeded.notes.add("Ana lives in Lisbon", 5001, { outside: false, sourceOrigin: { kind: "message", seq: 4 } });
    });
    const listed = await ask(device, { type: "sources_list", requestId: "list-1" });
    const page = pageOf(listed, "list-1");
    expect(page.store).toBe(store);
    const message = page.sources.find((each) => each.kind === "message");
    expect(message).toMatchObject({ kind: "message", state: "kept", anchor: { seq: 4 }, facts: 2 });
    expect(page.sources.find((each) => each.source === cited)).toMatchObject({ kind: "entry", facts: 1 });
  });

  it("list sources most recent first, a page of fifty at a time after the last one given, of one kind when asked", async () => {
    const { device, store } = await open("sources-list", NEWER);
    await seed("sources-list", async (seeded) => {
      for (let n = 0; n < 60; n++) {
        await seeded.sources.sourceFor({ kind: "link", key: `link-${n}` }, 1000 + (n % 7));
      }
      await seeded.sources.sourceFor({ kind: "conversation" }, 2000);
    });
    const first = pageOf(await ask(device, { type: "sources_list", requestId: "list-1" }), "list-1");
    expect(first.sources).toHaveLength(50);
    expect(first.more).toBe(true);
    expect(first.sources[0]).toMatchObject({ kind: "conversation", at: 2000, facts: 0 });
    const last = first.sources.at(-1);
    const next = pageOf(
      await ask(device, { type: "sources_list", requestId: "list-2", before: { at: last?.at ?? 0, source: last?.source ?? "" }, store }),
      "list-2",
    );
    expect(next.more).toBe(false);
    expect(next.sources).toHaveLength(11);
    expect(new Set([...first.sources, ...next.sources].map((each) => each.source)).size).toBe(61);
    // a kind filter lists the sources of that kind alone, and a kind no source has lists nothing
    expect(pageOf(await ask(device, { type: "sources_list", requestId: "list-3", kind: "conversation" }), "list-3").sources).toHaveLength(1);
    expect(pageOf(await ask(device, { type: "sources_list", requestId: "list-4", kind: "email" }), "list-4")).toEqual({
      type: "sources_page",
      requestId: "list-4",
      sources: [],
      more: false,
      store,
    });
    // under another store's marker, nothing below a source is listed
    const stale = await ask(device, {
      type: "sources_list",
      requestId: "list-5",
      before: { at: 1000, source: "AAAAAAAAAAAAAAAAAAAAAA" },
      store: "another-store",
    });
    expect(pageOf(stale, "list-5")).toEqual({ type: "sources_page", requestId: "list-5", sources: [], more: false, code: "stale" });
  });

  it("read one source whole, and say gone for one not kept and stale under another store's marker", async () => {
    const { device, store } = await open("sources-get", NEWER);
    const added = await ask(device, { type: "note_add", opId: "add-1", text: "Ana likes jasmine tea" });
    const cited = citedFirst(added, 1);
    const view = viewOf(await ask(device, { type: "source_get", requestId: "get-1", source: cited, store }), "get-1");
    expect(view).toEqual({
      type: "source_view",
      requestId: "get-1",
      store,
      source: { source: cited, kind: "entry", at: expect.any(Number), version: 1, state: "kept", facts: 1 },
    });
    expect(viewOf(await ask(device, { type: "source_get", requestId: "get-2", source: "AAAAAAAAAAAAAAAAAAAAAA", store }), "get-2")).toEqual({
      type: "source_view",
      requestId: "get-2",
      code: "gone",
    });
    expect(viewOf(await ask(device, { type: "source_get", requestId: "get-3", source: cited, store: "another-store" }), "get-3")).toEqual({
      type: "source_view",
      requestId: "get-3",
      code: "stale",
    });
  });

  it("refuse every sources frame from a connection of an older minor as one it doesn't define", async () => {
    const { device, store } = await open("sources-older", OLDER);
    const refused = await ask(
      device,
      { type: "sources_list", requestId: "list-1" },
      { type: "source_get", requestId: "get-1", source: "AAAAAAAAAAAAAAAAAAAAAA", store },
      { type: "source_forget", opId: "forget-1", store, source: "AAAAAAAAAAAAAAAAAAAAAA", facts: 0 },
      { type: "page_importance", opId: "importance-1", store, page: "AAAAAAAAAAAAAAAAAAAAAA", version: 1, importance: 80 },
    );
    expect(refused).toEqual(
      ["sources_list", "source_get", "source_forget", "page_importance"].map(() => ({ type: "error", code: "unknown_frame", version: SERVER_VERSION })),
    );
    // the members the minor does not define are refused as members it doesn't define
    const members = await ask(
      device,
      { type: "note_add", opId: "add-1", text: "Ana", sensitive: true },
      { type: "note_edit", opId: "edit-1", store, note: 1, version: 1, importance: 70 },
      { type: "note_edit", opId: "edit-2", store, note: 1, version: 1, faded: true },
      { type: "note_edit", opId: "edit-3", store, note: 1, version: 1, sensitive: false },
      { type: "note_restore", opId: "restore-1", store, note: 1, text: "Ana", sensitive: true },
    );
    expect(members.map((frame) => (frame.type === "error" ? frame.code : frame.type))).toEqual(Array(5).fill("invalid_frame"));
  });

  it("forget everything that rests on a source in the order the rules give, cutting the pages, with no note frame, and tell an older connection to list again", async () => {
    const first = await open("sources-forget", NEWER);
    const second = await open("sources-forget", NEWER);
    const older = await open("sources-forget", OLDER);
    const { device, store } = first;
    const lamps = await ask(device, { type: "note_add", opId: "add-1", text: "Ana designs lamps", about: [ana] });
    const moved = await ask(device, { type: "note_add", opId: "add-2", text: "Ana moved to Porto", about: [ana] });
    const sourceOfLamps = citedFirst(lamps, 1);
    const sourceOfMoved = citedFirst(moved, 2);
    // a third fact cites two sources: the first one's and one of its own, so forgetting the first only cuts its citation
    await seed("sources-forget", async (seeded) => {
      await seeded.notes.add("Ana likes tea", 5000, { outside: false, sourceOrigin: { kind: "link", key: "tea" } });
      const kept = await seeded.notes.edit(3, 1, { sources: [{ source: sourceOfLamps }] }, 5001, "sylo");
      expect(kept).toMatchObject({ outcome: "done", note: { version: 2, sources: [{}, { source: sourceOfLamps }] } });
    });
    const page = (
      await ask(device, { type: "page_edit", opId: "page-1", store, subject: ana, version: 0, article: "Ana designs lamps.[^n1]\n\nAna moved to Porto.[^n2]" })
    ).find((frame) => frame.type === "page_result");
    const pageId = page?.type === "page_result" ? (page.page ?? "") : "";
    await heard(second.device);
    await heard(older.device);
    const before = sourcesFrames(await ask(device, { type: "sources_list", requestId: "none" }))[0];
    expect(before).toBeUndefined();

    const forgotten = await ask(device, { type: "source_forget", opId: "forget-1", store, source: sourceOfLamps, facts: 2 });
    // the trimmed fact's other source is told as it is now (the change record names every source a changed fact cited), then the `sources` that follows
    expect(typesOf(forgotten)).toEqual(["notes", "page", "pages", "source", "sources", "note_result"]);
    const [notes, pageFrame, pages, , sources, result] = forgotten;
    expect(notes).toEqual({ type: "notes", store, count: 2, changed: expect.any(Number), after: expect.any(Number), removed: { source: sourceOfLamps } });
    expect(pageFrame).toMatchObject({ type: "page", page: pageId, version: 2, by: "you" });
    expect(pages).toMatchObject({ type: "pages", store, count: 1 });
    expect(sources).toEqual({ type: "sources", store, count: 2, changed: expect.any(Number), after: expect.any(Number), removed: { source: sourceOfLamps } });
    expect(result).toEqual({ type: "note_result", opId: "forget-1", outcome: "done", count: 1 });
    // the other connection of the minor reads the same; an older one the `notes` as a change it did not follow, and the pages, and no source
    expect(await heard(second.device)).toEqual(forgotten.slice(0, -1));
    const told = await heard(older.device);
    expect(typesOf(told)).toEqual(["notes", "page", "pages"]);
    expect(told[0]).toEqual({ type: "notes", store, count: 2, changed: (notes as NotesFrame).changed });
    // what is left: the fact on another source stays, losing the citation and no more; the source is gone for good
    const left = await ask(device, { type: "notes_list", requestId: "notes-1" });
    const listed = left.find((frame) => frame.type === "notes_page");
    expect(listed?.type === "notes_page" ? listed.notes.map((each) => [each.note, each.version, each.sources?.length]) : []).toEqual([
      [3, 3, 1],
      [2, 1, 1],
    ]);
    expect(viewOf(await ask(device, { type: "source_get", requestId: "get-1", source: sourceOfLamps, store }), "get-1")).toMatchObject({ code: "gone" });
    expect(pageOf(await ask(device, { type: "sources_list", requestId: "list-1" }), "list-1").sources.map((each) => each.source)).not.toContain(sourceOfLamps);
    // sent again under the same op it is answered as it was and tells no one; under a new op it finds nothing to forget
    expect(await ask(device, { type: "source_forget", opId: "forget-1", store, source: sourceOfLamps, facts: 2 })).toEqual([result]);
    expect(await heard(second.device)).toEqual([]);
    expect(resultOf(await ask(device, { type: "source_forget", opId: "forget-2", store, source: sourceOfLamps, facts: 0 }), "forget-2")).toEqual({
      type: "note_result",
      opId: "forget-2",
      outcome: "refused",
      code: "gone",
    });
    // under another store's marker, nothing is forgotten
    expect(
      resultOf(await ask(device, { type: "source_forget", opId: "forget-3", store: "another-store", source: sourceOfMoved, facts: 1 }), "forget-3"),
    ).toMatchObject({
      outcome: "refused",
      code: "stale",
    });
    expect(sourcesFrames(await heard(second.device))).toEqual([]);
  });

  it("answer a forget that names another count of facts than the source has with changed, the source as it is, and change nothing; gone and stale come first", async () => {
    const { device, store } = await open("sources-forget-changed", NEWER);
    const other = await open("sources-forget-changed", NEWER);
    const added = await ask(device, { type: "note_add", opId: "add-1", text: "Ana designs lamps", about: [ana] });
    const source = citedFirst(added, 1);
    await heard(other.device);
    const changed = await ask(device, { type: "source_forget", opId: "forget-1", store, source, facts: 2 });
    expect(typesOf(changed)).toEqual(["source", "note_result"]);
    expect(changed[0]).toMatchObject({ type: "source", source, kind: "entry", facts: 1 });
    expect(changed[1]).toEqual({ type: "note_result", opId: "forget-1", outcome: "refused", code: "changed" });
    expect(await heard(other.device)).toEqual([]);
    // nothing was forgotten, and the refusal is not remembered: the same op with the count it has is done
    const done = await ask(device, { type: "source_forget", opId: "forget-1", store, source, facts: 1 });
    expect(resultOf(done, "forget-1")).toEqual({ type: "note_result", opId: "forget-1", outcome: "done", count: 1 });
    // a source not kept is gone whatever count is named; another store's marker is stale before either
    const gone = await ask(device, { type: "source_forget", opId: "forget-2", store, source, facts: 5 });
    expect(gone).toEqual([{ type: "note_result", opId: "forget-2", outcome: "refused", code: "gone" }]);
    const stale = await ask(device, { type: "source_forget", opId: "forget-3", store: "another-store", source: "AAAAAAAAAAAAAAAAAAAAAA", facts: 5 });
    expect(stale).toEqual([{ type: "note_result", opId: "forget-3", outcome: "refused", code: "stale" }]);
  });

  it("tell the sources a removal for good left uncited as gone, after the notes' own frames and before the answer, to every connection of the minor", async () => {
    const { device, store } = await open("sources-swept-wire", NEWER);
    const other = await open("sources-swept-wire", NEWER);
    const older = await open("sources-swept-wire", OLDER);
    await ask(device, { type: "notes_import", opId: "import-1", batch: "batch-1", from: "paste", lines: ["Ana likes tea", "Rex likes walks"] });
    const listed = pageOf(await ask(device, { type: "sources_list", requestId: "list-1" }), "list-1").sources;
    expect(listed).toHaveLength(1);
    await heard(other.device);
    await heard(older.device);
    const removed = await ask(device, { type: "notes_remove", opId: "remove-1", store, batch: "batch-1" });
    expect(typesOf(removed)).toEqual(["notes", "sources", "note_result"]);
    // the change record names the sources a batch removal touched: the `sources` follows what a device holds, and says the source is gone
    expect(removed[1]).toEqual({
      type: "sources",
      store,
      count: 0,
      changed: expect.any(Number),
      after: expect.any(Number),
      removed: { source: listed[0]?.source },
    });
    expect(typesOf(await heard(other.device))).toEqual(["notes", "sources"]);
    expect(typesOf(await heard(older.device))).toEqual(["notes"]);
    expect(viewOf(await ask(device, { type: "source_get", requestId: "get-1", source: listed[0]?.source ?? "", store }), "get-1")).toMatchObject({
      code: "gone",
    });
  });

  it("count source_forget among the sixty ops a minute, answering busy with nothing read or changed", async () => {
    const { device, store } = await open("sources-busy", NEWER);
    const ops: ClientFrame[] = Array.from({ length: NOTE_OPS_A_MINUTE + 1 }, (_, n) => ({
      type: "source_forget",
      opId: `forget-${n}`,
      store,
      source: "AAAAAAAAAAAAAAAAAAAAAA",
      facts: 0,
    }));
    const answered = await ask(device, ...ops);
    const codes = answered.flatMap((frame) => (frame.type === "note_result" ? [frame.code] : []));
    expect(codes).toEqual([...Array(NOTE_OPS_A_MINUTE).fill("gone"), "busy"]);
  });

  it("tell a thread's erasure to every connection: the sources anchored there deleted, the quotes cut from the facts, and the notes listed again", async () => {
    const first = await open("sources-erase", NEWER);
    const older = await open("sources-erase", OLDER);
    const { device, store } = first;
    await ask(device, { type: "send", clientMessageId: "one", text: "The surprise party is on Saturday", thread: "side-1" });
    await seed("sources-erase", async (seeded) => {
      await seeded.notes.add("A party on Saturday", 5000, {
        outside: false,
        sourceOrigin: { kind: "message", thread: "side-1", seq: 1 },
        quote: "The surprise party is on Saturday",
      });
    });
    await heard(older.device);
    const listed = await ask(device, { type: "notes_list", requestId: "notes-1" });
    const held = listed.find((frame) => frame.type === "notes_page");
    expect(held?.type === "notes_page" ? held.notes[0]?.sources : undefined).toEqual([
      { source: expect.any(String), quote: "The surprise party is on Saturday" },
    ]);
    device.send({ type: "erase_thread", thread: "side-1" });
    await device.until((frame) => frame.type === "thread_erased");
    // the erasure first, then the notes listed again, then the sources it turned and the `sources` (rule 369), then the journal's new counts:
    // the entries written in that thread went with it (rules 317 and 323)
    const all = await heard(device);
    expect(typesOf(all)).toEqual(["thread_erased", "notes", "source", "sources", "journal"]);
    const told = all.slice(1);
    expect(told[0]).toEqual({ type: "notes", store, count: 1, changed: expect.any(Number) });
    expect(told[1]).toMatchObject({
      type: "source",
      kind: "message",
      state: "deleted",
      deletedAt: expect.any(Number),
      anchor: { thread: "side-1", seq: 1 },
      facts: 1,
    });
    expect(sourcesFrames(told)[0]).toEqual({ type: "sources", store, count: expect.any(Number), changed: expect.any(Number), after: 0 });
    // the fact stays, its citation without the words
    const after = await ask(device, { type: "notes_list", requestId: "notes-2" });
    const kept = after.find((frame) => frame.type === "notes_page");
    expect(kept?.type === "notes_page" ? kept.notes[0] : undefined).toMatchObject({ text: "A party on Saturday", sources: [{ source: expect.any(String) }] });
    expect(JSON.stringify(kept)).not.toContain("surprise");
    // the strip is a write as a correction is (rule 369): one version on, `by` and `changed` as they were, so the fact isn't new again
    const [before, now] = [held, kept].map((page) => (page?.type === "notes_page" ? page.notes[0] : undefined));
    expect(now?.version).toBe((before?.version ?? 0) + 1);
    expect([now?.by, now?.changed]).toEqual([before?.by, before?.changed]);
    // an older connection hears the erasure and the notes list again, and nothing of sources
    const olderTold = await heard(older.device);
    expect(olderTold.some((frame) => frame.type === "source" || frame.type === "sources")).toBe(false);
    expect(notesFrames(olderTold)).toHaveLength(1);
  });
});

/** Everything a desk's test sees. */
interface Seen {
  readonly sent: ServerFrame[];
  readonly logs: string[];
  rekeys: number;
  forgotten: string[];
  anew: number;
  /** What was told by capability, and what the host was told had moved. */
  readonly cap: { readonly frame: ServerFrame; readonly cap: string; readonly has: boolean }[];
  readonly moved: (string | readonly string[])[];
  /** What the import status desk was asked in a forget, with the facts and state the source held at that moment: the order is the guard. */
  readonly status: string[];
}

async function withDesk(
  name: string,
  run: (
    desk: SourcesDesk,
    seen: Seen,
    store: PlainStore,
    ready: { now: boolean },
    room: { clock: { now: number }; allowances: ReturnType<typeof newAllowances>; storage: DurableObjectStorage },
  ) => Promise<void>,
  sources?: (store: SourceStore) => SourceStore,
): Promise<void> {
  await runInDurableObject(syloStub(env, name), async (_instance, state) => {
    const seen: Seen = { sent: [], logs: [], rekeys: 0, forgotten: [], anew: 0, cap: [], moved: [], status: [] };
    const store = new PlainStore(state.storage, "local");
    const ready = { now: true };
    const clock = { now: Date.now() };
    const allowances = newAllowances();
    const host: SourcesHost = {
      log: (event: LogEvent, fields: LogFields) => seen.logs.push(JSON.stringify({ event, ...fields })),
      storage: state.storage,
      sources: sources === undefined ? store.sources : sources(store.sources),
      marker: () => "store-a",
      now: () => clock.now,
      ready: () => ready.now,
      broadcast: (frame) => seen.sent.push(frame),
      broadcastCap: (frame, cap, has) => seen.cap.push({ frame, cap, has }),
      moved: (which) => seen.moved.push(which),
      importStatus: {
        forgetting: async (source) => {
          const held = await store.sources.get(source);
          seen.status.push(`forgetting facts=${(await store.notes.list({ limit: 50 })).length} state=${held?.state}`);
          return held?.kind === "import";
        },
        forgetDone: async (source) => {
          const held = await store.sources.get(source);
          seen.status.push(`done facts=${(await store.notes.list({ limit: 50 })).length} state=${held?.state}`);
        },
      },
      sendTo: (_socket, frame) => seen.sent.push(frame),
      rekey: () => {
        seen.rekeys += 1;
      },
      changed: () => undefined,
      failed: (error) => {
        throw error;
      },
      allowances,
      tellForgotten: async (source) => {
        seen.forgotten.push(source);
        await desk.tell();
      },
      tellAnew: async () => {
        seen.anew += 1;
      },
    };
    const desk = new SourcesDesk(host);
    await run(desk, seen, store, ready, { clock, allowances, storage: state.storage });
  });
}

function socket(): WebSocket {
  const { webSocket } = new Response(null, { status: 101, webSocket: new WebSocketPair()[0] });
  if (webSocket === null) {
    throw new Error("no socket");
  }
  return webSocket;
}

describe("the person's sources at the desk", () => {
  it("lists and reads nothing past the minute's lists, counted with the notes' and the pages'", async () => {
    await withDesk("sources-desk-lists", async (desk, seen, _store, _ready, room) => {
      for (let n = 0; n < NOTE_LISTS_A_MINUTE - 2; n++) {
        room.allowances.lists.take(room.clock.now);
      }
      await desk.list(socket(), { type: "sources_list", requestId: "list-1" });
      await desk.get(socket(), { type: "source_get", requestId: "get-1", source: "AAAAAAAAAAAAAAAAAAAAAA", store: "store-a" });
      expect(pageOf(seen.sent, "list-1")).toMatchObject({ sources: [], more: false, store: "store-a" });
      expect(viewOf(seen.sent, "get-1")).toEqual({ type: "source_view", requestId: "get-1", code: "gone" });
      await desk.list(socket(), { type: "sources_list", requestId: "list-2" });
      await desk.get(socket(), { type: "source_get", requestId: "get-2", source: "AAAAAAAAAAAAAAAAAAAAAA", store: "store-a" });
      expect(pageOf(seen.sent, "list-2")).toEqual({ type: "sources_page", requestId: "list-2", sources: [], more: false, code: "busy" });
      expect(viewOf(seen.sent, "get-2")).toEqual({ type: "source_view", requestId: "get-2", code: "busy" });
      room.clock.now += 60_000;
      await desk.list(socket(), { type: "sources_list", requestId: "list-3" });
      expect(pageOf(seen.sent, "list-3").code).toBeUndefined();
    });
  });

  it("answers a Sylo without keys with no_keys for every sources frame and asks for a session, reading nothing", async () => {
    await withDesk("sources-desk-locked", async (desk, seen, _store, ready) => {
      ready.now = false;
      await desk.list(socket(), { type: "sources_list", requestId: "list-1" });
      await desk.get(socket(), { type: "source_get", requestId: "get-1", source: "AAAAAAAAAAAAAAAAAAAAAA", store: "store-a" });
      await desk.op(socket(), { type: "source_forget", opId: "forget-1", store: "store-a", source: "AAAAAAAAAAAAAAAAAAAAAA", facts: 0 });
      expect(seen.sent).toEqual([
        { type: "sources_page", requestId: "list-1", sources: [], more: false, code: "no_keys" },
        { type: "source_view", requestId: "get-1", code: "no_keys" },
        { type: "note_result", opId: "forget-1", outcome: "refused", code: "no_keys" },
      ]);
      expect(seen.rekeys).toBe(3);
    });
  });

  it("answers no_keys when the keys go between its check and the store, and when an op remembered is sent again without them", async () => {
    const locked = (sources: SourceStore): SourceStore => over(sources, { forgetFacts: () => Promise.reject(new SealedStoreLocked()) });
    await withDesk(
      "sources-desk-locked-late",
      async (desk, seen) => {
        await desk.op(socket(), { type: "source_forget", opId: "forget-1", store: "store-a", source: "AAAAAAAAAAAAAAAAAAAAAA", facts: 0 });
        expect(seen.sent).toEqual([{ type: "note_result", opId: "forget-1", outcome: "refused", code: "no_keys" }]);
        expect(seen.rekeys).toBe(1);
      },
      locked,
    );
    await withDesk("sources-desk-remembered-locked", async (desk, seen, store, ready) => {
      const made = await store.sources.sourceFor({ kind: "link", key: "k" }, 1000);
      await desk.op(socket(), { type: "source_forget", opId: "forget-1", store: "store-a", source: made.source, facts: 0 });
      expect(seen.sent.map((frame) => frame.type)).toEqual(["sources", "note_result"]);
      expect(seen.sent.at(-1)).toEqual({ type: "note_result", opId: "forget-1", outcome: "done", count: 0 });
      ready.now = false;
      seen.sent.length = 0;
      await desk.op(socket(), { type: "source_forget", opId: "forget-1", store: "store-a", source: made.source, facts: 0 });
      expect(seen.sent).toEqual([{ type: "note_result", opId: "forget-1", outcome: "refused", code: "no_keys" }]);
    });
  });

  it("tells a change of more sources than it sends frames for by a `sources` that follows nothing, so each device lists again", async () => {
    await withDesk("sources-desk-many", async (desk, seen, store) => {
      const ids: string[] = [];
      for (let n = 0; n < MAX_SOURCES_TOLD + 1; n++) {
        ids.push((await store.sources.sourceFor({ kind: "link", key: `link-${n}` }, 1000 + n)).source);
      }
      desk.touch(ids.slice(0, MAX_SOURCES_TOLD));
      await desk.tell();
      expect(seen.sent.filter((frame) => frame.type === "source")).toHaveLength(MAX_SOURCES_TOLD);
      expect(sourcesFrames(seen.sent)).toEqual([{ type: "sources", store: "store-a", count: MAX_SOURCES_TOLD + 1, changed: expect.any(Number), after: 0 }]);
      seen.sent.length = 0;
      desk.touch(ids);
      await desk.tell();
      expect(seen.sent.map((frame) => frame.type)).toEqual(["sources"]);
      expect(sourcesFrames(seen.sent)[0]).not.toHaveProperty("after");
      seen.sent.length = 0;
      // a change the notes can't name is told the same way
      desk.touch("all");
      await desk.tell();
      expect(sourcesFrames(seen.sent)[0]).not.toHaveProperty("after");
    });
  });

  it("tells again, with no `after`, when the store made room by removing sources nothing cited", async () => {
    let pruned = 0;
    const counting = (sources: SourceStore): SourceStore => over(sources, { pruned: () => pruned });
    await withDesk(
      "sources-desk-pruned",
      async (desk, seen, store) => {
        const made = await store.sources.sourceFor({ kind: "link", key: "a" }, 1000);
        desk.touch([made.source]);
        await desk.tell();
        expect(seen.sent.map((frame) => frame.type)).toEqual(["source", "sources"]);
        expect(sourcesFrames(seen.sent)[0]).toHaveProperty("after", 0);
        seen.sent.length = 0;
        // the store removed two to make room for the fact that came: nothing is named, each device lists again
        desk.touch([made.source]);
        pruned = 2;
        await desk.tell();
        expect(seen.sent.map((frame) => frame.type)).toEqual(["sources"]);
        expect(sourcesFrames(seen.sent)[0]).not.toHaveProperty("after");
      },
      counting,
    );
  });

  it("gives the notes written before sources their citations once, before they are listed, and has every client list the notes and the sources again", async () => {
    let calls = 0;
    const lagging = (sources: SourceStore): SourceStore =>
      over(sources, {
        backfill: async () => {
          calls += 1;
          return calls === 1 ? { notes: 2, sources: 1 } : { notes: 0, sources: 0 };
        },
      });
    await withDesk(
      "sources-desk-backfill",
      async (desk, seen) => {
        await desk.backfilled();
        await desk.backfilled();
        expect(calls).toBe(1);
        expect(seen.anew).toBe(1);
        expect(seen.sent.map((frame) => frame.type)).toEqual(["sources"]);
        expect(sourcesFrames(seen.sent)[0]).toEqual({ type: "sources", store: "store-a", count: 0, changed: expect.any(Number) });
        expect(sourcesFrames(seen.sent)[0]?.changed).toBeGreaterThan(0);
        expect(sourcesFrames(seen.sent)[0]).not.toHaveProperty("after");
        expect(seen.logs).toEqual([JSON.stringify({ event: "sources.backfill", notes: 2, sources: 1 })]);
      },
      lagging,
    );
  });

  it("does not run the backfill while it holds no keys, and runs it once they come", async () => {
    let calls = 0;
    const counted = (sources: SourceStore): SourceStore =>
      over(sources, {
        backfill: async () => {
          calls += 1;
          return { notes: 0, sources: 0 };
        },
      });
    await withDesk(
      "sources-desk-backfill-locked",
      async (desk, _seen, _store, ready) => {
        ready.now = false;
        await desk.backfilled();
        expect(calls).toBe(0);
        ready.now = true;
        await desk.backfilled();
        await desk.backfilled();
        expect(calls).toBe(1);
      },
      counted,
    );
  });

  it("tells a forgotten import as a source to the connections that keep tombstones and as a removal to the rest, and tells the host what moved (G9)", async () => {
    await withDesk("sources-desk-tombstone", async (desk, seen, store) => {
      const imported = await store.notes.importLines("batch-t", "chatgpt", ["Vegetarian", "Shoe size 42"], 1000);
      const first = imported.outcome === "done" ? imported.notes[0] : undefined;
      const source = first?.sources?.[0]?.source ?? "";
      expect(source).not.toBe("");
      await store.sources.amend(source, {
        hasBody: true,
        extraction: {
          state: "done",
          chunks: 1,
          done: 1,
          facts: 2,
          same: 0,
          leftOut: 0,
          dropped: 0,
          skipped: { not_about_you: 0, instruction: 0, question: 0, chatter: 0 },
        },
        status: { phase: "brought", title: "Imported your ChatGPT history", line: "2 new facts", counts: { facts: 2 }, reading: { began: 500, ended: 900 } },
      });
      await desk.op(socket(), { type: "source_forget", opId: "forget-t", store: "store-a", source, facts: 2 });
      const withIt = seen.cap.filter((each) => each.has).map((each) => each.frame);
      const without = seen.cap.filter((each) => !each.has).map((each) => each.frame);
      // a connection that keeps tombstones is told the source as it stands now, then the list with no removal
      expect(withIt.map((frame) => frame.type)).toEqual(["source", "sources"]);
      expect(withIt[0]).toMatchObject({ type: "source", source, state: "forgotten" });
      // the tombstone carries its own status, made in the step that forgot: the fixed words and the span of the reading, no count
      expect(withIt[0]).toMatchObject({ status: { phase: "forgotten", quiet: true, later: "Forgotten later", reading: { began: 500, ended: 900 } } });
      expect((withIt[0] as unknown as { status: object }).status).not.toHaveProperty("counts");
      expect(JSON.stringify(withIt[0])).not.toContain("Vegetarian");
      expect(withIt[1]).not.toHaveProperty("removed");
      // one that does not hears what it always heard: the list with the source removed
      expect(without).toEqual([expect.objectContaining({ type: "sources", removed: { source } })]);
      // and the host is told what moved, so the Journal's lines can be said again
      expect(seen.moved).toEqual(["all"]);
      // the status desk is asked for `forgetting` before the first fact goes, and to settle once the source is a tombstone (E4)
      expect(seen.status).toEqual(["forgetting facts=2 state=kept", "done facts=0 state=forgotten"]);
    });
  });

  it("settles the status again when a forget is refused as changed, and when the store fails in the middle: nothing is left saying forgetting (E4)", async () => {
    await withDesk("sources-desk-forget-refused", async (desk, seen, store) => {
      const imported = await store.notes.importLines("batch-r", "chatgpt", ["Vegetarian", "Shoe size 42"], 1000);
      const source = (imported.outcome === "done" ? imported.notes[0] : undefined)?.sources?.[0]?.source ?? "";
      expect(source).not.toBe("");
      // the person was shown 5 facts and it holds 2: the forget is refused, and the status is asked to settle
      await desk.op(socket(), { type: "source_forget", opId: "forget-r", store: "store-a", source, facts: 5 });
      expect(seen.sent.find((frame) => frame.type === "note_result")).toMatchObject({ opId: "forget-r", outcome: "refused", code: "changed" });
      expect(seen.status).toEqual(["forgetting facts=2 state=kept", "done facts=2 state=kept"]);
    });
    await withDesk(
      "sources-desk-forget-failed",
      async (desk, seen, store) => {
        const imported = await store.notes.importLines("batch-f", "chatgpt", ["Vegetarian"], 1000);
        const source = (imported.outcome === "done" ? imported.notes[0] : undefined)?.sources?.[0]?.source ?? "";
        await expect(desk.op(socket(), { type: "source_forget", opId: "forget-f", store: "store-a", source, facts: 1 })).rejects.toThrow("the store failed");
        expect(seen.status).toEqual(["forgetting facts=1 state=kept", "done facts=1 state=kept"]);
      },
      (inner) => over(inner, { forgetFacts: async () => Promise.reject(new Error("the store failed")) }),
    );
  });

  it("tells a source the store removed on its own because nothing cites it, with the time before, one frame for each, and the sender no more", async () => {
    let swept: readonly string[] = [];
    const drained = (sources: SourceStore): SourceStore =>
      over(sources, {
        swept: () => {
          const ids = swept;
          swept = [];
          return ids;
        },
      });
    await withDesk(
      "sources-desk-swept",
      async (desk, seen, store, _ready, room) => {
        const first = await store.sources.sourceFor({ kind: "link", key: "one" }, 1000);
        const second = await store.sources.sourceFor({ kind: "link", key: "two" }, 1000);
        await desk.tell();
        expect(seen.sent).toEqual([]);
        swept = [first.source];
        await desk.tell();
        expect(seen.sent).toEqual([{ type: "sources", store: "store-a", count: 2, changed: expect.any(Number), after: 0, removed: { source: first.source } }]);
        const lastChanged = (seen.sent[0] as { changed: number }).changed;
        seen.sent.length = 0;
        room.clock.now = lastChanged;
        swept = [first.source, second.source];
        await desk.tell();
        const told = seen.sent as { changed: number; after?: number; removed?: { source: string } }[];
        expect(told.map((frame) => frame.removed?.source)).toEqual([first.source, second.source]);
        expect(told[0]?.after).toBe(lastChanged);
        expect(told[1]?.after).toBe(told[0]?.changed);
        expect(told[1]?.changed).toBeGreaterThan(told[0]?.changed ?? 0);
        // nothing swept, nothing touched: nothing is told
        seen.sent.length = 0;
        await desk.tell();
        expect(seen.sent).toEqual([]);
      },
      drained,
    );
  });

  it("remembers a done op for a day and no longer, and the newest ops alone", async () => {
    await withDesk("sources-desk-memory", async (desk, seen, store, _ready, room) => {
      const made = await store.sources.sourceFor({ kind: "link", key: "k" }, 1000);
      const frame = { type: "source_forget", opId: "forget-1", store: "store-a", source: made.source, facts: 0 } as const;
      await desk.op(socket(), frame);
      expect(seen.sent.at(-1)).toEqual({ type: "note_result", opId: "forget-1", outcome: "done", count: 0 });
      // sent again, it is answered as it was and the source is not looked for again
      await desk.op(socket(), frame);
      expect(seen.sent.at(-1)).toEqual({ type: "note_result", opId: "forget-1", outcome: "done", count: 0 });
      // a day after, it is an op never seen: the source it forgot is gone
      room.clock.now += 24 * 60 * 60_000 + 1;
      await desk.op(socket(), frame);
      expect(seen.sent.at(-1)).toEqual({ type: "note_result", opId: "forget-1", outcome: "refused", code: "gone" });
      // past the most remembered, the oldest go first
      for (let n = 0; n < NOTE_OPS_REMEMBERED; n++) {
        room.storage.sql.exec("INSERT INTO source_ops (op, at, result) VALUES (?, ?, ?)", `old-${n}`, room.clock.now - 1000 + (n % 100), "{}");
      }
      const next = await store.sources.sourceFor({ kind: "link", key: "k2" }, 1000);
      await desk.op(socket(), { type: "source_forget", opId: "forget-2", store: "store-a", source: next.source, facts: 0 });
      expect(seen.sent.at(-1)).toMatchObject({ outcome: "done" });
      const kept = room.storage.sql
        .exec("SELECT op FROM source_ops")
        .toArray()
        .map((row) => row.op);
      expect(kept).toHaveLength(NOTE_OPS_REMEMBERED);
      expect(kept).toContain("forget-2");
      expect(kept).not.toContain("old-0");
    });
  });

  it("remembers a forget in the store's own step: when the record cannot be written, the forgetting is undone with it, and the retry is done", async () => {
    await withDesk("sources-desk-atomic", async (desk, seen, store, _ready, room) => {
      const made = await store.notes.add("Ana designs lamps", 1000, { outside: false, sourceOrigin: { kind: "link", key: "k" } });
      const source = (made.sources ?? [])[0]?.source ?? "";
      const frame = { type: "source_forget" as const, opId: "forget-1", store: "store-a", source, facts: 1 };
      room.storage.sql.exec("CREATE TRIGGER no_ops BEFORE INSERT ON source_ops BEGIN SELECT RAISE(ABORT, 'crash'); END");
      await expect(desk.op(socket(), frame)).rejects.toThrow();
      // Nothing was forgotten: the fact and its source stand, and no answer was sent.
      expect(await store.notes.count()).toBe(1);
      expect(await store.sources.get(source)).toBeDefined();
      expect(seen.sent.some((sent) => sent.type === "note_result")).toBe(false);
      room.storage.sql.exec("DROP TRIGGER no_ops");
      await desk.op(socket(), frame);
      expect(seen.sent.at(-1)).toEqual({ type: "note_result", opId: "forget-1", outcome: "done", count: 1 });
      // The record and the forgetting came together: sent again, it is answered as it was and not `gone`.
      await desk.op(socket(), frame);
      expect(seen.sent.at(-1)).toEqual({ type: "note_result", opId: "forget-1", outcome: "done", count: 1 });
    });
  });

  it("puts no source's id, kind, anchor or title in a log line, whatever it answers", async () => {
    await withDesk("sources-desk-logs", async (desk, seen, store) => {
      const made = await store.sources.sourceFor({ kind: "zz_canary_kind", key: "k", title: "Canary title 91" }, 1000);
      const to = socket();
      await desk.list(to, { type: "sources_list", requestId: "list-1" });
      await desk.get(to, { type: "source_get", requestId: "get-1", source: made.source, store: "store-a" });
      await desk.op(to, { type: "source_forget", opId: "forget-1", store: "store-a", source: made.source, facts: 0 });
      await desk.op(to, { type: "source_forget", opId: "forget-2", store: "other", source: made.source, facts: 0 });
      expect(seen.logs.length).toBeGreaterThan(3);
      expect(seen.logs.join("\n")).not.toMatch(/zz_canary_kind|Canary|91/);
      expect(seen.logs.join("\n")).not.toContain(made.source);
    });
  });
});
