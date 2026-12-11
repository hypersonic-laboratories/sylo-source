// Where the Journal's items and period summaries are kept (client protocol, rules 1046 to 1050): one item for each unit of work a person's Sylo did
// for them, and one summary for each finished day, week, month and year. Every store implements it, the sealed one for an account and the plaintext one
// for local development, so the desk that writes items and the frames that read them see one shape. What a store keeps in the clear is content-free
// (a sequence number, times, a day, a thread's id, the coarse group an item came from and, for a hub app's work, the app's id, a period's key and whether it is stale); every word is sealed.
import {
  type DayCount,
  type ItemGroup,
  type ItemState,
  itemGroups,
  type JournalItemWire,
  MAX_DAY_APPS,
  MAX_DAY_ITEMS,
  type PeriodKind,
  type PeriodSummaryWire,
} from "@sylo/protocol/client/journal-items";
import { isHubApp, type WorkSource } from "@sylo/protocol/client/work-source";

export type { DayCount, ItemGroup, ItemState, PeriodKind };

/** An item as the desk holds it: the wire's item and the unit it belongs to (sealed with it, never sent), which later bursts of the same unit update. */
export interface JournalItem extends Omit<JournalItemWire, "source"> {
  /** The key of the unit of work (`journalUnit`): a thread's, a task's, a Remote session's or an app call's. */
  readonly unit: string;
  readonly source?: WorkSource;
  /** The keys of the units a day's pass read this item from (at most `MAX_ITEM_FROM`, each of at most `MAX_ITEM_FROM_KEY` characters); sealed with it, never sent. */
  readonly from?: readonly string[];
  /** Set on an item whose record lives elsewhere (Remote, an app): a day's pass never replaces it. Sealed with it, never sent. */
  readonly keep?: true;
  /**
   * Set only on a `day` item whose call was shown nothing a task reader would be marked by, decided by code when the call was made (the day's partition,
   * `journal-items-partition.ts`), never by the model: the item marks no reader. A `day` item without it, and an item written before provenance, is outside
   * words outright. Sealed with it, never sent.
   */
  readonly clean?: true;
  /**
   * Everything the item's words were read from: one entry for each unit, with the conversation it was in and the range of its messages. Erasing any of
   * those conversations, or deleting a message inside a range, takes the item. Sealed with it, never sent.
   */
  readonly reads?: readonly ItemRead[];
  /**
   * What the item rests on, by the one rule that decides what an erasure or a deletion takes (`withdraw`): `unit` for the items of one unit of work, which rest on
   * one conversation (or none); `day` for the items of a day's pass, which rest on the whole day's record; `own` for the items of work whose record is kept
   * elsewhere (Remote, an app, a call), which rest on their own thread alone. Absent only on an item written before provenance, until it is classified once.
   */
  readonly scope?: ItemScope;
  /** Every side thread the item rests on: one at most for `unit` and `own`, the day's for `day`. */
  readonly threads?: readonly string[];
  /** The time window of the record a `day` item rests on, and of the messages and times a `unit` item was read from (a task's ends when the task did). */
  readonly window?: ItemWindow;
}

/** What an item rests on (`JournalItem.scope`). */
export type ItemScope = "unit" | "day" | "own";

/** The times a day's record spans, in milliseconds, both inclusive: a message deleted at a time inside it takes the day's items. */
export interface ItemWindow {
  readonly from: number;
  readonly to: number;
}

/** One source of an item's words: a unit of work and, for a conversation, the thread and the range of message numbers read. */
export interface ItemRead {
  readonly unit: string;
  /** The side thread the unit was in; absent for the main thread and for work that has no thread. */
  readonly thread?: string | undefined;
  /** The first and last message numbers read (inclusive); absent for a task or another record that has no messages. */
  readonly lo?: number | undefined;
  readonly hi?: number | undefined;
}

/** The most sources an item's `reads` holds, so that code of any version reads every item. A merge of more is never cut: it says it does not fit (`mergeReads`). */
export const MAX_ITEM_READS = 12;

