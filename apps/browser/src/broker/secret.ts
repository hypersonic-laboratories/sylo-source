// Secret-class fields (the browser-box spec, rules 67 to 72): the fields of a password, a card's number, code or expiry, a one-time or
// verification code, or a PIN. The box never writes what one holds and never puts a call's text in one; the masking stays the backstop.

import { holdsIdentifierWords, holdsWords, wordsOf } from "@sylo/protocol/box/sign-in-words";

// `wordsOf` moved to the protocol package with the identifier words (one reading of a field's words for the box and the edge); it stays this module's export.
export { wordsOf };

/** The `autocomplete` field names that make a field secret-class, wherever they stand among the grammar's other tokens (rule 67). */
export const SECRET_AUTOCOMPLETE: ReadonlySet<string> = new Set([
  "cc-number",
  "cc-csc",
  "cc-exp",
  "cc-exp-month",
  "cc-exp-year",
  "one-time-code",
  "current-password",
  "new-password",
]);

/**
 * The words of rule 68: a field is secret-class when one of these stands, as whole words in a row, in its accessible name, its `id` or its
 * `name`, each read as `wordsOf` reads it. The phrases are read the same way, so `cvv2` is `cvv 2` and `contraseña` is `contrasena`.
 */
export const secretWords: Readonly<Record<"passwords" | "pins" | "cardNumbers" | "cardCodes" | "expiries" | "codes", readonly string[]>> = {
  passwords: ["password", "passwd", "pwd", "passcode", "passphrase", "contraseña", "clave", "비밀 번호"],
  pins: ["pin", "nip"],
  cardNumbers: [
    "card number",
    "card num",
    "card no",
    "cc number",
    "cc num",
    "cc no",
    "cardnumber",
    "cardnum",
    "cardno",
    "ccnumber",
    "ccnum",
    "ccno",
    "credit card",
    "debit card",
    "número de tarjeta",
    "número de la tarjeta",
    "no de tarjeta",
    "num de tarjeta",
    "tarjeta de crédito",
    "tarjeta de débito",
    "카드 번호",
  ],
  cardCodes: [
    "cvc",
    "cvv",
    "csc",
    "cvn",
    "cvd",
    "ccv",
    "security code",
    "card code",
    "card verification",
    "verification number",
    "verification value",
    "código de seguridad",
    "보안 코드",
  ],
  expiries: [
    "expiry",
    "expiration",
    "expires",
    "expire",
    "exp date",
    "exp month",
    "exp year",
    "cc exp",
    "card exp",
    "expdate",
    "expmonth",
    "expyear",
    "ccmonth",
    "ccyear",
    "cardmonth",
    "cardyear",
    "mm yy",
    "mm yyyy",
    "valid thru",
    "valid through",
    "vencimiento",
    "caducidad",
    "expiración",
    "mm aa",
    "mm aaaa",
    "유효 기간",
  ],
  codes: [
    "one time",
    "onetime",
    "otp",
    "totp",
    "2fa",
    "mfa",
    "verification code",
    "verify code",
    "sms code",
    "auth code",
    "authentication code",
    "authenticator code",
    "access code",
    "token",
    "código de verificación",
    "código de acceso",
    "código de autenticación",
    "código sms",
    "código de un solo uso",
    "clave dinámica",
    "인증 번호",
    "인증 코드",
  ],
};

/**
 * Rule 68's Korean words, held as parts of a word: Korean writes a label's words together and joins its particles to them (`비밀번호를`, `카드번호입력`), so
 * a word that holds one of these is the kind's, as an id that joins `password` is. A spaced form (`카드 번호`) is a phrase of `secretWords`.
 */
