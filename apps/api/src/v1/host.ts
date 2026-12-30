// Host requests and home accounts (docs/specs/backend-api/v1.md, rules 157 to 167). A person whose Sylo lives on their own computer has a
// home head as their newest head: its home device, that computer, signs the requests its Sylo makes here with its background key, as request
// proofs in `Sylo-Host-Proof`, so it never holds the edge's service key. Such a request is bound to the newest head's home device, or, while
// the computer takes the Sylo in before that head is stored, to the device a move statement the person signed names, and then only for reads.
// A home account's Sylo-scope records and blobs live on the computer: the edge's key, which only relays for it now, reads and writes none of
// them here, its sealed backups included, and the apps reach them through the channel to the computer, the vault and the packages aside.

import { type ApiErrorCode, isPackageId, type MatchedRoute, type Route, type RouteCaller } from "@sylo/protocol/api/routes";
import { activationHeaders, hostHeaders, PROOF_HEADER, serviceHeaders } from "@sylo/protocol/api/service";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { type User, userByAccount } from "../auth/users.ts";
import type { HeldChain, VerifiedMove, VerifiedProof } from "../core.ts";
import { acceptNonce, seenNonce } from "../nonces.ts";
import { type Answer, refusal } from "./answers.ts";
import type { Actor, PipelineDeps, Signed } from "./pipeline.ts";

/** How far a host request's `Sylo-Time` may be from now (rule 158, step 2), as a service request's (rule 15, step 4). */
const HOST_SKEW_MS = 60_000;
const DECIMAL = /^(?:0|[1-9][0-9]{0,15})$/;
const BASE64URL = /^[A-Za-z0-9_-]+$/;
/** The most bytes a host request's proof and move statement hold (rule 157). */
const HOST_HEADER_MAX = 2048;
/** The headers a host request doesn't carry (rule 157): a service request's key and intent, rule 82's activation headers, and an app's proof. */
const NOT_CARRIED = [
  serviceHeaders.key,
  serviceHeaders.intent,
  activationHeaders.activation,
  activationHeaders.activationRequest,
  activationHeaders.receipt,
  PROOF_HEADER,
];
/**
 * The routes a host request makes under a move statement, before the head naming its computer is stored (rule 160), and `get_blob`: listing
 * the packages finds the newest backup or the move's package, whose blobs it then reads; listing the kinds and the blobs finds what the
 * backend holds of the Sylo's scopes, which it copies before the commit; and the Unlock Log takes the entries of the move's keys.
 */
const MOVE_ROUTES: ReadonlySet<string> = new Set([
  "get_bundle",
  "list_packages",
  "list_records",
  "get_record",
  "get_changes",
  "list_kinds",
  "list_blobs",
  "get_blob",
  "post_unlock_log",
]);

/**
 * The routes a computer the newest head left makes (rule 158, step 7, from 1.49): the chain, and its packages' blobs alone (`hostRefused`), so it
 * sends the cloud the copy it held (the home spec, rule 67).
 */
const LEFT_ROUTES: ReadonlySet<string> = new Set(["get_bundle", "list_packages", "put_blob", "get_blob", "delete_blob"]);
const LEFT_BLOB_ROUTES: ReadonlySet<string> = new Set(["put_blob", "get_blob", "delete_blob"]);

/** A host request whose rule 158 steps 1 to 5 passed: its user, its proof as sent, and the move statement it carries, both still unverified. */
export interface PendingHost {
  readonly user: User;
  readonly proof: Uint8Array;
  readonly move: Uint8Array | null;
  readonly at: number;
  readonly nonce: Uint8Array;
}

function single(headers: ReadonlyMap<string, readonly string[]>, name: string): string | undefined {
  const values = headers.get(name);
  return values?.length === 1 ? values[0] : undefined;
}

// Base64url text of `min` to `max` bytes, decoded only when it is the one way of writing those bytes.
function bytesOf(text: string | undefined, min: number, max: number): Uint8Array | undefined {
  if (text === undefined || !BASE64URL.test(text) || text.length > Math.ceil((max * 4) / 3)) {
    return undefined;
  }
  const bytes = decodeBase64url(text);
  return bytes !== undefined && bytes.length >= min && bytes.length <= max && encodeBase64url(bytes) === text ? bytes : undefined;
}

/** A host request's headers as rule 157 gives their form, or undefined for one missing, repeated or malformed, or one it doesn't carry. */
function hostHeadersOf(headers: ReadonlyMap<string, readonly string[]>) {
  const time = single(headers, hostHeaders.time);
  const at = time !== undefined && DECIMAL.test(time) ? Number(time) : Number.NaN;
  const account = bytesOf(single(headers, hostHeaders.account), 32, 32);
  const nonce = bytesOf(single(headers, hostHeaders.nonce), 16, 16);
  const proof = bytesOf(single(headers, hostHeaders.proof), 1, HOST_HEADER_MAX);
  const move = headers.has(hostHeaders.move) ? bytesOf(single(headers, hostHeaders.move), 1, HOST_HEADER_MAX) : null;
  if (!Number.isSafeInteger(at) || account === undefined || nonce === undefined || proof === undefined || move === undefined) {
    return undefined;
  }
  return NOT_CARRIED.some((name) => headers.has(name)) ? undefined : { at, account, nonce, proof, move };
}

