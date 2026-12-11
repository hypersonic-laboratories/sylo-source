// The check-in's switch for an app below minor 143, in workerd (client protocol, rules 894 and 895 until 143): `watch_set` on resumes Heads-up, off pauses it, the
// answer is `watch_result`, and where no key-release Worker is bound the switch is refused and not offered. The routines themselves are in routine-defaults.test.ts.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { HEADS_UP_TITLE, MORNING_PLAN_TITLE } from "@sylo/loop/routine-defaults";
import type { RoutineCardFrame, RoutinesFrame, ServerFrame } from "@sylo/protocol/client/frames";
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

interface World {
  readonly person: TestPerson;
  readonly backend: TestBackend;
  readonly device: Device;
  readonly older: Device;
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

/** A device of the current minor that has signed both defaults, and one of minor 138 on the same Sylo, which the older app's switches ride. */
async function setUp(): Promise<World> {
  const person = new TestPerson();
  const backend = new TestBackend(person);
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) =>
    String(input instanceof Request ? input.url : input).startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(new Request(input, init)) : real(input, init),
  );
  await keyRelease.fetch("https://keyrelease.internal/test/up");
  const device = await connect(person.name);
  device.send({ type: "hello", minor: LOOK_MINOR, afterSeq: 0, client: "test/1.0", zone: "UTC" });
  const activationKey = activationKeyOf(await device.drain());
  device.send(sessionFor(person, activationKey));
  await device.drain();
  const cards = await vi.waitFor(
    () => {
      const open = device.arrivals.flatMap(({ frame }) => (frame.type === "card" && frame.kind === "routine" && frame.state === "open" ? [frame] : []));
      if (open.length < 2) {
        throw new Error("not arrived yet");
      }
      return open as RoutineCardFrame[];
    },
    { timeout: WAIT_MS },
  );
  for (const title of [MORNING_PLAN_TITLE, HEADS_UP_TITLE]) {
    const card = cards.find((each) => each.title === title);
    if (card === undefined) {
      throw new Error(`no card titled ${title}`);
    }
    const routine = person.routineIntent(card, { look: true });
    backend.putDeposit(person, routine);
    device.send({ type: "routine_intent", intent: routine.intent, cardId: card.cardId });
  }
  await listedWith(device, (list) => list.routines.length === 2);
  const older = await connect(person.name);
  older.send({ type: "hello", minor: LOOK_MINOR - 1, afterSeq: 0, client: "test/1.0" });
  await older.drain();
  older.send(sessionFor(person, activationKey));
  await older.drain();
  return { person, backend, device, older, activationKey };
}

/** A routine as the current minor lists it, by its slot's schedule: Morning plan has one time a day. */
const planOf = (list: RoutinesFrame) => list.routines.find((routine) => routine.schedule.at.length === 1);
const headsUpOf = (list: RoutinesFrame) => list.routines.find((routine) => routine.schedule.at.length > 1);

