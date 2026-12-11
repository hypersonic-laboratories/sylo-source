// The feed's records and the wire's post (client protocol, rules 326 and 478 to 485): version 1 records read as version 2, pictures and cards
// checked against the sources a post has, the topic icons and their parents, the order by place, and a post written down for an older minor.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  FEED_WHY_DAY,
  FEED_WHY_LOCAL,
  type FeedPost,
  type FeedWirePost,
  feedPostSchema,
  feedTopicIconParent,
  feedTopicIcons,
  feedTopicKeys,
  feedWhyFallback,
  feedWhyNotes,
  feedWirePostSchema,
  postPlace,
  wirePost,
  wirePostBeforeRating,
  wirePostBeforeVisuals,
} from "./feed.ts";
import { FEED_RATE_MINOR, forMinor, type ServerFrame } from "./frames.ts";

// biome-ignore lint/security/noSecrets: an id, which only looks random.
const PIC = "01J9Z3K8M0Q5R7S2T4V6W8X0P1";

function record(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    v: 2,
    // biome-ignore lint/security/noSecrets: an id, which only looks random.
    id: "01J9Z3K8M0Q5R7S2T4V6W8X00A",
    edition: { id: "e-1", kind: "daily", localDate: "2026-10-20" },
    topic: { label: "Football", icon: "football" },
    title: "Example FC win",
    body: "Example FC won 2-1.",
    sources: [{ url: "https://example.com/story", title: "Story", site: "example.com" }],
    media: [],
    why: { text: "You follow football.", basis: [{ kind: "brief" }] },
    storyKey: "example-fc-win",
    urlKeys: [],
    createdAt: "2026-10-20T07:00:00.000Z",
    ...extra,
  };
}

const ref = (extra: Record<string, unknown> = {}) => ({ id: PIC, source: 0, w: 1080, h: 720, alt: "Example FC win, example.com", ...extra });
const card = (extra: Record<string, unknown> = {}) => ({ title: "Scores", ui: "root = Stack([])", source: 0, ...extra });

describe("a post's record", () => {
  it("reads a version 1 record as one with no pictures and no card, and writes version 2", () => {
    const old = record({ v: 1, media: [] });
    const read = feedPostSchema.parse(old);
    expect(read).toMatchObject({ v: 2, media: [] });
    expect(read.card).toBeUndefined();
    expect(feedPostSchema.safeParse(record({ v: 3 })).success).toBe(false);
    // version 1 knew none of the new members or icons
    expect(feedPostSchema.safeParse(record({ v: 1, card: card() })).success).toBe(false);
    expect(feedPostSchema.safeParse(record({ v: 1, topic: { label: "Space", icon: "rocket" } })).success).toBe(false);
  });

  it("names pictures and a card by the sources the post has, and holds one or the other", () => {
    expect(feedPostSchema.safeParse(record({ media: [ref()] })).success).toBe(true);
    expect(feedPostSchema.safeParse(record({ media: [ref({ source: 1 })] })).success).toBe(false);
    expect(feedPostSchema.safeParse(record({ card: card() })).success).toBe(true);
    expect(feedPostSchema.safeParse(record({ card: card({ source: 1 }) })).success).toBe(false);
    expect(feedPostSchema.safeParse(record({ card: card(), media: [ref()] })).success).toBe(false);
    expect(feedPostSchema.safeParse(record({ media: Array.from({ length: 5 }, () => ref()) })).success).toBe(false);
    expect(feedPostSchema.safeParse(record({ media: [ref({ tone: "#A1B2C3" })] })).success).toBe(false);
    expect(feedPostSchema.safeParse(record({ media: [ref({ tone: "#a1b2c3" })] })).success).toBe(true);
    expect(feedPostSchema.safeParse(record({ media: [ref({ alt: "a".repeat(201) })] })).success).toBe(false);
    expect(feedPostSchema.safeParse(record({ card: card({ ui: "u".repeat(1501) }) })).success).toBe(false);
    expect(feedPostSchema.safeParse(record({ card: card({ ui: "u".repeat(1500) }) })).success).toBe(true);
  });

  it("holds a place that is a whole number from 0 to the largest safe one", () => {
    for (const place of [0, 1, Number.MAX_SAFE_INTEGER]) {
      expect(feedPostSchema.safeParse(record({ place })).success).toBe(true);
    }
    for (const place of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1, "7", Number.NaN]) {
      expect(feedPostSchema.safeParse(record({ place })).success).toBe(false);
    }
  });
});

