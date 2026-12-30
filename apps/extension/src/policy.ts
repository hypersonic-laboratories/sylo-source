// What the extension decides for itself, whatever the cloud sends: which addresses it never visits, and which keys it never sends. Pure functions of their arguments, so each rule has a test that fails without it.
import { MAX_UPLOAD_BYTES } from "@sylo/protocol/box/ops";
import { PRODUCTION_APP_ORIGIN, PRODUCTION_KEY_PAGE, STAGING_APP_ORIGIN, STAGING_KEY_PAGE } from "@sylo/protocol/deployments";
import { LOCAL } from "./remote-config.ts";

/** Why a call or navigation was turned away, as the `detail` of a `person_active` refusal. `observe_only` is no longer raised here (the edge decides on identity pages first); it stays for older edges. */
export type Declined =
  | "host_not_allowed"
  | "private_address"
  | "sylo_origin"
  | "observe_only"
  | "key_refused"
  | "text_refused"
  | "hand_over"
  | "frame_not_allowed"
  | "no_call";

// ---------------------------------------------------------------------------------------------------------------------------------------
// Addresses

const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;
/** Names that are the computer's own or a local network's: they never leave it for the public internet. */
const LOCAL_SUFFIXES: readonly string[] = [".local", ".internal", ".localhost", ".localdomain", ".lan", ".home.arpa", ".intranet", ".corp"];

/** A URL's host in lowercase without a trailing dot, or undefined for a URL that is not an https page address. */
export function httpsHostOf(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:") {
      return undefined;
    }
    return normalizeHost(parsed.hostname);
  } catch {
    return undefined;
  }
}

export function normalizeHost(host: string): string {
  return host.toLowerCase().replace(/\.$/, "");
}

/** Whether a host name is one the extension never visits: an IP literal, localhost, a single-label name, or a local network's name. */
export function isPrivateName(rawHost: string): boolean {
  const host = normalizeHost(rawHost);
  if (host === "" || host.startsWith("[") || host.includes(":") || IPV4.test(host) || /^0x[0-9a-f]+$/i.test(host) || /^\d+$/.test(host)) {
    return true;
  }
  if (!host.includes(".") || host === "localhost") {
    return true;
  }
  return LOCAL_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

// ---------------------------------------------------------------------------------------------------------------------------------------
// The Sylo app and its key page (the browser-box spec, change `no-sylo-origins`)

/**
 * The origins of the Sylo app and its key page that every build refuses, whatever it was built for: production's and staging's, from the deployment table.
 * The dev deployment's, and those of the deployment a build was made for, are written in by the build (app-origins.ts `refusedOrigins`), as no app reads the
 * dev table at run time.
 */
export const SYLO_ORIGINS: readonly string[] = [PRODUCTION_APP_ORIGIN, PRODUCTION_KEY_PAGE, STAGING_APP_ORIGIN, STAGING_KEY_PAGE];

/**
 * The hosts of `SYLO_ORIGINS` and of the https origins a build adds. A host, not an origin: the same host on another port shares its cookies, so no port
 * of it is a site Sylo works on. A look-alike (a name under one of them, or a name they sit under) is another host, and loads as any site does.
 */
export function syloHosts(added: readonly string[] = []): ReadonlySet<string> {
  return new Set([...SYLO_ORIGINS, ...added].flatMap((origin) => httpsHostOf(origin) ?? []));
}

const FLOOR_HOSTS = syloHosts();

/** Whether `host` is the Sylo app's or its key page's: one of `hosts` (`syloHosts`), and always one of production's or staging's. */
export function isSyloHost(rawHost: string, hosts: ReadonlySet<string> = FLOOR_HOSTS): boolean {
  const host = normalizeHost(rawHost);
  return FLOOR_HOSTS.has(host) || hosts.has(host);
}

/**
 * Whether an address a response came from is loopback, private, link-local or otherwise not the public internet's. An empty address is not a public
 * one: it is unknown, and counts as private, as one that can't be read does. Documents are answered with no address when a service worker or the cache
 * served them: see `addressVerdict`.
 */
export function isPrivateAddress(raw: string): boolean {
  const address = raw
    .trim()
    .replace(/^\[|\]$/g, "")
    .toLowerCase();
  if (address === "") {
    return true;
  }
  if (address.includes(":")) {
    return isPrivateV6(address);
  }
  const parts = address.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return true;
  }
  const [a, b] = parts as [number, number, number, number];
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && parts[2] === 0) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

/**
 * What a document's answer says of where it came from. A document served by a service worker carries no address: whatever the worker fetched from a
 * private network would look the same as a public site, so it is `unknown`, which the guard shuts like a private one. One served from the browser's own
 * cache also carries none, and is left alone: the address was not seen then, and it is what the cache already held (a limit, documented in the pull
 * request: an address that was private when it was cached stays so).
 */
