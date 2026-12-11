import { describe, expect, test } from "vitest";
import { foldForSearch, MAX_FOLDED, rankedByQuery, searchTerms } from "./note-search.ts";

const note = (id: number, text: string, more: { at?: number; importance?: number; changed?: number; lastSeen?: number; about?: string[] } = {}) => ({
  id,
  at: more.at ?? id * 1000,
  text,
  ...(more.importance === undefined ? {} : { importance: more.importance }),
  ...(more.changed === undefined ? {} : { changed: more.changed }),
  ...(more.lastSeen === undefined ? {} : { lastSeen: more.lastSeen }),
  ...(more.about === undefined ? {} : { about: more.about.map((name) => ({ name })) }),
});

describe("note search terms", () => {
  test("folds case, accents and apostrophes", () => {
    expect(foldForSearch("Sister’s CAFÉ Müller o'clock")).toBe("sister cafe muller oclock");
  });

  test("is the protocol's fold: accents of Latin letters go, the marks that make another letter stay", () => {
    expect(foldForSearch("Ärztin Café")).toBe("arztin cafe");
    // A dakuten or a vowel sign makes another letter: がっこう and かっこう, and the Hindi words kal and kul, stay apart.
    expect(foldForSearch("がっこう")).not.toBe(foldForSearch("かっこう"));
    expect(foldForSearch("कल")).not.toBe(foldForSearch("कुल"));
    expect(foldForSearch("किताब")).toBe("किताब");
  });

  test("cuts a line that folds to many characters", () => {
    expect(foldForSearch("\ufdfa".repeat(5000)).length).toBe(MAX_FOLDED);
    expect(foldForSearch("ﷺ")).toHaveLength(18);
  });

  test("splits a query into its words, once each, without little words", () => {
    expect(searchTerms("When is my sister's birthday? Birthday!")).toEqual(["sister", "birthday"]);
    expect(searchTerms("Dr Lind,")).toEqual(["dr", "lind"]);
  });

  test("leaves out single letters unless they are all that is left", () => {
    expect(searchTerms("e dentist")).toEqual(["dentist"]);
    expect(searchTerms("e the")).toEqual(["e"]);
    expect(searchTerms("e")).toEqual(["e"]);
  });

  test("keeps every word when nothing else is left, and none for no words", () => {
    expect(searchTerms("the of")).toEqual(["the", "of"]);
    expect(searchTerms("  ?! ")).toEqual([]);
  });
});

describe("ranking notes by a query", () => {
  test("finds a note holding some of the words", () => {
    const notes = [note(1, "My sister's birthday is June 3"), note(2, "Call the plumber")];
    expect(rankedByQuery(notes, "sister birthday", 10).map((each) => each.id)).toEqual([1]);
  });

  test("puts the notes holding more of the words first", () => {
    const notes = [note(1, "Birthday cake order"), note(2, "Sister birthday dinner"), note(3, "Sister lives in Porto")];
    expect(rankedByQuery(notes, "sister birthday", 10).map((each) => each.id)).toEqual([2, 3, 1]);
  });

  test("then those that matter more, then the more recently said, then the newest kept", () => {
    const notes = [
      note(1, "Dentist Monday", { importance: 0.4 }),
      note(2, "Dentist Tuesday", { importance: 0.9 }),
      note(3, "Dentist Wednesday", { importance: 0.4, lastSeen: 99_000 }),
      note(4, "Dentist Thursday", { importance: 0.4 }),
    ];
    expect(rankedByQuery(notes, "dentist", 10).map((each) => each.id)).toEqual([2, 3, 4, 1]);
  });

  test("a long word finds the other forms of the word, so allergies finds allergic and allergy", () => {
    const notes = [
      note(1, "Mira is allergic to shellfish."),
      note(2, "Mira is allergic to penicillin."),
      note(3, "Mira has a mild allergy to cats"),
      note(4, "Mira likes allegories"),
    ];
    expect(
      rankedByQuery(notes, "allergies", 10)
        .map((each) => each.id)
        .sort(),
    ).toEqual([1, 2, 3]);
    expect(
      rankedByQuery(notes, "allergic", 10)
        .map((each) => each.id)
        .sort(),
    ).toEqual([1, 2, 3]);
    // a short word stays exact: "art" is not "artist", and "lind" is not "lindqvist" beyond its start
    expect(rankedByQuery([note(1, "Mira is an artist")], "arty", 10)).toEqual([]);
  });

  test("matches at the start of a word, never inside one", () => {
    const notes = [note(1, "Party at nine"), note(2, "Art class on Monday"), note(3, "Lindqvist is the dentist")];
    expect(rankedByQuery(notes, "art", 10).map((each) => each.id)).toEqual([2]);
    expect(rankedByQuery(notes, "lind", 10).map((each) => each.id)).toEqual([3]);
    expect(rankedByQuery(notes, "ist", 10)).toEqual([]);
    // A lone letter with other words doesn't score everywhere.
    expect(rankedByQuery(notes, "e dentist", 10).map((each) => each.id)).toEqual([3]);
  });

  test("keeps kana and Devanagari letters apart, and finds unspaced scripts anywhere", () => {
    const notes = [note(1, "がっこうへ行く"), note(2, "かっこうが鳴く"), note(3, "किताब पढ़ना"), note(4, "कुल तीन")];
    expect(rankedByQuery(notes, "がっこう", 10).map((each) => each.id)).toEqual([1]);
    expect(rankedByQuery(notes, "かっこう", 10).map((each) => each.id)).toEqual([2]);
    expect(rankedByQuery(notes, "行く", 10).map((each) => each.id)).toEqual([1]);
    expect(rankedByQuery(notes, "कुल", 10).map((each) => each.id)).toEqual([4]);
  });

  test("matches a subject's name, and keeps to the limit", () => {
    const notes = [note(1, "Birthday Friday", { about: ["Ana"] }), note(2, "Lunch with Ana"), note(3, "Ana moved")];
    expect(rankedByQuery(notes, "ana", 2).map((each) => each.id)).toEqual([3, 2]);
    expect(rankedByQuery(notes, "", 10)).toEqual([]);
    expect(rankedByQuery(notes, "ana", 0)).toEqual([]);
  });
});
