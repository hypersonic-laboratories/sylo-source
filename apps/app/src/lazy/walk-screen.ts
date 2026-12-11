// Phones and tests: the sign-in walk's screens are read with the app, as ordinary imports, and each is evaluated when first drawn. The web's file
// (./walk-screen.web.ts) fetches them as a chunk of their own when the walk is about to be shown.
import { type ComponentType, createElement } from "react";

import { WALK_SCREENS } from "./walk";

/** The screen for the walk's route `key` (its path under src/app, without the extension): what the route file exports as its default. */
export function walkScreen(key: string): ComponentType {
  return function WalkScreen(props: object) {
    return createElement(WALK_SCREENS[key]?.() as ComponentType<object>, props);
  };
}

/** Nothing to fetch: the screens are in the bundle. */
export function preloadWalk(): void {}

/** Always ready: the screens are in the bundle. */
export function useWalkReady(_needed: boolean): boolean {
  return true;
}
