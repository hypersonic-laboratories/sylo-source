// The person's notes over the wire, in workerd (client protocol, rules 137 to 153): a dev user's Sylo, whose store is plaintext, lists them a
// page at a time, carries each op out once, tells every connection of each change in one order, and bounds what a device can ask of it. The
// sealed Sylo's side (no keys, the backend, a storage read back) is in notes-sealed.test.ts.

import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { NO_CARDS } from "@sylo/cli/context";
import type { StreamFn } from "@sylo/loop/agent-run";
import {
  type KeepingRead,
  MAX_NOTES,
  NOTES_BASE,
  type Note,
  type NoteStore,
  MAX_IMPORT_LINES as STORE_IMPORT_LINES,
  MAX_NOTE_TEXT as STORE_NOTE_TEXT,
  MAX_NOTE_TOPIC as STORE_NOTE_TOPIC,
} from "@sylo/loop/store";
import { type ScriptedModel, scriptedModel, splitModel } from "@sylo/loop/testing";
import { decodeServerFrame, encodeServerFrame } from "@sylo/protocol/client/codec";
import {
  type ClientFrame,
  MAX_FRAME_BYTES,
  MAX_IMPORT_LINES,
  MAX_NOTE_TEXT,
  MAX_NOTE_TOPIC,
  NOTE_SUBJECTS_MINOR,
  type NoteFrame,
  type NoteResultFrame,
  type NotesFrame,
  type NotesPageFrame,
  type ServerFrame,
} from "@sylo/protocol/client/frames";
import type { WorkSource } from "@sylo/protocol/client/work-source";
import { LEGACY_SOURCE } from "@sylo/protocol/client/work-source";
import { utf8Length } from "@sylo/protocol/json";
import { afterEach, describe, expect, it, vi } from "vitest";
import { commandNotesOf, doContext } from "./cli/context.ts";
import { InOrder } from "./in-order.ts";
import {
  MEMORY_UPKEEP,
  NOTE_LISTS_A_MINUTE,
  NOTE_OP_MEMORY_MS,
  NOTE_OPS_A_MINUTE,
  NOTE_OPS_REMEMBERED,
  NotesDesk,
  type NotesHost,
  type NoteWork,
} from "./notes.ts";
import { PlainStore } from "./plain-store.ts";
import { syloStub } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";
import { keptByKeeper } from "./test-kept.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
// Your Sylo's turns and runs call scripted models instead of the network.
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const WAIT_MS = 20_000;

/** `desk.announcing(work)`: the desk is `keptByKeeper`'s (`withDesk`), so a turn's or a task's adds and word changes carry the fact the one writer kept, resting on the work's own message. */
function announcing(desk: NotesDesk, work: NoteWork): ReturnType<NotesDesk["announcing"]> {
  return desk.announcing(work);
}

/** A device on a connection of `minor` whose sync is read: the marker its `notes` named, when it got one. */
async function open(name: string, minor = 7): Promise<{ readonly device: Device; readonly store: string; readonly sync: ServerFrame[] }> {
  const device = await connect(name);
  const sync = await device.open(0, minor);
  const named = sync.find((frame) => frame.type === "notes");
  return { device, store: named?.type === "notes" ? named.store : "", sync };
}

/** Sends `frames` and returns everything your Sylo sent this connection in answer, in order. */
function ask(device: Device, ...frames: ClientFrame[]): Promise<ServerFrame[]> {
  device.send(...frames);
  return device.drain();
}

function types(frames: readonly ServerFrame[]): string[] {
  return frames.map((frame) => frame.type);
}

function resultOf(frames: readonly ServerFrame[]): NoteResultFrame {
  const found = frames.findLast((frame) => frame.type === "note_result");
  if (found?.type !== "note_result") {
    throw new Error(`no note_result among ${types(frames).join(", ")}`);
  }
  return found;
}

function pageOf(frames: readonly ServerFrame[]): NotesPageFrame {
  const found = frames.find((frame) => frame.type === "notes_page");
  if (found?.type !== "notes_page") {
    throw new Error(`no notes_page among ${types(frames).join(", ")}`);
  }
  return found;
}

function changesOf(frames: readonly ServerFrame[]): NoteFrame[] {
  return frames.filter((frame) => frame.type === "note");
}

/** The note frames as they were before 1.29 weighed and sourced them: the members that tests of facts (notes-facts.test.ts) own are left off. */
function bareChangesOf(frames: readonly ServerFrame[]): unknown[] {
  return changesOf(frames).map((frame) => {
    const { sources: _sources, confidence: _confidence, importance: _importance, ...rest } = frame;
    return rest;
  });
}

function countsOf(frames: readonly ServerFrame[]): NotesFrame[] {
  return frames.filter((frame) => frame.type === "notes");
}

/** Adds a note from `device` and returns its id. */
async function add(device: Device, opId: string, text: string, topic?: string): Promise<number> {
  const [id] = resultOf(await ask(device, { type: "note_add", opId, text, ...(topic === undefined ? {} : { topic }) })).notes ?? [];
  if (id === undefined) {
    throw new Error("the note wasn't added");
  }
  return id;
}

/** Notes named as a device that saw each at its first version names them. */
function seen(...ids: number[]): { note: number; version: number }[] {
  return ids.map((note) => ({ note, version: 1 }));
}

async function listed(device: Device, requestId = "list"): Promise<{ readonly note: number; readonly version: number; readonly text: string }[]> {
  return pageOf(await ask(device, { type: "notes_list", requestId })).notes.map(({ note, version, text }) => ({ note, version, text }));
}

