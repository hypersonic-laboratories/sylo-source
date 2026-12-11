/**
 * The web build picks up a newer deploy by itself. A browser tab keeps running the code it loaded: a tab left open for a day still ran a chat
 * fixed the day before (the blank room under a reply, gone from main since #947, came back from an old tab). So the open page asks, now
 * and then, which bundle the site's page names now (`index.html`, never cached), and when it is not the one this page runs, reloads at a moment
 * nobody loses anything: nothing typed, nothing sending, no reply being written, no sheet or dialog open, and nobody looking (the tab hidden,
 * or the page left untouched for a while). The pure rules are here; the page's side is ./use-web-reload.web.ts.
 */

/** How often a page asks which bundle is deployed (it also asks on coming to the front, on focus and when its connection comes back). */
export const CHECK_EVERY_MS = 2 * 60_000;
/** Two asks closer than this are one (a tab coming to the front fires visibility and focus together, a flaky link reconnects in bursts). */
export const MIN_ASK_GAP_MS = 15_000;
/** A page on screen that nobody has touched for this long may reload too: a short calm moment, so a new build shows up soon but never under a hand. */
export const IDLE_RELOAD_MS = 30_000;

/** Never within this long of the last touch, hidden or not: a message just sent may not have reached the chat's state yet. */
export const SETTLE_MS = 5_000;

/**
 * A hidden page lets go of its connection (core/chat/use-chat.ts), so it cannot see a turn end, or start, once hidden. A page that saw a
 * turn running (or a message on its way) this close to being hidden waits, until it is on screen again and sees for itself.
 */
export const TURN_GRACE_MS = 3_000;

/** Whether a hidden page lost sight of a turn: it saw one running within TURN_GRACE_MS of being hidden. Never for a page on screen. */
export function lostSightOfTurn(turnSeenAt: number, hiddenAt: number | undefined): boolean {
  return hiddenAt !== undefined && turnSeenAt > 0 && turnSeenAt >= hiddenAt - TURN_GRACE_MS;
}

/**
 * The web build's entry bundle, as its page names it: `/_expo/static/js/web/index-<hash>.js` (the hash changes with every build). Only that name: the served page
 * names other scripts before it (the shared chunk in `<meta name="sylo-chunks">` and its preload, the app chunk's preload), and the first script is not the entry.
 */
const ENTRY = /\/_expo\/static\/js\/web\/index-[0-9a-f]+\.js/;

/** The entry bundle a page's HTML (or a script's src) names, or undefined. */
export function entryOf(text: string | null | undefined): string | undefined {
  return text ? ENTRY.exec(text)?.[0] : undefined;
}

/** Whether the site now serves a build other than the one running: both must be known, so a page or fetch we cannot read changes nothing. */
export function isStale(running: string | undefined, served: string | undefined): boolean {
  return running !== undefined && served !== undefined && running !== served;
}

/** What could be lost or cut off by a reload now. Each is a reason to wait. */
export type Busy = {
  /** Words in the composer, or in any other field on the page. */
  typed: boolean;
  /** Your Sylo is answering (a turn is running), or a message is on its way, refused, or queued behind the turn. */
  turn: boolean;
  /** Attachments staged or uploading, or a send waiting for them. */
  upload: boolean;
  /** A voice take being recorded, written or sent. */
  voice: boolean;
  /** A phone call your Sylo is on. */
  call: boolean;
  /** A sheet, dialog or menu is open, or the page is not one of the tabs (a sheet's own route). */
  layer: boolean;
};

/** The first reason to wait, or null when a reload loses nothing. */
export function busyReason(busy: Busy): keyof Busy | null {
  for (const key of ["typed", "turn", "upload", "voice", "call", "layer"] as const) if (busy[key]) return key;
  return null;
}

/** Whether to reload now: a newer build is deployed, nothing is lost, nothing was just done, and nobody is looking (hidden, or untouched long enough). */
export function reloadNow({ stale, busy, hidden, idleMs }: { stale: boolean; busy: Busy; hidden: boolean; idleMs: number }): boolean {
  if (!stale || busyReason(busy) !== null || idleMs < SETTLE_MS) return false;
  return hidden || idleMs >= IDLE_RELOAD_MS;
}

/** Whether the "New version" pill shows: a newer build is out and something in the page keeps it from reloading (it goes when the reload happens). */
export function pillShows({ stale, busy }: { stale: boolean; busy: Busy }): boolean {
  return stale && busyReason(busy) !== null;
}

/** Whether a connection that was not open is open now: the moment to ask again, as a page that slept comes back with a link that may have missed a deploy. */
export function reconnected(before: string | undefined, now: string): boolean {
  return before !== undefined && before !== "open" && now === "open";
}

/** Whether enough time passed since the last ask to ask again. */
export function mayAsk(lastAskAt: number, now: number): boolean {
  return now - lastAskAt >= MIN_ASK_GAP_MS;
}

/** The pages a reload may land on: the app's root and each tab's own page (a sheet over a tab has a path of its own). */
export function isTabRoot(pathname: string, tabs: readonly string[]): boolean {
  const path = pathname.replace(/\/+$/, "") || "/";
  return path === "/" || tabs.some((tab) => path === `/${tab}`);
}
