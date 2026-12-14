// Which pages the app will open as Stripe's, whatever a response said.

/** The two hosts Stripe serves the pages the backend hands back from: Checkout and the customer portal. */
const STRIPE_HOSTS: ReadonlySet<string> = new Set(["checkout.stripe.com", "billing.stripe.com"]);

/** Printable ASCII with no backslash: parsers strip, encode or map a space, a control, a tab or newline, DEL and any other character each its own way. */
const PLAIN = /^[!-[\]-~]+$/u;

/**
 * The page to open for a URL a response named, written as the parser that checked it writes it; undefined unless it is an https page on one of those hosts.
 * An opener reads what it is handed by its own rules (iOS by RFC 3986, where `host\@evil` names evil's host), so only this serialization is ever opened,
 * and only from a URL whose authority is the bare host, which every parser reads alike: no user info, port, escape, upper case or missing slash.
 */
export function stripePageToOpen(url: string): string | undefined {
  if (!PLAIN.test(url)) {
    return undefined;
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  const bare = `https://${parsed.hostname}/`;
  const stripe = parsed.protocol === "https:" && STRIPE_HOSTS.has(parsed.hostname) && parsed.port === "" && parsed.username === "" && parsed.password === "";
  return stripe && url.startsWith(bare) && parsed.href.startsWith(bare) ? parsed.href : undefined;
}
