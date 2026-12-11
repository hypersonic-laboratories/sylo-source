// A note that says when something happened only as "yesterday" or "last Tuesday" is wrong from the next day on, and a question of which came first, or how many days
// between, then has nothing to count from. `sylo note add` asks for the day written out. Pure: no clock, no store.

const MONTHS = [
  "jan(?:uary)?",
  "feb(?:ruary)?",
  "mar(?:ch)?",
  "apr(?:il)?",
  "may",
  "june?",
  "july?",
  "aug(?:ust)?",
  "sept?(?:ember)?",
  "oct(?:ober)?",
  "nov(?:ember)?",
  "dec(?:ember)?",
].join("|");
const NUMBER_WORDS = "a|an|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|couple of|few";
const WEEKDAYS = "monday|tuesday|wednesday|thursday|friday|saturday|sunday";

/** The words that give a day only by where today stands, each one a fixed phrase so a refusal can name it without echoing anything else of the note. */
const RELATIVE = new RegExp(
  [
    "yesterday",
    "tomorrow",
    "tonight",
    "today",
    "last night",
    "the other day",
    "this (?:morning|afternoon|evening)",
    `(?:last|next) (?:week|weekend|month|year|${WEEKDAYS})`,
    "this (?:week|month|year)",
    `(?:\\d+|${NUMBER_WORDS}) (?:days?|weeks?|months?|years?) ago`,
  ]
    .map((each) => `\\b${each}\\b`)
    .join("|"),
  "iu",
);

/** A day written out: a year-month-day, a day and a month in either order, or a day and month in numbers. */
const WRITTEN_OUT = new RegExp(
  `\\b\\d{4}-\\d{2}-\\d{2}\\b|\\b\\d{1,2}(?:st|nd|rd|th)?\\s+(?:of\\s+)?(?:${MONTHS})\\b|\\b(?:${MONTHS})\\.?\\s+\\d{1,2}\\b|\\b\\d{1,2}[/.]\\d{1,2}\\b`,
  "iu",
);

/** A span word with the bracket code writes after it ("last month (October 2026)"): the span is already resolved, so it is no relative word. */
const SPAN_WORD = String.raw`(?:(?:last|next|this) (?:week|weekend|month|year)|(?:\d+|${NUMBER_WORDS}) (?:weeks?|months?|years?) ago)`;
const RESOLVED_SPAN = new RegExp(String.raw`\b${SPAN_WORD}\s+\((?:(?:week|weekend) of \d{1,2} [A-Z][a-z]{2} \d{4}|[A-Z][a-z]{2,8} \d{4}|\d{4})\)`, "giu");

/** The relative day word a note's text rests on, lower case, when it names no day outright; undefined when it does, or has none. */
export function relativeDayWord(text: string): string | undefined {
  const open = text.replaceAll(RESOLVED_SPAN, " ");
  if (WRITTEN_OUT.test(open)) {
    return undefined;
  }
  return open.match(RELATIVE)?.[0].toLowerCase();
}

const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
const DAY_MS = 86_400_000;
const NUMBER_VALUES: Readonly<Record<string, number>> = {
  a: 1,
  an: 1,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
};

/** Days from today a single-day relative word stands for; undefined for any word that spans more than a day, or none. */
function dayOffset(word: string): number | undefined {
  const lower = word.toLowerCase();
  if (lower === "yesterday" || lower === "last night") {
    return -1;
  }
  if (lower === "tomorrow") {
    return 1;
  }
  if (lower === "today" || lower === "tonight" || /^this (?:morning|afternoon|evening)$/u.test(lower)) {
    return 0;
  }
  const ago = lower.match(/^(\d+|[a-z]+) days? ago$/u);
  const count = ago === null ? undefined : (NUMBER_VALUES[ago[1] ?? ""] ?? (/^\d+$/u.test(ago[1] ?? "") ? Number(ago[1]) : undefined));
  return count === undefined ? undefined : -count;
}

const MONTH_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"] as const;

const SPAN_STEP: Readonly<Record<string, number>> = { last: -1, next: 1, this: 0 };

/** The unit and how many of it a span word is from now (`last month` is month, -1); undefined for any other word. */
function spanOf(word: string): { readonly unit: string; readonly n: number } | undefined {
  const ago = word.match(/^(\d+|[a-z]+) (week|month|year)s? ago$/u);
  if (ago !== null) {
    const count = NUMBER_VALUES[ago[1] ?? ""] ?? (/^\d+$/u.test(ago[1] ?? "") ? Number(ago[1]) : undefined);
    return count === undefined ? undefined : { unit: ago[2] ?? "", n: -count };
  }
  const rel = word.match(/^(last|next|this) (week|weekend|month|year)$/u);
  return rel === null ? undefined : { unit: rel[2] ?? "", n: SPAN_STEP[rel[1] ?? ""] ?? 0 };
}

/** What a span word stands for, written for a bracket, from the day the clock (or the person) stands on: a month, a year or the week's Monday; undefined for a day word or none. */
function spanLabel(word: string, base: number): string | undefined {
  const span = spanOf(word.toLowerCase());
  if (span === undefined) {
    return undefined;
  }
  const at = new Date(base);
  if (span.unit === "year") {
    return String(at.getUTCFullYear() + span.n);
  }
  if (span.unit === "month") {
    const month = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + span.n, 1));
    return `${MONTH_LONG[month.getUTCMonth()]} ${month.getUTCFullYear()}`;
  }
  const monday = new Date(base - ((at.getUTCDay() + 6) % 7) * DAY_MS + span.n * 7 * DAY_MS);
  const weekend = span.unit === "weekend";
  const day = weekend ? new Date(monday.getTime() + 5 * DAY_MS) : monday;
  return `${weekend ? "weekend" : "week"} of ${day.getUTCDate()} ${MONTH_NAMES[day.getUTCMonth()]} ${day.getUTCFullYear()}`;
}

