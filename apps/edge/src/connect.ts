import { VIEW_LINK_SUBPROTOCOL } from "@sylo/protocol/box/view";
import type { ListedHost } from "@sylo/protocol/client/frames";
import { PRODUCTION_KEY_PAGE, STAGING_KEY_PAGE } from "@sylo/protocol/deployments";
import type { Deployment } from "./env.ts";

/** The WebSocket subprotocol of the connection to your Sylo. A client offers it, with its token, and the server answers with it alone. */
export const SUBPROTOCOL = "sylo";
/** What a device host offers beside `sylo`, and what the server answers it with: its connection carries calls and results, nothing else. */
export const HOST_SUBPROTOCOL = "sylo.host";
/** What the extension of the person's own browser offers beside `sylo`: its connection becomes a box for browser tasks. */
export const CHROME_HOST_SUBPROTOCOL = "sylo.host.chrome";

/**
 * The route and subprotocol of the tunnel a home's runtime opens to its relay (the home spec, rule 1): `GET /home/{account}`, offering
 * `sylo.home` and no credential. The edge checks only the request's shape and hands the socket to the account's Sylo at `HOME_ROUTE`.
 */
export const HOME_PATH_PREFIX = "/home/";
export const HOME_SUBPROTOCOL = "sylo.home";
/** Where the edge hands a tunnel to the person's Sylo, which never sees the runtime's request itself. */
export const HOME_ROUTE = "/home";

/** Whether an offer names `sylo.home` among its subprotocols. */
export function offersHome(header: string | null): boolean {
  return offeredIn(header).includes(HOME_SUBPROTOCOL);
}

// The token rides in a second offered subprotocol: the one header a browser's WebSocket lets a page set, and unlike the URL it stays out of
// request logs. The answer never echoes it.
const BEARER_PREFIX = "sylo.bearer.";
const MAX_OFFER_LENGTH = 4096;

/** How the edge Worker names the person to their Sylo. Only the Worker can reach the object, and it never forwards the client's headers. */
export const USER_ID_HEADER = "sylo-user-id";
/**
 * How the edge Worker tells your Sylo that a connection is a device host's (the client protocol, rule 74), `host`, the person's own browser's
 * as a box, `box`, or a browser's under a grant, `companion` (rule 250); absent for a client's.
 */
export const ROLE_HEADER = "sylo-role";
/** The id of the grant a companion's edge token names, base64url, which the edge passes with its connection (backend API spec, rule 17). */
export const GRANT_HEADER = "sylo-grant";
/**
 * What kind of device a client's connection comes from, which the edge Worker reads from the upgrade's `Origin` (`deviceKindOf`) and passes
 * with it: what a request your Sylo opens on the person's devices names in their words ("on your phone"), and nothing it trusts for access.
 */
export const DEVICE_KIND_HEADER = "sylo-device-kind";

/**
 * The system the desktop app's webview says it runs on, of those whose desktop app is a device host (`DesktopPlatform`), which the edge Worker reads from
 * the upgrade's `User-Agent` and passes only for a `computer` client: words for where a message came from, so a computer is named only for an app on
 * one of its kind. The Worker builds this header itself.
 */
export const DEVICE_PLATFORM_HEADER = "sylo-device-platform";

/** The host platforms whose desktop app is a device host: a Mac's, and a Windows PC's. Linux's desktop app is none. */
export type DesktopPlatform = Extract<ListedHost["platform"], "macos" | "windows">;

/**
 * The place Cloudflare's lookup of the requester's address gave (`networkPlace`: city, region and country, as one line), which the edge Worker passes with a
 * client's or a browser's connection because the object doesn't see `request.cf`: percent-encoded, as a header holds no other text. A guess from the network,
 * never an address; the object holds it in memory and seals it with the person's other words (`PlaceKeeper`). The Worker builds this header itself.
 */
export const PLACE_HEADER = "sylo-place";
/** The country the edge Worker saw the connection come from, two letters, for the gate that is by country (Uncensored). */
export const COUNTRY_HEADER = "sylo-country";

/** The country the Worker named, upper-cased, or nothing for an absent or malformed one. */
export function countryNamed(request: Request): string | undefined {
  const value = request.headers.get(COUNTRY_HEADER)?.toUpperCase();
  return value !== undefined && /^[A-Z]{2}$/u.test(value) ? value : undefined;
}
/** The longest place, in characters, the object takes, a network guess or the person's own: a city, a region and a country are well under it. */
export const MAX_PLACE = 80;

