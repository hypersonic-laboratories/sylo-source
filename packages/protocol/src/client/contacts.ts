// The blocked, muted and contacts lists a person's Sylo keeps, and a `hello` between two Sylos (client protocol rules 1112 to 1115, capability `contacts`; the people
// spec, rules 35 to 45). The lists hold account ids and a contact's pin, which is public key values a full device signed; no frame here holds a word of the person's or
// of anyone else's, and none is sent to a companion's connection. A `hello` is the one kind of item of this version: it has no body and is no message.
import * as z from "zod";

export const CONTACTS_CLIENT_TYPES = ["contacts_get", "contacts_set", "peer_send", "peer_items_get"] as const;
export const CONTACTS_SERVER_TYPES = ["contacts", "contacts_page", "contacts_result", "peer_result", "peer_item", "peer_items"] as const;

/** The three lists (the people spec, rule 45). */
export const contactLists = ["blocked", "muted", "contacts"] as const;
export type ContactList = (typeof contactLists)[number];
/** The most entries a list holds (the people spec, rule 45). */
export const MAX_LIST_ENTRIES = 5000;
/** The most contacts whose state is not `ok` that one `contacts` frame names (rule 1112). */
export const MAX_CONTACTS_WAITING = 200;
/** The most test pairs' accounts one `contacts` frame names (rule 1112; the backend API spec, rule 207). */
export const MAX_TEST_PEERS = 64;
/** The highest `limit` of a `contacts_get`, and the most entries of a `contacts_page` (rule 1112). */
export const MAX_CONTACTS_PAGE = 200;
/** The longest contact pin, in bytes (the crypto objects spec, rule 349). */
export const MAX_PIN_BYTES = 2048;
/** The same in base64url characters. */
export const MAX_PIN_TEXT = Math.ceil((MAX_PIN_BYTES * 4) / 3);
/** The most `hello`s a `peer_items` lists (rule 1115; the people spec, rule 44). */
export const MAX_PEER_ITEMS = 50;
/** The kinds of item a device may ask its Sylo to send in this version (rule 1114; the people spec, rule 44). */
export const peerKinds = ["hello"] as const;
export type PeerKind = (typeof peerKinds)[number];

/** An account id: 32 bytes in base64url, 43 characters (rule 1112). */
const account = z
  .string()
  .length(43)
  .regex(/^[A-Za-z0-9_-]{43}$/u);
/** An item's id, or a line statement's: 16 or 32 bytes in base64url. */
const itemId = z
  .string()
  .length(22)
  .regex(/^[A-Za-z0-9_-]{22}$/u);
const BASE64URL = /^[A-Za-z0-9_-]+$/u;
const requestId = z
  .string()
  .max(64)
  .regex(/^[A-Za-z0-9_-]{1,64}$/u);
const time = z.int().min(0);
const count = z.int().min(0).max(MAX_LIST_ENTRIES);
const u32 = z
  .int()
  .min(0)
  .max(2 ** 32 - 1);
const pin = z.string().min(1).max(MAX_PIN_TEXT).regex(BASE64URL);

/** What a contact's state is (the people spec, rule 35): `ok`, or why nothing passes to or from it for now. */
export const contactStates = ["ok", "moved", "changed", "ahead"] as const;
export type ContactState = (typeof contactStates)[number];

/**
 * A contact whose state is not `ok` (rule 1112): `moved` or `changed`, or `ahead` with the number and the id of the line statement the server walked to past the pin, so
 * a full device signs the pin again there.
 */
const waitingContact = z.union([
  z.strictObject({ account, state: z.enum(["moved", "changed"]) }),
  z.strictObject({ account, state: z.literal("ahead"), n: u32, line: account }),
]);

/**
 * The lists as a connection's sync holds them (rule 1112): the size of each, the contacts that wait on a device, the epoch of the account's own newest card as the
 * server last read it, the accounts the deployment's test pairs pair with this one, how many items the server could open now with the key, and its not-opened count.
 */
export const contactsFrameSchema = z
  .strictObject({
    type: z.literal("contacts"),
    blocked: count,
    muted: count,
    contacts: count,
    waiting: z.array(waitingContact).max(MAX_CONTACTS_WAITING),
    card: u32.exactOptional(),
    testPeers: z.array(account).min(1).max(MAX_TEST_PEERS).exactOptional(),
    openable: z.int().min(0),
    notOpened: z.int().min(0),
  })
  .refine((frame) => new Set(frame.waiting.map((each) => each.account)).size === frame.waiting.length, { message: "each contact once" });

/** Reads a list by page (rule 1112): `after` is the last account id the client holds, absent for the first page. */
export const contactsGetFrameSchema = z.strictObject({
  type: z.literal("contacts_get"),
  list: z.enum(contactLists),
  limit: z.int().min(1).max(MAX_CONTACTS_PAGE),
  after: account.exactOptional(),
});

/** An entry of `blocked` or `muted` is an account; one of `contacts` carries its state and the pin a full device signed (the crypto objects spec, rule 349). */
const listEntry = z.union([z.strictObject({ account }), z.strictObject({ account, state: z.enum(contactStates), pin })]);

/** A page of a list (rule 1112), in increasing order of the account ids' bytes; `more` says whether others follow. */
export const contactsPageFrameSchema = z
  .strictObject({
    type: z.literal("contacts_page"),
    list: z.enum(contactLists),
    entries: z.array(listEntry).max(MAX_CONTACTS_PAGE),
    more: z.boolean(),
  })
  .refine((frame) => frame.entries.every((entry) => "pin" in entry === (frame.list === "contacts")), {
    message: "a pin with each contact, and with no other entry",
  });

