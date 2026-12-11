// What the records hold of a routine's runs, in workerd. In lab, the object keeps the time each routine's last run ended (`routine.last_end.<routine>`, a number
// and nothing else) and `sylo schedule list` says it; a chat reply that names a routine beside a run word is read against nothing and goes out as written. The default
// mode keeps no record and reads none. The object is `ModesSylo` (vitest.main.ts), which takes its test bindings from `globalThis`.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { commandResults, type Scripted, scriptedModel, splitModel } from "@sylo/loop/testing";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import type { RoutineCardFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Sylo } from "./sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined, judged: [] as { readonly system: string; readonly user: string }[] }));
/** The turn's own model reading a reply beside the turn's commands: every request it is asked is kept. */
vi.mock("./turn-host.ts", () => ({
  turnModel: () => model.streamFn,
  labelModel: () => async (request: { readonly system: string; readonly user: string }) => {
    if (!request.user.startsWith("<did>")) {
      return { costUsd: 0 };
    }
    model.judged.push(request);
    const unbacked = request.user.includes("none started for this ask");
    return { text: JSON.stringify({ unbacked }), costUsd: 0, answered: true as const };
  },
}));

const keyRelease = (env as unknown as { readonly KEYRELEASE: Fetcher }).KEYRELEASE;
const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };
const stubOf = (name: string): DurableObjectStub<Sylo> => modes.SYLO.get(modes.SYLO.idFromName(name));
const MINUTE = 60_000;
const WAIT_MS = 15_000;
const FLOW_MS = 60_000;

afterEach(() => {
  vi.restoreAllMocks();
  model.streamFn = undefined;
  model.judged.length = 0;
});

function serve(backend: TestBackend): void {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    return url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(new Request(input, init)) : real(input, init);
  });
}

