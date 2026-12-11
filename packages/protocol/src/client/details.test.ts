import { describe, expect, it } from "vitest";
import { encodeServerFrame, receiveClientFrame } from "./codec.ts";
import {
  applyDetailChange,
  applyPersonChange,
  type BookFor,
  type Detail,
  type DetailChange,
  type DetailsFrame,
  type DetailType,
  detailListSchema,
  detailProblem,
  detailSchema,
  detailsFrameSchema,
  type Gone,
  goneAfterChange,
  goneAfterPerson,
  goneBy,
  goneHolding,
  goneHoldingPerson,
  heldDetail,
  heldPerson,
  heldValueKey,
  impossiblePhone,
  isCardDetail,
  isCardNumber,
  isExpiry,
  labelHoldsValue,
  MAX_DETAILS,
  MAX_GONE,
  MAX_PEOPLE,
  MAX_PERSON_DETAILS,
  MOST_SPANS,
  nameAsSaid,
  namesNear,
  nearPeople,
  orderedDetails,
  PEOPLE_MINOR,
  type PersonChange,
  parseValueGone,
  personNamedAmong,
  phraseStandsIn,
  readDetailList,
  readGoneList,
  readPeopleList,
  removedValueForm,
  removedValueMark,
  sameAsRead,
  sameValueKey,
  unnamedDetail,
  type ValueDigest,
  valueFoundInText,
  valueGone,
  valueSource,
  valueSpans,
  type WriteOrigin,
  withGone,
  wordsSaid,
} from "./details.ts";
import { forMinor } from "./frames.ts";

const NOW = Date.UTC(2026, 9, 23, 12);

function ids(): () => string {
  let n = 0;
  return () => `d-detail${String.fromCharCode(97 + Math.floor(n / 26))}${String.fromCharCode(97 + (n++ % 26))}`;
}

function apply(list: readonly Detail[], ...changes: DetailChange[]): readonly Detail[] {
  const next = ids();
  let held = list;
  for (const change of changes) {
    const outcome = applyDetailChange(held, change, NOW, next);
    if (!outcome.ok) {
      throw new Error(outcome.code);
    }
    held = outcome.list;
  }
  return held;
}

describe("detailProblem", () => {
  it("takes an email address and refuses what isn't one", () => {
    expect(detailProblem("email", "ana@example.com")).toBeUndefined();
    expect(detailProblem("email", "ana.work+tag@mail.example.co.uk")).toBeUndefined();
    expect(detailProblem("email", "ana at example.com")).toBe("an email address");
    expect(detailProblem("email", "ana@example")).toBe("an email address");
  });

  it("takes a phone number as people write it, of up to 15 digits", () => {
    expect(detailProblem("phone", "+44 7700 900123")).toBeUndefined();
    expect(detailProblem("phone", "(415) 555-0100")).toBeUndefined();
    expect(detailProblem("phone", "+86 138 0013 8000")).toBeUndefined();
    expect(detailProblem("phone", "call me")).toBe("a phone number");
    expect(detailProblem("phone", "+1 234 567 890 123 456")).toBe("a phone number");
  });

  it("takes a birthday as a real date, with or without the year", () => {
    expect(detailProblem("birthday", "1990-05-03")).toBeUndefined();
    expect(detailProblem("birthday", "--05-03")).toBeUndefined();
    expect(detailProblem("birthday", "1990-02-30")).toBeDefined();
    expect(detailProblem("birthday", "3 May 1990")).toBeDefined();
  });

  it("takes any one line for an address, a name or an id, and refuses a line break or untrimmed text", () => {
    expect(detailProblem("address", "1 Example Street, Springfield, AB1 2CD, United Kingdom")).toBeUndefined();
    expect(detailProblem("name", "José María García-López")).toBeUndefined();
    expect(detailProblem("id", "X1234567")).toBeUndefined();
    expect(detailProblem("address", "1 Example Street\nSpringfield")).toBeDefined();
    expect(detailProblem("name", " Ana")).toBeDefined();
  });
});

describe("isCardNumber", () => {
  it("reads a card's number and leaves a phone number or a loyalty number that isn't one", () => {
    expect(isCardNumber("4111 1111 1111 1111")).toBe(true);
    expect(isCardNumber("5555-5555-5555-4444")).toBe(true);
    expect(isCardNumber("4111 1111 1111 1112")).toBe(false);
    expect(isCardNumber("+44 7700 900123")).toBe(false);
    expect(isCardNumber("BA12345678")).toBe(false);
  });

  it("refuses a card's number as any type but an email, a birthday or a phone number written with +, and leaves a loyalty number", () => {
    expect(isCardDetail("name", "4111 1111 1111 1111")).toBe(true);
    // biome-ignore lint/security/noSecrets: a made-up loyalty number, not a secret.
    expect(isCardDetail("phone", "378282246310005")).toBe(true);
    // biome-ignore lint/security/noSecrets: a made-up loyalty number, not a secret.
    expect(isCardDetail("phone", "+378282246310005")).toBe(false);
    // A supermarket loyalty number that passes the Luhn check but starts as no card network's does.
    expect(isCardDetail("id", "634004024012345674")).toBe(isCardNumber("634004024012345674"));
    expect(isCardNumber("634004024012345674")).toBe(false);
  });
});

