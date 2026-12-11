/**
 * Where the person's apps are: the tab bar, the sidebar, Not shown (./apps.ts), read from the person's record of apps (src/apps/record.ts: sealed, and
 * the same on every device). The bar and every list of apps read this; `TABS` (./tabs.ts) is the build's own table, for what only counts them or
 * looks one up.
 */
import { useEffect, useMemo } from "react";
import { useAppsRecord, useLocalPlaces } from "@/apps/record";
import { appById, usePodApps } from "@/apps/registry";
import { useLook } from "@/state/look";

import { type AppId, appsFor, defaultPlacement, fromEntries, type Placement, recordId, toEntries } from "./apps";
import { type PageAppId, TABS, type TabId, tabEnabled, tabReachable } from "./tabs";
import { useDock } from "./use-dock";

/**
 * The apps this build has, in the table's order: its tabs, then the Library when its pages open though it has no tab (release.ts
 * `libraryRoute`); an app the registry does not ship (its flag is off) is left out.
 */
export const APPS: readonly TabId[] = [...TABS.map((t) => t.id), ...(tabReachable("library") && !tabEnabled("library") ? (["library"] as const) : [])].filter(
  (id) => appById(recordId(id)) !== undefined,
);

/** The page apps this build ships (Remote: its registry flag), each in the nav only while the person has added it. */
export const PAGES: readonly PageAppId[] = (["remote", "music"] as const).filter((id) => appById(recordId(id)) !== undefined);

/** The placement the record gives, the apps it places (the build's tabs, and a page app once added), and the function that writes one back. */
export function useApps(): { placement: Placement; apps: readonly AppId[]; set: (p: Placement) => boolean; ready: boolean } {
  const record = useAppsRecord();
  const legacy = useLook((s) => s.tabOrder);
  const local = useLocalPlaces((s) => s.entries);

  // A person who ordered their tabs before Manage apps has no record yet: their order, first five in the bar, is their first record. It is kept as
  // this device's places and the record takes it the first time your Sylo has none (src/apps/places.ts reconcile); then the old order is dropped.
  useEffect(() => {
    if (legacy !== null && local === undefined) {
      useLocalPlaces.getState().set(toEntries(APPS, defaultPlacement(APPS, legacy), []));
    }
    if (legacy !== null) {
      useLook.getState().set({ tabOrder: null });
    }
  }, [legacy, local]);

  const { entries, replace, ready } = record;
  // the pod apps and Hub tool apps the registry knows (empty unless the build has bundles and the edge offers them)
  const pod = usePodApps();
  const apps = useMemo(() => appsFor(APPS, PAGES, entries, pod.map((app) => app.id) as AppId[]), [entries, pod]);
  // the placement this window shows: a phone's bar five, the rail every docked app, and what each may dock up to (nav/dock-room.ts)
  const dock = useDock();
  const placement = useMemo(() => fromEntries(apps, entries, dock), [apps, entries, dock]);
  const set = useMemo(() => (p: Placement) => replace(toEntries(apps, p, entries)), [replace, apps, entries]);
  return { placement, apps, set, ready };
}

export function usePlacement(): Placement {
  return useApps().placement;
}
