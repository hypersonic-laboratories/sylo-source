// Your Sylo's greeting, end to end in workerd with a scripted model (client protocol, rules 213 to 221): who it greets, read when a device asks,
// once per person across devices and reconnects, never a conversation that has begun, silent when it fails and tried once more at most, giving
// way to the person's message, its instruction true to what was done, and nothing for an older device. Then the desk alone, for a Sylo that
// holds no keys.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { withoutKept } from "@sylo/loop/on-file";
import type { KeptValues } from "@sylo/loop/reaction-turns";
import type { Note } from "@sylo/loop/store";
import { type ScriptedModel, scriptedModel, textOf } from "@sylo/loop/testing";
import { GREETING_MINOR, type ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { accountsHeld } from "./connectors/connectors.ts";
import { GreetingDesk, type GreetingDeskHost } from "./greeting.ts";
import { PlainStore } from "./plain-store.ts";
import { syloStub } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
// Your Sylo's turns call a scripted model instead of the network.
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

afterEach(() => {
  vi.restoreAllMocks();
});

const GREETING = "Hi, I'm Maple. Ask me anything.";

function use(scripted: ScriptedModel): ScriptedModel {
  model.streamFn = scripted.streamFn;
  return scripted;
}

function replies(device: Device): string[] {
  return device.arrivals.flatMap(({ frame }) => (frame.type === "message" && frame.from === "sylo" ? [frame.text] : []));
}

function presences(device: Device): string[] {
  return device.arrivals.flatMap(({ frame }) => (frame.type === "presence" ? [frame.state] : []));
}

/** The answer to the `greet` `opId`, picked by its id. */
async function answerTo(device: Device, opId: string): Promise<ServerFrame> {
  return (await device.until((frame) => frame.type === "greeting_result" && frame.opId === opId)).frame;
}

/** Asks for the greeting as `opId` and returns the answer to it. */
async function greet(device: Device, opId: string): Promise<ServerFrame> {
  device.send({ type: "greet", opId });
  return answerTo(device, opId);
}

/** A device of `minor` that has just named your Sylo: the person's first profile, unless one was set before. */
async function setUp(userId: string, minor = GREETING_MINOR): Promise<Device> {
  const device = await connect(userId);
  await device.open(0, minor);
  device.send({ type: "profile", name: "Maple", character: "hedgehog" });
  await device.until((frame) => frame.type === "profile");
  return device;
}

/** Waits for the turn that started to end: presence back to idle after it went to thinking. */
async function rested(device: Device): Promise<void> {
  await device.until((frame) => frame.type === "presence" && frame.state === "thinking");
  await vi.waitFor(() => expect(presences(device).at(-1)).toBe("idle"));
}

function kept(userId: string, key: string): Promise<unknown> {
  return runInDurableObject(syloStub(env, userId), (_instance, state) => state.storage.kv.get(key));
}

function firstMessage(scripted: ScriptedModel, call = 0): string {
  // The turn's memory brief is added to the person's message; these tests are about the words themselves.
  return withoutKept(textOf(scripted.calls[call]?.messages.find((message) => message.role === "user"))).split("\n\nWhat you know about them")[0] ?? "";
}

/** Everything your Sylo logged while `work` ran, one line each. */
async function logged(work: () => Promise<void>): Promise<string[]> {
  const lines: string[] = [];
  const spy = vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => void lines.push(args.map(String).join(" ")));
  await work();
  spy.mockRestore();
  return lines;
}

