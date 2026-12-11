/**
 * TabInsets: the safe area a tab's pages read on the iPhone's system bar, steady from the tab's first frame (./tab-bottom.ts has the rule and why).
 * nav/TabStack.tsx wraps every tab's stack in it but Chat's, which floats its composer on the bar by a rule of its own (./systemBar.ts `chatBarBottom`).
 *
 *   <TabInsets>{<Stack … />}</TabInsets>
 *
 * - Only the bottom is stood in for, and only until UIKit has told this tab its own inset once. After that the pages read UIKit's figure as it is.
 * - The value handed down is one object for as long as its four numbers hold, so UIKit's first word, when it agrees with the stand-in (it does on an
 *   iPhone whose bar has been measured before), draws nothing again: no page reads a new inset.
 * - Android, the web, an iPad and iOS below 26 draw SyloNav, whose shell hands each tab its insets itself (nav/TabScreens.tsx): there this is nothing.
 */
import { type ReactNode, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { initialWindowMetrics, SafeAreaInsetsContext, useSafeAreaInsets } from "react-native-safe-area-context";

import { NATIVE_TABS } from "./native-tabs";
import { systemBarBottom } from "./system-bar-bottom";
import { barFloor, hasBar, tabBottom } from "./tab-bottom";

/** The window's own bottom inset (the home indicator), under any bar: what a tab reads before UIKit has shown it. */
const WINDOW_BOTTOM = initialWindowMetrics?.insets.bottom ?? 0;

function SystemBarInsets({ children }: { children: ReactNode }) {
  const live = useSafeAreaInsets();
  const known = useSyncExternalStore(systemBarBottom.subscribe, systemBarBottom.get, systemBarBottom.get);
  const bar = hasBar(live.bottom, WINDOW_BOTTOM);
  // why set while rendering: the latch holds from the very render UIKit's inset arrives in, so no frame is drawn on the stand-in after it
  const [told, setTold] = useState(bar);
  if (bar && !told) setTold(true);
  // what this tab read is every other tab's stand-in until UIKit tells them too
  useEffect(() => {
    if (bar) systemBarBottom.saw(live.bottom);
  }, [bar, live.bottom]);
  const bottom = tabBottom({ safeBottom: live.bottom, told: told || bar, floor: barFloor(WINDOW_BOTTOM, known) });
  const { top, left, right } = live;
  const insets = useMemo(() => ({ top, left, right, bottom }), [top, left, right, bottom]);
  return <SafeAreaInsetsContext.Provider value={insets}>{children}</SafeAreaInsetsContext.Provider>;
}

function AsItIs({ children }: { children: ReactNode }) {
  return children;
}

/** Decided once, as the shell's own choice of bar is (./native-tabs.ts). */
export const TabInsets: (props: { children: ReactNode }) => ReactNode = NATIVE_TABS ? SystemBarInsets : AsItIs;
