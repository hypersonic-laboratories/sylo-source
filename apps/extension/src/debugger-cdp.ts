// The box's DevTools client, over `chrome.debugger` in the person's own Chrome. The box's driver drives a whole Chrome of its own; here
// it sees only Sylo's tabs: the ones it made, the ones they opened, and those in windows it made. Every other tab, window and profile of
// the person's is invisible to it: it is never listed, attached to or closed. Browser-level commands Chrome keeps from extensions are
// answered from the tabs and windows APIs instead.
import type { BrokerLog, RunningCall } from "../../browser/src/broker/calls.ts";
import type { CdpClient, CdpEvent, SendOptions } from "../../browser/src/broker/cdp.ts";
import { ADD_SCRIPT } from "../../browser/src/broker/key-gate.ts";
import { type DisplayInfo, PAGE_METRICS, placeAside } from "./display.ts";
import { type FetchPattern, forDriver, Guard } from "./guard.ts";
import { kindOf, PictureGate, StaleInput } from "./input-gate.ts";
import { Ownership } from "./ownership.ts";
import { idleTabs, openRefusal, syloHosts } from "./policy.ts";
import { DEFAULT_SETTINGS, LOCAL, type Settings } from "./remote-config.ts";
import { ALL_RULE_IDS, networkRules } from "./rules.ts";

const PROTOCOL = "1.3";
/** The prefix of a tab's own session: the driver's sessions are strings, `chrome.debugger` names a tab by its number. */
const TAB_SESSION = "tab-";
/** What the person sees on every tab group Sylo works in. */
export const GROUP_TITLE = LOCAL.group.title;
const OWNED_KEY = "owned";
/** How many paused requests are remembered per tab (a request Chrome cancels is never settled, so the oldest are let go of). */
const MAX_PAUSED = 500;
/** How long a request held paused keeps the debugger on its tab: the payment hold's own limit, since its device may answer until then (a longer one fails at the park). */
const PAUSED_HOLD_MS = 5 * 60_000;
/** The commands that settle a request Chrome holds paused. */
const SETTLES_PAUSED: ReadonlySet<string> = new Set([
  "Fetch.continueRequest",
  "Fetch.continueResponse",
  "Fetch.fulfillRequest",
  "Fetch.failRequest",
  "Fetch.continueWithAuth",
]);
/** The commands that do something to a page, and so may open a tab in answer (a press, a key, a script, a navigation): a tab a page opens just then is the page's answer. */
const ACTING_METHODS = new Set([
  "Runtime.evaluate",
  "Runtime.callFunctionOn",
  "Page.navigate",
  "Page.reload",
  "Page.navigateToHistoryEntry",
  "Page.handleJavaScriptDialog",
]);
const isActing = (method: string): boolean => method.startsWith("Input.") || ACTING_METHODS.has(method);
/**
 * The reason `chrome.debugger.onDetach` gives when the bar Chrome shows ("started debugging this browser") was closed. Chrome gives the same reason for a press
 * on the bar's one button, Cancel, and for a bar it closed itself (two bars with one label on a tab), so it says nothing of who closed it.
 */
const BAR_CLOSED = "canceled_by_user";
/** How long none of Sylo's tabs may have been attached for the next attach to count as a new bar: Chrome closes an extension's bar once it has no debugger. */
const NEW_BAR_AFTER_MS = 5000;
/**
 * The hand watch: a script in a world of its own in each document of a tab of Sylo's notes when a key or a press the browser marks as the person's lands in the page
 * (`isTrusted`; Sylo's own presses through the debugger are too, and `Ownership.input` sets those apart by when they came). The page can't reach the world, and a page's
 * own synthetic events are not trusted. The extension reads the notes (`#readHands`) rather than being called, as a call back needs `Runtime.enable`, which a page can
 * detect. Only the time of each is kept, never what was pressed.
 */
const HAND_WORLD = "sylo-hand";
const HAND_NOTES = "__syloHands";
const HAND_SCRIPT = `(() => { if (globalThis.${HAND_NOTES} !== undefined) return; const notes = (globalThis.${HAND_NOTES} = []); const on = (event) => { if (event.isTrusted) { notes.push(Date.now()); if (notes.length > 32) notes.shift(); } }; for (const type of ["pointerdown", "keydown"]) addEventListener(type, on, { capture: true, passive: true }); })()`;
/** Answers null where the watch isn't on (a world made fresh, a document it never reached), so a read never mistakes no watch for no input. */
const HAND_READ = `globalThis.${HAND_NOTES} === undefined ? null : globalThis.${HAND_NOTES}.splice(0)`;
/** How often the notes of a watched tab in the window the person is in are read: what the person types or presses there is theirs within about this long. */
const HAND_READ_MS = 1000;
/** The ways into a page that only Chrome's own address bar, bookmarks and keyword search make: a navigation of one of these that Sylo didn't make is the person's. */
const PERSON_TRANSITIONS: ReadonlySet<string> = new Set(["typed", "address_bar", "auto_bookmark", "generated", "keyword", "keyword_generated"]);

/** What a read of a tab's hand notes found: none of the person's, the person's (the tab is theirs now), or nothing could be read. */
type HandRead = "untouched" | "touched" | "unknown";

interface Owned {
  readonly tabId: number;
  targetId: string | undefined;
  windowId: number;
  /** The address and title last told to the driver, so a change is told once. */
  told: string;
  /** The navigation entries the tab's history held while it was watched: a commit to one of these is a step through history, never a new address of the person's. */
  entries?: Set<number>;
  /**
   * The watch went on a document that was loaded already (a page's own capture listener, there before it, can hide a press from it): until the next main-frame
   * commit, a close treats the tab as unwatched (`#closeOwned`'s in-use rule).
   */
  lateDoc?: boolean;
}

type Listener = (event: CdpEvent) => void;

export interface DebuggerCdpOptions {
  readonly log: BrokerLog;
  /** A development build's hosts whose answer from a loopback address is tolerated; empty in a release build. */
  readonly loopbackHosts?: ReadonlySet<string>;
  /** The app and key page origins the build adds to those every build refuses (app-origins.ts `refusedOrigins`): the guard and the network rules refuse them. */
  readonly syloOrigins?: readonly string[];
  /** The debugger bar Chrome shows ("started debugging this browser") was closed, by a press on Cancel or by Chrome: the kill switch, which ends the link. */
  readonly onCancelled?: () => void;
  /** How long a tab may go without a command, with no call running and no view watching it, before the debugger is let go of (and the bar with it). */
  readonly idleDetachMs?: number;
  /** How long each step of putting the debugger back may take (`WAKE_STEP_MS`). */
  readonly wakeStepMs?: number;
  /** How long a document loading in a tab keeps the debugger on it past the idle wait (`LOAD_HOLD_MS`). */
  readonly loadHoldMs?: number;
  /** The settings in force (remote-config.ts): read each time they matter, so a change the cloud sends applies to the next tab or timer, not the next start. */
  readonly settings?: () => Settings;
}

/** How long the debugger stays on a tab nothing acts in: Chrome shows its "started debugging this browser" bar for as long as it is on any tab. */
export const IDLE_DETACH_MS = LOCAL.debugger.idleDetachMs;
/** How long each step of putting the debugger back on a tab may take: a page that holds a dialog open answers nothing in it, and must not wedge the tab. */
export const WAKE_STEP_MS = LOCAL.debugger.wakeStepMs;
/**
 * How long a document still loading in a tab (the answer to a click that is slow to come) keeps the debugger on it past the idle wait, so the document lands
 * through the gate and is never fetched a second time on the next wake. A page that never stops loading is let go of after this, and checked when it wakes.
 */
export const LOAD_HOLD_MS = LOCAL.debugger.loadHoldMs;
/** How long a woken page is asked whether it is loading: one holding a dialog open never says, and is then told nothing. */
const READY_STATE_MS = 1000;
/** The least time between two lines of the size diagnostic's counts. */
const TRACE_EVERY_MS = 30_000;

/**
 * The commands that set or clear a tab's page size. A tab of Sylo's has one size for the life of its task, written by `#emulate` alone: the driver's own are answered
 * and sent nowhere, so nothing but Sylo's one write (`PAGE_METRICS`) ever reaches Chrome for a tab.
 */
const SIZE_METHODS: ReadonlySet<string> = new Set(["Emulation.setDeviceMetricsOverride", "Emulation.clearDeviceMetricsOverride"]);

const CHOOSER = "Page.setInterceptFileChooserDialog";

/** What the driver sets on a tab's own session that is gone with the debugger, and so is set again when the debugger is put back. */
const SETTINGS = new Set([
  "Emulation.setFocusEmulationEnabled",
  "Target.setAutoAttach",
  "Page.setInterceptFileChooserDialog",
  "Page.setLifecycleEventsEnabled",
  "Page.setBypassCSP",
]);

/** What a command may say beyond the box's own: that it carries the person's own input (through a view), which is not Sylo acting and runs outside any call. */
export interface PersonSendOptions extends SendOptions {
  readonly person?: boolean;
  /**
   * The count of the tab's page commits (`commitsOf`) that the picture the person aimed at was taken at. Their input is sent only while the tab still has that
   * count: a page that committed since is not the one they saw, and the input is refused as `StaleInput`, not sent.
   */
  readonly commit?: number;
}

