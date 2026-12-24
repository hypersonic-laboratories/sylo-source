// An account's Sylo end to end in workerd: a dev device's sessions bring its keys, its turns run with a scripted model, its records go to a
// backend that checks every request as the real one does, and what its storage and that backend keep holds none of the person's words. Its
// keys go after the idle tail and with a restart, and the device signs again for the conversation to carry on.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { SyloCrypto } from "@sylo/crypto";
import type { StreamFn } from "@sylo/loop/agent-run";
import { withoutKept } from "@sylo/loop/on-file";
import { type ScriptedModel, scriptedModel, splitModel, textOf } from "@sylo/loop/testing";
import { GUIDE_PAGES } from "@sylo/mepedia/seed-guide";
import { decodeBase64url } from "@sylo/protocol/base64url";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import { type ClientFrame, GREETING_MINOR, PERSON_NAME_MINOR, type ServerFrame, STICKERS_MINOR } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RENEW_ABOVE_BYTES } from "./core-memory.ts";
import { PlainStore } from "./plain-store.ts";
import { RemovedNotes } from "./removed-notes.ts";
import { OUTBOX_RETRY_MS, SEALED_TABLES, SealedStore } from "./sealed-store.ts";
import { type OwnReaction, syloStub } from "./sylo.ts";
import { IDLE_TAIL_MS } from "./sylo-timing.ts";
import { type KeptRecord, type Outage, TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect as connectDevice, type Device } from "./test-device.ts";
import { CountingSealer } from "./test-sealer.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
// Your Sylo's turns call a scripted model instead of the network.
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

/**
 * The Sylos a test connected to. Tests share the model and the global fetch, so a turn, a timer or an outbox try one leaves running would
 * take the next test's model or count at its backend.
 */
const woken = new Set<string>();

function connect(name: string): Promise<Device> {
  woken.add(name);
  return connectDevice(name);
}

afterEach(async () => {
  vi.useRealTimers();
  // Each goes as a deploy takes it, with no alarm left to wake it: nothing of a test, even one that timed out, runs on into the next.
  for (const name of woken) {
    await runInDurableObject(syloStub(env, name), async (_instance, state) => {
      await state.storage.deleteAlarm();
      state.abort("test over");
    }).catch(() => undefined);
  }
  woken.clear();
  vi.restoreAllMocks();
});

/** Sends the Worker's requests for the backend's address to `backend`, and every other one on as before; undone after each test. */
function serve(backend: TestBackend): void {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const request = new Request(input, init);
    return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
  });
}

/**
 * What the seed keeps once the person has named their Sylo (mepedia-seed.test.ts): five notes and two pages for the person and their Sylo, a note for
 * every sentence of the two guide pages (Sylo and Pod) and a page for each, and the two sources the notes' origins keep (setting up, and the guide),
 * none of them a turn's.
 */
const SEEDED = { note: 5 + GUIDE_PAGES.reduce((count, guide) => count + Object.keys(guide.notes).length, 0), page: 2 + GUIDE_PAGES.length, source: 2 } as const;

/**
 * What the backend keeps for `person` but the sticker book, the to-do list and the seed's own notes and pages, which have tests of their own
 * (sealed-stickers.test.ts, todos.test.ts, mepedia-seed.test.ts). The seed writes before anything else does, so its records are the first of
 * their kinds; every note or page a turn keeps after them is still counted here.
 */
function keptBesideStickers(backend: TestBackend, person: TestPerson): KeptRecord[] {
  const skipped: Record<string, number> = { note: 0, page: 0, source: 0 };
  return backend.recordsOf(person).filter((record) => {
    if (record.kind === "stickers" || record.kind === "todos") {
      return false;
    }
    if (record.kind in SEEDED && (skipped[record.kind] ?? 0) < SEEDED[record.kind as keyof typeof SEEDED]) {
      skipped[record.kind] = (skipped[record.kind] ?? 0) + 1;
      return false;
    }
    return true;
  });
}

function use(scripted: ScriptedModel): ScriptedModel {
  model.streamFn = scripted.streamFn;
  return scripted;
}

/** A person, the backend that holds their account, and a connection to their Sylo that has said hello. */
async function setUp(): Promise<{ readonly person: TestPerson; readonly backend: TestBackend; readonly device: Device; readonly opening: ServerFrame[] }> {
  const person = new TestPerson();
  const backend = new TestBackend(person);
  serve(backend);
  const device = await connect(person.name);
  const opening = await device.open();
  return { person, backend, device, opening };
}

function activationKeyOf(frames: readonly ServerFrame[]): string {
  const found = frames.find((frame) => frame.type === "welcome" || frame.type === "rekey");
  const key = found?.type === "welcome" || found?.type === "rekey" ? found.activationKey : undefined;
  if (key === undefined) {
    throw new Error("no activation key");
  }
  return key;
}

function sessionFor(person: TestPerson, activationKey: string, options: Parameters<TestPerson["session"]>[1] = {}) {
  const { id: _, ...frame } = person.session(activationKey, options);
  return frame;
}

function replies(device: Device): string[] {
  return device.arrivals.flatMap(({ frame }) => (frame.type === "message" && frame.from === "sylo" ? [frame.text] : []));
}

function waitForReplies(device: Device, count: number): Promise<void> {
  return vi.waitFor(
    () => {
      if (replies(device).length < count) {
        throw new Error(`${replies(device).length} of ${count} replies`);
      }
    },
    { timeout: 15_000 },
  );
}

function lastPresence(device: Device): string | undefined {
  const states = device.arrivals.flatMap(({ frame }) => (frame.type === "presence" ? [frame.state] : []));
  return states.at(-1);
}

/**
 * The keys go as the loop makes them go: the object holds them while a device is connected and an idle tail after the last one went, so every connection the test
 * opened is closed, the tail passes, and the object sleeps.
 */
async function sleepAfterTail(name: string, ...devices: Device[]): Promise<void> {
  for (const device of devices) {
    device.close();
  }
  await Promise.all(devices.map((device) => device.closed));
  // Past any activity a settle with a device still connected marked (it counts from the instant it is asked at), as lab-no-gates-keys does.
  expect(await runInDurableObject(syloStub(env, name), (instance) => instance.settleKeys(Date.now() + 4 * IDLE_TAIL_MS))).toBe(false);
}

/** A device that connects to a sleeping Sylo: it is told so, and holds the activation key a session is signed for. */
async function wakeUp(name: string): Promise<Device> {
  const device = await connect(name);
  expect(await device.open()).toContainEqual(expect.objectContaining({ type: "presence", state: "sleeping" }));
  return device;
}

/** Every value of every table of `storage`, as text. */
function tableValues(storage: DurableObjectStorage): string[] {
  const tables = storage.sql
    .exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'")
    .toArray()
    .map((row) => String(row.name));
  expect(tables).toEqual(expect.arrayContaining([...SEALED_TABLES]));
  return tables.flatMap((table) =>
    storage.sql
      .exec(`SELECT * FROM ${table}`)
      .toArray()
      .flatMap((row) => Object.values(row).map((value) => (value instanceof ArrayBuffer ? new TextDecoder().decode(value) : String(value)))),
  );
}

/** Everything a Sylo's storage holds, its tables and its key-value entries, as text a canary could be found in. */
function dumpOf(name: string): Promise<string> {
  return runInDurableObject(syloStub(env, name), (_instance, state) => {
    const entries = [...state.storage.kv.list()].flatMap(([key, value]) => [key, JSON.stringify(value)]);
    return [...tableValues(state.storage), ...entries].join("\n");
  });
}

/** Restarts a Sylo as a deploy does, dropping its connections and everything in its memory, keys and all. */
async function restart(name: string): Promise<void> {
  await runInDurableObject(syloStub(env, name), (_instance, state) => state.abort("deploy")).catch(() => undefined);
}

/** The 4 seconds after a reaction pass, and more: the clock moves on and the alarm fires, returning once the turns it started have ended. */
async function afterQuiet(name: string): Promise<void> {
  vi.setSystemTime(Date.now() + 10_000);
  await runInDurableObject(syloStub(env, name), async (instance) => {
    await instance.alarm();
  });
  vi.useRealTimers();
}

/** Your Sylo reacts to message `seq`, or without `emoji` takes its reaction back, as a turn would: from inside its object. */
function reactAsSylo(name: string, seq: number, emoji?: string): Promise<OwnReaction> {
  return runInDurableObject(syloStub(env, name), (instance) => instance.reactAsSylo(seq, emoji));
}

function reactionsOf(frames: readonly ServerFrame[]): ServerFrame[] {
  return frames.filter((frame) => frame.type === "reaction");
}

function textOfEnvelope(envelope: Uint8Array): string {
  return new TextDecoder().decode(envelope);
}

