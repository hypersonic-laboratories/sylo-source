// The routes of a chat's object as the Worker and the object both read them (docs/specs/chats/v1.md, rules 1 and 37), and how a refusal is answered.
import { decodeBase64url } from "@sylo/protocol/base64url";
import { CHAT_PASS_HEADER, CHAT_PATH_PREFIX, type ChatRefusal, type ChatRefused, chatRefusals, MAX_CHAT_BODY, MAX_CHAT_LOG_BODY } from "@sylo/protocol/chat";

/** What a request asks of a chat; logs name it, and never the chat. */
export type ChatRouteName = "send" | "messages" | "log" | "keys" | "removals" | "put_log" | "unopened" | "remove" | "live";

const ROUTES = {
  "POST messages": "send",
  "GET messages": "messages",
  "GET log": "log",
  "GET keys": "keys",
  "GET removals": "removals",
  "POST log": "put_log",
  "POST unopened": "unopened",
  "POST removals": "remove",
  "GET live": "live",
} as const satisfies Readonly<Record<string, ChatRouteName>>;

/** The one form of a chat's name this version serves: a direct chat's (rule 1). */
const DIRECT = /^d\.([A-Za-z0-9_-]{43})$/;

/** The chat and the route a request names, or nothing for any other path, method or form of name. */
export function chatRouteOf(method: string, pathname: string): { readonly chat: string; readonly route: ChatRouteName } | undefined {
  const [chat = "", part = "", ...rest] = pathname.slice(CHAT_PATH_PREFIX.length).split("/");
  const key = `${method} ${part}`;
  const route = pathname.startsWith(CHAT_PATH_PREFIX) && rest.length === 0 && Object.hasOwn(ROUTES, key) ? ROUTES[key as keyof typeof ROUTES] : undefined;
  const [, id] = chat.match(DIRECT) ?? [];
  return route === undefined || id === undefined || decodeBase64url(id)?.length !== 32 ? undefined : { chat, route };
}

/** The bytes of the pass a request shows (rule 5), or nothing for none and for one of another form, which no object has to be asked about. */
export function shownPass(request: Request): Uint8Array | undefined {
  const pass = decodeBase64url(request.headers.get(CHAT_PASS_HEADER) ?? "");
  return pass?.length === 32 ? pass : undefined;
}

/** The longest body a route takes (rules 9 and 37). */
export function bodyLimit(route: ChatRouteName): number {
  return route === "put_log" ? MAX_CHAT_LOG_BODY : MAX_CHAT_BODY;
}

export function chatAnswer(status: number, body: object, headers: Readonly<Record<string, string>> = {}): Response {
  return Response.json(body, { status, headers: { "cache-control": "no-store", ...headers } });
}

/** A refusal: its code, what is said beside it, and for one that ends by itself, in how many seconds. */
export function chatRefusal(code: ChatRefusal, says: Omit<ChatRefused, "error"> = {}, waitMs?: number): Response {
  const headers = waitMs === undefined ? {} : { "retry-after": String(Math.max(1, Math.ceil(waitMs / 1000))) };
  return chatAnswer(chatRefusals[code], { error: code, ...says } satisfies ChatRefused, headers);
}
