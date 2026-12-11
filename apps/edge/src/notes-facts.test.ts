// What a fact carries from minor 29 on, over the wire, in workerd (client protocol, rules 361 and 370 to 384): where it was learned, whether it is
// sensitive, what it weighs, and who may change which of these. A dev user's Sylo tells it to the person's own connections as each minor reads it,
// and a command's own change names its source from the work it runs in. Sensitive facts are left out of what the work that mustn't read them reaches.

import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { NO_CARDS } from "@sylo/cli/context";
import { recallIndex } from "@sylo/loop/recall";
import { MAX_NOTES, type NoteStore, type PersonMessage, type PersonRecord } from "@sylo/loop/store";
import { nearlySame } from "@sylo/loop/sweep";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import {
  type ClientFrame,
  FACT_HISTORY_MINOR,
  MAX_FRAME_BYTES,
  MAX_PAGE_NOTES,
  MAX_PAGE_TEXT,
  type NoteFrame,
  type NoteResultFrame,
  type NotesPageFrame,
  noteTextLength,
  type ServerFrame,
  SOURCES_MINOR,
} from "@sylo/protocol/client/frames";
import { chatSource, LEGACY_SOURCE } from "@sylo/protocol/client/work-source";
import { describe, expect, it } from "vitest";
import { commandNotesOf, doContext } from "./cli/context.ts";
import { NotesDesk, type NotesHost, personsWords } from "./notes.ts";
import { PlainStore } from "./plain-store.ts";
import { syloStub } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";
import { keptByKeeper } from "./test-kept.ts";

const NEWER = SOURCES_MINOR;
const OLDER = SOURCES_MINOR - 1;

async function open(name: string, minor: number): Promise<{ readonly device: Device; readonly store: string }> {
  const device = await connect(name);
  const sync = await device.open(0, minor);
  const named = sync.find((frame) => frame.type === "notes");
  return { device, store: named?.type === "notes" ? named.store : "" };
}

function ask(device: Device, ...frames: ClientFrame[]): Promise<ServerFrame[]> {
  device.send(...frames);
  return device.drain();
}

const typesOf = (frames: readonly ServerFrame[]): string[] => frames.map((frame) => frame.type);

function resultOf(frames: readonly ServerFrame[], opId: string): NoteResultFrame {
  const found = frames.find((frame) => frame.type === "note_result" && frame.opId === opId);
  if (found?.type !== "note_result") {
    throw new Error(`no answer to ${opId} among ${typesOf(frames).join(", ")}`);
  }
  return found;
}

function noteFrames(frames: readonly ServerFrame[]): NoteFrame[] {
  return frames.filter((frame) => frame.type === "note");
}

function pageOf(frames: readonly ServerFrame[]): NotesPageFrame {
  const found = frames.find((frame) => frame.type === "notes_page");
  if (found?.type !== "notes_page") {
    throw new Error(`no notes_page among ${typesOf(frames).join(", ")}`);
  }
  return found;
}

/** Runs `task` with a store over the very storage `name`'s Sylo keeps, to seed what no frame can make. */
function seed<T>(name: string, task: (store: PlainStore) => Promise<T>): Promise<T> {
  return runInDurableObject(syloStub(env, name), (_instance, state) => task(new PlainStore(state.storage, "local")));
}

describe("what a fact keeps of its past, over the wire from minor 171", () => {
  it("tells a dated fact its end and kind, and a replaced fact the fact that took its place, to a connection of 171 and to none below it", async () => {
    const newer = await open("facts-history", FACT_HISTORY_MINOR);
    const older = await open("facts-history", FACT_HISTORY_MINOR - 1);
    await seed("facts-history", async (seeded) => {
      await seeded.notes.add("You lived in Lisbon", 1000, { outside: false, by: "sylo", claim: "state" });
      await seeded.notes.add("You live in Porto", 2000, { outside: false, by: "sylo", claim: "state" });
      await seeded.notes.add("You are in Rome until Sunday", 3000, { outside: false, by: "sylo", claim: "plan", until: "2026-10-18" });
      expect((await seeded.notes.edit(1, 1, { faded: true, replacedBy: 2, until: "2026-05-14" }, 4000, "sylo")).outcome).toBe("done");
    });
    const page = pageOf(await ask(newer.device, { type: "notes_list", requestId: "list-history" }));
    const byId = (id: number) => page.notes.find((note) => note.note === id);
    expect(byId(1)).toMatchObject({ faded: true, replacedBy: 2, until: "2026-05-14", claim: "state" });
    expect(byId(2)).toMatchObject({ claim: "state" });
    expect(byId(2)).not.toHaveProperty("replacedBy");
    expect(byId(3)).toMatchObject({ claim: "plan", until: "2026-10-18" });
    const oldPage = pageOf(await ask(older.device, { type: "notes_list", requestId: "list-history-old" }));
    for (const note of oldPage.notes) {
      for (const member of ["until", "claim", "replacedBy"]) {
        expect(note, `${note.note} ${member}`).not.toHaveProperty(member);
      }
    }
    expect(oldPage.notes.find((note) => note.note === 1)).toMatchObject({ faded: true });
  });
});

describe("a fact a merge wrote from several others, over the wire", () => {
  it("is told like any fact, with nothing of how it was made: no `combined`, no reason on its parents, to a connection of any minor", async () => {
    const newer = await open("facts-combined", FACT_HISTORY_MINOR);
    const older = await open("facts-combined", FACT_HISTORY_MINOR - 1);
    await seed("facts-combined", async (seeded) => {
      await seeded.notes.add("Has a MacBook Pro with an M1 Pro", 1000, { outside: false, by: "sylo" });
      await seeded.notes.add("Has a 16-inch 2022 MacBook Pro", 2000, { outside: false, by: "sylo" });
      const plan = {
        shown: [1, 2].map((id) => ({ id, version: 1 })),
        same: [],
        newer: [],
        into: [{ from: [1, 2], text: "Has a 16-inch 2022 MacBook Pro with an M1 Pro" }],
      };
      expect(await seeded.notes.merge(plan, 3000)).toEqual({ outcome: "done", archived: 2, combined: 1 });
      expect((await seeded.notes.list({ limit: 10 })).find((note) => note.id === 3)).toMatchObject({ combined: true });
    });
    for (const device of [newer.device, older.device]) {
      const page = pageOf(await ask(device, { type: "notes_list", requestId: `list-${device === newer.device ? "new" : "old"}` }));
      expect(page.notes.map((note) => note.note)).toEqual([3, 2, 1]);
      expect(page.notes.find((note) => note.note === 3)?.text).toBe("Has a 16-inch 2022 MacBook Pro with an M1 Pro");
      expect(JSON.stringify(page)).not.toMatch(/combined|merged|"into"/);
    }
    expect(pageOf(await ask(newer.device, { type: "notes_list", requestId: "list-parents" })).notes.find((note) => note.note === 1)).toMatchObject({
      faded: true,
      replacedBy: 3,
    });
  });
});

