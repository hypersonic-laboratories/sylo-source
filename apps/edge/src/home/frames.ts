// What passes on the tunnel between a home's runtime and its relay (the home spec, rules 2, 9 and 39, and its frame tables): relay frames,
// JSON text messages as strict as the client protocol's, checked in the order rule 2 gives (operation `check_relay_frame`); and data
// messages, binary, a kind, a number and a payload (rule 9, operation `check_data_message`). The relay and the runtime read the same tables
// here, so both sides take and refuse the same frames. No key is needed for any of it: what a frame carries is opaque or public.
import { sparksCategories } from "@sylo/protocol/client/frames";
import { parseStrictJson, utf8Length } from "@sylo/protocol/json";
import { PLAN_IDS, type PlanId } from "../sparks.ts";

/**
 * The highest minor of the home spec this code speaks (rule 39). Its 1.1 changed only the client protocol's side of the relay, so a tunnel of
 * minor 0 and one of minor 1 carry the same frames; 1.2 adds the relay's `cancel` (rule 44), and 1.3 the gateway's members of rules 26, 29 and
 * 32. 1.4 and 1.5 add no frame or member (the backups and the agent's notices are the loopback socket's, and rule 26's roles the gateway's),
 * so a tunnel of minor 3 to 6 carries the same frames (1.6's updates are the loopback socket's too); 1.7 adds two gateway roles and no frame
 * or member (`composio_accounts` and `composio_delete`, rule 27, which the gateway's own tables gate); 1.8 adds the move in's frames (rules 50
 * to 54): `move_tail`'s `activation`, the tail's and the box's pieces asked for and answered, and data kind 3; 1.9 adds phone calls (rules 55
 * to 64): `relay_welcome`'s `calls`, the calls' frames both ways, and data kind 4; 1.10 adds the move back's heads before the hello
 * (`heads_get` and `heads_end`, rule 68) and the online state `leaving` (rules 19 and 65); 1.11 adds `mailbox_item`'s `aside` and the
 * runtime's `stale_intent` (rule 23); 1.12 adds the person's own Chrome's channel (rules 70 and 71): `channel_open`'s `from` `box` and its
 * `grant`, and the runtime's `channel_close` reason `grant_ended`; 1.23 adds the gateway role `news_pool` (rule 27, which the gateway's own tables
 * gate); 1.26 adds the relay's `ledger` (rule 28); 1.27 adds the gateway role `video` and its head's `media` `video/mp4` (rules 27 and 29); the next minor adds the plan to the `ledger` (rule 28); 29 adds
 * the route between two people's Sylos (rules 77 and 78): `peer_item`, `peer_card`, `peer_put_result` and `peer_self` to the runtime, and `peer_ack`,
 * `peer_ready`, `peer_put`, `peer_state`, `peer_list` and `peer_snapshot` to the relay; 30 adds `peer_put_result`'s `by` (rule 78). A frame type, member or value of a later minor than the tunnel's is one its
 * tables don't hold (rule 39).
 */
export const HOME_SPEC_MINOR = 30;
/** The minor that brought the relay's `ledger`, the account's week and day as the relay holds them (rule 28). */
export const LEDGER_MINOR = 26;
/** The minor that brought the plan and its limits into the relay's `ledger` (rule 28), so a home never decides the plan itself. */
export const LEDGER_PLAN_MINOR = 28;
/** The minor that brought the relay's `cancel` (rule 44), and the one that completed the gateway (rules 26, 27, 29, 31 and 32). */
export const CANCEL_MINOR = 2;
export const GATEWAY_MINOR = 3;
/** The minor that brought the move in's frames over the tunnel (rules 52 and 54). */
export const MOVE_MINOR = 8;
/** The minor that brought phone calls for a home Sylo (rules 55 to 64). */
export const CALLS_MINOR = 9;
/** The minor that brought the move back's heads before the hello (rule 68) and the state `leaving` (rule 65). */
export const BACK_MINOR = 10;
/** The most heads the relay sends for one `heads_get` (rule 68). */
export const MAX_HEADS_A_PAGE = 64;
/** The minor that moves aside the mailbox items a runtime can't open for its activation (rule 23), and the runtime's code for one. */
export const ASIDE_MINOR = 11;
export const STALE_INTENT = "stale_intent";
/** The minor that carries the route between two people's Sylos for a home account (rules 77 and 78). */
export const PEERS_MINOR = 29;
/** The minor from which the relay says which answers to a `peer_put` are its own (rule 78). */
export const PEER_BY_MINOR = 30;
/** The most line statements a peer frame carries, and the most cards of `peer_item` (rule 77). */
export const MAX_PEER_LINE = 256;
export const MAX_PEER_CARDS = 2;
/** The most test pairs `peer_self` carries (the client protocol's rule 1112 tells at most 64). */
export const MAX_PEER_TEST_PEERS = 64;
/** The most account ids, and contacts with their pins, one part of `peer_self` or `peer_snapshot` carries: each part fits the frame's limit. */
export const MAX_PEER_ACCOUNTS = 2500;
export const MAX_PEER_CONTACTS = 40;
/** The most entries of each of the person's lists (the people spec, rule 45). */
export const MAX_PEER_LIST = 5000;
/**
 * The most parts a snapshot of the runtime's lists has (`peer_snapshot`): the contacts at their most in parts of `MAX_PEER_CONTACTS`, the blocked and muted lists
 * at theirs in parts of `MAX_PEER_ACCOUNTS`, and one more where each list begins in a part the one before it filled by its bytes.
 */
export const MAX_SNAPSHOT_PARTS =
  (((MAX_PEER_LIST + MAX_PEER_CONTACTS - 1) / MAX_PEER_CONTACTS) | 0) + 2 * (((MAX_PEER_LIST + MAX_PEER_ACCOUNTS - 1) / MAX_PEER_ACCOUNTS) | 0) + 2;
