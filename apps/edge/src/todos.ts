// To-dos: the first things your Sylo and the person do together, kept as a list they can tick off (the starters catalog: packages/protocol
// client/starters.ts; the client protocol, rules 347 to 358). Your Sylo seeds the list and completes it from what it committed itself, in the
// object's one order of changes, so "once" is one check, the same on every device and after a reinstall. A device only shows the list, and
// ticks what only it can witness.
//
// Nothing is seeded done. Whether a starter is done is the real state of what it stands for (a name, a look, a claim of the recovery words, a
// chosen level, a connected account, an imported note, a signed routine), read when the starter is written and again each time the object
// wakes with keys, and a fact completes its starter as it arrives. A starter found true as it is written is done, `by: "already"`, which no
// device announces; a fact seen live is `by: "fact"`. When an onboarding step is added, removed or reordered the list stays right with no change
// here, and a starter the server gains the source for (images, a feed, a wallet) is written the next time it wakes.
//
// An item and its starter are content: no log line, error or diagnostics entry holds one. What is logged is `todos.completed` with counts, and what
// couldn't be written with a code: a seed is the object's first wake with keys and says nothing.

import type { AskedAnswer, TodoTicked } from "@sylo/cli/context";
import { PROVIDERS, providersServing } from "@sylo/connectors/providers";
import type { TodoItem } from "@sylo/protocol/client/frames";
import { REQUEST_TITLE } from "@sylo/protocol/client/requests";
import { STARTERS, STARTERS_CATALOG_VERSION, type Starter, type StarterFact, starterFor } from "@sylo/protocol/client/starters";
import { addedByOf, fromRequestOf, type ToDo, type ToDoReminder, toDoOf } from "@sylo/protocol/client/to-do";
import { deriveParents, MAX_TODO_ITEMS, setTodoState } from "@sylo/protocol/client/todos";
import type { WorkSource } from "@sylo/protocol/client/work-source";
import { type Log, logEvent } from "./log.ts";
import { SealedStoreLocked } from "./sealed-store.ts";
import type { StickerSighting } from "./stickers.ts";
import {
  activeCount,
  isRemoved,
  type KeptTodo,
  type Placed,
  purged,
  REMOVED_KEPT_MS,
  type TodoList,
  type TodoStore,
  type TodoUpdate,
  withoutRemoved,
  withReopenMarks,
} from "./todo-list.ts";

// biome-ignore lint/security/noSecrets: the alphabet of an id, not a secret.
const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";

/** A fresh item id (client protocol, rule 347): `t-` and ten random base32 characters, opaque. */
export function newTodoId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  return `t-${Array.from(bytes, (byte) => BASE32[byte & 31]).join("")}`;
}

/** What a server has, which says which starters it writes and offers (a starter's `source`). */
export interface TodoSources {
  /** The connectors' providers, by id. */
  readonly providers: readonly string[];
  /** Your Sylo makes images. */
  readonly images: boolean;
  /** Your Sylo keeps the person a feed. */
  readonly feed: boolean;
  /** The wallet keeps payment cards. */
  readonly wallet: boolean;
}

/**
 * Native definitions the table has that nothing can connect natively yet: no deployment names one native (production names every connector
 * `composio`; its calendar auth configs serve that path, and this list is static and reads no config), so a starter that asks the person to
 * connect one would send them to a connection that fails. Taken out of `providers` here, and only here: the day a deployment can connect one,
 * it leaves this list and its starter is written the next time an object wakes with keys.
 */
const NOT_CONNECTABLE_YET: readonly string[] = ["google-calendar", "outlook"] as const;

/**
 * What this server has today: the providers of the connectors' table that can be connected, and none of images, a feed or a wallet yet. The
 * day one of them comes, its starter is written the next time an object wakes with keys.
 */
export function todoSources(): TodoSources {
  return { providers: [...PROVIDERS.keys()].filter((id) => !NOT_CONNECTABLE_YET.includes(id)), images: false, feed: false, wallet: false };
}

/** Whether a server with `sources` has what `starter` needs to be written. */
export function hasStarterSource(starter: Starter, sources: TodoSources): boolean {
  const { source } = starter;
  switch (source) {
    case "always":
      return true;
    case "images":
    case "feed":
    case "wallet":
      return sources[source];
    case "providers:mail":
    case "providers:calendar":
      return providersServing(source.slice("providers:".length)).some((definition) => sources.providers.includes(definition.id));
    default:
      return unreachable(source);
  }
}

function unreachable(source: never): never {
  throw new Error(`a starter source this server doesn't know: ${String(source)}`);
}

/** The catalog's ids a server with `sources` offers, in the catalog's order: every starter whose source it has. The rest are dormant. */
export function offeredStarters(sources: TodoSources): string[] {
  return STARTERS.filter((starter) => hasStarterSource(starter, sources)).map((starter) => starter.id);
}

