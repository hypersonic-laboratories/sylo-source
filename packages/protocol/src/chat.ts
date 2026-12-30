// What a device and a chat's object say to each other (docs/specs/chats/v1.md, rules 5 to 13, 24, 33 and 37, and for a group from 1.1 rules 38 to 53): the
// paths, the bounds, each body, each answer and each frame of the socket. The object's side is apps/edge/src/chat. Bytes are base64url, an account id included. Nothing here is a key or a word anyone wrote:
// envelopes, alerts and the boxes in a key set are sealed before they get this far.
import * as z from "zod";
import { decodeBase64url } from "./base64url.ts";

/** The routes a device asks with a pass begin with this, then the chat's name. */
export const CHAT_PATH_PREFIX = "/chat/";
/** The header a pass goes in, as a lowercase name: base64url of its 32 bytes, never in an address (rule 5). */
export const CHAT_PASS_HEADER = "sylo-pass";
/** How long a pass is good for (rule 5). */
export const CHAT_PASS_MS = 600_000;
/** The longest body of a request, but for one with card entries alone (rules 9 and 37). */
export const MAX_CHAT_BODY = 98_304;
/** The longest body that holds one card entry, or one run of them (rule 37). */
export const MAX_CHAT_LOG_BODY = 2_101_248;
export const MAX_CHAT_ENVELOPE = 20_480;
/** An alert has this size and no other (the crypto objects spec, rule 382). */
export const CHAT_ALERT_BYTES = 2304;
export const MAX_CHAT_KEY_SET = 16_384;
export const MAX_CHAT_ENTRY = 8192;
export const MAX_CHAT_REMOVAL = 1024;
/** The most card entries of one run, and the most a message carries (rules 9 and 13). */
export const MAX_CHAT_RUN = 192;
export const MAX_ENTRIES_WITH_MESSAGE = 4;
/** A group's bounds (rule 52): a send or a `/log` body, one key set, and a `/log` body that holds a run of `more`, rule 37's limit and a group's beside it. */
export const MAX_GROUP_BODY = 262_144;
export const MAX_GROUP_KEY_SET = 196_608;
export const MAX_GROUP_LOG_BODY = MAX_CHAT_LOG_BODY + MAX_GROUP_BODY;
/** The most accounts a group's message mentions (the crypto objects spec, rule 388), and the most people in a group (rule 52). */
export const MAX_MENTIONS = 19;
export const MAX_GROUP_PEOPLE = 20;
/** A page of messages, or of key sets, holds at most this many and at most this many bytes of what is sealed; a page of removals at most this many (rule 12). */
export const CHAT_PAGE = 100;
export const CHAT_PAGE_BYTES = 1_048_576;

const MAX_U32 = 0xffff_ffff;
const encodedLength = (count: number): number => Math.ceil((count * 4) / 3);

/** Base64url text of `min` to `max` bytes, decoded to the bytes. */
function bytes(min: number, max: number) {
  return z
    .string()
    .min(encodedLength(min))
    .max(encodedLength(max))
    .transform((text, context) => {
      const data = decodeBase64url(text);
      if (data === undefined || data.length < min || data.length > max) {
        context.addIssue({ code: "custom", message: `not base64url of ${min} to ${max} bytes` });
        return z.NEVER;
      }
      return data;
    });
}

const cardNumber = z.strictObject({ rotations: z.int().min(0).max(MAX_U32), n: z.int().min(1).max(MAX_U32) });
const entries = (most: number) => z.array(bytes(1, MAX_CHAT_ENTRY)).min(1).max(most);

/**
 * `POST /chat/{name}/messages` (rule 9): the sealed message, the plain facts the object keeps beside it, the alert for the other person, and what goes in
 * before it. `log` is the number of the newest log entry the message names, and never one the log hasn't got.
 */
export const chatSendSchema = z.strictObject({
  id: bytes(16, 16),
  card: cardNumber,
  count: z.int().min(1),
  epoch: z.int().min(1).max(MAX_U32),
  log: z.int().min(1).max(MAX_U32),
  envelope: bytes(1, MAX_CHAT_ENVELOPE),
  alert: bytes(CHAT_ALERT_BYTES, CHAT_ALERT_BYTES),
  set: bytes(1, MAX_CHAT_KEY_SET).optional(),
  entries: entries(MAX_ENTRIES_WITH_MESSAGE).optional(),
});
export type ChatSend = z.infer<typeof chatSendSchema>;
/** `POST /chat/{name}/log` (rule 13): one card entry, or one whole run of `more`. */
export const chatEntriesSchema = z.strictObject({ entries: entries(MAX_CHAT_RUN) });
/** `POST /chat/{name}/unopened` (rule 11): the epoch of the key set that didn't open for this person. */
export const chatUnopenedSchema = z.strictObject({ epoch: z.int().min(1).max(MAX_U32) });