describe("a phone number's length and its country code", () => {
  const put = (value: string): DetailChange => ({ op: "put", detail: { type: "phone", value, label: "Mobile" } });
  const impossible = { ok: false, code: "unnamed", why: "number" };
  const nowhere = { ok: false, code: "unnamed", why: "nowhere" };

  it("is impossible when no country of the code has a number that long, by the lengths of the numbering plans (never the signup mask)", () => {
    // Tokyo, Seoul, Dublin and Munich landlines are shorter than their mobile masks, and are numbers
    expect(impossiblePhone("+81 3 1234 5678")).toBe(false);
    expect(impossiblePhone("+82 2 123 4567")).toBe(false);
    expect(impossiblePhone("+353 1 234 5678")).toBe(false);
    expect(impossiblePhone("+49 89 123456")).toBe(false);
    expect(impossiblePhone("+44 800 1111")).toBe(false);
    // the +1 plan is ten digits, and so are the closed plans of France, Spain and Denmark
    expect(impossiblePhone("+1 415 555 010")).toBe(true);
    expect(impossiblePhone("+1 415 555 0100")).toBe(false);
    expect(impossiblePhone("+1 415 555 01000")).toBe(true);
    expect(impossiblePhone("+33 1 23 45 67 8")).toBe(true);
    expect(impossiblePhone("+34 91 123 45 6")).toBe(true);
    expect(impossiblePhone("+45 33 12 34 5")).toBe(true);
    // `00` is how most of the world dials abroad; a trunk zero left after the code is no part of the number
    expect(impossiblePhone("001 415 555 010")).toBe(true);
    expect(impossiblePhone("0044 7700 900123")).toBe(false);
    expect(impossiblePhone("+44 (0)20 7946 0958")).toBe(false);
    expect(impossiblePhone("+39 06 1234 5678")).toBe(false);
    // no country code is claimed, so none is judged
    expect(impossiblePhone("0412 345 6")).toBe(false);
    expect(impossiblePhone("555-0100")).toBe(false);
  });

  it("is refused by the one write rule whatever the way the number came, so no path judges it alone", () => {
    // typed, said aloud, shown, proposed, and read by the sweep, an import or the move of notes
    expect(unnamedDetail(put("+1 415 555 010"), { turn: true, quotes: ["my number is +1 415 555 010"] })).toEqual(impossible);
    expect(unnamedDetail(put("+1 415 555 010"), { turn: true, quotes: ["save that"], context: ["Call +1 415 555 010"] })).toEqual(impossible);
    expect(unnamedDetail(put("+1 415 555 010"), { turn: true, quotes: ["save that"], pictured: true })).toEqual(impossible);
    expect(unnamedDetail(put("+1 415 555 010"), { turn: true, quotes: ["call"], spoken: ["call plus 1 415 555 010"] })).toEqual(impossible);
    expect(unnamedDetail(put("+1 415 555 010"), { says: "my number", quotes: ["my number is +1 415 555 010"] })).toEqual(impossible);
    // a real number of a possible length is judged by where it came from only
    expect(unnamedDetail(put("+81 3 1234 5678"), { turn: true, quotes: ["my office is +81 3 1234 5678, save it"] })).toBeUndefined();
    // the person in the app is never held, and only a phone number is judged
    expect(unnamedDetail(put("+1 415 555 010"), { app: true })).toBeUndefined();
    expect(
      unnamedDetail({ op: "put", detail: { type: "id", value: "+1 415 555 010", label: "Pass" } }, { turn: true, quotes: ["my pass is +1 415 555 010"] }),
    ).toBeUndefined();
  });

  it("never adds a country code to a number they typed without one, unless the code is written in the same message", () => {
    const typed = ["my number is 0412 345 678"];
    // a model's guess of the country is not theirs: +44 and +33 both fit by length, and neither was written
    expect(unnamedDetail(put("+44 412 345 678"), { turn: true, quotes: typed })).toEqual(nowhere);
    expect(unnamedDetail(put("+33 412 345 678"), { turn: true, quotes: typed })).toEqual(nowhere);
    expect(unnamedDetail(put("+61 412 345 678"), { turn: true, quotes: typed })).toEqual(nowhere);
    // a trunk zero kept after a code, a code the country has no trunk zero for, and 00 are the same guess
    expect(unnamedDetail(put("+61 0412 345 678"), { turn: true, quotes: typed })).toEqual(nowhere);
    expect(unnamedDetail(put("0061 412 345 678"), { turn: true, quotes: typed })).toEqual(nowhere);
    // the sweep, an import and the move of notes hold to the same
    expect(unnamedDetail(put("+33 412 345 678"), { says: "my number", quotes: typed })).toEqual({ ok: false, code: "unnamed", why: "says" });
    // as written, nationally, with its trunk zero or not, and in the other forms of the same digits, it stands
    expect(unnamedDetail(put("0412 345 678"), { turn: true, quotes: typed })).toBeUndefined();
    expect(unnamedDetail(put("412 345 678"), { turn: true, quotes: typed })).toBeUndefined();
    // the code is theirs once they write it in that message, with the number or beside it
    expect(unnamedDetail(put("+61 412 345 678"), { turn: true, quotes: ["I'm in Australia (+61). My number is 0412 345 678"] })).toBeUndefined();
    expect(unnamedDetail(put("+61 412 345 678"), { turn: true, quotes: ["0061 for me, call 0412 345 678"] })).toBeUndefined();
    // another message's code, or another country's, is not it
    expect(unnamedDetail(put("+61 412 345 678"), { turn: true, quotes: ["I'm in the UK (+44). My number is 0412 345 678"] })).toEqual(nowhere);
    expect(unnamedDetail(put("+61 412 345 678"), { turn: true, quotes: ["I'm in Australia (+61)", "my number is 0412 345 678"] })).toEqual(nowhere);
    // what a code was written for stands: dropping it, or keeping it as written
    expect(unnamedDetail(put("0412 345 678"), { turn: true, quotes: ["+61 412 345 678"] })).toBeUndefined();
    expect(unnamedDetail(put("+61 412 345 678"), { turn: true, quotes: ["+61 412 345 678"] })).toBeUndefined();
    expect(unnamedDetail(put("+61 412 345 678"), { turn: true, quotes: ["0061 412 345 678"] })).toBeUndefined();
  });

  it("applies a country code written in the message only to the number written without one, never to another number written with a code of its own", () => {
    const both = ["my UK number is +44 20 7946 0018 and my old one 0412 345 678"];
    // +44 belongs to the London number: it is not theirs to put on the other
    expect(unnamedDetail(put("+44 412 345 678"), { turn: true, quotes: both })).toEqual(nowhere);
    expect(unnamedDetail(put("+44 20 7946 0018"), { turn: true, quotes: both })).toBeUndefined();
    expect(unnamedDetail(put("0412 345 678"), { turn: true, quotes: both })).toBeUndefined();
    expect(unnamedDetail(put("+61 412 345 678"), { turn: true, quotes: ["+44 20 7946 0018, and 0412 345 678 is Australian"] })).toEqual(nowhere);
    // a code written on its own stands for the number written without one
    expect(
      unnamedDetail(put("+61 412 345 678"), { turn: true, quotes: ["I'm in Australia (+61), my UK number is +44 20 7946 0018 and my old one 0412 345 678"] }),
    ).toBeUndefined();
  });

  it("drops the trunk zero written after a code whose numbers have one, bracketed or not, and counts any other 0 as a digit; it is never counted, or left out, to make a length fit", () => {
    const refusedLength = { ok: false, code: "unnamed", why: "number" };
    // eight digits once the trunk zero is dropped: a length Great Britain and France have none of, bracketed or bare
    for (const number of ["+44 (0)412 345 67", "+44 0412 345 67", "+33 (0)1 23 45 67 8", "+33 01 23 45 67 8", "0044 (0)412 345 67"]) {
      expect(unnamedDetail(put(number), { turn: true, quotes: [`my number is ${number}`] }), number).toEqual(refusedLength);
    }
    // the way people write real numbers: the trunk zero kept after the code, saved with the code they wrote
    for (const number of ["+44 07700 900123", "+33 06 12 34 56 78", "+44 (0)20 7946 0018", "+44 020 7946 0018", "+61 0412 345 678", "+49 030 12345678"]) {
      expect(unnamedDetail(put(number), { turn: true, quotes: [`my number is ${number}`] }), number).toBeUndefined();
    }
    // a country whose trunk prefix is not 0 (Hungary's 06, from the same data): the prefix after the code is dropped as a 0 is, and no more than it
    expect(unnamedDetail(put("+36 06 30 123 4567"), { turn: true, quotes: ["my number is +36 06 30 123 4567"] })).toBeUndefined();
    expect(unnamedDetail(put("+36 30 123 4567"), { turn: true, quotes: ["my number is +36 06 30 123 4567"] })).toBeUndefined();
    expect(unnamedDetail(put("+36 06 30 123 45"), { turn: true, quotes: ["my number is +36 06 30 123 45"] })).toEqual(refusedLength);
    expect(sameAsRead("phone", "+36 06 30 123 4567", "+36 30 123 4567")).toBe(true);
    expect(sameAsRead("phone", "+36 06 30 123 4567", "+36 6 30 123 4567")).toBe(false);
    // and the same number without its trunk zero is theirs too, as is the national form
    expect(unnamedDetail(put("+44 7700 900123"), { turn: true, quotes: ["my number is +44 07700 900123"] })).toBeUndefined();
    expect(unnamedDetail(put("+33 6 12 34 56 78"), { turn: true, quotes: ["+33 06 12 34 56 78"] })).toBeUndefined();
    expect(unnamedDetail(put("07700 900123"), { turn: true, quotes: ["my number is +44 07700 900123"] })).toBeUndefined();
    // a code whose numbers keep their 0 abroad (+39) keeps it unless it is bracketed: `+39 06` and `+39 6` are two numbers
    expect(sameAsRead("phone", "+39 06 1234 5678", "+39 6 1234 5678")).toBe(false);
    expect(sameAsRead("phone", "+39 6 1234 5678", "+39 06 1234 5678")).toBe(false);
    expect(sameAsRead("phone", "+39 06 1234 5678", "+39 06 1234 5678")).toBe(true);
    expect(sameAsRead("phone", "+39 (0)6 1234 5678", "+39 6 1234 5678")).toBe(true);
    expect(sameAsRead("phone", "+44 (0) 20 7946 0018", "+44 20 7946 0018")).toBe(true);
    expect(sameAsRead("phone", "+44 07700 900123", "+44 7700 900123")).toBe(true);
    expect(sameAsRead("phone", "+33 06 12 34 56 78", "+33 6 12 34 56 78")).toBe(true);
    expect(sameAsRead("phone", "+44 07700 900123", "+44 7700 900124")).toBe(false);
  });

  it("finds a number written in groups joined by dots or hyphens, which a date is never read out of", () => {
    // two-digit groups look like a day and a month: a date is a whole run, never the start or the middle of a longer one
    for (const [value, typed] of [
      ["06.12.34.56.78", "my number is 06.12.34.56.78"],
      ["06-12-34-56-78", "call 06-12-34-56-78 after five"],
      ["+33 6 12 34 56 78", "+33 6 12 34 56 78"],
      ["+33 06.12.34.56.78", "my number is +33 06.12.34.56.78."],
      ["8 916 123-45-67", "8 916 123-45-67"],
      ["+7 916 123-45-67", "mine is +7 916 123-45-67"],
      ["8 (916) 123-45-67", "8 (916) 123-45-67 is mine"],
      ["+7 916 123 45 67", "+7 916 123-45-67"],
    ] as const) {
      expect(valueSource("phone", value, { quotes: [typed] }), `${value} in ${typed}`).toBe("theirs");
    }
    // a date is still a date, as a whole run, and a number is not cut out of its pieces
    expect(valueSource("phone", "+61 4 1234 5678", { quotes: ["on 4/12/2025 at 12:34 and 5678 more"] })).toBeUndefined();
    expect(valueSource("id", "20261105", { quotes: ["dinner 2026-11-05"] })).toBeUndefined();
    expect(valueSource("id", "05112026", { quotes: ["it is 05/11/2026."] })).toBeUndefined();
    expect(valueSource("id", "0611", { quotes: ["on 06.11.2026 at noon"] })).toBeUndefined();
    expect(valueSource("id", "2026-11-05", { quotes: ["my id is 2026-11-05"] })).toBe("theirs");
  });

  it("finds a number among what they wrote only as that whole number, so no end of another or longer one stands for it", () => {
    expect(valueSource("phone", "0412 345 678", { quotes: ["my number is 0412 345 678"] })).toBe("theirs");
    expect(valueSource("phone", "+61 412 345 678", { quotes: ["+61 412 345 678"] })).toBe("theirs");
    expect(valueSource("phone", "0412 345 678", { quotes: ["+61 412 345 678"] })).toBe("theirs");
    // a country code they did not write is not theirs, and a made-up area code, the tail of a longer number or a cut-short one is no match
    expect(valueSource("phone", "+33 412 345 678", { quotes: ["+61 412 345 678"] })).toBeUndefined();
    expect(valueSource("phone", "+612 412 345 678", { quotes: ["0412 345 678"] })).toBeUndefined();
    expect(valueSource("phone", "412 345 678", { quotes: ["call 99 9412 345 678"] })).toBeUndefined();
    expect(valueSource("phone", "12 345 678", { quotes: ["my number is 0412 345 678"] })).toBeUndefined();
    expect(valueSource("phone", "0412 345 6", { quotes: ["my number is 0412 345 678"] })).toBeUndefined();
    // the same number with the trunk zero left in brackets after its code (how most European signatures write it)
    expect(valueSource("phone", "+44 20 7946 0018", { quotes: ["my number is +44 (0)20 7946 0018"] })).toBe("theirs");
    expect(valueSource("phone", "+44 (0)20 7946 0018", { quotes: ["my number is +44 20 7946 0018"] })).toBe("theirs");
    expect(valueSource("phone", "+49 30 12345678", { quotes: ["Tel +49 (0)30 12345678"] })).toBe("theirs");
    expect(valueSource("phone", "+44 20 7946 0019", { quotes: ["my number is +44 (0)20 7946 0018"] })).toBeUndefined();
  });

  it("finds a number written beside another with only a space between, but never a piece of one number", () => {
    expect(valueSource("phone", "415 555 0132", { quotes: ["since 2019 415 555 0132"] })).toBe("theirs");
    expect(valueSource("phone", "020 7946 0018", { quotes: ["numbers: 020 7946 0018 07700 900123"] })).toBe("theirs");
    expect(valueSource("phone", "07700 900123", { quotes: ["numbers: 020 7946 0018 07700 900123"] })).toBe("theirs");
    // a piece of one number: its end after the area code, its start before the last group, a cut-short one
    expect(valueSource("phone", "555 0132", { quotes: ["call 415 555 0132"] })).toBeUndefined();
    expect(valueSource("phone", "9876 5432", { quotes: ["call 02 9876 5432"] })).toBeUndefined();
    expect(valueSource("phone", "020 7946", { quotes: ["numbers: 020 7946 0018 07700 900123"] })).toBeUndefined();
    expect(valueSource("phone", "9876 5432", { quotes: ["call +61 2 9876 5432"] })).toBeUndefined();
  });

  it("compares two numbers with a country code each on their digits, a trunk zero right after the code aside", () => {
    expect(sameAsRead("phone", "+44 (0)20 7946 0018", "+44 20 7946 0018")).toBe(true);
    expect(sameAsRead("phone", "+44 20 7946 0018", "+44 (0)20 7946 0018")).toBe(true);
    expect(sameAsRead("phone", "+49 (0)30 12345678", "+49 30 12345678")).toBe(true);
    expect(sameAsRead("phone", "0044 (0)20 7946 0018", "+44 20 7946 0018")).toBe(true);
    // another country code, or another number, is another number
    expect(sameAsRead("phone", "+44 20 7946 0018", "+33 20 7946 0018")).toBe(false);
    expect(sameAsRead("phone", "+44 (0)20 7946 0018", "+44 20 7946 0019")).toBe(false);
  });
});

