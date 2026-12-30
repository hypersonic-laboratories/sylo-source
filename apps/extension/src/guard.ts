// What the extension decides for itself between the box's driver and the person's Chrome. The driver is the box's, written for a Chrome of its
// own that holds nothing of the person's; here every command it sends passes this guard first, and every event it would see does too. The guard
// opens any public https site, refuses private networks and the Sylo app's and its key page's own origins (the browser-box spec, change `no-sylo-origins`),
// asks the person nothing, and decides what a page's security state is from the document that committed, not from one that was merely answered.

import { MAX_UPLOAD_BYTES } from "@sylo/protocol/box/ops";
import { recogniserForFrame } from "@sylo/protocol/box/recognisers";
import { type BrokerLog, failed, type RunningCall, refused } from "../../browser/src/broker/calls.ts";
import type { CdpEvent } from "../../browser/src/broker/cdp.ts";
import { ADD_SCRIPT, GATE_WORLD, INSTALL_SCRIPT, onScript, REMOVE_SCRIPT } from "../../browser/src/broker/key-gate.ts";
import { addressVerdict, type Declined, httpsHostOf, isPrivateName, isSyloHost, keyVerdict, syloHosts, textAllowed } from "./policy.ts";

/** The commands the extension carries to Chrome: the closed set the box's driver, the views and the payment hold use, and nothing else. */
export const ALLOWED_METHODS: ReadonlySet<string> = new Set([
  "Accessibility.getFullAXTree",
  "Accessibility.getPartialAXTree",
  "Accessibility.queryAXTree",
  "DOM.describeNode",
  "DOM.focus",
  "DOM.getContentQuads",
  "DOM.getFrameOwner",
  "DOM.getNodeForLocation",
  "DOM.resolveNode",
  "DOM.scrollIntoViewIfNeeded",
  "DOM.setFileInputFiles",
  // Which listeners a node has, read to tell a control from a backdrop at a point (the box's `click_at` probe, rule 184); it changes nothing.
  "DOMDebugger.getEventListeners",
  "Emulation.setDeviceMetricsOverride",
  "Emulation.setFocusEmulationEnabled",
  "Fetch.continueRequest",
  "Fetch.disable",
  "Fetch.enable",
  "Fetch.failRequest",
  "Fetch.fulfillRequest",
  "Input.dispatchKeyEvent",
  "Input.dispatchMouseEvent",
  "Input.insertText",
  // The driver's ask for the requests a settle waits on: the guard has them on already, and answers it itself.
  "Network.enable",
  "Network.setBypassServiceWorker",
  "Page.bringToFront",
  ADD_SCRIPT,
  "Page.captureScreenshot",
  "Page.createIsolatedWorld",
  "Page.enable",
  "Page.getFrameTree",
  "Page.getLayoutMetrics",
  "Page.getNavigationHistory",
  "Page.handleJavaScriptDialog",
  "Page.navigate",
  "Page.navigateToHistoryEntry",
  // The box's `reload` (rule 200): the tab's own page again, held to the floor as a navigation is, and with nothing of the caller's carried (no script to run on load).
  "Page.reload",
  // Chrome's file chooser reported instead of shown: the views' (a tap of the person's opens no dialog of the computer's) and an upload's through the page's own
  // button (the browser-box spec, rule 142), whose field is then given only the files staged in memory.
  "Page.setInterceptFileChooserDialog",
  REMOVE_SCRIPT,
  "Page.screencastFrameAck",
  "Page.startScreencast",
  "Page.stopScreencast",
  "Runtime.callFunctionOn",
  "Runtime.evaluate",
  "Runtime.getProperties",
  "Runtime.releaseObject",
  // The driver lets go of the objects it named in a world of its own: it changes nothing in the page.
  "Runtime.releaseObjectGroup",
  "Security.enable",
  "Target.setAutoAttach",
]);

/** The events the driver may see. Everything else Chrome reports about a tab, request bodies and cookies among it, stays in the extension. */
const FORWARDED_EVENTS: ReadonlySet<string> = new Set([
  // Which field a page opened its file chooser for, and whether it takes several: a node and a mode, nothing of a file.
  "Page.fileChooserOpened",
  "Page.frameStartedLoading",
  "Page.frameStoppedLoading",
  "Page.javascriptDialogOpening",
  "Page.navigatedWithinDocument",
  "Page.screencastFrame",
  "Security.visibleSecurityStateChanged",
]);

/**
 * The events a settle waits on (the browser-box spec, rule 40): a request's start, end and a document's answer, and a navigation the main frame was asked for.
 * The driver sees each with these members alone: no address, header, body or initiator of a request, nor where a navigation goes.
 */
const SETTLE_EVENTS: ReadonlyMap<string, readonly string[]> = new Map([
  ["Network.requestWillBeSent", ["requestId", "type", "frameId"]],
  ["Network.responseReceived", ["requestId", "type", "frameId"]],
  ["Network.loadingFinished", ["requestId"]],
  ["Network.loadingFailed", ["requestId"]],
  ["Page.frameRequestedNavigation", ["frameId"]],
  // biome-ignore lint/security/noSecrets: a DevTools event name, no secret.
  ["Page.frameScheduledNavigation", ["frameId"]],
  ["Page.frameClearedScheduledNavigation", ["frameId"]],
]);

/** The events that can name a page of the Sylo app or its key page in a tab, where each says its address, and the word the guard's log gives it. */
const SYLO_EVENTS: ReadonlyMap<string, { readonly url: (params: Record<string, unknown>) => unknown; readonly at: string }> = new Map([
  [
    "Network.responseReceived",
    { url: (params) => (params.type === "Document" ? (params.response as { url?: unknown } | undefined)?.url : undefined), at: "answer_sylo" },
  ],
  ["Page.frameNavigated", { url: (params) => (params.frame as { url?: unknown } | undefined)?.url, at: "commit_sylo" }],
  ["Page.navigatedWithinDocument", { url: (params) => params.url, at: "within_sylo" }],
  ["Target.attachedToTarget", { url: (params) => (params.targetInfo as { url?: unknown } | undefined)?.url, at: "frame_sylo" }],
]);

/** What the driver sees of an event the guard lets it see: a settle's event with only the members it reads, any other as Chrome sent it. */
export function forDriver(method: string, params: Record<string, unknown>): Record<string, unknown> {
  const kept = SETTLE_EVENTS.get(method);
  return kept === undefined ? params : Object.fromEntries(kept.flatMap((name) => (typeof params[name] === "string" ? [[name, params[name]]] : [])));
}

/** What the guard needs of the transport under it. */
export interface GuardPort {
  /** A command straight to Chrome, which does not pass the guard. */
  raw(tabId: number, sessionId: string | undefined, method: string, params?: Record<string, unknown>): Promise<unknown>;
  /** An event for the driver. */
  emit(event: CdpEvent): void;
  closeTab(tabId: number): Promise<void>;
  /** The main frame's id of a tab Sylo owns. */
  mainFrame(tabId: number): string | undefined;
}

/** One entry of `Fetch.enable`'s `patterns`. */
export interface FetchPattern {
  readonly urlPattern?: string;
  readonly resourceType?: string;
  readonly requestStage?: string;
}

/** The layer the box's driver enables `Fetch` as. */
export const DRIVER_LAYER = "driver";

export interface GuardOptions {
  readonly port: GuardPort;
  readonly log: BrokerLog;
  /** A development build's hosts whose answer from a loopback address is tolerated, because a test site is served from there. Empty in a release. */
  readonly loopbackHosts?: ReadonlySet<string>;
  /**
   * The app and key page origins the build adds to those every build refuses (app-origins.ts `refusedOrigins`): a tab of Sylo's refuses them in every
   * frame, and one that loads anyway (a pop-up's first request) is shut before it is read or acted in. Production's and staging's are refused whatever
   * this says.
   */
  readonly syloOrigins?: readonly string[];
}

interface TabState {
  /** The committed top document's address and document. */
  url: string;
  /** The tab's main frame, as the browser names it: read when the debugger is on, and again from every commit of a frame with no parent. */
  mainFrame: string | undefined;
  loader: string | undefined;
  /** Security state of main-frame documents that were answered, by document: applied only when that document commits. */
  readonly answered: Map<string, string>;
  /** The state of each document that committed, by document: what a restore from the back-forward cache finds again. */
  readonly committed: Map<string, string>;
  /** The script world of the guard's own in the committed document, so a page can't answer for what it holds. */
  world: { readonly loader: string; readonly contextId: number; readonly secure: boolean } | undefined;
  dialog: string | undefined;
  /** How many times the guard loaded this tab's page again because it was answered before the guard was on the tab. */
  reloads: number;
  /**
   * While the debugger is being put back on a tab it let go of while idle: every document the guard knew of in it then. A frame found with any other loaded
   * while nothing gated it, so it is fetched again through the gate (or the tab is shut) before anything reads it.
   */
  woken: ReadonlySet<string> | undefined;
  /**
   * Documents first read from a frame tree while the debugger was being put back, and not among those it knew: they loaded while nothing gated them. They
   * are never known from it, even once the debugger is let go of again, so the next time it comes back they are checked again unless a commit through the
   * gate replaced them first.
   */
  readonly unvetted: Set<string>;
  /** While the debugger is being put back: the documents of every frame the gate saw answered since, so a frame that commits after the tree was read is told. */
  readonly wakeAnswered: Set<string>;
  /** The documents of frames this tab has fetched again, so one is never fetched twice. */
  readonly fetched: Set<string>;
  /** Whether the debugger was let go of while a document was still loading: a document the gate did not see answered is then shut for, not fetched again. */
  loadingAtPark: boolean;
  /** The frames of the tab the guard has heard of, by frame: where each is, and the session of the process it lives in (none: the tab's own). */
  readonly frames: Map<string, FrameRecord>;
  /** The root frame of each frame's own session (a cross-site frame), by session. */
  readonly sessions: Map<string, string>;
}

export type Commanded = { readonly params: Record<string, unknown> } | { readonly result: unknown };

/** The control under a point: whether it is an embedded page, and its node. */
interface HitFacts {
  readonly frame: boolean;
  readonly node?: number;
  readonly frameId?: string;
}

/** What the guard knows of one frame. */
interface FrameRecord {
  url: string;
  parentId?: string | undefined;
  session?: string | undefined;
  /** The frame's document, when the guard heard which: a frame whose document changed while the debugger was let go of is known by a new one. */
  loader?: string | undefined;
}

/** What a use of a frame is: read for the observation, typed or pressed into, or given a file. */
type FrameUse = "read" | "type" | "act";

interface Facts {
  /** How much the focused control's form holds that the browser filled in: see FILLED_SCAN. Absent when the page didn't say. */
  readonly filled?: number;
  readonly opaque: boolean;
  readonly text: boolean;
}

/** The member of a response that names the address it came from, as the DevTools protocol spells it. */
const REMOTE_ADDRESS = "remoteIPAddress";
/** DevTools spells this parameter with two capitals in a row. */
// biome-ignore lint/security/noSecrets: a protocol parameter's name, not a secret.
const SHADOW_FLAG = "includeUserAgentShadowDOM";
const MAX_ANSWERED = 24;
const MAX_RELOADS = 2;
/** How long after the guard shut a tab a call that fails is still told of it: a call may wait out its budget on a tab that is gone. */
const NOTICE_MS = 60_000;
const KEY_DOWNS: ReadonlySet<string> = new Set(["keyDown", "rawKeyDown", "char"]);
/** What a scan of a form finds when the browser filled in a login. */
const LOGIN_FILLED = 2;

