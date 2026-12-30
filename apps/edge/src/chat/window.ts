// The pages of another origin at the chats' routes (docs/specs/chats/v1.md, rules 37, 54 and 55): the desktop app's window, at one of two origins, from 1.4, and
// from 1.7 the app's own page in a browser, at the app's origin of the deployment. A socket of theirs can carry no header, so it offers its pass or proof as a
// subprotocol, and their requests are answered across origins. The origin proves nothing about who asks (every Tauri app's window has one of the window's two,
// and the app's says nothing of which script on that origin asks): nothing rides along with a request by itself, and the pass or proof a request carries is the
// whole of what is checked. An Authorization header is `credential_sent` first, and so is a cookie, but on a socket's upgrade whose offer is taken, where it is
// read by nothing (from 1.7: a browser sends every cookie it holds for the edge's host there, one set for all of `sylo.im` among them).
import { CHAT_PASS_HEADER, CHAT_SUBPROTOCOL, CHATS_PROOF_HEADER, MAX_CHAT_OFFER, WINDOW_ORIGINS } from "@sylo/protocol/chat";
import { STAGING_APP_ORIGIN } from "@sylo/protocol/deployments";
import { localOrigin } from "../connect.ts";
import { type Deployment, readDeployment } from "../env.ts";

/** What names the deployment's app origin: the deployment, and a local one's `APP_ORIGIN` var. */
export interface PageEnv {
  readonly SYLO_ENV?: string;
  /** The app's origin where the deployment names its own (a local one), as it names its key page's; staging's is fixed. */
  readonly APP_ORIGIN?: string;
}

/**
 * The app's origin of a deployment (rule 37, from 1.7): staging's fixed, a local one's as its `APP_ORIGIN` var names it; none on production while rule 4
 * keeps chats closed there, and none for a home, a standalone server or a deployment whose name isn't known. Taken from no request.
 */
export function appOrigin(deployment: Deployment | undefined, local: string | undefined): string | undefined {
  if (deployment === "staging") {
    return STAGING_APP_ORIGIN;
  }
  return deployment === "local" ? localOrigin(local) : undefined;
}

/** The request's `Origin` when it is exactly one of the window's two, or the app's of this deployment; nothing for any other origin and for none. */
export function pageOrigin(request: Request, env: PageEnv): string | undefined {
  const origin = request.headers.get("origin");
  if (origin === null) {
    return undefined;
  }
  return WINDOW_ORIGINS.includes(origin) || origin === appOrigin(readDeployment(env.SYLO_ENV), env.APP_ORIGIN) ? origin : undefined;
}

/** What a request shows the edge: its pass or proof as the header holds it, and whether its socket offered `sylo.chat`. */
export interface Shown {
  /** The credential's text, or nothing when none is shown, or when it is offered in a way the rule refuses. */
  readonly credential: string | undefined;
  /** The upgrade offered `sylo.chat`, which its answer names. */
  readonly named: boolean;
  /** The credential was taken from the socket's offer: a cookie beside it is read by nothing, and is no `credential_sent` (from 1.7). */
  readonly offered: boolean;
}

/**
 * The pass or proof a request shows, in `header`, or for the upgrade of one of the two sockets (`isSocket`) also offered as `prefix` and the credential beside
 * `sylo.chat`. An offer is taken only from a page whose origin `origin` is (`pageOrigin`), alone, beside `sylo.chat` and with no header; any other offer of
 * one, and an offer past 4096 bytes, shows none. On any other request an offer counts for nothing, so the header decides.
 */
export function shownBy(request: Request, header: string, prefix: string, isSocket: boolean, origin: string | undefined): Shown {
  const inHeader = request.headers.get(header) ?? undefined;
  const offer = isSocket ? request.headers.get("sec-websocket-protocol") : null;
  if (offer === null) {
    return { credential: inHeader, named: false, offered: false };
  }
  if (offer.length > MAX_CHAT_OFFER) {
    return { credential: undefined, named: false, offered: false };
  }
  const offered = offer.split(",").map((value) => value.trim());
  const named = offered.includes(CHAT_SUBPROTOCOL);
  const credentials = offered.filter((value) => value.startsWith(prefix));
  if (credentials.length === 0) {
    return { credential: inHeader, named, offered: false };
  }
  const [only] = credentials;
  const taken = only !== undefined && credentials.length === 1 && inHeader === undefined && named && origin !== undefined;
  return { credential: taken ? only.slice(prefix.length) : undefined, named, offered: taken };
}

/**
 * Whether a request carries what rides along by itself (rule 37): an `Authorization` header, always; a cookie, but on a socket's upgrade whose offer was taken
 * (from 1.7), whose cookies nothing reads, hands on or logs. A plain request from the app's page or the window, and an upgrade that offers no pass or proof or
 * whose offer isn't taken, are `credential_sent` for a cookie as every other request is.
 */
export function credentialSent(request: Request, shown: Shown): boolean {
  return request.headers.has("authorization") || (request.headers.has("cookie") && !shown.offered);
}

/** The object's answer to an upgrade, naming `sylo.chat` when the upgrade offered it, and nothing else of the offer: never the pass or proof. */
export function socketAnswer(response: Response, named: boolean): Response {
  return named && response.status === 101 && response.webSocket !== null
    ? new Response(null, { status: 101, webSocket: response.webSocket, headers: { "sec-websocket-protocol": CHAT_SUBPROTOCOL } })
    : response;
}

/**
 * The answer to a preflight from the window or the app's page: the two headers that carry a pass or proof and a body's type, `GET` and `POST`, and no
 * credentials. `toWindow` names the origin on it, as on every answer to such a page.
 */
export function preflight(): Response {
  return new Response(null, {
    status: 204,
    headers: {
      "access-control-allow-headers": `${CHAT_PASS_HEADER}, ${CHATS_PROOF_HEADER}, content-type`,
      "access-control-allow-methods": "GET, POST",
      "access-control-max-age": "600",
    },
  });
}

/** An answer to the window or the app's page, naming its origin so the page may read it, `Retry-After` among what it may read; any other answer as it is. */
export function toWindow(response: Response, origin: string | undefined): Response {
  if (origin === undefined || response.status === 101) {
    return response;
  }
  const headers = new Headers(response.headers);
  headers.set("access-control-allow-origin", origin);
  headers.set("access-control-expose-headers", "retry-after");
  headers.append("vary", "Origin");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
