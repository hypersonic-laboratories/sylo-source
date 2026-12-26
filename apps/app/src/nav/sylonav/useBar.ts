/**
 * The bar's behaviour, once for the phone's bar (SyloNav.tsx) and the web's (SyloNav.web.tsx): what it holds, what a press does and what a long press offers.
 * The rules are nav/dock.ts's; this hook reads the record (the docked apps), the run (the slot), the sidebar and the router, and hands both bars the same
 * answers.
 *
 *   const bar = useBar(active);
 *   bar.entries          // the docked apps, then the slot's app: { id, spec, docked, selected, actions, badge }
 *   bar.go(id)           // a press: switch to the app, or on the app you are in, back to its page or up to the top
 *   bar.run(id, "pin")   // a menu's action (Pin, Unpin, Close)
 *   bar.sidebar          // the rail's ☰ button (a wide window; a phone's is at the top left of each page): whether it is open, its dot
 *   bar.note             // one plain line about what a menu action did that the bar itself does not show (a full dock giving a place up), and bar.clearNote
 */
import { type Href, router, usePathname } from "expo-router";
import { useTabTrigger } from "expo-router/ui";
import { startTransition, useCallback, useEffect, useMemo, useState } from "react";
import { useAppsRecord } from "@/apps/record";
import { markStart } from "@/core/perf/marks";
import { movedHint } from "@/features/apps/hint";
import { HUB_HREF } from "@/features/apps/hub";
import { appLabel } from "@/features/apps/label";
import { useAsksElsewhere } from "@/features/chat/approval/source";
import { usePeopleUnread } from "@/features/people-chats/use-people-unread";
import { useSideChatsUnread } from "@/features/sidechats/store";
import { toggleSidebar, useSidebarOpen } from "@/features/sidechats/toggle";
import { useUpdateWaiting } from "@/features/update/use-update-waiting";
import { useChatBadge, useTasksBadge } from "@/nav/accessory/store";
import { place, recordId, samePlacement, TAB_BAR_MAX } from "@/nav/apps";
import { type BarAction, barActions, closed, heldSlot, opened, placed, railExtras, unpinned } from "@/nav/dock";
import { retapAction, scrollTabToTop } from "@/nav/scroll-top";
import { setRun, useShellRun } from "@/nav/shell-run";
import { badgeFor } from "@/nav/tab-badge";
import { frontApp, pendTab, usePendingTab } from "@/nav/tab-pending";
import { tabPress } from "@/nav/tab-press";
import { type AppId, type AppSpec, appSpec, isPageApp, isPodApp, routeNameOf, TABS, withFields } from "@/nav/tabs";
import { currentUrlTab } from "@/nav/url-tab";
import { useApps } from "@/nav/use-apps";
import { useSurface } from "@/nav/use-surface";
import { useTabs } from "@/nav/use-tabs";

import { appsLoading, pinNote } from "./bar-note";
import { useShellKeeper, useShownBadges } from "./shell-facts";

export type BarEntry = {
  id: AppId;
  spec: AppSpec;
  /** On the dock (the record's tab place); the slot's app is not. */
  docked: boolean;
  /** The app in front. */
  selected: boolean;
  /** What a long press offers. */
  actions: BarAction[];
  /** The badge's words: "" a dot, a count, or none. */
  badge: string | null;
};

export type Bar = {
  entries: readonly BarEntry[];
  /** How many of the entries are docked: the divider goes after them when the slot has an app. */
  dockedCount: number;
  /**
   * The wide window's rail: the same docked apps in the same order, then (after its divider) every app that is not docked (nav/dock.ts `railExtras`).
   * The slot's app is among them.
   */
  rail: { docked: readonly BarEntry[]; extras: readonly BarEntry[] };
  go: (id: AppId) => void;
  run: (id: AppId, action: BarAction) => void;
  sidebar: { open: boolean; dot: boolean; toggle: () => void };
  /** What the last menu action did that the bar does not show by itself, in one plain line; null when nothing needs saying. */
  note: string | null;
  clearNote: () => void;
  /** Says one plain line where `note` is shown (the rail's: a press on it with no hidden apps). */
  say: (line: string) => void;
  /**
   * The rail's sorting (a wide window): `placed` is the record's place for each app it holds (`below` the sidebar's, in order); `move` puts an app at a place
   * of the docked or the below-the-divider apps and says whether the record took it; `hide` takes an app off the rail (the record's Not shown) and `show`
   * brings one back (docked while there is room, else below the divider).
   */
  sort: {
    below: readonly AppId[];
    hidden: readonly AppId[];
    move: (id: AppId, group: "tabbar" | "sidebar", at: number) => boolean;
    hide: (id: AppId) => void;
    show: (id: AppId) => void;
  };
};

