/**
 * Back to a step that isn't under this one: the app opened on this step (a relaunch), so there is nothing to pop, and the step before it
 * replaces it. A replace is drawn as a push, which read as going on; this one is drawn as a step going back (the onboarding stack reads the
 * mark: screens/(onboarding)/_layout.tsx `animationTypeForReplace`). The web's stack draws no transitions, so its address carries no mark
 * (./back-to.web.ts).
 *
 *   backTo("/where/setup");
 */
import { type Href, router } from "expo-router";

import { BACK_MARK } from "./back-mark";

export { BACK_MARK, openedByBack } from "./back-mark";

export function backTo(href: string): void {
  router.replace({ pathname: href, params: { [BACK_MARK]: "1" } } as Href);
}
