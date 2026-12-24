// A routine ask reaches the routine, in workerd: the intake call is given the titles of the person's routines (`RoutineDesk.titles`), so "Run my
// Heads-up now" is an "answer" and not a task, and the turn's own model runs it with `sylo schedule run` (`ownersTurn` holds on this path),
// and a hold set for a time (`sylo ledger hold --in`) runs it once then.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { commandResults, isIntakeCall, type Scripted, type ScriptedModel, scriptedModel, splitModel, textOf } from "@sylo/loop/testing";
import type { RoutineCardFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Sylo } from "./sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

const keyRelease = (env as unknown as { readonly KEYRELEASE: Fetcher }).KEYRELEASE;
const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };
const stubOf = (name: string): DurableObjectStub<Sylo> => modes.SYLO.get(modes.SYLO.idFromName(name));
const MINUTE = 60_000;
const WAIT_MS = 15_000;
const FLOW_MS = 60_000;
const ANSWER = "Your heads-up: nothing needs you today.";

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  model.streamFn = undefined;
});

/** Sends the Workers' requests for the backend to `backend`. */
function serve(backend: TestBackend): void {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    return url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(new Request(input, init)) : real(input, init);
  });
}

/** A lab account (or the default, with `mode` undefined) with a device holding its session. */
async function setUp() {
  const person = new TestPerson();
  const backend = new TestBackend(person);
  serve(backend);
  await keyRelease.fetch("https://keyrelease.internal/test/up");
  const device = await connect(person.name, modes);
  const welcome = (await device.open(0, 4)).find((frame) => frame.type === "welcome" || frame.type === "rekey");
  const activationKey = welcome?.type === "welcome" || welcome?.type === "rekey" ? welcome.activationKey : undefined;
  if (activationKey === undefined) {
    throw new Error("no activation key");
  }
  const { id: _, ...session } = person.session(activationKey);
  device.send(session);
  await device.drain();
  return { person, backend, device };
}

/** The intake call's answer: nothing is started, the turn's model is left the ask. */
function intakeModel(): ScriptedModel {
  return scriptedModel([], { text: [JSON.stringify({ ack: "", items: [{ words: "Run my Heads-up now", route: "answer" }] })] }, { answersIntake: true });
}

/** The intake calls' user messages, and the turn's and task's calls apart. */
function wired(intake: ScriptedModel, conversation: ScriptedModel, task: ScriptedModel): StreamFn {
  const split = splitModel(conversation, task);
  return (modelArg, context, options) => (isIntakeCall(context.messages) ? intake.streamFn(modelArg, context, options) : split(modelArg, context, options));
}

function drafting(title: string, at: string, another = false): Scripted[] {
  return [
    { commands: [`sylo schedule create --title '${title}' --instructions 'Brief them' --at ${at} --tz UTC${another ? " --new" : ""}`] },
    { text: ["Sign it on your phone."] },
    { text: ["It's set."] },
  ];
}

const opened = new Set<string>();

/** Drafts a routine in a turn and signs its card from the device, as the app does. */
async function signed(world: Awaited<ReturnType<typeof setUp>>, conversation: ScriptedModel, text: string) {
  const { device, person, backend } = world;
  const calls = conversation.calls.length;
  device.send({ type: "send", clientMessageId: `ask-${crypto.randomUUID()}`, text });
  const { frame } = await device.until((each) => each.type === "card" && each.kind === "routine" && each.state === "open" && !opened.has(each.cardId), WAIT_MS);
  const card = frame as RoutineCardFrame;
  opened.add(card.cardId);
  const routine = person.routineIntent(card, {});
  backend.putDeposit(person, routine);
  device.send({ type: "routine_intent", intent: routine.intent, cardId: card.cardId });
  await device.until((each) => each.type === "card" && each.kind === "routine" && each.cardId === card.cardId && each.state === "signed", WAIT_MS);
  await vi.waitFor(() => expect(conversation.calls.length).toBe(calls + 3), { timeout: WAIT_MS });
  // The outcome's turn has ended.
  await vi.waitFor(() => expect(["idle", "needs-you"]).toContain(presence(device)), { timeout: WAIT_MS });
  return routine;
}

