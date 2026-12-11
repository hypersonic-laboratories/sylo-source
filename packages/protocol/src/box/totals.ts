// A checkout's total as the browser box reads it (docs/specs/browser-box/v1.md, rules 113 to 116): money texts in the page's own words, their
// currency marks, the total labels and the paying control's name, and whether they agree. The box reads the top-level document's nodes with
// it, before it keeps a pending checkout and again just before the press; nothing here reads a frame, an address or anything a model wrote.
import { type ObservedNode, readObservation } from "./observation.ts";
import type { UncertainTotal } from "./ops.ts";

/** An amount in a currency's minor units, and the currency's ISO 4217 code. */
export interface Money {
  readonly amount: number;
  readonly currency: string;
}

export type TotalRead =
  | ({
      readonly ok: true;
      /** `charge` when the amount is the one a charge phrase ("you'll be charged", "due now"...) states and no total label or control name did (rule 115). */
      readonly from?: "charge";
      /** `charge` when a charge label is in the page and does not read certain and agree with the amount that stands (rule 115): a mode that reads at the control takes the read as no total. */
      readonly unsure?: "charge";
    } & Money)
  | { readonly ok: false; readonly code: UncertainTotal };

/** A node as the read takes it: what an observation's node line says of it. */
export type TotalNode = Pick<ObservedNode, "depth" | "role" | "ref" | "name">;

/**
 * The current currencies of ISO 4217's table A.1, without its funds, metals and testing codes: the codes a mark may be (rule 114). A code
 * a later amendment adds is no mark until it is added here, and a total in it reads as no total.
 */
export const currencyCodes: readonly string[] = Object.freeze(
  (
    "AED AFN ALL AMD AOA ARS AUD AWG AZN BAM BBD BDT BHD BIF BMD BND BOB BRL BSD BTN BWP BYN BZD CAD CDF CHF CLP CNY COP CRC CUP CVE CZK " +
    "DJF DKK DOP DZD EGP ERN ETB EUR FJD FKP GBP GEL GHS GIP GMD GNF GTQ GYD HKD HNL HTG HUF IDR ILS INR IQD IRR ISK JMD JOD JPY KES KGS " +
    "KHR KMF KPW KRW KWD KYD KZT LAK LBP LKR LRD LSL LYD MAD MDL MGA MKD MMK MNT MOP MRU MUR MVR MWK MXN MYR MZN NAD NGN NIO NOK NPR NZD " +
    "OMR PAB PEN PGK PHP PKR PLN PYG QAR RON RSD RUB RWF SAR SBD SCR SDG SEK SGD SHP SLE SOS SRD SSP STN SVC SYP SZL THB TJS TMT TND TOP " +
    "TRY TTD TWD TZS UAH UGX USD UYU UZS VED VES VND VUV WST XAF XCD XCG XOF XPF YER ZAR ZMW ZWG"
  ).split(" "),
);
const CODES: ReadonlySet<string> = new Set(currencyCodes);

// ISO 4217's exponents that aren't 2 (rule 113): `UYI` is a fund's, kept as the commands spec listed it.
const NO_MINOR: ReadonlySet<string> = new Set([
  "BIF",
  "CLP",
  "DJF",
  "GNF",
  "ISK",
  "JPY",
  "KMF",
  "KRW",
  "PYG",
  "RWF",
  "UGX",
  "UYI",
  "VND",
  "VUV",
  "XAF",
  "XOF",
  "XPF",
]);
const THREE_MINOR: ReadonlySet<string> = new Set(["BHD", "IQD", "JOD", "KWD", "LYD", "OMR", "TND"]);

/** A currency's minor unit: how many digits its amounts have after the point (ISO 4217's exponent). */
export function minorUnit(currency: string): number {
  if (NO_MINOR.has(currency)) {
    return 0;
  }
  return THREE_MINOR.has(currency) ? 3 : 2;
}

/** Whether a text is a currency code a mark may be: three capitals of a current currency (rule 114). */
export function isCurrencyCode(value: string): boolean {
  return CODES.has(value);
}

