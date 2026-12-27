// The edge's `edge_close` (backend API spec, rule 242; the chats spec, rule 51): the backend alone calls it, once a reviewer closed a group, with a close token
// its session-token key signs, which the edge checks with the backend's public keys as it checks a purge token. The group's object then sets its closed mark,
// and the route answers once it is set. Where chats are closed (the chats spec, rule 4) it answers `not_available` before anything else.
import { closedChat, edgeCloseRoute } from "@sylo/protocol/api/routes";
import { type ChatEnv, chatStub } from "./chat/chat-stub.ts";
import type { ChatCloseApi } from "./chat/own-object.ts";
import { boundedBody } from "./chat/routes.ts";
import { type Deployment, type StartedEnv, tokensIssuedFrom } from "./env.ts";
import { errorName, logEvent } from "./log.ts";
import { chatsFor } from "./services/choose.ts";
import { checkCloseToken } from "./session.ts";

/** What the route needs: the chats' objects, the backend's public keys for its tokens, and the deployment the token must be for. */
export interface CloseEnv extends ChatEnv, StartedEnv {
  readonly SESSION_TOKEN_KEYS?: string;
  readonly SYLO_ENV?: string;
}

// A close token, which holds dots, like a session token.
const BEARER = /^Bearer ([A-Za-z0-9_.-]{1,1024})$/;

function json(status: number, body: Readonly<Record<string, unknown>>): Response {
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

/** Whether a request names `edge_close`'s path, so the Worker routes it here. */
export function isCloseRoute(pathname: string): boolean {
  return pathname.startsWith("/v1/close/");
}

/**
 * `edge_close`, checked as rule 242 says, in its order: chats open here (`not_available`), the target a group's name and no body (`invalid_request`), then a close
 * token valid now that names that group (`unauthenticated`). The group's object out of reach answers `unavailable`, and the backend asks again; a group closed
 * already, or with no log, answers `{}` the same.
 */
export async function closeRoute(request: Request, env: CloseEnv, deployment: Deployment | undefined): Promise<Response> {
  const refused = (status: number, code: string, error?: string): Response => {
    logEvent("close.refused", { code, ...(error === undefined ? {} : { error }) });
    return json(status, { error: code });
  };
  const chats = chatsFor(env);
  if (chats === undefined) {
    return refused(403, "not_available");
  }
  if (request.method !== edgeCloseRoute.method) {
    return refused(404, "not_found");
  }
  const url = new URL(request.url);
  const chat = closedChat(`${url.pathname}${url.search}`);
  // The body must be empty: no more than that is read, before the token is.
  if (chat === undefined || (await boundedBody(request, 0)) === undefined) {
    return refused(400, "invalid_request");
  }
  const [, token] = (request.headers.get("authorization") ?? "").match(BEARER) ?? [];
  const issuedFrom = tokensIssuedFrom(deployment, env);
  const named =
    token === undefined || deployment === undefined ? undefined : await checkCloseToken(token, env.SESSION_TOKEN_KEYS, deployment, Date.now(), issuedFrom);
  if (named === undefined || named !== chat) {
    return refused(401, "unauthenticated");
  }
  try {
    const heard = await (chatStub(chats, env.SYLO_ENV, chat) as unknown as ChatCloseApi).closeGroup();
    if (heard.ok) {
      logEvent("close.closed", {});
      return json(200, {});
    }
    return heard.code === "not_available" ? refused(403, "not_available") : refused(503, "unavailable", heard.code);
  } catch (error) {
    return refused(503, "unavailable", errorName(error));
  }
}
