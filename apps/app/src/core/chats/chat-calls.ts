// The calls a device makes of its chats (the chats spec, rules 5 to 7, 9, 11 to 13, 24, 29, 30 and 37): to its person's own object, each with a request proof
// made for exactly that call, and to a chat's object with a pass. None carries a token or a cookie, which both refuse. This moves bytes and reads each answer's form;
// what an answer is worth is for whoever asked.
import { encodeBase64url } from "@sylo/protocol/base64url";
import {
  CHAT_PASS_HEADER,
  CHAT_PATH_PREFIX,
  CHATS_GROUP_KIND,
  CHATS_KINDS_QUERY,
  CHATS_PROOF_HEADER,
  type ChatFreshAsk,
  type ChatListRow,
  type ChatPassGiven,
  type ChatSetAsk,
  OWN_CHATS_PATH_PREFIX,
} from "@sylo/protocol/chat";
import {
  type ChatAnyListRead,
  type ChatAnyRowRead,
  type ChatKeysRead,
  type ChatListRead,
  type ChatLogRead,
  type ChatNotesRead,
  type ChatPageRead,
  type ChatRemovalsRead,
  type ChatTakenRead,
  chatAnyListRead,
  chatAnyRowSetRead,
  chatDoneRead,
  chatKeysRead,
  chatListRead,
  chatLogRead,
  chatNotesRead,
  chatPageRead,
  chatPassRead,
  chatRefusedRead,
  chatRemovalsRead,
  chatRowSetRead,
  chatTakenRead,
} from "@sylo/protocol/chat-read";
import type { FetchFn } from "../device/enroll.ts";
import { answeredHere, busyWaitMs } from "../server/proof.ts";

/** Where a chat stands, as a refusal says it (`ChatRefused`): the sender's newest count and its message's hash, the newest entry, or the newest message. */
export interface ChatSaid {
  readonly count?: number;
  readonly hash?: string;
  readonly n?: number;
  readonly id?: string;
  readonly seq?: number;
  readonly run?: string;
  /** With `wrong_time` in a group: the object's clock (rule 39). */
  readonly at?: number;
}

/** An answer, or the code it was refused with: `network` when none came that is of the spec's form. `waitMs`: when it says to ask again. */
export type ChatAnswer<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly code: string; readonly detail?: string; readonly waitMs?: number; readonly said?: ChatSaid };

export type ChatRefusal = Extract<ChatAnswer<never>, { readonly ok: false }>;

/** This device as its person's own object knows it: the account, and a proof it makes for one request. */
export interface ChatSigner {
  account(): Uint8Array;
  requestProof(request: { readonly method: string; readonly target: string; readonly body: Uint8Array; readonly account: Uint8Array }): Promise<Uint8Array>;
}

export interface ChatsTarget {
  /** The edge's own address. */
  readonly edgeOrigin: string;
  readonly fetch?: FetchFn;
}

/** Where a socket opens, and the headers it opens with. */
export interface SocketAsk {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
}

/** A page of messages or of key sets: before or after a number, or the newest ones. */
export interface PageAsk {
  readonly before?: number;
  readonly after?: number;
  readonly limit?: number;
}

/** What a device asks its person's own object. `no_device` is this device not being able to sign just now. */
export interface OwnChatCalls {
  pass(other: Uint8Array): Promise<ChatAnswer<ChatPassGiven>>;
  list(after?: string): Promise<ChatAnswer<ChatListRead>>;
  set(change: ChatSetAsk): Promise<ChatAnswer<ChatListRow>>;
  /** A full device's nudge (rule 25): `set` with `fresh`, which names nobody and has the own object ask the backend again. */
  fresh(): Promise<ChatAnswer<unknown>>;
  live(): Promise<ChatAnswer<SocketAsk>>;
}

/** What a device that knows groups asks its person's own object beside (rules 50 and 53): every list and socket with `kinds=group`. */
export interface OwnGroupCalls {
  /** A group's pass, with `make` for a group being made. */
  pass(chat: string, make?: boolean): Promise<ChatAnswer<ChatPassGiven>>;
  list(after?: string): Promise<ChatAnswer<ChatAnyListRead>>;
  set(change: ChatSetAsk): Promise<ChatAnswer<ChatAnyRowRead>>;
  live(): Promise<ChatAnswer<SocketAsk>>;
}