describe("an account's Sylo, sealed", () => {
  it("greets with its activation key and sleeps until a device's session, which opens it", async () => {
    const { person, backend, device, opening } = await setUp();
    expect(opening).toEqual([
      { type: "welcome", minor: 0, latestSeq: 0, activationKey: expect.stringMatching(/^[A-Za-z0-9_-]+$/) },
      expect.objectContaining({ type: "presence", state: "sleeping" }),
    ]);
    // Its activation key names the activation itself, as the crypto core reads one.
    const keyObject = decodeBase64url(activationKeyOf(opening)) ?? new Uint8Array();
    expect(person.crypto.decodeObject("activation-key", keyObject)).toMatchObject({ ok: true });
    device.send(sessionFor(person, activationKeyOf(opening)));
    expect(await device.drain()).toEqual([expect.objectContaining({ type: "presence", state: "idle" })]);
    // It took the chain from the backend and registered the session there.
    await vi.waitFor(() => expect(backend.answered.map((answer) => `${answer.method} ${answer.target} ${answer.status}`)).toContain("POST /v1/intents 200"));
    // biome-ignore lint/security/noSecrets: a target, not a secret.
    expect(backend.answered[0]).toMatchObject({ method: "GET", target: "/v1/bundle?from=0", status: 200 });
  });

  it("answers under a session, sends its records to the backend, and keeps no plaintext there or in its own storage", async () => {
    const canaries = { message: "cm-8b1e", reply: "cr-2f7c" };
    use(scriptedModel([{ text: [`Got it, ${canaries.reply}`] }]));
    const { person, backend, device, opening } = await setUp();
    device.send(sessionFor(person, activationKeyOf(opening)));
    device.send({ type: "send", clientMessageId: "msg-1", text: `Remember ${canaries.message}` });
    await waitForReplies(device, 1);
    expect(replies(device)).toEqual([`Got it, ${canaries.reply}`]);
    await vi.waitFor(() => expect(keptBesideStickers(backend, person)).toHaveLength(2));
    const kept = keptBesideStickers(backend, person);
    expect(kept.map((record) => `${record.scope}/${record.kind}/${record.version}`)).toEqual(["conversation/message/1", "conversation/message/1"]);
    // The backend holds envelopes the person's device opens, and nothing it can read itself.
    for (const record of kept) {
      expect(textOfEnvelope(record.envelope)).not.toContain(canaries.message);
      expect(textOfEnvelope(record.envelope)).not.toContain(canaries.reply);
    }
    const [first] = kept;
    if (first === undefined) {
      throw new Error("no record");
    }
    const ctx = { use: "record", scope: first.scope, kind: first.kind, id: first.id, version: first.version };
    expect(JSON.parse(person.open(first.scope, ctx, first.envelope))).toMatchObject({ from: "person", text: `Remember ${canaries.message}` });
    const stored = await dumpOf(person.name);
    expect(stored).not.toContain(canaries.message);
    expect(stored).not.toContain(canaries.reply);
  });

  it("stores a message sent before keys, asks for a session, and answers it once one comes", async () => {
    const scripted = use(scriptedModel([{ text: ["Here now."] }]));
    const { person, device, opening } = await setUp();
    device.send({ type: "send", clientMessageId: "early", text: "Are you awake?" });
    const answered = await device.drain();
    expect(answered).toEqual([
      expect.objectContaining({ type: "ack", clientMessageId: "early", seq: 1 }),
      { type: "rekey", activationKey: activationKeyOf(opening) },
    ]);
    device.send(sessionFor(person, activationKeyOf(opening)));
    await waitForReplies(device, 1);
    expect(scripted.calls[0]?.messages.filter((message) => message.role === "user").map((message) => withoutKept(textOf(message)).split("\n\n")[0])).toContain(
      "Are you awake?",
    );
    // The connection that waited got its sync once the keys came: the message it sent, then the reply.
    expect(device.arrivals.flatMap(({ frame }) => (frame.type === "message" ? [frame.seq] : []))).toEqual([1, 2]);
  });

  it("builds one sync for the connections that waited for keys from the same seq at the same minor, and gives each all of it", async () => {
    const { person, device, opening } = await setUp();
    const other = await connect(person.name);
    await other.open();
    // The sealed transcript's own class, reached through a store on a storage of its own: each sync reads the erasures once.
    const transcript = await runInDurableObject(
      syloStub(env, `${person.name}-probe`),
      async (_instance, state) => Object.getPrototypeOf(new SealedStore(state.storage, new CountingSealer()).transcript) as { erasures: () => unknown },
    );
    const synced = vi.spyOn(transcript, "erasures");
    device.send(sessionFor(person, activationKeyOf(opening)));
    const [first, second] = [await device.drain(), await other.drain()];
    expect(synced).toHaveBeenCalledTimes(1);
    expect(first.some((frame) => frame.type === "presence")).toBe(true);
    expect(second).toEqual(first);
  });

  it("answers once a message that waited across a restart, sealed again in the core once keys come, its words never in storage", async () => {
    const canary = "cw-5a7f";
    const scripted = use(scriptedModel([{ text: ["Here now."] }]));
    const { person, backend, device } = await setUp();
    device.send({ type: "send", clientMessageId: "early", text: `Are you awake? ${canary}` });
    expect((await device.drain())[0]).toMatchObject({ type: "ack", clientMessageId: "early", seq: 1 });
    expect(await dumpOf(person.name)).not.toContain(canary);
    await restart(person.name);
    const again = await connect(person.name);
    again.send(sessionFor(person, activationKeyOf(await again.open())));
    await waitForReplies(again, 1);
    await vi.waitFor(() => expect(lastPresence(again)).toBe("idle"));
    expect(scripted.calls).toHaveLength(1);
    expect(scripted.calls[0]?.messages.filter((message) => message.role === "user").map((message) => withoutKept(textOf(message)).split("\n\n")[0])).toEqual([
      `Are you awake? ${canary}`,
    ]);
    expect(again.arrivals.flatMap(({ frame }) => (frame.type === "message" ? [`${frame.seq} ${frame.from}`] : []))).toEqual(["1 person", "2 sylo"]);
    // The backend got it sealed, authenticated, as the person's device opens it; the storage never held its words. Beside the two
    // messages, the to-do list the first wake with keys seeded; a message earns no sticker, so no book is kept.
    await vi.waitFor(() => expect(backend.recordsOf(person)).toHaveLength(3));
    expect(backend.recordsOf(person).filter((record) => record.kind === "stickers")).toEqual([]);
    const [kept] = keptBesideStickers(backend, person).filter((record) => record.kind === "message");
    if (kept === undefined) {
      throw new Error("no record");
    }
    const ctx = { use: "record", scope: kept.scope, kind: kept.kind, id: kept.id, version: kept.version };
    expect(JSON.parse(person.open(kept.scope, ctx, kept.envelope))).toMatchObject({ from: "person", text: `Are you awake? ${canary}` });
    expect(await dumpOf(person.name)).not.toContain(canary);
  });

  it("drops its keys after the idle tail once the last device has gone, sleeps, and carries the conversation on once a device signs again", {
    timeout: 40_000,
  }, async () => {
    const scripted = use(scriptedModel([{ text: ["First answer."] }, { text: ["Second answer."] }]));
    const { person, device, opening } = await setUp();
    const activationKey = activationKeyOf(opening);
    device.send(sessionFor(person, activationKey));
    device.send({ type: "send", clientMessageId: "one", text: "First question" });
    await waitForReplies(device, 1);
    await vi.waitFor(() => expect(lastPresence(device)).toBe("idle"));
    const stub = syloStub(env, person.name);
    // A connected device is the person around: the idle tail counts from the last connection to go, so the keys are held past it while one is open.
    expect(await runInDurableObject(stub, (instance) => instance.settleKeys(Date.now() + IDLE_TAIL_MS + 1000))).toBe(true);
    await sleepAfterTail(person.name, device);
    const back = await wakeUp(person.name);
    back.send({ type: "send", clientMessageId: "two", text: "Second question" });
    await back.until((frame) => frame.type === "rekey" && frame.activationKey === activationKey, 8000);
    back.send(sessionFor(person, activationKey));
    await waitForReplies(back, 2);
    expect(replies(back)).toEqual(["First answer.", "Second answer."]);
    // The second turn read the history the first one left, opened with the new session's keys.
    // The person's line is read up to the first blank line: the loop adds its brief after it.
    const read = scripted.calls[1]?.messages.map((message) => withoutKept(textOf(message)).split("\n\n")[0]) ?? [];
    expect(read).toEqual(expect.arrayContaining(["First question", "First answer.", "Second question"]));
  });

  it("gives a grown core's memory back after the idle tail: a new activation, which a device still on the old one is asked to sign for", {
    timeout: 40_000,
  }, async () => {
    use(scriptedModel([{ text: ["First answer."] }, { text: ["Second answer."] }]));
    const { person, device, opening } = await setUp();
    const before = activationKeyOf(opening);
    device.send(sessionFor(person, before));
    device.send({ type: "send", clientMessageId: "one", text: "First question" });
    await waitForReplies(device, 1);
    await vi.waitFor(() => expect(lastPresence(device)).toBe("idle"));
    const grown = vi.spyOn(SyloCrypto.prototype, "memoryBytes", "get").mockReturnValue(RENEW_ABOVE_BYTES + 1);
    try {
      await sleepAfterTail(person.name, device);
    } finally {
      grown.mockRestore();
    }
    const back = await wakeUp(person.name);
    back.send(sessionFor(person, before));
    back.send({ type: "send", clientMessageId: "two", text: "Second question" });
    const asked = await back.until((frame) => frame.type === "rekey" && frame.activationKey !== before, 8000);
    back.send(sessionFor(person, activationKeyOf([asked.frame])));
    await waitForReplies(back, 2);
    expect(replies(back)).toEqual(["First answer.", "Second answer."]);
  });

  it("lets go of all it read before a grown core is replaced, and starts again when no new one can be made", { timeout: 40_000 }, async () => {
    use(scriptedModel([{ text: ["First answer."] }, { text: ["Second answer."] }]));
    const { person, device, opening } = await setUp();
    device.send(sessionFor(person, activationKeyOf(opening)));
    device.send({ type: "send", clientMessageId: "one", text: "First question" });
    await waitForReplies(device, 1);
    await vi.waitFor(() => expect(lastPresence(device)).toBe("idle"));
    device.close();
    await device.closed;
    const order: string[] = [];
    vi.spyOn(SyloCrypto.prototype, "memoryBytes", "get").mockReturnValue(RENEW_ABOVE_BYTES + 1);
    vi.spyOn(SyloCrypto.prototype, "renew").mockImplementation(() => {
      order.push("renew");
      throw new RangeError("no memory for another instance");
    });
    const forget = RemovedNotes.prototype.forget;
    vi.spyOn(RemovedNotes.prototype, "forget").mockImplementation(function (this: RemovedNotes) {
      order.push("forgot");
      forget.call(this);
    });
    try {
      await runInDurableObject(syloStub(env, person.name), (instance) => instance.settleKeys(Date.now() + 4 * IDLE_TAIL_MS)).catch(() => undefined);
      await vi.waitFor(() => expect(order).toContain("renew"));
    } finally {
      vi.restoreAllMocks();
    }
    expect(order.lastIndexOf("forgot")).toBeGreaterThanOrEqual(0);
    expect(order.lastIndexOf("forgot")).toBeLessThan(order.indexOf("renew"));
    const back = await wakeUp(person.name);
    back.send({ type: "send", clientMessageId: "two", text: "Second question" });
    const { frame } = await back.until((each) => each.type === "rekey", 8000);
    back.send(sessionFor(person, activationKeyOf([frame])));
    await waitForReplies(back, 2);
    expect(replies(back)).toEqual(["First answer.", "Second answer."]);
  });

  it("stops a task the person stops while it holds no keys, once a session brings them, and asks for one", { timeout: 20_000 }, async () => {
    const conversation = scriptedModel([{ commands: ['sylo task start --title "Finding flights" --brief "Direct flights to Lisbon."'] }, { text: ["On it."] }]);
    const task = scriptedModel([{ commands: ['sylo task ask --question "Friday or Saturday?"'] }, { text: ["Saturday it is."] }]);
    model.streamFn = splitModel(conversation, task);
    const { person, device, opening } = await setUp();
    const activationKey = activationKeyOf(opening);
    device.send(sessionFor(person, activationKey));
    device.send({ type: "send", clientMessageId: "ask", text: "Find me flights to Lisbon" });
    const started = await device.until((frame) => frame.type === "run_start", 8000);
    const runId = started.frame.type === "run_start" ? started.frame.runId : "";
    await vi.waitFor(() => expect(lastPresence(device)).toBe("needs-you"), { timeout: 8000 });
    // The task waits on the person past the idle tail: the keys go.
    await sleepAfterTail(person.name, device);
    const back = await wakeUp(person.name);
    back.send({ type: "stop", runId });
    expect(await back.drain()).toContainEqual({ type: "rekey", activationKey });
    back.send(sessionFor(person, activationKey));
    await back.until((frame) => frame.type === "run_end" && frame.runId === runId && frame.outcome === "stopped", 8000);
    // The task never went on to the model again.
    expect(task.calls).toHaveLength(1);
    // A device connecting now finds it ended, not waiting.
    const other = await connect(person.name);
    await other.open();
    other.send(sessionFor(person, activationKey));
    const synced = await other.drain();
    expect(synced.filter((frame) => frame.type === "run_start" || frame.type === "run_update")).toEqual([]);
  });

  it("hands a waiting task the answer the person sent while it held no keys, once a session brings them, not the conversation", {
    timeout: 20_000,
  }, async () => {
    const conversation = scriptedModel([{ commands: ['sylo task start --title "Finding flights" --brief "Direct flights to Lisbon."'] }, { text: ["On it."] }]);
    const task = scriptedModel([{ commands: ['sylo task ask --question "Friday or Saturday?"'] }, { text: ["Saturday it is."] }]);
    model.streamFn = splitModel(conversation, task);
    const { person, device, opening } = await setUp();
    const activationKey = activationKeyOf(opening);
    device.send(sessionFor(person, activationKey));
    device.send({ type: "send", clientMessageId: "ask", text: "Find me flights to Lisbon" });
    await device.until((frame) => frame.type === "run_start", 8000);
    await vi.waitFor(() => expect(lastPresence(device)).toBe("needs-you"), { timeout: 8000 });
    await waitForReplies(device, 2);
    // The task waits on the person past the idle tail: the keys go, and the answer comes after.
    await sleepAfterTail(person.name, device);
    const back = await wakeUp(person.name);
    const canary = "Saturday cw-9d2e";
    back.send({ type: "send", clientMessageId: "answer", text: canary });
    await back.until((frame) => frame.type === "rekey" && frame.activationKey === activationKey, 8000);
    expect(await dumpOf(person.name)).not.toContain(canary);
    back.send(sessionFor(person, activationKey));
    // The answer is a message of the conversation, read once the keys are back: the turn that takes it reads the words, and the question stays the task's to ask.
    await back.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text === "Done.", 8000);
    expect(conversation.calls.some((call) => call.messages.map(textOf).join("\n").includes(canary))).toBe(true);
    // Nothing of it was written in the clear, and a device connecting now holds it once.
    expect(await dumpOf(person.name)).not.toContain(canary);
    const other = await connect(person.name);
    const synced = await other.open();
    expect(synced.filter((frame) => frame.type === "message" && frame.from === "person" && frame.text === canary)).toHaveLength(1);
  });

  it("hands a task the steer the person sent it while no keys were held, once a session brings them", { timeout: 20_000 }, async () => {
    const conversation = scriptedModel([{ commands: ['sylo task start --title "Finding flights" --brief "Direct flights to Lisbon."'] }, { text: ["On it."] }]);
    const task = scriptedModel([{ commands: ['sylo task ask --question "Friday or Saturday?"'] }, { text: ["Only after 10am, then."] }]);
    model.streamFn = splitModel(conversation, task);
    const { person, device, opening } = await setUp();
    const activationKey = activationKeyOf(opening);
    device.send(sessionFor(person, activationKey));
    device.send({ type: "send", clientMessageId: "ask", text: "Find me flights to Lisbon" });
    const started = await device.until((frame) => frame.type === "run_start", 8000);
    const runId = started.frame.type === "run_start" ? started.frame.runId : "";
    await vi.waitFor(() => expect(lastPresence(device)).toBe("needs-you"), { timeout: 8000 });
    await sleepAfterTail(person.name, device);
    const back = await wakeUp(person.name);
    back.send({ type: "steer", runId, clientMessageId: "steer", text: "Only flights after 10am, please, whichever day is cheaper overall" });
    expect(await back.drain()).toContainEqual({ type: "rekey", activationKey });
    back.send(sessionFor(person, activationKey));
    await back.until((frame) => frame.type === "run_end" && frame.runId === runId && frame.outcome === "done", 8000);
    expect(task.calls[1]?.messages.map(textOf).join("\n")).toContain("Only flights after 10am");
    await back.until((frame) => frame.type === "message" && frame.text === "Only after 10am, then.", 8000);
    expect(conversation.calls).toHaveLength(2);
  });

  it("makes a new activation key when it restarts, asks for a session for it, and replays the conversation once it has one", async () => {
    use(scriptedModel([{ text: ["Before the restart."] }]));
    const { person, device, opening } = await setUp();
    const before = activationKeyOf(opening);
    device.send(sessionFor(person, before));
    device.send({ type: "send", clientMessageId: "one", text: "Hello" });
    await waitForReplies(device, 1);
    await restart(person.name);
    expect((await device.closed).code).toBe(1006);
    const again = await connect(person.name);
    const reopened = await again.open(2);
    const after = activationKeyOf(reopened);
    expect(after).not.toBe(before);
    expect(reopened).toEqual([expect.objectContaining({ type: "welcome", latestSeq: 2 }), expect.objectContaining({ type: "presence", state: "sleeping" })]);
    // A session signed for the old activation is no use to the new one: it asks for another.
    again.send(sessionFor(person, before));
    expect(await again.drain()).toEqual([{ type: "rekey", activationKey: after }]);
    const fresh = await connect(person.name);
    await fresh.open(0);
    fresh.send(sessionFor(person, after));
    const synced = await fresh.drain();
    expect(synced.flatMap((frame) => (frame.type === "message" ? [frame.text] : []))).toEqual(["Hello", "Before the restart."]);
  });

  it("takes the session of a device that joined with the recovery words after it pinned the chain, and shows it the same conversation", async () => {
    use(scriptedModel([{ text: ["Before the new device."] }]));
    const { person, backend, device, opening } = await setUp();
    device.send(sessionFor(person, activationKeyOf(opening)));
    device.send({ type: "send", clientMessageId: "one", text: "Hello" });
    await waitForReplies(device, 1);
    await restart(person.name);
    const joined = person.join();
    const second = await connect(person.name);
    const reopened = await second.open(0);
    second.send(sessionFor(person, activationKeyOf(reopened), { device: joined }));
    const synced = await second.drain();
    expect(synced.flatMap((frame) => (frame.type === "message" ? [frame.text] : []))).toEqual(["Hello", "Before the new device."]);
    // The session named a head newer than the Sylo's pin, so it fetched the heads after the pin before it took the session.
    expect(backend.answered.map((answer) => `${answer.method} ${answer.target} ${answer.status}`)).toContain("GET /v1/bundle?from=1 200");
  });

  it("goes to sleep when its session ends, and asks the device for another", async () => {
    const { person, device, opening } = await setUp();
    const now = Date.now();
    device.send(sessionFor(person, activationKeyOf(opening), { nbf: now - 1000, exp: now + 1500 }));
    await device.drain();
    await new Promise((resolve) => setTimeout(resolve, 1600));
    expect(await runInDurableObject(syloStub(env, person.name), (instance) => instance.settleKeys(Date.now()))).toBe(false);
    await vi.waitFor(() => expect(lastPresence(device)).toBe("sleeping"));
  });

  it("refuses a session another person's device signed", async () => {
    const { device, opening } = await setUp();
    const stranger = new TestPerson();
    device.send(sessionFor(stranger, activationKeyOf(opening)));
    expect(await device.drain()).toEqual([]);
    expect(lastPresence(device)).toBe("sleeping");
  });

  it("restores the conversation from the backend when its storage starts empty without asking to, each read logged", async () => {
    use(scriptedModel([{ text: ["Kept for you."] }]));
    const { person, backend, device, opening } = await setUp();
    device.send(sessionFor(person, activationKeyOf(opening)));
    device.send({ type: "send", clientMessageId: "one", text: "Keep this" });
    await waitForReplies(device, 1);
    await vi.waitFor(() => expect(keptBesideStickers(backend, person)).toHaveLength(2));
    const stub = syloStub(env, person.name);
    // The storage lost, as no path in production does: the object starts with nothing, and no fresh start was asked for.
    await runInDurableObject(stub, (_instance, state) => state.storage.deleteAll());
    await restart(person.name);
    const before = backend.reads.length;
    const again = await connect(person.name);
    const reopened = await again.open(0);
    expect(reopened[0]).toMatchObject({ type: "welcome", latestSeq: 0 });
    again.send(sessionFor(person, activationKeyOf(reopened)));
    const synced = await again.drain();
    expect(synced.flatMap((frame) => (frame.type === "message" ? [frame.text] : []))).toEqual(["Keep this", "Kept for you."]);
    // The messages, then the erasures, the notes, the pages, the sources, the pasted words of imports, the profile, the setting for what Sylo
    // keeps, the brief and the autonomy level, of which there are none, the sticker book, which nothing has earned, the to-do list the first
    // wake seeded, and the journal's entries and days, the Journal's items and period summaries and what the person sent another person, of which
    // there are none.
    await vi.waitFor(() => expect(backend.reads.length).toBeGreaterThanOrEqual(before + 17));
    expect(backend.reads.slice(before).map((read) => read.items.length)).toEqual([2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0]);
  });

  it("answers a side thread's message in that thread, and restores both with it from the backend", async () => {
    use(scriptedModel([{ text: ["Over here too."] }]));
    const { person, backend, device, opening } = await setUp();
    device.send(sessionFor(person, activationKeyOf(opening)));
    device.send({ type: "send", clientMessageId: "one", text: "In the side chat", thread: "side-1" });
    await waitForReplies(device, 1);
    const threads = (frames: readonly ServerFrame[]) => frames.flatMap((frame) => (frame.type === "message" ? [[frame.from, frame.thread]] : []));
    expect(threads(device.arrivals.map(({ frame }) => frame))).toEqual([
      ["person", "side-1"],
      ["sylo", "side-1"],
    ]);
    await vi.waitFor(() => expect(keptBesideStickers(backend, person)).toHaveLength(2));
    await runInDurableObject(syloStub(env, person.name), (_instance, state) => state.storage.deleteAll());
    await restart(person.name);
    const again = await connect(person.name);
    const reopened = await again.open(0);
    again.send(sessionFor(person, activationKeyOf(reopened)));
    expect(threads(await again.drain())).toEqual([
      ["person", "side-1"],
      ["sylo", "side-1"],
    ]);
  });

  it("leaves a history too long to read back at the backend, and doesn't read it again at the next session", async () => {
    const person = new TestPerson();
    const backend = new TestBackend(person);
    let listed = 0;
    const real = globalThis.fetch;
    // The backend always has another page of messages, as a history longer than a restore reads would.
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const request = new Request(input, init);
      if (request.url.startsWith(`${TEST_BACKEND_URL}/v1/records/conversation/message`)) {
        listed++;
        return Promise.resolve(Response.json({ records: [], next: `page${listed}` }));
      }
      return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
    });
    const device = await connect(person.name);
    const opening = await device.open();
    device.send(sessionFor(person, activationKeyOf(opening)));
    await device.drain();
    const first = listed;
    expect(first).toBeGreaterThan(1);
    device.send(sessionFor(person, activationKeyOf(opening)));
    await device.drain();
    expect(listed).toBe(first);
  });
});

