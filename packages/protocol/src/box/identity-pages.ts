// Another company's sign-in and consent pages (the commands spec, rule 85): a page where a site asks to know who the person is at Google, Apple,
// Microsoft, Discord or any other provider. The person acts there and nothing else does, unless the level alone decides (at Transcendence,
// `consentOpen`): the edge refuses a click, a key, a typing or a fill on one with a hand-over, in the cloud's browser and in the paired Chrome alike (the
// Chrome itself no longer refuses one; older Chromes still answer `observe_only`). One check, kept here, so the two cannot differ. It uses no URL parser, so it runs wherever the protocol does, the phones' JavaScript included.
import { registrableDomain } from "./registrable-domain.ts";

/**
 * The sign-in mark, two ellipses at the end of an address: the box wrote the address of a page only the person acts on changed or with what showed it hidden (a wipe, a mask that took out a
 * separator, or the cut at the longest address that left the address no longer such a page). Written by `writtenAddress` in the browser box and read once, by `readObservation` and
 * `currentTab` (`observation.ts`), which take it off and tell it as `signInMark`: the classifiers below, and every other reader of an address, only ever see the text the box wrote before the
 * mark existed. The edge keeps a page with the mark from the task in their Chrome, and at Transcendence (`consentOpen`) it never opens.
 */
export const SIGN_IN_MARK = "……";

/** The paths of an OAuth or OpenID authorization or consent page, by the way providers write them. */
const OAUTH_PATHS: readonly RegExp[] = [
  /^\/oauth2?(\/|$)/i,
  /\/oauth2?\/(v\d+(\.\d+)?\/)?(authorize|auth|consent|authorization)/i,
  /^\/(o\/oauth2|authorize|authorization|consent|connect\/authorize|signin\/oauth|login\/oauth)(\/|$)/i,
  /^\/v\d+(\.\d+)?\/dialog\/oauth/i,
];

/** The sign-in hosts of the companies a site offers "Continue with": Google, Apple and Microsoft. A subdomain of one is the host too. */
const IDENTITY_HOSTS: readonly string[] = [
  "accounts.google.com",
  "accounts.youtube.com",
  "appleid.apple.com",
  "idmsa.apple.com",
  "account.apple.com",
  "login.microsoftonline.com",
  "login.microsoft.com",
  "login.live.com",
  "account.live.com",
  "account.microsoft.com",
  "login.windows.net",
];

/** Whether a host, in any case and with or without a trailing dot, is a sign-in host of Google, Apple or Microsoft, or a subdomain of one. */
export function isIdentityHost(host: string): boolean {
  const name = host.toLowerCase().replace(/\.$/, "");
  return IDENTITY_HOSTS.some((domain) => name === domain || name.endsWith(`.${domain}`));
}

