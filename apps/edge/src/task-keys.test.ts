// A task started with `--long` is given a key of its own (client protocol, rules 1022 to 1027; key release spec, rules 69 to 72), end to end in workerd: the
// device is asked once and signs a task intent with a presence key, and the task then goes on with no device there, through the session's hour and a deploy, under
// the key-release Worker's release alone. It stops when the task ends, is stopped or is cancelled, and the key reaches no more than the scopes it names.
// The model is scripted; the backend and the Worker are the test ones.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { commandResults, type ScriptedModel, scriptedModel, splitModel } from "@sylo/loop/testing";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { CODE_COMMAND_MINOR } from "@sylo/protocol/client/code-reports";
import type { ServerFrame, TaskKeyFrame } from "@sylo/protocol/client/frames";
import { TASK_KEY_MINOR } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FeedDesk } from "./feed.ts";
import { IdeasDesk } from "./ideas.ts";
import { SweepDesk } from "./sweep-desk.ts";
import { syloStub } from "./sylo.ts";
import { SyloKeys } from "./sylo-keys.ts";
import { IDLE_TAIL_MS } from "./sylo-timing.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
// Your Sylo's turns and runs call a scripted model instead of the network.
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

// A slice is thirteen minutes: `shortSlice` makes the next alarms' a few seconds, so an alarm that drove a stalled keyed task reaches its passes as one does at
// the slice's end.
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
const MINUTE = 60_000;
const DAY = 86_400_000;
const WAIT_MS = 15_000;
const FLOW_MS = 90_000;
const START = "sylo task start --long --title 'Watch the pages' --brief 'Keep at it and tell me what changed.'";
const START_ACCOUNTS = "sylo task start --long --accounts --title 'Watch the pages' --brief 'Keep at it and tell me what changed.'";
const START_OTHER = "sylo task start --long --title 'Other pages' --brief 'Look at the other pages.'";
const PLAIN = "sylo task start --title 'Plain job' --brief 'Plain job brief.'";
const LONG_ASKED = "It keeps going when they are away, once their phone confirms it.";
const LONG_ALONE = "It keeps going only while they are around.";
const ANSWER = "The pages have not changed.";

interface World {
  readonly person: TestPerson;
  readonly backend: TestBackend;
  readonly device: Device;
  readonly activationKey: string;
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
  // The object's first alarm has begun: the tests below are of what the alarms do, so nothing here is driven by the hosted drive a restarted object runs
  // until then (`restart-drive.test.ts`), which would redeem a keyed task's key at an alarm of the first instance that these tests do not expect.
  await fire(person);
  return { person, backend, device, activationKey };
}

function use(conversation: ScriptedModel, task: ScriptedModel): void {
  model.streamFn = splitModel(conversation, task);
}

function taskKeys(device: Device): TaskKeyFrame[] {
  return device.arrivals.flatMap(({ frame }) => (frame.type === "task_key" ? [frame] : []));
}

/** Asks for a long task in a turn and waits for the request the devices are sent. */
async function started(world: World, conversation: ScriptedModel): Promise<TaskKeyFrame> {
  world.device.send({ type: "send", clientMessageId: `ask-${crypto.randomUUID()}`, text: "Keep an eye on the pages for me" });
  const { frame } = await world.device.until((each) => each.type === "task_key" && each.state === "open", WAIT_MS);
  expect(conversation.calls.length).toBeGreaterThan(0);
  return frame as TaskKeyFrame;
}

/** Signs the request as the app does and sends it, the deposit put first. */
function answers(world: World, request: TaskKeyFrame, options: Parameters<TestPerson["taskIntent"]>[1] = {}) {
  const intent = world.person.taskIntent(
    { ...(request.task === undefined ? {} : { task: request.task }), ...(request.scopes === undefined ? {} : { scopes: request.scopes }) },
    options,
  );
  world.backend.putDeposit(world.person, intent);
  world.device.send({ type: "task_intent", requestId: request.requestId ?? "", intent: intent.intent });
  return intent;
}

/**
 * Every device has closed: the session's keys are dropped after the idle tail, as once the person stops using the app. It settles only in a turn of the
 * object in which nothing works (`isWorking`), and throws otherwise for `vi.waitFor` to ask again: a settle that found work would take the work's moment
 * as the last time anything was active, a tail in the future that no later settle of the test could pass.
 */
async function asleep(person: TestPerson): Promise<boolean> {
  return runInDurableObject(syloStub(env, person.name), (instance) => {
    if (instance.isWorking()) {
      throw new Error("the object still works");
    }
    return instance.settleKeys(Date.now() + IDLE_TAIL_MS + MINUTE);
  });
}

async function fire(person: TestPerson): Promise<void> {
  await runInDurableObject(syloStub(env, person.name), async (instance) => {
    await instance.alarm();
  });
}

/** The scopes a run's own use of the keys reaches now (none named: the work that is no task's). */
function keyUse(person: TestPerson, run: string | undefined): Promise<readonly string[]> {
  return runInDurableObject(syloStub(env, person.name), (instance) => instance.keyUse(run));
}