/**
 * What a unit an item was read from rests on, by the kind of its key (`unitKeyOf`): a conversation's turns, whose replies may carry outside words, are read by
 * the range of their messages; a task's or a routine's run, by its mark; any other kind (a Remote session, a call, an import, an app, a task or routine whose
 * run is not named) is outside content, and so is a kind this code does not know, so a new kind of unit never reads clean until it is placed here.
 */
export function restOfUnit(unit: string): "chat" | "outside" | { readonly run: string } {
  if (unit.startsWith("chat:")) {
    return "chat";
  }
  if (unit.startsWith("run:")) {
    const run = unit.slice(4);
    return run === "" ? "outside" : { run };
  }
  if (unit.startsWith("routine:")) {
    // `routine:<routine>:<run>`: the run is what follows the second colon; a key without one names no run.
    const run = unit.slice(unit.indexOf(":", 8) + 1);
    return unit.indexOf(":", 8) < 0 || run === "" ? "outside" : { run };
  }
  return "outside";
}

/** Whether work from this source is outside words whatever it did: a Remote session, a call, an import, an app, and a task or routine whose run is not named. */
export function outsideSource(source: WorkSource | undefined): boolean {
  const app = source?.app ?? "chat";
  if ((app === "tasks" || app === "routine") && source?.run === undefined) {
    // A task or a routine whose run is not named: nothing says it read none.
    return true;
  }
  return app === "remote" || app === "call" || app === "import" || app.startsWith("a-");
}

/** The smaller of two numbers either of which may be absent; absent when both are. */
function lower(a: number | undefined, b: number | undefined): number | undefined {
  return a === undefined || b === undefined ? (a ?? b) : Math.min(a, b);
}

function higher(a: number | undefined, b: number | undefined): number | undefined {
  return a === undefined || b === undefined ? (a ?? b) : Math.max(a, b);
}

/** The reads of lists as one, and whether they fit in an item (`MAX_ITEM_READS`). Nothing is dropped: past the limit the list is whole and `fits` is false. */
export interface MergedReads {
  readonly reads: ItemRead[];
  readonly fits: boolean;
}

/**
 * The reads of the lists as one: a unit and thread seen twice becomes one entry covering both ranges, so every input's thread and every message range is
 * covered by the output. Never cut: a merge that does not fit is returned whole with `fits: false`, and the caller must not write it (the store refuses it).
 */
export function mergeReads(...lists: readonly (readonly ItemRead[] | undefined)[]): MergedReads {
  const by = new Map<string, ItemRead>();
  for (const read of lists.flatMap((list) => list ?? [])) {
    const key = `${read.unit}\n${read.thread ?? ""}`;
    const held = by.get(key);
    const lo = lower(held?.lo, read.lo);
    const hi = higher(held?.hi, read.hi);
    by.set(key, {
      unit: read.unit.slice(0, MAX_ITEM_FROM_KEY),
      ...(read.thread === undefined ? {} : { thread: read.thread }),
      ...(lo === undefined ? {} : { lo }),
      ...(hi === undefined ? {} : { hi }),
    });
  }
  const reads = [...by.values()];
  return { reads, fits: reads.length <= MAX_ITEM_READS };
}

/** The first and last message numbers a set of reads covers, when any entry has a range. */
export function hullOf(reads: readonly ItemRead[] | undefined): { readonly lo: number; readonly hi: number } | undefined {
  const ranged = (reads ?? []).filter((read) => read.lo !== undefined && read.hi !== undefined);
  return ranged.length === 0
    ? undefined
    : { lo: Math.min(...ranged.map((read) => read.lo as number)), hi: Math.max(...ranged.map((read) => read.hi as number)) };
}

/**
 * The family of a unit of work: the units whose items may update each other. A conversation and a task are each their own; the runs of one routine in one
 * thread are one (a routine that repeats raises the count of its item). Every item of a family rests on one conversation, or none.
 */
export function familyOf(unit: string, source: WorkSource | undefined): string {
  if (source?.app !== "routine" && !unit.startsWith("routine:")) {
    return unit;
  }
  return `routine:${source?.routine ?? unit.split(":")[1] ?? ""}@${source?.thread ?? ""}`;
}

