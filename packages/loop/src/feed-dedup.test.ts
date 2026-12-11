// The Feed's repeat checks without a store or a clock.
import { FEED_SEEN_MAX } from "@sylo/protocol/client/feed";
import { describe, expect, it } from "vitest";
import { type DedupCandidate, type DedupHistory, dropDuplicates, pruneSeen, recordSeen, titleTrigrams, trigramJaccard } from "./feed-dedup.ts";

const NOW = "2026-10-16T06:00:00Z";
const daysAgo = (days: number) => new Date(Date.parse(NOW) - days * 86_400_000).toISOString().replace(".000Z", "Z");
const key = (n: number) => n.toString(16).padStart(32, "0");

const TITLES = [
  "",
  "Example phone launch draws crowds",
  "Rainfall record broken across Porto",
  "Central bank holds rates steady",
  "New telescope maps distant galaxies",
  "Local bakery wins national prize",
  "Marathon winner sets course best",
  "Railway strike ends after talks",
];

function post(n: number, topic: string, extra: Partial<DedupCandidate> = {}): DedupCandidate {
  return { title: TITLES[n] ?? `Headline ${n}`, storyKey: `story-${n}`, urlKeys: [key(n)], topic: { label: topic }, ...extra };
}

const EMPTY: DedupHistory = { seen: { urls: [], stories: [] }, titles: [] };

describe("trigrams", () => {
  it("scores identical headlines 1, unrelated ones near 0, and ignores case and punctuation", () => {
    expect(trigramJaccard("Example phone launch", "example phone: LAUNCH!")).toBe(1);
    expect(trigramJaccard("Example phone launch", "Quarterly rainfall in Porto")).toBeLessThan(0.2);
    expect(trigramJaccard("", "")).toBe(0);
    expect(titleTrigrams("ab").size).toBe(2);
  });

  it("scores a reworded headline high enough to count as a repeat", () => {
    expect(trigramJaccard("Example phone launch draws crowds", "Example phone launch draws huge crowds")).toBeGreaterThanOrEqual(0.6);
  });
});

describe("dropDuplicates", () => {
  it("drops a post whose pages were all seen, and keeps one with a page not seen", () => {
    const history = { ...EMPTY, seen: { urls: [{ key: key(1), at: daysAgo(1) }], stories: [] } };
    const result = dropDuplicates([post(1, "Tech"), post(2, "World", { urlKeys: [key(1), key(9)] })], history, NOW);
    expect(result.kept.map((kept) => kept.storyKey)).toEqual(["story-2"]);
    expect(result.drops).toEqual({ seenUrls: 1, seenStory: 0, similarTitle: 0, topicCap: 0 });
  });

  it("keeps a post with no pages (asked, intro) rather than reading it as all seen", () => {
    expect(dropDuplicates([post(1, "Tech", { urlKeys: [] })], EMPTY, NOW).kept).toHaveLength(1);
  });

  it("drops a story key seen, and one that an earlier kept post of the edition has", () => {
    const history = { ...EMPTY, seen: { urls: [], stories: [{ key: "story-1", at: daysAgo(3) }] } };
    const result = dropDuplicates([post(1, "Tech"), post(2, "Sport"), post(3, "Food", { storyKey: "story-2" })], history, NOW);
    expect(result.kept.map((kept) => kept.storyKey)).toEqual(["story-2"]);
    expect(result.drops.seenStory).toBe(2);
  });

  it("drops a headline alike to one from the last 14 days, but not to an older one", () => {
    const title = "Example phone launch draws huge crowds today";
    const alike = { ...post(1, "Tech"), title: "Example phone launch draws huge crowds" };
    const recent = { ...EMPTY, titles: [{ title, at: daysAgo(13) }] };
    expect(dropDuplicates([alike], recent, NOW).drops.similarTitle).toBe(1);
    const old = { ...EMPTY, titles: [{ title, at: daysAgo(15) }] };
    expect(dropDuplicates([alike], old, NOW).kept).toHaveLength(1);
  });

  it("drops a headline alike to one kept earlier in the same edition", () => {
    const first = { ...post(1, "Tech"), title: "Example phone launch draws huge crowds" };
    const second = { ...post(2, "World"), title: "Example phone launch draws huge crowds today" };
    expect(dropDuplicates([first, second], EMPTY, NOW).kept).toEqual([first]);
  });

  it("keeps at most two posts a topic, dropping the later ones, so five posts span at least three topics", () => {
    const candidates = [post(1, "Tech"), post(2, "tech"), post(3, "TECH"), post(4, "Tech "), post(5, "World"), post(6, "Sport"), post(7, "Food")];
    const result = dropDuplicates(candidates, EMPTY, NOW);
    expect(result.kept.map((kept) => kept.storyKey)).toEqual(["story-1", "story-2", "story-5", "story-6", "story-7"]);
    expect(result.drops.topicCap).toBe(2);
    expect(new Set(result.kept.map((kept) => kept.topic.label.trim().toLowerCase())).size).toBeGreaterThanOrEqual(3);
  });

  it("carries only counts out, no title", () => {
    expect(JSON.stringify(dropDuplicates([post(1, "Tech")], { ...EMPTY, seen: { urls: [{ key: key(1), at: NOW }], stories: [] } }, NOW).drops)).not.toContain(
      "headline",
    );
  });
});

describe("pruneSeen and recordSeen", () => {
  it("forgets what is older than 30 days and keeps the rest in order", () => {
    const seen = {
      urls: [
        { key: key(1), at: daysAgo(31) },
        { key: key(2), at: daysAgo(29) },
      ],
      stories: [{ key: "old", at: daysAgo(40) }],
    };
    expect(pruneSeen(seen, NOW)).toEqual({ urls: [{ key: key(2), at: daysAgo(29) }], stories: [] });
  });

  it("keeps at most 2000 of each kind, the oldest dropped first", () => {
    const urls = Array.from({ length: FEED_SEEN_MAX + 5 }, (_, n) => ({
      key: key(n),
      at: new Date(Date.parse(daysAgo(20)) + n * 1000).toISOString().replace(".000Z", "Z"),
    }));
    const pruned = pruneSeen({ urls: [...urls].reverse(), stories: [] }, NOW);
    expect(pruned.urls).toHaveLength(FEED_SEEN_MAX);
    expect(pruned.urls[0]?.key).toBe(key(5));
    expect(pruned.urls.at(-1)?.key).toBe(key(FEED_SEEN_MAX + 4));
  });

  it("records a post's pages and story at now, moving one already there, and prunes", () => {
    const seen = {
      urls: [
        { key: key(1), at: daysAgo(5) },
        { key: key(2), at: daysAgo(40) },
      ],
      stories: [{ key: "story-1", at: daysAgo(5) }],
    };
    const next = recordSeen(seen, { storyKey: "story-1", urlKeys: [key(1), key(3)] }, NOW);
    expect(next.urls).toEqual([
      { key: key(1), at: NOW },
      { key: key(3), at: NOW },
    ]);
    expect(next.stories).toEqual([{ key: "story-1", at: NOW }]);
    expect(seen.urls).toHaveLength(2);
  });
});
