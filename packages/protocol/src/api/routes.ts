// The backend API (docs/specs/backend-api/v1.md): its routes, what each takes and answers, and the stateless checks of a request in the order
// the spec gives them. The backend, the edge and the apps use these schemas; the OpenAPI document is generated from them.
import * as z from "zod";
import { decodeBase64url, encodeBase64url } from "../base64url.ts";
import { decodeUtf8, parseStrictJson, utf8Length } from "../json.ts";
import { LOOKUP } from "../pairing-code.ts";
import { ACCOUNT_PLANS } from "./rules.ts";
import { GROUP_NAME } from "./session-token.ts";

export const API_MAJOR = 1;
export const API_MINOR = 15;
export const API_VERSION = `${API_MAJOR}.${API_MINOR}`;
/** The response header that names the version a backend implements. */
export const VERSION_HEADER = "sylo-api-version";

const MAX_INT = Number.MAX_SAFE_INTEGER;
const MAX_U32 = 4_294_967_295;
/** How deep a JSON body's arrays and objects may nest, the body itself at depth 1. */
export const MAX_JSON_DEPTH = 16;

/** The backend's refusal codes with their HTTP statuses, in the order of the spec's error table. */
export const errorStatuses = {
  invalid_request: 400,
  not_found: 404,
  too_large: 413,
  unauthenticated: 401,
  caller_not_allowed: 403,
  service_auth_malformed: 401,
  unknown_service_key: 401,
  bad_signature: 401,
  stale_request: 401,
  replayed_request: 401,
  unknown_account: 404,
  malformed: 400,
  no_bundle: 409,
  not_the_home: 403,
  home_account: 409,
  not_moved: 409,
  intent_required: 403,
  unknown_intent: 403,
  intent_refused: 403,
  activation_required: 403,
  activation_refused: 403,
  receipt_refused: 403,
  proof_required: 401,
  proof_refused: 401,
  bundle_refused: 400,
  head_conflict: 409,
  // From 1.52 (rules 196 and 199): a root key rotation at the backend.
  chain_held: 409,
  wrap_mismatch: 400,
  account_taken: 409,
  unknown_device: 409,
  wrong_device: 403,
  id_reused: 409,
  invalid_envelope: 400,
  wrong_context: 400,
  // Rule 149: a scope wrap sealed to a key that is not the web entry's recipient; the crypto objects spec's code for a reader's refusal (rule 32).
  wrong_recipient: 400,
  wrong_epoch: 400,
  not_authenticated: 400,
  rewrap_mismatch: 400,
  not_in_intent: 403,
  version_conflict: 409,
  quota_exceeded: 403,
  record_not_found: 404,
  cursor_expired: 410,
  blob_exists: 409,
  blob_not_found: 404,
  epoch_not_granted: 403,
  read_budget_exhausted: 403,
  log_unavailable: 409,
  cancel_refused: 400,
  rate_limited: 429,
  wrap_not_found: 404,
  deposit_not_found: 404,
  not_registered: 409,
  account_deleted: 409,
  deletion_started: 409,
  pairing_not_found: 404,
  pairing_taken: 409,
  wrong_state: 409,
  wrong_role: 409,
  place_refused: 400,
  // From 1.50 (rules 178 to 185): blocks, person reports, the review page's routes, and the standing the invite routes check.
  own_account: 400,
  too_many_blocks: 409,
  evidence_not_yet: 400,
  // From 1.74 (rule 208, built): evidence with an item that isn't a peer item between the reporter's account and the reported one.
  evidence_invalid: 400,
  report_not_found: 404,
  report_closed: 409,
  restricted: 403,
  terms_required: 403,
  // From 1.76 (rules 186 and 188, step 2a): the user's own account has no line.
  line_required: 403,
  // From 1.50 (rules 186 to 188): the invite routes.
  invite_taken: 409,
  too_many_invites: 409,
  invite_invalid: 404,
  // From 1.76 (rules 186, 188 and 229): the user holds 5000 contact rows.
  too_many_contacts: 409,
  // From 1.54 (rules 203, 204 and 209): the person record.
  card_refused: 400,
  line_refused: 400,
  person_unknown: 404,
  person_gone: 410,
} as const;

export type ApiErrorCode = keyof typeof errorStatuses;
export const apiErrorCodes = Object.keys(errorStatuses) as ApiErrorCode[];
/** Answers that aren't refusals: a failure (500) and a backend that can't serve (503). */
export const failureStatuses = { internal: 500, unavailable: 503 } as const;
/** A device's refusals when it checks the Unlock Log. The backend never answers with them. */
export const logErrorCodes = ["log_stale", "log_fork", "log_broken"] as const;
/** A reader's refusal of a record or blob sealed to an epoch of another scope (rules 32 and 47), the crypto objects spec's code. */
export const readerErrorCodes = ["wrong_recipient"] as const;
/** A device's refusal of a restore hand-off its build's restore key didn't sign for the request it has pending (rule 41). */
export const restoreErrorCodes = ["handoff_refused"] as const;
/** The codes whose refusal carries the crypto objects spec's code as `detail`: `not_the_home` where a move statement failed (rule 160). */
export const detailCodes = [
  "intent_refused",
  "bundle_refused",
  "invalid_envelope",
  "activation_refused",
  "receipt_refused",
  "proof_refused",
  "cancel_refused",
  "not_the_home",
  // From 1.54 (rules 203 and 209): the crypto objects spec's code, or `no_line`, `not_writable`, `stale_card` or `too_many_keys` for a card; from
  // change `chats` (rule 236) `card_taken`, `not_next` or `closed` for a talk card.
  "card_refused",
  "line_refused",
] as const;

export const ID_TEXT = /^[A-Za-z0-9_-]{1,64}$/;
export const NAME = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
export const SCOPE = /^(?:core|conversation|connectors|files|profile|vault|workspace|routine:[A-Za-z0-9_-]{22})$/;
/** A routine or task id: 22 base64url characters, compared as text and never decoded. */
/** The scopes a routine's intent may name beyond `SCOPE` (crypto objects rule 25), read only in the edge's registration answer: a shipped app's answers keep `SCOPE`. */
export const INTENT_SCOPE = /^(?:core|conversation|connectors|files|profile|vault|workspace|logins|peers|routine:[A-Za-z0-9_-]{22})$/;
export const ROUTINE_ID = /^[A-Za-z0-9_-]{22}$/;
/**
 * A package's blob id (rule 162): `pkg-`, the package's 16 bytes in base64url, `-`, then a part's index in decimal, `m` for its manifest or
 * `f` for its file list.
 */
const PACKAGE_BLOB = /^pkg-([A-Za-z0-9_-]{22})-(0|[1-9][0-9]{0,15}|m|f)$/;
/** A package's file (rule 162): `pkf-` and the base64url of the file's SHA-256, one blob whatever number of packages list it. */
const PACKAGE_FILE = /^pkf-([A-Za-z0-9_-]{43})$/;

/** What a package's blob id names: the package's id, and one of its parts by index, its manifest or its file list. */
export interface PackageBlob {
  readonly package: Uint8Array;
  readonly part: number | "manifest" | "list";
}

/** The package and part a blob id names (rule 162), or undefined for an id of any other form, a file's included. */
export function packageBlob(id: string): PackageBlob | undefined {
  const [, text = "", part = ""] = id.match(PACKAGE_BLOB) ?? [];
  const id16 = decodeBase64url(text);
  if (id16?.length !== 16 || encodeBase64url(id16) !== text) {
    return undefined;
  }
  if (part === "m" || part === "f") {
    return { package: id16, part: part === "m" ? "manifest" : "list" };
  }
  const index = Number(part);
  return Number.isSafeInteger(index) ? { package: id16, part: index } : undefined;
}

/** A package's blob id: the inverse of `packageBlob`. */
export function packageBlobId(blob: PackageBlob): string {
  return `pkg-${encodeBase64url(blob.package)}-${partText(blob.part)}`;
}

function partText(part: PackageBlob["part"]): string {
  if (part === "manifest") {
    return "m";
  }
  return part === "list" ? "f" : String(part);
}

/** The SHA-256 a package file's id names (rule 162), written the one way base64url writes it, or undefined for any other id. */
export function packageFile(id: string): { readonly hash: Uint8Array } | undefined {
  const [, text = ""] = id.match(PACKAGE_FILE) ?? [];
  const hash = decodeBase64url(text);
  return hash?.length === 32 && encodeBase64url(hash) === text ? { hash } : undefined;
}

/** A package file's id: the inverse of `packageFile`. */
export function packageFileId(hash: Uint8Array): string {
  if (hash.length !== 32) {
    throw new Error("a package file is named by a SHA-256 of 32 bytes");
  }
  return `pkf-${encodeBase64url(hash)}`;
}

/** A box piece's id (rule 173): `pkb-`, the box backup's 16 bytes written the one way base64url writes them, `-` and the piece's index. */
const BOX_PIECE = /^pkb-([A-Za-z0-9_-]{22})-(0|[1-9][0-9]{0,3})$/;

/** The box backup and the piece a box piece's id names (rule 173), or undefined for any other id. */
export function boxPiece(id: string): { readonly backup: Uint8Array; readonly index: number } | undefined {
  const [, text = "", index = ""] = id.match(BOX_PIECE) ?? [];
  const backup = decodeBase64url(text);
  return backup?.length === 16 && encodeBase64url(backup) === text ? { backup, index: Number(index) } : undefined;
}

/** A box piece's id: the inverse of `boxPiece`. */
export function boxPieceId(backup: Uint8Array, index: number): string {
  if (backup.length !== 16 || !Number.isSafeInteger(index) || index < 0 || index > 9999) {
    throw new Error("a box piece names a backup of 16 bytes and an index up to 9999");
  }
  return `pkb-${encodeBase64url(backup)}-${index}`;
}

/** Whether a blob id is one of a package's blobs (rule 162): a part, a manifest, a file list, a file or, from 1.28, a box piece (rule 173). */
export function isPackageId(id: string): boolean {
  return packageBlob(id) !== undefined || packageFile(id) !== undefined || boxPiece(id) !== undefined;
}
const CODE = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;
const DECIMAL = /^(?:0|[1-9][0-9]{0,15})$/;
const BASE64URL = /^[A-Za-z0-9_-]*$/;
const PLAIN = "[A-Za-z0-9_:-]+";
const TARGET = new RegExp(`^(?:/${PLAIN})+(?:\\?[a-z]+=${PLAIN}(?:&[a-z]+=${PLAIN})*)?$`);

export const platforms = ["ios", "android", "windows", "macos", "linux", "web", "terminal"] as const;
export const intentKinds = ["session", "sub", "routine", "task", "renewal", "web"] as const;
/** Who wrote an Unlock Log entry (rule 65): from version 1.20 also `host`, the person's Sylo on their own computer (rule 165). */
export const writers = ["backend", "service", "app", "host"] as const;
/** The push services a device's push token is for (rule 105), and the APNs environments an APNs token is for. */
export const pushServices = ["apns", "fcm"] as const;
export const apnsEnvironments = ["development", "production"] as const;
/**
 * The iOS app an APNs token is for when its registration names none (rule 105): `im.sylo.app`, which every build was before a staging build had
 * an id of its own, and which production's build is. A build of that app names no `app`, so it registers with any backend, older ones included.
 */