export const koreanStems: Readonly<Record<"passwords" | "cardNumbers" | "cardCodes" | "expiries" | "codes", readonly string[]>> = {
  passwords: ["비밀번호", "패스워드"],
  // biome-ignore lint/security/noSecrets: Korean words for a field's label, not a secret.
  cardNumbers: ["카드번호"],
  cardCodes: ["보안코드"],
  expiries: ["유효기간"],
  codes: ["인증번호", "인증코드"],
};
const joinedStems = (words: readonly string[]): string[] => words.map((word) => wordsOf(word).join(""));
const HANGUL = /^\p{Script=Hangul}+$/u;

/**
 * A field's text as rule 68 reads it, with each run of Korean words also written as one: a spaced label takes its particle on its last word (`카드 번호를`),
 * so the run joined (`카드번호를`) holds the stem where no word alone does.
 */
function fieldWords(text: string): string[] {
  const words = wordsOf(text);
  const runs: string[] = [];
  let run: string[] = [];
  for (const word of [...words, ""]) {
    if (HANGUL.test(word)) {
      run.push(word);
      continue;
    }
    if (run.length > 1) {
      runs.push(run.join(""));
    }
    run = [];
  }
  return [...words, ...runs];
}

/** Parts that make any word holding them secret, as ids join words: `newpassword`, `userpasswd`, `creditcardnumber`. */
export const secretStems: readonly string[] = ["password", "passwd", "contraseña", "cardnumber", ...Object.values(koreanStems).flat()];
const PHRASES: readonly (readonly string[])[] = Object.values(secretWords).flatMap((phrases) => phrases.map(wordsOf));
const STEMS: readonly string[] = joinedStems(secretStems);

/** Whether a phrase of rule 68 stands in `text` as whole words in a row, or a word holds one of its stems. */
export function holdsSecretWords(text: string): boolean {
  return holdsWords(fieldWords(text), PHRASES, STEMS);
}

/** What the box reads of a field to tell whether it is secret-class: its DOM attributes and its accessible name. */
export interface FieldFacts {
  readonly type?: string;
  readonly autocomplete?: string;
  readonly id?: string;
  readonly name?: string;
  /** Its accessible name, as Chrome computes it. */
  readonly label?: string;
}

/** A field's facts from `DOM.describeNode`'s attributes, a flat list of names and values, and its accessible name. */
export function factsOf(attributes: readonly string[], label: string): FieldFacts {
  const facts: Record<string, string> = {};
  for (let index = 0; index + 1 < attributes.length; index += 2) {
    const name = attributes[index]?.toLowerCase();
    if (name === "type" || name === "autocomplete" || name === "id" || name === "name") {
      facts[name] = attributes[index + 1] ?? "";
    }
  }
  return { ...facts, label };
}

export function isPasswordType(facts: FieldFacts): boolean {
  return facts.type?.trim().toLowerCase() === "password";
}

function autocompleteTokens(facts: FieldFacts): string[] {
  return (facts.autocomplete ?? "").toLowerCase().split(/[\t\n\f\r ]+/);
}

/** Rule 67 for what the box reads of a field now; a field once found secret-class in its document stays so (`SecretFields`). */
export function isSecretField(facts: FieldFacts): boolean {
  return (
    isPasswordType(facts) ||
    autocompleteTokens(facts).some((token) => SECRET_AUTOCOMPLETE.has(token)) ||
    [facts.label, facts.id, facts.name].some((text) => text !== undefined && holdsSecretWords(text))
  );
}

/**
 * A sign-in's identifier field by the page's own words (rule 78): a field that is no secret-class field, of a type that takes text (`text`,
 * `email`, `tel`), whose `autocomplete` names `username` or `email`, or whose `type` is `email`, or whose accessible name, `id` or `name` holds
 * an identifier's words (email, username, user id, login, account name) and none of a search's or a number's. Whether the page is a sign-in and not a sign-up is for
 * the fill to find in its form. A secret-class field is never one, whatever it is called.
 */
