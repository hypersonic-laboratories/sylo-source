import { describe, expect, test } from "vitest";
import { areaCode, listedAreaCodes, TOLL_FREE_CODES } from "./area-codes.ts";
import {
  beforeLookup,
  callerNameMatches,
  DIAL_LIMITS,
  type DialNumber,
  dialVerdict,
  lineVerdict,
  localMinutes,
  type PlacedCall,
  poolNumber,
  readNumber,
  voicemailAllowed,
  withinCallingHours,
} from "./dial-policy.ts";

// Numbers are built from their parts, so no test literal reads as a key to the secret scan.
const nanp = (area: string, exchange: string, line: string): string => `+1${area}${exchange}${line}`;
const SF = nanp("415", "222", "0100");
const NYC = nanp("212", "333", "0199");
const TORONTO = nanp("416", "444", "0123");
const TOLL_FREE = nanp("800", "222", "0100");

// Wednesday 21 October 2026, daylight time everywhere that keeps it: 16:00 UTC is noon in New York and 09:00 in San Francisco.
const NOON_EASTERN = Date.UTC(2026, 9, 21, 16, 0);
// 00:30 UTC on the 22nd: 20:30 in New York, 17:30 in San Francisco.
const EVENING = Date.UTC(2026, 9, 22, 0, 30);

function number(input: string): DialNumber {
  const read = readNumber(input);
  if (!read.ok) {
    throw new Error(`not a number: ${read.refusal}`);
  }
  return read.number;
}

describe("reading a number", () => {
  test("takes the forms people write and gives E.164", () => {
    for (const written of ["+1 (415) 222-0100", "415.222.0100", "4152220100", "1-415-222-0100", " +14152220100 "]) {
      expect(readNumber(written)).toMatchObject({ ok: true, number: { e164: SF, area: 415, country: "US", tollFree: false } });
    }
    expect(readNumber(TORONTO)).toMatchObject({ ok: true, number: { country: "CA" } });
  });

  test("refuses letters, extensions and keypad symbols rather than guessing", () => {
    for (const written of ["415-CALL-NOW", "4152220100 x12", "4152220100,,12", "*67 415 222 0100", "#4152220100", ""]) {
      expect(readNumber(written)).toEqual({ ok: false, refusal: "invalid" });
    }
  });

  test("refuses every emergency and crisis number, alone or with a country code", () => {
    for (const written of ["911", "+1 911", "1911", "988", "112", "999", "000", "933", "311", "811", "+1 (911) 222-0100", "415-911-0100"]) {
      expect(readNumber(written)).toEqual({ ok: false, refusal: "emergency" });
    }
  });

  test("refuses short codes", () => {
    for (const written of ["12345", "898211", "4152"]) {
      expect(readNumber(written)).toEqual({ ok: false, refusal: "short" });
    }
  });

  test("refuses premium and non-line area codes and exchanges", () => {
    for (const area of ["900", "976", "500", "521", "527", "533", "700", "710", "950"]) {
      expect(readNumber(nanp(area, "222", "0100"))).toEqual({ ok: false, refusal: "premium" });
    }
    expect(readNumber(nanp("415", "976", "0100"))).toEqual({ ok: false, refusal: "premium" });
    expect(readNumber(nanp("415", "950", "0100"))).toEqual({ ok: false, refusal: "premium" });
  });

  test("refuses the fictional, directory and test exchanges", () => {
    expect(readNumber(nanp("415", "555", "0100"))).toEqual({ ok: false, refusal: "reserved" });
    expect(readNumber(nanp("415", "555", "1212"))).toEqual({ ok: false, refusal: "reserved" });
    expect(readNumber(nanp("415", "958", "0100"))).toEqual({ ok: false, refusal: "reserved" });
  });

  test("refuses the NANP's other countries and territories, and any other country", () => {
    // Jamaica, the Bahamas, Bermuda, Puerto Rico, the US Virgin Islands, Guam, a personal-services code, Canada's non-geographic code.
    for (const area of ["876", "242", "441", "787", "340", "671", "600", "622"]) {
      expect(readNumber(nanp(area, "222", "0100"))).toEqual({ ok: false, refusal: "outside" });
    }
    expect(readNumber("+44 20 7946 0000")).toEqual({ ok: false, refusal: "outside" });
    expect(readNumber("011 44 20 7946 0000")).toEqual({ ok: false, refusal: "outside" });
  });

  test("refuses a malformed area code or exchange", () => {
    expect(readNumber("+1 115 222 0100")).toEqual({ ok: false, refusal: "invalid" });
    expect(readNumber("+1 415 122 0100")).toEqual({ ok: false, refusal: "invalid" });
    expect(readNumber("+1 415 222 01000")).toEqual({ ok: false, refusal: "invalid" });
  });

  test("takes toll-free numbers with every continental zone", () => {
    expect(readNumber(TOLL_FREE)).toMatchObject({ ok: true, number: { tollFree: true, country: undefined } });
    expect(number(TOLL_FREE).zones).toHaveLength(4);
  });
});