export const DEFAULT_APNS_APP = "im.sylo.app";
/** An iOS bundle id as a registration's `app` names it (rule 105): labels of letters, digits and hyphens joined by dots, 155 characters at most. */
export const APNS_APP = /^(?=.{3,155}$)[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;
/**
 * What your Sylo asks the backend to notify the person of (rule 108): a message it wrote them, a card that waits for their answer, a task it finished, an item
 * another person sent them, which is told by its kind alone, or a message another person wrote in a chat, whose alert its sender sealed (rule 238).
 */
export const notifyKinds = ["message", "card", "task", "people", "chat"] as const;
/** An APNs device token: its 8 to 100 bytes in lowercase hex. An FCM registration token: 1 to 4096 of these characters (rule 105). */
export const APNS_TOKEN = /^(?:[0-9a-f]{2}){8,100}$/;
export const FCM_TOKEN = /^[A-Za-z0-9_:-]{1,4096}$/;
/** What a report to the team is about (rule 113): a reply of your Sylo's, an issue with the app, or from 1.50 a person (rule 179); and why a reply is reported. */
export const feedbackKinds = ["reply", "issue", "person"] as const;
export const feedbackReasons = ["offensive", "harmful", "inaccurate", "other"] as const;
/** The most a report's texts hold, in code points, and its screenshot, in bytes (rule 114). */
export const feedbackLimits = { reply: 32_000, note: 1000, text: 4000, screenshot: 4_194_304 } as const;
/** The most an answer to a report holds, in code points (rule 241). */
export const FEEDBACK_ANSWER_MAX = 4000;
/** Which reports to the team `list_feedback` lists (rule 241): the ones nobody has handled, unless it asks for the others. */
export const feedbackShown = ["open", "handled"] as const;
/**
 * How an answer's email ended (rule 241): the sender's three outcomes; `sending`, while its send may still be on its way; and `no_address` and
 * `off`, for a person with no address and a deployment with no email, where nothing was sent and nothing is kept.
 */
export const feedbackAnswerOutcomes = ["sending", "sent", "refused", "unknown", "no_address", "off"] as const;
/** How long the push services keep a join notice, and how long `get_join_notice` answers an ask (rules 154 and 156). */
export const JOIN_NOTICE_MS = 300_000;
/** The join notice's limits (rule 155, provisional): asks in ten minutes and in a day, from the whole account and from one session. */
export const JOIN_NOTICE_LIMITS = {
  windowMs: 600_000,
  dayMs: 86_400_000,
  account: { window: 3, day: 10 },
  device: { window: 2, day: 5 },
} as const;
/** How often the desktop app, which has no push token, asks whether a device asked to join (rule 154). */
export const JOIN_NOTICE_POLL_MS = 20_000;
/** How many reports a user sends in a UTC day before `rate_limited` (rule 113), person reports among them (rule 179). */
export const FEEDBACK_PER_DAY = 20;
/** What a person report is about (rule 114; the people spec, rule 5): only `person` is reported from the app in this version. */
export const personTargets = ["person", "request", "ask", "group", "group_message"] as const;
/** Why a person is reported (rule 114; the people spec, rule 5), and the reason a reviewer gives each action (rule 182). */
export const personReasons = ["spam", "harassment", "hate", "sexual", "violence", "self_harm", "impersonation", "other"] as const;
/**
 * What a reviewer does with a person report (rule 182; the people spec, rule 10), and `lift`, which `post_lift` records (rule 183). From change
 * `groups`, `close`: for a report with evidence from a group, which closes that group (rule 242).
 */
export const reviewActions = ["dismiss", "warn", "restrict", "escalate", "close"] as const;
/**
 * A person report's evidence (rule 208; the people spec, rule 49): 1 to 21 signed peer items, each 1 to 61424 bytes (the crypto objects
 * spec's rule 351) and together at most 1048576; a report keeps the evidence of its entries while it is at most 4194304 bytes together;
 * and from 1.74 an item is checked against one card per peer signing key its epoch holds, at most 4 (`keys`, rule 203 keeps an epoch to
 * them), so no report costs more than 84 checks.
 */
export const EVIDENCE_LIMITS = { items: 21, itemBytes: 61_424, bytes: 1_048_576, reportBytes: 4_194_304, keys: 4 } as const;
/**
 * What the backend could tell of an evidence item's signature when the report came (rule 208): `unchecked`, no card of the item's epoch in the
 * signer's card history verifies it; `current`, the card that does was the account's newest then; `earlier`, `rotated` and `restarted`, a
 * card of a higher epoch, a rotation or a line started over had replaced that card by then.
 */
export const evidenceChecks = ["unchecked", "current", "earlier", "rotated", "restarted"] as const;
/**
 * A chat's messages as a person report's evidence (change `chats`, rule 240): 1 to 21 signed messages, each at most 20480 bytes (the envelope's limit
 * holds the message: crypto objects rule 379), with the talk cards they name, each at most 2048 (rule 375), all together within `EVIDENCE_LIMITS.bytes`.
 */
export const CHAT_EVIDENCE_LIMITS = { messages: 21, messageBytes: 20_480, cardBytes: 2048 } as const;
/**
 * What the backend could tell of a chat message in a report (rule 240): its `check`, `unchecked` when the crypto core refuses it under its card, else
 * `rotated`, `current` or `earlier` by the card; and its card's `line`, whose identity signed it: the account's line now, a line it started over, or none.
 */
export const chatEvidenceChecks = ["unchecked", "current", "earlier", "rotated"] as const;
export const chatEvidenceLines = ["now", "replaced", "none"] as const;
/** The most entries one person report holds: a repeat past it is counted and answered, and adds nothing (the people spec, rule 7). */
export const PERSON_REPORT_ENTRIES = 50;
/** The most blocks a user holds (rule 178; the people spec, rule 1). */
export const MAX_BLOCKS = 5000;
/**
 * The account a review request names (rule 180): the b64u of 32 zero bytes, which is no account. A review request naming any other is refused
 * `caller_not_allowed` at rule 10's step 5.
 */
export const REVIEW_ACCOUNT = "A".repeat(43);
/**
 * The account a Slack gateway request names (rule 216): the b64u of 32 zero bytes, which is no account. A Slack request naming any other is refused
 * `caller_not_allowed` at rule 10's step 5.
 */
export const SLACK_ACCOUNT = "A".repeat(43);
/** What an invite is for (rule 186; the people spec, rule 16): a person. A later version adds `group`, which this one refuses. */
export const inviteKinds = ["person"] as const;
/**
 * An invite's limits (rule 186; the people spec, rules 16 and 17): its 7 days, the 90 days it is kept from when it was made, the 20 open invites
 * an account holds, and the 5 it makes in its first 24 hours, then 30 a UTC day. The same in lab.
 */
export const INVITE_LIMITS = {
  lifeMs: 604_800_000,
  keptMs: 7_776_000_000,
  open: 20,
  firstDayMs: 86_400_000,
  firstDay: 5,
  perDay: 30,
} as const;
/**
 * Contact rows and their cards (rules 229 to 234; the people spec, rules 50 to 60): the rows an account holds, the looks a user makes in an
 * hour, the 30 days from `used` an inviter may answer "Not them" and a redeemer may look or retry, a box's bytes, a card put's entries and
 * the card puts a user makes in a UTC day, and the highest `rev`. From 1.77 (rule 235) a photo box's bytes, a photo put's entries, the photo puts
 * a user makes in a UTC day and a photo page. The same in lab.
 */
export const CONTACT_LIMITS = {
  rows: 5000,
  looksPerHour: 60,
  undoMs: 2_592_000_000,
  boxBytes: 1024,
  cardsPerPut: 100,
  putsPerDay: 100,
  maxRev: 4_294_967_295,
  listPage: 1000,
  cardsPage: 100,
  photoBytes: 16_896,
  photosPerPut: 25,
  photoPutsPerDay: 400,
  photosPage: 25,
} as const;
/**
 * The person record's limits (rules 203 to 207 and 209; the people spec, rules 34 to 36): the line statements one `get_person` answers, the
 * cards (under one identity) and the first statements an account stores in a UTC day, the `put_line` and the `get_person` requests an
 * account makes in an hour, how long a replaced card or line is kept, the most test pairs a deployment names, and from 1.74 the most
 * different peer signing keys the cards of one epoch the history holds may carry (rule 203). From change `chats`, the talk cards (under one
 * identity) an account stores in a UTC day (rule 236). From change `web-own-talk-card`, the reads of its own account's record a web device
 * makes in an hour, counted apart from the account's (rule 204). The same in lab.
 */
export const PERSON_LIMITS = {
  page: 256,
  cardsPerDay: 20,
  talkCardsPerDay: 20,
  keysPerEpoch: 4,
  firstStatementsPerDay: 20,
  lineAttemptsPerHour: 60,
  readsPerHour: 600,
  webReadsPerHour: 1200,
  keptMs: 7_776_000_000,
  testPairs: 64,
} as const;
/** The most talk wraps the backend holds for one web device (rule 244, from change `talk-wraps`): a 1025th is `quota_exceeded`. */
export const TALK_WRAPS_PER_DEVICE = 1024;
/** What replaced a card (rule 205): a card of a higher epoch, a rotation, or a line started over. */
export const cardReplacements = ["card", "rotation", "line"] as const;
/** A Slack workspace's id, as Slack names it (rule 216). */
export const SLACK_TEAM = /^T[A-Z0-9]{2,20}$/;
/** A Slack user's id, as Slack names it (rule 219). */
export const SLACK_USER = /^[UW][A-Z0-9]{2,20}$/;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const JPEG_START = [0xff, 0xd8, 0xff] as const;
const PRINTABLE = /^[\x20-\x7e]{1,64}$/;
const COMMIT = /^[0-9a-f]{7,40}$/;
/** The edge's service requests and app requests: the callers of every route but the key-release Worker's own and the pairing routes'. */
export type Caller = "service" | "app";
/**
 * Every caller a route may take: the key-release Worker's requests too, signed with a key the backend's list marks as its own (rule 104), a
 * joiner's, which carry no credential and only the pairing routes and `get_purged` take (rules 123 and 127), and from version 1.20 a host's: the person's Sylo on their
 * own computer, signed with that computer's device key on the few routes rule 159 lists.
 */
export type RouteCaller = Caller | "keyrelease" | "joiner" | "host" | "review" | "slack";
/** The credentials a request carries: a service signature, an app's session token, a host's request proof, two or more of them, or none. */
export type Credentials = "signature" | "bearer" | "host" | "both" | "none";
/**
 * As `decode_request`'s vectors name them: `keyrelease` is a service signature by one of the key-release Worker's keys (rule 104), and `review`
 * one by a key of the review page's (rule 180), and `slack` one by a key of the Slack gateway's (rule 216).
 */
export type RequestCredentials = Credentials | "keyrelease" | "review" | "slack";

const idText = z.string().regex(ID_TEXT);
const name = z.string().max(32).regex(NAME);
const scope = z.string().regex(SCOPE);
const integer = (min: number, max = MAX_INT) => z.int().min(min).max(max);
const time = integer(0);
const encodedLength = (count: number) => Math.ceil((count * 4) / 3);
const absent = z.never().exactOptional();

/** Base64url text of `min` to `max` bytes, decoded to the bytes. */
function bytes(min: number, max: number) {
  return z
    .string()
    .min(encodedLength(min))
    .max(encodedLength(max))
    .regex(BASE64URL)
    .transform((text, context) => {
      const data = decodeBase64url(text);
      if (data === undefined || data.length < min || data.length > max) {
        context.addIssue({ code: "custom", message: `not base64url of ${min} to ${max} bytes` });
        return z.NEVER;
      }
      return data;
    });
}

/** Base64url text as a response carries it, left for the caller to decode. */
const encoded = (length?: number) => (length === undefined ? z.string().min(1).regex(BASE64URL) : z.string().length(encodedLength(length)).regex(BASE64URL));

/** A decimal integer in a query, without a sign or a leading zero. */
const decimal = (min: number, max: number) =>
  z
    .string()
    .regex(DECIMAL)
    .transform((text) => Number(text))
    .pipe(integer(min, max));

/** An idempotency key in a query: base64url of 16 bytes, kept as its text. */
const idempotencyKey = z
  .string()
  .length(22)
  .regex(BASE64URL)
  .refine((text) => decodeBase64url(text)?.length === 16, "not base64url of 16 bytes");

const pathParams = {
  account: z
    .string()
    .length(43)
    .regex(BASE64URL)
    .refine((text) => decodeBase64url(text)?.length === 32, "not base64url of 32 bytes"),
  scope,
  kind: name,
  id: idText,
  /** A scope's epoch in a path (`put_scope_wrap`, rule 149): a decimal integer from 1 to 4294967295. */
  epoch: decimal(1, MAX_U32),
  /** A talk wrap's count of rotations in a path (`put_talk_wrap`, rule 244): a decimal integer from 0 to 4294967295. */
  rotations: decimal(0, MAX_U32),
  /** A talk wrap's number in a path (`put_talk_wrap`, rule 244): a decimal integer from 1 to 4294967295. */
  n: decimal(1, MAX_U32),
  device: z
    .string()
    .length(22)
    .regex(BASE64URL)
    .refine((text) => decodeBase64url(text)?.length === 16, "not base64url of 16 bytes"),
  intent: z
    .string()
    .length(43)
    .regex(BASE64URL)
    .refine((text) => decodeBase64url(text)?.length === 32, "not base64url of 32 bytes"),
  /** A pairing code's lookup: 4 symbols of its alphabet (rule 130). */
  lookup: z.string().regex(LOOKUP),
  /** A pairing id: base64url of 16 bytes. */
  pairing: z
    .string()
    .length(22)
    .regex(BASE64URL)
    .refine((text) => decodeBase64url(text)?.length === 16, "not base64url of 16 bytes"),
  /** A Slack workspace's id (rule 216): `T` and 2 to 20 capitals or digits. */
  team: z.string().regex(SLACK_TEAM),
  /** A Slack user's id (rule 219): `U` or `W` and 2 to 20 capitals or digits. */
  slack_user: z.string().regex(SLACK_USER),
  /** An install state's hash (rule 216): base64url of a SHA-256, 43 characters. */
  state: z
    .string()
    .length(43)
    .regex(BASE64URL)
    .refine((text) => decodeBase64url(text)?.length === 32, "not base64url of 32 bytes"),
  /** A person report's id (rule 182): the id text the backend made, base64url of 16 bytes. */
  report: z
    .string()
    .length(22)
    .regex(BASE64URL)
    .refine((text) => decodeBase64url(text)?.length === 16, "not base64url of 16 bytes"),
  /** An invite id (rules 187 and 188): the id the inviter's device made, base64url of 16 bytes. */
  invite: z
    .string()
    .length(22)
    .regex(BASE64URL)
    .refine((text) => decodeBase64url(text)?.length === 16, "not base64url of 16 bytes"),
} as const;

// Request bodies. Every object is strict: a member the spec doesn't list is refused.

/**
 * `post_bundle_head` (rule 22): the head and, from 1.52, the recovery wrap it names, stored with it in the one request (rule 196); from 1.54
 * the line statement that states it, stored with it or neither, and a peer card, stored after it if it passes.
 */
export const postBundleHeadBodySchema = z.strictObject({
  head: bytes(1, 2_097_152),
  wrap: bytes(1, 8192).exactOptional(),
  // From 1.54 (rules 22 and 209): the line statement that states the head, and a peer card to store after it.
  line: bytes(1, 2048).exactOptional(),
  card: bytes(1, 4096).exactOptional(),
});
/** `put_card` (rule 203): a peer card (crypto objects rule 346), which the backend checks against the stored chain and never opens further. */
export const putCardBodySchema = z.strictObject({ card: bytes(1, 4096) });
/** `put_line` (rule 209): one first line statement (crypto objects rule 356); every later statement comes with the head it states. */
export const putLineBodySchema = z.strictObject({ statement: bytes(1, 2048) });
/** `put_talk_card` (rule 236): a talk card (crypto objects rule 375), which the backend checks against the stored chain. */
export const putTalkCardBodySchema = z.strictObject({ card: bytes(1, 2048) });
/** A talk wrap (rule 244, from change `talk-wraps`; crypto objects rule 389): an envelope of a talk secret, at most 1024 bytes. */
export const putTalkWrapBodySchema = z.strictObject({ envelope: bytes(1, 1024) });
/** The highest core version a registration takes (rule 24): far past any the crypto core will say, and within a 32-bit column. */
export const CORE_VERSION_MAX = 65_535;
/** A device's registration (rule 24): its platform and, from 1.51, the version of its crypto core, which a device that predates it leaves out. */
export const putDeviceBodySchema = z.strictObject({ platform: z.enum(platforms), core: integer(1, CORE_VERSION_MAX).exactOptional() });
export const postIntentBodySchema = z.strictObject({ intent: bytes(1, 4096) });
export const rewrapBlobBodySchema = z.strictObject({ id: bytes(16, 16), header: bytes(1, 4096) });
export const postUnlockLogBodySchema = z.strictObject({ id: bytes(16, 16), envelope: bytes(1, 65_536) });
/** The key-release Worker's receipt (rule 175): a receipt object of at most 4096 bytes, the crypto objects spec's limit (its rule 49). */
export const postReleaseBodySchema = z.strictObject({ receipt: bytes(1, 4096) });
export const postCancelBodySchema = z.strictObject({ cancel: bytes(1, 2048) });
/** A scope wrap (rule 149; crypto objects rule 256): an envelope of a scope-keys object, at most 8192 bytes. */
export const putScopeWrapBodySchema = z.strictObject({ envelope: bytes(1, 8192) });
/** The recovery wrap (rule 96): an ARK wrap's header of at most 4096 bytes and its sealed ARK object fit with room to spare. */
export const putArkWrapBodySchema = z.strictObject({ wrap: bytes(1, 8192) });
/** The most bytes past the plan a balance can carry (rule 176): 1 TB, which the `storage_extra` column's check holds too. */
export const STORAGE_EXTRA_MAX = 1_000_000_000_000;
/** The least a test limit can be (rule 176), in bytes: 1 MB. */
export const STORAGE_TEST_LIMIT_MIN = 1_000_000;
/** `put_storage_room` (rule 176): the bytes past the plan the account's balance carries, and, off production, a smaller limit for a test (null clears it). */
export const putStorageRoomBodySchema = z.strictObject({
  extra: z.int().min(0).max(STORAGE_EXTRA_MAX),
  test_limit: z.int().min(STORAGE_TEST_LIMIT_MIN).max(MAX_INT).nullable().exactOptional(),
  /** From 1.47 (rule 176), off production only: where the account's documents and pictures are held, as `core` blobs here or in the person's object. */
  docs: z.enum(["blobs", "object"]).exactOptional(),
});
/** A deposit (rule 99): a header of at most 4096 bytes and a scope-keys object of at most 4096, sealed, for the intent it names. */
export const putDepositBodySchema = z.strictObject({ intent: bytes(1, 4096), deposit: bytes(1, 8208) });
/**
 * What a push token's app opens (rule 105), each false when absent: `sealed`, a notice of your Sylo's; `chats`, from change `chats`, the alert of a
 * chat with another person.
 */
const opens = { sealed: z.boolean().exactOptional(), chats: z.boolean().exactOptional() };
/** A device's push token (rule 105): an APNs token with the environment its build is signed for, or an FCM token with none. */
export const putPushTokenBodySchema = z.discriminatedUnion("service", [
  z.strictObject({
    service: z.literal("apns"),
    token: z.string().regex(APNS_TOKEN),
    environment: z.enum(apnsEnvironments),
    ...opens,
    /** From 1.57: the bundle id of the app the token is for, which the backend takes only from its deployment's list; absent, `DEFAULT_APNS_APP`. */
    app: z.string().regex(APNS_APP).exactOptional(),
  }),
  z.strictObject({ service: z.literal("fcm"), token: z.string().regex(FCM_TOKEN), ...opens }),
]);
/**
 * What your Sylo asks to notify the person of (rule 108): a kind, and, for a device whose app opens a sealed notice (rule 105), the notice's id and
 * its envelope, which the backend cannot open. The id is 16 bytes and the envelope at most 2304, so 3072 characters (rule 109). Another person's item
 * takes no notice: your Sylo can't open it then, so it has nothing to say. A chat's alert takes `alert` alone, always of one size, so its length says
 * nothing of the message (rule 238).
 */
export const NOTICE_ENVELOPE_CHARS = 3072;
/** A chat's sealed alert, in bytes (rule 238; crypto objects rule 382). */
export const CHAT_ALERT_BYTES = 2304;
export const postNotifyBodySchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.enum(notifyKinds).exclude(["people", "chat"]),
    notice: z.strictObject({ id: bytes(16, 16), envelope: bytes(1, (NOTICE_ENVELOPE_CHARS * 3) / 4) }).exactOptional(),
  }),
  z.strictObject({ kind: z.literal("people") }),
  z.strictObject({ kind: z.literal("chat"), alert: bytes(CHAT_ALERT_BYTES, CHAT_ALERT_BYTES) }),
]);

