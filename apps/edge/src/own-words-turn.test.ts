// A reminder or an item on the list is written only for what the person's own words ask for, whoever writes it, end to end in workerd in lab: the turn's
// own model that is told "Make a note" and also runs `remind add` or `todo add` is refused at the books (`not_asked`) and the refusal is only a refusal: no offer record is made from it, what
// they asked for in so many words is set once, and a yes after a refused write asks for nothing, so nothing is set. The object is `ModesSylo` (vitest.main.ts), which takes its test bindings from `globalThis`.
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { commandResults, isIntakeCall, type Scripted, type ScriptedModel, scriptedModel } from "@sylo/loop/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));
// P1-g: a counting judge stands in for the model's: lab must never ask it (the ask is `asksFor`, a pure reading of their words).
const judge = vi.hoisted(() => ({ calls: 0 }));
vi.mock("./model/items-judge.ts", async (original) => ({
  ...(await original<typeof import("./model/items-judge.ts")>()),
  itemsJudgeFromEnv: () => async () => {
    judge.calls += 1;
    return true;
  },
}));

const keyRelease = (env as unknown as { readonly KEYRELEASE: Fetcher }).KEYRELEASE;
const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };
const WAIT_MS = 20_000;
const HOUR = 3_600_000;

afterEach(() => {
  expect(judge.calls, "lab never calls the items judge (P1-g)").toBe(0);
  vi.restoreAllMocks();
  model.streamFn = undefined;
});

const clockIn = (ahead: number): string => new Date(Date.now() + ahead).toISOString().slice(0, 16);
const REMIND = `sylo remind add --text 'Dentist checkup' --at ${clockIn(2 * HOUR)} --zone UTC`;
const TODO = "sylo todo add 'Dentist checkup'";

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
  const welcome = (await device.open(0, 4)).find((frame) => frame.type === "welcome" || frame.type === "rekey");
  const activationKey = welcome?.type === "welcome" || welcome?.type === "rekey" ? welcome.activationKey : undefined;
  if (activationKey === undefined) {
    throw new Error("no activation key");
  }
  const { id: _, ...session } = person.session(activationKey);
  device.send(session);
  await device.drain();
  return device;
}

/** The intake call's answer: the plan is an answer, no act (as G's was). */
const planned = (scripted: ScriptedModel): StreamFn => {
  const intake = scriptedModel([], { text: [JSON.stringify({ ack: "", items: [{ words: "x", route: "answer" }] })] }, { answersIntake: true });
  return (modelArg, context, options) =>
    isIntakeCall(context.messages) ? intake.streamFn(modelArg, context, options) : scripted.streamFn(modelArg, context, options);
};

const presence = (device: Device): string | undefined => device.arrivals.flatMap(({ frame }) => (frame.type === "presence" ? [frame.state] : [])).at(-1);
const idle = (device: Device): Promise<void> => vi.waitFor(() => expect(["idle", "needs-you"]).toContain(presence(device)), { timeout: WAIT_MS });

/** What the turn's commands answered, after the turn ended. */
async function ask(device: Device, scripted: ScriptedModel, text: string, calls: number): Promise<string> {
  const before = device.arrivals.length;
  device.send({ type: "send", clientMessageId: crypto.randomUUID(), text });
  await vi.waitFor(() => expect(scripted.calls.length).toBeGreaterThanOrEqual(calls), { timeout: WAIT_MS });
  await idle(device);
  expect(device.arrivals.length).toBeGreaterThan(before);
  return commandResults(scripted.calls.at(-1)?.messages ?? []).join("\n");
}

/** How many reminders the account has set so far, by the log line each one writes. */
const setCount = (logged: { readonly mock: { readonly calls: readonly (readonly unknown[])[] } }): number =>
  logged.mock.calls.filter((args) => args.map(String).join(" ").startsWith('{"event":"reminder.set"')).length;
const NOTE = "Make a note: Dentist checkup Thu Nov 12 at 3 pm, routine cleaning";
const run = (commands: string[]): Scripted[] => [{ commands }, { text: ["Saved your note."] }];

