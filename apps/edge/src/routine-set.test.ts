// A device changes a routine itself (client protocol, rule 992), in workerd with the real key-release Worker bound: the intent it signed for the schedule the routine
// now has, with the words that changed, is checked against what the desk keeps and becomes the routine's root, in place of the one before. A paused routine stays
// paused, a default stays a default, and the list carries the words the person reads. Refusals leave the routine as it was.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import {
  HEADS_UP_INSTRUCTIONS,
  HEADS_UP_TITLE,
  MORNING_PLAN_INSTRUCTIONS,
  MORNING_PLAN_TITLE,
  REPLACED_HEADS_UP,
  REPLACED_MORNING_PLAN,
} from "@sylo/loop/routine-defaults";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { RoutineCardFrame, RoutineSetResultFrame, RoutinesFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { ROUTINE_SET_MINOR } from "@sylo/protocol/client/watch";
import { afterEach, describe, expect, it, vi } from "vitest";
import { syloStub } from "./sylo.ts";
import { IDLE_TAIL_MS } from "./sylo-timing.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";
import { disconnect } from "./test-disconnect.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

const keyRelease = (env as unknown as { readonly KEYRELEASE: Fetcher }).KEYRELEASE;
const WAIT_MS = 15_000;
const FLOW_MS = 60_000;
const SCOPES = ["connectors", "conversation", "core", "profile"];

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

/** The words a routine is listed with in the lists that arrived after `mark` (an index into the device's arrivals), waiting until `words` is among them. */
async function listedAfter(device: Device, mark: number, routine: string, words: string): Promise<void> {
  await vi.waitFor(
    () => {
      const lists = device.arrivals.slice(mark).flatMap(({ frame }) => (frame.type === "routines" ? [frame] : []));
      expect(lists.map((each) => listedOf(each, routine)?.instructions)).toContain(words);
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

/** A person whose two defaults are signed and listed, at the minor that lets a device change a routine itself. */
async function arrive(): Promise<World> {
  const person = new TestPerson();
  const backend = new TestBackend(person);
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) =>
    String(input instanceof Request ? input.url : input).startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(new Request(input, init)) : real(input, init),
  );
  await keyRelease.fetch("https://keyrelease.internal/test/up");
  const device = await connect(person.name);
  device.send({ type: "hello", minor: ROUTINE_SET_MINOR, afterSeq: 0, client: "test/1.0", zone: "UTC", locale: "en-GB" });
  const activationKey = activationKeyOf(await device.drain());
  device.send(sessionFor(person, activationKey));
  await device.drain();
  const cards = await vi.waitFor(
    () => {
      const open = device.arrivals.flatMap(({ frame }) => (frame.type === "card" && frame.kind === "routine" && frame.state === "open" ? [frame] : []));
      if (open.length < 2) {
        throw new Error("not arrived yet");
      }
      return open;
    },
    { timeout: WAIT_MS },
  );
  const sign = (title: string): string => {
    const card = cards.find((each: RoutineCardFrame) => each.title === title);
    if (card === undefined) {
      throw new Error(`no card titled ${title}`);
    }
    const routine = person.routineIntent(card, { look: true });
    backend.putDeposit(person, routine);
    device.send({ type: "routine_intent", intent: routine.intent, cardId: card.cardId });
    return routine.routine;
  };
  const plan = sign(MORNING_PLAN_TITLE);
  const headsup = sign(HEADS_UP_TITLE);
  await listedWith(device, (list) => list.routines.length === 2 && list.routines.every((routine) => routine.instructions !== undefined));
  return { person, backend, device, activationKey, plan, headsup };
}

const latestList = (device: Device): RoutinesFrame =>
  device.arrivals.flatMap(({ frame }) => (frame.type === "routines" ? [frame] : [])).at(-1) as RoutinesFrame;
/** The root a page opened now would start from: the routine's `root` in the newest list this device holds. */
const rootOf = (world: World, routine: string): string => latestList(world.device).routines.find((each) => each.routine === routine)?.root ?? "";

/**
 * What a device sends to change `routine` from the root it started from (`replaces`, the newest list's unless given): with `schedule`, an intent signed for it; without,
 * the words alone, which sign nothing.
 */
function setFrame(
  world: World,
  routine: string,
  change: {
    readonly schedule?: { tz: string; at: number[]; days?: number[] };
    readonly look?: boolean;
    readonly scopes?: readonly string[];
    readonly routine?: string;
    readonly title?: string;
    readonly instructions?: string;
    readonly replaces?: string | undefined;
    readonly from?: Device;
  },
) {
  const signed =
    change.schedule === undefined
      ? undefined
      : world.person.routineIntent(
          { schedule: change.schedule, scopes: change.scopes ?? SCOPES, routine: change.routine ?? routine },
          change.look === false ? {} : { look: true as const },
        );
  if (signed !== undefined) {
    world.backend.putDeposit(world.person, signed);
  }
  return {
    signed,
    frame: {
      type: "routine_set" as const,
      opId: `set-${crypto.randomUUID().slice(0, 8)}`,
      routine,
      replaces: change.replaces ?? rootOf({ ...world, device: change.from ?? world.device }, routine),
      ...(signed === undefined ? {} : { intent: signed.intent }),
      ...(change.title === undefined ? {} : { title: change.title }),
      ...(change.instructions === undefined ? {} : { instructions: change.instructions }),
    },
  };
}

async function answer(device: Device, opId: string): Promise<RoutineSetResultFrame> {
  const { frame } = await device.until((each) => each.type === "routine_set_result" && each.opId === opId, WAIT_MS);
  return frame as RoutineSetResultFrame;
}

/** The stickers the backend's book holds, as the person's device opens it. */
function earnedIds(world: World): string[] {
  const [record] = world.backend.recordsOf(world.person).filter((kept) => kept.kind === "stickers" && kept.deleted !== true);
  if (record === undefined) {
    return [];
  }
  const ctx = { use: "record", scope: "core", kind: "stickers", id: record.id, version: record.version } as const;
  return Object.keys((JSON.parse(world.person.open("core", ctx, record.envelope)) as { earned: Record<string, unknown> }).earned);
}

/** Waits until the book holds `id`, and answers what it holds then. */
function earns(world: World, id: string): Promise<string[]> {
  return vi.waitFor(
    () => {
      const earned = earnedIds(world);
      expect(earned).toContain(id);
      return earned;
    },
    { timeout: WAIT_MS },
  );
}

/**
 * Keeps a note and waits for its sticker: every award queued before it is written by then, so what the book holds after it is all that came
 * before (a routine sticker the two defaults would have earned included).
 */
function noted(world: World): Promise<string[]> {
  world.device.send({ type: "note_add", opId: crypto.randomUUID(), text: "Takes tea with milk" });
  return earns(world, "mem-noted");
}

const listedOf = (list: RoutinesFrame, routine: string) => list.routines.find((each) => each.routine === routine);

describe("a device changes a routine itself", () => {
  it("lists the words of each routine, then keeps a new schedule, title and words as the routine, a default still", { timeout: FLOW_MS }, async () => {
    const world = await arrive();
    const first = listedOf(await listedWith(world.device, (held) => held.routines.length === 2), world.plan);
    expect(first).toMatchObject({ title: MORNING_PLAN_TITLE, origin: "default", look: true });
    expect(first?.instructions).toMatch(/lay out my day/i);
    const { signed, frame } = setFrame(world, world.plan, {
      schedule: { tz: "UTC", at: [480, 1080], days: [1, 2, 3, 4, 5] },
      title: "Workday plan",
      instructions: "Just my calendar, please.",
    });
    if (signed === undefined) {
      throw new Error("no intent signed");
    }
    world.device.send(frame);
    expect(await answer(world.device, frame.opId)).toEqual({ type: "routine_set_result", opId: frame.opId, outcome: "done" });
    const list = await listedWith(world.device, (each) => listedOf(each, world.plan)?.title === "Workday plan");
    expect(listedOf(list, world.plan)).toMatchObject({
      title: "Workday plan",
      instructions: "Just my calendar, please.",
      schedule: { tz: "UTC", at: [480, 1080], days: [1, 2, 3, 4, 5] },
      state: "active",
      origin: "default",
      look: true,
      root: encodeBase64url(signed.id),
    });
    expect(list.routines).toHaveLength(2);
    expect(listedOf(list, world.plan)?.next).toBeGreaterThan(Date.now());
    // the slot stays seeded and is the same routine: nothing is offered again
    const slot = await runInDurableObject(
      syloStub(env, world.person.name),
      (_instance, state) => state.storage.sql.exec("SELECT slot FROM routines WHERE routine = ?", world.plan).one().slot,
    );
    expect(slot).toBe("plan");
    // the weekly and monthly briefs, never signed here, wait on their own cards
    expect(
      await runInDurableObject(syloStub(env, world.person.name), (_instance, state) =>
        Number(state.storage.sql.exec("SELECT count(*) AS n FROM routine_cards WHERE state = 'open' AND slot IN ('plan', 'headsup')").one().n),
      ),
    ).toBe(0);
  });

  it("changes the schedule alone, keeping the words it has", { timeout: FLOW_MS }, async () => {
    const world = await arrive();
    const before = listedOf(await listedWith(world.device, (held) => held.routines.length === 2), world.headsup);
    const { frame } = setFrame(world, world.headsup, { schedule: { tz: "UTC", at: [600, 900] } });
    world.device.send(frame);
    expect((await answer(world.device, frame.opId)).outcome).toBe("done");
    const list = await listedWith(world.device, (each) => listedOf(each, world.headsup)?.schedule.at.length === 2);
    expect(listedOf(list, world.headsup)).toMatchObject({ title: HEADS_UP_TITLE, instructions: before?.instructions, schedule: { tz: "UTC", at: [600, 900] } });
  });

  it("changes the words alone, keeping the schedule it has", { timeout: FLOW_MS }, async () => {
    const world = await arrive();
    const before = listedOf(await listedWith(world.device, (held) => held.routines.length === 2), world.plan);
    const logged = vi.spyOn(console, "log");
    const { frame } = setFrame(world, world.plan, { instructions: "Only the weather." });
    expect(frame).not.toHaveProperty("intent");
    world.device.send(frame);
    expect((await answer(world.device, frame.opId)).outcome).toBe("done");
    const list = await listedWith(world.device, (each) => listedOf(each, world.plan)?.instructions === "Only the weather.");
    // nothing was signed, so the root, the schedule and the next time are the ones it had, and no root awaits a cancel
    expect(listedOf(list, world.plan)).toMatchObject({ title: MORNING_PLAN_TITLE, schedule: before?.schedule, root: before?.root, intent: before?.intent });
    expect(listedOf(list, world.plan)?.replaced).toBeUndefined();
    // an edit reports as an edit and never as a signing
    const lines = logged.mock.calls.map((args) => args.map(String).join(" "));
    expect(lines.some((line) => line.includes("routine.set"))).toBe(true);
    expect(lines.some((line) => line.includes("routine.signed"))).toBe(false);
  });

  it("counts a change from a page as an edit, not a signing, and lists the root it replaced until its cancel is recorded", { timeout: FLOW_MS }, async () => {
    const world = await arrive();
    const before = listedOf(await listedWith(world.device, (held) => held.routines.length === 2), world.headsup);
    const logged = vi.spyOn(console, "log");
    const { signed, frame } = setFrame(world, world.headsup, { schedule: { tz: "UTC", at: [600, 900] } });
    world.device.send(frame);
    expect((await answer(world.device, frame.opId)).outcome).toBe("done");
    const lines = logged.mock.calls.map((args) => args.map(String).join(" "));
    expect(lines.some((line) => line.includes("routine.set"))).toBe(true);
    expect(lines.some((line) => line.includes("routine.signed"))).toBe(false);
    // it stays listed with the new root, however the answer reached the device: the device that lost its connection now reads the same list
    const list = await listedWith(world.device, (each) => listedOf(each, world.headsup)?.root === encodeBase64url(signed?.id ?? new Uint8Array()));
    expect(listedOf(list, world.headsup)?.replaced).toEqual([before?.root]);
    const other = await connect(world.person.name);
    other.send({ type: "hello", minor: ROUTINE_SET_MINOR, afterSeq: 0, client: "test/1.0", zone: "UTC" });
    await other.drain();
    other.send(sessionFor(world.person, world.activationKey));
    await other.drain();
    const second = await listedWith(other, (each) => listedOf(each, world.headsup)?.replaced !== undefined);
    expect(listedOf(second, world.headsup)?.replaced).toEqual([before?.root]);
    // a connection below 145 is not sent what it would refuse
    const older = await connect(world.person.name);
    older.send({ type: "hello", minor: ROUTINE_SET_MINOR - 1, afterSeq: 0, client: "test/1.0" });
    await older.drain();
    older.send(sessionFor(world.person, world.activationKey));
    await older.drain();
    const oldList = await listedWith(older, (each) => each.routines.length === 2);
    expect(oldList.routines.every((routine) => routine.replaced === undefined)).toBe(true);
    // once the cancel for the old root is recorded it is no longer listed
    await keyRelease.fetch("https://keyrelease.internal/test/up");
    const cancelled = await syloStub(env, world.person.name).fetch(
      new Request(`https://edge.example.com/v1/cancel/${encodeBase64url(world.person.account)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ cancel: encodeBase64url(world.person.cancel({ intent: decodeBase64url(before?.root ?? "") ?? new Uint8Array() })) }),
      }),
    );
    expect(cancelled.status).toBeLessThan(500);
  });

  it("refuses a change from a page that is out of date as stale, and puts nothing back that another device changed", { timeout: FLOW_MS }, async () => {
    const world = await arrive();
    const opened = listedOf(await listedWith(world.device, (held) => held.routines.length === 2), world.headsup);
    // the laptop moves the time while the phone's page is open
    const laptop = setFrame(world, world.headsup, { schedule: { tz: "UTC", at: [540] } });
    world.device.send(laptop.frame);
    expect((await answer(world.device, laptop.frame.opId)).outcome).toBe("done");
    // the phone presses Done from the page it opened: the old schedule signed for it, with the root it started from
    const phone = setFrame(world, world.headsup, { schedule: opened?.schedule as never, replaces: opened?.root, title: "Phone title" });
    world.device.send(phone.frame);
    expect(await answer(world.device, phone.frame.opId)).toEqual({ type: "routine_set_result", opId: phone.frame.opId, outcome: "refused", code: "stale" });
    // words alone from that page are stale too
    const typo = setFrame(world, world.headsup, { instructions: "A typo fixed", replaces: opened?.root });
    world.device.send(typo.frame);
    expect(await answer(world.device, typo.frame.opId)).toMatchObject({ outcome: "refused", code: "stale" });
    // the routine is as the laptop left it
    const now = listedOf(latestList(world.device), world.headsup);
    expect(now).toMatchObject({ schedule: { tz: "UTC", at: [540] }, root: encodeBase64url(laptop.signed?.id ?? new Uint8Array()), title: HEADS_UP_TITLE });
    expect(now?.instructions).toBe(opened?.instructions);
  });

  it("refuses to put back a root it replaced and a cancel has not reached yet", { timeout: FLOW_MS }, async () => {
    const world = await arrive();
    const original = listedOf(await listedWith(world.device, (held) => held.routines.length === 2), world.headsup);
    const first = setFrame(world, world.headsup, { schedule: { tz: "UTC", at: [540] } });
    world.device.send(first.frame);
    expect((await answer(world.device, first.frame.opId)).outcome).toBe("done");
    // a device holding the first intent's bytes (the signature still verifies: nothing cancelled it) sends it again over the current root
    const replay = { ...first.frame, opId: "replay-1", replaces: rootOf(world, world.headsup) };
    const second = setFrame(world, world.headsup, { schedule: { tz: "UTC", at: [600] } });
    world.device.send(second.frame);
    expect((await answer(world.device, second.frame.opId)).outcome).toBe("done");
    world.device.send({ ...replay, opId: "replay-2", replaces: rootOf(world, world.headsup) });
    expect(await answer(world.device, "replay-2")).toMatchObject({ outcome: "refused", code: "stale" });
    expect(listedOf(latestList(world.device), world.headsup)?.schedule).toMatchObject({ at: [600] });
    expect(original?.root).not.toBe(rootOf(world, world.headsup));
  });

  it("keeps a paused routine paused, with no next time", { timeout: FLOW_MS }, async () => {
    const world = await arrive();
    world.device.send({ type: "routine_pause", routine: world.plan, paused: true });
    await listedWith(world.device, (held) => listedOf(held, world.plan)?.state === "paused");
    const { frame } = setFrame(world, world.plan, { schedule: { tz: "UTC", at: [510] } });
    world.device.send(frame);
    expect((await answer(world.device, frame.opId)).outcome).toBe("done");
    const list = await listedWith(world.device, (each) => listedOf(each, world.plan)?.schedule.at[0] === 510);
    expect(listedOf(list, world.plan)).toMatchObject({ state: "paused" });
    expect(listedOf(list, world.plan)?.next).toBeUndefined();
  });

  it("refuses an intent for another routine, other scopes, or a different look mark, and changes nothing", { timeout: FLOW_MS }, async () => {
    const world = await arrive();
    const before = listedOf(await listedWith(world.device, (held) => held.routines.length === 2), world.plan);
    for (const [change, code] of [
      [{ routine: world.headsup }, "wrong_routine"],
      [{ scopes: ["conversation", "core"] }, "wrong_routine"],
      [{ look: false }, "wrong_routine"],
    ] as const) {
      const { frame } = setFrame(world, world.plan, { ...change, schedule: { tz: "UTC", at: [480] }, title: "Changed" });
      world.device.send(frame);
      expect(await answer(world.device, frame.opId)).toEqual({ type: "routine_set_result", opId: frame.opId, outcome: "refused", code });
    }
    // An intent that is no intent at all is refused too, with the code the check gives.
    const { frame: garbled } = setFrame(world, world.plan, { schedule: { tz: "UTC", at: [480] } });
    world.device.send({ ...garbled, intent: "AAAA" });
    expect(await answer(world.device, garbled.opId)).toMatchObject({ outcome: "refused" });
    const after = listedOf(world.device.arrivals.flatMap(({ frame }) => (frame.type === "routines" ? [frame] : [])).at(-1) as RoutinesFrame, world.plan);
    expect(after).toMatchObject({ title: before?.title, instructions: before?.instructions, root: before?.root, schedule: before?.schedule });
  });

  it("refuses a routine it does not keep, and one that is stopping", { timeout: FLOW_MS }, async () => {
    const world = await arrive();
    const unknown = setFrame(world, "u".repeat(22), { routine: "u".repeat(22), schedule: { tz: "UTC", at: [480] }, replaces: "r".repeat(43) });
    world.device.send(unknown.frame);
    expect(await answer(world.device, unknown.frame.opId)).toMatchObject({ outcome: "refused", code: "unknown_routine" });
    await runInDurableObject(syloStub(env, world.person.name), (_instance, state) => {
      state.storage.sql.exec("UPDATE routines SET state = 'stopping', next = NULL WHERE routine = ?", world.headsup);
    });
    const stopping = setFrame(world, world.headsup, { schedule: { tz: "UTC", at: [480] } });
    world.device.send(stopping.frame);
    expect(await answer(world.device, stopping.frame.opId)).toMatchObject({ outcome: "refused", code: "stopping" });
  });

  it("refuses while no keys are held, because the words are sealed", { timeout: FLOW_MS }, async () => {
    const world = await arrive();
    await disconnect(world.person.name, [world.device]);
    await runInDurableObject(syloStub(env, world.person.name), (instance) => instance.settleKeys(Date.now() + IDLE_TAIL_MS + 1000));
    const asleep = await connect(world.person.name);
    asleep.send({ type: "hello", minor: ROUTINE_SET_MINOR, afterSeq: 0, client: "test/1.0" });
    await asleep.drain();
    const { frame } = setFrame(world, world.plan, { schedule: { tz: "UTC", at: [480] } });
    asleep.send(frame);
    expect(await answer(asleep, frame.opId)).toMatchObject({ outcome: "refused", code: "locked" });
  });

  it("is refused by a connection below the minor that carries it", { timeout: FLOW_MS }, async () => {
    const world = await arrive();
    const older = await connect(world.person.name);
    older.send({ type: "hello", minor: ROUTINE_SET_MINOR - 1, afterSeq: 0, client: "test/1.0" });
    await older.drain();
    older.send(sessionFor(world.person, world.activationKey));
    await older.drain();
    const { frame } = setFrame(world, world.plan, { schedule: { tz: "UTC", at: [480] } });
    older.send(frame);
    await older.until((each) => each.type === "error" && each.code === "unknown_frame", WAIT_MS);
    const list = older.arrivals.flatMap(({ frame: each }) => (each.type === "routines" ? [each] : [])).at(-1);
    expect(list?.routines.every((routine) => routine.instructions === undefined)).toBe(true);
  });
});

describe("the two that come with Sylo are not the person's routines", () => {
  it("earn no sticker when Sylo sets them up", { timeout: FLOW_MS }, async () => {
    const world = await arrive();
    const earned = await noted(world);
    expect(earned).not.toContain("day-routine");
  });

  it("count once the person changes the words of one, and only then", { timeout: FLOW_MS }, async () => {
    const world = await arrive();
    expect(await noted(world)).not.toContain("day-routine");
    const { frame } = setFrame(world, world.plan, { instructions: "Only the weather." });
    world.device.send(frame);
    expect((await answer(world.device, frame.opId)).outcome).toBe("done");
    await earns(world, "day-routine");
  });

  it("count once the person changes the times of one", { timeout: FLOW_MS }, async () => {
    const world = await arrive();
    expect(await noted(world)).not.toContain("day-routine");
    const { frame } = setFrame(world, world.headsup, { schedule: { tz: "UTC", at: [600, 900] } });
    world.device.send(frame);
    expect((await answer(world.device, frame.opId)).outcome).toBe("done");
    await earns(world, "day-routine");
  });
});

describe("a Morning plan signed with its first words", () => {
  // every wording a Morning plan was ever seeded with, not only the latest: an account made at any point holds the one it was given
  it.each(REPLACED_MORNING_PLAN.map((words, index) => [index, words] as const))(
    "is given the plain words at the next session when the person never changed it (seeded wording %i)",
    { timeout: FLOW_MS },
    async (_index, old) => {
      const world = await arrive();
      // as an account made before the plain words has it: the old words stand, and nothing of the person's is recorded
      const { frame } = setFrame(world, world.plan, { instructions: old });
      world.device.send(frame);
      expect((await answer(world.device, frame.opId)).outcome).toBe("done");
      await listedWith(world.device, (each) => listedOf(each, world.plan)?.instructions === old);
      await runInDurableObject(syloStub(env, world.person.name), (_instance, state) => state.storage.kv.delete("defaults.touched"));
      // only a list sent after this session counts: the first list of all held the default words too
      const mark = world.device.arrivals.length;
      world.device.send(sessionFor(world.person, world.activationKey));
      await world.device.drain();
      await listedAfter(world.device, mark, world.plan, MORNING_PLAN_INSTRUCTIONS);
    },
  );

  // `defaults.touched` records any change of the person's, its times too; only words that are exactly a wording Sylo seeded say they never changed the words
  it("is given the plain words when the person changed its times but never its words", { timeout: FLOW_MS }, async () => {
    const world = await arrive();
    const old = REPLACED_MORNING_PLAN.at(-1) ?? "";
    const { frame } = setFrame(world, world.plan, { instructions: old });
    world.device.send(frame);
    expect((await answer(world.device, frame.opId)).outcome).toBe("done");
    await runInDurableObject(syloStub(env, world.person.name), (_instance, state) => state.storage.kv.delete("defaults.touched"));
    const times = setFrame(world, world.plan, { schedule: { tz: "UTC", at: [480] } }).frame;
    world.device.send(times);
    expect((await answer(world.device, times.opId)).outcome).toBe("done");
    expect(await runInDurableObject(syloStub(env, world.person.name), (_instance, state) => state.storage.kv.get("defaults.touched"))).toEqual(["plan"]);
    await listedWith(world.device, (each) => listedOf(each, world.plan)?.instructions === old && listedOf(each, world.plan)?.schedule.at[0] === 480);
    // only a list sent after this session counts: the first list of all held the default words too
    const mark = world.device.arrivals.length;
    world.device.send(sessionFor(world.person, world.activationKey));
    await world.device.drain();
    await listedAfter(world.device, mark, world.plan, MORNING_PLAN_INSTRUCTIONS);
    expect(listedOf(latestList(world.device), world.plan)?.schedule.at).toEqual([480]);
  });

  it("is freshened once: the next session leaves the routine's record as it is", { timeout: FLOW_MS }, async () => {
    const world = await arrive();
    const old = REPLACED_MORNING_PLAN[0] ?? "";
    const { frame } = setFrame(world, world.plan, { instructions: old });
    world.device.send(frame);
    expect((await answer(world.device, frame.opId)).outcome).toBe("done");
    await runInDurableObject(syloStub(env, world.person.name), (_instance, state) => state.storage.kv.delete("defaults.touched"));
    world.device.send(sessionFor(world.person, world.activationKey));
    await world.device.drain();
    await listedWith(world.device, (each) => listedOf(each, world.plan)?.instructions === MORNING_PLAN_INSTRUCTIONS);
    const recordOf = () =>
      runInDurableObject(syloStub(env, world.person.name), (_instance, state) =>
        state.storage.sql
          .exec("SELECT record FROM routines WHERE slot = 'plan'")
          .toArray()
          .map((row) => String(row.record)),
      );
    const once = await recordOf();
    world.device.send(sessionFor(world.person, world.activationKey));
    await world.device.drain();
    await noted(world);
    expect(await recordOf()).toEqual(once);
    expect(listedOf(latestList(world.device), world.plan)?.instructions).toBe(MORNING_PLAN_INSTRUCTIONS);
  });

  // the Heads-up looked at mail and a calendar alone; an account that never changed its words is given the ones that look at notes and to-dos too
  it.each(REPLACED_HEADS_UP.map((words, index) => [index, words] as const))(
    "gives a Heads-up that still holds its first words the ones that also look at notes and to-dos (seeded wording %i)",
    { timeout: FLOW_MS },
    async (_index, old) => {
      const world = await arrive();
      const { frame } = setFrame(world, world.headsup, { instructions: old });
      world.device.send(frame);
      expect((await answer(world.device, frame.opId)).outcome).toBe("done");
      await listedWith(world.device, (each) => listedOf(each, world.headsup)?.instructions === old);
      await runInDurableObject(syloStub(env, world.person.name), (_instance, state) => state.storage.kv.delete("defaults.touched"));
      const mark = world.device.arrivals.length;
      world.device.send(sessionFor(world.person, world.activationKey));
      await world.device.drain();
      await listedAfter(world.device, mark, world.headsup, HEADS_UP_INSTRUCTIONS);
    },
  );

  it("keeps the words the person wrote", { timeout: FLOW_MS }, async () => {
    const world = await arrive();
    const { frame } = setFrame(world, world.plan, { instructions: "Only the weather." });
    world.device.send(frame);
    expect((await answer(world.device, frame.opId)).outcome).toBe("done");
    world.device.send(sessionFor(world.person, world.activationKey));
    await world.device.drain();
    await noted(world);
    expect(listedOf(latestList(world.device), world.plan)?.instructions).toBe("Only the weather.");
  });
});
