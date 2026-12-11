import { describe, expect, it, vi } from "vitest";

import { GNEWS_FEE_USD, gnewsItems } from "./news-gnews.ts";
import { newsFromEnv } from "./news-search.ts";

const article = (n: number, over: Record<string, unknown> = {}) => ({
  id: `id${n}`,
  title: `Headline ${n} &amp; more`,
  description: `A <b>summary</b> ${n}.`,
  content: `The whole text ${n}.`,
  url: `https://news.example/${n}`,
  image: `https://img.example/${n}.jpg`,
  publishedAt: "2026-10-21T08:00:00Z",
  lang: "en",
  source: { id: "s", name: "Example News", url: "https://news.example", country: "us" },
  ...over,
});

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const signal = new AbortController().signal;

describe("the GNews search", () => {
  it("reads headline, summary, publisher, time, address and picture, and drops what has no headline or no https address", () => {
    const items = gnewsItems({
      articles: [
        article(1),
        article(2, { url: "http://insecure.example/x" }),
        article(3, { title: "" }),
        "junk",
        article(4, { publishedAt: "nonsense", image: "http://img.example/4.jpg" }),
        article(5, { description: null, image: null, source: null }),
      ],
    });
    expect(items.map((each) => each.url)).toEqual(["https://news.example/1", "https://news.example/4", "https://news.example/5"]);
    expect(items[0]).toEqual({
      title: "Headline 1 & more",
      snippet: "A summary 1.",
      source: "Example News",
      at: "2026-10-21T08:00:00.000Z",
      url: "https://news.example/1",
      image: "https://img.example/1.jpg",
    });
    expect(items[1]).toMatchObject({ at: undefined, image: undefined });
    expect(items[2]).toMatchObject({ snippet: "", source: "", image: undefined });
    expect(gnewsItems({ articles: "x" })).toEqual([]);
    expect(gnewsItems(null)).toEqual([]);
  });

  it("never carries the article text, and caps the summary", () => {
    const [item] = gnewsItems({ articles: [article(1, { description: "x".repeat(900) })] });
    expect(item?.snippet).toHaveLength(400);
    expect(JSON.stringify(item)).not.toContain("The whole text");
  });

  it("asks for the last day, newest first, sends the key in the header and not in the address, and counts one request", async () => {
    const send = vi.fn(async (_url: string, _init: RequestInit) => json({ articles: [article(1), article(2), article(3)] }));
    const news = newsFromEnv({ GNEWS_API_KEY: "k-test" }, send);
    expect(news?.feeUsd).toBe(GNEWS_FEE_USD);
    const before = Date.now();
    const found = await news?.search("ai agents", 8, signal);
    expect(found?.calls).toBe(1);
    expect(found?.items).toHaveLength(3);
    const [url, init] = send.mock.calls[0] ?? ["", {}];
    const params = new URL(url).searchParams;
    expect(new URL(url).origin + new URL(url).pathname).toBe("https://gnews.io/api/v4/search");
    expect(params.get("q")).toBe("ai agents");
    expect(params.get("max")).toBe("8");
    expect(params.get("sortby")).toBe("publishedAt");
    expect(params.get("nullable")).toBe("description,image");
    expect(Date.parse(params.get("from") ?? "")).toBeGreaterThanOrEqual(before - 86_400_000 - 1000);
    expect(Date.parse(params.get("from") ?? "")).toBeLessThanOrEqual(Date.now() - 86_400_000 + 1000);
    expect(url).not.toContain("k-test");
    expect(((init as RequestInit).headers as Record<string, string>)["x-api-key"]).toBe("k-test");
  });

  it("keeps one request within what the plan returns", async () => {
    const send = vi.fn(async (_url: string, _init: RequestInit) => json({ articles: [article(1), article(2), article(3)] }));
    await newsFromEnv({ GNEWS_API_KEY: "k" }, send)?.search("q", 500, signal);
    expect(new URL(send.mock.calls[0]?.[0] ?? "").searchParams.get("max")).toBe("50");
  });

  it("widens a quiet topic to the last week, and counts both requests", async () => {
    const windows: number[] = [];
    const send = vi.fn(async (url: string) => {
      const from = Date.parse(new URL(url).searchParams.get("from") ?? "");
      windows.push(Math.round((Date.now() - from) / 3_600_000));
      return json({ articles: windows.length === 1 ? [article(1)] : [article(1), article(2), article(3), article(4)] });
    });
    const found = await newsFromEnv({ GNEWS_API_KEY: "k" }, send)?.search("japanese whisky", 8, signal);
    expect(found?.calls).toBe(2);
    expect(found?.items).toHaveLength(4);
    expect(windows).toEqual([24, 168]);
  });

  it("widens a topic with nothing in the week to the last month", async () => {
    const windows: number[] = [];
    const send = vi.fn(async (url: string) => {
      const from = Date.parse(new URL(url).searchParams.get("from") ?? "");
      windows.push(Math.round((Date.now() - from) / 3_600_000));
      return json({ articles: windows.length < 3 ? [] : [article(1), article(2), article(3)] });
    });
    const found = await newsFromEnv({ GNEWS_API_KEY: "k" }, send)?.search("japanese whisky", 8, signal);
    expect(found?.calls).toBe(3);
    expect(windows).toEqual([24, 168, 720]);
  });

  it("leaves the words that only say 'the news' out of the query", async () => {
    const send = vi.fn(async (_url: string) => json({ articles: [article(1), article(2), article(3)] }));
    await newsFromEnv({ GNEWS_API_KEY: "k" }, send)?.search("Japanese whisky news today", 8, signal);
    expect(new URL(send.mock.calls[0]?.[0] ?? "").searchParams.get("q")).toBe("Japanese whisky");
    await newsFromEnv({ GNEWS_API_KEY: "k" }, send)?.search("news", 8, signal);
    expect(new URL(send.mock.calls[1]?.[0] ?? "").searchParams.get("q")).toBe("news");
  });

  it("waits out a rate limit and asks again, and names only the status when it fails", async () => {
    vi.useFakeTimers();
    const send = vi
      .fn()
      .mockResolvedValueOnce(new Response("slow down", { status: 429 }))
      .mockResolvedValue(json({ articles: [article(1), article(2), article(3)] }));
    const pending = newsFromEnv({ GNEWS_API_KEY: "k" }, send)?.search("q", 8, signal);
    await vi.advanceTimersByTimeAsync(1200);
    expect((await pending)?.items).toHaveLength(3);
    vi.useRealTimers();
    for (const status of [400, 401, 403, 500]) {
      const failing = newsFromEnv({ GNEWS_API_KEY: "secret-key" }, async () => new Response("your key secret-key is wrong", { status }));
      const error = await failing?.search("q", 8, signal).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toBe(`news search answered ${status}`);
      expect((error as Error).message).not.toContain("secret-key");
    }
  });
});

