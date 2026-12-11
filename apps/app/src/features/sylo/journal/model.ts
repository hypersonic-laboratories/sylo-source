/**
 * The Journal list as plain data and pure steps, so what the screen does with pages, days opening and entries arriving live is tested
 * without a screen. Days run newest first; Today is open and every other day starts closed; a day's entries are asked for when it opens.
 *
 *   let s = initial("2026-10-16");
 *   s = withPage(s, page);               // the first seven days, then each next page
 *   s = toggled(s, "2026-10-15");        // opened: its entries are wanted (`wantsEntries`)
 *   s = withDayEntries(s, day, entries); // …and arrived
 *   s = withLiveEntry(s, entry);         // one written just now, on Today
 *   s = withSummary(s, day, text, at);   // a day's summary written or rewritten, the newest kept
 */

import { t } from "@lingui/core/macro";
import { monthShort } from "./items/span";
import type { JournalDay, JournalEntry } from "./types";
import { isNotable } from "./words";

export type DayState = { day: string; count: number; notable: number; summary?: string; summaryAt?: number; entries?: JournalEntry[]; moreEntries: boolean };

export type JournalState = {
  today: string;
  days: DayState[];
  /** What was opened or closed by hand this session; a day with no word here is open when it is Today. */
  expanded: Record<string, boolean>;
  /** The oldest day the list holds: the next page is the seven before it. */
  cursor: string | null;
  more: boolean;
};

export function initial(today: string): JournalState {
  return { today, days: [], expanded: {}, cursor: null, more: true };
}

// ───────────────────────────────────────── days as text

const MS = 86_400_000;
const utc = (day: string) => {
  const [y, m, d] = day.split("-").map(Number);
  return Date.UTC(y, m - 1, d);
};

