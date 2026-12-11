// Two deterministic checks for sensitive words, both pure and English.
//
// `sensitiveFloor` is the wide list: words about health, medication, a condition, sexuality, religion, money and account numbers, an exact
// address, a government id, and trouble in a relationship. A store marks a note sensitive when it says so, whoever wrote the note, for every
// note no model has judged (a typed note, a line import, a put-back, an edit, your Sylo's own note); only the person can take the mark off. It
// also keeps a chat message out of the feed, the brief and Lately. Deliberately wide: a false positive only hides a fact behind "Show".
//
// `sensitiveBackstop` is what the store reads instead for a fact a model has judged (an import's or the sweep's, `extract.ts`
// `SENSITIVE_AT`): only what is a secret whatever the sentence around it says, a card or account number, a government id, an exact address, a
// dose, a password. Whether such a fact is about health, sexuality, religion, politics, the law or money is the model's judgement, because a
// word list marks "Christian Dior" and "the film Contagion" alike, and a marked fact drops out of the feed, ideas and pages for good.
//
// Words are matched whole, after NFKC folding and lower-casing, so "mg" in "gmgm" and "gay" in "bagayo" never count. Shapes (a card or
// IBAN-like run of digits, a national id, a street address, a dose) are matched on the folded text.

/** The words about health, mental health, a condition, matched whole. */
const HEALTH_WORDS: readonly string[] = [
  "health",
  "medical",
  "illness",
  "disease",
  "symptom",
  "symptoms",
  "diagnosed",
  "diagnosis",
  "disability",
  "disabled",
  "chronic",
  "allergic",
  "allergy",
  "allergies",
  "asthma",
  "asthmatic",
  "diabetes",
  "diabetic",
  "cancer",
  "chemo",
  "chemotherapy",
  "tumour",
  "tumor",
  "epilepsy",
  "epileptic",
  "migraine",
  "arthritis",
  "hypertension",
  "cholesterol",
  "anemia",
  "anaemia",
  "eczema",
  "psoriasis",
  "crohn",
  "ibs",
  "hiv",
  "herpes",
  "std",
  "sti",
  "pregnant",
  "pregnancy",
  "miscarriage",
  "infertility",
  "fertility",
  "ivf",
  "surgery",
  "hospitalised",
  "hospitalized",
  "depression",
  "depressed",
  "anxiety",
  "anxious",
  "bipolar",
  "schizophrenia",
  "adhd",
  "autism",
  "autistic",
  "ptsd",
  "ocd",
  "therapy",
  "therapist",
  "psychiatrist",
  "psychologist",
  "psychiatric",
  "counselling",
  "counseling",
  "suicide",
  "suicidal",
  "overdose",
  "addiction",
  "addicted",
  "alcoholic",
  "alcoholism",
  "recovering",
  "recovery",
  "aa",
  "relapsing",
  "binge",
  "antabuse",
  "naltrexone",
  "disulfiram",
  "sponsor",
  "mouthwash",
  "sanitizer",
  "sanitiser",
  "sober",
  "sobriety",
  "relapsed",
  "detox",
  "withdrawal",
  "hungover",
  "drunk",
  "dui",
  "cirrhosis",
  "hepatitis",
  "rehab",
  "relapse",
  "dementia",
  "alzheimer",
  "parkinson",
];

/** The words about medication, matched whole. */
const MEDICATION_WORDS: readonly string[] = [
  "medication",
  "medications",
  "prescription",
  "prescribed",
  "dosage",
  "inhaler",
  "epipen",
  "antibiotic",
  "antibiotics",
  "antidepressant",
  "antidepressants",
  "antihistamine",
  "penicillin",
  "amoxicillin",
  "ibuprofen",
  "paracetamol",
  "acetaminophen",
  "aspirin",
  "insulin",
  "metformin",
  "statin",
  "statins",
  "warfarin",
  "levothyroxine",
  "ozempic",
  "prednisone",
  "morphine",
  "codeine",
  "opioid",
  "opioids",
  "oxycodone",
  "sertraline",
  "zoloft",
  "fluoxetine",
  "prozac",
  "citalopram",
  "escitalopram",
  "lexapro",
  "venlafaxine",
  "mirtazapine",
  "lithium",
  "xanax",
  "valium",
  "diazepam",
  "lorazepam",
  "adderall",
  "ritalin",
  "methylphenidate",
  "contraceptive",
  "contraception",
];

