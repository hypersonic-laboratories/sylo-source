import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { readKeySet } from "@sylo/protocol/keyrelease/key-set";
import { SERVER_PROOF_PATH } from "@sylo/protocol/server-proof";
import type { SlackDelivered, SlackEnvelope } from "@sylo/slack/contract";
import { BoxHomeRoute } from "./box/home-route.ts";
import { readHost, readWhere, WHERE_DEV_PATH } from "./box/mac-route.ts";
import { boxDevAction, isBoxDevRoute } from "./box/sylo-box.ts";
import { Chat } from "./chat/chat-object.ts";
import { ownChatRoute } from "./chat/own-routes.ts";
import { isOwnChatRoute } from "./chat/own-wire.ts";
import { chatRoute, isChatRoute } from "./chat/routes.ts";
import { closeRoute, isCloseRoute } from "./close.ts";
import {
  CHROME_HOST_SUBPROTOCOL,
  COUNTRY_HEADER,
  DEVICE_AGENT_HEADER,
  DEVICE_KIND_HEADER,
  DEVICE_PLATFORM_HEADER,
  type DeviceKind,
  desktopPlatformOf,
  deviceAgentOf,
  deviceAgentText,
  deviceKindOf,
  GRANT_HEADER,
  HOME_PATH_PREFIX,
  HOME_ROUTE,
  HOST_SUBPROTOCOL,
  isWebSocketUpgrade,
  keyPageOrigin,
  offersHome,
  PLACE_HEADER,
  placeHeaderOf,
  ROLE_HEADER,
  readOffer,
  readViewOffer,
  SUBPROTOCOL,
  USER_ID_HEADER,
  upgradeRequired,
  VIEW_LATE_HEADER,
  VIEW_LINK_HEADER,
  VIEW_ROUTE,
  VIEW_SUBPROTOCOL,
  VIEWER_HEADER,
  vaultAdmission,
} from "./connect.ts";
import { CALLBACK_PATH, oauthCallback } from "./connectors/callback.ts";
import { CLIENT_DOCUMENT_PATH, clientDocument } from "./connectors/custom/client-document.ts";
import { type DebugRouteEnv, debugTracesRoute, isDebugTracesRoute } from "./debug-route.ts";
import { stagingTraceKeyInProduction } from "./debug-traces.ts";
import { readAppFaultAsk } from "./dev-app-faults.ts";
import { readAppFilesAsk } from "./dev-app-files.ts";
import { readClockAsk, readLooksAsk, readUpkeepAsk } from "./dev-bench.ts";
import { readStorageAsk } from "./dev-storage.ts";
import { parseDevTokens, userForDevToken } from "./dev-tokens.ts";
import {
  acceptsDevTokens,
  type Deployment,
  needsBackend,
  needsSessionKeys,
  offersDevRoutes,
  offersHands,
  readDeployment,
  type StartedEnv,
  tokensIssuedFrom,
} from "./env.ts";
import { ERROR_CHECK_PATH, ErrorReports, readCanary } from "./errors.ts";
import { FAVICON_PATH, faviconRoute } from "./favicon.ts";
import { GUEST_DEV_PATH, guestsMarkable, readGuestMark } from "./guest.ts";
import { hqMisconfiguration } from "./hq.ts";
import { isKeyReleaseRoute, keyreleaseRoute } from "./keyrelease.ts";
import { logEvent } from "./log.ts";
import { isMapRoute, mapRoute } from "./map-route.ts";
import { probeModelCredit } from "./model/credit.ts";
import { NewsPool, refreshPool } from "./news-pool.ts";
import { PhoneCall } from "./phone/call-object.ts";
import { callsOn, type PhoneEnv, readDrainToken, readPhoneConfig } from "./phone/config.ts";
import { isPhoneRoute, phoneRoute } from "./phone/routes.ts";
import { syloPhoneDesk } from "./phone-desk.ts";
import { isPlaceRoute, networkPlace, type PlaceEnv, placeRoute } from "./place.ts";
import { isPurgeRoute, purgeRoute } from "./purge.ts";
import { serverProofRoute } from "./server-proof.ts";
import { readServiceKey } from "./service-key.ts";
import { placeMisconfiguration, placeWarnings, serverIdentityFor, sourceLimitsFor, WARNINGS_HEADER } from "./services/choose.ts";
import { whenOffered } from "./services/services.ts";
import { checkSessionToken, isSessionToken, sessionKeysValid } from "./session.ts";
import type { SlackEnv } from "./slack/config.ts";
import { readInstallConfig } from "./slack/config.ts";
import { doorHandler } from "./slack/door.ts";
import { isSlackRoute, type SlackHandler, slackRoute } from "./slack/ingress.ts";
import { backendLinkStore } from "./slack/links.ts";
import { cacheThrottleStore, type DeskOf, principalResolver } from "./slack/principal.ts";
import { backendInstallStore, type SlackBackend, slackBackend } from "./slack/store.ts";
import { readAdminConfig } from "./sparks.ts";
import { Sylo, syloId, syloStub } from "./sylo.ts";
import type { SyloEnv } from "./sylo-env.ts";

// The Workers runtime finds Durable Object classes among the main module's exports, and the entrypoint the box's route reaches
// (src/box/home-route.ts), which your Sylo hands the box's container as `ctx.exports.BoxHomeRoute`.
export { BoxHomeRoute, Chat, NewsPool, PhoneCall, Sylo };

/**
 * The bindings routing reads, both Worker secrets set outside the repo. `SESSION_TOKEN_KEYS` holds the backend's public keys for session
 * tokens; `DEV_TOKENS` is bound only where dev tokens are allowed.
 */
export interface EdgeEnv extends SyloEnv, PlaceEnv, DebugRouteEnv, PhoneEnv, SlackEnv, StartedEnv {
  readonly SESSION_TOKEN_KEYS?: string;
  readonly DEV_TOKENS?: string;
  /** The key page's origin where the deployment names its own (a local one); production's and staging's are fixed (`KEY_PAGE_ORIGINS`). */
  readonly KEY_PAGE_ORIGIN?: string;
  /** The app's origin where the deployment names its own (a local one), which the chats' routes answer from 1.7; staging's is fixed (`appOrigin`). */
  readonly APP_ORIGIN?: string;
  /** The tunnel's upgrades per source (the home spec, rule 1): 30 a minute in each Cloudflare location apart. Local has none. */
  readonly HOME_LIMIT?: RateLimit;
}

