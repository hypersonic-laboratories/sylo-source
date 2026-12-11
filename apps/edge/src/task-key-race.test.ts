// A task key whose redemption is still on its way when the object seals, a device is removed, the intent is cancelled, a move begins, or the task goes idle or
// ends, is never held or used (key release spec, rules 71 and 72). The Worker answers a redemption and the answer lands late: the test Worker keeps the answer back
// (`/test/hold-redeems`), the thing under test happens meanwhile, and the answer is let through (`/test/release-redeems`). Each test would hold a release it should
// not on a build that looks at the key before the redemption and never again after it.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { type ScriptedModel, scriptedModel, splitModel } from "@sylo/loop/testing";
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { ServerFrame, TaskKeyFrame } from "@sylo/protocol/client/frames";
import { TASK_KEY_MINOR } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { syloStub } from "./sylo.ts";
import { IDLE_TAIL_MS } from "./sylo-timing.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

const keyRelease = (env as unknown as { readonly KEYRELEASE: Fetcher }).KEYRELEASE;
const MINUTE = 60_000;
const WAIT_MS = 15_000;
const FLOW_MS = 90_000;
const START = "sylo task start --long --accounts --title 'Watch the pages' --brief 'Keep at it and tell me what changed.'";
const ASK = "sylo task ask --question 'Which pages?'";
const ANSWER = "The pages have not changed.";
const MOVE_KEY = "move.state";

const test = (name: string, body: () => Promise<void>) => it(name, { timeout: FLOW_MS }, body);

afterEach(async () => {
  await letGo();
  await call("current-worker");
  vi.restoreAllMocks();
});

interface World {
  readonly person: TestPerson;
  readonly backend: TestBackend;
  readonly device: Device;
  /** A second device of the person's, which signs the task intent when the test removes the device that signed it. */
  readonly laptop: ReturnType<TestPerson["join"]> | undefined;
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

async function setUp(options: { readonly laptop?: boolean } = {}): Promise<World> {
  const person = new TestPerson();
  parkedFor = person.account;
  const laptop = options.laptop === true ? person.join() : undefined;
  const backend = new TestBackend(person);
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    return url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(new Request(input, init)) : real(input, init);
  });
  await keyRelease.fetch("https://keyrelease.internal/test/up");
  await keyRelease.fetch("https://keyrelease.internal/test/clear");
  const device = await connect(person.name);
  device.send(sessionFor(person, activationKeyOf(await device.open(0, TASK_KEY_MINOR))));
  await device.drain();
  // The object's first alarm has begun: the tests below are of what the alarms do, so nothing here is driven by the hosted drive a restarted object runs
  // until then (`restart-drive.test.ts`), which would redeem a keyed task's key at an alarm of the first instance that these tests do not expect.
  await fire(person);
  // An account is connected, so a task started with `--accounts` names `connectors`, which no session of the test names: the scope tells a task's release from a session's.
  await runInDurableObject(syloStub(env, person.name), (_instance, state) => {
    state.storage.sql.exec(
      "INSERT OR REPLACE INTO connections (id, version, envelope, pending, connector, backend, lapsed) VALUES ('c-1', 1, x'01', 0, 'gmail', 'native', 0)",
    );
  });
  return { person, backend, device, laptop };
}

const call = (path: string) => keyRelease.fetch(`https://keyrelease.internal/test/${path}`);

/** From now on a redemption's answer is kept back by the test Worker, until `land`. */
async function hold(): Promise<void> {
  await call("hold-redeems");
  // Answers a test before this one left kept back, or still on their way out, are not this test's.
  parkedBefore = await parkedNow();
}

let parkedBefore = 0;
/** The account whose answers kept back a test counts. */
let parkedFor: Uint8Array = new Uint8Array();

async function parkedNow(): Promise<number> {
  return ((await (await call(`held?account=${encodeBase64url(parkedFor)}`)).json()) as { parked: number }).parked;
}

/**
 * From now on the test Worker answers as one from before it put its receipts in the Unlock Log itself (key release spec, rule 31): its answer lacks `logged`, and the
 * backend takes nothing from it. The object logs the release, as it did (rule 48).
 */
async function olderWorker(backend: TestBackend): Promise<void> {
  await call("older-worker");
  backend.workerLogs = false;
}

/** Lets the answers kept back through, and keeps back the next ones: a redemption asked for again meanwhile waits, so what is read afterwards is the first answer's doing alone. */
async function land(): Promise<void> {
  await call("release-redeems");
  await call("hold-redeems");
}

