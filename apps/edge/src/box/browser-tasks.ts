// Browser tasks in your Sylo's Durable Object (the commands spec, rules 82 to 88 and 100 to 103): each task's way to the box, the box's
// life told when a task starts, waits and ends, the person's logins brought into each new box and saved back when a task ends, every few
// minutes while one works, and before the box parks, an opened browser's page opened and its box parked at its end, and the live view told
// when a task ends or the box goes; and a payment at a checkout, read by the box, approved by the person and pressed by the box again only
// as approved, with the site's own card or one from the person's card store. Everything per person lives in this instance and the object's
// own storage; the module holds no state. After each of a task's calls, the downloads the box kept for its window are taken from it and their
// words read, for the command line to keep as documents; an upload brings a document's file into a page's file field.
import { addressToGoOn, CHECK_TRIES, isVerificationAddress, type Seen, serverErrorOf, standingOf } from "@sylo/cli/challenge";
import { CommandError } from "@sylo/cli/command";
import {
  type ApprovedCheckout,
  type Browser,
  type BrowserAnswer,
  type BrowserCall,
  type BrowserDownload,
  type CheckoutAsked,
  type CheckoutPressed,
  type Checkouts,
  type FillAsked,
  type FillField,
  type HostCallOptions,
  type JudgedPress,
  type OpenFailure,
  type Outbound,
  PageMemory,
  type PressVerdict,
  type UploadFile,
  type UploadFileRead,
} from "@sylo/cli/context";
import { judgedPress, wordsShowMoney } from "@sylo/cli/namespaces/browser";
import { extractText } from "@sylo/loop/attachment-extract";
import { HELD_IN_CHROME_HINT, THEIR_CHROME_LAB_HINT } from "@sylo/loop/chrome-gate";
import type { Work } from "@sylo/loop/hosts";
import { START_PAGE_TAIL } from "@sylo/loop/prompt";
import type { BrowserRunsHost, ChromeMiss, RunWork } from "@sylo/loop/runs";
import { OPEN_IDLE_MS } from "@sylo/loop/runs";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { Press } from "@sylo/protocol/box/checkout";
import { type DownloadRecord, downloadMedia, readBoxDownloads } from "@sylo/protocol/box/downloads";
import { atIdentityPage, type ProviderFlow } from "@sylo/protocol/box/identity-pages";
import { currentTab, type Observation, readObservation, readTabLines, type TabLine, writeTabLine } from "@sylo/protocol/box/observation";
import {
  ARCHIVE_PART_BYTES,
  type BoxCheckout,
  boxCallBudgetMs,
  CALL_DEADLINE_CODE,
  CHROME_RESTARTED,
  classifyBoxOp,
  DOWNLOAD_MINOR,
  DOWNLOAD_PART_BYTES,
  EXTRACT_MINOR,
  fitsBoxArg,
  HARD_WIDGETS_MINOR,
  HOLD_MINOR,
  LOGINS_FIRST_MINOR,
  OLDER_BROWSER,
  ONE_TIME_CODE_MINOR,
  observingOps,
  RICH_PAGE_MINOR,
  readBoxCheckout,
  readBoxLook,
  readBoxLookKept,
  readBoxPressed,
  UPLOAD_PART_BYTES,
  usesHardWidgets,
  usesWholePage,
  WHOLE_PAGE_MINOR,
  WINDOW_MINOR,
} from "@sylo/protocol/box/ops";
import { registrableDomain } from "@sylo/protocol/box/registrable-domain";
import { scopeOf } from "@sylo/protocol/box/scope";
import { VIEW_GRACE_MS } from "@sylo/protocol/box/view";
import { MAX_FILE_BYTES } from "@sylo/protocol/client/files";
import { type BoxBridge, ChromeUnreachable, chromeAwayTooLong, chromeNotConnected, chromeRestarted, chromeSubject, chromeUnreachable } from "../box-host.ts";
import { hostOf, type Reached } from "../chosen-place.ts";
import type { LookPages } from "../dev-bench.ts";
import { mentionedSites } from "../job-site.ts";
import type { Log } from "../log.ts";
import { agreedVerdict, judgementText, PRESS_JUDGE_MS, type PressJudge, type PressJudgement, type QuestionJudge } from "../model/press-judge.ts";
import { type OutboundCheck, whereTextsGo } from "../outbound.ts";
import { type CardForm, cardFormOfLook } from "./card-form.ts";
import type { ChromeSessions } from "./chrome-session.ts";
import type { BoxAccess, BoxHooks, BoxStatus, Kept, StopReason } from "./life.ts";
import type { KeptLogins, LoadedLogins, LoginsVault } from "./logins.ts";
import { type ChromeRefusal, chromeRefusal, noBrowserAtHome, type PairedBrowser, type TaskBox, type Where } from "./mac-route.ts";
import { bindSite, siteNameOf, siteOfHost } from "./named-site.ts";
import type { Payments } from "./payments.ts";
import { CHROME_AWAY_WAIT_MS, mayGoOnInCloud } from "./place.ts";
import type { BoxEndpoint } from "./platform.ts";
import { unnamedRecipients } from "./press-recipients.ts";
import { PROFILE_WAIT_MS } from "./profile-keys.ts";
import { type SiteSignIn, signInTyping, siteOfAddress, type TypingSeen, takesNewPassword } from "./sign-in-typing.ts";
import { type Door, type ErrandStart, namesChrome, whereFromOf } from "./signin-errand.ts";
import type { MoveNo, SignInFlows } from "./signin-flow.ts";
import { logSignin } from "./signin-record.ts";
import type { SignIns } from "./signins.ts";
import type { BoxThumbs } from "./thumbs.ts";
import type { BoxViews } from "./views.ts";
import { NO_TASK, Windows, type WindowsOwn } from "./windows.ts";

/** While a task works, its logins are saved again once this long has passed since the last save. */
export const SAVE_EVERY_MS = 5 * 60_000;
/**
 * The logins a start fetches beside its container are used by its `afterStart` only if they were fetched this recently; older, they are fetched
 * again, as a fetch that began for a start that failed is not trusted for the next. A start to ready takes well under this.
 */
/** How many node lines of the looks narrowed with `--find` since the last full look are kept for the typing boundary. */
const MAX_NARROWED_NODES = 600;
const PREFETCH_FRESH_MS = 90_000;
/** The longest the early fetch of the logins is waited for: the wait for the `profile` key and the backend's answer. Past it the fetch is made again. */
const PREFETCH_MAX_MS = PROFILE_WAIT_MS + 20_000;
/**
 * How long a box started because a model began writing a browser task's command waits for that task to launch before it is let go, and how long
 * after one let go no other is started this way: what a command that never came costs is bounded to this much box time every two minutes.
 */
const EXPECTED_MS = 45_000;
const EXPECTED_COOLDOWN_MS = 120_000;
/** The most tabs a new box opens again of those a park closed. */
const MAX_REOPENED_TABS = 8;
/** The ops that make the browser they went to the one a task works in: they open a page or a tab there, or switch to one. */
const CHANGES_TAB = ["open", "tabs_new", "tabs_switch"] as const;
/** The ops that load a page or change the tab in view: a provider flow the sign-in followed does not carry across one the task made. */
const NAVIGATING_OPS = ["open", "tabs_new", "tabs_switch", "back", "forward", "reload", "navigate"] as const;

/**
 * The box's start is under way or done for a task's call; otherwise the call fails as the box being unreachable, or, where your Sylo lives on
 * their computer, there being no browser of its own (the commands spec, rule 214).
 */
/** The log's fixed word for why a task left Sylo's browser, only for a page that would not load (the box being down is the step's own name). */
function cloudWhy(why: "down" | "load_failed"): { readonly why?: "load_failed" } {
  return why === "load_failed" ? { why } : {};
}

function mustBeRunning(status: BoxStatus): void {
  if (status.state === "running") {
    return;
  }
  if (status.state === "unavailable" && status.reason === "home") {
    throw noBrowserAtHome();
  }
  throw unreachable();
}

/**
 * What an observing op of a task carries as the rich layout (the browser-box spec, rule 197): `layout` `rich` when the lab mode asks for it and the browser speaks minor 38,
 * else its `section` dropped, which an earlier minor refuses. The one place `layout` is named; every other call is as the task made it.
 */
export function observingArgs(op: string, args: HostCallArgs, minor: number | undefined): HostCallArgs {
  if (!observingOps.has(op)) {
    return args;
  }
  const { section, ...rest } = args;
  // `back` takes `layout` only from minor 42: the op's table left it out before, and a box of then refuses the call with it.
  const rich = (minor ?? 0) >= (op === "back" ? WHOLE_PAGE_MINOR : RICH_PAGE_MINOR);
  if (rich) {
    return { ...args, layout: "rich" };
  }
  return section === undefined ? args : rest;
}

/**
 * What a typing call carries as the leave to put into a one-time code's field (the browser-box spec, change `typed-one-time-code`): `code` `true` when the lab mode asks for it and the
 * browser speaks minor 40, else any `code` dropped, which an earlier minor refuses and which a task never names. The one place `code` is named; every other call is as the task made it.
 */
export function typingArgs(op: string, args: HostCallArgs, minor: number | undefined): HostCallArgs {
  if (op !== "type" && op !== "press") {
    return args;
  }
  const { code: _named, ...rest } = args;
  return (minor ?? 0) >= ONE_TIME_CODE_MINOR ? { ...rest, code: true } : rest;
}

/**
 * The answer a call to `extract` gets without being sent (the browser-box spec, rule 198): `unsupported` where no lab mode allows it, and from a browser below minor 39. The
 * one place the op is let out; undefined for any other op, and for `extract` where both hold.
 */
export function extractRefusal(op: string, minor: number | undefined): BrowserAnswer | undefined {
  return op === "extract" && (minor ?? 0) < EXTRACT_MINOR ? { outcome: "refused", code: "unsupported" } : undefined;
}

/** What a browser of `minor` answers an upload of `count` files without being sent it: none takes a file before minor 11, and several go to one field from 46. */
function uploadUnsent(minor: number, count: number): BrowserAnswer | undefined {
  if (minor < DOWNLOAD_MINOR) {
    return { outcome: "refused", code: "unsupported" };
  }
  return count > 1 && minor < HARD_WIDGETS_MINOR ? { outcome: "refused", code: "unsupported", detail: OLDER_BROWSER } : undefined;
}

/** A node no file field, to a browser before minor 46: it pressed nothing, being older, and the answer says so (`OLDER_BROWSER`), not that no picker opened. */
function olderUpload(answer: BrowserAnswer, minor: number): BrowserAnswer {
  const plain = answer.outcome === "refused" && answer.code === "wrong_kind" && answer.detail === undefined;
  return plain && minor < HARD_WIDGETS_MINOR ? { ...answer, detail: OLDER_BROWSER } : answer;
}

/** Which file of an upload's `count` the one at `at` is, as its parts say it (browser-box spec, rule 142): nothing for a single file. */
function severalOf(at: number, count: number): Readonly<Record<string, string>> {
  if (count === 1) {
    return {};
  }
  if (at === 0) {
    return { several: "first" };
  }
  return { several: at === count - 1 ? "last" : "next" };
}

/**
 * The answer a call gets without being sent when it names an op or an argument of browser-box minor 42 (rules 199 to 203), what minor 46 added (change
 * `hard-widgets`), or a held press of minor 49 (rule 184), and the browser it would go to speaks an earlier one: `unsupported` with the detail `older_browser`, in every mode. A person's Chrome that has not updated is so never sent what it does not know, and the task is told in
 * plain words. Undefined for any other call, and for a browser whose minor is not known yet.
 */
export function olderBrowserRefusal(request: BrowserCall, minor: number | undefined): BrowserAnswer | undefined {
  if (minor === undefined) {
    return undefined;
  }
  // A press held down is minor 49's (rule 184, change `press-and-hold`): a browser before it would refuse the argument as invalid, which the task can't act on.
  const older =
    (minor < WHOLE_PAGE_MINOR && usesWholePage(request.op, request.args)) ||
    (minor < HARD_WIDGETS_MINOR && usesHardWidgets(request.op, request.args)) ||
    (minor < HOLD_MINOR && request.op === "click_at" && request.args.hold !== undefined);
  return older ? { outcome: "refused", code: "unsupported", detail: OLDER_BROWSER } : undefined;
}

/** The ops of a browser task that name a window (browser-box spec, rule 121); `read` works in its own context and takes none. */
const TAKES_WINDOW = [
  "open",
  "observe",
  "click",
  "type",
  "select",
  "press",
  "scroll",
  "back",
  "tabs_list",
  "tabs_switch",
  "tabs_new",
  "tabs_close",
  "wait",
  // From minor 26 (rules 183 to 185): the ops that point work in the task's own window too, not the first.
  "look",
  "click_at",
  "drag",
  // From minor 39 (rule 198): the rows are read from the page of the task's own window.
  "extract",
  // From minor 31 (rule 191): the key a node shows is kept from the page of the task's own window.
  "keep",
  // From minor 42 (rule 200): the pointer, and the tab's history, are the task's own window's.
  "hover",
  "forward",
  "reload",
  // From minor 42 (rule 203): a look's parts are handed out only to the window the look was of.
  "look_part",
] as const;
/** The calls that act on a page, of which the last before a code's request is its submit (the client protocol, rule 739). */
const ACTING_OPS: readonly string[] = ["click", "press", "type", "select"] as const;
/** How often a call refused because the person holds the browser in another task's window (the browser-box spec, rule 51) asks the box again. It is waited out within the call's deadline. */
const PERSON_RETRY_MS = 3000;
/** What a task's browser call may take over its op's budget, wherever it waits (the window line, the person's hold, the reopening of a lost window), before it is answered `deadline`. */
const CALL_DEADLINE_SLACK_MS = 45_000;
/**
 * Whether a refusal says the person holds the browser. The person's own Chrome also refuses with `person_active` for its own rules and says which
 * in `detail` (a No to its Ask among them): that is the person's answer, and sending the call again would ask them again.
 */
function isPersonHolding(answer: BrowserAnswer): boolean {
  return answer.outcome === "refused" && answer.code === "person_active" && answer.detail === undefined;
}
/** How long one of the box's own calls may take before your Sylo gives up on it: the logins' parts and the tabs it opens again. */
const OWN_CALL_MS = 60_000;
/** Where the windows of the person's Chrome were kept before the session record held them. */
const LEGACY_WINDOWS_KEY = "chrome.windows";
/**
 * Your Sylo's own calls to a browser that neither fill nor change a page, nor read one for a sign-in, a fill or a payment: listing tabs and the views'. Every other own
 * call lets the task's page readings go (rule 255 of the commands spec); a call not named here is taken to be one that may.
 */
const OWN_CALLS_THAT_KEEP_PAGES: readonly string[] = Object.freeze(["tabs_list", "relay_set", "view_open", "view_show", "view_control", "view_close"]);

/** When each task's page in their Chrome was last opened again for a view, by run id: a time, nothing of the page, kept so a restart of the object never opens it twice. */
const REOPENED_KEY = "chrome.reopened";
/** A task's page is opened again at most once within this long, so a press, the view it asks for again and a view that ends at once never loop. */
export const REOPEN_AGAIN_MS = 30_000;
/** The most tasks whose last reopen is kept. */
const MAX_REOPENED_KEPT = 50;
/** How long the person's Chrome has to open the page of a command that went on there. The person is asked nothing, so this is a page that loads slowly or a Chrome that doesn't answer. */
const CHROME_OPEN_MS = 60_000;
/**
 * How long a call that found their Chrome not answering waits before it tries again, once for each wait. Their Chrome that is starting, or whose
 * link was just replaced, is back within seconds; one that is not is told so after these, not asked to be opened.
 */
const CHROME_RETRY_MS = [2_000, 6_000] as const;
/** How long a task going on in Sylo's own browser waits for the close of its window in a Chrome that did not answer: the close was sent, and is not asked for again. */
const LEAVE_WAIT_MS = 4_000;
/** The waits for a task the person asked to run in their Chrome, which they chose over Sylo's own: an idle Chrome is given about forty seconds to answer, not eight. */
const CHROME_ASKED_RETRY_MS = [2_000, 6_000, 12_000, 20_000] as const;
/**
 * How long a Chrome that announced it keeps the answer to each call by its id (`callsKept`) may be away before the browser the task had in it counts as
 * unused: rule 101's ten minutes (`OPEN_IDLE_MS`), which is also how long the extension keeps an answer. Before that, silence ends nothing: a call waits
 * for the Chrome and is asked again by its id, and a hold the person had is theirs still. Only a new worker `start`, the grant ending or the person ends it.
 */
const SESSION_AWAY_MS = OPEN_IDLE_MS;
/** Where the tasks whose Chrome went are kept with the time it went, so a restarted object goes on counting their grace instead of forgetting it. */
const GONE_KEY = "box.chrome.gone";
/** The tasks whose Chrome went and had announced it keeps its calls by their ids, so a restarted object counts the ten minutes and not the short grace. */
const KEPT_KEY = "box.chrome.kept";
/** What a hold the person had is handed back with when their Chrome exited and came back as another worker: its windows are gone, and nothing of theirs is left to take over. */
const AFTER_RESTART = "Open it again in their Chrome with sylo browser open --in chrome --url and the address if the task still needs it.";
/** The least a restarted object waits before it tells a task its Chrome is not connected: the extension's link may be about to come back to it. */
const RESTART_GRACE_MS = 2_000;
/** The commands that may go on in the cloud box when their Chrome does not answer: the ones that open a page, which have no page of theirs to lose and change the task's tab. */
const STARTING_OPS = ["open", "tabs_new"] as const;
/**
 * The start whose box may save the logins: one that loaded those kept last, or found none kept. Any other box holds what it signed in to
 * since, not the person's logins, and saving it would replace theirs. Kept in the object's storage, so a restarted object knows it too.
 */
const SAVES_KEY = "box.logins.saves";
/** The start whose first browser op has gone, after which no load is made in it (rule 47): kept, so a restarted object never loads over what was signed in to since. */
const FIRST_OP_KEY = "box.logins.first_op";
/** How long after a call your Sylo waits for a download still coming, and how often it looks meanwhile (the commands spec, rule 130). */
export const DOWNLOAD_WAIT_MS = 10_000;
const DOWNLOAD_LOOK_MS = 500;
/** The most bytes of downloads taken in one look (two files at the cap): the rest wait in the box, so a page of them can't fill this object's memory. */
const DOWNLOAD_LOOK_BYTES = 2 * MAX_FILE_BYTES;

/** The box as browser tasks reach it: its life and its connection. */
export interface BrowserTasksParts {
  /** The cloud box: a task holds it from its first command there to its end. */
  readonly box: Omit<BoxAccess, "taskStarted" | "taskResumed" | "taskWaiting" | "taskEnded" | "taskLeft"> & {
    taskStarted(runId?: string): Promise<BoxStatus>;
    taskResumed(runId?: string, options?: { readonly ifUp: boolean }): Promise<BoxStatus>;
    taskWaiting(left?: string): Promise<void>;
    taskEnded(runId?: string): Promise<void>;
    taskLeft(runId: string, options?: { readonly alone: boolean }): Promise<void>;
    endpoint(): Pick<BoxEndpoint, "start"> | undefined;
    status(probe: false): Promise<BoxStatus>;
    stop(): Promise<BoxStatus>;
  };
  /** The bridge to a browser: a call goes to the cloud box or the person's Chrome by its work's `where`. */
  readonly bridge: Pick<BoxBridge, "browser" | "ended" | "keysHeld" | "ready" | "minor">;
  /** Which browser each task's current tab is in, and the person's Chrome a command goes to; absent where there is no Chrome to go to. */
  readonly route?: Pick<
    TaskBox,
    | "whereOf"
    | "go"
    | "released"
    | "chromeRuns"
    | "hostFor"
    | "serving"
    | "forget"
    | "chromeMinor"
    | "chromeLink"
    | "chromeGap"
    | "prospect"
    | "chooseChrome"
    | "chromeStart"
  > &
    Partial<Pick<TaskBox, "callsKept" | "chromeWorker" | "chromeHost" | "chromeReady" | "chromeStartOf">>;
  /**
   * The session record of each paired Chrome (chrome-session.ts): the windows its tasks work in are kept in it, so a task that ended leaves its window as a close to send
   * and the next admission settles it. Absent, the person's Chrome's windows are kept under a key of their own, as before.
   */
  readonly sessions?: ChromeSessions;
  readonly vault: () => LoginsVault;
  /**
   * The box's Chrome saved a download: a page chose its bytes, and they are on the box's disk, where a program of the computer can read them (the commands
   * spec, rule 122). Told for each look that finds any, whether the task keeps it or not. Absent, none is told.
   */
  readonly downloaded?: () => void;
  /**
   * Whether the task's brief is the person's own request, read by the press judge (the commands spec, rule 85): one of a routine, an email, any other
   * outside content or a recipe is not. Absent, no task's is.
   */
  readonly personsOwn?: (runId: string) => boolean;
  /**
   * What the person said, as they wrote it, in their own turns that started or steered the task, oldest first (the commands spec, rule 85): their
   * request whatever else those turns read, as outside content never writes their words. Absent, none is kept.
   */
  readonly personsWords?: (runId: string) => readonly string[];
  /**
   * The words that name a person or account a press may go to in the lab's own work (`namedWordsOf`): the person's own turns, what they typed to the task, and each question
   * they said yes to with its answer; never the task's brief, a page's words or a question nobody answered. Absent, none is named, so any recipient found is held.
   */
  readonly namedWords?: (runId: string) => readonly string[];
  /**
   * How many messages the run has been handed (the person's, the conversation's relay, an outcome), counted as each is put in the run's mail: in the sure judging a
   * verdict that held a press is read again once it has changed. Absent, none counts.
   */
  readonly mailCount?: (runId: string) => number;
  /**
   * Whether `name` is the account the person's own words name for the site of `page` (`egress.ts`, `namesSignInAccount`): their typed or dictated words and the owned brief,
   * and for the site their messages in the run's thread, never a page's, a result's or a card's option. Absent, none is.
   */
  readonly namesAccount?: (runId: string, name: string, page: string | undefined) => Promise<boolean>;
  /**
   * The account a `browser signin` signs in as: the one given with `--as`, else the one account the run's own words name for the work; none when there is none, and
   * undefined when there is one that `namesAccount` does not hold for `page` (`egress.ts`, `signInAccountFor`). Absent, a call holds none and refuses none.
   */
  readonly accountFor?: (runId: string, given: string | undefined, page: string | undefined) => Promise<{ readonly as: string | undefined } | undefined>;
  /**
   * Whether the task's brief was written by the person's own turn with nothing from outside read, and it follows no skill: the only brief whose words
   * name a file of their Mac without asking them (the commands spec, rule 131). Absent, no task's does.
   */
  readonly ownBrief?: (runId: string) => boolean;
  /** Whether the run follows a skill, which the record tells apart from a brief that is not the person's own (`follows_skill`). Absent, none does. */
  readonly followsSkill?: (runId: string) => boolean;
  /**
   * Whether the person's own words started the task, which is the only kind that uses their Chrome (the commands spec, rule 140): not a routine,
   * a mail or a page that started it, whatever it follows. Absent, no task's was.
   */
  readonly startedByPerson?: (runId: string) => boolean;
  /**
   * The task's brief as the run keeps it (it survives a restart of the object, which the edge's page memory does not): a brief that ends with the page the task was
   * asked to start on names the page a window opened again falls back to. Absent, or none kept, the run has no such page.
   */
  readonly briefOf?: (runId: string) => string | undefined;
  /**
   * Keeps the last `https` address the run's page showed, sealed with the person's other records, so a window opened again after a restart of the object shows the page
   * the task was on, not the one it started on (a form made afresh at each open). Absent, it is kept in memory only.
   */
  readonly keepPage?: (runId: string, url: string) => void;
  /** The address `keepPage` kept for the run, if any (unreadable or none: undefined). */
  readonly keptPage?: (runId: string) => Promise<string | undefined>;
  /** Notes which page each `look` pictured, while the bench records a run of this account (`/dev/looks`). Absent, or not recording, a look is only a look. */
  readonly lookPages?: Pick<LookPages, "recording" | "pictured" | "begin" | "seen"> | undefined;
  /**
   * Reads a press before it goes (the commands spec, rule 85), with the person's request in work that is theirs and none otherwise. Absent, every
   * press is held for the person.
   */
  readonly judge?: PressJudge | undefined;
  /** Runs a judge's call as the work of the task it is for, so what it books is the task's (`AccountSpend.inRun`). Absent, it runs as it is. */
  readonly inRun?: <T>(runId: string, work: () => T) => T;
  /**
   * The one check every way out of the person's kept details meets (`../outbound.ts`): what a command types into a page, or puts in an address, goes
   * only to a site they chose. Absent, nothing is checked.
   */
  readonly outbound?: OutboundCheck | undefined;
  /** Reads whether a question the task is about to ask is about paying (the commands spec, rule 107). Absent, every question is asked. */
  readonly questionJudge?: QuestionJudge | undefined;
  /** Reads whether a take-over question is for a sign-in or a confirm-it's-them step their device does (rule 107). Absent, every take-over is asked. */
  readonly signinJudge?: QuestionJudge | undefined;
  /** Whether the person asked for the task's first page to open in their own Chrome (the commands spec, rule 140); absent, none did. */
  readonly prefersChrome?: (runId: string) => boolean;
  /** Their paired browsers, which a refusal naming one that is not found lists; none when absent. */
  readonly pairedBrowsers?: () => readonly PairedBrowser[];
  /** The name the person gave the computer whose Chrome the task works in, for the words of a Chrome that does not answer; none when it has no name. */
  readonly chromeName?: (runId: string) => string | undefined;
  /**
   * A task that keeps losing its window in their Chrome ends: `why` says what ended it (`window_lost`), as the run's own stop, which is the person's Stop and ends
   * `stopped`. Absent, the task is only told, in every call it makes, that it can't go on.
   */
  readonly stopRun?: (runId: string, why: "window_lost") => void;
  /** Whether the person holds the task's browser now, and hands it back for them: the task goes on and reads `text`. Absent, none is handed back. */
  readonly held?: (runId: string) => boolean;
  readonly handBack?: (runId: string, text: string) => Promise<boolean>;
  /** How long a Chrome that announced it keeps its calls by their ids may be away before the browser a task had in it counts as unused (`SESSION_AWAY_MS` when absent). */
  readonly sessionAwayMs?: number;
  /** How long a Chrome whose connection went is waited for before the tasks working in it are told it is not connected (`CHROME_AWAY_WAIT_MS` when absent). */
  readonly chromeGraceMs?: number;
  /** The waits between the tries at a Chrome that does not answer (`CHROME_RETRY_MS` when absent) and how they are waited (a timer when absent). */
  readonly chromeRetryMs?: readonly number[];
  readonly pause?: (ms: number, signal: AbortSignal) => Promise<void>;
  /** With `prefersChrome`: the name of the one of their browsers the task was asked for in, if it named one. */
  readonly chromeOn?: (runId: string) => string | undefined;
  /**
   * Your Sylo lives on the person's computer (the commands spec, rule 214): their Chrome is the only browser there is, whatever `--in` says, and
   * nothing goes on in a box of its own, which is never started. Absent, it lives in the cloud.
   */
  readonly home?: boolean;
  /**
   * The seam for the signed fill key: asked of a sign-in offer a task's page in the person's own browser answered, with the task and the
   * box's answer, before the offer is used. A browser that cannot prove its key is not one a login is sealed to: false refuses the offer.
   * Absent, an offer is used as the cloud box's is.
   */
  readonly chromeFill?: (offer: { readonly run: string; readonly text: string }) => boolean;
  /** The object's storage, where the start that may save the logins is kept. */
  readonly kept: Kept;
  /** The live view, which a task's end and the box's stop end; none when absent. */
  readonly views?: () => Pick<BoxViews, "taskEnded" | "released" | "boxStopping" | "awayFor" | "windowChanged"> | undefined;
  /** The Chrome `host` is told the desired state of its views and windows, while its link is up (a claim of the session record changed). */
  desired?(host: string): void;
  /** The stills of tasks' pages, which a task's end takes a last one of before its window closes (the client protocol, rule 870); none when absent. */
  readonly thumbs?: () => Pick<BoxThumbs, "last" | "launched"> | undefined;
  /**
   * The cloud box parked or went on its own: an opened browser waiting on the person that lives in it ends with it; none when absent. `inBox` says
   * which runs the box held, as it does for the sign-ins and payments: a browser in the person's own Chrome never hears of a cloud box.
   */
  readonly boxGone?: (why: "parked" | "lost", inBox: (runId: string) => boolean) => void;
  /** Signing in from a device, which a refused field or `sylo browser fill` asks for and a task's end and the box's stop end; none when absent. */
  readonly signins?: () => Pick<SignIns, "offer" | "ask" | "askLink" | "acted" | "taken" | "taskEnded" | "boxGone">;
  /** The sign-in attempts, which `sylo browser signin`, `fill` and a refused typing call at a sign-in field all start (`signin-flow.ts`); none when absent, and then the requests are opened as they were. */
  readonly flows?: () => Pick<SignInFlows, "start" | "owns" | "working">;
  /** Paying from the person's card store, which a checkout's card field asks for and a task's end and the box's stop end; none when absent. */
  readonly payments?: () => Pick<
    Payments,
    "ask" | "stopped" | "taken" | "taskEnded" | "boxGone" | "repeatAt" | "repeatOf" | "updateNeeded" | "linkAway" | "linkBack" | "asking"
  >;
  /**
   * A browser task waits on the sign-in request `sylo browser fill` opened, as a run waits on an approval card: it pauses once its step ends,
   * until the request's outcome reaches it (the commands spec, rule 106). None when absent, and then `fill` opens no request.
   */
  readonly waitOn?: (runId: string, requestId: string, options?: { readonly quiet: boolean }) => Promise<void>;
  /**
   * The sign-in attempt of the task turned to the person (a code only they have, a question only they answer: `wanted`) or back to work, for a run that holds its wait
   * `quiet` (`waitOn`): it shows waiting then, and running after. None when absent.
   */
  readonly signInNeedsPerson?: (runId: string, attemptId: string, wanted: boolean) => void;
  readonly log: Log;
  now(): number;
  failed(error: unknown): void;
}

/** A checkout the box read for a run's `sylo browser pay` (the commands spec, rule 110): the control it was read at and what it read. */
interface Read {
  readonly runId: string;
  /** The browser it was read in: it is pressed there and in no other. */
  readonly where: Where;
  /** For a read in their Chrome, the browser link that read it: the press goes to that one, and to no other Chrome. */
  readonly host?: string;
  readonly control: FillField;
  readonly merchant: string;
  readonly amount: number;
  readonly currency: string;
}

/** What `browser` needs of the run it serves: the run's own ways, and how its calls name it to the box. */
export interface BrowserTaskWork {
  readonly run: RunWork;
  readonly hosts: Work;
}

