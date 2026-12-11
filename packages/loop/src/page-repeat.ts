// The repetition rewrite of the second article writer: after the subject's first mention, a sentence that opens with the subject's name opens with
// "It", "The company", "She", "He" or "They" instead, as an encyclopedia refers back. In code, with no model.
//
// A sentence is kept as written when the rewrite would be ambiguous: the sentence before it names another thing of the subject's kind (a second company,
// a second person), or it opens a section (a heading is followed by the name), or the same opener would start two sentences running, or its subject is
// more than the name ("Noor and Desmond"). The pronoun is the one the page's notes give (the outline's, or the person's details for their own page);
// where none is known the page says "they", and a sentence whose verb would not agree with "they" is kept.

export type Pronoun = "he" | "she" | "they";

export interface RepeatSubject {
  /** What the page is: a person, pet, org, project, place, event, decision, work, interest, concept. */
  readonly kind: string;
  /** The names that open a sentence about the subject, longest first: its full name, then a company's first word or a person's first name. */
  readonly names: readonly string[];
  readonly pronoun: Pronoun | undefined;
  /** What the lead calls an organisation or project ("company", "project"), so that "The company" is the lead's own word. */
  readonly noun: string | undefined;
  /** Other names on the page that are things of the subject's kind: a sentence before one is not a safe place for a pronoun. */
  readonly rivals: readonly string[];
}

export interface RepeatSentence {
  text: string;
}

/** The sentences of the document in reading order, each with whether it opens a paragraph and whether it opens a section. */
export interface RepeatPlace {
  readonly sentence: RepeatSentence;
  readonly opensSection: boolean;
}

const ESCAPE = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

const PLURAL_VERB: Record<string, string> = { was: "were", is: "are", has: "have", does: "do", "isn't": "aren't", "wasn't": "weren't", "hasn't": "haven't" };

/** The opener of a sentence about the subject: its name, as the sentence spells it, with a possessive or a link around it. */
function openerOf(text: string, names: readonly string[]): { readonly length: number; readonly possessive: boolean } | undefined {
  for (const name of names) {
    const pattern = new RegExp(
      `^(?:\\[\\[[^\\]|\\n]+\\|)?${ESCAPE(name)}(?:\\]\\])?(?:(?<tail>['’]s?(?![\\p{L}\\p{N}]))|(?!\\s+[\\p{Lu}\\p{N}]))(?![\\p{L}\\p{N}-])`,
      "u",
    );
    const match = text.match(pattern);
    if (match !== null) {
      return { length: match[0].length, possessive: match.groups?.tail !== undefined };
    }
  }
  return undefined;
}

const POSSESSIVE = { he: "His", she: "Her", they: "Their", it: "Its" } as const;
const SUBJECT = { he: "He", she: "She", they: "They" } as const;

/** Whether a sentence names something else of the subject's kind (so that "it" or "she" could be read as that). */
function namesRival(text: string, subject: RepeatSubject): boolean {
  return subject.rivals.some((rival) => new RegExp(`(?<![\\p{L}\\p{N}])${ESCAPE(rival)}(?![\\p{L}\\p{N}])`, "iu").test(text));
}

