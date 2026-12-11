// Your Sylo on the person's own computer, as a client and the relay say it (the client protocol, rules 946 to 963; the home spec): the frames a
// relay takes from a client's connection and sends it, the home's online state, and the `home` a relay's `welcome` and a computer's `devices`
// carry. A relay holds no key and no data of the person's: it carries a channel's messages end to end, opaque to it, keeps a sealed mailbox
// while the computer is away, and tells whether the computer can be reached. This file is what the frames, the relay and the clients share.
//
// A channel's messages, a mailbox item, its intent and its keys are content: opaque to the relay, never logged (rule 963). A ticket is public
// and signed, and never logged either.
import * as z from "zod";
import { encodeBase64url } from "../base64url.ts";
import { decodeUtf8, encodeUtf8 } from "../json.ts";

/**
 * The minor that added your Sylo on a computer (rules 946 to 963): the relay's `welcome` with `home`, `channel_open`, `channel_data`,
 * `channel_close` and `mailbox_put` from a client, and `channel_data`, `channel_closed`, `home_state`, `home_ticket`, `mailbox_held`,
 * `delivered`, `mailbox_refused` and `home_moved` to one, and `home` in `devices`. A connection below it carries none of them, and on a home
 * account is refused `home_update_needed` (rule 957). This number, `PROTOCOL_MINOR` and the spec are all a renumbering touches; clients raise
 * `PROTOCOL_MINOR` to it once they speak a channel.
 */
export const HOME_MINOR = 111;

/** The home's online state (rule 951; the home spec, rule 19). A state a client doesn't know is shown as `offline`. */
export const homeStates = ["online", "starting", "updating", "asleep", "failing", "offline", "leaving"] as const;
export type HomeState = (typeof homeStates)[number];

/**
 * Why a channel ended from the relay's or the computer's side (rule 949). A reason a client doesn't know is `ended`. `grant_ended` comes only on
 * the channel of the person's own Chrome, whose hands grant ended (rules 998 and 999): it forgets its link as on `box_end`.
 */
export const channelClosedReasons = [
  "home_offline",
  "home_restarted",
  "restarting",
  "too_many_channels",
  "over_limit",
  "refused",
  "ended",
  "grant_ended",
] as const;
export type ChannelClosedReason = (typeof channelClosedReasons)[number];

/** The longest first handshake message, in base64url (rule 949): 1024 characters. */
export const MAX_HANDSHAKE_TEXT = 1024;
/** The longest channel message, in bytes and in base64url (rule 949): a Noise transport message of at most 65535 bytes. */
export const MAX_CHANNEL_MESSAGE_BYTES = 65_535;
export const MAX_CHANNEL_MESSAGE_TEXT = 87_380;
/** A mailbox item's, its one-turn intent's and its keys' longest base64url, and their bytes (rule 953). */
export const MAX_MAILBOX_ITEM_TEXT = 87_384;
export const MAX_MAILBOX_ITEM_BYTES = 65_536;
export const MAX_MAILBOX_INTENT_TEXT = 5464;
export const MAX_MAILBOX_KEYS_TEXT = 10_924;
/** A home ticket's longest base64url: 2048 bytes (the crypto objects spec, rule 268's limit, as the frame tables give it). */
export const MAX_TICKET_TEXT = 2732;

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const BASE64URL = /^[A-Za-z0-9_-]+$/;
const VALUE_TOKEN = /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/;
const id = z.string().max(64).regex(ID);
const time = z.int().min(0);
const opaque = (max: number) => z.string().min(1).max(max).regex(BASE64URL);
// A device's id, 16 bytes in base64url.
const deviceId = z.string().length(22).regex(BASE64URL);

/** The bytes base64url text of `length` characters holds, or undefined for a length no text without padding has. */
export function base64urlBytes(length: number): number | undefined {
  return length % 4 === 1 ? undefined : Math.floor((length * 3) / 4);
}

const channelMessage = opaque(MAX_CHANNEL_MESSAGE_TEXT).refine(
  (text) => (base64urlBytes(text.length) ?? Number.POSITIVE_INFINITY) <= MAX_CHANNEL_MESSAGE_BYTES,
  "at most 65535 bytes",
);

