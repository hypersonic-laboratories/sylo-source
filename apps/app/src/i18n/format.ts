/**
 * Dates and numbers in the language on screen.
 *
 * The app's own date and number words (features/things/time.ts, features/settings/amount.ts) are plain functions with no Intl, so every platform prints the same English.
 * English keeps them. Any other language reads through Intl (Lingui's `i18n.date` and `i18n.number`), which Hermes and every browser carry, so a Korean date is
 * written the Korean way ("10월 11일 (일)") and not as English words.
 */
import { i18n } from "./index";

/** A day and its weekday: "Sun, Oct 11" in English (`house`, the app's own words), "10월 11일 (일)" in Korean. */
export function dayWithWeekday(ms: number, house: () => string): string {
  return i18n.locale === "en" ? house() : i18n.date(ms, { weekday: "short", month: "short", day: "numeric" });
}

/** A day without its weekday: "Oct 15" ("Oct 15, 2025" when it is another year, in every language), "10월 15일" ("2025년 10월 15일"). */
export function dayOnly(ms: number, house: () => string, now: number = Date.now()): string {
  if (i18n.locale === "en") {
    return house();
  }
  const otherYear = new Date(ms).getFullYear() !== new Date(now).getFullYear();
  return i18n.date(ms, otherYear ? { year: "numeric", month: "short", day: "numeric" } : { month: "short", day: "numeric" });
}

/** A weekday's full name: "Sunday", "일요일". */
export function weekdayName(ms: number, house: () => string): string {
  return i18n.locale === "en" ? house() : i18n.date(ms, { weekday: "long" });
}

/** A time of day ahead, minutes only when they are not :00 in English ("6 PM", "12:30 PM"); Korean reads "오후 6:00". */
export function timeOfDay(ms: number, house: () => string): string {
  return i18n.locale === "en" ? house() : i18n.date(ms, { hour: "numeric", minute: "2-digit" });
}

/** A whole number with the language's grouping ("12,345"). */
export function count(n: number): string {
  return i18n.number(n);
}
