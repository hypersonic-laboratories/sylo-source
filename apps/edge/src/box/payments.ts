// Paying from the card store on your Sylo's side (the client protocol, rules 655 to 664; the commands spec, rule 107; the browser-box spec,
// rules 92 to 102 and 118). At a checkout whose card field sits in a recognised processor's frame, your Sylo opens a payment request on the
// person's full devices with the box's own read of the merchant and the total; the first approval that passes the core's check is taken; the
// box reads the checkout again, types the processor's test card and holds back the one request to the processor, which your Sylo relays to
// the approving device alone and whose answer it relays back. The held request and the answer live in this instance alone, while the payment
// runs, never in storage, a log or anything the model reads; the model learns only how the payment ended. A payment request itself (who, what,
// how much, the approval the device signed) outlives this instance: the person takes minutes on their phone, and a restart in them must not lose
// the purchase. It is kept sealed in the object's storage with a content-free index (its id, its run, where it stands, when it lapses), a restart
// reads it back once keys are held (`restore`), and the object's alarm lapses it (`alarm`). One tap stops payments, kept as a
// content-free boolean in the object's storage. At a token recogniser (rules 753 to 756) the outcome is `submitted`, the request goes only to
// connections of minor 67 or more, and when the processor asks for the card again a follow-up request takes the second request's approval.
import type { BrowserAnswer, FillField, HeldPurchase, HostArg } from "@sylo/cli/context";
import type { PaymentRequest, Result, VerifiedApproval } from "@sylo/crypto";
import { WINDOW_CLOSES } from "@sylo/loop/runs";
import type { OutcomeInbox, TurnOutcome } from "@sylo/loop/turns";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import {
  type BoxCheckout,
  type BoxPayOffer,
  PAY_PART_BYTES,
  readBoxCheckout,
  readBoxPayFulfilled,
  readBoxPayHeld,
  readBoxPayOffer,
} from "@sylo/protocol/box/ops";
import { writeHeads } from "@sylo/protocol/box/pay-heads";
import { isTokenRecogniser, type Recogniser, readAnswer, recogniserById } from "@sylo/protocol/box/recognisers";
import { registrableDomain } from "@sylo/protocol/box/registrable-domain";
import {
  PAY_MINOR,
  PAY_REPEAT_MINOR,
  PAY_SENT_CODES,
  type PayAnswerFrame,
  type PayApproveFrame,
  type PayDeclineFrame,
  type PayFailedFrame,
  type PayFrame,
  type PayRequestFrame,
  type PayStopFrame,
  type PayWaitingFrame,
  type ServerFrame,
  TOKEN_PAY_MINOR,
} from "@sylo/protocol/client/frames";
import type { Log } from "../log.ts";

/** How long a payment request stays open: 15 minutes, before the box's pending payment lapses (rule 655; provisional). */
export const PAY_REQUEST_MS = 15 * 60_000;
/** How long your Sylo waits for the approving device's answer once it has the held request (rule 661; provisional). */
export const PAY_ANSWER_MS = 120_000;
/** How long a follow-up stays open, so it lapses before the box's hold of the second request (rule 755; provisional). */
export const FOLLOW_UP_MS = 240_000;
/**
 * How long a request that waits on the person stays open once the Chrome it depends on drops its link: about 20 s, long enough for a blip of the network, the 5 s cut
 * of a rig and a Chrome that restarts, and far shorter than the 10 minutes a session of commands and reads is kept (`SESSION_AWAY_MS`). A request already `paying`
 * is not held to it: it may have sent the card, and runs to its outcome or `failed`. The devices are told at once that the link is away, so the person sees why
 * Pay is down while the clock runs.
 */
export const PAY_LINK_GRACE_MS = 20_000;
/** The most outcomes held for the conversation, from tasks that ended before their payment did: the newest stay. */
const MOST_FOR_TURNS = 8;
/** Where the stop is kept in the object's storage: whether it is on and when it was set, content-free (rule 662). */
export const PAY_STOP_KEY = "pay.stop";
/** Where the content-free index of the requests kept across a restart is: each id with its run, where it stands and when it lapses. */
export const PAY_INDEX_KEY = "pay.index";
/** Where the sealed request is, by its id. */
export const PAY_REQUEST_KEY = "pay.request.";
/** Where the clocks of the hand-overs are: each run with the time its hand-over ends. */
export const PAY_CLOCKS_KEY = "pay.handed";
/** How long a payment handed over for the person's own step on the page (the bank's check) waits for them to take the browser, before the task stops waiting (provisional; as the browser watch's answer clock). */
export const HANDED_MS = 10 * 60_000;
/**
 * How long a purchase that went through, may have gone through (`paying`, `submitted` to a token processor, or `failed` with an unknown outcome) or waits on the
 * person stands in the way of a request for the same purchase (the same shop, total and currency, whatever it is paid with): a purchase belongs to the person, not to
 * the task that made it. Within it, a request that would open anywhere in the object opens nothing and tells no device, and the task reads how the purchase stands, when
 * it ended and what it was (`HeldPurchase`), unless a routine's occurrence is the person's own say for its day (`occurrenceOf`). What the person writes does not lift it
 * by itself: the task reads their words, and attests a clear ask for another one with `again` (`repeatAt`). A page that stays a checkout after "The payment went
 * through", a second task a conversation turn started on reading the first one's report, a retry or a restart of the object all draw a second request that way, and the
 * person is asked to pay twice for one order (provisional).
 */
export const REPEAT_WINDOW_MS = 24 * 60 * 60_000;
/** How long past its time a request that was approved and never read back is kept sealed, for the restore to end the box's payment and keep the purchase. */
const UNREAD_KEPT_MS = 24 * 60 * 60_000;
/** The most requests kept once they ended, so a late frame for one is told how it ended rather than refused. */
const KEPT_ENDED = 64;
const REQUEST_ID_BYTES = 16;

/** What the model reads as a payment's outcome (the commands spec, rule 107): exactly the spec's words. */
export const PAID = "The payment went through. The page as it is now:";
export const PAID_UNSEEN = "The payment went through. Observe the page to see it as it is now.";
/** At a processor whose request only makes a token of the card (rule 107, from 1.42): the card went, and the shop charges it later. */
export const SUBMITTED =
  "Their card went to the shop's payment processor. The shop charges it when it takes the order, so the page says whether the order went through. The page as it is now:";
export const SUBMITTED_UNSEEN =
  "Their card went to the shop's payment processor. The shop charges it when it takes the order, so observe the page to see whether the order went through.";
export const NOT_PAID = "The payment didn't go through. The page as it is now:";
export const NOT_PAID_UNSEEN = "The payment didn't go through. Observe the page to see what it shows.";
const TELL_THEM = "Tell them in one line, and that they can ask you to try again, then end your reply.";
export const MAYBE_PAID = "The payment may or may not have gone through, so don't pay again. Tell them in one line to check the order, then end your reply.";
const TAKE_OVER = "Ask them with sylo task ask --takeover to take over the browser and pay, then end your reply.";
/** What the model reads when the processor's answer says the person must still finish the payment on the page (rule 107). */
export const FINISH_ON_PAGE =
  "The payment isn't finished: the page asks them to confirm it, such as a check with their bank. Ask them with sylo task ask --takeover to take over the browser and finish paying there, then end your reply.";
/** The commands spec's rule 107, step 2, as an error the task reads: what a payment reads while the person's payments are stopped. */
export const PAYMENTS_STOPPED = `error hand_over: The person has stopped your Sylo paying, so only they pay here.\nhint: ${TAKE_OVER}`;
const DECLINED = `error declined: The person declined paying on their device. ${WINDOW_CLOSES}`;
/** What a task reads, ahead of the person's words, when those words closed its open payment request (the commands spec, rule 107). */
export const PAY_CLOSED_BY_WORDS = `The payment request on their device closed when they answered you here. Nothing was paid. ${WINDOW_CLOSES}`;
/** The same when the closed request was a follow-up (rule 755): the card had already gone to the processor for this order, so it claims no more than that. */
export const PAY_CLOSED_BY_WORDS_AFTER_CARD = `The payment request on their device closed when they answered you here. Their card had already gone to the shop's payment processor for this order, and the shop charges it when it takes the order, so observe the page to see whether the order went through. ${WINDOW_CLOSES}`;
/** What the task reads when its browser went for good while a payment request of its waited on the person: nothing was paid, and the task, which goes on, is not left waiting on a card that is gone. */
export const BROWSER_GONE =
  "The payment request on their device closed because their browser disconnected, so nothing was paid. Tell them in one line, and that they can ask you to try again, then end your reply.";
/** The same for a follow-up (rule 755), whose first request already sent the card to the processor for this order: it claims no more than that. */
export const BROWSER_GONE_AFTER_CARD =
  "The payment request on their device closed because their browser disconnected. Their card had already gone to the shop's payment processor for this order, so it may or may not have gone through, and don't pay again. Tell them in one line to check the order, then end your reply.";
/** What the conversation reads ahead of an outcome of a payment whose task had ended: where it comes from, so the model tells the person in one line and starts nothing. */
export const CONVERSATION_LEAD =
  "A payment request their browser task opened has ended, after the task did. Tell them in one line how it ended, and do not pay or ask again unless they ask.";
const EXPIRED = "error expired: The person didn't approve the payment in time, so nothing was paid.";
/** The outcomes the task reads with the page as it is now, or without it when the box couldn't say (rule 107). */
const OUTCOME_LINES: Readonly<Record<"paid" | "submitted" | "refused", readonly [string, string]>> = Object.freeze({
  paid: Object.freeze([PAID, PAID_UNSEEN] as const),
  submitted: Object.freeze([SUBMITTED, SUBMITTED_UNSEEN] as const),
  refused: Object.freeze([NOT_PAID, NOT_PAID_UNSEEN] as const),
});
/** What a hand-over's reason adds to its line (rule 107); a reason this version doesn't know adds nothing. */
const HANDED_BECAUSE: Readonly<Record<string, string>> = Object.freeze({
  no_request: ": the page sent nothing to pay",
  request_mismatch: ": it wasn't the payment they approved",
  changed: ": the page changed",
  approval_expired: ": the approval had run out before it could be sent, so nothing was paid",
  unverified: ": their browser couldn't check the approval, so nothing was paid",
  not_pressed: ": the press never reached the page's button",
  page_error: ": the page showed an error after the press",
});

type PayState = PayFrame["state"];
/** One request in the content-free index kept across a restart: its run, where it stands and when it lapses. */
interface IndexEntry {
  readonly run: string;
  readonly state: PayState;
  readonly expires: number;
  /** The task was told what became of it while its keys never came (a request the alarm found past its time before it could be read back). */
  readonly told?: true;
}
type RecognisedOffer = Extract<BoxPayOffer, { kind: "recognised" }>;
type PayOp = "pay_offer" | "pay_start" | "pay_part" | "pay_fulfill" | "pay_end" | "pay_again" | "checkout_read";
type Args = { readonly [name: string]: HostArg };

/** A purchase your Sylo made, kept sealed for 120 days (rule 664): its action object, the approval, how it ended, and the page after. */
export interface PurchaseKept {
  readonly runId: string;
  readonly action: Uint8Array;
  readonly approval: Uint8Array;
  readonly payment: "vault-card" | "site-card";
  readonly state: string;
  readonly page?: string;
  /** What the purchase was, to tell a repeat of it (`repeatOf`): the shop, the total and the currency, and the transcript's newest seq when it ended. */
  readonly merchant: string;
  readonly amount: number;
  readonly currency: string;
  readonly afterSeq?: number;
  /** The routine whose scheduled occurrence made the purchase, if one did: a routine's next occurrence is not held for its own earlier ones, and for nothing else (`repeatAt`). */
  readonly routine?: string;
}

