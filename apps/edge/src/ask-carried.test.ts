// The person's own ask keeps what it may do when it goes to the background (lab), end to end in workerd with scripted models: a turn moved on after
// 45 s and a task the intake plan started carry the ask, so they can start a routine the person asked to run and their note changes are recorded as the person's
// own (`own.change`); a routine's own run and a task the turn's model started carry none. The object is `ModesSylo` (vitest.main.ts), which takes its test bindings from
// `globalThis`. The harness is look-changed-routine-runs.test.ts's.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { NOT_STARTED_WITHOUT_ASK } from "@sylo/cli/context";
import type { StreamFn } from "@sylo/loop/agent-run";
import { firstAsked, isIntakeCall, readingModel, type Scripted, type ScriptedModel, scriptedModel } from "@sylo/loop/testing";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import type { RoutineCardFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { askEnded, CARRIED_MOST, CarriedAsks } from "./carried-asks.ts";
import type { Sylo } from "./sylo.ts";
import syloSource from "./sylo.ts?raw";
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

/** A lab account (or the default, with `mode` undefined) with a device holding its session. */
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

type World = Awaited<ReturnType<typeof setUp>>;

const presence = (device: Device): string | undefined => device.arrivals.flatMap(({ frame }) => (frame.type === "presence" ? [frame.state] : [])).at(-1);
const idle = (device: Device): Promise<void> => vi.waitFor(() => expect(["idle", "needs-you"]).toContain(presence(device)), { timeout: WAIT_MS });

function later(): string {
  const at = new Date(Math.ceil((Date.now() + 10 * MINUTE) / MINUTE) * MINUTE);
  return `${String(at.getUTCHours()).padStart(2, "0")}:${String(at.getUTCMinutes()).padStart(2, "0")}`;
}

/** An intake call that routes the person's words to the turn (`answer`), as most asks do. */
const answering = (): ScriptedModel =>
  scriptedModel([], { text: [JSON.stringify({ ack: "", items: [{ words: "x", route: "answer" }] })] }, { answersIntake: true });

/** An intake call whose plan starts one task for the person's words (`new`), as it does for an ask like "Change my dentist note back to 3 pm". */
const starting = (words: string, title: string, brief: string): ScriptedModel =>
  scriptedModel([], { text: [JSON.stringify({ ack: "", items: [{ words, wants: "done", route: "new", title, brief }] })] }, { answersIntake: true });

/** The routine's own creation turns, then the Heads-up as a look routine signed from the device; its id. */
async function signedLook(world: World, conversation: ScriptedModel): Promise<string> {
  const { device, person, backend } = world;
  device.send({ type: "send", clientMessageId: `ask-${crypto.randomUUID()}`, text: "Set up a routine" });
  const { frame } = await device.until((each) => each.type === "card" && each.kind === "routine" && each.state === "open", WAIT_MS);
  const card = frame as RoutineCardFrame;
  const routine = person.routineIntent(card, { look: true });
  backend.putDeposit(person, routine);
  device.send({ type: "routine_intent", intent: routine.intent, cardId: card.cardId });
  await device.until((each) => each.type === "card" && each.kind === "routine" && each.cardId === card.cardId && each.state === "signed", WAIT_MS);
  await vi.waitFor(() => expect(conversation.calls.length).toBe(3), { timeout: WAIT_MS });
  await idle(device);
  return routine.routine;
}

/** The scripted replies that create a Heads-up routine, then answer. */
const creating = (): Scripted[] => [
  { commands: [`sylo schedule create --title 'Heads-up' --instructions 'Look at their notes' --at ${later()} --tz UTC`] },
  { text: ["Sign it on your phone."] },
  { text: ["It's set."] },
];

async function turn(device: Device, ask: string, reply: string): Promise<void> {
  device.send({ type: "send", clientMessageId: crypto.randomUUID(), text: ask });
  // a note the model kept through its own `note add` has code's receipt line under its reply: the reply is the words before it
  await device.until((frame) => frame.type === "message" && frame.from === "sylo" && (frame.text === reply || frame.text.startsWith(`${reply}\n\n`)), WAIT_MS);
  await idle(device);
}

async function runsNow(world: World, asker: Device, routine: string): Promise<void> {
  const requestId = `run-${crypto.randomUUID()}`;
  asker.send({ type: "routine_run", requestId, routine });
  const { frame } = await asker.until((each) => each.type === "routine_run_result" && each.requestId === requestId, WAIT_MS);
  expect(frame).toMatchObject({ outcome: "started" });
  await runInDurableObject(stubOf(world.person.name), (instance) => instance.alarm());
}

/** The log lines a spy on the console took, as the events `name` they are. */
const eventsOf = (spy: { readonly mock: { readonly calls: readonly (readonly unknown[])[] } }, name: string): Record<string, unknown>[] =>
  spy.mock.calls.flatMap((args) => {
    const line = args.map(String).join(" ");
    return line.startsWith(`{"event":"${name}"`) ? [JSON.parse(line) as Record<string, unknown>] : [];
  });

const saidWith = (device: Device, pattern: RegExp): string[] =>
  device.arrivals.flatMap(({ frame }) => (frame.type === "message" && frame.from === "sylo" && pattern.test(frame.text) ? [frame.text] : []));

const raising = (text: string): string => `\`\`\`sylo-items\n${JSON.stringify({ items: [{ key: "dentist", text, src: ["1"] }] })}\n\`\`\``;

describe("a task the intake plan started keeps its ask (lab)", { timeout: FLOW_MS }, () => {
  it("a task never edits the person's note: its note edit is refused not_yours, the note stays, and nothing is recorded as a change of theirs", async () => {
    const world = await setUp("lab");
    const { person, device } = world;
    const logged = vi.spyOn(console, "log");
    const conversation = scriptedModel(creating());
    const look = scriptedModel([
      { commands: ["sylo note list"] },
      { text: [raising("The dentist is owed $40")] },
      { commands: ["sylo note list"] },
      { text: ["."] },
    ]);
    const intake = answering();
    model.streamFn = (modelArg, context, options) => {
      if (isIntakeCall(context.messages)) {
        return intake.streamFn(modelArg, context, options);
      }
      return (firstAsked(context.messages).startsWith("Your task:") ? look : conversation).streamFn(modelArg, context, options);
    };
    const routine = await signedLook(world, conversation);
    const asker = await connect(person.name, modes);
    await asker.open(0, 6);
    await asker.drain();

    const filing = scriptedModel([{ commands: ['sylo note add --text "The dentist is owed $40 on Friday"'] }, { text: ["Noted."] }]);
    model.streamFn = (modelArg, context, options) =>
      isIntakeCall(context.messages)
        ? intake.streamFn(modelArg, context, options)
        : (firstAsked(context.messages).startsWith("Your task:") ? look : filing).streamFn(modelArg, context, options);
    await turn(device, "Make a note: The dentist is owed $40 on Friday", "Noted.");
    await runsNow(world, asker, routine);
    await vi.waitFor(() => expect(saidWith(device, /The dentist is owed \$40 on Friday/u)).toHaveLength(1), { timeout: WAIT_MS });

    // The ask: the plan starts a task for the person's words, which edits the note in place.
    const editing = readingModel((_results, call) => {
      if (call === 1) {
        return { commands: ["sylo note list"] };
      }
      if (call === 2) {
        return { commands: ['sylo note edit --note "The dentist is owed $40 on Friday" --text "The dentist is owed $55 on Friday"'] };
      }
      return { text: ["Fixed."] };
    });
    const plan = starting("Make the dentist $55", "Dentist note to $55", "Make the dentist note say $55.");
    model.streamFn = (modelArg, context, options) => {
      if (isIntakeCall(context.messages)) {
        return plan.streamFn(modelArg, context, options);
      }
      const asked = firstAsked(context.messages);
      if (asked.startsWith("Your task: Dentist")) {
        return editing.streamFn(modelArg, context, options);
      }
      return (asked.startsWith("Your task:") ? look : filing).streamFn(modelArg, context, options);
    };
    device.send({ type: "send", clientMessageId: crypto.randomUUID(), text: "Make the dentist $55" });
    await device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text === "Fixed.", WAIT_MS);
    await idle(device);

    const changes = eventsOf(logged, "own.change");
    expect(changes.find((each) => each.reason === "owner")).toMatchObject({ kind: "note", recorded: true });
    expect(changes.find((each) => each.reason === "carried")).toBeUndefined();
    // The lab has no `note edit` at all: a task that tries it meets an unknown action, and the note stays.
    expect(eventsOf(logged, "command.ran").some((each) => each.name === "note" && each.action_known === false)).toBe(true);
    expect(JSON.stringify(changes)).not.toMatch(/dentist|\$55/iu);

    await runsNow(world, asker, routine);
    expect(saidWith(device, /Your note now says: /u)).toHaveLength(0);
    expect(saidWith(device, /\$55/u)).toHaveLength(0);
  });
});

