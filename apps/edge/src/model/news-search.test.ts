import { describe, expect, it, vi } from "vitest";

import { NEWS_FEE_USD, newsFromEnv, newsItems } from "./news-search.ts";

const result = (n: number, over: Record<string, unknown> = {}) => ({
  title: `Headline ${n} &amp; more`,
  url: `https://news.example/${n}`,
  description: `A <strong>snippet</strong> ${n}.`,
  page_age: "2026-10-21T08:00:00",
  profile: { name: "Example News" },
  ...over,
});

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const signal = new AbortController().signal;

describe("the news search", () => {
  it("reads headline, snippet, publisher, time and address, and drops what has no headline or no https address", () => {
    const items = newsItems({
      results: [result(1), result(2, { url: "http://insecure.example/x" }), result(3, { title: "" }), "junk", result(4, { page_age: "nonsense" })],
    });
    expect(items.map((each) => each.url)).toEqual(["https://news.example/1", "https://news.example/4"]);
    expect(items[0]).toMatchObject({ title: "Headline 1 & more", snippet: "A snippet 1.", source: "Example News" });
    expect(items[0]?.at).toBe("2026-10-21T08:00:00.000Z");
    expect(items[1]?.at).toBeUndefined();
  });

  it("has no search without a key", () => {
    expect(newsFromEnv({})).toBeUndefined();
    expect(newsFromEnv({ BRAVE_API_KEY: "" })).toBeUndefined();
  });

  it("asks for the last day, sends the key in the header and the query alone in the address, and counts one request", async () => {
    const send = vi.fn(async (_url: string, _init: RequestInit) => json({ results: [result(1), result(2), result(3)] }));
    const news = newsFromEnv({ BRAVE_API_KEY: "k-test" }, send);
    expect(news?.feeUsd).toBe(NEWS_FEE_USD);
    const found = await news?.search("ai agents", 8, signal);
    expect(found?.calls).toBe(1);
    expect(found?.items).toHaveLength(3);
    const [url, init] = send.mock.calls[0] ?? ["", {}];
    expect(url).toContain("freshness=pd");
    expect(url).toContain("q=ai+agents");
    expect(url).not.toContain("k-test");
    expect(((init as RequestInit).headers as Record<string, string>)["x-subscription-token"]).toBe("k-test");
  });

  it("widens a quiet topic to the last week, and counts both requests", async () => {
    const send = vi.fn(async (url: string) => json({ results: url.includes("freshness=pd") ? [result(1)] : [result(1), result(2), result(3), result(4)] }));
    const found = await newsFromEnv({ BRAVE_API_KEY: "k" }, send)?.search("japanese whisky", 8, signal);
    expect(found?.calls).toBe(2);
    expect(found?.items).toHaveLength(4);
  });

  it("waits out a rate limit and asks again, and names only the status when it fails", async () => {
    vi.useFakeTimers();
    const send = vi
      .fn()
      .mockResolvedValueOnce(new Response("slow down", { status: 429 }))
      .mockResolvedValue(json({ results: [result(1), result(2), result(3)] }));
    const pending = newsFromEnv({ BRAVE_API_KEY: "k" }, send)?.search("q", 8, signal);
    await vi.advanceTimersByTimeAsync(1200);
    expect((await pending)?.items).toHaveLength(3);
    vi.useRealTimers();
    const failing = newsFromEnv({ BRAVE_API_KEY: "secret-key" }, async () => new Response("nope", { status: 500 }));
    await expect(failing?.search("q", 8, signal)).rejects.toThrow("news search answered 500");
    await expect(failing?.search("q", 8, signal)).rejects.not.toThrow(/secret-key/u);
  });
});