/** The home's state as a `welcome`, `home_state` and `devices` carry it. */
const stateMembers = { state: z.enum(homeStates), since: time };

/** A relay's `welcome`'s `home` (rule 947): the home device, its online state, and the newest ticket it took, absent while it took none. */
export const welcomeHomeSchema = z.strictObject({ device: deviceId, ...stateMembers, ticket: opaque(MAX_TICKET_TEXT).exactOptional() });
/** A computer's `devices`'s `home` (rule 952): the home device and its online state. */
export const devicesHomeSchema = z.strictObject({ device: deviceId, ...stateMembers });

/** A client opens a channel with its first handshake message (rule 949). */
export const channelOpenFrameSchema = z.strictObject({ type: z.literal("channel_open"), handshake: opaque(MAX_HANDSHAKE_TEXT) });
/** One handshake or transport message of the channel, whole, either way (rule 949). */
export const channelDataFrameSchema = z.strictObject({ type: z.literal("channel_data"), data: channelMessage });
/** The client ends its channel (rule 949). */
export const channelCloseFrameSchema = z.strictObject({ type: z.literal("channel_close") });
/** A full device leaves a message for the computer while it is away (rule 953). */
export const mailboxPutFrameSchema = z.strictObject({
  type: z.literal("mailbox_put"),
  clientMessageId: id,
  item: opaque(MAX_MAILBOX_ITEM_TEXT),
  intent: opaque(MAX_MAILBOX_INTENT_TEXT),
  keys: opaque(MAX_MAILBOX_KEYS_TEXT),
});

/** The channel ended from the other side (rule 949). */
export const channelClosedFrameSchema = z.strictObject({ type: z.literal("channel_closed"), reason: z.enum(channelClosedReasons) });
/** The home's online state, when a connection opens and on each change (rule 951). */
export const homeStateFrameSchema = z.strictObject({ type: z.literal("home_state"), ...stateMembers });
/** The newest home ticket the relay took (rule 948). */
export const homeTicketFrameSchema = z.strictObject({ type: z.literal("home_ticket"), ticket: opaque(MAX_TICKET_TEXT) });
/** The relay holds the message's item (rule 954): to the connection whose `mailbox_put` it answers. */
export const mailboxHeldFrameSchema = z.strictObject({ type: z.literal("mailbox_held"), clientMessageId: id });
/** The computer took the message (rule 954): to every connection. */
export const deliveredFrameSchema = z.strictObject({ type: z.literal("delivered"), clientMessageId: id });
/** The relay or the computer refused the message (rule 954). */
export const mailboxRefusedFrameSchema = z.strictObject({
  type: z.literal("mailbox_refused"),
  clientMessageId: id,
  code: z.string().max(48).regex(VALUE_TOKEN),
});
/** The Sylo moved, just before the server closes the connection with 1001 (rules 960 and 961): to `device`, or back to the cloud without it. */
export const homeMovedFrameSchema = z.strictObject({ type: z.literal("home_moved"), device: deviceId.exactOptional() });

/**
 * What a client puts in its `hello.client`, before any `+acts-first`, to say it shows the Sylo back in the cloud (rule 997), such as
 * `sylo-app/1.4.0+home-back+acts-first`. No minor carries it: a server sends `home_back` only to a connection that said it.
 */
export const HOME_BACK_MARK = "+home-back";
/** Whether a `hello.client` carries `HOME_BACK_MARK` as one of its marks. */
export function declaresHomeBack(client: string | undefined): boolean {
  return client !== undefined && client.length <= 64 && client.split("+").slice(1).includes(HOME_BACK_MARK.slice(1));
}
/**
 * The Sylo came back to the cloud from a computer (rule 997): `from`, when the package it took was made. With `home_back_counts`, that package's id
 * and how many records and blobs are left to put back and set aside, the two always together. With `home_back_partial`, `partial` when it took a
 * late package's records alone beside a Sylo that ran meanwhile, which no computer takes as its whole copy.
 */
