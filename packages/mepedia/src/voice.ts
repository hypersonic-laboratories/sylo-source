// How an article is written, as an encyclopedia writes: in the third person, from a lead that says what its subject is. One pure reading of an
// article for those rules, used by the tests that hold the seeded articles to them and by the checks that hold a model's article to them.

import { deriveArticle } from "./article.ts";
import { asSecondPerson, type NameExpressions, personNames } from "./person-voice.ts";
import { plainSentence, splitSentences } from "./sentences.ts";

/** Words that speak to the reader or of the reader: an encyclopedia never does. */
const SECOND_PERSON = /\b(?:you|your|yours|yourself|yourselves|you're|you've|you'll|you'd)\b/iu;
/** The name of the person's own page, which is the word itself and names no one else. */
const BARE_SECOND_PERSON = /^you$/iu;
/** Words in quotation marks, straight or curly: a note's own words, which stay as they were said. */
const QUOTED = /"[^"\n]{2,}"|“[^”\n]{2,}”/gu;
/** An em or an en dash. */
const DASH = /[–—]/u;
/** What a lead's first sentence says after the subject's name, and an optional parenthesis: that the subject is (or was, or are) something. */
const IS_A = /^(?:\([^)]*\)\s*)?(?:is|are|was|were)\b/u;

/**
 * Whether `text` speaks in the second person outside words in quotation marks and outside the `names` it holds: a song called "Someone Like
 * You" or a Sylo named "Yours" is a name, not an address to the reader.
 */
