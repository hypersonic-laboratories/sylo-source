// A routine's occurrence and a reminder whose time came while your Sylo couldn't act on it: a home's computer asleep, off or without its tunnel, or an alarm
// that came late. The window of hours the key release spec's rule 12 gives a routine, rule 67's word to the person of one that couldn't be served, and the
// client protocol's rule 880 for a reminder, on the desks' own clock in workerd. The same through a real home's sleep: apps/home's `runtime-routines.test.ts`.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { scriptedModel } from "@sylo/loop/testing";
import { describe, expect, it } from "vitest";
import type { Redeemed } from "./keyrelease.ts";
import { ReminderDesk, type ReminderHost } from "./reminders.ts";
import { RoutineRuns, type RoutineRunsDesk, type RoutineRunsHost, type RoutineRunsKeys } from "./routine-runs.ts";
import { RoutineDesk, type RoutineHost, type RoutineToRun } from "./routines.ts";
import type { Sealer } from "./sealed-store.ts";
import { syloStub } from "./sylo.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** 09:00 UTC on a Wednesday: the routine's time, and the reminder's. */
const NINE = Date.UTC(2026, 9, 21, 9, 0);

const stub = () => syloStub(env, `slept-through-${crypto.randomUUID()}`);

/** A desk over `storage` with routine `r1` at the times of day `at` (minutes, UTC), its alarm set for `next`; what it hands over and skips is kept. */
function deskWith(storage: DurableObjectStorage, clock: { now: number }, at: readonly number[], next: number) {
  const due: { readonly occurrence: number; readonly until: number }[] = [];
  const skipped: string[] = [];
  const host: RoutineHost = {
    storage,
    log: () => undefined,
    keys: {
      decodeObject: () => ({ ok: false, code: "malformed" }),
      verifyBackground: async () => ({ ok: false, code: "malformed" }),
      encodeAllowances: () => ({ ok: false, code: "invalid_object" }),
      listedEpochs: () => [],
      unlocked: true,
      seal: () => new Uint8Array(),
      sealToWait: () => new Uint8Array(),
      sealWaiting: () => ({ ok: false, code: "malformed" }),
      open: () => new TextEncoder().encode(JSON.stringify({ title: "Brief", instructions: "Weather" })),
    },
    heads: async () => [],
    now: () => clock.now,
    ready: () => true,
    broadcast: () => undefined,
    sendTo: () => undefined,
    changed: () => undefined,
    register: async () => ({ ok: true }),
    say: async () => undefined,
    due: (_routine, occurrence, until) => void due.push({ occurrence, until }),
    skipped: (routine, code) => void skipped.push(`${routine} ${code}`),
    toRun: async () => false,
    toTurns: () => undefined,
    serialize: (task) => task(),
    wakeAt: () => undefined,
    failed: (error) => {
      throw error;
    },
  };
  const desk = new RoutineDesk(host);
  storage.sql.exec(
    `INSERT INTO routines (routine, root, root_id, root_nbf, exp, intent, intent_id, intent_nbf, schedule, scopes, state, next, record, sealed, created_at)
     VALUES ('r1', x'00', 'root', 0, ?, x'00', 'root', 0, ?, '[{"scope":"core","epoch":1}]', 'active', ?, 'routine-x', x'00', 0)`,
    NINE + 365 * DAY,
    JSON.stringify({ tz: "UTC", at }),
    next,
  );
  const next_ = () => Number(storage.sql.exec("SELECT next FROM routines WHERE routine = 'r1'").one().next);
  return { desk, due, skipped, next: next_ };
}