async function letGo(): Promise<void> {
  await call("release-redeems").catch(() => undefined);
}

async function waitParked(count: number): Promise<void> {
  await vi.waitFor(async () => expect((await parkedNow()) - parkedBefore).toBe(count), { timeout: WAIT_MS });
}

function use(conversation: ScriptedModel, task: ScriptedModel): void {
  model.streamFn = splitModel(conversation, task);
}

async function started(world: World, conversation: ScriptedModel): Promise<TaskKeyFrame> {
  world.device.send({ type: "send", clientMessageId: `ask-${crypto.randomUUID()}`, text: "Keep an eye on the pages for me" });
  const { frame } = await world.device.until((each) => each.type === "task_key" && each.state === "open", WAIT_MS);
  expect(conversation.calls.length).toBeGreaterThan(0);
  return frame as TaskKeyFrame;
}

/** Signs the request as the app does, with `laptop` when given, and sends it, the deposit put first. */
function answers(world: World, request: TaskKeyFrame, signer?: ReturnType<TestPerson["join"]>) {
  const intent = world.person.taskIntent(
    { ...(request.task === undefined ? {} : { task: request.task }), ...(request.scopes === undefined ? {} : { scopes: request.scopes }) },
    signer === undefined ? {} : { device: signer },
  );
  world.backend.putDeposit(world.person, intent);
  world.device.send({ type: "task_intent", requestId: request.requestId ?? "", intent: intent.intent });
  return intent;
}

async function fire(person: TestPerson): Promise<void> {
  await runInDurableObject(syloStub(env, person.name), async (instance) => {
    await instance.alarm();
  });
}

function heldScopes(person: TestPerson): Promise<readonly { readonly scope: string; readonly epoch: number }[]> {
  return runInDurableObject(syloStub(env, person.name), (instance) => instance.heldScopes());
}

function rows(person: TestPerson): Promise<Record<string, SqlStorageValue>[]> {
  return runInDurableObject(syloStub(env, person.name), (_instance, state) => state.storage.sql.exec("SELECT * FROM task_keys").toArray());
}

async function asleep(person: TestPerson): Promise<boolean> {
  return runInDurableObject(syloStub(env, person.name), (instance) => instance.settleKeys(Date.now() + IDLE_TAIL_MS + MINUTE));
}

