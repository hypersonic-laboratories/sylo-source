// Requests and questions between two people (client protocol, rules 1170 to 1175, capability `requests`; the people spec, rules 64 to 73): the sealed record, the card
// drawn from it with its acts, and what a to-do and a reminder made from a card say of it: the fixed words, and the record's id. The contact's words and name stay
// in the record and its card, so nothing that reads a title, a reminder's text or a transcript can meet them.
import * as z from "zod";
import { utf8Length } from "../json.ts";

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

const CONTACT_CONNECTION = "contact-";

/**
 * What the action object of a message to a contact goes through, its `connection` (the commands spec, rule 280): the id of the contact's record behind a fixed start,
 * which no connected account's id has. A device tells such a message from an email by it, whatever the contact is called.
 */
export function contactConnection(contact: string): string {
  return CONTACT_CONNECTION + contact;
}

/** The id of the contact's record in such a `connection`; undefined for any other. */
export function contactOf(connection: string | undefined): string | undefined {
  return connection?.startsWith(CONTACT_CONNECTION) === true ? connection.slice(CONTACT_CONNECTION.length) : undefined;
}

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

/** The states of a card the person sent, and of one that came (the people spec, rule 69). */
export const sentStates = ["sending", "sent", "answered", "expired", "withdrawn", "failed"] as const;
export type SentState = (typeof sentStates)[number];
export const cameStates = ["open", "answered", "expired", "withdrawn", "closed"] as const;
export type CameState = (typeof cameStates)[number];
/** How far the person's own answer to a card got. */
export const answerStates = ["sending", "sent", "failed"] as const;
export type AnswerState = (typeof answerStates)[number];

const record = {
  v: z.literal(1),
  made: time,
  account,
  closed: time.exactOptional(),
  /** The `seq` of the main chat's newest message when the record was written. */
  after: time,
  /** The device's act that closed the card (client protocol, rule 1172). */
  opId: z.string().max(256).exactOptional(),
};

/** The record of one `request` or `ask` the person sent, with the answer that came to it as its sender signed it, and when it was opened. */
const sentRecord = z.strictObject({
  ...record,
  way: z.literal("out"),
  item: z.strictObject({ ...sentItem, kind: z.enum(["request", "ask"]) }).refine(bodyOrSigned),
  state: z.enum(sentStates),
  answer: z.strictObject({ id: itemId, made: time, signed: signedItem }).exactOptional(),
  /** A `withdraw` of it, kept to be sent. */
  withdraw: z
    .strictObject({ ...sentItem, made: time })
    .refine(bodyOrSigned)
    .exactOptional(),
});

/** The record of one `request` or `ask` that came, with the person's own answer to it, kept to be sent. */
const cameRecord = z.strictObject({
  ...record,
  way: z.literal("in"),
  item: z.strictObject({ id: itemId, kind: z.enum(["request", "ask"]), at: time, exp: time, signed: signedItem }),
  state: z.enum(cameStates),
  answer: z
    .strictObject({ ...sentItem, made: time, state: z.enum(answerStates) })
    .refine(bodyOrSigned)
    .exactOptional(),
});

/** A record of an item with words, version 1, sealed under `core` as the kind `peer-item` (the people spec, rule 68). */
export const peerItemRecordSchema = z.discriminatedUnion("way", [sentRecord, cameRecord]);
export type PeerItemRecord = z.infer<typeof peerItemRecordSchema>;
export type SentRecord = z.infer<typeof sentRecord>;
export type CameRecord = z.infer<typeof cameRecord>;

// The frames (rules 1171 to 1175). None is a message, and none is sent to a companion's connection or to one that doesn't speak `requests`.

export const REQUESTS_CLIENT_TYPES = ["request_act", "requests_get", "request_evidence_get"] as const;
export const REQUESTS_SERVER_TYPES = ["request_card", "request_answer", "request_gone", "request_result", "requests_end", "request_evidence"] as const;