const account = bytes(32, 32);

/**
 * `POST /chat/{name}/messages` in a group (rules 9 and 50): rule 9's members, with `mentions`, the accounts the message names in its signed `mentions`, and the
 * alert as its sender made it: the body once, and a part for each receiver, each account in its set's `to` but the sender's. The object makes each receiver's
 * alert of their part and the body. A key set is a group's, of up to `MAX_GROUP_KEY_SET` bytes.
 */
export const chatGroupSendSchema = z.strictObject({
  id: bytes(16, 16),
  card: cardNumber,
  count: z.int().min(1),
  epoch: z.int().min(1).max(MAX_U32),
  log: z.int().min(1).max(MAX_U32),
  envelope: bytes(1, MAX_CHAT_ENVELOPE),
  alert: z.strictObject({
    body: bytes(1, CHAT_ALERT_BYTES),
    parts: z.array(z.strictObject({ account, part: bytes(1, CHAT_ALERT_BYTES) })).max(MAX_GROUP_PEOPLE - 1),
  }),
  mentions: z.array(account).min(1).max(MAX_MENTIONS).optional(),
  set: bytes(1, MAX_GROUP_KEY_SET).optional(),
  entries: entries(MAX_ENTRIES_WITH_MESSAGE).optional(),
});
export type ChatGroupSend = z.infer<typeof chatGroupSendSchema>;
/**
 * `POST /chat/{name}/log` in a group (rule 39): one entry, one run of `more`, or one of the bodies rule 39 lists whole, with the key set that a `make`, a `remove`
 * of a member and a `rename` bring.
 */
export const chatGroupEntriesSchema = z.strictObject({ entries: entries(MAX_CHAT_RUN + 2), set: bytes(1, MAX_GROUP_KEY_SET).optional() });
/**
 * `POST /chat/{name}/unopened` in a group (rule 45): `epoch` is an epoch whose secret this device lacks; with `set`, `true`, it is a key set that didn't open, as
 * in a direct chat.
 */
export const chatGroupUnopenedSchema = z.strictObject({ epoch: z.int().min(1).max(MAX_U32), set: z.literal(true).optional() });
/** `POST /chat/{name}/removals` (rule 24): the signed removal. */
export const chatRemovalSchema = z.strictObject({ removal: bytes(1, MAX_CHAT_REMOVAL) });

/** Each code a request to a chat's object may be refused with, and its status (the spec's Errors). */
export const chatRefusals = {
  not_available: 403,
  not_found: 404,
  credential_sent: 400,
  invalid_request: 400,
  too_large: 413,
  no_pass: 401,
  read_only: 403,
  gone: 409,
  closed: 409,
  card_needed: 409,
  paused: 409,
  waiting: 409,
  unavailable: 503,
  old_card: 409,
  old_set: 409,
  out_of_step: 409,
  not_due: 409,
  bad_set: 400,
  log_moved: 409,
  behind: 409,
  bad_entry: 400,
  bad_removal: 400,
  not_member: 403,
  too_many_groups: 409,
  slow_down: 429,
  day_full: 409,
  chat_full: 409,
} as const;
export type ChatRefusal = keyof typeof chatRefusals;

/**
 * A refusal's body. `detail` says why for `bad_entry`, `bad_set` and `bad_removal`: the core's code, or the object's own `wrong_line`, `wrong_cut`,
 * `unknown_message`, and in a group `wrong_time`, `old_set`, `card_void` and `wrong_members`. The others say where the chat is, so the device can catch up:
 * `out_of_step` the sender's newest `count` and the `hash` of that message, `log_moved` the newest entry's `n` and `id`, `behind` the newest message's `seq` and
 * `run`, and `wrong_time` the object's clock as `at` (rule 39).
 */
export interface ChatRefused {
  readonly error: ChatRefusal;
  readonly detail?: string;
  readonly at?: number;
  readonly count?: number;
  readonly hash?: string;
  readonly n?: number;
  readonly id?: string;
  readonly seq?: number;
  readonly run?: string;
}

/** Why the chat takes no message now, as the person who reads it is told (rule 17), or null when it takes them. */
export type ChatState = "card_needed" | "paused" | "waiting" | null;

/** What a message that was taken is answered with (rule 10), and what the same `id` is answered with again. */
export interface ChatTaken {
  readonly seq: number;
  /** The object's clock. */
  readonly at: number;
  /** The running hash after it. */
  readonly run: string;
}