/** Whether bytes begin as a PNG or a JPEG does: the one check of a report's screenshot (rule 114). */
export function isScreenshotImage(data: Uint8Array): boolean {
  const begins = (signature: readonly number[]) => signature.every((byte, index) => data[index] === byte);
  return begins(PNG_SIGNATURE) || begins(JPEG_START);
}

/** A report's words: 1 to `max` code points, none of them U+0000 (rule 114). Strict JSON has refused a lone surrogate already. */
const words = (max: number) =>
  z.string().refine((text) => {
    const length = [...text].length;
    return length >= 1 && length <= max && !text.includes("\0");
  }, `not 1 to ${max} code points without U+0000`);
const printable = z.string().regex(PRINTABLE);
/** What the app is, which an issue carries (rule 114): nothing of the person. */
export const feedbackBuildSchema = z.strictObject({
  platform: name,
  version: printable,
  native: printable.exactOptional(),
  os: printable.exactOptional(),
  update: printable.exactOptional(),
  commit: z.string().regex(COMMIT).exactOptional(),
});
/**
 * A chat's messages in a person report (rule 240): the chat's name, each message with its `seq` there, and the talk cards they name. From change `groups`
 * the name may be a group's (rule 243), whose messages the backend takes only from the reporter and the reported person.
 */
const chatEvidenceSchema = z.strictObject({
  name: z.string().regex(/^(d\.[A-Za-z0-9_-]{43}|g\.[A-Za-z0-9_-]{22})$/),
  messages: z
    .array(z.strictObject({ message: bytes(1, CHAT_EVIDENCE_LIMITS.messageBytes), seq: integer(1) }))
    .min(1)
    .max(CHAT_EVIDENCE_LIMITS.messages),
  cards: z.array(bytes(1, CHAT_EVIDENCE_LIMITS.cardBytes)).min(1).max(CHAT_EVIDENCE_LIMITS.messages),
});

/** The bytes of a chat's evidence as rule 240 counts them: the messages' and the cards', decoded. */
export function chatEvidenceBytes(chat: { readonly messages: readonly { readonly message: Uint8Array }[]; readonly cards: readonly Uint8Array[] }): number {
  return chat.messages.reduce((sum, each) => sum + each.message.length, 0) + chat.cards.reduce((sum, card) => sum + card.length, 0);
}

/** A report to the team (rules 113 and 114): a reply with its text, or an issue with the app's build. A member of the other kind is refused. */
export const postFeedbackBodySchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("reply"),
    reason: z.enum(feedbackReasons),
    reply: words(feedbackLimits.reply),
    note: words(feedbackLimits.note).exactOptional(),
  }),
  z.strictObject({
    kind: z.literal("issue"),
    text: words(feedbackLimits.text),
    build: feedbackBuildSchema,
    category: name.exactOptional(),
    screenshot: bytes(1, feedbackLimits.screenshot).refine(isScreenshotImage, "not a PNG or a JPEG").exactOptional(),
  }),
  // From 1.50 (rules 114 and 179): a person report. From 1.74 (rule 208) it takes `evidence` and `okay`, both or neither: 1 to 21 signed peer
  // items, each 1 to 61424 bytes and together at most 1048576, and the reporter's okay, `true`. What an item is, the backend checks.
  z
    .strictObject({
      kind: z.literal("person"),
      target: z.enum(personTargets),
      reason: z.enum(personReasons),
      account: bytes(32, 32),
      note: words(feedbackLimits.note).exactOptional(),
      evidence: z.array(bytes(1, EVIDENCE_LIMITS.itemBytes)).min(1).max(EVIDENCE_LIMITS.items).exactOptional(),
      // From change `chats` (rule 240), in its place: a chat's messages and the talk cards they name, with the same okay.
      chat: chatEvidenceSchema.exactOptional(),
      okay: z.literal(true).exactOptional(),
    })
    .refine(
      (body) =>
        !(body.evidence !== undefined && body.chat !== undefined) &&
        (body.evidence === undefined && body.chat === undefined) === (body.okay === undefined) &&
        (body.evidence ?? []).reduce((sum, item) => sum + item.length, 0) <= EVIDENCE_LIMITS.bytes &&
        (body.chat === undefined || chatEvidenceBytes(body.chat) <= EVIDENCE_LIMITS.bytes),
      "evidence or a chat's messages, not both, comes with okay, and is at most 1048576 bytes together",
    ),
]);

/** Whether a request to `route` with this decoded body needs the user's account (rule 10, step 10): a `person` report does (rule 179). */
export function needsAccountFor(found: Pick<Route, "name" | "needsAccount">, body: unknown): boolean {
  return found.needsAccount || (found.name === "post_feedback" && typeof body === "object" && body !== null && Reflect.get(body, "kind") === "person");
}

/** A date written `YYYY-MM-DD` that is a day of the Gregorian calendar (rule 185): a Terms version. */
export const TERMS_VERSION = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
export function isTermsVersion(text: string): boolean {
  if (!TERMS_VERSION.test(text)) {
    return false;
  }
  const [year = 0, month = 0, day = 0] = text.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  date.setUTCFullYear(year);
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}
const termsVersion = z.string().refine(isTermsVersion, "not a day written YYYY-MM-DD");
/** `put_terms` (rule 185): the version of the Terms the person accepted, and no word of them. */
export const putTermsBodySchema = z.strictObject({ version: termsVersion });
/** `put_ai_consent` (rule 220): the version of the AI consent's disclosure the person said yes to, and no word of it. */
export const putAiConsentBodySchema = z.strictObject({ version: termsVersion });
/** The reviewer the review page names (rule 180): the access check's email, 3 to 320 code points with no control character. */
const reviewer = z.string().refine((text) => {
  const length = [...text].length;
  return length >= 3 && length <= 320 && !/\p{Cc}/u.test(text);
}, "not 3 to 320 code points without a control character");
/**
 * The reviewer as `get_evidence`'s query carries it (rule 208, from 1.74): b64u of the UTF-8 of rule 180's reviewer, since a target holds
 * plain characters alone (rule 2). It is read as the reviewer it holds.
 */
const reviewerQuery = z
  .string()
  .transform((text, context) => {
    const raw = decodeBase64url(text);
    const spelled = raw === undefined ? undefined : decodeUtf8(raw);
    if (spelled === undefined) {
      context.addIssue({ code: "custom", message: "not b64u of UTF-8" });
      return z.NEVER;
    }
    return spelled;
  })
  .pipe(reviewer);
/**
 * `post_review` (rule 182): the action, the reason (one of the person reasons), the reviewer, and optionally the reviewer's own words. From change
 * `groups`, `close` names `chat`, the group the reviewer saw in the report's evidence (rule 242), and no other action names one.
 */
export const postReviewBodySchema = z
  .strictObject({
    action: z.enum(reviewActions),
    reason: z.enum(personReasons),
    reviewer,
    note: words(feedbackLimits.note).exactOptional(),
    chat: z.string().regex(GROUP_NAME).exactOptional(),
  })
  .refine((body) => (body.action === "close") === (body.chat !== undefined), "close names the group it closes, and no other action names one");
/**
 * `put_slack_install` (rule 217): a workspace's install as the edge sealed it. `bot_token_ct` is the bot token under AES-GCM with the team id as
 * associated data: the backend holds no usable token and reads none of it.
 */
export const putSlackInstallBodySchema = z.strictObject({
  team_name: z.string().max(200),
  app_id: z.string().regex(/^A[A-Z0-9]{2,20}$/),
  bot_user_id: z.string().regex(/^[UW][A-Z0-9]{2,20}$/),
  bot_token_ct: z.string().min(40).max(2048).regex(BASE64URL),
  scopes: z.array(z.string().max(64)).max(64),
});
/**
 * `put_slack_link_half` (rule 219): the Slack half of a link, as the edge read it from Slack's verified ID token: the workspace, the person, the
 * handle the confirm screen shows, and the workspace's name.
 */
export const putSlackLinkHalfBodySchema = z.strictObject({
  team_id: z.string().regex(SLACK_TEAM),
  slack_user_id: z.string().regex(SLACK_USER),
  slack_name: z.string().min(1).max(80),
  team_name: z.string().max(200),
});
/** `post_slack_link_verify` (rule 219): the one-time code the device showed, typed into the edge's start page. */
export const postSlackLinkVerifyBodySchema = z.strictObject({ code: z.string().regex(/^[0-9]{8}$/) });
/** `put_slack_state` (rule 218): when an install state stops being good, in ms, at most ten minutes after the request. */
export const putSlackStateBodySchema = z.strictObject({ expires_at: z.int().min(0).max(MAX_INT) });

/** `post_feedback_handled` (rule 241): who handled the report. */
export const postFeedbackHandledBodySchema = z.strictObject({ reviewer });
/** `post_feedback_answer` (rule 241): the answer's id, which the page's form carries so a form sent twice is one email; its words; and whose they are. */
export const postFeedbackAnswerBodySchema = z.strictObject({ id: pathParams.report, text: words(FEEDBACK_ANSWER_MAX), reviewer });
/** `post_lift` (rule 183): the reviewer, and why, in their own words. */
export const postLiftBodySchema = z.strictObject({ reviewer, note: words(feedbackLimits.note) });
/**
 * `post_invite` (rule 186): the invite id the inviter's device made, its kind, and its lookup, the hash of its lookup key (the people spec, rule
 * 25), and from 1.76 `card`, the box of the inviter's invite card (the people spec, rules 55 and 56), which the backend never opens. Nothing
 * else: no secret, no lookup key and no MAC key reaches the backend.
 */
export const postInviteBodySchema = z.strictObject({
  id: bytes(16, 16),
  kind: z.enum(inviteKinds),
  lookup: bytes(32, 32),
  card: bytes(1, CONTACT_LIMITS.boxBytes),
});
/**
 * `post_redemption` (rule 188): the lookup key the link derives (the people spec, rule 25), and from 1.76 the join proof, the redeemer's own
 * first id and the box of the redeemer's card to the inviter, all four required. Never the MAC key or the secret; the backend checks none of
 * `proof`, `first` and `card`, which only the inviter's device can.
 */
export const postRedemptionBodySchema = z.strictObject({
  lookup_key: bytes(32, 32),
  proof: bytes(32, 32),
  first: bytes(32, 32),
  card: bytes(1, CONTACT_LIMITS.boxBytes),
});
/** `post_invite_peek` (rule 229, from 1.76): the lookup key, and optionally the line statement the asker pinned, as `get_person`'s `n`. */
export const postInvitePeekBodySchema = z.strictObject({ lookup_key: bytes(32, 32), n: integer(0, MAX_U32).exactOptional() });
/** One entry of `put_contact_cards` (rule 233): the reader's account, the box's `rev` and the box. */
const contactCardEntry = z.strictObject({ to: bytes(32, 32), rev: integer(1, CONTACT_LIMITS.maxRev), card: bytes(1, CONTACT_LIMITS.boxBytes) });
/** `put_contact_cards` (rule 233, from 1.76): 1 to 100 entries, no `to` twice. */
export const putContactCardsBodySchema = z.strictObject({
  cards: z
    .array(contactCardEntry)
    .min(1)
    .max(CONTACT_LIMITS.cardsPerPut)
    .refine((cards) => new Set(cards.map((card) => encodeBase64url(card.to))).size === cards.length, "a to that comes twice"),
});
/** One entry of `put_contact_photos` (rule 235): the reader's account, the photo's own `rev` and its box. */
const contactPhotoEntry = z.strictObject({ to: bytes(32, 32), rev: integer(1, CONTACT_LIMITS.maxRev), photo: bytes(1, CONTACT_LIMITS.photoBytes) });
/** `put_contact_photos` (rule 235, from 1.77): 1 to 25 entries, no `to` twice. */
export const putContactPhotosBodySchema = z.strictObject({
  photos: z
    .array(contactPhotoEntry)
    .min(1)
    .max(CONTACT_LIMITS.photosPerPut)
    .refine((photos) => new Set(photos.map((photo) => encodeBase64url(photo.to))).size === photos.length, "a to that comes twice"),
});
/** A pairing's kind, and which side made it (rule 128). */
export const pairingKinds = ["device", "browser"] as const;
export const pairingSides = ["joiner", "approver"] as const;
/** A pairing's states (rule 128); an answer's `state` may grow, so answers take any name. */
export const pairingStates = ["open", "answered", "offered", "approved", "claimed", "declined"] as const;
/** What a login's grant is (rules 138 and 143): a browser's web intent, or an extension's hands intent; an answer's `kind` may grow. */
export const loginKinds = ["web", "hands"] as const;
/** How a web login ended (rule 138); an answer's `end` may grow. */
export const loginEnds = ["cancelled", "removed", "expired", "signed-out"] as const;
const share = bytes(32, 32);
const ticket = bytes(32, 32);
const pairingMade = { id: bytes(16, 16), kind: z.enum(pairingKinds), exp: time, share };
/** An approver's pairing (rule 129): the id, kind, code's expiry and share it made, with its request proof. */
export const postPairingBodySchema = z.strictObject(pairingMade);
/** A joiner's pairing (rules 127 and 129): the same, and the ticket that ties its later requests to it. */
export const postPairingJoinerBodySchema = z.strictObject({ ...pairingMade, ticket });
export const postAnswerBodySchema = z.strictObject({ share });
/**
 * A place token as `edge_place` answers it (rule 141): its members' own rules are `verify_place`'s, which refuses one not of their shape
 * (`place_refused`), so here only their types are checked, and the token passes on as it came.
 */
