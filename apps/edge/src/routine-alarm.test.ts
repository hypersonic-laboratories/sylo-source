// The routine desk's alarm against real Durable Object storage, with a host that stands in for the rest of your Sylo: registering a routine
// with the backend backs off and stops for a refusal that can't change, one occurrence is handed to the runs once however the routine is
// paused, resumed or changed around its minute, settled cards go after a month, and a pass reads the cancel records once.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { dueCheck } from "@sylo/protocol/keyrelease/schedule";
import { expect, it, vi } from "vitest";
import { SETTLED_CARD_MS } from "./approvals.ts";
import { cancelRecords } from "./cancels.ts";
import { type RegisterAnswer, RoutineDesk, type RoutineHost } from "./routines.ts";
import { syloStub } from "./sylo.ts";

const DAY = 86_400_000;
/** 09:00 UTC on a Wednesday: the routine's time. */
const OCC = Date.UTC(2026, 9, 21, 9, 0);

interface Calls {
  register: number;
  readonly due: number[];
  readonly frames: ServerFrame[];
  answer: RegisterAnswer;
  /** The words the desk sealed, as text, in order. */
  readonly sealed: string[];
  /** What the background check of an intent answers, when a test sets it: a refusal's code. */
  verifyCode?: string;
}

function deskOn(storage: DurableObjectStorage, clock: { now: number }, calls: Calls, over: Partial<RoutineHost> = {}): RoutineDesk {
  const host: RoutineHost = {
    storage,
    log: () => undefined,
    keys: {
      decodeObject: () => ({ ok: false, code: "malformed" }),
      verifyBackground: async () => ({ ok: false, code: calls.verifyCode ?? "malformed" }),
      encodeAllowances: () => ({ ok: false, code: "invalid_object" }),
      listedEpochs: () => [],
      unlocked: true,
      seal: (_context, bytes) => {
        calls.sealed.push(new TextDecoder().decode(bytes));
        return new Uint8Array();
      },
      sealToWait: () => new Uint8Array(),
      sealWaiting: () => ({ ok: false, code: "malformed" }),
      open: () => new TextEncoder().encode(JSON.stringify({ title: "Brief", instructions: "Weather" })),
    },
    heads: async () => [],
    now: () => clock.now,
    ready: () => true,
    broadcast: (frame) => calls.frames.push(frame),
    sendTo: () => undefined,
    changed: () => undefined,
    register: async () => {
      calls.register += 1;
      return calls.answer;
    },
    say: async () => undefined,
    due: (_routine, occurrence) => void calls.due.push(occurrence),
    toRun: async () => false,
    toTurns: () => undefined,
    serialize: (task) => task(),
    wakeAt: () => undefined,
    failed: (error) => {
      throw error;
    },
    ...over,
  };
  const desk = new RoutineDesk(host);
  storage.sql.exec(
    `INSERT INTO routines (routine, root, root_id, root_nbf, exp, intent, intent_id, intent_nbf, schedule, scopes, state, next, record, sealed, created_at)
     VALUES ('r1', x'00', 'root', 0, ?, x'00', 'root', 0, ?, '[{"scope":"core","epoch":1}]', 'active', ?, 'routine-x', x'00', 0)`,
    OCC + 365 * DAY,
    JSON.stringify({ tz: "UTC", at: [540] }),
    OCC,
  );
  return desk;
}

function answering(answer: RegisterAnswer): Calls {
  return { register: 0, due: [], frames: [], answer, sealed: [] };
}

/** Lets the registrations the desk started without waiting settle. */
function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 10));
}

function row(storage: DurableObjectStorage): Record<string, SqlStorageValue> {
  return storage.sql.exec("SELECT * FROM routines WHERE routine = 'r1'").one();
}

it("sends an unregistered routine again after a while, not at every alarm, waiting longer each time", async () => {
  await runInDurableObject(syloStub(env, `routine-alarm-${crypto.randomUUID()}`), async (_i, state) => {
    const made = answering({ ok: false, code: "unreachable" });
    const clock = { now: OCC - 10 * 60_000 };
    const desk = deskOn(state.storage, clock, made);
    for (let i = 0; i < 20; i++) {
      clock.now += 1000; // twenty alarms in twenty seconds, as turns drive them
      desk.due(clock.now);
      await settle();
    }
    expect(made.register).toBe(1);
    clock.now += 60_000;
    desk.due(clock.now);
    await settle();
    expect(made.register).toBe(2);
    clock.now += 60_000;
    desk.due(clock.now);
    await settle();
    expect(made.register).toBe(2);
    clock.now += 5 * 60_000;
    made.answer = { ok: true };
    desk.due(clock.now);
    await settle();
    expect(made.register).toBe(3);
    expect(row(state.storage)).toMatchObject({ registered: 1, register_tries: 0 });
    clock.now += DAY;
    desk.due(clock.now);
    await settle();
    expect(made.register).toBe(3);
  });
});

