// What the running object hands the lab's no-gates reads to, end to end in workerd with a scripted model (the object is `ModesSylo`, vitest.main.ts):
// a task's changed value is written beside the old note, a turn's Personal Info write of a value it showed them is kept with no check, and a routine's run is
// held to no skill's commands and meets no "only in a conversation" stop.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { isIntakeCall, readingModel, type Scripted, type ScriptedModel, scriptedModel, splitModel, textOf } from "@sylo/loop/testing";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { DETAILS_MINOR } from "@sylo/protocol/client/details";
import type { RoutineCardFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RoutineDesk } from "./routines.ts";
import { HUB_SEED_TEXT } from "./skills/seed-staging.ts";
import type { Sylo } from "./sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

const keyRelease = (env as unknown as { readonly KEYRELEASE: Fetcher }).KEYRELEASE;
const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };
const stubOf = (name: string): DurableObjectStub<Sylo> => modes.SYLO.get(modes.SYLO.idFromName(name));
const MINUTE = 60_000;
const WAIT_MS = 20_000;
const FLOW_MS = 120_000;

afterEach(() => {
  vi.restoreAllMocks();
  model.streamFn = undefined;
  (globalThis as { loopModes?: string | undefined }).loopModes = undefined;
});

function serve(backend: TestBackend): void {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    return url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(new Request(input, init)) : real(input, init);
  });
}

const presence = (device: Device): string | undefined => device.arrivals.flatMap(({ frame }) => (frame.type === "presence" ? [frame.state] : [])).at(-1);
const idle = (device: Device): Promise<void> => vi.waitFor(() => expect(["idle", "needs-you"]).toContain(presence(device)), { timeout: WAIT_MS });
const intakeModel = (): ScriptedModel =>
  scriptedModel([], { text: [JSON.stringify({ ack: "", items: [{ words: "x", route: "answer" }] })] }, { answersIntake: true });

/** A person with a session on their Sylo, listed for `mode` (or for none). */
async function open(mode: "lab" | undefined): Promise<{ readonly person: TestPerson; readonly backend: TestBackend; readonly device: Device }> {
  const person = new TestPerson();
  const backend = new TestBackend(person);
  serve(backend);
  if (mode !== undefined) {
    (globalThis as { loopModes?: string }).loopModes = `${encodeBase64url(person.account)}=${mode}`;
  }
  await keyRelease.fetch("https://keyrelease.internal/test/up");
  const device = await connect(person.name, modes);
  const welcome = (await device.open(0, DETAILS_MINOR)).find((each) => each.type === "welcome" || each.type === "rekey");
  const activationKey = welcome?.type === "welcome" || welcome?.type === "rekey" ? welcome.activationKey : undefined;
  if (activationKey === undefined) {
    throw new Error("no activation key");
  }
  const { id: _, ...session } = person.session(activationKey);
  device.send(session);
  await device.drain();
  device.send({ type: "profile", name: "Maple", character: "hedgehog" });
  await device.until((frame) => frame.type === "profile");
  return { person, backend, device };
}

/** Routes the intake's call to an answer-only plan and every other call to `models`. */
function use(models: StreamFn): void {
  const intake = intakeModel();
  model.streamFn = (modelArg, context, options) =>
    isIntakeCall(context.messages) ? intake.streamFn(modelArg, context, options) : models(modelArg, context, options);
}

let sends = 0;

/** One message of the person's, answered by `script` and then "End n.": what each command of the turn returned. */
async function turn(device: Device, text: string, script: readonly Scripted[], task?: ScriptedModel, reply = ""): Promise<string[]> {
  sends += 1;
  const end = `End ${sends}.`;
  const conversation = readingModel((_results, call) => script[call - 1] ?? { text: [`${reply} ${end}`.trim()] });
  use(task === undefined ? conversation.streamFn : splitModel(conversation, task));
  device.send({ type: "send", clientMessageId: `m-${sends}`, text });
  await device.until((frame: ServerFrame) => frame.type === "message" && frame.from === "sylo" && frame.text.includes(end), WAIT_MS);
  const last = conversation.calls.at(-1)?.messages ?? [];
  return last.slice(last.findLastIndex((message) => message.role === "user")).flatMap((message) => (message.role === "toolResult" ? [textOf(message)] : []));
}

/** What every call of `scripted` read last: the command results it was given. */
const resultsOf = (scripted: ScriptedModel): string => scripted.calls.map((call) => textOf(call.messages.at(-1))).join("\n");

/** The notes the person's Facts screen lists, as their words. */
async function noteWords(device: Device): Promise<string[]> {
  const requestId = crypto.randomUUID();
  device.send({ type: "notes_list", requestId });
  const { frame } = await device.until((each) => each.type === "notes_page" && each.requestId === requestId, WAIT_MS);
  return frame.type === "notes_page" ? frame.notes.map((each) => each.text) : [];
}

