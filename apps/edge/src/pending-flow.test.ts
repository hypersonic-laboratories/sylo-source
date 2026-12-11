// End to end in workerd with a scripted model (lab): a reminder code refuses for want of a time keeps a once-only record that the next message completes; a plain yes
// with nothing open is code's fixed line; the default mode has none of it. The object is `ModesSylo` (vitest.main.ts), as offers-flow.test.ts.
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { isIntakeCall, type Scripted, scriptedModel } from "@sylo/loop/testing";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import { afterEach, describe, expect, it, vi } from "vitest";
import syloSource from "./sylo.ts?raw";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

const keyRelease = (env as unknown as { readonly KEYRELEASE: Fetcher }).KEYRELEASE;
const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };
const WAIT_MS = 20_000;
const FLOW_MS = 90_000;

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

async function setUp(mode: "lab" | undefined) {
  const person = new TestPerson();
  serve(new TestBackend(person));
  if (mode !== undefined) {
  }
  await keyRelease.fetch("https://keyrelease.internal/test/up");
  const device = await connect(person.name, modes);
  device.send({ type: "hello", minor: CAPS_MINOR, afterSeq: 0, client: "test/1.0", zone: "UTC" });
  const welcome = (await device.drain()).find((frame) => frame.type === "welcome" || frame.type === "rekey");
  const activationKey = welcome?.type === "welcome" || welcome?.type === "rekey" ? welcome.activationKey : undefined;
  if (activationKey === undefined) {
    throw new Error("no activation key");
  }
  const { id: _, ...session } = person.session(activationKey);
  device.send(session);
  await device.drain();
  return { person, device };
}

type World = Awaited<ReturnType<typeof setUp>>;

const presence = (device: Device): string | undefined => device.arrivals.flatMap(({ frame }) => (frame.type === "presence" ? [frame.state] : [])).at(-1);
const idle = (device: Device): Promise<void> => vi.waitFor(() => expect(["idle", "needs-you"]).toContain(presence(device)), { timeout: WAIT_MS });
const eventsOf = (spy: { readonly mock: { readonly calls: readonly (readonly unknown[])[] } }, name: string): Record<string, unknown>[] =>
  spy.mock.calls.flatMap((args) => {
    const line = args.map(String).join(" ");
    return line.startsWith(`{"event":"${name}"`) ? [JSON.parse(line) as Record<string, unknown>] : [];
  });
const repliesOf = (device: Device): string[] => device.arrivals.flatMap(({ frame }) => (frame.type === "message" && frame.from === "sylo" ? [frame.text] : []));
const tomorrow = (): string => new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);

/** One message of the person's: the intake plans `items`, the turn's model (when it runs) answers with `replies`; waits until the object is idle and a reply has arrived. */
async function say(world: World, text: string, items: readonly object[], replies: readonly Scripted[] = []) {
  const { device } = world;
  const intake = scriptedModel([], { text: [JSON.stringify({ ack: "", items })] }, { answersIntake: true });
  const conversation = scriptedModel(replies);
  model.streamFn = (modelArg, context, options) => (isIntakeCall(context.messages) ? intake : conversation).streamFn(modelArg, context, options);
  const heard = repliesOf(device).length;
  device.send({ type: "send", clientMessageId: crypto.randomUUID(), text });
  await vi.waitFor(() => expect(intake.calls.length + conversation.calls.length).toBeGreaterThan(0), { timeout: WAIT_MS });
  // The reply itself, not a count of frames: the ack and presence frames of an earlier idle also grow `arrivals`, and under load a turn's reply comes after them.
  await vi.waitFor(() => expect(repliesOf(device).length).toBeGreaterThan(heard), { timeout: WAIT_MS });
  await idle(device);
  return { conversation, intake };
}

const trash = (extra: object = {}): object => ({
  words: "Remind me to take out the trash",
  route: "answer",
  act: { remind: { text: "take out the trash", ...extra } },
});
const answer = (words: string, act?: object): object => ({ words, route: "answer", ...(act === undefined ? {} : { act }) });

