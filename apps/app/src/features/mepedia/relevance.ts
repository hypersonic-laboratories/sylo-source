/**
 * Relevance (the founder's definition): how much relevant, current context Sylo has about a page,
 * from 0 to 1. The backend computes it for each page; until there is one, it's derived here from the
 * page's own lines, so the number on screen is always a function of what's on the page, never a
 * figure made up to look measured.
 *
 *   relevanceOf(page.facts, now)   // 0.82
 *   confidenceFor(source)          // 0.95: your own words in Chat
 *
 * Each line counts for how sure Sylo is of it (its confidence) times how fresh it is (half its weight
 * is gone after HALF_LIFE_DAYS), and the lines add up as independent evidence does:
 * 1 − Π(1 − WEIGHT · strength). One sure, fresh line gives about half; four or five make a page
 * nearly full; a page of old guesses stays low however many it has. So relevance drops as lines get
 * dated or were kept with low confidence, and rises the other way: correcting a line makes you its
 * source today (sure and fresh), forgetting one takes its share away, and a line imported from
 * another assistant adds less than your own words. It changes as memory does.
 */
import { t } from "@lingui/core/macro";

// relative, not "@/": pages/view.ts reads these under test too
import { DAY } from "../things/time";

import { isImport } from "./refs";
import type { Fact, Source } from "./types";

/** Days after which a line counts half (a season: plans and prices move, people stay). */
export const HALF_LIFE_DAYS = 60;
/** What one line at full strength contributes (two sure, fresh lines make about 0.72). */
const WEIGHT = 0.5;

/**
 * How sure Sylo is of a line, by where it came from, when nothing more specific is known: your own
 * edit is certain, your words in Chat nearly so, your calendar close behind, a page read on an errand
 * a little less (sites change), and a line pasted from another assistant less again (second-hand).
 */
export function confidenceFor(source: Source): number {
  switch (source.kind) {
    case "you":
      return 1;
    case "chat":
      return 0.95;
    case "app":
      return isImport(source) ? 0.6 : 0.9;
    case "errand":
      return 0.85;
  }
}

/** How fresh a line is at `now`: 1 when just learned, 0.5 after HALF_LIFE_DAYS, never below 0. */
export function freshness(at: number, now: number): number {
  const days = Math.max(0, now - at) / DAY;
  return Math.pow(0.5, days / HALF_LIFE_DAYS);
}

/** One line's strength: its confidence, worn by its age. */
export function lineStrength(fact: Pick<Fact, "confidence" | "source">, now: number): number {
  return Math.min(1, Math.max(0, fact.confidence)) * freshness(fact.source.at, now);
}

/** The page's relevance from its lines, rounded to the two places it's shown with. */
export function relevanceOf(facts: readonly Pick<Fact, "confidence" | "source">[], now: number): number {
  let missing = 1;
  for (const f of facts) missing *= 1 - WEIGHT * lineStrength(f, now);
  return Math.round((1 - missing) * 100) / 100;
}

/** "0.82": always two places, so the figure never changes width as it moves. */
export function relevanceFigure(r: number): string {
  return Math.min(1, Math.max(0, r)).toFixed(2);
}

/**
 * How the figure reads in words, for VoiceOver and the line under it: what's behind it, plainly
 * (say what a number is).
 */
export function relevanceWords(r: number): string {
  if (r >= 0.85) return t`Plenty that’s current`;
  if (r >= 0.6) return t`Mostly current`;
  if (r >= 0.35) return t`Some of it is dated`;
  return t`Mostly dated or unsure`;
}