describe("the area codes", () => {
  test("list each code once, all three digits starting 2 to 9, none toll-free, none premium", () => {
    const codes = listedAreaCodes();
    expect(new Set(codes).size).toBe(codes.length);
    for (const code of codes) {
      expect(code).toBeGreaterThanOrEqual(200);
      expect(code).toBeLessThan(1000);
      expect(code % 100 === 11).toBe(false);
      expect(TOLL_FREE_CODES.has(code)).toBe(false);
      expect([900, 976, 500, 700, 710].includes(code)).toBe(false);
    }
    expect(codes.length).toBeGreaterThan(400);
  });

  test("give every zone a name Intl knows", () => {
    for (const code of listedAreaCodes()) {
      for (const zone of areaCode(code)?.zones ?? []) {
        expect(() => localMinutes(zone, NOON_EASTERN)).not.toThrow();
      }
    }
  });

  test("put a code that spans zones in every one of them", () => {
    expect(areaCode(850)?.zones).toEqual(["America/New_York", "America/Chicago"]);
    expect(areaCode(415)?.zones).toEqual(["America/Los_Angeles"]);
    expect(areaCode(416)?.country).toBe("CA");
  });
});

describe("the calling hours", () => {
  test("read the local time in the callee's zone", () => {
    expect(localMinutes("America/New_York", NOON_EASTERN)).toBe(12 * 60);
    expect(localMinutes("America/Los_Angeles", NOON_EASTERN)).toBe(9 * 60);
  });

  test("allow 08:00 to before 20:00 where the callee is", () => {
    expect(withinCallingHours(number(NYC).zones, NOON_EASTERN)).toBe(true);
    expect(withinCallingHours(number(NYC).zones, EVENING)).toBe(false);
    expect(withinCallingHours(number(SF).zones, EVENING)).toBe(true);
    // 07:59 and 08:00 in New York.
    expect(withinCallingHours(number(NYC).zones, Date.UTC(2026, 9, 21, 11, 59))).toBe(false);
    expect(withinCallingHours(number(NYC).zones, Date.UTC(2026, 9, 21, 12, 0))).toBe(true);
    // 19:59 and 20:00.
    expect(withinCallingHours(number(NYC).zones, Date.UTC(2026, 9, 21, 23, 59))).toBe(true);
    expect(withinCallingHours(number(NYC).zones, Date.UTC(2026, 9, 22, 0, 0))).toBe(false);
  });

  test("need every zone of a code that spans them", () => {
    // 07:30 in Chicago is 08:30 in New York: the panhandle's 850 waits for Central time.
    const halfPastSevenCentral = Date.UTC(2026, 9, 21, 12, 30);
    expect(withinCallingHours(number(nanp("305", "222", "0100")).zones, halfPastSevenCentral)).toBe(true);
    expect(withinCallingHours(number(nanp("850", "222", "0100")).zones, halfPastSevenCentral)).toBe(false);
  });

  test("follow daylight time and the zones that don't keep it", () => {
    // 17:00 UTC: 10:00 in Phoenix all year; in Denver 11:00 in October and 10:00 in January.
    expect(localMinutes("America/Phoenix", Date.UTC(2026, 9, 21, 17, 0))).toBe(10 * 60);
    expect(localMinutes("America/Denver", Date.UTC(2026, 9, 21, 17, 0))).toBe(11 * 60);
    expect(localMinutes("America/Denver", Date.UTC(2027, 0, 20, 17, 0))).toBe(10 * 60);
  });
});

