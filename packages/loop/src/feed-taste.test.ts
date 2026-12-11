// What the Feed learns from the person, as lines and as the planner's text.
import { FEED_TASTE_MAX, FEED_TOPIC_LABEL_MAX, type FeedTasteLine, feedStateSchema, feedTasteLineSchema } from "@sylo/protocol/client/feed";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { newFeedState } from "./feed-store.ts";
import {
  addDeleted,
  addDiscussed,
  addRated,
  applyBriefEdit,
  leftOut,
  likedPosts,
  RATED_MAX,
  ratedLines,
  ratedOf,
  renderTaste,
  withoutRated,
} from "./feed-taste.ts";

const T1 = "2026-10-16T06:00:00.000Z";
const T2 = "2026-10-16T07:00:00Z";
const T3 = "2026-10-16T07:00:00.000Z";
const post = (label: string, basis: "brief" | "interest" = "interest") => ({ topic: { label }, why: { basis: [{ kind: basis }] } });

describe("lines from the person's actions", () => {
  it("writes a discussed line from the post's topic and basis, with the note kept to twelve words", () => {
    const lines = addDiscussed([], post("Football"), "wanted more about the  transfer window and which clubs are involved this summer ok", T1);
    expect(lines).toEqual([
      { at: T1, kind: "discussed", topic: "Football", basis: "interest", note: "wanted more about the transfer window and which clubs are involved this" },
    ]);
    expect(lines.every((line) => feedTasteLineSchema.safeParse(line).success)).toBe(true);
  });

  it("writes a deleted line, and leaves the basis out of a post that has none", () => {
    expect(addDeleted([], { topic: { label: "Politics" } }, T1)).toEqual([{ at: T1, kind: "deleted", topic: "Politics" }]);
    expect(addDeleted([], post("Politics", "brief"), T1)[0]?.basis).toBe("brief");
  });

  it("keeps the later line for the same kind and topic, not both, and leaves the input alone", () => {
    const first = addDiscussed([], post("Football"), undefined, T1);
    const second = addDiscussed(first, post("football"), "again", T2);
    expect(second).toEqual([{ at: T2, kind: "discussed", topic: "football", basis: "interest", note: "again" }]);
    expect(first).toHaveLength(1);
    expect(addDeleted(first, post("Football"), T2)).toHaveLength(2);
  });

  it("keeps the last 60 lines", () => {
    let taste = addDeleted([], post("Topic 0"), T1);
    for (let n = 1; n < FEED_TASTE_MAX + 10; n += 1) {
      taste = addDeleted(taste, post(`Topic ${n}`), T1);
    }
    expect(taste).toHaveLength(FEED_TASTE_MAX);
    expect(taste[0]?.topic).toBe("Topic 10");
    expect(taste.at(-1)?.topic).toBe(`Topic ${FEED_TASTE_MAX + 9}`);
  });

  it("ignores a post with no topic label", () => {
    expect(addDeleted([], post("  "), T1)).toEqual([]);
  });
});

describe("brief edits", () => {
  it("finds what the brief leaves out, in every phrasing", () => {
    expect(leftOut("less sport")).toEqual(["sport"]);
    expect(leftOut("No politics, without crypto and skip celebrity gossip. Stop the football news; not too much finance")).toEqual([
      "politics",
      "crypto",
      "celebrity gossip",
      "football",
      "finance",
    ]);
    expect(leftOut("Leave out weather. fewer ads. no more rumours")).toEqual(["weather", "ads", "rumours"]);
    expect(leftOut("Useful global or local news and areas of interest for me")).toEqual([]);
    expect(leftOut("a know-how now nothing")).toEqual([]);
  });

  it("replaces the lines the new brief contradicts, case-insensitively, and adds a brief line", () => {
    const taste = [
      ...addDiscussed([], post("Politics"), undefined, T1),
      ...addDeleted([], post("Food"), T1),
      ...addDiscussed([], post("Science"), undefined, T1),
    ];
    const next = applyBriefEdit(taste, "Less POLITICS please, no food", T2);
    expect(next.map((line) => [line.kind, line.topic])).toEqual([
      ["discussed", "Science"],
      ["brief", "POLITICS"],
      ["brief", "food"],
    ]);
  });

  it("drops the brief's older leave-outs when the new brief no longer says them", () => {
    const once = applyBriefEdit([], "no gossip", T1);
    expect(once.map((line) => line.topic)).toEqual(["gossip"]);
    expect(applyBriefEdit(once, "all the news", T2)).toEqual([]);
    expect(applyBriefEdit(once, "skip gossip", T2).map((line) => line.at)).toEqual([T2]);
  });

  it("keeps a line a brief only mentions without leaving it out", () => {
    const taste = addDiscussed([], post("Football"), undefined, T1);
    expect(applyBriefEdit(taste, "more football, less politics", T2).map((line) => line.topic)).toEqual(["Football", "politics"]);
  });
});