describe("a routine's occurrence the alarm came late for", () => {
  it("is served once, late, at its own time and window, while that window is open: six hours, as nothing comes before the next day's", async () => {
    await runInDurableObject(stub(), async (_instance, state) => {
      const clock = { now: NINE + 3 * HOUR };
      const { desk, due, skipped, next } = deskWith(state.storage, clock, [540], NINE);
      desk.due(clock.now);
      expect(due).toEqual([{ occurrence: NINE, until: NINE + 6 * HOUR }]);
      expect(skipped).toEqual([]);
      expect(next()).toBe(NINE + DAY);
      clock.now += 5 * MINUTE;
      desk.due(clock.now);
      expect(due).toHaveLength(1);
    });
  });

  it("is skipped once its window ended, the person told once, and never caught up: the next day's is the next served", async () => {
    await runInDurableObject(stub(), async (_instance, state) => {
      const clock = { now: NINE + 7 * HOUR };
      const { desk, due, skipped, next } = deskWith(state.storage, clock, [540], NINE);
      desk.due(clock.now);
      expect(due).toEqual([]);
      expect(skipped).toEqual(["r1 too_late"]);
      expect(next()).toBe(NINE + DAY);
      clock.now += 5 * MINUTE;
      desk.due(clock.now);
      clock.now = NINE + DAY;
      desk.due(clock.now);
      expect(due).toEqual([{ occurrence: NINE + DAY, until: NINE + DAY + 6 * HOUR }]);
      expect(skipped).toEqual(["r1 too_late"]);
    });
  });

  it("is skipped once the next occurrence began, the person told, and the next one served late in its place", async () => {
    await runInDurableObject(stub(), async (_instance, state) => {
      const clock = { now: NINE + 90 * MINUTE };
      const { desk, due, skipped, next } = deskWith(state.storage, clock, [540, 600, 660, 720], NINE);
      desk.due(clock.now);
      expect(skipped).toEqual(["r1 too_late"]);
      expect(due).toEqual([{ occurrence: NINE + HOUR, until: NINE + 2 * HOUR }]);
      expect(next()).toBe(NINE + 2 * HOUR);
    });
  });
});

const ROUTINE: RoutineToRun = {
  routine: "routineSleptThrough",
  root: new Uint8Array([1]),
  rootId: "root",
  intent: new Uint8Array([1]),
  intentId: "root",
  state: "active",
  schedule: { tz: "UTC", at: [540] },
  scopes: ["core"],
  allowed: false,
  look: false,
};

/** The runs over `storage` with everything around them faked: the place away while `place.away`, and each redemption answered by `answer`. */
function runsWith(storage: DurableObjectStorage, clock: { now: number }, place: { away: boolean }, answer: () => Promise<Redeemed>) {
  const told: string[] = [];
  const asked: number[] = [];
  const wakes: number[] = [];
  let opened = 0;
  const desk: Partial<RoutineRunsDesk> = {
    forRun: () => ROUTINE,
    isCancelled: () => false,
    cancelled: () => [],
    ended: (_routine, outcome) => void told.push(`ended ${outcome}`),
    refused: async (_routine, code) => void told.push(`refused ${code}`),
    registered: async () => true,
  };
  const keys: Partial<RoutineRunsKeys> = {
    verifyBackground: async () => ({ ok: true }) as never,
    activationKeyObject: new Uint8Array([2]),
    holds: () => false,
    openRelease: () => {
      opened += 1;
      return { ok: false, code: "malformed" };
    },
  };
  const host: RoutineRunsHost = {
    storage,
    keys: keys as RoutineRunsKeys,
    desk: desk as RoutineRunsDesk,
    store: {} as RoutineRunsHost["store"],
    backend: {} as RoutineRunsHost["backend"],
    heads: async () => [],
    keySet: "home",
    bound: true,
    away: () => place.away,
    mayStart: async () => "go",
    redeem: async () => {
      asked.push(clock.now);
      return answer();
    },
    state: async () => undefined,
    model: () => scriptedModel([]).streamFn,
    tool: () => undefined,
    send: () => undefined,
    serialize: (task) => task(),
    changed: () => undefined,
    wakeAt: (at) => void wakes.push(at),
    now: () => clock.now,
    newId: () => crypto.randomUUID(),
    failed: (error) => {
      throw error;
    },
    journal: { routineFired: () => undefined, routineSkipped: (_routine, _title, code) => void told.push(`skipped ${code}`) },
  };
  return { runs: new RoutineRuns(host), told, asked, wakes, opened: () => opened };
}

