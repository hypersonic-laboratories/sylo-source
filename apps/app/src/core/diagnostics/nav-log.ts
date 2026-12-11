// The person's way through the app, one `nav` entry per screen they reach: the route pattern alone (./route-pattern).
import { useSegments } from "expo-router";
import { useEffect } from "react";
import { appLog } from "./app-log.ts";
import { currentScreen, enterScreen, routePattern } from "./route-pattern.ts";

/** Writes a `nav` entry each time the route changes; used once, by the root layout. */
export function useNavLog(): void {
  const route = routePattern(useSegments() as readonly string[]);
  useEffect(() => {
    if (route !== currentScreen()) {
      enterScreen(route);
      appLog.record("nav", { route });
    }
  }, [route]);
}
