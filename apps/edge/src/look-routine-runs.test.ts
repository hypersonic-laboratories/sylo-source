// A routine whose root is marked as one that only looks, end to end in workerd (client protocol, rule 896): it is run like any routine, under the look
// gate and the look limits, with its own memory and the other routines' messages of today. Its reply is read as one typed input, a `sylo-plan` page or a
// `sylo-items` list, and code writes the message from it: no word of the model's outside the input is shown, a reply that cannot be read shows nothing, and an
// entry the person was told already and has not answered, and that states no fact it was not told with, is left out; a message with nothing left says nothing.
// A device signs it with its background key; the model is scripted; Google is the fake.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { FakeGmail, type FakeMessage } from "@sylo/cli/fake-gmail";
import { GMAIL } from "@sylo/connectors/providers";
import { FAKE_GMAIL_CLIENT, FakeProviderServer } from "@sylo/connectors/testing";
import type { StreamFn } from "@sylo/loop/agent-run";
import { TASK_BRIEF_MAX_TOKENS } from "@sylo/loop/prompt";
import { LOOK_RUN_LIMITS, LOOK_SILENCE } from "@sylo/loop/routine-defaults";
import { commandResults, type Scripted, type ScriptedModel, scriptedModel, splitModel, textOf, usage } from "@sylo/loop/testing";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import { MAX_ROUTINE_INSTRUCTIONS, type RoutineCardFrame, type ServerFrame } from "@sylo/protocol/client/frames";
import { ROUTINE_SET_MINOR } from "@sylo/protocol/client/watch";
import { estimateTokens } from "@sylo/protocol/tokens";
import { afterEach, describe, expect, it, vi } from "vitest";
import worker from "./main.ts";
import { syloStub } from "./sylo.ts";
import { IDLE_TAIL_MS } from "./sylo-timing.ts";
import { type RoutineOptions, TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";
import { disconnect } from "./test-disconnect.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
// Your Sylo's turns and runs call a scripted model instead of the network.
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const keyRelease = (env as unknown as { readonly KEYRELEASE: Fetcher }).KEYRELEASE;
const CALLBACK = String(Reflect.get(env, "CONNECT_CALLBACK_URL"));
const GOOGLE = ["https://accounts.google.com/", "https://oauth2.googleapis.com/", "https://gmail.googleapis.com/"];
const MINUTE = 60_000;
const FLOW_MS = 90_000;
const WAIT_MS = 15_000;
/** A minor that shows a message's drawn blocks as they are written, not as plain words. */
const UI_MINOR = 97;

const LUNCH: FakeMessage = {
  id: "18c0000000000001",
  threadId: "18c0000000000000",
  from: "Ana <ana@example.com>",
  to: "me@example.com",
  subject: "Lunch on Friday",
  date: Date.UTC(2026, 9, 6, 10, 0),
  text: "Are you free on Friday at 1?",
};

/** The mails of the others are dated at noon; Ana's are older, so a search for the newest ten and one for the older ones read all twelve. */
const NOON = Date.UTC(2026, 9, 6, 12, 0);
const ana = (id: string, subject: string, text: string): FakeMessage => ({
  id,
  threadId: "18c0000000000000",
  from: "Ana <ana@example.com>",
  to: "me@example.com",
  subject,
  date: Date.UTC(2026, 9, 6, 11, 0),
  text,
});
const mail = (id: string, thread: string, from: string, subject: string, text: string): FakeMessage => ({
  id,
  threadId: thread,
  from,
  to: "me@example.com",
  subject,
  date: NOON,
  text,
});
/** The mail a run reads, by the name the tests cite it with: its ids are what an entry's `src` carries. */
const MAIL = {
  lunch: LUNCH,
  // the amount is the news: a time of day is a fact only while it is still ahead today, so a time alone would be news before 2:30 pm and stale after
  moved: ana("18c0000000000008", "Re: Lunch on Friday", "Can we do 2:30 pm instead? It is $25 each. Ana"),
  button: ana("18c000000000000c", "Lunch buttons", "Ana asked about lunch. Stack Buttons Button Yes, mail me back."),
  telnyx: mail("18c0000000000002", "18c0000000000020", "Telnyx <billing@telnyx.com>", "Telnyx balance is low", "Your Telnyx balance is $4.12. Top up soon."),
  reminder: mail("18c0000000000007", "18c0000000000020", "Telnyx <billing@telnyx.com>", "Reminder from Telnyx", "A reminder: your Telnyx balance is $4.12."),
  final: mail(
    "18c0000000000004",
    "18c0000000000020",
    "Telnyx <billing@telnyx.com>",
    "Telnyx final notice",
    "Final notice: you have $0.80 left on your Telnyx account.",
  ),
  homeaglow: mail(
    "18c0000000000003",
    "18c0000000000030",
    "Homeaglow <no-reply@homeaglow.com>",
    "Reset the Homeaglow password",
    "Use this link to reset your Homeaglow password.",
  ),
  dentist: mail(
    "18c0000000000005",
    "18c0000000000050",
    "Dr Lee <office@leedental.example.org>",
    "Please confirm Thursday",
    "The dentist asks you to confirm Thursday.",
  ),
  factor: mail("18c0000000000006", "18c0000000000060", "Factor <meals@factor.example.net>", "Factor meals", "Your Factor meals ship on Tuesday."),
  invoice: mail("18c0000000000009", "18c0000000000090", "Pat <pat@clientco.example.org>", "Invoice for October", "Please send the invoice for October."),
  dana: mail("18c000000000000a", "18c00000000000a0", "Dana <dana@example.com>", "Pricing", "Reply to Dana about pricing before the call."),
  phone: mail("18c000000000000b", "18c00000000000b0", "Shop <returns@shop.example.net>", "Return your phone", "Ship the phone back with the label."),
} satisfies Record<string, FakeMessage>;
const SRC = Object.fromEntries(Object.entries(MAIL).map(([name, message]) => [name, [message.id]])) as Record<keyof typeof MAIL, string[]>;

interface World {
  readonly person: TestPerson;
  readonly backend: TestBackend;
  readonly device: Device;
  readonly activationKey: string;
}

function use(streamFn: StreamFn): void {
  model.streamFn = streamFn;
}

function activationKeyOf(frames: readonly ServerFrame[]): string {
  const found = frames.find((frame) => frame.type === "welcome" || frame.type === "rekey");
  const key = found?.type === "welcome" || found?.type === "rekey" ? found.activationKey : undefined;
  if (key === undefined) {
    throw new Error("no activation key");
  }
  return key;
}

/** A person and their backend, a fake Google with a message in it, and a device holding a session for their Sylo. */
async function setUp(city?: string): Promise<World> {
  const person = new TestPerson();
  const backend = new TestBackend(person);
  const gmail = new FakeGmail();
  for (const message of Object.values(MAIL)) {
    gmail.add("google-me", message);
  }
  const server = new FakeProviderServer({ definition: GMAIL, client: FAKE_GMAIL_CLIENT, api: gmail.answer });
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.startsWith(`${TEST_BACKEND_URL}/`)) {
      return backend.handle(new Request(input, init));
    }
    if (GOOGLE.some((origin) => url.startsWith(origin))) {
      const headers = Object.fromEntries(new Headers(init?.headers).entries());
      const body = typeof init?.body === "string" ? init.body : undefined;
      const answer = await server.fetch(url, { method: init?.method ?? "GET", headers, ...(body === undefined ? {} : { body }) });
      return new Response(await answer.text(), { status: answer.status, headers: { "content-type": "application/json" } });
    }
    return real(input, init);
  });
  await keyRelease.fetch("https://keyrelease.internal/test/up");
  const device = await connect(person.name, env, undefined, undefined, city);
  const activationKey = activationKeyOf(await device.open(0, UI_MINOR));
  const { id: _, ...session } = person.session(activationKey);
  device.send(session);
  await device.drain();
  const { id: __, ...sub } = person.session(activationKey, { kind: "sub", scopes: [{ scope: "connectors", epoch: 1 }] });
  device.send(sub);
  device.send({ type: "connect_account", connectId: "connect-1", provider: "gmail", level: "read", return: "web" });
  const consent = await device.until((frame) => frame.type === "account_consent", WAIT_MS);
  const { query } = await server.consent(consent.frame.type === "account_consent" ? consent.frame.url : "", {
    kind: "allow",
    email: "me@example.com",
    subject: "google-me",
  });
  expect((await worker.fetch(new Request(`${CALLBACK}?${query}`, { redirect: "manual" }), env)).status).toBe(303);
  await device.until((frame) => frame.type === "account_result", WAIT_MS);
  return { person, backend, device, activationKey };
}

