/**
 * A group's rows as its list draws them, worked out from what the group holds and nothing else: its messages and what of the person's own waits, each with
 * the time over a stretch, the room above it, who wrote the run it begins, which bubble keeps its tail and what stands under an own message. A run is one
 * person's, so the name over it changes with the sender. A row that draws as it did is the very object it was (`createGroupRows`, group-rows.test.ts).
 */
import { encodeBase64url } from "@sylo/protocol/base64url";

import type { GroupEvent, GroupLine, OpenGroupView, OwnState } from "@/core/chats/face";
import { gapOfRun } from "@/features/chat/row-gap";
import { stampsBefore } from "@/features/chat/stamps";
import type { UserItem } from "@/features/chat/store";
import { stretchTime } from "./chat-words";

/** The message a message answers, as far as this phone has it. */
export interface GroupAnswered {
  readonly key: string;
  /** Who wrote it, where this phone holds it. */
  readonly from?: string;
  readonly mine: boolean;
  /** Its words, where it is here with them. */
  readonly words?: string;
}

/** A message with its words. `from` is the sender's account; the person's own say `mine`. */
export interface GroupWordsRow {
  readonly is: "words";
  readonly key: string;
  readonly from: string;
  readonly mine: boolean;
  readonly at: number;
  readonly words: string;
  /** Whom it mentions, by account. */
  readonly mentions: readonly string[];
  readonly answers?: GroupAnswered;
  /** For the person's own alone: on its way, waiting, "Sent" under the newest, or "Not sent". */
  readonly state?: OwnState;
  /** Its log number, for the read mark: none for one of the person's own that hasn't gone. */
  readonly seq?: number;
}

/**
 * What stands in a message's place: `later` can't be checked yet, `unchecked` couldn't be, `update` a newer app reads it, `unopened` this phone has no key
 * for it, `removed` its sender took it back, and `blocked` it is from someone the person blocked, folded (rule 51).
 */
export interface GroupPlaceRow {
  readonly is: "later" | "unchecked" | "update" | "unopened" | "removed" | "blocked";
  readonly key: string;
  readonly from: string;
  readonly mine: boolean;
  readonly at: number;
  readonly seq?: number;
}

/** A quiet line: `gone`, the sender's account was purged, said once for their messages this phone hasn't got (rule 49). */
export interface GroupQuietRow {
  readonly is: "gone";
  readonly key: string;
  readonly from: string;
  readonly mine: false;
  readonly seq?: number;
}

/** Who came, went or changed something (`event`), a quiet line between the messages it came between. */
export interface GroupEventRow {
  readonly is: "event";
  readonly key: string;
  readonly from: string;
  readonly mine: false;
  readonly event: GroupEvent;
  readonly seq?: undefined;
}

export type GroupRow = GroupWordsRow | GroupPlaceRow | GroupQuietRow | GroupEventRow;

/** The sendsNot that hold what is written until it can go by itself. */
const HOLDS: ReadonlySet<OpenGroupView["sendsNot"]> = new Set(["note", "line", "waits"]);

/** An answer's key: the message's id, as the group names its messages. */
const answerKey = (reply: Uint8Array): string => encodeBase64url(reply);

/** A line as a row, with the answered message found among the lines. */
function rowOf(line: GroupLine, byKey: ReadonlyMap<string, GroupLine>): GroupRow {
  const base = { key: line.key, from: line.from, mine: line.mine, at: line.at, seq: line.seq };
  if (line.blocked === true && !line.mine) return { ...base, is: "blocked" };
  const { shown } = line;
  switch (shown.as) {
    case "words": {
      const answered = shown.reply === undefined ? undefined : byKey.get(answerKey(shown.reply));
      const answers: GroupAnswered | undefined =
        shown.reply === undefined
          ? undefined
          : answered === undefined
            ? { key: answerKey(shown.reply), mine: false }
            : {
                key: answered.key,
                from: answered.from,
                mine: answered.mine,
                // a message from someone blocked, or taken back, isn't shown in an answer either
                ...(answered.shown.as === "words" && answered.blocked !== true ? { words: answered.shown.words } : {}),
              };
      return { ...base, is: "words", words: shown.words, mentions: shown.mentions, ...(answers === undefined ? {} : { answers }) };
    }
    case "unopened":
    case "unchecked":
    case "later":
    case "removed":
      return { ...base, is: shown.as };
    case "unknown":
      return { ...base, is: "update" };
    case "gone":
      return { key: line.key, from: line.from, mine: false, seq: line.seq, is: "gone" };
  }
}