/** What is true now of what each starter stands for, read from what is kept and never from a word of it. */
export interface TodoStatus {
  /** Your Sylo has a name. */
  readonly named: boolean;
  /** The person chose a look for it (the profile's character). */
  readonly looked: boolean;
  /** The recovery words were saved (a device claimed it). */
  readonly wordsKept: boolean;
  /** The person chose how much their Sylo does on its own. */
  readonly autonomy: boolean;
  /** An account serving mail is connected. */
  readonly mail: boolean;
  /** An account serving calendar is connected. */
  readonly calendar: boolean;
  /** An import brought at least one note. */
  readonly imported: boolean;
  /** A routine is signed. */
  readonly routine: boolean;
  /** An avatar was made. */
  readonly image: boolean;
  /** The feed's brief is set. */
  readonly feed: boolean;
  /** A card is in the wallet. */
  readonly card: boolean;
}

/** Whether what `starter` stands for is true in `status`. A parent stands for nothing of its own: its children decide. */
export function stands(starter: Starter, status: TodoStatus): boolean {
  const completion = starter.completedBy;
  if (completion === undefined) {
    return false;
  }
  const byFact: Readonly<Record<StarterFact, boolean>> = {
    connected: completion.namespace === "calendar" ? status.calendar : status.mail,
    imported: status.imported,
    image_made: status.image,
    feed_brief_set: status.feed,
    card_added: status.card,
    routine_signed: status.routine,
    profile_named: status.named,
    profile_look: status.looked,
    claimed: status.wordsKept,
    autonomy_set: status.autonomy,
  };
  return byFact[completion.fact];
}

/** The ids the list will hold items for: every starter this server has the source of, and the children shown before their feature is there. */
function written(starter: Starter, sources: TodoSources): boolean {
  return hasStarterSource(starter, sources) || starter.soon === true;
}

/**
 * The list with an item for each starter of the catalog that should be there and isn't (rule 349): a seed on the first call, later the starters
 * a grown catalog or a new source brings. Each is written in the catalog's order, a child after its parent, done by `already` when what it
 * stands for is true as it is written, and a parent only when one of its children is written. Items the list holds are not touched. The
 * same list when nothing is added; the order of a seed starts as the catalog's.
 */
export function withStarters(
  list: TodoList,
  how: { readonly at: number; readonly sources: TodoSources; readonly status: TodoStatus; readonly newId: () => string },
): TodoList {
  const held = new Map(list.items.flatMap((item) => (item.starter === undefined ? [] : [[item.starter, item.id] as const])));
  const added: KeptTodo[] = [];
  for (const starter of STARTERS) {
    if (held.has(starter.id) || !wanted(starter, how.sources) || activeCount(list) + added.length >= MAX_TODO_ITEMS) {
      continue;
    }
    const parent = starter.parent === undefined ? undefined : held.get(starter.parent);
    // The catalog lists a parent before its children, so a child whose parent isn't held has a parent that isn't written: it waits.
    if (starter.parent !== undefined && parent === undefined) {
      continue;
    }
    const id = how.newId();
    held.set(starter.id, id);
    added.push(itemFor(starter, id, parent, how));
  }
  if (added.length === 0 && list.catalog >= STARTERS_CATALOG_VERSION && list.seededAt !== undefined) {
    return list;
  }
  const all = deriveParents([...list.items, ...added], offeredStarters(how.sources), how.at) as KeptTodo[];
  // A seed puts its top-level starters in the catalog's order; a starter added later has no key, which puts it on top (rule 351).
  // A list that already holds an order (one read back before its seed) keeps it, and the starters it has no key for follow.
  const order =
    list.seededAt === undefined
      ? [...list.order, ...all.filter((item) => item.parent === undefined && !list.order.includes(`t:${item.id}`)).map((item) => `t:${item.id}`)]
      : list.order;
  return { ...list, items: all, order, catalog: Math.max(list.catalog, STARTERS_CATALOG_VERSION), seededAt: list.seededAt ?? how.at };
}

// Whether the list should hold `starter` now: its server has what it needs, and a parent has a child that is written.
function wanted(starter: Starter, sources: TodoSources): boolean {
  if (!written(starter, sources)) {
    return false;
  }
  const children = STARTERS.filter((each) => each.parent === starter.id);
  return children.length === 0 || children.some((child) => written(child, sources));
}

function itemFor(starter: Starter, id: string, parent: string | undefined, how: { readonly at: number; readonly status: TodoStatus }): KeptTodo {
  const done = stands(starter, how.status);
  return {
    id,
    starter: starter.id,
    ...(parent === undefined ? {} : { parent }),
    addedAt: how.at,
    state: done ? "done" : "todo",
    ...(done ? { doneAt: how.at, by: "already" as const } : {}),
  };
}

/**
 * Which of the list's starters a fact completes: the item ids, for those still to do and offered or written (rule 354). A fact seen at `since`
 * leaves alone an item reopened then or after, as a fact that came before the reopen is not the one that completes it.
 */
