// The confirmation of leaving anyway (./words.ts `anywayLines`): a kept key rotation's stake is said wherever one is kept, whatever stopped
// the leave, since leaving anyway erases it.
import { describe, expect, it } from "vitest";
import { SERVER_WORDS } from "./words.ts";

describe("the confirmation of leaving anyway", () => {
  it("says the keys go and how the account is used again, and no rotation where none is kept", () => {
    expect(SERVER_WORDS.anywayLines("none")).toEqual([SERVER_WORDS.anywayKeys, SERVER_WORDS.anywayAccount]);
  });

  it("says a kept rotation's stake whatever stopped the leave: new words never shown, among the others", () => {
    const lines = SERVER_WORDS.anywayLines("new_words");
    expect(lines).toHaveLength(3);
    expect(lines[2]).toBe(SERVER_WORDS.anywayRotation("new_words"));
    expect(lines[2]).toMatch(/never shown to you\. .*can’t be opened again, from any device\./);
    for (const stake of ["typed", "no_wrap", "unknown"] as const) {
      expect(SERVER_WORDS.anywayLines(stake).at(-1)).toBe(SERVER_WORDS.anywayRotation(stake));
    }
  });
});
