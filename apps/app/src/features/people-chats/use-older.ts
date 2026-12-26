/**
 * Older messages, asked for before the person reaches them: a page at a time, when the first row held is within two screens of what is in view, and not before
 * the chat has been at its newest message for a moment (until then its first rows are in view on the way down, which is no one's doing). A page that didn't come
 * is asked for again after a pause. Where the list stands while a page goes in is the shared list's (features/chat/held-rows).
 */
import { useCallback, useEffect, useRef } from "react";

import type { OneChatView } from "@/core/chats/face";
import { RETRY_MS, reachedOpening, readAheadRows, SETTLE_MS } from "@/features/chat/scroll-history";

type Row = { readonly id: string };

/** Whether the first row held is near enough to what is in view for the page above it to be asked for. */
export function isNearTop(rows: readonly Row[], visible: readonly string[]): boolean {
  if (visible.length === 0) return false;
  const inView = new Set(visible);
  return rows.slice(0, readAheadRows(inView.size)).some((row) => inView.has(row.id));
}

export interface OlderFacts {
  readonly rows: readonly Row[];
  readonly before: OneChatView["before"];
  /** A page that came is being measured, off the screen. */
  readonly isHeld: boolean;
}

/** What decides when to ask, apart from the screen: `consider` runs as the rows in view change, and again when anything it stands on did. */
export function createOlder(ask: () => void, clock: () => number = Date.now) {
  let visible: readonly string[] = [];
  let isReached = false;
  let shownAt: number | undefined;
  let asked: { readonly first: string | undefined; readonly at: number } | undefined;
  return {
    see(ids: readonly string[]) {
      visible = ids;
      if (ids.length > 0) shownAt ??= clock();
    },
    /** True when it asked. */
    consider({ rows, before, isHeld }: OlderFacts): boolean {
      isReached ||= reachedOpening(rows, visible, false);
      if (!isReached || shownAt === undefined || clock() - shownAt < SETTLE_MS || before !== "more" || isHeld || !isNearTop(rows, visible)) return false;
      const first = rows[0]?.id;
      // the same first row as when it was last asked: that page didn't come
      if (asked !== undefined && asked.first === first && clock() - asked.at < RETRY_MS) return false;
      asked = { first, at: clock() };
      ask();
      return true;
    },
  };
}

export function useOlder(older: () => void, facts: OlderFacts): (ids: readonly string[]) => void {
  const ask = useRef(older);
  ask.current = older;
  const latest = useRef(facts);
  latest.current = facts;
  const reading = useRef<ReturnType<typeof createOlder> | undefined>(undefined);
  reading.current ??= createOlder(() => ask.current());
  const retry = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const consider = useCallback(() => {
    if (reading.current?.consider(latest.current) !== true) return;
    clearTimeout(retry.current);
    retry.current = setTimeout(consider, RETRY_MS);
  }, []);
  const { before, isHeld } = facts;
  const first = facts.rows[0]?.id;
  // any of these changed with the same rows in view: a page landed, or was measured
  useEffect(consider, [consider, before, isHeld, first]);
  const opening = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(
    () => () => {
      clearTimeout(retry.current);
      clearTimeout(opening.current);
    },
    [],
  );
  return useCallback(
    (ids) => {
      reading.current?.see(ids);
      // rows at rest bring no other call: the opening's end is one
      if (ids.length > 0) opening.current ??= setTimeout(consider, SETTLE_MS + 20);
      consider();
    },
    [consider],
  );
}