function completing(list: TodoList, fact: TodoFact, since?: number): string[] {
  return list.items.flatMap((item) => {
    const starter = item.starter === undefined ? undefined : starterFor(item.starter);
    const completion = starter?.completedBy;
    if (item.state === "done" || starter === undefined || completion === undefined || completion.fact !== fact.fact) {
      return [];
    }
    if (since !== undefined && item.reopenedAt !== undefined && item.reopenedAt >= since) {
      return [];
    }
    if (completion.fact === "connected" && !fact.namespaces?.includes(completion.namespace ?? "mail")) {
      return [];
    }
    return [item.id];
  });
}

/** What a server saw that completes a starter, as the desk takes it (rule 354). */
export interface TodoFact {
  readonly fact: StarterFact;
  /** For `connected`: the namespaces the account's provider serves. */
  readonly namespaces?: readonly string[];
}

/**
 * The list with the starters `fact` completes done, by `fact`, and their parents derived; undefined when it completes nothing. Says which
 * items it completed, children first, for the one push a completion by a fact may ask for.
 */
export function completedBy(
  list: TodoList,
  fact: TodoFact,
  how: { readonly at: number; readonly offered: readonly string[]; readonly since?: number },
): { readonly list: TodoList; readonly completed: number } | undefined {
  const ids = completing(list, fact, how.since);
  if (ids.length === 0) {
    return undefined;
  }
  let items: readonly TodoItem[] = list.items;
  for (const id of ids) {
    items = setTodoState(items, id, true, "fact", how.at)?.items ?? items;
  }
  const derived = deriveParents(items, how.offered, how.at);
  return { list: { ...list, items: derived as KeptTodo[] }, completed: ids.length };
}

/**
 * The list with every starter still to do done, by `already`, whose state stands now (rule 349): what a wake with keys finds true that no fact
 * told, for a fact that came while no keys could write it. One the person reopened is left to do, as what is true of it was true when they
 * did (rule 354): only a fact that comes after completes it. The same list when there is none.
 */
export function foundDone(
  list: TodoList,
  how: { readonly at: number; readonly status: TodoStatus; readonly offered: readonly string[] },
): TodoList | undefined {
  let items: readonly TodoItem[] = list.items;
  for (const item of list.items) {
    const starter = item.starter === undefined ? undefined : starterFor(item.starter);
    if (item.state === "todo" && item.reopenedAt === undefined && starter !== undefined && stands(starter, how.status)) {
      items = setTodoState(items, item.id, true, "already", how.at)?.items ?? items;
    }
  }
  const derived = deriveParents(items, how.offered, how.at);
  return derived === list.items ? undefined : { ...list, items: derived as KeptTodo[] };
}

/** The starters still to do that `list` holds, offered ones and parents only, for whether the person has settled in: every one done. */
export function settledIn(list: TodoList, offered: readonly string[]): boolean {
  const counting = list.items.filter((item) => item.starter !== undefined && (offered.includes(item.starter) || starterFor(item.starter)?.soon !== true));
  return counting.length > 0 && counting.every((item) => item.state === "done");
}

/**
 * The list with the order cleaned of keys that name nothing (rule 351): a `t:` key of an item with no parent that isn't in the list, and an
 * `r:` key of a routine this object doesn't hold, when it knows which it holds. The same list when nothing is dropped.
 */
export function withOrderKept(list: TodoList, routines: readonly string[] | undefined): TodoList {
  const tops = new Set(list.items.filter((item) => item.parent === undefined).map((item) => `t:${item.id}`));
  const held = new Set(routines?.map((routine) => `r:${routine}`));
  const order = list.order.filter((key) => (key.startsWith("t:") ? tops.has(key) : routines === undefined || held.has(key)));
  return order.length === list.order.length ? list : { ...list, order };
}

/**
 * The facts a sticker desk is told that complete a starter, as the to-do desk takes them; undefined for any other (rule 354). The facts only
 * the list knows (a look first kept, an avatar made, a feed's brief set) are told to it directly.
 */
export function factOf(seen: StickerSighting): TodoFact | undefined {
  if (!("fact" in seen)) {
    return undefined;
  }
  switch (seen.fact) {
    case "connected":
      return { fact: "connected", namespaces: PROVIDERS.get(seen.provider)?.namespaces ?? [] };
    case "imported":
      return seen.count >= 1 ? { fact: "imported" } : undefined;
    case "routine_signed":
      return { fact: "routine_signed" };
    case "profile_named":
      return { fact: "profile_named" };
    case "claimed":
      return seen.id === "hello-kept-words" ? { fact: "claimed" } : undefined;
    case "autonomy_set":
      return { fact: "autonomy_set" };
    case "card_added":
      return { fact: "card_added" };
    case "feed_brief_set":
      return { fact: "feed_brief_set" };
    default:
      return undefined;
  }
}