const eventRow = (event: GroupEvent): GroupEventRow => ({ is: "event", key: `event:${event.n}`, from: event.by, mine: false, event });

/**
 * The group's rows, oldest first: its messages with who came, went or changed something between them (an entry stands before the messages signed after
 * it), then the person's own that wait, with "Sent" under the newest own one that went while nothing waits.
 */
export function groupRows(
  view: Pick<OpenGroupView, "lines" | "waiting" | "isOffline" | "sendsNot"> & { readonly events?: OpenGroupView["events"] },
  me = "",
): readonly GroupRow[] {
  const byKey = new Map(view.lines.map((line) => [line.key, line]));
  const goneSaid = new Set<string>();
  const rows: GroupRow[] = [];
  const events = [...(view.events ?? [])].sort((one, two) => one.n - two.n);
  let nextEvent = 0;
  for (const line of view.lines) {
    while (nextEvent < events.length && (events[nextEvent] as GroupEvent).n <= line.log) {
      rows.push(eventRow(events[nextEvent] as GroupEvent));
      nextEvent += 1;
    }
    const row = rowOf(line, byKey);
    if (row.is === "gone") {
      // once for all of that member's messages this phone hasn't got
      if (goneSaid.has(row.from)) continue;
      goneSaid.add(row.from);
    }
    rows.push(row);
  }
  for (; nextEvent < events.length; nextEvent += 1) {
    rows.push(eventRow(events[nextEvent] as GroupEvent));
  }
  const listed = new Set(rows.map((row) => row.key));
  const waiting = view.waiting.filter((each) => !listed.has(each.key));
  if (waiting.length === 0) {
    const newest = rows.findLastIndex((row) => row.mine && row.is === "words");
    const isNewestOwn = newest >= 0 && !rows.slice(newest + 1).some((row) => row.mine);
    if (isNewestOwn) rows[newest] = { ...(rows[newest] as GroupWordsRow), state: "sent" };
  }
  const holds = view.isOffline || HOLDS.has(view.sendsNot);
  for (const each of waiting) {
    rows.push({
      is: "words",
      key: each.key,
      from: me,
      mine: true,
      at: each.at,
      words: each.words,
      mentions: each.mentions,
      state: each.failed !== undefined ? "failed" : holds ? "waiting" : "sending",
    });
  }
  return rows;
}

/** A row of the group, in the shape the shared list takes: it reads the id, and the words for the height it guesses. */
export interface GroupItem extends UserItem {
  readonly row: GroupRow;
}

/** The same row with everything around it. */
export interface GroupLaid extends GroupItem {
  /** The time over it, where it begins a stretch. */
  readonly stamp: string | undefined;
  /** The room above it (pt), none above the first. */
  readonly gap: number;
  readonly isFirst: boolean;
  /** It begins a run of someone else's: their name and face stand over it. Never over a folded message. */
  readonly who: boolean;
  /** It is the last bubble of its run: the tail corner is its alone. */
  readonly tail: boolean;
  /** What became of it is said under it. */
  readonly under: boolean;
}

const atOf = (row: GroupRow): number | undefined => ("at" in row ? row.at : undefined);
const stateOf = (row: GroupRow | undefined): OwnState | undefined => (row?.is === "words" ? row.state : undefined);
export const isQuietRow = (row: GroupRow): row is GroupQuietRow | GroupEventRow => row.is === "gone" || row.is === "event";

/** Whether the state of `row` is said under it: of several that wait one after another, under the last alone; each that didn't go says so itself. */
function saysUnder(row: GroupRow, next: GroupRow | undefined): boolean {
  const state = stateOf(row);
  if (state === undefined || state === "sending") return false;
  return state === "failed" || state !== stateOf(next);
}

function timeBefore(rows: readonly GroupItem[], index: number): number | undefined {
  for (let at = index - 1; at >= 0; at -= 1) {
    const time = atOf((rows[at] as GroupItem).row);
    if (time !== undefined) return time;
  }
  return undefined;
}

