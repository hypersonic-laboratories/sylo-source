import { STICKERS } from "@sylo/protocol/client/stickers";
import { describe, expect, it } from "vitest";

import {
  burstsToday,
  endBurst,
  heroOf,
  isDemoted,
  isExempt,
  isLate,
  NO_PACING,
  PACING,
  type PacingRecord,
  parsePacing,
  startOfDay,
  startOfNextDay,
  startsAt,
} from "./pacing";

const NOON = new Date(2027, 2, 10, 12, 0, 0).getTime();
const MIN = 60_000;
const record = (over: Partial<PacingRecord> = {}): PacingRecord => ({ ...NO_PACING, ...over });

describe("the tuning table", () => {
  it("is the design's numbers", () => {
    expect(PACING.cooldownMs).toBe(90_000);
    expect(PACING.dailyBursts).toBe(4);
    expect(PACING.helloWindowMs).toBe(10 * MIN);
  });

  it("names only stickers still awarded, and every pack of them once in the hero order", () => {
    const ids = new Set(STICKERS.map((each) => each.id));
    expect(PACING.demoted.filter((id) => !ids.has(id))).toEqual([]);
    expect([...PACING.heroOrder].sort()).toEqual([...new Set(STICKERS.map((each) => each.pack))].sort());
  });

  it("demotes only the first note: every other sticker still awarded may call a burst", () => {
    expect(STICKERS.filter((each) => isDemoted(each.id)).map((each) => each.id)).toEqual(["mem-noted"]);
  });
});

describe("the hero of a burst", () => {
  const at = (id: string, when = 1) => ({ id, at: when });

  it("is the first pack in the order: hello, connections, everyday, memory", () => {
    const order = ["hello-kept-words", "link-mac", "day-done", "mem-page-one"];
    for (let i = 0; i < order.length; i++) {
      expect(heroOf(order.slice(i).map((id) => at(id)))?.id).toBe(order[i]);
    }
  });

  it("is never a retired sticker over one still awarded, however early it was earned (its pack is out of the order)", () => {
    expect(heroOf([at("beat-week", 1), at("tog-steered", 1), at("mem-page-one", 9)])?.id).toBe("mem-page-one");
    expect(heroOf([at("from-the-future", 1), at("mem-page-one", 9)])?.id).toBe("mem-page-one");
  });

  it("is the one earned first among the same pack, and none for none", () => {
    expect(heroOf([at("day-sent", 3), at("day-done", 2), at("day-routine", 5)])?.id).toBe("day-done");
    expect(heroOf([])).toBeUndefined();
  });
});

describe("when a burst may start", () => {
  it("is at once after a long quiet", () => {
    expect(startsAt(NO_PACING, { now: NOON, exempt: false })).toBe(NOON);
    expect(startsAt(record({ lastEndAt: NOON - 5 * MIN, day: "2027-03-10" }), { now: NOON, exempt: false })).toBe(NOON);
  });

  it("is 90 s after the last card went", () => {
    expect(startsAt(record({ lastEndAt: NOON - 20_000 }), { now: NOON, exempt: false })).toBe(NOON + 70_000);
  });

  it("is at once for an exempt burst, whatever the cooldown and the cap", () => {
    const full = record({ lastEndAt: NOON, day: "2027-03-10", bursts: PACING.dailyBursts });
    expect(startsAt(full, { now: NOON + 1, exempt: true })).toBe(NOON + 1);
  });

  it("is the next day's start once the day's bursts are played", () => {
    const full = record({ lastEndAt: NOON - 10 * MIN, day: "2027-03-10", bursts: PACING.dailyBursts });
    expect(startsAt(full, { now: NOON, exempt: false })).toBe(new Date(2027, 2, 11, 0, 0, 0).getTime());
    const three = record({ lastEndAt: NOON - 10 * MIN, day: "2027-03-10", bursts: PACING.dailyBursts - 1 });
    expect(startsAt(three, { now: NOON, exempt: false })).toBe(NOON);
  });

  it("counts yesterday's bursts for nothing", () => {
    const old = record({ lastEndAt: NOON - 20 * 60 * MIN, day: "2027-03-09", bursts: 9 });
    expect(burstsToday(old, NOON)).toBe(0);
    expect(startsAt(old, { now: NOON, exempt: false })).toBe(NOON);
  });

  it("never holds a burst longer than the cooldown when the clock was set back", () => {
    expect(startsAt(record({ lastEndAt: NOON + 60 * MIN }), { now: NOON, exempt: false })).toBe(NOON + PACING.cooldownMs);
  });
});

