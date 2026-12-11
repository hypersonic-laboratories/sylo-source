// What the `mail` actions hide from the model (connectors spec, rules 31 to 33): password-reset and sign-in links, then the one-time codes of
// a code message, in a message's subject and text. Your Sylo's own emailed-code look reads codes the same way (rule 34), so it reads them here.

export const CODE_HIDDEN = "[code hidden]";
export const LINK_HIDDEN = "[link hidden]";

/** The words that make a message a code message (rule 32): the narrow list, without `login` or `password`, so account mail keeps its numbers. */
export const codeWords: readonly string[] = Object.freeze([
  "code",
  "codes",
  "passcode",
  "passcodes",
  "otp",
  "totp",
  "one time",
  "onetime",
  "verification",
  "verify",
  "2fa",
  "mfa",
  "two factor",
  "two step",
  "authentication",
  "authenticate",
  "pin",
  "codigo",
  "codigos",
  "clave",
  "claves",
  "verificacion",
  "verificar",
  "autenticacion",
  "nip",
]);

/** The words of a link's rest that hide it (rule 33); one in a message's subject or text also hides its links holding a token. */
export const linkWords: readonly string[] = Object.freeze([
  "reset",
  "password",
  "passwd",
  "pwd",
  "recover",
  "recovery",
  "magic",
  "signin",
  "sign in",
  "login",
  "log in",
  "logon",
  "auth",
  "oauth",
  "authenticate",
  "authorize",
  "verify",
  "verification",
  "confirm",
  "confirmation",
  "activate",
  "activation",
  "token",
  "otp",
  "code",
  "session",
  "ticket",
  "mfa",
  "2fa",
]);

/**
 * A text read as words, as the browser-box spec's rule 68 reads one: decomposed with its marks removed, case changes and letters beside digits
 * split apart (`OTPCode` is `OTP Code`, `2fa` is `2 fa`), lowercase, and split at every code point that isn't a letter or a number.
 */
export function wordsOf(text: string): string[] {
  const plain = text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2")
    .replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, "$1 $2")
    .replace(/(\p{L})(\p{N})/gu, "$1 $2")
    .replace(/(\p{N})(\p{L})/gu, "$1 $2")
    .toLowerCase();
  return plain.split(/[^\p{L}\p{N}]+/u).filter((word) => word !== "");
}

const CODE_PHRASES = codeWords.map(wordsOf);
const LINK_PHRASES = linkWords.map(wordsOf);

/** Whether the words of one of `phrases` stand in a row among `words`. */
function holdsPhrase(words: readonly string[], phrases: readonly (readonly string[])[]): boolean {
  return phrases.some((phrase) => words.some((_, at) => phrase.every((word, index) => words[at + index] === word)));
}

/** Whether a message is a code message (rule 32): its subject or its text holds a code word. */
export function isCodeMessage(subject: string, text: string): boolean {
  return holdsPhrase(wordsOf(subject), CODE_PHRASES) || holdsPhrase(wordsOf(text), CODE_PHRASES);
}

/** A code of rule 32 in a text: where it stands, and its characters with every space and dash between its groups left out. */
export interface FoundCode {
  readonly start: number;
  readonly end: number;
  readonly code: string;
}

/**
 * Every code of rule 32 in `text`, in order, whether or not its message is a code message. A number run is a row of digit groups each joined
 * by one space or dash, taken whole: a row of more groups or digits than a code's is no code, nor is any part of it, but a code its last group
 * (a number of 1 to 3 digits, too short to be a code) follows is still that code.
 */
export function codesIn(text: string): FoundCode[] {
  // Runs of ASCII letters and digits, so whatever stands beside each is neither: rule 32's "neither preceded nor followed".
  const tokens = [...text.matchAll(/[A-Za-z0-9]+/g)].map((match) => ({ start: match.index, end: match.index + match[0].length, text: match[0] }));
  const found: FoundCode[] = [];
  for (let at = 0; at < tokens.length; at += 1) {
    const first = tokens[at];
    if (first === undefined) {
      break;
    }
    if (!DIGITS.test(first.text)) {
      if (isLetterRun(first.text)) {
        found.push({ start: first.start, end: first.end, code: first.text });
      }
      continue;
    }
    const groups = [first];
    let last = first;
    let next = tokens[at + 1];
    while (next !== undefined && DIGITS.test(next.text) && joined(text, last.end, next.start)) {
      groups.push(next);
      last = next;
      at += 1;
      next = tokens[at + 1];
    }
    const code = numberRun(groups);
    if (code !== undefined) {
      found.push({ start: first.start, end: code.at(-1)?.end ?? last.end, code: code.map((group) => group.text).join("") });
    }
  }
  return found;
}

const DIGITS = /^[0-9]+$/;

/** A space of any kind (Unicode's Zs, such as U+00A0 or U+202F, which HTML mail writes), `-`, a Unicode hyphen or dash (U+2010 to U+2015), or a minus sign. */
const JOINER = /^[\p{Zs}\-\u2010-\u2015\u2212]$/u;

/** Two groups are joined when exactly one space or one dash stands between them. */
function joined(text: string, end: number, start: number): boolean {
  return start === end + 1 && JOINER.test(text[end] ?? "");
}

