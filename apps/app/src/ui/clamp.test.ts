import { describe, expect, it } from "vitest";

import { clampLimit, clip, clusters, cutIndices, endedAt, holds, wordsOf } from "./clamp.ts";
import { engineClamp, layText } from "./engineClamp.ts";

// The app's types have no Node: read files the way the other app tests do.
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const { readFileSync } = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };

/** What the native clamp view draws (the reference engine), in a platform `cols` characters wide. */
const clamp = engineClamp;
const lay = layText;

describe("where a clamped text may end", () => {
  it("is the end of a word: before a space, never inside an English word", () => {
    expect(cutIndices("a small hedgehog reading")).toEqual([1, 7, 16]);
    expect(cutIndices("hello")).toEqual([]);
    expect(cutIndices("  spaced   out ")).toEqual([8, 14]);
  });

  it("is between any two letters of a script with no spaces, and never inside a letter", () => {
    expect(cutIndices("日本語の文章")).toEqual([1, 2, 3, 4, 5]);
    expect(cutIndices("ภาษาไทย").length).toBeGreaterThan(0);
    // an emoji family (one letter, 8 UTF-16 units), a flag, a skin tone and a letter with its accent are each one cut-less letter
    const family = "👨‍👩‍👧";
    expect(cutIndices(`日${family}本`)).toEqual([1, 1 + family.length]);
    expect(clusters("🇯🇵🇺🇸")).toEqual(["🇯🇵", "🇺🇸"]);
    expect(clusters("👍🏽")).toEqual(["👍🏽"]);
    expect(clusters("éa")).toEqual(["é", "a"]);
  });

  it("allows a cut inside a very long run (a web address) at a letter, and in no short word", () => {
    const url = "https://example.com/a/very/long/path/to/somewhere";
    const cuts = cutIndices(`see ${url} now`);
    expect(cuts).toContain(3);
    expect(cuts.filter((i) => i > 4 && i < 4 + url.length).length).toBeGreaterThan(10);
    expect(cutIndices("hedgehogs")).toEqual([]);
  });

  it("keeps the words of the most that fits (the next place a cut may fall would not fit)", () => {
    const title = "patch of autumn leaves, rolling hills, soft and warm light all through the long afternoon";
    for (let cols = 12; cols <= 34; cols++) {
      const shown = clamp(title, cols, 2);
      if (shown === title) continue;
      const cuts = cutIndices(title);
      const at = cuts.find((i) => endedAt(title, i) === shown) as number;
      const more = cuts.find((i) => i > at);
      if (more !== undefined) expect(lay(endedAt(title, more), cols).length, `${cols} columns: ${shown}`).toBeGreaterThan(2);
    }
  });

  it("bounds the text to what the lines can hold, at a whole code point", () => {
    // 6 lines of 300 px at 15 px type hold at most 600 units, whatever the letters; a 30 KB email is cut to that
    const max = holds(6, 300, 15);
    expect(max).toBeGreaterThan(300);
    expect(max).toBeLessThan(1000);
    const email = "word ".repeat(6000);
    expect(clip(email, max).length).toBe(max);
    expect(clip("short", max)).toBe("short");
    // a surrogate pair is never cut in half
    expect(clip("ab😀cd", 3)).toBe("ab");
    expect(clip("ab😀cd", 4)).toBe("ab😀");
    // and the work after it does not grow with the text
    expect(cutIndices(clip(email, max)).length).toBeLessThan(max);
  });

  it("keeps the platform's own clamp for a text whose box hugs it, so a status never ends short of its pill", () => {
    expect(
      clampLimit({ children: "Searching the web for “xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx”", numberOfLines: 1, fillLine: true }),
    ).toBeUndefined();
    expect(clampLimit({ children: "a title", numberOfLines: 1, fillLine: false })).toBe(1);
  });

  it("is asked for by the pill's name, its status and the twin that sizes its glass", () => {
    const here = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");
    expect(here("../fx/ShimmerText.tsx").match(/\bfillLine\b/g)?.length).toBe(2);
    expect(here("../features/chat/ChatHeader.tsx").match(/\bfillLine\b/g)?.length).toBe(2);
  });

  it("clamps at a word only a text that may: plain words, one line or more, a tail ellipsis, and never a selectable one (what is copied is the text)", () => {
    expect(clampLimit({ children: "a title", numberOfLines: 1 })).toBe(1);
    expect(clampLimit({ children: "a title", numberOfLines: 2 })).toBe(2);
    expect(clampLimit({ children: "a title", numberOfLines: 3, ellipsizeMode: "tail" })).toBe(3);
    expect(clampLimit({ children: "a title" })).toBeUndefined();
    expect(clampLimit({ children: "a title", numberOfLines: 0 })).toBeUndefined();
    expect(clampLimit({ children: "a title", numberOfLines: 1, ellipsizeMode: "clip" })).toBeUndefined();
    expect(clampLimit({ children: "a title", numberOfLines: 1, ellipsizeMode: "middle" })).toBeUndefined();
    expect(clampLimit({ children: "a title", numberOfLines: 2, selectable: true })).toBeUndefined();
    expect(clampLimit({ children: "a title", numberOfLines: 1, selectable: true })).toBeUndefined();
    expect(clampLimit({ children: "a title", numberOfLines: 2, selectable: false })).toBe(2);
    expect(clampLimit({ children: "a title", numberOfLines: 1, adjustsFontSizeToFit: true })).toBeUndefined();
    // a text of plain parts is its words joined; a nested text or element keeps the platform's clamp
    expect(clampLimit({ children: ["Replying to: ", "a title"], numberOfLines: 1 })).toBe(1);
    expect(clampLimit({ children: ["a ", { type: "span" }], numberOfLines: 1 })).toBeUndefined();
  });

  it("joins the plain parts of a text, and nothing else", () => {
    expect(wordsOf("one")).toBe("one");
    expect(wordsOf(["Replying to: ", "title", 2, null, false, undefined])).toBe("Replying to: title2");
    expect(wordsOf(["a", {}])).toBeUndefined();
    expect(wordsOf(7)).toBe("7");
    expect(wordsOf(undefined)).toBeUndefined();
    expect(wordsOf({})).toBeUndefined();
  });

  it("ends a text with a closing ellipsis, dropping the punctuation that hung on the last word", () => {
    expect(endedAt("a small hedgehog, reading", 17)).toBe("a small hedgehog…");
    expect(endedAt("one two", 3)).toBe("one…");
  });
});

describe("a cut of one line that keeps little of it (a short word before a long run)", () => {
  it("has more places to cut with each tier, and none inside an ordinary word", () => {
    const code = "Invoice INV-2026-10-31-ACME-CORPORATION-0001";
    const words = cutIndices(code, 0);
    const seams = cutIndices(code, 1);
    expect(seams.length).toBeGreaterThan(words.length);
    // tier 1 cuts after a "-"
    expect(seams.some((i) => code[i - 1] === "-")).toBe(true);
    expect(cutIndices("A cozy hedgehog curled up", 2)).toEqual(cutIndices("A cozy hedgehog curled up", 0));
    expect(cutIndices("Re: Supercalifragilisticexpialidociousness", 2).length).toBeGreaterThan(
      cutIndices("Re: Supercalifragilisticexpialidociousness", 1).length,
    );
  });
});