describe("what a card gone leaves", () => {
  it("is the time, and the day's count one higher", () => {
    const one = endBurst(NO_PACING, { now: NOON, exempt: false });
    expect(one).toEqual({ lastEndAt: NOON, day: "2027-03-10", bursts: 1, onboardedAt: 0 });
    expect(endBurst(one, { now: NOON + 5 * MIN, exempt: false })).toMatchObject({ bursts: 2, lastEndAt: NOON + 5 * MIN });
  });

  it("starts a new day's count at one, and doesn't count an exempt burst", () => {
    const old = record({ lastEndAt: NOON, day: "2027-03-10", bursts: 3 });
    expect(endBurst(old, { now: startOfNextDay(NOON) + MIN, exempt: false })).toMatchObject({ day: "2027-03-11", bursts: 1 });
    expect(endBurst(old, { now: NOON + MIN, exempt: true })).toMatchObject({ day: "2027-03-10", bursts: 3, lastEndAt: NOON + MIN });
  });
});

describe("what is exempt", () => {
  const none = { onboarding: false, introduces: false, hello: false };

  it("is onboarding, and the card that introduces the book", () => {
    expect(isExempt({ ...none, onboarding: true }, NO_PACING, NOON)).toBe(true);
    expect(isExempt({ ...none, introduces: true }, NO_PACING, NOON)).toBe(true);
    expect(isExempt(none, NO_PACING, NOON)).toBe(false);
  });

  it("is a Hello burst for ten minutes after onboarding ended here, and only then", () => {
    const done = record({ onboardedAt: NOON });
    const hello = { ...none, hello: true };
    expect(isExempt(hello, done, NOON + 9 * MIN)).toBe(true);
    expect(isExempt(hello, done, NOON + 10 * MIN)).toBe(false);
    expect(isExempt(none, done, NOON + MIN)).toBe(false);
    expect(isExempt(hello, NO_PACING, NOON)).toBe(false);
    // a clock set back before onboarding ended is no window
    expect(isExempt(hello, done, NOON - MIN)).toBe(false);
  });
});

describe("a late burst", () => {
  it("is one with a sticker earned on an earlier local day", () => {
    expect(isLate([{ id: "a", at: startOfDay(NOON) - 1 }], NOON)).toBe(true);
    expect(isLate([{ id: "a", at: startOfDay(NOON) }], NOON)).toBe(false);
    expect(isLate([], NOON)).toBe(false);
  });
});

describe("the record on the device", () => {
  it("round-trips", () => {
    const kept = record({ lastEndAt: NOON, day: "2027-03-10", bursts: 2, onboardedAt: NOON - MIN });
    expect(parsePacing(JSON.stringify(kept))).toEqual(kept);
  });

  it("is empty where nothing was kept, or what was kept doesn't read", () => {
    expect(parsePacing(null)).toEqual(NO_PACING);
    expect(parsePacing("")).toEqual(NO_PACING);
    expect(parsePacing("{")).toEqual(NO_PACING);
    expect(parsePacing(JSON.stringify({ lastEndAt: "soon", day: 5, bursts: -1, onboardedAt: null }))).toEqual(NO_PACING);
  });

  it("holds times and a count only", () => {
    expect(Object.keys(parsePacing(JSON.stringify({ lastEndAt: 1, day: "2027-03-10", bursts: 1, onboardedAt: 0, ids: ["link-mac"] }))).sort()).toEqual([
      "bursts",
      "day",
      "lastEndAt",
      "onboardedAt",
    ]);
  });
});
