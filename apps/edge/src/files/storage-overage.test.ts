import { STORAGE_RESERVE as BACKEND_RESERVE, STORAGE_RESERVE_BLOBS as BACKEND_RESERVE_BLOBS } from "@sylo/protocol/api/rules";
import { describe, expect, it } from "vitest";
import { AccountSpend, type AccountSpendHost } from "../account-spend.ts";
import type { LogEvent, LogFields } from "../log.ts";
import { STORAGE_EXTRA_MAX, STORAGE_RESERVE, STORAGE_RESERVE_BLOBS, STORAGE_SPARKS_PER_BYTE_DAY } from "../sparks.ts";
import { extraOf, MAX_BOOKED_DAYS, overBytes, pastOf, refusesGrowth, StorageOverage, type StorageSample, toldOf } from "./storage-overage.ts";

const DAY = 86_400_000;
const GB = 1_000_000_000;
const START = Date.UTC(2026, 10, 10, 12);
/** A free plan: 5 GB. What is kept past it is the total the person reads (the backend's count and what only the object holds) less this. */
const LIMIT = 5 * GB;
const RESERVE = 792_723_456;

function rig(options: { tells?: boolean[] } = {}) {
  const values = new Map<string, unknown>();
  const clock = { at: START };
  const logs: { event: LogEvent; fields: LogFields }[] = [];
  const told: (number | null | undefined | "blobs" | "object")[][] = [];
  /** What the backend holds as `storage_extra`: the last tell it took. */
  const holds = { told: 0 };
  const wakes: number[] = [];
  const answers = options.tells ?? [];
  const storage = {
    kv: {
      get: (key: string) => values.get(key),
      put: (key: string, value: unknown) => void values.set(key, value),
      delete: (key: string) => values.delete(key),
    },
  } as unknown as AccountSpendHost["storage"];
  let overage: StorageOverage | undefined;
  const spend = new AccountSpend({
    storage,
    now: () => clock.at,
    ceiling: () => ({ usd: 1, calls: 100 }),
    plan: () => ({ id: "free", sparksPerWeek: 1e15 }),
    log: (event, fields) => void logs.push({ event, fields }),
    alert: () => undefined,
    balanceChanged: () => void overage?.retell(),
  });
  overage = new StorageOverage({
    storage,
    now: () => clock.at,
    spend,
    tell: async (extra, testLimit, docs) => {
      told.push(docs === undefined ? [extra, testLimit] : [extra, testLimit, docs]);
      const took = answers.length > 0 ? (answers.shift() ?? true) : true;
      if (took) {
        holds.told = extra;
      }
      return took;
    },
    wakeAt: (at) => void wakes.push(at),
    log: (event, fields) => void logs.push({ event, fields }),
  });
  const sample = (used: number): StorageSample => ({ used, backend: used, limit: LIMIT, reserve: RESERVE, told: holds.told });
  return { spend, overage, clock, logs, told, wakes, values, sample, holds };
}

