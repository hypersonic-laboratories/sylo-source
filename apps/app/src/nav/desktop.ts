/** The desktop app's window is a web build (desktop.web.ts): never on a phone. */
export const DESKTOP: boolean = false;

export function installDesktopWindow() {}

/** The places a menu item opens (desktop.web.ts). */
export type MenuPlace = "computer-use" | "updates";

export function onMenuBar(_open: (place: MenuPlace) => void) {}

/** The kinds a notification click names (desktop.web.ts). */
export type NotifiedKind = "message" | "card" | "task" | "chat";

export function onNotificationClick(_open: (kind: NotifiedKind) => void): () => void {
  return () => {};
}
