// A note the person asks for is kept, a refused write says refused, and "make it ordinary" in their words takes the mark off, end to
// end in workerd with a scripted model. The object is `ModesSylo` (vitest.main.ts), as offers-flow.test.ts.
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { commandResults, isIntakeCall, readingModel, type Scripted, type ScriptedModel, scriptedModel, textOf } from "@sylo/loop/testing";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import { afterEach, describe, expect, it, vi } from "vitest";
import syloSource from "./sylo.ts?raw";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

const tomorrow = (): string => new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));
// Each `say` is one message, and nothing here batches: its batch closes as it lands, not after the inbox's quiet of wall-clock time, which was most of every flow's time.
vi.mock("@sylo/loop/inbox", async (original) => {
  const inbox = await original<typeof import("@sylo/loop/inbox")>();
  return { ...inbox, DEFAULT_INBOX: { ...inbox.DEFAULT_INBOX, quietMs: 0 } };
});

const keyRelease = (env as unknown as { readonly KEYRELEASE: Fetcher }).KEYRELEASE;
const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };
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
const repliesOf = (device: Device): string[] => device.arrivals.flatMap(({ frame }) => (frame.type === "message" && frame.from === "sylo" ? [frame.text] : []));

type World = Awaited<ReturnType<typeof setUp>>;
type Replies = readonly Scripted[] | ((results: readonly string[], call: number) => Scripted);

/** One message of the person's, a turn answering it with `replies` (a script, or a model that reads its results), and the wait until the object is idle again. */
async function say(world: World, text: string, replies: Replies, intake = answering(), modelRuns = true) {
  const { device } = world;
  const conversation = typeof replies === "function" ? readingModel(replies) : scriptedModel([...replies]);
  model.streamFn = (modelArg, context, options) => (isIntakeCall(context.messages) ? intake : conversation).streamFn(modelArg, context, options);
  const before = device.arrivals.length;
  const repliesBefore = repliesOf(device).length;
  device.send({ type: "send", clientMessageId: crypto.randomUUID(), text });
  // a code turn never runs the model: its end is code's reply arriving, not a model call
  await vi.waitFor(() => (modelRuns ? expect(conversation.calls.length).toBeGreaterThan(0) : expect(repliesOf(device).length).toBeGreaterThan(repliesBefore)), {
    timeout: WAIT_MS,
  });
  await idle(device);
  await vi.waitFor(() => expect(device.arrivals.length).toBeGreaterThan(before), { timeout: WAIT_MS });
  return conversation;
}

/** The notes the person's Facts screen lists, newest first, as `[id, words, sensitive]`: what the device reads of the store, asked as it asks. */
async function kept(world: World): Promise<(readonly [number, string, boolean])[]> {
  const requestId = crypto.randomUUID();
  world.device.send({ type: "notes_list", requestId });
  const { frame: page } = await world.device.until((frame) => frame.type === "notes_page" && frame.requestId === requestId, WAIT_MS);
  return page.type === "notes_page" ? page.notes.map((each) => [each.note, each.text, each.sensitive === true] as const) : [];
}

/** What the commands of the turn's last model call had answered, as the model read them (the person's own words are in the transcript too, which is no evidence of a result). */
const readOf = (conversation: ScriptedModel): string =>
  (conversation.calls.at(-1)?.messages ?? [])
    .filter((message) => message.role === "toolResult")
    .map(textOf)
    .join("\n");

const checkOf = (list: string | undefined, id: number): string | undefined =>
  (list ?? "").match(new RegExp(`^(?:#${id}|\\(id ${id}\\)), check ([0-9a-f]{4}),`, "mu"))?.[1];

// The day the writer accepts beside "tomorrow" is the one on the clock, so the fixtures write that day.
const TOMORROW = new Date(Date.now() + 86_400_000)
  .toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" })
  .replace(",", "");
const DENTIST = `Dentist checkup tomorrow, ${TOMORROW} at 3 pm, routine cleaning`;
const SAM = `Call Sam tomorrow, ${TOMORROW} at 9 am`;
// What the model writes for each: the third person, with {user} for the person. The stored note reads with the name held now.
const SAM_FACT = `{user} will call Sam tomorrow, ${TOMORROW} at 9 am`;
const SAM_READ = `The person will call Sam tomorrow, ${TOMORROW} at 9 am`;
const PLUMBER = `The plumber comes tomorrow, ${TOMORROW} at 10 am`;
const note = (text: string, flags = ""): string => `sylo note add --text '${text.replaceAll("'", "'\\''")}'${flags === "" ? "" : ` ${flags}`}`;

