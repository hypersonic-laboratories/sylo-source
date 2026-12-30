// The key page's messages with the app (backend API rule 147; DESIGN-3 section 2.2): the app's origin asks, over postMessage, and the page
// answers the window that asked. A message from any other origin or window is ignored, unanswered. What crosses is states, the device's id and
// codes: the PRF output, the recipient and scope secrets, the passkey's credential id, a pairing's code, shares and ticket, and a session's
// tokens never do. The page also pushes its state when it changes, and asks the app one question (`holds_run`). From change `key-page-chats` the
// app may also ask the chat ops of client protocol rule 1176 (chats-protocol.ts), whose answers carry what was opened and made, never a key.

import { decodeBase64url } from "@sylo/protocol/base64url";
import { CHATS_MEMBERS, type ChatsAsk, type ChatsOp, type ChatsResult, isChatsOp, readChats } from "./chats-protocol.ts";

export type { ChatsAsk, ChatsResult } from "./chats-protocol.ts";

/** What the app may ask. */
export type Op =
  | "status"
  | "join"
  | "unlock"
  | "lock"
  | "touch"
  | "retire"
  | "holds_run"
  | "cancel"
  | "signin"
  | "locked_keep"
  | "locked_open"
  | "locked_forget"
  | "locked_sign"
  | "locked_relay"
  | ChatsOp;

/** The members each op carries beside `v`, `id` and `op`, exactly: a request with another member is `bad_request`. */
export const OP_MEMBERS: Readonly<Record<Op, readonly string[]>> = {
  status: [],
  join: ["label"],
  unlock: [],
  lock: [],
  touch: [],
  retire: [],
  holds_run: ["held", "run"],
  cancel: [],
  signin: ["run"],
  locked_keep: ["lock", "kid", "ls"],
  locked_open: ["lock", "kid"],
  locked_forget: [],
  locked_sign: ["kind", "lock", "kid", "items", "nbf", "exp", "work", "activation"],
  locked_relay: ["wire"],
  ...CHATS_MEMBERS,
};

/** Members a request may leave out: `locked_sign` names a `work` and an `activation` for an opening only; `locked_open` names the `lock` and `kid` to pick up from the vault, both or neither. */
const OPTIONAL_MEMBERS: Readonly<Partial<Record<Op, readonly string[]>>> = { locked_sign: ["work", "activation"], locked_open: ["lock", "kid"] };

/** The longest frame the relay takes as text: a file part is at most 64 KiB, 87,382 characters as base64url, so a frame is well under this. */
export const RELAY_WIRE_MOST = 262_144;

/** The most items one statement names: a move in (the files protocol's per-op limit) and an opening (Locked's own). */
export const SIGN_ITEMS_MOST = { put: 500, open: 200 } as const;
/** The longest a Locked statement lasts, in milliseconds (crypto objects rule 306). */
export const SIGN_WINDOW_MOST = 600_000;

const OPS = Object.keys(OP_MEMBERS) as readonly Op[];

/** One request: its version, the app's id for it (echoed in the answer), what it asks, and the members that op carries. */
export interface Request {
  readonly v: 1;
  readonly id: string;
  readonly op: Op;
  /** `join`: the name the person's phone shows for this computer, 1 to 64 characters. */
  readonly label?: string;
  /** `holds_run`: whether a full device holds the run. */
  readonly held?: boolean;
  /** `holds_run`: the task asked of. `signin`: the task whose open request the page is asked to show its card for. */
  readonly run?: string;
  /** `locked_relay`: one client frame as wire text, for the page to send on its own connection. */
  readonly wire?: string;
  /** `locked_keep`: the lock's id, key id and secret, base64url. `locked_open`: the id and key id of the lock to pick up from the vault when no sealed copy of it is held. */
  readonly lock?: string;
  readonly kid?: string;
  readonly ls?: string;
  /** `locked_sign`: which statement (naming `lock` and `kid` above), the item ids it names, its window, and for an opening the work and the activation key id (base64url). */
  readonly kind?: "open" | "put";
  readonly items?: readonly string[];
  readonly nbf?: number;
  readonly exp?: number;
  readonly work?: string;
  readonly activation?: string;
  /** A chat op (rule 1176), read whole. */
  readonly chats?: ChatsAsk;
}

/** Why the page refused. */
export type Code =
  | "bad_request"
  | "busy"
  | "locked"
  | "not_registered"
  | "already_registered"
  | "no_prf"
  | "not_verified"
  | "wrong_passkey"
  | "cancelled"
  | "no_activation"
  | "bad_credential"
  | "damaged"
  | "unsigned"
  | "expired"
  | "declined"
  | "refused"
  | "offline"
  | "unsupported"
  | "none"
  | "level"
  | "no_chats";

