import { describe, expect, it } from "vitest";
import { impossiblePhone } from "./details.ts";
import { COUNTRIES, nationalLengthFits, trunkPrefixOf } from "./phone-countries.ts";
import { PHONE_LENGTHS, TRUNK_PREFIXES, TRUNK_PREFIXES_MAYBE } from "./phone-lengths.ts";

/**
 * Real-format numbers, landlines, toll-free and mobiles, from the countries whose real numbers the signup mask's lengths once refused (the reviewer's 80-number probe of #2073):
 * each is possible by length, so none may be refused.
 */
const REAL_NUMBERS: readonly (readonly [string, string])[] = [
  ["GB London landline", "+44 20 7946 0018"],
  ["GB freephone 0800 9-digit NSN", "+44 800 123 456"],
  ["GB Childline 0800 1111 (7-digit NSN)", "+44 800 1111"],
  ["GB 5-digit area code 9-digit NSN (Brampton)", "+44 16977 3456"],
  ["GB with (0)", "+44 (0)20 7946 0018"],
  ["IE Dublin landline", "+353 1 234 5678"],
  ["IE Cork landline", "+353 21 234 5678"],
  ["DE Berlin 8-digit subscriber", "+49 30 12345678"],
  ["DE Berlin older 7-digit", "+49 30 1234567"],
  ["DE Munich", "+49 89 123456"],
  ["DE small town", "+49 7531 12345"],
  ["AT Vienna", "+43 1 5124 567"],
  ["AT Vienna 2", "+43 1 40400"],
  ["BE Brussels", "+32 2 123 45 67"],
  ["SE Stockholm", "+46 8 123 456"],
  ["SE Stockholm 2", "+46 8 123 456 78"],
  ["FI Helsinki", "+358 9 123 4567"],
  ["NL Amsterdam", "+31 20 123 4567"],
  ["CH Zurich", "+41 44 123 45 67"],
  ["FR Paris", "+33 1 23 45 67 89"],
  ["IT Rome", "+39 06 1234 5678"],
  ["IT Rome short", "+39 06 123456"],
  ["IT Milan", "+39 02 1234567"],
  ["ES Madrid", "+34 91 123 45 67"],
  ["PT Lisbon", "+351 21 123 4567"],
  ["PL Warsaw", "+48 22 123 45 67"],
  ["GR Athens", "+30 21 0123 4567"],
  ["IL Jerusalem landline", "+972 2 123 4567"],
  ["IL Tel Aviv landline", "+972 3 123 4567"],
  ["AE Dubai landline", "+971 4 123 4567"],
  ["SA Riyadh", "+966 11 123 4567"],
  ["IN Delhi landline", "+91 11 2345 6789"],
  ["PK Karachi", "+92 21 1234 5678"],
  ["CN Beijing landline", "+86 10 1234 5678"],
  ["CN Shanghai landline", "+86 21 1234 5678"],
  ["CN mobile", "+86 131 2345 6789"],
  ["HK", "+852 2123 4567"],
  ["TW Taipei", "+886 2 1234 5678"],
  ["TW Kaohsiung", "+886 7 123 4567"],
  ["JP Tokyo landline", "+81 3 1234 5678"],
  ["JP Osaka landline", "+81 6 1234 5678"],
  ["JP mobile", "+81 90 1234 5678"],
  ["KR Seoul landline", "+82 2 123 4567"],
  ["KR Seoul landline 8", "+82 2 1234 5678"],
  ["KR mobile", "+82 10 1234 5678"],
  ["SG", "+65 6123 4567"],
  ["PH Manila landline", "+63 2 8123 4567"],
  ["PH mobile", "+63 905 123 4567"],
  ["ID Jakarta", "+62 21 1234 5678"],
  ["ID Jakarta 7", "+62 21 123 4567"],
  ["AU Sydney", "+61 2 9876 5432"],
  ["AU 1300", "+61 1300 123 456"],
  ["AU 13 short", "+61 13 12 34"],
  ["NZ Auckland", "+64 9 123 4567"],
  ["MX CDMX", "+52 55 1234 5678"],
  ["BR Sao Paulo mobile", "+55 11 96123 4567"],
  ["BR landline", "+55 11 3123 4567"],
  ["AR BA mobile intl", "+54 9 11 1234 5678"],
  ["AR BA landline", "+54 11 1234 5678"],
  ["CO Bogota landline new", "+57 601 123 4567"],
  ["CL Santiago", "+56 2 2123 4567"],
  ["ZA Johannesburg", "+27 11 123 4567"],
  ["NG Lagos landline, current plan (the old eight-digit +234 1 234 5678 is gone from the metadata)", "+234 20 3312 3456"],
  ["NG mobile", "+234 802 123 4567"],
  ["EG Cairo landline", "+20 2 1234 5678"],
  ["EG mobile", "+20 100 123 4567"],
  ["KE Nairobi", "+254 20 1234567"],
  ["UA Kyiv", "+380 44 123 4567"],
  ["TR Istanbul", "+90 212 123 45 67"],
  ["IR Tehran", "+98 21 1234 5678"],
  ["NO", "+47 22 12 34 56"],
  ["DK", "+45 33 12 34 56"],
  ["US", "+1 415 555 0132"],
  ["US 00", "001 415 555 0132"],
  ["CA", "+1 (416) 555-0123"],
  ["JM NANP", "+1 876 123 4567"],
  ["RU", "+7 495 123 4567"],
  ["KZ", "+7 727 123 4567"],
  ["00 GB", "0044 20 7946 0018"],
  ["US toll free dashes", "+1-800-555-0199"],
  ["GB mobile, trunk zero kept after the code", "+44 07700 900123"],
  ["GB London, trunk zero kept after the code", "+44 020 7946 0018"],
  ["FR mobile, trunk zero kept after the code", "+33 06 12 34 56 78"],
  ["DE Berlin, trunk zero kept after the code", "+49 030 12345678"],
  ["AU mobile, trunk zero kept after the code", "+61 0412 345 678"],
  ["ZA business line, a universal access number", "+27 861 555 3208"],
  ["TR service line, a universal access number", "+90 444 2874"],
  ["HU mobile, trunk prefix 06 kept after the code", "+36 06 30 123 4567"],
  ["HU Budapest, trunk prefix 06 kept after the code", "+36 06 1 234 5678"],
  ["US, trunk prefix 1 kept after the code", "+1 1 415 555 0132"],
  ["RW mobile, trunk zero kept after the code", "+250 0788 123 456"],
  ["RW line that begins with a 0 of its own", "+250 06 54 95 46"],
];

