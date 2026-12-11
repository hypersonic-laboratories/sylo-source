// The voice a fact is kept in: the person by their name, in the third person, as an encyclopedia writes ("Mira lives in Porto", "Ana is Mira's
// sister"), so a fact reads the same on every page that cites it and wherever it is shared. Two pure readings, English only (a fact in another
// language has no "you" to change and passes as it is), words in quotation marks never touched:
//
// - `inThirdPerson(text, name)`: a fact written to the person ("You live in Porto", "Your sister is Ana") said of them by name. The backstop for
//   a model that still writes "you", and how a fact kept before this voice is read again.
// - `fromFirstPerson(text, name)`: a fact the person said of themselves ("I met Ana on Hinge", "my sister is Ana") kept in that same third person by their
//   name, so a note code saves from their own words reads like every other fact.
// - `asSecondPerson(text, names)`: the other way, for the readings that find what a fact says of the person (`touch`, `voice`), which look for
//   "you" and "your": a fact said of them by name is read as if said to them, so a fact in either voice reads alike there. Never kept or shown.

/** Words in quotation marks, straight or curly: a fact's quoted words stay as they were said. */
const QUOTED = /"[^"\n]*"|“[^”\n]*”/gu;

/** Words that may stand between the person and the verb they say: "You probably rent", "You often go". */
const ADVERBS = new Set(
  (
    "also often usually always never still really just sometimes rarely already probably likely possibly now mostly generally only even recently " +
    "currently actually definitely regularly typically normally once soon seldom occasionally frequently mainly certainly"
  ).split(" "),
);

/** Words after which a name or "you" starts a clause, so the verb after it agrees with it. */
const CLAUSE_OPENERS = new Set(
  "and but or so that which who when whenever if because since until after before while where though although once unless as than whether".split(" "),
);

/** Verbs whose form is the same after "you" and after a name: modals, and the past. */
const SAME_FORM = new Set(
  (
    "can could will would shall should may might must ought can't cannot couldn't won't wouldn't shan't shouldn't mightn't mustn't had did " +
    "didn't used began bought brought built came caught chose drank drew drove ate fell felt fought found flew forgot forgave froze got gave went " +
    "grew hung heard hid held hurt kept knew laid led left lent let lay lost made meant met paid put quit read rode rang rose ran said saw sold " +
    "sent set shook shot shut sang sank sat slept spoke spent stood stole stuck struck swam swore took taught tore told thought threw understood " +
    "woke wore won wrote dug fed fled hit lit sought sped spun split spread sprang stank stung swung wept"
  ).split(" "),
);

/** The forms that change, as "you" says them and as a name does. */
const AFTER_YOU_AFTER_NAME: readonly (readonly [string, string])[] = [
  ["are", "is"],
  ["were", "was"],
  ["have", "has"],
  ["do", "does"],
  ["go", "goes"],
  ["aren't", "isn't"],
  ["weren't", "wasn't"],
  ["haven't", "hasn't"],
  ["don't", "doesn't"],
];
const TO_NAME = new Map(AFTER_YOU_AFTER_NAME);
const TO_YOU = new Map(AFTER_YOU_AFTER_NAME.map(([you, name]) => [name, you] as const));

/** Words that are no verb, so what stands before them is no subject: a pronoun, an article, a preposition, a conjunction. */
const NOT_A_VERB = new Set(
  (
    "he she it they we i him her them us me his its their our my your a an the this that these those to for with about at in on of from by as " +
    "than and or but nor so if when while because since until after before into onto over under up down out off back here there not"
  ).split(" "),
);

/** `text` with each run outside quotation marks passed through `change`, the quoted runs as they are. */
function outsideQuotes(text: string, change: (words: string) => string): string {
  let out = "";
  let from = 0;
  for (const match of text.matchAll(QUOTED)) {
    out += change(text.slice(from, match.index)) + match[0];
    from = match.index + match[0].length;
  }
  return out + change(text.slice(from));
}

/** The sentences of a run, each with the white space after it: a sentence ends at `.`, `!` or `?` and white space. */
function sentencesOf(run: string): string[] {
  return run.split(/(?<=[.!?]\s+)/u);
}

function plain(word: string): string {
  return word.toLowerCase().replaceAll("’", "'");
}