async function setUp(mode: "lab" | undefined) {
  const person = new TestPerson();
  const backend = new TestBackend(person);
  serve(backend);
  if (mode !== undefined) {
  }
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

function later(): string {
  const occurrence = Math.ceil((Date.now() + 10 * MINUTE) / MINUTE) * MINUTE;
  const at = new Date(occurrence);
  return `${String(at.getUTCHours()).padStart(2, "0")}:${String(at.getUTCMinutes()).padStart(2, "0")}`;
}

function drafting(title: string): Scripted[] {
  return [
    { commands: [`sylo schedule create --title '${title}' --instructions 'Brief them' --at ${later()} --tz UTC`] },
    { text: ["Sign it on your phone."] },
    { text: ["It's set."] },
  ];
}

const presence = (device: Device): string | undefined => device.arrivals.flatMap(({ frame }) => (frame.type === "presence" ? [frame.state] : [])).at(-1);

/** A routine called Heads-up, signed from the device; the conversation model is scripted to `more` after it. */
async function withRoutine(mode: "lab" | undefined, more: readonly Scripted[] = []) {
  const world = await setUp(mode);
  const { device, person, backend } = world;
  const script: Scripted[] = [...drafting("Heads-up"), ...more];
  const conversation = scriptedModel(script);
  const task = scriptedModel([{ text: ["Nothing needs you today."] }]);
  model.streamFn = splitModel(conversation, task);
  device.send({ type: "send", clientMessageId: `ask-${crypto.randomUUID()}`, text: "Set up a routine" });
  const { frame } = await device.until((each) => each.type === "card" && each.kind === "routine" && each.state === "open", WAIT_MS);
  const card = frame as RoutineCardFrame;
  const routine = person.routineIntent(card, {});
  backend.putDeposit(person, routine);
  device.send({ type: "routine_intent", intent: routine.intent, cardId: card.cardId });
  await device.until((each) => each.type === "card" && each.kind === "routine" && each.cardId === card.cardId && each.state === "signed", WAIT_MS);
  await vi.waitFor(() => expect(conversation.calls.length).toBe(3), { timeout: WAIT_MS });
  await vi.waitFor(() => expect(["idle", "needs-you"]).toContain(presence(device)), { timeout: WAIT_MS });
  return { ...world, conversation, script, task, routine: routine.routine };
}

/** Runs the routine from a device that speaks the run-end capability (a run now) and serves it. */
async function ranNow(world: Awaited<ReturnType<typeof withRoutine>>): Promise<void> {
  const { person, routine } = world;
  const asker = await connect(person.name, modes);
  asker.send({ type: "hello", minor: CAPS_MINOR, afterSeq: 0, client: "test/1.0", caps: ["routine_run_end", "routine_ran_now"] });
  await asker.drain();
  const requestId = `run-${crypto.randomUUID()}`;
  asker.send({ type: "routine_run", requestId, routine });
  await asker.until((each) => each.type === "routine_run_result" && each.requestId === requestId, WAIT_MS);
  await runInDurableObject(stubOf(person.name), (instance) => instance.alarm());
  await vi.waitFor(() => expect(asker.arrivals.some(({ frame }) => frame.type === "routine_run_end")).toBe(true), { timeout: WAIT_MS });
}

const storedEnd = (person: TestPerson, routine: string): Promise<unknown> =>
  runInDurableObject(stubOf(person.name), (_instance, state) => state.storage.kv.get(`routine.last_end.${routine}`));

/** Sends `text` and waits for the conversation model to have been called `calls` times and the turn to end. */
async function says(world: Awaited<ReturnType<typeof withRoutine>>, text: string, calls: number): Promise<void> {
  world.device.send({ type: "send", clientMessageId: `ask-${crypto.randomUUID()}`, text });
  await vi.waitFor(() => expect(world.conversation.calls.length).toBeGreaterThanOrEqual(calls), { timeout: WAIT_MS });
  await vi.waitFor(() => expect(presence(world.device)).toBe("idle"), { timeout: WAIT_MS });
}

const messagesOf = (device: Device): string[] =>
  device.arrivals.flatMap(({ frame }) => (frame.type === "message" && frame.from === "sylo" && "text" in frame ? [String(frame.text)] : []));

/** The log lines a spy on the console took, as the events `name` they are. */
const eventsOf = (spy: { readonly mock: { readonly calls: readonly (readonly unknown[])[] } }, name: string): Record<string, unknown>[] =>
  spy.mock.calls.flatMap((args) => {
    const line = args.map(String).join(" ");
    return line.startsWith(`{"event":"${name}"`) ? [JSON.parse(line) as Record<string, unknown>] : [];
  });

describe("a routine's records, in your Sylo's object", { timeout: FLOW_MS }, () => {
  it("in lab keeps the time a run now ended as a number alone, and `sylo schedule list` says it; before any run it says none", async () => {
    const world = await withRoutine("lab", [
      { commands: ["sylo schedule list"] },
      { text: ["Listed."] },
      { commands: ["sylo schedule list"] },
      { text: ["Listed again."] },
    ]);
    await says(world, "What routines do I have?", 5);
    expect(commandResults(world.conversation.calls.at(-1)?.messages ?? []).join("\n")).not.toContain("last run");
    expect(await storedEnd(world.person, world.routine)).toBeUndefined();
    const before = Date.now();
    await ranNow(world);
    const stamped = await storedEnd(world.person, world.routine);
    expect(typeof stamped).toBe("number");
    expect(stamped).toBeGreaterThanOrEqual(before);
    await says(world, "And now?", 7);
    expect(commandResults(world.conversation.calls.at(-1)?.messages ?? []).join("\n")).toMatch(
      /Heads-up \(.*, last run (?:less than a minute|\d+ minutes?) ago \(\d{1,2}:\d{2} [AP]M\)\)/u,
    );
  });

  it("a turn whose `schedule run` started it says Heads-up is running now: the reply stands, read against no record", async () => {
    const world = await withRoutine("lab");
    const routine = world.routine;
    world.script.push({ commands: [`sylo schedule run --id ${routine}`] }, { text: ["Heads-up is running now."] });
    await says(world, "Run my Heads-up now", 5);
    expect(commandResults(world.conversation.calls.at(-1)?.messages ?? []).join("\n")).toContain(`Started ${routine}`);
    expect(model.judged).toEqual([]);
    expect(messagesOf(world.device)).toContain("Heads-up is running now.");
  });

  it("A6: an act that runs a routine of theirs starts it once for the turn's ask, through the Run now desk: Last run moves; a title that is not theirs starts nothing", async () => {
    const logged = vi.spyOn(console, "log");
    const world = await withRoutine("lab");
    const held = Promise.withResolvers<void>();
    world.script.push(
      { commands: ["sylo time now"], hold: held.promise },
      { commands: ["sylo schedule run --id not-a-routine"] },
      { text: ["Heads-up is running now."] },
    );
    world.device.send({ type: "send", clientMessageId: `ask-${crypto.randomUUID()}`, text: "Run my Heads-up now" });
    await vi.waitFor(() => expect(world.conversation.calls.length).toBe(4), { timeout: WAIT_MS });
    const sent = world.device.arrivals
      .map(({ frame }) => frame)
      .find((frame) => frame.type === "message" && frame.from === "person" && frame.text === "Run my Heads-up now");
    const seq = sent?.type === "message" ? sent.seq : 0;
    const stub = stubOf(world.person.name);
    const act = { kind: "run" as const, index: 0, routine: world.routine, title: "Heads-up" };
    const other = await runInDurableObject(stub, (instance) => instance.ownAct([seq], { ...act, index: 1, routine: "not-theirs", title: "Morning plan" }));
    expect(other).toMatchObject({ outcome: "refused", code: "not_asked" });
    expect(eventsOf(logged, "routine.run_now")).toHaveLength(0);
    const receipt = await runInDurableObject(stub, (instance) => instance.ownAct([seq], act));
    expect(receipt).toMatchObject({ outcome: "ran" });
    // the same act again, in the same turn (a replayed plan), is one run
    expect(await runInDurableObject(stub, (instance) => instance.ownAct([seq], act))).toMatchObject({ outcome: "already" });
    held.resolve();
    await vi.waitFor(() => expect(presence(world.device)).toBe("idle"), { timeout: WAIT_MS });
    expect(eventsOf(logged, "routine.run_now")).toHaveLength(1);
    expect(eventsOf(logged, "own.act").map((each) => `${each.kind}:${each.outcome}`)).toEqual(["run:refused", "run:ran", "run:already"]);
    expect(model.judged).toEqual([]);
    await runInDurableObject(stub, (instance) => instance.alarm());
    await vi.waitFor(async () => expect(typeof (await storedEnd(world.person, world.routine))).toBe("number"), { timeout: WAIT_MS });
    // once the turn has ended there is no reply to put it under: nothing more is started
    expect(await runInDurableObject(stub, (instance) => instance.ownAct([seq], act))).toMatchObject({ outcome: "refused", code: "not_allowed" });
    expect(eventsOf(logged, "routine.run_now")).toHaveLength(1);
  });

  it("in lab a reply that says a run began which no record shows goes out as written: no model reads it", async () => {
    const world = await withRoutine("lab", [{ text: ["Heads-up is running now."] }]);
    await ranNow(world);
    await says(world, "Is Heads-up running?", 4);
    expect(model.judged).toEqual([]);
    expect(messagesOf(world.device)).toContain("Heads-up is running now.");
  });
});
