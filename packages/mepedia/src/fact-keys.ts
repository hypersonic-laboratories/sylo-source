// A fact's key names the kind of fact. It never carries the fact.
//
// Surfaces that show keys without values (the per-turn index of what each page holds) rely on a key being a kind: `allergy` on your page
// says there is something to read and nothing that could be wrongly put on your brother. A key like `severe_allergy_shellfish` IS the value,
// and showing it leaks the value into a turn about somebody else. So for the facts whose values are personal (health, diet, faith, a
// birthday, a home) a key that names its value is rewritten into the kind plus the value:
//
//   [fact severe_allergy_shellfish]: <true>  ->  [fact allergy]: <shellfish (severe)>
//   [fact is_vegetarian]: <yes>              ->  [fact diet]: <vegetarian>
//   [fact lives_in_london]: <true>           ->  [fact based_in]: <London>
//
// It rewrites rather than refuses because the meaning is unambiguous: nothing is invented, and every word of the key that was not the kind
// or a function word lands in the value. A key outside the vocabulary is left as written; `indexKey` is the backstop for those.

interface FactKind {
  readonly key: string;
  /** A kind somebody holds several of at once (allergies, medications): an addition joins the list. */
  readonly list: boolean;
  /** Values that are names (places, dates), so words taken from the key are capitalised. */
  readonly titled: boolean;
}

const kind = (key: string, options: { list?: boolean; titled?: boolean } = {}): FactKind => ({
  key,
  list: options.list ?? false,
  titled: options.titled ?? false,
});

const ALLERGY = kind("allergy", { list: true });
const INTOLERANCE = kind("intolerance", { list: true });
const DIET = kind("diet");
const MEDICATION = kind("medication", { list: true });
const CONDITION = kind("condition", { list: true });
const RELIGION = kind("religion");
const BIRTHDAY = kind("birthday", { titled: true });
const BASED_IN = kind("based_in", { titled: true });

const KINDS: ReadonlyMap<string, FactKind> = new Map([ALLERGY, INTOLERANCE, DIET, MEDICATION, CONDITION, RELIGION, BIRTHDAY, BASED_IN].map((k) => [k.key, k]));

function words(text: string): ReadonlySet<string> {
  return new Set(text.split(/\s+/).filter((word) => word !== ""));
}

function wordsTo(target: FactKind, text: string): [string, FactKind][] {
  return [...words(text)].map((word) => [word, target]);
}

/** Words that NAME a kind: a key made of one of these and nothing else is the kind, however it is spelled. */
const KIND_HEADS: ReadonlyMap<string, FactKind> = new Map([
  ...wordsTo(ALLERGY, "allergy allergies allergic anaphylaxis anaphylactic"),
  ...wordsTo(INTOLERANCE, "intolerance intolerances intolerant"),
  ...wordsTo(DIET, "diet dietary diets"),
  ...wordsTo(MEDICATION, "medication medications meds medicine medicines prescription prescriptions"),
  ...wordsTo(CONDITION, "condition conditions diagnosis diagnosed disorder disease illness"),
  ...wordsTo(RELIGION, "religion religious faith"),
  ...wordsTo(BIRTHDAY, "birthday birthdate dob"),
  ...wordsTo(BASED_IN, "lives-in living-in resides-in based-in"),
]);

/** Words that are VALUES of exactly one kind, so a key made of one names the kind by implication: `is_vegan` is a diet. */
const KIND_VALUES: ReadonlyMap<string, FactKind> = new Map([
  ...wordsTo(
    DIET,
    "vegetarian vegan pescatarian pescetarian halal kosher keto ketogenic paleo flexitarian carnivore omnivore teetotal teetotaler teetotaller " +
      "plant-based gluten-free dairy-free lactose-free nut-free sugar-free",
  ),
  ...wordsTo(
    CONDITION,
    "diabetes diabetic type-1 type-2 asthma asthmatic epilepsy epileptic celiac coeliac adhd autism autistic dyslexia dyslexic migraine migraines " +
      "hypertension pregnant pregnancy depression anxiety bipolar cancer hiv",
  ),
  ...wordsTo(RELIGION, "christian catholic protestant orthodox muslim jewish hindu buddhist sikh atheist agnostic mormon"),
]);