describe("the inbox watch's switch, for an app below minor 143", () => {
  it("pauses Heads-up when it is turned off and resumes it when it is turned on, answering each", { timeout: FLOW_MS }, async () => {
    const { device, older } = await setUp();
    older.send({ type: "watch_set", opId: "w-1", on: false });
    expect((await older.until((each) => each.type === "watch_result" && each.opId === "w-1", WAIT_MS)).frame).toEqual({
      type: "watch_result",
      opId: "w-1",
      outcome: "done",
    });
    const off = await listedWith(older, (list) => headsUpOf(list)?.state === "paused");
    expect(headsUpOf(off)).toMatchObject({ watch: true, state: "paused" });
    expect(planOf(off)?.state).toBe("active");
    expect(headsUpOf(await listedWith(device, (list) => headsUpOf(list)?.state === "paused"))?.watch).toBeUndefined();

    older.send({ type: "watch_set", opId: "w-2", on: true });
    expect((await older.until((each) => each.type === "watch_result" && each.opId === "w-2", WAIT_MS)).frame).toEqual({
      type: "watch_result",
      opId: "w-2",
      outcome: "done",
    });
    const on = await listedWith(older, (list) => headsUpOf(list)?.state === "active" && list.routines.length === 2);
    expect(headsUpOf(on)).toMatchObject({ watch: true, state: "active" });
    // and turning it off is the same on a Sylo with no routine to pause
    const bare = new TestPerson();
    const fresh = await connect(bare.name);
    await fresh.open(0, LOOK_MINOR - 1);
    fresh.send({ type: "watch_set", opId: "w-3", on: false });
    expect((await fresh.until((each) => each.type === "watch_result" && each.opId === "w-3", WAIT_MS)).frame).toMatchObject({
      type: "watch_result",
      opId: "w-3",
    });
  });

  it("is unavailable where no key-release Worker is bound: the switch is refused, nothing opens, and the list does not offer it", {
    timeout: FLOW_MS,
  }, async () => {
    const world = await setUp();
    const { older, person } = world;
    // production has no binding yet: the object reads its environment when it is asked
    await runInDurableObject(syloStub(env, person.name), (instance) => {
      Object.defineProperty(instance, "env", { value: { ...env, KEYRELEASE: undefined }, configurable: true });
    });
    // Heads-up is signed already, so the switch has a routine to resume and answers done; one deleted has nothing to offer a card for
    await runInDurableObject(syloStub(env, person.name), (_instance, state) => {
      state.storage.sql.exec("DELETE FROM routines WHERE json_array_length(json_extract(schedule, '$.at')) > 1");
    });
    older.send({ type: "watch_set", opId: "w-1", on: true });
    const refused = await older.until((each) => each.type === "watch_result" && each.opId === "w-1", WAIT_MS);
    expect(refused.frame).toEqual({ type: "watch_result", opId: "w-1", outcome: "refused", code: "unavailable" });
    const other = await connect(person.name);
    await other.open(0, LOOK_MINOR - 1);
    other.send(sessionFor(person, world.activationKey));
    await other.drain();
    const told = other.arrivals.flatMap(({ frame }) => (frame.type === "routines" ? [frame] : []));
    expect(told.length).toBeGreaterThan(0);
    expect(told.every((list) => list.watchable === undefined)).toBe(true);
  });
});

/** The minor that carried the inbox watch. */
const WATCH_MINOR = 97;

describe("the retired inbox watch's record", () => {
  it("is erased when the person's Sylo starts, wherever it came from, and the table stays", { timeout: 60_000 }, async () => {
    const person = new TestPerson();
    const backend = new TestBackend(person);
    const real = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) =>
      String(input instanceof Request ? input.url : input).startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(new Request(input, init)) : real(input, init),
    );
    await keyRelease.fetch("https://keyrelease.internal/test/up");
    // a record the old watch left, sealed, as a restored package would bring it back
    await runInDurableObject(syloStub(env, person.name), (_instance, state) => {
      state.storage.sql.exec("CREATE TABLE IF NOT EXISTS inbox_watch (k TEXT PRIMARY KEY, sealed BLOB NOT NULL)");
      state.storage.sql.exec("INSERT INTO inbox_watch (k, sealed) VALUES ('seen', x'0102'), ('told', x'0304')");
    });
    // the object starts again, as it does after a restore or a deploy
    await runInDurableObject(syloStub(env, person.name), (_instance, state) => {
      state.abort("restart");
    }).catch(() => undefined);
    const device = await connect(person.name);
    const activationKey = activationKeyOf(await device.open(0, WATCH_MINOR));
    device.send(sessionFor(person, activationKey));
    await device.drain();
    await vi.waitFor(
      async () => {
        const rows = await runInDurableObject(
          syloStub(env, person.name),
          (_instance, state) => state.storage.sql.exec("SELECT COUNT(*) AS n FROM inbox_watch").one().n,
        );
        expect(rows).toBe(0);
      },
      { timeout: WAIT_MS },
    );
  });
});