export const homeBackFrameSchema = z
  .strictObject({
    type: z.literal("home_back"),
    from: z.int().min(0).exactOptional(),
    at: z.int().min(0),
    package: z.string().length(22).regex(BASE64URL).exactOptional(),
    left: z.int().min(0).exactOptional(),
    aside: z.int().min(0).exactOptional(),
    partial: z.literal(true).exactOptional(),
  })
  .refine((frame) => (frame.left === undefined) === (frame.aside === undefined) && (frame.package === undefined || frame.left !== undefined), {
    message: "a home_back's left and aside come together, and its package only with them",
  })
  .refine((frame) => frame.partial === undefined || frame.package !== undefined, { message: "a partial home_back names the package it took" });
export type HomeBackFrame = z.infer<typeof homeBackFrameSchema>;

/**
 * Where the move back stands at the cloud (rule 997, capability `home_back_progress`): `importing` its package, `putting_back` what the computer kept,
 * `done` once it let go of the hold.
 */
export const homeBackStages = ["importing", "putting_back", "done"] as const;
export type HomeBackStage = (typeof homeBackStages)[number];
/** Which package the cloud took (rule 997): the move's own, the one the relay was told of; another, older one; or none, starting with nothing. */
export const homeBackTaken = ["move", "other", "none"] as const;
export type HomeBackTaken = (typeof homeBackTaken)[number];
/** The scopes the put-back asks a device's sub-intent for (rule 996): a session names only `core` and `conversation`. */
export const homeBackAskedScopes = ["connectors", "files", "profile", "workspace"] as const;
/**
 * The cloud's steps of a move back (rule 997, capability `home_back_progress`): stages and counts alone, nothing of the person's. `at` is when it
 * pinned the head; `taken`, `left` and `aside` come together from `putting_back` on; `asked`, the scopes it waits on a device for, only while it
 * puts back; `retrying`, that its last step didn't reach the backend and it tries again by itself, only before `done`.
 */
export const homeBackProgressFrameSchema = z
  .strictObject({
    type: z.literal("home_back_progress"),
    stage: z.enum(homeBackStages),
    at: z.int().min(0),
    taken: z.enum(homeBackTaken).exactOptional(),
    left: z.int().min(0).exactOptional(),
    aside: z.int().min(0).exactOptional(),
    asked: z.array(z.enum(homeBackAskedScopes)).min(1).max(homeBackAskedScopes.length).exactOptional(),
    retrying: z.literal(true).exactOptional(),
  })
  .refine(
    (frame) => {
      const counted = frame.taken !== undefined;
      return counted === (frame.stage !== "importing") && counted === (frame.left !== undefined) && counted === (frame.aside !== undefined);
    },
    { message: "a home_back_progress's taken, left and aside come together, from putting_back on" },
  )
  .refine((frame) => frame.asked === undefined || frame.stage === "putting_back", { message: "a home_back_progress asks only while it puts back" })
  .refine((frame) => frame.stage !== "done" || frame.retrying === undefined, { message: "a done home_back_progress retries nothing" })
  .refine((frame) => frame.asked === undefined || new Set(frame.asked).size === frame.asked.length, { message: "each scope asked once" });
export type HomeBackProgressFrame = z.infer<typeof homeBackProgressFrameSchema>;
export const HOME_BACK_SERVER_TYPES = ["home_back", "home_back_progress"] as const;

/** The longest move statement, and manifest, in base64url (rules 958 and 959; the frame tables). */
export const MAX_MOVE_STATEMENT_TEXT = 2732;
export const MAX_MOVE_MANIFEST_TEXT = 87_384;
// A move statement's id, 32 bytes in base64url.
const moveId = z.string().length(43).regex(BASE64URL);

