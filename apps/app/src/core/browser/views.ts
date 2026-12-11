// The live views of browser tasks on this device (the client protocol, rules 338 to 345): one view per task at a time, shared by whatever shows
// it (the task's card, its full view), asked for while one of them is in use and closed a moment after the last lets go. And one task streams
// at a time (the lease): every view is the one X display of a box, and four cards would open four streams of it. The view's session
// and relay credential stay inside its stream (neko.ts), in memory, and go with it.
import type { InputResult, ViewTab } from "@sylo/protocol/box/view";
import type { ChatEvent, ViewOffer } from "@sylo/protocol/client/session";
import { CopyGate, type PageCopy } from "./copy-gate.ts";
import { activates } from "./input.ts";
import { forgetLastFrame } from "./last-frames.ts";
import { chromeNamed } from "./names.ts";
import { NekoStream, openEarlyView, type PeerFactory, type PeerStream, type ViewSocket, type ViewSocketFactory } from "./neko.ts";
import { PictureSlot } from "./picture-slot.ts";
import { thisScreen } from "./screen.ts";
import { type Picture, SealedStream, type SealedViewDevice } from "./sealed.ts";

/** What the views need of the chat: the client protocol's view frames, and where and as whom a view's connection goes. */
export interface ViewChat {
  readonly takesViews: boolean;
  /** `shape` is the screen's, in points, for a task in the person's own Chrome to be laid out in before its first picture (rule 338); the chat sends it only to a server that reads it. */
  openView(requestId: string, runId: string, shape?: { readonly width: number; readonly height: number }, screen?: string): void;
  /** The host browser task `runId` works on, as its last update named it (the id of the `hands` grant of the person's own Chrome); none for a cloud box's. */
  hostOf(runId: string): string | undefined;
  /** A value that changes whenever task `runId` has an update (its record is replaced); lets a view tell the task's own update from any other change of the chat. */
  runStamp?(runId: string): unknown;
  /** Whether the account's host list shows `hostId` connected (not offline) now. */
  hostOnline?(hostId: string): boolean;
  controlView(view: string, take: boolean): void;
  closeView(view: string): void;
  onViews(listener: (event: ViewEvent) => void): () => void;
  /** Hears the chat change, so a view waiting for a connection that takes views is asked for once there is one. */
  subscribe(listener: () => void): () => void;
  /** The edge's `/view` on the client connection's host, and a session token as that connection offers one. */
  viewEndpoint(): Promise<{ readonly url: string; readonly token: string }>;
  /** The connection speaks `view_late_session`: a cloud view's connection may open with `view_open` and present its session on the offer. */
  readonly opensViewEarly?: boolean;
  /** The latest welcome said `view_late_session`, though the connection may have dropped since. */
  readonly lateViewsSaid?: boolean;
  /** The edge's `/view` and the token in hand, with no promise; none when no token is held. */
  heldViewEndpoint?(): { readonly url: string; readonly token: string } | undefined;
}

/** How long a view's connection opened before its offer waits for the offer (the edge closes one that has not joined in as long). */
export const EARLY_VIEW_MS = 10_000;

/** A view's connection opened with `view_open` and parked at the edge until the offer: `ready` is it (none when it could not be made or died), `drop` closes it. */
interface EarlyView {
  readonly ready: Promise<ViewSocket | undefined>;
  /** The offer came: the wait for it is over, the connection is the stream's. */
  claim(): void;
  drop(): void;
  /** A view takes over a spare: what hears it let go is now that view's. */
  adopt(gone: (early: EarlyView) => void): void;
}

export type ViewEvent = Extract<ChatEvent, { readonly kind: "view" | "view_end" }>;

/** Why a view ended, as the chat tells it (client protocol, rule 343): the edge's reasons, and `lost` for a connection that closed under it. */
export type ViewEndedBecause = Extract<ViewEvent, { readonly kind: "view_end" }>["reason"];

/**
 * Where a task's view stands: asked for (`opening`), offered and reaching the stream (`connecting`), playing (`live`), turned down (`refused`,
 * with your Sylo's code), not for this connection (`unsupported`: an older Sylo, or a companion's, rule 345), or over (`ended`).
 */
export type ViewPhase = "opening" | "connecting" | "live" | "refused" | "unsupported" | "ended" | "idle";

/**
 * Who a screen is. A card in the chat is `ambient`: it plays only while no other task streams, and shows its still and a quiet Watch
 * (`idle`) otherwise. A screen the person went to (the full view, the task's detail, Watch) is `deliberate`: it always streams its task.
 */
export type ViewKind = "ambient" | "deliberate";

export interface ViewState {
  readonly phase: ViewPhase;
  readonly stream: PeerStream | undefined;
  /** The stream's first frame was decoded, as the peer's stats tell it on phones (`framesFromStats`); the web's `<video>` tells its own. */
  readonly firstFrame: boolean;
  /** The box's screen in its own pixels: a desktop's 1920 by 1200 (1280 CSS pixels wide at Chrome's scale) until a viewer that holds control gives it its shape. */
  readonly screen: { readonly width: number; readonly height: number };
  /** neko gives this view control: its input reaches the page. */
  readonly holdsControl: boolean;
  /** The person asked for control from here and hasn't handed it back. */
  readonly wantsControl: boolean;
  /** neko says another view holds control (another of the person's devices drives): this view's Hand back would change nothing. */
  readonly heldElsewhere?: boolean | undefined;
  /**
   * This view held control and the box now names another session as the holder (a window view of the cloud box: another screen took this task's browser): the screen
   * says so, with Take control offered again, and the hold is not handed back from here. It goes when this view holds again or nobody holds. Not set by a
   * holder this view never displaced.
   */
  readonly movedAway?: boolean | undefined;
  /**
   * Why a screen that wants to stream waits: another task is in the person's hands (taken, held or being handed back), and a task they hold is
   * never closed for another's screen. Set on the waiting task, cleared once the hands are free.
   */
  readonly blockedBy?: "hands" | undefined;
  /** The task that is in the person's hands while this one waits (`blockedBy`): the screen names it, and offers to hand it back. */
  readonly blockedRun?: string | undefined;
  /** The page's focus is on a field that takes text: the device's keyboard opens by itself (rule 127 of the browser-box spec). */
  readonly focused: boolean;
  /** How many times the box has said where the focus is: a second `true` (another tab's field) opens a keyboard the person put away. */
  readonly focusSeq: number;
  readonly code?: string | undefined;
  /**
   * Why the view ended, while it stands ended: the window of the task was closed in the person's Chrome (`window_gone`), the Chrome itself was closed
   * (`chrome_exit`), or the link was lost (`lost`, `expired`), so a screen says which and not always "lost the connection" (client protocol, rule 343).
   * Cleared when the view is asked for again.
   */
  readonly endedBecause?: ViewEndedBecause | undefined;
  /** The box answered `unavailable` (still starting) and the view will be asked for again: the wait reads as connecting, not as turned down. */
  readonly retrying?: boolean | undefined;
  /**
   * A task in the person's own Chrome has no video stream: the first picture of the page that came sealed, which says one is there. It is not told again
   * with each picture after it (a page that is changing sends many a second, and a screen that drew for each never caught up): the newest is in `pictures`.
   */
  readonly picture?: Picture | undefined;
  /** Where the newest picture is, for the stage that draws it to ask for when it is ready for one (./picture-slot.ts); the same object for the task's life. */
  readonly pictures?: PictureSlot | undefined;
  /**
   * This window has no WebRTC and watches the cloud's browser by pictures (`ViewParts.pictures`), and the box has sent none within the wait: an older
   * box ignores the ask. Cleared by the next picture; the screen then says this window can't show the live view.
   */
  readonly noPictures?: boolean | undefined;
  /**
   * The tabs of the window the view shows, in the order the window has them, with the one in front marked: the person's own Chrome lists them over the sealed
   * channel (the cloud's browser draws its own tab strip in the picture and lists none). They go with the picture they were drawn beside.
   */
  readonly tabs?: readonly ViewTab[] | undefined;
  /**
   * What became of the person's last tap, word or key in their own Chrome, as the extension answered it, or `silent` when it did not in time: the screen says so for
   * the ones that did not land. `n` counts them, so two in a row of one kind are two things that happened. It goes with the picture; an older extension tells none.
   */
  readonly input?: { readonly result: InputResult | "silent"; readonly n: number } | undefined;
  /** The sealed picture isn't live: none has come for a while, or an input was dropped because the page had changed. */
  readonly stale?: boolean | undefined;
  /**
   * The person's hold began on this sealed channel and no picture of its new stretch has come: the screen says it is taking control and takes no touch (an input made
   * now would name the stretch before and be dropped). The same for the cloud's stream while the box takes the shape this view asked for, until a frame of that shape
   * has played. The stream's word alone, cleared by its next picture (a sealed one) and by every end.
   */
  readonly settling?: boolean | undefined;
  /**
   * The browser's link behind a sealed view is down and the view is paused, not lost: the last picture stays, the screen says it is reconnecting, and
   * the person's hold (if they had it) is kept for when the same browser is back (the edge keeps the view for `VIEW_GRACE_MS`).
   */
  readonly away?: boolean | undefined;
  /**
   * The name of the person's own Chrome this view is sealed to, from the `hands` grant this device made: set only for a sealed view, and never
   * from anything the cloud says. A view without it is the cloud's own browser.
   */
  readonly sealedTo?: string | undefined;
  /**
   * How the person's own Chrome is named in a sentence ("Chrome on Mac"), set when the view of a task running there is turned down before any
   * sealed stream starts, so the screen can say that Chrome's link is what is missing. Absent for the cloud's own browser.
   */
  readonly chrome?: string | undefined;
  /** When each step of getting this view up happened (see `ViewTiming`). */
  readonly timing?: ViewTiming | undefined;
  /**
   * The view was live and the phone's own connection to it was lost (the chat's, the `/view` connection's, or a handshake that never completed): it is asked for
   * again, and the screen says "Reconnecting…", never the words of a first start. Set from the loss to the first picture of the view that answers it, or until the
   * view ends for good. While it stands the hold is the last holder's: the edge keeps it (one lease for a held view), and the holder shown once the view is
   * offered again is the run's own held state (`ViewParts.held`), not anything this device remembers.
   */
  readonly reconnecting?: boolean | undefined;
  /** The edge ended a view the person held (the lease lapsed, the window or Chrome went): the screen says in one line that Sylo has the browser again, with Take control. */
  readonly tookBack?: boolean | undefined;
}

/**
 * When each step of getting a view up happened, in the view's clock (milliseconds; only differences mean anything). It holds numbers and
 * nothing of any page: it is what the speed of a preview is measured by. `askedAt` is the first time this wait asked for the view; a view asked
 * for again after it lapsed keeps it and counts in `reopens`, and the marks after it are the last try's.
 */
export interface ViewTiming {
  /** `view_open` sent. */
  readonly askedAt?: number;
  /** The offer came back. */
  readonly offeredAt?: number;
  /** The view's socket to the edge opened. */
  readonly socketOpenAt?: number;
  /** The stream said it is live (its peer connected). */
  readonly phaseLiveAt?: number;
  /** The first frame was on screen (a decoded picture on the web, the peer's stats on phones, the first sealed picture). */
  readonly firstFrameAt?: number;
  /** How many times the view was asked for again after the first ask. */
  readonly reopens: number;
}

/** No ask yet. */
export const NO_TIMING: ViewTiming = Object.freeze({ reopens: 0 });

/** How a view's wait ended: its first frame, a refusal, or the screen leaving before either. */
export type TimingOutcome = "frame" | "refused" | "left";

/** What is said of a view's timing, once: whole milliseconds from the ask to each step (absent when the step never came), and fixed codes. */
export interface ViewTimingReport {
  readonly outcome: TimingOutcome;
  readonly offerMs?: number;
  readonly socketMs?: number;
  readonly liveMs?: number;
  readonly frameMs?: number;
  readonly reopens: number;
  readonly sealed: boolean;
  /** Your Sylo's code when it refused. */
  readonly code?: string;
}

/** The report for `timing`: each step as the time from the ask, whole milliseconds. */
export function timingReport(
  timing: ViewTiming,
  outcome: TimingOutcome,
  extra: { readonly sealed?: boolean; readonly code?: string | undefined } = {},
): ViewTimingReport {
  const from = timing.askedAt;
  const ms = (at: number | undefined): number | undefined => (from === undefined || at === undefined ? undefined : Math.max(0, Math.round(at - from)));
  const offerMs = ms(timing.offeredAt);
  const socketMs = ms(timing.socketOpenAt);
  const liveMs = ms(timing.phaseLiveAt);
  const frameMs = ms(timing.firstFrameAt);
  return {
    outcome,
    ...(offerMs === undefined ? {} : { offerMs }),
    ...(socketMs === undefined ? {} : { socketMs }),
    ...(liveMs === undefined ? {} : { liveMs }),
    ...(frameMs === undefined ? {} : { frameMs }),
    reopens: timing.reopens,
    sealed: extra.sealed === true,
    ...(extra.code === undefined ? {} : { code: extra.code }),
  };
}

