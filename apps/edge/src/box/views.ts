// The live view on your Sylo's side (the client protocol, rules 337 to 346, and the browser-box spec, rules 48 to 55). A full device asks to
// watch a browser task and is offered a one-time session and a relay credential of its own; the view's connection at the edge's `/view` is
// joined to the box's connection for that view, which carries neko's signalling both ways, passed on unread; and the person takes the browser
// over and hands it back. Every view, its session and its credential live in this instance alone, never in storage, and go with it.
import type { BrowserAnswer, HostArg } from "@sylo/cli/context";
import type { Work } from "@sylo/loop/hosts";
import { HANDED_BACK_UNSEEN, HOLD_LAPSED_UNSEEN, OPEN_IDLE_MS, PAGE_MOVED_UNSEEN, WINDOW_CLOSES } from "@sylo/loop/runs";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { atPersonOnlyPage } from "@sylo/protocol/box/identity-pages";
import { BOX_VIEW_LINE_MINOR, VIEW_GRANT_MINOR, VIEW_PATH_PREFIX, VIEW_SHOW_MINOR, WINDOW_VIEWS_MINOR } from "@sylo/protocol/box/ops";
import { PageMoves } from "@sylo/protocol/box/page-moves";
import { linkWire, type ViewLink } from "@sylo/protocol/box/view";
import {
  type ServerFrame,
  VIEW_HANDS_MINOR,
  type ViewCloseFrame,
  type ViewControlFrame,
  type ViewEndReason,
  type ViewOfferFrame,
  type ViewOpenFrame,
  type ViewRefusedReason,
} from "@sylo/protocol/client/frames";
import type { BoxBridge } from "../box-host.ts";
import { VIEW_SUBPROTOCOL } from "../connect.ts";
import type { Log } from "../log.ts";
import { currentTabOf, REOPEN_AGAIN_MS, siteOf, tabsOf } from "./browser-tasks.ts";
import { awaySince, type ChromeSessions, type EndWhy, type GoneView, type SessionView, wireReason } from "./chrome-session.ts";
import { type Browser, CHROME_RECORD, Control, holdersOf, WINDOW_RECORD } from "./control.ts";
import type { BoxLife } from "./life.ts";
import type { RelayCredential, RelayHolder } from "./relay.ts";
import type { ChromeViewRelay } from "./view-relay.ts";

/** How long an offer's one-time session waits for its connection (the client protocol, rule 339; provisional). */
export const SESSION_MS = 60_000;
/**
 * How long a lease (a view the person holds in their own Chrome) waits with nobody attached, its phone or its Chrome away, whichever began first: rule 101's ten
 * minutes (`OPEN_IDLE_MS`), which is also how long the extension keeps an answer. Before that, no loss of a connection ends it.
 */
export const SESSION_AWAY_MS = OPEN_IDLE_MS;
/**
 * How long the person may hold a task's browser with no phone attached to it (their screen closed, the app gone) while the Chrome's link stands, before
 * control returns to the task: a minute is more than any dropped connection or backgrounded phone comes back in, and short of a task waiting ten for a
 * person who has left. The task goes on and one line in the thread says so (`HOLD_LAPSED_LINE`). A hold of the cloud box whose screen has no view of
 * its task lapses after the same minute (`#watchHold`).
 */
export const HELD_AWAY_MS = 60_000;
/** How long a view lasts at most: its viewer's relay credential's life (rule 339; provisional). */
export const VIEW_MS = 2 * 60 * 60_000;
/**
 * The line a task reads when a take-over the person pressed never reached the browser (it failed, found no window or gave no answer), then the window line: the
 * person did not hold the browser, so nothing is told as theirs (the commands spec, rule 87).
 */
export const TAKE_FAILED_UNSEEN = "The person did not get control of the browser. Observe the page to see it as it is now.";
const CLOSE_NORMAL = 1000;
const CLOSE_POLICY = 1008;
const CLOSE_ERROR = 1011;
/** How long your Sylo waits on one of its own calls for a view; `relay_set` restarts neko, which can take a while. */
const OWN_CALL_MS = 45_000;
/** What a task reads first when the person held the browser and it came back, by how it came back. */
const HAND_BACK_LINES = { person: HANDED_BACK_UNSEEN, moved: PAGE_MOVED_UNSEEN, lapsed: HOLD_LAPSED_UNSEEN } as const;

export { REOPEN_AGAIN_MS };

/** The most tasks whose last reopen is remembered. */
const MAX_REOPENED = 200;
/** The name of the browser's first window, which a task that names none works in (the browser-box spec, rule 120). */
const FIRST_WINDOW = "w1";
/** How many times a close is asked of an extension that does not say `desired` while its link stands. */
const CLOSE_TRIES = 3;
/** How long a take-over waits for the browser to give the person control: the box answers in seconds, so no answer by now is a failure, and the task goes on. */
export const TAKE_WAIT_MS = 12_000;
/** How long the take-back for a hand-over that failed is waited for: the task goes on after it, and the views of every task wait behind it. */
export const LATE_TAKE_BACK_MS = 10_000;
/**
 * How long the box's relay credential, once set, is used for the views that come (the browser-box spec, rule 48): well inside the 8 hours it
 * lives, so a view never starts on one about to lapse. A credential this instance didn't set is not trusted for it.
 */
export const RELAY_REUSE_MS = 6 * 60 * 60_000;
/** The most a credential is used at all, as a view still open may be on it: its life, the six hours and a view's two (the same bound as `BOX_RELAY_TTL_S`). */
export const RELAY_LIFE_MS = RELAY_REUSE_MS + VIEW_MS;

/** The relay credentials views stream through. */
export interface ViewRelays {
  /** A new credential for the box or for one viewer, or undefined when none can be had. */
  mint(holder: RelayHolder): Promise<RelayCredential | undefined>;
  revoke(username: string): Promise<void>;
}

/** What the views need of the browser tasks. */
export interface ViewTasks {
  /**
   * A browser task that hasn't ended: `box` when it has the box, `queued` while it waits for another, `chrome` when it works in the person's
   * own browser (its view is sealed), `elsewhere` when it does and no sealed view can be had; undefined for any other id.
   */
  state(runId: string): "box" | "queued" | "chrome" | "elsewhere" | undefined;
  /**
   * Holds the task for the person: its actions reach no box from now on (rule 341). False when it can't be held, or when `may` says no at the moment the
   * take's turn comes, after whatever the host has queued ahead of it, which may have opened a request the take would end.
   */
  takeOver(runId: string, may?: () => boolean, screen?: string): Promise<boolean>;
  /** Says again which screen holds the task, when a take was not given and another view still holds it (capability `screen_holds`); words only. */
  holdBy?(runId: string, screen: string): Promise<void>;
  /** Hands the browser back: the task resumes and reads `text`. `gave` is whether the person held it: a take-over that never reached the browser did not. */
  handBack(runId: string, text: string, gave: boolean, how?: "person" | "lapsed" | "moved"): Promise<boolean>;
  /**
   * The page the task was handed over on moved on by itself (the browser said so, content-free): the task goes on without a hand back, whether the
   * person holds the browser or only its question for them stands. False when nothing was handed over.
   */
  pageMoved?(runId: string): Promise<boolean>;
  /** When the task's page was last handed to the person (asked to take over, or taken), while it stands handed; none otherwise. */
  handedAt?(runId: string): number | undefined;
  /** Whether the person holds the task's browser now: it was taken over and not handed back, answered in words or ended (rule 341). */
  held?(runId: string): boolean;
  /** The screen the held task names as its holder (capability `screen_holds`), none when it names none; compared with a view's screen, never kept or logged. */
  heldBy?(runId: string): string | undefined;
  /** The tasks the person holds now, read once the runs are: a wake begins with no view of any of them. */
  heldRuns?(): readonly string[];
  /** Whether a request only a full device's Vault answers, a sign-in or a payment, is open for the task: a browser's hands never take it (rule 729). */
  vaultAsked?(runId: string): boolean;
  /**
   * Whether a device's sign-in was filled into the page of any task in the box. Every view streams the box's whole display, whichever task's window
   * is in front, so what a fill typed shows to a browser watching any task of the box (rule 729).
   */
  filled?(): boolean;
  /**
   * Whether a device's sign-in, a Vault fill or an emailed code, was typed into this task's page, answered whether or not it came out. In the person's own
   * Chrome the bar is the task's, not the display's: the extension streams only the view's tab (browser box spec, rule 148), so the fields and codes show
   * only to a view of this task (rule 729).
   */
  filledRun?(runId: string): boolean;
  /** Whether any view of the task is open now, as one opens or the last ends: an opened browser nobody watches closes after a while. */
  viewing?(runId: string, open: boolean): void;
  /**
   * The page the person is on names a site: the task's updates carry `site` (the client protocol, rule 504). True when it was another site than
   * the task's last; the person's own taps navigate while the task's calls are held, so nothing else would say it.
   */
  site?(runId: string, host: string): boolean;
  /** The window the run works in, which the view shows: none names the box's first one (the browser-box spec, rule 124). */
  windowOf?(runId: string, mayTake: () => boolean): Promise<{ readonly window?: string } | undefined>;
  /**
   * The task's window in the person's Chrome has no tab any more (`gone` is the window a view was for, none for the first): its page is opened again in a window of its own,
   * from what the edge recorded for the run, and the run works in the new window from now on. The window it has now; undefined when none could be opened.
   */
  reopenWindow?(runId: string, gone: string | undefined): Promise<{ readonly window?: string } | undefined>;
}

export interface ViewsParts {
  readonly box: Pick<BoxLife, "endpoint" | "viewers" | "keepRelay" | "keptRelay" | "lendRelay" | "lentRelays" | "relayRevoked" | "nextView" | "startViews">;
  readonly bridge: Pick<BoxBridge, "browser" | "ended"> & { readonly minor?: number | undefined };
  readonly relays: ViewRelays;
  /** The person's own browser: its bridge for the views' own calls, and the relay that passes a view's sealed chunks. */
  readonly chrome?: {
    readonly bridge: Pick<BoxBridge, "browser" | "ended">;
    readonly relay: ChromeViewRelay;
    connected(): boolean /** The start of the browser connection views open on now, and the link (host) it is of. */;
    start(): string | undefined;
    host(): string | undefined;
    /**
     * The signed `hands` grant of the Chrome the views open on now, base64url, which a sealed offer carries so the viewer takes the extension's key from
     * a grant it checks against its own chain (rule 766). Undefined when the edge holds none; the viewer then uses the grants it made itself.
     */
    hands?(): string | undefined;
    /** The browser-box minor of the connection the views open on now (a view under a web grant needs `VIEW_GRANT_MINOR`, rule 146). */
    minor?(): number | undefined;
  };
  readonly tasks: ViewTasks;
  /** Whether a client connection speaks `box_window_view`: it may be offered a view that is its task window's own pictures, with no relay. */
  windowViews?(socket: WebSocket): boolean;
  /** Whether a client connection speaks `view_late_session`: a view it opened may be joined by a parked connection, which presents the session as its first message. */
  speaksLate?(socket: WebSocket): boolean;
  /** Sends a frame on one client connection, written for its minor. */
  send(socket: WebSocket, frame: ServerFrame): void;
  /** Sends a frame to every client connection that has had its sync, written for its minor: the end of a lease no phone is attached to. */
  broadcast?(frame: ServerFrame): void;
  /** The Chrome `host` is told the desired state of its views and windows (`box_desired`), while its link is up: after a lease or a view ended or was attached. */
  desired?(host: string): void;
  readonly log: Log;
  failed(error: unknown): void;
  /** Whether a client connection is a browser's under a grant, not a full device's (rule 729). */
  companion?(socket: WebSocket): boolean;
  /**
   * What a browser's connection may do with the person's own Chrome (rules 287 and 766): `grant`, the signed web intent it proved, base64url, when
   * that grant says `view` (a login made before crypto objects 1.40 says none), and the minor the connection speaks, which a sealed offer's `hands`
   * needs. Undefined for a connection that is no browser's.
   */
  companionView?(socket: WebSocket): { readonly grant: string | undefined; readonly minor: number } | undefined;
  /** How long a take-over waits for the browser to give control (`TAKE_WAIT_MS` when absent). */
  readonly takeWaitMs?: number;
  /** How long a lease waits with nobody attached (`SESSION_AWAY_MS` when absent). */
  readonly sessionAwayMs?: number;
  /** How long a lease the person holds waits with no phone attached while the Chrome's link stands (`HELD_AWAY_MS` when absent). */
  readonly heldAwayMs?: number;
  /**
   * The session record of each paired Chrome, in the object's storage: its views, who holds each (the leases), their shapes, and since when their phone or Chrome
   * is away. Absent, the views of a Chrome live in memory alone and none is a lease: each ends with its phone or its link.
   */
  readonly sessions?: ChromeSessions;
  /** The clock, random bytes and timers, which a test may give; the runtime's when absent. */
  now?(): number;
  random?(bytes: number): Uint8Array;
  /** Runs `run` after `ms`; what it returns cancels it. */
  later?(ms: number, run: () => void): () => void;
}

/**
 * The codes a refused view carries on the wire (a value token, rule 338): a client shows one it does not know as a refusal, so each reason of the
 * person's own Chrome has its own and the log tells them apart by `why`.
 */
export type ViewRefusal = "not_found" | "unavailable" | "device_required" | "no_window" | "chrome_offline" | "chrome_refused";
type Refuse = (code: ViewRefusal, why: string, reason?: ViewRefusedReason) => void;

/** How often the page the person is on is read while they hold a task's browser, so the task's header names the site they are on. */
export const PAGE_EVERY_MS = 3_000;
/** How often the cloud box's tabs are read for a move while its page is handed to the person (with the page's own settling, a task goes on within a few seconds). */
export const MOVES_EVERY_MS = 1_500;

const RUNTIME = Object.freeze({
  now: (): number => Date.now(),
  random: (bytes: number): Uint8Array => crypto.getRandomValues(new Uint8Array(bytes)),
  later: (ms: number, run: () => void): (() => void) => {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  },
});

/** The size of a message from a socket: the bytes of a binary one, the characters of a text one. */
function sizeOf(data: string | ArrayBuffer): number {
  return typeof data === "string" ? data.length : data.byteLength;
}

/** `WebSocket.OPEN`. */
const WS_OPEN = 1;

/** How many messages the box's connection for a view keeps for a viewer that has not joined yet: neko says a few at the start of its signalling. */
const EARLY_MESSAGES = 64;

/** How long a view's connection that opened before its offer waits for the `join` that presents its session (capability `view_late_session`). */
export const PARK_MS = 10_000;

/** How many such connections an account may have parked at once. */
export const PARKED_MAX = 2;

/** The longest `join` frame read: a type and a 43-character session fit in far less. */
const JOIN_MAX = 256;

/** And how many bytes of them (a text message counted as its length): the box's pages are untrusted, and this object's memory is shared with the account's other connections. */
const EARLY_BYTES = 256 * 1024;

