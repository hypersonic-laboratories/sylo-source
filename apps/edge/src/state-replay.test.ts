// What a turn's kept words say after something is taken back, end to end in a dev user's Sylo in workerd (`state-ledger.ts`): a turn's state block and the words
// added to the person's message (what it recalled, Lately, the line of Personal Info) are replayed in every later turn's history so a provider's cache holds, and
// what a note, a person or a Vault login said must not be in a request after it is taken back: the very next turn, and after the object restarted.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { type ScriptedModel, scriptedModel, splitModel } from "@sylo/loop/testing";
import { PEOPLE_MINOR } from "@sylo/protocol/client/details";
import { ACTIVITY_MINOR, type ClientFrame, NOTE_SUBJECTS_MINOR, type ServerFrame, SOURCES_MINOR } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ModelConfig } from "./model/config.ts";
import type { ProviderPin } from "./model/request.ts";
import { buildChatRequest } from "./model/request.ts";
import { syloStub } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";
import { restart } from "./test-package.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined, pins: [] as (ProviderPin | undefined)[] }));
// Your Sylo's turns call a scripted model instead of the network; the pin each model was built with is kept, for the tests of what the object wires into it.
vi.mock("./turn-host.ts", () => ({
  turnModel: (...args: unknown[]) => {
    model.pins.push(args[5] as ProviderPin | undefined);
    return model.streamFn;
  },
  labelModel: () => undefined,
}));

afterEach(() => {
  vi.restoreAllMocks();
});

const WAIT_MS = 20_000;
const TEST_MS = 60_000;
/** Words only a note holds. */
const CANARY = "xylophonist";
const NOTE = `Sister Mara's birthday is on 14 November, ${CANARY}`;
const ASK = "when's my sister's birthday?";

function ask(device: Device, ...frames: ClientFrame[]): Promise<ServerFrame[]> {
  device.send(...frames);
  return device.drain();
}

/** One turn: the person's message, and your Sylo's reply `reply`. */
async function turn(device: Device, said: string, reply: string): Promise<void> {
  device.send({ type: "send", clientMessageId: crypto.randomUUID(), text: said });
  await device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text === reply, WAIT_MS);
}

/** Everything the model read in call `at`, but the system prompt: the history with the blocks and added words it replays, and the turn's own message and block. */
function readIn(scripted: ScriptedModel, at: number): string {
  return JSON.stringify(scripted.calls[at]?.wire ?? []);
}

/** What call `at` replays from the turns before it: all it read but its own message and block, the last two. */
function replayedIn(scripted: ScriptedModel, at: number): string {
  return JSON.stringify((scripted.calls[at]?.wire ?? []).slice(0, -2));
}

/**
 * A person with one note, and two turns over it: the first recalls it, the second is about something else and replays it. An `aged` note was written ten
 * days ago, so Lately (which holds the last three days) does not show it and only the recall quotes it.
 */
async function recalledTwice(userId: string, aged = false): Promise<{ device: Device; store: string; replies: ScriptedModel }> {
  const device = await connect(userId);
  const store = (await device.open(0, SOURCES_MINOR)).flatMap((frame) => (frame.type === "notes" ? [frame.store] : []))[0] ?? "";
  if (aged) {
    vi.setSystemTime(Date.now() - 10 * 86_400_000);
  }
  await ask(device, { type: "note_add", opId: "add-1", text: NOTE, about: [{ name: "Mara", kind: "person" }] });
  vi.useRealTimers();
  const replies = scriptedModel([{ text: ["One."] }, { text: ["Two."] }, { text: ["Three."] }]);
  model.streamFn = replies.streamFn;
  await turn(device, ASK, "One.");
  expect(readIn(replies, 0)).toContain(CANARY);
  // Where only the recall has it, the state block does not.
  expect(aged ? replies.calls[0]?.state : "").not.toContain(CANARY);
  await turn(device, "what's the capital of Australia?", "Two.");
  // What it recalled, and Lately's line of it, are in the second turn's history as they were sent.
  expect(replayedIn(replies, 1)).toContain(CANARY);
  return { device, store, replies };
}

async function noteDone(device: Device, opId: string): Promise<void> {
  expect((await device.until((frame) => frame.type === "note_result" && frame.opId === opId, WAIT_MS)).frame).toMatchObject({ outcome: "done" });
}