/** The window of a day's record: every instant of the person's day lies within 14 hours before and 36 after the day's UTC midnight, whatever the zone. */
export function utcDayWindow(day: string): ItemWindow {
  const start = Date.parse(`${day}T00:00:00Z`);
  return { from: start - 14 * 3_600_000, to: start + 36 * 3_600_000 };
}

/** The side threads an item rests on: its own and every one of its reads'. */
export function threadsOf(thread: string | undefined, reads: readonly ItemRead[] | undefined): string[] {
  return [...new Set([...(thread === undefined ? [] : [thread]), ...(reads ?? []).flatMap((read) => (read.thread === undefined ? [] : [read.thread]))])];
}

/** Whether the message numbered `seq` in `thread` lies inside what an item was read from. */
export function readsMessage(reads: readonly ItemRead[] | undefined, thread: string | undefined, seq: number): boolean {
  return (reads ?? []).some((read) => read.thread === thread && read.lo !== undefined && read.hi !== undefined && read.lo <= seq && seq <= read.hi);
}

/** The most unit keys an item's `from` holds, and the longest each is. */
export const MAX_ITEM_FROM = 12;
export const MAX_ITEM_FROM_KEY = 80;

/** The words an item can change in place. Its unit, day, time and source never change: a unit that carries on tomorrow makes tomorrow's items. */
export interface ItemWords {
  readonly label?: string | undefined;
  readonly ask: string;
  readonly done?: string | undefined;
  readonly state: ItemState;
  readonly n: number;
}

/** What the desk gives the store to write: an item without its id and times, and the side thread it was in, kept in the clear so erasing the thread erases the item. */
export interface NewItem extends ItemWords {
  readonly unit: string;
  readonly day: string;
  readonly at: number;
  readonly source?: WorkSource | undefined;
  readonly thread?: string | undefined;
  readonly from?: readonly string[] | undefined;
  readonly keep?: true | undefined;
  /** Only on a `day` item (`JournalItem.clean`); the store refuses it on any other scope. */
  readonly clean?: true | undefined;
  readonly reads?: readonly ItemRead[] | undefined;
  /** What the item rests on (`JournalItem.scope`): required, so every item has its provenance from the call that wrote it (`provenanceOf`). */
  readonly scope: ItemScope;
  /** Every side thread it rests on, beside its own `thread` and those of its `reads`: a day's item names every thread of the day's record. */
  readonly threads?: readonly string[] | undefined;
  /** The time window of the record a `day` item rests on; required for one. */
  readonly window?: ItemWindow | undefined;
}

export type ItemAdded =
  | { readonly outcome: "written"; readonly item: JournalItem }
  /** The day holds as many items as it may, or the thread the work was in was erased meanwhile: nothing was written. */
  | { readonly outcome: "full" };

/** What `batch` says when what its changes were derived from changed since they were read (`ItemBatchOptions.epoch`): nothing was written. */
export const STALE = "stale";

export interface ItemBatchOptions {
  /**
   * Refuses the whole batch unless every add or update would be written (a day without room, a thread erased meanwhile, an item that is gone): undefined.
   * Without it each add or update is as it is alone (an add that finds no room is `full`, an update of a gone item says so) and the rest are made.
   */
  readonly all?: boolean;
  /** The provenance epoch (`JournalItemStore.epoch`) the changes were derived under: the batch writes nothing and says `STALE` when it has moved. */
  readonly epoch?: number;
}

/** What took a source of the Journal's items away: the cause `withdraw` is given. */
export type Cause =
  | { readonly kind: "thread"; readonly thread: string }
  | { readonly kind: "message"; readonly thread: string | undefined; readonly seq: number; readonly at: number }
  | { readonly kind: "items"; readonly ids: readonly string[] };

/** What a withdrawal took: how many items, and the days they were on. */
export interface Withdrawn {
  readonly gone: number;
  readonly days: readonly string[];
}

