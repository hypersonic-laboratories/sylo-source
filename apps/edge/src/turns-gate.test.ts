// The host's gate on turns (`Sylo.#drive`): while only a task's key is held, no turn starts, and a message that waits is not left silent. Its chat is told
// once, in its own words (client protocol, rule 55), the devices are asked for keys (key release spec, rule 71), and the log names the cause
// (`turn.starved`). End to end in workerd with a scripted model; the backend and the key-release Worker are the test ones.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { type ScriptedModel, scriptedModel, splitModel } from "@sylo/loop/testing";
import { WAITING_LINES } from "@sylo/loop/turns";
import type { ServerFrame, TaskKeyFrame } from "@sylo/protocol/client/frames";
import { TASK_KEY_MINOR } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { syloStub } from "./sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
// Your Sylo's turns and runs call a scripted model instead of the network.
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

// A slice is thirteen minutes: `limits.short` makes the next alarms' a few seconds, so an alarm that drove a stalled keyed task reaches its end.
const limits = vi.hoisted(() => ({
  short: false,
  slice: { SLICE_MS: 6000, ALARM_BUDGET_MS: 30_000, DRIVE_GRACE_MS: 500, ALARM_PASS_ROOM_MS: 50 } as Record<string, number>,
}));
vi.mock("./object-limits.ts", async (importOriginal) => {
  const original = (await importOriginal<typeof import("./object-limits.ts")>()) as Record<string, unknown>;
  const mocked: Record<string, unknown> = { ...original };
  for (const [name, short] of Object.entries(limits.slice)) {
    Object.defineProperty(mocked, name, { enumerable: true, get: () => (limits.short ? short : original[name]) });
  }
  return mocked;
});

afterEach(() => {
  limits.short = false;
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const keyRelease = (env as unknown as { readonly KEYRELEASE: Fetcher }).KEYRELEASE;
const WAIT_MS = 15_000;
const FLOW_MS = 90_000;
const START = "sylo task start --long --title 'Watch the pages' --brief 'Keep at it and tell me what changed.'";
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

interface World {
  readonly person: TestPerson;
  readonly backend: TestBackend;
  readonly device: Device;
}

function activationKeyOf(frames: readonly ServerFrame[]): string {
  const found = frames.find((frame) => frame.type === "welcome" || frame.type === "rekey");
  const key = found?.type === "welcome" || found?.type === "rekey" ? found.activationKey : undefined;
  if (key === undefined) {
    throw new Error("no activation key");
  }
  return key;
}

function sessionFor(person: TestPerson, activationKey: string) {
  const { id: _, ...frame } = person.session(activationKey);
  return frame;
}

/** A person and their backend, and a device of the minor that takes task keys, holding a session for their Sylo. */
async function setUp(): Promise<World> {
  const person = new TestPerson();
  const backend = new TestBackend(person);
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    return url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(new Request(input, init)) : real(input, init);
  });
  await keyRelease.fetch("https://keyrelease.internal/test/up");
  const device = await connect(person.name);
  const activationKey = activationKeyOf(await device.open(0, TASK_KEY_MINOR));
  device.send(sessionFor(person, activationKey));
  await device.drain();
  return { person, backend, device };
}

async function fire(person: TestPerson): Promise<void> {
  await runInDurableObject(syloStub(env, person.name), async (instance) => {
    await instance.alarm();
  });
}

/** The `turn.starved` events the object has logged since `spy` was set: a name and fields, never a word. */
function starved(spy: { readonly mock: { readonly calls: readonly unknown[][] } }): Record<string, unknown>[] {
  return spy.mock.calls.flatMap(([line]) => {
    try {
      const parsed = JSON.parse(String(line)) as Record<string, unknown>;
      return parsed.event === "turn.starved" ? [parsed] : [];
    } catch {
      return [];
    }
  });
}

