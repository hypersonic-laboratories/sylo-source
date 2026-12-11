/**
 * The line under the graph: how many facts and pages it holds, and as of when. The graph shows the pages as they stood at the end of the
 * bar played or picked, else at the end of the period (or now, where the period is still going), so the last word says which.
 */
import { plural, t } from "@lingui/core/macro";
import { i18n } from "@/i18n";
import { type Period, reachOf } from "../growth/periods";

const MO = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "now" for the period that holds now; the day a past period ended on otherwise ("by Oct 25", "by Dec 31, 2025"). */
export function endWords(period: Period, now: number): string {
  if (period.current) return t`now`;
  const d = new Date(reachOf(period, now));
  const sameYear = d.getFullYear() === new Date(now).getFullYear();
  // English keeps the app's own date words; every other language reads the date through Intl
  const day =
    i18n.locale === "en"
      ? `${MO[d.getMonth()]} ${d.getDate()}${sameYear ? "" : `, ${d.getFullYear()}`}`
      : i18n.date(d, sameYear ? { month: "short", day: "numeric" } : { year: "numeric", month: "short", day: "numeric" });
  return t`by ${day}`;
}

/** "700 facts · 58 pages · by Oct 25". */
export function captionWords(facts: number, pages: number, then: string): string {
  const factWords = plural(facts, { one: "# fact", other: "# facts" });
  const pageWords = plural(pages, { one: "# page", other: "# pages" });
  return t`${factWords} · ${pageWords} · ${then}`;
}
