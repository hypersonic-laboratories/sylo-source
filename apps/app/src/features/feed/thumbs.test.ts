import { beforeEach, describe, expect, it } from "vitest";

import { DISLIKED, leftWords, likeRating, litPosts, useFeedThumbs } from "./thumbs";

describe("a post's thumbs", () => {
  beforeEach(() => useFeedThumbs.getState().clear());

  it("light a thumbs up and take it back on a second tap", () => {
    const { set } = useFeedThumbs.getState();
    expect(likeRating(useFeedThumbs.getState().liked.has("p1"))).toBe("up");
    set("p1", true);
    expect(useFeedThumbs.getState().liked.has("p1")).toBe(true);
    expect(likeRating(useFeedThumbs.getState().liked.has("p1"))).toBe("none");
    set("p1", false);
    expect(useFeedThumbs.getState().liked.size).toBe(0);
  });

  it("say they heard a thumbs down, where a delete says what went", () => {
    expect(leftWords(1, true)).toBe(DISLIKED());
    expect(leftWords(1, false)).toBe("Post deleted");
    expect(leftWords(2, false)).toBe("2 posts deleted");
  });

  it("show lit what your Sylo holds, until the person's own tap this session says otherwise", () => {
    const rows = [
      { id: "p1", lit: true },
      { id: "p2", lit: false },
    ];
    expect([...litPosts(rows, useFeedThumbs.getState())]).toEqual(["p1"]);
    useFeedThumbs.getState().set("p1", false);
    useFeedThumbs.getState().set("p2", true);
    expect([...litPosts(rows, useFeedThumbs.getState())]).toEqual(["p2"]);
    useFeedThumbs.getState().clear();
    expect([...litPosts(rows, useFeedThumbs.getState())]).toEqual(["p1"]);
  });
});