/** The minor that carries the person's own Chrome's channel and the edge token's grant id to the runtime (rules 70 and 71). */
export const BOX_MINOR = 12;
/** The longest relay frame, in UTF-8 bytes (rule 2). */
export const MAX_RELAY_FRAME_BYTES = 131_072;
/** The longest data message, in bytes, and a channel message's longest payload (rule 9). */
export const MAX_DATA_MESSAGE_BYTES = 1_048_576;
export const MAX_CHANNEL_PAYLOAD_BYTES = 65_535;
/** A data message's header: its kind's byte and its number's four (rule 9). */
export const DATA_HEADER_BYTES = 5;
/** The kinds of data message this minor knows (rule 9): a channel's message, and a part of a gateway body. */
export const DATA_CHANNEL = 1;
export const DATA_GATEWAY = 2;
/** From 1.8, a piece of a move's transfer, a tail's part or the box's saved home (rules 52 and 54), and its longest payload. */
export const DATA_MOVE = 3;
export const MAX_MOVE_PIECE_BYTES = MAX_DATA_MESSAGE_BYTES - DATA_HEADER_BYTES;
/** From 1.9, a piece of an ended call's record or of one of its recording's parts (rule 62), as long as a move's piece at most. */
export const DATA_CALL = 4;
/** An ended call's record's largest size, and the most parts a call's recording has (rule 61; the client protocol, rule 712). */
export const MAX_CALL_RECORD_BYTES = 4_194_304;
export const MAX_CALL_PIECE_PARTS = 16;
/** A recording part's largest size: one blob's (the backend API spec, rule 47). */
export const MAX_CALL_PART_BYTES = 67_108_864;
/** A tail's part's and the box's saved home's largest size (crypto objects rule 282; the browser-box spec, rule 179). */
export const MAX_TAIL_PART_BYTES = 33_554_432;
export const MAX_BOX_HOME_BYTES = 8_589_934_592;
/** The largest channel number and gateway request id: an unsigned 32-bit integer from 1 (rules 9, 14 and 25). */
export const MAX_NUMBER = 4_294_967_295;
/** The most items the mailbox holds, which `relay_welcome` counts (rule 22). */
export const MAX_MAILBOX_ITEMS = 500;

/** Refusal codes of a relay frame, in the order rule 2 checks them. */
export const relayFrameCodes = [
  "frame_too_large",
  "malformed",
  "unsupported_version",
  "unknown_frame",
  "hello_required",
  "hello_repeated",
  "invalid_frame",
] as const;
export type RelayFrameCode = (typeof relayFrameCodes)[number];

/** The relay's online states (rule 19). A state a receiver doesn't know is `offline` (rule 39). */
export const relayStates = ["online", "starting", "updating", "asleep", "failing", "offline", "leaving"] as const;
export type RelayState = (typeof relayStates)[number];

/** Each gateway role's largest body, in bytes (rule 27's table). */
export const GATEWAY_BODY_LIMITS: Readonly<Record<string, number>> = Object.freeze({
  turn: 8_388_608,
  background: 8_388_608,
  router: 1_048_576,
  embedding: 1_048_576,
  transcription: 26_214_400,
  search: 8192,
  picture: 16_777_216,
  composio: 1_048_576,
  composio_proxy: 1_048_576,
  composio_link: 8192,
  oauth_token: 16_384,
  oauth_revoke: 16_384,
  composio_accounts: 8192,
  composio_delete: 8192,
  news_pool: 256,
  video: 16_777_216,
});

const BASE64URL = /^[A-Za-z0-9_-]+$/;
const VALUE_TOKEN = /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/;
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const RUNTIME_VERSION = /^[0-9a-z.-]{1,32}$/;
/** A UTC day as the ledger keys it, `YYYY-MM-DD`. */
const UTC_DAY = /^\d{4}-\d{2}-\d{2}$/;
const MAX_INTEGER = Number.MAX_SAFE_INTEGER;

/**
 * What a member's value must be, as the frame tables say it: data, which `fits` reads, so the tables are constants. No member takes `null`
 * (rule 2), which none of these is.
 */
type Member =
  | { readonly integer: readonly [number, number] }
  | { readonly opaque: readonly [number, number] }
  | { readonly text: readonly [number, number] }
  | { readonly token: true }
  | { readonly token: readonly [number, number] }
  | { readonly id: true }
  | { readonly runtime: true }
  | { readonly oneOf: readonly string[]; readonly later?: Readonly<Record<string, number>> }
  | { readonly boolean: true }
  | { readonly object: true }
  | { readonly authority: true }
  | { readonly sparks: true }
  | { readonly day: true }
  | { readonly array: Member; readonly count: readonly [number, number] };

const TIME = { integer: [0, MAX_INTEGER] } as const;
const NUMBER = { integer: [1, MAX_NUMBER] } as const;
const MINOR = { integer: [0, MAX_INTEGER] } as const;
const TOKEN = { token: true } as const;
const NONCE = { opaque: [43, 43] } as const;
const TICKET = { opaque: [1, 2732] } as const;
const MANIFEST = { opaque: [1, 87_384] } as const;
/** A call's id, as the client protocol gives one (rule 698), and an encoded action object of a call (crypto objects rule 162). */
const CALL_ID = { id: true } as const;
const ACTION = { opaque: [1, 87_382] } as const;
/** The line kinds a call's lookup or the person's list gives it (the client protocol, rules 700 and 921). */
const LINE_KINDS = ["fixed", "toll_free", "voip", "allowed"] as const;
/** An account id, 32 bytes; an envelope, 65536 bytes at most; a pin, a line statement and a card at their longest (rules 77 and 78). */
const ACCOUNT = { opaque: [43, 43] } as const;
const ENVELOPE = { opaque: [1, 87_382] } as const;
const PIN = { opaque: [1, 2731] } as const;
const STATEMENT = { opaque: [1, 2731] } as const;
const CARD = { opaque: [1, 5462] } as const;
const LINE = { array: STATEMENT, count: [0, MAX_PEER_LINE] } as const;

/**
 * A frame type's members, required unless marked, and of which exactly one is present when `one` names them. `since` gives the minor a member
 * came in, and `type` the minor the frame type came in: on a tunnel of an earlier minor the member is not listed (and not required), and the
 * type is unknown. `with` names, for an optional member, the member it goes with alone.
 */
interface Table {
  readonly required: Readonly<Record<string, Member>>;
  readonly optional?: Readonly<Record<string, Member>>;
  readonly one?: readonly string[];
  readonly since?: Readonly<Record<string, number>>;
  readonly with?: Readonly<Record<string, string>>;
  readonly type?: number;
}

