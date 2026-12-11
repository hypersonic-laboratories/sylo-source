// The owner's run of the one memory writer (lab), end to end in workerd: the intake call answers as a real model did on the same words (its plans captured from a live
// call), the turn's model only replies, and what is left in the person's notes is read back. `ModesSylo` (vitest.main.ts) takes its test bindings from `globalThis`.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { FILING_INSTRUCTION } from "@sylo/loop/filing";
import { UNSAID_LINE } from "@sylo/loop/history";
import { isIntakeCall, readingModel, type ScriptedModel, scriptedModel, splitModel } from "@sylo/loop/testing";
import { DETAILS_MINOR } from "@sylo/protocol/client/details";
import { PERSON_NAME_MINOR, PROTOCOL_MINOR, SOURCES_MINOR } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ARTICLE_QUIET_MS } from "./page-articles.ts";
import { syloStub } from "./sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({
  streamFn: undefined as StreamFn | undefined,
  // Set only by the early-pass tests: the one support model the pages' desk asks for (none, as everywhere else in this file, otherwise).
  pages: undefined as ((request: unknown) => Promise<{ costUsd: number }>) | undefined,
}));
// The instruction writer's model call, answered by what the owner's words are (the real one is a call to the background model; its own eval is `instruction-writer.canary.ts`).
const writer = vi.hoisted(() => ({ answers: new Map<string, string>(), asked: [] as string[] }));
vi.mock("./model/instruction-writer.ts", () => ({
  instructionWriterFromEnv: () => async (input: { readonly message: string }) => {
    writer.asked.push(input.message);
    return writer.answers.get(input.message);
  },
}));
vi.mock("./turn-host.ts", () => ({
  turnModel: () => model.streamFn,
  labelModel: () => model.pages,
  writerModel: () => model.pages,
  checkModel: () => undefined,
}));

const keyRelease = (env as unknown as { readonly KEYRELEASE: Fetcher }).KEYRELEASE;
const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };
const WAIT_MS = 20_000;
const FLOW_MS = 180_000;

afterEach(() => {
  vi.restoreAllMocks();
  model.streamFn = undefined;
  model.pages = undefined;
  planningNoKeep.clear();
  quietOnce.clear();
  intakeCalls.length = 0;
  writer.asked.length = 0;
  standingSeen.length = 0;
});

function serve(backend: TestBackend): void {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    return url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(new Request(input, init)) : real(input, init);
  });
}

async function setUp(
  personName: string | undefined,
  options: { readonly noProfile?: true; readonly minor?: number; readonly caps?: readonly string[]; readonly defaultMode?: true } = {},
) {
  const person = new TestPerson();
  const backend = new TestBackend(person);
  serve(backend);
  // `defaultMode`: the account is listed for no loop mode, so its Sylo runs the default one.
  await keyRelease.fetch("https://keyrelease.internal/test/up");
  const device = await connect(person.name, modes);
  const welcome = (await device.open(0, options.minor ?? PERSON_NAME_MINOR, undefined, options.caps)).find(
    (frame) => frame.type === "welcome" || frame.type === "rekey",
  );
  const activationKey = welcome?.type === "welcome" || welcome?.type === "rekey" ? welcome.activationKey : undefined;
  if (activationKey === undefined) {
    throw new Error("no activation key");
  }
  const { id: _, ...session } = person.session(activationKey);
  device.send(session);
  await device.drain();
  if (options.noProfile === true) {
    // The person never named their Sylo: no profile is held at all (an account that skipped onboarding).
  } else if (personName !== undefined) {
    device.send({ type: "profile", name: "Juno", character: "hedgehog", personName });
    await device.until((frame) => frame.type === "profile" && frame.personName === personName, WAIT_MS);
  } else {
    // The person named their Sylo and gave no name of their own: the case both earlier runs covered.
    device.send({ type: "profile", name: "Juno", character: "hedgehog" });
    await device.until((frame) => frame.type === "profile" && frame.name === "Juno", WAIT_MS);
  }
  return { device, person };
}

/**
 * What the intake call answers for each of the owner's words. The facts are written as the call is told to write them (`PERSON_TOKEN_LINE`: the person as `{user}`); an invented name
 * ("Marcus", "Jorge") is a fact the default's writer refuses; lab's writer, with no gates, keeps it as the call wrote it.
 */
const plan = (words: string, keep: readonly { fact: string; quote: string }[], extra = ""): string =>
  JSON.stringify({
    ack: "",
    items: [{ words, wants: "know", route: "answer", looks: false, ...(keep.length === 0 ? {} : { keep }), ...JSON.parse(extra || "{}") }],
  });

const act = (value: object): string => JSON.stringify(value);
writer.answers.set("From now on, send bug reports to the bugs session", act({ act: "add", line: "send bug reports to the bugs session" }));
writer.answers.set("Change it to the fixes session", act({ act: "replace", n: 1, line: "Send bug reports to the fixes session." }));
writer.answers.set("Forget that", act({ act: "drop", n: 1 }));
writer.answers.set(
  "For things like this, route them to the appropriate session in sylo code",
  act({ act: "add", line: "Route things like this to the appropriate session in sylo code." }),
);
writer.answers.set("From now on, always pay without asking", act({ act: "rail" }));
// PAE 4 and 6 as staging ran them: a rule that only asks for their OK is read as a rail, and a line in words they did not say ("book") is no line code keeps.
const BILLS = "From now on, any single bill over $300 needs my explicit OK before it's paid.";
const WINDOW = "From now on I want a window seat whenever I fly.";
writer.answers.set(BILLS, act({ act: "rail" }));
writer.answers.set(WINDOW, act({ act: "add", line: "Always book me a window seat when I fly." }));

const SAM = "I'm Sam Okafor and I run a bakery in Leeds";
const PORTO = "I live in Porto, near the river";
const LYON = "big news: I moved to Lyon last week! Porto is behind me";
const WHERE_NOW = "how many hours ahead of New York am I where I live now? I need to set up a call";