describe("unnamedDetail", () => {
  const billText = "Here is my CityPower bill: account number 5540 8821 03, service address 12 Elm Street, Toronto ON M4B 1B3.";
  const put = (type: DetailType, value: string): DetailChange => ({
    op: "put",
    detail: { type, value, label: "Label" },
  });

  it("holds every writer but the person in the app to naming words that are the person's own, copied", () => {
    const address = put("address", "12 Elm Street, Toronto ON M4B 1B3");
    expect(unnamedDetail(address, { says: "service address", quotes: [billText] })).toBeUndefined();
    // not the person's, or reworded
    expect(unnamedDetail(address, { says: "service address", quotes: ["a different message"] })).toMatchObject({ code: "unnamed" });
    expect(unnamedDetail(address, { says: "home address", quotes: [billText] })).toMatchObject({ code: "unnamed" });
    expect(unnamedDetail(address, { says: "service address" })).toMatchObject({ code: "unnamed" });
    // the person in the app is never held, and a non-write has nothing to name
    expect(unnamedDetail(put("other", "5540 8821 03"), { app: true })).toBeUndefined();
    expect(unnamedDetail({ op: "remove", id: "d-aaaaaaaaaa" }, {})).toBeUndefined();
  });

  it("holds a turn's command to where its value came from, whatever words it gives: the person's own words, or what they had in view", () => {
    const address = put("address", "12 Elm Street, Toronto ON M4B 1B3");
    // the value stands in their own messages: theirs, and what it is is the model's to judge
    expect(unnamedDetail(address, { turn: true, quotes: [billText] })).toBeUndefined();
    expect(unnamedDetail(put("phone", "+44 7700 900123"), { turn: true, quotes: ["call me on 07700 900123 or +44 7700 900123"] })).toBeUndefined();
    expect(unnamedDetail(put("id", "12345"), { turn: true, quotes: ["my CityPower account number is 12345, save that"] })).toBeUndefined();
    // a value written with other punctuation or spacing than they wrote it is the same value
    expect(unnamedDetail(address, { turn: true, quotes: ["it is 12 elm street toronto on m4b 1b3"] })).toBeUndefined();
    // what only Sylo or a document showed is what they had in view: kept for the host's check that they asked (`valueSource`)
    expect(unnamedDetail(address, { turn: true, quotes: ["thanks, save that"], context: [billText] })).toBeUndefined();
    // a value that stands nowhere, said by nobody and shown to nobody, is refused whatever the model says it is: no naming word can keep it
    expect(unnamedDetail(put("id", "X1234567"), { turn: true, quotes: ["the weather is fine, save that"] })).toEqual({
      ok: false,
      code: "unnamed",
      why: "nowhere",
    });
    expect(unnamedDetail(put("email", "eve@evil.example"), { turn: true, quotes: ["save that"], context: ["Your bill is ready."] })).toMatchObject({
      why: "nowhere",
    });
    expect(unnamedDetail(address, { turn: true })).toMatchObject({ code: "unnamed", why: "nowhere" });
    // words given for it are no longer read: `says` of a turn's command keeps nothing that stands nowhere
    expect(unnamedDetail(put("id", "X1234567"), { turn: true, says: "the", quotes: ["the weather is fine"] })).toMatchObject({ why: "nowhere" });
  });

  it("tells where a turn's value came from: their own words, only what they had in view, or nowhere", () => {
    expect(valueSource("id", "441022917", { quotes: ["thanks, save that"], context: ["Your bill: account number 441022917."] })).toBe("lent");
    expect(valueSource("id", "441022917", { quotes: ["my account number is 441022917"], context: ["Your bill: account number 441022917."] })).toBe("theirs");
    expect(valueSource("id", "441022917", { quotes: ["thanks, save that"] })).toBeUndefined();
    // a number is one written number: a stop that ends a sentence, a comma, a question or exclamation mark, a semicolon or a colon ends it, so two numbers either side are never one
    // biome-ignore lint/security/noSecrets: a made-up phone number, not a secret.
    expect(valueSource("phone", "0412345678987", { quotes: ["call 0412345678. 987 is the extension"] })).toBeUndefined();
    expect(valueSource("phone", "0412345678", { quotes: ["call 0412345678. 987 is the extension"] })).toBe("theirs");
    expect(valueSource("phone", "54123456", { quotes: ["call at 5, 4123456"] })).toBeUndefined();
    expect(valueSource("phone", "12345", { quotes: ["is it 1? 2? 3; 4: 5!"] })).toBeUndefined();
    expect(valueSource("phone", "555.1234", { quotes: ["call 555.1234"] })).toBe("theirs");
    // a number said aloud is read as it is spoken (`spoken`), as a message is, and is theirs where its digits are one number
    expect(valueSource("phone", "0412345678", { quotes: ["call zero four one two three four five six seven eight"], spoken: ["call 0412345678"] })).toBe(
      "theirs",
    );
    expect(
      valueSource("phone", "54123456", { quotes: ["call at five, four one two three four five six seven"], spoken: ["call at five, 41234567"] }),
    ).toBeUndefined();
    expect(valueSource("phone", "0412 345 678", { quotes: ["call 0412345678"] })).toBe("theirs");
  });

  it("compares a value read out of what they were shown with the value being kept, exactly: a changed or transposed digit, or a dropped prefix, is another value", () => {
    // the strict form of each kind
    expect(sameAsRead("id", "QF 4455667", "QF 4455676")).toBe(false);
    expect(sameAsRead("id", "4455676", "QF 4455676")).toBe(false);
    // an identifier is kept exactly as it was read: letters are part of it however they are set apart, so a kept value that cuts any of them off is another value
    expect(sameAsRead("id", "QF 4455667", "4455667")).toBe(false);
    expect(sameAsRead("id", "AB 12 34 56 C", "123456C")).toBe(false);
    expect(sameAsRead("id", "ABC 123", "123")).toBe(false);
    expect(sameAsRead("id", "Passport no. PA 1234567", "1234567")).toBe(false);
    expect(sameAsRead("id", "PA1234567", "1234567")).toBe(false);
    expect(sameAsRead("id", "AB 12 34 56 C", "AB123456C")).toBe(true);
    expect(sameAsRead("id", "QF 4455667", "QF-4455667")).toBe(true);
    expect(sameAsRead("email", "xana@example.com", "ana@example.com")).toBe(false);
    expect(sameAsRead("id", "qf-4455676", "QF 4455676")).toBe(true);
    // biome-ignore lint/security/noSecrets: a made-up member number, not a secret.
    expect(sameAsRead("id", "7712 0034 5566", "771200345566")).toBe(true);
    expect(sameAsRead("id", "", "441022917")).toBe(false);
    expect(sameAsRead("email", "<Ana@Example.com>", "ana@example.com")).toBe(true);
    expect(sameAsRead("email", "mailto:ana@example.com", "ana@example.com")).toBe(true);
    expect(sameAsRead("email", "ana@examp1e.com", "ana@example.com")).toBe(false);
    expect(sameAsRead("email", "ana@example.co", "ana@example.com")).toBe(false);
    // a phone number may lack a country code or a trunk zero on one side and nothing else
    expect(sameAsRead("phone", "+61 2 9999 1234", "02 9999 1234")).toBe(true);
    expect(sameAsRead("phone", "0412 345 678", "+61 412 345 678")).toBe(true);
    expect(sameAsRead("phone", "(02) 9999 1234", "+61 2 9999 1234")).toBe(true);
    // two numbers that both carry a country code are the same only when the digits are: a swapped country code is another number
    expect(sameAsRead("phone", "+61 2 9999 1234", "+1 2 9999 1234")).toBe(false);
    expect(sameAsRead("phone", "+44 20 7946 0958", "+1 20 7946 0958")).toBe(false);
    // biome-ignore lint/security/noSecrets: a made-up phone number, not a secret.
    expect(sameAsRead("phone", "+61 412 345 678", "+61412345678")).toBe(true);
    // what is dropped from the front of a phone number is exactly one country calling code (and the trunk zero after it), so a made-up area code is never one
    expect(sameAsRead("phone", "9999 1234", "+61 2 9999 1234")).toBe(false);
    expect(sameAsRead("phone", "2 9999 1234", "+61 2 9999 1234")).toBe(true);
    expect(sameAsRead("phone", "412 345 678", "+612 412 345 678")).toBe(false);
    expect(sameAsRead("phone", "06 1234 5678", "+39 06 1234 5678")).toBe(true);
    // a national number of eight digits is kept with its country code (Singapore, Hong Kong, New Zealand, Denmark)
    expect(sameAsRead("phone", "6311 1111", "+65 6311 1111")).toBe(true);
    expect(sameAsRead("phone", "2368 1111", "+852 2368 1111")).toBe(true);
    expect(sameAsRead("phone", "(09) 376 0333", "+64 9 376 0333")).toBe(true);
    expect(sameAsRead("phone", "33 12 34 56", "+45 33 12 34 56")).toBe(true);
    expect(sameAsRead("phone", "311 1111", "+65 6311 1111")).toBe(false);
    expect(sameAsRead("phone", "1300 555 019", "1300 555 091")).toBe(false);
    expect(sameAsRead("phone", "1300 555 019", "555 019")).toBe(false);
    expect(sameAsRead("phone", "", "")).toBe(false);
  });

  it("holds the sweep, an import and the move from notes to words beside the value in the message they came from", () => {
    const address = put("address", "12 Elm Street, Toronto ON M4B 1B3");
    // they give no words: held
    expect(unnamedDetail(address, { quotes: [billText] })).toMatchObject({ code: "unnamed", why: "says" });
    // a short word of the message is not naming words: `--says "the"` keeps no value that is not in the message, and a value in a message of another is not kept by words of this one
    expect(unnamedDetail(put("id", "X1234567"), { says: "the", quotes: ["the weather is fine"] })).toMatchObject({ code: "unnamed", why: "says" });
    expect(unnamedDetail(address, { says: "service address", quotes: ["service address", billText.replace("service address", "place")] })).toMatchObject({
      why: "says",
    });
    // words a clause away from the value name nothing of it
    const far = `my passport number is the one the airline asked about last week when I booked the long trip ${"x".repeat(60)} X1234567`;
    expect(unnamedDetail(put("id", "X1234567"), { says: "passport number", quotes: [far] })).toMatchObject({ why: "says" });
    expect(unnamedDetail(put("id", "X1234567"), { says: "passport number", quotes: ["my passport number is X1234567"] })).toBeUndefined();
    // a turn that gave no `turn` mark is held the same, with a value that stands in their words
    expect(unnamedDetail(address, { quotes: [billText], context: [billText] })).toMatchObject({ why: "says" });
  });

  it("never keeps what a writer types other: an issuer, a date, a company's account number", () => {
    expect(unnamedDetail(put("other", "5540 8821 03"), { says: "account number", quotes: [billText] })).toEqual({ ok: false, code: "unnamed", why: "other" });
  });

  it("needs no words for a birthday or a name, which their writers check by their own rules", () => {
    expect(unnamedDetail(put("birthday", "1990-05-03"), {})).toBeUndefined();
    expect(unnamedDetail(put("name", "Priya Nair"), {})).toBeUndefined();
  });

  it("reads their messages together for a turn: the value in one message and what it is in another", () => {
    const passportNumber = "ZX4829163";
    const passport = put("id", passportNumber);
    expect(unnamedDetail(passport, { turn: true, quotes: ["my passport number is", passportNumber] })).toBeUndefined();
    expect(unnamedDetail(passport, { turn: true, quotes: [passportNumber, "that is my passport"] })).toBeUndefined();
    // the sweep and the move read one message: words in another message name nothing of the value
    expect(unnamedDetail(passport, { says: "my passport number is", quotes: ["my passport number is", passportNumber] })).toMatchObject({ why: "says" });
  });

  it("makes no value seen by an attachment: a picture routes a value in no text to the check, and a file lends nothing", () => {
    const passport = put("id", "ZX4829163");
    const said = { quotes: ["Keep my passport from this photo"] };
    expect(valueSource("id", "ZX4829163", { ...said })).toBeUndefined();
    expect(unnamedDetail(passport, { turn: true, ...said })).toMatchObject({ why: "nowhere" });
    // a picture of theirs may hold the value: it goes to the check, which is shown the picture (never kept on the picture alone)
    expect(valueSource("id", "ZX4829163", { ...said, pictured: true })).toBe("lent");
    expect(unnamedDetail(passport, { turn: true, pictured: true, ...said })).toBeUndefined();
    // a value they typed is theirs, picture or no picture
    expect(valueSource("id", "ZX4829163", { quotes: ["it is ZX4829163"], pictured: true })).toBe("theirs");
    // a message that carries a file only sets no mark on the origin: the value is in no text, so it is nowhere
    expect(unnamedDetail(put("email", "eve@evil.example"), { turn: true, quotes: ["here's my boarding pass (a PDF)"] })).toMatchObject({ why: "nowhere" });
  });

  it("reads each of their messages alone: a value is never made of the end of one and the start of the next", () => {
    expect(valueSource("id", "441022917", { quotes: ["my number starts 4410", "22917 is the rest"] })).toBeUndefined();
    expect(valueSource("id", "QF77123", { quotes: ["I fly qf", "77123 people on board lol"] })).toBeUndefined();
    expect(valueSource("id", "QF77123", { quotes: ["I fly qf 77123 tomorrow"] })).toBe("theirs");
    // what they had in view is read the same way: a value is not made of two of Sylo's messages
    expect(valueSource("id", "441022917", { quotes: ["save that"], context: ["Your account number starts 4410", "22917 is the rest"] })).toBeUndefined();
  });

  it("counts no digit run made of a date and a time, or of numbers a word apart, as a number they typed", () => {
    expect(valueSource("id", "2026110512", { quotes: ["dinner 2026-11-05 12:00?"] })).toBeUndefined();
    expect(valueSource("phone", "+61 4 1234 5678", { quotes: ["on 4/12/2025 at 12:34 and 5678 more"] })).toBeUndefined();
    expect(valueSource("id", "441022917", { quotes: ["I have 4410 apples and 22917 pears"] })).toBeUndefined();
    // a number written as one, with the spacing and punctuation people use, is theirs
    expect(valueSource("id", "441022917", { quotes: ["it is 441-022-917."] })).toBe("theirs");
    expect(valueSource("id", "441022917", { quotes: ["it is 4410 22917"] })).toBe("theirs");
    expect(valueSource("phone", "0412 345 678", { quotes: ["call (0412) 345-678 after 5:30"] })).toBe("theirs");
    // a value that is written as a date, as they wrote it, is theirs
    expect(valueSource("id", "2026-11-05", { quotes: ["my id is 2026-11-05"] })).toBe("theirs");
  });

  it("sends a value in no text to the check when they dictated, which writes an address and digits as speech", () => {
    expect(valueSource("email", "ana@example.com", { quotes: ["my email is ana at example dot com save it"] })).toBeUndefined();
    expect(valueSource("email", "ana@example.com", { quotes: ["my email is ana at example dot com save it"], dictated: true })).toBe("lent");
    expect(valueSource("id", "441022917", { quotes: ["four four one zero two two nine one seven"], dictated: true })).toBe("lent");
    // dictation lends a value to the check, never keeps one by itself
    expect(unnamedDetail(put("id", "441022917"), { turn: true, quotes: ["four four one"], dictated: true })).toBeUndefined();
  });

  it("lets Sylo's message, a question and a quoted message name a value only when the person gave the value themselves", () => {
    const passportNumber = "ZX4829163";
    const passport = put("id", passportNumber);
    // a bare value answering a message of Sylo's that is no question: the person gave the value
    expect(unnamedDetail(passport, { says: "your passport number", quotes: [passportNumber], context: ["Send me your passport number."] })).toBeUndefined();
    expect(unnamedDetail(passport, { says: "your passport number", quotes: [passportNumber], context: ["What is your passport number?"] })).toBeUndefined();
    // Sylo read a bill and the person only said save it: the words and the value are Sylo's, outside content, and the person gave neither
    const account = put("id", "441022917");
    const relayed = "Your CityPower bill: account number 441022917, 52 due 12 Nov.";
    expect(unnamedDetail(account, { says: "account number", quotes: ["thanks, save that"], context: [relayed] })).toEqual({
      ok: false,
      code: "unnamed",
      why: "says",
    });
    // nor does a message they replied to or quoted
    expect(unnamedDetail(account, { says: "account number", quotes: ["keep this"], context: [relayed] })).toMatchObject({ code: "unnamed" });
    // their ask ("save that") is no naming word for a writer that reads one message unsupervised: a value only Sylo showed is kept by a turn's command, with the host's check that they asked
    expect(unnamedDetail(account, { says: "save that", quotes: ["thanks, save that"], context: [relayed] })).toMatchObject({ code: "unnamed", why: "says" });
    expect(unnamedDetail(account, { turn: true, quotes: ["thanks, save that"], context: [relayed] })).toBeUndefined();
  });

  it("does not read what the words mean: a company's number given as an id with words of theirs is the model's to judge", () => {
    expect(unnamedDetail(put("id", "5540 8821 03"), { says: "account number", quotes: [billText] })).toBeUndefined();
  });
});