/** The groups of a row that are a code: all of them, or all but a last group of 1 to 3 digits; undefined when neither is. */
function numberRun<Group extends { readonly text: string }>(groups: readonly Group[]): readonly Group[] | undefined {
  if (isNumberRun(groups.map((group) => group.text.length))) {
    return groups;
  }
  const before = groups.slice(0, -1);
  const short = (groups.at(-1)?.text.length ?? 0) < 4;
  return before.length > 0 && short && isNumberRun(before.map((group) => group.text.length)) ? before : undefined;
}

/** One group of 4 to 10 digits, or 2 or 3 groups of 2 to 5 digits each with 4 to 10 in all. */
function isNumberRun(lengths: readonly number[]): boolean {
  const total = lengths.reduce((sum, length) => sum + length, 0);
  if (total < 4 || total > 10) {
    return false;
  }
  return lengths.length === 1 || (lengths.length <= 3 && lengths.every((length) => length >= 2 && length <= 5));
}

/** 6 to 10 characters from `A` to `Z` and `0` to `9`, at least two digits and one letter. */
function isLetterRun(token: string): boolean {
  return /^[A-Z0-9]{6,10}$/.test(token) && /[0-9][^0-9]*[0-9]/.test(token) && /[A-Z]/.test(token);
}

/** A link from its scheme to the first white space, `<`, `>` or `"`, its end punctuation then taken off (rule 33). */
const LINK = /https?:\/\/[^\s<>"]*/gi;
const END_PUNCTUATION = new Set([".", ",", ";", ":", "!", "?", "'", ")", "]"]);

/** `link` without its end punctuation: one pass from the end, so a link that ends in a long run of it is read in linear time (a pattern anchored at the end is quadratic on one). */
function withoutEndPunctuation(link: string): string {
  let end = link.length;
  while (end > 0 && END_PUNCTUATION.has(link.charAt(end - 1))) {
    end -= 1;
  }
  return link.slice(0, end);
}
/** A run of a token's characters, 16 or more. */
const TOKEN_RUN = /[A-Za-z0-9\-_.=~%]{16,}/g;

/** What follows a link's host and port: its path, query and fragment. Its host is never read. */
function restOf(link: string): string {
  const authority = link.indexOf("//") + 2;
  const rest = link.slice(authority).search(/[/?#\\]/);
  return rest === -1 ? "" : link.slice(authority + rest);
}

/** A link of rule 33 in a text: as written (its end punctuation off), its host in lower case without a port or user, and its rest. */
export interface FoundLink {
  readonly link: string;
  readonly host: string;
  readonly rest: string;
}

/** Every link of a text as rule 33 reads one, for the code that opens a sign-in link and never for the model. */
export function linksIn(text: string): FoundLink[] {
  return [...text.matchAll(LINK)].map(([whole]) => {
    const link = withoutEndPunctuation(whole);
    const rest = restOf(link);
    const authority = link.slice(link.indexOf("//") + 2, link.length - rest.length);
    const host = authority
      .slice(authority.lastIndexOf("@") + 1)
      .replace(/:[0-9]*$/, "")
      .toLowerCase();
    return { link, host, rest };
  });
}

/** Whether a link's rest holds one of `phrases` as words in a row (rule 33): `phrases` are written as plain text. */
export function restHolds(rest: string, phrases: readonly string[]): boolean {
  return holdsPhrase(wordsOf(rest), phrases.map(wordsOf));
}

function holdsToken(rest: string): boolean {
  return [...rest.matchAll(TOKEN_RUN)].some(([run]) => /[A-Za-z]/.test(run) && /[0-9]/.test(run));
}

function hideLinks(text: string, tokensHide: boolean): string {
  return text.replace(LINK, (whole) => {
    const link = withoutEndPunctuation(whole);
    const rest = restOf(link);
    const hidden = holdsPhrase(wordsOf(rest), LINK_PHRASES) || (tokensHide && holdsToken(rest));
    return hidden ? `${LINK_HIDDEN}${whole.slice(link.length)}` : whole;
  });
}

function hideCodes(text: string): string {
  let kept = "";
  let from = 0;
  for (const code of codesIn(text)) {
    kept += `${text.slice(from, code.start)}${CODE_HIDDEN}`;
    from = code.end;
  }
  return kept + text.slice(from);
}

/**
 * A message's `subject` and a `text` of it (its snippet or its body) as the model may read them (operation `strip_mail`): every reset or
 * sign-in link replaced by `[link hidden]`, then, in a code message, every code left by `[code hidden]`, and nothing else changed.
 */
export function stripMail(subject: string, text: string): { readonly subject: string; readonly text: string } {
  const [stripped = subject, rest = text] = stripTexts([subject, text]);
  return { subject: stripped, text: rest };
}

/**
 * The texts of one item, read as one message's subject and text are (a page's title and its text, a task's name and its notes): a code word
 * in any of them makes the item a code message, and a link word in any lets a token hide a link in all.
 */
export function stripTexts(texts: readonly string[]): string[] {
  const words = texts.map(wordsOf);
  const codeMessage = words.some((each) => holdsPhrase(each, CODE_PHRASES));
  const tokensHide = codeMessage || words.some((each) => holdsPhrase(each, LINK_PHRASES));
  return texts.map((part) => {
    const linked = hideLinks(part, tokensHide);
    return codeMessage ? hideCodes(linked) : linked;
  });
}