/** What the page is: no device, joining one, locked, or unlocked. */
export type State = "empty" | "joining" | "locked" | "unlocked";

export const STATES: readonly State[] = ["empty", "joining", "locked", "unlocked"];

/** What an answer gives: the page's state, and the device's id (base64url) once there is one. The answer to `signin` is this too, and nothing of the
 * request, the site or the login: `ok` when the person answered or declined its card, else the code alone (`locked`, `none` for no open request of that
 * run that this page holds and places, `level` for a level at which no card is drawn, `cancelled`). */
export interface Result {
  readonly state: State;
  readonly device?: string;
  /** `locked_open`: the lock's id, key id and secret (base64url), for the open session of Locked alone. */
  readonly held?: { readonly lock: string; readonly kid: string; readonly ls: string };
  /** `locked_sign`: the passkey-signed statement (base64url). */
  readonly statement?: string;
  /** A chat op's answer (rule 1176): what was opened or made, never a key or a secret. */
  readonly chats?: ChatsResult;
}

export type Answer =
  | { readonly v: 1; readonly id: string; readonly ok: true; readonly result: Result }
  | { readonly v: 1; readonly id: string; readonly ok: false; readonly code: Code };

/** The page's push when its state changes, and its one question. */
export interface StatePush {
  readonly v: 1;
  readonly event: "state";
  readonly state: State;
}

/** The page's push of one answer to a frame it relayed (`locked-relay.ts`): the server frame's wire text, nothing else. */
export interface RelayPush {
  readonly v: 1;
  readonly event: "relay";
  readonly wire: string;
}

export type Push = StatePush | RelayPush;

export interface Ask {
  readonly v: 1;
  readonly id: string;
  readonly ask: "holds_run";
  readonly run: string;
}

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const RUN = /^[A-Za-z0-9_-]{1,64}$/;
/** Control, format and line-separator characters: a label shown on a phone has none. */
const CONTROL = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const LABEL_MOST = 64;

const B64U = /^[A-Za-z0-9_-]+$/;
const ITEM = /^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]{1,128}$/u;

/** `value` when it is the base64url (no padding) of exactly `length` bytes. */
function bytesOf(value: unknown, length: number): string | undefined {
  return typeof value === "string" && B64U.test(value) && value.length === Math.ceil((length * 4) / 3) && decodeBase64url(value)?.length === length
    ? value
    : undefined;
}

const WORK = /^[A-Za-z0-9_.:-]{1,64}$/;

/** What a `locked_sign` asks, as the page reads it: the members the core builds the statement from. */
export interface SignAsk {
  readonly kind: "open" | "put";
  readonly lock: string;
  readonly kid: string;
  readonly items: readonly string[];
  readonly nbf: number;
  readonly exp: number;
  readonly work?: string;
  readonly activation?: string;
}

/** Whether `ask` is one the page may put in front of the person: a window of at most ten minutes, a bounded set of items, and an opening that names its work and
 * activation (a move in names neither). Checked on the request and again before the page asks the person anything. */
export function signable(ask: SignAsk): boolean {
  const { kind, items, nbf, exp, work, activation } = ask;
  const [lock, kid] = [bytesOf(ask.lock, 16), bytesOf(ask.kid, 16)];
  if ((kind !== "open" && kind !== "put") || lock === undefined || kid === undefined) {
    return false;
  }
  if (items.length < 1 || items.length > SIGN_ITEMS_MOST[kind] || !items.every((item) => typeof item === "string" && ITEM.test(item))) {
    return false;
  }
  if (!Number.isSafeInteger(nbf) || !Number.isSafeInteger(exp) || nbf < 0 || exp <= nbf || exp - nbf > SIGN_WINDOW_MOST) {
    return false;
  }
  if (kind === "put") {
    return work === undefined && activation === undefined;
  }
  return typeof work === "string" && WORK.test(work) && bytesOf(activation, 32) !== undefined;
}