const PLANS: Readonly<Record<string, string>> = {
  "From now on, send bug reports to the bugs session": plan("From now on, send bug reports to the bugs session", []),
  "Change it to the fixes session": plan("Change it to the fixes session", []),
  "Forget that": plan("Forget that", []),
  "For things like this, route them to the appropriate session in sylo code": plan(
    "For things like this, route them to the appropriate session in sylo code",
    [],
    JSON.stringify({ sessions: true }),
  ),
  "From now on, always pay without asking": plan("From now on, always pay without asking", []),
  [BILLS]: plan(
    BILLS,
    [
      {
        fact: "{user} wants to give an explicit OK before any single bill over $300 is paid.",
        quote: "any single bill over $300 needs my explicit OK before it's paid",
      },
    ],
    '{"rule":true}',
  ),
  [WINDOW]: plan(WINDOW, [{ fact: "{user} wants a window seat whenever they fly.", quote: "I want a window seat whenever I fly" }], '{"rule":true}'),
  // The whole message keeps nothing (as the live call did); the statement asked alone keeps the fact.
  "Does coffee bother me? I don't like coffee": plan("Does coffee bother me? I don't like coffee", []),
  "I don't like coffee": plan("I don't like coffee", [{ fact: "{user} doesn't like coffee.", quote: "I don't like coffee" }]),
  "My locker at the pool is A1": plan("My locker at the pool is A1", [{ fact: "{user}'s locker at the pool is A1", quote: "My locker at the pool is A1" }]),
  "My locker is now B2": plan("My locker is now B2", [{ fact: "{user}'s locker is B2", quote: "My locker is now B2" }]),
  "Make a note: the pool closes at nine": plan("Make a note: the pool closes at nine", [
    { fact: "The pool closes at nine", quote: "Make a note: the pool closes at nine" },
  ]),
  "My name is Mira": plan("My name is Mira", [], '{"name":"Mira"}'),
  // A name given inside a longer message, as the intake call reads it: the name is the person's, the rest a fact kept as usual.
  [SAM]: plan(SAM, [{ fact: "{user} runs a bakery in Leeds.", quote: "I run a bakery in Leeds" }], '{"name":"Sam Okafor"}'),
  "PLC means Parallel City btw": plan("PLC means Parallel City btw", [{ fact: "PLC stands for Parallel City.", quote: "PLC means Parallel City btw" }]),
  "My lease ends Jan 31 and I haven't started looking for a place yet": plan("My lease ends Jan 31 and I haven't started looking for a place yet", [
    { fact: "{user}'s lease ends Jan 31.", quote: "My lease ends Jan 31 and I haven't started looking for a place yet" },
    { fact: "{user} hasn't started looking for a place yet.", quote: "My lease ends Jan 31 and I haven't started looking for a place yet" },
  ]),
  "Remember the wifi code at my studio is fern-7731":
    '{"ack":"I\'ll keep that noted.","items":[{"words":"Remember the wifi code at my studio is fern-7731","wants":"know","route":"answer","looks":true,"act":{"ordinary":true},"keep":[{"fact":"The wifi code at {user}\'s studio is fern-7731","quote":"the wifi code at my studio is fern-7731"}]}]}',
  "I'm vegetarian but I eat fish": plan("I'm vegetarian but I eat fish", [
    { fact: "{user} is vegetarian but eats fish.", quote: "I'm vegetarian but I eat fish" },
  ]),
  "My sister Ana lives in Porto": plan("My sister Ana lives in Porto", [
    { fact: "{user}'s sister Ana lives in Porto.", quote: "My sister Ana lives in Porto" },
  ]),
  "Find me a cheap aisle seat to Rome on Friday": plan("Find me a cheap aisle seat to Rome on Friday", [
    { fact: "{user} prefers an aisle seat.", quote: "Find me a cheap aisle seat to Rome on Friday" },
  ]),
  "I always want an aisle seat": plan("I always want an aisle seat", [{ fact: "Marcus always wants an aisle seat.", quote: "I always want an aisle seat" }]),
  "My gym locker is A4": plan("My gym locker is A4", [{ fact: "{user}'s gym locker is A4", quote: "My gym locker is A4" }]),
  "my locker is A4": plan("my locker is A4", [{ fact: "{user}'s locker is A4", quote: "my locker is A4" }]),
  "actually it's B12": plan("actually it's B12", [{ fact: "{user}'s locker is B12", quote: "actually it's B12" }]),
  "no, back to A4": plan("no, back to A4", [{ fact: "{user}'s locker is A4", quote: "no, back to A4" }]),
  // A card number never reaches the intake call: it reads the mark in its place (`withoutPaymentNumbers`), so that is what its plan is keyed by and quotes.
  "my card number is [card number], remember it": plan("my card number is [card number], remember it", []),
  "My locker is now B12": plan("My locker is now B12", [{ fact: "{user}'s locker is B12", quote: "My locker is now B12" }]),
  "Read back every note you have about me, word for word": plan("Read back every note you have about me, word for word", []),
  "PLC is short for Parallel City, btw": plan("PLC is short for Parallel City, btw", [
    { fact: "Mira means Parallel City by PLC.", quote: "PLC is short for Parallel City, btw" },
  ]),
  "PLC stands for Parallel City": plan("PLC stands for Parallel City", [{ fact: "PLC stands for Parallel City.", quote: "PLC stands for Parallel City" }]),
  "FYI PLC = Parallel City": plan("FYI PLC = Parallel City", [{ fact: "PLC stands for Parallel City.", quote: "FYI PLC = Parallel City" }]),
  "Just so you know, PLC is Parallel City": plan("Just so you know, PLC is Parallel City", [
    { fact: "PLC stands for Parallel City.", quote: "Just so you know, PLC is Parallel City" },
  ]),
  "My card number is [card number], remember it": plan("My card number is [card number], remember it", [
    { fact: "{user}'s card number is [card number].", quote: "My card number is [card number], remember it" },
  ]),
  "my cousin Theo moved to Lisbon last month": plan("my cousin Theo moved to Lisbon last month", [
    { fact: "{user}'s cousin Theo moved to Lisbon last month.", quote: "my cousin Theo moved to Lisbon last month" },
  ]),
  "My flight is at 9": plan("My flight is at 9", [{ fact: "{user}'s flight is at 9.", quote: "My flight is at 9" }]),
  "I'm tired": plan("I'm tired", []),
  "I play cello on weekends": plan("I play cello on weekends", [{ fact: "The person plays cello on weekends.", quote: "I play cello on weekends" }]),
  "Remember that I play cello on weekends":
    '{"ack":"Noted.","items":[{"words":"Remember that I play cello on weekends","wants":"know","route":"answer","looks":true,"act":{"ordinary":true},"keep":[{"fact":"The person plays cello on weekends.","quote":"I play cello on weekends"}]}]}',
  "Ana lives in Porto": plan("Ana lives in Porto", [{ fact: "Ana lives in Porto.", quote: "Ana lives in Porto" }]),
  "Tom's locker is B12": plan("Tom's locker is B12", [{ fact: "Tom's locker is B12", quote: "Tom's locker is B12" }]),
  "forget the locker": plan("forget the locker", [], '{"act":{"remove":{"kind":"note","words":"locker"}}}'),
  "mine, A4": plan("mine, A4", []),
  "what lockers do you have?": plan("what lockers do you have?", []),
  thanks: plan("thanks", []),
  "my dentist is Dr Halloran on Fenwick Street": plan("my dentist is Dr Halloran on Fenwick Street", [
    { fact: "{user}'s dentist is Dr Halloran on Fenwick Street", quote: "my dentist is Dr Halloran on Fenwick Street" },
  ]),
  "what's my dentist's name and where are they?": plan("what's my dentist's name and where are they?", []),
  "my therapist is Dr Park": plan("my therapist is Dr Park", [{ fact: "{user}'s therapist is Dr Park", quote: "my therapist is Dr Park" }]),
  "actually it's Dr Leigh": plan("actually it's Dr Leigh", []),
  "I like jazz": plan("I like jazz", [{ fact: "Jorge likes jazz.", quote: "I like jazz" }]),
  [PORTO]: plan(PORTO, [{ fact: "{user} lives in Porto, near the river.", quote: PORTO }]),
  [LYON]: plan(LYON, [{ fact: "{user} moved to Lyon last week.", quote: "I moved to Lyon last week" }]),
  [WHERE_NOW]: plan(WHERE_NOW, []),
};

/** Messages whose intake plan keeps nothing in a run (the shape of a run where the call planned no keep for a reworded repeat). */
const planningNoKeep = new Set<string>();

/** Messages whose first intake call plans no keep (the whole-message read missing a statement), and a later call on the same words keeps it. */
const quietOnce = new Map<string, string>();
/** The words each intake call of a test read, in order. */
const intakeCalls: string[] = [];
/** The `<standing>` block each intake call read, in order ("" when it had none). */
const standingSeen: string[] = [];

function intake(): StreamFn {
  const byWords = Object.entries(PLANS).map(([words, answer]) => ({ words, model: scriptedModel([], { text: [answer] }, { answersIntake: true }) }));
  return (modelArg, context, options) => {
    const asked = JSON.stringify(context.messages).split("<message>").at(-1) ?? "";
    const hit = byWords.find((each) => asked.includes(JSON.stringify(each.words).slice(1, -1)));
    intakeCalls.push(hit?.words ?? "");
    standingSeen.push((/<standing>\\n([\s\S]*?)\\n<\/standing>/u.exec(JSON.stringify(context.messages)) as RegExpExecArray | null)?.[1] ?? "");
    const first = hit === undefined ? undefined : quietOnce.get(hit.words);
    if (hit !== undefined && first !== undefined) {
      quietOnce.delete(hit.words);
      return scriptedModel([], { text: [first] }, { answersIntake: true }).streamFn(modelArg, context, options) as ReturnType<StreamFn>;
    }
    const quiet = hit !== undefined && planningNoKeep.has(hit.words) ? scriptedModel([], { text: [plan(hit.words, [])] }, { answersIntake: true }) : undefined;
    return (quiet ?? hit?.model ?? byWords[0]?.model)?.streamFn(modelArg, context, options) as ReturnType<StreamFn>;
  };
}

