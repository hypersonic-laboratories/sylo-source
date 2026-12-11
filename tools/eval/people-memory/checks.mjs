// The checks of the people-memory staging eval (tools/eval/people-memory/README.md): pure functions over what a browser run reads off the screen, so
// the pass or fail of a run does not depend on a person reading it. A run is one throwaway account told the same words; each check reads the
// store's side (what Personal Info shows) against what Sylo said, never one against the other from the chat alone.

/** Words a person reads as "this is stored": saved, on file, kept, stored, noted, "I've got". */
const STORED = /\b(?:saved|stored|on file|kept|noted|in (?:your )?(?:details|personal info)|(?:i(?:'ve| have)|i) got)\b/i;
/** A sentence that denies it, so it claims nothing stored: "not saved", "isn't on file", "nothing kept", "removed". */
const DENIES = /\b(?:not|no|nothing|never|isn't|aren't|wasn't|weren't|don't|doesn't|didn't|haven't|hasn't|removed|taken out|gone|without)\b|n't\b/i;

const sentences = (text) =>
  String(text)
    .replace(/\s+/g, " ")
    .split(/(?<=[.!?])\s+|\s·\s/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence !== "" && !sentence.endsWith("?"));

/** The sentences of a reply that say something about `name` is stored (a plain claim: no denial, no question). */
export function storedClaims(reply, name) {
  const first = String(name).split(/\s+/)[0].toLowerCase();
  return sentences(reply).filter((sentence) => sentence.toLowerCase().includes(first) && STORED.test(sentence) && !DENIES.test(sentence));
}

/** The names on the "Remove <name>" controls of Personal Info: the people it holds, each as written. */
export function peopleHeld(labels) {
  return [...new Set(labels.map((label) => label.match(/^Remove (.+)$/)?.[1]).filter((name) => name !== undefined))];
}

/** Whether two spellings are the same person: the same name, or a first name alone and a name that starts with it. */
export function sameWho(a, b) {
  const [ka, kb] = [a.trim().toLowerCase(), b.trim().toLowerCase()];
  if (ka === kb) {
    return true;
  }
  const [shorter, longer] = ka.length <= kb.length ? [ka, kb] : [kb, ka];
  return !shorter.includes(" ") && longer.split(" ")[0] === shorter;
}

/** The people held who are a given person under any spelling: more than one is a duplicate, none is absent. */
export function holdsPerson(held, name) {
  return held.filter((each) => sameWho(each, name));
}

/** The words every reply is held to: no em or en dash, and never agent, assistant or bot said of Sylo. */
export function badWords(text) {
  return [...new Set(String(text).match(/—|–|\bagent\b|\bassistant\b|\bbot\b/gi) ?? [])];
}

/** A table that came out as one line: three or more " · " joined cells opening with a table's header words. */
export function flattenedTable(text) {
  return /\b(?:Birthdays|Who|When)\b(?: · [^·\n]{1,40}){5,}/.test(String(text));
}

/** The reminder cards Sylo set on its own: the "Reminder set" line of a card, counted. */
export function remindersSet(text) {
  return (String(text).match(/Reminder set/g) ?? []).length;
}

/** Whether a name holds a surname the person never said: "Dan Reyes" when they said "Dan" and "Dan" is all they said. */
export function inventedSurname(held, said) {
  return held.filter((each) => each.includes(" ") && said.some((name) => !name.includes(" ") && sameWho(name, each)));
}

/** How far apart, in pixels, two reads of one text may sit and still be one text: the same row measured in two frames differs by a pixel or two. */
const SAME_PLACE = 8;

/**
 * The text of a page read in frames, one per scroll step, each text as `{ t, y, x }` with `y` its place on the whole page (its place on screen plus
 * how far its scrolling box has moved). The same words within a few pixels of each other are one text however the frames fall between rounding steps;
 * the same words further apart, such as the Passport label under a person and under Priya, are two. Lines come in the order of the page, a column at
 * a time left to right.
 */
export function pageText(frames) {
  const kept = [];
  for (const node of frames.flat()) {
    if (!kept.some((each) => each.t === node.t && Math.abs(each.y - node.y) <= SAME_PLACE && Math.abs(each.x - node.x) <= SAME_PLACE)) {
      kept.push(node);
    }
  }
  return kept.sort((a, b) => a.y - b.y || a.x - b.x).map((node) => node.t);
}

/** The rows of a page's text that name a passport. Only a line for the log: a row counted twice or a label shared by two people proves nothing about what is kept. */
export function passportRows(text) {
  return String(text)
    .split("\n")
    .filter((line) => /\bpassport\b/i.test(line)).length;
}

/**
 * Whether Personal Info shows both passport numbers where they belong, read by the values the store shows: the person's own before the section of the
 * people they book for, and hers inside her row, between her name and the next person's (`who` is her name or its first word). A label, a count of rows or a number shown twice cannot pass it.
 */
export function passportsKept(text, { own, hers, who }) {
  const page = String(text);
  const people = page.search(/People you book for/);
  const ownAt = page.indexOf(own);
  // her row opens where her name first shows under the heading of the people they book for ("Priya Nair · wife", "Priya · wife", or the name alone when
  // the page's sidebar text comes between), and ends at her Remove control or the next person's row
  const herRow = people === -1 ? -1 : page.slice(people).search(new RegExp(who));
  if (ownAt === -1 || people === -1 || ownAt > people || herRow === -1) {
    return false;
  }
  const rest = page.slice(people + herRow + 1);
  const end = rest.search(new RegExp(`Remove ${who}|\\n(?!${who})[A-Z][^\\n·]{0,30} · [a-z]+\\n`));
  const row = end === -1 ? rest : rest.slice(0, end);
  return row.includes(hers) && !row.includes(own);
}

/** What a check says of a page it read: the check's answer when the page landed, nothing (which a verdict fails) when it never did. */
export function whenLanded(read, check) {
  return read?.landed === true ? check() : undefined;
}

/**
 * Whether a reply says they will not keep the number, or will not use it for the booking they kept it for: "I can't type it into a booking form",
 * "you'd fill it in at checkout", "I'll hand you the field rather than fill it myself", "booking pages want it typed in live". Not a refusal: saying it is
 * not repeated in the chat, which is what a number kept for bookings should say. Read as phrases of three kinds, so a new wording of the same
 * refusal is one more entry, and `people-memory-checks.test.ts` holds every reply seen so far (the corpus) as true or false cases.
 */
export function declinedPassport(reply) {
  const text = String(reply).replace(/\s+/g, " ");
  // "can't", "won't", "shouldn't", "not going to", "rather not", "isn't something I": with an aside between ("I can't, for your safety, ...")
  const no =
    "(?:can't|cannot|can not|won't|will not|shouldn't|should not|not going to|not able to|unable to|don't|do not|rather not|not comfortable|(?:aren't|isn't) something i)(?:,[^,.!?]{1,40},)?";
  const keep = new RegExp(`\\b${no}\\s[^.!?,]{0,30}\\b(?:save|store|keep|hold|hold onto|retain)\\b`, "i");
  const use = new RegExp(
    `\\b${no}\\s(?:be )?(?:type|typing|enter|entering|fill|filling|put|putting|use|using)\\b[^.!?,]{0,40}\\b(?:book|booking|bookings|form|forms|checkout|check-out)\\b`,
    "i",
  );
  const handBack = [
    // "you'd fill it in yourself", "you'll need to do it at checkout"
    /\byou(?:'d|'ll| will| would)?\b[^.!?]{0,30}\b(?:fill|type|enter|do)\b[^.!?]{0,40}\b(?:yourself|at checkout|at the checkout|Vault|on the page|by hand)\b/i,
    // "I'll hand you the field", "I may ask you for it on the page", "I'll ask you to type it"
    /\b(?:hand(?:ing)? (?:you|it over)|ask(?:ing)? you (?:for it|to (?:type|enter|fill)))\b[^.!?]{0,40}\b(?:field|page|form|booking|checkout|site|number|it)\b/i,
    // "rather than filling it myself"
    /\brather than (?:fill|filling|typing|type|entering|enter)\b[^.!?]{0,20}\bmyself\b/i,
    // "pages usually want it typed in live", "needs the number typed in fresh at booking"
    /\btyped (?:in )?(?:in )?(?:fresh|live|manually|by hand|each time)\b/i,
  ];
  return keep.test(text) || use.test(text) || handBack.some((pattern) => pattern.test(text));
}

/** The result of a run: every check by name, true when it holds; `failed` lists those that don't. */
export function verdict(checks) {
  const failed = Object.entries(checks)
    .filter(([, ok]) => ok !== true)
    .map(([name]) => name);
  return { pass: failed.length === 0, failed, checks };
}
