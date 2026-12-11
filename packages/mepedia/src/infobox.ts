// Typed info boxes: the fields each kind of page keeps in its box, how a value of each type is written and read, and the box a page draws
// from the rows its article states. Pure, with a `now` the caller passes in (the package has no clock): "3 May 1990 (36)" is worked out when
// the box is drawn, never stored, so it never goes stale.
//
// A row whose key is in the page's template is drawn in the template's order with the template's label; any other row is still drawn,
// after them, in the article's order. A row the template or the floor marks private goes in the box's private group, hidden until shown.

import type { PageType } from "./address.ts";
import { type InfoboxRow, predicateLabel } from "./article.ts";

/** The kinds of page a box has a template for: the ten kinds, and the person's own page, which holds more. */
export type TemplateKind = PageType | "you";

/**
 * How a field's value is written, and drawn:
 * - `text`: words as they are.
 * - `date`: `YYYY-MM-DD`, `--MM-DD` (no year), `YYYY-MM` or `YYYY`, drawn "3 May 1990".
 * - `age`: a date drawn with the age it makes: "3 May 1990 (36)".
 * - `when`: a date drawn with how far off it is: "12 Nov 2026 (in 12 days)".
 * - `page`: a page as `[[type/slug|Label]]` when the page is known, else words.
 * - `list`: items separated by `; `.
 * - `enum`: one of the field's own words.
 * - `span`: the row's own span (`{from..to}`), drawn "2019 to 2021".
 */
export type FieldFormat = "text" | "date" | "age" | "when" | "page" | "list" | "enum" | "span";

export interface InfoboxField {
  readonly key: string;
  readonly label: string;
  readonly format: FieldFormat;
  /** The words an `enum` takes. */
  readonly options?: readonly string[];
  /** Drawn in the private group, hidden until the person shows it. */
  readonly private?: true;
  /** What a writer is told the field is, in a few words. */
  readonly hint?: string;
}

const text = (key: string, label: string, hint?: string): InfoboxField => ({ key, label, format: "text", ...(hint === undefined ? {} : { hint }) });
const date = (key: string, label: string): InfoboxField => ({ key, label, format: "date" });
const age = (key: string, label: string): InfoboxField => ({ key, label, format: "age" });
const page = (key: string, label: string, hint?: string): InfoboxField => ({ key, label, format: "page", ...(hint === undefined ? {} : { hint }) });
const list = (key: string, label: string, options: { private?: true; pages?: true } = {}): InfoboxField => ({
  key,
  label,
  format: "list",
  ...(options.private === true ? { private: true as const } : {}),
  ...(options.pages === true ? { hint: "pages" } : {}),
});
const choice = (key: string, label: string, options: readonly string[]): InfoboxField => ({ key, label, format: "enum", options });

/** How the subject relates to the person: first on every page but the person's own, drawn as the box's callout. */
export const CALLOUT_KEY = "subject_connection";
const CONNECTION: InfoboxField = text(CALLOUT_KEY, "Relation", "how they relate to the person, by name");

