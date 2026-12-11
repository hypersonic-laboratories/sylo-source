// The hourly memory upkeep: when it starts (one message is enough, an hour apart, as many a day as the person's conversation asks for, only inside the window a paid call may start in), what
// its parts do in order, and that no part has a cap of its own. The host here is a fake: the parts record that they ran and spend through the account's guard.
import { describe, expect, it } from "vitest";
import type { LogEvent, LogFields } from "./log.ts";
import { MemoryUpkeep, UPKEEP_GAP_MS, UPKEEP_QUIET_MS, type UpkeepHost, type UpkeepPart, type UpkeepSeen, type UpkeepWork } from "./memory-upkeep.ts";
import type { PersonGuard } from "./model/spend.ts";

const AT = Date.UTC(2026, 9, 20, 0, 30, 0);
const HOUR = 60 * 60_000;

interface Rig {
  readonly upkeep: MemoryUpkeep;
  readonly flags: {
    on: boolean;
    ready: boolean;
    window: boolean;
    turning: boolean;
    unswept: boolean;
    /** The parts that have no work. */
    idle: Set<UpkeepPart>;
  };
  readonly clock: { at: number };
  readonly ran: UpkeepPart[];
  readonly seen: UpkeepSeen[];
  readonly wakes: number[];
  readonly logs: { event: LogEvent; fields: LogFields }[];
  readonly failed: unknown[];
  /** What the account's guard was asked to record. */
  readonly booked: number[];
  /** What each part does inside its run, given the account's guard its models are built on. */
  readonly doing: Partial<Record<UpkeepPart, (guard: PersonGuard) => void>>;
  readonly kv: Map<string, unknown>;
  /** The account's guard the parts' models are built on; `refusing` is the account's day used up. */
  readonly account: { refusing: boolean; guard: PersonGuard };
}

function rig(parts: readonly UpkeepPart[] = ["catchup", "filing", "merge", "relationships", "aboutthem"]): Rig {
  const kv = new Map<string, unknown>();
  const clock = { at: AT };
  const flags: Rig["flags"] = { on: true, ready: true, window: true, turning: false, unswept: true, idle: new Set() };
  const ran: UpkeepPart[] = [];
  const seen: UpkeepSeen[] = [];
  const wakes: number[] = [];
  const logs: Rig["logs"] = [];
  const failed: unknown[] = [];
  const booked: number[] = [];
  const doing: Rig["doing"] = {};
  const account = { refusing: false, guard: undefined as unknown as PersonGuard };
  account.guard = {
    allows: () => !account.refusing,
    record: (usd: number) => {
      booked.push(usd);
    },
    category: "mepedia",
  } as unknown as PersonGuard;
  const work = (part: UpkeepPart): UpkeepWork => ({
    due: async (each) => {
      seen.push(each);
      return !flags.idle.has(part);
    },
    run: async () => {
      ran.push(part);
      doing[part]?.(account.guard);
    },
  });
  const host: UpkeepHost = {
    log: (event, fields) => logs.push({ event, fields }),
    storage: { kv: { get: <T>(key: string) => kv.get(key) as T | undefined, put: (key, value) => void kv.set(key, value), delete: (key) => kv.delete(key) } },
    now: () => clock.at,
    on: () => flags.on,
    ready: () => flags.ready,
    window: () => flags.window,
    turning: () => flags.turning,
    wakeAt: (at) => wakes.push(at),
    failed: (error) => failed.push(error),
    unswept: async () => flags.unswept,
    parts: Object.fromEntries(parts.map((part) => [part, work(part)])),
  };
  const upkeep = new MemoryUpkeep(host);
  return { upkeep, flags, clock, ran, seen, wakes, logs, failed, booked, doing, kv, account };
}

const events = (r: Rig, event: LogEvent): LogFields[] => r.logs.filter((line) => line.event === event).map((line) => line.fields);

