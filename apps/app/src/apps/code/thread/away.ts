import { useCallback, useEffect, useRef, useState } from "react";

import { freshBelow } from "@/features/chat/follow";

/**
 * Whether the reader is up the thread (the list reports it, ChatList `onPinnedChange`), and whether a row arrived at the foot since they left: what the jump-to-latest
 * circle shows. `newest` is the id of the newest row, which changes when something new comes in below.
 */
export function useAway(newest: string | undefined) {
  const [away, setAway] = useState(false);
  const [fresh, setFresh] = useState(false);
  const seen = useRef(newest);
  const onPinnedChange = useCallback((pinned: boolean) => setAway(!pinned), []);
  useEffect(() => {
    const grew = newest !== seen.current;
    seen.current = newest;
    setFresh((was) => freshBelow({ fresh: was, away, grew }));
  }, [newest, away]);
  return { away, fresh, onPinnedChange };
}