describe("the person's notes over the wire", () => {
  it("names the store, the count and the latest change in the sync of a connection of minor 7, and nothing to an older one", async () => {
    const { sync, store } = await open("notes-sync");
    expect(types(sync)).toEqual(["welcome", "presence", "hosts", "notes"]);
    expect(sync.at(-1)).toEqual({ type: "notes", store: expect.stringMatching(/^[A-Za-z0-9_-]{22}$/), count: 0, changed: 0 });
    const older = await open("notes-sync", 6);
    expect(types(older.sync)).toEqual(["welcome", "presence", "hosts"]);
    // The marker is the store's for as long as its ids mean the same: every connection reads the same one.
    expect((await open("notes-sync")).store).toBe(store);
  });

  it("keeps a device's note and tells every connection that reads notes, the sender first of its answer", async () => {
    const { device } = await open("notes-add");
    const { device: other } = await open("notes-add");
    const { device: older } = await open("notes-add", 6);
    const before = Date.now();
    const answered = await ask(device, { type: "note_add", opId: "op-1", text: "  The spare key is with Ana  ", topic: "Home" });
    expect(types(answered)).toEqual(["note", "notes", "note_result"]);
    const kept = { type: "note", note: 1, version: 1, at: expect.any(Number), by: "you", text: "The spare key is with Ana", topic: "Home", cause: "device" };
    expect(answered[0]).toEqual(kept);
    expect(answered[1]).toEqual({ type: "notes", store: expect.any(String), count: 1, changed: expect.any(Number), after: 0 });
    expect(answered[2]).toEqual({ type: "note_result", opId: "op-1", outcome: "done", notes: [1] });
    expect(countsOf(answered)[0]?.changed).toBeGreaterThanOrEqual(before);
    // The other device reads the same change, and no answer; a connection of minor 6 reads nothing of it.
    expect(await other.drain()).toEqual(answered.slice(0, 2));
    expect(await older.drain()).toEqual([]);
    // A device's op never says who wrote the note: the frame has no member for it.
    device.sendText('{"v":1,"type":"note_add","opId":"op-2","text":"Mine","by":"sylo"}');
    expect(types(await device.drain())).toEqual(["error"]);
    expect(await listed(device)).toEqual([{ note: 1, version: 1, text: "The spare key is with Ana" }]);
  });

  it("gives every change a later time than the one before, and each notes the one it follows", async () => {
    const { device } = await open("notes-changed");
    vi.setSystemTime(Date.UTC(2026, 9, 6, 12, 0, 0));
    const frames = [
      ...(await ask(device, { type: "note_add", opId: "op-1", text: "one" })),
      ...(await ask(device, { type: "note_add", opId: "op-2", text: "two" })),
      ...(await ask(device, { type: "note_add", opId: "op-3", text: "three" })),
    ];
    const counts = countsOf(frames);
    // Three changes in the same millisecond still get three times, each naming the one before.
    expect(counts.map((count) => count.changed)).toEqual([Date.now(), Date.now() + 1, Date.now() + 2]);
    expect(counts.map((count) => count.after)).toEqual([0, Date.now(), Date.now() + 1]);
    expect(counts.map((count) => count.count)).toEqual([1, 2, 3]);
    // A connection that opens now reads the latest in its sync, with no `after`.
    expect((await open("notes-changed")).sync.at(-1)).toEqual({ type: "notes", store: expect.any(String), count: 3, changed: Date.now() + 2 });
  });

  it("lists a page at a time, newest first, 50 notes at most, and the next page below an id of its store", async () => {
    const { device, store } = await open("notes-pages");
    const lines = (from: number) => Array.from({ length: MAX_IMPORT_LINES }, (_, index) => `line ${from + index}`);
    await ask(device, { type: "notes_import", opId: "import-1", batch: "batch-1", from: "paste", lines: lines(1) });
    await ask(device, { type: "notes_import", opId: "import-2", batch: "batch-1", from: "paste", lines: lines(51) });
    await add(device, "op-1", "the newest");
    const first = pageOf(await ask(device, { type: "notes_list", requestId: "list-1" }));
    expect(first).toMatchObject({ requestId: "list-1", more: true, store });
    expect(first.notes.map((note) => note.note)).toEqual(Array.from({ length: 50 }, (_, index) => 101 - index));
    expect(first.notes[0]).toEqual({ note: 101, version: 1, at: expect.any(Number), by: "you", text: "the newest" });
    expect(first.notes[1]).toEqual({ note: 100, version: 1, at: expect.any(Number), by: "import", text: "line 100", from: "paste", batch: "batch-1" });
    const second = pageOf(await ask(device, { type: "notes_list", requestId: "list-2", before: 52, store }));
    expect(second.notes.map((note) => note.note)).toEqual(Array.from({ length: 50 }, (_, index) => 51 - index));
    expect(second.more).toBe(true);
    const last = pageOf(await ask(device, { type: "notes_list", requestId: "list-3", before: 2, store }));
    expect(last).toEqual({ type: "notes_page", requestId: "list-3", notes: [expect.objectContaining({ note: 1, text: "line 1" })], more: false, store });
    expect(pageOf(await ask(device, { type: "notes_list", requestId: "list-4", before: 1, store }))).toMatchObject({ notes: [], more: false, store });
  });

  it("cuts a page at 16000 code points, so the widest page fits a frame, and the pages together hold every note", async () => {
    const { device, store } = await open("notes-wide");
    // Every code point a six-byte escape on the wire, between two letters so nothing is trimmed away: the most bytes a note's words take.
    const widest = (index: number) => `${index}${"\u0001".repeat(MAX_NOTE_TEXT - 2)}x`;
    for (const batch of [0, 1, 2]) {
      const lines = Array.from({ length: 8 }, (_, index) => widest(index));
      const answered = await ask(device, { type: "notes_import", opId: `import-${batch}`, batch: `batch-${batch}`, from: "file", lines });
      expect(resultOf(answered)).toMatchObject({ outcome: "done", same: batch === 0 ? 0 : 8 });
    }
    // Sent again under other batches, the same lines add nothing: 8 notes of 2000 code points, and a short one.
    await add(device, "op-1", "short");
    const texts = device.texts.length;
    const first = pageOf(await ask(device, { type: "notes_list", requestId: "list-1" }));
    expect(first.notes.map((note) => note.note)).toEqual([9, 8, 7, 6, 5, 4, 3, 2]);
    expect(first.more).toBe(true);
    const rest = pageOf(await ask(device, { type: "notes_list", requestId: "list-2", before: 2, store }));
    expect(rest.notes.map((note) => note.note)).toEqual([1]);
    expect(rest.more).toBe(false);
    const sizes = device.texts.slice(texts).map((text) => utf8Length(text));
    expect(Math.max(...sizes)).toBeGreaterThan(80_000);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(MAX_FRAME_BYTES);
    // Every frame the import made the server send fits too.
    expect(Math.max(...device.texts.map((text) => utf8Length(text)))).toBeLessThanOrEqual(MAX_FRAME_BYTES);
  });

  it("corrects a note from the version the person corrected, and refuses one made from an older copy with the note as it is", async () => {
    const { device, store } = await open("notes-edit");
    const { device: other } = await open("notes-edit");
    const id = await add(device, "op-1", "The spare key is with Ana", "Home");
    await other.drain();
    const corrected = await ask(device, { type: "note_edit", opId: "op-2", store, note: id, version: 1, text: "The spare key is with Ben" });
    expect(types(corrected)).toEqual(["note", "notes", "note_result"]);
    expect(corrected[0]).toEqual({
      type: "note",
      note: id,
      version: 2,
      at: expect.any(Number),
      by: "you",
      text: "The spare key is with Ben",
      changed: expect.any(Number),
      topic: "Home",
      cause: "device",
    });
    expect(resultOf(corrected)).toEqual({ type: "note_result", opId: "op-2", outcome: "done", notes: [id] });
    // A device's own change carries no words before, to the device that asked or to any other.
    expect(await other.drain()).toEqual(corrected.slice(0, 2));
    expect(JSON.stringify([...device.texts, ...other.texts])).not.toContain('"was"');

    // The other device corrects from the copy it had before: nothing changes, it alone is shown the note as it is, and then refused.
    const late = await ask(other, { type: "note_edit", opId: "op-3", store, note: id, version: 1, text: "The spare key is lost" });
    expect(types(late)).toEqual(["note", "note_result"]);
    expect(late[0]).toEqual({ ...corrected[0], cause: undefined });
    expect(late[0]).not.toHaveProperty("cause");
    expect(resultOf(late)).toEqual({ type: "note_result", opId: "op-3", outcome: "refused", code: "changed" });
    expect(await device.drain()).toEqual([]);
    expect(await listed(device)).toEqual([{ note: id, version: 2, text: "The spare key is with Ben" }]);

    // A topic alone, and taken away; the same again changes nothing, tells no one, and is done all the same.
    const labelled = await ask(device, { type: "note_edit", opId: "op-4", store, note: id, version: 2, topic: "" });
    expect(changesOf(labelled)[0]).not.toHaveProperty("topic");
    expect(changesOf(labelled)[0]).toMatchObject({ version: 3, by: "you" });
    const same = await ask(device, { type: "note_edit", opId: "op-5", store, note: id, version: 3, text: "The spare key is with Ben" });
    expect(same).toEqual([{ type: "note_result", opId: "op-5", outcome: "done", notes: [id] }]);
    expect(await other.drain()).toEqual(labelled.slice(0, 2));
    expect(resultOf(await ask(device, { type: "note_edit", opId: "op-6", store, note: 99, version: 1, text: "Never was" }))).toMatchObject({ code: "gone" });
  });

  it("removes notes by id, passes over one already gone, and puts one back within ten minutes with the device's words", async () => {
    const { device, store } = await open("notes-remove");
    const { device: other } = await open("notes-remove");
    await add(device, "op-1", "one");
    await add(device, "op-2", "two", "Home");
    await add(device, "op-3", "three");
    await other.drain();
    const at = Date.UTC(2026, 9, 6, 12, 0, 0);
    vi.setSystemTime(at);
    const removed = await ask(device, { type: "notes_remove", opId: "op-4", store, notes: seen(3, 2, 9) });
    expect(types(removed)).toEqual(["note", "note", "notes", "note_result"]);
    expect(changesOf(removed)).toEqual([
      { type: "note", note: 2, version: 2, gone: at, cause: "device" },
      { type: "note", note: 3, version: 2, gone: at, cause: "device" },
    ]);
    expect(countsOf(removed)[0]).toMatchObject({ count: 1 });
    expect(resultOf(removed)).toEqual({ type: "note_result", opId: "op-4", outcome: "done", notes: [2, 3] });
    expect(await other.drain()).toEqual(removed.slice(0, 3));
    // No word of a removed note travels with its removal.
    expect(JSON.stringify(removed)).not.toContain("two");
    // Removing them again is done, names none, and tells no one.
    expect(await ask(device, { type: "notes_remove", opId: "op-5", store, notes: seen(2, 3) })).toEqual([
      { type: "note_result", opId: "op-5", outcome: "done", notes: [] },
    ]);
    expect(resultOf(await ask(device, { type: "note_edit", opId: "op-6", store, note: 2, version: 2, text: "back?" }))).toMatchObject({ code: "gone" });
    // A note that is gone is passed over whatever the notes beside it are at: the one below it, corrected since, is not taken for it.
    await ask(device, { type: "note_edit", opId: "op-6a", store, note: 1, version: 1, text: "one, corrected" });
    expect(resultOf(await ask(device, { type: "notes_remove", opId: "op-6b", store, notes: seen(2) }))).toMatchObject({ outcome: "done", notes: [] });

    vi.setSystemTime(at + 599_999);
    const back = await ask(device, { type: "note_restore", opId: "op-7", store, note: 2, text: "two, as I remember it", topic: "Home" });
    expect(changesOf(back)).toEqual([
      { type: "note", note: 2, version: 3, at: expect.any(Number), by: "you", text: "two, as I remember it", topic: "Home", cause: "device" },
    ]);
    expect(resultOf(back)).toEqual({ type: "note_result", opId: "op-7", outcome: "done", notes: [2] });
    // At ten minutes the other one is gone for good.
    vi.setSystemTime(at + 600_000);
    expect(await ask(device, { type: "note_restore", opId: "op-8", store, note: 3, text: "three" })).toEqual([
      { type: "note_result", opId: "op-8", outcome: "refused", code: "gone" },
    ]);
    expect(await listed(device)).toEqual([
      { note: 2, version: 3, text: "two, as I remember it" },
      { note: 1, version: 2, text: "one, corrected" },
    ]);
  });

  it("removes none of the notes a device names when one of them is no longer at the version the person saw, and shows it as it is", async () => {
    const { device, store } = await open("notes-remove-seen");
    const { device: other } = await open("notes-remove-seen");
    await add(device, "op-1", "one");
    await add(device, "op-2", "two");
    await add(device, "op-3", "three");
    // Another device corrects the second note; this one still shows it as it was.
    await ask(other, { type: "note_edit", opId: "op-4", store, note: 2, version: 1, text: "two, corrected" });
    await device.drain();
    const refused = await ask(device, { type: "notes_remove", opId: "op-5", store, notes: seen(1, 2, 3) });
    expect(refused).toEqual([
      { type: "note", note: 2, version: 2, at: expect.any(Number), by: "you", text: "two, corrected", changed: expect.any(Number) },
      { type: "note_result", opId: "op-5", outcome: "refused", code: "changed" },
    ]);
    // Nothing went, not even the two it named rightly, and no other connection heard of it.
    expect(await other.drain()).toEqual([]);
    expect((await listed(device)).map((note) => note.note)).toEqual([3, 2, 1]);
    // A version the note never had is refused the same way: an id alone removes nothing.
    expect(resultOf(await ask(device, { type: "notes_remove", opId: "op-6", store, notes: [{ note: 3, version: 7 }] }))).toMatchObject({ code: "changed" });
    // With the version it is at now, the same notes go; the refused op wasn't remembered, so its id serves.
    const done = await ask(device, {
      type: "notes_remove",
      opId: "op-5",
      store,
      notes: [
        { note: 1, version: 1 },
        { note: 2, version: 2 },
        { note: 3, version: 1 },
      ],
    });
    expect(resultOf(done)).toEqual({ type: "note_result", opId: "op-5", outcome: "done", notes: [1, 2, 3] });
    // A note put back is at a later version than the one the device saw removed: its old version removes it no more.
    await ask(device, { type: "note_restore", opId: "op-7", store, note: 3, text: "three, back" });
    expect(resultOf(await ask(device, { type: "notes_remove", opId: "op-8", store, notes: seen(3) }))).toMatchObject({ outcome: "refused", code: "changed" });
    expect((await listed(device)).map((note) => `${note.note} v${note.version}`)).toEqual(["3 v3"]);
  });

  it("removes 100 notes at once or none of them, shows only the one that differs, and says a removal of 2000 for good in one frame", async () => {
    const name = "notes-remove-wide";
    const { device, store } = await open(name);
    const { device: other } = await open(name);
    // The widest words a note holds, four bytes a code point, so each frame is as long as it gets.
    const wide = "\u{1f511}".repeat(MAX_NOTE_TEXT);
    await runInDurableObject(syloStub(env, name), async (_instance, state) => {
      const notes = new PlainStore(state.storage, "local").notes;
      for (let index = 0; index < NOTES_BASE; index++) {
        await notes.add(index < 100 ? wide : `note ${index}`, Date.now(), { outside: false });
      }
    });
    await ask(other, { type: "note_edit", opId: "op-1", store, note: 57, version: 1, topic: "Changed since" });
    await device.drain();
    const hundred = Array.from({ length: 100 }, (_, index) => ({ note: index + 1, version: 1 }));
    const refused = await ask(device, { type: "notes_remove", opId: "op-2", store, notes: hundred });
    expect(refused.map((frame) => (frame.type === "note" ? `note ${frame.note} v${frame.version} ${frame.cause}` : frame.type))).toEqual([
      "note 57 v2 undefined",
      "note_result",
    ]);
    expect(resultOf(refused)).toMatchObject({ outcome: "refused", code: "changed" });
    expect(await other.drain()).toEqual([]);
    expect((await open(name)).sync.at(-1)).toMatchObject({ type: "notes", count: NOTES_BASE });
    // At the versions they are at, all 100 go in one op: a hundred frames that hold no word, one `notes`, one answer naming each.
    const seenNow = hundred.map((named) => (named.note === 57 ? { note: 57, version: 2 } : named));
    const texts = device.texts.length;
    const removed = await ask(device, { type: "notes_remove", opId: "op-3", store, notes: seenNow });
    expect(types(removed)).toEqual([...Array(100).fill("note"), "notes", "note_result"]);
    expect(changesOf(removed).every((frame) => frame.gone !== undefined && frame.text === undefined && frame.was === undefined)).toBe(true);
    expect(resultOf(removed).notes).toEqual(hundred.map((named) => named.note));
    expect(Math.max(...device.texts.slice(texts).map(utf8Length))).toBeLessThan(2000);
    expect(types(await other.drain())).toEqual([...Array(100).fill("note"), "notes"]);
    // Everything that is left, 1900 notes, goes for good with one frame to each connection and a count.
    const all = await ask(device, { type: "notes_remove", opId: "op-4", store, through: NOTES_BASE });
    expect(all).toEqual([
      { type: "notes", store, count: 0, changed: expect.any(Number), after: expect.any(Number), removed: { through: NOTES_BASE } },
      { type: "note_result", opId: "op-4", outcome: "done", count: NOTES_BASE - 100 },
    ]);
    expect(await other.drain()).toEqual(all.slice(0, 1));
    // The hundred removed by id can still be put back, by a device that holds their words; the ones removed for good can't.
    expect(resultOf(await ask(device, { type: "note_restore", opId: "op-5", store, note: 1, text: "back" }))).toMatchObject({ outcome: "done", notes: [1] });
    expect(resultOf(await ask(device, { type: "note_restore", opId: "op-6", store, note: 500, text: "back" }))).toMatchObject({ code: "gone" });
  });

  it("removes an import, or everything up to an id, for good: one frame says what went, and nothing is put back", async () => {
    const { device, store } = await open("notes-for-good");
    const { device: other } = await open("notes-for-good");
    await add(device, "op-1", "mine");
    await ask(device, { type: "notes_import", opId: "op-2", batch: "batch-1", from: "paste", lines: ["a", "b", "c"] });
    await add(device, "op-3", "mine too");
    await other.drain();
    const batch = await ask(device, { type: "notes_remove", opId: "op-4", store, batch: "batch-1" });
    expect(batch).toEqual([
      { type: "notes", store, count: 2, changed: expect.any(Number), after: expect.any(Number), removed: { batch: "batch-1" } },
      { type: "note_result", opId: "op-4", outcome: "done", count: 3 },
    ]);
    expect(await other.drain()).toEqual(batch.slice(0, 1));
    expect(await ask(device, { type: "note_restore", opId: "op-5", store, note: 3, text: "b" })).toEqual([
      { type: "note_result", opId: "op-5", outcome: "refused", code: "gone" },
    ]);
    await add(device, "op-6", "kept after the list");
    const through = await ask(device, { type: "notes_remove", opId: "op-7", store, through: 5 });
    expect(through[0]).toMatchObject({ type: "notes", count: 1, removed: { through: 5 } });
    expect(resultOf(through)).toEqual({ type: "note_result", opId: "op-7", outcome: "done", count: 2 });
    expect(await listed(device)).toEqual([{ note: 6, version: 1, text: "kept after the list" }]);
    // A removal that finds nothing changes nothing and tells no one.
    expect(await ask(device, { type: "notes_remove", opId: "op-8", store, batch: "batch-1" })).toEqual([
      { type: "note_result", opId: "op-8", outcome: "done", count: 0 },
    ]);
  });

  it("imports lines as notes of their batch, skipping what is already kept, and answers how many of each", async () => {
    const { device } = await open("notes-import");
    await add(device, "op-1", "Prefers the window seat");
    const lines = ["  prefers   the WINDOW seat ", "Works from home on Fridays", "works from home on fridays", "Likes oat milk"];
    const imported = await ask(device, { type: "notes_import", opId: "op-2", batch: "batch-1", from: "paste", lines });
    expect(types(imported)).toEqual(["note", "note", "notes", "note_result"]);
    expect(changesOf(imported).map(({ note, by, text, from, batch, cause }) => ({ note, by, text, from, batch, cause }))).toEqual([
      { note: 2, by: "import", text: "Works from home on Fridays", from: "paste", batch: "batch-1", cause: "device" },
      { note: 3, by: "import", text: "Likes oat milk", from: "paste", batch: "batch-1", cause: "device" },
    ]);
    expect(resultOf(imported)).toEqual({ type: "note_result", opId: "op-2", outcome: "done", notes: [2, 3], same: 2, leftOut: 0 });
    // The same lines under another op add nothing, and tell no one.
    expect(await ask(device, { type: "notes_import", opId: "op-3", batch: "batch-1", from: "paste", lines })).toEqual([
      { type: "note_result", opId: "op-3", outcome: "done", notes: [], same: 4, leftOut: 0 },
    ]);
    expect(await ask(device, { type: "notes_import", opId: "op-4", batch: "batch-1", from: "paste", lines: ["fine", "   "] })).toEqual([
      { type: "note_result", opId: "op-4", outcome: "refused", code: "empty" },
    ]);
    expect(resultOf(await ask(device, { type: "note_add", opId: "op-5", text: " \n " }))).toMatchObject({ outcome: "refused", code: "empty" });
    expect(await listed(device)).toHaveLength(3);
  });

  it("does an op once however often it is sent, and answers a remembered one as it was whatever the frame holds now", async () => {
    const { device, store } = await open("notes-once");
    const { device: other } = await open("notes-once");
    const first = await ask(device, { type: "note_add", opId: "op-1", text: "once" });
    await other.drain();
    // The same op again, as after a reconnect that lost its answer, and from another connection: the same answer, no note, no frame.
    expect(await ask(device, { type: "note_add", opId: "op-1", text: "once" })).toEqual([resultOf(first)]);
    expect(await ask(other, { type: "note_add", opId: "op-1", text: "once" })).toEqual([resultOf(first)]);
    expect(await device.drain()).toEqual([]);
    // Another op under a remembered id changes nothing either: its members are ignored.
    expect(await ask(device, { type: "notes_remove", opId: "op-1", store, through: 1 })).toEqual([resultOf(first)]);
    expect(await listed(device)).toEqual([{ note: 1, version: 1, text: "once" }]);

    // A correction answered `done` is remembered: sent again it isn't refused as made from an older copy.
    const edit: ClientFrame = { type: "note_edit", opId: "op-2", store, note: 1, version: 1, text: "twice?" };
    const corrected = resultOf(await ask(device, edit));
    expect(await ask(device, edit)).toEqual([corrected]);
    // A refused op changed nothing and isn't remembered: sent again it is judged again.
    const stale: ClientFrame = { type: "note_edit", opId: "op-3", store, note: 1, version: 1, text: "from an old copy" };
    expect(resultOf(await ask(device, stale))).toMatchObject({ outcome: "refused", code: "changed" });
    expect(resultOf(await ask(device, { ...stale, version: 2 }))).toMatchObject({ outcome: "done" });
    const remembered = await runInDurableObject(syloStub(env, "notes-once"), (_instance, state) =>
      state.storage.sql.exec("SELECT op, result FROM note_ops ORDER BY op").toArray(),
    );
    // What is remembered holds ids and an outcome, and no word of any note.
    expect(remembered).toEqual([
      { op: "op-1", result: '{"outcome":"done","notes":[1]}' },
      { op: "op-2", result: '{"outcome":"done","notes":[1]}' },
      { op: "op-3", result: '{"outcome":"done","notes":[1]}' },
    ]);
  });

  it("forgets an op a day after it was done, and not a moment before", async () => {
    const { device } = await open("notes-day");
    const at = Date.UTC(2026, 9, 6, 12, 0, 0);
    vi.setSystemTime(at);
    await add(device, "op-1", "once");
    vi.setSystemTime(at + NOTE_OP_MEMORY_MS - 1);
    expect(resultOf(await ask(device, { type: "note_add", opId: "op-1", text: "once" }))).toMatchObject({ notes: [1] });
    expect(await listed(device)).toHaveLength(1);
    // A day on it is a new op: a client gives one up long before (after 12 hours), so none is sent this late.
    vi.setSystemTime(at + NOTE_OP_MEMORY_MS);
    expect(resultOf(await ask(device, { type: "note_add", opId: "op-1", text: "twice" }))).toMatchObject({ notes: [2] });
  });

  it("refuses an op or a page that names another store's notes, and changes nothing", async () => {
    const { device, store } = await open("notes-stale");
    await add(device, "op-1", "kept");
    const other = "another-store-marker";
    const frames: ClientFrame[] = [
      { type: "note_edit", opId: "op-2", store: other, note: 1, version: 1, text: "not this one" },
      { type: "notes_remove", opId: "op-3", store: other, notes: seen(1) },
      { type: "notes_remove", opId: "op-4", store: other, through: 1 },
      { type: "notes_remove", opId: "op-5", store: other, batch: "batch-1" },
      { type: "note_restore", opId: "op-6", store: other, note: 1, text: "nor this" },
    ];
    for (const frame of frames) {
      expect(await ask(device, frame)).toEqual([{ type: "note_result", opId: "opId" in frame ? frame.opId : "", outcome: "refused", code: "stale" }]);
    }
    expect(await ask(device, { type: "notes_list", requestId: "list-1", before: 2, store: other })).toEqual([
      { type: "notes_page", requestId: "list-1", notes: [], more: false, code: "stale" },
    ]);
    expect(await listed(device)).toEqual([{ note: 1, version: 1, text: "kept" }]);
    // Refused, none was remembered: under the right marker the same op is carried out.
    expect(resultOf(await ask(device, { type: "notes_remove", opId: "op-3", store, notes: seen(1) }))).toMatchObject({ outcome: "done", notes: [1] });
  });

  it("gives a fresh store another marker, so a device that held the old one's ids can't use them on the new notes", async () => {
    const { device, store } = await open("notes-reset");
    await add(device, "op-1", "the old store's note");
    expect(await runInDurableObject(syloStub(env, "notes-reset"), (instance) => instance.clearForDev("notes-reset"))).toBe("cleared");
    await runInDurableObject(syloStub(env, "notes-reset"), (instance) => instance.restartForDev("notes-reset")).catch(() => undefined);
    const again = await open("notes-reset");
    expect(again.store).not.toBe(store);
    expect(again.sync.at(-1)).toEqual({ type: "notes", store: again.store, count: 0, changed: 0 });
    // Ids start again from 1: the new store's first note is not the note the device knew as 1.
    expect(await add(again.device, "op-new", "the new store's note")).toBe(1);
    const kept: ClientFrame[] = [
      { type: "note_edit", opId: "op-2", store, note: 1, version: 1, text: "meant for the old one" },
      { type: "notes_remove", opId: "op-3", store, notes: seen(1) },
    ];
    for (const frame of kept) {
      expect(resultOf(await ask(again.device, frame))).toMatchObject({ outcome: "refused", code: "stale" });
    }
    expect(await ask(again.device, { type: "notes_list", requestId: "list-1", before: 5, store })).toEqual([
      { type: "notes_page", requestId: "list-1", notes: [], more: false, code: "stale" },
    ]);
    // The op the old store did is forgotten with it: its id is a new op here, as the client's give-up and its dropped notes expect.
    expect(await listed(again.device)).toEqual([{ note: 1, version: 1, text: "the new store's note" }]);
  });

  it("carries out 60 ops in a minute for the person, whichever connection sends them, and answers busy past that without changing anything", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const { device } = await open("notes-rate");
    const { device: other } = await open("notes-rate");
    const at = Date.UTC(2026, 9, 6, 12, 0, 0);
    vi.setSystemTime(at);
    for (let index = 0; index < NOTE_OPS_A_MINUTE; index++) {
      (index % 2 === 0 ? device : other).send({ type: "note_add", opId: `op-${index}`, text: `note ${index}` });
    }
    await device.drain();
    await other.drain();
    expect(await ask(other, { type: "note_add", opId: "op-over", text: "one too many" })).toEqual([
      { type: "note_result", opId: "op-over", outcome: "refused", code: "busy" },
    ]);
    expect(await device.drain()).toEqual([]);
    // An op already done is still answered as it was: busy is never said of one that was carried out.
    expect(resultOf(await ask(device, { type: "note_add", opId: "op-0", text: "note 0" }))).toMatchObject({ outcome: "done", notes: [1] });
    vi.setSystemTime(at + 59_999);
    expect(resultOf(await ask(device, { type: "note_add", opId: "op-over", text: "one too many" }))).toMatchObject({ code: "busy" });
    // A minute after the first, one more goes; the op refused before wasn't remembered, and is carried out.
    vi.setSystemTime(at + 60_000);
    expect(resultOf(await ask(device, { type: "note_add", opId: "op-over", text: "one too many" }))).toMatchObject({ outcome: "done", notes: [61] });
    expect(pageOf(await ask(device, { type: "notes_list", requestId: "list" })).notes).toHaveLength(50);
  });

  // Counted at the desk with the clock in hand: 300 lists over the wire are 300 round trips to the object, which a loaded runner took more than
  // the test's 5 seconds to make, and what the rule says is how many are answered and when the minute ends, not how fast they come.
  it("lists 300 times in a minute for the person, and answers busy past that", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const at = Date.UTC(2026, 9, 6, 12, 0, 0);
    const clock = { now: at };
    await withDesk(
      "notes-lists",
      async (desk, sent) => {
        const first = {} as WebSocket;
        const second = {} as WebSocket;
        const list = async (socket: WebSocket, requestId: string): Promise<NotesPageFrame> => {
          sent.all.length = 0;
          await desk.list(socket, { type: "notes_list", requestId });
          return pageOf(sent.all);
        };
        // Whichever connection asks: the count is the person's.
        for (let index = 0; index < NOTE_LISTS_A_MINUTE; index++) {
          const page = await list(index % 2 === 0 ? first : second, `list-${index}`);
          expect(page.code, `list ${index}`).toBeUndefined();
        }
        expect(await list(second, "over")).toEqual({ type: "notes_page", requestId: "over", notes: [], more: false, code: "busy" });
        // The minute runs from the first list: a millisecond short of it is busy still, and a list refused is not remembered.
        clock.now = at + 59_999;
        expect(await list(first, "short")).toMatchObject({ requestId: "short", code: "busy" });
        clock.now = at + 60_000;
        expect(await list(first, "again")).toEqual({
          type: "notes_page",
          requestId: "again",
          notes: [],
          more: false,
          store: expect.any(String),
        });
      },
      (notes) => notes,
      (task) => task(),
      { now: () => clock.now },
    );
  });

  it("remembers the newest ops it did, as many as it remembers, and forgets the oldest for a new one: none is refused for want of room", async () => {
    const { device, store } = await open("notes-memory");
    const at = Date.UTC(2026, 9, 6, 12, 0, 0);
    vi.setSystemTime(at);
    await add(device, "op-oldest", "done before the flood");
    vi.setSystemTime(at + 1);
    await add(device, "op-second", "done just after");
    const remembered = (): Promise<{ readonly kept: number; readonly ops: string[] }> =>
      runInDurableObject(syloStub(env, "notes-memory"), (_instance, state) => {
        const ops = state.storage.sql.exec("SELECT op FROM note_ops ORDER BY at, rowid LIMIT 2").toArray();
        const [count] = state.storage.sql.exec("SELECT COUNT(*) AS kept FROM note_ops").toArray();
        return { kept: Number(count?.kept), ops: ops.map((row) => String(row.op)) };
      });
    await runInDurableObject(syloStub(env, "notes-memory"), (_instance, state) => {
      for (let index = 2; index < NOTE_OPS_REMEMBERED; index++) {
        state.storage.sql.exec("INSERT INTO note_ops (op, at, result) VALUES (?, ?, ?)", `flood-${index}`, at + 1000, '{"outcome":"done","notes":[]}');
      }
    });
    expect(await remembered()).toEqual({ kept: NOTE_OPS_REMEMBERED, ops: ["op-oldest", "op-second"] });
    // Full: an op the person makes now is carried out all the same, a removal as much as any, and the oldest one remembered goes.
    vi.setSystemTime(at + 2000);
    expect(resultOf(await ask(device, { type: "notes_remove", opId: "op-new", store, notes: seen(1) }))).toEqual({
      type: "note_result",
      opId: "op-new",
      outcome: "done",
      notes: [1],
    });
    expect(await remembered()).toEqual({ kept: NOTE_OPS_REMEMBERED, ops: ["op-second", "flood-2"] });
    // The newest are all still answered as they were, the one just done among them.
    expect(resultOf(await ask(device, { type: "note_add", opId: "op-second", text: "done just after" }))).toMatchObject({ outcome: "done", notes: [2] });
    expect(resultOf(await ask(device, { type: "notes_remove", opId: "op-new", store, notes: seen(2) }))).toMatchObject({ outcome: "done", notes: [1] });
    expect(await listed(device)).toEqual([{ note: 2, version: 1, text: "done just after" }]);
    // The op forgotten early is judged as new when it comes again: of the five, only a note added is then kept a second time.
    expect(resultOf(await ask(device, { type: "note_add", opId: "op-oldest", text: "done before the flood" }))).toMatchObject({ outcome: "done", notes: [3] });
    expect((await remembered()).kept).toBe(NOTE_OPS_REMEMBERED);
  });

  it("does nothing twice for a correction, a removal, a put-back or an import it has forgotten and is sent again", async () => {
    const { device, store } = await open("notes-forgotten");
    await add(device, "op-1", "first");
    await add(device, "op-2", "second");
    const ops: ClientFrame[] = [
      { type: "note_edit", opId: "op-3", store, note: 1, version: 1, text: "first, corrected" },
      { type: "notes_remove", opId: "op-4", store, notes: seen(2) },
      { type: "note_restore", opId: "op-5", store, note: 2, text: "second" },
      { type: "notes_import", opId: "op-6", batch: "batch-1", from: "paste", lines: ["a line", "another"] },
      { type: "notes_remove", opId: "op-7", store, batch: "batch-1" },
    ];
    for (const frame of ops) {
      expect(resultOf(await ask(device, frame))).toMatchObject({ outcome: "done" });
    }
    // An import sent again while its lines are kept adds nothing, remembered or not.
    await ask(device, { type: "notes_import", opId: "op-8", batch: "batch-2", from: "paste", lines: ["kept line"] });
    await runInDurableObject(syloStub(env, "notes-forgotten"), (_instance, state) => state.storage.sql.exec("DELETE FROM note_ops WHERE op = 'op-8'"));
    expect(resultOf(await ask(device, { type: "notes_import", opId: "op-8", batch: "batch-2", from: "paste", lines: ["kept line"] }))).toMatchObject({
      outcome: "done",
      notes: [],
      same: 1,
    });
    const before = await listed(device);
    expect(before).toEqual([
      { note: 5, version: 1, text: "kept line" },
      { note: 2, version: 3, text: "second" },
      { note: 1, version: 2, text: "first, corrected" },
    ]);
    // Every op forgotten, as a flood of 4000 newer ones would leave them.
    await runInDurableObject(syloStub(env, "notes-forgotten"), (_instance, state) => state.storage.sql.exec("DELETE FROM note_ops"));
    const again: (NoteResultFrame & { readonly changes: number })[] = [];
    for (const frame of ops) {
      const answered = await ask(device, frame);
      again.push({ ...resultOf(answered), changes: answered.filter((each) => each.type === "note" && each.cause !== undefined).length });
    }
    expect(again).toEqual([
      // The correction names the version the note has left: refused, with the note as it is, which holds the correction.
      { type: "note_result", opId: "op-3", outcome: "refused", code: "changed", changes: 0 },
      { type: "note_result", opId: "op-4", outcome: "refused", code: "changed", changes: 0 },
      // The put-back finds the note kept and says so; nothing of it changes.
      { type: "note_result", opId: "op-5", outcome: "done", notes: [2], changes: 1 },
      // The import's lines are skipped while they are kept; here its notes were removed for good since, so they come in again, and the
      // removal that follows takes them again.
      { type: "note_result", opId: "op-6", outcome: "done", notes: [6, 7], same: 0, leftOut: 0, changes: 2 },
      { type: "note_result", opId: "op-7", outcome: "done", count: 2, changes: 0 },
    ]);
    expect(await listed(device)).toEqual(before);
  });

  it("refuses to add, import or put back past the notes it keeps, and keeps none of the op", async () => {
    const { device, store } = await open("notes-full");
    await add(device, "op-1", "to remove and put back");
    await ask(device, { type: "notes_remove", opId: "op-2", store, notes: seen(1) });
    await runInDurableObject(syloStub(env, "notes-full"), async (_instance, state) => {
      // The store's room is MAX_NOTES; its notes are written in one statement, as 20,000 adds are too slow here.
      new PlainStore(state.storage, "local");
      state.storage.sql.exec(
        "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < ? - 1) INSERT INTO notes (at, text, by) SELECT ?, 'note ' || i, 'sylo' FROM n",
        MAX_NOTES,
        Date.now(),
      );
    });
    expect(resultOf(await ask(device, { type: "note_add", opId: "op-3", text: "one more" }))).toMatchObject({ outcome: "refused", code: "full" });
    expect(resultOf(await ask(device, { type: "note_restore", opId: "op-4", store, note: 1, text: "back" }))).toMatchObject({ code: "full" });
    expect(resultOf(await ask(device, { type: "notes_import", opId: "op-5", batch: "batch-1", from: "paste", lines: ["new line"] }))).toMatchObject({
      code: "full",
    });
    expect((await open("notes-full")).sync.at(-1)).toMatchObject({ type: "notes", count: MAX_NOTES });
  });

  it("holds the same limits as the store it writes to, so no frame within them is refused there", () => {
    expect([MAX_NOTE_TEXT, MAX_NOTE_TOPIC, MAX_IMPORT_LINES]).toEqual([STORE_NOTE_TEXT, STORE_NOTE_TOPIC, STORE_IMPORT_LINES]);
  });

  it("logs frame types, outcomes, codes and counts, and no word of a note, a topic, an import's source or a line", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const canaries = ["cn-1a7f", "ct-9d2c", "cl-4e8b", "cw-6b3d", "cs-0f5e"] as const;
    const [text, topic, line, corrected, source] = canaries;
    const { device, store } = await open("notes-logs");
    await ask(device, { type: "note_add", opId: "op-1", text, topic });
    await ask(device, { type: "notes_import", opId: "op-2", batch: "batch-1", from: source, lines: [line] });
    await ask(device, { type: "note_edit", opId: "op-3", store, note: 1, version: 1, text: corrected });
    await ask(device, { type: "note_edit", opId: "op-4", store, note: 1, version: 1, text: `${corrected} again` });
    await ask(device, { type: "notes_remove", opId: "op-5", store, notes: [{ note: 1, version: 2 }] });
    await ask(device, { type: "note_restore", opId: "op-6", store, note: 1, text: corrected, topic });
    await ask(device, { type: "notes_remove", opId: "op-7", store, batch: "batch-1" });
    await ask(device, { type: "notes_list", requestId: "list-1" });
    const logged = log.mock.calls.map((call) => call.join(" ")).join("\n");
    for (const canary of canaries) {
      expect(logged).not.toContain(canary);
    }
    expect(logged).toContain('{"event":"notes.op","op":"note_add","outcome":"done","notes":1}');
    expect(logged).toContain('{"event":"notes.op","op":"note_edit","outcome":"refused","code":"changed"}');
    expect(logged).toContain('{"event":"notes.op","op":"notes_import","outcome":"done","notes":1,"same":0}');
    expect(logged).toContain('{"event":"notes.op","op":"notes_remove","outcome":"done","notes":1}');
    expect(logged).toContain('{"event":"notes.list","notes":1,"more":false}');
  });
});

