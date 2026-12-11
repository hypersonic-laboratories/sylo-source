import { accountCeiling } from "@sylo/loop/extract";
import { encodeServerFrame } from "@sylo/protocol/client/codec";
import { SPARKS_BREAKDOWN_MINOR, sparksCategories } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import {
  AccountSpend,
  type AccountSpendHost,
  alertUsdOf,
  type Desk,
  deskCategory,
  fitToTotal,
  type ImportAccess,
  type ImportLedger,
  LEDGER_CATEGORIES,
  LOG_STEP_USD,
  personPlan,
  RUN_ROWS,
  SAFETY_CHECKS_PER_DAY,
  type Share,
  type SparksWeek,
  type SpendAlertKind,
  sparksByCategory,
  type ToldLedger,
  WEEK_LOW_AT,
} from "./account-spend.ts";
import type { LogEvent, LogFields } from "./log.ts";
import { SPARKS_PER_USD, sparksOf, WEEK_MS } from "./sparks.ts";

const DAY = 86_400_000;
const START = Date.UTC(2026, 9, 17, 12);

function rig(
  over: {
    alertUsd?: number;
    ceiling?: { usd: number; calls: number };
    sparksPerWeek?: number;
    lab?: boolean;
    relay?: boolean;
    known?: boolean;
    lows?: SparksWeek[];
  } = {},
) {
  const values = new Map<string, unknown>();
  const logs: { event: LogEvent; fields: LogFields }[] = [];
  const alerts: SpendAlertKind[] = [];
  const clock = { at: START };
  const wakes: number[] = [];
  const changes = { count: 0 };
  const moved: string[] = [];
  const spend = new AccountSpend({
    storage: {
      kv: {
        get: (key: string) => values.get(key),
        put: (key: string, value: unknown) => void values.set(key, value),
        delete: (key: string) => values.delete(key),
      },
    } as unknown as AccountSpendHost["storage"],
    now: () => clock.at,
    ceiling: () => over.ceiling ?? { usd: 1, calls: 100 },
    plan: () => ({ id: "free", sparksPerWeek: over.sparksPerWeek ?? 1e15, ...(over.known === undefined ? {} : { known: over.known }) }),
    ...(over.relay === true ? { relayPlan: true } : {}),
    log: (event, fields) => void logs.push({ event, fields }),
    alert: (kind) => void alerts.push(kind),
    alertUsd: over.alertUsd,
    wakeAt: (at) => void wakes.push(at),
    changed: () => {
      changes.count += 1;
    },
    keepsRecord: () => true,
    costMoved: (runId: string) => void moved.push(runId),
    ...(over.lows === undefined ? {} : { weekLow: (week: SparksWeek) => void over.lows?.push(week) }),
  });
  return { spend, values, logs, alerts, clock, wakes, changes, moved };
}

describe("the account's day of paid work", () => {
  it("allows a call while the day's dollars and calls are under the ceiling, and books each against the day", () => {
    const { spend } = rig();
    expect(spend.allows()).toBe(true);
    spend.as("other").record(0.4);
    spend.as("other").record(0.3, 2);
    expect(spend.today()).toMatchObject({ usd: 0.7, calls: 3 });
    expect(spend.allows()).toBe(true);
  });

  it("refuses once the dollars reach the ceiling, whatever feature booked them", () => {
    const { spend } = rig();
    spend.as("other").record(0.6);
    spend.as("other").record(0.4);
    expect(spend.allows()).toBe(false);
  });

  it("refuses once the calls reach the ceiling even when every call was free", () => {
    const { spend } = rig({ ceiling: { usd: 100, calls: 3 } });
    spend.as("other").record(0);
    spend.as("other").record(Number.NaN);
    spend.as("other").record(-5);
    expect(spend.today()).toMatchObject({ usd: 0, calls: 3 });
    expect(spend.allows()).toBe(false);
  });

  it("lets the person's own model through while only the dollars are over, and stops it at the call ceiling like everything else", () => {
    const { spend } = rig({ ceiling: { usd: 1, calls: 3 } });
    spend.as("other").record(5);
    expect(spend.allows()).toBe(false);
    expect(spend.allowsOwn()).toBe(true);
    spend.as("other").record(0);
    spend.as("other").record(0);
    expect(spend.allowsOwn()).toBe(false);
  });

  it("starts over on the next UTC day, and keeps nothing of the old one that could lift the new ceiling", () => {
    const { spend, clock } = rig();
    spend.as("other").record(2);
    expect(spend.allows()).toBe(false);
    clock.at += DAY;
    expect(spend.allows()).toBe(true);
    expect(spend.today()).toMatchObject({ usd: 0, calls: 0 });
  });

  it("holds a day that a clock stepping back within the same UTC day cannot lift", () => {
    const { spend, clock } = rig();
    spend.as("other").record(2);
    clock.at -= 60 * 60_000;
    expect(spend.allows()).toBe(false);
  });

  it("logs the day's running total at each step of dollars and the previous day's total at the rollover, counts only", () => {
    const { spend, logs, clock } = rig({ ceiling: { usd: 10, calls: 1000 } });
    spend.as("other").record(LOG_STEP_USD / 2);
    expect(logs.filter((line) => line.event === "spend.day")).toHaveLength(0);
    spend.as("other").record(LOG_STEP_USD / 2);
    spend.as("other").record(LOG_STEP_USD / 10);
    expect(logs.filter((line) => line.event === "spend.day")).toEqual([
      { event: "spend.day", fields: { day: "2026-10-17", usd: 0.25, calls: 2, final: false } },
    ]);
    clock.at += DAY;
    spend.as("other").record(0.01);
    const last = logs.filter((line) => line.event === "spend.day").at(-1);
    expect(last).toEqual({ event: "spend.day", fields: { day: "2026-10-17", usd: 0.275, calls: 3, final: true } });
    for (const { fields } of logs) {
      for (const value of Object.values(fields)) {
        expect(["string", "number", "boolean"]).toContain(typeof value);
      }
    }
  });

  it("alerts once a day when the account crosses the configured value, and again the next day", () => {
    const { spend, alerts, logs, clock } = rig({ alertUsd: 0.5 });
    spend.as("other").record(0.4);
    expect(alerts).toEqual([]);
    spend.as("other").record(0.2);
    spend.as("other").record(0.1);
    expect(alerts).toEqual(["account_alert"]);
    expect(logs.filter((line) => line.event === "spend.alert")).toHaveLength(1);
    clock.at += DAY;
    spend.as("other").record(0.6);
    expect(alerts).toEqual(["account_alert", "account_alert"]);
  });

  it("alerts at 70% of the ceiling when no value is configured", () => {
    const { spend, alerts } = rig();
    spend.as("other").record(0.69);
    expect(alerts).toEqual([]);
    spend.as("other").record(0.02);
    expect(alerts).toEqual(["account_alert"]);
  });

  it("refuses a call that calls in flight leave no room for without telling the log that the day is spent", () => {
    const { spend, alerts, logs } = rig({ ceiling: { usd: 0.03, calls: 100 } });
    const first = spend.begin();
    const second = spend.begin();
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    expect(spend.begin()).toBeUndefined();
    expect(alerts).toEqual([]);
    expect(logs.filter((line) => line.event === "spend.limit")).toEqual([]);
    first?.();
    second?.();
    spend.as("other").record(0.03);
    expect(spend.begin()).toBeUndefined();
    expect(alerts).toEqual(["account_alert", "account_limit"]);
  });

  it("tells the log and the error tracker once a day that the ceiling was reached, however often it is asked", () => {
    const { spend, alerts, logs } = rig({ alertUsd: 99 });
    spend.as("other").record(1.2);
    expect(spend.allows()).toBe(false);
    expect(spend.allows()).toBe(false);
    expect(spend.allows()).toBe(false);
    expect(alerts).toEqual(["account_limit"]);
    expect(logs.filter((line) => line.event === "spend.limit")).toEqual([
      { event: "spend.limit", fields: { day: "2026-10-17", usd: 1.2, calls: 1, ceiling_usd: 1, ceiling_calls: 100 } },
    ]);
  });

  it("takes the day's ceiling by plan: Free's on Free alone, and every other plan's", () => {
    expect(personPlan("free")).toBe("free");
    for (const plan of ["plus", "pro", "max"] as const) {
      expect(personPlan(plan)).toBe("paid");
    }
  });

  // The memory's sweep and its upkeep (the brief's lines, the tidy, the reflection, the second look at marks, core memory, learned skills, the outcome
  // notes) keep no day of their own: their models are on the `mepedia` guard, and the account's day alone holds them.
  it("holds the memory's work by the account's day alone: past what was the sweep's day, and stopped at the ceiling", () => {
    const { spend, clock } = rig({ ceiling: accountCeiling("free") });
    const memory = spend.as("mepedia");
    // Past $0.02 and 60 calls, the sweep's old day on Free.
    for (let call = 0; call < 100; call += 1) {
      expect(memory.allows()).toBe(true);
      memory.record(0.001);
    }
    expect(memory.allows()).toBe(true);
    memory.record(2);
    expect(memory.allows()).toBe(false);
    expect(memory.begin?.()).toBeUndefined();
    clock.at += DAY;
    expect(memory.allows()).toBe(true);
  });

  it("treats a ledger it cannot read as an empty day instead of locking the account", () => {
    const { spend, values } = rig();
    values.set("account.day", { day: "2026-10-17", usd: "lots", calls: 1 });
    expect(spend.allows()).toBe(true);
    spend.as("other").record(0.1);
    expect(spend.today()).toMatchObject({ usd: 0.1, calls: 1 });
  });
});

