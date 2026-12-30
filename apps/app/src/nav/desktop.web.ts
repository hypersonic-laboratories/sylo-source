import { onOutdated } from "../core/chat/outdated.ts";
import { windowHome } from "../core/desktop/home.web.ts";
import { externalAddress } from "../core/links/desktop-anchor.ts";
import { desktopLinkInvoke } from "../core/links/desktop-link.web.ts";
import { openViaDesktop } from "../core/links/desktop-open.ts";

/** The desktop app's window (apps/desktop): Tauri serves the web build from these hosts (main.rs may_load). */
export const DESKTOP =
  typeof location !== "undefined" &&
  (location.protocol === "tauri:" ||
    location.hostname === "tauri.localhost" ||
    // Dev only: a browser tab that stands in for the desktop window (a headless look at its pages), set once with localStorage "sylo-dev-desktop" = "1".
    (typeof __DEV__ !== "undefined" && __DEV__ && typeof localStorage !== "undefined" && localStorage.getItem("sylo-dev-desktop") === "1"));

/**
 * What the native side tells the page when the person picks a menu item that opens a place in it: Computer use settings… in the Mac's menu bar
 * item (apps/desktop tray.rs), and Check for Updates… in its app menu (apps/desktop src/updates).
 */
const MENU_EVENT = "sylo:menu";

/** The places a menu item opens. */
export type MenuPlace = "computer-use" | "updates";

/**
 * The window's page menu (Back, Reload, Print) is a browser's: fields, links and selected words keep theirs. A plain anchor to another address opens
 * in the person's browser, since the window opens no new window of its own (core/links).
 */
export function installDesktopWindow() {
  if (!DESKTOP) return;
  // Refused as too old: on the Mac that hosts your Sylo, its agent updates the app; elsewhere the Mac says not_home and the chat asks the person.
  onOutdated(() => void windowHome(true).updateNeeded());
  // After the page's own handlers (a link that opens itself with an onPress has said so by preventing the click's default): once, from the one place.
  document.addEventListener("click", (e) => {
    const anchor = e.target instanceof Element ? e.target.closest("a[href]") : null;
    const address = e.defaultPrevented || anchor === null ? undefined : externalAddress(anchor as HTMLAnchorElement, location.origin);
    const invoke = address === undefined ? undefined : desktopLinkInvoke();
    if (address !== undefined && invoke !== undefined) {
      e.preventDefault();
      void openViaDesktop(invoke, address);
    }
  });
  document.addEventListener("contextmenu", (e) => {
    const t = e.target as Element | null;
    if (e.defaultPrevented || t?.closest("input, textarea, [contenteditable='true'], a[href]") || !(window.getSelection()?.isCollapsed ?? true)) return;
    e.preventDefault();
  });
}

/** Calls `open` when the person picks one of those menu items; the native side has shown the window by then. */
export function onMenuBar(open: (place: MenuPlace) => void) {
  if (!DESKTOP) return;
  window.addEventListener(MENU_EVENT, (e) => {
    if (e instanceof CustomEvent && (e.detail === "computer-use" || e.detail === "updates")) open(e.detail);
  });
}

/** What the native side tells the page when the person clicks one of its notifications: the notification's kind (apps/desktop src/notify). */
const NOTIFY_EVENT = "sylo:notify";

/** The kinds a notification click names: `chat` is a chat with a person or a group (features/people-chats/desk-alerts.ts). */
export type NotifiedKind = "message" | "card" | "task" | "chat";

/** Calls `open` with the kind when the person clicks a notification of the app's; the native side has shown the window by then. */
export function onNotificationClick(open: (kind: NotifiedKind) => void): () => void {
  if (!DESKTOP) return () => {};
  const heard = (e: Event) => {
    if (e instanceof CustomEvent && (e.detail === "message" || e.detail === "card" || e.detail === "task" || e.detail === "chat")) open(e.detail);
  };
  window.addEventListener(NOTIFY_EVENT, heard);
  return () => window.removeEventListener(NOTIFY_EVENT, heard);
}
