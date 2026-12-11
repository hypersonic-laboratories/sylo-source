import { beforeEach, describe, expect, it } from "vitest";

import { samplePosts, useFeedSamples } from "./sample-store";
import { JUST_UPDATED } from "./words";

const NOW = Date.parse("2026-10-16T09:00:00Z");
const MIN = 60_000;

beforeEach(() => useFeedSamples.getState().load("default", NOW));

describe("the sample feed's update", () => {
  it("writes a post after a beat, and says nothing to a second ask while it is being written", () => {
    useFeedSamples.getState().refresh("pull", NOW);
    expect(useFeedSamples.getState().generating).toBe(true);
    useFeedSamples.getState().refresh("pull", NOW + 1000);
    expect(useFeedSamples.getState().notice).toBeNull();
  });

  it("is just updated inside twenty seconds, silently for the open update", () => {
    useFeedSamples.setState({ generating: false, last: NOW, today: 1 });
    useFeedSamples.getState().refresh("pull", NOW + 5_000);
    expect(useFeedSamples.getState().notice).toBe(JUST_UPDATED());
    useFeedSamples.setState({ notice: null });
    useFeedSamples.getState().refresh("open", NOW + 5_000);
    expect(useFeedSamples.getState().notice).toBeNull();
  });

  it("holds back a ninth pull", () => {
    useFeedSamples.setState({ generating: false, last: NOW - 20 * MIN, today: 8 });
    useFeedSamples.getState().refresh("pull", NOW);
    expect(useFeedSamples.getState().notice).toBe("That's a lot of refreshes. Try again in a while.");
  });
});

describe("deleting a sample post", () => {
  it("takes it out at once and Undo puts it back in the place its time gives it", () => {
    const [first, second, third] = useFeedSamples.getState().posts;
    useFeedSamples.getState().remove(second.id);
    expect(useFeedSamples.getState().posts.map((p) => p.id)).toEqual([
      first.id,
      third.id,
      ...samplePosts(NOW)
        .slice(3)
        .map((p) => p.id),
    ]);
    expect(useFeedSamples.getState().deleted.map((p) => p.id)).toEqual([second.id]);
    useFeedSamples.getState().undelete();
    expect(
      useFeedSamples
        .getState()
        .posts.slice(0, 3)
        .map((p) => p.id),
    ).toEqual([first.id, second.id, third.id]);
    expect(useFeedSamples.getState().deleted).toEqual([]);
  });

  it("shows the empty page when the last one goes, and the whole list again with one Undo", () => {
    const ids = useFeedSamples.getState().posts.map((p) => p.id);
    for (const id of ids) useFeedSamples.getState().remove(id);
    expect(useFeedSamples.getState().phase).toBe("empty");
    useFeedSamples.getState().undelete();
    expect(useFeedSamples.getState().phase).toBe("ready");
    expect(useFeedSamples.getState().posts.map((p) => p.id)).toEqual(ids);
  });
});

describe("a thumbs down on a sample post", () => {
  it("takes it off the list at once, says it heard, and Undo puts it back", () => {
    const [first, second] = useFeedSamples.getState().posts;
    useFeedSamples.getState().dislike(second.id);
    expect(useFeedSamples.getState().posts.map((p) => p.id)).not.toContain(second.id);
    expect(useFeedSamples.getState().disliked).toBe(true);
    useFeedSamples.getState().remove(first.id);
    expect(useFeedSamples.getState().disliked).toBe(false);
    useFeedSamples.getState().undelete();
    expect(
      useFeedSamples
        .getState()
        .posts.slice(0, 2)
        .map((p) => p.id),
    ).toEqual([first.id, second.id]);
  });
});

describe("the sample feed's instructions", () => {
  it("writes a post for a changed brief, and for a new feed's starting words as they are", () => {
    useFeedSamples.getState().load("new", NOW);
    const { brief } = useFeedSamples.getState();
    expect(brief.edited).toBe(false);
    useFeedSamples.getState().setBrief(brief.text);
    expect(useFeedSamples.getState().brief.edited).toBe(true);
    expect(useFeedSamples.getState().generating).toBe(true);
  });

  it("does nothing for the same words once they are the person's own", () => {
    useFeedSamples.setState({ generating: false });
    useFeedSamples.getState().setBrief(useFeedSamples.getState().brief.text);
    expect(useFeedSamples.getState().generating).toBe(false);
  });
});

describe("the sample posts", () => {
  it("show every shape: the inbox brief, one picture, four, a tall one, a card, and words alone", () => {
    const posts = samplePosts(NOW);
    expect(posts.map((p) => p.media.length)).toEqual([0, 1, 0, 1, 1, 4, 0, 1, 0]);
    expect(posts.filter((p) => p.card !== undefined)).toHaveLength(2);
    expect(posts.every((p) => p.card === undefined || p.media.length === 0)).toBe(true);
    expect(posts.some((p) => p.media.some((m) => m.h > m.w))).toBe(true);
    expect(new Set(posts.map((p) => p.icon)).size).toBeGreaterThanOrEqual(7);
  });
});