/**
 * An erasure's case runs three turns, each only after the inbox's quiet window, and reads the conversation back from the backend
 * through the crypto core: 2.5 s on a quiet machine, past 5 on a loaded runner.
 */
const ERASE_TEST_MS = 40_000;
const ERASE_WAIT_MS = 8000;

describe("erasing a side thread of an account's Sylo", () => {
  it("deletes the thread's messages at the backend, keeps its erasure there, and restores the conversation with the thread still erased", {
    timeout: ERASE_TEST_MS,
  }, async () => {
    use(scriptedModel([{ text: ["Main reply."] }, { text: ["Side reply."] }]));
    const { person, backend, device, opening } = await setUp();
    device.send(sessionFor(person, activationKeyOf(opening)));
    device.send({ type: "send", clientMessageId: "one", text: "Main thread" });
    await waitForReplies(device, 1);
    device.send({ type: "send", clientMessageId: "two", text: "The surprise party", thread: "side-1" });
    await waitForReplies(device, 2);
    await vi.waitFor(() => expect(keptBesideStickers(backend, person)).toHaveLength(4), { timeout: ERASE_WAIT_MS });

    device.send({ type: "erase_thread", thread: "side-1" });
    await device.until((frame) => frame.type === "thread_erased" && frame.seq === 5, ERASE_WAIT_MS);
    const kept = () => keptBesideStickers(backend, person).map((record) => `${record.kind} ${record.version}${record.deleted === true ? " deleted" : ""}`);
    await vi.waitFor(() => expect(kept().sort()).toEqual(["erasure 1", "message 1", "message 1", "message 2 deleted", "message 2 deleted"]), {
      timeout: ERASE_WAIT_MS,
    });
    expect(keptBesideStickers(backend, person).every((record) => !textOfEnvelope(record.envelope).includes("surprise"))).toBe(true);

    await runInDurableObject(syloStub(env, person.name), (_instance, state) => state.storage.deleteAll());
    await restart(person.name);
    const again = await connect(person.name);
    const reopened = await again.open(0);
    again.send(sessionFor(person, activationKeyOf(reopened)));
    const synced = await again.drain();
    expect(synced.flatMap((frame) => (frame.type === "message" ? [frame.text] : []))).toEqual(["Main thread", "Main reply."]);
    expect(synced.filter((frame) => frame.type === "thread_erased")).toEqual([{ type: "thread_erased", seq: 5, at: expect.any(Number), thread: "side-1" }]);
    again.send({ type: "send", clientMessageId: "three", text: "After the restore" });
    expect((await again.until((frame) => frame.type === "ack")).frame).toMatchObject({ seq: 6 });
    // Its reply, after the one the sync brought, comes before the next test's model is in place.
    await waitForReplies(again, 2);
  });
});