/** The conversation's calls answered from `conversation`, and the task it starts from `task`. */
function use(conversation: ScriptedModel, task?: ScriptedModel): void {
  model.streamFn = task === undefined ? conversation.streamFn : splitModel(conversation, task);
}

describe("your Sylo's own notes", () => {
  it("tells every connection of a note a turn kept, with the turn, its side thread and the message it answered", async () => {
    use(scriptedModel([{ commands: ['sylo note add --text "Dentist on Friday at 9"'] }, { text: ["Noted."] }]));
    const { device } = await open("notes-turn");
    const { device: older } = await open("notes-turn", 6);
    device.send({ type: "send", clientMessageId: "one", text: "Earlier, in the main thread" });
    await device.until((frame) => frame.type === "message" && frame.from === "sylo", WAIT_MS);
    use(scriptedModel([{ commands: ['sylo note add --text "The plumber comes on Monday"'] }, { text: ["Noted that too."] }]));
    device.send({ type: "send", clientMessageId: "two", text: "Remember the plumber", thread: "side-1" });
    await device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.thread === "side-1", WAIT_MS);
    const frames = device.arrivals.map(({ frame }) => frame);
    const asked = frames.flatMap((frame) => (frame.type === "message" && frame.from === "person" ? [frame.seq] : []));
    expect(changesOf(frames)).toEqual([
      { type: "note", note: 1, version: 1, at: expect.any(Number), by: "sylo", text: "Dentist on Friday at 9", seq: asked[0], cause: "turn" },
      {
        type: "note",
        note: 2,
        version: 1,
        at: expect.any(Number),
        by: "sylo",
        text: "The plumber comes on Monday",
        seq: asked[1],
        cause: "turn",
        thread: "side-1",
      },
    ]);
    // Each is followed by the notes that says it was the one change since the last.
    const counts = countsOf(frames).slice(1);
    expect(counts.map((count) => [count.count, count.after])).toEqual([
      [1, 0],
      [2, counts[0]?.changed],
    ]);
    expect(frames.findIndex((frame) => frame.type === "notes" && frame.count === 1)).toBe(frames.findIndex((frame) => frame.type === "note") + 1);
    // A connection of minor 6 reads the conversation, and nothing of the notes.
    const read = (await older.drain()).map((frame) => frame.type);
    expect(read).toContain("message");
    expect(read.filter((type) => type === "note" || type === "notes")).toEqual([]);
    // The page a device lists holds them as your Sylo's, with the messages they answered.
    expect(pageOf(await ask(device, { type: "notes_list", requestId: "list" })).notes.map(({ note, by, seq }) => ({ note, by, seq }))).toEqual([
      { note: 2, by: "sylo", seq: asked[1] },
      { note: 1, by: "sylo", seq: asked[0] },
    ]);
  });

  it("tells every connection of a note a background task kept, with its run and the thread it was started in, and no message", async () => {
    const brief = "Direct flights from London to Lisbon on 14 November.";
    use(
      scriptedModel([{ commands: [`sylo task start --title "Finding flights" --brief "${brief}"`] }, { text: ["On it."] }]),
      scriptedModel([{ commands: ['sylo note add --text "Lisbon on the 14th"'] }, { text: ["The 07:10 is direct."] }]),
    );
    const { device } = await open("notes-task");
    device.send({ type: "send", clientMessageId: "ask", text: "Find me flights to Lisbon", thread: "side-2" });
    const started = await device.until((frame) => frame.type === "run_start", WAIT_MS);
    const runId = started.frame.type === "run_start" ? started.frame.runId : "";
    const told = await device.until((frame) => frame.type === "note", WAIT_MS);
    expect(told.frame).toEqual({
      type: "note",
      note: 1,
      version: 1,
      at: expect.any(Number),
      by: "sylo",
      text: "Lisbon on the 14th",
      cause: "run",
      thread: "side-2",
      runId,
      seq: expect.any(Number),
    });
    await device.until((frame) => frame.type === "run_end", WAIT_MS);
  });
});

