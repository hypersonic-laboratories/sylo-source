/**
 * The Tasks list as sections: Now, To Do and Done, in one vertical list. Pure, so the order and what each section says of itself are
 * tested without a screen.
 *
 * When Sylo is working on something, Now comes first: every task running or waiting on you, from every chat. With nothing running, To Do comes first and Now stays below it,
 * saying so, so the list keeps its three parts and you can see why the order changed. Done is always last.
 */
import { plural, t } from "@lingui/core/macro";
import { placeByOrder } from "./order";
import { isReminder } from "./reminders";
import { dayDiff, monthLabel } from "./time";
import { type Section, sectionOf, type Thing, type ThingState } from "./types";

export type TaskSection = {
  id: Section;
  title: string;
  things: Thing[];
  /** What the section says while it holds nothing. */
  empty: string;
};

const sectionTitle = (id: Section): string => (id === "progress" ? t`Now` : id === "todo" ? t`To Do` : t`Done`);

const sectionEmpty = (id: Section): string =>
  id === "progress" ? t`Nothing is running right now.` : id === "todo" ? t`Nothing is lined up.` : t`Nothing finished yet.`;

/** What waits on you leads in Now: it is the one thing Sylo can't carry on without. */
const PROGRESS_RANK: Partial<Record<ThingState, number>> = { needs: 0, on: 1 };

export type SectionOptions = {
  /**
   * The To Do section's order, your Sylo's: to-dos and routines by their keys (./order.ts), the ones it lacks on top. Without it, To Do runs by
   * what is due soonest. Reminders are in neither: they lead the section, soonest first.
   */
  order?: readonly string[];
  /** To-dos just ticked, which stay where they were for a beat so the person sees what they did, and move to Done after. */
  stay?: ReadonlySet<string>;
  /**
   * The To Do section's ids as they stood before the latest tick (./stay.ts): a to-do that stays is put back at its place in them. The list puts
   * a done to-do after the open ones, so without them a ticked row jumped to the foot of To Do for its stay, and was struck there.
   */
  places?: readonly string[];
};

/** `things` with each one that stays back at its place in `places`, the rest in their order around it. Pure. */
function keepPlaces(things: Thing[], stay: ReadonlySet<string> | undefined, places: readonly string[] | undefined): Thing[] {
  if (!stay || stay.size === 0 || !places || places.length === 0) return things;
  const at = (thing: Thing) => places.indexOf(thing.id);
  const staying = things.filter((thing) => stay.has(thing.id) && at(thing) >= 0).sort((a, b) => at(a) - at(b));
  if (staying.length === 0) return things;
  const rest = things.filter((thing) => !staying.includes(thing));
  for (const thing of staying) rest.splice(Math.min(at(thing), rest.length), 0, thing);
  return rest;
}

/** A watch with a cadence, or a chore that comes round: what Tasks' Routines lists, and Tasks leaves to it (an ended one is a receipt, and stays in Done). */
export function isRoutine(thing: Thing): boolean {
  return thing.state === "watching" && thing.todo === undefined && (thing.cadence !== undefined || (thing.kind === "chore" && thing.nextAt !== undefined));
}

/** The sections in the order they show, each with its tasks in the order they read. */
export function taskSections(things: readonly Thing[], options: SectionOptions = {}): TaskSection[] {
  const by: Record<Section, Thing[]> = { progress: [], todo: [], done: [] };
  for (const thing of things) if (!isRoutine(thing)) by[options.stay?.has(thing.id) && thing.todo ? "todo" : sectionOf(thing.state)].push(thing);
  by.progress.sort((a, b) => (PROGRESS_RANK[a.state] ?? 1) - (PROGRESS_RANK[b.state] ?? 1));
  // what is due soonest first; a task with no time of its own (a paused routine) after those that have one
  by.todo.sort((a, b) => (a.nextAt ?? Number.POSITIVE_INFINITY) - (b.nextAt ?? Number.POSITIVE_INFINITY));
  // the reminders lead To Do, soonest first, and the person's own order of what follows is untouched (rule 351's keys are only to-dos' and routines')
  const reminders = by.todo.filter(isReminder);
  const rest = by.todo.filter((thing) => !isReminder(thing));
  by.todo = keepPlaces([...reminders, ...(options.order ? placeByOrder(rest, options.order) : rest)], options.stay, options.places);
  by.done.sort((a, b) => (b.closedAt ?? 0) - (a.closedAt ?? 0));
  const order: Section[] = by.progress.length > 0 ? ["progress", "todo", "done"] : ["todo", "progress", "done"];
  return order.map((id) => ({ id, title: sectionTitle(id), things: by[id], empty: sectionEmpty(id) }));
}

/** How many tasks a section shows before "Show more": eight, and Done (every finished task, newest first) twenty. */
export const SHOWN = 8;
export const DONE_SHOWN = 20;

/** How many tasks `section` shows before "Show more". */
export const shownIn = (id: Section): number => (id === "done" ? DONE_SHOWN : SHOWN);

/** What a screen reader says of a section's heading. */
export function sectionWords(title: string, count: number): string {
  return count === 0 ? t`${title}, no tasks` : plural(count, { one: `${title}, # task`, other: `${title}, # tasks` });
}

export type MoreWords = {
  /** What a screen reader says of the button. */
  label: string;
  hint: string;
  /** What it reads. */
  text: string;
};

/**
 * The words of a section's "Show more" button. `hidden` rows are read already and not shown; in Done (`paged`) the next `limit` of them show
 * with each press, and once all are shown "Show more" reads further back through the journal (`moreDone`, `loadingDone`) or, with nothing
 * more to read, "Show fewer" folds it back to the first `limit`.
 */
export function moreWords({
  hidden,
  moreDone,
  loadingDone,
  paged,
  limit,
  title,
}: {
  hidden: number;
  moreDone: boolean;
  loadingDone: boolean;
  paged: boolean;
  limit: number;
  title: string;
}): MoreWords {
  const next = Math.min(hidden, paged ? limit : hidden);
  const shownHint = paged ? t`Shows the next ${next} in ${title}` : t`Shows the remaining ${next} in ${title}`;
  return {
    label: hidden > 0 ? t`Show ${next} more` : moreDone ? t`Show more` : t`Show fewer`,
    hint: hidden > 0 ? shownHint : moreDone ? t`Reads more of what finished` : t`Keeps the first ${limit}`,
    text: hidden > 0 || (moreDone && !loadingDone) ? t`Show more` : loadingDone ? t`Reading more…` : t`Show fewer`,
  };
}

export type MonthGroup = { label: string | null; things: Thing[] };

/**
 * A long section's tasks under month headings, in the order given: by when it ended, when it is next due, or
 * when Sylo last wrote of it. A task with no date stays in the month above it, and the first group has no heading when none of them is dated.
 */
export function byMonth(things: readonly Thing[], now: number): MonthGroup[] {
  const groups: MonthGroup[] = [];
  let month = "";
  for (const thing of things) {
    const at = thing.closedAt ?? thing.nextAt ?? thing.lineAt;
    // today is no month: a section of what happened today has no heading saying "October" over it
    const label = at === undefined || dayDiff(now, at) === 0 ? null : monthLabel(at, now);
    if (groups.length === 0 || (label !== null && label !== month)) groups.push({ label, things: [] });
    if (label !== null) month = label;
    groups[groups.length - 1].things.push(thing);
  }
  return groups;
}
