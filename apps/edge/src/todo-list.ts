// The person's to-do list as it is kept: one record of `core` per person, `<store>-todos`, which the backend keeps a copy of, sealed as the
// sticker book is. This file holds what the list is, how its payload is written and read back, and the one rule every store holds a change
// of it to: what the person has made of it stays (an item is never dropped or made another). The stores keep it (sealed-store.ts,
// plain-store.ts); what seeds and completes it is your Sylo's to say (todos.ts).
//
// An item's id and its starter are content: they say what the person did. So the list is one record and never one per item (record ids
// and kinds are in the clear at the backend), and its plaintext is padded to 4 KiB steps, so its size says nothing of how many items it
// holds. What is left in the clear is how often the record changed, which is accepted. Starters a newer catalog wrote, and members a newer
// version of this file wrote, are kept as they are: a list read by an older edge after a rollback loses nothing.
import type { TodoItem } from "@sylo/protocol/client/frames";
import { REQUEST_ID, REQUEST_TITLE } from "@sylo/protocol/client/requests";
import { MAX_STARTER_ID, STARTER_ID } from "@sylo/protocol/client/starters";
import {
  MAX_TODO_ITEMS,
  MAX_TODO_ORDER,
  MAX_TODO_TITLE,
  TODO_ID,
  TODO_ORDER_KEY,
  TODO_UNDO_DAYS,
  todoBys,
  todoItemsProblem,
  todoStates,
} from "@sylo/protocol/client/todos";
import { isHubApp, readStoredSource } from "@sylo/protocol/client/work-source";

/** The step the list's plaintext is padded to, in bytes: a list of three items and one of thirty seal to the same size. */
export const TODOS_PAD_STEP = 4096;

/** One item of the list as it is kept: the item a `todos` frame carries, and the members a newer version of this file wrote, kept as they were. */
export type KeptTodo = TodoItem & {
  /**
   * When the person reopened it (ticked it back, or ticked back the parent it sits under), kept sealed and never sent to a device: what is
   * true of the item already does not complete it again; only a fact that comes after does (client protocol, rule 354). Gone once it is done.
   */
  readonly reopenedAt?: number;
  /**
   * When the person asked their Sylo in the chat to take it off the list (`sylo todo remove`), kept sealed and never sent to a device: the item stays in the list
   * for `TODO_UNDO_DAYS` so `sylo todo undo` can put it back, is left out of what a device is sent, of what To Do counts and of the most items a list holds, and
   * is erased by the next write after that (`purged`). Gone when it is put back.
   */
  readonly removedAt?: number;
  readonly rest?: Readonly<Record<string, unknown>>;
};

/** The person's to-do list, as a store reads it and a change writes it. */
export interface TodoList {
  /** The list's own version: one more with each change. */
  readonly version: number;
  /** When the seed was written; absent only before it. */
  readonly seededAt?: number;
  /** The starters catalog version last applied (`STARTERS_CATALOG_VERSION`): a catalog that grows adds its new starters once. */
  readonly catalog: number;
  /** Every item, in the order added; starters this catalog doesn't know included. */
  readonly items: readonly KeptTodo[];
  /** The To Do section's top-level order (client protocol, rule 351), as the person last put it. */
  readonly order: readonly string[];
  /** Members a newer version of this file wrote, kept and written back as they were. */
  readonly rest: Readonly<Record<string, unknown>>;
}

/** What a store holds of the list: none yet, the list, or a list it can't read, which is never taken for an empty one. */
export type TodoRead =
  | { readonly state: "default" }
  | { readonly state: "set"; readonly list: TodoList }
  | { readonly state: "unavailable"; readonly version: number };

/** What came of a change: the list as it is now, and whether it changed; or nothing written, as the list can't be read. */
export type TodoUpdate =
  | { readonly outcome: "done"; readonly list: TodoList; readonly changed: boolean }
  | { readonly outcome: "unavailable"; readonly version: number };

/**
 * Where the list is kept. Writing it needs a sealed store's key, as reading it does: without one both throw `SealedStoreLocked`, changing
 * nothing.
 */