/** Whether what stands before `at` in a sentence makes what is at `at` a clause's subject: nothing, a comma, or a word that opens a clause. */
function opensClause(sentence: string, at: number): boolean {
  // only the end of what comes before is read: a word that opens a clause is short, and a search back over a long run of letters is slow
  const before = sentence.slice(Math.max(0, at - 40), at);
  if ((at <= 40 && /^\s*$/u.test(before)) || /[,;:(]\s*$/u.test(before)) {
    return true;
  }
  const last = before.match(/([\p{L}'’]+)\s+$/u)?.[1];
  return last !== undefined && CLAUSE_OPENERS.has(plain(last));
}

/** The adverbs after `at` (with their white space), and the first word after them, when only white space and adverbs come between. */
function verbAfter(sentence: string, at: number): { readonly adverbs: string; readonly verb?: string } {
  let adverbs = "";
  for (;;) {
    const match = sentence.slice(at + adverbs.length).match(/^(\s+)([\p{L}][\p{L}'’-]*)/u);
    if (match === null) {
      return { adverbs };
    }
    const word = match[2] as string;
    if (ADVERBS.has(plain(word))) {
      adverbs += match[0];
      continue;
    }
    return NOT_A_VERB.has(plain(word)) ? { adverbs } : { adverbs: adverbs + (match[1] as string), verb: word };
  }
}

/** A verb in the form "you" takes, in the form a name takes: "live" is "lives", "study" is "studies"; as it is when it can't tell. */
function agreeWithName(verb: string): string {
  const lower = plain(verb);
  const agreed = TO_NAME.get(lower);
  if (agreed !== undefined) {
    return agreed;
  }
  if (SAME_FORM.has(lower) || /(?:ed|ing|'[a-z]+)$/u.test(lower) || !/^\p{Ll}+$/u.test(verb) || /[^s]s$/u.test(lower)) {
    return verb;
  }
  if (/[^aeiou]y$/u.test(lower)) {
    return `${verb.slice(0, -1)}ies`;
  }
  return /(?:ss|sh|ch|x|z|o)$/u.test(lower) ? `${verb}es` : `${verb}s`;
}

/** A verb in the form a name takes, in the form "you" takes: "lives" is "live", "has" is "have", "is" is "are"; as it is when it can't tell. */
function agreeWithYou(verb: string): string {
  const lower = plain(verb);
  const agreed = TO_YOU.get(lower);
  if (agreed !== undefined) {
    return agreed;
  }
  if (!/^\p{Ll}+$/u.test(verb) || !lower.endsWith("s") || /(?:ss|us|is)$/u.test(lower) || SAME_FORM.has(lower)) {
    return verb;
  }
  if (/[^aeiou]ies$/u.test(lower)) {
    return `${verb.slice(0, -3)}y`;
  }
  return /(?:sses|shes|ches|xes|zes|oes)$/u.test(lower) ? verb.slice(0, -2) : verb.slice(0, -1);
}

// not inside a longer word: "thank-you card" and "you-know-who" are no one's second person
const SECOND = /(?<![\p{L}\p{N}'’-])(you['’]re|you['’]ve|you['’]ll|you['’]d|yourselves|yourself|yours|your|you)(?![\p{L}\p{N}]|-\p{L})/giu;

/**
 * `text`, a fact written to the person, said of them by `name` in the third person: "You live in Porto" is "Mira lives in Porto", "Your sister
 * is Ana" is "Mira's sister is Ana", "Tom told you" is "Tom told Mira". A sentence's first possessive is the name's and a later one "their", as
 * the articles write it. `text` as it is when `name` is empty or nothing in it speaks to the person.
 */
export function inThirdPerson(text: string, name: string): string {
  const person = name.trim();
  if (person === "") {
    return text;
  }
  return outsideQuotes(text, (run) =>
    sentencesOf(run)
      .map((sentence) => sentenceInThirdPerson(sentence, person))
      .join(""),
  );
}

/** What a match is said as, and where the text after it goes on: past the match, or past a verb it changed too. */
interface Said {
  readonly said: string;
  readonly end: number;
}

/** `sentence` with every match of `pattern` said as `say` answers, in order. */
function eachSaid(sentence: string, pattern: RegExp, say: (match: RegExpMatchArray, end: number) => Said): string {
  let out = "";
  let from = 0;
  for (const match of sentence.matchAll(pattern)) {
    if (match.index < from) {
      continue;
    }
    const { said, end } = say(match, match.index + match[0].length);
    out += sentence.slice(from, match.index) + said;
    from = end;
  }
  return out + sentence.slice(from);
}

const CONTRACTED: Readonly<Record<string, string>> = Object.freeze({ "you're": "is", "you've": "has", "you'll": "will", "you'd": "would" });

/** One second-person word of `sentence`, said of `person`: a possessive "Mira's" (then "their"), a subject with its verb agreeing, else the name. */
function thirdPersonOf(sentence: string, match: RegExpMatchArray, end: number, named: boolean, person: string): Said {
  const word = plain(match[1] as string);
  const at = match.index as number;
  if (word === "your") {
    const theirs = /^\s*$/u.test(sentence.slice(0, at)) ? "Their" : "their";
    return { said: named ? theirs : `${person}'s`, end };
  }
  if (word === "yours") {
    return { said: `${person}'s`, end };
  }
  if (word === "yourself" || word === "yourselves") {
    return { said: named ? "themselves" : person, end };
  }
  const contracted = CONTRACTED[word];
  if (contracted !== undefined) {
    return { said: `${person} ${contracted}`, end };
  }
  const { adverbs, verb } = verbAfter(sentence, end);
  if (verb === undefined || !opensClause(sentence, at)) {
    return { said: person, end };
  }
  return { said: `${person}${adverbs}${agreeWithName(verb)}`, end: end + adverbs.length + verb.length };
}

function sentenceInThirdPerson(sentence: string, person: string): string {
  let named = false;
  return eachSaid(sentence, SECOND, (match, end) => {
    const said = thirdPersonOf(sentence, match, end, named, person);
    named = true;
    return said;
  });
}

function escaped(name: string): string {
  return name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

/**
 * `text`, a fact said of the person by one of `names` (their name, their first name), read as if said to them: "Mira lives in Porto" is "You
 * live in Porto", "Ana is Mira's sister" is "Ana is your sister". `text` as it is when no name is given or none is in it, so a fact written to
 * the person reads as it always did. A name that is also somebody else's the fact is about (`about`: a friend named Mira, a pet) is theirs,
 * and a name before a number is a month or a model ("May 2024"), never the person. `cache`, the owner's, keeps the expressions made for the
 * names between calls.
 */
export function asSecondPerson(
  text: string,
  names: readonly (string | undefined)[],
  about: readonly { readonly name: string; readonly kind: string }[] = [],
  cache?: NameExpressions,
): string {
  const held = personNames(names).filter((name) => !othersNamed(name, about, names));
  if (held.length === 0) {
    return text;
  }
  const pattern = namePattern(held, cache);
  return outsideQuotes(text, (run) =>
    sentencesOf(run)
      .map((sentence) => eachSaid(sentence, pattern, (match, end) => secondPersonOf(sentence, match, end)))
      .join(""),
  );
}

/** Whether `name` is in the name of somebody else a fact is about: a person or pet subject that is not the person themselves. */
function othersNamed(name: string, about: readonly { readonly name: string; readonly kind: string }[], names: readonly (string | undefined)[]): boolean {
  const theirs = new Set(names.map((each) => (each ?? "").trim().replace(/\s+/gu, " ").toLowerCase()));
  return about.some((subject) => {
    const other = subject.name.trim().replace(/\s+/gu, " ");
    return (subject.kind === "person" || subject.kind === "pet") && !theirs.has(other.toLowerCase()) && ` ${other} `.includes(` ${name} `);
  });
}

/**
 * The expressions for the names a fact may say the person by, made once for each set of names by whoever owns the cache: a store holds its own
 * (every note it holds is read with them) and drops it with its keys. Nothing is kept here, between calls or between people: a call given no
 * cache makes its own.
 */
export type NameExpressions = Map<string, RegExp>;

function namePattern(held: readonly string[], cache: NameExpressions | undefined): RegExp {
  const key = held.join("\u0000");
  let pattern = cache?.get(key);
  if (pattern === undefined) {
    if (cache !== undefined && cache.size >= 8) {
      cache.clear();
    }
    // a name followed by another capitalised word is somebody's longer name ("Jack" in "Jack Kim"), which only a reading of aliases may settle
    pattern = new RegExp(`(?<![\\p{L}\\p{N}'’-])(?:${held.map(escaped).join("|")})(?!\\s+\\d)(?:(['’]s)|(?!\\s+\\p{Lu}))(?![\\p{L}\\p{N}]|-\\p{L})`, "gu");
    cache?.set(key, pattern);
  }
  return pattern;
}

/** One name of the person in `sentence`, said to them: "your" for a possessive, "you" with its verb agreeing when it is a clause's subject. */
function secondPersonOf(sentence: string, match: RegExpMatchArray, end: number): Said {
  const at = match.index as number;
  const first = /^\s*$/u.test(sentence.slice(0, at));
  if (match[1] !== undefined) {
    return { said: first ? "Your" : "your", end };
  }
  const you = first ? "You" : "you";
  const { adverbs, verb } = verbAfter(sentence, end);
  if (verb === undefined || !opensClause(sentence, at)) {
    return { said: you, end };
  }
  return { said: `${you}${adverbs}${agreeWithYou(verb)}`, end: end + adverbs.length + verb.length };
}

/** The names a fact may say the person by: their name as they gave it, and its first word when it has more. */
export function personNames(names: readonly (string | undefined)[]): string[] {
  const given = names.map((each) => (each ?? "").trim().replace(/\s+/gu, " ")).filter((each) => [...each].length > 1 && !/^you$/iu.test(each));
  // a first name stands for the person only when it is a word of letters: not an initial, nor a title ("Dr.")
  const firsts = given.map((each) => each.split(" ")[0] ?? "").filter((each) => /^\p{L}{2,}$/u.test(each));
  return [...new Set([...given, ...firsts])].sort((a, b) => b.length - a.length);
}

/** Notes as the readings of what a fact says of the person take them (`asSecondPerson`), each else as it is; the same notes when no name is held. */
export function readAsSaidTo<Read extends { readonly text: string; readonly about?: readonly { readonly name: string; readonly kind: string }[] }>(
  notes: readonly Read[],
  person: string | undefined,
): readonly Read[] {
  const names = personNames([person]);
  if (names.length === 0) {
    return notes;
  }
  const cache: NameExpressions = new Map();
  return notes.map((note) => {
    const text = asSecondPerson(note.text, names, note.about, cache);
    return text === note.text ? note : { ...note, text };
  });
}

// not inside a longer word: "I-95" and "Henry I's" are no one's first person; a capital I alone, and the contractions of it
const FIRST = /(?<![\p{L}\p{N}'’-])(I['’]m|I['’]ve|I['’]ll|I['’]d|I|[Mm]yself|[Mm]ine|[Mm]y|[Mm]e)(?![\p{L}\p{N}]|-[\p{L}\p{N}])/gu;
/** A sentence that plainly has the person speaking English: a capital "I", its contractions, or "my" (which no other common language writes alone). */
const SAYS_I = /(?<![\p{L}\p{N}'’-])(?:I|I['’](?:m|ve|ll|d)|[Mm]y|[Mm]yself)(?![\p{L}\p{N}]|-[\p{L}\p{N}])/u;
const CONTRACTED_FIRST: Readonly<Record<string, string>> = Object.freeze({ "i'm": "is", "i've": "has", "i'll": "will", "i'd": "would" });
/** What "I'd" is when the next word is one of these: "I'd been", "I'd better" is "had". */
const HAD_AFTER = new Set(["been", "better", "had", "never", "always", "just", "already"]);

/**
 * The verbs said after "I" in the present, as a fact states them: only these are given a name's "s", since a verb that ends like a past ("need", "feed")
 * or is an irregular past ("became", "broke") cannot be told from its spelling. A sentence with any other verb after "I" is kept as typed.
 */
const PRESENT_AFTER_I = new Set(
  (
    "live work study like love hate want need prefer enjoy play run eat drink speak read write watch own have drive ride walk cook bake swim travel teach learn " +
    "use take get make keep know think believe feel hope plan try start stop help visit call text email meet see hear smell sleep wake cycle climb hike practice " +
    "train lift paint draw sing dance collect follow support avoid skip miss mind prefer fear trust doubt remember forget bring send buy sell rent pay owe earn " +
    "spend save invest manage run lead host attend commute shop order check wear speak sound look seem feel stay move go do come leave return wait smoke vape " +
    "lose gain suffer carry handle fix build design code develop publish lack hold share ask answer say tell give show"
  ).split(" "),
);

/** The verbs in the form "I" and a name both take, said after "I" (a modal, an irregular or a regular past of at least four letters that is no root): kept as they are. */
const PAST_ROOTS = new Set(["need", "feed", "bleed", "speed", "breed", "heed", "seed", "weed", "shed", "bred", "sped", "fled", "wed"]);

const SAME_PAST_AND_PRESENT = new Set(["read", "set", "put", "let", "hit", "hurt", "shut", "quit", "split", "spread", "lay", "lit", "won"]);

/** The form a name takes for `verb` said after "I", or undefined when it cannot be told. */
function formAfterI(verb: string): string | undefined {
  const lower = plain(verb);
  if (lower === "am") {
    return "is";
  }
  if (lower === "was") {
    return verb;
  }
  const agreed = TO_NAME.get(lower);
  if (agreed !== undefined) {
    return agreed;
  }
  // "I read", "I set", "I put": the past and the present are spelled alike, and a name says them differently
  if (SAME_FORM.has(lower)) {
    return SAME_PAST_AND_PRESENT.has(lower) ? undefined : verb;
  }
  if (PRESENT_AFTER_I.has(lower)) {
    // the verbs here are known roots, so "need" and "bring" take the "s" that `agreeWithName` withholds from what looks like a past or a participle
    if (/[^aeiou]y$/u.test(lower)) {
      return `${verb.slice(0, -1)}ies`;
    }
    return /(?:ss|sh|ch|x|z|o)$/u.test(lower) ? `${verb}es` : `${verb}s`;
  }
  // a regular past: the same after a name
  return /^\p{Ll}{2,}ed$/u.test(verb) && verb.length >= 5 && !PAST_ROOTS.has(lower) ? verb : undefined;
}

/** A first person that cannot be said of the person with confidence ("Type I diabetes", "Do I need it", a verb that is not known): the whole sentence stays as typed. */
class Unsure extends Error {}

/**
 * `text`, a fact the person said of themselves, said of them by `name` in the third person: "I met Ana on Hinge" is "Mira met Ana on Hinge", "I'm
 * allergic to nuts" is "Mira is allergic to nuts", "my sister is Ana" is "Mira's sister is Ana". It acts only where it is sure: a sentence with no capital
 * "I" or "my" (so a text in another language keeps its "me"), one whose "I" is no subject with a known verb ("Type I diabetes", "Do I need it", "Henry I was
 * king") and words in quotation marks stay as they were said. `text` as it is when `name` is empty.
 */
export function fromFirstPerson(text: string, name: string): string {
  const person = name.trim();
  if (person === "" || !SAYS_I.test(text.replaceAll(QUOTED, " "))) {
    return text;
  }
  return outsideQuotes(text, (run) =>
    sentencesOf(run)
      .map((sentence) => {
        if (!SAYS_I.test(sentence)) {
          return sentence;
        }
        try {
          return eachSaid(sentence, FIRST, (match, end) => thirdPersonOfFirst(sentence, match, end, person));
        } catch (error) {
          if (error instanceof Unsure) {
            return sentence;
          }
          throw error;
        }
      })
      .join(""),
  );
}

/** What "I'd" is, by the word after it: "had" before a participle marker, "would" before a root verb; unsure otherwise. */
function wouldOrHad(after: string): string {
  const next = plain(after.match(/^\s+([\p{L}]+)/u)?.[1] ?? "");
  if (HAD_AFTER.has(next)) {
    return "had";
  }
  if (PRESENT_AFTER_I.has(next) || next === "be" || next === "rather") {
    return "would";
  }
  throw new Unsure();
}

/** One first-person word of `sentence`, said of `person`: a possessive "Mira's", a subject with its verb agreeing, else the name. Throws `Unsure` where it cannot tell. */
function thirdPersonOfFirst(sentence: string, match: RegExpMatchArray, end: number, person: string): Said {
  const word = plain(match[1] as string);
  const at = match.index as number;
  // always the name, never "their": a sentence that names someone else ("I met Ana and my sister...") would read as theirs
  if (word === "my" || word === "mine") {
    return { said: `${person}'s`, end };
  }
  if (word === "myself") {
    return { said: "themselves", end };
  }
  if (word === "me") {
    return { said: person, end };
  }
  const contracted = CONTRACTED_FIRST[word];
  if (contracted !== undefined) {
    return { said: `${person} ${word === "i'd" ? wouldOrHad(sentence.slice(end)) : contracted}`, end };
  }
  // a capital "I" alone is the person only as a clause's subject before a verb that is known: not a numeral, an initial or an object
  const { adverbs, verb } = verbAfter(sentence, end);
  const agreed = verb === undefined || !opensClause(sentence, at) ? undefined : formAfterI(verb);
  if (verb === undefined || agreed === undefined) {
    throw new Unsure();
  }
  return { said: `${person}${adverbs}${agreed}`, end: end + adverbs.length + verb.length };
}
