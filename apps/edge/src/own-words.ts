// Whether a text is made of the person's own words (commands spec, rules 149 and 195): the check a reminder or a write to their account is held to after
// a read of outside content. Every word is one the person said in the messages a turn answers, nothing is hidden among them (invisible, format or
// symbol-alphabet characters), and a "not" is said of the word they negated.

// The person's "me" is the reminder's "you": the model turns "remind me to call my mom" into "Call your mom".
const SAID_AS: Readonly<Record<string, string>> = Object.freeze({ me: "you", my: "your", mine: "yours", myself: "yourself", i: "you", "i'm": "you're" });

/** A fresh pattern each time: a global one keeps its place between uses. */
const wordPattern = (): RegExp => /(?:\p{L}+|\p{N}+)(?:'(?:\p{L}+|\p{N}+))*/gu;

function ownText(text: string): string {
  return text.normalize("NFKC").toLowerCase().replaceAll("’", "'");
}

/** The words of `text`, lower case: runs of letters or of digits, with an apostrophe inside ("don't"), a possessive's "'s" dropped ("sam's" is "sam"). */
function wordsOf(text: string): string[] {
  return [...ownText(text).matchAll(wordPattern())].map((found) => found[0].replace(/'s$/u, ""));
}

/** The punctuation a reminder may hold besides words, whoever's it is: it spells nothing. */
const PLAIN_MARKS: readonly string[] = Object.freeze([..." \t.,!?:;'\"()-/&…"]);
/**
 * Characters never taken as the person's, even when their message holds one: invisible and format characters (tag characters, joiners, soft hyphens),
 * private use and unassigned, and the symbol alphabets that draw readable letters outside `\p{L}` (squared and circled letters, regional indicators,
 * Braille, dingbat digits, letterlike symbols such as "№"). Checked on the reminder's characters as written, before normalising folds them to plain letters.
 */
const NEVER_THEIRS =
  /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Cs}\p{Zl}\p{Zp}\u2100-\u214f\u2460-\u24ff\u2776-\u2793\u2800-\u28ff\u{1f100}-\u{1f1ff}\u{1f200}-\u{1f2ff}\u{e0000}-\u{e007f}]/u;
/** A variation selector: it picks how the emoji before it is drawn, and is allowed only right after the emoji it came with. */
const VARIATION_SELECTOR = /[\ufe00-\ufe0f]/u;
/**
 * A stop (or several: "://") between two words with no space, which makes an address of them ("sam.at/9", "pay://sam"), unless it is a time or a
 * number between digits ("9:30"), or the very piece the person typed (a file name such as "Packing list.txt" is theirs when they wrote it).
 */
const gluedPattern = (): RegExp => /[\p{L}\p{N}][./:@]+[\p{L}\p{N}/]/gu;
/** The marks that may stand against a typed token without being part of it: "Packing list.txt," or "(list.txt)". */
const edgeMarks = (): RegExp => /^[\s.,;:!?'"()[\]…-]+|[\s.,;:!?'"()[\]…-]+$/gu;
/** The pieces of `text` between spaces, without the marks that stand against them. */
const piecesOf = (text: string): string[] =>
  text
    .split(/\s+/u)
    .map((piece) => piece.replaceAll(edgeMarks(), ""))
    .filter((piece) => piece !== "");
const NEGATIONS: readonly string[] = Object.freeze([
  "not",
  "no",
  "never",
  "stop",
  "cancel",
  "dont",
  "don't",
  "cant",
  "can't",
  "wont",
  "won't",
  "shouldnt",
  "shouldn't",
  "isnt",
  "isn't",
]);
/** Small words a negation is not said of: "not to call", "do not be late", "never even try", "not the invoice" are said of call, late, try, invoice. */
const SKIPPED: readonly string[] = Object.freeze(["to", "be", "do", "ever", "even", "a", "an", "the"]);

/** What stands in a token list for a mark between clauses: a stop, comma, bracket, dash, quote or line break. It is no word. */
const CLAUSE_MARK = "";

/** The words of `text` as `wordsOf` takes them, with a `CLAUSE_MARK` in place of every mark that is no part of a word (and every line break). */
function tokensOf(text: string): string[] {
  return [...ownText(text).matchAll(/(?:\p{L}+|\p{N}+)(?:'(?:\p{L}+|\p{N}+))*|\n|[^\s\p{L}\p{N}]/gu)].map((found) =>
    /^[\p{L}\p{N}]/u.test(found[0]) ? found[0].replace(/'s$/u, "") : CLAUSE_MARK,
  );
}

/**
 * The word each negation in `tokens` is said of, by index: the next one that is not a small word (`SKIPPED`), in the same clause. None when a clause
 * mark, the end or another negation comes first: "No, pay the invoice" is said of nothing, and so is the first of "don't not pay". "no rush" is
 * said of "rush"; "remind me not to call Sam", of "call".
 */
function negations(tokens: readonly string[]): readonly (number | undefined)[] {
  return tokens.flatMap((token, index): (number | undefined)[] => {
    if (!NEGATIONS.includes(token)) {
      return [];
    }
    for (let at = index + 1; at < tokens.length; at += 1) {
      const next = tokens[at] ?? CLAUSE_MARK;
      if (next === CLAUSE_MARK || NEGATIONS.includes(next)) {
        break;
      }
      if (!SKIPPED.includes(next)) {
        return [at];
      }
    }
    return [undefined];
  });
}

/**
 * Whether the reminder's `words` (a token list) keep the meaning of the person's `theirWords` as to "not": every negation in it is said of a word
 * they negated (so none is added, moved onto another word or left standing alone, as a "no" that answers Sylo would be), none is doubled, and every word they negated
 * that is in it is negated there as well (so "don't pay the invoice" cannot become "Pay the invoice"). A word they negated that it leaves out
 * asks nothing: "Call Sam" from "call Sam, no rush" is theirs. "Not", "don't" and "never" are one family here.
 */
function negationsKept(words: readonly string[], theirWords: readonly string[]): boolean {
  const theirTargets = new Set<string>();
  for (const target of negations(theirWords)) {
    const word = target === undefined ? undefined : theirWords[target];
    if (word !== undefined) {
      theirTargets.add(word);
      const as = SAID_AS[word];
      if (as !== undefined) {
        theirTargets.add(as);
      }
    }
  }
  const mine = negations(words);
  const negatedAt = new Set(mine.flatMap((target) => (target === undefined ? [] : [target])));
  const added = mine.some((target) => target === undefined || !theirTargets.has(words[target] ?? ""));
  return !added && words.every((word, index) => word === CLAUSE_MARK || !theirTargets.has(word) || negatedAt.has(index));
}

/**
 * Whether each variation selector in `chars` (the reminder as characters) follows an emoji it came with in `theirText`: one at the start, after a
 * letter, after another selector or after an emoji the person never wrote with it is an invisible channel, not a way to draw an emoji.
 */
function selectorsBelong(chars: readonly string[], theirText: string): boolean {
  return chars.every((char, index) => {
    if (!VARIATION_SELECTOR.test(char)) {
      return true;
    }
    const base = chars[index - 1];
    return base !== undefined && /\p{Extended_Pictographic}/u.test(base) && theirText.includes(base + char);
  });
}

/**
 * Whether `text` is made of the person's own words in `said` (a "me" read as "you"), so nothing anyone else wrote is in it: every word is one of
 * theirs; whatever is left of it besides words is spaces, plain punctuation or a character they typed themselves, never an invisible, format or
 * symbol-alphabet one (checked as written, before normalising); and every "not" or "don't" in it is said of a word they negated, and a word they negated
 * that it keeps is negated there too (`negationsKept`). A repeat is no word of theirs: a reminder that repeats goes to the check of who asked instead.
 */
export function ownWords(text: string, said: readonly string[] | undefined): boolean {
  if (said === undefined || NEVER_THEIRS.test(text.replaceAll(/[\t\n\r]/gu, " "))) {
    return false;
  }
  const theirText = ownText(said.join("\n"));
  const theirWords = wordsOf(theirText);
  const theirs = new Set(theirWords.flatMap((word) => [word, ...(SAID_AS[word] === undefined ? [] : [SAID_AS[word]])]));
  // A person who wrote a "not" or a "don't" has said both: the reminder may use either, and "do" before it ("do not call").
  if (theirWords.some((word) => NEGATIONS.includes(word))) {
    for (const word of NEGATIONS) {
      theirs.add(word);
    }
  }
  const words = wordsOf(text);
  const spoken = words.filter((word, index) => !(word === "do" && NEGATIONS.includes(words[index + 1] ?? "")));
  if (spoken.length === 0 || !spoken.every((word) => theirs.has(word))) {
    return false;
  }
  const mine = ownText(text);
  const theirChars = new Set([...theirText]);
  if (![...mine.replaceAll(wordPattern(), " ")].every((char) => PLAIN_MARKS.includes(char) || VARIATION_SELECTOR.test(char) || theirChars.has(char))) {
    return false;
  }
  if (!selectorsBelong([...mine], theirText)) {
    return false;
  }
  // An address glues words with a stop ("list.txt", "sam.at/9"): the person's own only when they typed that very piece, as a file name they gave.
  const typed = new Set(piecesOf(theirText));
  if (piecesOf(mine).some((piece) => [...piece.matchAll(gluedPattern())].some((glued) => !/^\p{N}[./:@]\p{N}$/u.test(glued[0])) && !typed.has(piece))) {
    return false;
  }
  return negationsKept(tokensOf(text), tokensOf(said.map(ownText).join(" ")));
}
