// The person's Journal as their own Sylo reads it (docs/specs/commands/v1.md, the rules of `sylo journal` and of `sylo note search --in journal`): the listing of a
// day or any run of days newest first, a period's summary, and the search by meaning and words over items and summaries. One module for both hosts, the edge's
// (items sealed in the Durable Object, vectors from the memory index) and the recall eval's (the same items in memory), so the gate, the floors and the order are
// written once. It holds no storage and no model: a host gives it where the items are (`JournalReadSource`), how a query ranks them (`rank`) and who is asking
// (`JournalPolicy`).
//
// The gate is the chat search's, exactly: the host decides, once per read, whether this work may read the person's own history at all (`mayRead`, which is
// `chats` of `#memorySearchFor`: only the person's own live turn, and a task of theirs that is not in a browser, until outside content was read; a work that
// read some reads them only for what the person asked). Past it, three floors hold for every line shown: a topic the person left out is never shown; an item
// that holds a sensitive word is shown only to work that may read a sensitive fact (their own live turn), and that work is told it read one; and a value in the
// person's Personal Info never leaves, whoever may read: it is replaced by what they call it, and one they took out of it is shown as taken out. An item read from
// the messages a note they removed was said in is never shown, as a chat search shows none of those messages.
import { CommandError } from "@sylo/cli/command";
import type { JournalBook, JournalLine, JournalListing, JournalMatch, JournalSource, JournalSummary } from "@sylo/cli/context";
import { type ItemGroup, itemSeq, type PeriodKind } from "@sylo/protocol/client/journal-items";
import { leftOutBy } from "@sylo/protocol/client/keeping";
import type { WorkSource } from "@sylo/protocol/client/work-source";
import {
  type DayCount,
  groupOfSource,
  type ItemRead,
  type ItemScope,
  type JournalItem,
  type JournalItemStore,
  type PeriodRecord,
} from "./journal-items-store.ts";
import { maskDetails, sensitiveFloor } from "./sensitive.ts";

/** The most items one read opens (a day holds at most 120): past it a listing says it stopped looking, and a search of days looks no further. */
export const MOST_OPENED = 1_500;
/** The most summaries a search of days reads. */
const MOST_SUMMARIES = 60;
/** How many more hits than wanted a search with no days asks the index for, since some are left out. */
const SPARE_FACTOR = 4;
/** The most items one read of a listing returns. */
export const MOST_LISTED = 50;

/** What a host keeps of the Journal, as far as reading goes. `JournalItemStore` is one. */
export type JournalReadSource = Pick<JournalItemStore, "counts" | "forDay" | "get" | "period" | "periodLines">;

/** A value kept in Personal Info, as far as a read needs: the string, and what the person calls it. */
export interface PrivateValue {
  readonly value: string;
  readonly label?: string | undefined;
}

/** A row of the index: an item, or the summary of a period. */
export type JournalRef = { readonly kind: "item"; readonly seq: number } | { readonly kind: "period"; readonly period: PeriodKind; readonly key: string };

/** What the index found for a query, best first, and how each was found. */
export interface JournalRanked {
  readonly hits: readonly { readonly ref: JournalRef; readonly how: "meaning" | "words" | "both" }[];
  /** True when the query's meaning could not be compared, so only its words were. */
  readonly wordsOnly: boolean;
}

/** The index's search: the best `limit` rows for `query`, among those `allowed` says (every row when absent). */
export type JournalRank = (query: string, limit: number, allowed?: (ref: JournalRef) => boolean) => Promise<JournalRanked>;

