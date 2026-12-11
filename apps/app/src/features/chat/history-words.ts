/**
 * The time a conversation in Chat history shows, beside its title: the time of day for today, then "Yesterday", "Mon" within the week, then
 * "Oct 3" (and the year when it isn't this one). Kept apart from the screen so the tests can hold it to the words.
 *
 * Days are counted as calendar days in the device's zone, never as 24 hours back from midnight: the day the clocks go back has 25 hours and
 * the day they go forward 23, so a fixed 24 put a chat from just after midnight on the first in the day before it ("Sun" for yesterday's) and
 * one from late on the day before the second in the wrong day the other way.
 */
import { DAY, startOfDay } from "../things/time";

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** The words for a conversation last changed at `at`, read at `now`. */
export function whenWords(at: number, now = Date.now()): string {
  const d = new Date(at);
  // whole calendar days back: rounded, since a day between the two may be 23 or 25 hours long
  const days = Math.round((startOfDay(now) - startOfDay(at)) / DAY);
  if (days <= 0) return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (days === 1) return "Yesterday";
  if (days <= 6) return WEEKDAYS[d.getDay()];
  const year = d.getFullYear() !== new Date(now).getFullYear() ? `, ${d.getFullYear()}` : "";
  return `${MONTHS[d.getMonth()]} ${d.getDate()}${year}`;
}
