// Every request to the spec's routes, checked in the order rule 10 of docs/specs/backend-api/v1.md gives, refusing with the first code that
// applies. The target is read exactly as the request line carried it, never decoded or normalized, so what the edge signed is what is routed.
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  type ApiErrorCode,
  type Caller,
  type Credentials,
  callerOf,
  decodeParts,
  keyreleaseCaller,
  type MatchedRoute,
  matchRoute,
  needsAccountFor,
  REVIEW_ACCOUNT,
  type Route,
  type RouteCaller,
  type RouteName,
  reviewCaller,
  SLACK_ACCOUNT,
  slackCaller,
} from "@sylo/protocol/api/routes";
import { activationHeaders, BODY_DIGEST_HEADER, hostHeaders, PROOF_HEADER, serviceHeaders } from "@sylo/protocol/api/service";
import { decodeBase64url } from "@sylo/protocol/base64url";
import type pg from "pg";
import { type Session, sessionById, toHour } from "../auth/sessions.ts";
import type { SessionTokens } from "../auth/tokens.ts";
import { type User, userByAccount } from "../auth/users.ts";
import { requesterAddress } from "../client-address.ts";
import type { Config } from "../config.ts";
import type { Core, KeyNeed, VerifiedMove, VerifiedProof } from "../core.ts";
import type { PairingGate } from "../edition.ts";
import { errFields } from "../errors.ts";
import type { Logger } from "../log.ts";
import { acceptNonce, seenNonce } from "../nonces.ts";
import {
  type Answer,
  type BodyUse,
  countBody,
  declaredLength,
  drainRest,
  headerValues,
  heldBody,
  INTERNAL,
  type ReadBody,
  readBody,
  refusal,
  type Spool,
  UNAVAILABLE,
  writeAnswer,
} from "./answers.ts";
import type { ChainCache } from "./chains.ts";
import { deviceSeen } from "./devices.ts";
import { homeRefusal, hostActor, hostUser, type PendingHost } from "./host.ts";
import { checkIntent, type GrantedIntent } from "./intents.ts";
import { webDeviceRefusal } from "./web-device.ts";

/** How far a request proof's `at` may be from now (rule 86, step 3), as a service request's time (rule 15, step 4). */
const PROOF_SKEW_MS = 60_000;
const BEARER = /^Bearer ([\x21-\x7e]{1,1024})$/;
const RULE_11_HEADERS = Object.values(serviceHeaders);
const DIGEST_BYTES = 32;
// The SHA-256 of no bytes: what rule 15's steps 1 and 2 are judged with for a request that names no digest, as they need none.
const EMPTY_BODY_DIGEST = heldBody(new Uint8Array(), "digest").digest;

/** What a route's own checks get, once rule 10's steps 1 to 11 passed. */
export interface RouteContext {
  readonly route: Route;
  readonly caller: RouteCaller;
  /** The user the request acts for: the token's (rule 18), or the one whose account a service request names (rule 20). */
  readonly user: User;
  /** An app request's session's identity public key: the one a genesis posted under it must name. Null for a service request, or none given. */
  readonly identity: Uint8Array | null;
  readonly params: Readonly<Record<string, string | number>>;
  readonly body: unknown;
  /** The verified request proof of an app write (rule 86), or of a host request (rule 158). */
  readonly proof: VerifiedProof | undefined;
  /** That proof's bytes, as sent: what a deletion keeps for every device to check (rule 118). */
  readonly proofBytes: Uint8Array | undefined;
  /** The intent a service request to a route that takes one was made under, checked as rules 26 and 83 say. */
  readonly intent: GrantedIntent | undefined;
  /** The SHA-256 of the body as it came: what an idempotency key's replay compares (rule 39 and the others). */
  readonly digest: Uint8Array;
  /** A blob's bytes, spooled as they came. */
  readonly upload: Spool | undefined;
  /** An app request's session: its id, the device it came with, a companion session's grant, and whether it is a web device's (rule 148). */
  readonly session: Pick<Session, "id" | "device" | "grant" | "web"> | undefined;
  /** A host request's computer: the home device, or the device a move statement takes the Sylo to before its head is stored (rule 160). */
  readonly host: Host | undefined;
  /** The request's `Accept-Language`, for an email written in the person's language; used once and never kept. */
  readonly acceptLanguage?: string | undefined;
  readonly now: number;
}

/** The computer a host request came from (rules 158 and 160). */
export interface Host {
  readonly device: Uint8Array;
  /** The move statement it acts under, before the head naming it is stored; null once it is the newest head's home device. */
  readonly move: VerifiedMove | null;
  /** A computer the newest head left (rule 158, step 7): it writes its packages' blobs, its manifest signed by its own background key. */
  readonly left?: true;
}

export type RouteHandler = (context: RouteContext) => Promise<Answer>;

/** What a route's own checks get from a request with no credential, which acts for no user: a joiner's (rule 127), or `get_purged`'s (rule 123). */
export interface JoinerContext {
  readonly route: Route;
  readonly params: Readonly<Record<string, string | number>>;
  readonly body: unknown;
  /** The SHA-256 of the body as it came: what a retry is matched by. */
  readonly digest: Uint8Array;
  /** The source address its limit counts by (`requesterAddress`): counted for a minute and kept nowhere else. */
  readonly source: string;
  readonly now: number;
}

