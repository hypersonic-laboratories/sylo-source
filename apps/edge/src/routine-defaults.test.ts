// Morning plan and Heads-up for everyone, in workerd (client protocol, rules 987 to 991): the first session of a device at minor 143 opens both look cards, the
// device signs them with its background key and no tap, a second session offers nothing more, a default the person deletes never returns, the check-in an
// older app signed becomes Heads-up in the state it was in, a plan the person had off starts paused, no offer resumes a paused routine, and a connection
// below 143 is told none of it and sent no look card. The real key-release Worker is bound; the model is not used.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { HEADS_UP_TITLE, headsUpSchedule, MONTHLY_BRIEF_TITLE, MORNING_PLAN_TITLE, morningPlanSchedule, WEEKLY_BRIEF_TITLE } from "@sylo/loop/routine-defaults";
import type { RoutineCardFrame, RoutinesFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { SCHEDULE_DATES_MINOR } from "@sylo/protocol/client/reminders";
import { LOOK_MINOR } from "@sylo/protocol/client/watch";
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
const QUIET_MS = 400;
const SCOPES = ["connectors", "conversation", "core", "profile"];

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

/** The person's backend and a device at `minor` (the monthly brief's card names days of the month, which only a connection of the minor that added them is sent) that said hello with a zone and a locale, before its session opens anything. */
async function arrive(
  options: { readonly minor?: number; readonly locale?: string; readonly beforeSession?: (person: TestPerson) => Promise<void> } = {},
): Promise<World> {
  const person = new TestPerson();
  const backend = new TestBackend(person);
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) =>
    String(input instanceof Request ? input.url : input).startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(new Request(input, init)) : real(input, init),
  );
  await keyRelease.fetch("https://keyrelease.internal/test/up");
  // Heads-up's shift is the person's own few minutes; 7 makes it visible in every time.
  await kvOf(person, (kv) => kv.put("watch.jitter", 7));
  await options.beforeSession?.(person);
  const device = await connect(person.name);
  device.send({ type: "hello", minor: options.minor ?? SCHEDULE_DATES_MINOR, afterSeq: 0, client: "test/1.0", zone: "UTC", locale: options.locale ?? "en-GB" });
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

/** Every default: Morning plan, Heads-up and the weekly and monthly briefs. */
const DEFAULTS = 4;

/** Signs every default and waits for the list to hold them; returns the plan's and Heads-up's routine ids. */
async function seeded(world: World): Promise<{ readonly plan: string; readonly headsup: string }> {
  const cards = await opened(world.device, DEFAULTS);
  const plan = signed(world, titled(cards, MORNING_PLAN_TITLE));
  const headsup = signed(world, titled(cards, HEADS_UP_TITLE));
  signed(world, titled(cards, WEEKLY_BRIEF_TITLE));
  signed(world, titled(cards, MONTHLY_BRIEF_TITLE));
  await listedWith(world.device, (list) => list.routines.length === DEFAULTS);
  return { plan, headsup };
}

/** The next session of a device: the offer gap of six hours is over. */
async function nextSession(world: World): Promise<void> {
  await kvOf(world.person, (kv) => {
    kv.delete("defaults.offered.plan");
    kv.delete("defaults.offered.headsup");
  });
  world.device.send(sessionFor(world.person, world.activationKey));
  await world.device.drain();
}

const quiet = (): Promise<unknown> => new Promise((settle) => setTimeout(settle, QUIET_MS));