/**
 * What is said of a view the person is driving (or has asked to), every `DRIVE_EVERY_MS`: flags, counts and fixed codes, nothing of any page or of
 * what was typed. It tells a view that holds control and shows frames from one that does not: `host` is neko's word that this view holds control,
 * `held` the server's word that the task is in the person's hands, and `wants` that they asked for it here; the screen shows its driving controls
 * for `host`, or for `wants` with `held`.
 */
export interface ViewDriveReport {
  readonly host: boolean;
  readonly wants: boolean;
  readonly held: boolean;
  readonly phase: ViewPhase;
  /** neko's input channel is open. */
  readonly channel: boolean;
  /** A view of the person's own Chrome, which has no stream and no frames. */
  readonly sealed: boolean;
  /** Milliseconds since the person began driving this view. */
  readonly ms: number;
  /** Frames of the video decoded so far, and since the last report; absent when the stream cannot say or has none. */
  readonly frames?: number;
  readonly framesNew?: number;
  /** Input messages sent to the box, and dropped because this view did not hold control or its channel was not open. */
  readonly inputs: number;
  readonly dropped: number;
  /**
   * What neko itself says of this stream, apart from the run's hold (`host`): its session holds the mouse, and how many inputs went in and were dropped since the
   * last report. Taps that go in while `host` is true and `nekoHost` is false, or that are dropped, are the signs of a view that says it has control and has none.
   */
  readonly nekoHost?: boolean;
  readonly inputsNew?: number;
  readonly droppedNew?: number;
}

/** The streams whose first frame the web's video can report (`frameShown`): each tells its view's timing. */
const framed = new WeakMap<PeerStream, () => void>();

/** The web's `<video>` showed the first frame of `stream`: its view's timing gets the mark (phones tell it from the peer's stats instead). */
export function frameShown(stream: PeerStream): void {
  framed.get(stream)?.();
}

/** What a screen holds while it shows a task's view. */
export interface ViewHandle {
  getState(): ViewState;
  subscribe(listener: () => void): () => void;
  /** Takes the browser over (rule 341): asked for at once on an open view, or as soon as one is offered. */
  take(): void;
  /**
   * The person chooses a tab of the window the view shows (one of `tabs`), as a tap on Chrome's own tab strip would. It is theirs to make with the browser in their hands:
   * when they hold it the choice is sent; when they do not it is kept, and made the moment the browser is theirs (the screen asks for it as it does for any take).
   */
  chooseTab(id: string): void;
  /**
   * Hands the browser back (rule 341). `asked`: the person pressed Hand back on a hold this view never took (it outlived the app that took it): it is
   * given back through this view all the same.
   */
  giveBack(asked?: boolean): void;
  /**
   * Drops a take that waits for the box (the task went back to waiting for a browser): nothing is taken and nothing is handed back, so the task
   * is not taken the moment it starts, before it has a browser to show.
   */
  cancelTake(): void;
  /** Takes the lease of an `idle` view (the card's Watch), so it streams now, and any other task's stream stops. */
  watch(): void;
  /**
   * Asks again, with the tries from the start, for a view the box turned down as `unavailable` and that is no longer being asked for: the screen
   * tells the task has a browser now (it was queued for one, and the asks ran out before its turn came).
   */
  retry(): void;
  /** Input for the box, sent only while this view holds control. */
  send(messages: readonly ArrayBuffer[]): void;
  /** The shape of the picture's frame, in points, which the box's screen follows while this view holds control. */
  viewport(width: number, height: number): void;
  /** Text for the box's clipboard, which the page then pastes: only while this view holds control. */
  setClipboard(text: string): void;
  release(): void;
}

/** What a drawn view was drawing, to be kept as its last picture: a stream's URL (read natively) or the JPEG of its newest picture. */
export type KeepSource = { readonly stream: string } | { readonly jpeg: Uint8Array };

export interface ViewParts {
  readonly socket: ViewSocketFactory;
  /**
   * A picture of the person's own Chrome arrived on a sealed view of `runId`: told so the task can keep a current thumbnail in memory for the screens that
   * list it (features/chat/browser/live/pictureThumb.ts). Never stored, logged or sent on.
   */
  readonly picture?: (runId: string, picture: Picture) => void;
  /** The edge answered a view of `runId` with `not_found`: the task is over, whatever this device last heard of it. */
  readonly gone?: (runId: string) => void;
  readonly peer: PeerFactory;
  readonly newId: () => string;
  /** What the page copied in the moment after the person's own tap or key while this device holds control, for the device's own clipboard. */
  readonly clipboard?: (copy: PageCopy) => void;
  /** Whether an offer may be reached by any candidate: a local build's, to a box in Docker with no relay behind it (neko.ts). */
  readonly direct?: (offer: ViewOffer) => boolean;
  /** Whether the first frame is told from the peer's stats: on phones, whose video view tells of none (neko.ts). */
  readonly framesFromStats?: boolean;
  /**
   * This window has no WebRTC (the Linux app's web view): the cloud's browser is watched as pictures the box sends on the view's socket, and driven with
   * neko's JSON events on it, with no peer connection (neko.ts). Left out, nothing changes for the window.
   */
  readonly pictures?: boolean;
  readonly later?: (ms: number, run: () => void) => () => void;
  /**
   * Whether a view that has lost its last screen is worth keeping past `LINGER_MS`, up to `WARM_LINGER_MS`: the app is in front and a screen that lists
   * tasks is showing, where the person is likely to open the same task again. Read when the short linger ends, and again when `warmChanged` says it changed.
   */
  readonly warm?: () => boolean;
  /** A screen may have started or stopped holding a view (`holdsScreen`): what the app's presence keeps its connection for through a short trip reads it. */
  readonly holding?: () => void;
  /**
   * A cloud stream that had drawn its first frame is let go (the connection dropped, the box ended the view, the screen went): asked to keep the phone's
   * last picture of it (`last-frames.ts`), in memory only, so the screen that comes back stands on it. Left out, nothing is kept.
   */
  readonly keepFrame?: (runId: string, source: KeepSource, why: "leave" | "hidden") => void;
  /** A step on the way to a live view happened (`view_open`, `view_offer`, `view_refused:<code>`, `phase:<phase>`, `first-frame`): the phone harness's trace, content-free. */
  readonly trace?: (mark: string, runId?: string) => void;
  /** Whether the app is in the background, its connection kept for a short trip: a picture that comes is kept as the newest and counted, not drawn, and drawn when `shown` says the app is back. */
  readonly hidden?: () => boolean;
  /** Hears the app come back in front (or start again) after it was hidden: the newest picture kept meanwhile is drawn then. */
  readonly shown?: (listener: () => void) => () => void;
  /** A clock that stands still while the app is in the background, for how long a sealed view's pictures have been silent (`appPresence.now`); `now` without it. */
  readonly awake?: () => number;
  /** Hears `warm` change (the app going to the background, the last task screen going away): a view kept for it past the short linger then closes. */
  readonly warmChanged?: (listener: () => void) => () => void;
  /** The clock, which a test may give. */
  readonly now?: () => number;
  /** Told once for each wait on a view: how long each step took (numbers and fixed codes only). */
  readonly report?: (report: ViewTimingReport) => void;
  /** Told every `DRIVE_EVERY_MS` while the person drives a view or has asked to (flags and counts only). */
  readonly drive?: (report: ViewDriveReport) => void;
  /** Whether the server says the task is in the person's hands now. */
  readonly held?: (runId: string) => boolean;
  /**
   * Whether the task waits for a browser another task has: it has none to take, and a take kept for its start would hold it before it opened a
   * page, so it never began. Such a task is not taken, wherever the ask comes from.
   */
  readonly queued?: (runId: string) => boolean;
  /** What this device does for a view of a task in the person's own Chrome, which is sealed to the extension; none leaves such a view unsupported. */
  readonly sealed?: SealedViewDevice;
}

/** The box's screen until neko says otherwise: a desktop, which the box keeps unless a phone or a window holds control (apps/browser/image/neko.yaml). */
export const BOX_SCREEN = Object.freeze({ width: 1920, height: 1200 });
/** How long a view outlives the last screen that let it go: a card handing over to the full view keeps the same stream. */
const LINGER_MS = 8000;
/**
 * How long a view stays open after the full view is left while the app is in front and a screen that lists tasks (the Computers tab, the task list, a
 * full view) is showing: coming back to a tile within it opens the view at once, where a cold one takes about five seconds. Never more than
 * `LINGER_MS` when the app is in the background or no such screen shows (`warm` in `ViewParts`), so it costs a phone nothing it is not looking at.
 */
export const WARM_LINGER_MS = 30_000;
/**
 * How long a change in `warm` waits before a kept view is closed for it: opening a task from a tile blurs the screen that listed it (it lets go of its stills)
 * a moment before the full view takes the view, and that must not close the one about to be used.
 */
const COOL_GRACE_MS = 1000;
/** How long a freed lease waits before it goes to a card that was idle: a card handing over to the full view keeps it. */
const PROMOTE_MS = 400;
/** How long a take that waits for the hands in the way to be free (`takeWhenFree`) stands: a hand-back that never lands takes nothing a minute later. */
const TAKE_AFTER_MS = 15_000;
/** How long before a view that lapsed, or whose box was still starting, is asked for again while it is in use; and how often. */
const REOPEN_MS = 2000;
const REOPENS = 5;
/** The longest wait between two asks for a view the person holds, which is asked for as long as the lease stands. */
const HOLD_REOPEN_MAX_MS = 10_000;
/** How long a tab the person chose before the browser was theirs is kept for the moment it is. */
const TAB_WANTED_MS = 15_000;
/**
 * A view of the person's own Chrome that lapsed is asked for once more; after that the edge's word asks again, when that Chrome is back online (`#hostBack`),
 * for as long as a screen shows the view. A count of asks says nothing about when a computer wakes, so none is kept for it.
 */
const OWN_REOPENS = 1;
/**
 * A view of the cloud's box turned down as `unavailable` is the box still starting (a cold start takes 20 to 40 s). Each ask is a small refusal, and the
 * box is ready somewhere between two asks, so it is asked for every second for as long as a cold start may take, not at 2, 4, 6, 8 and 10 s (up to 8 s
 * of waiting after the box was up, and a give-up at 30 s).
 */
export const BOX_REOPEN_MS = 1000;
/**
 * A view turned down `no_window` is asked for again at the task's own next change, at most this often. No count is kept: the edge opens a window for a task that waits
 * on the person, so a refusal here is a moment's, and a screen that shows the view goes on asking at the task's pace for as long as it shows it.
 */
const NO_WINDOW_ASK_MS = 2000;
export const BOX_REOPENS = 90;
/** The code of a view whose extension is online and answers no offer: it is older than background-key offers. */
export const UPDATE_EXTENSION = "update_extension";

/**
 * The code of a browser's view of the person's own Chrome that the edge turned down because a sign-in from the person's Vault was typed into the task's
 * page (client protocol, rule 729), which only a full device may watch. The edge says so as `device_required` with the reason `fill`; this is its name here.
 */
export const SIGNED_IN_WITH_VAULT = "vault_signin";

/**
 * The code a screen keeps for a refused view: the edge's reason when it gave one (client protocol, rule 338; from 1.265 a `device_required` says whether a
 * sign-in was typed into the page, `fill`, or the browser's login carries no right to watch, `no_view`), else the edge's own code. Never a guess from this
 * browser's stored grant: an edge that gives no reason is shown as it always was.
 */
export function refusalCode(event: { readonly code: string; readonly reason?: string | undefined }): string {
  if (event.code !== "device_required") {
    return event.code;
  }
  if (event.reason === "fill") {
    return SIGNED_IN_WITH_VAULT;
  }
  return event.reason === "no_view" ? "no_view" : event.code;
}
/** How often a view the person drives is told of in the log. */
export const DRIVE_EVERY_MS = 10_000;
/** How long a report waits for the peer's stats. */
const DRIVE_STATS_MS = 2000;

/** A device that makes no sealed view: such a view ends as soon as it starts. */
const NO_SEALED_DEVICE: SealedViewDevice = Object.freeze({ begin: async () => undefined, computer: () => undefined, forget: () => undefined });

/** The clock the timing marks read when none is given: monotonic where the platform has one. */
const MONOTONIC = (): number => (typeof performance !== "undefined" ? performance.now() : Date.now());

const LATER = (ms: number, run: () => void): (() => void) => {
  const timer = setTimeout(run, ms);
  return () => clearTimeout(timer);
};

const INITIAL: ViewState = Object.freeze({
  phase: "opening",
  stream: undefined,
  firstFrame: false,
  screen: BOX_SCREEN,
  holdsControl: false,
  wantsControl: false,
  focused: false,
  focusSeq: 0,
});