describe("storage kept past the plan", () => {
  it("storage.overage-booked: 12 GB over for a day takes exactly 3,000,000 Sparks and writes a $0.012 storage line", async () => {
    const { spend, overage, clock, logs, sample } = rig();
    spend.credit(10_000_000, "a");
    await overage.observe(sample(LIMIT + 12 * GB));
    expect(spend.balance()).toBe(10_000_000);
    clock.at += DAY;
    const seen = await overage.observe(sample(LIMIT + 12 * GB));
    expect(spend.balance()).toBe(7_000_000);
    expect(seen.bytes).toBe(12 * GB);
    clock.at += DAY;
    spend.record(0.001, 1, "chat");
    expect(logs.filter((line) => line.event === "spend.category" && line.fields.category === "storage").map((line) => line.fields)).toEqual([
      { day: "2026-11-11", category: "storage", micro_usd: 12_000, usd: 0.012, calls: 0 },
    ]);
  });

  it("charges nothing for a burst between two looks, or for storage already removed", async () => {
    const { spend, overage, clock, sample } = rig();
    spend.credit(100_000_000, "a");
    await overage.observe(sample(LIMIT));
    clock.at += DAY;
    await overage.observe(sample(LIMIT + 12 * GB));
    expect(spend.balance()).toBe(100_000_000);
    clock.at += DAY;
    await overage.observe(sample(LIMIT));
    expect(spend.balance()).toBe(100_000_000);
  });

  it("takes what the balance holds and drops the rest, never a debt", async () => {
    const { spend, overage, clock, sample } = rig();
    spend.credit(1_000, "a");
    await overage.observe(sample(LIMIT + 12 * GB));
    clock.at += DAY;
    const seen = await overage.observe(sample(LIMIT + 12 * GB));
    expect(spend.balance()).toBe(0);
    expect(seen.held).toBe(true);
    // A day on with nothing paid before it: the 3,000,000 not paid is not owed, so a credit buys the next day alone.
    spend.credit(3_000_000, "b");
    expect(spend.balance()).toBe(3_000_000);
    clock.at += DAY;
    await overage.observe(sample(LIMIT + 12 * GB));
    expect(spend.balance()).toBe(0);
  });

  it("carries a fraction of a Spark to the next look and books whole Sparks only", async () => {
    const { spend, overage, clock, sample } = rig();
    spend.credit(1_000_000, "a");
    await overage.observe(sample(LIMIT + 1000));
    // 1000 bytes for 1 hour: 1000 * 2.5e-4 / 24 = 0.0104 Sparks.
    for (let i = 0; i < 24 * 100; i += 1) {
      clock.at += DAY / 24;
      await overage.observe(sample(LIMIT + 1000));
    }
    expect(spend.balance()).toBe(1_000_000 - Math.floor(1000 * STORAGE_SPARKS_PER_BYTE_DAY * 100 + 1e-9));
  });

  it("books at most 31 days at once, however long since the last look", async () => {
    const { spend, overage, clock, sample } = rig();
    spend.credit(1_000_000_000, "a");
    await overage.observe(sample(LIMIT + GB));
    clock.at += 400 * DAY;
    await overage.observe(sample(LIMIT + GB));
    expect(spend.balance()).toBe(1_000_000_000 - MAX_BOOKED_DAYS * GB * STORAGE_SPARKS_PER_BYTE_DAY);
  });

  it("tells the backend what the balance carries after a credit, and again as the balance is spent", async () => {
    const { spend, overage, told, sample } = rig();
    await overage.observe(sample(LIMIT + GB));
    expect(told).toEqual([]);
    spend.credit(90_000_000, "a");
    await overage.retell();
    expect(told).toEqual([[extraOf(90_000_000) + RESERVE, undefined]]);
    expect(extraOf(90_000_000)).toBe(12 * GB);
    await overage.retell();
    expect(told).toHaveLength(1);
  });

  it("keeps what it told when the tell fails and tries again at the next look", async () => {
    const { spend, overage, told, logs, sample } = rig({ tells: [false, true] });
    spend.credit(90_000_000, "a");
    await overage.retell();
    expect(told).toHaveLength(1);
    expect(logs.some((line) => line.event === "storage.room_untold")).toBe(true);
    await overage.observe(sample(LIMIT));
    expect(told).toHaveLength(2);
    expect(told[1]).toEqual([12 * GB + RESERVE, undefined]);
    await overage.observe(sample(LIMIT));
    expect(told).toHaveLength(2);
  });

  it("is held when a save that grows would be refused now, and not when the balance carries it", async () => {
    const { spend, overage, sample } = rig();
    expect((await overage.observe(sample(LIMIT + GB))).held).toBe(true);
    spend.credit(90_000_000, "a");
    await overage.retell();
    expect((await overage.observe(sample(LIMIT + GB))).held).toBe(false);
    expect(overage.now(sample(LIMIT + 13 * GB)).held).toBe(true);
    expect(overage.now(sample(LIMIT + GB))).toMatchObject({ bytes: GB, monthly: Math.ceil(GB * STORAGE_SPARKS_PER_BYTE_DAY * 30) });
  });

  it("asks for a wake while something is kept past the plan, and is due a day after its look", async () => {
    const { overage, clock, wakes, sample } = rig();
    expect(overage.due()).toBe(true);
    await overage.observe(sample(LIMIT));
    expect(wakes).toEqual([]);
    expect(overage.tracking()).toBe(false);
    await overage.observe(sample(LIMIT + GB));
    expect(wakes).toHaveLength(1);
    expect(overage.tracking()).toBe(true);
    expect(overage.due()).toBe(false);
    clock.at += DAY;
    expect(overage.due()).toBe(true);
  });

  it("sets a test limit with what the balance carries, and rewinds only a look that was made", async () => {
    const { spend, overage, told, sample } = rig();
    spend.credit(90_000_000, "a");
    overage.rewind(3);
    expect(overage.lastLook()).toBeUndefined();
    expect(await overage.testLimit(10_000_000)).toBe(true);
    expect(told.at(-1)).toEqual([12 * GB, 10_000_000]);
    await overage.observe(sample(LIMIT + GB));
    const at = overage.lastLook() ?? 0;
    overage.rewind(3);
    expect(at - (overage.lastLook() ?? 0)).toBe(3 * DAY);
  });

  it("counts what is past the plan as the total less the limit", () => {
    expect(overBytes({ used: 100, backend: 100, limit: 1000, reserve: 200, told: 0 })).toBe(0);
    expect(overBytes({ used: 1000, backend: 1000, limit: 1000, reserve: 200, told: 0 })).toBe(0);
    expect(overBytes({ used: 1100, backend: 1100, limit: 1000, reserve: 200, told: 0 })).toBe(100);
  });

  it("storage.told-opens-reserve: a balance that carries anything is told its room and the reserve, and none is told the reserve alone", async () => {
    const { spend, overage, told, sample } = rig();
    await overage.observe(sample(LIMIT + GB));
    expect(told).toEqual([]);
    spend.credit(90_000_000, "a");
    await overage.retell();
    expect(told.at(-1)).toEqual([12 * GB + RESERVE, undefined]);
    // Spent to nothing: told 0, never the reserve alone.
    spend.bookStorage(90_000_000);
    await overage.retell();
    expect(told.at(-1)).toEqual([0, undefined]);
    // The most a balance can carry, with the reserve on top, is held to the backend's own bound.
    expect(toldOf(STORAGE_EXTRA_MAX, RESERVE)).toBe(STORAGE_EXTRA_MAX);
    expect(toldOf(0, RESERVE)).toBe(0);
    expect(toldOf(1, RESERVE)).toBe(1 + RESERVE);
    expect(pastOf(toldOf(12 * GB, RESERVE), RESERVE)).toBe(12 * GB);
    expect(pastOf(0, RESERVE)).toBe(0);
    expect(pastOf(RESERVE - 1, RESERVE)).toBe(0);
  });

  it("storage.told-test-limit: under a test limit there is no reserve, so the balance's room alone is told", async () => {
    const { spend, overage, told, sample } = rig();
    spend.credit(90_000_000, "a");
    expect(await overage.testLimit(10_000_000)).toBe(true);
    expect(told.at(-1)).toEqual([12 * GB, 10_000_000]);
    await overage.observe({ used: 10_000_000 + GB, backend: 10_000_000 + GB, limit: 10_000_000, reserve: 0, told: 12 * GB });
    await overage.retell();
    expect(told.at(-1)).toEqual([12 * GB, 10_000_000]);
    expect(told.filter(([extra]) => extra === 12 * GB + RESERVE)).toEqual([]);
    // Cleared, the plan's reserve is back with it.
    expect(await overage.testLimit(null)).toBe(true);
    expect(told.at(-1)).toEqual([12 * GB + RESERVE, null]);
    expect(sample(LIMIT)).toMatchObject({ reserve: RESERVE });
  });

  it("storage.over-total: what is kept past the plan is the total less the limit, and nothing below the plan is booked", async () => {
    const { spend, overage, clock } = rig();
    const total = LIMIT + 15_000_000;
    expect((await overage.observe({ used: total, backend: total - 41_000_000, limit: LIMIT, reserve: RESERVE, told: 0 })).bytes).toBe(15_000_000);
    // The backend's own count is past the limit less the reserve, but the total is under the plan: nothing is past it.
    spend.credit(1_000_000, "a");
    await overage.observe({ used: LIMIT - 1, backend: LIMIT - RESERVE + 100, limit: LIMIT, reserve: RESERVE, told: 0 });
    clock.at += DAY;
    const seen = await overage.observe({ used: LIMIT - 1, backend: LIMIT - RESERVE + 100, limit: LIMIT, reserve: RESERVE, told: 0 });
    expect(seen.bytes).toBe(0);
    expect(spend.balance()).toBe(1_000_000);
  });

  it("storage.refuses-either-wall: growth is refused at the backend's wall or at the total the plan and the balance allow, and held is the same question for one byte", () => {
    const { overage } = rig();
    const Mb = 1_000_000;
    const E = extraOf(90_000_000);
    const told = toldOf(E, RESERVE);
    // Nothing told: the backend's wall, the plan less the reserve, binds on its own count while the total the person reads is under the plan.
    const backendFirst: StorageSample = { used: LIMIT - RESERVE + Mb, backend: LIMIT - RESERVE, limit: LIMIT, reserve: RESERVE, told: 0 };
    expect(refusesGrowth(backendFirst, 1, 1)).toBe(true);
    // The balance's room told: the backend's own count is well under its wall, and the total reaches the plan and the room.
    const totalFirst: StorageSample = { used: LIMIT + E, backend: LIMIT + E - Mb, limit: LIMIT, reserve: RESERVE, told };
    expect(refusesGrowth(totalFirst, 1, 1)).toBe(true);
    // One megabyte under both walls: nothing is refused for one byte.
    const under: StorageSample = { used: LIMIT + E - Mb, backend: LIMIT + E - Mb, limit: LIMIT, reserve: RESERVE, told };
    expect(refusesGrowth(under, 1, 1)).toBe(false);
    // A bigger save is refused by the same sums, by its total and by what reaches the backend.
    expect(refusesGrowth(under, Mb, Mb)).toBe(false);
    expect(refusesGrowth(under, Mb + 1, 1)).toBe(true);
    expect(refusesGrowth({ ...under, used: LIMIT, backend: LIMIT + E - Mb }, 1, Mb + 1)).toBe(true);
    for (const each of [backendFirst, totalFirst, under]) {
      expect(overage.now(each).held).toBe(refusesGrowth(each, 1, 1));
    }
  });

  it("storage.held-uses-what-the-backend-holds: a tell that failed leaves the backend at its old room, and held says so", async () => {
    const { spend, overage, holds, sample } = rig({ tells: [true, false] });
    await overage.observe(sample(LIMIT));
    spend.credit(90_000_000, "a");
    await overage.retell();
    const old = holds.told;
    expect(old).toBe(extraOf(90_000_000) + RESERVE);
    // The balance rose, the tell failed: the backend still holds the old room, and the sample says what it holds.
    const used = LIMIT + extraOf(90_000_000);
    spend.credit(90_000_000, "b");
    await overage.retell();
    expect(holds.told).toBe(old);
    expect(overage.now({ used, backend: used - 1_000_000, limit: LIMIT, reserve: RESERVE, told: holds.told }).held).toBe(true);
    // Once the backend holds the larger room, the same total is not held.
    await overage.retell();
    expect(holds.told).toBe(extraOf(180_000_000) + RESERVE);
    expect(overage.now({ used, backend: used - 1_000_000, limit: LIMIT, reserve: RESERVE, told: holds.told }).held).toBe(false);
  });

  it("holds the edge's copy of the backend's reserve equal to it", () => {
    expect(STORAGE_RESERVE).toBe(BACKEND_RESERVE);
    expect(STORAGE_RESERVE_BLOBS).toBe(BACKEND_RESERVE_BLOBS);
    expect(RESERVE).toBe(BACKEND_RESERVE);
  });

  it("storage.docs-told: where the documents are held is told with the room made from the reserve that then holds, and what is kept follows what the backend took", async () => {
    const { spend, overage, told, holds, sample } = rig();
    spend.credit(100_000_000, "a");
    await overage.observe(sample(LIMIT));
    const extra = extraOf(100_000_000);
    expect(holds.told).toBe(extra + RESERVE);
    // Held as blobs the reserve is 500 MiB: the room a balance carries is told as its bytes and that reserve, so the backend's wall and the edge's still fall together.
    expect(await overage.tellDocs("blobs")).toBe(true);
    expect(told.at(-1)).toEqual([extra + STORAGE_RESERVE_BLOBS, undefined, "blobs"]);
    expect(holds.told).toBe(extra + STORAGE_RESERVE_BLOBS);
    expect(pastOf(holds.told, STORAGE_RESERVE_BLOBS)).toBe(extra);
    // The same sample at the backend's new reserve is not held at the total the balance carries, and a balance that changes keeps telling with it.
    await overage.observe({ used: LIMIT, backend: LIMIT, limit: LIMIT, reserve: STORAGE_RESERVE_BLOBS, told: holds.told });
    expect(holds.told).toBe(extra + STORAGE_RESERVE_BLOBS);
    expect(await overage.tellDocs("object")).toBe(true);
    expect(told.at(-1)).toEqual([extra + RESERVE, undefined, "object"]);
    expect(holds.told).toBe(extra + RESERVE);
  });

  it("storage.docs-told: a tell the backend did not take keeps what it held, and a test limit's reserve of nothing stays nothing", async () => {
    const answers: boolean[] = [];
    const failing = rig({ tells: answers });
    failing.spend.credit(100_000_000, "a");
    await failing.overage.observe(failing.sample(LIMIT));
    const was = failing.holds.told;
    answers.push(false);
    expect(await failing.overage.tellDocs("blobs")).toBe(false);
    expect(failing.holds.told).toBe(was);
    const limited = rig();
    limited.spend.credit(100_000_000, "a");
    await limited.overage.testLimit(10_000_000);
    await limited.overage.observe({ used: 1, backend: 1, limit: 10_000_000, reserve: 0, told: limited.holds.told });
    expect(await limited.overage.tellDocs("blobs")).toBe(true);
    expect(limited.told.at(-1)).toEqual([extraOf(100_000_000), undefined, "blobs"]);
  });

  it("has no way to delete: it holds no desk and exposes no delete", () => {
    const { overage } = rig();
    expect(Object.getOwnPropertyNames(Object.getPrototypeOf(overage)).filter((name) => /delete|remove|wipe|clear|empty/iu.test(name))).toEqual([]);
  });
});
