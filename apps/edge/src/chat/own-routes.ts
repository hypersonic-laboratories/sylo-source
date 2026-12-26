// The Worker's side of the routes a device asks its person's own object about their chats (docs/specs/chats/v1.md, rules 6 and 37), thin: it refuses what no object
// has to be asked about, and hands the rest to that object, which checks the proof. The one line it logs has the route, the status and the code.
import { CHATS_PROOF_HEADER, MAX_CHATS_BODY, type OwnChatRefusal, type OwnChatRefused } from "@sylo/protocol/chat";
import { isWebSocketUpgrade } from "../connect.ts";
import { errorName, logEvent } from "../log.ts";
import { chatsFor } from "../services/choose.ts";
import type { Sylo } from "../sylo.ts";
import type { ChatEnv } from "./chat-stub.ts";
import { ownChatRefusal, ownChatRouteOf, shownProof } from "./own-wire.ts";
import { boundedBody } from "./routes.ts";

export interface OwnChatRouteEnv extends ChatEnv {
  readonly SYLO_ENV?: string;
}

export interface OwnChatRouteHost {
  /** The person's own object. */
  own(account: string): Pick<DurableObjectStub<Sylo>, "fetch">;
  /** Whether the request's source is past the edge's limit for requests with no session. */
  pastLimit(request: Request): Promise<boolean>;
  /** When such a source tries again. */
  readonly retryMs: number;
}

export async function ownChatRoute(request: Request, env: OwnChatRouteEnv, host: OwnChatRouteHost): Promise<Response> {
  const url = new URL(request.url);
  const named = ownChatRouteOf(request.method, url.pathname);
  const answered = (response: Response, code?: string, error?: string): Response => {
    logEvent("chats.route", {
      route: named?.route ?? "none",
      status: response.status,
      ...(code === undefined ? {} : { code }),
      ...(error === undefined ? {} : { error }),
    });
    return response;
  };
  const refused = (code: OwnChatRefusal, waitMs?: number, error?: string): Response => answered(ownChatRefusal(code, undefined, waitMs), code, error);
  if (chatsFor(env) === undefined) {
    return refused("not_available");
  }
  if (request.headers.has("authorization") || request.headers.has("cookie")) {
    return refused("credential_sent");
  }
  if (named === undefined) {
    return refused("not_found");
  }
  if (await host.pastLimit(request)) {
    return refused("rate_limited", host.retryMs);
  }
  // Here and not in the object, so that nobody without a proof wakes one.
  if (shownProof(request) === undefined) {
    return refused("unauthenticated");
  }
  const body = request.method === "POST" ? await boundedBody(request, MAX_CHATS_BODY) : undefined;
  if (request.method === "POST" && body === undefined) {
    return refused("too_large");
  }
  try {
    const response = await host.own(named.account).fetch(handed(request, url, body));
    return answered(response, response.status < 400 ? undefined : ((await response.clone().json()) as OwnChatRefused).error);
  } catch (error) {
    // The object restarted under the request, or a fault of ours: the device tries again with a new proof.
    return refused("unavailable", undefined, errorName(error));
  }
}

/** What the object is handed: the path with its query, the proof and the body, and nothing else a device's request says of it. */
function handed(request: Request, url: URL, body: Uint8Array | undefined): Request {
  const headers = new Headers({ [CHATS_PROOF_HEADER]: request.headers.get(CHATS_PROOF_HEADER) ?? "" });
  if (isWebSocketUpgrade(request)) {
    headers.set("upgrade", "websocket");
  }
  return new Request(`https://sylo.invalid${url.pathname}${url.search}`, { method: request.method, headers, ...(body === undefined ? {} : { body }) });
}
