/**
 * What pressing an app in the bar (the rail, the tab bar) does, given where the person is.
 *
 * A route laid over the app (a task, an idea or a file in the side panel, a sheet) is a screen of the root stack above the tabs. Switching the tabs
 * navigator under it changed nothing the person could see: the press reached the bar (the panel no longer covers it) and the route stayed on top, so the
 * bar looked dead. A press leaves such a route, as it leaves any page: the app opens in front, and the panel closes with the route.
 *
 *   leave    a route is over the tabs (the URL names no tab): navigate to the app, which closes the route
 *   switch   another tab: the tabs navigator switches
 *   retap    the app already in front: back to its page, or up to the top
 */
import type { AppId } from "./tabs";

export type TabPress = "leave" | "switch" | "retap";

/** `urlTab`: the tab the URL says, null while a route is over the app (nav/url-tab); `front`: the app in front (nav/tab-pending `frontApp`). */
export function tabPress(urlTab: AppId | null, id: AppId, front: AppId | null): TabPress {
  if (urlTab === null) return "leave";
  return id !== front ? "switch" : "retap";
}
