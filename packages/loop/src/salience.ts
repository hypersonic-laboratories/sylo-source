// How much a fact weighs now: what it matters (importance), how long ago it was last said and how often it was. Computed when asked and never
// stored, so the clock alone changes nothing kept. The wire carries importance and confidence as whole percents; the store keeps them as
// hundredths, and `toPercent` and `fromPercent` are the only way between the two.
import type { Note } from "./store.ts";

/** What a fact with no importance counts as. */
export const DEFAULT_IMPORTANCE = 0.5;
/** The step one more time a fact is said raises its importance by. */
export const REINFORCE_STEP = 0.1;
/** At or above this a fact does not decay. */
export const IMPORTANCE_NO_DECAY = 0.7;
/** At or above this (and below `IMPORTANCE_NO_DECAY`) a fact's half-life is `HALF_LIFE_MIDDLE_DAYS`; below it, `HALF_LIFE_LOW_DAYS`. */
export const IMPORTANCE_MIDDLE = 0.3;
export const HALF_LIFE_MIDDLE_DAYS = 180;
export const HALF_LIFE_LOW_DAYS = 30;
/** Each time a fact was said again adds this to its boost, up to `BOOST_MAX_REPEATS` repeats. */
export const BOOST_PER_REPEAT = 0.1;
export const BOOST_MAX_REPEATS = 5;

const DAY_MS = 86_400_000;

/** A number from 0 to 1 in hundredths as the wire's whole percent. */
export function toPercent(unit: number): number {
  return Math.round(unit * 100);
}

/** The whole percent of the wire (0 to 100, already checked there) as the hundredths a note keeps; one outside it is held to it. */
export function fromPercent(percent: number): number {
  return Math.min(100, Math.max(0, Math.round(percent))) / 100;
}

/** The members of a note that weight and reinforcement read. */
export type Weighted = Pick<Note, "at" | "changed" | "importance" | "importanceBy" | "seen" | "lastSeen" | "version">;

/**
 * `note` said again at `at`: seen one more, last seen `at`, and its importance one step up (capped at 1) unless the person pinned it. Its
 * version is one more and who wrote it, and when its words changed, are as they were. Nothing else changes, `faded` included.
 */
export function reinforce<N extends Weighted>(note: N, at: number): N {
  const importance =
    note.importanceBy === "you" ? note.importance : Math.min(1, Math.round(((note.importance ?? DEFAULT_IMPORTANCE) + REINFORCE_STEP) * 100) / 100);
  return {
    ...note,
    ...(importance === undefined ? {} : { importance }),
    seen: (note.seen ?? 1) + 1,
    lastSeen: at,
    version: note.version + 1,
  };
}

function halfLifeDays(importance: number): number | undefined {
  if (importance >= IMPORTANCE_NO_DECAY) {
    return undefined;
  }
  return importance >= IMPORTANCE_MIDDLE ? HALF_LIFE_MIDDLE_DAYS : HALF_LIFE_LOW_DAYS;
}

/**
 * What a fact weighs at `now`: its importance (0.5 when it has none), times a decay by the age since it was last said (`lastSeen`, else when
 * its words last changed, else when it was kept) with a half-life of 180 days from importance 0.3 and 30 days below, none from 0.7, times a
 * boost of 0.1 for each time it was said again, up to five. The same for the same note and clock; a clock before the note counts as no age.
 */
export function salience(note: Pick<Weighted, "at" | "changed" | "importance" | "seen" | "lastSeen">, now: number): number {
  const importance = note.importance ?? DEFAULT_IMPORTANCE;
  const age = Math.max(0, now - (note.lastSeen ?? note.changed ?? note.at));
  const life = halfLifeDays(importance);
  const decay = life === undefined ? 1 : 0.5 ** (age / (life * DAY_MS));
  const boost = 1 + BOOST_PER_REPEAT * Math.min(Math.max(0, (note.seen ?? 1) - 1), BOOST_MAX_REPEATS);
  return importance * decay * boost;
}