const placeMembers = {
  country: z.string(),
  region: z.string().exactOptional(),
  city: z.string().exactOptional(),
  at: time,
  key: idText,
  sig: z
    .string()
    .length(86)
    .regex(BASE64URL)
    .refine((text) => decodeBase64url(text)?.length === 64, "not base64url of 64 bytes"),
};
export const placeTokenSchema = z.strictObject(placeMembers);
export type PlaceToken = z.infer<typeof placeTokenSchema>;
/** The joiner's offer (rule 132): its `share` only when it answers a pairing an approver made, which the route's own checks decide. */
export const postOfferBodySchema = z.strictObject({ ticket, offer: bytes(1, 8192), place: placeTokenSchema, share: share.exactOptional() });
export const pollPairingBodySchema = z.strictObject({ ticket });
/**
 * The approval (rule 136): the transfer, and the device's id for a device or the grant for a browser. Both are taken here, and the route refuses
 * them against the pairing's kind (step 3); neither is no approval of any kind. A device's may carry `head`, the signed head that adds it (from
 * version 1.26), which lets any key of the approving device sign the request proof.
 */
export const postApprovalBodySchema = z
  .strictObject({
    transfer: bytes(1, 2_105_344),
    device: bytes(16, 16).exactOptional(),
    grant: bytes(1, 4096).exactOptional(),
    head: bytes(1, 2_097_152).exactOptional(),
    // The entry is a web entry (rule 148): the session its pairing gives is held to a web device's from the claim.
    web: z.literal(true).exactOptional(),
  })
  .refine((body) => body.device !== undefined || body.grant !== undefined, "neither a device nor a grant")
  .refine((body) => body.head === undefined || body.device !== undefined, "a head without a device")
  .refine((body) => body.web === undefined || body.device !== undefined, "web without a device");

/** The edge's cancel route (rule 91): one head, one cancel statement, or both, and nothing else. */
export const edgeCancelBodySchema = z
  .strictObject({ head: bytes(1, 2_097_152).exactOptional(), cancel: bytes(1, 2048).exactOptional() })
  .refine((body) => body.head !== undefined || body.cancel !== undefined, "neither a head nor a cancel statement");

const changeAddress = { scope, kind: name, id: idText, version: integer(1) };
export const changeSchema = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("put"), ...changeAddress, envelope: bytes(1, 1_048_576) }),
  z.strictObject({ op: z.literal("delete"), ...changeAddress }),
  z.strictObject({ op: z.literal("rewrap"), ...changeAddress, header: bytes(1, 4096) }),
]);
/** The most bytes of envelopes and headers one changeset carries. */
export const MAX_CHANGESET_BYTES = 4_194_304;
export const postChangesetBodySchema = z
  .strictObject({ id: bytes(16, 16), changes: z.array(changeSchema).min(1).max(100) })
  .superRefine((changeset, context) => {
    const addresses = new Set(changeset.changes.map((change) => `${change.scope}/${change.kind}/${change.id}`));
    if (addresses.size !== changeset.changes.length) {
      context.addIssue({ code: "custom", path: ["changes"], message: "a record changes twice" });
    }
    const total = changeset.changes.reduce((sum, change) => sum + changeBytes(change), 0);
    if (total > MAX_CHANGESET_BYTES) {
      context.addIssue({ code: "custom", path: ["changes"], message: "envelopes and headers over 4 MiB in all" });
    }
  });

/** `post_back_records` (rule 172): the records a Sylo back in the cloud puts back, each at the version its envelope's context names. */
export const postBackRecordsBodySchema = z
  .strictObject({
    records: z
      .array(z.strictObject({ scope, kind: name, id: idText, envelope: bytes(1, 1_048_576) }))
      .min(1)
      .max(100),
  })
  .superRefine((body, context) => {
    const addresses = new Set(body.records.map((record) => `${record.scope}/${record.kind}/${record.id}`));
    if (addresses.size !== body.records.length) {
      context.addIssue({ code: "custom", path: ["records"], message: "a record put back twice" });
    }
    if (body.records.reduce((sum, record) => sum + record.envelope.length, 0) > MAX_CHANGESET_BYTES) {
      context.addIssue({ code: "custom", path: ["records"], message: "envelopes over 4 MiB in all" });
    }
  });

function changeBytes(change: z.infer<typeof changeSchema>): number {
  switch (change.op) {
    case "put":
      return change.envelope.length;
    case "rewrap":
      return change.header.length;
    default:
      return 0;
  }
}

// Responses. Callers ignore members they don't know, so every object is loose; a member that must be absent is `never`. Values a minor version may
// add (an Unlock Log writer, a device platform, an intent kind) are any name in an answer, though requests still refuse one they don't list.

const pin = z.looseObject({ seq: integer(0, MAX_U32), id: encoded(32) });
/** A deletion while the user has one (rule 120): when it was asked for and is due, the device that asked, its signed proof, and whether it started. */
const deletionAnswer = z.looseObject({
  deletion: z
    .looseObject({ requested: time, due: time, device: encoded(16), proof: z.string().min(2).max(encodedLength(2048)).regex(BASE64URL), started: z.boolean() })
    .exactOptional(),
});
/** The pins the edge checked a refused cancel-route request against (rule 93). */
export const pinsSchema = z.looseObject({ keyrelease: pin.exactOptional(), sylo: pin.exactOptional() });
export const errorBodySchema = z.union([
  z.looseObject({
    error: z.literal("version_conflict"),
    conflicts: z.array(z.looseObject({ index: integer(0), version: integer(0) })),
    detail: absent,
    pins: absent,
  }),
  z.looseObject({ error: z.literal("cancel_refused"), detail: z.string().regex(CODE), pins: pinsSchema.exactOptional(), conflicts: absent }),
  z.looseObject({ error: z.enum(detailCodes), detail: z.string().regex(CODE), conflicts: absent, pins: absent }),
  z.looseObject({ error: z.string().regex(CODE), detail: absent, conflicts: absent, pins: absent }),
]);
const recordCommon = { scope, kind: name, id: idText, version: integer(1), at: time };
export const recordSchema = z.union([
  z.looseObject({ ...recordCommon, envelope: encoded(), deleted: absent, withheld: absent }),
  z.looseObject({ ...recordCommon, deleted: z.literal(true), envelope: absent, withheld: absent }),
  z.looseObject({ ...recordCommon, withheld: z.literal("epoch_not_granted"), envelope: absent, deleted: absent }),
]);
const intentScopeEpoch = z.looseObject({ scope: z.string().regex(INTENT_SCOPE), epoch: integer(1, MAX_U32) });
const blobAnswer = z.looseObject({ id: idText, scope, size: integer(1), at: time });
const used = integer(0).exactOptional();
const empty = z.looseObject({});
const routineId = z.string().regex(ROUTINE_ID);
const recorded = { recorded: z.boolean() };
// What a cancel statement names: exactly one of these, as the statement names it (rule 87).
const cancelAnswer = z.union([
  z.looseObject({ ...recorded, intent: encoded(32), routine: absent, task: absent, reset: absent, device: absent }),
  z.looseObject({ ...recorded, routine: routineId, intent: absent, task: absent, reset: absent, device: absent }),
  z.looseObject({ ...recorded, task: routineId, intent: absent, routine: absent, reset: absent, device: absent }),
  z.looseObject({ ...recorded, reset: encoded(32), intent: absent, routine: absent, task: absent, device: absent }),
  // A web device's retire (rule 150, crypto objects rule 258): the device's id.
  z.looseObject({ ...recorded, device: encoded(16), intent: absent, routine: absent, task: absent, reset: absent }),
]);
// What one object answered on the edge's cancel route (rule 93): its pin, then "taken", "recorded" or the code it refused with.
const objectAnswer = z.looseObject({ pin: pin.exactOptional(), head: z.string().regex(CODE).exactOptional(), cancel: z.string().regex(CODE).exactOptional() });
const headsPage = z.looseObject({ heads: z.array(encoded()), next: integer(0, MAX_U32).exactOptional() });
/** A web login's record (rule 138): the grant, the device that approved it, when, until when, its last renewal, and how it ended. */
const loginAnswer = z.looseObject({
  grant: encoded(32),
  kind: name.exactOptional(),
  by: encoded(16),
  at: time,
  exp: time,
  seen: time.exactOptional(),
  ended: time.exactOptional(),
  end: name.exactOptional(),
});
/** What a pairing's session holds (rule 133): the sign-in's own answer, for the approver's user. */
export const pairingSessionSchema = z.looseObject({
  session: encoded(32),
  backendToken: z.string().min(1).max(1024),
  edgeToken: z.string().min(1).max(1024),
  expires: time,
  user: idText,
});
/** Where the edge saw a joiner come from, as its place token said (rule 141), kept while the pairing lasts. */
const placeAnswer = z.looseObject({ country: z.string(), region: z.string().exactOptional(), city: z.string().exactOptional() });
const pairingBase = { id: encoded(16), kind: z.enum(pairingKinds), initiator: z.enum(pairingSides), exp: time };
/** A block as `put_block` and `list_blocks` answer it (rule 178): the blocked account, and when the block was first stored. */
const blockAnswer = z.looseObject({ account: encoded(32), at: time });
/** An invite as `post_invite` answers it (rule 186), and `list_invites` with its cancellation or redemption once set (rule 187). */
const inviteAnswer = { id: encoded(16), kind: name, made: time, expires: time };