describe("the person's week of Sparks", () => {
  // A week that holds three $0.01 calls and a bit, whatever the rate.
  const Week = Math.round(3.6 * sparksOf(0.01));

  it("begins at the first look, counts every booking in Sparks and says when it renews", () => {
    const { spend, clock } = rig({ sparksPerWeek: Week });
    expect(spend.sparks()).toEqual({ plan: "free", used: 0, limit: Week, renews: clock.at + WEEK_MS });
    spend.as("other").record(0.01);
    spend.as("other").record(0.01, 0);
    expect(spend.sparks()).toMatchObject({ used: sparksOf(0.02), renews: START + WEEK_MS });
    expect(spend.sparks().used).toBeGreaterThan(sparksOf(0.019));
  });

  it("refuses once the week's Sparks are used up, with the day's ceiling still far off, and says so as the week's limit", () => {
    const { spend } = rig({ sparksPerWeek: Week, ceiling: { usd: 100, calls: 1000 } });
    for (let call = 0; call < 3; call += 1) {
      spend.as("other").record(0.01);
    }
    expect(spend.allows()).toBe(true);
    expect(spend.limit()).toBeUndefined();
    spend.as("other").record(0.01);
    expect(spend.allows()).toBe(false);
    expect(spend.limit()).toBe("week");
  });

  it("says the day's limit when only the day is spent, and the week's when both are", () => {
    const { spend } = rig({ sparksPerWeek: 10 * SPARKS_PER_USD, ceiling: { usd: 1, calls: 100 } });
    spend.as("other").record(1);
    expect(spend.limit()).toBe("day");
    spend.as("other").record(100);
    expect(spend.limit()).toBe("week");
  });

  it("starts the next window with nothing used once its seven days are over, and keeps nothing of the old one", () => {
    const { spend, clock } = rig({ sparksPerWeek: Week });
    spend.as("other").record(0.06);
    expect(spend.allows()).toBe(false);
    clock.at += WEEK_MS - 1;
    expect(spend.allows()).toBe(false);
    clock.at += 1;
    expect(spend.allows()).toBe(true);
    expect(spend.sparks()).toMatchObject({ used: 0, renews: START + 2 * WEEK_MS });
    // The windows stay in step with the first even when nobody looked for several of them.
    spend.as("other").record(0.06);
    clock.at += 3 * WEEK_MS + 1000;
    expect(spend.sparks()).toMatchObject({ used: 0, renews: START + 5 * WEEK_MS });
  });

  it("is not lifted by the day rolling over", () => {
    const { spend, clock } = rig({ sparksPerWeek: Week });
    spend.as("other").record(0.06);
    clock.at += DAY;
    expect(spend.today()).toMatchObject({ usd: 0, calls: 0 });
    expect(spend.allows()).toBe(false);
  });

  it("counts a booking that cost nothing, or a bad number, as no Sparks, and a call that cost anything as at least one", () => {
    const { spend } = rig({ sparksPerWeek: Week });
    spend.as("other").record(0);
    spend.as("other").record(Number.NaN);
    spend.as("other").record(-3);
    expect(spend.sparks().used).toBe(0);
    spend.as("other").record(1e-9);
    expect(spend.sparks().used).toBe(sparksOf(1e-9));
    expect(spend.sparks().used).toBeGreaterThanOrEqual(1);
  });

  it("tells the log once a window that the week was used up, in counts, and the error tracker nothing", () => {
    const { spend, logs, alerts, clock } = rig({ sparksPerWeek: Week, alertUsd: 99 });
    spend.as("other").record(0.06);
    spend.allows();
    spend.allows();
    expect(logs.filter((line) => line.event === "sparks.out")).toEqual([
      { event: "sparks.out", fields: { plan: "free", used: sparksOf(0.06), limit: Week, renews: START + WEEK_MS } },
    ]);
    expect(alerts).toEqual([]);
    clock.at += WEEK_MS;
    spend.as("other").record(0.06);
    spend.allows();
    expect(logs.filter((line) => line.event === "sparks.out")).toHaveLength(2);
  });

  it("says which limit refuses a call: the week, when the calls in flight hold its last Sparks though what is booked leaves room", () => {
    const { spend } = rig({ sparksPerWeek: Week, ceiling: { usd: 100, calls: 100 } });
    spend.as("other").record(0.02);
    const first = spend.begin();
    expect(first).toBeTypeOf("function");
    expect(spend.begin()).toBeUndefined();
    expect(spend.stops()).toBe("week");
    // Read again without the call in flight, the week has room: what the run met is only known from the refusal.
    expect(spend.limit()).toBeUndefined();
    first?.();
    expect(spend.stops()).toBeUndefined();
  });

  it("says the day refuses a call when the week has room and the day's ceiling does not", () => {
    const { spend } = rig({ ceiling: { usd: 0.03, calls: 100 } });
    const first = spend.begin();
    expect(spend.begin()).toBeTypeOf("function");
    expect(spend.begin()).toBeUndefined();
    expect(spend.stops()).toBe("day");
    first?.();
    expect(spend.as("chat").stops?.()).toBeUndefined();
  });

  it("tells the host once a window, as a booking takes the week past its share, what stands; it refuses nothing", () => {
    const lows: SparksWeek[] = [];
    const { spend, logs, clock } = rig({ sparksPerWeek: sparksOf(1), lows });
    spend.as("other").record(WEEK_LOW_AT - 0.01);
    expect(lows).toEqual([]);
    spend.as("other").record(0.02);
    expect(lows).toEqual([{ plan: "free", used: sparksOf(WEEK_LOW_AT + 0.01), limit: sparksOf(1), renews: START + WEEK_MS }]);
    expect(spend.allows()).toBe(true);
    spend.as("other").record(0.05);
    expect(lows).toHaveLength(1);
    expect(logs.filter((line) => line.event === "sparks.low")).toHaveLength(1);
    clock.at += WEEK_MS;
    spend.as("other").record(0.9);
    expect(lows).toHaveLength(2);
  });

  it("tells nothing when one booking takes the week past all of it: the end of the week says that", () => {
    const lows: SparksWeek[] = [];
    const { spend } = rig({ sparksPerWeek: sparksOf(1), lows });
    spend.as("other").record(0.5);
    spend.as("other").record(0.6);
    expect(lows).toEqual([]);
  });

  it("treats a window it cannot read as one begun now, so a bad value can only give a week back", () => {
    const { spend, values, clock } = rig({ sparksPerWeek: Week });
    values.set("sparks.week", { start: "last monday", usd: 5 });
    expect(spend.allows()).toBe(true);
    expect(spend.sparks()).toMatchObject({ used: 0, renews: clock.at + WEEK_MS });
    values.set("sparks.week", { start: clock.at, usd: -4 });
    expect(spend.sparks().used).toBe(0);
  });
});

describe("a deep import's guard", () => {
  /** An import's ledger kept the way its caller keeps it: numbers in a variable. */
  function held(over: Partial<ImportLedger> = {}) {
    const ledger: { current: ImportLedger | undefined } = { current: { source: "src-1", capUsd: 2, capCalls: 50, usd: 0, calls: 0, ...over } };
    const access: ImportAccess = {
      ledger: () => ledger.current,
      book: (usd, calls) => {
        if (ledger.current !== undefined) {
          ledger.current = { ...ledger.current, usd: ledger.current.usd + usd, calls: ledger.current.calls + calls };
        }
      },
    };
    return { ledger, access };
  }

  it("passes past the account's ordinary day ceiling while the import has room, which nothing else does", () => {
    const { spend } = rig({ ceiling: { usd: 1, calls: 100 } });
    const { access } = held();
    const guard = spend.importGuard(access);
    spend.as("chat").record(1.5);
    expect(spend.allows()).toBe(false);
    expect(spend.as("chat").allows()).toBe(false);
    expect(spend.as("imports").allows()).toBe(false);
    expect(spend.limit()).toBe("day");
    expect(guard.allows()).toBe(true);
    expect(guard.limit()).toBeUndefined();
    expect(guard.category).toBe("imports");
  });

  it("books each call to the account's day, the week and the imports category, and to the import's ledger", () => {
    const { spend } = rig({ ceiling: { usd: 1, calls: 100 } });
    const { ledger, access } = held();
    const guard = spend.importGuard(access);
    guard.record(0.25);
    guard.record(0.5, 3);
    guard.record(Number.NaN);
    expect(ledger.current).toMatchObject({ usd: 0.75, calls: 5 });
    expect(spend.today()).toMatchObject({ usd: 0.75, calls: 5 });
    expect(spend.sparks().used).toBe(sparksOf(0.75));
    expect(spend.breakdown()).toEqual([{ category: "imports", sparks: sparksOf(0.75) }]);
  });

  it("refuses at an empty week, with the import under its caps, and says so as the week", () => {
    const { spend } = rig({ sparksPerWeek: sparksOf(0.1), ceiling: { usd: 100, calls: 1000 } });
    const { access } = held();
    const guard = spend.importGuard(access);
    expect(guard.allows()).toBe(true);
    spend.as("chat").record(0.1);
    expect(guard.allows()).toBe(false);
    expect(guard.limit()).toBe("week");
    // the week renews: it goes on
    const { spend: later, clock } = rig({ sparksPerWeek: sparksOf(0.1), ceiling: { usd: 100, calls: 1000 } });
    const again = later.importGuard(held().access);
    later.as("chat").record(0.1);
    expect(again.allows()).toBe(false);
    clock.at += WEEK_MS + 1;
    expect(again.allows()).toBe(true);
  });

  it("refuses past its own dollars and its own calls, whatever room the account has", () => {
    const { spend } = rig({ ceiling: { usd: 100, calls: 1000 } });
    const dollars = held({ capUsd: 2 });
    const byDollars = spend.importGuard(dollars.access);
    byDollars.record(1.9);
    expect(byDollars.allows()).toBe(true);
    byDollars.record(0.1);
    expect(byDollars.allows()).toBe(false);
    expect(byDollars.limit()).toBe("allowance");
    const counted = held({ capCalls: 3 });
    const byCalls = spend.importGuard(counted.access);
    byCalls.record(0, 2);
    expect(byCalls.allows()).toBe(true);
    byCalls.record(0);
    expect(byCalls.allows()).toBe(false);
    expect(byCalls.limit()).toBe("allowance");
  });

  it("is held to the account's day once that is past the ceiling raised by the import's allowance, and to nothing when the import has no ledger", () => {
    const { spend } = rig({ ceiling: { usd: 1, calls: 100 } });
    const { ledger, access } = held({ capUsd: 2 });
    const guard = spend.importGuard(access);
    spend.as("chat").record(2.9);
    expect(guard.allows()).toBe(true);
    spend.as("chat").record(0.2);
    expect(guard.allows()).toBe(false);
    expect(guard.limit()).toBe("day");
    ledger.current = undefined;
    expect(guard.allows()).toBe(false);
    expect(spend.importGuard({ ledger: () => undefined, book: () => undefined }).allows()).toBe(false);
  });

  it("lifts no other guard: a guard made for the import's category by `as` stays under the ceiling", () => {
    const { spend } = rig({ ceiling: { usd: 1, calls: 100 } });
    const guard = spend.importGuard(held().access);
    spend.as("imports").record(1.2);
    expect(spend.as("imports").allows()).toBe(false);
    expect(guard.allows()).toBe(true);
  });
});