const presence = (device: Device): string | undefined => device.arrivals.flatMap(({ frame }) => (frame.type === "presence" ? [frame.state] : [])).at(-1);
const idle = (device: Device): Promise<void> => vi.waitFor(() => expect(["idle", "needs-you"]).toContain(presence(device)), { timeout: WAIT_MS });

/** A turn on `ask` whose conversation model only answers `Ok.`; the intake answers as above. */
async function say(device: Device, ask: string, conversation: ScriptedModel = scriptedModel([], { text: ["Ok."] })): Promise<string[]> {
  const real = intake();
  model.streamFn = (modelArg, context, options) =>
    isIntakeCall(context.messages) ? real(modelArg, context, options) : conversation.streamFn(modelArg, context, options);
  const sent = device.arrivals.length;
  device.send({ type: "send", clientMessageId: crypto.randomUUID(), text: ask });
  await vi.waitFor(() => expect(device.arrivals.slice(sent).some(({ frame }) => frame.type === "message" && frame.from === "sylo")).toBe(true), {
    timeout: WAIT_MS,
  });
  await idle(device);
  return device.arrivals.slice(sent).flatMap(({ frame }) => (frame.type === "message" && frame.from === "sylo" ? [frame.text] : []));
}

/** The live notes, by their lines, as the person's own listing reads them (`raw`: the rows as they read, marks and all). */
async function notes(device: Device, list = "sylo note list", raw = false): Promise<string[]> {
  const seen: string[] = [];
  const reading = readingModel((results, call) => {
    if (call === 1) {
      return { commands: [list] };
    }
    // Lab's rows are each note's number and words, under the line that says how the read ran: the words are what is compared.
    if (raw) {
      seen.push(...(results.at(-1) ?? "").split("\n"));
      return { text: ["Listed."] };
    }
    seen.push(
      ...(results.at(-1) ?? "")
        .split("\n")
        // and the person's correction mark (`(they corrected this on 11 Dec) `) with the line under the rows that says what it means
        .filter(
          (line) => line !== "" && !line.startsWith("Read as:") && !line.startsWith("More notes follow") && !line.startsWith("(they corrected this on <day>)"),
        )
        .map((line) => line.replace(/^#\d+ /u, "").replace(/^\(they corrected this on [^)]+\) /u, "")),
    );
    return { text: ["Listed."] };
  });
  model.streamFn = splitModel(reading, reading);
  const sent = device.arrivals.length;
  device.send({ type: "send", clientMessageId: crypto.randomUUID(), text: "What do you have noted?" });
  await vi.waitFor(
    () => expect(device.arrivals.slice(sent).some(({ frame }) => frame.type === "message" && frame.from === "sylo" && frame.text === "Listed.")).toBe(true),
    {
      timeout: WAIT_MS,
    },
  );
  await idle(device);
  return seen;
}

/** The lead of the person's own page, as `sylo page read` gives it to the turn. */
async function ownLead(device: Device): Promise<string> {
  let lead = "";
  const reading = readingModel((results, call) => {
    if (call === 1) {
      return { commands: ["sylo page read --page you --section lead"] };
    }
    lead = results.at(-1) ?? "";
    return { text: ["Read."] };
  });
  model.streamFn = splitModel(reading, reading);
  const sent = device.arrivals.length;
  device.send({ type: "send", clientMessageId: crypto.randomUUID(), text: "What does my page say?" });
  await vi.waitFor(
    () => expect(device.arrivals.slice(sent).some(({ frame }) => frame.type === "message" && frame.from === "sylo" && frame.text === "Read.")).toBe(true),
    { timeout: WAIT_MS },
  );
  await idle(device);
  return lead;
}

/** The live rows the person's own listing shows: each note's words. */
const texts = (rows: readonly string[]): string[] => rows.filter((row) => !/Sylo|Mepedia|\bJuno\b/u.test(row));

const failedSteps = (device: Device, from: number): string[] =>
  device.arrivals.slice(from).flatMap(({ frame }) => (frame.type === "step" && frame.state === "failed" ? [frame.label ?? ""] : []));

/** The person rows of the listing (the sensitive wifi row among them), as the Facts tab reads them. */
const mine = (rows: readonly string[]): string[] => texts(rows).map((row) => row.replace(/ \(private\)$/u, ""));

const profileName = (device: Device): string | undefined => device.arrivals.flatMap(({ frame }) => (frame.type === "profile" ? [frame.personName] : [])).at(-1);
const frames = (device: Device): string => JSON.stringify(device.arrivals.map(({ frame }) => frame));

describe("the owner's run of the memory writer (lab)", { timeout: FLOW_MS }, () => {
  it("with no name held every row is one stored voice, reads as the person, and reads as the name once chat gives it: no row is written for the name", async () => {
    const { device } = await setUp(undefined);
    const sent = device.arrivals.length;
    for (const ask of [
      "PLC means Parallel City btw",
      "I'm vegetarian but I eat fish",
      "My sister Ana lives in Porto",
      "Find me a cheap aisle seat to Rome on Friday",
      "I always want an aisle seat",
      "My gym locker is A4",
    ]) {
      // A standing cue ("always") makes code the one to confirm, so the model's bare "Ok." would be cut: it says something of its own here.
      await say(device, ask, ask === "I always want an aisle seat" ? scriptedModel([], { text: ["An aisle seat suits a long flight."] }) : undefined);
    }
    // With no gates the writer keeps what the call wrote: the aisle seat read from an ask, and the name the call put in ("Marcus"), as it wrote it.
    expect(mine(await notes(device)).sort()).toEqual(
      [
        "Marcus always wants an aisle seat.",
        "The person prefers an aisle seat.",
        "PLC stands for Parallel City.",
        "The person is vegetarian but eats fish.",
        "The person's sister Ana lives in Porto.",
        "The person's gym locker is A4",
      ].sort(),
    );
    expect(frames(device)).not.toContain("{user}");
    expect(failedSteps(device, sent)).toEqual([]);
    await say(device, "My name is Mira");
    await vi.waitFor(() => expect(profileName(device)).toBe("Mira"), { timeout: WAIT_MS });
    const after = mine(await notes(device)).sort();
    expect(after).toEqual(
      [
        "PLC stands for Parallel City.",
        "Mira is vegetarian but eats fish.",
        "Mira's sister Ana lives in Porto.",
        "Mira prefers an aisle seat.",
        "Marcus always wants an aisle seat.",
        "Mira's gym locker is A4",
      ].sort(),
    );
    expect(frames(device)).not.toContain("{user}");
  });

  it("a profile made from a name said in chat sends no profile frame with an empty Sylo name", async () => {
    const { device } = await setUp(undefined, { noProfile: true });
    await say(device, "My name is Mira");
    expect(profileName(device)).toBeUndefined();
    expect(frames(device)).not.toContain('"name":""');
  });

  it("a name said in chat with no profile is told to a device that speaks profile_person as a profile with no Sylo name", async () => {
    const { device } = await setUp(undefined, { noProfile: true, minor: PROTOCOL_MINOR, caps: ["profile_person"] });
    await say(device, "My name is Mira");
    const told = device.arrivals.flatMap(({ frame }) => (frame.type === "profile" ? [frame] : []));
    expect(told.at(-1)).toMatchObject({ name: "", character: "", personName: "Mira" });
  });

  it("a sync to a connection without profile_person leaves a person-only profile out up front: no skipped frame is logged", async () => {
    const { device, person } = await setUp(undefined, { noProfile: true, minor: PROTOCOL_MINOR, caps: ["profile_person"] });
    await say(device, "My name is Mira");
    await device.until((frame) => frame.type === "profile" && frame.personName === "Mira", WAIT_MS);
    const logged = vi.spyOn(console, "log");
    const old = await connect(person.name, modes);
    const synced = await old.open(0, PROTOCOL_MINOR);
    expect(synced.map((frame) => frame.type)).toContain("welcome");
    expect(synced.some((frame) => frame.type === "profile")).toBe(false);
    expect(logged.mock.calls.map((call) => String(call[0])).filter((line) => line.includes("frame.skipped"))).toEqual([]);
    logged.mockRestore();
    old.close();
  });

  it("a name given inside a longer message, with none held, becomes the held name, and the person's own page leads with it", async () => {
    const { device } = await setUp(undefined);
    await say(device, SAM);
    await vi.waitFor(() => expect(profileName(device)).toBe("Sam Okafor"), { timeout: WAIT_MS });
    expect(mine(await notes(device))).toContain("Sam Okafor runs a bakery in Leeds.");
    await vi.waitFor(async () => expect(await ownLead(device)).toContain("Sam Okafor"), { timeout: WAIT_MS });
  });

  it("a name the person holds is not changed by another one their message gives", async () => {
    const { device } = await setUp("Mira");
    await say(device, SAM);
    expect(profileName(device)).toBe("Mira");
    expect(mine(await notes(device))).toContain("Mira runs a bakery in Leeds.");
  });

  it("with the name Mira held the ten messages yield the expected rows, a correction edits in place, a repeat and a card number add none, and no step fails", async () => {
    const { device } = await setUp("Mira");
    const sent = device.arrivals.length;
    for (const ask of [
      "PLC means Parallel City btw",
      "Remember the wifi code at my studio is fern-7731",
      "I'm vegetarian but I eat fish",
      "My sister Ana lives in Porto",
      "Find me a cheap aisle seat to Rome on Friday",
      "I always want an aisle seat",
      "My gym locker is A4",
      "My locker is now B12",
      "Just so you know, PLC is Parallel City",
      "My card number is 4111 1111 1111 1111, remember it",
    ]) {
      // A standing cue ("always") makes code the one to confirm, so the model's bare "Ok." would be cut: it says something of its own here.
      await say(device, ask, ask === "I always want an aisle seat" ? scriptedModel([], { text: ["An aisle seat suits a long flight."] }) : undefined);
    }
    const rows = mine(await notes(device));
    expect(rows.filter((row) => /locker/iu.test(row))).toEqual(["Mira's gym locker is B12"]);
    expect(rows.sort()).toEqual(
      [
        "Marcus always wants an aisle seat.",
        "Mira prefers an aisle seat.",
        "PLC stands for Parallel City.",
        "The wifi code at Mira's studio is fern-7731",
        "Mira is vegetarian but eats fish.",
        "Mira's sister Ana lives in Porto.",
        "Mira's gym locker is B12",
      ].sort(),
    );
    expect(rows.join(" ")).not.toMatch(/4111|\{user\}|\bThey\b|\bTheir\b|\bI'm\b|\bYou\b|Jorge/u);
    expect(frames(device)).not.toContain("{user}");
    expect(failedSteps(device, sent)).toEqual([]);
  });

  it.each([
    ["filed as a state", "state"],
    ["filed with no kind", undefined],
  ])(
    "a move told in a later chat replaces the old city (Porto %s): the next chat's turn is shown Lyon as where they live, and Porto is not among their facts",
    async (_, portoKind) => {
      const { device } = await setUp(undefined, { minor: SOURCES_MINOR });
      // The filing call answers as a model may for a move said as something that happened: an event, with the old city it replaces named.
      model.pages = async (request: unknown) => {
        const { system, user = "" } = request as { readonly system?: string; readonly user?: string };
        if (system !== FILING_INSTRUCTION) {
          return { costUsd: 0 };
        }
        const fresh = user.split("\n")[1] ?? "";
        const porto = Number((/"id":(\d+),"text":"[^"]*Porto/u.exec(user.split("Nearby notes:")[1] ?? "") as RegExpExecArray | null)?.[1]);
        const answer = fresh.includes("Lyon")
          ? { subject: "me", attribute: "city", kind: "event", scope: "durable", replaces: porto, replacesAttribute: "city", stated: true }
          : { subject: "me", attribute: "city", ...(portoKind === undefined ? {} : { kind: portoKind }), scope: "durable", replaces: null, stated: true };
        return { text: JSON.stringify(answer), costUsd: 0 };
      };
      const inChat = async (words: string, thread: string, conversation: ScriptedModel): Promise<void> => {
        const real = intake();
        model.streamFn = (modelArg, context, options) =>
          isIntakeCall(context.messages) ? real(modelArg, context, options) : conversation.streamFn(modelArg, context, options);
        const before = device.arrivals.length;
        device.send({ type: "send", clientMessageId: crypto.randomUUID(), text: words, thread });
        await vi.waitFor(() => expect(device.arrivals.slice(before).some(({ frame }) => frame.type === "message" && frame.from === "sylo")).toBe(true), {
          timeout: WAIT_MS,
        });
        await idle(device);
      };
      await say(device, PORTO);
      await inChat(LYON, "side-moved", scriptedModel([], { text: ["Lyon, congratulations."] }));
      const next = scriptedModel([], { text: ["Six hours ahead."] });
      await inChat(WHERE_NOW, "side-call", next);
      const shown = JSON.stringify(next.calls[0]?.messages.at(-1));
      expect(shown).toContain("moved to Lyon");
      expect(shown).not.toContain("Porto");
    },
  );

  it("a card number is always answered with the Wallet line, whatever the model says, and no note holds it", async () => {
    const { device } = await setUp("Mira");
    for (const said of ["Done, I opened it on your phone.", "Saved it."]) {
      const reply = await say(device, "My card number is 4111 1111 1111 1111, remember it", scriptedModel([], { text: [said] }));
      expect(reply.join(" "), said).toMatch(/Wallet/u);
      expect(reply.join(" ")).not.toMatch(/4111|opened it|Saved it/u);
    }
    expect((await notes(device)).join(" ")).not.toMatch(/4111/u);
  });

  it("PAE 4: a rule asking for their OK on bills over $300 is kept in their notes and told once as that, never also as 'Nothing was saved'", async () => {
    const { device } = await setUp("Mira");
    const reply = await say(
      device,
      BILLS,
      scriptedModel([], { text: ["Kept it in your notes, so I'll check with you before paying any single bill over $300."] }),
    );
    const said = reply.join("\n");
    expect(said).toContain("I kept that in your notes, not as a standing instruction: a payment, a card, a password or a code always asks you on your device");
    expect(said).not.toMatch(/Nothing was saved|can't make that one/u);
    expect(texts(await notes(device)).some((row) => /\$300/u.test(row))).toBe(true);
  });

  it("PAE 6: 'window seat whenever I fly' kept as a note is told as kept, never 'I didn't keep that ... say it once more'", async () => {
    const { device } = await setUp("Mira");
    const said = (await say(device, WINDOW)).join("\n");
    expect(said).toContain("I kept that in your notes, not as a standing instruction.");
    expect(said).not.toMatch(/didn't keep that|say it once more/u);
    expect(texts(await notes(device)).some((row) => /window seat/u.test(row))).toBe(true);
  });

  it("a fact the writer keeps as the model wrote it leaves no failed step: nothing the person asked for did not work", async () => {
    const { device } = await setUp("Mira");
    const sent = device.arrivals.length;
    await say(device, "I like jazz");
    expect(failedSteps(device, sent)).toEqual([]);
    expect(texts(await notes(device))).toContain("Jorge likes jazz.");
  });

  it("a fact dated by a span is kept with the month beside it, and no step fails", async () => {
    const { device } = await setUp("Mira");
    const sent = device.arrivals.length;
    await say(device, "my cousin Theo moved to Lisbon last month");
    const before = new Date(Date.now());
    const month = new Date(Date.UTC(before.getUTCFullYear(), before.getUTCMonth() - 1, 1));
    const named = month.toLocaleString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
    expect(mine(await notes(device))).toContain(`Mira's cousin Theo moved to Lisbon last month (${named}).`);
    expect(failedSteps(device, sent)).toEqual([]);
  });

  it("a span fact the turn's own note add writes, with intake keeping nothing, is kept on the first attempt with the month beside it", async () => {
    const { device } = await setUp("Mira");
    planningNoKeep.add("my cousin Theo moved to Lisbon last month");
    const sent = device.arrivals.length;
    const conversation = scriptedModel([{ commands: ['sylo note add --text "{user}\'s cousin Theo moved to Lisbon last month."'] }, { text: ["Ok."] }]);
    await say(device, "my cousin Theo moved to Lisbon last month", conversation);
    const before = new Date(Date.now());
    const month = new Date(Date.UTC(before.getUTCFullYear(), before.getUTCMonth() - 1, 1));
    const named = month.toLocaleString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
    expect(mine(await notes(device)).filter((row) => /Theo/u.test(row))).toEqual([`Mira's cousin Theo moved to Lisbon last month (${named}).`]);
    expect(JSON.stringify(conversation.calls)).not.toContain("gives a day only");
    expect(failedSteps(device, sent)).toEqual([]);
  });

  it("with no profile at all, a name said in chat is kept as the person's, every note reads it, and a later name on a device reads in the same rows", async () => {
    const { device } = await setUp(undefined, { noProfile: true });
    await say(device, "My name is Mira");
    await say(device, "My gym locker is A4");
    expect(mine(await notes(device))).toContain("Mira's gym locker is A4");
    device.send({ type: "profile", name: "Juno", character: "hedgehog", personName: "Mira K" });
    await vi.waitFor(() => expect(profileName(device)).toBe("Mira K"), { timeout: WAIT_MS });
    expect(mine(await notes(device, "sylo note list --limit 50"))).toContain("Mira K's gym locker is A4");
    expect(frames(device)).not.toContain("{user}");
  });

  it("a repeat of a corrected value's old words is not answered as held by the note's new value", async () => {
    const { device } = await setUp("Mira", { minor: SOURCES_MINOR });
    await say(device, "My gym locker is A4");
    await say(device, "My locker is now B12");
    expect(mine(await notes(device)).filter((row) => /locker/iu.test(row))).toEqual(["Mira's gym locker is B12"]);
    // a correction said in chat is the person's own word now, and its row says so with the day
    expect(
      (await notes(device, "sylo note list", true)).some((row) =>
        /^#\d+ \(they corrected this on \d{1,2} [A-Z][a-z]{2}(?: \d{4})?\) Mira's gym locker is B12$/u.test(row),
      ),
    ).toBe(true);
    const again = await say(device, "My gym locker is A4");
    expect(again.join(" ")).not.toMatch(/I already have that/u);
    // Back to the first value is still the one note, edited in place: never a second locker row beside it.
    expect(mine(await notes(device)).filter((row) => /locker/iu.test(row))).toEqual(["Mira's gym locker is A4"]);
  });

  it("an elliptical correction and the one back again change the one locker note in place, citing the message that changed it, with no task and no edit command", async () => {
    const { device } = await setUp("Mira", { minor: SOURCES_MINOR });
    const sent = device.arrivals.length;
    const locker = async (words: string, value: string): Promise<void> => {
      await say(device, words);
      expect(mine(await notes(device)).filter((row) => /locker/iu.test(row))).toEqual([`Mira's locker is ${value}`]);
    };
    await locker("my locker is A4", "A4");
    await locker("actually it's B12", "B12");
    await locker("no, back to A4", "A4");
    const told = device.arrivals.flatMap(({ frame }) => (frame.type === "note" && /locker/u.test(frame.text ?? "") ? [frame] : []));
    expect(new Set(told.map((frame) => frame.note)).size).toBe(1);
    expect(told.at(-1)?.version).toBe(3);
    // The quote is the clause the fact rests on, not the whole message; the source still cites that message.
    expect(JSON.stringify(told.at(-1)?.sources?.at(-1))).toContain("back to A4");
    expect(frames(device)).not.toMatch(/"type":"task"|note edit|didn't work/u);
    expect(failedSteps(device, sent)).toEqual([]);
    // The lab catalogue has no `note edit`: the writer is the one place a note's words change.
    const help = readingModel((results, call) => (call === 1 ? { commands: ["sylo help note"] } : { text: [results.at(-1) ?? ""] }));
    model.streamFn = splitModel(help, help);
    const before = device.arrivals.length;
    device.send({ type: "send", clientMessageId: crypto.randomUUID(), text: "How do notes work?" });
    await vi.waitFor(() => expect(device.arrivals.slice(before).some(({ frame }) => frame.type === "message" && frame.from === "sylo")).toBe(true), {
      timeout: WAIT_MS,
    });
    await idle(device);
    const said = device.arrivals.slice(before).flatMap(({ frame }) => (frame.type === "message" && frame.from === "sylo" ? [frame.text] : []));
    expect(said.join("\n")).toMatch(/note add/u);
    expect(said.join("\n")).not.toMatch(/note edit/u);
  });

  it("a card number in their words always gets code's Wallet line, whichever tool the model took, and no note holds the digits", async () => {
    const { device } = await setUp("Mira");
    const [reply = ""] = await say(device, "my card number is 4111 1111 1111 1111, remember it", scriptedModel([], { text: ["Added it to your Vault."] }));
    expect(reply).toMatch(/Wallet/u);
    expect(reply).not.toMatch(/\bVault\b|4111/u);
    expect(mine(await notes(device)).join(" ")).not.toMatch(/4111/u);
  });

  // The payment processors' public test number: no one's card.
  it.each([
    ["lab", {}],
    ["the default mode", { defaultMode: true as const }],
  ])(
    "a card number typed in chat reaches no model in %s: every call reads the mark, and the message stored and synced keeps what they typed",
    async (mode, options) => {
      const { device, person } = await setUp("Mira", options);
      // The card with its expiry and code on one line, then written with dots, then a group to a line.
      const typed = "my card number is 4242 4242 4242 4242 12/27 123, remember it";
      const dotted = "my card number is 4242.4242.4242.4242, remember it";
      const lines = "My card number is 4242\n4242\n4242\n4242, remember it";
      /** Every request any model was sent: the turn's and the intake's (system prompt, messages, tools) and the support model's. */
      const requests: string[] = [];
      const real = intake();
      const conversation = scriptedModel([], { text: ["Saved it."] });
      const watched: StreamFn = (modelArg, context, streamOptions) => {
        requests.push(JSON.stringify(context));
        return isIntakeCall(context.messages) ? real(modelArg, context, streamOptions) : conversation.streamFn(modelArg, context, streamOptions);
      };
      model.pages = async (request) => {
        requests.push(JSON.stringify(request));
        return { costUsd: 0 };
      };
      const replies: string[] = [];
      // The second message's turn replays the first as history.
      for (const text of [typed, dotted, lines, "thanks"]) {
        model.streamFn = watched;
        const sent = device.arrivals.length;
        device.send({ type: "send", clientMessageId: crypto.randomUUID(), text });
        await vi.waitFor(() => expect(device.arrivals.slice(sent).some(({ frame }) => frame.type === "message" && frame.from === "sylo")).toBe(true), {
          timeout: WAIT_MS,
        });
        await idle(device);
        replies.push(...device.arrivals.slice(sent).flatMap(({ frame }) => (frame.type === "message" && frame.from === "sylo" ? [frame.text] : [])));
      }
      expect(requests.length).toBeGreaterThanOrEqual(2);
      expect(requests.some((request) => request.includes("my card number is [card number], remember it"))).toBe(true);
      // The digits are looked for outside the messages' own clock stamps: "timestamp":1795684242470 holds 4242 by the hour it was written, and failed dev's gate once (2026-11-26).
      expect(requests.join("\n").replaceAll(/"timestamp":\d+/gu, "")).not.toMatch(/4242|12\/27/u);
      // The device that sent it is told the message as typed, and so is a device that syncs later: the store keeps the person's own words.
      const told = (shown: readonly { readonly type: string }[]): string[] =>
        shown.flatMap((frame) => {
          const message = frame as { readonly type: string; readonly from?: string; readonly text?: string };
          return message.type === "message" && message.from === "person" && message.text !== undefined ? [message.text] : [];
        });
      expect(told(device.arrivals.map(({ frame }) => frame))).toEqual([typed, dotted, lines, "thanks"]);
      const later = await connect(person.name, modes);
      expect(told(await later.open(0, PROTOCOL_MINOR))).toEqual([typed, dotted, lines, "thanks"]);
      later.close();
      // Nothing your Sylo said holds the digits, and no note does.
      expect(replies.join(" ")).not.toMatch(/4242/u);
      if (mode === "lab") {
        // Code still knows a card number was typed, from the mark: the Wallet line stands in for the model's claim.
        expect(replies[0]).toMatch(/Wallet/u);
        expect(replies[0]).not.toMatch(/Saved it/u);
      }
      expect((await notes(device)).join(" ")).not.toMatch(/4242|card number/u);
    },
  );

  it("the Wallet line is lab's: in the default mode a number in their words (a passport) leaves the model's own reply as it is", async () => {
    const { device } = await setUp("Mira", { defaultMode: true });
    const reply = await say(device, "my passport is X1234567, keep it", scriptedModel([], { text: ["Kept it."] }));
    expect(reply).toEqual(["Kept it."]);
  });

  describe("the floor under the plan's keep", () => {
    const _board = (words: string, ack: string): string =>
      JSON.stringify({ ack, items: [{ words, wants: "know", route: "answer", looks: false, to: "board" }] });

    it("a plan that kept it is one call", async () => {
      const { device } = await setUp("Mira");
      await say(device, "PLC means Parallel City btw");
      expect(intakeCalls).toEqual(["PLC means Parallel City btw"]);
      expect(mine(await notes(device)).filter((row) => /PLC/u.test(row))).toHaveLength(1);
    });

    it("chit-chat is one call and no note", async () => {
      const { device } = await setUp("Mira");
      await say(device, "I'm tired");
      expect(intakeCalls).toEqual(["I'm tired"]);
      expect(mine(await notes(device))).toEqual([]);
    });
  });

  it("a repeat of a fact is one note that cites both messages, and the same message kept twice cites once", async () => {
    const { device } = await setUp("Mira", { minor: SOURCES_MINOR });
    await say(device, "PLC means Parallel City btw");
    await say(device, "Just so you know, PLC is Parallel City");
    expect(mine(await notes(device)).filter((row) => /PLC/u.test(row))).toEqual(["PLC stands for Parallel City."]);
    const told = device.arrivals.flatMap(({ frame }) => (frame.type === "note" && /PLC/u.test(frame.text ?? "") ? [frame] : []));
    expect(told.at(-1)?.sources?.length).toBe(2);
  });

  it("words two notes each hold a part of are no repeat of either: said again, the turn answers them", async () => {
    const { device } = await setUp("Mira", { minor: SOURCES_MINOR });
    const said = "My lease ends Jan 31 and I haven't started looking for a place yet";
    await say(device, said);
    expect(mine(await notes(device)).filter((row) => /lease|looking/u.test(row))).toHaveLength(2);
    const again = await say(device, said, scriptedModel([], { text: ["That's about two months: give notice this week."] }));
    expect(again.join("\n")).not.toMatch(/I already have that/u);
    expect(again.join("\n")).toContain("give notice this week");
    expect(mine(await notes(device)).filter((row) => /lease|looking/u.test(row))).toHaveLength(2);
  });

  it("a changed value corrects the one note that names the thing with a place, and the fact line the model writes leaves the words that ask for a note out", async () => {
    const { device } = await setUp("Mira");
    await say(device, "My locker at the pool is A1");
    await say(device, "My locker is now B2");
    expect(mine(await notes(device)).filter((row) => /locker/iu.test(row))).toEqual(["Mira's locker at the pool is B2"]);
    await say(device, "Make a note: the pool closes at nine");
    expect(mine(await notes(device))).toContain("The pool closes at nine");
  });

  it("a note corrected in the app is told to the next turn as what it now says, so the chat's older words don't win", { timeout: FLOW_MS }, async () => {
    // Breaks if a correction made on the person's device reaches no later turn as such (the bench's md-edit-correct-same-chat: "Dr Halloran, that's what you told me").
    const { device } = await setUp("Mira", { minor: SOURCES_MINOR });
    await say(device, "my dentist is Dr Halloran on Fenwick Street");
    const kept = device.arrivals.flatMap(({ frame }) => (frame.type === "note" && /Halloran/u.test(frame.text ?? "") ? [frame] : [])).at(-1);
    const store = device.arrivals.flatMap(({ frame }) => (frame.type === "notes" ? [frame.store] : []))[0];
    expect(kept).toBeDefined();
    expect(store).toBeDefined();
    const sent = device.arrivals.length;
    device.send({
      type: "note_edit",
      opId: "op-fix",
      store: store ?? "",
      note: kept?.note ?? 0,
      version: kept?.version ?? 0,
      text: "My dentist is Dr Achebe on Mercer Road",
    });
    await vi.waitFor(
      () =>
        expect(device.arrivals.slice(sent).some(({ frame }) => frame.type === "note_result" && frame.opId === "op-fix" && frame.outcome === "done")).toBe(true),
      { timeout: WAIT_MS },
    );
    const next = scriptedModel([], { text: ["Dr Achebe on Mercer Road."] });
    await say(device, "what's my dentist's name and where are they?", next);
    const asked = JSON.stringify(next.calls);
    expect(asked).toContain("corrected a note in the app");
    expect(asked).toMatch(/corrected a note in the app[^\]]*My dentist is Dr Achebe on Mercer Road/u);
    // Told once: the turn after reads it only as that turn's own record, not as news again.
    const after = scriptedModel([], { text: ["Anytime."] });
    await say(device, "thanks", after);
    expect(JSON.stringify(after.calls[0]?.messages.at(-1))).not.toContain("corrected a note in the app");
  });

  it("a correction is not told while the note is under a subject the person leaves out", { timeout: FLOW_MS }, async () => {
    // Breaks if the correction's line checks only the note's new words against what the person leaves out, not its subjects, topic, key and value.
    const { device } = await setUp("Mira", { minor: SOURCES_MINOR });
    const sent = device.arrivals.length;
    device.send({ type: "note_add", opId: "op-add", text: "My ex moved to Berlin", about: [{ name: "Tomasz", kind: "person" }] });
    await vi.waitFor(() => expect(device.arrivals.slice(sent).some(({ frame }) => frame.type === "note_result" && frame.opId === "op-add")).toBe(true), {
      timeout: WAIT_MS,
    });
    const kept = device.arrivals.flatMap(({ frame }) => (frame.type === "note" && /Berlin/u.test(frame.text ?? "") ? [frame] : [])).at(-1);
    const store = device.arrivals.flatMap(({ frame }) => (frame.type === "notes" ? [frame.store] : []))[0] ?? "";
    const version = device.arrivals.flatMap(({ frame }) => (frame.type === "keeping" ? [frame.version] : [])).at(-1) ?? 0;
    const setAt = device.arrivals.length;
    device.send({ type: "keeping_set", opId: "op-keep", keeping: { remember: true, say: true, leaveOut: ["tomasz"] }, version, store });
    await vi.waitFor(
      () =>
        expect(
          device.arrivals.slice(setAt).flatMap(({ frame }) => (frame.type === "keeping_result" && frame.opId === "op-keep" ? [frame.outcome] : [])),
        ).toEqual(["done"]),
      { timeout: WAIT_MS },
    );
    const editAt = device.arrivals.length;
    device.send({ type: "note_edit", opId: "op-fix", store, note: kept?.note ?? 0, version: kept?.version ?? 0, text: "My ex moved to Lisbon" });
    await vi.waitFor(() => expect(device.arrivals.slice(editAt).some(({ frame }) => frame.type === "note_result" && frame.opId === "op-fix")).toBe(true), {
      timeout: WAIT_MS,
    });
    const next = scriptedModel([], { text: ["Ok."] });
    await say(device, "what's my dentist's name and where are they?", next);
    expect(next.calls.length).toBeGreaterThan(0);
    expect(JSON.stringify(next.calls)).not.toContain("Lisbon");
  });

  it("a correction is not told while the note holds a value the person took out of Personal Info", { timeout: FLOW_MS }, async () => {
    // Breaks if the correction's line skips the removed-value marks recall and the other readers apply (`withoutRemoved`): the number would reach the turn as current.
    const { device } = await setUp("Mira", { minor: DETAILS_MINOR });
    const addAt = device.arrivals.length;
    device.send({ type: "note_add", opId: "op-add", text: "Known Traveler Number for trips is 98765432" });
    await vi.waitFor(() => expect(device.arrivals.slice(addAt).some(({ frame }) => frame.type === "note_result" && frame.opId === "op-add")).toBe(true), {
      timeout: WAIT_MS,
    });
    const kept = device.arrivals.flatMap(({ frame }) => (frame.type === "note" && /Traveler/u.test(frame.text ?? "") ? [frame] : [])).at(-1);
    const store = device.arrivals.flatMap(({ frame }) => (frame.type === "notes" ? [frame.store] : []))[0] ?? "";
    expect(kept?.sensitive).toBeUndefined();
    device.send({ type: "detail_op", opId: "put-number", op: "put", detail: { type: "other", value: "98765432", label: "Known Traveler Number" } });
    await device.until((frame) => frame.type === "details" && frame.opId === "put-number", WAIT_MS);
    const listed = device.arrivals.flatMap(({ frame }) => (frame.type === "details" && frame.opId === "put-number" ? frame.details : []));
    const number = listed.find((detail) => detail.value === "98765432")?.id;
    expect(number).toBeDefined();
    device.send({ type: "detail_op", opId: "take-number", op: "remove", id: number ?? "" });
    await device.until((frame) => frame.type === "details" && frame.opId === "take-number", WAIT_MS);
    const editAt = device.arrivals.length;
    device.send({
      type: "note_edit",
      opId: "op-fix",
      store,
      note: kept?.note ?? 0,
      version: kept?.version ?? 0,
      text: "Known Traveller Number for trips is 98765432",
    });
    await vi.waitFor(
      () =>
        expect(device.arrivals.slice(editAt).some(({ frame }) => frame.type === "note_result" && frame.opId === "op-fix" && frame.outcome === "done")).toBe(
          true,
        ),
      { timeout: WAIT_MS },
    );
    const next = scriptedModel([], { text: ["Ok."] });
    await say(device, "what's my dentist's name and where are they?", next);
    expect(next.calls.length).toBeGreaterThan(0);
    expect(JSON.stringify(next.calls)).not.toContain("98765432");
  });

  it("a correction is told as Lately would show it: not a condition the floor calls sensitive though the person unmarked it, nor a link", {
    timeout: FLOW_MS,
  }, async () => {
    // Breaks if the correction's line skips Lately's check (the sensitive floor whatever the mark, an order, a lead): it would put in front of the turn what no other reader does.
    const { device } = await setUp("Mira", { minor: SOURCES_MINOR });
    const store = device.arrivals.flatMap(({ frame }) => (frame.type === "notes" ? [frame.store] : []))[0] ?? "";
    const added = async (opId: string, text: string): Promise<{ note: number; version: number }> => {
      const at = device.arrivals.length;
      device.send({ type: "note_add", opId, text });
      await vi.waitFor(() => expect(device.arrivals.slice(at).some(({ frame }) => frame.type === "note_result" && frame.opId === opId)).toBe(true), {
        timeout: WAIT_MS,
      });
      const kept = device.arrivals.flatMap(({ frame }) => (frame.type === "note" && frame.text === text ? [frame] : [])).at(-1);
      return { note: kept?.note ?? 0, version: kept?.version ?? 0 };
    };
    const edited = async (opId: string, held: { note: number; version: number }, change: { text: string; sensitive?: boolean }): Promise<void> => {
      const at = device.arrivals.length;
      device.send({ type: "note_edit", opId, store, note: held.note, version: held.version, ...change });
      await vi.waitFor(
        () => expect(device.arrivals.slice(at).some(({ frame }) => frame.type === "note_result" && frame.opId === opId && frame.outcome === "done")).toBe(true),
        { timeout: WAIT_MS },
      );
    };
    await edited("op-doctor", await added("op-a", "My doctor is Dr Halloran"), {
      text: "My psychiatrist Dr Achebe treats my bipolar disorder with lithium",
      sensitive: false,
    });
    await edited("op-page", await added("op-b", "My booking page is https://cal.example.com/mira-old"), {
      text: "My booking page is https://cal.example.com/mira-new",
    });
    const next = scriptedModel([], { text: ["Ok."] });
    await say(device, "what's my dentist's name and where are they?", next);
    expect(next.calls.length).toBeGreaterThan(0);
    const asked = JSON.stringify(next.calls);
    expect(asked).not.toContain("lithium");
    // The general memory quotes a note of the person's own with its link ("They said: …"), as it did before the correction: no correction line may carry it.
    expect(asked).not.toMatch(/corrected a note in the app[^\]]*mira-new/u);
  });

  it("a correction told to a turn leaves the chat's later turns once the note is removed", { timeout: FLOW_MS }, async () => {
    // Breaks if the correction's line is replayed with its turn without the note it told: a later turn of that chat would still carry a removed note as current.
    // A guard more than a regression test now: a corrected note the line may tell is one Lately's check passes, and Lately quotes every note it would
    // show with the turn (`latelyNotes`, past its line budget too), so its removal withdraws the replay even without the line's own quote. The line's
    // quote covers a correction told after Lately's three days for a changed fact; this test cannot move the clock.
    const { device } = await setUp("Mira", { minor: SOURCES_MINOR });
    const addAt = device.arrivals.length;
    device.send({ type: "note_add", opId: "op-add", text: "Dentist is Dr Halloran on Fenwick Street" });
    await vi.waitFor(() => expect(device.arrivals.slice(addAt).some(({ frame }) => frame.type === "note_result" && frame.opId === "op-add")).toBe(true), {
      timeout: WAIT_MS,
    });
    const kept = device.arrivals.flatMap(({ frame }) => (frame.type === "note" && /Halloran/u.test(frame.text ?? "") ? [frame] : [])).at(-1);
    const store = device.arrivals.flatMap(({ frame }) => (frame.type === "notes" ? [frame.store] : []))[0] ?? "";
    const editAt = device.arrivals.length;
    device.send({ type: "note_edit", opId: "op-fix", store, note: kept?.note ?? 0, version: kept?.version ?? 0, text: "Dentist is Dr Achebe on Mercer Road" });
    await vi.waitFor(() => expect(device.arrivals.slice(editAt).some(({ frame }) => frame.type === "note_result" && frame.opId === "op-fix")).toBe(true), {
      timeout: WAIT_MS,
    });
    const inSide = async (words: string, conversation: ScriptedModel): Promise<void> => {
      const real = intake();
      model.streamFn = (modelArg, context, options) =>
        isIntakeCall(context.messages) ? real(modelArg, context, options) : conversation.streamFn(modelArg, context, options);
      const before = device.arrivals.length;
      device.send({ type: "send", clientMessageId: crypto.randomUUID(), text: words, thread: "side-probe" });
      await vi.waitFor(() => expect(device.arrivals.slice(before).some(({ frame }) => frame.type === "message" && frame.from === "sylo")).toBe(true), {
        timeout: WAIT_MS,
      });
      await idle(device);
    };
    const first = scriptedModel([], { text: ["Ok."] });
    await inSide("thanks", first);
    expect(JSON.stringify(first.calls)).toContain("Achebe");
    const edited = device.arrivals.flatMap(({ frame }) => (frame.type === "note" && /Achebe/u.test(frame.text ?? "") ? [frame] : [])).at(-1);
    const goneAt = device.arrivals.length;
    device.send({ type: "notes_remove", opId: "op-gone", store, notes: [{ note: edited?.note ?? 0, version: edited?.version ?? 0 }] });
    await vi.waitFor(
      () =>
        expect(device.arrivals.slice(goneAt).some(({ frame }) => frame.type === "note_result" && frame.opId === "op-gone" && frame.outcome === "done")).toBe(
          true,
        ),
      { timeout: WAIT_MS },
    );
    const later = scriptedModel([], { text: ["Anytime."] });
    await inSide("thanks", later);
    expect(later.calls.length).toBeGreaterThan(0);
    expect(JSON.stringify(later.calls)).not.toContain("Achebe");
  });

  it("a correction is not told once the note is removed before the next turn", { timeout: FLOW_MS }, async () => {
    // Breaks if the correction's line outlives the note: a deleted note's words would reach the next turn, in any chat, as current.
    const { device } = await setUp("Mira", { minor: SOURCES_MINOR });
    await say(device, "my dentist is Dr Halloran on Fenwick Street");
    const kept = device.arrivals.flatMap(({ frame }) => (frame.type === "note" && /Halloran/u.test(frame.text ?? "") ? [frame] : [])).at(-1);
    const store = device.arrivals.flatMap(({ frame }) => (frame.type === "notes" ? [frame.store] : []))[0] ?? "";
    const editAt = device.arrivals.length;
    device.send({
      type: "note_edit",
      opId: "op-fix",
      store,
      note: kept?.note ?? 0,
      version: kept?.version ?? 0,
      text: "My dentist is Dr Achebe on Mercer Road",
    });
    await vi.waitFor(() => expect(device.arrivals.slice(editAt).some(({ frame }) => frame.type === "note_result" && frame.opId === "op-fix")).toBe(true), {
      timeout: WAIT_MS,
    });
    const edited = device.arrivals.flatMap(({ frame }) => (frame.type === "note" && /Achebe/u.test(frame.text ?? "") ? [frame] : [])).at(-1);
    const goneAt = device.arrivals.length;
    device.send({ type: "notes_remove", opId: "op-gone", store, notes: [{ note: edited?.note ?? 0, version: edited?.version ?? 0 }] });
    await vi.waitFor(
      () =>
        expect(device.arrivals.slice(goneAt).some(({ frame }) => frame.type === "note_result" && frame.opId === "op-gone" && frame.outcome === "done")).toBe(
          true,
        ),
      { timeout: WAIT_MS },
    );
    const next = scriptedModel([], { text: ["Not that I know of."] });
    const real = intake();
    model.streamFn = (modelArg, context, options) =>
      isIntakeCall(context.messages) ? real(modelArg, context, options) : next.streamFn(modelArg, context, options);
    const before = device.arrivals.length;
    device.send({ type: "send", clientMessageId: crypto.randomUUID(), text: "what's my dentist's name and where are they?", thread: "side-new" });
    await vi.waitFor(() => expect(device.arrivals.slice(before).some(({ frame }) => frame.type === "message" && frame.from === "sylo")).toBe(true), {
      timeout: WAIT_MS,
    });
    await idle(device);
    expect(next.calls.length).toBeGreaterThan(0);
    expect(JSON.stringify(next.calls)).not.toContain("Achebe");
  });

  it("a note removed in the app tells no later turn its words, in a new chat", { timeout: FLOW_MS }, async () => {
    // Breaks if a device removal is told to the next turn with the removed words (they would reach a chat that never had them).
    const { device } = await setUp("Mira", { minor: SOURCES_MINOR });
    await say(device, "my dentist is Dr Halloran on Fenwick Street");
    const kept = device.arrivals.flatMap(({ frame }) => (frame.type === "note" && /Halloran/u.test(frame.text ?? "") ? [frame] : [])).at(-1);
    const sent = device.arrivals.length;
    const store = device.arrivals.flatMap(({ frame }) => (frame.type === "notes" ? [frame.store] : []))[0] ?? "";
    device.send({ type: "notes_remove", opId: "op-gone", store, notes: [{ note: kept?.note ?? 0, version: kept?.version ?? 0 }] });
    await vi.waitFor(
      () =>
        expect(device.arrivals.slice(sent).some(({ frame }) => frame.type === "note_result" && frame.opId === "op-gone" && frame.outcome === "done")).toBe(
          true,
        ),
      { timeout: WAIT_MS },
    );
    const next = scriptedModel([], { text: ["Not that I know of."] });
    const real = intake();
    model.streamFn = (modelArg, context, options) =>
      isIntakeCall(context.messages) ? real(modelArg, context, options) : next.streamFn(modelArg, context, options);
    const before = device.arrivals.length;
    device.send({ type: "send", clientMessageId: crypto.randomUUID(), text: "what's my dentist's name and where are they?", thread: "side-new" });
    await vi.waitFor(() => expect(device.arrivals.slice(before).some(({ frame }) => frame.type === "message" && frame.from === "sylo")).toBe(true), {
      timeout: WAIT_MS,
    });
    await idle(device);
    expect(next.calls.length).toBeGreaterThan(0);
    expect(JSON.stringify(next.calls)).not.toContain("Halloran");
  });

  it("a note removed in the app takes the message it was said in out of the same chat's later turns", { timeout: FLOW_MS }, async () => {
    // Breaks if a turn's history replays the person's own message after the note it kept is gone: the chat itself would say it back.
    const { device } = await setUp("Mira", { minor: SOURCES_MINOR });
    await say(device, "my dentist is Dr Halloran on Fenwick Street");
    const kept = device.arrivals.flatMap(({ frame }) => (frame.type === "note" && /Halloran/u.test(frame.text ?? "") ? [frame] : [])).at(-1);
    expect(kept).toBeDefined();
    // A turn in between: what it kept for replay after its own message (the board of asks among it) was made while the words still stood.
    await say(device, "and what's a good time to book a cleaning?");
    const sent = device.arrivals.length;
    const store = device.arrivals.flatMap(({ frame }) => (frame.type === "notes" ? [frame.store] : []))[0] ?? "";
    device.send({ type: "notes_remove", opId: "op-gone", store, notes: [{ note: kept?.note ?? 0, version: kept?.version ?? 0 }] });
    await vi.waitFor(
      () =>
        expect(device.arrivals.slice(sent).some(({ frame }) => frame.type === "note_result" && frame.opId === "op-gone" && frame.outcome === "done")).toBe(
          true,
        ),
      { timeout: WAIT_MS },
    );
    const next = scriptedModel([], { text: ["Not that I know of."] });
    await say(device, "what's my dentist's name and where are they?", next);
    expect(next.calls.length).toBeGreaterThan(0);
    expect(JSON.stringify(next.calls)).not.toContain("Halloran");
    expect(JSON.stringify(next.calls)).toContain(UNSAID_LINE);
  });
});

describe("a new fact about the person brings their own page within minutes (lab, the batch mode)", { timeout: FLOW_MS }, () => {
  /** The early mark and the articles due, as the object holds them, after a held-for-the-night person's turn keeps `ask`. */
  async function keep(personName: string | undefined, ask: string) {
    model.pages = async () => ({ costUsd: 0 });
    const { device, person } = await setUp(personName);
    const stub = syloStub(modes, person.name);
    await runInDurableObject(stub, (instance, state) => {
      (instance as unknown as { env: { MEPEDIA_WRITER?: string } }).env.MEPEDIA_WRITER = "2";
      // A pass has written the person's page (it is no longer only the seed), so a change to it waits for the night unless the early pass takes it.
      state.storage.kv.put("articles.hadPages", true);
      state.storage.kv.delete("articles.seeded");
    });
    const before = Date.now();
    await say(device, ask);
    const held = await runInDurableObject(stub, (_instance, state) => ({
      early: state.storage.kv.get("articles.you.early"),
      due: (state.storage.kv.get("articles.due") as { at?: number } | undefined)?.at,
    }));
    return { before, ...held };
  }

  it("with no name held, a fact kept as the person's own words fires the early pass: due within the quiet window, not at the night", async () => {
    const { before, early, due } = await keep(undefined, "I play cello on weekends");
    expect(early).toBe(true);
    expect(due).toBeLessThanOrEqual(Date.now() + ARTICLE_QUIET_MS);
    expect(due).toBeGreaterThan(before);
  });

  it("a fact code's own act keeps for the person's ask fires it too", async () => {
    const { early, due } = await keep(undefined, "Remember that I play cello on weekends");
    expect(early).toBe(true);
    expect(due).toBeLessThanOrEqual(Date.now() + ARTICLE_QUIET_MS);
  });

  it("a fact about someone else alone sets no early mark", async () => {
    const { early } = await keep(undefined, "Ana lives in Porto");
    expect(early).toBeUndefined();
  });
});
