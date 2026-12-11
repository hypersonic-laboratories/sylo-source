// The lab Heads-up as action cards, end to end in workerd: a scheduled run with nothing new ends before any model call and sends nothing, a run with something due
// sends one card and the next is silent, and a quiet message reaches no push. The object is `ModesSylo` (vitest.main.ts).
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { HEADS_UP_TITLE } from "@sylo/loop/routine-defaults";
import { isIntakeCall, type Scripted, type ScriptedModel, scriptedModel, splitModel } from "@sylo/loop/testing";
import { isQuietMessage, type RoutineCardFrame } from "@sylo/protocol/client/frames";
import { ROUTINE_SET_MINOR } from "@sylo/protocol/client/watch";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Sylo } from "./sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
// The web as the tests' own: one page of results, so a turn can read outside content.
vi.mock("./model/web-search.ts", () => ({
  searchFromEnv: () => ({
    search: (): Promise<{ title: string; url: string; snippet: string }[]> =>
      Promise.resolve([{ title: "Opening hours", url: "https://example.com/hours", snippet: "Open daily." }]),
  }),
}));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

const keyRelease = (env as unknown as { readonly KEYRELEASE: Fetcher }).KEYRELEASE;
const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };
const stubOf = (name: string): DurableObjectStub<Sylo> => modes.SYLO.get(modes.SYLO.idFromName(name));
const MINUTE = 60_000;
const WAIT_MS = 20_000;
const FLOW_MS = 120_000;

