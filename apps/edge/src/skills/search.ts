// Which skills a search lists (the commands spec, rule 181): the index the person's Sylo holds, searched here and never at a server. The words of the job
// are matched as the Hub's own search matches them (a word's start, a plural and an "-ing" finding their root), but a job is a sentence, so a skill
// needs only some of its words, and the more it holds the higher it is listed.
import { SEARCH_WEIGHT } from "@sylo/cli/skills";
import type { HubOther, HubSkill } from "./hub.ts";

/** At most this many skills are listed (rule 181). */
export const MAX_LISTED = 8;

/** Words of a job that say nothing about which skill it is. */
const FILLER: readonly string[] = Object.freeze([
  "the",
  "and",
  "for",
  "from",
  "with",
  "that",
  "this",
  "please",
  "help",
  "want",
  "need",
  "next",
  "some",
  "can",
  "you",
  "your",
  "get",
  "make",
  "find",
  "have",
  "will",
  "into",
  "about",
  // "Help me plan how to prepare" names no skill: "plan" found Pack for a trip by its line ("your plans") and "how" by its description, and a default-mode turn read
  // it and asked where, when and what for. A trip is still found by "trip".
  "plan",
  "plans",
  "how",
]);

/** A word as a search holds it: a plural read as its singular and "-ing" dropped. */
export function stem(word: string): string {
  const plain = word.length > 4 && word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word;
  return plain.length > 5 && plain.endsWith("ing") ? plain.slice(0, -3) : plain;
}

const wordsOf = (text: string): string[] =>
  text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== "");

/** The words of a query a skill is looked for by: three letters or more, no filler, each once, as a search holds them. */
export function queryWords(query: string): string[] {
  return [
    ...new Set(
      wordsOf(query)
        .filter((word) => word.length >= 3 && !FILLER.includes(word))
        .map(stem),
    ),
  ];
}

type Searched = Pick<HubSkill, "title" | "subtitle" | "asks" | "description">;

/** The words of a skill by where they stand: its name and line, then what it is asked with, then its description. */
interface Fields {
  readonly near: readonly string[];
  readonly asked: readonly string[];
  readonly described: readonly string[];
}

const fieldsOf = (skill: Searched): Fields => ({
  near: wordsOf(`${skill.title} ${skill.subtitle}`),
  asked: wordsOf(skill.asks.join(" ")),
  described: wordsOf(skill.description),
});

type Place = keyof typeof SEARCH_WEIGHT;
const held = (words: readonly string[], word: string): boolean => words.some((each) => each.startsWith(word));

/** Where a skill holds `word`: in its name or line first, then in what it is asked with, then in its description; undefined when it does not. */
function placeOf(fields: Fields, word: string): Place | undefined {
  if (held(fields.near, word)) {
    return "near";
  }
  if (held(fields.asked, word)) {
    return "asked";
  }
  return held(fields.described, word) ? "described" : undefined;
}

const weightOf = (fields: Fields, word: string): number => {
  const place = placeOf(fields, word);
  return place === undefined ? 0 : SEARCH_WEIGHT[place];
};

/** How many of `words` a skill holds, its name and line counting most, then what it is asked with, then its description. */
export function scoreOf(skill: Searched, words: readonly string[]): number {
  const fields = fieldsOf(skill);
  let score = 0;
  for (const word of words) {
    score += weightOf(fields, word);
  }
  return score;
}

export interface Listed {
  readonly skills: readonly HubSkill[];
  /** Whether any skill held a word of the query; false lists the first by the person's saved ones and rank, after the line that says so. */
  readonly matched: boolean;
}

/**
 * What being saved adds to a skill's score: one description word's worth. It breaks a tie and settles a lead of one point, and a skill that matches
 * the job better by a name word (3) or an ask word (2) still lists first, saved or not.
 */
export const SAVED_BOOST = 1;

/** Where a skill stands among the person's saved ones: the newest saved first, any other after all of them. */
const savedAtOf =
  (saved: readonly string[]) =>
  (skill: HubSkill): number => {
    const at = saved.indexOf(skill.id);
    return at < 0 ? saved.length : at;
  };

const byRank = (a: HubSkill, b: HubSkill): number => a.rank - b.rank || a.id.localeCompare(b.id, "en");