/** A purchase kept as `repeatOf` reads it back from the sealed records: what it was, how it ended, when, and the transcript's newest seq then. */
export interface SettledPurchase {
  readonly runId: string;
  readonly merchant: string;
  readonly amount: number;
  readonly currency: string;
  readonly state: string;
  readonly at: number;
  readonly afterSeq?: number;
  /** The routine whose scheduled occurrence made the purchase, if one did: a routine's next occurrence is not held for its own earlier ones, and for nothing else (`repeatAt`). */
  readonly routine?: string;
}

/** What the payments need of your Sylo: the box, the task, the person's devices, the core's check, the stop's storage, and a clock. */
export interface PaymentsParts {
  /** One of your Sylo's own calls to the box; `lost` when it couldn't be reached. */
  own(op: PayOp, args: Args, run: string, until?: AbortSignal): Promise<BrowserAnswer>;
  /**
   * When an approval ends, in epoch milliseconds (its signed `exp`); undefined for one that says none. A call that presses for the payment is not sent after
   * it: `own` is given the time as `until`, and answers `refused` with `approval_expired` for a call that would go out late.
   */
  approvalEnds?(approval: Uint8Array): number | undefined;
  /** The page as it is now, which the task keeps as its latest look; undefined when the box couldn't say. */
  pageNow(runId: string): Promise<string | undefined>;
  /** The task reads `text` as the outcome it waited on, and resumes; false once it ended. */
  outcome(runId: string, text: string): Promise<boolean>;
  /** An outcome was held for the conversation (a task that ended before its payment did): its turn is asked to look at the inbox. None when the object has no turns. */
  toTurns?(): void;
  /**
   * Sends a request's frame to every full device's connection of `minor` or more, 54 or a token recogniser's 67 (rule 753), with `mine` on the
   * connections of `device`.
   */
  broadcast(frame: PayFrame, device: string | undefined, minor: number): void;
  /** Tells every companion's connection of minor 65 or more, and of `minor` or more, how a request stands, content-free (rules 747 and 753). */
  toCompanions(frame: PayWaitingFrame, minor: number): void;
  /** Sends the held request to the connections of `device` alone; how many it reached. */
  toDevice(device: string, frame: PayRequestFrame): number;
  /** Sends `pay_stop` to every client connection of minor 54 or more. */
  announceStop(frame: PayStopFrame): void;
  send(socket: WebSocket, frame: ServerFrame): void;
  /** Refuses a frame on one connection with `invalid_frame` (rules 658 and 660). */
  refuse(socket: WebSocket): void;
  /** The device whose latest session intent a connection sent (rule 47); undefined for one that sent none. */
  deviceOf(socket: WebSocket): string | undefined;
  /** The minor a connection speaks: a request that repeats an earlier purchase is approved only from one that shows it (rule 1001). */
  minorOf(socket: WebSocket): number;
  /** Whether a full device is connected, and none of those speaks `minor` or more: the person can't be shown what needs that minor, nor approve it (rule 1001). */
  onlyOlder?(minor: number): boolean;
  /**
   * The core's check of an approval for a payment request (the crypto objects spec, rule 155), with the uses it already had; undefined where
   * no chain can check one.
   */
  verify?(input: { approval: Uint8Array; action: Uint8Array; request: PaymentRequest }): Promise<Result<VerifiedApproval>>;
  /** Records an approval's use durably, by its id, before anything acts on it (rule 79). */
  use?(approval: Uint8Array): Promise<void>;
  /** A request for the task ended without the task leaving its hand-over (declined, expired): what the task's update says of the Vault may have changed. */
  over?(runId: string): void;
  /** The person's "Not now" on a request ends the task's wait: the task stops (rule 342), here, in the same step as the decline. Without it, the client stops the task. */
  stop?(runId: string): void;
  /**
   * The account's heads from its genesis, for a box that checks the approval itself before it presses (the Chrome extension, rule 186 of the
   * browser-box spec); undefined for a box in the cloud, which does not (the task `run` works in), or where no heads can be had.
   */
  heads?(run: string): Promise<readonly Uint8Array[] | undefined>;
  /** Keeps a purchase sealed for 120 days; none where nothing seals. False when it could not be kept: the request then stays, and holds the shop meanwhile. */
  record?(purchase: PurchaseKept): boolean | undefined;
  /**
   * The purchases kept since `at` that were at a shop with a total (an older record names none), for `repeatAt`; none where nothing is kept. `unreadable` counts those
   * in the window that could not be opened (no key is held, a record that does not read): what they were is not known, so a repeat is held.
   */
  purchasesSince?(at: number): { readonly purchases: readonly SettledPurchase[]; readonly unreadable: number };
  /**
   * The purchases with the site's own card that wait on the person's approval, or that they approved and whose press has not come back (the approval desk's open cards): the
   * shop, total and currency, and the run that proposed it. Another run's counts as a purchase that waits or is on its way, as a request of the card store does.
   */
  pendingCards?(): readonly {
    readonly run: string;
    readonly merchant: string;
    readonly amount: number;
    readonly currency: string;
    readonly state: "reading" | "open" | "approved";
  }[];
  /** The seq of the person's message that started `runId`, if one did (the loop's `startedBy`): what lifts a repeat; none for a run no message of theirs started. */
  startedBy?(runId: string): number | undefined;
  /**
   * The routine and the time of the scheduled occurrence that `runId` serves, if it serves one: the person signed the routine and its schedule, so the occurrence is their
   * asking again for its own day, and a purchase an earlier occurrence of the same routine made does not stand in its way. A run now (a tap, or the model's `sylo schedule run`)
   * is no occurrence, a retry within the occurrence is still held, and so is a purchase made outside the routine. None for a run no routine started.
   */
  occurrenceOf?(runId: string): { readonly routine: string; readonly due: number } | undefined;
  /** The newest seq in the conversation now, at least that of any message of the person's already in it. */
  newestSeq?(): Promise<number>;
  /** The error tracker's event for a processor no recogniser knows (the browser-box spec, rule 101): its host alone. */
  unrecognised(host: string): void;
  /** The object's storage, where the stop and the requests kept across a restart are. */
  readonly kept: { get(key: string): unknown; put(key: string, value: unknown): void; delete?(key: string): void };
  /**
   * Seals a request's members for the object's storage, bound to its id, and opens them again: `undefined` while no key is held (a Sylo without a sealed store, or one
   * whose keys are not here yet), when nothing is kept and nothing can be read. Without it a request lives in this instance alone, as it did.
   */
  readonly seal?: { sealed(plain: Uint8Array, requestId: string): Uint8Array | undefined; open(sealed: Uint8Array, requestId: string): Uint8Array | undefined };
  /** What marks the task as asking, for a request read back after a restart (the closure the box gave `ask` went with the old instance). */
  handOverFor?(runId: string): () => void;
  /** Asks the object's alarm to call `alarm` at `at`: a restart takes the timers, the alarm does not. */
  wake?(at: number): void;
  /** A hand-over nobody took lapsed (`HANDED_MS`): the task stops waiting if it still waits on it. */
  lapsed?(runId: string): void;
  readonly log: Log;
  failed(error: unknown): void;
  now?(): number;
  random?(bytes: number): Uint8Array;
  later?(ms: number, run: () => void): () => void;
}

/**
 * What came of the card store's ask: a request opened; a checkout it doesn't pay at; the field no longer the read's; payments stopped; or a browser that
 * takes no payments (an extension of an earlier build, or a page it doesn't act on), named as it said it.
 */
export type PayAsked =
  | { readonly requestId: string }
  | { readonly held: HeldPurchase }
  | "not_here"
  | "page_changed"
  | "stopped"
  | "browser_cant"
  | "update_needed";

/** One purchase that stands in the way of a repeat: how it stands, what it was, the run that made it, and the newest seq when it ended (none yet: nothing lifts it). */
interface StandingOf {
  readonly of: Standing;
  readonly run: string;
  /** What it was; none for a purchase kept in the day that could not be opened. */
  readonly what?: { readonly merchant: string; readonly amount: number; readonly currency: string };
  readonly afterSeq: number | undefined;
  /** When it ended; none for one still waiting or on its way, which nothing lifts. */
  readonly at?: number;
  /** The routine whose scheduled occurrence made it, if one did. */
  readonly routine?: string;
}

/** How a purchase stands: it went through, it waits on the person's approval, it is on its way, it went to a token processor, or its outcome is unknown. */
type Standing = HeldPurchase["of"];

interface Request {
  readonly requestId: string;
  readonly runId: string;
  /** The box's pending payment this request is for: a new offer of the same checkout replaces it, as the box's pending payment is the run's one. */
  pay: string;
  /** The checkout's pay control and card field as the task last read them: a new offer of the same checkout brings the newest. */
  control: FillField;
  field: { readonly ref: string; readonly role: string; readonly name?: string };
  readonly top: string;
  readonly merchant: string;
  readonly amount: number;
  readonly currency: string;
  readonly recogniser: string;
  readonly host: string;
  readonly expires: number;
  /** The request this follow-up follows, for the same purchase (rule 755). */
  readonly follows?: string;
  /** A follow-up's held request, which the box held before it opened: relayed once an approval is taken, with no read or press. */
  readonly preheld?: PayRequestFrame;
  /** The task is marked as asking, as when it hands over. */
  readonly handOver: () => void;
  state: PayState;
  /**
   * How many times the task offered this checkout, from 1: the same request is asked again, never a new one, and every device is told each time, so a sheet the
   * person put away comes back. Kept with the request across a restart, so the count a device deferred at is never offered again.
   */
  asked: number;
  /** Whether the person's Chrome link is there: `away` from its drop to its return, or to the request's end after `PAY_LINK_GRACE_MS`. */
  link: "up" | "away";
  /** The clock that ends the request after `PAY_LINK_GRACE_MS` of the link being away. */
  awayStop?: (() => void) | undefined;
  reason?: string;
  /** What the model reads of a hand-over beyond its `reason`, which clients show (a press that missed, a page that showed an error). */
  why?: string;
  /** The device whose approval was taken, its approval and action; the held request while `paying`. Memory alone. */
  device?: string;
  approved?: { readonly action: Uint8Array; readonly approval: Uint8Array };
  held?: PayRequestFrame | undefined;
  answered?: boolean;
  /** The person's words closed it `declined`: the task reads `PAY_CLOSED_BY_WORDS` ahead of them, not the decline's line. */
  byWords?: true;
  /** A follow-up took over the purchase: the box's payment and the task's outcome are the follow-up's. */
  followed?: boolean;
  /** The task's browser went for good while it waited: the task goes on and reads `BROWSER_GONE`. */
  gone?: true;
  /** When it ended as a purchase that stands in the way of a repeat, and the transcript's newest seq then (set once the seq is read, `seqRead`). */
  settledAt?: number;
  afterSeq?: number | undefined;
  seqRead?: Promise<void>;
  /** The routine whose scheduled occurrence asked, if one did. Memory alone: a request restored after a restart has none, so it is held. */
  routine?: string;
  /** When the earlier purchase this one repeats ended (the person asked for another, or the routine's next day): told to every device. Memory alone. */
  repeat?: number;
  stop?: () => void;
}

const RUNTIME = Object.freeze({
  now: (): number => Date.now(),
  random: (bytes: number): Uint8Array => crypto.getRandomValues(new Uint8Array(bytes)),
  later: (ms: number, run: () => void): (() => void) => {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  },
});