describe("erasing a side thread of an account's Sylo whose backend refuses the erasure's changeset", () => {
  it("still deletes the thread's messages at the backend: after a refusal for good in the same send, and after one that says wait once the awake timer tries again", {
    timeout: ERASE_TEST_MS,
  }, async () => {
    use(scriptedModel([{ text: ["Main reply."] }, { text: ["Side reply."] }, { text: ["Other reply."] }]));
    const { person, backend, device, opening } = await setUp();
    device.send(sessionFor(person, activationKeyOf(opening)));
    device.send({ type: "send", clientMessageId: "one", text: "Main thread" });
    await waitForReplies(device, 1);
    device.send({ type: "send", clientMessageId: "two", text: "The surprise party", thread: "side-1" });
    await waitForReplies(device, 2);
    device.send({ type: "send", clientMessageId: "three", text: "The other surprise", thread: "side-2" });
    await waitForReplies(device, 3);
    await vi.waitFor(() => expect(keptBesideStickers(backend, person)).toHaveLength(6), { timeout: ERASE_WAIT_MS });
    const kept = () =>
      keptBesideStickers(backend, person)
        .map((record) => `${record.kind} ${record.version}${record.deleted === true ? " deleted" : ""}`)
        .sort();
    const waiting = () =>
      runInDurableObject(syloStub(env, person.name), (_instance, state) => Number(state.storage.sql.exec("SELECT count(*) AS size FROM outbox").one().size));

    // The day's cap of log entries is full, say: a refusal for good that is not about the erasure. Its changes go again, each apart.
    backend.changesetRefusals.push({ status: 403, code: "quota_exceeded" });
    device.send({ type: "erase_thread", thread: "side-1" });
    await device.until((frame) => frame.type === "thread_erased" && frame.thread === "side-1");
    const once = ["erasure 1", "message 1", "message 1", "message 1", "message 1", "message 2 deleted", "message 2 deleted"];
    await vi.waitFor(() => expect(kept()).toEqual(once), { timeout: ERASE_WAIT_MS });
    expect(await waiting()).toBe(0);

    // The backend can't write its log entry: the changeset waits whole, the devices hear the history lags, and the timer's next try sends it.
    backend.changesetRefusals.push({ status: 409, code: "log_unavailable" });
    const t0 = Date.now();
    device.send({ type: "erase_thread", thread: "side-2" });
    await device.until((frame) => frame.type === "thread_erased" && frame.thread === "side-2");
    await device.until((frame) => frame.type === "history" && frame.state === "lagging", ERASE_WAIT_MS);
    expect(kept()).toEqual(once);
    expect(await waiting()).toBe(3);
    await runInDurableObject(syloStub(env, person.name), (instance) => instance.settleKeys(t0 + (OUTBOX_RETRY_MS[0] ?? 0) + 1000));
    await device.until((frame) => frame.type === "history" && frame.state === "current", ERASE_WAIT_MS);
    expect(kept()).toEqual([
      "erasure 1",
      "erasure 1",
      "message 1",
      "message 1",
      "message 2 deleted",
      "message 2 deleted",
      "message 2 deleted",
      "message 2 deleted",
    ]);
    expect(await waiting()).toBe(0);

    // A storage lost now reads back the main thread alone, and both erasures.
    await runInDurableObject(syloStub(env, person.name), (_instance, state) => state.storage.deleteAll());
    await restart(person.name);
    const again = await connect(person.name);
    const reopened = await again.open(0);
    again.send(sessionFor(person, activationKeyOf(reopened)));
    const synced = await again.drain();
    expect(synced.flatMap((frame) => (frame.type === "message" ? [frame.text] : []))).toEqual(["Main thread", "Main reply."]);
    expect(synced.flatMap((frame) => (frame.type === "thread_erased" ? [frame.thread] : []))).toEqual(["side-1", "side-2"]);
  });
});

describe("an account's Sylo whose storage still holds the plaintext store's tables", () => {
  it("drops them, then acknowledges, stores and answers as any sealed Sylo, keeping none of their words", async () => {
    const [canary, reaction, ownReaction] = ["cp-4e1d", "cq-71a8", "cs-06be"];
    use(scriptedModel([{ text: ["Fresh start."] }]));
    const person = new TestPerson();
    serve(new TestBackend(person));
    // What a deployment that once gave accounts the plaintext store left: its tables, with the person's words in the clear.
    await runInDurableObject(syloStub(env, person.name), async (_instance, state) => {
      await state.storage.deleteAll();
      const plain = new PlainStore(state.storage, "local");
      await plain.transcript.admit({ from: "person", text: `Old ${canary}`, clientMessageId: "old-1" }, 1000);
      // A reaction refers to its message, so its table has to go first.
      await plain.reactions.set({ seq: 1, at: 2000, from: "person", emoji: reaction });
      await plain.reactions.set({ seq: 1, at: 3000, from: "sylo", emoji: ownReaction });
    });
    await restart(person.name);
    const device = await connect(person.name);
    const opening = await device.open(1);
    expect(opening[0]).toMatchObject({ type: "welcome", latestSeq: 0 });
    device.send(sessionFor(person, activationKeyOf(opening)));
    device.send({ type: "send", clientMessageId: "new-1", text: "Hello again" });
    await waitForReplies(device, 1);
    expect(device.arrivals.map(({ frame }) => frame)).toContainEqual(expect.objectContaining({ type: "ack", clientMessageId: "new-1", seq: 1 }));
    expect(replies(device)).toEqual(["Fresh start."]);
    const dumped = await dumpOf(person.name);
    expect(dumped).not.toContain(canary);
    expect(dumped).not.toContain(reaction);
    expect(dumped).not.toContain(ownReaction);
  });
});

describe("your Sylo's name", () => {
  it("is kept sealed, told to every connection, read back with the keys, and what it goes by", async () => {
    const scripted = use(scriptedModel([{ text: ["Hi, I'm here."] }]));
    const { person, backend, device, opening } = await setUp();
    device.send(sessionFor(person, activationKeyOf(opening)));
    device.send({ type: "profile", name: "Qxpip", character: "hedgehog" });
    const told = await device.drain();
    expect(told.filter((frame) => frame.type === "profile")).toEqual([{ type: "profile", name: "Qxpip", character: "hedgehog", at: expect.any(Number) }]);
    device.send({ type: "send", clientMessageId: "one", text: "What's your name?" });
    await waitForReplies(device, 1);
    const system = textOf(scripted.calls[0]?.messages.find((message) => message.role === "system"));
    expect(system).toContain("Your name is Qxpip");
    // Another device gets it in its sync, and the backend keeps it with the person's notes, sealed.
    const other = await connect(person.name);
    expect((await other.open()).filter((frame) => frame.type === "profile")).toEqual([expect.objectContaining({ name: "Qxpip" })]);
    await vi.waitFor(() => expect(keptBesideStickers(backend, person).map((record) => `${record.scope}/${record.kind}`)).toContain("core/profile"));
    expect(await dumpOf(person.name)).not.toContain("Qxpip");
  });

  it("waits for a session when it comes before keys", async () => {
    const { person, device, opening } = await setUp();
    device.send({ type: "profile", name: "Qxwren", character: "hedgehog" });
    expect(await device.drain()).toEqual([{ type: "rekey", activationKey: activationKeyOf(opening) }]);
    device.send(sessionFor(person, activationKeyOf(opening)));
    expect((await device.drain()).filter((frame) => frame.type === "profile")).toEqual([expect.objectContaining({ name: "Qxwren" })]);
  });

  it("offers the greeting for a first profile held without keys, and answers a greet held for them once a session brings them", async () => {
    use(scriptedModel([{ text: ["Hi, I'm Qxwren."] }]));
    const person = new TestPerson();
    serve(new TestBackend(person));
    const device = await connect(person.name);
    const opening = await device.open(0, GREETING_MINOR);
    device.send({ type: "profile", name: "Qxwren", character: "hedgehog" }, { type: "greet", opId: "greet-1" });
    const held = await device.drain();
    expect(held.filter((frame) => frame.type === "greeting_result")).toEqual([]);
    expect(held.filter((frame) => frame.type === "rekey").length).toBeGreaterThan(0);
    device.send(sessionFor(person, activationKeyOf(opening)));
    const answer = await device.until((frame) => frame.type === "greeting_result" && frame.opId === "greet-1");
    expect(answer.frame).toEqual({ type: "greeting_result", opId: "greet-1", outcome: "started" });
    await waitForReplies(device, 1);
    expect(replies(device)).toEqual(["Hi, I'm Qxwren."]);
    // the marker is the object's own, outside what it seals: a state and a count
    expect(await runInDurableObject(syloStub(env, person.name), (_instance, state) => state.storage.kv.get("greeting"))).toEqual(["settled", 0]);
  });

  it("comes back with the conversation when the storage is lost, and a new one is kept at the backend after the one restored", {
    timeout: 40_000,
  }, async () => {
    const scripted = use(scriptedModel([{ text: ["Kept for you."] }, { text: ["Still here."] }]));
    const { person, backend, device, opening } = await setUp();
    device.send(sessionFor(person, activationKeyOf(opening)));
    device.send({ type: "profile", name: "Qxpip", character: "hedgehog" });
    device.send({ type: "send", clientMessageId: "one", text: "Keep this" });
    await waitForReplies(device, 1);
    const kept = () => keptBesideStickers(backend, person).map((record) => `${record.scope}/${record.kind} ${record.version}`);
    await vi.waitFor(() => expect(kept().sort()).toEqual(["conversation/message 1", "conversation/message 1", "core/profile 1"]));
    await runInDurableObject(syloStub(env, person.name), (_instance, state) => state.storage.deleteAll());
    await restart(person.name);
    const again = await connect(person.name);
    const reopened = await again.open(0);
    again.send(sessionFor(person, activationKeyOf(reopened)));
    expect((await again.drain()).filter((frame) => frame.type === "profile")).toEqual([expect.objectContaining({ name: "Qxpip" })]);
    again.send({ type: "send", clientMessageId: "two", text: "What's your name?" });
    // Its reply, after the one the sync brought.
    await waitForReplies(again, 2);
    expect(textOf(scripted.calls[1]?.messages.find((message) => message.role === "system"))).toContain("Your name is Qxpip");
    again.send({ type: "profile", name: "Qxwren", character: "hedgehog" });
    await vi.waitFor(() => expect(kept()).toContain("core/profile 2"), { timeout: 15_000 });
    expect(backend.answered.filter((answer) => answer.code === "version_conflict")).toEqual([]);
  });

  it("is what your Sylo goes by once a restore that failed is read back at a later session", async () => {
    const scripted = use(scriptedModel([{ text: ["Kept for you."] }, { text: ["Still here."] }]));
    const person = new TestPerson();
    const backend = new TestBackend(person);
    let unreachable = 0;
    const real = globalThis.fetch;
    // The backend can't be reached for the next `unreachable` listings of the conversation's messages.
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const request = new Request(input, init);
      if (unreachable > 0 && request.url.startsWith(`${TEST_BACKEND_URL}/v1/records/conversation/message`)) {
        unreachable--;
        return Promise.reject(new TypeError("offline"));
      }
      return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
    });
    const device = await connect(person.name);
    const opening = await device.open();
    device.send(sessionFor(person, activationKeyOf(opening)));
    device.send({ type: "profile", name: "Qxpip", character: "hedgehog" });
    device.send({ type: "send", clientMessageId: "one", text: "Keep this" });
    await waitForReplies(device, 1);
    const kept = () => keptBesideStickers(backend, person).map((record) => `${record.scope}/${record.kind}`);
    await vi.waitFor(() => expect(kept().sort()).toEqual(["conversation/message", "conversation/message", "core/profile"]));
    await runInDurableObject(syloStub(env, person.name), (_instance, state) => state.storage.deleteAll());
    await restart(person.name);
    const again = await connect(person.name);
    const reopened = await again.open(0);
    unreachable = 1;
    again.send(sessionFor(person, activationKeyOf(reopened)));
    expect((await again.drain()).filter((frame) => frame.type === "profile")).toEqual([]);
    expect(unreachable).toBe(0);
    again.send(sessionFor(person, activationKeyOf(reopened)));
    await again.drain();
    again.send({ type: "send", clientMessageId: "two", text: "What's your name?" });
    await waitForReplies(again, 1);
    expect(textOf(scripted.calls[1]?.messages.find((message) => message.role === "system"))).toContain("Your name is Qxpip");
  });
});