/** Whether `Page.navigate` put a new document in the frame: it names the new one, and no error. A same-document move names none. */
function replaced(answer: unknown): boolean {
  const { loaderId, errorText } = (answer ?? {}) as { loaderId?: unknown; errorText?: unknown };
  return typeof loaderId === "string" && loaderId !== "" && (errorText === undefined || errorText === "");
}

/** An address that holds nothing to judge: a blank page, or the browser's own page for a load that failed. */
function isNeutral(url: string): boolean {
  return url === "" || url === "about:blank" || url.startsWith("chrome-error://");
}

/** The scan's answer as a level: anything the page doesn't say plainly counts as a filled field. */
function filledLevel(value: unknown): number {
  if (value === 0 || value === false) {
    return 0;
  }
  return value === LOGIN_FILLED ? LOGIN_FILLED : 1;
}

/** Whether a key press would send the form the focus is in: Enter, and Space off a text field. */
function sendsForm(key: string, code: unknown, inText: boolean | undefined): boolean {
  return key === "Enter" || ((key === " " || key === "Space" || code === "Space") && inText !== true);
}
/** The ways in to a page that can only have been a GET: loaded again by its address, they send nothing the person didn't. A form, a reload (which may be of a POST) or a way not named is not among them. */
const GET_TRANSITIONS: ReadonlySet<string> = new Set(["link", "typed", "auto_bookmark", "generated", "start_page", "keyword", "keyword_generated"]);
const MAX_FRAME_DEPTH = 6;
/** What stands for the address of a frame that has none of its own (a blank page, a document written by its parent): it is its parent's. */
const INHERITED = "";
/** Keys that are pressed only to hold a modifier, and do nothing alone. */
const MODIFIER_KEYS: ReadonlySet<string> = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock"]);
// The embedded page that holds the focus, as an element of the page around it: one it can see into is followed, and the first it can't is the answer.
// null when the focus is in the document itself.
export const ACTIVE_FRAME_SCRIPT = `(() => {
  let doc = document;
  for (let depth = 0; depth < 8; depth++) {
    let el = doc.activeElement;
    while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement;
    if (!el || (el.tagName !== "IFRAME" && el.tagName !== "FRAME")) return null;
    let inner = null;
    try { inner = el.contentDocument; } catch (_) {}
    if (!inner) return el;
    doc = inner;
  }
  return null;
})()`;
const DOCUMENT_PATTERN = { resourceType: "Document", requestStage: "Request" };
/** The same documents once their response headers are in: a file the page sends to be saved is turned away here, as nothing else reaches the disk. */
const RESPONSE_PATTERN = { resourceType: "Document", requestStage: "Response" };
/** What a page shows without saving it. */
const SHOWN_TYPE =
  /^(text\/|image\/|audio\/|video\/|multipart\/|application\/(json|xml|xhtml\+xml|pdf|javascript|ecmascript|wasm|x-javascript|rss\+xml|atom\+xml|[a-z0-9.+-]+\+(json|xml)))/;
const GATE_PATTERNS = [DOCUMENT_PATTERN, RESPONSE_PATTERN];
const NOT_TEXT_INPUTS = "button,submit,reset,image,checkbox,radio,file,range,color,hidden";

// How much a form holds that was filled in before Sylo's press: 0 nothing, 1 a password already in it (typed, or in the page) or a field the browser filled,
// 2 a login the browser filled (a field it filled, and a password field in the same scope), whose password is the browser's saved one. It looks
// through open shadow roots and into frames of the same origin, which a plain query of the form does not reach.
export const FILLED_SCAN = `(scope) => {
  let autofilled = false;
  let password = false;
  let valued = false;
  const visit = (root, depth) => {
    if (depth > 8) { valued = true; return; }
    const all = root.querySelectorAll ? Array.from(root.querySelectorAll("*")) : [];
    if (root.matches && root.matches("input")) all.push(root);
    for (const el of all) {
      if (el.tagName === "INPUT") {
        let filled = false;
        try { filled = el.matches(":autofill") || el.matches(":-webkit-autofill"); } catch (error) { filled = false; }
        if (filled) autofilled = true;
        if (el.type === "password") { password = true; if (el.value !== "") valued = true; }
      }
      if (el.shadowRoot) visit(el.shadowRoot, depth + 1);
      if (el.tagName === "IFRAME" || el.tagName === "FRAME") {
        let inner = null;
        try { inner = el.contentDocument; } catch (error) { inner = null; }
        if (inner) visit(inner, depth + 1);
      }
    }
  };
  visit(scope, 0);
  if (autofilled && password) return 2;
  return autofilled || valued ? 1 : 0;
}`;

// Read in a script world of the extension's own: the page's scripts can't change what these natives say.
export const FOCUS_SCRIPT = `(() => {
  const scan = ${FILLED_SCAN};
  const read = (doc) => {
    let el = doc.activeElement;
    for (;;) {
      if (!el) return null;
      if (el.shadowRoot && el.shadowRoot.activeElement) { el = el.shadowRoot.activeElement; continue; }
      if (el.tagName === "IFRAME" || el.tagName === "FRAME") {
        let inner = null;
        try { inner = el.contentDocument; } catch (_) {}
        if (!inner) return { opaque: true, text: false };
        return read(inner) ?? { opaque: true, text: false };
      }
      const tag = el.tagName.toLowerCase();
      const type = (el.getAttribute("type") || "").toLowerCase();
      const role = el.getAttribute("role") || "";
      const text = el.isContentEditable || tag === "textarea" || (tag === "input" && !"${NOT_TEXT_INPUTS}".split(",").includes(type)) || role === "textbox" || role === "searchbox";
      return { opaque: false, text, filled: scan(el.form || el.closest("form") || doc) };
    }
  };
  return read(document) ?? { opaque: false, text: false };
})()`;

// Whether the control's form (the page when it is in none) has a field the browser filled in, or a password field with something in it.
const FILLED_FORM_SCRIPT = `function () {
  const scope = this.form || (this.closest && this.closest("form")) || document;
  return (${FILLED_SCAN})(scope);
}`;

/**
 * One file of an upload added to the set its field is given, run in the guard's own world for the field's frame: the set is kept in that world's map, by the
 * field, where the page's scripts can't reach it, and the field takes it, and the page its events, with the last file. One command for each file's bytes.
 */
export const UPLOAD_PART_SCRIPT = `function (b64, name, type, first, last) {
  const sets = globalThis.syloUploadSets || (globalThis.syloUploadSets = new WeakMap());
  if (first || !sets.has(this)) sets.set(this, new DataTransfer());
  const transfer = sets.get(this);
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  transfer.items.add(new File([bytes], name, { type }));
  if (!last) return;
  sets.delete(this);
  this.files = transfer.files;
  this.dispatchEvent(new Event("input", { bubbles: true }));
  this.dispatchEvent(new Event("change", { bubbles: true }));
}`;
/** Every file of an upload at once, keeping nothing between commands: where no world of the guard's own holds the field, as the page's world would show it. */
export const UPLOAD_ALL_SCRIPT = `function (...files) {
  const transfer = new DataTransfer();
  for (let at = 0; at + 2 < files.length; at += 3) {
    const bin = atob(files[at]);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    transfer.items.add(new File([bytes], files[at + 1], { type: files[at + 2] }));
  }
  this.files = transfer.files;
  this.dispatchEvent(new Event("input", { bubbles: true }));
  this.dispatchEvent(new Event("change", { bubbles: true }));
}`;

/** A file staged in memory for a page's field. */
interface Staged {
  readonly name: string;
  readonly bytes: Uint8Array;
}

const FRAME_ELEMENTS: ReadonlySet<string> = new Set(["IFRAME", "FRAME", "EMBED", "OBJECT"]);

export class Guard {
  readonly #options: GuardOptions;
  /** The Sylo app's and its key page's hosts (policy.ts `syloHosts`): the build's, and production's and staging's always. */
  readonly #sylo: ReadonlySet<string>;
  readonly #tabs = new Map<number, TabState>();
  /** Tabs the guard shut: nothing more is answered for them (an observation already under way included), and nothing of theirs is forwarded. */
  readonly #closed = new Set<number>();
  /** Why the guard shut each tab it did (kept with `#closed`, which a released tab stays in): a command into it is told, not left to fail as a tab that is gone. */
  readonly #closedWhy = new Map<number, string>();
  /** The last thing the guard shut a tab for that no call has been told of yet, and when: the call that was running when it happened, or the next to fail, says it. */
  #notice: { readonly why: string; readonly at: number } | undefined;
  /** The tabs where a press of Sylo's went through and its release has not: the release is let through when the call is gone, so the button is never left down. */
  readonly #down = new Set<number>();
  /** What each layer (the driver, a payment's hold) wants paused, by tab and session: the guard's own pattern is always added to them. */
  readonly #layers = new Map<string, Map<string, readonly FetchPattern[]>>();
  /** A tab the debugger let go of while it was idle (`park`): the documents the guard saw before, so one it finds again is not loaded again. */
  readonly #parked = new Map<
    number,
    { readonly committed: ReadonlyMap<string, string>; readonly reloads: number; readonly loaders: ReadonlySet<string>; readonly loading: boolean }
  >();
  #gate: ((event: CdpEvent) => boolean) | undefined;
  /**
   * The calls that run, by call id: one for each window from box minor 28 (rule 17), so a floor applies to what Sylo does for any of them, and a command
   * is let through only while a call that was running when it began still is. A call that ends takes nothing of another's with it.
   */
  readonly #calls = new Map<string, RunningCall>();
  readonly #uploads = new Map<string, Staged>();
  #nextUpload = 1;

  constructor(options: GuardOptions) {
    this.#options = options;
    this.#sylo = syloHosts(options.syloOrigins ?? []);
  }

  // ---- calls ------------------------------------------------------------------------------------------------------------------------------

  begin(call: RunningCall): void {
    this.#calls.set(call.callId, call);
  }

  end(call: RunningCall): void {
    this.#calls.delete(call.callId);
  }

  /** Whether a call runs now whose op is `op`: the ops that run alone (a payment, a checkout) are the only ones the floors name. */
  #running(op: string): boolean {
    return [...this.#calls.values()].some((call) => call.op === op);
  }

  /** Keeps a file the page is about to be given, in memory only: a token stands where the box would have a path. */
  stageUpload(name: string, bytes: Uint8Array): string {
    const token = `sylo-staged:${this.#nextUpload++}`;
    this.#uploads.set(token, { name, bytes });
    return token;
  }

  dropUpload(token: string): void {
    this.#uploads.delete(token);
  }

  // ---- tabs -------------------------------------------------------------------------------------------------------------------------------