const LIVE_STATES: readonly PayState[] = Object.freeze(["open", "approved", "paying"]);
const MINE_STATES: readonly PayState[] = Object.freeze(["approved", "paying", "paid", "submitted", "refused", "handed", "failed"]);
const isLive = (state: PayState): boolean => LIVE_STATES.includes(state);

/** The least minor a connection speaks to be told of a payment at this recogniser: 67 for a token recogniser's (rule 753), else 54. */
export function payMinorFor(recogniser: string): number {
  const known = recogniserById(recogniser);
  return known !== undefined && isTokenRecogniser(known) ? TOKEN_PAY_MINOR : PAY_MINOR;
}

/**
 * The least minor a full device's connection speaks to be told of, and to approve, this request: a request that repeats an earlier purchase goes to none
 * below the minor that says so (rule 1001), so an older build never shows, and never approves, a second payment as an ordinary one.
 */
export function payMinorOf(request: Pick<Request, "recogniser" | "repeat">): number {
  return Math.max(payMinorFor(request.recogniser), request.repeat === undefined ? 0 : PAY_REPEAT_MINOR);
}

/** How a request stands in the way of a repeat of its purchase: undefined for one that did not, or may not, spend the person's money. */
function standingOf(request: Request): Standing | undefined {
  switch (request.state) {
    case "paying":
      return "paying";
    case "paid":
      return "paid";
    case "submitted":
      return "submitted";
    case "failed":
    case "handed":
      // the card went to the processor and the person finishes on the page (the bank's check): the checkout often reloads after it, and asks again
      return request.reason === "outcome_unknown" || request.reason === "finish_on_page" ? "unknown" : undefined;
    default:
      return undefined;
  }
}

/** How another run's site-card purchase that has not ended stands: its checkout is read and no card is up, a card waits on the person, or they approved it and it is on its way. */
const CARD_STANDING: Readonly<Record<"reading" | "open" | "approved", Standing>> = Object.freeze({ reading: "reading", open: "waiting", approved: "paying" });

/** How another run's request that has not ended stands in the way of a repeat: it waits on the person's approval, or they approved it and it is on its way. */
function waitingStanding(request: Request, runId: string): Standing | undefined {
  if (request.runId === runId) {
    return undefined;
  }
  if (request.state === "open") {
    return "waiting";
  }
  return request.state === "approved" ? "paying" : undefined;
}

/** The same for a purchase kept sealed, by how it ended (`PurchaseKept.state`: the state, then `.` and the reason when there was one). */
function standingOfKept(state: string): Standing | undefined {
  switch (state) {
    case "paid":
    case "submitted":
      return state;
    case "failed.outcome_unknown":
    case "failed.finish_on_page":
    case "handed.finish_on_page":
      return "unknown";
    default:
      return undefined;
  }
}

export class Payments {
  readonly #parts: PaymentsParts;
  readonly #time: Required<Pick<PaymentsParts, "now" | "random" | "later">>;
  /** Every request this instance opened, the newest last, those that ended among them until there are too many. */
  readonly #requests = new Map<string, Request>();
  /** The running timers of the hand-overs' clocks, by run: the alarm is their backstop across a restart. */
  readonly #clocks = new Map<string, () => void>();
  /** The newest seq of the person's words to each run still going (a steer, or an answer to its ask): memory only, as the run's own. */
  readonly #spoke = new Map<string, number>();

  constructor(parts: PaymentsParts) {
    this.#parts = parts;
    this.#time = { now: parts.now ?? RUNTIME.now, random: parts.random ?? RUNTIME.random, later: parts.later ?? RUNTIME.later };
  }

  /** Whether the person stopped your Sylo paying (rule 662). */
  stopped(): boolean {
    return this.#stop().on;
  }