/** An item a chat command just wrote: its id and the words the person reads for it (told once the write is kept, for the card under the reply). */
export interface TodoCommitted {
  readonly id: string;
  readonly title: string;
}

export interface TodosHost {
  /** The person's list. */
  readonly todos: TodoStore;
  readonly now: () => number;
  /** Whether the list can be read now: always for a plaintext Sylo, and for a sealed one while it holds a session's keys. */
  readonly ready: () => boolean;
  /** The object's one order of changes: a completion runs after the change that caused it, and nothing changes the list beside it. */
  readonly serialize: <T>(task: () => Promise<T>) => Promise<T>;
  /** What this server has, which says which starters it writes and offers. */
  readonly sources: TodoSources;
  /** What is true now of what each starter stands for. */
  readonly status: () => Promise<TodoStatus>;
  /** The routines this object holds, for the order's keys; undefined when it can't say. */
  readonly routines?: () => readonly string[] | undefined;
  /** A fresh item id (client protocol, rule 347). */
  readonly newId: () => string;
  /** The list changed and is kept: what the outbox holds goes to the backend, and the person's connections may be told. `before` is the list as it was. */
  readonly changed: (list: TodoList, before: TodoList) => void;
  /** Starters were completed by a fact seen live, `completed` of them (rule 354): a push may be asked for, and nothing else. */
  readonly completed?: (completed: number) => void;
  /** Every starter the server offers is done, for the first time the list says so after a completion. */
  readonly settled?: () => void;
  /** Something failed that the person can't see, for the error tracker: never an id. */
  readonly failed: (error: unknown) => void;
  /** Keeps the object awake for work queued after the frame that caused it. */
  readonly keepAlive?: (work: Promise<unknown>) => void;
  readonly log?: Log;
}

/** Why ticking `found` off, or back to do, is no change: one of the app's own first steps, an id no item has, one the chat took off (no item to tick off), or one already as asked. */
function tickRefusal(found: KeptTodo | undefined, done: boolean): TodoTicked | undefined {
  if (found?.starter !== undefined) {
    return "first_step";
  }
  if (found?.title === undefined) {
    return "unknown";
  }
  const removed = isRemoved(found);
  if (removed && done) {
    return "unknown";
  }
  return !removed && (found.state === "done") === done ? "already" : undefined;
}

/** Whether `item` is still to do and shown as `title`: the person's name for it, or its own where it has none. One made from a contact's card never is: it stands for its card. */
function isOpenAs(item: KeptTodo, title: string): boolean {
  return item.request === undefined && (item.name ?? item.title) === title && item.state === "todo" && !isRemoved(item);
}

/** The desk that seeds and completes: told what each commit point saw, and once each time keys come what is true now. */
export class Todos {
  readonly #host: TodosHost;
  readonly #log: Log;
  #pending: Promise<void> = Promise.resolve();
  /**
   * Facts that found no keys or no readable list, kept until the next sweep writes. The sweep would find what they stand for true, but leaves
   * a reopened item to do, so only the fact itself can complete it. Held in this object alone: an eviction before keys come loses them.
   */
  #missed: { readonly fact: TodoFact; readonly at: number }[] = [];

  constructor(host: TodosHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
  }

  /**
   * A commit point saw a fact, after its commit succeeded. A fact that completes a starter is queued in the object's order, after
   * whatever is running now, and nothing is returned: the caller never waits for it and never learns that it failed. One that fails, or
   * finds no keys, is not lost: the next wake with keys reads what is true again (`sweep`), and replays the fact itself for an item the
   * person reopened, which that reading leaves to do.
   */
  saw(fact: TodoFact): void {
    this.#queue(() => this.#complete(fact));
  }

  /**
   * Writes what is missing and finds what is done, as the object wakes with keys or a source arrives: the seed on the first, the starters a
   * grown catalog or a new source brings, and every starter whose outcome is true already. Queued as a fact is.
   */
  sweep(): void {
    this.#queue(() => this.#sweep());
  }

  /** Resolves once everything queued so far has ended, however it ended. */
  settled(): Promise<void> {
    return this.#pending;
  }

  async #complete(fact: TodoFact): Promise<void> {
    const offered = offeredStarters(this.#host.sources);
    let completed = 0;
    let wrote: TodoList | "unwritten" | undefined;
    try {
      wrote = await this.#write((list) => {
        const made = completedBy(list, fact, { at: this.#host.now(), offered });
        completed = made?.completed ?? 0;
        return made?.list;
      });
    } catch (error) {
      this.#miss(fact);
      throw error;
    }
    if (wrote === "unwritten") {
      this.#miss(fact);
      return;
    }
    if (wrote !== undefined && completed > 0) {
      this.#log("todos.completed", { count: completed, how: "fact" });
      this.#host.completed?.(completed);
    }
  }

