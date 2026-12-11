/**
 * What the list is handed: each row with what its look depends on (the room above it, the time over it, whether it ends its speaker's run, the message item the
 * chat's bubble draws from), made once per row and kept while it says the same. The list draws a cell when its object is another one, so a block that arrives
 * draws the row it changed and no other. Newest first, as the inverted list reads it.
 */
import type { AttachmentRef } from "@sylo/protocol/client/attachments";

import { ROW_GAP } from "@/features/chat/row-gap";
import { stampLabel, stampsBefore } from "@/features/chat/stamps";
import type { ChatItem, UserItem } from "@/features/chat/store";
import { refOfAtt } from "../data/blobs";
import { deepEqual } from "../data/deepEqual";
import type { Att, Row } from "../data/rows";

export interface ListItem {
  readonly id: string;
  readonly row: Row;
  /** The chat's message for a person's own row. */
  readonly item: UserItem | undefined;
  /** The room above the row (pt) before a time is counted, whether anything is above it, the time over it, and whether its bubble ends its speaker's run (keeps its tail corner). */
  readonly top: number;
  readonly first: boolean;
  readonly stamp: string | null;
  readonly tail: boolean;
  /** The pictures and files on the row, as the tiles read them. */
  readonly atts: readonly { readonly ref: AttachmentRef; readonly att: Att }[];
  /** The emoji the person gave a reply of the session's, kept on this device. */
  readonly reaction?: string | undefined;
  /**
   * For a message another session sent: the run of them it stands in (the ones with nothing between them). The run's first row holds them all and draws them as one
   * line; the others (`[]`) draw nothing.
   */
  readonly peers?: readonly PeerMessage[] | undefined;
}

export type PeerMessage = Extract<Row, { kind: "peer" }>;

/**
 * The run of other sessions' messages `rows[i]` opens (itself and every one straight after it), none for a row inside a run, undefined for any other row. A row
 * with a time over it (`stamps`) opens a run of its own, so a fold never takes a time out of the thread.
 */
function peerRunAt(rows: readonly Row[], stamps: readonly (string | null)[], i: number): readonly PeerMessage[] | undefined {
  const row = rows[i] as Row;
  if (row.kind !== "peer") return undefined;
  if (rows[i - 1]?.kind === "peer" && stamps[i] === null) return NO_PEERS;
  const run: PeerMessage[] = [row];
  for (let n = i + 1; n < rows.length; n++) {
    const next = rows[n] as Row;
    if (next.kind !== "peer" || stamps[n] !== null) break;
    run.push(next);
  }
  return run;
}
const NO_PEERS: readonly PeerMessage[] = [];
const samePeers = (a: readonly PeerMessage[] | undefined, b: readonly PeerMessage[] | undefined): boolean =>
  a === b || (a !== undefined && b !== undefined && a.length === b.length && a.every((row, n) => row === b[n]));

const timeOf = (row: Row): number => {
  const ts = "ts" in row ? row.ts : undefined;
  const t = ts ? Date.parse(ts) : Number.NaN;
  return Number.isFinite(t) ? t : 0;
};

const speakerOf = (row: Row): string => (row.kind === "user" || row.kind === "assistant" ? row.kind : row.id);

/** The chat's message for a row of the person's: what `UserBubble` draws from. */
export function userItemOf(row: Extract<Row, { kind: "user" }>, at: number, refs: readonly AttachmentRef[], receipt?: "sent" | "delivered" | "read"): UserItem {
  return {
    kind: "user",
    id: row.id,
    text: row.text,
    at,
    ...(refs.length ? { attachments: refs } : null),
    ...(row.bySylo ? { bySylo: {} } : null),
    ...(row.pending && !row.held && row.receipt !== "delivered" ? { delivery: row.failed ? ("not_sent" as const) : ("sending" as const) } : null),
    ...(row.doubt ? { doubt: { how: row.doubt, ...(row.doubtSince === undefined ? {} : { since: row.doubtSince }) } } : null),
    ...(receipt ? { receipt } : null),
  };
}

const RANK = { sent: 0, delivered: 1, read: 2 } as const;

/**
 * The receipt of the person's newest message, and of no other (RS marked the newest user message always). Refused, held, doubted, Sylo's own and not-yet-taken
 * messages have none: their foot says more. A message the session holds behind its turn is Delivered. Otherwise it is what the computer said, at least Delivered once
 * it has landed, and Read once any session row (words, a tool or a step) follows it, whether or not the computer has said so. A receipt never goes down.
 */