/** Values that need a kind beside them ("shellfish" alone could be an allergy or a favourite dish): they imply nothing, but are never shown. */
const ALLERGENS = words(
  "shellfish shrimp shrimps prawn prawns crab crabs lobster lobsters fish seafood peanut peanuts nut nuts tree-nut tree-nuts almond almonds " +
    "cashew cashews walnut walnuts pecan pecans hazelnut hazelnuts pistachio pistachios gluten wheat dairy milk lactose egg eggs soy soya sesame " +
    "mustard celery lupin sulphite sulphites sulfite sulfites penicillin amoxicillin aspirin ibuprofen latex bee bees wasp wasps pollen dust " +
    "mould mold",
);

/** How a fact holds, not what it is: carried into the value in parentheses. */
const QUALIFIERS = words("severe severely mild mildly serious seriously extreme life-threatening deadly");

const NEGATIONS = words("not no non");

/** Words that carry no part of the value: `has_allergy`, `food_allergies`, `diet_type`, `lives_in`. */
const FUNCTION_WORDS = words(
  "has have having is are was be a an the to of with for in on at from known own my his her their food foods preference preferences " +
    "restriction restrictions requirement requirements need needs info details status list note notes type kind style current main primary any",
);

/** Words that change WHOSE or WHEN: `former_based_in` is not where somebody lives. A key carrying one is never rewritten. */
const MODIFIERS = words(
  "former previous past prior ex old childhood future planned next new second other secondary usual temporary partner partners wife husband " +
    "spouse child children kid kids son daughter mother mum mom father dad parent parents brother sister sibling family friend friends " +
    "colleague boss pet dog cat baby guest guests",
);

const MONTHS = words("january february march april june july august september october november december jan feb apr jun jul aug sept oct nov dec");

/** Multi-word values and kinds, joined before a key is read so that `plant_based` is one diet and not a place called "plant". */
const KEY_PHRASES: readonly (readonly [string, string])[] = [
  ["date_of_birth", "birthdate"],
  ["birth_date", "birthdate"],
  ["birth_day", "birthday"],
  ["plant_based", "plant-based"],
  ["gluten_free", "gluten-free"],
  ["dairy_free", "dairy-free"],
  ["lactose_free", "lactose-free"],
  ["nut_free", "nut-free"],
  ["sugar_free", "sugar-free"],
  ["tree_nuts", "tree-nuts"],
  ["tree_nut", "tree-nut"],
  ["life_threatening", "life-threatening"],
  ["type_1", "type-1"],
  ["type_2", "type-2"],
  ["lives_in", "lives-in"],
  ["living_in", "living-in"],
  ["resides_in", "resides-in"],
  ["based_in", "based-in"],
];

const TRUE_WORDS = words("true yes y 1 confirmed present positive correct");
const FALSE_WORDS = words("false no n 0 none negative");

/** What a value names when an allergen-only key left the kind unsaid: `shellfish: <severe allergy>`. */
const VALUE_MENTIONS: readonly (readonly [RegExp, FactKind])[] = [
  [/\ballerg|\banaphyla/i, ALLERGY],
  [/\bintoleran/i, INTOLERANCE],
];

const PREDICATE = /^[a-z][a-z0-9_]*$/;

function keyTokens(predicate: string): string[] {
  let joined = `_${predicate}_`;
  for (const [from, to] of KEY_PHRASES) {
    // Repeated, because two phrases in a row share the underscore between them and one pass does not see overlapping matches.
    while (joined.includes(`_${from}_`)) {
      joined = joined.replaceAll(`_${from}_`, `_${to}_`);
    }
  }
  return joined.split("_").filter((token) => token !== "");
}

interface KeyReading {
  kind: FactKind | undefined;
  words: string[];
  qualifiers: string[];
  negated: boolean;
  /** A word no index may show. */
  sensitive: boolean;
  /** A word that is neither the kind, a function word, a qualifier nor a value the vocabulary knows. */
  unplaced: boolean;
  /** A word that says whose or when. */
  modified: boolean;
}

const isDigits = (token: string): boolean => /^[0-9]+$/.test(token);
const isYear = (token: string): boolean => /^(?:19|20)[0-9]{2}$/.test(token);