/**
 * A message's row as a device reads it (rule 12). It has `envelope`, or `removal` once its sender took it back; neither, when its sender's account is gone.
 * `hash` is the SHA-256 of the envelope, which stays.
 */
export interface ChatRow extends ChatTaken {
  readonly id: string;
  readonly from: string;
  readonly card: { readonly rotations: number; readonly n: number };
  readonly count: number;
  readonly epoch: number;
  readonly log: number;
  readonly size: number;
  readonly hash: string;
  readonly envelope?: string;
  readonly removal?: string;
}

/** Where the chat stands: the newest of each thing, and what the person who asks is told of it. */
export interface ChatNow {
  readonly newest: { readonly seq: number; readonly run: string };
  readonly log: { readonly n: number; readonly id: string };
  /** The newest key set's epoch, 0 with none. */
  readonly epoch: number;
  /**
   * The newest removal's number and the id of the message it took away; 0 and no id with none. A device whose own number is lower asks for those between. A
   * lower number than its own, or its own with another id, says that they aren't the ones it knew, and it begins from 0 (rule 24).
   */
  readonly removals: { readonly n: number; readonly id?: string };
  readonly state: ChatState;
  /** The other person's account is gone (rule 26). Never in a group, where `marks` say who is. */
  readonly gone: boolean;
  readonly closed: boolean;
  /** In a group, the gone marks (rule 46): each account, and the epoch from whose next one on the mark counts. */
  readonly marks?: readonly ChatGoneMark[];
  /** The object's clock as it answered (rule 10): a device signs a member entry's `at` by it (rule 39). */
  readonly at: number;
}

/** A gone mark in a group (rule 46): the account, and the epoch that was newest when the mark was set. */
export interface ChatGoneMark {
  readonly account: string;
  readonly epoch: number;
}

/** `GET /chat/{name}/notes` in a group (rule 44): each line note the object holds, its account and its statements, whole, from the one after the last its entries carry. */
export interface ChatNotesPage {
  readonly notes: readonly { readonly account: string; readonly statements: readonly string[] }[];
}

/** `GET /chat/{name}/messages?before=|after=&limit=`: rows in the order of `seq`, the newest ones when neither is given. */
export interface ChatPage {
  readonly messages: readonly ChatRow[];
  readonly now: ChatNow;
}

/** `GET /chat/{name}/log?after=`: the entries from the number after it, in order. It never ends inside a run; `newest` says whether there are more. */
export interface ChatLogPage {
  readonly entries: readonly string[];
  readonly newest: { readonly n: number; readonly id: string };
  /** The object's clock as it answered (rule 10): an invited person's first member entry, their join, is signed by it (rule 39). */
  readonly at: number;
}

/** A key set as it is kept. `unopened`: the person who didn't make it said it didn't open, so the next message brings a new one (rule 11). */
export interface ChatSetRow {
  readonly epoch: number;
  readonly set: string;
  readonly unopened: boolean;
}

/** `GET /chat/{name}/keys?before=|after=&limit=`: sets in the order of their epochs, the newest ones when neither is given. */
export interface ChatKeysPage {
  readonly sets: readonly ChatSetRow[];
}

/** A removal the object took (rule 24): its own number, from 1 in the order they were taken, and the message it takes away. */
export interface ChatRemoved {
  readonly n: number;
  readonly seq: number;
  readonly id: string;
  readonly removal: string;
}

/** `GET /chat/{name}/removals?after=`: the removals after the number, in the order of theirs. `now` of a page or of the socket says the newest one. */
export interface ChatRemovalsPage {
  readonly removals: readonly ChatRemoved[];
}

/** What the chat's socket sends, each as one JSON text (rule 12). A device skips a `type` it doesn't know. It sends nothing itself but `ping`. */
export type ChatFrame =
  | ({ readonly type: "now" } & ChatNow)
  | ({ readonly type: "message" } & ChatRow)
  | { readonly type: "entries"; readonly n: number; readonly entries: readonly string[] }
  | ({ readonly type: "set" } & ChatSetRow)
  | { readonly type: "unopened"; readonly epoch: number }
  | ({ readonly type: "removal" } & ChatRemoved)
  | { readonly type: "state"; readonly state: ChatState }
  | ({ readonly type: "gone" } & Partial<ChatGoneMark>)
  | { readonly type: "note"; readonly account: string }
  | { readonly type: "closed" };

/** What a device may send on the socket to keep it open, and what it hears back. The object sleeps through both. */
export const CHAT_PING = "ping";
export const CHAT_PONG = "pong";