describe("which provider answers", () => {
  const brave = { results: [{ title: "T", url: "https://news.example/b", description: "d", page_age: "2026-10-21T08:00:00", profile: { name: "B" } }] };

  it("uses GNews for its key, Brave for its key, GNews when both are set, and nothing without a key", async () => {
    const urls: string[] = [];
    const send = async (url: string) => {
      urls.push(url);
      return json(
        url.includes("gnews.io") ? { articles: [article(1), article(2), article(3)] } : { results: [...brave.results, ...brave.results, ...brave.results] },
      );
    };
    await newsFromEnv({ GNEWS_API_KEY: "g" }, send)?.search("q", 5, signal);
    await newsFromEnv({ BRAVE_API_KEY: "b" }, send)?.search("q", 5, signal);
    await newsFromEnv({ GNEWS_API_KEY: "g", BRAVE_API_KEY: "b" }, send)?.search("q", 5, signal);
    await newsFromEnv({ GNEWS_API_KEY: "", BRAVE_API_KEY: "b" }, send)?.search("q", 5, signal);
    expect(urls.map((each) => new URL(each).host)).toEqual(["gnews.io", "api.search.brave.com", "gnews.io", "api.search.brave.com"]);
    expect(newsFromEnv({})).toBeUndefined();
    expect(newsFromEnv({ GNEWS_API_KEY: "", BRAVE_API_KEY: "" })).toBeUndefined();
  });

  it("books each provider's own price", () => {
    expect(newsFromEnv({ GNEWS_API_KEY: "g" })?.feeUsd).toBe(GNEWS_FEE_USD);
    expect(newsFromEnv({ BRAVE_API_KEY: "b" })?.feeUsd).toBe(0.005);
    expect(GNEWS_FEE_USD).toBeLessThan(0.005);
  });
});

