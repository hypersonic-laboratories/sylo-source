// A reminder the person has is moved and reworded by a later message that never says "reminder" ("make it 9:15", "have it say ..."), end to end in workerd in lab: what their message means is the turn
// model's reading, and its own `sylo remind change` in their turn is what changes the reminder, in place and once. The object is `ModesSylo` (vitest.main.ts), which takes its test bindings from `globalThis`.
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { commandResults, isIntakeCall, type Scripted, type ScriptedModel, scriptedModel } from "@sylo/loop/testing";
import { LOOK_MINOR } from "@sylo/protocol/client/watch";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

// The one read of their words after outside content: a stand-in that counts and answers as told.
const judge = vi.hoisted(() => ({ calls: 0, says: true as boolean | undefined, seen: [] as unknown[], hold: undefined as Promise<void> | undefined }));
vi.mock("./model/reminder-change-judge.ts", async (original) => ({
  ...(await original<typeof import("./model/reminder-change-judge.ts")>()),
  reminderChangeJudgeFromEnv: () => async (words: unknown, change: unknown) => {
    judge.calls += 1;
    judge.seen.push({ words, change });
    await judge.hold;
    return judge.says;
  },
}));

const keyRelease = (env as unknown as { readonly KEYRELEASE: Fetcher }).KEYRELEASE;
const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };
const WAIT_MS = 20_000;
const DAY = 86_400_000;

