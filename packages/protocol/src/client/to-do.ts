// To Do: what the person's Tasks shows under To Do, made by one pure function that every side calls. The Tasks screen draws its To Do section from it, `sylo
// todo list` prints it and the edge counts it, so "what is on my to-do list?" has one answer: the same rows, in the same order, under the same count,
// in a chat as on the screen. There is no second place that builds it, so nothing is left to keep in step.
//
// The rows are the reminders (soonest first), then the items the person or their Sylo wrote and the app's own first steps, in the order the person
// put them (client protocol, rule 351). What the screen draws of a first step is the flat four of `FLAT_STARTERS` that the server offers; a done row
// is in Done and out of the count. A title is content: the callers log none.
import type { ReminderRepeat } from "./reminders.ts";
import { FLAT_STARTERS, STARTER_TITLES, starterFor } from "./starters.ts";
import { todoOrderKey } from "./todos.ts";
import { isHubApp } from "./work-source.ts";

/** What a reminder is called while its words are not open to the reader (a Sylo that holds no keys sends none). */
export const REMINDER_TITLE = "Reminder";

/** A reminder as the function reads it: the wire's `ListedReminder`, and what a command reads of one. */
export interface ToDoReminder {
  readonly id: string;
  /** When it next fires. */
  readonly at: number;
  readonly zone: string;
  readonly repeat?: ReminderRepeat;
  readonly schedule?: { readonly at: readonly number[]; readonly days?: readonly number[]; readonly dates?: readonly number[] };
  readonly text?: string;
  /** The record of the contact's card it was made from (rule 1173): its text is then the fixed words. */
  readonly request?: string;
}

/** An item of the to-do list as the function reads it: the protocol's `TodoItem`, and the app's copy of it. */
export interface ToDoItem {
  readonly id: string;
  readonly starter?: string;
  readonly title?: string;
  /** The person's own name for it, in place of its title or the starter's words. */
  readonly name?: string;
  readonly parent?: string;
  readonly addedAt: number;
  readonly state: "todo" | "done";
  readonly doneAt?: number;
  /** Where the item came from, where the reader keeps it (the edge does; a device's copy has none): a Hub app's item says the app, whose words they are. */
  readonly source?: { readonly app: string };
  /** The record of the contact's card it was made from (rule 1173): its title is then the fixed words. */
  readonly request?: string;
}

/** The to-do list as a `todos` frame sends it: the items in the order added, the To Do section's order, and the starters the server offers. */
export interface ToDoList {
  readonly items: readonly ToDoItem[];
  /** "t:<todo id>" keys, top level only. */
  readonly order: readonly string[];
  readonly offered: readonly string[];
}

/** What a release of the app can draw of the starters: the wallet's, or not. */
export interface ToDoRelease {
  readonly wallet: boolean;
}

/** One row of To Do: a reminder, an item, or a first step the app suggested. */
export interface ToDoRow {
  readonly kind: "reminder" | "item" | "first-step";
  readonly id: string;
  /** What the row says: the person's words for a reminder and an item (their own name for it, once they gave one), the app's for a first step. */
  readonly title: string;
  /** For a reminder: when it fires, in the terms a reminder is kept in. */
  readonly reminder?: Pick<ToDoReminder, "at" | "zone" | "repeat" | "schedule">;
  /** For an item a Hub app added (`a-` and its id): its title is the app's words, not the person's, and a reader says so wherever it reads them back. */
  readonly addedBy?: `a-${string}`;
  /** For one made from a contact's card that reads the fixed words: a reader says where they are from. The record's id is not a row's to hold. */
  readonly fromRequest?: true;
}

/** One row of Done: an item or a first step that is finished, newest first. */
export interface DoneRow {
  readonly kind: "item" | "first-step";
  readonly id: string;
  readonly title: string;
  readonly doneAt?: number;
  /** For an item a Hub app added: as `ToDoRow.addedBy`. */
  readonly addedBy?: `a-${string}`;
  /** As `ToDoRow.fromRequest`. */
  readonly fromRequest?: true;
}

/** The To Do the Tasks screen shows: its rows in screen order, what is done, and the count the screen shows, which is the rows. */
export interface ToDo {
  readonly rows: readonly ToDoRow[];
  readonly done: readonly DoneRow[];
  readonly count: number;
}

/** The reminders soonest first, a tie keeping the id's order: the order the rows list shows (your Sylo sends them so). */
export function soonest<T extends { readonly id: string; readonly at: number }>(reminders: readonly T[]): T[] {
  return [...reminders].sort((a, b) => a.at - b.at || Number(a.id > b.id) - Number(a.id < b.id));
}

/**
 * `keys` in the order `order` puts them: the keys it lacks first, in the order given, then the rest as ordered; keys it names that are not in `keys`
 * leave. A key the order lacks is a task just added, which goes on top.
 */
export function mergeOrder(order: readonly string[], keys: readonly string[]): string[] {
  const present = new Set(keys);
  const known = new Set(order);
  return [...keys.filter((key) => !known.has(key)), ...order.filter((key) => present.has(key))];
}

/**
 * `things` in the order `order` gives their keys (`keyOf`, null for one that is not reordered), those with no key after them in the order given. The one
 * rule of the To Do section's order, for the screen's things and for the rows here alike.
 */