it("stops sending a routine the backend refused for good, and asks a device to sign it again when its intent expired", async () => {
  await runInDurableObject(syloStub(env, `routine-alarm-${crypto.randomUUID()}`), async (_i, state) => {
    const made = answering({ ok: false, code: "intent_refused", detail: "expired" });
    const clock = { now: OCC - 10 * 60_000 };
    const desk = deskOn(state.storage, clock, made);
    desk.due(clock.now);
    await settle();
    for (let i = 0; i < 10; i++) {
      clock.now += DAY;
      desk.due(clock.now);
      await settle();
    }
    expect(made.register).toBe(1);
    expect(row(state.storage)).toMatchObject({ registered: 0, register_refused: "expired" });
    // The way a refusal of the key-release Worker's for an expired intent is shown: a card asking a device to sign the routine again.
    expect(made.frames).toContainEqual(
      expect.objectContaining({ type: "card", kind: "routine", state: "open", routine: "r1", resign: expect.objectContaining({ why: expect.any(String) }) }),
    );
    // The runs ask too before an occurrence: no request goes out for an intent the backend won't take.
    expect(await desk.registered("r1")).toBe(false);
    expect(made.register).toBe(1);
  });
});

it("asks again to sign a routine after a refusal that needs it, but not for a week after the person said Not now", async () => {
  await runInDurableObject(syloStub(env, `routine-alarm-${crypto.randomUUID()}`), async (_i, state) => {
    const made = answering({ ok: false, code: "intent_refused", detail: "expired" });
    const clock = { now: OCC - 10 * 60_000 };
    const desk = deskOn(state.storage, clock, made);
    const opened = (): number => Number(state.storage.sql.exec("SELECT count(*) AS n FROM routine_cards WHERE work = 'resign'").one().n);
    await desk.refused("r1", "intent_refused", "expired", clock.now);
    expect(opened()).toBe(1);
    state.storage.sql.exec("UPDATE routine_cards SET state = 'declined', settled_at = ?", clock.now);
    // two days on, the refusal comes again: the card they turned down is not asked again
    clock.now += 2 * DAY;
    await desk.refused("r1", "intent_refused", "expired", clock.now);
    expect(opened()).toBe(1);
    // a week after their answer it is
    clock.now += 6 * DAY;
    await desk.refused("r1", "intent_refused", "expired", clock.now);
    expect(opened()).toBe(2);
  });
});

it("lists a routine refused for a reason a device can mend as waiting on a device, and keeps sending one refused for a chain the backend lacks", async () => {
  await runInDurableObject(syloStub(env, `routine-alarm-${crypto.randomUUID()}`), async (_i, state) => {
    const made = answering({ ok: false, code: "intent_refused", detail: "wrong_parent" });
    const clock = { now: OCC - 10 * 60_000 };
    const desk = deskOn(state.storage, clock, made);
    desk.due(clock.now);
    await settle();
    expect(row(state.storage)).toMatchObject({ register_refused: "wrong_parent", needs: "deposit" });
    const listed = made.frames.filter((frame) => frame.type === "routines").at(-1);
    expect(listed).toMatchObject({ routines: [{ routine: "r1", needs: "deposit" }] });

    state.storage.sql.exec("UPDATE routines SET register_refused = NULL, register_tries = 0, register_at = NULL, needs = NULL");
    made.answer = { ok: false, code: "intent_refused", detail: "unknown_bundle_head" };
    desk.due(clock.now);
    await settle();
    expect(row(state.storage)).toMatchObject({ register_refused: null, register_tries: 1, needs: null });
    clock.now += DAY;
    desk.due(clock.now);
    await settle();
    expect(made.register).toBe(3);
  });
});