  /**
   * The card store at a checkout the box read as certain, with a card field (the commands spec, rule 107): the box's offer for that field;
   * at a recognised processor a payment request opens with the read's merchant, amount and currency, ending the task's open one. A processor
   * no recogniser knows is counted by its host; at a field in the merchant's own site, or one the box refused, the person pays.
   */
  async ask(runId: string, control: FillField, read: Extract<BoxCheckout, { kind: "certain" }>, handOver: () => void, again = false): Promise<PayAsked> {
    if (this.stopped()) {
      return "stopped";
    }
    if (read.card.kind !== "field") {
      return "not_here";
    }
    // A purchase belongs to the person, not to the task that made it: a second request for one that went through, or may have, opens nothing and tells no device,
    // whatever run asks, unless the task attests that the person asked for another (`again`, after a message of theirs newer than the purchase). The box is not asked
    // either (its offer would replace its record of the first).
    const held = this.repeatAt(runId, registrableDomain(new URL(read.top).hostname), read, again);
    if (held !== undefined) {
      return { held };
    }
    // A second payment is shown as one, or not asked: where the only device of theirs connected is too old to show it, no request opens for it to wait on unseen and
    // expire, and the task is told to have the person update or approve on a newer device (rule 1001). The box is not asked either.
    if (this.repeatOf(runId, registrableDomain(new URL(read.top).hostname), read, again) !== undefined && this.updateNeeded()) {
      this.#parts.log("box.pay", { step: "update_needed" });
      return "update_needed";
    }
    const field = { ref: read.card.ref, role: read.card.role, ...(read.card.name === undefined ? {} : { name: read.card.name }) };
    const offered = await this.#offer(runId, field, read.top);
    if (typeof offered !== "object") {
      return offered;
    }
    const { offer, recogniser, merchant } = offered;
    // The task asks again about the checkout it already has a request for (a link blip, a re-read): the person's decision is on that request, so it is
    // the one that stays, with the box's new pending payment, and the earlier one is not ended under them. Any other open request of the run ends.
    const same = this.#of(runId).find((each) => (each.state === "open" || each.state === "approved") && sameCheckout(each, read, merchant, recogniser.id));
    // The offer was a round trip to the box, and another task may have put a request up for this purchase meanwhile: it is read again here, with nothing awaited
    // between this read and the request being kept, so two tasks that reach one checkout together never put two sheets up for one order.
    if (same === undefined) {
      const racing = this.repeatAt(runId, merchant, read, again);
      if (racing !== undefined) {
        await this.#end(offer.pay, runId);
        return { held: racing };
      }
    }
    for (const open of this.#of(runId).filter((each) => (each.state === "open" || each.state === "approved") && each !== same)) {
      this.#settle(open, "ended");
    }
    this.#cancelClock(runId);
    if (same !== undefined) {
      // The box's offer made the run's earlier pending payment go (the run has one), so the new one is the request's, open or approved: the second
      // step reads `pay` where it calls the box.
      same.pay = offer.pay;
      same.control = control;
      same.field = field;
      // The task asked again, so its Chrome answered: the link is there. Every device hears the request asked again (counted), so a sheet the person put away
      // or never saw comes up; before this the devices heard nothing and the request stayed silent (pay-diag-7).
      same.asked += 1;
      this.#linkBack(same, false);
      this.#persist(same);
      this.#tell(same);
      this.#parts.log("box.pay", { step: "reopened", recogniser: recogniser.id, asked: same.asked });
      return { requestId: same.requestId };
    }
    const request: Request = {
      requestId: encodeBase64url(this.#time.random(REQUEST_ID_BYTES)),
      runId,
      pay: offer.pay,
      control,
      field,
      top: read.top,
      merchant,
      amount: read.amount,
      currency: read.currency,
      recogniser: recogniser.id,
      host: recogniser.host,
      expires: this.#time.now() + PAY_REQUEST_MS,
      handOver,
      state: "open",
      asked: 1,
      link: "up",
    };
    const routine = this.#parts.occurrenceOf?.(runId)?.routine;
    if (routine !== undefined) {
      request.routine = routine;
    }
    const repeat = this.repeatOf(runId, merchant, read, again);
    if (repeat !== undefined) {
      request.repeat = repeat;
    }
    request.stop = this.#time.later(PAY_REQUEST_MS, () => {
      if (request.state === "open") {
        this.#settle(request, "expired");
      }
    });
    this.#keep(request);
    this.#persist(request);
    this.#tell(request);
    this.#parts.log("box.pay", { step: "opened", recogniser: recogniser.id, ...(repeat === undefined ? {} : { repeat: true }) });
    return { requestId: request.requestId };
  }

  /** Whether the only full device connected is a build too old to be shown, or to approve, a second payment (rule 1001). */
  updateNeeded(): boolean {
    return this.#parts.onlyOlder?.(PAY_REPEAT_MINOR) === true;
  }

  /**
   * Whether a request for this purchase, the same shop and, when given, total and currency, would be a repeat of one that went through, may have, waits on the
   * person, or is on its way within `REPEAT_WINDOW_MS`: how it stands, and what it was, for the task to tell the person (`HeldPurchase`); undefined when the run
   * may ask. It reads this instance's requests and the purchases kept sealed, so it holds for another run, a task that ended, and a restart. Nothing a person writes
   * lifts it by itself: a message that only says the purchase again is not a clear ask for a second one, which the model reads from the words, so the task confirms
   * with the person first. The model lifts it with `again`, and only for a purchase that ended and a total this read is certain of, and only once a message of the
   * person's newer than the purchase's end started the run or was written to it (`spoke`); one that waits on the person or is on its way is never lifted. A
   * routine's occurrence is the person's own say for its day (`#before`). Logs `already_paid`, content-free.
   */
  repeatAt(runId: string, merchant: string | undefined, purchase?: { amount: number; currency: string }, again = false): HeldPurchase | undefined {
    const read = this.#reading(runId, merchant, purchase, again);
    if (read === undefined || merchant === undefined) {
      return undefined;
    }
    const { held, lifted, liftable } = read;
    const first = held.find((each) => each.of === "paid") ?? held[0];
    if (first === undefined) {
      if (lifted.length > 0) {
        this.#parts.log("box.pay", { step: "repeat_lifted", by: read.by });
      }
      return undefined;
    }
    this.#parts.log("box.pay", { step: "already_paid", of: first.of, run: first.run === runId ? "same" : "other" });
    return {
      of: first.of,
      // A purchase kept that could not be opened names no shop, and is not given this one's.
      ...(first.what === undefined ? {} : { merchant: first.what.merchant, amount: first.what.amount, currency: first.what.currency }),
      ...(first.at === undefined ? {} : { agoMs: Math.max(0, this.#time.now() - first.at) }),
      again: held.every(liftable),
    };
  }

  /**
   * When the newest purchase that ended and that a request for this one would repeat did end, if the run may ask only because it is a repeat the person asked for (`again`,
   * or a routine's next scheduled day): what the request is marked with, so every device says "second payment" from what the server knows. None where nothing stands in
   * the way, and none where something still does (`repeatAt` holds it).
   */
  repeatOf(runId: string, merchant: string | undefined, purchase?: { amount: number; currency: string }, again = false): number | undefined {
    const read = this.#reading(runId, merchant, purchase, again);
    if (read === undefined || read.held.length > 0) {
      return undefined;
    }
    const ended = read.lifted.flatMap((each) => (each.at === undefined ? [] : [each.at]));
    return ended.length === 0 ? undefined : Math.max(...ended);
  }

  /** The purchases that stand in the way of this one, split into those that hold it and those that were lifted (and by what), with the rule for a lift. */
  #reading(
    runId: string,
    merchant: string | undefined,
    purchase: { amount: number; currency: string } | undefined,
    again: boolean,
  ):
    | { readonly held: StandingOf[]; readonly lifted: StandingOf[]; readonly by: "again" | "occurrence"; readonly liftable: (each: StandingOf) => boolean }
    | undefined {
    if (merchant === undefined) {
      return undefined;
    }
    const since = this.#time.now() - REPEAT_WINDOW_MS;
    const same = (each: { merchant: string; amount: number; currency: string }): boolean =>
      each.merchant === merchant && (purchase === undefined || (each.amount === purchase.amount && each.currency === purchase.currency));
    const all = [...this.#standingRequests(runId, same, since), ...this.#standingCards(runId, same), ...this.#standingKept(same, since)];
    const exempt = all.filter((each) => this.#before(runId, each));
    const standing = all.filter((each) => !exempt.includes(each));
    const asked = Math.max(this.#parts.startedBy?.(runId) ?? 0, this.#spoke.get(runId) ?? 0);
    // Only a purchase that ended with its seq read can be lifted, the person's newer words being known only against one, and only where this read is of a certain total.
    const liftable = (each: StandingOf): boolean => purchase !== undefined && each.at !== undefined && each.afterSeq !== undefined && asked > each.afterSeq;
    const byAgain = again ? standing.filter(liftable) : [];
    return {
      held: standing.filter((each) => !byAgain.includes(each)),
      lifted: [...exempt, ...byAgain],
      by: byAgain.length > 0 ? "again" : "occurrence",
      liftable,
    };
  }

  /**
   * Whether a purchase ended before the routine occurrence `runId` serves was due, and was made by an earlier occurrence of the same routine: that occurrence is the
   * person's own say for its day (their signed routine), so it is not a repeat of that purchase. A run now, a retry within the occurrence, and a purchase made in
   * the chat or by another routine are not.
   */
  #before(runId: string, each: StandingOf): boolean {
    const occurrence = this.#parts.occurrenceOf?.(runId);
    return occurrence !== undefined && each.routine === occurrence.routine && each.at !== undefined && each.at < occurrence.due;
  }

  /** This instance's requests for the purchase that stand in the way of a repeat. */
  #standingRequests(runId: string, same: (each: Request) => boolean, since: number): StandingOf[] {
    const standing: StandingOf[] = [];
    for (const each of this.#requests.values()) {
      // another run's request that waits on the person is a purchase that waits for their approval, and one they approved is on its way: two tasks never put two sheets up for one order
      const of = standingOf(each) ?? waitingStanding(each, runId);
      if (of !== undefined && same(each) && (each.settledAt === undefined || each.settledAt >= since)) {
        standing.push({
          of,
          run: each.runId,
          what: { merchant: each.merchant, amount: each.amount, currency: each.currency },
          afterSeq: each.afterSeq,
          ...(each.settledAt === undefined ? {} : { at: each.settledAt }),
          ...(each.routine === undefined ? {} : { routine: each.routine }),
        });
      }
    }
    return standing;
  }

  /** Another run's card for the site's own card that has not ended: it waits on the person's approval, or they approved it and it is on its way. */
  #standingCards(runId: string, same: (each: { merchant: string; amount: number; currency: string }) => boolean): StandingOf[] {
    return (this.#parts.pendingCards?.() ?? [])
      .filter((each) => each.run !== runId && same(each))
      .map((each) => ({
        of: CARD_STANDING[each.state],
        run: each.run,
        what: { merchant: each.merchant, amount: each.amount, currency: each.currency },
        afterSeq: undefined,
      }));
  }

  /** The purchases kept sealed in the window that stand in the way of a repeat; unreadable ones could be this purchase, so they hold it too. */
  #standingKept(same: (each: SettledPurchase) => boolean, since: number): StandingOf[] {
    const kept = this.#parts.purchasesSince?.(since);
    const standing: StandingOf[] = [];
    for (const each of kept?.purchases ?? []) {
      const of = standingOfKept(each.state);
      if (of !== undefined && same(each)) {
        standing.push({
          of,
          run: each.runId,
          what: { merchant: each.merchant, amount: each.amount, currency: each.currency },
          afterSeq: each.afterSeq,
          at: each.at,
          ...(each.routine === undefined ? {} : { routine: each.routine }),
        });
      }
    }
    // held until they pass out of the window, with no seq to lift them by
    if ((kept?.unreadable ?? 0) > 0) {
      standing.push({ of: "unknown", run: "", afterSeq: undefined });
    }
    return standing;
  }

  /** The person answered the run in words (a steer, or the answer to its ask), the message at `seq`: what they ask for next is theirs to ask for, whatever went through before it. */
  spoke(runId: string, seq: number): void {
    this.#spoke.set(runId, Math.max(seq, this.#spoke.get(runId) ?? 0));
  }

  // The box's offer for the card field (the browser-box spec, rule 94), at a recogniser of this build for the very host it names, on the
  // read's merchant; a processor of another site no recogniser knows is counted (rule 101), and the merchant's own field is not.
  async #offer(
    runId: string,
    field: Args,
    top: string,
  ): Promise<{ offer: RecognisedOffer; recogniser: Recogniser; merchant: string } | "not_here" | "page_changed" | "browser_cant"> {
    const answer = await this.#parts.own("pay_offer", { run: runId, ...field }, runId);
    if (answer.outcome === "refused" && (answer.code === "stale_ref" || answer.code === "changed")) {
      return "page_changed";
    }
    // A browser that says it takes no payments is not a checkout the card store doesn't pay at: it is told apart, so the task can go on in another.
    if (takesNoPayments(answer)) {
      this.#parts.log("box.pay", { step: "not_offered", why: "browser_cant", code: answer.code });
      return "browser_cant";
    }
    const offer = answer.outcome === "done" ? readBoxPayOffer(answer.text) : undefined;
    const merchant = registrableDomain(new URL(top).hostname);
    if (offer?.kind === "unrecognised" && registrableDomain(offer.host) !== merchant) {
      this.#parts.unrecognised(offer.host);
    }
    const recogniser = offer?.kind === "recognised" ? recogniserById(offer.recogniser) : undefined;
    if (offer?.kind === "recognised" && recogniser?.host === offer.host && offer.top === top && merchant !== undefined) {
      return { offer, recogniser, merchant };
    }
    this.#parts.log("box.pay", { step: "not_offered", why: offer?.kind ?? (answer.outcome === "done" ? "unreadable" : answer.outcome) });
    if (offer?.kind === "recognised") {
      await this.#end(offer.pay, runId);
    }
    return "not_here";
  }

  /**
   * A full device's approval (rule 658): checked by the core against the request as it opened; the first that passes is taken, its use kept
   * durably, and every device told; then, outside the frames' order, the checkout is read again and the box asked to pay. One that fails is
   * refused with the core's code, and the request stays open.
   */
  async approve(socket: WebSocket, frame: PayApproveFrame): Promise<void> {
    const request = this.#open(socket, frame);
    const action = decodeBase64url(frame.action);
    const approval = decodeBase64url(frame.approval);
    if (request === undefined) {
      return;
    }
    // A second payment is approved only from a build that shows it as one (rule 1001); an older one was never sent it.
    if (this.#parts.minorOf(socket) < payMinorOf(request)) {
      this.#parts.send(socket, { type: "pay_refused", requestId: request.requestId, code: "update_needed" });
      return;
    }
    const { verify, use } = this.#parts;
    if (verify === undefined || use === undefined || action === undefined || approval === undefined || this.stopped()) {
      this.#parts.send(socket, { type: "pay_refused", requestId: request.requestId, code: this.stopped() ? "payments_stopped" : "no_chain" });
      return;
    }
    const checked = await verify({ approval, action, request: paymentRequestOf(request) });
    if (request.state !== "open") {
      this.#parts.send(socket, frameOf(request));
      return;
    }
    if (!checked.ok) {
      this.#parts.log("box.pay", { step: "refused", code: checked.code });
      this.#parts.send(socket, { type: "pay_refused", requestId: request.requestId, code: checked.code });
      return;
    }
    await use(checked.id);
    if (request.state !== "open") {
      this.#parts.send(socket, frameOf(request));
      return;
    }
    request.stop?.();
    request.state = "approved";
    request.device = encodeBase64url(checked.device);
    request.approved = { action, approval };
    this.#persist(request);
    this.#tell(request);
    this.#parts.log("box.pay", { step: "approved", role: checked.role });
    this.#payFrom(request);
  }

  // The second step, started outside the frames' order; a failure of it is told as the request's end.
  #payFrom(request: Request): void {
    void this.#pay(request).catch((error: unknown) => {
      this.#parts.failed(error);
      if (request.state === "approved") {
        this.#settle(request, "handed", "no_request");
      } else if (request.state === "paying" && request.answered !== true) {
        this.#settle(request, "failed", "outcome_unknown");
      }
    });
  }

  /** The person closed the card (rule 658): an open request ends `declined`. */
  decline(socket: WebSocket, frame: PayDeclineFrame): void {
    const request = this.#open(socket, frame);
    if (request !== undefined) {
      this.#settle(request, "declined", undefined, this.#parts.stop !== undefined);
    }
  }

  /**
   * The approving device's answer (rule 660): the first from that device is passed to the box as the processor's, which gives it to the page.
   * The request ends as the answer reads by its recogniser (rule 661): `paid`; `refused`, a status outside 200 to 299; `handed` with
   * `finish_on_page` when the person must still finish on the page, such as the bank's check; and `failed` when the answer's success signal
   * reads neither, or the box no longer held the request.
   */
  async answer(socket: WebSocket, frame: PayAnswerFrame): Promise<void> {
    const request = this.#paying(socket, frame);
    if (request === undefined) {
      return;
    }
    request.answered = true;
    request.stop?.();
    const body = frame.body === undefined ? {} : { body: frame.body };
    const bytes = new TextEncoder().encode(JSON.stringify({ status: frame.status, headers: frame.headers, ...body }));
    const parts = Math.max(1, Math.ceil(bytes.length / PAY_PART_BYTES));
    let fulfilled: number | undefined;
    for (let part = 1; part <= parts; part++) {
      const data = encodeBase64url(bytes.subarray((part - 1) * PAY_PART_BYTES, part * PAY_PART_BYTES));
      const given = await this.#parts.own("pay_fulfill", { pay: request.pay, part, parts, size: bytes.length, data }, request.runId);
      if (given.outcome !== "done") {
        this.#parts.log("box.pay", { step: "fulfill", outcome: given.outcome, code: given.outcome === "lost" ? undefined : given.code });
        break;
      }
      fulfilled = part === parts ? readBoxPayFulfilled(given.text) : undefined;
    }
    if (fulfilled === undefined) {
      this.#settle(request, "failed", "outcome_unknown");
    } else {
      await this.#settleAnswered(request, fulfilled, frame.body);
    }
  }

  // How a payment whose answer reached the page ended, by the status the box handed on and the answer's success signal (rule 661). Only the
  // one value at the signal's path is read, in memory, and only how it read is logged.
  async #settleAnswered(request: Request, status: number, body: string | undefined): Promise<void> {
    const recogniser = recogniserById(request.recogniser);
    const answered = body === undefined ? undefined : decodeBase64url(body);
    const read = recogniser === undefined ? "unknown" : readAnswer(recogniser, status, answered);
    this.#parts.log("box.pay", { step: "answer", read });
    if (read === "finish") {
      this.#settle(request, "handed", "finish_on_page");
    } else if (read === "unknown") {
      this.#settle(request, "failed", "outcome_unknown");
    } else if (read === "submitted" && request.follows === undefined) {
      await this.#again(request);
    } else {
      this.#settle(request, read);
    }
  }

  // A token recogniser's processor may ask for the card once more (rule 755): the box watches for its second request. None came, or the box
  // doesn't watch: the request ends `submitted`. One held, its address the approval's host: a follow-up opens for the same purchase.
  async #again(request: Request): Promise<void> {
    const asked = await this.#parts.own("pay_again", { pay: request.pay }, request.runId);
    const held = asked.outcome === "done" ? readBoxPayHeld(asked.text) : undefined;
    const frame = held === undefined || request.state !== "paying" ? undefined : await this.#heldRequest(request, held.parts);
    if (request.state !== "paying") {
      return;
    }
    if (frame === undefined) {
      this.#parts.log("box.pay", { step: "again", outcome: held === undefined ? "none" : "not_relayed" });
      this.#settle(request, "submitted");
      return;
    }
    request.followed = true;
    this.#settle(request, "submitted");
    const requestId = encodeBase64url(this.#time.random(REQUEST_ID_BYTES));
    const next: Request = {
      requestId,
      runId: request.runId,
      pay: request.pay,
      control: request.control,
      field: request.field,
      top: request.top,
      merchant: request.merchant,
      amount: request.amount,
      currency: request.currency,
      recogniser: request.recogniser,
      host: request.host,
      expires: this.#time.now() + FOLLOW_UP_MS,
      follows: request.requestId,
      preheld: { ...frame, requestId },
      handOver: request.handOver,
      state: "open",
      asked: 1,
      link: "up",
    };
    next.stop = this.#time.later(FOLLOW_UP_MS, () => {
      if (next.state === "open") {
        this.#settle(next, "expired");
      }
    });
    this.#keep(next);
    this.#tell(next);
    this.#parts.log("box.pay", { step: "follow_up", recogniser: request.recogniser });
  }

  /**
   * The approving device couldn't hand an answer back (rule 660): its core refused the request before sending anything (`handed`, with
   * `request_mismatch`), or the card may have gone (`sent`, or a code of an answer the core refused): `failed` with `outcome_unknown` whatever
   * the code, which nothing ever tries again. The exact code goes to the log alone.
   */
  failedOnDevice(socket: WebSocket, frame: PayFailedFrame): void {
    const request = this.#paying(socket, frame);
    if (request === undefined) {
      return;
    }
    request.answered = true;
    this.#parts.log("box.pay", { step: "device_failed", code: frame.code, sent: frame.sent });
    if (frame.sent || PAY_SENT_CODES.has(frame.code)) {
      this.#settle(request, "failed", "outcome_unknown");
    } else {
      this.#settle(request, "handed", "request_mismatch");
    }
  }

  /**
   * One tap stops your Sylo paying (rule 662): kept in the object's storage, told to every device, and every request not yet `paying` ends
   * `stopped`; a request already `paying` runs to its end, as the card may be on its way. Off again from a full device alone, which the codec
   * holds a companion to.
   */
  setStop(on: boolean): void {
    const stop = { on, at: this.#time.now() };
    this.#parts.kept.put(PAY_STOP_KEY, stop);
    this.#parts.announceStop({ type: "pay_stop", ...stop });
    this.#parts.log("box.pay", { step: on ? "stop_on" : "stop_off" });
    if (on) {
      for (const request of [...this.#requests.values()].filter((each) => each.state === "open" || each.state === "approved")) {
        this.#settle(request, "stopped");
      }
    }
  }

  /**
   * The person answered the task in words (a `steer`, the client protocol's rule 342), as a browser's web login does with "Not now" on a hand-over
   * that waits on the Vault, where it holds no key and sees no request to decline: the task's request that is still `open` ends `declined`, and every
   * device's card closes (rule 661). Returns the line the task reads ahead of the words when one did: nothing was paid (`PAY_CLOSED_BY_WORDS`), or,
   * for a follow-up whose first request already sent the card, only that the card went (`PAY_CLOSED_BY_WORDS_AFTER_CARD`). Words only close:
   * a request already `approved` or `paying` has its approval taken and runs to its end, and an approval that comes late finds the request ended.
   */
  answeredInWords(runId: string): string | undefined {
    this.#cancelClock(runId);
    const open = this.#of(runId).filter((each) => each.state === "open");
    for (const request of open) {
      request.byWords = true;
      this.#settle(request, "declined");
    }
    if (open.length === 0) {
      return undefined;
    }
    return open.some((each) => each.follows !== undefined) ? PAY_CLOSED_BY_WORDS_AFTER_CARD : PAY_CLOSED_BY_WORDS;
  }

  /** Whether a payment request waits on a device for the task now, its card the person's Vault's (rule 729). */
  asking(runId: string): boolean {
    return this.#of(runId).some((each) => each.state === "open" || each.state === "approved");
  }

  /** The person took the task's browser over (rule 661): its request that is open or approved ends `taken`. */
  taken(runId: string): void {
    this.#cancelClock(runId);
    for (const request of this.#of(runId).filter((each) => each.state === "open" || each.state === "approved")) {
      this.#settle(request, "taken");
    }
  }

  /**
   * The task ended: its request that is open or approved ends `ended`; one `paying` runs to its end. With `browserGone` the task did not end: its browser
   * went for good (its link ended, or its Chrome came back as another worker), so the request ends `ended` and the task, which was waiting on it, reads
   * `BROWSER_GONE` as it reads any other end of a card (a task left waiting on a card that is gone stays on "Needs you" and is offered every new ask as
   * the one that waits on a tap).
   */
  taskEnded(runId: string, browserGone = false): void {
    this.#cancelClock(runId);
    if (!browserGone) {
      this.#spoke.delete(runId);
    }
    for (const request of this.#of(runId).filter((each) => each.state === "open" || each.state === "approved")) {
      if (browserGone) {
        request.gone = true;
      }
      this.#settle(request, "ended");
    }
  }

  /**
   * The Chrome link of a task's browser dropped while its session still holds (the extension keeps its calls by their ids): the request that waits on the person
   * is a decision that needs that Chrome, so it says the link is away at once, to every device, and ends `ended` once `PAY_LINK_GRACE_MS` passes with the link still
   * away, the task reading `BROWSER_GONE`. A request already `paying` is left to its end (it may have sent the card). Only this run's requests are touched.
   */
  linkAway(runId: string): void {
    for (const request of this.#of(runId).filter((each) => (each.state === "open" || each.state === "approved") && each.link === "up")) {
      request.link = "away";
      request.awayStop = this.#time.later(PAY_LINK_GRACE_MS, () => {
        request.awayStop = undefined;
        // A request that moved on while the clock ran (paying, paid, declined, ended) is not ended by it: a settled request never ends twice.
        if (request.link === "away" && (request.state === "open" || request.state === "approved")) {
          request.gone = true;
          this.#parts.log("box.pay", { step: "link_lost" });
          this.#settle(request, "ended");
        }
      });
      this.#tell(request);
      this.#parts.log("box.pay", { step: "link_away" });
    }
  }

  /** The Chrome link of a task's browser is back within the grace: the request that waited stays open and payable, and the devices are told. */
  linkBack(runId: string): void {
    for (const request of this.#of(runId).filter((each) => each.link === "away" && isLive(each.state))) {
      this.#linkBack(request, true);
    }
  }

  #linkBack(request: Request, tells: boolean): void {
    request.awayStop?.();
    request.awayStop = undefined;
    if (request.link === "away") {
      request.link = "up";
      if (tells) {
        this.#tell(request);
        this.#parts.log("box.pay", { step: "link_back" });
      }
    }
  }

  /**
   * The cloud box parked or went: what it held went with it; a request `paying` may have sent the card, and ends `failed`. Only the requests of the
   * tasks `inBox` says work in the cloud box: one made in the person's own Chrome is not the box's.
   */
  boxGone(inBox: (runId: string) => boolean): void {
    for (const request of [...this.#requests.values()].filter((each) => isLive(each.state) && inBox(each.runId))) {
      if (request.state === "paying") {
        this.#settle(request, "failed", "outcome_unknown");
      } else {
        this.#settle(request, "ended");
      }
    }
  }

  /**
   * The sync's frames (rule 39): the stop, and to a full device's connection of `minor` each request that is open, approved or paying and
   * that a connection of that minor is told of (rule 753).
   */
  syncFrames(companion: boolean, minor: number): ServerFrame[] {
    const stop: PayStopFrame = { type: "pay_stop", ...this.#stop() };
    return companion ? [stop] : [stop, ...this.#liveFor(minor).map((each) => frameOf(each))];
  }

  /** What a companion's sync of minor 65 or more holds besides the stop (rules 747 and 753): each request open, approved or paying, content-free. */
  waitingFrames(minor: number): PayWaitingFrame[] {
    // a companion holds no card and approves nothing, so it is told of a repeat as of any other request that waits on the phone
    return [...this.#requests.values()].filter((each) => isLive(each.state) && payMinorFor(each.recogniser) <= minor).map((each) => waitingOf(each));
  }

  #liveFor(minor: number): Request[] {
    return [...this.#requests.values()].filter((each) => isLive(each.state) && payMinorOf(each) <= minor);
  }

  /** Whether a request is still held and has not ended: open, approved or paying. */
  holds(requestId: string): boolean {
    const state = this.#requests.get(requestId)?.state;
    // One kept across a restart is held while it waits for keys to be read back: its task keeps waiting (the alarm lapses it).
    return state === "open" || state === "approved" || state === "paying" || (state === undefined && requestId in this.#index());
  }

  /** Whether a request is still open, waiting on the person's approval: a push for it goes only while it is (rule 746). */
  isOpen(requestId: string): boolean {
    return this.#requests.get(requestId)?.state === "open";
  }

  /**
   * What the approving device's connection gets after its sync: each of its requests again with `mine`, and the held request while one is
   * `paying`, so a device that reconnected has it again (rule 659).
   */
  deviceFrames(socket: WebSocket, minor: number): ServerFrame[] {
    const device = this.#parts.deviceOf(socket);
    const its = this.#liveFor(minor).filter((each) => device !== undefined && each.device === device);
    return its.flatMap((each) => [frameOf(each, device), ...(each.state === "paying" && each.held !== undefined ? [each.held] : [])]);
  }

  /** The second step: the checkout read again just before the box pays, the held request checked and relayed to the approving device. */
  async #pay(request: Request): Promise<void> {
    if (this.stopped() && request.preheld === undefined) {
      this.#settle(request, "stopped");
      return;
    }
    if (request.preheld !== undefined) {
      this.#relay(request, request.preheld);
      return;
    }
    const again = await this.#parts.own("checkout_read", { run: request.runId, ...request.control }, request.runId);
    const read = again.outcome === "done" ? readBoxCheckout(again.text) : undefined;
    if (request.state !== "approved") {
      return;
    }
    if (!sameRead(request, read)) {
      this.#parts.log("box.pay", { step: "read_again", outcome: read?.kind ?? "unreadable" });
      this.#settle(request, "handed", "changed");
      return;
    }
    const frame = await this.#start(request);
    if (request.state !== "approved" || frame === undefined) {
      return;
    }
    this.#relay(request, frame);
  }

  // The held request to the approving device alone (rule 659), the request `paying` until its answer or its time runs out.
  #relay(request: Request, frame: PayRequestFrame): void {
    request.state = "paying";
    request.held = frame;
    this.#persist(request);
    this.#parts.toDevice(request.device ?? "", frame);
    this.#tell(request);
    this.#parts.log("box.pay", { step: "paying" });
    request.stop = this.#time.later(PAY_ANSWER_MS, () => {
      if (request.state === "paying" && request.answered !== true) {
        this.#settle(request, "failed", "outcome_unknown");
      }
    });
  }

  // The box types the test card, presses and holds the payment request back (rule 659); one that couldn't is handed to the person, or taken
  // when the person holds the browser. The held request, read and checked; undefined once the request ended.
  async #start(request: Request): Promise<PayRequestFrame | undefined> {
    const proof = await this.#proof(request);
    const limit = this.#approvalLimit(request);
    let started: BrowserAnswer;
    try {
      started = await this.#parts.own("pay_start", { pay: request.pay, ...request.control, ...proof }, request.runId, limit?.signal);
    } finally {
      limit?.release();
    }
    const held = started.outcome === "done" ? readBoxPayHeld(started.text) : undefined;
    if (request.state !== "approved") {
      return undefined;
    }
    if (held === undefined) {
      this.#handOver(request, started);
      return undefined;
    }
    const frame = await this.#heldRequest(request, held.parts);
    if (request.state === "approved" && frame === undefined) {
      this.#settle(request, "handed", "request_mismatch");
    }
    return frame;
  }

  // The box could not hold the request back: the person is handed the purchase, or has taken it.
  #handOver(request: Request, started: BrowserAnswer): void {
    const code = started.outcome === "done" || started.outcome === "lost" ? undefined : started.code;
    this.#parts.log("box.pay", { step: "start", outcome: started.outcome, code });
    if (started.outcome === "refused" && code === "person_active") {
      this.#settle(request, "taken");
      return;
    }
    const why = startWhy(started.outcome, code, started.outcome === "done" || started.outcome === "lost" ? undefined : started.detail);
    if (why !== undefined) {
      request.why = why;
    }
    this.#settle(request, "handed", startReason(started.outcome, code));
  }

  // What a box that checks the approval itself is given (rule 186): the approval, the action it signed, the account's heads and the request's
  // own members. None for a box in the cloud, and none when the heads can't be had or don't fit a call, so that box refuses and the person pays.
  async #proof(request: Request): Promise<Record<string, string | number>> {
    const heads = await this.#parts.heads?.(request.runId).catch(() => undefined);
    const approved = request.approved;
    if (heads === undefined || heads.length === 0 || approved === undefined) {
      return {};
    }
    return {
      approval: encodeBase64url(approved.approval),
      action: encodeBase64url(approved.action),
      heads: encodeBase64url(writeHeads(heads)),
      request: request.requestId,
      merchant: request.merchant,
      amount: request.amount,
      currency: request.currency,
      expires: request.expires,
    };
  }

  // Ends with the approval: a press that waited for a Chrome that was away is not sent once the approval's signed `exp` has passed, whatever the Chrome does.
  #approvalLimit(request: Request): { readonly signal: AbortSignal; release(): void } | undefined {
    const ends = request.approved === undefined ? undefined : this.#parts.approvalEnds?.(request.approved.approval);
    if (ends === undefined) {
      return undefined;
    }
    const stop = new AbortController();
    const left = ends - this.#time.now();
    if (left <= 0) {
      stop.abort();
      return { signal: stop.signal, release: () => undefined };
    }
    const cancel = this.#time.later(left, () => stop.abort());
    return { signal: stop.signal, release: cancel };
  }

  // The held request taken in parts and read as rule 95 writes it, then held to `https://` and the approval's host (rule 659); undefined,
  // with nothing sent anywhere, for one that doesn't read or names another address.
  async #heldRequest(request: Request, parts: number): Promise<PayRequestFrame | undefined> {
    const chunks: Uint8Array[] = [];
    for (let part = 1; part <= parts; part++) {
      const answer = await this.#parts.own("pay_part", { pay: request.pay, part }, request.runId);
      const bytes = answer.outcome === "done" ? decodeBase64url(answer.text) : undefined;
      if (bytes === undefined) {
        return undefined;
      }
      chunks.push(bytes);
    }
    const frame = readHeld(request.requestId, concat(chunks));
    if (frame === undefined || !frame.url.startsWith(`https://${request.host}/`)) {
      this.#parts.log("box.pay", { step: "held", outcome: frame === undefined ? "unreadable" : "wrong_host" });
      return undefined;
    }
    return frame;
  }

  // An approval or a decline: the open request it names; for one that isn't open, its frame as it is goes to that connection alone.
  #open(socket: WebSocket, frame: { readonly requestId: string }): Request | undefined {
    const request = this.#requests.get(frame.requestId);
    if (request === undefined) {
      this.#parts.refuse(socket);
      return undefined;
    }
    if (request.state !== "open") {
      this.#parts.send(socket, frameOf(request, this.#parts.deviceOf(socket)));
      return undefined;
    }
    return request;
  }

  // An answer or a failure: the `paying` request it names, from a connection of the approving device, the first one alone.
  #paying(socket: WebSocket, frame: { readonly requestId: string }): Request | undefined {
    const request = this.#requests.get(frame.requestId);
    if (request === undefined) {
      this.#parts.refuse(socket);
      return undefined;
    }
    const device = this.#parts.deviceOf(socket);
    if (request.state !== "paying" || request.answered === true || device === undefined || device !== request.device) {
      this.#parts.send(socket, frameOf(request, device));
      return undefined;
    }
    return request;
  }

  // A request leaves where it stood and never opens again (rule 661): the box drops the payment, every device hears how it ended, the task
  // reads it, and a purchase that had an approval is kept sealed.
  #settle(request: Request, state: PayState, reason?: string, stops = false): void {
    request.state = state;
    if (reason !== undefined) {
      request.reason = reason;
    }
    request.stop?.();
    request.awayStop?.();
    request.awayStop = undefined;
    request.link = "up";
    request.held = undefined;
    this.#stands(request);
    // A purchase that went through, may have, or went to a token processor is kept sealed before the sealed request goes (`#told`): a restart in between must not lose it.
    if (standingOf(request) === undefined || request.approved === undefined) {
      this.#forget(request.requestId);
    }
    this.#tell(request);
    this.#parts.log("box.pay", { step: state, ...(reason === undefined ? {} : { reason }) });
    // A payment that ends handed over for the person's own step on the page (the bank's check) leaves the task asking them to finish it: that ask has an
    // end, the clock below. Any other payment that ends is over: its task is not marked as asking, so there is no wait to end and no clock, and the next
    // thing the person asks is a new purchase, never an answer to this one.
    if ((state === "handed" || state === "failed") && request.reason === "finish_on_page") {
      this.#startClock(request.runId);
    }
    if (stops) {
      this.#parts.stop?.(request.runId);
    } else if (state === "declined" || state === "expired") {
      this.#parts.over?.(request.runId);
    }
    // A followed request's payment goes on in the box, with its second request, as the follow-up's.
    if (request.followed !== true) {
      void this.#end(request.pay, request.runId);
    }
    void this.#told(request).catch((error: unknown) => this.#parts.failed(error));
  }

  // A purchase that went through, may have, or went to a token processor stands in the way of a repeat from here on: when it ended, and the transcript's newest
  // seq then, which only a message of the person's after it passes (`repeatAt`). The seq is read before anything can ask again, or the repeat holds until it is.
  #stands(request: Request): void {
    if (standingOf(request) === undefined || request.state === "paying") {
      return;
    }
    request.settledAt = this.#time.now();
    // The seq it ended at is the one a message must pass; an earlier one is let go of at once, or a message the person wrote before the end (and the task read after)
    // would pass it for as long as the read takes, or for good when it fails.
    request.afterSeq = undefined;
    this.#readSeq(request);
  }

  // The transcript's newest seq now, kept with the request when it ends.
  #readSeq(request: Request): void {
    request.seqRead = (this.#parts.newestSeq?.() ?? Promise.resolve(undefined)).then(
      (seq) => {
        if (seq !== undefined) {
          request.afterSeq = seq;
        }
      },
      () => undefined,
    );
  }

  async #told(request: Request): Promise<void> {
    let text: string | undefined;
    try {
      text = await this.#outcomeText(request);
    } catch (error) {
      this.#parts.failed(error);
    }
    await this.#keepPurchase(request);
    // The task reads one outcome of a purchase: its follow-up's, when the processor asked again. A task that has ended reads none (the loop answers `false`): the
    // conversation's model writes the one line then, from the same words but never the page, which an ended task's browser can no longer vouch for.
    if (text !== undefined && request.followed !== true) {
      await this.#deliver(request, text);
    }
  }

  /** A purchase the person approved is kept sealed, and the request let go of only once it is: one that could not be kept stays (in memory, and in the request's own storage until it lapses), and holds the shop meanwhile. */
  async #keepPurchase(request: Request): Promise<void> {
    if (request.approved === undefined) {
      return;
    }
    let page: string | undefined;
    if (request.state === "paid" || request.state === "submitted") {
      page = await this.#parts.pageNow(request.runId).catch(() => undefined);
    }
    await request.seqRead;
    const kept = this.#parts.record?.({
      runId: request.runId,
      action: request.approved.action,
      approval: request.approved.approval,
      payment: "vault-card",
      state: request.reason === undefined ? request.state : `${request.state}.${request.reason}`,
      ...(page === undefined ? {} : { page }),
      merchant: request.merchant,
      amount: request.amount,
      currency: request.currency,
      ...(request.afterSeq === undefined ? {} : { afterSeq: request.afterSeq }),
      ...(request.routine === undefined ? {} : { routine: request.routine }),
    });
    if (kept !== false) {
      this.#forget(request.requestId);
    }
  }

  async #deliver(request: Request, text: string): Promise<void> {
    if (await this.#parts.outcome(request.runId, text)) {
      return;
    }
    const plain = conversationLine(request);
    if (plain !== undefined) {
      this.#forTurns(plain);
    }
  }

  /** A run's outcome of a request that was never read back: the task reads `text`, or, when it ended, the conversation reads `plain`. */
  #tellRun(run: string, text: string, plain: string): void {
    this.#parts
      .outcome(run, text)
      .then((read) => {
        if (!read) {
          this.#forTurns(plain);
        }
      })
      .catch((error: unknown) => this.#parts.failed(error));
  }

  /** The outcomes held for the conversation, until a turn takes them: memory only, fixed words that name no one and nothing of the payment but how it ended. */
  readonly #turnOutcomes: TurnOutcome[] = [];
  /** Outcomes a turn took, kept until the turn is over so one that failed before it told anything can put them back (`outcomes.restore`). */
  readonly #turnTaken: TurnOutcome[] = [];
  #turnOutcomeId = 0;

  #forTurns(text: string): void {
    // Ids start from the clock's seconds and only rise, so one posted after a restart never repeats an id a turn that began before it still holds
    // (the turns add an id to a seq 2 ** 40 up: seconds stay far below the next range).
    this.#turnOutcomeId = Math.max(this.#turnOutcomeId + 1, Math.floor(this.#time.now() / 1000));
    this.#turnOutcomes.push({ id: this.#turnOutcomeId, text: `${CONVERSATION_LEAD} ${text}`, at: this.#time.now() });
    this.#turnOutcomes.splice(0, Math.max(0, this.#turnOutcomes.length - MOST_FOR_TURNS));
    this.#parts.toTurns?.();
  }

  /** The turns' inbox: how a payment ended whose task had ended first (the conversation tells the person, as it tells a card's outcome). */
  readonly outcomes: OutcomeInbox = {
    pending: async () => [...this.#turnOutcomes],
    consume: async (ids) => {
      for (const id of ids) {
        const at = this.#turnOutcomes.findIndex((each) => each.id === id);
        const [took] = at >= 0 ? this.#turnOutcomes.splice(at, 1) : [];
        if (took !== undefined) {
          this.#turnTaken.push(took);
        }
      }
      this.#turnTaken.splice(0, Math.max(0, this.#turnTaken.length - MOST_FOR_TURNS));
    },
    // How a payment ended cannot be asked of the person again, so a turn that failed before it told them gives it back.
    restore: async (ids) => {
      const back: number[] = [];
      for (const id of ids) {
        const at = this.#turnTaken.findIndex((each) => each.id === id);
        const [took] = at >= 0 ? this.#turnTaken.splice(at, 1) : [];
        if (took !== undefined) {
          this.#turnOutcomes.push(took);
          back.push(id);
        }
      }
      this.#turnOutcomes.sort((a, b) => a.at - b.at || a.id - b.id);
      return back;
    },
  };

  // What the task reads of how the payment ended (the commands spec, rule 107); nothing for a take-over, which tells it itself, or an end.
  async #outcomeText(request: Request): Promise<string | undefined> {
    if (request.followed === true) {
      return undefined;
    }
    switch (request.state) {
      case "paid":
      case "submitted":
      case "refused": {
        const page = await this.#parts.pageNow(request.runId);
        const [line, unseen] = OUTCOME_LINES[request.state];
        return page === undefined ? unseen : `${line}\n${page}`;
      }
      case "handed":
        if (request.reason === "finish_on_page") {
          request.handOver();
          return FINISH_ON_PAGE;
        }
        return `The payment couldn't be made from their device${HANDED_BECAUSE[request.why ?? request.reason ?? ""] ?? ""}. ${TELL_THEM}`;
      case "failed":
        return MAYBE_PAID;
      case "declined":
        return request.byWords === true ? undefined : DECLINED;
      case "expired":
        return EXPIRED;
      case "stopped":
        request.handOver();
        return PAYMENTS_STOPPED;
      case "ended":
        if (request.gone !== true) {
          return undefined;
        }
        return request.follows === undefined ? BROWSER_GONE : BROWSER_GONE_AFTER_CARD;
      default:
        return undefined;
    }
  }

  // Every full device hears how the request stands, `mine` on the approving one's, and every companion that it waits on the phone.
  #tell(request: Request): void {
    this.#parts.broadcast(frameOf(request), request.device, payMinorOf(request));
    this.#parts.toCompanions(waitingOf(request), payMinorFor(request.recogniser));
  }

  async #end(pay: string, run: string): Promise<void> {
    const answer = await this.#parts.own("pay_end", { pay }, run);
    this.#parts.log("box.pay", { step: "pay_end", outcome: answer.outcome });
  }

  #stop(): { readonly on: boolean; readonly at: number } {
    const kept = this.#parts.kept.get(PAY_STOP_KEY) as { on?: unknown; at?: unknown } | undefined;
    return typeof kept?.on === "boolean" && typeof kept.at === "number" ? { on: kept.on, at: kept.at } : { on: false, at: 0 };
  }

  #of(runId: string): Request[] {
    return [...this.#requests.values()].filter((each) => each.runId === runId);
  }

  /**
   * What a restart did not take (rule 655): every request kept sealed is read back once keys are held, and goes on from where it stood. An `open` one is
   * open again for the person's approval; an `approved` one, whose second step the restart cut off, runs it again (the box pays once per pending payment
   * and refuses a second start, so nothing is paid twice) unless payments were stopped meanwhile; a `paying` one lost its held request with the instance
   * but not the device's answer, which may still come: it waits its time for it and ends `failed` if none does. Called when the instance starts and
   * again whenever keys arrive.
   */
  restore(): void {
    const seal = this.#parts.seal;
    if (seal === undefined) {
      return;
    }
    for (const requestId of Object.keys(this.#index())) {
      if (this.#requests.has(requestId)) {
        continue;
      }
      const request = this.#readBack(requestId, seal);
      if (request === undefined) {
        continue;
      }
      if (this.#index()[requestId]?.state === "paying" && request.state === "approved") {
        // The copy is older than the index: the held request had gone to the device, so the second step must not run again.
        request.state = "paying";
      }
      this.#keep(request);
      this.#parts.log("box.pay", { step: "restored", state: request.state });
      this.#resume(request);
    }
    for (const [runId, due] of Object.entries(this.#clockTimes())) {
      if (!this.#clocks.has(runId)) {
        this.#clocks.set(
          runId,
          this.#time.later(Math.max(0, due - this.#time.now()), () => this.#lapse(runId)),
        );
      }
    }
  }

  // One kept request opened with the key that was made for its id; undefined for one that doesn't open (no key, another id's blob) or doesn't read,
  // which is dropped.
  #readBack(requestId: string, seal: NonNullable<PaymentsParts["seal"]>): Request | undefined {
    const stored = this.#parts.kept.get(PAY_REQUEST_KEY + requestId);
    let bytes: Uint8Array | undefined;
    if (stored instanceof ArrayBuffer) {
      bytes = new Uint8Array(stored);
    } else if (ArrayBuffer.isView(stored)) {
      bytes = new Uint8Array(stored.buffer, stored.byteOffset, stored.byteLength);
    }
    const plain = bytes === undefined || bytes.length === 0 ? undefined : seal.open(bytes, requestId);
    if (plain === undefined) {
      return undefined;
    }
    const request = this.#requestOf(plain, requestId);
    if (request === undefined) {
      this.#forget(requestId);
    }
    return request;
  }

  // A request read back goes on from where it stood.
  #resume(request: Request): void {
    if (request.state === "paying") {
      // A restore of a request its task was already told of (the alarm found it unread past its time) is told the same way again, once.
      request.stop = this.#time.later(PAY_ANSWER_MS, () => {
        if (request.state === "paying" && request.answered !== true) {
          this.#settle(request, "failed", "outcome_unknown");
        }
      });
      this.#tell(request);
      return;
    }
    if (this.stopped() && (request.state === "approved" || request.state === "open")) {
      this.#settle(request, "stopped");
      return;
    }
    if (request.state === "open" && request.expires <= this.#time.now()) {
      this.#settle(request, "expired");
      return;
    }
    if (request.state === "open") {
      request.stop = this.#time.later(Math.max(0, request.expires - this.#time.now()), () => {
        if (request.state === "open") {
          this.#settle(request, "expired");
        }
      });
    }
    this.#tell(request);
    if (request.state === "approved") {
      this.#payFrom(request);
    }
  }

  /**
   * The object's alarm came: an open request past its time ends `expired`, a hand-over nobody took ends (`lapsed`), and a request kept but not yet read
   * back (no key came) that lapsed is dropped and its task told so. The time of the next one due, for the alarm to be set again; undefined when none.
   */
  alarm(now: number = this.#time.now()): number | undefined {
    let next: number | undefined;
    const due = (at: number): void => {
      next = next === undefined ? at : Math.min(next, at);
    };
    for (const [runId, at] of Object.entries(this.#clockTimes())) {
      if (at <= now) {
        this.#lapse(runId);
      } else {
        due(at);
      }
    }
    for (const request of [...this.#requests.values()].filter((each) => each.state === "open")) {
      if (request.expires <= now) {
        this.#settle(request, "expired");
      } else {
        due(request.expires);
      }
    }
    for (const [requestId, entry] of Object.entries(this.#index())) {
      if (!this.#requests.has(requestId)) {
        const at = this.#unread(requestId, entry, now);
        if (at !== undefined) {
          due(at);
        }
      }
    }
    return next;
  }

  // A request kept but never read back (no key came): its task is told what is true of it, once, and what became of it when keys come is the
  // restore's to say. Only an `open` one, which nothing was done for, is dropped; an approved or paying one may have sent the card, so its sealed
  // request stays (a day past its time at most) for the restore to end the box's payment and keep the purchase. The time it next needs the alarm.
  #unread(requestId: string, entry: IndexEntry, now: number): number | undefined {
    if (entry.expires > now) {
      return entry.expires;
    }
    if (entry.state === "open") {
      this.#forget(requestId);
      this.#parts.over?.(entry.run);
      this.#tellRun(entry.run, EXPIRED, "The person didn't approve the payment in time, so nothing was paid.");
      return undefined;
    }
    if (entry.told !== true) {
      this.#parts.kept.put(PAY_INDEX_KEY, { ...this.#index(), [requestId]: { ...entry, told: true } });
      const text = entry.state === "paying" ? MAYBE_PAID : `The payment couldn't be made from their device${HANDED_BECAUSE.approval_expired}. ${TELL_THEM}`;
      this.#tellRun(entry.run, text, text);
      return entry.expires + UNREAD_KEPT_MS;
    }
    if (entry.expires + UNREAD_KEPT_MS <= now) {
      this.#forget(requestId);
      return undefined;
    }
    return entry.expires + UNREAD_KEPT_MS;
  }

  #index(): Record<string, IndexEntry> {
    const kept = this.#parts.kept.get(PAY_INDEX_KEY);
    return typeof kept === "object" && kept !== null && !ArrayBuffer.isView(kept) ? (kept as Record<string, IndexEntry>) : {};
  }

  // Keeps a live request across a restart: its members sealed, and the content-free index. None while no key is held; never a follow-up, which holds
  // the card's own request in memory.
  #persist(request: Request): void {
    const seal = this.#parts.seal;
    if (seal === undefined || request.preheld !== undefined || !isLive(request.state)) {
      return;
    }
    const sealed = seal.sealed(new TextEncoder().encode(JSON.stringify(keptOf(request))), request.requestId);
    if (sealed === undefined) {
      this.#markState(request);
      return;
    }
    this.#parts.kept.put(PAY_REQUEST_KEY + request.requestId, sealed);
    this.#parts.kept.put(PAY_INDEX_KEY, {
      ...this.#index(),
      [request.requestId]: { run: request.runId, state: request.state, expires: request.expires },
    });
    this.#parts.wake?.(request.expires);
  }

  // With no key held the request can't be sealed again, but where it stands needs none: a request kept as `approved` that has since gone on to `paying`
  // is not paid again by a restart that finds the older copy.
  #markState(request: Request): void {
    const index = this.#index();
    const entry = index[request.requestId];
    if (entry !== undefined && entry.state !== request.state) {
      this.#parts.kept.put(PAY_INDEX_KEY, { ...index, [request.requestId]: { ...entry, state: request.state } });
    }
  }

  #forget(requestId: string): void {
    const index = this.#index();
    if (!(requestId in index)) {
      return;
    }
    const { [requestId]: _, ...rest } = index;
    this.#parts.kept.put(PAY_INDEX_KEY, rest);
    if (this.#parts.kept.delete === undefined) {
      this.#parts.kept.put(PAY_REQUEST_KEY + requestId, new Uint8Array());
    } else {
      this.#parts.kept.delete(PAY_REQUEST_KEY + requestId);
    }
  }

  #requestOf(plain: Uint8Array, requestId: string): Request | undefined {
    const kept = readKept(plain);
    if (kept === undefined || kept.requestId !== requestId) {
      return undefined;
    }
    const approved =
      kept.approved === undefined ? undefined : { action: decodeBase64url(kept.approved.action), approval: decodeBase64url(kept.approved.approval) };
    if (approved !== undefined && (approved.action === undefined || approved.approval === undefined)) {
      return undefined;
    }
    return {
      requestId: kept.requestId,
      runId: kept.runId,
      pay: kept.pay,
      control: kept.control,
      field: kept.field,
      top: kept.top,
      merchant: kept.merchant,
      amount: kept.amount,
      currency: kept.currency,
      recogniser: kept.recogniser,
      host: kept.host,
      expires: kept.expires,
      handOver: this.#parts.handOverFor?.(kept.runId) ?? (() => undefined),
      state: kept.state,
      asked: kept.asked ?? 1,
      link: "up",
      ...(kept.repeat === undefined ? {} : { repeat: kept.repeat }),
      ...(kept.device === undefined ? {} : { device: kept.device }),
      ...(approved?.action === undefined || approved.approval === undefined ? {} : { approved: { action: approved.action, approval: approved.approval } }),
    };
  }

  // The clock of a hand-over (`HANDED_MS`): kept as a time per run, content-free, so the alarm ends it across a restart too.
  #clockTimes(): Record<string, number> {
    const kept = this.#parts.kept.get(PAY_CLOCKS_KEY);
    return typeof kept === "object" && kept !== null ? (kept as Record<string, number>) : {};
  }

  #startClock(runId: string): void {
    this.#cancelClock(runId);
    const at = this.#time.now() + HANDED_MS;
    this.#parts.kept.put(PAY_CLOCKS_KEY, { ...this.#clockTimes(), [runId]: at });
    this.#clocks.set(
      runId,
      this.#time.later(HANDED_MS, () => this.#lapse(runId)),
    );
    this.#parts.wake?.(at);
  }

  #cancelClock(runId: string): void {
    this.#clocks.get(runId)?.();
    this.#clocks.delete(runId);
    const { [runId]: gone, ...rest } = this.#clockTimes();
    if (gone !== undefined) {
      this.#parts.kept.put(PAY_CLOCKS_KEY, rest);
    }
  }

  #lapse(runId: string): void {
    this.#cancelClock(runId);
    this.#parts.log("box.pay", { step: "handover_lapsed" });
    this.#parts.lapsed?.(runId);
  }

  #keep(request: Request): void {
    this.#requests.set(request.requestId, request);
    const ended = [...this.#requests.values()].filter((each) => !isLive(each.state));
    for (const old of ended.slice(0, Math.max(0, ended.length - KEPT_ENDED))) {
      this.#requests.delete(old.requestId);
    }
  }
}

