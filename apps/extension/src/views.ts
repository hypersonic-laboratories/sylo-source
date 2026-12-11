// A view of a task's window in the person's own Chrome: the cloud's own `WindowStream` of that window (its current Sylo tab, followed through the driver, never a
// tab of the person's), and the viewer's taps and keys dispatched into the tab a picture was of, so they reach the page's content and never Chrome's own window,
// another tab or another app. The view is of the window, not of one tab: a tab opened, closed, switched or released moves the pictures, and a window with no tab
// of Sylo's waits with the view open. Control is the box's (rules 50 and 51): while a viewer holds it, Sylo's acting ops are refused with `person_active`. Frames
// and input cross the edge only sealed to the viewing device: `ViewChannel` is that seal, and a view streams nothing out of Chrome until its channel opened, or
// at all without a pinned head.
import { decodeBase64url } from "@sylo/protocol/base64url";
import type { DesiredView } from "@sylo/protocol/box/desired";
import { BOX_HAND_OVER_MS, RESULT_KEPT_MS } from "@sylo/protocol/box/ops";
import { type InputResult, MAX_COPIED_CHARS, MAX_TAB_WORD, MAX_VIEW_TABS, type ViewDown, type ViewTab, type ViewUp } from "@sylo/protocol/box/view";
import type { BrowserDriver } from "../../browser/src/broker/browser.ts";
import { type RunningCall, refused } from "../../browser/src/broker/calls.ts";
import type { CdpEvent } from "../../browser/src/broker/cdp.ts";
import { type StreamFrame, type StreamTap, WindowStream } from "../../browser/src/broker/window-stream.ts";
import type { DebuggerCdp } from "./debugger-cdp.ts";
import { PAGE } from "./display.ts";
import { StaleInput } from "./input-gate.ts";
import { hookSource, SELECTED_SOURCE, takeSource, textOf } from "./page-copy.ts";
import { DEFAULT_SETTINGS, type Settings } from "./remote-config.ts";
import { showsWhole } from "./view-shape.ts";

/** Where a view's frames go and its input comes from: the sealed channel to one viewing device. */
export interface ViewChannel {
  /** Whether the extension holds the head pinned at pairing, which a viewing device's offer is checked against. */
  pinned(): Promise<boolean>;
  /**
   * A view was opened, for the run the edge named: the device's offer is the first message to come for it. `grant` is the signed web grant of a
   * browser's session key, when a browser asked for the view (crypto objects spec, rule 287).
   */
  expect(view: string, run: string, grant?: Uint8Array): void;
  forget(view: string): void;
  /** A sealed message to the viewing device; false when the channel isn't open. */
  send(view: string, down: ViewDown): boolean;
  /**
   * Whether the link to the edge has more written to it than it has sent on (a slow uplink): a picture is not made into another sealed message then, which the
   * counters would not let go of, but kept as the newest until the link has caught up. Left out, the link is never congested.
   */
  congested?(): boolean;
  /**
   * Whether the device that opened `view` is still one of the account's, by the newest head the extension can verify; a device removed ends the
   * view. A head verified in the last minute serves unless `fresh`, which reads the chain again.
   */
  listed(view: string, fresh?: boolean): Promise<boolean>;
  /** The extension ended `view` on its own (a sealed message would not open: no tab event ends a view): the edge is told, so its record of the view goes too. */
  ended?(view: string): void;
}

/** The key of the hold of a view opened on no window. */
const NO_WINDOW = "";
/** How far (in css pixels) a picture's size may be from the page's own before it counts as taken without the tab's size override: a classic scrollbar is under this, a window is far over it. */
const SCROLLBAR_SLACK = 24;

/** How long a view may have no picture shown before the extension tries another way to get one: the window brought back if it is minimised, and a fresh capture asked for. */
export const NO_PICTURE_MS = 8_000;

/** How old the picture an input was made on may be when the input arrives: a person's tap lands within moments of the picture they saw. */
const STALE_MS = 2000;

/**
 * How long after a newer picture went out an input made on an older one is still taken: time enough for the device to have drawn the newer one.
 * Later than that, the person was looking at the newer picture, and a tap named after the older is a tap on a page that has since changed.
 */
const SUPERSEDED_MS = 700;

/**
 * How long the extension waits for the device's sealed `take` after the edge's `view_control person`, and how long a `take` stands: as long as a
 * hand-over may wait for a task's call in a page to end before it starts (rule 20), or the person's ask would be spent before it could be used.
 */
const TAKE_WAIT_MS = 3000;
const TAKE_LIFE_MS = BOX_HAND_OVER_MS;

/**
 * How long a command that goes to the page's renderer (its frame tree, its layout, its size, a script) is waited for before the view goes on without it. Measured in
 * Chrome (nav-probe.mjs in the lane's notes): while a navigation of the tab waits for its server, a tab's renderer commands stall until the page commits (`Page.getFrameTree`,
 * `Page.getLayoutMetrics`, `Emulation.setDeviceMetricsOverride`, `Page.setInterceptFileChooserDialog`, `Runtime.evaluate`: 15 s of a 15 s wait), while the browser's own
 * answers do not (`Page.captureScreenshot`, `Page.startScreencast` and its frames, `Input.dispatchMouseEvent`, `Page.getNavigationHistory`: under 50 ms). A picture
 * and the person's input must therefore never wait on a renderer command: they ask once, and a renderer that does not answer in this time is one that is busy with a
 * navigation, so everything that needs only the browser goes on.
 */
const RENDERER_MS = 400;
/** How long a renderer command that was not answered in time is left queued in Chrome (it answers once the page commits); no other renderer command is sent meanwhile. */
const RENDERER_QUEUED_MS = 30_000;
/** The start of a document id the extension made from the tab's history entry while its renderer did not answer (a loader id has no `-` there). */
const ENTRY_DOC = "nav-";

/**
 * How long after the person's own tap or key what the page copies is passed on to their device, and how often the page is looked at meanwhile. The device keeps a
 * window of 3 s (`COPY_WINDOW_MS` of its copy gate), and this one ends inside it, so a text sent late is not sent at all.
 */
export const COPY_WATCH_MS = 2500;
export const COPY_POLL_MS = 150;
/** The hook goes in with a short wait: a page that is busy or stopped on a dialog must not hold up the person's input. */
const HOOK_WAIT_MS = 250;

/** How many pictures a view remembers, to tell which one an input was made on. */
const KEPT_PICTURES = 16;

/** What the person does on the page itself: the notes up that name a picture and reach the page (not the end, a take, the shape, the tab strip or a copy). */
type PageInput = Exclude<ViewUp, { kind: "end" | "take" | "shape" | "tab" | "tabs" | "copies" | "copy" }>;

type Aimed = { readonly sessionId: string; readonly person: true; readonly commit: number };

/**
 * What the person holds down: the left button (a tap's, or a drag's from its start to its end) and the key that is down, each with the tab's session it went to and the
 * page's count it went down on. Whatever is held is let up on that session, wherever the view has moved to since.
 */
interface Held {
  readonly button?: { readonly x: number; readonly y: number; readonly session: string };
  /** The button is a drag's, so the drag's moves and end are taken from the phone; a tap's is not. */
  readonly drag?: { readonly gen: number; readonly session: string };
  readonly key?: { readonly up: Record<string, unknown>; readonly gen: number; readonly session: string };
}

/** What a picture was, when it went to the viewer: the page's document, when, and which stretch of the view's control it was in. */
interface Sent {
  readonly doc: string;
  readonly at: number;
  readonly epoch: number;
  /** When it went to the viewer, which is not when the page looked so: `at` can be older than the pacing gap that held it back. */
  readonly sentAt: number;
  /** How many documents the tab had committed when the picture was taken (`DebuggerCdp.commitsOf`): an input aimed at it goes to the page only while the tab still has that many. */
  readonly gen: number;
  /** The tab's session the picture was of: an input aimed at it goes to that tab and no other, and not at all once the view has moved to another. */
  readonly session: string;
}

interface View {
  /**
   * The session of the tab the pictures last sent were of: the window's current tab as the stream had it then. It moves with the stream (`#moveTo`), never by itself,
   * and an input is sent only to the tab its picture was of while that is still the window's current one.
   */
  session: string;
  /** The tab `session` is of. */
  tab: number | undefined;
  /** The window the view was opened on (what holds and calls are named by); it follows the run when the edge says its window moved (`#repoint`). */
  window: string | undefined;
  /** The window the view's pictures are of: the one it was opened on, else the driver's first. */
  stream: string;
  /** The run the view was opened for. */
  readonly run: string;
  /** Whether the sealed channel is open, and so the screencast runs. */
  streaming: boolean;
  /** The DevTools session this view holds the file chooser interception of (`#acquire`), none before it or after it let go: what it lets go of is this, whatever `session` has moved to. */
  chooser: string | undefined;
  /** The edge says no phone is attached to the view (its desired state): no picture is sent, as nothing could show it, until it says one is. */
  unwatched?: boolean;
  frames: number;
  lastFrame: number;
  /** The next picture's number. */
  seq: number;
  /**
   * Which stretch of the view an input must belong to: it counts up whenever the page it shows is not the one a picture showed (a navigation, or
   * another tab in front) or who holds the browser changed, and an input made on a picture of an earlier one is dropped.
   */
  epoch: number;
  /** The page's document the pictures show, once known. */
  doc: string | undefined;
  /** The last pictures sent, by number. */
  sent: Map<number, Sent>;
  /** The view's reader of its window's stream while pictures are wanted (`#feed`); none while nothing could show them (no channel, no phone, a link that is away). */
  pump: { readonly tap: StreamTap } | undefined;
  /** When the device's sealed `take` came, made on a picture it had just drawn: the only thing that lets the person's hands be given. */
  taken: number | undefined;
  /** The view's inputs one at a time, in the order they came: a drag's moves and a tap behind them must not pass one another while a check is awaited. */
  line: Promise<unknown>;
  /**
   * Everything the person holds down through this view, in one record: set before the press or key-down is sent and cleared only once its release or key-up has been
   * sent (or the debugger dropped it). `#letGo` lets up whatever it holds on any error, when control is lost and when the view ends; the debugger's fence sends
   * each release only to the page the press was on.
   */
  held: Held | undefined;
  /**
   * The view's own end while its link is away: it ends here after the session's ten minutes (`RESULT_KEPT_MS`), unless its device made the channel again first
   * (`opened`) or the edge's desired state came first (`apply`). None while the link stands.
   */
  away: ReturnType<typeof setTimeout> | undefined;
  /** The tabs note the viewer was last sent, as text: a list that has not changed is not sent again. */
  tabsTold: string | undefined;
  /** Whether the device asked for the window's tabs (its `tabs` note): one that never asks, an older app, is sent none, since it would end the view on a note it cannot read. */
  wantsTabs: boolean;
  /** The device said it takes what the page copies (`copies`); the extension sends none to a device that has not. */
  copies: boolean;
  /** Until when the page is looked at for a copy (the moment after the person's own input), and the timer that looks. */
  copyUntil: number;
  copyTimer: ReturnType<typeof setInterval> | undefined;
  /** A look at the page is in flight: the next waits for it. */
  looking: boolean;
  /** The name of the note the copy hook leaves in this view's pages: made for the view, so a page has no constant to look for. */
  readonly note: string;
}

