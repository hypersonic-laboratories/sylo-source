/**
 * The tab the URL says. Its own module: it reads expo-router's route store, which the rest of the tab table (./tabs, and its tests) has no need to load.
 */
import { routeInfoSubscribe } from "expo-router/build/global-state/routeInfoCache";
import { store } from "expo-router/build/global-state/store";
import { useSyncExternalStore } from "react";

import { podTabOf } from "./tab-table";
import { type AppId, tabFromSegments } from "./tabs";

const urlTab = (): AppId | null => {
  const { segments, params } = store.getRouteInfo();
  return tabFromSegments(segments) ?? podTabOf(segments, params);
};

/** The tab the URL says right now, outside React: what a screen that mounts before the shell has set its focused tab (nav/accessory/store `tab`) reads. */
export function currentUrlTab(): AppId | null {
  return urlTab();
}

/** The tab the URL says: exactly `tabFromSegments(useSegments())`, null while a route over the app says none. */
export function useUrlTab(): AppId | null {
  return useSyncExternalStore(routeInfoSubscribe, urlTab, urlTab);
}

/**
 * One of the address's search params right now, outside React: for what is read when a control is pressed (a dev state that goes with a row to its page).
 * A screen that subscribes to the params instead (`useGlobalSearchParams`) draws again on every route change, and a tab stays mounted under the others,
 * so that is every tab switch (features/things/press-from.ts says the same of the path).
 */
export function currentUrlParam(name: string): string | undefined {
  const value: unknown = Reflect.get(store.getRouteInfo().params, name);
  return typeof value === "string" ? value : undefined;
}