describe("the configured alert value", () => {
  it("reads a positive number and ignores anything else", () => {
    expect(alertUsdOf({ SPEND_ALERT_ACCOUNT_USD: "0.8" })).toBe(0.8);
    expect(alertUsdOf({ SPEND_ALERT_ACCOUNT_USD: "0" })).toBeUndefined();
    expect(alertUsdOf({ SPEND_ALERT_ACCOUNT_USD: "-1" })).toBeUndefined();
    expect(alertUsdOf({ SPEND_ALERT_ACCOUNT_USD: "many" })).toBeUndefined();
    expect(alertUsdOf({})).toBeUndefined();
  });
});

describe("what the week's Sparks went on", () => {
  it("keeps the week's Sparks by category, and they add up to the Sparks used exactly", () => {
    const { spend } = rig();
    spend.as("chat").record(0.0123456);
    spend.as("chat").record(0.0001);
    spend.shared("browser").record(0.04);
    spend.as("calls").record(0.0000003, 0);
    spend.as("mepedia").record(0.0007771);
    spend.as("images").record(0.1);
    const rows = spend.breakdown();
    expect(rows.reduce((sum, row) => sum + row.sparks, 0)).toBe(spend.sparks().used);
    expect(rows.map((row) => row.category)).toEqual(["images", "browser", "chat", "mepedia", "calls"]);
    // largest first, each category once, none empty
    expect(rows.every((row, at) => row.sparks >= 1 && (at === 0 || (rows[at - 1]?.sparks ?? 0) >= row.sparks))).toBe(true);
    expect(new Set(rows.map((row) => row.category)).size).toBe(rows.length);
  });

  it("adds up whatever the fractions are, across many small bookings of every category", () => {
    const { spend } = rig();
    const categories = ["chat", "tasks", "browser", "images", "video", "calls", "mepedia", "imports", "feed", "connectors", "other"] as const;
    let seed = 7;
    for (let at = 0; at < 400; at += 1) {
      seed = (seed * 48271) % 2147483647;
      spend.shared(categories[seed % categories.length] ?? "other").record(((seed % 1000) + 1) / 3_000_000, 1);
    }
    const rows = spend.breakdown();
    expect(rows.reduce((sum, row) => sum + row.sparks, 0)).toBe(spend.sparks().used);
    expect(rows.map((row) => row.category).sort()).toEqual([...categories].sort());
  });

  it("changes the balance by what the booking cost: the week's total moves by the same Sparks the category does", () => {
    const { spend } = rig();
    const before = spend.sparks().used;
    spend.shared("tasks").record(0.02);
    expect(spend.sparks().used - before).toBe(sparksOf(0.02));
    expect(spend.breakdown()).toEqual([{ category: "tasks", sparks: sparksOf(0.02) }]);
    expect(spend.breakdown().reduce((sum, row) => sum + row.sparks, 0)).toBe(spend.sparks().used);
  });

  it("books every guard under its own category and leaves the others at nothing", () => {
    const { spend } = rig();
    spend.as("feed").record(0.01);
    spend.as("feed").record(0.01);
    spend.as("imports").record(0.005);
    expect(spend.breakdown()).toEqual([
      { category: "feed", sparks: sparksOf(0.02) },
      { category: "imports", sparks: sparksOf(0.005) },
    ]);
  });

  it("counts a free or malformed booking as a call under its category and no Sparks", () => {
    const { spend } = rig();
    spend.as("chat").record(0);
    spend.as("chat").record(Number.NaN);
    spend.as("chat").record(-3);
    expect(spend.breakdown()).toEqual([]);
    expect(spend.sparks().used).toBe(0);
    expect(spend.today().calls).toBe(3);
  });

  it("starts the categories over when the week renews", () => {
    const { spend, clock } = rig();
    spend.as("chat").record(0.05);
    clock.at += WEEK_MS + 1;
    expect(spend.breakdown()).toEqual([]);
    spend.as("calls").record(0.01);
    expect(spend.breakdown()).toEqual([{ category: "calls", sparks: sparksOf(0.01) }]);
  });

  it("tells a week begun before categories were kept as other, so it still adds up", () => {
    const { spend, values } = rig();
    spend.sparks();
    const week = values.get("sparks.week") as { start: number };
    values.set("sparks.week", { start: week.start, usd: 0.03 });
    expect(spend.breakdown()).toEqual([{ category: "other", sparks: sparksOf(0.03) }]);
    spend.shared("browser").record(0.01);
    const rows = spend.breakdown();
    expect(rows.reduce((sum, row) => sum + row.sparks, 0)).toBe(spend.sparks().used);
    expect(rows.map((row) => row.category).sort()).toEqual(["browser", "other"]);
  });

  it("reads a damaged stored week or day as nothing and goes on", () => {
    const { spend, values } = rig();
    spend.sparks();
    const week = values.get("sparks.week") as { start: number };
    values.set("sparks.week", { start: week.start, usd: 0.02, by: { chat: "lots", tasks: -1, bogus: 5, browser: Number.NaN } });
    values.set("sparks.categories", { days: { "not a day": {}, "2026-10-16": { chat: ["x", 1] } }, said: 5 });
    expect(spend.breakdown()).toEqual([{ category: "other", sparks: sparksOf(0.02) }]);
    expect(() => spend.as("chat").record(0.01)).not.toThrow();
  });

  /** The answer the object sends for these rows: refused by the encoder unless they add up to `used`. */
  const encodes = (rows: ReturnType<typeof sparksByCategory>, used: number): boolean => {
    try {
      encodeServerFrame(
        { type: "sparks", requestId: "r", plan: "free", used, limit: used + 1000, renews: START, breakdown: [...rows] },
        SPARKS_BREAKDOWN_MINOR,
      );
      return true;
    } catch {
      return false;
    }
  };

  it("adds up to the Sparks used when the categories hold more than the week: the review's case, and a damaged stored value", () => {
    const rows = sparksByCategory({ chat: 0.02 }, 0.01);
    expect(rows).toEqual([{ category: "chat", sparks: sparksOf(0.01) }]);
    expect(encodes(rows, sparksOf(0.01))).toBe(true);
    const several = sparksByCategory({ chat: 0.02, tasks: 0.5, calls: 0.0003 }, 0.01);
    expect(several.reduce((sum, row) => sum + row.sparks, 0)).toBe(sparksOf(0.01));
    expect(several.every((row) => row.sparks >= 1)).toBe(true);
    expect(encodes(several, sparksOf(0.01))).toBe(true);
    // nothing used: nothing to tell, whatever is stored
    expect(sparksByCategory({ chat: 0.02 }, 0)).toEqual([]);
    // something used but nothing to share it out by: told as other, so the rows still add up
    for (const [stored, usd] of [
      [{}, 1e-9],
      [{ chat: 0.3, tasks: 0.3, calls: 0.3 }, 1e-9],
      [{ chat: 1e308, tasks: 1e308 }, 0.01],
    ] as const) {
      const lone = sparksByCategory(stored, usd);
      expect(lone, JSON.stringify({ stored, usd })).toEqual([{ category: "other", sparks: sparksOf(usd) }]);
      expect(encodes(lone, sparksOf(usd))).toBe(true);
    }
  });

  it("adds up to the Sparks used whatever is stored, from far too little to far too much", () => {
    let seed = 11;
    const next = (): number => {
      seed = (seed * 48271) % 2147483647;
      return seed / 2147483647;
    };
    const stored = (): Record<string, number> =>
      Object.fromEntries(
        sparksCategories.filter(() => next() < 0.6).map((category) => [category, Math.round(next() * 1e7) / 1e9 + (next() < 0.5 ? 5e-10 : 0)]),
      );
    for (let round = 0; round < 500; round += 1) {
      const by = stored();
      const usd = Math.round(next() * 1e7 * (next() < 0.5 ? 1 : 0.1)) / 1e9;
      const rows = sparksByCategory(by, usd);
      expect(
        rows.reduce((sum, row) => sum + row.sparks, 0),
        JSON.stringify({ by, usd }),
      ).toBe(sparksOf(usd));
      expect(rows.every((row) => row.sparks >= 1)).toBe(true);
      expect(encodes(rows, sparksOf(usd))).toBe(true);
    }
  });

  it("takes the excess back one Spark at a time, from the smallest fractions that still hold one", () => {
    const share = (category: Share["category"], sparks: number, fraction: number): Share => ({ category, sparks, fraction });
    const shares = [share("chat", 10, 0.9), share("tasks", 4, 0.1), share("calls", 0, 0.05), share("feed", 3, 0.5)];
    fitToTotal(shares, 14);
    // three Sparks too many: tasks (0.1), then feed (0.5), then chat (0.9); calls has none to give, whatever its fraction
    expect(shares.map((each) => each.sparks)).toEqual([9, 3, 0, 2]);
    expect(shares.reduce((sum, each) => sum + each.sparks, 0)).toBe(14);
    // one Spark too many goes from the smaller fraction, not the larger, wherever it stands in the list
    const order = [share("chat", 5, 0.9), share("tasks", 5, 0.1)];
    fitToTotal(order, 9);
    expect(order.map((each) => each.sparks)).toEqual([5, 4]);
    const reversed = [share("tasks", 5, 0.1), share("chat", 5, 0.9)];
    fitToTotal(reversed, 9);
    expect(reversed.map((each) => each.sparks)).toEqual([4, 5]);
    // a tie in fractions goes by the fixed category order, and a share is never taken below none
    const tied = [share("tasks", 1, 0.2), share("chat", 1, 0.2)];
    fitToTotal(tied, 1);
    expect(tied.map((each) => each.sparks)).toEqual([1, 0]);
    const spent = [share("chat", 1, 0.2)];
    fitToTotal(spent, -5);
    expect(spent.map((each) => each.sparks)).toEqual([0]);
    // and a shortfall goes the other way, to the largest fractions
    const short = [share("chat", 1, 0.2), share("tasks", 1, 0.8)];
    fitToTotal(short, 3);
    expect(short.map((each) => each.sparks)).toEqual([1, 2]);
  });

  it("keeps the rows adding up through costs that sit on a half-nanodollar tie, which round the week and its category apart", () => {
    // Cache prices such as $0.0375/M and $0.01875/M give costs of ten decimals that end in a 5.
    const costs = [0.0000187125, 0.0375 * 0.0000333, 0.01875 * 0.0000777, 0.0000000005, 0.0000000015, 0.0000000025, 0.0000375, 0.0000000035];
    const { spend } = rig();
    const categories = ["chat", "tasks", "browser", "calls", "feed"] as const;
    let seed = 3;
    for (let at = 0; at < 3000; at += 1) {
      seed = (seed * 48271) % 2147483647;
      spend.shared(categories[seed % categories.length] ?? "chat").record(costs[(seed >> 4) % costs.length] ?? 0.0000000005, 1);
      if (at % 97 === 0) {
        const rows = spend.breakdown();
        const { used } = spend.sparks();
        expect(
          rows.reduce((sum, row) => sum + row.sparks, 0),
          `after ${at + 1} bookings`,
        ).toBe(used);
        expect(encodes(rows, used)).toBe(true);
      }
    }
    const rows = spend.breakdown();
    expect(rows.reduce((sum, row) => sum + row.sparks, 0)).toBe(spend.sparks().used);
  });

  it("answers a week whose stored categories hold more than its dollars, and mends it at the next booking", () => {
    const { spend, values } = rig();
    spend.sparks();
    const week = values.get("sparks.week") as { start: number };
    values.set("sparks.week", { start: week.start, usd: 0.01, by: { chat: 0.02, tasks: 0.5 } });
    const rows = spend.breakdown();
    expect(rows.reduce((sum, row) => sum + row.sparks, 0)).toBe(spend.sparks().used);
    expect(encodes(rows, spend.sparks().used)).toBe(true);
    spend.as("calls").record(0.005);
    const mended = spend.breakdown();
    expect(mended.reduce((sum, row) => sum + row.sparks, 0)).toBe(spend.sparks().used);
    const stored = values.get("sparks.week") as { usd: number; by: Record<string, number> };
    expect(Object.values(stored.by).reduce((sum, usd) => sum + usd, 0)).toBeLessThanOrEqual(stored.usd + 1e-8);
  });

  it("writes nothing for a booking of no dollars and no calls", () => {
    const { spend, values } = rig();
    spend.as("chat").record(0, 0);
    spend.as("chat").record(Number.NaN, 0);
    expect(values.has("sparks.categories")).toBe(false);
  });

  it("keeps each day's dollars and calls by category, and keeps only the last two weeks", () => {
    const { spend, values, clock } = rig();
    for (let day = 0; day < 20; day += 1) {
      spend.as("chat").record(0.001, 2);
      spend.shared("browser").record(0.002, 1);
      clock.at += DAY;
    }
    const held = values.get("sparks.categories") as { days: Record<string, Record<string, [number, number]>> };
    expect(Object.keys(held.days)).toHaveLength(14);
    for (const day of Object.values(held.days)) {
      expect(day).toEqual({ chat: [0.001, 2], browser: [0.002, 1] });
    }
  });
});

