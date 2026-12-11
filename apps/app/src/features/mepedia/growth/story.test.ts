// The sentence under the header: counted, never asked of a model; zero, one and many in every period.
import { describe, expect, it } from "vitest";

import { type Mode, periodAt } from "./periods";
import { NAMED, storyOf, storyText } from "./story";

const NOW = new Date(2026, 9, 24, 15, 30).getTime();
const MIDDLE = new Date(2026, 8, 9, 12).getTime();
const say = (mode: Mode, when: number, facts: number, top: { name: string; n: number }[] = [], newPages = 0) =>
  storyText(storyOf({ period: periodAt(mode, when, NOW), now: NOW, facts, top, newPages }));

describe("the story", () => {
  it("says the facts, what they were mostly about and the new pages", () => {
    expect(
      say(
        "week",
        NOW,
        33,
        [
          { name: "Car search", n: 12 },
          { name: "Mill Road", n: 8 },
        ],
        1,
      ),
    ).toBe("I learned 33 things about you this week, mostly about Car search and Mill Road, and started 1 new page.");
  });

  it("says one fact in the singular and names its page", () => {
    expect(say("day", NOW, 1, [{ name: "Dr Osei", n: 1 }])).toBe("I learned 1 thing about you today, about Dr Osei.");
    expect(say("day", NOW, 1)).toBe("I learned 1 thing about you today.");
  });

  it("says plural new pages and leaves the clause out where there are none", () => {
    expect(say("month", MIDDLE, 12, [{ name: "Lisbon trip", n: 9 }], 3)).toBe(
      "I learned 12 things about you in September, mostly about Lisbon trip, and started 3 new pages.",
    );
    expect(say("month", MIDDLE, 12, [{ name: "Lisbon trip", n: 9 }], 0)).toBe("I learned 12 things about you in September, mostly about Lisbon trip.");
  });

  it("says including, not mostly, when the named pages hold under half the facts", () => {
    expect(
      say("week", NOW, 20, [
        { name: "Ana", n: 3 },
        { name: "Sam", n: 2 },
      ]),
    ).toBe("I learned 20 things about you this week, including Ana and Sam.");
  });

  it("names at most two pages, and none where nothing is about a page", () => {
    const top = [
      { name: "A", n: 5 },
      { name: "B", n: 4 },
      { name: "C", n: 3 },
    ];
    expect(NAMED).toBe(2);
    expect(say("week", NOW, 12, top)).toBe("I learned 12 things about you this week, mostly about A and B.");
    expect(say("week", NOW, 12, [], 2)).toBe("I learned 12 things about you this week and started 2 new pages.");
  });

  it("says nothing new yet in a period that is still going, and nothing new in one that is over", () => {
    expect(say("day", NOW, 0)).toBe("I haven't learned anything new about you today yet.");
    expect(say("week", NOW, 0)).toBe("I haven't learned anything new about you this week yet.");
    expect(say("week", new Date(2026, 9, 14, 12).getTime(), 0)).toBe("I learned nothing new about you last week.");
    expect(say("month", MIDDLE, 0)).toBe("I learned nothing new about you in September.");
    expect(say("year", new Date(2025, 4, 5).getTime(), 0)).toBe("I learned nothing new about you in 2025.");
    expect(say("day", new Date(2026, 9, 12, 12).getTime(), 0)).toBe("I learned nothing new about you that day.");
  });

  it("covers every period", () => {
    expect(say("day", new Date(2026, 9, 12, 12).getTime(), 4, [{ name: "Ana", n: 3 }])).toBe("I learned 4 things about you that day, mostly about Ana.");
    expect(say("week", new Date(2026, 8, 2, 12).getTime(), 9, [{ name: "Ana", n: 9 }], 1)).toBe(
      "I learned 9 things about you that week, mostly about Ana, and started 1 new page.",
    );
    expect(say("year", NOW, 1204, [{ name: "Ana", n: 700 }], 14)).toBe(
      "I learned 1,204 things about you this year, mostly about Ana, and started 14 new pages.",
    );
  });

  it("is Sylo's first person, and says a past period as that day or that week", () => {
    for (const mode of ["day", "week", "month", "year"] as const) {
      expect(say(mode, NOW, 5, [{ name: "Ana", n: 5 }], 1)).toMatch(/^I learned /u);
      expect(say(mode, NOW, 0)).toMatch(/^I /u);
    }
    expect(say("week", new Date(2026, 8, 2, 12).getTime(), 143)).toBe("I learned 143 things about you that week.");
    expect(say("month", new Date(2025, 10, 9).getTime(), 21)).toBe("I learned 21 things about you in November 2025.");
    expect(say("day", NOW, 21)).toBe("I learned 21 things about you today.");
  });

  it("never calls the being an agent, an assistant or a bot", () => {
    const all = [0, 1, 2, 40].flatMap((facts) =>
      (["day", "week", "month", "year"] as const).flatMap((mode) =>
        [NOW, MIDDLE].map((when) => say(mode, when, facts, facts > 0 ? [{ name: "Ana", n: facts }] : [], facts > 1 ? 2 : 0)),
      ),
    );
    for (const words of all) expect(words).not.toMatch(/\b(agent|assistant|bot)\b/i);
  });

  it("marks the numbers and the pages as the parts to see", () => {
    const parts = storyOf({ period: periodAt("week", NOW, NOW), now: NOW, facts: 3, top: [{ name: "Ana", n: 3 }], newPages: 1 });
    expect(parts.filter((part) => part.strong).map((part) => part.text)).toEqual(["3 things", "Ana", "1 new page"]);
  });
});
