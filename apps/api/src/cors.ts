// Calls from the web app in a browser, from the desktop app's window, or from the Chrome extension's worker, on an origin other than the backend's:
// allowed only from the origins APP_ORIGINS lists and this deployment's Web Store extension's own (extensionOrigins), never `*`, and without credentials, as every
// request carries its token itself. The health check stays same-origin.
import type { IncomingMessage, ServerResponse } from "node:http";
import { VERSION_HEADER } from "@sylo/protocol/api/routes";
import { PROOF_HEADER } from "@sylo/protocol/api/service";
import { extensionStoreOrigin } from "@sylo/protocol/extension-store";
import type { NodeListener } from "./app.ts";

/** The routes a browser may call from an allowed origin: sign-in, billing, and the backend API spec's. */
const PREFIXES = ["/auth/", "/v1/", "/billing/"];
const ALLOW_METHODS = "GET, POST, PUT, DELETE";
/** What an app request carries beyond the CORS-safelisted headers: its bearer token, a JSON or bytes body, and a write's request proof (rule 85). */
const ALLOW_HEADERS = `authorization, content-type, accept-language, ${PROOF_HEADER}`;
/** What a page may read of an answer beyond the safelisted headers: the version, and how long a `rate_limited` says to wait (rule 127). */
const EXPOSE_HEADERS = `${VERSION_HEADER}, retry-after`;
/** Ten minutes: a preflight spared on most requests, and a narrowed list taking hold soon. */
const PREFLIGHT_MAX_AGE = "600";
const PATTERN_PREFIX = "https://*";
const ONE_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * The desktop app's window, as Tauri serves the app: `tauri://localhost` on macOS and Linux, `https://tauri.localhost` on Windows. Every Tauri
 * app on a computer shares them, and no site on the web can be either: a browser never sends `tauri://localhost` as a page's origin, and sends
 * `https://tauri.localhost` only for a page served at that name, which takes the computer's own hosts entry and a certificate its browser
 * trusts. So listing them lets no site read an answer; what someone with that much of the computer can read, a program there could read
 * without CORS anyway. APP_ORIGINS takes them named in full, production too, and `tauri://localhost` is the only origin it takes that isn't
 * https (or http on this machine).
 */
export const DESKTOP_ORIGINS: readonly string[] = ["tauri://localhost", "https://tauri.localhost"];

/**
 * The Chrome extension's service worker, which pairs and reads the account's heads from `chrome-extension://<id>`. The Web Store build asks Chrome for
 * no host permission (the store reviews an item that does for longer), so its calls here are cross-origin and CORS-checked like a page's: the store
 * item's exact origin is allowed beside APP_ORIGINS' and nothing else of that scheme is. An unpacked build's id comes from the folder it is loaded
 * from, so no build but the store's can be named here; those keep their host permissions instead (apps/extension/build.mjs). A worker's origin is
 * set by Chrome and no web page can send it. Pairing's routes take no cookie, and every request carries its own token or ticket.
 * Each deployment answers its own environment's item (packages/protocol/src/extension-store.ts) and no other's: an item's build pairs with one
 * environment, so production never answers staging's item, nor staging production's. A deployment whose environment has no item answers none.
 */
export function extensionOrigins(deployment: string): readonly string[] {
  const origin = extensionStoreOrigin(deployment);
  return origin === undefined ? [] : [origin];
}

/** An APP_ORIGINS entry standing for every origin one DNS label in front of a domain: `https://*.` and at least two labels. */
export const ORIGIN_PATTERN = /^https:\/\/\*(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?){2,}$/;

/**
 * Whether an `Origin` header's value is one `origins` lists: exactly, or under an `https://*.domain` entry with one label in place of the star.
 * So `https://*.app.example.com` takes `https://web.app.example.com`, and neither the domain itself nor `https://a.b.app.example.com`.
 */
export function originMatcher(origins: readonly string[]): (origin: string) => boolean {
  const exact = new Set(origins.filter((entry) => !ORIGIN_PATTERN.test(entry)));
  const domains = origins.filter((entry) => ORIGIN_PATTERN.test(entry)).map((entry) => entry.slice(PATTERN_PREFIX.length));
  return (origin) =>
    exact.has(origin) ||
    domains.some((domain) => origin.startsWith("https://") && origin.endsWith(domain) && ONE_LABEL.test(origin.slice("https://".length, -domain.length)));
}

/**
 * `listener` behind CORS for `origins` and `extensions` (the deployment's `extensionOrigins`). A preflight to sign-in or a spec route is answered here: 204 with what may be sent for an allowed origin,
 * 403 for any other. Any other request goes on as it came, and its answer names the origin only when it's allowed, so a browser elsewhere reads nothing.
 */
export function withCors(listener: NodeListener, origins: readonly string[], extensions: readonly string[]): NodeListener {
  const allowed = originMatcher([...origins, ...extensions]);
  return (incoming, outgoing) => {
    const path = (incoming.url ?? "").split("?", 1)[0] ?? "";
    if (path !== "/billing" && !PREFIXES.some((prefix) => path.startsWith(prefix))) {
      return listener(incoming, outgoing);
    }
    const { origin } = incoming.headers;
    const ok = origin !== undefined && allowed(origin);
    outgoing.setHeader("vary", "origin");
    if (ok) {
      outgoing.setHeader("access-control-allow-origin", origin);
    }
    if (isPreflight(incoming)) {
      answerPreflight(outgoing, ok);
      return Promise.resolve();
    }
    if (ok) {
      outgoing.setHeader("access-control-expose-headers", EXPOSE_HEADERS);
    }
    return listener(incoming, outgoing);
  };
}

function isPreflight(incoming: IncomingMessage): boolean {
  return incoming.method === "OPTIONS" && incoming.headers.origin !== undefined && incoming.headers["access-control-request-method"] !== undefined;
}

function answerPreflight(outgoing: ServerResponse, ok: boolean): void {
  if (ok) {
    outgoing.setHeader("access-control-allow-methods", ALLOW_METHODS);
    outgoing.setHeader("access-control-allow-headers", ALLOW_HEADERS);
    outgoing.setHeader("access-control-max-age", PREFLIGHT_MAX_AGE);
    outgoing.writeHead(204);
  } else {
    outgoing.writeHead(403, { "content-length": "0" });
  }
  outgoing.end();
}
