// A sign-in task never names the person's account in anything that leaves it (the sign-in re-spec, section D): the step labels, the page words a step
// keeps, its reply, the lists `sylo task finish` keeps and its questions say "your account" where the page showed their email, their number or their
// name. One pure function, applied by `Runs` where a task's words leave the run, for a run that opened a sign-in request only; the values come from the
// host, which reads them from what the person keeps (Personal Info, their connected mailboxes), and none is ever logged. A sign-in task also says every
// other email address "your account" (`addresses`), unless the person wrote it themselves in this run: a site's login can be an address they keep nowhere.

/** What stands in for each identifier. */
export const YOUR_ACCOUNT = "your account";

/** The fewest characters of an email's local part to be looked for on its own: shorter ones would match by chance. */
const MIN_LOCAL = 4;
/** The fewest digits of a phone number to be looked for: shorter ones would match by chance. */
const MIN_DIGITS = 7;
/** The fewest letters of a word of a name to be looked for on its own: shorter ones ("Jo", "Al") would match by chance. */
const MIN_NAME_PART = 3;
/** The most digits a national number has; the digits after it, at the front, are a country code. */
const NATIONAL_DIGITS = 10;

/** A letter or digit of any script: the edge of a whole word. */
const WORD = String.raw`[\p{L}\p{N}]`;