/** A desk over a plaintext store in `name`'s storage, with everything it sends collected: what a turn's commands reach, without the turn. */
async function withDesk<T>(
  name: string,
  run: (desk: NotesDesk, sent: { readonly all: ServerFrame[]; readonly sends: number[]; readonly failed: unknown[]; breaks: number }) => Promise<T>,
  over: (notes: NoteStore) => NoteStore = (notes) => notes,
  serialize: NotesHost["serialize"] = (task) => task(),
  more: Partial<NotesHost> = {},
): Promise<T> {
  return runInDurableObject(syloStub(env, name), async (_instance, state) => {
    const sent = { all: [] as ServerFrame[], sends: [] as number[], failed: [] as unknown[], breaks: 0 };
    const host: NotesHost = {
      storage: state.storage,
      notes: over(new PlainStore(state.storage, "local").notes),
      keeping: async () => ({ state: "default" }),
      now: () => Date.now(),
      ready: () => true,
      broadcast: (frame) => {
        // A fan-out that fails, as many times as a test asks for.
        if (sent.breaks > 0) {
          sent.breaks -= 1;
          throw new Error("the fan-out failed");
        }
        sent.all.push(frame);
      },
      sendTo: (_socket, frame) => sent.all.push(frame),
      rekey: () => undefined,
      serialize,
      changed: () => sent.sends.push(sent.all.length),
      failed: (error) => sent.failed.push(error),
      ...more,
    };
    return run(keptByKeeper(new NotesDesk(host)), sent);
  });
}