export interface JournalPolicy {
  /**
   * Whether this work may read the person's own history for `what` (a command line, or a query): the chat search's gate. True only in the person's own live turn
   * with nothing read from outside, and in a task of theirs that is not in a browser.
   */
  mayRead(what: string): boolean | Promise<boolean>;
  /** Whether this work may read a sensitive fact: the person's own live turn, and a task that turn started. */
  readsSensitive(): boolean;
  /** Told once a read showed something that holds a sensitive word, as a chat search tells it. */
  sawSensitive(): void;
  /** The values of the person's Personal Info, or none while they cannot be read: nothing is shown then. */
  details(): Promise<readonly PrivateValue[] | undefined>;
  /**
   * What shows a text with each value the person took out of Personal Info as taken out, or undefined while that can't be told: nothing is shown then. Absent
   * where no value is ever taken out.
   */
  removed?(): Promise<((text: string) => Promise<string>) | undefined>;
  /**
   * What tells an item read from the messages a note the person removed was said in (or from your Sylo's replies to them), or undefined while that can't be
   * told: nothing is shown then. Such an item is never shown, as a chat search shows none of those messages. Absent where no note is ever removed so.
   */
  unsaid?(): Promise<((item: JournalItem) => boolean) | undefined>;
  /** The topics the person asked their Sylo to leave out of what it keeps and shows, or none while the setting cannot be read: nothing is shown then. */
  leaveOut(): Promise<readonly string[] | undefined>;
  /** The name a hub app has, by its id after `a-`, when it is known. */
  appName(app: string): string | undefined;
  /**
   * What was shown came from work that may have read outside content (a task, a Remote session, an app, a call, an import): the reader is marked as having
   * read some, as a chat search that returns a task's message marks it. Told with the sources of the items shown, and for a summary the groups it covers.
   */
  shown(sources: readonly JournalSourceOrGroup[]): Promise<void>;
}

/** What marks a reader: an item's source and what it was read from, or, for a summary, what its span rests on (the groups of work it holds, and its conversation items). */
export type JournalSourceOrGroup =
  | {
      readonly source: WorkSource | undefined;
      /** What the item's words were read from: the messages of the conversation it rests on, whose replies may carry outside words. */
      readonly reads?: readonly ItemRead[] | undefined;
      /** What the item rests on (`JournalItem.scope`): a `day` item rests on its day's whole record, which its reads (the turns the model said it used) may not cover. */
      readonly scope?: ItemScope | undefined;
      /** A `day` item whose call was shown nothing a task would be marked by (`JournalItem.clean`): it marks no reader. Any other `day` item is outside words. */
      readonly clean?: true | undefined;
    }
  | { readonly group: ItemGroup }
  /** Too much to look at to say what it rests on: the reader is marked as having read outside content. */
  | { readonly outside: true };

const UNAVAILABLE = Object.freeze({
  code: "unavailable",
  message: "The journal is read only in a turn the person started with nothing read from outside.",
  hint: "Say what you can from the chat and the notes you can see.",
} as const);

const UNREADABLE = Object.freeze({
  code: "unavailable",
  message: "Their journal can't be read just now.",
  hint: "Try again in a moment.",
} as const);

/** The words the person reads for where an item came from. */
function appLabel(source: WorkSource | undefined, policy: Pick<JournalPolicy, "appName">): string {
  const group = groupOfSource(source);
  switch (group) {
    case "chat":
      return "Chat";
    case "tasks":
      return "Task";
    case "routine":
      return "Routine";
    case "remote":
      return "Code";
    case "import":
      return "Import";
    case "call":
      return "Call";
    case "app": {
      const app = source?.app ?? "";
      return policy.appName(app.replace(/^a-/u, "")) ?? "App";
    }
  }
}

function sourceOf(source: WorkSource | undefined): JournalSource | undefined {
  if (source === undefined) {
    return undefined;
  }
  return {
    app: source.app,
    ...(source.thread === undefined ? {} : { thread: source.thread }),
    ...(source.seq === undefined ? {} : { seq: source.seq }),
    ...(source.run === undefined ? {} : { run: source.run }),
    ...(source.routine === undefined ? {} : { routine: source.routine }),
    ...(source.session === undefined ? {} : { session: source.session }),
  };
}

/** What a read applies to every line it shows: the floors and the names. Read once per call. */
interface Floors {
  readonly values: readonly PrivateValue[];
  /** A text with the values they took out shown as taken out. */
  readonly scrub: (text: string) => Promise<string>;
  readonly leaveOut: readonly string[];
  readonly mayReadSensitive: boolean;
  /** Whether an item was read from a message a removed note was said in. */
  readonly unsaid: (item: JournalItem) => boolean;
}

