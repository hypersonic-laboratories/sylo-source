import { describe, expect, it } from "vitest";

import { doneWords, pastOf } from "./step-tense.ts";

describe("a finished step says what it did", () => {
  it("puts the leading -ing verb in the past, keeping the rest and the capital", () => {
    expect(doneWords("Reading your travel facts", "en")).toBe("Read your travel facts");
    expect(doneWords("Searching flights on tap.pt", "en")).toBe("Searched flights on tap.pt");
    expect(doneWords("Checking fares on aircanada.com", "en")).toBe("Checked fares on aircanada.com");
    expect(doneWords("Comparing 3 fares", "en")).toBe("Compared 3 fares");
    expect(doneWords("Planning your Saturday", "en")).toBe("Planned your Saturday");
    expect(doneWords("Copying the notes", "en")).toBe("Copied the notes");
    expect(doneWords("Playing the clip", "en")).toBe("Played the clip");
    expect(doneWords("Writing the summary", "en")).toBe("Wrote the summary");
    expect(doneWords("Using your saved card details", "en")).toBe("Used your saved card details");
    expect(doneWords("Adding it to Notes", "en")).toBe("Added it to Notes");
    expect(doneWords("Setting up the reminder", "en")).toBe("Set up the reminder");
    expect(doneWords("opening the page", "en")).toBe("opened the page");
  });

  it("leaves words alone when it can't be sure: no -ing verb first, a noun that only looks like one, a vowel stem it has no rule for", () => {
    for (const words of ["Home airport YYZ", "Aisle seat", "Morning flights only", "Parking near the hotel", "Something went wrong", "Skiing trips", "Thing"]) {
      expect(doneWords(words, "en")).toBe(words);
    }
    expect(pastOf("king")).toBeUndefined();
    expect(pastOf("string")).toBeUndefined();
  });

  it("keeps every other language's words as they were", () => {
    expect(doneWords("Buscando vuelos", "es")).toBe("Buscando vuelos");
    expect(doneWords("항공편 검색 중", "ko")).toBe("항공편 검색 중");
    // an English label in a Korean or Spanish app is left too: an unchanged label is never wrong
    expect(doneWords("Checking fares", "ko")).toBe("Checking fares");
    expect(doneWords("Checking fares", "en-GB")).toBe("Checked fares");
  });
});