describe("a reminder asked for is set by the task the plan started for it (lab)", { timeout: FLOW_MS }, () => {
  const clock = (): string => new Date(Date.now() + 26 * 3_600_000).toISOString().slice(0, 16);
  const reminderRows = (name: string): Promise<number> =>
    runInDurableObject(stubOf(name), (_instance, state) => state.storage.sql.exec("SELECT count(*) AS n FROM reminders").one().n as number);
  const cardsOf = async (name: string) =>
    (await runInDurableObject(stubOf(name), (instance) => instance.receiptFramesAt(CAPS_MINOR))).filter((card) => card.kind === "reminder");

  it("R1: 'remind me to buy flowers' run as a task sets the reminder, its card stands, and the task can say so", async () => {
    // a reminder with a note in the same sentence is two asks in one: code carries neither alone, so the plan's task does both
    const Ask = "remind me to buy flowers on Friday at 4pm and make a note of the florist's number";
    const world = await setUp("lab");
    const { person, device } = world;
    const plan = starting(Ask, "Flowers", "Set a reminder to buy flowers on Friday at 4pm, and note the florist's number.");
    const setting = readingModel((_results, call) =>
      call === 1 ? { commands: [`sylo remind add --text 'Buy flowers' --at ${clock()} --zone UTC`] } : { text: ["It is set."] },
    );
    model.streamFn = (modelArg, context, options) => {
      if (isIntakeCall(context.messages)) {
        return plan.streamFn(modelArg, context, options);
      }
      return (firstAsked(context.messages).startsWith("Your task:") ? setting : scriptedModel([{ text: ["On it."] }])).streamFn(modelArg, context, options);
    };
    device.send({ type: "send", clientMessageId: crypto.randomUUID(), text: Ask });
    await device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text === "It is set.", WAIT_MS);
    await idle(device);
    expect(await reminderRows(person.name)).toBe(1);
    expect(JSON.stringify(setting.calls.at(1)?.messages)).not.toContain("Reminders aren't open to you here");
    expect(await cardsOf(person.name)).toHaveLength(1);
  });

  it("A7: a to-do a task filed for the person's ask is recorded as their own and carded, as a turn's is (one writer of `carded`)", async () => {
    const world = await setUp("lab");
    const { person, device } = world;
    const logged = vi.spyOn(console, "log");
    const plan = starting("add stamps to my list", "Stamps", "Put stamps on the list.");
    const filing = readingModel((_results, call) => (call === 1 ? { commands: ["sylo todo add --title 'Buy stamps'"] } : { text: ["It is in."] }));
    model.streamFn = (modelArg, context, options) => {
      if (isIntakeCall(context.messages)) {
        return plan.streamFn(modelArg, context, options);
      }
      return (firstAsked(context.messages).startsWith("Your task:") ? filing : scriptedModel([{ text: ["On it."] }])).streamFn(modelArg, context, options);
    };
    device.send({ type: "send", clientMessageId: crypto.randomUUID(), text: "add stamps to my list" });
    await device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text === "It is in.", WAIT_MS);
    await idle(device);
    const changes = eventsOf(logged, "own.change");
    expect(
      changes
        .filter((each) => each.reason === "carried" && each.recorded === true)
        .map((each) => each.kind)
        .sort(),
    ).toEqual(["todo"]);
    const stored = await runInDurableObject(stubOf(person.name), (_instance, state) => state.storage.kv.get("own.carded"));
    expect((stored as { kind: string }[]).map((each) => each.kind).sort()).toEqual(["todo"]);
  });

  it("R2: a task the turn's model started itself carries no ask, and in lab (no gates) its reminder is set all the same", async () => {
    const world = await setUp("lab");
    const { person, device } = world;
    const logged = vi.spyOn(console, "log");
    const intake = answering();
    const starts = scriptedModel([{ commands: ["sylo task start --title 'Flowers' --brief 'Remind the person to buy flowers.'"] }, { text: ["On it."] }]);
    const setting = readingModel((_results, call) =>
      call === 1 ? { commands: [`sylo remind add --text 'Buy flowers' --at ${clock()} --zone UTC`] } : { text: ["Could not."] },
    );
    model.streamFn = (modelArg, context, options) => {
      if (isIntakeCall(context.messages)) {
        return intake.streamFn(modelArg, context, options);
      }
      return (firstAsked(context.messages).startsWith("Your task: Flowers") ? setting : starts).streamFn(modelArg, context, options);
    };
    // the turn's own reply is its model's words as written: no gate replaces them
    await turn(device, "remind me to buy flowers", "On it.");
    await device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text === "Could not.", WAIT_MS);
    expect(JSON.stringify(setting.calls.at(1)?.messages)).toContain("Reminder set");
    expect(await reminderRows(person.name)).toBe(1);
    // no check refused it, and nothing of the person's words is in the log (A8)
    const ran = eventsOf(logged, "command.ran").filter((each) => each.name === "remind add");
    expect(ran).toHaveLength(1);
    expect(ran[0]?.why).toBeUndefined();
    expect(JSON.stringify(ran)).not.toMatch(/flowers/iu);
  });
});

