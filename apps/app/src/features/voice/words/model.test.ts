import { describe, expect, it } from "vitest";

import {
  addHeard,
  checkDraft,
  cleanDraft,
  EMPTY_DRAFT,
  heardIsWord,
  heardLine,
  heardTooMany,
  heardTwice,
  listFull,
  removeHeard,
  room,
  sameWords,
  shownWords,
  withoutWord,
  withWord,
  wordTooLong,
  wordTwice,
} from "./model";

describe("cleanDraft", () => {
  it("collapses spaces and drops empty, repeated and same-as-the-word spellings", () => {
    expect(cleanDraft({ word: "  Sylo   Pod ", heard: [" silo  pod", "", "SILO POD", "sylo pod", "sigh low pod"] })).toEqual({
      word: "Sylo Pod",
      heard: ["silo pod", "sigh low pod"],
    });
  });

  it("keeps only the first five spellings", () => {
    const heard = ["a", "b", "c", "d", "e", "f", "g"];
    expect(cleanDraft({ word: "Zed", heard }).heard).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("leaves out heard entirely when there is none", () => {
    expect(cleanDraft({ word: "Zed", heard: [] })).toEqual({ word: "Zed" });
  });
});

describe("checkDraft", () => {
  const list = [{ word: "Sylo", heard: ["silo"] }, { word: "Kubernetes" }];

  it("accepts a new word, cleaned", () => {
    expect(checkDraft(list, { word: " Mepedia ", heard: ["me pedia"] }).entry).toEqual({ word: "Mepedia", heard: ["me pedia"] });
  });

  it("says nothing of an empty word, and offers nothing to save", () => {
    expect(checkDraft(list, EMPTY_DRAFT)).toEqual({ empty: true });
    expect(checkDraft(list, { word: "   ", heard: ["x"] })).toEqual({ empty: true });
  });

  it("refuses a word already in the list, whatever its case or spacing", () => {
    expect(checkDraft(list, { word: "  sylo ", heard: [] }).problem).toEqual({ field: "word", words: wordTwice() });
    expect(checkDraft(list, { word: "KUBER NETES", heard: [] }).problem).toBeUndefined();
  });

  it("lets a word be edited into itself or a different case of itself", () => {
    expect(checkDraft(list, { word: "sylo", heard: ["silo", "sigh low"] }, "sylo").entry).toEqual({ word: "sylo", heard: ["silo", "sigh low"] });
  });

  it("refuses an edit into another entry's word", () => {
    expect(checkDraft(list, { word: "kubernetes", heard: [] }, "sylo").problem?.words).toBe(wordTwice());
  });

  it("holds a word to 40 characters, counting what a person sees", () => {
    expect(checkDraft(list, { word: "x".repeat(41), heard: [] }).problem?.words).toBe(wordTooLong());
    expect(checkDraft(list, { word: "x".repeat(40), heard: [] }).entry).toBeDefined();
    // 40 emoji are 80 UTF-16 units and still 40 characters
    expect(checkDraft(list, { word: "😀".repeat(40), heard: [] }).entry).toBeDefined();
    expect(checkDraft(list, { word: "ok", heard: ["y".repeat(41)] }).problem).toEqual({ field: "heard", words: wordTooLong() });
  });

  it("keeps at most a hundred words, but lets one of them be edited at the limit", () => {
    const full = Array.from({ length: 100 }, (_, i) => ({ word: `word${i}` }));
    expect(checkDraft(full, { word: "one more", heard: [] }).problem?.words).toBe(listFull());
    expect(checkDraft(full, { word: "Word 5", heard: [] }, "word5").entry).toBeDefined();
  });

  it("leaves what the protocol won't keep to the protocol", () => {
    expect(checkDraft(list, { word: "bad\u0007word", heard: [] }).problem?.words).toBeDefined();
  });
});

describe("addHeard", () => {
  const draft = { word: "Sylo", heard: ["silo"] };

  it("adds a cleaned spelling", () => {
    expect(addHeard(draft, "  sigh   low ").draft.heard).toEqual(["silo", "sigh low"]);
  });

  it("ignores an empty one without a word about it", () => {
    expect(addHeard(draft, "  ")).toEqual({ draft });
  });

  it("refuses a repeat, the word itself and a sixth", () => {
    expect(addHeard(draft, "SILO").problem?.words).toBe(heardTwice());
    expect(addHeard(draft, "sylo").problem?.words).toBe(heardIsWord());
    const five = { word: "Sylo", heard: ["a", "b", "c", "d", "e"] };
    expect(addHeard(five, "f")).toEqual({ draft: five, problem: { field: "heard", words: heardTooMany() } });
  });
});

describe("the list", () => {
  const list = [{ word: "Sylo", heard: ["silo"] }, { word: "alpha" }, { word: "Zed" }];

  it("removes a heard spelling by place", () => {
    expect(removeHeard({ word: "a", heard: ["x", "y", "z"] }, 1).heard).toEqual(["x", "z"]);
  });

  it("adds, replaces and removes by key", () => {
    expect(withWord(list, { word: "New" })).toHaveLength(4);
    expect(withWord(list, { word: "Sylo Pod", heard: ["silo pod"] }, "sylo")[0]).toEqual({ word: "Sylo Pod", heard: ["silo pod"] });
    expect(withoutWord(list, "alpha").map((each) => each.word)).toEqual(["Sylo", "Zed"]);
    expect(withoutWord(list, "nothing")).toEqual(list);
  });

  it("shows alphabetically without touching the list", () => {
    expect(shownWords(list).map((each) => each.word)).toEqual(["alpha", "Sylo", "Zed"]);
    expect(list[0]?.word).toBe("Sylo");
  });

  it("says an entry's spellings, and how much room is left", () => {
    expect(heardLine({ word: "Sylo", heard: ["silo", "sigh low"] })).toBe("silo, sigh low");
    expect(heardLine({ word: "Zed" })).toBe("");
    expect(room(list)).toBe(97);
    expect(room(Array.from({ length: 120 }, (_, i) => ({ word: String(i) })))).toBe(0);
    expect(sameWords(list, [...list])).toBe(true);
    expect(sameWords(list, list.slice(1))).toBe(false);
  });
});