export function isIdentifierField(facts: FieldFacts): boolean {
  if (isSecretField(facts)) {
    return false;
  }
  const type = facts.type?.trim().toLowerCase() || "text";
  if (type !== "email" && type !== "text" && type !== "tel") {
    return false;
  }
  const tokens = autocompleteTokens(facts);
  if (type === "email" || tokens.includes("username") || tokens.includes("email")) {
    return true;
  }
  return [facts.label, facts.id, facts.name].some((text) => {
    return text !== undefined && holdsIdentifierWords(text);
  });
}

/** What a secret-class field is for (rule 76): a fill types into a `password` or a `code` field; a `card` field waits for a later version. */
export type SecretKind = "password" | "code" | "card";

// Rule 68's words by the kind they make a field, in rule 76's order: a password's, then a PIN's or a one-time code's, then a card's.
const KIND_WORDS: readonly (readonly [SecretKind, readonly (readonly string[])[], readonly string[]])[] = [
  ["password", secretWords.passwords.map(wordsOf), joinedStems(["password", "passwd", "contraseña", ...koreanStems.passwords])],
  ["code", [...secretWords.pins, ...secretWords.codes].map(wordsOf), joinedStems(koreanStems.codes)],
  [
    "card",
    [...secretWords.cardNumbers, ...secretWords.cardCodes, ...secretWords.expiries].map(wordsOf),
    joinedStems(["cardnumber", ...koreanStems.cardNumbers, ...koreanStems.cardCodes, ...koreanStems.expiries]),
  ],
];

/**
 * A secret-class field's kind (rule 76), the first that holds: `password` when its type was `password` in its document (`passwordSeen`) or is
 * now, or its `autocomplete` holds `current-password` or `new-password`; `code` for `one-time-code`; `card` for a `cc-` token; then by rule
 * 68's words in its name, `id` or `name`. None for a field whose words say none of them.
 */
export function secretKind(facts: FieldFacts, passwordSeen: boolean): SecretKind | undefined {
  const tokens = autocompleteTokens(facts);
  if (passwordSeen || isPasswordType(facts) || tokens.includes("current-password") || tokens.includes("new-password")) {
    return "password";
  }
  if (tokens.includes("one-time-code")) {
    return "code";
  }
  if (tokens.some((token) => token.startsWith("cc-"))) {
    return "card";
  }
  const texts = [facts.label, facts.id, facts.name].flatMap((text) => (text === undefined ? [] : [fieldWords(text)]));
  return KIND_WORDS.find(([, phrases, stems]) => texts.some((words) => holdsWords(words, phrases, stems)))?.[0];
}

// The words of rule 68's `codes` that make a field a one-time code's and not a credential a person keeps: a PIN is not one, nor is a token or an access code.
const ONE_TIME_PHRASES: readonly (readonly string[])[] = secretWords.codes
  .filter((phrase) => !["token", "access code", "código de acceso"].includes(phrase))
  .map(wordsOf);
const NOT_A_CODE_PHRASES: readonly (readonly string[])[] = [
  ...secretWords.passwords,
  ...secretWords.cardNumbers,
  ...secretWords.cardCodes,
  ...secretWords.expiries,
].map(wordsOf);
const NOT_A_CODE_STEMS: readonly string[] = joinedStems([
  "password",
  "passwd",
  "contraseña",
  "cardnumber",
  ...koreanStems.passwords,
  ...koreanStems.cardNumbers,
  ...koreanStems.cardCodes,
  ...koreanStems.expiries,
]);
const ONE_TIME_STEMS: readonly string[] = joinedStems(koreanStems.codes);

/**
 * Whether a field is a one-time code's and no other secret-class field's (change `typed-one-time-code`): the kind `code` (rule 76) by `one-time-code` in its
 * `autocomplete` or by a one-time code's words in its name, `id` or `name`, and never one whose type is or was `password`, whose `autocomplete` holds a `cc-` or
 * password token, or whose words are a password's or a card's. A PIN, a token or an access code is none. The one test a call that may type a code is held to.
 */