/** The longest words of a card, and of an answer, in bytes of UTF-8 (rule 1171): what an item's body leaves for them. */
export const MAX_REQUEST_TEXT_BYTES = 59_991;
export const MAX_REQUEST_ANSWER_BYTES = 59_971;
/** The most cards a `requests_get` reads at once, and the number sent after a sync (rule 1174). */
export const MAX_REQUESTS_PAGE = 50;
/** The most record ids one `request_gone` names (rule 1171). */
export const MAX_REQUESTS_GONE = 200;
/** The most signed items a report carries: the one reported and the newest before it (rule 1174). */
export const MAX_REQUEST_EVIDENCE = 21;
/** The furthest ahead a reminder made from a card may be set (rule 1172). */
export const MAX_REQUEST_REMIND_MS = 366 * 86_400_000;

const wordsOf = (most: number) =>
  z
    .string()
    .min(1)
    .refine((text) => utf8Length(text) <= most, "too many bytes");
const opId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const requestId = opId;

/** The states of a card, each way together (rule 1171). */
export const requestStates = ["open", "sending", "sent", "answered", "expired", "withdrawn", "closed", "failed"] as const;
export type RequestState = (typeof requestStates)[number];
/** What an answer with no words says (the people spec, rule 64). */
export const requestDids = ["on_it", "seen"] as const;
export type RequestDid = (typeof requestDids)[number];

const cardAnswer = z
  .strictObject({
    did: z.enum(requestDids).exactOptional(),
    long: z.literal(true).exactOptional(),
    at: time,
    state: z.enum(answerStates).exactOptional(),
  })
  .refine((answer) => (answer.did === undefined) !== (answer.long === undefined), { message: "did or long, exactly one" });

/** One `request` or `ask` as it is now (rule 1171). It replaces the card the client holds of the same `id`. */
export const requestCardFrameSchema = z
  .strictObject({
    type: z.literal("request_card"),
    id: itemId,
    way: z.enum(["in", "out"]),
    account,
    kind: z.enum(["request", "ask", "other"]),
    made: time,
    after: time,
    at: time.exactOptional(),
    exp: time.exactOptional(),
    // A state of a later version reads as `closed`.
    state: z.union([
      z.enum(requestStates),
      z
        .string()
        .regex(/^[a-z][a-z_]{0,31}$/)
        .transform((): RequestState => "closed"),
    ]),
    text: wordsOf(MAX_REQUEST_TEXT_BYTES).exactOptional(),
    answer: cardAnswer.exactOptional(),
    folded: z.literal(true).exactOptional(),
    linked: z.enum(["todo", "reminder"]).exactOptional(),
    clock: z.literal(true).exactOptional(),
  })
  .refine((card) => (card.at === undefined) === (card.exp === undefined), { path: ["exp"], message: "at and exp, or neither" })
  .refine((card) => (card.text === undefined) === (card.kind === "other" || (card.way === "in" && card.state === "withdrawn")), {
    path: ["text"],
    message: "the words, but for a withdrawn card that came and for other",
  })
  .refine((card) => (card.answer !== undefined) === (card.state === "answered"), { path: ["answer"], message: "an answer exactly with answered" })
  .refine((card) => card.answer === undefined || (card.answer.state !== undefined) === (card.way === "in"), {
    path: ["answer", "state"],
    message: "how far the person's own answer got, on a card that came",
  })
  .refine((card) => card.clock === undefined || card.state === "sending", { path: ["clock"], message: "clock with sending alone" });

/** The words of an answer (rule 1171), at once after the `request_card` that says `long`. */
export const requestAnswerFrameSchema = z.strictObject({ type: z.literal("request_answer"), id: itemId, text: wordsOf(MAX_REQUEST_ANSWER_BYTES) });

/** Records the server holds no more (rule 1171). */
export const requestGoneFrameSchema = z.strictObject({ type: z.literal("request_gone"), ids: z.array(itemId).min(1).max(MAX_REQUESTS_GONE) });

/** What a person does with a card (rule 1172); `withdraw` is for one they sent. */
export const requestActs = ["todo", "remind", "reply", "not_now", "withdraw"] as const;
export type RequestAct = (typeof requestActs)[number];

