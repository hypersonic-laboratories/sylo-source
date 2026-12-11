import { describe, expect, it } from "vitest";

import { articleOf } from "./article";

describe("the article a post's headline opens", () => {
  it("is the page of its first source, the lead publisher's own article", () => {
    const sources = [
      { site: "variety.com", url: "https://variety.com/2026/film/news/tokyo-market-1236/" },
      { site: "hollywoodreporter.com", url: "https://www.hollywoodreporter.com/business/tokyo-market/" },
    ];
    expect(articleOf({ sources })).toEqual({ site: "variety.com", url: "https://variety.com/2026/film/news/tokyo-market-1236/" });
  });

  it("is none for a post that rests on no page", () => {
    expect(articleOf({ sources: [] })).toBeUndefined();
  });
});
