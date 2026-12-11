// When a note the person asked for is told as near an older one (lab). Two notes are near when they share a subject word and a moment (a date
// or a time of day, read with the real clock in the person's zone), or when their content words are close. The one rule, for the notes desk and for the live eval. It
// only chooses a receipt's words ("Your note #19 is close to it, and both are kept"): both notes are always kept, and no word of it makes any content act.

import { seedNotes } from "@sylo/mepedia/seed";
import { SYLO_GUIDE } from "@sylo/mepedia/seed-guide";
import { closeWordSets, closeWords, factsOf, type LocalNow } from "./routine-raised.ts";

/** Words that only place a note in time: two notes sharing one of them share no subject (the moment is read apart, from the dates and times). */
const TIME_WORDS = [
  "tomorrow",
  "today",
  "tonight",
  "yesterday",
  "next",
  "this",
  "week",
  "weekend",
  "morning",
  "afternoon",
  "evening",
  "noon",
  "midnight",
  "later",
];

/**
 * The content words the guide's seed notes hold, from their own texts, and the words that only place a note in time: a word every account's first notes carry ("person",
 * "message") names no subject, so one shared with a seed note makes no two notes near.
 */
export const NOT_A_SUBJECT: ReadonlySet<string> = (() => {
  const seed = seedNotes("2026-01-01") as NonNullable<ReturnType<typeof seedNotes>>;
  const texts = [...Object.values(SYLO_GUIDE.notes), ...Object.values(seed.you), ...Object.values(seed.sylo)];
  return new Set([...texts.flatMap((text) => [...closeWords(text)]), ...TIME_WORDS]);
})();

/** The dates (`MM-DD`, a weekday's too) and times of day (`t14:00`) a text names, read at `now`: "next Tuesday at 2 pm" and "Tue 17 Nov 14:00" share both. */
export function momentsOf(text: string, now: LocalNow): ReadonlySet<string> {
  const found = new Set<string>();
  for (const fact of factsOf(text, now, true)) {
    if (/^~?\d{2}-\d{2}$/u.test(fact)) {
      found.add(fact.replace("~", ""));
    } else if (/^t\d{2}:\d{2}$/u.test(fact)) {
      found.add(fact);
    }
  }
  return found;
}

/** What `isNear` reads of a note: its content words and its moments. */
export interface NearReading {
  readonly words: ReadonlySet<string>;
  readonly moments: ReadonlySet<string>;
}

/** A note's reading, its moments read at `now` (when it was written, in the person's zone). */
export function nearReading(text: string, now: LocalNow): NearReading {
  return { words: closeWords(text), moments: momentsOf(text, now) };
}

/** Whether two notes are near: one subject word and one moment in common, or content words close to each other (`closeWordSets`), dated or not. */
export function isNear(mine: NearReading, theirs: NearReading): boolean {
  if (closeWordSets(mine.words, theirs.words)) {
    return true;
  }
  return [...mine.words].some((word) => !NOT_A_SUBJECT.has(word) && theirs.words.has(word)) && [...mine.moments].some((moment) => theirs.moments.has(moment));
}