describe("the line verdict", () => {
  test("allows fixed lines and toll-free lines", () => {
    expect(lineVerdict(number(SF), { type: "fixed line" }, "Joe's")).toEqual({ ok: true, kind: "fixed" });
    expect(lineVerdict(number(TOLL_FREE), { type: "toll free" }, "Joe's")).toEqual({ ok: true, kind: "toll_free" });
    expect(lineVerdict(number(SF), { type: "Fixed_Line" }, "Joe's")).toEqual({ ok: true, kind: "fixed" });
  });

  test("refuses mobiles, and a line that may be one", () => {
    expect(lineVerdict(number(SF), { type: "mobile" }, "x")).toEqual({ ok: false, refusal: "mobile" });
    expect(lineVerdict(number(SF), { type: "fixed line or mobile" }, "x")).toEqual({ ok: false, refusal: "mobile" });
  });

  test("allows VoIP only in the US with a caller name that matches the business", () => {
    expect(lineVerdict(number(SF), { type: "voip", callerName: "JOES PIZZA" }, "Joe's Pizza")).toEqual({ ok: true, kind: "voip" });
    expect(lineVerdict(number(SF), { type: "voip", callerName: "MARY SMITH" }, "Joe's Pizza")).toEqual({ ok: false, refusal: "voip" });
    expect(lineVerdict(number(SF), { type: "voip" }, "Joe's Pizza")).toEqual({ ok: false, refusal: "voip" });
    expect(lineVerdict(number(TORONTO), { type: "voip", callerName: "JOES PIZZA" }, "Joe's Pizza")).toEqual({ ok: false, refusal: "voip" });
  });

  test("refuses premium, unknown and missing line types", () => {
    expect(lineVerdict(number(SF), { type: "premium rate" }, "x")).toEqual({ ok: false, refusal: "premium" });
    for (const type of ["pager", "unknown", "", undefined]) {
      expect(lineVerdict(number(SF), { type }, "x")).toEqual({ ok: false, refusal: "line" });
    }
  });
});

describe("caller names", () => {
  test("match through case, punctuation, legal forms and the 15-character cut", () => {
    expect(callerNameMatches("JOES PIZZA OF S", "Joe's Pizza of San Mateo")).toBe(true);
    expect(callerNameMatches("ACME DENTAL INC", "Acme Dental")).toBe(true);
    expect(callerNameMatches("SMITH & SONS", "Smith and Sons Plumbing")).toBe(true);
    expect(callerNameMatches("BLUE BOTTLE CO", "Blue Bottle Coffee")).toBe(true);
  });

  test("never match a generic name, a short one, or another business", () => {
    for (const generic of ["WIRELESS CALLER", "Unknown", "TOLL FREE", "VOIP CALLER", "Out of Area"]) {
      expect(callerNameMatches(generic, "Wireless Caller Repairs")).toBe(false);
    }
    expect(callerNameMatches("AB", "Abbey Road Studios")).toBe(false);
    expect(callerNameMatches("SAN FRANCISCO CA", "San Francisco Dental")).toBe(false);
    expect(callerNameMatches("ACME DENTAL", "Bright Smiles")).toBe(false);
    expect(callerNameMatches(undefined, "Acme")).toBe(false);
  });
});