/** The computer that will host begins the move with a move statement its own presence key signed (rule 958). */
export const homeMoveBeginFrameSchema = z.strictObject({ type: z.literal("home_move_begin"), statement: opaque(MAX_MOVE_STATEMENT_TEXT) });
/** The device that began a move ends it before its commit (rule 959). */
export const homeMoveAbortFrameSchema = z.strictObject({ type: z.literal("home_move_abort"), move: moveId });
/** Where a move to a computer stands (rules 958 and 959): `move` absent exactly with `refused`, `to` only with `moving`, `manifest` and `storage` exactly with `ready`. */
export const homeMoveFrameSchema = z
  .strictObject({
    type: z.literal("home_move"),
    state: z.enum(["moving", "ready", "aborted", "refused"]),
    move: moveId.exactOptional(),
    to: deviceId.exactOptional(),
    manifest: opaque(MAX_MOVE_MANIFEST_TEXT).exactOptional(),
    storage: z.int().min(1).exactOptional(),
    code: z.string().max(48).regex(VALUE_TOKEN).exactOptional(),
  })
  .refine(
    (frame) =>
      (frame.move === undefined) === (frame.state === "refused") &&
      (frame.to === undefined || frame.state === "moving") &&
      (frame.manifest !== undefined) === (frame.state === "ready") &&
      (frame.storage !== undefined) === (frame.state === "ready") &&
      (frame.state === "refused" ? frame.code !== undefined : frame.code === undefined || frame.state === "aborted"),
    { message: "a home_move's members follow its state" },
  );
export type HomeMoveBeginFrame = z.infer<typeof homeMoveBeginFrameSchema>;
export type HomeMoveAbortFrame = z.infer<typeof homeMoveAbortFrameSchema>;
export type HomeMoveFrame = z.infer<typeof homeMoveFrameSchema>;
/** The move's frames, on a cloud Sylo's connection of `HOME_MINOR` or more (rules 958 and 959). */
export const HOME_MOVE_CLIENT_TYPES = ["home_move_begin", "home_move_abort"] as const;
export const HOME_MOVE_SERVER_TYPES = ["home_move"] as const;

export type WelcomeHome = z.infer<typeof welcomeHomeSchema>;
export type DevicesHome = z.infer<typeof devicesHomeSchema>;
export type ChannelOpenFrame = z.infer<typeof channelOpenFrameSchema>;
export type ChannelDataFrame = z.infer<typeof channelDataFrameSchema>;
export type ChannelCloseFrame = z.infer<typeof channelCloseFrameSchema>;
export type MailboxPutFrame = z.infer<typeof mailboxPutFrameSchema>;
export type ChannelClosedFrame = z.infer<typeof channelClosedFrameSchema>;
export type HomeStateFrame = z.infer<typeof homeStateFrameSchema>;
export type HomeTicketFrame = z.infer<typeof homeTicketFrameSchema>;
export type MailboxHeldFrame = z.infer<typeof mailboxHeldFrameSchema>;
export type DeliveredFrame = z.infer<typeof deliveredFrameSchema>;
export type MailboxRefusedFrame = z.infer<typeof mailboxRefusedFrameSchema>;
export type HomeMovedFrame = z.infer<typeof homeMovedFrameSchema>;

/** The frames of this section, by who sends them. `channel_data` goes both ways. */
export const HOME_CLIENT_TYPES = ["channel_open", "channel_data", "channel_close", "mailbox_put"] as const;
export const HOME_SERVER_TYPES = [
  "channel_data",
  "channel_closed",
  "home_state",
  "home_ticket",
  "mailbox_held",
  "delivered",
  "mailbox_refused",
  "home_moved",
] as const;

/**
 * The minor that added a browser companion's way to a Sylo on the person's computer (rules 967 and 968): `heads_get` and `heads`, the
 * account's chain read from the server a browser is connected to, which checks every head itself against the pin its transfer gave it.
 * This number, `PROTOCOL_MINOR` and the spec are all a renumbering touches.
 */
export const HOME_COMPANION_MINOR = 114;
/** The most heads one `heads` frame carries, and the longest one's base64url: a head's 2097152 bytes (rule 967). */
export const MAX_HEADS = 64;
export const MAX_HEAD_TEXT = 2_796_204;
/** A connection asks for the account's chain from `from` on (rule 967). */
export const headsGetFrameSchema = z.strictObject({ type: z.literal("heads_get"), requestId: id, from: z.int().min(0) });
/** The account's signed heads from the asked `seq` on, in order, and whether more follow (rule 967). */
export const headsFrameSchema = z.strictObject({
  type: z.literal("heads"),
  requestId: id,
  heads: z.array(opaque(MAX_HEAD_TEXT)).max(MAX_HEADS),
  more: z.boolean(),
});
export type HeadsGetFrame = z.infer<typeof headsGetFrameSchema>;
export type HeadsFrame = z.infer<typeof headsFrameSchema>;
/** The base64url a `heads` frame's heads hold together, at most: what one frame carries with room to spare (rule 1). */
const HEADS_FRAME_TEXT = 2_000_000;