/** The skills holding any of `words`, each with its score and what being saved adds, the best first, the person's newest saved one first on a tie; then by rank. */
function scoredSkills(skills: readonly HubSkill[], saved: readonly string[], words: readonly string[]): { readonly skill: HubSkill; readonly score: number }[] {
  const savedAt = savedAtOf(saved);
  return skills
    .map((skill) => ({ skill, score: scoreOf(skill, words) }))
    .filter((each) => each.score > 0)
    .map((each) => ({ skill: each.skill, score: each.score + (saved.includes(each.skill.id) ? SAVED_BOOST : 0) }))
    .sort((a, b) => b.score - a.score || savedAt(a.skill) - savedAt(b.skill) || byRank(a.skill, b.skill));
}

/**
 * The skills to list for `query` out of `skills`: those holding words of it, the best match first, a saved one winning a tie or a lead of a point and
 * the person's newest saved one first among those; then by rank. With none, the first by the saved ones and rank (rule 181).
 */
export function listFor(skills: readonly HubSkill[], saved: readonly string[], query: string): Listed {
  const scored = scoredSkills(skills, saved, queryWords(query));
  if (scored.length === 0) {
    const savedAt = savedAtOf(saved);
    return { skills: [...skills].sort((a, b) => savedAt(a) - savedAt(b) || byRank(a, b)).slice(0, MAX_LISTED), matched: false };
  }
  return { skills: scored.slice(0, MAX_LISTED).map((each) => each.skill), matched: true };
}

/**
 * What a query of the Hub's own words asks for (rule 246): `all` for no word the search keeps, one kind for a query of that kind's name alone (`apps`, `the souls`), `all` for several of them, and
 * undefined for a query with any other word, which is a search of the three kinds by those words. A kind's name among other words is matched as any word is, so "make an app" stays a search for a skill.
 */
export function kindOnlyOf(query: string): "all" | "skill" | "soul" | "app" | undefined {
  const words = queryWords(query);
  const kinds = new Set<"skill" | "soul" | "app">();
  for (const word of words) {
    // `stem` leaves a four-letter plural whole, so `apps` is met here as it is.
    const kind = word === "apps" ? "app" : word;
    if (kind !== "skill" && kind !== "soul" && kind !== "app") {
      return undefined;
    }
    kinds.add(kind);
  }
  const [only] = kinds;
  return kinds.size === 1 && only !== undefined ? only : "all";
}

/** The most soul and app entries one Hub search lists (rule 246). */
export const MAX_OTHERS_LISTED = 4;

const byTitle = (a: HubOther, b: HubOther): number => a.title.localeCompare(b.title, "en") || a.id.localeCompare(b.id, "en");

/** The listed souls and apps holding any of `words`, as a skill holds them (title and subtitle 3 a word, description 1), best first, then by title. */
function scoredOthers(others: readonly HubOther[], words: readonly string[]): { readonly other: HubOther; readonly score: number }[] {
  return others
    .filter((each) => each.listed)
    .map((other) => ({ other, score: scoreOf({ ...other, asks: [] }, words) }))
    .filter((each) => each.score > 0)
    .sort((a, b) => b.score - a.score || byTitle(a.other, b.other));
}

/** The listed souls and apps of `kind` a browse lists, by title. An entry kept off every list (`listed: false`) is found by its id alone, so it is never here (rule 246). */
export function browseOthers(others: readonly HubOther[], kind: "soul" | "app" | "all"): readonly HubOther[] {
  return others.filter((each) => each.listed && (kind === "all" || each.kind === kind)).sort(byTitle);
}

/** One item a search of the Hub's three kinds lists, with the score it was ranked by. */
export type HubFound =
  | { readonly kind: "skill"; readonly skill: HubSkill; readonly score: number }
  | { readonly kind: "other"; readonly other: HubOther; readonly score: number };

/**
 * A search of the Hub's three kinds by the words of `query` (rule 246): skills, souls and apps in one list by how well each holds the words, whatever its kind (a name's
 * word 3, an ask's 2, a description's 1, and a saved skill's point), a skill first on a tie; at most `MAX_OTHERS_LISTED` souls and apps, and `MAX_LISTED` in all.
 */