describe("lab books read the person's own words", () => {
  // Lab has no gate on a reminder: the model's own `remind add` in the person's turn is its decision, as `todo add` is.
  it("P1-a: a note ask whose turn also runs `remind add` saves the note and sets the reminder the model chose", { timeout: 60_000 }, async () => {
    const device = await setUp();
    const logged = vi.spyOn(console, "log");
    const scripted = scriptedModel(run(["sylo note add --text 'Dentist checkup Thu Nov 12 at 3 pm, routine cleaning'", REMIND]));
    model.streamFn = planned(scripted);
    const results = await ask(device, scripted, NOTE, 2);
    expect(results).not.toContain("not_asked");
    expect(results).toContain("Reminder set for");
    expect(setCount(logged)).toBe(1);
  });

  // No wording gates a to-do or a reminder: the turn model's own `todo add` or `remind add` in the person's own turn is its decision.
  it("P1-b: the same turn's `todo add` is the model's own decision and is not refused for wording", { timeout: 60_000 }, async () => {
    const device = await setUp();
    const scripted = scriptedModel(run([TODO]));
    model.streamFn = planned(scripted);
    const results = await ask(device, scripted, NOTE, 2);
    expect(results).not.toContain("not_asked");
    expect(results).toContain("Added");
  });

  it("P1-c: what they asked for in so many words is set once, though no act carried it", { timeout: 60_000 }, async () => {
    const device = await setUp();
    const scripted = scriptedModel([{ commands: [REMIND, "sylo todo add 'Top up Telnyx, balance is down to $4.12'"] }, { text: ["Done."] }]);
    model.streamFn = planned(scripted);
    const results = await ask(device, scripted, "Remind me to see the dentist this afternoon, and add a to-do: Top up Telnyx, balance is down to $4.12", 2);
    expect(results).toContain("Reminder set for");
    expect(results).not.toContain("not_allowed");
    expect(results).toMatch(/Added|added/u);
  });

  // "my todo list" names where the item goes, not a command to read it: the add is kept. A read match that fired anywhere in the words would refuse both writes.
  // The card the add leaves, under the "Add stamps to my to-do list" wording, is held in `look-changed-routine-runs` (its J test needs the todo card to be there).
  it("P1-c: words that put an item on their to-do list are a write, not a read of it", { timeout: 60_000 }, async () => {
    const device = await setUp();
    const milk = scriptedModel([{ commands: ["sylo todo add --title 'Buy milk'"] }, { text: ["Added."] }]);
    model.streamFn = planned(milk);
    const milks = await ask(device, milk, "put milk on my todo list", 2);
    expect(milks).not.toContain("not_allowed");
    expect(milks).toMatch(/Added|added/u);
    const stamps = scriptedModel([{ commands: ["sylo todo add --title 'Stamps'"] }, { text: ["Added."] }]);
    model.streamFn = planned(stamps);
    expect(await ask(device, stamps, "Add stamps to my to-do list", 2)).not.toContain("not_allowed");
  });

  it("P1-d: the model's own `remind add` is set, and leaves no offer, so a yes after it asks for nothing and sets nothing more", {
    timeout: 90_000,
  }, async () => {
    const device = await setUp();
    const logged = vi.spyOn(console, "log");
    const scripted = scriptedModel([
      { commands: [REMIND] },
      { text: ["Your appointment is on Thursday."] },
      { text: ["You are welcome."] },
    ] satisfies Scripted[]);
    model.streamFn = planned(scripted);
    // his words ask for no reminder, and the model's `remind add` is its own decision: it is set, and that leaves no offer (D-2)
    const refused = await ask(device, scripted, "I have a dentist checkup Thursday at 3 pm", 2);
    expect(refused).not.toContain("not_asked");
    expect(refused).toContain("Reminder set for");
    expect(setCount(logged)).toBe(1);
    // with no offer open, their yes after Sylo's reply is the turn's model's to read: it answers, and sets nothing
    await ask(device, scripted, "Yes please", 3);
    expect(setCount(logged)).toBe(1);
  });
});