  async #sweep(): Promise<void> {
    if (!this.#host.ready()) {
      return;
    }
    const read = await this.#host.todos.get();
    if (read.state === "unavailable") {
      this.#log("todos.unwritten", { code: "unavailable" });
      return;
    }
    const status = await this.#host.status();
    const offered = offeredStarters(this.#host.sources);
    const at = this.#host.now();
    let seeded = false;
    let added = 0;
    let found = 0;
    const missed = [...this.#missed];
    let replayed = 0;
    const wrote = await this.#write((list) => {
      seeded = list.seededAt === undefined;
      const grown = withStarters(list, { at, sources: this.#host.sources, status, newId: this.#host.newId });
      added = grown.items.length - list.items.length;
      let made = foundDone(grown, { at, status, offered }) ?? grown;
      found = made.items.filter((item, index) => item.state === "done" && grown.items[index]?.state !== "done").length;
      for (const { fact, at: seenAt } of missed) {
        const again = completedBy(made, fact, { at, offered, since: seenAt });
        made = again?.list ?? made;
        replayed += again?.completed ?? 0;
      }
      return made === list ? undefined : made;
    });
    if (wrote !== "unwritten") {
      this.#missed = this.#missed.filter((each) => !missed.includes(each));
    }
    if (!seeded && (added > 0 || found > 0 || replayed > 0)) {
      this.#log("todos.swept", { added, found, ...(replayed > 0 ? { replayed } : {}) });
    }
  }

  /**
   * Writes what `make` makes of the list, in one step, and tells the host what changed (and, the first time every starter is done, that the
   * person has settled in). The order is cleaned of keys that name nothing as it is written (rule 351). For the caller already running in
   * the object's order, as an op's frame is; it throws `SealedStoreLocked` without keys. A list that can't be read is never written over.
   */
  async change(make: (list: TodoList) => TodoList | undefined): Promise<TodoUpdate> {
    const { update, tell } = this.#step(make);
    tell();
    return update;
  }

  /** `change`'s write by itself, with what tells the host of it apart: a caller that writes it inside a transaction of its own tells once that is kept. */
  #step(make: (list: TodoList) => TodoList | undefined): { readonly update: TodoUpdate; tell(): void } {
    const offered = offeredStarters(this.#host.sources);
    let before = false;
    let prior: TodoList | undefined;
    const update = this.#host.todos.update((list) => {
      prior = list;
      before = settledIn(list, offered);
      const made = make(list);
      // What the chat took off the list is erased once its time to be put back is over, at the next write (todo-list.ts, `purged`).
      const now = this.#host.now();
      const clean = purged(made ?? list, now);
      return made === undefined && clean === list ? undefined : withOrderKept(withReopenMarks(list, clean, now), this.#host.routines?.());
    });
    const tell = (): void => {
      if (update.outcome !== "done" || !update.changed) {
        return;
      }
      try {
        this.#host.changed(update.list, prior ?? update.list);
        if (!before && settledIn(update.list, offered)) {
          this.#host.settled?.();
        }
      } catch (error) {
        this.#host.failed(error);
      }
    };
    return { update, tell };
  }

  /**
   * Puts an item the model was asked to add on the list, with the title the person will read (commands spec, rule 192), in the object's order
   * as a device's op is. It joins on top, as an item with no key in the order does (rule 351). `present` when an item still to do has that title:
   * nothing is written then. Throws nothing: a list that can't be read or written is `unavailable`, and nothing is lost to a retry.
   */
  addTitled(title: string, source: WorkSource, committed?: (item: TodoCommitted) => void): Promise<"added" | "present" | "full" | "unavailable"> {
    return this.#add({ title, source }, (item) => isOpenAs(item, title), committed);
  }

  /**
   * Puts an item made from a contact's card on the list (client protocol, rule 1173): the fixed words with the record's id `request` beside them, and nothing of
   * what the contact wrote, which is not taken here at all. `made` too when an item still to do was made from that card already. For the caller that closes the
   * card with it, in that caller's transaction and in the object's order: it calls `tell` once that is kept, and never for one that was undone.
   */
  placeRequest(request: string, source: WorkSource): Placed {
    if (!this.#host.ready()) {
      return { outcome: "unavailable", tell: () => undefined };
    }
    const held = (item: KeptTodo): boolean => item.request === request && item.state === "todo" && !isRemoved(item);
    const add = this.#adding({ title: REQUEST_TITLE, source, request }, held);
    const { update, tell } = this.#step(add.make);
    const outcome = add.done.outcome === "full" ? "full" : "made";
    return { outcome: update.outcome === "unavailable" ? "unavailable" : outcome, tell };
  }

  /** The record of the contact's card each item was made from, for the items still on the list; none while the list can't be read. */
  requests(): ReadonlySet<string> | undefined {
    if (!this.#host.ready()) {
      return undefined;
    }
    try {
      const read = this.#host.todos.update(() => undefined);
      return read.outcome === "done"
        ? new Set(read.list.items.flatMap((item) => (item.request === undefined || isRemoved(item) ? [] : [item.request])))
        : undefined;
    } catch (error) {
      this.#failed(error);
      return undefined;
    }
  }