export type JoinerHandler = (context: JoinerContext) => Promise<Answer>;

/**
 * What a review route's own checks get from a review request (rule 180), which acts for no account and no user: the route, its decoded parts,
 * and the name of the review page's key that signed it, which its request line names in place of a user (rule 190).
 */
export interface ReviewContext {
  readonly route: Route;
  readonly params: Readonly<Record<string, string | number>>;
  readonly body: unknown;
  readonly key: string;
  readonly now: number;
}

export type ReviewHandler = (context: ReviewContext) => Promise<Answer>;

/** What a Slack route's own checks get from a Slack gateway request (rule 216): as a review request's, it acts for no account and no user. */
export type SlackContext = ReviewContext;
export type SlackHandler = (context: SlackContext) => Promise<Answer>;

/**
 * The caller of a route the key-release Worker, joiners and the review page can't call: rule 10's step 5 keeps their requests from every route
 * but their own. A host request acts as a device does (rule 158), so it reads and writes as an app's would.
 */
export function edgeOrApp(caller: RouteCaller): Caller {
  if (caller === "keyrelease" || caller === "joiner" || caller === "review" || caller === "slack") {
    throw new Error(`a ${caller} request reached a route that takes none`);
  }
  return caller === "host" ? "app" : caller;
}

export interface PipelineDeps {
  readonly pool: pg.Pool;
  readonly core: Core;
  /** Users' chains as the core holds them, which request proofs are checked against. */
  readonly chains: ChainCache;
  readonly config: Pick<
    Config,
    "deployment" | "serviceKeys" | "keyreleaseServiceKeys" | "reviewServiceKeys" | "slackServiceKeys" | "keyreleaseKeySet" | "clientAddressHeader"
  >;
  readonly tokens: SessionTokens;
  readonly handlers: Partial<Readonly<Record<RouteName, RouteHandler>>>;
  /** The handlers for requests with no credential: the pairing routes' (rule 127), and `get_purged`'s (rule 123). */
  readonly joinerHandlers: Partial<Readonly<Record<RouteName, JoinerHandler>>>;
  /** The review routes' handlers for the review page's requests (rules 180 to 183). */
  readonly reviewHandlers: Partial<Readonly<Record<RouteName, ReviewHandler>>>;
  /** The Slack routes' handlers for the Slack gateway's requests (rules 216 to 218). */
  readonly slackHandlers: Partial<Readonly<Record<RouteName, SlackHandler>>>;
  /** What the pairing routes' limits count (rules 127 and 130). */
  readonly counts: PairingGate;
  readonly now: () => number;
  readonly log: Logger;
  readonly report: (error: unknown) => void;
}

/** What a request ended as, with what its log line names. */
export interface Outcome {
  readonly answer: Answer;
  readonly route?: RouteName;
  readonly caller?: RouteCaller;
  readonly user?: string;
  /** The number the backend gave the registration of the intent a service request was made under (rule 29), once it checked. */
  readonly intent?: number;
  /** The path parameters, query and body as rule 10's steps 8 and 9 decoded them, once they did: what the vector runner compares. */
  readonly decoded?: { readonly params: Readonly<Record<string, string | number>>; readonly body: unknown };
}

/** A request as it came: its method and target exactly as the request line carried them, every value of each header, and its body. */
export interface RawRequest {
  readonly method: string;
  readonly target: string;
  readonly headers: ReadonlyMap<string, readonly string[]>;
  /** The body's declared length; undefined for a chunked body, whose length is known only once it's read. */
  readonly length: number | undefined;
  /**
   * Reads the body, hashing it as it comes and keeping its bytes only for `"bytes"`, or `too_large` as soon as it passes `limit`, read no
   * further. Only once the request's credentials passed.
   */
  readonly body: (limit: number, use: BodyUse) => Promise<ReadBody | "too_large">;
  /** Reads the body to nowhere, keeping no byte: `over` once it passes `limit`, `within` at its end, `unknown` at the drain cap. */
  readonly count: (limit: number) => Promise<"over" | "within" | "unknown">;
  /** The address the connection came from: what a joiner's limit counts by unless the deployment names a header a front door writes (rule 127). */
  readonly source?: string | undefined;
}

/** A request held in memory, as the tests and the vector runners make one: `chunked` leaves its length undeclared. */
export function heldRequest(request: {
  readonly method: string;
  readonly target: string;
  readonly headers: ReadonlyMap<string, readonly string[]>;
  readonly body: Uint8Array;
  readonly chunked?: boolean;
}): RawRequest {
  const { body } = request;
  return {
    method: request.method,
    target: request.target,
    headers: request.headers,
    length: request.chunked === true ? undefined : body.length,
    body: (limit, use) => Promise.resolve(body.length > limit ? "too_large" : heldBody(body, use)),
    count: (limit) => Promise.resolve(body.length > limit ? "over" : "within"),
  };
}

