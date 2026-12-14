// The web billing's page, opened from the iPhone in the person's default browser: never a sheet inside the app, and never the authentication session
// that ../open-stripe.ts draws over the app, as the App Store takes a link out only to the browser. Only an https page of Stripe's is ever opened.
import { type LinkPorts, openSystem } from "../../links/open-url.ts";
import type { StripeOpened } from "../open-stripe.ts";
import { stripePageToOpen } from "../stripe-page.ts";

/** Hands the page the backend made for this account and plan to the system's browser; undefined when it isn't Stripe's or the system didn't take it. */
export async function openWebBilling(url: string, ports?: LinkPorts): Promise<StripeOpened | undefined> {
  // the system reads the page by its own rules, so it is handed the address as checked, never the response's own string
  const page = stripePageToOpen(url);
  if (page === undefined) {
    return undefined;
  }
  return (await openSystem(page, ports)) ? { kind: "elsewhere" } : undefined;
}