/**
 * What was told beside a picture is no longer told once the picture is gone, unless the same change says it again: the window's tabs (a list of nothing without the
 * window's picture) and what became of the person's last input on it.
 */
function goneWithPicture(change: Partial<ViewState>): Partial<ViewState> {
  return { ...("tabs" in change ? {} : { tabs: undefined }), ...("input" in change ? {} : { input: undefined }) };
}

class TaskView {
  readonly runId: string;
  // `users`, `requestId` and `view` are what `holdsScreen` reads: each is set through here, so the one place that tells the app's presence (the keeper
  // behind it) cannot be forgotten by a path that opens, re-asks, loses or lets go of a view.
  #users = 0;
  #requestId: string | undefined;
  #view: string | undefined;
  /** Told after `users`, `requestId` or `view` changed. */
  onHeld: (() => void) | undefined;
  /** Told, before the state changes, that a view that had drawn its first frame is not the state's any more: what it was drawing (see `drawn`). */
  onDrawnLeaving: ((source: KeepSource | undefined) => void) | undefined;
  get users(): number {
    return this.#users;
  }
  set users(value: number) {
    if (value !== this.#users) {
      this.#users = value;
      this.onHeld?.();
    }
  }
  get requestId(): string | undefined {
    return this.#requestId;
  }
  set requestId(value: string | undefined) {
    if (value !== this.#requestId) {
      this.#requestId = value;
      this.onHeld?.();
    }
  }
  get view(): string | undefined {
    return this.#view;
  }
  set view(value: string | undefined) {
    if (value !== this.#view) {
      this.#view = value;
      this.onHeld?.();
    }
  }
  /** How many of the users are ambient (the chat's cards). */
  ambient = 0;
  readonly pictures = new PictureSlot();
  state: ViewState = { ...INITIAL, pictures: this.pictures };
  readonly listeners = new Set<() => void>();
  /** The view whose sealed stream just ended on its own (its connection closed), until the edge's word of the end comes or another view is opened: that word still names it. */
  closedView: string | undefined;
  stream: NekoStream | SealedStream | undefined;
  /** The view's connection opened with `view_open` (capability `view_late_session`), until the offer takes it or it is dropped. */
  early: EarlyView | undefined;
  linger: (() => void) | undefined;
  /** The view is in the long part of its linger (`WARM_LINGER_MS`): it closes at once when `warm` stops holding. */
  warmLinger: boolean = false;
  reopen: (() => void) | undefined;
  reopens = 0;
  /** When the edge last turned the view down for lack of a window (`no_window`). */
  noWindowAt = 0;
  /** The task's update (`ViewChat.runStamp`) as it stood when the view was last turned down for lack of a window: the task's next call is a new one. */
  noWindowStamp: unknown;
  /** The task had an update since the view was turned down (and none has been asked for since). */
  noWindowUpdated = false;
  /** The edge ended the view because the task or its box is over: nothing comes back for it. */
  finished: boolean = false;
  /** This device held the browser and handed it back while no view was open: a new view takes it and hands it back (rule 343). */
  handingBack: boolean = false;
  /** The hand-back is the person's press on a hold this device never took (`giveBack(asked)`): the new view only hands back, it takes nothing first. */
  handBackOnly: boolean = false;
  /** An offer that came while no screen showed the task (a warm, or a view lingering): kept, and streamed only when a screen uses it. */
  pending: ViewOffer | undefined;
  /** Told after each change of state, so a view that waits on the hands of another notices they are free. */
  after: (() => void) | undefined;
  /** The person asked for the browser before a sealed view had drawn a picture: the sealed `take` goes with the first one. */
  taking: boolean = false;
  /** The tab the person chose before the browser was theirs, and when: chosen the moment it is, if that is soon (`TAB_WANTED_MS`). */
  tabWanted: { readonly id: string; readonly at: number } | undefined;
  /**
   * The id of the view the edge may still hold for this task's person after the phone's own connection was lost under a held view: only so that the screen
   * letting go of the task before the view came back can tell the edge to end it. It is not a memory of the hold (that is the run's held state).
   */
  leased: string | undefined = undefined;
  /** The view this device ended itself because the browser did not answer its fresh handshake (`lost`), until the edge's word of that end comes: that word is an echo, and changes nothing. */
  lostView: string | undefined;
  /**
   * The shape the screen draws this task's picture in, in points: the screen's, not any one stream's. Every stream the task gets (a view asked for anew after an
   * expiry or a loss, Watch again, the card's view and the full view's) is told it as it starts, so the page is never laid out for a screen that is not there.
   */
  shape: { readonly width: number; readonly height: number } | undefined = undefined;
  /** Lets the box's clipboard reach the device's only a moment after the person's own tap or key. */
  readonly copying: CopyGate;
  /** The wait's timing was told already. */
  reported: boolean = false;
  /** The driving being logged: when it began, the timer of the next report, and the frames and inputs as of the last. */
  drive: { readonly since: number; cancel: () => void; frames: number; inputs: number; dropped: number } | undefined;

  constructor(runId: string, now: () => number) {
    this.runId = runId;
    this.copying = new CopyGate(now);
  }

  /**
   * What the view that has drawn is drawing now, to be kept as its last picture: the stream's own URL (a stream of video, whose frame the phone reads
   * natively), else the newest picture of a view of pictures (`pictures.latest()`, not `state.picture`, which is the first one). None when there is nothing to name.
   */
  drawn(): KeepSource | undefined {
    const url = this.state.stream?.toURL?.();
    if (url !== undefined) {
      return { stream: url };
    }
    const picture = this.pictures.latest();
    return picture === undefined ? undefined : { jpeg: picture.jpeg };
  }

  /**
   * The one place a drawn view leaves (a stream or a view of pictures ended, let go, replaced, or the grace over): told before the change is made, and before the
   * picture slot is cleared, so the page that was on screen can be kept.
   */
  #drawnLeaving(next: ViewState): void {
    if (this.state.firstFrame && (!next.firstFrame || next.stream !== this.state.stream)) {
      this.onDrawnLeaving?.(this.drawn());
    }
  }

  set(change: Partial<ViewState>): void {
    // A box that says its screen with every picture says the same one almost every time: the same size is no change, and the object that held it stays, so
    // nothing that reads the state draws again for it (a picture a few times a second is already as much as the stage draws).
    const kept = this.state.screen;
    const unchanged = change.screen !== undefined && change.screen.width === kept.width && change.screen.height === kept.height;
    const next = {
      ...this.state,
      ...change,
      ...(unchanged ? { screen: kept } : {}),
      // a view that draws again is no longer reconnecting
      ...(change.firstFrame === true && this.state.reconnecting === true && !("reconnecting" in change) ? { reconnecting: undefined } : {}),
      // the person taking the browser again ends the line that said Sylo had it back
      ...("picture" in change && change.picture === undefined ? goneWithPicture(change) : {}),
      ...((change.holdsControl === true || change.wantsControl === true) && this.state.tookBack === true && !("tookBack" in change)
        ? { tookBack: undefined }
        : {}),
    };
    if ((Object.keys(change) as (keyof ViewState)[]).every((key) => next[key] === this.state[key])) {
      return;
    }
    this.#drawnLeaving(next);
    if (change.picture === undefined && "picture" in change) {
      this.pictures.clear();
    }
    this.state = next;
    if (change.wantsControl !== undefined && this.stream instanceof NekoStream) {
      // the press on Take control is where the cloud stream's settling begins (core/browser/neko.ts), before the hold is here
      this.stream.wants(change.wantsControl);
    }
    for (const listener of [...this.listeners]) {
      listener();
    }
    this.after?.();
  }
}

export class BrowserViews {
  readonly #chat: ViewChat;
  readonly #parts: ViewParts;
  readonly #later: (ms: number, run: () => void) => () => void;
  readonly #clock: () => number;
  readonly #views = new Map<string, TaskView>();
  /** The task that streams, or last did: another ambient screen waits while it is in use, a deliberate one takes it. */
  #lease: TaskView | undefined;
  #promoting: (() => void) | undefined;
  /** `#sync` is clearing what tasks wait on. */
  #syncing: boolean = false;
  readonly #unhear: () => void;
  readonly #unsubscribe: () => void;
  readonly #unwarm: (() => void) | undefined;
  readonly #unshown: (() => void) | undefined;
  #cooling: (() => void) | undefined;
  /** Whether the connection took views at the last change of the chat: it taking them again is the moment a view that was lost is asked for. */
  #taking = false;
  /** Whether each host of a shown task was connected at the last change of the chat, to tell the moment it comes back. */
  readonly #hostOnline = new Map<string, boolean>();
  /** Tasks whose take waits for the hands that are in the way to be free (`takeWhenFree`), and when it was asked. */
  readonly #takeAfter = new Map<string, number>();
  /** The app's grace ended on a cloud view that was live and shown: the return opens a spare view socket with the chat's (`resume`). */
  #wantedBack: boolean = false;
  /** The one spare view socket opened at the return, parked at the edge until a view asks for it (`#openEarly`) or `EARLY_VIEW_MS` passes. */
  #spare: EarlyView | undefined;

  constructor(chat: ViewChat, parts: ViewParts) {
    this.#chat = chat;
    this.#parts = parts;
    this.#later = parts.later ?? LATER;
    this.#clock = parts.now ?? MONOTONIC;
    this.#unhear = chat.onViews((event) => this.#heard(event));
    this.#unsubscribe = chat.subscribe(() => this.#retryWaiting());
    this.#unwarm = parts.warmChanged?.(() => this.#coolSoon());
    this.#unshown = parts.shown?.(() => this.#shown());
  }