export const responseSchemas = {
  get_bundle: headsPage,
  // From 1.54, `card` when a card came: `stored`, or the code that refused it (rule 22).
  post_bundle_head: z.looseObject({ seq: integer(0, MAX_U32), id: encoded(32), card: z.string().regex(CODE).exactOptional() }),
  put_device: z.looseObject({ device: encoded(16), platform: name, at: time, core: integer(1, CORE_VERSION_MAX).exactOptional() }),
  get_devices: z.looseObject({
    devices: z.array(
      z.looseObject({
        device: encoded(16),
        platform: name,
        at: time,
        listed: z.boolean(),
        seen: time.exactOptional(),
        added: time.exactOptional(),
        by: encoded(16).exactOptional(),
        /** From 1.51: the core version the device last registered with (rule 24); absent when it never said one. */
        core: integer(1, CORE_VERSION_MAX).exactOptional(),
      }),
    ),
    logins: z.array(loginAnswer).exactOptional(),
  }),
  delete_device: empty,
  post_intent: z.looseObject({
    id: encoded(32),
    kind: name,
    scopes: z.array(intentScopeEpoch).min(1).max(32),
    nbf: time,
    exp: time,
    reads: integer(1),
    used: integer(0),
    parent: encoded(32).exactOptional(),
  }),
  post_changeset: z.looseObject({ cursor: integer(1), at: time }),
  get_record: z.looseObject({ record: recordSchema, used }),
  list_records: z.looseObject({ records: z.array(recordSchema), next: idText.exactOptional(), used }),
  get_changes: z.looseObject({
    changes: z.array(
      z.looseObject({
        cursor: integer(1),
        scope,
        kind: name,
        id: idText,
        version: integer(1),
        at: time,
        deleted: z.literal(true).exactOptional(),
        rewrapped: z.literal(true).exactOptional(),
      }),
    ),
    latest: integer(0),
    next: integer(0).exactOptional(),
  }),
  get_epochs: z.looseObject({
    epochs: z.array(
      z.looseObject({ kid: encoded(32), records: integer(0), blobs: integer(0), scope: scope.exactOptional(), epoch: integer(1, MAX_U32).exactOptional() }),
    ),
  }),
  get_usage: z.looseObject({
    used: integer(0),
    limit: integer(1),
    reserve: integer(0),
    // From 1.32 (rule 145): the bytes of `used` that are memory (the kinds `MEMORY_KINDS` names, under `core`) and that are files (the scope `files`, its records and
    // blobs). No other scope's or kind's bytes are told: the vault's and a routine's are in `used` and in nothing that names them.
    memory: integer(0).exactOptional(),
    files: integer(0).exactOptional(),
    // From 1.40 (rule 145): the bytes past the plan the account's balance carries (rule 176). `limit` and `reserve` are then the effective ones.
    extra: integer(0, STORAGE_EXTRA_MAX).exactOptional(),
  }),
  put_storage_room: z.looseObject({ extra: integer(0, STORAGE_EXTRA_MAX), limit: integer(1), reserve: integer(0) }),
  get_plan: z.looseObject({ plan: z.enum(ACCOUNT_PLANS) }),
  list_packages: z.looseObject({ stored: z.array(z.looseObject({ id: idText, size: integer(1), at: time })), next: idText.exactOptional() }),
  list_kinds: z.looseObject({ kinds: z.array(z.looseObject({ scope, kind: name, count: integer(1) })) }),
  list_blobs: z.looseObject({ stored: z.array(z.looseObject({ id: idText, scope, size: integer(1), at: time })), next: idText.exactOptional() }),
  put_blob: blobAnswer,
  // Each refused record's code is an error code (rule 172), snake_case like `error`, never a hyphenated name; from 1.48 a `version_conflict` names the
  // record's newest version, the move's deletion it is below.
  post_back_records: z.looseObject({
    taken: integer(0),
    refused: z.array(z.looseObject({ index: integer(0), code: z.string().regex(CODE), version: integer(1).exactOptional() })),
  }),
  put_back_blob: blobAnswer,
  get_blob: "bytes",
  rewrap_blob: blobAnswer,
  delete_blob: empty,
  post_unlock_log: z.looseObject({ seq: integer(1), at: time, hash: encoded(32) }),
  post_release: z.looseObject({ seq: integer(1), at: time, hash: encoded(32) }),
  get_unlock_log: z.looseObject({
    entries: z.array(z.looseObject({ seq: integer(1), at: time, writer: name, prev: encoded(32).exactOptional(), envelope: encoded() })),
    head: z.looseObject({ seq: integer(1), hash: encoded(32) }).exactOptional(),
    next: integer(0).exactOptional(),
  }),
  post_cancel: cancelAnswer,
  put_scope_wrap: empty,
  get_scope_wraps: z.looseObject({ wraps: z.array(z.looseObject({ scope, epoch: integer(1, MAX_U32), envelope: encoded() })) }),
  put_ark_wrap: z.looseObject({ id: encoded(32), at: time }),
  get_ark_wrap: z.looseObject({ wrap: encoded(), id: encoded(32), at: time }),
  put_deposit: z.looseObject({ intent: encoded(32), at: time }),
  get_deposit: z.looseObject({ deposit: encoded(), at: time }),
  delete_deposit: empty,
  put_push_token: z.looseObject({ device: encoded(16), service: name, environment: name.exactOptional(), at: time }),
  delete_push_token: empty,
  post_notify: z.looseObject({ tokens: integer(0), sent: integer(0) }),
  post_feedback: z.looseObject({ id: idText, at: time, evidence: z.enum(["kept", "dropped"]).exactOptional() }),
  post_deletion: deletionAnswer,
  delete_deletion: empty,
  get_deletion: deletionAnswer,
  get_purged: z.looseObject({ purged: z.boolean() }),
  post_join_notice: z.looseObject({ tokens: integer(0), sent: integer(0) }),
  get_join_notice: z.looseObject({ at: time.exactOptional() }),
  post_pairing: z.looseObject({ id: encoded(16), lookup: z.string().regex(LOOKUP), exp: time }),
  find_pairing: z.looseObject({ ...pairingBase, share: encoded(32) }),
  post_answer: empty,
  post_offer: empty,
  poll_pairing: z.looseObject({
    state: name,
    share: encoded(32).exactOptional(),
    transfer: encoded().exactOptional(),
    session: pairingSessionSchema.exactOptional(),
  }),
  get_pairing: z.looseObject({
    ...pairingBase,
    state: name,
    share: encoded(32).exactOptional(),
    offer: encoded().exactOptional(),
    place: placeAnswer.exactOptional(),
  }),
  post_approval: empty,
  delete_pairing: empty,
  put_block: blockAnswer,
  delete_block: empty,
  list_blocks: z.looseObject({ blocks: z.array(blockAnswer), next: encoded(32).exactOptional() }),
  list_reports: z.looseObject({
    reports: z.array(
      z.looseObject({
        id: idText,
        account: encoded(32),
        reporter: encoded(32),
        entries: z
          .array(
            z.looseObject({
              target: name,
              reason: name,
              note: z.string().exactOptional(),
              at: time,
              evidence: integer(1, EVIDENCE_LIMITS.items).exactOptional(),
            }),
          )
          .min(1)
          .max(PERSON_REPORT_ENTRIES),
        escalated: z.looseObject({ reviewer: z.string(), at: time }).exactOptional(),
        standing: z.looseObject({ restricted: z.boolean(), warnings: integer(0) }),
        others: integer(0),
      }),
    ),
    next: idText.exactOptional(),
  }),
  post_review: z.looseObject({ id: idText, action: name, at: time }),
  post_lift: z.looseObject({ account: encoded(32), at: time }),
  put_slack_install: empty,
  get_slack_install: z.looseObject({
    install: z
      .looseObject({
        team_name: z.string(),
        app_id: z.string(),
        bot_user_id: z.string(),
        bot_token_ct: z.string(),
        scopes: z.array(z.string()),
        installed_at: time,
      })
      .exactOptional(),
  }),
  delete_slack_install: z.looseObject({ removed: z.boolean() }),
  put_slack_state: empty,
  take_slack_state: z.looseObject({ taken: z.boolean() }),
  // From 1.60 (rule 219): the Slack link.
  get_slack_link_label: z.looseObject({ label: z.string().exactOptional() }),
  post_slack_link_verify: z.looseObject({ verified: z.boolean(), burned: z.boolean() }),
  put_slack_link_half: z.looseObject({ stored: z.boolean() }),
  get_slack_link: z.looseObject({ link: z.looseObject({ account: encoded(32), slack_name: z.string() }).exactOptional() }),
  delete_slack_links: z.looseObject({ removed: integer(0, MAX_INT) }),
  post_slack_link_state: z.looseObject({ state: encoded(32), code: z.string().regex(/^[0-9]{8}$/), expires_at: time }),
  get_slack_link_state: z.looseObject({
    status: z.enum(["waiting", "ready"]),
    team_id: z.string().regex(SLACK_TEAM).exactOptional(),
    team_name: z.string().exactOptional(),
    slack_user_id: z.string().regex(SLACK_USER).exactOptional(),
    slack_name: z.string().exactOptional(),
  }),
  post_slack_link_confirm: z.looseObject({ team_id: z.string().regex(SLACK_TEAM), slack_user_id: z.string().regex(SLACK_USER), slack_name: z.string() }),
  get_slack_links: z.looseObject({
    links: z.array(
      z.looseObject({
        team_id: z.string().regex(SLACK_TEAM),
        team_name: z.string().exactOptional(),
        slack_user_id: z.string().regex(SLACK_USER),
        slack_name: z.string(),
        linked_at: time,
      }),
    ),
  }),
  delete_slack_link: empty,
  get_standing: z.looseObject({
    restricted: z.boolean(),
    reason: name.exactOptional(),
    warning: z.looseObject({ reason: name, at: time }).exactOptional(),
    terms: z.looseObject({ version: z.string().regex(TERMS_VERSION), at: time }).exactOptional(),
    required: z.string().regex(TERMS_VERSION).exactOptional(),
    ai_consent: z.looseObject({ version: z.string().regex(TERMS_VERSION), at: time }).exactOptional(),
  }),
  put_terms: z.looseObject({ version: z.string().regex(TERMS_VERSION), at: time }),
  put_ai_consent: z.looseObject({ version: z.string().regex(TERMS_VERSION), at: time }),
  delete_ai_consent: empty,
  post_invite: z.looseObject(inviteAnswer),
  delete_invite: empty,
  list_invites: z.looseObject({
    invites: z.array(
      z.looseObject({
        ...inviteAnswer,
        cancelled: time.exactOptional(),
        used: time.exactOptional(),
        used_by: encoded(32).exactOptional(),
        // From 1.76 (rule 187): the join proof and the redeemer's first id a redemption carried, and when the inviter answered "Not them".
        proof: encoded(32).exactOptional(),
        first: encoded(32).exactOptional(),
        undone: time.exactOptional(),
      }),
    ),
    next: encoded(16).exactOptional(),
  }),
  post_redemption: z.looseObject({ id: encoded(16), kind: name, inviter: encoded(32), used: time }),
  // From 1.76 (rules 229 to 233): a look, "Not them", the redeemer's redemptions, contact rows and their cards.
  post_invite_peek: z.looseObject({
    id: encoded(16),
    kind: name,
    inviter: encoded(32),
    expires: time,
    card: encoded(),
    used: time.exactOptional(),
    person: z.looseObject({
      first: encoded().exactOptional(),
      line: z.array(encoded()).max(PERSON_LIMITS.page).exactOptional(),
      more: z.literal(true).exactOptional(),
      card: encoded().exactOptional(),
      at: time.exactOptional(),
    }),
  }),
  post_invite_undo: z.looseObject({ id: encoded(16), undone: time }),
  list_redemptions: z.looseObject({
    redemptions: z.array(z.looseObject({ id: encoded(16), inviter: encoded(32), used: time, undone: time.exactOptional() })),
    next: encoded(16).exactOptional(),
  }),
  list_contacts: z.looseObject({ contacts: z.array(z.looseObject({ account: encoded(32), made: time })), next: encoded(32).exactOptional() }),
  delete_contact: empty,
  put_contact_cards: z.looseObject({
    cards: z.array(z.looseObject({ to: encoded(32), rev: integer(1, MAX_U32).exactOptional(), code: z.string().regex(CODE).exactOptional() })),
  }),
  list_contact_cards: z.looseObject({
    cards: z.array(z.looseObject({ from: encoded(32), rev: integer(1, MAX_U32), card: encoded(), stored: time, seq: integer(1, MAX_INT) })),
    next: integer(1, MAX_INT).exactOptional(),
  }),
  put_contact_photos: z.looseObject({
    photos: z.array(z.looseObject({ to: encoded(32), rev: integer(1, MAX_U32).exactOptional(), code: z.string().regex(CODE).exactOptional() })),
  }),
  list_contact_photos: z.looseObject({
    photos: z.array(z.looseObject({ from: encoded(32), rev: integer(1, MAX_U32), photo: encoded(), stored: time, seq: integer(1, MAX_INT) })),
    next: integer(1, MAX_INT).exactOptional(),
  }),
  put_card: z.looseObject({ epoch: integer(1, MAX_U32), at: time }),
  put_line: z.looseObject({ n: integer(0, MAX_U32), line: encoded(32) }),
  put_talk_card: z.looseObject({ rotations: integer(0, MAX_U32), n: integer(1, MAX_U32), at: time }),
  put_talk_wrap: empty,
  get_talk_wraps: z.looseObject({
    wraps: z.array(z.looseObject({ rotations: integer(0, MAX_U32), n: integer(1, MAX_U32), envelope: encoded() })).max(TALK_WRAPS_PER_DEVICE),
  }),
  delete_talk_wraps: empty,
  get_people_self: z.looseObject({
    blocks: z.array(encoded(32)).max(MAX_BLOCKS),
    restricted: z.boolean(),
    terms_ok: z.boolean(),
    card: encoded().exactOptional(),
    test_peers: z.array(encoded(32)).min(1).exactOptional(),
    // From change `chats` (rule 239): the accounts the account's contact rows name, which a backend from before it doesn't answer; and of its
    // line, the id of statement 0 and the newest statement's number and id, both absent with no line.
    contacts: z.array(encoded(32)).max(CONTACT_LIMITS.rows).exactOptional(),
    first: encoded(32).exactOptional(),
    tip: z.looseObject({ n: integer(0, MAX_U32), id: encoded(32) }).exactOptional(),
  }),
  get_person: z.looseObject({
    account: encoded(32),
    first: encoded().exactOptional(),
    line: z.array(encoded()).max(PERSON_LIMITS.page).exactOptional(),
    more: z.literal(true).exactOptional(),
    card: encoded().exactOptional(),
    at: time.exactOptional(),
    // From change `chats` (rule 237): the newest talk card under the identity the account has now, and when it was stored; both or neither.
    talk: encoded().exactOptional(),
    talk_at: time.exactOptional(),
  }),
  list_cards: z.looseObject({
    cards: z
      .array(
        z.looseObject({
          card: encoded(),
          identity: encoded(32),
          rotations: integer(0, MAX_U32),
          stored: time,
          replaced: time.exactOptional(),
          by: z.enum(cardReplacements).exactOptional(),
        }),
      )
      .max(100),
    next: integer(1, MAX_U32).exactOptional(),
    // With `next`, when the page ends inside that epoch: the number of the last card answered, to send back beside `before`.
    seq: integer(1).exactOptional(),
  }),
  list_feedback: z.looseObject({
    reports: z.array(
      z.looseObject({
        id: idText,
        kind: name,
        reason: name.exactOptional(),
        category: name.exactOptional(),
        at: time,
        note: z.boolean(),
        screenshot: z.boolean(),
        answers: integer(0),
        handled: z.looseObject({ reviewer: z.string(), at: time }).exactOptional(),
      }),
    ),
    next: idText.exactOptional(),
  }),
  get_feedback: z.looseObject({
    id: idText,
    kind: name,
    reason: name.exactOptional(),
    reply: z.string().exactOptional(),
    note: z.string().exactOptional(),
    text: z.string().exactOptional(),
    build: z.record(z.string(), z.string()).exactOptional(),
    category: name.exactOptional(),
    screenshot: encoded().exactOptional(),
    at: time,
    handled: z.looseObject({ reviewer: z.string(), at: time }).exactOptional(),
    answerable: z.boolean(),
    answers: z.array(z.looseObject({ id: idText, text: z.string(), reviewer: z.string(), at: time, outcome: z.enum(feedbackAnswerOutcomes) })),
  }),
  post_feedback_handled: z.looseObject({ id: idText, handled: z.looseObject({ reviewer: z.string(), at: time }) }),
  post_feedback_answer: z.looseObject({ id: idText, at: time, outcome: z.enum(feedbackAnswerOutcomes) }),
  // From change `chats` (rule 240), an entry carries a chat's messages, `chat`, in place of `items`: one or the other.
  get_evidence: z.looseObject({
    entries: z
      .array(
        z
          .looseObject({
            at: time,
            items: z
              .array(z.looseObject({ item: encoded(), check: z.enum(evidenceChecks), mine: z.boolean(), replaced: time.exactOptional() }))
              .min(1)
              .max(EVIDENCE_LIMITS.items)
              .exactOptional(),
            chat: z
              .looseObject({
                name: z.string(),
                messages: z
                  .array(
                    z.looseObject({
                      message: encoded(),
                      seq: integer(1),
                      card: encoded(),
                      mine: z.boolean(),
                      check: z.enum(chatEvidenceChecks),
                      line: z.enum(chatEvidenceLines),
                      known: z.boolean(),
                    }),
                  )
                  .min(1)
                  .max(CHAT_EVIDENCE_LIMITS.messages),
              })
              .exactOptional(),
          })
          .refine((entry) => (entry.items === undefined) !== (entry.chat === undefined), "an entry carries items or a chat's messages"),
      )
      .max(PERSON_REPORT_ENTRIES),
  }),
} as const;

/** The answers of the edge's routes (rules 90 to 94 and 141), which the edge Worker serves, not the backend. */
export const edgeResponseSchemas = {
  edge_cancel: z.looseObject({ keyrelease: objectAnswer, sylo: objectAnswer }),
  edge_heads: headsPage,
  edge_place: z.looseObject({ place: z.looseObject(placeMembers) }),
} as const;

export type RouteName = keyof typeof responseSchemas;
export type EdgeRouteName = keyof typeof edgeResponseSchemas;
export type Method = "GET" | "POST" | "PUT" | "DELETE";
/** For a service request: whether the route needs `Sylo-Intent` or refuses it. App-only routes take none. */
export type IntentUse = "needed" | "refused" | "app-only";