function heldScopes(person: TestPerson): Promise<readonly { readonly scope: string; readonly epoch: number }[]> {
  return runInDurableObject(syloStub(env, person.name), (instance) => instance.heldScopes());
}

function rows(person: TestPerson): Promise<Record<string, SqlStorageValue>[]> {
  return runInDurableObject(syloStub(env, person.name), (_instance, state) => state.storage.sql.exec("SELECT * FROM task_keys").toArray());
}

async function reconnect(person: TestPerson): Promise<Device> {
  const device = await connect(person.name);
  const opened = await device.open(0, TASK_KEY_MINOR);
  device.send(sessionFor(person, activationKeyOf(opened)));
  await device.drain();
  return device;
}

/** The redemptions that reached the key-release Worker since it was last cleared: the object's own asking, whatever the Worker answered. */
async function redemptions(): Promise<string[]> {
  const sent = (await (await keyRelease.fetch("https://keyrelease.internal/test/sent")).json()) as { readonly target: string }[];
  return sent.map((each) => each.target).filter((target) => target.startsWith("/v1/redeem/"));
}

/** Gives the person an account connected, as a connection the object holds without keys (the connectors' store). */
async function connectAccount(person: TestPerson): Promise<void> {
  await runInDurableObject(syloStub(env, person.name), (_instance, state) => {
    state.storage.sql.exec(
      "INSERT OR REPLACE INTO connections (id, version, envelope, pending, connector, backend, lapsed) VALUES ('c-1', 1, x'01', 0, 'gmail', 'native', 0)",
    );
  });
}