  /** The app is back in front: a picture that came while it was hidden is drawn now, as the stream may send no other for a page that stays still. */
  #shown(): void {
    for (const task of this.#views.values()) {
      const picture = task.pictures.release();
      if (picture !== undefined) {
        this.#parts.picture?.(task.runId, picture);
      }
    }
  }

  #newTask(runId: string): TaskView {
    const task = new TaskView(runId, this.#parts.now ?? Date.now);
    let phase = task.state.phase;
    let drawn = task.state.firstFrame;
    task.after = () => {
      this.#sync();
      this.#driving(task);
      if (task.state.phase !== phase) {
        phase = task.state.phase;
        this.#parts.trace?.(`phase:${phase}${phase === "refused" && task.state.code !== undefined ? `:${task.state.code}` : ""}`, runId);
      }
      if (task.state.firstFrame !== drawn) {
        drawn = task.state.firstFrame;
        if (drawn) {
          this.#parts.trace?.("first-frame", runId);
        }
      }
    };
    task.onHeld = () => this.#heldChanged();
    task.onDrawnLeaving = (source) => this.#keepFrameOf(task, source, "leave");
    this.#views.set(runId, task);
    return task;
  }

  /**
   * A stream's own URL names its frames on the phone (native, memory only); a view of pictures keeps its newest picture's JPEG. Every way out says why it keeps
   * none (`kept:over`, `kept:nosource`, `kept:off`), so a leg that does not run is never silent.
   */
  #keepFrameOf(task: TaskView, source: KeepSource | undefined, why: "leave" | "hidden"): void {
    if (task.finished) {
      this.#parts.trace?.("kept:over", task.runId);
    } else if (source === undefined) {
      this.#parts.trace?.("kept:nosource", task.runId);
    } else if (this.#parts.keepFrame === undefined) {
      this.#parts.trace?.("kept:off", task.runId);
    } else {
      this.#parts.keepFrame(task.runId, source, why);
    }
  }

  /**
   * The app is going to the background: the frame of every stream a screen here shows and that has drawn is read now, while the stream is alive and the picture
   * still is, so a view that is lost before the person is back has a page to stand on whichever way it stops. (A read takes the frame out, an empty one keeps
   * nothing, and the newest one kept wins: this and the read when the stream leaves do not undo each other.)
   */
  keepDrawn(): void {
    for (const task of this.#views.values()) {
      if (task.users > 0 && task.state.firstFrame) {
        this.#keepFrameOf(task, task.drawn(), "hidden");
      }
    }
  }

  /** A view the person drives, or asked to, is told of every few seconds until they stop; a state that changes starts or ends it. */
  #driving(task: TaskView): void {
    const on = task.state.holdsControl || task.state.wantsControl;
    if (this.#parts.drive === undefined || on === (task.drive !== undefined)) {
      return;
    }
    if (!on) {
      task.drive?.cancel();
      task.drive = undefined;
      return;
    }
    const drive: NonNullable<TaskView["drive"]> = { since: this.#clock(), cancel: () => undefined, frames: 0, inputs: 0, dropped: 0 };
    task.drive = drive;
    const next = (): void => {
      drive.cancel = this.#later(DRIVE_EVERY_MS, () => {
        void this.#driveReport(task, drive).then(() => {
          if (task.drive !== drive) {
            return;
          }
          // No screen shows the task any more (the person left it held): the next screen that does starts the reports again.
          if (task.users === 0) {
            task.drive = undefined;
            return;
          }
          next();
        });
      });
    };
    next();
  }

  /** `answer`, or none once `ms` have passed: a stats call that never settles must not end the reports. */
  #within<T>(ms: number, answer: Promise<T | undefined>): Promise<T | undefined> {
    return new Promise((resolve) => {
      const cancel = this.#later(ms, () => resolve(undefined));
      void answer.then(
        (value) => {
          cancel();
          resolve(value);
        },
        () => {
          cancel();
          resolve(undefined);
        },
      );
    });
  }

  async #driveReport(task: TaskView, drive: NonNullable<TaskView["drive"]>): Promise<void> {
    const { stream, state } = task;
    const neko = stream instanceof NekoStream ? stream : undefined;
    const frames = neko === undefined ? undefined : await this.#within(DRIVE_STATS_MS, neko.framesDecoded());
    if (task.drive !== drive) {
      return;
    }
    const counts = neko?.drive;
    const report: ViewDriveReport = {
      host: state.holdsControl,
      wants: state.wantsControl,
      held: this.#parts.held?.(task.runId) === true,
      phase: state.phase,
      channel: counts?.channel === true,
      sealed: state.sealedTo !== undefined,
      ms: Math.max(0, Math.round(this.#clock() - drive.since)),
      ...(frames === undefined ? {} : { frames, framesNew: Math.max(0, frames - drive.frames) }),
      inputs: counts?.inputs ?? 0,
      dropped: counts?.dropped ?? 0,
      ...(counts === undefined
        ? {}
        : { nekoHost: counts.host, inputsNew: Math.max(0, counts.inputs - drive.inputs), droppedNew: Math.max(0, counts.dropped - drive.dropped) }),
    };
    drive.frames = frames ?? drive.frames;
    drive.inputs = counts?.inputs ?? drive.inputs;
    drive.dropped = counts?.dropped ?? drive.dropped;
    try {
      this.#parts.drive?.(report);
    } catch {
      // a report that fails changes nothing for the view
    }
  }

  /** A screen that waited on a task in the person's hands is told once the hands are free. */
  #sync(): void {
    const held = this.#lease;
    if (this.#syncing || (held !== undefined && held.users > 0 && this.#inHands(held))) {
      return;
    }
    const freed = [...this.#views.values()].filter((each) => each.state.blockedBy !== undefined);
    // The hands are free: a screen the person opened for a task that waited on them (its detail) streams now, the oldest first; a card stays
    // idle with its Watch.
    // (the screen whose person asked to take it goes first: its take is waiting for exactly this moment)
    const waiting = (each: TaskView) => each.users > each.ambient && each.state.phase === "idle";
    const next = freed.find((each) => waiting(each) && this.#takeAfter.has(each.runId)) ?? freed.find(waiting);
    // (each change below tells `after` again: that is not a new sync, or the next one would start before this one)
    this.#syncing = true;
    try {
      for (const each of freed) {
        each.set({ blockedBy: undefined, blockedRun: undefined });
      }
    } finally {
      this.#syncing = false;
    }
    // (the changes this makes tell `after` again: not a new sync, which would read the take as nothing to wait for before it is made)
    this.#syncing = true;
    try {
      if (next !== undefined && this.#grant(next, true)) {
        this.#restart(next);
        this.#takeIfWanted(next);
      }
    } finally {
      this.#syncing = false;
    }
    // the hands are free: a take that waited for them was made above or has nothing to wait for any more (never kept for a screen that comes later)
    this.#takeAfter.clear();
  }

  /**
   * Hands back the task that is in the person's hands on this device for `runId`'s screen: `runId` takes the browser too (`take`) the moment the hands are free,
   * or only streams (a screen that waits on the hands streams by itself once they are free). The task handed back is named by the waiting view's state
   * (`blockedRun`), never anything the caller made up. Returns that task, or undefined when no task of the person's hands stands in the way.
   */
  handsBlocking(runId: string): string | undefined {
    const held = this.#lease;
    if (held === undefined || held.runId === runId || held.users === 0 || !this.#inHands(held)) {
      return undefined;
    }
    return held.runId;
  }

  /** `runId` takes the browser as soon as the hands that are in the way are free: asked once, and lapsing, so a hand-back that never comes takes nothing later. */
  takeWhenFree(runId: string): void {
    this.#takeAfter.set(runId, this.#clock());
  }

  #takeIfWanted(task: TaskView): void {
    const at = this.#takeAfter.get(task.runId);
    if (at === undefined) {
      return;
    }
    this.#takeAfter.delete(task.runId);
    if (this.#clock() - at <= TAKE_AFTER_MS) {
      this.#take(task);
    }
  }

  /** A screen starts showing task `runId`'s view: the view is asked for if none is open, and kept until every user lets go. */
  use(runId: string, kind: ViewKind = "deliberate", shape?: { readonly width: number; readonly height: number }): ViewHandle {
    let task = this.#views.get(runId);
    if (task === undefined) {
      task = this.#newTask(runId);
    }
    const held = task;
    // The shape of the screen's stage, known before the view is asked for: the first `view_open` carries it, so the first picture is the phone's shape.
    if (shape !== undefined && held.shape === undefined) {
      held.shape = shape;
    }
    held.users += 1;
    if (kind === "ambient") {
      held.ambient += 1;
    }
    held.linger?.();
    held.linger = undefined;
    held.warmLinger = false;
    // (a view the box turned down as `unavailable` was only too early: a screen that comes is a new reason to try, as for any view)
    if (held.state.phase !== "refused" || held.state.code === "unavailable") {
      if (!this.#grant(held, kind === "deliberate")) {
        this.#idle(held);
      } else if (held.pending !== undefined) {
        // a view warmed or lingering for this screen: it streams now
        const offer = held.pending;
        held.pending = undefined;
        held.reopens = 0;
        void this.#connect(held, offer);
      } else if (held.requestId === undefined && held.view === undefined) {
        // a screen the person opened is a new reason to try: the tries start again
        held.reopens = 0;
        held.reported = false;
        held.set({ timing: undefined });
        this.#open(held);
      }
    }
    // a take that waited for the hands in the way: this screen got its view only now (the hands were free before it came), so the take is made here
    if (kind === "deliberate" && held.state.phase !== "idle") {
      this.#takeIfWanted(held);
    }
    // a screen that comes back to a view still held by the person: its reports start again
    this.#driving(held);
    let released = false;
    return {
      getState: () => held.state,
      subscribe: (listener) => {
        held.listeners.add(listener);
        return () => held.listeners.delete(listener);
      },
      take: () => this.#take(held),
      chooseTab: (id) => this.#chooseTab(held, id),
      giveBack: (asked) => this.#giveBack(held, asked === true),
      cancelTake: () => this.#cancelTake(held),
      watch: () => this.#watch(held),
      retry: () => this.#retry(held, kind === "deliberate"),
      send: (messages) => {
        // (the person acting on the page opens the moment in which what it copies may reach this device)
        if (activates(messages)) {
          held.copying.touch();
        }
        held.stream?.send(messages);
      },
      viewport: (width, height) => {
        held.shape = { width, height };
        held.stream?.viewport(width, height);
      },
      setClipboard: (text) => {
        held.copying.pasted(text);
        held.stream?.setClipboard(text);
      },
      release: () => {
        if (!released) {
          released = true;
          this.#release(held, kind);
        }
      },
    };
  }

  /**
   * Opens task `runId`'s view a moment before a screen asks for it (a press that is about to open one): kept for the linger, then closed if
   * nothing used it. Does nothing while another task streams, or when the view is open already, and never for a task in the person's own Chrome
   * (its run names a host): that view is sealed and opens only on their press, never a moment before it.
   */
  warm(runId: string): void {
    if (this.#views.has(runId) || !this.#chat.takesViews || this.#chat.hostOf(runId) !== undefined) {
      return;
    }
    const held = this.#lease;
    if (held !== undefined && held.users > 0 && (this.#busy(held) || this.#inHands(held))) {
      return;
    }
    const task = this.#newTask(runId);
    this.#grant(task, false);
    this.#open(task);
    this.#lingerThen(task);
  }

  /**
   * Drops the take of task `runId` that waits for the box (the task went back to waiting for a browser), whether or not a screen shows it. Nothing
   * is taken, and nothing is handed back.
   */
  cancelTake(runId: string): void {
    const task = this.#views.get(runId);
    if (task !== undefined) {
      this.#cancelTake(task);
    }
  }

  #heldAs: boolean | undefined;

  /** One place for "a screen holds a view" to reach the app's presence and the native keeper behind it: told once for each change of `holdsScreen`, from every path. */
  #heldChanged(): void {
    const now = this.holdsScreen();
    if (now !== this.#heldAs) {
      this.#heldAs = now;
      this.#parts.holding?.();
    }
  }

  /** Whether a screen here shows a view that is open, or being asked for: what the app keeps its connection for through a short trip to the background. */
  holdsScreen(): boolean {
    for (const task of this.#views.values()) {
      if (task.users > 0 && (task.view !== undefined || task.requestId !== undefined)) {
        return true;
      }
    }
    return false;
  }

  /** The tasks whose view a screen here shows, open or being asked for: the ones the app keeps a picture of as it goes to the background. */
  heldRuns(): readonly string[] {
    return [...this.#views.values()].filter((task) => task.users > 0 && (task.view !== undefined || task.requestId !== undefined)).map((task) => task.runId);
  }

  /**
   * The app's grace in the background is over, or its connection was lost inside it: every view here is closed and says so to the edge while the connection can
   * still carry it (`view_close`: the edge hands back a detached lease in the person's own Chrome on it, while a cloud box's task the person took control of
   * stays held while they are away, rule 343, so their control is never silently revoked). A screen that showed a live view keeps showing it, as reconnecting over its last picture and with no hold, and the view
   * is asked for again the moment the connection takes views again (`#retryWaiting`), not after a reopen timer, which does not run in the background.
   */
  closeAll(): void {
    for (const task of [...this.#views.values()]) {
      const shown = task.users > 0;
      const wasLive = task.state.phase === "live" || task.state.reconnecting === true;
      if (!this.#busy(task) && task.leased === undefined && !(shown && wasLive)) {
        continue;
      }
      task.drive?.cancel();
      task.drive = undefined;
      this.#tell(task, "left");
      this.#close(task);
      task.taking = false;
      task.handingBack = false;
      task.handBackOnly = false;
      const again = shown && wasLive && !task.finished;
      if (again && this.#chat.hostOf(task.runId) === undefined) {
        this.#wantedBack = true;
      }
      task.set({
        phase: "ended",
        stream: undefined,
        firstFrame: false,
        holdsControl: false,
        wantsControl: false,
        heldElsewhere: false,
        movedAway: undefined,
        focused: false,
        stale: undefined,
        settling: undefined,
        away: undefined,
        reconnecting: again ? true : undefined,
        retrying: again,
      });
    }
  }

  /**
   * The app is back and the chat's connection is being made again (the same tick): when the grace ended on a cloud view that was live and shown, ONE spare view
   * socket is opened now, with the token in hand, so its setup (the longest step after the offer) runs under the chat's own. The edge parks it passing nothing; the
   * view that asks next takes it (`#openEarly`) and presents its offer's session on it. None is opened after a short trip (no `closeAll`), without a token in hand
   * (nothing is renewed on this path), when the last welcome did not say `view_late_session`, or for a sealed task; it is wanted once.
   */
  resume(): void {
    const wanted = this.#wantedBack;
    this.#wantedBack = false;
    if (!wanted || this.#spare !== undefined || this.#chat.lateViewsSaid !== true) {
      return;
    }
    const endpoint = this.#chat.heldViewEndpoint?.();
    if (endpoint === undefined) {
      return;
    }
    this.#spare = this.#newEarly(
      endpoint,
      () => this.#parts.trace?.("view:spare"),
      (early) => {
        if (this.#spare === early) {
          this.#spare = undefined;
        }
      },
    );
  }

  /** The app went to the background: no return is wanted by a trip that has not ended its grace yet, and a spare unclaimed is let go. */
  hide(): void {
    this.#forgetSpare();
  }

  #forgetSpare(): void {
    this.#wantedBack = false;
    this.#spare?.drop();
    this.#spare = undefined;
  }

  /** How task `runId`'s view stands on this device, asking for nothing; undefined when no screen here has it open. */
  stateOf(runId: string): ViewState | undefined {
    return this.#views.get(runId)?.state;
  }

  /** The chat let go: every view closes, and nothing is heard any more. */
  dispose(): void {
    for (const task of this.#views.values()) {
      task.drive?.cancel();
      task.drive = undefined;
    }
    this.#unhear();
    this.#unsubscribe();
    this.#unwarm?.();
    this.#unshown?.();
    this.#cooling?.();
    this.#cooling = undefined;
    this.#promoting?.();
    for (const task of this.#views.values()) {
      this.#tell(task, "left");
      this.#close(task);
    }
    this.#views.clear();
    this.#lease = undefined;
    this.#forgetSpare();
  }

  /** Whether a screen still wants task `task`'s view and it is streaming, being asked for, or about to be asked for again. */
  #busy(task: TaskView): boolean {
    return task.view !== undefined || task.requestId !== undefined || task.reopen !== undefined;
  }

  /**
   * Gives `task` the lease. Held by another task that is in use, it goes only to a deliberate screen, and the other falls idle (its stream
   * closes; its card keeps its still). Any view lingering after its last screen is over now: one task streams.
   */
  #grant(task: TaskView, deliberate: boolean): boolean {
    const held = this.#lease;
    if (held !== undefined && held !== task && held.users > 0 && (this.#busy(held) || this.#inHands(held))) {
      // what the person holds, or is handing back, never goes idle under them: the newcomer waits
      if (!deliberate || this.#inHands(held)) {
        if (this.#inHands(held)) {
          task.set({ blockedBy: "hands", blockedRun: held.runId });
        }
        return false;
      }
      this.#idle(held);
    }
    this.#lease = task;
    task.set({ blockedBy: undefined, blockedRun: undefined });
    for (const other of [...this.#views.values()]) {
      // a hand-back on its way keeps its view open until its offer arrives (`#lingerThen`)
      if (other !== task && other.users === 0 && this.#busy(other) && !other.handingBack) {
        this.#close(other);
        this.#views.delete(other.runId);
      }
    }
    return true;
  }

  /**
   * Whether the person holds task `task`'s browser, is taking it, or is handing it back: its view is theirs, not the lease's to close. Only
   * while a view is there or on its way, so a hand-back that was refused, or a view that ended, holds nothing.
   */
  #inHands(task: TaskView): boolean {
    return this.#busy(task) && (task.state.holdsControl || task.state.wantsControl || task.handingBack);
  }

  /** `task` is shown but not streaming: its view is closed, and its Watch takes the lease. */
  #idle(task: TaskView): void {
    // the wait it had is over: told as left, and the next one is measured afresh (`#restart`)
    this.#tell(task, "left");
    this.#close(task);
    task.reopens = 0;
    task.set({
      phase: "idle",
      reconnecting: undefined,
      tookBack: undefined,
      endedBecause: undefined,
      retrying: false,
      stream: undefined,
      picture: undefined,
      firstFrame: false,
      holdsControl: false,
      heldElsewhere: false,
      movedAway: undefined,
      wantsControl: false,
      focused: false,
      stale: undefined,
      settling: undefined,
      away: undefined,
      code: undefined,
    });
  }

  #watch(task: TaskView): void {
    if (task.users === 0 || (task.state.phase !== "idle" && task.state.phase !== "refused" && task.state.phase !== "ended")) {
      return;
    }
    if (!this.#grant(task, true)) {
      return;
    }
    this.#restart(task);
  }

  #retry(task: TaskView, deliberate: boolean): void {
    const { phase, code } = task.state;
    if (task.users === 0 || phase !== "refused" || code !== "unavailable" || task.requestId !== undefined || task.view !== undefined) {
      return;
    }
    if (this.#grant(task, deliberate)) {
      task.reopen?.();
      task.reopen = undefined;
      this.#restart(task);
    }
  }

  /** Starts `task`'s view afresh: the tries from the start and a new wait to measure, not the idle stretch before it. */
  #restart(task: TaskView): void {
    task.reopens = 0;
    task.reported = false;
    task.set({ timing: undefined });
    if (task.requestId === undefined && task.view === undefined) {
      this.#open(task);
    }
  }

  /** The lease is free: the oldest idle card that is in use takes it, a deliberate screen before an ambient one. */
  #promote(): void {
    this.#promoting?.();
    this.#promoting = this.#later(PROMOTE_MS, () => {
      this.#promoting = undefined;
      const held = this.#lease;
      if (held !== undefined && held.users > 0 && (this.#busy(held) || this.#inHands(held))) {
        return;
      }
      const waiting = [...this.#views.values()].filter((each) => each.users > 0 && each.state.phase === "idle");
      const next = waiting.find((each) => each.users > each.ambient) ?? waiting[0];
      if (next !== undefined && this.#grant(next, false)) {
        this.#restart(next);
      }
    });
  }

  /**
   * Closes `task` after the linger unless a screen came back to it. With `keepWarm` (the last screen of a task let go), a view is kept on to
   * `WARM_LINGER_MS` while the app is in front of a screen that lists tasks, and closed the moment that stops holding (`#coolDown`).
   */
  #lingerThen(task: TaskView, keepWarm = false): void {
    task.linger?.();
    task.warmLinger = false;
    task.linger = this.#later(LINGER_MS, () => {
      task.linger = undefined;
      if (keepWarm && task.users === 0 && !task.handingBack && this.#parts.warm?.() === true) {
        task.warmLinger = true;
        task.linger = this.#later(WARM_LINGER_MS - LINGER_MS, () => {
          task.linger = undefined;
          task.warmLinger = false;
          this.#expire(task);
        });
        return;
      }
      this.#expire(task);
    });
  }

  /** The linger is over: a view no screen came back to closes. A hand-back on its way waits for its view's offer, which then closes it. */
  #expire(task: TaskView): void {
    if (task.users === 0 && !task.handingBack) {
      this.#tell(task, "left");
      this.#close(task);
      // (no screen shows it any more: the last frame of the page is not kept)
      if (task.state.picture !== undefined) {
        task.set({ picture: undefined, stale: undefined });
      }
      this.#views.delete(task.runId);
      this.#promote();
    }
  }

  /** `warm` changed: looked at again after a moment (`COOL_GRACE_MS`), so a screen about to take the view still finds it. */
  #coolSoon(): void {
    this.#cooling?.();
    this.#cooling = this.#later(COOL_GRACE_MS, () => {
      this.#cooling = undefined;
      this.#coolDown();
    });
  }

  /** `warm` stopped holding (the app went to the background, or no task screen shows): a view kept on past the short linger closes now. */
  #coolDown(): void {
    if (this.#parts.warm?.() === true) {
      return;
    }
    for (const task of [...this.#views.values()]) {
      if (task.warmLinger) {
        task.linger?.();
        task.linger = undefined;
        task.warmLinger = false;
        this.#expire(task);
      }
    }
  }

  /** Asks the edge for `task`'s view. `quiet`: a turned-down view is asked for again without the screen showing it opening (its refusal stays until the answer). */
  #open(task: TaskView, quiet: boolean = false): void {
    task.reopen?.();
    task.reopen = undefined;
    if (!this.#chat.takesViews) {
      // (no connection that takes views right now: a view that may be served again keeps its hold for the connection's return, which asks again)
      task.set({
        phase: "unsupported",
        stream: undefined,
        ...(task.state.reconnecting === true ? {} : { holdsControl: false }),
        heldElsewhere: false,
        movedAway: undefined,
      });
      return;
    }
    task.requestId = this.#parts.newId();
    task.finished = false;
    task.closedView = undefined;
    task.lostView = undefined;
    const before = task.state.timing;
    task.set({
      ...(quiet ? {} : { phase: "opening", code: undefined }),
      stream: undefined,
      // (a view the connection's loss left with the edge is asked for again reconnecting with the last holder: the offer says who holds, from the run's held state)
      ...(task.state.reconnecting === true ? {} : { holdsControl: false, tookBack: undefined }),
      heldElsewhere: false,
      movedAway: undefined,
      away: undefined,
      endedBecause: undefined,
      timing: { askedAt: before?.askedAt ?? this.#clock(), reopens: before?.askedAt === undefined ? 0 : before.reopens + 1 },
    });
    this.#chat.openView(task.requestId, task.runId, this.#shapeFor(task), thisScreen());
    this.#parts.trace?.("view_open", task.runId);
    this.#openEarly(task);
  }

  /** The view's connection opened for its offer is let go. */
  #dropEarly(task: TaskView): void {
    task.early?.drop();
    task.early = undefined;
  }

  /**
   * A cloud view's connection is opened with the request, not after the offer, when the connection speaks `view_late_session`: its setup (the longest step after
   * the offer) then runs while the offer is on its way, and the offer's session is presented on it (`NekoStream`). A view of the person's own Chrome is sealed and
   * opens none; a connection that does not speak the capability opens it after the offer, as before. One that dies before the offer is made again then.
   */
  #openEarly(task: TaskView): void {
    this.#dropEarly(task);
    if (this.#chat.opensViewEarly !== true || this.#chat.hostOf(task.runId) !== undefined) {
      return;
    }
    // the spare opened at the return, if it is still alive, is this view's: no second socket, and its own 10 seconds go on from its opening
    const spare = this.#spare;
    this.#spare = undefined;
    if (spare !== undefined) {
      task.early = spare;
      spare.adopt((early) => {
        if (task.early === early) {
          task.early = undefined;
        }
      });
      this.#parts.trace?.("view:early", task.runId);
      return;
    }
    task.early = this.#newEarly(
      this.#chat.viewEndpoint(),
      () => this.#parts.trace?.("view:early", task.runId),
      (early) => {
        if (task.early === early) {
          task.early = undefined;
        }
      },
    );
  }

  /**
   * A view's connection opened before its offer: made now for an endpoint in hand, or once the promise of one is kept (and not dropped by then). `opened` marks it;
   * `gone` hears it let go, by `drop`, by the 10 seconds from its opening, or by the socket closing; `adopt` re-points `gone` when a view takes it over.
   */
  #newEarly(
    source: { readonly url: string; readonly token: string } | Promise<{ readonly url: string; readonly token: string }>,
    opened: () => void,
    gone: (early: EarlyView) => void,
  ): EarlyView {
    let socket: ViewSocket | undefined;
    let dead = false;
    let stop = (): void => undefined;
    let onGone = gone;
    const drop = (): void => {
      dead = true;
      stop();
      onGone(early);
      const made = socket;
      socket = undefined;
      if (made !== undefined) {
        made.onopen = null;
        made.onmessage = null;
        made.onclose = null;
        made.onerror = null;
        try {
          made.close(1000);
        } catch {
          // already closed
        }
      }
    };
    const open = (endpoint: { readonly url: string; readonly token: string }): ViewSocket | undefined => {
      if (dead) {
        return undefined;
      }
      const made = openEarlyView(this.#parts.socket, endpoint);
      made.onclose = () => drop();
      made.onerror = () => undefined;
      socket = made;
      opened();
      return made;
    };
    const ready = source instanceof Promise ? source.then(open, () => undefined) : Promise.resolve(open(source));
    const early: EarlyView = {
      ready,
      claim: () => stop(),
      drop,
      adopt: (next) => {
        onGone = next;
      },
    };
    stop = this.#later(EARLY_VIEW_MS, drop);
    return early;
  }

  /**
   * What becomes of the person's hold when `task`'s view ended. The phone's own connection closing under a view of the person's own Chrome (`lost`) says nothing of
   * the hold: the edge keeps one lease for a held view across the loss of either connection of the phone, so the view is reconnecting with the last holder and the
   * hold is not cleared. Any other end told by the edge (the lease lapsed, the window or Chrome went, the task is over) is a hold that really ended: it carries
   * nothing over, and the screen says in one line that Sylo has the browser again (`tookBack`) unless the task itself is over.
   */
  #holdAfterEnd(task: TaskView, event: Extract<ViewEvent, { readonly kind: "view_end" }>, sealed: boolean, over: boolean): Partial<ViewState> {
    const lost = event.reason === "lost";
    if (sealed && lost && this.#holdsOrTakes(task) && task.users > 0) {
      task.leased = event.view;
      return {};
    }
    task.leased = undefined;
    return {
      holdsControl: false,
      ...(over || sealed ? { wantsControl: false } : {}),
      ...(task.state.holdsControl && !over && !lost && event.reason !== "closed" ? { tookBack: true } : {}),
    };
  }

  /** Whether the person holds `task`'s view or is taking it. */
  #holdsOrTakes(task: TaskView): boolean {
    return task.state.holdsControl || task.state.wantsControl;
  }

  /**
   * Whether the person holds `task`'s browser while its view is asked for again: the view is reconnecting and either this device showed the hold or the run's own held
   * state (the edge's one lease) says it. Such a view is asked for for as long as the lease stands, never given up after a few tries.
   */
  #holding(task: TaskView): boolean {
    return task.state.reconnecting === true && (task.state.holdsControl || this.#parts.held?.(task.runId) === true);
  }

  /** The screen's shape for the ask, whole points (the cloud's box takes its shape from a view that holds control; the edge passes it on for a task in the person's own Chrome). */
  #shapeFor(task: TaskView): { readonly width: number; readonly height: number } | undefined {
    // (said whatever the run's host is known to be: the first ask comes before the run's update names it, and the edge reads the shape for a task in the person's own Chrome only)
    if (task.shape === undefined) {
      return undefined;
    }
    return { width: Math.round(task.shape.width), height: Math.round(task.shape.height) };
  }

  /**
   * A view that is reconnecting will not come back (the asks ran out, it was refused, the screen went): the hold it kept for that is not the person's any more (they
   * take control again), and the browser is theirs to have handed back.
   */
  #letHoldGo(task: TaskView): void {
    if (task.state.reconnecting === true) {
      // (the lease is not coming back, but this is not the end of the task: the phone's kept frame stays, it is forgotten only where a task ends, `#ended` and `not_found`)
      task.set({ holdsControl: false, wantsControl: false, focused: false, reconnecting: undefined, picture: undefined, stale: undefined });
    }
  }

  #heard(event: ViewEvent): void {
    if (event.kind === "view") {
      this.#answered(event);
    } else {
      this.#ended(event);
    }
  }

  #refused(task: TaskView, code: string): void {
    this.#letHoldGo(task);
    // The edge knows no such task: it ended while this device was away, so no hold of it stands, here or in the task's row.
    if (code === "not_found") {
      task.set({ holdsControl: false, wantsControl: false, focused: false });
      // (the task is over: the phone's last picture of its page is nobody's to stand on)
      forgetLastFrame(task.runId);
      this.#parts.gone?.(task.runId);
    }
    if (code === "no_window") {
      task.noWindowAt = this.#clock();
      task.noWindowStamp = this.#chat.runStamp?.(task.runId);
      task.noWindowUpdated = false;
    }
    // The box may still be starting, or their linked Chrome has not answered yet, or it is away: asked again while a screen shows the task, which the screen's wait says.
    const waits = code === "unavailable" || code === "chrome_offline";
    task.set({
      phase: "refused",
      // a view turned down is over: no frame of the page stands on it
      picture: undefined,
      stale: undefined,
      code,
      retrying: code === "chrome_offline" ? this.#chromeOnline(task) : waits && this.#mayAsk(task, code),
      ...this.#chromeOf(task),
    });
    this.#tell(task, "refused");
    if (waits) {
      this.#reopenLater(task, code);
    } else {
      task.handingBack = false;
      task.handBackOnly = false;
    }
  }

  #answered(event: Extract<ViewEvent, { readonly kind: "view" }>): void {
    const task = [...this.#views.values()].find((each) => each.requestId === event.requestId);
    if (task === undefined) {
      // An offer for a view no screen wants any more is closed at once, so its credential is revoked.
      if (event.outcome === "offered") {
        this.#chat.closeView(event.offer.view);
      }
      return;
    }
    task.requestId = undefined;
    this.#parts.trace?.(event.outcome === "refused" ? `view_refused:${event.code}` : `view_${event.outcome}`, task.runId);
    if (event.outcome !== "offered") {
      // (a refusal, or a connection that takes no views: the connection opened for the offer has nothing to wait for)
      this.#dropEarly(task);
    }
    switch (event.outcome) {
      case "offered":
        void this.#offered(task, event.offer);
        break;
      case "refused":
        if (event.code === "chrome_offline" && task.users > 0 && this.#parts.held?.(task.runId) === true) {
          // the person holds this browser: its Chrome being away is the lease's business (the edge keeps the hold), so the view is reconnecting, never "Waiting for Chrome"
          this.#reconnect(task);
        } else {
          this.#refused(task, refusalCode(event));
        }
        break;
      case "unsupported":
        task.handingBack = false;
        task.handBackOnly = false;
        this.#letHoldGo(task);
        task.set({ phase: "unsupported", picture: undefined, stale: undefined });
        break;
      default:
        this.#reopenLater(task);
    }
  }

  /** The edge turned the view down as `chrome_offline` for a run the person holds: it is asked for again, reconnecting with the last holder, for as long as the hold stands. */
  #reconnect(task: TaskView): void {
    task.set({
      phase: "ended",
      endedBecause: "lost",
      code: undefined,
      stream: undefined,
      firstFrame: false,
      away: undefined,
      heldElsewhere: false,
      movedAway: undefined,
      holdsControl: true,
      reconnecting: true,
      retrying: true,
    });
    this.#reopenLater(task);
  }

  /**
   * The task an edge's word of an end is for, when it changes anything. The edge's word of a view this device closed itself (`#sealedEnded`): when the device ended it
   * because nothing served it, the asks for another are already on their way and a word that says it was lost, or that the task is over, names the view that is gone and
   * changes nothing; any other (the lease lapsed, the Chrome's window or the Chrome went, another device has the view) is the end of what was kept and is read like any end.
   */
  #endedTask(event: Extract<ViewEvent, { readonly kind: "view_end" }>): TaskView | undefined {
    const task = [...this.#views.values()].find((each) => each.view === event.view || each.closedView === event.view);
    if (task === undefined || task.view === event.view) {
      return task;
    }
    task.closedView = undefined;
    const lost = task.lostView === event.view;
    if (lost) {
      task.lostView = undefined;
    }
    return lost && (event.reason === "lost" || event.reason === "ended") ? undefined : task;
  }

  /** The view's stream is let go of: a sealed one without the viewer's own `end`, which would stop the person's page. */
  #letStreamGo(task: TaskView): TaskView["stream"] {
    task.view = undefined;
    task.closedView = undefined;
    task.pending = undefined;
    const stream = task.stream;
    task.stream = undefined;
    if (stream instanceof SealedStream) {
      stream.release();
    } else {
      stream?.close();
    }
    return stream;
  }

  #ended(event: Extract<ViewEvent, { readonly kind: "view_end" }>): void {
    const task = this.#endedTask(event);
    if (task === undefined) {
      return;
    }
    // (the view this screen still shows, not one it closed itself: an end it did not ask for)
    const current = task.view === event.view;
    // The edge's word (or the connection's) ends the view.
    const stream = this.#letStreamGo(task);
    const over = event.reason === "ended";
    task.finished = over;
    if (over) {
      // the task or the box is over: the phone's last picture of its page is nobody's to stand on (and a page may show what was typed)
      forgetLastFrame(task.runId);
    }
    // A view that lapsed (the browser was away longer than the edge keeps a view, or the edge never pauses one), went with its connection, or lost its Chrome
    // (`chrome_exit`: the view comes back when Chrome does) is asked for again while it is shown; one whose task or box ended is over, and one whose window the
    // person closed (`window_gone`) is over for now: nothing in the Chrome to show until they ask to watch again.
    const again = event.reason === "expired" || event.reason === "lost" || event.reason === "chrome_exit";
    if (over) {
      // the task or the box is over: nothing is held, and nothing is handed back to it
      task.handingBack = false;
      task.handBackOnly = false;
    }
    // A sealed view's last picture is the page as it was: it goes with the view, or the screen would stand on it as if it were live, and the words and
    // the way to watch again never show. What the person held of a person's own Chrome is not carried to a view asked for anew: Take control is pressed again.
    const sealed = stream instanceof SealedStream || task.state.sealedTo !== undefined;
    task.taking = false;
    // A sealed view this screen held that the edge closed without its asking: another screen of the person attached to the hold (the edge's one lease for a held
    // task), so control moved there, and the screen says so as it does for a take of another view (`movedAway`).
    const displaced = current && sealed && event.reason === "closed" && task.state.holdsControl;
    const hold = this.#holdAfterEnd(task, event, sealed, over);
    const keeps = task.leased !== undefined;
    // a view that was live and is asked for again is reconnecting, whoever ended it: the screen says so, and never the words of a first start
    const reconnecting = again && !over && (task.state.phase === "live" || task.state.reconnecting === true);
    task.set({
      phase: "ended",
      stream: undefined,
      // a genuine end keeps no frame of the page (a pay run's last page shows the card): the screen stands on a neutral box and the words of the reason. A view the
      // phone lost under a hold the edge keeps is reconnecting, not ended: it keeps its last picture, dimmed, until the next one draws.
      picture: keeps ? task.state.picture : undefined,
      firstFrame: false,
      // (the dim of the kept picture is `reconnecting`'s: the next view's pictures start without the last view's `stale`, see `pictureDim`)
      stale: undefined,
      settling: undefined,
      away: undefined,
      focused: false,
      endedBecause: event.reason,
      heldElsewhere: false,
      movedAway: displaced ? true : undefined,
      ...hold,
      reconnecting: reconnecting ? true : undefined,
      // a view asked for again is `retrying` from its end on, in this one change: a screen never sees it ended and not asked for again
      ...(again ? { retrying: this.#mayAsk(task, undefined, keeps) } : {}),
      ...(over ? { retrying: false } : {}),
    });
    if (again) {
      this.#reopenLater(task);
    }
  }

  async #offered(task: TaskView, offer: ViewOffer): Promise<void> {
    // A view asked for again while reconnecting with the last holder: who holds is the run's own held state (the edge derives it from the lease in one place), not
    // anything this device remembers of the view that was lost. The Chrome's own word on the new handshake follows and is the one the screen ends on.
    task.leased = undefined;
    if (task.state.reconnecting === true) {
      const holds = this.#parts.held?.(task.runId) === true;
      task.set(holds ? { holdsControl: true } : { holdsControl: false, wantsControl: false, focused: false });
    }
    if (task.handingBack) {
      const only = task.handBackOnly;
      task.handingBack = false;
      task.handBackOnly = false;
      // A sealed view gives the person no browser without their own sealed `take`, so there is nothing to take and hand back. A press on a hold this
      // device never took takes nothing either: taking would move the browser off whichever of the person's devices drives it.
      if (offer.sealed !== true && !only) {
        this.#chat.controlView(offer.view, true);
      }
      this.#chat.controlView(offer.view, false);
      if (task.users === 0) {
        // no screen shows the task: the box has its control back, and the view is not kept to stream for nobody
        this.#chat.closeView(offer.view);
        this.#dropEarly(task);
        return;
      }
    }
    if (task.users === 0 && task.linger === undefined) {
      this.#chat.closeView(offer.view);
      this.#dropEarly(task);
      return;
    }
    task.view = offer.view;
    if (task.users === 0) {
      // a view warmed for a press, or whose last screen just let go: kept until its linger runs out, and streamed only if a screen uses it first
      task.pending = offer;
      return;
    }
    await this.#connect(task, offer);
  }

  /** The offer's stream: its endpoint is asked for, and the stream starts. */
  async #connect(task: TaskView, offer: ViewOffer): Promise<void> {
    task.view = offer.view;
    task.set({ phase: "connecting" });
    this.#mark(task, { offeredAt: this.#clock() });
    // The connection opened with the request (`view_late_session`) is this offer's now, if it is still there: it is not waited for past the offer.
    const early = task.early;
    task.early = undefined;
    early?.claim();
    let endpoint: { readonly url: string; readonly token: string };
    try {
      endpoint = await this.#chat.viewEndpoint();
    } catch {
      // (the connection that says where views are served is not there: asked for again like any view that did not come through)
      early?.drop();
      this.#close(task);
      task.set({ phase: "ended", retrying: this.#mayAsk(task) });
      this.#reopenLater(task);
      return;
    }
    // The grant the offer carries is checked first, so the computer is one another of the person's devices paired (rule 766); a browser's web login
    // reads the account's chain to check it, which takes a moment.
    const host = this.#chat.hostOf(task.runId);
    if (host !== undefined) {
      // (a sealed view presents nothing on the cloud's connection)
      early?.drop();
      try {
        await this.#parts.sealed?.accept?.(host, offer.hands, (this.#parts.now ?? Date.now)());
      } catch {
        // a check that could not be made takes no grant: the view is refused below as one for a host that is none of this device's grants
      }
    }
    const parked = await early?.ready;
    if (task.view !== offer.view) {
      early?.drop();
      return;
    }
    // (one that closed meanwhile is none: the stream then opens its own, as it does without the capability)
    this.#start(task, offer, endpoint, parked !== undefined && parked.readyState <= 1 ? parked : undefined);
  }

  /**
   * The device decides what kind of view this is, and not the offer's own flag. A run that works on a host (the server's run update names the
   * id of the `hands` grant its Chrome was paired under) is the person's own Chrome: it is watched sealed, to the key of the grant this device
   * made, or not at all. A device without that grant never takes an unsealed view of it, and a sealed offer for a run with no host is refused.
   */
  #start(task: TaskView, offer: ViewOffer, endpoint: { readonly url: string; readonly token: string }, early?: ViewSocket): void {
    const host = this.#chat.hostOf(task.runId);
    const computer = host === undefined ? undefined : this.#parts.sealed?.computer(host);
    if (host !== undefined ? computer === undefined || offer.sealed !== true : offer.sealed === true) {
      early?.close(1000);
      this.#close(task);
      task.set({ phase: "refused", code: "unsupported", sealedTo: undefined });
      return;
    }
    const stream: NekoStream | SealedStream =
      host !== undefined && computer !== undefined
        ? this.#sealedStream(task, offer, endpoint, host, computer.label, () => stream)
        : this.#nekoStream(task, offer, endpoint, () => stream, early);
    if (computer === undefined) {
      task.set({ sealedTo: undefined });
    }
    task.stream = stream;
    stream.start();
    if (stream instanceof NekoStream) {
      stream.wants(task.state.wantsControl);
    }
    // (the shape belongs to the screen: a stream made anew says it as the first did)
    if (task.shape !== undefined) {
      stream.viewport(task.shape.width, task.shape.height);
    }
    if (task.state.wantsControl && !task.state.holdsControl) {
      if (stream instanceof SealedStream) {
        // The `take` is made on a picture the person sees: it goes out with the first.
        task.taking = true;
      } else {
        this.#chat.controlView(offer.view, true);
      }
    }
  }

  /**
   * Text the page copied, told by the box's clipboard (the cloud's browser) or by the extension (the person's own Chrome): it reaches the device's clipboard only
   * while this stream's view holds control and only in the moment after the person's own tap or key (copy-gate.ts). Nothing of it is kept or logged here.
   */
  #copied(task: TaskView, self: () => NekoStream | SealedStream, text: string | undefined): void {
    if (task.stream !== self() || !task.state.holdsControl) {
      return;
    }
    let verdict: "pass" | "long" | "no" = "no";
    if (text !== undefined) {
      verdict = task.copying.admits(text);
    } else if (task.copying.open()) {
      verdict = "long";
    }
    if (verdict === "pass" && text !== undefined) {
      this.#parts.clipboard?.({ text });
    } else if (verdict === "long") {
      this.#parts.clipboard?.({ tooLong: true });
    }
  }

  #nekoStream(
    task: TaskView,
    offer: ViewOffer,
    endpoint: { readonly url: string; readonly token: string },
    self: () => NekoStream | SealedStream,
    early?: ViewSocket,
  ): NekoStream {
    return new NekoStream({
      url: endpoint.url,
      token: endpoint.token,
      offer,
      ...(early === undefined ? {} : { early }),
      socket: this.#parts.socket,
      peer: this.#parts.peer,
      direct: this.#parts.direct?.(offer) === true,
      framesFromStats: this.#parts.framesFromStats === true,
      // (a window view of the cloud box, `box_window_view`, is the task's own window as pictures whatever the platform; otherwise only a window with no WebRTC)
      pictures: offer.pictures === true || this.#parts.pictures === true,
      ...(this.#parts.now === undefined ? {} : { now: this.#parts.now }),
      later: this.#later,
      events: {
        phase: (phase) => {
          if (task.stream !== self()) {
            return;
          }
          if (phase === "ended") {
            this.#streamEnded(task);
          } else {
            // A stream that came through earns its tries back; an offer alone doesn't, or a relay that never connects is tried for ever.
            if (phase === "live") {
              task.reopens = 0;
              this.#mark(task, { phaseLiveAt: this.#clock() });
            }
            task.set({ phase, ...(phase === "live" ? { retrying: false } : {}) });
          }
        },
        stream: (media) => {
          if (task.stream !== self()) {
            return;
          }
          task.set({ stream: media, firstFrame: false });
          if (media !== undefined) {
            framed.set(media, () => task.stream === self() && this.#framed(task));
          }
        },
        socketOpen: () => {
          if (task.stream === self()) {
            this.#parts.trace?.("view:socket", task.runId);
            this.#mark(task, { socketOpenAt: this.#clock() });
          }
        },
        mark: (name) => task.stream === self() && this.#parts.trace?.(name, task.runId),
        // A window with no WebRTC: the box's page as a picture, the first of which is the first frame.
        picture: (picture) => {
          if (task.stream !== self()) {
            return;
          }
          task.pictures.put(picture);
          task.set({ ...(task.state.picture === undefined ? { picture } : {}), firstFrame: true, noPictures: undefined });
          this.#framed(task);
        },
        noPictures: () => task.stream === self() && task.set({ noPictures: true }),
        frame: () => {
          if (task.stream !== self()) {
            return;
          }
          task.set({ firstFrame: true });
          this.#framed(task);
        },
        host: (holds, elsewhere) => {
          if (task.stream !== self()) {
            return;
          }
          // a hold this view had and another session now has: the press on Take control is let go of (the screen offers it again), and the screen says so
          const displaced = !holds && elsewhere === true && task.state.holdsControl;
          // (the note stays while the other screens trade control, and goes when this view holds again or nobody does)
          const clears = holds || elsewhere !== true;
          task.set({
            ...(holds ? { holdsControl: true } : { holdsControl: false, focused: false }),
            ...(displaced ? { wantsControl: false, movedAway: true } : {}),
            ...(clears ? { movedAway: undefined } : {}),
            heldElsewhere: elsewhere === true,
          });
        },
        focus: (focused) => task.stream === self() && task.set({ focused: task.state.holdsControl && focused, focusSeq: task.state.focusSeq + 1 }),
        screen: (screen) => task.stream === self() && task.set({ screen }),
        // The box is taking the shape the stage asked for: no tap and no old-shape frame until a frame of the new one has played.
        settling: (settling) => task.stream === self() && task.set({ settling }),
        clipboard: (text) => this.#copied(task, self, text),
      },
    });
  }

  /**
   * The cloud's stream ended on its own (its socket closed, its peer failed). A view that was live and is lost is reconnecting, as every other loss of a live view:
   * the screen says so over the page's last still, and never the words of a first start or "needs you" in its place.
   */
  #streamEnded(task: TaskView): void {
    const wasLive = task.state.phase === "live" || task.state.reconnecting === true;
    this.#close(task);
    // (a view of pictures leaves none behind: the last would stand on the screen as if it were live; and `retrying` goes with the end, in the one
    // change: a screen never sees the view ended and not asked for again)
    task.set({
      phase: "ended",
      stream: undefined,
      ...(task.state.picture === undefined ? {} : { picture: undefined, firstFrame: false }),
      holdsControl: false,
      heldElsewhere: false,
      movedAway: undefined,
      retrying: this.#mayAsk(task),
      ...(wasLive && !task.finished && task.users > 0 ? { reconnecting: true } : {}),
    });
    this.#reopenLater(task);
  }

  // A task in the person's own Chrome: no peer connection, the page's pictures arrive sealed, and who holds the browser is told the same way.
  #sealedStream(
    task: TaskView,
    offer: ViewOffer,
    endpoint: { readonly url: string; readonly token: string },
    host: string,
    label: string,
    self: () => NekoStream | SealedStream,
  ): SealedStream {
    const device = this.#parts.sealed;
    task.set({ sealedTo: label });
    // the view was ended by this device because nothing served it: said before the phase, which then asks for the view once more
    let lostLink = false;
    return new SealedStream({
      host,
      url: endpoint.url,
      token: endpoint.token,
      offer,
      runId: task.runId,
      device: device ?? NO_SEALED_DEVICE,
      socket: this.#parts.socket,
      now: this.#parts.awake ?? this.#parts.now ?? Date.now,
      events: {
        phase: (phase) => {
          if (task.stream !== self()) {
            return;
          }
          if (phase === "ended") {
            this.#sealedEnded(task, lostLink);
          } else {
            // (its tries are earned back by its first picture, not here: see `picture`)
            if (phase === "live") {
              this.#mark(task, { phaseLiveAt: this.#clock() });
            }
            task.set({ phase, ...(phase === "live" ? { retrying: false } : {}) });
          }
        },
        picture: (picture) => {
          if (task.stream !== self()) {
            return;
          }
          // A view that draws earns its tries back, as a stream does: not on the extension's reply alone, or a view that answers and never draws would be
          // asked for again for as long as the screen shows it.
          task.reopens = 0;
          // Nobody is looking (the app is in the background, the view kept for a short trip): everything the picture is evidence of still counts, and
          // the newest is kept, but nothing is drawn. A page that went still while the app was away sends no picture after the return, so the one kept
          // is drawn when it is back in front (`#shown`).
          const hidden = this.#parts.hidden?.() === true;
          if (hidden) {
            task.pictures.hold(picture);
          } else {
            task.pictures.put(picture);
          }
          // (a picture is the evidence that the page moves: it clears any silence the stream last reported)
          task.set({
            ...(task.state.picture === undefined ? { picture } : {}),
            firstFrame: true,
            ...(task.state.stale === true ? { stale: false } : {}),
            ...(task.state.settling === true ? { settling: false } : {}),
          });
          if (!hidden) {
            this.#parts.picture?.(task.runId, picture);
          }
          this.#framed(task);
          if (task.taking && task.view !== undefined) {
            task.taking = false;
            this.#take(task);
          }
        },
        host: (holds, moved) => {
          if (task.stream !== self()) {
            return;
          }
          // The Chrome's word of who holds the view decides, on a handshake of a view served again as on any: a hold it did not keep is no longer the person's.
          const shown = task.state.reconnecting === true && task.state.holdsControl;
          // a hold this view had and another screen's take moved away (the Chrome's `moved`): the press on Take control is let go of and the screen says so, as it does for
          // the cloud's window view (`movedAway`); the note stays until this view holds again, so a plain note of Sylo holding (a handshake) does not take it away
          const displaced = !holds && moved === true && task.state.holdsControl;
          task.set({
            ...(holds ? { holdsControl: true, movedAway: undefined } : { holdsControl: false, focused: false }),
            ...(!holds && shown ? { wantsControl: false } : {}),
            ...(displaced ? { wantsControl: false, movedAway: true } : {}),
          });
          this.#chooseWanted(task);
        },
        screen: (screen) => task.stream === self() && task.set({ screen }),
        stale: (stale) => task.stream === self() && task.set({ stale }),
        settling: (settling) => task.stream === self() && task.set({ settling }),
        tabs: (tabs) => task.stream === self() && task.set({ tabs }),
        input: (result) => task.stream === self() && task.set({ input: { result, n: (task.state.input?.n ?? 0) + 1 } }),
        // The extension answered the person's ask for the browser with a no: nothing is coming, so the screen stops saying it is taking control.
        refused: () => {
          if (task.stream === self() && !task.state.holdsControl) {
            task.taking = false;
            task.tabWanted = undefined;
            task.set({ wantsControl: false });
          }
        },
        lost: () => {
          lostLink = task.stream === self();
        },
        // The browser's link is down and the view paused (or served again): the last picture stays, and the screen says it is reconnecting. What the person
        // held is kept; the extension keeps it too.
        link: (state) => task.stream === self() && task.set(state === "away" ? { away: true } : { away: undefined }),
        // No answer to the offer is Chrome slow, asleep or out of reach, which the screen says; an extension that is online and still silent is one
        // from before background-key offers, so it says that it needs updating. Asking again would only wait again.
        unanswered: () => task.stream === self() && task.set(this.#chat.hostOnline?.(host) === true ? { code: UPDATE_EXTENSION } : {}),
        lacks: (what) => task.stream === self() && task.set({ code: `no_${what}` }),
        clipboard: (text) => this.#copied(task, self, text),
        copiedTooLong: () => this.#copied(task, self, undefined),
      },
    });
  }

  /**
   * A sealed view ended: closed here. When the device ended it because the browser did not answer a fresh handshake (`lost`: a view served again that
   * the browser did not answer), it is asked for once more, with the tries from the start; otherwise the edge's word of the end says what it was.
   */
  #sealedEnded(task: TaskView, linkLost: boolean): void {
    // A view that was reconnecting with the person's hold and whose connection closed again before it opened is the phone's own link again: the hold is the last
    // holder's until the edge says otherwise.
    const lostLink = linkLost || (task.state.reconnecting === true && task.state.holdsControl);
    const wasLive = task.state.phase === "live" || task.state.reconnecting === true;
    // (the edge's own word of the end may come after this: it still names the view)
    task.closedView = task.view;
    task.lostView = lostLink ? task.view : undefined;
    if (lostLink) {
      task.reopens = 0;
    }
    // A link lost under a person who holds the browser is not the person leaving: the edge keeps one lease for what they hold and offers the same view again, so it
    // is not closed, and the view is reconnecting with the last holder until it is offered and drawn again.
    const keeps = lostLink && task.view !== undefined && this.#holdsOrTakes(task) && task.users > 0;
    if (keeps) {
      task.leased = task.closedView;
      this.#letGo(task);
    } else {
      this.#close(task);
    }
    task.taking = false;
    task.set(this.#sealedEndedState(task, { lostLink, wasLive, keeps }));
    if (lostLink) {
      this.#reopenLater(task);
    }
  }

  /** What the state of a task is once its sealed view ended: ended, asked for again when the link was lost, and a held lease's last picture kept, dimmed, while it reconnects. */
  #sealedEndedState(task: TaskView, was: { readonly lostLink: boolean; readonly wasLive: boolean; readonly keeps: boolean }): Partial<ViewState> {
    const { lostLink, wasLive, keeps } = was;
    return {
      phase: "ended",
      endedBecause: lostLink ? "lost" : undefined,
      stream: undefined,
      // only a genuine end drops the frame: a view lost under a held lease is reconnecting and keeps its last picture, dimmed
      picture: keeps ? task.state.picture : undefined,
      firstFrame: false,
      // (the dim of the kept picture is `reconnecting`'s: the next view's pictures start without the last view's `stale`, see `pictureDim`)
      stale: undefined,
      settling: undefined,
      away: undefined,
      focused: false,
      ...(keeps ? {} : { holdsControl: false, wantsControl: false }),
      heldElsewhere: false,
      movedAway: undefined,
      // a view asked for again is `retrying` from its end on, never for a moment not: the screen has one thing to say through a drop
      retrying: lostLink && this.#mayAsk(task, undefined, keeps),
      reconnecting: lostLink && wasLive ? true : undefined,
    };
  }

  /** How the task's own Chrome is named, when it runs in one: the computer's name as this device's grant for it says (the person's rename included). */
  #chromeOf(task: TaskView): { readonly chrome?: string } {
    const host = this.#chat.hostOf(task.runId);
    return host === undefined ? {} : { chrome: chromeNamed(this.#parts.sealed?.computer(host)?.label) };
  }

  /** Adds timing marks to a view's state. */
  #mark(task: TaskView, patch: Partial<ViewTiming>): void {
    task.set({ timing: { ...(task.state.timing ?? NO_TIMING), ...patch } });
  }

  /** The first frame of the view is on screen: marked once, and the wait told. */
  #framed(task: TaskView): void {
    if (task.state.timing?.firstFrameAt !== undefined) {
      return;
    }
    this.#mark(task, { firstFrameAt: this.#clock() });
    this.#tell(task, "frame");
  }

  /** Tells how the view's wait went, once. */
  #tell(task: TaskView, outcome: TimingOutcome): void {
    const timing = task.state.timing;
    if (task.reported || timing?.askedAt === undefined) {
      return;
    }
    task.reported = true;
    try {
      this.#parts.report?.(
        timingReport(timing, outcome, { sealed: task.state.sealedTo !== undefined, code: outcome === "refused" ? task.state.code : undefined }),
      );
    } catch {
      // a report that fails changes nothing for the view
    }
  }

  #take(task: TaskView): void {
    if (this.#parts.queued?.(task.runId) === true) {
      return;
    }
    // taking the browser is the person's own act: it streams now, whatever else did, unless another task is in their hands already
    if (!this.#grant(task, true)) {
      return;
    }
    task.set({ wantsControl: true });
    if (task.view !== undefined) {
      // A sealed view's extension gives the person the browser only on the device's own sealed `take`, made on a picture drawn.
      if (task.stream instanceof SealedStream && !task.stream.take()) {
        task.taking = true;
        return;
      }
      this.#chat.controlView(task.view, true);
    } else if (task.requestId === undefined) {
      this.#open(task);
    }
  }

  /** The person chose a tab: made now when the browser is theirs, else after they have it. */
  #chooseTab(task: TaskView, id: string): void {
    if (!(task.stream instanceof SealedStream) || task.state.tabs?.some((tab) => tab.id === id) !== true) {
      return;
    }
    if (task.state.holdsControl) {
      task.stream.chooseTab(id);
      return;
    }
    // (the browser is asked for by the screen, through the chat's own take: this only remembers the tab for the moment it is theirs)
    task.tabWanted = { id, at: this.#clock() };
  }

  /** The browser is the person's now: the tab they chose while it was not is chosen. */
  #chooseWanted(task: TaskView): void {
    const wanted = task.tabWanted;
    if (wanted !== undefined && task.state.holdsControl && task.stream instanceof SealedStream) {
      task.tabWanted = undefined;
      // a tab chosen long before the browser came is not what the person wants now: the strip they chose from may be gone
      if (this.#clock() - wanted.at <= TAB_WANTED_MS) {
        task.stream.chooseTab(wanted.id);
      }
    }
  }

  #cancelTake(task: TaskView): void {
    if (task.state.holdsControl || !task.state.wantsControl) {
      return;
    }
    task.taking = false;
    task.tabWanted = undefined;
    task.set({ wantsControl: false });
  }

  #giveBack(task: TaskView, asked: boolean): void {
    const mine = task.state.wantsControl;
    task.taking = false;
    task.tabWanted = undefined;
    if (task.view !== undefined) {
      this.#chat.controlView(task.view, false);
    } else if (mine || asked) {
      task.handingBack = true;
      task.handBackOnly = !mine;
      if (task.requestId === undefined) {
        this.#open(task);
      }
    }
    // (last: a task waiting on these hands starts only once the hand-back is on its way, never before it)
    this.#letHoldGo(task);
    task.set({ wantsControl: false });
  }

  #release(task: TaskView, kind: ViewKind): void {
    task.users = Math.max(0, task.users - 1);
    if (kind === "ambient") {
      task.ambient = Math.max(0, task.ambient - 1);
    }
    if (task.users > 0) {
      return;
    }
    // a take that waited for the hands is the person's tap on a screen: with every screen of the task gone it is not carried to a later one
    this.#takeAfter.delete(task.runId);
    if (task.state.phase === "idle") {
      // an idle card has nothing to linger: it just goes
      this.#views.delete(task.runId);
      return;
    }
    // (a view of the person's own Chrome is sealed and only theirs: it gets no linger past the short one)
    this.#lingerThen(task, this.#chat.hostOf(task.runId) === undefined);
    if (this.#lease === task) {
      this.#promote();
    }
  }

  /** The cloud's box was turned down as `unavailable`: it is starting, and waited for (`BOX_REOPENS`); the person's own Chrome gives up sooner. */
  #startingBox(task: TaskView, code: string | undefined): boolean {
    return code === "unavailable" && this.#chat.hostOf(task.runId) === undefined;
  }

  /** Whether another ask for `task`'s view may be made: a screen shows it and its tries are not spent (or the person holds it: `holding`). */
  #mayAsk(task: TaskView, code?: string, holding: boolean = this.#holding(task)): boolean {
    const spare = this.#chat.hostOf(task.runId) !== undefined ? OWN_REOPENS : REOPENS;
    // a view the person holds is asked for as long as the lease stands (the edge keeps a held view for 10 minutes), where any other gives up after a few tries;
    // their own Chrome that is away, or linked and not answering yet, is asked for as long as a screen shows the view: a count says nothing of when it will answer
    return task.users > 0 && (holding || this.#asksForEver(task, code) || task.reopens < (this.#startingBox(task, code) ? BOX_REOPENS : spare));
  }

  /** Whether `code` turned down a view of the person's own Chrome for a reason that passes by itself: no count of asks ends it while a screen shows the view. */
  #asksForEver(task: TaskView, code: string | undefined): boolean {
    return code === "chrome_offline" || (code === "unavailable" && this.#chat.hostOf(task.runId) !== undefined);
  }

  /** Whether the account's host list shows the Chrome `task` works in connected now. */
  #chromeOnline(task: TaskView): boolean {
    const host = this.#chat.hostOf(task.runId);
    return host !== undefined && this.#chat.hostOnline?.(host) === true;
  }

  #reopenLater(task: TaskView, code?: string): void {
    const starting = this.#startingBox(task, code);
    if (!this.#mayAsk(task, code)) {
      // no more asks: what the screen says is no longer "connecting", and a hold kept for a view that may come back is not kept for one that will not
      this.#letHoldGo(task);
      if (task.state.retrying === true) {
        task.set({ retrying: false });
      }
      return;
    }
    task.reopens += 1;
    // while the view is asked for again, a screen that shows it says it is connecting, not that it isn't available; one turned down because their Chrome is away
    // says so while the host list does (`#refused`), and its asks are made without changing the words
    const away = code === "chrome_offline";
    if (!away) {
      task.set({ retrying: true });
    }
    task.reopen?.();
    task.reopen = this.#later(starting ? BOX_REOPEN_MS : Math.min(REOPEN_MS * task.reopens, HOLD_REOPEN_MAX_MS), () => {
      task.reopen = undefined;
      if (task.users > 0 && task.view === undefined && task.requestId === undefined && this.#lease === task) {
        this.#open(task, away);
      }
    });
  }

  /**
   * A view that was live and is waiting to be asked for again is asked for in the tick the connection takes views again: the timers of an app that was in the
   * background do not run, so the wait that follows a loss is not left to a reopen timer, and the tries start from the first. False when it is not such a view.
   */
  #askNow(task: TaskView): boolean {
    if (task.state.reconnecting !== true || task.users === 0 || task.requestId !== undefined || task.view !== undefined || this.#lease !== task) {
      return false;
    }
    task.reopens = 0;
    this.#open(task);
    return true;
  }

  /** A view turned down because their Chrome is away says it is connecting while the host list shows that Chrome connected, and that it waits while it does not. */
  #sayChromeAway(task: TaskView): void {
    if (task.state.phase === "refused" && task.state.code === "chrome_offline" && task.state.retrying !== this.#chromeOnline(task)) {
      task.set({ retrying: this.#chromeOnline(task) });
    }
  }

  /** A connection that takes views came back: views shown but waiting for one are asked for now. */
  #retryWaiting(): void {
    const takes = this.#chat.takesViews;
    const returned = takes && !this.#taking;
    this.#taking = takes;
    if (returned) {
      for (const task of this.#views.values()) {
        this.#askNow(task);
      }
    }
    this.#retryShown();
  }

  #retryShown(): void {
    const back = this.#hostsBack();
    if (!this.#chat.takesViews) {
      return;
    }
    for (const task of this.#views.values()) {
      this.#sayChromeAway(task);
      if (task.users === 0 || task.requestId !== undefined || task.view !== undefined || this.#lease !== task) {
        continue;
      }
      const host = this.#chat.hostOf(task.runId);
      // A view of the person's own Chrome that is over (lapsed, or turned down because Chrome was not there) is asked for again when the edge says that Chrome is
      // back: the one word that says it can be served, whatever the asks before it were.
      const waiting =
        (task.state.phase === "ended" && !task.finished) ||
        (task.state.phase === "refused" && (task.state.code === "chrome_offline" || task.state.code === "no_window" || task.state.code === "unavailable"));
      if (task.state.phase === "unsupported" || (host !== undefined && waiting && back.has(host))) {
        task.reopens = 0;
        this.#open(task);
        continue;
      }
      // The task has no window in Chrome yet (another task works in the first, or its own was just let go of): the edge's record changes when the task next calls, and
      // the chat changes with it, so it is asked for again then, not only when Chrome is seen coming back (it never left). A few times, spaced, per refusal run.
      if (host !== undefined) {
        this.#askAgainForWindow(task);
      }
    }
  }

  /** A view turned down for lack of a window, asked for again (spaced) once the task itself has an update (its next call changes what the edge records), not on any other change of the chat. */
  #askAgainForWindow(task: TaskView): void {
    if (task.state.phase !== "refused" || task.state.code !== "no_window") {
      return;
    }
    const stamp = this.#chat.runStamp?.(task.runId);
    if (stamp !== task.noWindowStamp) {
      task.noWindowStamp = stamp;
      task.noWindowUpdated = true;
    }
    if ((this.#chat.runStamp === undefined || task.noWindowUpdated) && this.#clock() - task.noWindowAt >= NO_WINDOW_ASK_MS) {
      task.noWindowUpdated = false;
      this.#open(task);
    }
  }

  /** The hosts of the shown tasks that the account's host list shows connected now and did not at the last look: the edge's word that a Chrome is back. */
  #hostsBack(): Set<string> {
    const back = new Set<string>();
    for (const task of this.#views.values()) {
      const host = this.#chat.hostOf(task.runId);
      if (host === undefined || this.#chat.hostOnline === undefined) {
        continue;
      }
      const online = this.#chat.hostOnline(host);
      if (online && this.#hostOnline.get(host) !== true) {
        back.add(host);
      }
      this.#hostOnline.set(host, online);
    }
    return back;
  }

  #close(task: TaskView): void {
    // (a view the edge parked for a link that was lost, not yet offered again, is the edge's to end too: left, it holds the person's Chrome for its whole grace)
    const parked = task.view === undefined ? task.leased : undefined;
    task.leased = undefined;
    this.#letHoldGo(task);
    this.#letGo(task, true);
    if (parked !== undefined) {
      this.#chat.closeView(parked);
    }
  }

  /** The task's view is let go of here; `tell` also says so to the edge, which ends it (and a hold the person had with it). */
  #letGo(task: TaskView, tell = false): void {
    task.reopen?.();
    task.reopen = undefined;
    task.linger?.();
    task.linger = undefined;
    task.warmLinger = false;
    this.#dropEarly(task);
    const view = task.view;
    task.view = undefined;
    task.pending = undefined;
    task.requestId = undefined;
    const stream = task.stream;
    task.stream = undefined;
    stream?.close();
    if (tell && view !== undefined) {
      this.#chat.closeView(view);
    }
  }
}