/**
 * Work the desk owes after a withdrawal, kept in the object's storage in the transaction that took the items: a day to read again whole (`unit` empty), or a
 * conversation's unit to write again from after a message number (`unit` is its key). Ids, numbers and times: no word.
 */
/** The prefix of the unit of the rebuild row that owes a task's item: `run@` and the time the task ended (the clear columns do not name the run). */
export const RUN_ROW = "run@";
/** The prefix of the unit of a rebuild row that names one run an item rests on (the item's reads name them all, which a routine's item does for each of its runs). */
export const RUN_OF_ROW = "run#";

export interface Rebuild {
  readonly day: string;
  readonly unit: string;
  readonly after?: number | undefined;
}

/** A period's summary as a store keeps it. The wire's summary says the same words. */
export interface PeriodRecord {
  readonly kind: PeriodKind;
  readonly key: string;
  readonly headline: string;
  readonly bullets: readonly string[];
  readonly stillOpen: readonly string[];
  readonly at: number;
}

/** A period as the clear columns give it: whether a summary is kept, when it was made, whether an item came after, and how many items the period held. */
export interface PeriodLine {
  readonly kind: PeriodKind;
  readonly key: string;
  readonly at: number;
  readonly stale: boolean;
}

export interface ItemPage {
  readonly items: readonly JournalItem[];
  readonly more: boolean;
}

/** One change of a batch (`JournalItemStore.batch`). */
export type ItemOp =
  | { readonly op: "add"; readonly item: NewItem }
  | { readonly op: "update"; readonly id: string; readonly words: ItemWords; readonly at: number; readonly reads?: readonly ItemRead[] | undefined }
  | { readonly op: "remove"; readonly ids: readonly string[] }
  | { readonly op: "period"; readonly record: PeriodRecord; readonly coveredThrough: number };

/** What each change of a batch came to, in the batch's order. */
export type ItemOpResult =
  | { readonly op: "add"; readonly added: ItemAdded }
  | { readonly op: "update"; readonly item: JournalItem | undefined }
  | { readonly op: "remove"; readonly gone: number }
  | { readonly op: "period" };

