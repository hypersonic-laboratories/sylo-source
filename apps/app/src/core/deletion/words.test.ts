// A hold that ends without a deletion always has something to say, in plain words (the screen shows it; it never just resets).
import { describe, expect, test } from "vitest";

import { DELETION_WORDS, problemWords } from "./words.ts";

describe("problemWords", () => {
  test("says something for every way asking can end without a deletion, but a check the person cancelled", () => {
    for (const problem of [
      "unavailable",
      "keys_moving",
      "no_device",
      "unverified",
      "deletion_started",
      "unreachable",
      "unavailable_here",
      "failed",
      "anything_else",
    ]) {
      expect(problemWords(problem)).toEqual(expect.stringMatching(/\S/));
    }
    expect(problemWords("cancelled")).toBeUndefined();
  });

  test("a device with no account to delete from says so, and a cancelled check has its own words for the screen", () => {
    expect(problemWords("unavailable_here")).toContain("isn't available on this device");
    expect(DELETION_WORDS.checkCancelled).toContain("nothing was deleted");
  });
});