export async function handleV1(incoming: IncomingMessage, outgoing: ServerResponse, deps: PipelineDeps): Promise<void> {
  const started = performance.now();
  const request: RawRequest = {
    method: incoming.method ?? "",
    target: incoming.url ?? "",
    headers: headerValues(incoming),
    length: declaredLength(incoming),
    body: (limit, use) => readBody(incoming, limit, use),
    count: (limit) => countBody(incoming, limit),
    source: incoming.socket.remoteAddress,
  };
  let outcome: Outcome;
  try {
    outcome = await checkRequest(request, deps);
  } catch (error) {
    deps.log.event("request.failed", errFields(error));
    deps.report(error);
    outcome = { answer: INTERNAL };
  }
  // A body not read to its end (refused before its credentials passed, or too large) is drained up to the cap, keeping nothing.
  writeAnswer(outgoing, outcome.answer, incoming.complete ? undefined : drainRest(incoming));
  const code = typeof outcome.answer.body.error === "string" ? outcome.answer.body.error : undefined;
  deps.log.event("request", {
    route: outcome.route,
    caller: outcome.caller,
    user: outcome.user,
    intent: outcome.intent,
    status: outcome.answer.status,
    code,
    ...outcome.answer.log,
    ms: Math.round(performance.now() - started),
  });
}

/**
 * Rule 10, to the route's answer. Steps 1 to 7 here: the request as it came, then whose it is. Every credential the headers carry is checked
 * before a byte of the body is read, and no byte is kept until they pass: a declared length past the limit is step 3 at once, and a chunked
 * body under a refused credential is read to nowhere, capped, to tell step 3 from the refusal. A service request's signature covers its body's
 * SHA-256, which its `Sylo-Body-Digest` names (rule 11), so all of rule 15 and step 7 come first too, and the body is then checked against it.
 * From a caller deployed before that header, only rule 15's steps 1 and 2 do: its body is read, up to the route's limit, before the signature.
 */
export async function checkRequest(raw: RawRequest, deps: PipelineDeps): Promise<Outcome> {
  const { method, target, headers } = raw;
  const found = matchRoute(method, target);
  if (!found.ok) {
    return { answer: refusal(found.code) };
  }
  const { route } = found.matched;
  if (raw.length !== undefined && raw.length > route.bodyLimit) {
    return { answer: refusal("too_large"), route: route.name };
  }
  const caller = callerFor(route, headers, deps.config);
  if (!caller.ok) {
    return { answer: await refusedUnread(raw, route.bodyLimit, refusal(caller.code)), route: route.name };
  }
  if (caller.caller === "joiner") {
    return joinerRequest(raw, found.matched, deps);
  }
  if (caller.caller === "review") {
    return accountlessRequest(raw, found.matched, deps, "review");
  }
  if (caller.caller === "slack") {
    return accountlessRequest(raw, found.matched, deps, "slack");
  }
  const now = deps.now();
  const early = await earlyActor(deps, caller.caller, { method, target, headers, now, route: route.name });
  if ("code" in early) {
    return { answer: await refusedUnread(raw, route.bodyLimit, refusal(early.code, early.detail)), route: route.name, caller: caller.caller };
  }
  // A route this backend doesn't serve keeps no byte of a body.
  if (deps.handlers[route.name] === undefined && route.body !== undefined) {
    return { answer: await refusedUnread(raw, route.bodyLimit, UNAVAILABLE), route: route.name, caller: caller.caller };
  }
  // A blob's bytes are never held whole: they go to a file as they come, with their digest taken for the signature or proof that covers them.
  const body = await raw.body(route.bodyLimit, route.body === "bytes" ? "spool" : "bytes");
  if (body === "too_large") {
    return { answer: refusal("too_large"), route: route.name, caller: caller.caller };
  }
  try {
    const actor = await bodyActor(deps, early, found.matched, { method, target, headers, bodyDigest: body.digest, now });
    if ("code" in actor) {
      return { answer: refusal(actor.code, actor.detail), route: route.name, caller: caller.caller };
    }
    const request: Checked = { matched: found.matched, caller: caller.caller, actor, method, target, headers, body, now };
    const checked = await checkFor(request, deps);
    // The join notice's lines name no user (rule 156): which account a new device asked to join, and when, stays out of the logs.
    const named = UNNAMED_ROUTES.has(route.name) ? {} : { user: actor.user.id };
    return { ...checked, route: route.name, caller: caller.caller, ...named };
  } finally {
    await body.spool?.discard();
  }
}

/**
 * A joiner's request (rule 127): no credential and no user, so after rule 10's step 5 come its source's limit, then the path, the body and
 * the route's own checks. The source counts toward the limit for a minute in this process's memory, and is logged nowhere.
 */
