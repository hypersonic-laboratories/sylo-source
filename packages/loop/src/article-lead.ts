// A lead the notes write when the model's was dropped: what the subject is, in one cited sentence, from the page's own fact rows and the notes it
// rests on, the way the seed articles are written (`@sylo/mepedia/seed`). A page whose lead the checks dropped ("colleague" where a note says only
// "works with", a name no note holds) is not thrown away: it gets this, or, when the notes and rows hold nothing to say, nothing, and the page is
// tried again. Pure; every word of it is a note's, a row's, a name given, or a fixed word of the grammar ("is", "works with", "where ... works").

/** A fact row as the lead reads it: its kind, its value and the refs it cites. */
export interface LeadRow {
  readonly predicate: string;
  readonly value: string;
  readonly refs: readonly string[];
}

export interface LeadInput {
  /** The subject as the page names it. */
  readonly name: string;
  /** The subject's kind (person, org, place, ...); undefined when unknown. */
  readonly kind: string | undefined;
  /** What the person is called; undefined when they have said nothing, then "the person". */
  readonly person: string | undefined;
  readonly rows: readonly LeadRow[];
  /** The notes the call was given, with the ref each is cited by. */
  readonly notes: readonly { readonly ref: string; readonly text: string }[];
  /** Pages the lead may link, by the name they are written with. */
  readonly pages: readonly { readonly address: string; readonly name: string }[];
}

/** A sentence of the lead, with the refs of the rows and notes it rests on. */
export interface Said {
  readonly text: string;
  readonly refs: string[];
}

/** What a rule found in the rows or the notes: some words, and the refs they rest on. */
interface Found {
  readonly words: string;
  readonly refs: readonly string[];
}

const NAME = String.raw`\p{Lu}[\p{L}'’-]*(?:\s+\p{Lu}[\p{L}'’-]*){0,3}`;
const RELATIONS =
  // biome-ignore lint/security/noSecrets: words of a pattern, not a secret.
  "partner|wife|husband|spouse|girlfriend|boyfriend|fianc[eé]e?|sister|brother|mother|mom|mum|father|dad|parent|son|daughter|uncle|aunt|cousin|grandmother|grandma|grandfather|grandpa|friend|roommate|colleague|coworker|mentor|landlord|boss";
// biome-ignore lint/security/noSecrets: words of a pattern, not a secret.
const WORKPLACES = "employer|workplace|place of work|company|startup|business|firm|studio|school";
const WORKS_WHERE = /^(?:employer|workplace|place of work)$/u;
const SHORTEST_NAME = 2;
const NOUN_OF: Readonly<Record<string, string>> = { mom: "mother", mum: "mother", dad: "father" };

/** Each kind's own word, for a subject nothing else says what it is. */
const KIND_NOUN: Readonly<Record<string, string>> = {
  org: "organisation",
  place: "place",
  pet: "pet",
  event: "event",
  project: "project",
  decision: "decision",
  work: "work",
  interest: "interest",
  concept: "concept",
};

function escaped(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function relationWord(word: string): string {
  const lower = word.toLowerCase();
  return NOUN_OF[lower] ?? lower;
}

function withArticle(noun: string): string {
  return `${/^[aeiou]/iu.test(noun) ? "an" : "a"} ${noun}`;
}

/** A row's value as plain words: no link, no citation, no angle bracket. */
function plain(value: string): string {
  return value
    .replace(/\[\[[^\]|]*\|([^\]]*)\]\]/gu, "$1")
    .replace(/\[\^[^\]]*\]/gu, "")
    .replace(/[<>]/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
}

