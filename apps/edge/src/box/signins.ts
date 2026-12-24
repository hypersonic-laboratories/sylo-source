// Signing in from a device on your Sylo's side (the client protocol, rules 591 to 600, and the commands spec, rules 105 and 106). When the
// box refuses a browser task's call for a field only the person fills, or the task asks for a field's fill with `sylo browser fill`, your
// Sylo asks the box for a fill offer for it and, on a site it fills, opens a sign-in request on the person's full devices. The first device's
// sealed answer goes to the box's `fill` unread, as your Sylo holds no key that opens it; a decline ends the request, and the client then stops the
// task (rule 342); taking the browser over ends the request. A code's request may instead be filled from the person's mail at their tap: your Sylo looks
// for the code itself and seals it to the box's key at once. A request lives as long as its task waits on it, with no clock of its own: it ends on an
// answer, a decline, the person taking the browser over, the task ending or a newer request of the task replacing it. It is kept sealed beside the task's wait
// (`signin-keeper.ts`), so a restart or an eviction neither loses it nor leaves its task with a false word, and is restored only while a task still
// waits on it. The connection whose answer was taken, a code found and a seal live in this instance alone, never in storage, and a seal only until
// the box has taken it.
import type { BrowserAnswer, BrowserCall, FillField, HostArg } from "@sylo/cli/context";
import { WINDOW_CLOSES } from "@sylo/loop/runs";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { fillStepWord } from "@sylo/protocol/box/fill-steps";
import { isHttps } from "@sylo/protocol/box/identity-pages";
import {
  type BoxFillOffer,
  FILL_AFTER_INSERT,
  IDENTIFIER_STEP_MINOR,
  LINK_APEX_MINOR,
  readBoxFilled,
  readBoxFillOffer,
  readBoxLanded,
  readBoxOpened,
} from "@sylo/protocol/box/ops";
import { auditEventSchema } from "@sylo/protocol/client/audit";
import { type AuditSink, emitSafely } from "@sylo/protocol/client/audit-sink";
import { type Speech, speaks } from "@sylo/protocol/client/caps";
import {
  type ServerFrame,
  SIGNIN_LINK_MINOR,
  type SigninAnswerFrame,
  type SigninClearFrame,
  type SigninDeclineFrame,
  type SigninFrame,
  type SigninHold,
  type SigninHoldFrame,
  type SigninMailFrame,
  type SigninMailServerFrame,
  type SigninMailState,
  type SigninState,
} from "@sylo/protocol/client/frames";
import { typedCodeOf } from "@sylo/protocol/client/typed-code";
import type { Log } from "../log.ts";
import {
  addFilterCounts,
  type LinkFilterCounts,
  type LinkJudgement,
  type LinkMessage,
  type LookedMessage,
  MAIL_CODE_AFTER_MS,
  MAIL_CODE_BEFORE_MS,
  MAIL_LINK_BEFORE_MS,
  mailCode,
  mailCodeReceived,
  mailLinksCounted,
  NO_FILTER_COUNTS,
} from "../mail-code.ts";
import type { Where } from "./mac-route.ts";
import type { PodFill } from "./pod-fill.ts";
import type { KeptRequest } from "./signin-keeper.ts";
import { logSignin, type SigninFields } from "./signin-record.ts";

/**
 * Whether a full device counts as one that can answer a request for the Vault (client protocol, capability `signin_answers`): it said so in its `hello`, or it
 * is a build that has no word for it. A build that speaks `signin_hold` knows the capability's neighbours and says `signin_answers` only while it can answer,
 * so one that speaks the first and not the second cannot (it holds no biometric presence key: it offers no saved login and seals nothing). A build older
 * than `signin_hold` cannot say either way and counts, as it always did.
 */
export function canAnswer(speech: Speech): boolean {
  return speaks(speech, "signin_answers") || !speaks(speech, "signin_hold");
}

/**
 * A browser task's update that says it waits on the Vault, with whether a full device that can answer is connected now (client protocol, rule 915, capability
 * `vault_holder`): the edge alone knows its connections, so it says it once, here, for every update and every sync. One boolean; no other frame gets it, and
 * nothing of the request or the Vault travels with it. A connection that does not speak the capability is sent the frame without it (`CAP_LOWERINGS`).
 */
export function withHolder<Frame extends ServerFrame>(frame: Frame, holder: boolean): Frame {
  return frame.type === "run_update" && frame.vault === true ? { ...frame, holder } : frame;
}

/**
 * A browser task's update that waits on the Vault, with what the full devices said of its request (client protocol, capability `signin_hold`): `hold` is set only
 * where there is a word to tell, and nothing of the request or the Vault travels with it. A connection that does not speak the capability is sent the frame
 * without it (`CAP_LOWERINGS`).
 */
export function withHold<Frame extends ServerFrame>(frame: Frame, hold: SigninHold | undefined): Frame {
  return frame.type === "run_update" && frame.vault === true && hold !== undefined ? { ...frame, hold } : frame;
}

/**
 * The most a request is ever open (rule 591): the day a signed fill key may stand at most (the crypto objects spec, rule 206). It is the bound the
 * request's `expires` member names, not a time the person is given: a request ends when its task stops waiting on it, long before.
 */
export const SIGNIN_MAX_MS = 24 * 3_600_000;
/**
 * What a task reads when their device's fill went in, before the page as it is now (the commands spec, rule 105). It says what was done and no
 * more: whether the site took it is for a later look of the page to show.
 */
export const FILLED = "Their device typed it in; the site hasn't been seen to accept it yet. The page as it is now:";
/** What it reads when their device's sign-in couldn't be filled in, before the page. */
export const NOT_FILLED = "Their device's sign-in couldn't be filled in, so nothing was typed. The page as it is now:";
/** The lines written down for a code the person typed in a chat, in place of it: neither holds a digit of it (the site is a registrable domain). */
const sentLine = (site: string): string => `Sent your code to the ${site} sign-in`;
const notSentLine = (site: string): string => `Your code for the ${site} sign-in didn't go in.`;
/** The line for a code that reached a request already filled another way (the mail's code, a device's answer): it was not used. */
const notUsedLine = (site: string): string => `The ${site} sign-in already had its code, so yours wasn't used.`;
/** The line for a message judged a code that no request takes (a year, a phone number, a wrong length, a late code, a request that ended): no site is known. */
const NOT_TAKEN_LINE = "That looked like a sign-in code, so it wasn't sent. To send a number as a message, add a word to it.";
/** What a task reads, ahead of the person's words, when those words closed its open sign-in request (the commands spec, rules 105 and 106). */
export const CLOSED_BY_WORDS = `The sign-in request on their device closed when they answered you here. Nothing was filled. ${WINDOW_CLOSES}`;
/**
 * What it reads instead when the page moved under the fill (the box's `changed` with no `after_insert`, or `not_found`): nothing was typed, and
 * the task asks their device again on the page as it is now. It names no login and says nothing of whether the vault held one (rule 105).
 */
export const PAGE_MOVED =
  "The page changed while their device's sign-in was going in, so nothing was typed. Ask their device again with sylo browser fill on the field as it is now. The page as it is now:";
export const PAGE_MOVED_UNSEEN =
  "The page changed while their device's sign-in was going in, so nothing was typed. Observe the page, then ask their device again with sylo browser fill on the field as it is now.";
/**
 * What a task reads when its request ended any way but an answer: the person's device closed it, it reached its day, or the browser it was made in
 * went (the commands spec, rule 105). Every end of a request resumes the task that waits on it, so no task waits on a request that is gone.
 */
export const REQUEST_CLOSED =
  "The sign-in request on their device closed before they answered, so nothing was typed. Ask their device again with sylo browser fill on the field as it is now.";
/** In place of each when the box couldn't say how the page is now, as a hand-back without a look says it. */
export const FILLED_UNSEEN = "Their device typed it in; the site hasn't been seen to accept it yet. Observe the page to see it as it is now.";
/**
 * What the task reads when its request ended while the box was filling it, or was lost with no word of how far it had got: the person did answer, and
 * the box may have typed, so it is told neither. It looks first.
 */
export const REQUEST_LOST =
  "The sign-in on their device was cut off while it was going in, so it may or may not have been typed. Observe the page to see where it stands before asking their device again.";
export const NOT_FILLED_UNSEEN = "Their device's sign-in couldn't be filled in, so nothing was typed. Observe the page to see it as it is now.";
/** How often the look for an emailed code asks the person's mail at most (the client protocol, rule 739; provisional). */
export const MAIL_POLL_MS = 5_000;
/**
 * How long one look for an emailed code or link goes on before it tells the person and the task that none came (rule 739): mail from a site can be minutes in flight, so
 * the look goes on for 6 minutes, asking the inboxes less often as it goes (`pollFor`), and ends with the words that say how long it looked.
 */
export const MAIL_LOOK_MS = 360_000;
/** How long a code taken for a task stays held for it, and how much of the look the usual cap of a task's automatic part allows. */
export const MAIL_HELD_MS = 180_000;
/**
 * How long a look your Sylo starts by itself waits after a device's `signin_clear` before it reads the mail, so another device whose never-fill list is newer can
 * still decline (rule 739).
 */
export const AUTO_GRACE_MS = 3_000;
/**
 * How long after the one email that could be the sign-in link arrived (and at least one more read of the inbox after it was seen) the look waits before it opens the link:
 * a second email from the site that lands in that time makes the pair ambiguous, and nothing is opened (connectors spec, rule 37).
 */
export const LINK_SETTLE_MS = 10_000;
/** What a task reads when more than one email could be the sign-in link, or none could be told to be it, so none was opened (rule 739). */
export const ambiguousLinkLine = (site: string): string =>
  `More than one email from ${site} could be the sign-in link, or none plainly was, so none was opened. Tell them, and that they can take over the browser to sign in.`;
/** What a task reads when no code came in the look's 6 minutes (the commands spec, rule 106). */
export const noCodeLine = (site: string, minutes = MAIL_LOOK_MS / 60_000): string =>
  `No code came from ${site} in ${minutes} minutes. Tell them, and that they can type it on the sign-in card.`;
/** What it reads when the person's mail could not be read at all. */
export const MAIL_UNREADABLE = "Their mail couldn't be read for the code. Tell them, and that they can type it on the sign-in card.";
/** What a task reads when no sign-in link came in the look's 6 minutes, and when the mail could not be read for it (the card has no field for a link). */
export const noLinkLine = (site: string, minutes = MAIL_LOOK_MS / 60_000): string =>
  `No link came from ${site} in ${minutes} minutes. Tell them, and that they can take over the browser to sign in.`;
export const MAIL_UNREADABLE_LINK = "Their mail couldn't be read for the link. Tell them, and that they can take over the browser to sign in.";
/** What a task reads once the box opened the link their mail held: what was done and no more, never the link. */
export const openedLine = (site: string): string => `Opened the sign-in link ${site} emailed them.`;
/** What it reads when the box would not open it: nothing loaded. */
export const NOT_OPENED =
  "The sign-in link from their mail couldn't be opened, so the page is as it was. Tell them, and that they can take over the browser to sign in.";
/** What the task reads when the look found nothing (`none`) or couldn't read the mail (`unreadable`): for a link's request and a code's. */
function noneLine(link: boolean, outcome: "none" | "unreadable", site: string): string {
  if (outcome === "unreadable") {
    return link ? MAIL_UNREADABLE_LINK : MAIL_UNREADABLE;
  }
  return link ? noLinkLine(site) : noCodeLine(site);
}
/** Said after a fill when the person's level lets a sign-in go without asking: the model tells them what it did (the commands spec, rule 72). */
const SIGNED_IN_BY_ITSELF = "Their level lets it sign in without asking, so once you see you're signed in, tell them in your reply.";
/** How long a seal your Sylo makes of a code from mail lets the filler use it, at most (the crypto objects spec, rule 185). */
const MAIL_SEAL_MS = 10 * 60_000;
/** How long the page is given to settle after a fill, before the task is shown it: a sign-in page goes on to its next page a moment after the entry. */
export const SETTLE_MS = 1_500;
/** The most requests kept once they ended, so a late answer to one is told how it ended rather than refused. */
const KEPT_ENDED = 64;
const REQUEST_ID_BYTES = 16;
/** How a request that ended with no answer reads to the attempt that owns it. */
const endedKind = (request: { readonly state: string }, text: string): "expired" | "lost" | "closed" => {
  if (request.state === "expired") {
    return "expired";
  }
  return text === REQUEST_LOST ? "lost" : "closed";
};

/**
 * What came of a request, as the sign-in attempt that owns the task's sign-in is told it (`signin-flow.ts`): the attempt, not the task, reads the box's answer, and goes
 * on from it. Nothing here holds a value, a login, an address or a page's words.
 */
export type RequestResult =
  | { readonly kind: "typed" }
  /** The box typed nothing: its code (`changed` and `not_found` are a page that moved under the fill). */
  | { readonly kind: "not_typed"; readonly code: string; readonly at?: string }
  | { readonly kind: "opened" }
  | { readonly kind: "link_failed" }
  /** The look in the person's mail came to nothing (`none`, `unreadable`) or could not tell which email held the link (`ambiguous`); the request stays open. */
  | { readonly kind: "mail"; readonly outcome: "none" | "unreadable" | "ambiguous" }
  /** Where the level alone decides the sign-in: the look by itself was not begun because a count is used up (`SignIns.#tryLookByItself`); nothing else will answer the request. */
  | { readonly kind: "capped" }
  /** Where the level alone decides the sign-in: the look in the mail is over or will not be, and the device holds no seed for the code (`SignIns.#mailOver`); nothing will answer the request. */
  | { readonly kind: "unlooked" }
  | { readonly kind: "declined" | "expired" | "lost" | "closed" };

/**
 * The sign-in attempt of a task, as the requests tell it (`SignInFlows`): while it owns a task's sign-in, a request's end goes to it and not to the task, and a device's
 * word on a request is told to it as the device said it.
 */
