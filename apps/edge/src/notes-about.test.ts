// A note's subjects over the wire, in workerd (client protocol, rules 179 to 185): a dev user's Sylo, whose store is plaintext, lists and
// tells a note's subjects to every connection of the minor that names them and the same frames without them to an older one, takes them on
// a device's add, correction and put-back, keeps each as the store keeps it and says so, and refuses what the store wouldn't keep with the
// store's own code before the store is asked anything.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { NoteRefused, type NoteStore } from "@sylo/loop/store";
import {
  type ClientFrame,
  NOTE_SUBJECTS_MINOR,
  type NoteFrame,
  type NoteOpFrame,
  type NoteResultFrame,
  type NoteSubject,
  type NotesPageFrame,
  type ServerFrame,
} from "@sylo/protocol/client/frames";
import { LEGACY_SOURCE } from "@sylo/protocol/client/work-source";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LogEvent, LogFields } from "./log.ts";
import { NotesDesk, type NotesHost } from "./notes.ts";
import { PlainStore } from "./plain-store.ts";
import { syloStub } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";
import { keptByKeeper } from "./test-kept.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

const NEWER = NOTE_SUBJECTS_MINOR;
const OLDER = NOTE_SUBJECTS_MINOR - 1;
const ana: NoteSubject = { name: "Ana", kind: "person" };
const lisbon: NoteSubject = { name: "Lisbon", kind: "place" };
const rex: NoteSubject = { name: "Rex", kind: "pet" };

/** A device on a connection of `minor` whose sync is read, and the marker its `notes` named. */
async function open(name: string, minor: number): Promise<{ readonly device: Device; readonly store: string }> {
  const device = await connect(name);
  const sync = await device.open(0, minor);
  const named = sync.find((frame) => frame.type === "notes");
  return { device, store: named?.type === "notes" ? named.store : "" };
}

/** Sends `frames` and returns everything your Sylo sent this connection in answer, in order. */
function ask(device: Device, ...frames: ClientFrame[]): Promise<ServerFrame[]> {
  device.send(...frames);
  return device.drain();
}

/** The answer to the op `opId` among `frames`: picked by its id, never by its place. */
function answerTo(frames: readonly ServerFrame[], opId: string): NoteResultFrame {
  const found = frames.find((frame) => frame.type === "note_result" && frame.opId === opId);
  if (found?.type !== "note_result") {
    throw new Error(`no answer to ${opId} among ${frames.map((frame) => frame.type).join(", ")}`);
  }
  return found;
}

function changesOf(frames: readonly ServerFrame[]): NoteFrame[] {
  return frames.filter((frame) => frame.type === "note");
}

function pageOf(frames: readonly ServerFrame[]): NotesPageFrame {
  const found = frames.find((frame) => frame.type === "notes_page");
  if (found?.type !== "notes_page") {
    throw new Error("no notes_page");
  }
  return found;
}

/** Adds a note from `device` and returns its id. */
async function add(device: Device, opId: string, text: string, about?: NoteSubject[]): Promise<number> {
  const [id] = answerTo(await ask(device, { type: "note_add", opId, text, ...(about === undefined ? {} : { about }) }), opId).notes ?? [];
  if (id === undefined) {
    throw new Error("the note wasn't added");
  }
  return id;
}

/** The frame as a connection below the minor reads it: no subjects anywhere in it (rule 184). */
function withoutSubjects(frame: ServerFrame): ServerFrame {
  if (frame.type === "note") {
    const { about: _, was, ...rest } = frame;
    if (was === undefined) {
      return rest;
    }
    const { about: __, ...words } = was;
    return { ...rest, was: words };
  }
  if (frame.type === "notes_page") {
    return { ...frame, notes: frame.notes.map(({ about: _, ...note }) => note) };
  }
  return frame;
}

