// A browser's chats between the app and its key page (client protocol rule 1176; the chats spec, rule 55): the closed list of what the app may ask, read
// member by member, and what the answers carry. Bytes cross as base64url, as in every other op. The page answers each op only while it holds talk secrets
// and is unlocked: `locked`, or `no_chats` for a page that holds none, its chats never given or taken back from this device's id (crypto objects rule 389).
//
// What never crosses: a talk secret, an alert secret (which the page never holds), a chat's secret, the recipient secret, a scope secret, the PRF output and
// the background key. The answers below name only what the core's opens give and what its makes made, and the frame copies plain values alone.
//
// The ops:
// - `talk_numbers`: the talk records whose secrets the page holds, each with its `rotations`, `n`, `pk` and `spk`.
// - `talk_open`: up to 100 opens under the secret of one number: a key set, a message under a set opened, a group's invite, its names and a member's name.
//   Each item is answered with what the core's open gave, or its code.
// - `talk_make`: one make under the account's newest talk card, which the page checks on its own chain: a key set, a message, its alerts, a removal and a
//   card entry that brings the other person's card. Nothing else is made: no `own` card entry, no chat's first entries and no member entry.
// - `chats_seal`, `chats_open`: one of the page's store's device-cache envelopes (crypto objects rule 199), under `vault`, for a slot the app names.
// - `chat_proof`: a request proof, by the `background` key, for one of the four routes of the account's own object whose `{account}` is this device's own.

import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";

export const CHATS_OPS = ["talk_numbers", "talk_open", "talk_make", "chats_seal", "chats_open", "chat_proof"] as const;
export type ChatsOp = (typeof CHATS_OPS)[number];

/** The members each chat op carries beside `v`, `id` and `op`, exactly. */
export const CHATS_MEMBERS: Readonly<Record<ChatsOp, readonly string[]>> = {
  talk_numbers: [],
  talk_open: ["talk", "items"],
  talk_make: ["card", "make"],
  chats_seal: ["slot", "plaintext"],
  chats_open: ["slot", "envelope"],
  chat_proof: ["method", "target", "body"],
};

export function isChatsOp(op: string): op is ChatsOp {
  return (CHATS_OPS as readonly string[]).includes(op);
}

/** The most opens one `talk_open` asks. */
export const OPEN_MOST = 100;
/** The longest byte member: a run of a chat's log (the chats spec, rule 13). */
export const BYTES_MOST = 2_101_248;
/** The longest plaintext of one slot of the store of chats. */
export const SLOT_PLAINTEXT_MOST = 1_048_576;
/** The longest body of the own object's routes (the chats spec's `MAX_CHATS_BODY`). */
export const PROOF_BODY_MOST = 1024;
/** The longest words of a message, an alert's or a name: the core holds each to its own rule's limit below this. */
const TEXT_MOST = 65_536;
const U32 = 4_294_967_295;
const SAFE = Number.MAX_SAFE_INTEGER;
/** The most people of a group (the chats spec, rule 38), and so the most of any list of accounts. */
const PEOPLE_MOST = 20;
/** The most statements of a line a card entry carries. */
const LINE_MOST = 1024;
const CHECKS_MOST = 1024;

const NO: unique symbol = Symbol("refused");
type No = typeof NO;
type Reader<T> = (value: unknown) => T | No;
type Read<R> = R extends Reader<infer T> ? T : never;

const B64U = /^[A-Za-z0-9_-]*$/;
/** A direct chat's name (the chats spec, rule 1) or a group's (rule 38). */
const CHAT = /^(?:d\.[A-Za-z0-9_-]{43}|g\.[A-Za-z0-9_-]{22})$/;
/** A slot of the store (crypto objects rule 199): at most 226 ASCII characters, or `#index`. */
const SLOT = /^[\x21-\x7e]{1,226}$/;

function own(value: object, name: string): unknown {
  return Object.hasOwn(value, name) ? Reflect.get(value, name) : undefined;
}

