// Where the person is (client protocol, rule 994), in workerd: the Morning plan, and no other routine, lists the place the network put the connection in; the
// person's own words replace it on every device and a later connection does not move them; taking them back gives the network's guess; a connection below 145
// is told nothing of it; and nothing of it is kept in the clear. The real key-release Worker is bound; the model is not used.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { HEADS_UP_TITLE, MORNING_PLAN_TITLE } from "@sylo/loop/routine-defaults";
import type { RoutineCardFrame, RoutinesFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { ROUTINE_SET_MINOR } from "@sylo/protocol/client/watch";
import { afterEach, describe, expect, it, vi } from "vitest";
import { syloStub } from "./sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

const keyRelease = (env as unknown as { readonly KEYRELEASE: Fetcher }).KEYRELEASE;
const WAIT_MS = 15_000;
const FLOW_MS = 60_000;

interface World {
  readonly person: TestPerson;
  readonly backend: TestBackend;
  readonly device: Device;
  readonly activationKey: string;
}

function activationKeyOf(frames: readonly ServerFrame[]): string {
  const found = frames.find((frame) => frame.type === "welcome" || frame.type === "rekey");
  const key = found?.type === "welcome" || found?.type === "rekey" ? found.activationKey : undefined;
  if (key === undefined) {
    throw new Error("no activation key");
  }
  return key;
}

function sessionFor(person: TestPerson, activationKey: string) {
  const { id: _, ...frame } = person.session(activationKey);
  return frame;
}

const kvOf = <T>(person: TestPerson, read: (kv: DurableObjectStorage["kv"]) => T): Promise<T> =>
  runInDurableObject(syloStub(env, person.name), (_instance, state) => read(state.storage.kv));

/** The person's backend and a device at `minor` that said hello with a zone and a locale, before its session opens anything. */
async function arrive(options: { readonly minor?: number; readonly place?: string } = {}): Promise<World> {
  const person = new TestPerson();
  const backend = new TestBackend(person);
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) =>
    String(input instanceof Request ? input.url : input).startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(new Request(input, init)) : real(input, init),
  );
  await keyRelease.fetch("https://keyrelease.internal/test/up");
  // Heads-up's shift is the person's own few minutes; 7 makes it visible in every time.
  await kvOf(person, (kv) => kv.put("watch.jitter", 7));
  const device = await connect(person.name, env, undefined, undefined, options.place);
  device.send({ type: "hello", minor: options.minor ?? ROUTINE_SET_MINOR, afterSeq: 0, client: "test/1.0", zone: "UTC", locale: "en-GB" });
  const activationKey = activationKeyOf(await device.drain());
  device.send(sessionFor(person, activationKey));
  await device.drain();
  return { person, backend, device, activationKey };
}

const routineCards = (device: Device): RoutineCardFrame[] =>
  device.arrivals.flatMap(({ frame }) => (frame.type === "card" && frame.kind === "routine" ? [frame] : []));

/** The open cards that have arrived, waiting for `count` of them. */
async function opened(device: Device, count: number): Promise<RoutineCardFrame[]> {
  return vi.waitFor(
    () => {
      const open = routineCards(device).filter((card) => card.state === "open");
      if (open.length < count) {
        throw new Error("not arrived yet");
      }
      return open;
    },
    { timeout: WAIT_MS },
  );
}

