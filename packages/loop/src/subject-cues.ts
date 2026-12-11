// When a fact may be filed on a subject its words do not name (Mepedia's filing step, `MEPEDIA_WRITER=2`): only when the fact speaks of the subject by a
// description of its own kind ("my company" for an organisation, "the rig" for a product, "she" for a person), and does not name another subject of that
// kind in the same words. Only the person's own organisation ("company", "team", "we"), people (a pronoun or a relation: "she", "my co-founder"), pets and
// places have such words; a product, a project or a work has none ("the rig", "the platform" fit several), so it is filed by its name or not at all.
// A model asked to file "the company's" facts files them on whatever organisation or project is nearest in its list, and a
// judge of another model family found about a third of such filings wrong or better left on the person's own page (see `tools/src/ingest-eval`).
// This is code and decides after the model: the same words give the same verdict.

import { type NoteSubject, subjectKey } from "./store.ts";

/** Words a fact uses for each kind of subject without naming it. */
const CUES: Readonly<Record<string, ReadonlySet<string>>> = {
  org: new Set([
    "company",
    "companies",
    "startup",
    "firm",
    "business",
    "employer",
    "organisation",
    "organization",
    "team",
    "we",
    "our",
    "ours",
    "college",
    "university",
    "school",
    "campus",
  ]),
  person: new Set([
    "he",
    "she",
    "him",
    "her",
    "his",
    "hers",
    "cofounder",
    "partner",
    "wife",
    "husband",
    "spouse",
    "boyfriend",
    "girlfriend",
    "friend",
    "colleague",
    "coworker",
    "boss",
    "manager",
    "brother",
    "sister",
    "mother",
    "father",
    "mom",
    "dad",
    "son",
    "daughter",
    "kid",
    "child",
    "uncle",
    "aunt",
    "cousin",
    "mentor",
  ]),
  pet: new Set(["dog", "cat", "puppy", "kitten", "pet", "he", "she", "him", "her", "his", "hers"]),
  place: new Set(["there", "city", "town", "home", "flat", "apartment", "house", "neighbourhood", "neighborhood", "country", "village", "island", "office"]),
};

/** The words of a text, lower case, with a possessive's "s" taken off and "co-founder" joined: "Noor's co-founder" is `noor cofounder`. */
function wordsOf(text: string): string[] {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/co-founder/gu, "cofounder")
    .replace(/['’]s\b/gu, "")
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== "");
}

/** Particles and articles that open or join a name and carry none of it. */
const PARTICLES: ReadonlySet<string> = new Set([
  "the",
  "of",
  "de",
  "da",
  "do",
  "dos",
  "das",
  "di",
  "del",
  "van",
  "von",
  "der",
  "den",
  "la",
  "le",
  "el",
  "and",
  "for",
]);

/** Words that open many names and name nothing alone: "university" does not write "University of Porto", nor "new" "New York Times". */
const COMMON_LEADS: ReadonlySet<string> = new Set([
  "university",
  "college",
  "school",
  "institute",
  "academy",
  "new",
  "old",
  "green",
  "great",
  "north",
  "south",
  "east",
  "west",
  "central",
  "national",
  "royal",
  "first",
  "grand",
  "city",
  "saint",
  "san",
  "santa",
  "mount",
  "lake",
  "port",
  "bank",
  "group",
  "club",
  "party",
  "church",
  "hospital",
  "museum",
  "market",
  "street",
  "park",
]);

/**
 * The words of the text written with a capital letter, lower case: a common noun in a sentence ("university") is not a name. A text with no capital
 * letter at all (typed in lower case) cannot tell a name from a noun, so there every word may be one.
 */
function capitalised(text: string): Set<string> | undefined {
  const found = new Set<string>();
  for (const raw of text.normalize("NFKC").split(/[^\p{L}\p{N}]+/u)) {
    if (raw !== "" && raw !== raw.toLowerCase() && raw[0] === (raw[0] ?? "").toUpperCase()) {
      found.add(raw.toLowerCase());
    }
  }
  return found.size === 0 ? undefined : found;
}

