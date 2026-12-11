import { describe, expect, it } from "vitest";
import { isTaskEmoji, MAX_TASK_EMOJI } from "./task-emoji.ts";

const cp = (...points: number[]) => String.fromCodePoint(...points);
const SEARCH = cp(0x1f50e);
const PLANE = cp(0x2708, 0xfe0f);
const PLATE = cp(0x1f37d, 0xfe0f);
const WOMAN_TECHNOLOGIST = cp(0x1f469, 0x1f3fd, 0x200d, 0x1f4bb);
const PORTUGAL = cp(0x1f1f5, 0x1f1f9);
const KEYCAP_ONE = cp(0x31, 0xfe0f, 0x20e3);
const FAMILY = cp(0x1f468, 0x200d, 0x1f469, 0x200d, 0x1f467, 0x200d, 0x1f466);
// the flag of England: a black flag and tag characters, which draw nothing of their own
const TAG_FLAG = cp(0x1f3f4, 0xe0067, 0xe0062, 0xe0065, 0xe006e, 0xe0067, 0xe007f);

describe("a task's emoji (client protocol, rule 692)", () => {
  it("takes one emoji, joined sequences, flags and keycaps included", () => {
    for (const emoji of [SEARCH, PLANE, PLATE, WOMAN_TECHNOLOGIST, PORTUGAL, KEYCAP_ONE, FAMILY]) {
      expect(isTaskEmoji(emoji), emoji).toBe(true);
    }
  });

  it("refuses white space, control and hidden characters and combining marks that draw over the title or carry data", () => {
    // a space, a newline, a zero-width space and non-joiner, a line separator, a combining stroke, the grapheme joiner, a hidden selector, a text selector
    const tails = [0x20, 0x0a, 0x200b, 0x200c, 0x2028, 0x0336, 0x034f, 0xe0100, 0xfe0e].map((point) => cp(point));
    for (const emoji of ["", ...tails.map((tail) => `${SEARCH}${tail}`), TAG_FLAG]) {
      expect(isTaskEmoji(emoji), JSON.stringify(emoji)).toBe(false);
    }
    expect(isTaskEmoji(SEARCH.repeat(MAX_TASK_EMOJI))).toBe(true);
    expect(isTaskEmoji(SEARCH.repeat(MAX_TASK_EMOJI + 1))).toBe(false);
    expect(isTaskEmoji("\uD83D")).toBe(false);
  });
});
