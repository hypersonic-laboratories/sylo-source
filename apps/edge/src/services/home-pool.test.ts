import { describe, expect, it } from "vitest";
import { type HomeGateway, HomeGatewayRefused } from "../model/home-gateway.ts";
import { gatewayPool, MOST_POOL_STORIES } from "./home-pool.ts";

const story = (cluster: string) => ({
  cluster,
  title: "A story",
  description: "What happened",
  source: "example.com",
  url: `https://example.com/${cluster}`,
  publishedAt: 1000,
  topic: "world",
  tags: ["world"],
  publishers: 1,
  importance: 1,
  confidence: 1,
  links: [{ url: `https://example.com/${cluster}`, title: "A story", source: "example.com" }],
});

function gateway(answer: () => Response | Promise<Response>): { readonly port: HomeGateway; readonly sent: string[] } {
  const sent: string[] = [];
  return {
    sent,
    port: {
      call: async (input) => {
        sent.push(`${input.role} ${input.category} ${input.feature} ${new TextDecoder().decode(input.body)}`);
        return await answer();
      },
    },
  };
}

describe("the shared pool as a home reads it", () => {
  it("asks with a whole time and a number, and reads what comes back", async () => {
    const count = gateway(() => Response.json({ count: 12 }));
    expect(await gatewayPool(count.port).count(1000.5)).toBe(12);
    expect(count.sent).toEqual(['news_pool feed news {"op":"count","since":1000}']);
    const stories = [story("1")];
    const read = gateway(() => Response.json({ candidates: stories }));
    expect(await gatewayPool(read.port).candidates(2000, 180)).toEqual(stories);
    expect(read.sent).toEqual(['news_pool feed news {"op":"candidates","since":2000,"limit":180}']);
  });

  it("leaves out a story this build cannot read, so a pool of another shape never throws inside the Feed's choosing", async () => {
    const mixed = [
      story("1"),
      { ...story("2"), publishedAt: "soon" },
      { ...story("3"), links: undefined },
      { ...story("4"), title: 4 },
      null,
      "text",
      story("5"),
    ];
    const read = gateway(() => Response.json({ candidates: mixed }));
    expect((await gatewayPool(read.port).candidates(0, 10)).map((each) => each.cluster)).toEqual(["1", "5"]);
  });

  it("never asks for more stories than the gateway takes, so a larger Feed does not lose the pool", async () => {
    const read = gateway(() => Response.json({ candidates: [] }));
    await gatewayPool(read.port).candidates(0, MOST_POOL_STORIES + 400);
    await gatewayPool(read.port).candidates(0, 0);
    expect(read.sent).toEqual([
      `news_pool feed news {"op":"candidates","since":0,"limit":${MOST_POOL_STORIES}}`,
      'news_pool feed news {"op":"candidates","since":0,"limit":1}',
    ]);
  });

  it("fails rather than guess, so the Feed falls back as it does when the pool is out of reach", async () => {
    await expect(gatewayPool(gateway(() => Response.json({ count: "many" })).port).count(0)).rejects.toThrow();
    await expect(gatewayPool(gateway(() => Response.json({ candidates: {} })).port).candidates(0, 1)).rejects.toThrow();
    const refused = gateway(() => Promise.reject(new HomeGatewayRefused("unknown_role")));
    await expect(gatewayPool(refused.port).count(0)).rejects.toBeInstanceOf(HomeGatewayRefused);
  });
});