export interface JournalItemStore {
  /**
   * Makes the changes in one step, in order: every one is kept or none is, so a throw or an eviction partway never leaves half of them, and a retry never
   * writes an item twice. A removal frees its room before the adds after it count the day's items, so a day's items can be replaced by as many. With `all`, a
   * change that would not be written (a day without room, a thread erased meanwhile, an item that is gone) refuses the whole batch and nothing is written:
   * undefined. Without it each add or update is as it is alone (an add that finds no room is `full`, an update of a gone item says so) and the rest are
   * made. With `epoch`, a batch whose epoch is no longer the store's writes nothing and says `STALE`: something it was read from was taken back meanwhile.
   * Provenance is checked, never cut: an add without a scope, a unit item that rests on two conversations, or reads past `MAX_ITEM_READS` is a TypeError.
   * Needs the `core` key.
   */
  batch(ops: readonly ItemOp[], options?: ItemBatchOptions): Promise<readonly ItemOpResult[] | undefined | typeof STALE>;
  /** Writes a new item at the next sequence number. Needs the `core` key. */
  add(item: NewItem): Promise<ItemAdded>;
  /**
   * Replaces the words of an item, which keep its unit, day, time and source, and bumps when it last changed; the day's summary and its parents are
   * marked stale in the same step. `reads` is what the new words were read from, added to what the item rests on. Undefined for an item that is gone
   * (erased with its thread). Needs the `core` key.
   */
  update(id: string, words: ItemWords, at: number, reads?: readonly ItemRead[]): Promise<JournalItem | undefined>;
  /** One item. Needs the `core` key. */
  get(id: string): Promise<JournalItem | undefined>;
  /** The items of `day`, oldest first, after the item numbered `after`, at most `limit` (`MAX_DAY_ITEMS` by default). Needs the `core` key. */
  forDay(day: string, after?: number, limit?: number): Promise<ItemPage>;
  /** How many items each day from `from` to `to` (inclusive) holds, in all and by group, oldest first, from the clear columns: no key. */
  counts(from: string, to: string): Promise<readonly DayCount[]>;
  /** The newest time an item changed in `from` to `to` (inclusive), or none: from the clear columns. */
  newestChange(from: string, to: string): Promise<number | undefined>;
  /** A period's summary, if one is kept. Needs the `core` key. */
  period(kind: PeriodKind, key: string): Promise<PeriodRecord | undefined>;
  /**
   * Keeps a period's summary, clearing its stale mark unless an item changed in the period after `coveredThrough` (the newest change the summary was made
   * from), checked in the same step as the write. Needs the `core` key.
   */
  setPeriod(record: PeriodRecord, coveredThrough: number): Promise<void>;
  /** The kept summaries of `kind` from `from` to `to` (inclusive keys), from the clear columns: no key. */
  periodLines(kind: PeriodKind, from: string, to: string): Promise<readonly PeriodLine[]>;
  /** Marks the summaries of the day and the week, month and year it falls in as stale, where one is kept. No key. Says which were marked. */
  markStale(day: string): Promise<readonly PeriodLine[]>;
  /**
   * Deletes the items numbered by `ids` (those kept; others are passed over, and a number given twice counts once), marks the summaries of each of their days
   * and the week, month and year it falls in stale, in the same step, and says how many went. Needs no key: only the clear columns are read.
   */
  remove(ids: readonly string[]): Promise<number>;
  /**
   * The one place that decides what a cause takes (`Cause`): the items that rest on it go with the summaries over their days (and what the memory index made of
   * them), and the work that remains of those days is written as rebuild rows (`rebuilds`), and the provenance epoch moves, all in the one step. A thread takes
   * the items whose threads hold it (every scope); a message takes the unit items of its conversation whose range holds it and the day items whose record's
   * window holds its time; ids take those items. Items kept for their own record (`own`) go only for their own thread or their own id. The same decision is
   * made inside `transcript.erase` and `transcript.deleteMessage` (`withdrawNow` of each store), in the transaction that removes the source. Needs no key
   * unless an item written before provenance is still unclassified (`classify`).
   */
  withdraw(cause: Cause): Promise<Withdrawn>;
  /** The provenance epoch: it moves whenever a source of any item is taken back, so a derivation that read before it moved is not committed (`ItemBatchOptions.epoch`). No key. */
  epoch(): Promise<number>;
  /** The work owed after withdrawals, oldest first. No key. */
  rebuilds(): Promise<readonly Rebuild[]>;
  /** Settles rebuild rows in one step: `done` rows go, and every one of `days` is owed a day pass (a day row, unless one is held). No key. */
  settleRebuilds(done: readonly Rebuild[], days: readonly string[]): Promise<void>;
  /**
   * Takes the items that rest on a conversation the log of erasures says was erased, as `withdraw` takes them. A conversation is erased together with the items that
   * rest on it (`transcript.erase`), but code of the storage layout before the Journal's tables erases a conversation knowing no items: after a roll forward its
   * items are still here. Says the days of the items taken. Needs the `core` key.
   */
  eraseOrphans(): Promise<{ readonly days: readonly string[] }>;
  /**
   * Classifies once the items written before provenance (no scope): an item of a single entry of one conversation becomes `unit` with its range, an item kept for
   * its own record `own`, any other `day` with the window of its day (`utcDayWindow`). Idempotent. Says how many were classified. Needs the `core` key.
   */
  classify(): Promise<number>;
  /** The sequence numbers of every item kept, oldest first, from the clear columns: no key. */
  seqs(): Promise<readonly number[]>;
  /** Whether any item is kept, from the clear columns. */
  isEmpty(): Promise<boolean>;
  /** Drops the items and summaries older than the retention. Says how many items went. */
  prune(now: number): Promise<number>;
}

/** The group an item's source falls in, kept in the clear for counting. */
export function groupOfSource(source: WorkSource | undefined): ItemGroup {
  const app = source?.app;
  return app === undefined || app === "chat" || app === "tasks" || app === "routine" || app === "remote" || app === "import" || app === "call"
    ? (app ?? "chat")
    : "app";
}

