// An account's Sylo, sealed, and the person's notes over the wire (client protocol, rules 137 to 153), in workerd with the tests' backend:
// without keys every notes frame is answered the same way and nothing of it is held; with them, each change is sealed, sent to the backend
// at once, and leaves no word in the storage, the remembered ops included; and a storage read back from the backend names another store.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { readingModel, type ScriptedModel, scriptedModel, textOf } from "@sylo/loop/testing";
import { type ClientFrame, LABELS_MINOR, type NoteResultFrame, type NotesPageFrame, type ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LabelModel } from "./note-labels.ts";
import { syloStub } from "./sylo.ts";
import { IDLE_TAIL_MS } from "./sylo-timing.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";
import { apart } from "./test-label.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined, label: undefined as LabelModel | undefined }));
// Your Sylo's turns, and a filing of an import, call scripted models instead of the network.
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => apart(model.label) }));
// A message's batch closes as it lands, not after the inbox's quiet of wall-clock time: nothing here batches, and the wait was most of a turn's time.
vi.mock("@sylo/loop/inbox", async (original) => {
  const inbox = await original<typeof import("@sylo/loop/inbox")>();
  return { ...inbox, DEFAULT_INBOX: { ...inbox.DEFAULT_INBOX, quietMs: 0 } };
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  model.label = undefined;
});

const WAIT_MS = 20_000;

function use(scripted: ScriptedModel): void {
  model.streamFn = scripted.streamFn;
}

/** What the tests' backend can be made to refuse while it answers everything else: the listings a lost storage reads its history from. */
interface Trouble {
  listings: boolean;
  /** The backend takes no changeset: what your Sylo wrote waits in its outbox, and is lost with its storage. */
  changesets?: boolean;
}

/** Sends the Worker's requests for the backend's address to `backend`, and every other one on as before; undone after each test. */
function serve(backend: TestBackend, trouble: Trouble): void {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const request = new Request(input, init);
    if (!request.url.startsWith(`${TEST_BACKEND_URL}/`)) {
      return real(input, init);
    }
    const { pathname } = new URL(request.url);
    const refused =
      (trouble.listings && request.method === "GET" && pathname.startsWith("/v1/records/")) || (trouble.changesets === true && pathname === "/v1/changesets");
    if (refused) {
      return Promise.resolve(Response.json({ error: "unavailable" }, { status: 503 }));
    }
    return backend.handle(request);
  });
}

interface Setup {
  readonly person: TestPerson;
  readonly backend: TestBackend;
  readonly trouble: Trouble;
  readonly device: Device;
  /** The welcome and what followed it: for a sealed Sylo without keys, its presence alone. */
  readonly opening: ServerFrame[];
}

/** A person, the backend that holds their account, and a connection of minor 7 to their Sylo, which holds no keys yet. */
async function setUp(): Promise<Setup> {
  const person = new TestPerson();
  const backend = new TestBackend(person);
  const trouble: Trouble = { listings: false };
  serve(backend, trouble);
  const device = await connect(person.name);
  const opening = await device.open(0, 7);
  return { person, backend, trouble, device, opening };
}

function activationKeyOf(frames: readonly ServerFrame[]): string {
  const found = frames.find((frame) => frame.type === "welcome" || frame.type === "rekey");
  const key = found?.type === "welcome" || found?.type === "rekey" ? found.activationKey : undefined;
  if (key === undefined) {
    throw new Error("no activation key");
  }
  return key;
}

function sessionFor(person: TestPerson, activationKey: string): ClientFrame {
  const { id: _, ...frame } = person.session(activationKey);
  return frame;
}

/** Sends a session for the activation `frames` name, and returns the sync it brings. */
async function unlock(device: Device, person: TestPerson, frames: readonly ServerFrame[]): Promise<ServerFrame[]> {
  device.send(sessionFor(person, activationKeyOf(frames)));
  return device.drain();
}

function ask(device: Device, ...frames: ClientFrame[]): Promise<ServerFrame[]> {
  device.send(...frames);
  return device.drain();
}

function resultOf(frames: readonly ServerFrame[]): NoteResultFrame {
  const found = frames.findLast((frame) => frame.type === "note_result");
  if (found?.type !== "note_result") {
    throw new Error(`no note_result among ${frames.map((frame) => frame.type).join(", ")}`);
  }
  return found;
}

