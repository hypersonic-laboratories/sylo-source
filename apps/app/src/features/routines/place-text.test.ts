// Where the person is, on the Morning plan's page (client protocol, rule 994): what the editor takes as a place.
import { describe, expect, it } from "vitest";

import { isPlaceText, typedPlace } from "./place-text";

describe("a place the person types", () => {
  it("is trimmed and its spaces made one, and nothing for an empty one", () => {
    expect(typedPlace("  Lisbon ,   Portugal ")).toBe("Lisbon , Portugal");
    expect(typedPlace("   ")).toBeUndefined();
    expect(typedPlace("")).toBeUndefined();
  });

  it("is a name: letters, marks, digits, spaces and a few marks, 80 characters at most", () => {
    for (const place of ["Lisbon, Portugal", "São Paulo", "Coeur d'Alene, Idaho", "Xi’an", "東京", "Washington (DC)"]) {
      expect(isPlaceText(place), place).toBe(true);
    }
    for (const place of ["<b>Lisbon</b>", "Lisbon\nPortugal", "a".repeat(81), "https://example.com"]) {
      expect(isPlaceText(place), place).toBe(false);
    }
  });
});