describe("a note's subjects and the frames of each minor", () => {
  it("are on the frames of every change, and on none written for a connection below the minor that names them (rule 184)", async () => {
    await withDesk("notes-about-no-frame", async (desk, sent) => {
      const at = Date.UTC(2026, 9, 6, 12, 0, 0);
      const about = [{ name: "Ana cs-wire-51ae", kind: "decision" }] as const;
      const notes = announcing(desk, { source: () => LEGACY_SOURCE, outside: () => false, cause: "turn", thread: () => undefined });
      expect(await notes.add("Ana has the keys", at, { outside: false, about })).toMatchObject({ id: 1, about });
      await notes.edit(1, 1, { about: [{ name: "Rex cs-wire-7d20", kind: "interest" }] }, at + 1, "sylo");
      await notes.removeSeen([{ id: 1, version: 2 }], at + 2);
      await notes.restore(1, { text: "Ana has the keys", about }, at + 3);
      expect(await notes.subjects()).toEqual([{ ...about[0], notes: 1 }]);
      // Every change is told, each under its version, with the subjects the note has, and before a change those it had; a change of subjects alone leaves the words as they were,
      // so it is told quietly, with no words before (no receipt is made of it).
      const told = sent.all.flatMap((frame) =>
        frame.type === "note" ? [[frame.note, frame.version, frame.about?.[0]?.name, frame.was?.about?.[0]?.name]] : [],
      );
      expect(told).toEqual([
        [1, 1, "Ana cs-wire-51ae", undefined],
        [1, 2, "Rex cs-wire-7d20", undefined],
        [1, 3, undefined, "Rex cs-wire-7d20"],
        [1, 4, "Ana cs-wire-51ae", undefined],
      ]);
      // Written for a connection of the minor before, no frame holds a name, a kind or the member.
      const older = sent.all.map((frame) => encodeServerFrame(frame, NOTE_SUBJECTS_MINOR - 1)).join("\n");
      for (const word of ["about", "cs-wire", "decision", "interest"]) {
        expect(older, word).not.toContain(word);
      }
      expect(sent.failed).toEqual([]);
    });
  });
});

describe("a command's note and the setting it is held to", () => {
  it("never reaches a merge of facts: the announcing notes refuse it, whatever a model's tool or a command asks", async () => {
    await withDesk("notes-no-merge", async (desk) => {
      const turn = announcing(desk, { source: () => LEGACY_SOURCE, outside: () => false, cause: "turn", thread: () => undefined });
      const plan = { shown: [{ id: 1, version: 1 }], same: [], newer: [] };
      await expect(turn.merge(plan, 1000)).rejects.toMatchObject({ code: "merge_not_allowed" });
    });
  });

  it("are read and written in one step among the frames: a setting changed by a frame that came first is the one the note is held to", async () => {
    const order = new InOrder();
    let remember = true;
    const keeping = async (): Promise<KeepingRead> => ({ state: "set", keeping: { remember, say: true, leaveOut: ["health"], at: 1, version: 1 } });
    await withDesk(
      "notes-in-step",
      async (desk, sent) => {
        const at = Date.UTC(2026, 9, 6, 12, 0, 0);
        const { notes } = doContext({
          notesPages: undefined,
          keeping,
          store: {
            notes: commandNotesOf(announcing(desk, { source: () => LEGACY_SOURCE, outside: () => false, cause: "turn", thread: () => undefined }), false),
          },
          cards: NO_CARDS,
        }).store;
        // A device's frame that turns remembering off is being handled, not yet done, when your Sylo's command asks to keep a note.
        const turnedOff = order.run(async () => {
          await new Promise((resolve) => setTimeout(resolve, 5));
          remember = false;
        });
        const refused = await notes.add("Dentist on Friday", at).catch((error: unknown) => error);
        await turnedOff;
        expect(refused).toMatchObject({ error: { code: "not_allowed", message: expect.stringContaining("Remember new things") } });
        expect(await notes.list({ limit: 5, offset: 0 })).toEqual([]);
        // No device was told of a note, since none was kept.
        expect(sent.all).toEqual([]);
        // And a note asked for before the frame that turns it back off is kept and told, each in its turn.
        remember = true;
        const kept = notes.add("Gate code 4521", at);
        const off = order.run(async () => {
          remember = false;
        });
        expect(await kept).toMatchObject({ id: 1, text: "Gate code 4521" });
        await off;
        expect(sent.all.map((frame) => frame.type)).toEqual(["note", "notes"]);
        // A change's new words are held to the setting in the same way.
        const edited = await notes.edit(1, 1, { text: "Health check" }, at, "sylo").catch((error: unknown) => error);
        expect(edited).toMatchObject({ error: { code: "not_allowed", message: expect.stringContaining("leaves this subject out") } });
      },
      (notes) => notes,
      (task) => order.run(task),
    );
  });
});

