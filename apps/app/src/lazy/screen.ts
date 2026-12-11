// Phones and tests: a route's screen is read with the app, as an ordinary import. The web's file (./screen.web.ts) fetches the screens after the chat is up.
import { type ComponentType, createElement } from "react";

import { SCREENS } from "./screens";
import { REMOTE_SCREENS } from "./screens-remote";

/** The screen for the route `key` (its path under src/app, without the extension): what the route file exports as its default. */
export function lateScreen(key: string): ComponentType {
  return function LateScreen(props: object) {
    return createElement((SCREENS[key] ?? REMOTE_SCREENS[key])?.() as ComponentType<object>, props);
  };
}
