// The zone the person says they live in is kept and wins, in workerd with the real key-release Worker bound: said from a device whose clock says London, it moves
// the two defaults at once (7:30 is 7:30 in Vancouver), the model is told it on the next turn, and that device acting again moves nothing, nor does a wake. Each
// device is compared with its own last zone: a second device's first report (a laptop left on UTC) only records it, and a device whose own zone changed (the
// person travelled) moves it, and is the truth again until they say a zone.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { DevDevice } from "@sylo/crypto";
import type { StreamFn } from "@sylo/loop/agent-run";
import { HEADS_UP_TITLE, MORNING_PLAN_TITLE } from "@sylo/loop/routine-defaults";
import { type ScriptedModel, scriptedModel, textOf } from "@sylo/loop/testing";
import type { RoutineCardFrame, RoutinesFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { ROUTINE_SET_MINOR } from "@sylo/protocol/client/watch";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEVICE_ZONES_KEY } from "./device-zones.ts";
import { syloStub } from "./sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";
import { STATED_ZONE_KEY } from "./zone-keeper.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
// Your Sylo's turns call a scripted model instead of the network.
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

afterEach(() => {
  vi.restoreAllMocks();
});

const keyRelease = (env as unknown as { readonly KEYRELEASE: Fetcher }).KEYRELEASE;
const WAIT_MS = 15_000;
const FLOW_MS = 90_000;
const QUIET_MS = 500;
const LONDON = "Europe/London";
const VANCOUVER = "America/Vancouver";
const TOKYO = "Asia/Tokyo";
const NEW_YORK = "America/New_York";
const UTC = "UTC";
const PLAN_AT = 450;

interface World {
  readonly person: TestPerson;
  readonly backend: TestBackend;
  readonly device: Device;
  readonly activationKey: string;
  readonly plan: string;
  readonly headsup: string;
}

function activationKeyOf(frames: readonly ServerFrame[]): string {
  const found = frames.find((frame) => frame.type === "welcome" || frame.type === "rekey");
  const key = found?.type === "welcome" || found?.type === "rekey" ? found.activationKey : undefined;
  if (key === undefined) {
    throw new Error("no activation key");
  }
  return key;
}

function sessionFor(person: TestPerson, activationKey: string, device?: DevDevice) {
  const { id: _, ...frame } = person.session(activationKey, device === undefined ? {} : { device });
  return frame;
}

const kvOf = <T>(person: TestPerson, read: (kv: DurableObjectStorage["kv"]) => T): Promise<T> =>
  runInDurableObject(syloStub(env, person.name), (_instance, state) => read(state.storage.kv));

const quiet = (): Promise<unknown> => new Promise((settle) => setTimeout(settle, QUIET_MS));

const routineCards = (device: Device): RoutineCardFrame[] =>
  device.arrivals.flatMap(({ frame }) => (frame.type === "card" && frame.kind === "routine" ? [frame] : []));

async function opened(device: Device, count: number, from = 0): Promise<RoutineCardFrame[]> {
  return vi.waitFor(
    () => {
      const open = routineCards(device)
        .slice(from)
        .filter((card) => card.state === "open");
      if (open.length < count) {
        throw new Error("not arrived yet");
      }
      return open;
    },
    { timeout: WAIT_MS },
  );
}

async function listedWith(device: Device, matches: (list: RoutinesFrame) => boolean): Promise<RoutinesFrame> {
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

/** Signs a look card as the app does: the background key, no tap, and the deposit. */
function signed(world: World, card: RoutineCardFrame): string {
  const routine = world.person.routineIntent(card, { look: true });
  world.backend.putDeposit(world.person, routine);
  world.device.send({ type: "routine_intent", intent: routine.intent, cardId: card.cardId });
  return routine.routine;
}

const titled = (cards: readonly RoutineCardFrame[], title: string): RoutineCardFrame => {
  const found = cards.find((card) => card.title === title);
  if (found === undefined) {
    throw new Error(`no card titled ${title}`);
  }
  return found;
};

function serve(backend: TestBackend): void {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) =>
    String(input instanceof Request ? input.url : input).startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(new Request(input, init)) : real(input, init),
  );
}