describe("your Sylo's corrections and removals", () => {
  it("carry no words before for a fact that was sensitive, and leave the journal no line of it", async () => {
    const heard: { kind: string; ids: number[] }[] = [];
    await withDesk(
      "notes-was-sensitive",
      async (desk, sent) => {
        const at = Date.UTC(2026, 9, 6, 12, 0, 0);
        const turn = announcing(desk, { source: () => LEGACY_SOURCE, outside: () => false, cause: "turn", thread: () => "side-1", seq: () => 4 });
        await turn.add("Takes sertraline in the morning", at, { outside: false, sensitive: true });
        await turn.add("The spare key is with Ana", at, { outside: false });
        await turn.edit(1, 1, { text: "Takes sertraline at night" }, at + 1, "sylo");
        await turn.removeSeen([{ id: 1, version: 2 }], at + 2);
        await turn.edit(2, 1, { text: "The spare key is with Ben" }, at + 3, "sylo");
        const changes = sent.all.flatMap((frame) => (frame.type === "note" ? [frame] : []));
        // The removal of the sensitive fact says nothing of what it was; the plain fact's correction still says.
        expect(changes.find((frame) => frame.note === 1 && frame.gone !== undefined)).not.toHaveProperty("was");
        expect(changes.find((frame) => frame.note === 1 && frame.version === 2)).not.toHaveProperty("was");
        expect(changes.find((frame) => frame.note === 2 && frame.version === 2)).toMatchObject({ was: { text: "The spare key is with Ana" } });
        expect(JSON.stringify(heard)).not.toContain("sertraline");
        // The journal hears of the plain fact alone, in each of its kinds.
        expect(heard.every((line) => line.ids.every((id) => id === 2))).toBe(true);
        expect(heard.map((line) => line.kind)).toEqual(["memory.added", "memory.edited"]);
      },
      (notes) => notes,
      (task) => task(),
      { journal: { noted: (kind, notes) => void heard.push({ kind, ids: notes.map((note) => note.id) }) } },
    );
  });

  it("leave the journal no line of a fact said again, and still tell it a real correction (a repeat import)", async () => {
    const heard: { kind: string; ids: number[] }[] = [];
    await withDesk(
      "notes-said-again",
      async (desk, sent) => {
        const at = Date.UTC(2026, 9, 6, 12, 0, 0);
        const first = announcing(desk, { source: () => LEGACY_SOURCE, outside: () => false, cause: "import", runId: "run-1", thread: () => undefined });
        const again = announcing(desk, { source: () => LEGACY_SOURCE, outside: () => false, cause: "import", runId: "run-2", thread: () => undefined });
        const kept = await first.add("Owns a 2005 Porsche", at, { outside: false, by: "import" });
        // the same file imported again: the fact is cited once more and counted as said again, as the import's reinforce does
        const edit = await again.edit(kept.id, kept.version, { reinforce: true, sources: [{ source: "ImportTwoAAAAAAAAAAAAA" }] }, at + 1, "import");
        expect(edit).toMatchObject({ outcome: "done", note: { seen: 2, version: 2 }, was: { version: 1 } });
        // the sweep's reinforce also moves how sure it is, and says whose words they are
        const next = edit.outcome === "done" ? edit.note : kept;
        await again.edit(kept.id, next.version, { reinforce: true, confidence: 0.9, said: true, judged: true }, at + 2, "sylo");
        // the facts did change (the note moved on a version for each), and the Journal heard of neither
        expect(sent.all.filter((frame) => frame.type === "notes").length).toBeGreaterThanOrEqual(2);
        expect(heard.map((line) => line.kind)).toEqual(["memory.added"]);
        // a real correction, the words changing or a new importance, is still a line of the Journal; and so is a reinforce that also changes the words
        const later = (await again.edit(kept.id, kept.version + 2, { text: "Owns a 2006 Porsche" }, at + 3, "sylo")) as { note: { version: number } };
        await again.edit(kept.id, later.note.version, { reinforce: true, text: "Owns a 2006 Porsche 911" }, at + 4, "sylo");
        // the person's own importance goes last: a background pass never changes a note whose importance they set (its floor), so no pass touches it after
        await again.edit(kept.id, later.note.version + 1, { importance: 0.9 }, at + 5, "you");
        expect(heard.map((line) => line.kind)).toEqual(["memory.added", "memory.edited", "memory.edited", "memory.edited"]);
      },
      (notes) => notes,
      (task) => task(),
      { journal: { noted: (kind, notes) => void heard.push({ kind, ids: notes.map((note) => note.id) }) } },
    );
  });

  it("tell the journal who took a fact out: a turn at the person's word, a sweep as outdated, a task and an import as themselves", async () => {
    const heard: { kind: string; reason: string | undefined }[] = [];
    await withDesk(
      "notes-forgot-why",
      async (desk) => {
        const at = Date.UTC(2026, 9, 6, 12, 0, 0);
        const works = [
          announcing(desk, { source: () => LEGACY_SOURCE, outside: () => false, cause: "turn", thread: () => undefined, seq: () => 4 }),
          announcing(desk, { source: () => LEGACY_SOURCE, outside: () => false, cause: "sweep", thread: () => undefined }),
          announcing(desk, { source: () => LEGACY_SOURCE, outside: () => false, cause: "run", runId: "run-1", thread: () => undefined }),
          announcing(desk, { source: () => LEGACY_SOURCE, outside: () => false, cause: "import", runId: "run-2", thread: () => undefined }),
        ];
        for (const [index, work] of works.entries()) {
          const kept = await work.add(`Fact number ${index}`, at + index, { outside: false });
          await work.removeSeen([{ id: kept.id, version: kept.version }], at + 10 + index);
        }
        expect(heard.filter((line) => line.kind === "memory.deleted").map((line) => line.reason)).toEqual(["asked", "outdated", "task", "import"]);
      },
      (notes) => notes,
      (task) => task(),
      { journal: { noted: (kind, _notes, _thread, reason) => void heard.push({ kind, reason }) } },
    );
  });

  it("carry the words before to every connection, once, and a device's never do", async () => {
    await withDesk("notes-was", async (desk, sent) => {
      const at = Date.UTC(2026, 9, 6, 12, 0, 0);
      const turn = announcing(desk, { source: () => LEGACY_SOURCE, outside: () => false, cause: "turn", thread: () => "side-1", seq: () => 4 });
      const kept = await turn.add("The spare key is with Ana", at, { outside: false, topic: "Home" });
      expect(kept).toMatchObject({ id: 1, by: "sylo", seq: 4 });
      const edit = await turn.edit(1, 1, { text: "The spare key is with Ben", topic: "" }, at + 1, "sylo");
      expect(edit.outcome).toBe("done");
      // Nothing differs: nothing is told.
      await turn.edit(1, 2, { text: "The spare key is with Ben" }, at + 2, "sylo");
      // From an older copy: refused, and nothing is told.
      expect((await turn.edit(1, 1, { text: "Too late" }, at + 2, "sylo")).outcome).toBe("changed");
      await turn.remove({ ids: [1] }, at + 3);
      const back = await turn.restore(1, { text: "The spare key is with Ben" }, at + 4);
      expect(back.outcome).toBe("done");
      expect(bareChangesOf(sent.all)).toEqual([
        { type: "note", note: 1, version: 1, at, by: "sylo", text: "The spare key is with Ana", topic: "Home", seq: 4, cause: "turn", thread: "side-1" },
        {
          type: "note",
          note: 1,
          version: 2,
          at,
          by: "sylo",
          text: "The spare key is with Ben",
          changed: at + 1,
          seq: 4,
          cause: "turn",
          thread: "side-1",
          was: { text: "The spare key is with Ana", topic: "Home" },
        },
        { type: "note", note: 1, version: 3, gone: at + 3, cause: "turn", thread: "side-1", was: { text: "The spare key is with Ben" } },
        { type: "note", note: 1, version: 4, at, by: "sylo", text: "The spare key is with Ben", changed: at + 1, seq: 4, cause: "turn", thread: "side-1" },
      ]);
      // One notes after each change, each following the last, and the outbox asked to go after each.
      const counts = countsOf(sent.all);
      expect(counts.map((count) => count.count)).toEqual([1, 1, 0, 1]);
      expect(counts.slice(1).map((count) => count.after)).toEqual(counts.slice(0, 3).map((count) => count.changed));
      expect(sent.sends).toEqual([2, 4, 6, 8]);
    });
  });

  it("keep a change whose telling failed, answer its caller as done, and leave every device a notes that says its list is stale", async () => {
    await withDesk("notes-untold", async (desk, sent) => {
      vi.spyOn(console, "log").mockImplementation(() => undefined);
      const at = Date.UTC(2026, 9, 6, 12, 0, 0);
      vi.setSystemTime(at);
      const turn = announcing(desk, { source: () => LEGACY_SOURCE, outside: () => false, cause: "turn", thread: () => undefined });
      await turn.add("told", at, { outside: false });
      const [heard] = countsOf(sent.all);
      // The fan-out fails on the next change's first frame: the note is kept all the same, and the command is answered with it.
      sent.breaks = 1;
      expect(await turn.add("kept, and not told", at, { outside: false })).toMatchObject({ id: 2, text: "kept, and not told" });
      expect(sent.failed).toHaveLength(1);
      expect(sent.all.filter((frame) => frame.type === "note")).toHaveLength(1);
      // The outbox still went, so the change reaches the backend.
      expect(sent.sends).toHaveLength(2);
      // A device's op whose telling fails is answered done and remembered, so sending it again changes nothing.
      const { webSocket } = new Response(null, { status: 101, webSocket: new WebSocketPair()[0] });
      if (webSocket === null) {
        throw new Error("no socket");
      }
      sent.breaks = 1;
      await desk.op(webSocket, { type: "note_add", opId: "op-1", text: "a device's, not told either" });
      await desk.op(webSocket, { type: "note_add", opId: "op-1", text: "a device's, not told either" });
      const done = { type: "note_result", opId: "op-1", outcome: "done", notes: [3] };
      expect(sent.all.filter((frame) => frame.type === "note_result")).toEqual([done, done]);
      expect(sent.failed).toHaveLength(2);
      // Each change moved the time on though no device read it: the sync's notes, and the one after the next change, follow nothing a
      // device holds, so each lists again and finds all three notes.
      const sync = await desk.syncFrame();
      expect(sync).toMatchObject({ count: 3, changed: at + 2 });
      await turn.add("told again", at, { outside: false });
      const next = countsOf(sent.all).at(-1);
      expect(next).toMatchObject({ count: 4, changed: at + 3, after: at + 2 });
      expect(next?.after).not.toBe(heard?.changed);
    });
  });

  it("made by a command whose telling failed are done all the same; a call that changed nothing tells nothing", async () => {
    await withDesk("notes-untold-command", async (desk, sent) => {
      vi.spyOn(console, "log").mockImplementation(() => undefined);
      const at = Date.UTC(2026, 9, 6, 12, 0, 0);
      // What a turn's commands are handed: the store that tells every connection, .
      const { notes } = doContext({
        notesPages: undefined,
        keeping: async () => ({ state: "default" }),
        store: { notes: commandNotesOf(announcing(desk, { source: () => LEGACY_SOURCE, outside: () => false, cause: "turn", thread: () => "side-1" }), false) },
        cards: NO_CARDS,
      }).store;
      await notes.add("The spare key is with Ana", at);
      await notes.add("Gate code 4521", at);
      const before = sent.all.length;
      // The fan-out fails on the correction's first frame, and again on the removal's: each is made, and its command answered as done.
      sent.breaks = 1;
      expect(await notes.edit(1, 1, { text: "The spare key is with Ben" }, at + 1, "sylo")).toMatchObject({ outcome: "done", note: { version: 2 } });
      sent.breaks = 1;
      expect(await notes.removeSeen([{ id: 2, version: 1 }], at + 2)).toMatchObject({ outcome: "done", removed: [{ id: 2, version: 2 }] });
      expect(sent.failed).toHaveLength(2);
      expect(await notes.list({ limit: 5, offset: 0 })).toMatchObject([{ id: 1, text: "The spare key is with Ben", by: "sylo", version: 2 }]);
      // Neither was told twice, or in part: no frame of either went out.
      expect(sent.all.slice(before)).toEqual([]);
      // Calls that change nothing reach the store and tell nothing: another version, the same words, a note that went.
      expect(await notes.edit(1, 1, { text: "The spare key is lost" }, at + 3, "sylo")).toMatchObject({ outcome: "changed" });
      expect(await notes.edit(1, 2, { text: "The spare key is with Ben" }, at + 3, "sylo")).toMatchObject({ outcome: "done" });
      expect(await notes.removeSeen([{ id: 2, version: 2 }], at + 3)).toEqual({ outcome: "done", removed: [] });
      expect(await notes.removeSeen([{ id: 1, version: 1 }], at + 3)).toMatchObject({ outcome: "changed", notes: [{ id: 1, version: 2 }] });
      expect(sent.all.slice(before)).toEqual([]);
      // And the next change is told once, with the turn, its thread and the words before.
      await notes.edit(1, 2, { text: "The spare key is with Cal" }, at + 4, "sylo");
      expect(bareChangesOf(sent.all.slice(before))).toEqual([
        {
          type: "note",
          note: 1,
          version: 3,
          at,
          by: "sylo",
          text: "The spare key is with Cal",
          changed: at + 4,
          cause: "turn",
          thread: "side-1",
          was: { text: "The spare key is with Ben" },
        },
      ]);
    });
  });

  it("say a run's own run and no message, and a removal for good as one frame with no words", async () => {
    await withDesk("notes-run-was", async (desk, sent) => {
      const at = Date.UTC(2026, 9, 6, 12, 0, 0);
      const run = announcing(desk, { source: () => LEGACY_SOURCE, outside: () => false, cause: "run", runId: "run-7", thread: () => undefined });
      await run.add("one", at, { outside: false });
      await run.importLines("batch-1", "paste", ["two", "three"], at);
      await run.remove({ ids: [1] }, at + 1);
      // At a version it isn't at, nothing goes and nothing is told; at the one it is at, it goes and every connection is told, with its words.
      expect(await run.removeSeen([{ id: 2, version: 4 }], at + 1)).toMatchObject({ outcome: "changed", notes: [{ id: 2 }] });
      expect(await run.removeSeen([{ id: 2, version: 1 }], at + 1)).toMatchObject({ outcome: "done", removed: [{ id: 2, version: 2 }] });
      const before = sent.all.length;
      await run.remove({ batch: "batch-1" }, at + 2);
      expect(changesOf(sent.all).map(({ note, cause, runId, thread, seq, was }) => ({ note, cause, runId, thread, seq, was }))).toEqual([
        { note: 1, cause: "run", runId: "run-7", thread: undefined, seq: undefined, was: undefined },
        { note: 2, cause: "run", runId: "run-7", thread: undefined, seq: undefined, was: undefined },
        { note: 3, cause: "run", runId: "run-7", thread: undefined, seq: undefined, was: undefined },
        { note: 1, cause: "run", runId: "run-7", thread: undefined, seq: undefined, was: { text: "one" } },
        { note: 2, cause: "run", runId: "run-7", thread: undefined, seq: undefined, was: { text: "two" } },
      ]);
      expect(sent.all.slice(before)).toEqual([
        { type: "notes", store: expect.any(String), count: 0, changed: expect.any(Number), after: expect.any(Number), removed: { batch: "batch-1" } },
      ]);
    });
  });

  it("sends a note whose words aren't well-formed with the broken character replaced, so every client can read its frame and its page", async () => {
    // Half a surrogate pair, as a store that seals its notes as JSON hands back what it was given.
    const half = String.fromCharCode(0xd83e);
    const broken: Note = { id: 1, at: Date.UTC(2026, 9, 6, 12, 0, 0), by: "sylo", text: `half a pair: ${half}`, topic: half, version: 1 };
    const store = (notes: NoteStore): NoteStore => ({
      list: async () => [broken],
      search: (query, limit) => notes.search(query, limit),
      count: async () => 1,
      keptAmong: (ids) => notes.keptAmong(ids),
      subjects: () => notes.subjects(),
      add: async () => broken,
      edit: (...edit) => notes.edit(...edit),
      remove: (...remove) => notes.remove(...remove),
      removeSeen: (...named) => notes.removeSeen(...named),
      restore: (...restore) => notes.restore(...restore),
      importLines: (...lines) => notes.importLines(...lines),
      merge: (...merge) => notes.merge(...merge),
      changes: () => notes.changes(),
    });
    const frames = await withDesk(
      "notes-malformed",
      async (desk, sent) => {
        await desk
          .announcing({ source: () => LEGACY_SOURCE, outside: () => false, cause: "import", thread: () => undefined })
          .add(broken.text, broken.at, { outside: false });
        const { webSocket } = new Response(null, { status: 101, webSocket: new WebSocketPair()[0] });
        if (webSocket === null) {
          throw new Error("no socket");
        }
        await desk.list(webSocket, { type: "notes_list", requestId: "list-1" });
        return sent.all;
      },
      store,
    );
    const replaced = String.fromCharCode(0xfffd);
    const well = { text: `half a pair: ${replaced}`, topic: replaced };
    expect(frames.filter((frame) => frame.type === "note")).toEqual([expect.objectContaining(well)]);
    expect(frames.filter((frame) => frame.type === "notes_page")).toEqual([expect.objectContaining({ notes: [expect.objectContaining(well)] })]);
    // Each is a frame the codec writes: a client decodes it.
    for (const frame of frames) {
      expect(decodeServerFrame(encodeServerFrame(frame))).toEqual({ ok: true, frame });
    }
  });
});