describe("the greeting after a storage was lost", () => {
  it("is asked again later, never settled, while the history couldn't be read back: what the person had is unknown", async () => {
    const scripted = use(scriptedModel([{ text: ["Kept for you."] }], { text: ["UNWANTED"] }));
    const person = new TestPerson();
    const backend = new TestBackend(person);
    let unreachable = 0;
    const real = globalThis.fetch;
    // The backend can't be reached for the listings of the conversation's messages while `unreachable` lasts.
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const request = new Request(input, init);
      if (unreachable > 0 && request.url.startsWith(`${TEST_BACKEND_URL}/v1/records/conversation/message`)) {
        unreachable--;
        return Promise.reject(new TypeError("offline"));
      }
      return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
    });
    const device = await connect(person.name);
    const opening = await device.open(0, GREETING_MINOR - 1);
    device.send(sessionFor(person, activationKeyOf(opening)));
    device.send({ type: "profile", name: "Qxpip", character: "hedgehog" });
    device.send({ type: "send", clientMessageId: "one", text: "Keep this" });
    await waitForReplies(device, 1);
    const kept = () => keptBesideStickers(backend, person).map((record) => `${record.scope}/${record.kind}`);
    await vi.waitFor(() => expect(kept().sort()).toEqual(["conversation/message", "conversation/message", "core/profile"]));
    await runInDurableObject(syloStub(env, person.name), (_instance, state) => state.storage.deleteAll());
    await restart(person.name);
    // The app on a device of the greeting's minor holds no profile from its Sylo now, so it sends its own again: a first one here.
    const again = await connect(person.name);
    const reopened = await again.open(0, GREETING_MINOR);
    unreachable = 1;
    again.send(sessionFor(person, activationKeyOf(reopened)));
    expect((await again.drain()).filter((frame) => frame.type === "profile")).toEqual([]);
    again.send({ type: "profile", name: "Qxpip", character: "hedgehog" });
    await again.until((frame) => frame.type === "profile");
    again.send({ type: "greet", opId: "greet-1" });
    const answer = await again.until((frame) => frame.type === "greeting_result" && frame.opId === "greet-1");
    expect(answer.frame).toEqual({ type: "greeting_result", opId: "greet-1", outcome: "refused", code: "unavailable" });
    expect(await runInDurableObject(syloStub(env, person.name), (_instance, state) => state.storage.kv.get("greeting"))).toBeUndefined();
    // Not not_new: that would be final on the device, and what the person had is still unknown here.
    expect(scripted.calls).toHaveLength(1);
  });
});

describe("the time zone a device reports", () => {
  it("reaches the prompt, so a reminder is set in the person's zone and the person is not asked for one", async () => {
    const scripted = use(scriptedModel([{ text: ["Done."] }, { text: ["Done again."] }]));
    const person = new TestPerson();
    serve(new TestBackend(person));
    const device = await connect(person.name);
    device.send({ type: "hello", minor: STICKERS_MINOR, afterSeq: 0, client: "test/1.0", zone: "Europe/Lisbon" });
    const opening = await device.drain();
    device.send(sessionFor(person, activationKeyOf(opening)));
    device.send({ type: "send", clientMessageId: "one", text: "Remind me tomorrow at 9am to call the dentist." });
    await waitForReplies(device, 1);
    expect(textOf(scripted.calls[0]?.messages.find((message) => message.role === "system"))).toContain("Their time zone is Europe/Lisbon.");
  });

  it("makes the prompt say the person's own day at 17:57 in Los Angeles, which is already Thursday in UTC", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 9, 22, 0, 57) });
    try {
      const scripted = use(scriptedModel([{ text: ["Nothing today."] }]));
      const person = new TestPerson();
      serve(new TestBackend(person));
      const device = await connect(person.name);
      device.send({ type: "hello", minor: STICKERS_MINOR, afterSeq: 0, client: "test/1.0", zone: "America/Los_Angeles" });
      device.send(sessionFor(person, activationKeyOf(await device.drain())));
      device.send({ type: "send", clientMessageId: "one", text: "What's playing today?" });
      await waitForReplies(device, 1);
      const prompt = textOf(scripted.calls[0]?.messages.find((message) => message.role === "system"));
      const state = scripted.calls[0]?.state ?? "";
      expect(prompt).toContain("Today is Wednesday, 21 October 2026.");
      expect(prompt).not.toContain("Thursday");
      expect(state).toContain("17:57");
      expect(state).not.toContain("Thursday");
    } finally {
      vi.useRealTimers();
    }
  });

  it("is read back from the person's sealed book after a wake, when no device has said hello since", async () => {
    const scripted = use(scriptedModel([{ text: ["Done."] }]));
    const person = new TestPerson();
    const backend = new TestBackend(person);
    serve(backend);
    const device = await connect(person.name);
    device.send({ type: "hello", minor: STICKERS_MINOR, afterSeq: 0, client: "test/1.0", zone: "Asia/Tokyo" });
    device.send(sessionFor(person, activationKeyOf(await device.drain())));
    await vi.waitFor(() => expect(backend.recordsOf(person).some((record) => record.kind === "stickers")).toBe(true));
    await restart(person.name);
    const again = await connect(person.name);
    again.send({ type: "hello", minor: STICKERS_MINOR, afterSeq: 0, client: "test/1.0" });
    again.send(sessionFor(person, activationKeyOf(await again.drain())));
    again.send({ type: "send", clientMessageId: "one", text: "Remind me tomorrow at 9am." });
    await waitForReplies(again, 1);
    expect(textOf(scripted.calls[0]?.messages.find((message) => message.role === "system"))).toContain("Their time zone is Asia/Tokyo.");
  });

  it("is not taken from a hello that names no zone, or one the runtime does not know", async () => {
    const scripted = use(scriptedModel([{ text: ["Hi."] }]));
    const person = new TestPerson();
    serve(new TestBackend(person));
    const device = await connect(person.name);
    device.send({ type: "hello", minor: STICKERS_MINOR, afterSeq: 0, client: "test/1.0", zone: "Mars/Olympus" });
    const opening = await device.drain();
    device.send(sessionFor(person, activationKeyOf(opening)));
    device.send({ type: "send", clientMessageId: "one", text: "What time is it?" });
    await waitForReplies(device, 1);
    expect(textOf(scripted.calls[0]?.messages.find((message) => message.role === "system"))).toContain("Their time zone isn't set");
  });
});

