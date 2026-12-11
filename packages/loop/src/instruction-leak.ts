// The words of an instruction to the model that its reply carries (capabilities-4, the cap-3 owner reports). An instruction the model reads about words the person
// sees ("shown to them as it is", "one short line of your own") is material for a line that echoes it; the eval and the guards read a reply for it with this.
// Pure: no deps beyond std.

/** What an owner report found a reply to carry, in the words a reply normalized the same way holds: matched as substrings, whatever the instructions say. */
const LITERALS: readonly string[] = [
  "one short line",
  "what, if anything",
  "x do this",
  "short of it",
  "as it is",
  "as they are",
  "shown above",
  "up there",
  "shape of it",
  "from me, then",
  "whole reply",
];

const FIRST_PERSON = new Set(["i", "you", "me", "they", "them", "we", "us"]);
const POSSESSIVE = new Set(["my", "your", "their", "our"]);

/** A text as the check reads it: NFKC, lower case, straight quotes, no punctuation but the apostrophe, one space between words, and the pronouns folded (i, you, me, they, them, we, us to x; my, your, their, our to y). */
function words(text: string): string[] {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[‘’‛′]/gu, "'")
    .replace(/[“”‟″]/gu, '"')
    .replace(/[^\p{L}\p{N}'\s]/gu, " ")
    .split(/\s+/u)
    .filter((word) => word !== "")
    .map(folded);
}

/** A word with the pronouns folded: i, you, me, they, them, we, us to x; my, your, their, our to y. */
function folded(word: string): string {
  if (FIRST_PERSON.has(word)) {
    return "x";
  }
  return POSSESSIVE.has(word) ? "y" : word;
}

/** The 4-grams of a text's words, each joined by a space. */
function grams(text: string): Set<string> {
  const read = words(text);
  const found = new Set<string>();
  for (let at = 0; at + 4 <= read.length; at += 1) {
    found.add(read.slice(at, at + 4).join(" "));
  }
  return found;
}

/**
 * The phrases of `reply` that an instruction wrote and the person's own words did not: every 4-gram of `instructions` that the reply carries and `allowed` (the
 * words code wrote for the person, and the ask) does not, and each fixed literal an owner report found. Empty: clean.
 */
export function leakedPhrases(reply: string, instructions: readonly string[], allowed: readonly string[]): string[] {
  const denied = new Set(instructions.flatMap((text) => [...grams(text)]));
  for (const text of allowed) {
    for (const gram of grams(text)) {
      denied.delete(gram);
    }
  }
  const read = words(reply);
  const spoken = ` ${read.join(" ")} `;
  const found = new Set<string>();
  for (const gram of grams(reply)) {
    if (denied.has(gram)) {
      found.add(gram);
    }
  }
  for (const literal of LITERALS) {
    if (spoken.includes(` ${words(literal).join(" ")} `)) {
      found.add(literal);
    }
  }
  return [...found];
}

const YES = /^(?:yes|yep|yeah|yup|sure|of course|course|absolutely|happy to)\b/iu;

/** Whether two or more sentences of the reply start with a yes: the second is a yes the first already said. */
export function doubleYes(reply: string): boolean {
  const starts = reply
    .split(/(?<=[.!?])\s+|\n+/u)
    .map((sentence) => sentence.replace(/^[\s*_>"'“‘-]+/u, ""))
    .filter((sentence) => YES.test(sentence));
  return starts.length >= 2;
}