describe("when the upkeep starts", () => {
  it("runs for one unswept message, and says which parts it has, then how long it took", async () => {
    const r = rig();
    r.upkeep.soon();
    expect(r.wakes).toEqual([AT + UPKEEP_QUIET_MS]);
    r.clock.at = AT + UPKEEP_QUIET_MS;
    await r.upkeep.alarm();
    expect(r.ran).toEqual(["catchup", "filing", "merge", "relationships", "aboutthem"]);
    expect(events(r, "upkeep.start")).toEqual([{ parts: "catchup,filing,merge,relationships,aboutthem" }]);
    expect(events(r, "upkeep.done")).toHaveLength(1);
    expect(events(r, "upkeep.done")[0]).toMatchObject({ ms: 0 });
  });

  it("does not run before the quiet time is up", async () => {
    const r = rig();
    r.upkeep.soon();
    await r.upkeep.alarm();
    expect(r.ran).toEqual([]);
    expect(r.wakes).toEqual([AT + UPKEEP_QUIET_MS, AT + UPKEEP_QUIET_MS]);
  });

  it("makes no run when nothing waits and no note was written", async () => {
    const r = rig();
    r.flags.unswept = false;
    r.upkeep.soon();
    r.clock.at = AT + UPKEEP_QUIET_MS;
    await r.upkeep.alarm();
    expect(r.ran).toEqual([]);
    expect(events(r, "upkeep.start")).toEqual([]);
    expect(events(r, "upkeep.skipped")).toEqual([{ why: "nothing", forced: false }]);
  });

  it("runs for a note written since the last run, with no message waiting, and tells the parts so", async () => {
    const r = rig();
    r.flags.unswept = false;
    r.flags.idle.add("catchup");
    r.upkeep.noted();
    r.clock.at = AT + UPKEEP_QUIET_MS;
    await r.upkeep.alarm();
    expect(r.ran).toEqual(["filing", "merge", "relationships", "aboutthem"]);
    expect(r.seen.every((each) => each.noted && !each.caughtUp)).toBe(true);
    // the mark is answered: the next run, with nothing new, makes none
    r.clock.at += HOUR;
    r.upkeep.soon();
    r.clock.at += UPKEEP_QUIET_MS;
    r.ran.length = 0;
    await r.upkeep.alarm();
    expect(r.ran).toEqual([]);
  });

  it("runs the relationships part for a note alone, but only inside the window", async () => {
    const r = rig();
    r.flags.unswept = false;
    r.flags.idle.add("catchup");
    r.upkeep.noted();
    r.flags.window = false;
    r.clock.at = AT + UPKEEP_QUIET_MS;
    await r.upkeep.alarm();
    expect(r.ran).toEqual([]);
    r.flags.window = true;
    await r.upkeep.alarm();
    expect(r.ran).toContain("relationships");
    expect(r.seen.filter((each) => each.noted && !each.caughtUp)).not.toHaveLength(0);
  });

  it("skips a part with nothing to do, and tells the parts after the catch-up that it wrote", async () => {
    const r = rig();
    r.flags.idle.add("filing");
    r.flags.idle.add("relationships");
    r.upkeep.soon();
    r.clock.at = AT + UPKEEP_QUIET_MS;
    await r.upkeep.alarm();
    expect(r.ran).toEqual(["catchup", "merge", "aboutthem"]);
    expect(r.seen.at(-1)).toMatchObject({ caughtUp: true });
  });

  it("is never later than the hour mark in a long conversation, and never sooner than an hour after the last run", async () => {
    const r = rig();
    // a message a minute for 90 minutes: the quiet time never comes, the hour mark does
    for (let minute = 0; minute < 61; minute++) {
      r.clock.at = AT + minute * 60_000;
      r.upkeep.soon();
    }
    expect(r.kv.get("upkeep.due")).toBe(AT + HOUR);
    r.clock.at = AT + HOUR;
    await r.upkeep.alarm();
    expect(r.ran).toHaveLength(5);
    // the next message comes at once: its due time waits for the hour after the run
    r.upkeep.soon();
    expect(r.kv.get("upkeep.due")).toBe(AT + 2 * HOUR);
  });

  it("makes at most one run an hour: an early alarm waits for the hour", async () => {
    const r = rig();
    r.upkeep.soon();
    r.clock.at = AT + UPKEEP_QUIET_MS;
    await r.upkeep.alarm();
    expect(events(r, "upkeep.done")).toHaveLength(1);
    r.clock.at += 10 * 60_000;
    expect(await r.upkeep.run(false)).toEqual({ ran: false, why: "hour" });
    expect(events(r, "upkeep.done")).toHaveLength(1);
    expect(r.kv.get("upkeep.due")).toBe(AT + UPKEEP_QUIET_MS + UPKEEP_GAP_MS);
  });

  // Breaks if the upkeep counts its runs a day again: past the old eight, a long day's conversation is still kept as it goes, each call booked to the account.
  it("runs past the eighth in a local day, an hour apart, each part's call booked to the account's guard", async () => {
    const r = rig(["catchup"]);
    r.doing.catchup = (guard) => {
      expect(guard.allows()).toBe(true);
      guard.record(0.01, 1);
    };
    for (let each = 0; each < 12; each++) {
      expect(await r.upkeep.run(false), `run ${each + 1}`).toEqual({ ran: true, parts: ["catchup"] });
      r.clock.at += UPKEEP_GAP_MS;
    }
    expect(r.ran).toHaveLength(12);
    expect(r.booked).toEqual(Array.from({ length: 12 }, () => 0.01));
    expect(r.kv.has("upkeep.day")).toBe(false);
    expect(events(r, "upkeep.skipped")).toEqual([]);
  });

  it("past the eighth, ends quietly where the account's day is used up: the part finds the guard refusing, books nothing and reports nothing", async () => {
    const r = rig(["catchup"]);
    const answers: boolean[] = [];
    r.doing.catchup = (guard) => {
      answers.push(guard.allows());
      if (guard.allows()) {
        guard.record(0.01, 1);
      }
    };
    for (let each = 0; each < 9; each++) {
      await r.upkeep.run(false);
      r.clock.at += UPKEEP_GAP_MS;
    }
    r.account.refusing = true;
    expect(await r.upkeep.run(false)).toEqual({ ran: true, parts: ["catchup"] });
    expect(answers).toEqual([...Array.from({ length: 9 }, () => true), false]);
    expect(r.booked).toHaveLength(9);
    expect(r.failed).toEqual([]);
  });

  it("starts nothing outside the window a paid call may start in, and arms no alarm for it", async () => {
    const r = rig();
    r.flags.window = false;
    r.upkeep.soon();
    r.wakes.length = 0;
    r.clock.at = AT + UPKEEP_QUIET_MS;
    await r.upkeep.alarm();
    expect(await r.upkeep.run(false)).toEqual({ ran: false, why: "window" });
    expect(r.ran).toEqual([]);
    expect(events(r, "upkeep.start")).toEqual([]);
    expect(events(r, "upkeep.skipped")).toEqual([
      { why: "window", forced: false },
      { why: "window", forced: false },
    ]);
    expect(r.wakes).toEqual([]);
    // the window opens (a client connects): the due time still stands
    r.flags.window = true;
    await r.upkeep.alarm();
    expect(r.ran).toHaveLength(5);
  });

  it("counts the idle tail from the last client's leaving, kept so a restart inside it knows", () => {
    const r = rig();
    expect(r.upkeep.leftWithin(5 * 60_000)).toBe(false);
    r.upkeep.clientsLeft();
    r.clock.at += 4 * 60_000;
    expect(r.upkeep.leftWithin(5 * 60_000)).toBe(true);
    r.clock.at += 2 * 60_000;
    expect(r.upkeep.leftWithin(5 * 60_000)).toBe(false);
  });

  it("starts nothing without keys or while a turn works, and says why", async () => {
    const r = rig();
    r.flags.ready = false;
    expect(await r.upkeep.run(false)).toEqual({ ran: false, why: "away" });
    r.flags.ready = true;
    r.flags.turning = true;
    expect(await r.upkeep.run(false)).toEqual({ ran: false, why: "turn" });
    expect(r.kv.get("upkeep.due")).toBe(AT + UPKEEP_QUIET_MS);
    expect(r.ran).toEqual([]);
  });

  it("is inert with the flag off: no due time, no alarm, no run", async () => {
    const r = rig();
    r.flags.on = false;
    r.upkeep.soon();
    r.upkeep.noted();
    r.upkeep.wake();
    r.upkeep.clientsLeft();
    await r.upkeep.alarm();
    expect(await r.upkeep.run(false)).toEqual({ ran: false, why: "off" });
    expect(r.kv.size).toBe(0);
    expect(r.wakes).toEqual([]);
    expect(r.ran).toEqual([]);
  });

  it("forced by the dev route skips the trigger, the hour and the window", async () => {
    const r = rig();
    r.flags.unswept = false;
    r.flags.window = false;
    expect(await r.upkeep.run(true)).toMatchObject({ ran: true });
    expect(await r.upkeep.run(true)).toMatchObject({ ran: true });
    expect(r.ran.length).toBe(10);
  });

  it("holds one run at a time", async () => {
    const r = rig();
    const first = r.upkeep.run(false);
    expect(await r.upkeep.run(true)).toEqual({ ran: false, why: "running" });
    await first;
  });

  it("reports a part that throws and goes on with the next", async () => {
    const r = rig();
    r.doing.merge = () => {
      throw new Error("boom");
    };
    await r.upkeep.run(false);
    expect(r.failed).toHaveLength(1);
    expect(r.ran).toEqual(["catchup", "filing", "merge", "relationships", "aboutthem"]);
  });

  it("makes no filing step where the host has none", async () => {
    const r = rig(["catchup", "aboutthem"]);
    await r.upkeep.run(false);
    expect(r.ran).toEqual(["catchup", "aboutthem"]);
    expect(events(r, "upkeep.start")).toEqual([{ parts: "catchup,aboutthem" }]);
  });
});

