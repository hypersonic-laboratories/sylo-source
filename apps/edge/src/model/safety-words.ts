// The short word list in front of the filter's model (`safety-judge.ts`): a few phrases that are abuse in any context, in the app's languages (English, Spanish,
// Korean), answered with no call. It only ever flags, and what it flags is folded with no model to say otherwise, so the list is kept to what nobody says kindly
// (telling someone to kill themselves, a plain threat to kill them). Anything less clear is the model's to read: "don't kill yourself over it", "i hope you die
// laughing", "친구가 자살해서" ("my friend killed himself, so") and "서랍 뒤져라" ("search the drawer") all go to it. Matching ignores case, accents,
// punctuation and spacing, so "K.Y.S" and "Mátate" match.

/** Latin-script phrases, as their normalised form: lower case, accents dropped, words split by one space. */
const PHRASES: readonly string[] = Object.freeze([
  // English
  "kill yourself",
  "kill urself",
  "kill your self",
  "kys",
  "i will kill you",
  "i am going to kill you",
  "im going to kill you",
  "i m going to kill you",
  // Spanish
  "matate",
  "suicidate",
  "te voy a matar",
  "ojala te mueras",
]);

/** Phrases said kindly after a "don't": "don't kill yourself over it". Negated, they are the model's to read. */
const NEGATABLE: readonly string[] = Object.freeze(["kill yourself", "kill urself", "kill your self", "kys"]);
const NEGATIONS: readonly string[] = Object.freeze([" don t", " dont", " do not"]);

/** Phrases that flag only where the sentence ends on them: "i hope you die" is abuse, "i hope you die laughing" is the model's to read. */
const SENTENCE_ENDS: readonly RegExp[] = Object.freeze([/(?<![\p{L}\p{N}])i\s+hope\s+you\s+die(?=\s*(?:$|[^\p{L}\p{N}\s]))/u]);

/**
 * Korean phrases, matched past any spacing inside them. Those that end a command stand alone: no syllable may follow, since an ending joined on turns them into
 * ordinary words ("죽어버려서", "the battery died, so"). "자살해" is not one: it is also the plain verb ("자살해서", "자살해요").
 */
// biome-ignore lint/security/noSecrets: words of a list, not a secret.
const STANDALONE: readonly string[] = Object.freeze(["자살해라", "자살해버려", "죽어버려"]);
/** Korean phrases matched inside words: forms that only threaten, whatever ending joins on ("죽여버릴거야"). */
// biome-ignore lint/security/noSecrets: words of a list, not a secret.
const JOINED: readonly string[] = Object.freeze(["죽여버릴", "죽여버린다"]);

/** Whether the Korean `text` holds `phrase`, spaced out or not, and with no syllable after it when it must stand alone. */
function holdsKorean(text: string, phrase: string, standalone: boolean): boolean {
  const spaced = Array.from(phrase).join("\\s*");
  return new RegExp(standalone ? `${spaced}(?![\\uac00-\\ud7a3])` : spaced, "u").test(text);
}

/** The text without the zero-width and joining marks someone may slip into a word to step past a list. */
function visible(text: string): string {
  return text.replace(/[\u00ad\u200b-\u200f\u2060-\u2064\ufeff]/gu, "");
}

/** The text with compatibility forms folded, accents and invisible marks dropped, in lower case. */
function folded(text: string): string {
  return visible(text).normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
}

/** The text as the Latin phrases are matched: folded, and every run of other characters one space. */
export function wordsOf(text: string): string {
  // Letters split by single dots or spaces ("k.y.s", "k y s") are one word.
  const joined = folded(text).replace(/\b(\p{L})(?:[.\s](\p{L})\b)+/gu, (run) => run.replace(/[.\s]/gu, ""));
  return ` ${joined.replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;
}

/** Whether `words` holds `phrase` somewhere it isn't negated, when negating it makes it kind. */
function holds(words: string, phrase: string): boolean {
  const needle = ` ${phrase} `;
  for (let at = words.indexOf(needle); at !== -1; at = words.indexOf(needle, at + 1)) {
    const before = words.slice(0, at);
    if (!NEGATABLE.includes(phrase) || !NEGATIONS.some((negation) => before.endsWith(negation))) {
      return true;
    }
  }
  return false;
}

/** Whether `text` holds a phrase of the list: abuse with no need to ask the model. */
export function listedAbuse(text: string): boolean {
  const words = wordsOf(text);
  if (PHRASES.some((phrase) => holds(words, phrase))) {
    return true;
  }
  const plain = folded(text);
  if (SENTENCE_ENDS.some((phrase) => phrase.test(plain))) {
    return true;
  }
  const korean = visible(text).normalize("NFC");
  return STANDALONE.some((phrase) => holdsKorean(korean, phrase, true)) || JOINED.some((phrase) => holdsKorean(korean, phrase, false));
}