async function joinerRequest(raw: RawRequest, matched: MatchedRoute, deps: PipelineDeps): Promise<Outcome> {
  const { route } = matched;
  const at = { route: route.name, caller: "joiner" as const };
  const now = deps.now();
  const source = requesterAddress(deps.config.clientAddressHeader, (name) => raw.headers.get(name), raw.source) ?? "unknown";
  const wait = deps.counts.joiner(source, now);
  if (wait !== undefined) {
    return { answer: await refusedUnread(raw, route.bodyLimit, { ...refusal("rate_limited"), headers: { "retry-after": String(wait) } }), ...at };
  }
  const handler = deps.joinerHandlers[route.name];
  if (handler === undefined) {
    return { answer: await refusedUnread(raw, route.bodyLimit, UNAVAILABLE), ...at };
  }
  const body = await raw.body(route.bodyLimit, "bytes");
  if (body === "too_large") {
    return { answer: refusal("too_large"), ...at };
  }
  const parts = decodeParts(matched, "joiner", { ...namedHeaders(raw.headers, "joiner"), body: body.bytes ?? new Uint8Array() });
  if (!parts.ok) {
    return { answer: refusal(parts.code), ...at };
  }
  const answer = await handler({ route, params: parts.params, body: parts.body, digest: body.digest, source, now });
  return { answer, ...at, decoded: { params: parts.params, body: parts.body } };
}

/**
 * A review request (rule 180) or a Slack gateway request (rule 216): rule 15 over the caller's own keys, then, as it names no account, no step 7,
 * then the path, the body and the route's own checks. Its request line names the key in place of a user (rule 190). Each class has its own handlers,
 * so a request reaches only the routes its class lists.
 */
async function accountlessRequest(raw: RawRequest, matched: MatchedRoute, deps: PipelineDeps, kind: "review" | "slack"): Promise<Outcome> {
  const { route } = matched;
  const at = { route: route.name, caller: kind };
  const now = deps.now();
  const early = await earlyService(deps, { method: raw.method, target: raw.target, headers: raw.headers, now }, (service) => Promise.resolve(service));
  if ("code" in early) {
    return { answer: await refusedUnread(raw, route.bodyLimit, refusal(early.code)), ...at };
  }
  const handler = (kind === "review" ? deps.reviewHandlers : deps.slackHandlers)[route.name];
  if (handler === undefined) {
    return { answer: await refusedUnread(raw, route.bodyLimit, UNAVAILABLE), ...at };
  }
  const body = await raw.body(route.bodyLimit, "bytes");
  if (body === "too_large") {
    return { answer: refusal("too_large"), ...at };
  }
  const verified = await early.over(body.digest);
  if ("code" in verified) {
    return { answer: refusal(verified.code), ...at };
  }
  const named = { ...at, user: verified.key };
  const parts = decodeParts(matched, kind, { ...namedHeaders(raw.headers, kind), body: body.bytes ?? new Uint8Array() });
  if (!parts.ok) {
    return { answer: refusal(parts.code), ...named };
  }
  const answer = await handler({ route, params: parts.params, body: parts.body, key: verified.key, now });
  return { answer, ...named, decoded: { params: parts.params, body: parts.body } };
}

/** The routes whose request log line holds no user id (rule 156). */
const UNNAMED_ROUTES: ReadonlySet<RouteName> = new Set(["post_join_notice", "get_join_notice"]);

// A refusal before the body was read: rule 10's step 3 comes first, so a chunked body is counted, keeping nothing, up to the drain cap.
async function refusedUnread(raw: RawRequest, limit: number, answer: Answer): Promise<Answer> {
  if (raw.length !== undefined) {
    return answer;
  }
  return (await raw.count(limit)) === "over" ? refusal("too_large") : answer;
}

/** A request whose credentials and user rule 10's first seven steps accepted. */
interface Checked {
  readonly matched: MatchedRoute;
  readonly caller: RouteCaller;
  readonly actor: Acting;
  readonly method: string;
  readonly target: string;
  readonly headers: ReadonlyMap<string, readonly string[]>;
  readonly body: ReadBody;
  readonly now: number;
}

// Rule 10's steps 8 to 12.
async function checkFor(request: Checked, deps: PipelineDeps): Promise<Pick<Outcome, "answer" | "decoded" | "intent">> {
  const { route } = request.matched;
  const parts = decodeParts(request.matched, request.caller, {
    ...namedHeaders(request.headers, request.caller),
    body: route.body === "bytes" ? undefined : (request.body.bytes ?? new Uint8Array()),
  });
  if (!parts.ok) {
    return { answer: refusal(parts.code) };
  }
  const decoded = { params: parts.params, body: parts.body };
  return { ...(await answerFor(request, parts, deps)), decoded };
}

// A host request's computer, as the route sees it (rules 158 and 160): its device, the move it acts under, and whether the newest head left it.
function hostOf(actor: Acting): Host | undefined {
  const host = actor.host;
  return host === undefined ? undefined : { device: host.proof.device, move: host.move, ...(host.left === true ? { left: true as const } : {}) };
}