/** The block the intake input holds the routines in. */
const routinesBlock = (titles: readonly string[]): string => `<routines>\n${JSON.stringify(titles)}\n</routines>`;

function presence(device: Device): string | undefined {
  return device.arrivals.flatMap(({ frame }) => (frame.type === "presence" ? [frame.state] : [])).at(-1);
}

function later(): string {
  const occurrence = Math.ceil((Date.now() + 10 * MINUTE) / MINUTE) * MINUTE;
  const at = new Date(occurrence);
  return `${String(at.getUTCHours()).padStart(2, "0")}:${String(at.getUTCMinutes()).padStart(2, "0")}`;
}

const userTexts = (calls: ScriptedModel["calls"]): string[] =>
  calls.map((call) =>
    call.messages
      .filter((m) => m.role === "user")
      .map(textOf)
      .join("\n"),
  );

function messagesOf(device: Device): string[] {
  return device.arrivals.flatMap(({ frame }) => (frame.type === "message" ? [frame.text] : []));
}

function nowRuns(name: string): Promise<Record<string, SqlStorageValue>[]> {
  return runInDurableObject(stubOf(name), (_instance, state) => state.storage.sql.exec("SELECT * FROM routine_runs WHERE kind = 'now'").toArray());
}

/** The alarm, run now: a hold that fell due starts its turn from it. */
function ring(name: string): Promise<void> {
  return runInDurableObject(stubOf(name), async (instance) => {
    await instance.alarm();
  });
}