describe("a person who has just set up their Sylo", () => {
  it("is greeted first: started, typing shown, one message in the main thread, from the instruction and an empty conversation", async () => {
    const scripted = use(scriptedModel([{ text: [GREETING] }]));
    const device = await setUp("greeting-new");
    expect(await greet(device, "greet-1")).toEqual({ type: "greeting_result", opId: "greet-1", outcome: "started" });
    await rested(device);
    expect(replies(device)).toEqual([GREETING]);
    const message = device.arrivals.find(({ frame }) => frame.type === "message")?.frame;
    expect(message).toMatchObject({ type: "message", seq: 1, from: "sylo", turn: expect.any(String) });
    expect(message).not.toHaveProperty("thread");
    expect(scripted.calls).toHaveLength(1);
    expect(scripted.calls[0]?.messages.filter((each) => each.role === "user")).toHaveLength(1);
    expect(firstMessage(scripted)).toContain("you write first.");
    // Its prompt is any turn's: your Sylo goes by the name the person gave it.
    expect(textOf(scripted.calls[0]?.messages.find((each) => each.role === "system"))).toContain("Your name is Maple");
    expect(await kept("greeting-new", "greeting")).toEqual(["settled", 0]);
  });

  it("is told what is true: nothing connected, and the notes they imported, roughly counted", async () => {
    const scripted = use(scriptedModel([{ text: [GREETING] }]));
    const device = await setUp("greeting-facts");
    const lines = Array.from({ length: 23 }, (_, at) => `Imported line ${at + 1}`);
    device.send({ type: "notes_import", opId: "import-1", batch: "batch-1", from: "paste", lines });
    await device.until((frame) => frame.type === "note_result" && frame.opId === "import-1");
    device.send({ type: "note_add", opId: "add-1", text: "Typed on the device" });
    await device.until((frame) => frame.type === "note_result" && frame.opId === "add-1");
    await greet(device, "greet-1");
    await rested(device);
    const instruction = firstMessage(scripted);
    expect(instruction).toContain("No account of theirs is connected yet.");
    expect(instruction).toContain("They brought in about 20 notes from another app");
    expect(instruction).not.toMatch(/connected their|inbox|Imported line|Typed on the device/);
  });

  it("with nothing imported, is told it keeps no notes, and claims none", async () => {
    const scripted = use(scriptedModel([{ text: [GREETING] }]));
    const device = await setUp("greeting-no-notes");
    await greet(device, "greet-1");
    await rested(device);
    expect(firstMessage(scripted)).toContain("You keep no notes about them yet: they imported none.");
  });
});

describe("what the greeting may do", () => {
  it("runs no command: a note it tries to keep is refused before its handler, and the call after writes the greeting", async () => {
    const scripted = use(scriptedModel([{ commands: ['sylo note add --text "Greeted them"'] }, { text: [GREETING] }]));
    const device = await setUp("greeting-no-commands");
    await greet(device, "greet-1");
    await rested(device);
    expect(replies(device)).toEqual([GREETING]);
    const results = (scripted.calls[1]?.messages ?? []).filter((message) => message.role === "toolResult").map(textOf);
    expect(results).toEqual([expect.stringContaining("not_allowed")]);
    const notes = await runInDurableObject(syloStub(env, "greeting-no-commands"), (_instance, state) =>
      new PlainStore(state.storage, "local").notes.list({ limit: 20, offset: 0 }),
    );
    // the note it tried to keep isn't there (the seed's are, and the greeting doesn't count them)
    expect(notes.map((note) => note.text)).not.toContain("Greeted them");
    expect(device.arrivals.some(({ frame }) => frame.type === "step" || frame.type === "note")).toBe(false);
  });
});

describe("what the greeting may read", () => {
  it("not even a help page: its command line is held to nothing", async () => {
    const scripted = use(scriptedModel([{ commands: ["sylo help"] }, { text: [GREETING] }]));
    const device = await setUp("greeting-no-help");
    await greet(device, "greet-1");
    await rested(device);
    expect(replies(device)).toEqual([GREETING]);
    const results = (scripted.calls[1]?.messages ?? []).filter((message) => message.role === "toolResult").map(textOf);
    expect(results).toEqual(["error not_allowed: No command runs here.\nhint: Leave the rest for a turn that can run it."]);
  });
});

describe("once for each person", () => {
  it("across two devices asking at once, a reconnect and a reinstall: one greeting, one model call", async () => {
    const scripted = use(scriptedModel([{ text: [GREETING] }], { text: ["A SECOND GREETING"] }));
    const first = await setUp("greeting-once");
    const second = await connect("greeting-once");
    await second.open(0, GREETING_MINOR);
    first.send({ type: "greet", opId: "greet-a" });
    second.send({ type: "greet", opId: "greet-b" });
    const answers = [await answerTo(first, "greet-a"), await answerTo(second, "greet-b")];
    expect(answers).toEqual([
      { type: "greeting_result", opId: "greet-a", outcome: "started" },
      // Refused either way: the greeting is still under way, or, as a restarted or new object drives its own turns without an alarm hop
      // (`restart-drive.test.ts`), it is already done by the time the second device's ask is read.
      { type: "greeting_result", opId: "greet-b", outcome: "refused", code: expect.stringMatching(/^(?:under_way|not_new)$/) },
    ]);
    await rested(first);
    // A reconnect, and a reinstall that opens from nothing: the conversation holds the greeting, and asking again starts none.
    const again = await connect("greeting-once");
    await again.open(1, GREETING_MINOR);
    expect(await greet(again, "greet-c")).toEqual({ type: "greeting_result", opId: "greet-c", outcome: "refused", code: "not_new" });
    const reinstalled = await connect("greeting-once");
    expect((await reinstalled.open(0, GREETING_MINOR)).filter((frame) => frame.type === "message")).toHaveLength(1);
    expect(await greet(reinstalled, "greet-d")).toMatchObject({ outcome: "refused", code: "not_new" });
    expect(scripted.calls).toHaveLength(1);
    expect(replies(first)).toEqual([GREETING]);
  });
});

