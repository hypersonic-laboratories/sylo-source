/**
 * A page of Settings opened from outside Settings opens alone, over where the person was.
 *
 * A hidden copy of Settings (a preload) has its own stack already holding its first page when a link to one of its pages
 * arrives. A link is a path, and a path pushes onto whatever that stack holds: `/settings/unlock-log` came up as [Settings, Unlock Log] on a warm Settings and as
 * [Unlock Log] on a cold one. Back, on screen or the system's, then went to Settings on the first open after a launch and to the routine on the next, and each
 * page patched its own Back (`?from=routine`). The history of a screen must not depend on whether a hidden copy happened to be mounted.
 *
 * So the link becomes a push of the root's `settings` route whose own stack is given as exactly [that page]: React Navigation resets a navigator to a `state`
 * in its route's params, the warm one and a new one alike. Back leaves the sheet. The router hands every link it makes through one queue (router-internals),
 * so this holds for every caller: a button, a row's `href`, a notification. Left alone: a link made inside an open Settings (the next page on its stack), the
 * web (it draws Settings from its address; there is no hidden copy), a replace, a preload, `dismissTo`, and a link that asks for its anchor.
 * Links that arrive from outside the app (a notification's URL, the address bar) are the router's initial URL, not a push, and keep the anchor.
 */

/** What this reads of a queued link (expo-router's `LinkAction`) and of any other queued action. */
export type QueuedAction = { readonly type: string; readonly payload?: unknown };

type Link = { type: "ROUTER_LINK"; payload: { href: string; options: { event?: string; withAnchor?: boolean } } };

/** A navigation state as far as this reads it (React Navigation's partial state). */
export type State = { index?: number; routes?: { name: string; state?: State }[] };

export type SettingsLinkEnv = {
  /** False on the web. */
  native: boolean;
  /** Whether Settings is the screen in front right now (a mounted-ahead copy is not in the root stack: it is preloaded; a screen pushed over it is in front). */
  settingsOnTop: () => boolean;
  /** The navigation state the router makes of this address (expo-router's `getStateFromPath`). */
  stateOf: (href: string) => State | undefined;
};

const PAGE = /^\/settings\/[^/?#]/u;

function isPush(action: QueuedAction): action is Link {
  const link = action as Partial<Link>;
  return link.type === "ROUTER_LINK" && (link.payload?.options?.event === "PUSH" || link.payload?.options?.event === "NAVIGATE");
}

/**
 * The routes of Settings that draw their own sheet on the phone: they bring no page. The Settings layout builds its sheet screens from this set, so a route
 * is a sheet by being in it (and a link that opens one alone reads the same list). `report` is a dialog on the web only and a page on the phone, so it is not
 * here: were it to become a phone sheet, it goes here and out of the layout's own screen for it.
 */
export const SETTINGS_SHEETS: ReadonlySet<string> = new Set([
  "connect-sheet",
  "disconnect",
  "channel",
  "logout",
  "computer-setup",
  "chrome",
  "custom-word",
  "detail",
  "activity-event",
  "model-add",
  "custom-add",
  "custom-remove",
  "model-detail",
  "model-remove",
  "model-local",
]);

/** The names of the screens in front, from the root down: each navigator's focused route (a partial state's index is its last route). */
export function frontNames(state: State | undefined): string[] {
  const names: string[] = [];
  for (let at = state; at?.routes?.length; ) {
    const route = at.routes[at.index ?? at.routes.length - 1];
    if (!route) break;
    names.push(route.name);
    at = route.state;
  }
  return names;
}

/** Whether Settings is the screen in front of this root navigation state: not merely somewhere in its stack. */
export const settingsIsOnTop = (root: State | undefined): boolean => frontNames(root).includes("settings");

/**
 * Whether Settings' stack, as a link gave it, holds only a sheet (SETTINGS_SHEETS). The root `settings` route is then presented transparently, so the sheet
 * lies over the page the person was on, as the web draws it. A first screen of a stack is always presented as a push, so a sheet alone in an opaque Settings
 * modal would sit at the foot of an empty page.
 */
export function opensOnlySheet(state: State | undefined): boolean {
  const routes = state?.routes ?? [];
  return routes.length === 1 && SETTINGS_SHEETS.has(routes[0]?.name ?? "");
}

/** The id of the root `settings` route a link makes: a sheet-only link gets its own, so it never reuses the copy mounted ahead (see `settingsRouteId`). */
export const SHEET_ROUTE_ID = "sheet";

/**
 * The id the root `settings` route is given by its params (expo-router's `dangerouslySingular`, which the router matches routes and preloaded routes by).
 * Settings is mounted ahead as a normal modal, and a screen that is already mounted keeps the presentation it was mounted with: UIKit fixes it when the
 * native screen first reads its presentation controller, and ignores a later change to transparent. So a link that opens only a sheet gets a route of its
 * own, which mounts transparent from its first props; a link to a page, and a plain open, have no id and keep using the one mounted ahead. A second
 * sheet-only link while one is open finds it by the same id and brings its own sheet to it.
 */
export function settingsRouteId(params: { state?: State } | undefined): string | undefined {
  return opensOnlySheet(params?.state) ? SHEET_ROUTE_ID : undefined;
}

/** Whether a Settings screen is the first of its stack and not the index: it has no Back, so it gets the index's Close (screens/settings/_layout). */
export function firstPageNeedsClose(route: { key: string; name: string }, stack: { routes: readonly { key: string }[] }): boolean {
  return route.name !== "index" && stack.routes[0]?.key === route.key;
}

/** The first route with this name anywhere in a navigation state (depth first). */
function find(state: State | undefined, name: string): { name: string; state?: State } | undefined {
  for (const route of state?.routes ?? []) if (route.name === name) return route;
  for (const route of state?.routes ?? []) {
    const hit = find(route.state, name);
    if (hit) return hit;
  }
  return undefined;
}

/** The push that opens the sheet on this page alone (`state` is Settings' stack: only the page, whatever the address would put under it). */
export function settingsPageAction(settingsStack: State) {
  const page = settingsStack.routes?.[settingsStack.routes.length - 1];
  return { type: "PUSH", payload: { name: "settings", params: { state: { index: 0, routes: page ? [page] : [] } } } } as const;
}

/** The action to run for a queued one: a page of Settings from outside Settings becomes the push above, anything else is returned as it came. */
export function aloneInSettings(action: QueuedAction, env: SettingsLinkEnv): QueuedAction {
  if (!env.native || !isPush(action)) return action;
  const { href, options } = action.payload;
  if (!PAGE.test(href) || options.withAnchor === true || env.settingsOnTop()) return action;
  const stack = find(env.stateOf(href), "settings")?.state;
  return stack?.routes?.length ? settingsPageAction(stack) : action;
}

/**
 * Runs the queued links one at a time, each rewritten as the run reaches it: a link is judged against the screens in front after the one before it was
 * dispatched (a Back that closes Settings, then a push of one of its pages), not against the state from before the first. `run` is expo-router's own, which
 * takes the whole queue; it gets one action. Links made while it runs wait their turn.
 */
export function runEach(queue: { queue: unknown[] }, run: (ref: unknown) => void, ref: unknown, rewrite: (action: QueuedAction) => QueuedAction): void {
  const waiting = [...queue.queue];
  queue.queue = [];
  for (let action = waiting.shift(); action !== undefined; action = waiting.shift()) {
    queue.queue = [rewrite(action as QueuedAction)];
    run(ref);
    waiting.push(...queue.queue);
    queue.queue = [];
  }
}
