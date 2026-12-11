import { guardedFetch } from "@sylo/cli/guarded-fetch";
import { FeedBudget } from "@sylo/loop/feed-budget";
import { SiteImageTracker } from "@sylo/loop/feed-media";
import { describe, expect, it } from "vitest";

import { JUDGED_A_RUN_MAX, Pictures } from "./feed-pictures.ts";
import { fakeImages } from "./images.ts";
import type { PictureJudge } from "./model/picture-judge.ts";
import { jpeg } from "./test-images.ts";

const network = async (url: string): Promise<Response> =>
  new Response(jpeg({ seed: [...new URL(url).pathname].reduce((sum, each) => sum + each.charCodeAt(0), 0) }).slice(), {
    headers: [["content-type", "image/jpeg"]],
  });

function made(images = fakeImages(), judge?: PictureJudge, budget = new FeedBudget({ posts: 5, plannerCalls: 2, searches: 6, reads: 8, steps: 24 }, 0)) {
  const parts = { fetch: network as never, timeout: (ms: number) => AbortSignal.timeout(ms) };
  return new Pictures({ fetch: guardedFetch(parts), images, log: () => undefined, ready: () => true, judge }, budget, new SiteImageTracker());
}

const pages = [
  { url: "https://one.example/story", candidates: [{ url: "https://one.example/img/lead-one.jpg", kind: "og" as const }] },
  { url: "https://two.example/story", candidates: [{ url: "https://two.example/img/lead-two.jpg", kind: "og" as const }] },
  { url: "https://three.example/story", candidates: [{ url: "https://three.example/img/lead-three.jpg", kind: "og" as const }] },
];

describe("the pictures of a post", () => {
  it("takes one lead picture from each page it cites, up to the limit the caller gives", async () => {
    expect((await made().forPost(pages, new AbortController().signal)).map((each) => each.source)).toEqual([0, 1, 2]);
    expect((await made().forPost(pages, new AbortController().signal, 1)).map((each) => each.source)).toEqual([0]);
  });

  it("leaves out a flat picture, a logo on a plain ground, so the post has the card with its site's name", async () => {
    const flat = fakeImages({ thumbnail: () => Uint8Array.from({ length: 768 }, (_, at) => (at < 30 ? 120 : 250)) });
    expect(await made(flat).forPost(pages, new AbortController().signal)).toEqual([]);
  });

  it("leaves out a picture the judge says does not show the story, and keeps one it can't judge", async () => {
    const story = { title: "Walmart opens to shopping agents", body: "Walmart lets agents buy." };
    const seen: string[] = [];
    let call = 0;
    const judge: PictureJudge = async (picture, about) => {
      seen.push(`${picture.mimeType} ${about.title}`);
      call += 1;
      if (call === 3) {
        throw new Error("unavailable");
      }
      return { shows: call === 1, costUsd: 0.00004 };
    };
    const budget = new FeedBudget({ posts: 5, plannerCalls: 2, searches: 6, reads: 8, steps: 24 }, 0);
    const kept = await made(fakeImages(), judge, budget).forPost(pages, new AbortController().signal, undefined, story);
    expect(kept.map((each) => each.source)).toEqual([0, 2]);
    expect(seen).toEqual(Array.from({ length: 3 }, () => "image/webp Walmart opens to shopping agents"));
    expect(budget.state.spentUsd).toBeGreaterThan(0.00008 - 1e-9);
  });

  it("asks the judge about no more pictures in a run than its cap, and keeps the rest", async () => {
    let asked = 0;
    const judge: PictureJudge = async () => {
      asked += 1;
      return { shows: false, costUsd: 0 };
    };
    const pictures = made(fakeImages(), judge);
    const story = { title: "A story", body: "Words." };
    const kept: number[] = [];
    for (let post = 0; post <= JUDGED_A_RUN_MAX; post += 1) {
      kept.push((await pictures.forPost(pages, new AbortController().signal, 1, story)).length);
    }
    expect(asked).toBe(JUDGED_A_RUN_MAX);
    expect(kept).toEqual([...Array.from({ length: JUDGED_A_RUN_MAX }, () => 0), 1]);
  });
});
