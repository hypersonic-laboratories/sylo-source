// biome-ignore-all lint/security/noSecrets: sentences in Chinese and Japanese, not secrets.

import { growth } from "@sylo/growth";
import { describe, expect, test } from "vitest";
import { MAX_FACT_POINTS, notOneFact, sentencesIn, sentencesOf } from "./note-fact.ts";

describe("sentencesIn", () => {
  test("counts the sentences of the words", () => {
    expect(sentencesIn("You live in Oakland")).toBe(1);
    expect(sentencesIn("You live in Oakland.")).toBe(1);
    expect(sentencesIn("You live in Oakland. You like soju.")).toBe(2);
    expect(sentencesIn("Is it true? Yes! Fine.")).toBe(3);
    expect(sentencesIn('He said "stop." Then left.')).toBe(2);
    expect(sentencesIn("Tu vis à Oakland. Él vive en Madrid. 3 amigos.")).toBe(3);
  });

  test("does not end a sentence at an abbreviation, an initial, a number or a line break", () => {
    expect(sentencesIn("Dr. Reyes is your dentist.")).toBe(1);
    expect(sentencesIn("You live at 12 Telegraph Ave. Oakland is the city.")).toBe(1);
    expect(sentencesIn("J. Smith is your landlord, with Mrs. Smith.")).toBe(1);
    expect(sentencesIn("Your rent is 2.400 a month.")).toBe(1);
    expect(sentencesIn("Gate code 4521\nLeft door")).toBe(1);
    expect(sentencesIn("U.S. citizen")).toBe(1);
  });
});

describe("notOneFact", () => {
  test("says why words are not one fact, and nothing for one that is", () => {
    expect(notOneFact("You live in Oakland.")).toBeUndefined();
    expect(notOneFact("You live in Oakland. You like soju.")).toEqual({ sentences: 2 });
    expect(notOneFact("x".repeat(MAX_FACT_POINTS))).toBeUndefined();
    expect(notOneFact("x".repeat(MAX_FACT_POINTS + 1))).toEqual({ points: MAX_FACT_POINTS + 1 });
  });

  test("takes a date, a title, a quote and a short form of address for one fact", () => {
    for (const text of [
      "Your anniversary is Oct. 3",
      "Your birthday is Sept. 5, 1990",
      "Lt. Col. Harris is your neighbour",
      "Rev. Kim runs the choir",
      "You work at Acme Corp. in Oakland",
      "You teach Vol. 2 of the course",
      'Your favourite quote is "Stay hungry. Stay foolish."',
    ]) {
      expect(sentencesIn(text), text).toBe(1);
    }
  });

  test("still counts two sentences, in a script that writes no space after the end", () => {
    expect(sentencesIn("You live in Oakland. You like soju.")).toBe(2);
    expect(sentencesIn("你住在奥克兰。你喜欢烧酒。")).toBe(2);
  });

  test("reads the length first and a long text without a pause", () => {
    // A wall-clock bound measures the runner's load, not the growth, so `growth` reads each text at a length (ten times over) and at ten times it, in the same process, which is the
    // same total work if the cost is linear: the ratio is about 1 for a linear read and about 10 for a quadratic one, and is bounded well between.
    const grows = (what: string, read: (scale: number) => void): void => {
      const { small, large, ratio } = growth((scale) => () => read(scale), 10);
      expect(ratio, `${what}: ${small} ms at 10 times a size (ten times over), ${large} ms at 100`).toBeLessThan(4);
    };
    const pathological = (scale: number) => `${"a".repeat(1000 * scale)}${" . A".repeat(250 * scale)}`;
    expect(notOneFact(pathological(1))).toEqual({ points: [...pathological(1)].length });
    grows("the length first", (scale) => notOneFact(pathological(scale)));
    grows("a long text", (scale) => sentencesIn(`${"a".repeat(100 * scale)}${" . A".repeat(50 * scale)}`));
  }, 120_000);

  test("takes a closing bracket, a quote or an emoji after a wide stop for the end of one fact", () => {
    for (const text of ["「おはよう。」と言うのが好きです", '他说："我很好。"', "寿司が好きです。😊"]) {
      expect(sentencesIn(text), text).toBe(1);
    }
    expect(sentencesIn("東京に住んでいます。会社は渋谷です。")).toBe(2);
  });
});

describe("sentencesOf", () => {
  test("cuts words where sentencesIn counts a sentence, and keeps an abbreviation or a quote whole", () => {
    const boots =
      "LUCKMP splurges: leather boots from a high-end Italian designer, $500. I also got a pack of graphic tees from H&M for $20 but that was nothing";
    expect(sentencesOf(boots)).toEqual([
      "LUCKMP splurges: leather boots from a high-end Italian designer, $500.",
      "I also got a pack of graphic tees from H&M for $20 but that was nothing",
    ]);
    for (const text of ["Dr. Lee is my dentist", 'she said "go. Now" and left', "one fact only"]) {
      expect(sentencesOf(text), text).toEqual([text]);
      expect(sentencesOf(text).length).toBe(sentencesIn(text));
    }
    expect(sentencesOf("東京に住んでいます。会社は渋谷です。")).toEqual(["東京に住んでいます。", "会社は渋谷です。"]);
  });
});