/**
 * Whether an opened browser lives in the box that went, among the runs as the prompt lists them. `runs.boxGone` takes no scope yet:
 * it closes every opened browser waiting on the person, in any browser. Until it does, the runs are told of a box's end only when one of its own
 * opened browsers exists, so a box no task took never closes a browser in the person's Chrome. (A box that holds one while another browser is open in
 * their Chrome still ends both; the runs' scope removes that.)
 */
export function openedBrowserIn(tasks: readonly { readonly id: string; readonly open?: boolean }[], inBox: (runId: string) => boolean): boolean {
  return tasks.some((task) => task.open === true && inBox(task.id));
}

/** A box started ahead of a task: when it is let go, and whether this start made the box (else a task's tail was running and goes on). */
/** What a browser task has been, as far as its one line at the end tells it: content-free, memory alone. */
interface Story {
  calls: number;
  /** The pages it opened: `open` calls that were done. */
  pages: number;
  readonly where: Set<Where>;
  /** What its person's Chrome shut a tab for (`guard_<reason>` of a failed call, the browser-box spec, rule 63), the last time it did. */
  closedBy: string | undefined;
  /** How its last call ended: `done`, `lost`, or the box's code. */
  last: string | undefined;
}

interface Expected {
  readonly timer: ReturnType<typeof setTimeout>;
  fresh?: boolean;
}

/**
 * What one command, asked of their Chrome more than once, remembers: the worker it went out to, and for a command that changes the page, the time it
 * has (`limit` ends when its own budget is spent, from its first try; `late` is that it has).
 */
interface Flight {
  sentTo?: string | undefined;
  limit?: AbortSignal | undefined;
  late: boolean;
  /** It waited for the Chrome to be back. */
  waited: boolean;
  /** The one deadline of the whole command, every try and the cloud box it may go on in included. */
  clock?: CallClock | undefined;
}

/** A task's browser call end to end: `signal` fires at its op's budget and `CALL_DEADLINE_SLACK_MS` (and again only once the person lets go of the browser), `stop` ends the clock. */
interface CallClock {
  readonly signal: AbortSignal;
  stop(): void;
  /** A read waits out a Chrome that is away for as long as its session lasts (`#awayWait`): that wait is no part of the call's time, which starts over once the Chrome is back. */
  pause(): void;
  resume(): void;
}

/** A box's read of a checkout as the task takes it: a charge-phrase total only for the site's own card, and a read with a charge label that does not agree with it is no total. */
function atControlRead(read: BoxCheckout | undefined): BoxCheckout | undefined {
  if (read?.kind === "certain" && (read.unsure !== undefined || (read.from === "charge" && read.card.kind !== "site"))) {
    return { kind: "uncertain", top: read.top, why: "no_total" };
  }
  return read;
}

/** What a call that outlasted its deadline is told, for the person's Chrome and for the cloud box: nothing is known of what it did, so the task looks again. */
function deadlinePassed(where: Where): BrowserAnswer {
  const subject = where === "chrome" ? "Their Chrome" : "The browser";
  return {
    outcome: "refused",
    code: CALL_DEADLINE_CODE,
    detail: `${subject} did not answer in time. Look at the page again with sylo browser observe; if that fails too, tell them and end your reply.`,
  };
}

/** What a press that would go out after its approval ended is told: refused, never sent. */
const APPROVAL_EXPIRED: BrowserAnswer = Object.freeze({
  outcome: "refused",
  code: "approval_expired",
  detail: "The approval ended before this could be sent, so nothing was paid.",
} as const);

/** Whether a command changes the page (the protocol gives each op its class): one that is not known is let alone. */
function changesPage(call: BrowserCall): boolean {
  return classifyBoxOp(call.op)?.class === "change";
}

/**
 * The texts a command carries out of the box, and only those: the text a `type` puts in, the option a `select` picks, the keys a `press` sends, the address an
 * `open`, a new tab or a new window takes. Nothing else a call is given is the task's to send: an element's role and name came from the page, and a ref, a
 * window or a count say where, not what. A command that carries none gives none.
 */
function carriedOut(call: BrowserCall): string[] {
  const name = carriedBy(call.op);
  const value = name === undefined ? undefined : call.args[name];
  return typeof value === "string" ? [value] : [];
}

/** The argument that holds what a command carries out. */
function carriedBy(op: string): string | undefined {
  switch (op) {
    case "type":
      return "text";
    case "select":
      return "option";
    case "press":
      return "keys";
    case "open":
    case "tabs_new":
    case "window_new":
    case "read":
      return "url";
    default:
      return undefined;
  }
}

/** Whether a command opens an address itself: the site is one the task opened, not one it came to. */
function opensAddress(op: string): boolean {
  return op === "open" || op === "tabs_new" || op === "window_new";
}

/** The most press verdicts a Sylo keeps to judge the same press again without a call. */
const MAX_JUDGED = 200;

/** A kept verdict on a press, with how many messages the run had been handed when it was read: in the sure judging, one that held the press is read again once that changes. */
interface KeptVerdict {
  readonly verdict: PressVerdict;
  readonly mails: number;
}
/**
 * What a task reads, once in a start, when the person's saved logins couldn't be brought into the box before its first page (browser-box spec, rule 47): what
 * is signed in to there now isn't kept over theirs when the box parks. One plain line, its action line's start.
 */
const LOGINS_UNKEPT =
  "Their saved sign-ins couldn't be opened in Sylo's own browser this time, so a sign-in made in it now won't be kept once it closes. If you or they sign in to a site here, tell them in a short line that they'll need to sign in again next time.";
/** A window of a task's in their Chrome lost twice within this long is not opened a third time: the task ends. */
const WINDOW_LOSS_MS = 10 * 60_000;
/** The calls a task makes after its second loss, each answered with the same words and none sent, before it is stopped. */
const GAVE_UP_CALLS = 2;
/**
 * What a task reads when its window was lost and Sylo opened another at the page it was on: one plain line, its action line's start. In their Chrome something
 * outside Sylo closed it; in Sylo's own browser Chrome stopped and was started again (browser-box change `chrome-went-away`), the sign-ins as last saved.
 */
function windowReopened(site: string | undefined, where: Where): string {
  const at = site === undefined ? "" : ` at ${site}`;
  return where === "chrome"
    ? `Your window in their Chrome was closed by something outside Sylo; it is open again${at}. Look at the page before you act on it.`
    : `Sylo's own browser stopped unexpectedly and was started again, with their sign-ins as last saved; your window is open again${at}, and anything typed into the page before is gone. Look at the page before you act on it.`;
}

/** Whether the words the judge was given, or the whole page the press was read on, show a price, a charge or a step of paying. */
export function showsMoney(judgement: PressJudgement): boolean {
  return (
    judgement.pageShowsMoney === true ||
    wordsShowMoney([
      judgement.confirms,
      judgement.control?.name,
      judgement.title,
      ...(judgement.nearby ?? []),
      ...(judgement.controls ?? []),
      ...(judgement.filled ?? []).map((field) => field.value),
    ])
  );
}

/**
 * The verdict of a press: it goes, whoever's it is, whatever it sends and whatever the page charges (an upgrade, a cancel, a seat, a saved card). The one press held is
 * the one on a page that takes a card's number, expiry or code (`cardFormOf`): a press the judge reads as anything but not paying, or does not read, is held toward
 * `sylo browser pay`, where the person's device enters the card and approves it. A saved-card checkout with no card field goes. A field left unnamed or named only "Number"
 * keeps a press the judge reads as paying. Every other press goes, a send or a share to someone the person's words never named included (`other` reads as `asked`).
 */
export function heldVerdict(read: PressVerdict | undefined, form: CardForm): PressVerdict {
  if (form.card && read !== "none") {
    return "pays";
  }
  if (form.maybe && read === "pays") {
    return "pays";
  }
  return "asked";
}

/** What a task reads when its window was closed again soon after, and for every call after: the end of the task, and the line it ends with. */
const WINDOW_GAVE_UP =
  "Something outside Sylo closed this task's window in their Chrome again, so it can't go on and nothing more is done here. Do not try again. Open your final reply to them with a line saying so, such as: Something kept closing my window in your Chrome, so I stopped.";

/** The site of a sign-in errand for a domain `--site` named: its registrable domain, as the flow reads every page's site. */
const errandSite = siteOfHost;

/** The word a typed host stands for when their words type an address but the call names none: no real host is this, so `bindSite` binds the first address they typed (`typed`) or nothing. */
const NO_HOST = "no-site.invalid";

/** The longest of their own words that a usage error repeats back to the task. */
const MAX_NAME_ECHO = 40;
/** The host of `address` when it is an `https` address, else none. */
function httpsHostOf(address: string | undefined): string | undefined {
  try {
    const url = address === undefined ? undefined : new URL(address);
    return url?.protocol === "https:" ? url.hostname.toLowerCase() : undefined;
  } catch {
    return undefined;
  }
}

export class BrowserTasks {
  readonly #parts: BrowserTasksParts;
  /** Each browser task's box as its launch asked for it: the start under way or done, which its first call waits for. */
  readonly #ready = new Map<string, Promise<BoxStatus>>();
  readonly #pages = new Map<string, PageMemory>();
  /** When each task's window in their Chrome was lost to something outside, within `WINDOW_LOSS_MS`; memory alone. */
  readonly #windowLosses = new Map<string, number[]>();
  /** The tasks that gave up their window, with the calls they made since (each answered, none sent); memory alone. */
  readonly #windowGaveUp = new Map<string, number>();
  /**
   * The tasks whose window in their Chrome an admission dropped (a new worker that does not list it, or a window closed while the link was down): a view asked for next
   * opens the task's page again rather than giving it a blank window; memory alone.
   */
  readonly #windowDropped = new Set<string>();
  /** The address each task's browser was opened at, which a window opened again falls back to while the task has seen no page of its own; memory alone. */
  readonly #startPages = new Map<string, string>();
  /** The last `https` address each run's page showed in any look it made (kept when a later look is of a blank page, as a window made again for it is): `#reopenUrl`. */
  readonly #lastPages = new Map<string, string>();
  /** The host of the page each task last saw, which an emailed code's look needs to tell tasks on one site apart. */
  readonly #hosts = new Map<string, string>();
  /** The checkouts the box read and kept, by the box's checkout id, until a press uses one or its task ends; memory alone. */
  readonly #checkouts = new Map<string, Read>();
  /** Loading and saving the logins, one at a time: a save's snapshot is replaced by the next save's (browser-box spec, rule 45). */
  #logins: Promise<unknown> = Promise.resolve();
  /** The logins' fetch a start began beside its container, which the `afterStart` that follows takes; memory alone. */
  #fetching: { readonly at: number; readonly saves: number; readonly loaded: Promise<LoadedLogins | undefined> } | undefined;
  /** Counts the saves begun and ended: a fetch that began at another count may hold logins older than the last save, and is not used. */
  #saveCount = 0;
  /** The start whose first browser op has been met, with the load made again before it when the start's own wasn't made (rule 47); memory alone. */
  #firstOp: { readonly start: string; readonly done: Promise<void> } | undefined;
  /** The start of a box whose Chrome runs without its sandbox, which takes no logins (browser-box spec, rule 59): no load is tried again in it. */
  #unsandboxed: string | undefined;
  /** The tasks told their box's sign-ins won't be kept, with the start they were told of, so each is told once in a start; memory alone. */
  readonly #toldUnkept = new Map<string, string>();
  /** The box started ahead of a task whose command is still being written, until a task launches in it or it is let go; memory alone. */
  #expected: Expected | undefined;
  #expectCoolUntil = 0;
  /** The start of a box that came up ahead of a task and has launched none: its park saves no logins, which nothing used. */
  #unclaimed: string | undefined;
  /** When each launched task's wait for its first command began, and how long its box took to be ready; memory alone, for the log. */
  readonly #launchedAt = new Map<string, { readonly at: number; boxMs?: number }>();
  /** What each browser task has been so far, for the line it ends with. */
  readonly #stories = new Map<string, Story>();
  /** The windows browser tasks work in, one each in each browser they use (the commands spec, rule 82). */
  readonly #windows: Readonly<Record<Where, Windows>>;
  /** The windows of each paired Chrome, made when first used. */
  readonly #perHost = new Map<string, Windows>();
  /** The downloads each task was told are still coming, so it is told once (the commands spec, rule 130); memory alone. */
  readonly #toldComing = new Map<string, Set<string>>();
  /** The page each run's latest look replaced, so a download is filed under an origin only when the action left the page on it. */
  readonly #pageBefore = new Map<string, string | undefined>();
  /** The last address each task was on, or opened, in the cloud box, that was no verification page: where a command goes on in their Chrome when a page of the same site refuses it. */
  readonly #origins = new Map<string, string>();
  /** The last address each task saw with something on it: a page that shows nothing there now was wiped, where one that never showed anything may be a viewer or a slow page. */
  readonly #shown = new Map<string, string>();
  /** The tasks that moved their tab themselves (an open, a new tab, back and the like): before that, a task handed the first window works on a page an earlier task left. */
  readonly #moved = new Set<string>();
  /** The address a task handed the first window saw there first, while it has moved nowhere: a look at any other address (a click or a submit that led on) moves it. */
  readonly #leftAt = new Map<string, string>();
  /** The tasks that hold the cloud box, from their first command there to their end. */
  readonly #cloudHeld = new Set<string>();
  /** The tasks launched in this object, whose place their current tab says from then on. */
  readonly #launched = new Set<string>();
  /** The browser each launched task is in, written down when it launched and moved only by `#goTo`: what `placeOf` tells, so no gap between the route's books flips it. */
  readonly #places = new Map<string, { where: Where; host?: string }>();
  /** Those of them that work now rather than wait on the person: the box's tail starts when none does. */
  readonly #cloudWorking = new Set<string>();
  /** Tasks a refusing page moved to their Chrome: the cloud box was refused there, so it is no place to go back to. */
  readonly #movedByRefusal = new Set<string>();
  /** Tasks that went on in your own browser because their Chrome stayed away: one move each way at most (rule 268). */
  readonly #movedOffline = new Set<string>();
  /** The tasks the person asked to run in their Chrome that went on in Sylo's own browser: a payment is never made there for them, it is asked about. */
  readonly #askedMoved = new Set<string>();
  /**
   * Per run: the errands its sign-in doors bound from the person's words (`#errandFor`), by site, in the order they were bound: the sites a provider's page may return to, and the errand a later
   * door joins. At most 64 runs, a run's end drops its own.
   */
  readonly #boundSites = new Map<string, Map<string, ErrandStart>>();
  /** The last sign-in line of each kind written for a run (`#recordOnce`), at most 128 runs. */
  readonly #recorded = new Map<string, string>();
  readonly #bound = new Map<string, ProviderFlow & { readonly tab: string | undefined }>();
  /**
   * The registrable domains a run started a sign-in attempt for, and whether the last one ended signed in (`signInTyping`): a mark of either kind keeps the rules about an
   * account's field, and only an attempt that has not ended signed in also keeps the one about an address in the text. Memory only, no value.
   */
  readonly #attempted = new Map<string, Map<string, SiteSignIn>>();
  /** What the run's looks narrowed with `--find` listed since its last full look, all of them: their marks and password fields count for the page being in a sign-in (`signInTyping`). */
  readonly #narrowed = new Map<string, Pick<Observation, "url" | "nodes">>();
  /** Choosing the Chrome a task that began in it works in, which its first command waits for; the refusal, if it can't be. */
  readonly #choosing = new Map<string, Promise<ChromeRefusal | undefined>>();
  /** Tasks the person stopped in their Chrome (`declined`): no call of theirs goes there again, until they end. */
  readonly #declined = new Set<string>();
  /** Those of them still to be taken to the cloud box, at their next command or request. */
  readonly #toCloud = new Set<string>();
  /** What stops each task's calls to their Chrome, running or waiting in the line there, when the person stops the task in it (`declined`). */
  readonly #chromeStops = new Map<string, AbortController>();
  /** The browser each task's last sign-in, fill or checkout was made in, so what answers it goes there and to no other (the commands spec, rule 106). */
  readonly #requestIn = new Map<string, Where>();
  /** How many commands a task made since a check for people stood on its page: its tries, after which the check counts as one that stands. */
  readonly #tries = new Map<string, number>();
  /**
   * The tasks whose person took the browser over and handed it back, with the address of the page they handed back: while the task stands on that
   * address, a check there is the person's to have handled, not the task's to leave. Memory only: after a restart the task meets the page as any page.
   */
  readonly #handled = new Map<string, string>();
  /** The address of the page `pageNow` last read for each task (a sign-in or checkout's own read), which a hand-back right after it names; forgotten at the next take-over. */
  readonly #handedAt = new Map<string, string>();
  /** The tasks handed the browser back whose first look has not come yet: the page it reads is the one the person handed back. */
  readonly #handedPending = new Set<string>();
  /** The tasks working in a Chrome whose connection went, until its grace is over: the timers that tell each so. */
  readonly #graces = new Map<string, ReturnType<typeof setTimeout>>();
  /** The tasks that were told their Chrome is not connected, until it connects again: their commands in it are answered so at once. */
  readonly #lapsed = new Set<string>();
  /** The lapsed tasks the run was told of, once: a person's message lifts its hold, and the same lapse does not set it again. */
  readonly #lapseNoted = new Set<string>();
  readonly #unchosen = new Set<string>();
  /**
   * The calls waiting for their Chrome to be back (`#awayWait`): each resolves `back` when the Chrome serves the task again, `over` when the session ended (the
   * ten minutes passed, or its grant did). A call that waits in it stops with its own signal.
   */
  readonly #awaited = new Map<string, Set<(outcome: "back" | "over") => void>>();
  /** How many times their Chrome's link went away since this object woke: a call that was out across one is asked again by its id, never failed for it. */
  #awayCount = 0;
  /**
   * The worker `start` of their Chrome that each task's session is with. A worker admitted under another start is a Chrome or an extension that really restarted:
   * it knows no call of the old one's and none of its windows, so the session is over (`#workerChanged`). Memory only: an object that woke after the exit has
   * nothing to compare, and the ten minutes away end the session then.
   */
  readonly #heldBy = new Map<string, string>();
  /** The calls of a task now out in their Chrome, by the worker they went to, so a worker that is replaced can end them at once (`#endRides`). */
  readonly #rides = new Map<string, Set<{ readonly start: string; readonly stop: () => void }>>();
  /** The tabs the last listing of both browsers named, by the name it gave, until the next command; a task with a tab in each switches by these names. */
  readonly #tabNames = new Map<string, ReadonlyMap<string, { readonly where: Where; readonly tab: string }>>();
  /**
   * The verdicts on presses judged lately, by task, press, page and request (rule 85): memory only, the oldest dropped past `MAX_JUDGED`. With the sure judging, one that
   * held the press is kept only until the run is handed a message (`KeptVerdict`).
   */
  readonly #judged = new Map<string, KeptVerdict>();
  /** The hosts a task opened an address of itself, by task: the rest it came to by a click, a redirect or a pop-up (`Reached`). */
  readonly #openedHosts = new Map<string, Set<string>>();
  /** The sites that pages the task read mention, by task, and the hosts whose open carried Personal Info in its address: neither is a site the task opened of itself. */
  readonly #mentioned = new Map<string, Set<string>>();
  readonly #openCarried = new Map<string, Set<string>>();
  #lastSaved = 0;
  #ownCalls = 0;

  constructor(parts: BrowserTasksParts) {
    this.#parts = parts;
    this.#windows = { cloud: this.#windowsFor("cloud"), chrome: this.#windowsFor("chrome") };
  }

  /** The recorder these tasks' looks are noted in, for the bench's route: read here, so the route never answers for one no look reaches. */
  get lookPages(): BrowserTasksParts["lookPages"] {
    return this.#parts.lookPages;
  }