/** What a store keeps in the clear to count an item by: its group, and for a hub app's work `app:` and the app's id, so a day is counted by app too. */
export function countKeyOfSource(source: WorkSource | undefined): string {
  const group = groupOfSource(source);
  return group === "app" && source !== undefined ? `app:${source.app}` : group;
}

/** The busiest `MAX_DAY_APPS` of a span's apps, most items first and by name among equals. */
function busiest(apps: Record<string, number>): Record<string, number> {
  const ranked = Object.entries(apps).sort(([a, x], [b, y]) => y - x || a.localeCompare(b));
  return Object.fromEntries(ranked.slice(0, MAX_DAY_APPS));
}

/** A day's counts built from the (day, count key, number) rows a store groups: in all, by group and by hub app. Keys it does not know are passed over. */
export function dayCountsOf(rows: readonly { readonly day: string; readonly key: unknown; readonly held: number }[]): DayCount[] {
  const days = new Map<string, { count: number; groups: Partial<Record<ItemGroup, number>>; apps: Record<string, number> }>();
  for (const { day, key, held } of rows) {
    const [name, app] = typeof key === "string" ? key.split(":") : [];
    const group = itemGroups.find((known) => known === name);
    if (group === undefined) {
      continue;
    }
    const each = days.get(day) ?? { count: 0, groups: {}, apps: {} };
    each.count += held;
    each.groups[group] = (each.groups[group] ?? 0) + held;
    if (app !== undefined && isHubApp(app)) {
      each.apps[app] = (each.apps[app] ?? 0) + held;
    }
    days.set(day, each);
  }
  return [...days].map(([day, each]) => ({
    day,
    count: each.count,
    groups: each.groups,
    ...(Object.keys(each.apps).length === 0 ? {} : { apps: busiest(each.apps) }),
  }));
}

/** The days' counts added into one: the items in all, by group and by hub app (the busiest few). What a layer says of the days it holds. */
export function addedCounts(days: readonly DayCount[]): {
  readonly count: number;
  readonly groups: Partial<Record<ItemGroup, number>>;
  readonly apps?: Record<string, number>;
} {
  const groups: Partial<Record<ItemGroup, number>> = {};
  const apps: Record<string, number> = {};
  let count = 0;
  for (const day of days) {
    count += day.count;
    for (const group of itemGroups) {
      const held = day.groups[group];
      if (held !== undefined) {
        groups[group] = (groups[group] ?? 0) + held;
      }
    }
    for (const [app, held] of Object.entries(day.apps ?? {})) {
      apps[app] = (apps[app] ?? 0) + held;
    }
  }
  return { count, groups, ...(Object.keys(apps).length === 0 ? {} : { apps: busiest(apps) }) };
}

/**
 * What a store holds of an item for the wire: exactly the fields the wire's item names, picked one by one. What an item keeps beside them (its unit, what
 * it was read from, `reads`, `keep`) is sealed with it and never sent, and a field added to the stored item later stays off the wire until the wire
 * schema names it: the schema is strict, so one stray field makes the whole day's page refuse to read (and the day then reads as unavailable while its
 * count still shows).
 */
export function wireItem(item: JournalItem): JournalItemWire {
  return {
    id: item.id,
    day: item.day,
    at: item.at,
    updatedAt: item.updatedAt,
    ...(item.label === undefined ? {} : { label: item.label }),
    ask: item.ask,
    ...(item.done === undefined ? {} : { done: item.done }),
    state: item.state,
    n: item.n,
    ...(item.source === undefined ? {} : { source: item.source }),
  };
}

/** A period's summary as the wire says it; `stale` when one came for it after. */
export function wireSummary(record: PeriodRecord, stale: boolean): PeriodSummaryWire {
  return {
    kind: record.kind,
    key: record.key,
    headline: record.headline,
    bullets: [...record.bullets],
    stillOpen: [...record.stillOpen],
    at: record.at,
    ...(stale ? { stale: true as const } : {}),
  };
}

/** The most items a day holds. */
export { MAX_DAY_ITEMS };
