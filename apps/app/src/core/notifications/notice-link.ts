// Where a tap on a notification of a sealed notice goes. The phone's notification opens the app at `<scheme>://notice?k=<kind>&t=<chat>&s=<place>`
// (modules/sylo-notify), or for a card `k=card&t=<chat>&c=<ask>`, or for a chat's alert `k=chat&p=<the sender's account>` (a group's `k=chat&g=<the group's
// id>`, the 22 characters after `g.` that its screens go by), which the router would take for a route that is not there: it is read here first
// (src/app/+native-intent.ts), and the chat is told which message or card to open in memory (features/chat/open-message-store.ts), the way a link to
// a message is.
import { REMOTE_SESSION_KEY } from "@sylo/protocol/client/notice";
import { holdChatTap } from "./chat-tap.ts";

/**
 * What the chat's own store (features/chat/open-message-store.ts) takes: a message of the conversation, by its place in the main chat or a side chat; or
 * a card that waits, by its ask's id (`card`, with no id the oldest ask of the chat), which the chat finds among its rows and marks as "Needs you"
 * does. A card has no place of its own, so its `seq` is 0.
 */
export type MessageTarget = { readonly seq: number; readonly thread?: string; readonly card?: { readonly id?: string } };

export const CHAT_ROUTE = "/chat";
/** The Chats page, which a tap on a chat's alert opens: the page then opens the sender's chat (./chat-tap.ts). */
export const CHATS_ROUTE = "/chats";
/** Where a group's screen is, under its id (features/people-chats/group-address.ts `groupHref`): a group's alert opens it. */
export const GROUPS_ROUTE = "/chats/groups";
export const TASKS_ROUTE = "/things";
export const REMOTE_ROUTE = "/code";

/**
 * The id the edge gives the card of a coding session that waits (`code<time><count>` in base 36, apps/edge/src/remote.ts `#notify`): a session's wait is
 * not a card of the chat (client protocol, rule 845), so a tap on it opens Remote, where the session waits, and not the chat at a card that is not there.
 * A notice that carries the session's key (`r=<key>`, from capability `notice_session`) opens that session; one that does not, or whose key is not a
 * session key (`REMOTE_SESSION_KEY`), opens the list, as far as a tap can be exact.
 */
const CODING_ASK = /^code[0-9a-z]{6,16}$/;

const LINK = /^(?:[a-z][a-z0-9+.-]*:\/\/)?\/?notice\?(.*)$/i;
const ID = /^[A-Za-z0-9_-]{1,64}$/;
/** An account id, base64url of 32 bytes. */
const ACCOUNT = /^[A-Za-z0-9_-]{43}$/;
/** A group's id, base64url of 16 bytes: its chat's name less `g.`, which names nobody. */
const GROUP_REF = /^[A-Za-z0-9_-]{22}$/;

export type NoticeTap =
  | { readonly kind: "message"; readonly target: MessageTarget | undefined }
  | { readonly kind: "card"; readonly target: MessageTarget }
  | { readonly kind: "task" }
  | { readonly kind: "remote"; readonly session?: string }
  | { readonly kind: "chat"; readonly from?: string; readonly group?: string };

/** A coding session's tap: that session when the link names one by a session key, else the list. */
function remoteTap(session: string | null): NoticeTap {
  return session !== null && REMOTE_SESSION_KEY.test(session) ? { kind: "remote", session } : { kind: "remote" };
}

/** A chat's alert: whose chat, where the link names an account, or which group, where it names a group's id; one that names neither opens the Chats page alone. */
function chatTapOf(from: string | null, group: string | null): NoticeTap {
  if (from !== null && ACCOUNT.test(from)) {
    return { kind: "chat", from };
  }
  return group !== null && GROUP_REF.test(group) ? { kind: "chat", group } : { kind: "chat" };
}

/** The tap a link is, or undefined when it is some other link. A place that isn't a number, or a chat id that isn't one, is left out, never guessed. */
export function readNoticeLink(link: string): NoticeTap | undefined {
  const match = link.replace(/#.*$/s, "").match(LINK);
  if (match === null) {
    return undefined;
  }
  const params = new URLSearchParams(match[1]);
  const kind = params.get("k");
  const thread = params.get("t");
  const named = thread !== null && ID.test(thread) ? { thread } : {};
  if (kind === "task") {
    return { kind };
  }
  if (kind === "chat") {
    return chatTapOf(params.get("p"), params.get("g"));
  }
  if (kind === "card") {
    const ask = params.get("c");
    if (ask !== null && CODING_ASK.test(ask)) {
      return remoteTap(params.get("r"));
    }
    return { kind, target: { seq: 0, ...named, card: ask !== null && ID.test(ask) ? { id: ask } : {} } };
  }
  const seq = Number(params.get("s"));
  const placed = Number.isInteger(seq) && seq >= 1;
  return { kind: "message", target: placed ? { seq, ...named } : undefined };
}

/**
 * The route a notification link opens, with the message or card it names handed to the chat first; undefined for a link that isn't one. A card opens
 * the chat it is in (the main chat when the link names none) and is marked there; a finished task opens the person's tasks, and a coding session that waits opens that session in Remote (the list when the notice named none). A chat's alert opens the Chats page, with the
 * sender handed to `openChat` (./chat-tap.ts), which opens their chat; a group's alert opens that group's screen.
 */
export function routeNoticeLink(link: string, open: (target: MessageTarget) => void, openChat: (account: string) => void = holdChatTap): string | undefined {
  const tap = readNoticeLink(link);
  if (tap === undefined) {
    return undefined;
  }
  if (tap.kind === "task") {
    return TASKS_ROUTE;
  }
  if (tap.kind === "chat") {
    if (tap.from !== undefined) {
      openChat(tap.from);
    }
    // a group's id names nobody, so its screen's address carries it, as the screens' own links do
    return tap.group === undefined ? CHATS_ROUTE : `${GROUPS_ROUTE}/${tap.group}`;
  }
  if (tap.kind === "remote") {
    return tap.session === undefined ? REMOTE_ROUTE : `${REMOTE_ROUTE}/${tap.session}`;
  }
  if (tap.target !== undefined) {
    open(tap.target);
  }
  return CHAT_ROUTE;
}