interface View {
  readonly id: string;
  readonly runId: string;
  /** The client connection that opened it, the only one that controls or closes it (rule 341). */
  readonly opener: WebSocket;
  /**
   * The screen that opened it (capability `screen_holds`): the opener's own, or one made for its connection. It names the holder in the task's updates and is words
   * only: never logged, never sent to the box, and read by nothing that decides who controls.
   */
  readonly screen: string;
  /** The one-time session, until a connection takes it or it lapses (rule 340). */
  session: string | undefined;
  readonly expires: number;
  /** The viewer's own relay credential, which the view's end revokes; none for a sealed view of the person's own browser. */
  readonly relay: string | undefined;
  /** Whether the view is of a task in the person's own browser: sealed, with no relay and no neko. */
  readonly chrome: boolean;
  /** For a view of the person's own Chrome, the connection it was opened on and the Chrome (its link's host) that connection is of: only that Chrome's return serves or ends it. */
  readonly home?: string;
  readonly host?: string;
  /** The window the view shows; none is the box's first (or the Chrome's first) window. A view of the person's Chrome follows its run to a window opened again (`windowChanged`). */
  window?: string | undefined;
  /** Which record of control the view's hold is in (control.ts): `chrome`, `box`, or `box:<window>` for a box that holds control per window. */
  browser: Browser;
  /** Whether it is a window view: the box serves it from the task window's own tab, with no relay, and it is never brought to the front of the display. */
  readonly screencast?: true;
  /** The viewer's connection and the box's for this view, joined both ways while both are open. */
  viewer: WebSocket | undefined;
  box: WebSocket | undefined;
  /**
   * For a view in the cloud box: the edge's connection to the box for it, begun when the view was offered so that it is open by the time the viewer's own
   * connection arrives (`reach`), and what the box said on it before a viewer was there to be told. Undefined once the viewer's connection took it.
   */
  reaching?: Promise<WebSocket | null> | undefined;
  /** For a view in the cloud box: when it was offered (the clock's), for the log's milliseconds from the offer to the box's answer and to the viewer's join. */
  offeredAt?: number;
  early?: (string | ArrayBuffer)[] | undefined;
  readonly timers: (() => void)[];
  /** The order viewers joined in, 0 until one has: the last view to join is the one shown on the display (rule 159). */
  joined: number;
  /** For a sealed view: whether the viewing device offered `VIEW_LINK_SUBPROTOCOL`, so it takes the notes of a pause and a resume (`browserAway`). */
  linked: boolean;
  /** For a view of the person's own Chrome that ended: whether the person held the browser from it, for the end's last step (`#leaseChanged`). */
  held?: boolean;
}

/**
 * Why a view ends: rule 343's reasons, or `gone` when the connection that opened it closed, which is told nothing; and the two reasons of the person's own Chrome
 * (`window_gone`: its tab or window closed, `chrome_exit`: the Chrome or its worker exited), which `wireReason` writes as the client protocol has them.
 */
type EndReason = ViewEndReason | "gone" | "window_gone" | "chrome_exit";

/** The reason a view's end is kept under in the session record. */
function whyOf(reason: EndReason): EndWhy {
  switch (reason) {
    case "closed":
    case "gone":
      return "person";
    case "expired":
      return "expired";
    case "window_gone":
      return "window_gone";
    case "chrome_exit":
      return "chrome_exit";
    default:
      return "task_ended";
  }
}

/** The reason a view of the record ends for, from why the session ended it. */
function reasonOf(why: EndWhy): EndReason {
  switch (why) {
    case "window_gone":
    case "chrome_exit":
    case "expired":
      return why;
    case "person":
      return "closed";
    default:
      return "ended";
  }
}

/** The reason the device is told, written for the client protocol this build has. */
function toldOf(reason: EndReason): ViewEndReason | undefined {
  if (reason === "gone") {
    return undefined;
  }
  return reason === "window_gone" || reason === "chrome_exit" ? wireReason(reason) : reason;
}

/**
 * A hand-over to the person, from the moment its frame arrives: queued behind other view work, waiting for the task, or out in the box. Withdrawn by
 * `stop`, and whether the box is called to take control back then (not for a stopping box).
 */
interface Giving {
  readonly view: View;
  readonly stop: AbortController;
  inBox: boolean;
  /** When its frame arrived, for how long it queued before the box was asked. */
  readonly at: number;
}

/**
 * What the extension answered that was no success, told to the device: its refusal (its code says why in the log). No answer, or a failed one, is `chrome_offline` only
 * when the link is down by now; a Chrome that is linked and busy or failed the call is `unavailable`, which the device asks again for, and never "Chrome is away".
 */
function refuseAnswer(refuse: Refuse, answer: { readonly outcome: string; readonly code?: string }, linked: boolean): void {
  if (answer.outcome === "refused") {
    refuse("chrome_refused", `extension_${answer.code}`);
  } else {
    refuse(linked ? "unavailable" : "chrome_offline", `extension_${answer.outcome}`);
  }
}

/** What the person's hold of a task's browser did, counted for the one line that ends it: only numbers, never a page. */
interface Hold {
  readonly at: number;
  reads: number;
  failed: number;
  changed: number;
}

/** Whether the extension's answer to a view is a refusal that the task's page opened again answers: `not_found` (the window has no tab), or any refusal after it was opened again. */
function refused(answer: { readonly outcome: string; readonly code?: string }, reopened: boolean): boolean {
  return answer.outcome === "refused" && (reopened || answer.code === "not_found");
}

/** The relay a viewer is offered, none for a window view. */
function iceOf(relay: RelayCredential | undefined): ViewOfferFrame["ice"] {
  return relay === undefined ? [] : [{ urls: [...relay.urls], username: relay.username, credential: relay.credential }];
}

/** The record a view of the box is held in: its window's (the box's first window when it names none), from a box that holds control per window, else the box's one. */
function boxRecord(window: string | undefined, minor: number | undefined): Browser {
  return (minor ?? 0) >= WINDOW_VIEWS_MINOR ? `${WINDOW_RECORD}${window ?? FIRST_WINDOW}` : "box";
}

export class BoxViews {
  readonly #parts: ViewsParts;
  readonly #time: Required<Pick<ViewsParts, "now" | "random" | "later">>;
  /** The screen made for each connection that opened a view without naming one: the same for every view of the connection, another for another connection. */
  readonly #minted = new WeakMap<WebSocket, string>();
  /** The attachments: a view a device opened or was offered again, with its connections. A lease of the record outlives its attachment. */
  readonly #views = new Map<string, View>();
  /** When each task's page was last opened again for a view (`#reopen`); memory alone. */
  readonly #reopened = new Map<string, number>();
  /** Who holds the box's browser and the person's own, and the tasks taken over (control.ts has the table of what each event does). */
  readonly #book = new Control();
  /** How many viewers have joined, for the order they did. */
  #joins = 0;
  /** The view connections that opened before their offer and have not joined, or are joining: bounded per account, and each closes 1008 if it does not join in time. */
  readonly #parked = new Set<WebSocket>();
  /** The start whose views an earlier instance of this object may have left open in the box were closed, once per start. */
  #cleaned: string | undefined;
  /** View ops one at a time, never inside the frames' own order: a `relay_set` may hold one for seconds. */
  #queue: Promise<unknown> = Promise.resolve();
  #ownCalls = 0;
  /**
   * The hand-overs to the person that have arrived and not finished, queued ones too, withdrawn when they hand back or its view ends first: a
   * take-back never waits behind one (rule 17). A queued one withdrawn does nothing when its turn comes.
   */
  readonly #giving = new Set<Giving>();
  /** The reads of the page the person is on, one per view that holds a task's browser: each one's stop. */
  readonly #pageReads = new Map<string, () => void>();
  /** The cloud box's pages handed to the person that are watched for a move, by run: the same wake the person's Chrome sends (`page_moved`), read here as the box is Sylo's own. */
  readonly #moveWatches = new Map<string, () => void>();
  /** The detectors of the page moves of those windows, by run: they hold only addresses' origin and path, compared and dropped. */
  readonly #moveSensors = new Map<string, PageMoves>();
  /** The tasks whose browser the box did give the person and that have not been handed back: only these are handed back as held by them. */
  readonly #given = new Set<string>();
  /** The tasks whose hold is being ended because the page they were handed moved on by itself: their hand back is told as that. */
  readonly #moved = new Set<string>();
  /** The holds of the person now under way, by view. */
  readonly #holds = new Map<string, Hold>();
  /** The browser views of the cloud box it did not confirm closing, which stay until it does: the next fill asks again before it types. */
  readonly #unclosed = new Map<string, View>();
  /** The `view_close` calls in flight, which a fill waits for as it does for those it starts itself. */
  readonly #closing = new Set<{ readonly view: View; readonly done: Promise<BrowserAnswer> }>();
  /** The one lease timer: it runs when the earliest lease nobody is attached to is due to lapse. */
  #leaseTimer: (() => void) | undefined;
  /** The leases that lapsed with a phone still attached, whose end waits its turn in the line: the timer is not set for them again meanwhile. */
  readonly #lapsing = new Set<string>();
  /** The held tasks no screen drives, by run, each with the timer that hands it back when its screen does not come back (`#watchHold`). */
  readonly #unwatched = new Map<string, () => void>();
  /** The box's relay credential this instance set, and when: it is used again for the views that come, until the box stops or it is old. */
  #relaySet: { readonly username: string; readonly at: number } | undefined;

  /** The viewers' credentials this instance minted and has not tried to revoke, or is revoking now: any other the box's record names was left behind. */
  readonly #lent = new Set<string>();

  constructor(parts: ViewsParts) {
    this.#parts = parts;
    this.#time = { now: parts.now ?? RUNTIME.now, random: parts.random ?? RUNTIME.random, later: parts.later ?? RUNTIME.later };
    this.#woke();
  }

