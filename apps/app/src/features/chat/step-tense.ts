/**
 * A finished step's words in the past: the Work Ledger's running row says what it is doing ("Checking fares on aircanada.com"), and once it is done it
 * says what it did ("Checked fares on aircanada.com"), so a list of checks never reads as work still going on.
 *
 *   doneWords("Reading your travel facts")   // "Read your travel facts"
 *   doneWords("Comparing 3 fares")           // "Compared 3 fares"
 *   doneWords("Home airport YYZ")            // unchanged: no -ing verb leads it
 *
 * A step carries one label, written by your Sylo while it works (present tense, `sylo task step --label`), so the past is made here. Only the leading
 * word moves, only when it is an English "-ing" verb, and only in English: the regular rule (stem + "ed") covers "comparing", "planning", "trying"
 * and the rest; the common irregular ones are listed; a word that only looks like one ("Morning", "Something") is left as it is. Anything else, and
 * every other language, keeps the words it was given: an unchanged label is never wrong, a wrongly changed one would be.
 */

/** Irregular pasts of the verbs a step most often starts with. */
/** Irregular pasts of the verbs a step most often starts with (the regular rule would say "readed", "maked"). */
const IRREGULAR: Readonly<Record<string, string>> = {
  beginning: "began",
  being: "was",
  betting: "bet",
  breaking: "broke",
  bringing: "brought",
  building: "built",
  buying: "bought",
  catching: "caught",
  choosing: "chose",
  cutting: "cut",
  dealing: "dealt",
  digging: "dug",
  doing: "did",
  drawing: "drew",
  driving: "drove",
  eating: "ate",
  falling: "fell",
  feeding: "fed",
  feeling: "felt",
  fighting: "fought",
  finding: "found",
  flying: "flew",
  forgetting: "forgot",
  freezing: "froze",
  getting: "got",
  giving: "gave",
  going: "went",
  growing: "grew",
  hanging: "hung",
  having: "had",
  hearing: "heard",
  hiding: "hid",
  hitting: "hit",
  holding: "held",
  keeping: "kept",
  knowing: "knew",
  laying: "laid",
  leading: "led",
  leaving: "left",
  lending: "lent",
  letting: "let",
  losing: "lost",
  making: "made",
  meaning: "meant",
  meeting: "met",
  paying: "paid",
  putting: "put",
  quitting: "quit",
  reading: "read",
  rebuilding: "rebuilt",
  redoing: "redid",
  remaking: "remade",
  rereading: "reread",
  rewriting: "rewrote",
  riding: "rode",
  rising: "rose",
  running: "ran",
  saying: "said",
  seeing: "saw",
  seeking: "sought",
  selling: "sold",
  sending: "sent",
  setting: "set",
  shaking: "shook",
  shutting: "shut",
  sitting: "sat",
  sleeping: "slept",
  speaking: "spoke",
  spending: "spent",
  splitting: "split",
  spreading: "spread",
  standing: "stood",
  stealing: "stole",
  sticking: "stuck",
  striking: "struck",
  sweeping: "swept",
  swimming: "swam",
  taking: "took",
  teaching: "taught",
  telling: "told",
  thinking: "thought",
  throwing: "threw",
  understanding: "understood",
  undoing: "undid",
  upsetting: "upset",
  waking: "woke",
  wearing: "wore",
  winning: "won",
  writing: "wrote",
};

/** Words ending in "ing" that are not a verb's -ing form where a step's words start ("Morning flights", "Parking near the hotel"): left as they are. */
const NOT_VERBS = new Set([
  "anything",
  "awning",
  "boarding",
  "bring",
  "ceiling",
  "clothing",
  "dining",
  "during",
  "earring",
  "evening",
  "everything",
  "housing",
  "king",
  "lightning",
  "lodging",
  "morning",
  "nothing",
  "offspring",
  "parking",
  "ping",
  "pudding",
  "ring",
  "seating",
  "shipping",
  "sing",
  "something",
  "spring",
  "sting",
  "string",
  "swing",
  "thing",
  "things",
  "timing",
  "wedding",
  "wing",
]);

/**
 * The past of an English "-ing" verb ("comparing" → "compared"), or undefined when `word` isn't one this can say for sure. Lowercase in, lowercase out.
 */
export function pastOf(word: string): string | undefined {
  if (!/^[a-z]{2,}ing$/.test(word)) return undefined;
  if (NOT_VERBS.has(word)) return undefined;
  const irregular = IRREGULAR[word];
  if (irregular !== undefined) return irregular;
  const stem = word.slice(0, -3);
  // a consonant before a final "y" turns it to "ied" (trying → tried, copying → copied); a vowel keeps it (playing → played)
  if (/[^aeiou]y$/.test(stem)) return `${stem.slice(0, -1)}ied`;
  // a stem that ends in a vowel other than y ("seeing" is listed) has no regular past here
  if (/[aeiou]$/.test(stem)) return undefined;
  // stem + "ed" covers the e that -ing dropped (compar|ing → compar|ed) and a doubled consonant (plann|ing → plann|ed)
  return `${stem}ed`;
}

/**
 * A step's words once it's done: its leading "-ing" verb in the past, keeping the label's own capital and everything after the verb. `locale` is the
 * app's language; outside English the words are kept.
 */
export function doneWords(label: string, locale: string): string {
  if (locale !== "en" && !locale.startsWith("en-")) return label;
  const m = /^([A-Za-z]+)(\b.*)$/su.exec(label);
  if (!m) return label;
  const [, first = "", rest = ""] = m;
  const past = pastOf(first.toLowerCase());
  if (past === undefined) return label;
  const capital = first[0] !== undefined && first[0] === first[0].toUpperCase();
  return `${capital ? `${past[0]?.toUpperCase()}${past.slice(1)}` : past}${rest}`;
}