async function edgeCancel(person: TestPerson, body: { readonly cancel?: Uint8Array; readonly head?: Uint8Array }): Promise<Response> {
  const sent = {
    ...(body.cancel === undefined ? {} : { cancel: encodeBase64url(body.cancel) }),
    ...(body.head === undefined ? {} : { head: encodeBase64url(body.head) }),
  };
  const request = new Request(`https://edge.example.com/v1/cancel/${encodeBase64url(person.account)}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(sent),
  });
  const worker = (await import("./main.ts")).default;
  return worker.fetch(request, env as unknown as Parameters<typeof worker.fetch>[1]);
}

/** The scopes only a task's release holds in these tests: the session names conversation and core alone. */
const taskOnly = (held: readonly { readonly scope: string }[]) => held.filter((each) => each.scope === "connectors");

/**
 * A keyed task, its device gone and the object restarted with no keys: the alarm redeems the task's key, and the Worker's answer is kept back. Returns the alarm,
 * which ends when the redemption has come to what it comes to.
 */
async function redeemingAway(world: World, task: ScriptedModel, signer?: ReturnType<TestPerson["join"]>) {
  const conversation = scriptedModel([{ commands: [START] }, { text: ["On it."] }]);
  use(conversation, task);
  const request = await started(world, conversation);
  const intent = answers(world, request, signer);
  await world.device.until((each) => each.type === "task_key" && each.state === "held", WAIT_MS);
  await vi.waitFor(() => expect(task.calls).toHaveLength(1), { timeout: WAIT_MS });
  world.device.close();
  await runInDurableObject(syloStub(env, world.person.name), (_instance, state) => state.abort("deploy")).catch(() => undefined);
  await hold();
  const alarm = fire(world.person);
  // A test that evicts the object before the alarm ends makes it reject: a rejection nobody has looked at yet is not the test's failure.
  alarm.catch(() => undefined);
  await waitParked(1);
  expect(await heldScopes(world.person)).toEqual([]);
  return { alarm, intent, request };
}

describe("a task key's redemption that lands late", () => {
  test("is not held when the object sealed meanwhile", async () => {
    const world = await setUp();
    const { person } = world;
    const task = scriptedModel([{ stall: true }, { stall: true }, { stall: true }]);
    const { alarm } = await redeemingAway(world, task);

    // The idle tail passes with no keys held: the object is sealed (presence `sleeping`) while the answer is on its way.
    await asleep(person);
    await land();
    await alarm;

    expect(await heldScopes(person)).toEqual([]);
    expect(task.calls).toHaveLength(1);
    // The Worker answered, so its receipt is in the Unlock Log though the release was never used (key release spec, rule 37).
    await vi.waitFor(() => expect(world.backend.releasesLogged(person)).toHaveLength(1), { timeout: WAIT_MS });
  });

  test("is not held when the device that signed the intent was removed meanwhile, and the key ends", async () => {
    const world = await setUp({ laptop: true });
    const { person, laptop } = world;
    const task = scriptedModel([{ stall: true }, { stall: true }, { stall: true }]);
    const { alarm } = await redeemingAway(world, task, laptop);

    expect((await edgeCancel(person, { head: person.remove(laptop as NonNullable<typeof laptop>) })).status).toBe(200);
    await land();
    await alarm;

    expect(await heldScopes(person)).toEqual([]);
    expect(task.calls).toHaveLength(1);
    // The Worker answered, so its receipt is in its chain, and the backend takes the entry of a release made before the device was removed (backend API spec, rule
    // 26): the person's devices find every receipt in the log and show no release missing (key release spec, rules 37 and 72). It was never used.
    await vi.waitFor(() => expect(world.backend.releasesLogged(person)).toHaveLength(1), { timeout: WAIT_MS });
    // What the removed device signed is let go of: the row ended, with no intent left to redeem.
    await vi.waitFor(async () => expect(await rows(person)).toMatchObject([{ state: "ended", intent: null }]), { timeout: WAIT_MS });
  });

  test("is not held when the intent was cancelled meanwhile, and the key ends", async () => {
    const world = await setUp();
    const { person } = world;
    const task = scriptedModel([{ stall: true }, { stall: true }, { stall: true }]);
    const { alarm, intent } = await redeemingAway(world, task);

    // The statement is recorded at once; the rest of its handling waits behind the alarm's redemption in the object's order.
    const cancelled = edgeCancel(person, { cancel: person.cancel({ intent: intent.id }) });
    await vi.waitFor(
      async () =>
        expect(
          await runInDurableObject(syloStub(env, person.name), (_i, state) => state.storage.sql.exec("SELECT * FROM cancel_records").toArray()),
        ).not.toEqual([]),
      { timeout: WAIT_MS },
    );
    await land();
    await alarm;
    expect((await cancelled).status).toBe(200);

    expect(await heldScopes(person)).toEqual([]);
    expect(task.calls).toHaveLength(1);
    // The Worker answered, so its receipt is in its chain, and the backend takes the entry of a release made before the cancel (backend API spec, rule 26), as the
    // test backend does by the same rule: the devices find it in the log though the release was never used (key release spec, rule 37).
    await vi.waitFor(() => expect(world.backend.releasesLogged(person)).toHaveLength(1), { timeout: WAIT_MS });
    await vi.waitFor(async () => expect(await rows(person)).toMatchObject([{ state: "ended" }]), { timeout: WAIT_MS });
  });

  test("is not held when a move to the computer began meanwhile", async () => {
    const world = await setUp();
    const { person } = world;
    const task = scriptedModel([{ stall: true }, { stall: true }, { stall: true }]);
    const { alarm } = await redeemingAway(world, task);

    await runInDurableObject(syloStub(env, person.name), (_instance, state) => {
      state.storage.kv.put(MOVE_KEY, { id: "move", statement: "move", to: "computer", exp: Date.now() + 60 * MINUTE, began: Date.now() });
    });
    await land();
    await alarm;

    expect(await heldScopes(person)).toEqual([]);
    expect(task.calls).toHaveLength(1);
    // The Worker answered, so its receipt is in the Unlock Log though the release was never used (key release spec, rule 37).
    await vi.waitFor(() => expect(world.backend.releasesLogged(person)).toHaveLength(1), { timeout: WAIT_MS });
  });
});

describe("a task key already held", () => {
  test("is let go of, and its row ended, when the device that signed its intent is removed", async () => {
    const world = await setUp({ laptop: true });
    const { person, laptop } = world;
    const task = scriptedModel([{ stall: true }, { stall: true }, { stall: true }]);
    const { alarm } = await redeemingAway(world, task, laptop);
    // The answer lands and the task goes on under it, with no session held.
    await call("release-redeems");
    await alarm;
    await vi.waitFor(async () => expect(taskOnly(await heldScopes(person))).not.toEqual([]), { timeout: WAIT_MS });
    await vi.waitFor(() => expect(task.calls.length).toBeGreaterThan(1), { timeout: WAIT_MS });

    expect((await edgeCancel(person, { head: person.remove(laptop as NonNullable<typeof laptop>) })).status).toBe(200);

    await vi.waitFor(async () => expect(await heldScopes(person)).toEqual([]), { timeout: WAIT_MS });
    await vi.waitFor(async () => expect(await rows(person)).toMatchObject([{ state: "ended", intent: null }]), { timeout: WAIT_MS });
  });
});

describe("a task key while the person's session is held", () => {
  /** A keyed task that works, its key redeemed for under the session (the awake timer's look at the keys), the Worker's answer kept back. */
  async function redeemingWithSession(task: ScriptedModel) {
    const world = await setUp();
    const conversation = scriptedModel([{ commands: [START] }, { text: ["On it."] }]);
    use(conversation, task);
    await hold();
    const request = await started(world, conversation);
    const intent = answers(world, request);
    await world.device.until((each) => each.type === "task_key" && each.state === "held", WAIT_MS);
    await vi.waitFor(() => expect(task.calls).toHaveLength(1), { timeout: WAIT_MS });
    void fire(world.person).catch(() => undefined);
    await waitParked(1);
    return { world, request, intent };
  }

  test("is not held when the task began to wait on the person while its answer was on its way, and the object sealed after the idle tail", async () => {
    const gate = Promise.withResolvers<void>();
    const task = scriptedModel([{ commands: [ASK], hold: gate.promise }, { text: [ANSWER] }]);
    const { world } = await redeemingWithSession(task);
    const { person, device } = world;

    gate.resolve();
    await device.until((each) => each.type === "run_update" && each.state === "waiting", WAIT_MS);
    // The task is idle from the moment it waits (rule 71), whether or not the object seals: the answer that lands is not held.
    await vi.waitFor(async () => expect(await rows(person)).toMatchObject([{ state: "held", idle: 1 }]), { timeout: WAIT_MS });
    // The keys are held while a device is connected: the idle tail runs only once the last connection has closed.
    device.close();
    await device.closed;
    expect(await asleep(person)).toBe(false);
    await land();
    await fire(person);

    expect(taskOnly(await heldScopes(person))).toEqual([]);
    expect(await heldScopes(person)).toEqual([]);
    expect(task.calls).toHaveLength(1);
  });

  test("is not held when the task began to wait on the person while its answer was on its way, with no seal", async () => {
    const gate = Promise.withResolvers<void>();
    const task = scriptedModel([{ commands: [ASK], hold: gate.promise }, { text: [ANSWER] }]);
    const { world } = await redeemingWithSession(task);
    const { person, device } = world;

    gate.resolve();
    await device.until((each) => each.type === "run_update" && each.state === "waiting", WAIT_MS);
    await land();
    await fire(person);

    expect(taskOnly(await heldScopes(person))).toEqual([]);
    // The Worker answered, so its receipt is in the Unlock Log though the release was never used (key release spec, rule 37).
    await vi.waitFor(() => expect(world.backend.releasesLogged(person)).toHaveLength(1), { timeout: WAIT_MS });
  });

  test("is not held when the task ended while its answer was on its way", async () => {
    const task = scriptedModel([{ stall: true }, { stall: true }]);
    const { world, request } = await redeemingWithSession(task);
    const { person, device } = world;

    device.send({ type: "stop", runId: request.run ?? "" });
    await device.until((each) => each.type === "task_key" && each.state === "ended", WAIT_MS);
    await land();
    await fire(person);

    expect(taskOnly(await heldScopes(person))).toEqual([]);
    // The Worker answered, so its receipt is in the Unlock Log though the release was never used (key release spec, rule 37).
    await vi.waitFor(() => expect(world.backend.releasesLogged(person)).toHaveLength(1), { timeout: WAIT_MS });
    expect(await rows(person)).toMatchObject([{ state: "ended" }]);
  });
});

describe("a task that waits on the person is never redeemed for", () => {
  async function waitingKeyed(gated: boolean) {
    const world = await setUp();
    const { device } = world;
    const conversation = scriptedModel([{ commands: [START] }, { text: ["On it."] }]);
    const gate = Promise.withResolvers<void>();
    const task = scriptedModel([gated ? { commands: [ASK], hold: gate.promise } : { commands: [ASK] }, { text: [ANSWER] }]);
    use(conversation, task);
    const request = await started(world, conversation);
    answers(world, request);
    await device.until((each) => each.type === "task_key" && each.state === "held", WAIT_MS);
    gate.resolve();
    await device.until((each) => each.type === "run_update" && each.state === "waiting", WAIT_MS);
    await new Promise((resolve) => setTimeout(resolve, 1000));
    return world;
  }

  test("when it asked before its key was taken", async () => {
    const world = await waitingKeyed(false);
    const { person } = world;
    expect(await rows(person)).toMatchObject([{ state: "held", idle: 1 }]);

    await fire(person);
    await new Promise((resolve) => setTimeout(resolve, 1000));

    expect(world.backend.releasesLogged(person)).toHaveLength(0);
    expect(taskOnly(await heldScopes(person))).toEqual([]);
  });

  test("when a session comes again while it waits", async () => {
    const world = await waitingKeyed(true);
    const { person } = world;
    await vi.waitFor(async () => expect(await rows(person)).toMatchObject([{ state: "held", idle: 1 }]), { timeout: WAIT_MS });
    const before = world.backend.releasesLogged(person).length;

    const second = await connect(person.name);
    second.send(sessionFor(person, activationKeyOf(await second.open(0, TASK_KEY_MINOR))));
    await second.drain();
    await new Promise((resolve) => setTimeout(resolve, 500));
    await fire(person);
    await new Promise((resolve) => setTimeout(resolve, 1000));

    expect(await rows(person)).toMatchObject([{ state: "held", idle: 1 }]);
    expect(world.backend.releasesLogged(person)).toHaveLength(before);
    expect(taskOnly(await heldScopes(person))).toEqual([]);
  });
});

describe("a release's entry, made by the Worker before it answers", () => {
  const stateOfWorker = async (person: TestPerson) =>
    (await (await keyRelease.fetch(`https://keyrelease.internal/v1/state/${encodeBase64url(person.account)}`)).json()) as {
      receipts?: { seq: number; id: string };
    };
  const taskLogs = (person: TestPerson) =>
    runInDurableObject(syloStub(env, person.name), (_instance, state) => state.storage.sql.exec("SELECT * FROM task_logs").toArray());

  test("is in the Unlock Log when the object is evicted the moment the Worker has answered, with nothing of the object's to log it", async () => {
    const world = await setUp();
    const { person, backend } = world;
    const task = scriptedModel([{ stall: true }, { stall: true }, { stall: true }]);
    const { alarm } = await redeemingAway(world, task);

    // The Worker has answered, its answer on the way. The object is evicted before it takes the answer, and never keeps or logs anything of it.
    await runInDurableObject(syloStub(env, person.name), (_instance, state) => state.abort("deploy")).catch(() => undefined);
    await land();
    await alarm.catch(() => undefined);

    // Every receipt the Worker made is in the log, the one the evicted object never took among them, and the object owes nothing.
    const loggedNow = () => backend.releasesLogged(person).map((receipt) => person.crypto.decodeObject("receipt", receipt));
    // (The Worker may still be finishing the redemption the evicted object asked for when the answer is let through, under load: the log is waited for, not the object.)
    await vi.waitFor(() => expect(loggedNow().map((each) => (each.ok ? each.object.seq : 0))).toEqual([1, 2]), { timeout: WAIT_MS });
    const logged = loggedNow();
    expect(await taskLogs(person)).toEqual([]);
    // What the devices are told the Worker's chain stands at is the newest of them, which the log holds: no release missing, no warning.
    const newest = logged.at(-1);
    await vi.waitFor(
      async () => expect((await stateOfWorker(person)).receipts).toEqual({ seq: 2, id: encodeBase64url(newest?.ok ? newest.id : new Uint8Array()) }),
      { timeout: WAIT_MS },
    );
  });

  test("is made before the answer, so a backend that cannot log gives the object no release and the devices no receipt to look for", async () => {
    const world = await setUp();
    const { person, backend } = world;
    const task = scriptedModel([{ stall: true }, { stall: true }, { stall: true }]);
    backend.releaseOutage = "unavailable";
    const { alarm } = await redeemingAway(world, task);
    await letGo();
    await alarm;

    expect(await heldScopes(person)).toEqual([]);
    expect(backend.releasesLogged(person)).toEqual([]);
    expect((await stateOfWorker(person)).receipts).toBeUndefined();

    // The backend is back: the receipt the Worker made is logged, then answered as the kept one, and the key is held and the task goes on under it.
    backend.releaseOutage = undefined;
    await runInDurableObject(syloStub(env, person.name), (_instance, state) => state.storage.sql.exec("UPDATE task_keys SET retry_at = 0"));
    const again = fire(person).catch(() => undefined);
    await vi.waitFor(async () => expect(taskOnly(await heldScopes(person)).length).toBeGreaterThan(0), { timeout: WAIT_MS });
    expect(backend.releasesLogged(person).length).toBeGreaterThan(0);
    expect((await stateOfWorker(person)).receipts?.seq).toBe(backend.releasesLogged(person).length);
    expect(await taskLogs(person)).toEqual([]);
    // The stalled task is let go of: the object restarts.
    await runInDurableObject(syloStub(env, person.name), (_instance, state) => state.abort("deploy")).catch(() => undefined);
    await again;
  });
});

