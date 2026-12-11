import { describe, expect, it } from "vitest";
import { emojiOf, graphemesOf, isOneEmoji } from "./task-emoji.ts";

const cp = (...points: number[]) => String.fromCodePoint(...points);
const SEARCH = cp(0x1f50e);

describe("the emoji `sylo task start` takes", () => {
  it("takes one emoji, joined sequences, flags and keycaps included", () => {
    const emojis = [
      SEARCH,
      cp(0x2708, 0xfe0f),
      cp(0x1f469, 0x1f3fd, 0x200d, 0x1f4bb),
      cp(0x1f1f5, 0x1f1f9),
      cp(0x31, 0xfe0f, 0x20e3),
      cp(0x1f468, 0x200d, 0x1f469, 0x200d, 0x1f467, 0x200d, 0x1f466),
    ];
    for (const emoji of emojis) {
      expect(isOneEmoji(emoji), emoji).toBe(true);
    }
  });

  it("is one emoji when a producer makes one: a word or two emoji are not", () => {
    expect(isOneEmoji("flights")).toBe(false);
    expect(isOneEmoji(SEARCH + SEARCH)).toBe(false);
    expect(isOneEmoji("a")).toBe(false);
  });
});

describe("the emoji a task is started with from what --emoji was given", () => {
  it("keeps one emoji as it is, with the white space around it taken off", () => {
    expect(emojiOf(SEARCH)).toBe(SEARCH);
    expect(emojiOf(` ${cp(0x2708, 0xfe0f)}\n`)).toBe(cp(0x2708, 0xfe0f));
    expect(emojiOf(cp(0x1f44d, 0x1f3fd))).toBe(cp(0x1f44d, 0x1f3fd));
  });

  it("keeps the first emoji of more than one, or of an emoji and words", () => {
    expect(emojiOf(SEARCH + SEARCH)).toBe(SEARCH);
    expect(emojiOf(`${cp(0x2708, 0xfe0f)} ${cp(0x1f3e8)}`)).toBe(cp(0x2708, 0xfe0f));
    expect(emojiOf(`flights ${SEARCH}`)).toBe(SEARCH);
  });

  it("reads the text presentation selector as the emoji one, which the wire takes", () => {
    expect(emojiOf(cp(0x2708, 0xfe0e))).toBe(cp(0x2708, 0xfe0f));
  });

  it("gives none for words, a lone skin tone, or an emoji with something hidden in its grapheme", () => {
    for (const text of ["flights", "x", ":mag:", "", "  ", cp(0x1f3fd), cp(0x1f50e, 0xe0100)]) {
      expect(emojiOf(text), text).toBeUndefined();
    }
  });

  it("keeps nothing that follows the emoji's grapheme", () => {
    expect(emojiOf(`${SEARCH}\u200b`)).toBe(SEARCH);
  });
});

describe("a text in graphemes", () => {
  it("keeps a joined emoji and a letter with its mark whole", () => {
    expect(graphemesOf(`a${cp(0x1f468, 0x200d, 0x1f469)}e\u0301`)).toEqual(["a", cp(0x1f468, 0x200d, 0x1f469), "e\u0301"]);
  });
});