describe("a note's subjects over the wire", () => {
  it("are kept from a device's add and told to every connection of the minor that names them, and the same frames without them to an older one", async () => {
    const { device } = await open("about-add", NEWER);
    const { device: other } = await open("about-add", NEWER);
    const { device: older } = await open("about-add", OLDER);
    const answered = await ask(device, { type: "note_add", opId: "op-1", text: "Ana moved to Lisbon", about: [ana, lisbon] });
    expect(answerTo(answered, "op-1")).toEqual({ type: "note_result", opId: "op-1", outcome: "done", notes: [1] });
    expect(changesOf(answered)).toEqual([
      { type: "note", note: 1, version: 1, at: expect.any(Number), by: "you", text: "Ana moved to Lisbon", about: [ana, lisbon], cause: "device" },
    ]);
    const told = answered.filter((frame) => frame.type !== "note_result");
    expect(await other.drain()).toEqual(told);
    // The older connection reads the change as it read every change before subjects: nothing in its place.
    expect(await older.drain()).toEqual(told.map(withoutSubjects));
    expect(older.texts.join("\n")).not.toMatch(/"about"|"kind"|"person"/);
    // And the page: with them to the newer, without to the older, the same notes in the same order.
    const page = pageOf(await ask(other, { type: "notes_list", requestId: "list-1" }));
    expect(page.notes).toEqual([{ note: 1, version: 1, at: expect.any(Number), by: "you", text: "Ana moved to Lisbon", about: [ana, lisbon] }]);
    expect(pageOf(await ask(older, { type: "notes_list", requestId: "list-1" }))).toEqual(withoutSubjects(page));
  });

  it("are answered as the store keeps them: one spelling and one kind a subject, whatever a device sent", async () => {
    const { device, store } = await open("about-kept", NEWER);
    await add(device, "op-1", "Ana has the keys", [ana]);
    // Another spelling, another kind, white space inside: the note is kept, and told, with the subject as the first note named it.
    const answered = await ask(device, { type: "note_add", opId: "op-2", text: "Lunch with ana", about: [{ name: "ANA", kind: "place" }, rex] });
    expect(changesOf(answered)[0]?.about).toEqual([ana, rex]);
    const edited = await ask(device, {
      type: "note_edit",
      opId: "op-3",
      store,
      note: 1,
      version: 1,
      about: [
        { name: "ａｎａ", kind: "org" },
        { name: "rex", kind: "concept" },
      ],
    });
    expect(changesOf(edited)[0]).toMatchObject({ note: 1, version: 2, about: [ana, rex] });
    // What a device holds after the change is what was kept, never what it sent.
    expect(pageOf(await ask(device, { type: "notes_list", requestId: "list-1" })).notes.map((note) => note.about)).toEqual([
      [ana, rex],
      [ana, rex],
    ]);
  });

  it("are set, replaced, reordered and taken away by a correction alone, and left as they are by one that names none, from either minor", async () => {
    const { device, store } = await open("about-edit", NEWER);
    const { device: older } = await open("about-edit", OLDER);
    const id = await add(device, "op-1", "Ana moved to Lisbon");
    await older.drain();
    const steps: [string, NoteSubject[], NoteSubject[] | undefined][] = [
      ["op-2", [ana], [ana]],
      ["op-3", [lisbon, ana], [lisbon, ana]],
      ["op-4", [ana, lisbon], [ana, lisbon]],
      ["op-5", [], undefined],
    ];
    let version = 1;
    for (const [opId, about, kept] of steps) {
      const answered = await ask(device, { type: "note_edit", opId, store, note: id, version, about });
      version += 1;
      expect(answerTo(answered, opId)).toMatchObject({ outcome: "done", notes: [id] });
      const [change] = changesOf(answered);
      // Subjects alone, like a topic alone, leave who wrote the words, and when, as they were.
      expect(change).toEqual({
        type: "note",
        note: id,
        version,
        at: expect.any(Number),
        by: "you",
        text: "Ana moved to Lisbon",
        ...(kept === undefined ? {} : { about: kept }),
        cause: "device",
      });
      // The older connection is told of each change, as its next version and nothing more.
      expect(changesOf(await older.drain())).toEqual([withoutSubjects(change as NoteFrame)]);
    }
    // The same subjects again change nothing and tell no one, and are done all the same.
    await ask(device, { type: "note_edit", opId: "op-6", store, note: id, version, about: [rex] });
    version += 1;
    expect(await ask(device, { type: "note_edit", opId: "op-7", store, note: id, version, about: [{ name: "rex", kind: "concept" }] })).toEqual([
      { type: "note_result", opId: "op-7", outcome: "done", notes: [id] },
    ]);
    await older.drain();
    // A device of the older minor corrects the words, naming no subjects: the note keeps them, and the newer connection is told so.
    const corrected = await ask(older, { type: "note_edit", opId: "op-8", store, note: id, version, text: "Ana moved to Porto" });
    expect(answerTo(corrected, "op-8")).toMatchObject({ outcome: "done" });
    expect(changesOf(await device.drain())).toEqual([expect.objectContaining({ version: version + 1, text: "Ana moved to Porto", about: [rex] })]);
    // So does a correction from the newer minor that names none.
    const topic = await ask(device, { type: "note_edit", opId: "op-9", store, note: id, version: version + 1, topic: "Moves" });
    expect(changesOf(topic)[0]).toMatchObject({ topic: "Moves", about: [rex] });
  });

  it("go back with a put-back that gives them, held to a spelling claimed since, and stay away with one that doesn't", async () => {
    const { device, store } = await open("about-restore", NEWER);
    const id = await add(device, "op-1", "Ana moved to Lisbon", [ana, lisbon]);
    const other = await add(device, "op-2", "Rex at the vet", [rex]);
    await ask(device, { type: "notes_remove", opId: "op-3", store, notes: [{ note: id, version: 1 }] });
    // While it was away another note named Lisbon another way: the one claimed since is kept.
    await ask(device, { type: "note_edit", opId: "op-4", store, note: other, version: 1, about: [rex, { name: "LISBON", kind: "event" }] });
    const restored = await ask(device, {
      type: "note_restore",
      opId: "op-5",
      store,
      note: id,
      text: "Ana moved to Lisbon",
      about: [ana, { name: "lisbon", kind: "place" }],
    });
    expect(answerTo(restored, "op-5")).toMatchObject({ outcome: "done", notes: [id] });
    expect(changesOf(restored)).toEqual([
      {
        type: "note",
        note: id,
        version: 3,
        at: expect.any(Number),
        by: "you",
        text: "Ana moved to Lisbon",
        about: [ana, { name: "LISBON", kind: "event" }],
        cause: "device",
      },
    ]);
    // A put-back from a device that held no subjects, an older one's, brings the words back about nothing.
    await ask(device, { type: "notes_remove", opId: "op-6", store, notes: [{ note: id, version: 3 }] });
    const { device: older } = await open("about-restore", OLDER);
    const bare = await ask(older, { type: "note_restore", opId: "op-7", store, note: id, text: "Ana moved to Lisbon" });
    expect(answerTo(bare, "op-7")).toMatchObject({ outcome: "done" });
    expect(changesOf(await device.drain())[0]).not.toHaveProperty("about");
  });

  it("refuses subjects the store wouldn't keep with the store's own code, and changes nothing", async () => {
    const { device, store } = await open("about-refused", NEWER);
    const id = await add(device, "op-1", "Ana moved to Lisbon", [ana]);
    await ask(device, { type: "notes_remove", opId: "op-2", store, notes: [{ note: id, version: 1 }] });
    const kept = await add(device, "op-3", "Rex at the vet", [rex]);
    const refusals: [NoteSubject[], string][] = [
      [[{ name: "Me", kind: "person" }], "about_you"],
      [[rex, { name: "you", kind: "person" }], "about_you"],
      [[ana, { name: "ANA", kind: "place" }], "about_twice"],
      [
        [
          { name: "Ana  Silva", kind: "person" },
          { name: "ana silva", kind: "person" },
        ],
        "about_twice",
      ],
      [[{ name: "​", kind: "person" }], "about_name_empty"],
      // the first subject the store wouldn't keep, in the op's order, says why
      [[ana, ana, { name: "me", kind: "person" }], "about_twice"],
      [[{ name: "me", kind: "person" }, ana, ana], "about_you"],
    ];
    for (const [index, [about, code]] of refusals.entries()) {
      const ops: NoteOpFrame[] = [
        { type: "note_add", opId: `add-${index}`, text: "x", about },
        { type: "note_edit", opId: `edit-${index}`, store, note: kept, version: 1, about },
        { type: "note_edit", opId: `words-${index}`, store, note: kept, version: 1, text: "changed", about },
        { type: "note_restore", opId: `restore-${index}`, store, note: id, text: "Ana moved to Lisbon", about },
      ];
      for (const op of ops) {
        const answered = await ask(device, op);
        expect(answered, `${op.opId}`).toEqual([{ type: "note_result", opId: op.opId, outcome: "refused", code }]);
      }
    }
    // Refused ops are judged again when sent again, and still change nothing; the subjects ahead of the words: about_* before empty.
    expect(await ask(device, { type: "note_add", opId: "add-0", text: "x", about: [{ name: "Me", kind: "person" }] })).toEqual([
      { type: "note_result", opId: "add-0", outcome: "refused", code: "about_you" },
    ]);
    expect(answerTo(await ask(device, { type: "note_add", opId: "op-4", text: "   ", about: [{ name: "me", kind: "person" }] }), "op-4")).toMatchObject({
      code: "about_you",
    });
    // And after the store's marker, as an op of another store changes nothing whatever it names.
    expect(
      answerTo(
        await ask(device, { type: "note_edit", opId: "op-5", store: "store-z", note: kept, version: 1, about: [{ name: "me", kind: "person" }] }),
        "op-5",
      ),
    ).toMatchObject({
      code: "stale",
    });
    const page = pageOf(await ask(device, { type: "notes_list", requestId: "list-1" }));
    expect(page.notes).toEqual([{ note: kept, version: 1, at: expect.any(Number), by: "you", text: "Rex at the vet", about: [rex] }]);
  });

  it("keep one spelling and one kind when two devices name a new subject two ways at once, and tell both devices the one kept", async () => {
    const { device: one } = await open("about-race", NEWER);
    const { device: two } = await open("about-race", NEWER);
    one.send({ type: "note_add", opId: "op-1", text: "Ana has the keys", about: [{ name: "Ana", kind: "person" }] });
    two.send({ type: "note_add", opId: "op-2", text: "Lunch with ana", about: [{ name: "ANA", kind: "org" }] });
    const answered = (opId: string) => (frame: ServerFrame) => frame.type === "note_result" && frame.opId === opId;
    await Promise.all([one.until(answered("op-1")), two.until(answered("op-2"))]);
    await Promise.all([one.drain(), two.drain()]);
    // Whichever your Sylo took first set the spelling and the kind; the other note was kept with them.
    const page = pageOf(await ask(one, { type: "notes_list", requestId: "list-1" }));
    const [kept] = page.notes[1]?.about ?? [];
    expect([
      { name: "Ana", kind: "person" },
      { name: "ANA", kind: "org" },
    ]).toContainEqual(kept);
    expect(page.notes.map((note) => note.about)).toEqual([[kept], [kept]]);
    // And each device was told both changes with that one subject, never with the spelling the other sent.
    for (const device of [one, two]) {
      const told = device.arrivals.map((arrival) => arrival.frame).filter((frame): frame is NoteFrame => frame.type === "note");
      expect(told.map((frame) => [frame.note, frame.about])).toEqual(
        expect.arrayContaining([
          [1, [kept]],
          [2, [kept]],
        ]),
      );
      expect(told).toHaveLength(2);
    }
  });

  it("reach an older connection in no frame: a note shown as it is after a refused correction or removal holds none", async () => {
    const { device, store } = await open("about-older-asis", NEWER);
    const { device: older } = await open("about-older-asis", OLDER);
    const id = await add(device, "op-1", "Ana moved to Lisbon", [ana, lisbon]);
    await ask(device, { type: "note_edit", opId: "op-2", store, note: id, version: 1, about: [ana] });
    await older.drain();
    // The older device corrects and removes from the copy it saw at version 1: it is shown the note as it is, without its subjects.
    const corrected = await ask(older, { type: "note_edit", opId: "op-3", store, note: id, version: 1, text: "Ana moved to Porto" });
    expect(answerTo(corrected, "op-3")).toMatchObject({ outcome: "refused", code: "changed" });
    const removed = await ask(older, { type: "notes_remove", opId: "op-4", store, notes: [{ note: id, version: 1 }] });
    expect(answerTo(removed, "op-4")).toMatchObject({ outcome: "refused", code: "changed" });
    const asItIs = [...changesOf(corrected), ...changesOf(removed)];
    expect(asItIs).toEqual([
      { type: "note", note: id, version: 2, at: expect.any(Number), by: "you", text: "Ana moved to Lisbon" },
      { type: "note", note: id, version: 2, at: expect.any(Number), by: "you", text: "Ana moved to Lisbon" },
    ]);
    // The newer device, refused the same way, is shown them.
    const newer = await ask(device, { type: "note_edit", opId: "op-5", store, note: id, version: 1, text: "Ana moved to Porto" });
    expect(changesOf(newer)).toEqual([expect.objectContaining({ note: id, version: 2, about: [ana] })]);
    expect(older.texts.join("\n")).not.toMatch(/"about"|"kind"/);
  });

  it("refuses an op that names subjects on a connection of an older minor, which knows no such member", async () => {
    const { device, store } = await open("about-older-op", OLDER);
    const id = await add(device, "op-1", "Ana moved to Lisbon");
    const wires = [
      '{"v":1,"type":"note_add","opId":"op-2","text":"Ana","about":[{"name":"Ana","kind":"person"}]}',
      `{"v":1,"type":"note_edit","opId":"op-3","store":"${store}","note":${id},"version":1,"about":[]}`,
      `{"v":1,"type":"note_restore","opId":"op-4","store":"${store}","note":${id},"text":"Ana","about":[{"name":"Ana","kind":"person"}]}`,
    ];
    for (const wire of wires) {
      device.sendText(wire);
      const answered = await device.drain();
      expect(answered).toEqual([{ type: "error", code: "invalid_frame", version: expect.any(String) }]);
    }
    expect(pageOf(await ask(device, { type: "notes_list", requestId: "list-1" })).notes.map((note) => note.version)).toEqual([1]);
  });
});