/**
 * The `heads` answer to `heads_get` from a server's pinned chain, `chain` the account's heads from the genesis (none before any): those from
 * `from` on, in order, at most 64 and no more than one frame carries, but always the first of them, and whether more follow (rule 967).
 */
export function headsAnswer(chain: readonly Uint8Array[] | undefined, requestId: string, from: number): HeadsFrame {
  const all = chain ?? [];
  const heads: string[] = [];
  let size = 0;
  for (let seq = from; seq < all.length && heads.length < MAX_HEADS; seq += 1) {
    const text = encodeBase64url(all[seq] ?? new Uint8Array());
    if (heads.length > 0 && size + text.length > HEADS_FRAME_TEXT) {
      break;
    }
    heads.push(text);
    size += text.length;
  }
  return { type: "heads", requestId, heads, more: from + heads.length < all.length };
}

export const HOME_COMPANION_CLIENT_TYPES = ["heads_get"] as const;
export const HOME_COMPANION_SERVER_TYPES = ["heads"] as const;

/** What a relay takes from a client's connection (rule 947); every other client frame is refused `home_channel_required`. */
export const RELAY_TAKES: ReadonlySet<string> = new Set(["ping", ...HOME_CLIENT_TYPES, ...HOME_COMPANION_CLIENT_TYPES]);
/** What a relay sends a client's connection (rule 947). */
export const RELAY_SENDS: ReadonlySet<string> = new Set(["welcome", "error", "pong", ...HOME_SERVER_TYPES, ...HOME_COMPANION_SERVER_TYPES]);

/** What a relay answers in place of a frame it won't take (rules 947, 953 and 957), in the order it checks. */
export type RelayRefusal = "home_update_needed" | "home_channel_required" | "device_required";

/**
 * The roles of a connection to a relay: a full device's, a companion's, the person's own Chrome's under its hands grant (`box`, rule 998), or a
 * host's, which takes in a host's connection and a Chrome's whose token names no grant (rule 957).
 */
export type RelayRole = "client" | "companion" | "box" | "host";

/**
 * Why a relay refuses a frame of `type` on a connection of `role` that speaks `minor` (for a `hello`, the minor it names), or undefined when
 * it takes it: a host's connection, and a `hello` below `HOME_MINOR`, are `home_update_needed` and closed (rule 957); a frame but those rule
 * 947 lists, `heads_get` below `HOME_COMPANION_MINOR` among them, is `home_channel_required`, the connection staying open; and a companion's
 * or a Chrome's `mailbox_put` is `device_required`, since neither signs an intent (rules 953 and 998).
 */
export function relayRefusal(role: RelayRole, minor: number, type: string): RelayRefusal | undefined {
  if (role === "host" || (type === "hello" && minor < HOME_MINOR)) {
    return "home_update_needed";
  }
  if (type === "hello") {
    return undefined;
  }
  if (!RELAY_TAKES.has(type) || (type === "heads_get" && minor < HOME_COMPANION_MINOR)) {
    return "home_channel_required";
  }
  return (role === "companion" || role === "box") && type === "mailbox_put" ? "device_required" : undefined;
}

/**
 * The person's records and blobs through the channel (rule 956): a device asks its computer for one of the backend's record routes, the
 * computer answers as that route would. Both frames travel only inside a channel, as frames of the inner connection, and are content (rule
 * 963). A body or an answer over `RECORD_PART_BYTES` goes in parts of that size, each carrying `part` (from 0) and `parts`.
 */
export const RECORD_PART_BYTES = 1_048_576;
/** The most parts a record body or answer has (rule 956): a blob's 64 MB. */
export const MAX_RECORD_PARTS = 64;
/** The longest base64url of one part: 1048576 bytes. */
export const MAX_RECORD_BODY_TEXT = 1_398_104;
/** The longest record frame (client protocol rule 1). */
export const MAX_RECORD_FRAME_BYTES = 1_500_000;
export const recordMethods = ["GET", "POST", "PUT", "DELETE"] as const;
export type RecordMethod = (typeof recordMethods)[number];
/** What a computer answers a write that would leave its disk with less than 1 GB free (rule 956; the home spec, rule 36), with status 507. */
export const DISK_FULL = "disk_full";
export const DISK_FULL_STATUS = 507;