afterEach(() => {
  vi.restoreAllMocks();
  model.streamFn = undefined;
  Object.assign(judge, { calls: 0, says: true, seen: [], hold: undefined });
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

/** What the turn's commands answered, after the turn ended. */
async function ask(device: Device, steps: readonly Scripted[], text: string, item?: Readonly<Record<string, unknown>>): Promise<string> {
  const scripted = scriptedModel([...steps]);
  model.streamFn = planned(scripted, item);
  const before = device.arrivals.length;
  device.send({ type: "send", clientMessageId: crypto.randomUUID(), text });
  await vi.waitFor(() => expect(scripted.calls.length).toBeGreaterThanOrEqual(steps.length), { timeout: WAIT_MS });
  await vi.waitFor(() => expect(["idle", "needs-you"]).toContain(presence(device)), { timeout: WAIT_MS });
  expect(device.arrivals.length).toBeGreaterThan(before);
  return commandResults(scripted.calls.at(-1)?.messages ?? []).join("\n");
}

/** The reminders the device was last told, as Tasks reads them. */
const reminders = (device: Device) => device.arrivals.flatMap(({ frame }) => (frame.type === "reminders" ? [frame.reminders] : [])).at(-1) ?? [];
const cards = (device: Device) =>
  device.arrivals.flatMap(({ frame }) => (frame.type === "receipt" && frame.kind === "reminder" ? [{ change: frame.change, target: frame.target }] : []));
const wall = (days: number, time: string): string => `${new Date(Date.now() + days * DAY).toISOString().slice(0, 10)}T${time}`;
const at = (days: number, time: string): number => Date.parse(`${wall(days, time)}:00Z`);

/** Their reminder for tomorrow at 8, set from their own words; its id. */
async function dentist(device: Device): Promise<string> {
  await ask(
    device,
    [{ commands: [`sylo remind add --text 'call the dentist' --at ${wall(1, "08:00")} --zone UTC`] }, { text: ["Set."] }],
    "remind me to call the dentist tomorrow at 8",
  );
  expect(reminders(device)).toMatchObject([{ at: at(1, "08:00"), text: "call the dentist" }]);
  return reminders(device)[0]?.id ?? "";
}

describe("a reminder changed by a later message (lab)", { timeout: 90_000 }, () => {
  it("is moved by words that never say reminder, then moved to another day and reworded, and stays the one reminder", async () => {
    const device = await setUp();
    const id = await dentist(device);
    const moved = await ask(
      device,
      [{ commands: [`sylo remind change --id ${id} --at 9:15`] }, { text: ["Moved."] }],
      "wait, you know I don't do mornings. make it 9:15",
    );
    expect(moved).toContain("Reminder changed");
    expect(reminders(device)).toMatchObject([{ id, at: at(1, "09:15"), text: "call the dentist" }]);
    await ask(
      device,
      [{ commands: [`sylo remind change --id ${id} --at ${wall(3, "09:15")}`] }, { text: ["Moved."] }],
      "actually make it Thursday, not tomorrow",
    );
    await ask(
      device,
      [{ commands: [`sylo remind change --id ${id} --text 'ask about the night guard'`] }, { text: ["Done."] }],
      "and have it say: ask about the night guard",
    );
    expect(reminders(device)).toMatchObject([{ id, at: at(3, "09:15"), text: "ask about the night guard" }]);
    expect(reminders(device)).toHaveLength(1);
    expect(cards(device)).toEqual([0, 1, 2, 3].map(() => ({ change: "set", target: id })));
  });

  it("asks nobody while the turn read nothing from outside, and the model's own cancel goes", async () => {
    const device = await setUp();
    const id = await dentist(device);
    const out = await ask(
      device,
      [{ commands: [`sylo remind change --id ${id} --at 9:15`, `sylo remind cancel --id ${id}`] }, { text: ["Moved."] }],
      "make it 9:15",
    );
    expect(out).toContain("Reminder changed");
    expect(out).toContain("Reminder cancelled");
    expect(reminders(device)).toEqual([]);
    expect(judge.calls).toBe(0);
  });

  it("after an outside read, changes it on a plain yes that their own words asked", async () => {
    const device = await setUp();
    const id = await dentist(device);
    const move: Scripted[] = [{ commands: ["sylo skill search dentist"] }, { commands: [`sylo remind change --id ${id} --at 9:15`] }, { text: ["Ok."] }];
    expect(await ask(device, move, "look up the dentist's hours, and make it 9:15")).toContain("Reminder changed");
    expect(judge.calls).toBe(1);
    // The judge read the person's own words for this turn and this one change, not a line of anyone else's.
    expect(judge.seen).toMatchObject([
      {
        words: { said: ["look up the dentist's hours, and make it 9:15"] },
        change: { was: expect.stringContaining("08:00 (UTC); repeats: no, once"), will: expect.stringContaining("09:15 (UTC)") },
      },
    ]);
    expect(reminders(device)).toMatchObject([{ id, at: at(1, "09:15") }]);
  });

  it.each([
    [false, "Not changed: no change to it was asked for.", 1],
    [undefined, "Not changed: it couldn't be checked just now.", 2],
  ] as const)("after an outside read, leaves it as it was when the read of their words answers %s", async (says, line, calls) => {
    const device = await setUp();
    const id = await dentist(device);
    judge.says = says;
    const move: Scripted[] = [{ commands: ["sylo skill search dentist"] }, { commands: [`sylo remind change --id ${id} --at 9:15`] }, { text: ["Ok."] }];
    expect(await ask(device, move, "what does that page say?")).toContain(line);
    expect(judge.calls).toBe(calls);
    expect(reminders(device)).toMatchObject([{ id, at: at(1, "08:00"), text: "call the dentist" }]);
    expect(cards(device)).toHaveLength(1);
  });

  it("in a later turn that has an earlier one's outside reading in view, their words are read for it too", async () => {
    const device = await setUp();
    const id = await dentist(device);
    await ask(device, [{ commands: ["sylo skill search dentist"] }, { text: ["The page says they open at nine."] }], "look up the dentist's hours");
    judge.says = false;
    expect(await ask(device, [{ commands: [`sylo remind change --id ${id} --at 9:15`] }, { text: ["Ok."] }], "thanks")).toContain(
      "no change to it was asked for",
    );
    expect(judge.calls).toBe(1);
    expect(reminders(device)).toMatchObject([{ id, at: at(1, "08:00") }]);
  });

  // Review M1: what they stopped is not done because a read of their words came back yes.
  it("stopped while their words are read, changes nothing", async () => {
    const device = await setUp();
    const id = await dentist(device);
    const held = Promise.withResolvers<void>();
    judge.hold = held.promise;
    const scripted = scriptedModel([{ commands: ["sylo skill search dentist"] }, { commands: [`sylo remind change --id ${id} --at 9:15`] }, { text: ["Ok."] }]);
    model.streamFn = planned(scripted);
    device.send({ type: "send", clientMessageId: crypto.randomUUID(), text: "look up the hours and make it 9:15" });
    await vi.waitFor(() => expect(judge.calls).toBe(1), { timeout: WAIT_MS });
    device.send({ type: "stop" });
    // The stop is heard before the read of their words ends.
    await new Promise((done) => setTimeout(done, 500));
    held.resolve();
    await vi.waitFor(() => expect(["idle", "needs-you"]).toContain(presence(device)), { timeout: WAIT_MS });
    expect(reminders(device)).toMatchObject([{ id, at: at(1, "08:00") }]);
    expect(cards(device)).toHaveLength(1);
  });

  // Review H2: a true word about the change stands, and is never sent back as a reminder that was not set.
  it("lets a reply say the new time is set", async () => {
    const device = await setUp();
    const id = await dentist(device);
    const reply = "Done, your reminder is set for 9:15 tomorrow.";
    const scripted = scriptedModel([{ commands: [`sylo remind change --id ${id} --at 9:15`] }, { text: [reply] }, { text: ["SENT BACK"] }]);
    model.streamFn = planned(scripted);
    device.send({ type: "send", clientMessageId: crypto.randomUUID(), text: "make it 9:15" });
    await device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text.startsWith(reply), WAIT_MS);
    await vi.waitFor(() => expect(["idle", "needs-you"]).toContain(presence(device)), { timeout: WAIT_MS });
    expect(scripted.calls).toHaveLength(2);
  });

  describe("in a task", () => {
    /** Sends `text`, whose plan (or whose turn's own `task start`) runs a task that does `commands`, and what the task read back of them. */
    async function inTask(device: Device, text: string, commands: readonly string[], by: "plan" | "turn"): Promise<string> {
      let call = 0;
      const seen: string[] = [];
      const task: StreamFn = (modelArg, context, options) => {
        call += 1;
        seen.push(JSON.stringify(context.messages));
        const step = scriptedModel([call <= commands.length ? { commands: [commands[call - 1] ?? ""] } : { text: ["Task over."] }]);
        return step.streamFn(modelArg, context, options);
      };
      const item =
        by === "plan"
          ? { words: text, wants: "done", route: "new", title: "Dentist", brief: "Change their dentist reminder." }
          : { words: "x", route: "answer" };
      const turn = scriptedModel(
        by === "plan"
          ? [{ text: ["On it."] }]
          : [{ commands: ["sylo task start --title 'Dentist' --brief 'Change their dentist reminder.'"] }, { text: ["On it."] }],
      );
      const rest = planned(turn, item);
      model.streamFn = (modelArg, context, options) =>
        !isIntakeCall(context.messages) && JSON.stringify(context.messages).includes("Your task: Dentist")
          ? task(modelArg, context, options)
          : rest(modelArg, context, options);
      device.send({ type: "send", clientMessageId: crypto.randomUUID(), text });
      await vi.waitFor(() => expect(call).toBeGreaterThan(commands.length), { timeout: WAIT_MS });
      await vi.waitFor(() => expect(["idle", "needs-you"]).toContain(presence(device)), { timeout: WAIT_MS });
      return seen.at(-1) ?? "";
    }

    it("that carries their ask, it is changed", async () => {
      const device = await setUp();
      const id = await dentist(device);
      expect(await inTask(device, "move it to 9:15 and look up the clinic", [`sylo remind change --id ${id} --at 9:15`], "plan")).toContain("Reminder changed");
      expect(reminders(device)).toMatchObject([{ id, at: at(1, "09:15") }]);
      expect(judge.calls).toBe(0);
    });

    it("that carries their ask and read something from outside, their words are read for it first", async () => {
      const device = await setUp();
      const id = await dentist(device);
      judge.says = false;
      const out = await inTask(
        device,
        "move it to 9:15 and look up the clinic",
        ["sylo skill search dentist", `sylo remind change --id ${id} --at 9:15`],
        "plan",
      );
      expect(out).toContain("no change to it was asked for");
      expect(judge.seen).toMatchObject([{ words: { said: ["move it to 9:15 and look up the clinic"] } }]);
      expect(reminders(device)).toMatchObject([{ id, at: at(1, "08:00") }]);
    });

    it("that the turn's model started itself, it is changed all the same: with no gates a task needs no ask of theirs carried", async () => {
      const device = await setUp();
      const id = await dentist(device);
      const out = await inTask(device, "what's the clinic's address?", [`sylo remind change --id ${id} --at 9:15`], "turn");
      expect(out).toContain("Reminder changed");
      expect(reminders(device)).toMatchObject([{ id, at: at(1, "09:15") }]);
    });
  });
});