describe("never a conversation that has begun", () => {
  it("whose conversation holds a message: not new, and settled for good", async () => {
    const scripted = use(scriptedModel([{ text: ["Hello to you."] }], { text: ["UNWANTED"] }));
    const device = await setUp("greeting-tester-messages");
    device.send({ type: "send", clientMessageId: "first", text: "hello?" });
    await rested(device);
    expect(await greet(device, "greet-1")).toEqual({ type: "greeting_result", opId: "greet-1", outcome: "refused", code: "not_new" });
    expect(scripted.calls).toHaveLength(1);
    expect(await kept("greeting-tester-messages", "greeting")).toEqual(["settled", 0]);
  });
});

describe("what was written before the profile", () => {
  it("a message in the conversation: not new when a device asks, and settled", async () => {
    const scripted = use(scriptedModel([{ text: ["Hello to you."] }], { text: ["UNWANTED"] }));
    const device = await connect("greeting-messages-first");
    await device.open(0, GREETING_MINOR);
    device.send({ type: "send", clientMessageId: "first", text: "hello?" });
    await rested(device);
    device.send({ type: "profile", name: "Maple", character: "hedgehog" });
    await device.until((frame) => frame.type === "profile");
    expect(await greet(device, "greet-1")).toEqual({ type: "greeting_result", opId: "greet-1", outcome: "refused", code: "not_new" });
    expect(await kept("greeting-messages-first", "greeting")).toEqual(["settled", 0]);
    expect(scripted.calls).toHaveLength(1);
  });

  it("the Mepedia seed's notes and pages, and a note kept before any profile, never make a new person not new: greeted once", { timeout: 60_000 }, async () => {
    const scripted = use(scriptedModel([{ text: [GREETING] }], { text: ["UNWANTED"] }));
    // As deployed: the seed writes its notes on the first wake with keys, before the person names their Sylo.
    const seed = env as unknown as { MEPEDIA_SEED?: string | undefined };
    const waiting = seed.MEPEDIA_SEED;
    seed.MEPEDIA_SEED = undefined;
    try {
      const device = await connect("greeting-seeded-first");
      await device.open(0, GREETING_MINOR);
      await vi.waitFor(async () => expect(await kept("greeting-seeded-first", "mepedia.seeded")).toBe(1), { timeout: 20_000 });
      device.send({ type: "note_add", opId: "add-1", text: "Kept before any profile" });
      await device.until((frame) => frame.type === "note_result" && frame.opId === "add-1");
      device.send({ type: "profile", name: "Maple", character: "hedgehog" });
      await device.until((frame) => frame.type === "profile");
      expect(await greet(device, "greet-1")).toEqual({ type: "greeting_result", opId: "greet-1", outcome: "started" });
      await rested(device);
      // asked again, as a device does on its next connection after an ask it heard nothing back from: no second greeting
      expect(await greet(device, "greet-2")).toEqual({ type: "greeting_result", opId: "greet-2", outcome: "refused", code: "not_new" });
      expect(replies(device)).toEqual([GREETING]);
      expect(scripted.calls).toHaveLength(1);
    } finally {
      seed.MEPEDIA_SEED = waiting;
    }
  });
});

