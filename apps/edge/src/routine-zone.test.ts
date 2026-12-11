// The two defaults follow the person's zone, in workerd with the real key-release Worker bound: the Morning plan and Heads-up are first signed in the zone a
// device said at hello, and when the person then acts from a device in another zone (a message, an answer) Sylo offers each a look change card for that zone alone,
// which a device signs with no tap. A browser's hello never moves it, two devices saying hello in two zones move nothing, a default whose times the person set and a
// routine they made are never moved, and nothing is drafted before a zone is known (no UTC).
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { HEADS_UP_TITLE, MORNING_PLAN_TITLE } from "@sylo/loop/routine-defaults";
import { scriptedModel } from "@sylo/loop/testing";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { COMPANION_MINOR, type RoutineCardFrame, type RoutinesFrame, type ServerFrame } from "@sylo/protocol/client/frames";
import { ROUTINE_SET_MINOR } from "@sylo/protocol/client/watch";
import { afterEach, describe, expect, it, vi } from "vitest";
import { syloStub } from "./sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestBrowser, TestPerson } from "./test-backend.ts";
import { connect, connectCompanion, type Device } from "./test-device.ts";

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
const NEW_YORK = "America/New_York";
const LOS_ANGELES = "America/Los_Angeles";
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

function sessionFor(person: TestPerson, activationKey: string) {
  const { id: _, ...frame } = person.session(activationKey);
  return frame;
}

const kvOf = <T>(person: TestPerson, read: (kv: DurableObjectStorage["kv"]) => T): Promise<T> =>
  runInDurableObject(syloStub(env, person.name), (_instance, state) => read(state.storage.kv));

const sqlOf = (person: TestPerson, run: (sql: SqlStorage) => void): Promise<void> =>
  runInDurableObject(syloStub(env, person.name), (_instance, state) => run(state.storage.sql));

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

/** A device, in session, that said hello from `zone` (none when undefined). */
async function join(
  person: TestPerson,
  zone: string | undefined,
  minor = ROUTINE_SET_MINOR,
): Promise<{ readonly device: Device; readonly activationKey: string }> {
  const device = await connect(person.name);
  device.send({ type: "hello", minor, afterSeq: 0, client: "test/1.0", ...(zone === undefined ? {} : { zone }), locale: "en-GB" });
  const activationKey = activationKeyOf(await device.drain());
  device.send(sessionFor(person, activationKey));
  await device.drain();
  return { device, activationKey };
}

/** A person whose two defaults were first signed from a device in `zone`: both listed, at the times and in the zone Sylo chose. */
async function arrive(zone: string | undefined = NEW_YORK): Promise<World> {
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

/** The person sends a message from `device`: the act that says where they are. */
async function acts(device: Device, id: string): Promise<void> {
  model.streamFn = scriptedModel([{ text: ["Here."] }, { text: ["Here."] }, { text: ["Here."] }]).streamFn;
  const replies = (): number => device.arrivals.filter(({ frame }) => frame.type === "message" && frame.from === "sylo").length;
  const before = replies();
  device.send({ type: "send", clientMessageId: id, text: "where am I" });
  await vi.waitFor(() => expect(replies()).toBeGreaterThan(before), { timeout: WAIT_MS });
}

const clockIn = (at: number, tz: string): string =>
  new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hour12: false }).format(at);