export interface SignInFlowHooks {
  /** Whether an attempt owns the task's sign-in now. */
  owns(runId: string): boolean;
  /** How a request of the task ended, or what its look in the mail came to. */
  result(runId: string, requestId: string, result: RequestResult): void;
  /** A full device's word on an open request, or its answer taken (`answering`). */
  holder(runId: string, requestId: string, word: SigninHold): void;
  /**
   * The person took the browser over, answered in words, or the task ended: the attempt ends and tells no one. `words`: their own words answered the task while the attempt
   * was filling a saved login, which they may have just called wrong (S3).
   */
  cancel(runId: string, why?: "words"): void;
}

/** What the sign-ins need of your Sylo: the box, the task, the person's devices, and a clock. */
export interface SignInsParts {
  /** One of your Sylo's own calls to the box; `lost` when it couldn't be reached. */
  /** The box minor the task's box speaks (its connection's), when known: the identifier step is asked of a box of minor 37 or more. */
  boxMinor?(runId: string): number | undefined;
  own(
    op: "fill_offer" | "fill" | "fill_end" | "open_signin_link",
    args: { readonly [name: string]: HostArg },
    run: string,
    where?: Where,
  ): Promise<BrowserAnswer>;
  /** The page as it is now, which the task keeps as its latest look; undefined when the box couldn't say. */
  pageNow(runId: string): Promise<string | undefined>;
  /** The task reads `text` as the answer to its question, and resumes; false once it ended. */
  outcome(runId: string, text: string): Promise<boolean>;
  /** Sends a request as it is to every full device's connection of minor 45 or more, with `mine` on the one whose answer was taken. */
  broadcast(frame: SigninFrame, mine: WebSocket | undefined): void;
  /** Sends a request as it is to one connection. */
  send(socket: WebSocket, frame: SigninFrame): void;
  /** Refuses a frame on one connection with `invalid_frame` (rule 595). */
  refuse(socket: WebSocket): void;
  readonly log: Log;
  failed(error: unknown): void;
  /**
   * A sign-in is about to be filled into the page of a task: the views of a browser under a grant that can show it are closed first, the cloud box's
   * (which stream the whole display) and the task's own in the person's own Chrome (rule 729). False when that could not be confirmed; the fill is
   * then not sent.
   */
  closeViews?(runId: string): Promise<boolean>;
  /** A request for the task ended without the task leaving its hand-over (declined, expired): what the task's update says of the Vault may have changed. */
  over?(runId: string): void;
  /**
   * The person's "Not now" on a request ends the task's wait: the task stops (rule 342), here, so one frame from the device is the whole decision
   * and a second device never sees the task asking for a hand-over in between. Without it, the client stops the task.
   */
  stop?(runId: string): void;
  /** Where the audit trail's events go (client protocol, rule 654); none when absent. */
  readonly audit?: AuditSink;
  /** The person's mail and the crypto core, for "Fill the emailed code"; absent where your Sylo can't look in mail. */
  readonly mail?: MailLookParts;
  /** The pod's answer from the copies of "On its own" logins (`box/pod-fill.ts`, rule 1093): lab only, absent in every other mode. */
  readonly pod?: PodFill;
  /**
   * Counts one more sign-in your Sylo starts by itself for the task `runId` in the durable counts: 3 for the task, 8 in a UTC hour and the day's 100, shared with the
   * actions that go without a card (rule 739). `ok` when counted, else the count that is used up.
   */
  spend?(runId: string): Promise<AutoSpend>;
  /** The task ended: the count `spend` kept for it is dropped. */
  spent?(runId: string): void;
  /** Whether every full device that has had its sync is a build below `minor` (and some is connected): what needs `minor` can't be shown or answered (rule 739). */
  onlyOlder?(minor: number): boolean;
  /** The sign-in attempt that owns a task's sign-in (`signin-flow.ts`); absent where requests are told to their tasks as they always were. */
  readonly flow?: SignInFlowHooks;
  /** Keeps the open requests across a restart or an eviction (`signin-keeper.ts`); absent where nothing is kept. */
  readonly keep?: {
    save(requests: readonly KeptRequest[], now: number): void;
    load(): readonly KeptRequest[];
    /** Whether a code-shaped message is judged a code at `now` (a window in which one is awaited, or an id judged before), noting it in the same step. */
    judge?(id: string, now: number, awaitedUntil?: number): boolean;
    /** The same while this Sylo is held back from a computer, where no window can be read: judged a code by shape alone, its id noted where the move back keeps it. */
    judgeHeld?(id: string, now: number): true;
  };
  /** Asks the object's alarm for `at`, so a request ends on time in an object that was evicted and woke for it. */
  wakeAt?(at: number): void;
  /** The clock, random bytes and timers, which a test may give; the runtime's when absent. */
  now?(): number;
  random?(bytes: number): Uint8Array;
  later?(ms: number, run: () => void): () => void;
  /** Waits `ms` and no more, for the page to settle after a fill; a test gives none to wait for. */
  settle?(ms: number): Promise<void>;
}

/** What counting a sign-in your Sylo starts by itself came to: counted, or the count that was used up (the task's, the hour's or the day's). */
export type AutoSpend = "ok" | "task" | "hour" | "day";

/** What the look for an emailed code needs (the client protocol, rule 739; the connectors spec, rules 34 to 36). */
export interface MailLookParts {
  /** Whether the person has an account serving `mail` connected (rule 736). */
  connected(): boolean;
  /**
   * The inbox's messages received from `after` on (milliseconds since the Unix epoch) that aren't in `read`, each read in full and added to
   * it. Throws when the person's mail can't be read: no account, no sub-intent, the provider's refusal. Every connected inbox and spam is read, whatever address the page
   * said, and a message whose read failed is read again by the next ask.
   */
  inbox(after: number, read: Set<string>, signal: AbortSignal): Promise<LookedMessage[]>;
  /**
   * A host's login site, by the crypto core's rule (the crypto objects spec, rule 181, `SyloKeys.loginSite`): its registrable domain, or under a host the core
   * lists as shared by unrelated customers the customer's own host; undefined for none. The site an emailed code or link may come from, and what makes a frame
   * and its page one site.
   */
  loginSite(host: string): string | undefined;
  /** The code sealed by the crypto core for one fill (the crypto objects spec, rule 185), in base64url; undefined when it refuses. */
  seal(input: MailSealInput): string | undefined;
  /**
   * A paired Chrome's signed fill key checked against its hands grant with the core's `verify_host_fill_key` on the account's chain (the crypto
   * objects spec, rule 206): the plain fill key to seal to, in base64url; undefined when the check fails, whatever the reason.
   */
  verifySigned?(input: { readonly signed: string; readonly grant: string; readonly run: string }): Promise<string | undefined>;
  /**
   * Which numbered link of a message signs the person in, by the background model (the connectors spec, rule 37): it reads the site, the message as redacted and the
   * words beside each link, never an address or a token. `none` when the message is not the sign-in email; undefined when it could not be judged, or there is no
   * model, and nothing is then taken.
   */
  /** `runId` is the task the sign-in is for: what the model costs is booked on its row. */
  judgeLink?(input: LinkJudgement, signal: AbortSignal, runId?: string): Promise<number | "none" | undefined>;
  /** Sends `signin_mail` to every full device's connection of minor 64 or more, or to one connection. */
  broadcast(frame: SigninMailServerFrame): void;
  send(socket: WebSocket, frame: SigninMailServerFrame): void;
  /** Keeps the object at a look that goes on after the frame that started it. */
  keepAlive(work: Promise<unknown>): void;
}

/** What a look for an emailed code came to: the code's seal, or why none. */
type Looked =
  | { readonly outcome: "found"; readonly sealed: string }
  | { readonly outcome: "linked"; readonly link: string; readonly received: number }
  | { readonly outcome: "ambiguous" }
  | { readonly outcome: "none"; readonly why: "no_mail" | "no_code"; readonly counts?: LinkCounts; readonly filters?: LinkFilterCounts }
  | { readonly outcome: "unreadable" | "unsealed" };

/** What a code from mail is sealed for: the request's fill key and fill, in base64url, its run and origins, the seal's expiry, and the code. */
export interface MailSealInput {
  readonly key: string;
  readonly run: string;
  readonly fill: string;
  readonly origin: string;
  readonly top: string;
  readonly exp: number;
  readonly now: number;
  readonly code: string;
}

/**
 * What a request for a link emailed to the person is for (rule 739): the task's page, with no box offer behind it, no fill and no key, since nothing is typed
 * or sealed; the box opens the link in the task's tab.
 */
export interface LinkOffer {
  readonly link: true;
  readonly origin: string;
  readonly top: string;
  readonly field: "code";
  readonly username: false;
  /** The browser the request is for, the cloud's or the person's Chrome: the link opens there and nowhere else, and a switch that holds the cloud's browser back holds it (rule 739). */
  readonly where: Where;
}

/** What a request offers: the box's fill offer, or a link. */
export type SignInOffer = BoxFillOffer | LinkOffer;

const isLink = (offer: SignInOffer): offer is LinkOffer => "link" in offer;

/** How a look in the mail ended with nothing: for the words of the stop (`stopWords`). */
export interface MailWindow {
  readonly minutes: number;
  readonly link: boolean;
  /** Whether mail from the site came, but none held a code or a link that could be taken. */
  readonly came: boolean;
}

/**
 * How long the look waits before it asks the inboxes again, `elapsed` ms into it: 5 seconds for the first 30 (a code is usually quick), then 10 until 90 seconds, then 15,
 * for the look.
 */
export function pollFor(elapsed: number): number {
  if (elapsed < 30_000) {
    return MAIL_POLL_MS;
  }
  return elapsed < 90_000 ? 2 * MAIL_POLL_MS : 3 * MAIL_POLL_MS;
}

/** What a look for a link ended with, as whole numbers only: the messages that could hold the link, those the model said are not it, and the links the one message held. */
interface LinkCounts {
  readonly seen: number;
  readonly refused: number;
  readonly links: number;
}

const countsOf = (state: LinkLook): LinkCounts => ({
  seen: state.seen.size,
  refused: state.refused.size,
  links: Math.max(0, ...[...state.seen.values()].map((message) => message.candidates.length)),
});

/** What one look for a link has so far: the messages that could hold it, those the model said are not it, and the link it took, with the time it may be opened. */
interface LinkLook {
  readonly seen: Map<string, LinkMessage>;
  readonly refused: Set<string>;
  chosen: { readonly link: string; readonly received: number; readonly settle: number } | undefined;
  why: "no_mail" | "no_code";
  /** What the checks did to the links of every message from the site this look read, summed (`mail_links` in the record). */
  filters: LinkFilterCounts;
  /** A code request's look for a link: it takes the one message with the one link, and anything else (two messages, two links) takes nothing and the look goes on for a code. */
  readonly single?: boolean;
}

