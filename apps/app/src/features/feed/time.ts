/**
 * The times a post shows, in words, from the device clock (the Tasks screens' helpers, so every tab prints a day the same way):
 * "Just now", "12m ago", "3h ago" for today, then "Yesterday", a weekday for the week, "Oct 3" after that. A time ahead of the clock (the
 * server's clock a moment fast) reads as now.
 */
import { plural, t } from "@lingui/core/macro";

import { MINUTE, short, stamp, startOfDay } from "../things/time";

const DAY = 24 * 60 * MINUTE;

const days = (at: number, now: number): number => Math.round((startOfDay(now) - startOfDay(at)) / DAY);

/** The time on a post, beside its headline. */
export function postTime(at: number, now: number): string {
  if (days(at, now) === 0) {
    const minutes = Math.floor((now - at) / MINUTE);
    if (minutes < 1) return t`Just now`;
    if (minutes < 60) return t`${minutes}m ago`;
    const hours = Math.floor(minutes / 60);
    return t`${hours}h ago`;
  }
  return short(at, now);
}

/** The time as said to the screen reader: "3 hours ago", "yesterday", "on Mon", "on Oct 3". */
export function postTimeSpoken(at: number, now: number): string {
  if (days(at, now) === 0) {
    const minutes = Math.floor((now - at) / MINUTE);
    if (minutes < 1) return t`just now`;
    if (minutes < 60) return plural(minutes, { one: "# minute ago", other: "# minutes ago" });
    const hours = Math.floor(minutes / 60);
    return plural(hours, { one: "# hour ago", other: "# hours ago" });
  }
  if (days(at, now) === 1) return t`yesterday`;
  const said = short(at, now);
  return t`on ${said}`;
}

/** The muted line in the reason sheet: "Added today at 7:04 AM", "Added Mon at 7:04 AM", "Added Oct 3 at 7:04 AM". */
export function addedLine(at: number, now: number): string {
  const diff = days(at, now);
  const time = stamp(at);
  if (diff === 0) return t`Added today at ${time}`;
  if (diff === 1) return t`Added yesterday at ${time}`;
  const day = short(at, now);
  return t`Added ${day} at ${time}`;
}