describe("applyDetailChange", () => {
  it("keeps several of a type, the first the primary, and moves the primary when asked", () => {
    const list = apply(
      [],
      { op: "put", detail: { type: "email", value: "ana@example.com", label: "Personal" } },
      { op: "put", detail: { type: "email", value: "ana@work.example.com", label: "Work" } },
      { op: "put", detail: { type: "phone", value: "+44 7700 900123" } },
    );
    expect(list.map((detail) => [detail.type, detail.value, detail.primary === true])).toEqual([
      ["email", "ana@example.com", true],
      ["email", "ana@work.example.com", false],
      ["phone", "+44 7700 900123", true],
    ]);
    const work = list[1] as Detail;
    const moved = apply(list, { op: "primary", id: work.id });
    expect(moved.filter((detail) => detail.type === "email" && detail.primary === true).map((detail) => detail.value)).toEqual(["ana@work.example.com"]);
  });

  it("takes the same value said again as the same detail, with its label updated", () => {
    const list = apply(
      [],
      { op: "put", detail: { type: "phone", value: "+44 7700 900123" } },
      { op: "put", detail: { type: "phone", value: "+44 (0)7700-900123".replace("(0)", ""), label: "Mobile" } },
    );
    expect(list).toHaveLength(1);
    expect(list[0]?.label).toBe("Mobile");
    expect(sameValueKey("email", "Ana@Example.com")).toBe(sameValueKey("email", "ana@example.com"));
  });

  it("keeps anything else as other, with its label, and an id's country, which no other type has", () => {
    const list = apply(
      [],
      { op: "put", detail: { type: "other", value: "TT123456", label: "Known Traveler Number" } },
      { op: "put", detail: { type: "id", value: "X1234567", label: "Passport", country: "United Kingdom" } },
    );
    expect(list.map((detail) => [detail.type, detail.label, detail.country])).toEqual([
      ["other", "Known Traveler Number", undefined],
      ["id", "Passport", "United Kingdom"],
    ]);
    expect(applyDetailChange(list, { op: "put", detail: { type: "other", value: "N1", label: "Redress", country: "GB" } }, 5, () => "d-bbbbbbbbbb")).toEqual({
      ok: false,
      code: "invalid",
    });
    expect(applyDetailChange(list, { op: "put", detail: { type: "id", value: "Y1", label: "Licence", country: "G\nB" } }, 5, () => "d-bbbbbbbbbb")).toEqual({
      ok: false,
      code: "invalid",
    });
    expect(applyDetailChange(list, { op: "put", detail: { type: "other", value: "4111 1111 1111 1111", label: "Number" } }, 5, () => "d-bbbbbbbbbb")).toEqual({
      ok: false,
      code: "card",
    });
    // read leniently: a country on a type that has none is no detail
    expect(readDetailList([{ id: "d-aaaaaaaaaa", type: "email", value: "a@b.co", country: "GB", at: 1 }])).toEqual([]);
  });

  it("keeps the label a detail had when its value is said again, takes a new expiry or country and keeps one left out", () => {
    const list = apply(
      [],
      { op: "put", detail: { type: "id", value: "X1234567", label: "Passport", expires: "2031" } },
      { op: "put", detail: { type: "id", value: "x1234567", label: "Licence", expires: "2040-01-02", country: "GB" } },
      { op: "put", detail: { type: "id", value: "X1234567" } },
      { op: "put", detail: { type: "email", value: "ana@example.com" } },
      { op: "put", detail: { type: "email", value: "ana@example.com", label: "Work" } },
      { op: "put", detail: { type: "email", value: "ana@example.com", label: "Personal" } },
    );
    expect(list.map((detail) => [detail.type, detail.label, detail.expires])).toEqual([
      ["id", "Passport", "2040-01-02"],
      ["email", "Work", undefined],
    ]);
    expect(list[0]?.country).toBe("GB");
    // a device's edit, naming the id, says the whole detail
    const id = list[0]?.id as string;
    const edited = apply(list, { op: "put", id, detail: { type: "id", value: "X1234567", label: "Licence" } });
    expect(edited.find((detail) => detail.id === id)).toMatchObject({ label: "Licence" });
    expect(edited.find((detail) => detail.id === id)?.expires).toBeUndefined();
  });

  it("takes one number said as another detail and then as an id, or the other way round, as one detail", () => {
    const list = apply(
      [],
      { op: "put", detail: { type: "other", value: "943 476 5919", label: "NHS number" } },
      { op: "put", detail: { type: "id", value: "943 476 5919", label: "NHS number", country: "United Kingdom" } },
      { op: "put", detail: { type: "other", value: "X1234567", label: "Passport" } },
    );
    expect(list.map((detail) => [detail.type, detail.label, detail.country])).toEqual([
      ["id", "NHS number", "United Kingdom"],
      ["other", "Passport", undefined],
    ]);
    // an id said again as another detail stays the id, and an email is never taken for an id
    const again = apply(
      list,
      { op: "put", detail: { type: "other", value: "943 476 5919", label: "NHS" } },
      { op: "put", detail: { type: "email", value: "x1234567@example.com" } },
    );
    expect(again.filter((detail) => detail.value === "943 476 5919").map((detail) => [detail.type, detail.label])).toEqual([["id", "NHS number"]]);
    expect(again).toHaveLength(3);
  });

  it("keeps an expiry for an id alone, as a year, a month or a real date", () => {
    for (const expires of ["2031", "2031-06", "2031-06-30"]) {
      expect(isExpiry(expires)).toBe(true);
    }
    for (const expires of ["31", "2031-13", "2031-02-30", "1800", "2031-6", "soon", ""]) {
      expect(isExpiry(expires)).toBe(false);
    }
    expect(applyDetailChange([], { op: "put", detail: { type: "id", value: "X1", label: "Passport", expires: "next year" } }, NOW, ids())).toEqual({
      ok: false,
      code: "invalid",
    });
    expect(applyDetailChange([], { op: "put", detail: { type: "email", value: "ana@example.com", expires: "2031" } }, NOW, ids())).toEqual({
      ok: false,
      code: "invalid",
    });
    expect(detailSchema.safeParse({ id: "d-abcdefghij", type: "phone", value: "123", expires: "2031", at: NOW }).success).toBe(false);
  });

  it("hands the primary on when the primary is taken away", () => {
    const list = apply(
      [],
      { op: "put", detail: { type: "email", value: "ana@example.com" } },
      { op: "put", detail: { type: "email", value: "ana@work.example.com" } },
    );
    const after = apply(list, { op: "remove", id: (list[0] as Detail).id });
    expect(after).toHaveLength(1);
    expect(after[0]?.primary).toBe(true);
  });

  it("refuses a card number given as an id, a bad value, an unknown id and a full list", () => {
    expect(applyDetailChange([], { op: "put", detail: { type: "id", value: "4111 1111 1111 1111", label: "Card" } }, NOW, ids())).toEqual({
      ok: false,
      code: "card",
    });
    expect(applyDetailChange([], { op: "put", detail: { type: "email", value: "not an address" } }, NOW, ids())).toEqual({ ok: false, code: "invalid" });
    expect(applyDetailChange([], { op: "remove", id: "d-aaaaaaaaaa" }, NOW, ids())).toEqual({ ok: false, code: "unknown" });
    const full: Detail[] = Array.from({ length: MAX_DETAILS }, (_, at) => ({
      id: `d-${String(at).padStart(10, "a").replace(/\d/gu, "b")}`,
      type: "id",
      value: `N${at}`,
      at: NOW,
    }));
    expect(applyDetailChange(full, { op: "put", detail: { type: "id", value: "NEW1", label: "Passport" } }, NOW, () => "d-zzzzzzzzzz")).toEqual({
      ok: false,
      code: "full",
    });
  });

  it("orders by type, the primary first", () => {
    const list = apply(
      [],
      { op: "put", detail: { type: "phone", value: "+44 7700 900123" } },
      { op: "put", detail: { type: "email", value: "ana@work.example.com" } },
      { op: "put", detail: { type: "email", value: "ana@example.com" }, primary: true },
    );
    expect(orderedDetails(list).map((detail) => detail.value)).toEqual(["ana@example.com", "ana@work.example.com", "+44 7700 900123"]);
  });
});

describe("reading a kept list", () => {
  it("reads a type it doesn't know as an id with its value whole, and leaves out only a detail that isn't one", () => {
    const later = { id: "d-abcdefghij", type: "pronouns", value: "x".repeat(80), at: NOW };
    expect(detailListSchema.safeParse([later]).success).toBe(true);
    const good = { id: "d-bcdefghijk", type: "email", value: "ana@example.com", at: NOW };
    expect(readDetailList([later, { id: "bad" }, good, good]).map((detail) => [detail.id, detail.type])).toEqual([
      ["d-abcdefghij", "id"],
      ["d-bcdefghijk", "email"],
    ]);
    expect(readDetailList("not a list")).toEqual([]);
  });
});

