// What a routine's run may do without asking, end to end in workerd (commands spec, rules 154 to 158; client protocol, rules 793 to 796;
// crypto objects spec, rules 216 to 219). A turn drafts a routine with `--allow`, its card carries the allowances object, a device signs a
// routine intent naming that object's id, and the routine's run carries an action within it out at once, its use recorded first, while one
// past its bounds opens the usual approval card, whose outcome reaches the conversation's next turn. Then a device that doesn't carry them,
// an intent naming another object, a run while every device sleeps with no key of the conversation, and what storage holds.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { commandResults, outcomesRead, readingModel, type ScriptedModel, scriptedModel, splitModel } from "@sylo/loop/testing";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { ApprovalCardFrame, RoutineCardFrame, RoutinesFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { ROUTINE_ALLOW_MINOR } from "@sylo/protocol/client/routine-allow";
import { routineSource } from "@sylo/protocol/client/work-source";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApprovalDesk, STORAGE_START_KEY, type Work } from "./approvals.ts";
import { ROUTINE_ALLOW_TABLES } from "./routine-allowances.ts";
import { DEFAULTS_SEEDED_KEY } from "./routines.ts";
import { signedLine } from "./signed-line.ts";
import { SERVER_MINOR, syloStub } from "./sylo.ts";
import { IDLE_TAIL_MS } from "./sylo-timing.ts";
import { type RoutineOptions, type SignedRoutine, TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";
import { disconnect } from "./test-disconnect.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
// Your Sylo's turns and runs call a scripted model instead of the network.
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** The key-release Worker behind the edge's binding, beside the edge in the tests' Worker (vitest.main.ts). */
const keyRelease = (env as unknown as { readonly KEYRELEASE: Fetcher }).KEYRELEASE;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** A routine's flow runs several turns and a run with the crypto core in the loop: room for a busy machine. */
const FLOW_MS = 60_000;
const WAIT_MS = 15_000;
const ALLOW = '--allow "test send to=ana@example.com"';
const HELP = "sylo help test send";
const TO_ANA = "sylo test send --to ana@example.com --text 'Your summary'";
const AGAIN = "sylo test send --to ana@example.com --text 'Once more'";
const TO_BOB = "sylo test send --to bob@example.com --text 'Hello Bob'";
const ALLOWED = "allowed: The person's routine allows sylo test send, so it ran without an approval. Result:\n";
const PENDING =
  /^pending approval: Waiting for the person to approve this on their device\. Nothing has gone yet: never say it was done or sent until they approve\.$/;
const DONE = "Sent your summary to Ana.";

function serve(backend: TestBackend): void {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const request = new Request(input, init);
    return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
  });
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

interface World {
  readonly person: TestPerson;
  readonly backend: TestBackend;
  readonly device: Device;
}

/** A person whose Sylo began its storage long ago, their backend, and a device of `minor` holding a session for it. */
async function setUp(minor: number = SERVER_MINOR): Promise<World> {
  const person = new TestPerson();
  const backend = new TestBackend(person);
  serve(backend);
  await keyRelease.fetch("https://keyrelease.internal/test/up");
  const device = await connect(person.name);
  const activationKey = activationKeyOf(await device.open(0, minor));
  // Approvals signed within two minutes of a storage's start are refused (crypto objects spec, rule 78).
  await runInDurableObject(syloStub(env, person.name), (_instance, state) => {
    state.storage.kv.put(STORAGE_START_KEY, Date.now() - 10 * MINUTE);
    // The two defaults were seeded long ago, so no card but the ones this test makes reaches the device.
    state.storage.kv.put(DEFAULTS_SEEDED_KEY, ["plan", "headsup"]);
  });
  const { id: _, ...session } = person.session(activationKey);
  device.send(session);
  await device.drain();
  // The key-release Worker has seen a device in use, as it must before it releases for an occurrence (key release spec, rule 22).
  await vi.waitFor(async () => expect((await sentToKeyRelease(person)).some((kept) => kept.target.startsWith("/v1/stamp/"))).toBe(true));
  return { person, backend, device };
}

/** What the key-release Worker was sent for `person`'s account. */
async function sentToKeyRelease(person: TestPerson): Promise<{ readonly target: string }[]> {
  const sent = (await (await keyRelease.fetch("https://keyrelease.internal/test/sent")).json()) as { readonly target: string }[];
  return sent.filter((kept) => kept.target.split("?")[0]?.endsWith(`/${encodeBase64url(person.account)}`));
}

