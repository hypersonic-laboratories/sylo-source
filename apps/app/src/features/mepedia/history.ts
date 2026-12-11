/**
 * A page's history: who changed it and when, and what changed, newest first, as the website's Mepedia lists it ("Evan Miller · 3 weeks ago ·
 * Created the article from a note"). Worked out on the device from what the page is made of, so it says no more than is kept and never a word of what
 * was forgotten: a note appears when it was noted and again when its words were changed, the article when it was last written, and a fact marked
 * sensitive appears without its words.
 *
 *   pageHistory({ notes, article, names })   // [{ at, who: "sylo", actor: "Max", what: "Noted “Rachel works at Mercy Hospital”" }, …]
 *
 * Pure: the same notes always read the same. A forgotten note is gone from the list, and so is its line here; the article's earlier versions are not
 * kept, so only its latest write is a line.
 */
import { t } from "@lingui/core/macro";

import { timelineDay } from "../things/time";
import type { NotedBy, NotedLine } from "./noted/source";
import type { ArticleRead } from "./pages/source";

export type HistoryEntry = {
  /** Opaque, stable for the same change: a note's id and what happened to it, or the article's version. */
  id: string;
  at: number;
  who: NotedBy;
  /** Whose change it was, as a person reads it: the person's own name, your Sylo's name, or "Import". */
  actor: string;
  /** What changed, in a sentence. */
  what: string;
};

export type HistoryNames = { person: string; sylo: string };

/** The longest a quoted fact runs in a line before it is cut. */
export const QUOTE_MAX = 160;

const quote = (note: NotedLine): string | undefined => {
  if (note.sensitive) return undefined;
  const text = note.text.replace(/\s+/g, " ").trim();
  return `“${text.length > QUOTE_MAX ? `${text.slice(0, QUOTE_MAX - 1).trimEnd()}…` : text}”`;
};

const actorOf = (who: NotedBy, names: HistoryNames, from?: string): string =>
  who === "you" ? names.person : who === "import" ? (from ? t`${from} import` : t`Import`) : names.sylo;

/** The changes the page's notes and its article hold, newest first (two of one moment keep the order of their ids, so two reads agree). */
export function pageHistory(input: { notes: readonly NotedLine[]; article?: Pick<ArticleRead, "by" | "at" | "version">; names: HistoryNames }): HistoryEntry[] {
  const { notes, article, names } = input;
  const out: HistoryEntry[] = [];
  for (const note of notes) {
    const said = quote(note);
    const changed = note.changed !== undefined && note.changed > note.at;
    // `by` is who wrote the words now: a fact you reworded was your Sylo's when it was first noted
    const first: NotedBy = note.by === "you" && changed ? "sylo" : note.by;
    out.push({
      id: `${note.id}:noted`,
      at: note.at,
      who: first,
      actor: actorOf(first, names, note.from),
      what:
        first === "import"
          ? said === undefined
            ? t`Brought in a sensitive fact`
            : t`Brought in ${said}`
          : said === undefined
            ? t`Noted a sensitive fact`
            : first === "you"
              ? t`Added ${said}`
              : t`Noted ${said}`,
    });
    if (changed) {
      out.push({
        id: `${note.id}:changed`,
        at: note.changed as number,
        who: note.by,
        actor: actorOf(note.by, names, note.from),
        what: said === undefined ? t`Changed a sensitive fact` : t`Changed it to ${said}`,
      });
    }
  }
  if (article !== undefined) {
    out.push({
      id: `article:${article.version}`,
      at: article.at,
      who: article.by,
      actor: actorOf(article.by, names),
      what:
        article.by === "you"
          ? t`Edited the article`
          : article.by === "import"
            ? t`Brought the article in`
            : article.version <= 1
              ? t`Created the article from the notes`
              : t`Wrote the article again from the notes`,
    });
  }
  return out.sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** The most changes the sheet draws: a page with hundreds of notes would otherwise build hundreds of rows for a list nobody reads to the end. */
export const HISTORY_SHOWN = 100;

export type HistoryDay = { day: string; entries: HistoryEntry[] };

/** Newest-first entries in the days they happened ("TODAY", "YESTERDAY", "OCT 3"), cut at `HISTORY_SHOWN`; `more` is how many the cut left out. */
export function historyDays(entries: readonly HistoryEntry[], now: number): { days: HistoryDay[]; more: number } {
  const days: HistoryDay[] = [];
  for (const entry of entries.slice(0, HISTORY_SHOWN)) {
    const day = timelineDay(entry.at, now);
    const last = days[days.length - 1];
    if (last?.day === day) last.entries.push(entry);
    else days.push({ day, entries: [entry] });
  }
  return { days, more: Math.max(0, entries.length - HISTORY_SHOWN) };
}
