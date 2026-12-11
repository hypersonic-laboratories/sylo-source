// A link opened from the web app (the browser tab and the desktop app's window): a plain new tab, never a popup window.
// `noopener,noreferrer` are the only features passed: Chrome drops those two before it decides a popup was asked for (a size or a position makes
// the popup), the new page starts in a browsing context of its own with no opener, and it is sent no referrer, as the AI-app links always were.
// The desktop app's window never opens a window: a link there goes to the person's default browser through the app's `link_open` command
// (./desktop-open.ts), and a window a page opens anyway is handed on by apps/desktop/src-tauri/src/main.rs's `on_new_window`.

// biome-ignore lint/correctness/useImportExtensions: without an extension, Metro takes desktop-link.ts on phones and desktop-link.web.ts on the web.
import { desktopLinkInvoke } from "./desktop-link";
import { type LinkInvoke, openViaDesktop } from "./desktop-open.ts";
import { hostOf } from "./host.ts";

/** The part of `window.open` this uses: swapped for a fake in tests. */
export type OpenWindow = (url: string, target: string, features: string) => unknown;

const DEVICE_OPEN: OpenWindow = (url, target, features) => (globalThis as { open?: OpenWindow }).open?.(url, target, features);

/**
 * Only a web address opens in a tab: never `javascript:`, `data:` or the like, whatever sent it, and never one whose site cannot be read (./host.ts).
 * Everything that shows a site beside a link reads it the same way, so a link opens only where it says, and an address that can't be read opens nowhere.
 */
export const isWebAddress = (url: string) => /^https?:\/\//i.test(url) && hostOf(url) !== undefined;

/** An address that looks like a web link but may not open (no readable site): drawn as its words alone, with no link to tap. */
export const isDeadWebLink = (url: string) => /^\s*https?:/i.test(url) && !isWebAddress(url);

/** What the system may be handed: a web address, a mail address, a phone number or a text to a number (`sms:`), never `javascript:`, `data:` or the like. */
export const isOpenable = (url: string) => isWebAddress(url) || /^(mailto|tel|sms):/i.test(url);

/**
 * Opens a web address in a new tab, or in the desktop app in the person's browser. Resolves true once it was handed over, false when it could not
 * be: an address that is no web address, or (in the desktop app) a browser the system did not open. A browser tab can't tell whether the
 * browser let the new tab through, so there it says true once it asked.
 */
export function openInNewTab(url: string, open: OpenWindow = DEVICE_OPEN, desktop: LinkInvoke | undefined = desktopLinkInvoke()): Promise<boolean> {
  if (!isWebAddress(url)) {
    return Promise.resolve(false);
  }
  if (desktop !== undefined) {
    return openViaDesktop(desktop, url);
  }
  open(url, "_blank", "noopener,noreferrer");
  return Promise.resolve(true);
}

/** The part of `getSelection` this reads: swapped for a fake in tests. */
export type ReadSelection = () => { toString(): string } | null | undefined;

const DEVICE_SELECTION: ReadSelection = () => (globalThis as { getSelection?: ReadSelection }).getSelection?.();

/** Whether words are selected. A phone has no such selection. */
export function selectionHeld(read: ReadSelection = DEVICE_SELECTION): boolean {
  return (read()?.toString() ?? "") !== "";
}

/** A press event: on the web its native event is the DOM's, which has the pointer's place (the type RN gives it does not say so). */
type PointerAt = { nativeEvent: object };

const placeOf = (e: PointerAt) => e.nativeEvent as { clientX?: number; clientY?: number };

/** How far a pointer may travel between press and release and still be a tap on a link. */
export const TAP_SLOP = 4;

let down: { x: number; y: number } | null = null;

/** The pointer's place as it goes down on a link's words (web only). */
export function notePointerDown(e: PointerAt): void {
  const { clientX: x, clientY: y } = placeOf(e);
  down = typeof x === "number" && typeof y === "number" ? { x, y } : null;
}

/** A press whose pointer travelled more than a few px since it went down is a drag over the words (a selection), not a tap on the link. */
export function pressWasDrag(e: PointerAt, read: ReadSelection = DEVICE_SELECTION): boolean {
  // a key pressed on the link (Enter, ./ui/linkKeys) travels nowhere and selects nothing: it is always the link's own
  if ((e.nativeEvent as { type?: string }).type === "keydown") {
    down = null;
    return false;
  }
  const { clientX: x, clientY: y } = placeOf(e);
  const moved = down && typeof x === "number" && typeof y === "number" ? Math.hypot(x - down.x, y - down.y) : 0;
  down = null;
  return moved > TAP_SLOP || selectionHeld(read);
}