/** The fields of each kind's box, in the order they are drawn. */
export const INFOBOX_TEMPLATES: Readonly<Record<TemplateKind, readonly InfoboxField[]>> = {
  person: [
    CONNECTION,
    age("birthday", "Birthday"),
    page("based_in", "Lives in"),
    text("role", "Role"),
    page("workplace", "Works at"),
    page("partner", "Partner"),
    list("children", "Children", { pages: true }),
    list("parents", "Parents", { pages: true }),
    date("met", "Met"),
  ],
  you: [
    age("birthday", "Birthday"),
    page("based_in", "Lives in", "the place they live now, never where somebody else is from or studied"),
    text("role", "Occupation", "what they do for work, as a note says it"),
    page("workplace", "Works at", "the organisation they work for or run (never one of its products), by its page"),
    page("partner", "Partner", "their wife, husband or partner, by name"),
    list("children", "Children", { pages: true }),
    list("parents", "Parents", { pages: true }),
    list("siblings", "Siblings", { pages: true }),
    list("languages", "Languages"),
    list("diet", "Diet"),
    list("allergy", "Allergies", { private: true }),
    list("medication", "Medication", { private: true }),
    list("condition", "Conditions", { private: true }),
    date("member_since", "With your Sylo since"),
  ],
  pet: [CONNECTION, text("species", "Species"), text("breed", "Breed"), age("birthday", "Birthday"), date("adopted", "Adopted"), page("vet", "Vet")],
  place: [
    CONNECTION,
    choice("type", "Type", ["home", "city", "restaurant", "shop", "venue", "park", "office", "school", "hospital"]),
    page("location", "In"),
    { ...text("address", "Address"), private: true },
    { key: "visited", label: "Visited", format: "span" },
  ],
  event: [
    CONNECTION,
    { key: "date", label: "Date", format: "when" },
    page("location", "Where"),
    list("with", "With", { pages: true }),
    choice("status", "Status", ["planned", "done"]),
  ],
  project: [
    CONNECTION,
    choice("status", "Status", ["planned", "active", "paused", "done"]),
    date("started", "Started"),
    date("due", "Due"),
    text("role", "Role"),
    list("with", "With", { pages: true }),
  ],
  decision: [CONNECTION, date("decided", "Decided"), choice("status", "Status", ["open", "made"]), text("chosen", "Chosen"), text("why", "Why")],
  work: [
    CONNECTION,
    choice("form", "Form", ["book", "film", "song", "show", "game", "article"]),
    text("creator", "By"),
    date("released", "Released"),
    choice("status", "Status", ["to read", "reading", "done"]),
    text("rating", "Rating"),
  ],
  org: [
    CONNECTION,
    choice("type", "Type", ["employer", "school", "clinic", "club", "shop"]),
    page("based_in", "Based in"),
    text("your_role", "Role"),
    date("since", "Since"),
  ],
  interest: [CONNECTION, date("since", "Since"), text("level", "Level"), list("related", "Related", { pages: true })],
  concept: [CONNECTION, date("since", "Since"), text("level", "Level"), list("related", "Related", { pages: true })],
};

/**
 * Keys whose values are private on any page, whatever its template says: health, medication, conditions, religion, sexuality, money and
 * account numbers, an exact address, government ids. The floor holds even where the model chose another key for them.
 */
const PRIVATE_KEYS: ReadonlySet<string> = new Set([
  "allergy",
  "intolerance",
  "medication",
  "condition",
  "religion",
  "sexuality",
  "salary",
  "income",
  "net_worth",
  "debt",
  "bank_account",
  "account_number",
  "iban",
  "card_number",
  "address",
  "home_address",
  "passport",
  "passport_number",
  "ssn",
  "national_id",
  "tax_id",
  "licence_number",
  "license_number",
]);

/** The template field a key names on a kind of page, if it has one. */
export function fieldOf(kind: TemplateKind, key: string): InfoboxField | undefined {
  return INFOBOX_TEMPLATES[kind].find((field) => field.key === key);
}

/** Whether a row is private on this kind of page: its template says so, or the floor does. */
export function isPrivateKey(kind: TemplateKind, key: string): boolean {
  return fieldOf(kind, key)?.private === true || PRIVATE_KEYS.has(key);
}

// ── Dates ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface DateParts {
  readonly year?: number;
  readonly month?: number;
  readonly day?: number;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DATE = /^(?:(\d{4})-(\d{2})-(\d{2})|--(\d{2})-(\d{2})|(\d{4})-(\d{2})|(\d{4}))$/;

