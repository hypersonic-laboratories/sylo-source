// The page-view collector in workerd: what a view may hold, who is never counted, what is written, and what is never kept.
import { runDurableObjectAlarm, runInDurableObject, SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { answerCollect } from "./collect.ts";
import { PAGE_VIEW_SCRIPT } from "./collect-script.ts";
import type { LinkEnv } from "./config.ts";
import { pageOf } from "./paths.ts";
import { dataPoint, readView, screenBucket, type ViewsEnv, visitorHash } from "./views.ts";

const vars = env as LinkEnv;
const HOST = "https://sylo.im";
const ORIGIN = "https://sylo.im";
const CHROME = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36";
const NOON = new Date("2099-03-04T12:00:00Z");

/** The environment with a dataset that keeps what is written, and the real day-salt object. */
function recorder(): { readonly views: ViewsEnv; readonly written: AnalyticsEngineDataPoint[] } {
  const written: AnalyticsEngineDataPoint[] = [];
  return {
    written,
    views: { ...(vars.DAY_SALT === undefined ? {} : { DAY_SALT: vars.DAY_SALT }), VIEWS: { writeDataPoint: (point) => void written.push(point ?? {}) } },
  };
}

async function beacon(
  views: ViewsEnv,
  body: unknown,
  headers: Record<string, string> = {},
  now = NOON,
): Promise<{ readonly response: Response; readonly done: Promise<unknown[]> }> {
  const work: Promise<unknown>[] = [];
  const request = new Request(`${HOST}/c`, {
    method: "POST",
    body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { origin: ORIGIN, "user-agent": CHROME, "cf-connecting-ip": "203.0.113.7", ...headers },
  });
  const { response } = await answerCollect(request, views, (promise) => work.push(promise), now);
  return { response, done: Promise.all(work) };
}

describe("the pages a count may name", () => {
  it("maps the known pages as they are, without a query, a fragment, a trailing slash or capitals", () => {
    expect(pageOf("/")).toBe("/");
    expect(pageOf("/download")).toBe("/download");
    expect(pageOf("/Pricing/")).toBe("/pricing");
    expect(pageOf("/privacy?email=a@b.c#top")).toBe("/privacy");
    expect(pageOf("/ko/pricing")).toBe("/ko/pricing");
    expect(pageOf("/ko")).toBe("/ko");
    expect(pageOf("/legal/terms")).toBe("/legal/terms");
  });

  it("collapses every blog post to /blog/*, and the blog's own page stays", () => {
    expect(pageOf("/blog")).toBe("/blog");
    expect(pageOf("/blog/how-we-seal-your-notes")).toBe("/blog/*");
    expect(pageOf("/blog/2026/a-post?utm_source=x")).toBe("/blog/*");
  });

  it("collapses anything else to other, so a path a visitor typed is never a stored value", () => {
    for (const path of ["/u/alice", "/download/mac", "/p", "/ko/blog", "//evil.example", "no-slash", `/${"a".repeat(300)}`, ""]) {
      expect(pageOf(path), path).toBe("other");
    }
  });
});

describe("what a view holds", () => {
  it("reduces a referrer to its hostname, drops the site's own, and drops what is no hostname", () => {
    const referrer = (r: unknown) => readView({ p: "/", r })?.referrer;
    expect(referrer("https://www.News.Example.com/story?id=7#x")).toBe("news.example.com");
    expect(referrer("news.example.com")).toBe("news.example.com");
    expect(referrer("https://sylo.im/pricing")).toBe("");
    expect(referrer("www.sylo.im")).toBe("");
    expect(referrer("https://app.sylo.im/")).toBe("");
    expect(referrer("not a host")).toBe("");
    expect(referrer(42)).toBe("");
    expect(referrer(undefined)).toBe("");
  });

  it("lowercases the campaign tags, keeps them to 32 characters of [a-z0-9._-], and files the rest under other", () => {
    const tags = (s: unknown, m: unknown, c: unknown) => {
      const view = readView({ p: "/", s, m, c });
      return [view?.source, view?.medium, view?.campaign];
    };
    expect(tags("Newsletter", "email", "Spring_26.v2")).toEqual(["newsletter", "email", "spring_26.v2"]);
    expect(tags("a b", "x".repeat(33), "<script>")).toEqual(["other", "other", "other"]);
    expect(tags("", undefined, 7)).toEqual(["", "", ""]);
    expect(tags("x".repeat(32), "é", "a@b.c")).toEqual(["x".repeat(32), "other", "other"]);
  });

  it("buckets the width and refuses a width that is no plausible number", () => {
    expect([0, 599, 600, 1023, 1024, 1599, 1600, 5000].map(screenBucket)).toEqual([
      "<600",
      "<600",
      "600-1024",
      "600-1024",
      "1024-1600",
      "1024-1600",
      "1600+",
      "1600+",
    ]);
    for (const width of ["800", -1, Number.NaN, 1e9, null, undefined]) {
      expect(screenBucket(width), String(width)).toBe("");
    }
  });

  it("is nothing without a path, or from something that isn't an object", () => {
    for (const body of [null, [], "x", 3, {}, { p: 3 }]) {
      expect(readView(body)).toBeUndefined();
    }
  });
});

describe("the beacon", () => {
  it("writes exactly one data point of the one shape: the visitor as the only index, six closed blobs and a count of one", async () => {
    const { views, written } = recorder();
    const { response, done } = await beacon(views, { p: "/pricing", r: "https://www.news.example.com/a", s: "News", m: "email", c: "spring", w: 1280 });
    await done;
    expect(response.status).toBe(204);
    expect(written).toHaveLength(1);
    const point = written[0] as AnalyticsEngineDataPoint;
    expect(Object.keys(point).sort()).toEqual(["blobs", "doubles", "indexes"]);
    expect(point.blobs).toEqual(["/pricing", "news.example.com", "news", "email", "spring", "1024-1600"]);
    expect(point.doubles).toEqual([1]);
    expect(point.indexes).toHaveLength(1);
    expect(point.indexes?.[0]).toMatch(/^[0-9a-f]{32}$/);
  });

  it("holds neither the address, the User-Agent, nor any query of the path, anywhere in what it writes", async () => {
    const { views, written } = recorder();
    const { done } = await beacon(views, { p: "/privacy?email=a@b.c", r: "https://example.com/p?token=secret", w: 800 });
    await done;
    expect(written).toHaveLength(1);
    const text = JSON.stringify(written);
    for (const secret of ["203.0.113.7", "Mozilla", "Chrome", "a@b.c", "email=", "token", "secret", "?"]) {
      expect(text, secret).not.toContain(secret);
    }
    expect((written[0] as AnalyticsEngineDataPoint).blobs?.[0]).toBe("/privacy");
  });

  it("writes nothing for Do Not Track, Global Privacy Control, a robot, a missing address or an origin that is not the site's", async () => {
    const refused: Record<string, string>[] = [
      { dnt: "1" },
      { "sec-gpc": "1" },
      { "user-agent": "Mozilla/5.0 (compatible; Googlebot/2.1)" },
      { "user-agent": "HeadlessChrome/141" },
      { "user-agent": "Slackbot-LinkExpanding 1.0" },
      { "user-agent": "facebookexternalhit link preview" },
      { "user-agent": "Some Crawler" },
      { "user-agent": "Spider/1.0" },
      { origin: "https://evil.example" },
    ];
    for (const headers of refused) {
      const { views, written } = recorder();
      const { response, done } = await beacon(views, { p: "/" }, headers);
      await done;
      expect(response.status, JSON.stringify(headers)).toBe(204);
      expect(written, JSON.stringify(headers)).toEqual([]);
    }
    const { views, written } = recorder();
    const request = new Request(`${HOST}/c`, { method: "POST", body: '{"p":"/"}', headers: { origin: ORIGIN, "user-agent": CHROME } });
    const work: Promise<unknown>[] = [];
    await answerCollect(request, views, (promise) => work.push(promise), NOON);
    await Promise.all(work);
    expect(written).toEqual([]);
  });

  it("has read the beacon's body before it answers, since a request's body cannot be read once its response has gone", async () => {
    const { views, written } = recorder();
    let read = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        read = true;
        controller.enqueue(new TextEncoder().encode('{"p":"/"}'));
        controller.close();
      },
    });
    const request = new Request(`${HOST}/c`, {
      method: "POST",
      body,
      headers: { origin: ORIGIN, "user-agent": CHROME, "cf-connecting-ip": "203.0.113.7" },
      duplex: "half",
    } as RequestInit);
    const work: Promise<unknown>[] = [];
    const { response } = await answerCollect(request, views, (promise) => work.push(promise), NOON);
    expect(response.status).toBe(204);
    expect(read).toBe(true);
    expect(work).toHaveLength(1);
    await Promise.all(work);
    expect(written).toHaveLength(1);
  });

  it("answers 204 and writes nothing for a body that is not a view, one too large, or an environment with no dataset", async () => {
    const { views, written } = recorder();
    for (const body of ["not json", "[]", '{"p":3}', JSON.stringify({ p: "/", pad: "x".repeat(3000) })]) {
      const { response, done } = await beacon(views, body);
      await done;
      expect(response.status).toBe(204);
    }
    const bare = await beacon({}, { p: "/" });
    await bare.done;
    expect([bare.response.status, written]).toEqual([204, []]);
  });

  it("answers the site's origin with CORS and no one else, and sets no cookie", async () => {
    const { views } = recorder();
    const own = (await beacon(views, { p: "/" })).response;
    expect(own.headers.get("access-control-allow-origin")).toBe(ORIGIN);
    const other = (await beacon(views, { p: "/" }, { origin: "https://evil.example" })).response;
    expect(other.headers.get("access-control-allow-origin")).toBeNull();
    for (const response of [own, other]) {
      expect(response.headers.get("set-cookie")).toBeNull();
    }
    const live = await SELF.fetch(`${HOST}/c`, {
      method: "POST",
      body: '{"p":"/"}',
      headers: { origin: ORIGIN, cookie: "a=b", "cf-connecting-ip": "203.0.113.7" },
    });
    expect([live.status, live.headers.get("set-cookie")]).toEqual([204, null]);
    const preflight = await SELF.fetch(`${HOST}/c`, { method: "OPTIONS", headers: { origin: ORIGIN } });
    expect([preflight.status, preflight.headers.get("access-control-allow-origin"), preflight.headers.get("set-cookie")]).toEqual([204, ORIGIN, null]);
    expect((await SELF.fetch(`${HOST}/c`)).status).toBe(405);
  });
});