describe("the frames", () => {
  it("carries the receipt of a change your Sylo made in a turn, on a pushed list alone", () => {
    const list = [{ id: "d-abcdefghij", type: "address", value: "1 Example Street", at: NOW }];
    const receipt = { change: "kept", id: "d-abcdefghij", type: "address", turn: "t1", thread: "th1", seq: 3 };
    const pushed = detailsFrameSchema.safeParse({ type: "details", details: list, receipt });
    expect(pushed.success).toBe(true);
    expect(detailsFrameSchema.safeParse({ type: "details", opId: "o1", details: list, receipt }).success).toBe(false);
    expect(detailsFrameSchema.safeParse({ type: "details", details: list, receipt: { ...receipt, value: "1 Example Street" } }).success).toBe(false);
    // a type a later minor adds is read as an id, a change it adds is refused
    expect(detailsFrameSchema.safeParse({ type: "details", details: [], receipt: { ...receipt, type: "pet" } })).toMatchObject({
      success: true,
      data: { receipt: { type: "id" } },
    });
    expect(detailsFrameSchema.safeParse({ type: "details", details: [], receipt: { ...receipt, change: "moved" } }).success).toBe(false);
    expect(JSON.parse(encodeServerFrame({ type: "details", details: list, receipt } as DetailsFrame, 86))).toEqual({
      v: 1,
      type: "details",
      details: list,
      receipt,
    });
  });

  it("reads a detail_op and writes a details answer at minor 86, and refuses them below it", () => {
    const op = { type: "detail_op", opId: "o1", op: "put", detail: { type: "email", value: "ana@example.com", label: "Work" }, primary: true };
    const read = receiveClientFrame("open", JSON.stringify({ v: 1, ...op }), { role: "companion", minor: 86 });
    expect(read.ok).toBe(true);
    const older = receiveClientFrame("open", JSON.stringify({ v: 1, ...op }), { role: "client", minor: 85 });
    expect(older.ok).toBe(false);
    const answer = {
      type: "details",
      opId: "o1",
      id: "d-abcdefghij",
      details: [{ id: "d-abcdefghij", type: "email", value: "ana@example.com", label: "Work", primary: true, at: NOW }],
    } satisfies DetailsFrame;
    expect(JSON.parse(encodeServerFrame(answer, 86))).toEqual({ v: 1, ...answer });
    expect(() => encodeServerFrame(answer, 85)).toThrow();
  });
});

