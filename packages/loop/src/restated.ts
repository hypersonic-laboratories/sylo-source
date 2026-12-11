// A reply that begins by saying again, in other words, what the person was already told (the first line an intake call committed): "There are 3 teaspoons in a
// tablespoon." then "Three teaspoons in a tablespoon.". The exact repeat is cut by `withoutRepeat` (reply.ts); this is the same cut for a first sentence that says
// nothing the line did not: every content word of it is one the line used (a number said in digits or in words counts as the same, a plural as its singular), and
// it uses most of the line's own, in the line's order, with every number and every "not" or hedge the line had. A sentence with a word the line lacks ("also", a new number),
// in another order, or without one of those, says something the line did not (a correction, a contradiction) and stays, so nothing new is ever cut.
// Pure: no state, no model.

/** Words that carry no content of their own in English: a sentence may use them and the line may lack them. Prepositions are not among them: "from Friday to Tuesday" is not "to Friday from Tuesday". */
const FILLER = new Set([
  "a",
  "an",
  "the",
  "is",
  "are",
  "was",
  "were",
  "be",
  "been",
  "am",
  "there",
  "here",
  "it",
  "its",
  "that",
  "this",
  "these",
  "those",
  "so",
  "ill",
  "im",
  "ive",
  "id",
  "thats",
  "theres",
  "heres",
  "youre",
  "you",
  "your",
  "i",
  "we",
  "will",
  "can",
]);

/** Words that change what a sentence says when they are dropped (a "not", a hedge, a choice offered): a sentence without one the line had is a correction or a pick, not a restatement. */
const CRITICAL = new Set([
  "no",
  "not",
  "never",
  "none",
  "nothing",
  "nobody",
  "neither",
  "nor",
  "without",
  "cannot",
  "cant",
  "dont",
  "doesnt",
  "didnt",
  "isnt",
  "arent",
  "wasnt",
  "werent",
  "wont",
  "wouldnt",
  "couldnt",
  "shouldnt",
  "hasnt",
  "havent",
  "hadnt",
  "aint",
  "or",
  "either",
  "whether",
  "maybe",
  "perhaps",
  "perhap",
  "probably",
  "might",
  "about",
  "around",
  "roughly",
  "approximately",
  "almost",
  "nearly",
  "only",
]);

const NUMBER_WORDS: Readonly<Record<string, string>> = Object.freeze({
  zero: "0",
  one: "1",
  two: "2",
  three: "3",
  four: "4",
  five: "5",
  six: "6",
  seven: "7",
  eight: "8",
  nine: "9",
  ten: "10",
  eleven: "11",
  twelve: "12",
  thirteen: "13",
  fourteen: "14",
  fifteen: "15",
  sixteen: "16",
  seventeen: "17",
  eighteen: "18",
  nineteen: "19",
  twenty: "20",
  thirty: "30",
  forty: "40",
  fifty: "50",
  sixty: "60",
  seventy: "70",
  eighty: "80",
  ninety: "90",
  hundred: "100",
});

/** The share of the line's own content words a restating sentence must use: below it the sentence is a part of what the line said, which is the model's to say. */
const COVERS = 0.6;
/** The longest sentence looked at: a longer one is not a restatement of a line the person reads at once. */
const SENTENCE_UNITS = 240;

const WORD = /\p{N}+(?:[.,:]\p{N}+)*|[\p{L}]+/gu;
const STOPS = /[.!?…]+(?=\s|$)/u;

/** A word as two texts are compared: lower case, a number word as its digits, a plural as its singular. */
function stem(word: string): string {
  const number = NUMBER_WORDS[word];
  if (number !== undefined) {
    return number;
  }
  return word.length > 3 && word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word;
}

/** The words of `text` folded for comparison (apostrophes and quote marks left out, so "I'll" is one word). */
function wordsOf(text: string): string[] {
  return (
    text
      .replace(/['‘’`]/gu, "")
      .toLowerCase()
      .match(WORD) ?? []
  ).slice();
}

/** The content words of `text` in order: the words that are not filler, stemmed. */
function contentOf(words: readonly string[]): string[] {
  return words.filter((word) => !FILLER.has(word)).map(stem);
}

/** Whether `part` is some of `whole`, in its order. */
function inOrder(part: readonly string[], whole: readonly string[]): boolean {
  let at = 0;
  for (const word of part) {
    const found = whole.indexOf(word, at);
    if (found < 0) {
      return false;
    }
    at = found + 1;
  }
  return true;
}

/** A figure: a number, as digits (`stem` has put a number word into them). */
const isFigure = (word: string): boolean => /^\d/u.test(word);

/** A word no restatement may drop: a number, or one that negates or hedges. */
const critical = (word: string): boolean => CRITICAL.has(word) || isFigure(word);

/** Whether the end of `text` leaves its last word open, so the word may yet grow. */
const OPEN_END = /[\p{L}\p{N}]$/u;

/** Where the first sentence of `text` ends (after its stops), and undefined while it has not ended. */
function sentenceEnd(text: string): number | undefined {
  const stop = text.match(STOPS);
  return stop?.index === undefined ? undefined : stop.index + stop[0].length;
}

/**
 * Where the first sentence of `reply` ends, when it only says again what `line` said: its content words are the line's, in the line's order, with every number
 * and every "not" or hedge the line had, and it uses at least `COVERS` of the line's. `final` says the reply is over, so a reply with no stop at all is one
 * sentence. `maybe`: it has not ended and every word of it so far is still the line's, so its start is held back. Undefined cut when it does not restate the line.
 */
export function restatedAt(reply: string, line: string, final: boolean): { readonly cut: number | undefined; readonly maybe: boolean } {
  const none = { cut: undefined, maybe: false };
  const lineWords = wordsOf(line);
  const ownList = contentOf(lineWords);
  const own = new Set(ownList);
  if (own.size === 0) {
    return none;
  }
  const end = sentenceEnd(reply);
  if (end === undefined && !final) {
    return { cut: undefined, maybe: reply.length <= SENTENCE_UNITS && couldRestate(reply, lineWords, ownList) };
  }
  const at = end ?? reply.length;
  const usedList = contentOf(wordsOf(reply.slice(0, at)));
  const used = new Set(usedList);
  if (at > SENTENCE_UNITS || used.size === 0 || !inOrder(usedList, ownList)) {
    return none;
  }
  if (![...own].some((word) => critical(word) && !used.has(word)) && [...own].filter((word) => used.has(word)).length >= COVERS * own.size) {
    return { cut: at, maybe: false };
  }
  return none;
}

/** Whether the start of a sentence still stands to be a restatement of the line: its whole words are the line's, in its order, and its last, if open, may grow into one. */
function couldRestate(start: string, lineWords: readonly string[], ownList: readonly string[]): boolean {
  const words = wordsOf(start);
  const open = OPEN_END.test(start) ? words.pop() : undefined;
  if (!inOrder(contentOf(words), ownList)) {
    return false;
  }
  if (open === undefined) {
    return true;
  }
  const grows = (each: string): boolean => each.startsWith(open);
  return (
    FILLER.has(open) ||
    [...FILLER].some(grows) ||
    lineWords.some(grows) ||
    Object.keys(NUMBER_WORDS).some((word) => grows(word) && lineWords.map(stem).includes(stem(word)))
  );
}
