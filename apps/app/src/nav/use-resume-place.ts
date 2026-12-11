/** The root layout's line that keeps the last place under the tabs as the router settles on each route (./resume-place.ts). */
import { usePathname, useSegments } from "expo-router";
import { useEffect } from "react";
import { AppState, Platform } from "react-native";

import { keptPlaces } from "./kept-places";
import { resumePlace } from "./resume-place";

/** Used once, by the root layout. */
export function useKeepPlace(): void {
  const segments = useSegments() as readonly string[];
  const pathname = usePathname();
  useEffect(() => {
    resumePlace.keep(segments, pathname);
  }, [segments, pathname]);
  // what waits for its write is written when the app goes to the background or the page unloads, so a restart right after a move finds it
  useEffect(() => {
    const flush = () => keptPlaces.flush();
    const app = AppState.addEventListener("change", (state) => {
      if (state !== "active") flush();
    });
    if (Platform.OS !== "web") return () => app.remove();
    document.addEventListener("visibilitychange", flush);
    window.addEventListener("pagehide", flush);
    return () => {
      app.remove();
      document.removeEventListener("visibilitychange", flush);
      window.removeEventListener("pagehide", flush);
    };
  }, []);
}
