// One sign-in, start to finish, as one state machine in code (docs/specs/commands/changes/browser-signin.md). A browser task used to be its own orchestrator: it chose
// the field, pressed Continue, asked for the mail look, decided when to give up. Here the task only gets to a page with a way to sign in and runs `sylo browser signin`;
// an **attempt** (one per task and site) then reads the page, asks the person's devices for what only they hold, presses the site's own submit and its own code or link
// way in, reads the emailed code, moves to the person's Chrome when the cloud browser is turned away, and tells the task one thing when it ends: signed in, the page
// shows nothing to sign in with, or stopped with a fixed reason. Requests (`signins.ts`) stay the unit that talks to the devices; every transition between them is here.
// An attempt holds no value: no password, code, seed or link, and the log lines carry the step and an 8 character prefix of the attempt's id and nothing the page said.

import { CHECK_TRIES, standingOf } from "@sylo/cli/challenge";
import type { BrowserAnswer, HostArg, PressVerdict } from "@sylo/cli/context";
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { Press } from "@sylo/protocol/box/checkout";
import { holderOfStep, THIEF_HOLDERS } from "@sylo/protocol/box/fill-steps";
import { accountRowAddress, isHttps, isIdentityHost } from "@sylo/protocol/box/identity-pages";
import { FIELD_ROLES, type Observation, type ObservedNode, readObservation } from "@sylo/protocol/box/observation";
import { siteOfHost } from "@sylo/protocol/box/registrable-domain";
import type { SigninHold } from "@sylo/protocol/client/frames";
import type { Log } from "../log.ts";
import type { Where } from "./mac-route.ts";
import {
  atProviderHost,
  fieldCandidates as candidates,
  ENTRY_WORDS,
  type FieldCandidate,
  type FieldKind,
  fieldKindOf as kindOf,
  LINK_SENT,
  nameOf,
  type PageKind,
  pageKind,
  presses,
  SIGNED_IN_CUE,
} from "./page-kind.ts";
import { isSignInPage, isVerified, type Probed, type ProbeIo, probe, type Verified } from "./signed-in-probe.ts";
import {
  type Errand,
  type ErrandStart,
  next as errandNext,
  type Facts,
  inStage,
  isTerminal,
  type Ledger,
  MAX_ENTRY_PRESSES,
  mayAsk,
  maySendMail,
  mayStart,
  movedToChrome,
  newErrand,
  newLedger,
  PROVIDERS,
  type Provider,
  providerButton,
  providerOfSite,
  providersOffered,
  type Step,
  unfillablePage,
  viaOf,
} from "./signin-errand.ts";
import type { KeptAttempt, KeptAttempts } from "./signin-keeper.ts";
import { logSignin, type SigninFields } from "./signin-record.ts";
import { MAIL_LOOK_MS, type MailWindow, type RequestResult, SETTLE_MS, type SignInFlowHooks, type SignIns } from "./signins.ts";

/** The most of an attempt that runs by itself, all steps together; a wait on the person is not counted (P9). */
export const AUTO_CAP_MS = 6 * 60_000;
/** What a step is given beyond its box budget (the browser-box spec, rule 20; the commands change `browser-call-deadline`). */
const SLACK_MS = 45_000;
/** The box budgets of the calls an attempt makes, and so their deadlines. */
const LOOK_MS = 10_000 + SLACK_MS;
const ACT_MS = 15_000 + SLACK_MS;
/** The press judge's own budget is 8 seconds; the machine gives it a little more. */
const JUDGE_MS = 10_000;
/** How long a page is given to go on to its next address or document after a submit, after it has settled. */
const CHANGE_WAIT_MS = 8_000;
const CHANGE_POLL_MS = 1_000;
/** How long a check is given to clear by itself before the task's tries at it. */
const CHECK_WAIT_MS = 10_000;
const CHECK_POLL_MS = 2_000;
/** The most reads of a page one attempt makes, so no page can keep an attempt going for ever. */
const MAX_ROUNDS = 24;
/** The most times the attempt presses the site's own code or link way in, and the most `needs_step` answers before it stops. */
const MAX_WAY_INS = 2;
/** The most times a named account is typed into the site's sign-in in one attempt: a site that shows its email step again has not taken it. */
const MAX_NAMED = 2;
const MAX_NEEDS_STEP = 3;

/** The reasons an attempt stops, a fixed set (the spec's "Stop reasons"). */
export const STOP_REASONS = [
  "no_login",
  "no_account",
  "wrong_password",
  "no_code",
  "passkey",
  "check",
  "blocked",
  "declined",
  "no_device",
  "no_vault_check",
  "page_moved",
  "focus_taken",
  "no_way_in",
  "timed_out",
  "your_never_fill",
  "vault_unreadable",
  "device_update",
  "caps",
  "no_login_here",
  "other_site_frame",
  "held",
  "name_refused",
  "code_refused",
  "too_many_pages",
] as const;
export type StopReason = (typeof STOP_REASONS)[number];

/** What the person reads when the look in the mail (every connected inbox and its spam, for `window.minutes`) found nothing it could use. */
function noMailWords(site: string, window: MailWindow): string {
  const what = window.link ? "a sign-in link" : "a code";
  return window.came
    ? `${site}'s email came to your connected mail, but it held no ${window.link ? "sign-in link" : "single code"} that Sylo could use.`
    : `${site} said it emailed ${what}, and none came to your connected mail or its spam folder in ${window.minutes} minutes.`;
}

/** What the person reads for each reason; `site` is the registrable domain, `where` the address the page said a code went to. No em dash, never agent, assistant or bot. */
export function stopWords(reason: StopReason, site: string, window?: MailWindow, alerted = false): string {
  switch (reason) {
    case "no_login":
      return `No saved login was used for ${site}, and ${site} didn't offer a code by email.`;
    case "no_account":
      return `Your saved login for ${site} has no email or username, and ${site} asks for one first. Add it to that login in Vault, then ask again.`;
    case "wrong_password":
      return `${site} said the saved password is wrong.`;
    case "no_code":
      return window === undefined
        ? `${site} sent a code, and none came to your connected mail in ${MAIL_LOOK_MS / 60_000} minutes.`
        : noMailWords(site, window);
    case "passkey":
      return `${site} asks for a passkey or a security key, which only you can give.`;
    case "check":
      return `${site} showed a check that didn't clear here or in your Chrome.`;
    case "blocked":
      return `${site} turned Sylo's browser away, and none of your computers' Chrome is connected.`;
    case "declined":
      return "You chose Not now on the sign-in.";
    case "no_device":
      return "None of your devices answered for your Vault in time.";
    case "no_vault_check":
      return "None of your devices that are on answered for your Vault.";
    case "page_moved":
      return `${site}'s page changed before the sign-in finished.`;
    case "focus_taken":
      return `Something else in your Chrome, like a password manager's menu, kept taking ${site}'s sign-in field, so nothing was typed. Close it and ask again, or sign in to ${site} yourself.`;
    case "no_way_in":
      return `I couldn't find a way to sign in on ${site}'s page.`;
    case "timed_out":
      return `${site} didn't answer in time.`;
    case "your_never_fill":
      // The device's list is the person's own never-fill sites in Vault.
      return `${site} is on your never-fill list in Vault, so Sylo didn't sign in there.`;
    case "vault_unreadable":
      return `Your Vault couldn't be read on your device just now, so Sylo didn't sign in to ${site}. Open Sylo there and ask again.`;
    case "device_update":
      return "Sylo on your computer needs an update to sign in for you. Update it, then ask again.";
    case "caps":
      return `Sylo has signed in by itself as often as it may for now, so it didn't sign in to ${site}.`;
    case "no_login_here":
      return `Your Vault has no saved login for exactly ${site}, so nothing was filled.`;
    case "other_site_frame":
      return `The sign-in form on ${site} belongs to another site, so Sylo didn't fill it.`;
    case "held":
      return `Sylo couldn't sign in to ${site} by itself this time, so it stopped. Ask again, or sign in there yourself.`;
    case "name_refused":
      return alerted
        ? `${site} showed an error after the email or username went in, so it didn't accept it. Check the login in Vault, or sign in there yourself.`
        : `${site} didn't accept the email or username and showed the same step again. Check the login in Vault, or sign in there yourself.`;
    case "code_refused":
      return alerted
        ? `${site} showed an error after the code went in, so it didn't accept it. Ask again for a new code.`
        : `${site} didn't accept the code and showed the code step again. Ask again for a new code.`;
    case "too_many_pages":
      return `${site}'s sign-in kept going from page to page without finishing, so Sylo stopped.`;
  }
}

/** The one message a task reads when an attempt ends, one per `sylo browser signin`. */
export const signedInLine = (site: string): string =>
  `Signed in to ${site}. The page as it is now (say what shows you're in, never the account's name, username or email):`;
/** Lab: the outcome of a sign-in whose fresh load of the site showed the person signed in (`probe`). Never the page's own words: the verdict is the probe's. */
export const verifiedLine = (site: string): string => `Signed in to ${site}, checked on the site just now.`;
/** Lab: the outcome when the fresh load at the start already showed them signed in. */
export const alreadyLine = (site: string): string => `They were already signed in to ${site}, checked on the site just now.`;
/** Lab: the outcome when the sign-in went through but the fresh load shows no sign of it. */
export const notShownLine = (site: string): string => `The sign-in went through, but ${site} doesn't show them signed in yet. Tell them so in one line.`;
/**
 * Lab: the one line a task's final message starts with when a sign-in it started did not end signed in (code-written, ahead of the model's words, so a "Done" never reads as a sign-in):
 * the site, then the reason in one plain sentence (the first sentence of `stopWords` for a stop, else the fixed words of the end).
 */
export const notSignedInLine = (site: string, reason: string): string => {
  const first = reason.split(/(?<=[.!?])\s/u)[0] ?? reason;
  return `Not signed in to ${site}: ${first.trim().replace(/[.!?]+$/u, "")}.`;
};
/** Lab: the end of an errand whose fresh load of the site showed no way in and no sign of the person: neither signed in nor out is known, so no way is asked. */
export const unknownLine = (site: string): string => `I could not tell whether you are signed in to ${site}. Tell them so in one line, then end your reply.`;
/** The answer when the sign-in went on to another site: nothing of the first site's attempt (its approval, a held code, the account) carries over to the next. */
export const movedSiteLine = (from: string, to: string): string =>
  `The sign-in went on to ${to}. Run sylo browser signin again there; nothing from ${from} carries over.`;
/** The answer to a call past the caps of one site in one task, when no earlier line is kept. */
export const cappedLine = (site: string): string =>
  `Sylo has already tried to sign in to ${site} as often as it may in this task. Tell them so in one line, then end your reply.`;
/** The answer when the page offers ways in and the person's words name none: the providers by fixed word, never a button's own text. */
export const askWayLine = (site: string, ways: readonly Provider[]): string =>
  `${site} offers these ways in: ${ways.join(", ")}. Nothing was pressed. Ask them which one to use in one plain question, then run sylo browser signin --site ${site} again, adding --with and the word for the one they pick.`;
/** Why a row was picked: the account their words named, the one that signed in to the site through a chooser before, their primary own email, the only row that is one of their own emails, the only row. */
export type PickWhy = "named" | "before" | "own" | "only_own" | "only";
/** The person's own emails as a chooser's pick reads them (`FlowParts.ownAccounts`) and the number of the one used before at the site (`FlowParts.picks`). */
interface PickBasis {
  readonly named: string | undefined;
  readonly primary: string | undefined;
  readonly emails: readonly string[];
  readonly before: number | undefined;
}
/** The row the flow presses, in order: the account the person's words named, the one used before at this site, their primary own email, the only row of their own emails, the only row; undefined when none says. */
function rowToPick<R extends { readonly address: string }>(rows: readonly R[], basis: PickBasis): readonly [R, PickWhy] | undefined {
  const by = (address: string | undefined): R | undefined =>
    address === undefined ? undefined : rows.find((row) => row.address === address.trim().toLowerCase());
  const first = by(basis.named);
  if (first !== undefined) {
    return [first, "named"];
  }
  // (an account their words name that is not listed is never swapped for another: the task asks)
  if (basis.named !== undefined) {
    return undefined;
  }
  const before = by(basis.before === undefined ? undefined : basis.emails[basis.before - 1]);
  if (before !== undefined) {
    return [before, "before"];
  }
  const second = by(basis.primary);
  if (second !== undefined) {
    return [second, "own"];
  }
  const own = new Set(basis.emails.map((email) => email.trim().toLowerCase()));
  const ownRows = rows.filter((row) => own.has(row.address));
  const [onlyOwn] = ownRows;
  if (ownRows.length === 1 && onlyOwn !== undefined) {
    return [onlyOwn, "only_own"];
  }
  const [only] = rows;
  return rows.length === 1 && only !== undefined ? [only, "only"] : undefined;
}
/** A provider's chooser is pressed twice at most in one attempt (the account, then a confirm row). */
const MAX_PICKS = 2;
/** The one line the task reads when a chooser lists two or more accounts and nothing says which: the rows by handle, never an address. */
export const chooserLine = (handles: readonly string[]): string =>
  `The sign-in page lists these accounts: ${handles.join(", ")}. Nothing was pressed. Ask them which one to sign in as in one plain question, then run sylo browser signin --as with the answer.`;
/** A chooser's press is waited on this long before the chooser read again is pressed a second time: the provider is still posting the first. */
const PICK_SETTLE_MS = 6_000;
/** The providers as a person reads them. */
const PROVIDER_NAME: Readonly<Record<Provider, string>> = Object.freeze({
  google: "Google",
  apple: "Apple",
  microsoft: "Microsoft",
  facebook: "Facebook",
  github: "GitHub",
  discord: "Discord",
  linkedin: "LinkedIn",
  x: "X",
});
/** The provider a page of an identity host belongs to, as a person reads it: the errand's own word when it has one, else the host's. */
function providerWordOf(address: string, errand: Errand | undefined): string {
  const host = hostOf(address) ?? "";
  const word = errand?.provider ?? errand?.via ?? providerOfSite(siteOfHost(host) ?? host) ?? (/microsoft/u.test(host) ? "microsoft" : undefined);
  return word === undefined ? "your account provider" : PROVIDER_NAME[word];
}
/** What a person reads when the provider shows no session in their Chrome and nothing can sign it in: the one thing to do. The Vault's login is never the provider's to fill. */
export const providerNoSessionWords = (provider: string): string => `Sign in to ${provider} in your Chrome once, then ask me again.`;
export const NEEDS_STEP =
  "The page shows no sign-in field to fill. Press the site's own way to sign in (Sign in, Continue with email, Log in without password, Email me a code), then run sylo browser signin again.";
export const stoppedLine = (reason: StopReason, site: string, window?: MailWindow): string => stoppedWithWords(reason, stopWords(reason, site, window));
/** The stop line with words of its own, for a stop whose reason's words would say the wrong thing (`#stop`'s `said`). */
const stoppedWithWords = (reason: StopReason, words: string): string => `Sign-in stopped (${reason}). ${words} Tell them so in one line, then end your reply.`;
/** What the person reads when a request that waited on them reached its day with no answer. An earlier step of the sign-in may have been filled, so it says nothing of that. */
export const unansweredWords = (site: string): string =>
  `The sign-in to ${site} waited a day for your answer and none came, so it stopped. Ask again to start it over.`;
/** What they read when Sylo's own browser closed first: it parks after about 35 minutes of waiting on them (`WAITING_TAIL_MS`), and the page to fill goes with it. */
export const browserClosedWords = (site: string): string =>
  `Sylo's browser closed while the sign-in to ${site} waited for your answer, so it stopped. Ask again to start it over.`;
/** What the person reads when the box refused the press on the account row the flow chose in a provider's chooser: nothing was signed in, and there is nothing for them to choose. */
export const pickRefusedWords = (site: string): string =>
  `The account on the sign-in page for ${site} couldn't be pressed, so nothing was signed in. Ask again, or sign in there yourself.`;

/** The live line of a task while the attempt works: one content-free word. */
export const WORDS = Object.freeze({
  working: "Signing in",
  filling: "Filling your saved login",
  mail: "Looking for the code in your mail",
  check: "Getting past a check",
  waiting: "Waiting for you",
  waitingCode: "Waiting for your code",
  // A code the site texted to the person's phone (`sylo browser signin --texted`): no mail can hold it, so they are asked for it at once.
  waitingTexted: "Waiting for the code the site texted you",
});
/** The words of `WORDS` that say the attempt waits on the person: never the label of a run that works by itself. */
const WAITING_WORDS: readonly string[] = Object.freeze([WORDS.waiting, WORDS.waitingCode, WORDS.waitingTexted]);
/**
 * The plain stop a device's `needs_you` word comes to, for each word that is not already one. `level` is not here: the device asks the person, and the attempt waits
 * for their answer (`#askPerson`). The words that already end an attempt plainly (`never_fill`, `vault_unreadable`, `no_password`, `no_username`,
 * `no_seed` for a code) are `#await`'s own.
 */
function stopAtTranscendence(why: string | undefined): StopReason | undefined {
  switch (why) {
    case "no_lease":
      return "device_update";
    case "caps":
      return "caps";
    case "not_exact_site":
      return "no_login_here";
    case "other_site_frame":
      return "other_site_frame";
    default:
      return undefined;
  }
}

const movingWord = (computer: string | undefined): string => (computer === undefined ? "Moving to your Chrome" : `Moving to your Chrome on ${computer}`);

/** The states of the machine (the spec's "States"); the log names each. */
export type FlowStep =
  | "start"
  | "read_page"
  | "fill_identifier"
  | "fill_password"
  | "fill_code"
  | "code"
  | "submit"
  | "ask_code"
  | "link_sent"
  | "open_link"
  | "check"
  | "wait_check"
  | "solve_check"
  | "blocked"
  | "move_device"
  | "pick_account"
  | "waiting"
  | "signed_in"
  | "needs_step"
  | "stopped";

/**
 * What may ground the absence of a way in as evidence of a sign-in: the end check only, after this errand saw the site's way in on its own site and then
 * ran a login step of its own. Anything else leaves the verdict to what the page shows (`unknown` for a whole page with no way in).
 */
export const absenceGrounded = (at: "start" | "end", seen: { readonly sawWayIn: boolean; readonly acted: boolean }): boolean =>
  at === "end" && seen.sawWayIn && seen.acted;
/** Whether a login step that just ran counts for `absenceGrounded`: only after the way in was seen, and never the probe's own opening of a menu. */
export const countsAsStep = (seen: { readonly sawWayIn: boolean; readonly probing: boolean }): boolean => seen.sawWayIn && !seen.probing;
/** Whether a start check that found the person signed out saw the way in on the errand's own site (the page it last read), not on another site it was sent to. */
export const wayInSeenAtStart = (result: string, lastUrl: string | undefined, site: string): boolean =>
  result === "signed_out" && lastUrl !== undefined && siteOfUrl(lastUrl) === site;

/** The steps `#finish` ends an attempt at: any but a good sign-in, which only the probe's `Verified` can name. */
export type FinishStep = Exclude<FlowStep, "signed_in"> | Verified | undefined;

/** Why a move to the person's Chrome did not go, in the record's fixed words: the run is not one the person started, none of their Chrome is connected, or their Chrome would not open the address. */
export type MoveNo = "outside" | "no_chrome" | "chrome_refused";

/** What an attempt asks of the task's own browser: the move to the person's Chrome and the task's hand-over, which only the task's work object can do. */
export interface AttemptBox {
  /**
   * Goes on in the person's Chrome; true when it did. Without an errand (the default mode) it is at the page the cloud browser was turned away from, and false when it can't (no Chrome, a task
   * the person did not start). With the lab errand's site it opens that site's own landing there (never the provider's address) and answers the fixed word of why it did not (`MoveNo`).
   */
  moveDevice(page: Observation, errand?: { readonly site: string }): Promise<boolean | MoveNo>;
  /** The task asks the person to take over: its devices show the card until they answer. */
  handOver(): void;
  /**
   * The attempt needs the person now (`wanted`: a code only they have, a question only they answer, a request no device can answer) or is back at work, for a task that holds its
   * wait quiet while Sylo signs in by itself (`Runs.awaitSignIn`): the task shows waiting then, and running after. Told once for each change. Absent: nothing to tell.
   */
  needsPerson?(wanted: boolean, attemptId: string): void;
  /** One content-free line for the task's record of what it did (fixed words only: a stop reason and a fill step, never a value, an account or an address). */
  note?(line: string): void;
  /**
   * One line for the task's record of what the flow itself did at the page (a type, a click, a press), in the words a call of the task's own would have (lab only; `didLine`).
   * Fixed words and a control's own name, never the value typed.
   */
  did?(line: string): void;
  /** The attempt ended signed in (the one outcome that is a good sign-in; a stopped or `needs_step` attempt is not): the task's typing at that site is no longer held as a sign-in's. */
  signedIn?(): void;
}

/** What the attempts use of the sign-in requests. */
export type FlowSignIns = Pick<SignIns, "ask" | "askLink" | "acted" | "describe" | "approve" | "fillHeld" | "dropOpen" | "dropHeld"> &
  Partial<Pick<SignIns, "asksIdentifierStep" | "capExtraMs" | "mailWindow" | "podTry">>;