describe("what the team hears of the day's spend by category", () => {
  const Allowed = ["event", "day", "category", "micro_usd", "usd", "calls"];

  it("makes one line a category and day, when the day has ended, and never twice", () => {
    const { spend, logs, clock } = rig({ ceiling: { usd: 1000, calls: 100_000 } });
    spend.as("chat").record(0.004, 2);
    spend.shared("browser").record(0.0125, 0);
    expect(logs.filter((each) => each.event === "spend.category")).toEqual([]);
    clock.at += DAY;
    spend.as("calls").record(0.1);
    const lines = logs.filter((each) => each.event === "spend.category").map((each) => each.fields);
    expect(lines).toEqual([
      { day: "2026-10-17", category: "chat", micro_usd: 4000, usd: 0.004, calls: 2 },
      { day: "2026-10-17", category: "browser", micro_usd: 12500, usd: 0.0125, calls: 0 },
    ]);
    spend.as("calls").record(0.1);
    spend.as("chat").record(0.1);
    expect(logs.filter((each) => each.event === "spend.category")).toHaveLength(2);
    clock.at += DAY;
    spend.as("chat").record(0.1);
    expect(logs.filter((each) => each.event === "spend.category").map((each) => each.fields)).toContainEqual({
      day: "2026-10-18",
      category: "calls",
      micro_usd: 200000,
      usd: 0.2,
      calls: 2,
    });
  });

  it("carries a category name, numbers and a day, and nothing a person said or an id", () => {
    const { spend, logs, clock } = rig({ ceiling: { usd: 1000, calls: 100_000 } });
    for (const category of ["chat", "tasks", "browser", "images", "video", "calls", "mepedia", "imports", "feed", "connectors", "other"] as const) {
      spend.shared(category).record(0.01);
    }
    clock.at += DAY;
    spend.as("chat").record(0.01);
    const lines = logs.filter((each) => each.event === "spend.category");
    expect(lines).toHaveLength(11);
    for (const { event, fields } of lines) {
      expect(Object.keys({ event, ...fields }).sort()).toEqual([...Allowed].sort());
      expect(fields.day).toMatch(/^\d{4}-\d{2}-\d{2}$/u);
      expect(typeof fields.micro_usd).toBe("number");
      expect(typeof fields.usd).toBe("number");
      expect(typeof fields.calls).toBe("number");
    }
    // every line of every event the ledger makes is numbers, booleans and fixed words: no free text
    for (const { fields } of logs) {
      for (const value of Object.values(fields)) {
        expect(["number", "boolean"].includes(typeof value) || /^(?:[a-z_]+|\d{4}-\d{2}-\d{2})$/u.test(String(value))).toBe(true);
      }
    }
  });

  it("is told by the person's record, content-free, beside the day's own lines", () => {
    const { spend, logs, clock } = rig({ ceiling: { usd: 1000, calls: 100_000 } });
    spend.as("chat").record(0.3);
    clock.at += DAY;
    spend.as("chat").record(0.3);
    const events = new Set(logs.map((each) => each.event));
    expect(events.has("spend.category")).toBe(true);
    expect(events.has("spend.day")).toBe(true);
  });
});

