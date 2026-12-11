// What an offer is, end to end in workerd with a scripted model: the turn's model makes none (`--offer` is no flag, and a refused add leaves no record), so a later yes sets
// nothing. The object is `ModesSylo` (vitest.main.ts), as own-acts.test.ts. The code turn that offers a reminder for a note with a time is held by code-turn.test.ts and turns-intake.test.ts.
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { isIntakeCall, scriptedModel } from "@sylo/loop/testing";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import { afterEach, describe, expect, it, vi } from "vitest";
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

const presence = (device: Device): string | undefined => device.arrivals.flatMap(({ frame }) => (frame.type === "presence" ? [frame.state] : [])).at(-1);
const idle = (device: Device): Promise<void> => vi.waitFor(() => expect(["idle", "needs-you"]).toContain(presence(device)), { timeout: WAIT_MS });
const eventsOf = (spy: { readonly mock: { readonly calls: readonly (readonly unknown[])[] } }, name: string): Record<string, unknown>[] =>
  spy.mock.calls.flatMap((args) => {
    const line = args.map(String).join(" ");
    return line.startsWith(`{"event":"${name}"`) ? [JSON.parse(line) as Record<string, unknown>] : [];
  });
const answering = () => scriptedModel([], { text: [JSON.stringify({ ack: "", items: [{ words: "x", route: "answer" }] })] }, { answersIntake: true });
const tomorrow = (): string => new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
const repliesOf = (device: Device): string[] => device.arrivals.flatMap(({ frame }) => (frame.type === "message" && frame.from === "sylo" ? [frame.text] : []));

type World = Awaited<ReturnType<typeof setUp>>;

/** One message of the person's, a turn answering it with `replies` (commands first, then words), and the wait until the object is idle again. */
async function say(world: World, text: string, replies: readonly { commands?: string[]; text?: string[] }[], modelRuns = true) {
  const { device } = world;
  const conversation = scriptedModel(replies);
  const intake = answering();
  model.streamFn = (modelArg, context, options) => (isIntakeCall(context.messages) ? intake : conversation).streamFn(modelArg, context, options);
  const repliesBefore = repliesOf(device).length;
  device.send({ type: "send", clientMessageId: crypto.randomUUID(), text });
  // a code turn never runs the conversation model: its end is code's reply arriving
  await vi.waitFor(() => (modelRuns ? expect(conversation.calls.length).toBeGreaterThan(0) : expect(repliesOf(device).length).toBeGreaterThan(repliesBefore)), {
    timeout: WAIT_MS,
  });
  // The reply itself, not a count of frames: presence frames of an earlier idle also grow `arrivals`, and under load the reply comes after them.
  await vi.waitFor(() => expect(repliesOf(device).length).toBeGreaterThan(repliesBefore), { timeout: WAIT_MS });
  await idle(device);
  return conversation;
}

const offerCommand = (): string => `sylo remind add --offer --text 'Call Sam' --at ${tomorrow()}T09:00 --zone UTC`;
const addCommand = (at = "09:00"): string => `sylo remind add --text 'Call Sam' --at ${tomorrow()}T${at} --zone UTC`;

