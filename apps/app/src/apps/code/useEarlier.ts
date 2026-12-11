/**
 * Reading the pages above a session's lines before the person gets to them. A session opens at its newest line; the page above is asked for when the
 * rows on screen are within about two screens of the first row held (`READ_AHEAD_SCREENS`), not when the top is touched, and the page after it is asked for
 * as soon as that one has entered the list (its rows measured, `busy` over) while the reader is still that near: a fast reader never waits at the top.
 * Nothing is asked for until the list has been at its end (`reachedOpening`: until then it is still on its way down, and its first rows being in view is
 * no one's doing) or opened where it was left (`placed`). One page at a time, a refused one waits `RETRY_AFTER_MS`, and the rows on screen stay where they
 * are while a page lands (`keepPlace`). No button anywhere: this is the only way history is read.
 */
import { useCallback, useEffect, useRef, useState } from "react";

import { READ_AHEAD_ROWS, reachedOpening, useKeepPlace } from "@/features/chat/scroll-history";

/** How long after a page that did not come the top asks for it again. */
export const RETRY_AFTER_MS = 3000;
/**
 * How long after a page has landed the next may be asked for: a frame or two, for the page's rows to go in. The next page's own landing is held by `keepPlace`
 * (and its rows by `useHeldRows`), so nothing more is waited for: a reader who outruns the pages is not made to wait between them.
 */
export const CHAIN_AFTER_MS = 50;
/** How far above the viewport the first row held may be before the page above is asked for, in screens (a screen is the rows in view). */
export const READ_AHEAD_SCREENS = 2;

/** The most rows a page is taken to hold when counting how far ahead to read: a page of one long reply's rows is not a reason to read at once on opening. */
export const MAX_PAGE_ROWS = 60;

type Row = { readonly id: string };

/**
 * Whether the rows in view are within `READ_AHEAD_SCREENS` of the first row: the number of rows above the viewport is at most that many screens' worth
 * of rows (and never fewer than `READ_AHEAD_ROWS`, for a screen of a few tall rows), and never fewer than a page: a page takes a round trip and a measure to
 * arrive (about 3 s on a phone, measured), which a flick crosses in under one second of two screens, so one page of rows is kept read above the reader.
 * Rows count, not pixels: a screen is as many rows as are in view, a page as many as the last one brought.
 */
export function nearTop(rows: readonly Row[], visibleIds: readonly string[], page = 0): boolean {
  if (rows.length === 0 || visibleIds.length === 0) return false;
  const visible = new Set(visibleIds);
  let first = -1;
  let inView = 0;
  for (let i = 0; i < rows.length; i += 1) {
    if (!visible.has((rows[i] as Row).id)) continue;
    if (first < 0) first = i;
    inView += 1;
  }
  return first >= 0 && first <= Math.max(READ_AHEAD_ROWS, READ_AHEAD_SCREENS * inView, Math.min(page, MAX_PAGE_ROWS));
}

/** Whether every row held is in view: the list does not fill its viewport, and a scroll can never bring the page above into reach. */
export function fillsNothing(rows: readonly Row[], visibleIds: readonly string[]): boolean {
  if (rows.length === 0 || visibleIds.length < rows.length) return false;
  const visible = new Set(visibleIds);
  return rows.every((row) => visible.has(row.id));
}

/** Whether a page above is to be read now: the reader is near the first rows, lines lie above them, and no page is on its way or being let in. */
export function wantsEarlier(rows: readonly Row[], visibleIds: readonly string[], hasEarlier: boolean, busy: boolean, page = 0): boolean {
  if (!hasEarlier || busy || rows.length === 0) return false;
  return nearTop(rows, visibleIds, page);
}

/** Whether it is time to ask: not before the rows of a page that landed are in place, and not just after one that did not come (a refused page is not asked for in a tight loop). */
export function timeToAsk(now: number, landedAt: number, failedAt: number): boolean {
  return now - landedAt >= CHAIN_AFTER_MS && now - failedAt >= RETRY_AFTER_MS;
}

export interface AheadFacts {
  readonly rows: readonly Row[];
  readonly visibleIds: readonly string[];
  readonly hasEarlier: boolean;
  /** A page is on its way (the store's), or has been read and is being measured off screen (`held`). */
  readonly busy: boolean;
  /** The list has been at its end, or opened where it was left. */
  readonly reached: boolean;
  /** The list opened where it was left, part way up. */
  readonly placed: boolean;
  /** The rows the last page brought (or the first page held): the reader is kept that far from the first row. */
  readonly page?: number;
  readonly now: number;
  readonly landedAt: number;
  readonly failedAt: number;
}

/**
 * The one decision, run when the rows in view change and again when a page has entered with the same rows in view: whether the list has reached where it
 * opens (once; until then nothing is asked), and whether the next page is asked for now.
 */
export function aheadStep(facts: AheadFacts): { readonly reached: boolean; readonly ask: boolean } {
  const reached = facts.reached || reachedOpening(facts.rows, facts.visibleIds, facts.placed);
  // every row held is on screen, so the list does not fill its viewport (and is at its end): the page above is asked for at once, and again as each lands
  // while it still does not fill, there being nothing to scroll to ask by
  if (fillsNothing(facts.rows, facts.visibleIds)) {
    const retryOk = facts.now - facts.failedAt >= RETRY_AFTER_MS;
    return { reached: true, ask: retryOk && facts.hasEarlier && !facts.busy };
  }
  if (!reached || !timeToAsk(facts.now, facts.landedAt, facts.failedAt)) return { reached, ask: false };
  return { reached, ask: wantsEarlier(facts.rows, facts.visibleIds, facts.hasEarlier, facts.busy, facts.page) };
}