/** Signs a card as the app does a look card: the background key, no tap, and the deposit. */
function signed(world: World, card: RoutineCardFrame, options: { readonly checkIn?: true } = {}): string {
  const routine = world.person.routineIntent(card, options.checkIn === true ? { checkIn: true } : { look: true });
  world.backend.putDeposit(world.person, routine);
  world.device.send({ type: "routine_intent", intent: routine.intent, cardId: card.cardId });
  return routine.routine;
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

const titled = (cards: readonly RoutineCardFrame[], title: string): RoutineCardFrame => {
  const found = cards.find((card) => card.title === title);
  if (found === undefined) {
    throw new Error(`no card titled ${title}`);
  }
  return found;
};

/** Signs both defaults and waits for the list to hold them; returns each routine's id. */
async function seeded(world: World): Promise<{ readonly plan: string; readonly headsup: string }> {
  const cards = await opened(world.device, 2);
  const plan = signed(world, titled(cards, MORNING_PLAN_TITLE));
  const headsup = signed(world, titled(cards, HEADS_UP_TITLE));
  await listedWith(world.device, (list) => list.routines.length === 2);
  return { plan, headsup };
}

const OAKLAND = "Oakland, California, United States";
const placeOf = (list: RoutinesFrame, routine: string) => list.routines.find((each) => each.routine === routine)?.place;
/** The newest list, once it says what `matches`. */
const listing = (world: World, matches: (list: RoutinesFrame) => boolean) => listedWith(world.device, matches);

describe("where the person is, on the Morning plan's page", () => {
  it("lists the network's place on the Morning plan alone, as a guess, and keeps it sealed", { timeout: FLOW_MS }, async () => {
    const world = await arrive({ place: OAKLAND });
    const { plan, headsup } = await seeded(world);
    const list = await listing(world, (each) => each.routines.length === 2 && placeOf(each, plan) !== undefined);
    expect(placeOf(list, plan)).toEqual({ text: OAKLAND, by: "network" });
    expect(placeOf(list, headsup)).toBeUndefined();
    // sealed under the keys: no value of the object reads as the place, and a sealed one is there
    const kept = await runInDurableObject(syloStub(env, world.person.name), (_instance, state) => ({
      values: [...state.storage.kv.list()].map(([key, value]) => ({ key, text: JSON.stringify(value) })),
      rows: ["routine_cards", "routines"].flatMap((table) => [...state.storage.sql.exec(`SELECT * FROM ${table}`)].map((row) => JSON.stringify(row))),
      sealed: state.storage.kv.get("place.city"),
    }));
    expect(kept.sealed).toBeDefined();
    expect(kept.values.filter(({ text }) => text.includes("Oakland"))).toEqual([]);
    expect(kept.rows.filter((row) => row.includes("Oakland"))).toEqual([]);
  });

  it("lists no place when the network gave none", { timeout: FLOW_MS }, async () => {
    const world = await arrive();
    const { plan } = await seeded(world);
    const list = await listing(world, (each) => each.routines.length === 2);
    expect(placeOf(list, plan)).toBeUndefined();
  });

  it("takes the person's own words over the network's, tells every device, and gives the guess back when they take them back", {
    timeout: FLOW_MS,
  }, async () => {
    const world = await arrive({ place: OAKLAND });
    const { plan } = await seeded(world);
    await listing(world, (each) => placeOf(each, plan)?.by === "network");
    world.device.send({ type: "place_set", text: "Lisbon, Portugal" });
    const own = await listing(world, (each) => placeOf(each, plan)?.by === "you");
    expect(placeOf(own, plan)).toEqual({ text: "Lisbon, Portugal", by: "you" });
    // a second device of the same account is told too
    const other = await connect(world.person.name, env, undefined, undefined, "Frankfurt, Hesse, Germany");
    other.send({ type: "hello", minor: ROUTINE_SET_MINOR, afterSeq: 0, client: "test/1.0", zone: "UTC", locale: "en-GB" });
    await other.drain();
    other.send(sessionFor(world.person, world.activationKey));
    const told = await listedWith(other, (each) => placeOf(each, plan) !== undefined);
    // the VPN exit of that connection does not move the person's word
    expect(placeOf(told, plan)).toEqual({ text: "Lisbon, Portugal", by: "you" });
    world.device.send({ type: "place_set" });
    const back = await listing(world, (each) => placeOf(each, plan)?.by === "network");
    expect(placeOf(back, plan)?.by).toBe("network");
    other.close();
  });

  it("is told to a connection below 145 not at all, and takes no place_set from it", { timeout: FLOW_MS }, async () => {
    const world = await arrive({ place: OAKLAND, minor: 144 });
    await seeded(world);
    const list = await listing(world, (each) => each.routines.length === 2);
    expect(list.routines.every((routine) => routine.place === undefined)).toBe(true);
    world.device.send({ type: "place_set", text: "Lisbon" });
    expect((await world.device.drain()).filter((frame) => frame.type === "error")).toEqual([expect.objectContaining({ code: "unknown_frame" })]);
  });

  it("takes words that are no place as nothing: the connection refuses them before the object reads them", { timeout: FLOW_MS }, async () => {
    const world = await arrive({ place: OAKLAND });
    const { plan } = await seeded(world);
    await listing(world, (each) => placeOf(each, plan)?.by === "network");
    world.device.sendText('{"v":1,"type":"place_set","text":"<b>Lisbon</b>"}');
    expect((await world.device.drain()).filter((frame) => frame.type === "error")).toEqual([expect.objectContaining({ code: "invalid_frame" })]);
    expect(placeOf(await listing(world, (each) => each.routines.length === 2), plan)).toEqual({ text: OAKLAND, by: "network" });
  });
});
