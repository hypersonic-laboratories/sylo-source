import { personalityProblem } from "@sylo/protocol/client/session";
import { describe, expect, test } from "vitest";
import { defaultPersonality } from "./personality.ts";

describe("the default personality", () => {
  test("is one a profile frame can carry, so it never breaks the frame that tells it", () => {
    expect(personalityProblem(defaultPersonality())).toBeUndefined();
  });

  test("has no em dash, as the rules it sits under ask", () => {
    expect(defaultPersonality()).not.toContain("—");
  });
});
