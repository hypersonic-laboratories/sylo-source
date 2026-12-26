/**
 * Going to the message an answer is to, as the chat with your Sylo opens one (features/chat/open-message-host): a jump and not a scroll, since the rows a scroll
 * would pass are only guessed at until they are drawn; aimed again once the rows around it are measured; and the message is tinted for a moment. One further
 * back than the chat holds takes the person to its first row, where older messages come in.
 */
import { type RefObject, useCallback, useEffect, useRef } from "react";

import { useReducedMotion } from "@/design";
import type { ChatListHandle } from "@/features/chat/follow-pin";
import { clearMark, startMark } from "@/features/chat/open-message-mark";

type Row = { readonly id: string };

/** How far under the header the message rests (pt): the lines before it show too. */
const REST_BELOW = 120;
/** When it is aimed at again (ms), as the rows around it are drawn: a list that still follows its end goes back there once, and is left alone after. */
const AGAIN_MS = [120, 380, 650, 1200] as const;

/** Where a jump to `key` goes: its row, the first row where it is further back than the chat holds, and nowhere when there is no such message. */
export function jumpTarget(rows: readonly Row[], key: string, hasMore: boolean): { readonly index: number; readonly isIt: boolean } | undefined {
  const index = rows.findIndex((row) => row.id === key);
  if (index >= 0) return { index, isIt: true };
  return hasMore && rows.length > 0 ? { index: 0, isIt: false } : undefined;
}

export function useJump(
  list: RefObject<ChatListHandle | null>,
  rows: RefObject<readonly Row[]>,
  facts: { readonly hasMore: boolean; readonly headerH: number },
): { readonly goTo: (key: string) => void /** The person has the list: it is not aimed again. */; readonly stop: () => void } {
  const reduced = useReducedMotion();
  // read as it goes, so `goTo` is the same function for the chat's whole life: every row has it
  const latest = useRef(facts);
  latest.current = facts;
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const stop = useCallback(() => {
    for (const timer of timers.current) clearTimeout(timer);
    timers.current = [];
  }, []);
  useEffect(
    () => () => {
      stop();
      clearMark();
    },
    [stop],
  );
  const goTo = useCallback(
    (key: string) => {
      stop();
      const aim = () => {
        const { hasMore, headerH } = latest.current;
        // found again each time: a message that came in meanwhile moves nothing, a page of older ones moves every row
        const target = jumpTarget(rows.current, key, hasMore);
        if (target !== undefined) void list.current?.scrollToIndex({ index: target.index, viewOffset: headerH + REST_BELOW, viewPosition: 0, animated: false });
        return target;
      };
      if (aim()?.isIt !== true) return;
      startMark(key, undefined, reduced);
      timers.current = AGAIN_MS.map((after) => setTimeout(aim, after));
    },
    [stop, list, rows, reduced],
  );
  return { goTo, stop };
}