describe("where a fact came from (client protocol, rule 1032)", () => {
  const at = Date.UTC(2026, 9, 6, 12, 0, 0);
  const chat: WorkSource = { app: "chat", by: "person", thread: "side-1", seq: 4 };
  const works: readonly (readonly [string, Omit<NoteWork, "outside">, WorkSource])[] = [
    ["a turn", { cause: "turn", thread: () => "side-1", seq: () => 4, source: () => chat }, chat],
    ["a task", { cause: "run", runId: "run-1", thread: () => undefined, source: () => ({ ...chat, run: "run-1" }) }, { ...chat, run: "run-1" }],
    [
      "a routine",
      { cause: "run", runId: "run-2", thread: () => undefined, source: () => ({ app: "routine", by: "sylo", routine: "r-1", run: "run-2" }) },
      { app: "routine", by: "sylo", routine: "r-1", run: "run-2" },
    ],
    [
      "the sweep",
      { cause: "sweep", thread: () => undefined, source: () => ({ app: "chat", by: "sylo", thread: "side-1" }) },
      { app: "chat", by: "sylo", thread: "side-1" },
    ],
    [
      "an import",
      { cause: "import", runId: "import-b-1", thread: () => undefined, source: () => ({ app: "import", by: "person" }) },
      { app: "import", by: "person" },
    ],
  ];

  for (const [name, work, expected] of works) {
    it(`is stamped by the desk on a fact ${name} keeps, whatever the caller's origin says`, async () => {
      let store: NoteStore | undefined;
      await withDesk(
        `notes-source-${name.replace(/\W+/g, "-")}`,
        async (desk) => {
          const notes = announcing(desk, { outside: () => false, ...work });
          // A caller's own word about where the fact came from is left out: the desk says it.
          const forged = { app: "remote", by: "app", computer: "c-evil", session: "s-1" } as const;
          await notes.add("Ana likes tea", at, { outside: false, source: forged });
          const [kept] = (await store?.list({ limit: 5 })) ?? [];
          expect(kept?.source).toEqual(expected);
          expect(JSON.stringify(kept)).not.toContain("c-evil");
        },
        (notes) => {
          store = notes;
          return notes;
        },
      );
    });
  }

  it("says memory for the upkeep passes (re-judging, cleanup, details, weight), never the conversation, whatever the caller's origin says", async () => {
    let store: NoteStore | undefined;
    await withDesk(
      "notes-source-memory-upkeep",
      async (desk) => {
        const notes = announcing(desk, MEMORY_UPKEEP);
        await notes.add("Ana likes tea", at, { outside: false, source: { app: "chat", by: "person" } });
        const [kept] = (await store?.list({ limit: 5 })) ?? [];
        expect(kept?.source).toEqual({ app: "memory", by: "sylo" });
      },
      (notes) => {
        store = notes;
        return notes;
      },
    );
  });

  it("is the work's, even when the caller names another: legacy work stays the person's chat, never what the caller claims", async () => {
    let store: NoteStore | undefined;
    await withDesk(
      "notes-source-none",
      async (desk) => {
        const notes = announcing(desk, { source: () => LEGACY_SOURCE, outside: () => false, cause: "turn", thread: () => undefined });
        await notes.add("Ana likes tea", at, { outside: false, source: { app: "remote", by: "app", computer: "c-evil" } });
        expect((await store?.list({ limit: 5 }))?.[0]?.source).toEqual(LEGACY_SOURCE);
      },
      (notes) => {
        store = notes;
        return notes;
      },
    );
  });

  it("is the new work's with new words, and stays through a change that leaves the words alone", async () => {
    let store: NoteStore | undefined;
    await withDesk(
      "notes-source-edit",
      async (desk) => {
        const first = announcing(desk, { outside: () => false, cause: "turn", thread: () => undefined, source: () => chat });
        const later = announcing(desk, {
          outside: () => false,
          cause: "run",
          runId: "run-9",
          thread: () => undefined,
          source: () => ({ ...chat, run: "run-9" }),
        });
        await first.add("Ana likes tea", at, { outside: false });
        await later.edit(1, 1, { topic: "tea" }, at + 1, "sylo");
        expect((await store?.list({ limit: 5 }))?.[0]?.source).toEqual(chat);
        await later.edit(1, 2, { text: "Ana likes green tea", source: { app: "remote", by: "app" } }, at + 2, "sylo");
        expect((await store?.list({ limit: 5 }))?.[0]?.source).toEqual({ ...chat, run: "run-9" });
      },
      (notes) => {
        store = notes;
        return notes;
      },
    );
  });
});

