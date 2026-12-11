// An account's Sylo, sealed, and what it keeps (client protocol, rules 155 to 165), in workerd with the tests' backend: without keys the
// setting is neither read nor set and nothing of a set is held; with them a change is sealed, told to every device and sent to the backend
// at once; and a lost storage reads the setting back, tells the devices, and holds your Sylo to it again.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { type ScriptedModel, scriptedModel, textOf } from "@sylo/loop/testing";
import { type ClientFrame, KEEPING_MINOR, type KeepingFrame, type ServerFrame, TURN_NAMES_MINOR } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { syloStub } from "./sylo.ts";
import { IDLE_TAIL_MS } from "./sylo-timing.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
// Your Sylo's turns call a scripted model instead of the network.
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const WAIT_MS = 20_000;
const TEST_MS = 40_000;
const OFF = { remember: false, say: true, leaveOut: ["health"] };
const REMEMBER_OFF =
  "error not_allowed: The person has turned off \"Remember new things\", so no note was added, also when they ask you to remember something.\nhint: Tell them it's off, and that nothing was noted. Don't put it into a note you already have. Only they can turn it on again.";

/** What the tests' backend can be made to refuse while it answers everything else. */
interface Trouble {
  /** The listings a lost storage reads its history from. */
  listings: boolean;
  /** Every changeset: what your Sylo wrote waits in its outbox. */
  changesets: boolean;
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
      (trouble.listings && request.method === "GET" && pathname.startsWith("/v1/records/")) || (trouble.changesets && pathname === "/v1/changesets");
    return refused ? Promise.resolve(Response.json({ error: "unavailable" }, { status: 503 })) : backend.handle(request);
  });
}

interface Setup {
  readonly person: TestPerson;
  readonly backend: TestBackend;
  readonly trouble: Trouble;
  readonly device: Device;
  readonly opening: ServerFrame[];
}