export function isOneTimeCodeField(facts: FieldFacts, passwordSeen: boolean): boolean {
  if (secretKind(facts, passwordSeen) !== "code") {
    return false;
  }
  const tokens = autocompleteTokens(facts);
  if (tokens.some((token) => token.startsWith("cc-") || token.endsWith("-password"))) {
    return false;
  }
  const texts = [facts.label, facts.id, facts.name].flatMap((text) => (text === undefined ? [] : [fieldWords(text)]));
  if (texts.some((words) => holdsWords(words, NOT_A_CODE_PHRASES, NOT_A_CODE_STEMS))) {
    return false;
  }
  return tokens.includes("one-time-code") || texts.some((words) => holdsWords(words, ONE_TIME_PHRASES, ONE_TIME_STEMS));
}

const CARD_NUMBER_PHRASES: readonly (readonly string[])[] = secretWords.cardNumbers.map(wordsOf);
const CARD_NUMBER_STEMS: readonly string[] = joinedStems(["cardnumber", ...koreanStems.cardNumbers]);

/**
 * A secret-class field of the kind `card` for a card's number (the browser-box spec, rule 112): `cc-number` in its `autocomplete`, or a card
 * number's words in its name, its `id` or its `name`. A card's code or expiry field is none.
 */
export function isCardNumberField(facts: FieldFacts, passwordSeen: boolean): boolean {
  if (secretKind(facts, passwordSeen) !== "card") {
    return false;
  }
  if (autocompleteTokens(facts).includes("cc-number")) {
    return true;
  }
  const texts = [facts.label, facts.id, facts.name].flatMap((text) => (text === undefined ? [] : [fieldWords(text)]));
  return texts.some((words) => holdsWords(words, CARD_NUMBER_PHRASES, CARD_NUMBER_STEMS));
}

/** What the box types into a processor's cardholder name field, which the approving device replaces with the card's name (rule 145). */
export const CARD_HOLDER_PLACEHOLDER = "A Card Holder";
const CARD_NAME_TOKENS: ReadonlySet<string> = new Set(["cc-name", "cc-given-name", "cc-family-name"]);

/** A cardholder name field by its `autocomplete` (rule 145): it takes no part of the test card, only the placeholder. */
export function isCardNameField(facts: FieldFacts): boolean {
  return autocompleteTokens(facts).some((token) => CARD_NAME_TOKENS.has(token));
}

/** Which part of a card a card field takes, as a payment's test card is typed (the browser-box spec, rule 95). */
export type CardPart = "number" | "exp" | "month" | "year" | "code";

const CARD_CODE_PHRASES: readonly (readonly string[])[] = secretWords.cardCodes.map(wordsOf);
const EXPIRY_PHRASES: readonly (readonly string[])[] = secretWords.expiries.map(wordsOf);
const AUTOCOMPLETE_PARTS: readonly (readonly [string, CardPart])[] = [
  ["cc-number", "number"],
  ["cc-exp-month", "month"],
  ["cc-exp-year", "year"],
  ["cc-exp", "exp"],
  ["cc-csc", "code"],
];

/**
 * The part of a card a field of the kind `card` takes (rule 95): by its `autocomplete`, then by rule 68's words for a number, an expiry or a
 * code. None for a field of another kind, or a card field none of these place.
 */
export function cardPart(facts: FieldFacts, passwordSeen: boolean): CardPart | undefined {
  if (secretKind(facts, passwordSeen) !== "card") {
    return undefined;
  }
  const tokens = autocompleteTokens(facts);
  const named = AUTOCOMPLETE_PARTS.find(([token]) => tokens.includes(token));
  if (named !== undefined) {
    return named[1];
  }
  const texts = [facts.label, facts.id, facts.name].flatMap((text) => (text === undefined ? [] : [fieldWords(text)]));
  if (texts.some((words) => holdsWords(words, CARD_NUMBER_PHRASES, CARD_NUMBER_STEMS))) {
    return "number";
  }
  if (texts.some((words) => holdsWords(words, EXPIRY_PHRASES, joinedStems(koreanStems.expiries)))) {
    return "exp";
  }
  return texts.some((words) => holdsWords(words, CARD_CODE_PHRASES, joinedStems(koreanStems.cardCodes))) ? "code" : undefined;
}