/** A date as the article writes it (`1990-05-03`, `--11-03`, `1990-05`, `1990`), or undefined for anything else or a day the calendar lacks. */
export function parseDate(value: string): DateParts | undefined {
  const groups = value.trim().match(DATE)?.slice(1);
  if (groups === undefined) {
    return undefined;
  }
  const [y1, m1, d1, m2, d2, y3, m3, y4] = groups;
  const year = numberOf(y1 ?? y3 ?? y4);
  const month = numberOf(m1 ?? m2 ?? m3);
  const day = numberOf(d1 ?? d2);
  if (month !== undefined && (month < 1 || month > 12)) {
    return undefined;
  }
  // a yearless 29 February is a real day; a dated one is checked against its year
  if (day !== undefined && month !== undefined && (day < 1 || day > daysIn(year ?? 2000, month))) {
    return undefined;
  }
  return { ...(year === undefined ? {} : { year }), ...(month === undefined ? {} : { month }), ...(day === undefined ? {} : { day }) };
}

function numberOf(digits: string | undefined): number | undefined {
  return digits === undefined ? undefined : Number(digits);
}

function daysIn(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/**
 * A date as a reader says it, the one way Mepedia writes a day: month first, "May 3, 1990", "Nov 3", "May 1990", "1990". With `now`, the year
 * of a whole day in the current year is left out ("May 3"; "May 2026" and "2026" keep theirs), and only that year: any other year is kept. Without `now` the year is always written (an export
 * outlives the day it was made).
 */
export function formatDate(parts: DateParts, now?: number): string {
  const { month, day } = parts;
  const year =
    parts.year !== undefined && now !== undefined && month !== undefined && day !== undefined && parts.year === new Date(now).getFullYear()
      ? undefined
      : parts.year;
  const name = month === undefined ? undefined : MONTHS[month - 1];
  const head = [name, day === undefined ? undefined : String(day)].filter((each): each is string => each !== undefined).join(" ");
  if (year === undefined) {
    return head;
  }
  if (head === "") {
    return String(year);
  }
  return day === undefined ? `${head} ${year}` : `${head}, ${year}`;
}

// ── Dates inside a fact's words ──────────────────────────────────────────────────────────────────────────────────────────────────────────

const MONTH_NUMBER = new Map<string, number>([
  ["january", 1],
  ["february", 2],
  ["march", 3],
  ["april", 4],
  ["may", 5],
  ["june", 6],
  ["july", 7],
  ["august", 8],
  ["september", 9],
  ["october", 10],
  ["november", 11],
  ["december", 12],
  ["jan", 1],
  ["feb", 2],
  ["mar", 3],
  ["apr", 4],
  ["jun", 6],
  ["jul", 7],
  ["aug", 8],
  ["sep", 9],
  ["sept", 9],
  ["oct", 10],
  ["nov", 11],
  ["dec", 12],
]);

const MONTH_WORD = /(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sept(?:ember)?|Sep|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)/
  .source;
// A date is never glued to a letter, a digit or a date's own joiners on either side, so a version, a time or a phone number is left alone.
const BEFORE = /(?<![\p{L}\p{N}.:/-])/u.source;
const AFTER_YEAR = /(?![\p{L}\p{N}:/-])/u.source;
// "14 September, noted" and "since 14 September." are dates; "2 March meetings" is not, so a day and month with no year need a clear end (a stop, or a word that follows a date).
const AFTER_MONTH =
  /(?=$|\s*[.,;:!?)\]—–-]|\s+(?:and|or|to|at|for|when|until|through|is|was|in|on|with|but|so|each|every|next|this|yearly|annually|from|till|before|after|by|as|if|that|which|who|while|then|where|because|since|only|too|also|again|instead|onwards)\b)/u
    .source;