export interface TodoStore {
  get(): Promise<TodoRead>;
  /**
   * Reads the list and writes what `apply` makes of it, in one step: of two changes, the second sees the first. `apply` is handed the list
   * (an empty one at version 0 before any is kept) and answers the list it becomes, or undefined to leave it as it is. What it answers must
   * keep every item as it was made (`grown`), or `TodosRefused` is thrown and nothing is written. A list that can't be read is neither
   * handed over nor written over. It waits for nothing, so a caller's own transaction can hold it with what must be written together with it.
   */
  update(apply: (list: TodoList) => TodoList | undefined): TodoUpdate;
}

/** What placing a to-do or a reminder made from a contact's card came to, in the caller's transaction, and what tells of it once that is kept. */
export interface Placed {
  readonly outcome: "made" | "full" | "unavailable";
  tell(): void;
}

/** A change of the list that would drop an item or change what it is: refused, nothing written. */
export class TodosRefused extends Error {
  readonly code: "revoked" | "rewritten" | "too_many" | "unreadable";

  constructor(code: TodosRefused["code"]) {
    super(`a change of the to-do list was refused: ${code}`);
    this.name = "TodosRefused";
    this.code = code;
  }
}

/** The list before anything is kept. */
export function emptyList(): TodoList {
  return { version: 0, catalog: 0, items: [], order: [], rest: {} };
}

/**
 * Whether `after` keeps every item of `before` as it was made: each id still there with the same starter, title, parent and time added
 * (what it is never changes; its state and the way it was done may, and the record of a contact's card it was made from may go), the seed's time once set, the catalog version never lower. Says why
 * not, or undefined when it does. A wipe, which clears the list, is no change of it.
 */
export function grown(before: TodoList, after: TodoList): TodosRefused["code"] | undefined {
  if ((activeCount(after) > MAX_TODO_ITEMS && activeCount(after) > activeCount(before)) || after.items.length > MAX_TODO_ITEMS + MAX_REMOVED_KEPT) {
    return "too_many";
  }
  const changed = droppedOrRewritten(before, after);
  if (changed !== undefined) {
    return changed;
  }
  if (after.catalog < before.catalog || (before.seededAt !== undefined && after.seededAt !== before.seededAt)) {
    return "rewritten";
  }
  return after.items.every(isItem) && todoItemsProblem(after.items) === undefined && isOrder(after.order) && isCount(after.catalog) ? undefined : "unreadable";
}

/** Why `after` does not keep every item of `before` as it was made: one dropped (an item the chat took off may be, once erased), or one rewritten. */
function droppedOrRewritten(before: TodoList, after: TodoList): TodosRefused["code"] | undefined {
  const now = new Map(after.items.map((item) => [item.id, item]));
  for (const was of before.items) {
    const item = now.get(was.id);
    if (item === undefined) {
      // An item the chat took off the list may be erased once its time to be put back is over (`purged`); no other is ever dropped.
      if (isRemoved(was)) {
        continue;
      }
      return "revoked";
    }
    if (item.starter !== was.starter || item.title !== was.title || item.parent !== was.parent || item.addedAt !== was.addedAt) {
      return "rewritten";
    }
    // The record of the contact's card it was made from may go, its words kept; an item is never given one, nor another's.
    if (item.request !== undefined && item.request !== was.request) {
      return "rewritten";
    }
  }
  return undefined;
}

/**
 * The list `kept` becomes with what `others` hold that it doesn't, for a storage that kept a list of its own before its history was read
 * back: an item for a starter it holds stays as it is, taking another's `done` when it is still to do (a completion is never lost for
 * being found in another store's copy); an item for a starter it doesn't hold, and the titled ones, are added after its own with their
 * children under them, a parent mapped to the one it holds for the same starter; the order keeps its own keys and adds the others' after
 * them. Everything it holds stays as it is, as `grown` asks. Undefined when they add nothing.
 */