/**
 * Adds an account to a list or takes it out (rule 1113): a `pin` with `add` to `contacts`, and with nothing else. `forget`, on a connection that speaks `requests`,
 * goes with `remove` from `contacts` alone: every record from and to the account is deleted with it.
 */
export const contactsSetFrameSchema = z
  .strictObject({
    type: z.literal("contacts_set"),
    requestId,
    list: z.enum(contactLists),
    op: z.enum(["add", "remove"]),
    account,
    pin: pin.exactOptional(),
    forget: z.literal(true).exactOptional(),
  })
  .refine((frame) => frame.forget === undefined || (frame.list === "contacts" && frame.op === "remove"), {
    path: ["forget"],
    message: "forget with a remove from contacts, and with nothing else",
  })
  .refine((frame) => (frame.pin !== undefined) === (frame.list === "contacts" && frame.op === "add"), {
    path: ["pin"],
    message: "a pin with an add to contacts, and with nothing else",
  });

/** Why a change to a list was refused (rule 1113). */
export const contactsRefusals = ["own_account", "list_full", "invalid_pin"] as const;
export type ContactsRefusal = (typeof contactsRefusals)[number];

/** The answer to a `contacts_set` (rule 1113): `ok`, or the code that refused it, with the crypto core's code as `detail` for a pin. */
export const contactsResultFrameSchema = z
  .strictObject({
    type: z.literal("contacts_result"),
    requestId,
    ok: z.literal(true).exactOptional(),
    code: z.enum(contactsRefusals).exactOptional(),
    detail: z
      .string()
      .regex(/^[a-z][a-z_]{0,47}$/u)
      .exactOptional(),
  })
  .refine((frame) => (frame.ok === undefined) !== (frame.code === undefined), { message: "ok or a code, exactly one" })
  .refine((frame) => frame.detail === undefined || frame.code === "invalid_pin", { path: ["detail"], message: "a detail with invalid_pin alone" });

/** A full device asks its own Sylo to send one item to a contact (rule 1114): a `hello` and no other kind in this version. */
export const peerSendFrameSchema = z.strictObject({ type: z.literal("peer_send"), requestId, kind: z.enum(peerKinds), to: account });

/**
 * What a send came to (rule 1114; the people spec, rule 42): `sent`, `waiting`, or the code that refused it. It says nothing of what the receiver did with the
 * item, which the server never learns.
 */
export const peerResults = [
  "sent",
  "waiting",
  "not_available",
  "restricted",
  "terms_required",
  "standing_unknown",
  "reach_limit",
  "send_limit",
  "no_contact",
  "contact_moved",
  "contact_changed",
  "no_keys",
  "no_card",
  "gone",
  "refused",
  "rate_limited",
  "full_device_required",
] as const;
export type PeerResult = (typeof peerResults)[number];

/** The answer to a `peer_send` (rule 1114): with `sent` and `waiting` it carries the item's id, and with nothing else. */
export const peerResultFrameSchema = z
  .strictObject({ type: z.literal("peer_result"), requestId, to: account, result: z.enum(peerResults), id: itemId.exactOptional() })
  .refine((frame) => (frame.id !== undefined) === (frame.result === "sent" || frame.result === "waiting"), {
    path: ["id"],
    message: "an id with sent and waiting, and with nothing else",
  });

/** What a kind looks like on the wire, a kind of a later version included (rule 1115): a client skips one it doesn't know. */
export const PEER_KIND = /^[a-z][a-z_]{0,31}$/u;

const cameItem = z.strictObject({ kind: z.string().regex(PEER_KIND), from: account, id: itemId, at: time, opened: time });

/** A `hello` that came (rule 1115): who sent it, which item, its own time and when the server opened it. Nothing of the signed item, which a `hello` has none of. */
export const peerItemFrameSchema = cameItem.extend({ type: z.literal("peer_item") });

/** Reads the newest `hello`s that came (rule 1115). */
export const peerItemsGetFrameSchema = z.strictObject({ type: z.literal("peer_items_get") });

/** The newest `hello`s, newest first (rule 1115); a web device is answered `full_device_required` and no items. */
export const peerItemsFrameSchema = z
  .strictObject({
    type: z.literal("peer_items"),
    items: z.array(cameItem).max(MAX_PEER_ITEMS).exactOptional(),
    code: z.literal("full_device_required").exactOptional(),
  })
  .refine((frame) => (frame.items === undefined) !== (frame.code === undefined), { message: "items or a code, exactly one" });

export type ContactsFrame = z.infer<typeof contactsFrameSchema>;
export type ContactsGetFrame = z.infer<typeof contactsGetFrameSchema>;
export type ContactsPageFrame = z.infer<typeof contactsPageFrameSchema>;
export type ContactsSetFrame = z.infer<typeof contactsSetFrameSchema>;
export type ContactsResultFrame = z.infer<typeof contactsResultFrameSchema>;
export type PeerSendFrame = z.infer<typeof peerSendFrameSchema>;
export type PeerResultFrame = z.infer<typeof peerResultFrameSchema>;
export type PeerItemFrame = z.infer<typeof peerItemFrameSchema>;
export type PeerItemsGetFrame = z.infer<typeof peerItemsGetFrameSchema>;
export type PeerItemsFrame = z.infer<typeof peerItemsFrameSchema>;
/** One `hello` as `peer_item` and `peer_items` tell it. */
export type CameItem = z.infer<typeof cameItem>;