export class DebuggerCdp implements CdpClient {
  readonly #guard: Guard;
  readonly #listeners = new Set<Listener>();
  /** Sylo's tabs, by tab id. */
  readonly #tabs = new Map<number, Owned>();
  /** The windows Sylo made, and the tab group of each. */
  readonly #windows = new Map<number, number | undefined>();
  /** A frame's own session (a cross-site frame), by session id: the tab it is in. */
  readonly #children = new Map<string, number>();
  /** Tabs the driver has a session on (`Target.attachToTarget`); the debugger itself is on only those also in `#live`. */
  readonly #attached = new Set<number>();
  /** Tabs the debugger is on now. A tab the driver has a session on that is not here is parked: the debugger is put back when something acts in it. */
  readonly #live = new Set<number>();
  /** Tabs being put back, so two commands wait for the same attach. */
  readonly #waking = new Map<number, Promise<void>>();
  /** What the driver set on each tab's session, to set again on a new attach, by command (an `enable` by its domain). */
  readonly #settings = new Map<number, Map<string, { readonly method: string; readonly params: Record<string, unknown> }>>();
  /** How many hold each session's file chooser interception on (`#chooserTurn`). */
  readonly #choosers = new Map<string, { held: number; turning?: Promise<void> | undefined }>();
  /** Pictures of a tab and presses in it, kept from overlapping (input-gate.ts). */
  readonly #pictureGate = new PictureGate();
  /**
   * The pictures Chrome is taking of each tab, each ended by the commit of a new document in the tab. Chrome never answers a `Page.captureScreenshot` that was in
   * flight when the page it was taking gave way to a new one (it waits for a frame of a page that is gone, until the debugger leaves the tab), and a picture nobody
   * answers holds the person's presses back for the gate's whole ceiling. Measured on the rig's worker (viewer-diag, 2026-11-04): 7 pictures of 2,522 never came
   * back, every one sent 36 to 119 ms before the page's commit, and the first tap after Take control waited 3.8 to 3.9 s behind it in all 7.
   */
  readonly #pictures = new Map<number, Set<(error: Error) => void>>();
  /**
   * How many times each tab's main frame committed a new document while the debugger watched it (a debugger that was lost counts as one). Every picture is taken at
   * a count and every input is aimed at one: an input never reaches a page that is not the one it was aimed at (`#gatedCommand`).
   */
  readonly #commits = new Map<number, number>();
  /**
   * Tabs where a mouse button has been pressed (by the person or by Sylo) and not yet let up, each with the commit count it was pressed at. A release is sent only
   * to the page it was pressed on: once that page has given way, nothing holds the press any more, and the release would reach the new page as a `mouseup`.
   */
  readonly #down = new Map<number, number>();
  /** Whose each tab is (ownership.ts): the one place that says whether Sylo may close a tab. */
  readonly #hands = new Ownership();
  /** Tabs the person holds for the task and works in in Chrome itself: let go of, never closed, when the link ends. Their page size is Sylo's own like any other's. */
  readonly #local = new Set<number>();
  /** The windows whose task asks for the person now (`Desired.asking`, `askWindows`), and what says which window a tab is in (the driver's: `windowOf`). */
  #askedWindows: ReadonlySet<string> = new Set();
  #windowOf: ((sessionId: string) => string | undefined) | undefined;
  /**
   * The windows the edge's desired state lists as live tasks' (`Desired.windows`): the debugger stays on their tabs for as long as they are listed, and only tabs of
   * a window no live task holds are parked when idle (`#arm`).
   */
  #liveWindows: ReadonlySet<string> = new Set();
  /** Tabs with a screencast running: a view is watching them, so the debugger stays on. */
  readonly #casting = new Set<number>();
  /** Per tab, the requests Chrome holds paused for the driver or the payment hold, by request id (the session they were paused in): failed, not left to a detach to let out, when the tab is let go of. */
  readonly #paused = new Map<number, Map<string, { readonly session: string | undefined; readonly at: number }>>();
  readonly #parkTimers = new Map<number, ReturnType<typeof setTimeout>>();
  /** Commands under way in each tab: the debugger is not let go of under one. */
  readonly #inFlight = new Map<number, number>();
  readonly #idleDetachMs: number | undefined;
  readonly #wakeStepMs: number | undefined;
  readonly #loadHoldMs: number | undefined;
  readonly #settingsNow: () => Settings;
  /** Each time the debugger is put on a tab, a new number: a wake that gave up finds its number gone and changes nothing after (no gate, no rules). */
  readonly #generation = new Map<number, number>();
  /** The documents loading in each tab the debugger is on, by frame, since when one has been, and the document requests that may fail for them. */
  readonly #loading = new Map<number, { readonly frames: Map<string, number>; readonly requests: Map<string, string> }>();
  /** Tabs the guard's gate is on: the network rules cover a tab only until it is. */
  readonly #gated = new Set<number>();
  /** The Sylo app's and its key page's hosts, which the network rules block in every tab they cover (policy.ts `syloHosts`). */
  readonly #syloHosts: ReadonlySet<string>;
  readonly #log: BrokerLog;
  readonly #onCancelled: (() => void) | undefined;
  /** Set once the bar was closed: no tab is made or attached until the link is made again. */
  #barClosed: boolean = false;
  /** When the bar now up was first shown (the first attach after none of Sylo's tabs was attached for `NEW_BAR_AFTER_MS`), and when a tab last opened anywhere: told in the log only. */
  #barSince: number | undefined;
  #tabInsertedAt: number | undefined;
  /** When none of Sylo's tabs was last attached (0: not since this worker started). */
  #unattachedSince: number = 0;
  #discover: boolean = false;
  #ruled: Promise<void> = Promise.resolve();
  #open = true;
  /** Tabs Sylo is making itself, which `Target.createTarget` answers rather than an event. */
  #making = 0;
  /** When each tab was last used by a call, and when tabs were made in the last minute. */
  readonly #lastUsed = new Map<number, number>();
  /**
   * Counts only (the field rule), written to the log at most every `TRACE_EVERY_MS` while one moved: size writes by caller (`attach`, `wake`, `reassert`), attaches,
   * parks, and what the views did with the pictures they were given (`count`).
   */
  readonly #trace: Record<string, number> = {};
  #traceAt = 0;
  /** The tabs whose size was written since the debugger last came on them. */
  readonly #sized = new Set<number>();
  #opens: number[] = [];
  #running = 0;
  /** The calls running that do something to the page (all but a wait): the viewer's layout change is applied between these, not between the waits (`between`). */
  #acting = 0;
  /** What waits for no call of the task to be running (`between`), and what is being applied between two calls now. */
  readonly #quiet: (() => void)[] = [];
  readonly #applying = new Set<Promise<void>>();
  readonly #idle: ReturnType<typeof setInterval>;
  /** The hand watch's read of the window the person is in (`#readFocused`), and the read under way for each tab. */
  readonly #handTimer: ReturnType<typeof setInterval>;
  readonly #handReads = new Map<number, Promise<HandRead>>();