/**
 * Why the object ended a socket, as its close code: the pass it was opened under ended, the same device opened a newer one (which goes on, so this one isn't opened
 * again), or the device sent something.
 */
export const chatCloseCodes = { passEnded: 4001, replaced: 4002, notTaken: 1008 } as const;

// What a device asks its person's own object for (rules 6, 25, 29, 30 and 37, and for a group from 1.1 rules 50 and 53), each by a request proof and with no pass.

/** The routes a device asks its person's own object begin with this, then the account. */
export const OWN_CHATS_PATH_PREFIX = "/chats/";
/** The header a request proof goes in, as a lowercase name: base64url of the signed proof, over the method, the path with its query, and the body. */
export const CHATS_PROOF_HEADER = "sylo-proof";
/** The longest body of these routes. */
export const MAX_CHATS_BODY = 1024;

// The desktop app's window (rules 37 and 54, from 1.4): a web view sets no header on a socket, and its page is of another origin than the edge's.

/**
 * The window's two origins, a Mac's and Linux's and then Windows': with, from 1.7, the app's origin of the deployment (rule 55; the edge's `appOrigin`), the
 * only pages of another origin the chats' routes answer, and the only ones whose socket's offer of a pass or proof is taken. Every Tauri app's window has one
 * of them, so the origin proves nothing about who asks.
 */
export const WINDOW_ORIGINS: readonly string[] = Object.freeze(["tauri://localhost", "https://tauri.localhost"]);
/** The subprotocol a chat's socket and the list's are offered by, which the edge answers with whenever an upgrade offers it. */
export const CHAT_SUBPROTOCOL = "sylo.chat";
/** Beside `CHAT_SUBPROTOCOL`, the window's offer in place of the header: this, then the pass in base64url, to a chat's socket. */
export const CHAT_PASS_OFFER = "sylo.pass.";
/** And this, then the request proof in base64url, to the list's socket. */
export const CHATS_PROOF_OFFER = "sylo.proof.";
/** The longest offer taken, the whole of `Sec-WebSocket-Protocol`, as the client protocol's is; a request proof fits in it. */
export const MAX_CHAT_OFFER = 4096;
/** How many rows a page of the list holds at most (rule 29). */
export const CHATS_PAGE = 200;
/**
 * The query a device that knows groups adds to the list and to its socket, `kinds=group` (rule 53): without it no group's row is given, so an older build never
 * meets one.
 */
export const CHATS_KINDS_QUERY = "kinds";
export const CHATS_GROUP_KIND = "group";
/** The most groups a person is in, members of or made, counted by their own object; an open invite doesn't count (rule 52). */
export const MAX_GROUPS = 50;

/** A direct chat's name (rule 1), and from 1.1 a group's (rule 38). */
const chatName = z.string().regex(/^d\.[A-Za-z0-9_-]{43}$/);
const groupName = z.string().regex(/^g\.[A-Za-z0-9_-]{22}$/);
const anyChatName = z.union([chatName, groupName]);

/**
 * `POST /chats/{account}/pass` (rules 6 and 53): the other person's account for a direct chat; or a group's name as `chat`, with `make`, `true`, for a name the
 * person's list hasn't got, never both.
 */
export const chatPassAskSchema = z.union([z.strictObject({ with: bytes(32, 32) }), z.strictObject({ chat: groupName, make: z.literal(true).optional() })]);
export type ChatPassAsk = z.infer<typeof chatPassAskSchema>;

/** A group's alerts, the person's own (rule 50): every message, those that mention them, or none. `all` is the start. */
export const chatAlerts = ["all", "mentions", "off"] as const;
export type ChatAlerts = (typeof chatAlerts)[number];

/**
 * `POST /chats/{account}/set` (rule 37): one change of one row. A read mark is the `seq` the person read up to, with the newest `count` of the other person's at or
 * before it, 0 for none: their messages carry it, and the own object can't know it for a `seq` between two bells. In a group the `count` says nothing, and is 0.
 * `muted` is a direct chat's, and `alerts` a group's (rule 50).
 */
export const chatSetAskSchema = z.union([
  z.strictObject({ chat: anyChatName, read: z.int().min(0), count: z.int().min(0) }),
  z.strictObject({ chat: chatName, muted: z.boolean() }),
  z.strictObject({ chat: anyChatName, hidden: z.boolean() }),
  z.strictObject({ chat: groupName, alerts: z.enum(chatAlerts) }),
]);
export type ChatSetAsk = z.infer<typeof chatSetAskSchema>;