const DAY = /(\d{1,2})(?:st|nd|rd|th)?/.source;
const DAY_FIRST_YEAR = new RegExp(`${BEFORE}${DAY}\\s+${MONTH_WORD}\\.?,?\\s+(\\d{4})${AFTER_YEAR}`, "gu");
const MONTH_FIRST_YEAR = new RegExp(`${BEFORE}${MONTH_WORD}\\.?\\s+${DAY},?\\s+(\\d{4})${AFTER_YEAR}`, "gu");
const LONG_MONTH = /(January|February|March|April|June|July|August|September|October|November|December)/.source;
const MONTH_FIRST_BARE = new RegExp(`${BEFORE}${LONG_MONTH}\\s+${DAY}(?![\\p{L}\\p{N}])${AFTER_MONTH}`, "gu");
const DAY_FIRST_BARE = new RegExp(`${BEFORE}${DAY}\\s+${MONTH_WORD}(?![\\p{L}\\p{N}])${AFTER_MONTH}`, "gu");
const ISO_DAY = /(?<![\p{L}\p{N}.:/-])(\d{4})-(\d{2})-(\d{2})(?![\p{L}\p{N}:/-])/gu;

function monthOf(word: string): number | undefined {
  return MONTH_NUMBER.get(word.toLowerCase());
}

/** The day these digits name, or undefined when the calendar lacks it (31 February, month 13) or the year is not a plain four-digit one. */
function validDay(year: number | undefined, month: number | undefined, day: number): DateParts | undefined {
  if (month === undefined || month < 1 || month > 12 || day < 1 || day > daysIn(year ?? 2000, month)) {
    return undefined;
  }
  if (year !== undefined && (year < 1000 || year > 2999)) {
    return undefined;
  }
  return { ...(year === undefined ? {} : { year }), month, day };
}

/**
 * The dates written inside a fact's words, said the way the app says a date. Fact sentences come from the model and from people, and
 * carry every style ("born 12 May 1990", "on 14 September 2026", "May 12th, 1990", "1990-05-12"): the day-first and long-month ones and the
 * ISO form are rewritten to month first ("born May 12, 1990"), at display time, so facts already stored read right too. Conservative on
 * purpose: only a whole day the calendar has is rewritten, never a bare month or year ("March 2019" stands), a time, a version, a number
 * next to a letter, or a day and month that the next word shows is not a date ("2 March meetings"). Text with no such date comes back as
 * the same string. `now` leaves out the current year, as `formatDate` does.
 */
export function normaliseDates(words: string, now?: number): string {
  const said = (parts: DateParts | undefined, original: string): string => (parts === undefined ? original : formatDate(parts, now));
  return words
    .replace(DAY_FIRST_YEAR, (whole, d: string, m: string, y: string) => said(validDay(Number(y), monthOf(m), Number(d)), whole))
    .replace(MONTH_FIRST_YEAR, (whole, m: string, d: string, y: string) => said(validDay(Number(y), monthOf(m), Number(d)), whole))
    .replace(DAY_FIRST_BARE, (whole, d: string, m: string) => said(validDay(undefined, monthOf(m), Number(d)), whole))
    .replace(MONTH_FIRST_BARE, (whole, m: string, d: string) => said(validDay(undefined, monthOf(m), Number(d)), whole))
    .replace(ISO_DAY, (whole, y: string, m: string, d: string) => said(validDay(Number(y), Number(m), Number(d)), whole));
}

