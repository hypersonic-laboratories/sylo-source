// What the Journal pass reads before it may spend: a day with no room for a call is not read, a period that made nothing waits in storage (so a reset does
// not start the reads again), and the voice re-read is handed out once a local night. Each fails when its guard is put back to what it was.
import { afterEach, describe, expect, it, vi } from "vitest";
import { JournalItemsDesk } from "./journal-items-desk.ts";
import { RecordReader } from "./journal-items-record.ts";
import { type Asked, afterClose, DAY, HOUR, item, MIN, owed, said, summaryAnswer, withRig } from "./journal-items-rig.ts";
import { Rollup } from "./journal-items-rollup.ts";

vi.mock("./turn-host.ts", () => ({ turnModel: () => undefined, labelModel: () => undefined }));

const silent = (call: Asked) => (call.kind === "day" ? undefined : summaryAnswer);
const dayOfClock = (at: number): string => new Date(at).toISOString().slice(0, 10);

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a day is refused before it is read", () => {
  it("opens no record of a day when today's room for a call is spent", async () => {
    await withRig("spend-room", silent, async (rig) => {
      await said(rig, "plan the trip");
      rig.clock.at = afterClose(DAY);
      rig.kv.put("journal.items.day", { day: dayOfClock(rig.clock.at), itemCalls: 0, itemUsd: 0, rollCalls: 24, rollUsd: 0, tries: {} });
      const reads = vi.spyOn(RecordReader.prototype, "dayRecord");
      for (let n = 0; n < 4; n += 1) {
        await rig.desk.alarm();
        rig.clock.at += 11 * MIN;
      }
      expect(reads).not.toHaveBeenCalled();
      expect(rig.asked).toEqual([]);
    });
  });
});

describe("a period that made nothing waits in storage", () => {
  it("is not made again by a desk that met the object after a reset, until its wait is over", async () => {
    await withRig("spend-reset", silent, async (rig) => {
      await said(rig, "plan the trip");
      rig.clock.at = afterClose(DAY);
      // The pass is due when it asked to be woken, not at every alarm: three tries a day take six alarms of this spacing.
      for (let n = 0; n < 6; n += 1) {
        await rig.desk.alarm();
        rig.clock.at += 11 * MIN;
      }
      expect(rig.kv.get("journal.items.backoff")).toMatchObject({ [`day:${DAY}`]: { fails: 1 } });
      const makes = vi.spyOn(Rollup.prototype, "make");
      const met = new JournalItemsDesk(rig.host);
      await met.alarm();
      expect(makes.mock.calls.filter(([ref]) => ref.kind === "day" && ref.key === DAY)).toEqual([]);
      // the gate it took says the next pass is at the next day's close, past the wait
      rig.clock.at += 26 * HOUR;
      await met.alarm();
      expect(makes.mock.calls.filter(([ref]) => ref.kind === "day" && ref.key === DAY).length).toBeGreaterThan(0);
    });
  });
});

describe("a fresh instance takes the gate its predecessor left", () => {
  it("makes nothing at its first alarm or when keys come while nothing is due, and a pass when the wake it was left comes", async () => {
    await withRig("spend-gate", silent, async (rig) => {
      await said(rig, "plan the trip");
      rig.clock.at = afterClose(DAY);
      await rig.desk.alarm();
      const makes = vi.spyOn(Rollup.prototype, "make");
      const met = new JournalItemsDesk(rig.host);
      rig.clock.at += MIN;
      met.keysCame();
      await owed();
      await rig.settled();
      await met.alarm();
      expect(makes).not.toHaveBeenCalled();
      // The wake the first desk left in storage: the new desk's pass comes when it does.
      const left = (rig.kv.get("journal.items.gate") as { readonly dueAt?: number } | undefined)?.dueAt;
      expect(left).toBeGreaterThan(rig.clock.at);
      rig.clock.at = left ?? rig.clock.at;
      await met.alarm();
      expect(makes).toHaveBeenCalled();
    });
  });
});

describe("the voice re-read is given out once a local night", () => {
  it("hands out thirty periods tonight at most, however many passes, and more on the next night", { timeout: 60_000 }, async () => {
    const answer = (call: Asked) =>
      call.kind === "day"
        ? JSON.stringify({ items: [item("Errand", { turns: [1] })], summary: { headline: "A day", bullets: ["A day"], still_open: [] } })
        : summaryAnswer;
    await withRig("spend-night", answer, async (rig) => {
      for (let n = 0; n < 60; n += 1) {
        rig.clock.at = Date.UTC(2026, 8, 1 + n, 10, 0);
        await said(rig, `errand ${n}`);
      }
      // the room is 24 calls a local day: four nights make the days
      for (const day of ["2026-11-01", "2026-11-02", "2026-11-03", "2026-11-04"]) {
        rig.clock.at = afterClose(day);
        await rig.desk.alarm();
      }
      expect((await rig.items.counts("0000-01-01", "2026-10-31")).length).toBeGreaterThan(30);
      // every day written so far was written under a voice the next version replaces: none is stamped with the current one
      rig.kv.put("journal.items.voice.stamps", { v: 0, keys: [] });
      const given = (): string[] => (rig.kv.get("journal.items.voice.night") as { given: string[] } | undefined)?.given ?? [];
      rig.clock.at = afterClose("2026-11-20");
      for (let n = 0; n < 5; n += 1) {
        await rig.desk.alarm();
        rig.clock.at += HOUR;
      }
      const tonight = given();
      expect(tonight.length).toBeGreaterThan(0);
      expect(tonight.length).toBeLessThanOrEqual(30);
      rig.clock.at = afterClose("2026-11-21");
      await rig.desk.alarm();
      expect(given().filter((id) => !tonight.includes(id)).length).toBeGreaterThan(0);
      expect(given().length).toBeLessThanOrEqual(30);
    });
  });
});
