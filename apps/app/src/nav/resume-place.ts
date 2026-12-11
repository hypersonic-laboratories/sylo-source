/**
 * Where the person was, for a root that is mounted again while the app is still running.
 *
 * Android can take the app's window away and leave the app running: a phone that clears its recent apps a few minutes after the screen locks
 * destroys the activity, React unmounts the whole tree, and the next open mounts it again from the entry route. Everything kept in memory is still
 * there (the stores, the drafts, the open connections' state), but the router starts over, so the person landed on the chat whatever they had
 * open. This keeps the last place inside the app as an address, in memory only, and the entry route (app/index.tsx) goes back to it when the root
 * mounts a second time in the same run. A first mount (a cold start) has nothing kept and opens as it always did; a link that opens the app
 * never reaches the entry route, so it still wins.
 *
 * Only a place under the app's tabs is kept: a screen over the app (a sheet, Settings) is not, so the return shows the tab that was under it.
 */

import { keptPlaces } from "./kept-places";

/** The route group every tab lives under (app/(app)). */
const APP_GROUP = "(app)";

export interface ResumePlace {
  /** The root layout mounted: the first call is the launch, each later one is a root mounted again in the same run. */
  mounted(): void;
  /** The router settled on a route: its segments (`useSegments`) and its address (`usePathname`). */
  keep(segments: readonly string[], pathname: string): void;
  /** The address to go back to: the last one kept, when the root was mounted again. Null on a first mount, or with nothing kept. */
  again(): string | null;
  /**
   * Whether the screens being drawn are the first of a root mounted again: true from that mount until the router has settled on a place under the tabs, so a
   * screen mounted later in the run is never taken for the return's. The first launch is never one.
   */
  isAgain(): boolean;
  /** Milliseconds since the root last mounted again, once per mount (the composer's mark in the log); undefined on a first mount, or the second time asked. */
  sinceMount(now?: number): number | undefined;
  /** The person left the app (signed out, erased): nothing is kept for whoever opens it next. */
  forget(): void;
}

/** What a restart brings back (./kept-place.ts): the last address kept on the device, and where each change of it and a forgetting goes. */
export interface ResumeKeeping {
  launchPath: string | null;
  keepPath(segments: readonly string[], pathname: string): void;
  forget(): void;
}

export function createResumePlace(keeping?: ResumeKeeping): ResumePlace {
  let mounts = 0;
  let kept: string | null = null;
  // a cold start that finds an address kept on the device opens like a root mounted again: the same entry, the same first screens (the heavy part late)
  let launchPath = keeping?.launchPath ?? null;
  let mountedAt = 0;
  let isFirstScreens = false;
  let isMarked = true;
  return {
    mounted() {
      mounts += 1;
      mountedAt = Date.now();
      isFirstScreens = mounts > 1 || launchPath !== null;
      isMarked = mounts <= 1;
    },
    keep(segments, pathname) {
      // a bare group is the tabs before one is focused, and anything outside the group is onboarding or a screen over the app
      if (segments[0] !== APP_GROUP || segments.length < 2 || !pathname.startsWith("/")) return;
      kept = pathname;
      launchPath = null;
      isFirstScreens = false;
      keeping?.keepPath(segments, pathname);
    },
    again() {
      return mounts > 1 ? kept : launchPath;
    },
    isAgain() {
      return isFirstScreens;
    },
    sinceMount(now = Date.now()) {
      if (isMarked) return undefined;
      isMarked = true;
      return now - mountedAt;
    },
    forget() {
      kept = null;
      launchPath = null;
      keeping?.forget();
    },
  };
}

/** The app's own: one for the run, which is the point of it. */
export const resumePlace: ResumePlace = createResumePlace({
  launchPath: keptPlaces.kept().path,
  keepPath: keptPlaces.keepPath,
  forget: keptPlaces.forget,
});