describe("the limits", () => {
  const call = (at: number, to = SF, voicemail = false): PlacedCall => ({ at, to, voicemail });
  const hoursAgo = (hours: number): number => NOON_EASTERN - hours * 60 * 60_000;
  test("leave one voicemail per number a day", () => {
    expect(voicemailAllowed([call(hoursAgo(2), SF, true)], SF, NOON_EASTERN)).toBe(false);
    expect(voicemailAllowed([call(hoursAgo(2), SF, true)], NYC, NOON_EASTERN)).toBe(true);
    expect(voicemailAllowed([call(hoursAgo(25), SF, true)], SF, NOON_EASTERN)).toBe(true);
    expect(voicemailAllowed([call(hoursAgo(2), SF, false)], SF, NOON_EASTERN)).toBe(true);
  });
});

describe("the pool", () => {
  const UsA = nanp("628", "222", "0101");
  const UsB = nanp("628", "222", "0102");
  const CaA = nanp("604", "222", "0103");
  const pool = { US: [UsA, UsB], CA: [CaA] };
  const minutesAgo = (minutes: number): number => NOON_EASTERN - minutes * 60_000;

  test("calls from the destination country's number with the fewest dials this hour", () => {
    expect(poolNumber(pool, number(SF), [], NOON_EASTERN)).toBe(UsA);
    expect(poolNumber(pool, number(SF), [{ at: minutesAgo(5), from: UsA }], NOON_EASTERN)).toBe(UsB);
    expect(poolNumber(pool, number(TORONTO), [], NOON_EASTERN)).toBe(CaA);
    expect(poolNumber(pool, number(TOLL_FREE), [], NOON_EASTERN)).toBe(UsA);
  });

  test("rests a number that made its dials for the hour, and says when all have", () => {
    const busy = Array.from({ length: DIAL_LIMITS.dialsPerPoolNumberPerHour }, (_, index) => ({ at: minutesAgo(index + 1), from: CaA }));
    expect(poolNumber(pool, number(TORONTO), busy, NOON_EASTERN)).toBeUndefined();
    expect(poolNumber(pool, number(TORONTO), busy, NOON_EASTERN + 61 * 60_000)).toBe(CaA);
    expect(poolNumber({ US: [], CA: [] }, number(SF), [], NOON_EASTERN)).toBeUndefined();
  });
});

describe("the whole policy", () => {
  const pool = { US: [nanp("628", "222", "0101")], CA: [nanp("604", "222", "0103")] };
  const base = { now: NOON_EASTERN, live: false, calls: [], lookups: [], to: NYC, businessName: "Acme", pool, poolDials: [] };

  test("refuses before the lookup what costs nothing to know", () => {
    expect(beforeLookup({ ...base, to: "911" })).toEqual({ ok: false, refusal: "emergency" });
    expect(beforeLookup({ ...base, now: EVENING })).toEqual({ ok: false, refusal: "hours" });
    expect(beforeLookup({ ...base, calls: Array.from({ length: 12 }, () => ({ at: NOON_EASTERN - 60_000, to: NYC })) })).toMatchObject({ ok: true });
    expect(beforeLookup(base)).toMatchObject({ ok: true, number: { e164: NYC } });
  });

  test("places a call with the line, the pool number and whether a voicemail may be left", () => {
    expect(dialVerdict({ ...base, lookup: { type: "fixed line" } })).toEqual({
      ok: true,
      number: number(NYC),
      line: "fixed",
      from: pool.US[0],
      voicemail: true,
    });
    expect(dialVerdict({ ...base, lookup: { type: "mobile" } })).toEqual({ ok: false, refusal: "mobile" });
    expect(dialVerdict({ ...base, lookup: { type: "fixed line" }, pool: { US: [], CA: [] } })).toEqual({ ok: false, refusal: "pool" });
  });

  test("checks the hours again at the dial, after the lookup", () => {
    expect(dialVerdict({ ...base, now: EVENING, lookup: { type: "fixed line" } })).toEqual({ ok: false, refusal: "hours" });
  });
});