  constructor(options: DebuggerCdpOptions) {
    // A tab is asked of when the window its task works in is one the edge says asks for the person; the driver says which window a tab is in, each time it is asked.
    this.#hands.asking((tabId) => {
      const window = this.#windowOf?.(`${TAB_SESSION}${tabId}`);
      return window !== undefined && this.#askedWindows.has(window);
    });
    this.#guard = new Guard({
      ...options,
      port: {
        raw: (tabId, sessionId, method, params) => {
          this.#answered(tabId, method, params);
          return chrome.debugger.sendCommand(sessionId === undefined ? { tabId } : { tabId, sessionId }, method, params ?? {});
        },
        emit: (event) => this.#emit(event),
        closeTab: async (tabId) => void (await this.#closeOwned(tabId, "guard")),
        mainFrame: (tabId) => this.#tabs.get(tabId)?.targetId,
      },
    });
    this.#log = options.log;
    this.#syloHosts = syloHosts(options.syloOrigins ?? []);
    this.#onCancelled = options.onCancelled;
    this.#idleDetachMs = options.idleDetachMs;
    this.#wakeStepMs = options.wakeStepMs;
    this.#loadHoldMs = options.loadHoldMs;
    this.#settingsNow = options.settings ?? ((): Settings => DEFAULT_SETTINGS);
    void this.#recover();
    chrome.debugger.onEvent.addListener((source, method, params) => this.#event(source, method, (params ?? {}) as Record<string, unknown>));
    chrome.debugger.onDetach.addListener((source, reason) => {
      // The bar closing stops Sylo here, whoever closed it: what it opened closes, and nothing attaches again until the edge has moved the tasks off this
      // Chrome or the link is made anew (`resume`). Sylo never takes the debugger again by itself.
      if (reason === BAR_CLOSED) {
        this.#cancelled();
      }
      if (source.tabId !== undefined) {
        this.#forgetAttach(source.tabId);
        this.#guard.released(source.tabId);
        // (Chrome let go of the tab: whatever it held paused went with it, and there is nothing left to fail)
        this.#paused.delete(source.tabId);
      }
    });
    // A tab nobody has used for a while is closed, but never while a call is running.
    this.#idle = setInterval(() => {
      if (this.#running > 0) {
        return;
      }
      for (const tabId of idleTabs(this.#lastUsed, Date.now(), this.#settingsNow().tabs.idleCloseMs)) {
        // (a tab the person holds for the task is in use, whatever Sylo's last command was)
        if (!this.#hands.held(tabId)) {
          this.#log("box.chrome", { guard: "idle_close" });
          void this.#closeOwned(tabId, "idle_close");
        }
      }
    }, 60_000);
    this.#handTimer = setInterval(() => this.#readFocused(), HAND_READ_MS);
    chrome.tabs.onCreated.addListener((tab) => {
      this.#tabInsertedAt = Date.now();
      void this.#created(tab);
    });
    chrome.tabs.onUpdated.addListener((tabId, change, tab) => this.#updated(tabId, change, tab));
    chrome.tabs.onRemoved.addListener((tabId) => this.#removed(tabId));
    // A tab the person drags out of Sylo's window or tab group is theirs again: Sylo lets go of it at once.
    chrome.tabs.onAttached.addListener((tabId, info) => {
      if (!this.#windows.has(info.newWindowId)) {
        this.#release(tabId);
      }
    });
    chrome.tabs.onDetached.addListener((tabId) => this.#release(tabId));
    chrome.windows.onRemoved.addListener((windowId) => {
      this.#windows.delete(windowId);
      this.#hands.windowGone(windowId);
    });
    // The person uses a tab of Sylo's: it is the front tab of the window they are working in, or its window came to the front of their screen. Sylo lets go of it
    // at once (`#took`). Neither event needs a permission, and a person can type in or navigate only a tab that is the front tab of a focused window.
    chrome.tabs.onActivated.addListener(({ tabId, windowId }) => {
      if (this.#hands.activated(tabId, windowId)) {
        this.#took(tabId, "focus");
      }
    });
    chrome.windows.onFocusChanged.addListener((windowId) => {
      // (what the person did in the window they leave is read once more: the timer reads only the window they are in)
      this.#readFocused();
      for (const tabId of this.#hands.focusChanged(windowId)) {
        this.#took(tabId, "focus");
      }
      this.#readFocused();
    });
  }

  /** What the guard last shut a tab for, once (`Guard.closedBy`): a call that failed says it, so the model and the edge are told, not left with a page that went. */
  closedBy(): string | undefined {
    return this.#guard.closedBy();
  }

  /** A call began or ended: the floors apply only to what Sylo itself does, never to the person's own input through a view, even while a call is running. */
  begin(call: RunningCall): void {
    this.#running += 1;
    if (call.op !== "wait") {
      this.#acting += 1;
    }
    this.#guard.begin(call);
  }

  end(call: RunningCall): void {
    this.#running = Math.max(0, this.#running - 1);
    if (call.op !== "wait") {
      this.#acting = Math.max(0, this.#acting - 1);
    }
    this.#guard.end(call);
    if (this.#acting === 0) {
      for (const wake of this.#quiet.splice(0)) {
        wake();
      }
    }
  }

  /**
   * Runs `apply` between the task's calls: when none is running, and no call begins until it is done (`applied`). A change to the page made on a viewer's
   * account lands here, never in the middle of a click or a press the model decided on the page as it was.
   * Every call waits for the apply that is running (`applied`), so an apply may wait only for what is bounded and belongs to its own tab: a picture of that tab
   * (each ends by its timeout), its own commands. It never waits for a view, or for a page of another tab, to go quiet.
   */
  async between(apply: () => Promise<void>): Promise<void> {
    // One at a time, each when no call is running that acts on the page. A wait does nothing to it, so a change lands while the task waits, where the
    // first picture of a view would otherwise sit behind the wait (a task is most often in one when a person opens its view).
    for (;;) {
      if (this.#acting > 0) {
        await new Promise<void>((wake) => this.#quiet.push(wake));
      } else if (this.#applying.size > 0) {
        await Promise.all(this.#applying);
      } else {
        break;
      }
    }
    const done = apply().catch(() => undefined);
    this.#applying.add(done);
    try {
      await done;
    } finally {
      this.#applying.delete(done);
    }
  }

  /** What is being applied between two calls now, for a call about to begin to wait for; none when nothing is. */
  applied(): Promise<unknown> | undefined {
    return this.#applying.size === 0 ? undefined : Promise.all(this.#applying);
  }

  /** Holds a file in memory for the page's next file field, and says its token, which stands where a path would. */
  stageUpload(name: string, bytes: Uint8Array): string {
    return this.#guard.stageUpload(name, bytes);
  }

  dropUpload(token: string): void {
    this.#guard.dropUpload(token);
  }

  get open(): boolean {
    return this.#open;
  }

  /** Whether Sylo is working in this Chrome: a call is running or a tab of Sylo's is open. A tab nobody uses is closed after a while, so this ends by itself. */
  get working(): boolean {
    return this.#running > 0 || this.#tabs.size > 0;
  }

  /**
   * What `layer` wants paused on `session` (none takes the layer away). Chrome keeps one set of `Fetch` patterns per session, so the guard's own and
   * every layer's are enabled together. The box's driver is the layer "driver" through `send`.
   */
  async fetchPatterns(layer: string, session: string, patterns: readonly FetchPattern[] | undefined): Promise<void> {
    const tabId = this.tabOfSession(session);
    if (tabId === undefined || !this.#tabs.has(tabId)) {
      throw new Error("not Sylo's tab");
    }
    await this.#guard.fetchPatterns(tabId, session.startsWith(TAB_SESSION) ? undefined : session, layer, patterns);
  }

  /** A first look at every paused request, before the box's driver sees it: true when the gate dealt with it (continued, failed or fulfilled it). */
  setFetchGate(gate: ((event: CdpEvent) => boolean) | undefined): void {
    this.#guard.setFetchGate(gate);
  }

  /** Whether a tab is Sylo's: what the person's view and every op may touch. */
  owns(tabId: number): boolean {
    return this.#tabs.has(tabId);
  }

  /** How many documents the tab's main frame has committed (see `#commits`): a picture and an input are tied to the count they were made at. */
  commitsOf(tabId: number): number {
    return this.#commits.get(tabId) ?? 0;
  }

  tabOfSession(sessionId: string): number | undefined {
    return sessionId.startsWith(TAB_SESSION) ? Number(sessionId.slice(TAB_SESSION.length)) : this.#children.get(sessionId);
  }

  on(listener: Listener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /**
   * The link ended (expired, ended by the person or the cloud, or forgotten): the debugger is let go of, the tabs Sylo made or was given are closed, and
   * nothing is held. Nothing of the person's own is touched: a tab they used or hold is let go of, not closed (`#closeOwned`).
   */
  async endAll(): Promise<void> {
    const tabs = [...this.#tabs.keys()];
    // (the link is over: no task asks for the person through it any more, so what a task asked of is closed like any other tab of Sylo's, unless the person is in it)
    this.#askedWindows = new Set();
    this.#liveWindows = new Set();
    this.#guard.endAll();
    for (const tabId of tabs) {
      // (before the tab is forgotten: what is kept is let go of by `#release`, which knows only the tabs Sylo holds)
      // (a tab the person worked in, because its task asked or Take control held it, is let go of and never closed: they may be in another tab when the link ends)
      const closed = this.#local.has(tabId) ? this.#keepWorkedIn(tabId) : await this.#closeOwned(tabId, "end");
      this.#tabs.delete(tabId);
      this.#forgetAttach(tabId);
      this.#local.delete(tabId);
      this.#hands.released(tabId);
      if (closed) {
        await this.#detach(tabId);
      }
      this.#guard.released(tabId);
    }
    this.#children.clear();
    this.#windows.clear();
    this.#lastUsed.clear();
    this.#opens = [];
    this.#running = 0;
    this.#acting = 0;
    for (const wake of this.#quiet.splice(0)) {
      wake();
    }
    await this.#remember();
    await this.#rules();
  }

  // The bar was closed: whatever is open is closed, nothing more is made, and the owner of the link tells the edge. Chrome reports it once for each tab.
  // The log says how long the bar had been up and how long since a tab last opened, as numbers alone: a bar gone within a second of its first showing or of a
  // tab opening was closed by Chrome (two bars with one label), not by a hand. It tells nothing to the code: what happens is the same either way.
  #cancelled(): void {
    if (this.#barClosed) {
      return;
    }
    this.#barClosed = true;
    const now = Date.now();
    this.#log("box.chrome", {
      guard: "bar_closed",
      ...(this.#barSince === undefined ? {} : { barMs: now - this.#barSince }),
      ...(this.#tabInsertedAt === undefined ? {} : { tabInsertedMs: now - this.#tabInsertedAt }),
    });
    this.#onCancelled?.();
    void this.endAll();
  }

  /**
   * The ONE place a tab of Sylo's is closed: every path that ends a tab (the guard's shut, the idle wait, the link ending, the driver closing its page, a page opening
   * too many, a worker finding the last one's tabs) comes here, and nothing else in this extension calls `chrome.tabs.remove` (a test reads the source for it).
   * A tab is closed only if it is Sylo's (`Ownership.mayClose`: not taken, not held by the person) and, read from Chrome as it is now, not the front tab of a window the
   * person is working in, and still in Sylo's tab group of the window Sylo put it in. Any other tab is the person's: it is let go of, not closed, and the log says so.
   * Answers whether the tab was closed. There is no way to close a window: it closes when the last tab in it goes, and a tab the person used keeps it.
   */
  async #closeOwned(
    tabId: number,
    why: string,
    expect?: { readonly windowId: number; readonly groupId: number | undefined; readonly watched?: boolean },
  ): Promise<boolean> {
    if (!this.#hands.mayClose(tabId)) {
      this.#keep(tabId, why, this.#hands.held(tabId) ? "held" : "taken");
      return false;
    }
    const asked = chrome.tabs.get(tabId).catch(() => undefined);
    const read = await this.#untouchedSinceRead(tabId);
    if (read === "touched") {
      return false;
    }
    const tab = await asked;
    if (tab !== undefined) {
      const window = await chrome.windows.get(tab.windowId).catch(() => undefined);
      // (in front of a focused window is the person's use of it, unless Sylo put it there itself for a view and the person has done nothing in the window since, or its
      // page tells of the person's input and told of none: a look at a task's window is no use of it, and the window closes with its task)
      // (a read that failed, or a document the watch came late to, tells nothing: the tab is closed only by the rule for one nothing watches)
      const watched = read === "untouched" && !this.#tabs.get(tabId)?.lateDoc && (this.#hands.watching(tabId) || expect?.watched === true);
      if (tab.active === true && window?.focused === true && !watched && !this.#hands.fronted(tabId, tab.windowId)) {
        this.#keep(tabId, why, "in_use");
        return false;
      }
      if (!this.#sitsInGroup(tab, expect)) {
        this.#keep(tabId, why, "left_group");
        return false;
      }
    }
    // (the person may have taken it while Chrome was asked: the answer above is stale, and the take has let go of the tab)
    if (!this.#hands.mayClose(tabId)) {
      return false;
    }
    if (tab?.active === true) {
      // (Chrome brings the window's next tab to the front when its front tab closes: that activation is Sylo's own, not the person taking the tab)
      this.#hands.selfFocus(tab.windowId);
    }
    await chrome.tabs.remove(tabId).catch(() => undefined);
    return true;
  }

  // What the person typed or pressed in the tab since the last read makes it theirs before a close is decided: a tab they acted in is never closed. Only the window they
  // are in can have had a key or a press since (leaving it read it), and a read still under way is waited for. A read that fails answers "unknown".
  async #untouchedSinceRead(tabId: number): Promise<HandRead> {
    const owned = this.#tabs.get(tabId);
    const reading =
      owned !== undefined && this.#hands.watching(tabId) && this.#hands.focusedWindow() === owned.windowId
        ? this.#readHands(tabId)
        : this.#handReads.get(tabId);
    const read = reading === undefined ? "untouched" : await reading;
    return this.#hands.mayClose(tabId) ? read : "touched";
  }

  /** Whether the tab is in the tab group of the window Sylo put it in: `expect` when a worker that starts again reads its own book, else what this worker knows. */
  #sitsInGroup(tab: chrome.tabs.Tab, expect?: { readonly windowId: number; readonly groupId: number | undefined }): boolean {
    if (expect !== undefined) {
      return tab.windowId === expect.windowId && (expect.groupId === undefined || tab.groupId === expect.groupId);
    }
    if (!this.#windows.has(tab.windowId)) {
      return false;
    }
    const group = this.#windows.get(tab.windowId);
    return group === undefined || tab.groupId === group;
  }

  // A tab the person worked in is let go of, not closed.
  #keepWorkedIn(tabId: number): false {
    this.#keep(tabId, "end", "worked_in");
    return false;
  }

  // A tab that is not Sylo's to close is let go of: the debugger comes off it and it is forgotten, as for a tab dragged out of Sylo's group.
  #keep(tabId: number, why: string, because: string): void {
    this.#log("box.chrome", { guard: "kept_person_tab", why, because });
    if (this.#tabs.has(tabId)) {
      this.#release(tabId);
    } else {
      void this.#detach(tabId);
      this.#hands.released(tabId);
    }
  }

  // The person took the tab (the front tab of the window they work in, or its window came to the front). A tab they hold for the task stays held, and its page keeps
  // Sylo's size (a window smaller than the page shows its top-left corner). Any other is theirs: Sylo lets go of it.
  #took(tabId: number, by: "input" | "navigation" | "focus"): void {
    if (!this.#tabs.has(tabId)) {
      return;
    }
    if (this.#hands.held(tabId)) {
      this.#local.add(tabId);
      return;
    }
    this.#log("box.chrome", { guard: "person_took_tab", by });
    this.#release(tabId);
  }

  /**
   * The person holds the tab for the task (Take control: a view hands them the browser) or hands it back. A held tab is never closed. Its page size is not touched
   * either way: the size Sylo wrote at attach stays on it.
   */
  hold(tabId: number, on: boolean): void {
    if (on) {
      this.#hands.hold(tabId);
      this.#lastUsed.set(tabId, Date.now());
      return;
    }
    this.#hands.unhold(tabId);
    this.#restartIdle(tabId);
    this.#handBack(tabId);
  }

  /**
   * A tab that waited on the person was not in use by the task meanwhile, so its idle clock starts again when the wait ends: it is never closed in the first sweep
   * after a hold, before the task's next command.
   */
  #restartIdle(tabId: number): void {
    if (this.#lastUsed.has(tabId)) {
      this.#lastUsed.set(tabId, Date.now());
    }
  }

  /**
   * Says which window of the driver a DevTools session's tab is in (the driver's `windowOfSession`), or takes it away with the driver. Asked each time a tab's holding is
   * read and never kept, so a tab a window opens after the ask began is held too.
   */
  windowOf(of: ((sessionId: string) => string | undefined) | undefined): void {
    this.#windowOf = of;
  }

  /**
   * The windows whose task asks for the person now, as the edge says (`Desired.asking`), replacing the last: the tabs of those windows are held for the task, so the one the
   * person takes in Chrome is kept, and none is closed. A window that no longer asks hands its tabs back (`#handBack`). `windows` is the windows the same state lists
   * as live tasks' (`Desired.windows`): the debugger is never parked on their tabs.
   */
  askWindows(names: readonly string[] | undefined, windows?: readonly string[]): void {
    // (no word on the asks keeps the set, less the windows the same state no longer lists: a task that ended while the edge could not say is no longer asking)
    const before = this.#askedWindows;
    this.#askedWindows = new Set((names ?? [...this.#askedWindows]).filter((name) => names !== undefined || windows === undefined || windows.includes(name)));
    // (a tab whose window no longer asks starts its idle clock again, whether or not the person ever took it)
    for (const tabId of [...this.#lastUsed.keys()]) {
      const window = this.#windowOf?.(`${TAB_SESSION}${tabId}`);
      if (window !== undefined && before.has(window) && !this.#askedWindows.has(window)) {
        this.#restartIdle(tabId);
      }
    }
    for (const tabId of [...this.#local]) {
      this.#handBack(tabId);
    }
    if (windows !== undefined) {
      const wasLive = this.#liveWindows;
      this.#liveWindows = new Set(windows);
      // (a tab whose window no live task holds any more is idle like any other: its park timer starts now)
      for (const tabId of this.#live) {
        const window = this.#windowOf?.(`${TAB_SESSION}${tabId}`);
        if (window !== undefined && wasLive.has(window) && !this.#liveWindows.has(window)) {
          this.#arm(tabId);
        }
      }
    }
  }

  // The person hands a tab back to its task, unless something still holds it for them (Take control in a view, or its task still asks).
  #handBack(tabId: number): void {
    if (this.#local.has(tabId) && !this.#hands.held(tabId)) {
      this.#local.delete(tabId);
    }
  }

  /** Sylo brings the tab to the front of the display itself (a view handing the person the browser): the activation and focus Chrome reports for it are Sylo's own. */
  selfFront(tabId: number, windowId: number): void {
    this.#hands.selfFront(tabId, windowId);
  }

  /**
   * A picture of the tab came at a size other than the page's: it was taken while the tab had no size override (Chrome drops it with the debugger, and a tab let go
   * of has none). The debugger is put back if the tab was let go of for idling, and the attach writes the size; a picture never writes it (`#writeSize`).
   */
  async offSize(tabId: number): Promise<void> {
    if (!this.#tabs.has(tabId)) {
      return;
    }
    try {
      await this.#ensureLive(tabId);
    } catch {
      // (the next picture looks again)
    }
  }

  /** Adds to a count of the size diagnostic (views: pictures shown and dropped by reason; the last picture's labelled and pixel size as `last_css_w` and so on). */
  count(key: string, by = 1): void {
    this.#trace[key] = (this.#trace[key] ?? 0) + by;
    this.#flushTrace();
  }

  /** Sets a last-seen value of the size diagnostic (a size, not a count). */
  note(key: string, value: number): void {
    this.#trace[key] = value;
  }

  #flushTrace(): void {
    const now = Date.now();
    if (now - this.#traceAt < TRACE_EVERY_MS) {
      return;
    }
    this.#traceAt = now;
    this.#log("box.chrome", { trace: "size", ...this.#trace });
  }

  /** The link is made again: the closed bar no longer stands. */
  resume(): void {
    this.#barClosed = false;
  }

  close(): void {
    this.#open = false;
    clearInterval(this.#idle);
    clearInterval(this.#handTimer);
    for (const tabId of [...this.#live]) {
      this.#unlive(tabId);
      void this.#detach(tabId);
    }
    for (const tabId of [...this.#attached]) {
      this.#forgetAttach(tabId);
    }
  }

  async send<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}, options: PersonSendOptions = {}): Promise<T> {
    const timeoutMs = options.timeoutMs ?? this.#settingsNow().debugger.commandTimeoutMs;
    if (options.sessionId === undefined) {
      return (await withTimeout(method, this.#browserCommand(method, params), timeoutMs)) as T;
    }
    const sessionId = options.sessionId;
    const tabId = this.tabOfSession(sessionId);
    if (tabId === undefined || !this.#tabs.has(tabId)) {
      throw new Error(`${method}: not Sylo's tab`);
    }
    if (SIZE_METHODS.has(method)) {
      // (the tab's one size is `#emulate`'s: nothing the driver says about it reaches Chrome, and it is not noted to be set again)
      return {} as T;
    }
    if (method === CHOOSER) {
      return (await this.#chooserTurn(sessionId, params.enabled === true, () => this.#tabCommand(tabId, sessionId, method, params, options, timeoutMs))) as T;
    }
    return await this.#tabCommand<T>(tabId, sessionId, method, params, options, timeoutMs);
  }

  // A command to one of Sylo's tabs, the debugger put back on it first when it was let go of while idle.
  async #tabCommand<T>(
    tabId: number,
    sessionId: string,
    method: string,
    params: Record<string, unknown>,
    options: PersonSendOptions,
    timeoutMs: number,
  ): Promise<T> {
    const child = sessionId.startsWith(TAB_SESSION) ? undefined : sessionId;
    // The guard's own checks run outside the command's time limit.
    this.#lastUsed.set(tabId, Date.now());
    this.#inFlight.set(tabId, (this.#inFlight.get(tabId) ?? 0) + 1);
    // (a tab a page opens while a command of this kind acts on it, or just after, is the page's answer to it and Sylo's: `Ownership.adopts`)
    const acting = isActing(method);
    if (acting) {
      this.#hands.commandBegan(tabId);
    }
    try {
      // The debugger is put back on a tab the driver has a session on if it was let go of while idle; it stays on a while after this command.
      await this.#ensureLive(tabId);
      return await this.#gatedCommand<T>(tabId, child, method, asLink(method, params), options.person === true, timeoutMs, options.commit);
    } finally {
      if (acting) {
        this.#actingEnded(tabId);
      }
      const left = (this.#inFlight.get(tabId) ?? 1) - 1;
      if (left > 0) {
        this.#inFlight.set(tabId, left);
      } else {
        this.#inFlight.delete(tabId);
      }
      this.#arm(tabId);
    }
  }

  /**
   * A command to one of Sylo's tabs, past the picture gate (input-gate.ts) and the guard: a press never reaches Chrome while it takes a picture of the tab,
   * The wait comes first, so the guard looks at the command as things are when it is sent.
   */
  async #gatedCommand<T>(
    tabId: number,
    child: string | undefined,
    method: string,
    params: Record<string, unknown>,
    person: boolean,
    timeoutMs: number,
    commit: number | undefined,
  ): Promise<T> {
    const kind = kindOf(method, params);
    const aimed = this.#aimedAt(tabId, kind, person, commit);
    const gated = await this.#pictureGate.before(tabId, method, params, { person, timeoutMs });
    // The guard's own looks have no time limit of their own (a frame whose page hangs never answers one): the gate is held for them `timeoutMs` at most,
    // and a command whose looks took longer is not sent, so it never lands while a picture that went ahead is being taken.
    let expired = false;
    const ceiling = setTimeout(() => {
      expired = true;
      gated(false);
    }, timeoutMs);
    let answered: Promise<unknown> | undefined;
    try {
      const commanded = await this.#guard.command(tabId, child, method, params, person);
      // (only what the guard let through is set again on a wake)
      this.#noting(tabId, child, method, params);
      if ("result" in commanded) {
        return commanded.result as T;
      }
      const target: chrome.debugger.Debuggee = child === undefined ? { tabId } : { tabId, sessionId: child };
      clearTimeout(ceiling);
      if (expired) {
        throw new Error(`${method}: no answer`);
      }
      // The fence: the last look, with nothing awaited between it and the send.
      if (this.#fence(tabId, aimed, kind, method, person) === "drop") {
        return {} as T;
      }
      this.#answered(tabId, method, commanded.params);
      const asked = chrome.debugger.sendCommand(target, method, commanded.params);
      this.#pressed(tabId, kind, asked);
      // (a picture of a page that gave way to a new one is over: it never comes, and holds nothing back)
      const picture = method === "Page.captureScreenshot" ? this.#untilCommit(tabId, asked) : undefined;
      const sent = picture?.sent ?? asked;
      // The gate is let go when Chrome answers, not when the wait for it runs out: a picture still being taken holds presses back until it is done.
      answered = settledWithin(picture?.held ?? asked, gated, 2 * timeoutMs);
      const result = await withTimeout(method, sent, timeoutMs);
      return (await this.#guard.reply(tabId, child, method, result, commanded.params)) as T;
    } finally {
      clearTimeout(ceiling);
      if (answered === undefined) {
        gated(false);
      }
    }
  }

  /**
   * The count of commits of the page a pointer event or the person's input is aimed at: for the person, that of the picture they tapped; for Sylo's pointer events,
   * that of the tab as it was when the call asked. None for anything else (a picture, a script, a setting).
   */
  #aimedAt(tabId: number, kind: ReturnType<typeof kindOf>, person: boolean, commit: number | undefined): number | undefined {
    if (person) {
      return commit;
    }
    return kind === "point" || kind === "down" || kind === "up" ? this.commitsOf(tabId) : undefined;
  }

  /**
   * Whatever the input waited for (the gate, the guard, a picture that a commit ended), it goes only to the page it was aimed at. The release of a button goes to
   * the page the button was pressed on, and to no other: when that page has given way, or no press of the person's is recorded down, there is nothing left for it
   * to let up, and it is dropped.
   */
  #fence(tabId: number, aimed: number | undefined, kind: ReturnType<typeof kindOf>, method: string, person: boolean): "send" | "drop" {
    const pressed = kind === "up" ? this.#down.get(tabId) : undefined;
    if (pressed !== undefined) {
      if (pressed === this.commitsOf(tabId)) {
        return "send";
      }
      this.#down.delete(tabId);
      return "drop";
    }
    if (kind === "up" && person) {
      // The person's release is sent only for a press that is recorded down on this page. With none recorded (the press never went, was refused, or the page
      // gave way and the mark went with it) there is nothing to let up, and a lone release would reach the page as a pointerup it never saw a pointerdown for.
      if (aimed !== undefined && aimed !== this.commitsOf(tabId)) {
        throw new StaleInput(method);
      }
      return "drop";
    }
    if (aimed === undefined || aimed === this.commitsOf(tabId)) {
      return "send";
    }
    throw person ? new StaleInput(method) : new Error(`${method}: the page changed while it waited, look again before acting`);
  }

  // The commands a box's driver sends to the browser itself, which `chrome.debugger` doesn't take from an extension.
  async #browserCommand(method: string, params: Record<string, unknown>): Promise<unknown> {
    switch (method) {
      case "Target.setDiscoverTargets":
        this.#discover = params.discover === true;
        return {};
      case "Target.getTargets":
        return { targetInfos: await Promise.all([...this.#tabs.values()].map((owned) => this.#info(owned))) };
      case "Browser.getVersion":
        return { product: navigator.userAgent.match(/Chrome\/[\d.]+/)?.[0] ?? "Chrome/unknown" };
      case "Browser.getWindowForTarget": {
        const owned = this.#byTarget(String(params.targetId));
        if (owned === undefined) {
          throw new Error("not Sylo's tab");
        }
        const tab = await chrome.tabs.get(owned.tabId);
        owned.windowId = tab.windowId;
        return { windowId: tab.windowId, bounds: {} };
      }
      case "Browser.setWindowBounds":
      case "Browser.getWindowBounds":
        return {};
      case "Target.createTarget":
        if (this.#barClosed) {
          throw new Error("the debugger bar was closed");
        }
        return { targetId: await this.#createTab(params.newWindow === true) };
      case "Target.attachToTarget": {
        const owned = this.#byTarget(String(params.targetId));
        if (owned === undefined) {
          throw new Error("not Sylo's tab");
        }
        await this.#attach(owned.tabId);
        return { sessionId: `${TAB_SESSION}${owned.tabId}` };
      }
      case "Target.activateTarget": {
        const owned = this.#byTarget(String(params.targetId));
        if (owned !== undefined) {
          // (Sylo's own act, told first: the activation Chrome reports for it is not the person taking the tab)
          this.#hands.selfActivate(owned.tabId);
          await chrome.tabs.update(owned.tabId, { active: true });
        }
        return {};
      }
      case "Target.closeTarget": {
        const owned = this.#byTarget(String(params.targetId));
        // A tab the person took or holds is not closed: the driver is told it was not, as for a tab that is not Sylo's.
        return { success: owned !== undefined && (await this.#closeOwned(owned.tabId, "close_target")) };
      }
      default:
        // Downloads, browser contexts and the rest are the box's: an extension does them its own way, or not at all.
        throw new Error(`${method}: not in an extension`);
    }
  }

  // A tab in Sylo's own window, which is made, unfocused, for the first: the person's own windows never get one.
  async #createTab(newWindow: boolean): Promise<string> {
    const now = Date.now();
    const refusal = openRefusal(this.#tabs.size, this.#opens, now, this.#settingsNow().tabs);
    if (refusal !== undefined) {
      this.#log("box.chrome", { guard: refusal });
      throw new Error(`Target.createTarget: ${refusal}`);
    }
    this.#opens = [...this.#opens.filter((at) => now - at < 60_000), now];
    this.#making += 1;
    try {
      let tab: chrome.tabs.Tab | undefined;
      // The window Sylo works in is the first it knows that it made itself and the person has not used (`Ownership.isHome`): a window that only holds a tab Sylo adopted is
      // never home, and once the person works in Sylo's window the next task tab is made in a window of its own. One Chrome closed without the word reaching here (a window
      // made as the work ended, closed before it was noted) is no home: it is forgotten and the tab is made in a window of its own, so one stale name never fails every
      // call after it.
      let alone = newWindow;
      for (;;) {
        const home = [...this.#windows.keys()].find((window) => this.#hands.isHome(window));
        if (home === undefined || alone) {
          const made = await this.#makeWindow();
          tab = made.tabs?.[0];
          if (made.id !== undefined) {
            this.#windows.set(made.id, undefined);
            this.#hands.madeWindow(made.id);
          }
          break;
        }
        try {
          // Not the front tab of the window: a new tab does not take the front from another task's tab in it. Every tab of Sylo's is drawn and takes input
          // by the emulation `#emulate` sets, not by being in front, so none needs to be.
          tab = await chrome.tabs.create({ windowId: home, url: "about:blank", active: false });
          break;
        } catch (error) {
          if (await this.#windowExists(home)) {
            throw error;
          }
          // (the next window it knows may be another task's, whose end closes it with this tab: a window of its own)
          this.#windows.delete(home);
          alone = true;
        }
      }
      if (tab?.id === undefined) {
        throw new Error("Target.createTarget: no tab");
      }
      const owned = this.#own(tab);
      await this.#group(tab);
      owned.targetId ??= (await targetOf(tab.id)).id;
      return owned.targetId;
    } finally {
      this.#making -= 1;
    }
  }

  async #windowExists(window: number): Promise<boolean> {
    return (await chrome.windows.get(window).catch(() => undefined)) !== undefined;
  }

  async #group(tab: chrome.tabs.Tab): Promise<void> {
    if (tab.id === undefined) {
      return;
    }
    const known = this.#windows.get(tab.windowId);
    const groupId = await chrome.tabs.group({
      tabIds: [tab.id],
      ...(known === undefined ? { createProperties: { windowId: tab.windowId } } : { groupId: known }),
    });
    if (known === undefined) {
      this.#windows.set(tab.windowId, groupId);
      await chrome.tabGroups.update(groupId, { title: this.#settingsNow().group.title, color: this.#settingsNow().group.color }).catch(() => undefined);
    }
    // (the book of Sylo's tabs holds the group each sits in, for a worker that starts again)
    void this.#remember();
  }

  #own(tab: chrome.tabs.Tab): Owned {
    const id = tab.id as number;
    const known = this.#tabs.get(id);
    if (known !== undefined) {
      return known;
    }
    const owned: Owned = { tabId: id, targetId: undefined, windowId: tab.windowId, told: "" };
    this.#tabs.set(id, owned);
    this.#hands.owned({ id, windowId: tab.windowId, active: tab.active });
    // A tab nobody is looking at is not one for Chrome's memory saver to discard while Sylo still holds it.
    void (async () => chrome.tabs.update(id, { autoDiscardable: false }))().catch(() => undefined);
    this.#lastUsed.set(id, Date.now());
    void this.#remember();
    void this.#rules();
    return owned;
  }

  async #attach(tabId: number): Promise<void> {
    if (this.#attached.has(tabId)) {
      return;
    }
    if (this.#barClosed) {
      throw new Error("the debugger bar was closed");
    }
    this.#attached.add(tabId);
    try {
      await this.#goLive(tabId);
    } catch (error) {
      this.#attached.delete(tabId);
      throw error;
    }
  }

  // Puts the debugger on and the gate with it. Each await may outlast a wake that gave up (its step timed out, and the debugger was let go of again): what
  // comes after it then changes nothing, so a tab let go of is never marked gated, nor taken out of the rules, by a wake that is over.
  async #goLive(tabId: number, caller: "attach" | "wake" = "attach"): Promise<number> {
    this.count("attaches");
    const generation = this.#nextGeneration(tabId);
    this.#sized.delete(tabId);
    await chrome.debugger.attach({ tabId }, PROTOCOL);
    if (this.#live.size === 0 && Date.now() - this.#unattachedSince > NEW_BAR_AFTER_MS) {
      this.#barSince = Date.now();
    }
    if (!this.#current(tabId, generation)) {
      // A late attach of a wake that gave up: the debugger comes off again, and the tab stays with the rules.
      await this.#detach(tabId);
      throw new Error("attach: given up");
    }
    this.#live.add(tabId);
    await this.#guard.attached(tabId);
    if (!this.#current(tabId, generation) || !this.#live.has(tabId)) {
      throw new Error("attach: given up");
    }
    await this.#emulate(tabId, caller);
    if (!this.#current(tabId, generation) || !this.#live.has(tabId)) {
      throw new Error("attach: given up");
    }
    this.#gated.add(tabId);
    void this.#rules();
    this.#arm(tabId);
    void this.#watchHands(tabId, generation);
    return generation;
  }

  // Puts the hand watch on the tab's documents, this one and every one after while the debugger stays (Chrome drops both with it). Until it is on, and if it fails,
  // the tab is taken by a focus or an activation as before (`Ownership.focusChanged`): a page that can't tell of the person's keys is never assumed untouched.
  async #watchHands(tabId: number, generation: number): Promise<void> {
    const limit = this.#settingsNow().debugger.commandTimeoutMs;
    const send = (method: string, params: Record<string, unknown>): Promise<unknown> =>
      withTimeout(method, chrome.debugger.sendCommand({ tabId }, method, params), limit);
    try {
      // (a script for new documents runs only with the page domain on; the guard has it on already, and a second enable is nothing)
      await send("Page.enable", {});
      await send(ADD_SCRIPT, { source: HAND_SCRIPT, worldName: HAND_WORLD, runImmediately: true });
    } catch {
      this.#log("box.chrome", { hands: "unwatched" });
      return;
    }
    const owned = this.#tabs.get(tabId);
    if (owned === undefined || !this.#current(tabId, generation) || !this.#live.has(tabId)) {
      return;
    }
    // (taken as late until the history says the document is the blank one a tab opens with; a commit meanwhile is a document the watch was on from its start)
    owned.lateDoc = true;
    owned.entries = new Set();
    const commits = this.commitsOf(tabId);
    this.#hands.watching(tabId, true);
    void this.#remember();
    const history = (await send("Page.getNavigationHistory", {}).catch(() => undefined)) as NavigationHistory | undefined;
    for (const id of entryIds(history)) {
      owned.entries.add(id);
    }
    if (this.commitsOf(tabId) === commits) {
      const url = history?.entries?.[history.currentIndex ?? 0]?.url ?? "";
      owned.lateDoc = history === undefined || !(url === "" || url === "about:blank");
    }
  }

  // A command of Sylo's that acted on the tab ended. A window the person isn't in is read only now and then: its notes are read once its spans pile up, so the
  // spans the read settles can go (`Ownership.read`).
  #actingEnded(tabId: number): void {
    this.#hands.commandEnded(tabId);
    if (this.#hands.crowded(tabId) && this.#hands.watching(tabId)) {
      void this.#readHands(tabId);
    }
  }

  // A key or a press of the person's landed in the page at `at`, or Chrome's address bar took the tab somewhere: unless Sylo was acting on it then, the person took it.
  #handInput(tabId: number, by: "input" | "navigation", at = Date.now()): void {
    const owned = this.#tabs.get(tabId);
    if (owned !== undefined && this.#hands.input(tabId, owned.windowId, at)) {
      this.#took(tabId, by);
    }
  }

  // Reads the hand watch's notes since the last read, from every frame of the tab's page, and takes the tab for the person on any that is not Sylo's own. One read at a
  // time per tab. Answers what it found; a frame that can't be read makes it "unknown".
  #readHands(tabId: number): Promise<HandRead> {
    const running = this.#handReads.get(tabId);
    if (running !== undefined) {
      return running;
    }
    const read = (async (): Promise<HandRead> => {
      const owned = this.#tabs.get(tabId);
      if (owned === undefined || !this.#hands.watching(tabId)) {
        return "unknown";
      }
      const found = await this.#readNotes(tabId, owned.targetId);
      if (found === undefined) {
        return "unknown";
      }
      for (const at of found.notes) {
        if (this.#tabs.has(tabId)) {
          this.#handInput(tabId, "input", at);
        }
      }
      this.#hands.read(tabId, found.sentAt);
      return this.#hands.mayClose(tabId) ? "untouched" : "touched";
    })()
      .catch((): HandRead => "unknown")
      .finally(() => this.#handReads.delete(tabId));
    this.#handReads.set(tabId, read);
    return read;
  }

  // The notes of every frame of the tab's page that runs in its process (Page.getFrameTree), each read and emptied in the watch's own world. Undefined when a frame
  // can't be read, or the top document has no watch (a fresh world, as a worker that starts again may get). `sentAt` is when the first read was sent: every note left
  // after the read is at that time or later. A frame below the top one with no watch (one the script never reached) has nothing to tell.
  async #readNotes(tabId: number, targetId: string | undefined): Promise<{ readonly notes: number[]; readonly sentAt: number } | undefined> {
    const limit = this.#settingsNow().debugger.commandTimeoutMs;
    const send = (method: string, params: Record<string, unknown>): Promise<unknown> =>
      withTimeout(method, chrome.debugger.sendCommand({ tabId }, method, params), limit);
    try {
      // (a page target's main frame has the target's id)
      const top = targetId ?? (await targetOf(tabId)).id;
      const tree = (await send("Page.getFrameTree", {})) as { frameTree?: FrameTree } | undefined;
      const frames = tree?.frameTree === undefined ? [top] : frameIds(tree.frameTree);
      const sentAt = Date.now();
      const notes: number[] = [];
      for (const frameId of frames) {
        const world = (await send("Page.createIsolatedWorld", { frameId, worldName: HAND_WORLD })) as { executionContextId?: number } | undefined;
        if (world?.executionContextId === undefined) {
          return undefined;
        }
        const answer = (await send("Runtime.evaluate", { contextId: world.executionContextId, expression: HAND_READ, returnByValue: true })) as
          | { result?: { value?: unknown }; exceptionDetails?: unknown }
          | undefined;
        const value = answer?.result?.value;
        if (answer?.exceptionDetails !== undefined || (!Array.isArray(value) && (frameId === top || value !== null))) {
          return undefined;
        }
        notes.push(...(Array.isArray(value) ? value.filter((at): at is number => typeof at === "number") : []));
      }
      return { notes, sentAt };
    } catch {
      return undefined;
    }
  }

  // The watched tabs of the window the person is in, read now: the only window whose page their keys reach, or that a press lands in without first focusing it.
  #readFocused(windowId = this.#hands.focusedWindow()): void {
    if (windowId === undefined) {
      return;
    }
    for (const owned of this.#tabs.values()) {
      if (owned.windowId === windowId && this.#hands.watching(owned.tabId)) {
        void this.#readHands(owned.tabId);
      }
    }
  }

  // A main-frame commit Sylo didn't make: one from the address bar, a bookmark or a keyword search is the person's (a page's own redirect or script is not). A tab's
  // first document is the one it was opened with, never theirs.
  async #navigated(tabId: number, at: number): Promise<void> {
    if (!this.#hands.watching(tabId)) {
      return;
    }
    const limit = this.#settingsNow().debugger.commandTimeoutMs;
    const history = (await (async () =>
      withTimeout("Page.getNavigationHistory", chrome.debugger.sendCommand({ tabId }, "Page.getNavigationHistory", {}), limit))().catch(() => undefined)) as
      | NavigationHistory
      | undefined;
    const owned = this.#tabs.get(tabId);
    const index = history?.currentIndex ?? 0;
    const entry = history?.entries?.[index];
    // (only a new entry is a new address: it is the last in the history and was never seen; a page's history.back() to an older entry is neither)
    const fresh = index === (history?.entries?.length ?? 0) - 1 && (entry?.id === undefined || !(owned?.entries?.has(entry.id) ?? false));
    for (const id of entryIds(history)) {
      owned?.entries?.add(id);
    }
    if (index > 0 && fresh && PERSON_TRANSITIONS.has(entry?.transitionType ?? "")) {
      this.#handInput(tabId, "navigation", at);
    }
  }

  /**
   * What makes a tab of Sylo's behave as a screen of its own, whatever window it is in and whether or not it is the tab in front; set each time the debugger
   * comes on, as Chrome drops it with the debugger.
   *
   * Size: `Emulation.setDeviceMetricsOverride` gives the tab a viewport of its own, `PAGE_METRICS` (1280x800 at a scale of 1, no `scale`), whatever its window is. It is
   * the only size a tab of Sylo's has, written whole at attach and identically at every re-attach, and nothing else writes or clears it while the tab is Sylo's: no view,
   * phone shape, take or hand back, refit or window resize (the driver's own size commands for a tab are answered and sent nowhere, `send`). Background:
   * `Emulation.setFocusEmulationEnabled` makes a page that is not the front tab (or whose window is behind another or unfocused) believe it is visible and focused, so it
   * keeps drawing and its timers run; without it the page is hidden, a picture of it never arrives, and several tasks working in one window would each have to bring
   * their tab to the front first. Neither activates a tab or focuses a window. What the box's driver has set itself is its own and is put back by the wake that follows,
   * so it is not set here.
   */
  async #emulate(tabId: number, caller: string): Promise<void> {
    // Chrome may never answer a write (a page that holds a dialog open, a picture that was never done): the tab's size is written when it can be, and nothing
    // that waits for the write (the gate, the debugger bar, the wake) waits past the time any command is given.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, this.#settingsNow().debugger.commandTimeoutMs);
    });
    try {
      await Promise.race([this.#writeSize(tabId, caller), late]);
    } finally {
      clearTimeout(timer);
    }
  }

  // The size is written once for each time the debugger comes on the tab (Chrome keeps it until the debugger goes), whatever pictures say.
  async #writeSize(tabId: number, caller: string): Promise<void> {
    if (this.#sized.has(tabId)) {
      return;
    }
    this.#sized.add(tabId);
    this.count(`override_writes_${caller}`);
    const kept = this.#settings.get(tabId);
    if (kept?.has("Emulation.setFocusEmulationEnabled") !== true) {
      await chrome.debugger.sendCommand({ tabId }, "Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => undefined);
    }
    await chrome.debugger.sendCommand({ tabId }, "Emulation.setDeviceMetricsOverride", { ...PAGE_METRICS }).catch(() => undefined);
  }

  /** The person's displays, as Chrome describes them; none when it will not say. */
  async #displays(): Promise<readonly DisplayInfo[]> {
    try {
      return (await chrome.system.display.getInfo()) as readonly DisplayInfo[];
    } catch {
      return [];
    }
  }

  // Sylo's own window: unfocused, and small in the corner of the display the person's window covers least, so a full-size window never lands on their work.
  // Chrome's own choice of place and size if the bounds are refused.
  async #makeWindow(): Promise<chrome.windows.Window> {
    const focused = await (async () => chrome.windows.getLastFocused())().catch(() => undefined);
    const bounds = placeAside(await this.#displays(), focused);
    if (bounds !== undefined) {
      const made = await chrome.windows.create({ url: "about:blank", focused: false, type: "normal", ...bounds }).catch(() => undefined);
      if (made !== undefined) {
        return made;
      }
    }
    return chrome.windows.create({ url: "about:blank", focused: false, type: "normal" });
  }

  #nextGeneration(tabId: number): number {
    const next = (this.#generation.get(tabId) ?? 0) + 1;
    this.#generation.set(tabId, next);
    return next;
  }

  // Whether the debugger put on a tab as `generation` is the one on it still: not let go of since, and the tab still Sylo's.
  #current(tabId: number, generation: number): boolean {
    return this.#generation.get(tabId) === generation && this.#tabs.has(tabId);
  }

  /** The debugger is on the tab the driver has a session on: put back, with what the driver had set, if it was let go of while the tab was idle. */
  async #ensureLive(tabId: number): Promise<void> {
    if (!this.#attached.has(tabId)) {
      return;
    }
    if (this.#live.has(tabId)) {
      this.#arm(tabId);
      return;
    }
    let waking = this.#waking.get(tabId);
    if (waking === undefined) {
      if (this.#barClosed) {
        throw new Error("the debugger bar was closed");
      }
      waking = this.#wake(tabId).finally(() => this.#waking.delete(tabId));
      this.#waking.set(tabId, waking);
    }
    await waking;
  }

  // Every step is bounded: a page holding a dialog open (an alert on a timer while the debugger was away) answers nothing in it. A wake that does not finish
  // lets go of the debugger again and fails the command, so nothing waits on it for good; the next command tries again.
  async #wake(tabId: number): Promise<void> {
    const owned = this.#tabs.get(tabId);
    this.#log("box.chrome", { debugger: "back" });
    const step = <T>(what: string, work: Promise<T>): Promise<T> => withTimeout(what, work, this.#wakeStepMs ?? this.#settingsNow().debugger.wakeStepMs);
    try {
      const generation = await step("attach", this.#goLive(tabId, "wake"));
      const still = (): void => {
        if (!this.#current(tabId, generation)) {
          throw new Error("wake: given up");
        }
      };
      await step("layers", this.#guard.reapplyLayers(tabId));
      still();
      for (const setting of this.#settings.get(tabId)?.values() ?? []) {
        // Each goes through the guard as when the driver sent it, so what the guard answers for itself is not sent to Chrome.
        const commanded = await step(setting.method, this.#guard.command(tabId, undefined, setting.method, setting.params, true)).catch(() => undefined);
        still();
        if (commanded !== undefined && "params" in commanded) {
          await step(setting.method, chrome.debugger.sendCommand({ tabId }, setting.method, commanded.params)).catch(() => undefined);
          still();
        }
      }
    } catch (error) {
      this.#log("box.chrome", { debugger: "back_failed" });
      await this.#letGo(tabId);
      throw error;
    } finally {
      // The frames that joined as it came back were there while it was away, and were checked as such; any from now are new.
      this.#guard.woke(tabId);
    }
    // The driver heard nothing of the page while the debugger was away: it is told whether the page is loading now, if the page says so at once.
    const state = (await withTimeout(
      "readyState",
      chrome.debugger.sendCommand({ tabId }, "Runtime.evaluate", { expression: "document.readyState", returnByValue: true }),
      READY_STATE_MS,
    ).catch(() => undefined)) as { result?: { value?: unknown } } | undefined;
    if (owned?.targetId !== undefined && typeof state?.result?.value === "string") {
      this.#emit({
        method: state.result.value === "complete" ? "Page.frameStoppedLoading" : "Page.frameStartedLoading",
        params: { frameId: owned.targetId },
        sessionId: `${TAB_SESSION}${tabId}`,
      });
    }
  }

  // What the driver sets on a tab's own session (and the screencast a view runs) is kept, to be set again when the debugger comes back.
  #noting(tabId: number, child: string | undefined, method: string, params: Record<string, unknown>): void {
    if (method === "Page.startScreencast") {
      this.#casting.add(tabId);
    } else if (method === "Page.stopScreencast") {
      this.#casting.delete(tabId);
    }
    if (child !== undefined) {
      return;
    }
    const kept = this.#settings.get(tabId) ?? new Map();
    if (method.endsWith(".enable") && !method.startsWith("Fetch.")) {
      kept.set(method, { method, params });
    } else if (method.endsWith(".disable")) {
      kept.delete(`${method.slice(0, -".disable".length)}.enable`);
    } else if (SETTINGS.has(method)) {
      kept.set(method, { method, params });
    }
    this.#settings.set(tabId, kept);
  }

  // Whether the tab is in a window the edge lists as a live task's (`askWindows`): the debugger stays on it while the task runs, so its bar and its page size stay
  // steady; only tabs of windows no live task holds are parked.
  #inLiveWindow(tabId: number): boolean {
    const window = this.#windowOf?.(`${TAB_SESSION}${tabId}`);
    return window !== undefined && this.#liveWindows.has(window);
  }

  // The debugger stays on a tab for a few seconds after the last command and is let go of if nothing is running and no view watches the tab, unless a live task
  // holds the tab's window.
  #arm(tabId: number): void {
    clearTimeout(this.#parkTimers.get(tabId));
    this.#parkTimers.delete(tabId);
    if (!this.#live.has(tabId) || this.#inLiveWindow(tabId)) {
      return;
    }
    this.#parkTimers.set(
      tabId,
      setTimeout(() => void this.#park(tabId), this.#idleDetachMs ?? this.#settingsNow().debugger.idleDetachMs),
    );
  }

  async #park(tabId: number): Promise<void> {
    this.#parkTimers.delete(tabId);
    if (!this.#live.has(tabId) || this.#waking.has(tabId) || this.#inLiveWindow(tabId)) {
      return;
    }
    if (this.#busy(tabId)) {
      this.#arm(tabId);
      return;
    }
    // The network rules cover the tab before the gate goes, so there is no moment with neither.
    this.#gated.delete(tabId);
    const covered = await this.#rules();
    if (!covered || !this.#live.has(tabId) || this.#waking.has(tabId) || this.#parkTimers.has(tabId) || this.#busy(tabId)) {
      // Something acted in the tab meanwhile, or the rules could not be written: the gate is on it still, and the debugger stays (a failed write is tried
      // again at the next idle wait).
      if (this.#live.has(tabId)) {
        this.#gated.add(tabId);
        void this.#rules();
        if (!covered) {
          this.#arm(tabId);
        }
      }
      return;
    }
    this.count("parks");
    this.#log("box.chrome", { debugger: "parked" });
    await this.#letGo(tabId, (this.#loading.get(tabId)?.frames.size ?? 0) > 0);
  }

  // Whether anything holds the debugger on a tab: a call running, a view watching it, a command under way in it, or a document loading in it (for
  // `LOAD_HOLD_MS` at most).
  #busy(tabId: number): boolean {
    return this.#running > 0 || this.#casting.has(tabId) || (this.#inFlight.get(tabId) ?? 0) > 0 || this.#isLoading(tabId) || this.#isPaused(tabId);
  }

  #isLoading(tabId: number): boolean {
    const loading = this.#loading.get(tabId);
    // Each frame's load has its own start: one that has run past the hold (a stream, a hung ad server) does not turn it off for a load that starts later.
    return (
      loading !== undefined &&
      [...loading.frames.values()].some((started) => Date.now() - started < (this.#loadHoldMs ?? this.#settingsNow().debugger.loadHoldMs))
    );
  }

  // Which documents are loading in a tab, from the debugger's own events (its main frame's, and its frames' in their own sessions).
  #noteLoading(tabId: number, method: string, params: Record<string, unknown>): void {
    const frameId = typeof params.frameId === "string" ? params.frameId : undefined;
    if (method === "Page.frameStartedLoading" && frameId !== undefined) {
      const loading = this.#loading.get(tabId) ?? { frames: new Map(), requests: new Map() };
      // A frame that starts again while its load is under way keeps the start it had: a page that keeps starting loads is let go of at the cap.
      if (!loading.frames.has(frameId)) {
        loading.frames.set(frameId, Date.now());
      }
      this.#loading.set(tabId, loading);
      return;
    }
    const loading = this.#loading.get(tabId);
    if (loading !== undefined) {
      this.#noteLoaded(loading, method, params, frameId);
    }
  }

  #noteLoaded(
    loading: { readonly frames: Map<string, number>; readonly requests: Map<string, string> },
    method: string,
    params: Record<string, unknown>,
    frameId: string | undefined,
  ): void {
    if ((method === "Page.frameStoppedLoading" || method === "Page.frameDetached") && frameId !== undefined) {
      loading.frames.delete(frameId);
    } else if (method === "Network.requestWillBeSent" && params.type === "Document" && frameId !== undefined && typeof params.requestId === "string") {
      loading.requests.set(params.requestId, frameId);
    } else if ((method === "Network.loadingFailed" || method === "Network.loadingFinished") && typeof params.requestId === "string") {
      const failed = loading.requests.get(params.requestId);
      loading.requests.delete(params.requestId);
      if (failed !== undefined && method === "Network.loadingFailed") {
        loading.frames.delete(failed);
      }
    }
  }

  // The debugger comes off a tab Sylo keeps: the tab is covered by the network rules alone (written first), and the guard keeps what it saw of the page.
  async #letGo(tabId: number, loading = false): Promise<void> {
    // A wake still under way for the tab is over: nothing it does from here changes the tab.
    this.#nextGeneration(tabId);
    this.#loading.delete(tabId);
    clearTimeout(this.#parkTimers.get(tabId));
    this.#parkTimers.delete(tabId);
    if (this.#gated.delete(tabId)) {
      await this.#rules();
    }
    this.#unlive(tabId);
    this.#commits.set(tabId, this.commitsOf(tabId) + 1);
    // A frame's own session goes with the debugger: the driver is told, and the frames' sessions are made again when the debugger is back.
    for (const [session, tab] of [...this.#children]) {
      if (tab === tabId) {
        this.#children.delete(session);
        this.#emit({ method: "Target.detachedFromTarget", params: { sessionId: session }, sessionId: `${TAB_SESSION}${tabId}` });
      }
    }
    this.#guard.park(tabId, loading);
    await this.#detach(tabId);
  }

  /** A tab the debugger is no longer on; the time the last one went is what tells a new bar from the one still up. */
  #unlive(tabId: number): void {
    this.#hands.watching(tabId, false);
    if (this.#live.delete(tabId) && this.#live.size === 0) {
      this.#unattachedSince = Date.now();
    }
  }

  /**
   * A change of a session's file chooser interception, which a view holds while it watches and an upload while it presses, on Chrome's one switch for the
   * session. Holders are counted at once: only 0 to 1 sends on, and a holder that comes while that is out waits for it; a refused on drops every holder that
   * waited for it. Only 1 to 0 sends off.
   */
  async #chooserTurn(sessionId: string, on: boolean, send: () => Promise<unknown>): Promise<unknown> {
    const state = this.#choosers.get(sessionId) ?? { held: 0 };
    this.#choosers.set(sessionId, state);
    if (!on) {
      state.held = Math.max(0, state.held - 1);
      return state.held > 0 ? {} : await send();
    }
    state.held += 1;
    if (state.held > 1) {
      await state.turning;
      return {};
    }
    const turning = send();
    state.turning = turning.then(() => undefined);
    // (a refusal no other holder waited for is this caller's alone, which it throws below)
    state.turning.catch(() => undefined);
    try {
      return await turning;
    } catch (error) {
      state.held = 0;
      throw error;
    } finally {
      state.turning = undefined;
    }
  }

  /** The debugger is gone from a tab (or the driver's session on it): nothing of it is kept. */
  #forgetAttach(tabId: number): void {
    // (the page may commit while nothing watches: every picture and input aimed before the debugger left is aimed at an earlier page)
    this.#commits.set(tabId, this.commitsOf(tabId) + 1);
    this.#down.delete(tabId);
    this.#nextGeneration(tabId);
    this.#loading.delete(tabId);
    clearTimeout(this.#parkTimers.get(tabId));
    this.#parkTimers.delete(tabId);
    this.#attached.delete(tabId);
    this.#unlive(tabId);
    this.#pictureGate.forget(tabId);
    this.#gated.delete(tabId);
    this.#settings.delete(tabId);
    this.#casting.delete(tabId);
    for (const sessionId of [...this.#choosers.keys()].filter((each) => this.tabOfSession(each) === tabId)) {
      this.#choosers.delete(sessionId);
    }
  }

  #byTarget(targetId: string): Owned | undefined {
    return [...this.#tabs.values()].find((owned) => owned.targetId === targetId);
  }

  async #info(owned: Owned): Promise<Record<string, unknown>> {
    const found = await targetOf(owned.tabId);
    owned.targetId ??= found.id;
    return {
      targetId: owned.targetId,
      type: "page",
      url: found.url === "" ? "about:blank" : found.url,
      title: found.title,
      attached: this.#attached.has(owned.tabId),
    };
  }

  // Tells the driver that a tab's address or title changed, once. They come from the debugger's own list of targets, as the tab's own are not
  // given to an extension that does not ask for the browsing history.
  async #refresh(tabId: number): Promise<void> {
    const owned = this.#tabs.get(tabId);
    if (owned === undefined || owned.targetId === undefined || !this.#discover) {
      return;
    }
    const found = await targetOf(tabId).catch(() => undefined);
    if (found === undefined || this.#tabs.get(tabId) !== owned || owned.told === `${found.url}\n${found.title}`) {
      return;
    }
    owned.told = `${found.url}\n${found.title}`;
    this.#emit({
      method: "Target.targetInfoChanged",
      params: { targetInfo: { targetId: owned.targetId, type: "page", url: found.url, title: found.title, attached: this.#attached.has(tabId) } },
    });
  }

  // A tab one of Sylo's pages opened in answer to a command of Sylo's (one under way on the page, or ended a moment ago) is Sylo's, and is attached at once so the guard
  // is on its first request; any other tab is the person's and is never seen, attached, grouped or closed, however it came to be in a window of Sylo's: a link they
  // Cmd-click in a page of Sylo's, or a tab they open, is theirs. The tab Sylo makes itself is owned by the call that makes it.
  async #created(tab: chrome.tabs.Tab): Promise<void> {
    if (this.#barClosed || tab.id === undefined || tab.openerTabId === undefined || !this.#tabs.has(tab.openerTabId)) {
      return;
    }
    const facts = { id: tab.id, windowId: tab.windowId, active: tab.active };
    if (!this.#hands.adopts(tab.openerTabId, facts)) {
      return;
    }
    if (this.#tabs.size >= this.#settingsNow().tabs.max) {
      // A page that opens windows over and over cannot fill the person's Chrome: past the most, a new one is closed at once. It qualified to be Sylo's, so it is closed
      // as Sylo's tab is (`#closeOwned` still looks at it as Chrome has it).
      this.#log("box.chrome", { guard: "too_many_tabs" });
      this.#hands.owned(facts);
      await this.#closeOwned(tab.id, "too_many_tabs");
      this.#hands.released(tab.id);
      return;
    }
    const owned = this.#own(tab);
    // The network rules take the tab in first and the debugger next: neither waits for the tab's target to be named.
    void this.#rules();
    await this.#attach(tab.id).catch(() => undefined);
    await this.#group(tab).catch(() => undefined);
    const found = await targetOf(tab.id);
    owned.targetId ??= found.id;
    if (this.#discover) {
      const opener = this.#tabs.get(tab.openerTabId)?.targetId;
      owned.told = `${found.url}\n${found.title}`;
      this.#emit({
        method: "Target.targetCreated",
        params: {
          targetInfo: {
            targetId: owned.targetId,
            type: "page",
            url: found.url === "" ? "about:blank" : found.url,
            title: found.title,
            attached: false,
            ...(opener === undefined ? {} : { openerId: opener }),
          },
        },
      });
    }
  }

  // The tabs Sylo holds are written down for as long as the browser runs, so a service worker that was stopped and started again lets go of them.
  // Each is written with the window and the tab group it sits in, so a worker that starts again believes an id only if the tab is still there (`#recover`).
  async #remember(): Promise<void> {
    const books = [...this.#tabs.values()].map((owned) => ({
      tabId: owned.tabId,
      windowId: owned.windowId,
      groupId: this.#windows.get(owned.windowId),
      ...(this.#hands.watching(owned.tabId) ? { watched: true } : {}),
    }));
    await chrome.storage.session.set({ [OWNED_KEY]: books }).catch(() => undefined);
  }

  // A worker that starts again finds tabs the one before it left under the debugger, a navigation to a host nobody has said yes to perhaps paused at a gate
  // that is gone. Letting go of the debugger would let that request out, so the tabs are closed, and the network rules from before are cleared. A stored id is
  // believed only for a tab that sits in the window and tab group it was stored with (as the own-browser lane's `#restoreBooks` does), and it is closed as any other
  // tab of Sylo's is (`#closeOwned`): one the person is using now is let go of, not closed.
  async #recover(): Promise<void> {
    const stored = (await chrome.storage.session.get([OWNED_KEY]).catch(() => ({}) as Record<string, unknown>))[OWNED_KEY];
    await this.#rules();
    if (!Array.isArray(stored)) {
      return;
    }
    for (const book of stored) {
      const kept = readBook(book);
      if (kept === undefined || this.#tabs.has(kept.tabId)) {
        continue;
      }
      const tab = await chrome.tabs.get(kept.tabId).catch(() => undefined);
      if (tab === undefined || !this.#sitsInGroup(tab, kept)) {
        // gone, or moved by the person to a place of their own: not Sylo's to close
        await this.#detach(kept.tabId);
        continue;
      }
      this.#hands.owned({ id: kept.tabId, windowId: tab.windowId, active: tab.active });
      // (the book's word that the old worker watched it holds only if the page's notes, read now while the tab is still under the debugger, tell of no key or press: an
      // unread note may be the person's, typed after the old worker stopped, and a read that fails tells nothing; either keeps the rule for an unwatched tab)
      const notes = kept.watched ? await this.#readNotes(kept.tabId, undefined) : undefined;
      const watched = notes !== undefined && notes.notes.length === 0;
      // (a tab that is kept has been let go of already)
      if (await this.#closeOwned(kept.tabId, "recover", { ...kept, watched })) {
        await this.#detach(kept.tabId);
      }
      this.#hands.released(kept.tabId);
    }
    await this.#remember();
  }

  // Network rules cover the gap before the gate: a tab of Sylo's that the debugger is not yet on (a pop-up has just opened) loads a document only from a
  // public https address that is not the Sylo app's or its key page's, as the gate would allow. Once the gate is on, the gate decides.
  // Answers whether the write took.
  #rules(): Promise<boolean> {
    const written = this.#ruled
      .then(() => this.#writeRules())
      .then(
        () => true,
        () => {
          this.#log("box.chrome", { rules: "failed" });
          return false;
        },
      );
    this.#ruled = written.then(() => undefined);
    return written;
  }

  // The rules are written whole, with the old ones taken away: Chrome applies one call whole or not at all. A failure leaves what was, the safe way to fall short.
  async #writeRules(): Promise<void> {
    const tabIds = [...this.#tabs.keys()].filter((tabId) => !this.#gated.has(tabId));
    await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: ALL_RULE_IDS, addRules: networkRules(tabIds, this.#syloHosts) });
  }

  // Lets go of a tab: Sylo no longer drives, sees or counts it.
  #release(tabId: number): void {
    if (!this.#tabs.has(tabId)) {
      return;
    }
    // Every request still paused for the tab is failed before the detach, which would let it out: a navigation or a payment Sylo started never escapes through a take.
    const held = this.#takePaused(tabId);
    this.#guard.released(tabId);
    this.#removed(tabId);
    void this.#detach(tabId, held);
  }

  // The requests Chrome holds paused on the tab, taken out of the record: whoever takes them owes each a failure before the debugger comes off the tab.
  #takePaused(tabId: number): [string, string | undefined][] {
    const held = [...(this.#paused.get(tabId) ?? [])].map(([requestId, { session }]): [string, string | undefined] => [requestId, session]);
    this.#paused.delete(tabId);
    return held;
  }

  // Whether a request is held paused on the tab that the debugger must stay on for: one Chrome still holds for the driver or the payment hold, whose device may yet answer.
  // Only a young one counts (`PAUSED_HOLD_MS`, the payment hold's own limit): Chrome cancels a request silently when its page moves on, and that one is never settled.
  #isPaused(tabId: number): boolean {
    const now = Date.now();
    return [...(this.#paused.get(tabId)?.values() ?? [])].some(({ at }) => now - at < PAUSED_HOLD_MS);
  }

  // The one place the debugger is taken off a tab (a source guard holds this to one call). A request still paused on the tab would be let out by the detach, so each is
  // failed first, bounded by the command time limit: a payment hold or a navigation of Sylo's never continues because the debugger left, whatever the way it left by
  // (the link ending, the idle park, a failed wake, a recovery, a release).
  async #detach(tabId: number, first: [string, string | undefined][] = this.#takePaused(tabId)): Promise<void> {
    const limit = this.#settingsNow().debugger.commandTimeoutMs;
    // (a request that is paused while the others are being failed is failed too: the debugger comes off only when none is left)
    for (let held = first; held.length > 0; held = this.#takePaused(tabId)) {
      await Promise.all(
        held.map(([requestId, sessionId]) =>
          withTimeout(
            "Fetch.failRequest",
            chrome.debugger.sendCommand(sessionId === undefined ? { tabId } : { tabId, sessionId }, "Fetch.failRequest", { requestId, errorReason: "Aborted" }),
            limit,
          ).catch(() => undefined),
        ),
      );
    }
    await chrome.debugger.detach({ tabId }).catch(() => undefined);
  }

  // Chrome holds a request paused for the driver (or the payment hold): it is remembered until a command settles it, or the tab is let go of.
  #notePaused(tabId: number, sessionId: string | undefined, method: string, params: Record<string, unknown>): void {
    if (method !== "Fetch.requestPaused" || typeof params.requestId !== "string") {
      return;
    }
    const open = this.#paused.get(tabId) ?? new Map<string, { readonly session: string | undefined; readonly at: number }>();
    open.set(params.requestId, { session: sessionId, at: Date.now() });
    if (open.size > MAX_PAUSED) {
      open.delete(open.keys().next().value as string);
    }
    this.#paused.set(tabId, open);
  }

  // A command that settles a paused request: it is no longer held.
  #answered(tabId: number, method: string, params: Record<string, unknown> | undefined): void {
    if (SETTLES_PAUSED.has(method) && typeof params?.requestId === "string") {
      this.#paused.get(tabId)?.delete(params.requestId);
    }
  }

  #updated(tabId: number, change: { groupId?: number }, tab: chrome.tabs.Tab): void {
    const owned = this.#tabs.get(tabId);
    const group = this.#windows.get(tab.windowId);
    if (owned !== undefined && change.groupId !== undefined && group !== undefined && change.groupId !== group) {
      this.#release(tabId);
      return;
    }
    void this.#refresh(tabId);
  }

  #removed(tabId: number): void {
    this.#hands.removed(tabId);
    this.#local.delete(tabId);
    this.#paused.delete(tabId);
    const owned = this.#tabs.get(tabId);
    if (owned === undefined) {
      return;
    }
    this.#tabs.delete(tabId);
    this.#lastUsed.delete(tabId);
    this.#forgetAttach(tabId);
    this.#commits.delete(tabId);
    this.#generation.delete(tabId);
    this.#sized.delete(tabId);
    this.#guard.released(tabId);
    void this.#remember();
    void this.#rules();
    for (const [session, tab] of this.#children) {
      if (tab === tabId) {
        this.#children.delete(session);
      }
    }
    if (owned.targetId !== undefined && this.#discover) {
      this.#emit({ method: "Target.targetDestroyed", params: { targetId: owned.targetId } });
    }
  }

  #event(source: chrome.debugger.Debuggee, method: string, params: Record<string, unknown>): void {
    const tabId = source.tabId;
    if (tabId === undefined || !this.#tabs.has(tabId)) {
      return;
    }
    if (method === "Target.attachedToTarget" && typeof params.sessionId === "string") {
      this.#children.set(params.sessionId, tabId);
      // (held before its document runs, as the guard asks for every frame: the guard lets it run once its gate is on)
      void this.#guard.childAttached(
        tabId,
        params.sessionId,
        params.targetInfo as { targetId?: unknown; url?: unknown } | undefined,
        params.waitingForDebugger === true,
      );
    }
    if (source.sessionId === undefined && (method === "Page.frameNavigated" || method === "Page.frameStoppedLoading")) {
      void this.#refresh(tabId);
    }
    if (source.sessionId === undefined && method === "Page.frameNavigated" && (params.frame as { parentId?: unknown } | undefined)?.parentId === undefined) {
      this.#committed(tabId);
      // (a new document's watch is put on before its own scripts run: nothing of the page is in front of it)
      const owned = this.#tabs.get(tabId);
      if (owned !== undefined && this.#hands.watching(tabId)) {
        owned.lateDoc = false;
      }
      void this.#navigated(tabId, Date.now());
    }
    this.#notePaused(tabId, source.sessionId, method, params);
    this.#noteLoading(tabId, method, params);
    if (this.#guard.event(tabId, source.sessionId, method, params)) {
      this.#emit({ method, params: forDriver(method, params), sessionId: source.sessionId ?? `${TAB_SESSION}${tabId}` });
    }
  }

  /**
   * `picture`, until Chrome answers it or the tab's page gives way to a new document, whichever comes first (`#pictures`). `sent` is what the caller waits for and
   * ends with the commit; `held` is what keeps the gate closed, and ends with the commit too.
   */
  #untilCommit<T>(tabId: number, picture: Promise<T>): { readonly sent: Promise<T>; readonly held: Promise<unknown> } {
    let release: () => void = () => undefined;
    const held = new Promise<unknown>((resolve, reject) => {
      picture.then(resolve, reject);
      release = () => resolve(undefined);
    });
    const sent = new Promise<T>((resolve, reject) => {
      const pending = this.#pictures.get(tabId) ?? new Set<(error: Error) => void>();
      this.#pictures.set(tabId, pending);
      const done = (): void => {
        pending.delete(over);
        if (pending.size === 0 && this.#pictures.get(tabId) === pending) {
          this.#pictures.delete(tabId);
        }
      };
      const over = (error: Error): void => {
        done();
        reject(error);
        release();
      };
      pending.add(over);
      picture.then(
        (answer) => {
          done();
          resolve(answer);
        },
        (error: unknown) => {
          done();
          reject(error);
        },
      );
    });
    return { sent, held };
  }

  /**
   * A new document committed in the tab's main frame: the count moves on (so every input aimed at the page before it is refused, `#gatedCommand`), and the pictures
   * Chrome was taking of the page before it are over.
   */
  #committed(tabId: number): void {
    this.#commits.set(tabId, this.commitsOf(tabId) + 1);
    const open = this.#pictures.get(tabId);
    if (open === undefined) {
      return;
    }
    this.#pictures.delete(tabId);
    this.#log("box.chrome", { picture: "ended_by_commit", count: open.size });
    for (const end of [...open]) {
      end(new Error("Page.captureScreenshot: the page gave way to a new one"));
    }
  }

  /** A press that was sent has a release that follows it past any commit; a release that was sent ends that. */
  #pressed(tabId: number, kind: ReturnType<typeof kindOf>, asked: Promise<unknown>): void {
    if (kind === "down") {
      this.#down.set(tabId, this.commitsOf(tabId));
      asked.catch(() => this.#down.delete(tabId));
    } else if (kind === "up") {
      this.#down.delete(tabId);
    }
  }

  #emit(event: CdpEvent): void {
    for (const listener of this.#listeners) {
      listener(event);
    }
  }
}