const INTENT = { opaque: [1, 5464] } as const;
/** Exactly one of a channel, a receipt (from 1.3 with its intent, and a renewal's parent) and a one-turn intent (rule 26). */
const AUTHORITY: Readonly<Table> = {
  required: {},
  optional: { channel: NUMBER, receipt: INTENT, intent: INTENT, routine: INTENT, parent: INTENT },
  one: ["channel", "receipt", "intent"],
  since: { routine: GATEWAY_MINOR, parent: GATEWAY_MINOR },
  with: { routine: "receipt", parent: "receipt" },
} as const;

const TO_HOME: Readonly<Record<ToHomeFrame["type"], Table>> = {
  relay_hello: { required: { minor: MINOR, challenge: NONCE, time: TIME } },
  relay_welcome: {
    required: { minor: MINOR, state: { oneOf: relayStates }, mailbox: { integer: [0, MAX_MAILBOX_ITEMS] }, route: { opaque: [1, 128] }, time: TIME },
    optional: { calls: { boolean: true } },
    since: { calls: CALLS_MINOR },
  },
  relay_error: { required: { code: TOKEN }, optional: { detail: TOKEN } },
  pong: { required: { at: TIME } },
  head: { required: { head: { opaque: [1, 2_796_204] } } },
  channel_open: {
    required: { channel: NUMBER, from: { oneOf: ["client", "companion", "box"], later: { box: BOX_MINOR } } },
    optional: { grant: { opaque: [43, 43] } },
    since: { grant: BOX_MINOR },
  },
  channel_close: { required: { channel: NUMBER, reason: { oneOf: ["client_gone"] } } },
  mailbox_item: {
    required: { clientMessageId: { id: true }, at: TIME, item: { opaque: [1, 87_384] }, intent: { opaque: [1, 5464] }, keys: { opaque: [1, 10_924] } },
    optional: { aside: { boolean: true } },
    since: { aside: ASIDE_MINOR },
  },
  gateway_head: {
    required: { id: NUMBER, status: { integer: [100, 599] } },
    optional: { media: { oneOf: ["image/webp", "image/jpeg", "image/png", "video/mp4"] } },
    since: { media: GATEWAY_MINOR },
  },
  gateway_end: { required: { id: NUMBER, sparks: { integer: [0, MAX_INTEGER] }, ok: { boolean: true } } },
  gateway_error: { required: { id: NUMBER, code: TOKEN }, optional: { detail: TOKEN } },
  ledger: {
    required: {
      start: TIME,
      used: { integer: [0, MAX_INTEGER] },
      by: { sparks: true },
      day: { day: true },
      daySparks: { integer: [0, MAX_INTEGER] },
      calls: { integer: [0, MAX_INTEGER] },
    },
    optional: {
      plan: { oneOf: PLAN_IDS },
      weekLimit: { integer: [1, MAX_INTEGER] },
      dayLimit: { integer: [0, MAX_INTEGER] },
      dayCalls: { integer: [0, MAX_INTEGER] },
    },
    since: { plan: LEDGER_PLAN_MINOR, weekLimit: LEDGER_PLAN_MINOR, dayLimit: LEDGER_PLAN_MINOR, dayCalls: LEDGER_PLAN_MINOR },
    type: LEDGER_MINOR,
  },
  connect_code: {
    required: { nonce: NONCE },
    optional: { code: { text: [1, 4096] }, error: TOKEN, status: TOKEN, account: { id: true } },
    one: ["code", "error", "status"],
    since: { status: GATEWAY_MINOR, account: GATEWAY_MINOR },
    with: { account: "status" },
  },
  move_tail: { required: { manifest: MANIFEST }, optional: { activation: TICKET }, since: { activation: MOVE_MINOR } },
  move_part: {
    required: { id: NUMBER, part: { integer: [0, 1023] } },
    optional: { size: { integer: [1, MAX_TAIL_PART_BYTES] }, refused: TOKEN },
    one: ["size", "refused"],
    type: MOVE_MINOR,
  },
  box_home: { required: { backup: { id: true }, size: { integer: [1, MAX_BOX_HOME_BYTES] } }, type: MOVE_MINOR },
  box_part: { required: { id: NUMBER }, optional: { size: { integer: [1, MAX_BOX_HOME_BYTES] }, refused: TOKEN }, one: ["size", "refused"], type: MOVE_MINOR },
  cancel: { required: { cancel: { opaque: [1, 5464] } }, type: CANCEL_MINOR },
  call_prepared: {
    required: { id: NUMBER },
    optional: { call: CALL_ID, to: { text: [12, 12] }, line: { oneOf: LINE_KINDS }, records: { boolean: true }, refused: TOKEN, error: TOKEN },
    one: ["call", "refused", "error"],
    with: { to: "call", line: "call", records: "call" },
    type: CALLS_MINOR,
  },
  call_placed: {
    required: { id: NUMBER, outcome: { oneOf: ["dialled", "refused", "interrupted", "unavailable", "not_approved"] } },
    optional: { run: CALL_ID, refusal: TOKEN, code: TOKEN },
    type: CALLS_MINOR,
  },
  call_frame: { required: { frame: { text: [1, 65_536] } }, type: CALLS_MINOR },
  call_result: { required: { id: NUMBER, outcome: { oneOf: ["done", "refused"] } }, optional: { code: TOKEN }, type: CALLS_MINOR },
  call_ended: {
    required: {
      call: CALL_ID,
      outcome: TOKEN,
      seconds: { integer: [0, MAX_INTEGER] },
      ended: TIME,
      version: { integer: [1, MAX_INTEGER] },
      words: { opaque: [1, 21_848] },
      record: { integer: [0, MAX_CALL_RECORD_BYTES] },
      parts: { integer: [0, MAX_CALL_PIECE_PARTS] },
    },
    optional: { answered: TIME, placed: { oneOf: ["approval", "envelope"] }, voicemail: { boolean: true }, sparks: { integer: [0, MAX_INTEGER] } },
    type: CALLS_MINOR,
  },
  call_piece: {
    required: { id: NUMBER },
    optional: {
      size: { integer: [1, MAX_CALL_PART_BYTES] },
      refused: TOKEN,
      part: CALL_ID,
      blob: CALL_ID,
      sequence: { integer: [0, MAX_CALL_PIECE_PARTS] },
      offsetMs: { integer: [0, MAX_INTEGER] },
      lengthMs: { integer: [0, MAX_INTEGER] },
    },
    one: ["size", "refused"],
    with: { part: "size", blob: "part", sequence: "part", offsetMs: "part", lengthMs: "part" },
    type: CALLS_MINOR,
  },
  heads_end: { required: { more: { boolean: true } }, type: BACK_MINOR },
  peer_item: {
    required: { from: ACCOUNT, at: TIME, item: ENVELOPE, pin: PIN, first: STATEMENT, line: LINE, cards: { array: CARD, count: [0, MAX_PEER_CARDS] } },
    type: PEERS_MINOR,
  },
  // Either the relay's refusal, or all of what it holds for `to`: each of the five members goes with the next, round, so it is all of them or none.
  peer_card: {
    required: { id: NUMBER },
    optional: { code: TOKEN, pin: PIN, first: STATEMENT, line: LINE, card: CARD, own: CARD },
    one: ["code", "pin"],
    with: { pin: "first", first: "line", line: "card", card: "own", own: "pin" },
    type: PEERS_MINOR,
  },
  peer_put_result: {
    required: { id: NUMBER, answer: { oneOf: ["held", "stale_key", "refused", "busy", "gone"] } },
    optional: { by: { oneOf: ["relay"] }, code: TOKEN, card: CARD, first: STATEMENT, line: LINE },
    with: { first: "line", line: "first" },
    since: { by: PEER_BY_MINOR },
    type: PEERS_MINOR,
  },
  peer_self: {
    required: {
      at: TIME,
      restricted: { boolean: true },
      termsOk: { boolean: true },
      testPeers: { array: ACCOUNT, count: [0, MAX_PEER_TEST_PEERS] },
    },
    // The blocked list in parts of at most `MAX_PEER_ACCOUNTS`: `more` says another `peer_self` follows with the rest.
    optional: { card: CARD, blocked: { array: ACCOUNT, count: [0, MAX_PEER_ACCOUNTS] }, more: { boolean: true } },
    with: { more: "blocked" },
    type: PEERS_MINOR,
  },
} as const;