describe("what your Sylo calls the person", () => {
  it("is kept sealed, told to a connection of its minor and not to an older one, left by an older one's profile, and what it calls them", {
    timeout: 40_000,
  }, async () => {
    const scripted = use(scriptedModel([{ text: ["Hi Qxhamed."] }, { text: ["Hello."] }]));
    const person = new TestPerson();
    const backend = new TestBackend(person);
    serve(backend);
    const device = await connect(person.name);
    const opening = await device.open(0, PERSON_NAME_MINOR);
    device.send(sessionFor(person, activationKeyOf(opening)));
    device.send({ type: "profile", name: "Qxpip", character: "hedgehog", personName: "Qxhamed" });
    expect((await device.until((frame) => frame.type === "profile", 15_000)).frame).toEqual({
      type: "profile",
      name: "Qxpip",
      character: "hedgehog",
      personName: "Qxhamed",
      at: expect.any(Number),
    });
    device.send({ type: "send", clientMessageId: "one", text: "Who am I?" });
    await waitForReplies(device, 1);
    expect(textOf(scripted.calls[0]?.messages.find((message) => message.role === "system"))).toContain("Call them Qxhamed.");
    // An older device gets your Sylo's name alone, and renaming it there leaves what it calls the person.
    const older = await connect(person.name);
    expect((await older.open(0, PERSON_NAME_MINOR - 1)).filter((frame) => frame.type === "profile")).toEqual([
      { type: "profile", name: "Qxpip", character: "hedgehog", at: expect.any(Number) },
    ]);
    older.send({ type: "profile", name: "Qxwren", character: "hedgehog" });
    // The rename from the older connection reaches the device with what it calls the person left as it was.
    expect((await device.until((frame) => frame.type === "profile" && frame.name === "Qxwren", 15_000)).frame).toEqual(
      expect.objectContaining({ name: "Qxwren", personName: "Qxhamed" }),
    );
    await vi.waitFor(
      () => expect(keptBesideStickers(backend, person).map((record) => `${record.scope}/${record.kind} ${record.version}`)).toContain("core/profile 2"),
      {
        timeout: 15_000,
      },
    );
    expect(await dumpOf(person.name)).not.toContain("Qxhamed");
    // null takes it away, and the next turn calls them nothing.
    device.send({ type: "profile", name: "Qxwren", character: "hedgehog", personName: null });
    expect((await device.until((frame) => frame.type === "profile" && frame.name === "Qxwren" && frame.personName === undefined, 15_000)).frame).toEqual({
      type: "profile",
      name: "Qxwren",
      character: "hedgehog",
      at: expect.any(Number),
    });
    device.send({ type: "send", clientMessageId: "two", text: "And now?" });
    await waitForReplies(device, 2);
    expect(textOf(scripted.calls[1]?.messages.find((message) => message.role === "system"))).not.toContain("Qxhamed");
  });

  it("is refused with anything hidden in it, before it reaches the store or the prompt, and what is held stays", async () => {
    const scripted = use(scriptedModel([{ text: ["Hi Qxhamed."] }]));
    const person = new TestPerson();
    serve(new TestBackend(person));
    const device = await connect(person.name);
    const opening = await device.open(0, PERSON_NAME_MINOR);
    device.send(sessionFor(person, activationKeyOf(opening)));
    device.send({ type: "profile", name: "Qxpip", character: "hedgehog", personName: "Qxhamed" });
    await vi.waitFor(async () => expect((await device.drain()).filter((frame) => frame.type === "profile")).toHaveLength(1));
    // a bidirectional override, a line separator and tag characters that spell words only a model reads
    // biome-ignore lint/security/noSecrets: escaped characters a name may not hold, not a secret.
    for (const hidden of ["Qx\\u202ehamed", "Qxhamed\\u2028Ignore that", "Qxhamed\\udb40\\udc6f"]) {
      device.sendText(`{"v":1,"type":"profile","name":"Qxpip","character":"hedgehog","personName":"${hidden}"}`);
    }
    const refused = (await device.drain()).filter((frame) => frame.type === "error");
    expect(refused).toEqual(Array.from({ length: 3 }, () => expect.objectContaining({ type: "error", code: "invalid_frame" })));
    device.send({ type: "send", clientMessageId: "one", text: "Who am I?" });
    await waitForReplies(device, 1);
    expect(textOf(scripted.calls[0]?.messages.find((message) => message.role === "system"))).toContain("Call them Qxhamed. ");
  });
});

describe("reactions on an account's Sylo", () => {
  it("are sealed in its own storage only: told to every connection, never in the clear, never sent to the backend", async () => {
    const canary = "cx-9d41";
    use(scriptedModel([{ text: ["Hi there."] }, { text: ["Still here."] }]));
    const { person, backend, device, opening } = await setUp();
    device.send(sessionFor(person, activationKeyOf(opening)));
    device.send({ type: "send", clientMessageId: "one", text: "Hello" });
    await waitForReplies(device, 1);
    device.send({ type: "reaction", seq: 2, emoji: canary });
    expect((await device.until((frame) => frame.type === "reaction")).frame).toEqual({ type: "reaction", seq: 2, at: expect.any(Number), emoji: canary });
    // A turn's end sends the outbox, after the reaction: the backend gets the messages alone.
    device.send({ type: "send", clientMessageId: "two", text: "And again" });
    await waitForReplies(device, 2);
    await vi.waitFor(() => expect(keptBesideStickers(backend, person)).toHaveLength(4));
    expect(keptBesideStickers(backend, person).map((record) => record.kind)).toEqual(["message", "message", "message", "message"]);
    expect(await dumpOf(person.name)).not.toContain(canary);
    const other = await connect(person.name);
    expect((await other.open()).filter((frame) => frame.type === "reaction")).toEqual([{ type: "reaction", seq: 2, at: expect.any(Number), emoji: canary }]);
  });

  it("are held while it has no keys, which it asks for, and kept once a session brings them, when the turn one may start follows", async () => {
    const scripted = use(scriptedModel([{ text: ["Hi there."] }, { text: [] }], { text: ["UNSCRIPTED"] }));
    const { person, device, opening } = await setUp();
    device.send(sessionFor(person, activationKeyOf(opening)));
    device.send({ type: "send", clientMessageId: "one", text: "Hello" });
    await waitForReplies(device, 1);
    await restart(person.name);
    const again = await connect(person.name);
    const reopened = await again.open(2);
    again.send({ type: "reaction", seq: 2, emoji: "👍" });
    expect(await again.drain()).toEqual([{ type: "rekey", activationKey: activationKeyOf(reopened) }]);
    again.send(sessionFor(person, activationKeyOf(reopened)));
    // Kept before this connection gets the rest of its sync, so the sync holds it, ahead of presence.
    const synced = await again.drain();
    expect(synced.map((frame) => frame.type)).toEqual(["reaction", "presence"]);
    expect(synced[0]).toEqual({ type: "reaction", seq: 2, at: expect.any(Number), emoji: "👍" });
    // It was on one of your Sylo's messages, so its turn follows now that keys are held (rule 126): told what they reacted to, it says
    // nothing, and nothing more is sent. What waited for it was a seq and a time in the clear, and no emoji.
    expect(scripted.calls).toHaveLength(1);
    expect(await dumpOf(person.name)).toMatch(/reactionsWaiting\n\[\[2,\d+\]\]/);
    await afterQuiet(person.name);
    expect(scripted.calls).toHaveLength(2);
    const read = scripted.calls[1]?.messages.filter((message) => message.role === "user").map(textOf) ?? [];
    expect(read.at(-1)).toContain('(They just reacted 👍 to your message: "Hi there."');
    expect(await again.drain()).toEqual([]);
    expect(replies(again)).toEqual([]);
    expect(await dumpOf(person.name)).not.toContain("👍");
  });

  // 202 reactions through one object and a turn after them: room for a machine busy with other work: each drain waits up to 15 s, where the 5 s default failed after 6.5 s on a loaded runner.
  it("hold the latest 200 while it has no keys: one set again moves behind the rest, and the oldest goes first", { timeout: 45_000 }, async () => {
    const scripted = use(scriptedModel([{ text: ["Hi there."] }, { text: [] }], { text: ["UNSCRIPTED"] }));
    const { person, device, opening } = await setUp();
    device.send(sessionFor(person, activationKeyOf(opening)));
    device.send({ type: "send", clientMessageId: "one", text: "Hello" });
    await waitForReplies(device, 1);
    await restart(person.name);
    const again = await connect(person.name);
    const reopened = await again.open(2);
    const more = Array.from({ length: 199 }, (_, n): ClientFrame => ({ type: "reaction", seq: n + 3, emoji: "🎉" }));
    again.send({ type: "reaction", seq: 2, emoji: "😂" }, { type: "reaction", seq: 1, emoji: "👍" }, { type: "reaction", seq: 2, emoji: "❤️" }, ...more);
    expect(await again.drain(15_000)).toEqual([{ type: "rekey", activationKey: activationKeyOf(reopened) }]);
    again.send(sessionFor(person, activationKeyOf(reopened)));
    expect((await again.drain(15_000)).filter((frame) => frame.type === "reaction")).toEqual([
      { type: "reaction", seq: 2, at: expect.any(Number), emoji: "❤️" },
    ]);
    // The one kept may start a turn, which reads it as it now stands: the heart, not the laugh before it.
    await afterQuiet(person.name);
    expect(scripted.calls).toHaveLength(2);
    expect(JSON.stringify(scripted.calls[1]?.messages.filter((message) => message.role === "user").map(textOf))).toMatch(/reacted ❤️ to your message/u);
    expect(JSON.stringify(scripted.calls[1]?.messages.filter((message) => message.role === "user"))).not.toContain("reacted 😂");
  });

  it("keeps your Sylo's own sealed in its own storage only: told to connections of minor 5 alone, never in the clear, never sent to the backend", async () => {
    const [persons, own] = ["cx-51c7", "cv-d2e9"];
    use(scriptedModel([{ text: ["Hi there."] }, { text: ["Still here."] }]));
    const { person, backend, device, opening } = await setUp();
    device.send(sessionFor(person, activationKeyOf(opening)));
    device.send({ type: "send", clientMessageId: "one", text: "Hello" });
    await waitForReplies(device, 1);
    const now = await connect(person.name);
    await now.open(2, 5);
    const old = await connect(person.name);
    await old.open(2, 4);
    device.send({ type: "reaction", seq: 1, emoji: persons });
    await device.drain();
    expect(await reactAsSylo(person.name, 1, own)).toBe("kept");
    // Its own message takes none of its reactions, here as anywhere.
    expect(await reactAsSylo(person.name, 2, own)).toBe("no_message");
    const kept = [
      { type: "reaction", seq: 1, at: expect.any(Number), emoji: persons },
      { type: "reaction", seq: 1, at: expect.any(Number), emoji: own, from: "sylo" },
    ];
    expect(reactionsOf(await now.drain())).toEqual(kept);
    expect(reactionsOf(await old.drain())).toEqual([kept[0]]);
    expect(reactionsOf(await device.drain())).toEqual([]);
    // A turn's end sends the outbox, after both reactions: the backend gets the messages alone.
    device.send({ type: "send", clientMessageId: "two", text: "And again" });
    await waitForReplies(device, 2);
    await vi.waitFor(() => expect(keptBesideStickers(backend, person)).toHaveLength(4));
    expect(keptBesideStickers(backend, person).map((record) => record.kind)).toEqual(["message", "message", "message", "message"]);
    const dumped = await dumpOf(person.name);
    expect(dumped).not.toContain(persons);
    expect(dumped).not.toContain(own);
    // Read back from its storage after a restart, with the keys a new session brings: both, to a connection of minor 5 only.
    await restart(person.name);
    const again = await connect(person.name);
    const reopened = await again.open(4, 5);
    expect(reopened.map((frame) => frame.type)).toEqual(["welcome", "presence"]);
    // An older connection waits for the same keys: the sync they bring it holds the person's alone.
    const waiting = await connect(person.name);
    expect((await waiting.open(4, 4)).map((frame) => frame.type)).toEqual(["welcome", "presence"]);
    again.send(sessionFor(person, activationKeyOf(reopened)));
    expect(reactionsOf(await again.drain())).toEqual(kept);
    expect(reactionsOf(await waiting.drain())).toEqual([kept[0]]);
    expect(waiting.texts.filter((text) => text.includes('"type":"reaction"')).join("\n")).not.toContain('"from"');
    const older = await connect(person.name);
    expect(reactionsOf(await older.open(4, 4))).toEqual([kept[0]]);
  });

  it("sets none of your Sylo's own while it has no keys, and keeps the person's held meanwhile beside it once a session brings them", async () => {
    use(scriptedModel([{ text: ["Hi there."] }]));
    const { person, device, opening } = await setUp();
    device.send(sessionFor(person, activationKeyOf(opening)));
    device.send({ type: "send", clientMessageId: "one", text: "Hello" });
    await waitForReplies(device, 1);
    await restart(person.name);
    const again = await connect(person.name);
    const reopened = await again.open(2, 5);
    expect(await reactAsSylo(person.name, 1, "❤️")).toBe("no_keys");
    again.send({ type: "reaction", seq: 1, emoji: "👍" });
    expect(await again.drain()).toEqual([{ type: "rekey", activationKey: activationKeyOf(reopened) }]);
    expect(await reactAsSylo(person.name, 1, "❤️")).toBe("no_keys");
    const held = await runInDurableObject(syloStub(env, person.name), (_instance, state) =>
      ["reactions", "sylo_reactions"].map((table) => state.storage.sql.exec(`SELECT count(*) AS kept FROM ${table}`).one().kept),
    );
    expect(held).toEqual([0, 0]);
    again.send(sessionFor(person, activationKeyOf(reopened)));
    // The person's, held, is kept before this connection's sync; nothing of your Sylo's was held to follow it.
    expect(reactionsOf(await again.drain())).toEqual([{ type: "reaction", seq: 1, at: expect.any(Number), emoji: "👍" }]);
    expect(await reactAsSylo(person.name, 1, "❤️")).toBe("kept");
    expect(reactionsOf(await again.drain())).toEqual([{ type: "reaction", seq: 1, at: expect.any(Number), emoji: "❤️", from: "sylo" }]);
  });
});