for (const code of ["wrong_key_role", "bad_signature", "wrong_device"]) {
  it(`asks a device to sign again a routine refused ${code}, whose signer is gone, rather than waiting on a deposit nobody can make`, async () => {
    await runInDurableObject(syloStub(env, `routine-alarm-${crypto.randomUUID()}`), async (_i, state) => {
      const made = answering({ ok: false, code: "intent_refused", detail: code });
      const clock = { now: OCC - 10 * 60_000 };
      const desk = deskOn(state.storage, clock, made);
      desk.due(clock.now);
      await settle();
      expect(row(state.storage)).toMatchObject({ register_refused: code, needs: null });
      expect(made.frames).toContainEqual(expect.objectContaining({ type: "card", kind: "routine", state: "open", routine: "r1" }));
      expect(Number(state.storage.sql.exec("SELECT count(*) AS n FROM routine_cards WHERE work = 'resign'").one().n)).toBe(1);
    });
  });
}

it("asks a device to sign again a routine whose occurrence was refused unknown_key, the device that signed it having left the chain", async () => {
  await runInDurableObject(syloStub(env, `routine-alarm-${crypto.randomUUID()}`), async (_i, state) => {
    const made = answering({ ok: true });
    const clock = { now: OCC - 10 * 60_000 };
    const desk = deskOn(state.storage, clock, made);
    await desk.refused("r1", "intent_refused", "unknown_key", clock.now);
    expect(row(state.storage)).toMatchObject({ needs: null });
    expect(Number(state.storage.sql.exec("SELECT count(*) AS n FROM routine_cards WHERE work = 'resign'").one().n)).toBe(1);
  });
});

it("asks a device to sign again, as the keys come, a routine whose signing device left the chain, and only that one", async () => {
  await runInDurableObject(syloStub(env, `routine-alarm-${crypto.randomUUID()}`), async (_i, state) => {
    const made = answering({ ok: true });
    const clock = { now: OCC - 10 * 60_000 };
    const desk = deskOn(state.storage, clock, made);
    const resigns = (): number => Number(state.storage.sql.exec("SELECT count(*) AS n FROM routine_cards WHERE work = 'resign'").one().n);
    // A refusal that says nothing of the signer (here the stand-in's own) asks nobody.
    await desk.recover();
    expect(resigns()).toBe(0);
    made.verifyCode = "unknown_key";
    await desk.recover();
    expect(resigns()).toBe(1);
    expect(made.frames).toContainEqual(expect.objectContaining({ type: "card", kind: "routine", state: "open", routine: "r1" }));
    // The next session's keys find the card still open: it is not asked twice.
    await desk.recover();
    expect(resigns()).toBe(1);
  });
});

it("registers the root again when the renewal the backend refused is cancelled, and the routine runs on its root", async () => {
  await runInDurableObject(syloStub(env, `routine-alarm-${crypto.randomUUID()}`), async (_i, state) => {
    const made = answering({ ok: true });
    const clock = { now: OCC - 10 * 60_000 };
    const desk = deskOn(state.storage, clock, made);
    state.storage.sql.exec("UPDATE routines SET intent_id = 'renewal', register_tries = 1, register_refused = 'wrong_parent'");
    cancelRecords(state.storage);
    state.storage.sql.exec("INSERT INTO cancel_records (names, target) VALUES ('intent', 'renewal')");
    desk.forgetCancelled();
    expect(row(state.storage)).toMatchObject({ intent_id: "root", register_refused: null, register_tries: 0 });
    desk.due(clock.now);
    await settle();
    expect(made.register).toBe(1);
    expect(row(state.storage)).toMatchObject({ registered: 1 });
  });
});

it("hands nothing over before an occurrence's minute and serves it on the minute, the alarm having been set for exactly that time", async () => {
  await runInDurableObject(syloStub(env, `routine-alarm-${crypto.randomUUID()}`), async (_i, state) => {
    const made = answering({ ok: true });
    const woken: number[] = [];
    const clock = { now: OCC - 75_000 };
    const desk = deskOn(state.storage, clock, made, { wakeAt: (time) => void woken.push(time) });
    // An alarm that something else set comes 75 s early: the routine keeps its time and the alarm is set for it again.
    desk.due(clock.now);
    expect(made.due).toEqual([]);
    expect(row(state.storage).next).toBe(OCC);
    expect(woken.at(-1)).toBe(OCC);
    clock.now = OCC - 1;
    desk.due(clock.now);
    expect(made.due).toEqual([]);
    expect(row(state.storage).next).toBe(OCC);
    // On the minute it is handed over, which the key-release check accepts, and the next one's alarm is set.
    clock.now = OCC;
    desk.due(clock.now);
    expect(made.due).toEqual([OCC]);
    expect(row(state.storage).next).toBe(OCC + DAY);
    expect(woken.at(-1)).toBe(OCC + DAY);
    expect(dueCheck({ schedule: { tz: "UTC", at: [540] }, nbf: 0, since: 0, occurrence: OCC, now: OCC }).ok).toBe(true);
  });
});

