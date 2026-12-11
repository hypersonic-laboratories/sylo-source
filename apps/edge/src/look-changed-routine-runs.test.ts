// A look routine tells a note the person changed, once, and never one it was told already and that says nothing new, end to end in workerd:
// the lab mode judges a note against its last telling, so a note edited in place is news on the next Run now and silent after it; the default
// mode keeps today's rule (a told id is never told again). The object is `ModesSylo` (vitest.main.ts), which takes its test bindings from `globalThis`.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { CHANGED_IS_NEWS_LINE, HEADS_UP_TITLE, MORNING_PLAN_TITLE } from "@sylo/loop/routine-defaults";
import { CHANGED_LEAD_IN } from "@sylo/loop/routine-raised";
import { isIntakeCall, readingModel, type Scripted, type ScriptedModel, scriptedModel, splitModel } from "@sylo/loop/testing";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import type { RoutineCardFrame } from "@sylo/protocol/client/frames";
import { ROUTINE_SET_MINOR } from "@sylo/protocol/client/watch";
import { afterEach, describe, expect, it, vi } from "vitest";
import raisedSource from "../../../packages/loop/src/routine-raised.ts?raw";
import { passesEnd } from "./routine-runs.ts";
import runsSource from "./routine-runs.ts?raw";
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

/** The intake call's answer: nothing is started, the turn's model is left the ask. */
const intakeModel = (): ScriptedModel =>
  scriptedModel([], { text: [JSON.stringify({ ack: "", items: [{ words: "x", route: "answer" }] })] }, { answersIntake: true });

function wired(intake: ScriptedModel, conversation: ScriptedModel, task: ScriptedModel): StreamFn {
  const split = splitModel(conversation, task);
  return (modelArg, context, options) => (isIntakeCall(context.messages) ? intake.streamFn(modelArg, context, options) : split(modelArg, context, options));
}

function later(): string {
  const at = new Date(Math.ceil((Date.now() + 10 * MINUTE) / MINUTE) * MINUTE);
  return `${String(at.getUTCHours()).padStart(2, "0")}:${String(at.getUTCMinutes()).padStart(2, "0")}`;
}

const presence = (device: Device): string | undefined => device.arrivals.flatMap(({ frame }) => (frame.type === "presence" ? [frame.state] : [])).at(-1);
const idle = (device: Device): Promise<void> => vi.waitFor(() => expect(["idle", "needs-you"]).toContain(presence(device)), { timeout: WAIT_MS });

/** The Heads-up as a look routine, signed from the device. */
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

/** One chat turn of the person's, whose last word is `reply`. */
async function turn(device: Device, ask: string, reply: string): Promise<void> {
  device.send({ type: "send", clientMessageId: crypto.randomUUID(), text: ask });
  // a note the model kept through its own `note add` has code's receipt line under its reply ("Saved note #1."): the reply is the words before it
  await device.until((frame) => frame.type === "message" && frame.from === "sylo" && (frame.text === reply || frame.text.startsWith(`${reply}\n\n`)), WAIT_MS);
  await idle(device);
}

/**
 * Lab: the person states the new fact (`ask`) and the intake call plans to keep it (`to`); the one writer (`keepFact`) then changes the live note in place, by code
 * (#4303 deleted intake's note edit act: a note's words change only through the writer). The turn's own model only says `Ok.`.
 */
async function correctedByWriter(device: Device, ask: string, to: string): Promise<void> {
  const plan = JSON.stringify({ ack: "", items: [{ words: ask, wants: "know", route: "answer", looks: false, keep: [{ fact: to, quote: ask }] }] });
  const intake = scriptedModel([], { text: [plan] }, { answersIntake: true });
  const conversation = scriptedModel([], { text: ["Ok."] });
  model.streamFn = (modelArg, context, options) =>
    (isIntakeCall(context.messages) ? intake : conversation).streamFn(modelArg, context, options) as ReturnType<StreamFn>;
  const before = device.arrivals.length;
  device.send({ type: "send", clientMessageId: crypto.randomUUID(), text: ask });
  await vi.waitFor(() => expect(device.arrivals.slice(before).some(({ frame }) => frame.type === "message" && frame.from === "sylo")).toBe(true), {
    timeout: WAIT_MS,
  });
  await idle(device);
}

/** Asks for a run now of `routine` and serves it: the alarm returns once the run is over. */
async function runsNow(world: World, asker: Device, routine: string): Promise<void> {
  const requestId = `run-${crypto.randomUUID()}`;
  asker.send({ type: "routine_run", requestId, routine });
  const { frame } = await asker.until((each) => each.type === "routine_run_result" && each.requestId === requestId, WAIT_MS);
  expect(frame).toMatchObject({ outcome: "started" });
  await runInDurableObject(stubOf(world.person.name), (instance) => instance.alarm());
}

