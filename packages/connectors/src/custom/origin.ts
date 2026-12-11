// The one place a custom connector's URL is accepted (connectors spec, rule 118; operation `check_custom_origin`): the endpoint the person typed and
// every URL a server's documents name. It reads the text, never the network: at a home the runtime's public-only outbound is what closes a name that resolves inward.

/** The most characters of a custom URL. */
export const MAX_CUSTOM_URL = 2048;

const SPACE_OR_CONTROL = /[\s\p{Cc}\\]/u;
// A DNS label: letters, digits and inner hyphens. The last label is a top-level domain, which has a letter in it (so no number is one).
const LABEL = /^(?:[a-z0-9]|[a-z0-9][a-z0-9-]{0,61}[a-z0-9])$/;
const TLD = /^(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/;
const PRIVATE_SUFFIXES = ["local", "internal", "lan", "home.arpa", "onion", "localhost", "cloudflare-internal"] as const;
const CLOUDFLARE_NAMES = ["cloudflare.com", "cloudflare-dns.com"] as const;

/** The members of a parsed URL this package reads, from the platform's URL Standard parser (Workers, Node and the apps all have it). */
export interface ParsedUrl {
  readonly href: string;
  readonly origin: string;
  readonly protocol: string;
  readonly username: string;
  readonly password: string;
  readonly hostname: string;
  readonly port: string;
  readonly pathname: string;
  readonly hash: string;
}

// The package declares no DOM or Node globals (platform.d.ts), so the parser is reached through the global object and typed here.
const PlatformUrl = (globalThis as unknown as { readonly URL: new (text: string) => ParsedUrl }).URL;

/** Parses `text` as the URL Standard does; throws what the platform throws for text that is not a URL. */
export function parseUrl(text: string): ParsedUrl {
  return new PlatformUrl(text);
}

export type CustomOrigin = { readonly ok: true; readonly url: ParsedUrl } | { readonly ok: false };

const refused: CustomOrigin = Object.freeze({ ok: false });

function under(host: string, name: string): boolean {
  return host === name || host.endsWith(`.${name}`);
}

/**
 * Whether `url` may be talked to: `https`, port absent or 443 or 8443, no userinfo and no fragment, a DNS name of two labels or more under a
 * top-level domain (never an IP literal in any spelling, `localhost`, a single label, a private suffix or a trailing dot), none of `own` (Sylo's
 * own hosts of this environment, each matched with its subdomains) or a Cloudflare name, at most 2048 characters.
 */
export function customOrigin(url: string, own: readonly string[]): CustomOrigin {
  if (typeof url !== "string" || url.length === 0 || url.length > MAX_CUSTOM_URL || SPACE_OR_CONTROL.test(url) || !url.isWellFormed()) {
    return refused;
  }
  let parsed: ParsedUrl;
  try {
    parsed = parseUrl(url);
  } catch {
    return refused;
  }
  if (parsed.protocol !== "https:" || parsed.username !== "" || parsed.password !== "" || parsed.hash !== "" || url.includes("#")) {
    return refused;
  }
  if (parsed.port !== "" && parsed.port !== "8443") {
    return refused;
  }
  const host = parsed.hostname.toLowerCase();
  if (host.startsWith("[") || host.endsWith(".") || host.includes("%")) {
    return refused;
  }
  const labels = host.split(".");
  const tld = labels.at(-1);
  if (labels.length < 2 || tld === undefined || !TLD.test(tld) || !labels.every((label) => LABEL.test(label))) {
    return refused;
  }
  if (PRIVATE_SUFFIXES.some((suffix) => under(host, suffix)) || CLOUDFLARE_NAMES.some((name) => under(host, name))) {
    return refused;
  }
  if (own.some((name) => under(host, name.toLowerCase().replace(/^\.+/, "")))) {
    return refused;
  }
  return { ok: true, url: parsed };
}