/** The floors for one read, or `unavailable` where the setting or the details cannot be read. */
async function floorsOf(policy: JournalPolicy): Promise<Floors> {
  const [values, leaveOut, removed, unsaid] = await Promise.all([
    policy.details(),
    policy.leaveOut(),
    policy.removed?.() ?? asWritten,
    policy.unsaid?.() ?? saidStill,
  ]);
  if (values === undefined || leaveOut === undefined || removed === undefined || unsaid === undefined) {
    throw new CommandError(UNREADABLE);
  }
  return { values, leaveOut, scrub: removed, mayReadSensitive: policy.readsSensitive(), unsaid };
}

const asWritten = async (text: string): Promise<string> => text;
const saidStill = (): boolean => false;

/** A line the floors let through, with whether it holds a sensitive word; undefined for one they keep out. */
async function floored(
  item: JournalItem,
  floors: Floors,
  policy: Pick<JournalPolicy, "appName">,
): Promise<{ readonly line: JournalLine; readonly sensitive: boolean } | undefined> {
  const words = [item.label, item.ask, item.done];
  if (leftOutBy(floors.leaveOut, words) || floors.unsaid(item)) {
    return undefined;
  }
  const sensitive = sensitiveFloor(words.filter((each) => each !== undefined).join(". "));
  if (sensitive && !floors.mayReadSensitive) {
    return undefined;
  }
  const mask = async (text: string): Promise<string> => maskDetails(await floors.scrub(text), floors.values);
  const source = sourceOf(item.source);
  return {
    sensitive,
    line: {
      id: item.id,
      day: item.day,
      at: item.updatedAt,
      app: appLabel(item.source, policy),
      ...(item.label === undefined ? {} : { label: await mask(item.label) }),
      ask: await mask(item.ask),
      ...(item.done === undefined ? {} : { done: await mask(item.done) }),
      state: item.state,
      n: item.n,
      ...(source === undefined ? {} : { source }),
    },
  };
}

/** A summary the floors let through, as the wire says it; undefined for one they keep out. */
async function flooredSummary(
  record: PeriodRecord,
  stale: boolean,
  floors: Floors,
): Promise<{ readonly summary: JournalSummary; readonly sensitive: boolean } | undefined> {
  const words = [record.headline, ...record.bullets, ...record.stillOpen];
  if (leftOutBy(floors.leaveOut, words)) {
    return undefined;
  }
  const sensitive = sensitiveFloor(words.join(". "));
  if (sensitive && !floors.mayReadSensitive) {
    return undefined;
  }
  const mask = async (text: string): Promise<string> => maskDetails(await floors.scrub(text), floors.values);
  const masked = async (texts: readonly string[]): Promise<string[]> => {
    const out: string[] = [];
    for (const text of texts) {
      out.push(await mask(text));
    }
    return out;
  };
  return {
    sensitive,
    summary: {
      kind: record.kind,
      key: record.key,
      headline: await mask(record.headline),
      bullets: await masked(record.bullets),
      stillOpen: await masked(record.stillOpen),
      stale,
    },
  };
}

const GROUP_NAMES: readonly ItemGroup[] = ["chat", "tasks", "routine", "remote", "import", "call", "app"];
const GROUP_ALIASES: Readonly<Record<string, ItemGroup>> = { task: "tasks", routines: "routine", calls: "call", apps: "app", chats: "chat" };

/** The group a place names (`chat`, `tasks`, `remote`, ...), or none when it names a hub app. */
function groupNamed(place: string): ItemGroup | undefined {
  const wanted = place.trim().toLowerCase();
  return GROUP_NAMES.find((group) => group === (GROUP_ALIASES[wanted] ?? wanted));
}

/** The groups a filter by place names, or the hub app it names. */
function placeMatcher(place: string | undefined, policy: Pick<JournalPolicy, "appName">): ((item: JournalItem) => boolean) | undefined {
  if (place === undefined) {
    return undefined;
  }
  const wanted = place.trim().toLowerCase();
  const group = groupNamed(place);
  if (group !== undefined) {
    return (item) => groupOfSource(item.source) === group;
  }
  const id = wanted.replace(/^a-/u, "");
  return (item) => {
    const app = item.source?.app;
    if (app === undefined || groupOfSource(item.source) !== "app") {
      return false;
    }
    const own = app.replace(/^a-/u, "");
    return own === id || (policy.appName(own)?.toLowerCase() ?? "") === wanted;
  };
}