/** What a message of entries code worded itself opens with (`CHANGED_LEAD_IN`). */
const led = (text: string): string => `${CHANGED_LEAD_IN.one}\n${text}`;
const citing = (key: string, text: string, src: string): string => `\`\`\`sylo-items\n${JSON.stringify({ items: [{ key, text, src: [src] }] })}\n\`\`\``;
const raising = (text: string): string => `\`\`\`sylo-items\n${JSON.stringify({ items: [{ key: "dentist", text, src: ["1"] }] })}\n\`\`\``;
/** The Heads-up's messages, but for the conversation's own words. */
const toldOf = (device: Device): string[] =>
  device.arrivals.flatMap(({ frame }) =>
    frame.type === "message" &&
    frame.from === "sylo" &&
    /^(Since my last message you changed (this|these):\n)?(Your note( now says)?: )?The dentist is owed/u.test(frame.text)
      ? [frame.text]
      : [],
  );

/** Files a note, runs the Heads-up, edits the note in place, then runs it twice more: what the person was told after each run. */
async function flow(mode: "lab" | undefined, omits = false): Promise<{ told: string[][]; briefed: boolean; pending: number }> {
  const world = await setUp(mode);
  const { person, device } = world;
  const intake = intakeModel();
  const replies: Scripted[] = [
    { commands: [`sylo schedule create --title 'Heads-up' --instructions 'Look at their notes' --at ${later()} --tz UTC`] },
    { text: ["Sign it on your phone."] },
    { text: ["It's set."] },
  ];
  const conversation = scriptedModel(replies);
  const list: Scripted = { commands: ["sylo note list"] };
  const task = scriptedModel([
    list,
    { text: [raising("The dentist is owed $40")] },
    list,
    { text: [omits ? "." : raising("The dentist is owed $55")] },
    list,
    { text: [omits ? "." : raising("The dentist is owed $55")] },
  ]);
  model.streamFn = wired(intake, conversation, task);
  const routine = await signedLook(world, conversation);
  const asker = await connect(person.name, modes);
  await asker.open(0, 6);
  await asker.drain();

  replies.push({ commands: ['sylo note add --text "The dentist is owed $40 on Friday"'] }, { text: ["Noted."] });
  await turn(device, "Make a note: The dentist is owed $40 on Friday", "Noted.");
  const told: string[][] = [];
  await runsNow(world, asker, routine);
  await vi.waitFor(() => expect(toldOf(device)).toHaveLength(1), { timeout: WAIT_MS });
  told.push(toldOf(device));

  // the same note, edited in place: it keeps its id
  const editing = readingModel((results, call) => {
    if (call === 1) {
      return { commands: ["sylo note list"] };
    }
    if (call === 2) {
      const check = results.join("\n").match(/^(?:#1|\(id 1\)), check ([0-9a-f]{4})/mu)?.[1] ?? "";
      return { commands: [`sylo note edit --id 1 --check ${check} --text "The dentist is owed $55 on Friday"`] };
    }
    return { text: ["Fixed."] };
  });
  if (mode === "lab") {
    await correctedByWriter(device, "Actually, the dentist is owed $55 on Friday", "The dentist is owed $55 on Friday");
    model.streamFn = wired(intake, editing, task);
  } else {
    model.streamFn = wired(intake, editing, task);
    await turn(device, "Make the dentist $55", "Fixed.");
  }
  await runsNow(world, asker, routine);
  // a run that tells nothing commits nothing: its two model calls are its end
  await vi.waitFor(() => expect(task.calls.length).toBe(4), { timeout: WAIT_MS });
  await new Promise((done) => setTimeout(done, 1500));
  told.push(toldOf(device));
  await runsNow(world, asker, routine);
  await vi.waitFor(() => expect(task.calls.length).toBe(6), { timeout: WAIT_MS });
  await new Promise((done) => setTimeout(done, 1500));
  told.push(toldOf(device));
  // the line that asks a run to list a changed note is in a lab run's brief and never in a default one
  // what was told is no longer kept as a change to tell
  const pending = await runInDurableObject(stubOf(person.name), (_instance, state) => {
    const held: unknown = state.storage.kv.get("own.changes");
    return Array.isArray(held) ? held.length : 0;
  });
  return { told, briefed: JSON.stringify(task.calls[0]).includes(CHANGED_IS_NEWS_LINE), pending };
}

describe("a note edited in place, told by a Heads-up", { timeout: FLOW_MS }, () => {
  it("lab: the edited note is told once on the next Run now, and a second Run now is silent", async () => {
    const { told, briefed, pending } = await flow("lab");
    const [first, second, third] = told;
    expect(briefed).toBe(true);
    expect(pending).toBe(0);
    // the model's lines for the note are held (it is the person's own change); code tells each change, in its own words, once
    expect(first).toEqual([led("Your note: The dentist is owed $40 on Friday")]);
    expect(second).toEqual([led("Your note: The dentist is owed $40 on Friday"), led("Your note now says: The dentist is owed $55 on Friday")]);
    expect(third).toEqual(second);
  });
});

describe("a note edited in place, which the run leaves out of its reply", { timeout: FLOW_MS }, () => {
  it("lab: a run that says nothing at all is still a run that tells the edited note, once", async () => {
    const { told } = await flow("lab", true);
    const [first, second, third] = told;
    expect(first).toEqual([led("Your note: The dentist is owed $40 on Friday")]);
    expect(second).toEqual([led("Your note: The dentist is owed $40 on Friday"), led("Your note now says: The dentist is owed $55 on Friday")]);
    expect(third).toEqual(second);
  });
});

/** The log lines a spy on the console took, as the routine events they are. */
const logs = (spy: { readonly mock: { readonly calls: readonly (readonly unknown[])[] } }): Record<string, unknown>[] =>
  spy.mock.calls.flatMap((args) => {
    const line = args.map(String).join(" ");
    return line.startsWith('{"event":"routine.') ? [JSON.parse(line) as Record<string, unknown>] : [];
  });

/** What the Heads-up has said, by the words `pattern` finds in it. */
const saidWith = (device: Device, pattern: RegExp): string[] =>
  device.arrivals.flatMap(({ frame }) => (frame.type === "message" && frame.from === "sylo" && pattern.test(frame.text) ? [frame.text] : []));

/**
 * A Heads-up whose model, after each run's note list, says `.`: a first run that tells the dentist note, then the runs `after` the given turns. `turns` run, in
 * order, before the run that follows them: each is a conversation turn of the person's (its scripted commands and reply), or a routine run whose task `kept`
 * words are a note it adds itself. Returns the world and what the later runs said.
 */
async function quiet(
  mode: "lab" | undefined,
  turns: readonly { readonly ask: string; readonly commands: readonly string[]; readonly reply?: string; readonly edit?: string }[],
  runs = 2,
  ending: readonly (string | Scripted)[] = ["."],
  /** A later run that lists with these commands and ends on what `end` makes of the lists it read (a model that cites an id it read, which a script cannot know). */
  reading?: { readonly commands: readonly string[]; readonly end: (results: readonly string[]) => string },
) {
  const world = await setUp(mode);
  const logged = vi.spyOn(console, "log");
  const { person, device } = world;
  const intake = intakeModel();
  const replies: Scripted[] = [
    { commands: [`sylo schedule create --title 'Heads-up' --instructions 'Look at their notes' --at ${later()} --tz UTC`] },
    { text: ["Sign it on your phone."] },
    { text: ["It's set."] },
  ];
  const conversation = scriptedModel(replies);
  const list: Scripted = { commands: ["sylo note list"] };
  // each later run lists the notes and ends on `ending`: its replies in turn, the last of which is its final text
  const task =
    reading === undefined
      ? scriptedModel([
          list,
          { text: [raising("The dentist is owed $40")] },
          ...Array.from({ length: runs }, () => [list, ...ending.map((reply) => (typeof reply === "string" ? { text: [reply] } : reply))]).flat(),
        ])
      : readingModel((results, call) => {
          if (call === 1) {
            return list;
          }
          if (call === 2) {
            return { text: [raising("The dentist is owed $40")] };
          }
          return call % 2 === 1 ? { commands: [...reading.commands] } : { text: [reading.end(results)] };
        });
  model.streamFn = wired(intake, conversation, task);
  const routine = await signedLook(world, conversation);
  const asker = await connect(person.name, modes);
  await asker.open(0, 6);
  await asker.drain();
  // the first filed note, and the first run: the routine has posted, so every later turn has a routine post in view
  replies.push({ commands: ['sylo note add --text "The dentist is owed $40 on Friday"'] }, { text: ["Noted."] });
  await turn(device, "Make a note: The dentist is owed $40 on Friday", "Noted.");
  await runsNow(world, asker, routine);
  await vi.waitFor(() => expect(toldOf(device)).toHaveLength(1), { timeout: WAIT_MS });
  // the first run's own telling of the dentist note (code's words: the person filed it) is not what a later run is measured by
  const told = saidWith(device, /^(Since my last message you changed (this|these):\n)?Your (note|to-do|reminder)/u).length;
  let ends = 2;
  const said: string[][] = [];
  for (const each of turns) {
    if (each.edit !== undefined) {
      await correctedByWriter(device, each.ask, each.edit);
      model.streamFn = wired(intake, conversation, task);
      continue;
    }
    replies.push({ commands: [...each.commands] }, { text: [each.reply ?? "Done."] });
    await turn(device, each.ask, each.reply ?? "Done.");
  }
  for (let run = 0; run < runs; run += 1) {
    await runsNow(world, asker, routine);
    ends += 1 + ending.length;
    await vi.waitFor(() => expect(task.calls.length).toBe(ends), { timeout: WAIT_MS });
    await new Promise((done) => setTimeout(done, 1500));
    said.push(saidWith(device, /^(Since my last message you changed (this|these):\n)?Your (note|to-do|reminder)/u).slice(told));
  }
  return { world, said, task, logged };
}

describe("what the person files in chat is told by code, whatever the run read or said", { timeout: FLOW_MS }, () => {
  it("lab: a note filed after a routine post, which the run read and said nothing of, is told once; the next run is silent", async () => {
    const { said } = await quiet("lab", [{ ask: "Make a note: Factor menu by Nov 13", commands: ['sylo note add --text "Factor menu by Nov 13"'] }]);
    const [first, second] = said;
    expect(first).toEqual([led("Your note: Factor menu by Nov 13")]);
    expect(second).toEqual(first);
  });

  it("J: a to-do and a reminder the person set in chat, whose cards they saw, are not told again by the Heads-up; a note filed beside them is, under one plain line", async () => {
    const clock = new Date(Date.now() + 3 * 3_600_000).toISOString().slice(0, 16);
    const { said, world } = await quiet("lab", [
      { ask: "Add stamps to my to-do list", commands: ["sylo todo add --title 'Buy stamps'"], reply: "Stamps are on." },
      { ask: "Remind me to ring the plumber", commands: [`sylo remind add --text 'Ring the plumber' --at ${clock} --zone UTC`], reply: "Reminder is set." },
      { ask: "Make a note: Factor menu by Nov 13", commands: ['sylo note add --text "Factor menu by Nov 13"'], reply: "Note is kept." },
    ]);
    const [first, second] = said;
    expect(first).toEqual([led("Your note: Factor menu by Nov 13")]);
    expect(second).toEqual(first);
    // the cards were told in the thread (the receipts), and nothing of the to-do or the reminder was said again
    const cards = await runInDurableObject(stubOf(world.person.name), (instance) => instance.receiptFramesAt(CAPS_MINOR));
    expect(cards.filter((card) => card.kind === "todo" || card.kind === "reminder").length).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(world.device.arrivals.flatMap(({ frame }) => (frame.type === "message" && frame.from === "sylo" ? [frame.text] : [])))).not.toMatch(
      /Your (to-do|reminder)/u,
    );
  });

  it("J: with only a to-do and a reminder, both carded, the Heads-up says nothing at all and they are no longer kept as changes to tell", async () => {
    const clock = new Date(Date.now() + 3 * 3_600_000).toISOString().slice(0, 16);
    const { said, world } = await quiet(
      "lab",
      [
        { ask: "Add stamps to my to-do list", commands: ["sylo todo add --title 'Buy stamps'"], reply: "Stamps are on." },
        { ask: "Remind me to ring the plumber", commands: [`sylo remind add --text 'Ring the plumber' --at ${clock} --zone UTC`], reply: "Reminder is set." },
      ],
      1,
    );
    expect(said).toEqual([[]]);
    const pending = await runInDurableObject(stubOf(world.person.name), (_instance, state) => {
      const held: unknown = state.storage.kv.get("own.changes");
      return Array.isArray(held) ? held.length : 0;
    });
    expect(pending).toBe(0);
  });

  // The model's own entry for a thing the person did themselves never stands; code tells a change in its own words
  it("C1: a Heads-up whose model writes an entry for the to-do whose card the person saw says nothing of it", async () => {
    const { said, world } = await quiet(
      "lab",
      [{ ask: "Add a to-do: Top up the Telnyx balance", commands: ["sylo todo add --title 'Top up the Telnyx balance'"], reply: "Added." }],
      1,
      ["."],
      {
        commands: ["sylo todo list"],
        end: (results) => citing("telnyx", "Top up the Telnyx balance, it is down to $4.12", results.join("\n").match(/t-[a-z2-7]{10}/u)?.[0] ?? "t-none"),
      },
    );
    expect(said).toEqual([[]]);
    expect(saidWith(world.device, /Telnyx/u)).toEqual([]);
  });

  it("C2: a note changed by the person, in place by code, is told by code once; the model's line about it is never sent", async () => {
    const { said, world } = await quiet(
      "lab",
      [{ ask: "Actually, the dentist is owed $55 on Friday", commands: [], edit: "The dentist is owed $55 on Friday" }],
      2,
      [citing("dentist", "Your dentist payment of $55 is due on Friday", "2")],
    );
    const [first, second] = said;
    expect(first).toEqual([led("Your note now says: The dentist is owed $55 on Friday")]);
    expect(second).toEqual(first);
    expect(saidWith(world.device, /dentist payment/u)).toEqual([]);
  });

  it("lab: a sensitive note is never told, nor is a note a turn kept after it read the web", async () => {
    const { said } = await quiet(
      "lab",
      [
        { ask: "Keep this private: biopsy result Nov 12", commands: ['sylo note add --text "Biopsy result Nov 12" --sensitive'] },
        { ask: "Look up the hotel hours and note them", commands: ['sylo web search --query "hotel hours"', 'sylo note add --text "Hotel opens daily"'] },
      ],
      1,
    );
    expect(said).toEqual([[]]);
  });

  it("lab: a note the routine's own run keeps is no change of the person's", async () => {
    const world = await setUp("lab");
    const { person, device } = world;
    const intake = intakeModel();
    const replies: Scripted[] = [
      { commands: [`sylo schedule create --title 'Heads-up' --instructions 'Look at their notes' --at ${later()} --tz UTC`] },
      { text: ["Sign it on your phone."] },
      { text: ["It's set."] },
    ];
    const conversation = scriptedModel(replies);
    const task = scriptedModel([
      { commands: ['sylo note add --text "Pharmacy refill due Nov 14"'] },
      { text: ["."] },
      { commands: ["sylo note list"] },
      { text: ["."] },
    ]);
    model.streamFn = wired(intake, conversation, task);
    const routine = await signedLook(world, conversation);
    const asker = await connect(person.name, modes);
    await asker.open(0, 6);
    await asker.drain();
    await runsNow(world, asker, routine);
    await vi.waitFor(() => expect(task.calls.length).toBe(2), { timeout: WAIT_MS });
    await runsNow(world, asker, routine);
    await vi.waitFor(() => expect(task.calls.length).toBe(4), { timeout: WAIT_MS });
    await new Promise((done) => setTimeout(done, 1500));
    expect(saidWith(device, /Pharmacy/u)).toEqual([]);
  });
});

// A page routine's run is told when its page is a new date's first (lab): the line is code's, from the routine's own day, and only while the ledger's last page is another date.
describe("a Morning plan run is told when its page is the first of a new date", { timeout: FLOW_MS }, () => {
  const First = /This is the first plan for \w+ \d+ \w+: write the whole page\./u;
  const planRuns = async (mode: "lab" | undefined) => {
    const world = await setUp(mode);
    const { person, device } = world;
    const intake = intakeModel();
    const replies: Scripted[] = [
      { commands: [`sylo schedule create --title 'Morning plan' --instructions 'Look at their day' --at ${later()} --tz UTC`] },
      { text: ["Sign it on your phone."] },
      { text: ["It's set."] },
    ];
    const conversation = scriptedModel(replies);
    const plan = `\`\`\`sylo-plan\n${JSON.stringify({ for: "day", date: "2026-11-03", events: [{ at: "09:30", title: "Standup" }] })}\n\`\`\``;
    const task = scriptedModel([{ text: [plan] }, { text: [plan] }]);
    model.streamFn = wired(intake, conversation, task);
    const routine = await signedLook(world, conversation);
    await runInDurableObject(stubOf(person.name), (_instance, state) => {
      state.storage.sql.exec("UPDATE routines SET slot = ? WHERE routine = ?", "plan", routine);
    });
    const asker = await connect(person.name, modes);
    await asker.open(0, 6);
    await asker.drain();
    await runsNow(world, asker, routine);
    await vi.waitFor(() => expect(task.calls.length).toBe(1), { timeout: WAIT_MS });
    await vi.waitFor(() => expect(saidWith(device, /Standup/u)).toHaveLength(1), { timeout: WAIT_MS });
    await runsNow(world, asker, routine);
    await vi.waitFor(() => expect(task.calls.length).toBe(2), { timeout: WAIT_MS });
    const brief = (call: number): string => JSON.stringify(task.calls[call]?.messages.find((message) => message.role === "user"));
    return [brief(0), brief(1)] as const;
  };

  it("lab: the first run of the date is told it; the run after a page for that date is not", async () => {
    const [first, second] = await planRuns("lab");
    expect(first).toMatch(First);
    expect(second).not.toMatch(First);
  });
});

// A source told today by one routine is not the day's plan again on another's first page of the date (C5): the Heads-up tells the note, then the same account's Morning plan
// (the one routine, its slot moved) writes its first page of the date, and the note, dated today, is not on it.
describe("a note the Heads-up told today is not told again by the Morning plan's first page", { timeout: FLOW_MS }, () => {
  const today = new Date();
  const noted = `Dentist checkup ${today.toLocaleString("en-GB", { month: "short", timeZone: "UTC" })} ${today.getUTCDate()} at 3 pm`;
  const planRuns = async (mode: "lab" | undefined) => {
    const world = await setUp(mode);
    const { person, device } = world;
    const intake = intakeModel();
    const replies: Scripted[] = [
      { commands: [`sylo schedule create --title 'Heads-up' --instructions 'Look at their notes' --at ${later()} --tz UTC`] },
      { text: ["Sign it on your phone."] },
      { text: ["It's set."] },
    ];
    const conversation = scriptedModel(replies);
    const plan = (note: boolean): string => {
      const top = note ? { top: [{ key: "dentist", text: noted, src: ["1"] }] } : {};
      return `\`\`\`sylo-plan\n${JSON.stringify({ for: "day", date: "2026-11-03", events: [{ at: "09:30", title: "Standup" }], ...top })}\n\`\`\``;
    };
    const list: Scripted = { commands: ["sylo note list"] };
    const task = scriptedModel([list, { text: [citing("dentist", noted, "1")] }, list, { text: [plan(true)] }]);
    model.streamFn = wired(intake, conversation, task);
    const routine = await signedLook(world, conversation);
    const asker = await connect(person.name, modes);
    await asker.open(0, 6);
    await asker.drain();
    replies.push({ commands: [`sylo note add --text "${noted}"`] }, { text: ["Noted."] });
    await turn(device, `Make a note: ${noted}`, "Noted.");
    await runsNow(world, asker, routine);
    await vi.waitFor(() => expect(saidWith(device, /Dentist checkup/u)).toHaveLength(1), { timeout: WAIT_MS });
    await runInDurableObject(stubOf(person.name), (_instance, state) => {
      state.storage.sql.exec("UPDATE routines SET slot = ? WHERE routine = ?", "plan", routine);
    });
    await runsNow(world, asker, routine);
    await vi.waitFor(() => expect(task.calls.length).toBe(4), { timeout: WAIT_MS });
    await vi.waitFor(() => expect(saidWith(device, /Standup/u)).toHaveLength(1), { timeout: WAIT_MS });
    return saidWith(device, /Dentist checkup/u);
  };

  it("lab: the dentist note is told once, by the Heads-up, and the plan's page is Standup alone", async () => {
    expect(await planRuns("lab")).toHaveLength(1);
  });
});

// R6 (K7): a telling counts on the teller's own date. The Heads-up tells the dentist note in one zone; the person then writes from a device in another zone, Sylo offers the
// two defaults a change card for it and a device signs it (the schedule change itself, not a stub), and the Morning plan's brief of that zone's date is a card with the sky that lists none of the person's own, so the note is told once, by the Heads-up,
// whatever date the telling's instant falls on in the new zone. The two zones are always on different calendar dates (UTC-11, UTC+14).
describe("a note the Heads-up told in another zone is the plan's on the first page after the zone moves", { timeout: FLOW_MS }, () => {
  const Heads = "Pacific/Pago_Pago";
  const Plan = "Pacific/Kiritimati";
  const day = new Date(Date.now()).toLocaleString("en-GB", { day: "numeric", month: "short", timeZone: Plan });
  const noted = `Dentist checkup ${day.split(" ").reverse().join(" ")} at 3 pm`;
  const cardsOf = (device: Device): RoutineCardFrame[] =>
    device.arrivals.flatMap(({ frame }) => (frame.type === "card" && frame.kind === "routine" ? [frame] : []));
  const opened = (device: Device, count: number, from = 0): Promise<RoutineCardFrame[]> =>
    vi.waitFor(
      () => {
        const open = cardsOf(device)
          .slice(from)
          .filter((card) => card.state === "open");
        if (open.length < count) {
          throw new Error("not arrived yet");
        }
        return open;
      },
      { timeout: WAIT_MS },
    );
  const sign = (world: World, card: RoutineCardFrame): string => {
    const signed = world.person.routineIntent(card, { look: true });
    world.backend.putDeposit(world.person, signed);
    world.device.send({ type: "routine_intent", intent: signed.intent, cardId: card.cardId });
    return signed.routine;
  };
  const titled = (cards: readonly RoutineCardFrame[], title: string): RoutineCardFrame => {
    const found = cards.find((card) => card.title === title);
    if (found === undefined) {
      throw new Error(`no card titled ${title}`);
    }
    return found;
  };
  const sessionOf = async (person: TestPerson, zone: string): Promise<Device> => {
    const device = await connect(person.name, modes);
    device.send({ type: "hello", minor: ROUTINE_SET_MINOR, afterSeq: 0, client: "test/1.0", zone, locale: "en-GB" });
    const key = (await device.drain()).find((frame) => frame.type === "welcome" || frame.type === "rekey");
    const activationKey = key?.type === "welcome" || key?.type === "rekey" ? key.activationKey : undefined;
    if (activationKey === undefined) {
      throw new Error("no activation key");
    }
    const { id: _, ...session } = person.session(activationKey);
    device.send(session);
    await device.drain();
    return device;
  };
  const planRuns = async (modelCitesIt: boolean) => {
    const person = new TestPerson();
    const backend = new TestBackend(person);
    serve(backend);
    await keyRelease.fetch("https://keyrelease.internal/test/up");
    const device = await sessionOf(person, Heads);
    const world: World = { person, backend, device };
    const first = await opened(device, 2);
    const plan = sign(world, titled(first, MORNING_PLAN_TITLE));
    const headsup = sign(world, titled(first, HEADS_UP_TITLE));
    await vi.waitFor(() => expect(cardsOf(device).filter((card) => card.state === "signed")).toHaveLength(2), { timeout: WAIT_MS });
    const intake = intakeModel();
    const conversation = scriptedModel([{ commands: [`sylo note add --text "${noted}"`] }, { text: ["Noted."] }, { text: ["Here."] }]);
    const planText = `\`\`\`sylo-plan\n${JSON.stringify({
      for: "day",
      date: "2026-11-03",
      events: [{ at: "09:30", title: "Standup" }],
      ...(modelCitesIt ? { top: [{ key: "dentist", text: noted, src: ["1"] }] } : {}),
    })}\n\`\`\``;
    const list: Scripted = { commands: ["sylo note list"] };
    const task = scriptedModel([list, { text: [citing("dentist", noted, "1")] }, list, { text: [planText] }]);
    model.streamFn = wired(intake, conversation, task);
    await turn(device, `Make a note: ${noted}`, "Noted.");
    await runsNow(world, device, headsup);
    // the Heads-up is cards of what needs the person, never their own notes: its run reads the note and tells none of it
    await vi.waitFor(() => expect(task.calls.length).toBe(2), { timeout: WAIT_MS });
    // the person writes from a device in the other zone: the defaults are offered a change card for it, and a device signs both
    await runInDurableObject(stubOf(person.name), (_instance, state) => {
      state.storage.kv.delete("defaults.offered.plan");
      state.storage.kv.delete("defaults.offered.headsup");
    });
    const mark = cardsOf(device).length;
    const there = await sessionOf(person, Plan);
    there.send({ type: "send", clientMessageId: crypto.randomUUID(), text: "where am I" });
    const moving = await opened(device, 2, mark);
    expect(titled(moving, MORNING_PLAN_TITLE).schedule).toMatchObject({ tz: Plan });
    sign(world, titled(moving, MORNING_PLAN_TITLE));
    sign(world, titled(moving, HEADS_UP_TITLE));
    await vi.waitFor(() => expect(cardsOf(device).filter((card) => card.state === "signed")).toHaveLength(4), { timeout: WAIT_MS });
    await runsNow(world, device, plan);
    await vi.waitFor(() => expect(task.calls.length).toBe(4), { timeout: WAIT_MS });
    // the brief slot posts its card (the sky by code) and tells nothing of the person's own: the dentist note stays the Heads-up's one telling
    await vi.waitFor(() => expect(saidWith(device, /°/u)).toHaveLength(1), { timeout: WAIT_MS });
    return saidWith(device, /Dentist checkup/u);
  };

  it("lab: the plan's card never lists the dentist note, though the model's page cites it, and the Heads-up told none of it", async () => {
    expect(await planRuns(true)).toHaveLength(0);
  });

  it("lab: nor does code's completion, when the model's page leaves it out", async () => {
    expect(await planRuns(false)).toHaveLength(0);
  });
});

// One computation of what any routine told today (R6, K10): `toldTodayIds` is defined once and called once, in `composeLook`, and its result is the one set the gate's
// `planable` and code's page draw (`dayEntries`) read.
describe("the day's told set is computed once", () => {
  it("toldTodayIds has one caller, and composeOnce and firstOfDate are handed its result", () => {
    expect(raisedSource.match(/toldTodayIds\(/gu)).toHaveLength(2);
    expect(raisedSource).toMatch(/const toldToday = toldTodayIds\(ledger, now, options\.zone\);/u);
    expect(raisedSource).toMatch(/composeOnce\(given, ledger, now, reads, names, options, toldToday\)/u);
    expect(raisedSource).toMatch(/firstOfDate\(given, model, ledger, now, reads, names, options, toldToday\)/u);
  });
});

// The end of every look run is where the person's own changes are told, whatever the run's model wrote: a run whose reply commits nothing still passes `RoutineRuns.#settleLook`.
describe("a look run that writes nothing committable still tells what the person filed", { timeout: FLOW_MS }, () => {
  const Filed = [{ ask: "Make a note: Factor menu by Nov 13", commands: ['sylo note add --text "Factor menu by Nov 13"'] }];
  const ranOf = (logged: Parameters<typeof logs>[0]) => logs(logged).filter((event) => event.event === "routine.ran");
  const endsOf = (logged: Parameters<typeof logs>[0]) => logs(logged).filter((event) => event.event === "routine.look_end");

  it("lab: an empty final text tells the note from that run, once, and the next run is silent", async () => {
    const { said, logged } = await quiet("lab", Filed, 2, [""]);
    expect(said[0]).toEqual([led("Your note: Factor menu by Nov 13")]);
    expect(said[1]).toEqual(said[0]);
    expect(ranOf(logged).map((event) => event.settled)).toEqual(["reply", "end", "end"]);
    expect(endsOf(logged)).toEqual([
      { event: "routine.look_end", told: 1 },
      { event: "routine.look_end", told: 0 },
    ]);
  });

  it("lab: a run that fails tells it too", async () => {
    const { said, logged } = await quiet("lab", Filed, 1, [{ text: [""], fail: true }]);
    expect(said[0]).toEqual([led("Your note: Factor menu by Nov 13")]);
    expect(ranOf(logged).at(-1)).toMatchObject({ ended: "failed", settled: "end" });
  });

  it("lab: a run that committed a reply makes no end pass", async () => {
    const { said, logged } = await quiet("lab", Filed, 2, ["."]);
    expect(said[0]).toEqual([led("Your note: Factor menu by Nov 13")]);
    expect(said[1]).toEqual(said[0]);
    expect(ranOf(logged).map((event) => event.settled)).toEqual(["reply", "reply", "reply"]);
    expect(endsOf(logged)).toEqual([]);
  });

  it("lab: a run the person stopped makes no end pass; one that failed, or ended without a commit, makes it", () => {
    const look = { page: false } as unknown as Parameters<typeof passesEnd>[0];
    expect(passesEnd(look, { ended: "stopped" }, false)).toBe(false);
    expect(passesEnd(look, { ended: "failed" }, false)).toBe(true);
    expect(passesEnd(look, { ended: "done" }, false)).toBe(true);
    expect(passesEnd(look, { ended: "done" }, true)).toBe(false);
    expect(passesEnd(look, undefined, false)).toBe(false);
    expect(passesEnd(undefined, { ended: "done" }, false)).toBe(false);
  });

  it("lab: with nothing pending, an empty reply commits nothing and the run is counted as ended", async () => {
    const { said, logged } = await quiet("lab", [], 1, [""]);
    expect(said).toEqual([[]]);
    expect(endsOf(logged)).toEqual([{ event: "routine.look_end", told: 0 }]);
  });

  it("the end pass is gated on a run that was not stopped and never reached a commit", () => {
    const start = runsSource.indexOf("async #settleLook(");
    const gate = runsSource.slice(start, runsSource.indexOf("const host = this.#host;", start));
    const rule = runsSource.slice(
      runsSource.indexOf("export function passesEnd("),
      runsSource.indexOf("The line that tells a run its page is a new date's first"),
    );
    expect(start).toBeGreaterThan(0);
    expect(gate).toContain("passesEnd(look, report, gate.reached)");
    expect(rule).toContain('report.ended !== "stopped"');
    expect(rule).toContain("!reached");
  });
});

// Two runs must not both tell one change: the ledger a look is composed from is read after the last await before the gate (`RoutineRuns.#composed`), so a run that
// was told a change meanwhile is seen, and what a message records is merged into the ledger as it is then. A structural guard: it fails when the read moves up.
describe("the ledger a look is composed from", () => {
  it("is read after the last await of the composing, and again merged as it is when the message is recorded", () => {
    const start = runsSource.indexOf("async #composed(");
    const body = runsSource.slice(start, runsSource.indexOf("async #changed(", start));
    expect(start).toBeGreaterThan(0);
    expect(body.indexOf("await ")).toBeGreaterThan(0);
    expect(body.indexOf("const ledger = this.#raised();")).toBeGreaterThan(body.lastIndexOf("await "));
  });
});