/**
 * Rule 158's steps 1 to 5, which need no body: the headers' form, the time, the account, the proof's form against the time and nonce, and
 * whether its nonce was seen. The proof itself covers the body's digest, so it is verified once the body is read (`hostActor`).
 */
export async function hostUser(
  deps: Pick<PipelineDeps, "pool" | "core">,
  headers: ReadonlyMap<string, readonly string[]>,
  now: number,
): Promise<PendingHost | { readonly code: ApiErrorCode; readonly detail?: string }> {
  const sent = hostHeadersOf(headers);
  if (sent === undefined) {
    return { code: "service_auth_malformed" };
  }
  const { at, account, nonce, proof, move } = sent;
  if (Math.abs(at - now) > HOST_SKEW_MS) {
    return { code: "stale_request" };
  }
  const user = await userByAccount(deps.pool, account);
  if (user === undefined) {
    return { code: "unknown_account" };
  }
  const form = deps.core.decodeRequestProof(proof);
  if (!form.ok) {
    return { code: "proof_refused", detail: form.code };
  }
  if (form.at !== at || !Buffer.from(form.nonce).equals(nonce)) {
    return { code: "proof_refused", detail: "wrong_request" };
  }
  if (await seenNonce(deps.pool, "proof", user.id, nonce)) {
    return { code: "replayed_request" };
  }
  return { user, proof, move, at, nonce };
}

type Bound =
  | { readonly proof: VerifiedProof; readonly move: VerifiedMove | null; readonly left?: true }
  | { readonly code: ApiErrorCode; readonly detail?: string };

/**
 * Rule 158's steps 6 and 7, and rule 160: the proof against the chain the backend stores and the request's digest, by a background key; then
 * the device that made it the newest head's home device, or the device a move statement it carries takes the Sylo to while no home head is
 * stored, and then only to the routes a move reads. The nonce is remembered by the insert that refuses a copy that got here first.
 */
export async function hostActor(
  deps: Pick<PipelineDeps, "pool" | "core" | "chains">,
  pending: PendingHost,
  matched: MatchedRoute,
  request: Signed,
): Promise<Actor> {
  const digest = deps.core.requestDigest({ method: request.method, target: request.target, bodyDigest: request.bodyDigest });
  const bound = await deps.chains.with(deps.pool, pending.user.id, async (held): Promise<Bound> => {
    if (held === undefined || !held.ok) {
      return { code: "proof_refused", detail: held === undefined ? "chain_broken" : held.code };
    }
    const proof = held.chain.verifyRequestProof(pending.proof, digest, "any", request.now);
    if (!proof.ok) {
      return { code: "proof_refused", detail: proof.code };
    }
    return proof.role === "background" ? bindDevice(held.chain, proof, pending.move, request.now) : { code: "proof_refused", detail: "wrong_key_role" };
  });
  if ("code" in bound) {
    return bound;
  }
  if (!(await acceptNonce(deps.pool, "proof", pending.user.id, pending.nonce, pending.at))) {
    return { code: "replayed_request" };
  }
  if ((bound.move !== null && !movedRoute(matched)) || (bound.left === true && !LEFT_ROUTES.has(matched.route.name))) {
    return { code: "caller_not_allowed" };
  }
  return { user: pending.user, identity: null, intent: null, host: bound };
}

// Rule 158's step 7, then rule 160: the newest head's home device, a computer the newest head left (from 1.49), or the device a move statement
// takes the Sylo to while no home head is stored.
function bindDevice(chain: HeldChain, proof: VerifiedProof, sent: Uint8Array | null, now: number): Bound {
  const home = chain.home();
  if (home !== null && Buffer.from(home).equals(proof.device)) {
    return { proof, move: null };
  }
  if (sent === null) {
    const left = chain.leftHome();
    return left !== null && Buffer.from(left).equals(proof.device) ? { proof, move: null, left: true } : { code: "not_the_home" };
  }
  const move = chain.verifyHomeMove(sent, now);
  if (!move.ok) {
    return { code: "not_the_home", detail: move.code };
  }
  return move.to !== "cloud" && Buffer.from(move.to).equals(proof.device) ? { proof, move } : { code: "not_the_home" };
}

// Rule 160: what a computer reads before its head is stored, the package it takes the Sylo in from and the scopes' records and blobs among it
// (a blob of `vault` is refused by `get_blob` itself, which reads the blob's scope).
function movedRoute(matched: MatchedRoute): boolean {
  return MOVE_ROUTES.has(matched.route.name);
}