/** A row value that is common words, as a sentence's middle: first letter lower case, unless it reads as a name or an acronym. */
function lowered(value: string): string {
  const common = /^\p{Lu}\p{Ll}+(?![\p{L}'’])/u.test(value) && !/^\p{Lu}\p{Ll}+\s+\p{Lu}/u.test(value);
  return common ? `${value.charAt(0).toLowerCase()}${value.slice(1)}` : value;
}

/** The first note a pattern matches, with its match and ref. */
function inNotes(notes: LeadInput["notes"], pattern: RegExp): { readonly match: RegExpMatchArray; readonly ref: string } | undefined {
  for (const note of notes) {
    const match = note.text.match(pattern);
    if (match !== null) {
      return { match, ref: note.ref };
    }
  }
  return undefined;
}

/** Who a note's "You"/"I"/"my"/"your" is, or the name it gives. */
function whoIs(word: string, person: string): string {
  return /^(?:you|i|me|my|your)$/iu.test(word) ? person : word;
}

/** The row of a kind, if the page kept one. */
function rowOf(input: LeadInput, predicate: string): LeadRow | undefined {
  return input.rows.find((row) => row.predicate === predicate);
}

/** The first mention of a page's name in a sentence, other than the subject's own, as a link to it. */
function linked(text: string, subject: string, pages: LeadInput["pages"]): string {
  let out = text;
  for (const page of pages) {
    const name = page.name.trim();
    if (name === "" || name.toLowerCase() === subject.toLowerCase() || /[|[\]]/u.test(name) || page.address.startsWith("person/you")) {
      continue;
    }
    const at = out.slice(subject.length).search(new RegExp(`(?<![\\p{L}\\p{N}'’-])${escaped(name)}(?![\\p{L}\\p{N}-])`, "u"));
    if (at >= 0 && !out.includes(`[[${page.address}|`)) {
      const start = subject.length + at;
      out = `${out.slice(0, start)}[[${page.address}|${name}]]${out.slice(start + name.length)}`;
    }
  }
  return out;
}

/** The one cited sentence the notes and rows write of what the subject is; undefined when they say nothing of it. */
export function leadFromNotes(input: LeadInput): Said | undefined {
  const subject = input.name.trim();
  if (subject.length < SHORTEST_NAME) {
    return undefined;
  }
  const person = input.person ?? "the person";
  const made = input.kind === "person" ? ofPerson(input, subject, person) : ofThing(input, subject, input.kind ?? "", person);
  return made === undefined ? undefined : { text: linked(made.text, subject, input.pages), refs: [...new Set(made.refs)] };
}

// ── A person ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** How the subject stands to the person (or to somebody else), from the Relation row, else from the notes. */
function personRelation(input: LeadInput, at: string, person: string): Found | undefined {
  const row = rowOf(input, "subject_connection");
  if (row !== undefined) {
    const value = plain(row.value);
    const own = value.match(new RegExp(`^(?:${escaped(person)}['’]s\\s+)?(${RELATIONS})$`, "iu"))?.[1];
    if (own !== undefined) {
      return { words: `${person}'s ${relationWord(own)}`, refs: row.refs };
    }
    if (/^\p{Lu}[\p{L}'’-]*['’]s\s+\p{L}+$/u.test(value)) {
      return { words: value, refs: row.refs };
    }
  }
  const toPerson =
    inNotes(input.notes, new RegExp(`(?<![\\p{L}])(?:your|my)\\s+(${RELATIONS})\\s+${at}(?![\\p{L}])`, "iu")) ??
    inNotes(input.notes, new RegExp(`(?<![\\p{L}])${at}\\s+is\\s+(?:your|my)\\s+(${RELATIONS})(?![\\p{L}])`, "iu"));
  if (toPerson?.match[1] !== undefined) {
    return { words: `${person}'s ${relationWord(toPerson.match[1])}`, refs: [toPerson.ref] };
  }
  const toOther = inNotes(input.notes, new RegExp(`(?<![\\p{L}])${at}\\s+is\\s+(${NAME})['’]s\\s+(${RELATIONS})(?![\\p{L}])`, "u"));
  const other = toOther?.match[1];
  return toOther === undefined || other === undefined || whoIs(other, person) === person
    ? undefined
    : { words: `${other}'s ${relationWord(toOther.match[2] ?? "")}`, refs: [toOther.ref] };
}

/** Where the subject works, from the Works at row, else from a note. */
function personWork(input: LeadInput, at: string): Found | undefined {
  const row = rowOf(input, "workplace");
  if (row !== undefined) {
    return { words: plain(row.value), refs: row.refs };
  }
  const found = inNotes(input.notes, new RegExp(`(?<![\\p{L}])${at}\\s+works?\\s+(?:at|for)\\s+(${NAME})`, "u"));
  return found?.match[1] === undefined ? undefined : { words: found.match[1], refs: [found.ref] };
}

/** Who a note says the subject works with, and where: "You work at Lumen, with a colleague called Ana". */
function personWorksWith(
  input: LeadInput,
  at: string,
  person: string,
): { readonly who: string; readonly where: string | undefined; readonly ref: string } | undefined {
  const together =
    `(?<![\\p{L}])(You|I|${NAME})\\s+works?\\s+(?:(?:at|for)\\s+(${NAME})\\s*,?\\s+)?(?:along)?\\s*with\\s+` +
    `(?:an?\\s+\\p{L}+\\s+called\\s+|my\\s+\\p{L}+\\s+|your\\s+\\p{L}+\\s+)?${at}(?![\\p{L}])`;
  const found =
    inNotes(input.notes, new RegExp(together, "u")) ??
    inNotes(input.notes, new RegExp(`(?<![\\p{L}])${at}\\s+works?\\s+with\\s+(You|me|${NAME})(?![\\p{L}])`, "u"));
  return found?.match[1] === undefined ? undefined : { who: whoIs(found.match[1], person), where: found.match[2], ref: found.ref };
}

/** A person other than the account owner: their relation to the owner, where they work, who they work with. */
function ofPerson(input: LeadInput, subject: string, person: string): Said | undefined {
  const name = escaped(subject);
  const first = subject.includes(" ") ? escaped(subject.split(/\s+/u)[0] ?? subject) : name;
  const at = `(?:${name}|${first})`;
  const relation = personRelation(input, at, person);
  const work = personWork(input, at);
  const role = rowOf(input, "role");
  if (relation !== undefined) {
    const tail = work === undefined ? "" : ` and works at ${work.words}`;
    return { text: `${subject} is ${relation.words}${tail}.`, refs: [...relation.refs, ...(work?.refs ?? [])] };
  }
  const together = personWorksWith(input, at, person);
  if (together !== undefined && together.who !== subject) {
    const inside = work?.words ?? together.where;
    return { text: `${subject} works with ${together.who}${inside === undefined ? "" : ` at ${inside}`}.`, refs: [together.ref, ...(work?.refs ?? [])] };
  }
  return ofWork(subject, work, role);
}

/** A person known by where they work or what they do, when nothing else is said of them. */
function ofWork(subject: string, work: Found | undefined, role: LeadRow | undefined): Said | undefined {
  const job = role === undefined ? undefined : withArticle(lowered(plain(role.value)));
  if (work !== undefined) {
    return { text: `${subject} ${job === undefined ? `works at ${work.words}` : `is ${job} at ${work.words}`}.`, refs: [...work.refs, ...(role?.refs ?? [])] };
  }
  return role === undefined ? undefined : { text: `${subject} is ${job}.`, refs: [...role.refs] };
}

// ── A company, a place or anything else of the person's life ────────────────────────────────────────────────────────────────────────────

/** What it is: a note's own definition ("Hollowmere Laboratories is a game startup founded in 2018"), else the Type row. */
function thingNoun(input: LeadInput, name: string): (Found & { readonly defined: boolean }) | undefined {
  const definition = inNotes(input.notes, new RegExp(`(?<![\\p{L}])${name}\\s+(?:is|was)\\s+((?:an?|the)\\s+[^.;!?]{3,100}?)(?=\\s*[.;!?]|\\s*$)`, "u"));
  const words = (definition?.match[1] ?? "").trim();
  if (definition !== undefined && !/\b(?:you|your|i|my|me)\b/iu.test(words) && !/^the (?:person|first)\b/iu.test(words)) {
    return { words, refs: [definition.ref], defined: true };
  }
  const type = rowOf(input, "type");
  return type === undefined ? undefined : { words: withArticle(lowered(plain(type.value))), refs: type.refs, defined: false };
}

/** Where it is, from the Based in / In row, unless the definition already says so. */
function thingPlace(input: LeadInput, noun: Found | undefined): Found | undefined {
  const row = rowOf(input, "location") ?? rowOf(input, "based_in");
  if (row === undefined) {
    return undefined;
  }
  const where = plain(row.value);
  return new RegExp(`\\bin\\s+${escaped(where)}\\b`, "iu").test(noun?.words ?? "") ? undefined : { words: ` in ${where}`, refs: row.refs };
}

function ownedBy(who: string, word: string): { readonly words: string; readonly owns: boolean } {
  return WORKS_WHERE.test(word) ? { words: `where ${who} works`, owns: false } : { words: `which is ${who}'s ${word}`, owns: true };
}

/** How the person stands to it: where somebody works, or whose company it is. The clause, and whether it says whose it is. */
function thingStanding(input: LeadInput, name: string, person: string): (Found & { readonly owns: boolean }) | undefined {
  const works =
    inNotes(input.notes, new RegExp(`(?<![\\p{L}])(You|I|${NAME})\\s+works?\\s+(?:(?:at|for)\\s+)?(?:[^.;!?]*?\\s+in\\s+)?${name}(?![\\p{L}])`, "u")) ??
    inNotes(input.notes, new RegExp(`(?<![\\p{L}])(You|I|${NAME})\\s+works?\\s+(?:at|for)\\s+[^.;!?]*?\\b${name}(?![\\p{L}])`, "u"));
  if (works?.match[1] !== undefined) {
    return { words: `where ${whoIs(works.match[1], person)} works`, refs: [works.ref], owns: false };
  }
  const own = inNotes(
    input.notes,
    new RegExp(`(?:(?:your|my)\\s+(${WORKPLACES})\\s+is\\s+${name}|${name}\\s+is\\s+(?:your|my)\\s+(${WORKPLACES}))(?![\\p{L}])`, "iu"),
  );
  if (own !== undefined) {
    return { ...ownedBy(person, (own.match[1] ?? own.match[2] ?? "").toLowerCase()), refs: [own.ref] };
  }
  const row = rowOf(input, "subject_connection");
  if (row === undefined) {
    return undefined;
  }
  const value = plain(row.value);
  const [, owner, workplace] = value.match(new RegExp(`^(?:(${NAME})['’]s\\s+)?(${WORKPLACES})$`, "iu")) ?? [];
  if (workplace !== undefined) {
    return { ...ownedBy(owner === undefined ? person : whoIs(owner, person), workplace.toLowerCase()), refs: row.refs };
  }
  if (/^\p{Lu}[\p{L}'’-]*['’]s\s+\p{L}+$/u.test(value) || /^\p{L}+$/u.test(value)) {
    return { words: `that is ${/['’]s\s/u.test(value) ? value : `${person}'s ${lowered(value)}`}`, refs: row.refs, owns: false };
  }
  return undefined;
}

/** A company, a place or anything else of the person's life: what it is, where, and how the person stands to it. */
function ofThing(input: LeadInput, subject: string, kind: string, person: string): Said | undefined {
  const name = escaped(subject);
  const noun = thingNoun(input, name);
  const place = thingPlace(input, noun);
  const standing = thingStanding(input, name, person);
  const refs = [...(noun?.refs ?? []), ...(place?.refs ?? []), ...(standing?.refs ?? [])];
  if (noun === undefined && standing === undefined && place === undefined) {
    return undefined;
  }
  if (noun === undefined && standing?.owns === true) {
    // nothing says what it is but whose it is: that is what it is ("Hollowmere is Hana's company")
    return { text: `${subject} is ${standing.words.replace(/^which is /u, "")}${place?.words ?? ""}.`, refs };
  }
  const kindNoun = KIND_NOUN[kind];
  const words = noun?.words ?? (kindNoun === undefined ? undefined : withArticle(kindNoun));
  if (words === undefined) {
    return undefined;
  }
  const clause = standing === undefined ? "" : `${noun?.defined === true ? "," : ""} ${standing.words}`;
  return { text: `${subject} is ${words}${place?.words ?? ""}${clause}.`, refs };
}

// ── A relation to somebody else ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The sentence a note gives of how a person stands to somebody other than the account's owner ("Tom is Jamie's partner."), with that other's name:
 * a page of Tom says it wherever the page of Jamie does, whatever else the writer led with.
 */
export function relationToOther(input: LeadInput): (Said & { readonly other: string }) | undefined {
  const subject = input.name.trim();
  const person = input.person ?? "the person";
  if (input.kind !== "person" || subject.length < SHORTEST_NAME) {
    return undefined;
  }
  const name = escaped(subject);
  const first = subject.includes(" ") ? escaped(subject.split(/\s+/u)[0] ?? subject) : name;
  const found = inNotes(input.notes, new RegExp(`(?<![\\p{L}])(?:${name}|${first})\\s+is\\s+(${NAME})['’]s\\s+(${RELATIONS})(?![\\p{L}])`, "u"));
  const other = found?.match[1];
  if (found === undefined || other === undefined || whoIs(other, person) === person || other.toLowerCase() === subject.toLowerCase()) {
    return undefined;
  }
  return { text: linked(`${subject} is ${other}'s ${relationWord(found.match[2] ?? "")}.`, subject, input.pages), refs: [found.ref], other };
}

/** The one a note names as the subject's relation ("Tom is Jamie's partner", "Jamie's partner is Tom", "Tom is the partner of Jamie", "Tom, Jamie's partner", "Jamie (your sister) has a partner named Tom"), with the relation. */
function otherOf(input: LeadInput): { readonly other: string; readonly relation: string; readonly ref: string } | undefined {
  const subject = input.name.trim();
  const person = input.person ?? "the person";
  if (input.kind !== "person" || subject.length < SHORTEST_NAME) {
    return undefined;
  }
  const name = escaped(subject);
  const first = subject.includes(" ") ? escaped(subject.split(/\s+/u)[0] ?? subject) : name;
  const owner = `(?:${name}|${first})`;
  const forms: readonly [RegExp, number, number][] = [
    [new RegExp(`(?<![\\p{L}])(${NAME})\\s+is\\s+${owner}['’]s\\s+(${RELATIONS})(?![\\p{L}])`, "u"), 1, 2],
    [new RegExp(`(?<![\\p{L}])${owner}['’]s\\s+(${RELATIONS})\\s+is\\s+(${NAME})`, "u"), 2, 1],
    [new RegExp(`(?<![\\p{L}])(${NAME})\\s+is\\s+(?:the|a)\\s+(${RELATIONS})\\s+of\\s+${owner}(?![\\p{L}])`, "u"), 1, 2],
    [new RegExp(`(?<![\\p{L}])(${NAME})\\s*[,(]\\s*${owner}['’]s\\s+(${RELATIONS})(?![\\p{L}])`, "u"), 1, 2],
    [new RegExp(`(?<![\\p{L}])${owner}(?:\\s*\\([^)]*\\))?\\s+has\\s+an?\\s+(${RELATIONS})(?:\\s+(?:named|called))?\\s+(${NAME})`, "u"), 2, 1],
  ];
  for (const [pattern, who, relation] of forms) {
    const found = inNotes(input.notes, pattern);
    const other = found?.match[who];
    if (found !== undefined && other !== undefined && whoIs(other, person) !== person && other.toLowerCase() !== subject.toLowerCase()) {
      return { other, relation: relationWord(found.match[relation] ?? ""), ref: found.ref };
    }
  }
  return undefined;
}

/**
 * The sentence a note gives of somebody else's relation to the subject ("Tom is Jamie's partner." on the page of Jamie): "Jamie's partner is Tom.",
 * with that other's name. The page of the one says it wherever the page of the other does.
 */
export function relationOfOther(input: LeadInput): (Said & { readonly other: string }) | undefined {
  const found = otherOf(input);
  if (found === undefined) {
    return undefined;
  }
  return { text: linked(`${input.name.trim()}'s ${found.relation} is ${found.other}.`, "", input.pages), refs: [found.ref], other: found.other };
}

const PARTNERS = new Set(["partner", "wife", "husband", "spouse", "girlfriend", "boyfriend", "fiancé", "fiancée", "fiance", "fiancee"]);

/**
 * The fact row a note gives of a subject's partner ("Jamie's partner is Tom" gives `[fact partner]: Tom [^n25]` on the page of Jamie): the row is the
 * notes', not left to the writer, who says it in a sentence or a row as the draw falls. Undefined where no note gives the subject a partner.
 */
export function partnerRowOfOther(input: LeadInput): string | undefined {
  const found = otherOf(input);
  if (found === undefined || !PARTNERS.has(found.relation)) {
    return undefined;
  }
  const subject = input.name.trim();
  const page = input.pages.find(
    (each) => each.name.trim().toLowerCase() === found.other.toLowerCase() && !/[|[\]]/u.test(each.name) && !each.address.startsWith("person/you"),
  );
  const value = page === undefined ? found.other : `[[${page.address}|${page.name.trim()}]]`;
  return subject === "" ? undefined : `[fact ${found.relation}]: ${value} [^${found.ref}]`;
}