/** What a device asks a chat's object under `pass`. */
export interface ChatCalls {
  messages(pass: string, page?: PageAsk): Promise<ChatAnswer<ChatPageRead>>;
  log(pass: string, after: number): Promise<ChatAnswer<ChatLogRead>>;
  keys(pass: string, page?: PageAsk): Promise<ChatAnswer<ChatKeysRead>>;
  removals(pass: string, after: number): Promise<ChatAnswer<ChatRemovalsRead>>;
  unopened(pass: string, epoch: number): Promise<ChatAnswer<unknown>>;
  /** A message (rule 9), as `ChatSend` has it. */
  send(pass: string, message: ChatSendBody): Promise<ChatAnswer<ChatTakenRead>>;
  /** One card entry, or one run of them (rule 13). */
  enter(pass: string, entries: readonly Uint8Array[]): Promise<ChatAnswer<unknown>>;
  /** A signed removal of one of the person's own messages (rule 24). */
  remove(pass: string, removal: Uint8Array): Promise<ChatAnswer<unknown>>;
  live(pass: string): SocketAsk;
}

/** What a device asks a group's object beside (rules 39, 44, 45, 50 and 53). */
export interface GroupCalls {
  /** One of rule 39's bodies, with the key set it brings. */
  enter(pass: string, entries: readonly Uint8Array[], set?: Uint8Array): Promise<ChatAnswer<unknown>>;
  notes(pass: string): Promise<ChatAnswer<ChatNotesRead>>;
  /** An epoch whose secret this device lacks, or with `set` a key set that didn't open (rule 45). */
  unopened(pass: string, epoch: number, set?: boolean): Promise<ChatAnswer<unknown>>;
  send(pass: string, message: GroupSendBody): Promise<ChatAnswer<ChatTakenRead>>;
}

/** What a group's message carries (rules 9 and 50): rule 9's, the accounts it mentions, and the alert's body once with a part for each receiver. */
export interface GroupSendBody extends Omit<ChatSendBody, "alert"> {
  readonly alert: { readonly body: Uint8Array; readonly parts: readonly { readonly account: Uint8Array; readonly part: Uint8Array }[] };
  readonly mentions?: readonly Uint8Array[];
}

/** What a message's request carries (rule 9): the sealed message, the plain facts the chat keeps beside it, the alert, and a key set where one is due. */
export interface ChatSendBody {
  readonly id: Uint8Array;
  readonly card: { readonly rotations: number; readonly n: number };
  readonly count: number;
  readonly epoch: number;
  readonly log: number;
  readonly envelope: Uint8Array;
  readonly alert: Uint8Array;
  readonly set?: Uint8Array;
}

const TIMEOUT_MS = 15_000;
const NO_ANSWER: ChatRefusal = { ok: false, code: "network" };
const NOTHING = new Uint8Array();

export interface Reads<T> {
  safeParse(value: unknown): { readonly success: true; readonly data: T } | { readonly success: false };
}

interface Ask<T> {
  readonly method: "GET" | "POST";
  readonly path: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string;
  readonly reads: Reads<T>;
}

/** What a refusal says; one that isn't of the spec's form says nothing. */
async function refusalOf(response: Response): Promise<ChatRefusal> {
  const read = chatRefusedRead.safeParse(await response.json().catch(() => undefined));
  if (!read.success) {
    return NO_ANSWER;
  }
  const { error: code, detail, ...said } = read.data;
  const after = response.headers.get("retry-after");
  return {
    ok: false,
    code,
    ...(detail === undefined ? {} : { detail }),
    ...(after === null ? {} : { waitMs: busyWaitMs(after) }),
    ...(Object.keys(said).length === 0 ? {} : { said }),
  };
}