describe("Brave behind GNews", () => {
  const brave = (n: number) => ({
    results: Array.from({ length: n }, (_, i) => ({ title: `B${i}`, url: `https://news.example/b${i}`, description: "d", profile: { name: "B" } })),
  });
  const both = { GNEWS_API_KEY: "g-secret", BRAVE_API_KEY: "b-secret" };
  const Gn = GNEWS_FEE_USD;
  const answers = (gnews: () => Response | Promise<Response>, bravePlain: () => Response = () => json(brave(4))) =>
    vi.fn(async (url: string) => (url.includes("gnews.io") ? gnews() : bravePlain()));

  it("asks Brave for a topic GNews answers with an error, and books both prices", async () => {
    const send = answers(() => new Response("no", { status: 500 }));
    const found = await newsFromEnv(both, send)?.search("q", 5, signal);
    expect(found?.items).toHaveLength(4);
    expect(found?.items[0]?.title).toBe("B0");
    expect(found?.fees).toEqual([0.005]);
    expect(found?.calls).toBe(1);
    expect(send.mock.calls.map(([url]) => new URL(url).host)).toEqual(["gnews.io", "api.search.brave.com"]);
  });

  it("asks Brave when GNews has no story even over the month, and books the three GNews requests too", async () => {
    const send = answers(() => json({ articles: [] }));
    const found = await newsFromEnv(both, send)?.search("q", 5, signal);
    expect(found?.items).toHaveLength(4);
    expect(found?.fees).toEqual([Gn, Gn, Gn, 0.005]);
    expect(found?.calls).toBe(4);
  });

  it("asks Brave when GNews does not answer in time", async () => {
    vi.useFakeTimers();
    const send = vi.fn((url: string, init: RequestInit) =>
      url.includes("gnews.io")
        ? new Promise<Response>((_resolve, reject) => init.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true }))
        : Promise.resolve(json(brave(3))),
    );
    const pending = newsFromEnv(both, send)?.search("q", 5, signal);
    await vi.advanceTimersByTimeAsync(26_000);
    const found = await pending;
    vi.useRealTimers();
    expect(found?.items).toHaveLength(3);
    expect(found?.fees).toEqual([0.005]);
  });

  it("books what GNews answered before it failed, and keeps GNews's answer when it has stories", async () => {
    let n = 0;
    const thin = answers(() => (n++ === 0 ? json({ articles: [article(1)] }) : new Response("no", { status: 503 })));
    const found = await newsFromEnv(both, thin)?.search("q", 5, signal);
    expect(found?.fees).toEqual([Gn, 0.005]);
    const fine = answers(() => json({ articles: [article(1), article(2), article(3)] }));
    const kept = await newsFromEnv(both, fine)?.search("q", 5, signal);
    expect(kept?.fees).toEqual([Gn]);
    expect(fine).toHaveBeenCalledTimes(1);
  });

  it("returns GNews's empty answer when Brave fails too, so what it cost is still booked, and throws when both failed", async () => {
    const empty = answers(
      () => json({ articles: [] }),
      () => new Response("no", { status: 500 }),
    );
    expect(await newsFromEnv(both, empty)?.search("q", 5, signal)).toEqual({ items: [], calls: 3, fees: [Gn, Gn, Gn] });
    const down = answers(
      () => new Response("no", { status: 500 }),
      () => new Response("no", { status: 502 }),
    );
    const error = await newsFromEnv(both, down)
      ?.search("q", 5, signal)
      .catch((e: unknown) => e);
    expect((error as Error).message).toBe("news search answered 502");
    expect((error as Error).message).not.toMatch(/secret/u);
  });

  it("does not fall back when the caller has given up, nor when there is no Brave key", async () => {
    const controller = new AbortController();
    const send = vi.fn(async (url: string) => {
      controller.abort(new Error("stopped"));
      return url.includes("gnews.io") ? new Response("no", { status: 500 }) : json(brave(3));
    });
    await expect(newsFromEnv(both, send)?.search("q", 5, controller.signal)).rejects.toThrow();
    expect(send).toHaveBeenCalledTimes(1);
    const alone = newsFromEnv({ GNEWS_API_KEY: "g" }, async () => new Response("no", { status: 403 }));
    await expect(alone?.search("q", 5, signal)).rejects.toThrow("news search answered 403");
  });

  it("budgets for the dearer provider while Brave is behind GNews", () => {
    expect(newsFromEnv(both)?.feeUsd).toBe(0.005);
    expect(newsFromEnv({ GNEWS_API_KEY: "g" })?.feeUsd).toBe(Gn);
  });
});
