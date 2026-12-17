// The open edition's send limits on their own, without a backend: the windows a source and an address are counted in, what a refusal says to wait
// and that waiting it is enough, the backend-wide stop, and that no limit can be off.
import { describe, expect, it } from "vitest";
import { MAX_CODES_PER_DAY } from "./email-codes.ts";
import { ADDRESSES_HELD, OPEN_SEND_LIMITS, OpenSendCounts, type OpenSendLimits, SOURCES_HELD } from "./open-send-limits.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
// Midnight UTC, so the hour's and the day's windows start together here.
const T0 = Date.UTC(2026, 9, 17);
const PERSON = "person@example.com";
const FROM = "192.0.2.1";
const OWNER = "198.51.100.1";

/** A source of its own for each number: an address in a /64 no other number's is in. */
const elsewhere = (each: number): string => `2001:db8:${each.toString(16)}::1`;

/** Asks `count` codes for `email`, each a second after the last from `at` and from a source of its own, every one of which must go on. */
function asked(sends: OpenSendCounts, email: string, count: number, at: number): void {
  for (let each = 0; each < count; each++) {
    expect(sends.ask(elsewhere(each), email, at + each * 1000, false)).toBeUndefined();
  }
}

describe("the open send limits", () => {
  it("are whole numbers above zero, an address's day no lower than the database's own for it, and each hour within its day", () => {
    for (const value of Object.values(OPEN_SEND_LIMITS)) {
      expect(Number.isSafeInteger(value) && value > 0).toBe(true);
    }
    expect(OPEN_SEND_LIMITS.addressDay).toBeGreaterThanOrEqual(MAX_CODES_PER_DAY);
    expect(OPEN_SEND_LIMITS.sourceHour).toBeLessThanOrEqual(OPEN_SEND_LIMITS.sourceDay);
    expect(OPEN_SEND_LIMITS.addressHour).toBeLessThanOrEqual(OPEN_SEND_LIMITS.addressDay);
    expect(OPEN_SEND_LIMITS.overallHour).toBeLessThanOrEqual(OPEN_SEND_LIMITS.overallDay);
    expect(Object.isFrozen(OPEN_SEND_LIMITS)).toBe(true);
    expect(new OpenSendCounts().limits).toEqual(OPEN_SEND_LIMITS);
  });

  it("are the gate's own frozen copy, so changing the object it was given afterwards lifts none", () => {
    const given: { -readonly [Name in keyof OpenSendLimits]: number } = { ...OPEN_SEND_LIMITS, addressHour: 2 };
    const sends = new OpenSendCounts(given);
    given.addressHour = 1_000;
    given.overallHour = Number.POSITIVE_INFINITY;
    expect(sends.limits).toEqual({ ...OPEN_SEND_LIMITS, addressHour: 2 });
    expect(sends.limits).not.toBe(given);
    expect(Object.isFrozen(sends.limits)).toBe(true);
    asked(sends, PERSON, 2, T0);
    expect(sends.ask(FROM, PERSON, T0 + 5000, false)).toMatchObject({ limit: "address" });
    expect(sends.overall({ hour: OPEN_SEND_LIMITS.overallHour, day: 0 })).toMatchObject({ limit: "global" });
  });

  it("read each limit once, so one that reads otherwise later is held at the value checked", () => {
    let reads = 0;
    const shifting = {
      ...OPEN_SEND_LIMITS,
      get addressHour() {
        reads += 1;
        return reads === 1 ? 2 : Number.POSITIVE_INFINITY;
      },
    };
    const sends = new OpenSendCounts(shifting);
    expect(reads).toBe(1);
    expect(sends.limits.addressHour).toBe(2);
    asked(sends, PERSON, 2, T0);
    expect(sends.ask(FROM, PERSON, T0 + 5000, false)).toMatchObject({ limit: "address" });
  });

  it("refuse a limit that reads as off the one time it is read, whatever it reads afterwards", () => {
    let reads = 0;
    const shifting = {
      ...OPEN_SEND_LIMITS,
      get overallDay() {
        reads += 1;
        return reads === 1 ? Number.NaN : 500;
      },
    };
    expect(() => new OpenSendCounts(shifting)).toThrow(new RangeError("every send limit must be a whole number above zero: overallDay"));
    expect(reads).toBe(1);
  });

  it.each([
    ["Infinity", Number.POSITIVE_INFINITY],
    ["NaN", Number.NaN],
    ["zero", 0],
    ["a negative number", -1],
    ["a fraction", 2.5],
    ["a number past the safe integers", 2 ** 53],
  ])("can't be off: a gate is refused %s for any limit, naming it", (_, value) => {
    for (const name of Object.keys(OPEN_SEND_LIMITS)) {
      expect(() => new OpenSendCounts({ ...OPEN_SEND_LIMITS, [name]: value })).toThrow(
        new RangeError(`every send limit must be a whole number above zero: ${name}`),
      );
    }
  });

  it("can't be off by leaving a limit out", () => {
    const { overallDay: _, ...missing } = OPEN_SEND_LIMITS;
    expect(() => new OpenSendCounts(missing as OpenSendLimits)).toThrow("overallDay");
  });

  it("hold a source below an address's own hour and day, so one source alone never uses up the codes of an address", () => {
    expect(OPEN_SEND_LIMITS.sourceHour).toBeLessThan(OPEN_SEND_LIMITS.addressHour);
    expect(OPEN_SEND_LIMITS.sourceDay).toBeLessThan(OPEN_SEND_LIMITS.addressDay);
  });

  it("stop a flood at one address from any number of sources however long it keeps asking, in an hour and in a day", () => {
    const sends = new OpenSendCounts();
    let sent = 0;
    for (let each = 0; each < 1000; each++) {
      sent += sends.ask(elsewhere(each), PERSON, T0 + each, false) === undefined ? 1 : 0;
    }
    expect(sent).toBe(OPEN_SEND_LIMITS.addressHour);
    for (let hour = 1; hour < 24; hour++) {
      for (let each = 0; each < 100; each++) {
        sent += sends.ask(elsewhere(hour * 100 + each), PERSON, T0 + hour * HOUR + each, false) === undefined ? 1 : 0;
      }
    }
    expect(sent).toBe(OPEN_SEND_LIMITS.addressDay);
  });
});

