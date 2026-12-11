// A reminder set or moved against something the person has told their Sylo ("never before 9am", and a reminder at 8), end to end in workerd in lab: it is set as they asked, and the reply says their
// line beside it. The object is `ModesSylo` (vitest.main.ts), which takes its test bindings from `globalThis`.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { INDEX_DIM } from "@sylo/loop/memory-index";
import { commandResults, isIntakeCall, type Scripted, scriptedModel } from "@sylo/loop/testing";
import { LOOK_MINOR } from "@sylo/protocol/client/watch";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Embedder } from "./model/embed.ts";
import { syloStub } from "./sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

const tomorrow = (): string => new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined, embedder: undefined as Embedder | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));
vi.mock("./model/embed.ts", async (original) => ({ ...(await original<typeof import("./model/embed.ts")>()), embedderFromEnv: () => model.embedder }));
// The writer of a standing instruction: the person's own words are the line.
vi.mock("./model/instruction-writer.ts", () => ({
  instructionWriterFromEnv: () => async (input: { readonly message: string }) => JSON.stringify({ act: "add", line: input.message }),
}));
// The read of which lines rule out some hours: a stand-in that says each line holding `finds` rules out all before 9, and keeps what it was shown. `allowed` is the host's own word for a person
// whose words may be read by a provider of Sylo's.
const reader = vi.hoisted(() => ({
  finds: "9am" as string | undefined,
  hold: undefined as Promise<void> | undefined,
  seen: [] as string[][],
  guards: [] as unknown[],
}));
vi.mock("./model/reminder-rule-judge.ts", async (original) => ({
  ...(await original<typeof import("./model/reminder-rule-judge.ts")>()),
  reminderRuleReaderFromEnv:
    (_env: unknown, _onCall: unknown, allowed: () => boolean) => (guard: unknown) => async (lines: readonly { readonly text: string }[]) => {
      if (!allowed()) {
        return undefined;
      }
      reader.seen.push(lines.map((line) => line.text));
      reader.guards.push(guard);
      await reader.hold;
      return lines.flatMap((line, place) =>
        reader.finds !== undefined && line.text.includes(reader.finds)
          ? [{ line: place, kind: "never" as const, days: [1, 2, 3, 4, 5, 6, 7], from: 0, to: 540 }]
          : [],
      );
    },
}));

const keyRelease = (env as unknown as { readonly KEYRELEASE: Fetcher }).KEYRELEASE;
const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };
const WAIT_MS = 20_000;
const DAY = 86_400_000;
const RULE = "From now on, never set anything up for me before 9am";

afterEach(() => {
  vi.restoreAllMocks();
  Object.assign(model, { streamFn: undefined, embedder: undefined });
  Object.assign(reader, { finds: "9am", hold: undefined, seen: [], guards: [] });
});

async function setUp(): Promise<{ device: Device; person: TestPerson }> {
  const person = new TestPerson();
  const backend = new TestBackend(person);
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    return url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(new Request(input, init)) : real(input, init);
  });
  await keyRelease.fetch("https://keyrelease.internal/test/up");
  const device = await connect(person.name, modes);
  device.send({ type: "hello", minor: LOOK_MINOR, afterSeq: 0, client: "test/1.0", zone: "UTC" });
  const welcome = (await device.drain()).find((frame) => frame.type === "welcome" || frame.type === "rekey");
  const activationKey = welcome?.type === "welcome" || welcome?.type === "rekey" ? welcome.activationKey : undefined;
  if (activationKey === undefined) {
    throw new Error("no activation key");
  }
  const { id: _, ...session } = person.session(activationKey);
  device.send(session);
  await device.drain();
  return { device, person };
}

