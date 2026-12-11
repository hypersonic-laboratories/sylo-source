/** The root layout's one line about a route over the app that its address opened alone: the chat goes under it (nav/app-under.ts says which routes). */
import { type Href, router, useSegments } from "expo-router";
import { useEffect, useRef } from "react";
import { Platform } from "react-native";

import { opensWithoutApp } from "./app-under";

/** The chat the route lies over: the app's start for a page that was opened on its own. */
const UNDER = "/chat" as Href;

/**
 * Used once, by the root layout. The first time the routes are rendered and the app is open to the person (`started`, `open`), a route over the app that
 * the address opened alone is replaced by the chat and then laid over it again, so the page is where it was and the app is under it. The web only: a phone's
 * launch reads its link with the app's anchor under it already.
 */
export function useAppUnder(started: boolean, open: boolean): void {
  const segments = useSegments() as readonly string[];
  const done = useRef(false);
  useEffect(() => {
    if (Platform.OS !== "web" || !started || !open || done.current) return;
    done.current = true;
    if (!opensWithoutApp(segments)) return;
    const where: { pathname?: unknown; search?: unknown } | undefined = Reflect.get(globalThis, "location");
    const here = typeof where?.pathname === "string" ? `${where.pathname}${typeof where.search === "string" ? where.search : ""}` : undefined;
    if (here === undefined) return;
    router.replace(UNDER);
    // after the chat is the root's route, so the page goes over it and not in its place
    setTimeout(() => router.push(here as Href), 0);
  }, [started, open, segments]);
}