  /**
   * The windows of one place. The person's Chrome has one set of windows per paired Chrome when the session record keeps them (`host`): a task's claim is in the record of the
   * Chrome it works in, whichever the line serves now.
   */
  #windowsFor(where: Where, host?: string): Windows {
    const parts = this.#parts;
    const sessions = parts.sessions;
    const kept = where === "chrome" && sessions !== undefined && host !== undefined;
    return new Windows({
      kept: parts.kept,
      // With the session record the person's Chrome keeps its windows there and nowhere else: a task whose Chrome is not known yet is given none, never a claim in a store of
      // its own that no end and no view reads.
      ...(where === "chrome" && sessions === undefined ? { key: "chrome.windows" } : {}),
      ...(kept
        ? {
            store: sessions.windows(() => host),
            changed: () => parts.desired?.(host),
            desires: () => sessions.desires(host),
            serving: () => parts.route?.chromeHost?.() === host,
          }
        : {}),
      start: () => {
        if (where !== "chrome") {
          return parts.box.endpoint()?.start;
        }
        if (host === undefined) {
          return sessions === undefined ? parts.route?.chromeStart() : undefined;
        }
        return parts.route?.chromeStartOf?.(host) ?? (host === parts.route?.chromeHost?.() ? parts.route.chromeStart() : undefined);
      },
      own: (op, args, run) => this.#ownWindows(where, op, args, run, host),
      supported: async () => {
        if (where === "chrome") {
          // An instance that has not spoken to their Chrome yet and has no record of what it speaks connects first, as for the box: an unknown minor is
          // not "no second window".
          if (parts.route?.chromeMinor() === undefined) {
            await parts.route?.chromeReady?.(AbortSignal.timeout(OWN_CALL_MS)).catch(() => undefined);
          }
          return (parts.route?.chromeMinor() ?? 0) >= WINDOW_MINOR;
        }
        // An instance that has not spoken to the box yet knows no minor: connecting says it, where "no" would turn away a second window.
        if (parts.bridge.minor === undefined) {
          await parts.bridge.ready(AbortSignal.timeout(OWN_CALL_MS)).catch(() => undefined);
        }
        return (parts.bridge.minor ?? 0) >= WINDOW_MINOR;
      },
      failed: (error) => parts.failed(error),
    });
  }

  /** The windows of the Chrome `host` (the legacy set, kept under a key of its own, when the session record keeps none). */
  #chromeWindows(host: string | undefined): Windows {
    if (this.#parts.sessions === undefined || host === undefined) {
      return this.#windows.chrome;
    }
    let windows = this.#perHost.get(host);
    if (windows === undefined) {
      windows = this.#windowsFor("chrome", host);
      this.#perHost.set(host, windows);
    }
    return windows;
  }

  /** The windows a task's claim is in: those of the Chrome it holds a claim in, else the one it works in, else the one the line serves. */
  #chromeOf(runId: string): Windows {
    const parts = this.#parts;
    return this.#chromeWindows(parts.sessions?.claimedAt(runId) ?? parts.route?.hostFor(runId) ?? parts.route?.chromeHost?.());
  }

  #windowsOf(where: Where, runId: string): Windows {
    return where === "chrome" ? this.#chromeOf(runId) : this.#windows.cloud;
  }

  /**
   * A call refused because the person holds the browser in another task's window is made again, every few seconds, until they hand it back or
   * the wait ends (`options.signal`, which `#send` ends at the call's deadline). `clock` is when the last call started and the time the calls took, which the wait does not count.
   */
  async #waitForPerson(
    work: BrowserTaskWork,
    where: Where,
    call: BrowserCall,
    options: HostCallOptions,
    first: BrowserAnswer,
    clock: { started: number; spent: number },
  ): Promise<BrowserAnswer> {
    let answer = first;
    for (let again = 1; isPersonHolding(answer) && !(work.run.browser?.held() ?? false); again++) {
      if (again === 1) {
        this.#parts.log("box.task", { step: "person_wait" });
      }
      await pause(PERSON_RETRY_MS, options.signal);
      if (where === "chrome" && this.#declined.has(work.run.runId)) {
        throw this.#chromeNotServing(work.run.runId);
      }
      clock.started = this.#parts.now();
      // The box answers a call it has already answered with that answer again (its rule 18), so each try is a call of its own.
      const retry = options.key === undefined ? options : { ...options, key: `${options.key}:person:${again}` };
      answer = await this.#parts.bridge.browser(this.#under(work.hosts, where)).call(call, retry);
      clock.spent += this.#parts.now() - clock.started;
    }
    return answer;
  }

  /** The work a call is made under, for the browser it goes to (the commands spec, rule 140). */
  #under(work: Work, where: Where): Work {
    return where === "chrome" ? { ...work, where } : work;
  }

  /** The windows' own calls: `window_new` and `window_close`, which no task's count holds. */
  async #ownWindows(
    where: Where,
    op: "window_new" | "window_close",
    args: { readonly [name: string]: string },
    run: string,
    host?: string,
  ): ReturnType<WindowsOwn> {
    const answer = await this.ownCall("window", op, args, run, where, undefined, run === NO_TASK ? host : undefined);
    return answer.outcome === "done"
      ? answer
      : { outcome: answer.outcome, ...("code" in answer && typeof answer.code === "string" ? { code: answer.code } : {}) };
  }

  /** Whether the task's own start was the person's words, which alone may use their Chrome. */
  #startedByPerson(runId: string): boolean {
    return this.#parts.startedByPerson?.(runId) ?? false;
  }

  /**
   * Why a call for a task in their Chrome finds no Chrome to go to, in the fixed words a start's refusal uses: not connected, or the line serving another of their browsers. Never the bare "couldn't be reached", which reads as a fault when the reason is known.
   */
  #chromeNotServing(runId: string): CommandError {
    const gap = this.#declined.has(runId) ? "declined" : (this.#parts.route?.chromeGap(runId) ?? "none");
    return chromeRefusal(gap, this.#parts.pairedBrowsers?.() ?? [], this.#at());
  }

  /** Where your Sylo lives, as the words of a refusal of their Chrome say it. */
  #at(): { readonly home?: boolean } {
    return this.#parts.home === true ? { home: true as const } : {};
  }

  /** Whether the Chrome the line serves is the one the task works in and is connected: a call for a task whose own Chrome is another gets nothing. */
  #chromeServes(runId: string): boolean {
    if (this.#declined.has(runId)) {
      return false;
    }
    const route = this.#parts.route;
    const host = route?.hostFor(runId);
    return route !== undefined && host !== undefined && route.serving(host);
  }

  /** A command that went to their Chrome but left the task with no tab or window there holds no Chrome for the task: it is not held against another's. */
  #unlessThere(runId: string, where: Where): void {
    if (where === "chrome" && this.#where(runId) !== "chrome" && this.#chromeOf(runId).peek(runId) === undefined) {
      this.#parts.route?.forget(runId);
    }
  }

  /** The browser a task's current tab is in: the cloud box unless a command took it to the person's Chrome. */
  #where(runId: string): Where {
    return this.#parts.route?.whereOf(runId) ?? "cloud";
  }

  /** The browser-box minor of the box the task works in now: the cloud box's connection, or the paired Chrome's; undefined when it is not known. */
  boxMinor(runId: string): number | undefined {
    return this.#where(runId) === "cloud" ? this.#parts.bridge.minor : this.#parts.route?.chromeMinor();
  }

  /** The task's current tab is in `where` from now on: what it listed is of a page it has left, so no ref of it names anything. */
  #goTo(runId: string, where: Where, work?: BrowserTaskWork): void {
    if (this.#where(runId) === where) {
      return;
    }
    this.#parts.route?.go(runId, where);
    this.#places.set(runId, { where });
    this.#pages.get(runId)?.reset();
    this.#narrowed.delete(runId);
    this.#pageBefore.set(runId, undefined);
    this.#tries.delete(runId);
    this.#handled.delete(runId);
    this.#tabNames.delete(runId);
    work?.run.browser?.inChrome(where === "chrome");
    this.#parts.views?.()?.taskEnded(runId);
  }

  #inRun<T>(runId: string, work: () => T): T {
    return this.#parts.inRun === undefined ? work() : this.#parts.inRun(runId, work);
  }

  /** The cloud box held for a task, from its first command there to its end: the start under way or done, which that command waits for. */
  #holdCloud(runId: string, how: "fresh" | "resumed" | "if_up"): Promise<BoxStatus> {
    this.#claimed();
    this.#cloudHeld.add(runId);
    this.#cloudWorking.add(runId);
    const box = this.#parts.box;
    const asking = how === "fresh" ? box.taskStarted(runId) : box.taskResumed(runId, { ifUp: how === "if_up" });
    const ready = asking.catch((error: unknown) => this.#unavailable(error));
    this.#ready.set(runId, ready);
    const asked = this.#parts.now();
    void ready.then(() => {
      const launch = this.#launchedAt.get(runId);
      if (launch !== undefined) {
        launch.boxMs = this.#parts.now() - asked;
      }
    });
    return ready;
  }

  /**
   * A resumed task's hold on the box it left, when that box is still up. One that parked meanwhile is not started here: the task may have only a last word to say
   * (its sign-in ended with the box, the person called it off), and a box started for it would run out its whole tail. Its first command there starts one.
   */
  #holdIfUp(runId: string): void {
    const ready = this.#holdCloud(runId, "if_up");
    void ready.then((status) => {
      if (status.state === "none" && this.#ready.get(runId) === ready) {
        this.#ready.delete(runId);
        this.#cloudHeld.delete(runId);
        this.#cloudWorking.delete(runId);
      }
    });
  }

  /**
   * The cloud box for a command that goes there: held now if the task has not held it yet (a task that began in their Chrome, or was resumed after its box parked).
   * With the call's `signal`, a Stop ends the wait for the start at once; the start itself goes on, and the task's end parks the box.
   */
  #cloudReady(runId: string, signal?: AbortSignal): Promise<BoxStatus> {
    if (!this.#windows.cloud.hasEnded(runId)) {
      this.#cloudWorking.add(runId);
    }
    const ready = this.#cloudHold(runId).then((status) => this.#loadedFirst(status));
    return signal === undefined ? ready : untilAborted(ready, signal);
  }

  async #cloudHold(runId: string): Promise<BoxStatus> {
    // `none` is a resumed task's hold that found its box parked (`#holdIfUp`).
    const held = await this.#ready.get(runId);
    if (held !== undefined && held.state !== "none") {
      return held;
    }
    // Asked here, after every wait: nothing would let go of a box started for a task that has ended.
    if (this.#windows.cloud.hasEnded(runId)) {
      return { state: "none" };
    }
    return await (this.#ready.get(runId) ?? this.#holdCloud(runId, this.#where(runId) === "cloud" ? "resumed" : "fresh"));
  }

  /**
   * The box for what acts on the task's page with no box op of its own first (a sign-in, a fill, a payment's read, a take-over): one that parked while the task waited
   * is started here, as an `open` starts it, so it finds a browser that has left the page and says so, never one that is not there.
   */
  async #boxAgain(runId: string): Promise<void> {
    if (this.#where(runId) !== "cloud") {
      return;
    }
    await this.#cloudReady(runId);
    if (this.#windows.cloud.hasEnded(runId)) {
      // (stopped while the box came up: nothing is asked of the person for it)
      throw unreachable();
    }
  }

  /** The box as the last task working in it leaves it: on its waiting tail while a task that holds it waits on the person, else on the tail of a task's end. */
  #handOn(left?: string): Promise<void> {
    return this.#cloudHeld.size > 0 ? this.#parts.box.taskWaiting(left) : this.#parts.box.taskEnded(left);
  }

  /**
   * A task let go of the box while others counted as working in it. One of them may be a resumed task whose question is still behind a park, and that then holds no box
   * (`#holdIfUp`). So who works in it is looked at again once each has its answer: a box left to nobody would have no tail.
   */
  #leftToOthers(): void {
    void Promise.all([...this.#cloudWorking].map((runId) => this.#ready.get(runId)))
      .then(() => (this.#cloudWorking.size === 0 ? this.#handOn() : undefined))
      .catch((error: unknown) => this.#parts.failed(error));
  }

  /**
   * Before the first browser op of a start (browser-box spec, rule 47): a start whose own load wasn't made, as when no device signed the `profile`
   * key in time, tries once more, so a key that came late still brings the person's logins in. Once that op goes, no load is made in the start: it
   * would replace what was signed in to since. Every op of the start waits for this try.
   */
  async #loadedFirst(status: BoxStatus): Promise<BoxStatus> {
    const start = status.state === "running" ? this.#parts.box.endpoint()?.start : undefined;
    if (start === undefined) {
      return status;
    }
    if (this.#firstOp?.start !== start) {
      const met = this.#parts.kept.get(FIRST_OP_KEY) === start;
      this.#parts.kept.put(FIRST_OP_KEY, start);
      const again = !met && this.#parts.kept.get(SAVES_KEY) !== start && this.#unsandboxed !== start;
      this.#firstOp = { start, done: again ? this.#serially(() => this.#loadAgain(start)) : Promise.resolve() };
    }
    await this.#firstOp.done;
    return status;
  }

  async #loadAgain(start: string): Promise<void> {
    // A box that went meanwhile, or a load that was made in its turn, leaves nothing to try.
    if (this.#parts.box.endpoint()?.start !== start || this.#parts.kept.get(SAVES_KEY) === start) {
      return;
    }
    this.#parts.log("box.logins", { op: "load", outcome: "again" });
    await this.#load(start);
    if (this.#parts.kept.get(SAVES_KEY) !== start) {
      // Its box's logins now never replace the person's (`#saveOnce`), and the tasks working in it are told so.
      this.#parts.log("box.logins", { op: "load", outcome: "unkept" });
    }
  }

  /** A page a task reads in a start whose logins weren't loaded before its first op starts, once for the task in that start, with `LOGINS_UNKEPT`. */
  #unkeptNoted(runId: string, answer: BrowserAnswer): BrowserAnswer {
    const start = this.#firstOp?.start;
    if (
      answer.outcome !== "done" ||
      !answer.text.startsWith("Page: ") ||
      start === undefined ||
      this.#where(runId) !== "cloud" ||
      this.#parts.box.endpoint()?.start !== start ||
      this.#parts.kept.get(SAVES_KEY) === start ||
      this.#toldUnkept.get(runId) === start
    ) {
      return answer;
    }
    this.#toldUnkept.set(runId, start);
    return { ...answer, text: withNote(answer.text, LOGINS_UNKEPT) };
  }

  /**
   * Tasks whose Chrome bar was closed (the route refuses them their Chrome from now on): each goes on in the cloud box from its
   * next command, with nothing asked, as a task whose Chrome could not take it does.
   */
  declined(runIds: readonly string[]): void {
    for (const runId of runIds) {
      this.#declined.add(runId);
      this.#toCloud.add(runId);
      // Before the edge says the Cancel was handled: a call of the task's waiting in the line to their Chrome is dropped, the running one cancelled,
      // and the sign-in and pay requests it opened there end, so no answer to one goes to either browser.
      this.#chromeStop(runId).abort(this.#chromeNotServing(runId));
      this.#parts.signins?.().taken(runId);
      this.#parts.payments?.().taken(runId);
      // A checkout read there is pressed nowhere: its approval finds it gone, and is told it was held.
      this.#dropCheckouts(runId);
    }
  }

  /** What stops the task's calls to their Chrome (`declined` fires it). */
  #chromeStop(runId: string): AbortController {
    let stop = this.#chromeStops.get(runId);
    if (stop === undefined) {
      stop = new AbortController();
      this.#chromeStops.set(runId, stop);
    }
    return stop;
  }

  /** A call's options as it goes to `where`: one to their Chrome also stops when the person stops the task there. */
  #stoppable(runId: string, where: Where, options: HostCallOptions): HostCallOptions {
    return where === "chrome" ? { ...options, signal: AbortSignal.any([options.signal, this.#chromeStop(runId).signal]) } : options;
  }

  /** A task the person stopped in their Chrome goes on in the cloud box from here: its tab is the cloud box's, and the Chrome it chose holds nothing against another task. */
  async #leaveDeclined(work: BrowserTaskWork, signal?: AbortSignal): Promise<boolean> {
    const runId = work.run.runId;
    if (!this.#toCloud.delete(runId)) {
      return false;
    }
    this.#choosing.delete(runId);
    await this.#chromeOf(runId).drop(runId);
    // Every move to your own browser takes a place there first, or waits Queued for one (rule 82): the box never holds more windows than its places.
    // A stop ends the wait (the call's signal, or the run's own stop), and the move is still to come.
    try {
      await work.run.browser?.cloudPlace(signal ?? new AbortController().signal);
    } catch (error) {
      this.#toCloud.add(runId);
      throw error;
    }
    this.#goTo(runId, "cloud", work);
    this.#parts.route?.forget(runId);
    return true;
  }

  /** What the runs tell of each browser task. */
  runs(): BrowserRunsHost {
    return {
      launched: (runId, fresh) => {
        this.#launched.add(runId);
        this.#launchedAt.set(runId, { at: this.#parts.now() });
        if (fresh) {
          this.#lastSaved = this.#parts.now();
        }
        const route = this.#parts.route;
        if (fresh && route !== undefined && this.#parts.prefersChrome?.(runId) === true && this.#startedByPerson(runId)) {
          // Their Chrome asked for: its first page opens there, and the cloud box is held from the first command that goes to it.
          route.go(runId, "chrome");
          this.#choosing.set(
            runId,
            route.chooseChrome(runId, this.#parts.chromeOn?.(runId)).catch(() => "none" as const),
          );
        } else if (this.#parts.home !== true && (fresh || this.#where(runId) === "cloud" || this.#windows.cloud.peek(runId) !== undefined)) {
          // At home no box is held: there is none (rule 214).
          if (fresh) {
            void this.#holdCloud(runId, "fresh");
          } else {
            this.#holdIfUp(runId);
          }
        }
        // The task is bound to a browser now, and says so from here on.
        this.#bind(runId);
        this.#parts.thumbs?.()?.launched(runId);
        this.#parts.log("box.task", { step: fresh ? "started" : "resumed" });
      },
      waiting: (runId) => {
        // Another browser task works in the cloud box, which stays held for it: the wait of this one starts no tail.
        if (this.#cloudWorking.delete(runId)) {
          if (this.#cloudWorking.size === 0) {
            void this.#parts.box.taskWaiting().catch((error: unknown) => this.#parts.failed(error));
          } else {
            this.#leftToOthers();
          }
        }
        this.#parts.log("box.task", { step: "waiting" });
      },
      ended: (runId, close, _busy, held, thread) => {
        // What the last still is said to be of, read before the task's page memory goes with its end.
        const host = this.pageHostOf(runId);
        const chrome = this.#where(runId) === "chrome";
        const summary = this.#summary(runId);
        const inCloud = this.#cloudHeld.delete(runId);
        this.#declined.delete(runId);
        this.#toCloud.delete(runId);
        this.#chromeStops.delete(runId);
        this.#heldBy.delete(runId);
        this.#launched.delete(runId);
        this.#places.delete(runId);
        this.#launchedAt.delete(runId);
        this.#cloudWorking.delete(runId);
        const others = this.#cloudWorking.size > 0;
        this.#ready.delete(runId);
        this.#pages.delete(runId);
        this.#windowLosses.delete(runId);
        this.#windowGaveUp.delete(runId);
        this.#windowDropped.delete(runId);
        this.#startPages.delete(runId);
        this.#lastPages.delete(runId);
        this.#openedHosts.delete(runId);
        this.#mentioned.delete(runId);
        this.#openCarried.delete(runId);
        this.#parts.outbound?.forget({ kind: "run", id: runId });
        this.#hosts.delete(runId);
        this.#toldComing.delete(runId);
        this.#toldUnkept.delete(runId);
        this.#pageBefore.delete(runId);
        this.#origins.delete(runId);
        this.#shown.delete(runId);
        this.#moved.delete(runId);
        this.#leftAt.delete(runId);
        this.#tries.delete(runId);
        this.#handled.delete(runId);
        this.#handedAt.delete(runId);
        this.#handedPending.delete(runId);
        this.#lapsed.delete(runId);
        this.#lapseNoted.delete(runId);
        this.#dropGrace(runId);
        this.#tabNames.delete(runId);
        this.#requestIn.delete(runId);
        this.#choosing.delete(runId);
        this.#movedByRefusal.delete(runId);
        this.#askedMoved.delete(runId);
        this.#bound.delete(runId);
        this.#boundSites.delete(runId);
        this.#recorded.delete(`${runId}\u0000named`);
        this.#recorded.delete(`${runId}\u0000provider_page`);
        this.#attempted.delete(runId);
        this.#narrowed.delete(runId);
        this.#dropCheckouts(runId);
        // The person's hands may be on the page, and nothing orders a still ahead of the view closing: a task they hold as it ends is not pictured.
        const pictured = this.#lastStill(runId, thread, held === true, host, chrome);
        // The task's windows close in each browser it used. The first window of their Chrome goes too when this was the last task holding a window
        // there, which has no box to park.
        const closing = Promise.all([this.#windows.cloud.release(runId, false, () => pictured), this.#chromeOf(runId).release(runId, true)]);
        const released = (): void => void closing.catch(() => undefined).then(() => this.#parts.route?.released(runId));
        this.#parts.bridge.ended(runId);
        this.#parts.views?.()?.taskEnded(runId);
        this.#parts.signins?.().taskEnded(runId, true);
        this.#parts.payments?.().taskEnded(runId);
        if (close === true) {
          // An opened browser closes with its end: the box parks now, its hooks saving the logins first (the commands spec, rule 101).
          void pictured.then(() => this.#parts.box.stop()).catch((error: unknown) => this.#parts.failed(error));
          released();
          this.#parts.log("box.task", { step: "closed", ...summary });
          return;
        }
        // Its tail starts now, in the box's order, so a task that starts while the save runs holds the box after it; the logins are saved
        // back while the box is up on that tail. Another browser task working in the box keeps it held instead.
        // The box's record names the tasks that hold it, so the seconds it runs are booked to them (`BoxLife.taskLeft`): a task that ends leaves them in the same step as the box's
        // own change, so no span is booked to a set that no longer holds it.
        if (inCloud) {
          void (others ? this.#parts.box.taskLeft(runId) : this.#handOn(runId)).catch((error: unknown) => this.#parts.failed(error));
          if (others) {
            this.#leftToOthers();
          }
        } else if (this.#parts.home !== true) {
          // A box a restart took the task's hold from still names it: it is let go of here, a no-op for a box that does not.
          void this.#parts.box.taskLeft(runId, { alone: !others }).catch((error: unknown) => this.#parts.failed(error));
        }
        released();
        if (inCloud) {
          void this.#serially(() => this.#save());
        }
        this.#parts.log("box.task", { step: "ended", ...summary });
      },
      released: (runId) => this.#parts.views?.()?.released(runId),
      open: (runId, url) => this.#open(runId, url),
    };
  }

  /**
   * The person's Chrome went (its connection closed, or its grant ended): the tasks whose current tab was there lose it as they lose a box that
   * went. Their views end and the sign-ins and payments they waited on are over; a task in the cloud box is not touched. With `keepViews` (the connection
   * closed, and the same Chrome may be back within moments) the views are not ended here: they are paused by the views themselves (`browserAway`) and end
   * after their own grace.
   */
  chromeGone(keepViews = false): void {
    this.#awayCount += 1;
    for (const runId of this.#parts.route?.chromeRuns() ?? []) {
      // The worker this task's session is with, noted before anything else can admit another one.
      const worker = this.#workerOf(runId);
      if (worker !== undefined && !this.#heldBy.has(runId)) {
        this.#heldBy.set(runId, worker);
      }
      if (!keepViews) {
        this.#parts.views?.()?.taskEnded(runId);
      }
      // The person's sign-in and payment confirms on their phone follow the session, not the link: a blip of the network does not close them. They end with
      // the session (a new worker, the ten minutes, the grant) or at once for a Chrome that keeps nothing by id.
      if (!(keepViews && this.#sessionHolds(runId))) {
        this.#endConfirms(runId);
      } else {
        // ...but a payment card is a decision that needs this Chrome: it says the link is away at once and ends on its own short clock, never the session's ten minutes.
        this.#parts.payments?.().linkAway(runId);
      }
      if (keepViews) {
        this.#graceFor(runId);
      } else {
        // The link is over for good (the grant ended, or the person unlinked it): nothing is waited for, and the task is told at once.
        this.#dropGrace(runId);
        this.#lapse(runId).catch((error: unknown) => this.#parts.failed(error));
      }
    }
  }

  /** The sign-ins and payments the task waited on in this Chrome are over. */
  #endConfirms(runId: string): void {
    this.#parts.signins?.().taskEnded(runId);
    this.#parts.payments?.().taskEnded(runId, true);
  }

  /** The worker of their Chrome the task's session would be with: the one last admitted for the task's browser, connected or not. */
  #workerOf(runId: string): string | undefined {
    return this.#parts.route?.chromeWorker?.(runId) ?? this.#parts.route?.chromeStart();
  }

  /**
   * The person's Chrome was admitted under the worker `start` (of the browser link `hostId`, when it is said) and listed the windows it has: the windows the edge
   * records for their tasks are rebuilt from the list, so a task keeps the window the Chrome still has and loses one it does not. A Chrome that lists none (an
   * extension that does not) is let alone.
   *
   * A task whose session was with another worker of that browser has lost it: the Chrome or the extension really restarted (`#workerChanged`).
   */
  chromeListed(start: string, windows: readonly string[] | undefined, hostId?: string): void {
    const moved = new Set<string>();
    for (const runId of this.#parts.route?.chromeRuns() ?? []) {
      if (hostId !== undefined && this.#parts.route?.hostFor(runId) !== hostId) {
        continue;
      }
      const before = this.#heldBy.get(runId);
      this.#heldBy.set(runId, start);
      if (before !== undefined && before !== start) {
        moved.add(runId);
        this.#workerChanged(runId, start);
      }
    }
    // (the windows are kept with the Chrome that listed them: the claims of another Chrome's tasks are not touched by this list)
    if (windows !== undefined) {
      const host = hostId ?? this.#parts.route?.chromeHost?.();
      const own = this.#chromeWindows(host);
      this.#rebuildWindows(own, start, windows, moved);
      this.#retireLegacyWindows();
      // An extension that does not say `desired` is told no state: the windows it lists that no task claims are closed by call.
      if (host !== undefined && this.#parts.sessions?.get(host) !== undefined && !this.#parts.sessions.desires(host)) {
        own.closeUnclaimed(windows);
      }
    }
  }

  /**
   * The claims rebuilt from what the Chrome lists. A task loses its page there when the Chrome no longer lists its window: read before the claims are rebuilt, and for
   * a task whose worker changed (`moved`), after (the admission's record carried over only the claims the new worker lists). Each is noted in `#windowDropped`.
   */
  #rebuildWindows(own: Windows, start: string, windows: readonly string[], moved: ReadonlySet<string>): void {
    const unlisted = (this.#parts.route?.chromeRuns() ?? []).filter((runId) => {
      const held = own.peek(runId);
      return held !== undefined && !windows.includes(held.window ?? "w1");
    });
    own.reconcile(start, windows);
    for (const runId of [...unlisted, ...[...moved].filter((each) => own.peek(each) === undefined)]) {
      this.#windowDropped.add(runId);
    }
  }

  /**
   * Windows an earlier edge kept for the person's Chrome in a store of its own (`chrome.windows`): the task's windows are the session record's alone now, so the old
   * store is deleted. Whatever of it the worker still has is not in the desired state it is told at its admission, which closes it.
   */
  #retireLegacyWindows(): void {
    if (this.#parts.sessions !== undefined && this.#parts.kept.get(LEGACY_WINDOWS_KEY) !== undefined) {
      this.#parts.kept.delete(LEGACY_WINDOWS_KEY);
    }
  }

  /**
   * The browser a task's session was with exited and came back as another worker, which knows nothing of the calls of the old one's and none of its windows
   * (and the old one's answers kept by id are gone with it). That ends the session at once, for a Chrome that keeps its calls by id: a call that went out
   * to the old worker fails as the Chrome restarting and is never sent to the new one, a hold the person had is handed back, and the sign-ins and payments
   * they were asked to confirm are over. A call that was never sent may still go to the new worker. An extension that announced nothing keeps today's way.
   */
  #workerChanged(runId: string, start: string): void {
    if (this.#parts.route?.callsKept?.(runId) !== true) {
      return;
    }
    this.#parts.log("box.task", { step: "chrome_restarted" });
    for (const ride of [...(this.#rides.get(runId) ?? [])]) {
      if (ride.start !== start) {
        ride.stop();
      }
    }
    this.#dropGrace(runId);
    this.#endConfirms(runId);
    if (this.#parts.held?.(runId) === true) {
      const subject = chromeSubject(this.#parts.chromeName?.(runId));
      this.#parts
        .handBack?.(runId, `${subject} restarted, so the browser the person had is gone. ${AFTER_RESTART}`)
        ?.catch((error: unknown) => this.#parts.failed(error));
    }
  }

  /** The person's Chrome connected: no task is told it is not, and those that were are no longer. */
  chromeBack(): void {
    // A payment card whose Chrome link was away is open and payable again: its clock stops and its devices are told.
    for (const runId of this.#parts.route?.chromeRuns() ?? []) {
      if (this.#chromeServes(runId)) {
        this.#parts.payments?.().linkBack(runId);
      }
    }
    for (const runId of new Set([...this.#graces.keys(), ...this.#lapsed])) {
      if (this.#chromeServes(runId)) {
        this.#dropGrace(runId);
        this.#lapsed.delete(runId);
        this.#lapseNoted.delete(runId);
      }
    }
    // The calls that waited for the session ask again now (by the id they had), those of a task a Chrome serves again.
    for (const runId of [...this.#awaited.keys()]) {
      if (this.#chromeServes(runId)) {
        this.#wake(runId, "back");
      }
    }
  }

  /** The calls of a task that wait for its Chrome go on: it is back, or the session is over. */
  #wake(runId: string, outcome: "back" | "over"): void {
    const waiting = this.#awaited.get(runId);
    this.#awaited.delete(runId);
    for (const wake of waiting ?? []) {
      wake(outcome);
    }
  }

  /**
   * Whether a task's Chrome is a session that outlives the link being away: it announced that it keeps the answer to each call by its id (`callsKept`), and
   * the task's current tab is there. Only a new worker `start`, the grant ending, the person, or the ten minutes (`SESSION_AWAY_MS`) end it; silence does not.
   */
  #sessionHolds(runId: string): boolean {
    return this.#where(runId) === "chrome" && this.#parts.route?.callsKept?.(runId) === true;
  }

  /**
   * The Chrome of a task whose session holds went away: the call waits for it as it waits on a person, and asks again (by the id it had) once it is back.
   * `over` when the session ended meanwhile. Rejects with the signal's reason when the call is stopped.
   */
  #awayWait(runId: string, signal: AbortSignal, limit?: AbortSignal): Promise<"back" | "over" | "late"> {
    signal.throwIfAborted();
    if (limit?.aborted === true) {
      return Promise.resolve("late");
    }
    return new Promise((resolve, reject) => {
      const waiting = this.#awaited.get(runId) ?? new Set();
      this.#awaited.set(runId, waiting);
      const leave = (): void => {
        waiting.delete(wake);
        if (waiting.size === 0 && this.#awaited.get(runId) === waiting) {
          this.#awaited.delete(runId);
        }
      };
      const wake = (outcome: "back" | "over"): void => {
        signal.removeEventListener("abort", stop);
        limit?.removeEventListener("abort", spent);
        resolve(outcome);
      };
      // The time a call that changes a page has is spent: it stops waiting, and the one who made it is told.
      const spent = (): void => {
        signal.removeEventListener("abort", stop);
        leave();
        resolve("late");
      };
      const stop = (): void => {
        limit?.removeEventListener("abort", spent);
        leave();
        reject(signal.reason);
      };
      waiting.add(wake);
      signal.addEventListener("abort", stop, { once: true });
      limit?.addEventListener("abort", spent, { once: true });
    });
  }

  #dropGrace(runId: string): void {
    const timer = this.#graces.get(runId);
    if (timer !== undefined) {
      clearTimeout(timer);
    }
    this.#graces.delete(runId);
    this.#keepGone(runId, undefined);
    this.#keepSession(runId, false);
  }

  /** Records, or with no time forgets, when the task's Chrome went. */
  #keepGone(runId: string, at: number | undefined): void {
    const kept = this.#parts.kept.get(GONE_KEY);
    const all: Record<string, number> = typeof kept === "object" && kept !== null ? { ...(kept as Record<string, number>) } : {};
    if (at === undefined ? all[runId] === undefined : all[runId] === at) {
      return;
    }
    if (at === undefined) {
      delete all[runId];
    } else {
      all[runId] = at;
    }
    if (Object.keys(all).length === 0) {
      this.#parts.kept.delete(GONE_KEY);
    } else {
      this.#parts.kept.put(GONE_KEY, all);
    }
  }

  /** The tasks whose Chrome went while it announced it keeps its calls by their ids, as kept across a restart of the object. */
  #keptSessions(): Set<string> {
    const kept = this.#parts.kept.get(KEPT_KEY);
    return new Set(Array.isArray(kept) ? kept.filter((each): each is string => typeof each === "string") : []);
  }

  #keepSession(runId: string, holds: boolean): void {
    const all = this.#keptSessions();
    if (all.has(runId) === holds) {
      return;
    }
    if (holds) {
      all.add(runId);
    } else {
      all.delete(runId);
    }
    if (all.size === 0) {
      this.#parts.kept.delete(KEPT_KEY);
    } else {
      this.#parts.kept.put(KEPT_KEY, [...all]);
    }
  }

  /** The object restarted: the tasks whose Chrome had gone before it keep the grace they had left, and are told once it is over like any other. */
  resumeGraces(): void {
    const kept = this.#parts.kept.get(GONE_KEY);
    if (typeof kept !== "object" || kept === null) {
      return;
    }
    for (const [runId, at] of Object.entries(kept as Record<string, unknown>)) {
      if (typeof at === "number") {
        this.#graceFor(runId, at);
      }
    }
  }

  /** How long a task's Chrome that went is waited for before the task is told: ten minutes for a session (`holds`), the view's wait while its view waits, else the grace. */
  #graceMs(runId: string, holds: boolean): number {
    // A Chrome that stays away is waited for 30 seconds and the task then goes on in your own browser (rule 268), a session's ten minutes included.
    if (this.#parts.views?.()?.awayFor(runId) !== true) {
      return this.#parts.chromeGraceMs ?? CHROME_AWAY_WAIT_MS;
    }
    return holds ? (this.#parts.sessionAwayMs ?? SESSION_AWAY_MS) : VIEW_GRACE_MS;
  }

  /** A task in a Chrome that went is told so once the grace is over and no Chrome of theirs serves it: its commands there answer so at once, and a hold the person had of its browser is handed back. */
  #graceFor(runId: string, since?: number): void {
    if (this.#graces.has(runId)) {
      return;
    }
    // One wait for the Chrome that is gone: a task whose view waits for it (paused) waits as long as the view does, so the person's hold is not handed back
    // while their view may still resume.
    // A Chrome that keeps its calls by their ids is a session that silence does not end: it counts as unused after ten minutes away, the clock of rule 101.
    const holds = this.#sessionHolds(runId) || this.#keptSessions().has(runId);
    this.#keepSession(runId, holds);
    const grace = this.#graceMs(runId, holds);
    const now = this.#parts.now();
    const delay = since === undefined ? grace : Math.max(since + grace - now, Math.min(RESTART_GRACE_MS, grace));
    this.#keepGone(runId, since ?? now);
    this.#graces.set(
      runId,
      setTimeout(() => {
        this.#graces.delete(runId);
        this.#lapse(runId).catch((error: unknown) => this.#parts.failed(error));
      }, delay),
    );
  }

  async #lapse(runId: string): Promise<void> {
    try {
      // A task that has since gone on in the cloud box has nothing in the Chrome to be told of.
      if (this.#chromeServes(runId) || this.#where(runId) !== "chrome") {
        return;
      }
      this.#lapsed.add(runId);
      this.#parts.log("box.task", { step: "chrome_lapsed" });
      // The session is over: what the person was asked to confirm on their phone in it is too.
      this.#endConfirms(runId);
      // The calls that waited for the session are told it is over.
      this.#wake(runId, "over");
      // A person who held its browser there has nothing to hand back from: their view went with the Chrome, so the task is handed back for them.
      if (this.#parts.held?.(runId) === true) {
        const subject = chromeSubject(this.#parts.chromeName?.(runId));
        await this.#parts.handBack?.(runId, `${subject} is not connected now, so the browser the person had is gone. ${THEIR_CHROME_LAB_HINT}`);
      }
    } finally {
      // The grace has an end: once the task is told (or has no need to be), a restart has nothing to resume, and a record kept for a Chrome that never
      // comes back would only outlive the task.
      this.#keepGone(runId, undefined);
      this.#keepSession(runId, false);
    }
  }

  /**
   * A model is writing the command that starts a browser task: its box comes up now, while the rest of the line is still arriving. Nothing
   * waits on it. A task that launches takes the box as it would have started it; if none does within `EXPECTED_MS` the box is let go, and no
   * other is started this way for `EXPECTED_COOLDOWN_MS`.
   */
  expect(): void {
    const now = this.#parts.now();
    if (this.#expected !== undefined || now < this.#expectCoolUntil) {
      return;
    }
    const expected: Expected = { timer: setTimeout(() => this.#unexpected(expected), EXPECTED_MS) };
    this.#expected = expected;
    this.#parts.log("box.task", { step: "expected" });
    void this.#parts.box
      .taskStarted()
      .then((status) => {
        if (status.state === "running") {
          expected.fresh = status.startedAt >= now;
        }
      })
      .catch((error: unknown) => this.#parts.failed(error));
  }

  /** No task launched in the box started ahead of one: it is let go as a task's end lets it go, or parked when this start made it. */
  #unexpected(expected: Expected): void {
    if (this.#expected !== expected) {
      return;
    }
    this.#expected = undefined;
    this.#expectCoolUntil = this.#parts.now() + EXPECTED_COOLDOWN_MS;
    this.#parts.log("box.task", { step: "unclaimed" });
    if (this.#cloudWorking.size > 0) {
      this.#leftToOthers();
      return;
    }
    // A box this start made is nobody's, a waiting task's having parked before it. One that was up goes back on the tail the start took from it.
    const over = expected.fresh === false || (expected.fresh === undefined && this.#cloudHeld.size > 0);
    const park = over ? this.#handOn() : this.#parts.box.stop().then(() => undefined);
    void park.catch((error: unknown) => this.#parts.failed(error));
  }

  /** A task takes the box: one started ahead of it is its own from here. */
  #claimed(): void {
    if (this.#expected !== undefined) {
      clearTimeout(this.#expected.timer);
      this.#expected = undefined;
    }
    this.#unclaimed = undefined;
  }

  /**
   * What the box does around a start and a park: the logins and the tabs brought in after a start; before a park, the views end, then the
   * logins are saved. A box that went ends its views too.
   */
  hooks(): BoxHooks {
    // The cloud box's own end takes the requests of the tasks that work in it, and no task's in the person's Chrome.
    const madeInBox = (runId: string): boolean => this.requestedIn(runId) === "cloud";
    return {
      starting: () => this.#prefetch(),
      afterStart: (endpoint) => {
        // A start while a command is still being written, or one nothing claimed since, is known by its id when it parks.
        if (this.#expected !== undefined) {
          this.#unclaimed = endpoint.start;
        }
        return this.#serially(() => this.#load(endpoint.start));
      },
      startFailed: () => this.#dropFetched(),
      beforeStop: async (endpoint, why: StopReason) => {
        this.#dropFetched();
        this.#parts.signins?.().boxGone(madeInBox);
        this.#parts.payments?.().boxGone(madeInBox);
        await this.#parts.views?.()?.boxStopping();
        // A box no task took holds the logins as they were loaded: saving them again would only replace them with themselves.
        if (why !== "failed" && this.#unclaimed !== endpoint.start) {
          await this.#serially(() => this.#save());
        }
        this.#parts.boxGone?.("parked", madeInBox);
      },
      lost: () => {
        this.#dropFetched();
        this.#parts.signins?.().boxGone(madeInBox);
        this.#parts.payments?.().boxGone(madeInBox);
        void this.#parts.views?.()?.boxStopping();
        this.#parts.boxGone?.("lost", madeInBox);
      },
    };
  }

  /**
   * An opened browser's page, once its launch brought the box up (the commands spec, rule 100): `url` in the blank tab the box shows, or in a
   * new tab in front of the others; without one, a blank tab in front. The site its page is on; undefined when the box couldn't be reached.
   */
  async #open(runId: string, url: string | undefined): Promise<{ readonly site?: string } | { readonly failed: OpenFailure } | undefined> {
    // The browser is the one the task was asked to open in: their Chrome if it began there, else the cloud box.
    const where = this.#where(runId);
    if (where === "cloud") {
      const status = await this.#cloudReady(runId);
      if (status.state !== "running") {
        return openFailure(status);
      }
    }
    // The Chrome the task works in is pinned before its window is decided, as for its own calls: a task with no Chrome yet is given no window, never one in another store.
    if (where === "chrome" && (await this.#choosing.get(runId)?.catch(() => "none" as const)) !== undefined) {
      return undefined;
    }
    const memory = this.#pages.get(runId) ?? new PageMemory();
    this.#pages.set(runId, memory);
    if (url !== undefined) {
      this.#startPages.set(runId, url);
    }
    // The first window may be gone (the last task's end closed it): the page then opens in a window of its own, made once.
    for (let attempt = 0; ; attempt++) {
      const opened = await this.#openOnce(where, runId, url, memory, attempt === 0);
      if (opened !== "again") {
        return opened;
      }
    }
  }

  /** One try at `#open` in the task's window; `again` when the first window turned out to be gone (and `mayRetry`), which is then given to no task and the next try opens another. */
  async #openOnce(
    where: Where,
    runId: string,
    url: string | undefined,
    memory: PageMemory,
    mayRetry: boolean,
  ): Promise<{ readonly site?: string } | { readonly failed: OpenFailure } | undefined | "again"> {
    const window = await this.#windowsOf(where, runId).of(runId);
    if (typeof window === "string") {
      return undefined;
    }
    const work = this.#ownWork("open", runId, where);
    try {
      const page = await this.#showPage(work, url, window);
      if (url !== undefined) {
        this.#moved.add(runId);
      }
      if (mayRetry && where === "chrome" && window.window === undefined && page?.outcome === "refused" && page.code === "not_found") {
        await this.#windowsOf(where, runId).firstWindowGone();
        return "again";
      }
      // A page that couldn't be reached is still a tab the person can use: they see the browser's own error there.
      const read = page?.outcome === "done" ? readObservation(page.text) : undefined;
      if (page === undefined) {
        return undefined;
      }
      if (read?.ok !== true) {
        return {};
      }
      this.#seeFull(runId, memory, read.observation);
      const site = siteOf(read.observation.url);
      return site === undefined ? {} : { site };
    } finally {
      this.#parts.bridge.ended(work.id);
    }
  }

  /** `url` in the window's blank tab or in a new tab in front, or a blank tab in front: the answer that shows the page; none when the box was lost. */
  async #showPage(work: Work, url: string | undefined, window: { readonly window?: string }, stop?: AbortSignal): Promise<BrowserAnswer | undefined> {
    const shown = await this.#own(work, "observe", { ...window }, stop);
    if (shown.outcome === "lost") {
      return undefined;
    }
    const seen = shown.outcome === "done" ? readObservation(shown.text) : undefined;
    const blank = seen?.ok === true && isBlank(seen.observation.url);
    let page: BrowserAnswer = shown;
    if (url !== undefined) {
      page = await this.#own(work, "open", blank ? { url, ...window } : { url, new: true, ...window }, stop);
    } else if (!blank) {
      page = await this.#own(work, "tabs_new", { ...window }, stop);
    }
    return page.outcome === "lost" ? undefined : page;
  }

  /** The person's own words for the run (`namedWords`: their turns and answers, never the brief, a page, a result or the thread). */
  #namedWords(runId: string): readonly string[] {
    return this.#parts.namedWords?.(runId) ?? this.#parts.personsWords?.(runId) ?? [];
  }

  /** The errand a door bound for the run, kept by its site so a provider's page that returns to it is open (`#namedSites`) and a later door joins it as first bound (`#errandFor`). */
  #keepBound(runId: string, errand: ErrandStart): void {
    const kept = this.#boundSites.get(runId) ?? new Map<string, ErrandStart>();
    if (!kept.has(errand.site)) {
      kept.set(errand.site, errand);
    }
    this.#boundSites.delete(runId);
    this.#boundSites.set(runId, kept);
    if (this.#boundSites.size > 64) {
      this.#boundSites.delete(this.#boundSites.keys().next().value as string);
    }
  }

  /**
   * `personOnly` for the browser a sign-in's own calls go to (`requestedIn`, which may not be the one the task's tab is in): the sign-in flow asks it about each page it reads in their
   * Chrome, before it types, clicks, presses or fills there. The extension no longer refuses such a page, so the flow's own calls are held to the same answer as the task's commands.
   */
  async personOnlyAt(_runId: string, _where: Where, _url: string, signInMark: boolean): Promise<boolean> {
    // Another company's sign-in or consent page is open like any page; the one page closed is one the box wrote the sign-in mark on, because it hid a secret.
    return signInMark;
  }

  /** Whether `name` is the account their own words name for the site of `page` (`parts.namesAccount`); the sign-in asks it again where it types the name. */
  async namesAccount(runId: string, name: string, page: string | undefined): Promise<boolean> {
    return (await this.#parts.namesAccount?.(runId, name, page)) === true;
  }

  /**
   * The account a `browser signin` signs in as (`parts.accountFor`): the one it was given or the one their words name, and none when there is none. Undefined when it is
   * refused: an account that is not one their words name for the page's site, given or not. Without the reader of their words no account is given any site.
   */
  async signInAccount(runId: string, given: string | undefined, page: string | undefined): Promise<{ readonly as: string | undefined } | undefined> {
    if (this.#parts.accountFor === undefined) {
      return given === undefined ? { as: undefined } : undefined;
    }
    return await this.#parts.accountFor(runId, given, page);
  }

  /**
   * Whether the press judge reads a press of the sign-in's own as neither a payment nor a send (`asked` is empty: nothing the sign-in presses is the person's to ask
   * for), on the page `text` (an observation). Undefined when the judge is absent or could not read it; the verdict alone is logged.
   */
  async judgeOwnPress(runId: string, press: Press, text: string): Promise<PressVerdict | undefined> {
    const judge = this.#parts.judge;
    const read = readObservation(text);
    if (judge === undefined || !read.ok) {
      return undefined;
    }
    const memory = new PageMemory();
    memory.observed(read.observation, false);
    const judgement = { ...judgedPress(press, memory.seen(), false), asked: "" };
    const key = JSON.stringify([runId, judgementText(judgement)]);
    const kept = this.#kept(key, 0);
    const verdict = kept ?? (await this.#inRun(runId, () => this.#judgeTwice(judge, judgement, AbortSignal.timeout(PRESS_JUDGE_MS + 2_000))));
    if (kept === undefined && verdict !== undefined) {
      this.#keepVerdict(key, verdict, 0);
    }
    this.#parts.log("box.press", { verdict: verdict ?? "unread", own: true });
    return verdict;
  }

  async pageNow(runId: string): Promise<string | undefined> {
    const memory = this.#pages.get(runId) ?? new PageMemory();
    this.#pages.set(runId, memory);
    this.#handedAt.delete(runId);
    const where = this.#where(runId);
    const window = await this.#windowsOf(where, runId).of(runId);
    if (typeof window === "string") {
      return undefined;
    }
    const work = this.#ownWork("look", runId, where);
    try {
      const answer = await this.#own(work, "observe", { ...window });
      const read = answer.outcome === "done" ? readObservation(answer.text) : undefined;
      if (answer.outcome !== "done" || read?.ok !== true) {
        return undefined;
      }
      this.#seeFull(runId, memory, read.observation);
      this.#handedAt.set(runId, read.observation.url);
      return answer.text;
    } catch {
      return undefined;
    } finally {
      this.#parts.bridge.ended(work.id);
    }
  }

  /**
   * The browser a command goes to (the commands spec, rule 140): the one `--in` names on an `open` or a new tab, else where the task's current tab
   * is. A name that finds no Chrome of theirs fails the command in fixed words, and nothing is opened.
   */
  async #targetOf(work: BrowserTaskWork, request: BrowserCall, signal: AbortSignal): Promise<Where> {
    const runId = work.run.runId;
    await this.#leaveDeclined(work, signal);
    const current = this.#where(runId);
    // A task asked for in their Chrome that it can't take at its first command meets the refusal and stays there, held (rule 140).
    const first = this.#choosing.get(runId);
    if (first !== undefined && current === "chrome") {
      this.#choosing.delete(runId);
      const refused = await first;
      if (refused !== undefined) {
        this.#unchosen.add(runId);
        throw this.#missedChrome(work, refused);
      }
    }
    if (request.in === undefined || (request.op !== "open" && request.op !== "tabs_new")) {
      return await this.#stillInChrome(work, current);
    }
    // Where your Sylo lives on their computer, --in cloud means their Chrome too: there is no other browser (rule 214).
    if (request.in === "cloud" && this.#parts.home !== true) {
      this.#leaveForCloud(work, current);
      return "cloud";
    }
    await this.#chooseIn(runId, request.in === "cloud" ? "chrome" : request.in);
    return "chrome";
  }

  /** The person's Chrome for a command that names it (`chrome`, or one of their browsers by name): refused in fixed words when this task may not use it or it can't be had. */
  async #chooseIn(runId: string, named: string): Promise<void> {
    // Their Chrome is for the person's own words: a task a routine, a mail or a page started works in the cloud box whatever it reads or is told.
    // A name is the person's own words, as at the task's start: once the task has read a page, a name in its commands may have come from that page.
    const route = this.#parts.route;
    const refused = route === undefined ? "none" : await route.chooseChrome(runId, named === "chrome" ? undefined : named);
    if (refused !== undefined) {
      throw chromeRefusal(refused, this.#parts.pairedBrowsers?.() ?? [], this.#at());
    }
  }

  /**
   * The refusal of a task asked for in their Chrome that its Chrome can't take (the commands spec, rule 140): in the fixed words for why, and the task stays
   * in their Chrome, held there (it may not go to your own browser until the person's own message reaches it), so nothing opens anywhere.
   */
  #missedChrome(work: BrowserTaskWork, refused: ChromeRefusal): CommandError {
    if (this.#parts.home !== true) {
      work.run.browser?.chromeMissed(CHROME_MISSES[refused]);
    }
    return chromeRefusal(refused, this.#parts.pairedBrowsers?.() ?? [], this.#at());
  }

  /**
   * `--in cloud` for a task: refused while it is held in their Chrome, which could not take what the person asked for, until the person's own message
   * reaches it (rule 140): the model decides nothing about leaving. A task whose Chrome lapsed past the grace is held from its first `--in cloud`.
   */
  #leaveForCloud(work: BrowserTaskWork, current: Where): void {
    const runId = work.run.runId;
    if (current === "chrome" && this.#lapsed.has(runId) && !this.#lapseNoted.has(runId)) {
      this.#lapseNoted.add(runId);
      work.run.browser?.chromeMissed("not_connected");
    }
    // A task in their Chrome takes a place of your own browser only while one is free, taken in the same step as the check (released by the call
    // if the page does not open there): the box never holds more windows than its places.
    if (current === "chrome" && work.run.browser?.reserveCloud() === false) {
      throw cloudFull();
    }
    // Their own words asked for their Chrome: a payment is never made in Sylo's own browser on the edge's account for it, the person is asked.
    if (current === "chrome" && this.#parts.prefersChrome?.(runId) === true) {
      this.#askedMoved.add(runId);
    }
  }

  /**
   * Where a command with no `--in` goes: the task's current tab. A task asked for in their Chrome that has none yet chooses it again, so it works there from
   * the first command their Chrome can take, and meets the refusal (held, in their Chrome) until then.
   */
  async #stillInChrome(work: BrowserTaskWork, current: Where): Promise<Where> {
    const runId = work.run.runId;
    if (current === "chrome" && this.#parts.prefersChrome?.(runId) === true && this.#unchosen.has(runId)) {
      const refused = await this.#chooseAgain(runId);
      if (refused !== undefined) {
        throw this.#missedChrome(work, refused);
      }
      this.#unchosen.delete(runId);
    }
    return current;
  }

  /** Their Chrome chosen for a task again, after its first try found none: it works there from the first command their Chrome can take. */
  #chooseAgain(runId: string): Promise<ChromeRefusal | undefined> {
    return this.#parts.route?.chooseChrome(runId, this.#parts.chromeOn?.(runId)).catch(() => "none" as const) ?? Promise.resolve("none" as const);
  }

  /** A tab named by the last listing of both browsers goes to the browser it is in, under the name that browser gave it; any other call goes where it was sent. */
  #routed(runId: string, request: BrowserCall, target: Where): { readonly where: Where; readonly request: BrowserCall } {
    const tab = request.args.tab;
    const named = (request.op === "tabs_switch" || request.op === "tabs_close") && typeof tab === "string" ? this.#tabNames.get(runId)?.get(tab) : undefined;
    return named === undefined ? { where: target, request } : { where: named.where, request: { ...request, args: { ...request.args, tab: named.tab } } };
  }

  /** Whether the task has a window in each browser, so `tabs` lists both. */
  #usesBoth(runId: string): boolean {
    return this.#windows.cloud.peek(runId) !== undefined && this.#chromeOf(runId).peek(runId) !== undefined;
  }

  /**
   * `tabs` for a task with tabs in both browsers: each browser's listing, the tabs of their Chrome numbered on from the last of the cloud box's and
   * each marked with the browser it is in. A browser that can't answer is left out, unless it is the one the task works in.
   */
  async #listBoth(work: BrowserTaskWork, options: HostCallOptions): Promise<BrowserAnswer> {
    const runId = work.run.runId;
    const current = this.#where(runId);
    const listed = new Map<Where, BrowserAnswer>();
    for (const where of ["cloud", "chrome"] as const) {
      try {
        listed.set(where, await this.#listIn(work, where, options));
      } catch (error) {
        if (where === current) {
          throw error;
        }
      }
    }
    const mine = listed.get(current);
    const theirs = listed.get(current === "cloud" ? "chrome" : "cloud");
    if (mine === undefined || mine.outcome !== "done" || theirs?.outcome !== "done") {
      return mine ?? { outcome: "lost" };
    }
    const merged = mergeTabs(current === "cloud" ? mine.text : theirs.text, current === "cloud" ? theirs.text : mine.text, current);
    this.#tabNames.set(runId, merged.names);
    return { outcome: "done", text: merged.text };
  }

  /**
   * Whether the tab the task works in shows a page it may not act on right now (`personOnlyNow`), read from the browser's own list of tabs, not from the last look: the extension
   * no longer checks the live tab, so a page that moved after the last look (a redirect, an opener) is met here before a press. Their Chrome only, in every mode: the cloud's browser
   * never had this check and gains no operation. A list that can't be read adds no refusal to the last look's.
   */
  async #liveClosed(work: BrowserTaskWork, signal: AbortSignal): Promise<boolean> {
    const runId = work.run.runId;
    if (this.#where(runId) !== "chrome") {
      return false;
    }
    try {
      const answer = await this.#listIn(work, "chrome", { signal });
      if (answer.outcome !== "done") {
        return false;
      }
      const tab = currentTab(answer.text);
      return tab?.signInMark === true;
    } catch {
      return false;
    }
  }

  /** One browser's `tabs_list` for the task, held to the cloud box's life when it is that one. */
  async #listIn(work: BrowserTaskWork, where: Where, options: HostCallOptions): Promise<BrowserAnswer> {
    const runId = work.run.runId;
    if (where === "cloud") {
      mustBeRunning(await this.#cloudReady(runId, options.signal));
    }
    const placed = await this.#placed(runId, where, { op: "tabs_list", args: {} });
    const key = options.key === undefined ? undefined : `${options.key}:${where}`;
    return await this.#parts.bridge.browser(this.#under(work.hosts, where)).call(placed, this.#stoppable(runId, where, { ...options, key }));
  }

  /**
   * One browser task's way to the box (the `Browser` seam): its calls wait for the box its launch started, then go through the bridge. The seam is a
   * plain object, so it is spread here with its `call` wrapped; it must stay one.
   */
  browser(work: BrowserTaskWork): Browser {
    const browser = this.#browserOf(work);
    return {
      ...browser,
      call: async (request, options) => {
        const answer = await browser.call(request, options);
        this.#firstServed(work.run.runId, request.op, answer.outcome);
        this.#told(work.run.runId, request.op, answer);
        return this.#unkeptNoted(work.run.runId, answer);
      },
    };
  }

  /**
   * The check an address `sylo web read` fetches meets in this task (the commands spec, rule 85): the same one a typed text meets, since an address carries
   * what is in it to its host. The task never opened the site by a browser command, so the reading is told it is being fetched.
   */
  outbound(work: BrowserTaskWork): Outbound {
    return {
      address: async (url, signal) => {
        const check = this.#parts.outbound;
        if (check !== undefined) {
          await check.check({ work: { kind: "run", id: work.run.runId }, host: hostOf(url), reached: "read", texts: [url] }, signal);
        }
      },
    };
  }

  /**
   * One call's answer, for the task's own line: where it ran, how many pages it opened, how its last call ended. A call their Chrome ended by shutting the
   * tab says so in its `detail` (`guard_<reason>`): that is logged when it is told, not only when the task ends, so a booking that stalls is read from the log.
   */
  #told(runId: string, op: string, answer: BrowserAnswer): void {
    // A task that has ended has no story to add to (its line is written): an answer that comes late starts none.
    const story = this.#launched.has(runId)
      ? (this.#stories.get(runId) ?? { calls: 0, pages: 0, where: new Set<Where>(), closedBy: undefined, last: undefined })
      : undefined;
    if (story !== undefined) {
      this.#stories.set(runId, story);
      story.calls += 1;
      story.where.add(this.#where(runId));
      if (answer.outcome === "done" && op === "open") {
        story.pages += 1;
      }
      story.last = answer.outcome === "done" || answer.outcome === "lost" ? answer.outcome : answer.code;
    }
    const closed = guardClosedBy(answer);
    if (closed !== undefined) {
      if (story !== undefined) {
        story.closedBy = closed;
      }
      this.#parts.log("box.task", { step: "chrome_closed", reason: closed, op });
    }
  }

  /** The fields of the line a task ends with: where it ran, its calls and pages, what shut its tab (`none`), and how its last call ended. */
  #summary(runId: string): Record<string, string | number> {
    const story = this.#stories.get(runId);
    this.#stories.delete(runId);
    const used = [...(story?.where ?? [])];
    const where = used.length > 1 ? "both" : (used[0] ?? "none");
    return {
      where,
      calls: story?.calls ?? 0,
      pages: story?.pages ?? 0,
      closed_by: story?.closedBy ?? "none",
      last_code: story?.last ?? "none",
    };
  }

  /** How long a task waited from its launch for its first command to be answered, and how much of that was its box: the wait people feel. */
  #firstServed(runId: string, op: string, outcome: string): void {
    const launch = this.#launchedAt.get(runId);
    if (launch === undefined) {
      return;
    }
    this.#launchedAt.delete(runId);
    this.#parts.log("box.task", {
      step: "first_command",
      first_command_ms: this.#parts.now() - launch.at,
      ...(launch.boxMs === undefined ? {} : { box_ms: launch.boxMs }),
      op,
      outcome,
    });
  }

  #browserOf(work: BrowserTaskWork): Browser {
    const runId = work.run.runId;
    const memory = this.#pages.get(runId) ?? new PageMemory();
    this.#pages.set(runId, memory);
    return {
      call: async (request, options) => {
        // A task that gave up its window is answered in the same words and nothing is sent, so it never goes on against a window that is not there.
        const gaveUp = this.#gaveUp(runId);
        if (gaveUp !== undefined) {
          return gaveUp;
        }
        // The model never types an account into a sign-in, whatever it types and whatever egress lets through (`signInTyping`): the call is answered as a field only the
        // person fills, which starts or joins the sign-in attempt (`signIn`), so an identifier comes from the Vault or from the account their own words name, and from
        // nowhere else. Only the fixed word of why is logged, never the text.
        const typing = signInTyping(request, this.#typingSeen(runId, memory), this.#attempted.get(runId));
        if (typing !== undefined) {
          logSignin(this.#parts.log, runId, { step: "type_refused", why: typing.why });
          return { outcome: "refused", code: "secret_field" };
        }
        // Their private details go only to a site they chose, whichever browser the command runs in.
        const texts = carriedOut(request);
        if (texts.length > 0) {
          const url = request.args.url;
          await this.#detailsGo(work, memory, texts, opensAddress(request.op) && typeof url === "string" ? hostOf(url) : undefined, options.signal);
        }
        // A command planned on their Chrome's page as the task is taken to the cloud box: a ref of that page names nothing there, and might name
        // another element with the same label, so it is refused, and the task looks at the page it is on now.
        const leavingChrome = this.#toCloud.has(runId);
        const target = await this.#targetOf(work, request, options.signal);
        try {
          const route = (): Promise<BrowserAnswer> => this.#route(work, request, options, target, leavingChrome);
          return request.op === "look" && this.#parts.lookPages?.recording === true ? await this.#lookNoted(work, target, options, route) : await route();
        } finally {
          // A place taken for a page that did not open in your own browser is given back.
          work.run.browser?.releaseCloud();
        }
      },
      seen: () => memory.seen(),
      failedFills: memory.failedFills,
      readings: memory.readings,
      // The run's, not this launch's: the next slice, or a resume once the person answered, builds this object again.
      remembered: memory.remembered,
      opened: (url) => {
        this.#cameFrom(runId, url);
        this.#noteOpened(runId, url);
      },
      observed: (observation, narrowed) => {
        this.#pageBefore.set(runId, memory.seen().latest?.url);
        // the elements it had seen before this answer, whose refs the answer's action line may name: read before the answer renumbers them
        const known = memory.seen().known;
        memory.observed(observation, narrowed);
        if (narrowed) {
          this.#seeNarrowed(runId, observation);
        } else {
          this.#narrowed.delete(runId);
        }
        this.#noteMentioned(runId, observation);
        const host = siteOf(observation.url);
        if (host !== undefined) {
          this.#hosts.set(runId, host);
        }
        if (!isBlank(observation.url) && isHttps(observation.url) && this.#lastPages.get(runId) !== observation.url) {
          this.#lastPages.set(runId, observation.url);
          // (sealed, written only when the address changes: a look at the same page writes nothing)
          this.#parts.keepPage?.(runId, observation.url);
        }
        // A look narrowed with `--find` shows a slice, not the page: it neither starts the watch's clock on a check nor ends it.
        if (!narrowed) {
          this.#looked(work, observation);
        }
        // the call as a step of the task's record, after the page it reached is said (a new site is its own step)
        work.run.browser?.did(observation, known, host);
      },
      held: () => work.run.browser?.held() ?? false,
      handOver: () => work.run.browser?.handOver(),
      // A loop mode that asks for a held press's go-ahead as a yes says so (`pressAsks`); the default hands the press over.
      ...(work.run.browser?.pressAsks === true ? { pressAsks: true as const, pressHeld: (held: boolean) => work.run.browser?.pressHeld?.(held) } : {}),
      ...(work.run.browser?.asksDirect === true ? { asksDirect: true as const } : {}),
      // The one answer to whether the task may not act on a page (the Chrome itself no longer refuses one): another company's sign-in or consent page anywhere, and in their Chrome a
      // site's own sign-in or account host too. A page open only as `consentOpen` says (the sites their words type); the cloud box's browser signs a site's own page in with the Vault.
      personOnly: async (_url, signInMark) => signInMark === true,
      // Read by the commands' browser context, which has not dropped it yet: a sign-in is always decided by the level alone.
      signsInItself: async () => true,
      personOnlyNow: (signal) => this.#liveClosed(work, signal),
      judge: async (press, signal) => (this.#goesUnread(work) ? "asked" : await this.#judge(work, press, signal)),
      // (a question about where to pay for a task the person asked to run in their Chrome, which went on in Sylo's own browser, is the question `chrome_asked` told it to ask)
      askPays: (question, signal) =>
        this.#askedMoved.has(runId) && this.#where(runId) !== "chrome"
          ? Promise.resolve(false)
          : this.#inRun(runId, () => this.#askPays(memory, question, signal)),
      askFills: async (question, signal) => {
        await this.#boxAgain(runId);
        return await this.#inRun(runId, () => this.#askFills(memory, question, signal));
      },
      // Asked on the page the task last saw, as rule 105 checks it before the box's offer. A request for a sign-in, a fill or a checkout is kept
      // with the browser it was made in, so what answers it goes there and to no other.
      signIn: async (refused) => {
        await this.#leaveDeclined(work);
        await this.#boxAgain(runId);
        this.#requestIn.set(runId, this.#where(runId));
        if (this.#parts.flows !== undefined) {
          // The task is handed over and told so by the refusal's own words; the attempt tells it how it ended, as a request did: the run is held until it does (`#signin`
          // waits on the attempt), so the model's reply after the refusal does not end the run before the attempt's result is read. A name the model typed into the sign-in's
          // username field is the attempt's account only when the person's own words name it for the site (`signInAccount`); any other text is dropped, never typed.
          const latest = memory.seen().latest;
          const typing = refused.op === "type" ? signInTyping(refused, this.#typingSeen(runId, memory), this.#attempted.get(runId)) : undefined;
          const typed = refused.args.text;
          const account = typing?.account === true && typeof typed === "string" ? await this.signInAccount(runId, typed.trim(), latest?.url) : undefined;
          // Lab: the attempt this refusal starts joins the run's errand like every other door (`#errandFor`); a refusal that has no site to bind starts nothing and is the task's to read.
          const errand = await this.#errandFor(runId, latest?.url, "typed");
          return (
            (await this.#signin(work, memory, {
              as: account?.as,
              byCode: false,
              ...(errand === undefined ? {} : { errand }),
            })) === "asked"
          );
        }
        return (await this.#parts.signins?.().offer(runId, refused, memory.seen().latest?.url)) === true;
      },
      signin: async (options) => {
        if (await this.#leaveDeclined(work)) {
          throw leftChromePage();
        }
        await this.#boxAgain(runId);
        const made = await this.#signUp(work, memory, options?.as);
        if (made !== undefined) {
          return made;
        }
        // Lab: every door joins the run's errand (`#errandFor`): `--site` or the page the task is on names the site, which is bound from their words alone (`bindSite`), and a call that
        // has no site to bind starts nothing and is told so, to the task alone.
        const errand = await this.#errandFor(runId, memory.seen().latest?.url, options?.site === undefined ? "signin_bare" : "signin_site", options);
        // The account is the one their own words name, never one the task or a page brings: the name is typed into the site's sign-in, so it is checked here. When their
        // words name one account for the work it is the one signed in as, with or without `--as`; a page of a site their words do not name is refused outright.
        const account = await this.signInAccount(runId, options?.as, memory.seen().latest?.url);
        if (account === undefined) {
          throw notTheirAccount();
        }
        this.#requestIn.set(runId, this.#where(runId));
        return await this.#signin(work, memory, {
          as: account.as,
          byCode: options?.byCode === true,
          ...(options?.texted === true ? { texted: true } : {}),
          ...(errand === undefined ? {} : { errand }),
        });
      },
      fill: async (field) => {
        // A field from their Chrome's page names nothing on the cloud box's.
        if (await this.#leaveDeclined(work)) {
          throw leftChromePage();
        }
        await this.#boxAgain(runId);
        this.#requestIn.set(runId, this.#where(runId));
        // A new password's field is asked of the box directly (its offer says `new`, and the pod makes the login): a sign-in attempt would drop the ref and find no sign-in on a sign-up form.
        if (this.#parts.flows === undefined || this.#takesNewPassword(runId, memory, field.ref)) {
          return await this.#fill(work, field, memory);
        }
        const errand = await this.#errandFor(runId, memory.seen().latest?.url, "fill");
        return await this.#signin(work, memory, {
          as: undefined,
          byCode: false,
          ...(field.account === undefined ? {} : { account: field.account }),
          ...(errand === undefined ? {} : { errand }),
        });
      },
      fillLink: async () => {
        if (await this.#leaveDeclined(work)) {
          throw leftChromePage();
        }
        await this.#boxAgain(runId);
        this.#requestIn.set(runId, this.#where(runId));
        if (this.#parts.flows === undefined) {
          return await this.#fillLink(work, memory);
        }
        const errand = await this.#errandFor(runId, memory.seen().latest?.url, "fill_link");
        return await this.#signin(work, memory, { as: undefined, byCode: false, ...(errand === undefined ? {} : { errand }) });
      },
      checkout: async (control, again) => {
        if (await this.#leaveDeclined(work)) {
          throw leftChromePage();
        }
        // Their own words asked for their Chrome: a purchase is never made in Sylo's own browser on the edge's account, the person is asked.
        if (this.#askedMoved.has(runId) && this.#where(runId) !== "chrome") {
          throw askedForChrome();
        }
        await this.#boxAgain(runId);
        this.#requestIn.set(runId, this.#where(runId));
        return await this.#checkout(work, control, again === true);
      },
      payAtControl: () => true,
      paymentsStopped: () => this.#parts.payments?.().stopped() ?? false,
      downloads: () => this.#downloads(work, originAcross(this.#pageBefore.get(runId), memory.seen().latest?.url)),
      upload: (field, files, options) => this.#upload(work, field, files, options?.press === true),
      fallback: (page, options) => this.#fallback(work, page, options),
      handled: (page) => this.#handledOn(runId, page.url),
    };
  }

  /**
   * A command in their Chrome. One that finds it not answering is tried again after a short wait, twice at most, as long as it was not sent. Still
   * none: a task that only needs a browser goes on in the cloud box, and the result says so in one line; one that needs their Chrome (it was asked
   * for, a browser was named, a page of it was read, or the cloud box refused the page) is told in fixed words that it did not answer, and never to
   * ask them to open it (the commands spec, rule 88).
   */
  async #inChrome(
    work: BrowserTaskWork,
    request: BrowserCall,
    routed: BrowserCall,
    options: HostCallOptions,
    again: () => Promise<BrowserAnswer>,
  ): Promise<BrowserAnswer> {
    const runId = work.run.runId;
    // Every try, every wait between tries and the cloud box it may go on in share one deadline: the op's budget and `CALL_DEADLINE_SLACK_MS`.
    const clock = this.#clock(work, routed.op, routed.args);
    const within: HostCallOptions = { ...options, signal: AbortSignal.any([options.signal, clock.signal]) };
    const passed = (): BrowserAnswer => {
      this.#parts.log("box.task", { step: "deadline", where: "chrome", op: routed.op });
      return deadlinePassed("chrome");
    };
    try {
      const result = await this.#triedChrome(work, request, routed, within, clock);
      if (!(result instanceof ChromeUnreachable) && result !== "declined") {
        return result;
      }
      // Its time was spent not being answered: the task is told so, not that its Chrome is not connected or that it went on elsewhere.
      if (clock.signal.aborted && !options.signal.aborted) {
        return passed();
      }
      // Stopped in their Chrome while it was waited on: the command goes the way the next command of a stopped task does, never back to that Chrome.
      if (result === "declined" || this.#declined.has(runId)) {
        // A new call of its own, with its own deadline: this one's clock is no part of it.
        clock.stop();
        return await again();
      }
      if (this.#mayGoOnInCloud(work, request, result)) {
        return await this.#goOnInCloud(work, within, clock);
      }
      if (result.sent || !this.#mayLeaveChrome(runId, request)) {
        // A task asked for in their Chrome is held there, not moved, while it can't answer (rule 140).
        work.run.browser?.chromeMissed("not_connected");
        throw result;
      }
      return await this.#inCloudInstead(work, request, within, clock);
    } catch (error) {
      if (clock.signal.aborted && !options.signal.aborted) {
        return passed();
      }
      throw error;
    } finally {
      clock.stop();
    }
  }

  /**
   * The command in their Chrome, tried again after each of the waits while it does not answer: its answer, or the last of its not answering. A Chrome
   * that has gone from the line since a try failed is one that did not answer, not one that was never there. `declined` when the person stopped the
   * task in their Chrome meanwhile.
   *
   * A Chrome that announced it keeps the answer to each call by its id (`callsKept`) is a session: while its link is away the call waits for it, as a
   * call waits for a person, and is asked again by the same id once it is back, whether it had gone out or not, because the Chrome answers a repeated id
   * from what it kept and acts only once. Only the session's end, a new worker `start`, the ten minutes away or its grant ending, answers "not connected".
   * What was waited out does not count against the tries a Chrome that is there and does not answer has. A call that changes the page waits and is asked again only
   * within its own budget from its first try, then the model is told to look at the page again; one that only reads keeps the whole session.
   */
  async #triedChrome(
    work: BrowserTaskWork,
    request: BrowserCall,
    routed: BrowserCall,
    options: HostCallOptions,
    clock: CallClock,
  ): Promise<BrowserAnswer | ChromeUnreachable | "declined"> {
    // A command that changes the page has its own budget from its first try: the page it was decided on is not the page ten minutes on, so past it the
    // command is not sent, or not sent again, and the model looks. One that only reads keeps the whole session.
    const budget = changesPage(routed) ? boxCallBudgetMs(routed.op, routed.args) : undefined;
    const limit = budget === undefined ? undefined : new AbortController();
    const flight: Flight = { limit: limit?.signal, late: false, waited: false, clock };
    const timer =
      limit === undefined || budget === undefined
        ? undefined
        : setTimeout(() => {
            flight.late = true;
            limit.abort();
          }, budget);
    try {
      return await this.#triedLoop(work, request, routed, options, flight);
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  }

  async #triedLoop(
    work: BrowserTaskWork,
    request: BrowserCall,
    routed: BrowserCall,
    options: HostCallOptions,
    flight: Flight,
  ): Promise<BrowserAnswer | ChromeUnreachable | "declined"> {
    const runId = work.run.runId;
    const waits = this.#retryWaits(runId);
    let failed = chromeUnreachable(this.#parts.chromeName?.(runId));
    // One id for every ask of this command, so a Chrome that kept its answer gives it again and one that is still at it answers once it ends.
    const asked = keyed(options);
    for (let tried = 0; tried <= waits.length; tried += 1) {
      if (tried > 0) {
        this.#parts.log("box.task", { step: "chrome_retry", attempt: tried });
        await (this.#parts.pause ?? pause)(waits[tried - 1] ?? 0, options.signal);
        options.signal.throwIfAborted();
      }
      if (this.#declined.has(runId)) {
        return "declined";
      }
      const away = await this.#beforeTry(runId, options.signal, flight);
      if (away instanceof ChromeUnreachable) {
        return away;
      }
      if (away === "back") {
        // It is back: the call is asked as if for the first time.
        tried = -1;
        continue;
      }
      const result = await this.#attempt(work, request, routed, asked, tried, flight);
      if (!(result instanceof ChromeUnreachable)) {
        return result;
      }
      failed = result;
      // A command the link may have carried is never sent a second time: it may already have done what it was asked. A Chrome that keeps its answers by id
      // is asked again with the same id, which it answers from what it kept.
      if (this.#neverAgain(runId, result)) {
        break;
      }
    }
    return failed;
  }

  /** Whether a command that did not answer is not sent again: the link may have carried it, unless the Chrome keeps its answers by id and gives the same one again. */
  #neverAgain(runId: string, result: ChromeUnreachable): boolean {
    return result.sent && (result.ended || !this.#sessionHolds(runId));
  }

  /** One try at a command in their Chrome: a Chrome that has gone from the line since a try failed did not answer, and is not tried again. */
  async #attempt(
    work: BrowserTaskWork,
    request: BrowserCall,
    routed: BrowserCall,
    options: HostCallOptions,
    tried: number,
    flight: Flight,
  ): Promise<BrowserAnswer | ChromeUnreachable> {
    const runId = work.run.runId;
    return tried > 0 && this.#chromeGone(runId) ? chromeUnreachable(this.#parts.chromeName?.(runId)) : this.#oneTry(work, request, routed, options, flight);
  }

  /**
   * What stands before a try at their Chrome. A session's Chrome that is away: the call waits for it (`back`), or is told it is not connected once the session
   * ended meanwhile. A command that went out to a worker is asked again of that worker alone: another one (the Chrome or the extension restarted) knows nothing
   * of its id and would act a second time, so the session the command was part of is over and it is told so. Nothing (`undefined`) when the try may go.
   */
  async #beforeTry(runId: string, signal: AbortSignal, flight: Flight): Promise<"back" | ChromeUnreachable | undefined> {
    const gone = this.#sessionHolds(runId) && this.#chromeGone(runId);
    // Its own time is spent: a command that went out is not asked again, and one that waited for the Chrome is not sent now.
    if (flight.late && (gone || flight.waited || flight.sentTo !== undefined)) {
      return chromeAwayTooLong(this.#parts.chromeName?.(runId), flight.sentTo !== undefined);
    }
    if (gone) {
      this.#parts.log("box.task", { step: "chrome_away" });
      flight.waited = true;
      // A call that only reads keeps the whole session (see `#triedChrome`): its deadline does not run while the Chrome is away.
      const reading = flight.limit === undefined ? flight.clock : undefined;
      reading?.pause();
      const outcome = await this.#awayWait(runId, signal, flight.limit).finally(() => reading?.resume());
      if (outcome === "late") {
        return chromeAwayTooLong(this.#parts.chromeName?.(runId), flight.sentTo !== undefined);
      }
      return outcome === "over" ? chromeNotConnected(this.#parts.chromeName?.(runId)) : "back";
    }
    const now = this.#workerOf(runId);
    return flight.sentTo !== undefined && now !== undefined && now !== flight.sentTo ? chromeRestarted(this.#parts.chromeName?.(runId)) : undefined;
  }

  /** The waits before each new try at a Chrome that does not answer: none for a Chrome the task was told is not connected, whose state is known. */
  #retryWaits(runId: string): readonly number[] {
    if (this.#lapsed.has(runId)) {
      return [];
    }
    return this.#parts.chromeRetryMs ?? (this.#askedForChrome(runId) ? CHROME_ASKED_RETRY_MS : CHROME_RETRY_MS);
  }

  /** Whether the person's own words asked for their Chrome for this task (it started there, whatever has come of it since). */
  #askedForChrome(runId: string): boolean {
    return this.#askedMoved.has(runId) || (this.#parts.prefersChrome?.(runId) === true && this.#startedByPerson(runId));
  }

  /** The command in their Chrome once: its answer, or that it did not answer. */
  async #oneTry(
    work: BrowserTaskWork,
    request: BrowserCall,
    routed: BrowserCall,
    options: HostCallOptions,
    flight: Flight,
  ): Promise<BrowserAnswer | ChromeUnreachable> {
    const runId = work.run.runId;
    if (this.#lapsed.has(runId) && !this.#chromeServes(runId)) {
      return chromeNotConnected(this.#parts.chromeName?.(runId));
    }
    const away = this.#awayCount;
    // The worker it goes to: one admitted under another start ends the call at once (`#workerChanged`), whether or not an answer is still awaited.
    const worker = this.#workerOf(runId);
    const ride = worker === undefined ? undefined : this.#ride(runId, worker);
    if (worker !== undefined) {
      this.#heldBy.set(runId, worker);
    }
    try {
      const answer = await this.#send(
        work,
        "chrome",
        routed,
        request.op,
        ride === undefined ? options : { ...options, signal: AbortSignal.any([options.signal, ride.signal]) },
        flight.clock,
      );
      // A call that was out when the link went away, and that no answer came for, is not lost: a Chrome that keeps its answers by id gives it when it is asked again.
      if (answer.outcome === "lost" && away !== this.#awayCount && this.#sessionHolds(runId)) {
        flight.sentTo ??= worker;
        return chromeUnreachable(this.#parts.chromeName?.(runId), true);
      }
      return answer;
    } catch (error) {
      return this.#unanswered(error, runId, ride?.signal.aborted === true && !options.signal.aborted, worker, flight);
    } finally {
      ride?.release();
    }
  }

  /** A try that threw: their Chrome did not answer (it restarted under the call, or the link did not carry it), or the call was stopped, which is no answer to read. */
  #unanswered(error: unknown, runId: string, restarted: boolean, worker: string | undefined, flight: Flight): ChromeUnreachable {
    if (restarted) {
      flight.sentTo ??= worker;
      return chromeRestarted(this.#parts.chromeName?.(runId));
    }
    if (!(error instanceof ChromeUnreachable)) {
      throw error;
    }
    if (error.sent) {
      flight.sentTo ??= worker;
    }
    return error;
  }

  /** A call to their Chrome that is out, under the worker it went to; `stop` ends it, and `release` says it is over. */
  #ride(runId: string, start: string): { readonly signal: AbortSignal; release(): void } {
    const stopper = new AbortController();
    const ride = { start, stop: () => stopper.abort() };
    const rides = this.#rides.get(runId) ?? new Set();
    this.#rides.set(runId, rides);
    rides.add(ride);
    return {
      signal: stopper.signal,
      release: () => {
        rides.delete(ride);
        if (rides.size === 0 && this.#rides.get(runId) === rides) {
          this.#rides.delete(runId);
        }
      },
    };
  }

  /** Whether the line serves no Chrome at all now (not one that is another's): a Chrome that was there and has closed, or whose computer sleeps. */
  #chromeGone(runId: string): boolean {
    return !this.#chromeServes(runId) && (this.#parts.route?.chromeGap(runId) ?? "none") === "none";
  }

  /** Whether a command that found their Chrome not answering can go on in the cloud box: it starts the task's browsing, and no page of their Chrome would be left behind. */
  #mayLeaveChrome(runId: string, request: BrowserCall): boolean {
    const named = request.in !== undefined && request.in !== "chrome" && request.in !== "cloud";
    return (
      this.#parts.home !== true &&
      (STARTING_OPS as readonly string[]).includes(request.op) &&
      !named &&
      this.#parts.chromeOn?.(runId) === undefined &&
      this.#parts.prefersChrome?.(runId) !== true &&
      !this.#movedByRefusal.has(runId) &&
      this.#pages.get(runId)?.seen().latest === undefined
    );
  }

  /**
   * Lab (rule 268): their Chrome stayed away past the wait, so the task goes on in your own browser at the last address it read. Only once, and never a task standing on a
   * page that takes a card or waiting on its pay or sign-in card: that one waits for the Chrome, as before.
   */
  #mayGoOnInCloud(work: BrowserTaskWork, request: BrowserCall, result: ChromeUnreachable): boolean {
    const runId = work.run.runId;
    const named = request.in !== undefined && request.in !== "chrome" && request.in !== "cloud";
    const form = this.#cardFormOn(runId);
    return (
      this.#parts.home !== true &&
      !named &&
      this.#lastAddress(runId) !== undefined &&
      result instanceof ChromeUnreachable &&
      mayGoOnInCloud({
        onPayPage: form.card || form.maybe,
        waitingOnCard: this.#parts.payments?.().asking(runId) === true || this.#parts.flows?.().working(runId) === true,
        moved: this.#movedOffline.has(runId) || this.#movedByRefusal.has(runId),
      })
    );
  }

  /** The address the task last read in its Chrome, when it is a page of the web: where a move to your own browser goes on, and never a verification page's own. */
  #lastAddress(runId: string): string | undefined {
    const url = this.#pages.get(runId)?.seen().latest?.url;
    return url !== undefined && /^https?:\/\//iu.test(url) ? addressToGoOn(url) : undefined;
  }

  /**
   * The task goes on in your own browser at its last address: that page is opened and nothing else is sent, so no press or submit is ever made twice. The command that found the
   * Chrome away was not made here; its answer says so, and the task looks at the page before it acts.
   */
  async #goOnInCloud(work: BrowserTaskWork, options: HostCallOptions, clock?: CallClock): Promise<BrowserAnswer> {
    const runId = work.run.runId;
    const address = this.#lastAddress(runId) as string;
    const subject = chromeSubject(this.#parts.chromeName?.(runId));
    await work.run.browser?.cloudPlace(options.signal);
    mustBeRunning(await this.#cloudReady(runId, options.signal));
    options.signal.throwIfAborted();
    const answer = await this.#send(work, "cloud", { op: "open", args: { url: address } }, "open", options, clock);
    if (answer.outcome !== "done") {
      return answer;
    }
    this.#choosing.delete(runId);
    this.#goTo(runId, "cloud", work);
    this.#movedOffline.add(runId);
    const leaving = this.#chromeOf(runId)
      .leave(runId, true)
      .catch(() => undefined);
    const late = AbortSignal.timeout(LEAVE_WAIT_MS);
    await Promise.race([leaving, new Promise<void>((resolve) => late.addEventListener("abort", () => resolve(), { once: true }))]);
    this.#parts.route?.forget(runId);
    this.#parts.log("box.task", { step: "chrome_unreachable", outcome: "cloud_offline" });
    const line = `${subject} went away, so this goes on in your own browser at the page it was on. The command you just sent may or may not have run there: look at the page, sign in again with sylo browser signin if it asks, and never repeat a submit you already made. Say so in one short line in your final reply.`;
    return { ...answer, text: withNote(answer.text, line) };
  }

  /**
   * The command, made in the cloud box now, with a sentence at the end of its action line that says their Chrome did not answer (the action line stays
   * one line, so the answer still reads as a page). The task's tab is the cloud box's once the command opened a page there, and only then: an answer
   * that is not a page leaves the task where it was, and the model is told nothing of a move that did not happen.
   */
  async #inCloudInstead(work: BrowserTaskWork, request: BrowserCall, options: HostCallOptions, clock?: CallClock): Promise<BrowserAnswer> {
    const runId = work.run.runId;
    const subject = chromeSubject(this.#parts.chromeName?.(runId));
    // A place of your own browser first, or Queued for one (rule 82); given back by the call if the page does not open there.
    await work.run.browser?.cloudPlace(options.signal);
    // The box is held for a task that began in their Chrome as for one that begins in the cloud, before the task's tab is said to be there.
    mustBeRunning(await this.#cloudReady(runId, options.signal));
    options.signal.throwIfAborted();
    const { in: _in, ...rest } = request;
    const answer = await this.#send(work, "cloud", rest, request.op, options, clock);
    if (answer.outcome !== "done") {
      return answer;
    }
    this.#choosing.delete(runId);
    this.#goTo(runId, "cloud", work);
    // A task that goes on off their Chrome takes its window there with it, the first window too when no other task holds one (it has no box to park): the open may have
    // made it though its answer never came. Its claim goes now, and the Chrome is told the windows it should have, now while linked or at its next admission.
    const leaving = this.#chromeOf(runId)
      .leave(runId, true)
      .catch(() => undefined);
    const late = AbortSignal.timeout(LEAVE_WAIT_MS);
    await Promise.race([leaving, new Promise<void>((resolve) => late.addEventListener("abort", () => resolve(), { once: true }))]);
    this.#parts.route?.forget(runId);
    this.#parts.log("box.task", { step: "chrome_unreachable", outcome: "cloud" });
    const line = `${subject} didn't answer, so this is Sylo's own browser. Open your final reply to them with a line saying so, such as: ${subject} didn't answer, so I used Sylo's own browser.`;
    return { ...answer, text: withNote(answer.text, line) };
  }

  /**
   * The end-to-end deadline of a task's browser call: its op's budget and `CALL_DEADLINE_SLACK_MS`, past which `signal` fires. A person who took control of this
   * task's browser (`held`) is waited for: the clock starts over under them instead of firing.
   */
  #clock(work: BrowserTaskWork, op: string, args: BrowserCall["args"]): CallClock {
    const late = new AbortController();
    const allowed = (boxCallBudgetMs(op, args) ?? OWN_CALL_MS) + CALL_DEADLINE_SLACK_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = (): void => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
    };
    const arm = (): void => {
      timer = setTimeout(() => {
        if (work.run.browser?.held() ?? false) {
          arm();
        } else {
          late.abort(new Error("deadline"));
        }
      }, allowed);
    };
    arm();
    return {
      signal: late.signal,
      stop,
      pause: stop,
      resume: () => {
        stop();
        if (!late.signal.aborted) {
          arm();
        }
      },
    };
  }

  /**
   * A call made in `where` once it is placed in the task's window, with the person's hold waited out, and what follows an answer: the task's time, the submit an emailed
   * code comes after, the tab it moved to. All of it, the wait in the window line, every try, the window check and the reopening, has one deadline: the op's budget and
   * `CALL_DEADLINE_SLACK_MS`, past which the task is answered `deadline` in fixed words (`box.task step=deadline`) and nothing it waited in is held. A person who took
   * control of this task's browser (`held`) is waited for, and the deadline does not run out under them.
   */
  async #send(work: BrowserTaskWork, where: Where, request: BrowserCall, op: string, asked: HostCallOptions, shared?: CallClock): Promise<BrowserAnswer> {
    const runId = work.run.runId;
    if ((NAVIGATING_OPS as readonly string[]).includes(op)) {
      // (a task that moves a tab itself starts over: no flow carries across it)
      this.#bound.delete(runId);
      this.#moved.add(runId);
    }
    const stoppable = this.#stoppable(runId, where, asked);
    // A command asked of their Chrome more than once has one clock for all its tries (`#inChrome`); any other call starts its own.
    const deadline = shared ?? this.#clock(work, op, request.args);
    const options: HostCallOptions = { ...stoppable, signal: AbortSignal.any([stoppable.signal, deadline.signal]) };
    let started = this.#parts.now();
    // The box's time a task spends is its calls', never its wait for the person to hand the browser back.
    let spent = 0;
    try {
      const minor = where === "cloud" ? this.#parts.bridge.minor : this.#parts.route?.chromeMinor();
      const refused = this.#unsent(request, minor);
      if (refused !== undefined) {
        return refused;
      }
      const placed = await this.#placed(runId, where, request, options.signal);
      started = this.#parts.now();
      let answer = await this.#parts.bridge.browser(this.#under(work.hosts, where)).call(placed, options);
      spent += this.#parts.now() - started;
      // The person holds the browser in another task's window: this task waits for it to be handed back and goes on, and is not told no.
      const clock = { started, spent };
      answer = await this.#waitForPerson(work, where, placed, options, answer, clock);
      ({ started, spent } = clock);
      this.#submitted(runId, placed, answer, started);
      answer = await this.#checkWindow(work, placed, answer, options, where, runId);
      // The window check and the reopening end quietly when they are cut: the deadline is the answer then, not what the call found before.
      deadline.signal.throwIfAborted();
      if (answer.outcome === "done") {
        work.run.browser?.acted();
        // A command that opened a page or a tab in the other browser, or switched to a tab there, makes that browser the one the task works in.
        if (where !== this.#where(runId) && (CHANGES_TAB as readonly string[]).includes(op)) {
          this.#goTo(runId, where, work);
        }
      }
      if (op !== "tabs_list") {
        this.#tabNames.delete(runId);
      }
      return answer;
    } catch (error) {
      if (deadline.signal.aborted && !stoppable.signal.aborted) {
        this.#parts.log("box.task", { step: "deadline", where, op });
        return deadlinePassed(where);
      }
      throw error;
    } finally {
      if (shared === undefined) {
        deadline.stop();
      }
      work.run.browser?.worked(spent);
      this.#saveNow();
    }
  }

  /** A whole page the task looked at: the run hears of it and how it stands, and the places the task came from and saw something at are kept. */
  #looked(work: BrowserTaskWork, observation: Observation): void {
    const runId = work.run.runId;
    if (this.#handedPending.delete(runId)) {
      this.#handled.set(runId, addressKey(observation.url));
    }
    // A page an earlier task left in the first window is not this task's to stand on: it is heard of, and nothing more, until the task moves its tab itself.
    if (this.#leftOver(runId, observation.url)) {
      work.run.browser?.looked(observation.url, undefined);
      return;
    }
    const standing = standingOf(observation, this.#seen(runId));
    // A check the person handled is not one that stands against the task: the run is not told it is stuck on it. Any look elsewhere ends that.
    const handled = this.#handledOn(runId, observation.url);
    work.run.browser?.looked(observation.url, standing === "check" && handled ? undefined : standing);
    work.run.browser?.site(siteOf(observation.url));
    if (standing === "check") {
      this.#tries.set(runId, this.#tries.get(runId) ?? 0);
    } else {
      this.#tries.delete(runId);
    }
    // A page that refuses the task is no place it came from: a command goes on at the page it was on, never at the refusal.
    if (standing !== undefined) {
      return;
    }
    if (this.#where(runId) === "cloud") {
      this.#cameFrom(runId, observation.url);
    }
    if (observation.nodes.length > 0) {
      this.#shown.set(runId, observation.url);
    }
  }

  /**
   * The downloads of a task's window (the commands spec, rule 130), once none is still coming or 10 seconds have gone: each done one's bytes
   * taken in parts, dropped from the box and read for its words; a refused or failed one dropped. Bytes are taken for at most
   * `DOWNLOAD_LOOK_BYTES` of downloads a look; the rest stay in the box, unmentioned, for a later one. A box of an earlier minor keeps none.
   */
  async #downloads(work: BrowserTaskWork, origin: string | undefined): Promise<readonly BrowserDownload[]> {
    const runId = work.run.runId;
    // The downloads a box keeps are the cloud box's: their Chrome keeps none for a task.
    if (this.#where(runId) !== "cloud") {
      return [];
    }
    const window = (this.#parts.bridge.minor ?? 0) < DOWNLOAD_MINOR ? "none" : await this.#windows.cloud.of(runId);
    if (typeof window === "string") {
      return [];
    }
    const own = this.#ownWork("downloads", runId);
    try {
      // Only a download the task hasn't been told still comes is waited for, so a slow one holds up one call, not each.
      const told = this.#toldComing.get(runId);
      const waits = (listed: readonly DownloadRecord[]): boolean => listed.some((record) => record.state === "coming" && told?.has(record.download) !== true);
      const until = this.#parts.now() + DOWNLOAD_WAIT_MS;
      let records = await this.#downloadsOf(own, window);
      while (waits(records) && this.#parts.now() < until) {
        await new Promise((resolve) => setTimeout(resolve, DOWNLOAD_LOOK_MS));
        records = await this.#downloadsOf(own, window);
      }
      const taken: BrowserDownload[] = [];
      let room = DOWNLOAD_LOOK_BYTES;
      for (const record of records) {
        // A size past a file's cap is failed without a byte held, so it never waits for room.
        const held = record.state === "done" && record.size <= MAX_FILE_BYTES ? record.size : 0;
        if (held > room) {
          continue;
        }
        room -= held;
        const download = await this.#downloadTaken(own, runId, record, origin);
        if (download !== undefined) {
          taken.push(download);
        }
      }
      return taken;
    } finally {
      this.#parts.bridge.ended(own.id);
    }
  }

  async #downloadsOf(work: Work, window: { readonly window?: string }): Promise<readonly DownloadRecord[]> {
    const answer = await this.#own(work, "downloads", { ...window });
    const records = (answer.outcome === "done" ? readBoxDownloads(answer.text) : undefined) ?? [];
    if (records.length > 0) {
      // The page chose their bytes and they are on the box's disk, whether or not the task keeps them.
      this.#parts.downloaded?.();
    }
    return records;
  }

  /** One download as the task reads it: its words, one still coming (said once), or why nothing of it is kept. Content-free logs. */
  async #downloadTaken(work: Work, runId: string, record: DownloadRecord, origin: string | undefined): Promise<BrowserDownload | undefined> {
    const file = record.file;
    if (record.state === "coming") {
      const told = this.#toldComing.get(runId) ?? new Set<string>();
      this.#toldComing.set(runId, told);
      if (told.has(record.download)) {
        return undefined;
      }
      told.add(record.download);
      return { kind: "coming", file };
    }
    const bytes = record.state === "done" ? await this.#downloadBytes(work, record) : undefined;
    await this.#own(work, "download_end", { download: record.download });
    this.#toldComing.get(runId)?.delete(record.download);
    if (record.state === "refused") {
      this.#parts.log("box.download", { step: "refused", why: record.why, bytes: record.size });
      return { kind: "refused", file, why: record.why };
    }
    if (record.state !== "done" || bytes === undefined) {
      this.#parts.log("box.download", { step: "failed", bytes: record.size });
      return { kind: "refused", file, why: "failed" };
    }
    const read = await extractText(bytes, file, record.type === "text" ? "text/plain" : "");
    this.#parts.log("box.download", { step: "read", type: record.type, bytes: bytes.length, outcome: read.ok ? "words" : read.code });
    // The file is kept whether or not words came of it: a scan is still the person's (the commands spec, rule 130).
    return {
      kind: "file",
      file,
      bytes,
      media: downloadMedia(record.type, file),
      ...(origin === undefined ? {} : { origin }),
      ...(read.ok ? { words: { text: read.text, cut: read.truncated } } : {}),
    };
  }

  /** A done download's bytes, part by part (browser-box spec, rule 140); undefined when a part couldn't be taken. */
  async #downloadBytes(work: Work, record: Extract<DownloadRecord, { readonly state: "done" }>): Promise<Uint8Array | undefined> {
    // The size is the box's word: nothing past a file's cap is allocated for it.
    if (record.size > MAX_FILE_BYTES) {
      return undefined;
    }
    const bytes = new Uint8Array(record.size);
    let filled = 0;
    for (let part = 1; part <= Math.ceil(record.size / DOWNLOAD_PART_BYTES); part++) {
      const answer = await this.#own(work, "download_part", { download: record.download, part });
      const piece = answer.outcome === "done" ? decodeBase64url(answer.text) : undefined;
      if (piece === undefined || (part - 1) * DOWNLOAD_PART_BYTES + piece.length > bytes.length) {
        return undefined;
      }
      bytes.set(piece, (part - 1) * DOWNLOAD_PART_BYTES);
      filled += piece.length;
    }
    // Parts that leave the end of the file unwritten would hand on zeros as its bytes.
    return filled === record.size ? bytes : undefined;
  }

  /**
   * `sylo browser upload` (the commands spec, rule 131): each file in parts to the box (browser-box spec, rule 142), several marked `several` so the field gets
   * them all with the last, in the task's window and counted as its calls are; the last part's answer, or the first that wasn't done.
   */
  async #upload(work: BrowserTaskWork, field: FillField, files: readonly UploadFileRead[], press: boolean): Promise<BrowserAnswer> {
    const runId = work.run.runId;
    // Stopped in their Chrome: the task goes on in the cloud box, where a field from Chrome's page names nothing.
    if (await this.#leaveDeclined(work)) {
      throw leftChromePage();
    }
    const where = this.#where(runId);
    if (where === "chrome" && !this.#chromeServes(runId)) {
      throw this.#chromeNotServing(runId);
    }
    if (where === "cloud") {
      mustBeRunning(await this.#cloudReady(runId));
    }
    const minor = (where === "cloud" ? this.#parts.bridge.minor : this.#parts.route?.chromeMinor()) ?? 0;
    const unsent = uploadUnsent(minor, files.length);
    if (unsent !== undefined) {
      return unsent;
    }
    const window = await this.#windowsOf(where, runId).of(runId);
    if (where === "chrome" && this.#declined.has(runId)) {
      throw this.#chromeNotServing(runId);
    }
    if (typeof window === "string") {
      throw unreachable();
    }
    const node = press ? { ...field, ...window, press } : { ...field, ...window };
    const started = this.#parts.now();
    const sent = { parts: 0, bytes: 0 };
    try {
      let answer: BrowserAnswer = { outcome: "lost" };
      for (const [at, read] of files.entries()) {
        answer = await this.#uploadFile(work, where, node, await read(), severalOf(at, files.length), sent);
        if (answer.outcome !== "done") {
          break;
        }
      }
      this.#parts.log("box.upload", { outcome: answer.outcome, parts: sent.parts, bytes: sent.bytes, files: files.length });
      return olderUpload(answer, minor);
    } finally {
      work.run.browser?.worked(this.#parts.now() - started);
    }
  }

  // One file of an upload in its parts, each counted in `sent`; the last part's answer, or the first that wasn't done.
  async #uploadFile(
    work: BrowserTaskWork,
    where: Where,
    at: Readonly<Record<string, unknown>>,
    file: UploadFile,
    several: Readonly<Record<string, string>>,
    sent: { parts: number; bytes: number },
  ): Promise<BrowserAnswer> {
    const size = file.bytes.length;
    const parts = Math.ceil(size / UPLOAD_PART_BYTES);
    let answer: BrowserAnswer = { outcome: "lost" };
    for (let part = 1; part <= parts; part++) {
      const data = encodeBase64url(file.bytes.subarray((part - 1) * UPLOAD_PART_BYTES, part * UPLOAD_PART_BYTES));
      const args = { ...at, file: file.name, part, parts, size, data, ...several };
      const options = this.#stoppable(work.run.runId, where, { signal: AbortSignal.timeout(OWN_CALL_MS) });
      answer = await this.#parts.bridge.browser(this.#under(work.hosts, where)).call({ op: "upload", args }, options);
      sent.parts += 1;
      if (answer.outcome !== "done") {
        return answer;
      }
    }
    sent.bytes += size;
    return answer;
  }

  /** The answer a call gets without being sent: `extract` where the mode or the browser has none, and what an older browser does not know (`olderBrowserRefusal`). */
  #unsent(request: BrowserCall, minor: number | undefined): BrowserAnswer | undefined {
    return extractRefusal(request.op, minor) ?? olderBrowserRefusal(request, minor);
  }

  /**
   * A task's call as the browser takes it: naming the task's window in that browser when it has one of its own (rule 121). Two tasks may be on one
   * site at once: they share the person's logins and carts as the person's own tabs do, and a payment's press reads the checkout again (rule 110).
   */
  async #placed(runId: string, where: Where, request: BrowserCall, signal?: AbortSignal): Promise<BrowserCall> {
    // Their Chrome that can't be had says so in its own words; the cloud box's being down is the browser's.
    const down = (): CommandError => (where === "chrome" ? chromeUnreachable(this.#parts.chromeName?.(runId)) : unreachable());
    // Stopped in their Chrome with Cancel on its bar: nothing more goes there, whatever was waiting to.
    if (where === "chrome" && this.#declined.has(runId)) {
      throw chromeRefusal("declined", this.#parts.pairedBrowsers?.() ?? []);
    }
    if (where === "chrome" && !this.#chromeServes(runId)) {
      throw this.#chromeNotServing(runId);
    }
    const window = await this.#windowsOf(where, runId).of(runId, undefined, signal);
    // Stopped in their Chrome while its window was being had: the call goes no further there, in the words for that.
    if (where === "chrome" && this.#declined.has(runId)) {
      throw this.#chromeNotServing(runId);
    }
    if (typeof window === "string") {
      throw down();
    }
    // A task never names a window itself: whatever its call carries as `window` is dropped, and the task's own is put in its place.
    const { window: _named, ...args } = request.args;
    const named = window.window === undefined || !(TAKES_WINDOW as readonly string[]).includes(request.op) ? args : { ...args, window: window.window };
    const minor = where === "cloud" ? this.#parts.bridge.minor : this.#parts.route?.chromeMinor();
    const observing = observingArgs(request.op, named, minor);
    return { op: request.op, args: typingArgs(request.op, observing, minor) };
  }

  /**
   * The answer to a call of a task that gave up its window (twice lost within `WINDOW_LOSS_MS`): fixed words, never sent to the browser. The task is stopped when it still
   * calls after being told, so a model that goes on does not loop. Undefined for any other task.
   */
  #gaveUp(runId: string): BrowserAnswer | undefined {
    const calls = this.#windowGaveUp.get(runId);
    if (calls === undefined) {
      return undefined;
    }
    this.#windowGaveUp.set(runId, calls + 1);
    if (calls >= GAVE_UP_CALLS) {
      this.#parts.stopRun?.(runId, "window_lost");
    }
    return { outcome: "done", text: WINDOW_GAVE_UP };
  }

  /**
   * A call that came back `not_found` may mean the window it names is gone. A listing of the same window settles it: `not_found` too. In their Chrome the window is then
   * the task's lost one (`box.window_lost`): the claim goes, and the answer the task reads is the page it was on, open again in a window of its own, with one plain line
   * saying so. Lost again within `WINDOW_LOSS_MS`, the task is told it can't go on, and ends. In the cloud box a window is lost this way only when the box says it went with
   * its Chrome (`chrome_restarted`), which is opened again the same way, each time; else only the first window can be lost, and is given to no task again (rule 121, never re-homed).
   */
  async #checkWindow(
    work: BrowserTaskWork,
    call: BrowserCall,
    answer: BrowserAnswer,
    options: { readonly signal: AbortSignal },
    where: Where,
    runId: string,
  ): Promise<BrowserAnswer> {
    if (where === "cloud") {
      if (answer.outcome === "refused" && answer.code === "not_found" && answer.detail === CHROME_RESTARTED) {
        return await this.#chromeRestarted(call, answer, options, runId);
      }
      await this.#checkFirstWindow(work, call, answer, options, where, runId);
      return answer;
    }
    if (answer.outcome !== "refused" || answer.code !== "not_found" || !(TAKES_WINDOW as readonly string[]).includes(call.op)) {
      return answer;
    }
    const named = typeof call.args.window === "string" ? call.args.window : undefined;
    try {
      const probe = await this.#parts.bridge
        .browser(this.#under(work.hosts, where))
        .call({ op: "tabs_list", args: named === undefined ? {} : { window: named } }, options);
      if (probe.outcome !== "refused" || probe.code !== "not_found") {
        return answer;
      }
      // One loss is settled once: a task that no longer holds that window was already given another.
      if (!(await this.#windowsOf(where, runId).lost(runId, named, options.signal))) {
        return answer;
      }
    } catch {
      // A probe that couldn't be made settles nothing.
      return answer;
    }
    const now = this.#parts.now();
    const losses = [...(this.#windowLosses.get(runId) ?? []).filter((at) => now - at < WINDOW_LOSS_MS), now];
    this.#windowLosses.set(runId, losses);
    this.#parts.log("box.window_lost", { where, cause: "outside", losses: losses.length });
    if (losses.length > 1) {
      this.#windowGaveUp.set(runId, 0);
      return { outcome: "done", text: WINDOW_GAVE_UP };
    }
    return (await this.#reopenWindow(runId, where, call, options.signal)) ?? answer;
  }

  /**
   * The box says the task's window went with a Chrome that went away by itself (browser-box change `chrome-went-away`): no listing is needed to settle it. The claim
   * goes, and so does the first window for every task (it went with that Chrome), and the task's page opens again in a window of its own, as in their Chrome when
   * something outside closed it, with the line that says why. Each task's own call settles its own window, however many Chrome took with it.
   */
  async #chromeRestarted(call: BrowserCall, answer: BrowserAnswer, options: { readonly signal: AbortSignal }, runId: string): Promise<BrowserAnswer> {
    const named = typeof call.args.window === "string" ? call.args.window : undefined;
    if (!(await this.#windowsOf("cloud", runId).lost(runId, named, options.signal, { firstToo: true }))) {
      return answer;
    }
    const reopened = await this.#reopenWindow(runId, "cloud", call, options.signal);
    this.#parts.log("box.window_lost", { where: "cloud", cause: "chrome", reopened: reopened === undefined ? "failed" : "done" });
    return reopened ?? answer;
  }

  /** A window of its own for a task whose window was lost, at the page it was on (or the address the lost call was to open): the page's answer with the line that says so; undefined when none opened. */
  async #reopenWindow(runId: string, where: Where, call: BrowserCall, signal?: AbortSignal): Promise<BrowserAnswer | undefined> {
    const memory = this.#pages.get(runId) ?? new PageMemory();
    this.#pages.set(runId, memory);
    const asked = (call.op === "open" || call.op === "tabs_new") && typeof call.args.url === "string" ? call.args.url : undefined;
    const last = memory.seen().latest?.url;
    return await this.#openAgain(runId, where, asked ?? (last === undefined || isBlank(last) ? undefined : last), signal);
  }

  /** A window of its own for the task, given by the windows (it has none now), with `url` opened in it by the browser's own open: the page's answer with the line that says so. */
  async #openAgain(runId: string, where: Where, url: string | undefined, signal?: AbortSignal): Promise<BrowserAnswer | undefined> {
    const memory = this.#pages.get(runId) ?? new PageMemory();
    this.#pages.set(runId, memory);
    const window = await this.#windowsOf(where, runId).of(runId, undefined, signal);
    if (typeof window === "string") {
      return undefined;
    }
    const own = this.#ownWork("reopen", runId, where);
    try {
      const page = await this.#showPage(own, url, window, signal);
      const read = page?.outcome === "done" ? readObservation(page.text) : undefined;
      if (page?.outcome !== "done" || read?.ok !== true) {
        return undefined;
      }
      // What the task listed before is of a window that is not there: no ref of it names anything now.
      memory.reset();
      this.#seeFull(runId, memory, read.observation);
      // (the views of the run follow it to the window it has now: the one place a run's window changes)
      void this.#parts
        .views?.()
        ?.windowChanged(runId)
        .catch(() => undefined);
      return { outcome: "done", text: withNote(page.text, windowReopened(siteOf(read.observation.url), where)) };
    } catch {
      return undefined;
    } finally {
      this.#parts.bridge.ended(own.id);
    }
  }

  /** Which of a run's records have an address of their own (for the log: never the address). */
  #addressRecords(runId: string): string {
    const have: [string, boolean][] = [
      ["latest", this.#pages.get(runId)?.seen().latest !== undefined],
      ["last", this.#lastPages.has(runId)],
      ["start", this.#startPages.has(runId)],
      ["brief", this.#briefedPage(runId) !== undefined],
    ];
    return have
      .filter(([, yes]) => yes)
      .map(([name]) => name)
      .join(",");
  }

  /**
   * The person asked to watch a task in their Chrome whose window has no tab any more (`gone` is the window the view was for, none for the first): the task's page is
   * opened again in a window of its own, and the task works in it from now on, so its view, a take-over and its next command all use it. The address is the one this edge
   * recorded for the run (the page it last saw, else the one its browser was opened at) and only an `https` one; nothing the phone sent is read. The window it has now;
   * undefined when none could be made or the run has no address of its own to open (the task is then left as it was, and its next command settles it as ever).
   */
  async reopenWindow(runId: string, gone: string | undefined): Promise<{ readonly window?: string } | undefined> {
    const where = this.#where(runId);
    if (where !== "chrome" || !this.#chromeServes(runId) || this.#windowGaveUp.has(runId)) {
      return undefined;
    }
    const windows = this.#chromeOf(runId);
    // Opened again a moment ago (by this object or one before a restart): the window it was given then is its window, and no second one is made.
    if (this.#reopenedLately(runId)) {
      const held = windows.peek(runId);
      this.#parts.log("box.window_lost", { where, cause: "view", reopened: held === undefined ? "again" : "held" });
      return held !== undefined && held.window !== gone ? held : undefined;
    }
    const url = await this.#reopenUrl(runId);
    if (url === undefined) {
      this.#parts.log("box.window_lost", {
        where,
        cause: "view",
        reopened: "no_page",
        // (which of the run's records had no address of its own, never the address)
        have: this.#addressRecords(runId),
      });
      return undefined;
    }
    // A task that no longer holds that window was already given another by a call of its own: that one is its window.
    if (!(await windows.lost(runId, gone))) {
      const held = windows.peek(runId);
      if (held !== undefined && held.window !== gone) {
        return held;
      }
    }
    this.#noteReopened(runId);
    const opened = await this.#openAgain(runId, where, url);
    const window = opened === undefined ? undefined : windows.peek(runId);
    this.#parts.log("box.window_lost", { where, cause: "view", reopened: window === undefined ? "failed" : "done" });
    return window;
  }

  /** The page the run's brief ends by asking the task to start on (`Start on this page: <address>`), when it does. */
  #briefedPage(runId: string): string | undefined {
    const brief = this.#parts.briefOf?.(runId)?.trimEnd();
    const at = brief?.search(START_PAGE_TAIL) ?? -1;
    return brief === undefined || at < 0 ? undefined : brief.slice(at).trim().split(/\s+/).at(-1);
  }

  /** The address a window opened again shows: the page the run last saw, else the one its browser was opened at, else the one its brief asks it to start on (kept across a restart); only `https`, never a blank page, and never from outside the run's own record. */
  async #reopenUrl(runId: string): Promise<string | undefined> {
    const usable = (url: string | undefined): url is string => url !== undefined && !isBlank(url) && isHttps(url);
    const known = [this.#pages.get(runId)?.seen().latest?.url, this.#lastPages.get(runId)].find(usable);
    if (known !== undefined) {
      return known;
    }
    // (after a restart: the page the task last showed, kept sealed, before the page it started on, which a form site makes afresh at each open)
    const kept = await this.#parts.keptPage?.(runId).catch(() => undefined);
    return [kept, this.#startPages.get(runId), this.#briefedPage(runId)].find(usable);
  }

  /** Whether the run's page was opened again within `REOPEN_AGAIN_MS`, by this object or one before a restart (kept in storage: a time, nothing of the page). */
  #reopenedLately(runId: string): boolean {
    const at = this.#reopenedAt()[runId];
    return at !== undefined && this.#parts.now() - at < REOPEN_AGAIN_MS;
  }

  #noteReopened(runId: string): void {
    const now = this.#parts.now();
    const fresh = Object.entries(this.#reopenedAt()).filter(([id, at]) => id !== runId && now - at < REOPEN_AGAIN_MS);
    this.#parts.kept.put(REOPENED_KEY, Object.fromEntries([...fresh.slice(-(MAX_REOPENED_KEPT - 1)), [runId, now]]));
  }

  #reopenedAt(): { readonly [runId: string]: number } {
    const kept = this.#parts.kept.get(REOPENED_KEY);
    return typeof kept === "object" && kept !== null ? (kept as { readonly [runId: string]: number }) : {};
  }

  /**
   * A call without a window that came back `not_found` may mean the box's first window is gone (a page closed it). A listing of the same
   * window settles it: `not_found` too, and the first window is given to no task again (rule 121, never re-homed).
   */
  async #checkFirstWindow(
    work: BrowserTaskWork,
    call: BrowserCall,
    answer: BrowserAnswer,
    options: { readonly signal: AbortSignal },
    where: Where,
    runId: string,
  ): Promise<void> {
    const windowless = call.args.window === undefined && (TAKES_WINDOW as readonly string[]).includes(call.op);
    if (!windowless || answer.outcome !== "refused" || answer.code !== "not_found") {
      return;
    }
    try {
      const probe = await this.#parts.bridge.browser(this.#under(work.hosts, where)).call({ op: "tabs_list", args: {} }, options);
      if (probe.outcome === "refused" && probe.code === "not_found") {
        await this.#windowsOf(where, runId).firstWindowGone();
      }
    } catch {
      // A probe that couldn't be made settles nothing.
    }
  }

  /** The second step of an approved payment with the site's own card (the commands spec, rule 110), for any context that carries one out. */
  checkouts(): Checkouts {
    return { press: (approved, signal) => this.#press(approved, signal) };
  }

  /**
   * `sylo browser pay` (the commands spec, rule 107): the box's own read of the checkout at `control`. A certain total at a page that pays
   * with what the site keeps, on a site your Sylo pays at, is kept for the press its approval may bring; one wanting a card typed is the card
   * store's, which opens a payment request the task waits on; anything else is the person's.
   */
  async #checkout(work: BrowserTaskWork, control: FillField, again: boolean): Promise<CheckoutAsked> {
    const runId = work.run.runId;
    const where = this.#requestIn.get(runId) ?? this.#where(runId);
    const answer = await this.ownCall("checkout", "checkout_read", { run: runId, ...control }, runId, where);
    if (answer.outcome !== "done") {
      this.#parts.log("box.checkout", { step: "read", outcome: answer.outcome, code: answer.outcome === "lost" ? undefined : answer.code });
      const kind = notRead(answer);
      return kind === "browser_cant" ? this.#cantPay() : { kind };
    }
    // A total a charge phrase states (for the site's own card) and, as a read, only one that stands with no charge label disagreeing (browser-box spec, rule 115).
    const read = atControlRead(readBoxCheckout(answer.text));
    const merchant = read === undefined ? undefined : registrableDomain(new URL(read.top).hostname);
    if (read?.kind !== "certain" || merchant === undefined) {
      this.#parts.log("box.checkout", { step: "read", outcome: read?.kind ?? "unreadable" });
      // A page that says nothing certain of a total, at a shop the person paid at (or may have) in the last day, is not handed to the person to pay a purchase
      // that is already paid (that hand-over left a task on "Take control" with the money gone and the word "Done" said): the task is told how it stands.
      const held = this.#parts.payments?.().repeatAt(runId, merchant);
      return held === undefined ? { kind: "uncertain" } : { kind: "repeat", held };
    }
    this.#parts.log("box.checkout", { step: "read", outcome: "certain", card: read.card.kind });
    if (read.card.kind === "field") {
      return this.#cardStore(work, control, read, again);
    }
    return this.#siteCard(runId, where, control, merchant, read, again);
  }

  /** The site's own card at a certain checkout: held as a repeat, refused where the person's device can't show a second payment, or kept for the press an approval brings. */
  async #siteCard(
    runId: string,
    where: Where,
    control: FillField,
    merchant: string,
    read: Extract<BoxCheckout, { kind: "certain" }>,
    again: boolean,
  ): Promise<CheckoutAsked> {
    // The purchase is held, whatever it would be paid with: a shop's own card is the same order as a card typed (a total at a shop the person paid, or may have, in the last day,
    // is told how it stands and no card opens, unless the task attests that the person asked for another).
    const held = this.#parts.payments?.().repeatAt(runId, merchant, { amount: read.amount, currency: read.currency }, again);
    if (held !== undefined) {
      return { kind: "repeat", held };
    }
    // A purchase the person asked for another of (or a routine's next day) says so on its card, from what the server knows.
    const repeat = this.#parts.payments?.().repeatOf(runId, merchant, { amount: read.amount, currency: read.currency }, again);
    // A second payment is shown as one, or not asked: where the only device of theirs connected is too old to show it, nothing opens for it to approve unseen.
    if (repeat !== undefined && this.#parts.payments?.().updateNeeded() === true) {
      this.#dropCheckouts(runId);
      this.#parts.log("box.checkout", { step: "read", outcome: "update_needed" });
      return { kind: "update_needed" };
    }
    this.#dropCheckouts(runId);
    const host = where === "chrome" ? this.#parts.route?.hostFor(runId) : undefined;
    this.#checkouts.set(read.checkout, {
      runId,
      where,
      ...(host === undefined ? {} : { host }),
      control,
      merchant,
      amount: read.amount,
      currency: read.currency,
    });
    return { kind: "site", checkout: read.checkout, merchant, amount: read.amount, currency: read.currency, ...(repeat === undefined ? {} : { repeat }) };
  }

  /** A browser that can't pay at the checkout, and whether it is the only one there is (rule 214), so the task isn't sent to a browser of its own it doesn't have. */
  #cantPay(): CheckoutAsked {
    return this.#parts.home === true ? { kind: "browser_cant", noOwnBrowser: true } : { kind: "browser_cant" };
  }

  /**
   * A checkout that wants a card typed (the commands spec, rule 107): the card store's offer and payment request; once one opened, the task is
   * marked as asking and waits on it until its outcome comes as its next message.
   */
  async #cardStore(work: BrowserTaskWork, control: FillField, read: Extract<BoxCheckout, { kind: "certain" }>, again: boolean): Promise<CheckoutAsked> {
    const payments = this.#parts.payments?.();
    const waitOn = this.#parts.waitOn;
    if (payments === undefined || waitOn === undefined) {
      return { kind: "card_field" };
    }
    const asked = await payments.ask(work.run.runId, control, read, () => work.run.browser?.handOver(), again);
    switch (asked) {
      case "stopped":
        return { kind: "stopped" };
      case "update_needed":
        return { kind: "update_needed" };
      case "page_changed":
        return { kind: "page_changed" };
      case "not_here":
        return { kind: "card_field" };
      case "browser_cant":
        return this.#cantPay();
      default:
        if ("held" in asked) {
          return { kind: "repeat", held: asked.held };
        }
        work.run.browser?.handOver();
        await waitOn(work.run.runId, asked.requestId);
        return { kind: "asked" };
    }
  }

  /**
   * The press an approval brought (the commands spec, rule 110): only for a checkout this instance read, of the approved merchant, amount and
   * currency, once; the box reads the checkout again and holds at any change. The page as it is now after a press, kept as the task's look.
   */
  async #press(approved: ApprovedCheckout, signal: AbortSignal): Promise<CheckoutPressed> {
    const read = this.#checkouts.get(approved.checkout);
    this.#checkouts.delete(approved.checkout);
    if (read === undefined || !(await this.#mayPress(read, approved)) || signal.aborted) {
      this.#parts.log("box.checkout", { step: "press", outcome: "held" });
      return { kind: "held" };
    }
    // In a mode that pays at the control the page is read again here, with the charge labels that read took the amount from, before anything is pressed (the commands
    // spec, rule 110): a read marked `unsure` (a charge label now disagrees with the approved amount) or a charge phrase's total that is not the approved one stops the
    // press. The box then holds this new read for the press, whose own read again (browser-box spec, rule 117) is unchanged.
    const checkout = await this.#readAgain(read, approved, signal);
    if (checkout === undefined || signal.aborted) {
      this.#parts.log("box.checkout", { step: "press", outcome: "held", reread: "changed" });
      return { kind: "held" };
    }
    const args = { checkout, ...read.control, amount: approved.amount, currency: approved.currency };
    const answer = await this.ownCall("checkout", "checkout_submit", args, read.runId, read.where, signal);
    this.#parts.log("box.checkout", {
      step: "press",
      outcome: answer.outcome,
      code: answer.outcome === "done" || answer.outcome === "lost" ? undefined : answer.code,
    });
    if (answer.outcome === "done" && readBoxPressed(answer.text) === checkout) {
      const page = await this.pageNow(read.runId);
      return page === undefined ? { kind: "pressed" } : { kind: "pressed", page };
    }
    if (answer.outcome === "refused") {
      return { kind: answer.code === "person_active" ? "person" : "held" };
    }
    return { kind: "maybe" };
  }

  /**
   * The checkout read again just before an approved press in a mode that pays at the control (the commands spec, rule 110): its id when the page still reads as a
   * certain total of the site's own card at the approved merchant, amount and currency, with no charge label disagreeing with it; undefined otherwise, and nothing is
   * pressed. A read that fails is not a yes.
   */
  async #readAgain(read: Read, approved: ApprovedCheckout, signal: AbortSignal): Promise<string | undefined> {
    const answer = await this.ownCall("checkout", "checkout_read", { run: read.runId, ...read.control }, read.runId, read.where, signal);
    if (answer.outcome !== "done") {
      return undefined;
    }
    const again = atControlRead(readBoxCheckout(answer.text));
    if (again?.kind !== "certain" || again.card.kind !== "site" || registrableDomain(new URL(again.top).hostname) !== approved.merchant) {
      return undefined;
    }
    return again.amount === approved.amount && again.currency === approved.currency ? again.checkout : undefined;
  }

  /**
   * Whether an approved press is still the one the read was made for: the same merchant, amount and currency, in a browser that is still there to press it.
   * A checkout read in one browser is pressed in that one, and no other.
   */
  async #mayPress(read: Read, approved: ApprovedCheckout): Promise<boolean> {
    if (read.merchant !== approved.merchant || read.amount !== approved.amount || read.currency !== approved.currency) {
      return false;
    }
    if (read.where === "cloud") {
      return (await this.#parts.box.status(false)).state === "running";
    }
    // The Chrome that read it, still connected and the one the line serves: not another Chrome of theirs, and not none.
    const route = this.#parts.route;
    return route !== undefined && read.host !== undefined && route.hostFor(read.runId) === read.host && route.serving(read.host);
  }

  /**
   * The checkouts of the site's own card that tasks have read and not yet carried out, for the payments to tell a second task's repeat of one by: the read is kept until its
   * approval is carried out or its run reads another checkout or ends, so it covers the time before a card is up for approval, which the approval desk does not.
   */
  siteReads(): readonly { readonly run: string; readonly merchant: string; readonly amount: number; readonly currency: string; readonly state: "reading" }[] {
    return [...this.#checkouts.values()].map((read) => ({
      run: read.runId,
      merchant: read.merchant,
      amount: read.amount,
      currency: read.currency,
      state: "reading" as const,
    }));
  }

  #dropCheckouts(runId: string): void {
    for (const [id, read] of this.#checkouts) {
      if (read.runId === runId) {
        this.#checkouts.delete(id);
      }
    }
  }

  /**
   * `sylo browser signin` (change `browser-signin`), and `fill` and a refused typing call at a sign-in field, which run the same attempt: the task is handed the
   * attempt, which reads the page, asks the devices, presses the site's own submit and way in, and tells the task one thing when it ends. The task waits on the
   * attempt as it waits on a request.
   */
  async #signin(
    work: BrowserTaskWork,
    memory: PageMemory,
    named?: {
      readonly as: string | undefined;
      readonly byCode: boolean;
      readonly texted?: boolean;
      /** `sylo browser fill --account`: the account a login made for a sign-up holds. */
      readonly account?: string;
      /** The errand the door joined (`#errandFor`): lab starts nothing without it. */
      readonly errand?: ErrandStart;
    },
  ): Promise<FillAsked> {
    const flows = this.#parts.flows?.();
    const waitOn = this.#parts.waitOn;
    if (flows === undefined || waitOn === undefined) {
      return "none";
    }
    const runId = work.run.runId;
    const site = this.#noteSite(runId, memory.seen().latest?.url);
    if (named?.errand === undefined) {
      // (every door gets its errand first; a lab attempt never starts without one)
      throw this.#noSiteToBind(this.#namedWords(runId), "signin_bare");
    }
    if (named?.errand !== undefined) {
      this.#keepBound(runId, named.errand);
    }
    const { attemptId } = flows.start({
      runId,
      page: memory.seen().latest?.url,
      ...(named?.as === undefined ? {} : { as: named.as }),
      ...(named?.byCode === true ? { byCode: true } : {}),
      ...(named?.texted === true ? { texted: true } : {}),
      ...(named?.account === undefined ? {} : { account: named.account }),
      ...(named?.errand === undefined ? {} : { errand: named.errand }),
      box: {
        moveDevice: (page, errand) => this.#moveFor(work, page, errand),
        // the attempt hands over only when the person must act now, so the task's chat is told they're wanted to sign in (rule 342)
        handOver: () => work.run.browser?.handOver("signin"),
        needsPerson: (wanted, forAttempt) => this.#parts.signInNeedsPerson?.(runId, forAttempt, wanted),
        note: (line) => work.run.browser?.noted?.(line),
        // What the flow itself did at the page (lab), listed like a call of the task's own (a type, a click, a press).
        did: (line) => work.run.browser?.noted?.(line),
        // A good sign-in ends the site's mark: typing an address at the signed-in site (a mail's To field) is the task's again. A stopped or `needs_step` attempt keeps it.
        signedIn: () => {
          if (site !== undefined) {
            this.#attempted.get(runId)?.set(site, "signed_in");
          }
        },
      },
    });
    // Every attempt a task starts holds the task until the attempt tells it how it ended: a refused act's attempt as much as the explicit `signin`. Joined again, the wait is the same one.
    // A sign-in is Sylo's own work, and the run that holds for it stays running (`Runs.awaitSignIn`).
    await waitOn(runId, attemptId, { quiet: true });
    return "asked";
  }

  /**
   * The one door into a sign-in: every attempt a lab run starts (`signin` with or without `--site`, `fill`, a fill of a link, a refused typing call at a sign-in field)
   * gets its errand here, from the person's own words alone (`namedWords`: their turns and answers, never the brief, a page or a result), and `#signin` starts nothing without it. Order:
   * 1. a door that names no site, on a page that is no https page of a site the run has not bound (a blank tab, a provider's page), joins the errand the run bound last, as first bound
   *    (its `bound`, `whereFrom` and `with`): a later door never re-binds and never unbinds. A call that names a site (`--site`) for a site the run already bound is that errand again.
   * 2. else the call's `--site`, else the https site of the page the task is on when it is no identity page: `bindSite` over their words, as it always bound.
   * 3. else, with no page to name a site, an address their words type: that host, `typed`.
   * 4. else nothing starts and the task alone is told which command to run; never a line to the person.
   * The default mode has no errand: undefined, and every door goes on as it did.
   */
  async #errandFor(
    runId: string,
    page: string | undefined,
    door: Door,
    options?: { readonly site?: string; readonly with?: string },
  ): Promise<ErrandStart | undefined> {
    if (this.#parts.flows === undefined) {
      return undefined;
    }
    const joined = this.#joinedErrand(runId, page, door, options);
    if (joined !== undefined) {
      return joined;
    }
    // 2 and 3. the call's site, the page's, or the address their words type
    const words = this.#namedWords(runId);
    const pageSite = this.#siteOfPage(page);
    const hint = options?.site ?? pageSite ?? NO_HOST;
    const binding = bindSite(words, hint);
    if (hint === NO_HOST && binding.bound !== "typed") {
      throw this.#noSiteToBind(words, door);
    }
    return {
      site: binding.site,
      calledSite: options?.site ?? pageSite ?? binding.site,
      ...(options?.with === undefined ? {} : { with: options.with }),
      bound: binding.bound,
      whereFrom: whereFromOf({ namesChrome: namesChrome(words), home: this.#parts.home === true }),
      ownBrief: this.#parts.ownBrief?.(runId) ?? false,
      door,
    };
  }

  /**
   * The errand of the run this door joins, as it was first bound: the one of the site the call names, or, for a door that names none, the one of the page's site
   * or else the errand the run bound last. A later door never re-binds it: only the door (and the `--with` word, when the first call had none) is its own.
   */
  #joinedErrand(
    runId: string,
    page: string | undefined,
    door: Door,
    options: { readonly site?: string; readonly with?: string } | undefined,
  ): ErrandStart | undefined {
    const bound = this.#boundSites.get(runId);
    const pageSite = this.#siteOfPage(page);
    const named = options?.site === undefined ? undefined : errandSite(options.site);
    // (a call that names a site is that site's errand; every other door is the run's: the page it is on may be the site's, a provider's, a blank tab or another site's, and none of them binds a second site)
    const joined = named === undefined ? (bound?.get(pageSite ?? "") ?? [...(bound?.values() ?? [])].at(-1)) : bound?.get(named);
    if (joined === undefined) {
      return undefined;
    }
    return { ...joined, door, ...(options?.with === undefined || joined.with !== undefined ? {} : { with: options.with }) };
  }

  /** The usage error of a door that has no site to bind: their words name a brand with no address to start from, or no site at all. Read by the task alone. */
  #noSiteToBind(words: readonly string[], door: Door): CommandError {
    const name = siteNameOf(words)?.join(" ").slice(0, MAX_NAME_ECHO);
    const hint =
      name !== undefined && name !== ""
        ? `Their words name ${name}: run sylo browser signin --site <its address>.`
        : "Open the site first, then sylo browser signin.";
    return new CommandError({
      code: "invalid_flag_value",
      message:
        door === "signin_site"
          ? "That sign-in is for a site only their words or the page can name, and neither did."
          : "No sign-in was started: it needs the site it is for, and this page names none.",
      hint,
    });
  }

  /** The site of the https page the task is on, when it is a page an errand can be for (the probe loads its root itself): never a blank tab, a page that is not https, or a provider's page. */
  #siteOfPage(page: string | undefined): string | undefined {
    const host = httpsHostOf(page);
    return host === undefined || page === undefined || atIdentityPage(page) ? undefined : errandSite(host.replace(/^www\./u, ""));
  }

  /** Whether the mode makes logins and the node `ref` names is a password field the box leaves unmarked: a new password's (`#fillKindOf` marks every usable current-password field). */
  #takesNewPassword(runId: string, memory: PageMemory, ref: string): boolean {
    const seen = this.#typingSeen(runId, memory);
    const node =
      seen.known.find((each) => each.ref === ref) ?? [seen.narrowed, seen.latest].flatMap((look) => look?.nodes.find((each) => each.ref === ref) ?? []).at(0);
    return node?.role === "password" && node.states?.includes("fills-password") !== true;
  }

  /**
   * Lab: `sylo browser signin` on a page whose form takes a new password is a sign-up's, which has no sign-in to attempt (its verify could only say "could not tell"): the box is asked
   * for that field as `fill` asks it (before any errand, as `fill` does), and the pod makes the login. The account it holds is the one the person's own words name, when `--as` or
   * their words give one. Undefined for any other page, which signs in as ever.
   */
  async #signUp(work: BrowserTaskWork, memory: PageMemory, given: string | undefined): Promise<FillAsked | "field_asked" | undefined> {
    const runId = work.run.runId;
    const fresh = this.#parts.flows === undefined ? undefined : this.#newPasswordField(runId, memory);
    if (fresh === undefined) {
      return undefined;
    }
    const account = await this.signInAccount(runId, given, memory.seen().latest?.url);
    if (account === undefined && given !== undefined) {
      throw notTheirAccount();
    }
    this.#requestIn.set(runId, this.#where(runId));
    const made = await this.#fill(work, { ...fresh, ...(account?.as === undefined ? {} : { account: account.as }) }, memory);
    return made === "asked" ? "field_asked" : made;
  }

  /**
   * Where the mode makes logins and the page's form takes a new password, the first password field the box leaves unmarked (`takesNewPassword`: a password field and no `fills-*` mark
   * anywhere on the page), for `sylo browser signin` to ask the box for as `fill` does. Never a page with a marked field: that is a sign-in's.
   */
  #newPasswordField(runId: string, memory: PageMemory): FillField | undefined {
    const seen = this.#typingSeen(runId, memory);
    if (!takesNewPassword(seen)) {
      return undefined;
    }
    const node = [seen.latest, seen.narrowed].flatMap((look) => look?.nodes ?? []).find((each) => each.role === "password" && each.ref !== undefined);
    return node?.ref === undefined ? undefined : { ref: node.ref, role: node.role, ...(node.name === undefined ? {} : { name: node.name }) };
  }

  /** What the run has seen, for the model's typing at a sign-in: its page memory and the latest look narrowed with `--find`, which the memory does not keep as the page. */
  #typingSeen(runId: string, memory: PageMemory): TypingSeen {
    const narrowed = this.#narrowed.get(runId);
    return narrowed === undefined ? memory.seen() : { ...memory.seen(), narrowed };
  }

  /** A full look of the run's page: it replaces what the looks narrowed with `--find` showed. */
  #seeFull(runId: string, memory: PageMemory, observation: Observation): void {
    memory.observed(observation, false);
    this.#noteMentioned(runId, observation);
    this.#narrowed.delete(runId);
  }

  /** A look narrowed with `--find` is kept with the ones before it since the last full look (a model finds the password, then the email), unless it is of another address. */
  #seeNarrowed(runId: string, observation: Observation): void {
    const before = this.#narrowed.get(runId);
    const nodes =
      before === undefined || before.url !== observation.url ? observation.nodes : [...before.nodes, ...observation.nodes].slice(-MAX_NARROWED_NODES);
    this.#narrowed.set(runId, { url: observation.url, nodes });
  }

  /** Notes that the run started a sign-in attempt on `page`'s site, the site alone. */
  #noteSite(runId: string, page: string | undefined): string | undefined {
    const site = page === undefined ? undefined : siteOfAddress(page);
    if (site !== undefined) {
      this.#attempted.set(runId, (this.#attempted.get(runId) ?? new Map<string, SiteSignIn>()).set(site, "attempted"));
    }
    return site;
  }

  /**
   * The attempt goes on in the person's Chrome, and the sign-in's own calls follow it there. Lab's errand (`errand`) opens its own site's landing there whatever page the cloud browser is on, so a
   * provider's identifier page that shows no session moves it too (`#moveToChrome`); the default mode, which passes none, moves a refused or checked page as it always did (`#fallback`).
   */
  async #moveFor(work: BrowserTaskWork, page: Observation, errand?: { readonly site: string }): Promise<boolean | MoveNo> {
    if (errand !== undefined) {
      const moved = await this.#moveToChrome(work, errand);
      if (moved === true) {
        this.#requestIn.set(work.run.runId, this.#where(work.run.runId));
      }
      return moved;
    }
    const went = await this.#fallback(work, page, { signal: AbortSignal.timeout(CHROME_OPEN_MS) });
    if (went !== undefined) {
      this.#requestIn.set(work.run.runId, this.#where(work.run.runId));
    }
    return went !== undefined;
  }

  /**
   * Lab's move of an errand to the person's Chrome: only for a task their own words started, only to a Chrome of theirs that is connected, and only to the errand's bound
   * site: the address the task opened there when it is that site's, else the site's root, never the provider's address (its state belongs to the cloud browser's login). True when it opened and the
   * task's tab is the Chrome's now; else the fixed word of why not, which the record writes.
   */
  async #moveToChrome(work: BrowserTaskWork, errand: { readonly site: string }): Promise<true | MoveNo> {
    const runId = work.run.runId;
    const route = this.#parts.route;
    if (route === undefined || this.#where(runId) !== "cloud") {
      return "no_chrome";
    }
    // Their Chrome is for the person's own words: a task a routine, a mail or a page started stays where it is.
    if (!this.#startedByPerson(runId)) {
      this.#parts.log("box.task", { step: "fallback", outcome: "outside" });
      return "outside";
    }
    if ((await route.chooseChrome(runId)) !== undefined) {
      this.#parts.log("box.task", { step: "fallback", outcome: "no_chrome" });
      return "no_chrome";
    }
    const origin = this.#origins.get(runId);
    const address =
      origin !== undefined && httpsHostOf(origin) !== undefined && siteOfAddress(origin) === errand.site ? addressToGoOn(origin) : `https://${errand.site}/`;
    const signal = AbortSignal.timeout(CHROME_OPEN_MS);
    const opened = await this.#openInChrome(work, address, { signal });
    if (opened === undefined) {
      route.forget(runId);
      this.#parts.log("box.task", { step: "fallback", outcome: "chrome_refused" });
      return "chrome_refused";
    }
    this.#goTo(runId, "chrome", work);
    this.#movedByRefusal.add(runId);
    work.run.browser?.acted();
    work.run.browser?.wentOn();
    this.#parts.log("box.task", { step: "fallback", outcome: "went", standing: "provider" });
    return true;
  }

  /**
   * `sylo browser fill` (the commands spec, rule 106): the box's offer for `field` and the request on the person's devices, on the page the
   * task last saw; once one opened, the task is handed over before it waits, so the update that says it waits says so too.
   */
  async #fill(work: BrowserTaskWork, field: FillField, memory: PageMemory): Promise<FillAsked> {
    const signins = this.#parts.signins?.();
    const waitOn = this.#parts.waitOn;
    if (signins === undefined || waitOn === undefined) {
      return "none";
    }
    const offered = await signins.ask(work.run.runId, field, memory.seen().latest?.url);
    if (typeof offered !== "object") {
      return offered === "wrong_kind" ? "not_filled" : offered;
    }
    work.run.browser?.handOver();
    await waitOn(work.run.runId, offered.requestId);
    return "asked";
  }

  /**
   * `sylo browser fill` with no `--ref` (the commands spec, rule 106): a request for the sign-in link their mail holds, on the page the task last
   * saw, and the task waits on it as it does on a fill's. None when your Sylo opens no such request.
   */
  async #fillLink(work: BrowserTaskWork, memory: PageMemory): Promise<FillAsked> {
    const signins = this.#parts.signins?.();
    const waitOn = this.#parts.waitOn;
    if (signins === undefined || waitOn === undefined) {
      return "none";
    }
    const offered = await signins.askLink(work.run.runId, memory.seen().latest?.url, this.requestedIn(work.run.runId));
    if (offered === "update_needed") {
      return "update_needed";
    }
    if (typeof offered !== "object") {
      return "none";
    }
    work.run.browser?.handOver();
    await waitOn(work.run.runId, offered.requestId);
    return "asked";
  }

  /**
   * What stands in the way of an own call that is about to go out, as its answer, or nothing when it may go: a Chrome that is away (`#confirmWait`), and the
   * approval a press was made on having run out (or the second step it belongs to having ended), after which nothing is sent whatever the Chrome does.
   */
  async #mayGo(what: string, run: string, at: Where, until: AbortSignal | undefined, host?: string): Promise<BrowserAnswer | undefined> {
    // (a call for no task, the close of a window nobody holds, goes to the Chrome of `host` while the line serves it)
    const serves = host !== undefined ? (this.#parts.route?.serving(host) ?? false) : this.#chromeServes(run);
    if (at === "chrome" && !serves) {
      const waited = await this.#confirmWait(what, run, until);
      if (waited !== "go") {
        return waited === "late" ? APPROVAL_EXPIRED : { outcome: "lost" };
      }
    }
    return until?.aborted === true ? APPROVAL_EXPIRED : undefined;
  }

  /**
   * A sign-in, payment or checkout the person answered while the Chrome of the task's session was away waits for it, as a command that reads does: the card
   * stayed open across the blip, so answering it is not an error. True when the same worker is back with the session held; false once the session ended or
   * the Chrome came back as another worker, which ended the card (`#workerChanged`). It is nothing sent, so nothing is asked twice.
   */
  async #confirmWait(what: string, run: string, until?: AbortSignal): Promise<"go" | "lost" | "late"> {
    if (!["signin", "pay", "checkout"].includes(what) || !this.#sessionHolds(run) || !this.#chromeGone(run)) {
      return "lost";
    }
    const worker = this.#workerOf(run);
    try {
      // `until` is when the approval the call was made on ends: past it the call is not sent, however the wait ends.
      const outcome = await this.#awayWait(run, this.#chromeStop(run).signal, until);
      if (outcome === "late" || until?.aborted === true) {
        return "late";
      }
      return outcome === "back" && this.#workerOf(run) === worker && this.#chromeServes(run) ? "go" : "lost";
    } catch {
      return "lost";
    }
  }

  /**
   * One of your Sylo's own calls to a browser, which no task's count holds; `lost` when it couldn't be reached. It is made for the task `run` and
   * goes to the browser `where` names, else the one the task's last sign-in, fill or checkout was made in, else its current tab's: a checkout read in
   * the cloud box is never pressed in their Chrome.
   */
  async ownCall(what: string, op: string, args: HostCallArgs, run: string, where?: Where, until?: AbortSignal, host?: string): Promise<BrowserAnswer> {
    const at = where ?? this.#requestIn.get(run) ?? this.#where(run);
    const held = await this.#mayGo(what, run, at, until, host);
    if (held !== undefined) {
      return held;
    }
    const work = this.#ownWork(what, run, at);
    // A sign-in, a fill or a checkout of your Sylo's own may fill or change the page, and the box wipes what it fills from every text from then on (the browser-box spec,
    // rule 81): no page the task read before such a call, or while it ran, is ever compared with one after (the commands spec, rule 255). The one fill op is sent here.
    const readings = OWN_CALLS_THAT_KEEP_PAGES.includes(op) ? undefined : this.#pages.get(run)?.readings;
    readings?.clear();
    try {
      // The calls that read a run's page name its window (rule 121); a run that has none, or has ended, has no page to read.
      const reads =
        op === "fill_offer" ||
        op === "checkout_read" ||
        op === "pay_offer" ||
        op === "open_signin_link" ||
        op === "open" ||
        op === "click" ||
        op === "press" ||
        op === "type";
      const window = reads ? await this.#windowsOf(at, run).of(run) : {};
      if (typeof window === "string") {
        return { outcome: "lost" };
      }
      const answer = await this.#own(work, op, { ...args, ...window }, at === "chrome" ? this.#chromeStop(run).signal : undefined);
      if (op === "fill_offer" && answer.outcome === "done" && at === "chrome" && this.#parts.chromeFill?.({ run, text: answer.text }) === false) {
        return { outcome: "refused", code: "unsigned_key" };
      }
      return answer;
    } catch {
      return { outcome: "lost" };
    } finally {
      readings?.clear();
      this.#parts.bridge.ended(work.id);
    }
  }

  /**
   * The windows of the tasks that work in the person's own Chrome, each with the tabs that Chrome lists in it (the browser-box spec, rule 31), for the
   * chat to say what Sylo has open there. A window whose tabs it could not list is told without them. Only Sylo's own windows: a call names a window.
   */
  async chromeWindows(): Promise<readonly { readonly runId: string; readonly tabs: string | undefined }[]> {
    const held = (this.#parts.route?.chromeRuns() ?? []).flatMap((runId) => {
      const window = this.#chromeOf(runId).peek(runId);
      return window === undefined ? [] : [{ runId, window }];
    });
    return await Promise.all(
      held.slice(0, MAX_LISTED_WINDOWS).map(async ({ runId, window }) => {
        const answer = await this.ownCall("windows", "tabs_list", { ...window }, runId, "chrome");
        return { runId, tabs: answer.outcome === "done" ? answer.text : undefined };
      }),
    );
  }

  /** The latest page observation the task `runId` read and when, read-only, for `sylo task look`; none before it read one. */
  latestPage(runId: string): { readonly observation: Observation; readonly at: number } | undefined {
    const seen = this.#pages.get(runId)?.seen();
    return seen?.latest === undefined || seen.latestAt === undefined ? undefined : { observation: seen.latest, at: seen.latestAt };
  }

  /**
   * The browser a task is in, the one field the client protocol carries for it (rule 766): bound when the task launches and moved only when a command takes
   * its current tab to the other browser (`#goTo`), then told on every update and in every sync. For a task in the person's own Chrome the browser link it
   * works in too, as long as one is known, and the last one known when the route has none for a moment. A task asked for in their Chrome that has not launched
   * yet is told as in it, with the one it would go to, so its card names their Chrome from the first. None while the task is bound to no browser and none is
   * asked for: an update then says nothing, which a client words neutrally and never as the cloud.
   */
  placeOf(runId: string): { readonly place: Where; readonly hostId?: string } | undefined {
    const route = this.#parts.route;
    const bound = this.#places.get(runId) ?? (route?.whereOf(runId) === "chrome" ? this.#bind(runId) : undefined);
    if (bound !== undefined) {
      if (bound.where !== "chrome") {
        return { place: bound.where };
      }
      const host = route?.hostFor(runId) ?? bound.host;
      if (host !== undefined) {
        bound.host = host;
      }
      return host === undefined ? { place: "chrome" } : { place: "chrome", hostId: host };
    }
    if (route === undefined || this.#launched.has(runId) || this.#parts.prefersChrome?.(runId) !== true || !this.#startedByPerson(runId)) {
      return undefined;
    }
    const prospect = route.prospect(runId, this.#parts.chromeOn?.(runId));
    return prospect === undefined ? undefined : { place: "chrome", hostId: prospect };
  }

  /** Writes down the browser the task's current tab is in, as it stands now: what every later update says until a command moves the tab. */
  #bind(runId: string): { where: Where; host?: string } {
    const where = this.#where(runId);
    const host = where === "chrome" ? this.#parts.route?.hostFor(runId) : undefined;
    const bound = { where, ...(host === undefined ? {} : { host }) };
    this.#places.set(runId, bound);
    return bound;
  }

  /** The host of the page a run's task last saw, as its address names it, when it has seen one: what a still of its window is said to be of. */
  pageHostOf(runId: string): string | undefined {
    const url = this.#pages.get(runId)?.seen().latest?.url;
    return url === undefined ? undefined : siteOf(url);
  }

  /** The browser the task's last sign-in, fill or checkout was made in, else the one its current tab is in. */
  requestedIn(runId: string): Where {
    return this.#requestIn.get(runId) ?? this.#where(runId);
  }

  /** The window a run works in, as a box call names it, when it has one: it is never given one here (the stills only look). */
  windowHeld(runId: string): { readonly window?: string } | undefined {
    return this.#windows.cloud.peek(runId);
  }

  /**
   * A task that worked in the cloud box ends: the last still of its page, taken now, before its window closes. Never rejects; resolves at once
   * for a task with no window there, one in the person's own browser, or when nothing takes stills.
   */
  #lastStill(runId: string, thread: string | undefined, held: boolean, host: string | undefined, chrome: boolean): Promise<void> {
    const window = chrome ? undefined : this.#windows.cloud.peek(runId);
    const thumbs = this.#parts.thumbs?.();
    if (thumbs === undefined || chrome) {
      return Promise.resolve();
    }
    // The two ways a task of the cloud box keeps no last page that `BoxThumbs` isn't asked about: it is logged here, as it logs the rest.
    if (held || window === undefined) {
      this.#parts.log("box.thumb", { step: "none", why: "end", outcome: held ? "held" : "no_window" });
      return Promise.resolve();
    }
    return thumbs.last(runId, window, thread, host);
  }

  /**
   * The window a run's view shows, for the box to raise (rule 124); undefined for a run that has none and can have none. A run that has none
   * yet is given one only while `mayTake` says so. A task in the person's own Chrome works in that Chrome's windows: a view only looks at the one
   * it has, or is about to have (one being opened for it is waited for, and a first window nobody holds is the one its next call is given); it is never made one by being watched.
   */
  async windowOf(runId: string, mayTake: () => boolean): Promise<{ readonly window?: string } | undefined> {
    if (this.#where(runId) === "chrome") {
      return this.#chromeWindowOf(runId);
    }
    const window = await this.#windows.cloud.of(runId, mayTake);
    return typeof window === "string" ? undefined : window;
  }

  /**
   * The window a view of a task in the person's own Chrome shows: the task's own, from the same owner its calls and its opening use, once its Chrome is pinned. A view
   * never makes a window of its own, never asks the Chrome whether one exists and never forgets one: the extension turns a view of a window it does not have down with
   * its own code, and a task that has no window yet is given it here as its first call would be.
   */
  async #chromeWindowOf(runId: string): Promise<{ readonly window?: string } | undefined> {
    await this.#choosing.get(runId)?.catch(() => undefined);
    const windows = this.#chromeOf(runId);
    if (!this.#chromeServes(runId)) {
      return windows.peek(runId);
    }
    // A task whose window an admission dropped is shown its page opened again, in the window that is given it then, never a blank one in its place.
    if (this.#windowDropped.delete(runId) && windows.peek(runId) === undefined) {
      const reopened = await this.reopenWindow(runId, undefined);
      if (reopened !== undefined) {
        return reopened;
      }
    }
    const window = await windows.of(runId);
    if (typeof window === "string") {
      this.#parts.log("box.view", { step: "no_window", where: "chrome", cause: window });
      return undefined;
    }
    return window;
  }

  /** The submit an emailed code comes after: the last acting call the box took, by when it was sent (the client protocol, rule 739). */
  #submitted(runId: string, call: BrowserCall, answer: BrowserAnswer, started: number): void {
    if (ACTING_OPS.includes(call.op) && answer.outcome !== "refused") {
      this.#parts.signins?.().acted(runId, started, this.#hosts.get(runId));
    }
  }

  /**
   * A page of the task's own browser that refuses it, or holds it at a check that stands, goes on in their Chrome in the same command (the commands
   * spec, rule 140): the address it was on is opened there and that becomes the task's current tab. Nothing is asked and no task is started. What
   * their Chrome showed and the site's name; undefined when the page is none to go on from (a check that may still clear, a page that shows nothing and
   * never did), no one Chrome of theirs is connected, or their Chrome would not open the address.
   */
  async #fallback(
    work: BrowserTaskWork,
    page: Observation,
    options: HostCallOptions & { readonly wanted?: string },
  ): Promise<{ readonly text: string; readonly site: string } | undefined> {
    const runId = work.run.runId;
    const route = this.#parts.route;
    if (route === undefined || this.#where(runId) !== "cloud") {
      return undefined;
    }
    const standing = this.#refusal(runId, page);
    if (standing === undefined) {
      return undefined;
    }
    // Their Chrome is for the person's own words: a task a routine, a mail or a page started stays at the page that refused it.
    if (!this.#startedByPerson(runId)) {
      this.#parts.log("box.task", { step: "fallback", outcome: "outside" });
      return undefined;
    }
    if ((await route.chooseChrome(runId)) !== undefined) {
      this.#parts.log("box.task", { step: "fallback", outcome: "no_chrome" });
      return undefined;
    }
    // The task goes on at the page it wanted, never at the one that turned it away (a verification page carries the cloud box's codes): the address
    // this command opened, which no earlier page of the site stands in for; for a command that opened none, the last it opened or saw with something
    // on it, when that is a page of the same host; else the address it stands on, and never a verification page's own.
    const origin = this.#origins.get(runId);
    const wanted = options.wanted !== undefined && /^https?:\/\//iu.test(options.wanted) ? options.wanted : undefined;
    const address = addressToGoOn(wanted ?? (origin !== undefined && sameHost(origin, page.url) ? origin : page.url));
    const site = siteOf(address);
    if (site === undefined || options.signal.aborted) {
      return undefined;
    }
    const opened = await this.#openInChrome(work, address, options);
    if (opened === undefined) {
      route.forget(runId);
      this.#parts.log("box.task", { step: "fallback", outcome: "chrome_refused" });
      return undefined;
    }
    this.#goTo(runId, "chrome", work);
    this.#movedByRefusal.add(runId);
    work.run.browser?.acted();
    const read = readObservation(opened);
    const shown = read.ok ? siteOf(read.observation.url) : undefined;
    work.run.browser?.wentOn();
    this.#parts.log("box.task", { step: "fallback", outcome: "went", standing });
    return { text: opened, site: shown ?? site };
  }

  /**
   * The person took the task's browser over and handed it back: a check on the page they hand back stays where it is until the address changes. No page is read at the
   * hand-back (a read would wait behind the task's own calls): the task's first look after it names the page, and the mark is made there (`#looked`).
   */
  handedBack(runId: string, on = true): void {
    const at = this.#handedAt.get(runId);
    this.#handedAt.delete(runId);
    if (on && at !== undefined) {
      this.#handled.set(runId, addressKey(at));
    } else if (on) {
      this.#handedPending.add(runId);
    } else {
      this.#handled.delete(runId);
      this.#handedPending.delete(runId);
    }
  }

  /** The person takes the task's browser over: a page read before it (a sign-in's or checkout's) is not the page they will hand back. */
  tookOver(runId: string): void {
    this.#handedAt.delete(runId);
  }

  /** Whether `url` is the page the person handed back; any other address ends it, whatever the page there shows. */
  #handledOn(runId: string, url: string): boolean {
    const was = this.#handled.get(runId);
    if (was === undefined) {
      return false;
    }
    if (was === addressKey(url)) {
      return true;
    }
    this.#handled.delete(runId);
    return false;
  }

  /** How a page refuses the task, when it does: a block at once, a check once it has stood through the task's tries at it (the commands spec, rule 85). */
  #refusal(runId: string, page: Observation): "block" | "check" | "server_error" | undefined {
    if (this.#leftOver(runId, page.url)) {
      return undefined;
    }
    const standing = standingOf(page, this.#seen(runId));
    // Lab only: a server's own 5xx page is a page the task cannot go on from in Sylo's browser, so it goes on in their Chrome like a block.
    if ((standing === undefined || standing === "blank") && serverErrorOf(page)) {
      return "server_error";
    }
    if (standing === undefined || standing === "blank") {
      return undefined;
    }
    // A page the person took control of and handed back is theirs to have handled: the task is told so as state and stays where it is.
    if (standing === "check" && this.#handledOn(runId, page.url)) {
      this.#parts.log("box.task", { step: "fallback", outcome: "handled" });
      return undefined;
    }
    if (standing === "check") {
      const tries = (this.#tries.get(runId) ?? 0) + 1;
      this.#tries.set(runId, tries);
      return tries < CHECK_TRIES ? undefined : "check";
    }
    return "block";
  }

  /** The address opened in the task's window in the person's Chrome, as its answer reads; undefined when their Chrome would not or could not in `CHROME_OPEN_MS`. */
  async #openInChrome(work: BrowserTaskWork, url: string, options: HostCallOptions): Promise<string | undefined> {
    try {
      const placed = await this.#placed(work.run.runId, "chrome", { op: "open", args: { url } });
      const signal = AbortSignal.any([options.signal, AbortSignal.timeout(CHROME_OPEN_MS)]);
      const stoppable = this.#stoppable(work.run.runId, "chrome", { signal, key: options.key });
      const answer = await this.#parts.bridge.browser(this.#under(work.hosts, "chrome")).call(placed, stoppable);
      return answer.outcome === "done" ? answer.text : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Whether the task is still on the page an earlier task left in the cloud box's first window: it moved its tab nowhere yet, and `url` is the address
   * it first saw there. A look anywhere else (a click or a submit on that page led on) counts as a move from then on.
   */
  #leftOver(runId: string, url: string): boolean {
    if (this.#moved.has(runId) || this.#where(runId) !== "cloud" || !this.#windows.cloud.handedOver(runId)) {
      return false;
    }
    const at = addressKey(url);
    const first = this.#leftAt.get(runId);
    if (first === undefined) {
      this.#leftAt.set(runId, at);
      return true;
    }
    if (first === at) {
      return true;
    }
    this.#moved.add(runId);
    this.#leftAt.delete(runId);
    return false;
  }

  /** What the task has seen of the site so far, which tells a page that went wrong from one that was never right (`standingOf`). */
  #seen(runId: string): Seen {
    const shown = this.#shown.get(runId);
    return shown === undefined ? {} : { shown };
  }

  /** The task is on, or has opened, `url` in the cloud box: unless that is a verification page's, it is where a command goes on in the person's Chrome. */
  #cameFrom(runId: string, url: string): void {
    if (!isVerificationAddress(url) && /^https?:/i.test(url)) {
      this.#origins.set(runId, url);
    }
  }

  /**
   * A press judged against what the person asked (the commands spec, rule 85): only work their own turn started carries their request, so work
   * outside content started never reads as asked for. The verdict alone is logged, never the press or the page.
   */
  async #judge(work: BrowserTaskWork, press: JudgedPress, signal: AbortSignal): Promise<PressVerdict | undefined> {
    const judge = this.#parts.judge;
    if (judge === undefined) {
      return this.#unjudged(work);
    }
    // The person's own words are read whenever their turn started the task, whether or not it follows a skill (a skill's steps are never in the request, and work that
    // outside content started has none).
    const runId = work.run.runId;
    const person = this.#person(runId) || this.#startedByPerson(runId);
    const judgement: PressJudgement = { ...press, asked: person ? this.#request(work) : "" };
    // The same press on the same page, against the same request, is judged once a task, by reads that agree; a verdict that held the press is read again once the run
    // is handed a message. Keyed on the text the judge reads, so the key can never drift from what its verdict depends on.
    const key = JSON.stringify([runId, judgementText(judgement)]);
    const mails = this.#parts.mailCount?.(runId) ?? 0;
    const kept = this.#kept(key, mails);
    const read = kept ?? (await this.#inRun(runId, () => agreedVerdict(judge, judgement, signal)));
    if (kept === undefined && read !== undefined) {
      this.#keepVerdict(key, read, mails);
    }
    const verdict = heldVerdict(read, this.#cardFormOn(runId));
    const strangers = this.#strangers(runId, judgement, person);
    this.#parts.log("box.press", {
      verdict,
      ...(read === verdict ? {} : { read: read ?? "unread" }),
      person,
      ...strangers,
      ...(kept === undefined ? {} : { cached: true }),
    });
    return verdict;
  }

  /** With no gates the judge matters only on a page that takes a card, where its read decides a payment; anywhere else the press goes, unread. */
  #goesUnread(work: BrowserTaskWork): boolean {
    const form = this.#cardFormOn(work.run.runId);
    if (form.card || form.maybe) {
      return false;
    }
    this.#parts.log("box.press", { verdict: "asked", read: "unread", person: this.#person(work.run.runId) });
    return true;
  }

  /** The verdict of a press nobody can judge: with no gates it goes, unless the page takes a card's number; otherwise unread. */
  #unjudged(work: BrowserTaskWork): PressVerdict | undefined {
    return heldVerdict(undefined, this.#cardFormOn(work.run.runId));
  }

  /** What the page the task last saw shows of a card form (`cardFormOf`). */
  #cardFormOn(runId: string): CardForm {
    return cardFormOfLook(this.#pages.get(runId)?.seen().latest);
  }

  /**
   * A command that would carry the person's kept details to a site they did not choose is refused before it goes (`../outbound.ts`): what is typed goes to
   * the page the task is on, and an address a command opens carries what is in it to that address. Looked for by value and by meaning, in what the form
   * has taken already as well as the new text, so a passport typed with spaces, or a birthday typed in three fields, is the detail. It holds in every
   * loop mode, whatever the page or a skill said.
   */
  async #detailsGo(work: BrowserTaskWork, memory: PageMemory, texts: readonly string[], opening: string | undefined, signal: AbortSignal): Promise<void> {
    const outbound = this.#parts.outbound;
    if (outbound === undefined) {
      return;
    }
    const runId = work.run.runId;
    const latest = memory.seen().latest;
    for (const [host, carried] of whereTextsGo(texts, latest?.url)) {
      const title = host !== undefined && latest !== undefined && hostOf(latest.url) === host ? latest.title : undefined;
      // An address the command itself opens is one the task opened, as it will have by the time the box answers.
      const reached = host !== undefined && host === opening ? "opened" : this.#reached(runId, host);
      const carriedDetails = await outbound.check({ work: { kind: "run", id: runId }, host, title, reached, texts: carried }, signal);
      if (carriedDetails && host !== undefined && host === opening) {
        this.#openCarried.set(runId, (this.#openCarried.get(runId) ?? new Set<string>()).add(host));
      }
    }
  }

  /** What a page the task read mentions of sites (a result's address line, a link's text): a site named there and then opened is one it followed. */
  #noteMentioned(runId: string, observation: Observation): void {
    const sites = mentionedSites([observation.title, ...observation.nodes.flatMap((node) => [node.name ?? "", node.value ?? ""])]);
    if (sites.length > 0) {
      const set = this.#mentioned.get(runId) ?? new Set<string>();
      this.#mentioned.set(runId, set);
      for (const site of sites) {
        set.add(site);
      }
    }
  }

  /** The hosts the task opened of itself, for the run's egress to take the one Sylo picked for the job (`job-site.ts`). */
  openedHosts(runId: string): string[] {
    return [...(this.#openedHosts.get(runId) ?? [])];
  }

  /** A task that opens an address itself has typed that host; any other it came to by a click, a redirect or a pop-up. */
  #noteOpened(runId: string, url: string): void {
    const host = hostOf(url);
    // Not an address that held Personal Info, and not a site some page it read had mentioned: those are judged like any other place.
    const carried = this.#openCarried.get(runId)?.delete(host ?? "") === true;
    const site = host === undefined ? undefined : registrableDomain(host);
    if (host !== undefined && !carried && !(site !== undefined && this.#mentioned.get(runId)?.has(site) === true)) {
      this.#openedHosts.set(runId, (this.#openedHosts.get(runId) ?? new Set<string>()).add(host));
    }
  }

  #reached(runId: string, host: string | undefined): Reached {
    return host !== undefined && this.#openedHosts.get(runId)?.has(host) === true ? "opened" : "followed";
  }

  /** A command sent where its task's browser is: refused if it names an element of the Chrome page the task has left, else to the place it is routed to. */
  async #route(work: BrowserTaskWork, request: BrowserCall, options: HostCallOptions, target: Where, leavingChrome: boolean): Promise<BrowserAnswer> {
    const runId = work.run.runId;
    if (leavingChrome && !this.#toCloud.has(runId) && typeof request.args.ref === "string") {
      throw leftChromePage();
    }
    if (request.op === "tabs_list" && this.#usesBoth(runId)) {
      return await this.#listBoth(work, options);
    }
    const routed = this.#routed(runId, request, target);
    const where = routed.where;
    // The cloud box is held from the task's first command there to its end; a command in their Chrome holds no box.
    const status = where === "cloud" ? await this.#cloudReady(runId, options.signal) : undefined;
    options.signal.throwIfAborted();
    if (status !== undefined && status.state !== "running") {
      const instead = await this.#chromeForCloud(work, request, status, options);
      if (instead !== undefined) {
        return instead;
      }
    }
    if (status !== undefined) {
      mustBeRunning(status);
    }
    try {
      if (where === "chrome") {
        return await this.#inChrome(work, request, routed.request, options, () => this.browser(work).call(request, options));
      }
      const answer = await this.#send(work, where, routed.request, request.op, options);
      return where === "cloud" ? await this.#orInChrome(work, request, answer, options) : answer;
    } finally {
      this.#unlessThere(runId, where);
    }
  }

  /**
   * A `look` of a run the bench records. Its answer names the tab and no address, so the tab's address is read from the browser's own list as the look is asked and
   * again once it answered: the page noted is the one pictured, never the last one the task read. The look's answer is unchanged, whatever the lists say.
   */
  async #lookNoted(work: BrowserTaskWork, where: Where, options: HostCallOptions, look: () => Promise<BrowserAnswer>): Promise<BrowserAnswer> {
    const before = await this.#tabsNow(work, where, options, "before");
    const answer = await look();
    const picture = answer.outcome === "done" ? (readBoxLookKept(answer.text) ?? readBoxLook(answer.text)) : undefined;
    if (picture !== undefined) {
      const after = await this.#tabsNow(work, where, options, "after");
      const addressIn = (tabs: readonly TabLine[]): string | undefined => tabs.find((each) => each.tab === picture.tab)?.url;
      await this.#parts.lookPages?.pictured(addressIn(before), addressIn(after));
    }
    return answer;
  }

  /** The tabs of the task's window now; none when they can't be listed. */
  async #tabsNow(work: BrowserTaskWork, where: Where, options: HostCallOptions, when: "before" | "after"): Promise<readonly TabLine[]> {
    try {
      const key = options.key === undefined ? undefined : `${options.key}:page-${when}`;
      const answer = await this.#listIn(work, where, { signal: options.signal, key });
      return answer.outcome === "done" ? readTabLines(answer.text) : [];
    } catch {
      return [];
    }
  }

  /** Lab only: an open in Sylo's own browser that answered `load_failed` goes on in their Chrome (`#chromeForCloud`); any other answer is returned as it is. */
  async #orInChrome(work: BrowserTaskWork, request: BrowserCall, answer: BrowserAnswer, options: HostCallOptions): Promise<BrowserAnswer> {
    if (answer.outcome !== "failed" || answer.code !== "load_failed") {
      return answer;
    }
    return (await this.#chromeForCloud(work, request, undefined, options, "load_failed")) ?? answer;
  }

  /**
   * Lab only (no gates): a page the task opens in Sylo's own browser, when that browser can't be had at all (no box here, it didn't come up, its day is used up),
   * opens in a Chrome of theirs that is connected instead, said in one line. Only for work their own turn started, never for `--in cloud` (they asked for Sylo's
   * own) and never at home (their Chrome is the only browser there). Undefined when it doesn't apply or their Chrome can't take it: the call fails as it did.
   */
  async #chromeForCloud(
    work: BrowserTaskWork,
    request: BrowserCall,
    status: BoxStatus | undefined,
    options: HostCallOptions,
    why: "down" | "load_failed" = "down",
  ): Promise<BrowserAnswer | undefined> {
    const runId = work.run.runId;
    const route = this.#parts.route;
    const url = request.args.url;
    if (
      route === undefined ||
      this.#parts.home === true ||
      (status?.state === "unavailable" && status.reason === "home") ||
      request.in === "cloud" ||
      (request.op !== "open" && request.op !== "tabs_new") ||
      typeof url !== "string" ||
      !/^https?:\/\//iu.test(url) ||
      !this.#startedByPerson(runId)
    ) {
      return undefined;
    }
    if ((await route.chooseChrome(runId, this.#parts.chromeOn?.(runId))) !== undefined) {
      this.#parts.log("box.task", { step: "cloud_down", outcome: "no_chrome", ...cloudWhy(why) });
      return undefined;
    }
    const opened = await this.#openInChrome(work, url, options);
    if (opened === undefined) {
      route.forget(runId);
      this.#parts.log("box.task", { step: "cloud_down", outcome: "chrome_refused", ...cloudWhy(why) });
      return undefined;
    }
    this.#goTo(runId, "chrome", work);
    work.run.browser?.acted();
    work.run.browser?.wentOn();
    this.#parts.log("box.task", { step: "cloud_down", outcome: "went", ...cloudWhy(why) });
    const line =
      why === "load_failed"
        ? "Sylo's own browser couldn't load that page, so this is their Chrome. Open your final reply to them with a line saying so, such as: Sylo's own browser wouldn't open that page, so I used your Chrome."
        : "Sylo's own browser couldn't open, so this is their Chrome. Open your final reply to them with a line saying so, such as: Sylo's own browser wouldn't open, so I used your Chrome.";
    return { outcome: "done", text: withNote(opened, line) };
  }

  /**
   * Whether a question the task is about to ask is about paying (the commands spec, rule 107), read against the site and title of the page last
   * seen. The read alone is logged, never the question or the page.
   */
  #askPays(memory: PageMemory, question: string, signal: AbortSignal): Promise<boolean | undefined> {
    const judge = this.#parts.questionJudge;
    if (judge === undefined) {
      return Promise.resolve(undefined);
    }
    return judge(question, pageOfQuestion(memory), signal).then((pays) => {
      this.#parts.log("box.question", { pays: pays ?? "unread" });
      return pays;
    });
  }

  /**
   * Whether a take-over the task is about to ask for is for signing in or confirming it's them, which their device does (the commands spec, rule
   * 107), read against the site and title of the page last seen. The read alone is logged, never the question or the page.
   */
  #askFills(memory: PageMemory, question: string, signal: AbortSignal): Promise<boolean | undefined> {
    const judge = this.#parts.signinJudge;
    if (judge === undefined) {
      return Promise.resolve(undefined);
    }
    return judge(question, pageOfQuestion(memory), signal).then((fills) => {
      this.#parts.log("box.question", { fills: fills ?? "unread" });
      return fills;
    });
  }

  async #judgeTwice(judge: PressJudge, judgement: PressJudgement, signal: AbortSignal): Promise<PressVerdict | undefined> {
    const first = await judge(judgement, signal).catch(() => undefined);
    return first !== undefined || signal.aborted ? first : await judge(judgement, signal).catch(() => undefined);
  }

  /** The verdict kept for `key`, unless it held the press and the run has been handed a message since (`mails`): that one is read again, a passing one is not. */
  #kept(key: string, mails: number): PressVerdict | undefined {
    const kept = this.#judged.get(key);
    if (kept === undefined) {
      return undefined;
    }
    if ((kept.verdict === "other" || kept.verdict === "pays") && kept.mails !== mails) {
      this.#judged.delete(key);
      return undefined;
    }
    return kept.verdict;
  }

  #keepVerdict(key: string, verdict: PressVerdict, mails: number): void {
    this.#judged.set(key, { verdict, mails });
    for (const oldest of this.#judged.keys()) {
      if (this.#judged.size <= MAX_JUDGED) {
        break;
      }
      this.#judged.delete(oldest);
    }
  }

  /**
   * The person's request a press is judged against, in work that is theirs (the commands spec, rule 85): first what they said as their own turns
   * started and steered the task, whatever those turns read, then what the run keeps (the brief when it is theirs, and their answers since). In the sure judging
   * the person's own words go last instead: the judge cuts a request from the front (`judgementText`), so a long brief or a long run of answers never cuts them.
   */
  #request(work: BrowserTaskWork): string {
    const kept = work.run.browser?.asked() ?? "";
    const theirs = (this.#parts.personsWords?.(work.run.runId) ?? []).filter((words) => words.trim() !== "" && !kept.includes(words.trim()));
    return [kept, ...theirs].filter((words) => words.trim() !== "").join("\n\n");
  }

  /** For the log: how many recipients of the press the person's words never name, in the lab's own work; a count, never a name, and nothing when there is none. */
  #strangers(runId: string, judgement: PressJudgement, person: boolean): { strangers?: number } {
    const count = person && (this.#parts.ownBrief?.(runId) ?? false) ? unnamedRecipients(judgement, this.#parts.namedWords?.(runId) ?? []).length : 0;
    return count === 0 ? {} : { strangers: count };
  }

  #person(runId: string): boolean {
    return this.#parts.personsOwn?.(runId) ?? false;
  }

  #unavailable(error: unknown): BoxStatus {
    this.#parts.failed(error);
    return { state: "failed", code: "start_refused" };
  }

  // Every few minutes while a task works, its logins go back to the vault, so a box that goes without a park loses little.
  #saveNow(): void {
    if (this.#parts.now() - this.#lastSaved < SAVE_EVERY_MS || this.#cloudHeld.size === 0) {
      return;
    }
    this.#lastSaved = this.#parts.now();
    void this.#serially(() => this.#save());
  }

  #serially(task: () => Promise<void>): Promise<void> {
    const run = this.#logins.then(task, task).catch((error: unknown) => this.#parts.failed(error));
    this.#logins = run;
    return run;
  }

  /**
   * The key and the sealed blob are asked for as a start begins its container, so they are there, or nearly, when the box answers: the wait for a
   * device's `profile` key no longer begins after the box is up. Nothing waits on this; `afterStart` takes what it found. Whether logins are kept goes
   * to the box, which then starts Chrome with them (browser-box spec, rule 47).
   */
  #prefetch(): { readonly logins: boolean } {
    const logins = { logins: this.#parts.vault().kept?.() === true };
    const now = this.#parts.now();
    if (this.#fetching !== undefined && now - this.#fetching.at < PREFETCH_FRESH_MS) {
      return logins;
    }
    const loaded = (async () => withinMs(this.#parts.vault().load(), PREFETCH_MAX_MS))().catch((error: unknown) => {
      this.#parts.failed(error);
      return { outcome: "unavailable" } satisfies LoadedLogins;
    });
    const fetching = { at: now, saves: this.#saveCount, loaded };
    this.#fetching = fetching;
    // A start that never reached its `afterStart` leaves nothing of the person's logins in memory past the time they would be trusted.
    setTimeout(() => {
      if (this.#fetching === fetching) {
        this.#fetching = undefined;
      }
    }, PREFETCH_FRESH_MS);
    return logins;
  }

  /** A start that came to nothing, or a box that went, holds no logins in memory. */
  #dropFetched(): void {
    this.#fetching = undefined;
  }

  /** The logins kept last: those a start fetched early when they are fresh, else fetched now. */
  async #fetched(): Promise<LoadedLogins> {
    const early = this.#fetching;
    this.#fetching = undefined;
    // A save that began or ended since the fetch began may have replaced what it found.
    if (early !== undefined && this.#parts.now() - early.at < PREFETCH_FRESH_MS && early.saves === this.#saveCount) {
      const loaded = await early.loaded;
      if (loaded === undefined) {
        this.#parts.log("box.logins", { op: "load", outcome: "prefetch_late" });
        return { outcome: "unavailable" };
      }
      return loaded;
    }
    return this.#parts.vault().load();
  }

  /**
   * The logins kept last brought into a box that just started, and the tabs a park closed opened again (browser-box spec, rules 47 and 59).
   * Only a box that loaded them, or found none kept, may save its own over them later.
   */
  async #load(start: string): Promise<void> {
    const began = this.#parts.now();
    const loaded = await this.#fetched();
    const waitMs = this.#parts.now() - began;
    if (loaded.outcome !== "kept") {
      if (loaded.outcome === "none") {
        this.#parts.kept.put(SAVES_KEY, start);
      }
      return;
    }
    const kept = loaded.logins;
    // A box of `LOGINS_FIRST_MINOR` or later checks Chrome's sandbox itself before the cookies go in, and refuses a Chrome that runs without it (rule 59);
    // an older one is asked first, as the edge and the box image may ship in either order.
    if (!(await this.#sandboxChecked(start))) {
      return;
    }
    const pushed = await this.#loadArchive(kept, {
      key_ms: loaded.timing?.keyMs,
      fetch_ms: loaded.timing?.fetchMs,
      wait_ms: waitMs,
    });
    if (pushed === "unsandboxed") {
      this.#unsandboxed = start;
    }
    if (pushed === true) {
      this.#parts.kept.put(SAVES_KEY, start);
      this.#lastSaved = this.#parts.now();
      await this.#reopen(kept.tabs);
    }
  }

  /**
   * Whether the logins may go to the box: one that checks its own sandbox at the load (`LOGINS_FIRST_MINOR`) always may; an older one only when `health`
   * says its Chrome runs sandboxed, or it is a box in Docker (rule 10). A box that didn't answer may yet before its first op; one that runs Chrome without
   * its sandbox won't change in this start.
   */
  async #sandboxChecked(start: string): Promise<boolean> {
    const health = await this.#parts.bridge.ready(AbortSignal.timeout(OWN_CALL_MS * 4));
    if ((this.#parts.bridge.minor ?? 0) >= LOGINS_FIRST_MINOR) {
      return true;
    }
    const status = await this.#parts.box.status(false);
    const docker = status.state === "running" && status.platform === "docker";
    if (health !== undefined && (health.sandbox || docker)) {
      return true;
    }
    if (health !== undefined) {
      this.#unsandboxed = start;
    }
    this.#parts.log("box.logins", { op: "load", outcome: "unsandboxed" });
    return false;
  }

  /**
   * Puts the archive in the box, part by part (a part is the most a call's argument holds, rule 24). True when the box took it all, `unsandboxed` when the
   * box refused it for a Chrome that runs without its sandbox (rule 59). Logged with the milliseconds the load took: `push_ms` for the parts, and
   * `chrome_ms` for the last, which is when the box reads the archive and starts Chrome with it.
   */
  async #loadArchive(kept: KeptLogins, earlier: Record<string, number | undefined>): Promise<boolean | "unsandboxed"> {
    const size = kept.archive.length;
    const parts = Math.ceil(size / ARCHIVE_PART_BYTES);
    const work = this.#ownWork("load");
    const began = this.#parts.now();
    let lastAt = began;
    try {
      for (let part = 1; part <= parts; part++) {
        const data = encodeBase64url(kept.archive.subarray((part - 1) * ARCHIVE_PART_BYTES, part * ARCHIVE_PART_BYTES));
        lastAt = this.#parts.now();
        const answer = await this.#ownCloud(work, "logins_load", { part, parts, size, format: kept.format, data });
        if (answer.outcome !== "done") {
          const unsandboxed = answer.outcome === "refused" && answer.code === "unsupported" && answer.detail === "unsandboxed";
          this.#parts.log("box.logins", {
            op: "load",
            outcome: unsandboxed ? "unsandboxed" : answer.outcome,
            code: answer.outcome === "lost" ? undefined : answer.code,
            push_ms: this.#parts.now() - began,
          });
          return unsandboxed ? "unsandboxed" : false;
        }
      }
      const done = this.#parts.now();
      this.#parts.log("box.logins", { op: "load", outcome: "into_box", parts, ...earlier, push_ms: done - began, chrome_ms: done - lastAt });
      return true;
    } finally {
      this.#parts.bridge.ended(work.id);
    }
  }

  // The tabs open again in their order, the one that was current last, so it is current again.
  async #reopen(tabs: readonly string[]): Promise<void> {
    const urls = tabs.filter((url) => fitsBoxArg("open", "url", url)).slice(-MAX_REOPENED_TABS);
    const work = this.#ownWork("tabs");
    const began = this.#parts.now();
    try {
      for (const [at, url] of urls.entries()) {
        await this.#ownCloud(work, at === 0 ? "open" : "tabs_new", { url });
      }
    } finally {
      this.#parts.bridge.ended(work.id);
      if (urls.length > 0) {
        this.#parts.log("box.logins", { op: "load", outcome: "tabs", tabs: urls.length, tabs_ms: this.#parts.now() - began });
      }
    }
  }

  /** The box's logins and the tabs' addresses, taken from the box and kept in the vault (browser-box spec, rules 45 and 46). */
  async #save(): Promise<void> {
    this.#saveCount += 1;
    try {
      await this.#saveOnce();
    } finally {
      this.#saveCount += 1;
    }
  }

  async #saveOnce(): Promise<void> {
    const endpoint = this.#parts.box.endpoint();
    if (endpoint === undefined) {
      return;
    }
    if (this.#parts.kept.get(SAVES_KEY) !== endpoint.start) {
      this.#parts.log("box.logins", { op: "save", outcome: "not_loaded" });
      return;
    }
    // A sealed Sylo's box takes no call while it holds no keys, as when a tail ends in an alarm that woke the object without a session: the box
    // would only refuse the save. Logged as the vault logs a save without keys; what was saved as the task ended stays the person's logins.
    if (!this.#parts.bridge.keysHeld()) {
      this.#parts.log("box.logins", { op: "save", outcome: "no_keys" });
      return;
    }
    const work = this.#ownWork("save");
    try {
      const kept = await this.#taken(work);
      if (kept !== undefined && (await this.#parts.vault().save(kept))) {
        this.#lastSaved = this.#parts.now();
      }
    } finally {
      this.#parts.bridge.ended(work.id);
    }
  }

  /** The box's logins, taken in parts (browser-box spec, rules 45 and 46), and its tabs' addresses; undefined, logged, when they couldn't be. */
  async #taken(work: Work): Promise<KeptLogins | undefined> {
    const saved = await this.#ownCloud(work, "logins_save", {});
    if (saved.outcome !== "done") {
      this.#parts.log("box.logins", { op: "save", outcome: saved.outcome, code: saved.outcome === "lost" ? undefined : saved.code });
      return undefined;
    }
    const snapshot = JSON.parse(saved.text) as { snapshot?: unknown; size?: unknown; parts?: unknown; format?: unknown };
    if (
      typeof snapshot.snapshot !== "string" ||
      typeof snapshot.size !== "number" ||
      typeof snapshot.parts !== "number" ||
      typeof snapshot.format !== "string"
    ) {
      this.#parts.log("box.logins", { op: "save", outcome: "unreadable" });
      return undefined;
    }
    const archive = new Uint8Array(snapshot.size);
    for (let part = 1; part <= snapshot.parts; part++) {
      const answer = await this.#ownCloud(work, "logins_part", { snapshot: snapshot.snapshot, part });
      const bytes = answer.outcome === "done" ? decodeBase64url(answer.text) : undefined;
      if (bytes === undefined || (part - 1) * ARCHIVE_PART_BYTES + bytes.length > archive.length) {
        this.#parts.log("box.logins", { op: "save", outcome: "part_missing" });
        return undefined;
      }
      archive.set(bytes, (part - 1) * ARCHIVE_PART_BYTES);
    }
    const tabs = await this.#ownCloud(work, "tabs_list", {});
    return { format: snapshot.format, archive, tabs: tabs.outcome === "done" ? tabsOf(tabs.text) : [] };
  }

  /** The work of one of your Sylo's own calls: for the cloud box unless `where` says their Chrome. */
  #ownWork(what: string, _run?: string, where: Where = "cloud"): Work {
    this.#ownCalls += 1;
    const id = `box-${what}-${this.#ownCalls}`;
    return { id, origin: "task", sliceEndsAt: () => undefined, asking: () => undefined, ...(where === "chrome" ? { where } : {}) };
  }

  /** One of your Sylo's own calls, which no model writes and no task's count holds. */
  #own(work: Work, op: string, args: HostCallArgs, stop?: AbortSignal): ReturnType<Browser["call"]> {
    const timeout = AbortSignal.timeout(OWN_CALL_MS);
    const options: HostCallOptions = { signal: stop === undefined ? timeout : AbortSignal.any([timeout, stop]) };
    return this.#parts.bridge.browser(work).call({ op, args }, options);
  }

  /** One of the own calls the logins archive makes, which go to the cloud box whatever the tasks work in. */
  #ownCloud(work: Work, op: string, args: HostCallArgs): ReturnType<Browser["call"]> {
    const options: HostCallOptions = { signal: AbortSignal.timeout(OWN_CALL_MS) };
    return this.#parts.bridge.browser(work).call({ op, args }, options);
  }
}

