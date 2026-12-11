// The days a period of the Journal covers, from its kind and key alone: what the stores need to tell which summaries an item falls in. Pure date
// arithmetic on `YYYY-MM-DD` text in UTC, so a time zone or a daylight-saving change never moves a day.
import type { PeriodKind } from "@sylo/protocol/client/journal-items";

const DAY_MS = 86_400_000;

function toTime(day: string): number {
  return Date.parse(`${day}T00:00:00Z`);
}

function fromTime(time: number): string {
  return new Date(time).toISOString().slice(0, 10);
}

/** The day `count` days after `day` (before, when negative). */
export function dayPlus(day: string, count: number): string {
  return fromTime(toTime(day) + count * DAY_MS);
}

/** The Monday of the week `day` falls in. */
export function mondayOf(day: string): string {
  const weekday = new Date(toTime(day)).getUTCDay();
  return dayPlus(day, -((weekday + 6) % 7));
}

/** The first and last day a period of `kind` named `key` covers, both included. */
export function spanOf(kind: PeriodKind, key: string): { readonly from: string; readonly to: string } {
  switch (kind) {
    case "day":
      return { from: key, to: key };
    case "week":
      return { from: key, to: dayPlus(key, 6) };
    case "month": {
      const next = new Date(Date.UTC(Number(key.slice(0, 4)), Number(key.slice(5, 7)), 1));
      return { from: `${key}-01`, to: fromTime(next.getTime() - DAY_MS) };
    }
    case "year":
      return { from: `${key}-01-01`, to: `${key}-12-31` };
  }
}

/** The key of each period of each kind that covers `day`: the day itself, its week by its Monday, its month and its year. */
export function keysCovering(day: string): readonly { readonly kind: PeriodKind; readonly key: string }[] {
  return [
    { kind: "day", key: day },
    { kind: "week", key: mondayOf(day) },
    { kind: "month", key: day.slice(0, 7) },
    { kind: "year", key: day.slice(0, 4) },
  ];
}