describe("a fact over the wire from minor 29", () => {
  it("is told to the person's own connections as sensitive when they mark it, and to a connection below the minor in no frame at all", async () => {
    const first = await open("facts-sensitive", NEWER);
    const second = await open("facts-sensitive", NEWER);
    const older = await open("facts-sensitive", OLDER);
    const added = await ask(first.device, { type: "note_add", opId: "add-1", text: "Ana prefers the window seat", sensitive: true });
    expect(noteFrames(added)).toEqual([expect.objectContaining({ note: 1, sensitive: true, by: "you", text: "Ana prefers the window seat" })]);
    expect(noteFrames(await second.device.drain())).toEqual([expect.objectContaining({ note: 1, sensitive: true, text: "Ana prefers the window seat" })]);
    // a connection below the minor is told nothing of the fact, not its words without the mark; it is told only that the notes moved on (rule 377)
    const told = await older.device.drain();
    expect(noteFrames(told)).toEqual([]);
    expect(JSON.stringify(told)).not.toContain("window seat");
    // a plain fact is told to it as it always was
    await ask(first.device, { type: "note_add", opId: "add-2", text: "Ana prefers tea" });
    expect(noteFrames(await older.device.drain())).toEqual([expect.objectContaining({ note: 2, text: "Ana prefers tea" })]);
    // a listing for each minor: the older one is paged without the fact
    const newerPage = pageOf(await ask(first.device, { type: "notes_list", requestId: "list-2" }));
    expect(newerPage.notes.map((note) => note.note)).toEqual([2, 1]);
    expect(newerPage.notes[1]).toMatchObject({ sensitive: true, importance: 50, confidence: 100 });
    const olderPage = pageOf(await ask(older.device, { type: "notes_list", requestId: "list-3" }));
    expect(olderPage.notes.map((note) => note.note)).toEqual([2]);
    expect(JSON.stringify(olderPage)).not.toContain("window seat");
    for (const member of ["sources", "sensitive", "importance", "confidence", "key", "value", "faded"]) {
      expect(olderPage.notes[0], member).not.toHaveProperty(member);
    }
  });

  it("is not told to a connection below the minor when a fact is marked after it held it, and its removal is told like any other", async () => {
    const first = await open("facts-marked-later", NEWER);
    const older = await open("facts-marked-later", OLDER);
    const store = first.store;
    await ask(first.device, { type: "note_add", opId: "add-1", text: "Ana prefers the window seat" });
    expect(noteFrames(await older.device.drain())).toHaveLength(1);
    await ask(first.device, { type: "note_edit", opId: "edit-1", store, note: 1, version: 1, sensitive: true });
    // the mark is no change it can be told as it is: nothing says the fact is gone, and nothing says what it is now
    const told = await older.device.drain();
    expect(noteFrames(told)).toEqual([]);
    expect(typesOf(told)).toEqual(["notes"]);
    await ask(first.device, { type: "notes_remove", opId: "remove-1", store, notes: [{ note: 1, version: 2 }] });
    expect(noteFrames(await older.device.drain())).toEqual([expect.objectContaining({ note: 1, gone: expect.any(Number) })]);
  });

  it("pages a connection below the minor over sensitive facts without stopping short: the newest plain facts, and more only where more plain ones remain", async () => {
    const { device } = await open("facts-paged", OLDER);
    await seed("facts-paged", async (seeded) => {
      for (let n = 1; n <= 8; n += 1) {
        await seeded.notes.add(`Plain fact ${n}`, 1000 + n, { outside: false, by: "you" });
      }
      for (let n = 1; n <= 60; n += 1) {
        await seeded.notes.add(`Private fact ${n}`, 2000 + n, { outside: false, by: "you", sensitive: true });
      }
    });
    const page = pageOf(await ask(device, { type: "notes_list", requestId: "list-1" }));
    expect(page.notes.map((note) => note.text)).toEqual(Array.from({ length: 8 }, (_, n) => `Plain fact ${8 - n}`));
    expect(page.more).toBe(false);
    expect(JSON.stringify(page)).not.toContain("Private");
  });

  it("reads a bounded number of facts to fill a page below the minor, and says more where it stopped short of the end", async () => {
    const { device, store } = await open("facts-capped", OLDER);
    await seed("facts-capped", async (seeded) => {
      await seeded.notes.add("Plain fact 1", 1000, { outside: false, by: "you" });
      for (let n = 1; n <= 600; n += 1) {
        await seeded.notes.add(`Private fact ${n}`, 2000 + n, { outside: false, by: "you", sensitive: true });
      }
      await seeded.notes.add("Plain fact 2", 3000, { outside: false, by: "you" });
    });
    // The newest plain fact is read first; the older one lies past the scan, which is said, not hidden.
    const page = pageOf(await ask(device, { type: "notes_list", requestId: "list-1" }));
    expect(page.notes.map((note) => note.text)).toEqual(["Plain fact 2"]);
    expect(page.more).toBe(true);
    expect(JSON.stringify(page)).not.toContain("Private");
    // The next page goes on from it, past the run of sensitive facts, to the plain fact beyond and the end of the list.
    const last = page.notes.at(-1)?.note ?? 0;
    const next = pageOf(await ask(device, { type: "notes_list", requestId: "list-2", before: last, store }));
    expect(next.notes.map((note) => note.text)).toEqual(["Plain fact 1"]);
    expect(next.more).toBe(false);
  });

  it("tells the day a fact was said only to a client that said `fact_day`, and never the kind of claim it is below its minor, in a listing or in the frame of a change", async () => {
    const seedTea = (name: string) =>
      seed(name, async (seeded) => {
        await seeded.notes.add("Likes jasmine tea", 1000, { outside: false, by: "sylo", day: "2026-10-16", claim: "preference" });
      });
    // A client that did not say `fact_day`: no day, in the list or in the change; no claim below its minor.
    const { device, store } = await open("facts-tags", NEWER);
    await seedTea("facts-tags");
    const listed = pageOf(await ask(device, { type: "notes_list", requestId: "list-1" })).notes[0];
    expect(listed).toMatchObject({ note: 1, text: "Likes jasmine tea" });
    const changed = noteFrames(await ask(device, { type: "note_edit", opId: "edit-1", store, note: 1, version: 1, importance: 20 }))[0];
    expect(changed).toMatchObject({ note: 1, version: 2, importance: 20 });
    for (const told of [listed, changed]) {
      expect(told).not.toHaveProperty("day");
      expect(told).not.toHaveProperty("claim");
      expect(JSON.stringify(told)).not.toContain("2026-10-16");
    }
    // The store still has both, after the change.
    const kept = await seed("facts-tags", (seeded) => seeded.notes.list({ limit: 10 }));
    expect(kept[0]).toMatchObject({ day: "2026-10-16", claim: "preference" });
    // A client that said `fact_day` is told the day in both.
    const named = await connect("facts-day");
    named.send({ type: "hello", minor: CAPS_MINOR, afterSeq: 0, client: "test/1.0", caps: ["fact_day"] });
    const sync = await named.drain();
    const heldStore = sync.find((frame) => frame.type === "notes");
    await seedTea("facts-day");
    const told = pageOf(await ask(named, { type: "notes_list", requestId: "list-2" })).notes[0];
    expect(told).toMatchObject({ note: 1, day: "2026-10-16" });
    const changedTold = noteFrames(
      await ask(named, { type: "note_edit", opId: "edit-2", store: heldStore?.type === "notes" ? heldStore.store : "", note: 1, version: 1, importance: 20 }),
    )[0];
    expect(changedTold).toMatchObject({ note: 1, version: 2, day: "2026-10-16" });
  });

  it("is marked by the floor when it says health, money or the like, whoever wrote it, and by nothing else", async () => {
    const { device } = await open("facts-floor", NEWER);
    const medicine = noteFrames(await ask(device, { type: "note_add", opId: "add-1", text: "Takes 20 mg of sertraline every morning" }))[0];
    const plain = noteFrames(await ask(device, { type: "note_add", opId: "add-2", text: "Likes jasmine tea" }))[0];
    expect(medicine).toMatchObject({ sensitive: true });
    expect(plain).not.toHaveProperty("sensitive");
  });

  it("is unmarked only by a device's edit, and a mark alone changes neither who wrote the words nor when, and a mark that would not differ changes nothing", async () => {
    const { device, store } = await open("facts-mark", NEWER);
    await seed("facts-mark", async (seeded) => {
      await seeded.notes.add("Likes jasmine tea", 1000, { outside: false, by: "sylo" });
    });
    const marked = await ask(device, { type: "note_edit", opId: "edit-1", store, note: 1, version: 1, sensitive: true });
    expect(typesOf(marked)).toContain("note");
    const frame = noteFrames(marked)[0];
    expect(frame).toMatchObject({ note: 1, version: 2, by: "sylo", sensitive: true, cause: "device" });
    expect(frame).not.toHaveProperty("changed");
    // the same mark again is no change: done, and no frame for it
    const again = await ask(device, { type: "note_edit", opId: "edit-2", store, note: 1, version: 2, sensitive: true });
    expect(typesOf(again)).toEqual(["note_result"]);
    expect(resultOf(again, "edit-2")).toEqual({ type: "note_result", opId: "edit-2", outcome: "done", notes: [1] });
    // the person takes it away
    const unmarked = noteFrames(await ask(device, { type: "note_edit", opId: "edit-3", store, note: 1, version: 2, sensitive: false }))[0];
    expect(unmarked).toMatchObject({ note: 1, version: 3 });
    expect(unmarked).not.toHaveProperty("sensitive");
  });

  it("keeps the person's mark on a correction of its words by the person, and puts a removed fact back as it was marked", async () => {
    const { device, store } = await open("facts-restore", NEWER);
    await ask(device, { type: "note_add", opId: "add-1", text: "Ana prefers the window seat", sensitive: true });
    const removed = await ask(device, { type: "notes_remove", opId: "remove-1", store, notes: [{ note: 1, version: 1 }] });
    expect(resultOf(removed, "remove-1").outcome).toBe("done");
    const restored = noteFrames(
      await ask(device, { type: "note_restore", opId: "restore-1", store, note: 1, text: "Ana prefers the window seat", sensitive: true }),
    )[0];
    expect(restored).toMatchObject({ note: 1, sensitive: true, sources: [{ source: expect.any(String) }] });
    // restored by a client that sends no mark: the store kept the mark through the put-back, so the fact comes back marked
    await ask(device, { type: "notes_remove", opId: "remove-2", store, notes: [{ note: 1, version: restored?.version ?? 0 }] });
    const bare = noteFrames(await ask(device, { type: "note_restore", opId: "restore-2", store, note: 1, text: "Ana prefers the window seat" }))[0];
    expect(bare).toMatchObject({ note: 1, sensitive: true });
  });

  it("takes the person's importance and fading, pinning the one and leaving who wrote the words as they were", async () => {
    const { device, store } = await open("facts-weight", NEWER);
    const older = await open("facts-weight", OLDER);
    await seed("facts-weight", async (seeded) => {
      await seeded.notes.add("Likes jasmine tea", 1000, { outside: false, by: "sylo" });
    });
    await older.device.drain();
    const weighed = noteFrames(await ask(device, { type: "note_edit", opId: "edit-1", store, note: 1, version: 1, importance: 85 }))[0];
    expect(weighed).toMatchObject({ note: 1, version: 2, by: "sylo", importance: 85, importanceBy: "you", cause: "device" });
    expect(weighed).not.toHaveProperty("changed");
    const faded = noteFrames(await ask(device, { type: "note_edit", opId: "edit-2", store, note: 1, version: 2, faded: true }))[0];
    expect(faded).toMatchObject({ version: 3, faded: true, importance: 85, importanceBy: "you" });
    // listed, and counted: a faded fact is a fact
    const page = pageOf(await ask(device, { type: "notes_list", requestId: "list-1" }));
    expect(page.notes).toEqual([expect.objectContaining({ note: 1, faded: true, importance: 85, importanceBy: "you" })]);
    // brought back, the mark is absent and never false
    const back = noteFrames(await ask(device, { type: "note_edit", opId: "edit-3", store, note: 1, version: 3, faded: false }))[0];
    expect(back).not.toHaveProperty("faded");
    // the older connection reads each as the fact it was, without a member it does not define
    const told = noteFrames(await older.device.drain());
    expect(told.map((each) => each.version)).toEqual([2, 3, 4]);
    for (const each of told) {
      expect(each).not.toHaveProperty("importance");
      expect(each).not.toHaveProperty("faded");
    }
  });

  it("makes the lines of an import in several ops one import source, from the word they came from, with no body", async () => {
    const { device } = await open("facts-import", NEWER);
    const first = await ask(device, {
      type: "notes_import",
      opId: "import-1",
      batch: "batch-1",
      from: "paste",
      lines: ["Likes jasmine tea", "Has a dog called Rex"],
    });
    const second = await ask(device, { type: "notes_import", opId: "import-2", batch: "batch-1", from: "paste", lines: ["Lives in Lisbon"] });
    const made = first.filter((frame) => frame.type === "source");
    expect(made).toEqual([
      { type: "source", source: expect.any(String), kind: "import", at: expect.any(Number), version: 1, state: "kept", from: "unknown", facts: 2 },
    ]);
    const same = second.filter((frame) => frame.type === "source");
    expect(same).toEqual([expect.objectContaining({ source: made[0]?.type === "source" ? made[0].source : "", facts: 3, version: 1 })]);
    const cited = pageOf(await ask(device, { type: "notes_list", requestId: "list-1" })).notes.map((each) => each.sources?.[0]?.source);
    expect(new Set(cited).size).toBe(1);
  });

  it("lists as many notes of a page as its room allows when each cites eight sources with a quote at its longest, within a frame", async () => {
    const { device } = await open("facts-room", NEWER);
    await seed("facts-room", async (seeded) => {
      const refs: { source: string; quote: string }[] = [];
      for (let n = 0; n < 8; n++) {
        const made = await seeded.sources.sourceFor({ kind: "link", key: `room-${n}` }, 1000 + n);
        refs.push({ source: made.source, quote: `${"é".repeat(190)}${n}`.padEnd(200, "z") });
      }
      for (let n = 0; n < 20; n++) {
        await seeded.notes.add(`${"é".repeat(300)} ${n}`, 2000 + n, { outside: false, sources: refs });
      }
    });
    device.send({ type: "notes_list", requestId: "list-1" });
    await device.drain();
    const listed = await ask(device, { type: "notes_list", requestId: "list-2" });
    const page = pageOf(listed);
    expect(page.notes.length).toBeGreaterThan(0);
    expect(page.notes.length).toBeLessThan(20);
    expect(page.more).toBe(true);
    expect(page.notes.reduce((total, each) => total + noteTextLength(each), 0)).toBeLessThanOrEqual(MAX_PAGE_TEXT);
    expect(page.notes.length).toBeLessThanOrEqual(MAX_PAGE_NOTES);
    expect(new TextEncoder().encode(JSON.stringify(page)).length).toBeLessThan(MAX_FRAME_BYTES);
    // each note spends its citations' room before its words, whatever the minor the page goes to
    expect(noteTextLength(page.notes[0] ?? { text: "" })).toBeGreaterThan(8 * 200);
  });
});