export interface FlowParts {
  readonly signins: FlowSignIns;
  /**
   * A host's login site by the crypto core's rule (crypto objects rule 181, `SyloKeys.loginSite`): its registrable domain, or under a host the core lists as shared
   * by unrelated customers the customer's own host. What the attempt's approval, its asks, a moved site and a kept approval are judged by (`Attempt.loginSite`);
   * undefined, or a throw, where the core names none, which is read as the host itself (never wider).
   */
  loginSite(host: string): string | undefined;
  /** The page as it is now, kept as the task's latest look; undefined when the browser couldn't say. */
  look(runId: string): Promise<string | undefined>;
  /** One of the sign-in's own calls to the task's browser (a click or a press); `lost` when it couldn't be reached. */
  own(op: string, args: { readonly [name: string]: HostArg }, runId: string, where?: Where): Promise<BrowserAnswer>;
  /** The browser the task works in now. */
  where(runId: string): Where;
  /**
   * Whether the task may not act on the page at `url` in `where` (`BrowserTasks.personOnlyAt`, the one answer the task's own commands get): in their Chrome a sign-in, consent or
   * account page, or one whose address the box wrote with the sign-in mark. The extension does not refuse such a page, so the flow asks it of each page it reads there before it
   * types, clicks, presses or fills. Asked only in their Chrome; required, so a flow wired without it does not compile.
   */
  personOnly(runId: string, where: Where, url: string, signInMark: boolean): Promise<boolean>;
  /** The task reads `text` as its next message; false once it ended. */
  tell(runId: string, text: string): Promise<boolean>;
  /** The attempt's id no longer holds the task's wait (an outcome was told). */
  released?(attemptId: string): void;
  /** Whether a full device that can answer a sign-in is connected now. */
  holders?(): boolean;
  /** Whether a full device is connected and in sync, whether or not it can answer for the Vault: with `holders` false, the stop says which of the two is missing (`no_vault_check` or `no_device`). */
  fullOnline?(): boolean;
  /**
   * Lab only: the person's own email addresses, as an open provider's account chooser needs them (`Sylo.#ownAccounts`): the primary one if any, and all of them in the order of
   * Personal Info (the n-th is `@email.n`). Absent: the chooser has no own account to pick.
   */
  ownAccounts?(runId: string): Promise<{ readonly primary: string | undefined; readonly emails: readonly string[] }>;
  /**
   * Lab only: the number of the Personal Info email that signed in to a site through a provider's chooser last (`before`), and the one that just did (`remember`): a chooser's pick
   * is the account used before at this site. Never an address. Absent: nothing is remembered.
   */
  pickMemory?: {
    before(site: string): number | undefined;
    remember(site: string, handle: number): void;
    /** The provider that signed in to `site` last time, and the one that just did. Absent: nothing is remembered. */
    providerBefore?(site: string): Provider | undefined;
    rememberProvider?(site: string, provider: Provider): void;
    /**
     * What the signed-in probe reads an account control by: the person's own name in Personal Info, and whether a label is one the site's account control showed after the
     * last verified sign-in here. `rememberLabels` keeps (as hashes, under the account's own salt) the labels of the account control that just verified. Absent: only the controls a sign-out or an
     * address names count.
     */
    accountLabels?(site: string): { readonly names: readonly string[]; readonly learned: (label: string) => boolean };
    rememberLabels?(site: string, labels: readonly string[]): void;
  };
  /**
   * Whether the person's own words for the run name `provider` as the way in (`--with`), beside `named`: `Sylo.#taskAsks` and what they said and answered yes to, never a
   * page's, a mail's or a file's. Absent: no `--with` counts.
   */
  namesProvider?(runId: string, provider: Provider): boolean;
  /** Whether the person's own words give `provider` as the way in (`namesWayIn`), which a call that carried no `--with` takes it by. */
  namesWayIn?(runId: string, provider: Provider): boolean;
  /** Lab only: the outcome's first line when the run it was for had ended and could not read it, handed to the chat's turns. */
  unheard?(runId: string, line: string): void;
  /** Whether a connected full device says what it does with a request (the `signin_hold` capability); false for an older app, whose card is the person's from the start. */
  speaks?(): boolean;
  /** The name of the computer whose Chrome the task moves to, for its live line. */
  computer?(runId: string): string | undefined;
  /** The task's update says something new (its live word changed). */
  changed?(runId: string): void;
  /** Lab: the run's attempt now waits on the person because no device could answer for the Vault, so its open request is weighed for a push again (the first weighing may have come first). */
  deviceAsked?(runId: string): void;
  /**
   * Whether a press of the machine's own commits the person to pay or sends something to anyone (the press judge's two questions, `page` the observation the press is
   * made on): only a press that comes back neither goes. Undefined when the judge could not read it, which holds the press.
   */
  judge(runId: string, press: Press, page: string): Promise<PressVerdict | undefined>;
  /** Whether `name` is the account the person's own words name for the site of `page` (the same rule as typing it would meet, `egress.ts`). */
  named(runId: string, name: string, page: string): Promise<boolean>;
  /**
   * The person's own email to type as the account on an email-only page of `page`, or undefined (`Sylo.#ownSignInEmail`): lab, the level alone deciding a sign-in, a site
   * their words name, a page their device may fill and that is no identity provider's, and an address of their own details. Asked again where the address is typed,
   * for the page as it is then; the flow keeps no address, only that one was typed. Absent, none is.
   */
  ownEmail?(runId: string, page: string): Promise<string | undefined>;
  /** The attempts kept beside the open requests, so a restart resumes them. */
  keep?: { save(kept: KeptAttempts): void; load(): KeptAttempts };
  /** The box of a task whose attempt is resumed after a restart (no work object stands for it any more): it cannot move to a Chrome, and the task is handed over already. */
  boxFor?(runId: string): AttemptBox | undefined;
  readonly log: Log;
  failed(error: unknown): void;
  now?(): number;
  later?(ms: number, run: () => void): () => void;
  settle?(ms: number): Promise<void>;
  random?(bytes: number): Uint8Array;
}

/** The kinds of field the machine fills, in the order the box's own classification is tried (password-class first, then code, then identifier). */
type Kind = FieldKind;

interface View {
  readonly text: string;
  readonly observation: Observation;
}

type Candidate = FieldCandidate;

type Queued = { readonly requestId: string; readonly result: RequestResult };

/** The sites of a request's frame and page (`#sitesOf`): the one site both are of as the attempt names sites, and the one login site both are of (crypto objects rule 181). */
interface RequestSites {
  readonly wide: string | undefined;
  readonly login: string | undefined;
}

interface Attempt {
  readonly id: string;
  readonly runId: string;
  /** The account `sylo browser fill --account` named for a sign-up. Memory only: never kept with the attempt, never logged. */
  makeAs?: string | undefined;
  site: string;
  box: AttemptBox;
  /** The account the person's own words named (checked by the task's seam): the only one this attempt signs in as, never a saved login of another. */
  as: string | undefined;
  /** The person asked for a code or a link by email: the site's own way in is pressed before any password is filled. */
  byCode: boolean;
  /** The page said the code went to their phone by text (`--texted`): a code's request opens with no mail look, and the person is asked for it at once. */
  texted: boolean;
  /**
   * Why the person is asked to type the code, while the attempt waits on them for one: the site texted it (`texted`). The task's update says so (`codeAsk`), and the
   * person's device in use draws it as a card at every level: the one thing only they can give. (`missing`, every inbox read and none held it, is the protocol's
   * other word; it is said only once the lab mode's own sign-in switch decides it, so no other mode changes.)
   */
  codeAsk: "texted" | "missing" | undefined;
  /** How many times the named account was typed in. */
  named: number;
  /** How many account rows of a provider's chooser the attempt pressed (two at most: a chooser that comes back is not pressed again). */
  picks: number;
  /**
   * The sign-in errand of this attempt: lab only, `undefined` in the default mode, where nothing below the attempt changes. It owns the site the person asked
   * for, the way in they named, the browser and the stage, and is the one gate in front of a Vault ask (`#mayAsk`).
   */
  errand: Errand | undefined;
  /** The provider word the call named with `--with`, until `namesProvider` has read the person's words for it. */
  withWord: string | undefined;
  /** The errand's per-site count of calls and work this attempt is one of. */
  ledger: Ledger | undefined;
  /** This call is past the errand's caps: it is answered with the last outcome line and does no work. */
  capped: boolean;
  /** The work of this attempt counted so far in its errand's ledger (ms). */
  counted: number;
  /** The number of the Personal Info email the chooser's pick pressed (from 1) and the site the chooser returns to, remembered for that site once the attempt signs in. Memory only. */
  pickedHandle: { readonly site: string; readonly number: number } | undefined;
  /**
   * The person's own email, as the account of an email-only page the Vault holds no login for (`ownEmail`): "pending" from the stop that asks for it until it is typed, then
   * "typed". A state only, never the address. Once typed it is not typed again in this attempt, and no saved login is asked for after it.
   */
  own: "pending" | "typed" | undefined;
  /** Lab: why the way in moved to their own email in this attempt, told once by the record's `way` line. Memory only. */
  wayAfter?: "vault_not_offered" | undefined;
  /** Lab: how many times the box said a page changed under an ask for a field's offer in this attempt: the second says the Vault way cannot fill here. Memory only. */
  offerChanged?: number | undefined;
  /**
   * Lab: the page (its place and its fields) the box gave no place for any field of, so the flow's Vault offer was refused there: the page is read as the site's entry,
   * not as a form, until its fields change. Memory only.
   */
  unfillable?: string | undefined;
  /** Lab: when the chooser's row was last pressed, and for which provider page's account list, so a chooser read again while the provider is still posting is waited on, not pressed again. Memory only. */
  pickedAt?: number | undefined;
  /** Lab: how many ways in the page offered when the errand read it last (the record's `offers`). Memory only. */
  offers?: number | undefined;
  /** Lab: the start probe read the site's page whole, with no way in and no sign of the person, and decided nothing: with no way in on the page after it, the errand ends `unknown`. Memory only. */
  startUnknown?: boolean | undefined;
  /** Lab: the attempt ended `unknown` (`unknownLine`), which its `told` line says. Memory only. */
  toldUnknown?: boolean | undefined;
  /**
   * Where the device checked the page the person's own email is for (`ownEmail`): the place (origin and path) and the identifier field's role and name, as the stop that asked for it
   * read them. The address is typed into that field of that place and nowhere else, and wiped from it again if the attempt stops with it in. In memory only (an attempt restored after a
   * restart has none, so a pending address is not typed: it stops), never the address itself.
   */
  ownFrom: { readonly place: string; readonly role: string; readonly name: string } | undefined;
  /** A saved login of this site was called wrong earlier in the task: none is filled again here. */
  barred: boolean;
  /** The kind of field the request the attempt waits on is for. */
  waitKind: Kind | undefined;
  running: boolean;
  over: boolean;
  /** The attempt was restored after a restart and has not acted since: `selfWorking` stays silent for it, so a bare wait shows (it fails closed). */
  restored: boolean;
  /** Since the person's own email was typed, the flow has pressed a control (the site's way in or its submit): a field still holding it then is the site's refusal, not a step not taken. */
  pressedSinceType: boolean;
  /** A full device answered a request of this attempt: it signs in for it, and the mail look needs no further word. */
  approved: boolean;
  /**
   * What the device's answer approved: the login site of the request it answered (crypto objects rule 181). Kept across a restart. With none (an attempt kept before
   * it was, or an answered request whose login site could not be told) the approval covers no further request: the next one asks the device again (fails closed).
   */
  approvedFor: { readonly site: string } | undefined;
  /**
   * The login site the attempt is bound to (crypto objects rule 181): that of the first request it asked the Vault for. `site` names the attempt (the errand's bound
   * site, the record, the caps); this decides. Once set, an ask, a request or a page of another login site is another site's (`#movedSite`), even under the same
   * registrable domain: `acme.zendesk.com` and `other.zendesk.com` are two sites, `www.acme.zendesk.com` is the first. Kept across a restart.
   */
  loginSite: string | undefined;
  step: FlowStep;
  word: string;
  /** Time spent working by itself; a wait on the person is not counted. */
  autoMs: number;
  clockAt: number | undefined;
  personWaiting: boolean;
  /** Lab: the attempt waits on the person because no device could answer for the Vault (`#withoutSpeaker`), so its card is pushed at every level. Memory only. */
  deviceAsk: boolean;
  /** The task was handed over to the person for this attempt (`#handOver`): the run shows it needs them until the attempt ends. Memory only. */
  handedOver: boolean;
  /** What the attempt last told its task about needing the person (`#showPerson`). Memory only. */
  personShown: boolean;
  needsSteps: number;
  /** Lab: this errand read the site's own page showing a way in (an entry, fields, or the words that a link was sent), or a fresh load at its start showed it signed out (`probe`'s `sawWayIn`). */
  sawWayIn: boolean;
  /** Lab: a login step ran (a press or a click of the flow's own, a typed name) after the errand saw the way in on its site: the other condition of absence (`probe`'s `sawWayIn`). The probe's own disclosure is not one. */
  acted: boolean;
  /** The probe is running: what it presses is a disclosure to read, not a login step. */
  probing: boolean;
  /** The plain sentence a stop gave (`stopWords`), for the line the run's final message starts with. */
  unmetWhy?: string;
  wayIns: number;
  /** Fills of a kind at a place (origin and path) that the box took, which a site that shows the same step again has refused. */
  tries: Map<string, number>;
  passwordRefused: boolean;
  /** The box's step the last fill stopped at (one of its fixed words), for the stopped attempt's one line in the task's record. */
  fillAt?: string | undefined;
  passwordFilled: boolean;
  submitted: boolean;
  /** The moves of the page under a fill, in a row. */
  moved: number;
  lost: number;
  rounds: number;
  checks: number;
  movedDevice: boolean;
  shown: string | undefined;
  request: string | undefined;
  queue: Queued[];
  hold: { requestId: string; word: SigninHold } | undefined;
  wake: (() => void) | undefined;
}

/** The field names a node line carries for the box. */
const nodeArgs = (node: ObservedNode): { readonly [name: string]: HostArg } => ({
  ref: node.ref ?? "",
  role: node.role,
  ...(node.name === undefined ? {} : { name: node.name }),
});

/**
 * The words of a sign-in that a control's name may be quoted in (lower case): a control's own words, never a person's name, a handle or a page's heading. A copy of the
 * closed set packages/loop/src/steps.ts keeps for the lines of the task's own calls; signin-flow.test.ts writes out the lines the two give.
 */
const CONTROL_WORDS: readonly string[] = Object.freeze([
  "sign",
  "log",
  "in",
  "out",
  "up",
  "continue",
  "next",
  "back",
  "submit",
  "verify",
  "menu",
  "account",
  "profile",
  "settings",
  "home",
  "close",
  "accept",
  "reject",
  "allow",
  "all",
  "cookies",
  "ok",
  "yes",
  "no",
  "not",
  "now",
  "get",
  "send",
  "link",
  "code",
  "email",
  "password",
  "without",
  "with",
  "me",
  "my",
  "your",
  "the",
  "a",
  "user",
  "dropdown",
  "open",
  "more",
  "options",
  "help",
  "dashboard",
  "save",
  "done",
  "skip",
  "later",
  "cancel",
  "reload",
  "refresh",
  "search",
]);
const MAX_DID_NAME = 40;

/** Whether `text` is made only of control words: every word, lower case with its punctuation trimmed, is in the set, and there is one at least. */
export function isControlText(text: string): boolean {
  const words = text
    .toLowerCase()
    .split(/\s+/u)
    .map((word) => word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ""))
    .filter((word) => word !== "");
  return words.length > 0 && words.every((word) => CONTROL_WORDS.includes(word));
}

/** A control as a task's own call says it in a sign-in run: its name in quotes when the name is made of control words, else by its role. */
export function controlWords(role: string, name: string | undefined): string {
  const one = (name ?? "").replace(/\s+/gu, " ").trim();
  if (one === "") {
    return `the ${role}`;
  }
  return isControlText(one) && !one.includes("@") ? `“${one.length > MAX_DID_NAME ? `${one.slice(0, MAX_DID_NAME - 1)}…` : one}”` : `a ${role}`;
}

/**
 * The one line the record gets for what the flow itself did at the page (lab only), in the words a call of the task's own would have: `Typed into “Email”`,
 * `Clicked “Continue with email”`, `Pressed Enter`. A field whose name is empty, holds an @ or holds the typed value is "the email field": the line never holds the value.
 */
export function didLine(op: "type" | "click" | "press", node: { readonly role: string; readonly name?: string | undefined }, typed?: string): string {
  if (op === "press") {
    return "Pressed Enter";
  }
  if (op === "click") {
    return `Clicked ${controlWords(node.role, node.name)}`;
  }
  const name = (node.name ?? "").trim();
  const safe = name === "" || name.includes("@") || (typed !== undefined && typed !== "" && name.toLowerCase().includes(typed.toLowerCase()));
  return `Typed into ${safe ? "the email field" : controlWords(node.role, name)}`;
}

// The site's own ways to ask for a code or a link by email: never another company's button.
const OTHER_COMPANY = /\b(?:google|apple|microsoft|facebook|meta|discord|github|twitter|linkedin|amazon|yahoo|slack|okta|sso|single sign)\b/iu;
const WAY_IN =
  /without (?:a )?password|passwordless|(?:email|send)(?: me)? (?:a |an |the |my )?(?:one[- ]time |login |sign[- ]?in |verification |magic )?(?:code|passcode)|(?:email|send)(?: me)? (?:a |an |the |my )?(?:login |sign[- ]?in |magic )link|(?:get|use|receive) (?:a |an |the )?(?:one[- ]time |login |sign[- ]?in |verification |magic )?(?:code|passcode)|(?:get|use) (?:a |an |the )?(?:login |sign[- ]?in |magic )link|(?:sign|log)[ -]?in with (?:an? )?(?:email|e-mail|code|link)|continue with (?:e-?mail|a code|a link)|use (?:a )?(?:code|link) instead/iu;
/** A passwordless step's own send button, which is its submit once the account is in ("Get link", "Send code"); only on a page that says it is passwordless (`PASSWORDLESS`). */
const STEP_SEND =
  /^(?:(?:get|send)(?: me)?(?: a| an| the| my)? ?(?:(?:login|sign[- ]?in|magic|one[- ]time) )?(?:link|code)|email me (?:a |the |my )?(?:link|code))\s*[.!]?$/iu;
const PASSWORDLESS =
  /without (?:a )?password|passwordless|(?:get|send)s? (?:you )?an? (?:login |sign[- ]?in |magic )?(?:link|code) (?:sent )?(?:to|by) (?:your )?e-?mail/iu;
/** What a signed-out sign-in step says somewhere on it, and what only a page after sign-in does (a way in is pressed on the first kind only). */
const SIGN_IN_CUE =
  /sign[- ]?in|log[- ]?in|password|passcode|verification|one-time|email me|e-?mail address|welcome back|continue with e-?mail|link sent to your e-?mail/iu;
/** A way-in button that only reveals the email form and sends no mail. */
const REVEALS_EMAIL = /^(?:continue|sign[ -]?in|log[ -]?in) with (?:an? )?e-?mail\b/iu;
/** A text field named for a search or a filter is never a sign-in field, whatever the box marks. */
const SEARCH_NAME = /search|filter|find|query/iu;
const SUBMIT = /^(?:continue|next|sign[ -]?in|log[ -]?in|login|submit|verify)\b/iu;
const PASSKEY = /passkey|security key|face id|touch id|windows hello|fingerprint/iu;
/**
 * A page's words that say its code went to a phone by text: "texted", "sent you an SMS", "a code sent to your phone", "a code was sent via SMS". Each needs the
 * code to be sent already, so an offer ("Text me a code", "Get a code by text instead") is never one. Every part is bounded, so no page text can make it slow.
 */
const TEXTED =
  /\btexted\b|\bsent (?:you )?(?:an? )?(?:sms|text(?: message)?)\b|\bsent (?:you )?(?:a |an |the |your )?(?:[\w-]{1,20} )?(?:code|message) (?:by|via) (?:text|sms)\b|\bsent (?:a |the |your )?(?:[\w-]{1,20} )?code to (?:your )?(?:phone|mobile|cell)\b|\bcode (?:was |has been |we )?sent (?:to (?:your )?(?:phone|mobile|cell)|(?:by|via) (?:text|sms))\b/iu;
/** A phone number as a page masks it: "(•••) •••-4417", "+1 *** *** 4417", "xxx-xxx-4417", "ending in 4417". Linear on any run of mask characters (#2819). */
const MASKED_PHONE = /[•*·x]{2,}(?:[\s().-]+[•*·x]{2,})+[\s().-]*\d{2,4}\b|\bending in \d{2,4}\b/iu;
/** An offer of another way, never a word that something was sent: "Or send a text instead", "Get a code by text", "Text me". */
const OFFER = /\binstead\b|^\s*(?:or|send|get|text me|use|try)\b/iu;
/** Whether the page says its code went to the person's phone by text, and names no email it went to. */
export function saysTexted(observation: Observation): boolean {
  const words = observation.nodes.map(nameOf).filter((each) => each !== "" && each.length <= 400);
  if (words.some((each) => /@|\be-?mail(?:ed)?\b|\binbox\b/iu.test(each) && /\b(?:sent|code|link)\b/iu.test(each))) {
    return false;
  }
  return words.some((each) => !OFFER.test(each) && (TEXTED.test(each) || (MASKED_PHONE.test(each) && /\b(?:sent|texted)\b/iu.test(each))));
}
const ERROR_TEXT = /incorrect|invalid|wrong|doesn.?t match|not recognized|not recognised|couldn.?t find|no account|try again|too many|locked/iu;
/** Whether the page shows the site's own alert with words of a refusal. */
const alertsError = (page: Observation): boolean => page.nodes.some((node) => node.role === "alert" && ERROR_TEXT.test(nameOf(node)));
/** The words of a lockout or a spent number of tries, which a page after a refused sign-in shows in place of its form. */
const LOCKED_TEXT =
  /too many (?:attempts|tries|sign[- ]?in|log[- ]?in|failed)|(?:account|sign[- ]?in) (?:is |has been |was )?(?:temporarily )?(?:locked|suspended|disabled)|try again (?:in|later)|incorrect|invalid (?:email|username|password|credentials|login)/iu;
/** The longest heading or line a lockout is read from: the site's own short notice, never a paragraph of the page's content. */
const SHORT_LINE = 160;
/** How many nodes from the sign-in form a plain line of text may stand and still be read as the form's own error. */
const NEAR_FORM = 3;
/**
 * Whether the page says the sign-in was refused: its alert or status with words of a refusal, or a plain line of text with them standing within `NEAR_FORM` nodes of the form (a field, or
 * the site's own submit or sign-in control). Text anywhere else is the page's content, which the broad words would misread.
 */
