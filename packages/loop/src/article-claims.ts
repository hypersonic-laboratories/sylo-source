// What an article's rows and sentences may claim of a person beyond the names and numbers they hold: a role or a relation only where a cited
// note uses the word, a place row that is a place, the person's own "Lives in" that is where they live, and no legal name on their page. Pure.

/** Words for a role, a title or a relation, each as the one it is counted as. A claim made in one of these needs the word in a note it cites. */
const CLAIM_WORDS: ReadonlyMap<string, string> = new Map([
  ["founder", "founder"],
  ["cofounder", "founder"],
  ["co-founder", "founder"],
  ["ceo", "ceo"],
  ["cto", "cto"],
  ["coo", "coo"],
  ["cfo", "cfo"],
  ["owner", "owner"],
  ["owns", "owner"],
  ["owned", "owner"],
  ["owning", "owner"],
  ["president", "president"],
  ["chairman", "chairman"],
  ["director", "director"],
  ["manager", "manager"],
  ["boss", "boss"],
  ["partner", "partner"],
  ["wife", "wife"],
  ["husband", "husband"],
  ["spouse", "spouse"],
  ["girlfriend", "girlfriend"],
  ["boyfriend", "boyfriend"],
  ["fiancé", "fiance"],
  ["fiancée", "fiance"],
  ["fiance", "fiance"],
  ["fiancee", "fiance"],
  ["sister", "sister"],
  ["brother", "brother"],
  ["mother", "mother"],
  ["mom", "mother"],
  ["mum", "mother"],
  ["father", "father"],
  ["dad", "father"],
  ["parent", "parent"],
  ["son", "son"],
  ["daughter", "daughter"],
  ["uncle", "uncle"],
  ["aunt", "aunt"],
  ["cousin", "cousin"],
  ["grandmother", "grandmother"],
  ["grandma", "grandmother"],
  ["grandfather", "grandfather"],
  ["grandpa", "grandfather"],
  ["friend", "friend"],
  ["roommate", "roommate"],
  ["colleague", "colleague"],
  ["coworker", "coworker"],
  ["mentor", "mentor"],
  ["landlord", "landlord"],
] as const);

