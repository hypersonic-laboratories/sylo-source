import { NAMING_REACH, namedBy, standsIn } from "@sylo/protocol/client/details";
import { describe, expect, it } from "vitest";
import { type MoveAsk, movable, moveRequest, readMoveAnswer, statesOwn } from "./details-move.ts";
import type { Note } from "./store.ts";

function note(id: number, text: string, about?: Note["about"], by: Note["by"] = "you", sources?: Note["sources"]): Note {
  return { id, text, version: 1, at: 0, by, ...(about === undefined ? {} : { about }), ...(sources === undefined ? {} : { sources }) } as Note;
}

const ASKS: MoveAsk[] = [
  { n: 1, text: "Phone number is +44 7700 900123", said: "my number is +44 7700 900123" },
  { n: 2, text: "Correo del trabajo: ana@work.example.com", said: "Correo del trabajo: ana@work.example.com" },
  { n: 3, text: "Born on 3 May 1990", said: "Born on 3 May 1990" },
  { n: 4, text: "Passport X1234567, renew in 2030", said: "Passport X1234567, renew in 2030" },
  { n: 5, text: "Card 4111 1111 1111 1111", said: "Card 4111 1111 1111 1111" },
  { n: 6, text: "Billing email is billing@example.net", said: "" },
];

describe("movable", () => {
  it("takes the person's own notes with an @ or five digits, and leaves notes about someone else", () => {
    expect(movable(note(1, "Phone number is +44 7700 900123"))).toBe(true);
    expect(movable(note(2, "Email ana@example.com"))).toBe(true);
    expect(movable(note(3, "Likes tea"))).toBe(false);
    expect(movable(note(4, "Mira's number is +44 7700 900456", [{ name: "Mira", kind: "person" }]))).toBe(false);
  });

  it("takes a note of yours only when it rests on the person's own message, and never an import", () => {
    const quoted = note(5, "Phone number is +44 7700 900123", undefined, "sylo", [{ source: "s-1", quote: "my number is +44 7700 900123" }]);
    expect(movable(quoted)).toBe(true);
    expect(movable(note(6, "Billing email is billing@example.net", undefined, "sylo", [{ source: "s-2" }]))).toBe(false);
    expect(movable(note(7, "Email ana@example.com", undefined, "import"))).toBe(false);
  });
});

describe("moveRequest", () => {
  it("sends the notes as data in one fenced block", () => {
    const request = moveRequest(ASKS.slice(0, 1));
    expect(request.user.startsWith("<notes>\n")).toBe(true);
    expect(request.user).not.toContain("my number");
    expect(request.system).not.toContain("+44");
  });
});

describe("readMoveAnswer", () => {
  it("keeps what stands in the note's own words and is of its type, in any language", () => {
    const raw = JSON.stringify({
      found: [
        { n: 1, type: "phone", value: "+44 7700 900123", says: "my number is", label: "Mobile", whole: true },
        { n: 2, type: "email", value: "ana@work.example.com", says: "Correo del trabajo", label: "Trabajo", whole: false },
        { n: 3, type: "birthday", value: "1990-05-03", whole: true },
        { n: 4, type: "id", value: "X1234567", says: "Passport", label: "Passport", whole: false },
        { n: 4, type: "other", value: "X1234567", label: "Account", whole: false },
      ],
    });
    // the words that name each value go with it, and the words they stand in, for the store's gate; `other` is no detail
    expect(readMoveAnswer(raw, ASKS).map(({ n, detail, whole, says }) => ({ n, detail, whole, says }))).toEqual([
      { n: 1, detail: { type: "phone", value: "+44 7700 900123", label: "Mobile" }, whole: true, says: "my number is" },
      { n: 2, detail: { type: "email", value: "ana@work.example.com", label: "Trabajo" }, whole: false, says: "Correo del trabajo" },
      { n: 3, detail: { type: "birthday", value: "1990-05-03" }, whole: true, says: "" },
      { n: 4, detail: { type: "id", value: "X1234567", label: "Passport" }, whole: false, says: "Passport" },
    ]);
    expect(readMoveAnswer(raw, ASKS)[0]?.quotes).toContain("my number is +44 7700 900123");
  });

  it("leaves out a value the note doesn't say, a card's number, an id without a label, a number not asked and a second answer for a note", () => {
    const raw = JSON.stringify({
      found: [
        { n: 1, type: "phone", value: "+44 7700 900999" },
        { n: 2, type: "email", value: "other@example.com" },
        { n: 4, type: "id", value: "X1234567" },
        { n: 5, type: "id", value: "4111 1111 1111 1111", label: "Card" },
        { n: 9, type: "phone", value: "+44 7700 900123" },
        { n: 3, type: "birthday", value: "1990-05-03" },
        { n: 3, type: "birthday", value: "1990-05-03" },
        { n: 1, type: "shoe size", value: "42" },
        { n: 6, type: "email", value: "billing@example.net", whole: true },
      ],
    });
    expect(readMoveAnswer(raw, ASKS).map((found) => found.n)).toEqual([3]);
    expect(readMoveAnswer("not json", ASKS)).toEqual([]);
  });

  it("archives a note only when little besides the detail is in it, whatever the model says", () => {
    const asks: MoveAsk[] = [{ n: 1, text: "My number is +44 7700 900123 and I am allergic to peanuts and shellfish", said: "+44 7700 900123" }];
    const raw = JSON.stringify({ found: [{ n: 1, type: "phone", value: "+44 7700 900123", whole: true }] });
    expect(readMoveAnswer(raw, asks)[0]?.whole).toBe(false);
  });
});