function readValueWord(token: string, reading: KeyReading, implied: Set<FactKind>): void {
  const valueKind = KIND_VALUES.get(token);
  if (valueKind !== undefined) {
    implied.add(valueKind);
  }
  if (valueKind !== undefined || ALLERGENS.has(token) || MONTHS.has(token) || isYear(token)) {
    reading.sensitive = true;
  }
  if (MODIFIERS.has(token)) {
    reading.modified = true;
  } else if (valueKind === undefined && !ALLERGENS.has(token) && !MONTHS.has(token) && !isDigits(token)) {
    reading.unplaced = true;
  }
  reading.words.push(token);
}

function readKey(predicate: string): KeyReading {
  const reading: KeyReading = { kind: undefined, words: [], qualifiers: [], negated: false, sensitive: false, unplaced: false, modified: false };
  const named = new Set<FactKind>();
  const implied = new Set<FactKind>();
  for (const token of keyTokens(predicate)) {
    const head = KIND_HEADS.get(token);
    if (head === undefined) {
      readOtherWord(token, reading, implied);
      continue;
    }
    named.add(head);
    if (token === "anaphylactic" || token === "anaphylaxis") {
      reading.qualifiers.push("anaphylactic");
    }
  }
  if (named.size === 1) {
    reading.kind = [...named][0];
  } else if (named.size === 0 && implied.size === 1) {
    reading.kind = [...implied][0];
  }
  return reading;
}

function readOtherWord(token: string, reading: KeyReading, implied: Set<FactKind>): void {
  if (QUALIFIERS.has(token)) {
    reading.qualifiers.push(token.replace(/ly$/, ""));
  } else if (NEGATIONS.has(token)) {
    reading.negated = true;
  } else if (!FUNCTION_WORDS.has(token)) {
    readValueWord(token, reading, implied);
  }
}

function namesKindOutright(predicate: string): boolean {
  return keyTokens(predicate).some((token) => KIND_HEADS.has(token));
}

export interface KeyRewrite {
  readonly predicate: string;
  readonly value: string;
  /** Either the predicate or the value was rewritten. */
  readonly changed: boolean;
  /** The key carried part of the value: such a fact was written as an addition, and joins a list kind's existing value. */
  readonly embedded: boolean;
}

/** The kind a key leaves unsaid when it names only an allergen: read from the value, or undefined. */
function kindFromValue(reading: KeyReading, value: string): FactKind | undefined {
  if (!reading.sensitive || reading.words.length === 0) {
    return undefined;
  }
  return VALUE_MENTIONS.find(([pattern]) => pattern.test(value))?.[1];
}

function titleWords(list: readonly string[]): string {
  return list.map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(" ");
}

function containsWords(text: string, list: readonly string[]): boolean {
  return list.every((word) => text.includes(word.replaceAll("-", " ")) || text.includes(word));
}

function withExtras(item: string, extras: readonly string[]): string {
  return extras.length > 0 ? `${item} (${extras.join(", ")})` : item;
}

function missingQualifiers(reading: KeyReading, lowered: string): string[] {
  return reading.qualifiers.filter((qualifier) => !lowered.includes(qualifier));
}

/** The value a key's words make, with what the written value adds kept beside it. */
function embeddedValue(reading: KeyReading, target: FactKind, item: string): string {
  const lowered = item.toLowerCase();
  const phrase = target.titled ? titleWords(reading.words) : reading.words.join(" ");
  const extras = missingQualifiers(reading, lowered);
  let negated = reading.negated;
  let out = item;
  if (TRUE_WORDS.has(lowered) || item === "") {
    out = phrase;
  } else if (FALSE_WORDS.has(lowered)) {
    out = phrase;
    negated = !negated;
  } else if (!containsWords(lowered, reading.words)) {
    extras.push(item);
    out = phrase;
  }
  out = withExtras(out, extras);
  return negated ? `not ${out}` : out;
}