  /** A tab became Sylo's and the debugger is on it: the guard turns on what it reads and pauses top-level navigations. */
  async attached(tabId: number): Promise<void> {
    const parked = this.#parked.get(tabId);
    this.#parked.delete(tabId);
    const state: TabState = {
      url: "about:blank",
      mainFrame: undefined,
      loader: undefined,
      answered: new Map(),
      committed: new Map(parked?.committed ?? []),
      world: undefined,
      dialog: undefined,
      // Loads again count across the debugger being let go of and put back, so a page that keeps changing while idle is shut in the end.
      reloads: parked?.reloads ?? 0,
      woken: parked?.loaders,
      unvetted: new Set(),
      wakeAnswered: new Set(),
      fetched: new Set(),
      loadingAtPark: parked?.loading === true,
      frames: new Map(),
      sessions: new Map(),
    };
    this.#tabs.set(tabId, state);
    const raw = this.#options.port.raw;
    // The gate comes first: a pop-up's first request is already on its way when the debugger gets here.
    // Sylo's tabs use no service workers: a document one answers carries no remote address, so the guard could not tell where it came from, and every
    // document of any site then comes from the network, with the address it was fetched from. Sent with the gate, in the same breath: a load already on its
    // way when the debugger gets here decides on workers as it starts.
    // The tab's frames in a process of their own are held from here too, not from when the driver asks a round trip later: each one waits until
    // `childAttached` has turned its gate on, and one of the Sylo app's or its key page's never runs.
    await Promise.all([
      raw(tabId, undefined, "Fetch.enable", { patterns: GATE_PATTERNS, handleAuthRequests: false }).catch(() => undefined),
      raw(tabId, undefined, "Network.setBypassServiceWorker", { bypass: true }).catch(() => undefined),
      raw(tabId, undefined, "Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }).catch(() => undefined),
    ]);
    await raw(tabId, undefined, "Page.enable").catch(() => undefined);
    await raw(tabId, undefined, "Network.enable").catch(() => undefined);
    const tree = (await raw(tabId, undefined, "Page.getFrameTree").catch(() => undefined)) as { frameTree?: { frame?: FrameInfo } } | undefined;
    // A debugger let go of meanwhile (a wake that gave up) left the tab to what it knew before: nothing of this attach is learned or acted on.
    const tab = this.#tabs.get(tabId);
    if (tab === state) {
      tab.mainFrame ??= tree?.frameTree?.frame?.id;
      this.#learn(tab, undefined, (tree as { frameTree?: FrameTreeNode } | undefined)?.frameTree);
      // A page or a frame of the Sylo app's or its key page's that came before the guard was on (a pop-up's first load, which the network rules missed) is
      // never acted in: the tab is shut (or let go of, if the person is using it) before anything else is sent to it.
      if (this.#holdsSylo((tree as { frameTree?: FrameTreeNode } | undefined)?.frameTree)) {
        this.#close(tabId, "ungated_load", "attach_sylo");
        return;
      }
      // A document that was answered before the guard was on the tab never went through the gate and its remote address was not seen. The frame tree
      // names the address a new pop-up is still on its way to, so what has committed is read from the tab's history. An https page is loaded again, now
      // through the gate; a private or non-https one is shut.
      const history = (await raw(tabId, undefined, "Page.getNavigationHistory").catch(() => undefined)) as
        | { currentIndex?: number; entries?: { url?: string }[] }
        | undefined;
      const committed = history === undefined ? tree?.frameTree?.frame?.url : history.entries?.[history.currentIndex ?? -1]?.url;
      if (this.#tabs.get(tabId) !== tab) {
        return;
      }
      await this.#onPage(tabId, tab, (tree as { frameTree?: FrameTreeNode } | undefined)?.frameTree, committed, parked?.loaders);
    }
  }

  // What the guard makes of the page the debugger finds on a tab it came on. A tab it was let go of while idle and is put on again: the document it left is
  // the one the guard saw answered, if it is still the page, and its frames are checked for documents that came while it was away.
  async #onPage(
    tabId: number,
    tab: TabState,
    tree: FrameTreeNode | undefined,
    committed: string | undefined,
    known: ReadonlySet<string> | undefined,
  ): Promise<void> {
    const frame = tree?.frame;
    const seen = frame?.loaderId !== undefined && tab.committed.has(frame.loaderId);
    // The floor (a private name is never acted on) reads the page's address: it is the committed one from now, not
    // the blank one a new tab state starts with, whatever command comes first. The page the guard saw is the page again, as it was (its state, which the
    // driver kept, is not asked of the page: one holding a dialog open answers nothing in it).
    if (committed !== undefined && !isNeutral(committed)) {
      tab.url = committed;
    }
    if (seen && frame !== undefined && !isNeutral(frame.url)) {
      tab.mainFrame = frame.id;
      tab.url = frame.url;
      tab.loader = frame.loaderId;
    }
    if (!isNeutral(committed ?? "")) {
      await this.#vet(tabId, committed ?? "", seen, "attach");
    }
    if (seen && known !== undefined && this.#tabs.get(tabId) === tab) {
      await this.#unseenFrames(tabId, tab, known, undefined, tree?.childFrames);
    }
  }

  /** The debugger is back on a tab it let go of, with what the driver had set (its frames' own sessions among them): frames that join from now are new ones. */
  woke(tabId: number): void {
    const tab = this.#tabs.get(tabId);
    if (tab !== undefined) {
      tab.woken = undefined;
      tab.wakeAnswered.clear();
      tab.loadingAtPark = false;
    }
  }