  /**
   * A woken object has no attachment: every phone's view connection went with the instance before it. A lease waits for its phone from now (or from when it went, if
   * the record says so) and lapses after the session's ten minutes; a view nobody holds has no lease to keep and ends, and the desired state no longer lists it.
   */
  #woke(): void {
    const sessions = this.#parts.sessions;
    const now = this.#time.now();
    for (const host of sessions?.hosts() ?? []) {
      for (const [id, view] of Object.entries(sessions?.get(host)?.views ?? {})) {
        if (view.holder === "person") {
          sessions?.phoneAway(host, id, now);
        } else {
          sessions?.end(host, id, "person", now);
        }
      }
    }
    this.#armLease();
  }

  /** Whether a viewer is connected now: the person is around while they watch, and the box stays up. */
  get watching(): boolean {
    return this.#connected() > 0;
  }

  /**
   * A `view_open` (rule 338), answered on its connection alone with an offer or a refusal; `view_control` (rule 341); or
   * `view_close` (rule 343). Returns at once: they are handled one at a time, in the order they came.
   */
  receive(socket: WebSocket, frame: ViewOpenFrame | ViewControlFrame | ViewCloseFrame): void {
    if (frame.type === "view_close" || (frame.type === "view_control" && !frame.take)) {
      this.#stopGiving((view) => view.id === frame.view && view.opener === socket);
    }
    // A hand-over is withdrawable from now on, not only once the box has it: it may wait behind other view work or the task first.
    const asked = frame.type === "view_control" && frame.take ? this.#views.get(frame.view) : undefined;
    const giving: Giving | undefined =
      asked !== undefined && asked.opener === socket ? { view: asked, stop: new AbortController(), inBox: true, at: this.#time.now() } : undefined;
    if (giving !== undefined) {
      this.#giving.add(giving);
    }
    void this.#serially(async () => {
      if (frame.type === "view_open") {
        await this.#open(socket, frame);
        return;
      }
      if (this.#closesDetached(socket, frame)) {
        return;
      }
      const view = this.#opened(socket, frame.view);
      if (view === undefined) {
        return;
      }
      if (frame.type === "view_close") {
        await this.#end(view, "closed");
      } else {
        await (frame.take ? this.#take(view, giving) : this.#giveBack(view));
      }
    }).finally(() => {
      if (giving !== undefined) {
        this.#giving.delete(giving);
      }
    });
  }

  /**
   * A client connection closed: every view it opened ends, with nothing sent (rule 343); queued, so one it was being offered ends too. A view the person holds in their
   * own Chrome does not end: the phone only detaches from its lease, and the lease waits for it (or lapses after the session's ten minutes, `#lapse`).
   */
  closed(socket: WebSocket): void {
    this.#stopGiving((view) => view.opener === socket);
    void this.#serially(async () => {
      for (const view of [...this.#views.values()].filter((each) => each.opener === socket)) {
        if (this.#leased(view)) {
          this.#detach(view, true);
        } else {
          await this.#end(view, "gone");
        }
      }
    });
  }

  /** Whether the view is a lease: the person holds the browser from it in their own Chrome, from a full device, as the session record says. */
  #leased(view: View): boolean {
    return (
      view.chrome &&
      view.host !== undefined &&
      this.#parts.companion?.(view.opener) !== true &&
      this.#parts.sessions?.get(view.host)?.views[view.id]?.holder === "person"
    );
  }

  /**
   * The phone detaches from a lease: the view's connection closes and the relay's join goes, and with `whole` (the device's own connection closed) the attachment goes
   * too. Nothing ends and nothing is asked of the Chrome: the record says since when no phone is attached, and the lease waits for one.
   */
  #detach(view: View, whole: boolean): void {
    if (this.#views.get(view.id) !== view || view.host === undefined) {
      return;
    }
    const joined = view.viewer !== undefined;
    this.#parts.chrome?.relay.leave(view.id);
    shut(view.viewer, CLOSE_NORMAL);
    view.viewer = undefined;
    if (whole) {
      this.#views.delete(view.id);
      for (const cancel of view.timers) {
        cancel();
      }
      if (this.#viewsOf(view.runId) === 0) {
        this.#parts.tasks.viewing?.(view.runId, false);
      }
    }
    if (joined) {
      this.#viewersChanged();
    }
    this.#parts.sessions?.phoneAway(view.host, view.id, this.#time.now());
    this.#parts.log("box.view", { step: "detached", side: whole ? "phone" : "viewer" });
    this.#armLease();
    // The Chrome is told no phone is attached: it sends no pictures of the view meanwhile.
    this.#desired(view.host);
  }

  /** A lease no phone is attached to, closed or handed back by the person's device as it comes back, before it asks for the view again (`#closeLease`). */
  #closesDetached(socket: WebSocket, frame: ViewControlFrame | ViewCloseFrame): boolean {
    const gives = frame.type === "view_close" || !frame.take;
    return gives && !this.#views.has(frame.view) && this.#closeLease(frame.view, socket);
  }

  /** The person closes or hands back a lease no phone of theirs is attached to (a device that came back sends it before it asks again): the lease is over. */
  #closeLease(id: string, socket: WebSocket): boolean {
    const lease = this.#parts.sessions?.viewOf(id);
    if (lease === undefined || this.#parts.companion?.(socket) === true) {
      return false;
    }
    this.#parts.send(socket, { type: "view_end", view: id, reason: "closed" });
    this.#leaseOver(lease.host, id, lease.view, "closed", false);
    return true;
  }

  /**
   * A view of the record with no attachment ends (it lapsed, its task ended, the Chrome said its tab is gone, the person closed it from elsewhere): the record forgets
   * it, the device that was shown it is told on any of its connections (it has none of its own for it now, and ignores what it does not hold), and the lease's end is
   * written to the book and the run's hold (`#leaseChanged`).
   */
  #leaseOver(host: string, id: string, lease: SessionView, reason: EndReason, broadcast = true): void {
    this.#parts.sessions?.end(host, id, whyOf(reason), this.#time.now());
    const told = toldOf(reason);
    if (broadcast && told !== undefined) {
      this.#parts.broadcast?.({ type: "view_end", view: id, reason: told });
    }
    this.#parts.log("box.view", { step: "ended", reason, views: this.#views.size, attached: false });
    this.#closeAsked(host, id);
    void this.#serially(() => this.#leaseChanged(host, lease.runId, { id, held: lease.holder === "person", why: whyOf(reason) }));
  }

  /**
   * An extension that does not say `desired` is told no state, so a view of it that ended here is closed by call while its link stands (idempotent: it answers not_found
   * for one it no longer has). One that says it is told what it should have, which closes it.
   */
  #closeAsked(host: string, id: string): void {
    const chrome = this.#parts.chrome;
    if (this.#parts.sessions?.desires(host) !== false || chrome?.connected() !== true || chrome.host() !== host) {
      return;
    }
    void this.#closeTried(host, id);
  }

  /** The close is asked again while the answer is lost or refused for another reason (a view the extension no longer has is closed), a few times, while its link stands. */
  async #closeTried(host: string, id: string): Promise<void> {
    for (let tried = 0; tried < CLOSE_TRIES; tried++) {
      const answer = await this.#own("view_close", { view: id }, true);
      const closed = answer.outcome === "done" || (answer.outcome === "refused" && answer.code === "not_found");
      const chrome = this.#parts.chrome;
      if (closed || chrome?.connected() !== true || chrome.host() !== host) {
        return;
      }
    }
  }

  /**
   * The one place the run's hold and the book of the person's Chrome are written from the lease, after any change to it (opened, attached, its holder written, ended),
   * and the Chrome is told what it should have. A run with a lease is held, and the book names its view (an object that restarted learns it here). A held lease that
   * ended for any reason but its task's end hands the task back in words, once (`#handBackLapsed`); nothing else ends or keeps a hold.
   */
  async #leaseChanged(host: string | undefined, runId: string, ended?: { readonly id: string; readonly held: boolean; readonly why: EndWhy }): Promise<void> {
    const lease = this.#parts.sessions?.leaseOf(runId);
    if (lease !== undefined) {
      this.#bookLease(runId, lease);
      this.#given.add(runId);
    } else if (ended !== undefined) {
      this.#bookEnded(ended.id);
      if (ended.held && ended.why !== "task_ended") {
        await this.#handBackLapsed(runId, ended.why === "expired" ? "lapsed" : ended.why);
      }
    }
    this.#desired(host);
  }

  /** The book names the lease's view as the holder of its window (in a Chrome that holds per window; in one that doesn't, every window is the one record). */
  #bookLease(runId: string, lease: { readonly id: string; readonly view: SessionView }): void {
    const browser = lease.view.window === undefined ? "chrome" : `${CHROME_RECORD}${lease.view.window}`;
    if (this.#book.holder(browser) !== lease.id) {
      this.#book.hold(runId, browser);
      this.#book.learn({
        browser,
        call: "person",
        view: lease.id,
        answer: { outcome: "done", text: JSON.stringify({ view: lease.id, holder: lease.id }) },
        older: false,
      });
    }
  }

  /** A lease ended: the book has no view of it holding any window of the person's Chrome. */
  #bookEnded(id: string): void {
    for (const browser of this.#book.browsers().filter((each) => each === "chrome" || each.startsWith(CHROME_RECORD))) {
      if (this.#book.holder(browser) === id) {
        this.#book.learn({ browser, call: "close", view: id, answer: { outcome: "refused", code: "not_found" }, older: false });
      }
    }
  }

  /** The Chrome `host` is told what it should have, while its link is up. */
  #desired(host: string | undefined): void {
    if (host !== undefined) {
      this.#parts.desired?.(host);
    }
  }

  /** How long a lease waits with nobody attached to it: the session's ten minutes. */
  #leaseMs(): number {
    return this.#parts.sessionAwayMs ?? SESSION_AWAY_MS;
  }

  /**
   * When a lease nobody is attached to lapses, and since when it counts: the session's ten minutes from whichever of the phone and the Chrome went away
   * first; but a lease the person holds, whose phone is gone while the Chrome's link stands, lapses after a minute (`HELD_AWAY_MS`). None while someone is attached.
   */
  #lapseOf(lease: SessionView): { readonly since: number; readonly ms: number } | undefined {
    // (a person who left a hand-over the task asked for is not told gone after a minute: they are most likely in another app for a code it needs, and nothing at the edge tells a
    // screen that is gone from one that is in the background. The early lapse is for a hold they began themselves; this one waits the session's ten minutes, and the explicit
    // close of a viewer, which is told as that, hands the browser back at once)
    if (
      lease.holder === "person" &&
      lease.phoneAway !== undefined &&
      lease.chromeAway === undefined &&
      this.#parts.tasks.handedAt?.(lease.runId) === undefined
    ) {
      return { since: lease.phoneAway, ms: Math.min(this.#parts.heldAwayMs ?? HELD_AWAY_MS, this.#leaseMs()) };
    }
    const since = awaySince(lease);
    return since === undefined ? undefined : { since, ms: this.#leaseMs() };
  }

  /** The one lease timer, set for the earliest lease due to lapse (phone or Chrome away, whichever began first, plus the session's ten minutes). */
  #armLease(): void {
    this.#leaseTimer?.();
    this.#leaseTimer = undefined;
    const sessions = this.#parts.sessions;
    if (sessions === undefined) {
      return;
    }
    const leases = sessions.hosts().flatMap((host) => Object.entries(sessions.get(host)?.views ?? {}));
    for (const id of this.#lapsing) {
      if (!leases.some(([each]) => each === id)) {
        this.#lapsing.delete(id);
      }
    }
    const dues = leases.flatMap(([id, view]) => {
      const lapse = this.#lapseOf(view);
      return lapse === undefined || this.#lapsing.has(id) ? [] : [lapse.since + lapse.ms];
    });
    if (dues.length === 0) {
      return;
    }
    this.#leaseTimer = this.#time.later(Math.max(0, Math.min(...dues) - this.#time.now()), () => {
      this.#leaseTimer = undefined;
      this.#lapse();
    });
  }

  /**
   * The leases nobody has attached to for the session's ten minutes end as expired, in the line (`#lapsed`): by the lease's id, whatever attachment it has by then, so a
   * device that attached in between does not keep it alive.
   */
  #lapse(): void {
    const sessions = this.#parts.sessions;
    const now = this.#time.now();
    for (const host of sessions?.hosts() ?? []) {
      for (const [id, lease] of Object.entries(sessions?.get(host)?.views ?? {})) {
        const lapse = this.#lapseOf(lease);
        if (lapse === undefined || now - lapse.since < lapse.ms || this.#lapsing.has(id)) {
          continue;
        }
        if (!this.#views.has(id)) {
          // (no attachment: over now, so a device that asks next is offered a new view and not the one that lapsed)
          this.#leaseOver(host, id, lease, "expired");
          continue;
        }
        this.#lapsing.add(id);
        this.#stopGiving((each) => each.id === id);
        void this.#serially(() => this.#lapsed(host, id));
      }
    }
    this.#armLease();
  }

  /** The lease `id` is over if it is still unattended past the session's ten minutes when its turn comes: its attachment, if it has one, ends with it. */
  async #lapsed(host: string, id: string): Promise<void> {
    this.#lapsing.delete(id);
    const lease = this.#parts.sessions?.get(host)?.views[id];
    const lapse = lease === undefined ? undefined : this.#lapseOf(lease);
    if (lease !== undefined && lapse !== undefined && this.#time.now() - lapse.since >= lapse.ms) {
      const view = this.#views.get(id);
      if (view === undefined) {
        this.#leaseOver(host, id, lease, "expired");
      } else {
        await this.#end(view, "expired");
      }
    }
    this.#armLease();
  }

  /**
   * The runs were read after a wake (or read again): every view of the cloud box went with the instance before, so each task held then is a hold no screen drives
   * until its screen opens a view of it again (`#watchHold`). Idempotent.
   */
  holdsKnown(): void {
    for (const runId of this.#parts.tasks.heldRuns?.() ?? []) {
      this.#watchHold(runId);
    }
  }

  /**
   * The one place a hold no screen drives lapses (rule 343). A held task with no lease of the person's Chrome (that one lapses by its own record, `#lapseOf`), no
   * open view that may hold its browser and no open view from the screen the run names as its holder (any view of it, for a hold that names none) is handed back
   * once it has stood so for `HELD_AWAY_MS`, or the session's ten minutes for a hand-over the task asked for (the person may be in another app for a code), the
   * same rule and the same words as a lease that lapsed (`#handBackLapsed`). Read again whenever a view of the task opens or ends and when the timer runs: the
   * holder's screen coming back keeps the hold, and a view of another screen neither keeps it nor moves the time on. The screen is only compared, never kept here.
   */
  #watchHold(runId: string): void {
    if (!this.#undriven(runId)) {
      this.#unwatched.get(runId)?.();
      this.#unwatched.delete(runId);
      return;
    }
    if (this.#unwatched.has(runId)) {
      return;
    }
    const lease = this.#leaseMs();
    const ms = this.#parts.tasks.handedAt?.(runId) === undefined ? Math.min(this.#parts.heldAwayMs ?? HELD_AWAY_MS, lease) : lease;
    const cancel = this.#time.later(ms, () => {
      this.#unwatched.delete(runId);
      void this.#serially(async () => {
        if (this.#undriven(runId)) {
          await this.#handBackLapsed(runId, "lapsed");
        }
      });
    });
    this.#unwatched.set(runId, cancel);
  }

  /** Whether the task is held with no screen to drive it: no lease, no open view that may hold its browser, none from the screen that holds it. */
  #undriven(runId: string): boolean {
    const tasks = this.#parts.tasks;
    if (tasks.held?.(runId) !== true || this.#parts.sessions?.leaseOf(runId) !== undefined || this.#holderOfRun(runId) !== undefined) {
      return false;
    }
    const by = tasks.heldBy?.(runId);
    return ![...this.#views.values()].some((view) => view.runId === runId && (by === undefined || view.screen === by));
  }

  /** Whether the Chrome a view of it was served on is linked now, under the same worker. */
  #linked(view: View): boolean {
    const chrome = this.#parts.chrome;
    return chrome?.connected() === true && chrome.host() === view.host && chrome.start() === view.home;
  }

  /** The run of a view the book may name: an attachment's, else its lease's (a phone that detached leaves the book naming the lease). */
  #runOfView(id: string): string | undefined {
    return this.#views.get(id)?.runId ?? this.#parts.sessions?.viewOf(id)?.view.runId;
  }

  /** A browser task ended, stopped from a view or otherwise: its views and leases end, and the box's control comes back with them (rule 344). */
  taskEnded(runId: string): void {
    this.#book.forget(runId);
    this.#given.delete(runId);
    this.#moveWatches.get(runId)?.();
    this.#stopGiving((view) => view.runId === runId);
    void this.#serially(async () => {
      await this.#endAll((view) => view.runId === runId, "ended");
      const sessions = this.#parts.sessions;
      for (const host of sessions?.hosts() ?? []) {
        for (const [id, lease] of Object.entries(sessions?.get(host)?.views ?? {})) {
          if (lease.runId === runId && !this.#views.has(id)) {
            this.#leaseOver(host, id, lease, "ended");
          }
        }
      }
    });
  }

  /**
   * A device's sign-in is about to be filled into the page of the task `runId`. Every view of the cloud's box streams the box's whole display, so each
   * view a browser opened of the box ends and is closed there, whichever task it is of; a later `view_open` of the box by a browser is refused
   * (rule 729). In the person's own Chrome only the views of that task's tab can show the fill (browser box spec, rule 148), so a browser's views of
   * that task end and are closed in the extension, and a later `view_open` of it by a browser is refused. Resolves once the box or the extension has
   * answered each close, which is what removes its stream, and says whether it did: the fill is not sent otherwise. A device's views go on.
   * It does not wait for the views' queue, whatever view work is in flight.
   */
  async closeBrowserViews(runId: string): Promise<boolean> {
    const browsers = (view: View): boolean => this.#parts.companion?.(view.opener) === true && (!view.chrome || view.runId === runId);
    this.#stopGiving(browsers);
    const closing = [...this.#views.values()].filter(browsers);
    // a close already under way (a browser's own, an expiry) is waited for too: it is a stream still up until the box answers
    const underway = [...this.#closing].filter((each) => browsers(each.view)).map(async (each) => closedIn(await each.done));
    // one the box did not confirm before is asked again: it may still stream, and a fill must not be typed onto it
    const asking = new Set([...this.#closing].map((each) => each.view.id));
    const again = [...this.#unclosed.values()]
      .filter((view) => !asking.has(view.id) && !this.#views.has(view.id) && browsers(view))
      .map((view) => this.#closeInBox(view, false));
    const sure = await Promise.all([...closing.map((view) => this.#drop(view, "ended")), ...underway, ...again]);
    // what the end leaves to do (the front window, the held browser, the viewer's credential) follows on the queue, after what is in flight
    void this.#serially(async () => {
      for (const view of closing) {
        await this.#settleEnd(view, "ended");
      }
    });
    return sure.every((each) => each !== false);
  }

  /** The person answered a task whose browser they held in words (rule 343): the box's control comes back to your Sylo, and a lease of it no phone is attached to ends. */
  released(runId: string): void {
    this.#book.forget(runId);
    this.#stopGiving((view) => view.runId === runId);
    void this.#serially(async () => {
      const endpoint = this.#parts.box.endpoint();
      if (endpoint !== undefined) {
        await this.#clean(endpoint.start);
      }
      // read after the cleaning, which waits for the box: a hand-over withdrawn meanwhile has ended with its answer
      const holder = this.#holderOfRun(runId);
      if (holder !== undefined && (endpoint !== undefined || holder.chrome)) {
        await this.#takeBack(holder);
        this.#parts.log("box.view", { step: "control", control: "sylo", by: "words" });
      }
      const lease = this.#parts.sessions?.leaseOf(runId);
      if (lease !== undefined && !this.#views.has(lease.id)) {
        this.#leaseOver(lease.host, lease.id, lease.view, "closed");
      }
    });
  }

  /** The box parks or went: every view ends, with no call to a box that's going. */
  boxStopping(): Promise<void> {
    this.#stopGiving((view) => !view.chrome, { inBox: false });
    return this.#serially(async () => {
      await this.#endAll((view) => !view.chrome, "ended", false);
      this.#book.reset("box");
    });
  }

  /**
   * The browser connection with this `start` (of the Chrome `host`) stopped standing (it closed, a newer connection of the browser replaced it, or the link went
   * silent). The views of the record under that start are away from now (`chromeAway`), whoever is attached and in whatever order the phone's connections go: each
   * waits for the same worker to be admitted again (`browserBack`), or lapses after the session's ten minutes. A viewing device that takes `view_link` is told `away`.
   * A view with no record to wait in (an extension that keeps no views through a drop, `keeps` false) ends as `expired`, with no call to a browser that is not
   * there, and with `final` the link is over for good and every view of it ends so.
   */
  browserAway(start: string, final = false, keeps = false, _session = false): Promise<void> {
    const mine = (view: View): boolean => view.chrome && view.home === start;
    const sessions = this.#parts.sessions;
    const host = sessions?.hosts().find((each) => sessions.get(each)?.start === start);
    // (a phone joined that does not take the notes of a pause would show a picture that stopped with no word: its view ends as expired, as it always did)
    const waits = (view: View): boolean =>
      !final &&
      keeps &&
      host !== undefined &&
      view.host === host &&
      sessions?.get(host)?.views[view.id] !== undefined &&
      (view.viewer === undefined || view.linked);
    this.#stopGiving((view) => mine(view), { inBox: false });
    if (!final && keeps && host !== undefined) {
      sessions?.chromeAway(host, start, this.#time.now());
      for (const view of this.#views.values()) {
        if (mine(view) && waits(view)) {
          this.#note(view, "away");
        }
      }
      this.#armLease();
    }
    return this.#serially(async () => {
      await this.#endAll((view) => mine(view) && !waits(view), "expired", false);
      if (final) {
        this.#settleChromeBook();
      }
    });
  }

  /** Whether a view is open on the browser connection with this `start`, served and not away: that connection is held to the link's silence rule (`MacLink`). */
  viewing(start: string): boolean {
    return [...this.#views.values()].some(
      (view) => view.chrome && view.home === start && view.host !== undefined && this.#parts.sessions?.get(view.host)?.views[view.id]?.chromeAway === undefined,
    );
  }

  /** Whether a view of the task `runId` waits for its Chrome to come back. */
  awayFor(runId: string): boolean {
    const sessions = this.#parts.sessions;
    return (sessions?.hosts() ?? []).some((host) =>
      Object.values(sessions?.get(host)?.views ?? {}).some((view) => view.runId === runId && view.chromeAway !== undefined),
    );
  }

  /**
   * The Chrome `host` was admitted on a connection with this `start`, and its record was decided (`MacLink`, which told the extension the whole desired state). The
   * views the record kept are served again: each attached device is told `back` and does the sealed handshake anew on the same view. The views the admission ended
   * (`gone`: a new worker, or views the extension no longer lists) end, told to their device whether it is attached or not, and a hold of one is handed back. An
   * attachment of that Chrome the record no longer has ends too. The views of another Chrome are not touched.
   */
  browserBack(host: string, start: string, gone: readonly GoneView[] = [], listed: readonly string[] = []): Promise<void> {
    const sessions = this.#parts.sessions;
    const record = sessions?.get(host);
    // (a view an extension lists that the record lacks is nobody's: one told no desired state is asked to close it; the others are told the state that omits it)
    for (const id of listed.filter((each) => record?.views[each] === undefined)) {
      this.#closeAsked(host, id);
    }
    const mine = [...this.#views.values()].filter((view) => view.chrome && view.host === host);
    const back = mine.filter((view) => record?.start === start && view.home === start && record.views[view.id] !== undefined);
    const away = back.filter((view) => record?.views[view.id]?.chromeAway !== undefined);
    sessions?.chromeAway(host, start, undefined);
    for (const view of away) {
      this.#note(view, "back");
    }
    const stranded = mine.filter((view) => !back.includes(view));
    this.#stopGiving((view) => stranded.includes(view), { inBox: false });
    const why = new Map(gone.map((each) => [each.id, each.why]));
    for (const each of gone) {
      const attached = this.#views.get(each.id);
      if (attached === undefined) {
        this.#leaseOver(host, each.id, each.view, reasonOf(each.why));
      } else if (each.view.holder === "person") {
        attached.held = true;
      }
    }
    this.#armLease();
    return this.#serially(async () => {
      for (const view of stranded) {
        await this.#end(view, reasonOf(why.get(view.id) ?? "expired"), false);
      }
      this.#settleChromeBook();
    });
  }

  /**
   * The browser (its connection with this `start`) says it ended the sealed view `id` itself: a sealed message would not open (no tab event ends a view). The extension
   * has already stopped the picture, so the view ends here with no call to it, attached or not, and a hold of it is handed back. It ends `expired` while its run goes on
   * (the phone asks again), `window_gone` only for a run with no window that could not be opened again. A view of another connection, or one this edge no longer has,
   * is let alone.
   */
  async browserEnded(host: string, start: string, id: string): Promise<void> {
    const view = this.#views.get(id);
    if (view === undefined) {
      const record = this.#parts.sessions?.get(host);
      const lease = record?.views[id];
      if (record?.start === start && lease !== undefined) {
        this.#leaseOver(host, id, lease, this.#parts.tasks.state(lease.runId) === "chrome" ? "expired" : "window_gone");
      }
      return;
    }
    if (!view.chrome || view.home !== start || view.host !== host) {
      return;
    }
    this.#stopGiving((each) => each === view, { inBox: false });
    // The view ended on the extension's side (its sealed channel failed): the extension has no tab event that ends a view. A run that goes on has a window, and the
    // phone asks again for it (`expired`). Only a run with no window to show, whose page could not be opened again, is told `window_gone`; not for a view the person holds.
    let reason: EndReason = "expired";
    if (this.#parts.tasks.state(view.runId) === "chrome" && (await this.#windowOf(view.runId)) === undefined) {
      const reopened = this.#parts.tasks.held?.(view.runId) === true ? undefined : await this.#reopen(view.runId, view.window, "window_gone");
      reason = reopened === undefined ? "window_gone" : "expired";
    }
    await this.#serially(async () => {
      await this.#end(view, reason, false);
      this.#settleChromeBook();
    });
  }

  /** The viewing device is told the browser link behind its sealed view paused or came back; a connection that is gone is told nothing. */
  #note(view: View, link: ViewLink): void {
    try {
      view.viewer?.send(linkWire(link));
    } catch {
      // Closed: its close detaches it.
    }
    this.#parts.log("box.view", { step: "link", link });
  }

  /** With no view or lease of the person's own browser left, what the book held of it goes: its tasks are forgotten, no call made. */
  #settleChromeBook(): void {
    const sessions = this.#parts.sessions;
    const leases = (sessions?.hosts() ?? []).some((host) => Object.values(sessions?.get(host)?.views ?? {}).some((view) => view.holder === "person"));
    if (!leases && ![...this.#views.values()].some((view) => view.chrome)) {
      this.#book.reset("chrome");
    }
  }

  /**
   * The one check a view's session passes, whether it came in the upgrade (`connect`) or as the first frame of a connection that opened before its offer
   * (`park`): the first connection that presents it before it lapses takes it, once. A view of the person's own Chrome is taken by `connect` alone, and a
   * parked connection joins only a view opened by a connection that speaks `view_late_session`; both are checked before the session is taken.
   */
  #claim(session: string | null, cloudOnly: boolean): View | undefined {
    const now = this.#time.now();
    const view = session === null ? undefined : [...this.#views.values()].find((each) => each.session !== undefined && each.session === session);
    if (view === undefined || now >= view.expires || (cloudOnly && view.chrome)) {
      this.#parts.log("box.view", { step: "refused", code: "session" });
      return undefined;
    }
    if (cloudOnly && this.#parts.speaksLate?.(view.opener) !== true) {
      this.#parts.log("box.view", { step: "refused", code: "late" });
      return undefined;
    }
    view.session = undefined;
    return view;
  }

  /**
   * A view's connection, as the edge hands it over with the one-time session it presented (rule 340): the first before the session lapses
   * opens the view, joined to the box's connection for it; any other is answered, then closed with 1008 before anything passes on it.
   */
  async connect(session: string | null, link = false): Promise<Response> {
    const view = this.#claim(session, false);
    if (view === undefined) {
      return answered(CLOSE_POLICY);
    }
    if (view.chrome) {
      view.linked = link;
      return this.#joinChrome(view);
    }
    const { 0: client, 1: server } = new WebSocketPair();
    server.accept();
    // A binary message passes as the bytes it is, never as a Blob, which a send would write as text.
    server.binaryType = "arraybuffer";
    const side = await this.#joinCloud(view, server);
    if (side === null) {
      shut(server, CLOSE_ERROR);
    } else {
      this.#forward(server, side);
    }
    return new Response(null, { status: 101, webSocket: client, headers: { "sec-websocket-protocol": VIEW_SUBPROTOCOL } });
  }

  /**
   * A view's connection that opened before its offer (capability `view_late_session`): answered `sylo.view` at once and parked, passing nothing, until its first
   * message, `{"type":"join","session":...}`, presents the offer's session to the same check `connect` makes, which also refuses a view that a connection speaking
   * no `view_late_session` opened. It may open before any client connection of the account is open (it is made with the chat's on the way back); it is refused at
   * the upgrade only when two are parked already, and closed 1008 if no join comes in `PARK_MS`, if the session is wrong, taken or lapsed, if the view's opener
   * does not speak the capability, or if the first message is anything else. What the viewer sends while the join waits for the box is held, in order, and
   * passed on once it has.
   */
  park(): Response {
    if (this.#parked.size >= PARKED_MAX) {
      this.#parts.log("box.view", { step: "refused", code: "parked" });
      return new Response("This account has its view connections parked already\n", { status: 403 });
    }
    const { 0: client, 1: server } = new WebSocketPair();
    server.accept();
    server.binaryType = "arraybuffer";
    this.#parked.add(server);
    this.#parts.log("box.view", { step: "parked", parked: this.#parked.size });
    let phase: "waiting" | "joining" | "joined" = "waiting";
    const held: (string | ArrayBuffer)[] = [];
    let heldBytes = 0;
    let stop = (): void => undefined;
    // The place is free the moment the socket is over, whoever ended it: a close this object makes frees it at once and does not wait for the viewer's own close.
    const gone = (): void => {
      stop();
      this.#parked.delete(server);
    };
    const refuse = (code: number): void => {
      gone();
      shut(server, code);
    };
    stop = this.#time.later(PARK_MS, () => {
      if (phase === "waiting") {
        this.#parts.log("box.view", { step: "refused", code: "unjoined" });
        refuse(CLOSE_POLICY);
      }
    });
    server.addEventListener("close", gone);
    server.addEventListener("error", gone);
    server.addEventListener("message", (event) => {
      if (phase === "joined") {
        return;
      }
      if (phase === "joining") {
        // the box's side is being reached: what the viewer says meanwhile waits for it, bounded as the box's early messages are
        if (held.length < EARLY_MESSAGES && heldBytes + sizeOf(event.data) <= EARLY_BYTES) {
          heldBytes += sizeOf(event.data);
          held.push(event.data);
        } else {
          refuse(CLOSE_POLICY);
        }
        return;
      }
      phase = "joining";
      stop();
      const session = joinedSession(event.data);
      const view = session === undefined ? undefined : this.#claim(session, true);
      if (view === undefined) {
        refuse(CLOSE_POLICY);
        return;
      }
      void this.#joinCloud(view, server).then((side) => {
        this.#parked.delete(server);
        if (side === null) {
          refuse(CLOSE_ERROR);
          return;
        }
        phase = "joined";
        this.#forward(server, side);
        for (const message of held.splice(0)) {
          pass(side, message);
        }
      });
    });
    return new Response(null, { status: 101, webSocket: client, headers: { "sec-websocket-protocol": VIEW_SUBPROTOCOL } });
  }

  /** What a viewer's connection sends goes on to the box's side, both ways as it comes: neko's signalling, which this object never reads. */
  #forward(viewer: WebSocket, box: WebSocket): void {
    viewer.addEventListener("message", (event) => pass(box, event.data));
  }

  /**
   * Joins a viewer's connection `server` to the box's side of a claimed cloud view; the box's side, or null when the box would not take it or the view ended
   * meanwhile (the view then ends too and the caller closes `server`). What the box said before the viewer came is passed to it first, in its order.
   */
  async #joinCloud(view: View, server: WebSocket): Promise<WebSocket | null> {
    // The view that joins is the one being looked at: its window is brought to the front while the box's connection for it is made, so the stream
    // never starts on another task's window that a later view opened (browser-box spec, rule 159). The join does not wait for it: the box does one
    // call at a time, so it may queue behind the task's own, and the first frame comes a while after the join.
    if (view.screencast !== true) {
      void this.#show(view);
    }
    const reaching = view.reaching ?? this.#reach(view);
    view.reaching = undefined;
    let boxSide = await reaching;
    if (boxSide !== null && boxSide.readyState !== WS_OPEN) {
      // The box's connection closed before the viewer came (the box restarted, neko let go): one is made now, as it was before this one was begun early.
      view.box = undefined;
      view.early = undefined;
      boxSide = await this.#reach(view);
    }
    if (boxSide === null || this.#views.get(view.id) !== view || server.readyState !== WS_OPEN) {
      shut(boxSide ?? undefined, CLOSE_NORMAL);
      this.#endSoon(view, "ended");
      this.#parts.log("box.view", { step: "refused", code: "box" });
      return null;
    }
    view.viewer = server;
    view.box = boxSide;
    this.#joins += 1;
    view.joined = this.#joins;
    for (const message of view.early?.splice(0) ?? []) {
      pass(server, message);
    }
    view.early = undefined;
    const left = (): void => {
      if (view.viewer === server) {
        view.viewer = undefined;
        view.box = undefined;
        this.#viewersChanged();
        this.#parts.log("box.view", { step: "left", viewers: this.#connected() });
        // The display shows what the last viewer to join is looking at, not the window this one was on.
        // (a view that ended meanwhile has fronted already, as its end does)
        void this.#serially(async () => (this.#views.get(view.id) === view && view.screencast !== true ? this.#front() : undefined));
      }
      shut(server, CLOSE_NORMAL);
      shut(boxSide, CLOSE_NORMAL);
    };
    for (const socket of [server, boxSide]) {
      socket.addEventListener("close", left);
      socket.addEventListener("error", left);
    }
    this.#viewersChanged();
    this.#parts.log("box.view", {
      step: "joined",
      viewers: this.#connected(),
      ...(view.offeredAt === undefined ? {} : { ms: this.#time.now() - view.offeredAt }),
    });
    return boxSide;
  }

  /**
   * The edge's connection to the box for a view of the cloud box, accepted and holding what the box says until the viewer's connection is joined to it; null when
   * the box would not take it, or the view ended meanwhile.
   */
  async #reach(view: View): Promise<WebSocket | null> {
    let side: WebSocket | null = null;
    try {
      const response = await this.#parts.box.endpoint()?.upgrade(`${VIEW_PATH_PREFIX}${view.id}`);
      side = response?.status === 101 ? response.webSocket : null;
    } catch (error) {
      this.#parts.failed(error);
    }
    if (side === null) {
      return null;
    }
    side.accept();
    // A binary message passes as the bytes it is, never as a Blob, which a send would write as text.
    side.binaryType = "arraybuffer";
    if (this.#views.get(view.id) !== view) {
      shut(side, CLOSE_NORMAL);
      return null;
    }
    // (the box side answered: with `joined`, how long after the offer each came, to tell the edge's share of the way to the first frame from the phone's)
    this.#parts.log("box.view", { step: "reached", ...(view.offeredAt === undefined ? {} : { ms: this.#time.now() - view.offeredAt }) });
    const early: (string | ArrayBuffer)[] = [];
    let kept = 0;
    view.box = side;
    view.early = early;
    side.addEventListener("message", (event) => {
      const to = view.box === side ? view.viewer : undefined;
      if (to !== undefined) {
        pass(to, event.data);
      } else if (early.length < EARLY_MESSAGES && kept + sizeOf(event.data) <= EARLY_BYTES) {
        kept += sizeOf(event.data);
        early.push(event.data);
      } else {
        // More than a signalling exchange says before anyone is there, in messages or in bytes: it is not kept half, the box's connection is made again
        // when the viewer comes.
        early.length = 0;
        shut(side, CLOSE_NORMAL);
      }
    });
    return side;
  }

  /** The view's window comes to the front of the box's display (`view_show`); a refusal (the person holds the browser, an older box) changes nothing. */
  async #show(view: View): Promise<void> {
    // a box of an older minor doesn't have the op and keeps the old order (rule 159)
    if ((this.#parts.bridge.minor ?? 0) < VIEW_SHOW_MINOR) {
      this.#parts.log("box.view", { step: "shown", outcome: "old_box" });
      return;
    }
    const answer = await this.#own("view_show", { view: view.id });
    this.#parts.log("box.view", {
      step: "shown",
      outcome: answer.outcome,
      ...(answer.outcome === "refused" ? { code: answer.code } : {}),
    });
  }

  /** The window of the view the last viewer to join is on comes to the front again, as one that was in front has gone or lost its viewer (rule 159). */
  async #front(): Promise<void> {
    const last = [...this.#views.values()]
      .filter((view) => !view.chrome && view.screencast !== true && view.viewer !== undefined)
      .reduce<View | undefined>((best, view) => (best === undefined || view.joined > best.joined ? view : best), undefined);
    if (last !== undefined) {
      await this.#show(last);
    }
  }

  // A sealed view: the viewer's connection is joined to the extension's link, which carries chunks of ciphertext both ways. A lease is joined whether or not its Chrome is
  // linked now: its device is told `away` once joined, and `back` when the same worker is admitted again.
  #joinChrome(view: View): Response {
    const relay = this.#parts.chrome?.relay;
    const { 0: client, 1: server } = new WebSocketPair();
    server.accept();
    const kept = view.host !== undefined && this.#parts.sessions?.get(view.host)?.views[view.id] !== undefined;
    if (
      relay === undefined ||
      (!kept && !this.#linked(view)) ||
      this.#views.get(view.id) !== view ||
      view.home === undefined ||
      !relay.join(view.id, server, view.home)
    ) {
      this.#endSoon(view, "ended");
      this.#parts.log("box.view", { step: "refused", code: "box" });
      shut(server, CLOSE_ERROR);
      return new Response(null, { status: 101, webSocket: client, headers: { "sec-websocket-protocol": VIEW_SUBPROTOCOL } });
    }
    view.viewer = server;
    if (view.host !== undefined) {
      this.#parts.sessions?.phoneAway(view.host, view.id, undefined);
      this.#armLease();
      this.#desired(view.host);
    }
    const left = (): void => {
      if (view.viewer === server) {
        view.viewer = undefined;
        this.#viewersChanged();
        this.#parts.log("box.view", { step: "left", viewers: this.#connected() });
        // Nothing sealed can be taken up again with a one-time key: a view the person does not hold ends with its viewer, and is closed in the Chrome. A lease only
        // detaches: the phone asks for the view again (`view_open`) and is offered the same one.
        this.#stopGiving((each) => each === view);
        void this.#serially(async () => {
          if (this.#views.get(view.id) !== view) {
            return;
          }
          if (this.#leased(view)) {
            this.#detach(view, false);
          } else {
            await this.#end(view, "ended");
          }
        });
      }
    };
    server.addEventListener("close", left);
    server.addEventListener("error", left);
    this.#viewersChanged();
    this.#parts.log("box.view", { step: "joined", viewers: this.#connected(), sealed: true });
    // A view offered again (after the object restarted, or after its phone was away) is told nothing of a link that stands: its device does the first handshake of a new
    // connection, which the extension takes as the next message, and `back` would make it handshake once more. A link that is away is said once.
    if (!this.#linked(view)) {
      this.#note(view, "away");
    }
    return new Response(null, { status: 101, webSocket: client, headers: { "sec-websocket-protocol": VIEW_SUBPROTOCOL } });
  }

  #serially(task: () => Promise<void>): Promise<void> {
    const run = this.#queue.then(task).catch((error: unknown) => this.#parts.failed(error));
    this.#queue = run;
    return run;
  }

  /** The view `id` names if `socket` opened it; otherwise that view's end, as for one that ended (rule 341). */
  #opened(socket: WebSocket, id: string): View | undefined {
    const view = this.#views.get(id);
    if (view?.opener === socket) {
      return view;
    }
    this.#parts.send(socket, { type: "view_end", view: id, reason: "ended" });
    return undefined;
  }

  /**
   * The task's page in their Chrome is opened again, once within `REOPEN_AGAIN_MS` (a press, the view it asks for again after it ended at once, and a second press just
   * after never reopen it twice): the tasks open it where the edge recorded it and bind the run to the new window. The window it has now; undefined when it was reopened
   * a moment ago, or could not be.
   */
  async #reopen(runId: string, gone: string | undefined, cause: "not_found" | "window_gone"): Promise<{ readonly window?: string } | undefined> {
    const reopen = this.#parts.tasks.reopenWindow;
    const now = this.#time.now();
    const last = this.#reopened.get(runId);
    if (reopen === undefined || (last !== undefined && now - last < REOPEN_AGAIN_MS)) {
      this.#parts.log("box.view", { step: "reopen", cause, outcome: reopen === undefined ? "none" : "again" });
      return undefined;
    }
    // (noted before it is asked: a press that comes meanwhile does not reopen it a second time)
    this.#reopened.delete(runId);
    this.#reopened.set(runId, now);
    if (this.#reopened.size > MAX_REOPENED) {
      this.#reopened.delete(this.#reopened.keys().next().value as string);
    }
    const window = await reopen.call(this.#parts.tasks, runId, gone);
    this.#parts.log("box.view", { step: "reopen", cause, outcome: window === undefined ? "failed" : "done" });
    return window;
  }

  /** The window a run's view shows; none when the run has none to show, as one that has ended. */
  async #windowOf(runId: string): Promise<{ readonly window?: string } | undefined> {
    const windowOf = this.#parts.tasks.windowOf;
    // The run may have queued for the browser since the view was asked for: a queued run is given no window (it has no use for one).
    return windowOf === undefined ? {} : await windowOf(runId, () => this.#parts.tasks.state(runId) === "box");
  }

  /**
   * Whether a browser under a grant may not watch the box: a sign-in a device answered is filled into a page of the box, and a view streams the whole
   * display, so the codes and fields would show on a browser's screen whichever task it asked for (rule 729). A full device is never barred.
   */
  #barred(socket: WebSocket): boolean {
    return this.#parts.companion?.(socket) === true && this.#parts.tasks.filled?.() === true;
  }

  /** Whether a browser may not watch the person's own Chrome for the run: a sign-in a device answered was typed into its page (rule 729). */
  #barredChrome(runId: string): boolean {
    return this.#parts.tasks.filledRun?.(runId) === true;
  }

  async #open(socket: WebSocket, frame: ViewOpenFrame): Promise<void> {
    const refuse: Refuse = (code, why, reason): void => {
      this.#parts.send(socket, { type: "view_refused", requestId: frame.requestId, code, ...(reason === undefined ? {} : { reason }) });
      this.#parts.log("box.view", { step: "refused", code, why });
    };
    const task = this.#parts.tasks.state(frame.runId);
    if (task === undefined) {
      refuse("not_found", "task");
      return;
    }
    if (task === "chrome") {
      // A browser holds no `hands` grant and no device key: it watches the person's own Chrome only under its web grant when a full device wrote `view`
      // into it (crypto objects rule 287), and with a connection of the minor that carries the extension's grant in the offer (rule 766).
      let grant: string | undefined;
      if (this.#parts.companion?.(socket) === true) {
        // a sign-in typed into this task's page shows its fields and codes in the view of its tab (rule 729)
        if (this.#barredChrome(frame.runId)) {
          refuse("device_required", "chrome_fill", "fill");
          return;
        }
        const web = this.#parts.companionView?.(socket);
        if (web?.grant === undefined) {
          refuse("device_required", "chrome_no_view", "no_view");
          return;
        }
        if (web.minor < VIEW_HANDS_MINOR) {
          refuse("device_required", "chrome_old_client");
          return;
        }
        grant = web.grant;
      }
      await this.#openChrome(socket, frame, refuse, grant);
      return;
    }
    if (this.#barred(socket)) {
      refuse("device_required", "fill");
      return;
    }
    await this.#openBox(socket, frame, task, refuse);
  }

  // A task in the cloud box: the viewer's credential, the box's relay and the view in the box, made together. To a connection that speaks `box_window_view`, and
  // from a box that serves them (minor 36), a task's window is a window view instead: the box sends that window's own pictures, so there is no relay and no
  // credential (change `window-views`). A task that names no window works in the box's home window, which the box names in its answer (the first window is not always `w1`).
  async #openBox(socket: WebSocket, frame: ViewOpenFrame, task: "queued" | "elsewhere" | "box", refuse: Refuse): Promise<void> {
    const endpoint = this.#parts.box.endpoint();
    if (task === "queued" || task === "elsewhere" || endpoint === undefined) {
      refuse("unavailable", "box");
      return;
    }
    await this.#clean(endpoint.start);
    const at = this.#time.now();
    const mayScreencast = this.#windowViews(socket);
    const window = mayScreencast ? await this.#windowOf(frame.runId) : undefined;
    await this.#offerBox(socket, frame, refuse, at, mayScreencast, window);
  }

  /** `window` is known already for a connection that may be shown a window view, and looked for here, after the box's relay, for the rest. */
  async #offerBox(
    socket: WebSocket,
    frame: ViewOpenFrame,
    refuse: Refuse,
    at: number,
    looked: boolean,
    known: { readonly window?: string } | undefined,
  ): Promise<void> {
    let window = known;
    // A window view for a connection that may be shown one, whose task has a window (one that names none works in the box's home window).
    const screencast = looked && window !== undefined;
    // The viewer's credential is made while the box's relay is set and the view opened in the box: neither waits on the other.
    const minting = screencast ? undefined : this.#mint("viewer");
    // The box's relay and the task's window do not depend on each other: both are looked for at once. A window that fails after the relay was refused is let
    // go of quietly; one that fails otherwise throws where it is awaited below, as it did when it was asked for there.
    const looking = looked ? Promise.resolve(known) : this.#windowOf(frame.runId);
    looking.catch(() => undefined);
    let id: string | undefined;
    let opened = false;
    let handed = false;
    try {
      if (!(screencast || (await this.#boxRelay()))) {
        refuse("unavailable", "relay");
        return;
      }
      id = this.#parts.box.nextView();
      window = await looking;
      const answer = id !== undefined && window !== undefined ? await this.#openInBox(id, window, screencast) : undefined;
      opened = answer !== undefined;
      const relay = await minting;
      const noRelay = relay === undefined && !screencast;
      if (id === undefined || answer === undefined || noRelay) {
        refuse("unavailable", noRelay ? "relay" : "box");
        return;
      }
      const view = this.#boxView({
        id,
        socket,
        screen: this.#screenOf(socket, frame),
        runId: frame.runId,
        window: window?.window,
        held: answer.window,
        relay: relay?.username,
        screencast,
      });
      // A sign-in filled while the view was being made: the offer, which carries the one-time session, is not sent (rule 729).
      if (this.#barred(socket)) {
        refuse("device_required", "fill");
        return;
      }
      handed = true;
      // The view's connection to the box is begun as the offer goes: the viewer's own connection takes a good part of a second to arrive, and the box answers
      // this one meanwhile (the viewer joins it, instead of the edge making it only then).
      // (a throw that `reach` does not catch itself ends as no connection, and the join makes its own)
      view.offeredAt = this.#time.now();
      view.reaching = this.#reach(view).catch(() => null);
      this.#announce(socket, frame, view, at, iceOf(relay));
    } finally {
      if (!handed) {
        // Whatever went wrong, even a throw: the credential is revoked, and a view opened in the box with none to offer is closed there.
        await this.#undoOpen(await minting, id, opened);
      }
    }
  }

  /** Whether a view opened by this connection is a window view: it speaks `box_window_view` and the box serves them (minor 36). */
  #windowViews(socket: WebSocket): boolean {
    return this.#parts.windowViews?.(socket) === true && (this.#parts.bridge.minor ?? 0) >= WINDOW_VIEWS_MINOR;
  }

  /** The view is opened in the box, as a window view (`screencast`) or a relayed one: the window it is on as the box names it (from minor 36), none when it did not open. */
  async #openInBox(id: string, window: { readonly window?: string }, screencast: boolean): Promise<{ readonly window?: string } | undefined> {
    const answer = await this.#own("view_open", { view: id, ...window, ...(screencast ? { screencast: true as const } : {}) });
    if (answer.outcome !== "done") {
      return undefined;
    }
    try {
      const named: unknown = (JSON.parse(answer.text) as { window?: unknown }).window;
      return typeof named === "string" ? { window: named } : {};
    } catch {
      return {};
    }
  }

  /** The screen a view opened by `socket` is: the one the frame names, else one made for the connection (an older client's hold is still a named screen, and not any other). */
  #screenOf(socket: WebSocket, frame: ViewOpenFrame): string {
    if (frame.screen !== undefined) {
      return frame.screen;
    }
    let minted = this.#minted.get(socket);
    if (minted === undefined) {
      minted = encodeBase64url(this.#time.random(16));
      this.#minted.set(socket, minted);
    }
    return minted;
  }

  /** A view of the cloud box, offered now: of a window of a box that holds control per window it is held in that window's record. */
  #boxView(of: {
    readonly id: string;
    readonly socket: WebSocket;
    readonly screen: string;
    readonly runId: string;
    readonly window: string | undefined;
    /** The window the box says the view is on: the record its hold is kept in. */
    readonly held: string | undefined;
    readonly relay: string | undefined;
    readonly screencast: boolean;
  }): View {
    return {
      id: of.id,
      runId: of.runId,
      opener: of.socket,
      screen: of.screen,
      session: encodeBase64url(this.#time.random(32)),
      // The session lapses a minute after the offer: not from when the open began, as setting the box's relay can take a good part of that.
      expires: this.#time.now() + SESSION_MS,
      relay: of.relay,
      chrome: false,
      browser: boxRecord(of.held ?? of.window, this.#parts.bridge.minor),
      ...(of.window === undefined ? {} : { window: of.window }),
      ...(of.screencast ? { screencast: true as const } : {}),
      viewer: undefined,
      box: undefined,
      timers: [],
      joined: 0,
      linked: false,
    };
  }

  /** A view that did not come through: the viewer's credential is revoked, and a view opened in the box is closed there. */
  async #undoOpen(relay: { readonly username: string } | undefined, id: string | undefined, opened: boolean): Promise<void> {
    if (relay !== undefined) {
      await this.#revoke(relay.username);
    }
    if (id !== undefined && opened) {
      await this.#own("view_close", { view: id });
    }
  }

  // A task in the person's own browser: its view is sealed end to end, so there is no relay credential and no neko, only the extension's link.
  async #openChrome(socket: WebSocket, frame: ViewOpenFrame, refuse: Refuse, grant?: string): Promise<void> {
    const chrome = this.#parts.chrome;
    this.#lapse();
    // The person's lease on the task is offered again to the full device that asks, whether or not its Chrome is linked now.
    const lease = grant === undefined && chrome !== undefined ? this.#parts.sessions?.leaseOf(frame.runId) : undefined;
    if (lease !== undefined && (await this.#reattach(socket, frame, lease))) {
      return;
    }
    if (chrome === undefined || !chrome.connected()) {
      refuse("chrome_offline", "no_link");
      return;
    }
    // An extension that cannot read a web grant (box minor below 25) would answer nothing to a browser's offer: it is turned down now, and the browser
    // says the extension needs updating.
    if (grant !== undefined && (chrome.minor?.() ?? 0) < VIEW_GRANT_MINOR) {
      refuse("chrome_refused", "extension_old");
      return;
    }
    await this.#openChromeView(socket, frame, refuse, chrome, grant);
  }

  /** A new view of the task in the person's Chrome: written into the record, then opened by the extension, then offered. */
  async #openChromeView(
    socket: WebSocket,
    frame: ViewOpenFrame,
    refuse: Refuse,
    chrome: NonNullable<ViewsParts["chrome"]>,
    grant: string | undefined,
    reopened = false,
  ): Promise<void> {
    const at = this.#time.now();
    const id = `c${encodeBase64url(this.#time.random(12))}`;
    const window = await this.#windowOf(frame.runId);
    if (window === undefined) {
      refuse("no_window", "no_window");
      return;
    }
    // The view belongs to the Chrome it is opened on: its chunks pass to and from that connection alone, whatever else is linked.
    const [start, host] = [chrome.start(), chrome.host()];
    if (start === undefined || host === undefined) {
      refuse("chrome_offline", "no_start");
      return;
    }
    // A view past what the record keeps would be released by a blip of the link: it is not opened.
    const sessions = this.#parts.sessions;
    if (sessions?.full(host) === true) {
      refuse("unavailable", "views_full");
      return;
    }
    const shape = this.#shapeOf(frame, host);
    const shaped = shape === undefined ? {} : { shape };
    // (written before it is asked: a desired state told meanwhile lists it, so the Chrome does not close the view it is opening)
    sessions?.openView(host, id, {
      runId: frame.runId,
      ...(window.window === undefined ? {} : { window: window.window }),
      holder: "sylo",
      ...(grant === undefined ? {} : { viaGrant: true as const }),
      ...shaped,
    });
    const opened = await this.#own("view_open", { view: id, run: frame.runId, ...window, ...(grant === undefined ? {} : { grant }), ...shaped }, true);
    if (opened.outcome !== "done") {
      // The extension turned the view down (its code says why in the log), or it did not answer.
      sessions?.end(host, id, "refused", this.#time.now());
      if (await this.#turnedDown(frame, refuse, opened, window.window, reopened)) {
        await this.#openChromeView(socket, frame, refuse, chrome, grant, true);
      } else if (!refused(opened, reopened)) {
        refuseAnswer(refuse, opened, chrome.connected());
      }
      return;
    }
    const view = this.#chromeView({
      id,
      socket,
      screen: this.#screenOf(socket, frame),
      runId: frame.runId,
      home: start,
      host,
      window: window.window,
      expires: at + SESSION_MS,
    });
    // A sign-in typed while the extension was opening the view: the offer, which carries the one-time session, is not sent, and the view is closed (rule 729).
    if (grant !== undefined && this.#barredChrome(frame.runId)) {
      sessions?.end(host, id, "refused", this.#time.now());
      await this.#closeInBox(view, false);
      refuse("device_required", "chrome_fill", "fill");
      return;
    }
    this.#announce(socket, frame, view, at, [], chrome.hands?.());
  }

  /**
   * The extension turned down a view of the task's window. `not_found` says the window has no tab any more: its page is opened again, once (`#reopen`), and true is
   * answered so the view is asked for in the window it has now. A view turned down after that, or a page that could not be opened again, ends with a refusal of its
   * own (`chrome_refused`, which the phone words as a page it could not open), never the screen it had. False for any other answer, which `refuseAnswer` tells.
   */
  async #turnedDown(
    frame: ViewOpenFrame,
    refuse: Refuse,
    opened: { readonly outcome: string; readonly code?: string },
    gone: string | undefined,
    reopened: boolean,
  ): Promise<boolean> {
    if (!refused(opened, reopened)) {
      return false;
    }
    if (reopened) {
      refuse("chrome_refused", `reopen_${opened.code}`);
      return false;
    }
    if ((await this.#reopen(frame.runId, gone, "not_found")) === undefined) {
      refuse("chrome_refused", "reopen_failed");
      return false;
    }
    return true;
  }

  /**
   * The lease `id` of `runId` follows the run to `window`: the record names the new window (a hold in it with it), the extension's view of it is pointed at the new window
   * by a `view_open` of the same view and run, and the book names the view as the holder of the new window. False when the extension could not be told (its link is away, or it
   * turned the view down): nothing is changed then, and the caller ends the lease.
   */
  async #moveLease(host: string, id: string, runId: string, window: { readonly window?: string }): Promise<boolean> {
    const sessions = this.#parts.sessions;
    const lease = sessions?.get(host)?.views[id];
    const chrome = this.#parts.chrome;
    if (sessions === undefined || lease === undefined || chrome?.connected() !== true || chrome.host() !== host) {
      return false;
    }
    const before = lease.window;
    // (the record first: a desired state told meanwhile lists the view on the window the extension is moving it to)
    sessions.moveView(host, id, window.window);
    const moved = await this.#own("view_open", { view: id, run: runId, ...window }, true);
    if (moved.outcome !== "done") {
      sessions.moveView(host, id, before);
      return false;
    }
    const view = this.#views.get(id);
    if (view !== undefined) {
      this.#bookEnded(id);
      view.window = window.window;
      view.browser = window.window === undefined ? "chrome" : `${CHROME_RECORD}${window.window}`;
    }
    this.#parts.log("box.view", { step: "moved", holder: lease.holder });
    await this.#leaseChanged(host, runId);
    return true;
  }

  /**
   * The run works in another window now: its window was opened again (the one place that changes it, `BrowserTasks`). A view the person holds goes with the run to the new
   * window, hold and all, its picture the new window's from then on (`#moveLease`); every other view of the run ends `expired`, which the phone asks again for at once and
   * gets a view of the new window. A hold that could not be moved ends with its view.
   */
  async windowChanged(runId: string): Promise<void> {
    const sessions = this.#parts.sessions;
    const now = sessions === undefined ? undefined : await this.#windowOf(runId);
    if (sessions === undefined || now === undefined) {
      return;
    }
    await this.#serially(async () => {
      for (const host of sessions.hosts()) {
        for (const [id, lease] of Object.entries(sessions.get(host)?.views ?? {})) {
          if (lease.runId === runId && lease.window !== now.window) {
            await this.#follow(host, id, lease, now);
          }
        }
      }
      this.#settleChromeBook();
    });
  }

  /** One lease of a run whose window changed: a hold goes along if the extension takes the move; anything else ends `expired`. */
  async #follow(host: string, id: string, lease: SessionView, now: { readonly window?: string }): Promise<void> {
    if (lease.holder === "person" && (await this.#moveLease(host, id, lease.runId, now))) {
      return;
    }
    const view = this.#views.get(id);
    if (view === undefined) {
      this.#leaseOver(host, id, lease, "expired");
    } else {
      await this.#end(view, "expired");
    }
  }

  /**
   * The phone attaches to the person's lease on the task again: the same view, with a one-time session of its own, offered whether or not the Chrome is linked now
   * (its device is told `away` once joined). An attachment still there (the old phone's connections have not closed at the edge yet) gives way to the device that asks.
   * A lease that shows another window than the task works in now goes with the task (`#moveLease`); false when it could not, and it ends: the task gets a view of its own.
   */
  async #reattach(
    socket: WebSocket,
    frame: ViewOpenFrame,
    lease: { readonly host: string; readonly id: string; readonly view: SessionView },
  ): Promise<boolean> {
    const sessions = this.#parts.sessions;
    const chrome = this.#parts.chrome;
    const record = sessions?.get(lease.host);
    if (sessions === undefined || chrome === undefined || record === undefined) {
      return false;
    }
    const window = this.#parts.tasks.windowOf === undefined ? undefined : await this.#windowOf(frame.runId);
    if (window !== undefined && window.window !== lease.view.window) {
      // The run works in another window than the lease was made on (a window opened again, which the lease did not hear of): the lease, and the person's hold in it, go
      // with the run. Only a lease the extension could not be told of ends (`expired`), and the task gets a view of its own.
      if (!(await this.#moveLease(lease.host, lease.id, frame.runId, window))) {
        this.#leaseOver(lease.host, lease.id, lease.view, "expired");
        return false;
      }
    }
    const old = this.#views.get(lease.id);
    if (old !== undefined) {
      // One phone holds the lease at a time. A device that asks while another's attachment stands takes it over, and the one it displaces is told the view is closed
      // there (before its connection to the view closes, so it reads that word and does not ask again): never left to ask again and take it back.
      if (old.opener !== socket) {
        this.#parts.send(old.opener, { type: "view_end", view: lease.id, reason: "closed" });
      }
      this.#detach(old, true);
    }
    const now = this.#time.now();
    sessions.shape(lease.host, lease.id, this.#shapeOf(frame, lease.host));
    // (the lease is attached when its device joins the view, not when it is offered: an offer nobody answers keeps nothing alive, `#joinChrome`)
    const view = this.#chromeView({
      id: lease.id,
      socket,
      screen: this.#screenOf(socket, frame),
      runId: frame.runId,
      home: record.start,
      host: lease.host,
      window: window === undefined ? lease.view.window : window.window,
      expires: now + SESSION_MS,
    });
    this.#parts.log("box.view", { step: "resumed", holder: lease.view.holder, link: this.#linked(view) ? "up" : "away" });
    this.#announce(socket, frame, view, now, [], chrome.hands?.());
    this.#armLease();
    await this.#leaseChanged(lease.host, frame.runId);
    return true;
  }

  /** A view of the person's own Chrome, with a session of its own and nobody watching yet. */
  #chromeView(of: {
    readonly id: string;
    readonly socket: WebSocket;
    readonly screen: string;
    readonly runId: string;
    readonly home: string;
    readonly host: string;
    readonly window: string | undefined;
    readonly expires: number;
  }): View {
    return {
      id: of.id,
      runId: of.runId,
      opener: of.socket,
      screen: of.screen,
      session: encodeBase64url(this.#time.random(32)),
      expires: of.expires,
      relay: undefined,
      chrome: true,
      browser: of.window === undefined ? "chrome" : `${CHROME_RECORD}${of.window}`,
      home: of.home,
      host: of.host,
      ...(of.window === undefined ? {} : { window: of.window }),
      viewer: undefined,
      box: undefined,
      timers: [],
      joined: 0,
      linked: false,
    };
  }

  /** The size of the phone's screen the extension lays the page out for before its first picture (`WxH`), for an extension that resumes and reads it. */
  #shapeOf(frame: ViewOpenFrame, host: string): string | undefined {
    const { shape } = frame;
    return shape !== undefined && this.#parts.sessions?.resumes(host) === true ? `${shape.width}x${shape.height}` : undefined;
  }

  /** How long a view lasts from now: its two hours, less if the box's relay credential runs out sooner (a view opened late in its life). */
  #viewLife(view: View): number {
    const set = this.#relaySet;
    if (view.relay === undefined || set === undefined) {
      return VIEW_MS;
    }
    return Math.min(VIEW_MS, Math.max(0, set.at + RELAY_LIFE_MS - this.#time.now()));
  }

  /** The view is kept, its timers set, and the device that asked is offered it. */
  #announce(socket: WebSocket, frame: ViewOpenFrame, view: View, at: number, ice: ViewOfferFrame["ice"], hands?: string): void {
    const { id, session } = view;
    if (session === undefined) {
      return;
    }
    this.#views.set(id, view);
    if (this.#viewsOf(frame.runId) === 1) {
      this.#parts.tasks.viewing?.(frame.runId, true);
    }
    // (the screen that holds the task is back: its hold no longer lapses)
    this.#watchHold(frame.runId);
    view.timers.push(
      this.#time.later(SESSION_MS, () => {
        // (an offer of a lease nobody joined detaches the phone again: the lease waits, and lapses only after the session's ten minutes)
        if (view.session !== undefined && this.#leased(view)) {
          this.#detach(view, true);
        } else if (view.session !== undefined) {
          this.#endSoon(view, "expired");
        }
      }),
      // a view ends when its two hours do, or when the box's relay credential it streams through does: the person's screen asks again
      this.#time.later(this.#viewLife(view), () => this.#endSoon(view, "expired")),
    );
    try {
      this.#parts.send(socket, {
        type: "view_offer",
        requestId: frame.requestId,
        runId: frame.runId,
        view: id,
        session,
        expires: view.expires,
        ice,
        iceExpires: at + VIEW_MS,
        ...(view.chrome ? { sealed: true as const } : {}),
        ...(view.screencast === true ? { pictures: true as const } : {}),
        ...(view.chrome && hands !== undefined ? { hands } : {}),
      });
    } catch {
      // The offer could not be written for this connection (a member its minor lacks): a view kept with no offer would sit for its whole session and
      // expire, with the person on "connecting" meanwhile. It ends at once, quietly, and the device that asked is told it is not available.
      this.#endSoon(view, "gone");
      this.#parts.send(socket, { type: "view_refused", requestId: frame.requestId, code: "unavailable" });
      this.#parts.log("box.view", { step: "refused", code: "unavailable", why: "offer_not_sent" });
      return;
    }
    // (`ms`: the time from the view being begun to its offer going out, the edge's own part of the way back to a live view and free of the phone's speed)
    this.#parts.log("box.view", { step: "opened", views: this.#views.size, ms: this.#time.now() - at });
  }

  /** The person takes the browser over from `view`: the task is held first, so nothing of its reaches the box after, then the view gets control. */
  async #take(view: View, asked: Giving | undefined): Promise<void> {
    const browser = view.browser;
    // Withdrawn while it waited its turn: nothing of it reached the task or the box, so there is nothing to undo.
    if (this.#book.holder(browser) === view.id || asked?.stop.signal.aborted === true) {
      return;
    }
    // A request the person's Vault answers is a full device's to answer, and taking the browser would end it: a browser's view may watch and never take (rule 729).
    const companion = this.#parts.companion?.(view.opener) === true;
    const asking = (): boolean => companion && this.#parts.tasks.vaultAsked?.(view.runId) === true;
    // The take waits its turn behind the host's other work for the task, which may open such a request: it is asked again when its turn comes.
    if (asking() || !(await this.#parts.tasks.takeOver(view.runId, companion ? () => !asking() : undefined, view.screen))) {
      if (asking()) {
        this.#parts.log("box.view", { step: "refused", code: "vault", why: "companion" });
      }
      await this.#end(view, "ended");
      return;
    }
    this.#book.hold(view.runId, browser);
    const giving: Giving = asked ?? { view, stop: new AbortController(), inBox: true, at: this.#time.now() };
    const { stop } = giving;
    // Withdrawn while the task was taken over: no hand-over is sent, only the withdrawal's take-back, and the task goes on as for any withdrawal.
    const sentAt = this.#time.now();
    // (no desired state is told to this Chrome while the hand-over is out: it would list the view as the task's, and arrive after the extension granted the take)
    const release = this.#holding(view);
    const given = await this.#handOver(view, stop, release);
    // How long the hand-over waited for its turn and the task, and how long the box took: the two halves of a take that felt dead.
    const timing = { ms: this.#time.now() - sentAt, queued_ms: sentAt - giving.at };
    if (given === undefined || stop.signal.aborted) {
      release();
      await this.#withdrawn(giving);
      return;
    }
    this.#learn(view, "person", given);
    if (given.outcome !== "done") {
      release();
      await this.#notGiven(view, given, timing);
      return;
    }
    this.#parts.log("box.view", { step: "control", control: "person", ...timing });
    this.#holder(view, "person", holdersOf(given.text) !== undefined);
    // (the record names the holder now: the state told from here on lists it)
    release();
    this.#given.add(view.runId);
    this.#heldBegan(view);
    this.#readPages(view);
    this.#watchMoves(view.runId);
    // Any view that held it lost it in the box first (browser-box spec, rule 50): its task, held since, goes on.
    await this.#settle(browser);
    if (view.chrome) {
      await this.#leaseChanged(view.host, view.runId);
    }
  }

  /**
   * The box couldn't give control: the task goes on as if handed back, reading the page as it is, unless another view of it may hold the browser.
   * A hand-over that failed or got no answer may have been carried out after the wait ended: it is taken back first, so the box is not left in the
   * person's hands with no hand-back to come. A refusal changed nothing. A box before minor 20 takes control back from any holder, so where the
   * record names another view as a holder the take-back is not sent.
   */
  async #notGiven(view: View, given: BrowserAnswer, timing: { readonly ms: number; readonly queued_ms: number }): Promise<void> {
    this.#parts.log("box.view", { step: "control", control: "person", outcome: given.outcome, ...timing });
    const another = this.#book.candidates(view.browser).some((id) => id !== view.id);
    if (given.outcome !== "refused" && !(this.#older(view) && another)) {
      const back = await this.#lateTakeBack(view);
      this.#parts.log("box.view", {
        step: "control",
        control: "sylo",
        by: "late",
        ...(back?.outcome === "done" ? {} : { outcome: back?.outcome ?? "unanswered" }),
      });
    }
    if (this.#book.isHeld(view.runId) && this.#holderOfRun(view.runId, view.id) === undefined) {
      this.#book.forget(view.runId);
      await this.#handBack(view.runId, false);
    }
    await this.#reassert(view);
  }

  /**
   * A take that was not given (or was withdrawn) after the task was held for it named its screen as the holder: while the task stays held by another view, that view's screen is
   * said again, so every screen reads the hold as it is (capability `screen_holds`). Nothing when no other view holds it, or the task is no longer held.
   */
  async #reassert(view: View): Promise<void> {
    const other = this.#holderOfRun(view.runId, view.id);
    if (other !== undefined && this.#parts.tasks.held?.(view.runId) === true) {
      await this.#parts.tasks.holdBy?.(view.runId, other.screen);
    }
  }

  /**
   * The take-back after a hand-over that went wrong, waited for a short while only: the task goes on after it, and the views of every task wait
   * behind it. Giving up the wait does not withdraw it (that would drop it from the box's queue): it goes on at the box, but its answer is then
   * stale and no longer changes the record or hands back a task, as a newer hand-over may hold one by then.
   */
  async #lateTakeBack(view: View): Promise<BrowserAnswer | undefined> {
    const wait = { over: false };
    const back = this.#takeBack(view, wait, false).catch(() => undefined);
    let stop = (): void => undefined;
    const gaveUp = new Promise<undefined>((resolve) => {
      stop = this.#time.later(LATE_TAKE_BACK_MS, () => {
        wait.over = true;
        resolve(undefined);
      });
    });
    try {
      return await Promise.race([back, gaveUp]);
    } finally {
      stop();
    }
  }

  /**
   * A hand-over withdrawn: the box drops it if it still waited, and one it had begun is undone by taking control back, which starts beside any
   * call. The box's answer says who holds control after it, which is another view of the same browser's person when the withdrawal touched
   * nothing of theirs (rule 50); the task of the withdrawn view goes on unless a view of it holds.
   */
  async #withdrawn(giving: Giving): Promise<void> {
    const { view } = giving;
    if (!giving.inBox) {
      this.#parts.log("box.view", { step: "control", control: "sylo", by: "withdrawn", inBox: false });
      this.#book.forget(view.runId);
      await this.#reassert(view);
      return;
    }
    const { outcome } = await this.#takeBack(view);
    this.#parts.log("box.view", { step: "control", control: "sylo", by: "withdrawn", ...(outcome === "done" ? {} : { outcome }) });
    await this.#reassert(view);
  }

  /**
   * The person hands the browser back from the view that holds it, or from any view while it isn't known who does; from another it changes nothing
   * (rule 341), unless the task is held and no view holds its browser (`#handBackUnheld`).
   */
  async #giveBack(view: View): Promise<void> {
    if (!this.#book.candidates(view.browser).includes(view.id)) {
      await this.#handBackUnheld(view);
      return;
    }
    await this.#takeBack(view);
    this.#parts.log("box.view", { step: "control", control: "sylo", by: "view" });
  }

  /**
   * A task whose person held the browser from a view that has since ended stays held (rule 343), and the browser itself is already back with your
   * Sylo: any view of the task hands it back, as the record names no holder. Not while the record names a holder (that view's person drives, and
   * its hand-back is theirs) or is unknown, and not for a task that is not held; nothing is sent to the browser, which has nothing to give back.
   */
  async #handBackUnheld(view: View): Promise<void> {
    if (this.#book.owner(view.browser).kind !== "free" || this.#parts.tasks.held?.(view.runId) !== true) {
      return;
    }
    this.#book.forget(view.runId);
    await this.#handBack(view.runId);
    this.#parts.log("box.view", { step: "control", control: "sylo", by: "view", unheld: true });
  }

  /** The person's lease on the task ended (it lapsed, the person closed it, its tab went): the task, still held, is handed back unless another view of it holds the browser. */
  async #handBackLapsed(runId: string, by: string): Promise<void> {
    if (this.#holderOfRun(runId) !== undefined || this.#parts.tasks.held?.(runId) !== true) {
      return;
    }
    this.#book.forget(runId);
    // (the record is the proof that the person held it: `#given` is memory, and a restart of the object since the take has lost it)
    this.#given.add(runId);
    // A lease that lapsed with nobody attached is told as that: the person did not hand it back, and their screen was gone.
    await this.#handBack(runId, true, by === "lapsed" ? "lapsed" : "person");
    this.#parts.log("box.view", { step: "control", control: "sylo", by });
  }

  /** Takes control back through `view`, learns who holds it now from the answer, and hands back the tasks no view holds the browser for. */
  async #takeBack(view: View, wait?: { readonly over: boolean }, gave = true): Promise<BrowserAnswer> {
    this.#pageReads.get(view.id)?.();
    this.#heldEnded(view);
    // (written before it is asked: a restart in between finds the view as the task's, and the extension is told so when it is admitted)
    this.#holder(view, "sylo");
    const answer = await this.#own("view_control", { view: view.id, control: "sylo" }, view.chrome);
    if (wait?.over === true) {
      return answer;
    }
    this.#learn(view, "sylo", answer);
    await this.#settle(view.browser, gave);
    if (view.chrome) {
      await this.#leaseChanged(view.host, view.runId);
    }
    return answer;
  }

  /** The hand-over of the browser to the person is asked of the Chrome or box (none when it was withdrawn first); `release` is called if the ask throws. */
  async #handOver(view: View, stop: AbortController, release: () => void): Promise<BrowserAnswer | undefined> {
    if (stop.signal.aborted) {
      return undefined;
    }
    try {
      return await this.#own("view_control", { view: view.id, control: "person" }, view.chrome, stop.signal, this.#parts.takeWaitMs ?? TAKE_WAIT_MS);
    } catch (error) {
      release();
      throw error;
    }
  }

  /**
   * A hand-over of the browser of a view of the person's Chrome is out: no desired state is told to that Chrome until it is over (the returned function, which then tells
   * the one that was held back). Idempotent.
   */
  #holding(view: View): () => void {
    const host = view.chrome ? view.host : undefined;
    const over = host === undefined ? undefined : this.#parts.sessions?.hold(host);
    let done = false;
    return () => {
      if (!done) {
        done = true;
        over?.();
        this.#desired(host);
      }
    };
  }

  /** Writes the holder of a view of the person's own Chrome into its lease in the record; `perWindow` when the Chrome's answer told its holders per window. */
  #holder(view: View, holder: "person" | "sylo", perWindow = false): void {
    if (view.chrome && view.host !== undefined) {
      this.#parts.sessions?.holder(view.host, view.id, holder, perWindow);
    }
  }

  /** Whether the box this view is in is before minor 20, whose take-back takes control from any holder. */
  #older(view: View): boolean {
    return !view.chrome && (this.#parts.bridge.minor ?? 0) < BOX_VIEW_LINE_MINOR;
  }

  /** What `answer`, to a control call naming `view`, tells of who holds its browser (control.ts). */
  #learn(view: View, call: "person" | "sylo" | "close", answer: BrowserAnswer): void {
    this.#book.learn({
      browser: view.browser,
      call,
      view: view.id,
      answer,
      older: this.#older(view),
    });
  }

  /** Hands back the tasks no view holds the browser for; `gave` is false when the person never held it (a take-over that failed). */
  async #settle(browser: Browser, gave = true): Promise<void> {
    for (const run of this.#book.settle(browser, (id) => this.#runOfView(id))) {
      await this.#handBack(run, gave);
    }
  }

  /** An open view, other than `except`, of the task that may hold its browser: the holder the record names, or one of an unknown record. */
  #holderOfRun(runId: string, except?: string): View | undefined {
    for (const browser of this.#book.browsers()) {
      for (const id of this.#book.candidates(browser)) {
        const view = this.#views.get(id);
        if (view?.runId === runId && id !== except) {
          return view;
        }
      }
    }
    return undefined;
  }

  /**
   * Names the site the person is on in the task's updates, now and every few seconds while `view` holds the browser: the task's own calls are
   * refused then, so nothing else reads the page. One read at a time, one loop per view; a read that fails or is refused waits for the next tick.
   */
  #readPages(view: View): void {
    // The person's own Chrome is theirs: its pages are not read here, as the sealed view keeps them from the server.
    if (view.chrome) {
      return;
    }
    this.#pageReads.get(view.id)?.();
    let stopped = false;
    let cancel = (): void => undefined;
    const stop = (): void => {
      stopped = true;
      cancel();
      if (this.#pageReads.get(view.id) === stop) {
        this.#pageReads.delete(view.id);
      }
    };
    const holds = (): boolean =>
      this.#views.get(view.id) === view && this.#book.holder(view.browser) === view.id && this.#parts.tasks.state(view.runId) !== undefined;
    const tick = async (): Promise<void> => {
      if (stopped) {
        return;
      }
      if (!holds()) {
        stop();
        this.#heldEnded(view);
        return;
      }
      const host = await this.#pageSite(view);
      // Control may have moved on while the box was asked: the page is then no longer the person's to name.
      if (stopped || !holds()) {
        stop();
        // (a loop that was stopped for a newer one leaves the newer one's hold alone)
        if (!stopped) {
          this.#heldEnded(view);
        }
        return;
      }
      const changed = host !== undefined && this.#parts.tasks.site?.(view.runId, host) === true;
      this.#counted(view, host !== undefined, changed);
      if (changed) {
        this.#parts.log("box.view", { step: "page", changed: true });
      }
      cancel = this.#time.later(PAGE_EVERY_MS, () => void tick());
    };
    this.#pageReads.set(view.id, stop);
    void tick();
  }

  /** The site of the current tab of the task's window, or none when the box couldn't say or the tab has no site. Never throws. */
  async #pageSite(view: View): Promise<string | undefined> {
    const text = await this.#readTabs(view.runId, view.chrome);
    const url = text === undefined ? undefined : currentTabOf(text);
    return url === undefined ? undefined : siteOf(url);
  }

  /**
   * The task handed the page of the cloud box's browser to the person (it asked them to take over): the page is watched for a move from now, as it is while they
   * hold it. The person's own Chrome says so itself (`page_moved`); this is for the box, which is Sylo's own and is read.
   */
  handedOver(runId: string): void {
    this.#watchMoves(runId);
  }

  /**
   * Reads the tabs of the task's window in the cloud box every `MOVES_EVERY_MS` while its page stands handed to the person and no view holds it (a view that
   * holds it reads the page itself, `#readPages`), and feeds them to the detector the person's Chrome uses (`PageMoves`): when the page moved on and settled, the
   * task goes on as `browserMoved` does for a Chrome. One loop per run; it ends with the hand-over, with the task, or when the task works elsewhere.
   */
  #watchMoves(runId: string): void {
    if (this.#moveWatches.has(runId) || this.#parts.tasks.state(runId) !== "box") {
      return;
    }
    let stopped = false;
    let cancel = (): void => undefined;
    const stop = (): void => {
      stopped = true;
      cancel();
      this.#moveSensors.get(runId)?.stop();
      this.#moveSensors.delete(runId);
      if (this.#moveWatches.get(runId) === stop) {
        this.#moveWatches.delete(runId);
      }
    };
    const tick = async (): Promise<void> => {
      if (stopped) {
        return;
      }
      if (this.#parts.tasks.handedAt?.(runId) === undefined || this.#parts.tasks.state(runId) !== "box") {
        stop();
        return;
      }
      if (this.#holderOfRun(runId) === undefined) {
        await this.#readTabs(runId, undefined);
      }
      if (!stopped) {
        cancel = this.#time.later(MOVES_EVERY_MS, () => void tick());
      }
    };
    this.#moveWatches.set(runId, stop);
    void tick();
  }

  /** The detector of the page moves of a run's window while its page is handed to the person: one per run, made when first fed. */
  #sensor(runId: string): PageMoves {
    let sensor = this.#moveSensors.get(runId);
    if (sensor === undefined) {
      sensor = new PageMoves({
        moved: (_window, ago) => void this.#serially(() => this.#pageMoved(runId, this.#time.now() - ago)),
        // A step inside a sign-in, a consent or a payment is the person's still, as it is in their own Chrome: the same lists, one rule.
        holds: (urls) => urls.some(atPersonOnlyPage),
        now: () => this.#time.now(),
        later: (ms, run) => this.#time.later(ms, run),
      });
      this.#moveSensors.set(runId, sensor);
    }
    return sensor;
  }

  /**
   * Reads the tabs of the run's window in the box and feeds their addresses to the page-move detector, while its page stands handed to the person; none otherwise.
   * Returns what `tabs_list` said, for the caller that names the site. Never throws; a read that fails is read again by the next tick.
   */
  async #readTabs(runId: string, chrome: boolean | undefined): Promise<string | undefined> {
    try {
      const window = await this.#windowOf(runId);
      if (window === undefined) {
        return undefined;
      }
      const tabs = await this.#own("tabs_list", { ...window }, chrome === true);
      if (tabs.outcome !== "done") {
        return undefined;
      }
      if (this.#parts.tasks.handedAt?.(runId) !== undefined && chrome !== true) {
        this.#sensor(runId).changed(window.window ?? FIRST_WINDOW, tabsOf(tabs.text));
      } else {
        this.#moveSensors.get(runId)?.stop();
        this.#moveSensors.delete(runId);
      }
      return tabs.text;
    } catch {
      return undefined;
    }
  }

  /** The person holds the browser from `view`: any other view that held this browser lost it in the box first (rule 50), and its hold ends here. */
  #heldBegan(view: View): void {
    for (const other of this.#views.values()) {
      if (other.id !== view.id && this.#book.same(other.browser, view.browser)) {
        this.#heldEnded(other);
      }
    }
    this.#heldEnded(view);
    this.#holds.set(view.id, { at: this.#time.now(), reads: 0, failed: 0, changed: 0 });
  }

  /** A read of the page `view` holds was made: whether it found a site, and whether the site was new. */
  #counted(view: View, read: boolean, changed: boolean): void {
    const hold = this.#holds.get(view.id);
    if (hold !== undefined) {
      hold.reads += 1;
      hold.failed += read ? 0 : 1;
      hold.changed += changed ? 1 : 0;
    }
  }

  /** The person's hold of the browser from `view` ended (handed back, taken from it, or its view closed): one line of how it went, if it had one. */
  #heldEnded(view: View): void {
    const hold = this.#holds.get(view.id);
    if (hold === undefined) {
      return;
    }
    this.#holds.delete(view.id);
    this.#parts.log("box.view", { step: "held", ms: this.#time.now() - hold.at, reads: hold.reads, read_failed: hold.failed, changed: hold.changed });
  }

  /**
   * Hands the task back: `gave` is whether the person held the browser, which the line it reads says. The page is not read here: a read waits behind the task's own
   * calls in the browser (a wait of thirty seconds), and the views' queue, where control changes go, would stand still with it. The task makes its own first look.
   */
  async #handBack(runId: string, handed = true, asked: "person" | "lapsed" = "person"): Promise<void> {
    // Whatever the path to here, a person the box never gave the browser to did not hand it back.
    const gave = this.#given.delete(runId) && handed;
    // A page that moved on by itself is told as that, whatever path hands the task back.
    const how = this.#moved.has(runId) ? "moved" : asked;
    const first = gave ? HAND_BACK_LINES[how] : TAKE_FAILED_UNSEEN;
    await this.#parts.tasks.handBack(runId, [first, WINDOW_CLOSES].join("\n"), gave, gave ? how : "person");
  }

  /**
   * The browser of `host` (whose connection began at `start`) says the page of its window `window` moved on by itself, at `changedAt`: every task handed that
   * window's page, whether it holds the browser or only asks for them, goes on. A note of another connection or a window no task works in changes nothing.
   */
  browserMoved(host: string, start: string, window: string, changedAt: number): Promise<void> {
    const record = this.#parts.sessions?.get(host);
    if (record === undefined || record.start !== start) {
      return Promise.resolve();
    }
    const runs = Object.entries(record.windows)
      .filter(([, claim]) => (claim.window ?? FIRST_WINDOW) === window)
      .map(([run]) => run);
    return this.#serially(async () => {
      for (const run of runs) {
        await this.#pageMoved(run, changedAt);
      }
    });
  }

  /** One task handed the page that moved: held, the browser comes back through the view that holds it, as a hand back does; only asked for, its question is answered. */
  async #pageMoved(runId: string, changedAt: number): Promise<void> {
    const tasks = this.#parts.tasks;
    const handed = tasks.handedAt?.(runId);
    // Not handed over, or the page settled before it was: no answer of theirs.
    if (handed === undefined || changedAt <= handed) {
      return;
    }
    // A hold in the cloud's browser is not ended by a page moving: the box tells the edge nothing of the person's hands, and a page that moves while they type (a site's own
    // sign-in goes /login to /login/password) is a step of what they are doing. They hand back, close the viewer, or leave it to lapse (rule 341).
    if (tasks.held?.(runId) === true && tasks.state(runId) === "box") {
      this.#parts.log("box.view", { step: "page_moved", held: true, kept: true });
      return;
    }
    if (tasks.held?.(runId) !== true) {
      if ((await tasks.pageMoved?.(runId)) === true) {
        this.#parts.log("box.view", { step: "page_moved", held: false });
      }
      return;
    }
    this.#moved.add(runId);
    try {
      const holder = this.#holderOfRun(runId);
      if (holder === undefined) {
        // The view that held it is gone and the browser is already back with your Sylo: the hand back is all that is left to say.
        this.#book.forget(runId);
        this.#given.add(runId);
        await this.#handBack(runId);
      } else {
        await this.#takeBack(holder);
      }
    } finally {
      this.#moved.delete(runId);
    }
    this.#parts.log("box.view", { step: "page_moved", held: true });
  }

  async #endAll(which: (view: View) => boolean, reason: EndReason, inBox = true): Promise<void> {
    for (const view of [...this.#views.values()].filter(which)) {
      await this.#end(view, reason, inBox);
    }
  }

  /**
   * Ends a view (rule 343): tells the connection that opened it, unless that closed; closes its connection and the box's; closes it in the box,
   * which takes back the control it held; and revokes its credential (the box's stays for the next view, rule 48). A task whose person held
   * the browser from it stays held.
   */
  async #end(view: View, reason: EndReason, inBox = true): Promise<void> {
    // (the browser of a view of the person's Chrome whose link is away is not there to be asked: the desired state it is told when it is back closes the view)
    const asked = inBox && (!view.chrome || this.#linked(view));
    if ((await this.#drop(view, reason, asked)) !== undefined) {
      await this.#settleEnd(view, reason, asked);
    }
  }

  /**
   * The first half of a view's end, which a fill waits for: it is gone from the record, its connections are shut and, with `inBox`, the box has
   * answered its `view_close`, which removes the stream (the connections carry only the signalling). Undefined for a view that already ended;
   * otherwise whether the box confirmed the close (true when it wasn't asked).
   */
  async #drop(view: View, reason: EndReason, inBox = true): Promise<boolean | undefined> {
    if (this.#views.get(view.id) !== view) {
      return undefined;
    }
    this.#views.delete(view.id);
    this.#pageReads.get(view.id)?.();
    this.#heldEnded(view);
    for (const cancel of view.timers) {
      cancel();
    }
    if (this.#viewsOf(view.runId) === 0) {
      this.#parts.tasks.viewing?.(view.runId, false);
    }
    const told = toldOf(reason);
    if (told !== undefined) {
      this.#parts.send(view.opener, { type: "view_end", view: view.id, reason: told });
    }
    const joined = view.viewer !== undefined;
    if (view.chrome) {
      this.#parts.chrome?.relay.leave(view.id);
    }
    shut(view.viewer, CLOSE_NORMAL);
    shut(view.box, CLOSE_NORMAL);
    view.viewer = undefined;
    view.box = undefined;
    if (joined) {
      this.#viewersChanged();
    }
    // A task whose person held the box's browser from the view stays held, as the person answers it in words. (In their own Chrome the lease decides: `#leaseChanged`.)
    if (!view.chrome && this.#book.holder(view.browser) === view.id) {
      this.#book.forget(view.runId);
    }
    // ...until its screen has been gone a while: the hold no screen drives lapses.
    this.#watchHold(view.runId);
    // The end is written into the session record before the extension is asked: the desired state it is told from now on does not list the view.
    this.#ended(view, reason);
    return inBox ? await this.#closeInBox(view, true) : true;
  }

  /** The session record learns a view of the person's own Chrome ended, and why; the view keeps whether the person held the browser from it, for the end's last step. */
  #ended(view: View, reason: EndReason): void {
    const sessions = this.#parts.sessions;
    if (!view.chrome || view.host === undefined || sessions === undefined) {
      return;
    }
    // (an admission that ended it already took it out of the record, and said whether the person held it: `browserBack`)
    view.held = view.held === true || sessions.get(view.host)?.views[view.id]?.holder === "person";
    sessions.end(view.host, view.id, whyOf(reason), this.#time.now());
  }

  /**
   * Asks the box to close the view and says whether it did: it answered closed, or no longer knows the view. A browser's view whose close is not
   * confirmed is kept, to be asked again before the next fill (`closeBrowserViews`), as the box may still stream it.
   */
  async #closeInBox(view: View, first: boolean): Promise<boolean> {
    const closing = { view, done: this.#own("view_close", { view: view.id }, view.chrome) };
    this.#closing.add(closing);
    try {
      const closed = await closing.done;
      if (first) {
        this.#learn(view, "close", closed);
        const counts = closed.outcome === "done" ? relayCounts(closed.text) : undefined;
        if (counts !== undefined) {
          // three lines, so each stays within what a device's diagnostics keep of one
          this.#parts.log("box.view", { step: "relay_counts", ...counts.bridge });
          this.#parts.log("box.view", { step: "relay_up", ...counts.up });
          this.#parts.log("box.view", { step: "relay_down", ...counts.down });
        }
      }
      const confirmed = closedIn(closed);
      if (confirmed) {
        this.#unclosed.delete(view.id);
      } else if (this.#parts.companion?.(view.opener) === true) {
        // (a browser's view the box did not confirm closed may still stream: it is asked again before the next fill types into the page)
        this.#unclosed.set(view.id, view);
      }
      return confirmed;
    } finally {
      this.#closing.delete(closing);
    }
  }

  /** The rest of a view's end, after the box closed it: the window now in front, the browser's hold, the viewer's credential. */
  async #settleEnd(view: View, reason: EndReason, inBox = true): Promise<void> {
    if (inBox) {
      if (!view.chrome && view.screencast !== true) {
        // Closing the window that was in front leaves another in front of the display: the view the last viewer to join is on is shown again.
        await this.#front();
      }
      await this.#settle(view.browser);
    }
    await this.#revokeLeft();
    if (view.relay !== undefined) {
      await this.#revoke(view.relay);
    }
    this.#parts.log("box.view", { step: "ended", reason, views: this.#views.size });
    if (view.chrome) {
      await this.#leaseChanged(view.host, view.runId, { id: view.id, held: view.held === true, why: whyOf(reason) });
    }
  }

  /**
   * The box streams through a relay credential of its own (rule 48), set once, which restarts neko, and used for every view until the box stops
   * (its stop revokes it) or it is old. A view that ends does not revoke it: the next finds it set.
   */
  async #boxRelay(): Promise<boolean> {
    const kept = this.#parts.box.keptRelay();
    if (kept !== undefined && this.#relayUsable(kept)) {
      return true;
    }
    // the credential's life starts at its mint, not when the box has taken it
    const mintedAt = this.#time.now();
    const relay = await this.#mint("box");
    if (relay === undefined) {
      return false;
    }
    const set = await this.#own("relay_set", { urls: [...relay.urls], username: relay.username, credential: relay.credential });
    if (set.outcome !== "done") {
      await this.#revoke(relay.username);
      return false;
    }
    this.#parts.log("box.view", { step: "relay", ...relayReach(set.text) });
    const before = this.#parts.box.keptRelay();
    this.#parts.box.keepRelay(relay.username);
    this.#relaySet = { username: relay.username, at: mintedAt };
    if (before !== undefined && before !== relay.username) {
      await this.#revoke(before);
    }
    return true;
  }

  /**
   * Whether the credential kept is one this instance set, not long ago: for six hours, and past that only while a view is open, which a view
   * opened in those hours can't outlast before the credential does (`RELAY_LIFE_MS`). Past that it is set again, though a view is open on it.
   */
  #relayUsable(username: string): boolean {
    const set = this.#relaySet;
    if (set === undefined || set.username !== username) {
      return false;
    }
    const age = this.#time.now() - set.at;
    if (age < RELAY_REUSE_MS) {
      return true;
    }
    if (this.#views.size > 0 && age < RELAY_LIFE_MS) {
      this.#parts.log("box.view", { step: "relay_old", hours: Math.floor(age / 3_600_000) });
      return true;
    }
    return false;
  }

  /**
   * The views an earlier instance of this object opened in the box that runs went with that instance, unseen by the box: each is closed
   * there before this instance's first view, which also takes back the control one held (browser-box spec, rule 52), and its viewer's credential is revoked. The relay an earlier instance set
   * is not used again: this instance sets its own before its first view.
   */
  async #clean(start: string): Promise<void> {
    if (this.#cleaned === start) {
      return;
    }
    const ours = new Set(this.#views.keys());
    let closed = 0;
    for (const id of this.#parts.box.startViews().filter((each) => !ours.has(each))) {
      const answer = await this.#own("view_close", { view: id });
      if (answer.outcome === "lost") {
        return;
      }
      closed += answer.outcome === "done" ? 1 : 0;
    }
    this.#cleaned = start;
    if (closed > 0) {
      this.#parts.log("box.view", { step: "stale_closed", views: closed });
    }
    await this.#revokeLeft();
  }

  async #mint(holder: RelayHolder): Promise<RelayCredential | undefined> {
    try {
      const relay = await this.#parts.relays.mint(holder);
      if (relay !== undefined && holder === "viewer") {
        this.#lent.add(relay.username);
        this.#parts.box.lendRelay(relay.username);
      }
      return relay;
    } catch (error) {
      this.#parts.failed(error);
      return undefined;
    }
  }

  async #revoke(username: string): Promise<void> {
    try {
      await this.#parts.relays.revoke(username);
      this.#parts.box.relayRevoked(username);
    } catch (error) {
      this.#parts.failed(error);
      this.#parts.log("box.view", { step: "unrevoked" });
    } finally {
      this.#lent.delete(username);
    }
  }

  /** Revokes the viewers' credentials nobody streams through any more: an earlier instance's, and those whose revoke failed. One that fails again waits for the next. */
  async #revokeLeft(): Promise<void> {
    await Promise.all(
      this.#parts.box
        .lentRelays()
        .filter((username) => !this.#lent.has(username))
        .map((username) => this.#revoke(username)),
    );
  }

  /**
   * Withdraws the hand-over in flight when its view is one `which` names, or when the view that holds control on the same browser is: a take-back
   * is queued behind the hand-over otherwise, and the holder's hands stay on the page (rule 17). The box isn't called after when `inBox` is false.
   */
  #stopGiving(which: (view: View) => boolean, withdrawal: { readonly inBox?: boolean } = {}): void {
    for (const giving of this.#giving) {
      const holders = this.#book.candidates(giving.view.browser).map((id) => this.#views.get(id));
      if (which(giving.view) || holders.some((holder) => holder !== undefined && which(holder))) {
        giving.inBox &&= withdrawal.inBox ?? true;
        giving.stop.abort();
      }
    }
  }

  /** A view's end queued after what it withdraws: a hand-over in flight on its browser waits no longer for the end to come. */
  #endSoon(view: View, reason: EndReason): void {
    this.#stopGiving((each) => each === view);
    void this.#serially(() => this.#end(view, reason));
  }

  /** One of your Sylo's own calls for the views, which no task's count holds; a box that can't be reached is a call with no result. */
  async #own(op: string, args: Readonly<Record<string, HostArg>>, chrome = false, stop?: AbortSignal, ms = OWN_CALL_MS): Promise<BrowserAnswer> {
    this.#ownCalls += 1;
    // `tabs_list` is the move watcher's look every 1.5 s: a read that was done leaves no entry in the record, a refused or failed one does (`Work.reading`).
    const work: Work = {
      id: `box-view-${this.#ownCalls}`,
      origin: "task",
      sliceEndsAt: () => undefined,
      asking: () => undefined,
      ...(op === "tabs_list" ? { reading: true as const } : {}),
    };
    const bridge = chrome && this.#parts.chrome !== undefined ? this.#parts.chrome.bridge : this.#parts.bridge;
    try {
      return await bridge
        .browser(work)
        .call({ op, args: { ...args } }, { signal: stop === undefined ? AbortSignal.timeout(ms) : AbortSignal.any([AbortSignal.timeout(ms), stop]) });
    } catch {
      return { outcome: "lost" };
    } finally {
      bridge.ended(work.id);
    }
  }

  #viewsOf(runId: string): number {
    return [...this.#views.values()].filter((view) => view.runId === runId).length;
  }

  #connected(): number {
    return [...this.#views.values()].filter((view) => view.viewer !== undefined).length;
  }

  #viewersChanged(): void {
    this.#parts.box.viewers(this.#connected());
  }
}