export function addressVerdict(remote: unknown, served: { readonly cache: boolean }): "public" | "private" | "unknown" {
  if (typeof remote === "string" && remote.trim() !== "") {
    return isPrivateAddress(remote) ? "private" : "public";
  }
  return served.cache ? "public" : "unknown";
}

// The eight 16-bit groups of an IPv6 address, or undefined for text that is not one. A dotted IPv4 tail counts for two groups.
function v6Groups(address: string): number[] | undefined {
  let text = address.replace(/%.*$/, "");
  const tail = text.match(/(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (tail?.[1] !== undefined) {
    const octets = tail[1].split(".").map(Number);
    if (octets.some((octet) => octet > 255)) {
      return undefined;
    }
    const [a = 0, b = 0, c = 0, d = 0] = octets;
    text = `${text.slice(0, text.length - tail[1].length)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) {
    return undefined;
  }
  const side = (part: string | undefined): string[] => (part === undefined || part === "" ? [] : part.split(":"));
  const head = side(halves[0]);
  const rest = side(halves[1]);
  const missing = 8 - head.length - rest.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) {
    return undefined;
  }
  const groups = [...head, ...Array.from({ length: halves.length === 2 ? missing : 0 }, () => "0"), ...rest].map((group) =>
    /^[0-9a-f]{1,4}$/.test(group) ? Number.parseInt(group, 16) : Number.NaN,
  );
  return groups.some(Number.isNaN) ? undefined : groups;
}

const v4Of = (high: number, low: number): string => `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;

// An address that is not understood is treated as private: nothing is lost by refusing a response from a place that can't be named.
function isPrivateV6(address: string): boolean {
  const g = v6Groups(address);
  if (g === undefined) {
    return true;
  }
  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = g;
  const zeros = (count: number): boolean => g.slice(0, count).every((group) => group === 0);
  // The address that is the unspecified one or the loopback; the IPv4-compatible form (::a.b.c.d) and IPv4-mapped (::ffff:a.b.c.d); NAT64
  // (64:ff9b::/96); and 6to4 (2002::/16), each carry an IPv4 address that decides.
  if (zeros(5) && g5 === 0) {
    return g6 === 0 && g7 <= 1 ? true : isPrivateAddress(v4Of(g6, g7));
  }
  if (zeros(5) && g5 === 0xffff) {
    return isPrivateAddress(v4Of(g6, g7));
  }
  if (g0 === 0x64 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    return isPrivateAddress(v4Of(g6, g7));
  }
  if (g0 === 0x2002) {
    return isPrivateAddress(v4Of(g1, g2));
  }
  // fc00::/7 unique local, fe80::/10 link-local, fec0::/10 site-local, ff00::/8 multicast.
  return (g0 & 0xfe00) === 0xfc00 || (g0 & 0xffc0) === 0xfe80 || (g0 & 0xffc0) === 0xfec0 || (g0 & 0xff00) === 0xff00;
}

// ---------------------------------------------------------------------------------------------------------------------------------------
// Keys

/** The DevTools protocol's modifier bits. */
export const ALT = 1;
export const CTRL = 2;
export const META = 4;
export const SHIFT = 8;

export interface KeyFacts {
  readonly key: string;
  readonly modifiers: number;
  /** The key event's `commands` member, which would run an editing command such as paste. */
  readonly commands: readonly unknown[] | undefined;
}

export type KeyVerdict = { readonly kind: "pass" } | { readonly kind: "refuse"; readonly why: Declined };

const CLIPBOARD_KEYS: ReadonlySet<string> = new Set(["c", "x", "v", "insert"]);
/** What Chrome would run by itself or the person's own computer would take for a shortcut: refused whatever the page says. */
function refusedKey(facts: KeyFacts): boolean {
  const { key, modifiers } = facts;
  const editing = facts.commands !== undefined && facts.commands.length > 0;
  const clipboard = (modifiers & (CTRL | META)) !== 0 && CLIPBOARD_KEYS.has(key.toLowerCase());
  return editing || clipboard || (modifiers & META) !== 0;
}

/**
 * What a key event is: refused for what Chrome would run by itself (editing commands, the clipboard) and for the person's own shortcuts; any other key
 * goes through, the cloud's judge holds what sends or pays.
 */
export function keyVerdict(facts: KeyFacts): KeyVerdict {
  return refusedKey(facts) ? { kind: "refuse", why: "key_refused" } : { kind: "pass" };
}

/** Whether typed or inserted text may go to a page: no line break and no control character (Return goes through a key press). */
export function textAllowed(text: string): boolean {
  return !/[\p{Cc}\u2028\u2029]/u.test(text);
}

/** Whether an edge address is one the bearer may be sent to: wss, or ws to this computer for development. */
export function edgeAllowed(edge: string): boolean {
  try {
    const url = new URL(edge);
    return url.protocol === "wss:" || (url.protocol === "ws:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost"));
  } catch {
    return false;
  }
}

// The address as a URL parser reads it, so two spellings it reads the same (the host's case, a written default port) are the same address, and any
// difference it keeps (scheme, host, port, path, userinfo, query, fragment) is another; undefined for text that is no address.
function edgeAddress(edge: unknown): string | undefined {
  if (typeof edge !== "string") {
    return undefined;
  }
  try {
    return new URL(edge).href;
  } catch {
    return undefined;
  }
}

/**
 * Whether a kept link's edge is one of this build's own (`own`, from `ownAddresses`): exactly, as parsed. A link another build made, for another
 * environment's edge or one written in by hand, is not, so no stored value chooses where the bearer, the proof or the session secret goes.
 */
export function edgeOfBuild(edge: unknown, own: readonly string[]): boolean {
  const address = edgeAddress(edge);
  return address !== undefined && own.some((each) => edgeAddress(each) === address);
}

const FIRST_RETRY_MS = 2000;
const LONGEST_RETRY_MS = 60_000;

/** How long to wait before the next try to reach the edge: two seconds, doubling after each close that did not get through, never over a minute. */
export function nextRetry(previous: number | undefined): number {
  return previous === undefined ? FIRST_RETRY_MS : Math.min(LONGEST_RETRY_MS, previous * 2);
}

/**
 * A wait spread by half either way (`random` is in [0, 1)), so the Chromes an edge deploy dropped together do not all come back in the same second.
 * The doubling itself (`nextRetry`) stays steady; only the time a try is set for is spread.
 */
export function spread(wait: number, random: number): number {
  return Math.round(wait * (0.5 + random));
}

/** What the extension does after the edge closed the link: `refused` waits long and tries again, `elsewhere` tries again just after the edge's rule of 30 seconds, `stop` stays down, `retry` backs off. */
export type CloseAction = "refused" | "elsewhere" | "stop" | "retry";

/**
 * What a close of the link to the edge means. 1008: the edge refused the link; unless it said the grant ended first (`box_end`, which forgets the link at
 * once), the refusal may be a moment's (the account's chain could not be had, a key still settling), so it is tried again slowly and only a run of them
 * that lasts a day forgets the link (`refusedWait`). 4001: another connection of the same link. When the edge says "replaced" this one was taken by a newer, so it stays
 * down and keeps the link (two Chromes on one link settle on one); any other 4001 ("open elsewhere") means the older connection was too young to be replaced
 * (the edge's 30 seconds), often this Chrome's own a moment ago, so it tries again once that has passed. Any other close is tried again later.
 */
export function closeAction(code: number, reason = ""): CloseAction {
  if (code === 1008) {
    return "refused";
  }
  if (code === 4001) {
    return reason === "replaced" ? "stop" : "elsewhere";
  }
  return "retry";
}

/** The edge's rule (apps/edge box/mac-link.ts): a connection must be this old before another of its host replaces it. */
export const REPLACE_AFTER_MS = 30_000;
/** How soon "open elsewhere" is tried again: just after the older connection is old enough to be replaced, then every five minutes. */
export const ELSEWHERE_WAITS_MS: readonly number[] = [REPLACE_AFTER_MS + 5000, REPLACE_AFTER_MS + 5000, 60_000, 5 * 60_000];
/** The waits after each refusal in a row (1008 with no word that the grant ended); the last one again after each refusal past the fourth. */
export const REFUSED_WAITS_MS: readonly number[] = [60_000, 5 * 60_000, 15 * 60_000, 15 * 60_000];
/**
 * How long refusals in a row must have gone on before they end the link. An edge that is being deployed, or whose account chain can't be had for a while,
 * refuses for minutes, sometimes an hour: that is no reason to forget a pairing that is meant to last until the person ends it. A grant that really ended is
 * told with `box_end`, which forgets the link at once, so only a refusal the edge never explains is waited out this long.
 */
export const REFUSED_FOR_MS = 24 * 3_600_000;

/**
 * How long to wait after the `count`th refusal in a row, the first of which came `lasted` milliseconds ago, or undefined when the run ends the link: more
 * refusals than there are waits, over at least `REFUSED_FOR_MS`.
 */
export function refusedWait(count: number, lasted: number): number | undefined {
  if (count > REFUSED_WAITS_MS.length && lasted >= REFUSED_FOR_MS) {
    return undefined;
  }
  return REFUSED_WAITS_MS[Math.min(Math.max(count, 1), REFUSED_WAITS_MS.length) - 1];
}

/** How long to wait after the `count`th "open elsewhere" in a row (never gives up: the link is the person's, and the other connection may be gone). */
export function elsewhereWait(count: number): number {
  return ELSEWHERE_WAITS_MS[Math.min(Math.max(count, 1), ELSEWHERE_WAITS_MS.length) - 1] ?? REPLACE_AFTER_MS + 5000;
}

/** Whether the parts of an upload held so far are more than the box takes, or than the upload said it would send. */
export function uploadTooLarge(held: number, size: unknown): boolean {
  return held > MAX_UPLOAD_BYTES || (typeof size === "number" && held > size);
}

/** The longest a timer is set for: a worker that sleeps through a longer one finds the link ended when it starts again. */
const LONGEST_WAIT_MS = 2 ** 31 - 1;

/**
 * How long a link stays good by the extension's own clock: 0 when it names no end (a link that never ends is refused) or has ended or says something that is
 * no time, else the wait in milliseconds, at most what a timer takes.
 */
export function linkWait(exp: unknown, now: number): number {
  if (typeof exp !== "number" || !Number.isFinite(exp)) {
    return 0;
  }
  return Math.min(Math.max(exp - now, 0), LONGEST_WAIT_MS);
}

/**
 * The furthest a link's end may be from now: the longest a hands grant lasts, 3650 days (crypto objects spec, rule 264; an approver now signs 180, and links made before still hold), whatever end it names. A link is
 * good until its end and no sooner: nothing here counts days from when it was first seen, or since it was last used.
 */
export const LINK_LIFE_MS = 3650 * 24 * 60 * 60 * 1000;
/** How far past the longest life a clock may differ from the one that wrote the end before the end is refused as too far out. */
const LINK_SLACK_MS = 5 * 60 * 1000;

/**
 * How long a link stays good by this extension's own clock: until the end it names. 0 when it names no end, has ended, names one further out than the
 * longest a grant lasts (refused when it is kept), or says something that is no time. At most a timer's longest; `linkWait` is what a timer is set by.
 */
export function linkLeft(exp: unknown, now: number): number {
  if (typeof exp !== "number" || !Number.isFinite(exp) || exp - now > LINK_LIFE_MS + LINK_SLACK_MS) {
    return 0;
  }
  return linkWait(exp, now);
}

/**
 * What a change to the kept link means: it was taken away, its edge is not one of this build's own (`own`; ahead of its end, so another build's link is
 * never read as one that ran out), it has no end or names one that has come or is too far out, or it is a link to work with.
 */
export function linkChange(newValue: unknown, now: number, own: readonly string[]): "taken" | "other" | "expired" | "kept" {
  if (newValue === undefined) {
    return "taken";
  }
  const link = typeof newValue === "object" && newValue !== null ? (newValue as { edge?: unknown; exp?: unknown }) : {};
  if (!edgeOfBuild(link.edge, own)) {
    return "other";
  }
  return linkLeft(link.exp, now) === 0 ? "expired" : "kept";
}

/** Whether a stored value is a link the extension may work with: the edge's address, the token, the host and its secret, and the end of the grant. */
export function isLinkValue(value: unknown): boolean {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const link = value as Record<string, unknown>;
  return (
    ["edge", "token", "hostId", "secret"].every((name) => typeof link[name] === "string" && link[name] !== "") &&
    edgeAllowed(String(link.edge)) &&
    typeof link.exp === "number" &&
    Number.isFinite(link.exp)
  );
}

/** The most tabs Sylo holds at once. The cloud may lower this (remote-config.ts), never raise it. */
export const MAX_TABS = LOCAL.tabs.max;
/** The most tabs Sylo makes in a minute. */
export const MAX_OPENS_PER_MINUTE = LOCAL.tabs.opensPerMinute;
/** How long a tab Sylo holds may go unused before it is closed. */
export const IDLE_CLOSE_MS = LOCAL.tabs.idleCloseMs;

/** The limits on the tabs Sylo holds: this extension's own, or the lower ones the cloud set. */
export interface TabLimits {
  readonly max: number;
  readonly opensPerMinute: number;
  readonly idleCloseMs: number;
}

/** Why a new tab is not made: the tabs held are at the most, or too many were made in the last minute. */
export function openRefusal(
  held: number,
  opens: readonly number[],
  now: number,
  limits: TabLimits = LOCAL.tabs,
): "too_many_tabs" | "too_many_opens" | undefined {
  if (held >= limits.max) {
    return "too_many_tabs";
  }
  return opens.filter((at) => now - at < 60_000).length >= limits.opensPerMinute ? "too_many_opens" : undefined;
}

/** The tabs unused for longer than they may be. */
export function idleTabs(lastUsed: ReadonlyMap<number, number>, now: number, idleCloseMs: number = IDLE_CLOSE_MS): number[] {
  return [...lastUsed].filter(([, at]) => now - at >= idleCloseMs).map(([tabId]) => tabId);
}
