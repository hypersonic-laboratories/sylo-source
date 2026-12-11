/**
 * Where a launch opened, read from the route's segments: the chat, or somewhere else.
 *
 * The launch screen is held for the kept chat (core/chat/first-frame.ts), and the chat is on screen only when the app opens on it: the shell
 * mounts a tab on its first visit and no tab ahead (nav/TabScreens.tsx). A launch that opens anywhere else (a link into a Hub page, a Drive
 * folder, a Feed card, a screen over the app) never mounts the chat, so no chat list ever says it is drawn, and the hold must be told the app
 * is away from the chat as soon as the router has settled on where it is and the routes are on screen. Pure (segments in, an answer out), so the rule is tested as it is;
 * nav/use-launch-place.ts reads the segments and says it.
 *
 * The segments are Expo Router's `useSegments()`, as RootStack's nav log reads them: a shape that does not depend on what wraps the root
 * layout. The router's navigation state does: from the root layout `useRootNavigationState()` is the slot's own (`__root` around the stack), so
 * a rule written over its routes named `__root` and answered "elsewhere" for every launch, a plain one included.
 *
 * A link to a tab this build hides redirects to the chat (TabStack), so it says "elsewhere" for a beat and lifts the cover onto the chat it
 * redirected to; a cold link to a sheet over the app (a task, Settings) lifts it at once, with the anchor screen under the sheet.
 */

/**
 * `pending`: the router has not settled (no segments yet: the entry route that redirects) or the root's routes are not rendered yet. `chat`: the chat tab is the focused screen.
 * `elsewhere`: any other tab or app, or a route over the app.
 */
export type LaunchPlace = "pending" | "chat" | "elsewhere";

/** The chat's route folder under app/(app) (nav/tabs.ts: the segment of the `chat` tab). */
const CHAT_SEGMENT = "chat";

export function launchPlace(segments: readonly string[], started: boolean): LaunchPlace {
  // The segments are the link's from the first render on iOS (its initial URL is read synchronously), long before the root stack draws anything:
  // the session is still being read and the routes wait for it (app/_layout.tsx `started`). A place judged then would lift the cover onto an empty
  // root. The place counts once the routes are rendered, so the screen it names is in the commit that lifts the cover, on every platform.
  if (!started) return "pending";
  // the entry route only redirects, to the chat or the first step of onboarding (which says it is away itself)
  if (segments.length === 0 || (segments.length === 1 && segments[0] === "index")) return "pending";
  // the app's tabs have not said which one is focused yet
  if (segments.length === 1 && segments[0] === "(app)") return "pending";
  return segments[0] === "(app)" && segments[1] === CHAT_SEGMENT ? "chat" : "elsewhere";
}
