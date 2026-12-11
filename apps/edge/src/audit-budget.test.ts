import { describe, expect, it } from "vitest";
import { AuditBudget, type BudgetKv } from "./audit-budget.ts";

function memory(): BudgetKv {
  const held = new Map<string, unknown>();
  return { get: (key) => held.get(key), put: (key, value) => void held.set(key, value) };
}

describe("the budget of the account's audit events", () => {
  it("hears a burst of five hundred, then about one every three minutes", () => {
    const kv = memory();
    const budget = new AuditBudget(kv);
    expect(Array.from({ length: 700 }, () => budget.take(1000)).filter(Boolean)).toHaveLength(500);
    expect(budget.take(1000)).toBe(false);
    expect(budget.take(1000 + 3 * 60_000)).toBe(true);
    expect(budget.take(1000 + 3 * 60_000)).toBe(false);
  });

  it("is the account's, whichever connection sends, and survives the object being made again", () => {
    const kv = memory();
    for (let i = 0; i < 500; i += 1) {
      new AuditBudget(kv).take(0);
    }
    expect(new AuditBudget(kv).take(0)).toBe(false);
    expect(new AuditBudget(kv).take(60_000)).toBe(false);
  });

  it("gives a quiet account its burst back after days, and nothing for a bad or backward clock", () => {
    const kv = memory();
    const budget = new AuditBudget(kv);
    for (let i = 0; i < 500; i += 1) {
      budget.take(0);
    }
    expect(budget.take(Number.NaN)).toBe(false);
    expect(budget.take(Number.POSITIVE_INFINITY)).toBe(false);
    expect(budget.take(-60 * 60_000)).toBe(false);
    expect(Array.from({ length: 700 }, () => budget.take(2 * 24 * 60 * 60_000)).filter(Boolean)).toHaveLength(500);
  });

  it("starts afresh from a stored value that is not a budget", () => {
    const kv = memory();
    kv.put("audit.budget", { tokens: "lots", at: 1 });
    expect(new AuditBudget(kv).take(0)).toBe(true);
  });
});

describe("a budget of another size, as the devices' diagnostic log is heard under (client protocol, rule 813)", () => {
  const shape = { burst: 600, perPeriod: 600, periodMs: 60 * 60_000, key: "client-log.budget" } as const;

  it("grants a frame's entries at once as far as it goes, with one write however many it refuses", () => {
    let writes = 0;
    const kv = memory();
    const counted: BudgetKv = {
      get: (key) => kv.get(key),
      put: (key, value) => {
        writes += 1;
        kv.put(key, value);
      },
    };
    const budget = new AuditBudget(counted, shape);
    expect(budget.takeUpTo(25, 0)).toBe(25);
    expect(Array.from({ length: 30 }, () => budget.takeUpTo(25, 0)).reduce((sum, n) => sum + n, 0)).toBe(575);
    writes = 0;
    expect(budget.takeUpTo(25, 0)).toBe(0);
    expect(writes).toBe(1);
    // Six seconds give one back, an hour all 600; the audit trail's own budget is untouched.
    expect(budget.takeUpTo(25, 6000)).toBe(1);
    expect(budget.takeUpTo(1000, 60 * 60_000 + 6000)).toBe(600);
    expect(kv.get("audit.budget")).toBeUndefined();
    expect(budget.takeUpTo(0, 0)).toBe(0);
  });
});