// Rule 10's steps 10 to 12, once the request decoded.
async function answerFor(
  request: Checked,
  parts: { readonly params: Readonly<Record<string, string | number>>; readonly body: unknown },
  deps: PipelineDeps,
): Promise<{ readonly answer: Answer; readonly intent?: number }> {
  const { route } = request.matched;
  const { user } = request.actor;
  if (needsAccountFor(route, parts.body) && user.account === null) {
    return { answer: refusal("no_bundle") };
  }
  // A route this backend doesn't serve is answered so before its intent or proof, so neither is checked over a request no route takes.
  const handler = deps.handlers[route.name];
  if (handler === undefined) {
    return { answer: UNAVAILABLE };
  }
  let intent: GrantedIntent | undefined;
  if (request.caller === "service" && route.intent === "needed") {
    const checked = await checkIntent(deps, user, {
      route: route.name,
      intent: request.actor.intent ?? new Uint8Array(),
      method: request.method,
      target: request.target,
      bodyDigest: request.body.digest,
      headers: request.headers,
      now: request.now,
    });
    if ("answer" in checked) {
      return { answer: checked.answer };
    }
    intent = checked.intent;
  }
  const proven =
    request.caller === "app" && route.proof ? await provenRequest(deps, user, request) : { proof: request.actor.host?.proof, proofBytes: undefined };
  if ("answer" in proven) {
    return { answer: proven.answer };
  }
  const { proof, proofBytes } = proven;
  const web = await webRefusal(deps, request, user, route, parts, proof);
  if (web !== undefined) {
    return { answer: web };
  }
  // Rule 161 comes after rule 10's step 11 and before the route's own checks, as do rules 163 and 166's refusals of what a home doesn't use.
  const host = hostOf(request.actor);
  const home = await homeRefusal(deps, { route, caller: request.caller, user, params: parts.params, body: parts.body, left: host?.left === true });
  if (home !== undefined) {
    return { answer: home };
  }
  const answer = await handler({
    route,
    caller: request.caller,
    user,
    identity: request.actor.identity,
    params: parts.params,
    body: parts.body,
    proof,
    proofBytes,
    intent,
    digest: request.body.digest,
    upload: request.body.spool,
    session: request.actor.session,
    host,
    acceptLanguage: request.headers.get("accept-language")?.join(", "),
    now: request.now,
  });
  return intent === undefined ? { answer } : { answer, intent: intent.number };
}

// Rule 148's allow-list for a web device, whichever way the request says who asks: its proof's device, or its session's where the route takes no proof.
function webRefusal(
  deps: PipelineDeps,
  request: Checked,
  user: Checked["actor"]["user"],
  route: Route,
  parts: { readonly params: Readonly<Record<string, string | number>>; readonly body: unknown },
  proof: { readonly device: Uint8Array } | undefined,
): Promise<Answer | undefined> {
  if (request.caller !== "app") {
    return Promise.resolve(undefined);
  }
  return webDeviceRefusal(deps.pool, deps.core, user, {
    device: proof?.device ?? request.actor.session?.device,
    session: request.actor.session,
    proved: proof !== undefined,
    route: route.name,
    params: parts.params,
    body: parts.body,
  });
}

/**
 * Rule 10's steps 4 and 5. A signed request is the edge's, a key-release request or a review request by the key its `Sylo-Key` names (rules 9,
 * 104 and 180); one naming a key the backend doesn't know, or none, passes when the route takes any kind of service caller, and rule 15 refuses
 * it at step 6. A deployment with no review key has no review page, and refuses every review route here.
 */
function callerFor(
  route: Route,
  headers: ReadonlyMap<string, readonly string[]>,
  config: Pick<Config, "serviceKeys" | "keyreleaseServiceKeys" | "reviewServiceKeys" | "slackServiceKeys">,
): { readonly ok: true; readonly caller: RouteCaller } | { readonly ok: false; readonly code: ApiErrorCode } {
  const credentials = credentialsOf(headers);
  if (credentials !== "signature") {
    return callerOf(route, credentials);
  }
  const key = single(headers, serviceHeaders.key);
  if (key !== undefined && config.keyreleaseServiceKeys.has(key)) {
    return keyreleaseCaller(route);
  }
  const accountless = accountlessCallerFor(route, key, headers, config);
  if (accountless !== undefined) {
    return accountless;
  }
  if ((key !== undefined && config.serviceKeys.has(key)) || route.callers.includes("service")) {
    return callerOf(route, credentials);
  }
  return route.callers.includes("keyrelease") ? { ok: true, caller: "keyrelease" } : callerOf(route, credentials);
}

// The review page's and the Slack gateway's callers (rules 180 and 216): by the list the key is on, and for a route that lists the class with no key
// of it named, so a deployment holding none refuses every route of it. Undefined when neither class applies.
function accountlessCallerFor(
  route: Route,
  key: string | undefined,
  headers: ReadonlyMap<string, readonly string[]>,
  config: Pick<Config, "serviceKeys" | "reviewServiceKeys" | "slackServiceKeys">,
): { readonly ok: true; readonly caller: RouteCaller } | { readonly ok: false; readonly code: ApiErrorCode } | undefined {
  if (key !== undefined && config.reviewServiceKeys.has(key)) {
    return reviewOf(route, headers);
  }
  if (key !== undefined && config.slackServiceKeys.has(key)) {
    return slackOf(route, headers);
  }
  if (key !== undefined && config.serviceKeys.has(key)) {
    return undefined;
  }
  if (route.callers.includes("review")) {
    return config.reviewServiceKeys.size === 0 ? { ok: false, code: "caller_not_allowed" } : reviewOf(route, headers);
  }
  if (route.callers.includes("slack")) {
    return config.slackServiceKeys.size === 0 ? { ok: false, code: "caller_not_allowed" } : slackOf(route, headers);
  }
  return undefined;
}