const TO_RELAY: Readonly<Record<ToRelayFrame["type"], Table>> = {
  home_hello: {
    required: {
      minor: MINOR,
      proof: TICKET,
      ticket: TICKET,
      runtime: { runtime: true },
      storage: { integer: [1, MAX_INTEGER] },
      state: { oneOf: ["starting", "ready"] },
    },
  },
  ping: { required: { at: TIME } },
  ticket_renew: { required: { ticket: TICKET } },
  home_state_set: { required: { state: { oneOf: ["starting", "ready", "asleep", "updating", "leaving"] } } },
  channel_close: { required: { channel: NUMBER, reason: { oneOf: ["ended", "refused", "restarting", "grant_ended"], later: { grant_ended: BOX_MINOR } } } },
  mailbox_ack: { required: { clientMessageId: { id: true } }, optional: { refused: TOKEN } },
  gateway_request: {
    required: {
      id: NUMBER,
      role: TOKEN,
      category: { oneOf: sparksCategories },
      feature: { token: [1, 64] },
      authority: { authority: true },
      params: { object: true },
      size: { integer: [0, MAX_INTEGER] },
    },
  },
  gateway_cancel: { required: { id: NUMBER } },
  connect_register: {
    required: { nonce: NONCE, lapses: TIME, kind: { oneOf: ["web", "native"] }, connect: { id: true } },
    since: { kind: GATEWAY_MINOR, connect: GATEWAY_MINOR },
  },
  connect_ack: { required: { nonce: NONCE } },
  package_ready: { required: { manifest: MANIFEST } },
  move_ack: { required: { package: { opaque: [22, 22] } }, optional: { refused: TOKEN } },
  move_get: { required: { id: NUMBER, part: { integer: [0, 1023] }, offset: { integer: [0, MAX_INTEGER] } }, type: MOVE_MINOR },
  box_get: { required: { id: NUMBER, offset: { integer: [0, MAX_INTEGER] } }, type: MOVE_MINOR },
  box_ack: {
    required: { backup: { id: true } },
    optional: { size: { integer: [1, MAX_BOX_HOME_BYTES] }, refused: TOKEN },
    one: ["size", "refused"],
    type: MOVE_MINOR,
  },
  call_prepare: {
    required: { id: NUMBER, to: { text: [1, 64] }, name: { text: [1, 200] }, allowed: { boolean: true } },
    optional: { key: { text: [1, 128] } },
    type: CALLS_MINOR,
  },
  call_place: {
    required: { id: NUMBER, call: CALL_ID, origin: { oneOf: ["turn", "run"] }, action: ACTION, askWait: { integer: [1, 5] } },
    optional: { thread: CALL_ID, approval: INTENT, envelope: INTENT },
    one: ["approval", "envelope"],
    type: CALLS_MINOR,
  },
  call_op: {
    required: { id: NUMBER, call: CALL_ID, op: { oneOf: ["note", "end"] } },
    optional: { text: { text: [1, 500] } },
    type: CALLS_MINOR,
  },
  call_answer: {
    required: { call: CALL_ID, ask: { integer: [1, 3] }, text: { text: [1, 1000] } },
    optional: { chosen: { text: [1, 64] } },
    type: CALLS_MINOR,
  },
  call_ack: { required: { call: CALL_ID }, optional: { refused: TOKEN }, type: CALLS_MINOR },
  call_get: {
    required: { id: NUMBER, call: CALL_ID, piece: { integer: [0, MAX_CALL_PIECE_PARTS] }, offset: { integer: [0, MAX_INTEGER] } },
    type: CALLS_MINOR,
  },
  heads_get: { required: { from: { integer: [0, MAX_NUMBER] } }, type: BACK_MINOR },
  peer_ack: {
    required: { from: ACCOUNT, id: { opaque: [22, 22] }, outcome: { oneOf: ["opened", "dropped", "unknown_key", "moved", "changed"] } },
    type: PEERS_MINOR,
  },
  peer_ready: { required: { id: NUMBER, to: ACCOUNT }, type: PEERS_MINOR },
  peer_put: { required: { id: NUMBER, to: ACCOUNT, item: ENVELOPE }, type: PEERS_MINOR },
  // `n` and `line` come together, and exactly with `ahead` (`peerShaped`).
  peer_state: {
    required: { account: ACCOUNT, state: { oneOf: ["ok", "moved", "changed", "ahead"] } },
    optional: { n: { integer: [0, MAX_NUMBER] }, line: ACCOUNT },
    with: { n: "line", line: "n" },
    type: PEERS_MINOR,
  },
  // `pin` exactly with an `add` to `contacts` (`peerShaped`).
  peer_list: {
    required: { list: { oneOf: ["blocked", "muted", "contacts"] }, op: { oneOf: ["add", "remove"] }, account: ACCOUNT },
    optional: { pin: PIN },
    type: PEERS_MINOR,
  },
  // A part of the runtime's lists at a tunnel's start, which the relay takes whole at the part marked `last` (`peerShaped`: one pin and one state per contact).
  peer_snapshot: {
    required: {
      part: { integer: [0, MAX_NUMBER] },
      last: { boolean: true },
      contacts: { array: ACCOUNT, count: [0, MAX_PEER_CONTACTS] },
      pins: { array: PIN, count: [0, MAX_PEER_CONTACTS] },
      states: { array: { oneOf: ["ok", "moved", "changed"] }, count: [0, MAX_PEER_CONTACTS] },
      blocked: { array: ACCOUNT, count: [0, MAX_PEER_ACCOUNTS] },
      muted: { array: ACCOUNT, count: [0, MAX_PEER_ACCOUNTS] },
    },
    type: PEERS_MINOR,
  },
} as const;