/** How a sentence that opens with "They" must change its first verb, or undefined when it cannot be told. */
function theyVerb(rest: string): { readonly rest: string } | undefined {
  const verb = rest.match(/^\s+([\p{L}']+)/u)?.[1];
  if (verb === undefined) {
    return { rest };
  }
  // a clause after the first ("They are the CTO and runs the stack") would not agree either, and is not mended here: only a single clause is
  if (/[,;]|\b(?:and|but|or|while|who|which|that|because)\b/iu.test(rest.slice(rest.toLowerCase().indexOf(verb.toLowerCase()) + verb.length))) {
    return undefined;
  }
  const plural = PLURAL_VERB[verb.toLowerCase()];
  if (plural !== undefined) {
    return { rest: rest.replace(verb, plural) };
  }
  // a past tense or a modal agrees with "they"; a present-tense verb with its s does not, and is not mended here
  if (
    /^(?:had|did|could|would|should|will|can|may|might|must|[\p{L}]+ed|[\p{L}]+(?:ought|ught|elt|ent|ept|ook|ode|ame|ew|ave|ade|ilt|ung|ang|old|ead|aw|ew|ot))$/iu.test(
      verb,
    )
  ) {
    return { rest };
  }
  return undefined;
}

const MODIFIED = new Set(
  "team firmware code codebase product platform stack repo repository scheduler roadmap customers office founders cloud service app release releases launch brand name".split(
    " ",
  ),
);

/** "the Bosun HAL" is "its HAL" once the page has named Bosun: the name as a modifier of a noun it owns, not as a subject. */
function itsPart(text: string, subject: RepeatSubject): string {
  let out = text;
  for (const name of subject.names.filter((each) => each.length >= 3)) {
    const pattern = new RegExp(`(?<![\\p{L}\\p{N}])([Tt])he ${ESCAPE(name)} (?=(\\p{Lu}{2,}|\\p{Ll}+)(?![\\p{L}\\p{N}]))`, "gu");
    out = out.replace(pattern, (all: string, the: string, _next: string, offset: number) => {
      const next = out.slice(offset + all.length).match(/^[\p{L}]+/u)?.[0] ?? "";
      if (!(next === next.toUpperCase() || MODIFIED.has(next))) {
        return all;
      }
      return offset === 0 || the === "T" ? "Its " : "its ";
    });
  }
  return out;
}

/**
 * Rewrites, in reading order, each sentence after the subject's first mention that opens with the subject's name. Returns how many it rewrote. The
 * sentences are changed in place.
 */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one pass in reading order; each branch is one reason to keep or to rewrite a sentence
export function rewriteRepeats(places: readonly RepeatPlace[], subject: RepeatSubject): number {
  const person = subject.kind === "person" || subject.kind === "pet";
  const pronoun: Pronoun = subject.pronoun ?? "they";
  // a person the notes give no pronoun is called by name: "They" would be a pronoun nothing supports
  const unnamed = person && subject.pronoun === undefined;
  const nounOf = (): string | undefined => {
    if (person || subject.noun === undefined) {
      return undefined;
    }
    return `The ${subject.noun}`;
  };
  let mentioned = false;
  let rewritten = 0;
  let previous: RepeatSentence | undefined;
  let previousOpener = "";
  for (const place of places) {
    const { sentence } = place;
    if (mentioned && !person) {
      const mended = itsPart(sentence.text, subject);
      rewritten += mended === sentence.text ? 0 : 1;
      sentence.text = mended;
    }
    const opener = openerOf(sentence.text, subject.names);
    if (opener === undefined) {
      const lower = sentence.text.toLowerCase();
      mentioned = mentioned || subject.names.some((name) => lower.includes(name.toLowerCase()));
      previousOpener = "";
      previous = sentence;
      continue;
    }
    if (!mentioned) {
      mentioned = true;
      previousOpener = "";
      previous = sentence;
      continue;
    }
    const rest = sentence.text.slice(opener.length);
    // the name is a modifier of a plural noun ("Sylo apps are packaged ..."), not the subject: "It apps are" is no sentence
    if (/^\s+\p{Ll}+s\s+(?:are|were|is|was|have|has|will|can|must|should|may)\b/u.test(rest)) {
      previousOpener = "";
      previous = sentence;
      continue;
    }
    let replacement: string | undefined;
    const ambiguous = unnamed || previous === undefined || namesRival(previous.text, subject) || /^\s*(?:and\b|,\s*(?:and|or)\b|&)/iu.test(rest);
    if (!ambiguous && place.opensSection) {
      // after a heading a pronoun reads badly: the noun the lead uses ("The company"), or the name
      const noun = person ? undefined : nounOf();
      replacement = noun !== undefined && opener.possessive ? `${noun}\u2019s` : noun;
    } else if (!ambiguous) {
      if (opener.possessive) {
        replacement = POSSESSIVE[person ? pronoun : "it"];
      } else if (person) {
        replacement = SUBJECT[pronoun];
      } else {
        // "It" first, "The company" when "It" has just opened a sentence; two of the same in a row read as a list
        const noun = nounOf();
        replacement = previousOpener === "It" ? noun : "It";
      }
    }
    if (replacement === undefined || replacement === previousOpener) {
      previousOpener = "";
      previous = sentence;
      continue;
    }
    let tail = rest;
    if (!opener.possessive && pronoun === "they" && person) {
      const verb = theyVerb(rest);
      if (verb === undefined) {
        previousOpener = "";
        previous = sentence;
        continue;
      }
      tail = verb.rest;
    }
    sentence.text = `${replacement}${tail}`;
    rewritten += 1;
    previousOpener = replacement;
    previous = sentence;
  }
  return rewritten;
}