export function withLists(kept: TodoList, others: readonly TodoList[]): TodoList | undefined {
  const union: Union = {
    items: [...kept.items],
    order: [...kept.order],
    byStarter: new Map(kept.items.flatMap((item) => (item.starter === undefined ? [] : [[item.starter, item.id] as const]))),
    ids: new Set(kept.items.map((item) => item.id)),
    changed: false,
  };
  for (const other of others) {
    // The id this list holds an item of `other`'s under: its own for the same starter, the item's own where it was added.
    const mapped = new Map<string, string>();
    adoptDone(union, other, mapped);
    addMissing(union, other, mapped);
    addOrder(union, other, mapped);
  }
  const seeded = kept.seededAt ?? minimum(others.map((other) => other.seededAt));
  const catalog = Math.max(kept.catalog, ...others.map((other) => other.catalog));
  if (!union.changed && catalog === kept.catalog && seeded === kept.seededAt) {
    return undefined;
  }
  return { ...kept, items: union.items, order: union.order, catalog, ...(seeded === undefined ? {} : { seededAt: seeded }) };
}

interface Union {
  readonly items: KeptTodo[];
  readonly order: string[];
  readonly byStarter: Map<string, string>;
  readonly ids: Set<string>;
  changed: boolean;
}

function minimum(times: readonly (number | undefined)[]): number | undefined {
  const known = times.filter((at): at is number => at !== undefined);
  return known.length === 0 ? undefined : Math.min(...known);
}

// The id this list holds `item` under: the item for the same starter, and for a titled item (no starter) the one of its own id.
function heldFor(union: Union, item: KeptTodo): string | undefined {
  if (item.starter !== undefined) {
    return union.byStarter.get(item.starter);
  }
  return union.ids.has(item.id) ? item.id : undefined;
}

// An item `other` holds for a starter this list holds too maps to this list's item, which takes its `done` when it is still to do.
function adoptDone(union: Union, other: TodoList, mapped: Map<string, string>): void {
  for (const item of other.items) {
    const own = heldFor(union, item);
    if (own === undefined) {
      continue;
    }
    mapped.set(item.id, own);
    const at = union.items.findIndex((each) => each.id === own);
    const held = union.items[at];
    // A completion that came before the person reopened the item is the one they took back, so it is not adopted.
    const reopened = held?.reopenedAt !== undefined && (item.doneAt ?? 0) <= held.reopenedAt;
    adoptName(union, at, item);
    const now = union.items[at];
    if (now?.state === "todo" && item.state === "done" && !reopened) {
      const { reopenedAt: _reopenedAt, ...open } = now;
      union.items[at] = {
        ...open,
        state: "done",
        ...(item.doneAt === undefined ? {} : { doneAt: item.doneAt }),
        ...(item.by === undefined ? {} : { by: item.by }),
      };
      union.changed = true;
    }
  }
}

// The person's name for an item comes along where this copy holds none, so a restore brings back what they called it.
function adoptName(union: Union, at: number, item: KeptTodo): void {
  const held = union.items[at];
  if (held !== undefined && held.name === undefined && item.name !== undefined) {
    union.items[at] = { ...held, name: item.name };
    union.changed = true;
  }
}

// Parents before children, as the list holds them: a child is added only when its parent is held, or mapped to a held one.
function addMissing(union: Union, other: TodoList, mapped: Map<string, string>): void {
  for (const item of [...other.items].sort((one, two) => Number(one.parent !== undefined) - Number(two.parent !== undefined))) {
    if (mapped.has(item.id) || union.ids.has(item.id) || activeCount(union) >= MAX_TODO_ITEMS) {
      continue;
    }
    const parent = parentIn(union, item, mapped);
    if (item.parent !== undefined && parent === undefined) {
      continue;
    }
    const { parent: _parent, ...rest } = item;
    union.items.push(parent === undefined ? rest : { ...rest, parent });
    union.ids.add(item.id);
    mapped.set(item.id, item.id);
    if (item.starter !== undefined) {
      union.byStarter.set(item.starter, item.id);
    }
    union.changed = true;
  }
}