describe("a source's hour and day", () => {
  it("refuse a source past its hour before its ask is counted against the address, saying the seconds to the clock hour's end", () => {
    const sends = new OpenSendCounts();
    const at = T0 + 20 * 60_000;
    for (let each = 0; each < OPEN_SEND_LIMITS.sourceHour; each++) {
      expect(sends.ask(FROM, `p${each}@example.com`, at + each, false)).toBeUndefined();
    }
    expect(sends.ask(FROM, PERSON, at + 60_000, false)).toEqual({ limit: "source", retryAfter: (HOUR - 21 * 60_000) / 1000 });
    // The address was not counted for the refused ask: its whole hour is still there for everyone else.
    asked(sends, PERSON, OPEN_SEND_LIMITS.addressHour, at + 120_000);
  });

  it("leave an address's owner a code whatever one other source sends it, however long that source keeps asking through the day", () => {
    const sends = new OpenSendCounts();
    let flooded = 0;
    for (let hour = 0; hour < 24; hour++) {
      for (let each = 0; each < 100; each++) {
        flooded += sends.ask(FROM, PERSON, T0 + hour * HOUR + each, false) === undefined ? 1 : 0;
      }
      expect(sends.ask(FROM, PERSON, T0 + hour * HOUR + 200, false)).toMatchObject({ limit: "source" });
    }
    expect(flooded).toBe(OPEN_SEND_LIMITS.sourceDay);
    expect(sends.ask(OWNER, PERSON, T0 + 23 * HOUR + 1_000, false)).toBeUndefined();
  });

  it("refuse past a source's day across the day's hours until midnight UTC, the day's wait told rather than the hour's", () => {
    const sends = new OpenSendCounts();
    let asks = 0;
    for (let hour = 0; asks < OPEN_SEND_LIMITS.sourceDay; hour++) {
      for (let each = 0; each < OPEN_SEND_LIMITS.sourceHour && asks < OPEN_SEND_LIMITS.sourceDay; each++) {
        expect(sends.ask(FROM, `p${asks}@example.com`, T0 + hour * HOUR + each, false)).toBeUndefined();
        asks += 1;
      }
    }
    const at = T0 + 15 * HOUR;
    expect(sends.ask(FROM, PERSON, at, false)).toEqual({ limit: "source", retryAfter: (DAY - 15 * HOUR) / 1000 });
    expect(sends.ask(FROM, PERSON, T0 + DAY - 1, false)).toMatchObject({ limit: "source" });
    expect(sends.ask(FROM, PERSON, T0 + DAY, false)).toBeUndefined();
  });

  it("count every address of one /64 as one source, and each IPv4 address on its own", () => {
    const sends = new OpenSendCounts({ ...OPEN_SEND_LIMITS, sourceHour: 2 });
    expect(sends.ask("2001:db8:5:6::1", "a@example.com", T0, false)).toBeUndefined();
    expect(sends.ask("2001:db8:5:6:ffff::2", "b@example.com", T0 + 1, false)).toBeUndefined();
    expect(sends.ask("2001:db8:5:6::3", "c@example.com", T0 + 2, false)).toMatchObject({ limit: "source" });
    expect(sends.ask("2001:db8:5:7::1", "c@example.com", T0 + 3, false)).toBeUndefined();
    expect(sends.ask("192.0.2.10", "d@example.com", T0 + 4, false)).toBeUndefined();
    expect(sends.ask("192.0.2.10", "e@example.com", T0 + 5, false)).toBeUndefined();
    expect(sends.ask("192.0.2.11", "f@example.com", T0 + 6, false)).toBeUndefined();
  });

  it("count no ask that went no further, so a source asking for an address past its limit keeps its own hour", () => {
    const sends = new OpenSendCounts();
    asked(sends, PERSON, OPEN_SEND_LIMITS.addressHour, T0);
    for (let each = 0; each < 50; each++) {
      expect(sends.ask(FROM, PERSON, T0 + 10_000 + each, false)).toMatchObject({ limit: "address" });
    }
    for (let each = 0; each < OPEN_SEND_LIMITS.sourceHour; each++) {
      expect(sends.ask(FROM, `p${each}@example.com`, T0 + 20_000 + each, false)).toBeUndefined();
    }
  });
});

