// The provider's consent page on the web: in a browser tab a window opened in the person's tap, which browsers allow only then, and pointed at the
// consent URL once it passed this build's check; in the desktop app the person's own browser, through the app's one opener (core/links), since
// the app's window opens no window of its own. The edge sends the browser back to the web app's /connected, which closes a window it opened. iOS
// and Android builds take browser.native.ts instead (browser.ts hands the web the file here).
//
// A window opened here is never read for being closed: a provider that answers `cross-origin-opener-policy: same-origin` (Slack does) cuts the
// opener off, and from then on `window.closed` reads true while the person is still signing in, so it can't tell closed from cut off. The web
// has no way to see the page close; the attempt ends by the edge's result, by the patience, or by Cancel (core/connect/connect-core.ts), the
// same as in the desktop app, where the page is the person's own browser.

// biome-ignore lint/correctness/useImportExtensions: without an extension, Metro takes desktop-link.ts on phones and desktop-link.web.ts on the web.
import { desktopLinkInvoke } from "../links/desktop-link";
import { openViaDesktop } from "../links/desktop-open.ts";
import type { ConsentBrowser } from "./connect-core.ts";

const FEATURES = "popup,width=520,height=720";

/** What the page opens with: swapped for fakes in tests. */
export interface ConsentIo {
  /** The desktop app's way to hand an address to the system, in its window alone. */
  readonly desktop: () => ((url: string) => Promise<unknown>) | undefined;
  readonly openWindow: (url: string, name: string, features: string) => Window | null;
  readonly assign: (url: string) => void;
}

const DEVICE: ConsentIo = {
  desktop: desktopLinkInvoke,
  openWindow: (url, name, features) => window.open(url, name, features),
  assign: (url) => window.location.assign(url),
};

export function consentBrowser(io: ConsentIo = DEVICE): ConsentBrowser {
  return {
    begin: () => {
      const desktop = io.desktop();
      if (desktop !== undefined) {
        // Nothing to ready: the person's browser opens once the address passed the check. Where the system would not open one, it says so at once;
        // where it did, the page can't tell when the person is back, so the result, the patience and Cancel end the wait.
        return {
          show: async (url) => ((await openViaDesktop(desktop, url)) ? new Promise<never>(() => undefined) : "unopened"),
          close: () => undefined,
        };
      }
      const page = io.openWindow("", "sylo-connect", FEATURES);
      return {
        show: (url) =>
          new Promise<never>(() => {
            if (page === null) {
              // A browser that opened no window: the app's own page goes there, and the sync tells how it ended once it's back.
              io.assign(url);
              return;
            }
            page.location.href = url;
            // Never settles: the result, the patience and Cancel end the wait (see the head of this file for why the window is not watched).
          }),
        close: () => page?.close(),
      };
    },
  };
}