it("hands one occurrence to the runs once, even if the routine is paused and resumed around its minute", async () => {
  await runInDurableObject(syloStub(env, `routine-alarm-${crypto.randomUUID()}`), async (_i, state) => {
    const made = answering({ ok: true });
    const clock = { now: OCC - 90_000 };
    const desk = deskOn(state.storage, clock, made);
    desk.due(clock.now); // an alarm 90 s early serves nothing
    clock.now = OCC - 30_000;
    desk.pause("r1", true);
    desk.pause("r1", false);
    expect(row(state.storage).next).toBe(OCC);
    clock.now = OCC;
    desk.due(clock.now);
    clock.now = OCC + 30_000;
    desk.pause("r1", true);
    desk.pause("r1", false);
    expect(row(state.storage).next).toBe(OCC + DAY);
    clock.now = OCC + DAY;
    desk.due(clock.now);
    expect(made.due).toEqual([OCC, OCC + DAY]);
  });
});

it("keeps the next occurrence after the one just served when a change is signed in the minute after it", async () => {
  await runInDurableObject(syloStub(env, `routine-alarm-${crypto.randomUUID()}`), async (_i, state) => {
    const made = answering({ ok: true });
    const clock = { now: OCC };
    const signing: RoutineHost["keys"] = {
      decodeObject: () => ({ ok: true, object: { schedule: { tz: "UTC", at: [540] } } }),
      verifyBackground: async () => ({
        ok: true,
        id: new Uint8Array([1]),
        kind: "routine",
        routine: "r1",
        scopes: [{ scope: "core", epoch: 1 }],
        nbf: 0,
        exp: OCC + 365 * DAY,
      }),
      listedEpochs: () => [],
      unlocked: true,
      seal: () => new Uint8Array(),
      sealToWait: () => new Uint8Array(),
      sealWaiting: () => ({ ok: false, code: "malformed" }),
      open: () => new TextEncoder().encode(JSON.stringify({ title: "Brief", instructions: "Weather" })),
    } as never;
    const desk = deskOn(state.storage, clock, made, { keys: signing });
    desk.due(clock.now); // the alarm on the minute serves 09:00
    clock.now = OCC + 30_000;
    state.storage.sql.exec(
      `INSERT INTO routine_cards (card_id, state, routine, is_change, schedule, scopes, origin, work, opened_at, expires, inbox, record, sealed)
       VALUES ('change-card', 'open', 'r1', 1, '{"tz":"UTC","at":[540]}', '["core"]', 'turn', 'w1', 0, ?, 'turn', 'routine-y', x'00')`,
      OCC + DAY,
    );
    await desk.intent({} as WebSocket, { type: "routine_intent", intent: "AQ", cardId: "change-card" });
    expect(row(state.storage).next).toBe(OCC + DAY);
    clock.now = OCC + DAY;
    desk.due(clock.now);
    expect(made.due).toEqual([OCC, OCC + DAY]);
  });
});

it("doesn't forget a routine a change replaced while the backend answered that the older intent was cancelled", async () => {
  await runInDurableObject(syloStub(env, `routine-alarm-${crypto.randomUUID()}`), async (_i, state) => {
    const made = answering({ ok: false, code: "intent_refused", detail: "cancelled" });
    const clock = { now: OCC - 10 * 60_000 };
    // A change is signed while the older root's registration is in flight: the answer is the older root's.
    const desk = deskOn(state.storage, clock, made, {
      register: async () => {
        made.register += 1;
        state.storage.sql.exec("UPDATE routines SET intent_id = 'changed', root_id = 'changed' WHERE routine = 'r1'");
        return made.answer;
      },
    });
    desk.due(clock.now);
    await settle();
    expect(made.register).toBe(1);
    expect(row(state.storage)).toMatchObject({ routine: "r1", root_id: "changed", intent_id: "changed", register_refused: null });
  });
});

it("forgets a routine the backend says its intent, still the newest, was cancelled for", async () => {
  await runInDurableObject(syloStub(env, `routine-alarm-${crypto.randomUUID()}`), async (_i, state) => {
    const made = answering({ ok: false, code: "intent_refused", detail: "cancelled" });
    const clock = { now: OCC - 10 * 60_000 };
    deskOn(state.storage, clock, made).due(clock.now);
    await settle();
    expect(state.storage.sql.exec("SELECT count(*) AS n FROM routines").one().n).toBe(0);
  });
});