/** The header's value for a place, or nothing when the lookup gave none the object would take. */
export function placeHeaderOf(place: string | undefined): string | undefined {
  const clean = cleanPlace(place);
  return clean === undefined ? undefined : encodeURIComponent(clean);
}

/** The place a connection's headers name, as the Worker encoded it; nothing for an absent, undecodable or unfit one. */
export function placeNamed(request: Request): string | undefined {
  const value = request.headers.get(PLACE_HEADER);
  if (value === null || value.length > MAX_PLACE * 12) {
    return undefined;
  }
  try {
    return cleanPlace(decodeURIComponent(value));
  } catch {
    return undefined;
  }
}

/** A place as a name: letters, marks, digits, spaces and the few marks a name holds (a comma between its parts), trimmed and short; anything else (a control, a line, a tag) is no place. */
export function cleanPlace(place: string | undefined): string | undefined {
  const name = place?.normalize("NFC").trim();
  return name !== undefined && name !== "" && name.length <= MAX_PLACE && /^[\p{L}\p{M}\p{N} .,'’()-]+$/u.test(name) ? name : undefined;
}

/**
 * The device-host platform a desktop app's `User-Agent` names: a Mac's webview, or a Windows PC's. WebView2 says what Edge says, so the UA alone can't tell
 * the desktop app on Windows from a browser there; the `Origin` does (`deviceKindOf`), and this is asked only of a connection it read as a `computer`.
 */
export function desktopPlatformOf(userAgent: string | null): DesktopPlatform | undefined {
  if (userAgent === null) {
    return undefined;
  }
  if (/\bMacintosh\b/.test(userAgent) && !/\b(iPhone|iPad|Windows|Linux|Android)\b/.test(userAgent)) {
    return "macos";
  }
  return /\bWindows NT\b/.test(userAgent) && !/\b(Macintosh|iPhone|iPad|Linux|Android|Xbox)\b/.test(userAgent) ? "windows" : undefined;
}

/** The system the headers say a desktop app runs on, when it is one whose desktop app is a device host. */
export function devicePlatformNamed(request: Request): DesktopPlatform | undefined {
  const named = request.headers.get(DEVICE_PLATFORM_HEADER);
  return named === "macos" || named === "windows" ? named : undefined;
}

/**
 * What the edge Worker read of a client's `User-Agent`, as the two fixed lists below name it, which it passes (`BROWSER|SYSTEM`, either side empty
 * where it read none) for the words of where a message came from: "Chrome on macOS", "Android". Only names from the lists ever cross, never the
 * header's own text, so a client can pick among them and write no word of its own.
 */
export const DEVICE_AGENT_HEADER = "sylo-device-agent";

export const BROWSER_NAMES = Object.freeze(["Chrome", "Safari", "Firefox", "Edge", "Opera"] as const);
export const SYSTEM_NAMES = Object.freeze(["macOS", "Windows", "Linux", "ChromeOS", "Android", "iOS"] as const);
export type BrowserName = (typeof BROWSER_NAMES)[number];
export type SystemName = (typeof SYSTEM_NAMES)[number];

/** The browser and the system a connection's `User-Agent` named, each only when it named one. */
export interface DeviceAgent {
  readonly browser?: BrowserName;
  readonly system?: SystemName;
}

/**
 * The browser and system a `User-Agent` names. A browser's says both; the phone apps' network layer says its system (`okhttp` on Android,
 * `CFNetwork` on iOS); the desktop app's web view says its system. The specific browsers come first, as most also say Chrome and Safari.
 */
export function deviceAgentOf(userAgent: string | null): DeviceAgent {
  if (userAgent === null) {
    return {};
  }
  const browsers: readonly (readonly [RegExp, BrowserName])[] = [
    [/\bEdg(?:e|A|iOS)?\//, "Edge"],
    [/\b(?:OPR|OPT)\/|\bOpera\b/, "Opera"],
    [/\b(?:Firefox|FxiOS)\//, "Firefox"],
    [/\b(?:Chrome|CriOS)\//, "Chrome"],
    [/\bSafari\//, "Safari"],
  ];
  const systems: readonly (readonly [RegExp, SystemName])[] = [
    [/\b(?:iPhone|iPad|iPod)\b|\bCFNetwork\//, "iOS"],
    [/\bAndroid\b|\bokhttp\//, "Android"],
    [/\bCrOS\b/, "ChromeOS"],
    [/\bMacintosh\b/, "macOS"],
    [/\bWindows\b/, "Windows"],
    [/\bLinux\b|\bX11\b/, "Linux"],
  ];
  const browser = browsers.find(([pattern]) => pattern.test(userAgent))?.[1];
  const system = systems.find(([pattern]) => pattern.test(userAgent))?.[1];
  return { ...(browser === undefined ? {} : { browser }), ...(system === undefined ? {} : { system }) };
}

/** An agent as its header and its kept form write it, `Chrome|macOS`; empty for none. */
export function deviceAgentText(agent: DeviceAgent | undefined): string {
  return agent === undefined || (agent.browser === undefined && agent.system === undefined) ? "" : `${agent.browser ?? ""}|${agent.system ?? ""}`;
}

/** The agent a text names, only from the fixed lists; anything else reads as none. */
export function deviceAgentRead(text: unknown): DeviceAgent | undefined {
  if (typeof text !== "string") {
    return undefined;
  }
  const [browser, system, ...rest] = text.split("|");
  const knownBrowser = BROWSER_NAMES.find((name) => name === browser);
  const knownSystem = SYSTEM_NAMES.find((name) => name === system);
  if (rest.length > 0 || (knownBrowser === undefined && knownSystem === undefined)) {
    return undefined;
  }
  return { ...(knownBrowser === undefined ? {} : { browser: knownBrowser }), ...(knownSystem === undefined ? {} : { system: knownSystem }) };
}

/** The agent a connection's headers name, as the edge Worker wrote it. */
export function deviceAgentNamed(request: Request): DeviceAgent | undefined {
  return deviceAgentRead(request.headers.get(DEVICE_AGENT_HEADER));
}

/** A client's device as the person calls it: the app on a phone, the desktop app, or a web page that keeps its own device. */
export type DeviceKind = "phone" | "computer" | "browser";

/**
 * The kind of device behind a connection, from its upgrade's `Origin` and the edge's own: the desktop app's window is a Tauri origin
 * (`tauri://localhost`, or `tauri.localhost` on Windows); a page in a browser names its own site; the phone apps send the edge's own origin
 * (React Native's WebSocket does, on iOS and Android) or none. Only words depend on it, so a client that says otherwise misleads no check.
 */
export function deviceKindOf(origin: string | null, edge: string): DeviceKind {
  if (origin === null || origin === "" || origin === "null") {
    return "phone";
  }
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return "phone";
  }
  if (parsed.protocol === "tauri:" || parsed.hostname === "tauri.localhost") {
    return "computer";
  }
  return (parsed.protocol === "https:" || parsed.protocol === "http:") && parsed.origin !== edge ? "browser" : "phone";
}

/** The kind a connection's headers name, or none when the edge Worker named none. */
export function deviceKindNamed(request: Request): DeviceKind | undefined {
  const named = request.headers.get(DEVICE_KIND_HEADER);
  return named === "phone" || named === "computer" || named === "browser" ? named : undefined;
}

/**
 * The key page's origin per deployment (crypto objects spec, rule 249's table), the only origin whose connection can be a vault connection (client
 * protocol, rule 1077). Production's and staging's are fixed by the spec and taken from no request; a local deployment names its own in its
 * `KEY_PAGE_ORIGIN` var, as the key page's own build does (`apps/keys/src/config.ts`, which holds the same two). A home and a standalone server have none.
 */
export const KEY_PAGE_ORIGINS = Object.freeze({ production: PRODUCTION_KEY_PAGE, staging: STAGING_KEY_PAGE } as const);

/**
 * The key page's origin for a deployment, or none where no key page can connect (a home, a standalone server, an unknown deployment, a local one that
 * names none).
 */
export function keyPageOrigin(deployment: Deployment | undefined, local: string | undefined): string | undefined {
  if (deployment === "production" || deployment === "staging") {
    return KEY_PAGE_ORIGINS[deployment];
  }
  return deployment === "local" ? localOrigin(local) : undefined;
}

/**
 * An origin a local deployment names in a var of its own (its key page's, and from the chats spec's 1.7 its app's): exactly an origin, over `https`, or `http`
 * on `localhost` alone; none for anything else.
 */
export function localOrigin(local: string | undefined): string | undefined {
  if (local === undefined) {
    return undefined;
  }
  try {
    const url = new URL(local);
    const allowed = url.protocol === "https:" || (url.protocol === "http:" && url.hostname === "localhost");
    return allowed && url.origin === local ? local : undefined;
  } catch {
    return undefined;
  }
}

/** The query member by which a connection asks for the vault role (client protocol, rule 1077). */
export const VAULT_ROLE_QUERY = "role";

/**
 * Whether an upgrade is a vault connection, and whether it may be. The role is taken only from the key page's origin that asks for it with
 * `role=vault`: any other origin asking for it is refused, and so is the key page asking for anything else, since a key page's session is a web
 * device's and holds the `vault` scope alone. Anything else is not a vault matter (`other`).
 */
export function vaultAdmission(input: {
  readonly origin: string | null;
  readonly url: string;
  readonly keyPage: string | undefined;
}): "vault" | "forbidden" | "other" {
  let asks = false;
  try {
    asks = new URL(input.url).searchParams.get(VAULT_ROLE_QUERY) === "vault";
  } catch {
    asks = false;
  }
  const fromKeyPage = input.keyPage !== undefined && input.origin === input.keyPage;
  if (asks) {
    return fromKeyPage ? "vault" : "forbidden";
  }
  return fromKeyPage ? "forbidden" : "other";
}

/** What a client offered in `Sec-WebSocket-Protocol`. More than one token is no token. */
export interface Offer {
  readonly sylo: boolean;
  /** It offered `sylo.host` too: a device host's connection. */
  readonly host: boolean;
  /** It offered `sylo.host.chrome` too: the person's own browser as a box. */
  readonly box: boolean;
  readonly token: string | undefined;
}

export function readOffer(header: string | null): Offer {
  const offered = offeredIn(header);
  return {
    sylo: offered.includes(SUBPROTOCOL),
    host: offered.includes(HOST_SUBPROTOCOL),
    box: offered.includes(CHROME_HOST_SUBPROTOCOL),
    token: oneWith(offered, BEARER_PREFIX),
  };
}

/** The edge's route for a live view's connection (the client protocol, rule 340), and what it offers and is answered with. */
export const VIEW_ROUTE = "/view";
export const VIEW_SUBPROTOCOL = "sylo.view";
// The view's one-time session rides in a third offered subprotocol, beside the token, for the same reasons.
const VIEWER_PREFIX = "sylo.viewer.";
/** How the edge Worker passes the one-time session a view's connection presented to your Sylo; never the connection's other headers. */
export const VIEWER_HEADER = "sylo-viewer";
/** Set to `1` by the Worker alone when a view's connection offered no session at all (capability `view_late_session`): the object parks it until it presents one. */
export const VIEW_LATE_HEADER = "sylo-view-late";
/** Set to `1` when the viewing device offered `VIEW_LINK_SUBPROTOCOL`: it understands the edge's pause and resume notes of a sealed view (browser-box spec). */
export const VIEW_LINK_HEADER = "sylo-view-link";
const SESSION = /^[A-Za-z0-9_-]{43}$/;

/** What a view's connection offered: `sylo.view`, its token, and the offer's one-time session, which is 32 bytes in base64url or none. */
export interface ViewOffer {
  readonly view: boolean;
  readonly token: string | undefined;
  readonly session: string | undefined;
  /** It offered no `sylo.viewer.` subprotocol at all: its connection opened before its offer and presents the session as its first message (capability `view_late_session`). */
  readonly late: boolean;
  /** Whether the device said it takes `view_link` notes (`VIEW_LINK_SUBPROTOCOL`). */
  readonly link: boolean;
}

export function readViewOffer(header: string | null): ViewOffer {
  const offered = offeredIn(header);
  const session = oneWith(offered, VIEWER_PREFIX);
  return {
    view: offered.includes(VIEW_SUBPROTOCOL),
    token: oneWith(offered, BEARER_PREFIX),
    session: session !== undefined && SESSION.test(session) ? session : undefined,
    late: !offered.some((value) => value.startsWith(VIEWER_PREFIX)),
    link: offered.includes(VIEW_LINK_SUBPROTOCOL),
  };
}

function offeredIn(header: string | null): string[] {
  return header === null || header.length > MAX_OFFER_LENGTH ? [] : header.split(",").map((value) => value.trim());
}

/** The one value offered after `prefix`; none when there are several. */
function oneWith(offered: readonly string[], prefix: string): string | undefined {
  const values = offered.filter((value) => value.startsWith(prefix)).map((value) => value.slice(prefix.length));
  return values.length === 1 ? values[0] : undefined;
}

export function isWebSocketUpgrade(request: Request): boolean {
  return request.headers.get("upgrade")?.toLowerCase() === "websocket";
}

export function upgradeRequired(): Response {
  return new Response("This route takes only a WebSocket upgrade\n", { status: 426, headers: { upgrade: "websocket" } });
}
