import { estimateTokens, fitTokens } from "@sylo/protocol/tokens";
import { describe, expect, test } from "vitest";
import { TEMPLATE_TOKENS } from "./prompt-measure.ts";
import { CALIBRATION, TEMPLATE_MEASURED } from "./tokens.fixture.ts";

const utf8 = new TextEncoder();

describe("the estimate against DeepSeek V4.1's tokenizer", () => {
  test.each(CALIBRATION.map((sample) => [`${sample.kind}/${sample.name}`, sample] as const))("never counts %s low", (_, sample) => {
    expect(estimateTokens(sample.text)).toBeGreaterThanOrEqual(sample.tokens);
  });

  test("keeps a margin on every English sample, and stays within 1.7 times the count, so the limit still means something", () => {
    for (const sample of CALIBRATION.filter((candidate) => candidate.kind !== "script")) {
      const ratio = estimateTokens(sample.text) / sample.tokens;
      expect(ratio, sample.name).toBeGreaterThanOrEqual(1.05);
      expect(ratio, sample.name).toBeLessThanOrEqual(1.7);
    }
  });

  test("the samples are real counts: no count is past one token per byte", () => {
    for (const sample of CALIBRATION) {
      expect(sample.tokens, sample.name).toBeLessThanOrEqual(utf8.encode(sample.text).length);
    }
  });

  test("the chat template's allowance covers its measured size with a fifth to spare", () => {
    expect(TEMPLATE_TOKENS).toBeGreaterThanOrEqual(Math.ceil(TEMPLATE_MEASURED * 1.2));
  });
});

describe("estimateTokens", () => {
  test("weighs ASCII text, digits, and other code points by their UTF-8 bytes", () => {
    expect(estimateTokens("")).toBe(0);
    expect(estimateTokens("abcdefghij")).toBe(4);
    expect(estimateTokens("2026")).toBe(4);
    expect(estimateTokens("é")).toBe(2);
    expect(estimateTokens("你")).toBe(3);
    expect(estimateTokens("🦔")).toBe(4);
  });
});

describe("fitTokens", () => {
  test("keeps a text that fits", () => {
    expect(fitTokens("one\ntwo", 3)).toBe("one\ntwo");
  });

  test("cuts at the end of the last line that fits", () => {
    const text = "first line\nsecond line\nthird line";
    const cut = fitTokens(text, 8);
    expect(cut).toBe("first line\nsecond line");
    expect(estimateTokens(cut)).toBeLessThanOrEqual(8);
  });

  test("cuts a single line between code points, never inside a surrogate pair", () => {
    expect(fitTokens("abcdefghij", 2)).toBe("abcde");
    expect(fitTokens("🦔🦔🦔", 9)).toBe("🦔🦔");
    expect(fitTokens("anything", 0)).toBe("");
  });
});