export function listHub(
  skills: readonly HubSkill[],
  saved: readonly string[],
  others: readonly HubOther[],
  query: string,
): { readonly found: readonly HubFound[]; readonly matched: boolean } {
  const words = queryWords(query);
  const forSkills = scoredSkills(skills, saved, words).map((each): HubFound => ({ kind: "skill", ...each }));
  const forOthers = scoredOthers(others, words)
    .slice(0, MAX_OTHERS_LISTED)
    .map((each): HubFound => ({ kind: "other", ...each }));
  const found: HubFound[] = [];
  let skill = 0;
  let other = 0;
  while (found.length < MAX_LISTED && (skill < forSkills.length || other < forOthers.length)) {
    const next = forSkills[skill];
    const rival = forOthers[other];
    if (next !== undefined && (rival === undefined || next.score >= rival.score)) {
      found.push(next);
      skill += 1;
    } else if (rival !== undefined) {
      found.push(rival);
      other += 1;
    }
  }
  return { found, matched: found.length > 0 };
}

/** Words of a message that say nothing about which skill it is: the filler of a query, and what people say around a request. */
const CHATTER: readonly string[] = Object.freeze([
  "what",
  "when",
  "where",
  "which",
  "who",
  "whom",
  "how",
  "why",
  "does",
  "did",
  "are",
  "was",
  "were",
  "been",
  "its",
  "but",
  "not",
  "all",
  "any",
  "one",
  "two",
  "three",
  "our",
  "out",
  "off",
  "now",
  "just",
  "very",
  "too",
  "also",
  "like",
  "give",
  "tell",
  "show",
  "let",
  "him",
  "her",
  "them",
  "they",
  "she",
  "his",
  "their",
  "there",
  "here",
  "would",
  "could",
  "should",
  "may",
  "might",
  "than",
  "then",
  "got",
  "has",
  "had",
  "going",
  "okay",
  "thank",
  "hey",
  "hello",
  "good",
  "morning",
  "morn",
  "evening",
  "even",
  "lol",
  "yes",
  "yeah",
  "sure",
  "right",
  "think",
  "know",
  "idea",
  "thing",
  "stuff",
  "something",
  "anything",
  "everything",
  "again",
  "still",
  "today",
  "doing",
  "done",
  "mine",
  "myself",
  "more",
  "most",
  "much",
  "many",
  "other",
  "same",
  "only",
  "once",
  "over",
  "under",
  "after",
  "before",
  "because",
  "while",
  "until",
  "around",
  "back",
  "come",
  "came",
  "take",
  "took",
  "put",
  "see",
  "say",
  "said",
  "look",
  "try",
  "use",
  "used",
  "able",
  "everyone",
  "someone",
  "somebody",
  "maybe",
  "really",
  "actually",
  "already",
  "always",
  "never",
]);

/** The words of a message a skill is matched by: as a query's, less what people say around a request. */
export function messageWords(text: string): string[] {
  return queryWords(text).filter((word) => !CHATTER.includes(word));
}

// A name is a few plain words. A word of the request itself (a conjunction, a preposition, a verb of making a note) ends it: "Plan my Kyoto trip and
// add notes" and "Pack for the trip and take notes" name no note, and the trip skills still match them.
// biome-ignore lint/security/noSecrets: a list of words, no secret.
const NOT_IN_A_NAME = "and|or|but|then|also|with|without|to|for|from|in|on|at|of|about|into|add|take|make|keep|write|jot|save|put|pack|plan|send";

/**
 * The name of one of their notes ("my Kyoto trip note", "the Harbor Redesign notes") says which note, not which job: "Add this to my Kyoto trip
 * note" is an edit of that note, and a skill it named would hold the work to commands that cannot write it. The name is left out of the match.
 */
const NOTE_NAME = `\\b(?:my|our|their|your|the)\\s+(?:(?!(?:${NOT_IN_A_NAME})(?![\\p{L}\\p{N}'’-]))[\\p{L}\\p{N}'’-]+\\s+){1,4}(?=notes?\\b)`;

export function withoutNoteNames(message: string): string {
  // A global pattern keeps where it last matched, so it is made for each message rather than shared.
  return message.replace(new RegExp(NOTE_NAME, "giu"), "");
}

