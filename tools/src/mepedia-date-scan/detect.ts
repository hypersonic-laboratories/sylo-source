/**
 * What the Mepedia date scan counts as a date drawn wrong. The rule: one date format everywhere, month first, "Oct 20, 2026", and the year
 * left out of a date in the current year ("Oct 20"). So on any screen, at any clock, none of these may appear:
 *
 *   day-first    "20 Oct", "20 October 2026", "the 20th of October"
 *   iso          "2026-10-20", "2026-10", "10/20/2026"
 *   long-month   "October 20", "October 20, 2026" (the short month is the one spelling; "May" is both, so it never counts)
 *   year-now     "Oct 20, 2026" when the clock is in 2026
 *   year-missing "Oct 20" for a day the world says is in another year than the clock's
 *   year-wrong   "Oct 20, 2025" for a day the world says is in 2026
 *
 * `fixtures` are the days the sample-data world wrote down (features/mepedia/noted/dev-dates.ts), with their years, for the last two: a
 * date with no year can only be called wrong where its year is known. Times that come from the clock itself (a note "2 days ago" drawn as
 * "Oct 18") are checked by the first four alone.
 */

export type Fixture = { y?: number; m: number; d: number };
export type Screen = { clock: string; size: string; theme: string; screen: string; text: string; labels: string[]; error?: string };
export type Failure = { rule: Rule; match: string; context: string; clock: string; size: string; theme: string; screen: string };
export type Rule = "day-first" | "iso" | "long-month" | "year-now" | "year-missing" | "year-wrong" | "screen-unreadable";

const SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
// a month as people write it: the short name, the long one, or "Sept"
const MONTH = `(?:${[...LONG, "Sept", ...SHORT].join("|")})`;
const LONG_ONLY = `(?:${LONG.filter((each) => each !== "May").join("|")})`;
// glued to a letter, a digit or a date's own joiners, it is a version, a time, a phone number or an id, not a date
// biome-ignore lint/security/noSecrets: Unicode property escapes, which only look random.
const GLUE = "\\p{L}\\p{N}";
const BEFORE = `(?<![${GLUE}.:/-])`;
const AFTER = `(?![${GLUE}:/])(?!\\.\\d)`;
const ORDINAL = "(?:st|nd|rd|th)?";

const DAY_FIRST = new RegExp(`${BEFORE}(\\d{1,2})${ORDINAL}\\x20+(?:of\\x20)?(${MONTH})\\.?(?![\\p{L}])`, "gu");
const ISO = new RegExp(`${BEFORE}(\\d{4})-(\\d{2})(?:-(\\d{2}))?${AFTER}(?!-)`, "gu");
const SLASH = new RegExp(`${BEFORE}(\\d{1,2})/(\\d{1,2})/(\\d{2,4})${AFTER}`, "gu");
const LONG_MONTH = new RegExp(`${BEFORE}(${LONG_ONLY})\\.?\\x20+(\\d{1,2})${ORDINAL}(?![\\p{L}\\p{N}:])`, "gu");
const MONTH_FIRST = new RegExp(`${BEFORE}(${MONTH})\\.?\\x20+(\\d{1,2})${ORDINAL}(?![\\p{L}\\p{N}:])(?:,\\x20*(\\d{4})(?![\\p{N}:]))?`, "gu");

type Bad = { rule: Rule; match: string; context: string };

const monthIndex = (word: string): number => SHORT.findIndex((each) => word.toLowerCase().startsWith(each.toLowerCase()));

const clockYear = (clock: string): number => Number(clock.slice(0, 4));

function around(text: string, at: number, length: number): string {
  return text.slice(Math.max(0, at - 28), at + length + 28).replace(/\s+/g, " ");
}

const bad = (text: string, rule: Rule, m: RegExpMatchArray): Bad => ({ rule, match: m[0], context: around(text, m.index ?? 0, m[0].length) });

/** A month-first day, judged by the clock's year and what the world says about that day. */
function yearRule(month: number, day: number, shown: number | undefined, year: number, fixtures: readonly Fixture[]): Rule | undefined {
  if (shown === year) {
    return "year-now";
  }
  const known = fixtures.filter((each) => each.m === month && each.d === day);
  const dated = known.map((each) => each.y).filter((each): each is number => each !== undefined);
  if (known.length === 0 || dated.length === 0) {
    return undefined;
  }
  // a day each year (no year of its own) reads with none; a dated one with its year unless it is the clock's
  if (shown === undefined) {
    return known.some((each) => each.y === undefined) || dated.includes(year) ? undefined : "year-missing";
  }
  return dated.includes(shown) ? undefined : "year-wrong";
}

function validIso(m: RegExpMatchArray): boolean {
  const [, year, month, day] = m;
  return Number(year) >= 1000 && Number(month) >= 1 && Number(month) <= 12 && (day === undefined || (Number(day) >= 1 && Number(day) <= 31));
}

/** Every date drawn wrong in `text`, as the clock `clock` ("2026-10-20T10:00") reads it. */
export function badDates(text: string, clock: string, fixtures: readonly Fixture[] = []): Bad[] {
  const found: Bad[] = [];
  const year = clockYear(clock);
  const seen = text.replaceAll("\u00A0", " ");
  // "3 May meetings" is not a date to the reader either, but a day and a month name next to each other is what the rule forbids: report it
  for (const m of seen.matchAll(DAY_FIRST)) {
    found.push(bad(seen, "day-first", m));
  }
  for (const m of seen.matchAll(ISO)) {
    if (validIso(m)) {
      found.push(bad(seen, "iso", m));
    }
  }
  for (const m of seen.matchAll(SLASH)) {
    found.push(bad(seen, "iso", m));
  }
  for (const m of seen.matchAll(LONG_MONTH)) {
    found.push(bad(seen, "long-month", m));
  }
  for (const m of seen.matchAll(MONTH_FIRST)) {
    const rule = yearRule(monthIndex(m[1] ?? "") + 1, Number(m[2]), m[3] === undefined ? undefined : Number(m[3]), year, fixtures);
    if (rule !== undefined) {
      found.push(bad(seen, rule, m));
    }
  }
  return found;
}

/** The failures over everything a walk collected: each screen's text and labels, once per string. */
export function scanScreens(screens: readonly Screen[], fixtures: readonly Fixture[]): Failure[] {
  const failures: Failure[] = [];
  const reported = new Set<string>();
  for (const each of screens) {
    const where = { clock: each.clock, size: each.size, theme: each.theme, screen: each.screen };
    if (each.error !== undefined) {
      failures.push({ ...where, rule: "screen-unreadable", match: each.error, context: each.error });
    }
    for (const wrong of badDates([each.text, ...each.labels].join("\n"), each.clock, fixtures)) {
      const key = `${each.clock}|${each.size}|${each.theme}|${each.screen}|${wrong.rule}|${wrong.match}`;
      if (reported.has(key)) {
        continue;
      }
      reported.add(key);
      failures.push({ ...where, ...wrong });
    }
  }
  return failures;
}

/** One line a person can act on: the screen, the string, and what is wrong with it. */
export function describe(f: Failure): string {
  return `${f.rule.padEnd(12)} "${f.match}"  on ${f.screen}  [${f.clock} ${f.size} ${f.theme}]  …${f.context}…`;
}