describe("the routines the intake call is given, in your Sylo's object", { timeout: FLOW_MS }, () => {
  it("names a kept routine in the lab intake input, and the turn's model then runs it now: a run of kind now is queued", async () => {
    const world = await setUp();
    const intake = intakeModel();
    const replies: Scripted[] = [...drafting("Heads-up", later())];
    const conversation = scriptedModel(replies);
    const held = Promise.withResolvers<void>();
    const task = scriptedModel([{ text: [ANSWER], hold: held.promise }]);
    model.streamFn = wired(intake, conversation, task);
    const routine = await signed(world, conversation, "Set up a routine");

    const before = intake.calls.length;
    const logged = vi.spyOn(console, "log");
    replies.push({ commands: [`sylo schedule run --id ${routine.routine}`] }, { text: ["Started it."] });
    const calls = conversation.calls.length;
    world.device.send({ type: "send", clientMessageId: "run-it-now", text: "Run my Heads-up now" });
    await vi.waitFor(() => expect(conversation.calls.length).toBe(calls + 2), { timeout: WAIT_MS });
    // The intake call of that message was given the routine's title, and the plan was an answer: no task was started for it.
    const asked = userTexts(intake.calls.slice(before)).join("\n");
    expect(asked).toContain(routinesBlock(["Heads-up"]));
    expect(asked).toContain("Run my Heads-up now");
    // the log line says the call was given one routine and took the ask as an answer: counts alone
    const lines = logged.mock.calls.map((args) => args.map(String).join(" ")).filter((line) => line.startsWith('{"event":"turn.intake"'));
    expect(lines.map((line) => JSON.parse(line) as Record<string, unknown>)).toEqual([
      expect.objectContaining({ event: "turn.intake", outcome: "planned", items: 1, routines: 1, answer: 1, new: 0, steer: 0, stop: 0, hold: 0 }),
    ]);
    expect(lines.join(" ")).not.toContain("Heads-up");
    expect(commandResults(conversation.calls.at(-1)?.messages ?? [])).toContain(
      `Started ${routine.routine}: it runs now and sends what it finds as a message. It isn't done yet.`,
    );
    expect(await nowRuns(world.person.name)).toHaveLength(1);
    // The run goes on as a run now does: the routine's message reaches the person.
    held.resolve();
    await runInDurableObject(stubOf(world.person.name), (instance) => instance.alarm());
    await vi.waitFor(() => expect(messagesOf(world.device)).toContain(ANSWER), { timeout: WAIT_MS });
  });

  it("lists the routines by title, and leaves out one the person has stopped", async () => {
    const world = await setUp();
    const intake = intakeModel();
    const replies: Scripted[] = [...drafting("Morning plan", later()), ...drafting("Heads-up", later(), true)];
    const conversation = scriptedModel(replies);
    model.streamFn = wired(intake, conversation, scriptedModel([]));
    await signed(world, conversation, "Set up a routine");
    const heads = await signed(world, conversation, "Set up another");
    const before = intake.calls.length;
    replies.push({ text: ["Two."] }, { commands: [`sylo schedule cancel --id ${heads.routine}`] }, { text: ["Stopped."] }, { text: ["Fine."] });
    world.device.send({ type: "send", clientMessageId: "both", text: "what do I have set up?" });
    await vi.waitFor(() => expect(intake.calls.length).toBeGreaterThan(before), { timeout: WAIT_MS });
    expect(userTexts(intake.calls.slice(before)).join("\n")).toContain(routinesBlock(["Heads-up", "Morning plan"]));
    // Stopped at their word: the routine is stopping until a device's cancel comes, and is no longer one the call is told of.
    await vi.waitFor(() => expect(["idle", "needs-you"]).toContain(presence(world.device)), { timeout: WAIT_MS });
    world.device.send({ type: "send", clientMessageId: "stop", text: "Stop the heads-up" });
    await vi.waitFor(() => expect(conversation.calls.length).toBeGreaterThanOrEqual(9), { timeout: WAIT_MS });
    const stopped = intake.calls.length;
    await vi.waitFor(() => expect(["idle", "needs-you"]).toContain(presence(world.device)), { timeout: WAIT_MS });
    world.device.send({ type: "send", clientMessageId: "after", text: "and now?" });
    await vi.waitFor(() => expect(intake.calls.length).toBeGreaterThan(stopped), { timeout: WAIT_MS });
    expect(userTexts(intake.calls.slice(stopped)).join("\n")).toContain(routinesBlock(["Morning plan"]));
  });

  it("runs a kept routine once, two minutes from now: the hold set for then wakes the chat, and the woken turn starts the run", async () => {
    const world = await setUp();
    const replies: Scripted[] = [...drafting("Heads-up", later())];
    const conversation = scriptedModel(replies);
    const held = Promise.withResolvers<void>();
    const task = scriptedModel([{ text: [ANSWER], hold: held.promise }]);
    model.streamFn = wired(intakeModel(), conversation, task);
    const routine = await signed(world, conversation, "Set up a routine");

    replies.push(
      { commands: ["sylo ledger hold --until 'two minutes pass' --then 'run their Heads-up once' --in 2m"] },
      { text: ["I'll run it in two minutes."] },
      { commands: [`sylo schedule run --id ${routine.routine}`, "sylo ledger close --id h1"] },
      { text: ["Started it."] },
    );
    const before = conversation.calls.length;
    world.device.send({ type: "send", clientMessageId: "once", text: "Run my Heads-up once in 2 minutes" });
    await vi.waitFor(() => expect(messagesOf(world.device)).toContain("I'll run it in two minutes."), { timeout: WAIT_MS });
    // Nothing runs before its time.
    await ring(world.person.name);
    expect(await nowRuns(world.person.name)).toHaveLength(0);
    expect(conversation.calls.length).toBe(before + 2);

    vi.setSystemTime(Date.now() + 2 * MINUTE + 5000);
    await ring(world.person.name);
    await vi.waitFor(async () => expect(await nowRuns(world.person.name)).toHaveLength(1), { timeout: WAIT_MS });
    await vi.waitFor(() => expect(messagesOf(world.device)).toContain("Started it."), { timeout: WAIT_MS });
    held.resolve();
    await ring(world.person.name);
    await vi.waitFor(() => expect(messagesOf(world.device)).toContain(ANSWER), { timeout: WAIT_MS });
    // Once: the run's row is gone with its answer, the hold is closed, and the next alarm starts no second one.
    await vi.waitFor(async () => expect(await nowRuns(world.person.name)).toHaveLength(0), { timeout: WAIT_MS });
    const ran = task.calls.length;
    await ring(world.person.name);
    expect(await nowRuns(world.person.name)).toHaveLength(0);
    expect(task.calls.length).toBe(ran);
  });
});