/** A connection, in session, that said hello from `zone` (none when undefined): the person's first device unless `signer` names another of theirs. */
async function join(person: TestPerson, zone: string | undefined, signer?: DevDevice): Promise<{ readonly device: Device; readonly activationKey: string }> {
  const device = await connect(person.name);
  device.send({ type: "hello", minor: ROUTINE_SET_MINOR, afterSeq: 0, client: "test/1.0", ...(zone === undefined ? {} : { zone }), locale: "en-GB" });
  const activationKey = activationKeyOf(await device.drain());
  device.send(sessionFor(person, activationKey, signer));
  await device.drain();
  return { device, activationKey };
}

/** A person whose two defaults were first signed from a device in `zone`: both listed, at the times and in the zone Sylo chose. */
async function arrive(zone: string | undefined = LONDON): Promise<World> {
  const person = new TestPerson();
  const backend = new TestBackend(person);
  serve(backend);
  await keyRelease.fetch("https://keyrelease.internal/test/up");
  // Heads-up's shift is the person's own few minutes; 7 makes it visible in every time.
  await kvOf(person, (kv) => kv.put("watch.jitter", 7));
  const { device, activationKey } = await join(person, zone);
  const cards = await opened(device, 2);
  const world = { person, backend, device, activationKey, plan: "", headsup: "" };
  const plan = signed(world, titled(cards, MORNING_PLAN_TITLE));
  const headsup = signed(world, titled(cards, HEADS_UP_TITLE));
  await listedWith(device, (list) => list.routines.length === 2);
  return { ...world, plan, headsup };
}

/** The six hours a default's cards are offered at most once in are over. */
const gapOver = (person: TestPerson): Promise<void> =>
  kvOf(person, (kv) => {
    kv.delete("defaults.offered.plan");
    kv.delete("defaults.offered.headsup");
  });

/** The person sends a message from `device`, which the model answers with `replies`: the act that says where they are. */
async function acts(device: Device, id: string, replies: Parameters<typeof scriptedModel>[0] = [{ text: ["Here."] }]): Promise<ScriptedModel> {
  const scripted = scriptedModel(replies, { text: ["Here."] });
  model.streamFn = scripted.streamFn;
  const replied = (): number => device.arrivals.filter(({ frame }) => frame.type === "message" && frame.from === "sylo").length;
  const before = replied();
  device.send({ type: "send", clientMessageId: id, text: "where am I" });
  await vi.waitFor(() => expect(replied()).toBeGreaterThan(before), { timeout: WAIT_MS });
  return scripted;
}

/** What the model was told on the first call of a turn: its system prompt, where the settings line names the person's zone (`settingsText`). */
const systemOf = (scripted: ScriptedModel): string => textOf(scripted.calls[0]?.messages.find((message) => message.role === "system"));

/** The person says where they live, and their Sylo keeps it (`sylo time set`). */
const says = (device: Device, id: string, zone: string): Promise<ScriptedModel> =>
  acts(device, id, [{ commands: [`sylo time set --zone ${zone}`] }, { text: ["Got it."] }]);

/** The zone the person said and the device zone kept beside it, as their own device opens the sealed value; none when none is kept. */
async function statedOf(person: TestPerson): Promise<unknown> {
  const sealed = await kvOf(person, (kv) => kv.get(STATED_ZONE_KEY));
  if (!(sealed instanceof ArrayBuffer || ArrayBuffer.isView(sealed))) {
    return undefined;
  }
  const bytes = sealed instanceof ArrayBuffer ? new Uint8Array(sealed) : new Uint8Array(sealed.buffer, sealed.byteOffset, sealed.byteLength);
  return JSON.parse(person.open("core", { use: "record", scope: "core", kind: "zone", id: "stated", version: 1 }, bytes));
}

const restart = (person: TestPerson): Promise<void> =>
  runInDurableObject(syloStub(env, person.name), (_instance, state) => state.abort("deploy")).catch(() => undefined);

