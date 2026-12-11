import { describe, expect, it } from "vitest";

// Two passing tests that quarantine.test.ts runs through Vitest with the patterns the CI uses, to prove they pick one test and leave the other.
describe("a fixture (with [brackets] and a dot.)", () => {
  it("is the quarantined one, with 'quotes', (parens) and a $ sign", () => {
    expect(1).toBe(1);
  });

  it("is the one that stays", () => {
    expect(2).toBe(2);
  });
});
