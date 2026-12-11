/** Small pieces of text the Hub's pages are drawn from, pure so each is tested as it is. */
import { i18n } from "@/i18n";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** `2026-10-21` as "Oct 21, 2026". */
export function dateOf(day: string): string {
  const [year, month, date] = day.split("-").map(Number);
  const name = MONTHS[(month ?? 1) - 1];
  if (name === undefined || date === undefined || year === undefined) return day;
  if (i18n.locale === "en") return `${name} ${date}, ${year}`;
  return i18n.date(new Date(year, (month ?? 1) - 1, date), { year: "numeric", month: "short", day: "numeric" });
}

/** A soul's text as the lines it is read in: its sentences (it is written as one run of them). */
export function linesOf(body: string): string[] {
  return body
    .split(/(?<=[.!?])\s+/)
    .map((line) => line.trim())
    .filter((line) => line !== "");
}
