/**
 * What the tab preload (./TabScreens) remembers for an app run, apart from React Native so it can be tested and forgotten at sign-out
 * (auth/endSession: the next person on the device gets their tabs preloaded again, from nothing).
 *
 * - `there`: the tabs already in the router's state (visited, or preloaded), which are never preloaded again, because a preload of a route
 *   that's there resets its params (a tab you opened at `?select=` would lose it). A tab counts only once it has really rendered: TabSlot
 *   renders a screen for every route, visited or not, and counting those made the preload skip every tab.
 * - `run`: which sign-in the tabs belong to; it moves on at sign-out.
 */
export const tabPreload = { run: 0, there: new Set<string>() };

/** Whether the tab router has this route preloaded: it keeps the key in its state until the first visit (the route carries no flag). */
export function isPreloaded(state: { readonly preloadedRouteKeys?: readonly string[] }, key: string): boolean {
  return state.preloadedRouteKeys?.includes(key) === true;
}

/** A tab's screen rendered; `ready` once it really draws (visited, focused, loaded or preloaded). */
export function sawTab(name: string, ready: boolean): void {
  if (ready) tabPreload.there.add(name);
}

/** The tabs a preload still mounts, in the bar's order. */
export function toPreload(ids: readonly string[]): string[] {
  return ids.filter((id) => !tabPreload.there.has(id));
}

/** Sign-out: the next session preloads its tabs again, and a preload still under way mounts nothing more. */
export function forgetTabPreload(): void {
  tabPreload.run += 1;
  tabPreload.there.clear();
}