/** Whether a day's counts can hold an item of the place asked for: false only when the clear counts say none does. */
function mayHold(count: DayCount, place: string | undefined): boolean {
  if (place === undefined) {
    return true;
  }
  const group = groupNamed(place);
  return (count.groups[group ?? "app"] ?? 0) > 0;
}

/** Newest first: by when it last changed, then by number. */
function newestFirst(a: JournalItem, b: JournalItem): number {
  return b.updatedAt - a.updatedAt || itemSeq(b.id) - itemSeq(a.id);
}

/** The days from `from` to `to` that hold items, newest first, from the clear counts. */
async function daysHolding(source: JournalReadSource, from: string, to: string, place: string | undefined): Promise<string[]> {
  const counts = await source.counts(from, to);
  return counts
    .filter((count) => count.count > 0 && mayHold(count, place))
    .map((count) => count.day)
    .sort()
    .reverse();
}

interface Shown {
  readonly line: JournalLine;
  readonly sensitive: boolean;
  readonly item: JournalItem;
}

/** The lines the floors let through for the days of a listing, newest first, until `skip + limit + 1` are held (one more than a page says there is more). */
async function collectDays(
  source: JournalReadSource,
  policy: JournalPolicy,
  floors: Floors,
  input: { readonly from: string; readonly to: string; readonly app?: string; readonly limit: number; readonly skip: number },
  signal: AbortSignal,
): Promise<{ readonly shown: readonly Shown[]; readonly cut: boolean }> {
  const place = placeMatcher(input.app, policy);
  const shown: Shown[] = [];
  const wanted = input.skip + input.limit + 1;
  let opened = 0;
  for (const day of await daysHolding(source, input.from, input.to, input.app)) {
    if (shown.length >= wanted) {
      break;
    }
    if (opened >= MOST_OPENED) {
      return { shown, cut: true };
    }
    signal.throwIfAborted();
    const items = (await source.forDay(day)).items.toSorted(newestFirst);
    opened += items.length;
    for (const item of items) {
      const through = place === undefined || place(item) ? await floored(item, floors, policy) : undefined;
      if (through !== undefined) {
        shown.push({ ...through, item });
      }
    }
  }
  return { shown, cut: false };
}

export interface JournalBookOptions {
  readonly source: JournalReadSource;
  readonly policy: JournalPolicy;
}

/** The Journal as one turn or run reads it: `sylo journal day`, `list` and `summary`, behind the chat search's gate. */
export function journalBook({ source, policy }: JournalBookOptions): JournalBook {
  const open = async (what: string): Promise<void> => {
    if (!(await policy.mayRead(what))) {
      throw new CommandError(UNAVAILABLE);
    }
  };
  const listNow = async (input: Parameters<JournalBook["list"]>[0], signal: AbortSignal): Promise<JournalListing> => {
    const floors = await floorsOf(policy);
    const { shown, cut } = await collectDays(source, policy, floors, input, signal);
    const page = shown.slice(input.skip, input.skip + input.limit);
    await mark(
      policy,
      page.map((each) => each.item),
    );
    if (page.some((each) => each.sensitive)) {
      policy.sawSensitive();
    }
    return { items: page.map((each) => each.line), more: shown.length > input.skip + input.limit, ...(cut ? { cut } : {}) };
  };
  const summaryNow = async (kind: Parameters<JournalBook["summary"]>[0], key: string, signal: AbortSignal): Promise<JournalSummary | undefined> => {
    const floors = await floorsOf(policy);
    signal.throwIfAborted();
    const record = await source.period(kind, key);
    if (record === undefined) {
      return undefined;
    }
    const stale = (await source.periodLines(kind, key, key)).some((line) => line.key === key && line.stale);
    const through = await flooredSummary(record, stale, floors);
    if (through === undefined) {
      return undefined;
    }
    await policy.shown(await restsOfPeriod(source, kind, key));
    if (through.sensitive) {
      policy.sawSensitive();
    }
    return through.summary;
  };
  return {
    async list(input, signal) {
      await open(`their journal from ${input.from} to ${input.to}${input.app === undefined ? "" : ` (${input.app})`}`);
      return listNow(input, signal);
    },
    async summary(kind, key, signal) {
      await open(`their journal's summary of the ${kind} ${key}`);
      return summaryNow(kind, key, signal);
    },
    // A day is one read: the gate is asked once, and the items and the summary are read under that one answer.
    async day(input, signal) {
      await open(`their journal for ${input.day}`);
      const listing = await listNow({ from: input.day, to: input.day, limit: input.limit, skip: input.skip }, signal);
      const summary = input.skip === 0 ? await summaryNow("day", input.day, signal) : undefined;
      return { listing, summary };
    },
  };
}