/** A request as it is sealed in the object's storage: everything but its state (the index holds that) and what the instance made (timers, closures). */
interface KeptRequest {
  readonly requestId: string;
  /** Where it stands, inside the seal: the index beside it is plain and says it only for the alarm. */
  readonly state: "open" | "approved" | "paying";
  readonly runId: string;
  readonly pay: string;
  readonly control: FillField;
  readonly field: { readonly ref: string; readonly role: string; readonly name?: string };
  readonly top: string;
  readonly merchant: string;
  readonly amount: number;
  readonly currency: string;
  readonly recogniser: string;
  readonly host: string;
  readonly expires: number;
  /** How many times the task asked, when more than once (rule 1001). */
  readonly asked?: number;
  /** When the earlier purchase this one repeats ended (rule 1001), when it repeats one. */
  readonly repeat?: number;
  readonly device?: string;
  readonly approved?: { readonly action: string; readonly approval: string };
}

function keptOf(request: Request): KeptRequest {
  return {
    requestId: request.requestId,
    state: request.state as KeptRequest["state"],
    runId: request.runId,
    pay: request.pay,
    control: request.control,
    field: request.field,
    top: request.top,
    merchant: request.merchant,
    amount: request.amount,
    currency: request.currency,
    recogniser: request.recogniser,
    host: request.host,
    expires: request.expires,
    ...(request.asked > 1 ? { asked: request.asked } : {}),
    ...(request.repeat === undefined ? {} : { repeat: request.repeat }),
    ...(request.device === undefined ? {} : { device: request.device }),
    ...(request.approved === undefined
      ? {}
      : { approved: { action: encodeBase64url(request.approved.action), approval: encodeBase64url(request.approved.approval) } }),
  };
}

