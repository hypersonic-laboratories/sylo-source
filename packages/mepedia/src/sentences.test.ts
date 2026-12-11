import { describe, expect, test } from "vitest";
import { citationsIn, plainSentence, sentenceSpans, splitSentences, withoutCitations } from "./sentences.ts";

describe("sentences", () => {
  test("end at . ! or ?, and keep the footnotes written straight after them", () => {
    const marks = ["[^b]", "[^c]"].join("");
    expect(splitSentences(`Mira moved to Porto.[^a] She paints watercolours!${marks} Does she sail? Yes`)).toEqual([
      "Mira moved to Porto.[^a]",
      `She paints watercolours!${marks}`,
      "Does she sail?",
      "Yes",
    ]);
  });

  test("take a closing quote or bracket with the full stop", () => {
    expect(splitSentences('She said "no." Then she left.')).toEqual(['She said "no."', "Then she left."]);
    expect(splitSentences("It rained (a lot.) We stayed in.")).toEqual(["It rained (a lot.)", "We stayed in."]);
  });

  test("do not end at an abbreviation or an initial", () => {
    expect(splitSentences("She met Dr. Okafor, e.g. at work. Then J. R. Lind arrived.")).toEqual([
      "She met Dr. Okafor, e.g. at work.",
      "Then J. R. Lind arrived.",
    ]);
    expect(splitSentences("She works at Lumen Inc.")).toEqual(["She works at Lumen Inc."]);
  });

  test("need white space after the boundary, so a decimal or a domain is one sentence", () => {
    expect(splitSentences("It cost 2.50 at example.com. Fine.")).toEqual(["It cost 2.50 at example.com.", "Fine."]);
  });

  test("are spans into the text, with no white space at either end", () => {
    const text = "  One.  Two.[^a]\nThree  ";
    expect(sentenceSpans(text).map((span) => text.slice(span.start, span.end))).toEqual(["One.", "Two.[^a]", "Three"]);
    expect(sentenceSpans("   ")).toEqual([]);
  });
});

describe("citations", () => {
  test("are every [^ref] in order, repeats kept", () => {
    expect(citationsIn("A.[^n1] B [^n2] C.[^n1] [^ not one] [^]")).toEqual(["n1", "n2", "n1"]);
  });

  test("come out of a value with the white space made single", () => {
    expect(withoutCitations("Product  designer [^n1] and writer [^n2]")).toBe("Product designer and writer");
  });

  test("and wikilink brackets come out of a sentence as a preview shows it", () => {
    expect(plainSentence("Mira founded [[org/lumen-works|Lumen Works]] with [[person/tomas-reed]].[^n1]")).toBe(
      "Mira founded Lumen Works with person/tomas-reed.",
    );
  });
});

describe("sentences in other scripts", () => {
  // Each once ran its whole paragraph together as one sentence, so forgetting one note cut every other sentence beside it.
  test("end at an ideographic full stop or a full-width mark, with no space after", () => {
    // biome-ignore lint/security/noSecrets: Chinese and Japanese prose, which reads as random to the check.
    expect(splitSentences("她住在里斯本。[^n2]她有狼疮。[^n1]真的吗？是的！")).toEqual(["她住在里斯本。[^n2]", "她有狼疮。[^n1]", "真的吗？", "是的！"]);
    // biome-ignore lint/security/noSecrets: Chinese and Japanese prose, which reads as random to the check.
    expect(splitSentences("「行こう。」彼は言った。")).toEqual(["「行こう。」", "彼は言った。"]);
  });

  test("end at a danda, an Arabic question mark or an ellipsis, followed by white space", () => {
    expect(splitSentences("वह लिस्बन में रहती है।[^n2] उसे ल्यूपस है।[^n1]")).toEqual(["वह लिस्बन में रहती है।[^n2]", "उसे ल्यूपस है।[^n1]"]);
    expect(splitSentences("هل هي مريضة؟ نعم.")).toEqual(["هل هي مريضة؟", "نعم."]);
    expect(splitSentences("She paused… Then she left.")).toEqual(["She paused…", "Then she left."]);
  });

  test("end after an abbreviation when a footnote follows it, since a footnote closes a claim", () => {
    expect(splitSentences("She works at Acme Inc.[^n1] She lives in Lisbon.[^n2]")).toEqual(["She works at Acme Inc.[^n1]", "She lives in Lisbon.[^n2]"]);
  });
});