/** A name for a view's copy note: 16 random bytes, in hex. */
function noteName(): string {
  return `sylo.${[...crypto.getRandomValues(new Uint8Array(16))].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

/** How long after a change of a window's tabs they are looked at (a page that loads changes its title many times). */
const TABS_WAIT_MS = 250;

/** The host of an address (no port, no path): the address itself is the page's own, the strip shows where the page is. */
function hostOf(url: string): string {
  try {
    return new URL(url).hostname.slice(0, MAX_TAB_WORD);
  } catch {
    return "";
  }
}

const KEY_CODES: ReadonlyMap<string, number> = new Map([
  ["Enter", 13],
  ["Backspace", 8],
  ["Tab", 9],
  ["Escape", 27],
]);

/**
 * The events of a real key press. Enter is a `keyDown` that carries its character, which is what makes a form submit; a `rawKeyDown` carries
 * none, so the page saw the key but the form stayed. The other keys have no character.
 */
export function keyEvents(name: string): Record<string, unknown>[] {
  const key = { key: name, code: name, windowsVirtualKeyCode: KEY_CODES.get(name) };
  const enter = name === "Enter";
  return [
    { type: enter ? "keyDown" : "rawKeyDown", ...key, ...(enter ? { text: "\r", unmodifiedText: "\r" } : {}) },
    { type: "keyUp", ...key },
  ];
}

/** An input a page may answer with a copy: a tap, text, a key, or the start or end of a drag (not its moves). */
function endsInCopy(input: ViewUp): boolean {
  return input.kind === "tap" || input.kind === "text" || input.kind === "key" || (input.kind === "drag" && input.phase !== "move");
}

/**
 * Whether a drag's message is dropped before the page is looked at: a move or an end with no press down is dropped (its press never landed, or the view
 * lost control since). The rest are checked against the picture like any input; an end the check refuses still lets the button up, where it stands.
 */
function dragDropped(open: View, input: Extract<ViewUp, { kind: "drag" }>): boolean {
  return input.phase !== "start" && open.held?.drag === undefined;
}

/** The mouse event of one message of a drag: the left button goes down at its start, moves held, and comes up at its end. */
function dragEvent(input: Extract<ViewUp, { kind: "drag" }>): Record<string, unknown> {
  const at = { x: input.x, y: input.y };
  if (input.phase === "start") {
    return { type: "mousePressed", ...at, button: "left", buttons: 1, clickCount: 1 };
  }
  return input.phase === "move"
    ? { type: "mouseMoved", ...at, button: "left", buttons: 1 }
    : { type: "mouseReleased", ...at, button: "left", buttons: 0, clickCount: 1 };
}

export class ScreencastViews {
  readonly #cdp: DebuggerCdp;
  readonly #views = new Map<string, View>();
  /** The sessions whose renderer did not answer a command in `RENDERER_MS`, and that command (still queued in Chrome): no other renderer command is sent to them until it ends. */
  readonly #stalled = new Map<string, Promise<unknown>>();
  readonly #channel: ViewChannel | undefined;
  /** The picture's quality, size and pacing are the cloud's to set (remote-config.ts): read each time a picture is made or sent. */
  readonly #settings: () => Settings;
  /** How many views watch each DevTools session, which share its screencast. */
  readonly #watching = new Map<string, number>();
  /** The run each window serves, from the first call that named both: a window of one run is never streamed on the word of an offer for another. */
  readonly #windowRuns = new Map<string, string>();
  /**
   * Who holds each window for the person: the window a view was opened on (`NO_WINDOW` for one opened on none) to the view they hold it through. Holding one window
   * never blocks taking another; a take of a window another view holds takes it from that view first (`#hand`).
   */
  readonly #holders = new Map<string, string>();
  /** When the person last sent an input to a view they held (memory only, nothing of it): `quietFor` says how long ago. */
  #lastInput: number | undefined;
  #driver: BrowserDriver | undefined;
  /** The look at the windows' tabs that is due, if one is; and whether one is running, and another is due when it ends. */
  #tabsDue: ReturnType<typeof setTimeout> | undefined;
  readonly #looking: { running: boolean; again: boolean } = { running: false, again: false };
  /** The streams of the windows views show, one for each, shared by that window's views and started with the first picture wanted and ended with the last. */
  readonly #streams = new Map<string, WindowStream>();

  /** The one size of a Sylo tab's page: a picture at any other was taken without it (`#show`). Tests of the pictures' own shape give theirs. */
  readonly #page: { readonly width: number; readonly height: number };

  constructor(cdp: DebuggerCdp, channel?: ViewChannel, settings?: () => Settings, page: { readonly width: number; readonly height: number } = PAGE) {
    this.#page = page;
    this.#cdp = cdp;
    this.#channel = channel;
    this.#settings = settings ?? ((): Settings => DEFAULT_SETTINGS);
    cdp.on((event) => this.#event(event));
  }

  get control(): "person" | "sylo" {
    return this.#holders.size === 0 ? "sylo" : "person";
  }

  /** The window `view` was opened on, when it is open and was opened on one. */
  windowOf(view: string): string | undefined {
    return this.#views.get(view)?.window;
  }

  /** Whether `view`'s person holds control now: of its own window, which is all a view can hold. */
  holds(view: string): boolean {
    const open = this.#views.get(view);
    return open !== undefined && this.#holdsView(view, open);
  }

  /** The window `open` is held through: the window it was opened on. */
  #slot(open: View): string {
    return open.window ?? NO_WINDOW;
  }

  #holdsView(view: string, open: View): boolean {
    return this.#holders.get(this.#slot(open)) === view;
  }

  /** Every window held now, to the view that holds it, as an answer says it (a view opened on no window is the `holder` of its answer alone). */
  #held(): Record<string, string> {
    return Object.fromEntries([...this.#holders].filter(([window]) => window !== NO_WINDOW));
  }

  /** What an answer says of the holds (rule 152): the holder of `open`'s window, and every window held. */
  #holding(open: View): { holder: string | null; holders: Record<string, string> } {
    return { holder: this.#holders.get(this.#slot(open)) ?? null, holders: this.#held() };
  }

  /**
   * Whether a call meets the person's hands (rule 51): while a view's person holds control, a call in the window that view was opened on does, so does
   * a call of another window with a tab in the Chrome window they hold, or, for one acting in a page (`inPage`), whose current tab is in a Chrome window
   * other than its own; a fill (`target`) does when its tab is one of theirs or can't be found. So does every call when the window can't be told: the
   * first window gone, for a view opened on none or a call naming none. Another task's window, a tab group of its own, goes on.
   */
  async meetsHands(
    driver: BrowserDriver,
    where: { readonly window?: string | undefined; readonly target?: string | undefined; readonly inPage?: boolean },
  ): Promise<boolean> {
    for (const holder of this.#holders.values()) {
      if (await this.#reachedBy(holder, driver, where)) {
        return true;
      }
    }
    return false;
  }

  /** Whether a call meets the hands of the person who holds control through `holder` (`meetsHands`). */
  async #reachedBy(
    holder: string,
    driver: BrowserDriver,
    where: { readonly window?: string | undefined; readonly target?: string | undefined; readonly inPage?: boolean },
  ): Promise<boolean> {
    const home = driver.homeWindow();
    const held = this.#views.get(holder)?.window ?? home;
    if (this.#views.get(holder) === undefined || held === undefined) {
      return true;
    }
    if (where.target !== undefined) {
      return driver.reaches(held, { target: where.target });
    }
    const window = where.window ?? home;
    return window === undefined || driver.reaches(held, { window, ...(where.inPage === true ? { inPage: true } : {}) });
  }

  /** Whether the person holds `window` now: the window of a view they hold, or the first window for a view opened on none; one that can't be told counts as held. */
  #holdsWindow(window: string, driver: BrowserDriver): boolean {
    for (const holder of this.#holders.values()) {
      const held = this.#views.get(holder)?.window ?? driver.homeWindow();
      if (held === undefined || held === window) {
        return true;
      }
    }
    return false;
  }

  /**
   * The edge's desired state, applied as written (viewer round 11): every view of the edge's session record with its holder. A
   * view this extension has that is not listed is closed (a held one is let go of first: control is back with Sylo and no note goes to a viewer that is not there).
   * A hold is kept or removed by it and never granted: the person's hold is the one their own take gave (`view_control`), kept while the view is listed as theirs and
   * let go of otherwise. A listed view this extension lacks is ignored: the edge's lease for it ends through the extension's own `view_gone`. The shape a listed
   * view carries is ignored (the page is one size). The same state applied twice changes nothing more.
   * `seen` is the views this extension had when the state arrived, when the link tells it: a view made since is the edge's newer word and is not closed by this state.
   * `held` is the view the person held then (null: none): a hold given since is the person's newer word and is not removed by this state.
   * Resolves when the closes are done.
   */
  async apply(listed: readonly DesiredView[], seen?: readonly string[], held?: string | null): Promise<void> {
    await this.#closeUnlisted(new Set(listed.map((each) => each.id)), seen === undefined ? undefined : new Set(seen));
    await this.#holdListed(listed, held);
    for (const each of listed) {
      const open = this.#views.get(each.id);
      if (open === undefined) {
        continue;
      }
      // A phone that attaches again sees the page as it is now, not as it was when the pictures stopped.
      const unwatched = each.attached === false;
      const changed = (open.unwatched === true) !== unwatched;
      open.unwatched = unwatched;
      if (changed) {
        this.#feeding(open.stream);
      }
    }
  }

  /** The views the edge does not list close (of `seen`, when told which); a held one gives the browser back as it ends (`#stop`). */
  async #closeUnlisted(wanted: ReadonlySet<string>, seen?: ReadonlySet<string>): Promise<void> {
    for (const [view, open] of [...this.#views]) {
      if (!wanted.has(view) && seen?.has(view) !== false) {
        this.#channel?.send(view, { kind: "closed" });
        await this.#stop(view, open);
        this.#channel?.forget(view);
      }
    }
  }

  /**
   * The person's hold is kept or removed by the state, never granted: it stays with the view that holds it while the edge lists that view as the person's, and is let go
   * of when it does not (or lists none). A view listed as theirs that they did not take is not held, and a stale holder on another view is not promoted when the hold
   * moves: only the person's own take (`view_control`, which the device's sealed take came before) gives the browser to anyone.
   */
  async #holdListed(listed: readonly DesiredView[], held?: string | null): Promise<void> {
    // (holds that are not the ones the state arrived to find were given by a take after it: the state is older than that take, and removes nothing of it)
    if (held !== undefined && this.holding() !== (held ?? undefined)) {
      return;
    }
    for (const [window, holder] of [...this.#holders]) {
      if (!listed.some((each) => each.id === holder && each.holder === "person")) {
        await this.#hand(window, undefined);
      }
    }
  }

  /**
   * The one place the holder of a window changes: `to` is the view the person holds `window` through from now on, none when Sylo has it; no other window's holder
   * is touched. The new holder is set before anything is awaited, so no input of the view that loses it can pass a look after this. The view that loses it (`ending` when it
   * is already gone from `#views`) lets go of what the person holds, takes no ask of theirs from before as standing, and numbers its pictures anew (a picture from before is
   * no ground for an input); with "tell" it is told control is back with Sylo and shown the page afresh, and told it moved when it lost it to another view's take. Every route
   * that gives the browser, takes it back or ends the view comes here.
   */
  async #hand(window: string, to: string | undefined, how: "tell" | "silent" = "tell", ending?: View): Promise<void> {
    const from = this.#holders.get(window);
    if (to === undefined) {
      this.#holders.delete(window);
    } else {
      this.#holders.set(window, to);
    }
    if (from === to) {
      return;
    }
    // (the view that gains it numbers its pictures anew too, before anything is awaited: what it was shown before is no ground for an input of its own)
    const gained = to === undefined ? undefined : this.#views.get(to);
    if (gained !== undefined) {
      this.#next(gained);
    }
    const lost = from === undefined ? undefined : (ending ?? this.#views.get(from));
    // The tab the person holds the browser through is held: never closed while they do (a task's tab they work in is theirs for the task). The tab given up first, so a
    // view of the same tab that gains the browser keeps it held.
    if (lost !== undefined) {
      this.#holdTab(lost.tab, false);
    }
    if (gained !== undefined) {
      this.#holdTab(gained.tab, true);
    }
    if (from === undefined || lost === undefined) {
      return;
    }
    lost.taken = undefined;
    this.#next(lost);
    await this.#letGo(lost);
    if (how === "tell") {
      this.#told(from, lost, to !== undefined);
      this.#refresh(from, lost);
    }
  }

  /** A view that holds the browser for the person moved to another tab: the hold goes with it. */
  #moveHold(view: string, from: number | undefined, to: number | undefined): void {
    if (this.holds(view) && from !== to) {
      this.#holdTab(from, false);
      this.#holdTab(to, true);
    }
  }

  /** The tab the person holds the browser through is held (never closed, and written afresh on the hand back); `undefined` is a view with no tab. */
  #holdTab(tab: number | undefined, on: boolean): void {
    if (tab !== undefined) {
      this.#cdp.hold(tab, on);
    }
  }

  /** A call named `window` for `run` (a fill, or a view): the first to do so says whose the window is. */
  noteWindow(window: string, run: string): void {
    if (!this.#windowRuns.has(window)) {
      this.#windowRuns.set(window, run);
    }
  }

  /** The window was closed: it serves no run any more. */
  forgetWindow(window: string): void {
    this.#windowRuns.delete(window);
  }

  /**
   * Sylo's work in this Chrome is over and its driver let go of: a later driver names its windows again from the start, and none of the names is any run's. The views
   * end with it, so none keeps a name that a later driver gives to another run's window.
   */
  async forgetWindows(): Promise<void> {
    this.#windowRuns.clear();
    for (const [view, open] of [...this.#views]) {
      // (each view is told: the device is sent `closed` and the edge `ended`, so a view of a run that goes on is asked for again, never left with no picture)
      this.#channel?.send(view, { kind: "closed" });
      await this.#stop(view, open);
      this.#channel?.forget(view);
      this.#channel?.ended?.(view);
    }
  }

  get count(): number {
    return this.#views.size;
  }

  async run(call: RunningCall, driver: BrowserDriver): Promise<string> {
    const view = String(call.args.view);
    switch (call.op) {
      case "view_open":
        return this.#opening(call, driver, view);
      case "view_control":
        return this.#giving(call, driver, view);
      default:
        return this.#closing(view);
    }
  }

  async #opening(call: RunningCall, driver: BrowserDriver, view: string): Promise<string> {
    const existing = this.#views.get(view);
    // The run is what the device's offer must name: a view opened with no run could be answered by an offer for any, so it is not opened.
    const run = typeof call.args.run === "string" ? call.args.run : undefined;
    const window = typeof call.args.window === "string" ? call.args.window : undefined;
    if (existing !== undefined) {
      return this.#openedAgain(view, existing, { run, window }, driver);
    }
    // With no pinned head or no channel there is nobody to seal to: the view isn't opened and nothing leaves Chrome.
    if (this.#channel === undefined || !(await this.#channel.pinned())) {
      throw refused("no_relay", "unpaired");
    }
    // Only the window the person holds is theirs: a view for another task's window opens beside their hold.
    if (window !== undefined && this.#holdsWindow(window, driver)) {
      throw refused("person_active");
    }
    this.#driver = driver;
    // (a window with no tab of Sylo's is refused `not_found` here: the edge opens the task's page again. Once open, a window without one is waited for)
    const session = await driver.sessionOf(window);
    if (run === undefined) {
      throw refused("invalid_args", "run");
    }
    if (window !== undefined) {
      this.#windowIsRuns(window, run);
      this.noteWindow(window, run);
    }
    const stream = window ?? driver.homeWindow();
    if (stream === undefined) {
      throw refused("not_found");
    }
    this.#views.set(view, {
      session,
      tab: this.#cdp.tabOfSession(session),
      window,
      stream,
      run,
      streaming: false,
      chooser: undefined,
      frames: 0,
      lastFrame: 0,
      seq: 0,
      epoch: 0,
      doc: undefined,
      sent: new Map(),
      pump: undefined,
      taken: undefined,
      line: Promise.resolve(),
      held: undefined,
      away: undefined,
      tabsTold: undefined,
      wantsTabs: false,
      copies: false,
      copyUntil: 0,
      copyTimer: undefined,
      looking: false,
      note: noteName(),
    });
    // The web grant a browser's offer was signed under (rule 147): kept with the view, never read as anything but a grant to check that offer against.
    const grant = typeof call.args.grant === "string" ? decodeBase64url(call.args.grant) : undefined;
    this.#channel.expect(view, run, grant);
    return JSON.stringify({ view });
  }

  /** A window belongs to the run that made use of it first: an offer the person signed for another run cannot open a view of this one's window. */
  #windowIsRuns(window: string, run: string): void {
    const owner = this.#windowRuns.get(window);
    if (owner !== undefined && owner !== run) {
      throw refused("not_found", "window_run");
    }
  }

  /**
   * The edge asks for a view this extension has. Asked for the same run in another window, it is the run's window changing (`#repoint`); anything else is the same
   * view opened twice.
   */
  async #openedAgain(
    view: string,
    existing: View,
    asked: { readonly run?: string | undefined; readonly window?: string | undefined },
    driver: BrowserDriver,
  ): Promise<string> {
    if (asked.run !== undefined && existing.run === asked.run && asked.window !== undefined && asked.window !== existing.window) {
      return this.#repoint(view, existing, asked.window, driver);
    }
    throw refused("exists");
  }

  /**
   * The edge moved the run's window (its page was opened again) while the person holds this view of it: the view, and the hold with it, are the new window's from now
   * on, for the same run only and into a window no other run has used, and the stream follows. Nothing else changes a view's window.
   */
  async #repoint(view: string, open: View, window: string, driver: BrowserDriver): Promise<string> {
    const check = (): void => {
      this.#windowIsRuns(window, open.run);
      // (a window another view of the person's holds is theirs through that view)
      if (this.#holders.get(window) !== undefined && this.#holders.get(window) !== view) {
        throw refused("person_active");
      }
    };
    check();
    await driver.sessionOf(window);
    if (this.#views.get(view) !== open) {
      throw refused("not_found");
    }
    // (the wait gave others time: the window may have been taken by another run or another view's hold meanwhile)
    check();
    this.#driver = driver;
    this.noteWindow(window, open.run);
    const before = open.stream;
    const slot = this.#slot(open);
    const held = this.#holders.get(slot) === view;
    if (held) {
      this.#holders.delete(slot);
    }
    open.window = window;
    open.stream = window;
    if (held) {
      this.#holders.set(this.#slot(open), view);
    }
    this.#next(open);
    // (the view reads the new window's stream from now on, and its first picture of it is not held back by the pacing gap)
    this.#unfeed(open);
    open.lastFrame = 0;
    this.#feeding(before);
    this.#feeding(window);
    this.#told(view, open);
    return JSON.stringify({ view });
  }

  /**
   * The views the person holds control of now, none when Sylo does, as one word that changes when any hold does (the views' ids, in order, joined; with one hold, that
   * view's id): the edge's desired state is applied only while it still stands (`apply`'s `held`).
   */
  holding(): string | undefined {
    return this.#holders.size === 0 ? undefined : [...this.#holders.values()].sort().join(",");
  }

  /** The person's device is given the browser: it must have asked, be listed, and the tab comes to the front first. */
  async #takeOver(open: View, view: string, driver: BrowserDriver): Promise<void> {
    // The person's own device asks for the browser in a sealed note, made on a picture it had drawn; the edge's word alone does not bring a
    // window of the person's Chrome to the front of their screen, where it could take the keyboard's focus.
    if (!(await this.#asked(open))) {
      throw refused("not_found");
    }
    // And the device must still be one of the account's now, by the newest head read afresh: a phone the person removed since its take is given nothing.
    if (this.#channel !== undefined && !(await this.#channel.listed(view, true))) {
      throw refused("not_found");
    }
    // The tab comes to the front before the person's hands are given it; one that has gone leaves control with Sylo (rule 50).
    await this.#front(open, driver).catch(() => {
      throw refused("not_found");
    });
    // A view that ended while the tab was brought forward holds nothing to give.
    if (this.#views.get(view) !== open) {
      throw refused("not_found");
    }
    await this.#hand(this.#slot(open), view);
  }

  /**
   * The person's ask is answered once, by the one who decides: a refusal reaches their device on the sealed channel, so it never waits on "Taking control" for an
   * answer that will not come. A view that holds the browser already keeps it, and says so.
   */
  #answerRefused(view: string, open: View): void {
    const holds = this.#holdsView(view, open);
    this.#channel?.send(view, { ...this.#control(holds ? "person" : "sylo"), ...(holds ? {} : { refused: true as const }) });
  }

  async #giving(call: RunningCall, driver: BrowserDriver, view: string): Promise<string> {
    const open = this.#views.get(view);
    if (open === undefined) {
      throw refused("not_found");
    }
    const control = call.args.control === "person" ? "person" : "sylo";
    // A view that holds the browser already keeps it: the edge's hand-over for it (it probes a parked view it found after a restart) changes nothing, asks nothing
    // of the device and sends it nothing, whatever the state of its take or its channel.
    if (control === "person" && this.#holdsView(view, open)) {
      return JSON.stringify({ view, control, ...this.#holding(open) });
    }
    // Only a view whose sealed channel is open can be given the browser: without the person's device there is nobody to give it to, and the
    // window must not come to the front of the person's screen on the edge's word alone.
    if (control === "person") {
      try {
        if (!open.streaming) {
          throw refused("not_found");
        }
        await this.#takeOver(open, view, driver);
      } catch (error) {
        this.#answerRefused(view, open);
        throw error;
      }
    } else {
      if (this.#holdsView(view, open)) {
        await this.#hand(this.#slot(open), undefined, "silent");
      }
      // Whoever has the browser back, no ask of the person's from before stands.
      open.taken = undefined;
    }
    // A picture from before the change is no ground for an input after it: the page is taken again as it is now, numbered in the new stretch.
    this.#next(open);
    this.#channel?.send(view, this.#control(control));
    this.#refresh(view, open);
    // who holds control now, for your Sylo's record (rule 50): a take-back for another view leaves the holder holding it
    return JSON.stringify({ view, control, ...this.#holding(open) });
  }

  /** Whether the device's `take` came, or comes soon (it travels by its own connection); it is spent by being used. */
  async #asked(open: View): Promise<boolean> {
    const end = Date.now() + TAKE_WAIT_MS;
    while (Date.now() < end && !(open.taken !== undefined && Date.now() - open.taken <= TAKE_LIFE_MS)) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    const asked = open.taken !== undefined && Date.now() - open.taken <= TAKE_LIFE_MS;
    open.taken = undefined;
    return asked;
  }

  async #closing(view: string): Promise<string> {
    const open = this.#views.get(view);
    if (open === undefined) {
      throw refused("not_found");
    }
    this.#channel?.send(view, { kind: "closed" });
    await this.#stop(view, open);
    this.#channel?.forget(view);
    return JSON.stringify({ view, closed: true, frames: open.frames, ...this.#holding(open) });
  }

  /** The view ends here: it holds nothing, its picture stops and its stretch of control ends. */
  async #stop(view: string, open: View): Promise<void> {
    this.#views.delete(view);
    clearTimeout(open.away);
    open.away = undefined;
    if (this.#holdsView(view, open)) {
      await this.#hand(this.#slot(open), undefined, "silent", open);
    }
    this.#unfeed(open);
    this.#feeding(open.stream);
    this.#unwatchCopies(open);
    open.sent.clear();
    await this.#release(open);
  }

  /** The views that watch a DevTools session share its one file chooser interception: it starts with the first and ends with the last. */
  async #acquire(open: View): Promise<void> {
    if (open.chooser === open.session) {
      return;
    }
    const session = open.session;
    open.chooser = session;
    const held = this.#watching.get(session) ?? 0;
    this.#watching.set(session, held + 1);
    if (held > 0) {
      return;
    }
    // A tap on a file input in the person's own Chrome would open the computer's own file chooser, which a view never does; that is a renderer command, so it is not
    // waited for past `RENDERER_MS` (a page that is navigating takes it when it commits).
    await this.#renderer(session, "Page.setInterceptFileChooserDialog", { enabled: true });
  }

  /** Lets go of the interception the view holds (the one it took, never the session it has moved to since): a view that is stopped while it moves lets go once. */
  async #release(open: View): Promise<void> {
    const session = open.chooser;
    if (session === undefined) {
      return;
    }
    open.chooser = undefined;
    const left = (this.#watching.get(session) ?? 1) - 1;
    if (left > 0) {
      this.#watching.set(session, left);
      return;
    }
    this.#watching.delete(session);
    await this.#cdp.send("Page.setInterceptFileChooserDialog", { enabled: false }, { sessionId: session }).catch(() => undefined);
  }

  /** The page the pictures show is no longer the one the last pictures showed: an input made on one of those is stale. */
  #next(open: View): void {
    open.epoch += 1;
  }

  /**
   * Sends a command to the page's renderer, and waits for its answer `RENDERER_MS` at most. A renderer that does not answer is busy with a navigation to a slow server
   * (`RENDERER_MS`): none is sent to it again until that command ends, and the caller gets nothing and goes on with what the browser knows. Chrome runs the command
   * when the page commits.
   */
  async #renderer<T = Record<string, unknown>>(session: string, method: string, params: Record<string, unknown> = {}): Promise<T | undefined> {
    if (this.#stalled.has(session)) {
      return undefined;
    }
    const sent = this.#cdp
      .send<T>(method, params, { sessionId: session, timeoutMs: RENDERER_QUEUED_MS })
      .then((answer) => ({ answer }))
      .catch(() => ({ answer: undefined }));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const quick = await Promise.race([
      sent,
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), RENDERER_MS);
      }),
    ]);
    clearTimeout(timer);
    if (quick !== undefined) {
      return quick.answer;
    }
    const queued = sent.then(() => {
      if (this.#stalled.get(session) === queued) {
        this.#stalled.delete(session);
      }
    });
    this.#stalled.set(session, queued);
    return undefined;
  }

  /**
   * The id of the document in the view's tab right now (the DevTools `loaderId` of its main frame). While the renderer does not answer, the document is the one the tab
   * has until the navigation commits: the id the page events gave, else the tab's current history entry (the browser's own answer, named `nav-<entry>` so it is never
   * taken for a loader id), which `#picture` replaces by the real one as soon as the renderer answers. The commit itself is an event (`#navigated`).
   */
  async #document(open: View): Promise<string | undefined> {
    const tree = await this.#renderer<{ frameTree?: { frame?: { loaderId?: unknown } } }>(open.session, "Page.getFrameTree");
    if (tree !== undefined) {
      const id = tree.frameTree?.frame?.loaderId;
      return typeof id === "string" && /^[A-Za-z0-9._-]{1,64}$/.test(id) ? id : undefined;
    }
    if (!this.#stalled.has(open.session)) {
      return undefined;
    }
    if (open.doc !== undefined && !open.doc.startsWith(ENTRY_DOC)) {
      return open.doc;
    }
    const history = (await this.#cdp.send("Page.getNavigationHistory", {}, { sessionId: open.session }).catch(() => undefined)) as
      | { currentIndex?: number; entries?: { id?: unknown }[] }
      | undefined;
    const entry = history?.entries?.[history.currentIndex ?? -1]?.id;
    return typeof entry === "number" && Number.isInteger(entry) && entry >= 0 ? `${ENTRY_DOC}${entry}` : undefined;
  }

  /** How long the person's hands have been off the views, in ms: none (Infinity) if they never sent an input here. */
  quietFor(): number {
    return this.#lastInput === undefined ? Number.POSITIVE_INFINITY : Math.max(0, Date.now() - this.#lastInput);
  }

  /**
   * The viewer's input, once the sealed channel opened it: only for the view that holds control, only into its own tab, and only if it was made
   * on a picture of the page as it still is: the same document, the same stretch of control, and not long ago. Anything else is dropped, and
   * the viewer is told, so a tap or a word the person made on what they saw never lands on a page they did not.
   */
  async input(view: string, input: ViewUp): Promise<boolean> {
    const open = this.#views.get(view);
    if (open === undefined || input.kind === "end") {
      return this.#input(view, input);
    }
    const run = open.line.then(() => this.#input(view, input));
    open.line = run.catch(() => undefined);
    return run;
  }

  /** What the device says of itself, made on no picture: that it wants the window's tabs, and that it takes `copied` notes (the shape of its picture is heard and changes nothing: the page keeps its size). */
  #said(open: View, input: Extract<ViewUp, { kind: "shape" | "tabs" | "copies" }>): void {
    if (input.kind === "copies") {
      // Said once for each channel, after it saw `copy` in a control note. Nothing is sent before it.
      open.copies = true;
      return;
    }
    if (input.kind === "tabs") {
      // The device asks for the window's tabs, from the moment its channel is open and it has seen the extension list them; the list goes at once and then as it changes.
      open.wantsTabs = true;
      open.tabsTold = undefined;
      this.#tabsChanged();
      return;
    }
  }

  /** The device's own end of the view. */
  async #endedBy(view: string, open: View | undefined): Promise<void> {
    if (open !== undefined) {
      await this.#stop(view, open);
      this.#channel?.forget(view);
    }
  }

  /**
   * One device input. Each numbered tap, word and key is answered exactly once, whichever way it leaves: the answer is the `verdict` the route below sets at
   * the place it ends (it did not hold the browser, the picture was stale, Chrome took it), and an error before anything took effect is `failed`. The first
   * `landed` stands: an input of several events (a tap's press and release, a key's down and up) took effect once its first was answered.
   */
  async #input(view: string, input: ViewUp): Promise<boolean> {
    const verdict: { result?: InputResult } = {};
    try {
      return await this.#route(view, input, verdict);
    } catch (error) {
      // (an input that already took effect (its press or key down was answered) is `landed` whatever came after: the person must not be told to do it again)
      verdict.result ??= "failed";
      throw error;
    } finally {
      this.#ack(view, input, verdict.result);
    }
  }

  async #route(view: string, input: ViewUp, verdict: { result?: InputResult }): Promise<boolean> {
    const open = this.#views.get(view);
    if (input.kind === "end") {
      await this.#endedBy(view, open);
      return false;
    }
    if (open === undefined) {
      return false;
    }
    if (input.kind === "shape" || input.kind === "tabs" || input.kind === "copies") {
      this.#said(open, input);
      return false;
    }
    if (input.kind === "take") {
      await this.#takeIfSeen(view, open, input.seen);
      return false;
    }
    if (!this.#holdsView(view, open)) {
      verdict.result = "not_held";
      return false;
    }
    if (input.kind === "tab") {
      // A choice of Chrome's own tab strip, not an input on the page: it names no picture, and the page it is made on is not what it changes.
      await this.#chooseTab(view, open, input.id);
      return false;
    }
    // (the person's hands are on the page: a move of it in the seconds after is a step of what they are doing, not the end of it)
    this.#lastInput = Date.now();
    if (input.kind === "copy") {
      // The person asked to copy what is selected in the page: made on no picture, so it names none.
      await this.#copySelected(view, open);
      return false;
    }
    if (input.kind === "drag" && (await this.#dragGone(view, open, input))) {
      return false;
    }
    return this.#onPage(view, open, input, verdict);
  }

  /** An input on the page: made on a picture, so it is held to the one the page still shows, and it is sent or told as stale. */
  async #onPage(view: string, open: View, input: PageInput, verdict: { result?: InputResult }): Promise<boolean> {
    const seen = await this.#seenCurrent(view, open, input.seen);
    if (seen === undefined || !this.#holdsView(view, open)) {
      // (a hold lost while the check waited is a hold the person no longer has; a page that moved on is a stale picture)
      verdict.result = this.#holdsView(view, open) ? "stale" : "not_held";
      await this.#stale(view, open);
      return false;
    }
    return this.#dispatchOrStale(view, open, input, seen, verdict);
  }

  /**
   * A drag's message that is dropped before the page is looked at (`dragDropped`), or that is made on a page other than the one the button went down on: its moves and its end are not made on the new page, whatever picture of it they name. The button
   * is let up where it stands (the debugger sends that release only to the page the press was on, and drops it after a commit), and the phone is told to look again.
   */
  async #dragGone(view: string, open: View, input: Extract<ViewUp, { kind: "drag" }>): Promise<boolean> {
    if (dragDropped(open, input)) {
      return true;
    }
    const drag = open.held?.drag;
    if (input.phase === "start" || drag === undefined || (drag.session === open.session && drag.gen === this.#commitsOf(open))) {
      return false;
    }
    await this.#stale(view, open);
    return true;
  }

  /** Sends the input to the page it was aimed at; if the tab committed another document meanwhile, nothing of it is sent and the phone is told to look again. */
  async #dispatchOrStale(view: string, open: View, input: PageInput, picture: Sent, verdict: { result?: InputResult }): Promise<boolean> {
    try {
      await this.#dispatchWatching(view, open, input, picture, verdict);
      verdict.result = "landed";
      return true;
    } catch (error) {
      // Whatever stopped it (a page that gave way, a picture that did not finish, a press Chrome refused or never answered), a button the view holds is let
      // go of here and the mark of it cleared. The release is the debugger's to send or drop: it goes only for a press it has recorded down on the page.
      await this.#letGo(open);
      if (!(error instanceof StaleInput)) {
        throw error;
      }
      // (a hold lost while it went is a hold the person no longer has; a press that already took effect stays `landed`, and the page that moved on is told after it)
      verdict.result ??= this.#holdsView(view, open) ? "stale" : "not_held";
      await this.#stale(view, open);
      return false;
    }
  }

  /** An input that was aimed at a page that is not there any more: a button the person has down is let up, and the phone is told to look again. */
  async #stale(view: string, open: View): Promise<void> {
    await this.#letGo(open);
    this.#channel?.send(view, { kind: "stale" });
  }

  /** Sends the input to the page. What the page copies in answer to a tap or key is looked for: the hook goes in before it (a page that loaded since has none), the look follows it. */
  async #dispatchWatching(view: string, open: View, input: PageInput, picture: Sent, verdict: { result?: InputResult }): Promise<void> {
    const copying = open.copies && endsInCopy(input);
    if (copying) {
      await this.#hookCopies(open, picture.session);
    }
    await this.#dispatch(open, input, picture, verdict);
    if (copying) {
      this.#watchCopies(view, open);
    }
  }

  /** A take is the person's ask for the browser, not an input on a point: it needs this open sealed channel and a picture this view sent, however long ago
   * and however many have left since (the pictures are numbered one by one, so a number from 1 to the last sent is one of them). The page moving on under
   * the person is no reason to refuse them the browser; their taps are held to a fresh picture. */
  async #takeIfSeen(view: string, open: View, seen: number): Promise<void> {
    if (Number.isInteger(seen) && seen >= 1 && seen <= open.seq) {
      await this.#take(view, open);
    }
  }

  /** Puts the copy hook in the page the view shows (page-copy.ts); best effort, and idempotent. */
  async #hookCopies(open: View, session: string): Promise<void> {
    // (a page whose navigation is pending would take the hook after the tap it is for, in a document that is about to be left)
    if (this.#stalled.has(session)) {
      return;
    }
    await this.#cdp
      .send(
        "Runtime.evaluate",
        { expression: hookSource(open.note), returnByValue: true, silent: true },
        { sessionId: session, person: true, timeoutMs: HOOK_WAIT_MS },
      )
      .catch(() => undefined);
  }

  /** The page is looked at for a copy for the moment after the person's input, every `COPY_POLL_MS`, and not at all after, nor while they do not hold the browser. */
  #watchCopies(view: string, open: View): void {
    open.copyUntil = Date.now() + COPY_WATCH_MS;
    if (open.copyTimer !== undefined) {
      return;
    }
    open.copyTimer = setInterval(() => void this.#lookForCopy(view, open), COPY_POLL_MS);
  }

  /** The look ends. What the page copied after it is forgotten in the page, so the person's next input does not pass on a copy that was not theirs. */
  #unwatchCopies(open: View, forget = false): void {
    clearInterval(open.copyTimer);
    open.copyTimer = undefined;
    open.copyUntil = 0;
    if (forget) {
      void this.#cdp
        .send(
          "Runtime.evaluate",
          { expression: takeSource(open.note), returnByValue: true, silent: true },
          { sessionId: open.session, person: true, timeoutMs: HOOK_WAIT_MS },
        )
        .catch(() => undefined);
    }
  }

  async #lookForCopy(view: string, open: View): Promise<void> {
    if (Date.now() > open.copyUntil || !this.#holdsView(view, open) || this.#views.get(view) !== open) {
      this.#unwatchCopies(open, true);
      return;
    }
    if (open.looking) {
      return;
    }
    open.looking = true;
    try {
      const answer = await this.#cdp.send(
        "Runtime.evaluate",
        { expression: takeSource(open.note), returnByValue: true, silent: true },
        { sessionId: open.session, person: true },
      );
      const text = textOf(answer);
      this.#copied(view, open, text);
      if (text !== undefined) {
        // one copy for each input of the person's: the look ends with the first, and the next tap or key looks again
        this.#unwatchCopies(open);
      }
    } catch {
      // a page that is gone or busy is looked at again on the next beat
    } finally {
      open.looking = false;
    }
  }

  /** The person's Copy: what is selected in the page now, sent as a copy; nothing when nothing is selected. */
  async #copySelected(view: string, open: View): Promise<void> {
    if (!open.copies) {
      return;
    }
    const answer = await this.#cdp
      .send("Runtime.evaluate", { expression: SELECTED_SOURCE, returnByValue: true, silent: true }, { sessionId: open.session, person: true })
      .catch(() => undefined);
    this.#copied(view, open, textOf(answer));
  }

  /** Sends the text to the device that holds the browser, sealed on its own channel: never to the cloud, never logged, and never when it does not hold the browser. */
  #copied(view: string, open: View, text: string | undefined): void {
    if (text === undefined || !open.copies || !this.#holdsView(view, open) || this.#views.get(view) !== open) {
      return;
    }
    this.#channel?.send(view, text.length > MAX_COPIED_CHARS ? { kind: "copied", tooLong: true } : { kind: "copied", text });
  }

  /** The device's numbered input (a tap, a word or a key it sent after it saw `acks`) is answered with what became of it, so it never waits on a silence. */
  #ack(view: string, input: ViewUp, result: InputResult | undefined): void {
    if (result !== undefined && (input.kind === "tap" || input.kind === "text" || input.kind === "key") && input.n !== undefined) {
      this.#channel?.send(view, { kind: "ack", n: input.n, result });
    }
  }

  /**
   * A device that already holds the browser has nothing to ask for: a take kept from then would be good for the next 10 s, to bring the window
   * forward again once the edge took the browser back.
   * And a device the person removed from their account asks for nothing: its key must still be listed by the newest head.
   */
  async #take(view: string, open: View): Promise<void> {
    if (!this.#holdsView(view, open) && (await this.#channel?.listed(view)) === true) {
      open.taken = Date.now();
    }
  }

  /**
   * Whether picture `seen` shows the page as it is: one of the last sent, in this stretch, no older than a moment, of the document the tab holds,
   * and not one a newer picture has stood in front of for longer than the device needs to draw it. Gives the picture; the input is sent only while the tab still
   * has as many commits as it had when the picture was taken (`DebuggerCdp` checks that again right before Chrome, `StaleInput`).
   */
  async #seenCurrent(_view: string, open: View, seen: number): Promise<Sent | undefined> {
    const picture = open.sent.get(seen);
    const current = picture === undefined ? undefined : await this.#document(open);
    if (picture !== undefined && picture.gen !== this.#commitsOf(open)) {
      this.#next(open);
      return undefined;
    }
    if (
      picture === undefined ||
      picture.session !== open.session ||
      picture.session !== this.#current(open) ||
      picture.epoch !== open.epoch ||
      Date.now() - picture.at > STALE_MS ||
      current !== picture.doc
    ) {
      if (picture !== undefined && current !== picture.doc) {
        this.#next(open);
      }
      return undefined;
    }
    // The page may have changed under the person since this picture, and the newer one may be held back on its way to them: an input named after the
    // older one, long after the newer one went, is dropped rather than landing on a control that moved.
    const now = Date.now();
    for (const [number, each] of open.sent) {
      if (number > seen && each.epoch === open.epoch && now - each.sentAt > SUPERSEDED_MS) {
        return undefined;
      }
    }
    return picture;
  }

  /**
   * The session of the tab the view's window shows now, as the driver knows its tabs: the one answer to which tab a view pictures and sends input to. A tab the driver
   * has let go of (released to the person, dragged out, closed) is not it, so nothing is sent to one; undefined while the window has no tab of Sylo's.
   */
  #current(open: View): string | undefined {
    return this.#driver?.streamSession(open.stream);
  }

  /** How many documents the view's tab has committed so far (see `Sent.gen`). */
  #commitsOf(open: View): number {
    return open.tab === undefined ? 0 : this.#cdp.commitsOf(open.tab);
  }

  /**
   * Whether the picture an input was made on is still the ground for it: the page as the person was shown it, in the stretch of control they were holding the browser
   * in. Looked at right before an input is sent, after every wait it made on the way (the picture's document, the copy hook, a button let up first).
   * Everything that makes a picture no ground numbers the view's pictures anew (`#next`): the holder changing (`#hand`), the view moving to another tab, its channel
   * made again. An input made on a picture of before is never sent, wherever its view and the person's hold have got to since.
   */
  #holds(open: View, picture: Sent): boolean {
    // (the tab the picture was of is the one the window shows: an input made on a picture of another tab, or of one the window no longer has, is never sent, whatever
    // count either tab has)
    return picture.epoch === open.epoch && picture.session === open.session && picture.session === this.#current(open);
  }

  async #dispatch(open: View, input: PageInput, picture: Sent, verdict: { result?: InputResult }): Promise<void> {
    // The person's own input, reached only from their device's sealed channel while they hold the browser: the guard lets it through as theirs,
    // not as Sylo acting. No cloud call (`view_control` included) ever reaches here. Each command goes to the tab its picture was of and carries the page's count:
    // none is sent to another tab or page, and the view's own session is never what an input is sent to.
    const session: Aimed = { sessionId: picture.session, person: true, commit: picture.gen };
    if ((input.kind === "tap" || (input.kind === "drag" && input.phase === "start")) && open.held?.button !== undefined) {
      // A press while the button is already down (a device that sent a tap, or a second start, in the middle of a drag) lets the old one up where it
      // stands first: the extension is the boundary, and never presses a button that is down.
      await this.#letGo(open);
    }
    if (!this.#holds(open, picture)) {
      throw new StaleInput("Input.dispatch");
    }
    if (input.kind === "tap") {
      await this.#tap(open, input, session, () => this.#holds(open, picture), verdict);
    } else if (input.kind === "scroll") {
      await this.#cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: input.x, y: input.y, deltaX: input.dx, deltaY: input.dy }, session);
    } else if (input.kind === "drag") {
      await this.#drag(open, input, session);
    } else if (input.kind === "text") {
      await this.#cdp.send("Input.insertText", { text: input.text }, session);
    } else {
      await this.#key(open, input.key, session, verdict);
    }
  }

  async #tap(open: View, input: Extract<ViewUp, { kind: "tap" }>, session: Aimed, still: () => boolean, verdict: { result?: InputResult }): Promise<void> {
    // The pointer comes to the point first, as a hand's does, so the page's hover and its focus handling see a click as it comes from a mouse.
    await this.#cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: input.x, y: input.y, button: "none", buttons: 0 }, session);
    // (the move waited at the debugger's gate: the person may not hold the browser by now, and the press is not theirs to send)
    if (!still()) {
      throw new StaleInput("Input.dispatchMouseEvent");
    }
    // (held before the press is sent: a press that went and was never answered is let up by `#letGo`)
    open.held = { button: { x: input.x, y: input.y, session: session.sessionId } };
    await this.#cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: input.x, y: input.y, button: "left", buttons: 1, clickCount: 1 }, session);
    // (the press took effect: a release that then fails is let go by `#letGo`, and the tap is not "failed")
    verdict.result = "landed";
    await this.#cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: input.x, y: input.y, button: "left", buttons: 0, clickCount: 1 }, session);
    open.held = undefined;
  }

  /** The left button held while the pointer moves, to select text or drag a slider; a drag that ends releases it where it stands. */
  async #drag(open: View, input: Extract<ViewUp, { kind: "drag" }>, session: Aimed): Promise<void> {
    if (input.phase !== "end") {
      open.held = { button: { x: input.x, y: input.y, session: session.sessionId }, drag: { gen: session.commit, session: session.sessionId } };
    }
    await this.#cdp.send("Input.dispatchMouseEvent", dragEvent(input), session);
    if (input.phase === "end") {
      open.held = undefined;
    }
  }

  /** A key down and up; the key is held from before its down is sent, and its up goes with the down's count: a commit in between refuses it, as it does a release. */
  async #key(open: View, name: string, session: Aimed, verdict: { result?: InputResult }): Promise<void> {
    const [down, up] = keyEvents(name);
    if (down === undefined || up === undefined) {
      return;
    }
    open.held = { ...open.held, key: { up, gen: session.commit, session: session.sessionId } };
    await this.#cdp.send("Input.dispatchKeyEvent", down, session);
    verdict.result = "landed";
    await this.#cdp.send("Input.dispatchKeyEvent", up, session);
    open.held = open.held?.button === undefined ? undefined : { button: open.held.button, ...(open.held.drag === undefined ? {} : { drag: open.held.drag }) };
  }

  /** Whatever the person holds (a button, a key) is let up where it stands: after any error, and when the view ended, lost control or lost the page it was held on. */
  async #letGo(open: View): Promise<void> {
    const held = open.held;
    if (held === undefined) {
      return;
    }
    open.held = undefined;
    if (held.button !== undefined) {
      await this.#cdp
        .send(
          "Input.dispatchMouseEvent",
          { type: "mouseReleased", x: held.button.x, y: held.button.y, button: "left", buttons: 0, clickCount: 1 },
          { sessionId: held.button.session, person: true },
        )
        .catch(() => undefined);
    }
    if (held.key !== undefined) {
      await this.#cdp.send("Input.dispatchKeyEvent", held.key.up, { sessionId: held.key.session, person: true, commit: held.key.gen }).catch(() => undefined);
    }
  }

  /** The sealed channel for `view` opened: its window's pictures start, and the viewer is told who holds the browser. */
  async opened(view: string): Promise<void> {
    const open = this.#views.get(view);
    if (open === undefined) {
      return;
    }
    // Its device made the channel (again): the view's own grace is over.
    clearTimeout(open.away);
    open.away = undefined;
    // (a channel made anew starts without the device's word that it takes copies: it says it again after this note's `copy`)
    open.copies = false;
    this.#unwatchCopies(open);
    if (open.streaming) {
      // The channel was made again after the link's pause (same view, same page): the viewer is told who holds the browser, the page is taken afresh and the pictures
      // before the pause are no ground for an input.
      this.#next(open);
      this.#told(view, open);
      this.#feeding(open.stream);
      this.#refresh(view, open);
      return;
    }
    open.streaming = true;
    open.doc = await this.#document(open);
    await this.#acquire(open);
    this.#told(view, open);
    this.#feeding(open.stream);
  }

  /** The note that says who holds the browser, and what the extension takes (scroll and drag, a shape, the window's tabs, an answer to each numbered input). */
  #control(control: "person" | "sylo", moved = false): Extract<ViewDown, { kind: "control" }> {
    return {
      kind: "control",
      control,
      ...(moved && control === "sylo" ? { moved: true as const } : {}),
      gestures: true,
      shape: true,
      tabs: true,
      copy: true,
      acks: true,
    };
  }

  /** The viewer is told who holds the browser, what the extension takes, and which tabs the window has. */
  #told(view: string, open: View, moved = false): void {
    this.#channel?.send(view, this.#control(this.#holdsView(view, open) ? "person" : "sylo", moved));
    open.tabsTold = undefined;
    this.#tabsChanged();
  }

  /** The tabs of the windows views show are looked at soon, once for any number of changes: a page that loads touches its title a dozen times. */
  #tabsChanged(): void {
    if (this.#tabsDue !== undefined) {
      return;
    }
    this.#tabsDue = setTimeout(() => {
      this.#tabsDue = undefined;
      void this.#tellTabsOnce();
    }, TABS_WAIT_MS);
  }

  /**
   * Each open view's viewer is sent the tabs of the window it shows when they are not what it last was sent. The list is the driver's own (the one a task's `tabs`
   * gives it): only tabs Sylo made, in the window the view was opened on, so a tab of the person's is neither listed nor chosen.
   */
  async #tellTabsOnce(): Promise<void> {
    // one look at a time: a change that comes while one runs asks for one more after it, not for one beside it
    if (this.#looking.running) {
      this.#looking.again = true;
      return;
    }
    this.#looking.running = true;
    try {
      do {
        this.#looking.again = false;
        await this.#tellTabs();
      } while (this.#looking.again);
    } finally {
      this.#looking.running = false;
    }
  }

  async #tellTabs(): Promise<void> {
    const driver = this.#driver;
    if (driver === undefined) {
      return;
    }
    for (const [view, open] of [...this.#views]) {
      if (!open.streaming || !open.wantsTabs) {
        continue;
      }
      const listed = await Promise.resolve()
        .then(() => driver.tabList(open.window))
        .catch(() => undefined);
      if (listed === undefined || this.#views.get(view) !== open || !open.streaming) {
        continue;
      }
      const tabs: ViewTab[] = listed.slice(0, MAX_VIEW_TABS).map((tab) => ({
        id: tab.id,
        title: tab.title.slice(0, MAX_TAB_WORD),
        host: hostOf(tab.url),
        current: tab.current,
      }));
      const text = JSON.stringify(tabs);
      if (text !== open.tabsTold) {
        open.tabsTold = text;
        this.#channel?.send(view, { kind: "tabs", tabs });
      }
    }
  }

  /** The person chose a tab of the window the view shows: it comes to the front, and the view follows it. A tab the window does not have is ignored. */
  async #chooseTab(view: string, open: View, id: string): Promise<void> {
    const driver = this.#driver;
    // (still the person's to choose after every wait: Sylo may have the browser back, or the view may have ended, while the driver was busy)
    const theirs = (): boolean => this.#holdsView(view, open) && this.#views.get(view) === open;
    if (driver !== undefined && theirs() && (await driver.chooseTab(open.window, id, theirs).catch(() => false)) && theirs()) {
      // (the stream follows the window's current tab, which the choice made: the pictures move within a look)
      this.#tabsChanged();
    }
  }

  /** The channel for `view` ended on its own (a message that wouldn't open): the picture stops and the person's hands are taken back. */
  async failed(view: string): Promise<void> {
    const open = this.#views.get(view);
    if (open === undefined) {
      return;
    }
    await this.#stop(view, open);
    this.#channel?.ended?.(view);
  }

  /**
   * The link to the edge went and the views stay, paused: the tab, the debugger, the screencast, who holds the browser and the page's size are all as they were,
   * and nothing is sent until the link is back and the device has made its channel again (`opened`). The edge keeps the browser as one session, so silence is no
   * end: a view ends here by its own re-key, by the edge's desired state when the link is back (`apply`, which closes the views it no longer lists), or by the one
   * fallback of the session's ten minutes (`RESULT_KEPT_MS`) from the drop, when no word of the edge comes at all.
   */
  suspend(): void {
    for (const [view, open] of this.#views) {
      open.away ??= setTimeout(() => void this.#expired(view, open), RESULT_KEPT_MS);
    }
    for (const name of new Set([...this.#views.values()].map((open) => open.stream))) {
      this.#feeding(name);
    }
  }

  /** The views the extension holds now: what it tells the edge when a link is admitted, so the edge ends the ones it no longer has and closes the rest here. */
  kept(): string[] {
    return [...this.#views.keys()];
  }

  /** A view's link did not come back for the grace: it ends, its device told nothing. */
  async #expired(view: string, open: View): Promise<void> {
    open.away = undefined;
    if (this.#views.get(view) !== open) {
      return;
    }
    this.#channel?.forget(view);
    await this.#stop(view, open);
  }

  /** The link to the edge went for good: every view ends with it. */
  async closeAll(): Promise<void> {
    this.#windowRuns.clear();
    for (const [view, open] of [...this.#views]) {
      this.#channel?.forget(view);
      await this.#stop(view, open);
    }
  }

  // Rule 50: the window's tab comes to the front of the display, in front of the other windows too, so the person's hands never land in
  // another task's window.
  async #front(open: View, driver: BrowserDriver): Promise<void> {
    if (open.window !== undefined) {
      await driver.showWindow(open.window);
    }
    // The window's current tab now, not the last one pictured. A window with none of Sylo's is given one on the last page it showed: the person is taking over a page.
    const session = driver.streamSession(open.stream) ?? (await driver.reopenForTakeover(open.stream).catch(() => undefined));
    const tabId = session === undefined ? undefined : this.#cdp.tabOfSession(session);
    if (tabId === undefined) {
      throw new Error("no tab");
    }
    const tab = await chrome.tabs.get(tabId);
    // (the tab is Sylo's still, right before it is brought forward: the task may have let it go while Chrome answered)
    if (session === undefined || driver.streamSession(open.stream) !== session || this.#cdp.tabOfSession(session) !== tabId) {
      throw new Error("no tab");
    }
    // (Sylo's own act: the activation and the focus Chrome reports for it are not the person taking the tab)
    this.#cdp.selfFront(tabId, tab.windowId);
    await chrome.tabs.update(tabId, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
  }

  #event({ method, params, sessionId }: CdpEvent): void {
    if (method === "Target.targetCreated" || method === "Target.targetInfoChanged" || method === "Target.targetDestroyed") {
      this.#tabsChanged();
    }
    if (sessionId === undefined) {
      return;
    }
    if (method === "Page.frameNavigated" || method === "Page.navigatedWithinDocument") {
      this.#navigated(sessionId, method, params);
    }
  }

  // The page of a view's tab navigated (a new document, or a new address in the same one): pictures from before it are no ground for input.
  #navigated(sessionId: string, method: string, params: Record<string, unknown>): void {
    const frame = params.frame as { parentId?: unknown; loaderId?: unknown } | undefined;
    if (method === "Page.frameNavigated" && frame?.parentId !== undefined) {
      return;
    }
    for (const open of this.#views.values()) {
      if (open.session !== sessionId) {
        continue;
      }
      this.#next(open);
      if (typeof frame?.loaderId === "string" && /^[A-Za-z0-9._-]{1,64}$/.test(frame.loaderId)) {
        open.doc = frame.loaderId;
      } else if (method === "Page.frameNavigated") {
        open.doc = undefined;
      }
    }
  }

  // The window's pictures. Every window a view shows has one `WindowStream` (apps/browser/src/broker/window-stream.ts), the cloud's own: it looks at the window's
  // current tab through the driver every 250 ms, streams that tab and moves to the next one when the window's current tab changes (a tab opened, closed, switched or
  // released), and takes a still a second while the page stands still. A window with none of Sylo's tabs has no picture and the view waits for one.

  /** The stream of window `name`, made when the first view that wants pictures of it does. */
  #streamOf(name: string): WindowStream {
    let stream = this.#streams.get(name);
    if (stream === undefined) {
      stream = new WindowStream(
        name,
        {
          cdp: () => this.#cdp,
          session: (window) => this.#driver?.streamSession(window),
          sessions: (window) => this.#driver?.tabSessions(window) ?? [],
          mark: (session) => {
            const tab = this.#cdp.tabOfSession(session);
            return tab === undefined ? 0 : this.#cdp.commitsOf(tab);
          },
          recover: (session) => {
            const tab = this.#cdp.tabOfSession(session);
            if (tab !== undefined) {
              void chrome.tabs.reload(tab).catch(() => undefined);
            }
          },
        },
        () => {
          const { quality, maxEdge, frameGapMs } = this.#settings().view;
          return { quality, maxWidth: maxEdge, maxHeight: maxEdge, ackGapMs: frameGapMs, whole: true };
        },
      );
      stream.onBroken((broken) => this.#brokenPage(name, broken));
      this.#streams.set(name, stream);
    }
    return stream;
  }

  /**
   * The window's page stopped being a live picture (its renderer crashed, or has been silent too long: a locked screen, a hung Chrome): its views are told the picture is stale,
   * which the screen shows as "Waiting for the page" over the last frame, and not a frozen frame that looks alive. The next real picture takes it back.
   */
  #brokenPage(name: string, broken: "crashed" | "unresponsive" | undefined): void {
    if (broken === undefined) {
      return;
    }
    for (const [view, open] of this.#views) {
      if (open.stream === name) {
        this.#channel?.send(view, { kind: "stale" });
      }
    }
  }

  /** Whether anything could show a picture of the view now: its channel is open, its link is not away and the edge says a phone is attached. */
  #wants(open: View): boolean {
    return open.streaming && open.away === undefined && open.unwatched !== true;
  }

  /**
   * Window `name`'s stream runs while some view of it wants pictures and rests when none does; each view that wants them reads it through a tap of its own, and one
   * that does not has none.
   */
  #feeding(name: string): void {
    const views = [...this.#views].filter(([, open]) => open.stream === name);
    for (const [, open] of views) {
      if (!this.#wants(open)) {
        this.#unfeed(open);
      }
    }
    const wanting = views.filter(([, open]) => this.#wants(open));
    if (wanting.length === 0) {
      this.#streams.get(name)?.stop();
      if (views.length === 0) {
        this.#streams.delete(name);
      }
      return;
    }
    const stream = this.#streamOf(name);
    stream.start();
    for (const [view, open] of wanting) {
      if (open.pump === undefined) {
        this.#feed(view, open, stream.tap());
      }
    }
  }

  #feed(view: string, open: View, tap: StreamTap): void {
    open.pump = { tap };
    void this.#pump(view, open, tap);
    this.#watchPicture(view, open, tap);
  }

  /**
   * A view that has shown nothing after `NO_PICTURE_MS` is not left to wait: Chrome hides the renderer of a minimised or covered window, so its captures never answer. The
   * window is put back to normal (never focused: Sylo does not take the person's keyboard) and a fresh capture is asked for, again each `NO_PICTURE_MS` until one is shown.
   */
  #watchPicture(view: string, open: View, tap: StreamTap): void {
    const timer = setTimeout(() => {
      if (open.pump?.tap !== tap || this.#views.get(view) !== open || open.frames > 0) {
        return;
      }
      this.#cdp.count("no_picture_retries");
      void this.#unhide(open).finally(() => {
        this.#streams.get(open.stream)?.refresh();
        this.#watchPicture(view, open, tap);
      });
    }, NO_PICTURE_MS);
    (timer as { unref?: () => void }).unref?.();
  }

  async #unhide(open: View): Promise<void> {
    try {
      const tab = open.tab === undefined ? undefined : await chrome.tabs.get(open.tab);
      if (tab === undefined) {
        return;
      }
      const window = await chrome.windows.get(tab.windowId);
      if (window.state === "minimized") {
        await chrome.windows.update(tab.windowId, { state: "normal", focused: false });
      }
    } catch {
      // A tab or window that is gone has nothing to bring back.
    }
  }

  #unfeed(open: View): void {
    open.pump?.tap.close();
    open.pump = undefined;
  }

  /** The view is shown the page as it is now: a new capture, numbered in the new stretch, after the stream's picture from before a change of hands or of link. */
  #refresh(view: string, open: View): void {
    const stream = this.#streams.get(open.stream);
    if (open.pump === undefined || stream === undefined) {
      return;
    }
    this.#unfeed(open);
    // (the picture that answers a change of hands or of link is not held back by the pacing gap: the person is waiting on it)
    open.lastFrame = 0;
    stream.refresh();
    this.#feed(view, open, stream.tap({ fromNow: true }));
  }

  /**
   * One view's reader of its window's stream: each picture it gets is the newest, sent no sooner than the pacing gap after the last and held for a link that has not
   * sent on what it holds (the newest waits; none is dropped unsent but by a newer). A picture of another tab than the one the view showed moves the view first.
   */
  async #pump(view: string, open: View, tap: StreamTap): Promise<void> {
    const live = (): boolean => open.pump?.tap === tap && this.#views.get(view) === open;
    let held: StreamFrame | undefined;
    while (live()) {
      let frame: StreamFrame;
      try {
        frame = held ?? (await tap.frame());
      } catch {
        return;
      }
      held = undefined;
      const wait = this.#settings().view.frameGapMs - (Date.now() - open.lastFrame);
      if (wait > 0) {
        await pause(wait);
        frame = tap.latest() ?? frame;
      }
      if (live() && (await this.#show(view, open, frame, live)) === "later") {
        held = frame;
        await pause(this.#settings().view.frameGapMs);
        held = tap.latest() ?? held;
      }
    }
  }

  /**
   * Whether a picture is of the page: its size is the page's within a scrollbar, or the page's scaled down whole, with the picture's own pixels being that scaled size
   * (Chrome sometimes labels a scaled screencast frame with the size it was scaled to, not the page's).
   */
  #isPageSize(frame: StreamFrame): boolean {
    const near = (a: number, b: number): boolean => Math.abs(a - b) <= SCROLLBAR_SLACK;
    if (near(frame.css.width, this.#page.width) && near(frame.css.height, this.#page.height)) {
      return true;
    }
    const scale = frame.css.width / this.#page.width;
    const scaled = scale > 0 && scale < 1 && Math.abs(frame.css.height / this.#page.height - scale) * this.#page.height <= SCROLLBAR_SLACK;
    return scaled && Math.abs(frame.w - frame.css.width) <= 2 && Math.abs(frame.h - frame.css.height) <= 2;
  }

  /** One picture of the stream to the view: it moves to the tab the picture is of first. `later` when the link has not sent on what it holds. */
  async #show(view: string, open: View, frame: StreamFrame, live: () => boolean): Promise<"done" | "later"> {
    // (a picture of a tab that is not the window's Sylo tab now, one made as the task let it go, is shown to no one)
    if (frame.session !== this.#driver?.streamSession(open.stream)) {
      return "done";
    }
    if (frame.session !== open.session) {
      await this.#moveTo(view, open, frame.session);
      if (!live()) {
        return "done";
      }
    }
    // A picture of a tab far from the page's own size was taken while the tab had no size override (Chrome drops it with the debugger, and a tab let go of has none): it
    // is the size of the window, not of the page, so it is shown to no one and the one size is written again. The next picture is of the page. (A scrollbar takes a
    // few pixels off the width a page measures, so only a size off by more than that is the window's.)
    if (!this.#isPageSize(frame)) {
      this.#cdp.count("frames_dropped_size");
      // (the still is taken at once, as for a picture of the wrong shape: the person is not left on the picture before)
      this.#streams.get(open.stream)?.refresh();
      this.#cdp.note("dropped_css_w", Math.round(frame.css.width));
      this.#cdp.note("dropped_css_h", Math.round(frame.css.height));
      const tab = this.#cdp.tabOfSession(frame.session);
      if (tab !== undefined) {
        void this.#cdp.offSize(tab);
      }
      return "done";
    }
    // A window smaller than the page's viewport streams only its corner of it, labelled with the whole size: a tap on such a picture lands somewhere else. It only
    // says that the page changed, and a capture of the page itself (which is whole) is taken instead.
    if (!showsWhole({ width: frame.w, height: frame.h }, frame.css)) {
      this.#cdp.count("frames_dropped_shape");
      this.#streams.get(open.stream)?.refresh();
      return "done";
    }
    return (await this.#picture(view, open, frame)) === "later" ? "later" : "done";
  }

  /**
   * The view moves to the tab the stream shows now. The cut first, before any wait, as every change of what the view shows is: it shows the new tab and its pictures
   * are numbered anew in one step, so no input made on a picture of the tab left passes `#holds` after it, and what the person has down is let up on the tab it was
   * pressed on. The hold of a view the person holds goes with it. The file chooser interception moves to the new tab.
   */
  async #moveTo(view: string, open: View, session: string): Promise<void> {
    const left = open.tab;
    open.session = session;
    open.tab = this.#cdp.tabOfSession(session);
    open.doc = undefined;
    this.#moveHold(view, left, open.tab);
    this.#next(open);
    await this.#letGo(open);
    await this.#release(open);
    if (this.#views.get(view) !== open) {
      return;
    }
    await this.#acquire(open);
    this.#tabsChanged();
  }

  /** Sends a picture: numbered, with the document it shows and the time, and remembered so an input can name it. `later` when the link has not sent on what it holds. */
  async #picture(view: string, open: View, frame: StreamFrame): Promise<"sent" | "dropped" | "later"> {
    const epoch = open.epoch;
    if (open.doc === undefined || open.doc.startsWith(ENTRY_DOC)) {
      open.doc = (await this.#document(open)) ?? open.doc;
    }
    // (a picture made before the tab committed another document shows a page that is gone, whether or not the view heard of it)
    if (
      open.doc === undefined ||
      epoch !== open.epoch ||
      frame.session !== open.session ||
      frame.session !== this.#driver?.streamSession(open.stream) ||
      frame.mark !== this.#commitsOf(open) ||
      this.#views.get(view) !== open ||
      !this.#wants(open)
    ) {
      return "dropped";
    }
    // (the first picture of a view never waits: the person is looking at nothing until it is there, and what the link holds then is not pictures of this view)
    if (open.frames > 0 && this.#channel?.congested?.() === true) {
      // The link has not sent on what it has: another picture would only queue behind them and show the page late.
      return "later";
    }
    const seq = open.seq + 1;
    this.#cdp.count("frames_shown");
    this.#cdp.note("shown_css_w", Math.round(frame.css.width));
    this.#cdp.note("shown_css_h", Math.round(frame.css.height));
    this.#cdp.note("shown_px_w", frame.w);
    this.#cdp.note("shown_px_h", frame.h);
    // (a picture within the scrollbar's slack of the page is of the page: it is labelled with the page's own size, the only size a tap is mapped through)
    const picture = { jpeg: frame.bytes, width: this.#page.width, height: this.#page.height };
    if (this.#channel?.send(view, { kind: "frame", ...picture, seq, at: frame.at, doc: open.doc }) !== true) {
      return "dropped";
    }
    open.seq = seq;
    open.frames += 1;
    this.#streams.get(open.stream)?.shown();
    open.lastFrame = Date.now();
    open.sent.set(seq, { doc: open.doc, at: frame.at, epoch, sentAt: Date.now(), gen: frame.mark, session: open.session });
    if (open.sent.size > KEPT_PICTURES) {
      open.sent.delete(open.sent.keys().next().value as number);
    }
    return "sent";
  }
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