export function placeByKeys<T>(things: readonly T[], order: readonly string[], keyOf: (thing: T) => string | null): T[] {
  const keyed = things.flatMap((thing) => {
    const key = keyOf(thing);
    return key === null ? [] : [{ thing, key }];
  });
  const by = new Map(keyed.map((each) => [each.key, each.thing]));
  const merged = mergeOrder(
    order,
    keyed.map((each) => each.key),
  );
  return [...merged.flatMap((key) => by.get(key) ?? []), ...things.filter((thing) => keyOf(thing) === null)];
}

/**
 * Whether the screen draws a starter's item: it is one of the flat four, the server offers it, and this release has its feature. A person's own item
 * is always drawn. (Starters not in the flat four are kept in a list and never drawn.)
 */
export function drawn(item: ToDoItem, offered: readonly string[], release: ToDoRelease): boolean {
  if (item.starter === undefined) {
    return true;
  }
  const starter = starterFor(item.starter);
  if (starter === undefined || STARTER_TITLES[item.starter] === undefined || !FLAT_STARTERS.includes(item.starter)) {
    return false;
  }
  if (starter.source === "wallet" && !release.wallet) {
    return false;
  }
  return offered.includes(item.starter);
}

/** The Hub app that added `item`, whose words its title is; none for the person's own, for a first step and for one the person gave a name of their own. */
export function addedByOf(item: Pick<ToDoItem, "source" | "name">): `a-${string}` | undefined {
  const app = item.source?.app;
  return app !== undefined && item.name === undefined && isHubApp(app) ? app : undefined;
}

/** The mark of an item made from a contact's card, on a row that reads the fixed words: none once the person gave it a name of their own. */
export function fromRequestOf(item: Pick<ToDoItem, "request" | "name">): { readonly fromRequest?: true } {
  return item.request !== undefined && item.name === undefined ? { fromRequest: true } : {};
}

/** The title a row of `item` says: the person's own name for it, else what it was added as, else the app's words for a first step. */
function titleOf(item: ToDoItem): string {
  return item.name ?? item.title ?? (item.starter === undefined ? undefined : STARTER_TITLES[item.starter]) ?? "";
}

/** Where a drawn item stands before the person's order: the starters in the catalog's flat order, then a task the person wrote, in the order added. */
function rank(item: ToDoItem): number {
  const at = item.starter === undefined ? -1 : FLAT_STARTERS.indexOf(item.starter);
  return at < 0 ? FLAT_STARTERS.length : at;
}

/**
 * What the person's Tasks shows under To Do, and under Done of their to-dos. `reminders` are the active ones the person can see (a reminder they just cancelled
 * is left out by the caller); `list` is the to-do list, or null while there is none (the reminders alone are then the To Do). The first steps drawn are
 * the starters `list.offered` names that this `release` has the feature for.
 *
 * Order: the reminders lead, soonest first, whatever the order says; then the items by `list.order` (a task the order lacks on top), then the first
 * steps in their own order. Done: newest first.
 */
export function toDoOf(input: { readonly reminders: readonly ToDoReminder[]; readonly list: ToDoList | null; readonly release?: ToDoRelease }): ToDo {
  const release = input.release ?? { wallet: true };
  const reminders: ToDoRow[] = soonest(input.reminders).map((each) => ({
    kind: "reminder",
    id: each.id,
    title: each.text ?? REMINDER_TITLE,
    reminder: {
      at: each.at,
      zone: each.zone,
      ...(each.repeat === undefined ? null : { repeat: each.repeat }),
      ...(each.schedule === undefined ? null : { schedule: each.schedule }),
    },
    ...(each.request === undefined ? null : { fromRequest: true as const }),
  }));
  const list = input.list;
  if (list === null) {
    return { rows: reminders, done: [], count: reminders.length };
  }
  // the drawn items in the order the screen takes them from the list: the starters in their own order, then the person's own in the order added
  const drawnItems = list.items
    .filter((item) => drawn(item, list.offered, release))
    .map((item, at) => ({ item, at }))
    .sort((a, b) => rank(a.item) - rank(b.item) || a.at - b.at)
    .map(({ item }) => item);
  const rowOf = (item: ToDoItem): ToDoRow => {
    const addedBy = addedByOf(item);
    return {
      kind: item.starter === undefined ? "item" : "first-step",
      id: item.id,
      title: titleOf(item),
      ...(addedBy === undefined ? null : { addedBy }),
      ...fromRequestOf(item),
    };
  };
  const open = drawnItems.filter((item) => item.state !== "done");
  const rest = placeByKeys(open, list.order, (item) => (item.starter === undefined ? todoOrderKey(item) : null));
  const rows = [...reminders, ...rest.map(rowOf)];
  const done: DoneRow[] = drawnItems
    .filter((item) => item.state === "done")
    .map((item, at) => ({ item, at }))
    .sort((a, b) => (b.item.doneAt ?? 0) - (a.item.doneAt ?? 0) || a.at - b.at)
    .map(({ item }) => {
      const addedBy = addedByOf(item);
      return {
        kind: item.starter === undefined ? ("item" as const) : ("first-step" as const),
        id: item.id,
        title: titleOf(item),
        ...(item.doneAt === undefined ? null : { doneAt: item.doneAt }),
        ...(addedBy === undefined ? null : { addedBy }),
        ...fromRequestOf(item),
      };
    });
  return { rows, done, count: rows.length };
}