const recordBody = z
  .string()
  .max(MAX_RECORD_BODY_TEXT)
  .regex(/^[A-Za-z0-9_-]*$/);
const partMembers = { part: z.int().min(0).exactOptional(), parts: z.int().min(2).max(MAX_RECORD_PARTS).exactOptional() };
const partsAgree = (frame: { readonly part?: number; readonly parts?: number }): boolean =>
  (frame.part === undefined) === (frame.parts === undefined) && (frame.part === undefined || frame.parts === undefined || frame.part < frame.parts);

/** A device asks its computer for one of rule 956's routes, with the request proof exactly for a write. */
export const recordRequestFrameSchema = z
  .strictObject({
    type: z.literal("record_request"),
    requestId: id,
    method: z.enum(recordMethods),
    target: z.string().min(1).max(512),
    proof: opaque(MAX_TICKET_TEXT).exactOptional(),
    body: recordBody.exactOptional(),
    ...partMembers,
  })
  .refine(partsAgree, { message: "part and parts together, part below parts" })
  .refine((frame) => (frame.method === "GET") === (frame.proof === undefined), { message: "a proof exactly for a write" });
/** The computer's answer, as the backend's route would answer it (rule 956). */
export const recordAnswerFrameSchema = z
  .strictObject({ type: z.literal("record_answer"), requestId: id, status: z.int().min(200).max(599), body: recordBody.exactOptional(), ...partMembers })
  .refine(partsAgree, { message: "part and parts together, part below parts" });

export type RecordRequestFrame = z.infer<typeof recordRequestFrameSchema>;
/** The record frames, which travel only inside a channel, on an inner connection of `HOME_MINOR` or more (rule 956). */
export const HOME_RECORD_CLIENT_TYPES = ["record_request"] as const;
export const HOME_RECORD_SERVER_TYPES = ["record_answer"] as const;
export type RecordAnswerFrame = z.infer<typeof recordAnswerFrameSchema>;

/**
 * The plaintext of a channel (the home spec, rule 17): every transport message after the initiator's channel proof opens to a flags byte and
 * a fragment, bit 0 of the flags marking the last fragment of an inner frame; the fragments of consecutive plaintexts, joined, are the UTF-8
 * text of one frame of this protocol, or, with bit 1 set on every fragment of the frame, the bytes of one binary message of the inner
 * connection (a data plane part, whole as the cloud path carries it).
 */
const LAST_FRAGMENT = 0x01;
const BINARY_FRAGMENT = 0x02;
const KNOWN_FLAGS = LAST_FRAGMENT | BINARY_FRAGMENT;
/** The longest fragment a sender puts in one transport message: its 65535 bytes less the tag and the flags byte. */
export const MAX_FRAGMENT_BYTES = 65_518;
/** The longest inner frame (rule 1): a receiver ends the channel on one longer, before it holds more of it. */
export const MAX_INNER_FRAME_BYTES = 2_359_296;
/** Why a receiver ends a channel on its plaintexts (the home spec, rule 17). */
export type FragmentRefusal = "bad_fragment" | "frame_too_large";

/** The plaintexts that carry `text` as one inner frame: fragments of at most `MAX_FRAGMENT_BYTES`, the last one marked. */
export function cutFrame(text: string): Uint8Array[] {
  return cutBytes(encodeUtf8(text), 0);
}

/** The plaintexts that carry one binary message of the inner connection, every fragment marked binary. */
export function cutBinary(bytes: Uint8Array): Uint8Array[] {
  return cutBytes(bytes, BINARY_FRAGMENT);
}

function cutBytes(bytes: Uint8Array, kind: number): Uint8Array[] {
  const plaintexts: Uint8Array[] = [];
  let offset = 0;
  do {
    const end = Math.min(bytes.length, offset + MAX_FRAGMENT_BYTES);
    const plaintext = new Uint8Array(1 + end - offset);
    plaintext[0] = kind | (end === bytes.length ? LAST_FRAGMENT : 0);
    plaintext.set(bytes.subarray(offset, end), 1);
    plaintexts.push(plaintext);
    offset = end;
  } while (offset < bytes.length);
  return plaintexts;
}