describe("the defaults follow the person's zone", () => {
  it("move to Los Angeles when the person sends a message from a device there, with the same times, signed by any device", { timeout: FLOW_MS }, async () => {
    const world = await arrive(NEW_YORK);
    expect((await listedWith(world.device, (each) => each.routines.length === 2)).routines.every((routine) => routine.schedule.tz === NEW_YORK)).toBe(true);
    await gapOver(world.person);
    // a second device, in Los Angeles, says hello and begins a session: nothing moves, because a hello is not the person having moved
    const mark = routineCards(world.device).length;
    const there = await join(world.person, LOS_ANGELES);
    await quiet();
    expect(routineCards(world.device).slice(mark)).toEqual([]);
    // the person writes from it
    await acts(there.device, "msg-1");
    const cards = await opened(world.device, 2, mark);
    const plan = titled(cards, MORNING_PLAN_TITLE);
    const headsup = titled(cards, HEADS_UP_TITLE);
    expect(plan).toMatchObject({ look: true, routine: world.plan, schedule: { tz: LOS_ANGELES, at: [PLAN_AT] } });
    expect(headsup).toMatchObject({ look: true, routine: world.headsup, schedule: { tz: LOS_ANGELES } });
    expect(headsup.schedule.at).toEqual([607, 727, 847, 967, 1087, 1207]);
    // the New York device signs both, with no tap
    signed(world, plan);
    signed(world, headsup);
    const list = await listedWith(world.device, (each) => each.routines.length === 2 && each.routines.every((routine) => routine.schedule.tz === LOS_ANGELES));
    const listedPlan = list.routines.find((routine) => routine.routine === world.plan);
    expect(listedPlan).toMatchObject({ state: "active", look: true, origin: "default", schedule: { tz: LOS_ANGELES, at: [PLAN_AT] } });
    expect(clockIn(listedPlan?.next ?? 0, LOS_ANGELES)).toBe("07:30");
  });

  it("stay put when only a hello says another zone, however many devices say it", { timeout: FLOW_MS }, async () => {
    const world = await arrive(NEW_YORK);
    await gapOver(world.person);
    // The weekly and monthly briefs were never signed: a new session offers them again once the gap is over, and they are no move of the zone.
    const moves = (device: Device): RoutineCardFrame[] =>
      routineCards(device).filter((card) => card.title === MORNING_PLAN_TITLE || card.title === HEADS_UP_TITLE);
    const mark = moves(world.device).length;
    const west = await join(world.person, LOS_ANGELES);
    const east = await join(world.person, NEW_YORK);
    const again = await join(world.person, LOS_ANGELES);
    await quiet();
    expect(moves(world.device).slice(mark)).toEqual([]);
    expect(moves(west.device)).toEqual([]);
    expect(moves(east.device)).toEqual([]);
    expect(moves(again.device)).toEqual([]);
  });

  it("ask a second time only after the gap, so two zones that alternate do not make a device sign at every message", { timeout: FLOW_MS }, async () => {
    const world = await arrive(NEW_YORK);
    await gapOver(world.person);
    const west = await join(world.person, LOS_ANGELES);
    const mark = routineCards(world.device).length;
    await acts(west.device, "msg-1");
    const first = await opened(world.device, 2, mark);
    signed(world, titled(first, MORNING_PLAN_TITLE));
    signed(world, titled(first, HEADS_UP_TITLE));
    await listedWith(world.device, (each) => each.routines.every((routine) => routine.schedule.tz === LOS_ANGELES));
    // the person now writes from the New York device: the zone moves back, and the gap holds the cards
    const after = routineCards(world.device).length;
    await acts(world.device, "msg-2");
    await quiet();
    expect(
      routineCards(world.device)
        .slice(after)
        .filter((card) => card.state === "open"),
    ).toEqual([]);
    expect((await listedWith(world.device, (each) => each.routines.length === 2)).routines.every((routine) => routine.schedule.tz === LOS_ANGELES)).toBe(true);
    // the gap over, the next session offers the move back
    await gapOver(world.person);
    world.device.send(sessionFor(world.person, world.activationKey));
    await world.device.drain();
    expect((await opened(world.device, 2, after)).every((card) => card.schedule.tz === NEW_YORK)).toBe(true);
  });

  it("never take a browser's zone, at its hello or when the person writes from it", { timeout: FLOW_MS }, async () => {
    const world = await arrive(NEW_YORK);
    await gapOver(world.person);
    const west = await join(world.person, LOS_ANGELES);
    const mark = routineCards(world.device).length;
    await acts(west.device, "msg-1");
    const first = await opened(world.device, 2, mark);
    signed(world, titled(first, MORNING_PLAN_TITLE));
    signed(world, titled(first, HEADS_UP_TITLE));
    await listedWith(world.device, (each) => each.routines.every((routine) => routine.schedule.tz === LOS_ANGELES));
    await gapOver(world.person);
    const after = routineCards(world.device).length;
    // a browser under a grant, on a computer in New York, says hello and chats
    const browser = await TestBrowser.create();
    const grant = world.person.grant(browser.publicKey);
    world.backend.putDeposit(world.person, grant);
    const companion = await connectCompanion(world.person.name, encodeBase64url(grant.id));
    companion.send({ type: "hello", minor: COMPANION_MINOR, afterSeq: 0, client: "test/1.0", zone: NEW_YORK, locale: "en-US" });
    const welcome = (await companion.drain()).find((frame) => frame.type === "welcome");
    if (welcome?.type !== "welcome") {
      throw new Error("no welcome");
    }
    const proof = await browser.proof({
      account: world.person.account,
      grant: grant.id,
      activationKey: welcome.activationKey ?? "",
      challenge: welcome.challenge ?? "",
    });
    companion.send({ type: "companion", grant: grant.intent, proof });
    await companion.answered();
    await acts(companion, "browser-1");
    // and the app, in front again, starts a session: the defaults are still where the person is
    world.device.send(sessionFor(world.person, world.activationKey));
    await world.device.drain();
    await quiet();
    expect(
      routineCards(world.device)
        .slice(after)
        .filter((card) => card.state === "open"),
    ).toEqual([]);
    expect((await listedWith(world.device, (each) => each.routines.length === 2)).routines.every((routine) => routine.schedule.tz === LOS_ANGELES)).toBe(true);
  });
});