const TABLES: Readonly<Record<Direction, Readonly<Record<string, Table>>>> = { to_home: TO_HOME, to_relay: TO_RELAY } as const;

/** The table of `type` in `direction`, own members only: the type comes from the wire, and must not reach `toString` or `__proto__`. */
function tableOf(direction: Direction, type: unknown): Table | undefined {
  const tables = TABLES[direction];
  return typeof type === "string" && Object.hasOwn(tables, type) ? tables[type] : undefined;
}

function inRange(value: number, [min, max]: readonly [number, number]): boolean {
  return value >= min && value <= max;
}

/** Whether `value` is what `member` says, on a tunnel of `minor`. */
function fits(member: Member, value: unknown, minor: number): boolean {
  if ("array" in member) {
    const each = member.array;
    return Array.isArray(value) && inRange(value.length, member.count) && value.every((item) => fits(each, item, minor));
  }
  if ("integer" in member) {
    return Number.isSafeInteger(value) && inRange(value as number, member.integer);
  }
  if ("boolean" in member) {
    return typeof value === "boolean";
  }
  if ("object" in member || "authority" in member || "sparks" in member) {
    const isObject = typeof value === "object" && value !== null && !Array.isArray(value);
    if ("sparks" in member) {
      // A category that used none is left out rather than told as 0, so each one present names Sparks spent.
      const categories: readonly string[] = sparksCategories;
      return (
        isObject &&
        Object.entries(value).every(([category, sparks]) => categories.includes(category) && Number.isSafeInteger(sparks) && (sparks as number) >= 1)
      );
    }
    return isObject && ("object" in member || takes(AUTHORITY, value as Record<string, unknown>, minor));
  }
  return typeof value === "string" && fitsText(member, value, minor);
}

/** Whether text is what `member` says. Lengths of text are in code points (the client protocol's Terms), of opaque text in characters. */
function fitsText(member: Member, value: string, minor: number): boolean {
  if ("opaque" in member) {
    return inRange(value.length, member.opaque) && BASE64URL.test(value);
  }
  if ("text" in member) {
    return value.isWellFormed() && inRange([...value].length, member.text);
  }
  if ("token" in member) {
    return VALUE_TOKEN.test(value) && (member.token === true || inRange(value.length, member.token));
  }
  if ("oneOf" in member) {
    // A value a later minor brought is one a tunnel of an earlier minor doesn't hold (rule 39).
    return member.oneOf.includes(value) && (member.later === undefined || !Object.hasOwn(member.later, value) || (member.later[value] as number) <= minor);
  }
  if ("day" in member) {
    return UTC_DAY.test(value);
  }
  return "id" in member ? ID.test(value) : "runtime" in member && RUNTIME_VERSION.test(value);
}

/** Whether `name` is a member of `table` on a tunnel of `minor`: it came in that minor or before. */
function listedAt(table: Table, name: string, minor: number): boolean {
  return table.since === undefined || !Object.hasOwn(table.since, name) || (table.since[name] as number) <= minor;
}

/** The member `name` of `table`, required or optional, own members only, on a tunnel of `minor`. */
function memberOf(table: Table, name: string, minor: number): Member | undefined {
  if (!listedAt(table, name, minor)) {
    return undefined;
  }
  if (Object.hasOwn(table.required, name)) {
    return table.required[name];
  }
  return table.optional !== undefined && Object.hasOwn(table.optional, name) ? table.optional[name] : undefined;
}

/** Whether `members` (a frame's but `v` and `type`) are exactly those of `table` on a tunnel of `minor`, each as it says. */
function takes(table: Table, members: Readonly<Record<string, unknown>>, minor: number): boolean {
  for (const [name, value] of Object.entries(members)) {
    const member = memberOf(table, name, minor);
    if (member === undefined || !fits(member, value, minor)) {
      return false;
    }
  }
  const present = (name: string) => Object.hasOwn(members, name);
  const goesWith = Object.entries(table.with ?? {}).every(([name, other]) => !present(name) || present(other));
  const required = Object.keys(table.required).filter((name) => listedAt(table, name, minor));
  return required.every(present) && goesWith && (table.one === undefined || table.one.filter(present).length === 1);
}

/** A gateway request's `size` runs to its role's limit; a role this minor doesn't define is the gateway's `unknown_role`, not the frame's. */
function withinRole(members: Readonly<Record<string, unknown>>): boolean {
  const role = members.role as string;
  return !Object.hasOwn(GATEWAY_BODY_LIMITS, role) || (members.size as number) <= (GATEWAY_BODY_LIMITS[role] ?? MAX_INTEGER);
}

/**
 * What a peer frame's table can't say (rules 77 and 78): `peer_state`'s `n` and `line` exactly with `ahead`, and `peer_list`'s `pin` exactly with an
 * `add` to `contacts`.
 */
