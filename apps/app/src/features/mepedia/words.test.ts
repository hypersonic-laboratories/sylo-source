// How long ago, the way a page's panel says it ("Last interaction 1h ago", "Refreshed 3 days ago"): never "yesterday" for a moment of today.
import { afterEach, describe, expect, it } from "vitest";

import { ago, factsSaidBy, factWords } from "./words";

describe("how long ago", () => {
  it("says minutes, then hours, for a moment of today, however late today it is", () => {
    const now = new Date(2026, 9, 15, 23, 50).getTime();
    expect(ago(now - 20_000, now)).toBe("just now");
    expect(ago(now - 5 * 60_000, now)).toBe("5 min ago");
    expect(ago(now - 3 * 3_600_000, now)).toBe("3h ago");
    // 00:05 the same day is 23 h 45 min back: still today
    expect(ago(new Date(2026, 9, 15, 0, 5).getTime(), now)).toBe("23h ago");
  });

  it("says yesterday for the day before, then days within the week", () => {
    const now = new Date(2026, 9, 15, 9, 0).getTime();
    expect(ago(new Date(2026, 9, 14, 8, 0).getTime(), now)).toBe("yesterday");
    expect(ago(new Date(2026, 9, 12, 8, 0).getTime(), now)).toBe("3 days ago");
  });
});

describe("a fact the person said of themselves, drawn", () => {
  const now = Date.UTC(2026, 10, 16);
  afterEach(() => factsSaidBy(undefined));

  it("is drawn by the name held now, so a rename reaches it", () => {
    factsSaidBy(() => "Jack");
    expect(factWords("I met Medlyn on Hinge.", now)).toBe("Jack met Medlyn on Hinge.");
    factsSaidBy(() => "Sam");
    expect(factWords("I met Medlyn on Hinge.", now)).toBe("Sam met Medlyn on Hinge.");
    // a fact already in the third person is drawn as kept
    expect(factWords("Jack is interested in climbing.", now)).toBe("Jack is interested in climbing.");
  });

  it("is drawn as kept while no name is held", () => {
    factsSaidBy(undefined);
    expect(factWords("I met Medlyn on Hinge.", now)).toBe("I met Medlyn on Hinge.");
  });
});
