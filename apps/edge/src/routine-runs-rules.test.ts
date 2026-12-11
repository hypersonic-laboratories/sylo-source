// The routine runs' own rules, with everything around them faked: what each occurrence asks the key-release Worker, the ceilings and the Sparks, retries and the run now's first
// refusals. Split from routine-runs.test.ts, which keeps the routines that run end to end while every device sleeps; one file is read by the test harness within its time.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { ROUTINE_RUN_LIMITS } from "@sylo/loop/agent-run";
import { dayKey, readLedger } from "@sylo/loop/extract";
import { LOOK_RUN_LIMITS } from "@sylo/loop/routine-defaults";
import { scriptedModel } from "@sylo/loop/testing";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import { HOME_RECEIPTS, type Redeemed } from "./keyrelease.ts";
import { readDiagnostics } from "./routine-diagnostics.ts";
import {
  LOOK_RUNS_OPTIONS,
  ROUTINE_DAY_CEILING,
  ROUTINE_RUNS_OPTIONS,
  RoutineRuns,
  type RoutineRunsDesk,
  type RoutineRunsHost,
  type RoutineRunsKeys,
  RUN_NOW_MS,
  runNowForModel,
} from "./routine-runs.ts";
import type { RoutineToRun } from "./routines.ts";
import { syloStub } from "./sylo.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** A routine as the desk keeps it, for the runs' own rules. */
const ROUTINE: RoutineToRun = {
  routine: "routineForTheRunsRules",
  root: new Uint8Array([1]),
  rootId: "root",
  intent: new Uint8Array([1]),
  intentId: "root",
  state: "active",
  schedule: { tz: "UTC", at: [420] },
  scopes: ["core"],
  allowed: false,
  look: false,
};

/** The runs with everything around them faked: what they asked, and what the desk was told. */
function fakedRuns(
  storage: DurableObjectStorage,
  overrides: Partial<RoutineRunsHost> & { readonly clock: { now: number }; readonly routine?: () => RoutineToRun },
) {
  const told: string[] = [];
  const asked: number[] = [];
  const desk: Partial<RoutineRunsDesk> = {
    forRun: () => overrides.routine?.() ?? ROUTINE,
    isCancelled: () => false,
    cancelled: () => [],
    registered: async () => true,
    ended: (_routine, outcome) => {
      told.push(`ended ${outcome}`);
    },
    refused: async (_routine, code, detail) => {
      told.push(`refused ${code}${detail === undefined ? "" : ` ${detail}`}`);
    },
  };
  const keys: Partial<RoutineRunsKeys> = {
    verifyBackground: async () => ({ ok: true }) as never,
    activationKeyObject: new Uint8Array([2]),
    holds: () => false,
  };
  const host: RoutineRunsHost = {
    storage,
    keys: keys as RoutineRunsKeys,
    store: {} as RoutineRunsHost["store"],
    backend: {} as RoutineRunsHost["backend"],
    heads: async () => [],
    keySet: { env: "local", generations: [{ generation: 1, sign: new Uint8Array(32), recipient: new Uint8Array(32), kem: 32 }] },
    bound: true,
    mayStart: async () => "go",
    redeem: async () => {
      asked.push(overrides.clock.now);
      return { kind: "unanswered" };
    },
    state: async () => undefined,
    model: () => scriptedModel([]).streamFn,
    tool: () => undefined,
    send: () => undefined,
    serialize: (task) => task(),
    changed: () => undefined,
    wakeAt: () => undefined,
    now: () => overrides.clock.now,
    newId: () => crypto.randomUUID(),
    failed: (error) => {
      throw error;
    },
    ...overrides,
    desk: { ...desk, ...overrides.desk } as RoutineRunsDesk,
  };
  return { runs: new RoutineRuns(host), told, asked };
}