describe("the possible lengths of a number by its country calling code", () => {
  it("refuses none of 92 real numbers of about 45 countries, landlines, toll-free and service ones included (the signup mask's mobile lengths refused 27)", () => {
    expect(REAL_NUMBERS).toHaveLength(92);
    expect(REAL_NUMBERS.filter(([, number]) => impossiblePhone(number)).map(([name]) => name)).toEqual([]);
  });

  it("is a data file of its own, not the signup mask: every country the picker offers has lengths, one of them fits the picker's own example, and the plans of a few closed codes stay closed", () => {
    for (const country of COUNTRIES) {
      expect(PHONE_LENGTHS[country.dial], country.iso).toBeDefined();
      if (country.example !== undefined) {
        expect(nationalLengthFits(country.dial, country.example), `${country.iso} ${country.example}`).toBe(true);
      }
    }
    expect(PHONE_LENGTHS["1"]).toEqual([10]);
    expect(PHONE_LENGTHS["33"]).toEqual([9]);
    expect(PHONE_LENGTHS["34"]).toEqual([9]);
    expect(PHONE_LENGTHS["351"]).toEqual([9]);
    expect(PHONE_LENGTHS["45"]).toEqual([8]);
    // a code shared by countries has the lengths of all of them, so Finland's and Åland's both fit
    expect(nationalLengthFits("358", "18 12345".replace(" ", ""))).toBe(true);
    expect(nationalLengthFits("358", "412345678")).toBe(true);
    for (const [code, lengths] of Object.entries(PHONE_LENGTHS)) {
      expect(lengths, code).toEqual([...new Set(lengths)].sort((a, b) => a - b));
    }
  });

  it("holds, from the same metadata, the trunk prefix of the calling codes whose prefix after the code is no part of the number, and none whose numbers keep or begin with it", () => {
    for (const code of ["44", "33", "49", "61", "27", "81", "82", "91", "90", "353", "358"]) {
      expect(trunkPrefixOf(code), code).toBe("0");
    }
    // Hungary dials 06 at home, North America 1: the prefix libphonenumber lists, not always 0
    expect(trunkPrefixOf("36")).toBe("06");
    expect(trunkPrefixOf("1")).toBe("1");
    // +39 keeps its 0 abroad; +34 and +351 have none; +242 and +225 have numbers that begin with 0
    for (const code of ["39", "34", "351", "242", "225", "241", "52"]) {
      expect(trunkPrefixOf(code), code).toBeUndefined();
    }
    // Rwanda has the trunk prefix 0 and a line that begins with a 0 of its own, and Russia's 8 begins a number: never dropped for certain, either reading may fit
    expect(trunkPrefixOf("250")).toBeUndefined();
    expect(trunkPrefixOf("7")).toBeUndefined();
    expect(TRUNK_PREFIXES_MAYBE).toMatchObject({ "250": "0", "7": "8" });
    expect(nationalLengthFits("250", "0788123456")).toBe(true);
    expect(nationalLengthFits("250", "06549546")).toBe(true);
    expect(nationalLengthFits("250", "07881234567")).toBe(false);
    expect(nationalLengthFits("7", "99161234567")).toBe(false);
    expect(nationalLengthFits("7", "89161234567")).toBe(true);
    for (const code of [...Object.keys(TRUNK_PREFIXES), ...Object.keys(TRUNK_PREFIXES_MAYBE)]) {
      expect(PHONE_LENGTHS[code], code).toBeDefined();
    }
  });

  it("judges by length alone: a number the plan has no such length for is impossible, a number of a possible length is not judged further", () => {
    expect(impossiblePhone("+1 415 555 013")).toBe(true);
    expect(impossiblePhone("+1 415 555 01322")).toBe(true);
    expect(impossiblePhone("+33 1 23 45 67 8")).toBe(true);
    expect(impossiblePhone("+34 91 123 45 6")).toBe(true);
    expect(impossiblePhone("+45 33 12 34 5")).toBe(true);
    // nine digits of +44 is a length Great Britain has (0800 numbers), so length alone cannot tell it from an unassigned one
    expect(impossiblePhone("+44 412 345 678")).toBe(false);
    expect(impossiblePhone("+7 912 345 67")).toBe(true);
    // a 0 after the code is a digit unless it is written in brackets: it is never counted, or left out, only to make a length fit
    expect(impossiblePhone("+44 (0)412 345 67")).toBe(true);
    expect(impossiblePhone("+44 (0) 412 345 67")).toBe(true);
    expect(impossiblePhone("0044 (0)412 345 67")).toBe(true);
    expect(impossiblePhone("+33 (0)1 23 45 67 8")).toBe(true);
    expect(impossiblePhone("+33 (0)1 23 45 67 89")).toBe(false);
    expect(impossiblePhone("+44 (0)20 7946 0018")).toBe(false);
    expect(impossiblePhone("+44 020 7946 0018")).toBe(false);
    expect(impossiblePhone("+44 0412 345 67")).toBe(true);
    expect(impossiblePhone("+39 06 1234 5678")).toBe(false);
    expect(impossiblePhone("+39 06")).toBe(true);
    // the length is of the digits as written, a 0 counted in them: the caller drops a trunk zero before it asks
    expect(nationalLengthFits("44", "041234567")).toBe(true);
    expect(nationalLengthFits("33", "0123456789")).toBe(false);
    // a code no data is held for, and a number with no country code, are not judged
    expect(impossiblePhone("+246 123")).toBe(false);
    expect(impossiblePhone("0412 345")).toBe(false);
  });
});
