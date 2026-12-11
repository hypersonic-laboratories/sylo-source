// Where a page the plain fetch brought stands with its site: a check for people, or a refusal by the site's bot protection, found by what the site sent
// (its status, its headers, and the origins and paths of the page's scripts, frames, forms and stylesheets), never by the page's words or title. The kinds
// are the ones the browser box tells of a tab's page (the browser-box spec, rule 32), so both reads tell the model the same kind of fact.
import { type Element, elementsIn } from "./readable.ts";

/** The checks for people known by their structure: as the box names them. */
export type CheckKind = "cloudflare" | "turnstile" | "recaptcha" | "hcaptcha" | "human" | "datadome" | "arkose" | "akamai" | "captcha";
/** The bot protections whose own answer refuses the fetch outright. */
export type RefusalKind = "datadome" | "imperva" | "cloudflare" | "akamai";

/** What the response shows: a check that asks, or a refusal; empty for neither. */
export interface FetchStanding {
  readonly check?: CheckKind;
  readonly refused?: RefusalKind;
}

/** What `fetchStanding` reads of a response: where it ended, its status and headers, and its body when that is an HTML page. */
export interface FetchedResponse {
  readonly url: string;
  readonly status: number;
  readonly headers?: { get(name: string): string | null };
  readonly html?: string;
}

/** What a vendor's script or frame is on a page: a check that is the whole page, a widget a page may hold, or a refusal. */
type Found = { readonly page: CheckKind } | { readonly widget: CheckKind } | { readonly refused: RefusalKind };

/**
 * The standing of a fetched response. A refusal first, then a check that is the page itself, then a widget's check, which counts only on a response
 * that came with an error status: on a page that loaded, a widget is the page's own (a form's), and the page is read.
 */
export function fetchStanding(response: FetchedResponse): FetchStanding {
  const found = [...headerFinds(response), ...markupFinds(response)];
  const refusal = found.find((each) => "refused" in each);
  if (refusal !== undefined && "refused" in refusal) {
    return { refused: refusal.refused };
  }
  const page = found.find((each) => "page" in each);
  if (page !== undefined && "page" in page) {
    return { check: page.page };
  }
  const widget = response.status >= 400 ? found.find((each) => "widget" in each) : undefined;
  return widget !== undefined && "widget" in widget ? { check: widget.widget } : {};
}

// Cloudflare marks every challenge it answers with `cf-mitigated: challenge`. Akamai's edge names itself in `server` on an answer it made, not the origin.
function headerFinds(response: FetchedResponse): Found[] {
  const header = (name: string) => (response.headers?.get(name) ?? "").trim().toLowerCase();
  const found: Found[] = [];
  if (header("cf-mitigated") === "challenge") {
    found.push({ page: "cloudflare" });
  }
  if (response.status >= 400 && response.status < 500 && header("server") === "akamaighost") {
    found.push({ refused: "akamai" });
  }
  return found;
}

const ATTRIBUTES = ["src", "href", "action", "id"] as const;

function markupFinds(response: FetchedResponse): Found[] {
  if (response.html === undefined) {
    return [];
  }
  const found: Found[] = [];
  for (const element of elementsIn(response.html, ATTRIBUTES)) {
    const each = elementFind(element, response);
    if (each !== undefined) {
      found.push(each);
    }
  }
  return found;
}