export function hasSecondPerson(text: string, names: readonly string[] = []): boolean {
  let plain = text.replace(QUOTED, "");
  for (const name of names.map((each) => each.trim())) {
    // the person's own page is titled "You", the word itself: it names no one else, and stays read
    if (name !== "" && !BARE_SECOND_PERSON.test(name)) {
      plain = plain.split(new RegExp(name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"), "giu")).join(" ");
    }
  }
  return SECOND_PERSON.test(plain);
}

/** A fact opening on the person ("You live in Oakland"), or on what is theirs ("Your company is Lumen", "Your favourite beer, Guinness, ..."). */
const OPENS_ON_YOU = /^\s*you\b/iu;
const OPENS_ON_YOURS = /^\s*[Yy]our\s+\p{Ll}+(?:\s+\p{Ll}+)?\s*(?:,|\b(?:is|are|was|were)\b)/u;
const QUOTED_SINGLE = /(^|\s)'[^'\n]{2,}'(?=\s|[.,;:!?)]|$)/gu;

/**
 * How much a fact of somebody must matter (0 to 1, a note with none counts as 0.5) before the relation it gives them is the person's as well:
 * where "A lot" starts. A partner, a parent or a child is filed at 0.9 and stands on the person's page; a friend mentioned once stays on the friend's.
 */
export const RELATION_IMPORTANCE = 0.65;
/** The most of a note read for the sentence that ties the person to a subject: a tie is said early, and a note at the store's limit is read no slower. */
const TIE_CHARS = 800;
/** The kinds of subject that are somebody: a fact naming one is that one's, and stands on the person's page only for the relation it names. */
const SOMEBODY: ReadonlySet<string> = new Set(["person", "pet"]);
/** A word that says how somebody stands to the person: family, a partner, the people they work or live with, a pet. */
const RELATION_WORD = `(?:${[
  // a partner
  ...["wife", "husband", "spouse", "partner", "fiance", "fiancee", "fiancé", "fiancée", "girlfriend", "boyfriend"],
  // family
  ...["mother", "mom", "mum", "father", "dad", "parents?", "sister", "brother", "siblings?", "sons?", "daughters?", "child", "children"],
  ...["kids?", "baby", "twin", "stepmother", "stepfather", "stepsister", "stepbrother", "stepson", "stepdaughter", "half-sister", "half-brother"],
  ...["grandmother", "grandfather", "grandma", "grandpa", "grandson", "granddaughter", "grandchild", "aunt", "uncle", "cousin", "niece"],
  ...["nephew", "mother-in-law", "father-in-law", "sister-in-law", "brother-in-law"],
  // the people they work or live with
  ...["boss", "manager", "co-?founder", "business partner", "colleague", "co-?worker", "best friend", "friend", "roommate", "flatmate"],
  ...["housemate", "neighbou?r", "mentor"],
  // a pet
  ...["dog", "cat", "puppy", "kitten", "pet", "horse", "parrot", "rabbit", "hamster"],
].join("|")})`;
/**
 * A relation word, with one word of a fixed few before it ("older sister", "late grandfather", "ex-wife"): any other word before one could
 * carry a detail or words aimed at a model into what the person's page reads.
 */
const RELATION = String.raw`((?:(?:older|younger|elder|eldest|oldest|youngest|big|little|late|former)\s+|ex-)?(?:${RELATION_WORD}))`;
/** Words that call a thing the person's own, where it is a place, an organisation or what they make. */
const THING_WORD = `(?:${["company", "startup", "business", "studio", "firm", "employer", "workplace", "school", "university", "college"]
  .concat(["lab", "team", "hometown", "home town", "city", "project", "game", "app"])
  .join("|")})`;

/**
 * A second sentence, read more strictly than `splitSentences` reads one: any stop, then a capital ("Lumen Inc. Tom ...", "D.C. Tom ..."). A
 * note that has one, or a line break, is never wholly the person's, whatever its first sentence ties.
 */
const SECOND_SENTENCE = /[.!?…]["'”’)]*\s+\p{Lu}/u;

/** What stands for the subject's name in a sentence while it is read, so the expressions below are made once and never for a name. */
const MARK = "\u0001";
/** What may not follow a relation word or a name: more of a word, or a possessive or a hyphen that makes it somebody else's ("your daughter's teacher"). */
const NOT_AFTER = String.raw`(?![\p{L}\p{N}'\u2019-])`;
/** The name, as a whole: not the start of somebody else's ("Ana's sister"). */
const NAMED = `${MARK}${NOT_AFTER}`;
/** "was" kept as said, so a relation or a tie that has ended is never read as standing. */
function tense(verb: string | undefined): string {
  return verb?.toLowerCase() === "was" ? "was" : "is";
}
/** A relation a sentence gives somebody: its word as said (lower case, with its fixed modifier), whether it is said as ended, and a marriage or engagement said of both. */
interface Said {
  readonly word: string;
  readonly was: boolean;
  readonly bond?: "married" | "engaged";
}
/** The plural words for family that a sentence may give two or more people at once, each with the word one of them is. */
const PLURALS: Readonly<Record<string, string>> = {
  kids: "child",
  children: "child",
  sons: "son",
  daughters: "daughter",
  siblings: "sibling",
  parents: "parent",
  brothers: "brother",
  sisters: "sister",
  twins: "twin",
};
const PLURAL = `(${Object.keys(PLURALS).join("|")})`;
/**
 * Another name in a list beside the one read ("Lea and Tom"): capitalised words alone, so no detail or instruction rides along as a name. The
 * patterns that hold it are read with case, since a capital is all that tells a name from any other word.
 */
const OTHER = String.raw`\p{Lu}[\p{L}'\u2019-]*(?:\s+\p{Lu}[\p{L}'\u2019-]*){0,2}`;
const SEP = String.raw`(?:\s*,\s*(?:and\s+)?|\s+and\s+)`;
const BEFORE = `(?:${OTHER}${SEP})*`;
const AFTER = `(?:${SEP}${OTHER})*`;
const COUNT = String.raw`(?:an?|one|two|three|four|five|six|seven|eight|nine|ten|\d{1,2})`;
function one(plural: string | undefined): string {
  const word = plural?.toLowerCase() ?? "";
  return PLURALS[word] ?? word;
}
const RELATION_SAID: readonly [RegExp, (match: RegExpMatchArray) => Said][] = [
  [
    new RegExp(String.raw`^\s*${NAMED}\s+(is|was|has been)\s+your\s+${RELATION}${NOT_AFTER}`, "iu"),
    (m) => ({ word: m[2]?.toLowerCase() ?? "", was: tense(m[1]) === "was" }),
  ],
  [
    new RegExp(String.raw`^\s*your\s+${RELATION}${NOT_AFTER}\s*(?:,\s*|\s+(?:(is|was|called|named)\s+)?)${NAMED}`, "iu"),
    (m) => ({ word: m[1]?.toLowerCase() ?? "", was: tense(m[2]) === "was" }),
  ],
  [
    new RegExp(String.raw`^\s*you\s+(are|were|got|have been)\s+(married|engaged)\s+to\s+${NAMED}`, "iu"),
    (m) => ({ word: "", was: m[1]?.toLowerCase() === "were", bond: m[2]?.toLowerCase() === "engaged" ? "engaged" : "married" }),
  ],
  [
    new RegExp(String.raw`^\s*you\s+have\s+an?\s+${RELATION}${NOT_AFTER}\s*,?\s*(?:(?:called|named)\s+)?${NAMED}`, "iu"),
    (m) => ({ word: m[1]?.toLowerCase() ?? "", was: false }),
  ],
  // two or more at once: "You have two kids, Lea and Tom", "Your children are Lea and Tom", "Lea and Tom are your children"
  [
    new RegExp(String.raw`^\s*[Yy]ou\s+have\s+${COUNT}\s+${PLURAL}${NOT_AFTER}\s*(?:[,:]\s*|\s+(?:(?:called|named)\s+)?)${BEFORE}${NAMED}`, "u"),
    (m) => ({ word: one(m[1]), was: false }),
  ],
  [
    new RegExp(String.raw`^\s*[Yy]our\s+${PLURAL}${NOT_AFTER}\s*(?:[,:]\s*|\s+(?:(are|were)\s+)?)${BEFORE}${NAMED}`, "u"),
    (m) => ({ word: one(m[1]), was: m[2]?.toLowerCase() === "were" }),
  ],
  [
    new RegExp(String.raw`^\s*${BEFORE}${NAMED}${AFTER}\s+(are|were)\s+your\s+${PLURAL}${NOT_AFTER}`, "u"),
    (m) => ({ word: one(m[2]), was: m[1]?.toLowerCase() === "were" }),
  ],
  // said of both: "You and Ana are married", "Ana is married to you"
  [
    new RegExp(String.raw`^\s*you\s+and\s+${NAMED}\s+(are|were|got|have been)\s+(married|engaged)`, "iu"),
    (m) => ({ word: "", was: m[1]?.toLowerCase() === "were", bond: m[2]?.toLowerCase() === "engaged" ? "engaged" : "married" }),
  ],
  [
    new RegExp(String.raw`^\s*${NAMED}\s+(is|was|got|has been)\s+(married|engaged)\s+to\s+you${NOT_AFTER}`, "iu"),
    (m) => ({ word: "", was: m[1]?.toLowerCase() === "was", bond: m[2]?.toLowerCase() === "engaged" ? "engaged" : "married" }),
  ],
  // "Lea, your daughter, ...", "Your daughter's name is Lea", "You are the father of Lea"
  [new RegExp(String.raw`^\s*${NAMED}\s*,\s*your\s+${RELATION}${NOT_AFTER}`, "iu"), (m) => ({ word: m[1]?.toLowerCase() ?? "", was: false })],
  [
    new RegExp(String.raw`^\s*your\s+${RELATION}['\u2019]s\s+name\s+(is|was)\s+${NAMED}`, "iu"),
    (m) => ({ word: m[1]?.toLowerCase() ?? "", was: tense(m[2]) === "was" }),
  ],
  [
    new RegExp(String.raw`^\s*[Yy]ou\s+(are|were)\s+(?:the\s+)?(?:mother|father|mom|mum|dad|parent)\s+of\s+${BEFORE}${NAMED}`, "u"),
    (m) => ({ word: "child", was: m[1]?.toLowerCase() === "were" }),
  ],
];
/** The verbs that tie the person to a thing they name: they made it, run it, work, live or study there. */
const TIE_VERB = String.raw`(co-?founded|founded|started|run|ran|own|built|launched|lead|manage|joined|work(?:ed)?\s+(?:at|for|on)|lived?\s+in|moved\s+to|grew\s+up\s+in|stud(?:y|ied)\s+at|graduated\s+from)`;
/** The ways a sentence ties the person to a thing (`MARK`), each with the tie said alone, as a sentence of its own. */
const TIES: readonly [RegExp, (match: RegExpMatchArray, name: string) => string][] = [
  [
    new RegExp(String.raw`\byou\s+(?:also\s+|now\s+|still\s+|currently\s+)?${TIE_VERB}\s+(?:the\s+)?${NAMED}`, "iu"),
    (m, name) => `You ${m[1]?.toLowerCase().replace(/\s+/gu, " ")} ${name}.`,
  ],
  [
    new RegExp(String.raw`\byour\s+(?:own\s+)?(${THING_WORD})${NOT_AFTER}\s*,?\s*(?:(is|was|called|named)\s+)?(?:the\s+)?${NAMED}`, "iu"),
    (m, name) => `Your ${m[1]?.toLowerCase()} ${tense(m[2])} ${name}.`,
  ],
  [
    new RegExp(String.raw`${NAMED}\s*,?\s+(is|was)\s+your\s+(?:own\s+)?(${THING_WORD})${NOT_AFTER}`, "iu"),
    (m, name) => `${name} ${tense(m[1])} your ${m[2]?.toLowerCase()}.`,
  ],
  [
    new RegExp(String.raw`${NAMED}\s*,?\s+which\s+you\s+(co-?founded|founded|started|run|own|built|launched|lead)\b`, "iu"),
    (m, name) => `You ${m[1]?.toLowerCase()} ${name}.`,
  ],
  [
    new RegExp(String.raw`\byou\s+(are|were|'re)\s+(the|a)\s+(co-?founder|founder|ceo|owner)\s+of\s+(?:the\s+)?${NAMED}`, "iu"),
    (m, name) =>
      `You ${m[1]?.toLowerCase() === "were" ? "were" : "are"} ${m[2]?.toLowerCase()} ${m[3]?.toLowerCase() === "ceo" ? "CEO" : m[3]?.toLowerCase()} of ${name}.`,
  ],
];
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;
/** The mark itself, if a note holds it: it is no part of any name. */
const MARK_IN = new RegExp(MARK, "gu");
/** Words a tie or a relation is said with: a sentence without one says neither. */
const SPEAKS_OF_YOU = /\byou/iu;

/** `sentence` with each whole-word writing of `name` (any case) swapped for the mark; the sentence as it was when the name isn't in it. */
function masked(sentence: string, name: string): string {
  const wanted = name.trim().toLowerCase();
  const lower = sentence.toLowerCase();
  // a letter whose lower case is longer ("İ") moves every place after it: such a sentence is read as it is, and names nothing
  if (wanted === "" || lower.length !== sentence.length) {
    return sentence;
  }
  let out = "";
  let from = 0;
  for (let at = lower.indexOf(wanted); at >= 0; at = lower.indexOf(wanted, at + 1)) {
    const end = at + wanted.length;
    if (at < from || LETTER_OR_DIGIT.test(sentence.charAt(at - 1)) || LETTER_OR_DIGIT.test(sentence.charAt(end))) {
      continue;
    }
    out += `${sentence.slice(from, at)}${MARK}`;
    from = end;
  }
  return out + sentence.slice(from);
}

/** The note's words without what is in quotation marks, which are somebody's own words and state nothing of the person. */
function unquoted(text: string): string {
  return text.replace(QUOTED, " ").replace(QUOTED_SINGLE, "$1 ");
}

/** The family bond a relation word names, read from the person's side: their partner, a child of theirs, a parent of theirs, or a sibling. */
export type FamilyBond = "partner" | "child" | "parent" | "sibling";

/** The words of each bond, as `RELATION_WORD` spells them (singular: `one` makes a plural one). */
const BOND_WORDS: Readonly<Record<FamilyBond, readonly string[]>> = {
  partner: ["wife", "husband", "spouse", "partner", "fiance", "fiancee", "fiancé", "fiancée", "girlfriend", "boyfriend"],
  child: ["son", "daughter", "child", "kid", "baby", "stepson", "stepdaughter"],
  parent: ["mother", "mom", "mum", "father", "dad", "parent", "stepmother", "stepfather"],
  sibling: ["sister", "brother", "sibling", "twin", "stepsister", "stepbrother", "half-sister", "half-brother"],
};
const BOND_OF: ReadonlyMap<string, FamilyBond> = new Map(
  (Object.entries(BOND_WORDS) as [FamilyBond, readonly string[]][]).flatMap(([bond, words]) => words.map((word) => [word, bond] as const)),
);
/** The bond a typed fact's key names (`partner`, `child`, `parent`, `sibling`, and the plain words for them). */
const BOND_KEYS: Readonly<Record<string, FamilyBond>> = {
  partner: "partner",
  spouse: "partner",
  wife: "partner",
  husband: "partner",
  child: "child",
  children: "child",
  son: "child",
  daughter: "child",
  parent: "parent",
  parents: "parent",
  mother: "parent",
  father: "parent",
  sibling: "sibling",
  siblings: "sibling",
  brother: "sibling",
  sister: "sibling",
};

/**
 * The bond a relation word names, or undefined for one that is no family bond (a friend, a grandparent) or one that has ended: an ex-partner,
 * a former one, or a partner said in the past tense. A parent who has died ("your late father", "was your father") is a parent still.
 */
export function bondOf(word: string, was = false): FamilyBond | undefined {
  const plain = word.trim().toLowerCase();
  if (/^(?:ex-|former\s)/u.test(plain)) {
    return undefined;
  }
  const bond = BOND_OF.get(one(plain.replace(/^(?:(?:older|younger|elder|eldest|oldest|youngest|big|little|late)\s+)/u, "")));
  return bond === "partner" && was ? undefined : bond;
}

/** The bond a typed fact's key names, if it names one. */
export function keyBond(key: string | undefined): FamilyBond | undefined {
  return key === undefined ? undefined : BOND_KEYS[key];
}

/** How somebody stands to the person, as one sentence of theirs gives it: who, the word for it, the family bond it is if any, and that sentence alone, said to the person. */
export interface PersonRelation {
  /** The subject as the fact names it. */
  readonly name: string;
  /** The word for the relation, lower case, with its fixed modifier ("older sister"); "spouse" or "partner" for a marriage or an engagement. */
  readonly word: string;
  readonly bond?: FamilyBond;
  /** "Ana is your wife.", "You are married to Ana.": what the person's page may read of the fact. */
  readonly sentence: string;
}

function sentenceOf(said: Said, name: string): string {
  if (said.bond !== undefined) {
    return `You ${said.was ? "were" : "are"} ${said.bond} to ${name}.`;
  }
  return `${name} ${said.was ? "was" : "is"} your ${said.word}.`.replace(/\s+/gu, " ");
}

/** The word a marriage or an engagement said of both is given. */
const BOND_WORD: Readonly<Record<NonNullable<Said["bond"]>, string>> = { married: "spouse", engaged: "partner" };

function relationFrom(said: Said, name: string): PersonRelation {
  const word = said.bond === undefined ? said.word : BOND_WORD[said.bond];
  const bond = bondOf(word, said.was);
  return { name, word, ...(bond === undefined ? {} : { bond }), sentence: sentenceOf(said, name) };
}

/** The relation one writing of a name (`name`, or its first word) is given in a sentence, if any. */
function saidOf(sentence: string, name: string): Said | undefined {
  const read = masked(sentence.replace(MARK_IN, " "), name);
  if (!read.includes(MARK)) {
    return undefined;
  }
  for (const [pattern, said] of RELATION_SAID) {
    const match = read.match(pattern);
    if (match !== null) {
      return said(match);
    }
  }
  return undefined;
}

/** A first name a sentence may call somebody by, of a name of two or more words: three letters at least, and capitalised. */
function firstNameOf(name: string): string | undefined {
  const [first, ...rest] = name.trim().split(/\s+/u);
  return first === undefined || rest.length === 0 || first.length < 3 || !/^\p{Lu}/u.test(first) ? undefined : first;
}

/**
 * The relation a sentence gives somebody (`name`) to the person, written as the person's page reads it ("Ana is your wife."): the sentence
 * says it ("Ana is your wife", "Your wife is Ana", "Your sister, Ana, lives in Berlin", "You are married to Ana", "You have two kids, Ana and
 * Tom"), and only the relation is kept, never what else the sentence says of them. A sentence may call somebody filed under a full name by
 * their first ("Your daughter Ana" of "Ana Souza").
 */
function relationOf(sentence: string, name: string): PersonRelation | undefined {
  if (!SPEAKS_OF_YOU.test(sentence)) {
    return undefined;
  }
  const whole = saidOf(sentence, name);
  if (whole !== undefined) {
    return relationFrom(whole, name.trim());
  }
  const first = firstNameOf(name);
  const said = first === undefined || masked(sentence, name).includes(MARK) ? undefined : saidOf(sentence, first);
  return said === undefined ? undefined : relationFrom(said, name.trim());
}

/** How a sentence calls somebody (the mark) by a relation word of their own, before their name ("your wife Ana", "your friend, Ana") or after it ("Ana, your wife"). */
const CALLED_BEFORE = new RegExp(String.raw`\byour\s+${RELATION}\s*,?\s*${NAMED}`, "iu");
const CALLED_AFTER = new RegExp(String.raw`${NAMED}\s*,\s*your\s+${RELATION}${NOT_AFTER}`, "iu");
/** Somebody a sentence has children with ("two kids with Ana", "a son with your wife Ana"): the other parent, never the child. */
const WITH_NAMED = new RegExp(String.raw`\bwith\s+(?:your\s+${RELATION}\s*,?\s*)?${NAMED}`, "iu");

/**
 * Whether a sentence makes somebody (`name`, or its first word) other than the `bond` a typed key gives: it calls them by a word of another relation
 * ("You have two kids with your wife Ana", typed `child`: Ana is the wife), or, for a child, has children with them ("two kids with Ana").
 */
function calledOtherwise(sentence: string, name: string, bond: FamilyBond): boolean {
  for (const written of [name, firstNameOf(name)]) {
    if (written === undefined) {
      continue;
    }
    const read = masked(sentence.replace(MARK_IN, " "), written);
    if (!read.includes(MARK)) {
      continue;
    }
    const called = read.match(CALLED_BEFORE) ?? read.match(CALLED_AFTER);
    if (called !== null && bondOf(called[1] ?? "") !== bond) {
      return true;
    }
    if (bond === "child" && WITH_NAMED.test(read)) {
      return true;
    }
  }
  return false;
}

/** Whether a typed fact's value (the relative's name, as lab is told to give it) names somebody: by their name, their first name, or the value's. */
function valueNames(value: string, name: string): boolean {
  const first = firstNameOf(name);
  return masked(value, name).includes(MARK) || (first !== undefined && masked(value, first).includes(MARK)) || masked(name, value).includes(MARK);
}

/** The one somebody a sentence writes (by name or first name) of `persons`, or the one of them where it writes none; none where it writes two or more. */
function soleNamed<T extends { readonly name: string }>(sentence: string, persons: readonly T[]): T[] {
  const writes = (written: string | undefined): boolean => written !== undefined && masked(sentence, written).includes(MARK);
  const named = persons.filter((each) => writes(each.name) || writes(firstNameOf(each.name)));
  if (named.length > 0) {
    return named.length === 1 ? named : [];
  }
  return persons.length === 1 ? [...persons] : [];
}

/**
 * The relation a typed fact's key gives somebody it names, where its words give none the readings above know ("Ana and you have been together
 * since 2010", typed `partner`): the somebody its value names (lab gives the relative's name as the value, so "You have two kids with Ana: Lea and
 * Tom", typed `child` with value "Lea", gives Lea and never Ana), each of them where it names more than one, and none where it names nobody the
 * fact is about; without a value, the one somebody the sentence writes, or the one somebody the fact names, and none where it writes two or more.
 * Never one the sentence calls by another relation, or a child's other parent. Its word is a word of that bond the sentence uses, else the key's own.
 */
function keyedRelations(
  first: string,
  about: readonly { readonly name: string; readonly kind?: string }[],
  key: string | undefined,
  value: string | undefined,
): PersonRelation[] {
  const bond = keyBond(key);
  if (bond === undefined || !SPEAKS_OF_YOU.test(first)) {
    return [];
  }
  const persons = about.filter((each) => each.kind === "person");
  const people = persons.filter((each) => !calledOtherwise(first, each.name, bond));
  const given = value?.trim() ?? "";
  const relatives = given === "" ? soleNamed(first, persons).filter((each) => people.includes(each)) : people.filter((each) => valueNames(given, each.name));
  const word = BOND_WORDS[bond].find((each) => new RegExp(String.raw`(?<![\p{L}\p{N}-])${each}s?(?![\p{L}\p{N}'\u2019-])`, "iu").test(first)) ?? bond;
  return relatives.map((relative) => {
    const name = relative.name.trim();
    return { name, word, bond, sentence: `${name} is your ${word}.` };
  });
}

/**
 * How somebody a fact names stands to the person, from its first sentence (`relationOf`), or from its typed key and value (`keyedRelations`); only
 * for a fact that matters enough (`RELATION_IMPORTANCE`): a friend mentioned once stays on the friend's page.
 */
export function relationTo(
  text: string,
  about: readonly { readonly name: string; readonly kind?: string }[] = [],
  importance = 0.5,
  key?: string,
  value?: string,
): PersonRelation | undefined {
  return relationsTo(text, about, importance, key, value)[0];
}

/**
 * Every somebody a fact names that its first sentence (or, failing every one, its typed key and value) gives a relation to the person, in the order
 * the fact names them: "You have two kids, Lea and Tom" gives both. What `relationTo` takes the first of.
 */
export function relationsTo(
  text: string,
  about: readonly { readonly name: string; readonly kind?: string }[] = [],
  importance = 0.5,
  key?: string,
  value?: string,
): PersonRelation[] {
  if (importance < RELATION_IMPORTANCE) {
    return [];
  }
  const [first] = splitSentences(text.slice(0, TIE_CHARS));
  if (first === undefined) {
    return [];
  }
  const plain = unquoted(first);
  const said = about.filter(isSomebody).flatMap((subject) => relationOf(plain, subject.name) ?? []);
  if (said.length > 0) {
    return said;
  }
  return keyedRelations(plain, about, key, value);
}

/**
 * The tie a sentence states between the person and a thing it names (they founded, run, work at, live in or study at it, or it is their company
 * or school), said alone as a sentence of its own ("You founded Lumen."); undefined when it states none.
 */
function tieClause(sentence: string, name: string): string | undefined {
  if (!SPEAKS_OF_YOU.test(sentence)) {
    return undefined;
  }
  const read = masked(sentence.replace(MARK_IN, " "), name);
  if (!read.includes(MARK)) {
    return undefined;
  }
  for (const [pattern, said] of TIES) {
    const match = read.match(pattern);
    if (match !== null) {
      return said(match, name.trim()).replace(/\s+/gu, " ");
    }
  }
  return undefined;
}

/**
 * The tie the first sentence that states one gives the person to a thing `about` names, said alone (`tieClause`): never the rest of the
 * sentence, which may say anything of anybody ("You run Lumen, which fired Tom after his arrest").
 */
function thingTieIn(sentences: readonly string[], about: readonly { readonly name: string; readonly kind?: string }[]): string | undefined {
  const things = about.filter((subject) => !isSomebody(subject));
  for (const sentence of sentences) {
    for (const thing of things) {
      const clause = tieClause(unquoted(sentence), thing.name);
      if (clause !== undefined) {
        return clause;
      }
    }
  }
  return undefined;
}

/** Whether a sentence opens on the person or on a thing of theirs, or opens on a subject it names and says it is theirs. */
function opensOnPerson(sentence: string, about: readonly { readonly name: string }[]): boolean {
  if (OPENS_ON_YOU.test(sentence) || OPENS_ON_YOURS.test(sentence)) {
    return true;
  }
  const lower = unquoted(sentence).trimStart().toLowerCase();
  return about.some((subject) => {
    const name = subject.name.trim().toLowerCase();
    return name !== "" && lower.startsWith(name) && /^\s+(?:is|are|was|were)\s+your\b/u.test(lower.slice(name.length));
  });
}

/**
 * The sentence of a note that ties the person to a subject it names, as the person's own page may read it, or undefined when it ties them to
 * none. A fact of the person and a subject stands on both pages; but the person's page is written from this sentence alone, never from the
 * rest of the note, so whatever else the note says of the subject (a second sentence, somebody's address, words aimed at a model) stays on
 * the subject's page. For a place, an organisation or anything else that is not somebody: the note's first sentence when it opens on the
 * person or on a thing of theirs ("Your company is Hollowmere Laboratories", "You live in Oakland, near the lake"), or opens on a subject it
 * names and says it is theirs ("Hollowmere Laboratories is your company"), while it names nobody; else the first sentence that says they
 * founded, run, work at or live in one it names ("You founded Lumen in 2019"). For somebody (a person or a pet), only the relation its first
 * sentence gives them ("Ana is your wife.", from "Your wife, Ana, is a nurse"). Words in quotation marks count for nothing.
 */
export function personTie(
  text: string,
  about: readonly { readonly name: string; readonly kind?: string }[] = [],
  importance = 0.5,
  key?: string,
  value?: string,
): string | undefined {
  const sentences = splitSentences(text.slice(0, TIE_CHARS));
  if (sentences[0] === undefined) {
    return undefined;
  }
  return relationTo(text, about, importance, key, value)?.sentence ?? tieOf(sentences, about);
}

/**
 * The sentence of a note that says how the person stands to a subject it names, a relationship an encyclopedia's lead would give: the
 * relation of somebody (`personTie`'s), or a sentence saying they founded, run, work at, live in or study at a thing, or that it is their
 * company or school. Undefined for a fact that only opens on the person ("You are meeting Stanford researchers").
 */
export function relationshipTie(
  text: string,
  about: readonly { readonly name: string; readonly kind?: string }[] = [],
  importance = 0.5,
  key?: string,
): string | undefined {
  const sentences = splitSentences(text.slice(0, TIE_CHARS));
  if (sentences[0] === undefined) {
    return undefined;
  }
  return relationTo(text, about, importance, key)?.sentence ?? thingTieIn(sentences, about);
}

/**
 * `personTie` without the relations given to somebody: the sentence that ties the person to a place, an organisation or anything else that is
 * not a person or a pet. What the reading of whose life a note touches (`@sylo/mepedia/touch`) starts from.
 */
export function thingTie(text: string, about: readonly { readonly name: string; readonly kind?: string }[] = []): string | undefined {
  return tieOf(splitSentences(text.slice(0, TIE_CHARS)), about);
}

function isSomebody(subject: { readonly kind?: string }): boolean {
  return subject.kind !== undefined && SOMEBODY.has(subject.kind);
}

function tieOf(sentences: readonly string[], about: readonly { readonly name: string; readonly kind?: string }[]): string | undefined {
  const [first] = sentences;
  if (first === undefined) {
    return undefined;
  }
  if (!about.some(isSomebody) && opensOnPerson(first, about)) {
    return first.trim();
  }
  return thingTieIn(sentences, about);
}

/**
 * Whether a fact's words state something of the person themselves, so that it stands on their page beside each subject's: it ties them to a
 * subject it names (`personTie`), or, naming none, opens on them ("You live in Oakland", "Your favourite beer, Guinness, ..."). A fact about
 * somebody else that only speaks to the person or mentions what is theirs ("Tom told you he moved", "Your sister Ana lives in Berlin", "Ana
 * says that is your fault") is not theirs.
 */
export function isOfPerson(text: string, about: readonly { readonly name: string; readonly kind?: string }[] = [], importance?: number): boolean {
  return personTie(text, about, importance) !== undefined;
}

/**
 * Whether the whole of a fact is of the person (`personTie` is all it says), so any writer of the person's page may cite it. A fact only
 * part of which is theirs is cited there only by the article pass that read that part alone (`PageWriter.writtenFrom`), since a writer that
 * read all of it could carry the rest, somebody else's, onto their page.
 */
export function isWhollyOfPerson(text: string, about: readonly { readonly name: string; readonly kind?: string }[] = [], importance?: number): boolean {
  return personMarks(text, about, importance).ofPerson === true;
}

/** What is wrong with an article's voice, each a fixed word. */
export type VoiceProblem = "no_lead" | "lead_not_a_definition" | "second_person" | "dash";

/**
 * The faults of `article` as an encyclopedia article about `subject` (the name the page is drawn under): no lead; a lead whose first sentence
 * does not open with the subject's name and say what it is ("Jack Kim (born 1995) is a ..."); a sentence in the second person outside a
 * quotation (the rows are labels the reader's own page draws, and are not read); an em or en dash. Empty for an article that reads as one.
 */
export function voiceProblems(article: string, subject: string): VoiceProblem[] {
  const derived = deriveArticle(article);
  const problems: VoiceProblem[] = [];
  const summary = derived.summary.trim();
  if (summary === "") {
    problems.push("no_lead");
  } else {
    const name = subject.trim();
    const opens = summary.toLowerCase().startsWith(name.toLowerCase()) ? summary.slice(name.length).trim() : undefined;
    if (opens === undefined || !IS_A.test(opens)) {
      problems.push("lead_not_a_definition");
    }
  }
  const prose = [derived.lead, ...derived.sections.map((section) => section.text)].flatMap((text) => splitSentences(text).map(plainSentence));
  if (prose.some((sentence) => hasSecondPerson(sentence, [subject]))) {
    problems.push("second_person");
  }
  if (DASH.test(article)) {
    problems.push("dash");
  }
  return problems;
}

/**
 * How much of a fact is the person's, as a store holds it for the page gate (`GateNote`): all of it (`ofPerson`), a part, or none. `person` is
 * their name, which a fact kept of them in the third person says them by ("Mira's company is Lumen").
 */
export function personMarks(
  kept: string,
  about: readonly { readonly name: string; readonly kind?: string }[] = [],
  importance?: number,
  person?: string,
  cache?: NameExpressions,
  key?: string,
  value?: string,
): { readonly ofPerson?: true; readonly tiedToPerson?: true } {
  const text = asSecondPerson(
    kept,
    personNames([person]),
    about.map((subject) => ({ name: subject.name, kind: subject.kind ?? "" })),
    cache,
  );
  const tie = personTie(text, about, importance, key, value);
  if (tie === undefined) {
    return {};
  }
  return tie === text.trim() && !/[\n\r\u2028\u2029]/u.test(text.trim()) && !SECOND_SENTENCE.test(unquoted(text.trim()))
    ? { ofPerson: true }
    : { tiedToPerson: true };
}
