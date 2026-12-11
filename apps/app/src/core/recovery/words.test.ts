import { ENGLISH_WORDS } from "@sylo/protocol/recovery-words";
import { describe, expect, it } from "vitest";
import { completed, partialWord, readWords, suggestions, tokensOf, WORD_COUNT, withWord } from "./words.ts";

const TWENTY_FOUR = ENGLISH_WORDS.slice(0, WORD_COUNT);

describe("reading the words the person typed", () => {
  it("takes 24 words in any case and spacing, joined by single spaces", () => {
    const typed = `  ${TWENTY_FOUR.slice(0, 12).join("  ").toUpperCase()}\n${TWENTY_FOUR.slice(12).join("\t")} `;
    expect(readWords(typed)).toEqual({ ok: true, words: TWENTY_FOUR.join(" ") });
  });

  it("drops the numbers of a written-down list and commas", () => {
    const numbered = TWENTY_FOUR.map((word, index) => `${index + 1}. ${word},`).join(" ");
    expect(readWords(numbered)).toEqual({ ok: true, words: TWENTY_FOUR.join(" ") });
    expect(tokensOf("1.abandon 2)ability 3 able")).toEqual(["abandon", "ability", "able"]);
  });

  it("completes a word from its first four letters or more, and no fewer", () => {
    expect(completed("aban")).toBe("abandon");
    expect(completed("abando")).toBe("abandon");
    expect(completed("act")).toBe("act");
    expect(completed("acto")).toBe("actor");
    expect(completed("aba")).toBeUndefined();
    expect(completed("abandonx")).toBeUndefined();
    expect(readWords(TWENTY_FOUR.map((word) => word.slice(0, 4)).join(" "))).toEqual({ ok: true, words: TWENTY_FOUR.join(" ") });
  });

  it("says how many words it read when there aren't 24, before looking at any word", () => {
    expect(readWords(TWENTY_FOUR.slice(0, 23).join(" "))).toEqual({ ok: false, problem: { kind: "count", count: 23 } });
    expect(readWords(`${TWENTY_FOUR.join(" ")} zzzz`)).toEqual({ ok: false, problem: { kind: "count", count: 25 } });
    expect(readWords("")).toEqual({ ok: false, problem: { kind: "count", count: 0 } });
  });

  it("names the first word that isn't in the list, numbered from 1", () => {
    const words = [...TWENTY_FOUR];
    words[4] = "qwerty";
    words[9] = "zzzz";
    expect(readWords(words.join(" "))).toEqual({ ok: false, problem: { kind: "unknown", index: 5, word: "qwerty" } });
  });
});

describe("helping the person type", () => {
  it("suggests the words a prefix begins, a few at most", () => {
    expect(suggestions("aba")).toEqual(["abandon"]);
    expect(suggestions("ab", 3)).toEqual(["abandon", "ability", "able"]);
    expect(suggestions("")).toEqual([]);
    expect(suggestions("qq")).toEqual([]);
  });

  it("finds the word being typed and puts a chosen one in its place", () => {
    expect(partialWord("abandon abil")).toBe("abil");
    expect(partialWord("abandon ")).toBe("");
    expect(withWord("abandon abil", "ability")).toBe("abandon ability ");
    expect(withWord("abandon ", "ability")).toBe("abandon ability ");
  });
});