/**
 * The secret-class fields the box found, by node key, for one run of Chrome (rule 72): a node key names its document, so a field stays
 * secret-class for as long as its document lasts, whatever it shows later. Memory only.
 */
export class SecretFields {
  readonly #keys = new Set<string>();
  /** Those whose type was `password` when the box read them: a password's field for a fill, whatever a toggle shows later (rule 76). */
  readonly #passwords = new Set<string>();
  /** Those found to be a one-time code's and no other secret-class field's (`isOneTimeCodeField`): the only ones a call that may type a code can type in. */
  readonly #codes = new Set<string>();

  remember(key: string): void {
    this.#keys.add(key);
  }

  /** A field that is a one-time code's (`isOneTimeCodeField`): secret-class, and the one kind a call that may type a code types into. */
  rememberCode(key: string): void {
    this.#keys.add(key);
    if (!this.#passwords.has(key)) {
      this.#codes.add(key);
    }
  }

  /** A field that is secret-class and not a one-time code's, whatever it was found to be before: shut to typed text. */
  rememberHard(key: string): void {
    this.#keys.add(key);
    this.#codes.delete(key);
  }

  /**
   * The fields of a code group (rule 131), every one secret-class from here: they are a one-time code's when every one the box already had as secret-class is, and at
   * least one is. A group that holds a password's or a card's field stays shut to typed text, whole.
   */
  rememberGroup(keys: readonly string[]): void {
    const known = keys.filter((key) => this.#keys.has(key));
    const code = known.length > 0 && known.every((key) => this.#codes.has(key));
    for (const key of keys) {
      if (code) {
        this.rememberCode(key);
      } else {
        this.rememberHard(key);
      }
    }
  }

  /** Whether a field is secret-class and not a one-time code's: the fields no call types into, whatever it says. */
  isHard(key: string): boolean {
    return this.#keys.has(key) && !this.#codes.has(key);
  }

  /** A field whose type was `password` when the box read it: secret-class, and a password's, for as long as its document lasts. */
  rememberPassword(key: string): void {
    this.#keys.add(key);
    this.#passwords.add(key);
    this.#codes.delete(key);
  }

  has(key: string): boolean {
    return this.#keys.has(key);
  }

  /**
   * The fields of the tab `targetId` that are secret-class in a document it has now (rule 158), each for where it stands on the page: `documents` is each
   * frame's current document by frame id, and a key names its tab, frame and document (rule 72), so a field of a document the frame has left no longer counts.
   */
  keysIn(targetId: string, documents: ReadonlyMap<string, string>): string[] {
    return [...this.#keys].filter((key) => {
      const [tab, frame, loader] = key.split("|");
      return tab === targetId && frame !== undefined && loader !== undefined && documents.get(frame) === loader;
    });
  }

  /** Whether any field of the target `targetId` is secret-class, whatever its document: a read page is looked at once, then dropped. */
  anyOf(targetId: string): boolean {
    return [...this.#keys].some((key) => key.startsWith(`${targetId}|`));
  }

  /** Drops every field of a target that is gone (a read's page), so a read leaves nothing behind. */
  forget(targetId: string): void {
    for (const key of [...this.#keys]) {
      if (key.startsWith(`${targetId}|`)) {
        this.#keys.delete(key);
        this.#passwords.delete(key);
        this.#codes.delete(key);
      }
    }
  }

  wasPassword(key: string): boolean {
    return this.#passwords.has(key);
  }
}
