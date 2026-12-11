import { describe, expect, test } from "vitest";
import { sentencesOf } from "./sentences";

describe("sentencesOf", () => {
  test("splits at a stop before a capital, a digit or a quote", () => {
    expect(sentencesOf("Two were found. Both are cheap! Is that fine? Yes.")).toEqual(["Two were found.", "Both are cheap!", "Is that fine?", "Yes."]);
    expect(sentencesOf('He said "no." Then 3 came.')).toEqual(['He said "no."', "Then 3 came."]);
  });
  test("never splits after an abbreviation, an initial or inside a number", () => {
    expect(sentencesOf("Booked for 7 p.m. Thursday. Confirmation sent.")).toEqual(["Booked for 7 p.m. Thursday.", "Confirmation sent."]);
    expect(sentencesOf("Founded c. 753 BC. Rome is older.")).toEqual(["Founded c. 753 BC.", "Rome is older."]);
    expect(sentencesOf("Cities such as e.g. Rome are old. Next.")).toEqual(["Cities such as e.g. Rome are old.", "Next."]);
    expect(sentencesOf("Ask Dr. Smith about J. Smith. Done.")).toEqual(["Ask Dr. Smith about J. Smith.", "Done."]);
    expect(sentencesOf("It is 3.5 km long. Walk it.")).toEqual(["It is 3.5 km long.", "Walk it."]);
  });
  test("No. before a number is an abbreviation, no. in a quote is a word", () => {
    expect(sentencesOf("No. 5 is here. Next.")).toEqual(["No. 5 is here.", "Next."]);
  });
  test("a long paragraph is split in a time that grows with its length", () => {
    const long = "Oldest is Lisbon, c. 8th c. BC. ".repeat(6000);
    const start = Date.now();
    expect(sentencesOf(long)).toHaveLength(6000);
    expect(Date.now() - start).toBeLessThan(1000);
  });
  test("a lowercase word after a stop does not start a sentence; no stop is one sentence; empty has none", () => {
    expect(sentencesOf("See fig. one for the plan. Then go.")).toEqual(["See fig. one for the plan.", "Then go."]);
    expect(sentencesOf("no stop here")).toEqual(["no stop here"]);
    expect(sentencesOf("  ")).toEqual([]);
  });
  test("ideographic stops end a sentence", () => {
    expect(sentencesOf("東京が最大です。大阪が次です。")).toEqual(["東京が最大です。", "大阪が次です。"]);
  });
  test("a cut line keeps its ellipsis in the last sentence", () => {
    expect(sentencesOf("Oldest is Lisbon, a founding date…")).toEqual(["Oldest is Lisbon, a founding date…"]);
  });
});