describe("the work of a Hub tool app, in the account's one ledger", () => {
  it("books a call once, for the person's Sparks and for the app, so the two are one number", () => {
    const { spend } = rig();
    spend.booker("meeting-notes")("other").record(0.002, 1);
    spend.booker("meeting-notes")("tasks").record(0.003, 1);
    // The person's work, with no app behind it, is nobody's but theirs.
    spend.as("chat").record(0.5, 1);
    expect(spend.appSparks("meeting-notes")).toEqual({ today: sparksOf(0.005), week: sparksOf(0.005) });
    expect(spend.appSparks("other-app")).toEqual({ today: 0, week: 0 });
    // The app's work is its own row whatever kind it was: the person's categories hold their own work alone.
    expect(spend.breakdown()).toEqual([
      { category: "chat", sparks: sparksOf(0.5) },
      { category: "apps", sparks: sparksOf(0.005) },
    ]);
    expect(spend.sparks().used).toBe(sparksOf(0.505));
  });

  it("tells the apps row as the sum of the apps, and each app's line is what its own Hub page shows", () => {
    const { spend } = rig();
    spend.booker("meeting-notes")("other").record(0.002, 1);
    spend.booker("meeting-notes")("images").record(0.0031, 1);
    spend.booker("receipt-box")("tasks").record(0.0007, 1);
    spend.booker("podcast-clips")("video").record(0.4, 1);
    spend.as("chat").record(0.25, 1);
    spend.as("images").record(0.0123, 1);
    const { rows, apps } = spend.split();
    const row = rows.find((each) => each.category === "apps");
    // One row for the apps, adding up its parts exactly, and the parts largest first.
    expect(row?.sparks).toBe(apps.reduce((sum, each) => sum + each.sparks, 0));
    expect(apps.map((each) => each.app)).toEqual(["podcast-clips", "meeting-notes", "receipt-box"]);
    // Each app's page is its line of the answer, not a count of its own: the two cannot differ.
    for (const each of apps) {
      expect(spend.appSparks(each.app).week).toBe(each.sparks);
    }
    // The rows, apps and all, add up to the week's Sparks used.
    expect(rows.reduce((sum, each) => sum + each.sparks, 0)).toBe(spend.sparks().used);
    expect(rows.map((each) => each.category).filter((category) => category === "apps")).toHaveLength(1);
  });

  it("leaves an app with no spend this week out, and tells no apps row when none spent", () => {
    const { spend, clock } = rig();
    spend.booker("meeting-notes")("other").record(0.01, 1);
    spend.booker("quiet-app")("other").record(0, 1);
    spend.booker("nan-app")("other").record(Number.NaN, 1);
    spend.as("chat").record(0.2, 1);
    expect(spend.split().apps).toEqual([{ app: "meeting-notes", sparks: sparksOf(0.01) }]);
    expect(spend.appSparks("quiet-app")).toEqual({ today: 0, week: 0 });
    // A week later it has renewed and nothing of it is the apps': no row, no apps.
    clock.at += WEEK_MS + 1;
    spend.as("chat").record(0.1, 1);
    expect(spend.split().apps).toEqual([]);
    expect(spend.breakdown().map((each) => each.category)).toEqual(["chat"]);
    expect(spend.appSparks("meeting-notes")).toEqual({ today: 0, week: 0 });
  });

  it("keeps the week's total what it is: splitting the apps out moves Sparks between rows, never in or out", () => {
    const withApps = rig();
    const without = rig();
    const bookings: [string | undefined, "chat" | "tasks" | "images" | "other", number][] = [
      [undefined, "chat", 0.1234567],
      ["meeting-notes", "tasks", 0.0000031],
      ["receipt-box", "images", 0.0000019],
      ["meeting-notes", "other", 0.0003],
      [undefined, "images", 0.0000007],
      ["podcast-clips", "tasks", 0.0000004],
    ];
    for (const [app, category, usd] of bookings) {
      withApps.spend.booker(app)(category).record(usd, 1);
      without.spend.shared(category).record(usd, 1);
    }
    expect(withApps.spend.sparks().used).toBe(without.spend.sparks().used);
    const { rows, apps } = withApps.spend.split();
    expect(rows.reduce((sum, each) => sum + each.sparks, 0)).toBe(without.spend.sparks().used);
    expect(rows.find((each) => each.category === "apps")?.sparks).toBe(apps.reduce((sum, each) => sum + each.sparks, 0));
    // The ceiling counts them the same: an app's booking is held to the person's day and week as any other.
    expect(withApps.spend.today().usd).toBe(without.spend.today().usd);
  });

  it("adds up and agrees with each app's page when many apps each used less than a Spark's worth of rounding", () => {
    const { spend } = rig();
    const dust = 1.7 / SPARKS_PER_USD;
    for (let each = 0; each < 20; each += 1) {
      spend.booker(`app-${each}`)("other").record(dust, 1);
    }
    spend.as("chat").record(0.5 / SPARKS_PER_USD, 1);
    const { rows, apps } = spend.split();
    expect(rows.reduce((sum, row) => sum + row.sparks, 0)).toBe(spend.sparks().used);
    expect(rows.find((row) => row.category === "apps")?.sparks).toBe(apps.reduce((sum, row) => sum + row.sparks, 0));
    for (const each of apps) {
      expect(spend.appSparks(each.app).week).toBe(each.sparks);
    }
  });

  it("never tells an app's today above its week: the morning's booking, in the window that ended, is today's but not the new week's", () => {
    const { spend, clock } = rig();
    // The window begins at ten on the 17th and ends at ten on the 24th; the app books at nine that morning, inside it, and the week renews in the same UTC day.
    clock.at = Date.UTC(2026, 9, 17, 10);
    spend.as("chat").record(0.001, 1);
    clock.at = Date.UTC(2026, 9, 24, 9);
    spend.booker("meeting-notes")("other").record(0.01, 1);
    expect(spend.appSparks("meeting-notes")).toEqual({ today: sparksOf(0.01), week: sparksOf(0.01) });
    clock.at = Date.UTC(2026, 9, 24, 11);
    expect(spend.sparks().used).toBe(0);
    expect(spend.appSparks("meeting-notes")).toEqual({ today: 0, week: 0 });
  });

  it("keeps the app past the most an account lists under its category, so nothing is lost", () => {
    const { spend } = rig();
    for (let each = 0; each < 33; each += 1) {
      spend.booker(`app-${each}`)("other").record(0.001, 1);
    }
    const { rows, apps } = spend.split();
    expect(apps).toHaveLength(32);
    expect(rows.find((row) => row.category === "other")?.sparks).toBe(sparksOf(0.001));
    expect(rows.reduce((sum, row) => sum + row.sparks, 0)).toBe(spend.sparks().used);
  });

  it("reads a damaged apps value as nothing and still adds up", () => {
    const { spend, values } = rig();
    spend.as("chat").record(0.01, 1);
    const held = values.get("sparks.week") as { start: number; usd: number; by: unknown };
    values.set("sparks.week", { ...held, by: {}, apps: { "Not An Id": 3, ok: -1, fine: "x", good: 0.01 } });
    expect(spend.split().apps).toEqual([{ app: "good", sparks: sparksOf(0.01) }]);
    // What the apps hold beyond the week is scaled down to it, as the categories' are.
    values.set("sparks.week", { ...held, by: {}, apps: { good: 5 } });
    expect(spend.split().apps).toEqual([{ app: "good", sparks: sparksOf(0.01) }]);
    expect(spend.split().rows.reduce((sum, row) => sum + row.sparks, 0)).toBe(spend.sparks().used);
  });

  it("holds the person's ceiling against an app's calls as against any other: they count toward the day and the week", () => {
    const { spend } = rig({ ceiling: { usd: 0.01, calls: 100 } });
    expect(spend.allows()).toBe(true);
    spend.booker("meeting-notes")("other").record(0.01, 1);
    expect(spend.allows()).toBe(false);
    const week = rig({ sparksPerWeek: sparksOf(0.004) });
    week.spend.booker("meeting-notes")("tasks").record(0.004, 1);
    expect(week.spend.limit()).toBe("week");
  });

  it("tells the devices once for each booking an app made, and never for the person's own", () => {
    const told: string[] = [];
    const values = new Map<string, unknown>();
    const spend = new AccountSpend({
      storage: {
        kv: { get: (key: string) => values.get(key), put: (key: string, value: unknown) => void values.set(key, value) },
      } as unknown as AccountSpendHost["storage"],
      now: () => START,
      ceiling: () => ({ usd: 1, calls: 100 }),
      plan: () => ({ id: "free", sparksPerWeek: 1e15 }),
      log: () => undefined,
      alert: () => undefined,
      booked: (app) => void told.push(app),
    });
    spend.booker("meeting-notes")("other").record(0.001, 1);
    spend.as("chat").record(0.001, 1);
    spend.booker("recipes")("tasks").record(0.001, 1);
    expect(told).toEqual(["meeting-notes", "recipes"]);
  });
});

describe("telling the devices again when the Sparks week renews", () => {
  it("asks for a wake at the end of the week a Hub app booked in, and says once, after it, that the figures start over", () => {
    const { spend, clock, wakes } = rig();
    expect(spend.retellDue()).toBe(false);
    spend.booker("meeting-notes")("other").record(0.005, 1);
    const renews = START + WEEK_MS;
    expect(wakes).toEqual([renews]);
    expect(spend.retellDue()).toBe(false);
    expect(spend.retellAt()).toBe(renews);
    clock.at = renews - 1;
    expect(spend.retellDue()).toBe(false);
    expect(spend.retellAt()).toBe(renews);
    clock.at = renews;
    expect(spend.retellDue()).toBe(true);
    // Answered once: the figure the devices are told now is the new week's, nothing.
    expect(spend.appSparks("meeting-notes").week).toBe(0);
    expect(spend.retellDue()).toBe(false);
  });

  it("asks for nothing for the person's own work, which no app shows", () => {
    const { spend, wakes, clock } = rig();
    spend.as("chat").record(0.005, 1);
    clock.at += WEEK_MS * 2;
    expect(wakes).toEqual([]);
    expect(spend.retellDue()).toBe(false);
  });

  it("keeps the mark in storage, so a restart between the booking and the renewal still tells", () => {
    const { spend, values, clock } = rig();
    spend.booker("meeting-notes")("other").record(0.005, 1);
    const kept = new Map(values);
    clock.at += WEEK_MS + DAY;
    const after = rig();
    for (const [key, value] of kept) {
      after.values.set(key, value);
    }
    after.clock.at = clock.at;
    expect(after.spend.retellDue()).toBe(true);
  });
});