describe("what the person set is never moved", () => {
  /** The world after the person has written from Los Angeles, with the cards that opened for it. */
  async function moved(prepare: (world: World) => Promise<void>): Promise<{ readonly world: World; readonly cards: RoutineCardFrame[] }> {
    const world = await arrive(NEW_YORK);
    await prepare(world);
    await gapOver(world.person);
    const west = await join(world.person, LOS_ANGELES);
    const mark = routineCards(world.device).length;
    await acts(west.device, "msg-1");
    await quiet();
    return {
      world,
      cards: routineCards(world.device)
        .slice(mark)
        .filter((card) => card.state === "open"),
    };
  }

  it("keeps a default whose times the person changed, and moves the other", { timeout: FLOW_MS }, async () => {
    const { cards } = await moved(async (world) => kvOf(world.person, (kv) => kv.put("defaults.timed", ["plan"])));
    expect(cards.map((card) => card.title)).toEqual([HEADS_UP_TITLE]);
  });

  it("records a schedule the person changes on a default, and keeps it from then on", { timeout: FLOW_MS }, async () => {
    const world = await arrive(NEW_YORK);
    const root = (await listedWith(world.device, (list) => list.routines.length === 2)).routines.find((routine) => routine.routine === world.plan)?.root;
    const schedule = { tz: NEW_YORK, at: [PLAN_AT + 45] };
    const intent = world.person.routineIntent({ schedule, scopes: ["connectors", "conversation", "core", "profile"], routine: world.plan }, { look: true });
    world.backend.putDeposit(world.person, intent);
    world.device.send({ type: "routine_set", opId: "op-1", routine: world.plan, replaces: root ?? "", intent: intent.intent });
    await vi.waitFor(async () => expect(await kvOf(world.person, (kv) => kv.get("defaults.timed"))).toEqual(["plan"]), { timeout: WAIT_MS });
    await gapOver(world.person);
    const west = await join(world.person, LOS_ANGELES);
    const mark = routineCards(world.device).length;
    await acts(west.device, "msg-1");
    await quiet();
    expect(
      routineCards(world.device)
        .slice(mark)
        .filter((card) => card.state === "open")
        .map((card) => card.title),
    ).toEqual([HEADS_UP_TITLE]);
  });

  it("keeps a routine the person made", { timeout: FLOW_MS }, async () => {
    const { cards } = await moved(async (world) => {
      // Heads-up becomes the person's own routine: no longer a default's slot
      await sqlOf(world.person, (sql) => {
        sql.exec("UPDATE routines SET slot = NULL WHERE routine = ?", world.headsup);
      });
    });
    expect(cards.map((card) => card.title)).toEqual([MORNING_PLAN_TITLE]);
  });

  it("moves a default the person touched before times were recorded while its times are still Sylo's, and keeps one at their own time", {
    timeout: FLOW_MS,
  }, async () => {
    const own = await moved(async (world) => {
      await kvOf(world.person, (kv) => kv.put("defaults.touched", ["plan", "headsup"]));
      await sqlOf(world.person, (sql) => {
        sql.exec("UPDATE routines SET schedule = ? WHERE routine = ?", JSON.stringify({ tz: NEW_YORK, at: [PLAN_AT + 45] }), world.plan);
      });
    });
    // the plan sits at 08:15, which the person chose; Heads-up is at the times Sylo first gave it
    expect(own.cards.map((card) => card.title)).toEqual([HEADS_UP_TITLE]);
    const plain = await moved(async (world) => kvOf(world.person, (kv) => kv.put("defaults.touched", ["plan", "headsup"])));
    expect(plain.cards.map((card) => card.title).sort()).toEqual([HEADS_UP_TITLE, MORNING_PLAN_TITLE].sort());
  });

  it("keeps a paused default paused when it moves", { timeout: FLOW_MS }, async () => {
    const { world, cards } = await moved(async (prepared) => {
      await sqlOf(prepared.person, (sql) => {
        sql.exec("UPDATE routines SET state = 'paused', next = NULL WHERE routine = ?", prepared.plan);
      });
    });
    const plan = titled(cards, MORNING_PLAN_TITLE);
    signed(world, plan);
    const list = await listedWith(world.device, (each) =>
      each.routines.some((routine) => routine.routine === world.plan && routine.schedule.tz === LOS_ANGELES),
    );
    expect(list.routines.find((routine) => routine.routine === world.plan)).toMatchObject({ state: "paused" });
  });
});

describe("a default is not drafted before a zone is known", () => {
  it("opens nothing for a device that said no zone, then draws on the zone the next device reports", { timeout: FLOW_MS }, async () => {
    const person = new TestPerson();
    const backend = new TestBackend(person);
    serve(backend);
    await keyRelease.fetch("https://keyrelease.internal/test/up");
    const first = await join(person, undefined);
    await quiet();
    expect(routineCards(first.device)).toEqual([]);
    expect(await kvOf(person, (kv) => kv.get("defaults.offered.plan"))).toBeUndefined();
    const second = await join(person, LOS_ANGELES);
    const cards = await opened(second.device, 2);
    for (const card of cards) {
      expect(card.schedule.tz).toBe(LOS_ANGELES);
    }
  });
});