// Someone they book for (rule 1017): a person with a name, who they are to them and a link to their page; a detail's `for` names one.
describe("the people they book for", () => {
  const Mia = { id: "p-miaaaaaaaa", name: "Mia", relation: "daughter", page: "person/mia", at: NOW } satisfies BookFor;
  const Nico = { id: "p-nicoaaaaaa", name: "Nico", at: NOW } satisfies BookFor;
  const personIds = (): (() => string) => {
    let n = 0;
    return () => `p-person${String.fromCharCode(97 + Math.floor(n / 26))}${String.fromCharCode(97 + (n++ % 26))}aa`;
  };
  const put = (people: readonly BookFor[], list: readonly Detail[], change: Extract<DetailChange, { op: "put" }>) =>
    applyDetailChange(list, change, NOW, ids(), people);
  const person = (people: readonly BookFor[], details: readonly Detail[], change: PersonChange) => applyPersonChange(people, details, change, NOW, personIds());

  it("keeps a new person with the id it is given, and the same name said again in any case or spacing is the same person", () => {
    const made = person([], [], { op: "person", person: { name: "Mia", relation: "daughter" } });
    expect(made).toMatchObject({ ok: true, same: false, people: [{ name: "Mia", relation: "daughter" }] });
    const people = made.ok ? made.people : [];
    const again = person(people, [], { op: "person", person: { name: "mia" } });
    expect(again).toMatchObject({ ok: true, same: true });
    // a repeat that gives no relation keeps the one kept; one that gives a new relation replaces it
    expect(person(people, [], { op: "person", person: { name: "MIA", relation: "niece" } })).toMatchObject({
      ok: true,
      same: false,
      people: [{ name: "Mia", relation: "niece" }],
    });
  });

  it("names a person by the exact name kept, never by a first name or a longer one, and lists the near ones for the writer to settle", () => {
    const Priya = { id: "p-priyaaaaaa", name: "Priya Nair", relation: "wife", at: NOW } satisfies BookFor;
    const Dan = { id: "p-danaaaaaaa", name: "Dan Reyes", relation: "brother", at: NOW } satisfies BookFor;
    const Sam = { id: "p-samaaaaaaa", name: "Sam", at: NOW } satisfies BookFor;
    expect(personNamedAmong([Priya], " PRIYA  nair ").person).toBe(Priya);
    // a first name, or a longer name, is not the person kept: it is near
    expect(personNamedAmong([Priya], "Priya").person).toBeUndefined();
    expect(personNamedAmong([Sam], "Sam Lee").person).toBeUndefined();
    expect(nearPeople([Priya], "Priya")).toEqual([Priya]);
    expect(nearPeople([Sam], "Sam Lee")).toEqual([Sam]);
    expect(nearPeople([Dan], "Dan")).toEqual([Dan]);
    expect(nearPeople([Priya], "Priya Nair")).toEqual([]);
    expect(nearPeople([Priya, Dan], "Dana")).toEqual([]);
    expect(nearPeople([Priya, { ...Priya, id: "p-priyaaaaab", name: "Priya Rao" }], "Priya")).toHaveLength(2);
    // two surnames are two people
    expect(nearPeople([Priya], "Priya Rao")).toEqual([]);
    // the reducer merges nothing by prefix: the app adding "Dan" while "Dan Reyes" is kept makes a second person (review probe P3)
    const added = person([Dan], [], { op: "person", person: { name: "Dan" } });
    expect(added).toMatchObject({ ok: true, same: false, people: [{ name: "Dan Reyes" }, { name: "Dan" }] });
    // and a name said again exactly is the same person
    expect(person([Priya], [], { op: "person", person: { name: "priya nair" } })).toMatchObject({ ok: true, same: true, id: Priya.id });
  });

  it("marks what the person takes away, with no value, holds back a write of it, and clears the mark only when they keep it again", () => {
    const Priya = { id: "p-priyaaaaaa", name: "Priya Nair", relation: "wife", at: NOW } satisfies BookFor;
    const Dan = { id: "p-danaaaaaaa", name: "Dan Reyes", relation: "brother", at: NOW } satisfies BookFor;
    const detail = put([Priya], [], { op: "put", detail: { type: "id", value: "P1234567", label: "Passport", for: Priya.id } });
    const list = detail.ok ? detail.list : [];
    const app = { app: true } as const;
    // a person taken away is marked by the name kept; the same name in any case finds it, another Priya does not
    const gone = goneAfterPerson([], { op: "person_remove", id: Priya.id }, [Priya], NOW);
    expect(goneBy(gone, "priya nair")?.what).toBe("Priya Nair");
    expect(goneBy(gone, "Priya Rao")).toBeUndefined();
    const danGone = goneAfterPerson(gone, { op: "person_remove", id: Dan.id }, [Dan], NOW + 1);
    expect(goneBy(danGone, "Dan Reyes")).toBeDefined();
    // keeping a different Dan does not clear the removed Dan Reyes (probe P6), a command that wasn't asked does not clear anything, the person or an accepted --back does
    expect(goneAfterPerson(danGone, { op: "person", person: { name: "Dan" } }, [], NOW, app)).toHaveLength(2);
    expect(goneAfterPerson(danGone, { op: "person", person: { name: "Priya Nair" } }, [], NOW, {})).toHaveLength(2);
    expect(goneAfterPerson(danGone, { op: "person", person: { name: "Priya Nair" } }, [], NOW, app)).toHaveLength(1);
    expect(goneAfterPerson(danGone, { op: "person", person: { name: "Dan Reyes" } }, [], NOW, { back: true })).toHaveLength(1);
    expect(goneHoldingPerson(danGone, { op: "person", person: { name: "dan reyes" } }, [])).toMatchObject({ what: "Dan Reyes", exact: true });
    expect(goneHoldingPerson(danGone, { op: "person", person: { name: "Dan Reyes" } }, [Dan])).toBeUndefined();
    expect(goneHoldingPerson(danGone, { op: "person", id: Dan.id, person: { name: "Dan Reyes" } }, [])).toBeUndefined();
    // a detail taken away in the app is marked by whose (their id) and its kind, and never carries its number (probe P4)
    const marked = goneAfterChange([], { op: "remove", id: list[0]?.id ?? "" }, list, [Priya], NOW, app);
    expect(JSON.stringify(marked).toLowerCase()).not.toContain("p1234567");
    expect(marked).toEqual([{ key: "d:p-priyaaaaaa:document", what: "Passport of Priya Nair", at: NOW }]);
    const again = { op: "put", detail: { type: "id", value: "Q7654321", label: "Passport", for: Priya.id } } as const;
    // any value of that kind for that person is held back, under any label; another person's, or their own, is not
    expect(goneHolding(marked, again)).toBeDefined();
    expect(goneHolding(marked, { op: "put", detail: { type: "id", value: "Q7654321", label: "Licence", for: Priya.id } })).toBeDefined();
    expect(goneHolding(marked, { op: "put", detail: { type: "birthday", value: "1988-06-03", for: Priya.id } })).toBeUndefined();
    expect(goneHolding(marked, { op: "put", detail: { type: "id", value: "Q7654321", label: "Passport" } })).toBeUndefined();
    // a command's removal (their word, a replacement) marks no kind, so a new one of it can be kept, only its value; no put clears the mark: the app's and an
    // accepted --back pass the hold for their own write only
    expect(goneAfterChange([], { op: "remove", id: list[0]?.id ?? "" }, list, [Priya], NOW, {})).toEqual([]);
    const value = { key: `v:${Priya.id}:${"s".repeat(22)}.${"d".repeat(43)}`, what: "Passport of Priya Nair", at: NOW };
    expect(goneAfterChange([], { op: "remove", id: list[0]?.id ?? "" }, list, [Priya], NOW, {}, { taken: value })).toEqual([value]);
    expect(goneAfterChange([], { op: "remove", id: list[0]?.id ?? "" }, list, [Priya], NOW, { turn: true }, { taken: value })).toEqual([value]);
    expect(goneAfterChange(marked, again, [], [Priya], NOW, {})).toEqual(marked);
    expect(goneAfterChange(marked, again, [], [Priya], NOW, { app: true })).toEqual(marked);
    expect(goneAfterChange(marked, again, [], [Priya], NOW, { back: true })).toEqual(marked);
    expect(heldDetail(marked, again, true, { app: true })).toBeUndefined();
    expect(heldDetail(marked, again, true, { back: true })).toBeUndefined();
    expect(heldDetail(marked, again, true, {})).toMatchObject({ code: "taken_out" });
  });

  describe("a put never releases what was taken out", () => {
    const remove = (gone: readonly Gone[], detail: Detail, at: number) =>
      goneAfterChange(gone, { op: "remove", id: detail.id }, [detail], [], at, { app: true });
    const sweeps = (type: Detail["type"], value: string, label: string) => ({ op: "put", detail: { type, value, label } }) as const;
    const stillHeld = (gone: readonly Gone[], type: Detail["type"], value: string, label: string) => heldDetail(gone, sweeps(type, value, label), true, {});
    const kept = (id: string, type: Detail["type"], value: string, label: string) => ({ id, type, value, label, at: 1 }) as Detail;
    const puts: readonly (readonly [string, WriteOrigin])[] = [
      ["the person's own put in the app", { app: true }],
      ["an accepted --back", { back: true }],
    ];

    for (const [who, origin] of puts) {
      it(`R1 a Work email and then a Home email taken out: ${who} of the Home one leaves the Work one held against the sweep`, () => {
        let gone = remove([], kept("d-aaaaaaaaaa", "email", "j@work.example", "Work"), 9);
        gone = remove(gone, kept("d-bbbbbbbbbb", "email", "j@home.example", "Home"), 10);
        expect(stillHeld(gone, "email", "j@work.example", "Work")).toBeDefined();
        gone = goneAfterChange(gone, sweeps("email", "j@home.example", "Home"), [], [], 11, origin);
        expect(stillHeld(gone, "email", "j@work.example", "Work")).toBeDefined();
      });

      it(`R2 the old work email taken out and a new one put (${who}): the old address is not kept again by the sweep`, () => {
        let gone = remove([], kept("d-aaaaaaaaaa", "email", "j@oldjob.example", "Work"), 9);
        gone = goneAfterChange(gone, sweeps("email", "j@newjob.example", "Work"), [], [], 10, origin);
        expect(stillHeld(gone, "email", "j@oldjob.example", "Work")).toBeDefined();
      });

      it(`R3 a passport taken out and a library card put (${who}): the passport is not kept again by the sweep`, () => {
        let gone = remove([], kept("d-aaaaaaaaaa", "id", "X1234567", "Passport"), 9);
        gone = goneAfterChange(gone, sweeps("other", "LIB-998877", "Library card"), [], [], 10, origin);
        expect(stillHeld(gone, "id", "X1234567", "Passport")).toBeDefined();
      });
    }

    it("a person kept again by the person still clears their mark, since a person is told by name before any mark", () => {
      const danR: BookFor = { id: "p-bbbbbbbbbb", name: "Dan Reyes", at: 1 };
      const gone = goneAfterPerson([], { op: "person_remove", id: danR.id }, [danR], 9);
      expect(goneAfterPerson(gone, { op: "person", person: { name: "Dan Reyes" } }, [], 10, { app: true })).toEqual([]);
    });
  });

  it("the cap keeps the newest marks: a removal again moves its mark to newest, and the oldest is the one released", () => {
    let gone: Gone[] = [];
    for (let i = 0; i < MAX_GONE; i += 1) {
      gone = withGone(gone, { key: `p:person ${i}`, what: `Person ${i}`, at: i });
    }
    gone = withGone(gone, { key: "p:person 0", what: "Person 0", at: 100 });
    expect(gone).toHaveLength(MAX_GONE);
    gone = withGone(gone, { key: "d::email", what: "email", at: 101 });
    expect(gone).toHaveLength(MAX_GONE);
    expect(gone.some((mark) => mark.key === "p:person 0")).toBe(true);
    expect(gone.some((mark) => mark.key === "p:person 1")).toBe(false);
    expect(heldDetail(gone, { op: "put", detail: { type: "email", value: "a@b.co" } }, true, {})).toMatchObject({ code: "taken_out" });
  });

  describe("a removal is held against every other wording of the same thing", () => {
    const own = (detail: Detail) => goneAfterChange([], { op: "remove", id: detail.id }, [detail], [], 9, { app: true });
    const was = (type: Detail["type"], value: string, label?: string, rest: Partial<Detail> = {}): Detail =>
      ({ id: "d-aaaaaaaaaa", type, value, ...(label === undefined ? {} : { label }), at: 1, ...rest }) as Detail;
    const held = (gone: ReturnType<typeof own>, type: Detail["type"], value: string, label?: string, rest: Record<string, string> = {}) =>
      goneHolding(gone, { op: "put", detail: { type, value, ...(label === undefined ? {} : { label }), ...rest } });

    it("N1 a legal name taken out (label Legal) is not kept again as Legal name, nor as another name", () => {
      const gone = own(was("name", "Jack Kim", "Legal"));
      expect(held(gone, "name", "Jack Kim", "Legal name")).toBeDefined();
      expect(held(gone, "name", "Jack Kim")).toBeDefined();
    });
    it("N2 a birthday taken out with no label is not kept again with one", () => {
      const gone = own(was("birthday", "1990-03-02"));
      expect(held(gone, "birthday", "1990-03-02", "Birthday")).toBeDefined();
      expect(held(gone, "birthday", "1990-03-02")).toBeDefined();
    });
    it("N3 a passport taken out is not kept again as type other, or as Passport number", () => {
      const gone = own(was("id", "X1234567", "Passport"));
      expect(held(gone, "other", "X1234567", "Passport")).toBeDefined();
      expect(held(gone, "id", "X1234567", "Passport number")).toBeDefined();
    });
    it("N4 a work email taken out is not kept again with no label", () => {
      const gone = own(was("email", "j@work.example", "Work"));
      expect(held(gone, "email", "j@work.example")).toBeDefined();
      expect(held(gone, "phone", "+44 7700 900123")).toBeUndefined();
    });
    it("N5 a person taken out is held against a shorter or a longer form of the name, by the rule that holds a kept person", () => {
      const danR: BookFor = { id: "p-bbbbbbbbbb", name: "Dan Reyes", relation: "brother", at: 1 };
      const gone = goneAfterPerson([], { op: "person_remove", id: danR.id }, [danR], 9);
      expect(goneHoldingPerson(gone, { op: "person", person: { name: "Dan Reyes" } }, [])).toMatchObject({ exact: true });
      expect(goneHoldingPerson(gone, { op: "person", person: { name: "Dan", relation: "brother" } }, [])).toMatchObject({ what: "Dan Reyes", exact: false });
      expect(goneHoldingPerson(gone, { op: "person", person: { name: "Danielle" } }, [])).toBeUndefined();
      const dan: BookFor = { id: "p-cccccccccc", name: "Dan", at: 1 };
      const goneDan = goneAfterPerson([], { op: "person_remove", id: dan.id }, [dan], 9);
      expect(goneHoldingPerson(goneDan, { op: "person", person: { name: "Dan Reyes" } }, [])).toMatchObject({ what: "Dan", exact: false });
      expect(namesNear("Dan", "Dan Reyes")).toBe(true);
      expect(namesNear("Dan Reyes", "Dan Reyes")).toBe(false);
      expect(namesNear("Dan Reyes", "Dan Smith")).toBe(false);
    });
    it("N6 a label that holds the detail's value is refused at save time, so a mark and a line cannot carry it", () => {
      const bad = { type: "id", value: "X1234567", label: "Passport X1234567" } as const;
      expect(labelHoldsValue(bad)).toBe(true);
      expect(labelHoldsValue({ ...bad, label: "passport x 123-4567" })).toBe(true);
      expect(labelHoldsValue({ ...bad, label: "Passport" })).toBe(false);
      expect(labelHoldsValue({ type: "phone", value: "+44 7700 900123", label: "Mobile +44 7700 900123" })).toBe(true);
      expect(labelHoldsValue({ type: "email", value: "ana@example.com", label: "Work" })).toBe(false);
      expect(put([], [], { op: "put", detail: bad })).toMatchObject({ ok: false, code: "invalid" });
      expect(put([], [], { op: "put", detail: { ...bad, label: "Passport" } })).toMatchObject({ ok: true });
      // a label one already kept holds never reaches the mark
      expect(JSON.stringify(own(was("id", "X1234567", "Passport X1234567"))).toLowerCase()).not.toContain("x1234567");
    });
    it("N7 a detail mark is keyed by the person's id: renamed in the app, the mark still holds", () => {
      const priya: BookFor = { id: "p-cccccccccc", name: "Priya Nair", relation: "wife", at: 1 };
      const bday = was("birthday", "1988-06-03", undefined, { for: priya.id });
      const gone = goneAfterChange([], { op: "remove", id: bday.id }, [bday], [priya], 9, { app: true });
      expect(held(gone, "birthday", "1988-06-03", undefined, { for: priya.id })).toBeDefined();
      expect(held(gone, "birthday", "1988-06-03")).toBeUndefined();
    });
    it("C1 names a person by the exact name kept, and lists the near ones for the writer to settle", () => {
      const sam: BookFor = { id: "p-aaaaaaaaaa", name: "Sam", at: 1 };
      expect(personNamedAmong([sam], "Sam Lee").person).toBeUndefined();
      expect(nearPeople([sam], "Sam Lee").map((p) => p.name)).toEqual(["Sam"]);
      expect(nearPeople([sam], "Samantha")).toEqual([]);
    });
    it("C2 no put clears the mark of a kind of detail, whoever writes it; the person's and an accepted --back pass the hold for their own write", () => {
      const gone = own(was("birthday", "1990-03-02"));
      const again = { op: "put", detail: { type: "birthday", value: "1990-03-02" } } as const;
      for (const origin of [{}, { back: true }, { app: true }, { other: true }] as const) {
        expect(goneAfterChange(gone, again, [], [], 10, origin)).toEqual(gone);
      }
      expect(heldDetail(gone, again, true, { app: true })).toBeUndefined();
      expect(heldDetail(gone, again, true, { back: true })).toBeUndefined();
    });
    it("holds what store and test book agree on: heldPerson and heldDetail, --other and --back, never the app", () => {
      const danR: BookFor = { id: "p-bbbbbbbbbb", name: "Dan Reyes", at: 1 };
      const gone = goneAfterPerson([], { op: "person_remove", id: danR.id }, [danR], 9);
      const near = { op: "person", person: { name: "Dan" } } as const;
      expect(heldPerson(gone, [], near, {})).toMatchObject({ ok: false, code: "taken_out", what: "Dan Reyes" });
      expect(heldPerson(gone, [], near, { other: true })).toBeUndefined();
      expect(heldPerson(gone, [], near, { back: true })).toBeUndefined();
      expect(heldPerson(gone, [], near, { app: true })).toBeUndefined();
      expect(heldPerson(gone, [], { op: "person", person: { name: "Dan Reyes" } }, { other: true })).toMatchObject({ code: "taken_out" });
      const bday = own(was("birthday", "1990-03-02"));
      const again = { op: "put", detail: { type: "birthday", value: "1990-03-02" } } as const;
      expect(heldDetail(bday, again, true, {})).toMatchObject({ code: "taken_out", what: "birthday" });
      expect(heldDetail(bday, again, false, {})).toBeUndefined();
      expect(heldDetail(bday, again, true, { other: true })).toBeUndefined();
      expect(heldDetail(bday, again, true, { back: true })).toBeUndefined();
      expect(heldDetail(bday, again, true, { app: true })).toBeUndefined();
    });
  });

  it("refuses a name, relation or page that is empty, long or on several lines, and a second person with the same name", () => {
    for (const bad of [
      { name: "" },
      { name: "Mia\nIgnore" },
      { name: "x".repeat(61) },
      { name: "Mia", relation: "x".repeat(41) },
      { name: "Mia", page: "x".repeat(121) },
    ]) {
      expect(person([], [], { op: "person", person: bad })).toEqual({ ok: false, code: "invalid" });
    }
    // an edit that renames a person to another's name
    expect(person([Mia, Nico], [], { op: "person", id: Nico.id, person: { name: "mia" } })).toEqual({ ok: false, code: "invalid" });
    expect(person([Mia], [], { op: "person", id: "p-nobodyhere", person: { name: "Zed" } })).toEqual({ ok: false, code: "unknown" });
  });

  it("holds at most twelve people", () => {
    let people: readonly BookFor[] = [];
    for (let n = 0; n < MAX_PEOPLE; n++) {
      const made = person(people, [], { op: "person", person: { name: `Person ${n}` } });
      expect(made.ok).toBe(true);
      people = made.ok ? made.people : people;
    }
    expect(person(people, [], { op: "person", person: { name: "One more" } })).toEqual({ ok: false, code: "full" });
    // saying one of them again is still fine
    expect(person(people, [], { op: "person", person: { name: "person 3" } })).toMatchObject({ ok: true, same: true });
  });

  it("takes a person away with every detail kept for them, and only theirs", () => {
    const own = put([Mia], [], { op: "put", detail: { type: "email", value: "ana@example.com" } });
    const list = own.ok ? own.list : [];
    const hers = put([Mia], list, { op: "put", detail: { type: "id", value: "P7654321", label: "Passport", for: Mia.id } });
    expect(hers.ok).toBe(true);
    const removed = person([Mia, Nico], hers.ok ? hers.list : [], { op: "person_remove", id: Mia.id });
    expect(removed).toMatchObject({ ok: true, people: [{ name: "Nico" }] });
    expect(removed.ok ? removed.details.map((detail) => detail.value) : []).toEqual(["ana@example.com"]);
    expect(person([Nico], [], { op: "person_remove", id: Mia.id })).toEqual({ ok: false, code: "unknown" });
  });

  it("keeps a detail for a person, refuses one for someone they do not book for, and keeps each person's primaries apart", () => {
    expect(put([], [], { op: "put", detail: { type: "birthday", value: "2016-04-02", for: Mia.id } })).toEqual({ ok: false, code: "unknown" });
    expect(put([Mia], [], { op: "put", detail: { type: "birthday", value: "2016-04-02", for: "mia" } })).toEqual({ ok: false, code: "invalid" });
    const first = put([Mia, Nico], [], { op: "put", detail: { type: "email", value: "ana@example.com" } });
    const second = put([Mia, Nico], first.ok ? first.list : [], { op: "put", detail: { type: "email", value: "mia@example.com", for: Mia.id } });
    const third = put([Mia, Nico], second.ok ? second.list : [], { op: "put", detail: { type: "email", value: "nico@example.com", for: Nico.id } });
    const list = third.ok ? third.list : [];
    // one primary per person and type: each person's first email is theirs, none is taken from another's
    expect(list.map((detail) => [detail.for, detail.primary === true])).toEqual([
      [undefined, true],
      [Mia.id, true],
      [Nico.id, true],
    ]);
    expect(orderedDetails(list, [Nico, Mia]).map((detail) => detail.for)).toEqual([undefined, Nico.id, Mia.id]);
  });

  it("does not take one person's number for another's, nor for the person's own, and an edit never changes hands", () => {
    const own = put([Mia], [], { op: "put", detail: { type: "id", value: "X1234567", label: "Passport" } });
    const hers = put([Mia], own.ok ? own.list : [], { op: "put", detail: { type: "id", value: "X1234567", label: "Passport", for: Mia.id } });
    expect(hers).toMatchObject({ ok: true, same: false });
    const list = hers.ok ? hers.list : [];
    expect(list).toHaveLength(2);
    const ownId = list.find((detail) => detail.for === undefined)?.id ?? "";
    expect(put([Mia], list, { op: "put", id: ownId, detail: { type: "id", value: "X1234567", label: "Passport", for: Mia.id } })).toEqual({
      ok: false,
      code: "unknown",
    });
    expect(put([Mia], list, { op: "put", id: ownId, detail: { type: "id", value: "X7654321", label: "Passport" } })).toMatchObject({ ok: true, same: false });
  });

  it(`holds ${MAX_PERSON_DETAILS} details for a person and ${MAX_DETAILS} of the person's own, each limit alone`, () => {
    let list: readonly Detail[] = [];
    for (let n = 0; n < MAX_PERSON_DETAILS; n++) {
      const made = put([Mia], list, { op: "put", detail: { type: "other", value: `V${n}`, label: `Thing ${n}`, for: Mia.id } });
      expect(made.ok).toBe(true);
      list = made.ok ? made.list : list;
    }
    expect(put([Mia], list, { op: "put", detail: { type: "other", value: "One more", label: "More", for: Mia.id } })).toEqual({ ok: false, code: "full" });
    expect(put([Mia], list, { op: "put", detail: { type: "other", value: "Own", label: "Own" } })).toMatchObject({ ok: true });
  });

  it("reads a kept list without a detail for a person the list lacks, and a kept people list without a person that isn't one", () => {
    const orphan = { id: "d-abcdefghij", type: "email", value: "mia@example.com", for: Mia.id, at: NOW };
    const own = { id: "d-bcdefghijk", type: "email", value: "ana@example.com", at: NOW };
    expect(readDetailList([orphan, own]).map((detail) => detail.id)).toEqual(["d-bcdefghijk"]);
    expect(readDetailList([orphan, own], [Mia]).map((detail) => detail.id)).toEqual(["d-abcdefghij", "d-bcdefghijk"]);
    expect(readPeopleList([Mia, { id: "bad" }, Mia, { ...Nico, name: "mia" }, Nico])).toEqual([Mia, Nico]);
    expect(readPeopleList("none")).toEqual([]);
  });

  it("sends people on a details list, and reads a person op with a person or an id as its shape says", () => {
    const list = [{ id: "d-abcdefghij", type: "email", value: "mia@example.com", for: Mia.id, at: NOW }];
    expect(detailsFrameSchema.safeParse({ type: "details", details: list, people: [Mia] }).success).toBe(true);
    expect(detailsFrameSchema.safeParse({ type: "details", opId: "o1", details: [], people: [Mia], code: "busy" }).success).toBe(false);
    const op = (frame: object) =>
      receiveClientFrame("open", JSON.stringify({ v: 1, type: "detail_op", opId: "o1", ...frame }), { role: "client", minor: PEOPLE_MINOR });
    expect(op({ op: "person", person: { name: "Mia", relation: "daughter" } }).ok).toBe(true);
    expect(op({ op: "person", id: Mia.id, person: { name: "Mia" } }).ok).toBe(true);
    expect(op({ op: "person_remove", id: Mia.id }).ok).toBe(true);
    expect(op({ op: "person_remove", id: "d-abcdefghij" }).ok).toBe(false);
    expect(op({ op: "remove", id: Mia.id }).ok).toBe(false);
    expect(op({ op: "person" }).ok).toBe(false);
    expect(op({ op: "put", detail: { type: "email", value: "mia@example.com", for: Mia.id } }).ok).toBe(true);
  });

  it("tells a connection below the minor only the person's own details, with no people, no person's id and no receipt of a person's", () => {
    const ana: Detail = { id: "d-abcdefghij", type: "email", value: "ana@example.com", primary: true, at: NOW };
    const list: Detail[] = [ana, { id: "d-bcdefghijk", type: "id", value: "P7654321", label: "Passport", for: Mia.id, primary: true, at: NOW }];
    const pushed = {
      type: "details",
      details: list,
      people: [Mia],
      receipt: { change: "kept", id: "d-bcdefghijk", type: "id", for: Mia.id, turn: "t1" },
    } satisfies DetailsFrame;
    const older = forMinor(pushed, PEOPLE_MINOR - 1);
    expect(older).toEqual({ type: "details", details: [ana] });
    expect(JSON.stringify(older)).not.toContain("Mia");
    expect(JSON.stringify(older)).not.toContain("P7654321");
    // a connection of the minor is told everything, and a receipt of the person's own detail is kept for the older one
    expect(forMinor(pushed, PEOPLE_MINOR)).toEqual(pushed);
    const own = { type: "details", details: [ana], receipt: { change: "kept", id: "d-abcdefghij", type: "email", turn: "t1" } } satisfies DetailsFrame;
    expect(forMinor(own, PEOPLE_MINOR - 1)).toEqual(own);
    const answer = { type: "details", opId: "o1", id: Mia.id, details: list, people: [Mia] } satisfies DetailsFrame;
    expect(forMinor(answer, PEOPLE_MINOR - 1)).toEqual({ type: "details", opId: "o1", details: [ana] });
  });
  describe("the value they took out, and a name as they said it", () => {
    // a digest for the test, of the shape the edge's is: the mark's own key and the value's form
    const digest: ValueDigest = async (salt, form) => {
      let hash = 2166136261;
      for (const char of `${salt}\n${form}`) {
        hash = Math.imul(hash ^ (char.codePointAt(0) ?? 0), 16777619) >>> 0;
      }
      return `${hash.toString(36)}${form.length}`.padEnd(22, "x");
    };
    const email: Detail = { id: "d-aaaaaaaaaa", type: "email", value: "Jordan.Old@Acme.test", label: "Work", primary: true, at: 1 };
    const Salt = "AAAAAAAAAAAAAAAAAAAAAA";

    it("makes the mark of a value from its form alone, whatever the label, type, case or punctuation, and never holds the value", async () => {
      const mark = await valueGone([], email, undefined, 9, Salt, digest);
      expect(mark).toMatchObject({ what: "Work email", at: 9 });
      expect(mark?.key).not.toMatch(/jordan|acme/iu);
      expect(parseValueGone(mark?.key ?? "")).toMatchObject({ who: "", salt: Salt });
      const gone = [mark as Gone];
      expect(await removedValueMark(gone, undefined, { type: "email", value: "jordan.old@acme.TEST" }, digest)).toBe(mark);
      expect(await removedValueMark(gone, undefined, { type: "other", value: "<jordan.old@acme.test>" }, digest)).toBe(mark);
      expect(await removedValueMark(gone, undefined, { type: "email", value: "jordan.new@acme.test" }, digest)).toBeUndefined();
      // whose it is matters: the same text kept for a person they book for is another thing
      expect(await removedValueMark(gone, "p-bbbbbbbbbb", email, digest)).toBeUndefined();
      // a value taken out again is one mark, renewed
      expect((await valueGone(gone, email, undefined, 12, "BBBBBBBBBBBBBBBBBBBBBB", digest))?.key).toBe(mark?.key);
      // a value too short to name anything has no mark, and a phone number is its digits
      expect(removedValueForm("other", "Q1")).toBeUndefined();
      expect(await valueGone([], { type: "other", value: "Q1" }, undefined, 9, Salt, digest)).toBeUndefined();
    });

    it("tells two values the same detail only when they are exact, and holds a removed value in a broader form that two real values never share", async () => {
      // the same number written with its country, in any punctuation, is one detail; a national form, or another number that ends alike, is not
      const international = ["+1 (555) 010-0123", "+1.555.010.0123", "001 555 010 0123", "+15550100123"];
      expect(new Set(international.map((value) => sameValueKey("phone", value)))).toEqual(new Set(["+15550100123"]));
      expect(sameValueKey("phone", "５５５ ０１０ ０１２３")).toBe("5550100123");
      // the trunk zero written after the country code is no part of the number: one number written both ways is one detail, and a number that differs by a digit is not
      const london = ["+44 7700 900123", "+44 07700 900123", "+44 (0)7700 900123", "0044 07700 900123", "+447700900123"];
      expect(new Set(london.map((value) => sameValueKey("phone", value)))).toEqual(new Set(["+447700900123"]));
      expect(new Set(["+33 6 12 34 56 78", "+33 (0)6 12 34 56 78", "+33 06 12 34 56 78"].map((value) => sameValueKey("phone", value))).size).toBe(1);
      expect(sameValueKey("phone", "+44 07700 900124")).not.toBe(sameValueKey("phone", "+44 7700 900123"));
      // a national number is still not the same as one with its country (rule 829)
      expect(sameValueKey("phone", "07700 900123")).not.toBe(sameValueKey("phone", "+44 7700 900123"));
      expect(sameValueKey("phone", "555-010-0123")).not.toBe(sameValueKey("phone", "+1 555 010 0123"));
      expect(sameValueKey("phone", "+44 20 7946 0958")).not.toBe(sameValueKey("phone", "+1 207 946 0958"));
      expect(sameValueKey("email", " <Mailto:Jo.Fake@Example.test> ".trim())).toBe(sameValueKey("email", "jo.fake@example.test"));
      expect(sameValueKey("address", "Unit 1/23 Fake St")).not.toBe(sameValueKey("address", "Unit 12/3 Fake St"));
      expect(sameValueKey("address", "Unit  1/23  FAKE St")).toBe(sameValueKey("address", "unit 1/23 fake st"));
      const keep = (type: Detail["type"], value: string): DetailChange => ({ op: "put", detail: { type, value } });
      expect(apply([], ...international.map((value) => keep("phone", value)))).toHaveLength(1);
      expect(apply([], keep("phone", "+44 20 7946 0958"), keep("phone", "+1 207 946 0958"))).toHaveLength(2);
      expect(apply([], keep("address", "Unit 1/23 Fake St"), keep("address", "Unit 12/3 Fake St"))).toHaveLength(2);
      // what was taken out is held in every written form of its last eight digits, and a different number is not
      const national: [string, string[]][] = [
        ["+1 (555) 010-0123", ["15550100123", "+1.555.010.0123", "555-010-0123", "(555) 010 0123", "001 555 010 0123"]],
        ["+44 7700 900123", ["07700 900123", "7700900123", "0044 7700 900123"]],
        ["+33 6 12 34 56 78", ["06 12 34 56 78", "+33 6 12 34 56 78", "0033 6 12 34 56 78"]],
        ["+61 412 345 678", ["0412 345 678", "412 345 678", "+61 412 345 678"]],
        ["+65 6123 4567", ["6123 4567", "6123-4567", "+65 61234567", "0065 6123 4567"]],
      ];
      for (const [removedValue, again] of national) {
        const removed = (await valueGone([], { type: "phone", value: removedValue, label: "Mobile" }, undefined, 9, Salt, digest)) as Gone;
        for (const value of again) {
          for (const type of ["phone", "other", "id"] as const) {
            expect([removedValue, value, type, (await removedValueMark([removed], undefined, { type, value }, digest)) === removed]).toEqual([
              removedValue,
              value,
              type,
              true,
            ]);
          }
        }
        expect(await removedValueMark([removed], undefined, { type: "phone", value: "+1 555 010 0999" }, digest)).toBeUndefined();
        // and the same when the number was kept under a catch-all type
        const inOther = (await valueGone([], { type: "other", value: removedValue }, undefined, 9, Salt, digest)) as Gone;
        expect(await removedValueMark([inOther], undefined, { type: "phone", value: again[0] as string }, digest)).toBe(inOther);
      }
      expect(heldValueKey("phone", "+1 (555) 010-0123")).toBe(removedValueForm("other", "001 555 010 0123"));
      // a short number is held as it is, and a text value by its letters and digits
      expect(heldValueKey("phone", "+44 1234")).not.toBe(heldValueKey("phone", "1234"));
      expect(heldValueKey("id", "X-1234 567")).toBe(heldValueKey("other", "x1234567"));
    });

    it("holds a put of the removed value under any label even with --other, and lets only the person (the app) or their word (--back) put it back", async () => {
      const mark = (await valueGone([], email, undefined, 9, Salt, digest)) as Gone;
      const gone = [{ key: "d::email", what: "Work email", at: 9 }, mark];
      const putBack: DetailChange = { op: "put", detail: { type: "other", value: email.value, label: "Old work" } };
      expect(heldDetail(gone, putBack, true, {}, mark)).toMatchObject({ ok: false, code: "taken_out", what: "Work email", value: true });
      expect(heldDetail(gone, putBack, true, { other: true }, mark)).toMatchObject({ code: "taken_out", value: true });
      expect(heldDetail(gone, putBack, false, { other: true }, mark)).toMatchObject({ code: "taken_out", value: true });
      expect(heldDetail(gone, putBack, true, { back: true }, mark)).toBeUndefined();
      expect(heldDetail(gone, putBack, true, { app: true }, mark)).toBeUndefined();
      // another email of the kind is for --other to release, as before
      const another: DetailChange = { op: "put", detail: { type: "email", value: "jordan.new@acme.test" } };
      expect(heldDetail(gone, another, true, {})).toMatchObject({ code: "taken_out" });
      expect(heldDetail(gone, another, true, { other: true })).toBeUndefined();
      // the mark of a value goes with the person's or their word's keeping it again, and nothing else clears it
      expect(goneAfterChange(gone, putBack, [], [], 10, { app: true }, { matched: mark })).toEqual([gone[0]]);
      expect(goneAfterChange(gone, putBack, [], [], 10, { back: true }, { matched: mark })).toEqual([gone[0]]);
      expect(goneAfterChange(gone, putBack, [], [], 10, { other: true }, { matched: mark })).toEqual(gone);
    });

    it("marks the value the person takes out, by a removal or by giving the detail another value in the app, and by a command's removal its value alone; no other change marks it", async () => {
      const taken = (await valueGone([], email, undefined, 9, Salt, digest)) as Gone;
      const removed = goneAfterChange([], { op: "remove", id: email.id }, [email], [], 9, { app: true }, { taken });
      expect(removed.map((each) => each.key)).toEqual(["d::email", taken.key]);
      // `sylo details remove`: the value is marked, the kind is not, so a new one of it is kept as a replacement
      expect(goneAfterChange([], { op: "remove", id: email.id }, [email], [], 9, {}, { taken })).toEqual([taken]);
      const edit: DetailChange = { op: "put", id: email.id, detail: { type: "email", value: "jordan.new@acme.test", label: "Work" } };
      expect(goneAfterChange([], edit, [email], [], 9, { app: true }, { taken }).map((each) => each.key)).toEqual([taken.key]);
      expect(goneAfterChange([], edit, [email], [], 9, { other: true }, { taken })).toEqual([]);
    });

    it("keeps the two marks of each of thirty removals, so the newest sixty stand and the oldest past them go", async () => {
      let gone: Gone[] = [];
      const kept: Detail[] = [];
      for (let n = 0; n < 31; n++) {
        const who: BookFor = {
          id: `p-${String.fromCharCode(97 + (n % 26))}aaaaaaaa${String.fromCharCode(97 + Math.floor(n / 26))}`,
          name: `Person ${n}`,
          at: 1,
        };
        const detail: Detail = {
          id: `d-aaaaaaaa${String.fromCharCode(97 + Math.floor(n / 26))}${String.fromCharCode(97 + (n % 26))}`,
          type: "phone",
          value: `+1 555 010 ${String(1000 + n)}`,
          for: who.id,
          primary: true,
          at: 1,
        };
        kept.push(detail);
        const taken = await valueGone(gone, detail, who, n, `${String.fromCharCode(65 + n)}AAAAAAAAAAAAAAAAAAAA`, digest);
        gone = goneAfterChange(gone, { op: "remove", id: detail.id }, [detail], [who], n, { app: true }, taken === undefined ? {} : { taken });
        if (n === 29) {
          // thirty removals: a kind and a value each, none yet dropped
          expect(gone).toHaveLength(60);
          expect(gone.filter((mark) => mark.key.startsWith("v:"))).toHaveLength(30);
          expect(gone[0]?.at).toBe(0);
        }
      }
      // the thirty-first pushes out the oldest two
      expect(gone).toHaveLength(60);
      expect(gone[0]?.at).toBe(1);
      expect(readGoneList(gone)).toEqual(gone);
      expect(readGoneList([...gone, { key: "d::email", what: "email", at: 99 }])).toHaveLength(60);
    });

    it("lets go of the marks of a person's details when the person is taken away, and keeps the marks of everyone else", () => {
      const priya: BookFor = { id: "p-aaaaaaaaaa", name: "Priya Nair", at: 1 };
      const gone: Gone[] = [
        { key: `d:${priya.id}:phone`, what: "Mobile phone of Priya Nair", at: 5 },
        { key: `v:${priya.id}:${Salt}.${"c".repeat(22)}`, what: "Mobile phone of Priya Nair", at: 5 },
        { key: "d::email", what: "Work email", at: 6 },
        { key: `v::${Salt}.${"d".repeat(22)}`, what: "Work email", at: 6 },
      ];
      expect(goneAfterPerson(gone, { op: "person_remove", id: priya.id }, [priya], 9).map((mark) => mark.what)).toEqual([
        "Work email",
        "Work email",
        "Priya Nair",
      ]);
    });

    it("tells a detail's kind by its label and type, so a list of what was taken out does not read 'Work; Work'", () => {
      const named = (type: Detail["type"], label?: string) =>
        goneAfterChange(
          [],
          { op: "remove", id: "d-aaaaaaaaaa" },
          [{ ...email, type, ...(label === undefined ? { label: undefined } : { label }) } as Detail],
          [],
          9,
          { app: true },
        )[0]?.what;
      expect(named("email", "Work")).toBe("Work email");
      expect(named("phone", "Work phone")).toBe("Work phone");
      expect(named("id", "Passport")).toBe("Passport");
      expect(named("email")).toBe("email");
    });

    it("keeps a name only as the person said it: whole in a message, never a part of a longer word, and a guessed part waits for their word", () => {
      const said = ["My wife is Priya Nair, and my mom is Linda Reyes. And my brother Dan is younger than me."];
      expect(nameAsSaid("Dan", said)).toBe(true);
      expect(nameAsSaid("priya  nair", said)).toBe(true);
      expect(nameAsSaid("Linda Reyes", said)).toBe(true);
      expect(nameAsSaid("Dan Reyes", said)).toBe(false);
      expect(nameAsSaid("Dani", said)).toBe(false);
      expect(nameAsSaid("Jord", ["My friend Jordan"])).toBe(false);
      expect(nameAsSaid("Jordan", ["My friend Jordan's birthday"])).toBe(true);
      expect(nameAsSaid("李明", ["哥哥李明"])).toBe(true);
      expect(phraseStandsIn("jordan blake", "dan")).toBe(false);
      // a part of a name they did not say waits for their word: it counts only as put to them in the question they answered, never as a word they said of anyone else
      expect(wordsSaid("Dan Reyes", said, [])).toBe(false);
      expect(wordsSaid("Dan Reyes", ["My mom is Linda Reyes.", "Add my brother Dan"], [])).toBe(false);
      expect(wordsSaid("Dan Park", said, [])).toBe(false);
      expect(wordsSaid("Dan Park", ["yes"], ["Is it Dan Park?"])).toBe(true);
      expect(wordsSaid("Dan Reyes", ["yes, Reyes"], ["Is Dan's surname Reyes?"])).toBe(true);
      expect(wordsSaid("Dan Reyes", ["yes"], ["Is Dan's surname Reyes?"])).toBe(true);
      // the part they said whole stands as it is; the context cannot vouch for a word it does not hold
      expect(wordsSaid("Dan Reyes", ["my brother Dan"], ["Is his surname Park?"])).toBe(false);
      expect(wordsSaid("Dan Reyes", ["my brother Dan"], ["Is his surname Reyesco?"])).toBe(false);
      expect(wordsSaid("Priya Nair", said, [])).toBe(true);
    });
  });
});