describe("an occurrence's runs, with everything around them faked", () => {
  const stub = () => syloStub(env, `dev-${crypto.randomUUID()}`);

  it("records why it couldn't run where there is no key-release Worker to ask, and asks nothing", async () => {
    await runInDurableObject(stub(), async (_instance, state) => {
      const clock = { now: 1_000_000 };
      const { runs, told, asked } = fakedRuns(state.storage, { clock, bound: false });
      runs.queue(ROUTINE.routine, clock.now, clock.now + HOUR);
      await runs.drive(clock.now + MINUTE);
      expect(told).toEqual(["ended no_binding"]);
      expect(asked).toEqual([]);
      expect(state.storage.sql.exec("SELECT * FROM routine_runs").toArray()).toEqual([]);
    });
  });

  // The autonomy level (commands spec, rule 75): at conservative an occurrence starts only on the person's yes, asked before anything is redeemed.
  it.for([
    ["declined", "ended declined"],
    ["expired", "ended unconfirmed"],
    ["closed", "ended unconfirmed"],
  ] as const)("asks the person before it redeems, and on %s redeems nothing and runs nothing", async ([end, said]) => {
    await runInDurableObject(stub(), async (_instance, state) => {
      const clock = { now: 1_000_000 };
      const waited: number[] = [];
      const { runs, told, asked } = fakedRuns(state.storage, {
        clock,
        mayStart: async (_routine, until) => {
          waited.push(until);
          return end;
        },
      });
      runs.queue(ROUTINE.routine, clock.now, clock.now + HOUR);
      await runs.drive(clock.now + MINUTE);
      // No later than the slice that serves it, nor its window.
      expect(waited).toEqual([clock.now + MINUTE]);
      expect(asked).toEqual([]);
      expect(told).toEqual([said]);
      expect(state.storage.sql.exec("SELECT * FROM routine_runs").toArray()).toEqual([]);
    });
  });

  it("refuses an occurrence once the day's ceiling is reached before it asks the person or redeems, and tells the desk and the journal", async () => {
    await runInDurableObject(stub(), async (_instance, state) => {
      const clock = { now: Date.UTC(2026, 9, 16, 12) };
      state.storage.kv.put("routines.day", { day: dayKey(clock.now), usd: 0.999999, calls: ROUTINE_DAY_CEILING.calls });
      const skipped: string[] = [];
      let asked = 0;
      const {
        runs,
        told,
        asked: redeems,
      } = fakedRuns(state.storage, {
        clock,
        mayStart: async () => {
          asked += 1;
          return "go";
        },
        journal: { routineFired: () => undefined, routineSkipped: (_routine, _title, code) => void skipped.push(code) },
      });
      runs.queue(ROUTINE.routine, clock.now, clock.now + HOUR);
      await runs.drive(clock.now + MINUTE);
      expect(told).toEqual(["ended day_limit"]);
      expect(skipped).toEqual(["day_limit"]);
      expect([asked, redeems]).toEqual([0, []]);
      expect(state.storage.sql.exec("SELECT * FROM routine_runs").toArray()).toEqual([]);
    });
  });

  it("refuses an occurrence once the account's day of paid work is spent, before it asks the person or redeems, in the day's own words", async () => {
    await runInDurableObject(stub(), async (_instance, state) => {
      const clock = { now: Date.UTC(2026, 9, 16, 12) };
      const skipped: string[] = [];
      let asked = 0;
      const {
        runs,
        told,
        asked: redeems,
      } = fakedRuns(state.storage, {
        clock,
        dayLimited: () => true,
        mayStart: async () => {
          asked += 1;
          return "go";
        },
        journal: { routineFired: () => undefined, routineSkipped: (_routine, _title, code) => void skipped.push(code) },
      });
      runs.queue(ROUTINE.routine, clock.now, clock.now + HOUR);
      await runs.drive(clock.now + MINUTE);
      expect(told).toEqual(["ended day_limit"]);
      expect(skipped).toEqual(["day_limit"]);
      expect([asked, redeems]).toEqual([0, []]);
      expect(state.storage.sql.exec("SELECT * FROM routine_runs").toArray()).toEqual([]);
    });
  });

  it("refuses an occurrence once the person's Sparks for the week are used up, before it asks the person or redeems, in the week's own words", async () => {
    await runInDurableObject(stub(), async (_instance, state) => {
      const clock = { now: Date.UTC(2026, 9, 16, 12) };
      const skipped: string[] = [];
      let asked = 0;
      const {
        runs,
        told,
        asked: redeems,
      } = fakedRuns(state.storage, {
        clock,
        weekLimited: () => true,
        mayStart: async () => {
          asked += 1;
          return "go";
        },
        journal: { routineFired: () => undefined, routineSkipped: (_routine, _title, code) => void skipped.push(code) },
      });
      runs.queue(ROUTINE.routine, clock.now, clock.now + HOUR);
      await runs.drive(clock.now + MINUTE);
      expect(told).toEqual(["ended sparks_out"]);
      expect(skipped).toEqual(["sparks_out"]);
      expect([asked, redeems]).toEqual([0, []]);
      expect(state.storage.sql.exec("SELECT * FROM routine_runs").toArray()).toEqual([]);
    });
  });

  it("skips an occurrence while the person's own model is down with the fallback off, in its own words, and runs one on a healthy own model when the Sparks are used up", async () => {
    await runInDurableObject(stub(), async (_instance, state) => {
      const clock = { now: Date.UTC(2026, 9, 16, 12) };
      const skipped: string[] = [];
      const journal = { routineFired: () => undefined, routineSkipped: (_routine: unknown, _title: unknown, code: string) => void skipped.push(code) };
      const down = fakedRuns(state.storage, { clock, ownDown: () => "own_model_down", journal });
      down.runs.queue(ROUTINE.routine, clock.now, clock.now + HOUR);
      await down.runs.drive(clock.now + MINUTE);
      expect(down.told).toEqual(["ended own_model_down"]);
      expect(skipped).toEqual(["own_model_down"]);
      expect(down.asked).toEqual([]);
      // Out of Sparks, but the person's own model answers: the occurrence is not refused for Sparks.
      const healthy = fakedRuns(state.storage, { clock, weekLimited: () => true, ownHealthy: () => true, journal });
      healthy.runs.queue(ROUTINE.routine, clock.now, clock.now + HOUR);
      await healthy.runs.drive(clock.now + MINUTE);
      expect(skipped).toEqual(["own_model_down"]);
      expect(healthy.told).not.toContain("ended sparks_out");
    });
  });

  it("serves an occurrence under the ceiling, and one of an earlier day's full ledger", async () => {
    await runInDurableObject(stub(), async (_instance, state) => {
      const clock = { now: Date.UTC(2026, 9, 16, 12) };
      const { runs, told, asked } = fakedRuns(state.storage, { clock });
      state.storage.kv.put("routines.day", { day: dayKey(clock.now), usd: ROUTINE_DAY_CEILING.usd - 0.01, calls: ROUTINE_DAY_CEILING.calls - 1 });
      runs.queue(ROUTINE.routine, clock.now, clock.now + HOUR);
      await runs.drive(clock.now + MINUTE);
      expect(asked).toHaveLength(1);
      expect(told).not.toContain("ended day_limit");
      state.storage.kv.put("routines.day", { day: dayKey(clock.now - DAY), usd: 50, calls: 500 });
      runs.queue(ROUTINE.routine, clock.now + 5, clock.now + HOUR);
      await runs.drive(clock.now + MINUTE);
      expect(asked).toHaveLength(2);
      expect(told).not.toContain("ended day_limit");
    });
  });

  it("holds a whole run's most back for each occurrence it lets through, so ones that wait on the Worker cannot all pass the ceiling together", async () => {
    await runInDurableObject(stub(), async (_instance, state) => {
      const clock = { now: Date.UTC(2026, 9, 16, 12) };
      state.storage.kv.put("routines.day", { day: dayKey(clock.now), usd: 1, calls: 0 });
      const { runs, told, asked } = fakedRuns(state.storage, { clock });
      for (const routine of ["a", "b", "c"]) {
        runs.queue(routine, clock.now, clock.now + HOUR);
      }
      // The Worker gives no answer to any: each that was let through waits to ask again, holding $0.25 back, and the third finds the day taken.
      await runs.drive(clock.now + MINUTE);
      expect(asked).toHaveLength(2);
      expect(told).toEqual(["ended day_limit"]);
      expect(state.storage.sql.exec("SELECT routine FROM routine_runs WHERE reserved > 0 ORDER BY routine").toArray()).toEqual([
        { routine: "a" },
        { routine: "b" },
      ]);
      // Waiting out the window without a run having begun spends nothing, and so books nothing.
      clock.now += 2 * HOUR;
      await runs.drive(clock.now + MINUTE);
      expect(readLedger(state.storage.kv.get("routines.day"))).toEqual({ day: dayKey(clock.now - 2 * HOUR), usd: 1, calls: 0 });
    });
  });

  it("lets an occurrence it started on through on a retry even when the day's ceiling was reached meanwhile: the Worker may have released for it", async () => {
    await runInDurableObject(stub(), async (_instance, state) => {
      const clock = { now: Date.UTC(2026, 9, 16, 12) };
      const { runs, told, asked } = fakedRuns(state.storage, { clock });
      runs.queue(ROUTINE.routine, clock.now, clock.now + HOUR);
      await runs.drive(clock.now + MINUTE);
      expect(asked).toHaveLength(1);
      state.storage.kv.put("routines.day", { day: dayKey(clock.now), usd: ROUTINE_DAY_CEILING.usd, calls: ROUTINE_DAY_CEILING.calls });
      clock.now = Number(state.storage.sql.exec("SELECT retry_at FROM routine_runs").one().retry_at);
      await runs.drive(clock.now + MINUTE);
      expect(asked).toHaveLength(2);
      expect(told).not.toContain("ended day_limit");
    });
  });

  it("counts what runs in flight hold back, and books a run dropped before it reported its end at a whole run's most", async () => {
    await runInDurableObject(stub(), async (_instance, state) => {
      const clock = { now: Date.UTC(2026, 9, 16, 12) };
      const { runs, told, asked } = fakedRuns(state.storage, { clock });
      state.storage.kv.put("routines.day", { day: dayKey(clock.now), usd: 1.2, calls: 1 });
      // Another routine's run has begun and holds back what takes the day over its ceiling, though nothing is booked yet.
      state.storage.sql.exec(
        "INSERT INTO routine_runs (routine, occurrence, until, retry_at, tries, status, reserved) VALUES ('other', ?, ?, ?, 0, 'running', 0.25)",
        clock.now,
        clock.now + HOUR,
        clock.now + HOUR,
      );
      runs.queue(ROUTINE.routine, clock.now, clock.now + HOUR);
      await runs.drive(clock.now + MINUTE);
      expect(told).toEqual(["ended day_limit"]);
      expect(asked).toEqual([]);
      // That run is forgotten without having reported: it counts as a whole run's most, and no longer as held back.
      runs.forget("other");
      const booked = readLedger(state.storage.kv.get("routines.day"));
      expect(booked).toMatchObject({ day: dayKey(clock.now), calls: 2 });
      expect(booked?.usd).toBeCloseTo(1.45, 6);
      expect(state.storage.sql.exec("SELECT * FROM routine_runs WHERE reserved > 0").toArray()).toEqual([]);
    });
  });

  it("asks once for an occurrence: a retry within its window after a yes asks the person nothing more", async () => {
    await runInDurableObject(stub(), async (_instance, state) => {
      const clock = { now: 1_000_000 };
      let asks = 0;
      const { runs, asked } = fakedRuns(state.storage, {
        clock,
        mayStart: async () => {
          asks += 1;
          return "go";
        },
      });
      runs.queue(ROUTINE.routine, clock.now, clock.now + HOUR);
      await runs.drive(clock.now + MINUTE);
      clock.now = Number(state.storage.sql.exec("SELECT retry_at FROM routine_runs").one().retry_at);
      await runs.drive(clock.now + MINUTE);
      expect(asked).toHaveLength(2);
      expect(asks).toBe(1);
    });
  });

  it("asks nothing for an occurrence whose run already started, as one a restart cut off", async () => {
    await runInDurableObject(stub(), async (_instance, state) => {
      const clock = { now: 1_000_000 };
      let asks = 0;
      const { runs } = fakedRuns(state.storage, {
        clock,
        mayStart: async () => {
          asks += 1;
          return "declined";
        },
      });
      runs.queue(ROUTINE.routine, clock.now, clock.now + HOUR);
      state.storage.sql.exec("UPDATE routine_runs SET status = 'running', run_id = 'run-1'");
      await runs.drive(clock.now + MINUTE);
      expect(asks).toBe(0);
    });
  });

  // The payments read it: a routine's occurrence is the person's own say for its day, so what was bought before it is no repeat of it (box/payments.ts, `repeatAt`).
  it("says when the occurrence a run serves was due, for that run alone", async () => {
    await runInDurableObject(stub(), async (_instance, state) => {
      const clock = { now: 1_000_000 };
      const { runs } = fakedRuns(state.storage, { clock });
      runs.queue(ROUTINE.routine, clock.now, clock.now + HOUR);
      expect(runs.occurrenceOf("run-1")).toBeUndefined();
      state.storage.sql.exec("UPDATE routine_runs SET status = 'running', run_id = 'run-1'");
      expect(runs.occurrenceOf("run-1")).toEqual({ routine: ROUTINE.routine, due: 1_000_000 });
      expect(runs.occurrenceOf("run-2")).toBeUndefined();
    });
  });

  // review-1807: a run now (a tap, or the model's `sylo schedule run`) is no occurrence of the schedule, so it is no say for the day.
  it("says nothing of a run now: it is not a scheduled occurrence", async () => {
    await runInDurableObject(stub(), async (_instance, state) => {
      const clock = { now: 1_000_000 };
      const { runs } = fakedRuns(state.storage, { clock });
      runs.queue(ROUTINE.routine, clock.now, clock.now + HOUR);
      state.storage.sql.exec("UPDATE routine_runs SET kind = 'now', status = 'running', run_id = 'run-1'");
      expect(runs.occurrenceOf("run-1")).toBeUndefined();
    });
  });

  // A confirm card waits up to three minutes for its yes (client protocol, rule 230), and the person may pause or stop the routine meanwhile.
  it.for(["paused", "stopping"] as const)("asks the Worker for nothing when the routine is %s while its confirm card waits", async (now) => {
    await runInDurableObject(stub(), async (_instance, state) => {
      const clock = { now: 1_000_000 };
      let routine: RoutineToRun = ROUTINE;
      const { runs, told, asked } = fakedRuns(state.storage, {
        clock,
        routine: () => routine,
        mayStart: async () => {
          routine = { ...ROUTINE, state: now };
          return "go";
        },
      });
      runs.queue(ROUTINE.routine, clock.now, clock.now + HOUR);
      await runs.drive(clock.now + MINUTE);
      expect(asked).toEqual([]);
      expect(told).toEqual([`ended ${now}`]);
      expect(state.storage.sql.exec("SELECT * FROM routine_runs").toArray()).toEqual([]);
    });
  });

  it("asks under the routine's newest intent when a renewal came while its confirm card waited", async () => {
    await runInDurableObject(stub(), async (_instance, state) => {
      const clock = { now: 1_000_000 };
      let routine: RoutineToRun = ROUTINE;
      const intents: Uint8Array[] = [];
      const { runs } = fakedRuns(state.storage, {
        clock,
        routine: () => routine,
        mayStart: async () => {
          routine = { ...ROUTINE, intent: new Uint8Array([9]), intentId: "renewal" };
          return "go";
        },
        redeem: async (request) => {
          intents.push(request.intent);
          return { kind: "unanswered" };
        },
      });
      runs.queue(ROUTINE.routine, clock.now, clock.now + HOUR);
      await runs.drive(clock.now + MINUTE);
      expect(intents).toEqual([new Uint8Array([9])]);
    });
  });

  it("at home, asks the keeper again while it can't log a release, then skips the occurrence and tells the journal once the window closes", async () => {
    await runInDurableObject(stub(), async (_instance, state) => {
      const clock = { now: 1_000_000 };
      const skipped: string[] = [];
      // The keeper answers 503 `unavailable` while the Unlock Log takes no entry, a full one included: no answer worth more than asking again.
      const { runs, told, asked } = fakedRuns(state.storage, {
        clock,
        keySet: HOME_RECEIPTS,
        journal: { routineFired: () => undefined, routineSkipped: (_routine, _title, code) => void skipped.push(code) },
      });
      runs.queue(ROUTINE.routine, clock.now, clock.now + 4 * MINUTE);
      for (let tries = 0; tries < 4; tries += 1) {
        await runs.drive(clock.now + MINUTE);
        const [row] = state.storage.sql.exec("SELECT retry_at FROM routine_runs").toArray();
        clock.now = Number(row?.retry_at ?? clock.now);
      }
      expect(asked).toHaveLength(4);
      expect(told).toEqual(["ended unavailable"]);
      expect(skipped).toEqual(["unavailable"]);
    });
  });

  const readState = (state: DurableObjectState) =>
    readDiagnostics(
      state.storage.kv,
      state.storage.sql
        .exec("SELECT routine, tries, last_retry, edge_failures FROM routine_runs")
        .toArray()
        .map((row) => ({
          routine: String(row.routine),
          tries: Number(row.tries),
          last_retry: row.last_retry === null ? null : String(row.last_retry),
          edge_failures: Number(row.edge_failures),
        })),
    );

  it("keeps delivering a routine whatever number of its runs the person has not read", async () => {
    await runInDurableObject(stub(), async (_instance, state) => {
      const clock = { now: 1_000_000 };
      const skipped: string[] = [];
      const journal = { routineFired: () => undefined, routineSkipped: (_routine: string, _title: string, code: string) => void skipped.push(code) };
      state.storage.kv.put(`routine.unseen.${ROUTINE.routine}`, 5);
      const lab = fakedRuns(state.storage, { clock, journal });
      lab.runs.queue(ROUTINE.routine, clock.now, clock.now + HOUR);
      await lab.runs.drive(clock.now + MINUTE);
      // not held: the occurrence went on to ask for its release
      expect(lab.asked).toEqual([clock.now]);
      expect(skipped).toEqual([]);
    });
  });

  it("keeps the codes of an occurrence that waits and one that gives up, for the diagnostic read", async () => {
    await runInDurableObject(stub(), async (_instance, state) => {
      const clock = { now: 1_000_000 };
      const { runs } = fakedRuns(state.storage, { clock });
      runs.queue(ROUTINE.routine, clock.now, clock.now + 4 * MINUTE);
      await runs.drive(clock.now + MINUTE);
      expect(readState(state)).toEqual([
        { routine: ROUTINE.routine, lastRetry: "unanswered", tries: 1, retryAt: clock.now + 30_000, edgeFailures: 0, unseen: 0, outcomes: [] },
      ]);
      for (let tries = 0; tries < 3; tries += 1) {
        clock.now = Number(state.storage.sql.exec("SELECT retry_at FROM routine_runs").one().retry_at);
        await runs.drive(clock.now + MINUTE);
      }
      expect(readState(state)[0]).toMatchObject({ lastCode: "unavailable", lastAt: clock.now, outcomes: [{ code: "unavailable" }] });
    });
  });

  it("asks again after no answer, waiting longer each time, until the window closes", async () => {
    await runInDurableObject(stub(), async (_instance, state) => {
      const clock = { now: 1_000_000 };
      const { runs, told, asked } = fakedRuns(state.storage, { clock });
      runs.queue(ROUTINE.routine, clock.now, clock.now + 4 * MINUTE);
      for (let tries = 0; tries < 4; tries += 1) {
        await runs.drive(clock.now + MINUTE);
        const [row] = state.storage.sql.exec("SELECT retry_at FROM routine_runs").toArray();
        clock.now = Number(row?.retry_at ?? clock.now);
      }
      // After 30 seconds, a minute and two minutes; five more would pass the window's end, so it is given up as unavailable.
      expect(asked).toEqual([1_000_000, 1_030_000, 1_090_000, 1_210_000]);
      expect(told).toEqual(["ended unavailable"]);
      expect(state.storage.sql.exec("SELECT * FROM routine_runs").toArray()).toEqual([]);
    });
  });

  it("registers the routine before it asks, and asks nothing while the registration is refused", async () => {
    await runInDurableObject(stub(), async (_instance, state) => {
      const clock = { now: 1_000_000 };
      const { runs, asked } = fakedRuns(state.storage, { clock, desk: { registered: async () => false } as never });
      runs.queue(ROUTINE.routine, clock.now, clock.now + HOUR);
      await runs.drive(clock.now + MINUTE);
      expect(asked).toEqual([]);
      expect(state.storage.sql.exec("SELECT tries, last_retry, edge_failures FROM routine_runs").one()).toEqual({
        tries: 1,
        last_retry: "unregistered",
        edge_failures: 0,
      });
    });
  });

  // A release the Worker made counts against the occurrence's four, and each restart asks again: a failure of ours after it ends the occurrence at the third.
  it("ends an occurrence whose run fails three times after its release, with the journal's words and no card, and ends nothing at two", async () => {
    const released = { kind: "released", receipt: new Uint8Array([1]), release: new Uint8Array([1]), retry: false, logged: true } as never;
    const open = (taken: () => Promise<void>): Partial<RoutineRunsHost> => ({
      keys: {
        verifyBackground: async () => ({ ok: true }) as never,
        activationKeyObject: new Uint8Array([2]),
        holds: () => false,
        openRelease: () => ({ ok: true, seq: 1, receiptId: new Uint8Array([1]), live: {} }) as never,
        dropRelease: () => undefined,
      } as never,
      redeem: async () => released,
      keySet: HOME_RECEIPTS,
      desk: {
        receiptTaken: taken,
        registered: async () => true,
        appOf: () => ({}) as never,
      } as never,
    });
    await runInDurableObject(stub(), async (_instance, state) => {
      const clock = { now: 1_000_000 };
      const skipped: string[] = [];
      const journal = { routineFired: () => undefined, routineSkipped: (_routine: string, _title: string, code: string) => void skipped.push(code) };
      const { runs, told } = fakedRuns(state.storage, {
        clock,
        journal,
        failed: () => undefined,
        ...open(async () => {
          throw new Error("boom");
        }),
      });
      runs.queue(ROUTINE.routine, clock.now, clock.now + 4 * HOUR);
      for (let tries = 0; tries < 2; tries += 1) {
        await runs.drive(clock.now + MINUTE);
        expect(state.storage.sql.exec("SELECT last_retry, edge_failures FROM routine_runs").one()).toEqual({ last_retry: "threw", edge_failures: tries + 1 });
        clock.now = Number(state.storage.sql.exec("SELECT retry_at FROM routine_runs").one().retry_at);
      }
      expect(told).toEqual([]);
      await runs.drive(clock.now + MINUTE);
      expect(told).toEqual(["ended failed"]);
      expect(skipped).toEqual(["failed"]);
      expect(state.storage.sql.exec("SELECT * FROM routine_runs").toArray()).toEqual([]);
    });
    await runInDurableObject(stub(), async (_instance, state) => {
      const clock = { now: 1_000_000 };
      let calls = 0;
      const { runs, told } = fakedRuns(state.storage, {
        clock,
        failed: () => undefined,
        ...open(async () => {
          calls += 1;
          if (calls < 3) {
            throw new Error("boom");
          }
        }),
      });
      runs.queue(ROUTINE.routine, clock.now, clock.now + 4 * HOUR);
      for (let tries = 0; tries < 2; tries += 1) {
        await runs.drive(clock.now + MINUTE);
        clock.now = Number(state.storage.sql.exec("SELECT retry_at FROM routine_runs").one().retry_at);
      }
      expect(told).toEqual([]);
      // The third try gets as far as the run (which the fake store can't start), so two failures never end an occurrence.
      await runs.drive(clock.now + MINUTE);
      expect(calls).toBe(3);
    });
  });

  it("keeps asking through ten unanswered tries in the window, never ending it early", async () => {
    await runInDurableObject(stub(), async (_instance, state) => {
      const clock = { now: 1_000_000 };
      const { runs, told, asked } = fakedRuns(state.storage, { clock });
      runs.queue(ROUTINE.routine, clock.now, clock.now + 6 * HOUR);
      for (let tries = 0; tries < 10; tries += 1) {
        await runs.drive(clock.now + MINUTE);
        clock.now = Number(state.storage.sql.exec("SELECT retry_at FROM routine_runs").one().retry_at);
      }
      expect(asked).toHaveLength(10);
      expect(told).toEqual([]);
      expect(state.storage.sql.exec("SELECT last_retry, edge_failures FROM routine_runs").one()).toEqual({ last_retry: "unanswered", edge_failures: 0 });
    });
  });

  it("asks again at the occurrence's time when it was early, and hands every other refusal to the desk", async () => {
    await runInDurableObject(stub(), async (_instance, state) => {
      const clock = { now: 1_000_000 };
      const answers: Redeemed[] = [
        { kind: "refused", code: "not_due" },
        { kind: "refused", code: "no_deposit" },
      ];
      const { runs, told } = fakedRuns(state.storage, { clock, redeem: async () => answers.shift() ?? { kind: "unanswered" } });
      runs.queue(ROUTINE.routine, clock.now + MINUTE, clock.now + HOUR);
      await runs.drive(clock.now + MINUTE);
      expect(state.storage.sql.exec("SELECT retry_at FROM routine_runs").one().retry_at).toBe(clock.now + MINUTE);
      expect(told).toEqual([]);
      clock.now += MINUTE;
      await runs.drive(clock.now + MINUTE);
      expect(told).toEqual(["refused no_deposit"]);
      expect(state.storage.sql.exec("SELECT * FROM routine_runs").toArray()).toEqual([]);
    });
  });
  // Rule 50 for `budget_exhausted`: an occurrence released before under this root is spent alone; a first ask refused, or a root's releases gone, asks to sign again.
  it("ends an occurrence released before under this root when the Worker refuses its budget, 14 days running, and asks to sign again only without that mark", async () => {
    await runInDurableObject(stub(), async (_instance, state) => {
      const clock = { now: Date.UTC(2026, 9, 1, 16) };
      const refusing = { redeem: async () => ({ kind: "refused", code: "budget_exhausted" }) as never };
      const { runs, told } = fakedRuns(state.storage, { clock, ...refusing });
      for (let day = 0; day < 14; day += 1) {
        runs.queue(ROUTINE.routine, clock.now, clock.now + HOUR);
        state.storage.sql.exec("UPDATE routine_runs SET released_root = ?", ROUTINE.rootId);
        await runs.drive(clock.now + MINUTE);
        expect(state.storage.sql.exec("SELECT * FROM routine_runs").toArray()).toEqual([]);
        clock.now += DAY;
      }
      expect(told).toEqual(Array.from({ length: 14 }, () => "ended occurrence_spent"));

      // The root's own releases gone: refused at an occurrence's first ask, which asks to sign again.
      const first = fakedRuns(state.storage, { clock, ...refusing });
      first.runs.queue(ROUTINE.routine, clock.now, clock.now + HOUR);
      await first.runs.drive(clock.now + MINUTE);
      expect(first.told).toEqual(["refused budget_exhausted"]);
      // After signing again, the new root's marker is its own: refused under it, the occurrence alone is spent.
      clock.now += DAY;
      const renewed = fakedRuns(state.storage, { clock, ...refusing, routine: () => ({ ...ROUTINE, rootId: "new-root", intentId: "new-root" }) });
      renewed.runs.queue(ROUTINE.routine, clock.now, clock.now + HOUR);
      state.storage.sql.exec("UPDATE routine_runs SET released_root = 'new-root'");
      await renewed.runs.drive(clock.now + MINUTE);
      expect(renewed.told).toEqual(["ended occurrence_spent"]);
      // A mark under an older root says nothing of the new root's budget: its refusal asks to sign again.
      clock.now += DAY;
      const stale = fakedRuns(state.storage, { clock, ...refusing, routine: () => ({ ...ROUTINE, rootId: "newer-root", intentId: "newer-root" }) });
      stale.runs.queue(ROUTINE.routine, clock.now, clock.now + HOUR);
      state.storage.sql.exec("UPDATE routine_runs SET released_root = 'new-root'");
      await stale.runs.drive(clock.now + MINUTE);
      expect(stale.told).toEqual(["refused budget_exhausted"]);
    });
  });

  it("refuses a run now with the first code that applies: a routine it doesn't list, one stopping, one running, no session, no model", async () => {
    await runInDurableObject(stub(), async (_instance, state) => {
      const clock = { now: 1_000_000 };
      const unlocked = { verifyBackground: async () => ({ ok: true }) as never, activationKeyObject: new Uint8Array([2]), unlocked: true, holds: () => true };
      const answer = (overrides: Partial<RoutineRunsHost>) =>
        fakedRuns(state.storage, { clock, keys: unlocked as never, ...overrides }).runs.runNow(ROUTINE.routine);
      const desk = (forRun: () => RoutineToRun | undefined) => ({ forRun, isCancelled: () => false, cancelled: () => [] }) as never;
      expect(answer({ desk: desk(() => undefined) })).toEqual({ outcome: "refused", code: "unknown_routine" });
      expect(answer({ desk: desk(() => ({ ...ROUTINE, state: "stopping" })), keys: {} as never })).toEqual({ outcome: "refused", code: "stopping" });
      expect(answer({ keys: { ...unlocked, unlocked: false } as never })).toEqual({ outcome: "refused", code: "locked" });
      expect(answer({ model: () => undefined })).toEqual({ outcome: "refused", code: "unavailable" });
      const { runs } = fakedRuns(state.storage, { clock, keys: unlocked as never });
      runs.queue(ROUTINE.routine, clock.now, clock.now + HOUR);
      expect(runs.runNow(ROUTINE.routine)).toEqual({ outcome: "refused", code: "running" });
      state.storage.sql.exec("DELETE FROM routine_runs");
      // A paused routine runs now: pausing stops only the occurrences asked for at the key-release Worker.
      const paused = fakedRuns(state.storage, { clock, keys: unlocked as never, desk: desk(() => ({ ...ROUTINE, state: "paused" })) }).runs;
      expect(paused.runNow(ROUTINE.routine)).toEqual({ outcome: "started" });
      expect(paused.runNow(ROUTINE.routine)).toEqual({ outcome: "refused", code: "running" });
    });
  });

  // The day's ceiling is a way round nobody gets: a run now is held to what an occurrence is (`#skip`), so a button's repeat taps cost what scheduled runs do.
  it("refuses a run now `unavailable` once the routines' day, the account's day or the week's Sparks stop an occurrence, and starts it with them open", async () => {
    await runInDurableObject(stub(), async (_instance, state) => {
      const clock = { now: Date.UTC(2026, 9, 16, 12) };
      const unlocked = { verifyBackground: async () => ({ ok: true }) as never, activationKeyObject: new Uint8Array([2]), unlocked: true, holds: () => true };
      const attempt = (overrides: Partial<RoutineRunsHost> = {}) =>
        fakedRuns(state.storage, { clock, keys: unlocked as never, ...overrides }).runs.runNow(ROUTINE.routine);
      const refused = { outcome: "refused", code: "unavailable" };
      // The routines' own day is spent: the ledger an occurrence is held to.
      state.storage.kv.put("routines.day", { day: dayKey(clock.now), usd: 0.999999, calls: ROUTINE_DAY_CEILING.calls });
      expect(attempt()).toEqual(refused);
      expect(state.storage.sql.exec("SELECT * FROM routine_runs").toArray()).toEqual([]);
      // Another routine's run in flight holds its reserve against the day too.
      state.storage.kv.put("routines.day", { day: dayKey(clock.now), usd: 0, calls: 0 });
      state.storage.sql.exec(
        "INSERT INTO routine_runs (routine, occurrence, until, retry_at, tries, status, reserved) VALUES ('other', ?, ?, ?, 0, 'running', ?)",
        clock.now,
        clock.now + HOUR,
        clock.now,
        ROUTINE_DAY_CEILING.usd,
      );
      expect(attempt()).toEqual(refused);
      state.storage.sql.exec("DELETE FROM routine_runs");
      // The account's day, which every feature's paid work counts toward.
      expect(attempt({ dayLimited: () => true })).toEqual(refused);
      // The week's Sparks: refused unless the person's own model answers, whose thinking costs none.
      expect(attempt({ weekLimited: () => true, ownHealthy: () => false })).toEqual(refused);
      expect(attempt({ weekLimited: () => true })).toEqual(refused);
      expect(state.storage.sql.exec("SELECT * FROM routine_runs").toArray()).toEqual([]);
      expect(attempt({ weekLimited: () => true, ownHealthy: () => true })).toEqual({ outcome: "started" });
      state.storage.sql.exec("DELETE FROM routine_runs");
      // With the day open it starts, as it did.
      expect(attempt({ dayLimited: () => false, weekLimited: () => false })).toEqual({ outcome: "started" });
    });
  });

  // A run now holds its run's limit from the tap, as an occurrence does once let through, so taps on several routines cannot all pass the day together.
  it("refuses a run now of a second routine once the first, still queued, holds the last of the day", async () => {
    await runInDurableObject(stub(), async (_instance, state) => {
      const clock = { now: Date.UTC(2026, 9, 16, 12) };
      const unlocked = { verifyBackground: async () => ({ ok: true }) as never, activationKeyObject: new Uint8Array([2]), unlocked: true, holds: () => true };
      const tap = (routine: string) =>
        fakedRuns(state.storage, { clock, keys: unlocked as never, routine: () => ({ ...ROUTINE, routine }) }).runs.runNow(routine);
      // one cent under the ceiling: a run's whole most does not fit
      state.storage.kv.put("routines.day", { day: dayKey(clock.now), usd: ROUTINE_DAY_CEILING.usd - 0.01, calls: 0 });
      expect(tap("routineA")).toEqual({ outcome: "started" });
      expect(Number(state.storage.sql.exec("SELECT reserved FROM routine_runs WHERE routine = 'routineA'").one().reserved)).toBe(ROUTINE_RUN_LIMITS.maxCostUsd);
      expect(tap("routineB")).toEqual({ outcome: "refused", code: "unavailable" });
      expect(state.storage.sql.exec("SELECT routine FROM routine_runs").toArray()).toEqual([{ routine: "routineA" }]);
      // a run that never begins books nothing: the day's ledger is as it was
      state.storage.sql.exec("DELETE FROM routine_runs");
      expect(readLedger(state.storage.kv.get("routines.day"))).toEqual({ day: dayKey(clock.now), usd: ROUTINE_DAY_CEILING.usd - 0.01, calls: 0 });
    });
  });

  it("tells the devices a run now ended too late when it gave up waiting for the keys, and stopped when its routine was forgotten while it waited", async () => {
    await runInDurableObject(stub(), async (_instance, state) => {
      const clock = { now: Date.UTC(2026, 9, 16, 12) };
      const unlocked = { verifyBackground: async () => ({ ok: true }) as never, activationKeyObject: new Uint8Array([2]), unlocked: true, holds: () => true };
      const sent: unknown[] = [];
      const send: RoutineRunsHost["send"] = (frame) => {
        sent.push(frame);
      };
      expect(fakedRuns(state.storage, { clock, keys: unlocked as never }).runs.runNow(ROUTINE.routine)).toEqual({ outcome: "started" });
      const until = Number(state.storage.sql.exec("SELECT until FROM routine_runs").one().until);
      // the keys went and did not come back: its last try finds the hour nearly up
      clock.now = until - 1;
      await fakedRuns(state.storage, { clock, send }).runs.drive(until + HOUR);
      expect(sent).toEqual([{ type: "routine_run_end", routine: ROUTINE.routine, ended: "too_late", said: false }]);
      expect(state.storage.sql.exec("SELECT * FROM routine_runs").toArray()).toEqual([]);
      // the routine was forgotten while it waited
      clock.now = Date.UTC(2026, 9, 16, 12);
      sent.length = 0;
      expect(fakedRuns(state.storage, { clock, keys: unlocked as never }).runs.runNow(ROUTINE.routine)).toEqual({ outcome: "started" });
      const gone = { forRun: () => undefined, isCancelled: () => false, cancelled: () => [] } as unknown as RoutineRunsHost["desk"];
      await fakedRuns(state.storage, { clock, send, desk: gone }).runs.drive(clock.now + HOUR);
      expect(sent).toEqual([{ type: "routine_run_end", routine: ROUTINE.routine, ended: "stopped", said: false }]);
      expect(state.storage.sql.exec("SELECT * FROM routine_runs").toArray()).toEqual([]);
    });
  });

  // A look routine is a routine like any other here: a person (or the model, in a turn they are in) runs it now, and it is served as one.
  it("starts a run now of a look routine for a device and for the model, as for any routine, and serves it", async () => {
    await runInDurableObject(stub(), async (_instance, state) => {
      const clock = { now: 1_000_000 };
      const unlocked = { verifyBackground: async () => ({ ok: true }) as never, activationKeyObject: new Uint8Array([2]), unlocked: true, holds: () => true };
      const { runs } = fakedRuns(state.storage, { clock, keys: unlocked as never, routine: () => ({ ...ROUTINE, look: true }) });
      expect(runs.runNow(ROUTINE.routine, "device")).toEqual({ outcome: "started" });
      expect(state.storage.sql.exec("SELECT kind FROM routine_runs").toArray()).toEqual([{ kind: "now" }]);
      state.storage.sql.exec("DELETE FROM routine_runs");
      expect(runNowForModel(runs.runNow(ROUTINE.routine, "model"))).toBe("started");
    });
  });

  it("holds a look routine's run to the look limits and its failures silent, and any other routine's to the routine limits", () => {
    expect(LOOK_RUNS_OPTIONS).toMatchObject({ limits: LOOK_RUN_LIMITS, browserLimits: LOOK_RUN_LIMITS, checkIn: true, maxRuns: 1, quiet: true });
    expect(LOOK_RUNS_OPTIONS.limits).toEqual({ maxCostUsd: 0.08 });
    expect(ROUTINE_RUNS_OPTIONS).not.toHaveProperty("checkIn");
  });

  // A look routine has no days, hours or gap of its own any more: the desk's generic gap is all that keeps two occurrences apart, and the routines' day is its day.
  describe("a look routine in the routines' day", () => {
    const lookRoutine: RoutineToRun = { ...ROUTINE, look: true };
    const at = (hour: number, minute = 0) => Date.UTC(2026, 9, 28, hour, minute);

    it("runs at 03:00 local and twice within 30 minutes when the desk hands both over: no quiet hours and no gap of its own", async () => {
      await runInDurableObject(stub(), async (_instance, state) => {
        const clock = { now: at(3) };
        const { runs, told, asked } = fakedRuns(state.storage, { clock, routine: () => lookRoutine });
        runs.queue(lookRoutine.routine, clock.now, clock.now + HOUR);
        await runs.drive(clock.now + MINUTE);
        expect(asked).toEqual([clock.now]);
        clock.now += 20 * MINUTE;
        runs.queue(lookRoutine.routine, clock.now, clock.now + HOUR);
        await runs.drive(clock.now + MINUTE);
        expect(asked).toEqual([at(3), clock.now]);
        expect(told).not.toContain("ended quiet_hours");
        expect(told).not.toContain("ended too_soon");
      });
    });

    it("holds back a look run's own limit, not a routine's, and shares the routines' day with them", async () => {
      await runInDurableObject(stub(), async (_instance, state) => {
        const clock = { now: at(12) };
        const { runs } = fakedRuns(state.storage, { clock, routine: () => lookRoutine });
        runs.queue(lookRoutine.routine, clock.now, clock.now + HOUR);
        await runs.drive(clock.now + MINUTE);
        expect(Number(state.storage.sql.exec("SELECT reserved FROM routine_runs").one().reserved)).toBe(LOOK_RUN_LIMITS.maxCostUsd);
        const ordinary = fakedRuns(state.storage, { clock });
        ordinary.runs.queue("anotherRoutine", clock.now, clock.now + HOUR);
        await ordinary.runs.drive(clock.now + MINUTE);
        expect(
          state.storage.sql
            .exec("SELECT reserved FROM routine_runs WHERE routine = ?", "anotherRoutine")
            .toArray()
            .map((row) => row.reserved),
        ).toEqual([ROUTINE_RUN_LIMITS.maxCostUsd]);
      });
    });

    it("raises the routines' day by the old check-in's own day, and counts a look run in it: with the day spent it redeems nothing", async () => {
      expect(ROUTINE_DAY_CEILING).toEqual({ usd: 1.4, calls: 104 });
      await runInDurableObject(stub(), async (_instance, state) => {
        const clock = { now: at(12) };
        const { runs, told, asked } = fakedRuns(state.storage, { clock, routine: () => lookRoutine });
        state.storage.kv.put("routines.day", { day: dayKey(clock.now), usd: 0.5, calls: ROUTINE_DAY_CEILING.calls });
        runs.queue(lookRoutine.routine, clock.now, clock.now + HOUR);
        await runs.drive(clock.now + MINUTE);
        expect(told).toEqual(["ended day_limit"]);
        expect(asked).toEqual([]);
      });
    });

    it("books a look run that was dropped before it reported its end to the routines' day, at its own limit", async () => {
      await runInDurableObject(stub(), async (_instance, state) => {
        const clock = { now: at(12) };
        const { runs } = fakedRuns(state.storage, { clock, routine: () => lookRoutine });
        runs.queue(lookRoutine.routine, clock.now, clock.now + HOUR);
        state.storage.sql.exec("UPDATE routine_runs SET status = 'running', reserved = ?", LOOK_RUN_LIMITS.maxCostUsd);
        runs.forget(lookRoutine.routine);
        expect(readLedger(state.storage.kv.get("routines.day"))).toEqual({ day: dayKey(clock.now), usd: LOOK_RUN_LIMITS.maxCostUsd, calls: 1 });
        expect(state.storage.kv.get("checkin.day")).toBeUndefined();
      });
    });

    it("forgets a cancelled routine's memory of what it said", async () => {
      await runInDurableObject(stub(), async (_instance, state) => {
        const clock = { now: at(12) };
        const { runs } = fakedRuns(state.storage, { clock });
        state.storage.kv.put(`routine.said.${ROUTINE.routine}`, [3, 5]);
        runs.forget(ROUTINE.routine);
        expect(state.storage.kv.get(`routine.said.${ROUTINE.routine}`)).toBeUndefined();
      });
    });
  });

  it("serves a run now under no release: it waits for the session's keys within the hour, skips an occurrence due meanwhile, and tells the desk nothing", async () => {
    await runInDurableObject(stub(), async (_instance, state) => {
      const clock = { now: 1_000_000 };
      const keys = { verifyBackground: async () => ({ ok: true }) as never, activationKeyObject: new Uint8Array([2]), unlocked: true, holds: () => true };
      const sent: ServerFrame[] = [];
      const { runs, told, asked } = fakedRuns(state.storage, { clock, keys: keys as never, send: (frame) => void sent.push(frame) });
      expect(runs.runNow(ROUTINE.routine)).toEqual({ outcome: "started" });
      expect(state.storage.sql.exec("SELECT kind, until FROM routine_runs").toArray()).toEqual([{ kind: "now", until: clock.now + RUN_NOW_MS }]);
      // The session's keys went before the alarm: it waits for them, as a try that got no answer does.
      keys.unlocked = false;
      await runs.drive(clock.now + MINUTE);
      expect(Number(state.storage.sql.exec("SELECT retry_at FROM routine_runs").one().retry_at)).toBe(clock.now + 30_000);
      runs.queue(ROUTINE.routine, clock.now + MINUTE, clock.now + HOUR);
      expect(state.storage.sql.exec("SELECT kind FROM routine_runs").toArray()).toEqual([{ kind: "now" }]);
      clock.now += RUN_NOW_MS;
      await runs.drive(clock.now + MINUTE);
      expect(state.storage.sql.exec("SELECT * FROM routine_runs").toArray()).toEqual([]);
      expect(asked).toEqual([]);
      expect(told).toEqual([]);
      // Its hour went by waiting for keys: the devices that speak `routine_run_end` are told it ended too late and said nothing, and the note it left is gone.
      expect(sent).toEqual([{ type: "routine_run_end", routine: ROUTINE.routine, ended: "too_late", said: false }]);
      expect(state.storage.kv.get(`routine.now_from.${ROUTINE.routine}`)).toBeUndefined();
    });
  });

  it("tells a run now ended whether the routine said anything since it began: its newest message then is the mark, not a count", async () => {
    await runInDurableObject(stub(), async (_instance, state) => {
      const clock = { now: 1_000_000 };
      const keys = { verifyBackground: async () => ({ ok: true }) as never, activationKeyObject: new Uint8Array([2]), unlocked: true, holds: () => true };
      const sent: ServerFrame[] = [];
      const { runs } = fakedRuns(state.storage, { clock, keys: keys as never, send: (frame) => void sent.push(frame) });
      state.storage.kv.put(`routine.said.${ROUTINE.routine}`, [3, 5]);
      expect(runs.runNow(ROUTINE.routine)).toEqual({ outcome: "started" });
      expect(state.storage.kv.get(`routine.now_from.${ROUTINE.routine}`)).toBe(5);
      // The run said one more message (seq 6) and its window closed: said is true, and ended is how the hour went.
      state.storage.kv.put(`routine.said.${ROUTINE.routine}`, [3, 5, 6]);
      keys.unlocked = false;
      clock.now += RUN_NOW_MS;
      await runs.drive(clock.now + MINUTE);
      expect(sent).toEqual([{ type: "routine_run_end", routine: ROUTINE.routine, ended: "too_late", said: true }]);
    });
  });
});
