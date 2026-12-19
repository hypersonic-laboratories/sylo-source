// The edge's `edge_purge` (backend API spec, rule 122; key release spec, rule 52): the backend alone calls it, once it has purged an account,
// with a purge token its session-token key signs, which the edge checks with the backend's public keys as it checks an edge token. The edge
// then wipes the person's Durable Object and the key-release Worker's per-person object of that account, and answers once both did.
import { edgePurgeRoute, purgedAccount } from "@sylo/protocol/api/routes";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { type Deployment, type StartedEnv, tokensIssuedFrom } from "./env.ts";
import { type KeyReleaseEnv, purgeKeyRelease } from "./keyrelease.ts";
import { logEvent } from "./log.ts";
import { checkPurgeToken, syloName } from "./session.ts";

/** What the route needs: the backend's public keys for its tokens, and the deployment the token must be for. */
export interface PurgeEnv extends KeyReleaseEnv, StartedEnv {
  readonly SESSION_TOKEN_KEYS?: string;
}

/** Deletes the storage, alarm and connections of the Sylo `name` names, and drops what it holds in memory. */
export type WipeSylo = (name: string) => Promise<void>;

// A purge token, which holds dots, like a session token.
const BEARER = /^Bearer ([A-Za-z0-9_.-]{1,1024})$/;

function json(status: number, body: Readonly<Record<string, unknown>>): Response {
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

/** Whether a request names `edge_purge`'s path, so the Worker routes it here. */
export function isPurgeRoute(pathname: string): boolean {
  return pathname.startsWith("/v1/purge/");
}

/**
 * `edge_purge`, checked as rule 122 says: the target and an empty body (`invalid_request`), then a purge token for the account the path names
 * (`unauthenticated`). Either object out of reach answers `unavailable`, and the backend asks again; a wipe of nothing answers the same.
 */
export async function purgeRoute(request: Request, env: PurgeEnv, deployment: Deployment | undefined, wipeSylo: WipeSylo): Promise<Response> {
  const url = new URL(request.url);
  if (request.method !== edgePurgeRoute.method) {
    return json(404, { error: "not_found" });
  }
  const account = purgedAccount(`${url.pathname}${url.search}`);
  if (account === undefined || (await request.text()) !== "") {
    return json(400, { error: "invalid_request" });
  }
  const [, token] = (request.headers.get("authorization") ?? "").match(BEARER) ?? [];
  const issuedFrom = tokensIssuedFrom(deployment, env);
  const named =
    token === undefined || deployment === undefined ? undefined : await checkPurgeToken(token, env.SESSION_TOKEN_KEYS, deployment, Date.now(), issuedFrom);
  if (named === undefined || named !== encodeBase64url(account)) {
    logEvent("purge.refused", { code: "unauthenticated" });
    return json(401, { error: "unauthenticated" });
  }
  const [sylo, keyrelease] = await Promise.all([
    wipeSylo(syloName(named, "main")).then(
      () => true,
      () => false,
    ),
    purgeKeyRelease(env, named),
  ]);
  logEvent("purge.wiped", { sylo, keyrelease });
  return sylo && keyrelease ? json(200, {}) : json(503, { error: "unavailable" });
}