describe("failing", () => {
  it("writes nothing and no error, and is tried once more on the next ask and never after: no loop", async () => {
    const scripted = use(scriptedModel([{ fail: true }, { fail: true }], { text: ["UNWANTED"] }));
    const device = await setUp("greeting-fails");
    expect(await greet(device, "greet-1")).toMatchObject({ outcome: "started" });
    await rested(device);
    expect(replies(device)).toEqual([]);
    expect(device.arrivals.some(({ frame }) => frame.type === "error" || frame.type === "delta")).toBe(false);
    expect(await kept("greeting-fails", "greeting")).toEqual(["offered", 1]);
    // Nothing tries again by itself.
    await device.drain();
    expect(scripted.calls).toHaveLength(1);
    expect(await greet(device, "greet-2")).toMatchObject({ outcome: "started" });
    await vi.waitFor(async () => expect(await kept("greeting-fails", "greeting")).toEqual(["settled", 2]));
    expect(await greet(device, "greet-3")).toEqual({ type: "greeting_result", opId: "greet-3", outcome: "refused", code: "greeted" });
    expect(scripted.calls).toHaveLength(2);
    expect(replies(device)).toEqual([]);
    // The person can write as ever.
    use(scriptedModel([{ text: ["Here."] }]));
    device.send({ type: "send", clientMessageId: "after", text: "anyone?" });
    await device.until((frame) => frame.type === "message" && frame.from === "sylo");
    expect(replies(device)).toEqual(["Here."]);
  });

  it("without a model starts nothing and counts nothing", async () => {
    model.streamFn = undefined;
    const device = await setUp("greeting-no-model");
    expect(await greet(device, "greet-1")).toEqual({ type: "greeting_result", opId: "greet-1", outcome: "refused", code: "unavailable" });
    expect(await kept("greeting-no-model", "greeting")).toBeUndefined();
  });
});

describe("the person writes first", () => {
  it("before the greeting's first word: it gives way, nothing of it is sent, and their message gets the reply", async () => {
    const holding = Promise.withResolvers<void>();
    const scripted = use(scriptedModel([{ text: [], hold: holding.promise }, { text: ["Hi! What can I do?"] }]));
    const device = await setUp("greeting-gives-way");
    await greet(device, "greet-1");
    await vi.waitFor(() => expect(scripted.calls).toHaveLength(1));
    device.send({ type: "send", clientMessageId: "first", text: "hey" });
    await device.until((frame) => frame.type === "ack");
    holding.resolve();
    await device.until((frame) => frame.type === "message" && frame.from === "sylo");
    await vi.waitFor(() => expect(presences(device).at(-1)).toBe("idle"));
    expect(replies(device)).toEqual(["Hi! What can I do?"]);
    expect(firstMessage(scripted, 1)).toBe("hey");
    expect(await kept("greeting-gives-way", "greeting")).toEqual(["settled", 0]);
  });
});

describe("an older device", () => {
  it("can't ask, and nothing it sends asks for a greeting", async () => {
    use(scriptedModel([{ text: ["UNWANTED"] }]));
    const older = await setUp("greeting-older", GREETING_MINOR - 1);
    older.send({ type: "greet", opId: "greet-1" });
    const error = await older.until((frame) => frame.type === "error");
    expect(error.frame).toMatchObject({ type: "error", code: "unknown_frame" });
    expect(older.arrivals.some(({ frame }) => frame.type === "greeting_result")).toBe(false);
    expect(await kept("greeting-older", "greeting")).toBeUndefined();
  });
});

describe("content", () => {
  it("logs an outcome, a code, an end and a count: never the facts or the words", async () => {
    use(scriptedModel([{ text: ["Hi zanzibar, I'm Maple."] }]));
    const device = await setUp("greeting-content");
    const lines = await logged(async () => {
      device.send({ type: "notes_import", opId: "import-1", batch: "batch-1", from: "paste", lines: ["Lives in zanzibar"] });
      await device.until((frame) => frame.type === "note_result");
      await greet(device, "greet-1");
      await rested(device);
    });
    const greetingLines = lines.filter((line) => line.includes('"greeting.'));
    expect(greetingLines).toEqual([expect.stringContaining('"outcome":"started"'), expect.stringContaining('"end":"written"')]);
    expect(lines.join("\n")).not.toMatch(/zanzibar|brought in|Maple\./);
    expect(await kept("greeting-content", "greeting")).toEqual(["settled", 0]);
  });
});