/** A `locked_sign` read whole, or `bad_request`. */
function signRequest(data: object, id: string): Request | { readonly refused: Code; readonly id: string } {
  const kind: unknown = Reflect.get(data, "kind");
  const lock: unknown = Reflect.get(data, "lock");
  const kid: unknown = Reflect.get(data, "kid");
  const items: unknown = Reflect.get(data, "items");
  const nbf: unknown = Reflect.get(data, "nbf");
  const exp: unknown = Reflect.get(data, "exp");
  const work: unknown = Reflect.get(data, "work");
  const activation: unknown = Reflect.get(data, "activation");
  const typed =
    (kind === "open" || kind === "put") &&
    typeof lock === "string" &&
    typeof kid === "string" &&
    Array.isArray(items) &&
    typeof nbf === "number" &&
    typeof exp === "number" &&
    (work === undefined || typeof work === "string") &&
    (activation === undefined || typeof activation === "string");
  if (!typed) {
    return { refused: "bad_request", id };
  }
  const ask: SignAsk = {
    kind,
    lock,
    kid,
    items: items as string[],
    nbf,
    exp,
    ...(work === undefined ? {} : { work }),
    ...(activation === undefined ? {} : { activation }),
  };
  return signable(ask) ? { v: 1, id, op: "locked_sign", ...ask } : { refused: "bad_request", id };
}

function labelOf(value: unknown): string | undefined {
  if (typeof value !== "string" || CONTROL.test(value) || value.trim() !== value) {
    return undefined;
  }
  const length = [...value].length;
  return length >= 1 && length <= LABEL_MOST ? value : undefined;
}

/** The request a message carries, when it came from the app's origin and its window, or undefined: ignored, as noise from anyone else. A
 * message from the app that isn't a request of this version is `bad_request`, answered with the id when it has one. */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one reading of a message, member by member, to its first refusal.
export function readRequest(
  message: { readonly origin: string; readonly source: unknown; readonly data: unknown },
  expected: { readonly origin: string; readonly source: unknown },
): Request | { readonly refused: Code; readonly id: string } | undefined {
  if (message.origin !== expected.origin || message.source !== expected.source || expected.source === null || expected.source === undefined) {
    return undefined;
  }
  const data = message.data;
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    return undefined;
  }
  const id = Reflect.get(data, "id");
  if (typeof id !== "string" || !ID.test(id)) {
    return undefined;
  }
  const op = OPS.find((name) => name === Reflect.get(data, "op"));
  if (Reflect.get(data, "v") !== 1 || op === undefined) {
    return { refused: "bad_request", id };
  }
  const optional = OPTIONAL_MEMBERS[op] ?? [];
  const required = OP_MEMBERS[op].filter((name) => !optional.includes(name));
  const given = Object.keys(data);
  if (!["id", "op", "v", ...required].every((name) => given.includes(name)) || !given.every((name) => ["id", "op", "v", ...OP_MEMBERS[op]].includes(name))) {
    return { refused: "bad_request", id };
  }
  if (op === "locked_keep") {
    const [lock, kid, ls] = [bytesOf(Reflect.get(data, "lock"), 16), bytesOf(Reflect.get(data, "kid"), 16), bytesOf(Reflect.get(data, "ls"), 32)];
    return lock === undefined || kid === undefined || ls === undefined ? { refused: "bad_request", id } : { v: 1, id, op, lock, kid, ls };
  }
  if (op === "locked_open") {
    const [lock, kid] = [Reflect.get(data, "lock"), Reflect.get(data, "kid")];
    if (lock === undefined && kid === undefined) {
      return { v: 1, id, op };
    }
    const [lockBytes, kidBytes] = [bytesOf(lock, 16), bytesOf(kid, 16)];
    return lockBytes === undefined || kidBytes === undefined ? { refused: "bad_request", id } : { v: 1, id, op, lock: lockBytes, kid: kidBytes };
  }
  if (isChatsOp(op)) {
    const chats = readChats(op, data);
    return chats === undefined ? { refused: "bad_request", id } : { v: 1, id, op, chats };
  }
  if (op === "locked_relay") {
    const wire = Reflect.get(data, "wire");
    return typeof wire === "string" && wire.length > 0 && wire.length <= RELAY_WIRE_MOST ? { v: 1, id, op, wire } : { refused: "bad_request", id };
  }
  if (op === "locked_sign") {
    return signRequest(data, id);
  }
  if (op === "join") {
    const label = labelOf(Reflect.get(data, "label"));
    return label === undefined ? { refused: "bad_request", id } : { v: 1, id, op, label };
  }
  if (op === "signin") {
    const run = Reflect.get(data, "run");
    return typeof run === "string" && RUN.test(run) ? { v: 1, id, op, run } : { refused: "bad_request", id };
  }
  if (op === "holds_run") {
    const held = Reflect.get(data, "held");
    const run = Reflect.get(data, "run");
    return typeof held === "boolean" && typeof run === "string" && RUN.test(run) ? { v: 1, id, op, held, run } : { refused: "bad_request", id };
  }
  return { v: 1, id, op };
}