/** A desk over a plaintext store in `name`'s storage, with what it sends and logs collected, and every call that reached the store counted. */
async function withDesk<T>(
  name: string,
  run: (desk: NotesDesk, seen: { readonly sent: ServerFrame[]; readonly logs: string[]; readonly calls: string[] }) => Promise<T>,
  over: (notes: NoteStore) => NoteStore = (notes) => notes,
): Promise<T> {
  return runInDurableObject(syloStub(env, name), async (_instance, state) => {
    const seen = { sent: [] as ServerFrame[], logs: [] as string[], calls: [] as string[] };
    const notes = over(new PlainStore(state.storage, "local").notes);
    // Every member that changes or reads a note, counted as it is called.
    const counted = new Proxy(notes, {
      get(target, member, receiver) {
        const value: unknown = Reflect.get(target, member, receiver);
        if (typeof value !== "function") {
          return value;
        }
        return (...args: unknown[]) => {
          seen.calls.push(String(member));
          return Reflect.apply(value, target, args);
        };
      },
    }) satisfies NoteStore;
    const host: NotesHost = {
      log: (event: LogEvent, fields: LogFields) => seen.logs.push(JSON.stringify({ event, ...fields })),
      storage: state.storage,
      notes: counted,
      keeping: async () => ({ state: "default" }),
      now: () => Date.now(),
      ready: () => true,
      broadcast: (frame) => seen.sent.push(frame),
      sendTo: (_socket, frame) => seen.sent.push(frame),
      rekey: () => undefined,
      serialize: (task) => task(),
      changed: () => undefined,
      failed: (error) => {
        throw error;
      },
    };
    return run(keptByKeeper(new NotesDesk(host)), seen);
  });
}

