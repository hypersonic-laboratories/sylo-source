// The Feed's repeat checks in code: a post is kept only when the person hasn't had its story, its pages or nearly its headline lately, and an
// edition is kept varied. Candidates arrive strongest first, so the later of two that clash is the one dropped. What was dropped is counted
// by reason, never named. `seen` is the feed state's record of what came by in the last 30 days, pruned here to that and to its size.
//
// Pure: no IO, no clock (`now` is an ISO time in UTC, as the records keep them), no log.

import { FEED_SEEN_DAYS, FEED_SEEN_MAX, type FeedState } from "@sylo/protocol/client/feed";

/** How far back a headline counts as one the person has had, in days; and the most posts of one topic, and the likeness that makes a repeat. */
export const DEDUP_TITLE_DAYS = 14;
export const DEDUP_TOPIC_MAX = 2;
export const DEDUP_JACCARD = 0.6;

const DAY_MS = 86_400_000;

export type Seen = FeedState["seen"];

/** A post as the checks see it. Content: `title`, `topic.label`. */
export interface DedupCandidate {
  readonly title: string;
  readonly storyKey: string;
  readonly urlKeys: readonly string[];
  readonly topic: { readonly label: string };
}

/** What the person has had: the feed's `seen` record, and the headlines of posts with the time each was made. Content: `titles`. */
export interface DedupHistory {
  readonly seen: Seen;
  readonly titles: readonly { readonly title: string; readonly at: string }[];
}

/** How many candidates went, by why. */
export interface DedupDrops {
  readonly seenUrls: number;
  readonly seenStory: number;
  readonly similarTitle: number;
  readonly topicCap: number;
}

export interface Deduped<T> {
  readonly kept: T[];
  readonly drops: DedupDrops;
}

function words(title: string): string {
  return ` ${title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()} `;
}

/** The three-character runs of a headline, lower-cased and spaced by word, as a set. */
export function titleTrigrams(title: string): Set<string> {
  const text = words(title);
  const grams = new Set<string>();
  for (let index = 0; index + 3 <= text.length; index += 1) {
    grams.add(text.slice(index, index + 3));
  }
  return grams;
}

/** How alike two headlines are, 0 to 1: shared trigrams over all trigrams. Headlines with none to compare are not alike. */
export function trigramJaccard(a: string, b: string): number {
  const one = titleTrigrams(a);
  const other = titleTrigrams(b);
  let shared = 0;
  for (const gram of one) {
    shared += other.has(gram) ? 1 : 0;
  }
  const all = one.size + other.size - shared;
  return all === 0 ? 0 : shared / all;
}

function time(iso: string): number {
  return Date.parse(iso);
}

interface Held {
  readonly urls: Set<string>;
  readonly stories: Set<string>;
  readonly titles: string[];
  readonly topics: Map<string, number>;
}

const topicOf = (candidate: DedupCandidate) => candidate.topic.label.trim().toLowerCase();

function reasonToDrop(candidate: DedupCandidate, held: Held): keyof DedupDrops | undefined {
  if (candidate.urlKeys.length > 0 && candidate.urlKeys.every((key) => held.urls.has(key))) {
    return "seenUrls";
  }
  if (held.stories.has(candidate.storyKey)) {
    return "seenStory";
  }
  if (held.titles.some((earlier) => trigramJaccard(earlier, candidate.title) >= DEDUP_JACCARD)) {
    return "similarTitle";
  }
  return (held.topics.get(topicOf(candidate)) ?? 0) >= DEDUP_TOPIC_MAX ? "topicCap" : undefined;
}

/**
 * The candidates worth keeping, in order. A candidate goes when every page it cites was seen (it cites at least one), when its story key was
 * seen or is another kept candidate's, when its headline is `DEDUP_JACCARD` alike to one from the last `DEDUP_TITLE_DAYS` days or a kept
 * candidate's, and when two kept ones already carry its topic (labels compared without case). With the cap, five kept posts always span
 * three topics at least.
 */
export function dropDuplicates<T extends DedupCandidate>(candidates: readonly T[], history: DedupHistory, now: string): Deduped<T> {
  const since = time(now) - DEDUP_TITLE_DAYS * DAY_MS;
  const held: Held = {
    urls: new Set(history.seen.urls.map(({ key }) => key)),
    stories: new Set(history.seen.stories.map(({ key }) => key)),
    titles: history.titles.filter(({ at }) => time(at) >= since).map(({ title }) => title),
    topics: new Map(),
  };
  const kept: T[] = [];
  const drops = { seenUrls: 0, seenStory: 0, similarTitle: 0, topicCap: 0 };
  for (const candidate of candidates) {
    const reason = reasonToDrop(candidate, held);
    if (reason !== undefined) {
      drops[reason] += 1;
      continue;
    }
    kept.push(candidate);
    held.topics.set(topicOf(candidate), (held.topics.get(topicOf(candidate)) ?? 0) + 1);
    held.stories.add(candidate.storyKey);
    held.titles.push(candidate.title);
    for (const key of candidate.urlKeys) {
      held.urls.add(key);
    }
  }
  return { kept, drops };
}

function newest<K extends string>(entries: readonly { readonly key: K; readonly at: string }[], since: number): { key: K; at: string }[] {
  return entries
    .filter(({ at }) => time(at) >= since)
    .sort((a, b) => time(a.at) - time(b.at))
    .slice(-FEED_SEEN_MAX)
    .map(({ key, at }) => ({ key, at }));
}

/** `seen` without what is older than 30 days, and with at most `FEED_SEEN_MAX` of each kind, the oldest dropped first. */
export function pruneSeen(seen: Seen, now: string): Seen {
  const since = time(now) - FEED_SEEN_DAYS * DAY_MS;
  return { urls: newest(seen.urls, since), stories: newest(seen.stories, since) };
}

/** `seen` with a kept post's pages and story added at `now` (an entry already there is moved to `now`), then pruned. */
export function recordSeen(seen: Seen, post: Pick<DedupCandidate, "storyKey" | "urlKeys">, now: string): Seen {
  const add = <K extends string>(entries: readonly { readonly key: K; readonly at: string }[], keys: readonly K[]) => [
    ...entries.filter(({ key }) => !keys.includes(key)),
    ...keys.map((key) => ({ key, at: now })),
  ];
  return pruneSeen({ urls: add(seen.urls, post.urlKeys), stories: add(seen.stories, [post.storyKey]) }, now);
}