export interface Route {
  readonly name: RouteName;
  readonly method: Method;
  readonly path: string;
  readonly summary: string;
  readonly callers: readonly RouteCaller[];
  readonly intent: IntentUse;
  readonly needsAccount: boolean;
  /** Whether an app request to it carries a request proof: every app write does (rule 85). */
  readonly proof: boolean;
  /** Whether that proof must be signed with a presence key, a fresh check of the person: a deletion's and its cancel's (rules 118 and 119). */
  readonly presence: boolean;
  readonly bodyLimit: number;
  readonly query: Readonly<Record<string, z.ZodType>>;
  /** The query members a request must carry: a blob delete's idempotency key (rule 52). */
  readonly requiredQuery: readonly string[];
  /** A JSON body's schema, `"bytes"` for a blob's bytes, or undefined for no body. */
  readonly body: z.ZodType | "bytes" | undefined;
  /** A joiner's body's schema, where it isn't an app's: a joiner's pairing carries its ticket (rule 129). */
  readonly joinerBody: z.ZodType | undefined;
}

/** A route of the edge Worker's (rule 90): it takes no credentials. */
export interface EdgeRoute {
  readonly name: EdgeRouteName;
  readonly method: Method;
  readonly path: string;
  readonly summary: string;
  readonly bodyLimit: number;
  readonly query: Readonly<Record<string, z.ZodType>>;
  readonly body: z.ZodType | undefined;
}

const BOTH: readonly Caller[] = ["service", "app"];
const KEYRELEASE: readonly RouteCaller[] = ["keyrelease"];
/** The review page's routes (rule 180): no other caller calls them, and the page calls nothing else. */
const REVIEW: readonly RouteCaller[] = ["review"];
/** The Slack gateway's routes (rule 216): no other caller calls them, and the gateway calls nothing else. */
const SLACK: readonly RouteCaller[] = ["slack"];
const APP: readonly Caller[] = ["app"];
const SERVICE: readonly Caller[] = ["service"];
/** Your Sylo's routes a host request makes too, as a device or as your Sylo (rule 159). */
const WITH_HOST: readonly RouteCaller[] = ["service", "app", "host"];

interface RouteShape {
  readonly callers: readonly RouteCaller[];
  readonly intent: IntentUse;
  readonly needsAccount?: boolean;
  readonly proof?: boolean;
  readonly presence?: boolean;
  readonly bodyLimit?: number;
  readonly query?: Readonly<Record<string, z.ZodType>>;
  readonly requiredQuery?: readonly string[];
  readonly body?: z.ZodType | "bytes";
  readonly joinerBody?: z.ZodType;
}

function route(routeName: RouteName, method: Method, path: string, summary: string, shape: RouteShape): Route {
  const { callers, intent, needsAccount = true, proof = false, presence = false, bodyLimit = 0, query = {}, requiredQuery = [], body, joinerBody } = shape;
  return { name: routeName, method, path, summary, callers, intent, needsAccount, proof, presence, bodyLimit, query, requiredQuery, body, joinerBody };
}

const appOnly = { callers: APP, intent: "app-only" } as const;
/** The pairing routes an approver's app and a joiner both call (rule 127). */
const appOrJoiner = { callers: ["app", "joiner"], intent: "app-only" } as const;
/** The routes that take no credential alone: a joiner's own, and whether an account was purged (rule 123). */
const joinerOnly = { callers: ["joiner"], intent: "app-only" } as const;
const sylo = { callers: BOTH, intent: "needed" } as const;
const syloOrHost = { callers: WITH_HOST, intent: "needed" } as const;
const cursorPage = (limit: number) => ({ after: decimal(0, MAX_INT), limit: decimal(1, limit) });