describe("at a home, the account's ledger as its relay tells it", () => {
  // START is noon of 2026-10-17, UTC: the relay's week began a day before it.
  const told = (over: Partial<ToldLedger> = {}): ToldLedger => ({
    start: START - DAY,
    used: 150_000_000,
    by: { chat: 50_000_000, calls: 100_000_000 },
    day: "2026-10-17",
    daySparks: 20_000_000,
    calls: 12,
    ...over,
  });

  it("shows the relay's week, its rows and its renewal, which the runtime's own bookings no longer move", () => {
    const { spend } = rig({ sparksPerWeek: 250_000_000 });
    spend.as("chat").record(0.01, 1);
    spend.take(told());
    expect(spend.sparks()).toEqual({ plan: "free", used: 150_000_000, limit: 250_000_000, renews: START - DAY + WEEK_MS });
    const rows = [
      { category: "calls", sparks: 100_000_000 },
      { category: "chat", sparks: 50_000_000 },
    ];
    expect(spend.breakdown()).toEqual(rows);
    spend.as("chat").record(0.05, 1);
    expect(spend.sparks().used).toBe(150_000_000);
    expect(spend.breakdown()).toEqual(rows);
  });

  it("refuses a paid call on the relay's numbers: its week used up, or its day at the ceiling, and a day that ended holds nothing back", () => {
    const { spend, clock } = rig({ sparksPerWeek: 250_000_000, ceiling: { usd: 1, calls: 100 } });
    spend.take(told());
    expect(spend.limit()).toBeUndefined();
    spend.take(told({ used: 250_000_000, by: { other: 250_000_000 } }));
    expect(spend.limit()).toBe("week");
    expect(spend.allows()).toBe(false);
    spend.take(told({ daySparks: sparksOf(1) }));
    expect(spend.limit()).toBe("day");
    spend.take(told({ calls: 100 }));
    expect(spend.limit()).toBe("day");
    // What is on its way counts as spent against the relay's day too.
    spend.take(told({ daySparks: sparksOf(0.9) }));
    expect(spend.limit({ usd: 0.2, calls: 1 })).toBe("day");
    clock.at += DAY;
    expect(spend.limit()).toBeUndefined();
  });

  it("still holds the person's own model to the day's calls the runtime counted itself, which the relay never sees", () => {
    const { spend } = rig({ ceiling: { usd: 1, calls: 3 } });
    spend.take(told({ daySparks: 0, calls: 0 }));
    for (let call = 0; call < 3; call++) {
      spend.as("chat").record(0, 1);
    }
    expect(spend.allowsOwn()).toBe(false);
    expect(spend.allows()).toBe(true);
  });

  it("starts the relay's week at nothing once it renews, before the relay speaks again", () => {
    const { spend, clock } = rig();
    spend.take(told());
    clock.at = START - DAY + WEEK_MS + 1;
    expect(spend.sparks()).toMatchObject({ used: 0, renews: START - DAY + 2 * WEEK_MS });
    expect(spend.split()).toEqual({ rows: [], apps: [] });
  });

  it("shows a Hub app's share inside the relay's total, taken out of the kind it was booked under", () => {
    const { spend } = rig();
    spend.take(told({ used: sparksOf(0.03), by: { chat: sparksOf(0.03) } }));
    spend.booker("meeting-notes")("chat").record(0.01, 1);
    expect(spend.split()).toEqual({
      rows: [
        { category: "chat", sparks: sparksOf(0.02) },
        { category: "apps", sparks: sparksOf(0.01) },
      ],
      apps: [{ app: "meeting-notes", sparks: sparksOf(0.01) }],
    });
    expect(spend.appSparks("meeting-notes").week).toBe(sparksOf(0.01));
    // An app that booked more here than the relay's kind holds is fitted inside the relay's total all the same.
    spend.booker("meeting-notes")("images").record(0.05, 1);
    const { rows } = spend.split();
    expect(rows.reduce((sum, row) => sum + row.sparks, 0)).toBe(spend.sparks().used);
  });

  it("keeps the runtime's own week in the relay's window, and drops what an older window of its own held", () => {
    const kept = rig();
    kept.spend.booker("meeting-notes")("chat").record(0.01, 1);
    kept.spend.take(told({ used: sparksOf(0.01), by: { chat: sparksOf(0.01) } }));
    expect(kept.spend.split().apps).toEqual([{ app: "meeting-notes", sparks: sparksOf(0.01) }]);
    const dropped = rig();
    dropped.spend.booker("meeting-notes")("chat").record(0.01, 1);
    dropped.clock.at = START + 2 * DAY;
    dropped.spend.take(told({ start: START + DAY, used: sparksOf(0.01), by: { chat: sparksOf(0.01) }, day: "2026-10-19" }));
    expect(dropped.spend.split()).toEqual({ rows: [{ category: "chat", sparks: sparksOf(0.01) }], apps: [] });
  });

  it("reads a told ledger it cannot read as none, and goes back to its own", () => {
    const { spend, values } = rig();
    spend.as("chat").record(0.01, 1);
    values.set("sparks.told", { start: "yesterday", used: -1 });
    expect(spend.sparks().used).toBe(sparksOf(0.01));
  });

  it("tells a relay's own ledger as the frame carries it, and its host after every booking", () => {
    const { spend, changes } = rig();
    spend.as("calls").record(0.1, 1);
    spend.as("chat").record(0.02, 1);
    spend.as("other").record(0, 1);
    expect(changes.count).toBe(3);
    expect(spend.ledger()).toEqual({
      start: START,
      used: sparksOf(0.12),
      by: { calls: sparksOf(0.1), chat: sparksOf(0.02) },
      day: "2026-10-17",
      daySparks: sparksOf(0.12),
      calls: 3,
      plan: "free",
      weekLimit: 1e15,
      dayLimit: sparksOf(1),
      dayCalls: 100,
    });
  });

  it("tells no plan where the plan was never read, so a home is not told Free for want of a read", () => {
    const { spend } = rig({ known: false });
    const { plan, weekLimit, dayLimit, dayCalls, ...rest } = spend.ledger();
    expect([plan, weekLimit, dayLimit, dayCalls]).toEqual([undefined, undefined, undefined, undefined]);
    expect(rest.used).toBe(0);
  });
});

describe("at a home, the plan is the relay's to say", () => {
  const MaxWeek = 10_000_000_000;
  const base = {
    start: START - DAY,
    used: 391_987_999,
    by: { chat: 391_987_999 },
    day: "2026-10-17",
    daySparks: 20_000_000,
    calls: 12,
  } satisfies ToldLedger;
  const maxTold: ToldLedger = { ...base, plan: "max", weekLimit: MaxWeek, dayLimit: sparksOf(20), dayCalls: 20_000 };

  it("gives room to a Max account whose week is past Free's, and shows Max and Max's limit, whatever the runtime's own lookup says", () => {
    const { spend } = rig({ relay: true, sparksPerWeek: 250_000_000, ceiling: { usd: 1, calls: 100 } });
    spend.take(maxTold);
    expect(spend.limit()).toBeUndefined();
    expect(spend.allows()).toBe(true);
    expect(spend.begin()).toBeTypeOf("function");
    expect(spend.sparks()).toEqual({ plan: "max", used: 391_987_999, limit: MaxWeek, renews: START - DAY + WEEK_MS });
    // The day holds to the relay's ceiling, not the runtime's own: Max's 20 dollars, so a day at 5 dollars still has room.
    spend.take({ ...maxTold, daySparks: sparksOf(5), calls: 500 });
    expect(spend.limit()).toBeUndefined();
    spend.take({ ...maxTold, daySparks: sparksOf(20) });
    expect(spend.limit()).toBe("day");
  });

  it("refuses nothing on the week or the day before the relay has told anything, with its own lookup at Free", () => {
    const { spend, logs } = rig({ relay: true, sparksPerWeek: 250_000_000, ceiling: { usd: 0.0001, calls: 1 } });
    spend.as("chat").record(5, 5);
    expect(spend.limit()).toBeUndefined();
    expect(spend.allows()).toBe(true);
    expect(spend.allowsOwn()).toBe(true);
    expect(spend.begin()).toBeTypeOf("function");
    expect(logs.map((log) => log.event)).not.toContain("sparks.out");
  });

  it("refuses nothing on a ledger from a relay that tells no plan, however much it says is used", () => {
    const { spend } = rig({ relay: true, sparksPerWeek: 250_000_000, ceiling: { usd: 1, calls: 100 } });
    spend.take(base);
    expect(spend.sparks().used).toBe(391_987_999);
    expect(spend.limit()).toBeUndefined();
    spend.take({ ...base, daySparks: sparksOf(50), calls: 5000 });
    expect(spend.limit()).toBeUndefined();
  });

  it("still refuses a week or a day that is past the plan the relay told", () => {
    const { spend } = rig({ relay: true, sparksPerWeek: 1e15, ceiling: { usd: 1000, calls: 1e6 } });
    const free: ToldLedger = { ...base, plan: "free", weekLimit: 250_000_000, dayLimit: sparksOf(1), dayCalls: 100 };
    spend.take(free);
    expect(spend.limit()).toBe("week");
    expect(spend.sparks()).toMatchObject({ plan: "free", limit: 250_000_000 });
    spend.take({ ...free, used: 1, by: { chat: 1 }, daySparks: sparksOf(1) });
    expect(spend.limit()).toBe("day");
    spend.take({ ...free, used: 1, by: { chat: 1 }, calls: 100 });
    expect(spend.limit()).toBe("day");
  });

  it("holds nothing on the week from the import's calls or a phone call's start until a plan is told, and then the told plan", () => {
    const { spend } = rig({ relay: true, sparksPerWeek: 250_000_000, ceiling: { usd: 1000, calls: 1e6 } });
    const access: ImportAccess = { ledger: () => ({ source: "src-1", capUsd: 2, capCalls: 50, usd: 0, calls: 0 }), book: () => undefined };
    spend.take(base);
    // Its own guess is still Free's 250M against a told 392M, which only the screen shows; no decision reads it.
    expect(spend.sparks().limit).toBe(250_000_000);
    expect(spend.importGuard(access).limit()).toBeUndefined();
    expect(spend.sparksHeld().limit - spend.sparksHeld().used).toBeGreaterThan(sparksOf(1000));
    spend.take({ ...base, plan: "free", weekLimit: 250_000_000, dayLimit: sparksOf(1000), dayCalls: 1e6 });
    expect(spend.importGuard(access).limit()).toBe("week");
    expect(spend.sparksHeld()).toMatchObject({ used: 391_987_999, limit: 250_000_000 });
    spend.take(maxTold);
    expect(spend.importGuard(access).limit()).toBeUndefined();
    expect(spend.sparksHeld()).toMatchObject({ used: 391_987_999, limit: MaxWeek });
  });

  it("holds the person's own model to the relay's calls for the day", () => {
    const { spend } = rig({ relay: true, ceiling: { usd: 1000, calls: 1e6 } });
    spend.take({ ...maxTold, dayCalls: 3 });
    for (let call = 0; call < 3; call++) {
      spend.as("chat").record(0, 1);
    }
    expect(spend.allowsOwn()).toBe(false);
  });

  it("keeps the plan it was told until the relay tells another, and drops a plan told in a shape it cannot read", () => {
    const { spend } = rig({ relay: true });
    spend.take(maxTold);
    spend.take({ ...base, plan: "max", weekLimit: 0, dayLimit: 1, dayCalls: 1 });
    // The second is read as a ledger with no plan, which replaces the first: nothing is refused.
    expect(spend.limit()).toBeUndefined();
    expect(spend.sparks()).toMatchObject({ plan: "free" });
  });

  it("is unchanged in the cloud: its own lookup is the limit, and a plan in a told ledger is not read", () => {
    const { spend } = rig({ sparksPerWeek: 250_000_000 });
    spend.take(maxTold);
    expect(spend.sparks()).toMatchObject({ plan: "free", limit: 250_000_000 });
    const own = rig({ sparksPerWeek: 250_000_000 });
    own.spend.take(base);
    expect(own.spend.sparks()).toMatchObject({ plan: "free", limit: 250_000_000 });
    expect(own.spend.limit()).toBe("week");
  });
});