/** A message needs this many words that say something before any skill is put in front of the model: "remind me what you can do" is not a reminder. */
const MESSAGE_WORDS_MIN = 2;
/** The weighted score a skill needs to be put in front of the model. */
export const MATCH_MIN = 5.5;
/** A second skill is named too when it scores this share of the first's. */
const MATCH_NEXT = 0.7;
/** Saved skills are matched with this much more of their score, a lead short of a clear one. */
const MATCH_SAVED = 1.15;
/** At most this many skills are named. */
export const MATCH_MAX = 2;
/** What two words of the message that stand together in a skill's own words, and in few skills', add. */
const PHRASE_SCORE = 4;
/** A phrase held by more skills than this says nothing about which one is meant. */
const PHRASE_SKILLS_MAX = 2;
/** What a message that says (nearly) all of the words of one of a skill's own example asks adds: the ask is that skill's own, whatever words another skill's description holds. */
const ASK_SCORE = 12;
/** The share of an ask's content words (as a message's are held), weighted by how few skills are asked with them, a message holds to be that ask said again. */
const ASK_SHARE = 0.75;
/** What a word that only one skill is asked with counts for in that share, against 1 for a word other skills are asked with too. */
const ASK_OWN_WEIGHT = 2;
/** A message that holds this many of the words of one ask a skill is asked with is the same ask in other words. */
const ECHO_MIN = 3;
/** Words that fix a time, which a pair of words may start with. */
const TIMING: readonly string[] = Object.freeze(["this", "next", "last", "every", "each"]);
/** A word of three letters matches only itself: a start of a longer word ("sea" in "search") is too loose for a sentence. */
const PREFIX_MIN = 4;

/** Where, and how much, a message word counts in a skill: its name says what it is, its line and description what it does, and what it is asked with only by example. */
const MATCH_WEIGHT = { title: 4, near: 2, described: 2, asked: 1 } as const;
type MatchPlace = keyof typeof MATCH_WEIGHT;

interface Matchable {
  readonly skill: HubSkill;
  readonly title: readonly string[];
  readonly near: readonly string[];
  readonly described: readonly string[];
  readonly asked: readonly string[];
  /** Each ask's own words: a message that repeats three of one is asking the same. */
  readonly asks: readonly (readonly string[])[];
  /** Each ask's content words, as a message's are held (no filler, no chatter, each once): what saying the ask again is judged by. */
  readonly askWords: readonly (readonly string[])[];
  /** Pairs of words that stand together in its name, line or description, as "a b": not in an ask, whose examples hold made-up places and days. */
  readonly phrases: ReadonlySet<string>;
}

const pairsOf = (words: readonly string[]): string[] => words.slice(1).map((word, at) => `${words[at]} ${word}`);
/** The words of a skill's text as a message's are held: a plural read as its singular. */
const stemmed = (text: string): string[] => wordsOf(text).map(stem);

function matchable(skill: HubSkill): Matchable {
  const title = stemmed(skill.title);
  const near = stemmed(skill.subtitle);
  const described = stemmed(skill.description);
  const asks = skill.asks.map(stemmed);
  return {
    skill,
    title,
    near,
    described,
    asked: asks.flat(),
    asks,
    askWords: skill.asks.map((ask) => messageWords(ask)),
    phrases: new Set([title, near, described].flatMap(pairsOf)),
  };
}

const sameWord = (words: readonly string[], word: string): boolean =>
  words.some((each) => each === word || (word.length >= PREFIX_MIN && each.startsWith(word)));

function placeOfMatch(each: Matchable, word: string): MatchPlace | undefined {
  if (sameWord(each.title, word)) {
    return "title";
  }
  if (sameWord(each.near, word)) {
    return "near";
  }
  if (sameWord(each.described, word)) {
    return "described";
  }
  return sameWord(each.asked, word) ? "asked" : undefined;
}

