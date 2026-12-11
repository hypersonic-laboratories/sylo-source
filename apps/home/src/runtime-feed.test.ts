// The Feed at home, in the workerd a home ships: an edition chosen from the shared news pool, read through the relay's gateway with a time and a number, and
// the model's choice made on the person's own computer.

import { rmSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildOnce, type Home, modelStream, Phone, startHome, testRoot } from "./test-runtime.ts";
import { until } from "./testing.ts";

const STORIES = 14;

function story(at: number) {
  const title = `A plain headline about harbours and shipping, number ${at}`;
  return {
    cluster: String(at),
    title,
    description: `${title}. The outlet says more in two sentences about what happened and why it matters to readers.`,
    source: `Outlet ${at}`,
    url: `https://news${at}.example.net/story-${at}`,
    publishedAt: Date.now() - 3_600_000,
    topic: "general",
    tags: ["world"],
    publishers: 1,
    importance: 1.2,
    confidence: 0.3,
    links: [{ url: `https://news${at}.example.net/story-${at}`, title, source: `Outlet ${at}` }],
  };
}

const json = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

describe("the Feed at home", () => {
  const root = testRoot();
  let built: ReturnType<typeof buildOnce>;
  let home: Home;

  beforeAll(async () => {
    built = buildOnce(root);
    home = await startHome(root, built, 2000, {}, { minor: 23 });
  }, 60_000);

  afterAll(async () => {
    await home.stop();
    rmSync(root, { recursive: true, force: true });
  });

  it("writes an edition from the shared pool, whose reads carry a time and a number and nothing of the person", async () => {
    const { relay, world } = home;
    const stories = Array.from({ length: STORIES }, (_, at) => story(at + 1));
    const picks = stories.slice(0, 4).map((_, at) => ({ id: `s${at + 1}`, topic: "world", why: "It is about what they follow." }));
    relay.answer = (request, body) => {
      if (request.role === "news_pool") {
        const asked = JSON.parse(new TextDecoder().decode(body)) as { op: string };
        return { status: 200, body: json(asked.op === "count" ? { count: stories.length } : { candidates: stories }) };
      }
      if (request.role === "embedding") {
        return { status: 200, body: json({ vectors: [] }) };
      }
      return { status: 200, body: modelStream(JSON.stringify({ picks })) };
    };
    const phone = await Phone.open(world, relay);
    await phone.connect();
    phone.say({ type: "feed_refresh", opId: "r-1", trigger: "pull" });
    await until(() => phone.inner.filter((frame) => frame.type === "feed_post").length >= 3, 40_000, "the posts of the edition");

    const reads = relay.gateway.filter((call) => call.request.role === "news_pool");
    expect(reads.length).toBeGreaterThanOrEqual(2);
    for (const read of reads) {
      expect(read.request).toMatchObject({ category: "feed", feature: "news", params: {} });
      const asked = JSON.parse(new TextDecoder().decode(read.body)) as Record<string, unknown>;
      expect(Object.keys(asked).filter((name) => !["op", "since", "limit"].includes(name))).toEqual([]);
    }
    expect(relay.gateway.some((call) => call.request.role === "search")).toBe(false);
    phone.close();
  }, 90_000);
});