describe("the two defaults, seeded", () => {
  it("opens a look card for each on a fresh account's first session, signed with no tap, and lists them as defaults that only look", {
    timeout: FLOW_MS,
  }, async () => {
    const world = await arrive();
    const cards = await opened(world.device, DEFAULTS);
    expect(cards).toHaveLength(DEFAULTS);
    for (const card of cards) {
      expect(card).toMatchObject({ look: true, kind: "routine", state: "open" });
      expect(card.routine).toBeUndefined();
      expect([...card.scopes].sort()).toEqual(SCOPES);
      expect(card.allow).toBeUndefined();
      expect(card.skills).toBeUndefined();
      expect(card.watch).toBeUndefined();
    }
    expect(titled(cards, MORNING_PLAN_TITLE).schedule).toEqual(morningPlanSchedule("UTC"));
    expect(titled(cards, MORNING_PLAN_TITLE).schedule).toMatchObject({ at: [450] });
    expect(titled(cards, HEADS_UP_TITLE).schedule).toEqual(headsUpSchedule("UTC", 7));
    expect(titled(cards, HEADS_UP_TITLE).schedule).toMatchObject({ at: [607, 727, 847, 967, 1087, 1207] });
    // they ask the person for nothing, so presence is not "needs you"
    expect(world.device.arrivals.some(({ frame }) => frame.type === "presence" && frame.state === "needs-you")).toBe(false);

    await seeded(world);
    const list = await listedWith(world.device, (each) => each.routines.length === DEFAULTS && each.routines.every((routine) => routine.state === "active"));
    for (const routine of list.routines) {
      expect(routine).toMatchObject({ look: true, origin: "default", state: "active" });
      expect(routine.scopes.map((named) => named.scope).sort()).toEqual(SCOPES);
      expect(routine.allow).toBeUndefined();
      expect(routine.watch).toBeUndefined();
      expect(routine.cadence).toBeUndefined();
      expect(routine.plan).toBeUndefined();
    }
    expect(list.watchable).toBeUndefined();
    expect(await kvOf(world.person, (kv) => kv.get("defaults.seeded"))).toEqual(expect.arrayContaining(["plan", "headsup"]));
  });

  it("offers nothing more on a second session, and a default the person deleted never returns", { timeout: FLOW_MS }, async () => {
    const world = await arrive();
    const { headsup } = await seeded(world);
    const before = routineCards(world.device).length;
    await nextSession(world);
    await quiet();
    expect(routineCards(world.device)).toHaveLength(before);
    // a cancel forgets the routine; the slot stays seeded, so no session brings it back
    await runInDurableObject(syloStub(env, world.person.name), (_instance, state) => {
      state.storage.sql.exec("DELETE FROM routines WHERE routine = ?", headsup);
    });
    await nextSession(world);
    await quiet();
    expect(routineCards(world.device)).toHaveLength(before);
    expect(await kvOf(world.person, (kv) => kv.get("defaults.seeded"))).toEqual(expect.arrayContaining(["headsup"]));
  });

  it("asks a device that cannot sign once per six hours, not at every session", { timeout: FLOW_MS }, async () => {
    const world = await arrive();
    await opened(world.device, DEFAULTS);
    world.device.send(sessionFor(world.person, world.activationKey));
    await world.device.drain();
    await quiet();
    expect(routineCards(world.device).filter((card) => card.state === "open")).toHaveLength(DEFAULTS);
  });

  it("sends a connection below minor 143 no look card, in its sync or after, and lists nothing of a look to it", { timeout: FLOW_MS }, async () => {
    const world = await arrive();
    const older = await connect(world.person.name);
    older.send({ type: "hello", minor: LOOK_MINOR - 1, afterSeq: 0, client: "test/1.0" });
    await older.drain();
    older.send(sessionFor(world.person, world.activationKey));
    await older.drain();
    await opened(world.device, 2);
    await quiet();
    expect(routineCards(older)).toEqual([]);
    expect(older.arrivals.some(({ frame }) => frame.type === "presence" && frame.state === "needs-you")).toBe(false);
  });
});

/** A second device of the person's, in session, a moment after the first. */
async function another(world: World): Promise<Device> {
  const device = await connect(world.person.name);
  device.send({ type: "hello", minor: SCHEDULE_DATES_MINOR, afterSeq: 0, client: "test/1.0", zone: "UTC", locale: "en-GB" });
  const key = activationKeyOf(await device.drain());
  device.send(sessionFor(world.person, key));
  await device.drain();
  return device;
}

const rowsOf = (person: TestPerson, query: string): Promise<number> =>
  runInDurableObject(syloStub(env, person.name), (_instance, state) => Number(state.storage.sql.exec(query).one().n));

