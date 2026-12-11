// Which Remote routes first draw a thread's bones while their screen is on the way (lazy/fallback.tsx), apart from the components so it is tested without the app.

const REMOTE = "(app)/code/";
/** Remote's layout: it wraps every Remote page, so what it draws first is what the page being opened draws first (`layoutOpensThread`). */
export const REMOTE_LAYOUT = `${REMOTE}_layout`;
/** Remote's settings page is a page, not a thread: a direct visit to /code/settings never flashes thread bones, and draws its own (./SettingsWait.tsx), not a tab's title over a list's. */
export const REMOTE_SETTINGS = `${REMOTE}settings`;
const NOT_A_THREAD = [REMOTE_LAYOUT, REMOTE_SETTINGS];

/** Whether the route `key` (its path under src/app) draws a Remote thread (its session, its new session, its list's first read), so its first frame is the thread's bones (features/chat/ThreadWait.tsx). */
export function isRemoteThread(key: string): boolean {
  return key.startsWith(REMOTE) && !NOT_A_THREAD.includes(key);
}

/**
 * Whether Remote's layout, on its way at the address `pathname`, opens a thread: every Remote address but its settings page. A cold start of /code loads the
 * layout's chunk first, so drawing a tab's page here (its title over a list's bones) was a frame of the wrong page before the thread's bones.
 */
export function layoutOpensThread(pathname: string): boolean {
  return !/\/code\/settings\/?$/.test(pathname);
}