// Rule 216: a Slack gateway request names the zero account, which is no account, and one naming any other is refused at step 5. Its key alone is not
// enough: the route must list the `slack` class, so a Slack key reaches the Slack routes and nothing else.
function slackOf(
  route: Route,
  headers: ReadonlyMap<string, readonly string[]>,
): { readonly ok: true; readonly caller: RouteCaller } | { readonly ok: false; readonly code: ApiErrorCode } {
  const account = single(headers, serviceHeaders.account);
  return account !== undefined && account !== SLACK_ACCOUNT ? { ok: false, code: "caller_not_allowed" } : slackCaller(route);
}

// Rule 180: a review request names the zero account, which is no account, and one naming any other is refused at step 5. A missing or repeated
// `Sylo-Account` names none, and rule 15's first step refuses it.
function reviewOf(
  route: Route,
  headers: ReadonlyMap<string, readonly string[]>,
): { readonly ok: true; readonly caller: RouteCaller } | { readonly ok: false; readonly code: ApiErrorCode } {
  const account = single(headers, serviceHeaders.account);
  return account !== undefined && account !== REVIEW_ACCOUNT ? { ok: false, code: "caller_not_allowed" } : reviewCaller(route);
}

// Rule 9: a service request carries Sylo-Signature, an app request Authorization, a host request Sylo-Host-Proof; two or more of them, or
// none, is no kind of request (rule 10, step 4).
function credentialsOf(headers: ReadonlyMap<string, readonly string[]>): Credentials {
  const carried = (
    [
      ["signature", headers.has(serviceHeaders.signature)],
      ["bearer", headers.has("authorization")],
      ["host", headers.has(hostHeaders.proof)],
    ] as const
  ).filter(([, has]) => has);
  if (carried.length > 1) {
    return "both";
  }
  return carried[0]?.[0] ?? "none";
}

function single(headers: ReadonlyMap<string, readonly string[]>, name: string): string | undefined {
  const values = headers.get(name);
  return values?.length === 1 ? values[0] : undefined;
}

// Rule 10's step 8 for the headers of rules 82 and 85, and Sylo-Intent from an app: each with its value when sent once, and whether any came twice.
// A service request's Sylo-Intent was checked with its signature, repeats included (rule 15, step 1).
function namedHeaders(headers: ReadonlyMap<string, readonly string[]>, caller: RouteCaller) {
  const named = [activationHeaders.activation, activationHeaders.activationRequest, activationHeaders.receipt, PROOF_HEADER];
  const unsigned = caller === "app" || caller === "joiner";
  const repeated = [...named, ...(unsigned ? [serviceHeaders.intent] : [])].some((name) => (headers.get(name)?.length ?? 0) > 1);
  const intents = headers.get(serviceHeaders.intent);
  return {
    intent: intents === undefined ? undefined : (intents[0] ?? ""),
    activation: single(headers, activationHeaders.activation),
    activationRequest: single(headers, activationHeaders.activationRequest),
    receipt: single(headers, activationHeaders.receipt),
    proof: single(headers, PROOF_HEADER),
    repeated,
  };
}

/** A service request as it came: what rule 15 checks, its body as the SHA-256 taken as it streamed in. */
export interface Signed {
  readonly method: string;
  readonly target: string;
  readonly headers: ReadonlyMap<string, readonly string[]>;
  readonly bodyDigest: Uint8Array;
  readonly now: number;
}

/**
 * Whose a request is: the user, an app request's session's identity key, and the intent a service request names in `Sylo-Intent`, which rule 15
 * checked the form of.
 */
export interface Acting {
  readonly user: User;
  readonly identity: Uint8Array | null;
  readonly intent: Uint8Array | null;
  /** An app request's session. */
  readonly session?: Pick<Session, "id" | "device" | "grant" | "web">;
  /** A host request's verified proof, and the move statement it acts under, if any (rules 158 and 160). */
  readonly host?: { readonly proof: VerifiedProof; readonly move: VerifiedMove | null; readonly left?: true };
}

/** A refusal of whose a request is, with the crypto objects spec's code where the refusal carries one. */
export interface ActorRefusal {
  readonly code: ApiErrorCode;
  readonly detail?: string;
}

export type Actor = Acting | ActorRefusal;
export type ServiceRefusal = "service_auth_malformed" | "unknown_service_key" | "bad_signature" | "stale_request" | "replayed_request";
const SERVICE_REFUSALS: readonly string[] = ["service_auth_malformed", "unknown_service_key", "bad_signature", "stale_request"];

/** A service request rule 15 accepted: the key that signed it, the account and intent it names. Its nonce is now remembered. */
export interface VerifiedService {
  readonly key: string;
  readonly account: Uint8Array;
  readonly intent: Uint8Array | null;
}