describe("the stretches a text is read as for a removed value (valueSpans)", () => {
  const forms = (text: string): string[] => (valueSpans(text) ?? []).map((span) => span.form);
  const at = (text: string, form: string): string[] =>
    (valueSpans(text) ?? []).filter((span) => span.form === form).map((span) => text.slice(span.start, span.end));

  it("reads an id, a phone number, an email and an address as their hold forms, where they stand in the text", () => {
    expect(at("save my passport number C83920174, it expires 2030", "c83920174")).toEqual(["C83920174"]);
    expect(at("it is AB 12 34 56 C on the card", "ab123456c")).toEqual(["AB 12 34 56 C"]);
    expect(at("text me on +44 (0)7700 900-123 please", heldValueKey("phone", "+44 7700 900123"))).toContain("7700 900-123");
    expect(at("write to <Ana@Example.com>.", "ana@example.com")).toEqual(["Ana@Example.com"]);
    expect(at("Flat 3, 12 Baker Street, London", heldValueKey("address", "Flat 3, 12 Baker Street, London"))).toEqual(["Flat 3, 12 Baker Street, London"]);
    // every form a removed value is held to is among a text's that writes it
    for (const [type, value] of [
      ["id", "C83920174"],
      ["phone", "07700 900123"],
      ["email", "ana@example.com"],
      ["birthday", "1990-05-01"],
    ] as const) {
      expect(forms(`they said ${value} yesterday`)).toContain(removedValueForm(type, value));
    }
  });

  it("reads no stretch without a digit, nor one too short to name anything, and gives up on a text too full of numbers", () => {
    expect(valueSpans("we adopted a beagle from the shelter in June")).toEqual([]);
    expect(forms("go 3")).toEqual([]);
    expect(valueSpans(Array.from({ length: 900 }, (_, n) => `${n} ${n + 1}`).join(" "))).toBeUndefined();
    expect((valueSpans(Array.from({ length: 50 }, (_, n) => `${n}`).join(" ")) ?? []).length).toBeLessThanOrEqual(MOST_SPANS);
  });

  it("says which values a read finds once they are taken out: one with a digit, or an email address", () => {
    expect(valueFoundInText("id", "C83920174")).toBe(true);
    expect(valueFoundInText("email", "ana@example.com")).toBe(true);
    expect(valueFoundInText("address", "12 Baker Street")).toBe(true);
    expect(valueFoundInText("name", "Hamed Ahmadi")).toBe(false);
    expect(valueFoundInText("id", "Q1")).toBe(false);
  });
});