function refusedOnPage(page: Observation): boolean {
  if (page.nodes.some((node) => (node.role === "alert" || node.role === "status") && ERROR_TEXT.test(nameOf(node)))) {
    return true;
  }
  // (a page with nothing to fill that says, in a short heading or line of its own, that the account is locked or the tries are spent: no signed-in page shows that with no sign-out)
  if (
    !page.nodes.some((node) => SIGNED_IN_CUE.test(nameOf(node))) &&
    page.nodes.some((node) => (node.role === "heading" || node.role === "text") && nameOf(node).length <= SHORT_LINE && LOCKED_TEXT.test(nameOf(node)))
  ) {
    return true;
  }
  const form = page.nodes.flatMap((node, at) => (FIELD_ROLES.has(node.role) || presses(node, SUBMIT) || presses(node, ENTRY_WORDS) ? [at] : []));
  return page.nodes.some((node, at) => node.role === "text" && ERROR_TEXT.test(nameOf(node)) && form.some((each) => Math.abs(each - at) <= NEAR_FORM));
}
/**
 * The words of a page that waits on the person's phone or device after a submit: a push to approve, a "verify it's you". Read only from a heading, a status or a short line of text, never a
 * button or a link ("Approve" on a signed-in page's list) or a paragraph of the page's content; the broad words of a sign-in ("password", "log in", "verification") are not read here, since a
 * signed-in page shows them as often ("Login & security", "Password last changed").
 */
const PUSH_CUE =
  /\btap (?:yes|approve)\b|check your (?:phone|device)|(?:verify|confirm) (?:it'?s|that it'?s) (?:really )?you|approve (?:the |this )?(?:sign[- ]?in|log[- ]?in|request|notification)|waiting for (?:your )?approval/iu;
/** The site's own sign-in control by its whole name ("Sign in", "Log in"): never a signed-in page's "Login & security" or "Sign in & security". */
const ENTRY_ONLY = /^(?:sign[ -]?in|log[ -]?in|sign[ -]?up or log[ -]?in)[.!]?$/iu;
/**
 * Whether a page with nothing to fill after a submit still asks for a step (the default mode's end): a heading, status or short line of it says it waits on a push approval or a "verify
 * it's you", or it shows the site's own sign-in control by its whole name, and it shows no sign-out control. Anything else after a submit is read as signed in, as it always was.
 */
function stillAsks(page: Observation): boolean {
  if (page.nodes.some((node) => SIGNED_IN_CUE.test(nameOf(node)))) {
    return false;
  }
  return page.nodes.some(
    (node) =>
      presses(node, ENTRY_ONLY) ||
      ((node.role === "heading" || node.role === "status" || node.role === "text") && nameOf(node).length <= SHORT_LINE && PUSH_CUE.test(nameOf(node))),
  );
}
/** The box's codes for a field that is no longer the one the offer named: the page moved under the fill. */
const STEP_OF: Readonly<Record<Kind, FlowStep>> = Object.freeze({ password: "fill_password", code: "code", identifier: "fill_identifier" });
const MOVED: readonly string[] = Object.freeze(["changed", "not_found", "stale_ref"]);

const pathOf = (url: string): string => (URL.canParse(url) ? new URL(url).pathname : "");
const addressOf = (url: string): string => url.split("#", 1)[0] ?? url;
/**
 * The page read as the site's entry, once the box gave no place for any of its fields: the fields are out, and so is every button after the first of them, which is that form's own submit
 * ("Login" beside a password field the box will not fill), never the site's way to the form. A sign-in entry before the fields or a link is the site's.
 */
function entryView(page: Observation): Observation {
  let afterField = false;
  return {
    ...page,
    nodes: page.nodes.filter((node) => {
      if (FIELD_ROLES.has(node.role)) {
        afterField = true;
        return false;
      }
      return !(afterField && node.role === "button");
    }),
  };
}
/** The page's place and the fields it shows: what an unfillable page is told from the same address showing a form after a press (`Attempt.unfillable`). */
const unfillableKey = (page: Observation): string => `${placeOf(page.url)} ${fieldsSignature(page)}`;
/** The place of a page for what is typed on it: its origin and path, with no query or fragment, which a site changes as its step goes on. */
const placeOf = (url: string): string => (URL.canParse(url) ? `${new URL(url).origin}${new URL(url).pathname}` : url);
const hostOf = (url: string): string | undefined => (URL.canParse(url) ? new URL(url).hostname : undefined);
const siteOfUrl = (url: string | undefined): string | undefined => {
  const host = url === undefined ? undefined : hostOf(url);
  return host === undefined ? undefined : (siteOfHost(host) ?? host);
};
/** The site a provider's page returns to (its `redirect_uri`, or the one inside its `continue`), by registrable domain; undefined when it names none. The page's address only. */
function returnSiteOf(url: string, depth = 0): string | undefined {
  if (depth > 2 || !URL.canParse(url)) {
    return undefined;
  }
  const { searchParams } = new URL(url);
  // Only the page's own top-level `redirect_uri`, and only when every value of it names one site.
  const backs = searchParams.getAll("redirect_uri");
  if (backs.length > 0) {
    const sites = new Set(backs.map(siteOfUrl));
    const [only] = [...sites];
    return sites.size === 1 ? only : undefined;
  }
  // A `continue` is followed only when it is the provider's own, on the provider's host: a site's address inside it is never read for a return site.
  const nexts = searchParams.getAll("continue");
  const [next] = nexts;
  if (nexts.length !== 1 || next === undefined || !URL.canParse(next) || !isIdentityHost(new URL(next).hostname)) {
    return undefined;
  }
  return returnSiteOf(next, depth + 1);
}

/** The words of a page that say the site took a submit and sent a code or a link: a line that says so, which a site shows beside the same field when it takes the step in place. */
const SENT_TEXT = /\b(?:sent|emailed|texted)\b|check your (?:e-?mail|inbox|phone|messages)/iu;
/** A line's words with its numbers taken out: a countdown or a clock that ticks between two reads is the same line. */
const steady = (words: string): string => words.replace(/\d+/gu, "#");
/** The lines of a page (by role and steady words) that match: what a read after the Enter is told from the read before by. */
const linesOf = (observation: Observation, match: (node: ObservedNode) => boolean): Set<string> =>
  new Set(observation.nodes.filter(match).map((node) => `${node.role} ${steady(nameOf(node))}`));
const errorLine = (node: ObservedNode): boolean => (node.role === "alert" || node.role === "status") && ERROR_TEXT.test(nameOf(node));
const sentLine = (node: ObservedNode): boolean =>
  !FIELD_ROLES.has(node.role) && node.role !== "button" && node.role !== "link" && (LINK_SENT.test(nameOf(node)) || SENT_TEXT.test(nameOf(node)));

/**
 * Whether a page took a submit in place, by the signals of it only: its own submit is now disabled or gone, or a new alert or status of a refusal, or a new line that says a code or a link
 * was sent. An alert or a line it showed before is no answer to this one, and the rest of its words (a "Resend code in 42s" that ticks, a clock, a rotating hint) are never read: a page
 * that only changed them did nothing with the Enter, and its own button is pressed.
 */
function tookInPlace(before: Observation, after: Observation): boolean {
  if (submitButton(before) !== undefined && submitButton(after) === undefined) {
    return true;
  }
  const isNew = (match: (node: ObservedNode) => boolean): boolean => {
    const was = linesOf(before, match);
    return [...linesOf(after, match)].some((line) => !was.has(line));
  };
  return isNew(errorLine) || isNew(sentLine);
}

/** What a page's fields look like to the machine: when this changes after a submit, the page went on. */
function fieldsSignature(observation: Observation): string {
  return JSON.stringify(
    observation.nodes.filter((node) => node.ref !== undefined && FIELD_ROLES.has(node.role)).map((node) => [node.role, node.name ?? "", kindOf(node) ?? ""]),
  );
}

/** A button or link of the page that asks the site for a code or a link by email, never another company's. */
function wayIn(observation: Observation): ObservedNode | undefined {
  // Only on a signed-out sign-in step of the page: never one that shows a way to sign out, and never one that says nothing of signing in.
  const words = observation.nodes.map(nameOf);
  const passwordless = isPasswordlessStep(observation);
  if (words.some((word) => SIGNED_IN_CUE.test(word)) || !(passwordless || words.some((word) => SIGN_IN_CUE.test(word)))) {
    return undefined;
  }
  return observation.nodes.find(
    (node) =>
      node.ref !== undefined &&
      (node.role === "button" || node.role === "link") &&
      !node.states.includes("disabled") &&
      (WAY_IN.test(nameOf(node)) || (passwordless && STEP_SEND.test(nameOf(node)))) &&
      !OTHER_COMPANY.test(nameOf(node)),
  );
}

/**
 * Whether the page's step says it is the site's passwordless one: its address, or a heading or other words of it (not a button or link, which only offer to go to such a
 * step). "Get link" is a way in only on such a step, never on a page that offers it for sharing.
 */
const isPasswordlessStep = (observation: Observation): boolean =>
  PASSWORDLESS.test(pathOf(observation.url)) ||
  observation.nodes.some((node) => node.role !== "button" && node.role !== "link" && PASSWORDLESS.test(nameOf(node)));

/** The sign-in form's own submit; on a passwordless step also its own send button ("Get link"), which is the step's submit once the account is in. */
function submitButton(observation: Observation): ObservedNode | undefined {
  const button = (match: RegExp, ways: boolean) =>
    observation.nodes.find(
      (node) =>
        node.ref !== undefined &&
        node.role === "button" &&
        !node.states.includes("disabled") &&
        match.test(nameOf(node)) &&
        !OTHER_COMPANY.test(nameOf(node)) &&
        (ways || !WAY_IN.test(nameOf(node))),
    );
  return button(SUBMIT, false) ?? (isPasswordlessStep(observation) ? button(STEP_SEND, true) : undefined);
}

const wordsOf = (observation: Observation): string[] => observation.nodes.map((node) => nameOf(node));
/** The box of an attempt resumed with no work object of its task: no move to a Chrome, and the task is handed over already. */
const RESUMED_BOX: AttemptBox = Object.freeze({ moveDevice: async () => false, handOver: () => undefined });
const wrongKey = (runId: string, site: string): string => `${runId}\u0000${site}`;
/** The login sites an attempt keeps across a restart: the one its tap approved and the one it is bound to, each only when it has one. */
const keptSites = (attempt: Attempt): Pick<KeptAttempt, "approvedSite" | "loginSite"> => ({
  ...(attempt.approvedFor === undefined ? {} : { approvedSite: attempt.approvedFor.site }),
  ...(attempt.loginSite === undefined ? {} : { loginSite: attempt.loginSite }),
});
/**
 * The login sites of a kept attempt. A record kept before they were holds neither: its approval then covers no further request (`#approves`), so the next one asks the
 * device again, one extra tap once, at the upgrade; its wide `site` is never read as what the tap approved (on a shared host it is the platform's own apex).
 */
const restoredSites = (kept: KeptAttempt): Pick<Attempt, "approvedFor" | "loginSite"> => ({
  approvedFor: kept.approvedSite === undefined ? undefined : { site: kept.approvedSite },
  loginSite: kept.loginSite,
});
const isFixedWord = (word: string): boolean => (Object.values(WORDS) as string[]).includes(word);

export class SignInFlows implements SignInFlowHooks {
  readonly #parts: FlowParts;
  readonly #attempts = new Map<string, Attempt>();
  /** The tasks and sites where a saved login was called wrong: none is filled again there in that task. */
  readonly #wrong = new Set<string>();
  /** The `needs_step` answers a run has had, kept across the end of an attempt that went on to another site, so the third in a run still stops it. */
  readonly #stepsOf = new Map<string, number>();
  readonly #byRun = new Map<string, Attempt>();
  /** How many times in a row each attempt read the page (`#go`): the record keeps the first and the count. */
  readonly #reads = new Map<string, number>();
  /** The last page each attempt named in the record (its kind and place), so a page is named once, not at each read. */
  readonly #pages = new Map<string, string>();
  /** The errand's calls and last outcome line for each run and site (`mayStart`). */
  readonly #ledgers = new Map<string, Ledger>();
  /** Lab: the line each run's final message starts with because its last sign-in did not end signed in (`unmetLine`), by run; at most 64. */
  readonly #unmet = new Map<string, { readonly site: string; readonly line: string }>();
  /** Lab: the sites a run's errand verified signed in (`run site`), so no later end at one marks it unmet; at most 64. */
  readonly #verifiedSites = new Set<string>();
  /** The attempt each run started last, for the ledger of the outcome it tells. */
  readonly #latest = new Map<string, Attempt>();
  /** The last stage and browser each attempt wrote in the record, so a line is written at each change only. */
  readonly #errandSeen = new Map<string, string>();
  readonly #now: () => number;
  readonly #later: (ms: number, run: () => void) => () => void;
  readonly #settle: (ms: number) => Promise<void>;