it("drops cards settled more than a month ago, and keeps open ones, recent ones and outcomes not yet told", async () => {
  await runInDurableObject(syloStub(env, `routine-alarm-${crypto.randomUUID()}`), async (_i, state) => {
    const made = answering({ ok: true });
    const clock = { now: OCC };
    const desk = deskOn(state.storage, clock, made);
    const insert = (cardId: string, cardState: string, settledAt: number | null, told: number): void => {
      state.storage.sql.exec(
        `INSERT INTO routine_cards (card_id, state, is_change, schedule, scopes, origin, work, opened_at, expires, settled_at, inbox, told, record, sealed)
         VALUES (?, ?, 0, '{"tz":"UTC","at":[540]}', '["core"]', 'turn', 'turn-1', 0, ?, ?, 'turn', ?, 'routine-c', x'00')`,
        cardId,
        cardState,
        cardState === "open" ? OCC + DAY : 1,
        settledAt,
        told,
      );
    };
    insert("old-told", "declined", OCC - SETTLED_CARD_MS - 1, 1);
    insert("old-closed", "closed", OCC - SETTLED_CARD_MS - DAY, 1);
    insert("old-untold", "expired", OCC - SETTLED_CARD_MS - 1, 0);
    insert("recent", "signed", OCC - SETTLED_CARD_MS + DAY, 1);
    insert("open", "open", null, 0);
    desk.expireDue();
    const kept = state.storage.sql
      .exec("SELECT card_id FROM routine_cards ORDER BY card_id")
      .toArray()
      .map((card) => card.card_id);
    expect(kept).toEqual(["old-untold", "open", "recent"]);
  });
});

it("reads the cancel records once for a pass over every routine", async () => {
  await runInDurableObject(syloStub(env, `routine-alarm-${crypto.randomUUID()}`), async (_i, state) => {
    const made = answering({ ok: true });
    const desk = deskOn(state.storage, { now: OCC }, made);
    for (let index = 2; index <= 20; index++) {
      state.storage.sql.exec(
        `INSERT INTO routines (routine, root, root_id, root_nbf, exp, intent, intent_id, intent_nbf, schedule, scopes, state, next, record, sealed, created_at)
         SELECT ?, root, ?, root_nbf, exp, intent, ?, intent_nbf, schedule, scopes, state, next, record, sealed, created_at FROM routines WHERE routine = 'r1'`,
        `r${index}`,
        `root-${index}`,
        `intent-${index}`,
      );
    }
    const exec = vi.spyOn(state.storage.sql, "exec");
    desk.forgetCancelled();
    const reads = exec.mock.calls.filter(([query]) => String(query).includes("FROM cancel_records")).length;
    exec.mockRestore();
    expect(reads).toBeLessThanOrEqual(1);
  });
});

/** Midnight UTC the day before `OCC`, so that only the routine below comes due. */
const DAY_BEFORE = OCC - DAY - 9 * 60 * 60_000;
const at = (hour: number, minute = 0, second = 0): number => DAY_BEFORE + hour * 60 * 60_000 + minute * 60_000 + second * 1000;
/** Every two hours from 10:00 to 20:00: Heads-up's times. */
const TWO_HOURLY = [600, 720, 840, 960, 1080, 1200];
/** Times closer than the routines' gap of ten minutes. */
const CLOSE = [600, 605, 615, 630];

/** A routine kept with `times`, one handed over at `lastDue` and the next set for `next`; `look` and `slot` mark a default. */
function keptRoutine(
  storage: DurableObjectStorage,
  times: readonly number[],
  lastDue: number,
  next: number,
  extra: { look?: boolean; slot?: string } = {},
): void {
  storage.sql.exec("DELETE FROM routines WHERE routine = 'w1'");
  storage.sql.exec(
    `INSERT INTO routines (routine, root, root_id, root_nbf, exp, intent, intent_id, intent_nbf, schedule, scopes, state, next, last_due, record, sealed,
       created_at, watch, slot)
     VALUES ('w1', x'00', 'root-w', 0, ?, x'00', 'root-w', 0, ?, '[{"scope":"core","epoch":1}]', 'active', ?, ?, 'routine-w', x'00', 0, ?, ?)`,
    OCC + 365 * DAY,
    JSON.stringify({ tz: "UTC", at: times }),
    next,
    lastDue,
    extra.look === true ? 1 : 0,
    extra.slot ?? null,
  );
}

