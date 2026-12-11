import { FEED_WHY_LOCAL, feedWhyNotes } from "@sylo/protocol/client/feed";
import { describe, expect, it } from "vitest";
import { FILL_ITEMS_MAX, fillItems } from "./feed-fill.ts";
import type { PlanInterest } from "./feed-plan.ts";

const interest = (pageId: string, name: string, importance: number): PlanInterest => ({
  pageId,
  name,
  kind: "interest",
  importance,
  lead: "",
  noteCount: 1,
  changedAt: "2026-10-01T00:00:00.000Z",
});

describe("what an edition is filled from", () => {
  const source = {
    interests: [interest("a", "Painting", 40), interest("b", "Guinness", 80), interest("c", "Whisky", 60), interest("d", "Sailing", 20)],
    used: new Set(["c"]),
    city: "London",
  };
  const queries = (items: readonly { readonly queries: readonly string[] }[]): (string | undefined)[] => items.map((each) => each.queries[0]);

  it("takes the heaviest subjects the plan did not use, then the city, then the subjects asked another way", () => {
    const items = fillItems(source, new Set(), 1);
    expect(queries(items)).toEqual(["Guinness news", "Painting news", "London news today"]);
    expect(items).toHaveLength(FILL_ITEMS_MAX);
    expect(items[0]?.basis).toEqual([{ kind: "interest", page: "b" }]);
    expect(items[2]?.basis).toEqual([{ kind: "local", place: "London" }]);
  });

  it("writes its own reasons in the words an app knows again to draw in its language", () => {
    const items = fillItems(source, new Set(), 1);
    expect(items[0]?.whyDraft).toBe(feedWhyNotes("Guinness"));
    expect(items[2]?.whyDraft).toBe(FEED_WHY_LOCAL);
  });

  it("asks the subjects another way each round and never offers a query that was asked", () => {
    const first = fillItems({ ...source, city: undefined }, new Set(), 1);
    const asked = new Set(queries(first).map((each) => (each ?? "").toLowerCase()));
    const second = fillItems({ ...source, city: undefined }, asked, 2);
    expect(queries(second).every((each) => !asked.has((each ?? "").toLowerCase()))).toBe(true);
    expect(queries(second)).toContain("Guinness launch");
  });

  it("never reaches for the day's general news for a person who has subjects", () => {
    const every = [1, 2].flatMap((round) => queries(fillItems({ ...source, city: undefined }, new Set(), round)));
    expect(every.some((each) => each === "world leaders" || each === "global economy")).toBe(false);
  });

  it("has the day's news for a person whose notes say nothing", () => {
    expect(queries(fillItems({ interests: [], used: new Set(), city: undefined }, new Set(), 1))).toEqual([
      "scientists discover",
      "technology breakthrough",
      "world leaders",
    ]);
  });

  it("leaves out the subjects that are the app itself, and has the day's news when nothing else is left", () => {
    const own = {
      interests: [interest("x", "Your Sylo", 90), interest("y", "Sylo (product)", 80), interest("z", "Pod", 70)],
      used: new Set<string>(),
      city: undefined,
    };
    expect(queries(fillItems(own, new Set(), 1))[0]).toBe("scientists discover");
  });

  it("fills a person whose subjects were told in chat from the topics the plan itself asked about, never the day's news", () => {
    const planned = ["AI agents news", "Guinness news", "Around London"].map((topic, at) => ({
      topic,
      icon: "spark" as const,
      queries: [topic.endsWith("news") ? topic : `${topic} news today`],
      angle: "",
      whyDraft: "",
      basis: [],
      scope: at === 2 ? ("general" as const) : ("yours" as const),
    }));
    const chat = { interests: [], used: new Set<string>(), city: undefined, planned };
    expect(queries(fillItems(chat, new Set(), 1))).toEqual(["AI agents report", "Guinness report"]);
    expect(queries(fillItems(chat, new Set(["ai agents report"]), 2))).toEqual(["AI agents launch", "Guinness launch"]);
  });
});