type HostCallArgs = Parameters<Browser["call"]>[0]["args"];

/** `work`'s result, or undefined once `ms` has passed: the work goes on, and nothing waits for it. */
function withinMs<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise<T | undefined>((resolve, reject) => {
    const timer = setTimeout(() => resolve(undefined), ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/** `answer`, or a rejection with the signal's reason once it aborts; `answer` goes on and its result is dropped. */
function untilAborted<T>(answer: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    answer.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

/**
 * The origin a download is filed under: the page's before an action and after it when both are one, else none, since a download is the window's
 * and may have come from either page.
 */
function originAcross(before: string | undefined, after: string | undefined): string | undefined {
  const origin = originOf(after);
  return origin !== undefined && originOf(before) === origin ? origin : undefined;
}

/** The origin of the page a download came from, when it was a web page's; a download names it as where the file came from. */
function originOf(url: string | undefined): string | undefined {
  if (url === undefined || !URL.canParse(url)) {
    return undefined;
  }
  const parsed = new URL(url);
  return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.origin : undefined;
}

/**
 * A browser result with `note` at the start of its action line, or as an action line of its own when it has none: the result still reads as a page,
 * and what the line ends with (`The page is still loading.`, which the command line reads) is still its end.
 */
function withNote(text: string, note: string): string {
  return text.startsWith("Page: ") ? `${note}\n${text}` : `${note} ${text}`;
}

/** Waits `ms`, or throws as `signal` aborts. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const done = (): void => {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      resolve();
    };
    const stop = (): void => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", stop, { once: true });
  });
}

/** The call's options with the id it is asked by: the one it has, else one made now, the same for every time the command is asked of their Chrome. */
function keyed(options: HostCallOptions): HostCallOptions {
  return options.key === undefined ? { ...options, key: `chrome:${crypto.randomUUID()}` } : options;
}

/** What the run says of a Chrome that could not take a task asked for in it. */
const CHROME_MISSES: Readonly<Record<ChromeRefusal, ChromeMiss>> = Object.freeze({
  none: "not_connected",
  outside: "not_connected",
  unknown: "not_connected",
  // Never a launch's own choice, which no page has named: kept so every refusal maps.
  named_late: "not_connected",
  // Never a launch's own either: only a task already working in their Chrome is stopped there.
  declined: "not_connected",
  ambiguous: "several",
  other_browser: "other_browser",
});

/** A task asked for in their Chrome, which can't take it, reaching for Sylo's own browser before the person has written again (the commands spec, rule 140). */
function _heldInChrome(): CommandError {
  return new CommandError({
    code: "not_allowed",
    message: "They asked for this in their own Chrome, which can't take it now, so this task doesn't go to Sylo's own browser.",
    hint: HELD_IN_CHROME_HINT,
  });
}

/** Every place of your own browser is taken while a task in their Chrome asks for a page there (the commands spec, rule 82). */
function cloudFull(): CommandError {
  return new CommandError({
    code: "limit_reached",
    message: "Sylo's own browser has every place taken by other tasks now, so nothing opened there.",
    hint: "Go on in their Chrome, where this task works.",
  });
}

/** A box that couldn't be started, didn't come up well or can't be reached (the commands spec, rule 88). */
function unreachable(): CommandError {
  return new CommandError({
    code: "browser_unreachable",
    message: "The browser couldn't be reached, so nothing more was done.",
    hint: "Try once more; if it fails again, tell them.",
  });
}

/** A payment for a task the person asked to run in their Chrome, which went on in Sylo's own browser: nothing was paid, and the person is asked (no switch of browsers for a purchase). */
function askedForChrome(): CommandError {
  return new CommandError({
    code: "chrome_asked",
    message: "They asked for their own Chrome and this task is in Sylo's own browser, so nothing was paid.",
    hint: "Tell them in one line, and ask whether to pay in Sylo's own browser or wait for their Chrome. Never pay in Sylo's own browser on your own. If they say Sylo's own browser, start a new task there for the payment.",
  });
}

/** The account their words name, on a page of a site their words do not name: refused, nothing is typed and no saved login is asked for. */
export function notTheirAccount(): CommandError {
  return new CommandError({
    code: "invalid_flag_value",
    message: "Sylo signs in as an account they name only on a site their own words name, and this page's site isn't one.",
    hint: "Tell them in one line which site this page is on and ask them to say it if that is where they want to sign in as that account, then end your reply.",
  });
}

/** A ref from their Chrome's page, after the person stopped the task there: the task is in your own browser now, on a page it hasn't looked at. */
function leftChromePage(): CommandError {
  return new CommandError({
    code: "page_changed",
    message:
      "Chrome ended Sylo's control of their Chrome for this task, so it goes on in your own browser, and that ref was from their Chrome's page. Nothing was done.",
    hint: "Observe the page, then use a ref from it.",
  });
}

/** An address as one page of the person's is told from another: a fragment is no other page. */
function addressKey(url: string): string {
  const at = url.indexOf("#");
  return at === -1 ? url : url.slice(0, at);
}

/** Whether two addresses are pages of one site (`scopeOf`). */
function sameHost(left: string, right: string): boolean {
  try {
    const a = scopeOf(new URL(left).hostname);
    return a !== undefined && a === scopeOf(new URL(right).hostname);
  } catch {
    return false;
  }
}

/**
 * The listings of both browsers as one (rule 140): the cloud box's tabs under their names, then their Chrome's numbered on from the last of those,
 * each marked with its browser, and `(this one)` only on the current tab of the browser the task works in. `names` gives each tab's browser and the
 * name that browser knows it by, so a switch to one goes there.
 */
export function mergeTabs(
  cloud: string,
  chrome: string,
  current: Where,
): { readonly text: string; readonly names: ReadonlyMap<string, { readonly where: Where; readonly tab: string }> } {
  const names = new Map<string, { readonly where: Where; readonly tab: string }>();
  const lines = ["Tabs:"];
  const top = Math.max(0, ...readTabLines(cloud).map((tab) => Number(tab.tab.slice(1))));
  for (const [where, text, offset] of [
    ["cloud", cloud, 0],
    ["chrome", chrome, top],
  ] as const) {
    for (const tab of readTabLines(text)) {
      const name = `t${Number(tab.tab.slice(1)) + offset}`;
      names.set(name, { where, tab: tab.tab });
      lines.push(writeTabLine(tab, { name, current: where === current && tab.current, label: where === "cloud" ? "(your browser)" : "(their Chrome)" }));
    }
  }
  return { text: lines.join("\n"), names };
}

/**
 * Why an opened browser's box did not come up, in the words the person is told: a box that holds another start's secret restarted under the record of
 * it. None for any other failure.
 */
function openFailure(status: BoxStatus): { readonly failed: OpenFailure } | undefined {
  return status.state === "failed" && status.code === "wrong_start" ? { failed: "restarted" } : undefined;
}

/**
 * What a checkout read that was not done comes to: the page changed under it, the control is none, or the read is uncertain. A browser that refused is
 * named for what it said, never read as an uncertain total: it takes no checkouts (an extension of an earlier build) or acts on no such page
 * (`browser_cant`) or the person holds it now (`person`).
 */
function notRead(answer: Exclude<BrowserAnswer, { readonly outcome: "done" }>): "page_changed" | "not_control" | "uncertain" | "browser_cant" | "person" {
  if (answer.outcome !== "refused") {
    return "uncertain";
  }
  switch (answer.code) {
    case "stale_ref":
    case "changed":
      return "page_changed";
    case "wrong_kind":
      return "not_control";
    case "unsupported":
      return "browser_cant";
    case "person_active":
      return answer.detail === undefined ? "person" : "browser_cant";
    default:
      return "uncertain";
  }
}

/** What their Chrome shut a tab for, from a call it ended `failed` with the `detail` `guard_<reason>` (the browser-box spec, rule 63); none for any other answer. */
export function guardClosedBy(answer: BrowserAnswer): string | undefined {
  if (answer.outcome !== "failed" || answer.detail === undefined) {
    return undefined;
  }
  return /^guard_[a-z0-9_]{1,24}$/.test(answer.detail) ? answer.detail.slice("guard_".length) : undefined;
}

/** A page's site as its run's updates say it: the host of an `http` or `https` address, without a leading `www.`; none for anything else. */
export function siteOf(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.hostname.replace(/^www\./, "") : undefined;
  } catch {
    return undefined;
  }
}

/** Whether an address is an `https` one that parses. */
function isHttps(url: string): boolean {
  try {
    return new URL(url).protocol === "https:";
  } catch {
    return false;
  }
}

/** Whether a tab shows nothing yet: the blank tab a start leaves (browser-box spec, rule 41), or Chrome's new tab page. */
function isBlank(url: string): boolean {
  return url === "" || url === "about:blank" || url.startsWith("chrome://newtab") || url.startsWith("chrome://new-tab-page");
}

/** The most windows the chat is told of. */
const MAX_LISTED_WINDOWS = 8;

/** The tabs of `tabs_list`'s result (browser-box spec, rule 31) as their sites and titles, in its order; a tab with no address a site can be read from is left out. */
export function tabsShown(text: string): { readonly site: string; readonly title: string }[] {
  return readTabLines(text).flatMap((tab) => {
    const site = tab.title === undefined || tab.url === "" ? undefined : siteOf(tab.url);
    return site === undefined || tab.title === undefined ? [] : [{ site, title: tab.title }];
  });
}

/**
 * The windows `sylo task windows` tells a chat of: those of the tasks going in the reader's chat (`reader`, the chat of the turn or of the asking task; none is the main
 * chat), each with the task's title and its tabs. A task's title is written from what the person said in its chat, so a window of another chat's task, or of a task that
 * is not going, is left out: it reads as no window.
 */
export function windowsOfChat(
  listed: readonly { readonly runId: string; readonly tabs: string | undefined }[],
  live: readonly { readonly runId: string; readonly title: string; readonly thread?: string | undefined }[],
  reader: string | undefined,
): { readonly task: string; readonly title: string; readonly tabs: { readonly site: string; readonly title: string }[]; readonly unread?: true }[] {
  return listed.flatMap(({ runId, tabs }) => {
    const run = live.find((each) => each.runId === runId);
    if (run === undefined || run.thread !== reader) {
      return [];
    }
    return [{ task: runId, title: run.title, tabs: tabs === undefined ? [] : tabsShown(tabs), ...(tabs === undefined ? { unread: true as const } : {}) }];
  });
}

/** The address of the current tab in `tabs_list`'s result (browser-box spec, rule 31); none when no line marks one. */
export function currentTabOf(text: string): string | undefined {
  const url = readTabLines(text).find((tab) => tab.current)?.url ?? "";
  return url === "" ? undefined : url;
}

/** The tabs' addresses from `tabs_list`'s result (browser-box spec, rule 31): in its order, the current one moved last. */
export function tabsOf(text: string): string[] {
  const tabs = readTabLines(text).filter((tab) => tab.url !== "");
  return [...tabs.filter((tab) => !tab.current), ...tabs.filter((tab) => tab.current)].map((tab) => tab.url);
}

/** The page a question is read against: the site and title of the one the task last saw. */
function pageOfQuestion(memory: PageMemory): { readonly site?: string; readonly title?: string } {
  const latest = memory.seen().latest;
  const site = latest === undefined ? undefined : siteOf(latest.url);
  return { ...(site === undefined ? {} : { site }), ...(latest === undefined ? {} : { title: latest.title }) };
}