/** Every route, as the spec's routes table lists them. */
export const routes: readonly Route[] = [
  route("get_bundle", "GET", "/v1/bundle", "The user's bundle heads, in seq order", {
    callers: ["service", "keyrelease", "app", "host"],
    intent: "refused",
    query: { from: decimal(0, MAX_U32), limit: decimal(1, 100) },
  }),
  route("post_bundle_head", "POST", "/v1/bundle", "Store the next bundle head", {
    ...appOnly,
    needsAccount: false,
    bodyLimit: 3_145_728,
    body: postBundleHeadBodySchema,
  }),
  route("put_device", "PUT", "/v1/devices/{device}", "Register the device the request proof comes from", {
    ...appOnly,
    proof: true,
    bodyLimit: 1024,
    body: putDeviceBodySchema,
  }),
  route("get_devices", "GET", "/v1/devices", "The registered devices", { ...appOnly, needsAccount: false }),
  route("delete_device", "DELETE", "/v1/devices/{device}", "Remove a device's registration", { ...appOnly, proof: true }),
  route("post_intent", "POST", "/v1/intents", "Register an intent, or a renewal after its root, before using it", {
    callers: SERVICE,
    intent: "refused",
    bodyLimit: 16_384,
    body: postIntentBodySchema,
  }),
  route("post_changeset", "POST", "/v1/changesets", "Apply a changeset, all or nothing", {
    ...syloOrHost,
    proof: true,
    bodyLimit: 6_291_456,
    body: postChangesetBodySchema,
  }),
  route("get_record", "GET", "/v1/records/{scope}/{kind}/{id}", "A record's newest version", syloOrHost),
  route("list_records", "GET", "/v1/records/{scope}/{kind}", "The live records of a scope and kind, by id", {
    ...syloOrHost,
    query: { after: idText, limit: decimal(1, 100) },
  }),
  route("get_changes", "GET", "/v1/changes", "The changes of the changesets applied after a cursor", { ...syloOrHost, query: cursorPage(1000) }),
  route("get_epochs", "GET", "/v1/epochs", "How many records and blobs are sealed to each key id", appOnly),
  route("get_usage", "GET", "/v1/usage", "The bytes the user's records and blobs use, and the limit", syloOrHost),
  route("get_plan", "GET", "/v1/plan", "The plan the user is on", { callers: ["service", "host"], intent: "refused" }),
  route("put_storage_room", "PUT", "/v1/usage/room", "Set the bytes past the plan the user's balance carries", {
    callers: ["service"],
    intent: "refused",
    bodyLimit: 256,
    body: putStorageRoomBodySchema,
  }),
  route("list_kinds", "GET", "/v1/kinds", "The scopes and kinds of the live records, but the vault's", { callers: ["host"], intent: "app-only" }),
  route("list_blobs", "GET", "/v1/blobs", "The blobs of the scopes stored now, but the vault's and the packages', by id", {
    callers: ["host"],
    intent: "app-only",
    query: { after: idText, limit: decimal(1, 1000) },
  }),
  route("list_packages", "GET", "/v1/packages", "The package blobs stored now, by id", {
    callers: WITH_HOST,
    intent: "needed",
    query: { after: idText, limit: decimal(1, 1000) },
  }),
  route("put_blob", "PUT", "/v1/blobs/{id}", "Store a blob, once", { ...syloOrHost, proof: true, bodyLimit: 67_108_864, body: "bytes" }),
  route("get_blob", "GET", "/v1/blobs/{id}", "A blob's bytes", syloOrHost),
  route("post_back_records", "POST", "/v1/back/records", "Put back records a move to a computer deleted, at their own versions", {
    ...sylo,
    callers: SERVICE,
    bodyLimit: 6_291_456,
    body: postBackRecordsBodySchema,
  }),
  route("put_back_blob", "PUT", "/v1/back/blobs/{id}", "Put back a blob a move to a computer deleted", {
    ...sylo,
    callers: SERVICE,
    bodyLimit: 67_108_864,
    body: "bytes",
  }),
  route("rewrap_blob", "POST", "/v1/blobs/{id}/rewrap", "Move a blob to another epoch of its scope", {
    ...sylo,
    proof: true,
    bodyLimit: 8192,
    body: rewrapBlobBodySchema,
  }),
  route("delete_blob", "DELETE", "/v1/blobs/{id}", "Delete a blob, once per idempotency key", {
    ...syloOrHost,
    proof: true,
    query: { idem: idempotencyKey },
    requiredQuery: ["idem"],
  }),
  route("post_unlock_log", "POST", "/v1/unlock-log", "Append an entry to the Unlock Log", {
    ...syloOrHost,
    proof: true,
    bodyLimit: 131_072,
    body: postUnlockLogBodySchema,
  }),
  route("get_unlock_log", "GET", "/v1/unlock-log", "The Unlock Log's entries after a seq, and its head", { ...appOnly, query: cursorPage(100) }),
  route("post_cancel", "POST", "/v1/cancels", "Record a cancel statement for good", {
    callers: WITH_HOST,
    intent: "refused",
    bodyLimit: 4096,
    body: postCancelBodySchema,
  }),
  route("put_scope_wrap", "PUT", "/v1/scope-wraps/{device}/{scope}/{epoch}", "Store the wrap of a scope's epoch for a web device", {
    ...appOnly,
    proof: true,
    bodyLimit: 8192,
    body: putScopeWrapBodySchema,
  }),
  route("get_scope_wraps", "GET", "/v1/scope-wraps/{device}", "The scope wraps held for a web device, read by that device", { ...appOnly, proof: true }),
  route("put_ark_wrap", "PUT", "/v1/ark-wrap", "Store the recovery wrap, replacing the one held", {
    ...appOnly,
    proof: true,
    bodyLimit: 16_384,
    body: putArkWrapBodySchema,
  }),
  route("get_ark_wrap", "GET", "/v1/ark-wrap", "The recovery wrap, for a device joining with the recovery words", appOnly),
  route("put_deposit", "POST", "/v1/deposits", "Store a deposit for the intent it names, replacing the one held", {
    ...appOnly,
    proof: true,
    bodyLimit: 32_768,
    body: putDepositBodySchema,
  }),
  route("get_deposit", "GET", "/v1/deposits/{intent}", "The deposit held for an intent, for the key-release Worker", {
    callers: KEYRELEASE,
    intent: "refused",
  }),
  route("post_release", "POST", "/v1/releases", "Log the receipt of a release the key-release Worker is about to answer", {
    callers: KEYRELEASE,
    intent: "refused",
    bodyLimit: 8192,
    body: postReleaseBodySchema,
  }),
  route("delete_deposit", "DELETE", "/v1/deposits/{intent}", "Delete the deposit held for an intent", {
    callers: ["app", "host"],
    intent: "app-only",
    proof: true,
  }),
  route("put_push_token", "PUT", "/v1/devices/{device}/push", "Set the push token of the device the request proof comes from", {
    ...appOnly,
    proof: true,
    bodyLimit: 8192,
    body: putPushTokenBodySchema,
  }),
  route("delete_push_token", "DELETE", "/v1/devices/{device}/push", "Remove the push token of the device the request proof comes from", {
    ...appOnly,
    proof: true,
  }),
  route(
    "post_notify",
    "POST",
    "/v1/notify",
    "Tell the person's devices that your Sylo has something for them, with its words sealed for devices that open them",
    {
      callers: ["service", "host"],
      intent: "refused",
      bodyLimit: 4096,
      body: postNotifyBodySchema,
    },
  ),
  // No proof and no account: a report changes nothing of the person's data, and a device that can't sign can still say what went wrong.
  // A person report needs the user's account (rule 179), which `needsAccountFor` says from its body.
  route("post_feedback", "POST", "/v1/feedback", "Send the team a report of a reply of your Sylo's, of an issue with the app, or of a person", {
    ...appOnly,
    needsAccount: false,
    bodyLimit: 6_291_456,
    body: postFeedbackBodySchema,
  }),
  route("post_deletion", "POST", "/v1/deletion", "Ask for the account's deletion, after the wait, with a presence key's proof", {
    ...appOnly,
    proof: true,
    presence: true,
  }),
  route("delete_deletion", "DELETE", "/v1/deletion", "Cancel the account's pending deletion, with a presence key's proof", {
    ...appOnly,
    proof: true,
    presence: true,
  }),
  // No account needed: a user with no key bundle has no deletion, and the answer is `{}` (rule 120).
  route("get_deletion", "GET", "/v1/deletion", "The account's deletion, while it has one", { ...appOnly, needsAccount: false }),
  route("get_purged", "GET", "/v1/purged/{account}", "Whether the account was deleted and purged, for a device whose session went with it", joinerOnly),
  // No proof: the asking device is on no head yet, and the ask changes nothing of the person's data (rule 154).
  route("post_join_notice", "POST", "/v1/join-notice", "Ask the person's listed devices to approve this signed-in device, with a fixed alert", appOnly),
  route("get_join_notice", "GET", "/v1/join-notice", "When a device last asked to join, while that was under 5 minutes ago", appOnly),
  route("post_pairing", "POST", "/v1/pairings", "Make a pairing and get its lookup, as the side that shows the code", {
    ...appOrJoiner,
    proof: true,
    bodyLimit: 1024,
    body: postPairingBodySchema,
    joinerBody: postPairingJoinerBodySchema,
  }),
  route("find_pairing", "GET", "/v1/pairings/find/{lookup}", "Find the pairing whose code works with this lookup, as the side that read it", appOrJoiner),
  route("post_answer", "POST", "/v1/pairings/{pairing}/answer", "Answer a joiner's pairing with the approver's share", {
    ...appOnly,
    proof: true,
    bodyLimit: 1024,
    body: postAnswerBodySchema,
  }),
  route("post_offer", "POST", "/v1/pairings/{pairing}/offer", "Send the joiner's offer and place, with its share when it answers", {
    ...joinerOnly,
    bodyLimit: 16_384,
    body: postOfferBodySchema,
  }),
  route("poll_pairing", "POST", "/v1/pairings/{pairing}/poll", "The pairing's state, as the joiner waits, then its transfer and session", {
    ...joinerOnly,
    bodyLimit: 1024,
    body: pollPairingBodySchema,
  }),
  route("get_pairing", "GET", "/v1/pairings/{pairing}", "A pairing of the user's, with what the joiner sent", appOnly),
  route(
    "post_approval",
    "POST",
    "/v1/pairings/{pairing}/approval",
    "Approve the joiner with the transfer: a device needs a presence key's proof or the presence-signed head that adds it, a browser any key's",
    {
      ...appOnly,
      proof: true,
      bodyLimit: 3_145_728,
      body: postApprovalBodySchema,
    },
  ),
  route("delete_pairing", "DELETE", "/v1/pairings/{pairing}", "Decline a pairing", { ...appOnly, proof: true }),
  // From 1.50 (rules 178 to 188): blocks, the review page's routes, standing, the terms record and, at the end, invites.
  route("put_block", "PUT", "/v1/blocks/{account}", "Block an account, whether or not the backend holds it", { ...appOnly, proof: true }),
  route("delete_block", "DELETE", "/v1/blocks/{account}", "Remove the user's block of an account", { ...appOnly, proof: true }),
  route("list_blocks", "GET", "/v1/blocks", "The user's own blocks, by the blocked account id's bytes", {
    ...appOnly,
    query: { after: pathParams.account, limit: decimal(1, 1000) },
  }),
  route("list_reports", "GET", "/v1/ops/reports", "The open person reports, oldest first, for the review page", {
    callers: REVIEW,
    intent: "refused",
    needsAccount: false,
    query: { after: pathParams.report, limit: decimal(1, 100) },
  }),
  route(
    "post_review",
    "POST",
    "/v1/ops/reports/{report}/review",
    "Dismiss, warn, restrict, escalate or close the group of a person report, recorded with the reviewer",
    {
      callers: REVIEW,
      intent: "refused",
      needsAccount: false,
      bodyLimit: 4096,
      body: postReviewBodySchema,
    },
  ),
  route("post_lift", "POST", "/v1/ops/restrictions/{account}/lift", "Lift an account's restriction, recorded with the reviewer", {
    callers: REVIEW,
    intent: "refused",
    needsAccount: false,
    bodyLimit: 4096,
    body: postLiftBodySchema,
  }),
  route("get_standing", "GET", "/v1/standing", "The user's own standing: restricted or not, the newest warning, and the terms recorded", appOnly),
  route("put_terms", "PUT", "/v1/terms", "Record the newest Terms version the person accepted, and no word of them", {
    ...appOnly,
    proof: true,
    bodyLimit: 256,
    body: putTermsBodySchema,
  }),
  route("put_ai_consent", "PUT", "/v1/ai-consent", "Record the newest version of the AI consent the person said yes to, and no word of it", {
    ...appOnly,
    proof: true,
    bodyLimit: 256,
    body: putAiConsentBodySchema,
  }),
  route("delete_ai_consent", "DELETE", "/v1/ai-consent", "Withdraw the person's AI consent: its record goes", { ...appOnly, proof: true }),
  route("post_invite", "POST", "/v1/invites", "Make an invite: its id, kind, the hash of its lookup key and the invite card's box, never its secret", {
    ...appOnly,
    proof: true,
    bodyLimit: 4096,
    body: postInviteBodySchema,
  }),
  route("delete_invite", "DELETE", "/v1/invites/{invite}", "Cancel one of the user's invites that isn't used", { ...appOnly, proof: true }),
  route("list_invites", "GET", "/v1/invites", "The user's own kept invites, newest first", {
    ...appOnly,
    query: { after: pathParams.invite, limit: decimal(1, 100) },
  }),
  route(
    "post_redemption",
    "POST",
    "/v1/invites/{invite}/redemption",
    "Redeem an invite with the lookup key its link derives, the join proof, the redeemer's first id and its card's box",
    {
      ...appOnly,
      proof: true,
      bodyLimit: 4096,
      body: postRedemptionBodySchema,
    },
  ),
  // From 1.76 (rules 229 to 233): a look before joining, which changes nothing and takes no proof; "Not them"; the redeemer's redemptions;
  // contact rows and their cards. `list_redemptions`'s path never matches an invite id, which is 22 characters.
  route("post_invite_peek", "POST", "/v1/invites/{invite}/peek", "Look at an invite before joining: its card and the inviter's record; changes nothing", {
    ...appOnly,
    bodyLimit: 1024,
    body: postInvitePeekBodySchema,
  }),
  route("post_invite_undo", "POST", "/v1/invites/{invite}/undo", "Not them: undo a redemption of the user's invite within 30 days of it", {
    ...appOnly,
    proof: true,
  }),
  route("list_redemptions", "GET", "/v1/invites/redeemed", "The kept invites the user used, newest first, with whether each was undone", {
    ...appOnly,
    query: { after: pathParams.invite, limit: decimal(1, 100) },
  }),
  route("list_contacts", "GET", "/v1/contacts", "The user's own contact rows, by the contact's account id's bytes", {
    ...appOnly,
    query: { after: pathParams.account, limit: decimal(1, CONTACT_LIMITS.listPage) },
  }),
  route("delete_contact", "DELETE", "/v1/contacts/{account}", "Delete the user's row naming an account, and the user's card to it", {
    ...appOnly,
    proof: true,
  }),
  route("put_contact_cards", "PUT", "/v1/contact-cards", "Store the user's card boxes to contacts its rows name, the highest rev kept", {
    ...appOnly,
    proof: true,
    bodyLimit: 262_144,
    body: putContactCardsBodySchema,
  }),
  route("list_contact_cards", "GET", "/v1/contact-cards", "The card boxes written to the user by accounts its rows name, by seq", {
    ...appOnly,
    query: { after: decimal(0, MAX_INT), limit: decimal(1, CONTACT_LIMITS.cardsPage) },
  }),
  route("put_contact_photos", "PUT", "/v1/contact-photos", "Store the user's photo boxes to contacts its rows name, the highest rev kept", {
    ...appOnly,
    proof: true,
    bodyLimit: 589_824,
    body: putContactPhotosBodySchema,
  }),
  route("list_contact_photos", "GET", "/v1/contact-photos", "The photo boxes written to the user by accounts its rows name, by seq", {
    ...appOnly,
    query: { after: decimal(0, MAX_INT), limit: decimal(1, CONTACT_LIMITS.photosPage) },
  }),
  // From 1.54 (rules 203 to 207 and 209; rule 208's route, `get_evidence`, is at the end, from 1.74): the person record. `get_people_self` comes
  // before `get_person`, whose path would take `self` as an account.
  route("put_card", "PUT", "/v1/people/card", "Store the account's peer card, checked against its stored chain", {
    ...appOnly,
    proof: true,
    bodyLimit: 8192,
    body: putCardBodySchema,
  }),
  route("put_line", "PUT", "/v1/people/line", "Begin the account's line, or start it over, with one first statement", {
    ...appOnly,
    proof: true,
    bodyLimit: 4096,
    body: putLineBodySchema,
  }),
  // From change `chats` (rule 236).
  route("put_talk_card", "PUT", "/v1/people/talk-card", "Store the account's talk card, checked against its stored chain, one for each number", {
    ...appOnly,
    proof: true,
    bodyLimit: 4096,
    body: putTalkCardBodySchema,
  }),
  // From change `talk-wraps` (rule 244): a web device's talk secrets, which a full device puts and takes back, and the web device alone reads.
  route("put_talk_wrap", "PUT", "/v1/talk-wraps/{device}/{rotations}/{n}", "Store the wrap of a talk secret for a web device", {
    ...appOnly,
    proof: true,
    bodyLimit: 4096,
    body: putTalkWrapBodySchema,
  }),
  route("get_talk_wraps", "GET", "/v1/talk-wraps/{device}", "The talk wraps held for a web device, read by that device", { ...appOnly, proof: true }),
  route("delete_talk_wraps", "DELETE", "/v1/talk-wraps/{device}", "Delete every talk wrap of a web device, when its chats are taken back", {
    ...appOnly,
    proof: true,
  }),
  route("get_people_self", "GET", "/v1/people/self", "What a person's own Sylo needs to run the route: its blocks, standing, card, contacts and test pairs", {
    callers: SERVICE,
    intent: "refused",
  }),
  route("get_person", "GET", "/v1/people/{account}", "An account's line, newest card and newest talk card, for an account related to it", {
    callers: BOTH,
    intent: "refused",
    query: { n: decimal(0, MAX_U32) },
  }),
  route("list_cards", "GET", "/v1/ops/people/{account}/cards", "An account's card history, highest epoch first, for the review page", {
    callers: REVIEW,
    intent: "refused",
    needsAccount: false,
    query: { before: decimal(0, MAX_U32), seq: decimal(1, MAX_INT), limit: decimal(1, 100) },
  }),
  // From 1.55 (rules 216 to 218): the Slack gateway's install record.
  route("put_slack_install", "PUT", "/v1/slack/installs/{team}", "Store a Slack workspace's install, its bot token sealed by the edge", {
    callers: SLACK,
    intent: "refused",
    needsAccount: false,
    bodyLimit: 4096,
    body: putSlackInstallBodySchema,
  }),
  route("get_slack_install", "GET", "/v1/slack/installs/{team}", "A Slack workspace's install, while it has one", {
    callers: SLACK,
    intent: "refused",
    needsAccount: false,
  }),
  route("delete_slack_install", "DELETE", "/v1/slack/installs/{team}", "Remove a Slack workspace's install", {
    callers: SLACK,
    intent: "refused",
    needsAccount: false,
  }),
  route("put_slack_state", "PUT", "/v1/slack/states/{state}", "Remember a single-use install state until it expires", {
    callers: SLACK,
    intent: "refused",
    needsAccount: false,
    bodyLimit: 256,
    body: putSlackStateBodySchema,
  }),
  route("take_slack_state", "POST", "/v1/slack/states/{state}/take", "Spend an install state: true once, while it has not expired", {
    callers: SLACK,
    intent: "refused",
    needsAccount: false,
  }),
  // From 1.60 (rule 219): the Slack link. The edge's side is the slack class's; the device's side is the person's own, under /v1/slack-link/ so that
  // everything under /v1/slack/ stays the Slack class's alone.
  route("get_slack_link_label", "GET", "/v1/slack/link-states/{state}", "The label of the account a live link state is for, and nothing else", {
    callers: SLACK,
    intent: "refused",
    needsAccount: false,
  }),
  route("post_slack_link_verify", "POST", "/v1/slack/link-states/{state}/verify", "Check the one-time code of a link state, five tries", {
    callers: SLACK,
    intent: "refused",
    needsAccount: false,
    bodyLimit: 128,
    body: postSlackLinkVerifyBodySchema,
  }),
  route("put_slack_link_half", "PUT", "/v1/slack/link-states/{state}/half", "Store the Slack half of a link: the verified workspace and person, once", {
    callers: SLACK,
    intent: "refused",
    needsAccount: false,
    bodyLimit: 1024,
    body: putSlackLinkHalfBodySchema,
  }),
  route("get_slack_link", "GET", "/v1/slack/links/{team}/{slack_user}", "The account a Slack identity is linked to, while it is", {
    callers: SLACK,
    intent: "refused",
    needsAccount: false,
  }),
  route("delete_slack_links", "DELETE", "/v1/slack/links/{team}", "Remove every link of one Slack workspace", {
    callers: SLACK,
    intent: "refused",
    needsAccount: false,
  }),
  route("post_slack_link_state", "POST", "/v1/slack-link/states", "Ask for a single-use state to link a Slack identity to this account", {
    ...appOnly,
    needsAccount: true,
  }),
  route("get_slack_link_state", "GET", "/v1/slack-link/states/{state}", "A link state's progress: waiting for Slack, or ready to confirm", appOnly),
  route("post_slack_link_confirm", "POST", "/v1/slack-link/states/{state}/confirm", "Link the Slack identity the state holds to this account", {
    ...appOnly,
    proof: true,
  }),
  route("get_slack_links", "GET", "/v1/slack-link/links", "This account's Slack links", appOnly),
  route("delete_slack_link", "DELETE", "/v1/slack-link/links/{team}", "Unlink this account from a Slack workspace", { ...appOnly, proof: true }),
  // From 1.74 (rule 208): a person report's evidence, each item with the check made when its entry came, for the review page alone. The reviewer
  // who reads it is named, as the routes that act on a report name theirs, and the read is recorded.
  route("get_evidence", "GET", "/v1/ops/reports/{report}/evidence", "A person report's evidence, each item with its check, recorded with the reviewer", {
    callers: REVIEW,
    intent: "refused",
    needsAccount: false,
    query: { reviewer: reviewerQuery },
    requiredQuery: ["reviewer"],
  }),
  // From change `reports-panel` (rule 241): the reports to the team, for the review page alone. The list holds no word of a report; a read names its
  // reviewer, and is recorded.
  route("list_feedback", "GET", "/v1/ops/feedback", "The reports to the team, without a word of them, for the review page", {
    callers: REVIEW,
    intent: "refused",
    needsAccount: false,
    query: { after: pathParams.report, limit: decimal(1, 100), show: z.enum(feedbackShown) },
  }),
  route("get_feedback", "GET", "/v1/ops/feedback/{report}", "A report to the team, whole, with its answers, recorded with the reviewer", {
    callers: REVIEW,
    intent: "refused",
    needsAccount: false,
    query: { reviewer: reviewerQuery },
    requiredQuery: ["reviewer"],
  }),
  route("post_feedback_handled", "POST", "/v1/ops/feedback/{report}/handled", "Mark a report to the team handled, by the reviewer named", {
    callers: REVIEW,
    intent: "refused",
    needsAccount: false,
    bodyLimit: 4096,
    body: postFeedbackHandledBodySchema,
  }),
  route("post_feedback_answer", "POST", "/v1/ops/feedback/{report}/answers", "Email the person who sent a report the reviewer's answer, once for its id", {
    callers: REVIEW,
    intent: "refused",
    needsAccount: false,
    bodyLimit: 32_768,
    body: postFeedbackAnswerBodySchema,
  }),
];

/** The edge's route the backend alone calls, with a purge token, once it purged an account (rule 122): no body, and `{}` once both objects are wiped. */
export const edgePurgeRoute = { name: "edge_purge", method: "POST", path: "/v1/purge/{account}", bodyLimit: 0 } as const;
const PURGE_TARGET = /^\/v1\/purge\/([A-Za-z0-9_-]{43})$/;

/** `edge_purge`'s target for an account. */
export function purgeTarget(account: Uint8Array): string {
  return `/v1/purge/${encodeBase64url(account)}`;
}

/** The account an `edge_purge` target names, exactly as rule 2 writes it, or undefined for any other target. */
export function purgedAccount(target: string): Uint8Array | undefined {
  const [, text] = target.match(PURGE_TARGET) ?? [];
  const account = text === undefined ? undefined : decodeBase64url(text);
  return account?.length === 32 && encodeBase64url(account) === text ? account : undefined;
}

/**
 * From change `groups`: the edge's route the backend alone calls, with a close token, once a reviewer closed a group (rule 242): no body, and `{}`
 * once the group's object has set its `closed` mark.
 */
export const edgeCloseRoute = { name: "edge_close", method: "POST", path: "/v1/close/{chat}", bodyLimit: 0 } as const;
const CLOSE_TARGET = /^\/v1\/close\/(g\.[A-Za-z0-9_-]{22})$/;

/** Whether `text` is a group's name written one way: `g.` and base64url of 16 bytes (crypto objects rule 377). */
export function isGroupName(text: string): boolean {
  const id = GROUP_NAME.test(text) ? decodeBase64url(text.slice(2)) : undefined;
  return id?.length === 16 && encodeBase64url(id) === text.slice(2);
}

/** `edge_close`'s target for a group. */
export function closeTarget(chat: string): string {
  if (!isGroupName(chat)) {
    throw new RangeError("edge_close closes a group, named g. and 22 characters");
  }
  return `/v1/close/${chat}`;
}