/** What marks a reader that is shown an item: where it came from, what it was read from and what it rests on. */
export function markOf(item: JournalItem): JournalSourceOrGroup {
  return { source: item.source, reads: item.reads, scope: item.scope, ...(item.clean === true ? { clean: true as const } : {}) };
}

async function mark(policy: JournalPolicy, items: readonly JournalItem[]): Promise<void> {
  if (items.length > 0) {
    await policy.shown(items.map(markOf));
  }
}

/** The span of days a period covers, `YYYY-MM-DD` both ends. */
export function spanOfPeriod(kind: PeriodKind, key: string): { readonly from: string; readonly to: string } {
  switch (kind) {
    case "day":
      return { from: key, to: key };
    case "week": {
      const end = new Date(`${key}T00:00:00Z`);
      end.setUTCDate(end.getUTCDate() + 6);
      return { from: key, to: end.toISOString().slice(0, 10) };
    }
    case "month": {
      const last = new Date(Date.UTC(Number(key.slice(0, 4)), Number(key.slice(5, 7)), 0));
      return { from: `${key}-01`, to: last.toISOString().slice(0, 10) };
    }
    case "year":
      return { from: `${key}-01-01`, to: `${key}-12-31` };
  }
}

/**
 * What a period's summary rests on, which is what marks a reader of it: a summary is made from the items of its span, so it takes their marks. A group of work
 * but the conversation's own (a task, a routine, Remote, an import, a call, an app) is outside words outright. A conversation's items take the marks of the
 * replies they were read from, so the summary takes those too: each chat item of the span is given as it is, with what it was read from. Past the room to open
 * them (`MOST_OPENED`) the summary is outside, so no span is left clean for being too wide to look at.
 */
async function restsOfPeriod(source: JournalReadSource, kind: PeriodKind, key: string): Promise<readonly JournalSourceOrGroup[]> {
  const span = spanOfPeriod(kind, key);
  const groups = new Set<ItemGroup>();
  const chatDays: string[] = [];
  for (const count of await source.counts(span.from, span.to)) {
    for (const group of Object.keys(count.groups) as ItemGroup[]) {
      groups.add(group);
    }
    if ((count.groups.chat ?? 0) > 0) {
      chatDays.push(count.day);
    }
  }
  const marks: JournalSourceOrGroup[] = [...groups].map((group) => ({ group }));
  if ([...groups].some((group) => group !== "chat")) {
    // Outside words already: what the conversation's items add cannot change it.
    return marks;
  }
  let opened = 0;
  for (const day of chatDays) {
    const items = (await source.forDay(day)).items;
    opened += items.length;
    if (opened > MOST_OPENED) {
      return [...marks, { outside: true }];
    }
    for (const item of items) {
      marks.push(markOf(item));
    }
  }
  return marks;
}

/** The lowest and highest key of the periods of `kind` that touch the days `from` to `to` (open at either end). */
function keysTouching(kind: PeriodKind, from: string | undefined, to: string | undefined): readonly [string, string] {
  const low = from ?? "0000-01-01";
  const high = to ?? "9999-12-31";
  switch (kind) {
    case "day":
      return [low, high];
    case "week": {
      const start = new Date(`${low}T00:00:00Z`);
      start.setUTCDate(start.getUTCDate() - 6);
      return [from === undefined ? "0000-00-00" : start.toISOString().slice(0, 10), high];
    }
    case "month":
      return [low.slice(0, 7), high.slice(0, 7)];
    case "year":
      return [low.slice(0, 4), high.slice(0, 4)];
  }
}