describe("the wire's post", () => {
  const stored = (extra: Record<string, unknown> = {}) => feedPostSchema.parse(record(extra));

  it("leaves out what is the server's, and a place that is only the time it was written", () => {
    const post = stored();
    expect(wirePost(post)).not.toHaveProperty("place");
    expect(wirePost(post)).not.toHaveProperty("storyKey");
    expect(wirePost({ ...post, place: Date.parse(post.createdAt) })).not.toHaveProperty("place");
    expect(wirePost({ ...post, place: Date.parse(post.createdAt) + 1 })).toMatchObject({ place: Date.parse(post.createdAt) + 1 });
    expect(postPlace(post)).toBe(Date.parse(post.createdAt));
    expect(postPlace({ ...post, place: 5 })).toBe(5);
    expect(wirePost({ ...post, deletedAt: "2026-10-21T07:00:00.000Z" })).toEqual({ id: post.id, deletedAt: "2026-10-21T07:00:00.000Z" });
  });

  it("is written down for a minor before pictures: none, no card, no place, the icon's parent", () => {
    const rich = feedWirePostSchema.parse({
      ...(wirePost(stored()) as FeedWirePost),
      topic: { label: "Space", icon: "rocket" },
      media: [ref()],
      place: 5,
    });
    const down = wirePostBeforeVisuals(rich);
    expect(down).toMatchObject({ topic: { label: "Space", icon: "space" }, media: [] });
    expect(down).not.toHaveProperty("place");
    expect(down).not.toHaveProperty("card");
    expect(feedWirePostSchema.safeParse(down).success).toBe(true);
    const withCard = feedWirePostSchema.parse({ ...(wirePost(stored()) as FeedWirePost), card: card() });
    expect(wirePostBeforeVisuals(withCard)).not.toHaveProperty("card");
  });

  it("carries a thumbs up as `rating`, never a thumbs down, and drops it for a minor before thumbs", () => {
    const base = wirePost(stored()) as FeedWirePost;
    expect(base).not.toHaveProperty("rating");
    const lit = feedWirePostSchema.parse({ ...base, rating: "up" });
    expect(lit.rating).toBe("up");
    expect(feedWirePostSchema.safeParse({ ...base, rating: "down" }).success).toBe(false);
    const down = wirePostBeforeRating(lit);
    expect(down).not.toHaveProperty("rating");
    expect(feedWirePostSchema.safeParse(down).success).toBe(true);
    // a post as the connection of minor 111 and one of minor 112 are sent it
    const page: ServerFrame = { type: "feed_page", requestId: "l-1", posts: [lit], more: false, store: "s" };
    const postsOf = (frame: ServerFrame) => (frame.type === "feed_page" ? frame.posts : []);
    expect(postsOf(forMinor(page, FEED_RATE_MINOR - 1))[0]).toMatchObject({ id: lit.id });
    expect(postsOf(forMinor(page, FEED_RATE_MINOR - 1))[0]).not.toHaveProperty("rating");
    expect(postsOf(forMinor(page, FEED_RATE_MINOR))[0]).toMatchObject({ rating: "up" });
    const told: ServerFrame = { type: "feed_post", post: lit };
    const postOf = (frame: ServerFrame) => (frame.type === "feed_post" ? frame.post : undefined);
    expect(postOf(forMinor(told, FEED_RATE_MINOR - 1))).not.toHaveProperty("rating");
    expect(postOf(forMinor(told, FEED_RATE_MINOR))).toMatchObject({ rating: "up" });
  });
});

describe("the topic icons", () => {
  it("are the original forty then 65 more, each added one with a parent among the forty", () => {
    expect(feedTopicIcons).toHaveLength(40);
    expect(feedTopicKeys).toHaveLength(105);
    expect(new Set(feedTopicKeys).size).toBe(105);
    for (const key of feedTopicKeys) {
      expect(feedTopicIcons, key).toContain(feedTopicIconParent(key));
    }
    for (const key of feedTopicIcons) {
      expect(feedTopicIconParent(key)).toBe(key);
    }
    expect(feedTopicIconParent("rocket")).toBe("space");
    expect(feedTopicIconParent("f1-car")).toBe("motorsport");
  });

  it("are the ones the spec lists, with the parents it gives", () => {
    const spec = readFileSync(new URL("../../../../docs/specs/client-protocol/v1.md", import.meta.url), "utf8");
    const rows = [...spec.matchAll(/^ {5}\| `([a-z0-9-]+)` \| ((?:`[a-z0-9-]+`(?:, )?)+) \|$/gm)];
    const listed = rows.flatMap(([, parent, names]) => [...(names ?? "").matchAll(/`([a-z0-9-]+)`/g)].map(([, name]) => [name, parent] as const));
    expect(listed).toHaveLength(65);
    for (const [name, parent] of listed) {
      expect(feedTopicIconParent(name as FeedPost["topic"]["icon"]), name).toBe(parent);
    }
    expect(feedTopicKeys.slice(40).sort()).toEqual(listed.map(([name]) => name).sort());
  });
});

describe("the reasons the feed's fill writes itself", () => {
  it("are known again from the words, with the subject of one from the notes", () => {
    expect(feedWhyFallback(FEED_WHY_LOCAL)).toEqual({ kind: "local" });
    expect(feedWhyFallback(FEED_WHY_DAY)).toEqual({ kind: "day" });
    expect(feedWhyFallback(feedWhyNotes("Example FC"))).toEqual({ kind: "notes", subject: "Example FC" });
  });

  it("are not any other words", () => {
    expect(feedWhyFallback("I picked this because you follow Example FC.")).toBeUndefined();
    expect(feedWhyFallback("I picked this because  is in your notes.")).toBeUndefined();
    expect(feedWhyFallback("")).toBeUndefined();
  });
});
