// The Worker's side of a chat's routes (docs/specs/chats/v1.md, rule 37), thin: it refuses what no chat takes, reads a body no further than its limit, and hands
// the rest to the chat's own object, which checks everything again that decides anything. The one line it logs has the route, the status and the code.
import { CHAT_PASS_HEADER, CHAT_PATH_PREFIX, type ChatRefusal, type ChatRefused } from "@sylo/protocol/chat";
import { isWebSocketUpgrade } from "../connect.ts";
import { errorName, logEvent } from "../log.ts";
import { chatsFor } from "../services/choose.ts";
import { type ChatEnv, chatStub } from "./chat-stub.ts";
import { bodyLimit, chatRefusal, chatRouteOf, shownPass } from "./chat-wire.ts";

export interface ChatRouteEnv extends ChatEnv {
  readonly SYLO_ENV?: string;
}

export function isChatRoute(pathname: string): boolean {
  return pathname.startsWith(CHAT_PATH_PREFIX);
}

/** The body's bytes, or nothing when it is longer than `limit`: a declared length past it is refused before a byte is read, and an undeclared one there. */
export async function boundedBody(request: Request, limit: number): Promise<Uint8Array | undefined> {
  if (Number(request.headers.get("content-length") ?? 0) > limit) {
    await request.body?.cancel();
    return undefined;
  }
  const chunks: Uint8Array[] = [];
  let length = 0;
  for await (const chunk of request.body ?? []) {
    length += chunk.byteLength;
    if (length > limit) {
      return undefined;
    }
    chunks.push(chunk);
  }
  const body = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) {
    body.set(chunk, at);
    at += chunk.byteLength;
  }
  return body;
}

export async function chatRoute(request: Request, env: ChatRouteEnv): Promise<Response> {
  const url = new URL(request.url);
  const named = chatRouteOf(request.method, url.pathname);
  const answered = (response: Response, code?: string, error?: string): Response => {
    logEvent("chat.route", {
      route: named?.route ?? "none",
      status: response.status,
      ...(code === undefined ? {} : { code }),
      ...(error === undefined ? {} : { error }),
    });
    return response;
  };
  const refused = (code: ChatRefusal, error?: string): Response => answered(chatRefusal(code), code, error);
  const chats = chatsFor(env);
  if (chats === undefined) {
    return refused("not_available");
  }
  if (request.headers.has("authorization") || request.headers.has("cookie")) {
    return refused("credential_sent");
  }
  if (named === undefined) {
    return refused("not_found");
  }
  // Here and not in the object, so that nobody without a pass wakes one.
  if (shownPass(request) === undefined) {
    return refused("no_pass");
  }
  const body = request.method === "POST" ? await boundedBody(request, bodyLimit(named.route, named.chat)) : undefined;
  if (request.method === "POST" && body === undefined) {
    return refused("too_large");
  }
  try {
    const response = await chatStub(chats, env.SYLO_ENV, named.chat).fetch(handed(request, url, body));
    return answered(response, await codeOf(response));
  } catch (error) {
    // The object restarted under the request, or a fault of ours: the device tries again, and what was stored answers the same.
    return refused("unavailable", errorName(error));
  }
}

/** The code of a refusal the object answered, for the log. */
async function codeOf(response: Response): Promise<string | undefined> {
  return response.status < 400 ? undefined : ((await response.clone().json()) as ChatRefused).error;
}

/** What the object is handed: the path, the query, the pass and the body, and nothing else a device's request says of it. */
function handed(request: Request, url: URL, body: Uint8Array | undefined): Request {
  const headers = new Headers();
  const pass = request.headers.get(CHAT_PASS_HEADER);
  if (pass !== null) {
    headers.set(CHAT_PASS_HEADER, pass);
  }
  if (isWebSocketUpgrade(request)) {
    headers.set("upgrade", "websocket");
  }
  return new Request(`https://chat.invalid${url.pathname}${url.search}`, { method: request.method, headers, ...(body === undefined ? {} : { body }) });
}
