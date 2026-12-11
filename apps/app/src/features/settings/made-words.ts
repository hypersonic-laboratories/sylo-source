/**
 * When the person's own voice was made, as its row in Settings › Phone calls says it: "Made today", "Made yesterday", "Made Oct 3". Kept
 * apart from the screen so the tests can hold it to the words.
 *
 * Days are counted as calendar days in the device's zone, never as 24 hours back: the day the clocks go back has 25 hours, so late on it
 * 24 hours back was still today and a voice made the day before said its date; the day they go forward has 23, so just after the next
 * midnight 24 hours back was the day before yesterday.
 */
import { t } from "@lingui/core/macro";
import { dayOnly } from "@/i18n/format";
import { DAY, startOfDay } from "../things/time";

/** "Made today", "Made yesterday", "Made Oct 3", for a voice made at `at`, read at `now`. */
export function madeWords(at: number, now = Date.now()): string {
  // whole calendar days back: rounded, since a day between the two may be 23 or 25 hours long
  const days = Math.round((startOfDay(now) - startOfDay(at)) / DAY);
  if (days === 0) return t`Made today`;
  if (days === 1) return t`Made yesterday`;
  const day = dayOnly(at, () => new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" }));
  return t`Made ${day}`;
}