export interface JournalSearchInput {
  readonly query: string;
  readonly limit: number;
  /** Only what is in these days (`YYYY-MM-DD`, inclusive, either absent): every item in them is eligible, the query puts the best first, and the rest follow newest first. */
  readonly range?: { readonly from?: string | undefined; readonly to?: string | undefined } | undefined;
}

export interface JournalSearchResult {
  readonly matches: readonly JournalMatch[];
  readonly wordsOnly: boolean;
  /** With days: how many items they hold that the floors let this work read. */
  readonly inRange?: number;
}

/**
 * The search over the Journal's items and summaries, the third part of `sylo note search`: the index ranks by meaning and words together (`rank`), and
 * the floors and the days are applied here. The caller has already decided that this work may read the person's history (the gate of `journalBook` is not
 * asked twice). With days, the best matches of them come first, then the rest of the days newest first, as the notes and the chats of a search of days do.
 */
export async function searchJournal(
  source: JournalReadSource,
  rank: JournalRank,
  policy: JournalPolicy,
  input: JournalSearchInput,
  signal: AbortSignal,
): Promise<JournalSearchResult> {
  const floors = await floorsOf(policy);
  const held = input.range === undefined ? undefined : await heldInDays(source, policy, floors, input.range, signal);
  const allowed =
    held === undefined
      ? undefined
      : (ref: JournalRef): boolean => (ref.kind === "item" ? held.items.has(ref.seq) : held.summaries.has(`${ref.period}:${ref.key}`));
  const ranked = await rank(input.query, held === undefined ? input.limit * SPARE_FACTOR : input.limit * 2, allowed);
  const found = await takeHits(source, policy, floors, ranked, held, input.limit);
  if (held !== undefined) {
    fillFromDays(found, held, input.limit);
  }
  await policy.shown([...found.marked.map(markOf), ...found.rests]);
  if (found.sensitive) {
    policy.sawSensitive();
  }
  return { matches: found.matches, wordsOnly: ranked.wordsOnly, ...(held === undefined ? {} : { inRange: held.items.size }) };
}

/** The rest of the days after the best matches, newest first, up to the room the matches left. */
function fillFromDays(found: Taken, held: HeldDays, limit: number): void {
  const rest = [...held.items.values()].filter((each) => !found.listed.has(each.line.id)).toSorted((a, b) => newestFirst(a.item, b.item));
  for (const each of rest) {
    if (found.matches.length >= limit) {
      return;
    }
    found.sensitive ||= each.sensitive;
    found.marked.push(each.item);
    found.matches.push({ kind: "item", item: each.line, how: "range" });
  }
}

interface HeldItem {
  readonly item: JournalItem;
  readonly line: JournalLine;
  readonly sensitive: boolean;
}

/** What the days of a search hold that the floors let through: the items by number, and the summaries by kind and key. */
interface HeldDays {
  readonly items: Map<number, HeldItem>;
  readonly summaries: Map<string, { readonly summary: JournalSummary; readonly sensitive: boolean }>;
}

/** The items of the days and the summaries that touch them, read once and held to the floors; the index then ranks among them only. */
async function heldInDays(
  source: JournalReadSource,
  policy: JournalPolicy,
  floors: Floors,
  range: NonNullable<JournalSearchInput["range"]>,
  signal: AbortSignal,
): Promise<HeldDays> {
  const items = new Map<number, HeldItem>();
  const summaries: HeldDays["summaries"] = new Map();
  let opened = 0;
  for (const day of await daysIn(source, range.from, range.to)) {
    if (opened >= MOST_OPENED) {
      break;
    }
    signal.throwIfAborted();
    const page = (await source.forDay(day)).items;
    opened += page.length;
    for (const item of page) {
      const through = await floored(item, floors, policy);
      if (through !== undefined) {
        items.set(itemSeq(item.id), { item, ...through });
      }
    }
  }
  await readSummaries(source, floors, range, summaries);
  return { items, summaries };
}