describe("the owner of a booking, decided at the meter (the task record)", () => {
  const rowsOf = (values: Map<string, unknown>): Map<string, number> => new Map((values.get("spend.runs") as [string, number][] | undefined) ?? []);
  const weekBy = (values: Map<string, unknown>): Record<string, number> =>
    ((values.get("sparks.week") as { by?: Record<string, number> } | undefined)?.by ?? {}) as Record<string, number>;

  it("books under a task's guard, or under inRun through a shared guard, on that task's row; outside either, on none", () => {
    const { spend, values, moved } = rig({ lab: true });
    spend.booker(undefined, "r1")("tasks").record(0.01);
    spend.inRun("r2", () => spend.shared("browser").record(0.02, 0));
    spend.shared("browser").record(0.04, 0);
    spend.as("chat").record(0.08);
    expect(rowsOf(values)).toEqual(
      new Map([
        ["r1", 0.01],
        ["r2", 0.02],
      ]),
    );
    expect(moved).toEqual(["r1", "r2"]);
    expect(spend.spentOn("r1")).toBe(0.01);
    expect(spend.spentOn("nobody")).toBeUndefined();
  });

  it("files a task's chat booking under Tasks, and a person's under Chat", () => {
    const { spend, values } = rig({ lab: true });
    spend.inRun("r1", () => spend.as("chat").record(0.01));
    spend.as("chat").record(0.02);
    expect(weekBy(values)).toMatchObject({ tasks: 0.01, chat: 0.02 });
    expect(rowsOf(values).get("r1")).toBe(0.01);
  });

  it("books a browser task's press judge, mail-link judge, tool-cost check and same-act judge on its row, and the same judges outside a task on none (the desks)", () => {
    const { spend, values } = rig({ lab: true });
    const judges = [spend.shared("browser"), spend.shared("browser"), spend.shared("browser"), spend.shared(deskCategory("same-act", true))];
    spend.inRun("b1", () => {
      for (const guard of judges) {
        guard.record(0.01, 1);
      }
    });
    expect(rowsOf(values).get("b1")).toBeCloseTo(0.04, 9);
    expect(weekBy(values)).toMatchObject({ browser: 0.03, tasks: 0.01 });
    // the same judges between tasks (a person's mail link, a routine's act) are the week's and no task's
    const before = rowsOf(values).get("b1");
    for (const guard of judges) {
      guard.record(0.01, 1);
    }
    expect(rowsOf(values).get("b1")).toBe(before);
  });

  it("books the Ideas, Brief, Journal and routine desks under no task category", () => {
    const desks: Desk[] = ["ideas", "brief", "journal", "routine", "same-act", "probe"];
    for (const desk of desks) {
      expect(["tasks", "browser"]).not.toContain(deskCategory(desk, true));
    }
    expect(deskCategory("ideas", true)).toBe("feed");
    expect(deskCategory("brief", true)).toBe("mepedia");
    expect(deskCategory("journal", true)).toBe("mepedia");
    expect(deskCategory("routine", true)).toBe("chat");
    const { spend, values } = rig({ lab: true });
    for (const desk of desks) {
      spend.shared(deskCategory(desk, true)).record(0.01, 1);
    }
    expect(weekBy(values).tasks).toBeUndefined();
    expect(weekBy(values).browser).toBeUndefined();
    expect(rowsOf(values).size).toBe(0);
  });

  it("a task's guard is its own even inside another task's scope", () => {
    const { spend, values } = rig({ lab: true });
    spend.inRun("outer", () => spend.booker(undefined, "inner")("images").record(0.05));
    expect([...rowsOf(values)]).toEqual([["inner", 0.05]]);
  });

  it("keeps the newest rows only, the task booked last moving to the end", () => {
    const { spend, values } = rig({ lab: true });
    for (let at = 0; at < RUN_ROWS + 5; at++) {
      spend.booker(undefined, `r${at}`)("tasks").record(0.001);
    }
    spend.booker(undefined, "r10")("tasks").record(0.001);
    const rows = rowsOf(values);
    expect(rows.size).toBe(RUN_ROWS);
    expect([...rows.keys()].at(-1)).toBe("r10");
    expect(rows.has("r0")).toBe(false);
  });

  it("takes in the rows an older version kept under another key, once", () => {
    const { spend, values } = rig({ lab: true });
    values.set("run.tally", [["old", 0.3]]);
    expect(spend.spentOn("old")).toBe(0.3);
    expect(values.has("run.tally")).toBe(false);
    expect(values.get("spend.runs")).toEqual([["old", 0.3]]);
  });

  const Kinds = ["chat", "tasks", "browser", "images", "video", "calls", "mepedia", "feed", "connectors", "other"] as const;
  type Expected = { owned: number; unowned: number; by: Record<string, number> };

  /** A small repeatable generator, so a failing seed can be run again. */
  function generator(seed: number): (n: number) => number {
    let state = seed * 7919;
    return (n) => {
      state = (state * 1103515245 + 12345) % 2147483648;
      return state % n;
    };
  }

  /** One booking of a kind, by a task's guard, by the shared door under a task, or by the shared door under none, and what it must add to. */
  function bookOne(spend: AccountSpend, next: (n: number) => number, expected: Expected): void {
    const kind = Kinds[next(Kinds.length)] ?? "other";
    const usd = (next(500) + 1) / 100_000;
    const run = next(4) === 0 ? undefined : `r${next(6)}`;
    const viaGuard = next(2) === 0;
    if (run === undefined) {
      spend.shared(kind).record(usd, 1);
    } else if (viaGuard) {
      spend.booker(undefined, run)(kind).record(usd, 1);
    } else {
      spend.inRun(run, () => spend.shared(kind).record(usd, 1));
    }
    const category = run !== undefined && kind === "chat" ? "tasks" : kind;
    expected[run === undefined ? "unowned" : "owned"] += usd;
    expected.by[category] = (expected.by[category] ?? 0) + usd;
  }

  it("holds for any bookings: the rows and what no task owns add up to the week's total, and to each category's", () => {
    for (let seed = 1; seed <= 30; seed++) {
      const { spend, values } = rig({ lab: true });
      const next = generator(seed);
      const expected: Expected = { owned: 0, unowned: 0, by: {} };
      for (let i = 0; i < 80; i++) {
        bookOne(spend, next, expected);
      }
      const rows = [...rowsOf(values).values()].reduce((sum, usd) => sum + usd, 0);
      expect(rows).toBeCloseTo(expected.owned, 6);
      expect((values.get("sparks.week") as { usd: number }).usd).toBeCloseTo(expected.owned + expected.unowned, 6);
      for (const [category, usd] of Object.entries(weekBy(values))) {
        expect(usd, `${seed} ${category}`).toBeCloseTo(expected.by[category] ?? 0, 6);
      }
    }
  });

  it("is a compile error to book a task category as the person's own: only a task's guard or the shared door names Tasks and Browser", () => {
    const { spend } = rig();
    // @ts-expect-error Tasks is a task's work alone
    expect(() => spend.as("tasks")).not.toThrow();
    // @ts-expect-error Browser is a task's work alone (and the box's named holds, through `shared`)
    expect(() => spend.as("browser")).not.toThrow();
    expect(() => spend.as("chat")).not.toThrow();
    expect(() => spend.shared("browser")).not.toThrow();
  });
});