interface Request {
  readonly requestId: string;
  readonly runId: string;
  readonly offer: SignInOffer;
  readonly expires: number;
  /** When the task last acted on the page before the offer, by the server's clock: the submit an emailed code comes after (rule 739). */
  readonly submit: number | undefined;
  /** Whether the request offers the emailed code (rule 736). */
  readonly mail: boolean;
  /**
   * Mail received at or before this is not read for it: the mail the task's last code or link came from and what came before (a code or a link is never used twice);
   * kept with the request.
   */
  readonly after?: number | undefined;
  /** Whether your Sylo started the look itself, with no tap (rule 739): the level let it. */
  auto?: boolean;
  /** Whether the pod filled it from a login the person set "On its own" (rule 1093). Memory only. */
  pod?: boolean;
  /** Whether the pod made a login for it, a sign-up's new password (rule 1164): the task is told so and never what was made. Memory only. */
  made?: boolean;
  /** The account the task named for a sign-up (`sylo browser fill --account`), the username the made login holds. Memory only, never logged. */
  account?: string;
  /** The pod's try at it (`SignIns.podTry`): true once the pod took the answer and began the fill, false when it did not answer. Memory only. */
  podTry?: Promise<boolean>;
  /** Whether the attempt typed the person's own email itself, at the level that signs in by itself: the look in the mail then begins at the request's opening, with no device's word. Memory only. */
  ownTyped?: boolean;
  /** Whether the look by itself was begun for this request already, whatever it found: a device's word again, after a blip or a restart, begins no other (kept with the request). */
  autoTried?: boolean;
  /**
   * Whether the sign-in attempt it belongs to is approved: a full device answered an earlier request of the attempt, which is that device's judgment that the site is not a
   * never-fill one. The look in the mail then needs no `signin_clear`.
   */
  approved?: boolean;
  /** Stops the look for its emailed code while one runs. */
  look?: AbortController | undefined;
  /** What a full device last said of it (capability `signin_hold`): content-free, never kept past this instance. `answering` is not taken back by a `needs_you`. */
  hold?: SigninHold;
  /**
   * A device asked the person for it (`needs_you` with `level`): it is theirs to answer until it ends, whatever another device says after, so the pod fills nothing in its place
   * and no look in the mail that found nothing ends it. Kept with the request.
   */
  asked?: boolean;
  /** Your Sylo's own way to answer it, the look in the mail, has been tried or will not be: a device's word that it has no seed is then the person's to hear. Kept with the request. */
  mailOver?: boolean;
  /** A look by itself that a restart cut short was begun again, once (`SignIns.#afterRestart`): the next restart ends the request's look instead. Kept with the request. */
  lookResumed?: boolean;
  state: SigninState;
  /** The box's code, once it ended `failed`. */
  code?: string;
  /** With `code`: the box's step the fill stopped at, one of its fixed words (`fillStepWord`); never a value, a field's words or an address. */
  at?: string;
  /** The connection whose answer was taken. */
  mine?: WebSocket;
  /** Stops the clock that ends it `expired`. */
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

/**
 * What came of asking the box for a field's offer: the request that opened; the box's `wrong_kind`, a field it fills nothing into; its
 * `stale_ref` or `changed`, the node no longer the one the task saw; or none opened, on a
 * page that isn't `https` or with no offer.
 */
export type Offered = { readonly requestId: string } | "wrong_kind" | "page_changed" | "none";

/** What the log keeps of where a fill stopped: that a value went in, else the box's step when it is one of its fixed words (`fillStepWord`), else nothing. */
function stoppedAt(filled: BrowserAnswer, afterInsert: boolean): Readonly<Record<string, unknown>> {
  if (afterInsert) {
    return { after_insert: true };
  }
  const step = fillStepWord(filled.outcome === "refused" || filled.outcome === "failed" ? filled.detail : undefined);
  return step === undefined ? {} : { at: step };
}

/** Keeps the box's step of a fill that typed nothing, for the attempt's one line in the task's record. */
function keepStep(request: Request, typed: boolean, where: Readonly<Record<string, unknown>>): void {
  if (!typed && typeof where.at === "string") {
    request.at = where.at;
  }
}

/** The line the task reads of a fill: typed; the page changed under it, so it asks again; or nothing typed. */
function fillLines(typed: boolean, code: string | undefined): readonly [string, string] {
  if (typed) {
    return [
      FILLED.replace(" The page as it is now:", ` ${SIGNED_IN_BY_ITSELF} The page as it is now:`),
      FILLED_UNSEEN.replace(" Observe the page", ` ${SIGNED_IN_BY_ITSELF} Observe the page`),
    ];
  }
  return code === "changed" || code === "not_found" ? [PAGE_MOVED, PAGE_MOVED_UNSEEN] : [NOT_FILLED, NOT_FILLED_UNSEEN];
}

/** The line the task reads once the box opened a link, or would not: with the page after it, and the sentence that they are told. */
function linkLines(opened: boolean, site: string): readonly [string, string] {
  if (!opened) {
    return [`${NOT_OPENED} The page as it is now:`, `${NOT_OPENED} Observe the page to see it as it is now.`];
  }
  return [
    `${openedLine(site)} ${SIGNED_IN_BY_ITSELF} The page as it is now:`,
    `${openedLine(site)} ${SIGNED_IN_BY_ITSELF} Observe the page to see it as it is now.`,
  ];
}

/** What the task reads of a fill the pod made from a login the person set "On its own", while every device was away (rule 1093): the site, never the username. */
function podLines(site: string): readonly [string, string] {
  const said = `Their devices were away, so Sylo typed in their saved login for ${site}; the site hasn't been seen to accept it yet. Once you see you're signed in, tell them which site and that it used their saved login.`;
  return [`${said} The page as it is now:`, `${said} Observe the page to see it as it is now.`];
}

/** What the task reads of a fill whose login the pod made for a sign-up (rule 1164): the site, never the password, the item or the username. Fixed words. */
function madeLines(site: string): readonly [string, string] {
  const said = `Made a new login for ${site} and kept it. Fill the other password field the same way if there is one. Never say, guess or ask for the password; it is in their Vault.`;
  return [`${said} The page as it is now:`, `${said} Observe the page to see it as it is now.`];
}

/** What a kept request brings back besides its offer: whether its look by itself was begun, ended and begun again after a restart, and whether a device asked the person for it. */
function keptState(kept: KeptRequest): Pick<Request, "autoTried" | "mailOver" | "lookResumed" | "asked"> {
  return {
    ...(kept.asked === true ? { asked: true } : {}),
    ...(kept.autoTried === true ? { autoTried: true } : {}),
    ...(kept.mailOver === true ? { mailOver: true } : {}),
    ...(kept.lookResumed === true ? { lookResumed: true } : {}),
  };
}

/** The box's codes for a node that is no longer the one a call named (the browser-box spec, rule 37). */
const nodeChanged = (code: string): boolean => code === "stale_ref" || code === "changed";

/** A request's states once an answer was taken: what `mine` may stand with (rule 595). */
const answered = (state: SigninState): boolean => state === "filling" || state === "filled" || state === "failed";

/** How long a request that offers the mail may be open with no look begun before the record says so. */
const LOOK_WATCH_MS = 60_000;
/** What begins a look in the mail, in the record's fixed words. */
type LookBy = "tap" | "device_clear" | "approved" | "own_email" | "resumed";
/** What began the look by itself of `request`: an earlier answer of the attempt (a device approved it) or the device's own clear. */
const lookBy = (request: Request, by?: LookBy): LookBy => by ?? (request.approved === true ? "approved" : "device_clear");

export class SignIns {
  readonly #parts: SignInsParts;
  readonly #time: Required<Pick<SignInsParts, "now" | "random" | "later">>;
  /** Every request this instance opened, the newest last, those that ended among them until there are too many. */
  readonly #requests = new Map<string, Request>();
  /** The tasks the box made a fill key for, which a task's end asks it to drop (the browser-box spec, rule 82). */
  readonly #offered = new Set<string>();
  /** The tasks a device's sign-in was answered into, whether or not it came out: kept apart from `#requests`, which drops ended ones past `KEPT_ENDED`. */
  readonly #filled = new Set<string>();
  /** When each task last sent an acting call (a click, a press, a type, a select or a fill) that the box didn't refuse. */
  readonly #acted = new Map<string, { readonly at: number; readonly host: string | undefined }>();
  /** The request whose emailed code is being looked for: one look at a time for the person. */
  #looking: Request | undefined;
  /** For each task, when the mail its last sign-in link was opened from arrived, and one past it: a later look takes nothing that came by then, so a link is never opened twice. */
  readonly #linked = new Map<string, number>();
  /** For each task, how its last look in the mail ended with nothing: how long it looked, for a link or a code, and whether mail from the site came at all. Never an address or a word of a message. */
  readonly #looked = new Map<string, MailWindow>();
  /**
   * A code the person's mail gave a task, kept in memory alone until it is typed or 3 minutes pass: a fill that finds the page moved under it is made again on the page as it
   * is, into the new request's field, without a second look in the mail (the code's mail is spent for the task). Never stored, logged, framed or told to a task.
   * Keyed by the task and the login site of the page the code was mailed for (`heldKey`, crypto objects rule 181): it is never sealed to a request of another login
   * site, another customer's host on a shared host included, and it goes with the attempt that held it (`dropHeld`).
   */
  readonly #held = new Map<string, { readonly code: string; readonly until: number }>();

  constructor(parts: SignInsParts) {
    this.#parts = parts;
    this.#time = { now: parts.now ?? RUNTIME.now, random: parts.random ?? RUNTIME.random, later: parts.later ?? RUNTIME.later };
  }

  /**
   * A browser task's call was refused for a field only the person fills (rule 591): on a page of a site your Sylo fills, the box is asked
   * for an offer of the field that call named, or of the focus, and on the offer's frame and page of such a site a sign-in request opens,
   * ending the task's open one. Whether one opened.
   */
  async offer(runId: string, refused: BrowserCall, page: string | undefined): Promise<boolean> {
    return typeof (await this.#open(runId, fieldOf(refused), page)) === "object";
  }

  /**
   * `sylo browser fill` (the commands spec, rule 106): the same offer and request as after a refusal, for `field` as the task last saw it,
   * with no call refused first. What came of it, the box's reason when it made no offer for that field.
   */
  ask(runId: string, field: FillField, page: string | undefined, step?: "identifier", texted = false, ownTyped = false): Promise<Offered> {
    return this.#open(
      runId,
      { ref: field.ref, role: field.role, ...(field.name === undefined ? {} : { name: field.name }) },
      page,
      step,
      texted,
      ownTyped,
      field.account,
    );
  }

  /** Whether the task's box takes `step: "identifier"` on a fill offer (box minor 37 or more); false when the minor is not known. */
  asksIdentifierStep(runId: string): boolean {
    return (this.#parts.boxMinor?.(runId) ?? 0) >= IDENTIFIER_STEP_MINOR;
  }

  /**
   * `sylo browser fill` with no `--ref` (the commands spec, rule 106), on a page that says a sign-in link was emailed: a request for the link on the person's
   * devices, in the same lifecycle as a code's, for the task's page as the last look showed it. None opens (the task is handed over) for a page that isn't
   * https, no mail to look in, or no acting call of the task in the last 10 minutes to date the mail from.
   */
  async askLink(runId: string, page: string | undefined, where: Where): Promise<Offered | "update_needed"> {
    const origin = httpsOriginOf(page);
    const at = this.#time.now();
    const submit = this.#acted.get(runId)?.at;
    if (
      page === undefined ||
      origin === undefined ||
      !isHttps(page) ||
      submit === undefined ||
      at - submit > MAIL_CODE_AFTER_MS ||
      this.#parts.mail?.connected() !== true
    ) {
      this.#sign(runId, { step: "not_offered", why: "link" });
      return "none";
    }
    // A request is shown, or not asked: where the only device of theirs connected is a build below the one that adds it, no request opens for it to wait on unseen and
    // expire, and the task is told to have the person update or open Sylo on a newer device (rule 739, as rule 1001 does for a second payment).
    if (this.#parts.onlyOlder?.(SIGNIN_LINK_MINOR) === true) {
      this.#sign(runId, { step: "update_needed" });
      return "update_needed";
    }
    for (const open of this.#of(runId, "open")) {
      this.#end(open, "ended");
    }
    const requestId = encodeBase64url(this.#time.random(REQUEST_ID_BYTES));
    const offer: LinkOffer = { link: true, origin, top: origin, field: "code", username: false, where };
    const request: Request = {
      requestId,
      runId,
      offer,
      expires: at + SIGNIN_MAX_MS,
      submit,
      mail: true,
      after: this.#linked.get(runId),
      state: "open",
    };
    this.#arm(request);
    this.#keep(request);
    this.#tell(request, undefined);
    this.#sign(request.runId, { step: "opened", field: "link" });
    this.#watchLook(request);
    return { requestId };
  }

  /**
   * What the sign-in attempt of a task needs to know of a request it opened: the field the box offered it for, whether it fills a username as well, whether it was
   * answered or ended, and whether a look in the mail is open for it. None for a request this Sylo does not hold.
   */
  describe(requestId: string):
    | {
        readonly field: SignInOffer["field"];
        readonly username: boolean;
        /** Whether the request is for a sign-in step that asks for the account's email or username alone (the device is asked for the username, never a password). */
        readonly identifier: boolean;
        readonly link: boolean;
        /** Whether the request offers the emailed code or link, which the look in the person's mail may answer. */
        readonly mail: boolean;
        /** Whether the look in the mail is over, or will not be (the level, the site, a rival, another look or the counts said no): nothing in the mail will answer the request. */
        readonly mailOver: boolean;
        /** Whether a device asked the person for it (`signin_hold` `level`): their answer is waited for, whatever else comes to nothing. */
        readonly asked: boolean;
        readonly state: SigninState;
        readonly origin: string;
        /** The origin of the page the request's field is on (its top), beside the field's frame's `origin`. */
        readonly top: string;
        /**
         * The login site the request is for, by the crypto core's rule (crypto objects rule 181, `SyloKeys.loginSite`), when its frame and its page are of one
         * login site; undefined when they differ or cannot be told (no mail part to ask the core through, or the core can't say).
         */
        readonly site: string | undefined;
      }
    | undefined {
    const request = this.#requests.get(requestId);
    return request === undefined
      ? undefined
      : {
          field: request.offer.field,
          username: request.offer.username,
          identifier: !isLink(request.offer) && request.offer.identifier === true,
          link: isLink(request.offer),
          mail: request.mail,
          mailOver: request.mailOver === true,
          asked: request.asked === true,
          state: request.state,
          origin: request.offer.origin,
          top: request.offer.top,
          site: oneLoginSite(request.offer, this.#parts.mail),
        };
  }

  /**
   * The sign-in attempt a request belongs to is approved (a full device answered an earlier request of it): at a request that offers the emailed code or link, the look in the
   * person's mail starts by itself, at any level, within the counts and the checks that every look by itself keeps. Nothing for a request that is not open or has no mail.
   * `site` is the login site of the request the device answered (crypto objects rule 181): a request of another login site is never approved by it, another customer's
   * host under a host the core lists as shared by unrelated customers included.
   */
  approve(requestId: string, site: string): void {
    const request = this.#requests.get(requestId);
    if (request === undefined || request.state !== "open") {
      return;
    }
    const own = oneLoginSite(request.offer, this.#parts.mail);
    // (the approval is for the attempt's own login site: a request of another is judged by the device and the level as any first request is)
    if (own !== site) {
      // (one whose login site can't be told is not approved either, and no look by itself takes it (`#tryLookByItself`'s sites check): the attempt is told so at once,
      // and once: that check signs `auto_skipped` without marking `autoTried`, so a mail look already over is not tried, nor signed, again)
      if (own === undefined && request.mail && request.look === undefined && request.autoTried !== true && request.mailOver !== true) {
        void this.#lookByItself(request).catch((error: unknown) => this.#parts.failed(error));
      }
      return;
    }
    request.approved = true;
    if (request.mail && request.look === undefined && request.autoTried !== true) {
      void this.#lookByItself(request).catch((error: unknown) => this.#parts.failed(error));
    }
  }

  /**
   * A code the person's mail gave this task and the page did not take (it moved under the fill): sealed to the key of the new request and filled on the page as it is now,
   * with no second look in the mail. False when the task holds none for `site` (3 minutes at most), the request is not of that login site, or it is not an open code's.
   */
  async fillHeld(requestId: string, site: string): Promise<boolean> {
    const request = this.#requests.get(requestId);
    const look = this.#parts.mail;
    const key = request === undefined ? undefined : heldKey(request.runId, site);
    const held = key === undefined ? undefined : this.#held.get(key);
    if (
      request === undefined ||
      key === undefined ||
      look === undefined ||
      // The held code goes only to a page of the login site it was mailed for: on a host the core lists as shared by unrelated customers, another customer's page
      // has the same registrable domain and is still another site (crypto objects rule 181).
      oneLoginSite(request.offer, look) !== site ||
      held === undefined ||
      request.state !== "open" ||
      request.offer.field !== "code" ||
      isLink(request.offer)
    ) {
      return false;
    }
    if (held.until <= this.#time.now()) {
      this.#held.delete(key);
      return false;
    }
    const sealed = await this.#sealCode(look, request, held.code);
    if (sealed === undefined || request.state !== "open") {
      return false;
    }
    await this.#fill(request, undefined, sealed);
    return true;
  }

  /** The code held for the task's attempt is forgotten: the attempt ended, was declined, cancelled or moved to another site. */
  dropHeld(runId: string): void {
    for (const key of [...this.#held.keys()]) {
      if (key.startsWith(`${runId}\u0000`)) {
        this.#held.delete(key);
      }
    }
  }

  /** The task's open requests end (an attempt that ends takes its card with it); the box keeps its fill key until the task ends. */
  dropOpen(runId: string): void {
    for (const open of this.#of(runId, "open")) {
      this.#end(open, "ended");
    }
  }

  /** A task's acting call went to the box at `at` and wasn't refused: the submit a later code's emailed code comes after (rule 739). */
  acted(runId: string, at: number, host?: string): void {
    this.#acted.set(runId, { at, host });
  }

  // What a request that offers the emailed code keeps for its look: the mail the task's last code or link came from, which it never reads again.
  #mailOf(runId: string, mail: boolean): Pick<Request, "after"> {
    if (!mail) {
      return {};
    }
    const after = this.#linked.get(runId);
    return after === undefined ? {} : { after };
  }

  // `texted`: the page said the code went to the person's phone (`sylo browser signin --texted`), so a code's request offers no mail look, which could never find it.
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: the open's refusals and its hand-off to an attempt, in the order they apply
  async #open(
    runId: string,
    field: { readonly [name: string]: HostArg },
    page: string | undefined,
    step?: "identifier",
    texted = false,
    ownTyped = false,
    account?: string,
  ): Promise<Offered> {
    if (page !== undefined && !isHttps(page)) {
      this.#sign(runId, { step: "not_offered", why: "site" });
      return "none";
    }
    // The identifier step is asked for as such only of a box that knows it: a box below 37 would refuse the argument, and no request is asked without it (the flow
    // decides whether to ask for the field as the box would offer it).
    if (step !== undefined && !this.asksIdentifierStep(runId)) {
      this.#sign(runId, { step: "not_offered", why: "box_minor" });
      return "none";
    }
    const answer = await this.#parts.own("fill_offer", { run: runId, ...field, ...(step === undefined ? {} : { step }) }, runId);
    const offer = answer.outcome === "done" ? readBoxFillOffer(answer.text) : undefined;
    if (answer.outcome !== "lost" && answer.outcome !== "done") {
      this.#sign(runId, { step: "not_offered", why: answer.code });
      if (answer.code === "wrong_kind") {
        return "wrong_kind";
      }
      if (nodeChanged(answer.code)) {
        return "page_changed";
      }
    }
    if (offer === undefined) {
      return "none";
    }
    // THE one boundary of "a by-code attempt never gets a password place": asked for the identifier step, an offer that is not one opens no request.
    if (step === "identifier" && offer.identifier !== true) {
      this.#sign(runId, { step: "not_offered", why: "step" });
      return "none";
    }
    this.#offered.add(runId);
    const submit = this.#acted.get(runId)?.at;
    const mail = texted && offer.field === "code" ? false : this.#mailFor(offer.field === "code" ? submit : undefined);
    for (const open of this.#of(runId, "open")) {
      this.#end(open, "ended");
    }
    const at = this.#time.now();
    const requestId = encodeBase64url(this.#time.random(REQUEST_ID_BYTES));
    const request: Request = {
      requestId,
      runId,
      offer,
      expires: at + SIGNIN_MAX_MS,
      submit,
      mail,
      ...this.#mailOf(runId, mail),
      ...(ownTyped && mail ? { ownTyped } : {}),
      ...(account === undefined ? {} : { account }),
      state: "open",
    };
    this.#arm(request);
    this.#keep(request);
    this.#tell(request, undefined);
    this.#sign(request.runId, { step: "opened", field: offer.field, ...(offer.new === true ? { new: true } : {}) });
    this.#watchLook(request);
    request.podTry = this.#podAnswer(request).catch((error: unknown) => {
      this.#parts.failed(error);
      return false;
    });
    if (request.ownTyped === true) {
      void this.#lookByItself(request, "own_email").catch((error: unknown) => this.#parts.failed(error));
    }
    return { requestId: request.requestId };
  }

  // The pod's answer (rule 1093), lab only: for a request that opens for a password, the sealed fill the pod makes from the person's "On its own" login once no device answered, filled
  // as a device's seal is. The pod decides everything (`PodFill.answer`); a request it cannot answer stays open for a device. True once the pod took the answer and the fill began (the
  // fill's end is told to the task as a device's is), false when it did not answer.
  async #podAnswer(request: Request): Promise<boolean> {
    const pod = this.#parts.pod;
    if (pod === undefined || isLink(request.offer)) {
      return false;
    }
    const sealed = await pod.answer({
      runId: request.runId,
      offer: request.offer,
      expires: request.expires,
      ...(request.account === undefined ? {} : { account: request.account }),
      made: () => {
        request.made = true;
      },
      ended: (how) => {
        if (request.state === "open") {
          this.#end(request, how);
        }
      },
      // (a device that asks the person has answered for the request: another login of theirs is not filled while they are asked for one)
      open: () => request.state === "open" && request.asked !== true,
      vetoed: () => this.#vetoed(request),
    });
    // A device's veto (`never_fill` or `vault_unreadable`) is final, and so is its ask of the person (`level`): a seal the pod made before either arrived is not used.
    if (sealed === undefined || request.state !== "open" || request.asked === true || this.#vetoed(request)) {
      return false;
    }
    request.pod = true;
    this.#fill(request, undefined, sealed).catch((error: unknown) => this.#parts.failed(error));
    return true;
  }

  /**
   * Whether the pod answers a request (rule 1093), once it has tried: true when it took the answer (the attempt then waits for the fill as for a device's), false when it did not,
   * or for a request this Sylo does not hold. The attempt of a task asks it before it stops for want of a device, since the pod needs none (`SignInFlows.#withoutSpeaker`).
   */
  podTry(requestId: string): Promise<boolean> {
    return this.#requests.get(requestId)?.podTry ?? Promise.resolve(false);
  }

  // Whether a code's request offers the emailed code (rule 736): its submit was recent and a readable mailbox is held.
  #mailFor(submit: number | undefined): boolean {
    return submit !== undefined && this.#time.now() - submit <= MAIL_CODE_AFTER_MS && this.#parts.mail?.connected() === true;
  }

