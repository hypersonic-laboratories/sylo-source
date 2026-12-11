// How the link Worker answers each request (pairing code spec, rules 12 and 13; the people spec, rules 21 and 22). It never sees a code or an
// invite: a browser keeps the fragment, where each is, to itself (rule 7 there). The pairing page answers by the User-Agent alone, and a
// redirect ends in an empty fragment, so that the browser carries none on to the store: RFC 9110 section 10.2.2 has a Location without a
// fragment inherit the link's. An invite link is never redirected: a phone gets the page too, as the app a store installs can't get the link
// back by itself, and the page asks the person to open it again.
import { appIdsOn, type LinkConfig } from "./config.ts";
import { appleAppSiteAssociation, assetLinks, INVITE_PATHS, LINK_PATH } from "./files.ts";
import { PAGE_POLICY, respond, TEXT } from "./http.ts";
import { type InviteKind, invitePage, linkPage } from "./page.ts";

/** What a log line calls each route: a fixed name, never the path the request asked for. */
export type Route =
  | "apple-app-site-association"
  | "assetlinks"
  | "link-page"
  | "invite-page"
  | "voice-sample"
  | "views-script"
  | "views-beacon"
  | "other"
  | DownloadRoute;

/** The downloads' routes (download.ts): the page, a system's current installer, the updater's feed, a release's file, the Linux key and a
 * runtime component's file. */
export type DownloadRoute = "download-page" | "download-current" | "download-feed" | "download-file" | "download-key" | "download-home";

export interface Answer {
  readonly route: Route;
  readonly response: Response;
  readonly redirected: boolean;
  /** Why a 503 is one: the downloads' bucket failed, or holds what its layout can't read. */
  readonly failure?: "store" | "unreadable";
}

const ROUTES: ReadonlyMap<string, "apple-app-site-association" | "assetlinks" | "link-page" | "invite-page"> = new Map([
  ["/.well-known/apple-app-site-association", "apple-app-site-association"],
  ["/.well-known/assetlinks.json", "assetlinks"],
  [LINK_PATH, "link-page"],
  [INVITE_PATHS.person, "invite-page"],
  [INVITE_PATHS.group, "invite-page"],
]);

/** The invite links' paths (the people spec, rule 21): a person's, and a group's, which the app answers "Groups are coming" until groups exist. */
const INVITE_KINDS: ReadonlyMap<string, InviteKind> = new Map([
  [INVITE_PATHS.person, "person"],
  [INVITE_PATHS.group, "group"],
]);

// Short, so a changed fingerprint or team reaches the phones' next check soon; Apple's CDN keeps its own copy for longer.
const FILE_CACHE = "public, max-age=300";

// Phones only: an iPad asking for desktop sites, as it does by default, says it's a Mac and gets the page, which lists the App Store too.
const IOS = /\b(?:iPhone|iPad|iPod)\b/;
const ANDROID = /\bAndroid\b/;

function notFound(request: Request, route: Route): Answer {
  return { route, redirected: false, response: respond(request, 404, TEXT, "Not found\n") };
}

function file(request: Request, route: Route, body: string | undefined): Answer {
  if (body === undefined) {
    return notFound(request, route);
  }
  return { route, redirected: false, response: respond(request, 200, { "cache-control": FILE_CACHE, "content-type": "application/json" }, body) };
}

/** The phone's store, when the request comes from a phone whose store is configured. */
function storeFor(userAgent: string, config: LinkConfig): URL | undefined {
  if (IOS.test(userAgent)) {
    return config.iosStore;
  }
  return ANDROID.test(userAgent) ? config.androidStore : undefined;
}

function linkPageAnswer(request: Request, config: LinkConfig): Answer {
  const byUserAgent = { "cache-control": "no-store", vary: "user-agent" };
  const store = storeFor(request.headers.get("user-agent") ?? "", config);
  if (store !== undefined) {
    return { route: "link-page", redirected: true, response: respond(request, 302, { ...byUserAgent, location: `${store.href}#` }, null) };
  }
  const page = { ...byUserAgent, "content-type": "text/html; charset=utf-8", "content-security-policy": PAGE_POLICY, "x-robots-tag": "noindex" };
  return { route: "link-page", redirected: false, response: respond(request, 200, page, linkPage(config)) };
}

/** The same page for every browser, a phone's included, and never a redirect: a store would drop the link, and its fragment is the invite. */
function invitePageAnswer(request: Request, config: LinkConfig, kind: InviteKind): Answer {
  const page = { "cache-control": "no-store", "content-type": "text/html; charset=utf-8", "content-security-policy": PAGE_POLICY, "x-robots-tag": "noindex" };
  return { route: "invite-page", redirected: false, response: respond(request, 200, page, invitePage(config, kind)) };
}

export function answer(request: Request, config: LinkConfig): Answer {
  const { pathname } = new URL(request.url);
  const route = ROUTES.get(pathname);
  if (route === undefined) {
    return notFound(request, "other");
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    return { route, redirected: false, response: respond(request, 405, { ...TEXT, allow: "GET, HEAD" }, "Method not allowed\n") };
  }
  // Staging's host also names the staging app and Sylo Dev, the builds that talk to staging; no other host does.
  const appIds = appIdsOn(new URL(request.url).hostname);
  switch (route) {
    case "apple-app-site-association":
      return file(request, route, config.appleTeam === undefined ? undefined : appleAppSiteAssociation(config.appleTeam, appIds));
    case "assetlinks":
      return file(request, route, config.androidFingerprints === undefined ? undefined : assetLinks(config.androidFingerprints, appIds));
    case "link-page":
      return linkPageAnswer(request, config);
    case "invite-page":
      return invitePageAnswer(request, config, INVITE_KINDS.get(pathname) ?? "person");
  }
}