describe("statesOwn", () => {
  it("takes a birthday said of the person alone, and refuses one said of a relation or of a named person", () => {
    expect(statesOwn("birthday", "1990-05-03", "Your birthday is May 3, 1990.", ["Maya"])).toBe(true);
    expect(statesOwn("birthday", "1990-05-03", "my birthday is 3 May 1990", [])).toBe(true);
    // a name is mentioned whole: the brother "Dan" is not in the person's own "Jordan", nor "Ana" in "Banana"
    expect(statesOwn("birthday", "1990-04-09", "Jordan's birthday is Apr 9, 1990.", ["Dan"])).toBe(true);
    expect(statesOwn("name", "Jordan Blake", "Jordan's full name is Jordan Blake.", ["Dan", "Ana"])).toBe(true);
    expect(statesOwn("birthday", "--06-01", "Dan's birthday is June 1.", ["Dan"])).toBe(false);
    expect(statesOwn("birthday", "--05-03", "Your wife's birthday is May 3.", [])).toBe(false);
    expect(statesOwn("birthday", "--05-03", "my sister's birthday is May 3", [])).toBe(false);
    expect(statesOwn("birthday", "--06-01", "Maya's birthday is June 1.", ["Maya"])).toBe(false);
    expect(statesOwn("birthday", "--06-01", "maya\u2019s birthday is June 1.", ["Maya"])).toBe(false);
    expect(statesOwn("birthday", "--06-01", "Your birthday is May 3.", [])).toBe(false);
    expect(statesOwn("name", "Jack Kim", "Your legal name is Jack Kim.", ["Maya"])).toBe(true);
  });
});

describe("standsIn", () => {
  it("finds a phone number a note wrote nationally as written, or under a country code the note writes, and not another number", () => {
    expect(standsIn("phone", "555-010-0123", "Call me on 555-010-0123.")).toBe(true);
    expect(standsIn("phone", "06 12 34 56 78", "mon numéro est le 06 12 34 56 78")).toBe(true);
    expect(standsIn("phone", "+33 6 12 34 56 78", "mon numéro en France (+33) est le 06 12 34 56 78")).toBe(true);
    expect(standsIn("phone", "+1 555 010 0124", "Call me on 555-010-0123.")).toBe(false);
    // a country code the note does not write is not the note's to have
    expect(standsIn("phone", "+1 (555) 010-0123", "Call me on 555-010-0123.")).toBe(false);
    expect(standsIn("phone", "+33 6 12 34 56 78", "mon numéro est le 06 12 34 56 78")).toBe(false);
    expect(standsIn("phone", "+65 6123 4567", "my number is 6123 4567")).toBe(false);
  });
});

describe("namedBy", () => {
  const cue = "my email is";
  const value = "ana@example.com";
  /** A quote with `gap` characters between the naming words and the value (the words after the value, or before it, count the same). */
  const apart = (gap: number) => `${cue}${"x".repeat(gap)}${value}`;

  it("takes naming words up to the reach from the value, and not one character more, on either side", () => {
    expect(NAMING_REACH).toBe(48);
    expect(namedBy(cue, value, apart(NAMING_REACH))).toBe(true);
    expect(namedBy(cue, value, apart(NAMING_REACH + 1))).toBe(false);
    expect(namedBy(cue, value, apart(1000))).toBe(false);
    const after = `${value}${"x".repeat(NAMING_REACH)}${cue}`;
    expect(namedBy(cue, value, after)).toBe(true);
    expect(namedBy(cue, value, `${value}${"x".repeat(NAMING_REACH + 1)}${cue}`)).toBe(false);
  });

  it("takes the nearest place of the words when they or the value stand more than once", () => {
    expect(namedBy(cue, value, `${apart(1000)} ${cue} ${value}`)).toBe(true);
  });

  it("refuses words that are not in the quote, are the value alone or say nothing", () => {
    expect(namedBy("home address", value, apart(1))).toBe(false);
    expect(namedBy(value, value, value)).toBe(false);
    expect(namedBy(" ", value, apart(1))).toBe(false);
    expect(namedBy("x", value, "x ana@example.com")).toBe(false);
  });
});
