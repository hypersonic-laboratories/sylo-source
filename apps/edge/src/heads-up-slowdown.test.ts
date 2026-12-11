// A person who says their Heads-ups come too often, in workerd, in the lab mode: the turn's `sylo schedule update` to fewer times opens a look card (the Heads-up still only
// looks, so a device signs it with its background key and no tap, and presence never asks for the person), the signed routine keeps the shortened times, and
// `sylo schedule pause` leaves it paused with no next run, so nothing of it is sent until they ask for it back. The model is scripted; the real key-release Worker is bound.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { HEADS_UP_TITLE } from "@sylo/loop/routine-defaults";
import { type Scripted, scriptedModel } from "@sylo/loop/testing";
import type { RoutineCardFrame, RoutinesFrame } from "@sylo/protocol/client/frames";
import { LOOK_MINOR } from "@sylo/protocol/client/watch";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Sylo } from "./sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

const keyRelease = (env as unknown as { readonly KEYRELEASE: Fetcher }).KEYRELEASE;
const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };
const stubOf = (name: string): DurableObjectStub<Sylo> => modes.SYLO.get(modes.SYLO.idFromName(name));
const WAIT_MS = 15_000;
const FLOW_MS = 60_000;

afterEach(() => {
  vi.restoreAllMocks();
  model.streamFn = undefined;
});

/** A lab account whose first session opens the two look cards; the Heads-up's shift is 7 minutes, so its times are 10:07 to 20:07. */
async function setUp() {
  const person = new TestPerson();
  const backend = new TestBackend(person);
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) =>
    String(input instanceof Request ? input.url : input).startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(new Request(input, init)) : real(input, init),
  );
  await keyRelease.fetch("https://keyrelease.internal/test/up");
  await runInDurableObject(stubOf(person.name), (_instance, state) => state.storage.kv.put("watch.jitter", 7));
  const device = await connect(person.name, modes);
  device.send({ type: "hello", minor: LOOK_MINOR, afterSeq: 0, client: "test/1.0", zone: "UTC", locale: "en-GB" });
  const welcome = (await device.drain()).find((frame) => frame.type === "welcome" || frame.type === "rekey");
  const activationKey = welcome?.type === "welcome" || welcome?.type === "rekey" ? welcome.activationKey : undefined;
  if (activationKey === undefined) {
    throw new Error("no activation key");
  }
  const { id: _, ...session } = person.session(activationKey);
  device.send(session);
  await device.drain();
  return { person, backend, device };
}

type World = Awaited<ReturnType<typeof setUp>>;

const cardsOf = (device: Device): RoutineCardFrame[] =>
  device.arrivals.flatMap(({ frame }) => (frame.type === "card" && frame.kind === "routine" ? [frame] : []));

/** Signs a card as the app signs a look card: the background key, no tap, and the deposit. */
function signLook(world: World, card: RoutineCardFrame): string {
  const routine = world.person.routineIntent(card, { look: true });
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

const presenceOf = (device: Device): string | undefined => device.arrivals.flatMap(({ frame }) => (frame.type === "presence" ? [frame.state] : [])).at(-1);

describe("a Heads-up the person asks to slow down or stop, in the lab mode", { timeout: FLOW_MS }, () => {
  it("slows to three times with a look card signed with no tap, then pauses with no next run", async () => {
    const world = await setUp();
    const { device } = world;
    const defaults = await vi.waitFor(
      () => {
        const open = cardsOf(device).filter((card) => card.state === "open");
        if (open.length < 2) {
          throw new Error("not arrived yet");
        }
        return open;
      },
      { timeout: WAIT_MS },
    );
    const headsUp = defaults.find((card) => card.title === HEADS_UP_TITLE);
    if (headsUp === undefined) {
      throw new Error("no Heads-up card");
    }
    expect(headsUp.schedule).toMatchObject({ at: [607, 727, 847, 967, 1087, 1207] });
    const id = signLook(world, headsUp);
    await listedWith(device, (list) => list.routines.some((routine) => routine.routine === id));

    const replies: Scripted[] = [
      { commands: [`sylo schedule update --id ${id} --at 10:07 --at 14:07 --at 18:07`] },
      { text: ["I've cut your heads-ups to three a day (10:07, 14:07 and 18:07). Ask me for more, or for the old times back."] },
    ];
    const turns = scriptedModel(replies);
    model.streamFn = turns.streamFn;
    const before = cardsOf(device).length;
    device.send({ type: "send", clientMessageId: "slow", text: "you send me too many heads-ups, slow down" });
    const change = await vi.waitFor(
      () => {
        const found = cardsOf(device)
          .slice(before)
          .find((card) => card.state === "open" && card.routine === id);
        if (found === undefined) {
          throw new Error("not arrived yet");
        }
        return found;
      },
      { timeout: WAIT_MS },
    );
    // Still only a look: a device signs it with the background key and no tap, as for the seed, and the person is not asked for anything.
    expect(change).toMatchObject({ look: true, routine: id, title: HEADS_UP_TITLE });
    expect(change.schedule).toMatchObject({ tz: "UTC", at: [607, 847, 1087] });
    expect(change.allow).toBeUndefined();
    expect(device.arrivals.some(({ frame }) => frame.type === "presence" && frame.state === "needs-you")).toBe(false);
    signLook(world, change);
    const slowed = await listedWith(device, (list) => list.routines.some((routine) => routine.routine === id && routine.schedule.at.length === 3));
    expect(slowed.routines.find((routine) => routine.routine === id)).toMatchObject({ state: "active", look: true, schedule: { at: [607, 847, 1087] } });
    await vi.waitFor(() => expect(["idle", "needs-you"]).toContain(presenceOf(device)), { timeout: WAIT_MS });

    // "stop these": paused, not cancelled; it has no next run, so no run of it is asked for until it is resumed.
    const calls = turns.calls.length;
    replies.push(...Array.from({ length: Math.max(0, calls - replies.length) }, (): Scripted => ({ text: ["Noted."] })));
    replies.push({ commands: [`sylo schedule pause --id ${id}`] }, { text: ["Paused your heads-ups. Say the word and I'll start them again."] });
    device.send({ type: "send", clientMessageId: "stop", text: "stop these" });
    const paused = await listedWith(device, (list) => list.routines.some((routine) => routine.routine === id && routine.state === "paused"));
    expect(paused.routines.find((routine) => routine.routine === id)?.next).toBeUndefined();
    const row = await runInDurableObject(stubOf(world.person.name), (_instance, state) =>
      state.storage.sql.exec("SELECT state, next FROM routines WHERE routine = ?", id).one(),
    );
    expect(row).toMatchObject({ state: "paused", next: null });
    await runInDurableObject(stubOf(world.person.name), (instance) => instance.alarm());
    const runs = await runInDurableObject(stubOf(world.person.name), (_instance, state) =>
      Number(state.storage.sql.exec("SELECT count(*) AS n FROM routine_runs WHERE routine = ?", id).one().n),
    );
    expect(runs).toBe(0);
  });
});