/** A minute ten minutes from now as `HH:MM` in UTC, so no alarm serves it while the routine is signed. */
function later(): { readonly at: string; readonly occurrence: number } {
  const occurrence = Math.ceil((Date.now() + 10 * MINUTE) / MINUTE) * MINUTE;
  const minutes = Math.floor((occurrence % DAY) / MINUTE);
  return { at: `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`, occurrence };
}

/** The conversation's replies that draft a routine with `flags`, then answer its outcome. */
function drafting(flags: string): { readonly commands?: readonly string[]; readonly text?: readonly string[] }[] {
  return [{ commands: [`sylo schedule create ${flags}`] }, { text: ["Sign it on your phone."] }, { text: ["It's set."] }];
}

/** The routine's open card, once a turn drafted it. */
async function draftedCard(device: Device): Promise<RoutineCardFrame> {
  device.send({ type: "send", clientMessageId: `ask-${crypto.randomUUID()}`, text: "Email Ana a summary every evening" });
  const { frame } = await device.until((each) => each.type === "card" && each.kind === "routine" && each.state === "open", WAIT_MS);
  return frame as RoutineCardFrame;
}

/** Signs `card` as the app does with `options`, its deposit put first, and waits for the card to be signed and its outcome's turn to end. */
async function signs(world: World, card: RoutineCardFrame, conversation: ScriptedModel, options: RoutineOptions = {}): Promise<SignedRoutine> {
  const routine = world.person.routineIntent(card, options);
  world.backend.putDeposit(world.person, routine);
  world.device.send({ type: "routine_intent", intent: routine.intent, cardId: card.cardId });
  await world.device.until((each) => each.type === "card" && each.kind === "routine" && each.cardId === card.cardId && each.state === "signed", WAIT_MS);
  await vi.waitFor(() => expect(conversation.calls.length).toBe(3), { timeout: WAIT_MS });
  await vi.waitFor(() => expect(presence(world.device)).toBe("idle"), { timeout: WAIT_MS });
  return routine;
}

function presence(device: Device): string | undefined {
  return device.arrivals.flatMap(({ frame }) => (frame.type === "presence" ? [frame.state] : [])).at(-1);
}

function messagesOf(device: Device): string[] {
  return device.arrivals.flatMap(({ frame }) => (frame.type === "message" && frame.from === "sylo" ? [frame.text] : []));
}

function approvalCards(device: Device): ApprovalCardFrame[] {
  return device.arrivals.flatMap(({ frame }) => (frame.type === "card" && frame.kind === "approval" && frame.state === "open" ? [frame] : []));
}

/** The latest list a device got that `matches`. */
async function listed(device: Device, matches: (list: RoutinesFrame) => boolean): Promise<RoutinesFrame> {
  return vi.waitFor(
    () => {
      const found = device.arrivals.flatMap(({ frame }) => (frame.type === "routines" && matches(frame) ? [frame] : [])).at(-1);
      if (found === undefined) {
        throw new Error("no such list yet");
      }
      return found;
    },
    { timeout: WAIT_MS },
  );
}

/** Starts a run of `routine` now from a device of minor 6 (client protocol, rule 132), and lets the alarm serve it. */
async function runsNow(person: TestPerson, routine: string): Promise<void> {
  const asker = await connect(person.name);
  await asker.open(0, 6);
  await asker.drain();
  asker.send({ type: "routine_run", requestId: "run-1", routine });
  const { frame } = await asker.until((each) => each.type === "routine_run_result", WAIT_MS);
  expect(frame).toMatchObject({ outcome: "started" });
  await fire(person);
}

async function fire(person: TestPerson): Promise<void> {
  await runInDurableObject(syloStub(env, person.name), async (instance) => {
    await instance.alarm();
  });
}

function rows(person: TestPerson, query: string): Promise<Record<string, SqlStorageValue>[]> {
  return runInDurableObject(syloStub(env, person.name), (_instance, state) => state.storage.sql.exec(query).toArray());
}

/** Every value in the Sylo's storage as text, blobs decoded as UTF-8: what a dump of it would show. */
function dumpOf(person: TestPerson): Promise<string> {
  return runInDurableObject(syloStub(env, person.name), (_instance, state) => {
    const tables = state.storage.sql
      .exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'")
      .toArray()
      .map((row) => String(row.name));
    expect(tables).toEqual(expect.arrayContaining([...ROUTINE_ALLOW_TABLES]));
    const values = tables.flatMap((table) =>
      state.storage.sql
        .exec(`SELECT * FROM ${table}`)
        .toArray()
        .flatMap((row) => Object.values(row).map((value) => (value instanceof ArrayBuffer ? new TextDecoder().decode(value) : String(value)))),
    );
    return [...values, ...[...state.storage.kv.list()].map(([key, value]) => `${key} ${JSON.stringify(value)}`)].join("\n");
  });
}