function peerShaped(type: unknown, members: Readonly<Record<string, unknown>>): boolean {
  if (type === "peer_state") {
    return (members.state === "ahead") === Object.hasOwn(members, "n");
  }
  if (type === "peer_list") {
    return (members.list === "contacts" && members.op === "add") === Object.hasOwn(members, "pin");
  }
  if (type === "peer_snapshot") {
    const count = (members.contacts as readonly unknown[]).length;
    return (members.pins as readonly unknown[]).length === count && (members.states as readonly unknown[]).length === count;
  }
  return true;
}

type Opaque = string;
/** Who the edge marked a channel's connection as (rule 14): a full device's, a companion's, or from 1.12 the person's own Chrome's (rule 70). */
export type ChannelFrom = "client" | "companion" | "box";
/** Why the runtime ended a channel (rule 16): from 1.12 also `grant_ended`, on the person's own Chrome's channel alone (rule 71). */
export type RuntimeChannelEnd = "ended" | "refused" | "restarting" | "grant_ended";
/**
 * The account's week and day as the relay's ledger holds them (rule 28): the week's first instant and its Sparks, by category, adding up to `used`, and the UTC day's
 * Sparks and calls.
 */
export interface LedgerFrame {
  readonly type: "ledger";
  readonly start: number;
  readonly used: number;
  readonly by: Readonly<Partial<Record<(typeof sparksCategories)[number], number>>>;
  readonly day: string;
  readonly daySparks: number;
  readonly calls: number;
  /** From the minor `LEDGER_PLAN_MINOR`, all four or none: the plan the relay has the account on, its Sparks a week, and the day's ceiling in Sparks and in calls. */
  readonly plan?: PlanId;
  readonly weekLimit?: number;
  readonly dayLimit?: number;
  readonly dayCalls?: number;
}

/** The relay's frames to the runtime (the home spec's first table). */
export type ToHomeFrame =
  | { readonly type: "relay_hello"; readonly minor: number; readonly challenge: Opaque; readonly time: number }
  | {
      readonly type: "relay_welcome";
      readonly minor: number;
      readonly state: RelayState;
      readonly mailbox: number;
      readonly route: string;
      readonly time: number;
      readonly calls?: boolean;
    }
  | { readonly type: "relay_error"; readonly code: string; readonly detail?: string }
  | { readonly type: "pong"; readonly at: number }
  | { readonly type: "head"; readonly head: Opaque }
  | { readonly type: "channel_open"; readonly channel: number; readonly from: ChannelFrom; readonly grant?: Opaque }
  | { readonly type: "channel_close"; readonly channel: number; readonly reason: "client_gone" }
  | {
      readonly type: "mailbox_item";
      readonly clientMessageId: string;
      readonly at: number;
      readonly item: Opaque;
      readonly intent: Opaque;
      readonly keys: Opaque;
      readonly aside?: boolean;
    }
  | { readonly type: "gateway_head"; readonly id: number; readonly status: number; readonly media?: "image/webp" | "image/jpeg" | "image/png" | "video/mp4" }
  | { readonly type: "gateway_end"; readonly id: number; readonly sparks: number; readonly ok: boolean }
  | { readonly type: "gateway_error"; readonly id: number; readonly code: string; readonly detail?: string }
  | LedgerFrame
  | {
      readonly type: "connect_code";
      readonly nonce: Opaque;
      readonly code?: string;
      readonly error?: string;
      readonly status?: string;
      readonly account?: string;
    }
  | { readonly type: "move_tail"; readonly manifest: Opaque; readonly activation?: Opaque }
  | { readonly type: "move_part"; readonly id: number; readonly part: number; readonly size?: number; readonly refused?: string }
  | { readonly type: "box_home"; readonly backup: string; readonly size: number }
  | { readonly type: "box_part"; readonly id: number; readonly size?: number; readonly refused?: string }
  | { readonly type: "cancel"; readonly cancel: Opaque }
  | {
      readonly type: "call_prepared";
      readonly id: number;
      readonly call?: string;
      readonly to?: string;
      readonly line?: (typeof LINE_KINDS)[number];
      readonly records?: boolean;
      readonly refused?: string;
      readonly error?: string;
    }
  | {
      readonly type: "call_placed";
      readonly id: number;
      readonly outcome: CallPlacedOutcome;
      readonly run?: string;
      readonly refusal?: string;
      readonly code?: string;
    }
  | { readonly type: "call_frame"; readonly frame: string }
  | { readonly type: "call_result"; readonly id: number; readonly outcome: "done" | "refused"; readonly code?: string }
  | {
      readonly type: "call_ended";
      readonly call: string;
      readonly outcome: string;
      readonly seconds: number;
      readonly ended: number;
      readonly version: number;
      readonly words: Opaque;
      readonly record: number;
      readonly parts: number;
      readonly answered?: number;
      readonly placed?: "approval" | "envelope";
      readonly voicemail?: boolean;
      readonly sparks?: number;
    }
  | {
      readonly type: "call_piece";
      readonly id: number;
      readonly size?: number;
      readonly refused?: string;
      readonly part?: string;
      readonly blob?: string;
      readonly sequence?: number;
      readonly offsetMs?: number;
      readonly lengthMs?: number;
    }
  | { readonly type: "heads_end"; readonly more: boolean }
  | PeerItemFrame
  | PeerCardFrame
  | PeerPutResultFrame
  | PeerSelfFrame;
/** An envelope the relay holds for the home, with the sender's pin and record as the relay last read it (rule 77). */
export interface PeerItemFrame {
  readonly type: "peer_item";
  readonly from: Opaque;
  readonly at: number;
  readonly item: Opaque;
  readonly pin: Opaque;
  readonly first: Opaque;
  readonly line: readonly Opaque[];
  readonly cards: readonly Opaque[];
}
/** The relay's answer to `peer_ready` (rule 78): its refusal, or the receiver's pin, line and newest card and the account's own card. */
export type PeerCardFrame =
  | { readonly type: "peer_card"; readonly id: number; readonly code: string }
  | {
      readonly type: "peer_card";
      readonly id: number;
      readonly pin: Opaque;
      readonly first: Opaque;
      readonly line: readonly Opaque[];
      readonly card: Opaque;
      readonly own: Opaque;
    };