  /**
   * Lets go of the id of each record `gone` says is no longer kept, in every item, one taken off the list included; the words stay. Whether the list could be
   * read: a false is asked again when keys come. Doing it twice changes nothing.
   */
  async dropRequests(gone: (request: string) => boolean): Promise<boolean> {
    if (!this.#host.ready()) {
      return false;
    }
    try {
      const update = await this.#host.serialize(() =>
        this.change((list) => {
          const drops = (item: KeptTodo): boolean => item.request !== undefined && gone(item.request);
          if (!list.items.some(drops)) {
            return undefined;
          }
          return {
            ...list,
            items: list.items.map((item): KeptTodo => {
              const { request: _request, ...rest } = item;
              return drops(item) ? rest : item;
            }),
          };
        }),
      );
      return update.outcome !== "unavailable";
    } catch (error) {
      this.#failed(error);
      return false;
    }
  }

  /** Adds `item` still to do, unless one on the list is `already` it. */
  async #add(
    item: Pick<KeptTodo, "source" | "request"> & { readonly title: string },
    already: (held: KeptTodo) => boolean,
    committed?: (item: TodoCommitted) => void,
  ): Promise<"added" | "present" | "full" | "unavailable"> {
    if (!this.#host.ready()) {
      return "unavailable";
    }
    const { done, make } = this.#adding(item, already);
    try {
      const update = await this.#host.serialize(() => this.change(make));
      if (update.outcome !== "unavailable" && done.added !== undefined) {
        committed?.(done.added);
      }
      return update.outcome === "unavailable" ? "unavailable" : done.outcome;
    } catch (error) {
      this.#failed(error);
      return "unavailable";
    }
  }

  /** The change that adds `item`, and what it came to once it was made. */
  #adding(
    item: Pick<KeptTodo, "source" | "request"> & { readonly title: string },
    already: (held: KeptTodo) => boolean,
  ): {
    readonly done: { outcome: "added" | "present" | "full"; added?: TodoCommitted };
    make(list: TodoList): TodoList | undefined;
  } {
    const done: { outcome: "added" | "present" | "full"; added?: TodoCommitted } = { outcome: "present" };
    const make = (list: TodoList): TodoList | undefined => {
      if (list.items.some(already)) {
        done.outcome = "present";
        return undefined;
      }
      if (activeCount(list) >= MAX_TODO_ITEMS) {
        done.outcome = "full";
        return undefined;
      }
      done.outcome = "added";
      const id = this.#host.newId();
      done.added = { id, title: item.title };
      return { ...list, items: [...list.items, { id, ...item, addedAt: this.#host.now(), state: "todo" }] };
    };
    return { done, make };
  }

  /**
   * What `addTitled` would find for `title` now, read without writing: `present` when an item still to do has that title, `full` when the list holds as many as
   * it may, else `open`. The cheap answers a caller wants before it pays for a check (the check of who asked is a model call), so an add that ends in neither of
   * them costs nothing. Only what the write finds again under the object's order counts: this is a read, and the write decides. `unavailable` when it can't be read.
   */
  async standing(title: string): Promise<"present" | "full" | "open" | "unavailable"> {
    if (!this.#host.ready()) {
      return "unavailable";
    }
    try {
      const read = await this.#host.todos.get();
      if (read.state === "unavailable") {
        return "unavailable";
      }
      const list = read.state === "set" ? read.list : undefined;
      if (list === undefined) {
        return "open";
      }
      if (list.items.some((item) => isOpenAs(item, title))) {
        return "present";
      }
      return activeCount(list) >= MAX_TODO_ITEMS ? "full" : "open";
    } catch (error) {
      this.#failed(error);
      return "unavailable";
    }
  }

  /**
   * Ticks the titled item `id` off, or back to do (commands spec, rule 220), in the object's order as a device's op is, `by: "chat"`: the person
   * asked for it in the conversation. The item the check of who asked is asked about is read first, so nothing is written for a no. `already`
   * when it is in the state asked for; `unknown` for an id no item has, `first_step` for the id of one of the app's own first steps. Throws nothing.
   */
  async tick(
    id: string,
    done: boolean,
    gate: { readonly checked: (title: string) => Promise<AskedAnswer>; readonly committed?: (item: TodoCommitted) => void },
  ): Promise<TodoTicked> {
    if (!this.#host.ready()) {
      return "unavailable";
    }
    try {
      const read = await this.#host.todos.get();
      if (read.state === "unavailable") {
        return "unavailable";
      }
      const held = read.state === "set" ? read.list.items.find((each) => each.id === id) : undefined;
      const found = this.#expired(held) ? undefined : held;
      const refused = tickRefusal(found, done);
      const title = found?.title;
      if (refused !== undefined || found === undefined || title === undefined) {
        return refused ?? "unknown";
      }
      const item = found;
      const removed = isRemoved(item);
      const asked = await gate.checked(item.name ?? title);
      if (asked !== true) {
        return asked === "unchecked" ? "unchecked" : "not_asked";
      }
      const set = removed ? await this.#takeOff(id, false) : await this.#setState(id, done);
      if (set === "done") {
        gate.committed?.({ id, title: item.name ?? title });
      }
      return set;
    } catch (error) {
      this.#failed(error);
      return "unavailable";
    }
  }

  /**
   * Takes the titled item `id` off the person's list, as they asked in the chat (commands spec, rule 220's gate): it stays in the list, sealed, and is neither
   * sent to a device nor counted, and `tick` with `done` false puts it back. The check of who asked is read first, so nothing is written for a no. `already`
   * when it is off the list; `unknown` for an id no item has, `first_step` for one of the app's own first steps. Throws nothing.
   */
  async remove(
    id: string,
    gate: { readonly checked: (title: string) => Promise<AskedAnswer>; readonly committed?: (item: TodoCommitted) => void },
  ): Promise<TodoTicked> {
    if (!this.#host.ready()) {
      return "unavailable";
    }
    try {
      const read = await this.#host.todos.get();
      if (read.state === "unavailable") {
        return "unavailable";
      }
      const held = read.state === "set" ? read.list.items.find((each) => each.id === id) : undefined;
      const found = this.#expired(held) ? undefined : held;
      if (found?.starter !== undefined) {
        return "first_step";
      }
      if (found?.title === undefined) {
        return "unknown";
      }
      if (isRemoved(found)) {
        return "already";
      }
      const asked = await gate.checked(found.name ?? found.title);
      if (asked !== true) {
        return asked === "unchecked" ? "unchecked" : "not_asked";
      }
      const set = await this.#takeOff(id, true);
      if (set === "done") {
        gate.committed?.({ id, title: found.name ?? found.title });
      }
      return set;
    } catch (error) {
      this.#failed(error);
      return "unavailable";
    }
  }

  /** Whether an item the chat took off the list is past the time it can be put back and is only waiting for the next write to erase it. */
  #expired(item: KeptTodo | undefined): boolean {
    return item !== undefined && isRemoved(item) && this.#host.now() - (item.removedAt ?? 0) >= REMOVED_KEPT_MS;
  }

  /** The items the chat took off the list, newest first: what `sylo todo undo` finds to put back. Empty when the list can't be read. */
  async removed(): Promise<readonly (TodoCommitted & { readonly addedBy?: `a-${string}`; readonly fromRequest?: true })[]> {
    if (!this.#host.ready()) {
      return [];
    }
    try {
      const read = await this.#host.todos.get();
      return read.state === "set"
        ? read.list.items
            .filter((item) => isRemoved(item) && item.title !== undefined && !this.#expired(item))
            .sort((a, b) => (b.removedAt ?? 0) - (a.removedAt ?? 0))
            .slice(0, 20)
            .map((item) => {
              const addedBy = addedByOf(item);
              return {
                id: item.id,
                title: item.name ?? item.title ?? "",
                ...(addedBy === undefined ? null : { addedBy }),
                ...fromRequestOf(item),
              };
            })
        : [];
    } catch (error) {
      this.#failed(error);
      return [];
    }
  }

  /** Marks item `id` taken off the list (`off`) or puts it back, in the object's order: `done` when it was written, `unknown` when no titled item has the id, `already` when it stood so. */
  async #takeOff(id: string, off: boolean): Promise<"done" | "already" | "unknown" | "unavailable"> {
    const result: { outcome: "done" | "already" | "unknown" } = { outcome: "unknown" };
    const update = await this.#host.serialize(() =>
      this.change((list) => {
        const target = list.items.find((each) => each.id === id && each.title !== undefined && each.starter === undefined);
        if (target === undefined) {
          return undefined;
        }
        if (isRemoved(target) === off) {
          result.outcome = "already";
          return undefined;
        }
        result.outcome = "done";
        const at = this.#host.now();
        return {
          ...list,
          items: list.items.map((item): KeptTodo => {
            if (item.id !== id) {
              return item;
            }
            if (off) {
              return { ...item, removedAt: at };
            }
            const { removedAt: _removedAt, ...back } = item;
            return back;
          }),
        };
      }),
    );
    return update.outcome === "unavailable" ? "unavailable" : result.outcome;
  }

  /**
   * Gives item `id` the words `title` (code changes an item the person's own words named), in the object's order, as the person's name for it: a rename (client
   * protocol, rule 612), since an item's own title never changes (`grown`). Its own title given back takes the name off. `done` when it was written, `already`
   * when it is shown so, `unknown` when no titled item that is not taken off has the id.
   */
  async retitle(id: string, title: string): Promise<"done" | "already" | "unknown" | "unavailable"> {
    const result: { outcome: "done" | "already" | "unknown" } = { outcome: "unknown" };
    const update = await this.#host.serialize(() =>
      this.change((list) => {
        const target = list.items.find((each) => each.id === id && each.title !== undefined && each.starter === undefined && !isRemoved(each));
        if (target === undefined) {
          return undefined;
        }
        if ((target.name ?? target.title) === title) {
          result.outcome = "already";
          return undefined;
        }
        result.outcome = "done";
        return {
          ...list,
          items: list.items.map((item): KeptTodo => {
            if (item.id !== id) {
              return item;
            }
            const { name: _name, ...rest } = item;
            return title === item.title ? rest : { ...rest, name: title };
          }),
        };
      }),
    );
    return update.outcome === "unavailable" ? "unavailable" : result.outcome;
  }

  /** Sets item `id` to `done` in the object's order: `done` when it was written, `already` when it stood so, `unknown` when no titled item has the id. */
  async #setState(id: string, done: boolean): Promise<"done" | "already" | "unknown" | "unavailable"> {
    const result: { outcome: "done" | "already" | "unknown" } = { outcome: "unknown" };
    const update = await this.#host.serialize(() =>
      this.change((list) => {
        const target = list.items.find((each) => each.id === id && each.title !== undefined);
        if (target === undefined) {
          return undefined;
        }
        const offered = offeredStarters(this.#host.sources);
        const set = setTodoState(list.items, id, done, "chat", this.#host.now(), offered);
        result.outcome = set?.changed === true ? "done" : "already";
        return set?.changed === true ? { ...list, items: deriveParents(set.items, offered, this.#host.now()) as TodoList["items"] } : undefined;
      }),
    );
    return update.outcome === "unavailable" ? "unavailable" : result.outcome;
  }

  /**
   * The person's To Do as their Tasks shows it (commands spec, rule 193): the same function the Tasks screen is drawn with, over the reminders given, the list
   * as it is kept and the starters this server offers (the list a device is sent). So its rows, their order and their count are what the screen shows: the
   * reminders, the items they or your Sylo wrote and the app's own first steps, each by name. "unavailable" when the list can't be read.
   */
  async toDo(reminders: readonly ToDoReminder[]): Promise<ToDo | "unavailable"> {
    if (!this.#host.ready()) {
      return "unavailable";
    }
    try {
      const read = await this.#host.todos.get();
      if (read.state === "unavailable") {
        return "unavailable";
      }
      const list = withoutRemoved(read.state === "set" ? read.list : { version: 0, catalog: 0, items: [], order: [], rest: {} });
      return toDoOf({ reminders, list: { items: list.items, order: list.order, offered: offeredStarters(this.#host.sources) } });
    } catch (error) {
      this.#failed(error);
      return "unavailable";
    }
  }

  /**
   * `change` for the desk's own work, which never throws: says the list as written, or undefined when nothing could be written (no keys, a
   * list that can't be read) or nothing changed.
   */
  async #write(make: (list: TodoList) => TodoList | undefined): Promise<TodoList | "unwritten" | undefined> {
    if (!this.#host.ready()) {
      this.#log("todos.unwritten", { code: "no_keys" });
      return "unwritten";
    }
    const update = await this.change(make);
    if (update.outcome === "unavailable") {
      // A list that can't be read is never written over: nothing is seeded or completed until it can be read again.
      this.#log("todos.unwritten", { code: "unavailable" });
      return "unwritten";
    }
    return update.changed ? update.list : undefined;
  }

  // Kept with when it was seen, the newest of the same kind alone: the sweep then leaves an item reopened since to do.
  #miss(fact: TodoFact): void {
    const same = (each: { readonly fact: TodoFact }) => each.fact.fact === fact.fact && each.fact.namespaces?.join() === fact.namespaces?.join();
    this.#missed = [...this.#missed.filter((each) => !same(each)), { fact, at: this.#host.now() }];
  }

  /**
   * Queues `task` in the object's order. Whatever it throws is reported and ends there: a completion never fails anything else. A task
   * that finds the keys gone is not an error: what it was for is read again at the next wake with keys.
   */
  #queue(task: () => Promise<void>): void {
    let work: Promise<void>;
    try {
      work = this.#host.serialize(task).catch((error: unknown) => this.#failed(error));
    } catch (error) {
      this.#failed(error);
      return;
    }
    this.#pending = this.#pending.then(() => work);
    try {
      this.#host.keepAlive?.(work);
    } catch (error) {
      this.#failed(error);
    }
  }

  #failed(error: unknown): void {
    if (error instanceof SealedStoreLocked) {
      this.#log("todos.unwritten", { code: "no_keys" });
      return;
    }
    this.#log("todos.unwritten", { code: "failed" });
    this.#host.failed(error);
  }
}