/** The summaries of days, weeks, months and years that touch the range, held to the floors, added to `into`. */
async function readSummaries(
  source: JournalReadSource,
  floors: Floors,
  range: NonNullable<JournalSearchInput["range"]>,
  into: HeldDays["summaries"],
): Promise<void> {
  for (const kind of ["day", "week", "month", "year"] as const) {
    const [low, high] = keysTouching(kind, range.from, range.to);
    for (const line of (await source.periodLines(kind, low, high)).slice(-MOST_SUMMARIES)) {
      const span = spanOfPeriod(kind, line.key);
      if ((range.from !== undefined && span.to < range.from) || (range.to !== undefined && span.from > range.to)) {
        continue;
      }
      const record = await source.period(kind, line.key);
      const through = record === undefined ? undefined : await flooredSummary(record, line.stale, floors);
      if (through !== undefined) {
        into.set(`${kind}:${line.key}`, through);
      }
    }
  }
}

/** What the best hits came to: the matches, what marks the reader, and whether one held a sensitive word. */
interface Taken {
  readonly matches: JournalMatch[];
  readonly marked: JournalItem[];
  /** What the summaries among the hits rest on (`restsOfPeriod`). */
  readonly rests: JournalSourceOrGroup[];
  readonly listed: Set<string>;
  sensitive: boolean;
}

/** The best `limit` hits of the index that the floors let through, an item or a summary of a period, each once. */
async function takeHits(
  source: JournalReadSource,
  policy: JournalPolicy,
  floors: Floors,
  ranked: JournalRanked,
  held: HeldDays | undefined,
  limit: number,
): Promise<Taken> {
  const taken: Taken = { matches: [], marked: [], rests: [], listed: new Set(), sensitive: false };
  for (const hit of ranked.hits) {
    if (taken.matches.length >= limit) {
      break;
    }
    if (hit.ref.kind === "item") {
      await takeItem(source, policy, floors, taken, hit.ref.seq, hit.how, held);
    } else {
      await takeSummary(source, floors, taken, hit.ref.period, hit.ref.key, hit.how, held);
    }
  }
  return taken;
}

async function takeItem(
  source: JournalReadSource,
  policy: JournalPolicy,
  floors: Floors,
  taken: Taken,
  seq: number,
  how: "meaning" | "words" | "both",
  held: HeldDays | undefined,
): Promise<void> {
  const found = held?.items.get(seq) ?? (await openItem(source, seq, floors, policy));
  if (found === undefined || taken.listed.has(found.line.id)) {
    return;
  }
  taken.listed.add(found.line.id);
  taken.sensitive ||= found.sensitive;
  taken.marked.push(found.item);
  taken.matches.push({ kind: "item", item: found.line, how });
}

async function takeSummary(
  source: JournalReadSource,
  floors: Floors,
  taken: Taken,
  period: PeriodKind,
  key: string,
  how: "meaning" | "words" | "both",
  held: HeldDays | undefined,
): Promise<void> {
  const row = `${period}:${key}`;
  const found = held?.summaries.get(row) ?? (await openSummary(source, period, key, floors));
  if (found === undefined || taken.listed.has(row)) {
    return;
  }
  taken.listed.add(row);
  taken.sensitive ||= found.sensitive;
  taken.rests.push(...(await restsOfPeriod(source, period, key)));
  taken.matches.push({ kind: "summary", summary: found.summary, how });
}

/** The days from `from` to `to` that hold items, any order: from the clear counts, bounded when a side is open. */
async function daysIn(source: JournalReadSource, from: string | undefined, to: string | undefined): Promise<string[]> {
  return (await source.counts(from ?? "0000-01-01", to ?? "9999-12-31")).filter((count) => count.count > 0).map((count) => count.day);
}

async function openItem(
  source: JournalReadSource,
  seq: number,
  floors: Floors,
  policy: Pick<JournalPolicy, "appName">,
): Promise<{ readonly item: JournalItem; readonly line: JournalLine; readonly sensitive: boolean } | undefined> {
  const item = await source.get(`i${seq}`);
  const through = item === undefined ? undefined : await floored(item, floors, policy);
  return item === undefined || through === undefined ? undefined : { item, ...through };
}

async function openSummary(
  source: JournalReadSource,
  kind: PeriodKind,
  key: string,
  floors: Floors,
): Promise<{ readonly summary: JournalSummary; readonly sensitive: boolean } | undefined> {
  const record = await source.period(kind, key);
  if (record === undefined) {
    return undefined;
  }
  const stale = (await source.periodLines(kind, key, key)).some((line) => line.key === key && line.stale);
  return await flooredSummary(record, stale, floors);
}
