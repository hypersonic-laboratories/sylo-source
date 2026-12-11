// A lab reply that names a month beside a day number the turn's sources never gave (the person's words, what was read, their notes) is cut back to the day alone: a
// date the model completed from nowhere reads as fact. Rules on words, no model call; a reply with no such pair stands as written (`AgentRun.#closingText`).

const MONTHS: ReadonlyArray<readonly [number, readonly string[]]> = [
  [1, ["January", "Jan"]],
  [2, ["February", "Feb"]],
  [3, ["March", "Mar"]],
  [4, ["April", "Apr"]],
  [5, ["May"]],
  [6, ["June", "Jun"]],
  [7, ["July", "Jul"]],
  [8, ["August", "Aug"]],
  [9, ["September", "Sept", "Sep"]],
  [10, ["October", "Oct"]],
  [11, ["November", "Nov"]],
  [12, ["December", "Dec"]],
];

const NAMES = MONTHS.flatMap(([, names]) => names).join("|");
// Capitalised in the reply, so "may" the verb never matches; a day of 1 to 31, and no year or time after it.
const DAY = /(?:[12]\d|3[01]|0?[1-9])/u.source;
const ORDINAL = /(?:st|nd|rd|th)?/u.source;
const DAY_FIRST = new RegExp(`\\b(${DAY})(${ORDINAL})(?:\\s+of)?\\s+(${NAMES})\\b(?!\\.?\\s*,?\\s*\\d)`, "gu");
const MONTH_FIRST = new RegExp(`\\b(${NAMES})\\b\\.?\\s+(${DAY})(${ORDINAL})\\b(?!\\d|[:/-]\\d|\\.\\d|\\s*,\\s*\\d{4})`, "gu");

const NAME_IN_SOURCE = new RegExp(`\\b(${NAMES})\\b`, "giu");
const ISO_DATE = /\b\d{4}-(\d{2})-\d{2}\b/gu;
const SLASH_DATE = /\b(\d{1,2})[/.](\d{1,2})(?:[/.]\d{2,4})?\b/gu;

function monthOf(name: string): number {
  const lower = name.toLowerCase();
  return MONTHS.find(([, names]) => names.some((each) => each.toLowerCase() === lower))?.[0] ?? 0;
}

/** The months `sources` give, by name or abbreviation or as a month of an explicit numeric date; a numeric date that could read either way gives both. */
function monthsIn(sources: string): ReadonlySet<number> {
  const months = new Set<number>();
  for (const found of sources.matchAll(NAME_IN_SOURCE)) {
    months.add(monthOf(found[1] ?? ""));
  }
  for (const found of sources.matchAll(ISO_DATE)) {
    months.add(Number(found[1]));
  }
  for (const found of sources.matchAll(SLASH_DATE)) {
    months.add(Number(found[1]));
    months.add(Number(found[2]));
  }
  return months;
}

function ordinal(day: number): string {
  const tail = day % 100 >= 11 && day % 100 <= 13 ? "th" : (["th", "st", "nd", "rd"][day % 10] ?? "th");
  return `${day}${tail}`;
}

/** The day the pair keeps: as the reply wrote it when it had an ordinal, otherwise the ordinal, with "the" before it unless one already stands there. */
function dayAlone(before: string, day: string, suffix: string): string {
  const written = suffix === "" ? ordinal(Number(day)) : `${day}${suffix}`;
  return /\bthe\s$/iu.test(before) ? written : `the ${written}`;
}

/** `text` with each month-beside-a-day-number the sources do not hold cut to the day alone; unchanged when the sources hold the month or the reply pairs none. */
export function withoutInventedMonth(text: string, sources: string): string {
  let known: ReadonlySet<number> | undefined;
  const invented = (month: string): boolean => {
    known ??= monthsIn(sources);
    return !known.has(monthOf(month));
  };
  const first = text.replace(DAY_FIRST, (whole: string, day: string, suffix: string, month: string, at: number) =>
    invented(month) ? dayAlone(text.slice(0, at), day, suffix) : whole,
  );
  return first.replace(MONTH_FIRST, (whole: string, month: string, day: string, suffix: string, at: number) =>
    invented(month) ? dayAlone(first.slice(0, at), day, suffix) : whole,
  );
}