describe("a note taken back is in no later request", () => {
  it("forgotten: the very next turn replays none of what it said", { timeout: TEST_MS }, async () => {
    const { device, store, replies } = await recalledTwice("replay forgotten");
    device.send({ type: "notes_remove", opId: "rm-1", store, notes: [{ note: 1, version: 1 }] });
    await noteDone(device, "rm-1");
    await turn(device, "and of Peru?", "Three.");
    expect(readIn(replies, 2)).not.toContain(CANARY);
    expect(replayedIn(replies, 2)).not.toContain("Recalled from their notes");
  });

  it("forgotten, when only the recall quoted it and Lately never showed it: none of it", { timeout: TEST_MS }, async () => {
    const { device, store, replies } = await recalledTwice("replay forgotten recall only", true);
    device.send({ type: "notes_remove", opId: "rm-1", store, notes: [{ note: 1, version: 1 }] });
    await noteDone(device, "rm-1");
    await turn(device, "and of Peru?", "Three.");
    expect(readIn(replies, 2)).not.toContain(CANARY);
  });

  it("forgotten while the object restarted before the next turn: still none of it", { timeout: TEST_MS }, async () => {
    const { device, store, replies } = await recalledTwice("replay forgotten restart");
    device.send({ type: "notes_remove", opId: "rm-1", store, notes: [{ note: 1, version: 1 }] });
    await noteDone(device, "rm-1");
    await restart(syloStub(env, "replay forgotten restart"));
    const again = await connect("replay forgotten restart");
    await again.open(0, NOTE_SUBJECTS_MINOR);
    await turn(again, "and of Peru?", "Three.");
    expect(readIn(replies, 2)).not.toContain(CANARY);
  });

  it("edited: the words the turns recalled are not replayed, the new ones are only read as the turn recalls them", { timeout: TEST_MS }, async () => {
    const { device, store, replies } = await recalledTwice("replay edited");
    device.send({ type: "note_edit", opId: "ed-1", store, note: 1, version: 1, text: "Sister Mara's birthday is on 3 March" });
    await noteDone(device, "ed-1");
    await turn(device, "and of Peru?", "Three.");
    expect(readIn(replies, 2)).not.toContain(CANARY);
  });

  it("marked sensitive: none of it, even after a restart", { timeout: TEST_MS }, async () => {
    const { device, store, replies } = await recalledTwice("replay sensitive");
    device.send({ type: "note_edit", opId: "ed-1", store, note: 1, version: 1, sensitive: true });
    await noteDone(device, "ed-1");
    await restart(syloStub(env, "replay sensitive"));
    const again = await connect("replay sensitive");
    await again.open(0, NOTE_SUBJECTS_MINOR);
    await turn(again, "and of Peru?", "Three.");
    expect(readIn(replies, 2)).not.toContain(CANARY);
  });

  it("left alone: what it said is replayed to the end of the conversation, so the cache holds", { timeout: TEST_MS }, async () => {
    const { device, replies } = await recalledTwice("replay stands");
    await turn(device, "and of Peru?", "Three.");
    expect(replayedIn(replies, 2)).toContain(CANARY);
    // Nothing a person did to the notes meanwhile moved the prefix: what call two read, call three reads again first.
    const [second, third] = [replies.calls[1], replies.calls[2]].map((call) => (call?.wire ?? []).map((message) => JSON.stringify(message)));
    expect(third?.slice(0, (second?.length ?? 0) - 2)).toEqual(second?.slice(0, -2));
  });
});

describe("the line of Personal Info a turn kept", () => {
  it("does not name a person after the person is deleted", { timeout: TEST_MS }, async () => {
    const userId = "replay person deleted";
    const device = await connect(userId);
    await device.open(0, PEOPLE_MINOR);
    device.send({ type: "profile", name: "Maple", character: "hedgehog" });
    await device.until((frame) => frame.type === "profile");
    const made = await ask(device, { type: "detail_op", opId: "p-1", op: "person", person: { name: "Zorbrina", relation: "daughter" } });
    const id = made.flatMap((frame) => (frame.type === "details" && frame.opId === "p-1" ? [frame.id] : []))[0];
    expect(id).toBeDefined();
    const replies = scriptedModel([{ text: ["One."] }, { text: ["Two."] }, { text: ["Three."] }]);
    model.streamFn = replies.streamFn;
    await turn(device, "hello there", "One.");
    expect(readIn(replies, 0)).toContain("Zorbrina");
    await turn(device, "how are you?", "Two.");
    expect(replayedIn(replies, 1)).toContain("Zorbrina");
    await ask(device, { type: "detail_op", opId: "p-2", op: "person_remove", id: id as string });
    await turn(device, "and now?", "Three.");
    expect(readIn(replies, 2)).not.toContain("Zorbrina");
  });

  it("is not replayed after a login is deleted from the Vault, and the count that says so is stored", { timeout: TEST_MS }, async () => {
    const userId = "replay vault login deleted";
    const device = await connect(userId);
    await device.open(0, ACTIVITY_MINOR);
    const replies = scriptedModel([{ text: ["One."] }, { text: ["Two."] }, { text: ["Three."] }]);
    model.streamFn = replies.streamFn;
    await turn(device, "hello there", "One.");
    await turn(device, "how are you?", "Two.");
    const kept = "Personal Info now";
    expect(replayedIn(replies, 1)).toContain(kept);
    const epoch = () => runInDurableObject(syloStub(env, userId), (_instance, state) => state.storage.kv.get("states.epoch") ?? 0);
    const before = await epoch();
    device.send({ type: "audit_event", event: { at: Date.now(), actor: "person", action: "vault.delete", kind: "login", item: "item-1", outcome: "done" } });
    await vi.waitFor(async () => expect(await epoch()).toBe((before as number) + 1), { timeout: WAIT_MS });
    await turn(device, "and now?", "Three.");
    expect(replayedIn(replies, 2)).not.toContain(kept);
  });
});

