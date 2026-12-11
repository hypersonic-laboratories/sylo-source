// The lines a question turn reads, and the reader's age that sets one of them. A turn whose intake plan holds only questions is told to answer now,
// and a refused look-up is told what to do instead; the words are ours, never a pattern over the person's.

/** What a question turn whose plan said it needs no look-up is told if it runs a command anyway (`Turns.#startRun`): the gate refuses it with this line. */
export const QUESTION_NO_LOOKUP = "Answer from what you know; this question needs no command.";

/** Lab's refusal of a look-up in a no-look-up question turn: the plan can label a stated preference a question, and a model told only "no command" never keeps it. */
export const LAB_QUESTION_NO_LOOKUP =
  "No look-up is needed: answer from what you know. What they told you to keep (a preference, a fact about them) still goes in with sylo note add, and their details with sylo details add.";

/**
 * What a turn reads when the intake call gave no plan, twice or by timing out: its ask was not sorted before it, so code says how the sorting would have gone. Read only
 * on that outcome (`Turns.#startRun`), never otherwise.
 */
export const UNSORTED_ASK_ROUTE =
  "Their ask was not sorted before you: a page or doc to make and keep, or something to do on sites, forms or code, or a comparison across sources, is started with sylo task start (--page for a page) before anything else; a question is answered here.";

/**
 * What a question turn reads beside the person's words: write the answer now. Without it the model computes a worked example with a command before it writes, which
 * is about five seconds more before the first word. Read only on a turn the plan compile called a question (`TurnCheckpoint.questionTurn`), never worked out from words.
 */
export const QUESTION_TURN_ANSWER_FIRST =
  "They want to know. Answer now, in about three sentences unless they ask for more. For where a word or saying comes from, its history, a date, a figure or a quote, run sylo web search first, always, and answer from what it finds. For anything else, if you are sure write it from what you know; if you are not, search first. Never say you don't know or have no source without having searched. Run a command first for a figure you can't know without one (today's weather, a price now, the time somewhere); never work out a total or conversion from a figure you read yourself: sylo calc eval does it, said once. A worked example is written, not computed.";

/** What a question turn also reads when the person's words say who reads the answer is a child (`readerIsChild`): the staging head-to-head of 2026-11-26 answered "I'm 12" in six adult paragraphs. */
export const CHILD_READER_LINE = "Their reader is a child: a few short sentences, everyday words, one small example, no offer after.";

const AGE_WORDS: Readonly<Record<string, number>> = { three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
const AGE = String.raw`(\d{1,2}|${Object.keys(AGE_WORDS).join("|")})`;
/** "like I'm 5", "as if I am ten", "eli5": the ask itself says the age to write for. */
const CHILD_LIKE = new RegExp(String.raw`\b(?:(?:like|as if|as though|pretend)\s+i(?:'m|\s+am|m)\s+(?:a\s+)?${AGE}|eli\s?(\d{1,2}))\b`, "iu");
/** An ask to explain, which an age said beside it must come with: "I'm 12 minutes late" and "my 12 year old's school called" ask for no explanation. */
const EXPLAIN_ASK =
  /\b(?:explain|describe|teach|tell\s+(?:me|us|him|her|them)|simplify|break\s+(?:it|this|that)\s+down|how\s+(?:do|does|did|is|are)|what(?:'s|\s+is|\s+are)|why\s+(?:do|does|did|is|are))\b/iu;
/** "I'm 12" as an age: the number ends the clause or is followed by "years old", never by a unit ("12 minutes"), more words ("I'm 10 and my flight leaves") or more digits. */
const CHILD_SELF = /\bi(?:'m|\s+am|m)\s+(?:only\s+|just\s+)?(\d{1,2})(?=\s*(?:$|[,.!?;)]|years?\s+old\b|y\/?o\b))/imu;
/** "explain taxes to my 9 year old", "describe it for a 10-year-old": the reader, named after "for" or "to" in the clause of a word that asks to explain. A gift, a school or a dose for a child is not one. */
const CHILD_OTHER =
  /\b(?:explain|describe|teach|simplify|break\b[^,.?!;\n]{0,40}?\bdown)\b[^,.?!;\n]{0,200}?\b(?:for|to)\s+(?:a|an|my|our|the)\s+(\d{1,2})[-\s]?(?:years?[-\s]old|yr[-\s]old|y\/?o)\b/iu;
/** The oldest reader the child line is read for. */
const CHILD_MAX_AGE = 15;

/** Whether the person's words say the answer is for a child under 16, themselves or someone they name: an age with an ask to explain, or the "like I'm 5" form. Words only, so a miss leaves the answer as it was. */
export function readerIsChild(said: string): boolean {
  const plain = said.replaceAll("\u2019", "'");
  const found = plain.match(CHILD_LIKE) ?? (EXPLAIN_ASK.test(plain) ? (plain.match(CHILD_SELF) ?? plain.match(CHILD_OTHER)) : null);
  // the one group that matched: an age in digits or in a word
  const word = found?.slice(1).find((group: string | undefined) => group !== undefined);
  const age = word === undefined ? 0 : (AGE_WORDS[word.toLowerCase()] ?? Number(word));
  return age >= 1 && age <= CHILD_MAX_AGE;
}