export function useBar(active: AppId | null): Bar {
  const { placement, apps, set } = useApps();
  const record = useAppsRecord();
  // a Pin that gave a place up is told in the words of the surface the person is on (a tab bar, or the rail beside the page)
  const { surface } = useSurface();
  const [note, setNote] = useState<string | null>(null);
  const docked = useTabs();
  const dockedIds = useMemo(() => docked.map((t) => t.id), [docked]);
  const run = useShellRun((s) => s.run);
  const pathname = usePathname();
  // why one trigger: switchTab takes any route name; the content switch is the router's, never animated
  const { switchTab } = useTabTrigger({ name: routeNameOf(TABS[0].id) });
  // the app in front: the one a press has just chosen, until the router has caught up (nav/tab-pending)
  const pending = usePendingTab((s) => s.id);
  const front = frontApp(active, pending);
  // the badges and the sidebar's dot as the session has them (live); the frames before its first sync draw what the last run left (shell-facts.ts)
  const unread = useSideChatsUnread();
  const asks = useAsksElsewhere();
  const chatBadge = useChatBadge();
  const tasksBadge = useTasksBadge();
  // the desktop app's new version waiting for Restart marks the sidebar button too (features/update/DesktopUpdateFrame shows the line)
  const updating = useUpdateWaiting();
  // someone wrote: a dot on Chat, where nothing else is said there, and on the sidebar's button, which leads to them
  const people = usePeopleUnread();
  const live = { chat: chatBadge ?? (people ? "" : null), tasks: tasksBadge, dot: unread || asks || updating || people };
  const shown = useShownBadges(live);
  // What a relaunch can draw and the sync will agree with: waiting decisions and tasks in flight, a card waiting in another chat, and the sidebar's dot for a
  // reply not yet opened (the rows' own dots are kept with the list, features/sidechats/store.ts, so the dot and the rows it stands for are drawn together).
  // Chat's own "unseen reply" dot stays this session's.
  useShellKeeper(record, { chat: chatBadge === "" ? null : chatBadge, tasks: tasksBadge, dot: asks || unread });
  const badges = { chat: shown.chat, tasks: shown.tasks };

  // the slot is derived in render, so it is there in the frame the app opens; the run keeps it for when the person is in a docked app
  const now = useMemo(() => opened(run, front, dockedIds), [run, front, dockedIds]);
  useEffect(() => setRun(placed(opened(useShellRun.getState().run, active, dockedIds), dockedIds)), [active, dockedIds]);

  const slotApp = heldSlot(now.slot, apps);
  const entries = useMemo<BarEntry[]>(() => {
    const entry = (spec: AppSpec, isDocked: boolean): BarEntry => ({
      id: spec.id,
      spec,
      docked: isDocked,
      selected: spec.id === front,
      actions: barActions(spec.id, dockedIds),
      badge: badgeFor(spec.badge, badges),
    });
    // ⌘1 to ⌘9 follow the dock (use-tabs.ts): an app that is not docked has no digit, whatever the build's table gave it
    const slot = slotApp !== null && !dockedIds.includes(slotApp) ? withFields(appSpec(slotApp), { shortcut: "" }) : null;
    return [...docked.map((s) => entry(s, true)), ...(slot ? [entry(slot, false)] : [])];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docked, dockedIds, slotApp, front, badges.chat, badges.tasks]);

  // the wide window's rail: the bar's docked apps, then the apps that are not docked, all of them (what the bar shows is the slot's app alone)
  const sidebarIds = placement.sidebar;
  const extras = useMemo<BarEntry[]>(() => {
    const slot = slotApp !== null && !dockedIds.includes(slotApp) ? slotApp : null;
    return railExtras(dockedIds, sidebarIds, slot, HUB_HREF !== null).map((id) => {
      // no ⌘ digit off the dock: the key opens the docked app at that place, so a digit said here would name another app's key
      const spec = withFields(appSpec(id), { shortcut: "" });
      // Close is the slot's alone: the other apps are not open, they are only reached from here
      const actions = barActions(id, dockedIds).filter((a) => a !== "close" || id === slot);
      return { id, spec, docked: false, selected: id === front, actions, badge: badgeFor(spec.badge, badges) };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dockedIds, sidebarIds, slotApp, front, badges.chat, badges.tasks]);

  const go = useCallback(
    (id: AppId) => {
      // a pod app is one route with the app's id in its address (/apps/<id>), not a tab of its own to switch to
      if (isPodApp(id)) {
        router.navigate(String(appSpec(id).href) as Href);
        return;
      }
      const press = tabPress(currentUrlTab(), id, front);
      // a route over the tabs (a task's panel, an idea): the press pops back to the app shell and opens the app there (navigate would push a second shell over the route), instead of switching the tabs under it (nav/tab-press)
      if (press === "leave") {
        router.dismissTo(String(appSpec(id).href) as Href);
        return;
      }
      if (press === "switch") {
        markStart(`tab.${id}`);
        // the page and the lens change in a small commit of their own, and the router's switch (the heavy one) follows right behind it
        // by the route's name (Drive is `drive`, not its id `library`)
        const route = routeNameOf(id);
        if (pendTab(id)) setTimeout(() => startTransition(() => switchTab(route, {})), 0);
        else switchTab(route, {});
        return;
      }
      // the app you are on: with one of its pages open back to its own page, on its own page up to the top, as the system tab bar does
      const act = retapAction(String(appSpec(id).href), pathname);
      if (act.kind === "pop") router.dismissTo(act.to as Href);
      else if (act.kind === "top" && !isPageApp(id)) scrollTabToTop(id);
    },
    [front, pathname, switchTab],
  );

  const doRun = useCallback(
    (id: AppId, action: BarAction) => {
      if (action === "pin") {
        // Keep, not a placement: the slot can hold an app that was only opened and is not in the record yet (Remote), which Pin must add first. The
        // record says who a full dock gave up (five docked is the record's cap), and the person is told, as Manage apps tells them. The record
        // lists an app under its own id (Tasks is `tasks`, the bar's `things`): `recordId` is the one way the bar names an app to it.
        const kept = record.keep(recordId(id));
        setNote(kept === false ? (record.ready ? null : appsLoading()) : pinNote(kept.moved, surface));
      } else if (action === "unpin") {
        // taken, or said why not: before the record has come in a change is refused, and a menu that closes on nothing reads as broken
        if (set(place(apps, placement, id, "sidebar").placement)) setRun(unpinned(useShellRun.getState().run, id, active));
        else setNote(record.ready ? null : appsLoading());
      } else {
        const out = closed(useShellRun.getState().run, id, active, dockedIds);
        setRun(out.run);
        if (out.land !== null) go(out.land);
      }
    },
    [apps, placement, set, record, active, dockedIds, go, surface],
  );

  // the rail's own sorting: a drop, a hide and a show are the record's places, told as Manage apps tells them (who a full dock gave up)
  const commit = useCallback(
    (next: ReturnType<typeof place>): boolean => {
      if (samePlacement(next.placement, placement)) return false;
      if (!set(next.placement)) {
        setNote(record.ready ? null : appsLoading());
        return false;
      }
      setNote(movedHint(next.displaced === null ? null : appLabel(next.displaced), surface));
      return true;
    },
    [placement, set, record.ready, surface],
  );
  const sort = useMemo(
    () => ({
      below: placement.sidebar,
      hidden: placement.hidden,
      move: (id: AppId, group: "tabbar" | "sidebar", at: number) => commit(place(apps, placement, id, group, at)),
      hide: (id: AppId) => void commit(place(apps, placement, id, "hidden")),
      show: (id: AppId) => {
        const room = Math.max(1, (placement.room ?? TAB_BAR_MAX) - (placement.reserved ?? 0));
        commit(place(apps, placement, id, placement.tabbar.length < room ? "tabbar" : "sidebar"));
      },
    }),
    [apps, placement, commit],
  );

  const open = useSidebarOpen();
  const dot = shown.dot;
  const clearNote = useCallback(() => setNote(null), []);
  const rail = useMemo(() => ({ docked: entries.slice(0, docked.length), extras }), [entries, docked.length, extras]);
  return {
    entries,
    dockedCount: docked.length,
    rail,
    go,
    run: doRun,
    sidebar: { open, dot, toggle: toggleSidebar },
    note,
    clearNote,
    say: setNote,
    sort,
  };
}