/** Whether the box's answer to a `view_close` says the view is gone: it closed it, or knows no such view. */
function closedIn(answer: BrowserAnswer): boolean {
  return answer.outcome === "done" || (answer.outcome === "refused" && answer.code === "not_found");
}

/** A view's connection answered and closed with `code` before anything passes on it (rule 340). */
function answered(code: number): Response {
  const { 0: client, 1: server } = new WebSocketPair();
  server.accept();
  server.close(code);
  return new Response(null, { status: 101, webSocket: client, headers: { "sec-websocket-protocol": VIEW_SUBPROTOCOL } });
}

/** The session a `join` frame presents; none for anything else, a binary message, an oversized one or a frame of another kind. */
function joinedSession(data: string | ArrayBuffer): string | undefined {
  if (typeof data !== "string" || data.length > JOIN_MAX) {
    return undefined;
  }
  try {
    const frame: unknown = JSON.parse(data);
    if (typeof frame === "object" && frame !== null && !Array.isArray(frame)) {
      const { type, session } = frame as { readonly type?: unknown; readonly session?: unknown };
      return type === "join" && typeof session === "string" ? session : undefined;
    }
  } catch {
    // not a frame
  }
  return undefined;
}

function pass(socket: WebSocket, data: string | ArrayBuffer): void {
  try {
    socket.send(data);
  } catch {
    // Closed: its close ends the join.
  }
}