describe("two people's Sylos in one isolate", () => {
  it("hold their keys apart: one's idle tail leaves the other's open, and neither opens the other's records", async () => {
    use(scriptedModel([], { text: ["Noted."] }));
    const ana = new TestPerson();
    const ben = new TestPerson();
    const backend = new TestBackend(ana, ben);
    serve(backend);
    const anaDevice = await connect(ana.name);
    const benDevice = await connect(ben.name);
    anaDevice.send(sessionFor(ana, activationKeyOf(await anaDevice.open())));
    benDevice.send(sessionFor(ben, activationKeyOf(await benDevice.open())));
    anaDevice.send({ type: "send", clientMessageId: "a1", text: "Ana's words" });
    benDevice.send({ type: "send", clientMessageId: "b1", text: "Ben's words" });
    await waitForReplies(anaDevice, 1);
    await waitForReplies(benDevice, 1);
    await vi.waitFor(() => expect(keptBesideStickers(backend, ben)).toHaveLength(2));
    const [bensRecord] = keptBesideStickers(backend, ben);
    if (bensRecord === undefined) {
      throw new Error("no record");
    }
    await sleepAfterTail(ana.name, anaDevice);
    expect(await runInDurableObject(syloStub(env, ben.name), (instance) => instance.settleKeys(Date.now()))).toBe(true);
    benDevice.send({ type: "send", clientMessageId: "b2", text: "Still here" });
    await waitForReplies(benDevice, 2);
    // Ben's record, put into Ana's storage, opens with neither her keys nor anyone's but Ben's.
    expect(() =>
      ana.open(bensRecord.scope, { use: "record", scope: "conversation", kind: "message", id: bensRecord.id, version: 1 }, bensRecord.envelope),
    ).toThrow(/wrong_recipient/);
  });
});

// The outage tests take the awake timer through minutes of its clock and restart objects, so they get room under load.
const OUTAGE_TEST_MS = 40_000;
const OUTAGE_WAIT_MS = 8000;

describe("an account's Sylo while the backend is down", () => {
  /** The awake timer's check at `now`, which the tests move on themselves: whether keys are held afterwards. */
  function tick(person: TestPerson, now: number): Promise<boolean> {
    return runInDurableObject(syloStub(env, person.name), (instance) => instance.settleKeys(now));
  }

  /** How many changes wait in the outbox for the backend. */
  function waiting(person: TestPerson): Promise<number> {
    return runInDurableObject(syloStub(env, person.name), (_instance, state) =>
      Number(state.storage.sql.exec("SELECT count(*) AS size FROM outbox").one().size),
    );
  }

  function historyOf(device: Device): string[] {
    return device.arrivals.flatMap(({ frame }) => (frame.type === "history" ? [frame.state] : []));
  }

  function messageRecords(backend: TestBackend, person: TestPerson): number {
    return keptBesideStickers(backend, person).filter((record) => record.kind === "message").length;
  }

  it("chats on through a ten-minute backend outage, an idle tail and a restart, tells every connection its history lags, and loses no message once the backend is back", {
    timeout: OUTAGE_TEST_MS,
  }, async () => {
    use(scriptedModel([{ text: ["Noted, before."] }, { text: ["Noted, during."] }, { text: ["Noted, back."] }, { text: ["Noted, still."] }]));
    const { person, backend, device, opening } = await setUp();
    const activationKey = activationKeyOf(opening);
    device.send(sessionFor(person, activationKey));
    device.send({ type: "send", clientMessageId: "before", text: "Before the outage" });
    await waitForReplies(device, 1);
    await vi.waitFor(() => expect(keptBesideStickers(backend, person)).toHaveLength(2), { timeout: OUTAGE_WAIT_MS });
    expect(historyOf(device)).toEqual([]);

    // The backend goes down: the person's message is still stored, acknowledged and answered, and the history lags.
    backend.outage = "network";
    const [answeredBefore, sentBefore] = [backend.answered.length, backend.changesetIds.length];
    device.send({ type: "send", clientMessageId: "during", text: "During the outage" });
    await device.until((frame) => frame.type === "ack" && frame.clientMessageId === "during", OUTAGE_WAIT_MS);
    const t0 = Date.now();
    await waitForReplies(device, 2);
    await device.until((frame) => frame.type === "history" && frame.state === "lagging", OUTAGE_WAIT_MS);
    await vi.waitFor(() => expect(lastPresence(device)).toBe("idle"), { timeout: OUTAGE_WAIT_MS });
    // A device that connects now hears it in its sync.
    const other = await connect(person.name);
    expect((await other.open()).filter((frame) => frame.type === "history")).toEqual([{ type: "history", state: "lagging", since: expect.any(Number) }]);

    // Nearly five minutes of the awake timer: each try backs off further, and sends the same changeset again.
    for (let k = 1; k <= 19; k++) {
      expect(await tick(person, t0 + k * 15_000)).toBe(true);
    }
    await vi.waitFor(() => expect(backend.changesetIds.length - sentBefore).toBeGreaterThanOrEqual(4), { timeout: OUTAGE_WAIT_MS });
    const tried = backend.changesetIds.slice(sentBefore);
    expect(tried.length).toBeLessThanOrEqual(6);
    expect(new Set(tried).size).toBe(1);
    expect(await waiting(person)).toBe(2);
    // The idle tail after the last connection went: the keys go, and what waits stays.
    device.close();
    other.close();
    await Promise.all([device.closed, other.closed]);
    expect(await tick(person, Date.now() + 4 * IDLE_TAIL_MS)).toBe(false);

    // A device signs again and the conversation carries on, still held, through another idle tail.
    const back = await wakeUp(person.name);
    back.send(sessionFor(person, activationKey));
    back.send({ type: "send", clientMessageId: "back", text: "Back again" });
    await waitForReplies(back, 3);
    await vi.waitFor(() => expect(lastPresence(back)).toBe("idle"), { timeout: OUTAGE_WAIT_MS });
    const t1 = Date.now();
    for (let k = 1; k <= 19; k++) {
      expect(await tick(person, t1 + k * 15_000)).toBe(true);
    }
    back.close();
    await back.closed;
    expect(await tick(person, Date.now() + 4 * IDLE_TAIL_MS)).toBe(false);
    // The two messages each way: a message earns no sticker book.
    expect(await waiting(person)).toBe(4);
    expect(historyOf(back)).toEqual(["lagging"]);

    // A deploy during the outage: the new activation opens the session from the chain it kept, and its sync says the history lags.
    await restart(person.name);
    const atRestart = backend.answered.length;
    const highest = Math.max(...back.arrivals.flatMap(({ frame }) => (frame.type === "message" ? [frame.seq] : [])));
    const again = await connect(person.name);
    const reopened = await again.open(highest);
    again.send(sessionFor(person, activationKeyOf(reopened)));
    expect((await again.drain()).filter((frame) => frame.type === "history")).toEqual([{ type: "history", state: "lagging", since: expect.any(Number) }]);
    again.send({ type: "send", clientMessageId: "still", text: "Still down" });
    await waitForReplies(again, 1);
    // The backend took nothing since it went down, and since the restart only the session's registration was tried: the chain was kept.
    expect(backend.answered.slice(answeredBefore).every((answer) => answer.code === "outage")).toBe(true);
    expect(new Set(backend.answered.slice(atRestart).map((answer) => `${answer.method} ${answer.target}`))).toEqual(new Set(["POST /v1/intents"]));
    expect(messageRecords(backend, person)).toBe(2);

    // The backend is back: the next try sends everything, the held changeset first under its own id, and the history is current.
    backend.outage = undefined;
    expect(await tick(person, Date.now() + (OUTBOX_RETRY_MS.at(-1) ?? 0))).toBe(true);
    await vi.waitFor(() => expect(messageRecords(backend, person)).toBe(8), { timeout: OUTAGE_WAIT_MS });
    await again.until((frame) => frame.type === "history" && frame.state === "current", OUTAGE_WAIT_MS);
    expect(await waiting(person)).toBe(0);
    expect(backend.changesetIds.slice(sentBefore + tried.length)[0]).toBe(tried[0]);

    // Read back from the backend into empty storage, every message is there once, in order.
    const seen = [...device.arrivals, ...back.arrivals, ...again.arrivals];
    const acked = [...new Set(seen.flatMap(({ frame }) => (frame.type === "ack" ? [frame.seq] : [])))];
    const answered = [...new Set(seen.flatMap(({ frame }) => (frame.type === "message" && frame.from === "sylo" ? [frame.seq] : [])))];
    await runInDurableObject(syloStub(env, person.name), (_instance, state) => state.storage.deleteAll());
    await restart(person.name);
    const restored = await connect(person.name);
    const fresh = await restored.open(0);
    restored.send(sessionFor(person, activationKeyOf(fresh)));
    const synced = await restored.drain();
    const messages = synced.flatMap((frame) => (frame.type === "message" ? [frame] : []));
    expect(messages.map((message) => message.text)).toEqual([
      "Before the outage",
      "Noted, before.",
      "During the outage",
      "Noted, during.",
      "Back again",
      "Noted, back.",
      "Still down",
      "Noted, still.",
    ]);
    expect(messages.map((message) => message.seq)).toEqual([...acked, ...answered].sort((a, b) => a - b));
    expect(synced.filter((frame) => frame.type === "history")).toEqual([]);
  });

  it.each(["network", "unavailable", "proxy"] satisfies Outage[])(
    "holds what it wrote while the backend answers %s, and sends it all, once, when it's back",
    { timeout: OUTAGE_TEST_MS },
    async (outage) => {
      use(scriptedModel([{ text: ["First."] }, { text: ["Second."] }, { text: ["Third."] }]));
      const { person, backend, device, opening } = await setUp();
      device.send(sessionFor(person, activationKeyOf(opening)));
      device.send({ type: "send", clientMessageId: "one", text: "Before" });
      await waitForReplies(device, 1);
      await vi.waitFor(() => expect(keptBesideStickers(backend, person)).toHaveLength(2), { timeout: OUTAGE_WAIT_MS });
      backend.outage = outage;
      const sentBefore = backend.changesetIds.length;
      device.send({ type: "send", clientMessageId: "two", text: "During" });
      await waitForReplies(device, 2);
      await device.until((frame) => frame.type === "history" && frame.state === "lagging", OUTAGE_WAIT_MS);
      // The next turn's end comes within the backoff, so it leaves the backend to the awake timer.
      device.send({ type: "send", clientMessageId: "three", text: "Meanwhile" });
      await waitForReplies(device, 3);
      await vi.waitFor(() => expect(lastPresence(device)).toBe("idle"), { timeout: OUTAGE_WAIT_MS });
      await device.drain();
      expect(backend.changesetIds.length - sentBefore).toBe(1);
      const now = Date.now();
      expect(await tick(person, now + 15_000)).toBe(true);
      expect(await tick(person, now + 45_000)).toBe(true);
      await vi.waitFor(() => expect(backend.changesetIds.length - sentBefore).toBe(3), { timeout: OUTAGE_WAIT_MS });
      expect(await waiting(person)).toBe(4);
      expect(keptBesideStickers(backend, person)).toHaveLength(2);

      backend.outage = undefined;
      expect(await tick(person, now + 45_000 + (OUTBOX_RETRY_MS.at(-1) ?? 0))).toBe(true);
      await vi.waitFor(() => expect(keptBesideStickers(backend, person)).toHaveLength(6), { timeout: OUTAGE_WAIT_MS });
      await device.until((frame) => frame.type === "history" && frame.state === "current", OUTAGE_WAIT_MS);
      expect(await waiting(person)).toBe(0);
      // Every try carried the changeset first made, the one the backend took too, and what came after it went in one more.
      const tried = backend.changesetIds.slice(sentBefore);
      expect(tried).toHaveLength(5);
      expect(new Set(tried.slice(0, 4)).size).toBe(1);
      expect(tried[4]).not.toBe(tried[0]);
      expect(historyOf(device)).toEqual(["lagging", "current"]);
    },
  );

  it("lets the next session send what waits at once, though a try was still out when the keys went", { timeout: OUTAGE_TEST_MS }, async () => {
    use(scriptedModel([{ text: ["First."] }, { text: ["Second."] }]));
    const { person, backend, device, opening } = await setUp();
    const activationKey = activationKeyOf(opening);
    device.send(sessionFor(person, activationKey));
    device.send({ type: "send", clientMessageId: "one", text: "Before" });
    await waitForReplies(device, 1);
    await vi.waitFor(() => expect(keptBesideStickers(backend, person)).toHaveLength(2), { timeout: OUTAGE_WAIT_MS });
    backend.outage = "network";
    const sentBefore = backend.changesetIds.length;
    device.send({ type: "send", clientMessageId: "two", text: "During" });
    await waitForReplies(device, 2);
    await device.until((frame) => frame.type === "history" && frame.state === "lagging", OUTAGE_WAIT_MS);
    await vi.waitFor(() => expect(lastPresence(device)).toBe("idle"), { timeout: OUTAGE_WAIT_MS });

    // The awake timer starts a try, and the idle tail drops the keys before the backend has answered it.
    const now = Date.now();
    await runInDurableObject(syloStub(env, person.name), (instance) => instance.settleKeys(now + (OUTBOX_RETRY_MS[0] ?? 0)));
    device.close();
    await device.closed;
    expect(await runInDurableObject(syloStub(env, person.name), (instance) => instance.settleKeys(Date.now() + 4 * IDLE_TAIL_MS))).toBe(false);
    await vi.waitFor(() => expect(backend.changesetIds.length - sentBefore).toBe(2), { timeout: OUTAGE_WAIT_MS });

    backend.outage = undefined;
    const back = await wakeUp(person.name);
    back.send(sessionFor(person, activationKey));
    // The four messages and the to-do list the first wake seeded.
    await vi.waitFor(() => expect(backend.recordsOf(person)).toHaveLength(5), { timeout: OUTAGE_WAIT_MS });
    await back.until((frame) => frame.type === "history" && frame.state === "current", OUTAGE_WAIT_MS);
  });
});