describe("renderTaste", () => {
  it("is empty for no taste", () => {
    expect(renderTaste([])).toBe("");
  });

  it("groups lean towards and away, newest first, with short lines", () => {
    let taste = addDiscussed([], post("Football"), "match analysis", T1);
    taste = addDiscussed(taste, post("Science", "brief"), undefined, T1);
    taste = addDeleted(taste, post("Politics"), T1);
    taste = applyBriefEdit(taste, "no gossip", T2);
    expect(renderTaste(taste)).toBe(
      [
        "Lean towards:",
        "- Science (brief)",
        "- Football (interest): match analysis",
        "",
        "Lean away from:",
        "- gossip (said in the brief)",
        "- Politics (interest)",
      ].join("\n"),
    );
  });

  it("omits an empty group", () => {
    expect(renderTaste(addDeleted([], post("Politics"), T1))).toBe("Lean away from:\n- Politics (interest)");
    expect(renderTaste(addDiscussed([], post("Food"), undefined, T1))).toBe("Lean towards:\n- Food (interest)");
  });
});

describe("thumbs", () => {
  const rated = (n: number, title = `Headline number ${n}`) => ({ id: `01J9Z3K8M0Q5R7S2T4V6W8X${String(n).padStart(3, "0")}`, title, ...post("Space") });
  // The taste line schema as the edge before thumbs read it: a state that holds a line it refuses is read as unreadable and written again from nothing.
  const before = z.strictObject({
    at: z.string(),
    kind: z.enum(["discussed", "deleted", "brief"]),
    topic: z.string().min(1).max(FEED_TOPIC_LABEL_MAX),
    basis: z.string().min(1).max(80).optional(),
    note: z.string().max(100).optional(),
  });

  it("names the post with its headline: up leans towards it, down away, none takes it back, and a post holds one thumb", () => {
    const up = addRated([], rated(1, "  A comet   over the hills "), "up", T1);
    expect(up).toEqual([{ at: T1, kind: "discussed", topic: "Space", note: "A comet over the hills", basis: `liked:${rated(1).id}` }]);
    expect(ratedOf(up[0] ?? { at: T1, kind: "brief", topic: "x" })).toEqual({ kind: "liked", post: rated(1).id });
    const down = addRated(up, rated(1, "A comet over the hills"), "down", T3);
    expect(down).toEqual([expect.objectContaining({ kind: "deleted", basis: `disliked:${rated(1).id}` })]);
    expect(addRated(down, rated(1), "none", T3)).toEqual([]);
    expect(ratedLines([...up, ...addRated([], rated(2, "Rain"), "down", T3)], "liked")).toEqual(["A comet over the hills (Space)"]);
    expect(withoutRated(down, rated(1).id, "liked")).toEqual(down);
    expect(withoutRated(down, rated(1).id, "disliked")).toEqual([]);
    expect(withoutRated(down, rated(1).id)).toEqual([]);
  });

  it("is a line the stored schema before thumbs took, so an older edge reads the whole state and takes it for a discussion or a delete", () => {
    let taste = addDiscussed([], post("Politics"), "less noise", T1);
    taste = addRated(taste, rated(1), "up", T3);
    taste = addRated(taste, rated(2), "down", T3);
    taste = applyBriefEdit(taste, "no more crypto", T3);
    expect(taste.length).toBeGreaterThanOrEqual(4);
    for (const line of taste) {
      expect(before.safeParse(line).success).toBe(true);
      expect(feedTasteLineSchema.safeParse(line).success).toBe(true);
    }
    const state = { ...newFeedState(T1), taste };
    expect(feedStateSchema.safeParse(state).success).toBe(true);
    expect(taste.filter((line) => ratedOf(line) !== undefined).map((line) => line.kind)).toEqual(["discussed", "deleted"]);
  });

  it("lists the posts holding a thumbs up, for a device to light, and says in the planner's text which lines are thumbs", () => {
    let taste = addRated([], rated(1), "up", T1);
    taste = addRated(taste, rated(2), "down", T1);
    taste = addDiscussed(taste, post("Space"), "launches", T3);
    expect([...likedPosts(taste)]).toEqual([rated(1).id]);
    expect([...likedPosts(addRated(taste, rated(1), "none", T3))]).toEqual([]);
    expect(renderTaste(taste)).toContain("- Space: Headline number 1 (a post they gave a thumbs up)");
    expect(renderTaste(taste)).toContain("- Space: Headline number 2 (a post they gave a thumbs down)");
    expect(renderTaste(taste)).toContain("- Space (interest): launches");
  });

  it("keeps a thumb apart from a discussion and a delete of its topic", () => {
    let taste = addRated([], rated(1), "up", T1);
    taste = addDiscussed(taste, post("Space"), "launches", T3);
    taste = addDeleted(addRated(taste, rated(2), "down", T3), post("Space"), T3);
    expect(taste).toHaveLength(4);
    expect(ratedLines(taste, "liked")).toEqual(["Headline number 1 (Space)"]);
    expect(ratedLines(taste, "disliked")).toEqual(["Headline number 2 (Space)"]);
  });

  it("keeps the newest thumbs of a kind and leaves the other lines alone", () => {
    let taste = addDeleted([], post("Politics"), T1);
    for (let n = 0; n < RATED_MAX + 5; n += 1) {
      taste = addRated(taste, rated(n), "up", T1);
    }
    expect(taste.filter((line) => ratedOf(line)?.kind === "liked")).toHaveLength(RATED_MAX);
    expect(taste.some((line) => line.kind === "deleted" && ratedOf(line) === undefined)).toBe(true);
    expect(ratedLines(taste, "liked")[0]).toBe(`Headline number ${RATED_MAX + 4} (Space)`);
  });

  it("lets the oldest thumbs go before any other line when the cap is reached, and never the reverse", () => {
    let taste: FeedTasteLine[] = [];
    for (let n = 0; n < RATED_MAX; n += 1) {
      taste = addRated(addRated(taste, rated(n), "up", T1), rated(100 + n), "down", T1);
    }
    for (let n = 0; n < FEED_TASTE_MAX - 5; n += 1) {
      taste = addDiscussed(taste, post(`Topic ${n}`), undefined, T3);
    }
    expect(taste).toHaveLength(FEED_TASTE_MAX);
    expect(taste.filter((line) => ratedOf(line) === undefined)).toHaveLength(FEED_TASTE_MAX - 5);
    expect(taste.filter((line) => ratedOf(line) !== undefined)).toHaveLength(5);
    // a thumb into a taste full of other lines gives way to them: it is the first to go, and no other line is lost
    const full = Array.from({ length: FEED_TASTE_MAX }, (_, n) => addDiscussed([], post(`Own ${n}`), undefined, T1)[0] as FeedTasteLine);
    expect(addRated(full, rated(1), "up", T3)).toEqual(full);
  });

  it("reads a thumbs up to the planner as something to lean towards, and a thumbs down as something to lean away from", () => {
    expect(renderTaste(addRated([], rated(1, "A comet"), "up", T1))).toBe("Lean towards:\n- Space: A comet (a post they gave a thumbs up)");
    expect(renderTaste(addRated([], rated(1, "A comet"), "down", T1))).toBe("Lean away from:\n- Space: A comet (a post they gave a thumbs down)");
  });
});