/** A sealed request as it reads back; undefined for one that does not read as a request of this build. */
function readKept(plain: Uint8Array): KeptRequest | undefined {
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder().decode(plain));
  } catch {
    return undefined;
  }
  const kept = value as Partial<KeptRequest> | null;
  const text = (member: unknown): member is string => typeof member === "string" && member !== "";
  if (
    typeof kept !== "object" ||
    kept === null ||
    !text(kept.requestId) ||
    !text(kept.runId) ||
    !text(kept.pay) ||
    typeof kept.control !== "object" ||
    kept.control === null ||
    typeof kept.field !== "object" ||
    kept.field === null ||
    !text(kept.top) ||
    !text(kept.merchant) ||
    typeof kept.amount !== "number" ||
    !text(kept.currency) ||
    !text(kept.recogniser) ||
    !text(kept.host) ||
    typeof kept.expires !== "number" ||
    (kept.asked !== undefined && (!Number.isInteger(kept.asked) || kept.asked < 2)) ||
    (kept.repeat !== undefined && !Number.isSafeInteger(kept.repeat)) ||
    (kept.state !== "open" && kept.state !== "approved" && kept.state !== "paying")
  ) {
    return undefined;
  }
  return kept as KeptRequest;
}

/** Whether an open or approved request is for the checkout a new offer read: the same page, merchant, amount, currency and processor. */
function sameCheckout(request: Request, read: Extract<BoxCheckout, { kind: "certain" }>, merchant: string, recogniser: string): boolean {
  return (
    request.top === read.top &&
    request.merchant === merchant &&
    request.amount === read.amount &&
    request.currency === read.currency &&
    request.recogniser === recogniser
  );
}