/** One channel's plaintexts read in order into inner frames (operation `read_fragments`). A refusal ends the channel: read nothing after it. */
export class FragmentReader {
  #parts: Uint8Array[] = [];
  #size = 0;
  #binary: boolean | undefined;

  /** The bytes of a frame not yet ended. */
  get pending(): number {
    return this.#size;
  }

  /** Takes the next plaintext: the frame it ends, if it ends one, or why the channel ends. */
  take(
    plaintext: Uint8Array,
  ): { readonly ok: true; readonly frame?: string; readonly binary?: Uint8Array } | { readonly ok: false; readonly code: FragmentRefusal } {
    const [flags] = plaintext;
    if (flags === undefined || (flags & ~KNOWN_FLAGS) !== 0 || ((flags & LAST_FRAGMENT) === 0 && plaintext.length === 1)) {
      return { ok: false, code: "bad_fragment" };
    }
    // one frame is all text or all binary: a fragment of the other kind inside it is no frame
    const binary = (flags & BINARY_FRAGMENT) !== 0;
    if (this.#binary !== undefined && this.#binary !== binary) {
      return { ok: false, code: "bad_fragment" };
    }
    this.#binary = binary;
    this.#size += plaintext.length - 1;
    if (this.#size > MAX_INNER_FRAME_BYTES) {
      return { ok: false, code: "frame_too_large" };
    }
    this.#parts.push(plaintext.subarray(1));
    if ((flags & LAST_FRAGMENT) === 0) {
      return { ok: true };
    }
    const joined = new Uint8Array(this.#size);
    let offset = 0;
    for (const part of this.#parts) {
      joined.set(part, offset);
      offset += part.length;
    }
    this.#parts = [];
    this.#size = 0;
    this.#binary = undefined;
    if (binary) {
      return { ok: true, binary: joined };
    }
    // the bytes are joined before they are read, so a code point cut between fragments is whole again; bytes that aren't UTF-8 are no frame
    const frame = decodeUtf8(joined);
    return frame === undefined ? { ok: false, code: "bad_fragment" } : { ok: true, frame };
  }
}

/** `plaintexts`, one channel's in order, read as inner frames: the frames they end and the bytes still waiting, or the first refusal. */
export function readFragments(
  plaintexts: readonly Uint8Array[],
): { readonly ok: true; readonly frames: readonly string[]; readonly pending: number } | { readonly ok: false; readonly code: FragmentRefusal } {
  const reader = new FragmentReader();
  const frames: string[] = [];
  for (const plaintext of plaintexts) {
    const taken = reader.take(plaintext);
    if (!taken.ok) {
      return taken;
    }
    if (taken.frame !== undefined) {
      frames.push(taken.frame);
    }
  }
  return { ok: true, frames, pending: reader.pending };
}

/** A channel's number, or `rest` for everything that isn't one channel's: a gateway request and its body, an acknowledgement, a move's frames. */
export type PaceLane = number | "rest";

/** The time as a side keeps it: this package has no timers of its own to call, as it runs on Workers, Node and phones alike. */
export interface PaceClock {
  now(): number;
  /** Calls `go` after `ms`; the answer cancels it. */
  after(ms: number, go: () => void): () => void;
}

/** What one side lets itself send: in a second, at once, and on one channel in a second. */
export interface PaceLimits {
  readonly messagesPerSecond: number;
  readonly messagesAtOnce: number;
  readonly channelBytesPerSecond: number;
}

class Bucket {
  readonly #rate: number;
  readonly #most: number;
  #level: number;
  #at: number;

  constructor(rate: number, most: number, now: number) {
    this.#rate = rate;
    this.#most = most;
    this.#level = most;
    this.#at = now;
  }