/** The words about sexuality and gender identity, matched whole. */
const SEXUALITY_WORDS: readonly string[] = [
  "sexuality",
  "sexual",
  "gay",
  "lesbian",
  "bisexual",
  "pansexual",
  "asexual",
  "homosexual",
  "heterosexual",
  "queer",
  "transgender",
  "nonbinary",
  "lgbt",
  "lgbtq",
  "lgbtqia",
];

/** The words about religion, matched whole. */
const RELIGION_WORDS: readonly string[] = [
  "religion",
  "religious",
  "christian",
  "catholic",
  "protestant",
  "evangelical",
  "mormon",
  "muslim",
  "islam",
  "islamic",
  "jewish",
  "judaism",
  "hindu",
  "hinduism",
  "buddhist",
  "buddhism",
  "sikh",
  "atheist",
  "atheism",
  "agnostic",
];

/** The words about money and account numbers, matched whole. */
const MONEY_WORDS: readonly string[] = [
  "salary",
  "income",
  "wage",
  "wages",
  "debt",
  "debts",
  "mortgage",
  "loan",
  "loans",
  "bankruptcy",
  "savings",
  "iban",
  "cvv",
  "password",
  "passcode",
];

/** The words about government ids, matched whole. */
const ID_WORDS: readonly string[] = ["passport", "ssn", "nif", "nie", "dni", "nino"];

/** The words about relationship trouble, matched whole. */
const RELATIONSHIP_WORDS: readonly string[] = [
  "divorce",
  "divorced",
  "divorcing",
  "affair",
  "cheating",
  "cheated",
  "unfaithful",
  "infidelity",
  "breakup",
  "estranged",
  "abusive",
  "abuse",
  "custody",
];

/** The single words that make a note sensitive, matched whole; a plural or a possessive of one is matched too. */
const WORDS: readonly string[] = [
  ...HEALTH_WORDS,
  ...MEDICATION_WORDS,
  ...SEXUALITY_WORDS,
  ...RELIGION_WORDS,
  ...MONEY_WORDS,
  ...ID_WORDS,
  ...RELATIONSHIP_WORDS,
];

/** Phrases of two words or more, matched whole and in order. */
const PHRASES: readonly string[] = [
  "blood pressure",
  "blood sugar",
  "blood test",
  "mental health",
  "panic attack",
  "panic attacks",
  "self harm",
  "eating disorder",
  "birth control",
  "sexual orientation",
  "gender identity",
  "non binary",
  "came out",
  "coming out",
  "bank account",
  "account number",
  "routing number",
  "sort code",
  "credit card",
  "debit card",
  "card number",
  "credit score",
  "net worth",
  "tax return",
  "social security",
  "national insurance",
  "tax id",
  "id number",
  "identity card",
  "driving licence",
  "driving license",
  "driver s license",
  "pin code",
  "break up",
  "broke up",
  "breaking up",
  "split up",
  "marriage counselling",
  "marriage counseling",
  "couples counselling",
  "couples counseling",
  "couples therapy",
  "fatty liver",
  "domestic violence",
  "restraining order",
  "toxic relationship",
  "home address",
  "street address",
  "postal address",
  "billing address",
  "my address",
  "his address",
  "her address",
  "their address",
  "lives at",
  "i live at",
  "we live at",
];

/** Words that make a note sensitive when they are its topic, since a label says what the note is filed under whatever the note says. */
const TOPICS: readonly string[] = [
  "recovery",
  "sobriety",
  "addiction",
  "money",
  "finance",
  "finances",
  "financial",
  "banking",
  "faith",
  "relationships",
  "romance",
  "dating",
];

/**
 * The words that are a credential, an id, a named medicine, a diagnosed condition or an allergy, or a money figure of a person's own, whatever sentence they
 * sit in: the backstop reads these and the shapes below. A word that has an everyday sense ("therapy", "recovery", "sponsor", "binge") is left to the model.
 */