/** Whether the user's newest head is a home head: their account is a home account (rule 161), its Sylo on their computer. */
export async function isHomeAccount(deps: Pick<PipelineDeps, "pool" | "chains">, user: User): Promise<boolean> {
  if (user.account === null) {
    return false;
  }
  return deps.chains.with(deps.pool, user.id, async (held) => held?.ok === true && held.chain.home() !== null);
}

/** What `homeRefusal` judges a request by, once rule 10's step 11 passed. */
export interface HomeCheck {
  readonly route: Route;
  readonly caller: RouteCaller;
  /** A host request of a computer the newest head left (rule 158, step 7): its packages' blobs alone. */
  readonly left?: boolean;
  readonly user: User;
  readonly params: Readonly<Record<string, string | number>>;
  readonly body: unknown;
}

const PACKAGE_READS: ReadonlySet<string> = new Set(["get_blob", "delete_blob"]);
/**
 * The routes an app makes for a home account's Sylo scopes, refused for it (rule 161, step 2), and `put_deposit` (rule 163). Its change
 * feed is answered, with the vault's changes alone (step 4, `getChanges`).
 */
const APP_REFUSED: ReadonlySet<string> = new Set([
  "post_changeset",
  "get_record",
  "list_records",
  "put_blob",
  "get_blob",
  "rewrap_blob",
  "delete_blob",
  "put_deposit",
]);

interface Change {
  readonly op: string;
  readonly scope: string;
}

// A package's blobs: its parts, manifest and file list, and the account's files (rule 162).
function isPackage(params: Readonly<Record<string, string | number>>): boolean {
  return typeof params.id === "string" && isPackageId(params.id);
}

/**
 * The alerts a home account's relay asks for (rule 161, step 1): `people`, for another person's item it stored (rule 111), and `chat`, a
 * chat's sealed alert a bell brought it, as the relay serves the person's chats whole (rule 238; the home spec, rule 12).
 */
const RELAY_ALERTS: ReadonlySet<string> = new Set(["people", "chat"]);

// Rule 161's step 1: the edge's key, which a home account's relay holds, on every route that takes an intent, a package's read and delete
// among them (from 1.29), and on `post_intent` and `post_notify`, but for the alerts that another person sent something, an item or a
// message in a chat, which the relay asks for. An edge that kept a scope secret from before the move reads no later backup here and deletes
// none: only the home makes and keeps them, and the cloud reads them once a head has dropped the home.
function serviceRefused(check: HomeCheck): boolean {
  const { route, body } = check;
  if (route.name === "post_notify") {
    return !RELAY_ALERTS.has((body as { readonly kind: string }).kind);
  }
  return route.intent === "needed" || route.name === "post_intent";
}

// Rule 161's step 2 and rule 163: an app's reach into the Sylo's scopes, but a changeset all in `vault`, the vault's own records, and a
// package's read and delete; and a deposit, which no home's routine needs.
function appRefused(check: HomeCheck): boolean {
  const { route, params, body } = check;
  if (!APP_REFUSED.has(route.name)) {
    return false;
  }
  if (route.name === "post_changeset") {
    return !(body as { readonly changes: readonly Change[] }).changes.every((change) => change.scope === "vault");
  }
  if (route.name === "get_record" || route.name === "list_records") {
    return params.scope !== "vault";
  }
  return !(PACKAGE_READS.has(route.name) && isPackage(params));
}

// Rules 159 and 166: a host writes the account's packages and deletes the scopes' records and blobs left from the cloud, and nothing else of
// them; a put, a re-wrap or a change in `vault` in a changeset, and an upload that isn't a package's, are a home's to keep at home. Rule 238: a
// chat's alert is the edge's alone to ask for, so a computer can't put one of its making on the person's phones.
function hostRefused(check: HomeCheck): boolean {
  const { route, params, body } = check;
  if (route.name === "post_changeset") {
    return (body as { readonly changes: readonly Change[] }).changes.some((change) => change.op !== "delete" || change.scope === "vault");
  }
  if (route.name === "post_notify") {
    return (body as { readonly kind: string }).kind === "chat";
  }
  return route.name === "put_blob" && !isPackage(params);
}

/**
 * Rules 161, 163 and 166, after rule 10's step 11 and before the route's own checks: `home_account` for what a home account's Sylo doesn't
 * use at the backend. A host request is judged by what it asks alone, since only the home, or a computer taking the Sylo in, makes one; the
 * edge's and an app's by whether the newest head is a home head, which is read only for a route these rules can refuse.
 */
export async function homeRefusal(deps: Pick<PipelineDeps, "pool" | "chains">, check: HomeCheck): Promise<Answer | undefined> {
  if (check.caller === "host") {
    if (check.left === true && LEFT_BLOB_ROUTES.has(check.route.name) && !isPackage(check.params)) {
      return refusal("caller_not_allowed");
    }
    return hostRefused(check) ? refusal("home_account") : undefined;
  }
  const judged = check.caller === "service" ? serviceRefused(check) : check.caller === "app" && appRefused(check);
  return judged && (await isHomeAccount(deps, check.user)) ? refusal("home_account") : undefined;
}