function socket(): WebSocket {
  const { webSocket } = new Response(null, { status: 101, webSocket: new WebSocketPair()[0] });
  if (webSocket === null) {
    throw new Error("no socket");
  }
  return webSocket;
}

describe("a note's subjects at the desk", () => {
  it("are refused before the store is asked anything, and no log line holds a name or a kind", async () => {
    await withDesk("about-desk-refused", async (desk, seen) => {
      const store = desk.marker();
      const to = socket();
      const about: NoteSubject[] = [
        { name: "Ana cn-71c2", kind: "decision" },
        { name: "ana  CN-71C2", kind: "interest" },
      ];
      await desk.op(to, { type: "note_add", opId: "op-1", text: "x", about });
      await desk.op(to, { type: "note_edit", opId: "op-2", store, note: 1, version: 1, about: [{ name: "me", kind: "project" }] });
      await desk.op(to, { type: "note_restore", opId: "op-3", store, note: 1, text: "x", about: [{ name: "⁠", kind: "concept" }] });
      expect(seen.calls).toEqual([]);
      expect(seen.sent).toEqual([
        { type: "note_result", opId: "op-1", outcome: "refused", code: "about_twice" },
        { type: "note_result", opId: "op-2", outcome: "refused", code: "about_you" },
        { type: "note_result", opId: "op-3", outcome: "refused", code: "about_name_empty" },
      ]);
      const logged = seen.logs.join("\n");
      for (const word of ["cn-71c2", "decision", "interest", "project", "concept", 'about"']) {
        expect(logged, word).not.toContain(word);
      }
      expect(seen.logs).toContain('{"event":"notes.op","op":"note_add","outcome":"refused","code":"about_twice"}');
    });
  });

  it("say a refusal of the store's that the wire has no code for as refused, and one it has by that code", async () => {
    // A store that refuses a note's subjects past what the desk checked, as a later store's rule could.
    let code: "about_kind" | "about_you" = "about_kind";
    const refusing = (notes: NoteStore): NoteStore =>
      new Proxy(notes, {
        get(target, member, receiver) {
          if (member === "add") {
            return () => Promise.reject(new NoteRefused(code));
          }
          const value: unknown = Reflect.get(target, member, receiver);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    await withDesk(
      "about-desk-store",
      async (desk, seen) => {
        const to = socket();
        await desk.op(to, { type: "note_add", opId: "op-1", text: "x", about: [ana] });
        code = "about_you";
        await desk.op(to, { type: "note_add", opId: "op-2", text: "x", about: [ana] });
        expect(seen.sent).toEqual([
          { type: "note_result", opId: "op-1", outcome: "refused", code: "refused" },
          { type: "note_result", opId: "op-2", outcome: "refused", code: "about_you" },
        ]);
      },
      refusing,
    );
  });

  it("tell a note a store hands back with an empty list as a note about nothing, never one no frame can carry", async () => {
    const empty = (notes: NoteStore): NoteStore =>
      new Proxy(notes, {
        get(target, member, receiver) {
          if (member === "add") {
            return async (...args: Parameters<NoteStore["add"]>) => ({ ...(await target.add(...args)), about: [] });
          }
          const value: unknown = Reflect.get(target, member, receiver);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    await withDesk(
      "about-desk-empty",
      async (desk, seen) => {
        await desk.op(socket(), { type: "note_add", opId: "op-1", text: "About nothing" });
        expect(changesOf(seen.sent)).toEqual([
          {
            type: "note",
            note: 1,
            version: 1,
            at: expect.any(Number),
            by: "you",
            text: "About nothing",
            cause: "device",
            confidence: 100,
            importance: 50,
            sources: [{ source: expect.any(String) }],
          },
        ]);
        expect(seen.logs.join("\n")).not.toContain("unsendable");
      },
      empty,
    );
  });

  it("tell a note's subjects as name and kind alone, whatever else a store hands back with them", async () => {
    const more = (notes: NoteStore): NoteStore =>
      new Proxy(notes, {
        get(target, member, receiver) {
          if (member === "add") {
            return async (...args: Parameters<NoteStore["add"]>) => {
              const note = await target.add(...args);
              return { ...note, about: note.about?.map((subject) => ({ ...subject, notes: 2 })) };
            };
          }
          const value: unknown = Reflect.get(target, member, receiver);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    await withDesk(
      "about-desk-more",
      async (desk, seen) => {
        await desk.op(socket(), { type: "note_add", opId: "op-1", text: "Ana moved to Lisbon", about: [ana] });
        expect(changesOf(seen.sent)).toEqual([
          {
            type: "note",
            note: 1,
            version: 1,
            at: expect.any(Number),
            by: "you",
            text: "Ana moved to Lisbon",
            about: [ana],
            cause: "device",
            confidence: 100,
            importance: 50,
            sources: [{ source: expect.any(String) }],
          },
        ]);
        expect(seen.logs.join("\n")).not.toContain("unsendable");
      },
      more,
    );
  });

  it("tell your Sylo's correction and removal with the subjects before, beside the words before", async () => {
    await withDesk("about-desk-was", async (desk, seen) => {
      const at = Date.UTC(2026, 9, 6, 12, 0, 0);
      const notes = desk.announcing({ source: () => LEGACY_SOURCE, outside: () => false, cause: "turn", thread: () => undefined, turn: "turn-1" });
      await notes.add("Ana moved to Lisbon", at, { outside: false, about: [ana, lisbon] });
      await notes.edit(1, 1, { text: "Ana moved to Porto", about: [ana] }, at + 1, "sylo");
      await notes.removeSeen([{ id: 1, version: 2 }], at + 2);
      const told = changesOf(seen.sent);
      expect(told.map(({ about, was }) => ({ about, was }))).toEqual([
        { about: [ana, lisbon], was: undefined },
        { about: [ana], was: { text: "Ana moved to Lisbon", about: [ana, lisbon] } },
        { about: undefined, was: { text: "Ana moved to Porto", about: [ana] } },
      ]);
    });
  });

  it("count toward a page's 16000 code points, so a page of notes with the longest names is cut sooner", async () => {
    await withDesk("about-desk-page", async (desk, seen) => {
      const at = Date.UTC(2026, 9, 6, 12, 0, 0);
      const notes = desk.announcing({ source: () => LEGACY_SOURCE, outside: () => false, cause: "run", thread: () => undefined, runId: "run-1" });
      // 50 notes of 200 code points, each about three subjects of 48 and citing one source (40): 384 a note, so 41 fit 16000 and 42 don't.
      for (let index = 0; index < 50; index += 1) {
        const about = [ana, lisbon, rex].map((subject, place) => ({ ...subject, name: `${subject.name} ${index} ${place}`.padEnd(48, "x") }));
        await notes.add(`${index}`.padEnd(200, "y"), at + index, { outside: false, about });
      }
      seen.sent.length = 0;
      await desk.list(socket(), { type: "notes_list", requestId: "list-1" });
      const page = pageOf(seen.sent);
      expect(page.notes).toHaveLength(41);
      expect(page.more).toBe(true);
      expect(page.notes.every((note) => note.about?.length === 3)).toBe(true);
    });
  });
});