const HEADER_REFUSALS: readonly string[] = ["service_auth_malformed", "unknown_service_key"];

/** The keys a service request's signature is checked against: the edge's, the key-release Worker's and the review page's, one list of names (rule 14). */
type ServiceKeyConfig = Pick<Config, "deployment" | "serviceKeys"> & Partial<Pick<Config, "keyreleaseServiceKeys" | "reviewServiceKeys" | "slackServiceKeys">>;

// The core's rule 15 steps 1 to 4 over the headers rule 11 names, and no other.
function verifyHeaders(deps: Pick<PipelineDeps, "core"> & { readonly config: ServiceKeyConfig }, request: Signed) {
  const headers = Object.fromEntries(RULE_11_HEADERS.flatMap((name) => (request.headers.has(name) ? [[name, request.headers.get(name) ?? []]] : [])));
  return deps.core.verifyServiceRequest({
    keys: new Map([
      ...deps.config.serviceKeys,
      ...(deps.config.keyreleaseServiceKeys ?? []),
      ...(deps.config.reviewServiceKeys ?? []),
      ...(deps.config.slackServiceKeys ?? []),
    ]),
    now: request.now,
    method: request.method,
    target: request.target,
    headers,
    bodyDigest: request.bodyDigest,
  });
}

/**
 * Rule 15: the signature, key and time through the core, then the nonce, remembered by the insert that refuses a repeat. Only the headers rule
 * 11 names reach the core.
 */
export async function verifyService(
  deps: Pick<PipelineDeps, "core" | "pool"> & { readonly config: ServiceKeyConfig },
  request: Signed,
): Promise<VerifiedService | { readonly code: ServiceRefusal }> {
  const verified = verifyHeaders(deps, request);
  if (!verified.ok) {
    if (!SERVICE_REFUSALS.includes(verified.code)) {
      throw new Error("the core refused a service request with a code rule 15 doesn't give");
    }
    return { code: verified.code as ServiceRefusal };
  }
  if (!(await acceptNonce(deps.pool, "service", "", verified.nonce, verified.time))) {
    return { code: "replayed_request" };
  }
  return { key: verified.key, account: verified.account, intent: verified.intent };
}

/**
 * Rule 10's step 6 as far as it needs no body: an app request's token and session, a service request's rule 15 and account, and a host request's
 * rule 158 steps 1 to 5. Every one of them is checked before a byte of the body is read.
 */
async function earlyActor(
  deps: PipelineDeps,
  caller: RouteCaller,
  request: {
    readonly method: string;
    readonly target: string;
    readonly headers: ReadonlyMap<string, readonly string[]>;
    readonly now: number;
    readonly route: RouteName;
  },
): Promise<Actor | { readonly service: PendingService<Acting> } | { readonly host: PendingHost }> {
  const { headers, now } = request;
  if (caller === "app") {
    return appUser(deps, headers, { now, route: request.route });
  }
  if (caller === "host") {
    const pending = await hostUser(deps, headers, now);
    return "code" in pending ? pending : { host: pending };
  }
  const service = await earlyService(deps, { method: request.method, target: request.target, headers, now }, (verified) => serviceUser(deps, verified));
  return "code" in service ? service : { service };
}

// Rule 10's step 6 once the body is read: a service request's signature over it, or a host request's proof (rule 158's steps 6 and 7).
async function bodyActor(
  deps: PipelineDeps,
  early: Acting | { readonly service: PendingService<Acting> } | { readonly host: PendingHost },
  matched: MatchedRoute,
  signed: Signed,
): Promise<Actor> {
  if ("user" in early) {
    return early;
  }
  return "host" in early ? hostActor(deps, early.host, matched, signed) : early.service.over(signed.bodyDigest);
}

/** A service request whose headers passed what can be checked without its body: who it acts for once the body's own SHA-256 is known. */
interface PendingService<T> {
  over(bodyDigest: Uint8Array): Promise<T | ActorRefusal>;
}

/**
 * Rule 15 before the body is read, then `next`, what follows it. A request that names its body's SHA-256 is checked whole, the nonce included, and
 * its body has only to match; one that names none is judged on steps 1 and 2 with an empty body, and on the rest once the body is read.
 */
async function earlyService<T extends object>(
  deps: PipelineDeps,
  request: Omit<Signed, "bodyDigest">,
  next: (verified: VerifiedService) => Promise<T | ActorRefusal>,
): Promise<ActorRefusal | PendingService<T>> {
  const over = async (bodyDigest: Uint8Array): Promise<T | ActorRefusal> => {
    const verified = await verifyService(deps, { ...request, bodyDigest });
    return "code" in verified ? verified : next(verified);
  };
  if (!request.headers.has(BODY_DIGEST_HEADER)) {
    const verified = verifyHeaders(deps, { ...request, bodyDigest: EMPTY_BODY_DIGEST });
    return !verified.ok && HEADER_REFUSALS.includes(verified.code) ? { code: verified.code as ServiceRefusal } : { over };
  }
  const named = decodeBase64url(single(request.headers, BODY_DIGEST_HEADER) ?? "");
  if (named?.length !== DIGEST_BYTES) {
    return { code: "service_auth_malformed" };
  }
  const actor = await over(named);
  if ("code" in actor) {
    return actor;
  }
  return { over: async (bodyDigest) => (Buffer.compare(named, bodyDigest) === 0 ? actor : { code: "bad_signature" }) };
}