function isPlain(value: unknown): value is object {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const int =
  (least: number, most: number): Reader<number> =>
  (value) =>
    typeof value === "number" && Number.isSafeInteger(value) && value >= least && value <= most ? value : NO;

/** The bytes of a base64url member: `exact` bytes when given, else at most `most`. */
const bytes =
  (exact?: number, most: number = BYTES_MOST): Reader<Uint8Array> =>
  (value) => {
    if (typeof value !== "string" || value.length > Math.ceil((most * 4) / 3) || !B64U.test(value)) {
      return NO;
    }
    const decoded = value === "" ? new Uint8Array() : decodeBase64url(value);
    if (decoded === undefined || decoded.length > most || (exact !== undefined && decoded.length !== exact)) {
      return NO;
    }
    return decoded;
  };

const text =
  (most: number): Reader<string> =>
  (value) =>
    typeof value === "string" && value.length <= most && value.isWellFormed() ? value : NO;

const matching =
  (pattern: RegExp): Reader<string> =>
  (value) =>
    typeof value === "string" && pattern.test(value) ? value : NO;

const literal =
  <T extends string>(want: T): Reader<T> =>
  (value) =>
    value === want ? want : NO;

const list =
  <T>(each: Reader<T>, most: number, least = 0): Reader<T[]> =>
  (value) => {
    if (!Array.isArray(value) || value.length < least || value.length > most) {
      return NO;
    }
    const out: T[] = [];
    for (const item of value) {
      const read = each(item);
      if (read === NO) {
        return NO;
      }
      out.push(read);
    }
    return out;
  };

const nullable =
  <T>(read: Reader<T>): Reader<T | null> =>
  (value) =>
    value === null ? null : read(value);

/** A member that may be left out: read as undefined when it is, and never given as undefined. */
const optional =
  <T>(read: Reader<T>): Reader<T | undefined> =>
  (value) =>
    value === undefined ? undefined : read(value);

type Shape = Readonly<Record<string, Reader<unknown>>>;
type ReadShape<S extends Shape> = { readonly [K in keyof S]: Read<S[K]> };

/** An object of exactly the members of `shape`, each read by its reader; a member left out is one its reader takes as undefined. */
function object<S extends Shape>(shape: S): Reader<ReadShape<S>> {
  return (value) => {
    if (!isPlain(value) || !Object.keys(value).every((name) => Object.hasOwn(shape, name))) {
      return NO;
    }
    const out: Record<string, unknown> = {};
    for (const [name, read] of Object.entries(shape)) {
      const got = read(own(value, name));
      if (got === NO) {
        return NO;
      }
      if (got !== undefined) {
        out[name] = got;
      }
    }
    return out as ReadShape<S>;
  };
}

const chat = matching(CHAT);
const account = bytes(32);
const id = bytes(undefined, 64);
const epoch = int(0, U32);
const at = int(0, SAFE);
/** `ChatLogPlace`: an entry of the chat's log by its number and id. */
const logPlace = object({ n: int(0, U32), id: bytes(32) });
/** `ChatRunPlace`: a message of the chat by its `seq` and the running hash there. */
const runPlace = object({ seq: int(0, SAFE), run: bytes(32) });
/** `GroupHash`: a group entry's number and the hash it holds a name to. */
const groupHash = object({ n: int(0, U32), hash: bytes(32) });
const groupName = { name: text(TEXT_MOST), salt: bytes(undefined, 64), n: int(0, U32) };
const groupNames = object({ ...groupName, people: list(object({ ...groupName, account }), PEOPLE_MOST) });

/** The opens of rule 1176, by `kind`. */
const OPENS = {
  key_set: object({
    kind: literal("key_set"),
    chat,
    epoch,
    set: bytes(),
    card: bytes(),
    checks: optional(list(object({ epoch, check: bytes(32) }), CHECKS_MOST)),
  }),
  message: object({ kind: literal("message"), chat, epoch, from: account, id, envelope: bytes(), card: bytes() }),
  invite: object({ kind: literal("invite"), chat, invite: int(0, U32), box: bytes(), named: groupHash }),
  group_name: object({
    kind: literal("group_name"),
    chat,
    epoch,
    set: bytes(),
    card: bytes(),
    named: groupHash,
    people: list(object({ account, name: groupHash }), PEOPLE_MOST),
  }),
  member_name: object({
    kind: literal("member_name"),
    chat,
    account,
    n: int(0, U32),
    sealed: bytes(),
    me: bytes(32),
    epoch,
    invite: optional(int(0, U32)),
  }),
} as const;

/** The makes of rule 1176, by `kind`: a card entry brings the other person's card alone (`brings` is never null, and there is no `other`). */
const MAKES = {
  key_set: object({
    kind: literal("key_set"),
    chat,
    epoch,
    others: list(bytes(), PEOPLE_MOST),
    log: logPlace,
    at,
    group: optional(
      object({
        out: list(object({ account, n: int(0, U32), id: bytes(32) }), PEOPLE_MOST),
        missed: list(object({ account, epoch }), CHECKS_MOST),
        names: groupNames,
      }),
    ),
  }),
  message: object({
    kind: literal("message"),
    chat,
    epoch,
    id: nullable(id),
    count: int(0, SAFE),
    prev: bytes(32),
    words: text(TEXT_MOST),
    reply: optional(id),
    seen: runPlace,
    log: logPlace,
    at,
    mentions: optional(list(account, PEOPLE_MOST - 1)),
  }),
  removal: object({ kind: literal("removal"), chat, id, at }),
  card_entries: object({ kind: literal("card_entries"), chat, log: logPlace, brings: bytes(), line: list(bytes(), LINE_MOST), cut: runPlace, at }),
  alert: object({ kind: literal("alert"), chat, id, words: text(TEXT_MOST), to: bytes(), at }),
  group_alert: object({ kind: literal("group_alert"), chat, id, words: text(TEXT_MOST), to: list(bytes(), PEOPLE_MOST - 1), at }),
} as const;

export type OpenItem = { readonly [K in keyof typeof OPENS]: Read<(typeof OPENS)[K]> }[keyof typeof OPENS];
export type MakeItem = { readonly [K in keyof typeof MAKES]: Read<(typeof MAKES)[K]> }[keyof typeof MAKES];

const byKind =
  <T>(table: Readonly<Record<string, Reader<T>>>): Reader<T> =>
  (value) => {
    const kind = isPlain(value) ? own(value, "kind") : undefined;
    return typeof kind === "string" && Object.hasOwn(table, kind) ? (table[kind] as Reader<T>)(value) : NO;
  };

const talkNumber = object({ rotations: int(0, U32), n: int(1, U32) });

/** What a chat op asks, as the page reads it. */
export type ChatsAsk =
  | { readonly op: "talk_numbers" }
  | { readonly op: "talk_open"; readonly talk: { readonly rotations: number; readonly n: number }; readonly items: readonly OpenItem[] }
  | { readonly op: "talk_make"; readonly card: Uint8Array; readonly make: MakeItem }
  | { readonly op: "chats_seal"; readonly slot: string; readonly plaintext: Uint8Array }
  | { readonly op: "chats_open"; readonly slot: string; readonly envelope: Uint8Array }
  | { readonly op: "chat_proof"; readonly method: "GET" | "POST"; readonly target: string; readonly body: Uint8Array };

const ASKS: { readonly [K in ChatsOp]: Reader<Omit<Extract<ChatsAsk, { op: K }>, "op">> } = {
  talk_numbers: object({}),
  talk_open: object({ talk: talkNumber, items: list(byKind<OpenItem>(OPENS), OPEN_MOST, 1) }),
  talk_make: object({ card: bytes(undefined, 4096), make: byKind<MakeItem>(MAKES) }),
  chats_seal: object({ slot: matching(SLOT), plaintext: bytes(undefined, SLOT_PLAINTEXT_MOST) }),
  chats_open: object({ slot: matching(SLOT), envelope: bytes(undefined, SLOT_PLAINTEXT_MOST + 4096) }),
  chat_proof: object({
    method: (value) => (value === "GET" || value === "POST" ? value : NO),
    target: text(1024),
    body: bytes(undefined, PROOF_BODY_MOST),
  }),
};

/** A chat op's members read whole (beside `v`, `id` and `op`, which the caller took), or undefined: `bad_request`. */
export function readChats(op: ChatsOp, data: object): ChatsAsk | undefined {
  const members: Record<string, unknown> = {};
  for (const name of CHATS_MEMBERS[op]) {
    members[name] = own(data, name);
  }
  const read = (ASKS[op] as Reader<object>)(members);
  return read === NO ? undefined : ({ op, ...read } as ChatsAsk);
}

// ---- the own object's four routes ---------------------------------------------------------------------------------------------------------------

/** The routes of the person's own object a proof may be made for the app, each with its method and the query members it takes (the chats spec, rule
 * 37; `after` and `kinds` of rules 29 and 53). */
const OWN_ROUTES: Readonly<Record<string, { readonly method: "GET" | "POST"; readonly query: readonly string[] }>> = {
  pass: { method: "POST", query: [] },
  list: { method: "GET", query: ["after", "kinds"] },
  set: { method: "POST", query: [] },
  live: { method: "GET", query: ["kinds"] },
};
const QUERY_VALUE = /^[A-Za-z0-9_.-]{1,128}$/;

/** Whether `method` and `target` are one of the four routes of the own object of the account `mine` (base64url), with a query it takes and a body it may
 * carry: a `GET` has none. Anything else is no target a proof is made for. */
export function ownChatsTarget(mine: string, method: string, target: string, body: Uint8Array): boolean {
  const [path = "", query, ...more] = target.split("?");
  const parts = path.split("/");
  if (more.length > 0 || parts.length !== 4 || parts[0] !== "" || parts[1] !== "chats" || parts[2] !== mine) {
    return false;
  }
  const name = parts[3] ?? "";
  const route = Object.hasOwn(OWN_ROUTES, name) ? OWN_ROUTES[name] : undefined;
  if (route === undefined || route.method !== method || (method === "GET" && body.length > 0)) {
    return false;
  }
  if (query === undefined) {
    return true;
  }
  const seen = new Set<string>();
  for (const pair of query.split("&")) {
    const [key = "", value, ...rest] = pair.split("=");
    if (rest.length > 0 || value === undefined || !route.query.includes(key) || seen.has(key) || !QUERY_VALUE.test(value)) {
      return false;
    }
    if (key === "kinds" && value !== "group") {
      return false;
    }
    seen.add(key);
  }
  return seen.size > 0;
}

// ---- what the answers carry ----------------------------------------------------------------------------------------------------------------------

export interface WireNumber {
  readonly rotations: number;
  readonly n: number;
  readonly pk: string;
  readonly spk: string;
}

export interface WireMessage {
  readonly chat: string;
  readonly epoch: number;
  readonly from: string;
  readonly card: { readonly rotations: number; readonly n: number };
  readonly id: string;
  readonly count: number;
  readonly prev: string;
  readonly words: string;
  readonly reply?: string;
  readonly seen: { readonly seq: number; readonly run: string };
  readonly log: { readonly n: number; readonly id: string };
  readonly at: number;
  readonly mentions?: readonly string[];
}

export interface WireName {
  readonly name: string;
  readonly salt: string;
  readonly n: number;
}

/** What one open gave, or its code. */
export type WireOpened =
  | { readonly ok: true; readonly kind: "key_set" }
  | { readonly ok: true; readonly kind: "message"; readonly message: WireMessage; readonly signed: string; readonly hash: string }
  | ({ readonly ok: true; readonly kind: "invite" } & WireName)
  | ({ readonly ok: true; readonly kind: "group_name"; readonly people: readonly (WireName & { readonly account: string })[] } & WireName)
  | { readonly ok: true; readonly kind: "member_name"; readonly name: string; readonly salt: string }
  | { readonly ok: false; readonly code: string };

/** What one make made. */
export type WireMade =
  | { readonly kind: "key_set"; readonly set: string }
  | { readonly kind: "message"; readonly id: string; readonly envelope: string; readonly hash: string }
  | { readonly kind: "removal"; readonly removal: string }
  | { readonly kind: "card_entries"; readonly entries: readonly string[] }
  | { readonly kind: "alert"; readonly alert: string }
  | { readonly kind: "group_alert"; readonly body: string; readonly parts: readonly { readonly account: string; readonly part: string }[] };

/** A chat op's answer, beside the page's state: what it gave, or, for a make, an open of another number or a check the core refused, its code. */
export type ChatsResult =
  | { readonly numbers: readonly WireNumber[] }
  | { readonly opened: readonly WireOpened[] }
  | { readonly made: WireMade }
  | { readonly refused: string }
  | { readonly sealed: string }
  | { readonly plaintext: string }
  | { readonly proof: string };

export const b64 = (value: Uint8Array): string => encodeBase64url(value);

const CODE = /^[a-z_]{1,40}$/;

/** A core's code as it crosses: a code of its own form, or `refused`. */
export function codeOf(code: unknown): string {
  return typeof code === "string" && CODE.test(code) ? code : "refused";
}

/**
 * The answer as it crosses to the app: plain values alone (text, numbers, booleans and lists and objects of them), so a typed array, a handle or anything
 * else a result might hold is never cloned across. The page builds every answer from the members named above; this is the second fence.
 */
export function plainCopy(value: unknown, depth = 0): unknown {
  if (depth > 8) {
    return undefined;
  }
  if (typeof value === "string" || typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => plainCopy(item, depth + 1)).filter((item) => item !== undefined);
  }
  if (isPlain(value) && Object.getPrototypeOf(value) === Object.prototype) {
    const out: Record<string, unknown> = {};
    for (const [name, member] of Object.entries(value)) {
      const copied = plainCopy(member, depth + 1);
      if (copied !== undefined) {
        out[name] = copied;
      }
    }
    return out;
  }
  return undefined;
}