/** The route's answer to a `peer_put` (rule 78), with on `stale_key` the card that came or the record the relay then read. */
export interface PeerPutResultFrame {
  readonly type: "peer_put_result";
  readonly id: number;
  readonly answer: "held" | "stale_key" | "refused" | "busy" | "gone";
  /** The relay gave this answer itself, and made no call of the route. */
  readonly by?: "relay";
  readonly code?: string;
  readonly card?: Opaque;
  readonly first?: Opaque;
  readonly line?: readonly Opaque[];
}
/** What the relay last read of the account's own (rule 77; the backend API spec, rule 207): its standing, its test pairs and its newest card. */
export interface PeerSelfFrame {
  readonly type: "peer_self";
  readonly at: number;
  readonly restricted: boolean;
  readonly termsOk: boolean;
  readonly testPeers: readonly Opaque[];
  readonly card?: Opaque;
  /** The account's blocked list as the relay holds it, in parts: `more` when another `peer_self` carries the rest. */
  readonly blocked?: readonly Opaque[];
  readonly more?: boolean;
}
/** A part of the runtime's lists at a tunnel's start (the home spec, rule 77), which the relay takes whole at the part marked `last`. */
export interface PeerSnapshotFrame {
  readonly type: "peer_snapshot";
  readonly part: number;
  readonly last: boolean;
  readonly contacts: readonly Opaque[];
  readonly pins: readonly Opaque[];
  readonly states: readonly ("ok" | "moved" | "changed")[];
  readonly blocked: readonly Opaque[];
  readonly muted: readonly Opaque[];
}
/** A runtime's answer to a `peer_item` (rule 77). */
export type PeerAckOutcome = "opened" | "dropped" | "unknown_key" | "moved" | "changed";
/** The runtime's word for a contact (rule 78), and with `ahead` the number and id of the statement it walked to. */
export type PeerStateFrame =
  | { readonly type: "peer_state"; readonly account: Opaque; readonly state: "ok" | "moved" | "changed" }
  | { readonly type: "peer_state"; readonly account: Opaque; readonly state: "ahead"; readonly n: number; readonly line: Opaque };
/** A list's change a full device made over its channel, told as it is taken (rule 77); the whole lists at a tunnel's start are `peer_snapshot`'s. */
export type PeerListFrame =
  | { readonly type: "peer_list"; readonly list: "contacts"; readonly op: "add"; readonly account: Opaque; readonly pin: Opaque }
  | { readonly type: "peer_list"; readonly list: "blocked" | "muted" | "contacts"; readonly op: "add" | "remove"; readonly account: Opaque };
/** How a call the runtime asked to place went at the relay (rule 57). */
export type CallPlacedOutcome = "dialled" | "refused" | "interrupted" | "unavailable" | "not_approved";
/** The runtime's frames to the relay (the home spec's second table). */
export type ToRelayFrame =
  | {
      readonly type: "home_hello";
      readonly minor: number;
      readonly proof: Opaque;
      readonly ticket: Opaque;
      readonly runtime: string;
      readonly storage: number;
      readonly state: "starting" | "ready";
    }
  | { readonly type: "ping"; readonly at: number }
  | { readonly type: "ticket_renew"; readonly ticket: Opaque }
  | { readonly type: "home_state_set"; readonly state: "starting" | "ready" | "asleep" | "updating" | "leaving" }
  | { readonly type: "channel_close"; readonly channel: number; readonly reason: RuntimeChannelEnd }
  | { readonly type: "mailbox_ack"; readonly clientMessageId: string; readonly refused?: string }
  | {
      readonly type: "gateway_request";
      readonly id: number;
      readonly role: string;
      readonly category: (typeof sparksCategories)[number];
      readonly feature: string;
      readonly authority: {
        readonly channel?: number;
        readonly receipt?: Opaque;
        readonly routine?: Opaque;
        readonly parent?: Opaque;
        readonly intent?: Opaque;
      };
      readonly params: Readonly<Record<string, unknown>>;
      readonly size: number;
    }
  | { readonly type: "gateway_cancel"; readonly id: number }
  | { readonly type: "connect_register"; readonly nonce: Opaque; readonly lapses: number; readonly kind?: "web" | "native"; readonly connect?: string }
  | { readonly type: "connect_ack"; readonly nonce: Opaque }
  | { readonly type: "package_ready"; readonly manifest: Opaque }
  | { readonly type: "move_ack"; readonly package: Opaque; readonly refused?: string }
  | { readonly type: "move_get"; readonly id: number; readonly part: number; readonly offset: number }
  | { readonly type: "box_get"; readonly id: number; readonly offset: number }
  | { readonly type: "box_ack"; readonly backup: string; readonly size?: number; readonly refused?: string }
  | { readonly type: "call_prepare"; readonly id: number; readonly to: string; readonly name: string; readonly allowed: boolean; readonly key?: string }
  | {
      readonly type: "call_place";
      readonly id: number;
      readonly call: string;
      readonly origin: "turn" | "run";
      readonly action: Opaque;
      readonly askWait: number;
      readonly thread?: string;
      readonly approval?: Opaque;
      readonly envelope?: Opaque;
    }
  | { readonly type: "call_op"; readonly id: number; readonly call: string; readonly op: "note" | "end"; readonly text?: string }
  | { readonly type: "call_answer"; readonly call: string; readonly ask: number; readonly text: string; readonly chosen?: string }
  | { readonly type: "call_ack"; readonly call: string; readonly refused?: string }
  | { readonly type: "call_get"; readonly id: number; readonly call: string; readonly piece: number; readonly offset: number }
  | { readonly type: "heads_get"; readonly from: number }
  | { readonly type: "peer_ack"; readonly from: Opaque; readonly id: Opaque; readonly outcome: PeerAckOutcome }
  | { readonly type: "peer_ready"; readonly id: number; readonly to: Opaque }
  | { readonly type: "peer_put"; readonly id: number; readonly to: Opaque; readonly item: Opaque }
  | PeerStateFrame
  | PeerListFrame
  | PeerSnapshotFrame;