describe("a note the person asks for is kept (lab, D-4)", { timeout: FLOW_MS }, () => {
  it("P2-a/b (N reproduced): three note asks in a row, each beside a sensitive dentist note that shares a date and a word, each saved, each named by number, no correction after", async () => {
    const world = await setUp("lab");
    const logged = vi.spyOn(console, "log");
    await say(world, `Make a note: ${DENTIST}`, [{ commands: [note(DENTIST, "--topic Health")] }, { text: ["Saved the dentist checkup."] }]);
    const sam = await say(world, "Make a note: call Sam tomorrow at 9", [{ commands: [note(SAM_FACT)] }, { text: ["Saved: call Sam at 9."] }]);
    const plumber = await say(world, "Note: the plumber comes tomorrow at 10 am", [{ commands: [note(PLUMBER)] }, { text: ["Saved: the plumber at 10."] }]);
    expect((await kept(world)).map(([, words]) => words).toSorted()).toEqual([DENTIST, PLUMBER, SAM_READ].toSorted());
    // each ask has its own change, recorded as the person's; none was refused or replaced
    expect(eventsOf(logged, "own.change").filter((event) => event.kind === "note" && event.recorded === true)).toHaveLength(3);
    expect(eventsOf(logged, "turn.outcome")).toEqual([]);
    // a note the model keeps through its own `note add` adds no receipt line under the reply, which would quote its row number
    expect(repliesOf(world.device).filter((text) => text.length > 0)).toEqual([
      "Saved the dentist checkup.",
      "Saved: call Sam at 9.",
      "Saved: the plumber at 10.",
    ]);
    // what the model read has no note number and never the other note's words (it may be sensitive)
    for (const conversation of [sam, plumber]) {
      const read = readOf(conversation);
      expect(read).not.toMatch(/routine cleaning|#\d+/u);
    }
  });

  it("P2-a (review fix): a message that asks for two notes has both written by code, code's reply names both and the model does not run, and neither is refused not_asked", async () => {
    const world = await setUp("lab");
    const logged = vi.spyOn(console, "log");
    const second = `Call the plumber tomorrow, ${TOMORROW} at 10 am`;
    const plan = [
      {
        words: "Make a note: call Sam tomorrow at 9",
        route: "answer",
        act: { note: "call Sam tomorrow at 9" },
        keep: [{ fact: "{user} will call Sam tomorrow at 9", quote: "call Sam tomorrow at 9" }],
      },
      {
        words: `Make a note: ${second}`,
        route: "answer",
        act: { note: second },
        keep: [{ fact: `{user} will call the plumber tomorrow, ${TOMORROW} at 10 am`, quote: second }],
      },
    ];
    const intake = scriptedModel([], { text: [JSON.stringify({ ack: "", items: plan })] }, { answersIntake: true });
    // both notes are acts code carried, so this is a code turn: the model does not run and the reply is code's receipts
    const turn = await say(world, `Make a note: call Sam tomorrow at 9. Make a note: ${second}`, [{ text: ["Saved both notes."] }], intake, false);
    expect(turn.calls).toEqual([]);
    // code writes the day a relative word means after the words ("tomorrow at 9 (17 Nov 2026)"), so the clock is not pinned here
    const words = (await kept(world)).map(([, each]) => each).toSorted();
    expect(words).toHaveLength(2);
    expect(words[1]).toBe(`The person will call the plumber tomorrow, ${TOMORROW} at 10 am`);
    expect(words[0]).toMatch(/^The person will call Sam tomorrow at 9 \(\d{1,2} [A-Z][a-z]{2} \d{4}\)$/u);
    expect(eventsOf(logged, "own.act").filter((event) => event.kind === "note" && event.outcome === "ran")).toHaveLength(2);
    expect(eventsOf(logged, "command.ran").filter((event) => event.code === "not_asked")).toEqual([]);
    const reply = repliesOf(world.device).at(-1) ?? "";
    expect(reply.match(/Saved\./gu)).toHaveLength(2);
    expect(reply).not.toMatch(/not asked|wasn['’]?t|wasn['’]?t saved|isn['’]?t saved/iu);
  });

  it("P2-d/e: with no gates the writer keeps the note the model writes, as written: a time the person did not say and a question's words are kept, and no step fails", async () => {
    const world = await setUp("lab");
    const logged = vi.spyOn(console, "log");
    await say(world, `Make a note: ${DENTIST}`, [{ commands: [note(DENTIST, "--topic Health")] }, { text: ["Saved."] }]);
    // The model's words carry a time the person did not say: lab keeps them as the model wrote them (the default's writer refuses it as `number`).
    const own = await say(world, "I should call Sam on Monday", [{ commands: [note("{user} should call Sam on Monday at 9 am")] }, { text: ["Noted."] }]);
    expect(readOf(own)).toMatch(/^Saved\.$/mu);
    expect((await kept(world)).map(([, words]) => words)).toEqual(["The person should call Sam on Monday at 9 am", DENTIST]);
    // A question's words read as an ask by the default's writer (`request`) are kept too: what to note is the model's to read.
    const ask = await say(world, "Should I water the fern on Fridays?", [{ commands: [note("Water the fern on Fridays")] }, { text: ["Noted."] }]);
    expect(readOf(ask)).toMatch(/^Saved\.$/mu);
    expect(readOf(ask)).not.toMatch(/Not kept/u);
    expect((await kept(world)).map(([, words]) => words)).toContain("Water the fern on Fridays");
    expect(eventsOf(logged, "command.ran").filter((event) => event.name === "note add" && event.code !== undefined)).toEqual([]);
  });

  it("P2-d/e: with no gates a card number is still never kept, and a topic the person left out is still not noted", async () => {
    const world = await setUp("lab");
    const card = await say(world, "my card is 4111 1111 1111 1111", [{ commands: [note("{user}'s card is 4111 1111 1111 1111.")] }, { text: ["Ok."] }]);
    expect(readOf(card)).toMatch(/Not kept: a card number\./u);
    expect(JSON.stringify(await kept(world))).not.toMatch(/4111/u);
    const store = world.device.arrivals.flatMap(({ frame }) => (frame.type === "notes" ? [frame.store] : []))[0] ?? "";
    const version = world.device.arrivals.flatMap(({ frame }) => (frame.type === "keeping" ? [frame.version] : [])).at(-1) ?? 0;
    const setAt = world.device.arrivals.length;
    world.device.send({ type: "keeping_set", opId: "op-keep", keeping: { remember: true, say: true, leaveOut: ["football"] }, version, store });
    await vi.waitFor(
      () =>
        expect(
          world.device.arrivals.slice(setAt).flatMap(({ frame }) => (frame.type === "keeping_result" && frame.opId === "op-keep" ? [frame.outcome] : [])),
        ).toEqual(["done"]),
      { timeout: WAIT_MS },
    );
    const left = await say(world, "I follow football closely", [{ commands: [note("{user} follows football closely.")] }, { text: ["Ok."] }]);
    expect(readOf(left)).toMatch(/Not kept: it is on a topic they asked their Sylo to leave out/u);
    expect(await kept(world)).toEqual([]);
  });

  it("a fact said in one sentence beside a passport number or a code rests on its own words: kept, and plain", async () => {
    const world = await setUp("lab");
    const soju = await say(world, "My passport is X1234567, and I like plum soju", [{ commands: [note("{user} likes plum soju")] }, { text: ["Noted."] }]);
    expect(readOf(soju)).toMatch(/^Saved\.$/mu);
    await say(world, "Dentist is Friday at 10, and the gate code is Orchid", [
      { commands: [note("{user}'s dentist appointment is Friday at 10")] },
      { text: ["Noted."] },
    ]);
    expect(await kept(world)).toEqual([
      [2, "The person's dentist appointment is Friday at 10", false],
      [1, "The person likes plum soju", false],
    ]);
  });

  it("P2-c: the same words are not written twice and answer 'Already in your notes as #N', which the reply check counts as kept", async () => {
    const world = await setUp("lab");
    const logged = vi.spyOn(console, "log");
    await say(world, `Make a note: ${SAM}`, [{ commands: [note(SAM_FACT)] }, { text: ["Saved."] }]);
    // the same fact again is the one writer's repeat: no model runs, and the reply is code's line alone
    const repeat = [{ words: `Make a note: ${SAM}`, route: "answer", act: { note: SAM }, keep: [{ fact: SAM_FACT, quote: SAM }] }];
    const again = await say(
      world,
      `Make a note: ${SAM}`,
      [{ text: ["It is already in your notes."] }],
      scriptedModel([], { text: [JSON.stringify({ ack: "", items: repeat })] }, { answersIntake: true }),
      false,
    );
    expect(again.calls).toEqual([]);
    expect((await kept(world)).map(([, words]) => words)).toEqual([SAM_READ]);
    expect(repliesOf(world.device).at(-1)).toBe("Already kept.");
    expect(eventsOf(logged, "turn.outcome")).toEqual([]);
  });
});

describe("make it ordinary, in the person's own words (lab, D-5)", { timeout: FLOW_MS }, () => {
  const Sensitive = `Make a sensitive note, keep it private: ${DENTIST}`;
  const MarkOff = "That note is not sensitive, keep it as an ordinary note";
  // a day the words give is written out in the note (x-group-date), so the note says its date as DENTIST does
  const dentist = DENTIST;

  const unmarking =
    (id = 1, lab = true): ((results: readonly string[], call: number) => Scripted) =>
    (results, call) => {
      if (call === 1) {
        return { commands: ["sylo note list"] };
      }
      if (call === 2) {
        return {
          commands: [lab ? `sylo note edit --note "Dentist" --ordinary` : `sylo note edit --id ${id} --check ${checkOf(results.join("\n"), id)} --ordinary`],
        };
      }
      return { text: ["Done, it's an ordinary note now."] };
    };

  it("P2-f (D reproduced): the sensitive note comes out plain, remembered as unmarked, and the reply matches what is kept", async () => {
    const world = await setUp("lab");
    const logged = vi.spyOn(console, "log");
    await say(world, Sensitive, [{ commands: [note(dentist, "--sensitive")] }, { text: ["Saved, kept private."] }]);
    expect(await kept(world)).toEqual([[1, dentist, true]]);
    // The mark comes off by code's own act, from their words (the lab has no `note edit` for the model to run).
    await say(
      world,
      MarkOff,
      [{ text: ["unused"] }],
      scriptedModel(
        [],
        { text: [JSON.stringify({ ack: "", items: [{ words: MarkOff, route: "answer", act: { ordinary: true } }] })] },
        { answersIntake: true },
      ),
      false,
    );
    expect(await kept(world)).toEqual([[1, dentist, false]]);
    expect(eventsOf(logged, "own.change").at(-1)).toMatchObject({ kind: "note", recorded: true, unmarked: true });
    expect(repliesOf(world.device).at(-1)).toBe("Note #1 is an ordinary note now.");
    expect(eventsOf(logged, "turn.outcome")).toEqual([]);
  });

  it("P2-f: without those words the mark stays: refused sensitive_not_yours, logged with its code, the note untouched", async () => {
    const world = await setUp("lab");
    const logged = vi.spyOn(console, "log");
    await say(world, Sensitive, [{ commands: [note(dentist, "--sensitive")] }, { text: ["Saved, kept private."] }]);
    const quoting = await say(world, "> That note is not sensitive, keep it as an ordinary note\n\nWhat does that mean?", unmarking());
    expect(await kept(world)).toEqual([[1, dentist, true]]);
    // The lab has no `note edit`: the model cannot take the mark off at all, so a quoted line changes nothing either.
    expect(readOf(quoting)).toMatch(/note/u);
    expect(eventsOf(logged, "command.ran").some((event) => event.name === "note" && event.action_known === false)).toBe(true);
  });

  it("P2-g: the outcome gate is gone: a reply that says it is ordinary stands as written, the mark stays, and no turn.outcome is logged", async () => {
    const world = await setUp("lab");
    const logged = vi.spyOn(console, "log");
    await say(world, Sensitive, [{ commands: [note(dentist, "--sensitive")] }, { text: ["Saved, kept private."] }]);
    await say(world, MarkOff, [{ text: ["Done, it's an ordinary note now."] }, { text: ["Done, it's an ordinary note now."] }]);
    expect(
      repliesOf(world.device)
        .filter((text) => text.length > 0)
        .at(-1),
    ).toBe("Done, it's an ordinary note now.");
    expect(await kept(world)).toEqual([[1, dentist, true]]);
    expect(eventsOf(logged, "turn.outcome")).toEqual([]);
  });
});

const between = (from: RegExp, to: RegExp): string => syloSource.slice(syloSource.search(from), syloSource.search(to));

describe("who carries the person's words to a note command (lab)", () => {
  it("P2-f: a turn reads its own words, a claim's follow-up the turn's it follows, and a task only when the person's own message started it with nothing outside in view; any other work asks for nothing", () => {
    const turn = between(/#noteAsks\(turnId: /u, /#taskNoteAsks\(runId: /u);
    expect(turn).toMatch(/ownersTurn\(turnId\)/u);
    expect(turn).toMatch(/followsOwnersTurn\(turnId\)/u);
    const task = between(/#taskNoteAsks\(runId: /u, /#ownActs\(\): /u);
    expect(task).toMatch(/taskSendWords\(/u);
    expect(task).toMatch(/this\.#workOutside\(runId\)/u);
    // spread into the turn's own context, and into code's own note context without the one-writer guard, so code's second note is never refused by it
    expect(syloSource.match(/\.\.\.this\.#noteAsks\(turnId\)/gu)).toHaveLength(1);
    expect(syloSource.match(/\.\.\.this\.#noteAsks\(turnId, false\)/gu)).toHaveLength(1);
    expect(syloSource.match(/\.\.\.this\.#taskNoteAsks\(runId\)/gu)).toHaveLength(1);
  });
});

describe("a model writer's plain note add never retires a note that exists", { timeout: FLOW_MS }, () => {
  it("P9-b: a turn's plain `note add` of a changed value puts the one note that names the thing right in place, never a second row; the 12i dentist shape stays", async () => {
    const world = await setUp("lab");
    const old = "{user}'s k7q locker at the pool is A1234";
    await say(world, "Make a note: my k7q locker at the pool is A1234", [{ commands: [note(old)] }, { text: ["Saved."] }]);
    const before = await kept(world);
    expect(before).toHaveLength(1);
    const moved = "{user}'s k7q locker is now B5678";
    const movedRead = "The person's k7q locker is now B5678";
    const conv = await say(world, "My k7q locker is now B5678.", [{ commands: [note(moved)] }, { text: ["Noted."] }]);
    // the command answered that the one note was changed; no second row stands beside it, and the note's own number is not in the reply
    expect(readOf(conv)).toMatch(/^Changed: /mu);
    expect(readOf(conv)).not.toMatch(/Saved note #2/u);
    const after = await kept(world);
    expect(after.map(([, words]) => words)).toEqual(["The person's k7q locker at the pool is B5678"]);
    expect(after[0]?.[0]).toBe(before[0]?.[0]);
    expect(movedRead).toContain("B5678");
    // the 12i shape: a dentist note at 2 pm stays whatever a later add of the same slot or the same words says
    const two = "{user} has a dentist appointment Tuesday at 2 pm";
    await say(world, "Make a note: you have a dentist appointment Tuesday at 2 pm", [{ commands: [note(two)] }, { text: ["Saved."] }]);
    const dentist = (await kept(world)).find(([, words]) => words === "The person has a dentist appointment Tuesday at 2 pm");
    expect(dentist).toBeDefined();
    const again = await say(world, "My dentist appointment is Tuesday at 2 pm.", [{ commands: [note(two)] }, { text: ["Noted."] }]);
    expect(readOf(again)).not.toMatch(/Replaced|replaced by it/u);
    expect(await kept(world)).toContainEqual(dentist);
  });
});

describe("a change of something that exists is code's edit act", { timeout: FLOW_MS }, () => {
  const planOf = (items: readonly object[]) => scriptedModel([], { text: [JSON.stringify({ ack: "", items })] }, { answersIntake: true });

  it("P9-c: 'Move the Sam reminder to 10' moves exactly that reminder to 10 am and 'Change my dentist note to 4:30 pm' puts the time in that note, each by code alone", async () => {
    const world = await setUp("lab");
    const logged = vi.spyOn(console, "log");
    const set = "Remind me to call Sam tomorrow at 9";
    const reminder = planOf([{ words: set, route: "answer", act: { remind: { text: "call Sam", date: tomorrow(), time: "09:00" } } }]);
    await say(world, set, [{ text: ["unused"] }], reminder, false);
    expect(repliesOf(world.device).at(-1)).toMatch(/^Reminder set for .* at 9 am: "call Sam"\./u);
    const move = "Move the Sam reminder to 10";
    const moved = await say(
      world,
      move,
      [{ text: ["unused"] }],
      planOf([
        {
          words: move,
          route: "new",
          wants: "done",
          title: "Move it",
          brief: "Move it.",
          act: { edit: { kind: "remind", words: "Sam", to: { time: "10:00" } } },
        },
      ]),
      false,
    );
    expect(moved.calls).toEqual([]);
    expect(repliesOf(world.device).at(-1)).toMatch(/^Moved your reminder "call Sam" to .* at 10 am\.$/u);
    expect(eventsOf(logged, "own.act").some((event) => event.kind === "edit" && event.outcome === "ran")).toBe(true);

    await say(world, `Make a note: ${DENTIST}`, [{ commands: [note(DENTIST)] }, { text: ["Saved."] }]);
    const change = "Change my dentist note to 4:30 pm";
    await say(
      world,
      change,
      [{ text: ["unused"] }],
      planOf([{ words: change, route: "answer", act: { edit: { kind: "note", words: "dentist", to: { time: "16:30" } } } }]),
      false,
    );
    // A note's words change in one place, the turn's one writer: a planned note edit is no act, so the turn answers and the note is as it was.
    expect(repliesOf(world.device).at(-1)).toBe("unused");
    const [still, ...others] = await kept(world);
    expect(others).toEqual([]);
    expect(still?.[1]).not.toContain("4:30 pm");
  });

  it("'Move my dentist reminder to 11' with two dentist reminders asks which, and 'the 3 pm one' moves exactly that one by code, no model and no refusal", async () => {
    const world = await setUp("lab");
    const logged = vi.spyOn(console, "log");
    for (const [said, time] of [
      ["Remind me to go to the dentist tomorrow at 9", "09:00"],
      ["Remind me to go to the dentist tomorrow at 3 pm", "15:00"],
    ] as const) {
      await say(
        world,
        said,
        [{ text: ["unused"] }],
        planOf([{ words: said, route: "answer", act: { remind: { text: "go to the dentist", date: tomorrow(), time } } }]),
        false,
      );
    }
    const move = "Move my dentist reminder to 11";
    const asked = await say(
      world,
      move,
      [{ text: ["unused"] }],
      planOf([{ words: move, route: "answer", act: { edit: { kind: "remind", words: "dentist", to: { time: "11:00" } } } }]),
      false,
    );
    expect(asked.calls).toEqual([]);
    expect(repliesOf(world.device).at(-1)).toMatch(
      /^Which reminder do you mean\?\n1\. .* 9 am: go to the dentist\n2\. .* 3 pm: go to the dentist\nNothing is changed yet\. Reply with its number\.$/u,
    );
    const answered = await say(world, "the 3 pm one", [{ text: ["unused"] }], answering(), false);
    expect(answered.calls).toEqual([]);
    expect(repliesOf(world.device).at(-1)).toMatch(/^Moved your reminder "go to the dentist" to .* at 11 am\.$/u);
    expect(eventsOf(logged, "command.ran").filter((event) => event.why === "not_asked")).toEqual([]);
    expect(eventsOf(logged, "own.act").some((event) => event.kind === "edit" && event.outcome === "ran")).toBe(true);
  });

  it("'Change my dentist note to 4:30 pm' changes a private note too, keeps its mark, and the reply shows none of its words", async () => {
    const world = await setUp("lab");
    await say(world, `Make a sensitive note, keep it private: ${DENTIST}`, [{ commands: [note(DENTIST, "--sensitive")] }, { text: ["Saved, kept private."] }]);
    expect((await kept(world)).map(([, , sensitive]) => sensitive)).toEqual([true]);
    const change = "Change my dentist note to 4:30 pm";
    await say(
      world,
      change,
      [{ text: ["unused"] }],
      planOf([{ words: change, route: "answer", act: { edit: { kind: "note", words: "dentist", to: { time: "16:30" } } } }]),
      false,
    );
    expect(repliesOf(world.device).at(-1)).toBe("unused");
    const [only, ...rest] = await kept(world);
    expect(rest).toEqual([]);
    expect(only?.[1]).not.toContain("4:30 pm");
    expect(only?.[2]).toBe(true);
  });
  it("'Delete the dentist note' with two private dentist notes asks which, masked, and the answer removes only that one; the model never runs and removes nothing", async () => {
    const world = await setUp("lab");
    const logged = vi.spyOn(console, "log");
    const forms = "Dentist forms are in the drawer, the Tuesday visit is at 2 pm";
    await say(world, `Make a sensitive note, keep it private: ${DENTIST}`, [{ commands: [note(DENTIST, "--sensitive")] }, { text: ["Saved, kept private."] }]);
    await say(world, `Make a sensitive note, keep it private: ${forms}`, [{ commands: [note(forms, "--sensitive")] }, { text: ["Saved, kept private."] }]);
    expect((await kept(world)).map(([id, , sensitive]) => [id, sensitive])).toEqual([
      [2, true],
      [1, true],
    ]);
    const remove = "Delete the dentist note";
    const asked = await say(
      world,
      remove,
      [{ text: ["unused"] }],
      planOf([{ words: remove, route: "answer", act: { remove: { kind: "note", words: "dentist" } } }]),
      false,
    );
    expect(asked.calls).toEqual([]);
    const question = repliesOf(world.device).at(-1) ?? "";
    expect(question).toMatch(/^Which one: a private note from [^\n]* or a private note from [^\n]*\?$/u);
    // the label's day is the note's own date, whose weekday is whatever today is; only the note's words must be absent
    expect(question.replaceAll(/a private note from [A-Za-z]+ \d+ [A-Za-z]+/gu, "a private note")).not.toMatch(/Dentist|drawer|Tuesday/u);
    expect(await kept(world)).toHaveLength(2);
    const answered = await say(world, "2", [{ text: ["unused"] }], answering(), false);
    expect(answered.calls).toEqual([]);
    expect(repliesOf(world.device).at(-1)).toMatch(/^Removed a private note(?: from [^\n]*)?\.$/u);
    expect((await kept(world)).map(([id]) => id)).toEqual([1]);
    expect(eventsOf(logged, "command.ran").filter((event) => event.why === "not_asked")).toEqual([]);
    // the one private dentist note left is removed by its words, with a receipt that holds none of them
    await say(world, remove, [{ text: ["unused"] }], planOf([{ words: remove, route: "answer", act: { remove: { kind: "note", words: "dentist" } } }]), false);
    expect(repliesOf(world.device).at(-1)).toMatch(/^Removed a private note(?: from [^\n]*)?\.$/u);
    expect(await kept(world)).toEqual([]);
  });
  it("lab: a which-one question over ordinary notes names them by their words, shows no number, and an answer in words removes the one", async () => {
    const world = await setUp("lab");
    const brother = "Mira's brother Leo lives in Oslo.";
    const sister = "Mira's sister Ana lives in Porto.";
    await say(world, `Remember: ${brother}`, [{ commands: [note(brother)] }, { text: ["Saved."] }]);
    await say(world, `Remember: ${sister}`, [{ commands: [note(sister)] }, { text: ["Saved."] }]);
    const remove = "Delete the lives note";
    await say(world, remove, [{ text: ["unused"] }], planOf([{ words: remove, route: "answer", act: { remove: { kind: "note", words: "lives" } } }]), false);
    const question = repliesOf(world.device).at(-1) ?? "";
    expect(question).toMatch(/^Which one: "[^"\n]*(?:Oslo|Porto)[^"\n]*" or "[^"\n]*(?:Oslo|Porto)[^"\n]*"\?$/u);
    expect(question).toMatch(/Oslo/u);
    expect(question).not.toMatch(/#\d|number|\bid\b/iu);
    await say(world, "the Oslo one", [{ text: ["unused"] }], answering(), false);
    expect(repliesOf(world.device).at(-1)).toMatch(/^Removed "[^"]*Oslo[^"]*"\.$/u);
    expect((await kept(world)).length).toBe(1);
  });
  it("'all' on a which-note list asks to confirm, a bare 'yes' removes nothing in code, and the model's own `sylo note remove` commands take both off", async () => {
    const world = await setUp("lab");
    const forms = "Dentist forms are in the drawer, the Tuesday visit is at 2 pm";
    await say(world, `Make a sensitive note, keep it private: ${DENTIST}`, [{ commands: [note(DENTIST, "--sensitive")] }, { text: ["Saved, kept private."] }]);
    await say(world, `Make a sensitive note, keep it private: ${forms}`, [{ commands: [note(forms, "--sensitive")] }, { text: ["Saved, kept private."] }]);
    const remove = "Delete the dentist note";
    await say(world, remove, [{ text: ["unused"] }], planOf([{ words: remove, route: "answer", act: { remove: { kind: "note", words: "dentist" } } }]), false);
    await say(world, "all", [{ text: ["unused"] }], answering(), false);
    const listed = await kept(world);
    expect(listed).toHaveLength(2);
    // whether "yes" confirms the "all?" is the turn's model's to read: it removes by number, and the command gives the receipt
    const conversation = await say(
      world,
      "yes",
      [{ commands: listed.map(([id]) => `sylo note remove --id ${id}`) }, { text: ["Both are removed."] }],
      answering(),
    );
    expect(repliesOf(world.device).at(-1)).toBe("Both are removed.");
    const results = commandResults(conversation.calls.at(-1)?.messages ?? []);
    expect(
      results.filter((each) => /^Removed/u.test(each)),
      results.join(" | "),
    ).toHaveLength(2);
    expect(await kept(world)).toEqual([]);
  });
});

describe("a which-one question about a note is answered by code alone (lab)", { timeout: FLOW_MS }, () => {
  const forget = "forget the locker";
  const forgetPlan = () => planOfLocker(forget);
  const planOfLocker = (words: string) =>
    scriptedModel(
      [],
      { text: [JSON.stringify({ ack: "", items: [{ words, route: "answer", act: { remove: { kind: "note", words: "locker" } } }] })] },
      { answersIntake: true },
    );
  const Mine = "{user}'s locker is A4";
  const Toms = "Tom's locker is B12";

  async function twoLockers() {
    const world = await setUp("lab");
    await say(world, "my locker is A4", [{ commands: [note(Mine)] }, { text: ["Saved."] }]);
    await say(world, "Tom's locker is B12", [{ commands: [note(Toms)] }, { text: ["Saved."] }]);
    await say(world, forget, [{ text: ["unused"] }], forgetPlan(), false);
    expect(repliesOf(world.device).at(-1)).toMatch(/^Which one:/u);
    return world;
  }

  it.each(["mine, A4", "the one that's mine", "mine", "A4", "my one"])(
    "removes the person's own locker and leaves Tom's for the answer %j, with no model run",
    async (answer) => {
      const world = await twoLockers();
      await say(world, answer, [{ text: ["unused"] }], answering(), false);
      expect(repliesOf(world.device).at(-1)).toMatch(/^Removed "[^"]*A4[^"]*"\.$/u);
      expect(repliesOf(world.device).at(-1)).not.toMatch(/didn't work|couldn't|refused/iu);
      expect((await kept(world)).map(([, words]) => words).join("\n")).toMatch(/B12/u);
      expect((await kept(world)).map(([, words]) => words).join("\n")).not.toMatch(/A4/u);
    },
  );

  it("an answer that names none lapses the question to the turn's model, and nothing is removed in code", async () => {
    const world = await twoLockers();
    const turn = await say(world, "the blue one", [{ text: ["Which of the two lockers do you mean?"] }], answering());
    expect(turn.calls.length).toBeGreaterThan(0);
    expect(repliesOf(world.device).at(-1)).toBe("Which of the two lockers do you mean?");
    expect(await kept(world)).toHaveLength(2);
  });
});

describe("lab: the person's own ask removes a note they hold, picked by the number its row shows", { timeout: FLOW_MS }, () => {
  const Ten = "{user} only takes flights departing at 10 a.m. or later";

  it("micro1 task 4: 'That preference no longer applies. Remove it' takes the 10 a.m. note out, whatever words it holds", async () => {
    const world = await setUp("lab");
    await say(world, "For future travel, I avoid flights departing before 10 a.m.", [{ commands: [note(Ten)] }, { text: ["Noted."] }]);
    const before = await kept(world);
    expect(before.map(([, words]) => words)).toEqual(["The person only takes flights departing at 10 a.m. or later"]);
    const [[id]] = before as [[number, string, boolean]];
    // The model reads the row's number and removes that note: its words hold none of theirs ("that preference", "it"), so no word of the message picks it.
    const turn = await say(world, "That preference no longer applies. Remove it and do not use it for future recommendations.", (results, call) => {
      if (call === 1) {
        return { commands: ['sylo note search --query "flights 10 a.m."'] };
      }
      if (call === 2) {
        const row = results.at(-1)?.match(/^#(\d+) .*10 a\.m\. or later/mu)?.[1];
        return { commands: [`sylo note remove --id ${row ?? 0}`] };
      }
      return { text: ["Done, that preference is gone from your notes."] };
    });
    expect(readOf(turn)).toMatch(new RegExp(`^#${id} The person only takes flights`, "mu"));
    expect(readOf(turn)).toMatch(/^Removed: its words have left your notes/mu);
    expect(await kept(world)).toEqual([]);
  });

  it("micro1 task 4, as staging ran it: the ask goes to a task the person's message started, and that task removes the note by its number", async () => {
    const world = await setUp("lab");
    const logged = vi.spyOn(console, "log");
    await say(world, "For future travel, I avoid flights departing before 10 a.m.", [{ commands: [note(Ten)] }, { text: ["Noted."] }]);
    expect(await kept(world)).toHaveLength(1);
    const ask = "That preference no longer applies. Remove it and do not use it for future recommendations.";
    const plan = [
      { words: ask, route: "new", wants: "done", title: "Drop the flight-time preference", brief: "Remove their note about flights at 10 a.m. or later." },
    ];
    const intake = scriptedModel([], { text: [JSON.stringify({ ack: "I'll drop that travel preference.", items: plan })] }, { answersIntake: true });
    const task = await say(
      world,
      ask,
      (results, call) => {
        if (call === 1) {
          return { commands: ['sylo note search --query "flights 10 a.m."'] };
        }
        if (call === 2) {
          const row = results.at(-1)?.match(/^#(\d+) .*10 a\.m\. or later/mu)?.[1];
          return { commands: [`sylo note remove --id ${row ?? 0}`] };
        }
        return { text: ["Removed the flight-time preference from your notes."] };
      },
      intake,
    );
    await vi.waitFor(async () => expect(await kept(world)).toEqual([]), { timeout: WAIT_MS });
    expect(readOf(task)).toMatch(/^Removed: its words have left your notes/mu);
    expect(readOf(task)).not.toContain("not_yours");
    // it was the task's model, not the turn's, that removed it
    await vi.waitFor(() => expect(eventsOf(logged, "run.end").length).toBeGreaterThan(0), { timeout: WAIT_MS });
    expect(eventsOf(logged, "command.ran").filter((event) => event.name === "note remove" && event.outcome === "ran")).toHaveLength(1);
  });
});
