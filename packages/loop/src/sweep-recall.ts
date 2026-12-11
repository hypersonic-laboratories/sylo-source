// Which kept facts a sweep shows by what a message means, where `knownFor` (sweep.ts) shows them by the names it writes. Two cheap, deterministic
// readings, no call and no model:
//
// - By relation. "My wife" names no one, but a kept fact that says "Sara is your wife." does: the facts' own words tie a relation word to the subject
//   they say it of, and a message that says "my wife" (or "my husband", "my partner": one group) finds that subject's facts. Facts that say
//   "your wife" without a subject are found by the same words.
// - By topic. A message that says "moved to Austin" holds no word of the fact "You live in Oakland.". Words that stand for one subject of life (where
//   they live, where they work, what they eat) are grouped, and a fact that holds a word of a group a message holds is a fact it may change.
//
// Both only choose which facts are shown, in the limits `knownFor` keeps: the model decides what changes, and every change is still held to the
// checks of `checkSweep`. Content only ever comes from the person's own words; nothing here is logged.

import type { KnownFact } from "./extract.ts";
import { writtenIn } from "./import-labels.ts";
import { subjectKey } from "./store.ts";

// ---------------------------------------------------------------------------------------------------------------------------------
// Relations

// Each group is the words one relation goes by; a message and a fact are tied when both hold a word of the same group.
const RELATION_GROUPS: readonly (readonly string[])[] = [
  ["wife", "husband", "spouse", "partner", "girlfriend", "boyfriend", "fiance", "fiancee", "fiancé", "fiancée", "significant other"],
  ["mom", "mum", "mother", "mama", "mommy", "mummy"],
  ["dad", "father", "papa", "daddy"],
  ["sister", "sis"],
  ["brother", "bro"],
  ["son", "kid", "kids", "child", "children"],
  ["daughter", "kid", "kids", "child", "children"],
  ["grandma", "grandmother", "granny", "nana", "grandpa", "grandfather", "grandparents"],
  ["aunt", "uncle"],
  ["cousin"],
  ["niece", "nephew"],
  ["boss", "manager", "supervisor"],
  ["coworker", "colleague", "teammate"],
  ["roommate", "flatmate"],
  ["landlord", "landlady"],
  ["best friend", "bff"],
  ["dog", "puppy", "pup"],
  ["cat", "kitten"],
  ["doctor", "physician"],
  ["dentist"],
  ["neighbor", "neighbour"],
  ["teacher"],
  ["coach", "trainer"],
  ["nanny", "babysitter"],
];

const GROUPS_OF: ReadonlyMap<string, readonly number[]> = (() => {
  const map = new Map<string, number[]>();
  for (const [index, words] of RELATION_GROUPS.entries()) {
    for (const word of words) {
      map.set(word, [...(map.get(word) ?? []), index]);
    }
  }
  return map;
})();

const RELATION_WORDS = [...GROUPS_OF.keys()].sort((a, b) => b.length - a.length).map((word) => word.replaceAll(" ", String.raw`\s+`));
const RELATION = `(${RELATION_WORDS.join("|")})`;
// What a message says of someone by how they relate to the person: "my wife", "my younger sister", "our dog".
const IN_MESSAGE = new RegExp(String.raw`\b(?:my|our)\s+(?:[\p{L}'-]+\s+)?${RELATION}\b`, "giu");
// What a fact says of someone by how they relate to the person: "Sara is your wife.", "Your sister Maya lives in Porto.", "Your wife's birthday is May 3.".
const IN_FACT = new RegExp(String.raw`\byour\s+(?:[\p{L}'-]+\s+)?${RELATION}\b`, "giu");

/** The relation groups a text says "my …" of, each once. */
export function relationsIn(text: string): Set<number> {
  const found = new Set<number>();
  for (const match of text.matchAll(IN_MESSAGE)) {
    for (const group of GROUPS_OF.get(match[1]?.toLowerCase().replaceAll(/\s+/gu, " ") ?? "") ?? []) {
      found.add(group);
    }
  }
  return found;
}

/** The relation groups a text says "your …" of, each once (a fact's way of saying it: "Your wife's birthday is May 3."). */
export function relationsOf(text: string): Set<number> {
  const found = new Set<number>();
  for (const match of text.matchAll(IN_FACT)) {
    for (const group of GROUPS_OF.get(match[1]?.toLowerCase().replaceAll(/\s+/gu, " ") ?? "") ?? []) {
      found.add(group);
    }
  }
  return found;
}

// Whether `name` is written beside a word of the relation: "Sara is your wife", "your sister Maya", "your wife's friend Jo" is Jo's, not the wife's.
function besides(name: string, group: number, text: string): boolean {
  const words = (RELATION_GROUPS[group] ?? []).map((word) => word.replaceAll(" ", String.raw`\s+`)).join("|");
  const who = escaped(name);
  return new RegExp(
    String.raw`${who}\s+(?:is|was|are)\s+your\s+(?:[\p{L}'-]+\s+)?(?:${words})\b|\byour\s+(?:[\p{L}'-]+\s+)?(?:${words})\s*,?\s+${who}`,
    "iu",
  ).test(text);
}

