/**
 * Reading further back (and, in a window around an old message, further on) as the person scrolls to the edge of what the chat shows: the pages
 * come from your Sylo's record one at a time (core/chat/history-reads.ts), a few rows before the edge is reached so they are there first. The
 * pure choice is `nextRead`, tested apart; `useScrollHistory` runs it as the visible rows change.
 */
import { useCallback, useEffect, useRef, useState } from "react";

import type { HistoryRequest } from "@/core/chat/store";

import { type ShownHistory, useHistoryView } from "./history-view";
import { liveChat } from "./live-chat";
import { useVisibleRead, type VisibleRows } from "./visible-rows";

/** The fewest rows from an edge at which a read begins: the page is on its way before the edge is reached (a screen of tall rows holds fewer than a screen of short ones). */
export const READ_AHEAD_ROWS = 8;
/** How many screens of rows from an edge a read begins, counted in the rows a screen shows now: a reader who flicks is not left waiting at the edge for the page. */
export const READ_AHEAD_SCREENS = 2;

/** How many rows from an edge a read begins, for a screen that shows `shown` rows: two screens of them, and never fewer than READ_AHEAD_ROWS. */
export function readAheadRows(shown: number): number {
  return Math.max(READ_AHEAD_ROWS, READ_AHEAD_SCREENS * shown);
}

/** How long the list keeps what is on screen in place after a page was added: the rows above are still being measured. */
export const KEEP_PLACE_MS = 150;
/** How long after the chat's first rows are on screen it begins to read further back: until then the list is still on its way to the end. */
export const SETTLE_MS = 1500;
/** How long a read your Sylo was too busy for waits before the same edge asks again. */
export const RETRY_MS = 3000;

type Row = { readonly id: string };

/**
 * What to read now, or null: the first rows are in view (earlier), or the last rows of a window (newer, only when `newerOk`), or a chat that holds
 * no message of its own, the main chat included (latest: whatever else it draws, cards and chips are not its messages), once per connection unless
 * something new comes of it; nothing while a page is on its way. The page read gives it a message to page back from.
 */
export function nextRead(
  rows: readonly Row[],
  visibleIds: readonly string[] | null,
  history: ShownHistory,
  thread: string | null,
  newerOk = true,
): HistoryRequest | null {
  // a chat of which no message is held (older than the sync's latest messages, the main chat's too: a day in side chats can push it out; it may
  // still draw cards): its newest page is read, with nothing on screen to wait for
  if (rows.length === 0 || history.bare) {
    return history.reading || history.windowed || history.opened.has(thread ?? "") ? null : thread === null ? { kind: "latest" } : { kind: "latest", thread };
  }
  if (visibleIds === null || rows.length === 0 || history.reading) return null;
  const visible = new Set(visibleIds);
  // within two screens of the edge, counted in the rows the screen shows now (one tall row on screen still reads eight rows ahead)
  const ahead = readAheadRows(visible.size);
  const nearStart = rows.slice(0, ahead).some((row) => visible.has(row.id));
  const nearEnd = history.windowed && rows.slice(-ahead).some((row) => visible.has(row.id));
  const more = history.windowed ? history.before : !history.exhausted.has(thread ?? "");
  if (nearStart && more) return thread === null ? { kind: "earlier" } : { kind: "earlier", thread };
  if (nearEnd && history.after && newerOk) return { kind: "newer" };
  return null;
}

/** Whether two reads are the same read: what the hook's effect asks depends on the kind and the thread. */
function sameRead(a: HistoryRequest | null, b: HistoryRequest | null): boolean {
  if (a === null || b === null) return a === b;
  return (
    a.kind === b.kind &&
    ("thread" in a ? a.thread : undefined) === ("thread" in b ? b.thread : undefined) &&
    ("seq" in a ? a.seq : 0) === ("seq" in b ? b.seq : 0)
  );
}

/**
 * Whether a chat's list has reached where it opens, so that its first rows in view are the person's doing: its last row has been in view, or it
 * opened somewhere else on purpose (where it was left, or a window around an old message). Until then the list is still on its way to the end,
 * and a page read above its first rows (with the place held against it) pinned it at the oldest rows instead.
 */
export function reachedOpening(rows: readonly Row[], visibleIds: readonly string[] | null, elsewhere: boolean): boolean {
  if (elsewhere) return true;
  const last = rows.at(-1);
  return last !== undefined && visibleIds !== null && visibleIds.includes(last.id);
}

/**
 * Reads further back as the first rows come into view. `busy` holds it back while something else (an opened message) is being placed. `placed`:
 * the chat opened where it was left, not at its end (see `reachedOpening`). `synced`: the connection's sync is over, so a chat with no row is one the
 * sync left out, not one still on its way.
 */