function text(status: number, body: string, headers: Record<string, string> = {}): Response {
  return new Response(`${body}\n`, { status, headers });
}

/**
 * Why the build's key-release key set stops the deploy, if it does. A local build takes the set from its configuration, and doesn't start with one
 * that breaks its rules (key release spec, rule 4). Staging's and production's are built in: the binding alone turns on what is released keys
 * (task keys, look routines), so a deployed edge with the binding and no set, where no receipt could be checked, doesn't serve.
 */
function keySetProblem(env: EdgeEnv, deployment: Deployment): string | undefined {
  if (deployment === "local") {
    return readKeySet(deployment, env.KEYRELEASE_KEY_SET).ok ? undefined : "key_set_invalid";
  }
  if (deployment === "home" || env.KEYRELEASE === undefined) {
    return undefined;
  }
  const built = readKeySet(deployment);
  return built.ok && built.set !== undefined ? undefined : "key_set_missing";
}

/** Why this deployment can't serve, as a content-free code. A failing health check stops the deploy, so production never serves with dev tokens. */
function misconfiguration(env: EdgeEnv): string | undefined {
  const deployment = readDeployment(env.SYLO_ENV);
  if (deployment === undefined) {
    return "unknown_environment";
  }
  // A home runs your Sylo on a person's own computer from its own Worker (./at-home/main.ts); this one, the edge, never serves as one.
  if (deployment === "home") {
    return "home_is_not_the_edge";
  }
  const production = productionRefusal(env, deployment);
  if (production !== undefined) {
    return production;
  }
  // A standalone server's own: the environment it signs under, which it may not guess, and its identity key, without which no app can reach it.
  const place = placeMisconfiguration(env, cryptoModule);
  if (place !== undefined) {
    return place;
  }
  // The made-up company's HQ is the bench's, never production's; and accounts listed for the real HQ with no token to reach it would answer nothing.
  const hq = hqMisconfiguration(env);
  if (hq !== undefined) {
    return hq;
  }
  // Where the backend signs people in, no one can connect without its keys; anywhere, keys that don't parse refuse every token.
  if ((needsSessionKeys(deployment) || env.SESSION_TOKEN_KEYS !== undefined) && !sessionKeysValid(env.SESSION_TOKEN_KEYS)) {
    return "session_keys_invalid";
  }
  // A sealed Sylo takes its account's chain from the backend and sends its records there, with the edge's service key.
  if (needsBackend(deployment) && (!isBackendUrl(env.BACKEND_URL) || readServiceKey(env.EDGE_SERVICE_KEY) === undefined)) {
    return "backend_unconfigured";
  }
  const keySet = keySetProblem(env, deployment);
  if (keySet !== undefined) {
    return keySet;
  }
  const phone = phoneMisconfiguration(env);
  if (phone !== undefined) {
    return phone;
  }
  // Naming an object creates nothing, and proves the deployment's jurisdiction works here before anyone connects. The code's name is older than
  // production's choice of the United States: it means the deployment's own jurisdiction, whichever that is.
  try {
    syloId(env, "health");
  } catch {
    return "eu_jurisdiction_unavailable";
  }
  // Last, as what serves comes first: a Max list with an entry that is no account id would put whoever it meant on Free without a word, and nobody
  // can read the secret back to see it.
  if (readAdminConfig(env).skipped > 0) {
    return "admin_accounts_invalid";
  }
  return undefined;
}

/**
 * What production never serves with: dev tokens, or staging's trace key, set as a var or a Worker secret (client protocol, rule 650: production's
 * key is its own; with staging's it keeps nothing, and the deploy stops).
 */
function productionRefusal(env: EdgeEnv, deployment: Deployment): string | undefined {
  if (deployment !== "production") {
    return undefined;
  }
  if (env.DEV_TOKENS !== undefined) {
    return "dev_tokens_in_production";
  }
  return stagingTraceKeyInProduction(env) ? "trace_key_of_staging" : undefined;
}

/** Why calls' configuration stops the deploy, if it does. */
function phoneMisconfiguration(env: EdgeEnv): string | undefined {
  // Calls switched on with a secret missing or malformed would answer no route and place no call: stop the deploy instead.
  if (callsOn(env) && !readPhoneConfig(env).ok) {
    return "calls_unconfigured";
  }
  // A drain token that doesn't read would leave a deploy that waits for calls to end with nothing to ask.
  return env.CALL_DRAIN_TOKEN !== undefined && readDrainToken(env.CALL_DRAIN_TOKEN) === undefined ? "drain_token_invalid" : undefined;
}