function watchedRow(storage: DurableObjectStorage): Record<string, SqlStorageValue> {
  return storage.sql.exec("SELECT next, last_due FROM routines WHERE routine = 'w1'").one();
}

it("sets no alarm for a time the routine would only let go, whatever it is: the gap is ten minutes for every routine, a look routine included", async () => {
  for (const look of [false, true]) {
    await runInDurableObject(syloStub(env, `routine-alarm-${crypto.randomUUID()}`), async (_i, state) => {
      const calls = answering({ ok: false, code: "unreachable" });
      const clock = { now: at(10, 5) };
      const desk = deskOn(state.storage, clock, calls);
      // Five minutes after the last one handed over: let go, and the next alarm is the first time ten minutes or more on.
      keptRoutine(state.storage, CLOSE, at(10), at(10, 5), { look });
      desk.due(clock.now);
      expect(calls.due).toEqual([]);
      expect(watchedRow(state.storage)).toEqual({ next: at(10, 15), last_due: at(10) });
      // That one is handed over, and the next is the time after it, fifteen minutes on.
      clock.now = at(10, 15);
      desk.due(clock.now);
      expect(calls.due).toEqual([at(10, 15)]);
      expect(watchedRow(state.storage)).toEqual({ next: at(10, 30), last_due: at(10, 15) });
    });
  }
});

it("opens a default's change card with its own current words and schedule, a look card for a device to sign, never the kept routine's", async () => {
  await runInDurableObject(syloStub(env, `routine-alarm-${crypto.randomUUID()}`), async (_i, state) => {
    const calls = answering({ ok: false, code: "unreachable" });
    const clock = { now: at(10) };
    // The kept routine's own words are not the default's (this host opens every routine as "Brief"; an older check-in holds the server's words).
    const desk = deskOn(state.storage, clock, calls, { seedable: () => true });
    keptRoutine(
      state.storage,
      Array.from({ length: 31 }, (_, index) => 7 * 60 + index * 30),
      at(8),
      at(10, 30),
      { look: true },
    );
    const draft = {
      title: "Heads-up",
      instructions: "Look at what is new",
      schedule: { tz: "UTC", at: TWO_HOURLY },
      scopes: ["connectors", "conversation", "core", "profile"] as const,
    };
    expect(await desk.offerDefault(draft, { slot: "headsup", routine: "w1" })).toBe("opened");
    expect(JSON.parse(calls.sealed.at(-1) ?? "{}")).toMatchObject({ title: "Heads-up", instructions: "Look at what is new" });
    const card = state.storage.sql.exec("SELECT routine, is_change, schedule, allow_id, watch, slot, paused FROM routine_cards WHERE state = 'open'").one();
    expect(card).toMatchObject({ routine: "w1", is_change: 1, allow_id: null, watch: 1, slot: "headsup", paused: 0 });
    expect(JSON.parse(String(card.schedule))).toEqual({ tz: "UTC", at: TWO_HOURLY });
    // A second offer while the card waits opens no other, and a deployment that cannot run a look routine opens none at all.
    expect(await desk.offerDefault(draft, { slot: "headsup", routine: "w1" })).toBe("pending");
  });
  await runInDurableObject(syloStub(env, `routine-alarm-${crypto.randomUUID()}`), async (_i, state) => {
    const draft = { title: "Heads-up", instructions: "x", schedule: { tz: "UTC", at: TWO_HOURLY }, scopes: ["core"] as const };
    expect(await deskOn(state.storage, { now: at(10) }, answering({ ok: false, code: "unreachable" })).offerDefault(draft, { slot: "plan" })).toBe(
      "unavailable",
    );
  });
});

it("refuses to open a look card for words that can act: allowances, skills or a scope a look routine may not have", async () => {
  await runInDurableObject(syloStub(env, `routine-alarm-${crypto.randomUUID()}`), async (_i, state) => {
    const desk = deskOn(state.storage, { now: at(10) }, answering({ ok: false, code: "unreachable" }), { seedable: () => true });
    const draft = { title: "Heads-up", instructions: "x", schedule: { tz: "UTC", at: TWO_HOURLY } };
    expect(await desk.offerDefault({ ...draft, scopes: ["core", "files"] }, { slot: "plan" })).toBe("unavailable");
    expect(await desk.offerDefault({ ...draft, scopes: ["core"], skills: [{ name: "s", hash: "a".repeat(64) }] }, { slot: "plan" })).toBe("unavailable");
    expect(state.storage.sql.exec("SELECT count(*) AS n FROM routine_cards").one().n).toBe(0);
  });
});