describe("what else says a fact the person forgot or corrected", () => {
  it("reads no citation of a removed note where nothing follows the fact beyond the notes (core memory off)", async () => {
    // Breaks if a removal pays a sealed read per citation that nothing will use.
    const saidAgain = "AAAAAAAAAAAAAAAAAAAAAg";
    const asked: string[] = [];
    let store: NoteStore | undefined;
    await withDesk(
      "notes-facts-gone-unfollowed",
      async (desk, sent) => {
        const at = Date.UTC(2026, 10, 20, 12, 0, 0);
        const turn = announcing(desk, { source: () => LEGACY_SOURCE, outside: () => false, thread: () => undefined, cause: "turn", ownTurn: () => true });
        await turn.add("Neighbour Ottavia waters the plants", at, { outside: false });
        const [kept] = (await store?.list({ limit: 5 })) ?? [];
        await store?.edit(kept?.id ?? 0, kept?.version ?? 0, { reinforce: true, sources: [{ source: saidAgain }] }, at + 1, "sylo");
        const [now] = (await store?.list({ limit: 5 })) ?? [];
        const marker = countsOf(sent.all).at(-1)?.store ?? "";
        await desk.op({} as WebSocket, { type: "notes_remove", opId: "op-1", store: marker, notes: [{ note: now?.id ?? 0, version: now?.version ?? 0 }] });
        expect(asked).toEqual([]);
      },
      (notes) => {
        store = notes;
        return notes;
      },
      undefined,
      {
        factsGone: async () => undefined,
        followsFacts: () => false,
        sourceKept: async (source) => {
          asked.push(source);
          return { kind: "message", state: "kept", anchor: { seq: 41 } };
        },
      },
    );
  });

  it("names every message a removed note's sources point to, not only the one its turn answered", async () => {
    // Breaks if a forget names only the message the keeping turn answered: core memory's review would keep the fact from another message that says it.
    const saidAgain = "AAAAAAAAAAAAAAAAAAAAAg";
    const gone: (readonly { id?: number; text: string; seq?: number }[])[] = [];
    let store: NoteStore | undefined;
    await withDesk(
      "notes-facts-gone-sources",
      async (desk, sent) => {
        const at = Date.UTC(2026, 10, 20, 12, 0, 0);
        const turn = announcing(desk, { source: () => LEGACY_SOURCE, outside: () => false, thread: () => undefined, cause: "turn", ownTurn: () => true });
        await turn.add("Neighbour Ottavia waters the plants", at, { outside: false });
        const [kept] = (await store?.list({ limit: 5 })) ?? [];
        await store?.edit(kept?.id ?? 0, kept?.version ?? 0, { reinforce: true, sources: [{ source: saidAgain }] }, at + 1, "sylo");
        const [now] = (await store?.list({ limit: 5 })) ?? [];
        const marker = countsOf(sent.all).at(-1)?.store ?? "";
        await desk.op({} as WebSocket, { type: "notes_remove", opId: "op-1", store: marker, notes: [{ note: now?.id ?? 0, version: now?.version ?? 0 }] });
        expect(gone.flat().flatMap((fact) => (fact.seq === undefined ? [] : [fact.seq]))).toContain(41);
        expect(gone.flat().every((fact) => fact.id === now?.id)).toBe(true);
      },
      (notes) => {
        store = notes;
        return notes;
      },
      undefined,
      {
        factsGone: async (facts) => void gone.push(facts),
        sourceKept: async (source) => (source === saidAgain ? { kind: "message", state: "kept", anchor: { seq: 41 } } : undefined),
      },
    );
  });

  it("is told of a note the person edits, removes or puts back on their device and of one their own turn corrects or removes, and of no other work's", async () => {
    const gone: { facts: readonly { id?: number; text: string; seq?: number }[]; now?: string }[] = [];
    const back: (readonly number[])[] = [];
    const factsGone: NotesHost["factsGone"] = async (facts, now) => void gone.push(now === undefined ? { facts } : { facts, now });
    const factsBack: NotesHost["factsBack"] = async (notes) => void back.push(notes);
    await withDesk(
      "notes-facts-gone",
      async (desk, sent) => {
        const at = Date.UTC(2026, 10, 20, 12, 0, 0);
        const socket = {} as WebSocket;
        const work = { source: () => LEGACY_SOURCE, outside: () => false, thread: () => undefined } as const;
        const turn = announcing(desk, { ...work, cause: "turn", ownTurn: () => true });
        // A turn nobody's message started (a reaction's, a card's outcome), and a sweep: no word of the person's.
        const other = announcing(desk, { ...work, cause: "turn", ownTurn: () => false });
        const sweep = announcing(desk, { ...work, cause: "sweep" });
        for (const text of ["Lives in Porto", "Allergic to peanuts", "Wife is called Hanna", "Works at Finch", "Has a dog called Rex", "Likes tea"]) {
          await turn.add(text, at, { outside: false });
        }
        // Your Sylo corrects one on the person's word: the old words alone are told, never what it wrote instead.
        await turn.edit(1, 1, { text: "Lives in Lisbon" }, at + 1, "sylo");
        await turn.removeSeen([{ id: 2, version: 1 }], at + 2);
        await turn.remove({ ids: [5] }, at + 3);
        await other.edit(6, 1, { text: "Likes coffee" }, at + 4, "sylo");
        await other.remove({ ids: [6] }, at + 5);
        await sweep.edit(4, 1, { text: "Works at Finch as a designer" }, at + 6, "sylo");
        await sweep.remove({ ids: [4] }, at + 7);
        expect(gone).toEqual([
          { facts: [expect.objectContaining({ id: 1, text: "Lives in Porto" })] },
          { facts: [expect.objectContaining({ id: 2, text: "Allergic to peanuts" })] },
          { facts: [expect.objectContaining({ id: 5, text: "Has a dog called Rex" })] },
        ]);
        // The person's own device: a correction is told with what the note now says, a removal with the words that went; an edit that changes no word is not told.
        gone.length = 0;
        const store = countsOf(sent.all).at(-1)?.store ?? "";
        await desk.op(socket, { type: "note_add", opId: "op-0", text: "Sister is called Marta" });
        await desk.op(socket, { type: "note_edit", opId: "op-1", store, note: 7, version: 1, text: "Sister is called Marta Reis" });
        await desk.op(socket, { type: "note_edit", opId: "op-2", store, note: 7, version: 2, topic: "Family" });
        await desk.op(socket, { type: "notes_remove", opId: "op-3", store, notes: [{ note: 7, version: 3 }] });
        // A note whose words were never theirs (kept before sources were) is corrected too, but what it says now is not carried.
        await desk.op(socket, { type: "note_edit", opId: "op-4", store, note: 3, version: 1, text: "Wife is called Hana" });
        expect(gone).toEqual([
          { facts: [expect.objectContaining({ id: 7, text: "Sister is called Marta" })], now: "Sister is called Marta Reis" },
          { facts: [expect.objectContaining({ id: 7, text: "Sister is called Marta Reis" })] },
          { facts: [expect.objectContaining({ id: 3, text: "Wife is called Hanna" })] },
        ]);
        // An undo of that removal, within its minutes, is told too.
        await desk.op(socket, { type: "note_restore", opId: "op-5", store, note: 7, text: "Sister is called Marta Reis" });
        expect(back).toEqual([[7]]);
      },
      undefined,
      undefined,
      { factsGone, factsBack },
    );
  });

  it("tells core memory's review of a note the person's own turn kept or reworded, and of no other work's", async () => {
    let kept = 0;
    await withDesk(
      "notes-fact-kept",
      async (desk) => {
        const at = Date.UTC(2026, 10, 23, 12, 0, 0);
        const work = { source: () => LEGACY_SOURCE, outside: () => false, thread: () => undefined } as const;
        const turn = announcing(desk, { ...work, cause: "turn", ownTurn: () => true });
        const other = announcing(desk, { ...work, cause: "turn", ownTurn: () => false });
        const sweep = announcing(desk, { ...work, cause: "sweep" });
        await turn.add("Allergic to shellfish", at, { outside: false });
        expect(kept).toBe(1);
        await turn.edit(1, 1, { text: "Allergic to shellfish, carries an EpiPen" }, at + 1, "sylo");
        expect(kept).toBe(2);
        // A change that leaves the words as they were is not one.
        await turn.edit(1, 2, { topic: "Health" }, at + 2, "sylo");
        await other.add("Likes tea", at + 3, { outside: false });
        await sweep.add("Works at Finch", at + 4, { outside: false });
        expect(kept).toBe(2);
      },
      undefined,
      undefined,
      { factKept: () => void kept++ },
    );
  });
});

describe("a told note written in a step (what your Sylo said)", () => {
  it("is told to no device, gives the Journal no line, and is never taken for one of the person's facts", async () => {
    // Break: a told note written through the fact's add, which sends its words to every device (Mepedia lists it), writes `memory.added`, and in lab may take
    // it for the same thing as one of the person's facts.
    const heard: { kind: string; ids: number[] }[] = [];
    await withDesk(
      "notes-told-step",
      async (desk, sent) => {
        const at = Date.UTC(2026, 9, 6, 12, 0, 0);
        const sweep = announcing(desk, { source: () => LEGACY_SOURCE, outside: () => false, cause: "sweep", thread: () => undefined });
        await sweep.add("You love a quiet dinner in Rome", at, { outside: false });
        const told = await sweep.step((notes) =>
          notes.addTold("Suggested Roscioli for a quiet dinner in Rome", at + 1, { outside: true, by: "sylo", told: "suggested" }),
        );
        expect(told).toMatchObject({ told: "suggested", outside: true });
        const frames = sent.all.flatMap((frame) => (frame.type === "note" ? [frame.note] : []));
        expect(frames).toEqual([1]);
        // The count devices are told is the person's notes alone, after the told note too.
        const counts = sent.all.flatMap((frame) => (frame.type === "notes" ? [frame.count] : []));
        expect(counts.at(-1)).toBe(1);
        expect(await sweep.list({ limit: 10 })).toEqual([expect.objectContaining({ text: "You love a quiet dinner in Rome", version: 1 })]);
        // A search finds a told note only where it asks for told notes (forgetting what names a subject asks).
        expect((await sweep.search("Roscioli", 10)).map((each) => each.id)).toEqual([]);
        expect((await sweep.search("Roscioli", 10, { withTold: true })).map((each) => each.id)).toEqual([told.id]);
        // Its removal (forgetting what names a subject) tells devices it is gone and carries none of its words, so nothing offers to put it back.
        // Break: the removal's `was` holding the told note's words, which a receipt's Put back then restores into Mepedia as a fact.
        await sweep.removeSeen([{ id: told.id, version: told.version }], at + 3);
        const gone = sent.all.flatMap((frame) => (frame.type === "note" && frame.note === told.id ? [frame] : []));
        expect(gone).toHaveLength(1);
        expect(gone[0]).not.toHaveProperty("was");
        // And the Journal hears of the person's fact alone, never of the told note's going.
        expect(heard).toEqual([{ kind: "memory.added", ids: [1] }]);
        // A plain add of a told kind is refused nowhere, but the told add refuses a note that is not told.
        await expect(sweep.step((notes) => notes.addTold("You live in Lisbon", at + 2, { outside: false }))).rejects.toThrow();
      },
      (notes) => notes,
      (task) => task(),
      { journal: { noted: (kind, notes) => void heard.push({ kind, ids: notes.map((note) => note.id) }) } },
    );
  });
});
