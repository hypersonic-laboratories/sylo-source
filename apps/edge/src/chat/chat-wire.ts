// The routes of a chat's object as the Worker and the object both read them (docs/specs/chats/v1.md, rules 1 and 37), and how a refusal is answered.
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import {
  CHAT_PASS_HEADER,
  CHAT_PATH_PREFIX,
  type ChatRefusal,
  type ChatRefused,
  chatRefusals,
  MAX_CHAT_BODY,
  MAX_CHAT_LOG_BODY,
  MAX_GROUP_BODY,
  MAX_GROUP_LOG_BODY,
} from "@sylo/protocol/chat";

/** What a request asks of a chat; logs name it, and never the chat. */
export type ChatRouteName = "send" | "messages" | "log" | "keys" | "removals" | "notes" | "put_log" | "unopened" | "remove" | "live";

const ROUTES = {
  "POST messages": "send",
  "GET messages": "messages",
  "GET log": "log",
  "GET keys": "keys",
  "GET removals": "removals",
  "GET notes": "notes",
  "POST log": "put_log",
  "POST unopened": "unopened",
  "POST removals": "remove",
  "GET live": "live",
} as const satisfies Readonly<Record<string, ChatRouteName>>;

/** The two forms of a chat's name: a direct chat's, of 32 bytes (rule 1), and from 1.1 a group's, of 16 random bytes (rule 38). */
const DIRECT = /^d\.([A-Za-z0-9_-]{43})$/;
const GROUP = /^g\.([A-Za-z0-9_-]{22})$/;

/** Whether a chat's name is a group's. Only a name `chatRouteOf` took, or one an own object gave, is asked. */
export function isGroupName(chat: string): boolean {
  return chat.startsWith("g.");
}

/** Whether `chat` is a name of one of the two forms, written the one way its bytes are. */
export function isChatName(chat: string): boolean {
  const [, direct] = chat.match(DIRECT) ?? [];
  const [, group] = chat.match(GROUP) ?? [];
  const id = direct ?? group;
  const bytes = id === undefined ? undefined : decodeBase64url(id);
  return bytes !== undefined && bytes.length === (direct === undefined ? 16 : 32) && encodeBase64url(bytes) === id;
}

/** The chat and the route a request names, or nothing for any other path, method or form of name. `notes` is a group's alone. */
export function chatRouteOf(method: string, pathname: string): { readonly chat: string; readonly route: ChatRouteName } | undefined {
  const [chat = "", part = "", ...rest] = pathname.slice(CHAT_PATH_PREFIX.length).split("/");
  const key = `${method} ${part}`;
  const route = pathname.startsWith(CHAT_PATH_PREFIX) && rest.length === 0 && Object.hasOwn(ROUTES, key) ? ROUTES[key as keyof typeof ROUTES] : undefined;
  if (route === undefined || !isChatName(chat) || (route === "notes" && !isGroupName(chat))) {
    return undefined;
  }
  return { chat, route };
}

/** The bytes of the pass a request shows (rule 5), or nothing for none and for one of another form, which no object has to be asked about. */
export function shownPass(request: Request): Uint8Array | undefined {
  return passOf(request.headers.get(CHAT_PASS_HEADER) ?? "");
}

/** The bytes of a pass as its header holds it, or nothing for one of another form. */
export function passOf(text: string): Uint8Array | undefined {
  const pass = decodeBase64url(text);
  return pass?.length === 32 ? pass : undefined;
}

/** The longest body a route takes (rules 9 and 37, and in a group rule 52, whose `/log` body with a run of `more` the object holds to its own limit again). */
export function bodyLimit(route: ChatRouteName, chat: string): number {
  if (isGroupName(chat)) {
    return route === "put_log" ? MAX_GROUP_LOG_BODY : MAX_GROUP_BODY;
  }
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
