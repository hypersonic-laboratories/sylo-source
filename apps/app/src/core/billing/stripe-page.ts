// Which pages the app will open as Stripe's, whatever a response said.

/** The two hosts Stripe serves the pages the backend hands back from: Checkout and the customer portal. */
const STRIPE_HOSTS: ReadonlySet<string> = new Set(["checkout.stripe.com", "billing.stripe.com"]);

/** Whether a URL is an https page on one of those hosts, on the default port and with no user name in it. */
export function isStripePage(url: string): boolean {
  // the parser trims space and drops tabs and newlines, so a padded string would otherwise open as the page it spells
  if (url !== url.trim() || /[\t\n\r]/.test(url)) {
    return false;
  }
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && STRIPE_HOSTS.has(parsed.hostname) && parsed.port === "" && parsed.username === "" && parsed.password === "";
  } catch {
    return false;
  }
}