function escaped(name: string): string {
  return name.replaceAll(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`);
}

/**
 * For each relation group, the subjects (by key) that kept facts say stand in it to the person, and the facts that say "your <relation>". A fact
 * ties a relation to a person or a pet it is about: the one it names beside "is your …" or "your …,", or the only one it names.
 */
export function relationIndex(facts: readonly KnownFact[]): {
  readonly subjects: ReadonlyMap<number, Set<string>>;
  readonly facts: ReadonlyMap<number, KnownFact[]>;
} {
  const subjects = new Map<number, Set<string>>();
  const holders = new Map<number, KnownFact[]>();
  for (const fact of facts) {
    const groups = relationsOf(fact.text);
    if (groups.size === 0) {
      continue;
    }
    const people = (fact.about ?? []).filter((subject) => (subject.kind === "person" || subject.kind === "pet") && writtenIn(subject.name, fact.text));
    for (const group of groups) {
      holders.set(group, [...(holders.get(group) ?? []), fact]);
      // The only person a fact names, saying one relation, stands in it; with more of either, the relation is the name's neighbour or no one's.
      const named = people.length === 1 && groups.size === 1 ? people : people.filter((subject) => besides(subject.name, group, fact.text));
      for (const subject of named) {
        subjects.set(group, (subjects.get(group) ?? new Set()).add(subjectKey(subject.name)));
      }
    }
  }
  return { subjects, facts: holders };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Topics

// Words that stand for one subject of life, lower case; a plural or a past tense is read by `stem`. Short on purpose: a word in two groups links
// both, and a group of generic words would link every fact.
const TOPICS: readonly (readonly string[])[] = [
  [
    "live",
    "lives",
    "living",
    "lived",
    "move",
    "moved",
    "moving",
    "relocate",
    "relocated",
    "apartment",
    "flat",
    "house",
    "city",
    "town",
    "neighborhood",
    "neighbourhood",
    "rent",
    "renting",
    "hometown",
    "based",
  ],
  [
    "work",
    "works",
    "working",
    "worked",
    "job",
    "jobs",
    "career",
    "employer",
    "company",
    "hired",
    "quit",
    "resigned",
    "promoted",
    "promotion",
    "joined",
    "switched",
    "startup",
    "role",
  ],
  ["vegetarian", "vegan", "pescatarian", "meat", "diet", "keto", "gluten", "dairy", "eat", "eats", "eating", "ate"],
  ["school", "college", "university", "study", "studying", "studied", "student", "degree", "major", "graduate", "graduated", "phd"],
  ["car", "drive", "drives", "driving", "drove", "vehicle", "tesla", "honda", "toyota", "commute"],
  ["phone", "iphone", "pixel", "android", "laptop", "macbook", "computer", "upgraded", "upgrade"],
  ["gym", "workout", "exercise", "run", "running", "marathon", "training", "yoga", "swim", "swimming", "cycling", "lift", "lifting"],
  ["married", "engaged", "dating", "relationship", "single", "wedding", "girlfriend", "boyfriend", "husband", "wife", "partner", "fiance", "fiancee"],
  ["pregnant", "pregnancy", "baby", "kid", "kids", "child", "children", "son", "daughter"],
  ["dog", "cat", "pet", "puppy", "kitten", "vet"],
  ["coffee", "tea", "latte", "cortado", "espresso", "caffeine", "decaf", "beer", "wine", "soju", "drink", "drinks", "drinking"],
  ["birthday", "born"],
  ["speak", "speaks", "language", "languages", "spanish", "french", "german", "korean", "japanese", "mandarin"],
  ["sleep", "wake", "bedtime", "morning", "routine"],
];

const TOPICS_OF: ReadonlyMap<string, readonly number[]> = (() => {
  const map = new Map<string, number[]>();
  for (const [index, words] of TOPICS.entries()) {
    for (const word of words) {
      map.set(word, [...(map.get(word) ?? []), index]);
    }
  }
  return map;
})();

/** The topics a text holds a word of, each once. */
export function topicsIn(text: string): Set<number> {
  const found = new Set<number>();
  for (const word of text.toLowerCase().match(/[\p{L}]+/gu) ?? []) {
    for (const topic of TOPICS_OF.get(word) ?? []) {
      found.add(topic);
    }
  }
  return found;
}

/** Whether two sets share a member. */
export function overlaps(one: ReadonlySet<number>, other: ReadonlySet<number>): boolean {
  for (const member of one) {
    if (other.has(member)) {
      return true;
    }
  }
  return false;
}
