// What a to-do and a reminder made from a contact's card say of it (client protocol, rule 1173; the people spec, rule 71): the fixed words, and the id of the
// record the card is drawn from. The contact's words and name stay in that record, so nothing that reads a title or a reminder's text can meet them.
import * as z from "zod";

/** Why your Sylo asks for the `peers` secret, and what a device signed it for (rule 1170): to seal what waits to be sent, or to open what came. */
export const peersReasons = ["send", "open"] as const;
export type PeersReason = (typeof peersReasons)[number];

/** Whether a reason of an `intent_request` is one of the two that go with the scope `peers`, and with no other. */
export function isPeersReason(reason: string | undefined): reason is PeersReason {
  return peersReasons.some((each) => each === reason);
}

/** The title of a to-do, and the text of a reminder, made from a contact's card: always these English words. A client draws its own from the card it holds. */
export const REQUEST_TITLE = "A contact's request";

/** A record id (rule 1171): 16 bytes in base64url, 22 characters. */
export const REQUEST_ID = /^[A-Za-z0-9_-]{22}$/;

const account = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const itemId = z.string().regex(REQUEST_ID);
const time = z.int().min(0);
/** An item's body in base64url: at most the 60000 bytes the crypto core writes (the people spec, rule 64). */
const itemBody = z.string().max(80_000);
/** A signed item in base64url: at most the 61424 bytes one may be (the crypto objects spec, rule 351). It holds the words. */
const signedItem = z.base64url().min(1).max(81_899);

/** How an item that was sent came to its end, as far as this Sylo knows (the people spec, rules 66 and 73): nothing more of it is sealed or put. */
export const itemEnds = ["held", "gone", "failed", "ended"] as const;
export type ItemEnd = (typeof itemEnds)[number];

/**
 * An item of the person's own in a record: `at` and `exp` once it was sealed, and the signed item, or its body until it is sealed (rule 68), never both. The
 * signed item is what the newest envelope holds: kept as it was signed, since after a rotation of the person's keys their Sylo can't make it again. A record
 * sealed before this was kept has `at` and its body still.
 */
const sentItem = {
  id: itemId,
  at: time.exactOptional(),
  exp: time.exactOptional(),
  body: itemBody.exactOptional(),
  signed: signedItem.exactOptional(),
  end: z.enum(itemEnds).exactOptional(),
};
const bodyOrSigned = (item: { readonly body?: string; readonly signed?: string }): boolean => (item.body === undefined) !== (item.signed === undefined);

/** The states of a card the person sent (the people spec, rule 69). */
export const sentStates = ["sending", "sent", "answered", "expired", "withdrawn", "failed"] as const;
export type SentState = (typeof sentStates)[number];

/** The record of one `request` or `ask` the person sent, version 1, sealed under `core` as the kind `peer-item` (the people spec, rule 68). */
export const peerItemRecordSchema = z.strictObject({
  v: z.literal(1),
  way: z.literal("out"),
  made: time,
  account,
  item: z.strictObject({ ...sentItem, kind: z.enum(["request", "ask"]) }).refine(bodyOrSigned),
  state: z.enum(sentStates),
  closed: time.exactOptional(),
  /** The `seq` of the main chat's newest message when the record was written. */
  after: time,
  /** A `withdraw` of it, kept to be sent. */
  withdraw: z
    .strictObject({ ...sentItem, made: time })
    .refine(bodyOrSigned)
    .exactOptional(),
  /** The device's act that closed the card (client protocol, rule 1172). */
  opId: z.string().max(256).exactOptional(),
});
export type PeerItemRecord = z.infer<typeof peerItemRecordSchema>;
