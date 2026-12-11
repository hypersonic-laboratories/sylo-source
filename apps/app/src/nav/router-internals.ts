/**
 * The one place the app reaches into expo-router's own modules: the queue every `router.push/replace/navigate`, `<Link>` and `<Redirect>` goes through, and the
 * navigator's readiness, which is what makes expo-router throw "Attempted to navigate before mounting the Root Layout component". What it relies on is named
 * in `tools/src/router-internals.test.ts`, which reads the installed expo-router and fails loudly when a version changes any of it, rather than letting the wait stop
 * working unnoticed (the queue's shape and readiness check are not expo-router's public interface). The wait itself is `held-links.ts`, which knows nothing of expo-router.
 */
import { routingQueue } from "expo-router/build/global-state/routing";
import { store } from "expo-router/build/global-state/store";
import { Platform } from "react-native";

import { holdLinksUntilReady } from "./held-links";
import { aloneInSettings, runEach, type SettingsLinkEnv, type State, settingsIsOnTop } from "./settings-links";

const SETTINGS: SettingsLinkEnv = {
  native: Platform.OS !== "web",
  // the screen in front, not the root stack's routes: a copy mounted ahead is in `preloadedRoutes`, and a screen pushed over an open Settings is in front of it
  settingsOnTop: () => settingsIsOnTop(store.navigationRef.getRootState() as State | undefined),
  stateOf: (href) => store.linking?.getStateFromPath(href, store.linking.config) as State | undefined,
};

/**
 * Installs the link queue's two waits, once, at module load, before the first screen can link: the navigator (`held-links.ts`), and, under it, a page of
 * Settings from outside Settings opening alone (`settings-links.ts`; it reads the navigator, so it runs only once the navigator is ready).
 */
export function holdRouterLinks(): void {
  const run = routingQueue.run.bind(routingQueue);
  routingQueue.run = (ref) => {
    if (store.navigationRef.isReady()) runEach(routingQueue, run as (ref: unknown) => void, ref, (action) => aloneInSettings(action, SETTINGS));
    else run(ref);
  };
  holdLinksUntilReady(routingQueue, () => store.navigationRef.isReady());
}