function pageOf(frames: readonly ServerFrame[]): NotesPageFrame {
  const found = frames.find((frame) => frame.type === "notes_page");
  if (found?.type !== "notes_page") {
    throw new Error(`no notes_page among ${frames.map((frame) => frame.type).join(", ")}`);
  }
  return found;
}

function storeOf(frames: readonly ServerFrame[]): string {
  const found = frames.findLast((frame) => frame.type === "notes");
  if (found?.type !== "notes") {
    throw new Error(`no notes among ${frames.map((frame) => frame.type).join(", ")}`);
  }
  return found.store;
}

/** Everything a Sylo's storage holds, every table and every key-value entry, as text a canary could be found in. */
function dumpOf(name: string): Promise<string> {
  return runInDurableObject(syloStub(env, name), (_instance, state) => {
    const tables = state.storage.sql
      .exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'")
      .toArray()
      .map((row) => String(row.name));
    expect(tables).toContain("note_ops");
    const values = tables.flatMap((table) =>
      state.storage.sql
        .exec(`SELECT * FROM ${table}`)
        .toArray()
        .flatMap((row) => Object.values(row).map((value) => (value instanceof ArrayBuffer ? new TextDecoder().decode(value) : String(value)))),
    );
    const entries = [...state.storage.kv.list()].flatMap(([key, value]) => [key, JSON.stringify(value)]);
    return [...values, ...entries].join("\n");
  });
}

/** Restarts a Sylo as a deploy does, dropping its connections and everything in its memory, keys and all. */
async function restart(name: string): Promise<void> {
  await runInDurableObject(syloStub(env, name), (_instance, state) => state.abort("deploy")).catch(() => undefined);
}

/** The person goes away and the idle tail passes: every connection closes, and then the object drops its keys (it holds them while any device is connected). */
async function sleep(name: string, ...devices: Device[]): Promise<void> {
  for (const device of devices) {
    device.close();
  }
  await Promise.all(devices.map((device) => device.closed));
  expect(await runInDurableObject(syloStub(env, name), (instance) => instance.settleKeys(Date.now() + IDLE_TAIL_MS + 1000))).toBe(false);
}

/** A device connects to a Sylo that holds no keys: the connection and what it opens with. */
async function wake(name: string): Promise<{ readonly device: Device; readonly opening: ServerFrame[] }> {
  const device = await connect(name);
  return { device, opening: await device.open(0, 7) };
}

/** The person's notes as the backend holds them: each record's kind, version and whether it is a deletion, in order of id. */
function notesAt(backend: TestBackend, person: TestPerson): string[] {
  return backend
    .recordsOf(person)
    .filter((record) => record.scope === "core" && record.kind === "note")
    .sort((first, second) => (first.id < second.id ? -1 : 1))
    .map((record) => `v${record.version}${record.deleted === true ? " deleted" : ""}`);
}