function shut(socket: WebSocket | undefined, code: number): void {
  try {
    socket?.close(code);
  } catch {
    // Already closed.
  }
}

/**
 * How the box reached its relay as `relay_set` measured it (rule 48), for the log: each path's time in milliseconds, or `none` when it wasn't
 * answered; `unknown` from a box that doesn't measure it. Numbers only, never an address.
 */
export function relayReach(text: string): { readonly udp: number | string; readonly tls: number | string } {
  let reach: unknown;
  try {
    reach = (JSON.parse(text) as { reach?: unknown } | null)?.reach;
  } catch {
    reach = undefined;
  }
  if (typeof reach !== "object" || reach === null) {
    return { udp: "unknown", tls: "unknown" };
  }
  const read = (value: unknown): number | string => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.round(value) : "none");
  const { udp, tls } = reach as { udp?: unknown; tls?: unknown };
  return { udp: read(udp), tls: read(tls) };
}

/**
 * The counts of `view_close`'s `relay` the log takes (rule 52), by the names the box's bridge gives them: its connections and datagrams, then
 * the TURN messages it carried up and down by their type. Any other name is dropped, so a box can't stand in for a field of the log line.
 */
const BRIDGE_COUNTS = ["connections", "carried", "held", "dropped", "refused", "unreadable", "lost", "evicted", "fenced", "open"] as const;
const UP_COUNTS = ["up_allocate", "up_refresh", "up_permission", "up_bind", "up_send", "up_channel", "up_other"] as const;
const DOWN_COUNTS = [
  "down_allocated",
  "down_allocate_error",
  "down_refreshed",
  "down_refresh_error",
  "down_permitted",
  "down_permission_error",
  "down_bound",
  "down_bind_error",
  "down_data",
  "down_channel",
  "down_other",
] as const;