/** The person's act on a card (rule 1172). A text of any length is taken, and answered `invalid_text` where the people spec's rule 64 refuses it. */
export const requestActFrameSchema = z
  .strictObject({
    type: z.literal("request_act"),
    opId,
    id: itemId,
    act: z.enum(requestActs),
    at: time.exactOptional(),
    zone: z.string().min(1).max(64).exactOptional(),
    text: z.string().exactOptional(),
  })
  .refine((frame) => [frame.at, frame.zone].every((member) => (member !== undefined) === (frame.act === "remind")), {
    message: "a time and a zone with remind, and with nothing else",
  })
  .refine((frame) => (frame.text !== undefined) === (frame.act === "reply"), { path: ["text"], message: "a text with reply, and with nothing else" });

/** Why an act was refused, in the order they are looked at (rule 1172). */
export const requestRefusals = [
  "no_keys",
  "busy",
  "unknown",
  "closed",
  "invalid_act",
  "list_full",
  "invalid_text",
  "not_available",
  "restricted",
  "terms_required",
  "no_contact",
  "contact_moved",
  "contact_changed",
  "unavailable",
] as const;
export type RequestRefusal = (typeof requestRefusals)[number];

export const requestResultFrameSchema = z
  .strictObject({
    type: z.literal("request_result"),
    opId,
    ok: z.literal(true).exactOptional(),
    code: z.enum(requestRefusals).exactOptional(),
    detail: z.literal("too_large").exactOptional(),
  })
  .refine((frame) => (frame.ok === undefined) !== (frame.code === undefined), { message: "ok or a code, exactly one" })
  .refine((frame) => frame.detail === undefined || frame.code === "invalid_text", { path: ["detail"], message: "a detail with invalid_text alone" });

/** Reads older cards (rule 1174): `before` is the oldest the client holds. */
export const requestsGetFrameSchema = z.strictObject({
  type: z.literal("requests_get"),
  requestId,
  limit: z.int().min(1).max(MAX_REQUESTS_PAGE),
  before: itemId.exactOptional(),
});

/** The end of a page of cards (rule 1174): with no `requestId` after a sync. */
export const requestsEndFrameSchema = z.strictObject({ type: z.literal("requests_end"), requestId: requestId.exactOptional(), more: z.boolean() });

/** Asks for the signed items a report carries (rule 1174): the card's own item or its answer, and the newest before it. */
export const requestEvidenceGetFrameSchema = z.strictObject({
  type: z.literal("request_evidence_get"),
  requestId,
  id: itemId,
  part: z.enum(["item", "answer"]),
});

/** One signed item of a report, or `not_held` where the server holds none (rule 1174). */
export const requestEvidenceFrameSchema = z
  .strictObject({
    type: z.literal("request_evidence"),
    requestId,
    n: z
      .int()
      .min(0)
      .max(MAX_REQUEST_EVIDENCE - 1)
      .exactOptional(),
    last: z.boolean().exactOptional(),
    item: signedItem.exactOptional(),
    code: z.literal("not_held").exactOptional(),
  })
  .refine((frame) => [frame.n, frame.last, frame.item].every((member) => (member === undefined) === (frame.code !== undefined)), {
    message: "an item with its place, or a code",
  });

export type RequestCardFrame = z.infer<typeof requestCardFrameSchema>;
export type RequestAnswerFrame = z.infer<typeof requestAnswerFrameSchema>;
export type RequestGoneFrame = z.infer<typeof requestGoneFrameSchema>;
export type RequestActFrame = z.infer<typeof requestActFrameSchema>;
export type RequestResultFrame = z.infer<typeof requestResultFrameSchema>;
export type RequestsGetFrame = z.infer<typeof requestsGetFrameSchema>;
export type RequestsEndFrame = z.infer<typeof requestsEndFrameSchema>;
export type RequestEvidenceGetFrame = z.infer<typeof requestEvidenceGetFrameSchema>;
export type RequestEvidenceFrame = z.infer<typeof requestEvidenceFrameSchema>;
/** Every frame of the cards the server sends. */
export type RequestsServerFrame = RequestCardFrame | RequestAnswerFrame | RequestGoneFrame | RequestResultFrame | RequestsEndFrame | RequestEvidenceFrame;

/** Whether a connection speaks the cards: one that says `requests` without `contacts` is read as saying neither (rules 1170 to 1175). */
export function speaksRequests(caps: ReadonlySet<string>): boolean {
  return caps.has("requests") && caps.has("contacts");
}