function caller({ edgeOrigin, fetch: given }: ChatsTarget) {
  const send: FetchFn = given ?? ((url, init) => fetch(url, init));
  return async <T>({ method, path, headers, body, reads }: Ask<T>): Promise<ChatAnswer<T>> => {
    const url = `${edgeOrigin}${path}`;
    try {
      const response = await send(url, {
        method,
        headers: { ...headers, ...(body === undefined ? {} : { "content-type": "application/json" }) },
        ...(body === undefined ? {} : { body }),
        redirect: "error",
        credentials: "omit",
        cache: "no-store",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      }).then((answer) => answeredHere(url, answer));
      if (!response.ok) {
        return await refusalOf(response);
      }
      const read = reads.safeParse(await response.json());
      return read.success ? { ok: true, value: read.data } : NO_ANSWER;
    } catch {
      return NO_ANSWER;
    }
  };
}

const socketUrl = ({ edgeOrigin }: ChatsTarget, path: string): string => `${edgeOrigin.replace(/^http/, "ws")}${path}`;

function queryOf(asked: Readonly<Record<string, string | number | undefined>>): string {
  const said = Object.entries(asked).flatMap(([name, value]) => (value === undefined ? [] : [`${name}=${encodeURIComponent(value)}`]));
  return said.length === 0 ? "" : `?${said.join("&")}`;
}

export function ownChatCalls(
  target: ChatsTarget,
  device: () => Promise<ChatSigner | undefined>,
): OwnChatCalls & {
  proven<T>(reads: Reads<T>, method: "GET" | "POST", route: string, body?: string): Promise<ChatAnswer<T>>;
  socket(route: string): Promise<ChatAnswer<SocketAsk>>;
} {
  const call = caller(target);
  const proven = async (method: "GET" | "POST", route: string, body?: string): Promise<ChatAnswer<Pick<Ask<unknown>, "path" | "headers">>> => {
    try {
      const signer = await device();
      if (signer !== undefined) {
        const account = signer.account();
        const path = `${OWN_CHATS_PATH_PREFIX}${encodeBase64url(account)}/${route}`;
        const proof = await signer.requestProof({ method, target: path, body: body === undefined ? NOTHING : new TextEncoder().encode(body), account });
        return { ok: true, value: { path, headers: { [CHATS_PROOF_HEADER]: encodeBase64url(proof) } } };
      }
    } catch {
      // it can't sign now: its keys don't open, or it closed under the call
    }
    return { ok: false, code: "no_device" };
  };
  const ask = async <T>(reads: Reads<T>, method: "GET" | "POST", route: string, body?: string): Promise<ChatAnswer<T>> => {
    const asked = await proven(method, route, body);
    return asked.ok ? await call({ method, ...asked.value, ...(body === undefined ? {} : { body }), reads }) : asked;
  };
  const socket = async (route: string): Promise<ChatAnswer<SocketAsk>> => {
    const asked = await proven("GET", route);
    return asked.ok ? { ok: true, value: { url: socketUrl(target, asked.value.path), headers: asked.value.headers } } : asked;
  };
  return {
    proven: ask,
    socket,
    pass: (other) => ask(chatPassRead, "POST", "pass", JSON.stringify({ with: encodeBase64url(other) })),
    list: (after) => ask(chatListRead, "GET", `list${queryOf({ after })}`),
    set: async (change) => {
      const answer = await ask(chatRowSetRead, "POST", "set", JSON.stringify(change));
      return answer.ok ? { ok: true, value: answer.value.row } : answer;
    },
    fresh: () => ask(chatDoneRead, "POST", "set", JSON.stringify({ fresh: true } satisfies ChatFreshAsk)),
    live: () => socket("live"),
  };
}

export function ownGroupCalls(target: ChatsTarget, device: () => Promise<ChatSigner | undefined>): OwnGroupCalls {
  const own = ownChatCalls(target, device);
  const kinds = { [CHATS_KINDS_QUERY]: CHATS_GROUP_KIND };
  return {
    pass: (chat, make) => own.proven(chatPassRead, "POST", "pass", JSON.stringify({ chat, ...(make === true ? { make: true } : {}) })),
    list: (after) => own.proven(chatAnyListRead, "GET", `list${queryOf({ after, ...kinds })}`),
    set: async (change) => {
      const answer = await own.proven(chatAnyRowSetRead, "POST", "set", JSON.stringify(change));
      return answer.ok ? { ok: true, value: answer.value.row } : answer;
    },
    live: () => own.socket(`live${queryOf(kinds)}`),
  };
}