const presence = (device: Device): string | undefined => device.arrivals.flatMap(({ frame }) => (frame.type === "presence" ? [frame.state] : [])).at(-1);
const reminders = (device: Device) => device.arrivals.flatMap(({ frame }) => (frame.type === "reminders" ? [frame.reminders] : [])).at(-1) ?? [];
const replies = (device: Device): string[] => device.arrivals.flatMap(({ frame }) => (frame.type === "message" && frame.from === "sylo" ? [frame.text] : []));
const wall = (days: number, time: string): string => `${new Date(Date.now() + days * DAY).toISOString().slice(0, 10)}T${time}`;
const at = (days: number, time: string): number => Date.parse(`${wall(days, time)}:00Z`);

/** Says `text`, whose plan is `item` and whose turn's model does `steps`; what its last command answered, once the turn is over and a reply has come. */
async function say(device: Device, text: string, item: Readonly<Record<string, unknown>>, steps: readonly Scripted[] = [{ text: ["Ok."] }]): Promise<string> {
  const scripted = scriptedModel([...steps]);
  const intake = scriptedModel([], { text: [JSON.stringify({ ack: "", items: [item] })] }, { answersIntake: true });
  model.streamFn = (modelArg, context, options) =>
    isIntakeCall(context.messages) ? intake.streamFn(modelArg, context, options) : scripted.streamFn(modelArg, context, options);
  const before = replies(device).length;
  device.send({ type: "send", clientMessageId: crypto.randomUUID(), text });
  await vi.waitFor(() => expect(replies(device).length).toBeGreaterThan(before), { timeout: WAIT_MS });
  await vi.waitFor(() => expect(["idle", "needs-you"]).toContain(presence(device)), { timeout: WAIT_MS });
  return commandResults(scripted.calls.at(-1)?.messages ?? []).at(-1) ?? "";
}

/** Keeps `notes` as the person writes them, and waits until they are in the index, which takes them on the object's alarm. */
async function keep(device: Device, person: TestPerson, notes: readonly { readonly text: string; readonly sensitive?: true }[]): Promise<void> {
  const embedded: string[] = [];
  model.embedder = {
    model: "fake/one",
    embed: (texts) => {
      embedded.push(...texts);
      return Promise.resolve({ vectors: texts.map(() => new Float32Array(INDEX_DIM).fill(1)), tokens: 1, costUsd: 0.000001 });
    },
  };
  for (const [place, note] of notes.entries()) {
    device.send({ type: "note_add", opId: `op-${place}`, ...note });
  }
  await device.drain();
  await vi.waitFor(
    async () => {
      await runInDurableObject(syloStub(modes, person.name), async (instance, state) => {
        state.storage.kv.put("memory-index.due", 1);
        await instance.alarm();
      });
      expect(embedded.join("\n")).toContain(notes[0]?.text);
    },
    { timeout: WAIT_MS, interval: 250 },
  );
}

const ASK = "remind me to call the dentist tomorrow at 8am";
const eight = { words: ASK, wants: "done", route: "answer", act: { remind: { text: "call the dentist", date: tomorrow(), time: "08:00" } } };
const tellRule = (device: Device): Promise<string> => say(device, RULE, { words: RULE, wants: "know", route: "answer", looks: false, rule: true });