// HUMAN's press-and-hold is its element; a form that posts its answer to `/errors/validateCaptcha` is a site's own picture CAPTCHA (Amazon's); Cloudflare's
// own error page (a firewall rule, a rate limit) links its stylesheet from the site's `/cdn-cgi/styles/`; anything else is a script's or a frame's address.
function elementFind(element: Element, response: FetchedResponse): Found | undefined {
  const { name, attributes } = element;
  if (attributes.id === "px-captcha") {
    return { page: "human" };
  }
  if (name === "form" && attributes.action !== undefined && addressOf(attributes.action, response.url)?.pathname === "/errors/validateCaptcha") {
    return { page: "captcha" };
  }
  if (name === "link" && attributes.href !== undefined && response.status >= 400 && response.status < 500) {
    const path = addressOf(attributes.href, response.url)?.pathname ?? "";
    return path === "/cdn-cgi/styles/cf.errors.css" ? { refused: "cloudflare" } : undefined;
  }
  if ((name === "script" || name === "iframe" || name === "frame") && attributes.src !== undefined) {
    const address = addressOf(attributes.src, response.url);
    return address === undefined ? undefined : sourceFind(address, name === "script");
  }
  return undefined;
}

/** A script's or a frame's address, read against the page's own; undefined when it is none or no http or https one. */
function addressOf(value: string, base: string): URL | undefined {
  try {
    const address = new URL(value, base);
    return address.protocol === "https:" || address.protocol === "http:" ? address : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A vendor's script or frame by its origin and path. On the site itself: Cloudflare's challenge page orchestrates its challenge from
 * `/cdn-cgi/challenge-platform/.../orchestrate/` (an ordinary page's script of that platform is none), Akamai's challenge page runs `/_sec/cp_challenge/`, and
 * Imperva's block page is an iframe of `/_Incapsula_Resource` (the script of that path on an ordinary page is none).
 */
function sourceFind(address: URL, script: boolean): Found | undefined {
  const path = address.pathname;
  if (path.startsWith("/cdn-cgi/challenge-platform/") && path.includes("/orchestrate/")) {
    return { page: "cloudflare" };
  }
  if (path.startsWith("/_sec/cp_challenge/")) {
    return { page: "akamai" };
  }
  if (!script && path === "/_Incapsula_Resource") {
    return { refused: "imperva" };
  }
  const host = address.hostname.toLowerCase();
  return VENDORS.find((vendor) => vendor.hosts.some((domain) => host === domain || host.endsWith(`.${domain}`)))?.kind(address, script);
}

/** Each vendor's own domains, and what a script or frame of them is by its path, query or fragment. */
const VENDORS: readonly { readonly hosts: readonly string[]; readonly kind: (address: URL, script: boolean) => Found | undefined }[] = [
  { hosts: ["challenges.cloudflare.com"], kind: () => ({ widget: "turnstile" }) },
  { hosts: ["google.com", "recaptcha.net"], kind: recaptchaFind },
  { hosts: ["hcaptcha.com"], kind: hcaptchaFind },
  // DataDome's page is its check whole (a picture, a slider or the device check that passes by itself); its frame's `t=bv` is its block page.
  { hosts: ["captcha-delivery.com"], kind: (address) => (address.searchParams.get("t") === "bv" ? { refused: "datadome" } : { page: "datadome" }) },
  { hosts: ["arkoselabs.com", "funcaptcha.com"], kind: () => ({ widget: "arkose" }) },
];

// reCAPTCHA's script and frames live under `/recaptcha/`. Its invisible kind asks nothing until it shows a picture: a frame of `size=invisible`, or the
// script of v3, which names a site key in `render` (the checkbox's script names none, `explicit` or `onload`).
function recaptchaFind(address: URL, script: boolean): Found | undefined {
  const path = address.pathname;
  if (!path.startsWith("/recaptcha/")) {
    return undefined;
  }
  const render = address.searchParams.get("render");
  const invisible = script ? render !== null && render !== "explicit" && render !== "onload" : address.searchParams.get("size") === "invisible";
  return invisible ? undefined : { widget: "recaptcha" };
}

// hCaptcha's frames name their size in the fragment; its invisible kind asks nothing until it shows its challenge.
function hcaptchaFind(address: URL, script: boolean): Found | undefined {
  const size = script ? null : new URLSearchParams(address.hash.replace(/^#/u, "")).get("size");
  return size === "invisible" ? undefined : { widget: "hcaptcha" };
}
