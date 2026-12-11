/**
 * Copying a secret: through expo-clipboard, marked sensitive on Android (no preview of it
 * in the keyboard or the system overlay), and cleared a minute later unless Sylo has copied something
 * else since.
 *
 *   await copySecret(password)   // then say "Copied. Clears in 1 minute."
 *
 * A copy is removed only if the clipboard still holds it: Android labels its clip and the module removes it by label, in the background too.
 * Android shows the label only to the app in front, so a copy the person made since is left alone while Sylo is in front; with Sylo behind,
 * the label can't be read and the clip is removed all the same, as a timer would. Where Sylo can only use a timer (the web, an old binary) it reads the clipboard first when it
 * may, and clears without reading where a read is refused (a browser that has not granted it, an app in the background).
 *
 * Every write goes through core/platform's `writeDeviceClipboard` (the one honest writer), which also marks the text sensitive on Android; only
 * the reads below (is it still ours?) use expo-clipboard directly.
 *
 * Web: a page can't write the clipboard while another tab or window is in front, so a clear that falls due then waits until the
 * page is back (a closed page can't clear: the copied line says so).
 *
 * iOS: expo-clipboard has no expiry or local-only option, so the copy goes through modules/sylo-pasteboard: UIPasteboard's own `expirationDate`
 * removes it after a minute even while Sylo is suspended or closed, and `localOnly` keeps it off Universal Clipboard. A binary built before
 * that module existed falls back to expo-clipboard and the timer (which can't run while Sylo is suspended: the clear happens when you come back).
 * Nothing keeps the secret but the timer's own closure for that minute, where a timer is all there is: it is written to the clipboard and dropped.
 */
import * as Clipboard from "expo-clipboard";
import { AppState, Platform } from "react-native";
import { SyloPasteboard } from "../../../modules/sylo-pasteboard";
// no extension, so Metro takes device-clipboard.web.ts on the web and device-clipboard.ts on a phone
import { writeDeviceClipboard } from "../../core/platform/device-clipboard";

/** How long a copied secret stays on the clipboard. */
export const CLEAR_AFTER_MS = 60_000;

let copies = 0;
let timer: ReturnType<typeof setTimeout> | null = null;
let stopWaiting: (() => void) | null = null;

/** A browser only lets a page write the clipboard while it is in front: the clear waits for the page to be back. */
const pageAway = (): boolean => {
  const doc = Reflect.get(globalThis, "document") as { hasFocus?: () => boolean; visibilityState?: string } | undefined;
  return doc !== undefined && (doc.visibilityState === "hidden" || doc.hasFocus?.() === false);
};

function clearOnReturn(clear: () => void): void {
  stopWaiting?.();
  const target = globalThis as unknown as {
    addEventListener?: (name: string, fn: () => void) => void;
    removeEventListener?: (name: string, fn: () => void) => void;
  };
  const names = ["focus", "visibilitychange"];
  const done = () => {
    if (pageAway()) return;
    for (const name of names) target.removeEventListener?.(name, done);
    stopWaiting = null;
    clear();
  };
  for (const name of names) target.addEventListener?.(name, done);
  stopWaiting = () => {
    for (const name of names) target.removeEventListener?.(name, done);
    stopWaiting = null;
  };
}

/**
 * Whether the clipboard still holds `secret`. Unknown (`undefined`) where a read isn't allowed: a browser asks the person before it lets a page
 * read, which Sylo never provokes a minute later, and a phone refuses a read while the app is behind.
 */
async function stillHolds(secret: string): Promise<boolean | undefined> {
  if (Platform.OS === "web") {
    const permissions = (globalThis as { navigator?: { permissions?: { query(name: { name: string }): Promise<{ state: string }> } } }).navigator?.permissions;
    const state = await permissions?.query({ name: "clipboard-read" }).then(
      (each) => each.state,
      () => undefined,
    );
    if (state !== "granted") return undefined;
  } else if (AppState.currentState !== "active") {
    return undefined;
  }
  return Clipboard.getStringAsync().then(
    // an empty read is a refused one on Android (the app is not in focus), not proof the clipboard holds something else
    (held) => (held ? held === secret : undefined),
    () => undefined,
  );
}

/**
 * Puts `secret` on the clipboard and arranges its removal; true only when it landed, so a caller says "Copied" over a clipboard that holds it and never
 * over an empty one (a browser refuses a write that does not follow the person's tap closely enough). A refused copy starts no clear. The write is the
 * first thing this does, so it starts inside the tap that asked for it when the caller has nothing to await before it.
 */
export async function copySecret(secret: string): Promise<boolean> {
  clearStaleCopies();
  const pasteboard = Platform.OS === "web" ? null : SyloPasteboard;
  if (pasteboard !== null && (Platform.OS === "ios" || pasteboard.clearIfOurs !== undefined)) {
    // the system (iOS) or the module (Android) removes it, in the background too, and only while it is still what the clipboard holds; a later
    // copy replaces it, so no timer of ours is needed
    if (timer) clearTimeout(timer);
    timer = null;
    stopWaiting?.();
    copies++;
    return pasteboard.setSecret(secret, CLEAR_AFTER_MS / 1000).then(
      () => true,
      () => false,
    );
  }
  if (!(await writeDeviceClipboard(secret, { sensitive: true }))) return false;
  const mine = ++copies;
  if (timer) clearTimeout(timer);
  stopWaiting?.();
  const clear = async () => {
    // only our own copy is cleared: a later one from Sylo owns the clipboard now, and one from elsewhere is the person's
    if (mine !== copies || (await stillHolds(secret)) === false) return;
    void writeDeviceClipboard("");
  };
  timer = setTimeout(() => {
    timer = null;
    if (pageAway()) clearOnReturn(() => void clear());
    else void clear();
  }, CLEAR_AFTER_MS);
  return true;
}

let watching = false;

/**
 * Android: a copy whose removal died with the app's process (the system closed it) is removed once the app is back, when it is old enough and
 * still Sylo's. Runs when this file loads (which is at app start) and again each time the app becomes active: Android hands the window
 * its focus a moment after that, and only then can the clip's label be read, so it asks once more shortly after each.
 */
export function clearStaleCopies(): void {
  if (Platform.OS !== "android" || SyloPasteboard?.clearStale === undefined) return;
  const stale = () => void SyloPasteboard?.clearStale?.(CLEAR_AFTER_MS / 1000).catch(() => undefined);
  stale();
  if (watching) return;
  watching = true;
  // a cold start runs this before the window has its focus, when Android still hides the clip's label: ask again once it has
  setTimeout(stale, 800);
  AppState.addEventListener("change", (state) => {
    if (state !== "active") return;
    stale();
    setTimeout(stale, 800);
  });
}

clearStaleCopies();
