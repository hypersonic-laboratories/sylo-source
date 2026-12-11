// A plain anchor in the desktop app's window (a link a screen draws as `<a href>`, like the sign-in screen's Terms): the window opens no new window,
// so the click would go nowhere. This reads which address an anchor's click should hand to the system instead (installDesktopWindow, nav/desktop.web.ts).
import { isOpenable } from "./new-tab.ts";

/** The part of an anchor this reads. */
export type AnchorFacts = { readonly href: string; readonly origin: string };

/**
 * The address a click on `anchor` hands to the system: a web, mail or phone address that isn't the app's own page. Undefined for a link inside the
 * app (the router's), for no anchor, and for any address the system may not be handed (`javascript:`, `file:` and the like), which stay the page's.
 */
export function externalAddress(anchor: AnchorFacts | null, pageOrigin: string): string | undefined {
  if (anchor === null || !isOpenable(anchor.href) || anchor.origin === pageOrigin) {
    return undefined;
  }
  return anchor.href;
}
