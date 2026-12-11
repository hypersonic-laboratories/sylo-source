/**
 * Where a link in the app goes:
 *
 *   openPage(url)    // a page outside the app: the in-app browser sheet on a phone, a new tab on the web, the person's browser in the desktop app
 *   openSystem(url)  // an address for the system: its browser (or the app that handles the scheme) on a phone, a new tab on the web, the same in the desktop app
 *
 * Both resolve true once the address was handed over and false when it could not be (an address that may not open, a browser or mail app the
 * system would not start), and never reject. The web never gets a popup window: a web address ends in `openInNewTab` (./new-tab.ts). In the
 * desktop app's window every address goes to the app's `link_open` command instead (./desktop-open.ts): the window opens no tab, and the system's
 * opener answers. Only http(s) addresses open a page; mailto:, tel: and sms: keep the system's own way (`Linking.openURL`, or the desktop app's
 * command). Any other scheme opens nothing. This file is the one place a link is opened: a test bans `Linking.openURL` and `window.open` everywhere else.
 */
import * as WebBrowser from "expo-web-browser";
import { Linking, Platform } from "react-native";
import { APP_ADDRESSES } from "./app-addresses.ts";
// biome-ignore lint/correctness/useImportExtensions: without an extension, Metro takes desktop-link.ts on phones and desktop-link.web.ts on the web.
import { desktopLinkInvoke } from "./desktop-link";
import { openViaDesktop } from "./desktop-open.ts";
import { isOpenable, isWebAddress, openInNewTab } from "./new-tab.ts";

/** What opening does things with: swapped for fakes in tests. */
export type LinkPorts = {
  readonly os: string;
  /** The desktop app's way to hand an address to the system, in its window alone. */
  readonly desktop: ((url: string) => Promise<boolean>) | undefined;
  openTab(url: string): Promise<boolean>;
  browserSheet(url: string): Promise<unknown>;
  system(url: string): Promise<unknown>;
  /** Whether an app here answers to an address (iOS: its scheme in `LSApplicationQueriesSchemes`; Android 11+: a `<queries>` entry). */
  canOpen(url: string): Promise<boolean>;
};

const DEVICE: LinkPorts = {
  os: Platform.OS,
  get desktop() {
    const invoke = desktopLinkInvoke();
    return invoke === undefined ? undefined : (url: string) => openViaDesktop(invoke, url);
  },
  openTab: (url) => openInNewTab(url),
  browserSheet: (url) => WebBrowser.openBrowserAsync(url),
  system: (url) => openInPlace(url),
  canOpen: (url) => Linking.canOpenURL(url),
};

/**
 * Hands an address to the system. On the web it opens in place (react-native-web's `openURL` takes a target), so a `tel:`, `sms:` or `mailto:` link that the
 * browser gives to another app leaves no empty tab behind; elsewhere it is `Linking.openURL`.
 */
function openInPlace(url: string): Promise<unknown> {
  return Platform.OS === "web" ? (Linking.openURL as (u: string, target?: string) => Promise<unknown>)(url, "_self") : Linking.openURL(url);
}

export async function openPage(url: string, ports: LinkPorts = DEVICE): Promise<boolean> {
  if (!isWebAddress(url)) {
    return false;
  }
  const desktop = ports.desktop;
  if (desktop !== undefined) {
    return desktop(url);
  }
  if (ports.os === "web") {
    return ports.openTab(url);
  }
  return ports.browserSheet(url).then(
    () => true,
    () => false,
  );
}

export async function openSystem(url: string, ports: LinkPorts = DEVICE): Promise<boolean> {
  if (!isOpenable(url)) {
    return false;
  }
  const desktop = ports.desktop;
  if (desktop !== undefined) {
    return desktop(url);
  }
  if (ports.os === "web" && isWebAddress(url)) {
    return ports.openTab(url);
  }
  return ports.system(url).then(
    () => true,
    () => false,
  );
}

/**
 * Opens an installed app on a phone, and `webUrl` (the usual way, `openSystem`) when there is no app address, the app is not there, the system refuses it, or
 * this is the web or the desktop app. `appUrl` must be one of the constants of ./app-addresses.ts: any other address never reaches the system as an app.
 * Resolves true once something was opened.
 */
export async function openApp(appUrl: string | undefined, webUrl: string, ports: LinkPorts = DEVICE): Promise<boolean> {
  const onPhone = (ports.os === "ios" || ports.os === "android") && ports.desktop === undefined;
  if (onPhone && appUrl !== undefined && APP_ADDRESSES.includes(appUrl)) {
    const opened = await ports.canOpen(appUrl).then(
      (can) =>
        can
          ? ports.system(appUrl).then(
              () => true,
              () => false,
            )
          : false,
      () => false,
    );
    if (opened) {
      return true;
    }
  }
  return openSystem(webUrl, ports);
}