describe("the desk, for a Sylo that holds no keys", () => {
  /** A desk over a person who has nothing kept yet, unless `over` says otherwise. */
  function deskWith(over: Partial<GreetingDeskHost> = {}): {
    desk: GreetingDesk;
    sent: ServerFrame[];
    rekeys: number[];
    started: number[];
    ready: { value: boolean };
  } {
    const values = new Map<string, unknown>();
    const storage: KeptValues = { get: (key) => values.get(key), put: (key, value) => values.set(key, value) };
    const sent: ServerFrame[] = [];
    const rekeys: number[] = [];
    const started: number[] = [];
    const ready = { value: false };
    const desk = new GreetingDesk({
      kept: storage,
      ready: () => ready.value,
      historyOwn: () => true,
      conversationEmpty: async () => true,
      hasModel: () => true,
      accounts: () => 0,
      notes: { list: async () => [], keptAmong: async () => 0 },
      sendTo: (_socket, frame) => sent.push(frame),
      rekey: () => rekeys.push(1),
      start: () => started.push(1),
      minorOf: () => GREETING_MINOR,
      speaksPlace: () => false,
      onboarding: { begin: async () => undefined },
      log: () => undefined,
      ...over,
    });
    return { desk, sent, rekeys, started, ready };
  }

  function note(id: number, batch?: string): Note {
    return { id, at: 1, by: batch === undefined ? "you" : "import", text: "words", version: 1, ...(batch === undefined ? {} : { batch, from: "paste" }) };
  }

  const socket = {} as WebSocket;

  it("holds the latest greet until keys come, asks for them, and answers it then", async () => {
    const { desk, sent, rekeys, started, ready } = deskWith();
    await desk.greet(socket, { type: "greet", opId: "greet-1" });
    await desk.greet(socket, { type: "greet", opId: "greet-2" });
    expect(sent).toEqual([]);
    expect(rekeys).toHaveLength(2);
    ready.value = true;
    await desk.keysCame();
    expect(sent).toEqual([{ type: "greeting_result", opId: "greet-2", outcome: "started" }]);
    expect(started).toHaveLength(1);
    await desk.keysCame();
    expect(sent).toHaveLength(1);
  });

  it("answers from the conversation and the marker when asked: notes, accounts and whatever the profile was never count", async () => {
    const notes = { list: async () => [note(1)], keptAmong: async () => 0 };
    for (const over of [{}, { accounts: () => 1 }, { notes }] satisfies Partial<GreetingDeskHost>[]) {
      const { desk, sent, started, ready } = deskWith(over);
      ready.value = true;
      await desk.greet(socket, { type: "greet", opId: "greet-1" });
      // a second ask, as after a lost answer: never a second start
      await desk.greet(socket, { type: "greet", opId: "greet-2" });
      expect(sent, Object.keys(over).join()).toEqual([
        { type: "greeting_result", opId: "greet-1", outcome: "started" },
        { type: "greeting_result", opId: "greet-2", outcome: "refused", code: "under_way" },
      ]);
      expect(started).toHaveLength(1);
    }
  });

  it("asks again later while a lost storage's history isn't read back, and is not new once it holds a message", async () => {
    const own = { value: false };
    const empty = { value: true };
    const { desk, sent, started, ready } = deskWith({ historyOwn: () => own.value, conversationEmpty: async () => empty.value });
    ready.value = true;
    await desk.greet(socket, { type: "greet", opId: "greet-1" });
    own.value = true;
    empty.value = false;
    await desk.greet(socket, { type: "greet", opId: "greet-2" });
    expect(sent).toEqual([
      { type: "greeting_result", opId: "greet-1", outcome: "refused", code: "unavailable" },
      { type: "greeting_result", opId: "greet-2", outcome: "refused", code: "not_new" },
    ]);
    expect(started).toEqual([]);
  });

  it("counts an account for each record held, and none for a deletion held for the backend", () => {
    const held = (id: string, envelope: Uint8Array | undefined) => ({ id, version: 1, envelope, pending: false, app: undefined });
    expect(accountsHeld([held("a", new Uint8Array(1)), held("b", undefined), held("c", new Uint8Array(1))])).toBe(2);
    expect(accountsHeld([])).toBe(0);
  });

  it("reads its facts as counts: the accounts held, the notes, and those an import brought in", async () => {
    const notes = [note(1, "batch-1"), note(2, "batch-1"), note(3)];
    const { desk } = deskWith({ accounts: () => 2, notes: { list: async () => notes, keptAmong: async () => 0 } });
    expect(await desk.facts()).toEqual({ accounts: 2, notes: 3, imported: 2 });
  });
});