describe("an address's hour", () => {
  it("takes its limit, then refuses until the clock hour ends, saying the seconds to it, while other addresses go on", () => {
    const sends = new OpenSendCounts();
    const at = T0 + 20 * 60_000;
    asked(sends, PERSON, OPEN_SEND_LIMITS.addressHour, at);
    const refusedAt = at + 60_000;
    expect(sends.ask(FROM, PERSON, refusedAt, false)).toEqual({ limit: "address", retryAfter: (HOUR - 21 * 60_000) / 1000 });
    expect(sends.ask(FROM, "other@example.com", refusedAt, false)).toBeUndefined();
  });

  it("starts afresh on the hour, and not a millisecond sooner", () => {
    const sends = new OpenSendCounts();
    asked(sends, PERSON, OPEN_SEND_LIMITS.addressHour, T0 + 50 * 60_000);
    expect(sends.ask(FROM, PERSON, T0 + HOUR - 1, false)).toEqual({ limit: "address", retryAfter: 1 });
    expect(sends.ask(FROM, PERSON, T0 + HOUR, false)).toBeUndefined();
  });

  it("is let in once the wait it was told has passed", () => {
    const sends = new OpenSendCounts();
    asked(sends, PERSON, OPEN_SEND_LIMITS.addressHour, T0 + 7 * 60_000 + 300);
    const at = T0 + 30 * 60_000 + 456;
    const wait = sends.ask(FROM, PERSON, at, false)?.retryAfter ?? 0;
    expect(wait).toBeGreaterThan(0);
    expect(sends.ask(FROM, PERSON, at + wait * 1000, false)).toBeUndefined();
  });

  it("counts an address once whatever source asks for it, and an ask with no source toward no source's limit", () => {
    const sends = new OpenSendCounts();
    for (let each = 0; each < OPEN_SEND_LIMITS.addressHour; each++) {
      expect(sends.ask(`192.0.2.${each + 10}`, PERSON, T0 + each, false)).toBeUndefined();
    }
    expect(sends.ask(undefined, PERSON, T0 + 10, false)).toMatchObject({ limit: "address" });
    for (let each = 0; each < 3 * OPEN_SEND_LIMITS.sourceDay; each++) {
      expect(sends.ask(undefined, `p${each}@example.com`, T0 + 20, false)).toBeUndefined();
    }
  });

  it("counts addresses as they are written, with nothing folded", () => {
    const sends = new OpenSendCounts({ ...OPEN_SEND_LIMITS, addressHour: 1 });
    expect(sends.ask(FROM, "person+a@example.com", T0, false)).toBeUndefined();
    expect(sends.ask(FROM, "person+b@example.com", T0, false)).toBeUndefined();
    expect(sends.ask(FROM, "person+a@example.com", T0, false)).toMatchObject({ limit: "address" });
  });
});

