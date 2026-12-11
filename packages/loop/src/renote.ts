// A turn that notes a fact its own words say nothing of, that one earlier message of the person's said, and that the person's notes hold already, is
// noting the history again. It is refused, in words that are true (the note that holds it is named), and only when every one of these holds:
//   (a) a note of the person's already says exactly this (`heldBy`): the same words as written, in the same order, filler aside. It is looked for in
//       the store, never assumed from a sweep that may not have run, and a note that differs by any word (the opposite, an earlier time, a name, a
//       figure, a modifier) or by the order of the words is not that note;
//   (b) the words come almost entirely from one single earlier message of theirs, not from the turn's new messages or from Sylo's question they
//       answer, which are part of the turn, and that message is not a long pasted text;
//   (c) the turn's new messages are not a request to remember or save, not a correction, and not a reply pointing back at a message.
// A note in a script written without spaces (Chinese, Japanese, Thai and the like) is never judged: its words cannot be told apart by this check,
// so refusing it could only lose a note.

import { groundingForm } from "./extract.ts";
import type { Heard } from "./store.ts";

/** What a turn's note can rest on: the person's messages it answers, the context they answer, and their earlier messages of the conversation. */
export interface Said {
  /** The person's messages the turn answers, in order. */
  readonly answered: readonly string[];
  /**
   * Those same messages with how each came to be (typed, dictated or tapped): the label of a tapped option is words the work that asked wrote and a page may
   * have steered, so only intake's origin decides whose words they are. Absent where a caller makes no such difference.
   */
  readonly heard?: readonly Heard[];
  /** What those messages answer or point back at: Sylo's message just before them, and the words quoted by a reply. Part of the turn. */
  readonly context: readonly string[];
  /** The person's earlier messages of the conversation, one each, newest last. */
  readonly earlier: readonly string[];
  /** Those earlier messages with how each came to be, as `heard` has the answered ones: `wordsOfTheirOwn` over both is the one reading of their own words. */
  readonly heardEarlier?: readonly Heard[];
  /** What those messages quote or point back at, as stored (Markdown): the quote of a reply and of a message that opens with one, apart from Sylo's question in `context`. */
  readonly quoted?: readonly string[];
  /** Whether one of the answered messages was dictated: only the messages the turn answers count, never an earlier one. */
  readonly dictated?: boolean;
  /** Whether one of the answered messages carries a picture, which a value may have been read from (a file is words, and lends none). */
  readonly pictured?: boolean;
  /** Whether one of the answered messages is a reply to a message (a pointing back). */
  readonly replying?: boolean;
}

// Words too common to say what a fact is about.
const COMMON: ReadonlySet<string> = new Set([
  ...["you", "your", "yours", "the", "and", "are", "was", "were", "for", "with", "that", "this", "have", "has", "had", "not", "but", "his", "her"],
  ...["she", "him", "its", "our", "their", "they", "them", "what", "when", "who", "from", "into", "than", "then", "been", "about", "just", "very"],
  ...["now", "also", "too", "all", "can", "will", "would", "any", "one", "out", "get", "got", "like", "really", "some", "new", "has", "did", "does"],
  ...["yes", "yeah", "please", "thanks", "thank", "okay", "sure", "got", "let", "make", "need", "want", "know", "think", "going", "still", "much"],
]);

/** The fewest words of their own the turn's new messages and their context need for a note to be judged by them. */
const OWN_WORDS = 2;
/** The fewest new words a note must add to be judged: under this there is too little to tell. */
const ADDED_WORDS = 3;
/** Of what a note adds, the new messages and their context may say less than a third. */
const OWN_SHARE = 3;
/** Of what a note adds, one earlier message must say at least this many in four ("almost entirely"). */
const ONE_MESSAGE_IN_FOUR = 3;
/** An earlier message of more words than twice the note's plus this is a pasted text, not the message a note came from. */
const PASTE_SLACK = 4;
/** The fewest words, beyond the filler, two notes need for one to be said to repeat the other. */
const WORDS_TO_COMPARE = 3;

// A script written with no space between words.
const UNSPACED = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Thai}\p{sc=Lao}\p{sc=Khmer}\p{sc=Myanmar}]/u;