// The item an item of another list sits under, in this one: the one it maps to, or the one it names where that is held.
function parentIn(union: Union, item: KeptTodo, mapped: ReadonlyMap<string, string>): string | undefined {
  if (item.parent === undefined) {
    return undefined;
  }
  const parent = mapped.get(item.parent) ?? (union.ids.has(item.parent) ? item.parent : undefined);
  // One level only: a parent that is itself a child is no parent here.
  return union.items.some((each) => each.id === parent && each.parent === undefined) ? parent : undefined;
}

function addOrder(union: Union, other: TodoList, mapped: Map<string, string>): void {
  for (const key of other.order) {
    const wanted = key.startsWith("t:") ? orderKeyOf(mapped.get(key.slice(2))) : key;
    if (wanted !== undefined && !union.order.includes(wanted) && union.order.length < MAX_TODO_ORDER) {
      union.order.push(wanted);
      union.changed = true;
    }
  }
}

function orderKeyOf(id: string | undefined): string | undefined {
  return id === undefined ? undefined : `t:${id}`;
}

/**
 * `after`, a change of `before`, with each item it took from done to to do marked reopened at `at`, and the mark gone from each item that is
 * done (client protocol, rule 354). The same list when nothing needs marking.
 */
export function withReopenMarks(before: TodoList, after: TodoList, at: number): TodoList {
  const was = new Map(before.items.map((item) => [item.id, item]));
  let marked = false;
  const items = after.items.map((item): KeptTodo => {
    if (item.state === "done") {
      if (item.reopenedAt === undefined) {
        return item;
      }
      marked = true;
      const { reopenedAt: _reopenedAt, ...done } = item;
      return done;
    }
    if (was.get(item.id)?.state !== "done") {
      return item;
    }
    marked = true;
    return { ...item, reopenedAt: at };
  });
  return marked ? { ...after, items } : after;
}

/** What the list's record holds, before it is padded: version 1, and `rev`, the list's own version, so a read can check it. */
export function todosPayload(list: TodoList): Record<string, unknown> {
  return {
    ...list.rest,
    v: 1,
    rev: list.version,
    ...(list.seededAt === undefined ? {} : { seededAt: list.seededAt }),
    catalog: list.catalog,
    items: list.items.map((item) => ({ ...item.rest, ...itemPayload(item) })),
    order: [...list.order],
  };
}

/**
 * The payload's plaintext: its JSON, then spaces up to the next whole step of `TODOS_PAD_STEP` bytes (one step at the least). Spaces after
 * a JSON value are JSON's own white space, so any reader parses it as it is.
 */
export function paddedPayload(list: TodoList): Uint8Array {
  const json = new TextEncoder().encode(JSON.stringify(todosPayload(list)));
  const size = Math.max(1, Math.ceil(json.length / TODOS_PAD_STEP)) * TODOS_PAD_STEP;
  const padded = new Uint8Array(size).fill(0x20);
  padded.set(json);
  return padded;
}

/**
 * The list a payload holds at `rev`, or undefined when it holds anything else: another version of the payload, another `rev`, an item that
 * isn't one, more items than a list holds, a parent that names nothing. A list that doesn't read is never mended here: its store reads it
 * as unavailable, so nothing the person made is ever written over.
 */
export function readList(payload: Record<string, unknown>, rev: number): TodoList | undefined {
  const { v, rev: kept, seededAt, catalog, items, order, ...rest } = payload;
  if (v !== 1 || kept !== rev || !Array.isArray(items) || items.length > MAX_TODO_ITEMS + MAX_REMOVED_KEPT || !isCount(catalog) || !isOrder(order)) {
    return undefined;
  }
  if (seededAt !== undefined && !isCount(seededAt)) {
    return undefined;
  }
  const read: KeptTodo[] = [];
  for (const value of items) {
    const item = itemOf(value);
    if (item === undefined) {
      return undefined;
    }
    read.push(item);
  }
  if (todoItemsProblem(read) !== undefined) {
    return undefined;
  }
  return { version: rev, ...(seededAt === undefined ? {} : { seededAt }), catalog, items: read, order: [...order], rest };
}

