import { describe, expect, it } from "vitest";

import { canWriteAgain, type SentFailure, unwrittenWords } from "./phrases";

const CODES: readonly SentFailure[] = ["nothing_heard", "too_large", "too_long", "unavailable", "busy", "day_limit", "invalid", "offline", "unsupported"];

describe("a take that could not be written down", () => {
  it("always says plainly that the recording is kept", () => {
    for (const code of CODES) {
      expect(unwrittenWords(code)).toMatch(/Your recording is kept\.$/u);
    }
  });

  it("offers another try only where one could work", () => {
    expect(CODES.filter(canWriteAgain)).toEqual(["nothing_heard", "unavailable", "busy", "offline"]);
  });
});