  /** The milliseconds until `amount` can be taken. Past the bucket's size it asks for a full bucket, so a message that is too big still goes in the end. */
  wait(amount: number, now: number): number {
    this.#level = Math.min(this.#most, this.#level + (Math.max(0, now - this.#at) * this.#rate) / 1000);
    this.#at = now;
    const short = Math.min(amount, this.#most) - this.#level;
    return short <= 0 ? 0 : (short * 1000) / this.#rate;
  }

  take(amount: number): void {
    this.#level -= amount;
  }
}

interface Waiting {
  readonly bytes: number;
  readonly go: () => void;
}

/**
 * What one side sends on the way to the relay (the home spec, rule 33), kept to the relay's limits, because a message past them is dropped there and a channel
 * opens strictly in order: one dropped message makes every later one unreadable and ends the channel. A burst waits here in order and goes as fast as the limits
 * allow; under them nothing waits. Each channel keeps its own line, so one large sync holds back no other device and no model call.
 */
export class SendPace {
  readonly #clock: PaceClock;
  readonly #limits: PaceLimits;
  readonly #lanes = new Map<PaceLane, Waiting[]>();
  readonly #messages: Bucket;
  readonly #channels = new Map<number, Bucket>();
  #cancel: (() => void) | undefined;

  constructor(clock: PaceClock, limits: PaceLimits) {
    this.#clock = clock;
    this.#limits = limits;
    this.#messages = new Bucket(limits.messagesPerSecond, limits.messagesAtOnce, clock.now());
  }

  /** Sends through `go`, at once when the limits allow, and otherwise after what is ahead of it in its lane. */
  send(lane: PaceLane, bytes: number, go: () => void): void {
    const waiting = this.#lanes.get(lane);
    if (waiting === undefined) {
      this.#lanes.set(lane, [{ bytes, go }]);
    } else {
      waiting.push({ bytes, go });
    }
    this.#pump();
  }

  /** A channel ended: its share is forgotten once its line has gone. */
  forget(channel: number): void {
    if (!this.#lanes.has(channel)) {
      this.#channels.delete(channel);
    }
  }

  /** The way out went: what waited is gone with it, as what was on its way would be. */
  clear(): void {
    this.#lanes.clear();
    this.#channels.clear();
    this.#stopTimer();
  }

  /** The side is closing: all that waits goes now, in each line's order, as nothing comes after it to break. */
  flush(): void {
    this.#stopTimer();
    for (const [lane, waiting] of [...this.#lanes]) {
      this.#lanes.delete(lane);
      for (const next of waiting) {
        next.go();
      }
    }
  }

  #stopTimer(): void {
    this.#cancel?.();
    this.#cancel = undefined;
  }

  /**
   * One from each lane in turn while the limits allow, then a timer for the soonest that can go next. A lane that sent goes to the back of the line, which this
   * walk reaches again, so a lane with thousands waiting takes turns with one that has a few.
   */
  #pump(): void {
    this.#stopTimer();
    const now = this.#clock.now();
    let soonest = Number.POSITIVE_INFINITY;
    for (const [lane, waiting] of this.#lanes) {
      const next = waiting[0];
      if (next === undefined) {
        this.#lanes.delete(lane);
        continue;
      }
      const wait = this.#waitFor(lane, next.bytes, now);
      if (wait > 0) {
        soonest = Math.min(soonest, wait);
        continue;
      }
      this.#take(lane, next.bytes);
      waiting.shift();
      this.#lanes.delete(lane);
      if (waiting.length > 0) {
        this.#lanes.set(lane, waiting);
      }
      next.go();
    }
    if (soonest !== Number.POSITIVE_INFINITY) {
      this.#cancel = this.#clock.after(Math.ceil(soonest), () => {
        this.#cancel = undefined;
        this.#pump();
      });
    }
  }

  #waitFor(lane: PaceLane, bytes: number, now: number): number {
    const messages = this.#messages.wait(1, now);
    return lane === "rest" ? messages : Math.max(messages, this.#shareOf(lane, now).wait(bytes, now));
  }

  #take(lane: PaceLane, bytes: number): void {
    this.#messages.take(1);
    if (lane !== "rest") {
      this.#channels.get(lane)?.take(bytes);
    }
  }

  #shareOf(channel: number, now: number): Bucket {
    let share = this.#channels.get(channel);
    if (share === undefined) {
      share = new Bucket(this.#limits.channelBytesPerSecond, this.#limits.channelBytesPerSecond, now);
      this.#channels.set(channel, share);
    }
    return share;
  }
}