  /**
   * A full device's sealed answer (rules 594 and 595): the first for an open request is taken, every device told so, and the seal passed to
   * the box's `fill` unread; then the request ends `filled` or `failed`, and the task reads which, with the page as it is now. An answer for a
   * request that isn't open gets that request as it is, and one for a request this Sylo never held is refused.
   */
  async answer(socket: WebSocket, frame: SigninAnswerFrame): Promise<void> {
    const request = this.#taken(socket, frame);
    // A link has nothing to seal to: a seal for it is no answer a device can make (rule 739).
    if (request !== undefined && isLink(request.offer)) {
      this.#parts.refuse(socket);
    } else if (request !== undefined) {
      // A device's answer is its word that it signs in for this attempt: the attempt is approved from here on.
      this.#parts.flow?.holder(request.runId, request.requestId, { state: "answering" });
      await this.#fill(request, socket, frame.sealed);
    }
  }

  // An answer taken, a device's seal or the one your Sylo made from mail (rules 595 and 739): every device told, and the seal to the box.
  async #fill(request: Request, socket: WebSocket | undefined, sealed: string): Promise<void> {
    request.state = "filling";
    this.#persist();
    this.#filled.add(request.runId);
    if (socket !== undefined) {
      request.mine = socket;
    }
    request.stop?.();
    request.look?.abort();
    this.#tell(request, socket);
    this.acted(request.runId, this.#time.now(), this.#acted.get(request.runId)?.host);
    // Every browser's view that would show it is closed before the seal is sent: the box types it onto a display they would stream, and the extension
    // types it into a tab its views stream (rule 729).
    const closed = (await this.#parts.closeViews?.(request.runId)) !== false;
    if (request.state !== "filling") {
      return;
    }
    if (!closed) {
      this.#sign(request.runId, { step: "views_open" });
    }
    const { offer } = request;
    const filled = closed && !isLink(offer) ? await this.#parts.own("fill", { fill: offer.fill, sealed }, request.runId) : ({ outcome: "lost" } as const);
    const afterInsert = filledAfterInsert(filled);
    const typed = (filled.outcome === "done" && readBoxFilled(filled.text) !== undefined) || afterInsert;
    if (request.state !== "filling") {
      return;
    }
    request.state = typed ? "filled" : "failed";
    if (!typed) {
      request.code = filled.outcome === "done" || filled.outcome === "lost" ? "failed" : filled.code;
    }
    this.#tell(request, socket);
    // The box's step a fill stopped at, a fixed word of its own (the browser-box spec, rule 80): never a value, a field's words or an address.
    const where = stoppedAt(filled, afterInsert);
    keepStep(request, typed, where);
    this.#sign(request.runId, { step: request.state, ...(request.code === undefined ? {} : { code: request.code }), ...where });
    this.#used(request, typed);
    await this.#tellOutcome(request, typed);
  }

  // A link found in the person's mail (rule 739): every device told, views closed, and the box opens it in the task's tab. The link is in this call alone:
  // never in a log, an audit event, a frame, a result or a message, and the box answers with the page's origin only.
  async #openLink(request: Request, socket: WebSocket | undefined, link: string): Promise<void> {
    request.state = "filling";
    this.#persist();
    this.#filled.add(request.runId);
    if (socket !== undefined) {
      request.mine = socket;
    }
    request.stop?.();
    request.look?.abort();
    this.#tell(request, socket);
    this.acted(request.runId, this.#time.now(), this.#acted.get(request.runId)?.host);
    const closed = (await this.#parts.closeViews?.(request.runId)) !== false;
    if (request.state !== "filling") {
      return;
    }
    if (!closed) {
      this.#sign(request.runId, { step: "views_open" });
    }
    // Where the box is of minor 41 or later, the link, the tab and the landing are each read by the site of the host (rule 190): a shared host's own
    // address is a site and a tenant of it another. A box below it is asked as it always was.
    const apex = (this.#parts.boxMinor?.(request.runId) ?? 0) >= LINK_APEX_MINOR;
    const opened = closed
      ? await this.#parts.own(
          "open_signin_link",
          { run: request.runId, url: link, ...(apex ? { apex: true as const } : {}) },
          request.runId,
          isLink(request.offer) ? request.offer.where : undefined,
        )
      : ({ outcome: "lost" } as const);
    const done = opened.outcome === "done" && readBoxOpened(opened.text);
    if (request.state !== "filling") {
      return;
    }
    await this.#linkEnded(request, socket, opened, done);
  }

  // The box's answer to the opening of a link, told: every device hears how it ended, and the task is told in words that carry no link.
  async #linkEnded(request: Request, socket: WebSocket | undefined, opened: BrowserAnswer, done: boolean): Promise<void> {
    request.state = done ? "filled" : "failed";
    if (!done) {
      request.code = opened.outcome === "done" || opened.outcome === "lost" ? "failed" : opened.code;
    }
    this.#tell(request, socket);
    this.#sign(request.runId, { step: request.state, ...(request.code === undefined ? {} : { code: request.code }), ...linkWhere(opened) });
    this.#linkOpened(request, done);
    if (this.#owned(request, done ? { kind: "opened" } : { kind: "link_failed" })) {
      return;
    }
    if (done) {
      await this.#settle();
    }
    const page = await this.#parts.pageNow(request.runId);
    const [line, unseen] = linkLines(done, await this.#siteOf(request));
    await this.#parts.outcome(request.runId, page === undefined ? unseen : `${line}\n${page}`);
  }

  // The site a request is for, as the task is told it: the login site when the core works it out, else the page's host.
  async #siteOf(request: Request): Promise<string> {
    const look = this.#parts.mail;
    let site: string | undefined;
    try {
      site = look === undefined ? undefined : sitesOf(request.offer, look)[0];
    } catch {
      site = undefined;
    }
    return site ?? hostOfOrigin(request.offer.origin) ?? "the site";
  }

  // The task reads what came of the fill, with the page as it is now. A sign-in page goes on to its next page a moment after the entry: the
  // task is shown it once it has had that moment. At a level that lets a sign-in go without asking, the model is also told to say so, whether
  // a tap or the device's own answer made it (rule 106).
  async #tellOutcome(request: Request, typed: boolean): Promise<void> {
    if (typed) {
      this.dropHeld(request.runId);
    }
    if (
      this.#owned(
        request,
        typed ? { kind: "typed" } : { kind: "not_typed", code: request.code ?? "failed", ...(request.at === undefined ? {} : { at: request.at }) },
      )
    ) {
      return;
    }
    if (typed) {
      await this.#settle();
    }
    const page = await this.#parts.pageNow(request.runId);
    const [line, unseen] = await this.#linesOf(request, typed);
    await this.#parts.outcome(request.runId, page === undefined ? unseen : `${line}\n${page}`);
  }

  // The line the task reads of a fill: the login the pod made, the one it filled from a saved copy, or an ordinary device's fill (never the login's contents).
  async #linesOf(request: Request, typed: boolean): Promise<readonly [string, string]> {
    if (typed && request.made === true) {
      return madeLines(await this.#siteOf(request));
    }
    if (typed && request.pod === true) {
      return podLines(await this.#siteOf(request));
    }
    return fillLines(typed, request.code);
  }

  // Waits `SETTLE_MS`, so the page has gone on to what the entry made it before the task is shown it.
  #settle(): Promise<void> {
    return this.#parts.settle === undefined ? new Promise((resolve) => setTimeout(resolve, SETTLE_MS)) : this.#parts.settle(SETTLE_MS);
  }