describe("a task's changed value (lab)", { timeout: FLOW_MS }, () => {
  it("is written beside the note it changes, where it was refused for the chat to make", async () => {
    const { device } = await open("lab");
    await turn(device, "Remember that my gym locker is A4", [{ commands: ['sylo note add --text "{user}\'s gym locker is A4."'] }]);
    expect(await noteWords(device)).toContain("The person's gym locker is A4.");
    const task = scriptedModel([{ commands: ['sylo note add --text "{user}\'s gym locker is B12."'] }, { text: ["Done."] }]);
    await turn(
      device,
      "My gym locker is B12 now, sort out my gym things",
      [{ commands: ["sylo task start --title 'Gym' --brief 'Sort out the gym things'"] }],
      task,
    );
    await vi.waitFor(() => expect(task.calls.length).toBeGreaterThanOrEqual(2), { timeout: WAIT_MS });
    await idle(device);
    expect(resultsOf(task)).not.toContain("a change to it is made in the chat");
    expect(await noteWords(device)).toContain("The person's gym locker is B12.");
  });
});

describe("a turn's Personal Info write of a value your Sylo showed them", { timeout: FLOW_MS }, () => {
  const keep = 'sylo details add --type email --value "desk@hotels.example" --label Work';

  /** What the save returned, in a turn after a reply that showed the address. */
  async function saveShown(mode: "lab" | undefined): Promise<string> {
    const { device } = await open(mode);
    await turn(device, "what's the hotel's email?", [], undefined, "The hotel's desk is desk@hotels.example.");
    return (await turn(device, "keep that as my work email", [{ commands: [keep] }])).join("\n");
  }

  it("is kept in lab with no check of what they were shown", async () => {
    expect(await saveShown("lab")).toContain("Saved:");
  });
});

/** The Hub skill `id` as a routine keeps it: by the hash of its body in the index this build carries. */
function hubSkill(id: string): { readonly name: string; readonly hash: string } {
  const seed = JSON.parse(HUB_SEED_TEXT) as { readonly index: { readonly text: string } };
  const entry = (JSON.parse(seed.index.text) as { readonly entries: readonly { readonly id: string; readonly body?: string }[] }).entries.find(
    (each) => each.id === id,
  );
  if (entry?.body === undefined) {
    throw new Error(`no skill ${id} in the seed`);
  }
  return { name: id, hash: entry.body };
}

/** A routine of the person's own that keeps the Hub skill create-an-image, signed and run once; its run's model runs `commands` and then says "Done.". */
async function routineRun(mode: "lab" | undefined, commands: readonly string[]): Promise<ScriptedModel> {
  // The card a person signs in the app names the skills the routine keeps; a drafting turn here names this one.
  const routinesFor = RoutineDesk.prototype.routinesFor;
  vi.spyOn(RoutineDesk.prototype, "routinesFor").mockImplementation(function (this: RoutineDesk, work) {
    const routines = routinesFor.call(this, work);
    return { ...routines, draft: (draft, signal) => routines.draft({ ...draft, skills: [hubSkill("create-an-image")] }, signal) };
  });
  const { person, backend, device } = await open(mode);
  const at = new Date(Math.ceil((Date.now() + 10 * MINUTE) / MINUTE) * MINUTE);
  const clock = `${String(at.getUTCHours()).padStart(2, "0")}:${String(at.getUTCMinutes()).padStart(2, "0")}`;
  const conversation = scriptedModel([
    { commands: [`sylo schedule create --title 'Pictures' --instructions 'Make me a picture of a hedgehog each morning' --at ${clock} --tz UTC`] },
    { text: ["Sign it on your phone."] },
    { text: ["It's set."] },
  ]);
  const run = scriptedModel([...commands.map((command) => ({ commands: [command] })), { text: ["Done."] }]);
  use(splitModel(conversation, run));
  device.send({ type: "send", clientMessageId: `ask-${crypto.randomUUID()}`, text: "Set up a routine" });
  const opened = await device.until((each) => each.type === "card" && each.kind === "routine" && each.state === "open", WAIT_MS);
  const card = opened.frame as RoutineCardFrame;
  const routine = person.routineIntent(card);
  backend.putDeposit(person, routine);
  device.send({ type: "routine_intent", intent: routine.intent, cardId: card.cardId });
  await device.until((each) => each.type === "card" && each.kind === "routine" && each.cardId === card.cardId && each.state === "signed", WAIT_MS);
  await vi.waitFor(() => expect(conversation.calls.length).toBe(3), { timeout: WAIT_MS });
  await idle(device);
  const requestId = `run-${crypto.randomUUID()}`;
  device.send({ type: "routine_run", requestId, routine: routine.routine });
  await device.until((each) => each.type === "routine_run_result" && each.requestId === requestId, WAIT_MS);
  await runInDurableObject(stubOf(person.name), (instance) => instance.alarm());
  await vi.waitFor(() => expect(run.calls.length).toBe(commands.length + 1), { timeout: WAIT_MS });
  await idle(device);
  return run;
}

describe("a routine's run", { timeout: FLOW_MS }, () => {
  const commands = [
    'sylo details add --type email --value "ana@example.com" --label Work',
    "sylo skill read --name create-an-image",
    'sylo note search --query "hedgehog"',
  ];

  it("in lab is held to no command list by a skill it read, and meets no stop for not being a conversation on Personal Info", async () => {
    const read = resultsOf(await routineRun("lab", commands));
    expect(read).not.toContain("follows the skill");
    expect(read).not.toContain("only in a conversation they are in");
  });
});