/** A fact whose key names its value, rewritten into the kind and the value. A key already a kind, or outside the vocabulary, comes back unchanged. */
export function canonicalFact(predicate: string, value: string): KeyRewrite {
  const unchanged: KeyRewrite = { predicate, value, changed: false, embedded: false };
  const reading = readKey(predicate);
  const target = reading.kind ?? kindFromValue(reading, value);
  if (target === undefined || reading.modified) {
    return unchanged;
  }
  const item = value.trim();
  const lowered = item.toLowerCase();
  // A word the vocabulary can't place is the value only when nothing else can be: a list kind named outright (`allergy_strawberries`), or
  // a value that says only yes or no (`lives_in_london: true`). Otherwise it may be a qualifier nobody listed, and the key stays as written.
  const plainAnswer = TRUE_WORDS.has(lowered) || FALSE_WORDS.has(lowered);
  if (reading.unplaced && !plainAnswer && !(target.list && namesKindOutright(predicate))) {
    return unchanged;
  }
  const embedded = reading.words.length > 0;
  const next = embedded ? embeddedValue(reading, target, item) : withExtras(item, missingQualifiers(reading, lowered));
  return { predicate: target.key, value: next, changed: target.key !== predicate || next !== value, embedded };
}

/**
 * Words that name a kind of fact and never a value, so a key made only of them may be shown without its value. Closed on purpose: a key
 * like `is_gay`, `takes_prozac` or `affair_with_jane` IS its value, and no list of sensitive words could know them all, so the index fails
 * closed and shows only what it knows to be a kind. A surface that needs more kinds adds their words here.
 */
const INDEX_WORDS = words(
  "role job title occupation profession position employer company organisation organization workplace work works worked team department " +
    "school university college degree field study studies studied subject major hometown home city country region town neighbourhood " +
    "neighborhood based born birthplace place nickname name alias hobby hobbies interest interests instrument instruments plays sport sports " +
    "club favourite favorite food drink colour color music genre band artist book books author film films movie movies show shows game games " +
    "language languages speaks pet pets breed species email phone website handle timezone schedule routine availability goal goals project " +
    "projects connection relationship met meeting first how where since on at in of for to with from as by the a an and",
);

/**
 * The key a surface that shows keys without values may show for a predicate, or undefined when it must show nothing. A key in the vocabulary
 * shows as its kind (`severe_allergy_shellfish` is "allergy"); any other shows only when every word of it names a kind (`favourite_food`,
 * `works_on`), and one carrying anything else is not shown at all.
 */
export function indexKey(predicate: string): string | undefined {
  if (!PREDICATE.test(predicate)) {
    return undefined;
  }
  const reading = readKey(predicate);
  if (reading.kind !== undefined) {
    return reading.kind.key;
  }
  const kindOnly = predicate.split("_").every((word) => INDEX_WORDS.has(word));
  return reading.sensitive || !kindOnly ? undefined : predicate;
}

/** Whether a predicate is a kind held as a list (allergies, medications, conditions, intolerances). */
export function isListKind(predicate: string): boolean {
  return KINDS.get(predicate)?.list ?? false;
}

function factItems(value: string): string[] {
  return value
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part !== "");
}

function itemHead(item: string): string {
  return (item.split("(")[0] ?? "").trim().toLowerCase();
}

function wordIn(text: string, phrase: string): boolean {
  const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\w-])${escaped}(?![\\w-])`).test(text);
}

/** Whether an item says the person has not the thing ("not penicillin", as a key's `false` is written): the opposite of the thing, not more of it. */
function isNegated(item: string): boolean {
  return /^not\s/i.test(item.trim());
}

/**
 * A list kind's items with an addition's folded in, in order. An item already stated (the same thing, or a longer statement of it) is not
 * repeated; an addition that says more about an existing item replaces it. An item and its negation are two statements, both kept.
 */
export function mergeFactItems(existing: string, addition: string): string {
  const items = factItems(existing);
  for (const add of factItems(addition)) {
    const head = itemHead(add);
    const longer = (item: string): boolean => head !== "" && isNegated(item) === isNegated(add) && wordIn(item.toLowerCase(), head);
    const at = items.findIndex((item) => itemHead(item) === head || longer(item));
    const have = items[at];
    if (have === undefined) {
      items.push(add);
    } else if (itemHead(have) === head && add.length > have.length) {
      items[at] = add;
    }
  }
  return items.join("; ");
}