const ITEM_MEMBERS = ["id", "starter", "title", "name", "parent", "addedAt", "state", "doneAt", "by", "reopenedAt", "removedAt", "source", "request"] as const;

function itemPayload(item: KeptTodo): Record<string, unknown> {
  return {
    id: item.id,
    ...(item.starter === undefined ? {} : { starter: item.starter }),
    ...(item.title === undefined ? {} : { title: item.title }),
    ...(item.name === undefined ? {} : { name: item.name }),
    ...(item.parent === undefined ? {} : { parent: item.parent }),
    addedAt: item.addedAt,
    state: item.state,
    ...(item.doneAt === undefined ? {} : { doneAt: item.doneAt }),
    ...(item.by === undefined ? {} : { by: item.by }),
    ...(item.reopenedAt === undefined ? {} : { reopenedAt: item.reopenedAt }),
    ...(item.removedAt === undefined ? {} : { removedAt: item.removedAt }),
    ...(item.source === undefined ? {} : { source: item.source }),
    ...(item.request === undefined ? {} : { request: item.request }),
  };
}

function itemOf(value: unknown): KeptTodo | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  const entry = value as Record<string, unknown>;
  const { id, starter, title, name: given, parent, addedAt, state, doneAt, by, reopenedAt, removedAt, source, request } = entry;
  // An item kept before sources has none (the conversation, by the person); one this version can't read is the conversation's by your Sylo (`readStoredSource`).
  const where = readStoredSource(source);
  const rest = Object.fromEntries(Object.entries(entry).filter(([member]) => !(ITEM_MEMBERS as readonly string[]).includes(member)));
  const item: KeptTodo = {
    id: id as string,
    ...(starter === undefined ? {} : { starter: starter as string }),
    ...(title === undefined ? {} : { title: title as string }),
    ...(given === undefined ? {} : { name: given as string }),
    ...(parent === undefined ? {} : { parent: parent as string }),
    addedAt: addedAt as number,
    state: state as TodoItem["state"],
    ...(doneAt === undefined ? {} : { doneAt: doneAt as number }),
    ...(by === undefined ? {} : { by: by as NonNullable<TodoItem["by"]> }),
    ...(reopenedAt === undefined ? {} : { reopenedAt: reopenedAt as number }),
    ...(removedAt === undefined ? {} : { removedAt: removedAt as number }),
    ...(where === undefined ? {} : { source: where }),
    ...(request === undefined ? {} : { request: request as string }),
    ...(Object.keys(rest).length > 0 ? { rest } : {}),
  };
  return isItem(item) ? item : undefined;
}

/** Whether an item a change wrote is one a read would take back: the wire's own rules for an item (client protocol, rule 348). */
function isItem(item: KeptTodo): boolean {
  const isId = typeof item.id === "string" && TODO_ID.test(item.id);
  const isStarter = item.starter === undefined || (typeof item.starter === "string" && item.starter.length <= MAX_STARTER_ID && STARTER_ID.test(item.starter));
  const isTitle = item.title === undefined || isWords(item.title);
  const isName =
    item.name === undefined || (isWords(item.name) && /[^\p{White_Space}\p{Cf}]/u.test(item.name) && !/[\u202A-\u202E\u2066-\u2069]/u.test(item.name));
  const isParent = item.parent === undefined || (typeof item.parent === "string" && TODO_ID.test(item.parent));
  const isState = (todoStates as readonly unknown[]).includes(item.state);
  const isDone =
    item.state === "done" ? isCount(item.doneAt) && (todoBys as readonly unknown[]).includes(item.by) : item.doneAt === undefined && item.by === undefined;
  const isReopened = (item.reopenedAt === undefined || isCount(item.reopenedAt)) && (item.removedAt === undefined || isCount(item.removedAt));
  return (
    isId &&
    isStarter &&
    isTitle &&
    isName &&
    isParent &&
    isReopened &&
    isRequest(item) &&
    (item.starter === undefined) !== (item.title === undefined) &&
    isCount(item.addedAt) &&
    isState &&
    isDone
  );
}