describe("the visitor", () => {
  it("is the same for the same address and User-Agent on the same day, and differs by either", async () => {
    const { views, written } = recorder();
    for (const headers of [{}, {}, { "cf-connecting-ip": "203.0.113.8" }, { "user-agent": `${CHROME} Edg/141` }]) {
      await (await beacon(views, { p: "/" }, headers)).done;
    }
    const [first, again, otherAddress, otherAgent] = written.map((point) => point.indexes?.[0]);
    expect(first).toBe(again);
    expect(new Set([first, otherAddress, otherAgent]).size).toBe(3);
  });

  it("differs on the next day, which has its own salt", async () => {
    const { views, written } = recorder();
    await (await beacon(views, { p: "/" }, {}, new Date("2099-03-04T23:59:59Z"))).done;
    await (await beacon(views, { p: "/" }, {}, new Date("2099-03-05T00:00:01Z"))).done;
    expect(written[0]?.indexes?.[0]).not.toBe(written[1]?.indexes?.[0]);
  });

  it("is not rebuilt once the day's salt is gone: its alarm, at the day's end, deletes everything the object holds", async () => {
    const { views, written } = recorder();
    const day = "2099-03-04";
    const stub = vars.DAY_SALT?.get(vars.DAY_SALT.idFromName(day));
    expect(stub).toBeDefined();
    await (await beacon(views, { p: "/" })).done;
    const alarm = await runInDurableObject(stub as NonNullable<typeof stub>, (_instance, state) => state.storage.getAlarm());
    expect(alarm).toBe(Date.parse("2099-03-05T00:00:00Z"));
    expect(await runDurableObjectAlarm(stub as NonNullable<typeof stub>)).toBe(true);
    const left = await runInDurableObject(stub as NonNullable<typeof stub>, async (_instance, state) => [
      await state.storage.list(),
      await state.storage.getAlarm(),
    ]);
    expect([[...(left[0] as Map<string, unknown>)], left[1]]).toEqual([[], null]);
    await (await beacon(views, { p: "/" })).done;
    expect(written[0]?.indexes?.[0]).not.toBe(written[1]?.indexes?.[0]);
  });

  it("hashes to 32 hex digits and leaves nothing of its inputs in them", async () => {
    const hash = await visitorHash("salt", "203.0.113.7", CHROME);
    expect(hash).toMatch(/^[0-9a-f]{32}$/);
    expect(dataPoint(hash, readView({ p: "/" }) as NonNullable<ReturnType<typeof readView>>).indexes).toEqual([hash]);
  });
});

describe("/c.js", () => {
  it("is served for a day as JavaScript, under 1.5 KB, with no cookie or storage in it, and sets none", async () => {
    const response = await SELF.fetch(`${HOST}/c.js`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("javascript");
    expect(response.headers.get("cache-control")).toBe("public, max-age=86400");
    expect(response.headers.get("set-cookie")).toBeNull();
    const body = await response.text();
    expect(body).toBe(PAGE_VIEW_SCRIPT);
    expect(new TextEncoder().encode(body).length).toBeLessThan(1536);
    expect(body).not.toMatch(/cookie|localStorage|sessionStorage|indexedDB/i);
  });

  it("posts to /c of the host it was loaded from, sends no query of the page, and stands down for the signals", () => {
    expect(PAGE_VIEW_SCRIPT).toContain('new URL("/c",s.src)');
    expect(PAGE_VIEW_SCRIPT).toContain("l.pathname");
    expect(PAGE_VIEW_SCRIPT).not.toMatch(/\.hash|location\.href|\bl\.href/);
    expect(PAGE_VIEW_SCRIPT).toContain("doNotTrack");
    expect(PAGE_VIEW_SCRIPT).toContain("globalPrivacyControl");
  });
});