/** An https origin, as Railway serves the backend. */
function isBackendUrl(value: string | undefined): boolean {
  try {
    return value !== undefined && new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

function health(env: EdgeEnv): Response {
  const problem = misconfiguration(env);
  if (problem !== undefined) {
    return text(503, problem);
  }
  const warnings = placeWarnings(env);
  return warnings.length === 0 ? new Response("ok") : new Response("ok", { headers: { [WARNINGS_HEADER]: warnings.join(",") } });
}

type Refusal = 401 | 403 | "not_dev" | "vault_only";

/** Where a token is presented: opening a connection, which alone takes a browser's companion session; a dev route; or the guest mark. */
type Presented = "connect" | "dev" | "guest_mark";

/**
 * The name of the Sylo a token reaches, or why not, and for a companion session the grant it names. A session token names its account's Sylo
 * (rule 17); a dev token, where one is taken, names its dev user's. A dev route takes a session token only from dev sign-in: an email user's
 * session is no way into them, and neither is a browser's.
 */
async function authenticate(env: EdgeEnv, token: string, presented: Presented, takes: { readonly vault: boolean } = { vault: false }): Promise<Authenticated> {
  const deployment = readDeployment(env.SYLO_ENV);
  if (deployment === undefined || deployment === "home") {
    return { refused: 401 };
  }
  if (isSessionToken(token)) {
    const checked = await checkSessionToken(token, env.SESSION_TOKEN_KEYS, deployment, Date.now(), {
      companions: presented === "connect",
      vault: takes.vault,
      issuedFrom: tokensIssuedFrom(deployment, env),
    });
    return checked.ok ? signedInAt(checked, presented) : { refused: refusedFor(checked.refusal) };
  }
  const tokens = acceptsDevTokens(deployment) ? parseDevTokens(env.DEV_TOKENS) : undefined;
  const userId = tokens === undefined ? undefined : await userForDevToken(tokens, token);
  return userId === undefined ? { refused: 401 } : { name: userId };
}

// A web device's token is refused wherever the caller doesn't take one (backend API spec, rule 148): not 401, since the token is a good one.
function refusedFor(why: "invalid" | "no_account" | "vault"): Refusal {
  if (why === "vault") {
    return "vault_only";
  }
  return why === "no_account" ? 403 : 401;
}

type Authenticated = { readonly name: string; readonly grant?: string; readonly vault?: true } | { readonly refused: Refusal };

/**
 * A session token the edge took, where it was presented: a dev route only from dev sign-in; a connection with the grant it names, if any.
 */
function signedInAt(
  checked: { readonly name: string; readonly dev: boolean; readonly vault?: true; readonly grant?: string },
  presented: Presented,
): Authenticated {
  // The guest mark takes any full session of the account (a browser's is refused by the token check), not only a dev sign-in's.
  if (presented === "guest_mark") {
    return { name: checked.name };
  }
  if (presented !== "connect") {
    return checked.dev ? { name: checked.name } : { refused: "not_dev" };
  }
  return { name: checked.name, ...(checked.grant === undefined ? {} : { grant: checked.grant }), ...(checked.vault === true ? { vault: true as const } : {}) };
}

function refusal(status: Refusal): Response {
  if (status === "not_dev") {
    return text(403, "The dev routes take only a session from dev sign-in");
  }
  if (status === "vault_only") {
    return text(403, "This sign-in opens only the Vault");
  }
  return status === 401 ? text(401, "Unauthorized") : text(403, "This account has no Sylo yet: enroll a device first");
}

/**
 * The vault role (client protocol, rule 1077) is the key page's alone, and the key page takes no other role: `vault` for an upgrade that is one,
 * a refusal for one that names the role from any other origin, for the key page asking for anything else and for a host's or box's offer, and
 * nothing for any other upgrade.
 */
function vaultAdmitted(request: Request, env: EdgeEnv, offer: { readonly host: boolean; readonly box: boolean }): Response | "vault" | undefined {
  const admission = vaultAdmission({
    origin: request.headers.get("origin"),
    url: request.url,
    keyPage: keyPageOrigin(readDeployment(env.SYLO_ENV), env.KEY_PAGE_ORIGIN),
  });
  if (admission === "forbidden" || (admission === "vault" && (offer.host || offer.box))) {
    return text(403, "This origin takes no such connection");
  }
  return admission === "vault" ? "vault" : undefined;
}

/** A vault connection, handed to the person's Sylo as the role and the account alone, on a web device's token alone. A browser's session (a grant) is a companion's, never a vault connection's. */
function vaultUpgrade(env: EdgeEnv, signedIn: { readonly name: string; readonly grant?: string; readonly vault?: true }): Promise<Response> | Response {
  // The token of a web device's session and no other (backend API spec, rule 148): the claim is what the role is given on, not the origin.
  if (signedIn.vault !== true) {
    return refusal("vault_only");
  }
  if (signedIn.grant !== undefined) {
    return text(403, "This session takes no vault connection");
  }
  return syloStub(env, signedIn.name).fetch("https://sylo.invalid/connect", {
    headers: { upgrade: "websocket", [USER_ID_HEADER]: signedIn.name, [ROLE_HEADER]: "vault" },
  });
}

async function connect(request: Request, env: EdgeEnv): Promise<Response> {
  if (request.method !== "GET") {
    return text(405, "Method not allowed", { allow: "GET" });
  }
  if (!isWebSocketUpgrade(request)) {
    return upgradeRequired();
  }
  const offer = readOffer(request.headers.get("sec-websocket-protocol"));
  if (!offer.sylo) {
    return text(400, `Offer the ${SUBPROTOCOL} subprotocol`);
  }
  if (offer.host && offer.box) {
    return text(400, `Offer ${HOST_SUBPROTOCOL} or ${CHROME_HOST_SUBPROTOCOL}, not both`);
  }
  if (offer.host && !offersHands(readDeployment(env.SYLO_ENV))) {
    return text(403, `This deployment takes no ${HOST_SUBPROTOCOL} connection yet`);
  }
  if (offer.box && !offersHands(readDeployment(env.SYLO_ENV))) {
    return text(403, `This deployment takes no ${CHROME_HOST_SUBPROTOCOL} connection yet`);
  }
  const admission = vaultAdmitted(request, env, offer);
  if (admission instanceof Response) {
    return admission;
  }
  // The vault role takes a web device's token (backend API spec, rule 148) and no other; every other connection refuses that token.
  const signedIn = offer.token === undefined ? { refused: 401 as const } : await authenticate(env, offer.token, "connect", { vault: admission === "vault" });
  if ("refused" in signedIn) {
    return refusal(signedIn.refused);
  }
  if (admission === "vault") {
    return vaultUpgrade(env, signedIn);
  }
  // A paired extension's token names its grant, which its connection then has to prove; a browser's, for a device host, it can't.
  if (signedIn.grant !== undefined && offer.host) {
    return text(403, "A browser's session opens no host's connection");
  }
  // A fresh request: the client's headers, its token among them, never reach the object; only whose it is, whether it's a host's, and for
  // a browser's the grant its token names, which the connection then has to prove (the client protocol, rule 250).
  const kind = deviceKindOf(request.headers.get("origin"), new URL(request.url).origin);
  const headers = {
    upgrade: "websocket",
    [USER_ID_HEADER]: signedIn.name,
    ...roleHeaders(offer, signedIn.grant),
    [DEVICE_KIND_HEADER]: kind,
    ...deviceHeaders(request, kind, offer),
  };
  return syloStub(env, signedIn.name).fetch("https://sylo.invalid/connect", { headers });
}

/**
 * A live view's connection (the client protocol, rule 340): its token checked as a client connection's is, a browser's included (rule 345), and
 * handed to the person's Sylo with the offer's one-time session alone, which answers `sylo.view` and takes the session once. A browser's token
 * adds no right: the session comes only on a proven connection that asked for the view (rule 727).
 */
async function view(request: Request, env: EdgeEnv): Promise<Response> {
  if (request.method !== "GET") {
    return text(405, "Method not allowed", { allow: "GET" });
  }
  if (!isWebSocketUpgrade(request)) {
    return upgradeRequired();
  }
  const offer = readViewOffer(request.headers.get("sec-websocket-protocol"));
  // (no session offered at all is a connection that presents it on the offer, which the object takes only for a device that said `view_late_session`)
  if (!offer.view || (offer.session === undefined && !offer.late)) {
    return text(400, `Offer the ${VIEW_SUBPROTOCOL} subprotocol and the view's session`);
  }
  const signedIn = offer.token === undefined ? { refused: 401 as const } : await authenticate(env, offer.token, "connect");
  if ("refused" in signedIn) {
    return refusal(signedIn.refused);
  }
  const headers = {
    upgrade: "websocket",
    [USER_ID_HEADER]: signedIn.name,
    ...(offer.session === undefined ? { [VIEW_LATE_HEADER]: "1" } : { [VIEWER_HEADER]: offer.session }),
    ...(offer.link ? { [VIEW_LINK_HEADER]: "1" } : {}),
  };
  return syloStub(env, signedIn.name).fetch(`https://sylo.invalid${VIEW_ROUTE}`, { headers });
}

/**
 * What else the object is told of a client's or a browser's connection, which it can't read from the request it is handed: whether a desktop app is a
 * Mac's or a Windows PC's, and the place the network puts the connection in (`PLACE_HEADER`, for the object to seal); a device host's or a box's is told
 * neither.
 */
function deviceHeaders(request: Request, kind: DeviceKind, offer: { readonly host: boolean; readonly box: boolean }): Record<string, string> {
  const place = offer.host || offer.box ? undefined : placeHeaderOf(networkPlace(request));
  const agent = offer.host || offer.box ? "" : deviceAgentText(deviceAgentOf(request.headers.get("user-agent")));
  const desktop = kind === "computer" ? desktopPlatformOf(request.headers.get("user-agent")) : undefined;
  return {
    ...(agent === "" ? {} : { [DEVICE_AGENT_HEADER]: agent }),
    ...(desktop === undefined ? {} : { [DEVICE_PLATFORM_HEADER]: desktop }),
    ...(place === undefined ? {} : { [PLACE_HEADER]: place }),
    ...(offer.host || offer.box || typeof request.cf?.country !== "string" ? {} : { [COUNTRY_HEADER]: request.cf.country }),
  };
}

/** The role a connection's headers give your Sylo: a host's, the person's own browser's as a box, a browser's under the grant its token names, or none for a client's. */
function roleHeaders(offer: { readonly host: boolean; readonly box: boolean }, grant: string | undefined): Record<string, string> {
  if (offer.box) {
    return grant === undefined ? { [ROLE_HEADER]: "box" } : { [ROLE_HEADER]: "box", [GRANT_HEADER]: grant };
  }
  if (grant !== undefined) {
    return { [ROLE_HEADER]: "companion", [GRANT_HEADER]: grant };
  }
  return offer.host ? { [ROLE_HEADER]: "host" } : {};
}

/** How long a source past its upgrades waits, in seconds: the limit's period. */
const HOME_RETRY_AFTER_SECONDS = "60";

/**
 * The tunnel's route (the home spec, rule 1): `GET /home/{account}`, a WebSocket offering `sylo.home`. The edge checks its shape alone and
 * hands the socket, with nothing else, to the Durable Object the account names, whose relay checks everything else against its own chain. No
 * credential is sent, read or logged here: a request carrying one is refused, and so is a source past its upgrades.
 */
async function home(request: Request, env: EdgeEnv, pathname: string): Promise<Response> {
  const refused = (status: number, code: string, extra: Record<string, string> = {}) => {
    logEvent("home.route", { status, code });
    return text(status, code, extra);
  };
  const deployment = readDeployment(env.SYLO_ENV);
  if (deployment === undefined || deployment === "home") {
    return text(404, "Not found");
  }
  const stop = callStopOf(pathname);
  if (stop !== undefined) {
    return callStop(request, env, pathname, stop.account, stop.call);
  }
  if (request.method !== "GET") {
    return text(405, "Method not allowed", { allow: "GET" });
  }
  if (!isWebSocketUpgrade(request)) {
    return upgradeRequired();
  }
  const account = pathname.slice(HOME_PATH_PREFIX.length);
  if (!ACCOUNT_ID.test(account)) {
    return refused(400, "invalid_account");
  }
  const headers = request.headers;
  if (headers.has("authorization") || headers.has("cookie") || headers.has("sylo-signature")) {
    return refused(400, "credential_sent");
  }
  if (!offersHome(headers.get("sec-websocket-protocol"))) {
    return refused(400, "no_subprotocol");
  }
  if (await pastHomeLimit(request, env)) {
    return refused(429, "rate_limited", { "retry-after": HOME_RETRY_AFTER_SECONDS });
  }
  return syloStub(env, `${account}.main`).fetch(`https://sylo.invalid${HOME_ROUTE}`, { headers: { upgrade: "websocket" } });
}

/** A call's id in a stop's path, as the client protocol's ids are (rule 698). */
const CALL_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** A device's End of a call its relay runs (the home spec, rule 63): `POST /home/{account}/calls/{call}/end`, its account and call. */
function callStopOf(pathname: string): { readonly account: string; readonly call: string } | undefined {
  const [empty, prefix, account = "", calls, call = "", end, ...rest] = pathname.split("/");
  const shaped = empty === "" && prefix === "home" && calls === "calls" && end === "end" && rest.length === 0;
  return shaped && ACCOUNT_ID.test(account) && CALL_ID.test(call) ? { account, call } : undefined;
}
/** A request proof's longest form in `Sylo-Proof` (backend API rule 85): b64u of 2048 bytes. */
const PROOF_HEADER = /^[A-Za-z0-9_-]{1,2731}$/;

/**
 * Rule 63: a device stops a call while the computer may be away. The request carries only `Sylo-Proof`, a request proof for exactly this
 * method, target and an empty body, made by a device of the account, which the relay checks against its own chain; no session token, cookie or
 * signature is read or logged. A source past its limit waits, as at the tunnel's route.
 */
async function callStop(request: Request, env: EdgeEnv, pathname: string, account: string, call: string): Promise<Response> {
  const refused = (status: number, code: string, extra: Record<string, string> = {}) => {
    logEvent("home.route", { status, code, route: "call_stop" });
    return Response.json({ error: code }, { status, headers: extra });
  };
  if (request.method !== "POST") {
    return text(405, "Method not allowed", { allow: "POST" });
  }
  const proof = request.headers.get("sylo-proof") ?? "";
  if (!PROOF_HEADER.test(proof)) {
    return refused(401, "unauthenticated");
  }
  if ((await request.arrayBuffer()).byteLength > 0) {
    return refused(400, "body_not_empty");
  }
  if (await pastHomeLimit(request, env)) {
    return refused(429, "rate_limited", { "retry-after": HOME_RETRY_AFTER_SECONDS });
  }
  const name = `${account}.main`;
  const answer = await syloStub(env, name).relayCallStop(name, { call, proof, target: pathname });
  logEvent("home.route", { status: answer.status, route: "call_stop" });
  return Response.json(answer.body, { status: answer.status });
}

/**
 * Whether a source is past the tunnel's limit, which its upgrades and a call's stop share: by Cloudflare's binding wherever one is bound, as in the
 * cloud; with none, by this place's own count where it keeps one (a standalone server's, `Services.sourceLimits`). With `counted` the source's
 * requests are counted apart: the chats', which never use up the tunnel's.
 */
async function pastHomeLimit(request: Request, env: EdgeEnv, counted = ""): Promise<boolean> {
  if (env.HOME_LIMIT !== undefined) {
    return !(await env.HOME_LIMIT.limit({ key: `${counted}${await sourceKey(request)}` })).success;
  }
  return whenOffered(sourceLimitsFor(env))?.admit("home", request, Date.now()) === false;
}

/** A source's key for a limit: a hash of its address, which nothing keeps. */
async function sourceKey(request: Request): Promise<string> {
  const address = new TextEncoder().encode(request.headers.get("cf-connecting-ip") ?? "");
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", address));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

// A dev token, or a session token, which holds dots.
const BEARER = /^Bearer ([A-Za-z0-9_.-]{1,1024})$/;
/** An account id as the debug read names it: 32 bytes in base64url; its Sylo is `<account>.main`. */
const ACCOUNT_ID = /^[A-Za-z0-9_-]{43}$/;

/** The Sylo a dev route's bearer token reaches, or the refusal. Where the dev routes don't exist, there is none. */
async function devCaller(
  request: Request,
  env: EdgeEnv,
  method: string,
  presented: Exclude<Presented, "connect"> = "dev",
): Promise<{ readonly name: string } | { readonly response: Response }> {
  if (!offersDevRoutes(readDeployment(env.SYLO_ENV))) {
    return { response: text(404, "Not found") };
  }
  if (request.method !== method) {
    return { response: text(405, "Method not allowed", { allow: method }) };
  }
  const [, token] = (request.headers.get("authorization") ?? "").match(BEARER) ?? [];
  const signedIn = token === undefined ? { refused: 401 as const } : await authenticate(env, token, presented);
  return "refused" in signedIn ? { response: refusal(signedIn.refused) } : signedIn;
}

/** Clears the caller's own Sylo, for a dev user's fresh start. Where the dev routes don't exist, the route doesn't. */
async function resetForDev(request: Request, env: EdgeEnv): Promise<Response> {
  const caller = await devCaller(request, env, "POST");
  if ("response" in caller) {
    return caller.response;
  }
  const sylo = syloStub(env, caller.name);
  if ((await sylo.clearForDev(caller.name)) === "refused") {
    return text(404, "Not found");
  }
  // Rejects as the object restarts, which is what it's asked for.
  await sylo.restartForDev(caller.name).catch(() => undefined);
  return new Response(null, { status: 204 });
}

/**
 * Starts the caller's guided start in the conversation over, keeping everything else of theirs (see `restartOnboardingForDev`). Where the dev
 * routes don't exist, the route doesn't: production and any unknown deployment answer as for a path that was never there.
 */
async function resetOnboardingForDev(request: Request, env: EdgeEnv): Promise<Response> {
  const caller = await devCaller(request, env, "POST");
  if ("response" in caller) {
    return caller.response;
  }
  if ((await syloStub(env, caller.name).restartOnboardingForDev(caller.name)) === "refused") {
    return text(404, "Not found");
  }
  return new Response(null, { status: 204 });
}

/** The developer route's box in the caller's own Sylo: `GET /dev/box`, `POST /dev/box/start`, `POST /dev/box/stop`. Production has none. */
async function boxForDev(request: Request, env: EdgeEnv, pathname: string): Promise<Response> {
  if (pathname === WHERE_DEV_PATH) {
    return browserWhereForDev(request, env);
  }
  const named = boxDevAction(pathname);
  if (named === undefined) {
    return text(404, "Not found");
  }
  const caller = await devCaller(request, env, named.method);
  if ("response" in caller) {
    return caller.response;
  }
  const answer = await syloStub(env, caller.name).boxForDev(caller.name, named.action);
  return answer === "refused" ? text(404, "Not found") : Response.json(answer);
}

/** The developer route that sets where the caller's own browser tasks run: `POST /dev/browser/where` with `{"where":"chrome"|"cloud","host":<link>}`. Production has none. */
async function browserWhereForDev(request: Request, env: EdgeEnv): Promise<Response> {
  const caller = await devCaller(request, env, "POST");
  if ("response" in caller) {
    return caller.response;
  }
  const body = await request.text();
  const where = readWhere(body);
  if (where === undefined) {
    return text(400, 'Send {"where": "cloud"} or {"where": "chrome"}, with {"host": <the browser link>} for a browser');
  }
  const answer = await syloStub(env, caller.name).browserWhereForDev(caller.name, where, readHost(body));
  return answer === "refused" ? text(404, "Not found") : Response.json(answer);
}

/**
 * The route a person's full device marks a browser's grant a guest's by, before it releases the grant: `POST /dev/guest` with `{"grant": <id>, "label": <name>}`, and `GET`
 * to ask whether this deployment marks at all (dev alone). A browser's session is refused by the token check; staging and production answer as a path never there.
 */
async function guestForDev(request: Request, env: EdgeEnv): Promise<Response> {
  const markable = guestsMarkable(env);
  if (!markable || (request.method !== "GET" && request.method !== "POST")) {
    return text(markable ? 405 : 404, markable ? "Method not allowed" : "Not found");
  }
  const caller = await devCaller(request, env, request.method, "guest_mark");
  if ("response" in caller) {
    return caller.response;
  }
  if (request.method === "GET") {
    return Response.json({ markable: true });
  }
  const asked = readGuestMark(await request.text());
  if (asked === undefined) {
    return text(400, 'Send {"grant": "<the login\'s id>", "label": "<a name>"}');
  }
  const answer = await syloStub(env, caller.name).guestMark(caller.name, asked);
  return answer === "marked" ? Response.json({ marked: true }) : text(404, "Not found");
}

/** Wipes a purged account's Sylo: its storage, alarm and connections, then what it holds in memory (backend API spec, rule 122). */
async function wipeSylo(env: EdgeEnv, name: string): Promise<void> {
  const sylo = syloStub(env, name);
  await sylo.purgeAccount();
  // Fails as the object restarts, which is what it's asked for; the wipe already answered.
  await sylo.restartAfterPurge().catch(() => undefined);
}

/**
 * The developer route for the caller's own storage past the plan: `POST /dev/storage` with any of `{"limit": bytes | null, "credit": Sparks, "balance": Sparks, "days": 1 to 31}`
 * sets the account's test limit, credits or sets its Sparks balance, and books some days of what is kept past the plan, answering where it stands. Where the dev routes
 * don't exist (production), the route doesn't.
 */
async function storageForDev(request: Request, env: EdgeEnv): Promise<Response> {
  const caller = await devCaller(request, env, "POST");
  if ("response" in caller) {
    return caller.response;
  }
  const ask = readStorageAsk(await request.text());
  if (ask === "malformed") {
    return text(400, 'Send {"limit": <bytes or null>, "credit": <Sparks>, "balance": <Sparks>, "days": <1 to 31>}, any of them');
  }
  const state = await syloStub(env, caller.name).storageForDev(caller.name, ask);
  return state === "refused" ? text(404, "Not found") : Response.json(state);
}

/**
 * The developer route that gives the caller's own Sylo an app with files in it: `POST /dev/app-files` with `{"app": "<Hub app id>", "files": [{"name": "...", "bytes": <n>}], "install": true | false}`
 * adds the app when `install` is true and it is not there, then writes the files into its folder as an app's own put would, answering what landed. Where the dev routes
 * don't exist (production), the route doesn't.
 */
async function appFilesForDev(request: Request, env: EdgeEnv): Promise<Response> {
  const caller = await devCaller(request, env, "POST");
  if ("response" in caller) {
    return caller.response;
  }
  const ask = readAppFilesAsk(await request.text());
  if (ask === "malformed") {
    return text(
      400,
      'Send {"app": <a Hub app id>, "files": [{"name": <1 to 64 letters, digits, . - _ or space>, "bytes": <whole number>}], "install": true or false}, at most 20 files and 2 MiB in all',
    );
  }
  const answer = await syloStub(env, caller.name).appFilesForDev(caller.name, ask);
  if (answer === "refused") {
    return text(404, "Not found");
  }
  if ("refused" in answer) {
    const why = {
      not_added: [409, "The app is not added; send install: true"],
      unknown_app: [422, "The Hub lists no such app"],
      unavailable: [503, "This Sylo cannot keep files now; open it signed in as this account first"],
    } as const;
    const [status, words] = why[answer.refused];
    return text(status, words);
  }
  return Response.json(answer.state, { status: answer.state.stopped === undefined ? 200 : 409 });
}

/**
 * The developer route that makes a Hub app's next storage calls fail on demand: `POST /dev/app-faults` with `{"app": "<Hub app id>", "code": "drive_full" | "too_large" | "not_found" | "rate_limited" | "unavailable", "count": 1 to 50}`
 * (and, for some codes, `where`, `limit`, `retryAfter` or `why`), or `{"app": ..., "clear": true}`. Queues the refusal in the caller's own Sylo and answers how many calls are still to be
 * refused. Where the dev routes don't exist (production), the route doesn't.
 */
async function appFaultsForDev(request: Request, env: EdgeEnv): Promise<Response> {
  const caller = await devCaller(request, env, "POST");
  if ("response" in caller) {
    return caller.response;
  }
  const ask = readAppFaultAsk(await request.text());
  if (ask === "malformed") {
    return text(
      400,
      'Send {"app": <a Hub app id>, "code": "drive_full" | "too_large" | "not_found" | "rate_limited" | "unavailable", "count": 1 to 50} or {"app": <a Hub app id>, "clear": true}',
    );
  }
  const state = await syloStub(env, caller.name).appFaultsForDev(caller.name, ask);
  if (state === "refused") {
    return text(404, "Not found");
  }
  return state === "full" ? text(409, "Too many apps hold faults; clear one first") : Response.json(state);
}

/** The live check of error reporting, in the caller's own Sylo. Where the dev routes don't exist, the route doesn't. */
async function errorCheck(request: Request, env: EdgeEnv): Promise<Response> {
  const caller = await devCaller(request, env, "POST");
  if ("response" in caller) {
    return caller.response;
  }
  const canary = readCanary(await request.text());
  if (canary === undefined) {
    return text(400, 'Send {"canary": "<8 to 64 letters, digits and ->"}');
  }
  const check = await syloStub(env, caller.name).checkErrorsForDev(caller.name, canary);
  return check === "refused" ? text(404, "Not found") : Response.json(check);
}

/**
 * The developer route that forces the caller's own hourly memory upkeep now: `POST /dev/upkeep` runs one (skipping its trigger, its hour and its window, never its eight a day)
 * and answers which parts ran. With `{"tidy": true}` it runs the weekly tidy too, after the upkeep, and answers what the tidy did in counts
 * (`tidy`): a local edge alone, as the bench's simulated weeks are local, so a deployed edge answers it as for a path never there. Where the dev routes don't exist
 * (production), the route doesn't.
 */
async function upkeepForDev(request: Request, env: EdgeEnv): Promise<Response> {
  const caller = await devCaller(request, env, "POST");
  if ("response" in caller) {
    return caller.response;
  }
  const ask = readUpkeepAsk(await request.text());
  if (ask === "malformed") {
    return text(400, 'Send nothing for the upkeep, or {"tidy": true} for the weekly tidy too');
  }
  if (ask.tidy && !acceptsDevTokens(readDeployment(env.SYLO_ENV))) {
    return text(404, "Not found");
  }
  const answer = await syloStub(env, caller.name).upkeepForDev(caller.name, ask);
  return answer === "refused" ? text(404, "Not found") : Response.json(answer);
}

/**
 * Core memory for a memory step's snapshot: `GET /dev/core-memory` answers `{on, memory, user}` for the caller's own Sylo, its two lists as they stand (empty where
 * core memory is off). Where the dev routes don't exist (production), the route doesn't; 503 while a sealed Sylo holds no keys.
 */
async function coreMemoryForDev(request: Request, env: EdgeEnv): Promise<Response> {
  const caller = await devCaller(request, env, "GET");
  if ("response" in caller) {
    return caller.response;
  }
  const answer = await syloStub(env, caller.name).coreMemoryForDev(caller.name);
  if (answer === "locked") {
    return text(503, "This Sylo holds no keys now; open it signed in as this account first");
  }
  if (answer === "unreadable") {
    return text(503, "This Sylo's core memory will not read");
  }
  return answer === "refused" ? text(404, "Not found") : Response.json(answer);
}

/**
 * The bench's wait for the index after an import: `GET /dev/memory-index` answers `{pendingNotes, pendingMessages, off, dayLimited}` for the caller's own Sylo and
 * makes its pass due. Where the dev routes don't exist (production), the route doesn't; 503 while a sealed Sylo holds no keys.
 */
async function memoryIndexForDev(request: Request, env: EdgeEnv): Promise<Response> {
  const caller = await devCaller(request, env, "GET");
  if ("response" in caller) {
    return caller.response;
  }
  const answer = await syloStub(env, caller.name).memoryIndexForDev(caller.name);
  if (answer === "locked") {
    return text(503, "This Sylo holds no keys now; open it signed in as this account first");
  }
  return answer === "refused" ? text(404, "Not found") : Response.json(answer);
}

/**
 * The bench's clock for the caller's own Sylo, local only: `POST /dev/clock` with `{"day": "YYYY-MM-DD"}` makes that day today for it (the weekly tidy, the turn
 * prompt's day, recall and the sweep's sense of what is past), `{"day": null}` clears it, and `GET` reads it; each answers `{day}`, null for the real one. A deployed
 * edge (staging, production) answers as for a path never there: its day is the real one.
 */
async function clockForDev(request: Request, env: EdgeEnv): Promise<Response> {
  if (!acceptsDevTokens(readDeployment(env.SYLO_ENV))) {
    return text(404, "Not found");
  }
  const caller = await devCaller(request, env, request.method === "GET" ? "GET" : "POST");
  if ("response" in caller) {
    return caller.response;
  }
  const ask = request.method === "GET" ? undefined : readClockAsk(await request.text());
  if (ask === "malformed") {
    return text(400, 'Send {"day": "YYYY-MM-DD"} to set it, or {"day": null} to clear it');
  }
  const answer = await syloStub(env, caller.name).clockForDev(caller.name, ask?.day);
  return answer === "refused" ? text(404, "Not found") : Response.json(answer);
}

/**
 * What memory returned in the caller's own Sylo, for the bench's retrieval scoring: `GET /dev/recalled` answers `{turns, notes}`, the last turns' notes by id and
 * every note with the person's words it cites and its day. Where the dev routes don't exist (production), the route doesn't; 503 while a sealed Sylo holds no keys.
 */
async function recalledForDev(request: Request, env: EdgeEnv): Promise<Response> {
  const caller = await devCaller(request, env, "GET");
  if ("response" in caller) {
    return caller.response;
  }
  const answer = await syloStub(env, caller.name).recalledForDev(caller.name);
  if (answer === "locked") {
    return text(503, "This Sylo holds no keys now; open it signed in as this account first");
  }
  return answer === "refused" ? text(404, "Not found") : Response.json(answer);
}

/**
 * Which page each browser look pictured in the caller's own Sylo, for the bench: `POST /dev/looks` with `{"pages": [address, ...]}` starts the record over and
 * answers `{pages}`, those addresses hashed as the looks' pages will be; `GET` answers `{looks, truncated}`, each look's time and hashed page. No answer gives the
 * salt or an address. Nothing is kept until it is asked for. Where the dev routes don't exist (production), the route doesn't.
 */
async function looksForDev(request: Request, env: EdgeEnv): Promise<Response> {
  const caller = await devCaller(request, env, request.method === "GET" ? "GET" : "POST");
  if ("response" in caller) {
    return caller.response;
  }
  const ask = request.method === "GET" ? undefined : readLooksAsk(await request.text());
  if (ask === "malformed") {
    return text(400, 'Send {"pages": ["https://..."]}, the addresses to hash, or none');
  }
  const answer = await syloStub(env, caller.name).looksForDev(caller.name, ask?.pages);
  if (answer === "not_begun") {
    return text(409, "No record of looks was asked for");
  }
  return answer === "refused" ? text(404, "Not found") : Response.json(answer);
}

/** The dev routes a path alone names; each answers as for a path never there where the dev routes don't exist. */
const DEV_ROUTES: Readonly<Record<string, (request: Request, env: EdgeEnv) => Promise<Response>>> = Object.freeze({
  "/dev/reset": resetForDev,
  "/dev/onboarding-reset": resetOnboardingForDev,
  [ERROR_CHECK_PATH]: errorCheck,
  [GUEST_DEV_PATH]: guestForDev,
  "/dev/storage": storageForDev,
  "/dev/app-files": appFilesForDev,
  "/dev/app-faults": appFaultsForDev,
  "/dev/upkeep": upkeepForDev,
  "/dev/memory-index": memoryIndexForDev,
  "/dev/clock": clockForDev,
  "/dev/recalled": recalledForDev,
  "/dev/looks": looksForDev,
  "/dev/core-memory": coreMemoryForDev,
});

/**
 * The routes that take no session: the health check, the site icons, a server's proof where the place has a server's identity, a chat's, which go by the
 * pass a device shows (the chats spec, rule 5), and those of a person's own list of chats, which go by a request proof (rule 6 there).
 */
function openRoute(request: Request, env: EdgeEnv, pathname: string): Response | Promise<Response> | undefined {
  if (request.method === "GET" && pathname === "/health") {
    return health(env);
  }
  if (isChatRoute(pathname)) {
    return chatRoute(request, env);
  }
  if (isOwnChatRoute(pathname)) {
    return ownChatRoute(request, env, {
      own: (account) => syloStub(env, `${account}.main`),
      pastLimit: (asked) => pastHomeLimit(asked, env, "chats:"),
      retryMs: Number(HOME_RETRY_AFTER_SECONDS) * 1000,
    });
  }
  // Only a place with a server's identity has the route (crypto objects spec, rule 370); anywhere else the path is answered as any unknown one.
  const identity = pathname === SERVER_PROOF_PATH ? whenOffered(serverIdentityFor(env)) : undefined;
  if (identity !== undefined) {
    return serverProofRoute(request, identity, cryptoModule, { limits: whenOffered(sourceLimitsFor(env)) });
  }
  return pathname === FAVICON_PATH ? faviconRoute(request, (url, init) => fetch(url, init), caches.default) : undefined;
}

/** The routes other services call us on, each answering 404 until its own secrets are set: the phone line and the Slack app. */
function webhookRoute(request: Request, env: EdgeEnv, pathname: string, ctx?: ExecutionContext): Response | Promise<Response> | undefined {
  if (isPhoneRoute(pathname)) {
    return phoneRoute(request, env, syloPhoneDesk(env));
  }
  return isSlackRoute(pathname) ? slackWebhook(request, env, ctx) : undefined;
}

/**
 * The Sylo of an account as the door calls it: the object's own method takes the object's name first (it refuses a name that is not its own), which the
 * door's one-argument `SyloDesk` leaves out, so the name is bound here and nowhere else.
 */
export function slackDeskOf(env: EdgeEnv): DeskOf {
  return (account) => {
    const name = `${account}.main`;
    const stub = syloStub(env, name) as unknown as { slackDeliver(name: string, envelope: SlackEnvelope): Promise<SlackDelivered> };
    return { slackDeliver: (envelope) => stub.slackDeliver(name, envelope) };
  };
}

/**
 * The door's handler: the principal and the Sylo behind it. The stub's own type is too deep for the checker, and `slackDeliver` is the desk's method
 * (the Slack gateway's contract, `@sylo/slack/contract`): the door calls this one method and no other.
 */
function slackDoor(env: EdgeEnv, backend: SlackBackend): SlackHandler {
  const install = readInstallConfig(env);
  if (install === undefined) {
    return () => Promise.resolve();
  }
  const links = backendLinkStore(backend);
  return doorHandler({
    principals: principalResolver(links),
    mirror: { links, installs: { store: backendInstallStore(backend), tokenKey: install.tokenKey } },
    deskOf: slackDeskOf(env),
    throttle: cacheThrottleStore(caches.default),
  });
}

// The install and link routes need the backend and the gateway's own service key; without them they are not there, and an accepted event goes nowhere.
function slackWebhook(request: Request, env: EdgeEnv, ctx?: ExecutionContext): Promise<Response> {
  const backend = slackBackend(env, cryptoModule);
  const links = backend === undefined ? undefined : backendLinkStore(backend);
  return slackRoute(
    request,
    env,
    backend === undefined ? () => Promise.resolve() : slackDoor(env, backend),
    (work) => ctx?.waitUntil(work),
    Date.now(),
    backend === undefined || links === undefined ? undefined : { store: backendInstallStore(backend), links, onRemoved: (teamId) => links.removeTeam(teamId) },
  );
}

/** The routes only the backend calls, each with a token of its own: `edge_purge` (backend API spec, rule 122) and `edge_close` (rule 242). */
function backendRoute(request: Request, env: EdgeEnv, pathname: string): Promise<Response> | undefined {
  if (isPurgeRoute(pathname)) {
    return purgeRoute(request, env, readDeployment(env.SYLO_ENV), (name) => wipeSylo(env, name));
  }
  return isCloseRoute(pathname) ? closeRoute(request, env, readDeployment(env.SYLO_ENV)) : undefined;
}

function route(request: Request, env: EdgeEnv, ctx?: ExecutionContext): Response | Promise<Response> {
  const { pathname } = new URL(request.url);
  const open = openRoute(request, env, pathname);
  if (open !== undefined) {
    return open;
  }
  if (pathname === "/connect") {
    return connect(request, env);
  }
  if (pathname === VIEW_ROUTE) {
    return view(request, env);
  }
  if (pathname.startsWith(HOME_PATH_PREFIX)) {
    return home(request, env, pathname);
  }
  const devRoute = Object.hasOwn(DEV_ROUTES, pathname) ? DEV_ROUTES[pathname] : undefined;
  if (devRoute !== undefined) {
    return devRoute(request, env);
  }
  if (isBoxDevRoute(pathname)) {
    return boxForDev(request, env, pathname);
  }
  if (pathname === CALLBACK_PATH) {
    return oauthCallback(request, env);
  }
  if (pathname === CLIENT_DOCUMENT_PATH) {
    return clientDocument(request, env);
  }
  const fromBackend = backendRoute(request, env, pathname);
  if (fromBackend !== undefined) {
    return fromBackend;
  }
  if (isMapRoute(pathname)) {
    return mapRoute(request, env);
  }
  if (isPlaceRoute(pathname)) {
    return placeRoute(request, env, cryptoModule);
  }
  if (isDebugTracesRoute(pathname)) {
    // The route names an account by its id; its Sylo is `<account>.main` (backend API spec, rule 17). A name that is not an account id answers `refused` before any
    // object is built: a dev user's name would make one the plain store refuses on a deployment that may hold real data.
    return debugTracesRoute(request, env, (account, after, afterId) => {
      if (!ACCOUNT_ID.test(account)) {
        return Promise.resolve("refused" as const);
      }
      const name = `${account}.main`;
      return syloStub(env, name).debugTraces(name, after, afterId);
    });
  }
  const webhook = webhookRoute(request, env, pathname, ctx);
  if (webhook !== undefined) {
    return webhook;
  }
  if (isKeyReleaseRoute(pathname)) {
    return keyreleaseRoute(request, env, (name, input) => syloStub(env, name).edgeCancel(input));
  }
  return text(404, "Not found");
}

export default {
  // The runtime always passes `ctx`; a test calling the handler directly may not.
  async fetch(request: Request, env: EdgeEnv, ctx?: ExecutionContext): Promise<Response> {
    try {
      return await route(request, env, ctx);
    } catch (error) {
      new ErrorReports(env, { waitUntil: (promise) => ctx?.waitUntil(promise) }).report(error, "worker.fetch");
      throw error;
    }
  },
  // The cron (wrangler.jsonc): one refresh of the shared story pool where it is bound (staging), which no person's object takes part in, and one look
  // at whether the model account still has credit to pay for turns (`model/credit.ts`).
  async scheduled(_controller: ScheduledController, env: EdgeEnv, ctx: ExecutionContext): Promise<void> {
    const reports = new ErrorReports(env, { waitUntil: (promise) => ctx.waitUntil(promise) });
    ctx.waitUntil(refreshPool(env.NEWS_POOL).catch((error: unknown) => reports.report(error, "pool.refresh")));
    ctx.waitUntil(
      probeModelCredit(env, (url, init) => fetch(url, init), Date.now(), { reports }).catch((error: unknown) => reports.report(error, "model.credit")),
    );
  },
} satisfies ExportedHandler<EdgeEnv>;
