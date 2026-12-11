// The desktop app's own commands, beside Computer use's settings: reopening the app, which macOS needs before a Screen Recording grant takes
// effect, the app's updates, the system's notifications with their previews setting, and the native side's error reports. It goes through the window's bridge (hands.ts, hands.web.ts): only the desktop app's window has Tauri's own way in, so anywhere
// else nothing is sent and the answer is `unsupported`. Open at login is the bridge's too, through the page's hands (features/hands/store.ts).
// biome-ignore lint/correctness/useImportExtensions: without an extension, Metro takes hands.ts on phones and hands.web.ts on the web.
import { windowHands } from "./hands";
import type { Answer, DesktopNotice, Invoke, NativeDiagnostics, UpdateChecked, UpdateStatus } from "./hands-commands.ts";

let standIn: Invoke | undefined;

/** Dev: the made-up host the page talks to where the window has none (features/hands/devBridge), for these commands too. */
export function setAppStandIn(invoke: Invoke | undefined): void {
  standIn = invoke;
}

/**
 * Quits the app and opens it again, with its window showing. On success the page goes with the app, so the promise settles only when it
 * couldn't: refused, or `unsupported` outside Sylo.app and outside the desktop app's window.
 */
export function relaunchApp(): Promise<Answer> {
  return windowHands(true, standIn).relaunch();
}

/** Colours the desktop window's title bar like the page's backdrop (`#rrggbb`); nothing is sent from a phone or a browser tab. */
export function tintWindow(color: string): Promise<Answer> {
  return windowHands(true, standIn).tint(color);
}

/** Where the app's own update stands, or undefined where it checks for none (no feed in this build, another system, a browser tab). */
export function readAppUpdate(): Promise<UpdateStatus | undefined> {
  return windowHands(true, standIn).update();
}

/** Asks the app's feed now, and gives what it found with the state after; undefined where the app checks for none. */
export function checkAppUpdate(): Promise<{ readonly checked: UpdateChecked; readonly status: UpdateStatus } | undefined> {
  return windowHands(true, standIn).checkUpdate();
}

/**
 * Installs the update that is downloaded and opens the app again (or moves Sylo to Applications first, on a Mac that runs it from its DMG). On
 * success the page goes with the app, so this settles only when it waits for the Mac's hands to finish, or couldn't.
 */
export function installAppUpdate(): Promise<Answer<{ readonly waiting: boolean }>> {
  return windowHands(true, standIn).installUpdate();
}

/** Opens Sylo's download page for a newer .deb in the system's browser; the app picks the address, never this page. */
export function openAppDownload(): Promise<Answer> {
  return windowHands(true, standIn).openUpdateDownload();
}

/** Shows a system notification while the person isn't looking at the window; nothing is sent from a phone or a browser tab. */
export function showDesktopNotice(notice: DesktopNotice): Promise<Answer<{ readonly shown: boolean }>> {
  return windowHands(true, standIn).notify(notice);
}

/** The previews setting as the desktop app keeps it, or undefined outside the desktop app's window. */
export function readDesktopPreviews(): Promise<boolean | undefined> {
  return windowHands(true, standIn).previews();
}

export function setDesktopPreviews(on: boolean): Promise<Answer<{ readonly previews: boolean }>> {
  return windowHands(true, standIn).setPreviews(on);
}

/** What the native side has to report since the last launch, taken once; undefined outside the desktop app's window. */
export function takeNativeDiagnostics(): Promise<NativeDiagnostics | undefined> {
  return windowHands(true, standIn).takeDiagnostics();
}
