// What the page keeps while a routine's words are changed: plain steps over a draft, so each is tested without the app.
import { describe, expect, it } from "vitest";

import { canSave, draftOf, followed, isChanged, wordsChanged } from "./edit";

const DETAIL = { title: "Morning plan", instructions: "Say what is on" };

describe("a routine's draft", () => {
  it("starts from the routine's words, and an untitled routine starts with no title", () => {
    expect(draftOf(DETAIL)).toEqual({ title: "Morning plan", instructions: "Say what is on" });
    expect(draftOf({ title: "A routine", instructions: undefined })).toEqual({ title: "", instructions: "" });
  });

  it("says what changed: only the words that differ, ignoring the space round them", () => {
    const base = draftOf(DETAIL);
    expect(isChanged(base, base)).toBe(false);
    expect(isChanged({ ...base, title: " Morning plan " }, base)).toBe(false);
    expect(wordsChanged(base, base)).toEqual({});
    expect(wordsChanged({ ...base, instructions: " Say it kindly " }, base)).toEqual({ instructions: "Say it kindly" });
    expect(wordsChanged({ title: "Evening plan", instructions: "Say what is on" }, base)).toEqual({ title: "Evening plan" });
  });

  it("saves only with a title and words", () => {
    const base = draftOf(DETAIL);
    expect(canSave(base)).toBe(true);
    expect(canSave({ ...base, title: " " })).toBe(false);
    expect(canSave({ ...base, instructions: "" })).toBe(false);
  });
});

describe("a page left open while the routine changes elsewhere", () => {
  const ten = { ...DETAIL, root: "root-1" };
  const nine = { title: "Morning plan", instructions: "Say what is on, kindly", root: "root-2" };
  const start = { base: draftOf(ten), root: ten.root };

  it("follows the routine when the person has touched nothing, so Done has nothing to send and puts nothing back", () => {
    const next = followed(start, draftOf(ten), nine, false);
    expect(next).toEqual({ base: draftOf(nine), root: "root-2" });
    expect(isChanged(next?.base ?? draftOf(ten), next?.base ?? draftOf(ten))).toBe(false);
  });

  it("keeps what the person typed, which is measured against the page's own start", () => {
    const typed = { ...draftOf(ten), instructions: "Fix a typo" };
    expect(followed(start, typed, nine, false)).toBeUndefined();
    expect(isChanged(typed, start.base)).toBe(true);
    expect(wordsChanged(typed, start.base)).toEqual({ instructions: "Fix a typo" });
  });

  it("shows the routine as it is now once your Sylo refused the change as stale, and waits for a list that has moved", () => {
    const typed = { ...draftOf(ten), instructions: "Fix a typo" };
    expect(followed(start, typed, nine, true)).toEqual({ base: draftOf(nine), root: "root-2" });
    expect(followed(start, typed, ten, true)).toBeUndefined();
    expect(followed(start, draftOf(ten), { ...nine, instructions: undefined }, false)).toBeUndefined();
  });
});