  // The task that waits on a request that ended with no answer reads so and goes on (rule 105): never silent, so it never waits on a request that is gone.
  #resume(request: Request, text = REQUEST_CLOSED): void {
    if (this.#owned(request, { kind: endedKind(request, text) })) {
      return;
    }
    void this.#parts.outcome(request.runId, text).catch((error: unknown) => this.#parts.failed(error));
  }

  // The attempt that owns the task's sign-in is told how a request came out, and the task nothing: true when one owns it.
  #owned(request: Request, result: RequestResult): boolean {
    const flow = this.#parts.flow;
    if (flow === undefined || !flow.owns(request.runId)) {
      return false;
    }
    flow.result(request.runId, request.requestId, result);
    return true;
  }

  // Your Sylo used a saved login: one audit event of the host it signed in at and whether it did, never the login, its username or a password.
  #used(request: Request, typed: boolean): void {
    const base = { at: this.#time.now(), actor: "sylo", action: "vault.use", kind: "login", outcome: typed ? "done" : "failed" } as const;
    const host = hostOfOrigin(request.offer.origin);
    const withSite = auditEventSchema.safeParse(host === undefined ? base : { ...base, site: host });
    if (this.#parts.audit !== undefined) {
      emitSafely(this.#parts.audit, withSite.success ? withSite.data : base);
    }
  }

  // A sign-in link opened, or not: one audit event of the host and the outcome, and whose it was (your Sylo's when it looked by itself, else the person's tap), never the link,
  // the mail or the account (rules 654 and 739).
  #linkOpened(request: Request, opened: boolean): void {
    const base = {
      at: this.#time.now(),
      actor: request.auto === true ? "sylo" : "person",
      action: "vault.use",
      kind: "other",
      outcome: opened ? "done" : "failed",
    } as const;
    const host = hostOfOrigin(request.offer.origin);
    const withSite = auditEventSchema.safeParse(host === undefined ? base : { ...base, site: host });
    if (this.#parts.audit !== undefined) {
      emitSafely(this.#parts.audit, withSite.success ? withSite.data : base);
    }
  }

  /** The person closed the card without choosing (rule 594): the request ends `declined`, and the client stops the task (rules 342 and 596). */
  decline(socket: WebSocket, frame: SigninDeclineFrame): void {
    const request = this.#taken(socket, frame);
    if (request !== undefined) {
      // An attempt that owns the task's sign-in reads the decline itself and tells the task in words, so the task is not stopped under it.
      const owned = this.#parts.flow?.owns(request.runId) === true;
      this.#end(request, "declined", !owned && this.#parts.stop !== undefined, owned);
      this.#owned(request, { kind: "declined" });
    }
  }

  // Whether a request is the pod's alone (spec §2, "A new field never receives a saved password"): where the mode keeps pod copies, a request for a new password's field is
  // answered by the pod's made login only, so no device is shown it and none can seal a saved login into it. The one place that says so.
  #podOnly(request: Request): boolean {
    return !isLink(request.offer) && request.offer.new === true && this.#parts.pod?.on() === true;
  }

  // A request's frame to the devices, but never one that is the pod's alone.
  #tell(request: Request, except: WebSocket | undefined): void {
    if (!this.#podOnly(request)) {
      this.#parts.broadcast(frameOf(request, false), except);
    }
  }

  // The open request an answer or a decline names; for one that isn't open, its frame as it is goes to that connection alone.
  #taken(socket: WebSocket, frame: { readonly requestId: string }): Request | undefined {
    const request = this.#requests.get(frame.requestId);
    if (request === undefined || this.#podOnly(request)) {
      this.#parts.refuse(socket);
      return undefined;
    }
    if (request.state !== "open") {
      this.#parts.send(socket, frameOf(request, request.mine === socket));
      return undefined;
    }
    return request;
  }

  // The day a request is open at most: a timer while this instance lives, and the object's alarm for the instance that wakes for it.
  #arm(request: Request): void {
    request.stop = this.#time.later(Math.max(0, request.expires - this.#time.now()), () => this.#lapse(request));
    this.#parts.wakeAt?.(request.expires);
  }

  // The request reached its day with no answer: it ends `expired`, and its task reads that it closed, once.
  #lapse(request: Request): void {
    if (request.state === "open") {
      this.#end(request, "expired");
      this.#resume(request);
    }
  }

  /**
   * The object's alarm: every open request that reached its day ends `expired` and its task reads so. Called from the alarm and at start, so an
   * object that was evicted or restarted ends a request on time; the next time left is asked of the alarm.
   */
  alarm(): void {
    const now = this.#time.now();
    let next: number | undefined;
    for (const request of this.#requests.values()) {
      if (request.state !== "open") {
        continue;
      }
      if (request.expires <= now) {
        this.#lapse(request);
      } else {
        next = next === undefined ? request.expires : Math.min(next, request.expires);
      }
    }
    if (next !== undefined) {
      this.#parts.wakeAt?.(next);
    }
  }

  /**
   * At start, with keys held: the requests kept from the object that went are open again, each with the time it had, and the box's pending fill for
   * each is still there. Only a request whose task is still there comes back (`taskLives`: a live task the person has not stopped, waiting on the
   * request or on the person's answer to the ask that followed it): the task is what a request lives by, so one whose task ended or was stopped at this
   * start is ended without telling any task, and the box drops the run's fill key. A request this instance holds already is left.
   */
  #sign(runId: string | undefined, fields: SigninFields): void {
    logSignin(this.#parts.log, runId, fields);
  }

  // Lab's record (`step=look_none why=no_trigger`): a request that offers the mail and has been open a minute with no look begun says so, so a "Looking" that is not one cannot hide.
  #watchLook(request: Request): void {
    if (!request.mail) {
      return;
    }
    this.#time.later(LOOK_WATCH_MS, () => {
      if (request.state === "open" && request.look === undefined && request.mailOver !== true) {
        this.#sign(request.runId, { step: "look_none", why: "no_trigger", ms: LOOK_WATCH_MS });
      }
    });
  }

  restore(taskLives: (runId: string) => boolean): void {
    const now = this.#time.now();
    const back: Request[] = [];
    for (const kept of this.#parts.keep?.load() ?? []) {
      if (this.#requests.has(kept.requestId)) {
        continue;
      }
      if (!taskLives(kept.runId)) {
        this.#sign(kept.runId, { step: "not_restored" });
        this.#dropKey(kept.runId);
        continue;
      }
      const request: Request = {
        requestId: kept.requestId,
        runId: kept.runId,
        offer: kept.offer,
        expires: kept.expires,
        submit: kept.submit,
        mail: kept.mail,
        after: kept.after,
        ...keptState(kept),
        state: "open",
      };
      if (kept.after !== undefined) {
        this.#linked.set(kept.runId, Math.max(kept.after, this.#linked.get(kept.runId) ?? 0));
      }
      this.#offered.add(request.runId);
      this.#requests.set(request.requestId, request);
      if (request.expires <= now) {
        this.#lapse(request);
      } else {
        this.#arm(request);
        this.#sign(request.runId, { step: "restored" });
        back.push(request);
      }
    }
    this.#persist();
    this.#afterRestartSoon(back);
  }

  // The look in the mail was a promise of the instance that went, and nothing else ends it (`#afterRestart`). The attempt that owns the task's sign-in is restored after the
  // requests (sylo.ts), and a request is ended through it (`#owned`), so this waits one tick for both to be back.
  #afterRestartSoon(requests: readonly Request[]): void {
    // (a look that genuinely ended before the restart, `mailOver` kept, is left as it is: the request waits on whatever it waited on, as the card or the typed code)
    const looked = requests.filter((request) => request.mail && request.autoTried === true && request.mailOver !== true);
    if (looked.length === 0) {
      return;
    }
    this.#time.later(0, () => {
      for (const request of looked) {
        void this.#afterRestart(request).catch((error: unknown) => this.#parts.failed(error));
      }
    });
  }

  /**
   * A request whose look by itself was begun before a restart has no look now (the look is in memory) and no end coming. The look that was cut short is begun again, once and
   * with no second count (it reads the mail since the request's submit, so a code or link that came meanwhile is found). Otherwise the look is over and the attempt ends in the
   * plain stop, as for a code no device holds a seed for (`#unlooked`), unless a device asked the person for it: their answer still comes.
   */
  async #afterRestart(request: Request): Promise<void> {
    if (request.state !== "open" || !request.mail || request.autoTried !== true || request.mailOver === true || request.look !== undefined) {
      return;
    }
    if (request.lookResumed !== true && this.#resumeLook(request)) {
      return;
    }
    request.mailOver = true;
    this.#persist();
    this.#parts.over?.(request.runId);
    if (request.asked !== true) {
      this.#owned(request, { kind: "unlooked" });
    }
  }

  // The look that a restart cut short begins again, with the checks every look keeps (one at a time, not a rival's code); false when it cannot.
  #resumeLook(request: Request): boolean {
    const look = this.#parts.mail;
    if (look === undefined || this.#looking !== undefined || this.#shared(request, look)) {
      return false;
    }
    request.lookResumed = true;
    request.auto = true;
    this.#persist();
    this.#sign(request.runId, { step: "look_resumed" });
    this.#startLook(look, request, undefined, "resumed");
    return true;
  }

  // The box is told to drop the run's fill key, for a run this instance holds no request of.
  #dropKey(runId: string): void {
    if (this.#of(runId, "open").length === 0 && this.#of(runId, "filling").length === 0) {
      void this.#parts
        .own("fill_end", { run: runId }, runId)
        .then((answer) => this.#sign(runId, { step: "fill_end", outcome: answer.outcome }))
        .catch((error: unknown) => this.#parts.failed(error));
    }
  }

  // Everything that is open, written beside the tasks' waits; a request that ended is dropped.
  #persist(): void {
    const open = [...this.#requests.values()].filter((each) => each.state === "open");
    this.#parts.keep?.save(
      open.map((each) => ({
        requestId: each.requestId,
        runId: each.runId,
        offer: each.offer,
        expires: each.expires,
        submit: each.submit,
        mail: each.mail,
        ...(each.after === undefined ? {} : { after: each.after }),
        ...(each.autoTried === true ? { autoTried: true } : {}),
        ...(each.mailOver === true ? { mailOver: true } : {}),
        ...(each.lookResumed === true ? { lookResumed: true } : {}),
        ...(each.asked === true ? { asked: true } : {}),
      })),
      this.#time.now(),
    );
  }

  /**
   * "Fill the emailed code" (rule 739): for an open code's request that offers it, every device hears that your Sylo is looking, and it looks
   * in the person's mail until the code comes, the window ends or the request leaves `open`. A request that isn't open, has no `mail` or is
   * looked for already gets that request as it is, and the look's state while it runs; one this Sylo never held is refused.
   */
  mail(socket: WebSocket, frame: SigninMailFrame): void {
    const request = this.#requests.get(frame.requestId);
    if (request === undefined || this.#podOnly(request)) {
      this.#parts.refuse(socket);
      return;
    }
    const look = this.#parts.mail;
    if (look === undefined || request.state !== "open" || !request.mail || request.look !== undefined) {
      this.#parts.send(socket, frameOf(request, request.mine === socket));
      if (request.look !== undefined) {
        look?.send(socket, mailFrame(request, "looking"));
      }
      return;
    }
    // One look at a time: another request's ask while one runs finds none, and the person may ask again once it ends.
    if (this.#looking !== undefined) {
      look.send(socket, mailFrame(request, "none"));
      return;
    }
    // Two tasks on one site may each wait for an emailed code, and the mail cannot say whose is whose: the look is not made, so no task gets
    // the other's, and the person types the code, or asks again once the other request ends.
    if (this.#shared(request, look)) {
      this.#sign(request.runId, { step: "mail_ambiguous", why: "shared" });
      look.send(socket, mailFrame(request, "none"));
      return;
    }
    this.#startLook(look, request, socket, "tap");
  }

  // More than one email could be the sign-in link, or no model could say which: nothing is opened, and the person is told (the task, and every device by the `none`).
  #ambiguous(look: MailLookParts, request: Request, signal: AbortSignal, done: { readonly read: number; readonly ms: number }): void {
    this.#sign(request.runId, { step: "mail_ambiguous", why: "judge", ...done });
    if (!signal.aborted && this.#owned(request, { kind: "mail", outcome: "ambiguous" })) {
      return;
    }
    if (!signal.aborted) {
      const site = sitesOf(request.offer, look)[0] ?? hostOfOrigin(request.offer.origin) ?? "the site";
      void this.#parts.outcome(request.runId, ambiguousLinkLine(site)).catch((error: unknown) => this.#parts.failed(error));
    }
  }

  // The look begins: every device hears that your Sylo is looking, and it reads the mail until the code comes, its 3 minutes end or the request leaves `open`.
  #startLook(look: MailLookParts, request: Request, asker: WebSocket | undefined, by: LookBy): void {
    if (this.#vetoed(request)) {
      this.#mailOver(request);
      return;
    }
    this.#sign(request.runId, { step: "look_start", by });
    const controller = new AbortController();
    request.look = controller;
    this.#looking = request;
    look.broadcast(mailFrame(request, "looking"));
    const looked = this.#look(look, request, asker, controller.signal)
      .catch((error: unknown) => this.#parts.failed(error))
      .finally(() => {
        if (this.#looking === request) {
          this.#looking = undefined;
        }
        this.#mailOver(request);
      });
    look.keepAlive(looked);
  }

  /**
   * A full device says it judged the open request against the person's never-fill sites, from a vault it has read, and the site is not one (rule 739): the one word
   * that lets your Sylo look in the person's mail by itself, at a level that allows it. Silence, a device that could not read its list, or none connected is no
   * look. A request that isn't open, has no `mail` or is looked for already is left as it is; one this Sylo never held is refused.
   */
  clear(socket: WebSocket, frame: SigninClearFrame): void {
    const request = this.#requests.get(frame.requestId);
    if (request === undefined) {
      this.#parts.refuse(socket);
      return;
    }
    if (request.state === "open" && request.mail && request.look === undefined && request.autoTried !== true) {
      void this.#lookByItself(request).catch((error: unknown) => this.#parts.failed(error));
    }
  }

  /**
   * A full device says whether it is signing in by itself for the open request, or the person has to and why (capability `signin_hold`): one word, with no
   * site, login or username. It is kept on the request, logged as `box.signin step=holder why=<reason>`, and the task's update tells every screen. A device
   * that is `answering` is not taken back by another's `needs_you`, except for a veto; a request that is not open, or this Sylo never held, is let go.
   * A veto is a `needs_you` of `never_fill` or `vault_unreadable`: the word of a device that will not look in the mail for the site, as its decline once was. It is
   * never let go for another device's word (`answering` included), it ends the request's look in the mail before any read or fill, no look begins after it, and no
   * later word takes it back.
   * `level` puts the request to the person: another device's word that it cannot answer does not take that back (only a veto or the person's answer ends it), and it is noted under
   * an `answering` too, for the pod.
   */
  hold(frame: SigninHoldFrame): void {
    const request = this.#requests.get(frame.requestId);
    if (request === undefined || request.state !== "open" || this.#vetoed(request)) {
      return;
    }
    const veto = frame.state === "needs_you" && (frame.why === "never_fill" || frame.why === "vault_unreadable");
    if (frame.state === "needs_you" && !veto && this.#standsOver(request, frame.why === "level")) {
      return;
    }
    const said: SigninHold =
      frame.state === "answering" ? { state: "answering" } : { state: "needs_you", ...(frame.why === undefined ? {} : { why: frame.why }) };
    if (request.hold?.state === said.state && request.hold.why === said.why) {
      return;
    }
    request.hold = said;
    this.#sign(request.runId, said.state === "answering" ? { step: "holder", state: "answering" } : { step: "holder", why: said.why });
    if (veto) {
      request.look?.abort();
      // (kept now: a restart in the gap before the look's end must not lose the veto and look again)
      request.mailOver = true;
      this.#persist();
    }
    this.#parts.flow?.holder(request.runId, request.requestId, said);
    this.#parts.over?.(request.runId);
  }

  // Whether what a device said before stands over a `needs_you` that is no veto: one answers by itself, or asked the person (`asks`: this word does). The ask is kept at once, as a
  // restart must not forget that the person is being asked.
  #standsOver(request: Request, asks: boolean): boolean {
    if (asks && request.asked !== true) {
      request.asked = true;
      this.#persist();
    }
    return request.hold?.state === "answering" || (request.asked === true && !asks);
  }

  // Whether a device vetoed the request (see `hold`): kept on the request's hold, which no later word replaces.
  #vetoed(request: Request): boolean {
    return request.hold?.state === "needs_you" && (request.hold.why === "never_fill" || request.hold.why === "vault_unreadable");
  }

  /**
   * What the full devices said of the task's open request, for its update: `undefined` before any word. A device without a seed for a code does not decide
   * a request that offers the emailed code while your Sylo's own look in the mail is still to come or running: the look is another way to answer it. After a restart, before
   * a device speaks again, a request the person was asked for still says so.
   */
  holdOf(runId: string): SigninHold | undefined {
    const request = this.#of(runId, "open").at(-1);
    const said = request?.hold ?? (request?.asked === true ? ({ state: "needs_you", why: "level" } as const) : undefined);
    if (request === undefined || said === undefined || (said.why === "no_seed" && request.mail && request.mailOver !== true)) {
      return undefined;
    }
    return said;
  }

  // The look in the mail is over, or will not be: the screens are told again, for a device's "no seed" held back till now is the person's to hear.
  #mailOver(request: Request): void {
    request.mailOver = true;
    // (kept: a restart after the look ended must not begin it again)
    if (request.state === "open") {
      this.#persist();
    }
    if (request.hold?.why === "no_seed" && request.state === "open") {
      this.#parts.over?.(request.runId);
      void this.#unlooked(request).catch((error: unknown) => this.#parts.failed(error));
    }
  }

  // A code the device holds no seed for, with the look in the mail over or never begun, is answered by nothing: the attempt that owns
  // the sign-in is told, and ends in a plain stop at once, in place of the person's card or the 6 minutes of its clock (a device's word that comes after is the attempt's own check).
  async #unlooked(request: Request): Promise<void> {
    if (request.state === "open" && request.hold?.why === "no_seed") {
      this.#owned(request, { kind: "unlooked" });
    }
  }

  // At a level that lets your Sylo sign in by itself (rule 739), on a device's `signin_clear` for a request that offers the emailed code or link, the look starts with no
  // tap: for a site that isn't the other task's, whose frame and page are one site, within the counts. The card shows the look from the start.
  async #lookByItself(request: Request, by?: LookBy): Promise<void> {
    await this.#tryLookByItself(request, by);
    // Not begun (the site, the counts or another look said no): nothing in the mail will answer it.
    if (request.look === undefined) {
      this.#mailOver(request);
    }
  }

  async #tryLookByItself(request: Request, by?: LookBy): Promise<void> {
    const look = this.#parts.mail;
    if (
      look === undefined ||
      request.state !== "open" ||
      request.autoTried === true ||
      request.look !== undefined ||
      this.#looking !== undefined ||
      this.#shared(request, look)
    ) {
      return;
    }
    // The frame and the page are one site, both known and `https`.
    if (!sameSite(request.offer, look) || !isHttps(request.offer.origin) || !isHttps(request.offer.top)) {
      this.#sign(request.runId, { step: "auto_skipped", why: "sites" });
      return;
    }
    // One look by itself for a request, whatever it finds, and marked in the same step as the checks above, so two devices' words at once spend one count: a word
    // again, after a blip or a restart, is left to the person's tap (rule 739).
    request.autoTried = true;
    this.#persist();
    // The counts are durable and shared with the actions that go without a card (commands spec, rule 72): a restart does not reset them. 3 for the task, 8 in an hour, the
    // day's.
    const spent = (await this.#parts.spend?.(request.runId)) ?? "day";
    if (spent !== "ok") {
      this.#sign(request.runId, { step: "auto_skipped", why: spent });
      // Nothing else will answer the code: the attempt ends in the plain stop, and the person is not asked for it.
      this.#owned(request, { kind: "capped" });
      return;
    }
    if (request.state !== "open" || request.look !== undefined || this.#looking !== undefined) {
      return;
    }
    request.auto = true;
    this.#sign(request.runId, { step: "auto_look" });
    this.#startLook(look, request, undefined, lookBy(request, by));
  }

  // Whether another task may be sent a code by the same site: it has a request for a code from a site this one does, open or filling or
  // answered since this one's submit, or it acted on such a site since then. Mail cannot say whose code is whose, so none is taken then.
  #shared(request: Request, look: MailLookParts): boolean {
    const mine = sitesOf(request.offer, look);
    const since = (request.submit ?? 0) - MAIL_CODE_BEFORE_MS;
    const coreSiteOf = (host: string | undefined): string | undefined => (host === undefined ? undefined : look.loginSite(host));
    const requests = [...this.#requests.values()].some(
      (each) =>
        each !== request &&
        each.runId !== request.runId &&
        each.offer.field === "code" &&
        (each.state === "open" ||
          each.state === "filling" ||
          ((each.state === "declined" || each.state === "taken" || each.state === "filled") && each.expires - SIGNIN_MAX_MS >= since)) &&
        sitesOf(each.offer, look).some((site) => meets(mine, site)),
    );
    return (
      requests ||
      [...this.#acted].some(([runId, each]) => {
        const site = coreSiteOf(each.host);
        return runId !== request.runId && each.at >= since && site !== undefined && meets(mine, site);
      })
    );
  }

  // The other tasks' requests that are open or filling and offer the emailed code from a site this one does: the looks they would spoil.
  #rivals(request: Request, look: MailLookParts): Request[] {
    const mine = sitesOf(request.offer, look);
    return [...this.#requests.values()].filter(
      (each) =>
        each !== request &&
        each.runId !== request.runId &&
        each.mail &&
        (each.state === "open" || each.state === "filling") &&
        sitesOf(each.offer, look).some((site) => meets(mine, site)),
    );
  }

  // The look itself: the inbox asked at most every 5 seconds from the submit on, each message read once, and the one code from the site's mail
  // (the connectors spec, rule 34) sealed at once to the box's key. Logs name only counts, why none came, and durations (rule 744).
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: the look's loop and each way it ends, in the order they apply
  async #look(look: MailLookParts, request: Request, asker: WebSocket | undefined, signal: AbortSignal): Promise<void> {
    const started = this.#time.now();
    const read = new Set<string>();
    const found = await this.#find(look, request, started, read, signal).catch((): Looked => ({ outcome: "unreadable" }));
    request.look = undefined;
    const done = { read: read.size, ms: this.#time.now() - started };
    if ((found.outcome === "found" || found.outcome === "linked") && request.state === "open" && !signal.aborted && !this.#shared(request, look)) {
      this.#sign(request.runId, { step: "mail_found", ...done });
      await this.#actOnFound(request, asker, found);
      return;
    }
    if (request.state !== "open") {
      this.#sign(request.runId, { step: "mail_stopped", ...done });
      return;
    }
    if (found.outcome === "found" || found.outcome === "linked") {
      // The code came, but another task may be sent one by the same site, or a rival stopped this look: it is not taken. The record says which.
      this.#sign(request.runId, { step: "mail_ambiguous", why: signal.aborted ? "rival" : "shared", ...done });
      look.broadcast(mailFrame(request, "none"));
      return;
    }
    look.broadcast(mailFrame(request, "none"));
    if (found.outcome === "ambiguous") {
      this.#ambiguous(look, request, signal, done);
      return;
    }
    if (found.outcome === "none" && found.filters !== undefined) {
      // (what each check did to the links of the mail the look read, so a mail that gave no link says why: the counts only, never a link or a word of it)
      this.#sign(request.runId, { step: "mail_links", ...found.filters });
    }
    this.#sign(request.runId, { step: `mail_${found.outcome}`, ...(found.outcome === "none" ? { why: found.why, ...found.counts } : {}), ...done });
    if (found.outcome === "none") {
      this.#looked.set(request.runId, { minutes: MAIL_LOOK_MS / 60_000, link: isLink(request.offer), came: found.why === "no_code" });
    }
    // The task hears once that none came, and tells the person; the request stays open for the card's own field (rule 739). Not when the look
    // was stopped, which `request.state` and the signal already say above.
    if (!signal.aborted && (found.outcome === "none" || found.outcome === "unreadable")) {
      if (this.#owned(request, { kind: "mail", outcome: found.outcome })) {
        return;
      }
      const site = sitesOf(request.offer, look)[0] ?? hostOfOrigin(request.offer.origin) ?? "the site";
      const line = noneLine(isLink(request.offer), found.outcome, site);
      void this.#parts.outcome(request.runId, line).catch((error: unknown) => this.#parts.failed(error));
    }
  }

  // What the look found, used: the code sealed and filled, or the link opened. A look begun by itself goes on only if the level still lets it, read again just now: the look
  // took longer than the level may last (rule 739).
  async #actOnFound(request: Request, asker: WebSocket | undefined, found: Extract<Looked, { readonly outcome: "found" | "linked" }>): Promise<void> {
    if (found.outcome === "found") {
      await this.#fill(request, asker, found.sealed);
      return;
    }
    if (request.state !== "open") {
      return;
    }
    // The mail it came from, and what came before, is never read for another link of the task (a replay).
    this.#linked.set(request.runId, found.received + 1);
    await this.#openLink(request, asker, found.link);
  }

  /** How the task's last look in the mail ended with nothing (how long, link or code, whether the site's mail came): undefined for none. For the words of its stop. */
  mailWindow(runId: string): MailWindow | undefined {
    return this.#looked.get(runId);
  }

  /**
   * How much longer than its usual cap the task's automatic part may run for the look in the mail one of its requests makes: the look is its own wait, and the
   * 3 minutes the cap allowed it grow to 6, so the cap must not end the attempt first, nor the fill that follows the code. 0 for a task without a request.
   */
  capExtraMs(runId: string): number {
    return [...this.#requests.values()].some((each) => each.runId === runId) ? MAIL_LOOK_MS - MAIL_HELD_MS : 0;
  }

  // A look begun by itself waits first, so another device whose never-fill list is newer declines before any mail is read (rule 739).
  async #graceHolds(request: Request, signal: AbortSignal): Promise<boolean> {
    if (request.auto !== true) {
      return true;
    }
    await this.#wait(AUTO_GRACE_MS, signal);
    return !signal.aborted;
  }

  // Asks the inbox until the one code comes, sealed at once, the window ends or the request leaves `open`; throws when the mail can't be read.
  async #find(look: MailLookParts, request: Request, started: number, read: Set<string>, signal: AbortSignal): Promise<Looked> {
    const submit = request.submit ?? this.#time.now();
    const ends = Math.min(submit + MAIL_CODE_AFTER_MS, request.expires, started + MAIL_LOOK_MS);
    const site = sitesOf(request.offer, look);
    if (!(await this.#graceHolds(request, signal))) {
      return { outcome: "unsealed" };
    }
    if (isLink(request.offer)) {
      return this.#findLink(look, request, { ends, site, submit, started }, read, signal);
    }
    return this.#findCode(look, request, { ends, site, submit, started }, read, signal);
  }

  // The look for an emailed code (see `#find`).
  async #findCode(
    look: MailLookParts,
    request: Request,
    window: { readonly ends: number; readonly site: readonly string[]; readonly submit: number; readonly started: number },
    read: Set<string>,
    signal: AbortSignal,
  ): Promise<Looked> {
    const { ends, site, submit, started } = window;
    let why: "no_mail" | "no_code" = "no_mail";
    // A site whose page shows a code field may email a sign-in link in place of the code: the one authenticated message after the submit that holds no code but one such
    // link is read as a link request reads it (`#linkStep`), from the same messages, so a message is read once.
    const links: LinkLook = { seen: new Map(), refused: new Set(), chosen: undefined, why: "no_mail", filters: NO_FILTER_COUNTS, single: true };
    while (!signal.aborted && request.state === "open" && (this.#time.now() < ends || links.chosen !== undefined)) {
      const after = request.after;
      const messages = (await look.inbox(submit - MAIL_CODE_BEFORE_MS, read, signal)).filter((message) => after === undefined || message.received > after);
      const taken = await this.#takeFrom(look, request, { site, submit, messages });
      if (taken.outcome !== "missing") {
        return taken;
      }
      why = taken.error === "no_code" ? "no_code" : why;
      const linked = await this.#linkStep(look, request, { site, submit }, read, links, signal, messages);
      if (linked !== undefined) {
        return linked;
      }
      const until = links.chosen === undefined ? ends : links.chosen.settle;
      await this.#wait(Math.min(pollFor(this.#time.now() - started), Math.max(0, until - this.#time.now())), signal);
    }
    return { outcome: "none", why, counts: countsOf(links), filters: links.filters };
  }

  // The look for a link (the connectors spec, rule 37). Your Sylo's own checks come first and decide nothing about which message it is: the message is from the site,
  // authenticated, after the submit and after the last link opened, and holds a link that is https, on the site, and no refused kind. Two such messages in the window
  // are no one's choice, so nothing is taken. One is read by the background model, from the message as redacted and the words beside its numbered links, never an
  // address or a token: it says whether this is the sign-in email and which link signs in, and anything else, or no model, takes nothing and the person is asked.
  async #findLink(
    look: MailLookParts,
    request: Request,
    window: { readonly ends: number; readonly site: readonly string[]; readonly submit: number; readonly started: number },
    read: Set<string>,
    signal: AbortSignal,
  ): Promise<Looked> {
    const state: LinkLook = { seen: new Map(), refused: new Set(), chosen: undefined, why: "no_mail", filters: NO_FILTER_COUNTS };
    // The window runs on while a link is chosen and waiting to settle: it is opened only by a read that began at or after its settle time (`#linkStep`), whatever the window's
    // end, and never from here. The wait ends at the settle, or the request does, so the loop is bounded.
    while (!signal.aborted && request.state === "open" && (this.#time.now() < window.ends || state.chosen !== undefined)) {
      const settled = await this.#linkStep(look, request, window, read, state, signal);
      if (settled !== undefined) {
        return settled;
      }
      const until = state.chosen === undefined ? window.ends : state.chosen.settle;
      await this.#wait(Math.min(pollFor(this.#time.now() - window.started), Math.max(0, until - this.#time.now())), signal);
    }
    return { outcome: "none", why: state.why, counts: countsOf(state), filters: state.filters };
  }

  // One poll of the look for a link: the inbox read, then the one message judged once, then its link opened only when the inbox has been quiet for the settle time.
  async #linkStep(
    look: MailLookParts,
    request: Request,
    window: { readonly site: readonly string[]; readonly submit: number },
    read: Set<string>,
    state: LinkLook,
    signal: AbortSignal,
    fetched?: readonly LookedMessage[],
  ): Promise<Looked | undefined> {
    // the inbox is read from this moment on: a chosen link is let go only if this read began at or after its settle time, and found no second message
    const readAt = this.#time.now();
    // mail from the site came, whether or not a message of it could hold the link
    if (await this.#gather(look, request, window, read, state, signal, fetched)) {
      state.why = "no_code";
    }
    if (state.seen.size > 1) {
      if (state.single === true) {
        state.chosen = undefined;
        return undefined;
      }
      return { outcome: "ambiguous" };
    }
    const [only] = state.seen.values();
    if (only !== undefined && state.chosen === undefined && !state.refused.has(only.key)) {
      const ended = await this.#chooseLink(look, request, window.site, only, state, signal);
      if (ended !== undefined) {
        return ended;
      }
    }
    return state.chosen !== undefined && readAt >= state.chosen.settle && !signal.aborted
      ? { outcome: "linked", link: state.chosen.link, received: state.chosen.received }
      : undefined;
  }

  // The one message judged once: its link chosen (to be opened when the inbox has been quiet for the settle time), the message refused, or the look ended. A code request's look
  // (`single`) takes a message with exactly one link, and only on the model's word: a message it could not judge is not one, and the look goes on for a code.
  async #chooseLink(
    look: MailLookParts,
    request: Request,
    site: readonly string[],
    only: LinkMessage,
    state: LinkLook,
    signal: AbortSignal,
  ): Promise<Looked | undefined> {
    if (state.single === true && only.candidates.length !== 1) {
      state.refused.add(only.key);
      return undefined;
    }
    const taken = await this.#takeLink(look, request, site, only, signal);
    if (taken === "none" || (state.single === true && taken.outcome === "ambiguous")) {
      state.refused.add(only.key);
    } else if (taken.outcome !== "linked") {
      return taken;
    } else {
      state.chosen = { link: taken.link, received: taken.received, settle: Math.max(taken.received + LINK_SETTLE_MS, this.#time.now() + MAIL_POLL_MS) };
    }
    return undefined;
  }

  // One read of the inbox: the messages that could hold the link are added to `seen`. Whether mail from the site came at all.
  async #gather(
    look: MailLookParts,
    request: Request,
    window: { readonly site: readonly string[]; readonly submit: number },
    read: Set<string>,
    state: LinkLook,
    signal: AbortSignal,
    fetched?: readonly LookedMessage[],
  ): Promise<boolean> {
    // (a code request's look has read the inbox already: its messages, which the inbox gives once, are the ones read here)
    const messages = fetched ?? (await look.inbox(window.submit - MAIL_LINK_BEFORE_MS, read, signal));
    const { result: found, counts } = mailLinksCounted({
      site: window.site,
      submit: window.submit,
      after: this.#linked.get(request.runId),
      messages,
    });
    state.filters = addFilterCounts(state.filters, counts);
    for (const message of found.ok ? found.messages : []) {
      state.seen.set(message.key, message);
    }
    return found.ok || found.error === "no_code";
  }

  // What the model made of the one message: its link taken, nothing taken (`ambiguous`, or `unsealed` when the request moved on), or `none` for a message that is not the sign-in email.
  async #takeLink(look: MailLookParts, request: Request, site: readonly string[], message: LinkMessage, signal: AbortSignal): Promise<Looked | "none"> {
    const chosen = await this.#judged(look, request.runId, site, message, signal);
    if (chosen === undefined) {
      return { outcome: "ambiguous" };
    }
    if (chosen === "none") {
      return "none";
    }
    const link = message.candidates[chosen - 1]?.link;
    return link !== undefined && request.state === "open" && !signal.aborted && !this.#shared(request, look)
      ? { outcome: "linked", link, received: message.received }
      : { outcome: "unsealed" };
  }

  // The model's word on one message: the number of the link that signs in, `none` for a message that is not the sign-in email, undefined when it could not be judged.
  async #judged(look: MailLookParts, runId: string, site: readonly string[], message: LinkMessage, signal: AbortSignal): Promise<number | "none" | undefined> {
    const links = message.candidates.map(({ n, label }) => ({ n, label }));
    try {
      const chosen = await look.judgeLink?.({ site: site[0] ?? "", subject: message.subject, text: message.text, links }, signal, runId);
      return chosen === "none" || (chosen !== undefined && chosen >= 1 && chosen <= links.length) ? chosen : undefined;
    } catch {
      return undefined;
    }
  }

  // What one read of the inbox gave a request: its code sealed, or why not (rules 34 and 37 of the connectors spec).
  async #takeFrom(
    look: MailLookParts,
    request: Request,
    read: { readonly site: readonly string[]; readonly submit: number; readonly messages: Parameters<typeof mailCode>[0]["messages"] },
  ): Promise<Looked | { readonly outcome: "missing"; readonly error: "no_mail" | "no_code" }> {
    const { offer } = request;
    if (isLink(offer)) {
      return { outcome: "unsealed" };
    }
    const found = mailCode({ ...read, parts: offer.parts });
    if (!found.ok) {
      return { outcome: "missing", error: found.error };
    }
    // The message a code came from is spent for the task, sealed or not: no later look of it takes this code, or any mail that came before it (rule 739).
    this.#linked.set(
      request.runId,
      Math.max(mailCodeReceived({ ...read, parts: offer.parts }, found.code) ?? this.#time.now(), this.#linked.get(request.runId) ?? 0),
    );
    const sealed = request.state === "open" ? await this.#sealCode(look, request, found.code) : undefined;
    if (sealed !== undefined) {
      const site = oneLoginSite(offer, look);
      if (site !== undefined) {
        this.#held.set(heldKey(request.runId, site), { code: found.code, until: this.#time.now() + MAIL_HELD_MS });
      }
    }
    return sealed === undefined ? { outcome: "unsealed" } : { outcome: "found", sealed };
  }

  // The code sealed by the core to the request's fill key, for its origins, until 10 minutes on or the request's expiry (crypto objects rule 185). A paired
  // Chrome's key is a signed one: it is checked against its hands grant with the core first, and the code is sealed to the key that check returns (rule 781).
  async #sealCode(look: MailLookParts, request: Request, code: string, by: "mail" | "person" = "mail"): Promise<string | undefined> {
    // Another task may be sent a code by the same site: a code from mail is not taken then. A code the person typed for this very request is theirs.
    if (by === "mail" && this.#shared(request, look)) {
      return undefined;
    }
    const { offer } = request;
    if (isLink(offer)) {
      return undefined;
    }
    const { key, signed, grant, fill, origin, top } = offer;
    let sealTo = key;
    if (sealTo === undefined) {
      sealTo =
        signed === undefined || grant === undefined || look.verifySigned === undefined
          ? undefined
          : await look.verifySigned({ signed, grant, run: request.runId });
      if (sealTo === undefined) {
        return undefined;
      }
    }
    // The check took time: the request may have ended, or another task's look begun.
    if (request.state !== "open" || (by === "mail" && this.#shared(request, look))) {
      return undefined;
    }
    const now = this.#time.now();
    return look.seal({ key: sealTo, run: request.runId, fill, origin, top, exp: Math.min(now + MAIL_SEAL_MS, request.expires), now, code });
  }

  // Waits `ms` on the clock, or until the look stops.
  #wait(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      if (signal.aborted || ms <= 0) {
        resolve();
        return;
      }
      const done = (): void => {
        signal.removeEventListener("abort", done);
        stop();
        resolve();
      };
      const stop = this.#time.later(ms, done);
      signal.addEventListener("abort", done, { once: true });
    });
  }

  /** Whether a device's sign-in was filled into the task's page, answered whether or not it came out (rule 729): the page may show its fields. */
  hadFill(runId: string): boolean {
    return this.#filled.has(runId);
  }

  /** Whether a device's sign-in was filled into a task that has not ended, among those `of` accepts: its page is on the box's display, which a browser's view would stream (rule 729). */
  anyFill(of: (runId: string) => boolean = () => true): boolean {
    return [...this.#filled].some(of);
  }

  /** Whether this very request is still open: a task that replaced it has a newer one, and a notice for this one lapses (rule 596). */
  isOpen(requestId: string): boolean {
    return this.#requests.get(requestId)?.state === "open";
  }

  /** Whether a request for the person's Vault waits on a device for the task now (rule 729). */
  asking(runId: string): boolean {
    return this.#of(runId, "open").length > 0;
  }

  /**
   * The person answered the task in words (a `steer`, the client protocol's rule 342), as a browser's web login does with "Not now" on a hand-over that
   * waits on the Vault, where it holds no key and sees no request to decline: the task's open request ends `declined`, and every device's card closes
   * (rule 596). True when one did, so the task is told it closed and nothing was filled (`CLOSED_BY_WORDS`); the model decides whether to ask again.
   */
  answeredInWords(runId: string): boolean {
    this.#parts.flow?.cancel(runId, "words");
    const open = this.#of(runId, "open");
    for (const request of open) {
      this.#end(request, "declined");
    }
    return open.length > 0;
  }

  /** Whether `words` are a code for a request of the task that is open and waits for one: words that are only that are no refusal. */
  wantsCode(runId: string, words: string): boolean {
    return this.#of(runId, "open").some((each) => !isLink(each.offer) && each.offer.field === "code" && typedCodeOf(words, each.offer.parts) !== undefined);
  }

  /** The person took the task's browser over (rule 341): its open request ends `taken`. */
  taken(runId: string): void {
    this.#parts.flow?.cancel(runId);
    for (const open of this.#of(runId, "open")) {
      this.#end(open, "taken");
    }
  }

  /** The task ended: its requests end, and the box drops its fill key (the browser-box spec, rule 82). Returns at once. */
  taskEnded(runId: string, final = false): void {
    this.#parts.flow?.cancel(runId);
    this.dropHeld(runId);
    for (const going of [...this.#of(runId, "open"), ...this.#of(runId, "filling")]) {
      this.#end(going, "ended");
    }
    this.#acted.delete(runId);
    // What the task has used (its count of sign-ins by itself, the mail its last link came from) outlasts a Chrome that restarts and a link that drops while the task goes on:
    // only the run's real end lets it go, so the cap of 3 for a task and the replay mark hold for the whole task.
    if (final) {
      this.#linked.delete(runId);
      this.#looked.delete(runId);
      this.#parts.spent?.(runId);
      this.#parts.pod?.forget(runId);
    }
    this.#filled.delete(runId);
    if (this.#offered.delete(runId)) {
      void this.#parts
        .own("fill_end", { run: runId }, runId)
        .then((answer) => this.#sign(runId, { step: "fill_end", outcome: answer.outcome }))
        .catch((error: unknown) => this.#parts.failed(error));
    }
  }

  /**
   * The cloud box parked or went: the requests of the tasks that work in it end, each task reading so (`REQUEST_CLOSED`), and so does every fill key
   * the box made. `inBox` says whether a run's request was made in the cloud box: a task in the person's own Chrome has nothing to do with it, so
   * its request, and the fill key its Chrome made, stay.
   */
  boxGone(inBox: (runId: string) => boolean): void {
    for (const going of [...this.#requests.values()].filter((each) => (each.state === "open" || each.state === "filling") && inBox(each.runId))) {
      // one the box was filling may have been typed, so the task is not told otherwise
      const filling = going.state === "filling";
      this.#end(going, "ended");
      this.#resume(going, filling ? REQUEST_LOST : REQUEST_CLOSED);
    }
    for (const runId of [...this.#offered].filter(inBox)) {
      this.#offered.delete(runId);
    }
  }

  /** The sync's requests (the client protocol, rule 39): each one open or filling, as it is, to a full device's connection of minor 45 or more. */
  syncFrames(): SigninFrame[] {
    return [...this.#requests.values()]
      .filter((each) => (each.state === "open" || each.state === "filling") && !this.#podOnly(each))
      .map((each) => frameOf(each, false));
  }

  #of(runId: string, state: SigninState): Request[] {
    return [...this.#requests.values()].filter((each) => each.runId === runId && each.state === state);
  }

  // A request leaves `open` or `filling` and never opens again (rule 596): every device hears how it ended.
  #end(request: Request, state: SigninState, stops = false, told = false): void {
    request.state = state;
    request.stop?.();
    request.look?.abort();
    this.#persist();
    this.#tell(request, answered(state) ? request.mine : undefined);
    this.#sign(request.runId, { step: state });
    if (stops) {
      this.#parts.stop?.(request.runId);
    } else if (!told && (state === "declined" || state === "expired")) {
      // (an attempt tells the task how it ended itself: its update is not drawn again for a request that is over)
      this.#parts.over?.(request.runId);
    }
  }

  #keep(request: Request): void {
    this.#requests.set(request.requestId, request);
    this.#persist();
    // A look for another task's code that is running when this one offers the code of the same site stops: it could take this one's.
    const look = this.#parts.mail;
    if (request.mail && look !== undefined) {
      for (const rival of this.#rivals(request, look)) {
        rival.look?.abort();
      }
    }
    const ended = [...this.#requests.values()].filter((each) => each.state !== "open" && each.state !== "filling");
    for (const old of ended.slice(0, Math.max(0, ended.length - KEPT_ENDED))) {
      this.#requests.delete(old.requestId);
    }
  }

  /**
   * Whether a message whose words are code-shaped is judged a code at `now`: a code is awaited (a window the keeper keeps, plain and keyless, so no restart, missing
   * key, ended or unrestored request can take it away) or its id was judged one before. Read and noted in one synchronous step.
   */
  judgeCode(clientMessageId: string, now: number): boolean {
    // A code request open in memory judges too, whatever the window says: a save that could not write it must not leave a live request with a shut window.
    const open = [...this.#requests.values()].filter((each) => each.state === "open" && !isLink(each.offer) && each.offer.field === "code");
    const awaitedUntil = open.length === 0 ? undefined : Math.max(...open.map((each) => each.expires));
    const judge = this.#parts.keep?.judge;
    return judge === undefined ? awaitedUntil !== undefined : judge.call(this.#parts.keep, clientMessageId, now, awaitedUntil);
  }

  /**
   * Whether a message whose words are code-shaped is judged a code while this Sylo is held back from a computer: always, by its shape alone (this object has no window of
   * its own then, so none is read), its id noted in the same step where the move back keeps it, so its resend is judged a code whatever window the package brings.
   */
  judgeHeld(clientMessageId: string, now: number): true {
    return this.#parts.keep?.judgeHeld?.(clientMessageId, now) ?? true;
  }

  /**
   * Words judged a code (`judgeCode`): the person typed them in a chat and they are only a code (`typedCodeOf`, the rule the phone's composer reads them by). The
   * words are the code's and no one else's, whatever comes after, and a line is written for each way out. Which request takes them is decided here, once, before anything
   * is sealed: an open code request that takes those digits (the request whose task is in a steer's run (`runId`), else the chat it was typed in (`chat`, none for the
   * main chat), else the newest). They are sealed with the core, as a code from mail is, to that request's fill key and filled through the same `#fill`, so they are in
   * this call alone and never in a record, a log, a frame, the model's text, the intake, a steer or a task's brief. A seal that cannot be made (no mail parts, a key that
   * fails its check, the core refusing, an error), or a request that ended meanwhile, drops the words the same way: only a content-free line is kept, and the request
   * ends `failed` so its card and its task hear that nothing went in. No request that takes them (a number that is no code, a late code, a resend after its request
   * ended) says so in a line, with no site. `record` writes a line down once and says whether it was written new (a line is deduped on the message's id, so a resend
   * meets its row): nothing is sealed into a fill, and no request is failed, unless the line was written new.
   */
  async typedCode(
    text: string,
    chat: string | undefined,
    runId: string | undefined,
    threadOf: (runId: string) => string | undefined,
    record: (line: string) => Promise<boolean>,
  ): Promise<void> {
    const request = this.#waitingForCode(text, chat, runId, threadOf);
    if (request === undefined) {
      await record(NOT_TAKEN_LINE);
      return;
    }
    // From here the words are the code's: every way out below drops them.
    const site = await this.#siteOf(request);
    const sealed = await this.#sealTyped(request, text);
    if (sealed === undefined || request.state !== "open") {
      // filled another way meanwhile: the line says so, and nothing is failed
      const done = request.state === "filling" || request.state === "filled";
      if (await record(done ? notUsedLine(site) : notSentLine(site))) {
        this.#didNotGoIn(request);
      }
      return;
    }
    if (!(await record(sentLine(site))) || request.state !== "open") {
      return;
    }
    this.#sign(request.runId, { step: "typed_code" });
    this.#parts.mail?.keepAlive(this.#fill(request, undefined, sealed).catch((error: unknown) => this.#parts.failed(error)));
  }

  // The open code request the words are a code for: a steer's run first, else the chat it was typed in, else the newest.
  #waitingForCode(text: string, chat: string | undefined, runId: string | undefined, threadOf: (runId: string) => string | undefined): Request | undefined {
    const waiting = [...this.#requests.values()].filter(
      (each) => each.state === "open" && !isLink(each.offer) && each.offer.field === "code" && typedCodeOf(text, each.offer.parts) !== undefined,
    );
    return (
      (runId === undefined ? undefined : waiting.findLast((each) => each.runId === runId)) ??
      waiting.findLast((each) => threadOf(each.runId) === chat) ??
      waiting.at(-1)
    );
  }

  // The typed digits sealed to the request's fill key; undefined when anything stops it, with nothing of the words kept or logged (an error's own text is never read).
  async #sealTyped(request: Request, text: string): Promise<string | undefined> {
    const look = this.#parts.mail;
    const code = isLink(request.offer) ? undefined : typedCodeOf(text, request.offer.parts);
    if (look === undefined || code === undefined) {
      return undefined;
    }
    try {
      return await this.#sealCode(look, request, code, "person");
    } catch {
      return undefined;
    }
  }

  // A typed code that could not go in: the request ends `failed` with the box's word for a fill that did not (the card shows it, the task reads that nothing was typed).
  #didNotGoIn(request: Request): void {
    if (request.state !== "open") {
      return;
    }
    request.state = "failed";
    request.code = "failed";
    request.stop?.();
    request.look?.abort();
    this.#persist();
    this.#tell(request, undefined);
    this.#sign(request.runId, { step: "failed", code: "failed" });
    void this.#tellOutcome(request, false).catch((error: unknown) => this.#parts.failed(error));
  }
}

/**
 * Whether the box says every value of a fill went in and the field's document is gone: `changed` with the detail `after_insert` (the
 * browser-box spec, rule 80), as a page that takes a code at its last digit and goes on to another document. That, and a clean `done`, are the fills that went in; a refusal, a
 * `changed` with no such detail, a lost call are not, whatever the page is at now: your Sylo never guesses from the page's address.
 */
function filledAfterInsert(filled: BrowserAnswer): boolean {
  return filled.outcome === "failed" && filled.code === "changed" && filled.detail === FILL_AFTER_INSERT;
}

/** The field a refused call named, as `fill_offer` takes it (the browser-box spec, rule 79): its ref, role and name, or none for the focus. */
function fieldOf(refused: BrowserCall): { readonly [name: string]: HostArg } {
  const { ref, role, name } = refused.args;
  if (typeof ref !== "string" || typeof role !== "string") {
    return {};
  }
  return { ref, role, ...(typeof name === "string" ? { name } : {}) };
}

/** A request's frame, every member as it opened (rule 596); `mine` is the broadcast's to add, on one connection alone. */
function hostOfOrigin(origin: string): string | undefined {
  try {
    return new URL(origin).hostname;
  } catch {
    return undefined;
  }
}

/** The origin of an `https` address, a link's page: undefined for any other scheme or anything that isn't an address. */
function httpsOriginOf(address: string | undefined): string | undefined {
  try {
    const url = new URL(address ?? "");
    return url.protocol === "https:" ? url.origin : undefined;
  } catch {
    return undefined;
  }
}

function frameOf(request: Request, mine: boolean): SigninFrame {
  const { offer } = request;
  return {
    type: "signin",
    requestId: request.requestId,
    state: request.state,
    runId: request.runId,
    ...offerMembers(offer),
    origin: offer.origin,
    top: offer.top,
    // An identifier step is a `username` request of a device that can read one (the frame's lowering gives every other connection the password request with a username).
    field: !isLink(offer) && offer.identifier === true ? "username" : offer.field,
    username: !isLink(offer) && offer.identifier === true ? false : offer.username,
    expires: request.expires,
    ...(request.state === "failed" ? { code: request.code ?? "failed" } : {}),
    ...(mine && answered(request.state) ? { mine: true as const } : {}),
    ...(!isLink(offer) && offer.field === "code" && offer.parts !== undefined ? { parts: offer.parts } : {}),
    ...(request.mail ? { mail: true as const } : {}),
  };
}

// What a request names of the box's fill, or `link` for a link, which has no fill and no key. A paired Chrome's signed key goes in `signed` with its
// grant, and a cloud box's plain key in `key`: never the one in the other's member.
function offerMembers(offer: SignInOffer): Pick<SigninFrame, "fill" | "key" | "signed" | "grant" | "link"> {
  if (isLink(offer)) {
    return { link: true };
  }
  return { fill: offer.fill, ...(offer.key === undefined ? { signed: offer.signed ?? "", grant: offer.grant ?? "" } : { key: offer.key }) };
}

function mailFrame(request: Request, state: SigninMailState): SigninMailServerFrame {
  return { type: "signin_mail", requestId: request.requestId, state };
}

/**
 * Whether the offer's frame and page are of one login site, both known (rule 739; crypto objects rule 181): the core's login sites of both are worked out and
 * equal. One registrable domain is not enough: on a host the core lists as shared by unrelated customers, one customer's frame on another's page is two sites.
 */
function sameSite(offer: SignInOffer, look: MailLookParts): boolean {
  const sites = [offer.origin, offer.top].map((origin) => {
    const host = hostOfOrigin(origin);
    return host === undefined ? undefined : look.loginSite(host);
  });
  return sites[0] !== undefined && sites[0] === sites[1];
}

/** The login sites of the request's frame and page, by the crypto core's rule: the sites an emailed code may come from (rule 739). */
function sitesOf(offer: SignInOffer, look: MailLookParts): string[] {
  const sites = [offer.origin, offer.top].flatMap((origin) => {
    const host = hostOfOrigin(origin);
    const site = host === undefined ? undefined : look.loginSite(host);
    return site === undefined ? [] : [site];
  });
  return [...new Set(sites)];
}

/**
 * Whether mail from `site` could be taken for a request of `sites`, or the other way: the same site, or one under the other, as the look reads a sender
 * (`mail-code.ts`). A shared host's own address and a customer's host under it are two login sites, but the one's mail is read as the other's.
 */
function meets(sites: readonly string[], site: string): boolean {
  return sites.some((mine) => mine === site || mine.endsWith(`.${site}`) || site.endsWith(`.${mine}`));
}

/**
 * What a box of minor 41 says of a link it opened or refused, as fixed words for the record (rule 190): `landed` (`site` or `other`) on an answer, and on a refusal `link_host` (`site`,
 * `under_site`, `other` or `not_https`) and, when the load went on to another site, `landed`. Nothing of an address: the box's detail is one token and is read against a closed list.
 */
const LINK_DETAILS = Object.freeze({
  link_not_https: Object.freeze({ link_host: "not_https" }),
  link_other: Object.freeze({ link_host: "other" }),
  link_under_site: Object.freeze({ link_host: "under_site" }),
  link_site_landed_other: Object.freeze({ link_host: "site", landed: "other" }),
} as const);

function linkWhere(answer: BrowserAnswer): { readonly link_host?: string; readonly landed?: string } {
  if (answer.outcome === "done") {
    const landed = readBoxLanded(answer.text);
    return landed === undefined ? {} : { landed };
  }
  if (answer.outcome === "lost" || answer.detail === undefined || !Object.hasOwn(LINK_DETAILS, answer.detail)) {
    return {};
  }
  return LINK_DETAILS[answer.detail as keyof typeof LINK_DETAILS];
}

/** The key a mailed code is held under: the task, and the login site of the page it was mailed for. */
const heldKey = (runId: string, site: string): string => `${runId}\u0000${site}`;

/**
 * The login site of an offer whose frame and page are of one login site, by the crypto core's rule (crypto objects rule 181, read through the mail part's
 * `loginSite`): what an approval, a held code and the site a request is told as are keyed by. Undefined when they are of two, either cannot be told, there is
 * no mail part to ask the core through, or the core fails: nothing is then approved or held for it.
 */
function oneLoginSite(offer: SignInOffer, look: MailLookParts | undefined): string | undefined {
  if (look === undefined) {
    return undefined;
  }
  try {
    return sameSite(offer, look) ? sitesOf(offer, look)[0] : undefined;
  } catch {
    return undefined;
  }
}