describe("an address's day", () => {
  it("refuses past its limit across the day's hours until midnight UTC, saying the seconds to it, the longer of the two waits", () => {
    const sends = new OpenSendCounts();
    let hour = 0;
    for (let left = OPEN_SEND_LIMITS.addressDay; left > 0; left -= OPEN_SEND_LIMITS.addressHour) {
      asked(sends, PERSON, Math.min(left, OPEN_SEND_LIMITS.addressHour), T0 + hour * HOUR);
      hour += 1;
    }
    const at = T0 + 15 * HOUR;
    expect(sends.ask(FROM, PERSON, at, false)).toEqual({ limit: "address", retryAfter: (DAY - 15 * HOUR) / 1000 });
    expect(sends.ask(FROM, PERSON, T0 + DAY - 1, false)).toMatchObject({ limit: "address" });
    expect(sends.ask(FROM, PERSON, T0 + DAY, false)).toBeUndefined();
  });

  it("tells the day's wait, not the hour's, when the hour is used up too", () => {
    const sends = new OpenSendCounts({ ...OPEN_SEND_LIMITS, addressHour: 2, addressDay: 2 });
    asked(sends, PERSON, 2, T0 + 10 * HOUR);
    expect(sends.ask(FROM, PERSON, T0 + 10 * HOUR + 30 * 60_000, false)).toEqual({ limit: "address", retryAfter: (DAY - 10.5 * HOUR) / 1000 });
  });
});

describe("the counts", () => {
  it("take back an ask whose email went nowhere, from the hour and the day, and never below none", () => {
    const sends = new OpenSendCounts({ ...OPEN_SEND_LIMITS, addressHour: 2, addressDay: 3 });
    asked(sends, PERSON, 2, T0);
    sends.refused(PERSON, T0 + 5000);
    expect(sends.ask(FROM, PERSON, T0 + 6000, false)).toBeUndefined();
    expect(sends.ask(FROM, PERSON, T0 + 7000, false)).toMatchObject({ limit: "address" });
    sends.refused("never-asked@example.com", T0 + 8000);
    sends.refused("never-asked@example.com", T0 + 8000);
    asked(sends, "never-asked@example.com", 2, T0 + 9000);
    expect(sends.ask(FROM, "never-asked@example.com", T0 + 20_000, false)).toMatchObject({ limit: "address" });
  });

  it("take nothing from the next window for an ask taken back after its own window ended", () => {
    const sends = new OpenSendCounts({ ...OPEN_SEND_LIMITS, addressHour: 1 });
    asked(sends, PERSON, 1, T0 + HOUR - 1);
    sends.refused(PERSON, T0 + HOUR);
    expect(sends.ask(FROM, PERSON, T0 + HOUR + 1, false)).toBeUndefined();
    expect(sends.ask(FROM, PERSON, T0 + HOUR + 2, false)).toMatchObject({ limit: "address" });
  });

  it("stop no source at the review address, whatever it sent: the address's own pause, in the database, is what holds", () => {
    const sends = new OpenSendCounts();
    for (let each = 0; each < 50; each++) {
      sends.reviewWrong(FROM, T0 + each);
    }
    expect(sends.reviewStopped(FROM, T0 + 100)).toBeUndefined();
    expect(sends.reviewStopped(undefined, T0 + 100)).toBeUndefined();
  });

  it("neither limit nor count the review address", () => {
    const sends = new OpenSendCounts({ ...OPEN_SEND_LIMITS, addressHour: 1, addressDay: 1 });
    for (let each = 0; each < 50; each++) {
      expect(sends.ask(FROM, PERSON, T0 + each, true)).toBeUndefined();
    }
    expect(sends.ask(FROM, PERSON, T0 + 100, false)).toBeUndefined();
    expect(sends.ask(FROM, PERSON, T0 + 101, false)).toMatchObject({ limit: "address" });
  });

  it("forget nothing early when the clock steps back, and keep counting in the window they had reached", () => {
    const sends = new OpenSendCounts();
    asked(sends, PERSON, OPEN_SEND_LIMITS.addressHour, T0 + 2 * HOUR);
    expect(sends.ask(FROM, PERSON, T0 + HOUR + 30 * 60_000, false)).toEqual({ limit: "address", retryAfter: 90 * 60 });
    expect(sends.ask(FROM, PERSON, T0 + 3 * HOUR, false)).toBeUndefined();
  });

  it("are each gate's own, so two backends never share them", () => {
    const [one, other] = [new OpenSendCounts(), new OpenSendCounts()];
    asked(one, PERSON, OPEN_SEND_LIMITS.addressHour, T0);
    expect(one.ask(FROM, PERSON, T0 + 10_000, false)).toMatchObject({ limit: "address" });
    expect(other.ask(FROM, PERSON, T0 + 10_000, false)).toBeUndefined();
  });
});