export function useEarlier(
  rows: readonly Row[],
  opts: {
    readonly thread: string;
    readonly hasEarlier: boolean;
    readonly paging: boolean;
    readonly showEarlier: () => Promise<boolean>;
    /** The list opened where it was left, not at its end. */
    readonly placed?: boolean;
    /** A page that has been read is being measured off screen (`useHeldRows`): the next waits until it has entered. */
    readonly held?: boolean;
  },
): { readonly onVisibleIdsChange: (ids: string[]) => void; readonly keepPlace: boolean; readonly failing: boolean; readonly atTop: boolean } {
  const { thread, hasEarlier, paging, showEarlier, placed = false, held = false } = opts;
  const latest = useRef({ rows, hasEarlier, paging, showEarlier, placed, held });
  latest.current = { rows, hasEarlier, paging, showEarlier, placed, held };
  const reached = useRef<string | undefined>(undefined);
  const visible = useRef<readonly string[]>([]);
  const landedAt = useRef(0);
  const failedAt = useRef(0);
  const asking = useRef(false);
  // the rows a page brought, from the first row held changing: the reader is kept about a page from the first row
  const pageRows = useRef(0);
  const lastFirst = useRef<{ thread: string; id: string; at: number } | undefined>(undefined);
  const [again, setAgain] = useState(0);
  // the last page asked for did not come, and is asked for again shortly: what the thread says while it waits
  const [failing, setFailing] = useState(false);
  // the first row held is in view: the reader is at the top of what is read, where the thread says what it is doing about the page above
  const [atTop, setAtTop] = useState(false);
  // the list is at its end once, per session shown
  useEffect(() => {
    reached.current = undefined;
    visible.current = [];
    setFailing(false);
    setAtTop(false);
  }, [thread]);
  // a page that was being read has entered: the next is asked for once its rows are in place, without a new scroll
  const was = useRef(false);
  useEffect(() => {
    if (paging) {
      was.current = true;
      return;
    }
    if (!was.current) return;
    was.current = false;
    landedAt.current = Date.now();
    const t = setTimeout(() => setAgain((n) => n + 1), CHAIN_AFTER_MS + 20);
    return () => clearTimeout(t);
  }, [paging]);
  /** Asks for the next page when the reader is near the top: from a scroll, and again when a page has entered, the rows in view being the same ones. */
  const consider = useCallback(() => {
    const now = latest.current;
    const step = aheadStep({
      rows: now.rows,
      visibleIds: visible.current,
      hasEarlier: now.hasEarlier,
      busy: now.paging || now.held,
      reached: reached.current === thread,
      placed: now.placed,
      page: pageRows.current,
      now: Date.now(),
      landedAt: landedAt.current,
      failedAt: failedAt.current,
    });
    if (step.reached) reached.current = thread;
    // one ask at a time: a second one while a page is on its way is refused by the store, and that is no failed page
    if (!step.ask || asking.current) return;
    asking.current = true;
    // a read that throws is a page that did not come, and never leaves `asking` set
    void now
      .showEarlier()
      .catch(() => false)
      .then((added) => {
        // a page that did not come is said at the top until it does
        setFailing(!added);
        asking.current = false;
        if (added) {
          // the page is in: the rows are measured and placed (the hold) before the next is asked for, from here whatever the render has shown yet
          landedAt.current = Date.now();
          setTimeout(() => setAgain((n) => n + 1), CHAIN_AFTER_MS + 20);
          return;
        }
        // a page that did not come (it failed, or reached no further up) is not asked for again at once
        failedAt.current = Date.now();
        setTimeout(() => setAgain((n) => n + 1), RETRY_AFTER_MS + 20);
      });
  }, [thread]);
  const onVisibleIdsChange = useCallback(
    (ids: string[]) => {
      visible.current = ids;
      const first = latest.current.rows[0]?.id;
      setAtTop(first !== undefined && ids.includes(first));
      consider();
    },
    [consider],
  );
  // a page has entered the list (the first row is another, or the hold is over), and the reader is still near the top: the next page, without a new scroll
  const firstId = rows[0]?.id;
  // a page entered above the row that was first: its rows are the page; the first rows held (the newest page) are one too
  if (firstId !== undefined && lastFirst.current?.id !== firstId) {
    const was = lastFirst.current;
    const above = was !== undefined && was.thread === thread ? rows.findIndex((row) => row.id === was.id) : -1;
    pageRows.current = above > 0 ? above : was?.thread === thread ? pageRows.current : rows.length;
    lastFirst.current = { thread, id: firstId, at: rows.length };
  }
  useEffect(() => {
    consider();
  }, [consider, firstId, held, hasEarlier, again]);
  // the chat's own hold, from the moment a page is asked for until the last of its rows is measured and the hold's tail (`KEEP_PLACE_MS`) has run out: the
  // tail starts when `held` ends, not when `paging` does, a page being measured off screen a long while after it was read
  const keepPlace = useKeepPlace(paging || held);
  return { onVisibleIdsChange, keepPlace, failing: failing && hasEarlier, atTop };
}