describe("two devices at once", () => {
  it("make one routine when both sign the same default card", { timeout: FLOW_MS }, async () => {
    const world = await arrive();
    const second = await another(world);
    const plan = titled(await opened(world.device, 2), MORNING_PLAN_TITLE);
    await opened(second, 2);
    const mine = signed(world, plan);
    const theirs = world.person.routineIntent(plan, { look: true });
    world.backend.putDeposit(world.person, theirs);
    second.send({ type: "routine_intent", intent: theirs.intent, cardId: plan.cardId });
    await listedWith(world.device, (list) => list.routines.length === 1);
    await quiet();
    expect(await rowsOf(world.person, "SELECT count(*) AS n FROM routines")).toBe(1);
    expect([mine, theirs.routine]).toContain((await listedWith(world.device, (list) => list.routines.length === 1)).routines[0]?.routine);
  });

  it("open each default card once when two devices begin a session together", { timeout: FLOW_MS }, async () => {
    const person = new TestPerson();
    const backend = new TestBackend(person);
    const real = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) =>
      String(input instanceof Request ? input.url : input).startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(new Request(input, init)) : real(input, init),
    );
    await keyRelease.fetch("https://keyrelease.internal/test/up");
    const devices = await Promise.all([connect(person.name), connect(person.name)]);
    const keys: string[] = [];
    for (const device of devices) {
      device.send({ type: "hello", minor: SCHEDULE_DATES_MINOR, afterSeq: 0, client: "test/1.0", zone: "UTC", locale: "en-GB" });
      keys.push(activationKeyOf(await device.drain()));
    }
    for (const [index, device] of devices.entries()) {
      device.send(sessionFor(person, keys[index] ?? ""));
    }
    await Promise.all(devices.map((device) => device.drain()));
    await quiet();
    expect(await rowsOf(person, "SELECT count(*) AS n FROM routine_cards WHERE state = 'open'")).toBe(DEFAULTS);
  });
});

describe("the check-in an older app signed", () => {
  /** A person whose check-in is signed (`!check-in`) in `state` with `times` a day, as before this change: no slot, and Morning plan already seeded. */
  async function legacy(state: "active" | "paused", times: readonly number[]): Promise<{ world: World; routine: string }> {
    const world = await arrive();
    const cards = await opened(world.device, 2);
    signed(world, titled(cards, MORNING_PLAN_TITLE));
    const routine = signed(world, titled(cards, HEADS_UP_TITLE), { checkIn: true });
    await listedWith(world.device, (list) => list.routines.length === 2);
    await runInDurableObject(syloStub(env, world.person.name), (_instance, storage) => {
      storage.storage.sql.exec(
        "UPDATE routines SET slot = NULL, state = ?, schedule = ? WHERE routine = ?",
        state,
        JSON.stringify({ tz: "UTC", at: times }),
        routine,
      );
      storage.storage.kv.put("defaults.seeded", ["plan"]);
    });
    // what the device was told while the check-in was being signed is history: the lists a test waits for are the ones after its change
    world.device.arrivals.splice(0);
    return { world, routine };
  }

  const twoHourly = [603, 723, 843, 963, 1083, 1203];
  const halfHourly = Array.from({ length: 31 }, (_, index) => 7 * 60 + index * 30 + 26);

  it("becomes Heads-up by a change card that keeps its two-hourly schedule", { timeout: FLOW_MS }, async () => {
    const { world, routine } = await legacy("active", twoHourly);
    const before = routineCards(world.device).length;
    await nextSession(world);
    const change = (await vi.waitFor(() => {
      const found = routineCards(world.device)
        .slice(before)
        .find((card) => card.state === "open");
      if (found === undefined) {
        throw new Error("not arrived yet");
      }
      return found;
    })) as RoutineCardFrame;
    expect(change).toMatchObject({ look: true, routine, title: HEADS_UP_TITLE });
    expect(change.schedule).toMatchObject({ tz: "UTC", at: twoHourly });
    expect(change.allow).toBeUndefined();
    signed(world, change);
    const list = await listedWith(world.device, (each) => each.routines.some((one) => one.routine === routine && one.origin === "default"));
    expect(list.routines.find((one) => one.routine === routine)).toMatchObject({ state: "active", look: true, origin: "default" });
    expect(await kvOf(world.person, (kv) => kv.get("defaults.seeded"))).toEqual(expect.arrayContaining(["plan", "headsup"]));
  });

  it("gets the default schedule when it was signed for every half hour", { timeout: FLOW_MS }, async () => {
    const { world, routine } = await legacy("active", halfHourly);
    const before = routineCards(world.device).length;
    await nextSession(world);
    const change = await vi.waitFor(() => {
      const found = routineCards(world.device)
        .slice(before)
        .find((card) => card.state === "open");
      if (found === undefined) {
        throw new Error("not arrived yet");
      }
      return found;
    });
    expect(change.routine).toBe(routine);
    expect(change.schedule).toEqual(headsUpSchedule("UTC", 7));
    signed(world, change);
    await listedWith(world.device, (each) => each.routines.some((one) => one.routine === routine && one.origin === "default"));
  });

  it("stays paused: an offer for a paused check-in never resumes it", { timeout: FLOW_MS }, async () => {
    const { world, routine } = await legacy("paused", halfHourly);
    const before = routineCards(world.device).length;
    await nextSession(world);
    const change = await vi.waitFor(() => {
      const found = routineCards(world.device)
        .slice(before)
        .find((card) => card.state === "open");
      if (found === undefined) {
        throw new Error("not arrived yet");
      }
      return found;
    });
    signed(world, change);
    // the first list names it a default while it was still active (signed before the test paused it), so wait for the one that follows the change
    const list = await listedWith(world.device, (each) =>
      each.routines.some((one) => one.routine === routine && one.origin === "default" && one.state === "paused"),
    );
    expect(list.routines.find((one) => one.routine === routine)).toMatchObject({ state: "paused" });
    expect(list.routines.find((one) => one.routine === routine)?.next).toBeUndefined();
    // and another session after that offers nothing and resumes nothing
    await nextSession(world);
    await quiet();
    const again = await listedWith(world.device, (each) => each.routines.length === 2);
    expect(again.routines.find((one) => one.routine === routine)).toMatchObject({ state: "paused" });
  });
});

