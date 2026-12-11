import { describe, expect, it } from "vitest";

import { drawn, pageAt, pictureArea, pictureLayout, viewerPages, viewOf } from "./pictures";
import type { FeedPicture } from "./shape";

const pic = (id: string, w = 1280, h = 720): FeedPicture => ({ id, w, h, alt: id, site: "example.com", url: "https://example.com/a" });

describe("the layout of a post's pictures", () => {
  it("is one picture at its own shape, kept between 3:2 and 2.4:1", () => {
    expect(pictureLayout(1, { w: 1280, h: 720 }, false)).toEqual({ kind: "single", aspect: 1280 / 720 });
    expect(pictureLayout(1, { w: 1000, h: 1500 }, false)).toEqual({ kind: "single", aspect: 1.5 });
    expect(pictureLayout(1, { w: 800, h: 800 }, false)).toEqual({ kind: "single", aspect: 1.5 });
    expect(pictureLayout(1, { w: 2400, h: 600 }, false)).toEqual({ kind: "single", aspect: 2.4 });
  });

  it("is a row of 180 pt tiles on a phone, whatever their number", () => {
    expect(pictureLayout(2, pic("a"), false)).toEqual({ kind: "row", tile: 180 });
    expect(pictureLayout(4, pic("a"), false)).toEqual({ kind: "row", tile: 180 });
  });

  it("is tiles sharing the column on the wide web, however many", () => {
    expect(pictureLayout(2, pic("a"), true)).toEqual({ kind: "share" });
    expect(pictureLayout(4, pic("a"), true)).toEqual({ kind: "share" });
  });
});

describe("the pictures a post draws", () => {
  it("are those still coming or ready; one that is gone or could not be had leaves, and the rest close up", () => {
    const media = [pic("a"), pic("b"), pic("c"), pic("d")];
    const shown = drawn(media, [{ status: "ready", source: 1 }, { status: "gone" }, { status: "loading" }, { status: "failed" }]);
    expect(shown.map((each) => each.picture.id)).toEqual(["a", "c"]);
    expect(drawn(media, []).map((each) => each.picture.id)).toEqual(["a", "b", "c", "d"]);
  });
});

describe("a post above the screen", () => {
  it("keeps the place of a picture that could not be had, so nothing closes up over the reader's head; one that is gone still leaves", () => {
    const media = [pic("a"), pic("b"), pic("c")];
    const states = [{ status: "failed" as const }, { status: "gone" as const }, { status: "ready" as const, source: 1 }];
    expect(drawn(media, states, true).map((each) => each.picture.id)).toEqual(["a", "c"]);
    expect(drawn(media, states, false).map((each) => each.picture.id)).toEqual(["c"]);
    expect(pictureArea([pic("a")], [{ status: "failed" }], false, true)?.shown).toHaveLength(1);
    expect(pictureArea([pic("a")], [{ status: "failed" }], false, false)).toBeNull();
  });
});

describe("where the screen stands over the posts", () => {
  // five posts of 300 pt, starting at 0, 300, 600, 900 and 1200; the last has not been laid out
  const tops = [0, 300, 600, 900, undefined];
  it("is no post passed and the posts that reach the foot of the screen, at the top", () => {
    expect(viewOf(tops, 0, 700)).toEqual({ passed: 0, reached: 3 });
  });
  it("counts a post passed once the next one starts above the top of the screen", () => {
    expect(viewOf(tops, 350, 700)).toEqual({ passed: 1, reached: 4 });
    expect(viewOf(tops, 300, 700)).toEqual({ passed: 1, reached: 4 });
    expect(viewOf(tops, 299, 700)).toEqual({ passed: 0, reached: 4 });
  });
  it("never counts a post not laid out yet", () => {
    expect(viewOf(tops, 5_000, 700)).toEqual({ passed: 3, reached: 4 });
    expect(viewOf([], 0, 700)).toEqual({ passed: 0, reached: 0 });
  });
});

describe("a post's picture area", () => {
  it("is nothing at all for a post that came with no picture: no card with the site's name, no blank box", () => {
    expect(pictureArea([], [], false)).toBeNull();
    expect(pictureArea([], [], true)).toBeNull();
  });

  it("is nothing at all once every picture is gone, could not be had or would not draw", () => {
    expect(pictureArea([pic("a"), pic("b")], [{ status: "gone" }, { status: "failed" }], false)).toBeNull();
  });

  it("is the pictures left and their layout while any is coming or ready", () => {
    const area = pictureArea([pic("a"), pic("b", 1000, 1500)], [{ status: "gone" }, { status: "loading" }], false);
    expect(area?.shown.map((each) => each.picture.id)).toEqual(["b"]);
    expect(area?.layout).toEqual({ kind: "single", aspect: 1.5 });
  });
});

describe("the pages of the large view", () => {
  const media = [pic("a"), pic("b"), pic("c"), pic("d")];

  it("are the pictures the post draws, so a picture gone or not had is no blank page and no count", () => {
    const view = viewerPages(media, [{ status: "ready", source: 1 }, { status: "ready", source: 1 }, { status: "ready", source: 1 }, { status: "gone" }], 2);
    expect(view.pages.map((each) => each.picture.id)).toEqual(["a", "b", "c"]);
    expect(view.start).toBe(2);
  });

  it("open on the picture tapped, wherever the ones that left were", () => {
    const view = viewerPages(media, [{ status: "gone" }, { status: "ready", source: 1 }, { status: "failed" }, { status: "ready", source: 1 }], 3);
    expect(view.pages.map((each) => each.picture.id)).toEqual(["b", "d"]);
    expect(view.start).toBe(1);
  });

  it("open on the first page when the picture tapped has since left", () => {
    expect(viewerPages(media, [{ status: "ready", source: 1 }, { status: "gone" }], 1).start).toBe(0);
  });
});

describe("the page the large view is on", () => {
  it("is the one nearest where the swipe stands, read as it scrolls", () => {
    expect(pageAt(0, 390, 3)).toBe(0);
    expect(pageAt(400, 390, 3)).toBe(1);
    expect(pageAt(390 * 1.6, 390, 3)).toBe(2);
  });

  it("never runs past either end (an overscroll, a window not measured yet)", () => {
    expect(pageAt(-40, 390, 3)).toBe(0);
    expect(pageAt(390 * 5, 390, 3)).toBe(2);
    expect(pageAt(120, 0, 3)).toBe(0);
  });
});

describe("a picture's bone", () => {
  it("breathes only while its bytes are on their way", async () => {
    const { breathes } = await import("./pictures");
    expect(breathes({ status: "loading" })).toBe(true);
    // a post far from the screen has not asked for its pictures: its bones hold still (they breathed forever, behind every tab)
    expect(breathes(undefined)).toBe(false);
    expect(breathes({ status: "gone" })).toBe(false);
    expect(breathes({ status: "failed" })).toBe(false);
  });
});
