import { describe, expect, it } from "vitest";
import {
  MAX_PLAN_DAY,
  PLANS,
  readAdminAccounts,
  readAdminConfig,
  SPARKS_PER_USD,
  SPEND_TEST_DAY_MAX_USD,
  SPEND_TEST_DAY_USD,
  sparksOf,
  sparksPlan,
  spendTestIgnored,
  spendTestLimits,
  WEEK_MS,
  weeklySparks,
  weekOf,
} from "./sparks.ts";

describe("Sparks", () => {
  it("are the dollars of real cost at one fixed rate, rounded up so work that cost anything is never free", () => {
    expect(sparksOf(1)).toBe(SPARKS_PER_USD);
    expect(sparksOf(1.5)).toBe(375_000_000);
    expect(sparksOf(0.000001)).toBe(250);
    expect(sparksOf(0.0000001)).toBe(25);
    expect(sparksOf(1e-12)).toBe(1);
    expect(sparksOf(0)).toBe(0);
  });

  it("count a bad number as nothing", () => {
    for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(sparksOf(bad)).toBe(0);
    }
  });

  it("give a plan its weekly Sparks, and a person with no plan read is on the free plan", () => {
    expect(Object.fromEntries(Object.entries(PLANS).map(([id, plan]) => [id, plan.sparksPerWeek]))).toEqual({
      free: 250_000_000,
      plus: 1_250_000_000,
      pro: 5_000_000_000,
      max: 10_000_000_000,
    });
    expect(sparksPlan("someone", {})).toBe("free");
    expect(sparksPlan(undefined, { ADMIN_ACCOUNTS: "someone", SYLO_ENV: "local" })).toBe("free");
    // The free plan's week is $1 of our cost.
    expect(PLANS.free.sparksPerWeek / SPARKS_PER_USD).toBeCloseTo(1, 3);
  });

  it("put the accounts a deployment names in ADMIN_ACCOUNTS on the max plan, and nobody else", () => {
    const env = { ADMIN_ACCOUNTS: "acct-a, acct_b ,,bad/id,x.y", SYLO_ENV: "local" };
    expect(sparksPlan("acct-a", env)).toBe("max");
    expect(sparksPlan("acct_b", env)).toBe("max");
    for (const other of ["acct-c", "acct", "ACCT-A", "bad/id", "bad", "x.y", ""]) {
      expect(sparksPlan(other, env)).toBe("free");
    }
    expect(sparksPlan("acct-a", {})).toBe("free");
    expect(sparksPlan("acct-a", { ADMIN_ACCOUNTS: "" })).toBe("free");
    // The plan the backend last said stands for everyone else; a listed account is on Max whatever it says.
    expect(sparksPlan("acct-c", env, "plus")).toBe("plus");
    expect(sparksPlan("acct-a", env, "plus")).toBe("max");
    expect(sparksPlan("acct-c", env, undefined)).toBe("free");
    expect(sparksPlan(undefined, {}, "pro")).toBe("pro");
    // Max is 10B Sparks a week ($40 of cost) and a day of $20, above the free day's $2; the free-week override never lowers or lifts it.
    expect(weeklySparks("max", { SPARKS_FREE_WEEKLY: "4000000" })).toBe(10_000_000_000);
    expect(MAX_PLAN_DAY).toEqual({ usd: 20, calls: 20_000 });
  });

  it("read ADMIN_ACCOUNTS as people paste it, and count every entry that still names no account", () => {
    const id = `${"PVvQ".padEnd(42, "x")}A`;
    const other = `${"ru8c".padEnd(42, "y")}A`;
    // A list a line apart, quoted, as JSON, with semicolons, or with the object's `.main` slot: each names the same two accounts.
    for (const pasted of [
      `${id},${other}`,
      `${id}\n${other}\n`,
      ` "${id}", '${other}' `,
      `["${id}","${other}"]`,
      `${id};${other}`,
      `${id}.main ${other}.main`,
    ]) {
      const read = readAdminConfig({ ADMIN_ACCOUNTS: pasted, SYLO_ENV: "staging" });
      expect([...read.accounts], pasted).toEqual([id, other]);
      expect(read.skipped, pasted).toBe(0);
      expect(sparksPlan(other, { ADMIN_ACCOUNTS: pasted, SYLO_ENV: "staging" }), pasted).toBe("max");
    }
    // What is still no account id is counted, never quietly taken as one: an email, a slot other than main, a path, a cut-off id, a word beside one.
    expect(readAdminConfig({ ADMIN_ACCOUNTS: `${id},maker@example.com,${other}.work,a/b,${other.slice(1)} Jack`, SYLO_ENV: "staging" })).toEqual({
      accounts: new Set([id]),
      skipped: 5,
    });
    // A deployment that isn't local, or names none, takes only accounts' whole ids; locally a dev user's id is one too.
    expect(readAdminConfig({ ADMIN_ACCOUNTS: "alice" }).skipped).toBe(1);
    expect(readAdminConfig({ ADMIN_ACCOUNTS: "alice", SYLO_ENV: "production" }).skipped).toBe(1);
    expect(readAdminConfig({ ADMIN_ACCOUNTS: "alice", SYLO_ENV: "local" })).toEqual({ accounts: new Set(["alice"]), skipped: 0 });
    // An id written twice is one account: 16 different ones fit however often each is written, and a 17th different one is counted.
    const sixteen = Array.from({ length: 16 }, (_, index) => `acct-${index}`);
    expect(readAdminConfig({ ADMIN_ACCOUNTS: [...sixteen, "acct-0", "acct-3"].join(","), SYLO_ENV: "local" }).skipped).toBe(0);
    expect(readAdminConfig({ ADMIN_ACCOUNTS: Array.from({ length: 18 }, (_, index) => `acct-${index}`).join(" "), SYLO_ENV: "local" }).skipped).toBe(2);
    expect(readAdminConfig({})).toEqual({ accounts: new Set(), skipped: 0 });
    expect(readAdminConfig({ ADMIN_ACCOUNTS: " ,\n " })).toEqual({ accounts: new Set(), skipped: 0 });
  });

  it("read at most 16 well-formed account ids from ADMIN_ACCOUNTS, as DEBUG_ACCOUNTS is capped", () => {
    const many = Array.from({ length: 40 }, (_, index) => `acct-${index}`).join(",");
    const accounts = readAdminAccounts({ ADMIN_ACCOUNTS: many, SYLO_ENV: "local" });
    expect(accounts.size).toBe(16);
    expect(accounts.has("acct-15")).toBe(true);
    expect(accounts.has("acct-16")).toBe(false);
    expect(readAdminAccounts({ ADMIN_ACCOUNTS: "a".repeat(129), SYLO_ENV: "local" }).size).toBe(0);
    expect(readAdminAccounts({}).size).toBe(0);
  });

  it("let a deployment set the free plan's week with a whole number, and nothing else", () => {
    expect(weeklySparks("free", {})).toBe(250_000_000);
    expect(weeklySparks("free", { SPARKS_FREE_WEEKLY: "4000000" })).toBe(4_000_000);
    for (const bad of ["", "0", "-5", "1.5", "4e6", "abc", "9".repeat(17)]) {
      expect(weeklySparks("free", { SPARKS_FREE_WEEKLY: bad })).toBe(250_000_000);
    }
    // Only the free plan's week is set that way.
    expect(weeklySparks("plus", { SPARKS_FREE_WEEKLY: "4000000" })).toBe(1_250_000_000);
  });

  it("run in windows of seven days from the first, the latest that holds the time", () => {
    const start = Date.UTC(2026, 9, 12, 8);
    expect(weekOf(start, start)).toEqual({ start, renews: start + WEEK_MS });
    expect(weekOf(start, start + WEEK_MS - 1)).toEqual({ start, renews: start + WEEK_MS });
    expect(weekOf(start, start + WEEK_MS)).toEqual({ start: start + WEEK_MS, renews: start + 2 * WEEK_MS });
    expect(weekOf(start, start + 5 * WEEK_MS + 12345)).toEqual({ start: start + 5 * WEEK_MS, renews: start + 6 * WEEK_MS });
    // A clock behind the window's start is still in its first window.
    expect(weekOf(start, start - 1000)).toEqual({ start, renews: start + WEEK_MS });
  });
});

