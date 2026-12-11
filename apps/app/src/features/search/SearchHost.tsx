/**
 * Where the search lives: one layer over the whole app (the sidebar and the tabs under it), shown while `useSearchOpen` says so. Chat's
 * magnifier and the sidebar's field both only ask it to open (`useSearchOpen.getState().show()`), so there is the one search, wherever it is
 * asked from. An app that lists its own things in the sidebar may have a search of its own (nav/app-sidebar.ts `search`): its field asks for that
 * scope, and the layer then draws the app's screen, not the app's one search.
 */
import { useEffect } from "react";
import { useShell } from "@/nav/accessory/store";
import { useAppSidebar } from "@/nav/app-sidebar";
import { currentUrlTab } from "@/nav/url-tab";
import { useSearchOpen } from "../chat/search/open-search";
import { Search } from "./Search";

export function SearchHost() {
  const open = useSearchOpen((s) => s.open);
  const scope = useSearchOpen((s) => s.scope);
  const own = useAppSidebar(scope)?.search;
  const tab = useShell((s) => s.tab ?? currentUrlTab());
  // a scoped search belongs to the app that asked: a deep link or a key that moves to another tab puts it away, and one whose app has no search draws nothing
  const stale = open && scope !== null && (tab !== scope || !own);
  useEffect(() => {
    if (stale) useSearchOpen.getState().close();
  }, [stale]);
  if (!open || stale) return null;
  const close = useSearchOpen.getState().close;
  return own ? <own.Screen onClose={close} /> : <Search onClose={close} />;
}