/** The runtime's frames of the route between two people's Sylos (rules 77 and 78). */
export type PeerToRelayFrame = Extract<ToRelayFrame, { readonly type: `peer_${string}` }>;
/** The relay's frames of the route (rules 77 and 78). */
export type PeerToHomeFrame = Extract<ToHomeFrame, { readonly type: `peer_${string}` }>;
export type Direction = "to_home" | "to_relay";
/** The relay's phase of a tunnel (rule 3): before it accepts a `home_hello`, and after. */
export type TunnelPhase = "hello" | "open";

export type CheckedRelayFrame<Frame> = { readonly ok: true; readonly frame: Frame } | { readonly ok: false; readonly code: RelayFrameCode };

/**
 * Checks a relay frame of `direction` on a tunnel of `minor` (rule 2's order). `phase` is the relay's phase, given only where the relay reads a
 * frame from the runtime: before an accepted `home_hello` it takes only `home_hello` and `ping` (`hello_required`), after it no `home_hello`
 * (`hello_repeated`).
 */
export function checkRelayFrame(direction: "to_relay", minor: number, text: string, phase: TunnelPhase): CheckedRelayFrame<ToRelayFrame>;
export function checkRelayFrame(direction: "to_home", minor: number, text: string): CheckedRelayFrame<ToHomeFrame>;
export function checkRelayFrame(direction: Direction, minor: number, text: string, phase?: TunnelPhase): CheckedRelayFrame<ToHomeFrame | ToRelayFrame>;
export function checkRelayFrame(direction: Direction, minor: number, text: string, phase?: TunnelPhase): CheckedRelayFrame<ToHomeFrame | ToRelayFrame> {
  if (text.length > MAX_RELAY_FRAME_BYTES || (text.length * 3 > MAX_RELAY_FRAME_BYTES && utf8Length(text) > MAX_RELAY_FRAME_BYTES)) {
    return { ok: false, code: "frame_too_large" };
  }
  const json = parseStrictJson(text);
  if (!json.ok || typeof json.value !== "object" || json.value === null || Array.isArray(json.value)) {
    return { ok: false, code: "malformed" };
  }
  const { v, ...members } = json.value as Record<string, unknown>;
  if (v !== 1) {
    return { ok: false, code: "unsupported_version" };
  }
  // A type of a later minor than the tunnel's is one its tables don't hold (rule 39).
  const table = tableOf(direction, members.type);
  if (table === undefined || (table.type ?? 0) > minor) {
    return { ok: false, code: "unknown_frame" };
  }
  // From 1.10 a computer that can't make its hello reads the chain first (rule 68): heads are public and identity-signed.
  if (phase === "hello" && members.type !== "home_hello" && members.type !== "ping" && members.type !== "heads_get") {
    return { ok: false, code: "hello_required" };
  }
  if (phase === "open" && members.type === "home_hello") {
    return { ok: false, code: "hello_repeated" };
  }
  return checkMembers(table, members, minor);
}

/** Rule 2's last step: the members but `v` and `type` against the type's table; the table checked every member, so the frame is of its type. */
function checkMembers(table: Table, members: Readonly<Record<string, unknown>>, minor: number): CheckedRelayFrame<ToHomeFrame | ToRelayFrame> {
  const { type: _, ...rest } = members;
  const taken = takes(table, rest, minor) && (members.type !== "gateway_request" || withinRole(rest)) && peerShaped(members.type, rest);
  return taken ? { ok: true, frame: members as ToHomeFrame | ToRelayFrame } : { ok: false, code: "invalid_frame" };
}

/**
 * The wire text of a relay frame for a tunnel of `minor`, `v` and `type` first. Throws for a frame its own table refuses at that minor, which
 * only a bug sends: a sender looks at the tunnel's minor before it sends a type or a member a later minor brought.
 */
export function encodeRelayFrame(direction: Direction, frame: ToHomeFrame | ToRelayFrame, minor = HOME_SPEC_MINOR): string {
  const { type, ...members } = frame as { readonly type: string } & Record<string, unknown>;
  const table = tableOf(direction, type);
  if (table === undefined || (table.type ?? 0) > minor || !takes(table, members, minor) || !peerShaped(type, members)) {
    throw new Error(`not a relay frame of its direction: ${frame.type}`);
  }
  const text = JSON.stringify({ v: 1, ...frame });
  if (utf8Length(text) > MAX_RELAY_FRAME_BYTES) {
    throw new Error("a relay frame past its limit");
  }
  return text;
}

export type CheckedDataMessage =
  | { readonly ok: true; readonly kind: number; readonly number: number; readonly payload: Uint8Array }
  | { readonly ok: false; readonly code: "invalid_data" | "unknown_data" };

/**
 * Reads a data message (rule 9; kind 3 from 1.8, kind 4 from 1.9): shorter than 6 bytes, longer than 1048576, or a channel message whose payload passes 65535 bytes is
 * `invalid_data`; a kind this minor doesn't know is `unknown_data`, which a receiver drops so a later minor may add kinds. Neither closes the
 * tunnel. The payload is a view of `bytes`, not a copy.
 */
export function checkDataMessage(bytes: Uint8Array): CheckedDataMessage {
  if (bytes.length < DATA_HEADER_BYTES + 1 || bytes.length > MAX_DATA_MESSAGE_BYTES) {
    return { ok: false, code: "invalid_data" };
  }
  const kind = bytes[0] as number;
  if (kind !== DATA_CHANNEL && kind !== DATA_GATEWAY && kind !== DATA_MOVE && kind !== DATA_CALL) {
    return { ok: false, code: "unknown_data" };
  }
  if (kind === DATA_CHANNEL && bytes.length - DATA_HEADER_BYTES > MAX_CHANNEL_PAYLOAD_BYTES) {
    return { ok: false, code: "invalid_data" };
  }
  const number = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(1, false);
  return { ok: true, kind, number, payload: bytes.subarray(DATA_HEADER_BYTES) };
}

/** A data message of `kind` and `number` carrying `payload` (rule 9). */
export function dataMessage(kind: number, numbered: number, payload: Uint8Array): Uint8Array {
  const bytes = new Uint8Array(DATA_HEADER_BYTES + payload.length);
  bytes[0] = kind;
  new DataView(bytes.buffer).setUint32(1, numbered, false);
  bytes.set(payload, DATA_HEADER_BYTES);
  return bytes;
}
