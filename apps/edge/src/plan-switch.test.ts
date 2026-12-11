// The morning plan's switch for an app below minor 143, in workerd (client protocol, rule 895 until 143): `watch_set` with `plan` pauses and resumes the Morning
// plan routine, and the older app reads that as `plan: false` on the routine that carries `watch`. The current minor is told neither, and no card opens.
import { env } from "cloudflare:workers";
import { HEADS_UP_TITLE, MORNING_PLAN_TITLE } from "@sylo/loop/routine-defaults";
import type { RoutineCardFrame, RoutinesFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { LOOK_MINOR } from "@sylo/protocol/client/watch";
import { afterEach, describe, expect, it, vi } from "vitest";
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

describe("the morning plan's switch, for an app below minor 143", () => {
  it("pauses and resumes the Morning plan routine, lists plan: false on the watch's routine for the older app, and says nothing of it to a current one", {
    timeout: FLOW_MS,
  }, async () => {
    const { device, older } = await setUp();
    const olderList = await listedWith(older, (list) => list.routines.length === 2);
    expect(olderList.watchable).toBe(true);
    expect(headsUpOf(olderList)).toMatchObject({ watch: true, state: "active" });
    expect(headsUpOf(olderList)?.plan).toBeUndefined();
    expect(headsUpOf(olderList)?.look).toBeUndefined();
    expect(headsUpOf(olderList)?.origin).toBeUndefined();
    const cards = () => device.arrivals.filter(({ frame }) => frame.type === "card" && frame.kind === "routine").length;
    const before = cards();

    older.send({ type: "watch_set", opId: "plan-1", on: true, plan: false });
    expect((await older.until((each) => each.type === "watch_result" && each.opId === "plan-1", WAIT_MS)).frame).toEqual({
      type: "watch_result",
      opId: "plan-1",
      outcome: "done",
    });
    const off = await listedWith(older, (list) => planOf(list)?.state === "paused");
    expect(headsUpOf(off)).toMatchObject({ watch: true, state: "active", plan: false });
    const current = await listedWith(device, (list) => planOf(list)?.state === "paused");
    expect(headsUpOf(current)?.state).toBe("active");
    for (const routine of current.routines) {
      expect(routine.watch).toBeUndefined();
      expect(routine.plan).toBeUndefined();
      expect(routine.cadence).toBeUndefined();
      expect(routine).toMatchObject({ look: true, origin: "default" });
    }
    expect(current.watchable).toBeUndefined();

    older.send({ type: "watch_set", opId: "plan-2", on: true, plan: true });
    await older.until((each) => each.type === "watch_result" && each.opId === "plan-2", WAIT_MS);
    const on = await listedWith(older, (list) => planOf(list)?.state === "active" && headsUpOf(list)?.plan === undefined);
    expect(headsUpOf(on)).toMatchObject({ watch: true, state: "active" });
    expect(cards()).toBe(before);
  });

  it("is refused as malformed from a connection below the minor that has the plan switch", { timeout: FLOW_MS }, async () => {
    const person = new TestPerson();
    const device = await connect(person.name);
    await device.open(0, 124);
    device.send({ type: "watch_set", opId: "plan-1", on: true, plan: false } as never);
    await device.until((each) => each.type === "error" && each.code === "malformed", WAIT_MS);
  });
});