/**
 * How a payment ended, for the conversation's model when the task that waited on it had ended first (`outcomes`): the same facts the task reads, with no page (an
 * ended task's browser can no longer vouch for one, and a page is a stranger's words) and nothing it would do on the page. Nothing for what the person did themselves
 * (declined, stopped payments) or what ended with the task: they know.
 */
function conversationLine(request: Request): string | undefined {
  switch (request.state) {
    case "paid":
      return "The payment went through.";
    case "submitted":
      return "Their card went to the shop's payment processor. The shop charges it when it takes the order, so the order may not be confirmed yet.";
    case "refused":
      return "The payment didn't go through, so nothing was paid.";
    case "handed":
      return request.reason === "finish_on_page"
        ? "The payment isn't finished: the page asks them to confirm it, such as a check with their bank."
        : `The payment couldn't be made from their device${HANDED_BECAUSE[request.why ?? request.reason ?? ""] ?? ""}.`;
    case "failed":
      return "The payment may or may not have gone through, so don't pay again. Tell them to check the order.";
    case "expired":
      return "The person didn't approve the payment in time, so nothing was paid.";
    case "ended":
      return request.gone === true ? goneLine(request) : undefined;
    default:
      return undefined;
  }
}

function goneLine(request: Request): string {
  return request.follows === undefined ? BROWSER_GONE : BROWSER_GONE_AFTER_CARD;
}

