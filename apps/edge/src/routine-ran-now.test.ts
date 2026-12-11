// A run now that ends `done` moves its routine's Last run (client protocol, rules 116 and 134, capability `routine_ran_now`), in workerd: in lab, the object keeps the
// time it ended (`routine.ran_now.<routine>`, a number and nothing else) and sends the routines list again with it as `ranNow`, to the connections that speak the
// capability alone. The default mode keeps no marker and lists none. It touches no key, receipt or release: a run now takes none. The object is `ModesSylo`
// (vitest.main.ts), which takes its test bindings from `globalThis` as it starts.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { type Scripted, type ScriptedModel, scriptedModel, splitModel } from "@sylo/loop/testing";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import type { RoutineCardFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Sylo } from "./sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

const keyRelease = (env as unknown as { readonly KEYRELEASE: Fetcher }).KEYRELEASE;
const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };
const stubOf = (name: string): DurableObjectStub<Sylo> => modes.SYLO.get(modes.SYLO.idFromName(name));
const MINUTE = 60_000;
const WAIT_MS = 15_000;
const FLOW_MS = 60_000;

afterEach(() => {
  vi.restoreAllMocks();
  model.streamFn = undefined;
});

/** Sends the Workers' requests for the backend to `backend`. */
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

function later(): string {
  const occurrence = Math.ceil((Date.now() + 10 * MINUTE) / MINUTE) * MINUTE;
  const at = new Date(occurrence);
  return `${String(at.getUTCHours()).padStart(2, "0")}:${String(at.getUTCMinutes()).padStart(2, "0")}`;
}

function drafting(title: string): Scripted[] {
  return [
    { commands: [`sylo schedule create --title '${title}' --instructions 'Brief them' --at ${later()} --tz UTC`] },
    { text: ["Sign it on your phone."] },
    { text: ["It's set."] },
  ];
}

function presence(device: Device): string | undefined {
  return device.arrivals.flatMap(({ frame }) => (frame.type === "presence" ? [frame.state] : [])).at(-1);
}

/** Drafts a routine in a turn and signs its card from the device, as the app does. */
async function signed(world: Awaited<ReturnType<typeof setUp>>, conversation: ScriptedModel): Promise<string> {
  const { device, person, backend } = world;
  device.send({ type: "send", clientMessageId: `ask-${crypto.randomUUID()}`, text: "Set up a routine" });
  const { frame } = await device.until((each) => each.type === "card" && each.kind === "routine" && each.state === "open", WAIT_MS);
  const card = frame as RoutineCardFrame;
  const routine = person.routineIntent(card, {});
  backend.putDeposit(person, routine);
  device.send({ type: "routine_intent", intent: routine.intent, cardId: card.cardId });
  await device.until((each) => each.type === "card" && each.kind === "routine" && each.cardId === card.cardId && each.state === "signed", WAIT_MS);
  await vi.waitFor(() => expect(conversation.calls.length).toBe(3), { timeout: WAIT_MS });
  await vi.waitFor(() => expect(["idle", "needs-you"]).toContain(presence(device)), { timeout: WAIT_MS });
  return routine.routine;
}

/** A connection that says `caps`, beside the session the first device gave. */
async function speaking(person: TestPerson, caps: string[]): Promise<Device> {
  const device = await connect(person.name, modes);
  device.send({ type: "hello", minor: CAPS_MINOR, afterSeq: 0, client: "test/1.0", caps });
  await device.drain();
  return device;
}

/** The `ranNow` each routines list a device was sent carried for `routine`, in order. */
const listedRanNow = (device: Device, routine: string): (number | undefined)[] =>
  device.arrivals.flatMap(({ frame }) => (frame.type === "routines" ? [frame.routines.find((each) => each.routine === routine)?.ranNow] : []));

const endsOf = (device: Device): ServerFrame[] => device.arrivals.flatMap(({ frame }) => (frame.type === "routine_run_end" ? [frame] : []));

/** Runs `routine` now from `asker` and serves it: the alarm returns once the run is over. */
async function runsNow(person: TestPerson, asker: Device, routine: string): Promise<void> {
  const requestId = `run-${crypto.randomUUID()}`;
  asker.send({ type: "routine_run", requestId, routine });
  const { frame } = await asker.until((each) => each.type === "routine_run_result" && each.requestId === requestId, WAIT_MS);
  expect(frame).toMatchObject({ outcome: "started" });
  await runInDurableObject(stubOf(person.name), (instance) => instance.alarm());
}

const markerOf = (person: TestPerson, routine: string): Promise<unknown> =>
  runInDurableObject(stubOf(person.name), (_instance, state) => state.storage.kv.get(`routine.ran_now.${routine}`));

async function ran(mode: "lab" | undefined) {
  const world = await setUp(mode);
  const conversation = scriptedModel(drafting("Heads-up"));
  const task = scriptedModel([{ text: ["Nothing needs you today."] }]);
  model.streamFn = splitModel(conversation, task);
  const routine = await signed(world, conversation);
  const asker = await speaking(world.person, ["routine_run_end", "routine_ran_now"]);
  const plain = await speaking(world.person, ["routine_run_end"]);
  await runsNow(world.person, asker, routine);
  await vi.waitFor(() => expect(endsOf(asker)).toHaveLength(1), { timeout: WAIT_MS });
  return { ...world, routine, asker, plain };
}

describe("a run now that ended done, in your Sylo's object", { timeout: FLOW_MS }, () => {
  it("in lab keeps the time it ended as a number and lists it as ranNow, to the connection that speaks routine_ran_now and to no other", async () => {
    const before = Date.now();
    const { person, routine, asker, plain } = await ran("lab");
    expect(endsOf(asker)).toEqual([{ type: "routine_run_end", routine, ended: "done", said: expect.any(Boolean) }]);
    const marker = await markerOf(person, routine);
    expect(typeof marker).toBe("number");
    expect(marker).toBeGreaterThanOrEqual(before);
    // the list went out again after the run, carrying that time; the connection that does not speak the capability reads none
    await vi.waitFor(() => expect(listedRanNow(asker, routine).at(-1)).toBe(marker), { timeout: WAIT_MS });
    expect(listedRanNow(plain, routine).filter((at) => at !== undefined)).toEqual([]);
    expect(JSON.stringify(plain.arrivals)).not.toContain("ranNow");
  });

  it("moves with each run now: a second one lists a later time", async () => {
    const { person, routine, asker } = await ran("lab");
    const first = await markerOf(person, routine);
    await new Promise((done) => setTimeout(done, 5));
    model.streamFn = splitModel(scriptedModel([]), scriptedModel([{ text: ["Nothing new."] }]));
    await runsNow(person, asker, routine);
    await vi.waitFor(() => expect(endsOf(asker)).toHaveLength(2), { timeout: WAIT_MS });
    const second = await markerOf(person, routine);
    expect(Number(second)).toBeGreaterThan(Number(first));
    await vi.waitFor(() => expect(listedRanNow(asker, routine).at(-1)).toBe(second), { timeout: WAIT_MS });
  });
});
