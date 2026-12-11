/**
 * Which tab a sidebar follows. A sidebar on screen follows every switch; a closed one only a switch to or from a tab that keeps its own list in the sidebar
 * (Remote's sessions), so it holds the sidebar the open will show before the open starts, and a switch between the tabs that share the chats' sidebar costs it nothing.
 *
 * The phone's drawer slides on the UI thread the moment it opens, ahead of any commit from JS. A closed sidebar left on the tab it mounted with (a cold start
 * straight into Remote mounts it before the shell has set the tab, so that is none) drew the main sidebar and its apps list for as long as that commit took
 * (about a second in a busy build), then swapped to Remote's sessions. The sidebar used to follow the tab only while shown, to spare a closed one re-rendering its
 * whole list on every switch; that cost is what the filter here keeps.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { useShell } from "@/nav/accessory/store";
import { keepsOwnSidebar } from "@/nav/app-sidebar";
import type { AppId } from "@/nav/tabs";
import { currentUrlTab } from "@/nav/url-tab";

/** How long a sidebar that has been put away is still on screen, closing (SideDrawer's settle spring), in ms. */
const CLOSING = 900;

/** The one sidebar a tab draws: its own app's list, or (null) the chats'. */
const sidebarOf = (tab: AppId | null): AppId | null => (keepsOwnSidebar(tab) ? tab : null);

/** The tab a sidebar holds after the focused tab became `next`: `was` itself (the same value, so React draws nothing) when a closed sidebar would draw the same. */
export function followedTab(was: AppId | null, next: AppId | null, live: boolean): AppId | null {
  return live || sidebarOf(was) !== sidebarOf(next) ? next : was;
}

const focusedTab = (): AppId | null => useShell.getState().tab ?? currentUrlTab();

/** The tab a sidebar draws for: followed in full while it is on screen (`shown`, and while it closes), by the sidebar it draws when closed (above). */
export function useTabWhileShown(shown: boolean): AppId | null {
  const [showing, setShowing] = useState(shown);
  useEffect(() => {
    if (shown) {
      setShowing(true);
      return;
    }
    const t = setTimeout(() => setShowing(false), CLOSING);
    return () => clearTimeout(t);
  }, [shown]);
  const live = shown || showing;
  // before the shell's layout has set the store's tab (the sidebar mounts first, on a cold start), the URL's tab is the focused one: the Main chat row is lit
  // in the first frame, not a beat later (the glyph fades its selected ink in when `selected` changes after it mounts)
  const [tab, setTab] = useState(focusedTab);
  const liveNow = useRef(live);
  useLayoutEffect(() => {
    liveNow.current = live;
    // it catches up as it opens, on the switches a closed one let pass
    if (live) setTab(focusedTab());
  }, [live]);
  useLayoutEffect(() => {
    setTab((was) => followedTab(was, focusedTab(), liveNow.current));
    return useShell.subscribe((s) => setTab((was) => followedTab(was, s.tab ?? currentUrlTab(), liveNow.current)));
  }, []);
  return tab;
}