/** The relay bridge's counts, in the three groups the log gives a line each (`relay_counts`, `relay_up`, `relay_down`). */
export interface RelayCounts {
  readonly bridge: Readonly<Record<string, number>>;
  readonly up: Readonly<Record<string, number>>;
  readonly down: Readonly<Record<string, number>>;
}

/**
 * The relay bridge's counts a box of 1.21 adds to `view_close`'s answer (rule 52), for the log: the members of the names above whose values are
 * whole numbers, the rest dropped. Undefined when the answer has none. Numbers only, never an address.
 */
export function relayCounts(text: string): RelayCounts | undefined {
  let relay: unknown;
  try {
    relay = (JSON.parse(text) as { relay?: unknown } | null)?.relay;
  } catch {
    return undefined;
  }
  if (typeof relay !== "object" || relay === null || Array.isArray(relay)) {
    return undefined;
  }
  const given = relay as Record<string, unknown>;
  const pick = (names: readonly string[]): Record<string, number> => {
    const counts: Record<string, number> = {};
    for (const name of names) {
      const value = Object.hasOwn(given, name) ? given[name] : undefined;
      if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) {
        counts[name] = value;
      }
    }
    return counts;
  };
  const counts = { bridge: pick(BRIDGE_COUNTS), up: pick(UP_COUNTS), down: pick(DOWN_COUNTS) };
  return Object.values(counts).every((group) => Object.keys(group).length === 0) ? undefined : counts;
}
