// A morning, weekly or monthly brief that is a routine of the person's own (asked for in chat, so signed with no slot) draws the Brief card with none of the model's
// prose, end to end in workerd.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { isIntakeCall, type ScriptedModel, scriptedModel, splitModel } from "@sylo/loop/testing";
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
const WAIT_MS = 20_000;
const FLOW_MS = 120_000;

afterEach(() => {
  vi.restoreAllMocks();
  model.streamFn = undefined;
});

function serve(backend: TestBackend): void {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    return url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(new Request(input, init)) : real(input, init);
  });
}

function later(): string {
  const at = new Date(Math.ceil((Date.now() + 10 * MINUTE) / MINUTE) * MINUTE);
  return `${String(at.getUTCHours()).padStart(2, "0")}:${String(at.getUTCMinutes()).padStart(2, "0")}`;
}

const presence = (device: Device): string | undefined => device.arrivals.flatMap(({ frame }) => (frame.type === "presence" ? [frame.state] : [])).at(-1);
const idle = (device: Device): Promise<void> => vi.waitFor(() => expect(["idle", "needs-you"]).toContain(presence(device)), { timeout: WAIT_MS });
const intakeModel = (): ScriptedModel =>
  scriptedModel([], { text: [JSON.stringify({ ack: "", items: [{ words: "x", route: "answer" }] })] }, { answersIntake: true });

const PROSE = "good morning, here is your day in a long lowercase paragraph";

interface OwnRun {
  readonly said: string[];
  readonly task: ScriptedModel;
}

/** A routine of the person's own, signed and run `runs` times; the task model answers each run with the next of `replies`. */
async function ownRoutine(instructions: string, replies: readonly string[] = [PROSE]): Promise<OwnRun> {
  const person = new TestPerson();
  const backend = new TestBackend(person);
  serve(backend);
  await keyRelease.fetch("https://keyrelease.internal/test/up");
  const device = await connect(person.name, modes);
  const welcome = (await device.open(0, 4)).find((each) => each.type === "welcome" || each.type === "rekey");
  const activationKey = welcome?.type === "welcome" || welcome?.type === "rekey" ? welcome.activationKey : undefined;
  if (activationKey === undefined) {
    throw new Error("no activation key");
  }
  const { id: _, ...session } = person.session(activationKey);
  device.send(session);
  await device.drain();
  const conversation = scriptedModel([
    { commands: [`sylo schedule create --title 'My brief' --instructions '${instructions}' --at ${later()} --tz UTC`] },
    { text: ["Sign it on your phone."] },
    { text: ["It's set."] },
  ]);
  const task = scriptedModel(replies.map((text) => ({ text: [text] })));
  const split = splitModel(conversation, task);
  const intake = intakeModel();
  model.streamFn = (modelArg, context, options) =>
    isIntakeCall(context.messages) ? intake.streamFn(modelArg, context, options) : split(modelArg, context, options);
  device.send({ type: "send", clientMessageId: `ask-${crypto.randomUUID()}`, text: "Set up a routine" });
  const opened = await device.until((each) => each.type === "card" && each.kind === "routine" && each.state === "open", WAIT_MS);
  const card = opened.frame as RoutineCardFrame;
  const routine = person.routineIntent(card);
  backend.putDeposit(person, routine);
  device.send({ type: "routine_intent", intent: routine.intent, cardId: card.cardId });
  await device.until((each) => each.type === "card" && each.kind === "routine" && each.cardId === card.cardId && each.state === "signed", WAIT_MS);
  await vi.waitFor(() => expect(conversation.calls.length).toBe(3), { timeout: WAIT_MS });
  await idle(device);
  for (const [index] of replies.entries()) {
    const requestId = `run-${crypto.randomUUID()}`;
    const asker = await connect(person.name, modes);
    await asker.open(0, 6);
    await asker.drain();
    asker.send({ type: "routine_run", requestId, routine: routine.routine });
    await asker.until((each) => each.type === "routine_run_result" && each.requestId === requestId, WAIT_MS);
    await runInDurableObject(stubOf(person.name), (instance) => instance.alarm());
    await vi.waitFor(() => expect(task.calls.length).toBe(index + 1), { timeout: WAIT_MS });
    await idle(device);
  }
  const said = device.arrivals.flatMap((arrival) =>
    arrival.frame.type === "message" && arrival.frame.from === "sylo" && arrival.frame.text !== "It's set." && !/phone/u.test(arrival.frame.text)
      ? [arrival.frame.text]
      : [],
  );
  return { said, task };
}

const ownBrief = async (instructions: string): Promise<string[]> => (await ownRoutine(instructions)).said;

/** Everything a call put in front of the model, as one string. */
const seenBy = (call: ScriptedModel["calls"][number]): string => JSON.stringify(call.wire);

describe("a brief the person asked for", { timeout: FLOW_MS }, () => {
  it("a routine that says it briefs each morning draws the brief (by code, with no weather where there is no place), and none of the model's prose is shown", async () => {
    const said = await ownBrief("Brief me each morning on my day and the weather");
    expect(said.join("\n")).not.toContain("lowercase paragraph");
    expect(said.join("\n")).toMatch(/^Your day, \d{4}-\d{2}-\d{2}\./u);
    // a headed card in short lines that starts with a capital, never the model's one paragraph
    expect(said.join("\n").split("\n").length).toBeGreaterThan(1);
  });

  it("a routine of other words reaches the model told how to write and what it already told them", async () => {
    const first = "Telnyx is below its balance. Your gmail isn't connected.";
    const { task } = await ownRoutine("Check my telnyx balance and my mail each morning, and tell me what needs me", [first, "Nothing new."]);
    const [one, two] = task.calls.map(seenBy);
    expect(one).toContain("sentence case");
    expect(two).toContain(first);
    expect(two).toContain("is not said again");
  });
});