export function useScrollHistory(
  rows: readonly Row[],
  visible: VisibleRows,
  thread: string | null,
  busy: boolean,
  newerOk = true,
  placed = false,
  synced = true,
): void {
  const history = useHistoryView();
  // what this reads of the rows on screen, each drawn again only when it changes (./visible-rows.ts): not with each row a scroll brings in
  const atOpening = useVisibleRead(visible, (ids) => reachedOpening(rows, ids, placed || history.windowed));
  const shown = useVisibleRead(visible, (ids) => rows.length > 0 && ids !== null);
  const read = useVisibleRead(visible, (ids) => nextRead(rows, ids, history, thread, newerOk), sameRead);
  // once per chat shown: reset in the render that shows another one
  const [reached, setReached] = useState<{ thread: string | null; at: boolean }>({ thread, at: false });
  if (reached.thread !== thread) setReached({ thread, at: false });
  else if (!reached.at && atOpening) setReached({ thread, at: true });
  const arrived = reached.thread === thread && reached.at;
  const [again, setAgain] = useState(0);
  const waiting = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // the first rows are in view before the list has gone to the end: a page added above them then would leave it short of the end
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    setSettled(false);
    if (!shown) return;
    const timer = setTimeout(() => setSettled(true), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [shown, thread]);
  // the visible rows are read from a callback: the effect depends on what they make, not on each new array
  const empty = rows.length === 0 || history.bare;
  const edge = busy ? null : empty ? (synced ? read : null) : !settled || !arrived ? null : read;
  const kind = edge?.kind;
  // what an answer depends on: the page cursor (the rows at the two ends: a page added, or a window moved, changes them), the thread and edge, and
  // the connection (a read answered "offline" or "unsupported" can only come out differently on another one)
  const firstId = rows[0]?.id ?? "";
  const lastId = rows.at(-1)?.id ?? "";
  const rowCount = rows.length;
  const connection = history.connection;
  // The one rule: a read is asked once for what it depends on, and not again until one of those has changed. Each answer sets how long it holds:
  // while its read is out, and after it until the inputs change ("added" included: its rows are the change; "end", "gone", "unsupported" and
  // "offline" have nothing else that could be), or, for one the record was too busy for ("later"), until the pause is over. An answer never sets
  // state: an answer that comes at once (every one but a page) would re-run the effect in the microtask checkpoint of whatever input caused it.
  const held = useRef({ key: "", until: 0 });
  useEffect(() => {
    if (edge === null || kind === undefined) return;
    const key = `${thread ?? ""}|${kind}|${firstId}|${lastId}|${rowCount}|${connection}`;
    if (held.current.key === key && Date.now() < held.current.until) return;
    const chat = liveChat()?.chat;
    if (chat === undefined) return;
    held.current = { key, until: Number.POSITIVE_INFINITY };
    void chat.readHistory(edge).then((result) => {
      if (held.current.key !== key) return;
      if (result === "later") {
        // too busy right now: the same edge asks again after a pause, never in a loop
        held.current = { key, until: Date.now() + RETRY_MS };
        clearTimeout(waiting.current);
        // the pause is over when the timer says so, not when the clock agrees (a timer can fire a millisecond early): the hold is released here
        waiting.current = setTimeout(() => {
          if (held.current.key === key) held.current = { key, until: 0 };
          setAgain((n) => n + 1);
        }, RETRY_MS);
      }
      // anything else stays held (until: Infinity) until the key changes
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, firstId, lastId, rowCount, again, thread, connection, history.reading]);
  useEffect(() => () => clearTimeout(waiting.current), []);
}

/**
 * Whether the list holds the rows on screen in place against the rows being added above them: from the moment a page is asked for until its
 * rows are measured. Held longer, the list moves a frame late for each row it measures while the person scrolls.
 */
export function useKeepPlace(reading: boolean): boolean {
  const until = useRef(0);
  const was = useRef(false);
  const [, draw] = useState(0);
  if (reading) until.current = Number.POSITIVE_INFINITY;
  else if (was.current) until.current = Date.now() + KEEP_PLACE_MS;
  was.current = reading;
  useEffect(() => {
    if (reading) return;
    const timer = setTimeout(() => draw((n) => n + 1), KEEP_PLACE_MS + 50);
    return () => clearTimeout(timer);
  }, [reading]);
  return reading || Date.now() < until.current;
}

/**
 * Whether the rows after a window around an old message may be read. A message opened is brought up from where the list was; until the person
 * first touches the list it is still being put there, and the rows after the window are far off (measured on Android, the sample build: the
 * list sat at the window's last rows, so a page after it was read every two seconds with nobody touching it, 13 of them in 35 s, and the chat
 * drifted away from the message). Newer rows are read after the first touch of each window; `touch` is that touch.
 */
export function useNewerAfterTouch(windowed: boolean, placing: boolean): { newerOk: boolean; touch: () => void } {
  const [touched, setTouched] = useState(false);
  const was = useRef({ windowed: false, placing: false });
  useEffect(() => {
    // each opening starts again from no touch
    if ((windowed && !was.current.windowed) || (placing && !was.current.placing)) setTouched(false);
    was.current = { windowed, placing };
  }, [windowed, placing]);
  const touch = useCallback(() => setTouched(true), []);
  return { newerOk: touched || !windowed, touch };
}