describe("the model makes no offer: only code does, from a note's own time", { timeout: FLOW_MS }, () => {
  it("P2-a: the model's own `remind add` is set, and `--offer` is no flag: neither leaves an offer, the reply stands as written and a later yes sets nothing more", async () => {
    const world = await setUp("lab");
    const logged = vi.spyOn(console, "log");
    const refused = await say(world, "I should call Sam tomorrow", [{ commands: [addCommand()] }, { text: ["Okay."] }]);
    expect(repliesOf(world.device).at(-1)).toBe("Okay.");
    expect(JSON.stringify(refused.calls.at(-1)?.messages)).toMatch(/Reminder set for/u);
    expect(eventsOf(logged, "reminder.set")).toHaveLength(1);
    // `--offer` is no flag, so the call fails as `unknown_flag` and the loop sends the turn back once for the call it lost; the reply that stands is the answer to that.
    const flagged = await say(world, "I should also call Lee tomorrow", [{ commands: [offerCommand()] }, { text: ["Noted."] }, { text: ["Noted."] }]);
    expect(repliesOf(world.device).at(-1)).toBe("Noted.");
    expect(JSON.stringify(flagged.calls.at(-1)?.messages)).toMatch(/offer/u);
    await say(world, "Yes please", [{ text: ["Yes to what?"] }], false);
    expect(eventsOf(logged, "reminder.set")).toHaveLength(1);
    // the yes after a prose reply is the turn's model's to read: it answers, and nothing is set
    expect(repliesOf(world.device).at(-1)).toBe("Yes to what?");
    expect(eventsOf(logged, "own.act").filter((event) => event.outcome === "ran")).toEqual([]);
  });

  it("P2-d: the default mode has no offer flag, no offer line and the refusal it always had", async () => {
    const world = await setUp(undefined);
    const logged = vi.spyOn(console, "log");
    const conversation = await say(world, "I should call Sam tomorrow", [{ commands: [offerCommand()] }, { text: ["Noted."] }]);
    await vi.waitFor(() => expect(repliesOf(world.device).at(-1)).toBe("Noted."), { timeout: WAIT_MS });
    expect(JSON.stringify(conversation.calls.at(-1)?.messages)).toMatch(/offer/u);
    expect(eventsOf(logged, "reminder.set")).toHaveLength(0);
  });
});

describe("a reply never says a note was kept unless code recorded it (lab, D-3)", { timeout: FLOW_MS }, () => {
  const Ask = "Make a note: the plumber comes Friday at 10 am";

  it("P1-e: the outcome gate is gone: a model reply with no write is not sent back, not replaced, and logs no turn.outcome", async () => {
    const world = await setUp("lab");
    const logged = vi.spyOn(console, "log");
    const turn = await say(world, Ask, [{ text: ["Plumber's locked in: Friday at 10 am."] }, { text: ["Plumber's locked in: Friday at 10 am."] }]);
    expect(turn.calls).toHaveLength(1);
    expect(repliesOf(world.device).filter((text) => text.length > 0)).toEqual(["Plumber's locked in: Friday at 10 am."]);
    expect(eventsOf(logged, "turn.outcome")).toEqual([]);
  });

  it("P1-h: a note the turn really kept goes out as written, and the gate logs nothing", async () => {
    const world = await setUp("lab");
    const logged = vi.spyOn(console, "log");
    await say(world, Ask, [{ commands: ["sylo note add --text 'The plumber comes Friday at 10 am'"] }, { text: ["Saved: the plumber, Friday at 10 am."] }]);
    expect(eventsOf(logged, "own.change")).toEqual([expect.objectContaining({ kind: "note" })]);
    // a note the model kept through its own `note add` adds no receipt line under the reply, which would quote its row number
    expect(repliesOf(world.device).at(-1)).toBe("Saved: the plumber, Friday at 10 am.");
    expect(eventsOf(logged, "turn.outcome")).toEqual([]);
  });

  it("P1-g: a clarifying question stands for a reminder asked with no time", async () => {
    const world = await setUp("lab");
    await say(world, "Remind me to call mum", [{ text: ["What time?"] }]);
    expect(repliesOf(world.device).at(-1)).toBe("What time?");
  });

  it("P1-k: the default mode commits the model's words as written", async () => {
    const world = await setUp(undefined);
    const logged = vi.spyOn(console, "log");
    await say(world, Ask, [{ text: ["Plumber's locked in: Friday at 10 am."] }]);
    expect(repliesOf(world.device).at(-1)).toBe("Plumber's locked in: Friday at 10 am.");
    expect(eventsOf(logged, "turn.outcome")).toEqual([]);
  });
});