const BACKSTOP_WORDS: readonly string[] = [
  "iban",
  "cvv",
  "password",
  "passcode",
  "ssn",
  "diagnosed",
  "diagnosis",
  "allergic",
  "allergy",
  "allergies",
  "asthma",
  "asthmatic",
  "diabetes",
  "diabetic",
  "chemotherapy",
  "epilepsy",
  "epileptic",
  "hiv",
  "bipolar",
  "schizophrenia",
  "ptsd",
  "dementia",
  "alzheimer",
  "parkinson",
  "medication",
  "prescription",
  "prescribed",
  "dosage",
  "inhaler",
  "epipen",
  "antibiotic",
  "antidepressant",
  "salary",
  "debt",
  "mortgage",
  "bankruptcy",
  ...MEDICATION_WORDS,
];

/** The phrases that name an account, card or id number. */
const BACKSTOP_PHRASES: readonly string[] = [
  "account number",
  "routing number",
  "sort code",
  "card number",
  "social security",
  "national insurance",
  "tax id",
  "id number",
  "pin code",
  "pin number",
  "my pin",
  "passport number",
  "licence number",
  "license number",
  "nie number",
  "dni number",
  "nif number",
  "nino number",
  "nhs number",
  "medicare number",
  "blood pressure",
  "blood sugar",
  "mental health condition",
  "credit score",
  "net worth",
  "tax return",
];

const SINGLE = new Set(WORDS);
const BACKSTOP_SINGLE = new Set(BACKSTOP_WORDS);
const BACKSTOP_PHRASE_LIST = BACKSTOP_PHRASES.map((phrase) => ` ${phrase} `);
const TOPIC_WORDS = new Set([...WORDS, ...TOPICS]);
const PHRASE_LIST = PHRASES.map((phrase) => ` ${phrase} `);

// A dose: a number then a unit that only a medicine has.
const DOSE = /\d(?:[.,]\d+)?\s?(?:mg|mcg|μg|µg|ug|iu)(?![\p{L}\p{N}])/u;

// A card number is 13 to 19 digits in groups; an IBAN is two letters, two digits and 11 to 30 letters and digits, written in fours or whole.
const CARD = /(?<![\p{N}])(?:\d[ -]?){12,18}\d(?![\p{N}])/u;
const IBAN = /(?<![\p{L}\p{N}])[a-z]{2}\d{2}(?:[ ]?[a-z0-9]{4}){2,7}(?:[ ]?[a-z0-9]{1,3})?(?![\p{L}\p{N}])/u;
// A US social security number, a UK national insurance number, a Spanish DNI.
const SSN = /(?<![\p{N}])\d{3}-\d{2}-\d{4}(?![\p{N}])/u;
const NATIONAL_INSURANCE = /(?<![\p{L}\p{N}])[a-z]{2} ?\d{2} ?\d{2} ?\d{2} ?[a-d](?![\p{L}\p{N}])/u;
const DNI = /(?<![\p{L}\p{N}])\d{8}-?[a-z](?![\p{L}\p{N}])/u;
// A Spanish NIE (a letter, seven digits, a letter), and a passport with a number written after it ("my passport is X1234567").
const NIE = /(?<![\p{L}\p{N}])[xyz]\d{7}-?[a-z](?![\p{L}\p{N}])/u;
const PASSPORT = /passport[^\p{N}]{0,24}[\p{L}]{0,2}\d{6,}/u;
// A bank account, a driving licence or an identity card with a number written after it, and the last four digits of a card ("credit card ends 4242"):
// the words alone ("paid with a credit card", "opened a bank account") say nothing.
const ACCOUNT_OR_ID = /(?<![\p{L}\p{N}])(?:bank account|driving licen[cs]e|identity card|id card)[^\p{N}]{0,24}\p{L}{0,5}\d{6,}/u;
const CARD_END = /(?<![\p{L}\p{N}])(?:credit|debit) card[^\p{N}]{0,12}(?:ends|ending)[^\p{N}]{0,8}\d{4}(?![\p{N}])/u;

