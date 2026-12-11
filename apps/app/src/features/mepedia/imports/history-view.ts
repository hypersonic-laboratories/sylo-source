/**
 * Where a deep import is in reading a history day by day, from the source's own `extraction.history` (client protocol, change `history_import`): the
 * months bar's ends and how far across it is, then the tidy, the pages, or the wait. Numbers and a kind only: the words that say it are the server's
 * (`ListedSource.status`, ./status-view). Pure.
 *
 *   historyStep(history)    // { kind: "reading", fraction: 0.43, months: { from: "Jan 2023", to: "Dec 2025" } }
 */
import { i18n } from "@/i18n";

import type { Reading } from "../../chat/paste/import-words";

export type HistoryProgress = NonNullable<Reading["history"]>;

const SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

/** "2024-03-05" as "Mar 2024", for the ends of the months bar. */
export function monthShort(day: string): string {
  const [year, month] = day.split("-");
  if (i18n.locale !== "en" && year !== undefined && month !== undefined)
    return i18n.date(new Date(Number(year), Number(month) - 1, 1), { month: "short", year: "numeric" });
  return `${SHORT[Number(month) - 1] ?? ""} ${year ?? ""}`.trim();
}

const dayNumber = (day: string): number => Date.parse(`${day}T00:00:00.000Z`) / 86_400_000;

const clamp = (n: number): number => Math.max(0, Math.min(1, n));

/** How far across the months from the first to the last the reading is, 0 to 1: by the day it has reached. */
export function monthsFraction(history: Pick<HistoryProgress, "from" | "to" | "day">): number {
  if (history.day === undefined) return 0;
  const span = dayNumber(history.to) - dayNumber(history.from);
  return span <= 0 ? 1 : clamp((dayNumber(history.day) - dayNumber(history.from)) / span);
}

export type HistoryStep = {
  /** 0 to 1: the months for the reading, the pages for the pages; none where nothing is counted. */
  readonly fraction?: number;
  /** The months bar's ends, while the bar is across the months. */
  readonly months?: { readonly from: string; readonly to: string };
  readonly kind: "reading" | "merging" | "pages" | "paused" | "done";
};

/** Where a history import is, as the bar draws it. */
export function historyStep(history: HistoryProgress): HistoryStep {
  const months = { from: monthShort(history.from), to: monthShort(history.to) };
  switch (history.phase) {
    case "reading":
      return { kind: "reading", fraction: monthsFraction(history), months };
    case "merging":
      return { kind: "merging", fraction: 1 };
    case "pages":
      return { kind: "pages", ...(history.pages === undefined || history.pages.of < 1 ? {} : { fraction: clamp(history.pages.done / history.pages.of) }) };
    case "paused": {
      // the bar stays where it stood: across the pages once they began, else across the months
      if (history.pages !== undefined && history.pages.of > 0) return { kind: "paused", fraction: clamp(history.pages.done / history.pages.of) };
      return { kind: "paused", fraction: monthsFraction(history), months };
    }
    case "done":
      return { kind: "done", fraction: 1 };
  }
}