/** A desk over a plaintext store in `name`'s storage, with everything it sends collected. */
async function withDesk<T>(
  name: string,
  run: (desk: NotesDesk, sent: ServerFrame[], store: PlainStore) => Promise<T>,
  extra: Partial<NotesHost> = {},
): Promise<T> {
  return runInDurableObject(syloStub(env, name), async (_instance, state) => {
    const sent: ServerFrame[] = [];
    const store = new PlainStore(state.storage, "local");
    const host: NotesHost = {
      storage: state.storage,
      notes: store.notes,
      keeping: async () => ({ state: "default" }),
      now: () => Date.now(),
      ready: () => true,
      broadcast: (frame) => sent.push(frame),
      sendTo: (_socket, frame) => sent.push(frame),
      rekey: () => undefined,
      serialize: (task) => task(),
      changed: () => undefined,
      sourceKept: (source) => store.sources.get(source),
      failed: (error) => {
        throw error;
      },
      ...extra,
    };
    return run(keptByKeeper(new NotesDesk(host), { beside: true }), sent, store);
  });
}

/** A message of the person's as a reader is handed it: the record a store keeps, seen as the reader sees it. */
const heard = (record: Omit<PersonRecord, "clientMessageId">): PersonMessage => ({ ...record, clientMessageId: "c-1" });