afterEach(() => {
  vi.useRealTimers();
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

/** The intake call's answer: nothing is started, the turn's model is left the ask. */
const intakeModel = (): ScriptedModel =>
  scriptedModel([], { text: [JSON.stringify({ ack: "", items: [{ words: "x", route: "answer" }] })] }, { answersIntake: true });

function wired(intake: ScriptedModel, conversation: ScriptedModel, task: ScriptedModel): StreamFn {
  const split = splitModel(conversation, task);
  return (modelArg, context, options) => (isIntakeCall(context.messages) ? intake.streamFn(modelArg, context, options) : split(modelArg, context, options));
}

const presence = (device: Device): string | undefined => device.arrivals.flatMap(({ frame }) => (frame.type === "presence" ? [frame.state] : [])).at(-1);

const HOUR = 60 * MINUTE;

const cardsOf = (device: Device): RoutineCardFrame[] =>
  device.arrivals.flatMap(({ frame }) => (frame.type === "card" && frame.kind === "routine" ? [frame] : []));

/** The Heads-up's default card, opened on a device that carries the routine set, signed: the routine's id. */
async function signedHeadsUp(world: Pick<World, "person" | "backend" | "device">): Promise<{ routine: string; slots: readonly number[] }> {
  const { person, backend, device } = world;
  const card = await vi.waitFor(
    () => {
      const found = cardsOf(device).find((each) => each.state === "open" && each.title === HEADS_UP_TITLE);
      if (found === undefined) {
        throw new Error("not arrived yet");
      }
      return found;
    },
    { timeout: WAIT_MS },
  );
  const routine = person.routineIntent(card, { look: true });
  backend.putDeposit(person, routine);
  device.send({ type: "routine_intent", intent: routine.intent, cardId: card.cardId });
  await vi.waitFor(() => expect(cardsOf(device).some((each) => each.cardId === card.cardId && each.state === "signed")).toBe(true), { timeout: WAIT_MS });
  const at = (card.schedule as { at?: readonly number[] }).at ?? [];
  return { routine: routine.routine, slots: at };
}

/** A device holding a session of the person's. */
async function sessionOf(person: TestPerson): Promise<Device> {
  const device = await connect(person.name, modes);
  device.send({ type: "hello", minor: ROUTINE_SET_MINOR, afterSeq: 0, client: "test/1.0", zone: "UTC", locale: "en-GB" });
  const key = (await device.drain()).find((frame) => frame.type === "welcome" || frame.type === "rekey");
  const activationKey = key?.type === "welcome" || key?.type === "rekey" ? key.activationKey : undefined;
  if (activationKey === undefined) {
    throw new Error("no activation key");
  }
  const { id: _, ...session } = person.session(activationKey);
  device.send(session);
  await device.drain();
  return device;
}

/** A lab account (or the default, with `mode` undefined) with its Heads-up signed; the day its runs are served on is tomorrow's, in UTC. */
async function setUp(mode: "lab" | undefined) {
  const person = new TestPerson();
  const backend = new TestBackend(person);
  serve(backend);
  if (mode !== undefined) {
  }
  await keyRelease.fetch("https://keyrelease.internal/test/up");
  const device = await sessionOf(person);
  const { routine, slots } = await signedHeadsUp({ person, backend, device });
  return { person, backend, device, routine, slots, day: Math.floor((Date.now() + DAY) / DAY) * DAY, ran: 0 };
}

type World = Awaited<ReturnType<typeof setUp>>;

/** One chat turn of the person's, whose last word is `reply`. */
async function turn(device: Device, ask: string, reply: string): Promise<void> {
  device.send({ type: "send", clientMessageId: crypto.randomUUID(), text: ask });
  await device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text.startsWith(reply), WAIT_MS);
  await vi.waitFor(() => expect(["idle", "needs-you"]).toContain(presence(device)), { timeout: WAIT_MS });
}

/** The person asks their Sylo to remind them of `what` an hour and a half after the Heads-up's `slot`th hour of the test's day. */
function reminding(world: World, conversation: Scripted[], what: string, slot: number): Promise<void> {
  const at = new Date(slotAt(world, slot) + 90 * MINUTE).toISOString().slice(0, 16);
  conversation.push({ commands: [`sylo remind add --text '${what}' --at ${at} --zone UTC`] }, { text: [`Set: ${what}.`] });
  return turn(world.device, `Remind me: ${what}`, `Set: ${what}.`);
}

const DAY = 24 * HOUR;
/** The Heads-up's `n`th hour of the test's day (tomorrow, UTC). */
const slotAt = (world: World, n: number): number => world.day + (world.slots[n] ?? 0) * MINUTE;

/** The Heads-up's next hour comes (the clock is set to it, for this run alone): the alarm serves it, returning once the run is over. */
async function occurs(world: World): Promise<void> {
  const occurrence = slotAt(world, world.ran);
  world.ran += 1;
  vi.setSystemTime(occurrence + 1000);
  await runInDurableObject(stubOf(world.person.name), async (instance, state) => {
    state.storage.sql.exec("UPDATE routines SET next = ? WHERE routine = ?", occurrence, world.routine);
    await instance.alarm();
  });
}

const headsUpEnd = `\`\`\`sylo-items\n${JSON.stringify({ items: [] })}\n\`\`\``;
const said = (device: Device) => device.arrivals.flatMap(({ frame }) => (frame.type === "message" && frame.from === "sylo" ? [frame] : []));
/** What a run said: a message of the routine's (a run's id on it), never the conversation's. A device without the card shows its items as lines. */
const headsUps = (device: Device) => said(device).filter((frame) => frame.runId !== undefined);
const loggedEvents = (spy: { readonly mock: { readonly calls: readonly (readonly unknown[])[] } }): string[] =>
  spy.mock.calls.flatMap((args) => {
    const line = args.map(String).join(" ");
    return line.startsWith('{"event":"routine.') ? [(JSON.parse(line) as { event: string }).event] : [];
  });

/** A lab Heads-up with a conversation to set reminders in and a model the run would use, counted. */
async function lab(mode: "lab" | "default" = "lab", reply = headsUpEnd) {
  const world = await setUp(mode === "lab" ? "lab" : undefined);
  const conversation: Scripted[] = [];
  const task = scriptedModel(Array.from({ length: 8 }, () => ({ text: [reply] })));
  model.streamFn = wired(intakeModel(), scriptedModel(conversation), task);
  return { world, conversation, task };
}

describe("the lab Heads-up's run", { timeout: FLOW_MS }, () => {
  it("with nothing new, ends before any model call and sends nothing", async () => {
    const { world, task } = await lab();
    const logged = vi.spyOn(console, "log");
    await occurs(world);
    await occurs(world);
    expect(task.calls).toHaveLength(0);
    expect(said(world.device)).toEqual([]);
    expect(loggedEvents(logged).filter((event) => event === "routine.headsup_quiet")).toHaveLength(2);
  });

  it("sends one card for what is due, not quiet, and is silent on the next run: the reminder is not told twice", async () => {
    const { world, conversation, task } = await lab();
    await reminding(world, conversation, "Call the dentist", 0);
    await occurs(world);
    await vi.waitFor(() => expect(headsUps(world.device)).toHaveLength(1), { timeout: WAIT_MS });
    expect(headsUps(world.device)[0]?.text).toContain("Call the dentist");
    // a reminder due within hours pushes: its id is an ordinary one
    expect(isQuietMessage(headsUps(world.device)[0]?.messageId ?? "")).toBe(false);
    const calls = task.calls.length;
    await occurs(world);
    expect(task.calls).toHaveLength(calls);
    expect(headsUps(world.device)).toHaveLength(1);
  });

  it("a tap on Not now only dismisses the item: no turn, no reply, and the item does not come back", async () => {
    const { world, conversation, task } = await lab();
    await reminding(world, conversation, "Call the dentist", 0);
    await occurs(world);
    await vi.waitFor(() => expect(headsUps(world.device)).toHaveLength(1), { timeout: WAIT_MS });
    const logged = vi.spyOn(console, "log");
    const repliesBefore = said(world.device).length;
    const taskCalls = task.calls.length;
    const tap = { type: "send", clientMessageId: crypto.randomUUID(), text: "Not now: Call the dentist" } as const;
    world.device.send(tap);
    await world.device.until((frame) => frame.type === "message" && frame.from === "person" && frame.text === tap.text, WAIT_MS);
    // a repeat of the same send is only acknowledged
    world.device.send(tap);
    await vi.waitFor(() => expect(loggedEvents(logged)).toContain("routine.headsup_dismissed"), { timeout: WAIT_MS });
    await world.device.drain();
    expect(said(world.device)).toHaveLength(repliesBefore);
    await occurs(world);
    expect(loggedEvents(logged).filter((event) => event === "routine.headsup_dismissed")).toHaveLength(1);
    // no turn ran for the tap, and no later run told the item again
    expect(task.calls).toHaveLength(taskCalls);
    expect(headsUps(world.device)).toHaveLength(1);
  });

  it("any other words are a turn as before: only the offered Not now is a dismissal", async () => {
    const { world, conversation } = await lab();
    await reminding(world, conversation, "Call the dentist", 0);
    await occurs(world);
    await vi.waitFor(() => expect(headsUps(world.device)).toHaveLength(1), { timeout: WAIT_MS });
    conversation.push({ text: ["Sure, later."] });
    vi.useRealTimers();
    const before = said(world.device).length;
    world.device.send({ type: "send", clientMessageId: crypto.randomUUID(), text: "Remind me later: Call the dentist" });
    await vi.waitFor(() => expect(said(world.device).length).toBeGreaterThan(before), { timeout: WAIT_MS });
    expect(said(world.device).map((m) => m.text)).toContain("Sure, later.");
  });

  it("has no cap a day: the fourth goes as the first three did", async () => {
    const { world, conversation, task } = await lab();
    for (const [slot, what] of ["One", "Two", "Three", "Four"].entries()) {
      await reminding(world, conversation, what, slot);
    }
    for (let run = 0; run < 4; run += 1) {
      await occurs(world);
    }
    expect(headsUps(world.device)).toHaveLength(4);
    expect(task.calls).toHaveLength(4);
  });

  it("never makes the person's own note an item, though the model names it", async () => {
    const naming = `\`\`\`sylo-items\n${JSON.stringify({ items: [{ key: "dentist", kind: "other", text: "Dentist moved to Friday", src: ["1"], decision: true, act: "none" }] })}\n\`\`\``;
    const { world, conversation } = await lab("lab", naming);
    conversation.push({ commands: ['sylo note add --text "Dentist moved to Friday"'] }, { text: ["Noted."] });
    await turn(world.device, "Note: dentist moved to Friday", "Noted.");
    await reminding(world, conversation, "Call the dentist", 0);
    await occurs(world);
    await vi.waitFor(() => expect(headsUps(world.device)).toHaveLength(1), { timeout: WAIT_MS });
    expect(headsUps(world.device)[0]?.text).toContain("Call the dentist");
    expect(headsUps(world.device)[0]?.text).not.toContain("Friday");
  });
});