  // Frames of a tab the debugger was put back on whose document is not one the guard knew of when it let go: loaded while nothing gated them, so neither
  // their address nor their remote address was checked. One at a private name or not https shuts the tab; any other is fetched again, through the gate,
  // and the tab is shut if that did not put a new document in its place (a 204, an aborted load, the gate's own refusal of a download). A debugger let go
  // of meanwhile stops the check: the frame stays unvetted, and is checked when the debugger comes back.
  async #unseenFrames(
    tabId: number,
    tab: TabState,
    known: ReadonlySet<string>,
    sessionId: string | undefined,
    nodes: readonly FrameTreeNode[] | undefined,
  ): Promise<void> {
    for (const node of nodes ?? []) {
      const frame = node.frame;
      if (frame !== undefined && /^https?:/i.test(frame.url) && !known.has(frame.loaderId) && !(await this.#fetchUnseen(tabId, tab, sessionId, frame))) {
        return;
      }
      if (this.#closed.has(tabId)) {
        return;
      }
      await this.#unseenFrames(tabId, tab, known, sessionId, node.childFrames);
    }
  }

  // One unseen frame: shut for, or fetched again through the gate. Answers whether to go on to the others.
  async #fetchUnseen(tabId: number, tab: TabState, sessionId: string | undefined, frame: FrameInfo): Promise<boolean> {
    if (!this.#documentAllowed(frame.url)) {
      this.#close(tabId, "ungated_load", "wake_frame");
      return false;
    }
    if (tab.fetched.has(frame.loaderId)) {
      return true;
    }
    // The debugger was let go of while this page was still loading: what came meanwhile is not fetched a second time (it may be Sylo's own act), it is shut.
    if (tab.loadingAtPark) {
      this.#close(tabId, "ungated_load", "wake_loading");
      return false;
    }
    tab.fetched.add(frame.loaderId);
    this.#options.log("box.chrome", { guard: "again", at: "wake_frame" });
    const fetched = await this.#options.port
      .raw(tabId, sessionId, "Page.navigate", { url: frame.url, frameId: frame.id, transitionType: "link" })
      .catch(() => undefined);
    if (this.#tabs.get(tabId) !== tab) {
      return false;
    }
    if (!replaced(fetched)) {
      this.#close(tabId, "ungated_load", "wake_frame_again");
      return false;
    }
    return true;
  }

  // A page load the guard turned away (an address it never opens, a download it never takes): the tab stays as it was, and a call of the task that ends for it says
  // so (`closedBy`, as `guard_<why>`), so the model reads that the load was refused and is not left with a page that would not come.
  #refusedLoad(why: string): void {
    this.#notice = { why, at: Date.now() };
  }

  // Shuts a tab the guard will not let stay Sylo's. What is under way for it fails, and nothing more is answered.
  #close(tabId: number, why: string, at?: string): void {
    this.#closed.add(tabId);
    this.#closedWhy.set(tabId, why);
    this.#notice = { why, at: Date.now() };
    this.#options.log("box.chrome", { guard: why, ...(at === undefined ? {} : { at }) });
    void this.#options.port.closeTab(tabId);
  }

  /**
   * What the guard last shut a tab for, once: the word a call that ended for it carries as `guard_<word>` (the browser-box spec, rule 63). Nothing when it
   * shut none, when it was told already, or when that was long ago, a tab the person closed or a call that failed for another reason is not its doing.
   */
  closedBy(): string | undefined {
    const notice = this.#notice;
    this.#notice = undefined;
    return notice !== undefined && Date.now() - notice.at <= NOTICE_MS ? notice.why : undefined;
  }

  // The refusal a command into a tab the guard shut ends with: its reason when it has one (a link that ended has none, and a plain error stands).
  #shut(tabId: number): Error {
    const why = this.#closedWhy.get(tabId);
    return why === undefined ? new Error("the tab was closed") : failed("failed", `guard_${why}`);
  }

  /** The link ended: no call goes on, and what the guard holds (files staged for a page) is dropped. */
  endAll(): void {
    // Every tab is shut to commands before the call that was running goes, so nothing is let through in between.
    for (const tabId of this.#tabs.keys()) {
      this.#closed.add(tabId);
    }
    this.#calls.clear();
    this.#uploads.clear();
  }

  released(tabId: number): void {
    this.#down.delete(tabId);
    this.#tabs.delete(tabId);
    this.#parked.delete(tabId);
    for (const key of [...this.#layers.keys()]) {
      if (key.startsWith(`${tabId}|`)) {
        this.#layers.delete(key);
      }
    }
  }

  /**
   * The debugger lets go of the tab while it is idle, to be put on again when something acts in it: what the guard saw answered stays, so the page it left
   * is not loaded again, and what the driver wants paused stays for the tab's own session (a frame's session goes with its process).
   */
  park(tabId: number, loading = false): void {
    const tab = this.#tabs.get(tabId);
    if (tab !== undefined) {
      // A document first read from the tree as the debugger came back is never made known by this: it loaded while nothing gated it. Nor is a main-frame
      // document that committed without the gate having seen it answered, whatever became of the fetch again that is under way for it.
      const committed = new Map([...tab.committed].filter(([loader]) => !tab.unvetted.has(loader)));
      const loaders = new Set([
        ...committed.keys(),
        ...[...tab.frames.values()].flatMap((frame) => (frame.loader === undefined || tab.unvetted.has(frame.loader) ? [] : [frame.loader])),
      ]);
      if (tab.woken !== undefined) {
        // Let go of again before it was all the way back: what it knew before still counts, and nothing more.
        for (const loader of tab.woken) {
          loaders.add(loader);
        }
      }
      // A debugger let go of again before it was all the way back, while the first park's load was never over, is still a park mid-load.
      this.#parked.set(tabId, { committed, reloads: tab.reloads, loaders, loading: loading || tab.loadingAtPark });
    }
    this.#tabs.delete(tabId);
    for (const key of [...this.#layers.keys()]) {
      if (key.startsWith(`${tabId}|`) && !key.endsWith("|")) {
        this.#layers.delete(key);
      }
    }
  }

  /** Puts back what the driver and any layer want paused in the tab's own session, after the gate's own pattern is on again. */
  async reapplyLayers(tabId: number): Promise<void> {
    if (this.#layers.get(`${tabId}|`) !== undefined) {
      await this.#options.port
        .raw(tabId, undefined, "Fetch.enable", { patterns: this.#union(tabId, undefined), handleAuthRequests: false })
        .catch(() => undefined);
    }
  }

  /**
   * A frame in a process of its own joined a tab: a private name or address in one is refused. The guard holds every such frame before its document runs
   * (`Target.setAutoAttach` is always sent with `waitForDebuggerOnStart`), and lets it run (`waiting`) only once its gate is on. One of the Sylo app's or its
   * key page's is never let run, nor is anything sent to it or told of it: the tab is shut.
   */
  async childAttached(tabId: number, sessionId: string, info?: { readonly targetId?: unknown; readonly url?: unknown }, waiting = false): Promise<void> {
    const raw = this.#options.port.raw;
    if (this.#closed.has(tabId)) {
      return;
    }
    if (this.#isSylo(info?.url)) {
      this.#close(tabId, "ungated_load", "frame_sylo");
      return;
    }
    const tab = this.#tabs.get(tabId);
    // A frame that joins while the debugger is being put back was there while it was away: its documents are checked against what the guard knew.
    const known = tab?.woken;
    // An iframe's target is named by its frame.
    if (tab !== undefined && typeof info?.targetId === "string") {
      tab.frames.set(info.targetId, {
        url: typeof info.url === "string" ? info.url : "",
        parentId: tab.frames.get(info.targetId)?.parentId,
        session: sessionId,
      });
      tab.sessions.set(sessionId, info.targetId);
    }
    // A frame in a process of its own has a network of its own: it skips service workers too (a worker's session has none, and says so).
    await Promise.all([
      raw(tabId, sessionId, "Fetch.enable", { patterns: GATE_PATTERNS, handleAuthRequests: false }).catch(() => undefined),
      raw(tabId, sessionId, "Network.setBypassServiceWorker", { bypass: true }).catch(() => undefined),
    ]);
    await raw(tabId, sessionId, "Network.enable").catch(() => undefined);
    // The frame's own events and tree, so its address is known as it moves and the frames inside it are too.
    await raw(tabId, sessionId, "Page.enable").catch(() => undefined);
    const tree = (await raw(tabId, sessionId, "Page.getFrameTree").catch(() => undefined)) as { frameTree?: FrameTreeNode } | undefined;
    if (this.#closed.has(tabId)) {
      return;
    }
    if (this.#holdsSylo(tree?.frameTree)) {
      this.#close(tabId, "ungated_load", "frame_sylo");
      return;
    }
    // The frames in a process of their own inside it are held the same way, from before it runs: none starts before the guard has looked at it.
    await raw(tabId, sessionId, "Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }).catch(() => undefined);
    if (this.#closed.has(tabId)) {
      return;
    }
    // Its gate is on: the frame's document may run now, and what it loads from here passes the gate.
    if (waiting) {
      await raw(tabId, sessionId, "Runtime.runIfWaitingForDebugger").catch(() => undefined);
    }
    if (tab !== undefined && this.#tabs.get(tabId) === tab) {
      this.#learn(tab, sessionId, tree?.frameTree, true);
      if (known !== undefined && tree?.frameTree !== undefined) {
        await this.#unseenFrames(tabId, tab, known, sessionId, [tree.frameTree]);
      }
    }
  }

  // The frames of a tree the guard has read: their places, and the session each lives in. The root of a frame's own session is that frame.
  #learn(tab: TabState, sessionId: string | undefined, node: FrameTreeNode | undefined, root = false): void {
    if (node?.frame === undefined) {
      return;
    }
    const { id, parentId, url, loaderId } = node.frame;
    // Read while the debugger is being put back: a document it did not know of then, and has not heard commit since, loaded with nothing gating it.
    if (tab.woken !== undefined && !tab.woken.has(loaderId) && tab.frames.get(id)?.loader !== loaderId) {
      tab.unvetted.add(loaderId);
    }
    tab.frames.set(id, { url, parentId, session: sessionId, loader: loaderId });
    if (root && sessionId !== undefined) {
      tab.sessions.set(sessionId, id);
    }
    for (const child of node.childFrames ?? []) {
      this.#learn(tab, sessionId, child);
    }
  }

  // Whether an address is a page of the Sylo app's or its key page's (a blob one by its creator's), in any frame.
  #isSylo(url: unknown): boolean {
    const host = typeof url === "string" ? frameHostOf(url) : undefined;
    return host !== undefined && host !== INHERITED && isSyloHost(host, this.#sylo);
  }

  // Whether a frame of a tree, or one inside it, holds a page of the Sylo app's or its key page's.
  #holdsSylo(node: FrameTreeNode | undefined): boolean {
    if (node === undefined) {
      return false;
    }
    return (node.frame !== undefined && this.#isSylo(node.frame.url)) || (node.childFrames ?? []).some((child) => this.#holdsSylo(child));
  }

  // Whether a frame is the tab's main frame. A tab whose main frame is not yet known has every frame taken for it, so the stricter checks apply.
  #isMain(tabId: number, frameId: unknown): boolean {
    const known = this.#tabs.get(tabId)?.mainFrame ?? this.#options.port.mainFrame(tabId);
    return known === undefined || frameId === known;
  }

  // ---- commands ---------------------------------------------------------------------------------------------------------------------------

  // The script the driver asks Chrome to run in each document that starts: the gate's listeners, or the one that turns the gate on until a time, in
  // the driver's world, and only those, word for word. Anything else is a script of somebody else's, and no extension runs one in a tab.
  #gateScript(params: Record<string, unknown>): Record<string, unknown> {
    const source = typeof params.source === "string" ? params.source : "";
    const until = source.match(/^\(function \(until\) \{[\s\S]*\}\)\((\d{1,16})\)$/)?.[1];
    const ours = source === INSTALL_SCRIPT || (until !== undefined && source === onScript(Number(until)));
    if (!ours || params.worldName !== GATE_WORLD) {
      throw new Error(`${ADD_SCRIPT}: not a script of the driver's`);
    }
    return { source, worldName: GATE_WORLD, runImmediately: params.runImmediately === true };
  }

  async command(tabId: number, sessionId: string | undefined, method: string, params: Record<string, unknown>, person = false): Promise<Commanded> {
    if (!ALLOWED_METHODS.has(method)) {
      throw new Error(`${method}: not in an extension`);
    }
    if (this.#closed.has(tabId)) {
      throw this.#shut(tabId);
    }
    // Sylo presses, types, chooses and gives files only inside a call that is running, whose floors it passes: with none (the link ended and the call went
    // before its tabs did) the command goes nowhere. Only the person's own input, which the code that carries it says so, is not Sylo's.
    // The release of a press that went through is let go of even when its call is gone: a button left down in the tab is worse than a click that lands
    // a moment late, and the press was the thing the floors gated.
    const letGo = !person && method === "Input.dispatchMouseEvent" && params.type === "mouseReleased" && this.#down.has(tabId);
    const acting = !person && !letGo && isActing(method, params);
    const started = [...this.#calls.keys()];
    if (acting && started.length === 0) {
      throw refused("person_active", "no_call" satisfies Declined);
    }
    if (!person && method === "Input.dispatchMouseEvent" && params.type === "mouseReleased") {
      this.#down.delete(tabId);
    }
    const commanded = await this.#commanded(tabId, sessionId, method, params, person);
    // The floors can take a while (a look at the page): a link that ended meanwhile, or a call that is no longer this one, lets nothing through.
    if (acting && (!started.some((callId) => this.#calls.has(callId)) || this.#closed.has(tabId))) {
      throw refused("person_active", "no_call" satisfies Declined);
    }
    if (acting && method === "Input.dispatchMouseEvent" && params.type === "mousePressed") {
      this.#down.add(tabId);
    }
    return commanded;
  }

  async #commanded(tabId: number, sessionId: string | undefined, method: string, params: Record<string, unknown>, person: boolean): Promise<Commanded> {
    const tab = this.#tabs.get(tabId);
    switch (method) {
      case "Security.enable":
      case "Network.enable":
        return { result: {} };
      // Sylo's window never takes the focus: the person's keystrokes stay where they are typing. The driver's own switch of tab is made another way.
      case "Page.bringToFront":
        return { result: {} };
      // Sylo's tabs skip service workers whatever the driver says: the guard turned it on, and the driver can only name it.
      case "Network.setBypassServiceWorker":
        return { params: { bypass: true } };
      // A frame in a process of its own is held before its document runs, whatever the driver says, so the guard can look at it and turn its gate on first
      // (`childAttached`, which lets it run): one of the Sylo app's or its key page's never runs. The driver's sessions are flat, as an extension's must be.
      case "Target.setAutoAttach":
        return { params: { autoAttach: params.autoAttach === true, waitForDebuggerOnStart: true, flatten: true } };
      // One node's own listeners and nothing around it: the read the probe needs, with no depth and no piercing of shadow roots or frames.
      case "DOMDebugger.getEventListeners":
        return { params: { objectId: params.objectId } };
      case "Page.navigateToHistoryEntry":
        await this.#history(tabId, sessionId, params);
        return { params };
      case "Fetch.enable":
      case "Fetch.disable":
        return this.#fetchCommand(tabId, sessionId, method, params);
      case "Page.navigate":
        this.#navigation(String(params.url ?? ""));
        return { params };
      // `scriptToEvaluateOnLoad` would run the caller's script in the page it loads, and `ignoreCache` is no part of the box's reload: neither is carried.
      case "Page.reload":
        this.#navigation(isNeutral(tab?.url ?? "") ? "about:blank" : String(tab?.url));
        return { params: {} };
      // The key gate's scripts (the browser-box spec, rule 70.4) and no others, in the world the driver reads the focus in: the driver puts a script in
      // each document of the tab for the length of a call that types, and takes it out. A page's scripts can't reach that world.
      case ADD_SCRIPT:
        return { params: this.#gateScript(params) };
      case REMOVE_SCRIPT:
        if (typeof params.identifier !== "string") {
          throw new Error(`${method}: no script named`);
        }
        return { params: { identifier: params.identifier } };
      case "DOM.setFileInputFiles":
        return this.#upload(tabId, sessionId, tab, params);
      case "Page.handleJavaScriptDialog":
        return { params: this.#dialog(tab, params) };
      default:
        // The floors are Sylo's: the person's own input, whether or not a call happens to be running, is not refused by them.
        if (this.#calls.size > 0 && !person) {
          await this.#acts(tabId, sessionId, tab, method, params);
        }
        return { params };
    }
  }

  // The commands Sylo acts with, while a call is running: each passes its floor before it reaches Chrome. The person's own input through a view never
  // comes here, whether or not a call is running: it is not Sylo acting.
  async #acts(tabId: number, sessionId: string | undefined, tab: TabState | undefined, method: string, params: Record<string, unknown>): Promise<void> {
    if (method === "Input.insertText") {
      await this.#insertText(tabId, tab, params);
    } else if (method === "Input.dispatchMouseEvent" && params.type === "mousePressed") {
      await this.#press(tabId, sessionId, tab, params);
    } else if (method === "Input.dispatchKeyEvent" && KEY_DOWNS.has(String(params.type))) {
      await this.#key(tabId, sessionId, tab, params);
    } else if (method === "Runtime.callFunctionOn" && String(params.functionDeclaration).includes("this.selectedIndex = index")) {
      await this.#acting(tab);
    }
  }

  // The guard's own pattern is always on, with whatever the driver asked for added to it.
  async #fetchCommand(tabId: number, sessionId: string | undefined, method: string, params: Record<string, unknown>): Promise<Commanded> {
    if (method === "Fetch.disable") {
      await this.fetchPatterns(tabId, sessionId, DRIVER_LAYER, undefined);
      return { result: {} };
    }
    const theirs = Array.isArray(params.patterns) ? (params.patterns as FetchPattern[]) : [{ urlPattern: "*" }];
    this.#setLayer(tabId, sessionId, DRIVER_LAYER, theirs);
    return { params: { ...params, patterns: this.#union(tabId, sessionId) } };
  }

  /**
   * What `layer` wants paused on a session (none takes the layer away). Chrome keeps one set of `Fetch` patterns per session, so the guard's own and
   * every layer's are enabled together.
   */
  async fetchPatterns(tabId: number, sessionId: string | undefined, layer: string, patterns: readonly FetchPattern[] | undefined): Promise<void> {
    this.#setLayer(tabId, sessionId, layer, patterns);
    await this.#options.port.raw(tabId, sessionId, "Fetch.enable", { patterns: this.#union(tabId, sessionId), handleAuthRequests: false });
  }

  /** A first look at every paused request, after the guard's own and before the box's driver: true when the gate dealt with it. */
  setFetchGate(gate: ((event: CdpEvent) => boolean) | undefined): void {
    this.#gate = gate;
  }

  #setLayer(tabId: number, sessionId: string | undefined, layer: string, patterns: readonly FetchPattern[] | undefined): void {
    const key = `${tabId}|${sessionId ?? ""}`;
    const layers = this.#layers.get(key) ?? new Map<string, readonly FetchPattern[]>();
    if (patterns === undefined) {
      layers.delete(layer);
    } else {
      layers.set(layer, patterns);
    }
    if (layers.size === 0) {
      this.#layers.delete(key);
    } else {
      this.#layers.set(key, layers);
    }
  }

  #union(tabId: number, sessionId: string | undefined): FetchPattern[] {
    return [...GATE_PATTERNS, ...[...(this.#layers.get(`${tabId}|${sessionId ?? ""}`)?.values() ?? [])].flat()];
  }

  /** What a command answered, changed where the guard has to: a page's security state is read again whenever the box looks at its frames. */
  async reply(tabId: number, sessionId: string | undefined, method: string, result: unknown, params: Record<string, unknown> = {}): Promise<unknown> {
    if (this.#closed.has(tabId)) {
      throw this.#shut(tabId);
    }
    if (method === "Page.getFrameTree" && sessionId === undefined) {
      await this.#resync(tabId, (result as { frameTree?: { frame?: FrameInfo } }).frameTree?.frame);
      const known = this.#tabs.get(tabId);
      if (known !== undefined) {
        this.#learn(known, undefined, (result as { frameTree?: FrameTreeNode }).frameTree);
      }
    }
    return method === "Accessibility.getFullAXTree" ? this.#shown(tabId, sessionId, params, result) : result;
  }

  // What a frame of a private name (but a payment processor's) holds is not told to the cloud: its place in the page is, with the host it came from.
  async #shown(tabId: number, sessionId: string | undefined, params: Record<string, unknown>, result: unknown): Promise<unknown> {
    const named = typeof params.frameId === "string" ? params.frameId : undefined;
    const frameId = named ?? (sessionId === undefined ? undefined : this.#tabs.get(tabId)?.sessions.get(sessionId));
    const host = frameId === undefined ? undefined : await this.#frameRefusal(tabId, frameId, "read");
    return host === undefined ? result : { nodes: shownInstead(host) };
  }

  // The tab's main frame as far as the guard or the transport knows it.
  #mainOf(tabId: number): string | undefined {
    return this.#tabs.get(tabId)?.mainFrame ?? this.#options.port.mainFrame(tabId);
  }

  // ---- events -----------------------------------------------------------------------------------------------------------------------------

  /** Whether the driver sees an event. The guard reads the rest, and acts on the paused requests itself. */
  event(tabId: number, sessionId: string | undefined, method: string, params: Record<string, unknown>): boolean {
    const tab = this.#tabs.get(tabId);
    if (tab === undefined || this.#closed.has(tabId)) {
      return false;
    }
    if (this.#syloSeen(tabId, method, params)) {
      return false;
    }
    const top = sessionId === undefined;
    switch (method) {
      case "Network.responseReceived":
        this.#answered(tabId, tab, params, top);
        return true;
      case "Page.frameNavigated":
        this.#frameSeen(tab, sessionId, params);
        if (top) {
          this.#committed(tabId, tab, params);
        }
        void this.#committedWhileWaking(tabId, tab, sessionId, params);
        // The view of the tab reads which document a picture shows from it.
        return true;
      case "Page.frameDetached":
        this.#frameSeen(tab, sessionId, params);
        return false;
      // An address that changes with no new document (an app moving to its sign-in step) is the page's address from then on.
      case "Page.navigatedWithinDocument":
        this.#movedWithin(tabId, tab, top, params);
        return false;
      case "Page.frameStartedLoading":
        if (top && this.#isMain(tabId, params.frameId)) {
          this.#state(tabId, "unknown");
        }
        return true;
      case "Page.frameStoppedLoading":
        if (top && this.#isMain(tabId, params.frameId)) {
          void this.#resync(tabId, undefined);
        }
        return true;
      case "Page.javascriptDialogOpening":
        tab.dialog = String(params.type ?? "");
        return true;
      case "Fetch.requestPaused":
        void this.#paused(tabId, sessionId, params);
        return false;
      default:
        return method.startsWith("Target.") || FORWARDED_EVENTS.has(method) || SETTLE_EVENTS.has(method);
    }
  }

  // An event that says a page of the Sylo app or its key page is in the tab, in any frame and any session: a document of one answered or committed, a frame of
  // one joining in a process of its own (`childAttached` holds it, and it never runs), or a page that says it moved there without a new document. Each got
  // past the gate (it came before the guard was on the tab), and the tab is shut before the page is used or the driver hears of it. Answers whether it was shut.
  #syloSeen(tabId: number, method: string, params: Record<string, unknown>): boolean {
    const where = SYLO_EVENTS.get(method);
    if (where === undefined || !this.#isSylo(where.url(params))) {
      return false;
    }
    this.#close(tabId, "ungated_load", where.at);
    return true;
  }

  // A frame whose document commits while the debugger is being put back, after the tree was read: if the gate did not see it answered it loaded while nothing
  // gated it, so it is never known from it, and it is fetched again like those the tree showed.
  async #committedWhileWaking(tabId: number, tab: TabState, sessionId: string | undefined, params: Record<string, unknown>): Promise<void> {
    const frame = params.frame as FrameInfo | undefined;
    if (tab.woken === undefined || frame === undefined || (sessionId === undefined && frame.parentId === undefined)) {
      return;
    }
    if (tab.woken.has(frame.loaderId) || tab.wakeAnswered.has(frame.loaderId) || tab.fetched.has(frame.loaderId)) {
      return;
    }
    tab.unvetted.add(frame.loaderId);
    if (/^https?:/i.test(frame.url)) {
      await this.#fetchUnseen(tabId, tab, sessionId, frame);
    }
  }

  // A frame the browser says has moved (where it is now, and in which session) or gone.
  #frameSeen(tab: TabState, sessionId: string | undefined, params: Record<string, unknown>): void {
    const frame = params.frame as FrameInfo | undefined;
    if (frame !== undefined && typeof frame.id === "string") {
      tab.frames.set(frame.id, {
        url: frame.url,
        parentId: frame.parentId ?? tab.frames.get(frame.id)?.parentId,
        session: sessionId,
        loader: frame.loaderId,
      });
    } else if (typeof params.frameId === "string" && params.reason !== "swap") {
      tab.frames.delete(params.frameId);
    }
  }

  #movedWithin(tabId: number, tab: TabState, top: boolean, params: Record<string, unknown>): void {
    if (top && this.#isMain(tabId, params.frameId) && typeof params.url === "string") {
      tab.url = params.url;
    }
  }

  // ---- hosts and navigations --------------------------------------------------------------------------------------------------------------

  // Whether the top-level navigation to `url` may go ahead: to any public https site, and never to a private network. Refuses outright for the box's own
  // `open` (the error says why); a paused request is failed by the caller.
  #navigation(url: string): void {
    if (url === "about:blank") {
      return;
    }
    const host = httpsHostOf(url);
    if (host === undefined) {
      throw refused("person_active", "host_not_allowed" satisfies Declined);
    }
    if (isPrivateName(host)) {
      throw refused("person_active", "private_address" satisfies Declined);
    }
    if (isSyloHost(host, this.#sylo)) {
      throw refused("person_active", "sylo_origin" satisfies Declined);
    }
  }

  // A request that is turned away is aborted, not failed, so the page the person is on stays as it was. A document in any frame goes to a public https site and never to a private name; whatever the
  // driver asked to see goes on to it, and the rest continues.
  async #paused(tabId: number, sessionId: string | undefined, params: Record<string, unknown>): Promise<void> {
    const port = this.#options.port;
    const requestId = String(params.requestId);
    const request = params.request as { url?: string } | undefined;
    const response = params.responseStatusCode !== undefined || params.responseErrorReason !== undefined;
    if (response && params.resourceType === "Document" && this.#isDownload(params)) {
      this.#options.log("box.chrome", { guard: "download_denied" });
      this.#refusedLoad("download_denied");
      await port.raw(tabId, sessionId, "Fetch.failRequest", { requestId, errorReason: "Aborted" }).catch(() => undefined);
      return;
    }
    try {
      if (!response && params.resourceType === "Document" && !this.#documentAllowed(request?.url ?? "")) {
        this.#refusedLoad("refused_load");
        await port.raw(tabId, sessionId, "Fetch.failRequest", { requestId, errorReason: "Aborted" }).catch(() => undefined);
        return;
      }
    } catch {
      this.#refusedLoad("refused_load");
      await port.raw(tabId, sessionId, "Fetch.failRequest", { requestId, errorReason: "Aborted" }).catch(() => undefined);
      return;
    }
    const event: CdpEvent = { method: "Fetch.requestPaused", params, sessionId: sessionId ?? `tab-${tabId}` };
    // A document's response that only the guard's own pattern paused is let go on here; the driver sees it only if it asked for responses.
    if (response && params.resourceType === "Document" && !this.#wantsResponses(tabId, sessionId)) {
      await port.raw(tabId, sessionId, "Fetch.continueRequest", { requestId }).catch(() => undefined);
      return;
    }
    if (this.#gate?.(event) === true) {
      return;
    }
    if (this.#layers.get(`${tabId}|${sessionId ?? ""}`)?.has(DRIVER_LAYER) === true) {
      port.emit(event);
    } else {
      await port.raw(tabId, sessionId, "Fetch.continueRequest", { requestId }).catch(() => undefined);
    }
  }

  // Whether a document's response is one the browser would save as a file: sent as an attachment, or of a kind no page shows.
  #isDownload(params: Record<string, unknown>): boolean {
    const headers = Array.isArray(params.responseHeaders) ? (params.responseHeaders as { name?: unknown; value?: unknown }[]) : [];
    const header = (name: string): string =>
      String(headers.find((each) => String(each.name).toLowerCase() === name)?.value ?? "")
        .trim()
        .toLowerCase();
    const status = Number(params.responseStatusCode);
    if (header("content-disposition").startsWith("attachment")) {
      return true;
    }
    const type = header("content-type").split(";")[0]?.trim() ?? "";
    return status !== 204 && status !== 205 && type !== "" && !SHOWN_TYPE.test(type);
  }

  // Whether the driver (or a layer above it) asked for the responses of documents, and so is the one to let them go on.
  #wantsResponses(tabId: number, sessionId: string | undefined): boolean {
    const layers = this.#layers.get(`${tabId}|${sessionId ?? ""}`);
    return [...(layers?.values() ?? [])]
      .flat()
      .some((each) => each.requestStage === "Response" && (each.resourceType === undefined || each.resourceType === "Document"));
  }

  // A document goes on to any public https site, in any frame; never to a private name, a page that is not https, or the Sylo app or its key page. A redirect
  // is paused as a request of its own, so one that leads to any of those is turned away as well.
  #documentAllowed(url: string): boolean {
    const host = httpsHostOf(url);
    return host !== undefined && !isPrivateName(host) && !isSyloHost(host, this.#sylo);
  }

  // ---- the page's security state ----------------------------------------------------------------------------------------------------------

  // Whether an answer from this address is shut. Only the development builds' loopback hosts are tolerated, and only for a private address: an answer with
  // no address is shut wherever it is from.
  #shuts(where: "public" | "private" | "unknown", host: string): boolean {
    return where !== "public" && !(where === "private" && this.#options.loopbackHosts?.has(host) === true);
  }

  #answered(tabId: number, tab: TabState, params: Record<string, unknown>, top: boolean): void {
    const response = params.response as { securityState?: string; url?: string; fromDiskCache?: boolean; fromPrefetchCache?: boolean } | undefined;
    const remote = (params.response as Record<string, unknown> | undefined)?.[REMOTE_ADDRESS];
    if (params.type !== "Document") {
      return;
    }
    if (tab.woken !== undefined && typeof params.loaderId === "string") {
      tab.wakeAnswered.add(params.loaderId);
    }
    const host = httpsHostOf(response?.url ?? "") ?? "";
    // A document of any frame that came from the person's own network is closed before anything is read from it, whatever name it has. So is one with
    // no address that the cache did not serve (a service worker's answer): it could have come from anywhere.
    const where = addressVerdict(remote, { cache: response?.fromDiskCache === true || response?.fromPrefetchCache === true });
    if (host !== "" && this.#shuts(where, host)) {
      this.#close(tabId, where === "private" ? "private_answer" : "unknown_answer");
      return;
    }
    if (!top || !this.#isMain(tabId, params.frameId) || typeof params.loaderId !== "string") {
      return;
    }
    tab.answered.set(params.loaderId, response?.securityState ?? "unknown");
    while (tab.answered.size > MAX_ANSWERED) {
      tab.answered.delete(tab.answered.keys().next().value as string);
    }
  }

  // A main-frame document is judged at its commit: it must be https at a public name, and the guard must have seen it answered (so its remote address was
  // checked). A page the guard did not see answered, because the answer came before the guard was on the tab, is loaded again through the gate; a private or
  // non-https one is shut.
  async #vet(tabId: number, url: string, seen: boolean, at: string): Promise<void> {
    if (isNeutral(url)) {
      return;
    }
    const host = httpsHostOf(url);
    if (host === undefined || isPrivateName(host) || isSyloHost(host, this.#sylo)) {
      if (this.#tabs.has(tabId)) {
        this.#close(tabId, "ungated_load", `${at}_host`);
      }
      return;
    }
    if (!seen) {
      await this.#again(tabId, at);
    }
  }

  // A page the guard did not see answered is fetched again through the gate, as a plain GET. Never with `Page.reload`: that sends a form's POST again
  // with no "Confirm form resubmission" prompt. A page that came from a form (or whose way in can't be told) is shut instead.
  async #again(tabId: number, at: string): Promise<void> {
    const tab = this.#tabs.get(tabId);
    if (tab === undefined) {
      return;
    }
    if (tab.reloads >= MAX_RELOADS) {
      this.#close(tabId, "ungated_load", `${at}_unseen`);
      return;
    }
    if (tab.loadingAtPark && at === "attach") {
      this.#close(tabId, "ungated_load", "wake_loading");
      return;
    }
    tab.reloads += 1;
    const entry = await this.#entry(tabId);
    // A debugger let go of meanwhile left the tab to what it knew before: nothing of this fetch is acted on, or shut for.
    if (this.#tabs.get(tabId) !== tab) {
      return;
    }
    if (entry === undefined || !GET_TRANSITIONS.has(entry.transitionType ?? "") || isNeutral(entry.url ?? "")) {
      this.#close(tabId, "ungated_load", `${at}_form`);
      return;
    }
    this.#options.log("box.chrome", { guard: "again", at });
    const fetched = await this.#options.port.raw(tabId, undefined, "Page.navigate", { url: entry.url, transitionType: "link" }).catch(() => undefined);
    // A fetch that put no new document in the page's place (a 204, an aborted load, the gate's own refusal of a download) leaves the unseen one: shut.
    if (this.#tabs.get(tabId) === tab && !replaced(fetched)) {
      this.#close(tabId, "ungated_load", `${at}_again`);
    }
  }

  // The tab's current history entry: its address and how the tab came to it.
  async #entry(tabId: number): Promise<{ url?: string; transitionType?: string } | undefined> {
    const history = (await this.#options.port.raw(tabId, undefined, "Page.getNavigationHistory").catch(() => undefined)) as
      | { currentIndex?: number; entries?: { url?: string; transitionType?: string }[] }
      | undefined;
    return history?.entries?.[history.currentIndex ?? -1];
  }

  // A step through the tab's history lands on a page the gate never saw asked for: its address is judged like a navigation to it.
  async #history(tabId: number, sessionId: string | undefined, params: Record<string, unknown>): Promise<void> {
    const read = (await this.#options.port.raw(tabId, sessionId, "Page.getNavigationHistory").catch(() => undefined)) as
      | { entries?: { id?: number; url?: string }[] }
      | undefined;
    const entry = read?.entries?.find((each) => each.id === params.entryId);
    if (entry?.url === undefined) {
      throw refused("person_active", "host_not_allowed" satisfies Declined);
    }
    if (!isNeutral(entry.url)) {
      this.#navigation(entry.url);
    }
  }

  // The state of a document counts once that document is the page: a response that never committed (a 204, a download) leaves the page it was.
  #committed(tabId: number, tab: TabState, params: Record<string, unknown>): void {
    const frame = params.frame as FrameInfo | undefined;
    if (frame === undefined || frame.parentId !== undefined) {
      return;
    }
    // A main-frame document is the page only if the guard saw it answered (so its address was checked) and it is https at a public name. A page it did not
    // see answered (a pop-up answered before the guard was on, a restore from the back-forward cache) is loaded again through the gate, and shut if that fails.
    const seen = tab.answered.has(frame.loaderId) || (tab.committed.has(frame.loaderId) && !tab.unvetted.has(frame.loaderId));
    // A document the gate did not see answered is not known from this commit: parked before the fetch again has put another in its place, it is fetched again
    // when the debugger comes back.
    if (!seen) {
      tab.unvetted.add(frame.loaderId);
    }
    void this.#vet(tabId, frame.url, seen, "commit");
    // In the tab's own session a frame with no parent is the main frame, whatever the box has named it.
    tab.mainFrame = frame.id;
    tab.url = frame.url;
    tab.loader = frame.loaderId;
    tab.world = undefined;
    const state = tab.answered.get(frame.loaderId) ?? tab.committed.get(frame.loaderId) ?? "unknown";
    tab.answered.delete(frame.loaderId);
    tab.committed.set(frame.loaderId, state);
    while (tab.committed.size > MAX_ANSWERED) {
      const oldest = tab.committed.keys().next().value as string;
      tab.committed.delete(oldest);
      tab.unvetted.delete(oldest);
    }
    this.#state(tabId, state);
  }

  // The page's state, now: the committed document's own, and only when the document says it is a secure context of the origin Chrome reports.
  async #resync(tabId: number, known: FrameInfo | undefined): Promise<void> {
    const tab = this.#tabs.get(tabId);
    if (tab === undefined) {
      return;
    }
    const frame =
      known ??
      ((await this.#options.port.raw(tabId, undefined, "Page.getFrameTree").catch(() => undefined)) as { frameTree?: { frame?: FrameInfo } } | undefined)
        ?.frameTree?.frame;
    if (frame === undefined) {
      this.#state(tabId, "unknown");
      return;
    }
    tab.mainFrame = frame.id;
    tab.url = frame.url;
    tab.loader = frame.loaderId;
    let state = tab.committed.get(frame.loaderId) ?? "unknown";
    if (state === "secure" && !(await this.#secureContext(tabId, tab, frame))) {
      state = "unknown";
    }
    this.#state(tabId, state);
  }

  async #secureContext(tabId: number, tab: TabState, frame: FrameInfo): Promise<boolean> {
    if (tab.world?.loader === frame.loaderId) {
      return tab.world.secure;
    }
    const check = async (): Promise<boolean | undefined> => {
      const made = (await this.#options.port
        .raw(tabId, undefined, "Page.createIsolatedWorld", { frameId: frame.id, worldName: "sylo-guard" })
        .catch(() => undefined)) as { executionContextId?: number } | undefined;
      if (made?.executionContextId === undefined) {
        return undefined;
      }
      const read = (await this.#options.port
        .raw(tabId, undefined, "Runtime.evaluate", {
          contextId: made.executionContextId,
          expression: "[isSecureContext, location.origin]",
          returnByValue: true,
        })
        .catch(() => undefined)) as { result?: { value?: unknown } } | undefined;
      const value = read?.result?.value;
      const secure = Array.isArray(value) && value[0] === true && value[1] === frame.securityOrigin && frame.url.startsWith(`${String(value[1])}/`);
      tab.world = { loader: frame.loaderId, contextId: made.executionContextId, secure };
      return secure;
    };
    return (await check()) === true;
  }

  #state(tabId: number, securityState: string): void {
    this.#options.port.emit({
      method: "Security.visibleSecurityStateChanged",
      params: { visibleSecurityState: { securityState, certificateSecurityState: {} } },
      sessionId: `tab-${tabId}`,
    });
  }

  // Sylo acts on a page of any public https site, never on a private name. An identity or consent page is the edge's to judge before a call comes here.
  async #acting(tab: TabState | undefined): Promise<void> {
    if (tab === undefined || this.#calls.size === 0) {
      return;
    }
    const host = httpsHostOf(tab.url);
    if (host !== undefined && isPrivateName(host)) {
      throw refused("person_active", "host_not_allowed" satisfies Declined);
    }
    if (host !== undefined && isSyloHost(host, this.#sylo)) {
      throw refused("person_active", "sylo_origin" satisfies Declined);
    }
  }

  // How much the form around a pressed control holds that the browser filled in: in the page's own world, and for a control in an embedded page in that
  // page's own, which the page around it can't be read into.
  async #filledAround(tabId: number, sessionId: string | undefined, facts: HitFacts | undefined): Promise<number> {
    let filled = facts?.node === undefined ? 0 : await this.#filledForm(tabId, sessionId, facts.node);
    if (facts?.frame === true && facts.frameId !== undefined) {
      filled = Math.max(filled, await this.#filledFrame(tabId, facts.frameId, 1));
    } else if (sessionId === undefined && facts?.frameId !== undefined && facts.frameId !== this.#mainOf(tabId)) {
      // A control inside an embedded page of the page's own process: a page that can't be read counts as one that holds a login.
      filled = Math.max(filled, await this.#filledFrame(tabId, facts.frameId, LOGIN_FILLED));
    }
    return filled;
  }

  async #insertText(tabId: number, tab: TabState | undefined, params: Record<string, unknown>): Promise<void> {
    if (!textAllowed(String(params.text ?? ""))) {
      throw refused("person_active", "text_refused" satisfies Declined);
    }
    await this.#acting(tab);
    await this.#focusAllowed(tabId, tab, "type");
  }

  async #press(tabId: number, sessionId: string | undefined, tab: TabState | undefined, params: Record<string, unknown>): Promise<void> {
    await this.#acting(tab);
    const facts = await this.#hit(tabId, sessionId, Number(params.x), Number(params.y));
    // A control inside a frame of a private name is not pressed.
    await this.#refuseFrame(tabId, facts?.frameId, "act");
    // Whatever the control is called, a form the browser filled in is looked at: a login it filled is the person's to send, not Sylo's.
    const filled = await this.#filledAround(tabId, sessionId, facts);
    if (filled === LOGIN_FILLED || (this.#running("checkout_submit") && filled > 0)) {
      // A saved password goes out only when the person sends it themselves; so does a checkout's form that holds what the browser filled in.
      throw refused("person_active", "hand_over" satisfies Declined);
    }
  }

  // ---- frames -----------------------------------------------------------------------------------------------------------------------------

  // Whether a frame's content may be used the way `use` says: undefined when it may, else the host to name. A frame is used when its
  // site is public, and so is every frame around it up to the page. The top document is judged on its own.
  async #frameRefusal(tabId: number, frameId: string, use: FrameUse): Promise<string | undefined> {
    const tab = this.#tabs.get(tabId);
    if (tab === undefined) {
      return undefined;
    }
    let at: string | undefined = frameId;
    for (let depth = 0; at !== undefined && depth < MAX_FRAME_DEPTH; depth++) {
      if (this.#isMain(tabId, at)) {
        return undefined;
      }
      const frame: FrameRecord | undefined = tab.frames.get(at);
      if (frame === undefined) {
        return "another site";
      }
      const host = frameHostOf(frame.url);
      if (host === undefined) {
        return "another site";
      }
      if (host !== INHERITED && !(await this.#frameHeld(host, frame.url, use))) {
        return host;
      }
      at = frame.parentId;
    }
    return undefined;
  }

  // A frame of any public site, except a payment processor's: that is read to find the card field, and typed into only by a payment's own start. It is
  // never pressed and given no file, so a card is only ever entered the way a verified purchase enters it.
  async #frameHeld(host: string, url: string, use: FrameUse): Promise<boolean> {
    if (recogniserForFrame(originOf(url) ?? "") !== undefined) {
      return use === "read" || (use === "type" && this.#running("pay_start"));
    }
    return !isPrivateName(host) && !isSyloHost(host, this.#sylo);
  }

  async #refuseFrame(tabId: number, frameId: string | undefined, use: FrameUse, sessionId?: string): Promise<void> {
    const tab = this.#tabs.get(tabId);
    const frame = frameId ?? (sessionId === undefined ? undefined : tab?.sessions.get(sessionId));
    if (frame !== undefined && (await this.#frameRefusal(tabId, frame, use)) !== undefined) {
      throw refused("person_active", "frame_not_allowed" satisfies Declined);
    }
  }

  // Where the focus is, down through the frames of the page that hold it, and whether every one of them may be used as `use` says. A focus that can't be
  // found is refused.
  async #focusAllowed(tabId: number, tab: TabState | undefined, use: FrameUse): Promise<FocusAt | undefined> {
    if (tab === undefined) {
      return undefined;
    }
    const at = await this.#focusedFrame(tabId, tab);
    if (at === undefined) {
      throw refused("person_active", "frame_not_allowed" satisfies Declined);
    }
    for (const frame of at.chain) {
      if ((await this.#frameRefusal(tabId, frame, use)) !== undefined) {
        throw refused("person_active", "frame_not_allowed" satisfies Declined);
      }
    }
    return at;
  }

  // The innermost frame that holds the focus: each frame is asked, in a script world of the guard's own, for the embedded page that has it (one it can
  // see into is followed by the script itself), and that page's session is asked next.
  async #focusedFrame(tabId: number, tab: TabState): Promise<FocusAt | undefined> {
    let frameId = this.#mainOf(tabId);
    let session: string | undefined;
    const chain: string[] = [];
    for (let depth = 0; frameId !== undefined && depth < MAX_FRAME_DEPTH; depth++) {
      chain.push(frameId);
      const inside = await this.#activeFrame(tabId, session, frameId);
      if (inside === "none") {
        return { frameId, session, chain };
      }
      if (inside === undefined) {
        return undefined;
      }
      session = tab.frames.has(inside) ? tab.frames.get(inside)?.session : session;
      frameId = inside;
    }
    return undefined;
  }

  // The frame that the embedded page holding the focus in `frameId` is (a page it can't see into), "none" when the focus is in the document itself, and
  // undefined when that can't be told.
  async #activeFrame(tabId: number, session: string | undefined, frameId: string): Promise<string | undefined> {
    const raw = this.#options.port.raw;
    const made = (await raw(tabId, session, "Page.createIsolatedWorld", { frameId, worldName: "sylo-guard-focus" }).catch(() => undefined)) as
      | { executionContextId?: number }
      | undefined;
    if (made?.executionContextId === undefined) {
      return undefined;
    }
    const found = (await raw(tabId, session, "Runtime.evaluate", { contextId: made.executionContextId, expression: ACTIVE_FRAME_SCRIPT }).catch(
      () => undefined,
    )) as { result?: { subtype?: string; value?: unknown; objectId?: string }; exceptionDetails?: unknown } | undefined;
    const result = found?.result;
    if (result === undefined || found?.exceptionDetails !== undefined) {
      return undefined;
    }
    if (result.subtype === "null" || result.value === null) {
      return "none";
    }
    if (typeof result.objectId !== "string") {
      return undefined;
    }
    const described = (await raw(tabId, session, "DOM.describeNode", { objectId: result.objectId }).catch(() => undefined)) as
      | { node?: { frameId?: string; contentDocument?: { frameId?: string } } }
      | undefined;
    await raw(tabId, session, "Runtime.releaseObject", { objectId: result.objectId }).catch(() => undefined);
    return described?.node?.contentDocument?.frameId ?? described?.node?.frameId;
  }

  // The frame a node of a session is in. A node of a frame's own session is in that session's frame; any other is in the page's process, and the frame
  // is the one whose document holds it, which a script world of the guard's own in each frame says.
  async #nodeFrame(tabId: number, sessionId: string | undefined, backendNodeId: number): Promise<string | undefined> {
    const tab = this.#tabs.get(tabId);
    if (tab === undefined) {
      return undefined;
    }
    if (sessionId !== undefined) {
      return tab.sessions.get(sessionId);
    }
    const raw = this.#options.port.raw;
    for (const [frameId, frame] of tab.frames) {
      if (frame.session !== undefined || this.#isMain(tabId, frameId)) {
        continue;
      }
      const made = (await raw(tabId, undefined, "Page.createIsolatedWorld", { frameId, worldName: "sylo-guard-node" }).catch(() => undefined)) as
        | { executionContextId?: number }
        | undefined;
      if (made?.executionContextId === undefined) {
        continue;
      }
      const resolved = (await raw(tabId, undefined, "DOM.resolveNode", { backendNodeId, executionContextId: made.executionContextId }).catch(
        () => undefined,
      )) as { object?: { objectId?: string } } | undefined;
      const objectId = resolved?.object?.objectId;
      if (objectId === undefined) {
        continue;
      }
      const inside = (await raw(tabId, undefined, "Runtime.callFunctionOn", {
        objectId,
        functionDeclaration: "function () { return this.ownerDocument === document; }",
        returnByValue: true,
      }).catch(() => undefined)) as { result?: { value?: unknown } } | undefined;
      await raw(tabId, undefined, "Runtime.releaseObject", { objectId }).catch(() => undefined);
      if (inside?.result?.value === true) {
        return frameId;
      }
    }
    return this.#mainOf(tabId);
  }

  // How much a whole frame's document holds that the browser filled in (see FILLED_SCAN), read in the frame's own session; `unreadable` when it can't be.
  async #filledFrame(tabId: number, frameId: string, unreadable: number): Promise<number> {
    const raw = this.#options.port.raw;
    const session = this.#tabs.get(tabId)?.frames.get(frameId)?.session;
    const made = (await raw(tabId, session, "Page.createIsolatedWorld", { frameId, worldName: "sylo-guard-form" }).catch(() => undefined)) as
      | { executionContextId?: number }
      | undefined;
    if (made?.executionContextId === undefined) {
      return unreadable;
    }
    const read = (await raw(tabId, session, "Runtime.evaluate", {
      contextId: made.executionContextId,
      expression: `(${FILLED_SCAN})(document)`,
      returnByValue: true,
    }).catch(() => undefined)) as { result?: { value?: unknown } } | undefined;
    return read?.result?.value === undefined ? unreadable : filledLevel(read.result.value);
  }

  // Whether Enter or Space would send a login the browser filled in: in the page, as the focus script read it; in an embedded page, as a scan of that page's
  // own document reads it, and a page that can't be read counts as one that holds a login.
  async #sendsLogin(tabId: number, pressed: { key: string; code: unknown }, facts: Facts | undefined, at: FocusAt | undefined): Promise<boolean> {
    if (!sendsForm(pressed.key, pressed.code, facts?.text)) {
      return false;
    }
    if (at !== undefined && at.frameId !== this.#mainOf(tabId)) {
      return (await this.#filledFrame(tabId, at.frameId, LOGIN_FILLED)) === LOGIN_FILLED;
    }
    return facts?.opaque === true || filledLevel(facts?.filled ?? 0) === LOGIN_FILLED;
  }

  // The context of a script world of the guard's own in a session's main frame: what runs there is the guard's, not the page's, whatever the page
  // has replaced in its own world.
  async #isolated(tabId: number, sessionId: string | undefined, name: string, frame?: string): Promise<number | undefined> {
    const raw = this.#options.port.raw;
    const tree =
      frame === undefined
        ? ((await raw(tabId, sessionId, "Page.getFrameTree").catch(() => undefined)) as { frameTree?: { frame?: FrameInfo } } | undefined)
        : undefined;
    const frameId = frame ?? tree?.frameTree?.frame?.id;
    if (frameId === undefined) {
      return undefined;
    }
    const made = (await raw(tabId, sessionId, "Page.createIsolatedWorld", { frameId, worldName: name }).catch(() => undefined)) as
      | { executionContextId?: number }
      | undefined;
    return made?.executionContextId;
  }

  // How much the form a control is in holds that the browser filled in itself, or a password already typed, which a click would send on: nothing
  // (0), a field (1), a login (2). A node that can't be read counts as a field.
  async #filledForm(tabId: number, sessionId: string | undefined, backendNodeId: number): Promise<number> {
    const raw = this.#options.port.raw;
    const context = await this.#isolated(tabId, sessionId, "sylo-guard-form");
    if (context === undefined) {
      return 1;
    }
    const resolved = (await raw(tabId, sessionId, "DOM.resolveNode", { backendNodeId, executionContextId: context }).catch(() => undefined)) as
      | { object?: { objectId?: string } }
      | undefined;
    const objectId = resolved?.object?.objectId;
    if (objectId === undefined) {
      return 1;
    }
    const read = (await raw(tabId, sessionId, "Runtime.callFunctionOn", { objectId, functionDeclaration: FILLED_FORM_SCRIPT, returnByValue: true }).catch(
      () => undefined,
    )) as { result?: { value?: unknown } } | undefined;
    await raw(tabId, sessionId, "Runtime.releaseObject", { objectId }).catch(() => undefined);
    return filledLevel(read?.result?.value);
  }

  // The element under a point: its node, and the embedded page it holds when it is a frame.
  async #hit(tabId: number, sessionId: string | undefined, x: number, y: number): Promise<HitFacts | undefined> {
    const raw = this.#options.port.raw;
    const located = (await raw(tabId, sessionId, "DOM.getNodeForLocation", { x: Math.round(x), y: Math.round(y), [SHADOW_FLAG]: false }).catch(
      () => undefined,
    )) as { backendNodeId?: number; frameId?: string } | undefined;
    if (located?.backendNodeId === undefined) {
      return undefined;
    }
    const described = (await raw(tabId, sessionId, "DOM.describeNode", { backendNodeId: located.backendNodeId }).catch(() => undefined)) as
      | { node?: { nodeName?: string; attributes?: string[]; frameId?: string; contentDocument?: { frameId?: string } } }
      | undefined;
    if (described?.node === undefined) {
      return undefined;
    }
    const isFrame = FRAME_ELEMENTS.has(String(described.node.nodeName).toUpperCase());
    // The frame the point lands in: for the element that holds an embedded page, that page.
    const frameId = isFrame ? (described.node.contentDocument?.frameId ?? described.node.frameId) : located.frameId;
    return { frame: isFrame, node: located.backendNodeId, ...(frameId === undefined ? {} : { frameId }) };
  }

  async #focusFacts(tabId: number, sessionId: string | undefined, tab: TabState | undefined): Promise<Facts | undefined> {
    const frame = (await this.#options.port.raw(tabId, undefined, "Page.getFrameTree").catch(() => undefined)) as
      | { frameTree?: { frame?: FrameInfo } }
      | undefined;
    const main = frame?.frameTree?.frame;
    if (main === undefined || sessionId !== undefined) {
      return undefined;
    }
    const made = (await this.#options.port
      .raw(tabId, undefined, "Page.createIsolatedWorld", { frameId: main.id, worldName: "sylo-guard-focus" })
      .catch(() => undefined)) as { executionContextId?: number } | undefined;
    if (made?.executionContextId === undefined) {
      return undefined;
    }
    void tab;
    const read = (await this.#options.port
      .raw(tabId, undefined, "Runtime.evaluate", { contextId: made.executionContextId, expression: FOCUS_SCRIPT, returnByValue: true })
      .catch(() => undefined)) as { result?: { value?: Facts } } | undefined;
    const value = read?.result?.value;
    return value !== undefined && typeof value === "object" && typeof value.text === "boolean" ? value : undefined;
  }

  async #key(tabId: number, sessionId: string | undefined, tab: TabState | undefined, params: Record<string, unknown>): Promise<void> {
    const key = this.#keyTyped(params);
    if (params.type === "char") {
      return;
    }
    // Typing letters, Tab or Backspace is acting as much as a click is: a private name is refused.
    await this.#acting(tab);
    // Every key that does something goes through the frame check, those that move the focus too: Tab can carry it into a frame of a private name.
    const frame = MODIFIER_KEYS.has(key) ? undefined : await this.#focusAllowed(tabId, tab, "type");
    const facts = await this.#focusFacts(tabId, sessionId, tab);
    const verdict = keyVerdict({
      key,
      modifiers: Number(params.modifiers ?? 0),
      commands: Array.isArray(params.commands) ? params.commands : undefined,
    });
    if (verdict.kind === "refuse") {
      throw refused("person_active", verdict.why);
    }
    // Enter, and Space off a text field, send the form the focus is in: a login the browser filled is the person's to send. A frame that can't be read
    // counts as one that holds a login.
    if (await this.#sendsLogin(tabId, { key, code: params.code }, facts, frame)) {
      throw refused("person_active", "hand_over" satisfies Declined);
    }
  }

  // The key a press names; the text it types holds no control character (Return is the one key whose text is a line break).
  #keyTyped(params: Record<string, unknown>): string {
    const text = typeof params.text === "string" ? params.text : "";
    const key = String(params.key ?? text);
    if ((params.type === "char" || (text !== "" && key !== "Enter")) && !textAllowed(text)) {
      throw refused("person_active", "key_refused" satisfies Declined);
    }
    return key;
  }

  async #upload(tabId: number, sessionId: string | undefined, tab: TabState | undefined, params: Record<string, unknown>): Promise<Commanded> {
    const files = Array.isArray(params.files) ? params.files : [];
    // Only files staged in memory, each once: a token stands where the box would have a path, and nothing of the person's disk is ever named.
    const staged = files.map((file) => (typeof file === "string" ? this.#uploads.get(file) : undefined));
    if (staged.length === 0 || new Set(files).size !== files.length || staged.some((each) => each === undefined)) {
      throw new Error("DOM.setFileInputFiles: a local file path is not allowed");
    }
    await this.#acting(tab);
    const raw = this.#options.port.raw;
    if (staged.some((each) => (each?.bytes.length ?? 0) > MAX_UPLOAD_BYTES)) {
      throw new Error("DOM.setFileInputFiles: the file is too large");
    }
    const backendNodeId = await this.#fieldNode(tabId, sessionId, params);
    const frame = backendNodeId === undefined ? undefined : await this.#nodeFrame(tabId, sessionId, backendNodeId);
    // A field in an embedded page of a private name is not given a file.
    await this.#refuseFrame(tabId, frame, "act", sessionId);
    // The field is taken up in a world of the guard's own for its frame, so the page's replacements of what a script calls don't reach the files' bytes.
    const context = await this.#isolated(tabId, sessionId, "sylo-guard-upload", frame);
    const own =
      backendNodeId === undefined || context === undefined
        ? undefined
        : ((await raw(tabId, sessionId, "DOM.resolveNode", { backendNodeId, executionContextId: context }).catch(() => undefined)) as
            | { object?: { objectId?: string } }
            | undefined);
    const resolved =
      own?.object?.objectId !== undefined || backendNodeId === undefined
        ? own
        : ((await raw(tabId, sessionId, "DOM.resolveNode", { backendNodeId }).catch(() => undefined)) as { object?: { objectId?: string } } | undefined);
    const objectId = resolved?.object?.objectId ?? (typeof params.objectId === "string" ? params.objectId : undefined);
    if (objectId === undefined) {
      throw new Error("DOM.setFileInputFiles: no field");
    }
    const given = staged.flatMap((each) => (each === undefined ? [] : [each]));
    await this.#give(tabId, sessionId, objectId, given, own?.object?.objectId !== undefined);
    await raw(tabId, sessionId, "Runtime.releaseObject", { objectId }).catch(() => undefined);
    return { result: {} };
  }

  // The files made in the page from the bytes in memory, as a person's choice would give them: nothing is written to the person's disk. In the guard's own
  // world one command carries each file; where the field is only in the page's world, every file goes in one command, which keeps nothing between commands.
  async #give(tabId: number, sessionId: string | undefined, objectId: string, files: readonly Staged[], own: boolean): Promise<void> {
    const raw = this.#options.port.raw;
    const values = (each: Staged): { value: string }[] => [{ value: toBase64(each.bytes) }, { value: each.name }, { value: mimeOf(each.name) }];
    if (!own) {
      await raw(tabId, sessionId, "Runtime.callFunctionOn", {
        objectId,
        functionDeclaration: UPLOAD_ALL_SCRIPT,
        arguments: files.flatMap(values),
        returnByValue: true,
      });
      return;
    }
    for (const [at, each] of files.entries()) {
      const ends = [{ value: at === 0 }, { value: at === files.length - 1 }];
      await raw(tabId, sessionId, "Runtime.callFunctionOn", {
        objectId,
        functionDeclaration: UPLOAD_PART_SCRIPT,
        arguments: [...values(each), ...ends],
        returnByValue: true,
      });
    }
  }

  // The node a file is for, as the command names it.
  async #fieldNode(tabId: number, sessionId: string | undefined, params: Record<string, unknown>): Promise<number | undefined> {
    if (typeof params.backendNodeId === "number") {
      return params.backendNodeId;
    }
    if (typeof params.objectId !== "string") {
      return undefined;
    }
    const described = (await this.#options.port.raw(tabId, sessionId, "DOM.describeNode", { objectId: params.objectId }).catch(() => undefined)) as
      | { node?: { backendNodeId?: number } }
      | undefined;
    return described?.node?.backendNodeId;
  }

  // A page's dialog: leaving the page is accepted during a call; a confirm or a prompt is never accepted.
  #dialog(tab: TabState | undefined, params: Record<string, unknown>): Record<string, unknown> {
    const type = tab?.dialog;
    if (tab !== undefined) {
      tab.dialog = undefined;
    }
    if (params.accept !== true || type === "alert") {
      return params;
    }
    if (type !== "beforeunload" || this.#calls.size === 0) {
      // Only a call that is running leaves a page: a page that asks to be left outside one is answered No.
      return { ...params, accept: false };
    }
    return params;
  }
}