function receiptOfNewest(rows: readonly Row[]): { at: number; receipt: "sent" | "delivered" | "read" } | undefined {
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i] as Row;
    if (row.kind !== "user") continue;
    if ((row.pending && row.receipt !== "delivered") || row.failed || row.held || row.bySylo || row.doubt) return undefined;
    if (row.queued) return { at: i, receipt: "delivered" };
    // a landed row is at least Delivered, whatever the computer last said of it
    let best: "sent" | "delivered" | "read" = row.receipt === undefined || RANK[row.receipt] < RANK.delivered ? "delivered" : row.receipt;
    const answered = rows.slice(i + 1).some((r) => r.kind === "assistant" || r.kind === "steps");
    if (answered && !row.pending && RANK[best] < RANK.read) best = "read";
    return { at: i, receipt: best };
  }
  return undefined;
}

const placeholders = new WeakMap<ListItem, ChatItem>();

/**
 * A row as the thread's store holds it, so the chat's bubbles can find their neighbours: a person's row is its message, any other breaks the run. One object per
 * list item, so a frame that changes one row hands the store the same objects for every other (the chat's list pipeline keeps its arrays on identity).
 */
export function chatItemOf(l: ListItem): ChatItem {
  if (l.item) return l.item;
  let held = placeholders.get(l);
  if (held === undefined) {
    // the bubbles read only the kind, the words, the steps and the cards of a neighbour; a row of another kind is an empty reply, which ends a run
    held = {
      kind: "assistant",
      id: l.id,
      trigger: "message",
      startedAt: 0,
      firstEventAt: null,
      steps: [],
      text: "",
      textAt: 0,
      textDone: true,
      phase: "done",
      completedAt: null,
    } as unknown as ChatItem;
    placeholders.set(l, held);
  }
  return held;
}

/**
 * The rows, chronological, as list items, newest first. `held` is the last build: an item whose row, room, time, tail and pictures are the same is the one held.
 */
export function listItemsOf(
  rows: readonly Row[],
  held: ReadonlyMap<string, ListItem>,
  now: number,
  atOf: (id: string) => number,
  reacted?: Readonly<Record<string, string>>,
): ListItem[] {
  const out: ListItem[] = [];
  const newest = receiptOfNewest(rows);
  // the time over each row, known for all of them before any is made: a run of other sessions' messages ends where a time stands (peerRunAt)
  const stamps: (string | null)[] = [];
  let lastTime = 0;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i] as Row;
    const at = timeOf(row) || atOf(row.id);
    stamps.push(i > 0 && row.kind === "notice" ? null : stampsBefore(lastTime || undefined, at) ? stampLabel(at, now) : null);
    if (at > 0 && row.kind !== "notice") lastTime = at;
  }
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i] as Row;
    const prev = rows[i - 1];
    const next = rows[i + 1];
    const at = timeOf(row) || atOf(row.id);
    const stamp = stamps[i] ?? null;
    const runs = prev !== undefined && speakerOf(prev) === speakerOf(row) && (row.kind === "user" || row.kind === "assistant") && !stamp;
    const gap = prev === undefined ? 0 : runs ? ROW_GAP.run : ROW_GAP.break;
    const top = gap;
    const first = prev === undefined;
    const nextAt = next === undefined ? 0 : timeOf(next) || atOf(next.id);
    const nextStamp = next !== undefined && next.kind !== "notice" && stampsBefore(at, nextAt);
    const tail = next === undefined || speakerOf(next) !== speakerOf(row) || nextStamp || (row.kind === "user" && !!row.failed);
    const atts =
      row.kind === "user"
        ? (row.atts ?? []).map((att, n) => ({ ref: refOfAtt(att, row.id, n), att }))
        : row.kind === "steps"
          ? // named by their step, so a result that lands late never renumbers the pictures above it
            row.steps.flatMap((s) => (s.atts ?? []).map((att, n) => ({ ref: refOfAtt(att, s.id, n), att })))
          : [];
    const receipt = newest?.at === i && row.kind === "user" ? newest.receipt : undefined;
    const reaction = row.kind === "assistant" ? reacted?.[row.id] : undefined;
    const peers = peerRunAt(rows, stamps, i);
    const was = held.get(row.id);
    const same =
      was !== undefined &&
      was.row === row &&
      was.top === top &&
      was.first === first &&
      was.stamp === stamp &&
      was.tail === tail &&
      was.item?.receipt === receipt &&
      was.reaction === reaction &&
      samePeers(was.peers, peers) &&
      (atts.length === 0 ? was.atts.length === 0 : deepEqual(was.atts, atts));
    if (same) {
      out.push(was);
      continue;
    }
    const item =
      row.kind === "user"
        ? userItemOf(
            row,
            at,
            atts.map((a) => a.ref),
            receipt,
          )
        : undefined;
    out.push({ id: row.id, row, item, top, first, stamp, tail, atts, reaction, ...(peers ? { peers } : null) });
  }
  return out.reverse();
}