export function groupCalls(target: ChatsTarget, chat: string): GroupCalls {
  const call = caller(target);
  const path = (route: string): string => `${CHAT_PATH_PREFIX}${chat}/${route}`;
  const post = <T>(reads: Reads<T>, pass: string, route: string, body: unknown): Promise<ChatAnswer<T>> =>
    call({ method: "POST", path: path(route), headers: { [CHAT_PASS_HEADER]: pass }, body: JSON.stringify(body), reads });
  return {
    enter: (pass, entries, set) =>
      post(chatDoneRead, pass, "log", { entries: entries.map(encodeBase64url), ...(set === undefined ? {} : { set: encodeBase64url(set) }) }),
    notes: (pass) => call({ method: "GET", path: path("notes"), headers: { [CHAT_PASS_HEADER]: pass }, reads: chatNotesRead }),
    unopened: (pass, epoch, set) =>
      post({ safeParse: (data) => ({ success: true, data }) }, pass, "unopened", { epoch, ...(set === true ? { set: true } : {}) }),
    send: (pass, { id, card, count, epoch, log, envelope, alert, set, mentions }) =>
      post(chatTakenRead, pass, "messages", {
        ...{ id: encodeBase64url(id), card: { rotations: card.rotations, n: card.n }, count, epoch, log },
        envelope: encodeBase64url(envelope),
        alert: {
          body: encodeBase64url(alert.body),
          parts: alert.parts.map(({ account, part }) => ({ account: encodeBase64url(account), part: encodeBase64url(part) })),
        },
        ...(mentions === undefined || mentions.length === 0 ? {} : { mentions: mentions.map(encodeBase64url) }),
        ...(set === undefined ? {} : { set: encodeBase64url(set) }),
      }),
  };
}

export function chatCalls(target: ChatsTarget, chat: string): ChatCalls {
  const call = caller(target);
  const path = (route: string): string => `${CHAT_PATH_PREFIX}${chat}/${route}`;
  const get = <T>(reads: Reads<T>, pass: string, route: string): Promise<ChatAnswer<T>> =>
    call({ method: "GET", path: path(route), headers: { [CHAT_PASS_HEADER]: pass }, reads });
  // the pass and the body's type are all a request carries: no account, no device and nothing of what is sealed
  const post = <T>(reads: Reads<T>, pass: string, route: string, body: unknown): Promise<ChatAnswer<T>> =>
    call({ method: "POST", path: path(route), headers: { [CHAT_PASS_HEADER]: pass }, body: JSON.stringify(body), reads });
  return {
    messages: (pass, page = {}) => get(chatPageRead, pass, `messages${queryOf({ ...page })}`),
    log: (pass, after) => get(chatLogRead, pass, `log${queryOf({ after })}`),
    keys: (pass, page = {}) => get(chatKeysRead, pass, `keys${queryOf({ ...page })}`),
    removals: (pass, after) => get(chatRemovalsRead, pass, `removals${queryOf({ after })}`),
    unopened: (pass, epoch) => post({ safeParse: (data) => ({ success: true, data }) }, pass, "unopened", { epoch }),
    send: (pass, { id, card, count, epoch, log, envelope, alert, set }) =>
      post(chatTakenRead, pass, "messages", {
        ...{ id: encodeBase64url(id), card: { rotations: card.rotations, n: card.n }, count, epoch, log },
        ...{ envelope: encodeBase64url(envelope), alert: encodeBase64url(alert) },
        ...(set === undefined ? {} : { set: encodeBase64url(set) }),
      }),
    enter: (pass, entries) => post(chatDoneRead, pass, "log", { entries: entries.map(encodeBase64url) }),
    remove: (pass, removal) => post(chatDoneRead, pass, "removals", { removal: encodeBase64url(removal) }),
    live: (pass) => ({ url: socketUrl(target, path("live")), headers: { [CHAT_PASS_HEADER]: pass } }),
  };
}