/** A person who said Vancouver from their London phone, the defaults moved and signed there, and the gap between two offers over. */
async function stated(): Promise<World> {
  const world = await arrive(LONDON);
  const mark = routineCards(world.device).length;
  await says(world.device, "msg-1", VANCOUVER);
  const cards = await opened(world.device, 2, mark);
  signed(world, titled(cards, MORNING_PLAN_TITLE));
  signed(world, titled(cards, HEADS_UP_TITLE));
  await listedWith(world.device, (each) => each.routines.every((routine) => routine.schedule.tz === VANCOUVER));
  await gapOver(world.person);
  return world;
}

/** Moves of the two defaults among the cards `device` was sent from `from` on. */
const moves = (device: Device, from: number): RoutineCardFrame[] =>
  routineCards(device)
    .slice(from)
    .filter((card) => card.state === "open" && (card.title === MORNING_PLAN_TITLE || card.title === HEADS_UP_TITLE));

const clockIn = (at: number, tz: string): string =>
  new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hour12: false }).format(at);

describe("the zone the person says", () => {
  it("moves the defaults at once and stays when the device it was said from acts again", { timeout: FLOW_MS }, async () => {
    const world = await arrive(LONDON);
    // Another device says hello, which moves nothing; the person then writes from the London one.
    await join(world.person, TOKYO);
    // The defaults were just offered: the gap between two offers holds a device's move, never the person's own word.
    const mark = routineCards(world.device).length;
    await says(world.device, "msg-1", VANCOUVER);
    const cards = await opened(world.device, 2, mark);
    expect(await statedOf(world.person)).toEqual({ zone: VANCOUVER });
    const plan = titled(cards, MORNING_PLAN_TITLE);
    expect(plan).toMatchObject({ look: true, routine: world.plan, schedule: { tz: VANCOUVER, at: [PLAN_AT] } });
    expect(titled(cards, HEADS_UP_TITLE)).toMatchObject({ routine: world.headsup, schedule: { tz: VANCOUVER } });
    signed(world, plan);
    signed(world, titled(cards, HEADS_UP_TITLE));
    const list = await listedWith(world.device, (each) => each.routines.length === 2 && each.routines.every((routine) => routine.schedule.tz === VANCOUVER));
    expect(clockIn(list.routines.find((routine) => routine.routine === world.plan)?.next ?? 0, VANCOUVER)).toBe("07:30");
    // The same London device writes again, the gap over: nothing moves back, and the model is told Vancouver.
    await gapOver(world.person);
    const after = routineCards(world.device).length;
    const next = await acts(world.device, "msg-2");
    expect(systemOf(next)).toContain(`Their time zone is ${VANCOUVER}.`);
    await quiet();
    expect(moves(world.device, after)).toEqual([]);
  });

  it("is kept through a wake, read back before the London device's next act", { timeout: FLOW_MS }, async () => {
    const world = await arrive(LONDON);
    const mark = routineCards(world.device).length;
    await says(world.device, "msg-1", VANCOUVER);
    const cards = await opened(world.device, 2, mark);
    signed(world, titled(cards, MORNING_PLAN_TITLE));
    signed(world, titled(cards, HEADS_UP_TITLE));
    await listedWith(world.device, (each) => each.routines.every((routine) => routine.schedule.tz === VANCOUVER));
    await gapOver(world.person);
    await restart(world.person);
    const back = await join(world.person, LONDON);
    const after = routineCards(back.device).length;
    const next = await acts(back.device, "msg-2");
    expect(systemOf(next)).toContain(`Their time zone is ${VANCOUVER}.`);
    await quiet();
    expect(moves(back.device, after)).toEqual([]);
  });

  it("is kept when a second device in another zone acts for the first time and again, and moves when the device it was said from reports a new zone", {
    timeout: FLOW_MS,
  }, async () => {
    const world = await stated();
    // A laptop the person joined, its clock left on UTC: its first report records it, and the same zone again is no move.
    const laptop = await join(world.person, UTC, world.person.join());
    const after = routineCards(world.device).length;
    expect(systemOf(await acts(laptop.device, "msg-2"))).toContain(`Their time zone is ${VANCOUVER}.`);
    expect(systemOf(await acts(laptop.device, "msg-3"))).toContain(`Their time zone is ${VANCOUVER}.`);
    await quiet();
    expect(moves(world.device, after)).toEqual([]);
    expect(await statedOf(world.person)).toEqual({ zone: VANCOUVER });
    // The phone it was said from lands in New York: its own zone changed, so the person moved.
    const landed = await join(world.person, NEW_YORK);
    expect(systemOf(await acts(landed.device, "msg-4"))).toContain(`Their time zone is ${NEW_YORK}.`);
    expect((await opened(world.device, 2, after)).every((card) => card.schedule.tz === NEW_YORK)).toBe(true);
    expect(await statedOf(world.person)).toBeUndefined();
  });

  it("moves when a second device reports another zone than its own last one", { timeout: FLOW_MS }, async () => {
    const world = await stated();
    const signer = world.person.join();
    const laptop = await join(world.person, UTC, signer);
    const after = routineCards(world.device).length;
    await acts(laptop.device, "msg-2");
    // The laptop travels with them to Tokyo and reconnects there.
    const there = await join(world.person, TOKYO, signer);
    expect(systemOf(await acts(there.device, "msg-3"))).toContain(`Their time zone is ${TOKYO}.`);
    expect((await opened(world.device, 2, after)).every((card) => card.schedule.tz === TOKYO)).toBe(true);
    expect(await statedOf(world.person)).toBeUndefined();
  });

  it("keeps each device's zone sealed through a wake, so a device's own move after it is still travel", { timeout: FLOW_MS }, async () => {
    const world = await stated();
    const signer = world.person.join();
    const laptop = await join(world.person, UTC, signer);
    await acts(laptop.device, "msg-2");
    // What is kept in storage is sealed: no zone and no device id in the clear.
    const sealed = await kvOf(world.person, (kv) => kv.get(DEVICE_ZONES_KEY));
    expect(sealed).toBeInstanceOf(Uint8Array);
    const bytes = sealed as Uint8Array;
    const read = JSON.parse(world.person.open("core", { use: "record", scope: "core", kind: "zone", id: "devices", version: 1 }, bytes));
    expect(new TextDecoder().decode(bytes)).not.toContain(LONDON);
    expect(read).toHaveLength(2);
    expect(read).toContainEqual([expect.any(String), UTC]);
    expect(read).toContainEqual([expect.any(String), LONDON]);
    await restart(world.person);
    // After the wake the laptop reconnects in Tokyo: a move of its own only because its UTC was read back.
    const there = await join(world.person, TOKYO, signer);
    const after = routineCards(there.device).length;
    expect(systemOf(await acts(there.device, "msg-3"))).toContain(`Their time zone is ${TOKYO}.`);
    expect((await opened(there.device, 2, after)).every((card) => card.schedule.tz === TOKYO)).toBe(true);
    expect(await statedOf(world.person)).toBeUndefined();
  });

  it("gives way to a device that reports a new zone: the person travelled", { timeout: FLOW_MS }, async () => {
    const world = await arrive(LONDON);
    const mark = routineCards(world.device).length;
    await says(world.device, "msg-1", VANCOUVER);
    const cards = await opened(world.device, 2, mark);
    signed(world, titled(cards, MORNING_PLAN_TITLE));
    signed(world, titled(cards, HEADS_UP_TITLE));
    await listedWith(world.device, (each) => each.routines.every((routine) => routine.schedule.tz === VANCOUVER));
    await gapOver(world.person);
    // The same phone, now in Tokyo, says hello and the person writes from it.
    const landed = await join(world.person, TOKYO);
    const after = routineCards(world.device).length;
    const next = await acts(landed.device, "msg-2");
    expect(systemOf(next)).toContain(`Their time zone is ${TOKYO}.`);
    expect((await opened(world.device, 2, after)).every((card) => card.schedule.tz === TOKYO)).toBe(true);
  });
});