/** The one cancel route of the edge (backend API spec, rule 90): the statement a device signs naming `target`. */
async function cancels(person: TestPerson, target: Record<string, Uint8Array | string>): Promise<number> {
  const request = new Request(`https://edge.example.com/v1/cancel/${encodeBase64url(person.account)}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ cancel: encodeBase64url(person.cancel(target)) }),
  });
  const worker = (await import("./main.ts")).default;
  return (await worker.fetch(request, env)).status;
}

describe("a task started with --long", { timeout: FLOW_MS }, () => {
  it("asks the devices once for a key of its own, and holds the intent a device signs", async () => {
    const world = await setUp();
    const conversation = scriptedModel([{ commands: [START] }, { text: ["On it."] }]);
    const task = scriptedModel([{ stall: true }]);
    use(conversation, task);

    const request = await started(world, conversation);
    expect(request).toMatchObject({ state: "open", scopes: ["conversation", "core"], days: 31 });
    expect(request.task).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(commandResults(conversation.calls[1]?.messages ?? []).join("\n")).toContain(LONG_ASKED);
    expect(taskKeys(world.device).filter((each) => each.state === "open")).toHaveLength(1);

    const intent = answers(world, request);
    const held = await world.device.until((each) => each.type === "task_key" && each.state === "held", WAIT_MS);
    expect(held.frame).toMatchObject({ state: "held", task: request.task, run: request.run });
    const until = (held.frame as TaskKeyFrame).until ?? 0;
    expect(until).toBeGreaterThan(Date.now() + 30 * DAY);
    const closed = await world.device.until((each) => each.type === "task_key" && each.state === "closed" && each.code === "taken", WAIT_MS);
    // The close names the intent the server kept, so a device whose own differs cancels it.
    expect(closed.frame).toMatchObject({ requestId: request.requestId, intent: encodeBase64url(intent.id) });
    expect(world.backend.registered).toContain(encodeBase64url(intent.id));
    expect(await rows(world.person)).toMatchObject([{ state: "held", scopes: JSON.stringify(["conversation", "core"]) }]);
  });

  it("asks for nothing when the task is started without --long, and says the task works only while they are around when no device can sign", async () => {
    const world = await setUp();
    const old = await connect(world.person.name);
    // A device below the minor is never asked (client protocol, rule 1027).
    await old.open(0, TASK_KEY_MINOR - 1);
    const conversation = scriptedModel([{ commands: ["sylo task start --title 'Plain' --brief 'Do it.'"] }, { text: ["On it."] }]);
    use(conversation, scriptedModel([{ text: ["Done."] }]));
    world.device.send({ type: "send", clientMessageId: `ask-${crypto.randomUUID()}`, text: "Do a thing" });
    await vi.waitFor(() => expect(conversation.calls.length).toBe(2), { timeout: WAIT_MS });
    expect(taskKeys(world.device)).toEqual([]);
    expect(taskKeys(old)).toEqual([]);
    expect(commandResults(conversation.calls[1]?.messages ?? []).join("\n")).not.toContain(LONG_ASKED);
    expect(await rows(world.person)).toEqual([]);
  });

  it("never sends task_key to a client at the top minor main had before it (210), and sends it to one at 222", async () => {
    // Clients built from main at 210 decode strictly and drop a frame they don't know, so the gate has to be above them.
    expect(CODE_COMMAND_MINOR).toBe(210);
    expect(TASK_KEY_MINOR).toBeGreaterThan(CODE_COMMAND_MINOR);
    expect(TASK_KEY_MINOR).toBe(222);
    const world = await setUp();
    const main = await connect(world.person.name);
    await main.open(0, CODE_COMMAND_MINOR);
    const conversation = scriptedModel([{ commands: [START] }, { text: ["On it."] }]);
    use(conversation, scriptedModel([{ stall: true }]));
    const request = await started(world, conversation);
    expect(request.state).toBe("open");
    await main.drain();
    expect(taskKeys(main)).toEqual([]);
    expect(taskKeys(world.device).filter((each) => each.state === "open")).toHaveLength(1);
  });

  it("says it keeps going only while they are around when no device of the minor is there to ask", async () => {
    const world = await setUp();
    world.device.close();
    const old = await connect(world.person.name);
    await old.open(0, TASK_KEY_MINOR - 1);
    old.send(sessionFor(world.person, world.activationKey));
    await old.drain();
    const conversation = scriptedModel([{ commands: [START] }, { text: ["On it."] }]);
    use(conversation, scriptedModel([{ text: ["Done."] }]));
    old.send({ type: "send", clientMessageId: `ask-${crypto.randomUUID()}`, text: "Watch the pages" });
    await vi.waitFor(() => expect(conversation.calls.length).toBe(2), { timeout: WAIT_MS });
    expect(commandResults(conversation.calls[1]?.messages ?? []).join("\n")).toContain(LONG_ALONE);
    expect(taskKeys(old)).toEqual([]);
    // Nothing is kept for a phone that connects after the start: nobody just asked it for a job it saw no one ask for.
    expect(await rows(world.person)).toEqual([]);
    const late = await reconnect(world.person);
    expect(taskKeys(late)).toEqual([]);
  });

  it.each([
    ["a scope more than the request names", { scopes: ["conversation", "core", "files"] }],
    ["a scope fewer", { scopes: ["core"] }],
    ["another task", { task: "A".repeat(22) }],
    ["a key that ends before the hour is out", { exp: Date.now() + 10 * MINUTE }],
    ["the background key, which cannot sign a task", { role: "background" as const }],
  ])("refuses an intent with %s, and holds nothing", async (_name, options) => {
    const world = await setUp();
    const conversation = scriptedModel([{ commands: [START] }, { text: ["On it."] }]);
    use(conversation, scriptedModel([{ stall: true }]));
    const request = await started(world, conversation);

    answers(world, request, options);

    await world.device.until((each) => each.type === "task_key" && each.state === "closed" && each.code === "refused", WAIT_MS);
    expect(taskKeys(world.device).some((each) => each.state === "held")).toBe(false);
    expect(await rows(world.person)).toEqual([]);
  });

  it("closes the request when the person declines on the device, and holds nothing", async () => {
    const world = await setUp();
    const conversation = scriptedModel([{ commands: [START] }, { text: ["On it."] }]);
    use(conversation, scriptedModel([{ stall: true }]));
    const request = await started(world, conversation);

    world.device.send({ type: "intent_decline", requestId: request.requestId ?? "" });

    await world.device.until((each) => each.type === "task_key" && each.state === "closed" && each.code === "declined", WAIT_MS);
    expect(await rows(world.person)).toEqual([]);
  });
});

describe("who may make the phone ask", { timeout: FLOW_MS }, () => {
  it("asks only the devices open at the start, and a device that connects after is asked nothing", async () => {
    const world = await setUp();
    const other = await reconnect(world.person);
    const conversation = scriptedModel([{ commands: [START] }, { text: ["On it."] }]);
    use(conversation, scriptedModel([{ stall: true }]));
    const request = await started(world, conversation);
    await other.until((each) => each.type === "task_key" && each.state === "open", WAIT_MS);

    const later = await reconnect(world.person);
    expect(taskKeys(later)).toEqual([]);
    expect(request.state).toBe("open");
  });

  it("closes a request when its minutes pass, and an intent that comes after is told so and holds nothing", async () => {
    const world = await setUp();
    const conversation = scriptedModel([{ commands: [START] }, { text: ["On it."] }]);
    use(conversation, scriptedModel([{ stall: true }]));
    const request = await started(world, conversation);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 6 * MINUTE);

    await fire(world.person);

    await world.device.until(
      (each) => each.type === "task_key" && each.state === "closed" && each.code === "expired" && each.requestId === request.requestId,
      WAIT_MS,
    );
    expect(await rows(world.person)).toEqual([]);
    const before = taskKeys(world.device).filter((each) => each.state === "closed").length;
    answers(world, request);
    await vi.waitFor(() => expect(taskKeys(world.device).filter((each) => each.state === "closed")).toHaveLength(before + 1), { timeout: WAIT_MS });
    expect(taskKeys(world.device).some((each) => each.state === "held")).toBe(false);
    expect(await rows(world.person)).toEqual([]);
  });

  it("refuses an intent that comes after the five minutes by its own check, before any alarm has closed the request", async () => {
    const world = await setUp();
    const conversation = scriptedModel([{ commands: [START] }, { text: ["On it."] }]);
    use(conversation, scriptedModel([{ stall: true }]));
    const request = await started(world, conversation);
    // Time passes and no alarm runs: the request is still open in the desk's own rows when the intent comes.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 6 * MINUTE);
    expect(await rows(world.person)).toMatchObject([{ state: "asked" }]);

    answers(world, request);

    await world.device.until((each) => each.type === "task_key" && each.state === "closed" && each.code === "expired", WAIT_MS);
    expect(taskKeys(world.device).some((each) => each.state === "held")).toBe(false);
    expect(await rows(world.person)).toMatchObject([{ state: "asked", intent: null }]);
  });

  it("tells the second device to answer that its request is over, and holds the first's intent alone", async () => {
    const world = await setUp();
    const other = await reconnect(world.person);
    const conversation = scriptedModel([{ commands: [START] }, { text: ["On it."] }]);
    use(conversation, scriptedModel([{ stall: true }]));
    const request = await started(world, conversation);
    const second = await other.until((each) => each.type === "task_key" && each.state === "open", WAIT_MS);
    expect((second.frame as TaskKeyFrame).requestId).toBe(request.requestId);

    const first = answers(world, request);
    await other.until((each) => each.type === "task_key" && each.state === "closed" && each.code === "taken", WAIT_MS);
    const late = world.person.taskIntent({ task: request.task ?? "", scopes: request.scopes ?? [] });
    world.backend.putDeposit(world.person, late);
    other.send({ type: "task_intent", requestId: request.requestId ?? "", intent: late.intent });

    // Told to that device alone: its sheet was open when the request closed, so it cancels what it signed.
    await other.until((each) => each.type === "task_key" && each.state === "closed" && each.code === "expired", WAIT_MS);
    expect(taskKeys(world.device).some((each) => each.state === "closed" && each.code === "expired")).toBe(false);
    expect(await rows(world.person)).toMatchObject([{ state: "held", intent_id: encodeBase64url(first.id) }]);
  });

  it.each([
    ["the task says it works in their accounts", START_ACCOUNTS, ["connectors", "conversation", "core"]],
    ["the task does not say so, though an account is connected", START, ["conversation", "core"]],
  ])("names the connected accounts only when %s", async (_name, command, scopes) => {
    const world = await setUp();
    await connectAccount(world.person);
    const conversation = scriptedModel([{ commands: [command] }, { text: ["On it."] }]);
    use(conversation, scriptedModel([{ stall: true }]));

    const request = await started(world, conversation);

    expect(request.scopes).toEqual(scopes);
  });
});

describe("a task with a key of its own", { timeout: FLOW_MS }, () => {
  it("goes on with no device connected, past the session's hour and a deploy, from its checkpoint", async () => {
    const world = await setUp();
    const { person, backend, device } = world;
    const conversation = scriptedModel([{ commands: [START] }, { text: ["On it."] }]);
    const task = scriptedModel([{ commands: ["sylo note list"] }, { stall: true }, { text: [ANSWER] }]);
    use(conversation, task);
    const request = await started(world, conversation);
    answers(world, request);
    await device.until((each) => each.type === "task_key" && each.state === "held", WAIT_MS);
    await vi.waitFor(() => expect(task.calls).toHaveLength(2), { timeout: WAIT_MS });

    // Every device goes, the session's hour passes, and a deploy restarts the object mid-step.
    device.close();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 70 * MINUTE);
    await runInDurableObject(syloStub(env, person.name), (_instance, state) => state.abort("deploy")).catch(() => undefined);

    // The new activation holds no session; its alarm redeems the task's key, and the task carries on after its first step instead of starting over.
    await fire(person);
    await vi.waitFor(() => expect(task.calls).toHaveLength(3), { timeout: WAIT_MS });
    expect(task.calls[2]?.messages.some((message) => message.role === "toolResult")).toBe(true);
    expect(backend.releasesLogged(person)).toHaveLength(1);

    // What it found is the task's own reply, written when the next session can seal it; the key is let go with the task. No turn of the conversation tells it.
    const next = await reconnect(person);
    // The alarm is run by the test, as the other alarms are: with the clock seventy minutes on, as it is here, the platform's real alarm is that far off.
    await vi.waitFor(
      async () => {
        await fire(person);
        expect(next.arrivals.some(({ frame }) => frame.type === "message" && frame.from === "sylo" && frame.text === ANSWER)).toBe(true);
      },
      { timeout: WAIT_MS },
    );
    expect(conversation.calls).toHaveLength(2);
    const ended = await next.until((each) => each.type === "task_key" && each.state === "ended", WAIT_MS);
    expect(ended.frame).toMatchObject({ task: request.task, run: request.run });
    await vi.waitFor(async () => expect(await rows(person)).toMatchObject([{ state: "ended" }]), { timeout: WAIT_MS });
  });

  it("holds the scopes it names and no more while it works with no session", async () => {
    const world = await setUp();
    const { person, device } = world;
    const conversation = scriptedModel([{ commands: [START] }, { text: ["On it."] }]);
    const task = scriptedModel([{ stall: true }, { stall: true }]);
    use(conversation, task);
    const request = await started(world, conversation);
    answers(world, request);
    await device.until((each) => each.type === "task_key" && each.state === "held", WAIT_MS);
    await vi.waitFor(() => expect(task.calls).toHaveLength(1), { timeout: WAIT_MS });
    device.close();
    await runInDurableObject(syloStub(env, person.name), (_instance, state) => state.abort("deploy")).catch(() => undefined);

    // The alarm returns once the task yields; this one stalls on its next step, so it is left running.
    void fire(person).catch(() => undefined);
    await vi.waitFor(() => expect(task.calls).toHaveLength(2), { timeout: WAIT_MS });

    const held = await heldScopes(person);
    expect(held.map((each) => each.scope).sort()).toEqual(["conversation", "core"]);
    // Only the task's key opens the object: no session is held, so no turn runs and it is not awake to a person.
    for (const scope of ["files", "profile", "vault", "workspace", "connectors"]) {
      expect(held.map((each) => each.scope)).not.toContain(scope);
    }
  });

  it("ends with a stop, and a cancel the device signs afterwards lets the row go", async () => {
    const world = await setUp();
    const { person, device } = world;
    const conversation = scriptedModel([{ commands: [START] }, { text: ["On it."] }]);
    const task = scriptedModel([{ stall: true }]);
    use(conversation, task);
    const request = await started(world, conversation);
    const intent = answers(world, request);
    await device.until((each) => each.type === "task_key" && each.state === "held", WAIT_MS);

    device.send({ type: "stop", runId: request.run ?? "" });

    const ended = await device.until((each) => each.type === "task_key" && each.state === "ended", WAIT_MS);
    expect(ended.frame).toMatchObject({ intent: encodeBase64url(intent.id), run: request.run });
    expect(await rows(person)).toMatchObject([{ state: "ended" }]);
    // The row stays, and is sent again to a device that was away, until a cancel naming the intent reaches the route.
    const again = await reconnect(person);
    expect(taskKeys(again).some((each) => each.state === "ended")).toBe(true);
    expect(await cancels(person, { intent: intent.id })).toBe(200);
    await vi.waitFor(
      async () => {
        const third = await reconnect(person);
        expect(taskKeys(third).some((each) => each.state === "ended")).toBe(false);
      },
      { timeout: WAIT_MS },
    );
    expect(await rows(person)).toEqual([]);
  });

  it("is never redeemed again once a cancel names its intent: no redemption reaches the Worker, restart included", async () => {
    const world = await setUp();
    const { person, backend, device } = world;
    const conversation = scriptedModel([{ commands: [START] }, { text: ["On it."] }]);
    const task = scriptedModel([{ stall: true }, { text: [ANSWER] }]);
    use(conversation, task);
    const request = await started(world, conversation);
    const intent = answers(world, request);
    await device.until((each) => each.type === "task_key" && each.state === "held", WAIT_MS);
    await vi.waitFor(() => expect(task.calls).toHaveLength(1), { timeout: WAIT_MS });
    device.close();

    // The cancel is recorded before the object restarts, so what follows is the edge's own check and not a race with the restart's alarm.
    await keyRelease.fetch("https://keyrelease.internal/test/clear");
    expect(await cancels(person, { intent: intent.id })).toBe(200);
    await runInDurableObject(syloStub(env, person.name), (_instance, state) => state.abort("deploy")).catch(() => undefined);
    await fire(person);

    // The test Worker refuses a cancelled intent too, so what the object itself sent to it is what is read: nothing.
    expect(await redemptions()).toEqual([]);
    expect(backend.releasesLogged(person)).toHaveLength(0);
    expect(task.calls).toHaveLength(1);
    expect(await heldScopes(person)).toEqual([]);
  });

  it("lets go of the release at once when a cancel names its intent while the task works under it", async () => {
    const world = await setUp();
    const { person, device } = world;
    const conversation = scriptedModel([{ commands: [START] }, { text: ["On it."] }]);
    const task = scriptedModel([{ stall: true }, { stall: true }, { stall: true }]);
    use(conversation, task);
    const request = await started(world, conversation);
    const intent = answers(world, request);
    await device.until((each) => each.type === "task_key" && each.state === "held", WAIT_MS);
    await vi.waitFor(() => expect(task.calls).toHaveLength(1), { timeout: WAIT_MS });
    device.close();
    await runInDurableObject(syloStub(env, person.name), (_instance, state) => state.abort("deploy")).catch(() => undefined);
    void fire(person).catch(() => undefined);
    await vi.waitFor(() => expect(task.calls).toHaveLength(2), { timeout: WAIT_MS });
    expect(await heldScopes(person)).not.toEqual([]);

    expect(await cancels(person, { intent: intent.id })).toBe(200);
    await runInDurableObject(syloStub(env, person.name), (instance) => instance.settleKeys(Date.now()));

    expect(await heldScopes(person)).toEqual([]);
    expect(await rows(person)).toMatchObject([{ state: "ended" }]);
  });

  it("lets a session take over: the person's next session reads the conversation and the task goes on under it", async () => {
    const world = await setUp();
    const { person, device } = world;
    const conversation = scriptedModel([{ commands: [START] }, { text: ["On it."] }]);
    const task = scriptedModel([{ stall: true }, { text: [ANSWER] }]);
    use(conversation, task);
    const request = await started(world, conversation);
    answers(world, request);
    await device.until((each) => each.type === "task_key" && each.state === "held", WAIT_MS);
    await vi.waitFor(() => expect(task.calls).toHaveLength(1), { timeout: WAIT_MS });
    device.close();
    await runInDurableObject(syloStub(env, person.name), (_instance, state) => state.abort("deploy")).catch(() => undefined);
    await fire(person);
    await vi.waitFor(() => expect(task.calls.length).toBeGreaterThan(1), { timeout: WAIT_MS });

    const next = await reconnect(person);

    await next.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text === ANSWER, WAIT_MS);
    expect(taskKeys(next).some((each) => each.state === "held" || each.state === "ended")).toBe(true);
  });
});

describe("away mode", { timeout: FLOW_MS }, () => {
  const isPlain = (call: { readonly messages: readonly unknown[] }): boolean => JSON.stringify(call.messages).includes("Plain job brief");
  const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

  it("works the keyed task alone while only its key is held: no turn and no other task until a session comes", async () => {
    const world = await setUp();
    const { person, device } = world;
    const conversation = scriptedModel([{ commands: [START] }, { text: ["On it."] }, { commands: [PLAIN] }, { text: ["Started."] }, { text: ["Hello."] }]);
    const task = scriptedModel([{ stall: true }, { stall: true }, { stall: true }, { stall: true }, { stall: true }]);
    use(conversation, task);
    const request = await started(world, conversation);
    answers(world, request);
    await device.until((each) => each.type === "task_key" && each.state === "held", WAIT_MS);
    await vi.waitFor(() => expect(task.calls).toHaveLength(1), { timeout: WAIT_MS });
    // A second task, with no key of its own, is working too while the session lasts.
    device.send({ type: "send", clientMessageId: `ask-${crypto.randomUUID()}`, text: "Do a plain job too" });
    await vi.waitFor(() => expect(task.calls.filter(isPlain)).toHaveLength(1), { timeout: WAIT_MS });

    // Every device goes and a deploy restarts the object: only the keyed task's key is redeemed. The background passes (the sweep, the feed, the ideas)
    // are asked for at every alarm, and the desks here only note that they ran: none may run while only a task's key is held (key release spec, rule 71).
    const passes = [vi.spyOn(SweepDesk.prototype, "alarm"), vi.spyOn(FeedDesk.prototype, "alarm"), vi.spyOn(IdeasDesk.prototype, "alarm")];
    for (const each of passes) {
      each.mockImplementation(async () => {});
    }
    device.close();
    await runInDurableObject(syloStub(env, person.name), (_instance, state) => state.abort("deploy")).catch(() => undefined);
    for (const each of passes) {
      each.mockClear();
    }
    limits.short = true;
    const alarm = fire(person).catch(() => undefined);
    await vi.waitFor(() => expect(task.calls.length).toBeGreaterThanOrEqual(3), { timeout: WAIT_MS });
    expect(isPlain(task.calls[2] ?? { messages: [] })).toBe(false);
    // The alarm that drove the keyed task has run to its end, passes included, and ran none of them.
    await alarm;
    limits.short = false;
    await pause(500);
    expect(passes.map((each) => each.mock.calls.length)).toEqual([0, 0, 0]);
    // The task with no key of its own does not step.
    expect(task.calls.filter(isPlain)).toHaveLength(1);
    expect((await heldScopes(person)).map((each) => each.scope).sort()).toEqual(["conversation", "core"]);

    // A device with no session sees the keyed task working and nothing else awake, and a message it sends is not answered.
    const late = await connect(person.name);
    const frames = await late.open(0, TASK_KEY_MINOR);
    expect(frames.find((frame) => frame.type === "presence")).toMatchObject({ state: "working" });
    const turns = conversation.calls.length;
    late.send({ type: "send", clientMessageId: `ask-${crypto.randomUUID()}`, text: "Anyone there?" });
    await pause(500);
    expect(conversation.calls).toHaveLength(turns);
    expect(task.calls.filter(isPlain)).toHaveLength(1);

    // A session arrives: the message is answered, the other task goes on, and the passes run at the next alarm.
    late.send(sessionFor(person, activationKeyOf(frames)));
    await vi.waitFor(() => expect(conversation.calls.length).toBeGreaterThan(turns), { timeout: WAIT_MS });
    await vi.waitFor(() => expect(task.calls.filter(isPlain).length).toBeGreaterThan(1), { timeout: WAIT_MS });
    await fire(person).catch(() => undefined);
    await vi.waitFor(() => expect(passes.map((each) => each.mock.calls.length > 0)).toEqual([true, true, true]), { timeout: WAIT_MS });
  });

  it("holds each keyed task to its own key: another task's accounts are never its, away or with a session", async () => {
    const world = await setUp();
    const { person, device } = world;
    await connectAccount(person);
    const conversation = scriptedModel([{ commands: [START_ACCOUNTS] }, { text: ["On it."] }, { commands: [START_OTHER] }, { text: ["Started."] }]);
    const task = scriptedModel([{ stall: true }, { stall: true }, { stall: true }, { stall: true }, { stall: true }, { stall: true }]);
    use(conversation, task);
    // The first names the accounts; the second does not, though it is held alongside.
    const accounts = await started(world, conversation);
    answers(world, accounts);
    await device.until((each) => each.type === "task_key" && each.state === "held", WAIT_MS);
    device.send({ type: "send", clientMessageId: `ask-${crypto.randomUUID()}`, text: "And the other pages too" });
    const second = await device.until((each) => each.type === "task_key" && each.state === "open" && each.requestId !== accounts.requestId, WAIT_MS);
    const other = second.frame as TaskKeyFrame;
    answers(world, other);
    await vi.waitFor(() => expect(taskKeys(device).filter((each) => each.state === "held")).toHaveLength(2), { timeout: WAIT_MS });
    expect(accounts.scopes).toContain("connectors");
    expect(other.scopes).not.toContain("connectors");

    // Every device goes and a deploy restarts the object: both keys are redeemed, and the accounts' release names `connectors`.
    device.close();
    await runInDurableObject(syloStub(env, person.name), (_instance, state) => state.abort("deploy")).catch(() => undefined);
    void fire(person).catch(() => undefined);
    await vi.waitFor(async () => expect((await heldScopes(person)).map((each) => each.scope)).toContain("connectors"), { timeout: WAIT_MS });
    await vi.waitFor(async () => expect(await rows(person)).toHaveLength(2), { timeout: WAIT_MS });

    // Away, the task that named the accounts reaches them; the other does not, though the release naming them is held.
    expect(await keyUse(person, accounts.run)).toContain("connectors");
    expect(await keyUse(person, other.run)).not.toContain("connectors");
    expect(await keyUse(person, other.run)).toEqual(expect.arrayContaining(["conversation", "core"]));
    // A run that holds no key of its own is held to none.
    expect(await keyUse(person, "no-such-run")).toEqual([]);

    // A session comes: the turn and the work that is no task's are not served by either task's key, and the other task still is not served the accounts'.
    const next = await reconnect(person);
    await next.drain();
    expect(await keyUse(person, other.run)).not.toContain("connectors");
    expect(await keyUse(person, undefined)).not.toContain("connectors");
    expect(await keyUse(person, accounts.run)).toContain("connectors");
  });

  it("a task started without --accounts is served no account through another task's release at the run site", async () => {
    const world = await setUp();
    const { person, device } = world;
    await connectAccount(person);
    const conversation = scriptedModel([{ commands: [START_ACCOUNTS] }, { text: ["On it."] }, { commands: [START_OTHER] }, { text: ["Started."] }]);
    const mine = scriptedModel([{ stall: true }, { stall: true }, { stall: true }, { stall: true }]);
    const others = scriptedModel([{ stall: true }, { commands: ["sylo mail search --query invoice"] }, { stall: true }, { stall: true }]);
    const task: ScriptedModel = {
      calls: [],
      streamFn: (m, c, o) => (JSON.stringify(c.messages).includes("Look at the other pages") ? others : mine).streamFn(m, c, o),
    };
    use(conversation, task);
    const accounts = await started(world, conversation);
    answers(world, accounts);
    await device.until((each) => each.type === "task_key" && each.state === "held", WAIT_MS);
    device.send({ type: "send", clientMessageId: `ask-${crypto.randomUUID()}`, text: "And the other pages too" });
    const second = await device.until((each) => each.type === "task_key" && each.state === "open" && each.requestId !== accounts.requestId, WAIT_MS);
    answers(world, second.frame as TaskKeyFrame);
    await vi.waitFor(() => expect(taskKeys(device).filter((each) => each.state === "held")).toHaveLength(2), { timeout: WAIT_MS });
    const seen: { scope: string; given: string; got: string | undefined }[] = [];
    const real = SyloKeys.prototype.liveFor;
    vi.spyOn(SyloKeys.prototype, "liveFor").mockImplementation(function (this: SyloKeys, scope, as) {
      const got = real.call(this, scope, as);
      if (scope === "connectors") {
        seen.push({ scope, given: as === undefined ? "none" : String(as.release), got: got?.idText });
      }
      return got;
    });
    device.close();
    await runInDurableObject(syloStub(env, person.name), (_instance, state) => state.abort("deploy")).catch(() => undefined);
    void fire(person).catch(() => undefined);
    await vi.waitFor(() => expect(others.calls.length).toBeGreaterThanOrEqual(2), { timeout: WAIT_MS });
    await vi.waitFor(() => expect(seen.length).toBeGreaterThan(0), { timeout: WAIT_MS });
    await new Promise((resolve) => setTimeout(resolve, 1000));
    const keyed = await rows(person);
    const otherRelease = String(keyed.find((r) => !String(r.scopes).includes("connectors"))?.intent_id);
    const accountsRelease = String(keyed.find((r) => String(r.scopes).includes("connectors"))?.intent_id);
    // The other task's command asks under its own key, and is served nothing; no look made for it is served the accounts' release.
    await vi.waitFor(() => expect(others.calls.length).toBeGreaterThanOrEqual(3), { timeout: 40_000 });
    expect(seen.filter((each) => each.given === otherRelease).length).toBeGreaterThan(0);
    expect(seen.filter((each) => each.given !== "none").every((each) => each.got === undefined)).toBe(true);
    expect(JSON.stringify(others.calls[2]?.messages.at(-1) ?? null)).not.toContain(accountsRelease);
  });

  it("ends the key when its intent reaches its end while the task works: the release is dropped and the devices told", async () => {
    const world = await setUp();
    const { person, device } = world;
    const conversation = scriptedModel([{ commands: [START] }, { text: ["On it."] }]);
    const task = scriptedModel([{ stall: true }, { stall: true }, { stall: true }]);
    use(conversation, task);
    const request = await started(world, conversation);
    const intent = answers(world, request, { exp: Date.now() + 90 * MINUTE });
    await device.until((each) => each.type === "task_key" && each.state === "held", WAIT_MS);
    await vi.waitFor(() => expect(task.calls).toHaveLength(1), { timeout: WAIT_MS });
    device.close();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 70 * MINUTE);
    await runInDurableObject(syloStub(env, person.name), (_instance, state) => state.abort("deploy")).catch(() => undefined);
    void fire(person).catch(() => undefined);
    await vi.waitFor(() => expect(task.calls).toHaveLength(2), { timeout: WAIT_MS });
    expect(await heldScopes(person)).not.toEqual([]);

    // Its end comes while the task is working.
    vi.setSystemTime(Date.now() + 25 * MINUTE);
    await runInDurableObject(syloStub(env, person.name), (instance) => instance.settleKeys(Date.now()));

    expect(await heldScopes(person)).toEqual([]);
    expect(await rows(person)).toMatchObject([{ state: "ended", intent: null, intent_id: encodeBase64url(intent.id) }]);
    const next = await reconnect(person);
    const ended = await next.until((each) => each.type === "task_key" && each.state === "ended", WAIT_MS);
    expect(ended.frame).toMatchObject({ run: request.run, intent: encodeBase64url(intent.id) });
    expect(taskKeys(next).some((each) => each.state === "held")).toBe(false);
  });
});

describe("an idle keyed task", { timeout: FLOW_MS }, () => {
  it("is not redeemed for while it waits on the person, and the object is sealed again after the idle tail", async () => {
    const world = await setUp();
    const { person, backend, device } = world;
    const conversation = scriptedModel([{ commands: [START] }, { text: ["On it."] }]);
    const task = scriptedModel([{ commands: ["sylo task ask --question 'Which pages?'"] }, { text: [ANSWER] }]);
    use(conversation, task);
    const request = await started(world, conversation);
    answers(world, request);
    await device.until((each) => each.type === "task_key" && each.state === "held", WAIT_MS);
    // The task asked its question and waits on the person: the object says so (a run that is `waiting`) before the keys are looked at. The key held is no sign of
    // it: a task that has not yet taken its first step has work, and is rightly redeemed for, which is not what this test is about.
    await device.until((each) => each.type === "run_update" && each.runId === request.run && each.state === "waiting", WAIT_MS);
    // While the session lasts the alarm redeems a held key whatever its task waits on, once, and `taken` asks for that alarm at once: whether it comes before
    // the keys are dropped below is the machine's speed. A redemption under way when they are dropped lands after, and reads as one made for a task that waits.
    // Running the alarm here settles it first (a redemption under way is the one it awaits), so the keys go with no redemption in flight.
    await fire(person);
    // The person goes away: the keys stay while a device is connected, and go the idle tail after the last one closes; the task's own after the session's.
    device.close();
    await device.closed;
    await vi.waitFor(async () => expect(await asleep(person)).toBe(false), { timeout: WAIT_MS });
    expect(await heldScopes(person)).toEqual([]);

    // Nothing is redeemed for a task that waits on the person, however often the alarm comes.
    const before = backend.releasesLogged(person).length;
    await fire(person);
    await fire(person);
    expect(backend.releasesLogged(person)).toHaveLength(before);
    expect(await heldScopes(person)).toEqual([]);
  });
});
