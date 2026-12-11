import { describe, expect, it } from "vitest";

import { PICTURE_JUDGE_INSTRUCTION, pictureJudgeFromEnv, verdictOf } from "./picture-judge.ts";

describe("the picture judge", () => {
  it("reads yes and no, whatever the case or the words after, and nothing else", () => {
    expect(verdictOf("Yes.")).toBe(true);
    expect(verdictOf(" no, it is a logo")).toBe(false);
    expect(verdictOf("Maybe")).toBeUndefined();
    expect(verdictOf("")).toBeUndefined();
  });

  it("is built only where the endpoint and the key are set", () => {
    expect(pictureJudgeFromEnv({}, undefined, undefined)).toBeUndefined();
    expect(pictureJudgeFromEnv({ MODEL_BASE_URL: "https://models.example/api/v1", OPENROUTER_API_KEY: "sk-test" }, undefined, undefined)).toBeTypeOf(
      "function",
    );
  });

  it("names a logo, a card of words and a stock picture as no", () => {
    expect(PICTURE_JUDGE_INSTRUCTION).toMatch(/logo/u);
    expect(PICTURE_JUDGE_INSTRUCTION).toMatch(/mostly words/u);
    expect(PICTURE_JUDGE_INSTRUCTION).toMatch(/stock/u);
  });
});
