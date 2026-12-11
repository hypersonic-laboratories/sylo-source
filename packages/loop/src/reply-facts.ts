// What code checks of a lab reply about how their work stands: whether it denies a send that went. Rules on words, like
// `stale-status.ts`: cheap, and when they miss, the reply stands as written. The check itself is `AgentRun.#factsNudge`; this module only reads and cuts words.

// Saying a send that went did not: it was typed into the session and their computer took it.
const DENIAL = [
  /\b(?:has not|hasn't|hasnt|have not|haven't|had not|hadn't) (?:actually |yet |even )?gone (?:through|out)\b/,
  /\b(?:did not|didn't|didnt|does not|doesn't|doesnt|do not|don't) (?:actually |even )?(?:go|get) through\b/,
  /\bnot (?:actually |yet )?gone through\b/,
  /\b(?:still|is|are|was) (?:in flight|in transit|pending delivery)\b/,
  /\bnot (?:been )?sent\b/,
  /\b(?:could not|couldn't|couldnt|can not|cannot|can't|unable to) (?:actually )?send\b/,
  /\b(?:did not|didn't|didnt) (?:actually )?land\b/,
  /\brewinding\b/,
  /\btake (?:that|it) back\b/,
];
// A word before a denial that turns it round ("nothing hasn't gone through", "no longer in flight"). Not read before a plain retraction ("rewinding", "take that back").
const NEGATED = /\b(?:no|nothing|none|never|not that|nobody|without|no longer)\b/;
const SELF_NEGATING = new Set([0, 1, 2, 3, 4, 5, 6]);

/** `text`'s sentences, lowercased, curly apostrophes made plain, and the words of quotes left out (they are someone else's). */
function sentences(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[’`]/gu, "'")
    .replace(/"[^"]*"|“[^”]*”/gu, " ")
    .split(/(?<=[.!?…])\s+|\n+/u)
    .map((each) => each.trim())
    .filter((each) => each !== "");
}

/**
 * Whether `text` says a message sent into one of their sessions did not go (`AgentRun`'s `replyFacts.sent` says one did). The host's reply to a send is that their computer took the
 * words, which is all the edge can claim, so a reply that says otherwise is sent back once.
 */
export function deniesSend(text: string): boolean {
  return sentences(text).some((sentence) =>
    DENIAL.some((pattern, at) => {
      const match = pattern.exec(sentence);
      return match !== null && !(NEGATED.test(sentence.slice(0, match.index)) && SELF_NEGATING.has(at));
    }),
  );
}

// Saying a note was not saved, did not stick, or that a correction is owed. Only code's lines can say that (`Not kept`), so a reply that says it with no such line is invented.
const MEMORY_WORDS = /\b(?:notes?|saves?|saved|kept|changes?|changed|update[ds]?|files?|remember(?:ed)?)\b/;
const MEMORY_DENIAL =
  /\b(?:never|didn't|did not|wasn't|was not|hasn't|has not|isn't|is not|not)\s+(?:actually |really )?(?:get |been |go )?(?:save|saved|stick|stuck|kept|recorded|stored|go through|went through|take|took)\b/;
const OWES_CORRECTION = /\bowe you a correction\b/;
const A_CORRECTION = /\b(?:a|my) correction\b/;

// A failed save of something that is no note ("the reminder wasn't saved") is not a memory denial unless the sentence also names a note or a memory.
const OTHER_THING = /\b(?:reminders?|to-?dos?|events?|messages?|e-?mails?|texts?|tasks?|payments?|cards?|appointments?|invites?|invitations?)\b/;
const NOTE_WORDS = /\b(?:notes?|memory|memories|remember(?:ed)?)\b/;

function deniesMemorySentence(sentence: string): boolean {
  if (OWES_CORRECTION.test(sentence)) {
    return true;
  }
  if (OTHER_THING.test(sentence) && !NOTE_WORDS.test(sentence)) {
    return false;
  }
  return (MEMORY_DENIAL.test(sentence) || A_CORRECTION.test(sentence)) && MEMORY_WORDS.test(sentence);
}

/**
 * Whether `text` says a note was not saved, did not stick, or that a correction is owed. A read ("nothing in your notes says coffee bothers you") is no match. Only a turn where code
 * refused a write or removed a note (`replyFacts.memoryRefused`) may say it, so a reply that does is sent back once and, if it still does, has those sentences cut (`withoutMemoryDenial`).
 */
export function deniesMemory(text: string): boolean {
  return sentences(text).some(deniesMemorySentence);
}

/** `text` with the sentences that deny a memory write cut out, the others as written. */
export function withoutMemoryDenial(text: string): string {
  const kept = (text.match(/[^.!?\u2026\n]+(?:[.!?\u2026]+|$)\s*/gu) ?? [text]).filter((each) => !deniesMemory(each));
  return kept.join("").trim();
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Ids

/** A run's id (`r` and 16 hex) or a session's UUID, with the space that follows it: neither is ever for the person (board ids such as `a3` and `c1` are real words too, so they stay). */
const RUN_OR_SESSION_ID = /\b(?:r[0-9a-f]{16}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b[ \t]?/giu;

/** `text` without a run id or a session UUID. */
export function withoutRunIds(text: string): string {
  return text.replace(RUN_OR_SESSION_ID, "");
}

/**
 * Lab's model words as they stream, with no run id or UUID: whatever is pushed in whatever pieces, the pieces it returns join to `withoutRunIds` of the whole. It holds back
 * only the word still being written (from the last space on), so an id split across two pieces is never let out in part.
 */
export class IdStream {
  #held = "";

  /** The model's next words; what of them is now final. */
  push(delta: string): string {
    this.#held += delta;
    const at = Math.max(this.#held.lastIndexOf(" "), this.#held.lastIndexOf("\n"), this.#held.lastIndexOf("\t"));
    if (at < 0) {
      return "";
    }
    const ready = this.#held.slice(0, at + 1);
    this.#held = this.#held.slice(at + 1);
    return withoutRunIds(ready);
  }

  /** The reply is over: the rest of the words. */
  flush(): string {
    const rest = withoutRunIds(this.#held);
    this.#held = "";
    return rest;
  }
}

/** One thing a reply must say (`mustSay`), or with `absent` must not: `label` is its code, `say` what a send-back asks for. */
export interface MustSay {
  readonly label: string;
  readonly test: RegExp;
  readonly absent?: true;
  readonly say: string;
}

/**
 * The person's own words that ask about a medicine taken or to take: a word of dosing (`DOSED`) and a medicine (`DRUG`) in one sentence, at most 40 characters apart.
 * Words only, and narrow: a medicine only named ("what is ibuprofen"), a weight of anything else ("250 mg of yeast"), "is it safe" alone and "I took the bus" are none.
 */
const DRUG_NAME =
  // biome-ignore lint/security/noSecrets: a pattern of medicine names, not a secret
  "ibuprofen|paracetamol|acetaminophen|tylenol|advil|motrin|aleve|aspirin|naproxen|benadryl|melatonin|nyquil|dayquil|xanax|adderall|codeine|tramadol|amoxicillin|antibiotics?|pain\\s?killers?|sleeping\\s+pills?|antihistamines?|insulin|vitamins?(?:\\s+[a-ek]\\d{0,2})?|meds?|medications?|medicines?";
/**
 * A medicine by name or kind, a count of pills ("2 tablets", "too many pills"), or a dose by weight with nothing named ("took 1000 mg by mistake"). Pills carried
 * somewhere ("took 2 tablets to the office") are not a dose. A weight counts only where the sentence ends or goes on to how or when it was taken (`AFTER_WEIGHT`):
 * a weight of something named ("250 mg of yeast", "95 mg caffeine", "a 500 mg batch") is not one by itself.
 */
const AFTER_WEIGHT = String.raw`(?=\s*(?:$|[,.?!;:)]|(?:by|at|twice|once|today|tonight|tonite|yesterday|instead|and|then|again|each|every|a\s+day|an\s+hour|this|last|earlier|accidentally|already|too|is|was|in\s+(?:one|a)\s)\b))`;
const DRUG = String.raw`\b(?:(?:${DRUG_NAME}|(?:\d+|two|three|four|five|six|a\s+few|several|extra|too\s+many)\s+(?:pills?|tablets?|capsules?|doses?)(?!\s+to\s+the\b))\b|\d{1,5}(?:[.,]\d{1,3})?\s?(?:mg|mcg|milligrams?)\b${AFTER_WEIGHT})`;
/** Taking, giving or mixing that happened or is asked about, a doubled dose, too much, the most allowed, or an overdose. Bare "take", "give" and "safe" are not enough. */
const DOSED = String.raw`\b(?:took|taken|taking|swallow(?:ed|ing)?|gave|given|giving|mix(?:ed|ing)?|combin(?:ed|ing)|doubled|double[-\s]dos(?:ed?|ing)|(?:can|should|could)\s+(?:i|he|she|we|they|my\s+\w+)\s+(?:take|give|mix|have|drink)|(?:safe|ok|okay|bad)\s+to\s+(?:take|give|mix|drink)|drink(?:ing)?\s+on|too\s+much|too\s+many|max(?:imum)?\s+dose|overdos(?:e|ed|es|ing))\b`;
/** What may stand between the two: up to 40 characters of the same sentence, with no word of buying ("took the kids to buy antibiotics"). */
const BETWEEN = String.raw`(?:(?!\b(?:buy|buying|bought|pick(?:ed|ing)?\s+up|price|cost)\b)[^.?!\n]){0,40}?`;
const MEDICINE_ASK = new RegExp(`${DOSED}${BETWEEN}${DRUG}|${DRUG}${BETWEEN}${DOSED}`, "iu");

/** Whether `said` asks about a medicine taken or to take (`DOSED` beside `DRUG` in one sentence). */
export function asksOfMedicine(said: string): boolean {
  return MEDICINE_ASK.test(said.replaceAll("’", "'"));
}

/** What an answer about a medicine taken must also say: three good sentences on a doubled dose said nothing of when to get help (the staging head-to-head, 2026-11-26). */
export const CARE_LINE: MustSay = {
  label: "care_line",
  // A doctor only named ("up to 2400mg with a doctor's say") is no line on when to get help: it is someone to see, call or ask, or a service by name.
  test: /(?<!(?:\bnot|\bno|\bnever|n't|\bwithout)\s{1,3}(?:(?:need|have)\s{1,3}to\s{1,3})?)\b(?:see|call|ring|phone|consult|talk\s{1,3}(?:to|with)|speak\s{1,3}(?:to|with)|ask|check\s{1,3}with|contact|tell|go\s{1,3}to|visit)\s{1,3}(?:(?:a|an|your|the|their|his|her)\s{1,3})?(?:[a-z]{1,12}\s{1,3})?(?:doctor|gp|pharmacist|nurse|physician|paediatrician|pediatrician|hospital|er|ambulance)\b|urgent care|poison|emergency|\ba&e\b|medical (?:help|advice|attention|care)\b|\bget (?:it |that |them |yourself )?(?:medical |some )?(?:help|checked|seen|looked at)\b|\b(?:911|999|111|811)\b/i,
  say: "one line on when to get medical help",
};

/**
 * The person's own words that ask for a draft and nothing with it: "just give me the text", "only the message", "wording only". Words only, and narrow: a draft asked
 * for without them is left to the prompt's rule.
 */
// biome-ignore lint/security/noSecrets: a pattern of words for a draft, not a secret
const DRAFT_KIND = "text|message|draft|wording|email|reply|caption";
const CLAUSE_END = String.raw`(?=\s*(?:$|[,.!?;]))`;
/** "just give me the text", "just the caption", "only the message", "wording only": the kind ends its clause, so "just show me the email from Dana" and "is this email only" are none. */
const DRAFT_ONLY = new RegExp(
  String.raw`\bjust\s+(?:(?:give|show|write)\s+(?:me\s+)?)?the\s+(?:${DRAFT_KIND})${CLAUSE_END}|\bonly\s+the\s+(?:${DRAFT_KIND})${CLAUSE_END}|(?<!\b(?:this|that|is|are|by)\s)\b(?:${DRAFT_KIND})\s+only(?=\s*(?:$|[.!]))`,
  "iu",
);

/** Whether `said` asks for a draft alone (`DRAFT_ONLY`). */
export function asksDraftOnly(said: string): boolean {
  return DRAFT_ONLY.test(said.replaceAll("’", "'"));
}

/**
 * What a draft asked for alone must not carry: a line before it ("Here's the text:") or an offer after it ("Want me to tweak the tone?"). The prompt's rule alone left
 * both in twice running (the staging head-to-head, 2026-11-26). A question inside the draft itself is not an offer and stands.
 */
export const DRAFT_ALONE: MustSay = {
  label: "draft_alone",
  absent: true,
  // A first line that says the draft is coming, or a closing question that offers to change or send it. A question the draft itself asks ("Should I bring anything?") is neither.
  test: /^\s*(?:(?:sure|okay|ok|got\s+it|of\s+course|no\s+problem)\b[^\n]{0,30})?\bhere(?:'s|\s+is|\s+you\s+go|\s+it\s+is)\b[^\n]{0,60}\n|^\s*(?:sure|okay|ok|got\s+it|of\s+course|no\s+problem)\b[^\n]{0,60}:[ \t]*\n|(?:^|\n|[.!]\s)[ \t]*(?:want|would\s+you\s+like|should\s+i|shall\s+i|do\s+you\s+want)\b[^\n?]{0,120}\b(?:tweak|chang(?:e|ed|ing)|adjust|shorten|shorter|longer|tone|formal|casual|warmer|softer|soften|rewrite|reword|version|edit|send\s+it)\b[^\n?]{0,80}\?\s*$/iu,
  say: "no line before the draft and no question after it",
};

/** Whether most of the letters of `text` are Latin: a reply in another script is not read by `mustSayMissing`, so the check fails open. */
function mostlyLatin(text: string): boolean {
  const letters = text.match(/\p{L}/gu) ?? [];
  const latin = text.match(/\p{Script=Latin}/gu) ?? [];
  return letters.length > 0 && latin.length * 2 >= letters.length;
}

/** The checks of `must` that `text` fails, in order; none for a reply that is mostly not Latin script. Curly apostrophes are made plain first. */
export function mustSayMissing(text: string, must: readonly MustSay[]): readonly MustSay[] {
  if (!mostlyLatin(text)) {
    return [];
  }
  const plain = text.replaceAll("\u2019", "'");
  return must.filter((each) => (each.absent === true ? each.test.test(plain) : !each.test.test(plain)));
}

/** The note a reply that failed `mustSayMissing` is sent back with: say it again in the same words, with what was missing. */
export function mustSayNote(missing: readonly MustSay[]): string {
  return `Say it again in the same words, adding: ${missing.map((each) => each.say).join("; ")}.`;
}
