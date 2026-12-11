/**
 * How many times the layout has changed (the window's width or the system text size), as a number that only goes up. The rule and its reasons are in
 * ../../metro/layout-epoch-core.js; the one count of the app is made in ../../metro/layout-epoch-source.js, which the Android Text stand-in reads too.
 * Anything that must act "once per change" (a list measuring its rows again, a native text told to lay out again) follows this and not the width or
 * the text size: those are values, and 1.0 -> 2.0 -> 1.0 seen at once is the value it was.
 */
import { useSyncExternalStore } from "react";

import { createLayoutEpoch, TRAILING_BUMP_MS, WEB_SETTLE_MS } from "../../metro/layout-epoch-core";
import { getLayoutEpoch, subscribeLayoutEpoch } from "../../metro/layout-epoch-source";

export type { LayoutEpoch, LayoutEpochSource, LayoutWindow } from "../../metro/layout-epoch-core";
export { createLayoutEpoch, getLayoutEpoch, subscribeLayoutEpoch, TRAILING_BUMP_MS, WEB_SETTLE_MS };

/** The layout count now, drawn again at every change (rotation, the system text size); on the web once per settled resize. */
export function useLayoutEpoch(): number {
  return useSyncExternalStore(subscribeLayoutEpoch, getLayoutEpoch, getLayoutEpoch);
}