/** The group an `edge_close` target names, exactly as rule 2 writes it, or undefined for any other target. */
export function closedChat(target: string): string | undefined {
  const [, chat] = target.match(CLOSE_TARGET) ?? [];
  return chat !== undefined && isGroupName(chat) ? chat : undefined;
}

/** The edge Worker's routes, as the spec's second routes table lists them. */
export const edgeRoutes: readonly EdgeRoute[] = [
  {
    name: "edge_cancel",
    method: "POST",
    path: "/v1/cancel/{account}",
    summary: "Pass a head or a cancel statement to the account's per-person object and Durable Object",
    bodyLimit: 3_145_728,
    query: {},
    body: edgeCancelBodySchema,
  },
  {
    name: "edge_heads",
    method: "GET",
    path: "/v1/heads/{account}",
    summary: "The heads the account's per-person object keeps, for a recovering device",
    bodyLimit: 0,
    query: { from: decimal(0, MAX_U32), limit: decimal(1, 100) },
    body: undefined,
  },
  {
    name: "edge_place",
    method: "GET",
    path: "/v1/place",
    summary: "A place token: where the edge saw the request come from, signed with its service key",
    bodyLimit: 0,
    query: {},
    body: undefined,
  },
];

/** The most bytes each header of rules 82, 85 and 157 holds. */
export const headerLimits = { activation: 2048, activationRequest: 2048, receipt: 4096, proof: 2048, hostProof: 2048, move: 2048 } as const;

/** The schema of a path parameter, by name. */
export function pathParamSchema(param: string): z.ZodType {
  const schema = Object.hasOwn(pathParams, param) ? pathParams[param as keyof typeof pathParams] : undefined;
  if (schema === undefined) {
    throw new Error(`no schema for path parameter ${param}`);
  }
  return schema;
}

/** The headers of rules 11, 82 and 85 that rule 10's step 8 checks, each with its value when sent once. */
export interface RequestHeaders {
  /** The `Sylo-Intent` header's value, if the request carries one; its format is checked with the signature, before this. */
  readonly intent?: string | undefined;
  /** The `Sylo-Activation`, `Sylo-Activation-Request` and `Sylo-Receipt` headers' values (rule 82), each if sent once. */
  readonly activation?: string | undefined;
  readonly activationRequest?: string | undefined;
  readonly receipt?: string | undefined;
  /** The `Sylo-Proof` header's value (rule 85), if sent once. */
  readonly proof?: string | undefined;
  /** Whether one of the headers of rules 82 and 85, or `Sylo-Intent` with an app request, came more than once. */
  readonly repeated?: boolean | undefined;
}

export interface RequestInput extends RequestHeaders {
  readonly credentials: RequestCredentials;
  readonly method: string;
  /** The path and query, exactly as the request line carries them. */
  readonly target: string;
  /** A JSON route's body text; for other routes, whatever body came, or undefined for none. */
  readonly body?: string | undefined;
}

type Refused = { readonly ok: false; readonly code: ApiErrorCode };

export type DecodedRequest =
  | {
      readonly ok: true;
      readonly route: Route;
      readonly caller: RouteCaller;
      readonly params: Readonly<Record<string, string | number>>;
      readonly body: unknown;
    }
  | Refused;

/** A route a target names, with the target's path segments and query, as `matchRoute` read them. */
export interface MatchedRoute {
  readonly route: Route;
  readonly segments: readonly string[];
  readonly query: string | undefined;
}

/** What rule 10's steps 8 and 9 read: the headers, and a JSON route's body as text or as the bytes that came, which must be UTF-8. */
export interface RequestParts extends RequestHeaders {
  readonly body?: string | Uint8Array | undefined;
}

export type DecodedParts = { readonly ok: true; readonly params: Readonly<Record<string, string | number>>; readonly body: unknown } | Refused;

const CALLERS: Readonly<Record<Credentials, Caller | "host" | undefined>> = {
  signature: "service",
  bearer: "app",
  host: "host",
  both: undefined,
  none: undefined,
};

/**
 * The checks of a request that need no state, as the spec's rule 10 orders them (steps 1 to 5, 8 and 9, taking every credential as valid), then
 * rule 26's first step and rule 86's. Verifying the credentials, the user, the account, the intent and the activation are the backend's, which
 * runs the same checks in phases around its own: `matchRoute`, the body's length, `callerOf`, then `decodeParts`.
 */
export function decodeRequest(request: RequestInput): DecodedRequest {
  const found = matchRoute(request.method, request.target);
  if (!found.ok) {
    return found;
  }
  if (utf8Length(request.body ?? "") > found.matched.route.bodyLimit) {
    return refuse("too_large");
  }
  const caller = signedCaller(found.matched.route, request.credentials);
  if (!caller.ok) {
    return caller;
  }
  const parts = decodeParts(found.matched, caller.caller, request);
  return parts.ok ? { ok: true, route: found.matched.route, caller: caller.caller, params: parts.params, body: parts.body } : parts;
}

/** Rule 10's steps 1 and 2: a target of rule 2's form, then a route with its method and path. */
export function matchRoute(method: string, target: string): { readonly ok: true; readonly matched: MatchedRoute } | Refused {
  if (!TARGET.test(target)) {
    return refuse("invalid_request");
  }
  const [path = "", query] = target.split("?");
  const segments = path.split("/").slice(1);
  const found = routes.find((candidate) => candidate.method === method && matches(candidate.path, segments));
  return found === undefined ? refuse("not_found") : { ok: true, matched: { route: found, segments, query } };
}

/**
 * Rule 10's steps 4 and 5: the caller the credentials make, and whether the route takes it. No credential is a joiner's request to a route
 * that takes one (rule 9), and no request at all to any other.
 */
export function callerOf(found: Route, credentials: Credentials): { readonly ok: true; readonly caller: Caller | "joiner" | "host" } | Refused {
  if (credentials === "none" && found.callers.includes("joiner")) {
    return { ok: true, caller: "joiner" };
  }
  const caller = CALLERS[credentials];
  if (caller === undefined) {
    return refuse("unauthenticated");
  }
  return found.callers.includes(caller) ? { ok: true, caller } : refuse("caller_not_allowed");
}

/** Rule 10's step 5 for a key-release request (rule 104): only the routes that list the key-release Worker take it. */
export function keyreleaseCaller(found: Route): { readonly ok: true; readonly caller: RouteCaller } | Refused {
  return found.callers.includes("keyrelease") ? { ok: true, caller: "keyrelease" } : refuse("caller_not_allowed");
}

/** Rule 10's step 5 for a review request (rule 180): only the review page's routes take it, and they take no other caller. */
export function reviewCaller(found: Route): { readonly ok: true; readonly caller: RouteCaller } | Refused {
  return found.callers.includes("review") ? { ok: true, caller: "review" } : refuse("caller_not_allowed");
}

/** Rule 10's step 5 for a Slack gateway request (rule 216): only the Slack routes take it, and they take no other caller. */
export function slackCaller(found: Route): { readonly ok: true; readonly caller: RouteCaller } | Refused {
  return found.callers.includes("slack") ? { ok: true, caller: "slack" } : refuse("caller_not_allowed");
}

// A signed request's caller by the list its key is on (rules 14, 104 and 180), as the vectors name the credentials.
function signedCaller(found: Route, credentials: RequestCredentials): { readonly ok: true; readonly caller: RouteCaller } | Refused {
  if (credentials === "keyrelease") {
    return keyreleaseCaller(found);
  }
  if (credentials === "slack") {
    return slackCaller(found);
  }
  return credentials === "review" ? reviewCaller(found) : callerOf(found, credentials);
}

/** Rule 10's steps 8 and 9, then rule 26's first step for a service request to a route that takes an intent, and rule 86's for an app write. */
export function decodeParts(matched: MatchedRoute, caller: RouteCaller, parts: RequestParts): DecodedParts {
  const { route: found, segments, query } = matched;
  const takesIntent = caller === "service" && found.intent === "needed";
  const takesProof = caller === "app" && found.proof;
  const params = readParams(found, segments, query);
  if (params === undefined || parts.repeated === true || !headersAllowed(parts, takesIntent, takesProof)) {
    return refuse("invalid_request");
  }
  const schema = caller === "joiner" && found.joinerBody !== undefined ? found.joinerBody : found.body;
  const body = schema === undefined || schema === "bytes" ? { ok: true as const, value: null } : decodeBody(schema, bodyText(parts.body));
  if (!body.ok) {
    return body;
  }
  const missing = missingHeader(parts, takesIntent, takesProof);
  return missing === undefined ? { ok: true, params, body: body.value } : refuse(missing);
}

// Bytes that aren't UTF-8 become text strict JSON refuses as malformed, which is rule 10's step 9 for them.
function bodyText(body: string | Uint8Array | undefined): string {
  if (body === undefined || typeof body === "string") {
    return body ?? "";
  }
  return decodeUtf8(body) ?? "\uD800";
}

// Rule 26's first step, then rule 86's: what a request to a route that takes an intent or a proof must carry, checked once the body decoded.
function missingHeader(request: RequestHeaders, takesIntent: boolean, takesProof: boolean): ApiErrorCode | undefined {
  if (takesIntent && request.intent === undefined) {
    return "intent_required";
  }
  if (takesIntent && (request.activation === undefined || request.activationRequest === undefined)) {
    return "activation_required";
  }
  return takesProof && request.proof === undefined ? "proof_required" : undefined;
}

export interface EdgeRequestInput {
  readonly credentials: RequestCredentials;
  readonly method: string;
  /** The path and query, exactly as the request line carries them. */
  readonly target: string;
  readonly body?: string | undefined;
}

export type DecodedEdgeRequest =
  | { readonly ok: true; readonly route: EdgeRoute; readonly params: Readonly<Record<string, string | number>>; readonly body: unknown }
  | Refused;

/** The checks of a request to the edge's routes that need no state, as rule 92 orders them; the source's limit is the edge's, after the credentials. */
export function decodeEdgeRequest(request: EdgeRequestInput): DecodedEdgeRequest {
  if (!TARGET.test(request.target)) {
    return refuse("invalid_request");
  }
  const [path = "", query] = request.target.split("?");
  const segments = path.split("/").slice(1);
  const found = edgeRoutes.find((candidate) => candidate.method === request.method && matches(candidate.path, segments));
  if (found === undefined) {
    return refuse("not_found");
  }
  if (utf8Length(request.body ?? "") > found.bodyLimit) {
    return refuse("too_large");
  }
  const params = request.credentials === "none" ? readParams(found, segments, query) : undefined;
  if (params === undefined) {
    return refuse("invalid_request");
  }
  const body = found.body === undefined ? { ok: true as const, value: null } : decodeBody(found.body, request.body ?? "");
  return body.ok ? { ok: true, route: found, params, body: body.value } : body;
}

function refuse(code: ApiErrorCode): Refused {
  return { ok: false, code };
}

function decodeBody(schema: z.ZodType, text: string): { readonly ok: true; readonly value: unknown } | Refused {
  if (jsonDepth(text) > MAX_JSON_DEPTH) {
    return refuse("malformed");
  }
  const parsed = parseStrictJson(text);
  if (!parsed.ok || typeof parsed.value !== "object" || parsed.value === null || Array.isArray(parsed.value)) {
    return refuse("malformed");
  }
  const checked = schema.safeParse(parsed.value);
  return checked.success ? { ok: true, value: checked.data } : refuse("invalid_request");
}

/** How deep a JSON text's arrays and objects nest, counting brackets outside strings, before anything parses it. */
export function jsonDepth(text: string): number {
  let depth = 0;
  let deepest = 0;
  let inString = false;
  let escaped = false;
  for (const char of text) {
    if (inString) {
      inString = escaped || char !== '"';
      escaped = !escaped && char === "\\";
    } else if (char === '"') {
      inString = true;
    } else if (char === "[" || char === "{") {
      depth += 1;
      deepest = Math.max(deepest, depth);
    } else if (char === "]" || char === "}") {
      depth -= 1;
    }
  }
  return deepest;
}

function matches(path: string, segments: readonly string[]): boolean {
  const pattern = path.split("/").slice(1);
  return pattern.length === segments.length && pattern.every((part, index) => part.startsWith("{") || part === segments[index]);
}

type ParamRoute = Pick<Route, "path" | "query"> & { readonly requiredQuery?: readonly string[] };

function readParams(found: ParamRoute, segments: readonly string[], query: string | undefined): Record<string, string | number> | undefined {
  const params: Record<string, string | number> = {};
  const pattern = found.path.split("/").slice(1);
  for (const [index, part] of pattern.entries()) {
    const value = part.startsWith("{") ? checkedValue(pathParamSchema(part.slice(1, -1)), segments[index]) : part;
    if (value === undefined) {
      return undefined;
    }
    if (part.startsWith("{")) {
      params[part.slice(1, -1)] = value;
    }
  }
  return readQuery(found, query, params);
}

// Rule 3: each query member the route lists, once, in its format; then every member the route requires.
function readQuery(found: ParamRoute, query: string | undefined, params: Record<string, string | number>): Record<string, string | number> | undefined {
  for (const member of query === undefined ? [] : query.split("&")) {
    const [key = "", text] = member.split("=");
    const value = Object.hasOwn(found.query, key) && !Object.hasOwn(params, key) ? checkedValue(found.query[key], text) : undefined;
    if (value === undefined) {
      return undefined;
    }
    params[key] = value;
  }
  return (found.requiredQuery ?? []).every((key) => Object.hasOwn(params, key)) ? params : undefined;
}

function checkedValue(schema: z.ZodType | undefined, text: string | undefined): string | number | undefined {
  const checked = schema?.safeParse(text);
  return checked?.success === true && (typeof checked.data === "string" || typeof checked.data === "number") ? checked.data : undefined;
}

// Rule 10's step 8 for headers: an intent and the activation's headers only from a service request to a route that takes an intent, a proof only
// from an app request to a route that takes one, each in its format.
function headersAllowed(request: RequestHeaders, takesIntent: boolean, takesProof: boolean): boolean {
  const activation = [
    [request.activation, headerLimits.activation],
    [request.activationRequest, headerLimits.activationRequest],
    [request.receipt, headerLimits.receipt],
  ] as const;
  const activationOk = activation.every(([value, limit]) => value === undefined || (takesIntent && headerBytes(value, limit)));
  const proofOk = request.proof === undefined || (takesProof && headerBytes(request.proof, headerLimits.proof));
  return (request.intent === undefined || takesIntent) && activationOk && proofOk;
}

function headerBytes(text: string, limit: number): boolean {
  const length = BASE64URL.test(text) ? decodeBase64url(text)?.length : undefined;
  return length !== undefined && length >= 1 && length <= limit;
}
