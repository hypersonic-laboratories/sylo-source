// The parts of the bench's dev routes that need no object (`dev-bench.ts`): what the clock route reads, the shift it makes, and the ring of what memory
// returned, which keeps note ids alone.
import { describe, expect, it } from "vitest";
import { clockOffsetMs, RECALL_RING_KEY, RECALL_RING_TURNS, RecallRing, readClockAsk } from "./dev-bench.ts";

describe("the dev clock", () => {
  it("reads a day or null alone", () => {
    expect(readClockAsk('{"day":"2023-05-20"}')).toEqual({ day: "2023-05-20" });
    expect(readClockAsk('{"day":null}')).toEqual({ day: null });
    for (const body of ["", "{}", '{"day":"2023-5-20"}', '{"day":"2023-02-30"}', '{"day":20230520}', '{"day":"2023-05-20","at":1}']) {
      expect(readClockAsk(body), body).toBe("malformed");
    }
  });

  // Breaks if the shift moves the time of day, or is not whole days from the real day to the one asked.
  it("shifts the real time by whole days, so today is the day asked and the hour stays", () => {
    const real = Date.UTC(2026, 10, 29, 15, 42, 7);
    const shifted = real + clockOffsetMs("2023-05-20", real);
    expect(new Date(shifted).toISOString()).toBe("2023-05-20T15:42:07.000Z");
    expect(clockOffsetMs("2026-11-29", real)).toBe(0);
  });

  // Breaks if the shift counts whole UTC days: the prompt's day is the person's local one, so west of UTC in the evening, and east of it just past
  // midnight, a UTC day would make today a day before or after the one asked.
  it("makes today the day asked in the account's own zone, west of UTC in the evening and east of it just past midnight", () => {
    // 20:30 on 29 November in New York is 01:30 on the 30th in UTC.
    const evening = Date.UTC(2026, 10, 30, 1, 30);
    expect(new Date(evening + clockOffsetMs("2023-05-30", evening, "America/New_York")).toISOString()).toBe("2023-05-31T01:30:00.000Z");
    // 00:20 on 30 November in Tokyo is 15:20 on the 29th in UTC.
    const midnight = Date.UTC(2026, 10, 29, 15, 20);
    expect(new Date(midnight + clockOffsetMs("2023-05-30", midnight, "Asia/Tokyo")).toISOString()).toBe("2023-05-29T15:20:00.000Z");
    // A spring-forward day (New York, 12 March 2023) has no whole-day shift at 23:30 standard time, the evening's last hour: it lands a day late, the 13th.
    const late = Date.UTC(2026, 10, 30, 4, 30);
    expect(new Date(late + clockOffsetMs("2023-03-12", late, "America/New_York")).toISOString()).toBe("2023-03-13T04:30:00.000Z");
    // No zone is UTC's.
    expect(new Date(evening + clockOffsetMs("2023-05-30", evening, undefined)).toISOString()).toBe("2023-05-30T01:30:00.000Z");
  });
});

describe("what memory returned", () => {
  // Breaks if the ring keeps anything but numbers, keeps more than its turns, or loses a turn's own order.
  it("keeps the last turns' note ids alone, in their order, the oldest going first", () => {
    const ring = new RecallRing();
    ring.recalled("t-1", [7, 3], 1000);
    ring.searched("t-1", [3, 9]);
    ring.searched("t-1", [11]);
    ring.ended("t-1");
    expect(ring.turns()).toEqual([{ at: new Date(1000).toISOString(), recalled: [7, 3], searched: [3, 9, 11] }]);
    for (let turn = 2; turn <= RECALL_RING_TURNS + 5; turn += 1) {
      ring.recalled(`t-${turn}`, [turn], turn * 1000);
      ring.ended(`t-${turn}`);
    }
    expect(ring.turns()).toHaveLength(RECALL_RING_TURNS);
    expect(ring.turns()[0]?.recalled).toEqual([6]);
    // A turn that recalled nothing and searched nothing is a turn all the same.
    ring.searched("t-quiet", []);
    ring.ended("t-quiet");
    expect(ring.turns().at(-1)).toMatchObject({ recalled: [], searched: [] });
  });

  // Breaks if a Sylo that slept (an idle one does after some seconds) loses what its earlier turns returned: a question asked of it is then no record.
  it("starts from the turns its Sylo kept, and takes what is not theirs as none", () => {
    const kept = new Map<string, unknown>();
    const keep = { get: (key: string): unknown => kept.get(key), put: (key: string, value: unknown): void => void kept.set(key, structuredClone(value)) };
    const before = new RecallRing(keep);
    before.recalled("t-1", [7, 3], 1000);
    before.ended("t-1");
    const after = new RecallRing(keep);
    expect(after.turns()).toEqual([{ at: new Date(1000).toISOString(), recalled: [7, 3], searched: [] }]);
    after.searched("t-2", [5], 2000);
    after.ended("t-2");
    expect(new RecallRing(keep).turns().map((turn) => [turn.recalled, turn.searched])).toEqual([
      [[7, 3], []],
      [[], [5]],
    ]);
    // A turn still going is not kept: it never ended.
    after.recalled("t-3", [1]);
    expect(new RecallRing(keep).turns()).toHaveLength(2);
    for (const bad of ["no", [{ at: "x", recalled: ["words"], searched: [] }], [{ at: 5 }], [null]]) {
      kept.clear();
      kept.set(RECALL_RING_KEY, bad);
      expect(new RecallRing(keep).turns(), JSON.stringify(bad)).toEqual([]);
    }
  });
});