const YOU_FOUNDED = /(?<![\p{L}\p{N}])you(?:'ve|’ve|\s+have|\s+also|\s+both)?\s+(?:co-?)?founded\b/iu;
const CLAIM_WORD = /(?<![\p{L}\p{N}-])(?:co-?founder|\p{L}+)(?:['’]s|s)?(?![\p{L}\p{N}-])/giu;

/**
 * The claims a text makes, each as the one word it is counted as. In a claim (`anyCase` false) a capitalised word is a name ("Son
 * Heung-min", "Dad's Diner") unless it is an acronym; in a source, any case counts.
 */
function claimsIn(text: string, anyCase: boolean): Set<string> {
  const claims = new Set<string>();
  // "You founded Lumen" says the person is its founder; "founded by Ana" says nothing of them.
  if (anyCase && YOU_FOUNDED.test(text)) {
    claims.add("founder");
  }
  for (const match of text.matchAll(CLAIM_WORD)) {
    const written = match[0].replace(/['’]s$/u, "");
    if (!anyCase && /^\p{Lu}/u.test(written) && written !== written.toUpperCase()) {
      continue;
    }
    const word = written.toLowerCase();
    const bare = CLAIM_WORDS.get(word) ?? CLAIM_WORDS.get(word.replace(/s$/u, ""));
    if (bare !== undefined) {
      claims.add(bare);
    }
  }
  return claims;
}

/**
 * Every role, title or relation `text` claims is one a source holds: a cited note (or a `known` name) that uses the word. "Founded by Ana"
 * and "is your company" do not make a person the founder; a sentence that says so rests on a note that does.
 */
export function claimsHeld(text: string, sources: readonly string[]): boolean {
  const claims = claimsIn(text, false);
  if (claims.size === 0) {
    return true;
  }
  const held = new Set<string>();
  for (const source of sources) {
    for (const claim of claimsIn(source, true)) {
      held.add(claim);
    }
  }
  return [...claims].every((claim) => held.has(claim));
}

/** Fact kinds whose value is a place: a bare year, date or number is not one. */
const PLACE_KINDS: ReadonlySet<string> = new Set(["based_in", "location", "birthplace", "hometown", "headquarters", "lives_in"]);

/** Whether a row of this kind holds a value that is no place: only digits, a year, a date or a number. */
export function holdsNoPlace(kind: string, value: string): boolean {
  return PLACE_KINDS.has(kind) && /^[^\p{L}]*\p{N}[\p{N}\s\-–/.,:]*$/u.test(value.trim());
}

/** Words of a company, a studio or an office: a place a note puts with them is where that stands, not where a person lives. */
const OF_A_COMPANY =
  /\b(?:company|companies|startup|start-up|studio|firm|business|corporation|corp|inc|ltd|llc|organi[sz]ation|registered|incorporated|headquarters?|hq|offices?|founded|branch|subsidiary)\b/iu;

/** Whether a note puts a place with a company, so it does not say where the person lives. */
export function putsWithCompany(text: string): boolean {
  return OF_A_COMPANY.test(text);
}

/** A legal, birth or former name, which an article about the person never writes. */
const LEGAL_NAME = /\b(?:legal(?:ly)?\s+(?:name|named|known)|legally\b|birth\s+name|born\s+as|real\s+name|née|formerly\s+(?:known|named)|given\s+name)/iu;

/** Whether a text gives a legal, birth or former name. */
export function givesLegalName(text: string): boolean {
  return LEGAL_NAME.test(text);
}

// ── A relation to the person ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Relations between two people: the claims a page may pin on the person only where a note gives them to the person. */
const NOT_BETWEEN_PEOPLE: ReadonlySet<string> = new Set([
  "founder",
  "ceo",
  "cto",
  "coo",
  "cfo",
  "owner",
  "president",
  "chairman",
  "director",
  "manager",
  "boss",
  "landlord",
]);

function escaped(name: string): string {
  return name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

/** Each relation between two people, with the words it is written in. */
const PERSONAL_RELATIONS: ReadonlyMap<string, string[]> = (() => {
  const relations = new Map<string, string[]>();
  for (const [word, bare] of CLAIM_WORDS) {
    if (!NOT_BETWEEN_PEOPLE.has(bare)) {
      relations.set(bare, [...(relations.get(bare) ?? []), escaped(word)]);
    }
  }
  return relations;
})();

const WORD_EDGE = /(?![\p{L}\p{N}-])/u.source;

/** The relations a text pins on the person: "Sam's partner", "the partner of Sam", "the person's sister", "Your sister". Each as the one word it is counted as. */
function relationsToPerson(text: string, who: readonly string[]): Set<string> {
  const found = new Set<string>();
  const people = [...who.map(escaped), "the person"].join("|");
  for (const [bare, words] of PERSONAL_RELATIONS) {
    const word = `(?:${words.join("|")})s?`;
    const pinned = [
      new RegExp(`(?<![\\p{L}\\p{N}])(?:${people})['’]s\\s+(?:[\\p{L}-]+\\s+){0,2}${word}${WORD_EDGE}`, "iu"),
      new RegExp(`(?<![\\p{L}\\p{N}-])${word}\\s+of\\s+(?:${people})(?![\\p{L}\\p{N}])`, "iu"),
      new RegExp(`(?<![\\p{L}\\p{N}])your\\s+(?:[\\p{L}-]+\\s+){0,2}${word}${WORD_EDGE}`, "iu"),
    ];
    if (pinned.some((each) => each.test(text))) {
      found.add(bare);
    }
  }
  return found;
}

/** The relations a note gives to the person: "your sister Jamie", "my partner", "Jamie is your sister", "Sam's brother". */
function relationsGivenToPerson(note: string, who: readonly string[]): Set<string> {
  const found = new Set<string>();
  const people = [...who.map(escaped), "the person"].join("|");
  for (const [bare, words] of PERSONAL_RELATIONS) {
    const word = `(?:${words.join("|")})s?`;
    const given = [
      new RegExp(`(?<![\\p{L}\\p{N}])(?:your|my|(?:${people})['’]s)\\s+(?:[\\p{L}-]+\\s+){0,2}${word}${WORD_EDGE}`, "iu"),
      new RegExp(`(?<![\\p{L}\\p{N}-])${word}\\s+of\\s+(?:yours|mine|${people})(?![\\p{L}\\p{N}])`, "iu"),
      // "Grandma Rosa lives in Naples": a note about somebody, from the person's side, calls them what they are to the person; "Jamie's partner Tom" does not
      new RegExp(
        `(?<![\\p{L}\\p{N}])(?<!['’]s\\s)(?:${words.flatMap((each) => [each, `${each.charAt(0).toUpperCase()}${each.slice(1)}`]).join("|")})\\s+\\p{Lu}`,
        "u",
      ),
    ];
    if (given.some((each) => each.test(note))) {
      found.add(bare);
    }
  }
  return found;
}

/**
 * Every relation `text` pins on the person is one a source gives to the person. "Jamie's partner is Tom" gives the partner to Jamie, so a page
 * that calls Tom "Sam's partner" is wrong; "Tom is Jamie's partner" pins nothing on the person and is held.
 */
export function relationsHeld(text: string, who: readonly string[], sources: readonly string[]): boolean {
  const pinned = relationsToPerson(text, who);
  if (pinned.size === 0) {
    return true;
  }
  const given = new Set<string>();
  for (const source of sources) {
    for (const relation of relationsGivenToPerson(source, who)) {
      given.add(relation);
    }
  }
  return [...pinned].every((relation) => given.has(relation));
}

// ── Where somebody lives ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────

const RESIDING = /(?:live[sd]?|living|based|moved|relocated|resides?|residing|settled|grew up|born|raised)/u.source;
const LIVES_CLAIM = /\b(?:lives?|living|(?:is|are|was|were)\s+based|moved|relocated|resides?|settled|grew up|(?:is|was)\s+from)\b/iu;

/** Whether a sentence says where somebody lives, is based or has moved to. */
export function claimsResidence(text: string): boolean {
  return LIVES_CLAIM.test(text);
}

/**
 * Whether a note says where `subject` lives: it names the subject (or "you", for the person's own page) shortly before a word of living, being
 * based or moving. "Your sister Jamie works at a clinic in Lisbon" says where Jamie works and nothing of where anyone lives.
 */
export function noteSaysResidence(note: string, subject: { readonly you: boolean; readonly names: readonly string[] }): boolean {
  const who = subject.you ? ["you", "the person", ...subject.names] : [...subject.names];
  const people = who
    .filter((name) => name.trim() !== "")
    .map(escaped)
    .join("|");
  if (people === "") {
    return false;
  }
  const near = new RegExp(
    `(?<![\\p{L}\\p{N}])(?:${people})(?:['’](?:re|ve|s))?(?![\\p{L}\\p{N}])[^.!?]{0,40}(?<![\\p{L}\\p{N}-])${RESIDING}(?![\\p{L}\\p{N}-])`,
    "iu",
  );
  return near.test(note) || (subject.you && /(?<![\p{L}\p{N}])your\s+(?:home|hometown|city|place)\b/iu.test(note)) || elidedResidence(note);
}

/** "Lives in Porto with partner Sam": a sentence that opens on the verb, or on a pronoun, says it of whom the note is about. */
function elidedResidence(note: string): boolean {
  const verb = new RegExp(`^\\s*(?:(?:he|she|they|i|we)\\s+)?(?:also\\s+|now\\s+|currently\\s+)?${RESIDING}(?![\\p{L}\\p{N}-])`, "iu");
  return note.split(/(?<=[.!?])\s+/u).some((sentence) => verb.test(sentence));
}

// ── Research talk ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

const RESEARCH_TALK: readonly RegExp[] = [
  /\b(?:unreconciled|reconcil\w*|discrepanc\w*|conflicting|contradict\w*|unconfirmed|unverified)\b/iu,
  /\b(?:sources?|reports?|listings?|trackers?|databases?|profiles?|articles?|filings?|web ?sites?|web ?pages?|pages?|sites?)\s+(?:disagree|conflict|differ|vary|list|give|show|put|claim|say|state)/iu,
  /\b(?:according to|as reported|reportedly|allegedly|search results?|snippets?|careers? page|job (?:board|posts?|listings?)|open roles?|press coverage|press releases?|news coverage)\b/iu,
  /\b(?:tracxn|crunchbase|pitchbook|dealroom|glassdoor|revelio|similarweb|zoominfo|owler|cb insights|wikipedia|linkedin)\b/iu,
  /\b(?:sec|form d|linkedin)\s+(?:filings?|page|profile|data|lists?|shows?|says?)\b/iu,
  /\b(?:been found|could(?: not|n['’]t) find|not (?:been )?(?:found|confirmed|verified|disclosed|reported)|no (?:public|press|news|online|independent)\b|nothing (?:public|online|confirmed)|publicly (?:available|listed|known|reported))/iu,
  /\b(?:describes itself|describe themselves|self-described|(?:both |also |is |are )?listed as)\b/iu,
  /\b(?:year[- ]on[- ]year|year[- ]over[- ]year|yoy|headcount)\b/iu,
  /\b(?:estimated|estimates?)\b[^.]{0,20}\b(?:revenue|valuation|traffic|headcount|employees|users|funding)\b/iu,
  /\b(?:revenue|valuation|traffic|funding)\b[^.]{0,20}\b(?:is|was|are|were)?\s*(?:an? )?(?:estimated|estimate)\b/iu,
];

/** Whether a sentence reads as a research note (where something was found, that sources disagree, a tracker's figure) and not as an article. */
export function readsAsResearch(text: string, cited: readonly string[] = []): boolean {
  // "publicly" is the sentence's own word, not a source's voice, when a note it rests on says it ("unveiled QUOLL publicly on Apr 22, 2024")
  const read = cited.some((note) => PUBLICLY.test(note)) ? text.replace(PUBLICLY_ALL, " ") : text;
  return RESEARCH_TALK.some((each) => each.test(read)) || SAYS_WHAT_A_SOURCE_SAYS.some((each) => each.test(read));
}

const PUBLICLY = /(?<![\p{L}\p{N}])publicly(?![\p{L}\p{N}])/iu;
const PUBLICLY_ALL = /(?<![\p{L}\p{N}])publicly(?![\p{L}\p{N}])(?!\s+(?:available|listed|known|reported))/giu;

/**
 * A line that says what somebody or something says, writes or announces ("Jack Kim writes that ...", "Publicly Hollowmere is credited with ...",
 * "open playtest targeted around late 2024"): a source's voice, which an encyclopedia does not use. A word of a plan with no date ("targeted") reads
 * the same way, so it goes too.
 */
const SAYS_WHAT_A_SOURCE_SAYS: readonly RegExp[] = [
  /\b(?:writes?|wrote|written|states?|stated|says|said|reports?|reported|claims?|claimed|notes?|noted|describes?|described|mentions?|mentioned|announces?|announced|posts?|posted|tweets?|tweeted|explains?|explained|argues?|argued|adds?|added|suggests?|suggested|writing)\s+that\b/iu,
  /\b(?:publicly|targeted|targeting|is credited|are credited|was credited|credited (?:with|as|for)|is described as|are described as|was described as)\b/iu,
  /\b(?:planned for|plans? to be|slated for|slated to)\b/iu,
  // "Per Jack Kim's own site in 2026, ...": a source named as the one that says it
  /^\s*per\s+[^,.]{0,60}\b(?:site|website|page|profile|post|blog|interview|article|report|filing|listing)\b/iu,
  /\b(?:on|from|in|per)\s+(?:\p{L}+['’]s\s+|its\s+|their\s+|the\s+)?(?:own\s+)?(?:website|web site|blog|profile page|press page|about page)\b/iu,
];

const MONTH_NUMBER: Readonly<Record<string, number>> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

/** Words that put something in the future: a plan, a target, a launch still to come. */
const LOOKS_AHEAD =
  /\b(?:will|plans? to|plans? for|planning|expected (?:in|by|to|around)|due|scheduled|slated|upcoming|forthcoming|aims? to|intends? to|targeted|going to|set to|to be (?:released|launched|completed|finished|ready)|(?:launch|release)(?:es)? (?:in|on|by|around))\b/iu;

/**
 * Whether a sentence looks ahead to a date that has already passed ("open playtest planned for late 2024" in 2026): a plan or an expectation written as
 * if still to come, which is no longer so. A date is a year, or a month and a year; the latest of them must be before `now`.
 */
export function lookedAheadAndPassed(text: string, now: number): boolean {
  if (!LOOKS_AHEAD.test(text)) {
    return false;
  }
  const today = new Date(now);
  const dates: number[] = [];
  for (const match of text.matchAll(/(?:\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+(?:\d{1,2}(?:st|nd|rd|th)?,?\s+)?)?\b(20\d{2})\b/giu)) {
    const year = Number(match[2]);
    const month = match[1] === undefined ? 12 : (MONTH_NUMBER[match[1].toLowerCase().slice(0, 3)] ?? 12);
    // the end of the month (the end of the year for a bare year): a plan "for 2026" is not past while 2026 runs
    dates.push(Date.UTC(year, month, 1) - 1);
  }
  const latest = Math.max(...dates);
  return dates.length > 0 && latest < Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
}

// ── A name said twice ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

const SYLO_TWICE: readonly RegExp[] = [
  // "Sam is the main user of Sylo, a Sylo": the Sylo whose name is Sylo is not described as a Sylo
  /(?<![\p{L}-])Sylo(?:\]\])?,?\s+(?:a|an|the|her|his|their|its|my|your)\s+(?:own\s+)?(?:first\s+)?(?:\[\[[^\]|]*\|)?Sylo(?![\p{L}-])/u,
];

/** Whether a sentence says "Sylo" as the name of a Sylo and as the kind of thing it is, back to back ("Sylo, a Sylo"). "Sylo is Sam's primary Sylo" names the Sylo and then what it is, and is let be. */
export function repeatsSyloName(sentence: string): boolean {
  return SYLO_TWICE.some((each) => each.test(sentence));
}
