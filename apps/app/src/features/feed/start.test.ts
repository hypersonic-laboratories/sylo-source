import { FEED_BRIEF_MAX } from "@sylo/protocol/client/feed";
import { describe, expect, it } from "vitest";

import { briefFor, START_TOPICS, START_WORDS, showsStart } from "./start";

describe("the Feed's first day", () => {
  it("offers a dozen topics, each one named once", () => {
    expect(START_TOPICS.length).toBeGreaterThanOrEqual(10);
    expect(new Set(START_TOPICS.map((t) => t.key)).size).toBe(START_TOPICS.length);
    expect(new Set(START_TOPICS.map((t) => t.label)).size).toBe(START_TOPICS.length);
  });

  it("writes the brief from the picks, in the order the topics show, within the brief's limit", () => {
    expect(briefFor(new Set(["sport"]))).toBe("Topics I follow: sports and teams.");
    expect(briefFor(new Set(["sport", "tech"]))).toBe("Topics I follow: technology and gadgets, sports and teams.");
    expect(briefFor(new Set(["food", "travel", "sport"]))).toBe("Topics I follow: sports and teams, food and cooking, travel.");
    expect(briefFor(new Set(["travel", "tech", "music"]))).toBe("Topics I follow: technology and gadgets, music, travel.");
    expect(briefFor(new Set(START_TOPICS.map((t) => t.key))).length).toBeLessThanOrEqual(FEED_BRIEF_MAX);
    // a pick this build does not know says nothing
    expect(briefFor(new Set(["no-such-topic", "music"]))).toBe("Topics I follow: music.");
    // only the topics, no style words and nothing the planner would read as a thing to leave out (feed-taste: "skip X", "no X", "less X")
    expect(briefFor(new Set(START_TOPICS.map((t) => t.key)))).not.toMatch(/\b(skip|no|not|less|fewer|without|stop)\b/iu);
  });

  it("shows only on a feed that can be steered, still on its starting words, that the person has not sent the block away from", () => {
    expect(showsStart({ steerable: true, edited: false, hidden: false })).toBe(true);
    expect(showsStart({ steerable: true, edited: true, hidden: false })).toBe(false);
    expect(showsStart({ steerable: true, edited: undefined, hidden: false })).toBe(false);
    expect(showsStart({ steerable: false, edited: false, hidden: false })).toBe(false);
    expect(showsStart({ steerable: true, edited: false, hidden: true })).toBe(false);
  });

  it("speaks as your Sylo does", () => {
    const words = Object.values(START_WORDS).join("\n") + START_TOPICS.map((t) => `${t.label} ${t.words}`).join("\n");
    expect(words).not.toMatch(/\b(agent|assistant|bot|machine)\b/iu);
    expect(words).not.toMatch(/[–—]|--| - /u);
    expect(words).not.toMatch(/\bAI\b/u);
  });
});