/** Ten minutes from now as `HH:MM` in UTC: no alarm serves it while the routine is signed (these tests run it now). */
function later(): string {
  const minutes = Math.floor(((Date.now() + 10 * MINUTE) % (24 * 60 * MINUTE)) / MINUTE);
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

function drafting(title: string, another = false): { readonly commands?: readonly string[]; readonly text?: readonly string[] }[] {
  return [
    {
      commands: [
        `sylo schedule create --title '${title}' --instructions 'Look at their mail' --at ${later()} --tz UTC --reads connectors${another ? " --new" : ""}`,
      ],
    },
    { text: ["Sign it on your phone."] },
    { text: ["It's set."] },
  ];
}

const opened = new Set<string>();

/** Drafts a routine in a turn and signs its card from the device as the app does, with `options` (`look` signs it as one that only looks). */
async function signed(world: World, conversation: ScriptedModel, options: RoutineOptions = {}): Promise<string> {
  const { device, person, backend } = world;
  const calls = conversation.calls.length;
  device.send({ type: "send", clientMessageId: `ask-${crypto.randomUUID()}`, text: "Set up a routine" });
  const { frame } = await device.until((each) => each.type === "card" && each.kind === "routine" && each.state === "open" && !opened.has(each.cardId), WAIT_MS);
  const card = frame as RoutineCardFrame;
  opened.add(card.cardId);
  const routine = person.routineIntent(card, options);
  backend.putDeposit(person, routine);
  device.send({ type: "routine_intent", intent: routine.intent, cardId: card.cardId });
  await device.until((each) => each.type === "card" && each.kind === "routine" && each.cardId === card.cardId && each.state === "signed", WAIT_MS);
  await vi.waitFor(() => expect(conversation.calls.length).toBe(calls + 3), { timeout: WAIT_MS });
  await vi.waitFor(() => expect(["idle", "needs-you"]).toContain(presence(device)), { timeout: WAIT_MS });
  return routine.routine;
}

function presence(device: Device): string | undefined {
  return device.arrivals.flatMap(({ frame }) => (frame.type === "presence" ? [frame.state] : [])).at(-1);
}

/** A new connection of minor 6, which runs a routine now (client protocol, rule 132), beside the session the first device gave. */
async function runningDevice(person: TestPerson): Promise<Device> {
  const device = await connect(person.name);
  await device.open(0, 6);
  await device.drain();
  return device;
}

/** A connection that says `routine_run_end`, which is told how a run now ended (client protocol, rule 134), beside the session the first device gave. */
async function endingDevice(person: TestPerson): Promise<Device> {
  const device = await connect(person.name);
  device.send({ type: "hello", minor: CAPS_MINOR, afterSeq: 0, client: "test/1.0", caps: ["routine_run_end"] });
  await device.drain();
  return device;
}

/** The end notices a device was sent. */
const endsOf = (device: Device): ServerFrame[] => device.arrivals.flatMap(({ frame }) => (frame.type === "routine_run_end" ? [frame] : []));

/** Asks for a run now of `routine` and serves it: the alarm returns once the run is over. */
async function runsNow(person: TestPerson, asker: Device, routine: string): Promise<void> {
  const requestId = `run-${crypto.randomUUID()}`;
  asker.send({ type: "routine_run", requestId, routine });
  const { frame } = await asker.until((each) => each.type === "routine_run_result" && each.requestId === requestId, WAIT_MS);
  expect(frame).toMatchObject({ outcome: "started" });
  await runInDurableObject(syloStub(env, person.name), async (instance) => {
    await instance.alarm();
  });
}

/** What the Sylo said, but for the conversation's own lines about drafting and signing the routine. */
function messagesOf(device: Device): string[] {
  return device.arrivals.flatMap(({ frame }) =>
    frame.type === "message" && frame.from === "sylo" && !["Sign it on your phone.", "It's set."].includes(frame.text) ? [frame.text] : [],
  );
}

/** The brief a run's first model call was given: its task message. */
function briefOf(task: ScriptedModel, call: number): string {
  return textOf(task.calls[call]?.messages.find((message) => message.role === "user"));
}

function kvOf(person: TestPerson, key: string): Promise<unknown> {
  return runInDurableObject(syloStub(env, person.name), (_instance, state) => state.storage.kv.get(key));
}

/** What the model writes for a plan page: a fence holding the small input, in words of its own round it. */
const pageOf = (...top: unknown[]): string => `\`\`\`sylo-plan\n${JSON.stringify({ for: "day", date: "2026-11-03", top, weather: "Clear, 70" })}\n\`\`\``;
const PLAN = `\`\`\`sylo-plan\n${JSON.stringify({
  for: "day",
  date: "2026-11-03",
  line: "Pricing call first thing, then a clear afternoon.",
  top: [{ key: "reply-dana", text: "Reply to Dana", src: SRC.dana }, "A bare string is dropped"],
  events: [{ at: "09:30", to: "10:00", title: "Pricing call" }],
  tasks: [{ key: "phone-back", text: "Ship the phone back", src: SRC.phone }],
})}\n\`\`\``;

const TELNYX = { key: "telnyx-balance", text: "Telnyx balance is low, $4.12", from: "billing@telnyx.com", src: SRC.telnyx };
const HOMEAGLOW = { key: "homeaglow-reset", text: "Reset the Homeaglow password", from: "no-reply@homeaglow.com", src: SRC.homeaglow };
/** The log line for a message whose every entry was held, with the reasons (counts alone). */
const heldLine = (
  items: number,
  why: Partial<Record<"unsourced" | "unread" | "mixed" | "invented" | "unrelated" | "stale", number>>,
): Record<string, unknown> => ({
  event: "routine.repeat_held",
  items,
  held: Object.values(why).reduce((sum, count) => sum + count, 0),
  unsourced: 0,
  unread: 0,
  mixed: 0,
  invented: 0,
  unrelated: 0,
  stale: 0,
  ...why,
});

/**
 * A run that reads the whole mailbox (a search lists ten at most, so the older mails are a search of their own), then writes each of `replies` in a run of its
 * own: the sources an entry cites are the ones the run read.
 */
const reading = (...replies: readonly string[]): Scripted[] =>
  replies.flatMap((text) => [
    { commands: ["sylo mail search --query in:inbox --limit 10", `sylo mail search --query "in:inbox before:${Math.floor(NOON / 1000)}" --limit 10`] },
    { text: [text] },
  ]);

/** What the model writes to tell them things: a fence holding the items. */
const raising = (...items: readonly { key: string; text: string; from?: string; src?: readonly string[] }[]): string =>
  `\`\`\`sylo-items\n${JSON.stringify({ items })}\n\`\`\``;

/** Every frame a device was sent that names the input's fence or an item's key: none may. */
const leaks = (device: Device): string[] =>
  device.arrivals.flatMap(({ frame }) =>
    /sylo-(?:raised|items|plan)|telnyx-balance|homeaglow-reset|"key"|"about"|"change"|billing@telnyx|homeaglow\.com/u.test(JSON.stringify(frame))
      ? [frame.type]
      : [],
  );

/** The log lines a spy on the console took, as the events they are. */
const logs = (spy: { readonly mock: { readonly calls: readonly (readonly unknown[])[] } }): Record<string, unknown>[] =>
  spy.mock.calls.flatMap((args) => {
    const line = args.map(String).join(" ");
    return line.startsWith('{"event":"routine.') ? [JSON.parse(line) as Record<string, unknown>] : [];
  });

/** Marks a routine as the Morning plan, whose reply is a page. */
function asPlan(person: TestPerson, routine: string): Promise<void> {
  return runInDurableObject(syloStub(env, person.name), (_instance, state) => {
    state.storage.sql.exec("UPDATE routines SET slot = ? WHERE routine = ?", "plan", routine);
  });
}

/** The raised ledger's bytes as the object keeps them, and its log lines. */
function raisedBytes(person: TestPerson): Promise<string | undefined> {
  return runInDurableObject(syloStub(env, person.name), (_instance, state) => {
    const sealed = state.storage.kv.get("routine.raised");
    return sealed instanceof Uint8Array ? new TextDecoder("latin1").decode(sealed) : undefined;
  });
}

describe("a routine that only looks", { timeout: FLOW_MS }, () => {
  it("shows a button a look reply carries as words and never as a button: the message holds no block the model wrote, and no tap is offered (the reply is never streamed)", async () => {
    const world = await setUp();
    const { person, device } = world;
    const conversation = scriptedModel(drafting("Inbox look"));
    const block = ["```sylo-ui", "root = Stack([b])", 'b = Buttons([Button("Yes, mail me back")])', "```"].join("\n");
    const task = scriptedModel(
      reading(`Ana asked about lunch.\n\n${block}\n\n${raising({ key: "ana-lunch", text: `Ana asked about lunch. ${block}`, src: SRC.button })}`),
    );
    use(splitModel(conversation, task));
    const routine = await signed(world, conversation, { look: true });
    const asker = await runningDevice(person);
    await runsNow(person, asker, routine);
    await vi.waitFor(() => expect(messagesOf(device)).toHaveLength(1), { timeout: WAIT_MS });
    const [shown] = messagesOf(device);
    expect(shown).not.toContain("```");
    // never streamed: one message carried the words
    expect(device.arrivals.filter(({ frame }) => JSON.stringify(frame).includes("Yes, mail me back")).map(({ frame }) => frame.type)).toEqual(["message"]);
    expect(await kvOf(person, "taps.offers")).toBeUndefined();
  });

  it("runs on the look's own spend, with no count of steps: past twelve, until its $0.08 is spent", async () => {
    const world = await setUp();
    const conversation = scriptedModel(drafting("Heads-up"));
    // Half a cent a step and a new query each time, so neither a count of steps nor the identical lap ends it: its spend does.
    const search = (at: number) => ({ commands: [`sylo mail search --query lunch${at}`], usage: usage(0.005) });
    const task = scriptedModel([...Array.from({ length: 40 }, (_, at) => search(at)), { text: ["Done."] }]);
    use(splitModel(conversation, task));
    const routine = await signed(world, conversation, { look: true });
    const asker = await runningDevice(world.person);

    await runsNow(world.person, asker, routine);

    expect(LOOK_RUN_LIMITS).toEqual({ maxCostUsd: 0.08 });
    expect(task.calls.length).toBeGreaterThan(13);
    expect(task.calls.length).toBeLessThan(40);
  });

  // A to-do filed in chat was never told by the Heads-up or the Morning plan: the run's context had no to-do book, so `sylo todo list` answered
  // "Tasks isn't open to you here" and the run never saw it (notes, read through the store, were fine).
  it("reads the person's to-do list and reminders in its run, where a to-do filed in chat is on it", async () => {
    const world = await setUp();
    const conversation = scriptedModel([
      { commands: ["sylo todo add --title 'Top up Telnyx, balance is down to $4.12'"] },
      { text: ["Added."] },
      ...drafting("Heads-up"),
    ]);
    const task = scriptedModel([{ commands: ["sylo todo list", "sylo remind list"] }, { text: ["."] }]);
    use(splitModel(conversation, task));
    world.device.send({ type: "send", clientMessageId: `ask-${crypto.randomUUID()}`, text: "Add a to-do: Top up Telnyx, balance is down to $4.12" });
    await vi.waitFor(() => expect(conversation.calls.length).toBe(2), { timeout: WAIT_MS });
    const routine = await signed(world, conversation, { look: true });

    await runsNow(world.person, await runningDevice(world.person), routine);

    const [list, reminders] = commandResults(task.calls[1]?.messages ?? []);
    expect(list).toContain("Top up Telnyx, balance is down to $4.12");
    expect(list).not.toContain("isn't open to you");
    // no card is drawn under a run's message, so the run is not told to leave the rows out of its words
    expect(list).not.toContain("on a card under your reply");
    expect(reminders).not.toContain("isn't open to you");
  });

  it("gives each routine memory of its own messages alone, and tells a look routine what the others said today", async () => {
    const world = await setUp();
    const { person, device } = world;
    const conversation = scriptedModel([...drafting("Heads-up"), ...drafting("Gas prices", true)]);
    const task = scriptedModel([
      ...reading(raising({ key: "ana-lunch", text: "Ana wants lunch on Friday at 1.", src: SRC.lunch })),
      { text: ["Regular is $3.19 at the Shell on Main."] },
      ...reading(raising({ key: "ana-waiting", text: "Still waiting on Ana.", src: SRC.moved })),
      { text: ["Regular is $3.15 now."] },
    ]);
    use(splitModel(conversation, task));
    const looking = await signed(world, conversation, { look: true });
    const ordinary = await signed(world, conversation);
    const asker = await runningDevice(person);

    await runsNow(person, asker, looking);
    await runsNow(person, asker, ordinary);
    await runsNow(person, asker, looking);
    await runsNow(person, asker, ordinary);

    await vi.waitFor(() => expect(messagesOf(device)).toHaveLength(4), { timeout: WAIT_MS });
    // the first run has nothing yet to be told (a look run is two calls, a read and its reply, the other routine's one)
    expect(briefOf(task, 0)).toContain("You haven't told them anything from this routine before.");
    expect(briefOf(task, 0)).toContain(LOOK_SILENCE);
    // the look routine's second run is told its own message, and the other routine's message of today
    expect(briefOf(task, 3)).toContain("You, ");
    expect(briefOf(task, 3)).toContain("Ana wants lunch on Friday at 1.");
    expect(briefOf(task, 3)).toContain("Another routine, ");
    expect(briefOf(task, 3)).toContain("Regular is $3.19 at the Shell on Main.");
    // the other routine is told its own, and is not told the look routine's
    expect(briefOf(task, 5)).toContain("Regular is $3.19 at the Shell on Main.");
    expect(briefOf(task, 5)).not.toContain("Ana wants lunch");
    expect(briefOf(task, 5)).not.toContain("Another routine");
    // what is kept to tell them apart is their seqs and nothing else
    expect(await kvOf(person, `routine.said.${looking}`)).toEqual([expect.any(Number), expect.any(Number)]);
    expect(await kvOf(person, `routine.said.${ordinary}`)).toEqual([expect.any(Number), expect.any(Number)]);
    expect(await kvOf(person, "checkin.said")).toBeUndefined();
  });

  it("tells the Morning plan's run where the person is, sealed, kept past the keys and the connection, and tells no other routine, look or not, a word of it", async () => {
    const world = await setUp("São Paulo, São Paulo, Brazil");
    const { person } = world;
    const conversation = scriptedModel([...drafting("Heads-up"), ...drafting("Morning plan", true), ...drafting("Gas prices", true)]);
    const task = scriptedModel([
      { text: ["Sunny in the afternoon."] },
      { text: ["Sunny all day."] },
      { text: ["Regular is $3.19."] },
      { text: ["Still sunny."] },
      { text: ["Sunny in Lisbon."] },
    ]);
    use(splitModel(conversation, task));
    const headsUp = await signed(world, conversation, { look: true });
    const plan = await signed(world, conversation, { look: true });
    const ordinary = await signed(world, conversation);
    for (const [routine, slot] of [
      [headsUp, "headsup"],
      [plan, "plan"],
    ] as const) {
      await runInDurableObject(syloStub(env, person.name), (_instance, state) => {
        state.storage.sql.exec("UPDATE routines SET slot = ? WHERE routine = ?", slot, routine);
      });
    }
    const asker = await runningDevice(person);
    await runsNow(person, asker, headsUp);
    expect(briefOf(task, 0)).not.toContain("São Paulo");
    await runsNow(person, asker, plan);
    expect(briefOf(task, 1)).toContain("near São Paulo, São Paulo, Brazil");
    expect(briefOf(task, 1)).toContain("a guess from the network, not an address");
    expect(briefOf(task, 1).indexOf("near São Paulo")).toBeLessThan(briefOf(task, 1).indexOf(LOOK_SILENCE));
    await runsNow(person, asker, ordinary);
    expect(briefOf(task, 2)).not.toContain("São Paulo");

    // Nothing of it is kept in the clear: every value the object keeps, read as text, lacks it, though a sealed value is there.
    const kept = await runInDurableObject(syloStub(env, person.name), (_instance, state) => {
      const values = [...state.storage.kv.list()].map(([key, value]) => ({ key, text: JSON.stringify(value) }));
      const rows = ["routine_cards", "routines"].flatMap((table) => [...state.storage.sql.exec(`SELECT * FROM ${table}`)].map((row) => JSON.stringify(row)));
      return { values, rows, sealed: state.storage.kv.get("place.city") };
    });
    expect(kept.sealed).toBeDefined();
    expect(kept.values.filter(({ text }) => text.includes("São Paulo") || text.includes("Paulo"))).toEqual([]);
    expect(kept.rows.filter((row) => row.includes("Paulo"))).toEqual([]);
    expect(new TextDecoder().decode(kept.sealed as Uint8Array)).not.toContain("Paulo");

    // The device goes and the keys with it; the object forgets what it heard, and a later session, from a connection that named no place, has its run read the sealed one.
    await disconnect(person.name, [asker, world.device]);
    await runInDurableObject(syloStub(env, person.name), (instance) => instance.settleKeys(Date.now() + IDLE_TAIL_MS + 1000));
    const reconnected = await connect(person.name);
    const { id: _, ...again } = person.session(activationKeyOf(await reconnected.open(0, ROUTINE_SET_MINOR)));
    reconnected.send(again);
    await reconnected.drain();
    await runsNow(person, reconnected, plan);
    expect(briefOf(task, 3)).toContain("near São Paulo, São Paulo, Brazil");

    // The person says where they are: that is the word the next run is told, as theirs and not as a guess.
    reconnected.send({ type: "place_set", text: "Lisbon, Portugal" });
    await vi.waitFor(
      () => expect(reconnected.arrivals.some(({ frame }) => frame.type === "routines" && frame.routines.some((each) => each.place?.by === "you"))).toBe(true),
      {
        timeout: WAIT_MS,
      },
    );
    await runsNow(person, reconnected, plan);
    expect(briefOf(task, 4)).toContain("They told you they are in Lisbon, Portugal");
    expect(briefOf(task, 4)).not.toContain("São Paulo");
  });

  it("commits a look reply as the page code draws from its sylo-plan input and nothing of the words round it, and a reply with no input as the day's card, with none of its words", async () => {
    const world = await setUp();
    const { person, device } = world;
    const conversation = scriptedModel(drafting("Morning plan"));
    const task = scriptedModel(reading(`Morning! Here is your day.\n\n${PLAN}\n\nHave a good one.`, "Nothing new, but the sun is out."));
    use(splitModel(conversation, task));
    const routine = await signed(world, conversation, { look: true });
    await asPlan(person, routine);
    const asker = await runningDevice(person);
    const logged = vi.spyOn(console, "log");

    await runsNow(person, asker, routine);
    // the message is the page and its heading, code's alone: with no place known the brief opens on the day's line
    await vi.waitFor(() => expect(messagesOf(device)).toHaveLength(1), { timeout: WAIT_MS });
    const [page] = messagesOf(device);
    expect(page).toMatch(/^Your day, \d{4}-\d{2}-\d{2}\.\n\*\*Tuesday 3 Nov\*\*\n```sylo-ui\nroot = Stack\(/u);
    expect(page).toContain("Pricing call");
    expect(page).toContain("Reply to Dana");
    expect(page).not.toMatch(/Morning!|Have a good one|Pricing call first thing|sylo-plan|"for"|"date"|"key"/u);
    expect(device.arrivals.filter(({ frame }) => JSON.stringify(frame).includes("Pricing call")).map(({ frame }) => frame.type)).toEqual(["message"]);
    expect(briefOf(task, 0)).toContain("a fenced block named sylo-plan");

    // a reply of prose only is no input and the log counts it; the Morning plan is a card drawn each time it runs, so code still commits its own card, with no word of the reply in it
    await runsNow(person, asker, routine);
    await vi.waitFor(() => expect(messagesOf(device)).toHaveLength(2), { timeout: WAIT_MS });
    expect(logs(logged).filter((event) => event.event === "routine.look_unread")).toEqual([{ event: "routine.look_unread" }]);
    expect(messagesOf(device)[1]).toMatch(/^Your day, \d{4}-\d{2}-\d{2}\./u);
    expect(device.arrivals.filter(({ frame }) => JSON.stringify(frame).includes("sun is out")).map(({ frame }) => frame.type)).toEqual([]);
  });

  // A run that finds nothing writes nothing to the conversation, so the sheet that started it would never learn how it came out: this frame is the only place.
  it("tells the devices that say routine_run_end how a run now ended and whether it said anything, with no words: nothing new says false, a list says true", async () => {
    const world = await setUp();
    const { person, device } = world;
    const conversation = scriptedModel(drafting("Heads-up"));
    const task = scriptedModel(reading(`Two things need you.\n\n${raising(TELNYX)}`, "Nothing new, but the sun is out."));
    use(splitModel(conversation, task));
    const routine = await signed(world, conversation, { look: true });
    const asker = await endingDevice(person);
    const plain = await runningDevice(person);

    await runsNow(person, asker, routine);
    await vi.waitFor(() => expect(endsOf(asker)).toHaveLength(1), { timeout: WAIT_MS });
    expect(endsOf(asker)).toEqual([{ type: "routine_run_end", routine, ended: "done", said: true }]);
    expect(messagesOf(device)).toHaveLength(1);

    // the next run draws nothing: it commits nothing and says so, though the routine has spoken before
    await runsNow(person, asker, routine);
    await vi.waitFor(() => expect(endsOf(asker)).toHaveLength(2), { timeout: WAIT_MS });
    expect(endsOf(asker).at(-1)).toEqual({ type: "routine_run_end", routine, ended: "done", said: false });
    expect(messagesOf(device)).toHaveLength(1);

    // content-free, and told to the connections that speak it alone: the first device and a bare minor 6 one hear none and are refused nothing
    expect(JSON.stringify(endsOf(asker))).not.toMatch(/Telnyx|sun is out|sylo-items/u);
    expect(endsOf(device)).toEqual([]);
    expect(endsOf(plain)).toEqual([]);
    expect(plain.arrivals.some(({ frame }) => frame.type === "error")).toBe(false);
  });

  it("commits nothing for a reply it cannot read as the input, with words round it or not, and shows no raw code", async () => {
    const world = await setUp();
    const { person, device } = world;
    const conversation = scriptedModel(drafting("Heads-up"));
    const task = scriptedModel([
      { text: ["```sylo-items\n{not json}\n```"] },
      { text: ["Here you go.\n```sylo-items\n{not json}\n```"] },
      { text: ['Telnyx is low.\n```\n[{"key":"telnyx-balance","about":"x","change":"y"}]\n```'] },
    ]);
    use(splitModel(conversation, task));
    const routine = await signed(world, conversation, { look: true });
    const asker = await runningDevice(person);
    const logged = vi.spyOn(console, "log");

    for (const _each of [1, 2, 3]) {
      await runsNow(person, asker, routine);
    }

    expect(messagesOf(device)).toEqual([]);
    expect(leaks(device)).toEqual([]);
    expect(device.arrivals.filter(({ frame }) => JSON.stringify(frame).includes("not json")).map(({ frame }) => frame.type)).toEqual([]);
    expect(await kvOf(person, `routine.said.${routine}`)).toBeUndefined();
    expect(logs(logged).filter((event) => event.event === "routine.look_unread")).toHaveLength(3);
  });

  it("leaves an ordinary routine's reply as it was written, a fence and all: the reading is a look routine's", async () => {
    const world = await setUp();
    const { person, device } = world;
    const conversation = scriptedModel(drafting("Saturday plan"));
    const task = scriptedModel([{ text: [`Here.\n\n${PLAN}`] }]);
    use(splitModel(conversation, task));
    const routine = await signed(world, conversation);

    await runsNow(person, await runningDevice(person), routine);

    await vi.waitFor(() => expect(messagesOf(device)).toEqual([`Here.\n\n${PLAN}`]), { timeout: WAIT_MS });
  });

  it("says nothing when its run fails, where an ordinary routine's failed run says so", async () => {
    const world = await setUp();
    const { person, device } = world;
    const conversation = scriptedModel([...drafting("Heads-up"), ...drafting("Gas prices", true)]);
    const task = scriptedModel(
      [
        { text: ["Looking"], fail: true },
        { text: ["Looking"], fail: true },
      ],
      { text: ["Done."], fail: true },
    );
    use(splitModel(conversation, task));
    const looking = await signed(world, conversation, { look: true });
    const ordinary = await signed(world, conversation);
    const asker = await runningDevice(person);

    await runsNow(person, asker, looking);
    expect(messagesOf(device)).toEqual([]);

    await runsNow(person, asker, ordinary);
    await vi.waitFor(() => expect(messagesOf(device).length).toBeGreaterThan(0), { timeout: WAIT_MS });
  });

  describe("the raised ledger", () => {
    it("commits the items as the message alone, keeps what it showed sealed, and tells the next run, whose own block starts empty", async () => {
      const world = await setUp();
      const { person, device } = world;
      const conversation = scriptedModel(drafting("Heads-up"));
      const task = scriptedModel([...reading(`Two things need you, Jack.\n\n${raising(TELNYX, HOMEAGLOW)}\n\nThat is all.`), { text: ["."] }]);
      use(splitModel(conversation, task));
      const routine = await signed(world, conversation, { look: true });
      const asker = await runningDevice(person);
      const logged = vi.spyOn(console, "log");

      await runsNow(person, asker, routine);
      await vi.waitFor(() => expect(messagesOf(device)).toEqual(["- Telnyx balance is low, $4.12\n- Reset the Homeaglow password"]), { timeout: WAIT_MS });
      expect(briefOf(task, 0)).toContain("Nothing raised yet.");
      expect(briefOf(task, 0)).toContain("a fenced block named sylo-items");
      expect(leaks(device)).toEqual([]);
      // sealed: the bytes the object keeps show neither a key nor a word of it
      const kept = await raisedBytes(person);
      expect(kept).toBeDefined();
      expect(kept).not.toMatch(/telnyx|homeaglow|balance|\$4\.12/iu);
      expect(logs(logged).filter((event) => event.event === "routine.raised")).toEqual([
        { event: "routine.raised", items: 2, fresh: 2, changed: 0, repeated: 0, sources: 2 },
      ]);
      expect(JSON.stringify(logs(logged))).not.toMatch(/telnyx|homeaglow/iu);

      await runsNow(person, asker, routine);
      const second = briefOf(task, 2);
      expect(second).toContain("What was raised with them before");
      expect(second).toContain("- telnyx-balance (from billing@telnyx.com): Telnyx balance is low, $4.12; raised 1x, last ");
      expect(second).toContain("; unanswered");
      expect(second).toContain("- homeaglow-reset (from no-reply@homeaglow.com): Reset the Homeaglow password; raised 1x");
      expect(second.indexOf("What was raised with them before")).toBeLessThan(second.indexOf(LOOK_SILENCE));
    });

    it("commits nothing for a list of what they were told, unanswered and stating nothing new, however the model words or keys it, and commits it again once it states a new fact", async () => {
      const world = await setUp();
      const { person, device } = world;
      const conversation = scriptedModel(drafting("Heads-up"));
      const task = scriptedModel(
        reading(
          raising(TELNYX),
          `Telnyx is still low, as I said.\n\n${raising({ key: "telnyx-topup", text: "Second reminder: still $4.12 on Telnyx", from: "billing@telnyx.com", src: SRC.reminder })}`,
          raising({ ...TELNYX, text: "Telnyx got a final notice, $0.80 left", src: SRC.final }),
          raising({ key: "telnyx-pay", text: "Telnyx final notice again, $0.80 left", src: SRC.final }),
          raising(
            { key: "dentist", text: "The dentist asks you to confirm Thursday", src: SRC.dentist },
            { key: "telnyx-number", text: "Top up Telnyx, final notice at $0.80", src: SRC.final },
          ),
        ),
      );
      use(splitModel(conversation, task));
      const routine = await signed(world, conversation, { look: true });
      const asker = await runningDevice(person);
      const logged = vi.spyOn(console, "log");

      await runsNow(person, asker, routine);
      await vi.waitFor(() => expect(messagesOf(device)).toHaveLength(1), { timeout: WAIT_MS });
      const said = await kvOf(person, `routine.said.${routine}`);

      // a reminder with an id of its own, the same sender, and no fact it was not shown with
      await runsNow(person, asker, routine);
      expect(messagesOf(device)).toEqual(["Telnyx balance is low, $4.12"]);
      expect(device.arrivals.filter(({ frame }) => JSON.stringify(frame).includes("Second reminder")).map(({ frame }) => frame.type)).toEqual([]);
      expect(await kvOf(person, `routine.said.${routine}`)).toEqual(said);
      expect(logs(logged).filter((event) => event.event === "routine.repeat_held")).toEqual([heldLine(1, { stale: 1 })]);

      await runsNow(person, asker, routine);
      await vi.waitFor(() => expect(messagesOf(device)).toEqual(["Telnyx balance is low, $4.12", "Telnyx got a final notice, $0.80 left"]), {
        timeout: WAIT_MS,
      });
      expect(
        logs(logged)
          .filter((event) => event.event === "routine.raised")
          .at(-1),
      ).toEqual({ event: "routine.raised", items: 1, fresh: 0, changed: 1, repeated: 0, sources: 1 });

      // the mail it was told with is the ledger's now: the same final notice, re-keyed and reworded, is a repeat
      await runsNow(person, asker, routine);
      expect(messagesOf(device)).toHaveLength(2);
      expect(logs(logged).filter((event) => event.event === "routine.repeat_held")).toHaveLength(2);

      // one new item among the old is shown, and the old one is not
      await runsNow(person, asker, routine);
      await vi.waitFor(() => expect(messagesOf(device)).toHaveLength(3), { timeout: WAIT_MS });
      expect(messagesOf(device)[2]).toBe("The dentist asks you to confirm Thursday");
      expect(leaks(device)).toEqual([]);
    });

    it("marks an item answered when the person said something back to the message that raised it, and then does not withhold it", async () => {
      const world = await setUp();
      const { person, device } = world;
      const conversation = scriptedModel([...drafting("Heads-up"), { text: ["Okay, later then."] }]);
      const task = scriptedModel(reading(raising(TELNYX), raising({ ...TELNYX, text: "Telnyx, as you asked, again", src: SRC.reminder })));
      use(splitModel(conversation, task));
      const routine = await signed(world, conversation, { look: true });
      const asker = await runningDevice(person);

      await runsNow(person, asker, routine);
      await vi.waitFor(() => expect(messagesOf(device)).toEqual(["Telnyx balance is low, $4.12"]), { timeout: WAIT_MS });
      device.send({ type: "send", clientMessageId: "later-1", text: "later" });
      await vi.waitFor(() => expect(messagesOf(device)).toEqual(["Telnyx balance is low, $4.12", "Okay, later then."]), { timeout: WAIT_MS });

      await runsNow(person, asker, routine);
      expect(briefOf(task, 2)).toContain("; answered");
      await vi.waitFor(() => expect(messagesOf(device)).toEqual(["Telnyx balance is low, $4.12", "Okay, later then.", "Telnyx, as you asked, again"]), {
        timeout: WAIT_MS,
      });
    });

    it("draws a card without the entries the person was told, unanswered and unchanged, keeps one that states a new fact, and counts nothing but numbers", async () => {
      const world = await setUp();
      const { person, device } = world;
      const conversation = scriptedModel(drafting("Morning plan"));
      const invoice = { key: "invoice", text: "Send the invoice", src: SRC.invoice };
      const task = scriptedModel(
        reading(
          pageOf({ ...TELNYX, text: "Top up Telnyx, $4.12 left" }, invoice),
          `Same three from mail, all unchanged.\n\n${pageOf({ ...TELNYX, text: "Top up Telnyx, $4.12 left" }, invoice)}`,
          pageOf({ ...TELNYX, text: "Top up Telnyx, final notice, $0.80", src: SRC.final }),
        ),
      );
      use(splitModel(conversation, task));
      const routine = await signed(world, conversation, { look: true });
      await asPlan(person, routine);
      const asker = await runningDevice(person);
      const logged = vi.spyOn(console, "log");

      await runsNow(person, asker, routine);
      await vi.waitFor(() => expect(messagesOf(device)).toHaveLength(1), { timeout: WAIT_MS });
      expect(messagesOf(device)[0]).toContain("Top up Telnyx");

      // a second page for the same date, minutes later (a Run now after the scheduled one), holds the same two: the plan is a card drawn each run, but the two told are held back from it
      await runsNow(person, asker, routine);
      await vi.waitFor(() => expect(messagesOf(device)).toHaveLength(2), { timeout: WAIT_MS });
      expect(messagesOf(device)[1]).not.toMatch(/Top up Telnyx|Send the invoice/u);
      expect(JSON.stringify(logs(logged))).not.toMatch(/telnyx|invoice/iu);

      // an entry with a new fact is back on the page, with the other left off
      await runsNow(person, asker, routine);
      await vi.waitFor(() => expect(messagesOf(device)).toHaveLength(3), { timeout: WAIT_MS });
      expect(messagesOf(device)[2]).toContain("Top up Telnyx");
      expect(messagesOf(device)[2]).not.toMatch(/Send the invoice/u);
      expect(leaks(device)).toEqual([]);
    });

    it("offers an idea only about something new: one about a mail already told is not shown, whatever its words, and a card left with nothing of theirs is only the day's line", async () => {
      const world = await setUp();
      const { person, device } = world;
      const conversation = scriptedModel(drafting("Morning plan"));
      const idea = { key: "telnyx-topup", text: "Top up Telnyx for you before it runs out", src: SRC.telnyx };
      const unsourced = { key: "connect-calendar", text: "Connect your calendar" };
      const bare = (date: string, top: unknown[], ...ideas: unknown[]): string =>
        `\`\`\`sylo-plan\n${JSON.stringify({ for: "day", date, top, ideas })}\n\`\`\``;
      const task = scriptedModel(
        reading(
          bare("2026-11-04", [TELNYX], idea, unsourced),
          bare("2026-11-05", [], { ...idea, key: "telnyx-remind", text: "Set a reminder to top up Telnyx" }),
          bare("2026-11-06", [{ key: "dentist-confirm", text: "The dentist asks you to confirm Thursday", src: SRC.dentist }], {
            key: "dentist-reply",
            text: "Reply to the dentist for you to confirm Thursday",
            src: SRC.dentist,
          }),
        ),
      );
      use(splitModel(conversation, task));
      const routine = await signed(world, conversation, { look: true });
      await asPlan(person, routine);
      const asker = await runningDevice(person);

      await runsNow(person, asker, routine);
      await vi.waitFor(() => expect(messagesOf(device)).toHaveLength(1), { timeout: WAIT_MS });
      expect(messagesOf(device)[0]).toContain("Telnyx balance is low");
      expect(messagesOf(device)[0]).toContain("Top up Telnyx for you");
      expect(messagesOf(device)[0]).not.toContain("Connect your calendar");
      // the card is drawn each run: an idea about the mail already told is left off it
      await runsNow(person, asker, routine);
      await vi.waitFor(() => expect(messagesOf(device)).toHaveLength(2), { timeout: WAIT_MS });
      expect(messagesOf(device)[1]).not.toMatch(/Telnyx/u);
      await runsNow(person, asker, routine);
      await vi.waitFor(() => expect(messagesOf(device)).toHaveLength(3), { timeout: WAIT_MS });
      expect(messagesOf(device)[2]).toContain("Reply to the dentist");
    });

    it("logs what a look run read by kind, counts alone, so a short run shows whether it looked", async () => {
      const world = await setUp();
      const { person } = world;
      const conversation = scriptedModel(drafting("Heads-up"));
      const task = scriptedModel(reading("."));
      use(splitModel(conversation, task));
      const routine = await signed(world, conversation, { look: true });
      const asker = await runningDevice(person);
      const logged = vi.spyOn(console, "log");

      await runsNow(person, asker, routine);
      await vi.waitFor(() => expect(logs(logged).filter((event) => event.event === "routine.ran")).toHaveLength(1), { timeout: WAIT_MS });
      expect(logs(logged).find((event) => event.event === "routine.ran")).toMatchObject({
        read_mail: expect.any(Number),
        read_note: 0,
        read_todo: 0,
        read_event: 0,
      });
      expect(Number(logs(logged).find((event) => event.event === "routine.ran")?.read_mail)).toBeGreaterThan(0);
    });

    it("keeps the input off every screen however the model writes it: a fence of another name, nested bare fences, or none", async () => {
      const world = await setUp();
      const { person, device } = world;
      const conversation = scriptedModel(drafting("Heads-up"));
      const one = (key: string, text: string, src: readonly string[]): string => JSON.stringify({ items: [{ key, text, src }] });
      const task = scriptedModel(
        reading(
          `First thing.\n\n\`\`\`\n${one("telnyx-balance", "Telnyx is low", SRC.telnyx)}\n\`\`\``,
          `Second thing.\n\n\`\`\`\n\`\`\`json\n${one("homeaglow-reset", "Homeaglow reset", SRC.homeaglow)}\n\`\`\`\n\`\`\``,
          `Third thing.\n\n${one("dentist-confirm", "Dentist Thursday", SRC.dentist)}`,
          // nothing round it at all: braces wholly round the words are not silence when they are the input
          one("factor-meals", "Factor meals", SRC.factor),
        ),
      );
      use(splitModel(conversation, task));
      const routine = await signed(world, conversation, { look: true });
      const asker = await runningDevice(person);

      for (const _each of [1, 2, 3, 4]) {
        await runsNow(person, asker, routine);
      }

      await vi.waitFor(() => expect(messagesOf(device)).toEqual(["Telnyx is low", "Homeaglow reset", "Dentist Thursday", "Factor meals"]), {
        timeout: WAIT_MS,
      });
      expect(leaks(device)).toEqual([]);
    });

    it("holds a routine's brief to the routine's own cap, so words past the task's 800 tokens and the whole seed come through to the last line", async () => {
      const world = await setUp();
      const { person } = world;
      const long = `Look at their mail. ${"Tell me what needs me, with what you would suggest. ".repeat(36)}`;
      const conversation = scriptedModel([
        { commands: [`sylo schedule create --title 'Long words' --instructions '${long}' --at ${later()} --tz UTC --reads connectors`] },
        { text: ["Sign it on your phone."] },
        { text: ["It's set."] },
      ]);
      const task = scriptedModel([{ text: ["."] }]);
      use(splitModel(conversation, task));
      const routine = await signed(world, conversation, { look: true });

      await runsNow(person, await runningDevice(person), routine);

      const brief = briefOf(task, 0);
      expect(long.length).toBeLessThanOrEqual(MAX_ROUTINE_INSTRUCTIONS);
      expect(estimateTokens(brief)).toBeGreaterThan(TASK_BRIEF_MAX_TOKENS);
      expect(brief).toContain(long.trim().slice(-60));
      expect(brief).toContain(LOOK_SILENCE);
    });

    it("reads a ledger that will not open as empty, runs on, and writes a new one", async () => {
      const world = await setUp();
      const { person, device } = world;
      const conversation = scriptedModel(drafting("Heads-up"));
      const task = scriptedModel([...reading(raising(TELNYX)), { text: ["."] }]);
      use(splitModel(conversation, task));
      const routine = await signed(world, conversation, { look: true });
      const asker = await runningDevice(person);
      await runInDurableObject(syloStub(env, person.name), (_instance, state) => {
        state.storage.kv.put("routine.raised", new Uint8Array([1, 2, 3, 4]));
      });

      await runsNow(person, asker, routine);
      await vi.waitFor(() => expect(messagesOf(device)).toEqual(["Telnyx balance is low, $4.12"]), { timeout: WAIT_MS });
      expect(briefOf(task, 0)).toContain("Nothing raised yet.");

      await runsNow(person, asker, routine);
      expect(briefOf(task, 2)).toContain("- telnyx-balance (from billing@telnyx.com): Telnyx balance is low, $4.12");
    });

    it("keeps one ledger for every look routine, so the Heads-up does not say what the Morning plan did, and keeps an ordinary routine's reply as it was written", async () => {
      const world = await setUp();
      const { person, device } = world;
      const conversation = scriptedModel([...drafting("Morning plan"), ...drafting("Heads-up", true), ...drafting("Gas prices", true)]);
      const task = scriptedModel([
        ...reading(raising(TELNYX), raising({ ...TELNYX, text: "Telnyx is low, again" })),
        { text: [`Regular is $3.19.\n\n${raising(TELNYX)}`] },
      ]);
      use(splitModel(conversation, task));
      const plan = await signed(world, conversation, { look: true });
      const headsUp = await signed(world, conversation, { look: true });
      const ordinary = await signed(world, conversation);
      const asker = await runningDevice(person);

      await runsNow(person, asker, plan);
      await runsNow(person, asker, headsUp);
      expect(briefOf(task, 2)).toContain("- telnyx-balance (from billing@telnyx.com): Telnyx balance is low, $4.12");
      expect(messagesOf(device)).toEqual(["Telnyx balance is low, $4.12"]);

      await runsNow(person, asker, ordinary);
      expect(briefOf(task, 4)).not.toContain("What was raised with them before");
      await vi.waitFor(() => expect(messagesOf(device)).toHaveLength(2), { timeout: WAIT_MS });
      expect(messagesOf(device)[1]).toContain("sylo-items");
    });
  });
});