describe("what the counts hold", () => {
  it(`hold at most ${SOURCES_HELD} sources and ${ADDRESSES_HELD} addresses a window, dropping the one counted first, which refuses nobody`, () => {
    const sends = new OpenSendCounts();
    asked(sends, PERSON, OPEN_SEND_LIMITS.addressHour - 1, T0);
    // A flood of new addresses, each from a source of its own past those PERSON's asks came from.
    const flood = Math.max(SOURCES_HELD, ADDRESSES_HELD);
    for (let each = 0; each < flood; each++) {
      expect(sends.ask(elsewhere(OPEN_SEND_LIMITS.addressHour + each), `flood${each}@example.com`, T0 + 10_000, false)).toBeUndefined();
    }
    expect(sends.held(T0 + 10_000)).toEqual({ sources: { hour: SOURCES_HELD, day: SOURCES_HELD }, addresses: { hour: ADDRESSES_HELD, day: ADDRESSES_HELD } });
    // PERSON was counted first, so dropped: a whole hour's asks again, from the sources it used before, which were dropped too.
    asked(sends, PERSON, OPEN_SEND_LIMITS.addressHour, T0 + 20_000);
    expect(sends.ask(FROM, PERSON, T0 + 30_000, false)).toMatchObject({ limit: "address" });
    // The last of the flood is held: its one ask counted, four more go on, then its hour is full.
    const last = `flood${flood - 1}@example.com`;
    for (let each = 1; each < OPEN_SEND_LIMITS.addressHour; each++) {
      expect(sends.ask(elsewhere(60_000 + each), last, T0 + 40_000, false)).toBeUndefined();
    }
    expect(sends.ask(elsewhere(60_000), last, T0 + 40_000, false)).toMatchObject({ limit: "address" });
    expect(sends.held(T0 + 40_000).addresses.hour).toBe(ADDRESSES_HELD);
    // The next hour starts its window empty; the day's stays full.
    expect(sends.held(T0 + HOUR)).toEqual({ sources: { hour: 0, day: SOURCES_HELD }, addresses: { hour: 0, day: ADDRESSES_HELD } });
  });

  it("drop a source counted first as they drop an address: its hour's asks are its own again", () => {
    const sends = new OpenSendCounts();
    for (let each = 0; each < OPEN_SEND_LIMITS.sourceHour; each++) {
      expect(sends.ask(FROM, `first${each}@example.com`, T0, false)).toBeUndefined();
    }
    expect(sends.ask(FROM, "one-more@example.com", T0, false)).toMatchObject({ limit: "source" });
    for (let each = 0; each < SOURCES_HELD; each++) {
      sends.ask(elsewhere(each), `other${each}@example.com`, T0 + 1, false);
    }
    expect(sends.ask(FROM, "one-more@example.com", T0 + 2, false)).toBeUndefined();
  });
});

describe("the backend as a whole", () => {
  it("goes on below both limits, from the database's count of codes sent", () => {
    const sends = new OpenSendCounts();
    expect(sends.overall({ hour: 0, day: 0 })).toBeUndefined();
    expect(sends.overall({ hour: OPEN_SEND_LIMITS.overallHour - 1, day: OPEN_SEND_LIMITS.overallDay - 1 })).toBeUndefined();
  });

  it("stops at the hour's limit and at the day's, the day's longer wait first where both are reached", () => {
    const sends = new OpenSendCounts();
    const { overallHour, overallDay } = OPEN_SEND_LIMITS;
    expect(sends.overall({ hour: overallHour, day: overallHour })).toEqual({ limit: "global", retryAfter: 600 });
    expect(sends.overall({ hour: 0, day: overallDay })).toEqual({ limit: "global", retryAfter: 3_600 });
    expect(sends.overall({ hour: overallHour + 1, day: overallDay + 1 })).toEqual({ limit: "global", retryAfter: 3_600 });
  });
});
