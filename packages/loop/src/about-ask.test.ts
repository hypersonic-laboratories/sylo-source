import { describe, expect, test } from "vitest";
import { isAboutAsk } from "./about-ask.ts";

const ERRANDS = ["compare the Pixel 10 and iPhone 17 cameras", "what are Notion's main features?", "remind me to call mom at 6"];

describe("an ask about your Sylo itself", () => {
  test("what it is, how it differs and what it keeps are asks about it; an errand is not", () => {
    expect(isAboutAsk("what are your main features and how are you different from Muse?")).toBe(true);
    expect(isAboutAsk("is my data private? are you open source?")).toBe(true);
    for (const errand of ERRANDS) {
      expect(isAboutAsk(errand)).toBe(false);
    }
  });
});
