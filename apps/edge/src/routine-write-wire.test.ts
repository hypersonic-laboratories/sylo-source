// A routine's run and a write to the person's account by a connected app (commands spec, rule 149), end to end in workerd. A routine the person signed writes while its run has
// read nothing from outside; once the run has read a connected app (any outside read marks it before the command is dispatched) the write is held, and nothing is sent.
// No app is connected in this world, so a write that gets past the check ends at the line REACHED_IN_ROUTINE names (connector-write-wire.fixture.ts), which the tests assert of the write itself:
// not being refused is not the same as reaching the app.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { commandResults, type ScriptedModel, scriptedModel, splitModel } from "@sylo/loop/testing";
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { RoutineCardFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { STORAGE_START_KEY } from "./approvals.ts";
import { REACHED_IN_ROUTINE, TODOIST } from "./connector-write-wire.fixture.ts";
import { REFUSED, WRITE } from "./notion-write-wire.fixture.ts";
import { DEFAULTS_SEEDED_KEY } from "./routines.ts";
import { SERVER_MINOR, syloStub } from "./sylo.ts";
import { type RoutineOptions, type SignedRoutine, TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
// Your Sylo's turns and runs call a scripted model instead of the network.
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const keyRelease = (env as unknown as { readonly KEYRELEASE: Fetcher }).KEYRELEASE;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const FLOW_MS = 60_000;
const WAIT_MS = 15_000;
const DONE = "Added it.";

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
    // The two defaults were seeded long ago, so no card but the one the turn drafts reaches the device.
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

/** A routine drafted and signed with no allowance, and one run of it now: what each command of the run said, in order. */
async function runOf(task: ScriptedModel): Promise<string[]> {
  const world = await setUp();
  const { person, device } = world;
  const conversation = scriptedModel([
    { commands: [`sylo schedule create --title 'Shopping' --instructions 'Add milk to my Todoist' --at ${later().at} --tz UTC`] },
    { text: ["Sign it on your phone."] },
    { text: ["It's set."] },
  ]);
  use(splitModel(conversation, task));
  const card = await draftedCard(device);
  const routine = await signs(world, card, conversation);
  await runsNow(person, routine.routine);
  await vi.waitFor(() => expect(messagesOf(device)).toContain(DONE), { timeout: WAIT_MS });
  return commandResults(task.calls.at(-1)?.messages ?? []);
}

describe("a routine's run writing to the person's Todoist", { timeout: FLOW_MS }, () => {
  it("adds the task when the run has read nothing from outside", async () => {
    const results = await runOf(scriptedModel([{ commands: [TODOIST.own] }, { text: [DONE] }]));
    expect(results.at(-1)).toContain(REACHED_IN_ROUTINE);
    expect(results.at(-1)).not.toContain(REFUSED);
  });
});

describe("a routine's run writing to the person's Notion", { timeout: FLOW_MS }, () => {
  it("appends to the page when the run has read nothing from outside", async () => {
    const results = await runOf(scriptedModel([{ commands: [WRITE] }, { text: [DONE] }]));
    expect(results.at(-1)).toContain(REACHED_IN_ROUTINE);
    expect(results.at(-1)).not.toContain(REFUSED);
  });
});
