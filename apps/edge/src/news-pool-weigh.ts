// What the shared pool knows about a story or a cluster without storing anything: the key of a headline, the text a meaning is made of, the tags a cluster
// is given once, and how much a cluster matters and how sure the pool is it is real. Pure functions over plain values, so they run anywhere.

import { keysOf } from "@sylo/loop/feed-curate";
import type { PoolStory } from "./news-pool-fetch.ts";

function cosine(a: Float32Array, b: Float32Array): number {
  let dot = 0;
  let left = 0;
  let right = 0;
  for (let at = 0; at < a.length && at < b.length; at += 1) {
    const x = a[at] ?? 0;
    const y = b[at] ?? 0;
    dot += x * y;
    left += x * x;
    right += y * y;
  }
  return left === 0 || right === 0 ? 0 : dot / Math.sqrt(left * right);
}

/** Two stories whose texts are this alike (cosine) are one event. Measured on real editions (see the Feed's same-event check). */
export const SAME_EVENT = 0.66;
const SPREAD_MS = 3 * 3_600_000;
const MEANING_CHARS = 600;
const TAGS_PER_CLUSTER = 3;

/** What each tag is, in words, for the embedding to find the nearest by meaning: no word list in any language, one phrase each. */
export const TAG_TEXT: Readonly<Record<string, string>> = Object.freeze({
  tech: "consumer technology, apps, devices and software",
  ai: "artificial intelligence, AI models and machine learning",
  business: "companies, deals, earnings and the economy",
  markets: "stock markets, investing and interest rates",
  world: "world news, international affairs and conflict",
  politics: "politics, elections and government",
  sports: "sports, matches and athletes",
  science: "science, research and discoveries",
  health: "health, medicine and wellbeing",
  entertainment: "film, television, music and celebrities",
  games: "video games and gaming",
  climate: "climate, energy and the environment",
  culture: "art, books, design and culture",
  space: "space exploration, rockets and astronomy",
});
export const tagNames = (): string[] => Object.keys(TAG_TEXT);
/** A feed's or a topic's own label as a tag, where it is one. */
const LABEL_TAGS: Readonly<Record<string, string>> = Object.freeze({
  technology: "tech",
  ai: "ai",
  business: "business",
  world: "world",
  general: "world",
  sports: "sports",
  science: "science",
  health: "health",
  entertainment: "entertainment",
  games: "games",
  climate: "climate",
  space: "space",
  crypto: "markets",
  "venture capital": "business",
  startups: "business",
});

/** A story's key by its headline: the sorted stems of its meaningful words. Empty for a headline too short to tell from another. */
export function titleKey(title: string): string {
  const keys = keysOf(title);
  return keys.size < 3 ? "" : [...keys].sort().join(" ");
}

export const embedText = (title: string, description: string): string => (description === "" ? title : `${title}. ${description}`).slice(0, MEANING_CHARS);

export interface Row {
  readonly url: string;
  readonly cluster: number;
  readonly title: string;
  readonly description: string;
  readonly source: string;
  readonly outlet: string;
  readonly kind: string;
  readonly publishedAt: number;
  readonly image: string | undefined;
  readonly agg: string | undefined;
  readonly aggRank: number;
  readonly topic: string;
}

/** What an aggregator's page adds to a story's weight: Techmeme's pick counts most, a front-page place on Hacker News more near the top. */
function aggregatorBonus(rows: readonly Row[]): number {
  let bonus = 0;
  for (const row of rows) {
    if (row.agg === "techmeme") {
      bonus += 1;
    } else if (row.agg === "hn") {
      bonus += row.aggRank > 0 && row.aggRank <= 10 ? 1 : 0.5;
    } else if (row.agg === "google") {
      bonus += 0.5;
    }
  }
  return Math.min(2, bonus);
}

/** How much a cluster matters and how sure the pool is it is real, from the outlets that ran it, the aggregators that carry it and how lately it spread. */
export function weighCluster(rows: readonly Row[], now: number): { readonly publishers: number; readonly importance: number; readonly confidence: number } {
  const direct = rows.filter((row) => row.kind !== "google");
  const outlets = new Set(direct.map((row) => row.outlet).filter((outlet) => outlet !== ""));
  const publishers = Math.max(1, outlets.size);
  const agg = aggregatorBonus(rows);
  const recent = new Set(direct.filter((row) => now - row.publishedAt <= SPREAD_MS).map((row) => row.outlet)).size;
  const spread = Math.min(1, recent / 4);
  const importance = Math.min(6, 1 + Math.log2(publishers) + agg + 0.5 * spread);
  const topHeadline = direct.some((row) => row.kind === "gnews" && row.topic !== "" && !row.agg) ? 0.05 : 0;
  const confidence = Math.min(1, 0.3 + 0.2 * (publishers - 1) + (agg > 0 ? 0.2 : 0) + topHeadline);
  return { publishers, importance: Math.round(importance * 100) / 100, confidence: Math.round(confidence * 100) / 100 };
}

/** The anchor a vector is nearest to, and how near. */
export function nearest(
  vector: Float32Array,
  anchors: readonly { readonly cluster: number; readonly vector: Float32Array }[],
): { readonly cluster: number; readonly score: number } {
  let best = { cluster: 0, score: -1 };
  for (const anchor of anchors) {
    const score = cosine(vector, anchor.vector);
    if (score > best.score) {
      best = { cluster: anchor.cluster, score };
    }
  }
  return best;
}

const aggregated = (story: PoolStory): boolean => story.kind === "techmeme" || story.kind === "hn" || story.kind === "google";

/**
 * Two copies of one address, field by field: the outlet's own copy leads (its headline and publisher), with the longer description and whichever has a
 * picture, and an aggregator's place on the page is kept from whichever copy had it.
 */
export function merged(had: PoolStory, next: PoolStory): PoolStory {
  const [lead, other] = aggregated(had) && !aggregated(next) ? [next, had] : [had, next];
  const mark = [had, next].find((each) => aggregated(each) && each.rank !== undefined);
  return {
    ...lead,
    description: other.description.length > lead.description.length ? other.description : lead.description,
    image: lead.image ?? other.image,
    rank: mark?.rank ?? lead.rank,
    kind: mark?.kind ?? lead.kind,
  };
}

/** The tags of a new cluster, once and for good: its section's own label if it is one, then the nearest by meaning. */
export function tagsFor(story: PoolStory, vector: Float32Array, protos: readonly { readonly tag: string; readonly vector: Float32Array }[]): string[] {
  const tags: string[] = [];
  const labelled = LABEL_TAGS[story.topic.toLowerCase()];
  if (labelled !== undefined) {
    tags.push(labelled);
  }
  const near = protos.map((each) => ({ tag: each.tag, near: cosine(vector, each.vector) })).sort((a, b) => b.near - a.near);
  for (const each of near) {
    if (tags.length >= TAGS_PER_CLUSTER) {
      break;
    }
    if (!tags.includes(each.tag)) {
      tags.push(each.tag);
    }
  }
  return tags.slice(0, TAGS_PER_CLUSTER);
}