describe("a reminder refused for want of a time keeps a record the next message completes", { timeout: FLOW_MS }, () => {
  it("P4-b: 'Remind me to take out the trash' names no time: the turn's model asks, and its answer 'tomorrow at 8' is the model's too; code sets nothing and no model is told it was not done", async () => {
    const world = await setUp("lab");
    const logged = vi.spyOn(console, "log");
    const first = await say(world, "Remind me to take out the trash", [trash()], [{ text: ["What time should it go off?"] }]);
    expect(repliesOf(world.device).at(-1)).toBe("What time should it go off?");
    expect(JSON.stringify(first.conversation.calls)).toContain("Left to you: code set nothing");
    expect(JSON.stringify(first.conversation.calls)).not.toContain("Say plainly it was not done");
    const second = await say(
      world,
      "tomorrow at 8",
      [answer("tomorrow at 8", { remind: { text: "take out the trash", date: tomorrow(), time: "08:00" } })],
      [{ text: ["Done, 8 am tomorrow."] }],
    );
    // no reminder text waits in the intake's input for the answer to complete
    expect(JSON.stringify(second.intake.calls)).not.toContain("<pending>\\n");
    expect(JSON.stringify(second.conversation.calls)).toContain("Left to you: code set nothing");
    expect(JSON.stringify(second.conversation.calls)).not.toContain("Not done");
    expect(eventsOf(logged, "reminder.set")).toHaveLength(0);
  });

  it("P4-b: a message with no time lets the record lapse, and a later '9 am' sets nothing", async () => {
    const world = await setUp("lab");
    const logged = vi.spyOn(console, "log");
    await say(world, "Remind me to take out the trash", [trash()], [{ text: ["What time should it go off?"] }]);
    await say(world, "What is the weather?", [answer("What is the weather?")], [{ text: ["Sunny."] }]);
    await say(world, "9 am", [answer("9 am", { remind: { text: "take out the trash", time: "09:00" } })], [{ text: ["Which reminder?"] }]);
    expect(eventsOf(logged, "reminder.set")).toHaveLength(0);
  });

  it("'remind me about the thing' is the turn's model's to ask about, and keeps no record: a later 'tomorrow at 8' sets nothing called 'the thing' in code", async () => {
    const world = await setUp("lab");
    const logged = vi.spyOn(console, "log");
    const thing = { words: "remind me about the thing", route: "answer", act: { remind: { text: "the thing" } } };
    const first = await say(world, "remind me about the thing", [thing], [{ text: ["Remind you of what, and when?"] }]);
    expect(repliesOf(world.device).at(-1)).toBe("Remind you of what, and when?");
    expect(first.conversation.calls.length).toBeGreaterThan(0);
    await say(world, "tomorrow at 8", [answer("tomorrow at 8", { remind: { text: "the thing", date: tomorrow(), time: "08:00" } })], [{ text: ["Of what?"] }]);
    expect(repliesOf(world.device).at(-1)).toBe("Of what?");
    expect(eventsOf(logged, "reminder.set")).toHaveLength(0);
  });

  it("a Korean, a Spanish and an English ask each end with a reminder set tomorrow at 9 am: the call writes the day and hour as YYYY-MM-DD and HH:MM, whatever the language", async () => {
    const world = await setUp("lab");
    const logged = vi.spyOn(console, "log");
    const day = String(Number(tomorrow().slice(8)));
    for (const [said, text] of [
      ["내일 아침 9시에 치과 알려줘", "치과"],
      ["Recuérdame mañana a las 9 de la mañana ir al dentista", "ir al dentista"],
      ["Remind me about the dentist tomorrow at 9 in the morning", "the dentist"],
    ] as const) {
      const turn = await say(world, said, [answer(said, { remind: { text, date: tomorrow(), time: "09:00" } })]);
      expect(repliesOf(world.device).at(-1), said).toMatch(new RegExp(`^Reminder set for .*\\b${day}\\b.* at 9 am: `, "u"));
      expect(turn.conversation.calls, said).toHaveLength(0);
    }
    expect(eventsOf(logged, "reminder.set")).toHaveLength(3);
    expect(eventsOf(logged, "command.ran").filter((event) => event.why === "not_asked")).toEqual([]);
  });

  it("P4-c: lab reads no words for a reminder: a model turn after the record sets each text once, the repeat meets 'already set', and none is not_asked", async () => {
    const world = await setUp("lab");
    const logged = vi.spyOn(console, "log");
    await say(world, "Remind me to take out the trash", [trash()]);
    const at = `${tomorrow()}T09:00`;
    const add = (text: string): string => `sylo remind add --text '${text}' --at ${at} --zone UTC`;
    await say(
      world,
      "Sure, 9 am",
      [answer("Sure, 9 am")],
      [{ commands: [add("water the plants"), add("take out the trash"), add("take out the trash")] }, { text: ["Done."] }],
    );
    expect(eventsOf(logged, "reminder.set")).toHaveLength(2);
    expect(eventsOf(logged, "command.ran").filter((event) => event.why === "not_asked")).toEqual([]);
  });

  it("P4-d: 'Yes please' as the first message goes to the turn's model, which answers it; nothing is set", async () => {
    const world = await setUp("lab");
    const logged = vi.spyOn(console, "log");
    const said = await say(world, "Yes please", [answer("Yes please")], [{ text: ["What would you like me to do?"] }]);
    expect(repliesOf(world.device).at(-1)).toBe("What would you like me to do?");
    expect(said.conversation.calls.length).toBeGreaterThan(0);
    expect(eventsOf(logged, "reminder.set")).toHaveLength(0);
  });
});

describe("the zone a reminder is read in", () => {
  it("P4-b: a person with no zone is read on the device's: the clock, the acts and the settings line all ask `#actZone`, which falls back to the device's", () => {
    expect(syloSource).toMatch(/#actZone\(\): string \| undefined \{\s*return this\.#personZone \?\? this\.#helloZone;/u);
    expect(syloSource).toContain("zone: () => this.#actZone(), units: () => this.#units()");
    expect(syloSource.match(/this\.#actZone\(\),/gu)?.length).toBeGreaterThanOrEqual(2);
    expect(syloSource).toMatch(/zone: \(\) => this\.#actZone\(\),\n\s+routineRuns:/u);
  });
});