/** A request's frame, every member as it opened (rule 661), `mine` on the connections of the device whose approval was taken. */
function frameOf(request: Request, device?: string): PayFrame {
  return {
    type: "pay",
    requestId: request.requestId,
    state: request.state,
    runId: request.runId,
    top: request.top,
    merchant: request.merchant,
    amount: request.amount,
    currency: request.currency,
    recogniser: request.recogniser,
    host: request.host,
    expires: request.expires,
    ...(request.state === "handed" || request.state === "failed" ? { reason: request.reason ?? "failed" } : {}),
    ...(request.follows === undefined ? {} : { follows: request.follows }),
    ...(request.asked > 1 ? { asked: request.asked } : {}),
    ...(request.link === "away" && isLive(request.state) ? { link: "away" as const } : {}),
    ...(request.repeat === undefined ? {} : { repeat: request.repeat }),
    ...(device !== undefined && device === request.device && MINE_STATES.includes(request.state) ? { mine: true as const } : {}),
  };
}

/** A request as a companion is told of it (rule 747): where it stands, and nothing of what it pays. */
function waitingOf(request: Request): PayWaitingFrame {
  return { type: "pay_waiting", requestId: request.requestId, runId: request.runId, state: request.state, expires: request.expires };
}

/** The request as the core's check takes it (the crypto objects spec, rule 155). */
function paymentRequestOf(request: Request): PaymentRequest {
  return {
    id: request.requestId,
    run: request.runId,
    merchant: request.merchant,
    amount: request.amount,
    currency: request.currency,
    top: request.top,
    recogniser: request.recogniser,
    host: request.host,
    expires: request.expires,
  };
}

/** The checkout read again just before `pay_start` (rule 659): certain, and the request's merchant, amount, currency and card field. */
function sameRead(request: Request, read: BoxCheckout | undefined): boolean {
  // A card from the person's store is only ever read from the labels or the control's name, never from a charge phrase (browser-box spec, rule 115).
  if (read?.kind !== "certain" || read.card.kind !== "field" || read.from !== undefined) {
    return false;
  }
  const { card } = read;
  const sameField = card.ref === request.field.ref && card.role === request.field.role && card.name === request.field.name;
  return read.top === request.top && read.amount === request.amount && read.currency === request.currency && sameField;
}

/** Whether a browser's answer to the offer says it takes no payments: it lists no such op, or it will not act on this page (`person_active` with a `detail`). */
function takesNoPayments(answer: BrowserAnswer): answer is Extract<BrowserAnswer, { readonly code: string }> {
  return answer.outcome === "refused" && (answer.code === "unsupported" || (answer.code === "person_active" && answer.detail !== undefined));
}

/** Why a payment the box didn't start was handed to the person (rule 661): nothing sent, the page changed, or the request too large. */
function startReason(outcome: BrowserAnswer["outcome"], code: string | undefined): string {
  if (outcome === "refused" && code === "approval_expired") {
    return "approval_expired";
  }
  // The person's own browser checks the approval itself before it types or presses (browser-box spec, rule 186): its refusal says so, never "the page changed".
  if (outcome === "refused" && (code === "bad_seal" || code === "unsupported")) {
    return "unverified";
  }
  if (outcome === "failed" && code === "too_large") {
    return "request_mismatch";
  }
  if (outcome === "failed" && code === "no_request") {
    return "no_request";
  }
  return outcome === "refused" || code === "wrong_kind" ? "changed" : "no_request";
}

/**
 * What the model is told beyond the hand-over's reason when the box's start says why the page sent no payment request: a press that never reached
 * the page's button, or an error the page showed after it. A fixed word from the box, never the page's own.
 */
function startWhy(outcome: BrowserAnswer["outcome"], code: string | undefined, detail: string | undefined): string | undefined {
  return outcome === "failed" && code === "no_request" && (detail === "not_pressed" || detail === "page_error") ? detail : undefined;
}

const HEADER_NAME = /^[a-z0-9-]{1,64}$/;
const HEADER_VALUE = /^[\x20-\x7e]{0,1024}$/;
const METHOD = /^[A-Z]{1,16}$/;

/** The held request as rule 95 writes it, as the `pay_request` that carries it; undefined for one that doesn't read within the limits. */
export function readHeld(requestId: string, bytes: Uint8Array): PayRequestFrame | undefined {
  let value: unknown;
  try {
    // biome-ignore lint/style/useNamingConvention: the decoder's own option names
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes));
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  const { method, url, headers, body, ...rest } = value as Record<string, unknown>;
  const pairs = Array.isArray(headers) ? headers : [];
  const fits = (pair: unknown) =>
    Array.isArray(pair) &&
    pair.length === 2 &&
    typeof pair[0] === "string" &&
    HEADER_NAME.test(pair[0]) &&
    typeof pair[1] === "string" &&
    HEADER_VALUE.test(pair[1]);
  const bodyFits = body === undefined || (typeof body === "string" && body !== "" && decodeBase64url(body) !== undefined && body.length <= 43_691);
  const urlFits = typeof url === "string" && url.length >= 1 && url.length <= 2048;
  if (Object.keys(rest).length > 0 || typeof method !== "string" || !METHOD.test(method) || !urlFits || !Array.isArray(headers)) {
    return undefined;
  }
  if (pairs.length > 32 || !pairs.every(fits) || !bodyFits) {
    return undefined;
  }
  return {
    type: "pay_request",
    requestId,
    method,
    url,
    headers: pairs as [string, string][],
    ...(typeof body === "string" ? { body } : {}),
  };
}

function concat(chunks: readonly Uint8Array[]): Uint8Array {
  const whole = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    whole.set(chunk, at);
    at += chunk.length;
  }
  return whole;
}
