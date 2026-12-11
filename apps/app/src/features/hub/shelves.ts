/**
 * What the Hub's screens list, from the catalogue and from what this build has: the apps it ships (hub spec, rule 13), the skills it can send a person to
 * try, the souls, and the entries that have a story to tell at the top. Pure, so each choice is tested as it is.
 */
import { t } from "@lingui/core/macro";

import { type AppPageEntry, browsable, type Catalogue, type HubEntry, type SkillEntry, type SoulEntry } from "./catalogue";
import { type Offer, offered } from "./skills";

export interface Shelves {
  readonly apps: readonly AppPageEntry[];
  readonly skills: readonly SkillEntry[];
  readonly souls: readonly SoulEntry[];
  /** The entries with a story, in the order the cards come: apps, then skills, then souls, each by its rank. */
  readonly stories: readonly HubEntry[];
}

/** The page of the skills a person saved, addressed as an entry's id is (`/hub/page?id=your-skills`); no entry takes the id. */
export const YOUR_SKILLS_ID = "your-skills";

/** How many cards the carousel holds: a Hub with more stories than this is leaving some for later. */
export const STORY_MAX = 5;

export function shelvesOf(catalogue: Catalogue, has: (app: string) => boolean, offer: Offer): Shelves {
  // An app that runs in a sandbox from the Hub needs nothing of this build; any other must be one this build ships (rule 13).
  const apps = catalogue.apps.filter((entry) => browsable(entry) && (entry.isolate !== undefined || has(entry.app)));
  const skills = offered(catalogue.skills, offer).filter(browsable);
  const souls = catalogue.souls.filter(browsable);
  const stories = [...apps, ...skills, ...souls].filter((entry) => entry.story !== undefined).slice(0, STORY_MAX);
  return { apps, skills, souls, stories };
}

export type Kind = HubEntry["kind"];

/** The word under an entry's name on a story card. */
export const KIND_LABEL: Readonly<Record<Kind, string>> = {
  get app() {
    return t`App`;
  },
  get skill() {
    return t`Skill`;
  },
  get soul() {
    return t`Soul`;
  },
};

/** A word as a search holds it: a plural read as its singular ("flights" finds "flight") and "-ing" dropped ("booking" finds "book"). */
function stem(word: string): string {
  const plain = word.length > 4 && word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word;
  return plain.length > 5 && plain.endsWith("ing") ? plain.slice(0, -3) : plain;
}

const wordsOf = (text: string): string[] =>
  text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

/**
 * Entries whose words begin every word of `query`, as a person searching the Hub means it: in any order, in the name, the line under it or the
 * description, a plural or an "-ing" finding its root. An entry the name and line answer comes before one only the description does.
 */
export function search(shelves: Shelves, query: string): HubEntry[] {
  const words = wordsOf(query).map(stem);
  if (words.length === 0) {
    return [];
  }
  const holds = (text: readonly string[]): boolean => words.every((word) => text.some((each) => each.startsWith(word)));
  const found: { entry: HubEntry; rank: number }[] = [];
  for (const entry of [...shelves.apps, ...shelves.skills, ...shelves.souls]) {
    const near = wordsOf(`${entry.title} ${entry.subtitle}`);
    const rank = holds(near) ? 0 : holds([...near, ...wordsOf(entry.description)]) ? 1 : undefined;
    if (rank !== undefined) {
      found.push({ entry, rank });
    }
  }
  return found.sort((a, b) => a.rank - b.rank).map((each) => each.entry);
}