describe("a routine's allowances", { timeout: FLOW_MS }, () => {
  it("are carried on the card and signed with the routine; its run sends within them at once and asks for the rest", async () => {
    const world = await setUp();
    const { person, device } = world;
    const conversation = scriptedModel([
      ...drafting(`--title 'Evening summary' --instructions 'Email Ana a summary of the day' --at ${later().at} --tz UTC ${ALLOW}`),
      { text: ["Bob's email wasn't sent."] },
    ]);
    const task = scriptedModel([{ commands: [HELP] }, { commands: [TO_ANA] }, { commands: [AGAIN] }, { commands: [TO_BOB] }, { text: [DONE] }]);
    use(splitModel(conversation, task));
    const card = await draftedCard(device);
    expect(card.allow).toEqual(expect.any(String));
    const object = person.crypto.decodeObject("allowances", decodeBase64url(card.allow ?? "") ?? new Uint8Array());
    expect(object.ok && object.object.allow).toEqual([
      { command: "test send", kind: "send", connection: "test", to: ["ana@example.com"], perRun: 1, perDay: 1 },
    ]);

    const routine = await signs(world, card, conversation);
    expect(outcomesRead(conversation.calls[2]?.messages ?? [])).toEqual(
      expect.arrayContaining([signedLine(routine.routine, "The person signed the routine on their device, with its allowances.")]),
    );
    // The intent the backend keeps names the allowances by their object's id alone (crypto objects spec, rule 217).
    const signedIntent = person.crypto.decodeObject("intent", routine.bytes);
    expect(signedIntent.ok && signedIntent.object.ext).toEqual({ allow: object.ok ? object.id : undefined });
    const list = await listed(device, (each) => each.routines.some((listedRoutine) => listedRoutine.allow !== undefined));
    expect(list.routines[0]?.allow).toBe(card.allow);

    await runsNow(person, routine.routine);
    await vi.waitFor(() => expect(messagesOf(device)).toContain(DONE), { timeout: WAIT_MS });

    const [first, second, third] = commandResults(task.calls.at(-1)?.messages ?? []).slice(1);
    expect(first).toBe(`${ALLOWED}Nothing was sent: this test action would have sent 12 characters to ana@example.com.`);
    // The run's one send is spent, and Bob is no one the routine may reach: each opens its card, which the run doesn't wait for.
    expect(second).toMatch(PENDING);
    expect(third).toMatch(PENDING);
    await vi.waitFor(() => expect(approvalCards(device)).toHaveLength(2), { timeout: WAIT_MS });
    expect(await rows(person, "SELECT routine, allowance, run FROM routine_allow_uses")).toEqual([
      { routine: routine.routine, allowance: 0, run: expect.any(String) },
    ]);

    // Declined on a device, the card's outcome starts the conversation's next turn (commands spec, rule 41).
    const [, bob] = approvalCards(device);
    device.send({ type: "decline", cardId: bob?.cardId ?? "" });
    await vi.waitFor(
      () =>
        expect(conversation.calls.flatMap((call) => outcomesRead(call.messages))).toContain(
          "error declined: The person declined sylo test send on their device.\nhint: Don't run it again or offer to unless they ask for it. Tell them it wasn't done.",
        ),
      { timeout: WAIT_MS },
    );
    const dump = await dumpOf(person);
    expect(dump).not.toContain("ana@example.com");
    expect(dump).not.toContain("bob@example.com");
  });

  it("survive a change from the routine's page: the new root names the same allowances, and an intent that names none or others is refused (rule 992)", async () => {
    const world = await setUp();
    const { person, device, backend } = world;
    const conversation = scriptedModel(
      drafting(`--title 'Evening summary' --instructions 'Email Ana a summary of the day' --at ${later().at} --tz UTC ${ALLOW}`),
    );
    use(splitModel(conversation, scriptedModel([{ text: [DONE] }])));
    const card = await draftedCard(device);
    const routine = await signs(world, card, conversation);
    const opened = (await listed(device, (each) => each.routines.some((one) => one.allow !== undefined))).routines[0];
    const change = (options: RoutineOptions) => {
      const signed = person.routineIntent(
        { schedule: { tz: "UTC", at: [600] }, scopes: card.scopes, routine: routine.routine, ...(card.allow === undefined ? {} : { allow: card.allow }) },
        options,
      );
      backend.putDeposit(person, signed);
      return signed;
    };
    const send = async (opId: string, replaces: string, made?: SignedRoutine, said?: string) => {
      device.send({
        type: "routine_set",
        opId,
        routine: routine.routine,
        replaces,
        ...(made === undefined ? {} : { intent: made.intent }),
        ...(said === undefined ? {} : { instructions: said }),
      });
      const { frame } = await device.until((each) => each.type === "routine_set_result" && each.opId === opId, WAIT_MS);
      return frame;
    };
    // An intent that names no allowances, or others, is not this routine's: refused, and nothing changes.
    expect(await send("set-none", opened?.root ?? "", change({ allow: "none" }))).toMatchObject({ outcome: "refused", code: "wrong_routine" });
    expect(await send("set-other", opened?.root ?? "", change({ allow: new Uint8Array(32).fill(7) }))).toMatchObject({ outcome: "refused" });
    expect((await listed(device, (each) => each.routines.length === 1)).routines[0]?.root).toBe(opened?.root);
    // The same allowances, a new time: kept, the allowances still the routine's own.
    const moved = change({});
    expect(await send("set-ok", opened?.root ?? "", moved)).toMatchObject({ outcome: "done" });
    const after = (await listed(device, (each) => each.routines[0]?.root === encodeBase64url(moved.id))).routines[0];
    expect(after).toMatchObject({ allow: card.allow, schedule: { at: [600] }, replaced: [opened?.root] });
    // Words alone keep the allowances and the root too.
    expect(await send("set-words", after?.root ?? "", undefined, "Email Ana the summary, kindly")).toMatchObject({ outcome: "done" });
    const words = (await listed(device, (each) => each.routines[0]?.instructions === "Email Ana the summary, kindly")).routines[0];
    expect(words).toMatchObject({ allow: card.allow, root: after?.root });
  });

  it("opens the card for a send asked for with --edit though an allowance covers it, and keeps the allowance's use for a send without it", async () => {
    const world = await setUp();
    const { person, device } = world;
    const conversation = scriptedModel(
      drafting(`--title 'Evening summary' --instructions 'Email Ana a summary of the day' --at ${later().at} --tz UTC ${ALLOW}`),
    );
    const task = scriptedModel([{ commands: [HELP] }, { commands: [`${TO_ANA} --edit`] }, { commands: [AGAIN] }, { text: [DONE] }]);
    use(splitModel(conversation, task));
    const card = await draftedCard(device);
    const routine = await signs(world, card, conversation);
    await runsNow(person, routine.routine);
    await vi.waitFor(() => expect(messagesOf(device)).toContain(DONE), { timeout: WAIT_MS });
    const [edited, plain] = commandResults(task.calls.at(-1)?.messages ?? []).slice(1);
    // The card shows whatever the allowance says, and spends none of it; a send without the flag still goes within it.
    expect(edited).toMatch(PENDING);
    expect(plain).toBe(`${ALLOWED}Nothing was sent: this test action would have sent 9 characters to ana@example.com.`);
    await vi.waitFor(() => expect(approvalCards(device)).toHaveLength(1), { timeout: WAIT_MS });
    expect(await rows(person, "SELECT routine, allowance, run FROM routine_allow_uses")).toEqual([
      { routine: routine.routine, allowance: 0, run: expect.any(String) },
    ]);
  });

  it("asks before every action of a routine a device signed without them, and the outcome says they were left out", async () => {
    const world = await setUp(ROUTINE_ALLOW_MINOR - 1);
    const { person, device } = world;
    const conversation = scriptedModel(drafting(`--title 'Evening summary' --instructions 'Email Ana' --at ${later().at} --tz UTC ${ALLOW}`));
    const task = scriptedModel([{ commands: [HELP] }, { commands: [TO_ANA] }, { text: [DONE] }]);
    use(splitModel(conversation, task));
    const card = await draftedCard(device);
    // A connection of minor 77 gets the card without its allowances (client protocol, rule 793), nor its title (rule 873).
    expect(card.allow).toBeUndefined();
    expect(card.title).toBeUndefined();

    const routine = await signs(world, card, conversation);
    expect(outcomesRead(conversation.calls[2]?.messages ?? [])).toEqual(
      expect.arrayContaining([
        signedLine(routine.routine, "The person signed the routine on their device, without its allowances, so each action it takes asks them first."),
      ]),
    );
    await runsNow(person, routine.routine);
    await vi.waitFor(() => expect(messagesOf(device)).toContain(DONE), { timeout: WAIT_MS });
    expect(commandResults(task.calls.at(-1)?.messages ?? []).slice(1)[0]).toMatch(PENDING);
    expect(await rows(person, "SELECT * FROM routine_allow_uses")).toEqual([]);
  });

  it("carries the routine's title on its open card, and a settled card goes out without it (client protocol, rule 873)", async () => {
    const world = await setUp();
    const { device } = world;
    const conversation = scriptedModel(drafting(`--title 'iPhone below 80000 yen' --instructions 'Look for the price' --at ${later().at} --tz UTC`));
    use(conversation.streamFn);
    const card = await draftedCard(device);
    expect(card.title).toBe("iPhone below 80000 yen");
    // A device that reconnects while the card waits is sent it again whole, title included, so the card never changes under it.
    const again = await connect(world.person.name);
    const frames = await again.open(0, SERVER_MINOR);
    expect(frames.find((frame) => frame.type === "card" && frame.kind === "routine" && frame.cardId === card.cardId)).toEqual(card);
    again.close();
    device.send({ type: "decline", cardId: card.cardId });
    const { frame: declined } = await device.until(
      (each) => each.type === "card" && each.kind === "routine" && each.cardId === card.cardId && each.state === "declined",
      WAIT_MS,
    );
    expect(declined).not.toHaveProperty("title");
    // The turn the decline wakes has said its last word before the test ends.
    await vi.waitFor(
      () => expect(outcomesRead(conversation.calls.at(-1)?.messages ?? [])).toContain("error declined: The person declined the routine on their device."),
      {
        timeout: WAIT_MS,
      },
    );
  });

  it("refuses an intent naming other allowances than its card's, and takes the one naming the card's", async () => {
    const world = await setUp();
    const { device } = world;
    const conversation = scriptedModel(drafting(`--title 'Evening summary' --instructions 'Email Ana' --at ${later().at} --tz UTC ${ALLOW}`));
    use(conversation.streamFn);
    const card = await draftedCard(device);
    const other = world.person.routineIntent(card, { allow: new Uint8Array(32).fill(7) });
    device.send({ type: "routine_intent", intent: other.intent, cardId: card.cardId });
    const { frame } = await device.until((each) => each.type === "routine_refused", WAIT_MS);
    expect(frame).toEqual({ type: "routine_refused", cardId: card.cardId, code: "wrong_routine" });
    await signs(world, card, conversation);
  });

  it("run while every device sleeps, with no key of the conversation: the run sends within them, and seals its other cards to core", async () => {
    const world = await setUp();
    const { person, device } = world;
    const { at, occurrence } = later();
    const conversation = scriptedModel(drafting(`--title 'Evening summary' --instructions 'Email Ana a summary' --at ${at} --tz UTC ${ALLOW}`));
    const task = scriptedModel([{ commands: [HELP] }, { commands: [TO_ANA] }, { commands: [TO_BOB] }, { text: [DONE] }]);
    use(splitModel(conversation, task));
    const routine = await signs(world, await draftedCard(device), conversation);
    // Every device goes quiet: your Sylo keeps the session's keys while one is connected and drops them an idle tail after the last one leaves.
    await disconnect(person.name, [device]);
    await runInDurableObject(syloStub(env, person.name), async (instance) => {
      expect(await instance.settleKeys(Date.now() + IDLE_TAIL_MS + MINUTE)).toBe(false);
    });

    vi.setSystemTime(occurrence);
    await fire(person);

    const results = commandResults(task.calls.at(-1)?.messages ?? []).slice(1);
    expect(results[0]).toBe(`${ALLOWED}Nothing was sent: this test action would have sent 12 characters to ana@example.com.`);
    expect(results[1]).toMatch(PENDING);
    // The routine reads only `core`: the card its run opened is sealed there, for the person's next session to open (key release spec, rule 46).
    expect(await rows(person, "SELECT scope, origin FROM approval_cards")).toEqual([{ scope: "core", origin: "run" }]);
    expect(await rows(person, "SELECT routine, allowance FROM routine_allow_uses")).toEqual([{ routine: routine.routine, allowance: 0 }]);
    expect(encodeBase64url(routine.id)).toBe(String((await rows(person, "SELECT root_id FROM routines"))[0]?.root_id));
  });

  // Where the work came from (client protocol, rule 1031): the work a routine's run asks its cards through says the routine's firing and the run that asked,
  // whatever the run's words say, and a card it opens keeps that. A stamp taken out reads as the conversation, by the person.
  it("hands the approvals desk work that says the routine's firing and its run", async () => {
    const world = await setUp();
    const { person, device } = world;
    const { at, occurrence } = later();
    const conversation = scriptedModel(drafting(`--title 'Evening summary' --instructions 'Email Ana a summary' --at ${at} --tz UTC ${ALLOW}`));
    const task = scriptedModel([{ commands: [HELP] }, { commands: [TO_ANA] }, { commands: [TO_BOB] }, { text: [DONE] }]);
    use(splitModel(conversation, task));
    const routine = await signs(world, await draftedCard(device), conversation);
    await disconnect(person.name, [device]);
    await runInDurableObject(syloStub(env, person.name), async (instance) => {
      expect(await instance.settleKeys(Date.now() + IDLE_TAIL_MS + MINUTE)).toBe(false);
    });
    const works: Work[] = [];
    const asking = ApprovalDesk.prototype.approvalsFor;
    vi.spyOn(ApprovalDesk.prototype, "approvalsFor").mockImplementation(function (this: ApprovalDesk, work, offer) {
      works.push(work);
      return asking.call(this, work, offer);
    });
    vi.setSystemTime(occurrence);
    await fire(person);

    const run = works.filter((work) => work.origin === "run");
    expect(run.length).toBeGreaterThan(0);
    for (const work of run) {
      expect(work.source()).toEqual(routineSource(routine.routine, work.id));
    }
  });
});