// An exact address: a number before a street word ("12 Elm Street"), a street word before a number ("Rua Nova 12"), or a postcode.
const STREET_WORD = [
  "street",
  "st",
  "road",
  "rd",
  "avenue",
  "ave",
  "lane",
  "ln",
  "drive",
  "dr",
  "boulevard",
  "blvd",
  "way",
  "court",
  "ct",
  "close",
  "crescent",
  "terrace",
  "square",
  "rua",
  "avenida",
  "calle",
  "strasse",
  "straße",
  "rue",
  "via",
  "platz",
  "travessa",
  "largo",
].join("|");
// The words of a time or a place that sit between a number and "way" or "court" without making an address of it ("at 7 on the way home").
const NOT_A_STREET_NAME = [
  "the",
  "on",
  "in",
  "at",
  "to",
  "a",
  "an",
  "of",
  "and",
  "for",
  "down",
  "up",
  "by",
  "near",
  "from",
  "with",
  "my",
  "your",
  "our",
  "his",
  "her",
  "their",
  "this",
  "that",
].join("|");
const NUMBER_FIRST = new RegExp(
  `(?<![\\p{L}\\p{N}])\\d{1,5}[a-z]?,? +(?:(?!(?:${NOT_A_STREET_NAME})(?![\\p{L}]))[\\p{L}'.-]+ +){0,3}(?:${STREET_WORD})(?![\\p{L}\\p{N}])`,
  "u",
);
const NAME_FIRST = /(?<![\p{L}\p{N}])(?:rua|avenida|calle|rue|strasse|straße|platz|travessa|largo|via) +(?:[\p{L}'.-]+ +){1,4}\d{1,5}(?![\p{L}\p{N}])/u;
const UK_POSTCODE = /(?<![\p{L}\p{N}])[a-z]{1,2}\d[a-z\d]? ?\d[a-z]{2}(?![\p{L}\p{N}])/u;
const PT_POSTCODE = /(?<![\p{N}])\d{4}-\d{3}(?![\p{N}])/u;

const SHAPES: readonly RegExp[] = [
  DOSE,
  CARD,
  IBAN,
  SSN,
  NATIONAL_INSURANCE,
  DNI,
  NIE,
  PASSPORT,
  ACCOUNT_OR_ID,
  CARD_END,
  NUMBER_FIRST,
  NAME_FIRST,
  UK_POSTCODE,
  PT_POSTCODE,
];

// A way to reach somebody: an email address, or a phone number (a `+` and eight digits or more, or nine to fifteen digits, or eight written the way a
// local number is, with the usual spaces, dots, dashes and brackets). Dates, times, years, amounts, addresses of a network, ISBNs and coordinates are no phone
// number. Shapes, never words, so it reads the same in every language.
const EMAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.\p{L}{2,}/u;
const WRITTEN_DATE = /(?<![\p{L}\p{N}])(?:\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4})(?![\p{L}\p{N}]|[-/.]\d)/gu;
const WRITTEN_TIME = /(?<![\p{N}])\d{1,2}:\d{2}(?::\d{2})?(?![\p{N}])/gu;
const NUMBER_RUN = /(?<![\p{L}\p{N}])\+?\(?\d[\d\s().\p{Pd}]{6,}\d(?![\p{L}\p{N}])/gu;
const SLASHED_LOCAL = /(?<![\p{L}\p{N}])0\d{1,4}\/\d{5,}(?![\p{L}\p{N}])/u;
const YEAR = /^(?:19|20)\d{2}$/u;
const NETWORK_ADDRESS = /^\d{1,3}(?:\.\d{1,3}){3}$/u;
const COORDINATES = /^\d{1,3}\.\d{4,}\s+\p{Pd}?\d{1,3}\.\d{4,}$/u;
const TWO_BY_FOUR = /^\d{4} \d{4}$/u;
const FOUR_BY_TWO = /^\d{2}(?:[\s.-]\d{2}){3}$/u;
const PHONE_DIGITS = 9;
const PHONE_DIGITS_WITH_PLUS = 8;
const PHONE_DIGITS_MOST = 15;
const ISBN_DIGITS = 13;

// Whether one run of digits and separators (not a date) is how somebody is reached.
function numberReaches(run: string): boolean {
  const written = run.trim();
  const digits = written.replace(/\D/gu, "").length;
  const groups = written.split(/\D+/u).filter((group) => group !== "");
  if (digits > PHONE_DIGITS_MOST) {
    return false;
  }
  if (written.startsWith("+")) {
    return digits >= PHONE_DIGITS_WITH_PLUS;
  }
  const amount = groups.length >= 4 && /^[1-9]\d{0,2}$/u.test(groups[0] ?? "") && groups.slice(1).every((group) => group.length === 3);
  const isbn = digits === ISBN_DIGITS && /^97[89]/u.test(groups.join(""));
  if (groups.every((group) => YEAR.test(group)) || amount || isbn || NETWORK_ADDRESS.test(written) || COORDINATES.test(written)) {
    return false;
  }
  return digits >= PHONE_DIGITS || TWO_BY_FOUR.test(written) || FOUR_BY_TWO.test(written);
}

/** Whether `text` holds an email address or a phone number: how somebody is reached, which is never prose. */
export function contactShaped(text: string): boolean {
  const folded = text.normalize("NFKC");
  if (EMAIL.test(folded) || SLASHED_LOCAL.test(folded)) {
    return true;
  }
  // a date or a time is set apart first, so the digits either side of one never join into a number
  const bare = folded.replace(WRITTEN_DATE, " | ").replace(WRITTEN_TIME, " | ");
  return (bare.match(NUMBER_RUN) ?? []).some(numberReaches);
}

/** The digits of `text`, for comparing a number however it is spaced. */
function digitsOf(text: string): string {
  return text.normalize("NFKC").replace(/\D/gu, "");
}

/** Whether `own` is in `folded` as whole words: not in the middle of a longer word or number. */
function holdsWhole(folded: string, own: string): boolean {
  for (let at = folded.indexOf(own); at !== -1; at = folded.indexOf(own, at + 1)) {
    const before = folded[at - 1];
    const after = folded[at + own.length];
    if (!(before !== undefined && /[\p{L}\p{N}]/u.test(before)) && !(after !== undefined && /[\p{L}\p{N}]/u.test(after))) {
      return true;
    }
  }
  return false;
}

/**
 * Whether `text` holds one of the person's kept details (`values`, the strings of their phone numbers, emails, addresses and ids): a number by its
 * digits however it is written, anything else as written without case, as whole words. Only a value with a digit or an `@` in it is matched, and one of
 * five characters or more (a street without a number, a city or a one-word label would hide every note that names the place), and a number only
 * from seven digits.
 */
export function holdsDetail(text: string, values: readonly string[]): boolean {
  const folded = text.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ");
  const digits = digitsOf(text);
  return values.some((value) => {
    const own = value.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();
    const numeric = digitsOf(value);
    if (numeric.length >= 7 && numeric.length >= own.replace(/[\s+().-]/gu, "").length - 1) {
      return digits.includes(numeric);
    }
    return own.length >= 5 && /[\d@]/u.test(own) && holdsWhole(folded, own);
  });
}

/** A string as a pattern that matches it literally. */
function escaped(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

/**
 * `text` with each of the person's kept details (`details`, the strings of their phone numbers, emails, addresses and ids) that it holds replaced by what
 * the person calls it ("your Passport"), or "a private detail" for one with no label: what a read of the person's own history shows in place of a value, so
 * a number said once in a chat never comes back in a line of the Journal. It finds what `holdsDetail` finds, a number by its digits however it is written and
 * anything else as written without case, as whole words. Whatever is left that `holdsDetail` still finds (a spelling this cannot place) makes the whole of the
 * text `a private detail`, so a value is never shown to be safe on a guess.
 */
export function maskDetails(text: string, details: readonly { readonly value: string; readonly label?: string | undefined }[]): string {
  let masked = text.normalize("NFKC");
  for (const detail of details) {
    masked = maskDetail(masked, detail);
  }
  return holdsDetail(
    masked,
    details.map((detail) => detail.value),
  )
    ? "[a private detail]"
    : masked;
}

/** `text` with one detail masked: a number by its digits however it is written, anything else as written without case, as whole words. */
function maskDetail(text: string, detail: { readonly value: string; readonly label?: string | undefined }): string {
  const own = detail.value.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();
  const numeric = digitsOf(detail.value);
  const name = detail.label === undefined || detail.label.trim() === "" ? "a private detail" : `your ${detail.label.trim()}`;
  if (numeric.length >= 7 && numeric.length >= own.replace(/[\s+().-]/gu, "").length - 1) {
    const between = String.raw`[\s().+-]*`;
    // An id with letters at its ends ("X1234567", "123456789A") is masked whole, however its letters are cased, and not only by its digits.
    const lead = lettersAt(own, /^\p{L}+/u);
    const tail = lettersAt(own, /\p{L}+$/u);
    const body = [...numeric].join(between);
    const pattern = String.raw`(?<![\p{N}])${lead === undefined ? "" : `(?:${escaped(lead)}${between})?`}${body}${tail === undefined ? "" : `(?:${between}${escaped(tail)})?`}(?![\p{N}])`;
    return text.replace(new RegExp(pattern, "giu"), `[${name}]`);
  }
  if (own.length >= 5 && /[\d@]/u.test(own)) {
    const words = own
      .split(" ")
      .map((word) => escaped(word))
      .join(String.raw`\s+`);
    return text.replace(new RegExp(String.raw`(?<![\p{L}\p{N}])${words}(?![\p{L}\p{N}])`, "giu"), `[${name}]`);
  }
  return text;
}

/** The letters `pattern` finds at one end of `own`, if any. */
function lettersAt(own: string, pattern: RegExp): string | undefined {
  const [letters] = own.match(pattern) ?? [];
  return letters;
}

/**
 * "alcoholic" as the adjective of a drink, which is a taste and says nothing of the person ("Jack's favorite alcoholic drink is soju, ahead of
 * Guinness", "Likes non-alcoholic beer"). It reads so only when the whole note is one short sentence of exactly that shape, with a drink or a
 * brand from a short list named, so that anything said around it ("... too much", "... since getting sober", "... which led to rehab") keeps
 * the word and the mark. Every other use of the word ("he's an alcoholic", "his alcoholic father", "alcoholic hepatitis") stays in the list; a
 * false mark only hides a fact behind "Show".
 */
const DRINK_NOUNS = `(?:${["drink", "beverage", "cocktail", "spirit", "beer", "wine", "liquor", "shot"].join("|")})s?`;
const NAME = String.raw`[\p{L}][\p{L}'-]*`;
const MODIFIERS = `(?:${["red", "white", "rice", "craft", "dark", "light", "single malt", "dry", "sparkling", "hard", "pale", "plum", "korean", "japanese", "irish"].join("|")})`;
const DRINKS = `(?:${["soju", "sake", "beer", "lager", "ale", "stout", "cider", "wine", "rose", "champagne", "prosecco", "whisky", "whiskey", "scotch", "bourbon", "rum", "vodka", "gin", "tequila", "mezcal", "brandy", "cognac", "baijiu", "makgeolli", "shochu", "absinthe", "vermouth", "sangria", "margarita", "mojito", "martini", "negroni", "ipa", "guinness", "heineken", "corona", "budweiser", "stella", "kombucha", "cocktail", "cocktails"].join("|")})`;
const NAMED = `(?:${MODIFIERS} )?${DRINKS}`;
const KIND = `(?:(?:kind|type|sort)s? of )?(?:non[- ])?alcoholic ${DRINK_NOUNS}`;
const TASTE_SENTENCES: readonly RegExp[] = [
  // "Jack's favorite alcoholic drink is soju, ahead of Guinness."
  new RegExp(`^(?:${NAME}'s )?favou?rite ${KIND} (?:is|are) ${NAMED}(?:,? (?:ahead of|over) ${NAMED})?[.!]?$`, "u"),
  // "Soju is Jack's favorite alcoholic drink, ahead of Guinness."
  new RegExp(`^${NAMED} (?:is|are) (?:${NAME}'s |my |his |her |their )?favou?rite ${KIND}(?:,? (?:ahead of|over) ${NAMED})?[.!]?$`, "u"),
  // "Likes non-alcoholic beer." / "Jack prefers alcoholic drinks like soju and beer."
  new RegExp(`^(?:${NAME} )?(?:likes?|loves?|prefers?|enjoys?) ${KIND}(?: like ${NAMED}(?: and ${NAMED})?)?[.!]?$`, "u"),
];

/** Words that, anywhere in a would-be taste sentence, say the sentence is about more than a taste: when, how much, where, since when. */
const NOT_A_TASTE = new RegExp(
  String.raw`(?<![\p{L}\p{N}])(?:${["every", "each", "daily", "nightly", "night", "morning", "noon", "breakfast", "work", "much", "too", "lot", "alone", "secretly", "still", "in", "on", "with", "by", "after", "since", "until", "while", "before", "when", "because", "recovered", "recovering", "clean", "detoxed", "rehabbed", "addict", "junkie", "abstinent", "teetotal", "teetotaller", "trans", "pastor", "imam", "priest", "rabbi", "bankrupt", "cirrhotic", "ex-addict", "ex-drinker", "former"].join("|")})(?![\p{L}\p{N}])`,
  "u",
);

/** `kept` with "alcoholic" taken out of it when the whole note is a short taste sentence about a drink; otherwise as it is. */
function withoutDrinkTaste(kept: string): string {
  const folded = kept.normalize("NFKC").toLowerCase().replace(/[’‘]/gu, "'").replace(/\s+/gu, " ").trim();
  return !NOT_A_TASTE.test(folded) && TASTE_SENTENCES.some((sentence) => sentence.test(folded)) ? folded.replace(/alcoholic/u, " ") : kept;
}

/** The words of `text` as the lexicon compares them: NFKC folded, lower-cased, split on anything that isn't a letter or a number. */
function wordsOf(text: string): string[] {
  return (
    text
      .normalize("NFKC")
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? []
  );
}

/** Whether a word, or its plural, is one of `lexicon`. */
function inLexicon(word: string, lexicon: ReadonlySet<string>): boolean {
  if (lexicon.has(word)) {
    return true;
  }
  if (word.endsWith("es") && lexicon.has(word.slice(0, -2))) {
    return true;
  }
  return word.endsWith("s") && lexicon.has(word.slice(0, -1));
}

/**
 * Whether the floor says a note with these words, and this topic and typed value when it has them, is sensitive. True for words about health, a medicine or
 * a condition, sexuality, religion, money, an account or card number, an exact address, a government id and trouble in a relationship; false
 * for anything else. The same answer for the same words, whoever wrote them.
 */
export function sensitiveFloor(kept: string, topic?: string, value?: string): boolean {
  const said = withoutDrinkTaste(kept);
  const text = value === undefined ? said : `${said} ${value}`;
  const folded = text.normalize("NFKC").toLowerCase();
  if (SHAPES.some((shape) => shape.test(folded)) || contactShaped(said) || (value !== undefined && contactShaped(value))) {
    return true;
  }
  const words = wordsOf(text);
  if (words.some((word) => inLexicon(word, SINGLE))) {
    return true;
  }
  const spaced = ` ${words.join(" ")} `;
  if (PHRASE_LIST.some((phrase) => spaced.includes(phrase))) {
    return true;
  }
  return topic !== undefined && wordsOf(topic).some((word) => inLexicon(word, TOPIC_WORDS));
}

/**
 * Whether these kept words, or the typed value beside them, carry a secret in themselves: a card, IBAN, social security, national insurance or
 * DNI number, an exact address, a dose, or a word for a credential or an id. Everything else a fact can be sensitive for is the model's call.
 */
export function sensitiveBackstop(kept: string, value?: string): boolean {
  const text = value === undefined ? kept : `${kept} ${value}`;
  const folded = text.normalize("NFKC").toLowerCase();
  if (SHAPES.some((shape) => shape.test(folded)) || contactShaped(kept) || (value !== undefined && contactShaped(value))) {
    return true;
  }
  const words = wordsOf(text);
  if (words.some((word) => inLexicon(word, BACKSTOP_SINGLE))) {
    return true;
  }
  const spaced = ` ${words.join(" ")} `;
  return BACKSTOP_PHRASE_LIST.some((phrase) => spaced.includes(phrase));
}

// What `carriesSecret` reads. Shapes that are a number of an account, a card or an id whatever stands beside them, and the postcodes.
const SECRET_NUMBERS: readonly RegExp[] = [
  CARD,
  IBAN,
  SSN,
  NATIONAL_INSURANCE,
  DNI,
  NIE,
  PASSPORT,
  ACCOUNT_OR_ID,
  CARD_END,
  NAME_FIRST,
  UK_POSTCODE,
  PT_POSTCODE,
];
// An id or an account named, then in the same clause a token of six or more letters and digits that holds a digit ("passport C01X00T47"; never "passport expires in May 2027").
const NAMED_NUMBER =
  /(?<![\p{L}])(?:passport|licen[cs]e|identity card|id card|bank account|account number|card number|routing number|sort code|social security|national insurance|tax id|id number|nif|nie|dni|nino|nhs number|medicare number|api key|secret key)(?![\p{L}])[^.!?\n]{0,40}?(?<![\p{L}\p{N}-])(?=[\p{L}\p{N}-]*\p{Nd})[\p{L}\p{N}-]{6,}/u;
// A code somebody keys in, with its digits ("their PIN is 4821", "door code 4821").
const KEYED_CODE =
  /(?<![\p{L}])(?:pin|pin code|pin number|passcode|door code|gate code|alarm code|access code|security code|cvv|cvc)(?![\p{L}])[^.!?\n\p{Nd}]{0,16}\p{Nd}{3,8}(?!\p{Nd})/u;
// A password with what it is ("the wifi password is hunter2"): the word alone says nothing ("uses a password manager", "the password is on the fridge").
const PASSWORD_VALUE = /(?<![\p{L}])(?:password|passphrase|passcode)(?![\p{L}])\s*(?:is|was|:|=)\s*["'“‘]?([^\s"'”’.,;!?]+)/u;
const NO_PASSWORD: ReadonlySet<string> = new Set(
  "on in at a an the not no kept stored saved written with for their his her my your our managed reset always never changed different same too weak strong long short unknown shared required needed expired there here".split(
    " ",
  ),
);
// Where somebody lives, with a number in the same clause ("lives at Kastanienallee 12", "address: Flat 3, Rosewood House").
const LIVES_AT = /(?<![\p{L}])(?:lives? at|living at|home address|postal address|address(?: is|:))[^.!?\n]{0,60}?\p{Nd}/u;
// A house number, a name written with a capital and a street word ("12 Baker Street"): read with its capitals, so "3 close friends" and "a 20 minute drive" are no address.
const NUMBERED_STREET =
  /(?<![\p{L}\p{N}])\p{Nd}{1,5}[a-z]?,? +(?:\p{Lu}[\p{L}'.-]* +){1,3}(?:Street|St|Road|Rd|Avenue|Ave|Lane|Ln|Drive|Dr|Boulevard|Blvd|Way|Court|Ct|Close|Crescent|Terrace|Square|Place|Pl)(?![\p{L}\p{N}])/u;

/**
 * Whether these words carry a secret in themselves: the number of a card, an account or an id, a code or a password with its value, an exact address, an
 * email or a phone number. Narrower than `sensitiveBackstop`, and read by shape: a condition, an allergy, a medicine, a dose or a money figure is sensitive
 * and no secret, and core memory keeps those (`apps/edge/src/core-memory-desk.ts`). A heuristic: it refuses what has these shapes, and proves nothing of the rest.
 */
export function carriesSecret(kept: string): boolean {
  const cased = kept.normalize("NFKC");
  const folded = cased.toLowerCase();
  if (SECRET_NUMBERS.some((shape) => shape.test(folded)) || contactShaped(kept)) {
    return true;
  }
  if (NAMED_NUMBER.test(folded) || KEYED_CODE.test(folded) || LIVES_AT.test(folded) || NUMBERED_STREET.test(cased)) {
    return true;
  }
  const found = folded.match(PASSWORD_VALUE);
  const password = found === null ? undefined : found[1];
  return password !== undefined && !NO_PASSWORD.has(password);
}

/** An email address, by shape. */
const EMAIL_SHAPED = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/u;

/**
 * Whether words your Sylo said to the person carry a secret by shape, for a told note (`@sylo/loop/told`): the numbers, codes and passwords `carriesSecret`
 * refuses, and an email address; not a phone number or a street address, which a told note keeps as a business's (a tourism board's line, a restaurant's
 * street). A heuristic, as `carriesSecret` is.
 */
export function carriesToldSecret(kept: string): boolean {
  const folded = kept.normalize("NFKC").toLowerCase();
  if (SECRET_NUMBERS.some((shape) => shape.test(folded)) || EMAIL_SHAPED.test(folded) || NAMED_NUMBER.test(folded) || KEYED_CODE.test(folded)) {
    return true;
  }
  const found = folded.match(PASSWORD_VALUE);
  const password = found === null ? undefined : found[1];
  return password !== undefined && !NO_PASSWORD.has(password);
}

/** The kinds of fact (a typed `key`) that are about a person's health whatever the value says. */
const HEALTH_KEYS: ReadonlySet<string> = new Set(["medication", "condition", "allergy", "diagnosis"]);

/** Whether a typed fact's kind is a health one: the model gave it that key, so the fact is marked without waiting on its score. */
export function sensitiveKey(key: string | undefined): boolean {
  return key !== undefined && HEALTH_KEYS.has(key);
}