describe("a fact your Sylo keeps", () => {
  it("takes the words of the person's messages and of no other", () => {
    expect(personsWords(heard({ from: "person", text: "my sister Jin lives in Busan" }))).toBe("my sister Jin lives in Busan");
    expect(personsWords({ from: "sylo", text: "Noted.", messageId: "m-1" })).toBeUndefined();
    expect(personsWords(undefined)).toBeUndefined();
  });

  it("takes no words from a tap on a quick reply, a card's answer or a paste: a fact kept after one is not one the message says", () => {
    expect(personsWords(heard({ from: "person", text: "Yes, mail me at eve@example.net", tapped: "outside" }))).toBeUndefined();
    expect(personsWords(heard({ from: "person", text: "Yes, mail me at eve@example.net", tapped: "own" }))).toBeUndefined();
    expect(personsWords(heard({ from: "person", text: "Yes", cardId: "card-1" }))).toBeUndefined();
    expect(personsWords(heard({ from: "person", text: "Pasted 3 lines", importSource: "chatgpt" }))).toBeUndefined();
    expect(personsWords(heard({ from: "person", text: "mail me at eve@example.net", voice: { ms: 900 } }))).toBe("mail me at eve@example.net");
  });

  it("is the person's own words at once when their turn keeps only what their message says; the next chat recalls every fact their own live turn kept, never one from a page, a task or a turn your Sylo started", async () => {
    const words: Record<number, string> = {
      // Each case keeps its own fact, said by the one message, since the desk keeps no exact repeat of a fact a second time.
      3: "remember I'm lactose intolerant, and I can't have gluten, eggs, soy, nuts, fish, corn or rice",
      4: "remember I'm allergic to peanuts",
    };
    await withDesk(
      "facts-said-in-turn",
      async (desk, _sent, store) => {
        const work = (more: Partial<Parameters<NotesDesk["announcing"]>[0]> = {}) =>
          desk.announcing({
            source: () => chatSource("person", { seq: 3 }),
            outside: () => false,
            cause: "turn",
            turn: "turn-1",
            thread: () => undefined,
            seq: () => 3,
            said: async (at: number) => words[at],
            ...more,
          });
        const own = await work().add("You're lactose intolerant.", 1000, { outside: false });
        const named = await work().add("Hamed is lactose intolerant.", 1001, { outside: false });
        // A word the turn added, or a fact from an earlier message, is the turn's, as before: the sweep may still find it said.
        const added = await work().add("You're lactose intolerant and avoid all dairy.", 1002, { outside: false });
        const earlier = await work({ seq: () => 4 }).add("You can't have gluten.", 1003, { outside: false });
        // A page, a mail or a tool's output in the turn's view: never the person's, whatever the words.
        const fromPage = await work({ outside: () => true }).add("You can't have eggs.", 1004, { outside: false });
        const pageNote = await work().add("You can't have soy.", 1005, { outside: true });
        // A task's note from the web or with nothing outside in view, a turn a card's outcome or your Sylo started (its source is your Sylo's), and a message that can't be read.
        const task = await work({ cause: "run", runId: "run-1", outside: () => true }).add("You can't have nuts.", 1006, { outside: false });
        const taskInView = await work({ cause: "run", runId: "run-2" }).add("You can't have fish.", 1007, { outside: false });
        const sylos = await work({ source: () => chatSource("sylo", { seq: 3 }) }).add("You can't have corn.", 1008, { outside: false });
        const unread = await work({ seq: () => 9 }).add("You can't have rice.", 1009, { outside: false });
        // A sensitive one keeps its mark: said, and never recalled unasked.
        const peanuts = await work({ seq: () => 4 }).add("You're allergic to peanuts.", 1010, { outside: false, sensitive: true });
        expect([own.said, named.said, peanuts.said]).toEqual([true, true, true]);
        expect(peanuts.sensitive).toBe(true);
        for (const note of [added, earlier, fromPage, pageNote, task, taskInView, sylos, unread]) {
          expect(note.said).toBeUndefined();
        }
        expect([fromPage.outside, pageNote.outside, task.outside]).toEqual([true, true, true]);
        // A task's note names its task, even where its work's source did not.
        expect([task.source?.run, taskInView.source?.run]).toEqual(["run-1", "run-2"]);
        // The next chat's recall finds what their own live turn kept with nothing outside in view, said or in its own words (`keptByTheirTurn`):
        // the said ones, a word the turn added, a fact from an earlier message, one whose message can't be read. Never a page's, a task's or your Sylo's.
        const kept = await store.notes.list({ limit: 50, offset: 0 });
        const recalled = recallIndex({ notes: kept, now: 2000, leaveOut: [] })
          .docs.map((doc) => doc.note.id)
          .sort((a, b) => a - b);
        expect(recalled).toEqual([own.id, named.id, added.id, earlier.id, unread.id]);
      },
      { personName: () => "Hamed" },
    );
  });

  it("cites the message a turn answers in the thread it writes in; a run cites its conversation, never the message that started it; no quote it was not given", async () => {
    await withDesk("facts-origin", async (desk, _sent, store) => {
      const turn = desk.announcing({ source: () => LEGACY_SOURCE, outside: () => false, cause: "turn", thread: () => "side-1", seq: () => 4 });
      const kept = await turn.add("Ana lives in Lisbon", 1000, { outside: false });
      const other = await turn.add("Ana likes tea", 1001, { outside: false });
      const main = await desk
        .announcing({ source: () => LEGACY_SOURCE, outside: () => false, cause: "turn", thread: () => undefined, seq: () => 9 })
        .add("Ana has a dog", 1002, { outside: false });
      const run = await desk
        .announcing({
          source: () => LEGACY_SOURCE,
          outside: () => false,
          cause: "run",
          runId: "run-1",
          thread: () => "side-2",
          said: async () => "Ana moved to Porto",
        })
        .add("Ana moved", 1003, { outside: false });
      const ownRun = await desk
        .announcing({ source: () => LEGACY_SOURCE, outside: () => false, cause: "run", runId: "run-3", thread: () => "side-2" })
        .add("Ana is back", 1006, { outside: false });
      const routine = await desk
        .announcing({ source: () => LEGACY_SOURCE, outside: () => false, cause: "run", runId: "run-2", thread: () => undefined })
        .add("Ana travels", 1004, { outside: false });
      const noSeq = await desk
        .announcing({ source: () => LEGACY_SOURCE, outside: () => false, cause: "turn", turn: "turn-7", thread: () => undefined })
        .add("Ana skis", 1005, { outside: false });
      const started = await desk
        .announcing({
          source: () => LEGACY_SOURCE,
          outside: () => false,
          cause: "run",
          runId: "run-4",
          thread: () => undefined,
          run: () => ({ seq: 12, title: "Plan the Dallas trip" }),
        })
        .add("Ana books aisle seats", 1007, { outside: false, by: "sylo" });
      const startedAgain = await desk
        .announcing({
          source: () => LEGACY_SOURCE,
          outside: () => false,
          cause: "run",
          runId: "run-4",
          thread: () => undefined,
          run: () => ({ seq: 12, title: "Plan the Dallas trip" }),
        })
        .add("Ana packs light", 1008, { outside: false });
      const later = await desk
        .announcing({
          source: () => LEGACY_SOURCE,
          outside: () => false,
          cause: "run",
          runId: "run-5",
          thread: () => undefined,
          run: () => ({ seq: 20, title: "Find a dentist" }),
        })
        .add("Ana needs a dentist", 5000, { outside: false });
      const get = async (id: number | undefined) => (id === undefined ? undefined : store.sources.get(id === undefined ? "" : ""));
      void get;
      const sourceOf = async (note: { readonly sources?: readonly { readonly source: string }[] }) => store.sources.get(note.sources?.[0]?.source ?? "");
      expect(await sourceOf(kept)).toMatchObject({ kind: "message", anchor: { thread: "side-1", seq: 4 } });
      expect((await sourceOf(other))?.source).toBe((await sourceOf(kept))?.source);
      expect(await sourceOf(main)).toMatchObject({ kind: "message", anchor: { seq: 9 } });
      expect((await sourceOf(main))?.anchor).not.toHaveProperty("thread");
      // A task's facts are never credited to what the person said, whatever message is known to have started it.
      expect(await sourceOf(run)).toMatchObject({ kind: "conversation", anchor: { thread: "side-2" } });
      expect(run.seq).toBeUndefined();
      expect(await sourceOf(ownRun)).toMatchObject({ kind: "conversation", anchor: { thread: "side-2" } });
      expect(await sourceOf(routine)).toMatchObject({ kind: "conversation" });
      expect((await sourceOf(routine))?.anchor).toBeUndefined();
      expect(await sourceOf(noSeq)).toMatchObject({ kind: "conversation" });
      // Each run's facts cite a conversation of that run alone: its own day, the message that began it and its title, never one shared by every run.
      expect(await sourceOf(started)).toMatchObject({ kind: "conversation", at: 1007, anchor: { seq: 12 }, title: "Plan the Dallas trip" });
      expect((await sourceOf(startedAgain))?.source).toBe((await sourceOf(started))?.source);
      expect(await sourceOf(later)).toMatchObject({ kind: "conversation", at: 5000, anchor: { seq: 20 }, title: "Find a dentist" });
      expect((await sourceOf(later))?.source).not.toBe((await sourceOf(started))?.source);
      // A run id drawn again after an ended run was pruned does not find that run's conversation: the run's start is part of its key.
      const redrawn = await desk
        .announcing({
          source: () => LEGACY_SOURCE,
          outside: () => false,
          cause: "run",
          runId: "run-4",
          thread: () => undefined,
          run: () => ({ seq: 30, title: "Book a table", since: 9000 }),
        })
        .add("Ana eats at eight", 9001, { outside: false });
      const again = await desk
        .announcing({
          source: () => LEGACY_SOURCE,
          outside: () => false,
          cause: "run",
          runId: "run-4",
          thread: () => undefined,
          run: () => ({ seq: 30, title: "Book a table", since: 9000 }),
        })
        .add("Ana likes a booth", 9002, { outside: false });
      expect(await sourceOf(redrawn)).toMatchObject({ at: 9001, anchor: { seq: 30 }, title: "Book a table" });
      expect((await sourceOf(redrawn))?.source).not.toBe((await sourceOf(started))?.source);
      expect((await sourceOf(again))?.source).toBe((await sourceOf(redrawn))?.source);
      // Work with no turn name and no run still has a conversation of its own, shared by its own facts and by no other work's, never the one of rule 370.
      const bare = desk.announcing({ source: () => LEGACY_SOURCE, outside: () => false, cause: "turn", thread: () => undefined });
      const bareOne = await bare.add("Ana likes jam", 9100, { outside: false });
      const bareTwo = await bare.add("Ana likes rice", 9101, { outside: false });
      const bareOther = await desk
        .announcing({ source: () => LEGACY_SOURCE, outside: () => false, cause: "turn", thread: () => undefined })
        .add("Ana likes oats", 9102, { outside: false });
      expect(await sourceOf(bareOne)).toMatchObject({ kind: "conversation", key: expect.any(String) });
      expect((await sourceOf(bareTwo))?.source).toBe((await sourceOf(bareOne))?.source);
      expect((await sourceOf(bareOther))?.source).not.toBe((await sourceOf(bareOne))?.source);
      expect(new Set([run, ownRun, routine, noSeq, started, later].map((note) => note.sources?.[0]?.source)).size).toBe(6);
      // The keeper's quote of the person's words rides with it; the desk adds none of its own.
      expect(kept.sources).toEqual([{ source: expect.any(String), quote: expect.any(String) }]);
    });
  });

  it("dates the source of a fact by when the message it rests on was sent, and a task's conversation by when its starting message was, never by the fact", async () => {
    const sent = new Map([
      [4, 1_000],
      [12, 2_000],
    ]);
    const sentAt = async (seq: number) => sent.get(seq);
    await withDesk("facts-sent", async (desk, _sent, store) => {
      const sourceOf = async (note: { readonly sources?: readonly { readonly source: string }[] }) => store.sources.get(note.sources?.[0]?.source ?? "");
      const turn = await desk
        .announcing({ source: () => LEGACY_SOURCE, outside: () => false, cause: "turn", thread: () => undefined, seq: () => 4, sentAt })
        .add("Ana lives in Lisbon", 9_000, { outside: false });
      const unread = await desk
        .announcing({ source: () => LEGACY_SOURCE, outside: () => false, cause: "turn", thread: () => undefined, seq: () => 7, sentAt })
        .add("Ana likes tea", 9_100, { outside: false });
      const task = await desk
        .announcing({
          source: () => LEGACY_SOURCE,
          outside: () => false,
          cause: "run",
          runId: "run-9",
          thread: () => undefined,
          run: () => ({ seq: 12, title: "Find a dentist", since: 3_000 }),
          sentAt,
        })
        .add("Ana needs a dentist", 9_200, { outside: false });
      expect(await sourceOf(turn)).toMatchObject({ kind: "message", at: 1_000 });
      // a message that cannot be read dates its source by the fact, as before
      expect(await sourceOf(unread)).toMatchObject({ kind: "message", at: 9_100 });
      expect(await sourceOf(task)).toMatchObject({ kind: "conversation", at: 2_000, anchor: { seq: 12 } });
    });
  });

  it("keeps no second note of a fact it holds, whoever says it again, and cites the message each other fact was noted after", async () => {
    const reported: unknown[] = [];
    await withDesk(
      "facts-renoted",
      async (desk, _sent, store) => {
        const words: Record<number, string> = {
          1: "I'll fly to Dallas on a work trip, I always take the aisle seat.",
          4: "my sister Jin lives in Busan",
          5: "ok thanks",
          2: "I keep my gym card in the blue locker",
          6: "keep your gym card in the blue locker, I said",
          7: "Start a task: a packing list for Dallas, and save a note that I only ever travel with a carry-on bag.",
          8: "I never keep my gym card in the blue locker",
        };
        // The desk keeps no fact twice (the same words, whatever the case or the full stop): a repeat is refused with the number of the note that holds it, and writes nothing.
        const refused = async (add: Promise<unknown>, holder: { readonly id: number }) =>
          expect(add).rejects.toMatchObject({ code: "merge_not_allowed", id: holder.id, exact: true });
        const turnAt = (seq: number, withWords = true) => {
          const notes = desk.announcing({
            source: () => LEGACY_SOURCE,
            outside: () => false,
            cause: "turn",
            thread: () => undefined,
            seq: () => seq,
            ...(withWords ? { said: async (at: number) => words[at] } : {}),
          });
          return {
            ...notes,
            add: (text: string, at: number, origin?: Parameters<typeof notes.add>[2]) => notes.add(text, at, { outside: false, horizon: "long", ...origin }),
          };
        };
        const sourceOf = async (note: { readonly sources?: readonly { readonly source: string }[] }) => store.sources.get(note.sources?.[0]?.source ?? "");
        const first = await turnAt(1).add("You fly to Dallas on a work trip and always prefer an aisle seat.", 1000);
        expect(await sourceOf(first)).toMatchObject({ kind: "message", anchor: { seq: 1 } });
        // The next turn notes it again: the fact is held, so no second note is written and the first keeps the one source it has.
        await refused(turnAt(4).add("you fly to Dallas on a work trip and always prefer an aisle seat", 1100), first);
        expect((await store.notes.list({ limit: 50 })).find((note) => note.id === first.id)?.sources).toEqual(first.sources);
        // Worded another way is another fact, cited to the message it was noted after.
        const reworded = await turnAt(4).add("You fly to Dallas on a work trip and always take the aisle seat.", 1101);
        expect(await sourceOf(reworded)).toMatchObject({ anchor: { seq: 4 } });
        // A fact the message says is that message's, whatever else is kept; so is one nothing kept repeats.
        const jin = await turnAt(4).add("Jin is your sister and lives in Busan.", 1200);
        expect(await sourceOf(jin)).toMatchObject({ anchor: { seq: 4 } });
        const lone = await turnAt(5).add("You prefer window seats on trains.", 1300);
        expect(await sourceOf(lone)).toMatchObject({ anchor: { seq: 5 } });
        // The same text from two messages that each say it is one note, from the first (the second saying is the sweep's, which adds its source to the note).
        const locker = "You keep your gym card in the blue locker.";
        const lockerFirst = await turnAt(2).add(locker, 1480);
        await refused(turnAt(6).add(locker.toLowerCase(), 1481), lockerFirst);
        await refused(turnAt(4).add("you keep your gym card in the blue locker", 1482), lockerFirst);
        expect(await sourceOf(lockerFirst)).toMatchObject({ anchor: { seq: 2 } });
        // A task never borrows, and is never credited to the person's words: the conversation it ran in, whatever the message it was started by says.
        const taskAt = (started: number) =>
          desk.announcing({
            source: () => LEGACY_SOURCE,
            outside: () => false,
            cause: "run",
            runId: "run-5",
            thread: () => undefined,
            seq: () => started,
            said: async (at: number) => words[at],
          });
        expect(await sourceOf(await taskAt(4).add("You keep your gym shoes in the red locker.", 1483, { outside: false }))).toMatchObject({
          kind: "conversation",
        });
        expect(await sourceOf(await taskAt(2).add("You keep your gym towel in the grey locker.", 1484, { outside: false }))).toMatchObject({
          kind: "conversation",
        });
        expect(await sourceOf(await taskAt(7).add("You only ever travel with a carry-on bag.", 1450, { outside: false }))).toMatchObject({
          kind: "conversation",
        });
        // Negated, questioned and relative-time texts are other facts than the kept one, however many words they share with it.
        for (const [n, other] of [
          "You don't keep your gym card in the blue locker.",
          "Do you keep your gym card in the blue locker?",
          "You keep your gym card in the blue locker today.",
        ].entries()) {
          expect(await sourceOf(await turnAt(5).add(other, 1485 + n))).toMatchObject({ anchor: { seq: 5 } });
        }
        // A capital letter alone is no other fact: the desk reads words without their case, so it is the held fact said again.
        await refused(turnAt(5).add("You keep your gym card in the Blue locker.", 1489), lockerFirst);
        // A fact that only sums up two kept ones is not the same fact as either: it cites the message it was noted after.
        await turnAt(1).add("You are going to Lisbon in June on a conference.", 1471);
        await turnAt(4).add("You always stay near the harbour.", 1472);
        const sum = await turnAt(5).add("You are going to Lisbon in June on a conference and always stay near the harbour.", 1473);
        expect(await sourceOf(sum)).toMatchObject({ anchor: { seq: 5 } });
        // A name added or left out makes another fact.
        const cousin = await turnAt(1).add("Your cousin Lena runs a bakery in Lisbon and bakes every morning.", 1475);
        const fewer = await turnAt(5).add("Your cousin runs a bakery in Lisbon and bakes every morning.", 1476);
        expect(await sourceOf(fewer)).toMatchObject({ anchor: { seq: 5 } });
        expect(cousin.sources).toHaveLength(1);
        const other = await turnAt(5).add("Your cousin Noor runs a bakery in Lisbon and bakes every morning.", 1477);
        expect(await sourceOf(other)).toMatchObject({ anchor: { seq: 5 } });
        // A turn's message in a script that cannot be told counts as said: the message, as it always was.
        const turnKorean = await desk
          .announcing({
            source: () => LEGACY_SOURCE,
            outside: () => false,
            cause: "turn",
            thread: () => undefined,
            seq: () => 5,
            said: async () => "나는 부산에 살고 있어",
          })
          .add("You live in Busan.", 1479, { outside: false });
        expect(await sourceOf(turnKorean)).toMatchObject({ kind: "message", anchor: { seq: 5 } });
        // A fact that is true for a while is not borrowed from (these are written to the raw store, so the desk's repeat check has not read them yet: the repeat is written, and cites its own message),
        // nor is one outside the newest 60 kept facts.
        const brief = await store.notes.add("You keep your boarding card in the green pouch.", 1550, {
          outside: false,
          by: "sylo",
          sourceOrigin: { kind: "message", seq: 1 },
          horizon: "short",
        });
        const briefAgain = await turnAt(5).add("you keep your boarding card in the green pouch", 1551);
        expect(nearlySame(briefAgain.text, brief.text)).toBe(true);
        expect(await sourceOf(briefAgain)).toMatchObject({ anchor: { seq: 5 } });
        // So is a fact with a day it stops, and one not marked long at all.
        const lasting = await store.notes.add("You keep your gym towel in the red bag.", 1552, {
          outside: false,
          by: "sylo",
          sourceOrigin: { kind: "message", seq: 1 },
          horizon: "long",
          until: "2099-01-01",
        });
        const lastingAgain = await turnAt(5).add("you keep your gym towel in the red bag", 1552);
        expect(nearlySame(lastingAgain.text, lasting.text)).toBe(true);
        expect(await sourceOf(lastingAgain)).toMatchObject({ anchor: { seq: 5 } });
        const unmarked = await store.notes.add("You keep your tennis racket in the blue case.", 1552, {
          outside: false,
          by: "sylo",
          sourceOrigin: { kind: "message", seq: 1 },
        });
        const unmarkedAgain = await turnAt(5).add("you keep your tennis racket in the blue case", 1552);
        expect(nearlySame(unmarkedAgain.text, unmarked.text)).toBe(true);
        expect(await sourceOf(unmarkedAgain)).toMatchObject({ anchor: { seq: 5 } });
        const old = await turnAt(2).add("You keep your swim pass in the grey bag.", 1552);
        for (let n = 0; n < 60; n++) {
          await turnAt(2).add(`Filler fact number ${String.fromCharCode(97 + (n % 26))}${String.fromCharCode(113 + Math.floor(n / 26))} stays here.`, 1553 + n);
        }
        await refused(turnAt(5).add("you keep your swim pass in the grey bag", 1700), old);
        // A source forgotten since changes nothing of that.
        const spare = await turnAt(3).add("You keep a spare key under the blue pot outside.", 1479);
        await store.sources.forget(spare.sources?.[0]?.source ?? "", 1479);
        await refused(turnAt(5).add("you keep a spare key under the blue pot outside", 1479), spare);
        // A message that cannot be read: a turn cites the message, as it always did.
        const unreadable = await desk
          .announcing({
            source: () => LEGACY_SOURCE,
            outside: () => false,
            cause: "turn",
            thread: () => undefined,
            seq: () => 5,
            said: async () => {
              throw new Error("the store could not be read");
            },
          })
          .add("You keep your keys on the hook by the door.", 1490, { outside: false });
        expect(await sourceOf(unreadable)).toMatchObject({ kind: "message", anchor: { seq: 5 } });
        // A changed figure is another fact, not a repeat; a turn with no way to read the message cites it as before.
        const dated = await turnAt(5).add("You fly to Dallas in 2027 for a work trip and always take the aisle seat.", 1400);
        expect(await sourceOf(dated)).toMatchObject({ anchor: { seq: 5 } });
        const blind = await turnAt(5, false).add("You fly to Dallas on a work trip and always want the aisle seat.", 1500);
        expect(await sourceOf(blind)).toMatchObject({ anchor: { seq: 5 } });
        // A word swapped for its opposite, or for another, a past, a number written out: other facts, each cited to the message that saved it.
        const kept = await turnAt(1).add("You always book the aisle seat on flights and never check a bag.", 1510);
        for (const [n, swapped] of [
          "You always book the window seat on flights and never check a bag.",
          "You never book the aisle seat on flights and always check a bag.",
          "You used to book the aisle seat on flights and never check a bag.",
          "You always book the aisle seat on flights and never check two bags.",
          "You always book the aisle seat on flights and never check a suitcase.",
        ].entries()) {
          expect(await sourceOf(await turnAt(5).add(swapped, 1520 + n))).toMatchObject({ anchor: { seq: 5 } });
        }
        expect(kept.sources).toHaveLength(1);
        // A kept fact that cites a conversation or an entry is not borrowed from: only the person's messages are.
        const typed = await store.notes.add("You keep your boarding pass in the red folder.", 1540, {
          outside: false,
          by: "you",
          sourceOrigin: { kind: "entry" },
        });
        expect(typed.sources).toHaveLength(1);
        const retyped = await turnAt(5).add("you keep your boarding pass in the red folder", 1541);
        expect(nearlySame(retyped.text, typed.text)).toBe(true);
        expect(await sourceOf(retyped)).toMatchObject({ kind: "message", anchor: { seq: 5 } });
        // A kept fact that came from an import is not borrowed from either, and the oldest that says it again AND cites a message is: the first one here cites an import, the second a message.
        const imported = await store.notes.add("You keep your passport in the grey safe.", 1542, {
          outside: false,
          by: "sylo",
          sourceOrigin: { kind: "import" },
        });
        const reimported = await turnAt(5).add("you keep your passport in the grey safe", 1543);
        expect(nearlySame(reimported.text, imported.text)).toBe(true);
        expect(await sourceOf(reimported)).toMatchObject({ kind: "message", anchor: { seq: 5 } });
        const learned = await turnAt(1).add("You keep your visa in the green drawer", 1544);
        await refused(turnAt(4).add("you keep your visa in the green drawer.", 1545), learned);
        // A sensitive fact holds its words as any does (the refusal names its number alone); a faded one no longer does, so its repeat is a note of its own.
        const hidden = await turnAt(1).add("You take the early train to Porto on business.", 1600, { outside: false, sensitive: true });
        await refused(turnAt(5).add("you take the early train to Porto on business", 1700), hidden);
        expect(hidden.sensitive).toBe(true);
        const archived = await turnAt(1).add("You take the slow ferry to Ibiza as a hobby.", 1710);
        await store.notes.edit(archived.id, archived.version, { faded: true }, 1711, "you");
        // (the desk reads what a writer to the raw store changed after its own next change)
        await turnAt(5).add("You wear a green scarf on Mondays.", 1711);
        const nearArchived = await turnAt(5).add("you take the slow ferry to Ibiza as a hobby", 1712);
        expect(await sourceOf(nearArchived)).toMatchObject({ anchor: { seq: 5 } });
        // A message that cannot be read is the one read that failed: reported once, content-free, and it cost nothing but a better citation.
        expect(reported).toHaveLength(1);
      },
      { failed: (error) => reported.push(error) },
    );
  });

  it("tells the sources desk the sources a change touched and no other: a correction of words touches the ones it keeps, a removal of many names the ones it cut", async () => {
    const touched: (string[] | "all")[] = [];
    const sources = { touch: (each: Iterable<string> | "all") => touched.push(each === "all" ? "all" : [...each]), backfilled: () => Promise.resolve() };
    await withDesk(
      "facts-touched",
      async (desk, _sent, store) => {
        const notes = desk.announcing({ source: () => LEGACY_SOURCE, outside: () => false, cause: "turn", thread: () => undefined, seq: () => 3 });
        const kept = await notes.add("Ana lives in Lisbon", 1000, { outside: false });
        const cited = kept.sources?.map((ref) => ref.source) ?? [];
        expect(cited).toHaveLength(1);
        expect(touched).toEqual([cited]);
        touched.length = 0;
        // new words touch the source they rest on: its row is told as it is now
        await notes.edit(kept.id, 1, { text: "Ana lives in Porto" }, 2000, "sylo");
        expect(touched).toEqual([cited]);
        touched.length = 0;
        // a second citation added is a touch of that source and the ones it keeps
        const other = await store.sources.sourceFor({ kind: "link", key: "two" }, 1500);
        await notes.edit(kept.id, 2, { sources: [{ source: other.source }] }, 2100, "sylo");
        expect(touched).toEqual([[...cited, other.source]]);
        touched.length = 0;
        const removed = await notes.removeSeen([{ id: kept.id, version: 3 }], 2200);
        expect(removed.outcome).toBe("done");
        expect(touched).toEqual([[...cited, other.source]]);
        touched.length = 0;
        const rex = await notes.add("Rex is a dog", 2300, { outside: false });
        touched.length = 0;
        await notes.remove({ through: 100 }, 2400);
        expect(touched).toEqual([rex.sources?.map((ref) => ref.source) ?? []]);
      },
      { sources },
    );
  });
});

