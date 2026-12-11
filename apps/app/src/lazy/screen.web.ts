// The web: a route's screen comes in the late chunk (./late), or Remote's own (./screens-remote), the first time the route draws, which is after the page has settled for the screens
// the tabs mount hidden, or on the visit itself. Until it has arrived the route draws its first frame from ./fallback (a tab's title and bones, a card of
// bones for anything else), kept in the first chunk, with the shell around it.
import { type ComponentType, createElement, lazy, Suspense, useState } from "react";

import { fallbackFor } from "./fallback";
import { loadLate, loadRemote } from "./index";

/** Remote's screens once their chunk has arrived: a Remote page drawn after that is an ordinary component, with no Suspense commit between it and the layout's layer. */
let remoteScreens: Record<string, () => ComponentType> | undefined;

/** The table a route's screen is in: Remote's own chunk, or the late chunk for every other route. */
function screenOf(key: string): Promise<ComponentType> {
  return key.startsWith("(app)/code/")
    ? loadRemote().then((chunk) => {
        remoteScreens = chunk.REMOTE_SCREENS;
        return chunk.REMOTE_SCREENS[key]?.() as ComponentType;
      })
    : loadLate().then((late) => late.SCREENS[key]?.() as ComponentType);
}

/** The screen for the route `key` (its path under src/app, without the extension): what the route file exports as its default. */
export function lateScreen(key: string): ComponentType {
  const fallback = fallbackFor(key);
  const Inner = lazy(() => screenOf(key).then((screen) => ({ default: screen })));
  return function LateScreen(props: object) {
    // decided once for this screen: a screen drawn through Suspense stays so, one drawn after the chunk came never suspends
    const [ready] = useState(() => key.startsWith("(app)/code/") && remoteScreens?.[key] !== undefined);
    const direct = ready ? remoteScreens?.[key]?.() : undefined;
    if (direct) return createElement(direct, props);
    return createElement(Suspense, { fallback }, createElement(Inner, props));
  };
}
