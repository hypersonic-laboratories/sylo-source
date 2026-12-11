// The task-equals-main-thread guard (lab, no gates): a task nothing of the person's words about reminders or a list started has the books the main thread has. It sets and cancels a reminder,
// adds and removes a to-do, saves a detail and searches the chat, and none is refused; and the same holds for a task that holds a browser, which keeps `calc run` and the chat search.
// The words that start it say nothing of a reminder or a list (a sentence the regex of `asksFor` cannot read), so only the no-gates wiring can let it through.
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { commandResults, isIntakeCall, readingModel, type ScriptedModel, scriptedModel } from "@sylo/loop/testing";
import { LOOK_MINOR } from "@sylo/protocol/client/watch";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

const keyRelease = (env as unknown as { readonly KEYRELEASE: Fetcher }).KEYRELEASE;
const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };
const WAIT_MS = 20_000;

afterEach(() => {
  vi.restoreAllMocks();
  model.streamFn = undefined;
});

/** A lab account with a device holding its session. */
async function setUp(): Promise<Device> {
  const person = new TestPerson();
  const backend = new TestBackend(person);
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    return url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(new Request(input, init)) : real(input, init);
  });
  await keyRelease.fetch("https://keyrelease.internal/test/up");
  const device = await connect(person.name, modes);
  const welcome = (await device.open(0, LOOK_MINOR)).find((frame) => frame.type === "welcome" || frame.type === "rekey");
  const activationKey = welcome?.type === "welcome" || welcome?.type === "rekey" ? welcome.activationKey : undefined;
  if (activationKey === undefined) {
    throw new Error("no activation key");
  }
  const { id: _, ...session } = person.session(activationKey);
  device.send(session);
  await device.drain();
  return device;
}

/** The intake call's answer: what the plan holds for the message (an answer with no act when none is given). */
const planned = (scripted: ScriptedModel, item: Readonly<Record<string, unknown>> = { words: "x", route: "answer" }): StreamFn => {
  const intake = scriptedModel([], { text: [JSON.stringify({ ack: "", items: [item] })] }, { answersIntake: true });
  return (modelArg, context, options) =>
    isIntakeCall(context.messages) ? intake.streamFn(modelArg, context, options) : scripted.streamFn(modelArg, context, options);
};

const presence = (device: Device): string | undefined => device.arrivals.flatMap(({ frame }) => (frame.type === "presence" ? [frame.state] : [])).at(-1);

const OBLIQUE = "치과 얘기 좀 정리해줘, 내일 아침이면 좋겠고 잊지 않게";

/** Sends `OBLIQUE`, whose turn model starts a task (`start`) that runs `steps`, one per call; what each of its commands answered, once the task is over. */
async function runTask(device: Device, start: string, steps: (results: readonly string[]) => readonly string[]): Promise<readonly string[]> {
  let last: readonly string[] = [];
  const task = readingModel((results, call) => {
    last = results;
    const commands = steps(results);
    return call <= commands.length ? { commands: [commands[call - 1] ?? ""] } : { text: ["Task over."] };
  });
  const turn = scriptedModel([{ commands: [start] }, { text: ["On it."] }]);
  const rest = planned(turn);
  model.streamFn = (modelArg, context, options) =>
    !isIntakeCall(context.messages) && JSON.stringify(context.messages).includes("Your task: Dentist")
      ? task.streamFn(modelArg, context, options)
      : rest(modelArg, context, options);
  device.send({ type: "send", clientMessageId: crypto.randomUUID(), text: OBLIQUE });
  await vi.waitFor(() => expect(task.calls.length).toBeGreaterThan(0), { timeout: WAIT_MS });
  await vi.waitFor(() => expect(last.length).toBeGreaterThanOrEqual(1), { timeout: WAIT_MS });
  await vi.waitFor(() => expect(["idle", "needs-you"]).toContain(presence(device)), { timeout: WAIT_MS });
  return last;
}

const START = "sylo task start --title 'Dentist' --brief 'Sort out the dentist.'";
const idIn = (line: string | undefined): string => (line ?? "").replace(/^[\s\S]*?\b(m-[a-z0-9]+)\b[\s\S]*$/u, "$1");
const REFUSALS = /not_allowed|not_asked|no change to it was asked|only for the person|unknown_namespace|is read only in a turn/iu;

describe("lab: a task has the main thread's books (no gates)", { timeout: 90_000 }, () => {
  it("a task whose words never mention a reminder or a list sets and cancels a reminder, adds and removes a to-do, saves a detail and searches the chat: none is refused", async () => {
    const device = await setUp();
    const at = `${new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)}T08:00`;
    const out = await runTask(device, START, (results) => [
      `sylo remind add --text 'call the dentist' --at ${at} --zone UTC`,
      `sylo remind cancel --id ${idIn(results[0])}`,
      "sylo todo add --title 'Book the cleaning'",
      "sylo todo remove --title 'Book the cleaning'",
      "sylo details add --type email --value 'ana@example.com' --label Work",
      "sylo note search --query dentist --in chats",
    ]);
    expect(out).toHaveLength(6);
    expect(out[0]).toContain("Reminder set");
    expect(out[1]).toContain("Reminder cancelled");
    expect(out[2]).toMatch(/added|Added|on your list/iu);
    expect(out[3]).toMatch(/removed|Removed|taken off/iu);
    for (const each of out) {
      expect(each).not.toMatch(REFUSALS);
    }
  });

  it("a task that holds a browser keeps `calc run` and the chat search", async () => {
    const device = await setUp();
    const out = await runTask(device, "sylo task start --browser --url 'https://shop.example.com/' --title 'Dentist' --brief 'Sort out the dentist.'", () => [
      'sylo calc run --code "console.log(6 * 7)"',
      "sylo note search --query dentist --in chats",
    ]);
    expect(out[0]).toContain("42");
    expect(out[1]).not.toMatch(REFUSALS);
  });
});

describe("lab: the main thread sets and cancels a reminder the words never name", { timeout: 90_000 }, () => {
  /** A turn that sends `text` and runs `commands`; what they answered. */
  async function turn(device: Device, text: string, commands: readonly string[]): Promise<string> {
    const scripted = scriptedModel([{ commands: [...commands] }, { text: ["Done."] }]);
    model.streamFn = planned(scripted);
    device.send({ type: "send", clientMessageId: crypto.randomUUID(), text });
    await vi.waitFor(() => expect(scripted.calls.length).toBeGreaterThanOrEqual(2), { timeout: WAIT_MS });
    await vi.waitFor(() => expect(["idle", "needs-you"]).toContain(presence(device)), { timeout: WAIT_MS });
    return commandResults(scripted.calls.at(-1)?.messages ?? []).join("\n");
  }
  const reminders = (device: Device) => device.arrivals.flatMap(({ frame }) => (frame.type === "reminders" ? [frame.reminders] : [])).at(-1) ?? [];

  it("sets one on words the reading of their words does not match, and cancels it on words that do not say cancel", async () => {
    const device = await setUp();
    const at = `${new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)}T08:00`;
    const set = await turn(device, "치과 일 잊지 않게 내일 아침 8시에 알려줘", [`sylo remind add --text 'call the dentist' --at ${at} --zone UTC`]);
    expect(set).toContain("Reminder set");
    expect(reminders(device)).toMatchObject([{ text: "call the dentist" }]);
    const id = reminders(device)[0]?.id ?? "";
    const cancelled = await turn(device, "그건 이제 필요 없어", [`sylo remind cancel --id ${id}`]);
    expect(cancelled).toContain("Reminder cancelled");
    expect(reminders(device)).toEqual([]);
  });
});