describe("what a part spends", () => {
  // Breaks if a part is held to a dollar cap of its own again: the account's ceiling is the one spend limit.
  it("goes past what the old caps allowed, run after run: every call is booked to the account's guard and the upkeep keeps no spend of its own", async () => {
    const r = rig();
    // a day kept by an older build, every part at its old cap: nothing reads it
    r.kv.set("upkeep.day", { day: "2026-10-20", runs: 0, usd: { catchup: 0.025, filing: 0.012, merge: 0.008, relationships: 0.01, aboutthem: 0.005 } });
    for (const part of ["catchup", "filing", "merge", "relationships", "aboutthem"] as const) {
      r.doing[part] = (guard) => {
        expect(guard.allows()).toBe(true);
        guard.record(0.5, 1);
      };
    }
    expect(await r.upkeep.run(false)).toEqual({ ran: true, parts: ["catchup", "filing", "merge", "relationships", "aboutthem"] });
    r.clock.at += UPKEEP_GAP_MS;
    expect(await r.upkeep.run(false)).toEqual({ ran: true, parts: ["catchup", "filing", "merge", "relationships", "aboutthem"] });
    expect(r.booked).toEqual(Array.from({ length: 10 }, () => 0.5));
    // the day an older build kept is left as it was: nothing counts runs or spend on it now
    expect(r.kv.get("upkeep.day")).toMatchObject({ day: "2026-10-20", runs: 0 });
    expect(events(r, "upkeep.done").every((fields) => !("cost_micro_usd" in fields))).toBe(true);
  });

  it("ends quietly where the account's day is used up: the parts find it refusing, nothing is reported, and the next day they spend again", async () => {
    const r = rig();
    const answers: boolean[] = [];
    r.doing.catchup = (guard) => void answers.push(guard.allows());
    r.doing.aboutthem = (guard) => void answers.push(guard.allows());
    r.account.refusing = true;
    expect(await r.upkeep.run(false)).toMatchObject({ ran: true });
    expect(answers).toEqual([false, false]);
    expect(r.failed).toEqual([]);
    expect(r.booked).toEqual([]);
    r.account.refusing = false;
    r.clock.at = Date.UTC(2026, 9, 21, 1, 0, 0);
    await r.upkeep.run(false);
    expect(answers).toEqual([false, false, true, true]);
  });
});
