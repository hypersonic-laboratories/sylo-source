/**
 * The one plain sentence under the growth screen's header, built from counts alone and said by Sylo in the first person: a template over the period's number
 * of facts, the pages those facts were mostly about and how many pages it started. No model is asked; the same numbers always read the same.
 *
 *   I learned 33 things about you this week, mostly about Car search and Mill Road, and started 1 new page.
 *   I learned 1 thing about you today, about Dr Osei.
 *   I learned 143 things about you that week.
 *   I haven't learned anything new about you today yet.
 *   I learned nothing new about you that week.
 *
 * Zero, one and many each have their own shape, in every period. A page is named only by facts that are not sensitive, and never yours or a
 * reference article (the caller leaves those out of `top`).
 */
import { plural, t } from "@lingui/core/macro";

import { type Period, whenWords } from "./periods";

/** A piece of the sentence; `strong` ones are what the eye is to find (the numbers and the pages' names). */
export type StoryPart = { text: string; strong?: boolean };

export type StoryInput = {
  period: Period;
  /** The clock the period's words are read against. */
  now: number;
  facts: number;
  /** The pages the facts were about, the most first (names and how many facts of the period each has). */
  top: readonly { name: string; n: number }[];
  newPages: number;
};

/** How many pages the sentence names at most. */
export const NAMED = 2;

/** A name or two for the sentence: "Ana", "Ana and Sam". */
function namesIn(names: readonly string[]): string {
  const [first = "", second = ""] = names;
  return names.length > 1 ? t`${first} and ${second}` : first;
}

/** The period as the sentence says it: "today", "this week", "that week" for a past day or week, "in November", "in 2025". */
function learnedWhen(period: Period, now: number): string {
  if (period.current || period.mode === "month" || period.mode === "year" || period.last) return whenWords(period, now);
  return period.mode === "day" ? t`that day` : t`that week`;
}

/**
 * The whole sentence is one message per shape, so each language orders it its own way; the parts to see (the numbers and the pages' names) are found in
 * the finished text, in the order they were put in.
 */
function partsOf(text: string, strong: readonly string[]): StoryPart[] {
  const parts: StoryPart[] = [];
  let at = 0;
  for (const word of strong) {
    const found = word === "" ? -1 : text.indexOf(word, at);
    if (found < 0) continue;
    if (found > at) parts.push({ text: text.slice(at, found) });
    parts.push({ text: word, strong: true });
    at = found + word.length;
  }
  if (at < text.length) parts.push({ text: text.slice(at) });
  return parts;
}

export function storyOf(input: StoryInput): StoryPart[] {
  const { period, now, facts, top, newPages } = input;
  const when = learnedWhen(period, now);
  if (facts === 0) {
    return [{ text: period.current ? t`I haven't learned anything new about you ${when} yet.` : t`I learned nothing new about you ${when}.` }];
  }
  const things = plural(facts, { one: "# thing", other: "# things" });
  const named = top.slice(0, NAMED).map((each) => each.name);
  const names = namesIn(named);
  const pages = newPages > 0 ? plural(newPages, { one: "# new page", other: "# new pages" }) : "";
  const share = top.slice(0, NAMED).reduce((sum, each) => sum + each.n, 0) / facts;
  // one fact is "about" its page; many are "mostly about" the pages that hold at least half of them, else just "including"
  const lead = named.length === 0 ? "none" : facts === 1 ? "about" : share >= 0.5 ? "mostly" : "including";
  let text: string;
  if (newPages > 0) {
    if (lead === "none") text = t`I learned ${things} about you ${when} and started ${pages}.`;
    else if (lead === "about") text = t`I learned ${things} about you ${when}, about ${names}, and started ${pages}.`;
    else if (lead === "mostly") text = t`I learned ${things} about you ${when}, mostly about ${names}, and started ${pages}.`;
    else text = t`I learned ${things} about you ${when}, including ${names}, and started ${pages}.`;
  } else if (lead === "none") text = t`I learned ${things} about you ${when}.`;
  else if (lead === "about") text = t`I learned ${things} about you ${when}, about ${names}.`;
  else if (lead === "mostly") text = t`I learned ${things} about you ${when}, mostly about ${names}.`;
  else text = t`I learned ${things} about you ${when}, including ${names}.`;
  return partsOf(text, [things, ...named, pages]);
}

/** The sentence as plain text (what a screen reader hears, and what the tests read). */
export function storyText(parts: readonly StoryPart[]): string {
  return parts.map((part) => part.text).join("");
}