// The symbols of rule 114: each names one currency, or one by the merchant's host's last label from those it may stand for.
type Symbol = { readonly currency: string } | { readonly byHost: Readonly<Record<string, string>>; readonly family: readonly string[] };

const DOLLAR_HOSTS: Readonly<Record<string, string>> = {
  us: "USD",
  com: "USD",
  net: "USD",
  org: "USD",
  shop: "USD",
  store: "USD",
  app: "USD",
  io: "USD",
  dev: "USD",
  mx: "MXN",
  ca: "CAD",
  au: "AUD",
  nz: "NZD",
  sg: "SGD",
  hk: "HKD",
  ar: "ARS",
  cl: "CLP",
};
const SYMBOLS: ReadonlyMap<string, Symbol> = new Map<string, Symbol>([
  ["US$", { currency: "USD" }],
  ["CA$", { currency: "CAD" }],
  ["A$", { currency: "AUD" }],
  ["AU$", { currency: "AUD" }],
  ["NZ$", { currency: "NZD" }],
  ["MX$", { currency: "MXN" }],
  ["HK$", { currency: "HKD" }],
  ["S$", { currency: "SGD" }],
  ["R$", { currency: "BRL" }],
  ["€", { currency: "EUR" }],
  ["£", { currency: "GBP" }],
  ["₹", { currency: "INR" }],
  ["₩", { currency: "KRW" }],
  ["₪", { currency: "ILS" }],
  ["₱", { currency: "PHP" }],
  ["₺", { currency: "TRY" }],
  ["₫", { currency: "VND" }],
  ["₦", { currency: "NGN" }],
  ["฿", { currency: "THB" }],
  ["₴", { currency: "UAH" }],
  ["zł", { currency: "PLN" }],
  ["Kč", { currency: "CZK" }],
  ["$", { byHost: DOLLAR_HOSTS, family: [...new Set(Object.values(DOLLAR_HOSTS))] }],
  ["¥", { byHost: { jp: "JPY", cn: "CNY" }, family: ["JPY", "CNY"] }],
  ["kr", { byHost: { se: "SEK", no: "NOK", dk: "DKK" }, family: ["SEK", "NOK", "DKK", "ISK"] }],
]);
// Longest first, so `US$` is read where it stands rather than the `$` it ends with.
const SYMBOLS_LONGEST: readonly string[] = [...SYMBOLS.keys()].sort((a, b) => [...b].length - [...a].length);

