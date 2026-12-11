import { type RefObject, useEffect } from "react";

import { registerScrollTop } from "./scroll-top";
import type { TabId } from "./tab-table";

/**
 * A tab's screen: a press on the tab you are on, at its own page, scrolls this to the top (./scroll-top.ts). `enabled`: false while the
 * scroll view is kept but out of sight (a tab's segment that is not showing), so the one in front is the one scrolled.
 */
export function useScrollTop(tab: TabId, ref: RefObject<{ scrollTo: (o: { y: number; animated: boolean }) => void } | null>, enabled = true) {
  useEffect(() => (enabled ? registerScrollTop(tab, () => ref.current?.scrollTo({ y: 0, animated: true })) : undefined), [tab, ref, enabled]);
}