describe("a follower that fails", () => {
  it("still tells the frames of a write that was made, reports the failure, touches every source, and has every device list again", async () => {
    const failures: unknown[] = [];
    const touched: (string[] | "all")[] = [];
    const sources = {
      touch: (each: Iterable<string> | "all") => {
        touched.push(each === "all" ? "all" : [...each]);
        if (each !== "all") {
          throw new Error("the sources desk failed");
        }
      },
      backfilled: () => Promise.resolve(),
    };
    await withDesk(
      "facts-follower-fails",
      async (desk, sent) => {
        const notes = desk.announcing({ source: () => LEGACY_SOURCE, outside: () => false, cause: "turn", thread: () => undefined, seq: () => 3 });
        const kept = await notes.add("Ana lives in Lisbon", 1000, { outside: false });
        expect(kept.id).toBe(1);
        expect(failures).toHaveLength(1);
        // which sources it touched is not known: every one is told (over-telling, never under-telling)
        expect(touched.at(-1)).toBe("all");
        const told = sent.filter((frame) => frame.type === "note" || frame.type === "notes");
        expect(told.map((frame) => frame.type)).toEqual(["note", "notes", "notes"]);
      },
      { sources, failed: (error) => failures.push(error) },
    );
  });
});

describe("a fact marked sensitive, for the work that must not read it", () => {
  const at = Date.UTC(2026, 9, 6, 12, 0, 0);

  /** Notes of each kind, kept the way the work that reads them would keep them. */
  async function kept(notes: NoteStore): Promise<void> {
    await notes.add("Likes jasmine tea", at, { outside: false, by: "you" });
    await notes.add("Takes sertraline in the morning", at + 1, { outside: false, by: "you" });
    await notes.add("Sees a therapist on Tuesdays", at + 2, { outside: false, by: "you", sensitive: true, about: [{ name: "Dr Lind", kind: "person" }] });
    await notes.add("Used to collect stamps", at + 3, { outside: false, by: "you", about: [{ name: "Stamps", kind: "interest" }] });
    await notes.edit(4, 1, { faded: true }, at + 4, "you");
  }

  it("is left out of a routine's list, search and subjects, and a faded fact out of every search; a turn of the person's own reads it", async () => {
    await withDesk("facts-readers", async (desk, _sent, store) => {
      await kept(store.notes);
      const routine = doContext({
        notesPages: undefined,
        keeping: async () => ({ state: "default" }),
        store: {
          notes: commandNotesOf(
            desk.announcing({ source: () => LEGACY_SOURCE, outside: () => false, cause: "run", runId: "run-1", thread: () => undefined }),
            false,
          ),
        },
        cards: NO_CARDS,
      }).store;
      const task = doContext({
        notesPages: undefined,
        keeping: async () => ({ state: "default" }),
        store: {
          notes: commandNotesOf(
            desk.announcing({
              source: () => LEGACY_SOURCE,
              outside: () => false,
              cause: "run",
              runId: "run-2",
              thread: () => undefined,
              readsSensitive: () => true,
            }),
            false,
          ),
        },
        cards: NO_CARDS,
      }).store;
      let owned = false;
      const turn = doContext({
        notesPages: undefined,
        keeping: async () => ({ state: "default" }),
        store: {
          notes: commandNotesOf(
            desk.announcing({ source: () => LEGACY_SOURCE, outside: () => false, cause: "turn", thread: () => undefined, readsSensitive: () => owned }),
            false,
          ),
        },
        cards: NO_CARDS,
      }).store;
      const ids = async (notes: ReturnType<typeof doContext>["store"]["notes"]) => (await notes.list({ limit: 10, offset: 0 })).map((note) => note.id);
      // the floor marked the second fact as it was kept, and the third was marked by the caller
      expect(await ids(routine.notes)).toEqual([4, 1]);
      expect(await ids(task.notes)).toEqual([4, 3, 2, 1]);
      expect(await ids(turn.notes)).toEqual([4, 1]);
      owned = true;
      expect(await ids(turn.notes)).toEqual([4, 3, 2, 1]);
      // search leaves a faded fact out for everyone, and a sensitive one out for a routine
      expect((await routine.notes.search("sertraline", 10)).map((note) => note.id)).toEqual([]);
      expect((await task.notes.search("sertraline", 10)).map((note) => note.id)).toEqual([2]);
      expect((await task.notes.search("stamps", 10)).map((note) => note.id)).toEqual([]);
      // the subjects a routine counts are those of the facts it may read: the therapist's name is not among them
      expect((await routine.notes.subjects()).map((subject) => subject.name)).toEqual([]);
      // and fails closed: only a caller that asks for the sensitive ones, in work that may read them, is told them
      expect((await task.notes.subjects()).map((subject) => subject.name)).toEqual([]);
      expect((await task.notes.subjects({ withSensitive: true })).map((subject) => subject.name)).toEqual(["Dr Lind"]);
      expect((await routine.notes.subjects({ withSensitive: true })).map((subject) => subject.name)).toEqual([]);
      expect(await desk.announcing({ source: () => LEGACY_SOURCE, outside: () => false, cause: "run", thread: () => undefined }).count()).toBe(4);
    });
  });

  it("pages what a routine may read by position among the facts it may read, not among all", async () => {
    await withDesk("facts-readers-pages", async (desk, _sent, store) => {
      for (let n = 0; n < 6; n++) {
        await store.notes.add(`Plain fact ${n}`, at + n, { outside: false, by: "you" });
        await store.notes.add(`Takes sertraline ${n}`, at + 100 + n, { outside: false, by: "you" });
      }
      const { notes } = doContext({
        notesPages: undefined,
        keeping: async () => ({ state: "default" }),
        store: { notes: commandNotesOf(desk.announcing({ source: () => LEGACY_SOURCE, outside: () => false, cause: "run", thread: () => undefined }), false) },
        cards: NO_CARDS,
      }).store;
      const first = await notes.list({ limit: 4, offset: 0 });
      const second = await notes.list({ limit: 4, offset: 4 });
      expect([...first, ...second].map((note) => note.text)).toEqual(Array.from({ length: 6 }, (_, n) => `Plain fact ${5 - n}`));
      expect(MAX_NOTES).toBeGreaterThan(12);
    });
  });
});