// An https address's host: what comes after `https://` up to a port, a path, a query or a fragment, without any user part.
const HTTPS_HOST = /^https:\/\/(?:[^/?#@]*@)?([^/?#:]+)(?::\d*)?(?:[/?#]|$)/i;

/** Whether an address or origin is `https` with a host: the only kind the box fills a sign-in on. */
export function isHttps(address: string): boolean {
  return HTTPS_HOST.test(address);
}

// An https address's host, then its path (up to a query or a fragment) and its query (up to a fragment).
const HTTPS_ADDRESS = /^https:\/\/(?:[^/?#@]*@)?([^/?#:]+)(?::\d*)?([^?#]*)(?:\?([^#]*))?/i;

function paramNames(query: string): Set<string> {
  return new Set(
    query.split("&").map((part) => {
      const name = part.split("=")[0] ?? "";
      try {
        return decodeURIComponent(name.replaceAll("+", " ")).toLowerCase();
      } catch {
        return name.toLowerCase();
      }
    }),
  );
}

/** Whether an address is an OAuth authorization or consent page: a path providers use for one, or a query that asks for a grant (`client_id` with `response_type`). */
export function isOauthPage(address: string): boolean {
  const parts = address.match(HTTPS_ADDRESS);
  if (parts === null) {
    return false;
  }
  const path = parts[2] ?? "";
  if (OAUTH_PATHS.some((each) => each.test(path))) {
    return true;
  }
  const names = paramNames(parts[3] ?? "");
  return names.has("client_id") && names.has("response_type");
}

/**
 * Whether an address is another company's page where the person signs in or lets a site know who they are: an OAuth page, or a sign-in host of
 * Google, Apple or Microsoft. Your Sylo's own browser acts on none of them.
 */
export function atIdentityPage(address: string): boolean {
  const host = address.match(HTTPS_ADDRESS)?.at(1);
  return host !== undefined && (isIdentityHost(host) || isOauthPage(address));
}

/** The roles an account row of a provider's chooser has: a link, button, list item, option, menu item or row whose name holds the account's address. */
const ACCOUNT_ROW_ROLES: readonly string[] = ["link", "button", "listitem", "option", "menuitem", "row"];
const EMAIL_IN_NAME = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.\p{L}{2,}/u;

/**
 * The address an account row of a provider's chooser holds in its name, lower case, or undefined for a node that is no such row (another role, or a name with no address).
 * The one definition of a row, so the flow that picks the account and the command that routes a press on it to that flow cannot differ.
 */
export function accountRowAddress(role: string, name: string | undefined): string | undefined {
  return ACCOUNT_ROW_ROLES.includes(role) ? name?.match(EMAIL_IN_NAME)?.[0].toLowerCase() : undefined;
}

// The labels a site gives its own sign-in or account host (`accounts.shop.example`, `login.shop.example`).
const SIGN_IN_LABELS: ReadonlySet<string> = new Set([
  "accounts",
  "myaccount",
  "login",
  "signin",
  "sso",
  "auth",
  "id",
  "idp",
  "oauth",
  "oauth2",
  "identity",
  "secure",
]);

/**
 * Whether the person's own Chrome leaves a page to them: any page of `atIdentityPage`, and also a sign-in or account host of any site (a host of three
 * labels or more whose first is `accounts`, `login`, `sso` and the like). Stricter than the cloud box's own browser, which still works a site's own
 * sign-in; one definition, so the extension that refuses and the edge that tells the task before it tries cannot differ.
 */
export function atPersonOnlyPage(address: string): boolean {
  if (atIdentityPage(address)) {
    return true;
  }
  const labels = (address.match(HTTPS_ADDRESS)?.at(1) ?? "").toLowerCase().replace(/\.$/, "").split(".");
  return labels.length > 2 && SIGN_IN_LABELS.has(labels[0] ?? "");
}

// A query component decoded as a browser reads it (`+` is a space); undefined when it can't be decoded.
function decoded(text: string): string | undefined {
  try {
    return decodeURIComponent(text.replaceAll("+", " "));
  } catch {
    return undefined;
  }
}

// A parameter's name as parsers that fold spellings read it: lower case with every character but letters and digits dropped (PHP reads `redirect.uri` and `redirect uri` as
// `redirect_uri`; a stray BOM, NUL, space or `%20` is dropped by some).
function folded(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/gu, "");
}

// The query parameter `name` of a page's address, read once. `absent` when the query holds none; `unreadable` when the query holds the name more than once, spelled in any way
// but the exact one (case, a folded spelling, an encoded one: providers read the name exactly and some take the last of repeated keys or fold spellings, so a second reading
// cannot be trusted), splits on `;` (older parsers do), or cannot be decoded.
function paramOf(query: string, name: string): { readonly of: "absent" } | { readonly of: "unreadable" } | { readonly of: "value"; readonly value: string } {
  if (query.includes(";")) {
    return { of: "unreadable" };
  }
  const wanted = folded(name);
  const found: string[] = [];
  let exact = true;
  for (const part of query.split("&")) {
    const at = part.indexOf("=");
    const rawName = at === -1 ? part : part.slice(0, at);
    if (folded(decoded(rawName) ?? rawName) !== wanted) {
      continue;
    }
    exact &&= rawName === name;
    const value = decoded(at === -1 ? "" : part.slice(at + 1));
    if (value === undefined) {
      return { of: "unreadable" };
    }
    found.push(value);
  }
  if (found.length === 0) {
    return { of: "absent" };
  }
  return found.length === 1 && exact ? { of: "value", value: found[0] ?? "" } : { of: "unreadable" };
}

// An address is read strictly, as a browser and a URL parser alike would read it and no other way, and by one function (`readable`): an absolute `https` address of printable
// ASCII only (the box writes a long address cut with an ellipsis, and a cut address ends in a character outside the range), no space or control character and no backslash,
// a plain DNS host (letters, digits, `-` joined by `.`: no user name before an `@`, no percent sign, no bracket) and at most a port, then a path and a query or nothing, no
// fragment at all (a fragment is never read, so it is never allowed), a query that holds no `;` (older parsers split on it) and no address inside the path or a value (below).
// The classes are disjoint, so the match is linear.
const READABLE = /^https:\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)*)(?::[0-9]{1,5})?(?=[/?]|$)(([^?#]*)(?:\?([^#]*))?)$/iu;
// The query values that carry an address by design, each read by its own rule: the return address and the continue address of a request, and the scopes (Google writes them as addresses).
// `app_domain` is the site that asked, written as an address by Google's chooser; it is read by its own rule too (`providerRequest`).
const ADDRESS_VALUES: ReadonlySet<string> = new Set(["redirect_uri", "continue", "scope", "app_domain"]);
// A text that holds an address (a scheme and two slashes) or starts with two slashes or backslashes (a protocol-relative one).
const EMBEDDED_ADDRESS = /:[/\\]{2}|^[/\\]{2}/u;
// The longest DNS name.
const HOST_MAX = 253;
// How often a path or a value is decoded before it is read as final.
const DECODES = 3;

interface Readable {
  readonly host: string;
  /** Everything after the host and port, as written: the path and the query with its `?`. */
  readonly rest: string;
  readonly path: string;
  readonly query: string;
}

// A query part's name is plain letters, digits, `_` and `-` as written (an empty part has none; a `.` is folded to `_` by PHP, so `redirect.uri` is `redirect_uri` to some parsers). The box's wipe replaces whole strings, `&` and `=` among them, so a key can be
// missing from the address it writes (`...&[secret]`), and parsers differ on `%uXXXX`, `+`, a bracket or a folded spelling of a name: any such name makes the address unreadable.
function plainName(part: string): boolean {
  const at = part.indexOf("=");
  const name = at === -1 ? part : part.slice(0, at);
  return name === "" ? part === "" : /^[A-Za-z0-9_-]+$/u.test(name);
}

// Whether a path or a value, decoded until it stops changing (at most `DECODES` times), holds no address. One still changing after that, or one that cannot be decoded, holds one.
function holdsNoAddress(text: string): boolean {
  let current = text;
  for (let round = 0; round <= DECODES; round += 1) {
    let next: string;
    try {
      next = decodeURIComponent(current);
    } catch {
      return false;
    }
    if (EMBEDDED_ADDRESS.test(current)) {
      return false;
    }
    if (next === current) {
      return true;
    }
    current = next;
  }
  return false;
}

/** An address read in full, or undefined for any address that cannot be (the one place an address is read for a consent; used for the page and for every address inside it). */
function readable(address: string): Readable | undefined {
  if (address.includes("\\") || address.includes("#") || /[^\u0021-\u007e]/u.test(address)) {
    return undefined;
  }
  const parts = address.match(READABLE);
  const host = parts?.at(1);
  const path = parts?.at(3) ?? "";
  const query = parts?.at(4) ?? "";
  if (parts === null || host === undefined || host.length > HOST_MAX || query.includes(";") || !holdsNoAddress(path)) {
    return undefined;
  }
  for (const part of query.split("&")) {
    const at = part.indexOf("=");
    if (!plainName(part) || (at !== -1 && !ADDRESS_VALUES.has(part.slice(0, at)) && !holdsNoAddress(part.slice(at + 1)))) {
      return undefined;
    }
  }
  return { host: host.toLowerCase(), rest: parts.at(2) ?? "", path, query };
}

// The sites a consent is never sent back to, whatever the person typed: where anyone can deploy a page that receives what is sent to it (Apps Script web apps, Sites, shared
// documents), and the sites a person searches or signs in with.
const NEVER_A_RETURN: ReadonlySet<string> = new Set(["google.com", "bing.com", "duckduckgo.com", "yahoo.com", "sharepoint.com", "live.com"]);

/**
 * Whether `host` is one of the sites the person typed (`typedSites`, hosts) or a subdomain of one, and the same tenant of its registrable domain: typing `railway.app` admits its
 * tenants, typing `good.railway.app` admits only that one, and `attacker.tumblr.com` is not `tumblr.com`. Never a site where anyone deploys a page (`NEVER_A_RETURN`) and never an
 * identity provider's host. Walks the host's own suffixes, so it is linear in the host however many sites were typed.
 */
function sameSite(host: string, typed: ReadonlySet<string>): boolean {
  const site = registrableDomain(host);
  if (site === undefined || NEVER_A_RETURN.has(site) || isIdentityHost(host)) {
    return false;
  }
  let candidate = host;
  for (;;) {
    if (typed.has(candidate) && registrableDomain(candidate) === site) {
      return true;
    }
    const dot = candidate.indexOf(".");
    if (dot === -1) {
      return false;
    }
    candidate = candidate.slice(dot + 1);
  }
}

// An identity provider's sign-in pages are open by namespace, host by host: the request, the account chooser, the identifier step and the confirm and consent hops all live there and
// change their names from year to year. Each path is plain segments (letters, digits, `_`, `.` and `-`, never `.` or `..` alone), no trailing slash, no encoding and no `adminconsent`, so a path a browser or a
// server reads another way (`/adminconsent/..;/authorize`, `%2e%2e`, `//`) is never one. A consent for a whole organisation is not here.
const SEGMENTS = String.raw`(?:/(?!\.{1,2}(?:/|$))[A-Za-z0-9_.-]+){0,6}`;
const NAMESPACES: ReadonlyMap<string, RegExp> = new Map([
  ["accounts.google.com", new RegExp(`^/(?:o/oauth2|v3/signin|signin/oauth)${SEGMENTS}$`, "u")],
  ["login.live.com", new RegExp(`^/(?:oauth20_authorize\\.srf|ppsecure${SEGMENTS})$`, "u")],
  ["appleid.apple.com", new RegExp(`^/auth/authorize${SEGMENTS}$`, "u")],
]);
// Microsoft's sign-in request names its tenant first: `common`, `organizations`, `consumers`, a GUID or a DNS name (labels of letters, digits and `-` with a dot).
const MICROSOFT_REQUEST = /^\/([^/]+)\/oauth2\/(?:v2\.0\/)?authorize$/u;
const TENANT_GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const TENANT_DNS = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/u;

function requestPath(host: string, path: string): boolean {
  if (host === "login.microsoftonline.com") {
    const tenant = path.match(MICROSOFT_REQUEST)?.at(1);
    return (
      tenant !== undefined &&
      (tenant === "common" || tenant === "organizations" || tenant === "consumers" || TENANT_GUID.test(tenant) || TENANT_DNS.test(tenant))
    );
  }
  return !/adminconsent/iu.test(path) && NAMESPACES.get(host)?.test(path) === true;
}
// Where a request's answer may be sent: in the query (`query`) or as a posted form (`form_post`); a fragment or a message to the opener survives a redirect off the typed site.
const RESPONSE_MODES: ReadonlySet<string> = new Set(["query", "form_post"]);
// What a request may ask of the page: nothing, a sign-in or the account chooser. `consent` is left out (Microsoft's tick that consents for a whole organisation sits on this step), and so is `admin_consent`.
const PROMPTS: ReadonlySet<string> = new Set(["none", "login", "select_account"]);
// A sign-in page of a site's own that is open at its bare address alone: the front page or one of these paths, with at most a slash after (compared as written, case apart).
const ENTRY_POINT = /^(?:\/|\/(?:login|signin|sign-in|sign_in|sso|log-in|log_in|logon)\/?)?$/iu;

// A parameter that is there exactly once, spelled exactly, with a value that is not empty.
function once(query: string, name: string): string | undefined {
  const reading = paramOf(query, name);
  return reading.of === "value" && reading.value !== "" ? reading.value : undefined;
}

// Whether every space-separated word of `value` is in `allowed` (no empty word).
function onlyWords(value: string, allowed: ReadonlySet<string>): boolean {
  return value.split(" ").every((word) => allowed.has(word));
}

// `response_mode` absent or one that answers in the query or a form, and `prompt` absent or one that asks nothing of an administrator or an organisation.
function asksNothingMore(query: string): boolean {
  const mode = paramOf(query, "response_mode");
  const prompt = paramOf(query, "prompt");
  const modeFine = mode.of === "absent" || (mode.of === "value" && RESPONSE_MODES.has(mode.value));
  return modeFine && (prompt.of === "absent" || (prompt.of === "value" && onlyWords(prompt.value, PROMPTS)));
}

// An identity provider's sign-in page that returns to a site the person typed: a page in the provider's sign-in namespace, one `client_id`, `response_type` exactly `code`, `response_mode`
// absent or one that answers in the query or a form, one readable `redirect_uri` with no query of its own on a site they typed, `prompt` absent or one that asks nothing of an
// administrator or an organisation. The continuation parameters are addresses that must agree with it, not reasons to close it: `app_domain` is the same site as the return, and `continue`
// stays at the provider's own sign-in namespace and names no client or return but the outer ones.
function providerRequest(page: Readable, typed: ReadonlySet<string>): boolean {
  if (!isIdentityHost(page.host) || !requestPath(page.host, page.path) || page.path.includes("..")) {
    return false;
  }
  const returnTo = once(page.query, "redirect_uri");
  const back = returnTo === undefined || returnTo.includes("?") ? undefined : readable(returnTo);
  const client = once(page.query, "client_id");
  if (
    client === undefined ||
    once(page.query, "response_type") !== "code" ||
    back === undefined ||
    !sameSite(back.host, typed) ||
    !asksNothingMore(page.query)
  ) {
    return false;
  }
  return appDomainAgrees(page.query, back.host) && continueAgrees(page, client, returnTo ?? "");
}

// `app_domain`, when there, is an address of the same registrable site as the return (and a site they typed); anything else about it closes the page.
function appDomainAgrees(query: string, returnHost: string): boolean {
  const named = paramOf(query, "app_domain");
  if (named.of === "absent") {
    return true;
  }
  const site = named.of === "value" ? readable(named.value) : undefined;
  return site !== undefined && registrableDomain(site.host) === registrableDomain(returnHost) && (site.rest === "" || site.rest === "/");
}

// `continue`, when there, is an address at the same registrable domain as the page and in its sign-in namespace, with no `continue` or `app_domain` of its own, an ask of no more than the outer
// one, and, where it names a `client_id` or a `redirect_uri`, the same ones: it can neither bring a return of its own nor another client. A single empty fragment (Google ends it with one) is dropped.
function continueAgrees(page: Readable, client: string, returnTo: string): boolean {
  const next = paramOf(page.query, "continue");
  if (next.of === "absent") {
    return true;
  }
  const inner = next.of === "value" ? readable(next.value.endsWith("#") ? next.value.slice(0, -1) : next.value) : undefined;
  if (
    inner === undefined ||
    registrableDomain(inner.host) !== registrableDomain(page.host) ||
    !requestPath(inner.host, inner.path) ||
    inner.path.includes("..")
  ) {
    return false;
  }
  for (const name of ["continue", "app_domain"]) {
    if (paramOf(inner.query, name).of !== "absent") {
      return false;
    }
  }
  const same = (name: string, expected: string): boolean => {
    const own = paramOf(inner.query, name);
    return own.of === "absent" || (own.of === "value" && own.value === expected);
  };
  return same("client_id", client) && same("redirect_uri", returnTo) && asksNothingMore(inner.query);
}

/** What an open provider page binds the sign-in to: the provider's host and the client that asked. */
export interface ProviderFlow {
  readonly host: string;
  readonly client: string;
}

/** The flow an open provider page (`consentOpen`) belongs to, or undefined for any other address. */
export function providerFlow(address: string, typed: ReadonlySet<string>): ProviderFlow | undefined {
  try {
    const page = readable(address);
    const client = page === undefined ? undefined : once(page.query, "client_id");
    return page !== undefined && client !== undefined && providerRequest(page, typed) ? { host: page.host, client } : undefined;
  } catch {
    return undefined;
  }
}

const HOP_PARAMS: ReadonlySet<string> = new Set(["client_id", "authuser", "hl", "flowName", "flowEntry", "service", "o2v", "dsh", "ifkv", "ddm"]);
function hopParamsPlain(query: string): boolean {
  const names = query
    .replace(/^\?/u, "")
    .split("&")
    .filter((pair) => pair !== "");
  return names.every((pair) => HOP_PARAMS.has(pair.split("=")[0] ?? ""));
}

/**
 * Whether `address` is a later page of the flow `flow` that carries no request of its own: the same provider host, in its sign-in namespace, with no return, continuation or site of its own
 * and, when it names a client, that same one. The caller holds the flow to the tab and the run it opened in and ends it when the tab leaves the provider.
 */
export function providerHop(address: string, flow: ProviderFlow): boolean {
  try {
    const page = readable(address);
    if (page === undefined || page.host !== flow.host || !requestPath(page.host, page.path) || page.path.includes("..")) {
      return false;
    }
    // Only Google's known plain display and routing params are let through: anything else (`part`, `request_uri`, `state`, a login hint, a token) can hold a request of its own.
    if (!hopParamsPlain(page.query)) {
      return false;
    }
    const client = paramOf(page.query, "client_id");
    return client.of === "absent" || (client.of === "value" && client.value === flow.client);
  } catch {
    return false;
  }
}

function consentOpenUnchecked(address: string, typed: ReadonlySet<string>): boolean {
  const page = readable(address);
  if (page === undefined) {
    return false;
  }
  if (isIdentityHost(page.host)) {
    return providerRequest(page, typed);
  }
  // A site's own sign-in host (S1), open at its bare entry address alone: a sign-in word as the first label, a site the person typed, and the address after the host is the front page or
  // one fixed sign-in path, compared as written, with no query and no fragment at all. A site's whole auth app lives on that host (grants, installs, device codes, tickets, assertions) in
  // grammars nobody here defines, so nothing with a parameter or a deeper path is open; the press judge has those.
  return !atIdentityPage(address) && atPersonOnlyPage(address) && sameSite(page.host, typed) && ENTRY_POINT.test(page.rest);
}

/**
 * Whether a page the task may not act on today is open to it because the level alone decides (at Transcendence), by the browser's own address and the sites the person
 * typed alone (`typedSites`). Total and closed by default: only two shapes are open, and every other address, every address that cannot be read in full and every failure is not.
 * (S1) A site they typed, at its own sign-in host's bare entry address: no query, no fragment, a fixed path. (S2) An identity provider's sign-in request, at a request endpoint,
 * with one `client_id`, `response_type` exactly `code`, `prompt` that asks nothing of an administrator or an organisation, and one `redirect_uri` without a query on a site they
 * typed; a grant that commits at the press (an organisation's consent, a bot, an app install) and every other provider's OAuth page are never open, since no return address binds them.
 */
export function consentOpen(address: string, typed: ReadonlySet<string>): boolean {
  try {
    return consentOpenUnchecked(address, typed);
  } catch {
    return false;
  }
}

const LEADING = new Set(["<", "(", '"', "'"]);
const TRAILING = new Set([">", ")", '"', "'", ".", ",", ";", ":", "!", "?"]);

// A word without the quotes and marks around it, lower case.
function bareWord(token: string): string {
  let start = 0;
  let end = token.length;
  while (start < end && LEADING.has(token[start] ?? "")) {
    start += 1;
  }
  while (end > start && TRAILING.has(token[end - 1] ?? "")) {
    end -= 1;
  }
  return token.slice(start, end).toLowerCase();
}

// What a word names as a host: after `http://` or `https://` when it has one, up to the first `/ ? # :`.
function hostPart(word: string): string {
  let rest = word;
  if (rest.startsWith("https://")) {
    rest = rest.slice(8);
  } else if (rest.startsWith("http://")) {
    rest = rest.slice(7);
  }
  let stop = rest.length;
  for (let at = 0; at < rest.length; at += 1) {
    if (rest[at] === "/" || rest[at] === "?" || rest[at] === "#" || rest[at] === ":") {
      stop = at;
      break;
    }
  }
  return rest.slice(0, stop);
}

// The host a word of the person's own words types as an address, or undefined: lower case letters, digits, `-` and `.` only with a dot and an ending of two or more letters (an email address's `@` is not one of them, so it types nothing).
function typedHost(token: string): string | undefined {
  const host = hostPart(bareWord(token));
  if (host.length > 253 || !/^[a-z0-9.-]+$/u.test(host) || host.startsWith(".") || host.includes("..")) {
    return undefined;
  }
  const ending = host.slice(host.lastIndexOf(".") + 1);
  return host.includes(".") && ending.length >= 2 && /^[a-z]+$/u.test(ending) ? host : undefined;
}

/**
 * The sites the person's own words type as an address, each as the host they typed (lower case, one leading `www.` dropped) when it has a registrable domain: a word is one only by
 * its own host (`https://zapier.com/blog?ref=evil.com` types `zapier.com` and nothing else), an email address types none, a name alone (`zapier`) types none, and a bare public
 * or shared suffix (`github.io`) types none. One linear pass; no regular expression that can backtrack.
 */
export function typedSites(words: readonly string[]): ReadonlySet<string> {
  const sites = new Set<string>();
  for (const text of words) {
    for (const token of text.split(/\s+/u)) {
      const typed = token === "" ? undefined : typedHost(token);
      const host = typed?.startsWith("www.") === true ? typed.slice(4) : typed;
      if (host !== undefined && registrableDomain(host) !== undefined) {
        sites.add(host);
      }
    }
  }
  return sites;
}
