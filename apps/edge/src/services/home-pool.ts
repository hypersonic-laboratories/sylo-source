// The shared news pool as a home reads it: through the gateway, each read carrying a time and a number, and nothing of the person. The Feed chooses from
// what comes back on the person's own computer, as it does in the cloud, and a read that fails is the Feed's to fall back from.
import type { PoolCandidate } from "@sylo/loop/feed-choose";
import type { PoolReader } from "../feed.ts";
import { askJson, type HomeGateway, jsonBody } from "../model/home-gateway.ts";

/** The most stories a read may name (home spec, rule 27): a larger number is refused whole, so the home asks for no more. */
export const MOST_POOL_STORIES = 200;

/** Whether `value` has the parts of a `PoolCandidate` that the Feed reads without a guard: text for its cluster, title, url and source, a time, and a list of links. */
function isCandidate(value: unknown): value is PoolCandidate {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const story = value as Record<string, unknown>;
  return (
    typeof story.cluster === "string" &&
    typeof story.title === "string" &&
    typeof story.url === "string" &&
    typeof story.source === "string" &&
    typeof story.publishedAt === "number" &&
    Number.isFinite(story.publishedAt) &&
    Array.isArray(story.links)
  );
}

export function gatewayPool(gateway: HomeGateway): PoolReader {
  const ask = (body: Readonly<Record<string, unknown>>) => askJson(gateway, { role: "news_pool", category: "feed", feature: "news", body: jsonBody(body) });
  return {
    count: async (sinceMs) => {
      const { count } = await ask({ op: "count", since: Math.floor(sinceMs) });
      if (typeof count !== "number") {
        throw new Error("the pool's count is not a number");
      }
      return count;
    },
    candidates: async (sinceMs, limit) => {
      const { candidates } = await ask({ op: "candidates", since: Math.floor(sinceMs), limit: Math.min(Math.max(1, Math.floor(limit)), MOST_POOL_STORIES) });
      if (!Array.isArray(candidates)) {
        throw new Error("the pool's stories are not a list");
      }
      // An edition of the pool newer than this home's build may shape a story differently: one this build cannot read is left out, never thrown inside the Feed's choosing.
      return candidates.filter(isCandidate);
    },
  };
}