// A request to keep a thing: "save that", "remember what I told you", "note what I said", "did you get that down", "you forgot", in the languages of the
// people who use Sylo. Wide on purpose: a request missed is a note lost, a request found where there was none only lets a note through.
const REMEMBER =
  /\b(remember|remind|forget|forgot|forgotten|save|saved|saving|jot|notes?|noted|noting|record|write|written|keep|kept|store|stored|track|memor\w*|add (?:that|this|it|them)|put (?:that|this|it|them)|log (?:that|this|it)|get (?:that|this|it) down|recuerd\w*|guarda\w*|anota\w*|apunta\w*|olvid\w*|n'?oublie\w*|souvien\w*|retiens|enregistr\w*|notier\w*|merk\w*|speicher\w*|vergiss\w*)\b|기억|저장|메모|노트|잊|적어|기록|넣어|覚え|忘れ|メモ|記録|保存|记住|记得|记下|笔记|保存|记录|忘/iu;
// A correction: the person says what was noted is wrong, or says it differently.
const CORRECTION =
  /\b(wrong|incorrect|mistake|mistaken|actually|correct\w*|fix\w*|instead|i meant|not (?:\w+ ){0,3}but|that'?s not|isn'?t (?:right|true)|no longer|change\w*|update\w*|rather|sorry|oops|typo)\b|틀렸|틀린|아니야|아닌데|아니라|수정|고쳐|정정|잘못|바꿔|間違|違|错|不对|改/iu;

/**
 * The words a text says, stemmed to their first four letters so "work", "works" and "worked" are one: no case, accent or apostrophe, none of
 * the common words, none shorter than three letters (a figure of any length stays).
 */
export function wordsOf(text: string): Set<string> {
  const found =
    groundingForm(text)
      .replaceAll(/['’]/gu, "")
      .match(/[\p{L}\p{N}]+/gu) ?? [];
  const words = found.filter((word) => /\p{N}/u.test(word) || (Array.from(word).length >= 3 && !COMMON.has(word)));
  return new Set(words.map((word) => (/\p{N}/u.test(word) ? word : Array.from(word).slice(0, 4).join(""))));
}

/** Whether the turn's new messages ask for something to be kept, or say what was noted is wrong, or point back at a message. */
export function asksToKeep(said: Said): boolean {
  return said.replying === true || said.answered.some((message) => REMEMBER.test(message) || CORRECTION.test(message));
}

/**
 * The note that holds the words a turn's note adds, when it is the history noted again; undefined when the note is to be kept. `text` is the note's
 * words; for a change, `was` is the words it had, so (b) judges only what it adds, and (a) is asked of the whole new text. `kept` are the person's notes
 * that could hold them (never the one being changed, none they marked sensitive or short-lived, none an import brought in), as their texts.
 */
export function alreadyNoted(said: Said, text: string, kept: readonly string[], was?: string): readonly string[] | undefined {
  if (UNSPACED.test(text) || asksToKeep(said)) {
    return undefined;
  }
  const own = new Set<string>();
  for (const message of [...said.answered, ...said.context]) {
    for (const word of wordsOf(message)) {
      own.add(word);
    }
  }
  if (own.size < OWN_WORDS) {
    return undefined;
  }
  const had = was === undefined ? new Set<string>() : wordsOf(was);
  const adds = [...wordsOf(text)].filter((word) => !had.has(word));
  if (adds.length < ADDED_WORDS || adds.filter((word) => own.has(word)).length * OWN_SHARE >= adds.length) {
    return undefined;
  }
  const fromOne = said.earlier.some((message) => {
    const words = wordsOf(message);
    return words.size <= 2 * adds.length + PASTE_SLACK && adds.filter((word) => words.has(word)).length * 4 >= adds.length * ONE_MESSAGE_IN_FOUR;
  });
  if (!fromOne) {
    return undefined;
  }
  return heldBy(text, kept);
}

// Little words that carry no fact of their own. Every other word counts as it is written: a tense ("worked"), a name ("Maria", "Marianne"), a figure.
const FILLER: ReadonlySet<string> = new Set([
  "a",
  "an",
  "the",
  "you",
  "your",
  "yours",
  "of",
  "to",
  "that",
  "it",
  "its",
  "is",
  "are",
  "and",
  "has",
  "have",
  "now",
  "just",
  "also",
]);
// The words of a note as it is written, in order, for telling two notes apart: no case or accent, a negation ending ("doesn't") as "not", none of the filler.
function writtenWords(text: string): string[] {
  const found =
    groundingForm(text)
      .replaceAll(/['’]/gu, "")
      .match(/[\p{L}\p{N}]+/gu) ?? [];
  return found.filter((word) => !FILLER.has(word));
}

/**
 * The note that already says exactly this: the same words as they are written, in the same order, but for filler ("You work at Lumen." and "You work at
 * Lumen now." are one note). A different tense ("worked"), name ("Maria" for "Marianne"), figure, word order, one more word at all (a modifier, "late",
 * "might", "no") or a note built from the words of several notes is a different fact, held by no one. Undefined when no note says it.
 */
export function heldBy(text: string, kept: readonly string[]): readonly string[] | undefined {
  const words = writtenWords(text);
  if (words.length < WORDS_TO_COMPARE) {
    return undefined;
  }
  const holder = kept.find((note) => {
    const held = writtenWords(note);
    return held.length === words.length && held.every((word, index) => word === words[index]);
  });
  return holder === undefined ? undefined : [holder];
}