/**
 * Whether the text writes the subject's name: the whole of it as whole words, or its leading words ("Marta" for "Marta Sørensen", "Kestrel" for
 * "Kestrel Instruments"), never a later word alone ("Porto" does not write "University of Porto"), and never a common leading word ("university",
 * "new") or one the text does not write with a capital letter. `loose` drops those last two: a mention of the name by any leading word, which is how
 * a fact is told to be about some other subject (a fact that says "cardamom" is not about the person's company, though a filing needs the name to be strict).
 */
export function namedIn(name: string, text: string, loose = false): boolean {
  const have = wordsOf(text);
  const parts = wordsOf(subjectKey(name));
  const lead = parts.filter((word, at) => at > 0 || !PARTICLES.has(word));
  const capitals = loose ? undefined : capitalised(text);
  for (let take = lead.length; take >= 1; take -= 1) {
    const head = lead.slice(0, take);
    if (take < lead.length) {
      if (
        head.join("").length < 3 ||
        head.every((word) => PARTICLES.has(word) || (!loose && COMMON_LEADS.has(word))) ||
        (capitals !== undefined && !capitals.has(head[0] ?? ""))
      ) {
        break;
      }
    }
    for (let at = 0; at + head.length <= have.length; at += 1) {
      if (head.every((word, offset) => have[at + offset] === word)) {
        return true;
      }
    }
  }
  return false;
}

/** Whether the text writes the whole of the subject's name, as whole words in order. */
export function namedInFull(name: string, text: string): boolean {
  const have = wordsOf(text);
  const parts = wordsOf(subjectKey(name)).filter((word, at) => at > 0 || !PARTICLES.has(word));
  return parts.length > 0 && have.some((_, at) => parts.every((word, offset) => have[at + offset] === word));
}

/** Whether a subject's name shares a word with the person's own names (a namesake, or a thing named for them): it is then named by its whole name only. */
function sharesName(subject: string, own: readonly string[]): boolean {
  const mine = new Set(own.flatMap((each) => wordsOf(subjectKey(each))).filter((word) => !PARTICLES.has(word)));
  return wordsOf(subjectKey(subject)).some((word) => mine.has(word));
}

/** Whether the text speaks of something of this kind by a description: "my company", "the rig", "she". */
export function describedAs(kind: string, text: string): boolean {
  return descriptionsIn(kind, text).length > 0;
}

/** The words of the text that speak of something of this kind by a description ("college", "company", "she"), each once, in the order written. */
export function descriptionsIn(kind: string, text: string): string[] {
  const cues = CUES[kind];
  return cues === undefined ? [] : [...new Set(wordsOf(text).filter((word) => cues.has(word)))];
}

/**
 * Whether a fact whose words are `texts` may be filed on `subject`: they name it, or they describe something of its kind and name no other subject of
 * that kind (`others`: the subjects known besides it), since a description beside a name is the name's. `own` is the person's own names.
 */
export function reaches(subject: NoteSubject, texts: readonly string[], others: readonly NoteSubject[], own: readonly string[] = []): boolean {
  const words = texts.join(" ");
  // The person's own name is in nearly every fact of theirs, so a subject that shares a word of it ("Mira Rebelo" for Mira Costa) is reached by its whole
  // name written, never by that word and never by a description: the fact is the person's own.
  if (sharesName(subject.name, own)) {
    return namedInFull(subject.name, words);
  }
  if (namedIn(subject.name, words)) {
    return true;
  }
  if (!describedAs(subject.kind, words)) {
    return false;
  }
  const key = subjectKey(subject.name);
  return !others.some((other) => other.kind === subject.kind && subjectKey(other.name) !== key && namedIn(other.name, words, true));
}