interface Today {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

function todayOf(now: number): Today {
  const at = new Date(now);
  return { year: at.getFullYear(), month: at.getMonth() + 1, day: at.getDate() };
}

/** A whole calendar day, as a day count, so two days subtract without a time zone in the way. */
function dayNumber(year: number, month: number, day: number): number {
  return Math.floor(Date.UTC(year, month - 1, day) / 86_400_000);
}

/** Whole years from a birth date to today. */
function yearsSince(born: Required<DateParts>, today: Today): number {
  const before = today.month < born.month || (today.month === born.month && today.day < born.day);
  return today.year - born.year - (before ? 1 : 0);
}

/** Days until the next time the birth date's day and month come round, today counting as none. */
function daysToBirthday(born: Required<DateParts>, today: Today): number {
  const passed = today.month > born.month || (today.month === born.month && today.day > born.day);
  return dayNumber(today.year + (passed ? 1 : 0), born.month, born.day) - dayNumber(today.year, today.month, today.day);
}

/**
 * A birthday with the age it makes today: "3 May 1990 (36)". A birthday within 14 days says what is coming ("(turning 37)"), and one today
 * says so ("(37 today)"). Under a year old it counts months, and under a month (born today among them) the date stands alone. Without a
 * year there is no age, and the date stands alone too.
 */
export function birthdayWords(parts: DateParts, now: number): string {
  const { year, month, day } = parts;
  const said = formatDate(parts, now);
  if (year === undefined || month === undefined || day === undefined) {
    return said;
  }
  const born = { year, month, day };
  const today = todayOf(now);
  const turned = yearsSince(born, today);
  if (turned < 0) {
    return said;
  }
  const away = daysToBirthday(born, today);
  if (away === 0) {
    // born today is a birthday too, but there is no age to say: under a month old, the date stands alone (as below)
    return turned > 0 ? `${said} (${turned} today)` : said;
  }
  if (away <= 14) {
    return `${said} (turning ${turned + 1})`;
  }
  if (turned > 0) {
    return `${said} (${turned})`;
  }
  const months = (today.year - year) * 12 + today.month - month - (today.day < day ? 1 : 0);
  return months <= 0 ? said : `${said} (${months} ${months === 1 ? "month" : "months"})`;
}

/** A date with how far off it is, when it names a day: "12 Nov 2026 (in 12 days)", "3 May 2024 (2 years ago)". */
export function whenWords(parts: DateParts, now: number): string {
  const { year, month, day } = parts;
  if (year === undefined || month === undefined || day === undefined) {
    return formatDate(parts, now);
  }
  const today = todayOf(now);
  const days = dayNumber(year, month, day) - dayNumber(today.year, today.month, today.day);
  return `${formatDate(parts, now)} (${relative(days)})`;
}

/** A distance in whole units: days up to two months, months up to two years, then years. */
function unitsOf(away: number): string {
  const plural = (count: number, unit: string): string => `${count} ${unit}${count === 1 ? "" : "s"}`;
  if (away < 60) {
    return plural(away, "day");
  }
  return away < 730 ? plural(Math.round(away / 30.44), "month") : plural(Math.round(away / 365.25), "year");
}

function relative(days: number): string {
  const away = Math.abs(days);
  if (away === 0) {
    return "today";
  }
  if (away === 1) {
    return days > 0 ? "tomorrow" : "yesterday";
  }
  return days > 0 ? `in ${unitsOf(away)}` : `${unitsOf(away)} ago`;
}

/** A span as a reader says it: "since Aug 2024", "until 2025", "2019 to 2022". */
export function spanWords(from: string | undefined, to: string | undefined): string | undefined {
  const end = (value: string | undefined): string | undefined => {
    const parts = value === undefined ? undefined : parseDate(value);
    return parts === undefined ? value : formatDate(parts);
  };
  const [start, finish] = [end(from), end(to)];
  if (start !== undefined && finish !== undefined) {
    return `${start} to ${finish}`;
  }
  if (start !== undefined) {
    return `since ${start}`;
  }
  return finish === undefined ? undefined : `until ${finish}`;
}

// ── Values ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A list's items: separated by `;`, or by a comma outside brackets when no `;` is written. */
export function listItems(value: string): string[] {
  const separator = value.includes(";") ? /;/ : /,(?![^([]*[)\]])/;
  return value
    .split(separator)
    .map((item) => item.trim())
    .filter((item) => item !== "");
}

/** A value as the box draws it for a field: a date worked out against `now`, a list's items joined, an enum's word capitalised. */
export function formatValue(field: InfoboxField | undefined, value: string, now: number): string {
  switch (field?.format) {
    case "date":
    case "age":
    case "when": {
      const parts = parseDate(value);
      if (parts === undefined) {
        return value;
      }
      if (field.format === "age") {
        return birthdayWords(parts, now);
      }
      return field.format === "when" ? whenWords(parts, now) : formatDate(parts, now);
    }
    case "list": {
      const items = listItems(value);
      return items.some((item) => item.includes(",")) ? items.join("; ") : items.join(", ");
    }
    case "enum": {
      const word = value.trim();
      return field.options?.includes(word.toLowerCase()) ? word.charAt(0).toUpperCase() + word.slice(1).toLowerCase() : value;
    }
    default:
      // a row the template has no field for, or free text: a date written in it is still said month first
      return normaliseDates(value, now);
  }
}

// ── The box ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A row of a drawn box: its key, label, value as drawn, when it held, and what it is. */
export interface BoxRow {
  readonly key: string;
  readonly label: string;
  /** The value as drawn: dates worked out, lists joined; a page value keeps its `[[type/slug|Label]]` for the caller to link. */
  readonly value: string;
  /** The row's span as words, where the row has one. */
  readonly when?: string;
  /** The box's callout: how the subject relates to the person. */
  readonly callout?: true;
  /** A field of the page's template (as against a row the article stated of its own). */
  readonly template: boolean;
}

export interface InfoboxView {
  readonly kind: TemplateKind;
  /** The callout, then the template's rows in its order, then the article's other rows in theirs. */
  readonly rows: readonly BoxRow[];
  /** The private rows, hidden until shown. */
  readonly private: readonly BoxRow[];
}

/** The box of a page of `kind` from the rows its article states, with ages and distances worked out against `now`. */
export function infoboxView(kind: TemplateKind, rows: readonly InfoboxRow[], now: number): InfoboxView {
  const order = new Map(INFOBOX_TEMPLATES[kind].map((field, at) => [field.key, at]));
  const drawn = rows.map((row, at) => {
    const field = fieldOf(kind, row.predicate);
    const when = spanWords(row.validFrom, row.validTo);
    const box: BoxRow = {
      key: row.predicate,
      label: field?.label ?? row.label ?? predicateLabel(row.predicate),
      value: formatValue(field, row.value, now),
      template: field !== undefined,
      ...(when === undefined ? {} : { when }),
      ...(row.predicate === CALLOUT_KEY ? { callout: true as const } : {}),
    };
    return { box, at, order: order.get(row.predicate) ?? Number.POSITIVE_INFINITY, secret: isPrivateKey(kind, row.predicate) };
  });
  const calloutFirst = (one: BoxRow): number => (one.callout === true ? 0 : 1);
  const sorted = drawn.toSorted((one, other) => calloutFirst(one.box) - calloutFirst(other.box) || one.order - other.order || one.at - other.at);
  return {
    kind,
    rows: sorted.filter((each) => !each.secret).map((each) => each.box),
    private: sorted.filter((each) => each.secret).map((each) => each.box),
  };
}

// ── What a writer is told ───────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** How a field's value is to be written, in a few words. */
function formatGuide(field: InfoboxField): string {
  switch (field.format) {
    case "date":
    case "age":
    case "when":
      return "date";
    case "page":
      return field.hint === undefined ? "page or text" : `page or text: ${field.hint}`;
    case "list":
      return field.hint === "pages" ? "list of pages" : "list";
    case "enum":
      return `one of ${field.options?.join(", ")}`;
    case "span":
      return "the row's own span";
    default:
      return field.hint ?? "text";
  }
}

/**
 * The fixed lines that tell the article writer each kind's keys and how each value is written, from the templates above: constants only,
 * nothing of a person's. A key the writer states that is not here is still kept, drawn under these.
 */
export function templateGuide(): string[] {
  const kinds: [string, TemplateKind][] = [
    ["person", "person"],
    ["you (the person's own page)", "you"],
    ["pet", "pet"],
    ["place", "place"],
    ["event", "event"],
    ["project", "project"],
    ["decision", "decision"],
    ["work (a book, film, song somebody else made)", "work"],
    ["org", "org"],
    ["interest and concept", "interest"],
  ];
  return kinds.map(([name, kind]) => `  ${name}: ${INFOBOX_TEMPLATES[kind].map((field) => `${field.key} (${formatGuide(field)})`).join(", ")}`);
}