// Beside a record's id stand the fixed words and no others, so no word of a contact's can be kept in the list (client protocol, rule 1173).
function isRequest(item: KeptTodo): boolean {
  return item.request === undefined || (typeof item.request === "string" && REQUEST_ID.test(item.request) && item.title === REQUEST_TITLE);
}

// Words the person wrote, as the wire takes them (client protocol, rules 348 and 611): a title or a name.
function isWords(value: unknown): boolean {
  return typeof value === "string" && value.length >= 1 && value.length <= MAX_TODO_TITLE && value.trim() === value && !/\p{Cc}/u.test(value);
}

function isOrder(order: unknown): order is string[] {
  return (
    Array.isArray(order) &&
    order.length <= MAX_TODO_ORDER &&
    order.every((key) => typeof key === "string" && TODO_ORDER_KEY.test(key)) &&
    new Set(order).size === order.length
  );
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/** Whether the person's chat took the item off the list (`removedAt`): it is kept, and neither told to a device nor counted. */
export function isRemoved(item: KeptTodo): boolean {
  return item.removedAt !== undefined;
}

/**
 * The words, a name the person gave before the title, of what is open on the list that the person's own words made: what the feed's planner and Lately read as "the person's own to-dos". A starter's words
 * are the app's own, the fixed words of one made from a contact's card are nobody's, a Hub app's to-do (its source names the app) carries the app's words even though the person's check let it in, and a done item, a sub-item or
 * one the chat took off is not what is going on. The words an app wrote reach the models only where they are marked as outside.
 */
export function ownOpenTitles(items: readonly KeptTodo[]): string[] {
  return items.flatMap((item) =>
    item.state !== "done" &&
    item.parent === undefined &&
    item.title !== undefined &&
    item.removedAt === undefined &&
    item.request === undefined &&
    !(item.source !== undefined && isHubApp(item.source.app))
      ? [item.name ?? item.title]
      : [],
  );
}

/** How long an item the chat took off the list can be put back. */
export const REMOVED_KEPT_MS = TODO_UNDO_DAYS * 24 * 60 * 60_000;
/** The most items taken off the list that are kept to be put back; the oldest go first. */
export const MAX_REMOVED_KEPT = 200;

/** How many items count toward the most a list holds: all but the ones the chat took off, which are kept only to be put back. */
export function activeCount(list: { readonly items: readonly KeptTodo[] }): number {
  return list.items.filter((item) => !isRemoved(item)).length;
}

/**
 * `list` without the items taken off it longer ago than `TODO_UNDO_DAYS`, and without the oldest of them past `MAX_REMOVED_KEPT`, so a delete is erased and
 * not kept for ever. Their keys leave the order. The same list when none goes.
 */
export function purged(list: TodoList, now: number): TodoList {
  const removed = list.items.filter(isRemoved);
  if (removed.length === 0) {
    return list;
  }
  const newest = [...removed].sort((a, b) => (b.removedAt ?? 0) - (a.removedAt ?? 0)).slice(0, MAX_REMOVED_KEPT);
  const keep = new Set(newest.filter((item) => now - (item.removedAt ?? 0) < REMOVED_KEPT_MS).map((item) => item.id));
  const drop = new Set(removed.filter((item) => !keep.has(item.id)).map((item) => item.id));
  if (drop.size === 0) {
    return list;
  }
  return { ...list, items: list.items.filter((item) => !drop.has(item.id)), order: list.order.filter((key) => !drop.has(key.replace(/^t:/, ""))) };
}

/** `list` as a device and To Do see it: without the items taken off, and without their keys in the order. The same list when none was. */
export function withoutRemoved(list: TodoList): TodoList {
  if (!list.items.some(isRemoved)) {
    return list;
  }
  const gone = new Set(list.items.filter(isRemoved).map((item) => `t:${item.id}`));
  return { ...list, items: list.items.filter((item) => !isRemoved(item)), order: list.order.filter((key) => !gone.has(key)) };
}