describe("storage past the plan, paid from the balance", () => {
  it("storage.week-untouched: booking storage takes the balance and moves no day, week, ceiling or app line", () => {
    const { spend, values, logs, changes } = rig();
    spend.record(0.2, 1, "chat");
    expect(spend.credit(5_000_000, "top-up-1")).toBe("credited");
    const week = spend.sparks();
    const day = spend.today();
    const split = JSON.stringify(spend.split());
    const before = changes.count;
    expect(spend.bookStorage(3_000_000)).toBe(3_000_000);
    expect(spend.balance()).toBe(2_000_000);
    expect(spend.sparks()).toEqual(week);
    expect(spend.today()).toEqual(day);
    expect(JSON.stringify(spend.split())).toBe(split);
    expect(spend.allows()).toBe(true);
    expect(logs.filter((line) => line.event === "spend.day" || line.event === "spend.category")).toEqual([]);
    expect(values.get("sparks.week")).toMatchObject({ usd: 0.2 });
    // It is not a booking of the work: the relay's ledger is not told as for one.
    expect(changes.count).toBe(before);
  });

  it("storage.credit-once: a credit counts once for its ref, and a malformed one counts never", () => {
    const { spend, logs } = rig();
    expect(spend.credit(1_000, "pi_1")).toBe("credited");
    expect(spend.credit(1_000, "pi_1")).toBe("already");
    expect(spend.balance()).toBe(1_000);
    expect(spend.credit(0, "pi_2")).toBe("refused");
    expect(spend.credit(1.5, "pi_2")).toBe("refused");
    expect(spend.credit(100_000_000_001, "pi_2")).toBe("refused");
    expect(spend.credit(5, "")).toBe("refused");
    expect(spend.credit(5, "x".repeat(129))).toBe("refused");
    expect(spend.balance()).toBe(1_000);
    // The line holds the Sparks and nothing that names the ref or the account.
    expect(logs.filter((line) => line.event === "spend.credit")).toEqual([{ event: "spend.credit", fields: { sparks: 1_000 } }]);
  });

  it("keeps the last 256 refs, so a retry within them is still told apart", () => {
    const { spend } = rig();
    for (let i = 0; i < 300; i += 1) {
      spend.credit(1, `ref-${i}`);
    }
    expect(spend.credit(1, "ref-299")).toBe("already");
    expect(spend.credit(1, "ref-0")).toBe("credited");
  });

  it("reads a damaged balance as nothing, and takes nothing from an empty one", () => {
    const { spend, values, logs } = rig();
    for (const damaged of ["many", { sparks: -4, refs: [] }, { sparks: 1.5 }, { sparks: Number.NaN }, null, 7]) {
      values.set("sparks.balance", damaged);
      expect(spend.balance()).toBe(0);
    }
    expect(spend.bookStorage(500)).toBe(0);
    expect(spend.bookStorage(Number.NaN)).toBe(0);
    expect(logs.filter((line) => line.event === "spend.category")).toEqual([]);
  });

  it("takes no more than the balance holds", () => {
    const { spend } = rig();
    spend.credit(1_000, "a");
    expect(spend.bookStorage(3_000_000)).toBe(1_000);
    expect(spend.balance()).toBe(0);
  });

  it("tells the host after the balance moves", () => {
    const moved: number[] = [];
    const values = new Map<string, unknown>();
    const spend = new AccountSpend({
      storage: {
        kv: { get: (key: string) => values.get(key), put: (key: string, value: unknown) => void values.set(key, value), delete: () => true },
      } as unknown as AccountSpendHost["storage"],
      now: () => START,
      ceiling: () => ({ usd: 1, calls: 100 }),
      plan: () => ({ id: "free", sparksPerWeek: 1e15 }),
      log: () => undefined,
      alert: () => undefined,
      balanceChanged: () => void moved.push(1),
    });
    spend.credit(10, "a");
    spend.credit(10, "a");
    spend.bookStorage(4);
    spend.bookStorage(0);
    expect(moved).toHaveLength(2);
  });

  it("says the ended day's storage once, as its own category, in dollars", () => {
    const { spend, logs, clock } = rig();
    spend.credit(10_000_000, "a");
    spend.bookStorage(3_000_000);
    clock.at += DAY;
    spend.record(0.01, 1, "chat");
    const lines = logs.filter((line) => line.event === "spend.category");
    expect(lines.map((line) => line.fields)).toContainEqual({ day: "2026-10-17", category: "storage", micro_usd: 12_000, usd: 0.012, calls: 0 });
    clock.at += DAY;
    spend.record(0.01, 1, "chat");
    expect(logs.filter((line) => line.event === "spend.category" && line.fields.category === "storage")).toHaveLength(1);
    expect(sparksCategories).not.toContain("storage");
  });
});

describe("the check of another person's item (the filter's guard)", () => {
  const safetyRow = (values: Map<string, unknown>, day = "2026-10-17") =>
    (values.get("sparks.categories") as { days: Record<string, Record<string, [number, number]>> } | undefined)?.days[day]?.safety;

  it("books to the day and the team's safety row, never to the person's week, a Hub app or a task", () => {
    const { spend, values, moved } = rig({ lab: true });
    spend.inRun("run-1", () => spend.safetyGuard().record(0.002));
    expect(spend.today()).toMatchObject({ usd: 0.002, calls: 1 });
    expect(safetyRow(values)).toEqual([0.002, 1]);
    expect(spend.sparks().used).toBe(0);
    expect(spend.breakdown()).toEqual([]);
    expect(spend.ledger().by).toEqual({});
    expect(spend.spentOn("run-1")).toBeUndefined();
    expect(moved).toEqual([]);
    // Not a category of the client protocol, so the week's rows and the wire never carry it.
    expect(LEDGER_CATEGORIES).toContain("safety");
    expect(sparksCategories).not.toContain("safety");
    expect(spend.safetyGuard().category).toBeUndefined();
  });

  it("is the same guard each time", () => {
    const { spend } = rig();
    expect(spend.safetyGuard()).toBe(spend.safetyGuard());
  });

  it("still checks when the person's week of Sparks is used up: messages between people cost no Sparks", () => {
    const { spend } = rig({ sparksPerWeek: sparksOf(0.1), ceiling: { usd: 10, calls: 1_000 } });
    spend.as("chat").record(0.2);
    expect(spend.limit()).toBe("week");
    expect(spend.safetyGuard().allows()).toBe(true);
    expect(spend.safetyGuard().begin?.()).toBeTypeOf("function");
  });

  it("stops at the account's day ceiling, which its bookings count towards", () => {
    const { spend, alerts } = rig({ ceiling: { usd: 1, calls: 1_000 } });
    spend.as("chat").record(0.9);
    expect(spend.safetyGuard().allows()).toBe(true);
    spend.safetyGuard().record(0.1);
    expect(spend.safetyGuard().allows()).toBe(false);
    expect(spend.safetyGuard().begin?.()).toBeUndefined();
    // The checks filled the day, so the person's own work stops there too, and the team hears of the day once.
    expect(spend.limit()).toBe("day");
    expect(alerts).toContain("account_limit");
  });

  it("holds its cap of checks a day, and starts again the next UTC day", () => {
    const { spend, logs, clock } = rig({ ceiling: { usd: 100, calls: 100_000 } });
    const guard = spend.safetyGuard();
    guard.record(0, SAFETY_CHECKS_PER_DAY - 1);
    expect(guard.allows()).toBe(true);
    guard.record(0.0001);
    expect(guard.allows()).toBe(false);
    expect(guard.begin?.()).toBeUndefined();
    expect(guard.allows()).toBe(false);
    // Said once a day, content-free; the person's own work goes on.
    expect(logs.filter((line) => line.event === "spend.safety_cap")).toEqual([
      { event: "spend.safety_cap", fields: { day: "2026-10-17", calls: SAFETY_CHECKS_PER_DAY } },
    ]);
    expect(spend.allows()).toBe(true);
    clock.at += DAY;
    expect(guard.allows()).toBe(true);
  });

  it("counts the checks in flight against its cap, and gives the place back once", () => {
    const { spend } = rig({ ceiling: { usd: 100, calls: 100_000 } });
    const guard = spend.safetyGuard();
    guard.record(0, SAFETY_CHECKS_PER_DAY - 1);
    const end = guard.begin?.();
    expect(end).toBeTypeOf("function");
    expect(guard.begin?.()).toBeUndefined();
    expect(guard.allows()).toBe(false);
    end?.();
    end?.();
    expect(guard.allows()).toBe(true);
    const again = guard.begin?.();
    expect(again).toBeTypeOf("function");
    expect(guard.begin?.()).toBeUndefined();
  });

  it("holds a check in flight against the day for every other call, and never against the week", () => {
    const { spend } = rig({ ceiling: { usd: 100, calls: 1 }, sparksPerWeek: 1e15 });
    const end = spend.safetyGuard().begin?.();
    expect(end).toBeTypeOf("function");
    expect(spend.begin()).toBeUndefined();
    end?.();
    const call = spend.begin();
    expect(call).toBeTypeOf("function");
    // And the other way: a call in flight is held against the check.
    expect(spend.safetyGuard().begin?.()).toBeUndefined();
    call?.();
    // A week that a held check would fill is not narrowed by one in flight.
    const week = rig({ ceiling: { usd: 100, calls: 100 }, sparksPerWeek: sparksOf(0.02) });
    const check = week.spend.safetyGuard().begin?.();
    expect(check).toBeTypeOf("function");
    expect(week.spend.begin()).toBeTypeOf("function");
    check?.();
  });

  it("says its row of an ended day to the team, and nothing of the person's week", () => {
    const { spend, logs, clock } = rig();
    spend.safetyGuard().record(0.003);
    clock.at += DAY;
    spend.as("chat").record(0.01);
    expect(logs.map((line) => line.fields)).toContainEqual({ day: "2026-10-17", category: "safety", micro_usd: 3_000, usd: 0.003, calls: 1 });
  });
});
