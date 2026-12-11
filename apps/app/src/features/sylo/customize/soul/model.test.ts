// The Soul editor's rules: what a typed text becomes, what Save sends, and what the editor says under the field.
import { personalityProblem } from "@sylo/protocol/client/session";
import { describe, expect, it } from "vitest";

import { MAX_PERSONALITY_TOKENS, previewOf, soulView, toSend, typed } from "./model.ts";

const DEFAULT = "You're warm and kind.\n- Just help.";

describe("typing", () => {
  it("makes every break a line feed and a tab a space, and drops what the wire would refuse", () => {
    expect(typed("a\r\nb\rc d e\tf")).toBe("a\nb\nc\nd\ne f");
    expect(typed("a\u0007b\u0085c‮d​e")).toBe("abcde");
    expect(typed("a‍b")).toBe("a‍b");
  });

  it("keeps a space typed at the end, and never cuts a text at the limit: past it, the editor says so", () => {
    expect(typed("warm ")).toBe("warm ");
    const over = "x".repeat(900);
    expect(typed(over)).toBe(over);
  });
});

describe("what Save sends", () => {
  it("sends the text trimmed, and nothing for a blank one", () => {
    expect(toSend("  Very terse.\n", DEFAULT)).toBe("Very terse.");
    expect(toSend(" \n ", DEFAULT)).toBeUndefined();
  });

  it("sends null for the default, so a person on it stays on it, however it is written down", () => {
    expect(toSend(DEFAULT, DEFAULT)).toBeNull();
    expect(toSend(`${DEFAULT}\n\n`, DEFAULT)).toBeNull();
  });
});

describe("the editor's view", () => {
  it("saves only a change that isn't blank, and not while a save is on its way", () => {
    expect(soulView("Very terse.", DEFAULT, DEFAULT, false).canSave).toBe(true);
    expect(soulView(DEFAULT, DEFAULT, DEFAULT, false).canSave).toBe(false);
    expect(soulView("  ", DEFAULT, DEFAULT, false)).toMatchObject({ canSave: false, blank: true });
    expect(soulView("Very terse.", DEFAULT, DEFAULT, true).canSave).toBe(false);
    // back to the default from the person's own text is a change
    expect(soulView(DEFAULT, "Very terse.", DEFAULT, false).canSave).toBe(true);
  });

  it("offers Reset to default while the field isn't the default", () => {
    expect(soulView("Very terse.", "Very terse.", DEFAULT, false).canReset).toBe(true);
    expect(soulView(DEFAULT, "Very terse.", DEFAULT, false).canReset).toBe(false);
  });

  it("says how full the text is only once it gets long, and never past the limit", () => {
    expect(soulView("x".repeat(100), "", DEFAULT, false)).toMatchObject({ full: undefined, over: undefined });
    expect(soulView("x".repeat(600), "", DEFAULT, false)).toMatchObject({ full: 75, over: undefined, canSave: true });
    expect(soulView("x".repeat(800), "", DEFAULT, false)).toMatchObject({ full: 100, over: undefined, canSave: true });
  });

  it("refuses a text past the limit and says by about how many characters, by that text's own weight", () => {
    expect(soulView("x".repeat(801), "", DEFAULT, false)).toMatchObject({ full: undefined, over: 3, canSave: false });
    expect(soulView("가".repeat(100), "", DEFAULT, false)).toMatchObject({ over: 7, canSave: false });
  });
});

// What the editor lets through is exactly what the server takes (rule 615), in any script.
describe("the editor's limit and the wire's are one", () => {
  const edge = (unit: string): { fits: string; over: string } => {
    let fits = "";
    for (;;) {
      const next = `${fits}${unit}`.trimEnd();
      if (personalityProblem(next) !== undefined) return { fits, over: next };
      fits = next;
    }
  };

  it.each([
    ["plain English", "Warm and kind, with plenty of care in what they say. "],
    ["curly quotes", "Don\u2019t overthink it, and it\u2019s fine to be brief. "],
    ["French", "Sois chaleureux et tr\u00e8s gentil, \u00e0 l\u2019\u00e9coute. "],
    ["Korean", "가나다라마바사 "],
    ["emoji", "\u{1F994}\u{1F496} "],
  ])("%s: the longest text the server takes saves, and the next one doesn't", (_, unit) => {
    const { fits, over } = edge(unit);
    expect(soulView(fits, "", DEFAULT, false).canSave).toBe(true);
    expect(soulView(over, "", DEFAULT, false)).toMatchObject({ canSave: false, over: expect.any(Number) });
  });

  it("is 280 estimated tokens: 800 characters of plain English, fewer of anything that weighs more", () => {
    expect(MAX_PERSONALITY_TOKENS).toBe(280);
    expect(soulView("x".repeat(800), "", DEFAULT, false).canSave).toBe(true);
    expect(soulView("가".repeat(93), "", DEFAULT, false).canSave).toBe(true);
    expect(soulView("가".repeat(94), "", DEFAULT, false).canSave).toBe(false);
  });
});

describe("the card's preview", () => {
  it("makes a list dash an item with its own marker, drops the blank lines and keeps each line whole", () => {
    expect(previewOf("You're warm.\n\n- Be brief.\n* Be kind.\n• Be you.")).toEqual({
      blocks: [
        { kind: "p", text: "You're warm." },
        { kind: "li", text: "Be brief." },
        { kind: "li", text: "Be kind." },
        { kind: "li", text: "Be you." },
      ],
      more: 0,
    });
  });

  it("keeps a numbered item's number as its marker", () => {
    expect(previewOf("1. First\n2) Second")).toEqual({
      blocks: [
        { kind: "li", marker: "1.", text: "First" },
        { kind: "li", marker: "2.", text: "Second" },
      ],
      more: 0,
    });
  });

  it("shows a number of blocks and counts the rest, never cutting a line short", () => {
    const text = Array.from({ length: 12 }, (_, at) => `Line ${at + 1}.`).join("\n");
    const got = previewOf(text, 9);
    expect(got.blocks).toHaveLength(9);
    expect(got.blocks[8]).toEqual({ kind: "p", text: "Line 9." });
    expect(got.more).toBe(3);
  });
});