const LETTER = /\p{L}/u;
const NUMBER_RUN = /[0-9](?:[0-9.,' ]*[0-9])?/g;
const GROUPED = /^[0-9]{1,3}([,. '])[0-9]{3}(?:\1[0-9]{3})*$/;
const MINUS = /[-−–] ?$/;

/** A mark as it stands in a text: where it starts and ends there, whether it is a code, and the currencies it may name. */
interface Mark {
  readonly start: number;
  readonly end: number;
  readonly code: boolean;
  /** The one currency it names alone; undefined for a symbol the merchant's host settles none for. */
  readonly currency: string | undefined;
  /** The currencies it may stand for, which a code beside it must be among. */
  readonly family: readonly string[];
}

const isLetter = (char: string | undefined): boolean => char !== undefined && LETTER.test(char);
const CODE_FORM = /^[A-Z]{3}$/;
// The lengths a mark has in UTF-16 units, longest first: a code's 3, and each symbol's.
const MARK_LENGTHS: readonly number[] = [...new Set([3, ...SYMBOLS_LONGEST.map((symbol) => symbol.length)])].sort((a, b) => b - a);

/** The last label of a host, in lowercase, without a trailing dot. */
function lastLabel(host: string): string {
  return host.toLowerCase().replace(/\.$/, "").split(".").at(-1) ?? "";
}

// The mark that is exactly text[start, end), with no letter beside a code, nor beside a symbol's end that is a letter (`kr` in `kroner`).
function markOf(text: string, start: number, end: number, host: string): Mark | undefined {
  if (start < 0 || end > text.length) {
    return undefined;
  }
  const found = text.slice(start, end);
  if (CODE_FORM.test(found)) {
    return isCurrencyCode(found) && !isLetter(text[start - 1]) && !isLetter(text[end])
      ? { start, end, code: true, currency: found, family: [found] }
      : undefined;
  }
  const symbol = SYMBOLS.get(found);
  const chars = [...found];
  if (symbol === undefined || (isLetter(chars[0]) && isLetter(text[start - 1])) || (isLetter(chars.at(-1)) && isLetter(text[end]))) {
    return undefined;
  }
  return "currency" in symbol
    ? { start, end, code: false, currency: symbol.currency, family: [symbol.currency] }
    : { start, end, code: false, currency: symbol.byHost[lastLabel(host)], family: symbol.family };
}

// The longest mark ending at `end`, or at one space before it.
function markBefore(text: string, end: number, host: string): Mark | undefined {
  const at = text[end - 1] === " " ? end - 1 : end;
  for (const length of MARK_LENGTHS) {
    const mark = markOf(text, at - length, at, host);
    if (mark !== undefined) {
      return mark;
    }
  }
  return undefined;
}

// The longest mark starting at `start`, or one space after it.
function markAfter(text: string, start: number, host: string): Mark | undefined {
  const at = text[start] === " " ? start + 1 : start;
  return markAt(text, at, host);
}

function markAt(text: string, at: number, host: string): Mark | undefined {
  for (const length of MARK_LENGTHS) {
    const mark = markOf(text, at, at + length, host);
    if (mark !== undefined) {
      return mark;
    }
  }
  return undefined;
}

/** Whether a text holds a mark anywhere (rule 114): one outside a money text makes a name unreadable. */
function holdsMark(text: string, host: string): boolean {
  for (let at = 0; at < text.length; at++) {
    if (markAt(text, at, host) !== undefined) {
      return true;
    }
  }
  return false;
}

/** The currency one mark, or two, name together (rule 114); undefined when they name none for sure. */
function currencyOf(marks: readonly Mark[]): string | undefined {
  const [first, second] = marks;
  if (first === undefined || second === undefined) {
    return first?.currency;
  }
  const code = [first, second].find((mark) => mark.code);
  if (code !== undefined) {
    const other = code === first ? second : first;
    return other.family.includes(code.currency ?? "") ? code.currency : undefined;
  }
  return first.currency !== undefined && first.currency === second.currency ? first.currency : undefined;
}

/** A number read with a currency's minor unit (rule 113): its amount in minor units, or undefined for one that breaks the rule. */
export function numberAmount(number: string, minor: number): number | undefined {
  const split = fractionOf(number, minor);
  const whole = split?.whole ?? number;
  if (!isWhole(whole, split?.point)) {
    return undefined;
  }
  const amount = Number(whole.replace(/[^0-9]/g, "")) * 10 ** minor + (split?.fraction ?? 0);
  return Number.isSafeInteger(amount) && amount >= 1 ? amount : undefined;
}

// The fraction a number ends with: a `.` or a `,` then exactly the currency's digits, the character standing nowhere before it.
function fractionOf(number: string, minor: number): { readonly whole: string; readonly point: string; readonly fraction: number } | undefined {
  if (minor === 0) {
    return undefined;
  }
  const [, whole, point, digits] = number.match(new RegExp(`^(.*[0-9])([.,])([0-9]{${minor}})$`)) ?? [];
  if (whole === undefined || point === undefined || digits === undefined || whole.includes(point)) {
    return undefined;
  }
  return { whole, point, fraction: Number(digits) };
}

// Digits alone, or 1 to 3 digits then groups of a separator and 3 digits, each separator the same and not the fraction's.
function isWhole(whole: string, point: string | undefined): boolean {
  if (/^[0-9]+$/.test(whole)) {
    return true;
  }
  const separator = whole.match(GROUPED)?.at(1);
  return separator !== undefined && separator !== point;
}

/** What a text says of money: an amount, money whose currency the host doesn't settle, no money in it at all, or digits that aren't one. */
type Said =
  | { readonly kind: "money"; readonly money: Money }
  | { readonly kind: "unknown_currency" }
  | { readonly kind: "none" }
  | { readonly kind: "unreadable" };

const NONE: Said = { kind: "none" };
const UNREADABLE: Said = { kind: "unreadable" };
const UNKNOWN: Said = { kind: "unknown_currency" };

// One number at [start, end) and the marks around it, as one money text: its amount, or why it isn't one.
function moneyAt(text: string, start: number, end: number, host: string): { readonly said: Said; readonly from: number; readonly to: number } {
  const before = markBefore(text, start, host);
  const after = markAfter(text, end, host);
  const marks = [before, after].filter((mark): mark is Mark => mark !== undefined);
  const from = before?.start ?? start;
  const to = after?.end ?? end;
  if (marks.length === 0 || MINUS.test(text.slice(0, from))) {
    return { said: UNREADABLE, from, to };
  }
  const currency = currencyOf(marks);
  if (currency === undefined) {
    return { said: UNKNOWN, from, to };
  }
  const amount = numberAmount(text.slice(start, end), minorUnit(currency));
  return { said: amount === undefined ? UNREADABLE : { kind: "money", money: { amount, currency } }, from, to };
}

/**
 * The one money text a name holds, with no digit or mark outside it (rule 115): its amount; `unknown_currency` for one whose currency the
 * host doesn't settle; `none` for a name with no digit; `unreadable` for any other.
 */
export function moneyHeld(text: string, host: string): Said {
  const runs = [...text.matchAll(NUMBER_RUN)];
  const [run] = runs;
  if (run === undefined) {
    return NONE;
  }
  if (runs.length > 1) {
    return UNREADABLE;
  }
  const { said, from, to } = moneyAt(text, run.index, run.index + run[0].length, host);
  return holdsMark(text.slice(0, from), host) || holdsMark(text.slice(to), host) ? UNREADABLE : said;
}

/** A text that is one money text and nothing else, as a label's next nodes joined are (rule 115). */
function moneyAlone(text: string, host: string): Said {
  const runs = [...text.matchAll(NUMBER_RUN)];
  const [run] = runs;
  if (run === undefined || runs.length > 1) {
    return run === undefined ? NONE : UNREADABLE;
  }
  const { said, from, to } = moneyAt(text, run.index, run.index + run[0].length, host);
  return from === 0 && to === text.length ? said : UNREADABLE;
}

/** Rule 68's reading of a text as words: decomposed, marks gone, case and digits split apart, lowercase, split at what isn't a letter or number. */
export function totalWords(text: string): string[] {
  const plain = text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2")
    .replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, "$1 $2")
    .replace(/(\p{L})(\p{N})/gu, "$1 $2")
    .replace(/(\p{N})(\p{L})/gu, "$1 $2")
    .toLowerCase();
  return plain.split(/[^\p{L}\p{N}]+/u).filter((word) => word !== "");
}

/** The phrases a total label starts with, and the words none of a label's may be (rule 115). */
export const totalPhrases: readonly string[] = Object.freeze([
  "total",
  "order total",
  "grand total",
  "estimated total",
  "amount due",
  "due today",
  "you pay",
  "importe total",
  "monto total",
  "a pagar",
]);
export const notTotalWords: readonly string[] = Object.freeze([
  "before",
  "excluding",
  "excl",
  "savings",
  "saved",
  "save",
  "discount",
  "discounts",
  "item",
  "items",
  "antes",
  "sin",
  "ahorro",
  "ahorras",
  "descuento",
  "descuentos",
  "articulo",
  "articulos",
  "producto",
  "productos",
]);
const PHRASES: readonly (readonly string[])[] = totalPhrases.map(totalWords);
const NOT_TOTAL: ReadonlySet<string> = new Set(notTotalWords.flatMap(totalWords));
const LABEL_ROLES: ReadonlySet<string> = new Set(["text", "heading"]);
/** The most nodes after a label whose names together are its amount, whatever each name is. */
const MAX_PARTS = 4;
/**
 * The most nodes after a label whose names together are its amount when every name but the first and the last is one character, as a page that
 * draws its total one character at a time writes `USD`, `$`, `1`, `.`, `0`, `0`: 18 characters and two marks, at most 24 characters joined.
 */
const MAX_CHARACTER_PARTS = 20;

/** Whether a node is a total label (rule 115): a `text` or `heading` whose words start with a phrase and hold none that says it isn't the total. */
export function isTotalLabel(node: Pick<TotalNode, "role" | "name">): boolean {
  if (!LABEL_ROLES.has(node.role) || node.name === undefined) {
    return false;
  }
  const words = totalWords(node.name);
  return PHRASES.some((phrase) => phrase.every((word, at) => words[at] === word)) && !words.some((word) => NOT_TOTAL.has(word));
}

// The one characters a run longer than MAX_PARTS may hold between its first and its last name: a digit, a number's separator or a one-character symbol.
const RUN_CHARACTER = new RegExp(
  `^(?:[0-9.,']|${SYMBOLS_LONGEST.filter((symbol) => [...symbol].length === 1)
    .map((symbol) => symbol.replace(/[$]/g, "\\$&"))
    .join("|")})$`,
  "u",
);
// A name that may go on with a money text: one starting with a digit, a separator or a mark.
const GOES_ON = /^[0-9.,']/;
// A run's last name that leaves its amount open: a digit or a separator alone. A run that ends in a mark has closed its amount.
const LAST_CHARACTER = /^[0-9.,']$/;

// Whether a name is one mark and nothing else (rule 114).
function isMarkAlone(name: string, host: string): boolean {
  return markOf(name, 0, name.length, host) !== undefined;
}

// Whether the names of a run of nodes may be read together: any 1 to MAX_PARTS of them, or up to MAX_CHARACTER_PARTS when each name is one
// character but the first and the last, which may each be a mark alone.
function runShape(names: readonly string[], host: string): boolean {
  if (names.length <= MAX_PARTS) {
    return true;
  }
  return (
    names.length <= MAX_CHARACTER_PARTS &&
    names.every((name, at) => RUN_CHARACTER.test(name) || ((at === 0 || at === names.length - 1) && isMarkAlone(name, host)))
  );
}

// A code alone, then a money text whose only mark is a symbol before its number (`USD`, `$1.00`): the money text in the code's currency when the
// symbol may stand for it, two marks with no currency in common otherwise (rule 114), and unreadable in any other shape.
function codeThenSymbol(code: string, rest: string, host: string): Said {
  const runs = [...rest.matchAll(NUMBER_RUN)];
  const [run] = runs;
  if (run === undefined || runs.length > 1) {
    return UNREADABLE;
  }
  const start = run.index;
  const end = start + run[0].length;
  const before = markBefore(rest, start, host);
  if (before === undefined || before.code || before.start !== 0 || end !== rest.length) {
    return UNREADABLE;
  }
  if (!before.family.includes(code)) {
    return UNKNOWN;
  }
  const amount = numberAmount(rest.slice(start, end), minorUnit(code));
  return amount === undefined ? UNREADABLE : { kind: "money", money: { amount, currency: code } };
}

// What a run's names joined with nothing between say: one money text and nothing else, or a code alone then such a text with a symbol.
function runSays(names: readonly string[], host: string): Said {
  const alone = moneyAlone(names.join(""), host);
  const [first = ""] = names;
  if (alone.kind === "money" || alone.kind === "unknown_currency" || names.length < 2 || !isCurrencyCode(first)) {
    return alone;
  }
  return codeThenSymbol(first, names.slice(1).join(""), host);
}

/**
 * The amount the nodes after a label with no digit in its name state (rule 115): the longest run of the text nodes right after it at its depth that
 * `runShape` lets be read together and `runSays` reads as money, as a page writes `$`, `24` and `.99` apart. Unreadable when the run may stop inside
 * an amount or a second one follows: the node right after it, of any role and at any depth, has a name starting with a digit, a separator or a mark,
 * or, after a run whose last name is a digit or a separator, is a text node at the label's depth. `end` is the run's last node; `said` is NONE
 * when no run reads.
 */
function runAfter(nodes: readonly TotalNode[], at: number, host: string): { readonly said: Said; readonly end: number } {
  const label = nodes[at];
  const names: string[] = [];
  let best: Said = NONE;
  let end = at;
  for (let next = at + 1; next <= at + MAX_CHARACTER_PARTS && next < nodes.length; next++) {
    const node = nodes[next];
    if (node === undefined || node.role !== "text" || node.depth !== label?.depth) {
      break;
    }
    names.push(node.name ?? "");
    const said = runShape(names, host) ? runSays(names, host) : NONE;
    if (said.kind === "money" || said.kind === "unknown_currency") {
      best = said;
      end = next;
    }
  }
  return { said: best !== NONE && goesOn(nodes, at, end, host) ? UNREADABLE : best, end };
}

// Whether the amount a run from after the label at `at` to `end` reads may go on past it, or a second one follows (`runAfter`).
function goesOn(nodes: readonly TotalNode[], at: number, end: number, host: string): boolean {
  const after = nodes[end + 1];
  if (after === undefined) {
    return false;
  }
  const name = after.name ?? "";
  if (GOES_ON.test(name) || markAt(name, 0, host) !== undefined) {
    return true;
  }
  return LAST_CHARACTER.test(nodes[end]?.name ?? "") && after.role === "text" && after.depth === nodes[at]?.depth;
}

// A label's amount: the money text its name holds; or, with no digit in it, what the run of nodes after it states (`runAfter`).
function labelAmount(nodes: readonly TotalNode[], at: number, host: string): Said {
  const label = nodes[at];
  const held = moneyHeld(label?.name ?? "", host);
  if (held.kind !== "none" || label === undefined) {
    return held;
  }
  return runAfter(nodes, at, host).said;
}

/**
 * The phrases a confirm dialog states what it charges with (rule 115): a second list, read only in a strict shape (`chargeAmount`) and only when no total
 * label or control name settled the total. A label starting with one is a charge label.
 */
export const chargePhrases: readonly string[] = Object.freeze([
  "charged today",
  "you'll be charged",
  "you will be charged",
  "pay today",
  "due now",
  "payment due",
  "today's charge",
  "se te cobrara",
  "cobro de hoy",
  "pagas hoy",
  "a pagar hoy",
]);
const CHARGE_PHRASES: readonly (readonly string[])[] = chargePhrases.map(totalWords);
const DIGIT = /\p{N}/u;
// The one word a charge label may add to its phrase and its amount.
const WHEN_WORD = /(^|[^\p{L}\p{N}])(?:today|now|hoy|ahora)(?![\p{L}\p{N}])/iu;
const SEPARATORS = /^[\s:]+|[\s:.]+$/g;

// A charge phrase as a pattern over a decomposed text, each letter free to carry marks, so what stands after it is the rest the shape reads.
const WORD_CHARS = ["\\p{L}", "\\p{N}"].join("");
const GAP = `[^${WORD_CHARS}]`;
const phrasePattern = (phrase: readonly string[]): RegExp =>
  new RegExp(`^${GAP}*${phrase.map((word) => [...word].map((char) => `${char}\\p{M}*`).join("")).join(`${GAP}+`)}(?![${WORD_CHARS}])`, "iu");
const CHARGE_PATTERNS: readonly RegExp[] = CHARGE_PHRASES.map(phrasePattern);

/** Whether a node is a charge label (rule 115): a `text` or `heading` whose words start with a charge phrase and that isn't a total label already. */
function isChargeLabel(node: TotalNode): boolean {
  if (!LABEL_ROLES.has(node.role) || node.name === undefined || isTotalLabel(node)) {
    return false;
  }
  const words = totalWords(node.name);
  return CHARGE_PHRASES.some((phrase) => phrase.every((word, at) => words[at] === word));
}

// What a charge label's name says after its phrase, less the one `today` or `now` it may hold; undefined when the phrase is not where it should be.
function afterChargePhrase(name: string): string | undefined {
  const decomposed = name.normalize("NFD");
  const found = CHARGE_PATTERNS.map((pattern) => pattern.exec(decomposed)).find((match) => match !== null);
  if (found === null || found === undefined) {
    return undefined;
  }
  return decomposed.slice(found[0].length).normalize("NFC").replace(WHEN_WORD, "$1").replace(SEPARATORS, "");
}

// The roles that read as more of what a charge label says: a node after its amount in one of them, at any depth, may qualify the amount.
const QUALIFYING_ROLES: ReadonlySet<string> = new Set(["text", "link", "heading"]);
const qualifies = (node: TotalNode | undefined): boolean => node !== undefined && QUALIFYING_ROLES.has(node.role);

// The amount after a charge label with none in its name: what the run of nodes after it states (`runAfter`), and only when the next node in document
// order, at any depth, is no text, link or heading (so `$8.00` then `/ user` is no amount).
function chargeFollowing(nodes: readonly TotalNode[], at: number, host: string): Said {
  const { said, end } = runAfter(nodes, at, host);
  return said.kind === "none" || qualifies(nodes[end + 1]) ? UNREADABLE : said;
}

/**
 * A charge label's amount (rule 115), in one of two shapes and no other: its own name is the phrase, one money text and at most one of `today`, `now`,
 * `hoy`, `ahora`, with nothing else in it; or its name is the phrase (and that one word) alone and the nodes after it are one money text and nothing else.
 * In both the node right after the amount, at any depth, is no text, link or heading. Any other label starting with a charge phrase is unreadable.
 */
function chargeAmount(nodes: readonly TotalNode[], at: number, host: string): Said {
  const rest = afterChargePhrase(nodes[at]?.name ?? "");
  if (rest === undefined) {
    return UNREADABLE;
  }
  if (rest === "") {
    return chargeFollowing(nodes, at, host);
  }
  return DIGIT.test(rest) && !qualifies(nodes[at + 1]) ? moneyAlone(rest, host) : UNREADABLE;
}

// What every label and the control say (rule 116), with the charge labels' too when `charge` is set.
function readSaid(nodes: readonly TotalNode[], control: string | undefined, host: string, charge: boolean): TotalRead {
  const said: Said[] = [];
  nodes.forEach((node, at) => {
    if (isTotalLabel(node)) {
      const amount = labelAmount(nodes, at, host);
      said.push(amount.kind === "none" ? UNREADABLE : amount);
    } else if (charge && isChargeLabel(node)) {
      said.push(chargeAmount(nodes, at, host));
    }
  });
  const button = control === undefined ? undefined : nodes.find((node) => node.ref === control);
  const named = moneyHeld(button?.name ?? "", host);
  if (named.kind !== "none") {
    said.push(named);
  }
  if (said.some((each) => each.kind === "unknown_currency")) {
    return { ok: false, code: "unknown_currency" };
  }
  const amounts = said.flatMap((each) => (each.kind === "money" ? [each.money] : []));
  const [first] = amounts;
  if (first === undefined || amounts.length !== said.length) {
    return { ok: false, code: "no_total" };
  }
  if (amounts.some((money) => money.amount !== first.amount || money.currency !== first.currency)) {
    return { ok: false, code: "totals_differ" };
  }
  return { ok: true, amount: first.amount, currency: first.currency };
}

/**
 * A checkout's total as rule 116 reads it, from the top-level document's nodes in an observation's order: every total label's amount and the
 * control's own name, all agreeing. `control` is the ref of the control that pays; one no node has says nothing. A page that read as no total that
 * way may state what it charges in a charge label (rule 115): the read is then `from: "charge"`, which only a mode that takes it accepts; a read that
 * stood while a charge label does not agree with it is `unsure: "charge"`.
 */
export function readTotal(nodes: readonly TotalNode[], control: string | undefined, host: string): TotalRead {
  const read = readSaid(nodes, control, host, false);
  const charged = readSaid(nodes, control, host, true);
  if (read.ok) {
    return charged.ok ? read : { ...read, unsure: "charge" };
  }
  if (read.code !== "no_total") {
    return read;
  }
  return charged.ok ? { ...charged, from: "charge" } : read;
}

/** `read_total` (the spec's operation): the total of an observation's node lines, or `not_an_observation` for a text that isn't one. */
export function readTotalText(text: string, control: string, host: string): TotalRead | { readonly ok: false; readonly code: "not_an_observation" } {
  const read = readObservation(text);
  return read.ok ? readTotal(read.observation.nodes, control, host) : read;
}