/**
 * `POST /chats/{account}/set` from 1.6 (rules 25 and 37): `fresh`, `true`, alone and for no chat, from a full device once the backend took a block, an unblock or a
 * removal. It names nobody: the own object only asks the backend for its answer again, at most once in 10000 ms. Answered `{}`.
 */
export const chatFreshAskSchema = z.strictObject({ fresh: z.literal(true) });
export type ChatFreshAsk = z.infer<typeof chatFreshAskSchema>;

/** Each code a request to the person's own object may be refused with, and its status (the spec's Errors). */
export const ownChatRefusals = {
  not_available: 403,
  not_found: 404,
  credential_sent: 400,
  invalid_request: 400,
  too_large: 413,
  unauthenticated: 401,
  full_device_required: 403,
  no_contact: 403,
  too_many_chats: 409,
  too_many_groups: 409,
  rate_limited: 429,
  unavailable: 503,
} as const;
export type OwnChatRefusal = keyof typeof ownChatRefusals;

/** `detail` says why a proof didn't pass: the core's code, or `stale_request` for a time too far off and `replayed_request` for a proof used before. */
export interface OwnChatRefused {
  readonly error: OwnChatRefusal;
  readonly detail?: string;
}

/** A pass, as the device gets it (rule 6): `pass` goes in `CHAT_PASS_HEADER` and nowhere else. */
export interface ChatPassGiven {
  readonly chat: string;
  readonly pass: string;
  readonly can: "send" | "read";
  /** When it ends, by the own object's clock. */
  readonly until: number;
}

/**
 * A chat in the person's list (rule 29), a hidden one too, since a lock-out has to reach every chat. It holds no word. `newest` is null until the chat has a
 * message, and an app shows a row only with one. `rev` goes up with each change of any row, so of two copies of a row the one with the higher `rev` is newer.
 */
export interface ChatListRow {
  readonly chat: string;
  readonly with: string;
  readonly newest: { readonly seq: number; readonly at: number; readonly mine: boolean } | null;
  /** How far the person read, and how many of the other person's messages came after it. */
  readonly read: number;
  readonly unread: number;
  readonly muted: boolean;
  readonly hidden: boolean;
  /** The other person's account is gone (rule 26). */
  readonly gone: boolean;
  /** What came while the two weren't linked (rule 25): from the message after the first number to the second, never shown, counted or called missing. */
  readonly spans: readonly (readonly [number, number])[];
  readonly rev: number;
}

/** Where the person stands in a group (rules 29, 40, 43 and 53), as its object last told their own object: `ended` is an invite whose 30 days passed (rule 40). */
export type ChatGroupState = "invited" | "member" | "left" | "removed" | "declined" | "ended";

/**
 * A group in the person's list (rules 29 and 53), only for a device that asked with `kinds=group`. It holds no name: the device draws the name it opened. `unread` is
 * how many messages came after the read mark, the person's own message moving the mark up to it (rule 29). `by` is the admin who invited them, while invited.
 */
export interface ChatGroupListRow {
  readonly chat: string;
  readonly kind: "group";
  readonly newest: { readonly seq: number; readonly at: number; readonly mine: boolean } | null;
  readonly read: number;
  readonly unread: number;
  readonly hidden: boolean;
  readonly state: ChatGroupState;
  readonly by?: string;
  readonly alerts: ChatAlerts;
  readonly rev: number;
}

/** A row of either kind, for a device that knows groups. */
export type ChatAnyListRow = ChatListRow | ChatGroupListRow;

/** `GET /chats/{account}/list?after=`: the rows, newest first. `next` is there when there are more, and is what `after` takes. */
export interface ChatListPage {
  readonly chats: readonly ChatListRow[];
  readonly next?: string;
}

/** `GET /chats/{account}/list?kinds=group`: the same, with the groups' rows among them. */
export interface ChatAnyListPage {
  readonly chats: readonly ChatAnyListRow[];
  readonly next?: string;
}

/** What `/set` answers: the row as it is now. */
export interface ChatRowSet {
  readonly row: ChatListRow;
}

/** What `/set` answers a device that knows groups: the row as it is now, of either kind. */
export interface ChatAnyRowSet {
  readonly row: ChatAnyListRow;
}

/**
 * What the list's socket sends: a row that changed, whole. A device skips a `type` it doesn't know. It may send the client protocol's own `ping` text, which the
 * object sleeps through, and anything else closes the socket; the close codes are `chatCloseCodes`.
 */
export type ChatListFrame = { readonly type: "row" } & ChatListRow;

/** What the list's socket sends a device that opened it with `kinds=group`: a row of either kind. */
export type ChatAnyListFrame = { readonly type: "row" } & ChatAnyListRow;
