// A restarted object drives its own turns and runs until its first alarm begins, end to end in workerd. The platform may start the first alarm of an
// instance minutes late after a restart that cut one (measured: 77 to 231 s), so the object does not wait for it: the run a restart cut resumes, and each
// message gets its turn, while the alarm is held back. The platform's late alarm is reproduced by holding every `alarm()` call on a promise the test
// releases. The restart is `abortAllDurableObjects()` while a run's model step is stalled, as `runs.test.ts` does it.
import { abortAllDurableObjects, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { Turns } from "@sylo/loop/chats";
import { firstAsked, type ScriptedModel, scriptedModel, splitModel, textOf } from "@sylo/loop/testing";
import type { ClientFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AlarmSteps } from "./alarm-steps.ts";
import { SLICE_MS } from "./object-limits.ts";
import { Sylo, syloStub } from "./sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
// Your Sylo's turns and runs call scripted models instead of the network.
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

/** Releases the alarms a test held, so none outlives its test. */
const gates: { release: () => void }[] = [];

afterEach(() => {
  for (const gate of gates.splice(0)) {
    gate.release();
  }
  vi.restoreAllMocks();
});

const WAIT_MS = 20_000;
/** What a person is promised after a restart: the turn or run starts within this, whether or not an alarm has run. */
const BOUND_MS = 5000;
const TEST_MS = 60_000;

function brief(who: string): string {
  return `Direct flights from London to Lisbon on 14 November, for ${who}.`;
}

function start(who: string): string {
  return `sylo task start --title "Finding flights" --brief "${brief(who)}"`;
}

/** The conversation's calls answered from `conversation`, the task `who` starts from `task`, and any other task's with "Done.". */
function use(conversation: ScriptedModel, task: ScriptedModel, who: string): void {
  const mine = splitModel(conversation, task);
  const elsewhere = scriptedModel([]);
  model.streamFn = (scripted, context, options) => {
    const first = firstAsked(context.messages);
    return first.startsWith("Your task:") && !first.includes(brief(who)) ? elsewhere.streamFn(scripted, context, options) : mine(scripted, context, options);
  };
}

/**
 * From now on every `alarm()` of any Sylo waits for the returned `release`, as the platform holds the next alarm back after a restart that cut one.
 * The alarms already running are not touched. Whatever is held is released at the end of the test.
 */
function holdAlarms(): { readonly release: () => void; readonly held: () => number } {
  const gate = Promise.withResolvers<void>();
  const alarm = Sylo.prototype.alarm;
  let held = 0;
  vi.spyOn(Sylo.prototype, "alarm").mockImplementation(async function (this: Sylo, info) {
    held += 1;
    await gate.promise;
    return alarm.call(this, info);
  });
  const control = { release: () => gate.resolve(), held: () => held };
  gates.push(control);
  return control;
}

function said(device: Device): string[] {
  return device.arrivals.flatMap(({ frame }) => (frame.type === "message" && frame.from === "sylo" ? [frame.text] : []));
}

async function startedTask(device: Device): Promise<string> {
  const { frame } = await device.until((arrival) => arrival.type === "run_start", WAIT_MS);
  if (frame.type !== "run_start") {
    throw new Error("not a run_start");
  }
  return frame.runId;
}

function runEnded(device: Device, outcome: string, timeout = WAIT_MS): Promise<unknown> {
  return device.until((frame) => frame.type === "run_end" && frame.outcome === outcome, timeout);
}

/** Which of `asks` the model had read as the person's words by its call number `call`. */
function readBy(scripted: ScriptedModel, call: number, asks: readonly string[]): string[] {
  const text = (scripted.calls[call]?.messages ?? [])
    .filter((message) => message.role === "user")
    .map(textOf)
    .join("\n");
  return asks.filter((ask) => text.includes(ask));
}

/** The events the object logged since `since`, by name, with their fields. */
async function logged(name: string, event: string, since = 0): Promise<readonly Record<string, unknown>[]> {
  return runInDurableObject(syloStub(env, name), async (_instance, state) =>
    state.storage.sql
      .exec<{ fields: string }>("SELECT fields FROM diagnostics WHERE event = ? AND at >= ? ORDER BY n", event, since)
      .toArray()
      .map((row) => JSON.parse(row.fields) as Record<string, unknown>),
  );
}

/** A run mid-step on its second model call, its first step durable and its note saved: the state a deploy cuts. */
async function runMidStep(who: string): Promise<{ readonly device: Device; readonly runId: string }> {
  const conversation = scriptedModel([{ commands: [start(who)] }, { text: ["Sure thing."] }]);
  const before = scriptedModel([{ commands: [`sylo note add --text "Lisbon on the 14th for ${who}"`] }, { text: ["The 07"], stall: true }]);
  use(conversation, before, who);
  const device = await connect(who);
  await device.open();
  device.send({ type: "send", clientMessageId: "ask", text: "Find me flights to Lisbon" });
  const runId = await startedTask(device);
  await vi.waitFor(() => expect(before.calls).toHaveLength(2), { timeout: WAIT_MS });
  // The object's output gate holds the pong until every write before it is durable, the run's first step included: a restart can't lose it.
  await device.drain();
  return { device, runId };
}

describe("a restarted object while the platform holds its first alarm back", () => {
  it("G1: resumes a run the restart cut within the bound, without an alarm", { timeout: TEST_MS }, async () => {
    const who = "restart-g1";
    await runMidStep(who);
    const after = scriptedModel([{ text: ["The 07:10 is direct, 95 euros."] }]);
    use(scriptedModel([]), after, who);
    holdAlarms();
    const restartedAt = Date.now();
    await abortAllDurableObjects();
    const again = await connect(who);
    await again.open();
    // The run is resumed and ends with the alarm still held back: nothing but the object's own drive can have done it.
    await vi.waitFor(async () => expect(await logged(who, "run.end", restartedAt)).toHaveLength(1), { timeout: BOUND_MS });
    expect(Date.now() - restartedAt).toBeLessThan(BOUND_MS);
    expect(after.calls).toHaveLength(1);
    expect(await logged(who, "run.resumed", restartedAt)).toHaveLength(1);
    expect(await logged(who, "drive.hosted", restartedAt)).not.toHaveLength(0);
    // No alarm has begun here, so none was told to have.
    expect(await logged(who, "alarm.first", restartedAt)).toHaveLength(0);
  });

  it("G2: gives each message sent after the restart its own turn, while a run is mid-step and the alarm is held", { timeout: TEST_MS }, async () => {
    const who = "restart-g2";
    const { runId } = await runMidStep(who);
    const resumed = Promise.withResolvers<void>();
    const after = scriptedModel([{ text: ["The 07:10 is direct, 95 euros."], hold: resumed.promise }]);
    const conversation = scriptedModel([{ text: ["One."] }, { text: ["Two."] }, { text: ["Three."] }]);
    use(conversation, after, who);
    holdAlarms();
    const restartedAt = Date.now();
    await abortAllDurableObjects();
    const again = await connect(who);
    await again.open();
    const asks = ["What is the weather?", "And on Saturday?", "Thanks, and the day after?"];
    for (const [index, text] of asks.entries()) {
      again.send({ type: "send", clientMessageId: `ask-${index}`, text } as ClientFrame);
      // The frame is answered at once: no lock the run holds is waited for by the frames' queue.
      const frames: ServerFrame[] = await again.drain();
      expect(frames.some((frame) => frame.type === "ack")).toBe(true);
      const reply = ["One.", "Two.", "Three."][index] ?? "";
      await vi.waitFor(() => expect(said(again)).toContain(reply), { timeout: BOUND_MS });
      // Its own turn: by this call the model has read this message and those before it, never one that came after (no batch of the three).
      expect(readBy(conversation, index, asks)).toEqual(asks.slice(0, index + 1));
    }
    expect(said(again).slice(-3)).toEqual(["One.", "Two.", "Three."]);
    expect(conversation.calls).toHaveLength(3);
    // The run the restart cut was mid-step again the whole time, started by the object itself, and each turn above did not wait for it.
    expect(after.calls).toHaveLength(1);
    expect(await logged(who, "turn.waited", restartedAt)).toEqual([]);
    resumed.resolve();
    await runEnded(again, "done");
    expect(runId).toBeDefined();
  });

  it("G3: hands over to the instance's first alarm, which launches nothing twice and takes the work that comes due", { timeout: TEST_MS }, async () => {
    const who = "restart-g3";
    await runMidStep(who);
    const resumed = Promise.withResolvers<void>();
    const after = scriptedModel([{ text: ["The 07:10 is direct, 95 euros."], hold: resumed.promise }]);
    const conversation = scriptedModel([{ text: ["Hello."] }]);
    use(conversation, after, who);
    const alarms = holdAlarms();
    const restartedAt = Date.now();
    await abortAllDurableObjects();
    const again = await connect(who);
    await again.open();
    await vi.waitFor(() => expect(after.calls).toHaveLength(1), { timeout: BOUND_MS });
    expect(await logged(who, "alarm.first", restartedAt)).toHaveLength(0);
    // Which slice each drive of the turns was given: an alarm's begins when the alarm does, a hosted drive's before.
    const drives: { readonly at: number; readonly endsAt: number }[] = [];
    const drive = Turns.prototype.drive;
    vi.spyOn(Turns.prototype, "drive").mockImplementation(function (this: Turns<unknown>, slice) {
      drives.push({ at: Date.now(), endsAt: slice.endsAt });
      return drive.call(this, slice);
    });
    // The alarm's first step before the drive hangs until the test lets it go, so the hand-over happens with the resumed run still mid-step.
    const step = Promise.withResolvers<void>();
    let stepBegan = false;
    const run = AlarmSteps.prototype.run;
    vi.spyOn(AlarmSteps.prototype, "run").mockImplementation(function (this: AlarmSteps, name, budgetMs, work, options) {
      if (name !== "calls") {
        return run.call(this, name, budgetMs, work, options);
      }
      stepBegan = true;
      return run.call(this, name, budgetMs, () => step.promise, options);
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    const releasedAt = Date.now();
    alarms.release();
    await vi.waitFor(() => expect(stepBegan).toBe(true), { timeout: WAIT_MS });
    expect(await logged(who, "alarm.first", restartedAt)).toEqual([{ after_ms: expect.any(Number), retry_count: 0 }]);
    // A message that comes now, with the run still mid-step, is the alarm's drive's to take, not the hosted drive's, which has let go.
    const sentAt = Date.now();
    again.send({ type: "send", clientMessageId: "hello", text: "Hello again" });
    await vi.waitFor(() => expect(said(again)).toContain("Hello."), { timeout: BOUND_MS });
    const driven = drives.filter((each) => each.at >= sentAt);
    expect(driven.length).toBeGreaterThan(0);
    expect(driven.every((each) => each.endsAt >= releasedAt + SLICE_MS)).toBe(true);
    // The alarm drives the run again once its steps are done, and does not launch it a second time.
    step.resolve();
    resumed.resolve();
    await runEnded(again, "done", BOUND_MS);
    expect(after.calls).toHaveLength(1);
  });
});

describe("a sealed Sylo restarted mid-run", () => {
  it("G4: drives nothing before a device's session, and resumes within the bound of one, without an alarm", { timeout: TEST_MS }, async () => {
    const person = new TestPerson();
    const backend = new TestBackend(person);
    const real = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const request = new Request(input, init);
      return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
    });
    const unlock = async (connection: Device, frames: readonly ServerFrame[]): Promise<void> => {
      const found = frames.find((frame) => frame.type === "welcome" || frame.type === "rekey");
      const key = found?.type === "welcome" || found?.type === "rekey" ? found.activationKey : undefined;
      if (key === undefined) {
        throw new Error("no activation key");
      }
      const { id: _, ...signed } = person.session(key);
      connection.send(signed as ClientFrame);
      await connection.drain();
    };
    const who = person.name;
    const conversation = scriptedModel([{ commands: [start(who)] }, { text: ["Sure thing."] }]);
    const before = scriptedModel([{ commands: [`sylo note add --text "Lisbon on the 14th"`] }, { text: ["The 07"], stall: true }]);
    use(conversation, before, who);
    const device = await connect(who);
    await unlock(device, await device.open());
    device.send({ type: "send", clientMessageId: "ask", text: "Find me flights to Lisbon" });
    await startedTask(device);
    await vi.waitFor(() => expect(before.calls).toHaveLength(2), { timeout: WAIT_MS });
    await device.drain();

    const after = scriptedModel([{ text: ["The 07:10 is direct, 95 euros."] }]);
    use(scriptedModel([]), after, who);
    holdAlarms();
    const restartedAt = Date.now();
    await abortAllDurableObjects();
    const again = await connect(who);
    const opening = await again.open();
    // Keys are gone with the memory: the run waits for a session, and nothing is called without one.
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(after.calls).toHaveLength(0);
    const sessionAt = Date.now();
    await unlock(again, opening);
    await runEnded(again, "done", BOUND_MS);
    expect(Date.now() - sessionAt).toBeLessThan(BOUND_MS);
    expect(after.calls).toHaveLength(1);
    expect(await logged(who, "run.resumed", restartedAt)).toHaveLength(1);
  });
});