/** Where the focus is: the innermost frame, its session (none: the tab's own), and every frame down to it. */
interface FocusAt {
  readonly frameId: string;
  readonly session: string | undefined;
  readonly chain: readonly string[];
}

// The commands that act on a page as a person would: a press, a key, text, a choice in a list, a file given to a field.
function isActing(method: string, params: Record<string, unknown>): boolean {
  return (
    method === "Input.dispatchMouseEvent" ||
    method === "Input.dispatchKeyEvent" ||
    method === "Input.insertText" ||
    method === "DOM.setFileInputFiles" ||
    (method === "Runtime.callFunctionOn" && String(params.functionDeclaration).includes("this.selectedIndex = index"))
  );
}

// The host a frame's address names: its own for a page of https, the creator's for a blob, INHERITED for a blank page or a document its parent wrote,
// and nothing for any other kind of address.
function frameHostOf(url: string): string | undefined {
  if (url === "" || url === "about:blank" || url === "about:srcdoc") {
    return INHERITED;
  }
  return httpsHostOf(url.startsWith("blob:") ? url.slice("blob:".length) : url);
}

/** The accessibility tree that stands in for a frame whose content is not told: one line naming the host. */
function shownInstead(host: string): unknown[] {
  const named = /^[a-z0-9.-]{1,253}$/.test(host) ? host : "another site";
  return [
    { nodeId: "1", ignored: false, role: { type: "role", value: "RootWebArea" }, name: { type: "computedString", value: "" }, childIds: ["2"] },
    {
      nodeId: "2",
      ignored: false,
      parentId: "1",
      role: { type: "role", value: "StaticText" },
      name: { type: "computedString", value: `A frame from ${named} is not shown: it is not a site your Sylo may use.` },
    },
  ];
}

// The origin of a page's address, or nothing for an address that has none.
function originOf(url: string): string | undefined {
  try {
    const { origin } = new URL(url);
    return origin === "null" ? undefined : origin;
  } catch {
    return undefined;
  }
}

interface FrameTreeNode {
  readonly frame?: FrameInfo;
  readonly childFrames?: readonly FrameTreeNode[];
}

interface FrameInfo {
  readonly id: string;
  readonly parentId?: string;
  readonly loaderId: string;
  readonly url: string;
  readonly securityOrigin: string;
}

const MIME: Readonly<Record<string, string>> = {
  pdf: "application/pdf",
  txt: "text/plain",
  csv: "text/csv",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  json: "application/json",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

function mimeOf(name: string): string {
  return MIME[name.split(".").pop()?.toLowerCase() ?? ""] ?? "application/octet-stream";
}

/** Base64 of bytes without spreading them into one call, which throws on a file of more than about a hundred kilobytes. */
export function toBase64(bytes: Uint8Array): string {
  let text = "";
  for (let at = 0; at < bytes.length; at += 0x8000) {
    text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  }
  return btoa(text);
}