function escaped(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`);
}

/** A name or a word as it stands in a line: its pieces apart by any white space, whatever the case. */
function phrase(value: string): string {
  return value.trim().split(/\s+/u).map(escaped).join(String.raw`\s+`);
}

/** `pattern` only as a whole word: no letter or digit right before or after it. */
function wholeWord(pattern: string): string {
  // a word inside an identifier (`jack_kim_x`, `@jack`, `a/jack`, `pat.q`) is no name: `_` joins words, and a handle, a path or a dotted word is one token
  return `(?<![\\p{L}\\p{N}_@/])(?<![\\p{L}\\p{N}]\\.)${pattern}(?![\\p{L}\\p{N}_])(?!\\.[\\p{L}\\p{N}])`;
}

/** A number's digits with any separators between them (spaces, dots, dashes, brackets), alone: no digit before or after, so a longer number is not one of it. */
function digitsPattern(digits: string): string {
  return String.raw`\(?(?<!\d)${[...digits].join(String.raw`[\s.()\-‐-―]*`)}(?!\d)`;
}

/** What finds one identifier: `whole` for the value as kept (an email in full and as a link writes it, with %40; a phone in either format; a name), `local` for an email's local part. */
interface Patterns {
  readonly whole: readonly string[];
  readonly local: readonly string[];
  /** A name's own words of 3 or more letters, each alone and with its first letter as kept: a name kept as "First Last" is also said as "First". */
  readonly parts: readonly string[];
  /** Whether it is a name (and not an email or a number): the words that stand for it may be dropped from a sentence that names the account. */
  readonly named: boolean;
  /** The name the person gave their Sylo, of one word (`personName`): the one id that is read as a word of the language where it is also one. */
  readonly soft?: string;
}

/** What comes before a name the person gave their Sylo (`personName`) in the ids, so that it is read apart from a name Personal Info keeps: it is no part of the name. */
const PERSON_NAME = "\uE003";

/**
 * The name the person gave their Sylo, as an id for `withoutAccount`. Main's guard never looked for it, so its matching is the one place that is relaxed: where it is
 * also a word a task says every day ("Will", "May", "Mark", "An"), it is the person only where it names them (`namesThem`). A name Personal Info keeps is matched as it
 * always was, wherever it is, whatever the case.
 */
export function personNameId(name: string): string {
  const plain = personalId(name).trim();
  return plain === "" ? "" : `${PERSON_NAME}${plain}`;
}

/**
 * A value Personal Info or a mailbox keeps, as an id: with the mark of the name given to Sylo taken out, so a value that begins with that character is never read as
 * that name (the mark is the only way an id is soft, and only `personNameId` puts it there).
 */
export function personalId(value: string): string {
  return value.replaceAll(PERSON_NAME, "");
}

function patternsOf(id: string): Patterns {
  const soft = id.startsWith(PERSON_NAME);
  const value = (soft ? id.slice(PERSON_NAME.length) : id).trim();
  const none: Patterns = { whole: [], local: [], parts: [], named: false };
  if (value === "") {
    return none;
  }
  const at = value.indexOf("@");
  if (at > 0 && at < value.length - 1 && !/\s/u.test(value)) {
    const local = value.slice(0, at);
    return { ...none, whole: [escaped(value), escaped(value.replace("@", "%40"))], local: [...local].length >= MIN_LOCAL ? [wholeWord(escaped(local))] : [] };
  }
  const digits = value.replace(/\D/gu, "");
  // a number: written with no letters beside its digits, so a name or an address is not read as one
  if (/^[+\d\s().\-‐-―]+$/u.test(value)) {
    if (digits.length < MIN_DIGITS) {
      return none;
    }
    const national = digits.length > NATIONAL_DIGITS ? digits.slice(-NATIONAL_DIGITS) : digits;
    // with or without its country code: "+1 415 555 0100" and "(415) 555-0100" are one number
    return { ...none, whole: [String.raw`\+?${digitsPattern(digits)}`, String.raw`(?:\+\d{1,3}[\s.()\-]*)?${digitsPattern(national)}`] };
  }
  // a one-word name the person gave their Sylo is read whole and alone: no word of it is looked for apart
  if (soft && !/\s/u.test(value)) {
    return { whole: [wholeWord(phrase(value))], local: [], parts: [], named: true, soft: value };
  }
  const parts = value.split(/[^\p{L}]+/u).filter((word) => [...word].length >= MIN_NAME_PART);
  return { whole: [wholeWord(phrase(value))], local: [], parts: [...new Set(parts)], named: true };
}

/**
 * An email address as a page writes it: a local part of letters (any script), digits, an apostrophe and `._%+-`, then `@` (or `%40` in a link), then a dotted
 * domain ending in letters. It starts after any character that cannot be part of a local part, so one inside Markdown emphasis (`**a@b.com**`), after an ellipsis or
 * a bullet is one; the tail of a masked address (`****an@gmail.com`) is too, which over-masks and is safe. A masked address with no letters before the `@`
 * (`j***@gmail.com`) is none and stays.
 */
const ADDRESS = /(?<![\p{L}\p{N}._%+'-])[\p{L}\p{N}._%+'-]+(?:@|%40)[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.\p{L}{2,}/giu;

/** An address in one form: lower case, `@` and not `%40`. */
function normalized(address: string): string {
  return address.replace(/%40/iu, "@").toLowerCase();
}

/** How `withoutAccount` is asked beyond the ids it is given. */
export interface AccountOptions {
  /** Every email address in the text is said as "your account", but those in `keep`. */
  readonly addresses?: boolean;
  /** The person's own words: an address written in them stays. Never a page, a result, a relay or the options of a card. */
  readonly keep?: readonly string[];
}

/**
 * `text` with each of the person's identifiers in it said as "your account". `ids` are the values as they are kept: emails (each also by its local part
 * of 4 or more characters, as a whole word), phone numbers (in any format), names (as a whole phrase, whatever the case, and each word of 3 or more letters
 * alone). An identifier inside an address is replaced too. The longest is looked for first, so the email goes whole and not by its local part. With
 * `addresses`, any other email address goes too, but one the person wrote in `keep`. Then the account a sentence names in a few closed shapes
 * ("signed in as X", "your username is X", "welcome back, X") loses that name, whoever it is. No ids and no `addresses`, or text with none in it, comes back
 * as it was.
 */
export function withoutAccount(text: string, ids: readonly string[], options: AccountOptions = {}): string {
  if (text === "" || (ids.length === 0 && options.addresses !== true)) {
    return text;
  }
  // the marks this module puts in a text while it reads it never come in with the text: a forged or unclosed one would be read as the module's own
  const clean = text.replace(MARKS, "");
  // an address goes first, whole: the ids are looked for after, so a name or a local part never splits one and leaves a piece of it
  const kept = new Set((options.keep ?? []).flatMap((words) => words.match(ADDRESS) ?? []).map(normalized));
  const named = options.addresses === true ? clean.replace(ADDRESS, (address) => (kept.has(normalized(address)) ? address : YOUR_ACCOUNT)) : clean;
  return unnamed(withoutIds(named, ids), handlesOf(options.keep ?? []));
}

/** A login or handle the person wrote (`jk_42`, `pat.q`, `kim2`): a token with `_`, a digit or an inner `.`, which a sentence about the account never takes from them. */
function handlesOf(words: readonly string[]): ReadonlySet<string> {
  const tokens = words.flatMap((each) => each.match(/[\p{L}\p{N}_][\p{L}\p{N}_.-]*[\p{L}\p{N}_]/gu) ?? []);
  return new Set(tokens.filter((token) => !isAddress(token) && /[_\p{N}]|\p{L}\.\p{L}/u.test(token)).map((token) => token.toLowerCase()));
}

/** A name of the person that was said, until the sentence around it is read: it may go with its "as" or its "is"; the other stand-ins stay where they are. */
const NAMED = "\uE000";
/** What opens and what closes a word that is a word of the person's name in another case than they kept it ("jane" for "Jane", "will" for "Will"): it is a name only where the sentence names the account, else it is as it was. */
const WEAK_OPEN = "\uE001";
const WEAK_CLOSE = "\uE002";
/** Every mark above, which no text carries into `withoutAccount`. */
const MARKS = /[\uE000-\uE003]/gu;

function withoutIds(text: string, ids: readonly string[]): string {
  const found = ids.map(patternsOf);
  // an email goes whole before its local part is looked for, the longest value first; a name's words come last, so the whole name goes as one
  const order = (list: readonly Pattern[]): Pattern[] =>
    [...new Map(list.map((each) => [each.pattern, each])).values()].sort((a, b) => b.pattern.length - a.pattern.length);
  const wholes: Pattern[] = found.filter((each) => each.soft === undefined).flatMap((each) => each.whole.map((pattern) => ({ pattern, named: each.named })));
  // the name given to Sylo goes LAST: where a Personal Info value (a name, a word of it, an email's local part) is the same word, that one is read first and decides, as on main
  const softs: Pattern[] = found.flatMap((each) => {
    const soft = each.soft;
    return soft === undefined ? [] : each.whole.map((pattern) => ({ pattern, named: each.named, soft }));
  });
  const locals: Pattern[] = found.flatMap((each) => each.local.map((pattern) => ({ pattern, named: false })));
  // a word of a name is looked for in any case but with its first letter as kept ("Will" is a name, "will" is a word), and with an apostrophe and a letter
  // after it ("Don't") it is another word, but for a possessive ("Jane's")
  const parts = found.flatMap((each) =>
    each.parts.map((word) => ({ pattern: `${wholeWord(escaped(word))}(?!['’](?![sS](?!${WORD}))\\p{L})`, named: true, first: word.charAt(0) })),
  );
  const seen = new Set<string>();
  const patterns = [...order(wholes), ...order(locals), ...order(parts), ...order(softs)].filter((each) => !seen.has(each.pattern) && seen.add(each.pattern));
  if (patterns.length === 0) {
    return text;
  }
  // one capture group for each pattern says which one found it: group 0 is the whole match, so the groups of the patterns are 1 to `patterns.length`
  return text.replace(new RegExp(patterns.map((each) => `(${each.pattern})`).join("|"), "giu"), (...groups: unknown[]) => {
    const hit = patterns[groups.slice(1, patterns.length + 1).findIndex((group) => group !== undefined)];
    const match = String(groups[0]);
    // a word of a name with its first letter as kept, or in upper case, is the name; in lower case it may be a word ("will"), a name only in a slot that names the account
    if (hit?.first !== undefined && !match.startsWith(hit.first) && match.charAt(0) === match.charAt(0).toLowerCase()) {
      return `${WEAK_OPEN}${match}${WEAK_CLOSE}`;
    }
    // the name given to Sylo that is also a common word is the person only where it names them; else it is a word and stays
    if (hit?.soft !== undefined && COMMON_WORDS.has(hit.soft.toLowerCase())) {
      // after the groups of the patterns come the match's offset and the whole text (the pattern has no named group)
      const offset = Number(groups[patterns.length + 1]);
      if (!namesThem(text, offset, match)) {
        return `${WEAK_OPEN}${match}${WEAK_CLOSE}`;
      }
    }
    return hit?.named === true ? NAMED : YOUR_ACCOUNT;
  });
}

interface Pattern {
  readonly pattern: string;
  readonly named: boolean;
  /** For a word of a name: its first letter as kept. */
  readonly first?: string;
  /** For the name given to Sylo, of one word: the word as kept. */
  readonly soft?: string;
}

/**
 * Names that are also words a task says every day. The name given to Sylo (`personNameId`) that is one of them is the person where it is in capitals ("WILL SMITH"), where
 * it is Capitalized and followed by a comma, a colon, a possessive or the end of its line ("Will, you're in", "Mark: done", "Will's workspace"), inside brackets or quotes
 * ("(Will)", "\"Will\""), or after a word or a comma ("Thanks, Will", "ask Mark"); in lower case, or at the start of a sentence ("Will you check it?", "Mark the box"), it is a
 * word and stays, unless a sentence that names the account says it. A small list on purpose: any other name is one wherever it is.
 */
const COMMON_WORDS = new Set([
  ...[
    "will",
    "may",
    "mark",
    "rose",
    "an",
    "bill",
    "grace",
    "art",
    "june",
    "april",
    "august",
    "hope",
    "faith",
    "joy",
    "dawn",
    "drew",
    "chase",
    "page",
    "pat",
    "ray",
  ],
  ...["rich", "frank", "max", "sue", "hunter", "summer", "sky", "pearl", "ivy", "holly", "daisy", "amber", "violet", "lane", "grant", "miles"],
]);
/** What comes before a name that stands inside a sentence: a word or a comma, and spaces, on the same line (no sentence end before it). */
const MID_SENTENCE = /[\p{L}\p{N},][^\S\r\n]+$/u;
/** What opens a bracket or a quote, or emphasis, right before a name; and what closes one right after. */
const OPENS = /["'“‘([{*_`]$/u;
const CLOSES = /^["'”’)\]}*_`]/u;
/** What a Capitalized name is followed by when it names the person: a comma, a colon, a possessive, or the end of its line. */
const NAMING_AFTER = /^(?:[,:]|['’][sS](?![\p{L}\p{N}])|[^\S\r\n]*(?:$|[\r\n]))/u;
/** The most characters read before a name and after it: every test below looks at a window of the text, never at all of it, so no line costs more than its length. */
const LOOK = 8;

/** Whether the common word `match`, at `offset` in `text`, is the person it names. */
function namesThem(text: string, offset: number, match: string): boolean {
  if (!/\p{Ll}/u.test(match)) {
    return true;
  }
  if (match.charAt(0) === match.charAt(0).toLowerCase()) {
    return false;
  }
  const before = text.slice(Math.max(0, offset - LOOK), offset);
  const after = text.slice(offset + match.length, offset + match.length + LOOK);
  return OPENS.test(before) || CLOSES.test(after) || NAMING_AFTER.test(after) || MID_SENTENCE.test(before);
}

// The account named in a sentence, in a few shapes a page and the words about it have (the signed-in re-spec, signin-9). A name in them is only a name's shape:
// a quoted string, an @handle, a handle-like word (a digit, `_` or an inner `.` in it: jk_42, pat.q) or one to three Capitalized words, a title first
// (Dr. Pat Q). A word in lower case ends it, and as the first word it is no name. Never more than 3 words. Closed: any other text is as it was.

/** The regex source of `words` in any case, as the grammar below has no `i` flag (a capital letter is a thing it asks for). `\x` escapes stay as they are. */
const anyCase = (words: string): string => words.replace(/\\.|[a-z]/giu, (each) => (each.length === 2 ? each : `[${each.toLowerCase()}${each.toUpperCase()}]`));
/** A gap between two words: any white space but a line end (a line end ends a name). */
const GAP = String.raw`[^\S\r\n\u2028\u2029]+`;
/** One word of a name: no space, no clause mark (`, ; : ! ? ( )`), and no full stop at its end (a stop inside it is part of it: `jane.doe`); it ends where a word does, never inside one. */
const TOKEN = String.raw`[^\s,;:!?()]*[^\s,.;:!?()](?=\.*(?:[\s,;:!?()]|$))`;
/** `words` in any case, not followed by a letter or a digit. */
const lead = (words: string): string => `(?:${anyCase(words)})(?!${WORD})`;
/** The words that end a name. */
const BOUNDARY = lead("and|then|but|so|with|before|after|on|at|to|which|who");
/** What a name is not the last word of: it is an account, not a person (Work account, Personal login). */
// biome-ignore lint/security/noSecrets: a list of words, not a secret.
const KIND = lead("account|profile|login|user");
/** `words` as the start of a name, even inside Markdown emphasis or a quote mark. */
const notLeading = (words: string): string => `(?![*_\`"“‘']*${lead(words)})`;
/** Markdown emphasis before a word. */
const EM = "[*_`]*";
/** A word that says what a form or a page says about the account, not whose it is: the first word of a name is none of these. */
const STATUS = lead(
  // biome-ignore lint/security/noSecrets: a list of words, not a secret.
  "incorrect|invalid|required|taken|wrong|missing|empty|blank|unavailable|available|correct|hidden|shown|needed|locked|expired|verified|pending",
);
/** A word of capitals, 2 to 5 letters (MFA, SSO): not a name. */
const ACRONYM = `${EM}\\p{Lu}{2,5}(?!${WORD})`;
/** A word of a name: a Capitalized word, or the stand-in for a word of a name that was kept (in any case); none that ends a name or says what kind of account it is. */
const NAME_WORD = `(?!${EM}${BOUNDARY})(?!${EM}${KIND})(?!${ACRONYM})(?=${EM}\\p{Lu}|[^\\s,;:!?()]*[${NAMED}${WEAK_OPEN}])${TOKEN}`;
/** A word that looks like a handle: it starts with a letter and holds a digit, `_` or an inner `.` (a stop between two other characters). */
const HANDLE_WORD = `(?=${EM}\\p{L}(?:[^\\s,;:!?()]*[\\p{N}_]|[^\\s,;:!?().]*\\.[^\\s,;:!?().]))${TOKEN}`;
const TITLE = `${EM}${lead("dr|mr|mrs|ms|mx")}\\.?${GAP}`;
/** One to three words, none of them a first word of a status, a title first. */
const RUN = `(?:${TITLE})?(?!${EM}${STATUS})${NAME_WORD}(?:${GAP}${NAME_WORD}){0,2}`;
/**
 * A name's shape: a quoted string, an @handle, a handle-like word, or one run of Capitalized words that is read whole (the lookahead and the back reference
 * keep the engine from a shorter run that leaves a fragment): a run that is not a possessive ("Pat Q's") does not end in a kind of account ("Work account").
 */
const NAME = `(?:"[^"\\n]{1,60}"|[“‘][^“”‘’\\n]{1,60}[”’]|'[^'\\n]{1,60}'|${EM}@[\\p{L}\\p{N}_]+(?:[.\\-][\\p{L}\\p{N}_]+)*|${HANDLE_WORD}|(?=(?<run>${RUN}))\\k<run>(?:(?<=['’][sS])|(?!${GAP}${EM}${KIND})))`;
/** Not after "as" (soon as, as well, as usual, as a guest): the closed list of what is no name. */
const NOT_AS = notLeading(String.raw`soon|well|usual|expected|asked|requested|before|a\s+guest|guest|you|yourself|the\s+person|your\s+account`);
/** Not after a greeting ("Welcome to", "Hi there", "Welcome back"). */
const NOT_GREETED = notLeading(String.raw`to|there|everyone|back|your\s+account`);
/** Not a name after an account noun either: what the sentence already says as "your account". */
const NOT_SAID = notLeading(String.raw`your\s+account`);
/** Not the word "as" itself, as a word between the sign-in words and the "as" of the name. */
const NOT_AS_WORD = `(?!${lead("as")})`;

/** "signed in as X", "logged in to site.com as X", "sign into site.com as X": the sign-in words kept, the " as X" gone. A word of the words between is never "as". */
const SIGNED_IN_AS = new RegExp(
  // biome-ignore lint/security/noSecrets: a regex source, not a secret.
  `(?<!${WORD})(${anyCase("(?:sign(?:ed|ing|s)?|log(?:ged|ging|s)?)")}${GAP}${lead("in|into")}(?:${GAP}(?:${lead("to")}${GAP})?${NOT_AS_WORD}${TOKEN}(?:${GAP}${NOT_AS_WORD}${TOKEN}){0,3}?)?)${GAP}${lead("as")}${GAP}${NOT_AS}(${NAME})`,
  "gu",
);
/** The nouns that name an account's own name, with a gap where they have a space. */
const NOUNS = ["username", "user name", "display name", "account name", "handle", "profile name", "screen name"]
  .map((noun) => noun.split(" ").map(anyCase).join(GAP))
  .join("|");
/** White space that is no line end, perhaps none. */
const SPACE = String.raw`[^\S\r\n\u2028\u2029]*`;
/** "your username is X", "the display name: X": the noun kept, the verb and the name gone. A noun with no verb or colon after it is none. */
const ACCOUNT_NOUN = new RegExp(
  `(?<!${WORD})((?:${lead("your")}${GAP})?(?:${NOUNS})(?!${WORD}))(?:${GAP}${lead("is|was|shows|reads")}${SPACE}(?::${SPACE})?|${SPACE}:${SPACE})${NOT_SAID}(${NAME})`,
  "gu",
);
/** "Welcome back, X", "Hi X": the greeting kept, the name gone. */
const GREETING = new RegExp(
  `(?<!${WORD})(${anyCase("welcome")}(?:${GAP}${anyCase("back")})?|${lead("hi|hello|hey")})(?:,${SPACE}|${GAP})${NOT_GREETED}(${NAME})`,
  "gu",
);
const ADDRESS_ALONE = new RegExp(`^${ADDRESS.source}$`, "iu");

/** Whether a word is an address, which the rules about addresses alone say. */
function isAddress(name: string): boolean {
  // the stops at its end go one by one from the end: a pattern for them over a long run of dots in the middle is not linear
  let end = name.length;
  while (end > 0 && ".,;:!?".includes(name.charAt(end - 1))) {
    end--;
  }
  return ADDRESS_ALONE.test(name.slice(0, end));
}

const POSSESSIVE = /['’][sS]$/u;
const WEAK = new RegExp(`${WEAK_OPEN}([^${WEAK_OPEN}${WEAK_CLOSE}]*)${WEAK_CLOSE}`, "gu");

function unnamed(text: string, own: ReadonlySet<string> = new Set()): string {
  // an address stays as it was said: the rules about addresses say it. After "as" a possessive name ("Pat Q's account") is "the": no part of the name stays, and no one is named as its owner.
  const drop = (pattern: RegExp, possessive: boolean) => (current: string) =>
    current.replace(pattern, (match: string, kept: string, name: string) => {
      if (isAddress(name) || own.has(name.toLowerCase())) {
        return match;
      }
      return possessive && POSSESSIVE.test(name) ? `${match.slice(0, match.length - name.length)}the` : kept;
    });
  const read = [drop(SIGNED_IN_AS, true), drop(ACCOUNT_NOUN, false), drop(GREETING, false)].reduce((current, step) => step(current), text);
  return read.replace(WEAK, "$1").replaceAll(NAMED, YOUR_ACCOUNT);
}

/**
 * Whether the words of a task ask to sign in: a verb of signing or logging in that is followed by what asks it. That is "sign in to X", "log into X", "log on to X",
 * "sign in with X", "sign me in", "login to X", or the verb with "in" or "on" ending a clause, or followed by "and", "again", "first", "now", "as" and the like: so "sign in
 * to Best Buy", "Log in and check my orders" and "signed in as" ask, and "an error log in Sentry", "sign on the dotted line", "the login rate" and "log in the console" do not.
 * Whole words in any case. Only the first `ASKED_CHARS` characters are read, and no part of the pattern repeats over a run of the text (a joint is one optional space
 * or dash), so the time it takes grows with the text and no faster.
 */
// biome-ignore lint/security/noSecrets: a list of words, not a secret.
const VERB = "(?:sign(?:s|ed|ing)?|log(?:s|ged|ging)?)";
// biome-ignore lint/security/noSecrets: a list of words, not a secret.
const AFTER = "(?:with|using|via|through|at|again|first|before|here|there|now|and|then|as|already)";
const SIGN_IN_WORDS = new RegExp(
  [
    // "sign me in", "log us into"
    `${VERB}[\\s-]?(?:me|us|myself|ourselves)[\\s-]?in(?:to)?`,
    // "sign into", "log in to", "sign-in to"
    `${VERB}[\\s-]?(?:into|(?:in|on)[\\s-]+to)`,
    // "login to", "signin to"
    "(?:login|signin|logon)[\\s-]+to",
    // "sign in" ending a clause, or followed by a word that goes on with what to do
    `${VERB}[\\s-]?(?:in|on)(?![\\p{L}\\p{N}])(?=[^\\S\\r\\n]*(?:$|[\\r\\n.,;:!?)]|${AFTER}(?![\\p{L}\\p{N}])))`,
  ]
    .map((each) => `(?<![\\p{L}\\p{N}])${each}(?![\\p{L}\\p{N}])`)
    .join("|"),
  "iu",
);
const ASKED_CHARS = 4000;

export function asksToSignIn(words: readonly string[]): boolean {
  return words.some((each) => SIGN_IN_WORDS.test(each.slice(0, ASKED_CHARS)));
}
