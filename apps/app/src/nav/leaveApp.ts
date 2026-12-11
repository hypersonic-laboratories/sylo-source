import { type Href, router } from "expo-router";

import { signedOutRoute } from "@/session/session";

/**
 * After the session ends (Log out, Delete account): Settings goes as a whole, then signing in (a browser
 * logging in through a phone: its sign-in page) replaces the app, so nothing stays under it and there is nothing to swipe back to.
 *
 * Pop Settings only when the root stack can: a reload at /settings, or a link straight to it, leaves
 * Settings as the root's only route, and GO_BACK on that is an unhandled action (dev's "GO_BACK was
 * not handled" toast). The replace alone ends in the same place.
 */
export function leaveApp(navigation: { getParent: () => { canGoBack: () => boolean; goBack: () => void } | undefined }) {
  const root = navigation.getParent();
  if (root?.canGoBack()) root.goBack();
  router.replace(signedOutRoute() as Href);
}
