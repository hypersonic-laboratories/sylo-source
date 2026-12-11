import { Linking, Platform, Settings } from "react-native";

import { takeLinkUrl } from "./link-state";

/**
 * Dev-only: the route passed by scripts/dev/launch.sh as `-SyloRoute "/phone?state=wrong"`.
 * iOS launch arguments land in NSUserDefaults' argument domain, which RN's Settings exposes.
 * This avoids `simctl openurl`, which shows an "Open in Sylo?" prompt an agent can't dismiss.
 */
export function getLaunchRoute(): string | null {
  if (!__DEV__ || Platform.OS !== "ios" || !Settings) return null;
  const route = Settings.get("SyloRoute");
  return typeof route === "string" && route.startsWith("/") ? route : null;
}

let consumed = false;

/** The launch route the FIRST time it is asked for in this process, then null (the entry redirect uses it once). */
export function takeLaunchRoute(): string | null {
  if (consumed) return null;
  consumed = true;
  return getLaunchRoute();
}

/**
 * Dev-only: a chat dev state passed as `-SyloState brief-rain` (iOS). Chat is mounted at launch on iOS, before any link could carry `?state=`, and
 * a launch route with a query breaks the tab stack's first render; this hands the state to Chat's first mount instead.
 */
export function getLaunchState(): string | null {
  if (!__DEV__ || Platform.OS !== "ios" || !Settings) return null;
  const state = Settings.get("SyloState");
  return typeof state === "string" && state !== "" ? state : null;
}

let watching = false;

/**
 * Dev-only (Android): a chat dev state carried by a deep link, whether Chat is mounted or not. The router drops the query on a cold start and does not
 * re-run Chat's mount effect on a warm one, so the link is read here and Chat re-seeds when it changes. Production never starts the watch.
 */
export function watchLinkState(): void {
  if (!__DEV__ || Platform.OS !== "android" || watching) return;
  watching = true;
  Linking.getInitialURL().then(takeLinkUrl, () => {});
  Linking.addEventListener("url", (e) => takeLinkUrl(e.url));
}