export function dayKey(at: number): string {
  const d = new Date(at);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** The day `n` days before `day`. */
export function daysBefore(day: string, n: number): string {
  const d = new Date(utc(day) - n * MS);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}

/** "Today", "Yesterday", then the short date ("Oct 14"; with the year when it isn't this year's). */
export function dayHeading(day: string, today: string): string {
  if (day === today) return t`Today`;
  if (day === daysBefore(today, 1)) return t`Yesterday`;
  const [y = 0, m = 1, d = 1] = day.split("-").map(Number);
  const month = monthShort(m - 1);
  return y === Number(today.slice(0, 4)) ? t`${month} ${d}` : t`${month} ${d}, ${y}`;
}

// ───────────────────────────────────────── steps

const newestFirst = (a: JournalEntry, b: JournalEntry) => b.at - a.at || (a.id < b.id ? 1 : -1);

function fromDay(d: JournalDay, was?: DayState): DayState {
  // a page of days carries counts and the summary; entries the list already holds stay. A summary written since the page was made stays too.
  const kept = was?.summary !== undefined && (d.summaryAt === undefined || (was.summaryAt ?? 0) > d.summaryAt);
  const summary = kept ? was.summary : d.summary;
  const summaryAt = kept ? was.summaryAt : d.summaryAt;
  return {
    day: d.day,
    count: d.count,
    notable: d.notable,
    ...(summary === undefined ? {} : { summary }),
    ...(summaryAt === undefined ? {} : { summaryAt }),
    entries: d.entries ? [...d.entries].sort(newestFirst) : was?.entries,
    // a page that carries a day's entries carries the newest 100: the rest of its count is still to come
    moreEntries: d.entries ? d.entries.length < d.count : (was?.moreEntries ?? false),
  };
}

/** A page of days (the first, or the next): merged into the list by day, the cursor on the oldest. */
export function withPage(s: JournalState, days: readonly JournalDay[], more: boolean): JournalState {
  const byDay = new Map(s.days.map((d) => [d.day, d]));
  for (const d of days) byDay.set(d.day, fromDay(d, byDay.get(d.day)));
  const merged = [...byDay.values()].sort((a, b) => (a.day < b.day ? 1 : -1));
  return { ...s, days: merged, cursor: merged.length ? merged[merged.length - 1].day : s.cursor, more };
}

/**
 * The first page again, over a list already held (the connection came back, or the day turned): its days replace the ones held, and the
 * older pages already read stay, with the cursor and the end where they were.
 *
 * The older days stay only while the page reaches back to the newest day held: otherwise days between them may be missing, and the list
 * would show a gap and a week-old day as current, so the held days go and the page's own cursor is used. A list restored from the cache
 * (`restored`) is only a guess at what the server holds: a day in the page's range that the page doesn't have, and a day newer than the page's
 * newest, are gone; an empty page empties it; a page that is the end of the list (`more` false) keeps nothing older.
 */
export function withRefresh(s: JournalState, days: readonly JournalDay[], more: boolean, restored = false): JournalState {
  const oldest = days.length ? days[days.length - 1].day : undefined;
  if (oldest === undefined) return restored ? { ...s, days: [], cursor: null, more } : withPage(s, days, more);
  const heldNewest = s.days.reduce<string | undefined>((a, d) => (a === undefined || d.day > a ? d.day : a), undefined);
  const reaches = heldNewest !== undefined && heldNewest >= oldest;
  const inPage = new Set(days.map((d) => d.day));
  const kept = restored || !reaches ? s.days.filter((d) => inPage.has(d.day) || (more && reaches && d.day < oldest)) : s.days;
  const holdsOlder = reaches && s.cursor !== null && s.cursor < oldest && kept.some((d) => d.day < oldest);
  return { ...withPage({ ...s, days: kept }, days, more), ...(holdsOlder ? { cursor: s.cursor, more: s.more } : null) };
}

/**
 * A first page, whichever read brought it (the first one, or a refresh), over whatever the list holds when it ARRIVES: days that are not
 * `live` came from the cache (they may have been restored while the read was in flight), so the page decides what of them stays (see
 * `withRefresh`); days that are live are kept as they are.
 */
export function withFirstPage(s: JournalState & { live: boolean }, days: readonly JournalDay[], more: boolean): JournalState {
  return withRefresh(s, days, more, !s.live);
}

/** A day's summary, written or rewritten: shown when it is the newest the list has heard for that day. A day the list doesn't hold yet comes with its page. */
export function withSummary(s: JournalState, day: string, summary: string, at: number): JournalState {
  return { ...s, days: s.days.map((d) => (d.day === day && at >= (d.summaryAt ?? 0) ? { ...d, summary, summaryAt: at } : d)) };
}

/** A day's entries, as they arrive (a first batch, or the next 100): joined, each id once, newest first. */
export function withDayEntries(s: JournalState, day: string, entries: readonly JournalEntry[], moreEntries: boolean): JournalState {
  return {
    ...s,
    days: s.days.map((d) => {
      if (d.day !== day) return d;
      const seen = new Set((d.entries ?? []).map((e) => e.id));
      const joined = [...(d.entries ?? []), ...entries.filter((e) => !seen.has(e.id))].sort(newestFirst);
      return { ...d, entries: joined, moreEntries };
    }),
  };
}

/**
 * An entry written just now: on its day's list (a new day starts one), once, whatever came first, the page that already held it or this.
 * A day's counts follow it, but a summary stays as it was until its own frame says otherwise.
 */
export function withLiveEntry(s: JournalState, entry: JournalEntry): JournalState {
  const known = s.days.find((d) => d.day === entry.day);
  if (known?.entries?.some((e) => e.id === entry.id)) return s;
  if (!known) {
    const fresh: DayState = { day: entry.day, count: 1, notable: isNotable(entry.kind) ? 1 : 0, entries: [entry], moreEntries: false };
    return { ...s, days: [fresh, ...s.days].sort((a, b) => (a.day < b.day ? 1 : -1)) };
  }
  return {
    ...s,
    days: s.days.map((d) =>
      d.day === entry.day
        ? {
            ...d,
            // a day whose entries weren't fetched yet counts it without listing it: they arrive complete when opened
            count: d.count + 1,
            notable: d.notable + (isNotable(entry.kind) ? 1 : 0),
            entries: d.entries ? [entry, ...d.entries].sort(newestFirst) : d.entries,
          }
        : d,
    ),
  };
}

export function isOpen(s: JournalState, day: string): boolean {
  return s.expanded[day] ?? day === s.today;
}

export function toggled(s: JournalState, day: string): JournalState {
  return { ...s, expanded: { ...s.expanded, [day]: !isOpen(s, day) } };
}

/** The days that are open and have no entries yet: the screen asks for them. */
export function wantsEntries(s: JournalState): string[] {
  return s.days.filter((d) => isOpen(s, d.day) && d.entries === undefined && d.count > 0).map((d) => d.day);
}

/** The day before the oldest the list holds, the one the next page is asked from. */
export function nextCursor(s: JournalState): string | undefined {
  return s.more && s.cursor ? s.cursor : undefined;
}