const RELEASED: Redeemed = { kind: "released", receipt: new Uint8Array([3]), release: new Uint8Array([4]), retry: false, logged: true };
const waiting = (storage: DurableObjectStorage) => storage.sql.exec("SELECT occurrence FROM routine_runs").toArray();

describe("a routine's occurrence while its computer is away", () => {
  it("asks for no release and no alarm while the computer is away, waits in its place, and is asked for once it is back", async () => {
    await runInDurableObject(stub(), async (_instance, state) => {
      const clock = { now: NINE };
      const place = { away: true };
      const { runs, asked, wakes } = runsWith(state.storage, clock, place, async () => ({ kind: "unanswered" }));
      runs.queue(ROUTINE.routine, NINE, NINE + 6 * HOUR);
      const queued = wakes.length;
      await runs.drive(clock.now + MINUTE);
      expect(asked).toEqual([]);
      expect(wakes.length, "no alarm asked again for what waits while away").toBe(queued);
      expect(waiting(state.storage)).toEqual([{ occurrence: NINE }]);
      clock.now = NINE + 3 * HOUR;
      place.away = false;
      await runs.drive(clock.now + MINUTE);
      expect(asked).toEqual([NINE + 3 * HOUR]);
    });
  });

  it("opens no release answered once the computer went away, and asks for it again once the computer is back", async () => {
    await runInDurableObject(stub(), async (_instance, state) => {
      const clock = { now: NINE };
      const place = { away: false };
      const { runs, asked, opened, told } = runsWith(state.storage, clock, place, async () => {
        // The computer went to sleep while the keeper made the release.
        place.away = true;
        return RELEASED;
      });
      runs.queue(ROUTINE.routine, NINE, NINE + 6 * HOUR);
      await runs.drive(clock.now + MINUTE);
      expect(asked).toEqual([NINE]);
      expect(opened()).toBe(0);
      expect(told).toEqual([]);
      expect(waiting(state.storage)).toEqual([{ occurrence: NINE }]);
      place.away = false;
      clock.now += HOUR;
      await runs.drive(clock.now + MINUTE);
      expect(asked).toEqual([NINE, NINE + HOUR]);
    });
  });

  it("is skipped, and the person told, when the computer is back only past its window", async () => {
    await runInDurableObject(stub(), async (_instance, state) => {
      const clock = { now: NINE };
      const place = { away: true };
      const { runs, asked, told } = runsWith(state.storage, clock, place, async () => ({ kind: "unanswered" }));
      runs.queue(ROUTINE.routine, NINE, NINE + 6 * HOUR);
      await runs.drive(clock.now + MINUTE);
      clock.now = NINE + 7 * HOUR;
      place.away = false;
      await runs.drive(clock.now + MINUTE);
      expect(asked).toEqual([]);
      expect(told).toEqual(["skipped too_late", "ended too_late"]);
      expect(waiting(state.storage)).toEqual([]);
    });
  });

  it("is skipped, and the person told, when the next occurrence takes its place before it began", async () => {
    await runInDurableObject(stub(), async (_instance, state) => {
      const clock = { now: NINE };
      const { runs, told } = runsWith(state.storage, clock, { away: true }, async () => ({ kind: "unanswered" }));
      runs.queue(ROUTINE.routine, NINE, NINE + HOUR);
      runs.queue(ROUTINE.routine, NINE, NINE + HOUR);
      expect(told).toEqual([]);
      clock.now = NINE + HOUR;
      runs.queue(ROUTINE.routine, NINE + HOUR, NINE + 2 * HOUR);
      expect(told).toEqual(["skipped too_late"]);
      expect(waiting(state.storage)).toEqual([{ occurrence: NINE + HOUR }]);
    });
  });
});