describe("the raised ceiling of a test account", () => {
  // A deployed edge takes whole account ids (43 characters).
  const a = `${"PVvQ".padEnd(42, "x")}A`;
  const b = `${"ru8c".padEnd(42, "y")}A`;
  const c = `${"Zk3d".padEnd(42, "z")}A`;
  const listed = { SPEND_TEST_ACCOUNTS: `${a}, ${b}`, SYLO_ENV: "staging" };

  it("gives a listed account a day of $200 and a week of seven of them, on staging and locally", () => {
    for (const SyloEnv of ["staging", "local"]) {
      expect(spendTestLimits(a, { ...listed, SYLO_ENV: SyloEnv })).toEqual({ usd: 200, sparksPerWeek: sparksOf(1400) });
    }
    expect(SPEND_TEST_DAY_USD).toBe(200);
    expect(spendTestLimits(b, { ...listed, SPEND_TEST_DAY_USD: "50.5" })).toEqual({ usd: 50.5, sparksPerWeek: sparksOf(353.5) });
  });

  it("leaves an unlisted account, and every account without the list, as it was", () => {
    expect(spendTestLimits(c, listed)).toBeUndefined();
    expect(spendTestLimits(undefined, listed)).toBeUndefined();
    expect(spendTestLimits(a, { SYLO_ENV: "staging" })).toBeUndefined();
    expect(spendTestLimits(a, { ...listed, SPEND_TEST_ACCOUNTS: "" })).toBeUndefined();
    // The admin list is another list: naming an account there raises no ceiling here.
    expect(spendTestLimits(a, { ADMIN_ACCOUNTS: a, SYLO_ENV: "staging" })).toBeUndefined();
  });

  it("is ignored in production, at a home and where the deployment is unknown, however it is set", () => {
    for (const SyloEnv of ["production", "home", "nonsense", undefined]) {
      const env = { SPEND_TEST_ACCOUNTS: a, SPEND_TEST_DAY_USD: "500", ...(SyloEnv === undefined ? {} : { SYLO_ENV: SyloEnv }) };
      expect(spendTestLimits(a, env)).toBeUndefined();
      expect(spendTestIgnored(env)).toBe(true);
    }
    expect(spendTestIgnored({ SYLO_ENV: "production" })).toBe(false);
    expect(spendTestIgnored(listed)).toBe(false);
  });

  it("is always a number: a bad, zero, negative or oversized day is the default, never unlimited", () => {
    for (const bad of ["", "0", "-5", "abc", "Infinity", "1e9", "1001", "NaN", "0x10"]) {
      expect(spendTestLimits(a, { ...listed, SPEND_TEST_DAY_USD: bad })?.usd, bad).toBe(SPEND_TEST_DAY_USD);
    }
    expect(spendTestLimits(a, { ...listed, SPEND_TEST_DAY_USD: String(SPEND_TEST_DAY_MAX_USD) })?.usd).toBe(SPEND_TEST_DAY_MAX_USD);
  });
});