describe("a routine asked for again, with allowances", { timeout: FLOW_MS }, () => {
  it("is the card of the same allowances when the model names it, and never the card of other recipients or of a request with none", async () => {
    const { device } = await setUp();
    const at = later().at;
    const base = `sylo schedule create --title 'Evening summary' --instructions 'Email a summary of the day' --at ${at} --tz UTC`;
    const toAna = `${base} --allow "test send to=ana@example.com"`;
    const toBob = `${base} --allow "test send to=bob@example.com"`;
    const reads = `${base} --reads connectors`;
    // the model proposes four routines, lists what waits, then names the first card for each of them: only the one it is the same as joins it
    const conversation = readingModel((results, call) => {
      if (call === 1) {
        // four routines at one time: the desk opens nothing for a call that names neither a card nor --new, so the model says these are other routines
        return { commands: [toAna, `${toBob} --new`, `${base} --new`, `${reads} --new`, "sylo schedule list"] };
      }
      const [ana] = [...String(results[4]).matchAll(/^waiting for their signature, card ([A-Za-z0-9_-]+):/gm)].map((match) => match[1]);
      return call === 2 && ana !== undefined
        ? { commands: [`${toAna} --same-as=${ana}`, `${toBob} --same-as=${ana}`, `${base} --same-as=${ana}`, `${reads} --same-as=${ana}`] }
        : { text: ["Sign them on your phone."] };
    });
    use(conversation.streamFn);
    device.send({ type: "send", clientMessageId: "ask", text: "Set up the summaries" });
    await vi.waitFor(() => expect(conversation.calls.length).toBeGreaterThanOrEqual(3), { timeout: WAIT_MS });
    const [joinedAna, bobIsNot, noneIsNot, readsIsNot] = commandResults(conversation.calls[2]?.messages ?? []).slice(-4);
    expect(String(joinedAna)).toContain("already on the screen they are using");
    expect(String(bobIsNot)).toContain("is not the same routine");
    expect(String(noneIsNot)).toContain("is not the same routine");
    expect(String(readsIsNot)).toContain("is not the same routine");
    const cards = (): RoutineCardFrame[] => {
      const latest = new Map<string, RoutineCardFrame>();
      for (const { frame } of device.arrivals) {
        if (frame.type === "card" && frame.kind === "routine" && frame.schedule.at.includes(Number(at.slice(0, 2)) * 60 + Number(at.slice(3)))) {
          latest.set(frame.cardId, frame as RoutineCardFrame);
        }
      }
      return [...latest.values()].filter((card) => card.state === "open");
    };
    await vi.waitFor(() => expect(cards().length).toBeGreaterThanOrEqual(4), { timeout: WAIT_MS });
    const allows = cards().map((card) => card.allow);
    expect({ carrying: allows.map((allow) => allow !== undefined), distinct: new Set(allows.filter((allow) => allow !== undefined)).size }).toEqual({
      carrying: [true, true, false, false],
      distinct: 2,
    });
  });
});
