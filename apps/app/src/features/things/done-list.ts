/**
 * What Done's virtualized list (./ThingsList.tsx) holds: its shown tasks as flat items, a heading for each month and a row for each task,
 * so a list can draw only those on screen. Pure, so the items are tested without a screen.
 */
import { byMonth, DONE_SHOWN } from "./tasks";
import { dayDiff } from "./time";
import type { Thing } from "./types";

export type DoneItem =
  /** `later`: not the first group, so room above it. */
  { kind: "month"; key: string; label: string; later: boolean } | { kind: "row"; key: string; thing: Thing };

/**
 * The first `count` of Done's tasks (newest first) as items. Done holds what finished on any day: today's first with no heading, then a
 * heading for each earlier month, however few they are; while it holds only today's and no more than a page, no heading at all.
 */
export function doneItems(things: readonly Thing[], count: number, now: number): DoneItem[] {
  const shown = things.slice(0, count);
  const older = shown.some((t) => t.closedAt !== undefined && dayDiff(now, t.closedAt) !== 0);
  const groups = things.length > DONE_SHOWN || older ? byMonth(shown, now) : [{ label: null, things: shown }];
  return groups.flatMap((g, gi) => [
    ...(g.label ? [{ kind: "month" as const, key: `month:${gi}:${g.label}`, label: g.label, later: gi > 0 }] : []),
    ...g.things.map((thing) => ({ kind: "row" as const, key: `row:${thing.id}`, thing })),
  ]);
}