const ORDINAL = "(?:st|nd|rd|th)?";
const DAY_FIRST = `(\\d{1,2})${ORDINAL}\\s+(?:of\\s+)?(${MONTHS})\\b(?:,?\\s+(\\d{4})\\b)?`;
const MONTH_FIRST = `\\b(${MONTHS})\\.?\\s+(\\d{1,2})${ORDINAL}\\b(?:,?\\s+(\\d{4})\\b)?`;
/** The person saying what day it is: "it's 8 May", "today is May 8th", "today's the 8th of May 2026", a weekday optional. */
const STATED_TODAY = new RegExp(
  `\\b(?:it(?:'|’)?s|it is|today is|today(?:'|’)s)\\s+(?:the\\s+)?(?:(?:${WEEKDAYS}),?\\s+)?(?:${DAY_FIRST}|${MONTH_FIRST})`,
  "giu",
);

interface Anchor {
  readonly year: number | undefined;
  readonly month: number;
  readonly day: number;
}

const monthIndex = (name: string): number => MONTH_NAMES.findIndex((each) => name.toLowerCase().startsWith(each.toLowerCase()));

/** The one day the person's message says it is; undefined with none, "two" with days that differ. */
function statedAnchor(message: string): Anchor | "two" | undefined {
  const found = new Map<string, Anchor>();
  for (const match of message.matchAll(STATED_TODAY)) {
    const [, dayA, monthA, yearA, monthB, dayB, yearB] = match;
    const month = monthIndex(monthA ?? monthB ?? "");
    const day = Number(dayA ?? dayB);
    const year = yearA ?? yearB;
    // A year-less day is checked against a leap year; Date.UTC would roll 31 Feb into March.
    if (month >= 0 && day >= 1 && day <= new Date(Date.UTC(year === undefined ? 2024 : Number(year), month + 1, 0)).getUTCDate()) {
      found.set(`${year ?? ""}-${month}-${day}`, { year: year === undefined ? undefined : Number(year), month, day });
    }
  }
  return found.size > 1 ? "two" : [...found.values()][0];
}

/** The day `at` is on a clock in the zone: `YYYY-MM-DD`; the zone is UTC when it is missing or not one. */
export function dayInZone(at: number, zone: string | undefined): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: zone ?? "UTC", year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
  } catch {
    return new Date(at).toISOString().slice(0, 10);
  }
}

/** The sentence with its single-day word ("yesterday") resolved in brackets, from the day the person stated, else `today` (`YYYY-MM-DD`); their words stay.
 * Undefined with no such word, a named day, a span code cannot resolve (a weekday) or two stated days. */
export function datedSentence(sentence: string, message: string, today: string): string | undefined {
  // A sentence that carries the person's own "it's 8 May" still rests on its relative word: that stated day is the anchor, not a named day of the sentence.
  if (relativeDayWord(sentence.replaceAll(STATED_TODAY, " ")) === undefined) {
    return undefined;
  }
  const words = [...sentence.matchAll(new RegExp(RELATIVE.source, "giu"))].map((each) => each[0]);
  const stated = statedAnchor(message);
  if (stated === "two") {
    return undefined;
  }
  const clock = today.match(/^(\d{4})-(\d{2})-(\d{2})$/u);
  if (clock === null) {
    return undefined;
  }
  const clockYear = Number(clock[1]);
  let year = stated === undefined ? clockYear : (stated.year ?? clockYear);
  if (
    stated !== undefined &&
    stated.year === undefined &&
    Date.UTC(year, stated.month, stated.day) - Date.UTC(clockYear, Number(clock[2]) - 1, Number(clock[3])) > 7 * DAY_MS
  ) {
    year -= 1;
  }
  const base = stated === undefined ? Date.UTC(clockYear, Number(clock[2]) - 1, Number(clock[3])) : Date.UTC(year, stated.month, stated.day);
  const labels = new Set(
    words.map((word) => {
      const span = spanLabel(word, base);
      if (span !== undefined) {
        return span;
      }
      const offset = dayOffset(word);
      if (offset === undefined) {
        return undefined;
      }
      const target = new Date(base + offset * DAY_MS);
      const written = `${target.getUTCDate()} ${MONTH_NAMES[target.getUTCMonth()]}`;
      // A day the person stated without a year stays without one; a day from the clock carries its year.
      return stated !== undefined && stated.year === undefined ? written : `${written} ${target.getUTCFullYear()}`;
    }),
  );
  const [dated] = labels;
  if (labels.size !== 1 || dated === undefined) {
    return undefined;
  }
  return /[.!?…]+$/u.test(sentence) ? sentence.replace(/([.!?…]+)$/u, ` (${dated})$1`) : `${sentence} (${dated})`;
}

/** Whether the words only say what day it is ("it's 8 May."): the anchor of what is said beside them, no fact of the person's life to keep. */
export function onlyStatesToday(sentence: string): boolean {
  const rest = sentence.replaceAll(STATED_TODAY, " ");
  return rest !== sentence && rest.replaceAll(/[\s.,!;:]+/gu, "") === "";
}

/** `datedSentence` on the person's clock: the one way every note a person's words make (the intake's and code's own act) gets its relative day resolved. */
export function datedOnClock(sentence: string, message: string, now: number, zone: string | undefined): string | undefined {
  return datedSentence(sentence, message, dayInZone(now, zone));
}
