import { describe, expect, test } from "vitest";
import { noteFold, repeatsKept } from "./intake.ts";

const kept = [noteFold("The locker code is A4")];

describe("a failed note add that shows no step", () => {
  test("the fact the turn's keepFact kept, quoted, unquoted or with more words, is hidden", () => {
    expect(repeatsKept("sylo note add --text 'The locker code is A4'", kept)).toBe(true);
    expect(repeatsKept("sylo note add The locker code is A4", kept)).toBe(true);
    expect(repeatsKept('sylo note add --text="The locker code is A4" --importance high', kept)).toBe(true);
  });

  test("another fact, one fact of two, or another command still shows", () => {
    expect(repeatsKept("sylo note add --text 'Mira lives in Lisbon'", kept)).toBe(false);
    expect(repeatsKept("sylo note add --text 'The locker code is A4' --text 'Mira lives in Lisbon'", kept)).toBe(false);
    expect(repeatsKept("sylo note search --query locker", kept)).toBe(false);
    expect(repeatsKept("sylo note add --text 'The locker code is A4'", [])).toBe(false);
  });
});