/** A reminder desk over `storage` whose keys seal nothing, held while `keys.held`; what it says and asks is kept. */
function remindersWith(storage: DurableObjectStorage, clock: { now: number }, keys: { held: boolean }) {
  const said: string[] = [];
  const asked: unknown[] = [];
  let counter = 0;
  const sealer = {
    get unlocked() {
      return keys.held;
    },
    seal: (_ctx: unknown, plain: Uint8Array) => plain.slice(),
    open: (_ctx: unknown, sealed: Uint8Array) => {
      if (!keys.held) {
        throw new Error("sealed store locked");
      }
      return sealed.slice();
    },
  } as unknown as Sealer;
  const host: ReminderHost = {
    storage,
    keys: sealer,
    now: () => clock.now,
    held: () => keys.held,
    sealNotice: () => {
      counter += 1;
      return keys.held ? { id: `n-${counter}`, envelope: `env-${counter}`, scope: "core" } : undefined;
    },
    era: () => "core:1",
    agent: () => "Sylo",
    ask: async (notice) => {
      asked.push(notice);
      return true;
    },
    say: async (words) => void said.push(words(clock.now)),
    broadcast: () => undefined,
    sendTo: () => undefined,
    wakeAt: () => undefined,
    failed: (error) => {
      throw error;
    },
    keepsPlace: () => false,
    place: { keep: () => false, drop: () => {}, dropAll: () => {} },
  };
  return { desk: new ReminderDesk(host), said, asked };
}

async function fire(desk: ReminderDesk, now: number): Promise<void> {
  for (const send of await desk.due(now)) {
    await send();
  }
}

describe("a reminder whose time came while its computer slept", () => {
  it("is notified once with the notice sealed ahead, inside 75 minutes, and its message, written when keys come, says when it was due", async () => {
    await runInDurableObject(stub(), async (_instance, state) => {
      const clock = { now: NINE - HOUR };
      const keys = { held: true };
      const { desk, said, asked } = remindersWith(state.storage, clock, keys);
      expect((await desk.add({ text: "Water the plants", at: NINE, zone: "UTC" })).ok).toBe(true);
      keys.held = false;
      clock.now = NINE + 40 * MINUTE;
      await fire(desk, clock.now);
      expect(asked).toHaveLength(1);
      expect(asked[0]).toBeDefined();
      expect(said).toEqual([]);
      keys.held = true;
      clock.now += 5 * MINUTE;
      await desk.recover();
      expect(said).toEqual(["Reminder: Water the plants (due Wed, Oct 21, 9:00 AM)"]);
    });
  });

  it("asks for no notification once more than 75 minutes past, and still writes its message when keys come", async () => {
    await runInDurableObject(stub(), async (_instance, state) => {
      const clock = { now: NINE - HOUR };
      const keys = { held: true };
      const { desk, said, asked } = remindersWith(state.storage, clock, keys);
      expect((await desk.add({ text: "Water the plants", at: NINE, zone: "UTC" })).ok).toBe(true);
      keys.held = false;
      clock.now = NINE + 90 * MINUTE;
      await fire(desk, clock.now);
      expect(asked).toEqual([]);
      keys.held = true;
      await desk.recover();
      expect(said).toEqual(["Reminder: Water the plants (due Wed, Oct 21, 9:00 AM)"]);
    });
  });

  it("fires a daily one slept through for days once, not once for each day, and moves it to its next time after now", async () => {
    await runInDurableObject(stub(), async (_instance, state) => {
      const clock = { now: NINE - HOUR };
      const keys = { held: true };
      const { desk, said, asked } = remindersWith(state.storage, clock, keys);
      expect((await desk.add({ text: "Water the plants", at: NINE, zone: "UTC", repeat: "daily" })).ok).toBe(true);
      keys.held = false;
      clock.now = NINE + 3 * DAY + 30 * MINUTE;
      await fire(desk, clock.now);
      await fire(desk, clock.now + MINUTE);
      expect(asked.length).toBeLessThanOrEqual(1);
      const [row] = state.storage.sql.exec("SELECT state, next FROM reminders").toArray();
      expect(row).toEqual({ state: "active", next: NINE + 4 * DAY });
      keys.held = true;
      await desk.recover();
      expect(said).toHaveLength(1);
      expect(said[0]).toMatch(/^Reminder: Water the plants \(due /);
    });
  });
});