/**
 * The skills a person's message is about, best first, put in front of the model as a line after the message (never in the prompt). Each word counts by
 * where a skill holds it and by how few skills hold it ("flight" says less than "remind"), two words that stand together in a skill count more, and a
 * saved skill gets a small boost that a clearly better match still beats. A skill needs a word of its name or such a pair, and two words in all: a
 * message about a headphone for a flight is not about the flight. None for chatter, and for what no skill is for. A `brief` is a task's, which the model
 * wrote in its own words ("take it to the checkout and place the order") and which a wrong skill would hold to its commands: it needs two words
 * of a skill's name, a pair of words or an ask repeated, not one word of its name.
 */
export function matchFor(skills: readonly HubSkill[], saved: readonly string[], text: string, brief = false): readonly HubSkill[] {
  const message = withoutNoteNames(text);
  const words = messageWords(message);
  if (words.length < MESSAGE_WORDS_MIN || skills.length === 0) {
    return [];
  }
  const all = skills.map(matchable);
  const idf = words.map((word) => {
    const holding = all.filter((each) => placeOfMatch(each, word) !== undefined).length;
    return holding === 0 ? 0 : Math.log(1 + all.length / holding);
  });
  // The message's own pairs of words: the ones with a word that says something in them, and few skills' own.
  const spoken = wordsOf(message)
    .filter((word) => word.length >= 3)
    .map(stem);
  const pairs = [...new Set(pairsOf(spoken))].filter((pair) => {
    const [first = "", second = ""] = pair.split(" ");
    // Two words that say something, or one and a word that fixes a time ("this weekend"): never "page and" or "and stop".
    const says = (word: string): boolean => words.includes(word);
    return (
      (says(first) ? says(second) || TIMING.includes(second) : TIMING.includes(first) && says(second)) &&
      all.filter((each) => each.phrases.has(pair)).length <= PHRASE_SKILLS_MAX
    );
  });
  const scored = all
    .map((each) => {
      let score = 0;
      let hits = 0;
      let named = false;
      let titled = 0;
      words.forEach((word, at) => {
        const place = placeOfMatch(each, word);
        if (place !== undefined) {
          score += MATCH_WEIGHT[place] * (idf[at] ?? 0);
          hits += 1;
          named ||= place === "title";
          titled += place === "title" ? 1 : 0;
        }
      });
      const echoed = Math.max(0, ...each.asks.map((ask) => words.filter((word) => ask.includes(word)).length));
      const together = pairs.filter((pair) => each.phrases.has(pair)).length;
      // A brief names a skill by more than a word of its title.
      named = brief ? titled >= 2 || together > 0 || echoed >= ECHO_MIN : named || echoed >= ECHO_MIN;
      score += Math.min(together, 2) * PHRASE_SCORE;
      // The message says one of the skill's own example asks again: that outweighs any description term, which only ever says what a skill does. Only
      // content words count, and the words no other skill is asked with must all be said: "Check me in for my train" is not the flight check-in's ask.
      const said = each.askWords.some((ask) => {
        const asked = (word: string): boolean => all.some((other) => other !== each && other.askWords.some((theirs) => theirs.includes(word)));
        const own = ask.filter((word) => !asked(word));
        const weight = (word: string): number => (own.includes(word) ? ASK_OWN_WEIGHT : 1);
        const total = ask.reduce((sum, word) => sum + weight(word), 0);
        const hit = ask.filter((word) => words.includes(word));
        return (
          ask.length >= 2 &&
          own.length > 0 &&
          own.every((word) => words.includes(word)) &&
          hit.reduce((sum, word) => sum + weight(word), 0) >= total * ASK_SHARE
        );
      });
      if (said) {
        score += ASK_SCORE;
        // A brief is the model's own words and keeps its stricter rule: an ask said again names the skill only in a message to a person.
        named ||= !brief || echoed >= ECHO_MIN;
      }
      return { skill: each.skill, score: saved.includes(each.skill.id) ? score * MATCH_SAVED : score, ok: (named || together > 0) && hits + together >= 2 };
    })
    .filter((each) => each.ok && each.score >= MATCH_MIN)
    .sort((a, b) => b.score - a.score || a.skill.rank - b.skill.rank || a.skill.id.localeCompare(b.skill.id, "en"));
  const top = scored[0];
  return top === undefined ? [] : scored.filter((each, at) => at === 0 || (at < MATCH_MAX && each.score >= top.score * MATCH_NEXT)).map((each) => each.skill);
}