describe("the host's gate on turns", { timeout: FLOW_MS }, () => {
  it("tells a chat its message waits while only a task's key is held, once, asks the devices for keys, and logs the cause", async () => {
    const world = await setUp();
    const { person, device } = world;
    const conversation: ScriptedModel = scriptedModel([{ commands: [START] }, { text: ["On it."] }], { text: ["Hello."] });
    const task = scriptedModel([{ stall: true }, { stall: true }, { stall: true }, { stall: true }], { stall: true });
    model.streamFn = splitModel(conversation, task);
    device.send({ type: "send", clientMessageId: `ask-${crypto.randomUUID()}`, text: "Keep an eye on the pages for me" });
    const { frame } = await device.until((each) => each.type === "task_key" && each.state === "open", WAIT_MS);
    const request = frame as TaskKeyFrame;
    const intent = person.taskIntent(
      { ...(request.task === undefined ? {} : { task: request.task }), ...(request.scopes === undefined ? {} : { scopes: request.scopes }) },
      {},
    );
    world.backend.putDeposit(person, intent);
    device.send({ type: "task_intent", requestId: request.requestId ?? "", intent: intent.intent });
    await device.until((each) => each.type === "task_key" && each.state === "held", WAIT_MS);
    await vi.waitFor(() => expect(task.calls).toHaveLength(1), { timeout: WAIT_MS });

    // Every device goes and a deploy restarts the object: only the keyed task's key is redeemed.
    device.close();
    await runInDurableObject(syloStub(env, person.name), (_instance, state) => state.abort("deploy")).catch(() => undefined);
    limits.short = true;
    const alarm = fire(person).catch(() => undefined);
    await vi.waitFor(() => expect(task.calls.length).toBeGreaterThanOrEqual(2), { timeout: WAIT_MS });
    await alarm;
    limits.short = false;

    // A device with no session sends a message in a side chat: no turn starts for it, and the chat is told so, in its own words and its own thread.
    const logged = vi.spyOn(console, "log");
    const late = await connect(person.name);
    const frames = await late.open(0, TASK_KEY_MINOR);
    // Past the least time between two asks for keys, so the one the gate makes is the one that goes.
    await pause(5200);
    const asks = (): number => logged.mock.calls.filter(([line]) => String(line).includes('"event":"rekey.sent"')).length;
    const asked = asks();
    const turns = conversation.calls.length;
    late.send({ type: "send", clientMessageId: `ask-${crypto.randomUUID()}`, text: "Anyone there?" });
    const told = await late.until((each) => each.type === "message" && each.from === "sylo" && each.text === WAITING_LINES.away, WAIT_MS);
    expect(told.frame).not.toHaveProperty("thread");
    expect(told.frame).not.toHaveProperty("turn");
    // The object asked the device for a session: the message is answered once one comes.
    await vi.waitFor(() => expect(asks()).toBeGreaterThan(asked), { timeout: WAIT_MS });
    expect(late.arrivals.some(({ frame: each }) => each.type === "rekey")).toBe(true);
    expect(conversation.calls).toHaveLength(turns);
    await vi.waitFor(() => expect(starved(logged)).toHaveLength(1), { timeout: WAIT_MS });
    expect(starved(logged)[0]).toMatchObject({ cause: "away", pending: 1, chats: 1, rearmed: "none" });
    expect(JSON.stringify(starved(logged))).not.toContain("Anyone there");

    // Nothing more is said for the same wait (the unit tests of `Turns.declined` ask the gate again and again).
    await pause(500);
    expect(late.arrivals.filter(({ frame: each }) => each.type === "message" && each.from === "sylo" && each.text === WAITING_LINES.away)).toHaveLength(1);
    expect(starved(logged)).toHaveLength(1);

    // A session arrives: the message gets its turn, and the line was no turn's reply.
    const rekeyed = late.arrivals.flatMap(({ frame: each }) => (each.type === "rekey" ? [each] : []));
    late.send(sessionFor(person, activationKeyOf([...(rekeyed.length > 0 ? rekeyed : frames)])));
    await vi.waitFor(() => expect(conversation.calls.length, JSON.stringify(late.arrivals.map(({ frame: each }) => each.type))).toBeGreaterThan(turns), {
      timeout: WAIT_MS,
    });
  });
});