  constructor(parts: FlowParts) {
    // The outcome a run's task reads is also the errand's last line for its site (a call past the caps is answered with it) and closes the work counted against the caps; kept here so
    // every way an attempt can end is covered in one place.
    this.#parts = {
      ...parts,
      tell: async (runId, text) => {
        const latest = this.#latest.get(runId);
        if (latest?.ledger !== undefined) {
          latest.ledger.last = text;
          const used = this.#usedMs(latest);
          latest.ledger.ms += used - latest.counted;
          latest.counted = used;
        }
        return await parts.tell(runId, text);
      },
    };
    this.#now = parts.now ?? ((): number => Date.now());
    this.#later =
      parts.later ??
      ((ms, run) => {
        const timer = setTimeout(run, ms);
        return () => clearTimeout(timer);
      });
    this.#settle = parts.settle ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  /**
   * `sylo browser signin`, `fill` and a refused typing call at a sign-in field all come here: the run's attempt for the site the task's page is on starts (or goes on
   * after a `needs_step`), and the task is told what comes of it as its next message. The id is what the task's wait is kept under.
   */
  start(input: {
    readonly runId: string;
    readonly page: string | undefined;
    readonly as?: string | undefined;
    readonly byCode?: boolean | undefined;
    readonly texted?: boolean | undefined;
    /** `sylo browser fill --account`: the account a login made for a sign-up holds. Kept in memory only, never in the attempt's record. */
    readonly account?: string | undefined;
    /** `sylo browser signin --site`: the site the person asked to be signed in to (its registrable domain), how the person's words bound it, and the `--with` word. Absent: today's meaning (the page's site). */
    readonly errand?: ErrandStart;
    readonly box: AttemptBox;
  }): { readonly attemptId: string } {
    this.#requireErrand(input.errand);
    const site = this.#siteOfStart(input.errand) ?? siteOfUrl(input.page) ?? "the site";
    let attempt = this.#byRun.get(input.runId);
    if (attempt !== undefined && attempt.site !== site && site !== "the site") {
      this.cancel(input.runId);
      attempt = undefined;
    }
    if (attempt === undefined) {
      attempt = this.#newAttempt(input.runId, site, input.box, input.errand);
    } else {
      attempt.box = input.box;
      // The task calls again for an attempt that is still going: the hold it makes now is told afresh whether the person is wanted (`#showPerson`).
      attempt.personShown = false;
      this.#showPerson(attempt);
    }
    attempt.as = input.as ?? attempt.as;
    if (input.as !== undefined) {
      // (an account the person named always wins over their own email)
      attempt.own = undefined;
    }
    attempt.byCode ||= input.byCode === true;
    attempt.makeAs = input.account ?? attempt.makeAs;
    attempt.texted ||= input.texted === true;
    if (!attempt.running) {
      // Nothing waits on the person for a sign-in, so no hand-over is made for a device that says nothing of its requests: the attempt goes on, stopping `no_device` if a
      // request needs a device that cannot answer (`#request`).
      attempt.running = true;
      attempt.clockAt = this.#now();
      const going = attempt;
      queueMicrotask(() => {
        void this.#run(going).catch((error: unknown) => {
          this.#parts.failed(error);
          void this.#stop(going, "timed_out", "error");
        });
      });
    }
    this.#keep();
    return { attemptId: attempt.id };
  }

  #newAttempt(runId: string, site: string, box: AttemptBox, asked?: ErrandStart): Attempt {
    const random = this.#parts.random ?? ((bytes: number) => crypto.getRandomValues(new Uint8Array(bytes)));
    const attempt: Attempt = {
      id: encodeBase64url(random(16)),
      runId,
      site,
      box,
      as: undefined,
      byCode: false,
      texted: false,
      codeAsk: undefined,
      named: 0,
      picks: 0,
      errand: undefined,
      withWord: undefined,
      ledger: undefined,
      capped: false,
      counted: 0,
      pickedHandle: undefined,
      own: undefined,
      ownFrom: undefined,
      barred: this.#wrong.has(wrongKey(runId, site)),
      waitKind: undefined,
      running: false,
      over: false,
      restored: false,
      pressedSinceType: false,
      approved: false,
      approvedFor: undefined,
      loginSite: undefined,
      step: "start",
      word: WORDS.working,
      autoMs: 0,
      clockAt: undefined,
      personWaiting: false,
      deviceAsk: false,
      handedOver: false,
      personShown: false,
      needsSteps: this.#stepsOf.get(runId) ?? 0,
      sawWayIn: false,
      acted: false,
      probing: false,
      wayIns: 0,
      tries: new Map(),
      passwordRefused: false,
      passwordFilled: false,
      submitted: false,
      moved: 0,
      lost: 0,
      rounds: 0,
      checks: 0,
      movedDevice: false,
      shown: undefined,
      request: undefined,
      queue: [],
      hold: undefined,
      wake: undefined,
    };
    this.#stepsOf.delete(runId);
    this.#attempts.set(attempt.id, attempt);
    this.#byRun.set(runId, attempt);
    this.#latest.set(runId, attempt);
    this.#begin(attempt, asked);
    return attempt;
  }

  // Lab: a sign-in starts with its errand, checked before anything is registered, so a refusal leaves no attempt behind.
  #requireErrand(errand: ErrandStart | undefined): void {
    if (errand === undefined) {
      throw new Error("a lab sign-in starts with its errand");
    }
  }

  // The site a call with `--site` is for: the one their words bound wherever the errand applies, which is lab in any mode of the level; the default mode has no errand and keeps the call's own site.
  #siteOfStart(errand: ErrandStart | undefined): string | undefined {
    return errand?.site;
  }

  // Lab only: the attempt's errand, and its place in the per-site caps. Every door a sign-in comes in by (`#errandFor` of the box's tasks) hands the
  // errand its site, so no lab attempt starts without one. The default mode has none, and nothing below the attempt differs from what it was.
  #begin(attempt: Attempt, asked: ErrandStart | undefined): void {
    if (asked === undefined) {
      throw new Error("a lab sign-in starts with its errand");
    }
    const started = asked;
    const errand = newErrand({
      site: attempt.site,
      bound: started.bound,
      door: started.door,
      where: this.#parts.where(attempt.runId),
      whereFrom: started.whereFrom,
      ownBrief: started.ownBrief,
    });
    // (an attempt kept across a restart goes on at the site it was for, in the site's own steps: the keeper holds no binding, so it reads `hint`, and the errand does not begin again)
    attempt.errand = started.resumes === true ? inStage(errand, "site_steps") : errand;
    attempt.withWord = started.with;
    // (the caps hold for every call for a site in a run, with `--site` or without it)
    const key = wrongKey(attempt.runId, attempt.site);
    const ledger = this.#ledgers.get(key) ?? newLedger();
    this.#ledgers.set(key, ledger);
    attempt.capped = !mayStart(ledger);
    ledger.calls += 1;
    attempt.ledger = ledger;
    if (this.#ledgers.size > 64) {
      this.#ledgers.delete(this.#ledgers.keys().next().value as string);
    }
  }

  // ---- what the requests tell an attempt (SignInFlowHooks)

  owns(runId: string): boolean {
    return this.#byRun.has(runId);
  }

  result(runId: string, requestId: string, result: RequestResult): void {
    const attempt = this.#byRun.get(runId);
    if (attempt === undefined) {
      return;
    }
    attempt.queue.push({ requestId, result });
    attempt.wake?.();
  }

  holder(runId: string, requestId: string, word: SigninHold): void {
    const attempt = this.#byRun.get(runId);
    if (attempt === undefined) {
      return;
    }
    attempt.hold = { requestId, word };
    this.#showPerson(attempt);
    if (word.state === "answering") {
      const answered = this.#parts.signins.describe(requestId);
      const login = answered === undefined ? undefined : this.#sitesOf(answered).login;
      if (login !== undefined) {
        attempt.approvedFor = { site: login };
      }
      if (!attempt.approved) {
        attempt.approved = true;
        // (kept now: a restart after the person's tap must not ask the device for its word again)
        this.#keep();
      }
    } else if (
      !(
        word.why === "never_fill" ||
        word.why === "vault_unreadable" ||
        word.why === "no_password" ||
        word.why === "no_username" ||
        (word.why === "no_seed" && this.#parts.signins.describe(requestId)?.field === "code")
      )
    ) {
      this.#askPerson(attempt, word).catch((error: unknown) => this.#parts.failed(error));
    }
    attempt.wake?.();
  }

  /** Whether no connected full device can say what it does with a request: none connected, or none that speaks `signin_hold`. */
  #noSpeaker(): boolean {
    return this.#parts.speaks?.() === false || this.#parts.holders?.() === false;
  }

  /**
   * A device's `needs_you` that is no plain stop of `#await`'s. Two are the person's to answer, and the attempt waits for it with no clock of its own, for as long as the
   * request lasts: a day at most, or until the browser it is for closes (Sylo's own parks after about 35 minutes of waiting on them, `WAITING_TAIL_MS`):
   * `level` (a login set "Ask me first", or one kept for another page of the site, whose card the device shows) and a code texted to their phone. Any other word ends it `held`.
   */
  async #askPerson(attempt: Attempt, word: SigninHold): Promise<void> {
    if (stopAtTranscendence(word.why) !== undefined) {
      return;
    }
    if (attempt.over || attempt.hold?.word !== word) {
      // (it ended, or a later word of the device replaced this one)
      return;
    }
    const texted = attempt.codeAsk === "texted";
    if (!texted && word.why !== "level") {
      await this.#stop(attempt, "held", word.why ?? "none");
      return;
    }
    const before = attempt.word;
    const code = this.#parts.signins.describe(attempt.hold.requestId)?.field === "code";
    const asked = code ? WORDS.waitingCode : WORDS.waiting;
    this.#waitingOnPerson(attempt, texted ? WORDS.waitingTexted : asked);
    if (attempt.word !== before) {
      this.#told(attempt);
    }
  }

  /**
   * The person took the browser over, answered in words, or the task ended: the attempt ends and tells no one. Their words while the attempt had filled a saved login of
   * its site: that login is the one they may have just called wrong, so none is filled again for this task at the site.
   */
  cancel(runId: string, why?: "words"): void {
    const attempt = this.#byRun.get(runId);
    this.#stepsOf.delete(runId);
    if (attempt === undefined) {
      return;
    }
    if (why === "words" && (attempt.passwordFilled || [...attempt.tries.keys()].some((key) => key.startsWith("identifier@")))) {
      this.#wrong.add(wrongKey(runId, attempt.site));
    }
    // (the requests that told us end themselves, with the words of why they ended)
    this.#end(attempt, false);
  }

  /** The person chose Not now on a card that is not a request's (a check that stood in their Chrome too): the attempt stops, and the task is told. */
  declined(runId: string): void {
    const attempt = this.#byRun.get(runId);
    if (attempt !== undefined) {
      attempt.queue.push({ requestId: attempt.request ?? "", result: { kind: "declined" } });
      attempt.wake?.();
    }
  }

  /** The one content-free word the task's live line shows while an attempt works; none when no attempt does. */
  wordOf(runId: string): string | undefined {
    const attempt = this.#byRun.get(runId);
    return attempt === undefined || !attempt.running ? undefined : attempt.word;
  }

  /** Why the run's attempt asks the person to type a code now (`texted` or `missing`), while it waits on them for one; undefined otherwise. */
  codeAskOf(runId: string): "texted" | "missing" | undefined {
    const attempt = this.#byRun.get(runId);
    return attempt === undefined || !attempt.running || !attempt.personWaiting || attempt.waitKind !== "code" ? undefined : attempt.codeAsk;
  }

  /** Whether an attempt of the run works now: the task waits on the person's devices, which a request has not opened yet (the update says it waits on the Vault). */
  working(runId: string): boolean {
    return this.#byRun.get(runId)?.running === true;
  }

  /** Whether the run's attempt waits on the person because no device could answer for the Vault (lab): `signinPush` then pushes its request at Transcendence too. */
  deviceAskOf(runId: string): boolean {
    const attempt = this.#byRun.get(runId);
    return attempt?.running === true && !attempt.over && attempt.deviceAsk && attempt.personWaiting;
  }

  /** Whether the task's wait is kept under this id: an attempt that works. */
  holds(attemptId: string): boolean {
    return this.#attempts.get(attemptId)?.running === true;
  }

  /**
   * The one word a client is shown for a run whose attempt works by itself, or undefined when anything else holds (docs/specs/commands/changes/signin-self-quiet-lab.md), for the run's
   * own attempt, which works and has not ended, that is not restored after a restart, that waits on no one (not on a card or a hand-over, not for a code texted or missing, not on a device that says the level wants the person,
   * not between a `needs_step` and the task's next call). Computed from the attempt alone, keyed by the run: nothing a page, the task or another run says can make it true. The
   * word is always one of `WORDS` that is not a wait. The edge's outbound run frames, its presence, its Chrome sessions and its stills all read this and nothing else.
   */
  selfWorking(runId: string): string | undefined {
    const attempt = this.#byRun.get(runId);
    if (
      attempt === undefined ||
      !attempt.running ||
      attempt.over ||
      attempt.restored ||
      attempt.personWaiting ||
      attempt.texted ||
      attempt.codeAsk !== undefined ||
      attempt.step === "needs_step" ||
      attempt.step === "waiting" ||
      attempt.step === "stopped"
    ) {
      return undefined;
    }
    return isFixedWord(attempt.word) && !WAITING_WORDS.includes(attempt.word) ? attempt.word : undefined;
  }

  // ---- the machine

  /** One line of the record for the attempt: its run's tag and the attempt's short id come with it. */
  #record(attempt: Attempt, fields: SigninFields): void {
    logSignin(this.#parts.log, attempt.runId, { ...fields, attempt: attempt.id.slice(0, 8) });
  }

  #go(attempt: Attempt, step: FlowStep, why?: string, extra?: SigninFields): void {
    attempt.step = step;
    // (a login step of the flow's own that the box's press and click do not carry: a name, a password or a code filled, the emailed link opened, a provider's account picked)
    if (step === "fill_identifier" || step === "fill_password" || step === "fill_code" || step === "open_link" || step === "pick_account") {
      this.#stepRan(attempt);
    }
    this.#showPerson(attempt);
    // The page is read every second or so: the record keeps the first read of a streak and, when another step follows, how many there were.
    const reads = this.#reads.get(attempt.id) ?? 0;
    if (step === "read_page") {
      this.#reads.set(attempt.id, reads + 1);
      if (reads > 0) {
        if ((reads + 1) % 50 === 0) {
          this.#record(attempt, { step: "read_page", n: reads + 1 });
        }
        this.#keep();
        return;
      }
    } else if (reads > 0) {
      this.#reads.delete(attempt.id);
      if (reads > 1) {
        logSignin(this.#parts.log, attempt.runId, { step: "read_page_end", n: reads });
      }
    }
    this.#record(attempt, { ...extra, step, ...(why === undefined ? {} : { why }) });
    this.#keep();
  }

  #say(attempt: Attempt, word: string): void {
    const changed = attempt.word !== word;
    attempt.word = word;
    if (changed && !attempt.personWaiting) {
      // (a run that works by itself shows the attempt's word as its label, so a new word is a new frame; a wait on the person tells its own)
      this.#told(attempt);
    }
  }

  // The clock of the automatic part runs while the attempt works and stands while it waits on the person.
  #usedMs(attempt: Attempt): number {
    return attempt.autoMs + (attempt.clockAt === undefined ? 0 : this.#now() - attempt.clockAt);
  }

  /** The task is told the attempt's state changed, and whether it needs the person now (`#showPerson`). */
  #told(attempt: Attempt): void {
    this.#parts.changed?.(attempt.runId);
    this.#showPerson(attempt);
  }

  /** The task asks the person to take over, and its run shows it needs them: nothing but a hand-over, a code only the person has or a question only they answer shows it so. */
  #handOver(attempt: Attempt, box: AttemptBox = attempt.box): void {
    attempt.handedOver = true;
    box.handOver();
    this.#showPerson(attempt, box);
  }

  /**
   * Whether the attempt waits on something only the person gives now: a hand-over, a code texted to them or found in no inbox, or a device's word that the level wants them.
   * Everything else is Sylo's own work. The one judge for a task that holds its wait quiet (`Runs.awaitSignIn`).
   */
  #needsPerson(attempt: Attempt): boolean {
    return attempt.handedOver || attempt.personWaiting || attempt.codeAsk !== undefined || attempt.step === "waiting";
  }

  /** Tells the task, once for each change, whether the attempt needs the person now: the only way a quiet hold turns its run to waiting and back. */
  #showPerson(attempt: Attempt, box: AttemptBox = attempt.box): void {
    if (!attempt.running || attempt.over || attempt.restored) {
      return;
    }
    const wanted = this.#needsPerson(attempt);
    if (wanted !== attempt.personShown) {
      attempt.personShown = wanted;
      box.needsPerson?.(wanted, attempt.id);
    }
  }

  #waitingOnPerson(attempt: Attempt, word: string): void {
    if (!attempt.personWaiting) {
      attempt.personWaiting = true;
      // The word goes first: the hand-over's update below carries it as its label, and a wait on the person tells no frame of its own after it (`#say`).
      attempt.word = word;
      if (attempt.clockAt !== undefined) {
        attempt.autoMs += this.#now() - attempt.clockAt;
        attempt.clockAt = undefined;
      }
      // (kept at once, so a restart resumes the wait on the person and its card, with no clock)
      this.#keep();
      this.#handOver(attempt);
      this.#told(attempt);
    }
    this.#say(attempt, word);
  }

  #backToWork(attempt: Attempt): void {
    attempt.codeAsk = undefined;
    attempt.deviceAsk = false;
    attempt.handedOver = false;
    if (attempt.personWaiting) {
      attempt.personWaiting = false;
      attempt.clockAt = this.#now();
    }
    this.#say(attempt, WORDS.working);
    this.#showPerson(attempt);
  }

  async #run(attempt: Attempt, resumed = false): Promise<void> {
    this.#go(attempt, "start");
    // Where the attempt works, once, so a record says which browser a run used. With an errand its own lines say it, at each stage change.
    this.#recordStart(attempt);
    if (attempt.errand !== undefined && (await this.#startErrand(attempt))) {
      return;
    }
    // The record's one word of the level, whose shape a reader of the log may parse.
    logSignin(this.#parts.log, attempt.runId, { step: "level", at: "transcendence", store: "none" });
    if (resumed && (await this.#resume(attempt)) === "done") {
      return;
    }
    while (!attempt.over) {
      attempt.rounds += 1;
      if (attempt.rounds > MAX_ROUNDS) {
        // (the page went on and on, never what Sylo waited on: no answer in time is the wrong reason)
        await this.#stop(attempt, "too_many_pages", "rounds");
        return;
      }
      if (this.#overCap(attempt)) {
        await this.#stop(attempt, "timed_out", "cap");
        return;
      }
      const view = await this.#read(attempt);
      if (attempt.over) {
        return;
      }
      if (view === undefined) {
        await this.#stop(attempt, "timed_out", "look");
        return;
      }
      const next = await this.#round(attempt, view);
      if (next === "done") {
        return;
      }
    }
  }

  // The attempt has read the page too often, or worked by itself too long (a wait on the person is not counted).
  #overCap(attempt: Attempt): boolean {
    return (
      attempt.rounds > MAX_ROUNDS || (!attempt.personWaiting && this.#usedMs(attempt) > AUTO_CAP_MS + (this.#parts.signins.capExtraMs?.(attempt.runId) ?? 0))
    );
  }

  // The default mode has no errand: the one line of where the attempt works, as it always was.
  #recordStart(attempt: Attempt): void {
    if (attempt.errand === undefined) {
      this.#record(attempt, { step: "errand", where: this.#parts.where(attempt.runId), via: "unknown", site_bound: "no", stage: "attempt" });
    }
  }

  // The errand's first words (lab): the way in the person named, if their own words name it, and the first line of the record. True: the attempt ended here (a call past the caps is answered
  // with the last line).
  async #startErrand(attempt: Attempt): Promise<boolean> {
    let errand = attempt.errand;
    if (errand === undefined) {
      return false;
    }
    // The way in is read from the person's own words, whether or not `--with` came (a model that left it out must not lose it); never from a page.
    const mentioned = PROVIDERS.filter((each) => this.#parts.namesProvider?.(attempt.runId, each) === true);
    const givenWay = PROVIDERS.filter((each) => this.#parts.namesWayIn?.(attempt.runId, each) === true);
    const via = viaOf(errand.site, mentioned, givenWay, attempt.withWord);
    if (via !== undefined) {
      errand = { ...errand, via };
    }
    if (attempt.capped) {
      attempt.errand = errand;
      this.#writeErrand(attempt);
      // (a stop a retry cannot change answers with its own line, as the caps answer with the last)
      await this.#finish(attempt, attempt.ledger?.terminal ?? attempt.ledger?.last ?? cappedLine(attempt.site), undefined);
      return true;
    }
    attempt.errand = errand;
    this.#writeErrand(attempt);
    return false;
  }

  // The errand's line of the record: where it works, the way in named, how the site was bound and the stage; once at each change of the stage or the browser.
  #writeErrand(attempt: Attempt): void {
    const errand = attempt.errand;
    if (errand === undefined) {
      return;
    }
    const key = `${errand.stage} ${errand.where} ${errand.bound}`;
    if (this.#errandSeen.get(attempt.id) === key) {
      return;
    }
    this.#errandSeen.set(attempt.id, key);
    this.#record(attempt, {
      step: "errand",
      where: errand.where,
      via: errand.via ?? "none",
      site_bound: errand.bound,
      ...(errand.door === undefined ? {} : { door: errand.door }),
      ...(errand.ownBrief === undefined ? {} : { own_brief: errand.ownBrief ? "yes" : "no" }),
      where_from: errand.whereFrom,
      stage: errand.stage,
    });
  }

  // The errand moved on: the record says the stage, and the way in once it is decided.
  #setErrand(attempt: Attempt, errand: Errand): void {
    const was = attempt.errand;
    attempt.errand = errand;
    this.#writeErrand(attempt);
    if (errand.way !== undefined && errand.way !== was?.way) {
      this.#record(attempt, {
        step: "way",
        pick: errand.way,
        ...(errand.way === "own_email" && attempt.wayAfter !== undefined ? { after: attempt.wayAfter } : {}),
        ...(attempt.offers === undefined ? {} : { offers: attempt.offers }),
      });
      attempt.wayAfter = undefined;
    }
  }

  // One look at the page and what the machine does of it: "again" reads it anew, "done" the attempt has told its task and is over (or idle).
  async #round(attempt: Attempt, view: View): Promise<"again" | "done"> {
    const page = view.observation;
    if (!/^https?:/iu.test(page.url)) {
      return await this.#needsStep(attempt);
    }
    // A sign-in is made only at an `https` address; the person's own never-fill sites are kept on their devices.
    if (!isHttps(page.url)) {
      await this.#stop(attempt, "no_way_in", "site");
      return "done";
    }
    this.#recordPage(attempt, page);
    // The attempt is of one site: a page of another (a redirect, an identity provider, a link that led elsewhere) ends it, and what was approved or held for the first
    // goes no further. The task is told so and runs `sylo browser signin` there for an attempt of its own. With an errand (lab, the level alone deciding) the site is the one the
    // person asked for and is never reset from a page; the pages of an identity provider are stages of the errand, so only a page that is neither ends the attempt.
    const owned = attempt.errand !== undefined;
    if (!(await this.#onTheSite(attempt, page, owned))) {
      return "done";
    }
    // In their Chrome the extension no longer refuses a sign-in or consent page: the page the task may not act on is the person's, as for the task's own commands, and a
    // plain stop. Nothing is typed, clicked, pressed or filled.
    if (await this.#stopIfClosed(attempt, page)) {
      return "done";
    }
    const standing = standingOf(page, attempt.shown === undefined ? {} : { shown: attempt.shown });
    if (page.nodes.length > 0) {
      attempt.shown = page.url;
    }
    if (standing === "block") {
      return await this.#blocked(attempt, page);
    }
    if (standing === "check") {
      return await this.#check(attempt);
    }
    if (standing === "blank") {
      await this.#settle(CHECK_POLL_MS);
      return "again";
    }
    if (owned && attempt.errand !== undefined) {
      return await this.#errandRound(attempt, view, attempt.errand, standing);
    }
    return await this.#withFields(attempt, view, candidates(page, attempt.submitted));
  }

  // Whether the page is one this attempt goes on at: its own site, or (with an errand) an identity provider's page. False: the attempt ended with `#movedSite`.
  async #onTheSite(attempt: Attempt, page: Observation, owned: boolean): Promise<boolean> {
    const site = siteOfUrl(page.url);
    if (attempt.site === "the site" && site !== undefined) {
      attempt.site = site;
      if (attempt.errand !== undefined) {
        attempt.errand = { ...attempt.errand, site };
      }
      return true;
    }
    // (its own site is also its own login site, once it is bound to one: another customer's host under a shared host is another site)
    const login = this.#loginSiteOf(page.url);
    if ((site === attempt.site && this.#atLoginSite(attempt, login)) || (owned && atProviderHost(page.url))) {
      return true;
    }
    // (an errand that has not begun is for the site their words bound, and loads it itself: the page the call left open is the call's, not a page it moved to)
    if (owned && attempt.errand?.stage === "verify_start") {
      return true;
    }
    await this.#movedSite(attempt, site === attempt.site ? login : site);
    return false;
  }

  // The page's kind in the record, once per page: what the flow reads it as by its host and its content (`pageKind`), never its words.
  #recordPage(attempt: Attempt, page: Observation): void {
    const kind = this.#kindOf(attempt, page, attempt.errand?.site, {
      standing: standingOf(page, attempt.shown === undefined ? {} : { shown: attempt.shown }),
      submitted: attempt.submitted,
    });
    if (attempt.errand !== undefined && (kind === "site_entry" || kind === "site_fields" || kind === "site_link_sent")) {
      attempt.sawWayIn = true;
    }
    const key = `${kind} ${placeOf(page.url)}`;
    if (this.#pages.get(attempt.id) !== key) {
      this.#pages.set(attempt.id, key);
      this.#record(attempt, { step: "page", kind });
    }
  }

  // The page's kind for the errand. A page the box gave no place for any field of (`attempt.unfillable`, until its place or its fields change) is read without them: it is the site's entry, or none,
  // never a form the Vault could fill.
  #kindOf(attempt: Attempt, page: Observation, site: string | undefined, options: Parameters<typeof pageKind>[2]): PageKind {
    return pageKind(this.#entryPage(attempt, page), site, options);
  }

  // The page as the errand reads it: whole, or, when the box gave no place for its fields (`attempt.unfillable`), as the site's entry (`entryView`).
  #entryPage(attempt: Attempt, page: Observation): Observation {
    return attempt.unfillable !== undefined && attempt.unfillable === unfillableKey(page) ? entryView(page) : page;
  }

  // One round of an errand: the page's facts go to `next`, which says the one step to take; the flow does it with its own page machinery. The Vault is asked only from
  // `site_steps` and `provider_login`, and only through `#mayAsk`.
  async #errandRound(attempt: Attempt, view: View, known: Errand, standing: ReturnType<typeof standingOf>): Promise<"again" | "done"> {
    const page = view.observation;
    // (a move the attempt made by itself, to their Chrome for a block or a check, moves the errand's browser too)
    const where = this.#parts.where(attempt.runId);
    const errand = known.where === where ? known : { ...known, where };
    const identity = atProviderHost(page.url);
    const kind = this.#kindOf(attempt, page, errand.site, { standing, submitted: attempt.submitted });
    const facts: Facts = {
      kind,
      onSite: siteOfUrl(page.url) === errand.site,
      identity,
      returnSite: identity ? returnSiteOf(page.url) : undefined,
      offers: identity ? [] : providersOffered(page),
      before: this.#parts.pickMemory?.providerBefore?.(errand.site),
    };
    const { step, errand: after } = errandNext(errand, facts);
    attempt.offers = facts.offers.length;
    if (attempt.startUnknown === true) {
      if (!identity && errand.stage === "entry" && errand.entries === 0 && kind === "site_other" && facts.offers.length === 0) {
        // (the site was read whole and showed no way in and no sign of them: neither is known, and no way is asked of them on a page that offers none)
        attempt.toldUnknown = true;
        await this.#finish(attempt, unknownLine(attempt.site), undefined);
        return "done";
      }
      if (kind !== "site_other") {
        attempt.startUnknown = false;
      }
    }
    this.#setErrand(attempt, after);
    switch (step.do) {
      case "press_entry":
      case "press_provider":
      case "consent":
        return await this.#errandPress(attempt, view, step);
      case "pick":
      case "wait":
      case "move":
        return await this.#errandProvider(attempt, view, step, identity);
      default:
        return await this.#errandSite(attempt, view, step, kind);
    }
  }

  // The errand's own presses, each at the control it chose by code: the site's sign-in entry, its button for the provider, the provider's Continue for its own site.
  async #errandPress(
    attempt: Attempt,
    view: View,
    step: Extract<Step, { readonly do: "press_entry" | "press_provider" | "consent" }>,
  ): Promise<"again" | "done"> {
    const page = view.observation;
    const open = (node: ObservedNode): boolean => node.ref !== undefined && !node.states.includes("disabled");
    if (step.do === "press_entry") {
      // (a page marked unfillable is pressed as the entry it was read as: never the submit of the form the box would not fill)
      return await this.#pressOwn(
        attempt,
        view,
        this.#entryPage(attempt, page).nodes.find((node) => open(node) && presses(node, ENTRY_WORDS) && !OTHER_COMPANY.test(nameOf(node))),
        "entry",
      );
    }
    if (step.do === "press_provider") {
      // (what the provider's button does is a submit of the sign-in: the page that comes back is read as after one)
      attempt.submitted = true;
      return await this.#pressOwn(attempt, view, providerButton(page, step.provider), "provider");
    }
    this.#go(attempt, "pick_account", "consent");
    return await this.#pressOwn(
      attempt,
      view,
      page.nodes.find((node) => open(node) && presses(node, /^(?:continue|allow)\b/iu)),
      "consent",
    );
  }

  // The provider's own pages: its account list (picked by the existing order), a page still loading (read again), and a page that shows no session (their Chrome, once).
  async #errandProvider(
    attempt: Attempt,
    view: View,
    step: Extract<Step, { readonly do: "pick" | "wait" | "move" }>,
    identity: boolean,
  ): Promise<"again" | "done"> {
    if (step.do === "pick") {
      return (await this.#chooser(attempt, view)) ?? "again";
    }
    if (step.do === "wait") {
      if (identity) {
        this.#go(attempt, "pick_account", "loading");
      }
      await this.#settle(CHECK_POLL_MS);
      return "again";
    }
    const { moved, no } = await this.#moveWhy(attempt, view.observation);
    this.#record(attempt, { step: "move", why: "no_provider_session", went: moved ? "yes" : "no", ...(no === undefined ? {} : { why_no: no }) });
    if (moved && attempt.errand !== undefined) {
      this.#setErrand(attempt, movedToChrome(attempt.errand));
    }
    return "again";
  }

  // The errand's site steps (the fields, the code, the link: the flow's own machinery), the provider's own login, the verdict, and the ways it ends without them.
  async #errandSite(attempt: Attempt, view: View, step: Step, kind: PageKind): Promise<"again" | "done"> {
    const page = view.observation;
    switch (step.do) {
      case "probe":
        return await this.#errandProbe(attempt, step.at, page.url);
      case "ask_way":
        await this.#finish(attempt, askWayLine(attempt.site, step.ways), undefined);
        return "done";
      case "stop":
        if (step.why === "moved_site") {
          await this.#movedSite(attempt, siteOfUrl(page.url));
        } else if (step.why === "provider_no_session") {
          // (the provider shows no session here and the move to their Chrome did not go or is done: the Vault is never asked for a provider's login, so the stop says what to do once)
          const words = providerNoSessionWords(providerWordOf(page.url, attempt.errand));
          await this.#stop(attempt, "no_way_in", "provider_no_session", {
            words,
            line: `Sign-in stopped (no_way_in). ${words} Tell them so in one line, then end your reply.`,
          });
        } else {
          await this.#stop(attempt, "no_way_in", step.why === "provider_page" ? "pick_none" : step.why);
        }
        return "done";
      default:
        return (await this.#verifiedEnd(attempt, view, kind)) ?? (await this.#withFields(attempt, view, candidates(page, attempt.submitted)));
    }
  }

  // The verdict at the start of the errand: a fresh load of the site (`#verify`); only a `Verified` ends the sign-in as signed in, anything else goes on with the entry.
  async #errandProbe(attempt: Attempt, at: "start" | "end", landing: string): Promise<"again" | "done"> {
    const probed = await this.#verify(attempt, at, landing);
    if (attempt.over) {
      return "done";
    }
    if (isVerified(probed.verdict)) {
      await this.#finish(attempt, at === "start" ? alreadyLine(attempt.site) : verifiedLine(attempt.site), probed.verdict);
      return "done";
    }
    if (at === "start") {
      await this.#backToLanding(attempt, landing);
    }
    return "again";
  }

  // The start probe loads the site's root, not the page itself, when that page's path is a sign-in step (`landingOf`): the tab is sent back to the page the attempt began on, when that is the
  // site's own sign-in page that is safe to load again (`isSignInPage`: never a sign-out, a callback or a one-time link), so the flow's next read, and its offer to the box, are of the
  // sign-in page it was given and never of a root whose only field is a search box.
  async #backToLanding(attempt: Attempt, landing: string): Promise<void> {
    if (attempt.over || !isSignInPage(attempt.site, landing)) {
      return;
    }
    await this.#bounded(ACT_MS, () => this.#parts.own("open", { url: new URL(landing).href }, attempt.runId, this.#parts.where(attempt.runId)));
  }

  // Back at the site from its provider with nothing left to fill: the verdict, from a fresh load of the site (`#verify`). "done": it ended (signed in, or the site shows no sign of it).
  async #verifiedEnd(attempt: Attempt, view: View, kind: PageKind): Promise<"done" | undefined> {
    const errand = attempt.errand;
    if (errand?.sawProvider !== true || !attempt.submitted || kind === "site_fields" || kind === "site_link_sent") {
      return undefined;
    }
    this.#setErrand(attempt, inStage(errand, "verify_end"));
    if (await this.#endsAt(attempt, await this.#verify(attempt, "end", view.observation.url))) {
      return "done";
    }
    // (the site shows a way to sign in: the page's own steps go on as they did)
    return undefined;
  }

  // The attempt's end by the verdict after a sign-in: signed in is told with the probe's proof, a site that shows no sign of it is told as it is. True: the attempt ended (or was over); false: the site shows a way to sign in.
  async #endsAt(attempt: Attempt, probed: Probed): Promise<boolean> {
    if (attempt.over) {
      return true;
    }
    if (isVerified(probed.verdict)) {
      this.#learnLabel(attempt, probed);
      await this.#finish(attempt, verifiedLine(attempt.site), probed.verdict);
      return true;
    }
    if (probed.verdict === "unknown") {
      // (the sign-in went through but the site does not show it: told as it is, and recorded `needs_step`, never `stopped`, which is for stops)
      await this.#finish(attempt, notShownLine(attempt.site), "needs_step");
      return true;
    }
    return false;
  }

  // Lab: after a verified sign-in the labels of the account control it was read from are kept, by site, as hashes: only what the probe took from an account control (the control
  // that holds their address, an account menu's button and the handle-like items it showed), never a word of the page's content. A later start probe takes a link or button of that name as the sign of
  // the person.
  #learnLabel(attempt: Attempt, probed: Probed): void {
    if (probed.accountLabels === undefined) {
      return;
    }
    this.#parts.pickMemory?.rememberLabels?.(attempt.site, probed.accountLabels);
  }

  // The signed-in verdict: the errand's site loaded anew in the task's own tab and read twice, never the last page seen. One `verify` line of the record, in fixed words.
  async #verify(attempt: Attempt, at: "start" | "end", landing: string | undefined): Promise<Probed> {
    const runId = attempt.runId;
    const io: ProbeIo = {
      load: async (url) => {
        const answer = await this.#bounded(ACT_MS, () => this.#parts.own("open", { url }, runId, this.#parts.where(runId)));
        return answer?.outcome === "done";
      },
      look: async () => await this.#bounded(LOOK_MS, () => this.#parts.look(runId)),
      // (the one disclosure the probe may open, on the errand's own site: only when the press judge reads it as neither a payment nor a send; a refusal is no stop of the attempt)
      open: async (node, page) =>
        (await this.#clear(attempt, { control: { role: node.role, ...(node.name === undefined ? {} : { name: node.name }) } }, page)) &&
        (await this.#act(attempt, "click", nodeArgs(node))),
      wait: (ms) => this.#settle(ms),
    };
    // (absence is evidence only at the end of what the errand itself did, and only when this errand saw the site's way in on its own registrable domain and then ran a login step: at the start,
    // or with no step run since, a page with no way in is no sign-in, and the verdict is unknown)
    attempt.probing = true;
    let probed: Probed;
    try {
      const account = this.#parts.pickMemory?.accountLabels?.(attempt.site);
      probed = await probe({ site: attempt.site, landing, sawWayIn: absenceGrounded(at, attempt), ...(account === undefined ? {} : { account }) }, io);
    } finally {
      attempt.probing = false;
    }
    this.#record(attempt, { step: "verify", at, result: probed.verdict, reads: probed.reads, basis: probed.basis, out_cue: probed.outCue });
    // (the start verdict is a way in seen only when the page that showed it is of the errand's own site)
    if (at === "start" && wayInSeenAtStart(probed.verdict, probed.last?.observation.url, attempt.site)) {
      attempt.sawWayIn = true;
    }
    if (at === "start") {
      // (a read that decided nothing, whole and with no way in, is the errand's `unknown` if no way in shows after it)
      attempt.startUnknown = probed.verdict === "unknown" && probed.clean === true;
    }
    return probed;
  }

  // One press of the errand's own, at the control it chose by code (the site's sign-in entry, its button for the provider, the provider's Continue): only when the press judge reads it
  // as neither a payment nor a send, and the page is read anew after it.
  async #pressOwn(attempt: Attempt, view: View, control: ObservedNode | undefined, why: string): Promise<"again" | "done"> {
    if (control === undefined) {
      await this.#stop(attempt, "no_way_in", why);
      return "done";
    }
    if (!(await this.#clear(attempt, { control: { role: control.role, ...(control.name === undefined ? {} : { name: control.name }) } }, view))) {
      if (!attempt.over) {
        await this.#stop(attempt, "no_way_in", why);
      }
      return "done";
    }
    this.#backToWork(attempt);
    if (!(await this.#act(attempt, "click", nodeArgs(control)))) {
      await this.#stop(attempt, "no_way_in", why);
      return "done";
    }
    await this.#changed(attempt, view.observation);
    return "again";
  }

  // An open provider's account chooser (its rows are the person's accounts): the flow picks the row, never the task, in this order: the account their words name (`--as`),
  // the one used before at this site, their primary own email, the only row that is one of their own emails, the only row. Two or more and none picked: the attempt stops with one
  // line the task reads, naming the rows by handle, and the task asks the person in one plain question. Undefined: not a chooser.
  async #chooser(attempt: Attempt, view: View): Promise<"again" | "done" | undefined> {
    const rows = view.observation.nodes.flatMap((node) => {
      const address = accountRowAddress(node.role, node.name);
      return address === undefined ? [] : [{ node, address }];
    });
    if (rows.length === 0) {
      return undefined;
    }
    // (a chooser read again soon after a press that went through is the provider still posting it: waited on, never pressed a second time on the old read)
    if (attempt.pickedAt !== undefined && this.#now() - attempt.pickedAt < PICK_SETTLE_MS) {
      await this.#settle(CHECK_POLL_MS);
      return "again";
    }
    if (attempt.picks >= MAX_PICKS) {
      await this.#stop(attempt, "no_way_in", "pick_again");
      return "done";
    }
    let own: Awaited<ReturnType<NonNullable<FlowParts["ownAccounts"]>>> | undefined;
    try {
      own = await this.#parts.ownAccounts?.(attempt.runId);
    } catch {
      own = undefined;
    }
    const emails = own?.emails ?? [];
    const handlesOf = (listed: typeof rows): string[] =>
      listed.map((each) => {
        const at = emails.findIndex((email) => email.trim().toLowerCase() === each.address);
        return at < 0 ? "an account that is not in Personal Info" : `@email.${at + 1}`;
      });
    const returnsTo = returnSiteOf(view.observation.url);
    const before = returnsTo === undefined ? undefined : this.#parts.pickMemory?.before(returnsTo);
    const picked = rowToPick(rows, { named: attempt.as, primary: own?.primary, emails, before });
    if (picked === undefined) {
      this.#go(attempt, "pick_account", "ambiguous");
      await this.#finish(attempt, chooserLine(handlesOf(rows)), undefined);
      return "done";
    }
    const [row, why] = picked;
    this.#go(attempt, "pick_account", why);
    attempt.picks += 1;
    const at = emails.findIndex((email) => email.trim().toLowerCase() === row.address);
    attempt.pickedHandle = at < 0 || returnsTo === undefined ? undefined : { site: returnsTo, number: at + 1 };
    const pressed = await this.#actWhy(attempt, "click", nodeArgs(row.node));
    if (!pressed.done) {
      return await this.#pickFailed(attempt, pressed.code);
    }
    attempt.pickedAt = this.#now();
    await this.#settle(SETTLE_MS);
    return "again";
  }

  // The press on the row the flow chose did not go. A chooser that moved under it: nothing was pressed, so the pick is not spent and the page is read again, as a type that moved is.
  // Any other refusal stops with words of its own: the person has nothing to choose, so the task is never handed the chooser's question, which a later `--as` would loop on. The box's
  // own code is the record's.
  async #pickFailed(attempt: Attempt, code: string): Promise<"again" | "done"> {
    if (MOVED.includes(code)) {
      attempt.picks -= 1;
      attempt.pickedHandle = undefined;
      return this.#movedUnder(attempt) ? "done" : "again";
    }
    const words = pickRefusedWords(attempt.site);
    await this.#stop(attempt, "no_way_in", "pick_refused", { code, words, line: stoppedWithWords("no_way_in", words) });
    return "done";
  }

  // The attempt ends at a page the task may not act on (`#closedHere`): a plain stop. True: it stopped.
  async #stopIfClosed(attempt: Attempt, page: Observation): Promise<boolean> {
    if (!(await this.#closedHere(attempt, page))) {
      return false;
    }
    await this.#stop(attempt, "held", "person_only");
    return true;
  }

  // Whether the page is one the task may not act on in their Chrome (`parts.personOnly`). A read that fails closes it; the cloud's browser is never asked.
  async #closedHere(attempt: Attempt, page: Observation): Promise<boolean> {
    const where = this.#parts.where(attempt.runId);
    if (where !== "chrome") {
      return false;
    }
    try {
      return await this.#parts.personOnly(attempt.runId, where, page.url, page.signInMark === true);
    } catch {
      return true;
    }
  }

  // The person named the account, or asked for a code or a link, or called the saved login wrong: no saved password is filled while the site's own way in by a code is
  // there to press, and with a named account or a barred login no saved login at all (the device cannot say whose it is).
  async #withFields(attempt: Attempt, view: View, fields: readonly Candidate[]): Promise<"again" | "done"> {
    const page = view.observation;
    const way = wayIn(page);
    const pressable = way !== undefined && attempt.wayIns < MAX_WAY_INS;
    const noSaved = attempt.as !== undefined || attempt.own !== undefined || attempt.barred;
    const withoutPassword = noSaved || (attempt.byCode && pressable);
    const usable = this.#usable(attempt, fields, withoutPassword);
    if (usable.length > 0) {
      return await this.#fields(attempt, view, usable);
    }
    if (withoutPassword && fields.length > 0) {
      if (pressable) {
        return await this.#press(attempt, view, way);
      }
      if (noSaved) {
        await this.#stop(attempt, "no_login", "named");
        return "done";
      }
    }
    return await this.#noFields(attempt, view);
  }

  // The fields the Vault may be asked for. With a named account only a code field is (the name is typed, never a saved login filled), and a lone text field the box marks
  // no kind for is the name's; with a barred login the same, with no name to type.
  #usable(attempt: Attempt, fields: readonly Candidate[], withoutPassword: boolean): Candidate[] {
    if (!withoutPassword) {
      return [...fields];
    }
    const unmarked = fields.filter((each) => each.kind === undefined);
    // (the name is typed, never a saved login filled: the person's own word, or their own email once the Vault was found to hold no login here)
    const typesName = attempt.as !== undefined || attempt.own !== undefined;
    return fields.flatMap((each): Candidate[] => {
      if (each.kind === "password") {
        return [];
      }
      if (!typesName && !attempt.barred) {
        return [each];
      }
      if (each.kind === undefined) {
        return typesName && unmarked.length === 1 ? [{ node: each.node, kind: "identifier" }] : [];
      }
      return each.kind === "code" || (each.kind === "identifier" && typesName) ? [each] : [];
    });
  }

  async #read(attempt: Attempt): Promise<View | undefined> {
    this.#go(attempt, "read_page");
    const text = await this.#bounded(LOOK_MS, () => this.#parts.look(attempt.runId));
    if (text === undefined) {
      return undefined;
    }
    const read = readObservation(text);
    return read.ok ? { text, observation: read.observation } : undefined;
  }

  // A call the machine makes, given its deadline: undefined once it has passed (the call goes on and its answer is dropped).
  #bounded<T>(ms: number, work: () => Promise<T>): Promise<T | undefined> {
    return new Promise<T | undefined>((resolve) => {
      const stop = this.#later(ms, () => resolve(undefined));
      work().then(
        (value) => {
          stop();
          resolve(value);
        },
        (error: unknown) => {
          stop();
          this.#parts.failed(error);
          resolve(undefined);
        },
      );
    });
  }

  // ---- a page with fields to fill

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: the one loop over a page's candidate fields and the five ways a fill ends, in reading order
  async #fields(attempt: Attempt, view: View, fields: readonly Candidate[]): Promise<"again" | "done"> {
    const page = view.observation;
    const first = fields[0];
    if (first === undefined) {
      return "again";
    }
    // (by place, origin and path: a site that adds ?error=1 or a fresh nonce to the step it shows again has not moved on)
    const place = placeOf(page.url);
    // The saved password went in and the site shows a password field again with its own alert: that is the refusal, at whatever path it is shown (GitHub's /login posts to /session).
    // Only an alert after the password was filled counts: the error words alone are too broad to read anywhere else.
    const alerted = attempt.passwordFilled && alertsError(page);
    const passwordAgain = alerted && candidates(page, attempt.submitted).some((each) => each.kind === "password");
    const refused = (attempt.tries.get(`${first.kind ?? "field"}@${place}`) ?? 0) >= 1 || passwordAgain;
    // (the site's alert counts for the password only on a two-step site's account step shown again after it: a code step shown again with its alert refused the code, never the password)
    const wrongPassword = first.kind === "password" || passwordAgain || (refused && alerted && first.kind === "identifier");
    if (refused && wrongPassword && !attempt.passwordRefused) {
      // The site showed its password step again after the saved password went in: it was refused once, and the way in by a code or a link is next.
      attempt.passwordRefused = true;
    }
    if (refused && !(wrongPassword && attempt.passwordRefused && wayIn(page) !== undefined && attempt.wayIns < MAX_WAY_INS)) {
      // (the step shown again names what the site did not take: the saved password, the email or username, the code; only a field of no kind is no way in)
      await this.#stopRefused(attempt, page, wrongPassword ? "password" : first.kind);
      return "done";
    }
    if (refused) {
      return await this.#press(attempt, view, wayIn(page));
    }
    this.#backToWork(attempt);
    if (attempt.own === "typed" && first.kind === "identifier") {
      // Their own email went in once; a second name field (a username, a sign-up step) is not theirs to type.
      if (attempt.wayIns < MAX_WAY_INS) {
        // (lab: the field is still there because the site's way in was not pressed yet, e.g. it was disabled until the field had a value and is enabled now: it is pressed,
        // and the site's own submit when the flow has pressed nothing since the type. A second name field after a press is still not theirs.)
        const next = attempt.pressedSinceType ? undefined : (wayIn(page) ?? submitButton(page));
        if (next !== undefined) {
          return await this.#press(attempt, view, next);
        }
      }
      await this.#stop(attempt, "no_way_in", "own_again");
      return "done";
    }
    if ((attempt.as !== undefined || attempt.own === "pending") && first.kind === "identifier") {
      return await this.#typeNamed(attempt, view, first);
    }
    let notOffered = false;
    // (every field the loop asked for was one the box refused to fill, never a place it was not asked at or an offer it could not make: the page is no form for the Vault)
    let refusedAll = true;
    for (const field of fields.slice(0, 4)) {
      if (field.kind === "identifier" && (attempt.as !== undefined || attempt.own !== undefined || attempt.barred)) {
        // (the Vault is asked for a code only: a username field is the named account's to type, never a saved login's to fill)
        continue;
      }
      if ((attempt.tries.get(`${field.kind ?? "field"}@${place}`) ?? 0) >= 1) {
        // What went in here once is not asked of the device again at the same place: the site showed that step again, so it did not take it. (A password field the box gives no
        // place for, one it keeps hidden, is listed first and refused, and the email step behind it would otherwise be asked again on every round until the cap.)
        await this.#stopRefused(attempt, page, field.kind);
        return "done";
      }
      // A by-code attempt asks for an identifier field as the identifier step (the box then never gives it a password place, even on a form that shows its password
      // field). A box that does not know the step (below minor 37) would give that form's password place: there the field is skipped when the page shows a password
      // field, and the site's way in is pressed instead.
      const identifierStep = field.kind === "identifier" && attempt.byCode;
      const stepKnown = this.#parts.signins.asksIdentifierStep?.(attempt.runId) === true;
      if (identifierStep && !stepKnown && candidates(page, attempt.submitted).some((each) => each.kind === "password")) {
        continue;
      }
      if (field.kind === "code" && !attempt.texted && saysTexted(page)) {
        // The page's own words say the code went to their phone: no inbox holds it, so the request opens with no mail look and they are asked for it.
        attempt.texted = true;
        this.#go(attempt, "code", "texted_page");
      }
      const step = STEP_OF[field.kind ?? "password"];
      this.#go(attempt, step);
      this.#say(attempt, field.kind === "code" && !attempt.texted ? WORDS.mail : WORDS.filling);
      const offered = await this.#bounded(ACT_MS, () =>
        this.#parts.signins.ask(
          attempt.runId,
          {
            ref: field.node.ref ?? "",
            role: field.node.role,
            ...(field.node.name === undefined ? {} : { name: field.node.name }),
            ...this.#accountOf(attempt, field.kind),
          },
          page.url,
          identifierStep && stepKnown ? "identifier" : undefined,
          attempt.texted,
          // The person's own email was typed by this attempt itself: a request for the emailed code or link begins its look in the mail at once (`SignIns.ask`).
          attempt.own === "typed",
        ),
      );
      if (offered === undefined) {
        await this.#stop(attempt, "timed_out", "offer");
        return "done";
      }
      // (the box's `unsafe_frame` comes back as no offer: rule 77 also refuses a same-site sandboxed, blank or http frame and a page with a certificate error, so it never says the form is
      // another site's; a field the box offers in a cross-site frame stops at `#offSite`, and nothing is filled either way)
      if (typeof offered !== "object") {
        if (offered === "page_changed" && (attempt.offerChanged ?? 0) < 1) {
          // (lab: the page is read again once; a second change in the same attempt says the Vault way cannot fill here)
          attempt.offerChanged = (attempt.offerChanged ?? 0) + 1;
          return this.#movedUnder(attempt) ? "done" : "again";
        }
        notOffered = true;
        refusedAll &&= offered === "wrong_kind" || offered === "page_changed";
        continue;
      }
      return await this.#request(attempt, view, field, offered.requestId);
    }
    // The box offered nothing for any field of the page: the Vault way cannot fill here, so in lab the next way is the person's own email; else a way in by code, or the task presses a step.
    return (
      (notOffered ? await this.#vaultCannotFill(attempt, view, fields) : undefined) ??
      (notOffered && refusedAll ? await this.#unfillable(attempt, view) : undefined) ??
      (await this.#noFields(attempt, view))
    );
  }

  // The site showed a step again after what it asks for went in: the stop names what it did not take, and says so when the site's own alert shows.
  async #stopRefused(attempt: Attempt, page: Observation, kind: FieldKind | undefined): Promise<void> {
    if (kind === "password") {
      await this.#stop(attempt, "wrong_password", "again");
      return;
    }
    if (kind === undefined) {
      await this.#stop(attempt, "no_way_in", "again");
      return;
    }
    const reason = kind === "code" ? "code_refused" : "name_refused";
    const alerted = alertsError(page);
    const words = stopWords(reason, attempt.site, undefined, alerted);
    await this.#stop(attempt, reason, alerted ? "error" : "again", { words, line: stoppedWithWords(reason, words) });
  }

  // Lab: the box gave no place for any field of the page the errand took for the site's form (a hidden sign-in form a site root or an email-first page keeps in its DOM, a
  // search box read as a field) and the person's own email has no visible identifier to go into. The page is no form: its fields are marked unusable here, the errand is at its entry stage again,
  // and the next read presses the site's own sign-in entry when the page has one. undefined: it does not apply (no entry to press, or the entry presses are spent), and the stop is as it was.
  async #unfillable(attempt: Attempt, view: View): Promise<"again" | undefined> {
    const errand = attempt.errand;
    if (errand === undefined || errand.entries >= MAX_ENTRY_PRESSES || attempt.over) {
      return undefined;
    }
    const page = view.observation;
    const kind = pageKind(entryView(page), errand.site, { submitted: attempt.submitted });
    if (kind !== "site_entry") {
      return undefined;
    }
    attempt.unfillable = unfillableKey(page);
    this.#record(attempt, { step: "page", kind: "site_fields", usable: "no" });
    this.#setErrand(attempt, unfillablePage(errand));
    return "again";
  }

  // Lab: the Vault way could not fill (the box offered no place for any field: `wrong_kind`, none, or a page that kept changing under the ask), so the errand moves on to its
  // next way in the same attempt, once: the person's own email, typed only into the identifier field of the errand's own site (`#ownEmailNext` keeps the named-account, once-only
  // and no-address limits), then the site's own code or link. The Vault is not asked again. undefined: it does not apply, and the stop is as it was.
  async #vaultCannotFill(attempt: Attempt, view: View, fields: readonly Candidate[]): Promise<"again" | "done" | undefined> {
    // (the box marks no field of a page it gives no place for: a lone text field with no mark is the identifier only where the page's state says it is an identifier step, never by its name alone: the
    // attempt pressed the site's own sign-in entry or the page is the site's sign-in page, and a submit control stands beside it; and it is no search or filter box, whatever the page says)
    const unmarked = fields.filter((each) => each.kind === undefined);
    const [only] = unmarked;
    const stepPage = (attempt.errand?.entries ?? 0) > 0 || isSignInPage(attempt.site, view.observation.url);
    const lone =
      unmarked.length === 1 &&
      only !== undefined &&
      only.node.role === "textbox" &&
      !SEARCH_NAME.test(only.node.name ?? "") &&
      stepPage &&
      submitButton(view.observation) !== undefined
        ? only
        : undefined;
    const identifier =
      fields.find((each) => each.kind === "identifier") ??
      fields.find((each) => each.kind === "password" && /e-?mail/iu.test(each.node.name ?? "") && each.node.role === "textbox") ??
      (lone === undefined ? undefined : { node: lone.node, kind: "identifier" as const });
    if (identifier === undefined || attempt.errand === undefined) {
      return undefined;
    }
    attempt.wayAfter = "vault_not_offered";
    if (!(await this.#ownEmailNext(attempt, view, identifier, true))) {
      attempt.wayAfter = undefined;
      return undefined;
    }
    return await this.#typeNamed(attempt, view, identifier);
  }

  // The person named the account: it is typed into the site's email or username field as they wrote it (an identifier is no secret, and it is the person's own word, which
  // the task's seam checked), and then the site's own code or link way in is pressed when the page has one, else its submit. No saved login is asked for.
  async #typeNamed(attempt: Attempt, view: View, field: Candidate): Promise<"again" | "done"> {
    const page = view.observation;
    const from = attempt.ownFrom;
    if (
      attempt.own === "pending" &&
      (from === undefined || placeOf(page.url) !== from.place || field.node.role !== from.role || (field.node.name ?? "") !== from.name)
    ) {
      // Their own email goes only into the field the device checked, at the place it checked: another field or another page of the site is not that.
      await this.#stop(attempt, "no_way_in", "own_moved");
      return "done";
    }
    // Lab: the person's own email typed and submitted sends the site's sign-in mail; while the run's last one is not used, nothing is typed and no second is asked for.
    if (this.#mailHeld(attempt)) {
      return await this.#waitOnSentMail(attempt, view);
    }
    const sends = this.#sendsMail(attempt);
    const typed = await this.#typeName(attempt, field, page.url);
    if (typed !== "typed") {
      return typed;
    }
    attempt.moved = 0;
    const way = wayIn(page);
    if (way !== undefined && attempt.wayIns < MAX_WAY_INS) {
      return await this.#press(attempt, view, way);
    }
    const next = await this.#pressFresh(attempt, page);
    if (next !== undefined) {
      return next;
    }
    await this.#submit(attempt, view, field);
    this.#mailSent(attempt, sends);
    return "again";
  }

  // Lab: whether a submit of the person's own email sends the site's sign-in mail (their own email is this attempt's account), and the run's note that it did.
  #sendsMail(attempt: Attempt): boolean {
    return attempt.ledger !== undefined && (attempt.own === "pending" || attempt.own === "typed");
  }

  // Lab: the run already sent this site's sign-in mail and has not used it, so no submit or press of this attempt asks for another (whichever account it is for: the ledger holds a mail only
  // once one was sent, by a press of the site's way, by the person's own email submitted, or seen on a page that says a link was emailed).
  #mailHeld(attempt: Attempt): boolean {
    return attempt.ledger !== undefined && !maySendMail(attempt.ledger, this.#now());
  }

  #mailSent(attempt: Attempt, sent: boolean): void {
    if (sent && !attempt.over && attempt.ledger !== undefined) {
      attempt.ledger.mailSentAt = this.#now();
    }
  }

  // Lab: a site that keeps its way in disabled until the field has a value (Perplexity's "Continue with email") shows none in the page read before the type. The page is read
  // again once the type has settled, and a way in that is enabled now is pressed; undefined when there is none (the Enter of `#submit` is the way left).
  async #pressFresh(attempt: Attempt, page: Observation): Promise<"again" | "done" | undefined> {
    await this.#settle(SETTLE_MS);
    const fresh = await this.#read(attempt);
    if (attempt.over) {
      return "done";
    }
    if (fresh === undefined) {
      return undefined;
    }
    if (this.#differs(page, fresh.observation)) {
      return "again";
    }
    const now = attempt.wayIns < MAX_WAY_INS ? wayIn(fresh.observation) : undefined;
    return now === undefined ? undefined : await this.#press(attempt, fresh, now);
  }

  // The name to type, or why not. With the person's own email (`attempt.own`) the address is read here and nowhere else, for the page as it is now, and held only for the call:
  // the one place it is typed. A name the person gave is the one their words name for this site, or it is not typed: the same rule the model's own typing of it meets.
  async #nameFor(attempt: Attempt, url: string): Promise<{ readonly name: string; readonly own: boolean } | { readonly why: string }> {
    if (attempt.named >= MAX_NAMED) {
      return { why: "named_again" };
    }
    if (attempt.own === "pending" && attempt.as === undefined) {
      const email = await this.#parts.ownEmail?.(attempt.runId, url);
      return email === undefined ? { why: "own_refused" } : { name: email, own: true };
    }
    const name = attempt.as;
    if (name === undefined) {
      return { why: "named_again" };
    }
    return (await this.#parts.named(attempt.runId, name, url)) ? { name, own: false } : { why: "named_refused" };
  }

  // The name typed into the field: only a name the person's own words give for this site, and only on the attempt's own site; "typed" when the box took it.
  async #typeName(attempt: Attempt, field: Candidate, url: string): Promise<"typed" | "again" | "done"> {
    const picked = await this.#nameFor(attempt, url);
    if ("why" in picked) {
      await this.#stop(attempt, "no_way_in", picked.why);
      return "done";
    }
    const { name, own } = picked;
    if (attempt.over) {
      return "done";
    }
    attempt.named += 1;
    this.#go(attempt, "fill_identifier", own ? "own_email" : "named");
    this.#say(attempt, WORDS.working);
    const answer = await this.#bounded(ACT_MS, () =>
      this.#parts.own("type", { ...nodeArgs(field.node), text: name, clear: true }, attempt.runId, this.#parts.where(attempt.runId)),
    );
    if (attempt.over) {
      return "done";
    }
    if (answer?.outcome === "done") {
      attempt.restored = false;
      attempt.pressedSinceType = false;
      this.#stepRan(attempt);
      this.#did(attempt, didLine("type", field.node, name));
      if (own) {
        attempt.own = "typed";
        this.#keep();
      }
      return "typed";
    }
    const code = answer !== undefined && "code" in answer ? String(answer.code) : "";
    if (answer === undefined || MOVED.includes(code)) {
      return this.#movedUnder(attempt) ? "done" : "again";
    }
    await this.#stop(attempt, "no_way_in", "type");
    return "done";
  }

  // The offer's frame and its page are of two sites (the box offers a field in a cross-site https frame, the browser-box spec rule 77) while the page is still the attempt's own site:
  // the page never moved, so "run sylo browser signin again there" would only loop. The attempt stops: the form belongs to another site.
  // The page went on to another site (`#movedSite`) otherwise.
  // Both by the login site: a frame of one customer's host on another's page, under a host the core lists as shared by unrelated customers, is a frame of another site.
  async #offSite(attempt: Attempt, view: View, sites: RequestSites): Promise<void> {
    const { url } = view.observation;
    if (sites.login === undefined && siteOfUrl(url) === attempt.site && this.#atLoginSite(attempt, this.#loginSiteOf(url))) {
      await this.#stop(attempt, "other_site_frame", "frame");
      return;
    }
    await this.#movedSite(attempt, sites.login);
  }

  // The sign-in went on to another site: this attempt ends with nothing carried (its approval, a held code, the account, its tries go with it), and the task is told to run
  // `sylo browser signin` there, which starts an attempt of its own that needs its own word from the device and checks its account against that site. It counts with
  // `needs_step`: the third of either in a run stops it.
  async #movedSite(attempt: Attempt, to: string | undefined): Promise<void> {
    this.#rememberPick(attempt, to);
    const steps = attempt.needsSteps + 1;
    if (steps >= MAX_NEEDS_STEP) {
      await this.#stop(attempt, "no_way_in", "moved_site");
      return;
    }
    this.#go(attempt, "needs_step", "moved_site");
    attempt.unmetWhy = "the sign-in went on to another site.";
    this.#stepsOf.set(attempt.runId, steps);
    await this.#finish(attempt, movedSiteLine(attempt.loginSite ?? attempt.site, to ?? "another site"), undefined);
  }

  // The account a chooser's pick pressed is the one used before at the site the chooser returns to, once the sign-in has come back to that site (`at`, the site of the page the
  // browser is on now, never a word of the chooser's own address): its number in Personal Info, never its address. A pick that led elsewhere is not remembered.
  #rememberPick(attempt: Attempt, at: string | undefined): void {
    const picked = attempt.pickedHandle;
    if (picked !== undefined && at === picked.site) {
      this.#parts.pickMemory?.remember(picked.site, picked.number);
      attempt.pickedHandle = undefined;
    }
    // The provider the errand signed in through is the way used before at this site, once the sign-in ended signed in (never from a page that merely returned).
    const { errand } = attempt;
    if (errand?.provider !== undefined && attempt.step === "signed_in" && at === errand.site) {
      this.#parts.pickMemory?.rememberProvider?.(errand.site, errand.provider);
    }
  }

  // The page moved under the machine: once it reads again, twice in a row it stops.
  #movedUnder(attempt: Attempt): boolean {
    attempt.moved += 1;
    if (attempt.moved >= 2) {
      void this.#stop(attempt, "page_moved", "moved");
      return true;
    }
    return false;
  }

  // Whether the person's earlier answer in this attempt approves a request of the login site `site`: only one of the login site of the request it answered (the tap given for the site's
  // login is never the approval of a request for the provider's, whose code or login it would otherwise let begin with no tap, nor of another customer's host under a host the core lists
  // as shared by unrelated customers, crypto objects rule 181). Within a login site one tap covers the code step after the login, as it always did. An approval that names no login
  // site (`approvedFor`, none for a record kept before it was) covers nothing further: the attempt's wide `site` would cover the platform's apex on a shared host.
  #approves(attempt: Attempt, site: string | undefined): site is string {
    return attempt.approved && site !== undefined && site === attempt.approvedFor?.site;
  }

  // Whether the Vault may be asked for the login of a request from this attempt: its site with an errand by `mayAsk`, without one (the default mode, or a level that does not decide the
  // sign-in) the attempt's own site, as it always was; and in both its login site the attempt's own (`#atLoginSite`), so a frame and a page of two customers' hosts never are.
  #mayAsk(attempt: Attempt, sites: RequestSites): boolean {
    const named = attempt.errand === undefined ? sites.wide === attempt.site : mayAsk(attempt.errand, sites.wide);
    return named && this.#atLoginSite(attempt, sites.login);
  }

  // The core's login site of a page's or a frame's address (`FlowParts.loginSite`, crypto objects rule 181). Where the core names none or fails: the host itself with one leading `www.`
  // dropped, never wider than the core's.
  #loginSiteOf(url: string | undefined): string | undefined {
    const host = url === undefined ? undefined : hostOf(url);
    if (host === undefined || host === "") {
      return undefined;
    }
    let site: string | undefined;
    try {
      site = this.#parts.loginSite(host);
    } catch {
      site = undefined;
    }
    return site ?? host.toLowerCase().replace(/^www\./u, "");
  }

  // The sites of a request's frame and page: the one site both are of as the attempt names sites (`wide`), and the one login site both are of (`login`); each undefined when they are two.
  #sitesOf(offer: { readonly origin: string; readonly top: string }): RequestSites {
    const one = (frame: string | undefined, page: string | undefined): string | undefined => (frame !== undefined && frame === page ? frame : undefined);
    return {
      wide: one(siteOfUrl(offer.origin), siteOfUrl(offer.top)),
      login: one(this.#loginSiteOf(offer.origin), this.#loginSiteOf(offer.top)),
    };
  }

  // Whether `login` is the attempt's own login site: the one it is bound to, or any while it is bound to none (before its first ask).
  #atLoginSite(attempt: Attempt, login: string | undefined): boolean {
    return login !== undefined && (attempt.loginSite === undefined || login === attempt.loginSite);
  }

  // The one gate in front of a Vault ask: the errand's own site, or the provider's own login once the provider showed it has no session here (`mayAsk`), and the attempt's login site.
  // The login site the request is asked for, the first ask binding the attempt to it (kept by the caller, so a restart keeps it); undefined when the attempt ended at it.
  async #askedSite(attempt: Attempt, view: View, sites: RequestSites | undefined): Promise<{ readonly site: string | undefined } | undefined> {
    if (sites !== undefined && !this.#mayAsk(attempt, sites)) {
      // A frame or a page of another site: neither the tap nor a held code of this attempt is for it, and its card ends with the attempt.
      await this.#offSite(attempt, view, sites);
      return undefined;
    }
    attempt.loginSite ??= sites?.login;
    return { site: sites?.login ?? attempt.loginSite };
  }

  // A code held for the task is filled again on a request of the login site it was mailed for (`SignIns.fillHeld`); none for a request whose login site cannot be told.
  #fillHeld(requestId: string, site: string | undefined): void {
    if (site !== undefined) {
      void this.#parts.signins.fillHeld(requestId, site).catch((error: unknown) => this.#parts.failed(error));
    }
  }

  // A request is open for the field: the attempt waits on it, and goes on from how it came out.
  async #request(attempt: Attempt, view: View, field: Candidate, requestId: string): Promise<"again" | "done"> {
    attempt.request = requestId;
    // The task's update now says a request for the Vault waits on it.
    this.#told(attempt);
    attempt.queue = attempt.queue.filter((each) => each.requestId === requestId || each.requestId === "");
    const offer = this.#parts.signins.describe(requestId);
    const asked = await this.#askedSite(attempt, view, offer === undefined ? undefined : this.#sitesOf(offer));
    if (asked === undefined) {
      return "done";
    }
    const askedSite = asked.site;
    const kind: Kind = offer?.field === "code" ? "code" : (field.kind ?? (offer?.username === true ? "identifier" : "password"));
    attempt.waitKind = kind;
    this.#keep();
    if (this.#approves(attempt, askedSite)) {
      this.#parts.signins.approve(requestId, askedSite);
    }
    if (kind === "code") {
      this.#go(attempt, "fill_code");
      this.#fillHeld(requestId, askedSite);
    }
    if (kind === "code" && attempt.texted) {
      // The site texted the code: no inbox holds it (the request opened with no mail look), so the person is asked for it now, at every level, and the attempt
      // waits on them with no clock. A device holding a seed for the site still answers first; the code they type is taken before any run reads it (`judgeCode`).
      attempt.codeAsk = "texted";
      this.#waitingOnPerson(attempt, WORDS.waitingTexted);
      this.#told(attempt);
    }
    // (a texted code needs no device: your Sylo seals the code the person types itself, so no want of a device stops it)
    const own = await this.#ownEmailWithoutHolder(attempt, view, field, kind);
    if (own !== undefined) {
      return own;
    }
    if (!(kind === "code" && attempt.texted) && !(await this.#podTook(kind, requestId)) && (await this.#withoutSpeaker(attempt, kind))) {
      return "done";
    }
    return await this.#waitRequest(attempt, view, field, requestId, kind);
  }

  // No device holds the Vault, so nothing can say there is a login here: at the level that signs in by itself, an email-only page takes the person's own email now
  // (`#ownEmailNext` keeps the named-account, password-field and once-only limits) rather than the `no_holder` stop of `#withoutSpeaker`. "again" when it will, "done" when the attempt is over.
  async #ownEmailWithoutHolder(attempt: Attempt, view: View, field: Candidate, kind: Kind): Promise<"again" | "done" | undefined> {
    if (kind !== "identifier" || this.#parts.holders?.() !== false) {
      return undefined;
    }
    if (attempt.over) {
      return "done";
    }
    return (await this.#ownEmailNext(attempt, view, field)) ? "again" : undefined;
  }

  /**
   * Whether your Sylo's own copy of an "On its own" login took a password's request while no device could say what it does with it (lab, client protocol rule 1093): the pod needs no
   * device, so the attempt then waits for that fill as for a device's, and neither stops for want of a device nor hands the task over. Where it did not (or a device may still answer),
   * the request is as it was without a pod.
   */
  async #podTook(kind: Kind, requestId: string): Promise<boolean> {
    return kind !== "code" && this.#noSpeaker() && (await this.#parts.signins.podTry?.(requestId)) === true;
  }

  // A request with no device that says what it does with it (none connected, or none that speaks `signin_hold`). With no device
  // that holds the Vault the attempt waits on the person, with one connected that says nothing (an older key page, which signs in by itself all the same) nothing is handed
  // over and no card is drawn, and the attempt's own clock stops it `no_device` if the device never answers (`#await`). True: it stopped.
  async #withoutSpeaker(attempt: Attempt, kind: Kind): Promise<boolean> {
    if (!this.#noSpeaker()) {
      return false;
    }
    if (attempt.over) {
      return true;
    }
    return await this.#noHolder(attempt, kind);
  }

  // With no device that says what it does with the request: the request stays a card and the attempt waits on the person (true: it stopped).
  async #noHolder(attempt: Attempt, kind: Kind): Promise<boolean> {
    // Their own email was typed: the emailed code or link is read by the edge, so no device is needed to go on.
    if (this.#parts.holders?.() !== false || (attempt.own !== undefined && kind === "code")) {
      return false;
    }
    // No device can answer now, and none may yet (a phone that syncs later, a computer that wakes), so the request stays a card with a push and the attempt waits
    // on the person for as long as the request lasts (`#askPerson`), and nothing blocks the thread.
    attempt.deviceAsk = true;
    this.#waitingOnPerson(attempt, kind === "code" ? WORDS.waitingCode : WORDS.waiting);
    this.#parts.deviceAsked?.(attempt.runId);
    return false;
  }

  // The account `sylo browser fill --account` named, handed to a password field's request alone: the username a login made for the sign-up holds.
  #accountOf(attempt: Attempt, kind: FieldKind | undefined): { readonly account?: string } {
    return attempt.makeAs === undefined || kind !== "password" ? {} : { account: attempt.makeAs };
  }

  // Why no device holds the Vault: a full device is on but cannot open it (no fingerprint, face or passkey check), or none is connected.
  #noHolderReason(): "no_vault_check" | "no_device" {
    return this.#parts.fullOnline?.() === true ? "no_vault_check" : "no_device";
  }

  // The wait on a request, from the attempt's first wait on it or from its resumption after a restart.
  async #waitRequest(attempt: Attempt, view: View, field: Candidate, requestId: string, kind: Kind): Promise<"again" | "done"> {
    const done = await this.#await(attempt, requestId, kind);
    if (attempt.over) {
      return "done";
    }
    switch (done.kind) {
      case "no_login": {
        this.#parts.signins.dropOpen(attempt.runId);
        const button = wayIn(view.observation);
        if (button !== undefined && attempt.wayIns < MAX_WAY_INS) {
          attempt.passwordRefused = true;
          return await this.#press(attempt, view, button);
        }
        // A lone email or username field (no password field on the page) asked as a password and answered "no password", or asked as a username and answered "no
        // username": the device had no username to fill, not no saved login. Nothing is typed, and the task is told the step wants the account first.
        if (kind === "identifier" && !candidates(view.observation, false).some((each) => each.kind === "password")) {
          await this.#stop(attempt, "no_account", "no_username");
          return "done";
        }
        await this.#stop(attempt, "no_login", "no_password");
        return "done";
      }
      case "stop":
        if (done.reason === "no_login_here" && kind !== "identifier") {
          this.#ownSkipped(attempt, `kind_${kind}`);
        }
        if (done.reason === "no_login_here" && kind === "identifier" && (await this.#ownEmailNext(attempt, view, field))) {
          return "again";
        }
        await this.#stop(attempt, done.reason, done.why);
        return "done";
      case "result":
        return await this.#resulted(attempt, view, field, kind, done.result);
    }
  }

  // The Vault holds no login at this site and the page asks only for an email: where the person's own email may be typed for it (`ownEmail`), the attempt types it, once, and
  // goes on to the site's own code or link, which the mail look reads as for any named account. Never with a named account, never with a password field on the page, and
  // never twice. True when it will: the stop is not made and the attempt reads the page again. The address is not read here: `#typeName` reads it, for the page it types on.
  async #ownEmailNext(attempt: Attempt, view: View, field: Candidate, vaultMissed = false): Promise<boolean> {
    // (`vaultMissed`: the box offered no place for the page's password field either, so a hidden one is no login form's: the email-first page still takes the person's own email)
    if (
      attempt.as !== undefined ||
      attempt.own !== undefined ||
      (!vaultMissed && candidates(view.observation, false).some((each) => each.kind === "password"))
    ) {
      const why = attempt.as !== undefined ? "named_account" : "password_field";
      this.#ownSkipped(attempt, attempt.own !== undefined ? "typed_before" : why);
      return false;
    }
    try {
      if ((await this.#parts.ownEmail?.(attempt.runId, view.observation.url)) === undefined || attempt.over) {
        return false;
      }
    } catch (error) {
      this.#parts.failed(error);
      return false;
    }
    this.#parts.signins.dropOpen(attempt.runId);
    attempt.own = "pending";
    attempt.ownFrom = { place: placeOf(view.observation.url), role: field.node.role, name: field.node.name ?? "" };
    this.#keep();
    this.#go(attempt, "fill_identifier", "own_email");
    if (attempt.errand !== undefined) {
      // (the way in is the person's own email, with a code or a link: the errand's `way` says so in the record)
      this.#setErrand(attempt, { ...attempt.errand, way: "own_email" });
    }
    return true;
  }

  // Lab only (where the level alone decides a sign-in): the fixed word of why the person's own email was not asked for. Nothing else is said, and nowhere else.
  #ownSkipped(attempt: Attempt, why: string): void {
    this.#record(attempt, { step: "own_email_skip", why });
  }

  // Their own email is in the field of an attempt that stops: it is taken out again, so no later look at the page shows it. The field is found again on the page as it is now, by the
  // role and name it was typed into and only at the place it was typed; a page that moved on has no such field and nothing is done. Best effort: the stop is never held by it.
  // The box's `type` refuses an empty text, so the field is cleared and left with one space, which no look can read an address from. A cancel (the person took over) wipes nothing: the page is theirs.
  async #wipeOwn(attempt: Attempt): Promise<void> {
    const from = attempt.ownFrom;
    if (attempt.own !== "typed" || from === undefined) {
      return;
    }
    attempt.ownFrom = undefined;
    const text = await this.#bounded(LOOK_MS, () => this.#parts.look(attempt.runId));
    const read = text === undefined ? undefined : readObservation(text);
    if (read === undefined || !read.ok || placeOf(read.observation.url) !== from.place || (await this.#closedHere(attempt, read.observation))) {
      return;
    }
    const field = read.observation.nodes.find(
      (node) =>
        node.ref !== undefined && node.role === from.role && (node.name ?? "") === from.name && FIELD_ROLES.has(node.role) && !node.states.includes("disabled"),
    );
    if (field !== undefined) {
      await this.#bounded(ACT_MS, () =>
        this.#parts.own("type", { ...nodeArgs(field), text: " ", clear: true }, attempt.runId, this.#parts.where(attempt.runId)),
      );
    }
  }

  // After a restart: whether the page as it is now and the request the attempt waits on are still of its site and of its login site. An attempt kept before it had a login site is
  // bound by the request, as by a first ask. Answers that login site, or undefined when the attempt ended as a move.
  async #stillAtSite(attempt: Attempt, view: View, sites: RequestSites): Promise<string | undefined> {
    const now = siteOfUrl(view.observation.url);
    if (now !== attempt.site || sites.wide !== attempt.site) {
      await this.#movedSite(
        attempt,
        [now, sites.wide].find((each) => each !== attempt.site),
      );
      return undefined;
    }
    if (attempt.loginSite === undefined && sites.login !== undefined) {
      attempt.loginSite = sites.login;
      this.#keep();
    }
    const nowLogin = this.#loginSiteOf(view.observation.url);
    if (sites.login === undefined || sites.login !== attempt.loginSite || nowLogin !== attempt.loginSite) {
      await this.#movedSite(attempt, sites.login === undefined ? undefined : [nowLogin, sites.login].find((each) => each !== attempt.loginSite));
      return undefined;
    }
    return sites.login;
  }

  // After a restart: the attempt that waited on a request of the device goes on waiting on it, on the page as it is now; one with no request open begins again at the page.
  async #resume(attempt: Attempt): Promise<"again" | "done"> {
    const requestId = attempt.request;
    const open = requestId === undefined ? undefined : this.#parts.signins.describe(requestId);
    if (requestId === undefined || open === undefined || open.state !== "open") {
      attempt.request = undefined;
      return "again";
    }
    const view = await this.#read(attempt);
    if (attempt.over) {
      return "done";
    }
    if (view === undefined) {
      await this.#stop(attempt, "timed_out", "look");
      return "done";
    }
    const login = await this.#stillAtSite(attempt, view, this.#sitesOf(open));
    if (login === undefined || (await this.#stopIfClosed(attempt, view.observation))) {
      return "done";
    }
    if (this.#approves(attempt, login)) {
      this.#parts.signins.approve(requestId, login);
    }
    if (open.link) {
      return await this.#awaitLink(attempt, view, requestId);
    }
    const kind: Kind = attempt.waitKind ?? (open.field === "code" ? "code" : "password");
    const fields = candidates(view.observation, attempt.submitted);
    const field = fields.find((each) => each.kind === kind) ?? fields[0] ?? { node: { depth: 0, role: "textbox", states: [] }, kind: undefined };
    return await this.#waitRequest(attempt, view, field, requestId, kind);
  }

  async #resulted(attempt: Attempt, view: View, field: Candidate, kind: Kind, result: RequestResult): Promise<"again" | "done"> {
    switch (result.kind) {
      case "typed": {
        attempt.moved = 0;
        attempt.fillAt = undefined;
        const key = `${field.kind ?? "field"}@${placeOf(view.observation.url)}`;
        attempt.tries.set(key, (attempt.tries.get(key) ?? 0) + 1);
        attempt.passwordFilled ||= kind === "password";
        this.#mailUsed(attempt, kind === "code");
        this.#backToWork(attempt);
        return await this.#afterFill(attempt, view, field, kind);
      }
      case "not_typed":
        attempt.fillAt = result.at;
        if (MOVED.includes(result.code)) {
          // Another app in the person's browser holds the field (a password manager's menu or frame): the page did not move, and a second fill
          // would only ask the device again for something that can't happen.
          const holder = holderOfStep(result.at);
          if (holder !== undefined && THIEF_HOLDERS.includes(holder)) {
            await this.#stop(attempt, "focus_taken", "focus_taken");
            return "done";
          }
          if (this.#movedUnder(attempt)) {
            return "done";
          }
          // (an answer came, and the page is read again: the attempt works by itself until a request asks the person anew)
          this.#backToWork(attempt);
          return "again";
        }
        await this.#stop(attempt, "no_way_in", "not_typed");
        return "done";
      case "opened":
        attempt.moved = 0;
        attempt.submitted = true;
        this.#mailUsed(attempt);
        this.#backToWork(attempt);
        await this.#settle(SETTLE_MS);
        return "again";
      case "link_failed":
        await this.#stop(attempt, "no_way_in", "link");
        return "done";
      case "capped":
        await this.#stop(attempt, "caps", "mail");
        return "done";
      case "unlooked":
        await this.#stop(attempt, "held", "no_seed");
        return "done";
      case "declined":
        await this.#stop(attempt, "declined", "declined");
        return "done";
      case "expired":
        // (the request's own day went by on the person, never on the site: `timed_out`'s own words would blame it)
        return await this.#stopUnanswered(attempt, "expired", unansweredWords(attempt.site));
      case "lost":
      case "closed":
        return await this.#browserWent(attempt, result.kind);
      case "mail":
        // handled while the request is waited on
        return "again";
    }
  }

  // The box went with the request (`closed`), or while an answer was going into it (`lost`).
  async #browserWent(attempt: Attempt, how: "closed" | "lost"): Promise<"again" | "done"> {
    if (attempt.personWaiting && how === "closed") {
      // (the box still shows its page while its logins are saved: a request opened now would be a card for a browser that is gone)
      return await this.#stopUnanswered(attempt, "browser_closed", browserClosedWords(attempt.site));
    }
    // (`lost`: their answer was going in, so the wait on them is over)
    this.#backToWork(attempt);
    attempt.lost += 1;
    if (attempt.lost > 2) {
      await this.#stop(attempt, "timed_out", "lost");
      return "done";
    }
    return "again";
  }

  // The wait on the person is over with no answer of theirs: `timed_out`, in words that say what ended it.
  async #stopUnanswered(attempt: Attempt, why: string, words: string): Promise<"done"> {
    await this.#stop(attempt, "timed_out", why, { words, line: stoppedWithWords("timed_out", words) });
    return "done";
  }

  // The fill went in. The person asked for a code or a link: with the email in, the site's own way in is pressed, not the form's submit, which would ask for the password.
  async #afterFill(attempt: Attempt, view: View, field: Candidate, kind: Kind): Promise<"again" | "done"> {
    const way = attempt.byCode && kind === "identifier" ? wayIn(view.observation) : undefined;
    if (way !== undefined && attempt.wayIns < MAX_WAY_INS) {
      return await this.#press(attempt, view, way);
    }
    if (kind === "identifier" && this.#mailHeld(attempt)) {
      return await this.#waitOnSentMail(attempt, view);
    }
    const sends = kind === "identifier" && this.#sendsMail(attempt);
    await this.#submit(attempt, view, field);
    this.#mailSent(attempt, sends);
    return "again";
  }

  // Lab: the mail the run sent for the site is used (its emailed code typed, its link opened), so another may be asked for.
  #mailUsed(attempt: Attempt, used = true): void {
    if (used && attempt.ledger !== undefined) {
      attempt.ledger.mailSentAt = undefined;
    }
  }

  // Lab: the run already sent this site's sign-in mail and has not used it, so the submit that would send another is not made: the attempt waits on the look in the mail for the one that is out.
  async #waitOnSentMail(attempt: Attempt, view: View): Promise<"again" | "done"> {
    this.#record(attempt, { step: "link_sent", again: "no" });
    return await this.#link(attempt, view, true);
  }

  // Waits on a request until it comes out: the box's answer, the person's word, the device's word that decides it, or the clock of the automatic part.
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one wait, five things that end it, in the order they take precedence
  async #await(
    attempt: Attempt,
    requestId: string,
    kind: Kind,
  ): Promise<
    | { readonly kind: "result"; readonly result: RequestResult }
    | { readonly kind: "no_login" }
    | { readonly kind: "stop"; readonly reason: StopReason; readonly why: string }
  > {
    for (;;) {
      if (attempt.over) {
        return { kind: "stop", reason: "timed_out", why: "over" };
      }
      const hold = attempt.hold;
      if (hold !== undefined && hold.requestId === requestId && hold.word.state === "needs_you") {
        const why = hold.word.why;
        // The device's own list is never "Not now": the hold says why, and the stop says it.
        if (why === "never_fill") {
          return { kind: "stop", reason: "your_never_fill", why: "holder" };
        }
        if (why === "vault_unreadable") {
          return { kind: "stop", reason: "vault_unreadable", why: "holder" };
        }
        if ((why === "no_password" || why === "no_username") && kind !== "code") {
          return { kind: "no_login" };
        }
        // A code the device holds no seed for, on a step that does not offer the emailed code: nothing in the mail will answer it, and no
        // device can. That is a plain stop at once.
        // (a texted code is no such step: its request has no mail look either, but it is the person's to type, and waited for)
        // (or whose look in the mail is over, or will not be: the site, a rival, another look or the counts said no, and `unlooked` says so when it is after the word)
        const asked = why === "no_seed" && kind === "code" && !attempt.texted ? this.#parts.signins.describe(requestId) : undefined;
        // (a result already queued for the request, such as the counts' `capped`, says more than the bare no_seed: it is read below)
        const answered = attempt.queue.some((each) => each.requestId === requestId || each.requestId === "");
        if (asked !== undefined && (asked.mail === false || (asked.mailOver && !answered))) {
          return { kind: "stop", reason: "held", why: "no_seed" };
        }
        // The words `stopAtTranscendence` names end the attempt in a plain stop as well. `level` is none of them: the person is asked, and waited for (`#askPerson`).
        const plain = stopAtTranscendence(why);
        if (plain !== undefined) {
          return { kind: "stop", reason: plain, why: "holder" };
        }
      }
      const at = attempt.queue.findIndex((each) => each.requestId === requestId || each.requestId === "");
      if (at >= 0) {
        const [{ result }] = attempt.queue.splice(at, 1) as [Queued];
        if (result.kind !== "mail") {
          return { kind: "result", result };
        }
        if (this.#parts.signins.describe(requestId)?.asked === true) {
          // (a device holds a seed for the code and asked the person: their answer still comes when no mail holds one, after a restart as before it)
          continue;
        }
        return { kind: "stop", ...this.#mailStop(kind, result.outcome) };
      }
      if ((await this.#sleep(attempt)) === "cap") {
        if (this.#parts.holders?.() === false) {
          return { kind: "stop", reason: this.#noHolderReason(), why: "cap" };
        }
        // A device that is connected and has said nothing: the attempt stops, as no one was asked anything.
        return { kind: "stop", reason: "no_device", why: "cap" };
      }
    }
  }

  // What the look in the mail came to, as the stop that ends the attempt, where no device asked the person for the code.
  #mailStop(kind: Kind, outcome: "none" | "unreadable" | "ambiguous"): { readonly reason: StopReason; readonly why: string } {
    if (kind !== "code") {
      return { reason: outcome === "ambiguous" ? "no_way_in" : "no_code", why: `link_${outcome}` };
    }
    return { reason: "no_code", why: outcome };
  }

  // Sleeps until something is told to the attempt or, while it works by itself, its clock runs out.
  #sleep(attempt: Attempt): Promise<"change" | "cap"> {
    return new Promise((resolve) => {
      const done = (how: "change" | "cap"): void => {
        stop?.();
        attempt.wake = undefined;
        resolve(how);
      };
      attempt.wake = () => done("change");
      const stop = attempt.personWaiting
        ? undefined
        : this.#later(Math.max(0, AUTO_CAP_MS + (this.#parts.signins.capExtraMs?.(attempt.runId) ?? 0) - this.#usedMs(attempt)), () => done("cap"));
      if (attempt.queue.length > 0 || attempt.over) {
        done("change");
      }
    });
  }

  // ---- submit

  // The fill went in: the machine presses the submit, as a person would. The page that goes on by itself (a code's last digit) is left alone. It presses only Enter in the
  // field it filled and the sign-in step's own button, and the box cannot say which form a button belongs to, so each press is first read by the press judge and goes only
  // when it neither pays nor sends: a Continue on a checkout, or a button of some other form, is held.
  async #submit(attempt: Attempt, before: View, field: Candidate): Promise<void> {
    this.#go(attempt, "submit");
    attempt.submitted = true;
    await this.#settle(SETTLE_MS);
    const now = await this.#read(attempt);
    if (now === undefined || attempt.over || this.#differs(before.observation, now.observation)) {
      return;
    }
    const host = hostOf(now.observation.url);
    const entered = await this.#enter(attempt, now, field, host);
    if (entered === "changed") {
      return;
    }
    // The Enter went in and the page kept its address and its fields: it is read again before any click, and a site that took the Enter in place (a "check your email" beside the same
    // field, a new alert of a refusal, or its button now disabled or gone: `tookInPlace`) is not pressed a second time: a second press sends a second mail or code, and two mails read as
    // ambiguous and a second code voids the first. An Enter that showed none of those is followed by the click, whatever else of the page ticked.
    const page = entered === "entered" ? await this.#read(attempt) : now;
    if (page === undefined || attempt.over || (entered === "entered" && tookInPlace(now.observation, page.observation))) {
      return;
    }
    const button = submitButton(page.observation);
    if (
      button !== undefined &&
      (await this.#clear(attempt, { control: { role: button.role, ...(button.name === undefined ? {} : { name: button.name }) } }, page))
    ) {
      this.#parts.signins.acted(attempt.runId, this.#now(), host);
      await this.#act(attempt, "click", nodeArgs(button));
      await this.#changed(attempt, before.observation);
    }
  }

  // Enter in the field the fill went into, as the page shows it now (`now`): `changed` when the page then went on, `entered` when the box took it and the page kept its address and fields,
  // `not_entered` when no such field was found, the press judge held it or the box refused it.
  async #enter(attempt: Attempt, now: View, field: Candidate, host: string | undefined): Promise<"changed" | "entered" | "not_entered"> {
    const target = now.observation.nodes.find(
      (node) =>
        node.ref !== undefined &&
        FIELD_ROLES.has(node.role) &&
        node.role === field.node.role &&
        nameOf(node) === nameOf(field.node) &&
        kindOf(node) === kindOf(field.node),
    );
    if (
      target === undefined ||
      !(await this.#clear(attempt, { key: "enter", control: { role: target.role, ...(target.name === undefined ? {} : { name: target.name }) } }, now))
    ) {
      return "not_entered";
    }
    this.#parts.signins.acted(attempt.runId, this.#now(), host);
    const entered = await this.#act(attempt, "press", { ...nodeArgs(target), keys: "enter" });
    if (await this.#changed(attempt, now.observation)) {
      return "changed";
    }
    return entered ? "entered" : "not_entered";
  }

  // Whether the press judge reads a press of the machine's own as neither a payment nor a send; anything else, and a press it could not read, is not made.
  async #clear(attempt: Attempt, press: Press, view: View): Promise<boolean> {
    if (attempt.over) {
      return false;
    }
    const verdict = await this.#bounded(JUDGE_MS, () => this.#parts.judge(attempt.runId, press, view.text));
    return verdict === "none";
  }

  // One press or click of the machine's own, bounded; whether the box took it.
  async #act(attempt: Attempt, op: "press" | "click", args: { readonly [name: string]: HostArg }): Promise<boolean> {
    return (await this.#actWhy(attempt, op, args)).done;
  }

  // The same, with the box's code when it refused (a fixed word of its own, or `timed_out` for no answer in time, else the outcome's word): the record of a pick that could not be made says it.
  async #actWhy(
    attempt: Attempt,
    op: "press" | "click",
    args: { readonly [name: string]: HostArg },
  ): Promise<{ readonly done: boolean; readonly code: string }> {
    if (attempt.over) {
      return { done: false, code: "over" };
    }
    const answer = await this.#bounded(ACT_MS, () => this.#parts.own(op, args, attempt.runId, this.#parts.where(attempt.runId)));
    if (answer?.outcome !== "done") {
      const code = answer !== undefined && "code" in answer && typeof answer.code === "string" ? answer.code : (answer?.outcome ?? "timed_out");
      return { done: false, code };
    }
    attempt.restored = false;
    attempt.pressedSinceType = true;
    this.#stepRan(attempt);
    this.#did(attempt, didLine(op, { role: String(args.role ?? ""), name: typeof args.name === "string" ? args.name : undefined }));
    return { done: true, code: "" };
  }

  // A login step ran: only one after the way in was seen on the site counts for absence, and never the probe's own disclosure.
  #stepRan(attempt: Attempt): void {
    if (countsAsStep(attempt)) {
      attempt.acted = true;
    }
  }

  /** Lab only: one line to the task's record of what the flow did (after the box took it, never for a wipe, a fill of a saved login or a failed act). */
  #did(attempt: Attempt, line: string): void {
    attempt.box.did?.(line);
  }

  // The page after a submit or a press: given a moment to settle, then up to 8 seconds for its address or its fields to change.
  async #changed(attempt: Attempt, before: Observation): Promise<boolean> {
    await this.#settle(SETTLE_MS);
    for (let waited = 0; waited <= CHANGE_WAIT_MS && !attempt.over; waited += CHANGE_POLL_MS) {
      const now = await this.#read(attempt);
      if (now === undefined) {
        return false;
      }
      if (this.#differs(before, now.observation)) {
        return true;
      }
      await this.#settle(CHANGE_POLL_MS);
    }
    return false;
  }

  #differs(before: Observation, now: Observation): boolean {
    return addressOf(before.url) !== addressOf(now.url) || fieldsSignature(before) !== fieldsSignature(now);
  }

  // The site's own way in by a code or a link: pressed on the same site, on a signed-out sign-in step only, never another company's, and only when the press judge reads it
  // as neither a payment nor a send; the page is read anew after it.
  async #press(attempt: Attempt, view: View, button: ObservedNode | undefined): Promise<"again" | "done"> {
    const page = view.observation;
    if (button === undefined || attempt.wayIns >= MAX_WAY_INS) {
      return await this.#noFields(attempt, { text: view.text, observation: page }, true);
    }
    if (!(await this.#clear(attempt, { control: { role: button.role, ...(button.name === undefined ? {} : { name: button.name }) } }, view))) {
      return attempt.over ? "done" : await this.#noFields(attempt, view, true);
    }
    // (a button that only shows the email form, "Continue with email", sends nothing: it neither waits on a mail nor counts as one sent; the same button pressed with an address in the form is the submit
    // that sends it, and the page's state says which: no filled field on it and none typed by this attempt is a reveal)
    const sends = !(
      REVEALS_EMAIL.test(nameOf(button)) &&
      attempt.own !== "typed" &&
      !page.nodes.some((node) => FIELD_ROLES.has(node.role) && node.states.includes("filled"))
    );
    if (sends && this.#mailHeld(attempt)) {
      // (the site's code or link way would send another mail while the one sent is not used)
      return await this.#waitOnSentMail(attempt, view);
    }
    attempt.wayIns += 1;
    this.#go(attempt, "ask_code");
    this.#backToWork(attempt);
    this.#parts.signins.dropOpen(attempt.runId);
    attempt.submitted = true;
    this.#parts.signins.acted(attempt.runId, this.#now(), hostOf(page.url));
    await this.#act(attempt, "click", nodeArgs(button));
    this.#mailSent(attempt, sends);
    await this.#changed(attempt, page);
    return "again";
  }

  // ---- a page with nothing to fill

  async #noFields(attempt: Attempt, view: View, afterWayIns = false): Promise<"again" | "done"> {
    const page = view.observation;
    const words = wordsOf(page);
    if (!afterWayIns) {
      if (words.some((word) => LINK_SENT.test(word)) && attempt.wayIns <= MAX_WAY_INS) {
        return await this.#link(attempt, view);
      }
      const button = wayIn(page);
      if (button !== undefined && attempt.wayIns < MAX_WAY_INS) {
        return await this.#press(attempt, view, button);
      }
    }
    if (words.some((word) => PASSKEY.test(word))) {
      await this.#stop(attempt, "passkey", "page");
      return "done";
    }
    if (attempt.submitted) {
      return await this.#submittedEnd(attempt, view, afterWayIns);
    }
    return await this.#needsStep(attempt, page);
  }

  // A page with nothing to fill after a submit: an error stops the attempt; in lab the verdict is a fresh load of the site (`#afterSubmit`); the default mode tells it signed in only when the
  // page asks for no step (`stillAsks`), else the task is handed the page (`needs_step`).
  async #submittedEnd(attempt: Attempt, view: View, afterWayIns: boolean): Promise<"again" | "done"> {
    const refusal = refusedOnPage(view.observation);
    if (refusal) {
      await this.#stop(attempt, attempt.passwordFilled ? "wrong_password" : "no_way_in", "error");
      return "done";
    }
    if (attempt.errand !== undefined) {
      return await this.#afterSubmit(attempt, view, afterWayIns);
    }
    if (stillAsks(view.observation)) {
      // (a push approval, a "verify it's you" or the site's own sign-in control: no sign-in yet; the task presses the site's own step)
      return await this.#needsStep(attempt, view.observation, true);
    }
    await this.#conclude(attempt, `${signedInLine(attempt.site)}\n${view.text}`, "signed_in");
    return "done";
  }

  // Lab: a page with no field and no error after a submit is no proof of anything (a "check your inbox" page may still be drawing): the verdict is a fresh load of the site (`#verify`).
  // Signed in ends it; a page that says a link was sent goes to the link look; any other sign of signed out asks the task for the site's own step; no sign at all is told as it is.
  async #afterSubmit(attempt: Attempt, view: View, afterWayIns: boolean): Promise<"again" | "done"> {
    const mayLink = !afterWayIns && attempt.wayIns <= MAX_WAY_INS;
    // (a page still drawing its "check your inbox" words is looked at once more before the site is loaded anew: the load may not bring the words back)
    const said = mayLink ? await this.#sentOnPage(attempt, view) : undefined;
    if (said !== undefined) {
      return await this.#link(attempt, said);
    }
    const probed = await this.#verify(attempt, "end", view.observation.url);
    if (await this.#endsAt(attempt, probed)) {
      return "done";
    }
    // (only a page of the attempt's own site is handed to the look in the mail: a load that went on elsewhere is never)
    const last = probed.last;
    if (mayLink && probed.linkSent && last !== undefined && siteOfUrl(last.observation.url) === attempt.site) {
      return await this.#link(attempt, { text: last.text, observation: last.observation });
    }
    return await this.#needsStep(attempt, view.observation, true);
  }

  // The page the sign-in is at, looked at once more after a moment: the view of it when it says a sign-in link was emailed and is the attempt's own site's, else nothing.
  async #sentOnPage(attempt: Attempt, view: View): Promise<View | undefined> {
    const seen = wordsOf(view.observation).some((word) => LINK_SENT.test(word)) ? view : await this.#peek(attempt);
    return seen !== undefined && siteOfUrl(seen.observation.url) === attempt.site && wordsOf(seen.observation).some((word) => LINK_SENT.test(word))
      ? seen
      : undefined;
  }

  // The page as it is a second later, read without being the attempt's next round.
  async #peek(attempt: Attempt): Promise<View | undefined> {
    await this.#settle(CHANGE_POLL_MS);
    if (attempt.over) {
      return undefined;
    }
    const text = await this.#bounded(LOOK_MS, () => this.#parts.look(attempt.runId));
    const read = text === undefined ? undefined : readObservation(text);
    return text !== undefined && read?.ok === true ? { text, observation: read.observation } : undefined;
  }

  // `needs_step`: the task is told once, and the attempt waits for it to press the site's own way and ask again; the third time it stops.
  // Lab: before the task is told, the site is loaded anew and read (`#verify`): a person already signed in is told so by the probe (the task never judges it from a page), never by the task's own read.
  async #needsStep(attempt: Attempt, page?: Observation, probed = false): Promise<"done"> {
    // (a page of an identity provider, such as a 2-step prompt, keeps its place: the site is loaded anew only from a page of the attempt's own site, or one that is none)
    const here = page === undefined || (siteOfUrl(page.url) === attempt.site && !atProviderHost(page.url));
    if (attempt.errand !== undefined && !probed && here) {
      const seen = await this.#verify(attempt, "start", page?.url);
      if (attempt.over) {
        return "done";
      }
      if (isVerified(seen.verdict)) {
        await this.#finish(attempt, alreadyLine(attempt.site), seen.verdict);
        return "done";
      }
      if (page !== undefined) {
        await this.#backToLanding(attempt, page.url);
      }
    }
    attempt.needsSteps += 1;
    if (attempt.needsSteps >= MAX_NEEDS_STEP) {
      await this.#stop(attempt, "no_way_in", "needs_step");
      return "done";
    }
    this.#go(attempt, "needs_step");
    // A task that is handed the page and never comes back ends with no sign-in: its last message (or the chat, when it wrote none) says so (`unmetLine`).
    if (attempt.errand !== undefined) {
      this.#markUnmet(attempt, "needs_step");
    }
    this.#parts.signins.dropOpen(attempt.runId);
    attempt.running = false;
    this.#pauseClock(attempt);
    this.#parts.released?.(attempt.id);
    await this.#parts.tell(attempt.runId, NEEDS_STEP).catch((error: unknown) => this.#parts.failed(error));
    return "done";
  }

  #pauseClock(attempt: Attempt): void {
    if (attempt.clockAt !== undefined) {
      attempt.autoMs += this.#now() - attempt.clockAt;
      attempt.clockAt = undefined;
    }
  }

  // The page says a sign-in link was emailed: the look in the person's mail opens it in the task's tab.
  async #link(attempt: Attempt, view: View, again = false): Promise<"again" | "done"> {
    if (!again) {
      this.#go(attempt, "link_sent");
      // (the page says the site emailed a link: the mail is out, whichever way it was asked for)
      this.#mailSent(attempt, maySendMail(attempt.ledger, this.#now()));
    }
    this.#say(attempt, WORDS.mail);
    const asked = await this.#bounded(ACT_MS, () => this.#parts.signins.askLink(attempt.runId, view.observation.url, this.#parts.where(attempt.runId)));
    if (asked === "update_needed") {
      await this.#stop(attempt, "no_device", "update_needed");
      return "done";
    }
    if (typeof asked !== "object") {
      return await this.#noFields(attempt, view, true);
    }
    this.#go(attempt, "open_link");
    attempt.request = asked.requestId;
    const offer = this.#parts.signins.describe(asked.requestId);
    const sites = offer === undefined ? undefined : this.#sitesOf(offer);
    if (sites !== undefined && (sites.wide !== attempt.site || !this.#atLoginSite(attempt, sites.login))) {
      await this.#offSite(attempt, view, sites);
      return "done";
    }
    attempt.loginSite ??= sites?.login;
    attempt.waitKind = "identifier";
    this.#keep();
    const linkSite = sites?.login ?? attempt.loginSite;
    if (this.#approves(attempt, linkSite)) {
      this.#parts.signins.approve(asked.requestId, linkSite);
    }
    return await this.#awaitLink(attempt, view, asked.requestId);
  }

  // The wait on the request for the emailed link, from its opening or after a restart.
  async #awaitLink(attempt: Attempt, view: View, requestId: string): Promise<"again" | "done"> {
    const done = await this.#await(attempt, requestId, "identifier");
    if (attempt.over) {
      return "done";
    }
    if (done.kind === "stop") {
      await this.#stop(attempt, done.reason, done.why);
      return "done";
    }
    if (done.kind !== "result") {
      await this.#stop(attempt, "no_way_in", done.kind);
      return "done";
    }
    return await this.#resulted(attempt, view, { node: { depth: 0, role: "text", states: [] }, kind: undefined }, "identifier", done.result);
  }

  // ---- a block or a check

  async #blocked(attempt: Attempt, page: Observation): Promise<"again" | "done"> {
    this.#go(attempt, "blocked");
    if (attempt.movedDevice || !(await this.#move(attempt, page))) {
      await this.#stop(attempt, "blocked", attempt.movedDevice ? "chrome" : "cloud");
      return "done";
    }
    return "again";
  }

  // The cloud browser is turned away or a check stands: the task's page goes on in the person's Chrome (the existing move), once.
  async #move(attempt: Attempt, page: Observation): Promise<boolean> {
    return (await this.#moveWhy(attempt, page)).moved;
  }

  // The move, and in lab the fixed word of why it did not go. With the lab errand the move opens the errand's own site in their Chrome (`moveDevice`'s second argument); the default mode asks
  // as it always did, for the page it was turned away from.
  async #moveWhy(attempt: Attempt, page: Observation): Promise<{ readonly moved: boolean; readonly no?: MoveNo }> {
    this.#go(attempt, "move_device");
    this.#say(attempt, movingWord(this.#parts.computer?.(attempt.runId)));
    const errand = attempt.errand !== undefined ? { site: attempt.errand.site } : undefined;
    const answer = await this.#bounded(ACT_MS, () => attempt.box.moveDevice(page, errand));
    const moved = answer === true;
    if (moved) {
      attempt.movedDevice = true;
      this.#say(attempt, WORDS.working);
      return { moved };
    }
    return answer === "outside" || answer === "no_chrome" || answer === "chrome_refused" ? { moved, no: answer } : { moved };
  }

  async #check(attempt: Attempt): Promise<"again" | "done"> {
    this.#go(attempt, "check");
    this.#say(attempt, WORDS.check);
    if (attempt.movedDevice || this.#parts.where(attempt.runId) === "chrome") {
      return await this.#cardCheck(attempt);
    }
    // Many checks pass by themselves in a real browser: wait first, then the task's own tries at it, then the person's Chrome.
    this.#go(attempt, "wait_check");
    for (let waited = 0; waited < CHECK_WAIT_MS && !attempt.over; waited += CHECK_POLL_MS) {
      await this.#settle(CHECK_POLL_MS);
      const now = await this.#read(attempt);
      if (now === undefined) {
        return "again";
      }
      if (standingOf(now.observation, {}) !== "check") {
        return "again";
      }
    }
    this.#go(attempt, "solve_check");
    for (attempt.checks = 0; attempt.checks < CHECK_TRIES && !attempt.over; attempt.checks += 1) {
      const now = await this.#read(attempt);
      if (now === undefined || standingOf(now.observation, {}) !== "check") {
        return "again";
      }
      if (await this.#move(attempt, now.observation)) {
        return "again";
      }
      await this.#settle(CHECK_POLL_MS);
    }
    await this.#stop(attempt, "check", "cloud");
    return "done";
  }

  // The check stands in the person's Chrome too: the attempt stops, and the task is told.
  async #cardCheck(attempt: Attempt): Promise<"again" | "done"> {
    await this.#stop(attempt, "check", "chrome");
    return "done";
  }

  // ---- the end

  async #stop(
    attempt: Attempt,
    reason: StopReason,
    why: string,
    said?: { readonly code?: string; readonly words?: string; readonly line?: string },
  ): Promise<void> {
    if (reason === "wrong_password") {
      // The saved login was refused: no later attempt of this task at this site fills it again.
      this.#wrong.add(wrongKey(attempt.runId, attempt.site));
    }
    await this.#wipeOwn(attempt);
    if (attempt.over) {
      // (cancelled while the field was being cleared: the cancel already ended the attempt)
      return;
    }
    this.#go(attempt, "stopped", `${reason}:${why}`, said?.code === undefined ? undefined : { step: "stopped", code: said.code });
    if (attempt.ledger !== undefined && isTerminal(reason, why)) {
      // (the next door for this site in the run is answered with this stop's line and starts nothing: nothing a retry does can change it)
      attempt.ledger.terminal = said?.line ?? stoppedLine(reason, attempt.site, undefined);
    }
    attempt.unmetWhy = said?.words ?? stopWords(reason, attempt.site, reason === "no_code" ? this.#parts.signins.mailWindow?.(attempt.runId) : undefined);
    // (no stop line: a stop is the task's to say, and the run often goes on and signs in past it; the `box.signin` step above is the operator's record of it)
    await this.#finish(
      attempt,
      said?.line ?? stoppedLine(reason, attempt.site, reason === "no_code" ? this.#parts.signins.mailWindow?.(attempt.runId) : undefined),
      undefined,
    );
  }

  // The word the record's `told` line says the attempt ended with.
  #toldOutcome(step: FlowStep | undefined, attempt: Attempt): string {
    if (step === "signed_in" || step === "needs_step") {
      return step;
    }
    return attempt.toldUnknown === true ? "unknown" : "stopped";
  }

  // The one message the task reads: the attempt is over, its requests and card end with it, and the task's wait on it is let go.
  async #finish(attempt: Attempt, text: string, step: FinishStep): Promise<void> {
    await this.#conclude(attempt, text, step);
  }

  // `#finish` with any step: the lab's ends take only `FinishStep` (a signed in outcome needs the probe's `Verified`); the default mode's own end (no errand, no probe) is the one other caller.
  async #conclude(attempt: Attempt, text: string, step: FlowStep | undefined): Promise<void> {
    if (attempt.over) {
      return;
    }
    if (step !== undefined) {
      this.#go(attempt, step);
    }
    if (attempt.errand !== undefined && attempt.personShown) {
      // (any end of the errand ends the run's sign-in wait: a run told it needs them is told it does not, before the outcome, so no stop leaves it waiting on a question the errand
      // did not write; only `ask_way` and `chooserLine` hand the task a question to ask, and the run waits on the task's own words then)
      attempt.personShown = false;
      attempt.box.needsPerson?.(false, attempt.id);
    }
    this.#end(attempt);
    if (attempt.errand !== undefined) {
      this.#markUnmet(attempt, step);
    }
    if (step === "signed_in") {
      if (attempt.ledger !== undefined) {
        attempt.ledger.mailSentAt = undefined;
        attempt.ledger.terminal = undefined;
      }
      attempt.box.signedIn?.();
      this.#rememberPick(attempt, attempt.site);
    }
    const heard = await this.#parts.tell(attempt.runId, text).catch((error: unknown) => {
      this.#parts.failed(error);
      return true;
    });
    logSignin(this.#parts.log, attempt.runId, {
      step: "told",
      outcome: this.#toldOutcome(step, attempt),
      live: heard ? "yes" : "no",
    });
    if (!heard) {
      // The run is gone (it ended first): the chat's turns are told the line, never the page that follows it.
      this.#parts.unheard?.(attempt.runId, text.split("\n")[0] ?? text);
    }
  }

  // Lab: an errand's stop, or its end the check could not confirm, is the run's to say first in its final message (`unmetLine`); a verified sign-in takes that site's mark back and keeps the
  // site from being marked again in the run: a call past the cap, which only re-tells the last line, and a later end at a site already verified change nothing.
  #markUnmet(attempt: Attempt, step: FlowStep | undefined): void {
    const { runId, site } = attempt;
    const verifiedKey = `${runId} ${site}`;
    if (step === "signed_in") {
      this.#verifiedSites.add(verifiedKey);
      if (this.#verifiedSites.size > 64) {
        this.#verifiedSites.delete(this.#verifiedSites.values().next().value as string);
      }
      if (this.#unmet.get(runId)?.site === site) {
        this.#unmet.delete(runId);
      }
      return;
    }
    if ((attempt.step !== "stopped" && attempt.step !== "needs_step") || this.#verifiedSites.has(verifiedKey)) {
      return;
    }
    const reason = attempt.unmetWhy ?? (attempt.step === "needs_step" ? `${site} doesn't show you signed in yet.` : "the sign-in did not finish.");
    this.#unmet.delete(runId);
    this.#unmet.set(runId, { site, line: notSignedInLine(site, reason) });
    if (this.#unmet.size > 64) {
      this.#unmet.delete(this.#unmet.keys().next().value as string);
    }
  }

  /** Lab: the line a run's final message starts with, once, when its last sign-in errand ended with no verified sign-in; undefined for a run with none, or one that signed in. */
  unmetLine(runId: string): string | undefined {
    const line = this.#unmet.get(runId)?.line;
    this.#unmet.delete(runId);
    return line;
  }

  // Ends the attempt without a word: its requests end (the card with them), its wait is let go, and what waits on it wakes to see it over.
  #end(attempt: Attempt, dropRequests = true): void {
    if (attempt.over && !this.#attempts.has(attempt.id)) {
      return;
    }
    attempt.over = true;
    attempt.running = false;
    this.#attempts.delete(attempt.id);
    this.#reads.delete(attempt.id);
    this.#pages.delete(attempt.id);
    if (this.#byRun.get(attempt.runId) === attempt) {
      this.#byRun.delete(attempt.runId);
    }
    if (dropRequests) {
      this.#parts.signins.dropOpen(attempt.runId);
    }
    // A code held for the attempt goes with it: never used by another, or at another site.
    this.#parts.signins.dropHeld(attempt.runId);
    this.#keep();
    this.#parts.released?.(attempt.id);
    attempt.wake?.();
  }

  // ---- kept across a restart

  // The attempts that work, and the sites where a saved login was called wrong, written sealed beside the open requests (`signin-keeper.ts`).
  #keep(): void {
    const keep = this.#parts.keep;
    if (keep === undefined) {
      return;
    }
    const now = this.#now();
    const attempts: KeptAttempt[] = [...this.#attempts.values()]
      .filter((each) => each.running && !each.over)
      .map((each) => ({
        id: each.id,
        runId: each.runId,
        site: each.site,
        ...(each.as === undefined ? {} : { as: each.as }),
        byCode: each.byCode,
        ...(each.texted ? { texted: true as const } : {}),
        ...(each.codeAsk === undefined ? {} : { codeAsk: each.codeAsk }),
        named: each.named,
        own: each.own,
        approved: each.approved,
        ...keptSites(each),
        word: each.word,
        autoMs: each.autoMs + (each.clockAt === undefined ? 0 : now - each.clockAt),
        personWaiting: each.personWaiting,
        needsSteps: each.needsSteps,
        wayIns: each.wayIns,
        tries: [...each.tries.entries()],
        passwordRefused: each.passwordRefused,
        passwordFilled: each.passwordFilled,
        submitted: each.submitted,
        movedDevice: each.movedDevice,
        barred: each.barred,
        ...(each.request === undefined ? {} : { request: each.request }),
        ...(each.waitKind === undefined ? {} : { waitKind: each.waitKind }),
      }));
    const wrong = [...this.#wrong].map((key) => {
      const [runId = "", site = ""] = key.split("\u0000");
      return { runId, site };
    });
    keep.save({ attempts, wrong });
  }

  /**
   * At start, after the requests are back: an attempt kept from before a restart or an eviction runs again for its task, which still waits on it, and goes on waiting on
   * the request it waited on (the request is the device's; the attempt is what its answer is told to). One whose task is gone is dropped with its record. It has no work
   * object of its own task any more, so it cannot move to the person's Chrome, and the task is handed over already.
   */
  restore(taskLives: (runId: string) => boolean): void {
    const kept = this.#parts.keep?.load();
    if (kept === undefined) {
      return;
    }
    for (const each of kept.wrong) {
      if (taskLives(each.runId)) {
        this.#wrong.add(wrongKey(each.runId, each.site));
      }
    }
    for (const each of kept.attempts) {
      if (this.#byRun.has(each.runId) || this.#attempts.has(each.id) || !taskLives(each.runId)) {
        continue;
      }
      const attempt = this.#newAttempt(each.runId, each.site, this.#parts.boxFor?.(each.runId) ?? RESUMED_BOX, {
        site: each.site,
        bound: "hint",
        resumes: true,
      });
      this.#attempts.delete(attempt.id);
      Object.assign(attempt, {
        id: each.id,
        as: each.as,
        byCode: each.byCode,
        texted: each.texted === true,
        codeAsk: each.codeAsk,
        named: each.named,
        own: each.own,
        approved: each.approved,
        ...restoredSites(each),
        word: isFixedWord(each.word) ? each.word : WORDS.working,
        autoMs: each.autoMs,
        personWaiting: each.personWaiting,
        needsSteps: each.needsSteps,
        wayIns: each.wayIns,
        tries: new Map(each.tries),
        passwordRefused: each.passwordRefused,
        passwordFilled: each.passwordFilled,
        submitted: each.submitted,
        movedDevice: each.movedDevice,
        barred: each.barred,
        request: each.request,
        waitKind: each.waitKind,
        running: true,
        restored: true,
        clockAt: each.personWaiting ? undefined : this.#now(),
      });
      this.#attempts.set(attempt.id, attempt);
      this.#record(attempt, { step: "restored_attempt" });
      void this.#run(attempt, true).catch((error: unknown) => {
        this.#parts.failed(error);
        void this.#stop(attempt, "timed_out", "error");
      });
    }
    this.#keep();
  }
}