describe("the carried-ask record", () => {
  it("keeps a run's ask, only the first, the newest few, and reads a damaged value as none", () => {
    const store = new Map<string, unknown>();
    const kv = { get: (key: string) => store.get(key), put: (key: string, value: unknown) => void store.set(key, value) };
    const asks = new CarriedAsks(kv);
    asks.carry("run-1", "turn-1");
    asks.carry("run-1", "turn-2");
    expect(asks.turnOf("run-1")).toBe("turn-1");
    expect(asks.turnOf("run-2")).toBeUndefined();
    for (let each = 0; each < CARRIED_MOST + 5; each += 1) {
      asks.carry(`many-${each}`, "turn-3");
    }
    expect(asks.turnOf("run-1")).toBeUndefined();
    expect(asks.turnOf(`many-${CARRIED_MOST + 4}`)).toBe("turn-3");
    store.set("asks.carried", [{ run: 1 }, "x", null, { run: "r", turn: "" }]);
    expect(new CarriedAsks(kv).turnOf("r")).toBeUndefined();
  });

  it("is never ended by an outside read, as no turn is limited", () => {
    const none = { met: false, swept: false, remote: false };
    for (const read of [{}, { met: true }, { swept: true }, { remote: true }]) {
      expect(askEnded({ ...none, ...read })).toBe(false);
    }
  });

  it("is written in one place only, for a start made for the person's own live turn, never a Hub app's call", () => {
    expect(syloSource.split("#carriedAsks().carry(")).toHaveLength(2);
    const start = syloSource.indexOf("const carries =");
    const rule = syloSource.slice(start, syloSource.indexOf("const view = await runs.start", start));
    expect(rule).toContain("from === undefined");
    expect(rule).toContain("this.#turns.ownersTurn(turnId)");
    expect(rule).toContain("this.#turns.intake(turnId)?.executing === true");
  });

  it("the refusal line says what happened, once, with no forbidden word and no dash", () => {
    expect(NOT_STARTED_WITHOUT_ASK).toMatch(/^Not started: /u);
    expect(NOT_STARTED_WITHOUT_ASK).not.toMatch(/—|–|\b(agent|assistant|bot|worker|job)s?\b/iu);
  });
});