describe("an entry the Unlock Log still owes", () => {
  interface Owed {
    readonly logged: number;
    readonly kept: { readonly sent: number; readonly outages: number; readonly next: number; readonly since: number };
  }

  async function owedOf(person: TestPerson): Promise<Owed[]> {
    const found = await runInDurableObject(syloStub(env, person.name), (_instance, state) =>
      state.storage.sql.exec("SELECT body, logged FROM task_logs").toArray(),
    );
    return found.map((row) => ({ logged: Number(row.logged), kept: JSON.parse(new TextDecoder().decode(row.body as ArrayBuffer)) }));
  }

  /** Brings the time of every entry owed to now, as the wait would. */
  async function dueNow(person: TestPerson): Promise<void> {
    await runInDurableObject(syloStub(env, person.name), (_instance, state) => {
      for (const row of state.storage.sql.exec("SELECT receipt, body FROM task_logs WHERE logged = 0").toArray()) {
        const kept = JSON.parse(new TextDecoder().decode(row.body as ArrayBuffer));
        state.storage.sql.exec("UPDATE task_logs SET body = ? WHERE receipt = ?", new TextEncoder().encode(JSON.stringify({ ...kept, next: 0 })), row.receipt);
      }
    });
  }

  const alarmOf = (person: TestPerson) => runInDurableObject(syloStub(env, person.name), (_instance, state) => state.storage.getAlarm());

  /** A release the key never used, its intent cancelled while the answer was on its way, and the backend down when its entry is made. */
  async function cancelledWhileDown() {
    const world = await setUp();
    const { person } = world;
    await olderWorker(world.backend);
    const task = scriptedModel([{ stall: true }, { stall: true }, { stall: true }]);
    const { alarm, intent } = await redeemingAway(world, task);
    world.backend.logOutage = "unavailable";
    const cancelled = edgeCancel(person, { cancel: person.cancel({ intent: intent.id }) });
    await vi.waitFor(
      async () =>
        expect(
          await runInDurableObject(syloStub(env, person.name), (_i, state) => state.storage.sql.exec("SELECT * FROM cancel_records").toArray()),
        ).not.toEqual([]),
      { timeout: WAIT_MS },
    );
    await land();
    await alarm;
    expect((await cancelled).status).toBe(200);
    await vi.waitFor(async () => expect(await owedOf(person)).toMatchObject([{ logged: 0 }]), { timeout: WAIT_MS });
    expect(world.backend.releasesLogged(person)).toHaveLength(0);
    return world;
  }

  test("is sent again by the alarm that was set for it, once its key has ended, and the backend takes it under the intent cancelled since", async () => {
    const world = await cancelledWhileDown();
    const { person, backend } = world;
    // Nothing else is due: the alarm is there for the entry, at its wait.
    const [owed] = await owedOf(person);
    expect(owed?.kept.outages).toBeGreaterThanOrEqual(1);
    const at = await alarmOf(person);
    expect(at).not.toBeNull();
    expect(at ?? 0).toBeLessThanOrEqual((owed?.kept.next ?? 0) + 1000);
    // The key's row is gone too, as the sync deletes an ended key whose cancel is recorded: the entry names its intent itself.
    await runInDurableObject(syloStub(env, person.name), (_instance, state) => state.storage.sql.exec("DELETE FROM task_keys"));

    backend.logOutage = undefined;
    await dueNow(person);
    await fire(person);

    await vi.waitFor(() => expect(backend.releasesLogged(person)).toHaveLength(1), { timeout: WAIT_MS });
    expect(await owedOf(person)).toMatchObject([{ logged: 1 }]);
  });

  test("costs no try while the backend gives no answer, and one for each answer that refuses it, until it is let go of", async () => {
    const world = await cancelledWhileDown();
    const { person, backend } = world;
    for (let again = 0; again < 7; again += 1) {
      await dueNow(person);
      await fire(person);
    }
    // Seven more passes in an outage spent nothing: it is sent as often as the first time.
    expect(await owedOf(person)).toMatchObject([{ logged: 0, kept: { sent: 0 } }]);
    expect((await owedOf(person))[0]?.kept.outages).toBeGreaterThanOrEqual(7);

    backend.logOutage = undefined;
    for (let answer = 1; answer <= 5; answer += 1) {
      backend.logRefusals.push({ status: 403, code: "not_now" });
      await dueNow(person);
      await fire(person);
      expect(await owedOf(person)).toMatchObject([{ logged: 0, kept: { sent: answer } }]);
    }
    // Five answers refused it: it is not sent again, though the backend would take it now.
    await dueNow(person);
    await fire(person);
    expect(backend.releasesLogged(person)).toHaveLength(0);
    expect(await owedOf(person)).toMatchObject([{ logged: 0, kept: { sent: 5 } }]);
  });

  test("is refused cleanly once the key's activation is gone, and not sent again", async () => {
    const world = await cancelledWhileDown();
    const { person, backend } = world;
    // The object restarts: its keys are new, and the receipt names the activation it was released to.
    await runInDurableObject(syloStub(env, person.name), (_instance, state) => state.abort("deploy")).catch(() => undefined);
    backend.logOutage = undefined;
    await dueNow(person);
    await fire(person);

    await vi.waitFor(async () => expect(await owedOf(person)).toMatchObject([{ logged: 0, kept: { sent: 5 } }]), { timeout: WAIT_MS });
    expect(backend.releasesLogged(person)).toHaveLength(0);
    expect(backend.answered.filter((each) => each.code === "activation_refused")).toHaveLength(1);
  });

  /** Every other source of an alarm gone: no key's row, and no alarm set. What is set after this is set for the owed entry alone. */
  async function nothingElseDue(person: TestPerson): Promise<void> {
    await runInDurableObject(syloStub(env, person.name), async (_instance, state) => {
      state.storage.sql.exec("DELETE FROM task_keys");
      await state.storage.deleteAlarm();
    });
    expect(await alarmOf(person)).toBeNull();
  }

  test("has the alarm set for it by the object when it starts again, with nothing else due", async () => {
    const world = await cancelledWhileDown();
    const { person } = world;
    const [owed] = await owedOf(person);
    expect(owed?.logged).toBe(0);
    await nothingElseDue(person);
    // A restart reads what is owed and sets the alarm for its time: the entry is not left to an alarm that something else happens to set.
    await runInDurableObject(syloStub(env, person.name), (_instance, state) => state.abort("deploy")).catch(() => undefined);
    await vi.waitFor(async () => expect(await alarmOf(person)).not.toBeNull(), { timeout: WAIT_MS });
    expect(Math.abs(((await alarmOf(person)) ?? 0) - (owed?.kept.next ?? 0))).toBeLessThanOrEqual(1000);
  });

  test("has the alarm set for it by the try that failed, with nothing else due", async () => {
    const world = await cancelledWhileDown();
    const { person } = world;
    await nothingElseDue(person);
    await dueNow(person);
    await fire(person);
    // The backend gave no answer again: the entry's new time is the alarm's.
    const [owed] = await owedOf(person);
    expect(owed?.kept.outages).toBeGreaterThanOrEqual(2);
    expect(owed?.kept.next ?? 0).toBeGreaterThan(Date.now());
    expect(await alarmOf(person)).not.toBeNull();
    expect(Math.abs(((await alarmOf(person)) ?? 0) - (owed?.kept.next ?? 0))).toBeLessThanOrEqual(1000);
  });
});