// What `#remember` wrote for a tab: its id, window and tab group (none when it was not grouped yet). Anything else is not one.
function readBook(
  book: unknown,
): { readonly tabId: number; readonly windowId: number; readonly groupId: number | undefined; readonly watched: boolean } | undefined {
  const { tabId, windowId, groupId, watched } = (typeof book === "object" && book !== null ? book : {}) as Record<string, unknown>;
  return typeof tabId === "number" && typeof windowId === "number" && (groupId === undefined || typeof groupId === "number")
    ? { tabId, windowId, groupId, watched: watched === true }
    : undefined;
}

/** Calls `done` with whether `work` succeeded once it settles, or with false after `ceilingMs` if it has not by then (a command Chrome never answers). */
function settledWithin(work: Promise<unknown>, done: (ok: boolean) => void, ceilingMs: number): Promise<unknown> {
  const ceiling = setTimeout(() => done(false), ceilingMs);
  return work.then(
    () => {
      clearTimeout(ceiling);
      done(true);
    },
    () => {
      clearTimeout(ceiling);
      done(false);
    },
  );
}

function withTimeout<T>(method: string, work: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${method}: no answer`)), timeoutMs);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

// The debugger's own record of a tab's page: its target, address and title. A tab that has only just been made may take a moment to be listed.
async function targetOf(tabId: number): Promise<{ id: string; url: string; title: string }> {
  for (let tries = 0; tries < 20; tries += 1) {
    const found = (await chrome.debugger.getTargets()).find((target) => target.tabId === tabId && target.type === "page");
    if (found !== undefined) {
      return { id: found.id, url: found.url, title: found.title };
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("no target for the tab");
}

interface NavigationHistory {
  readonly currentIndex?: number;
  readonly entries?: readonly { readonly id?: number; readonly url?: string; readonly transitionType?: string }[];
}

interface FrameTree {
  readonly frame?: { readonly id?: string };
  readonly childFrames?: readonly FrameTree[];
}

function entryIds(history: NavigationHistory | undefined): number[] {
  return (history?.entries ?? []).flatMap((entry) => (typeof entry.id === "number" ? [entry.id] : []));
}

function frameIds(tree: FrameTree): string[] {
  return [...(typeof tree.frame?.id === "string" ? [tree.frame.id] : []), ...(tree.childFrames ?? []).flatMap(frameIds)];
}

// Chrome commits a navigation it isn't told the kind of as typed in the address bar: Sylo's own goes as a link, so a page stepping back to it is no take.
function asLink(method: string, params: Record<string, unknown>): Record<string, unknown> {
  return method === "Page.navigate" && params.transitionType === undefined ? { ...params, transitionType: "link" } : params;
}