/** A person, the backend that holds their account, and a connection of the setting's minor to their Sylo, which holds no keys yet. */
async function setUp(): Promise<Setup> {
  const person = new TestPerson();
  const backend = new TestBackend(person);
  const trouble: Trouble = { listings: false, changesets: false };
  serve(backend, trouble);
  const device = await connect(person.name);
  const opening = await device.open(0, KEEPING_MINOR);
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

/** Sends a session for the activation `frames` name, and returns the sync it brings. */
async function unlock(device: Device, person: TestPerson, frames: readonly ServerFrame[]): Promise<ServerFrame[]> {
  const { id: _, ...frame } = person.session(activationKeyOf(frames));
  device.send(frame);
  return device.drain();
}

function ask(device: Device, ...frames: ClientFrame[]): Promise<ServerFrame[]> {
  device.send(...frames);
  return device.drain();
}

function keepingOf(frames: readonly ServerFrame[]): KeepingFrame[] {
  return frames.flatMap((frame) => (frame.type === "keeping" ? [frame] : []));
}

/** The answer to the op `opId` among `frames`: other frames (a sync that follows an unlock, another device's change) may come after it. */
function resultOf(frames: readonly ServerFrame[], opId: string): ServerFrame | undefined {
  return frames.find((frame) => (frame.type === "keeping_result" || frame.type === "note_result") && frame.opId === opId);
}

function set(device: Device, opId: string, keeping: typeof OFF, version: number, store?: string): Promise<ServerFrame[]> {
  const frame: ClientFrame = { type: "keeping_set", opId, keeping: { ...keeping, leaveOut: [...keeping.leaveOut] }, version };
  return ask(device, store === undefined ? frame : { ...frame, store });
}

/** The marker the first `keeping` among `frames` carries (rule 176). */
function markerOf(frames: readonly ServerFrame[]): string {
  const store = keepingOf(frames)[0]?.store;
  if (store === undefined) {
    throw new Error("no keeping with a marker");
  }
  return store;
}

async function restart(name: string): Promise<void> {
  await runInDurableObject(syloStub(env, name), (_instance, state) => state.abort("deploy")).catch(() => undefined);
}

/** The setting the backend holds for the person, as one of their devices opens it; undefined when it holds none. */
function atBackend(backend: TestBackend, person: TestPerson): Record<string, unknown> | undefined {
  const [record] = backend.recordsOf(person).filter((kept) => kept.kind === "keeping" && kept.deleted !== true);
  if (record === undefined) {
    return undefined;
  }
  const ctx = { use: "record", scope: "core", kind: "keeping", id: record.id, version: record.version } as const;
  return JSON.parse(person.open("core", ctx, record.envelope)) as Record<string, unknown>;
}

function resultsAt(scripted: ScriptedModel, call: number): string[] {
  return (scripted.calls[call]?.messages ?? []).filter((message) => message.role === "toolResult").map(textOf);
}

/** Every connection of theirs closed, as the server sees it: with a device connected the keys stay, and go the idle tail after the last one is gone. */
async function disconnect(name: string, ...devices: Device[]): Promise<void> {
  for (const device of devices) {
    device.close();
  }
  await Promise.all(devices.map((device) => device.closed));
  await vi.waitFor(
    async () => {
      const open = await runInDurableObject(
        syloStub(env, name),
        (_instance, state) => state.getWebSockets().filter((socket) => socket.readyState === WebSocket.OPEN).length,
      );
      expect(open).toBe(0);
    },
    { timeout: WAIT_MS },
  );
}

/** The person's storage is lost, as no path in production does, and their Sylo starts again on an empty one. */
async function loseStorage(person: TestPerson): Promise<void> {
  await runInDurableObject(syloStub(env, person.name), (_instance, state) => state.storage.deleteAll());
  await restart(person.name);
}

describe("what Sylo keeps, in a sealed Sylo", () => {
  it("sends no keeping and takes no set while it holds no keys: it answers no_keys, asks for a session, and holds nothing of the set", async () => {
    const { person, device, opening } = await setUp();
    expect(keepingOf(opening)).toEqual([]);
    const answered = await set(device, "op-1", { remember: false, say: false, leaveOut: ["zanzibar"] }, 0);
    expect(answered).toEqual([
      { type: "keeping_result", opId: "op-1", outcome: "refused", code: "no_keys" },
      { type: "rekey", activationKey: expect.any(String) },
    ]);
    await runInDurableObject(syloStub(env, person.name), (_instance, state) => {
      expect(state.storage.sql.exec("SELECT count(*) AS held FROM keeping").one().held).toBe(0);
      expect(state.storage.sql.exec("SELECT count(*) AS held FROM outbox").one().held).toBe(0);
      expect(JSON.stringify([...state.storage.kv.list()])).not.toContain("zanzibar");
    });
    // Once keys come the sync holds the setting, which is still the one that holds until it is set.
    expect(keepingOf(await unlock(device, person, opening))).toEqual([{ type: "keeping", version: 0, remember: true, say: true, leaveOut: [] }]);
  });

  it("seals a setting, tells every device, sends it to the backend at once, and keeps nothing of it in the clear", async () => {
    const { person, backend, device, opening } = await setUp();
    const other = await connect(person.name);
    const otherOpening = await other.open(0, KEEPING_MINOR);
    await unlock(device, person, opening);
    await other.drain();
    expect(otherOpening[0]?.type).toBe("welcome");
    const answered = await set(device, "op-1", { remember: false, say: false, leaveOut: ["zanzibar"] }, 0);
    const [told] = keepingOf(answered);
    expect(told).toMatchObject({ type: "keeping", version: 1, remember: false, say: false, leaveOut: ["zanzibar"] });
    expect(resultOf(answered, "op-1")).toEqual({ type: "keeping_result", opId: "op-1", outcome: "done" });
    expect(keepingOf(await other.drain())).toEqual([told]);
    await vi.waitFor(() => expect(atBackend(backend, person)).toMatchObject({ v: 1, remember: false, say: false, leaveOut: ["zanzibar"], rev: 1 }), {
      timeout: WAIT_MS,
    });
    await runInDurableObject(syloStub(env, person.name), (_instance, state) => {
      const clear: string[] = [];
      for (const row of state.storage.sql.exec("SELECT * FROM keeping")) {
        for (const value of Object.values(row)) {
          clear.push(value instanceof ArrayBuffer ? new TextDecoder().decode(value) : String(value));
        }
      }
      expect(clear.join("\n")).not.toContain("zanzibar");
      expect(JSON.stringify([...state.storage.kv.list()])).not.toContain("zanzibar");
    });
  });

  it("says no_keys again once its keys are gone, and takes the set up after a session", async () => {
    const { person, device, opening } = await setUp();
    await unlock(device, person, opening);
    expect(resultOf(await set(device, "op-1", OFF, 0), "op-1")).toMatchObject({ outcome: "done" });
    await disconnect(person.name, device);
    expect(await runInDurableObject(syloStub(env, person.name), (instance) => instance.settleKeys(Date.now() + IDLE_TAIL_MS + 1000))).toBe(false);
    const again = await connect(person.name);
    const reopened = await again.open(0, KEEPING_MINOR);
    const refused = await set(again, "op-2", { ...OFF, remember: true }, 1);
    expect(refused[0]).toEqual({ type: "keeping_result", opId: "op-2", outcome: "refused", code: "no_keys" });
    await unlock(again, person, [...reopened, ...refused.filter((frame) => frame.type === "rekey")]);
    expect(resultOf(await set(again, "op-2", { ...OFF, remember: true }, 1), "op-2")).toEqual({ type: "keeping_result", opId: "op-2", outcome: "done" });
  });

  it("keeps its keys while the person changes the setting, and drops them the idle tail after the last change", async () => {
    const { person, device, opening } = await setUp();
    const at = Date.now();
    vi.setSystemTime(at);
    await unlock(device, person, opening);
    const settle = (now: number): Promise<boolean> => runInDurableObject(syloStub(env, person.name), (instance) => instance.settleKeys(now));
    const setAt = at + IDLE_TAIL_MS - 1000;
    vi.setSystemTime(setAt);
    expect(resultOf(await set(device, "op-1", OFF, 0), "op-1")).toMatchObject({ outcome: "done" });
    await disconnect(person.name, device);
    expect(await settle(at + IDLE_TAIL_MS + 1000)).toBe(true);
    expect(await settle(setAt + IDLE_TAIL_MS - 1)).toBe(true);
    expect(await settle(setAt + IDLE_TAIL_MS)).toBe(false);
  });

  it("holds a turn of a sealed Sylo to the setting: with remembering off no note is added, and none reaches the backend", { timeout: TEST_MS }, async () => {
    const { person, backend, device, opening } = await setUp();
    await unlock(device, person, opening);
    await set(device, "op-1", OFF, 0);
    const asked = scriptedModel([{ commands: ['sylo note add --text "Gate code 4521"'] }, { text: ["Remembering is off."] }]);
    model.streamFn = asked.streamFn;
    device.send({ type: "send", clientMessageId: "one", text: "Remember the gate code is 4521" });
    await device.until((frame) => frame.type === "message" && frame.from === "sylo", WAIT_MS);
    expect(resultsAt(asked, 1)).toEqual([REMEMBER_OFF]);
    await vi.waitFor(() => expect(backend.recordsOf(person).filter((kept) => kept.kind === "message")).toHaveLength(2), { timeout: WAIT_MS });
    expect(backend.recordsOf(person).filter((kept) => kept.kind === "note")).toEqual([]);
  });

  it("reads the setting back after its storage is lost, tells the device in its sync, and holds your Sylo to it again", { timeout: TEST_MS }, async () => {
    const { person, backend, device, opening } = await setUp();
    await unlock(device, person, opening);
    const [told] = keepingOf(await set(device, "op-1", OFF, 0));
    await vi.waitFor(() => expect(atBackend(backend, person)).toMatchObject({ remember: false }), { timeout: WAIT_MS });
    await loseStorage(person);
    const again = await connect(person.name);
    const synced = await unlock(again, person, await again.open(0, KEEPING_MINOR));
    // The person only ever set what their Sylo keeps: that alone is a history, and it comes back as it was.
    expect(keepingOf(synced)).toEqual([told]);
    const asked = scriptedModel([{ commands: ['sylo note add --text "Gate code 4521"'] }, { text: ["Remembering is off."] }]);
    model.streamFn = asked.streamFn;
    again.send({ type: "send", clientMessageId: "one", text: "Remember the gate code is 4521" });
    await again.until((frame) => frame.type === "message" && frame.from === "sylo", WAIT_MS);
    expect(resultsAt(asked, 1)).toEqual([REMEMBER_OFF]);
    // The next change follows the version the backend holds: taken without a conflict.
    expect((await set(again, "op-2", { ...OFF, remember: true }, 1)).some((frame) => frame.type === "keeping_result" && frame.outcome === "done")).toBe(true);
    await vi.waitFor(() => expect(atBackend(backend, person)).toMatchObject({ remember: true, rev: 2 }), { timeout: WAIT_MS });
  });

  it("tells a connected device the setting a history read back in a later session brings, in place of the one it was shown", async () => {
    const { person, backend, trouble, device, opening } = await setUp();
    await unlock(device, person, opening);
    const [told] = keepingOf(await set(device, "op-1", OFF, 0));
    await vi.waitFor(() => expect(atBackend(backend, person)).toMatchObject({ remember: false }), { timeout: WAIT_MS });
    await loseStorage(person);
    // The backend can't list when the first session comes: the storage starts with no setting, and the device is shown that.
    trouble.listings = true;
    const again = await connect(person.name);
    const reopened = await again.open(0, KEEPING_MINOR);
    const first = await unlock(again, person, reopened);
    expect(keepingOf(first)).toEqual([{ type: "keeping", version: 0, remember: true, say: true, leaveOut: [] }]);
    trouble.listings = false;
    await disconnect(person.name, again);
    expect(await runInDurableObject(syloStub(env, person.name), (instance) => instance.settleKeys(Date.now() + IDLE_TAIL_MS + 1000))).toBe(false);
    // The next session of the same activation reads the history back, now that the backend lists.
    const later = await connect(person.name);
    const woke = await unlock(later, person, await later.open(0, KEEPING_MINOR));
    expect(keepingOf(woke)).toEqual([told]);
  });

  it("loses a change that never reached the backend with the storage: the setting read back is the one before it", async () => {
    const { person, backend, trouble, device, opening } = await setUp();
    await unlock(device, person, opening);
    await set(device, "op-1", { ...OFF, remember: true }, 0);
    await vi.waitFor(() => expect(atBackend(backend, person)).toMatchObject({ remember: true }), { timeout: WAIT_MS });
    // The backend takes no changeset from here on, and the device is told the history lags.
    trouble.changesets = true;
    const turnedOff = await set(device, "op-2", OFF, 1);
    expect(keepingOf(turnedOff)[0]).toMatchObject({ type: "keeping", version: 2, remember: false });
    await device.until((frame) => frame.type === "history" && frame.state === "lagging", WAIT_MS);
    await loseStorage(person);
    trouble.changesets = false;
    const again = await connect(person.name);
    const synced = await unlock(again, person, await again.open(0, KEEPING_MINOR));
    expect(keepingOf(synced)).toMatchObject([{ version: 1, remember: true, leaveOut: ["health"] }]);
  });

  it("refuses, under the marker, a set a device kept across a lost storage that would land on another setting at the same version", {
    timeout: TEST_MS,
  }, async () => {
    const { person, backend, trouble } = await setUp();
    const first = await connect(person.name);
    const before = markerOf(await unlock(first, person, await first.open(0, TURN_NAMES_MINOR)));
    // Version 1 reaches the backend; version 2, remembering turned off, never does, and is lost with the storage.
    await set(first, "op-1", { ...OFF, remember: true }, 0, before);
    await vi.waitFor(() => expect(atBackend(backend, person)).toMatchObject({ remember: true }), { timeout: WAIT_MS });
    trouble.changesets = true;
    expect(keepingOf(await set(first, "op-2", OFF, 1, before))[0]).toMatchObject({ version: 2, remember: false, store: before });
    await first.until((frame) => frame.type === "history" && frame.state === "lagging", WAIT_MS);
    await loseStorage(person);
    trouble.changesets = false;
    // The storage that follows reads version 1 back, under a marker of its own, and another device sets another version 2 there.
    const second = await connect(person.name);
    const synced = await unlock(second, person, await second.open(0, TURN_NAMES_MINOR));
    const after = markerOf(synced);
    expect(after).not.toBe(before);
    expect(keepingOf(synced)).toMatchObject([{ version: 1, remember: true, store: after }]);
    const notes = synced.find((frame) => frame.type === "notes");
    expect(notes).toMatchObject({ store: after });
    const other = { remember: true, say: false, leaveOut: ["health"] };
    expect(resultOf(await set(second, "op-3", other, 1, after), "op-3")).toMatchObject({ outcome: "done" });
    // The first device's change was drawn from the version 2 the lost storage held: here that number is another setting's.
    const kept = { remember: false, say: true, leaveOut: ["health", "money"] };
    expect(await set(second, "op-4", kept, 2, before)).toEqual([{ type: "keeping_result", opId: "op-4", outcome: "refused", code: "stale" }]);
    expect(atBackend(backend, person)).toMatchObject({ say: false, rev: 2 });
    // A connection of the minor before names no marker, and its set is taken by its version alone, as it was before there was one: the marker is
    // what closes this, and only for a device that names one.
    const older = await connect(person.name);
    await older.open(0, KEEPING_MINOR);
    expect(resultOf(await set(older, "op-5", kept, 2), "op-5")).toMatchObject({ outcome: "done" });
  });

  it("names a new marker when a later session reads back a history that holds nothing but a setting, and refuses a set from before it", async () => {
    const { person, backend, trouble } = await setUp();
    const first = await connect(person.name);
    const before = markerOf(await unlock(first, person, await first.open(0, TURN_NAMES_MINOR)));
    await set(first, "op-1", OFF, 0, before);
    await vi.waitFor(() => expect(atBackend(backend, person)).toMatchObject({ remember: false }), { timeout: WAIT_MS });
    await loseStorage(person);
    // The backend can't list when the first session comes: the storage starts with no setting, under a marker of its own.
    trouble.listings = true;
    const again = await connect(person.name);
    const reopened = await again.open(0, TURN_NAMES_MINOR);
    const empty = markerOf(await unlock(again, person, reopened));
    expect(empty).not.toBe(before);
    trouble.listings = false;
    await disconnect(person.name, again);
    expect(await runInDurableObject(syloStub(env, person.name), (instance) => instance.settleKeys(Date.now() + IDLE_TAIL_MS + 1000))).toBe(false);
    // The next session reads the setting back: the device is told it under yet another marker, the notes' own too.
    const later = await connect(person.name);
    const woke = await unlock(later, person, await later.open(0, TURN_NAMES_MINOR));
    const read = markerOf(woke);
    expect(read).not.toBe(empty);
    expect(read).not.toBe(before);
    expect(keepingOf(woke)).toMatchObject([{ version: 1, remember: false, store: read }]);
    expect(woke.find((frame) => frame.type === "notes")).toMatchObject({ store: read });
    // A set drawn while the storage showed no setting names version 0 of that empty storage: refused, not judged against the one read back.
    expect(await set(later, "op-2", { ...OFF, remember: true }, 0, empty)).toEqual([
      { type: "keeping_result", opId: "op-2", outcome: "refused", code: "stale" },
    ]);
    expect(resultOf(await set(later, "op-3", { ...OFF, remember: true }, 1, read), "op-3")).toMatchObject({ outcome: "done" });
  });

  it("tells a connected device the setting under the new marker when a later session reads back notes and no setting", {
    timeout: TEST_MS,
  }, async () => {
    const { person, backend, trouble } = await setUp();
    const first = await connect(person.name);
    await unlock(first, person, await first.open(0, TURN_NAMES_MINOR));
    // A note reaches the backend, and the setting is never set: the history holds notes and no setting.
    await ask(first, { type: "note_add", opId: "op-1", text: "Prefers the aisle seat" });
    await vi.waitFor(() => expect(backend.recordsOf(person).some((kept) => kept.kind === "note" && kept.deleted !== true)).toBe(true), { timeout: WAIT_MS });
    await loseStorage(person);
    trouble.listings = true;
    const again = await connect(person.name);
    const reopened = await again.open(0, TURN_NAMES_MINOR);
    const empty = markerOf(await unlock(again, person, reopened));
    trouble.listings = false;
    await disconnect(person.name, again);
    expect(await runInDurableObject(syloStub(env, person.name), (instance) => instance.settleKeys(Date.now() + IDLE_TAIL_MS + 1000))).toBe(false);
    // The next session reads the notes back under a marker made anew. The setting's versions count under that marker from now on, so
    // the device that connects is told the setting again under it: without that, every change it makes is refused as stale.
    const later = await connect(person.name);
    const woke = await unlock(later, person, await later.open(0, TURN_NAMES_MINOR));
    const notes = woke.find((frame) => frame.type === "notes");
    const read = notes?.type === "notes" ? notes.store : undefined;
    expect(read).toBeDefined();
    expect(read).not.toBe(empty);
    expect(keepingOf(woke)).toEqual([{ type: "keeping", version: 0, remember: true, say: true, leaveOut: [], store: read }]);
    expect(resultOf(await set(later, "op-2", OFF, 0, empty), "op-2")).toMatchObject({ outcome: "refused", code: "stale" });
    expect(resultOf(await set(later, "op-3", OFF, 0, markerOf(woke)), "op-3")).toMatchObject({ outcome: "done" });
  });

  it("answers no_keys before stale: a sealed Sylo without keys says nothing of its marker", async () => {
    const { person } = await setUp();
    const device = await connect(person.name);
    await device.open(0, TURN_NAMES_MINOR);
    expect(resultOf(await set(device, "op-1", OFF, 0, "another-store"), "op-1")).toEqual({
      type: "keeping_result",
      opId: "op-1",
      outcome: "refused",
      code: "no_keys",
    });
  });
});