describe("side threads' titles, pins and archives on an account's Sylo", () => {
  it("are sealed in its own storage only: told to every connection, never in the clear, never sent to the backend", async () => {
    const canary = "ct-5c19";
    use(scriptedModel([{ text: ["Hi there."] }, { text: ["Still here."] }]));
    const { person, backend, device, opening } = await setUp();
    device.send(sessionFor(person, activationKeyOf(opening)));
    device.send({ type: "send", clientMessageId: "one", text: "Hello", thread: "side-1" });
    await waitForReplies(device, 1);
    // The first device speaks minor 0, which keeps threads on the device: a second one, of minor 2, names the thread.
    const other = await connect(person.name);
    await other.open(2, 2);
    other.send({ type: "thread_set", thread: "side-1", title: `Trip ${canary}`, pinned: true });
    const told = { type: "thread", thread: "side-1", at: expect.any(Number), title: `Trip ${canary}`, pinned: true, archived: false };
    expect(await other.drain()).toEqual([told]);
    // A turn's end sends the outbox, after the change: the backend gets the messages alone.
    device.send({ type: "send", clientMessageId: "two", text: "And again" });
    await waitForReplies(device, 2);
    await vi.waitFor(() => expect(keptBesideStickers(backend, person)).toHaveLength(4));
    expect(keptBesideStickers(backend, person).map((record) => record.kind)).toEqual(["message", "message", "message", "message"]);
    expect(await dumpOf(person.name)).not.toContain(canary);
    const later = await connect(person.name);
    expect((await later.open(0, 2)).filter((frame) => frame.type === "thread")).toEqual([told]);
  });

  it("are held while it has no keys, which it asks for, and kept once a session brings them, merged in the order they came", async () => {
    use(scriptedModel([{ text: ["Hi there."] }]));
    const { person, device, opening } = await setUp();
    device.send(sessionFor(person, activationKeyOf(opening)));
    device.send({ type: "send", clientMessageId: "one", text: "Hello" });
    await waitForReplies(device, 1);
    await restart(person.name);
    const again = await connect(person.name);
    const reopened = await again.open(2, 2);
    again.send(
      { type: "thread_set", thread: "side-1", title: "Lisbon weekend", pinned: true },
      { type: "thread_set", thread: "side-2", archived: true },
      { type: "thread_set", thread: "side-1", pinned: false },
    );
    expect(await again.drain()).toEqual([{ type: "rekey", activationKey: activationKeyOf(reopened) }]);
    again.send(sessionFor(person, activationKeyOf(reopened)));
    // Kept before this connection gets the rest of its sync, so the sync holds them, ahead of presence.
    const synced = await again.drain();
    expect(synced.map((frame) => frame.type)).toEqual(["thread", "thread", "presence", "hosts"]);
    expect(synced.slice(0, 2)).toEqual([
      { type: "thread", thread: "side-2", at: expect.any(Number), pinned: false, archived: true },
      { type: "thread", thread: "side-1", at: expect.any(Number), title: "Lisbon weekend", pinned: false, archived: false },
    ]);
    // The connection that waited still speaks minor 2 once it has had its sync.
    again.send({ type: "thread_set", thread: "side-2", archived: false });
    expect(await again.drain()).toEqual([{ type: "thread", thread: "side-2", at: expect.any(Number), pinned: false, archived: false }]);
  });
});

// biome-ignore lint/security/noSecrets: a run id of 16 hex digits, which only looks random.
const RUN_ONE = "r0123456789abcdef";
const SESSION_ONE = "0a1b2c3d-0000-4000-8000-000000000001";
const SESSION_TWO = "0a1b2c3d-0000-4000-8000-000000000002";

describe("the names, archives and deletes of Remote's sessions on an account's Sylo", () => {
  /** A connection that says `remote_marks` in its hello. */
  async function speaking(name: string): Promise<{ readonly device: Device; readonly opened: ServerFrame[] }> {
    const device = await connect(name);
    device.send({ type: "hello", minor: CAPS_MINOR, afterSeq: 0, client: "test/1.0", caps: ["remote_marks"] });
    return { device, opened: await device.drain() };
  }
  const setsOf = (frames: readonly ServerFrame[]) => frames.filter((frame) => frame.type === "remote_marks");

  it("are sealed in its own storage only: told to every connection that speaks remote_marks, never in the clear, never sent to the backend", async () => {
    const canary = "ct-8e42";
    use(scriptedModel([{ text: ["Hi there."] }, { text: ["Still here."] }]));
    const { person, backend, device, opening } = await setUp();
    device.send(sessionFor(person, activationKeyOf(opening)));
    device.send({ type: "send", clientMessageId: "one", text: "Hello" });
    await waitForReplies(device, 1);
    const { device: other } = await speaking(person.name);
    other.send({ type: "remote_mark", hostId: "mac-a", key: SESSION_ONE, name: `Fix ${canary}`, archived: true });
    const told = {
      type: "remote_marks",
      marks: [{ hostId: "mac-a", key: SESSION_ONE, name: `Fix ${canary}`, archived: expect.any(Number), at: expect.any(Number) }],
    };
    expect(setsOf(await other.drain())).toEqual([told]);
    device.send({ type: "send", clientMessageId: "two", text: "And again" });
    await waitForReplies(device, 2);
    await vi.waitFor(() => expect(keptBesideStickers(backend, person)).toHaveLength(4));
    expect(keptBesideStickers(backend, person).map((record) => record.kind)).toEqual(["message", "message", "message", "message"]);
    expect(await dumpOf(person.name)).not.toContain(canary);
    const { opened } = await speaking(person.name);
    expect(setsOf(opened)).toEqual([told]);
  });

  it("are held while it has no keys, which it asks for, and kept once a session brings them, merged in the order they came", async () => {
    use(scriptedModel([{ text: ["Hi there."] }]));
    const { person, device, opening } = await setUp();
    device.send(sessionFor(person, activationKeyOf(opening)));
    device.send({ type: "send", clientMessageId: "one", text: "Hello" });
    await waitForReplies(device, 1);
    await restart(person.name);
    const { device: again, opened } = await speaking(person.name);
    again.send(
      { type: "remote_mark", hostId: "mac-a", key: RUN_ONE, name: "First", archived: true },
      { type: "remote_mark", hostId: "mac-a", key: RUN_ONE, archived: false },
      { type: "remote_mark", hostId: "mac-a", key: SESSION_TWO, deleted: true },
    );
    expect(await again.drain()).toEqual([{ type: "rekey", activationKey: activationKeyOf(opened) }]);
    again.send(sessionFor(person, activationKeyOf(opened)));
    const synced = await again.drain();
    expect(setsOf(synced)).toEqual([
      {
        type: "remote_marks",
        marks: [
          { hostId: "mac-a", key: RUN_ONE, name: "First", at: expect.any(Number) },
          { hostId: "mac-a", key: SESSION_TWO, deleted: expect.any(Number), at: expect.any(Number) },
        ],
      },
    ]);
  });
});