/** Whether `next` goes on with the run `row` is in: one person's messages, nothing said between them. */
function goesOn(row: GroupRow, next: GroupRow | undefined, before: number | undefined): boolean {
  if (next === undefined || isQuietRow(row) || isQuietRow(next) || row.mine !== next.mine || saysUnder(row, next)) return false;
  if (!row.mine && row.from !== next.from) return false;
  return !stampsBefore(before, atOf(next) ?? 0);
}

/** One row with the rows around it, `now` for the day in its time. */
export function layGroupRow(rows: readonly GroupItem[], index: number, now: number): GroupLaid {
  const item = rows[index] as GroupItem;
  const { row } = item;
  const at = atOf(row);
  const before = timeBefore(rows, index);
  const above = rows[index - 1]?.row;
  const next = rows[index + 1]?.row;
  const stamp = at !== undefined && stampsBefore(before, at) ? stretchTime(at, now, before) : undefined;
  const continues = above !== undefined && goesOn(above, row, before);
  return {
    ...item,
    stamp,
    gap: above === undefined ? 0 : gapOfRun(continues),
    isFirst: above === undefined,
    // a folded message names nobody over it: it says only that it is from someone blocked
    who: !row.mine && !isQuietRow(row) && row.is !== "blocked" && !continues,
    tail: !goesOn(row, next, at ?? before),
    under: saysUnder(row, next),
  };
}

function sameRow(a: GroupRow, b: GroupRow): boolean {
  if (a === b) return true;
  if (a.is !== b.is || a.key !== b.key || a.mine !== b.mine || a.from !== b.from || atOf(a) !== atOf(b) || a.seq !== b.seq) return false;
  if (a.is === "event" && b.is === "event") {
    return a.event.kind === b.event.kind && a.event.by === b.event.by && a.event.of === b.event.of;
  }
  if (a.is === "words" && b.is === "words") {
    return (
      a.words === b.words &&
      a.state === b.state &&
      a.mentions.join() === b.mentions.join() &&
      a.answers?.key === b.answers?.key &&
      a.answers?.words === b.answers?.words &&
      a.answers?.from === b.answers?.from
    );
  }
  return true;
}

export interface GroupRowsCache {
  items(rows: readonly GroupRow[]): GroupItem[];
  lay(items: readonly GroupItem[], now: number): GroupLaid[];
}

export function createGroupRows(): GroupRowsCache {
  let known = new Map<string, GroupItem>();
  let laid = new Map<string, GroupLaid>();
  return {
    items(rows) {
      const next = new Map<string, GroupItem>();
      const items = rows.map((row) => {
        const was = known.get(row.key);
        const item =
          was !== undefined && sameRow(was.row, row)
            ? was
            : ({ kind: "user", id: row.key, text: row.is === "words" ? row.words : "", at: atOf(row) ?? 0, row } satisfies GroupItem);
        next.set(row.key, item);
        return item;
      });
      known = next;
      return items;
    },
    lay(items, now) {
      const next = new Map<string, GroupLaid>();
      const rows = items.map((item, index) => {
        const fresh = layGroupRow(items, index, now);
        const was = laid.get(item.id);
        const isSame =
          was !== undefined &&
          was.row === fresh.row &&
          was.stamp === fresh.stamp &&
          was.gap === fresh.gap &&
          was.isFirst === fresh.isFirst &&
          was.who === fresh.who &&
          was.tail === fresh.tail &&
          was.under === fresh.under;
        const row = isSame ? was : fresh;
        next.set(item.id, row);
        return row;
      });
      laid = next;
      return rows;
    },
  };
}

/** The newest message on the screen that isn't the person's own: what the read mark moves to, if it is further than what was said. */
export function newestSeenSeq(rows: readonly GroupRow[], visible: readonly string[], said: number | undefined): number | undefined {
  const shown = new Set(visible);
  let newest: number | undefined;
  for (const row of rows) {
    if (row.seq === undefined || !shown.has(row.key)) continue;
    if (newest === undefined || row.seq > newest) newest = row.seq;
  }
  return newest !== undefined && (said === undefined || newest > said) ? newest : undefined;
}