describe("a reminder against something they have told their Sylo (lab)", { timeout: 90_000 }, () => {
  it("is set as they asked by code, whose one reply says their line", async () => {
    const { device } = await setUp();
    await tellRule(device);
    await say(device, ASK, eight);
    expect(reminders(device)).toMatchObject([{ text: "call the dentist" }]);
    expect(replies(device).at(-1)).toMatch(
      /^Reminder set for .* at 8 am.*: "call the dentist"\. I have this from you: "From now on, never set anything up for me before 9am"\. Say another time/u,
    );
    expect(reader.seen).toEqual([[expect.stringContaining("before 9am")]]);
  });

  it("where it goes against nothing, is confirmed as ever", async () => {
    const { device } = await setUp();
    await tellRule(device);
    reader.finds = undefined;
    await say(device, ASK, eight);
    expect(replies(device).at(-1)).toMatch(/: "call the dentist"\.$/u);
    expect(reader.seen).toHaveLength(1);
  });

  it("asks nobody where they have told it nothing", async () => {
    const { device } = await setUp();
    await say(device, ASK, eight);
    expect(replies(device).at(-1)).toMatch(/: "call the dentist"\.$/u);
    expect(reader.seen).toHaveLength(0);
  });

  it("set or moved by the turn's model, its command answers with their line; new words alone do not", async () => {
    const { device } = await setUp();
    await tellRule(device);
    const item = { words: "x", route: "answer" };
    const set = await say(device, "remind me to call the dentist tomorrow at 8am", item, [
      { commands: [`sylo remind add --text 'call the dentist' --at ${wall(1, "08:00")} --zone UTC`] },
      { text: ["Set."] },
    ]);
    expect(set).toContain("It goes against something said earlier");
    const id = reminders(device)[0]?.id ?? "";
    const moved = await say(device, "make it 7:30", item, [{ commands: [`sylo remind change --id ${id} --at 07:30`] }, { text: ["Moved."] }]);
    expect(moved).toContain("It goes against something said earlier");
    expect(reminders(device)).toMatchObject([{ id, at: at(1, "07:30") }]);
    reader.seen.length = 0;
    expect(
      await say(device, "have it say ask about the guard", item, [
        { commands: [`sylo remind change --id ${id} --text 'ask about the guard'`] },
        { text: ["Done."] },
      ]),
    ).not.toContain("goes against");
    expect(reader.seen).toHaveLength(0);
  });

  it("finds the line in a note of theirs, and never reads a private one for it", async () => {
    const { device, person } = await setUp();
    await keep(device, person, [
      { text: "Nothing set up before 9am, ever" },
      { text: "Private: nothing before 9am because of the treatment", sensitive: true },
    ]);
    await say(device, ASK, eight);
    expect(reader.seen).toEqual([["Nothing set up before 9am, ever"]]);
    expect(replies(device).at(-1)).toContain('I have this from you: "Nothing set up before 9am, ever".');
  });

  it("moved by a task that carries their ask, its command answers with their line, booked to the task's own guard", async () => {
    const { device } = await setUp();
    await tellRule(device);
    await say(device, ASK, eight);
    const id = reminders(device)[0]?.id ?? "";
    reader.guards.length = 0;
    let call = 0;
    const seen: string[] = [];
    const task: StreamFn = (modelArg, context, options) => {
      call += 1;
      seen.push(commandResults(context.messages).join("\n"));
      const step = scriptedModel([call === 1 ? { commands: [`sylo remind change --id ${id} --at 07:30`] } : { text: ["Task over."] }]);
      return step.streamFn(modelArg, context, options);
    };
    const text = "move it to 7:30 and look up the clinic";
    const item = { words: text, wants: "done", route: "new", title: "Dentist", brief: "Look up the clinic and move their dentist reminder." };
    const turn = scriptedModel([{ text: ["On it."] }]);
    const intake = scriptedModel([], { text: [JSON.stringify({ ack: "", items: [item] })] }, { answersIntake: true });
    model.streamFn = (modelArg, context, options) => {
      if (isIntakeCall(context.messages)) {
        return intake.streamFn(modelArg, context, options);
      }
      return JSON.stringify(context.messages).includes("Your task: Dentist") ? task(modelArg, context, options) : turn.streamFn(modelArg, context, options);
    };
    device.send({ type: "send", clientMessageId: crypto.randomUUID(), text });
    await vi.waitFor(() => expect(call).toBeGreaterThan(1), { timeout: WAIT_MS });
    await vi.waitFor(() => expect(["idle", "needs-you"]).toContain(presence(device)), { timeout: WAIT_MS });
    expect(seen.at(-1)).toContain("It goes against something said earlier");
    expect(reader.guards).toHaveLength(1);
  });
});