describe("an account's Sylo, sealed, and the person's notes", () => {
  it("answers every notes frame no_keys while it holds none, whatever the frame names, asks for a session, and holds nothing of it", async () => {
    const canary = "cn-7e2a";
    const { person, device, opening } = await setUp();
    // Its sync is presence alone: no `notes`, so not even a count.
    expect(opening.map((frame) => frame.type)).toEqual(["welcome", "presence"]);
    const listed = (await ask(device, { type: "notes_list", requestId: "list-1" })).filter((frame) => frame.type !== "routines");
    expect(listed).toEqual([
      { type: "notes_page", requestId: "list-1", notes: [], more: false, code: "no_keys" },
      { type: "rekey", activationKey: activationKeyOf(opening) },
    ]);
    const frames: ClientFrame[] = [
      { type: "note_add", opId: "op-1", text: `Remember ${canary}` },
      { type: "note_edit", opId: "op-2", store: "any-store", note: 1, version: 1, text: canary },
      { type: "notes_remove", opId: "op-3", store: "any-store", through: 99 },
      { type: "note_restore", opId: "op-4", store: "any-store", note: 7, text: canary },
      { type: "notes_import", opId: "op-5", batch: "batch-1", from: "paste", lines: [canary] },
      { type: "notes_list", requestId: "list-2", before: 9, store: "any-store" },
    ];
    for (const frame of frames) {
      const answered = (await ask(device, frame)).filter((each) => each.type === "note_result" || each.type === "notes_page");
      expect(answered).toEqual([
        "opId" in frame
          ? { type: "note_result", opId: frame.opId, outcome: "refused", code: "no_keys" }
          : { type: "notes_page", requestId: "list-2", notes: [], more: false, code: "no_keys" },
      ]);
    }
    // Nothing of an op waits in the storage, sealed or not: the client keeps it.
    expect(await dumpOf(person.name)).not.toContain(canary);
    // Keys come: the rest of the sync holds `notes`, and the op the client kept is carried out when it sends it again.
    const synced = await unlock(device, person, opening);
    expect(synced.find((frame) => frame.type === "notes")).toEqual({ type: "notes", store: expect.any(String), count: 0, changed: 0 });
    const done = await ask(device, { type: "note_add", opId: "op-1", text: `Remember ${canary}` });
    // The key-release Worker's state arrives when it will; the op's own frames come in their order.
    expect(done.map((frame) => frame.type).filter((type) => type !== "routines")).toEqual(["note", "notes", "note_result"]);
    expect(resultOf(done)).toEqual({ type: "note_result", opId: "op-1", outcome: "done", notes: [1] });
  });

  it("says no_keys again once its keys are gone, of an op it did and of a note it holds alike, and takes the op up after a session", async () => {
    const { person, device: first, opening } = await setUp();
    const store = storeOf(await unlock(first, person, opening));
    const done = resultOf(await ask(first, { type: "note_add", opId: "op-1", text: "kept" }));
    await sleep(person.name, first);
    // the person's device comes back to a Sylo that is asleep
    const { device, opening: asleep } = await wake(person.name);
    expect(asleep).toContainEqual(expect.objectContaining({ type: "presence", state: "sleeping" }));
    // The op it remembers, a note that exists and one that doesn't: one answer for all three, so it says nothing of any of them.
    const frames: ClientFrame[] = [
      { type: "note_add", opId: "op-1", text: "kept" },
      { type: "note_edit", opId: "op-2", store, note: 1, version: 1, text: "corrected" },
      { type: "note_edit", opId: "op-3", store, note: 42, version: 1, text: "never was" },
    ];
    let rekeys: ServerFrame[] = [];
    for (const frame of frames) {
      const answered = await ask(device, frame);
      rekeys = [...rekeys, ...answered.filter((each) => each.type === "rekey")];
      expect(answered.filter((each) => each.type === "note_result" || each.type === "notes_page")).toEqual([
        { type: "note_result", opId: "opId" in frame ? frame.opId : "", outcome: "refused", code: "no_keys" },
      ]);
    }
    // Asked for a session once, not once a frame.
    expect(rekeys).toHaveLength(1);
    // The session, then the ops again, in order: the remembered one as it was, the correction made, the third judged for what it names.
    device.send(sessionFor(person, activationKeyOf(rekeys)));
    const after = await ask(device, ...frames);
    expect(after.filter((frame) => frame.type === "note_result")).toEqual([
      done,
      { type: "note_result", opId: "op-2", outcome: "done", notes: [1] },
      { type: "note_result", opId: "op-3", outcome: "refused", code: "gone" },
    ]);
    expect(pageOf(await ask(device, { type: "notes_list", requestId: "list" })).notes.map(({ note, version, text }) => ({ note, version, text }))).toEqual([
      { note: 1, version: 2, text: "corrected" },
    ]);
  });

  it("keeps its keys while the person lists and changes notes, and drops them the idle tail after the last of it", async () => {
    const { person, device, opening } = await setUp();
    const at = Date.now();
    vi.setSystemTime(at);
    await unlock(device, person, opening);
    const settle = (now: number): Promise<boolean> => runInDurableObject(syloStub(env, person.name), (instance) => instance.settleKeys(now));
    // A list just before the idle tail ends, and the connection open: the person is around however long it is quiet.
    const listedAt = at + IDLE_TAIL_MS - 1000;
    vi.setSystemTime(listedAt);
    expect(pageOf(await ask(device, { type: "notes_list", requestId: "list-1" })).code).toBeUndefined();
    expect(await settle(at + IDLE_TAIL_MS + 1000)).toBe(true);
    // And an op just before it ends again.
    const addedAt = listedAt + IDLE_TAIL_MS - 1000;
    vi.setSystemTime(addedAt);
    expect(resultOf(await ask(device, { type: "note_add", opId: "op-1", text: "kept late" }))).toMatchObject({ outcome: "done" });
    expect(await settle(listedAt + IDLE_TAIL_MS + 1000)).toBe(true);
    expect(await settle(addedAt + 4 * IDLE_TAIL_MS)).toBe(true);
    // The person goes: the close is the last activity, so inside the tail after it the keys stay, past it they go.
    device.close();
    await device.closed;
    expect(await settle(Date.now() + IDLE_TAIL_MS - 60_000)).toBe(true);
    expect(await settle(Date.now() + 8 * IDLE_TAIL_MS)).toBe(false);
    const { device: back } = await wake(person.name);
    expect(pageOf(await ask(back, { type: "notes_list", requestId: "list-2" }))).toMatchObject({ code: "no_keys" });
  });

  it("seals each change, sends it to the backend at once, and keeps no word of a note in its storage, its remembered ops or its logs", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const canaries = { text: "cn-3b9d", topic: "ct-5c1e", corrected: "cc-8a4f", line: "cl-2d6b" };
    const { person, backend, device, opening } = await setUp();
    const store = storeOf(await unlock(device, person, opening));
    await ask(device, { type: "note_add", opId: "op-1", text: `Remember ${canaries.text}`, topic: canaries.topic });
    // No turn ends here to send the outbox: the change itself does.
    await vi.waitFor(() => expect(notesAt(backend, person)).toEqual(["v1"]), { timeout: WAIT_MS });
    await ask(device, { type: "note_edit", opId: "op-2", store, note: 1, version: 1, text: `Now ${canaries.corrected}` });
    await vi.waitFor(() => expect(notesAt(backend, person)).toEqual(["v2"]), { timeout: WAIT_MS });
    await ask(device, { type: "notes_import", opId: "op-3", batch: "batch-1", from: "paste", lines: [`Line ${canaries.line}`] });
    await vi.waitFor(() => expect(notesAt(backend, person)).toEqual(["v2", "v1"]), { timeout: WAIT_MS });
    // The older note's removal is a deletion at the backend; nothing there, in any version it keeps, opens to the words taken back.
    await ask(device, { type: "notes_remove", opId: "op-4", store, notes: [{ note: 1, version: 2 }] });
    await vi.waitFor(() => expect(notesAt(backend, person)).toEqual(["v3 deleted", "v1"]), { timeout: WAIT_MS });
    const stored = await dumpOf(person.name);
    const logged = log.mock.calls.map((call) => call.join(" ")).join("\n");
    for (const canary of [canaries.text, canaries.topic, canaries.corrected, canaries.line]) {
      expect(stored).not.toContain(canary);
      expect(logged).not.toContain(canary);
      for (const record of backend.recordsOf(person)) {
        expect(new TextDecoder().decode(record.envelope)).not.toContain(canary);
      }
    }
    expect(logged).toContain('"event":"notes.op"');
    // What it remembers of the four ops is their ids and outcomes.
    const remembered = await runInDurableObject(syloStub(env, person.name), (_instance, state) =>
      state.storage.sql.exec("SELECT op, result FROM note_ops ORDER BY op").toArray(),
    );
    expect(remembered).toEqual([
      { op: "op-1", result: '{"outcome":"done","notes":[1]}' },
      { op: "op-2", result: '{"outcome":"done","notes":[1]}' },
      { op: "op-3", result: '{"outcome":"done","notes":[2],"same":0,"leftOut":0}' },
      { op: "op-4", result: '{"outcome":"done","notes":[1]}' },
    ]);
    // The imported line the backend keeps opens, for the person's device, to what the device listed.
    const kept = backend.recordsOf(person).find((record) => record.kind === "note" && record.deleted !== true);
    if (kept === undefined) {
      throw new Error("no note at the backend");
    }
    const ctx = { use: "record", scope: kept.scope, kind: kept.kind, id: kept.id, version: kept.version };
    expect(JSON.parse(person.open(kept.scope, ctx, kept.envelope))).toMatchObject({ id: 2, by: "import", text: `Line ${canaries.line}`, from: "paste" });
  });

  it("files an import's notes sealed, as each change is, sends them to the backend, and keeps no line, name or answer in its storage or logs", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const canaries = { name: "Zuzanna cs-91d0", line: "cl-6e3a", answer: "ca-27f4" };
    const person = new TestPerson();
    const backend = new TestBackend(person);
    serve(backend, { listings: false });
    const device = await connect(person.name);
    const opening = await device.open(0, LABELS_MINOR);
    const store = storeOf(await unlock(device, person, opening));
    await ask(device, { type: "notes_import", opId: "op-1", batch: "batch-1", from: "paste", lines: [`${canaries.name} has the key ${canaries.line}`] });
    await vi.waitFor(() => expect(notesAt(backend, person)).toEqual(["v1"]), { timeout: WAIT_MS });
    model.label = async () => ({
      // A name the line doesn't write is dropped: nothing of the answer is kept beyond what is filed.
      text: JSON.stringify({
        lines: [
          {
            n: 1,
            about: [
              { name: canaries.name, kind: "person" },
              { name: canaries.answer, kind: "concept" },
            ],
          },
        ],
      }),
      costUsd: 0.0002,
    });
    device.send({ type: "notes_label", opId: "op-2", store, batch: "batch-1" });
    const { frame } = await device.until((each) => each.type === "note_result" && each.opId === "op-2");
    expect(frame).toEqual({ type: "note_result", opId: "op-2", outcome: "done", count: 1, subjects: 1, inUse: 1, missed: 0 });
    await vi.waitFor(() => expect(notesAt(backend, person)).toEqual(["v2"]), { timeout: WAIT_MS });
    const stored = await dumpOf(person.name);
    const logged = log.mock.calls.map((call) => call.join(" ")).join("\n");
    for (const canary of Object.values(canaries)) {
      expect(stored).not.toContain(canary);
      expect(logged).not.toContain(canary);
    }
    expect(logged).toContain('"event":"notes.label"');
    // The backend's copy opens, for the person's device, to the note filed as the import's still.
    const [kept] = backend.recordsOf(person).filter((record) => record.kind === "note");
    if (kept === undefined) {
      throw new Error("no note at the backend");
    }
    const ctx = { use: "record", scope: kept.scope, kind: kept.kind, id: kept.id, version: kept.version };
    expect(JSON.parse(person.open(kept.scope, ctx, kept.envelope))).toMatchObject({ id: 1, by: "import", about: [{ name: canaries.name, kind: "person" }] });
  });

  it("tells every device of the note a turn keeps again and the one it forgets, with the words before, which are kept nowhere", {
    timeout: 2 * WAIT_MS,
  }, async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const canaries = { first: "cn-71af", second: "cn-9d2c", topic: "ct-44be", corrected: "cc-0e5a" };
    const { person, backend, device, opening } = await setUp();
    await unlock(device, person, opening);
    await ask(device, { type: "note_add", opId: "op-1", text: `Dentist ${canaries.first}` });
    await ask(device, { type: "note_add", opId: "op-2", text: `Gate ${canaries.second}`, topic: canaries.topic });
    // The correction is the fact stated again, which the notes desk takes in the place of the one it replaces; a note goes by the number its row shows.
    const asked = readingModel((_results, call) => {
      if (call === 1) {
        return { commands: ["sylo note list"] };
      }
      return call === 2
        ? { commands: [`sylo note add --text "Gate ${canaries.corrected}" --topic "${canaries.topic}"`, "sylo note remove --id 1"] }
        : { text: ["Fixed."] };
    });
    use(asked);
    device.send({ type: "send", clientMessageId: "one", text: "Fix the gate note, and forget the dentist" });
    await device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text === "Fixed.", WAIT_MS);
    const answered = (asked.calls[2]?.messages ?? []).filter((message) => message.role === "toolResult").map(textOf);
    // Each change went to the backend sealed, at once: the fact stated again as a note of its own, the removal as a deletion.
    await vi.waitFor(() => expect(notesAt(backend, person).toSorted()).toEqual(["v1", "v1", "v2 deleted"]), { timeout: WAIT_MS });
    await device.drain();
    const told = device.arrivals.flatMap(({ frame }) => (frame.type === "note" && frame.cause === "turn" ? [frame] : []));
    expect(answered.slice(1)).toEqual([
      "Saved.",
      "Removed: its words have left your notes. A chat that said it may still hold it: never say nothing else does. Don't say it is gone everywhere or for good.",
    ]);
    expect(told.toSorted((first, second) => first.note - second.note)).toEqual([
      { type: "note", note: 1, version: 2, gone: expect.any(Number), cause: "turn", was: { text: `Dentist ${canaries.first}` } },
      expect.objectContaining({ type: "note", note: 3, version: 1, by: "sylo", text: `Gate ${canaries.corrected}`, topic: canaries.topic, cause: "turn" }),
    ]);
    // No word of either note, as it was or as it is, is in the storage, the key-value entries, a log line or what the backend holds.
    const stored = await dumpOf(person.name);
    const logged = log.mock.calls.map((call) => call.join(" ")).join("\n");
    for (const canary of Object.values(canaries)) {
      expect(stored).not.toContain(canary);
      expect(logged).not.toContain(canary);
      for (const record of backend.recordsOf(person)) {
        expect(new TextDecoder().decode(record.envelope)).not.toContain(canary);
      }
    }
    expect(logged).toContain('"event":"turn');
  });

  it("names another store once a lost storage is read back, lists the notes read back under it, and refuses the old store's ids", async () => {
    use(scriptedModel([{ text: ["Here."] }]));
    const { person, backend, device, opening } = await setUp();
    const store = storeOf(await unlock(device, person, opening));
    device.send({ type: "send", clientMessageId: "one", text: "Hello" });
    await device.until((frame) => frame.type === "message" && frame.from === "sylo", WAIT_MS);
    await ask(device, { type: "note_add", opId: "op-1", text: "first" });
    await ask(device, { type: "note_add", opId: "op-2", text: "second" });
    await ask(device, { type: "note_edit", opId: "op-3", store, note: 1, version: 1, text: "first, corrected" });
    await vi.waitFor(() => expect(notesAt(backend, person)).toEqual(["v2", "v1"]), { timeout: WAIT_MS });
    // The storage lost, as no path in production does, with the marker and the remembered ops in it.
    await runInDurableObject(syloStub(env, person.name), (_instance, state) => state.storage.deleteAll());
    await restart(person.name);
    const again = await connect(person.name);
    const synced = await unlock(again, person, await again.open(0, 7));
    const renewed = storeOf(synced);
    expect(renewed).not.toBe(store);
    expect(synced.findLast((frame) => frame.type === "notes")).toMatchObject({ count: 2 });
    const page = pageOf(await ask(again, { type: "notes_list", requestId: "list-1" }));
    expect(page.store).toBe(renewed);
    expect(page.notes.map(({ note, version, text }) => ({ note, version, text }))).toEqual([
      { note: 2, version: 1, text: "second" },
      { note: 1, version: 2, text: "first, corrected" },
    ]);
    // An op kept from before names the old marker: refused, though the ids here happen to be the same notes.
    const seen = [{ note: 1, version: 2 }];
    expect(resultOf(await ask(again, { type: "notes_remove", opId: "op-4", store, notes: seen }))).toMatchObject({ outcome: "refused", code: "stale" });
    expect(resultOf(await ask(again, { type: "notes_remove", opId: "op-5", store: renewed, notes: seen }))).toMatchObject({ outcome: "done", notes: [1] });
  });

  it("refuses a removal and a put-back kept from before a read-back, though the id they name was given again to another note", async () => {
    use(scriptedModel([{ text: ["Here."] }]));
    const { person, backend, trouble, device, opening } = await setUp();
    const store = storeOf(await unlock(device, person, opening));
    device.send({ type: "send", clientMessageId: "one", text: "Hello" });
    await device.until((frame) => frame.type === "message" && frame.from === "sylo", WAIT_MS);
    await ask(device, { type: "note_add", opId: "op-1", text: "reached the backend" });
    await vi.waitFor(() => expect(notesAt(backend, person)).toEqual(["v1"]), { timeout: WAIT_MS });
    // The backend takes nothing more: the second note is given id 2 here, and never reaches it.
    trouble.changesets = true;
    await ask(device, { type: "note_add", opId: "op-2", text: "the note the person saw as 2" });
    expect(notesAt(backend, person)).toEqual(["v1"]);
    await runInDurableObject(syloStub(env, person.name), (_instance, state) => state.storage.deleteAll());
    await restart(person.name);
    trouble.changesets = false;
    // The history read back holds one note, so the next one kept takes id 2 again: another note, at the same first version.
    const again = await connect(person.name);
    const renewed = storeOf(await unlock(again, person, await again.open(0, 7)));
    expect(renewed).not.toBe(store);
    expect(resultOf(await ask(again, { type: "note_add", opId: "op-3", text: "another note, given 2 again" }))).toMatchObject({ notes: [2] });
    // The device's ops from before name id 2 at the version it saw, which the new note has too: only the marker tells them apart.
    const kept: ClientFrame[] = [
      { type: "notes_remove", opId: "op-4", store, notes: [{ note: 2, version: 1 }] },
      { type: "note_edit", opId: "op-5", store, note: 2, version: 1, text: "meant for the note that is gone" },
      { type: "note_restore", opId: "op-6", store, note: 2, text: "the note the person saw as 2" },
    ];
    for (const frame of kept) {
      expect(resultOf(await ask(again, frame))).toMatchObject({ outcome: "refused", code: "stale" });
    }
    expect(pageOf(await ask(again, { type: "notes_list", requestId: "list-1" })).notes.map(({ note, version, text }) => ({ note, version, text }))).toEqual([
      { note: 2, version: 1, text: "another note, given 2 again" },
      { note: 1, version: 1, text: "reached the backend" },
    ]);
  });

  it("reads back the notes of a person who kept notes and never wrote a message, under another store's marker", async () => {
    const { person, backend, device, opening } = await setUp();
    const store = storeOf(await unlock(device, person, opening));
    await ask(device, { type: "note_add", opId: "op-1", text: "kept from a device, before any message" });
    await ask(device, { type: "note_add", opId: "op-2", text: "and another" });
    await ask(device, { type: "note_edit", opId: "op-3", store, note: 2, version: 1, text: "and another, corrected" });
    await vi.waitFor(() => expect(notesAt(backend, person)).toEqual(["v1", "v2"]), { timeout: WAIT_MS });
    await runInDurableObject(syloStub(env, person.name), (_instance, state) => state.storage.deleteAll());
    await restart(person.name);
    const again = await connect(person.name);
    const synced = await unlock(again, person, await again.open(0, 7));
    // The history holds no message and no erasure: its notes are the person's all the same, and come back under a marker of their own.
    expect(synced.findLast((frame) => frame.type === "notes")).toMatchObject({ count: 2 });
    const renewed = storeOf(synced);
    expect(renewed).not.toBe(store);
    const page = pageOf(await ask(again, { type: "notes_list", requestId: "list-1" }));
    expect(page.notes.map(({ note, version, text }) => ({ note, version, text }))).toEqual([
      { note: 2, version: 2, text: "and another, corrected" },
      { note: 1, version: 1, text: "kept from a device, before any message" },
    ]);
    // The next note follows the ones read back, and its record is the same store's at the backend: none takes an id the history holds.
    expect(resultOf(await ask(again, { type: "note_add", opId: "op-4", text: "after the read back" }))).toMatchObject({ outcome: "done", notes: [3] });
    await vi.waitFor(() => expect(notesAt(backend, person)).toEqual(["v1", "v2", "v1"]), { timeout: WAIT_MS });
    expect(resultOf(await ask(again, { type: "notes_remove", opId: "op-5", store, through: 3 }))).toMatchObject({ outcome: "refused", code: "stale" });
  });

  /** A person whose storage was lost after one message and one note reached the backend, connected again while it can't list records. */
  async function lostWhileBackendCantList(): Promise<Setup & { readonly again: Device; readonly empty: string }> {
    use(scriptedModel([{ text: ["Here."] }]));
    const setup = await setUp();
    const { person, backend, trouble, device, opening } = setup;
    await unlock(device, person, opening);
    device.send({ type: "send", clientMessageId: "one", text: "Hello" });
    await device.until((frame) => frame.type === "message" && frame.from === "sylo", WAIT_MS);
    await ask(device, { type: "note_add", opId: "op-1", text: "from the storage that was lost" });
    await vi.waitFor(() => expect(notesAt(backend, person)).toEqual(["v1"]), { timeout: WAIT_MS });
    await runInDurableObject(syloStub(env, person.name), (_instance, state) => state.storage.deleteAll());
    await restart(person.name);
    // The backend can't list records when the session comes: nothing is read back, and the storage holds no message and no note.
    trouble.listings = true;
    const again = await connect(person.name);
    const synced = await unlock(again, person, await again.open(0, 7));
    expect(synced.findLast((frame) => frame.type === "notes")).toMatchObject({ count: 0 });
    return { ...setup, again, empty: storeOf(synced) };
  }

  /** The person goes away and the keys go, then a device connects and a session comes: what that session's unlock sent it, and the device. */
  async function sleepAndWake(person: TestPerson, device: Device): Promise<{ readonly woke: ServerFrame[]; readonly device: Device }> {
    await sleep(person.name, device);
    const back = await wake(person.name);
    const asked = [...back.opening, ...(await ask(back.device, { type: "notes_list", requestId: "wake" }))];
    return { woke: await unlock(back.device, person, asked), device: back.device };
  }

  it("tells every device of the store a history read back in a later session brings, so none goes on under the empty one's ids", async () => {
    const { person, trouble, again, empty } = await lostWhileBackendCantList();
    expect(pageOf(await ask(again, { type: "notes_list", requestId: "list-1" }))).toMatchObject({ notes: [], more: false, store: empty });
    trouble.listings = false;
    const { woke, device: next } = await sleepAndWake(person, again);
    // The store read back has another marker than the empty one the device listed: it is told at once, without asking.
    expect(woke.filter((frame) => frame.type === "notes")).toEqual([{ type: "notes", store: expect.any(String), count: 1, changed: 0 }]);
    const readBack = storeOf(woke);
    expect(readBack).not.toBe(empty);
    expect(pageOf(await ask(next, { type: "notes_list", requestId: "list-2" })).notes.map(({ note, text }) => ({ note, text }))).toEqual([
      { note: 1, text: "from the storage that was lost" },
    ]);
    // An op kept under the empty store's marker is refused: here it would have removed the note read back.
    expect(resultOf(await ask(next, { type: "notes_remove", opId: "op-2", store: empty, through: 1 }))).toMatchObject({ code: "stale" });
    expect(resultOf(await ask(next, { type: "note_add", opId: "op-3", text: "after the read back" }))).toMatchObject({ outcome: "done", notes: [2] });
  });

  it("tells every device of the store a history of notes alone brings when it is read back in a later session", async () => {
    const { person, backend, trouble, device, opening } = await setUp();
    await unlock(device, person, opening);
    await ask(device, { type: "note_add", opId: "op-1", text: "kept before any message, in the storage that was lost" });
    await vi.waitFor(() => expect(notesAt(backend, person)).toEqual(["v1"]), { timeout: WAIT_MS });
    await runInDurableObject(syloStub(env, person.name), (_instance, state) => state.storage.deleteAll());
    await restart(person.name);
    trouble.listings = true;
    const again = await connect(person.name);
    const synced = await unlock(again, person, await again.open(0, 7));
    const empty = storeOf(synced);
    expect(synced.findLast((frame) => frame.type === "notes")).toEqual({ type: "notes", store: empty, count: 0, changed: 0 });
    trouble.listings = false;
    const { woke, device: next } = await sleepAndWake(person, again);
    // Neither the count's time nor anything else in `notes` would tell the device its empty list is stale: only another marker does.
    expect(woke.filter((frame) => frame.type === "notes")).toEqual([{ type: "notes", store: expect.any(String), count: 1, changed: 0 }]);
    expect(storeOf(woke)).not.toBe(empty);
    expect(resultOf(await ask(next, { type: "notes_remove", opId: "op-2", store: empty, through: 1 }))).toMatchObject({ code: "stale" });
    expect(pageOf(await ask(next, { type: "notes_list", requestId: "list-1" })).notes.map(({ note, text }) => ({ note, text }))).toEqual([
      { note: 1, text: "kept before any message, in the storage that was lost" },
    ]);
  });

  it("keeps the store a device added a note to as its own: no history is read back over it, and its marker stays", async () => {
    const { person, backend, trouble, again, empty } = await lostWhileBackendCantList();
    expect(resultOf(await ask(again, { type: "note_add", opId: "op-2", text: "kept before any message" }))).toMatchObject({ outcome: "done", notes: [1] });
    trouble.listings = false;
    const reads = backend.reads.length;
    const { woke, device: next } = await sleepAndWake(person, again);
    // No history is read, so no device is told of another store (the session's own sync names the one it holds), and the note it added is the one note it lists.
    // What the person sent another person is apart from it and still owed: its one listing, of nothing, is the only read.
    await vi.waitFor(() => expect(backend.reads.slice(reads).map((read) => read.items)).toEqual([[]]));
    expect(woke.filter((frame) => frame.type === "notes")).toEqual([{ type: "notes", store: empty, count: 1, changed: expect.any(Number) }]);
    const page = pageOf(await ask(next, { type: "notes_list", requestId: "list-1" }));
    expect(page.store).toBe(empty);
    expect(page.notes.map(({ note, text }) => ({ note, text }))).toEqual([{ note: 1, text: "kept before any message" }]);
  });
});
