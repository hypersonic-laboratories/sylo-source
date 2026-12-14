// Stripe's own page, opened as it is: no confirm sheet of ours and no passkey in front of it (the person's Pay, on Stripe's page, is the one confirm).
// The web leaves in the same tab and comes back at the Plan screen; a phone opens Stripe's page in the system's browser session and comes back by the
// app's own scheme; the desktop app hands it to the person's own browser (its window loads only the app's pages) and stays, and the backend's page
// sends the person back to it. Only an https page of Stripe's is ever opened, whatever a response said.
import { BILLING_APP_PATH, type BillingReturn, CHECKOUT_PARAM } from "@sylo/protocol/api/billing";
import * as Linking from "expo-linking";
import * as WebBrowser from "expo-web-browser";
import { Platform } from "react-native";
// biome-ignore lint/correctness/useImportExtensions: without an extension, Metro takes desktop-link.ts on phones and desktop-link.web.ts on the web.
import { desktopLinkInvoke } from "../links/desktop-link";
import { openViaDesktop } from "../links/desktop-open.ts";
import { stripePageToOpen } from "./stripe-page.ts";

/** How Stripe's page was opened: this page left for it, the person's own browser has it while the desktop app's window stays, or the person came back. */
export type StripeOpened =
  | { readonly kind: "left" }
  | { readonly kind: "elsewhere" }
  | {
      readonly kind: "back";
      /** What the return said of how Stripe's page was left (`done`, `cancelled`), when the app was opened by it. */
      readonly checkout: string | undefined;
    };

/** What opening does things with: swapped for fakes in tests. */
export interface StripePorts {
  readonly os: string;
  /** The desktop app's way to hand an address to the person's browser, in its window alone (core/links). */
  readonly desktop: ((url: string) => Promise<boolean>) | undefined;
  /** This page goes to the address, in the same tab. */
  leave(url: string): void;
  /** The system's browser session, which ends when a page opens `back` (or an address under it) or the person closes it. */
  session(url: string, back: string): Promise<{ readonly type: string; readonly url?: string }>;
}

const DEVICE: StripePorts = {
  os: Platform.OS,
  get desktop() {
    const invoke = desktopLinkInvoke();
    return invoke === undefined ? undefined : (url: string) => openViaDesktop(invoke, url);
  },
  leave: (url) => window.location.assign(url),
  session: (url, back) => WebBrowser.openAuthSessionAsync(url, back),
};

/** Where Stripe should send this device back to: the desktop app's window to the backend's page, the web to its Plan screen, a phone to the app. */
export function returnTarget(ports: StripePorts = DEVICE): BillingReturn {
  if (ports.os !== "web") {
    return "app";
  }
  return ports.desktop === undefined ? "web" : "desktop";
}

/** The `checkout` member of the address the app was opened at, which the backend's return writes from a closed list. */
export function checkoutOf(address: string): string | undefined {
  const query = address.split("#")[0]?.split("?")[1] ?? "";
  for (const member of query.split("&")) {
    const [name, value] = member.split("=");
    if (name === CHECKOUT_PARAM && value !== undefined) {
      return value;
    }
  }
  return undefined;
}

/**
 * Opens Stripe's page; undefined when the URL isn't one of Stripe's or the desktop app's browser didn't take it. On the web this leaves the page
 * (resolving never matters then); in the desktop app it resolves once the person's browser has the page; on a phone it resolves when the person
 * comes back or closes the browser. The caller reads the plan again when the person is back.
 */
export async function openStripe(url: string, ports: StripePorts = DEVICE): Promise<StripeOpened | undefined> {
  // each way below reads the page by its own rules (a phone's session by the platform's), so each is handed the address as checked
  const page = stripePageToOpen(url);
  if (page === undefined) {
    return undefined;
  }
  const desktop = ports.desktop;
  if (ports.os === "web" && desktop !== undefined) {
    return (await desktop(page)) ? { kind: "elsewhere" } : undefined;
  }
  if (ports.os === "web") {
    ports.leave(page);
    return { kind: "left" };
  }
  // The address the session ends at is the app's Plan screen with no query: Android's session ends on a return that starts with it, whatever
  // `checkout` says, and iOS's on any address under the app's scheme.
  const back = await ports.session(page, Linking.createURL(BILLING_APP_PATH));
  return { kind: "back", checkout: back.type === "success" && back.url !== undefined ? checkoutOf(back.url) : undefined };
}