describe("erasing a thread", () => {
  it("deletes the state blocks it kept, with the words they recalled (rule 468)", { timeout: TEST_MS }, async () => {
    const userId = "replay thread erased";
    const device = await connect(userId);
    await device.open(0, NOTE_SUBJECTS_MINOR);
    await ask(device, { type: "note_add", opId: "add-1", text: NOTE, about: [{ name: "Mara", kind: "person" }] });
    const replies = scriptedModel([{ text: ["Side."] }, { text: ["Main."] }]);
    model.streamFn = replies.streamFn;
    device.send({ type: "send", clientMessageId: "side-1", text: ASK, thread: "side-1" });
    await device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text === "Side.", WAIT_MS);
    await turn(device, "hello there", "Main.");
    const kept = () =>
      runInDurableObject(syloStub(env, userId), (_instance, state) =>
        state.storage.sql
          .exec("SELECT key FROM checkpoints WHERE key LIKE 'state/%'")
          .toArray()
          .map((row) => row.key),
      );
    expect(await kept()).toEqual(expect.arrayContaining(["state/side-1", "state/main"]));
    device.send({ type: "erase_thread", thread: "side-1" });
    await device.until((frame) => frame.type === "thread_erased", WAIT_MS);
    // The side thread's record goes with its messages, and the main thread's stays.
    await vi.waitFor(async () => expect(await kept()).toEqual(["state/main"]), { timeout: WAIT_MS });
  });
});

describe("what the object wires into a model's pin", () => {
  const config = new ModelConfig({ model: "deepseek/deepseek-v4.1-flash", baseUrl: "https://openrouter.example.com/api/v1", apiKey: "test-key" });
  const body = (text: string) => buildChatRequest(config, { messages: [{ role: "user", content: text, timestamp: 0 }] }, {});
  const kvOf = (userId: string, key: string) => runInDurableObject(syloStub(env, userId), (_instance, state) => state.storage.kv.get(key));

  it("gives the conversation one pin, whose cache watch is kept in the object's storage so it outlives a restart, content-free", {
    timeout: TEST_MS,
  }, async () => {
    const userId = "wiring chat pin";
    model.pins.length = 0;
    const device = await connect(userId);
    await device.open();
    const replies = scriptedModel([{ text: ["One."] }, { text: ["Two."] }, { text: ["Three."] }]);
    model.streamFn = replies.streamFn;
    await turn(device, "hello there", "One.");
    await turn(device, "how are you?", "Two.");
    const [first, second] = model.pins;
    expect(first?.watch).toBeDefined();
    // The same pin, and so the same watch, for every call of the conversation.
    expect(second).toBe(first);
    expect(await kvOf(userId, "model.cache")).toBeUndefined();
    // (the watch reads and writes the object's storage, so it is used from inside the object, as its calls are)
    await runInDurableObject(syloStub(env, userId), () => first?.watch?.note(body("secret words of the person"), { prompt: 1000, cached: 0 }, "Deepinfra", 0));
    const held = await kvOf(userId, "model.cache");
    expect(held).toBeDefined();
    expect(JSON.stringify(held)).not.toContain("secret words");
    // After the object restarts, a new pin reads the request the watch kept: its next call is not the series' first.
    await restart(syloStub(env, userId));
    const again = await connect(userId);
    await again.open();
    await turn(again, "and now?", "Three.");
    const restarted = model.pins.at(-1);
    expect(restarted).not.toBe(first);
    const report = await runInDurableObject(syloStub(env, userId), () =>
      restarted?.watch?.note(body("secret words of the person"), { prompt: 1000, cached: 0 }, "Deepinfra", 5000),
    );
    expect(report).toMatchObject({ changed: "none" });
  });

  it("drops a task's pin from the object's storage when the task ends", { timeout: TEST_MS }, async () => {
    const userId = "wiring run pin";
    model.pins.length = 0;
    const device = await connect(userId);
    await device.open();
    const conversation = scriptedModel([
      { commands: ['sylo task start --title "Finding a vet" --brief "A vet near Lisbon."'] },
      { text: ["On it."] },
      { text: ["Done."] },
    ]);
    // The task's model is held until its pin has been served by an endpoint, as a call does after it has been answered.
    const served = Promise.withResolvers<void>();
    const task = scriptedModel([{ text: ["Two vets nearby."], hold: served.promise }]);
    model.streamFn = splitModel(conversation, task);
    await turn(device, "Find a vet", "On it.");
    await vi.waitFor(() => expect(model.pins.filter((held) => held !== undefined).length).toBeGreaterThanOrEqual(2), { timeout: WAIT_MS });
    const pin = model.pins.filter((each): each is ProviderPin => each !== undefined).at(-1);
    await runInDurableObject(syloStub(env, userId), () => pin?.set("deepinfra"));
    const pinned = async () => ((await kvOf(userId, "model.pins")) as unknown[] | undefined) ?? [];
    expect(await pinned()).toHaveLength(1);
    served.resolve();
    await device.until((frame) => frame.type === "run_end", WAIT_MS);
    await vi.waitFor(async () => expect(await pinned()).toHaveLength(0), { timeout: WAIT_MS });
  });
});