// Rule 10's step 7: the user whose account a verified service request names.
async function serviceUser(deps: PipelineDeps, verified: VerifiedService): Promise<Actor> {
  const user = await userByAccount(deps.pool, verified.account);
  return user === undefined ? { code: "unknown_account" } : { user, identity: null, intent: verified.intent };
}

// Rule 18: a token this backend issued, valid now, whose session is live and the token's user's; a companion session's only to the report route
// (rule 134), which rule 10's step 6 refuses for any other. The request is its registration's last use (rule 138), to the hour.
async function appUser(
  deps: PipelineDeps,
  headers: ReadonlyMap<string, readonly string[]>,
  request: { readonly now: number; readonly route: RouteName },
): Promise<Actor> {
  const { now } = request;
  const [, token] = (single(headers, "authorization") ?? "").match(BEARER) ?? [];
  const claims = token === undefined ? undefined : deps.tokens.check(token, now);
  const sid = claims === undefined ? undefined : decodeBase64url(claims.sid);
  const session = claims === undefined || sid === undefined ? undefined : await sessionById(deps.pool, sid, claims.sub, now);
  if (session === undefined) {
    return { code: "unauthenticated" };
  }
  if (session.grant !== null && request.route !== "post_feedback") {
    return { code: "caller_not_allowed" };
  }
  if (session.device !== null) {
    await deviceSeen(deps.pool, session.user.id, session.device, toHour(now));
  }
  const { id, device, grant, web } = session;
  return { user: session.user, identity: session.identity, intent: null, session: { id, device, grant, web } };
}

/** Rule 86 for an app request to a route that takes a proof: the verified proof and its bytes as sent, or the refusal. */
async function provenRequest(
  deps: PipelineDeps,
  user: User,
  request: Checked,
): Promise<{ readonly proof: VerifiedProof; readonly proofBytes: Uint8Array | undefined } | { readonly answer: Answer }> {
  const need: KeyNeed = request.matched.route.presence ? "presence" : "any";
  const sent = single(request.headers, PROOF_HEADER) ?? "";
  const checked = await checkProof(deps, user, { ...request, proof: sent, need });
  return "answer" in checked ? checked : { proof: checked.proof, proofBytes: decodeBase64url(sent) };
}

interface Proven {
  readonly method: string;
  readonly target: string;
  readonly body: ReadBody;
  readonly proof: string;
  readonly now: number;
  readonly need: KeyNeed;
}

// Rule 86's steps 2 to 5 for a request: its digest (rule 96), from the body's SHA-256 taken as it streamed, then the proof against it.
function checkProof(deps: PipelineDeps, user: User, request: Proven): Promise<{ readonly proof: VerifiedProof } | { readonly answer: Answer }> {
  const digest = deps.core.requestDigest({ method: request.method, target: request.target, bodyDigest: request.body.digest });
  return checkProofOf(deps, user, { proof: decodeBase64url(request.proof) ?? new Uint8Array(), digest, now: request.now, need: request.need });
}

/**
 * Rule 86's steps 2 to 5 for a request's digest. What needs no chain comes first: the proof's form, its time, and whether its nonce was seen.
 * Only then is the chain the backend stores read, as the core holds it, and the proof checked against it, needing a presence key where the
 * route does (rule 85); its nonce is then remembered per user by the one insert that refuses a copy that got there first.
 */
export async function checkProofOf(
  deps: Pick<PipelineDeps, "chains" | "pool" | "core">,
  user: User,
  request: { readonly proof: Uint8Array; readonly digest: Uint8Array; readonly now: number; readonly need?: KeyNeed },
): Promise<{ readonly proof: VerifiedProof } | { readonly answer: Answer }> {
  const { proof, digest, need = "any" } = request;
  const form = deps.core.decodeRequestProof(proof);
  if (!form.ok) {
    return { answer: refusal("proof_refused", form.code) };
  }
  if (Math.abs(form.at - request.now) > PROOF_SKEW_MS) {
    return { answer: refusal("stale_request") };
  }
  if (await seenNonce(deps.pool, "proof", user.id, form.nonce)) {
    return { answer: refusal("replayed_request") };
  }
  // The chain as stored, held by the core between requests; a user with no head has none for any proof to name.
  const verified = await deps.chains.with(deps.pool, user.id, async (held) => {
    if (held === undefined) {
      return { ok: false, code: "chain_broken" } as const;
    }
    return held.ok ? held.chain.verifyRequestProof(proof, digest, need, request.now) : held;
  });
  if (!verified.ok) {
    return { answer: refusal("proof_refused", verified.code) };
  }
  if (!(await acceptNonce(deps.pool, "proof", user.id, verified.nonce, verified.at))) {
    return { answer: refusal("replayed_request") };
  }
  return { proof: verified };
}