describe("the person's choices before the defaults", () => {
  it("seeds Morning plan paused when the plan was off, and carries the old keys away once both are signed", { timeout: FLOW_MS }, async () => {
    const world = await arrive({
      beforeSession: (person) =>
        kvOf(person, (kv) => {
          kv.put("checkin.planoff", true);
          kv.put("checkin.day", "2026-10-29");
        }),
    });
    const { plan: planId, headsup } = await seeded(world);
    const list = await listedWith(world.device, (each) => each.routines.length === DEFAULTS);
    const plan = list.routines.find((routine) => routine.routine === planId);
    expect(plan).toMatchObject({ state: "paused", look: true, origin: "default" });
    expect(plan?.next).toBeUndefined();
    expect(list.routines.find((routine) => routine.routine === headsup)).toMatchObject({ state: "active" });
    await nextSession(world);
    await vi.waitFor(async () => expect(await kvOf(world.person, (kv) => [kv.get("checkin.planoff"), kv.get("checkin.day")])).toEqual([undefined, undefined]), {
      timeout: WAIT_MS,
    });
    expect((await listedWith(world.device, (each) => each.routines.length === DEFAULTS)).routines.find((routine) => routine.routine === planId)).toMatchObject({
      state: "paused",
    });
  });
});

describe("an older app's switch before the defaults exist", () => {
  it("turned Heads-up off: it is seeded paused at the next session of a device that has the defaults, and the plan too when it was turned off", {
    timeout: FLOW_MS,
  }, async () => {
    const world = await arrive({ minor: LOOK_MINOR - 1 });
    world.device.send({ type: "watch_set", opId: "off-1", on: false });
    world.device.send({ type: "watch_set", opId: "off-2", on: true, plan: false });
    await world.device.until((frame) => frame.type === "watch_result" && frame.opId === "off-2", WAIT_MS);
    expect(await kvOf(world.person, (kv) => [kv.get("checkin.off"), kv.get("checkin.planoff")])).toEqual([true, true]);
    const newer = await another(world);
    const cards = await opened(newer, 2);
    const mine = { ...world, device: newer };
    signed(mine, titled(cards, MORNING_PLAN_TITLE));
    signed(mine, titled(cards, HEADS_UP_TITLE));
    const list = await listedWith(newer, (each) => each.routines.length === 2 && each.routines.every((routine) => routine.state === "paused"));
    expect(list.routines.map((routine) => routine.origin)).toEqual(["default", "default"]);
  });

  it("turned Heads-up off and on again: it is seeded active", { timeout: FLOW_MS }, async () => {
    const world = await arrive({ minor: LOOK_MINOR - 1 });
    world.device.send({ type: "watch_set", opId: "off-1", on: false });
    world.device.send({ type: "watch_set", opId: "on-1", on: true });
    await world.device.until((frame) => frame.type === "watch_result" && frame.opId === "on-1", WAIT_MS);
    expect(await kvOf(world.person, (kv) => kv.get("checkin.off"))).toBeUndefined();
  });
});

describe("the language and region a device reports", () => {
  it.each([
    ["en-US", "imperial"],
    ["es-LR", "imperial"],
    ["my-MM", "imperial"],
    ["en-GB", "metric"],
    ["en", "metric"],
    ["fr-CA", "metric"],
    ["zh-Hant-TW", "metric"],
  ])("keeps %s as %s, content-free", { timeout: FLOW_MS }, async (locale, units) => {
    const world = await arrive({ locale });
    expect(await kvOf(world.person, (kv) => kv.get("locale.units"))).toBe(units);
  });
});
