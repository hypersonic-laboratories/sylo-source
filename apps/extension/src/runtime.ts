// What the extension runs, op by op: the box's ops (the browser-box spec) in the person's own Chrome, through the box's own driver over
// `chrome.debugger`. The ops, their checks, the observation, the secret-class fields, the look's blackout and the fill are the box's code; what differs is
// where files go: an upload is built in the page from bytes held in memory. Downloads are not carried out: a page's download is the person's own.
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import {
  boxLineOf,
  boxWindowLineOps,
  classifyBoxOp,
  coverPoint,
  DOWNLOAD_MINOR,
  EXTRACT_MINOR,
  FILL_MINOR,
  HARD_WIDGETS_MINOR,
  IDENTIFIER_STEP_MINOR,
  POINTER_MINOR,
  pageActingOps,
  WHOLE_PAGE_MINOR,
  WINDOW_MINOR,
  windowOps,
} from "@sylo/protocol/box/ops";
import { readHeads } from "@sylo/protocol/box/pay-heads";
import { registrableDomain } from "@sylo/protocol/box/registrable-domain";
import { isOrigin } from "@sylo/protocol/origin";
import type { CheckoutPlace as CheckoutPlaceRead } from "../../browser/src/broker/browser.ts";
import { ACTS_IN_PAGE, BrowserDriver, type FillPlace } from "../../browser/src/broker/browser.ts";
import { type BoxOps, type BrokerLog, CallEnded, failed, type RunningCall, refused } from "../../browser/src/broker/calls.ts";
import type { CdpClient } from "../../browser/src/broker/cdp.ts";
import { Filler, type FillerCore } from "../../browser/src/broker/filler.ts";
import { HeldFiles } from "../../browser/src/broker/held-files.ts";
import { KeptLooks } from "../../browser/src/broker/kept-looks.ts";
import { PAY_OPS, PayOps, type PendingPay } from "../../browser/src/broker/pay-ops.ts";
import { uploadName } from "../../browser/src/broker/upload-name.ts";
import { filledValues } from "../../browser/src/broker/wipe.ts";
import type { DebuggerCdp } from "./debugger-cdp.ts";
import { type AskHost, chromeAsk, wakeOf } from "./machine.ts";
import type { PayApprovals } from "./pay-approval.ts";
import { uploadTooLarge } from "./policy.ts";
import { SeenCalls } from "./seen.ts";
import type { ScreencastViews } from "./views.ts";

/** The task's page ops that never open a tab: one of these may be left to run in another window beside a hand-over, as no tab of its can land in a window the person reaches (rule 51). */
const OPENS_NO_TAB: ReadonlySet<string> = new Set(["type", "select", "scroll"]);

/** The box's ops this extension runs, by the box's own code; a payment's (`pay_*`) only where it can check the phone's approval itself. Not the downloads (rule 140 of
 * the commands spec), `read` (rule 64's context of its own, which a debugger on their tabs can't make), `keep` (rule 191), or the box's own logins and neko views. */
export const EXTENSION_OPS: readonly string[] = [
  "open",
  "observe",
  "extract",
  "click",
  "hover",
  "click_at",
  "drag",
  "look",
  "look_part",
  "type",
  "select",
  "press",
  "scroll",
  "back",
  "forward",
  "reload",
  "tabs_list",
  "tabs_switch",
  "tabs_new",
  "tabs_close",
  "wait",
  "window_new",
  "window_close",
  "health",
  "fill_offer",
  "fill",
  "fill_end",
  "open_signin_link",
  "upload",
  ...PAY_OPS.filter((op) => op === "checkout_read" || op === "checkout_submit"),
  "view_open",
  "view_control",
  "view_close",
];
/** The refusals that can be a tab the guard shut: a name no tab has any more, a ref of a page that is gone. */
const STATED_REFUSALS: ReadonlySet<string> = new Set(["not_found", "stale_ref", "changed", "obscured"]);
/** The failures that can be a tab the guard shut, with no word of their own. */
const STATED_FAILURES: ReadonlySet<string> = new Set(["failed", "load_failed", "budget", "not_found", "changed", "obscured"]);
const DETAIL = /^(?=.{1,32}$)[a-z0-9]+(?:[-_][a-z0-9]+)*$/;
/** The ops that only look: they carry no grant. */
const SEEING: ReadonlySet<string> = new Set([
  "observe",
  "extract",
  "tabs_list",
  "wait",
  "look",
  "look_part",
  "health",
  "view_open",
  "view_control",
  "view_close",
  "fill_end",
  "checkout_read",
  "pay_offer",
  "pay_part",
]);
/** The ops of a payment, which this extension lists only with the check of the phone's approval. */
const PAYING: ReadonlySet<string> = new Set(PAY_OPS.filter((op) => op.startsWith("pay_")));
/** The ops that decide at their start by the views and who holds control (rules 64 and 158): a view that opens or comes forward never starts beside one. */
const DECIDED_BY_VIEWS: ReadonlySet<string> = new Set(["read", "window_thumb"]);
/** The ops that choose which tab is a window's current one: a view that opens beside one could be given the tab that is going. They end in moments, unlike a page that loads. */
const CHOOSES_TAB: ReadonlySet<string> = new Set(["tabs_switch", "tabs_close"]);

/**
 * A run's fill key signed by the paired extension's session key, with the hands grant it stands under; undefined where the extension holds no
 * grant (a development link), and a rejection where it holds one and cannot sign.
 */
export type HostKeyMaker = (
  run: string,
  filler: Pick<Filler<FillPlace>, "signedKey">,
) => Promise<{ readonly signed: Uint8Array; readonly grant: string } | undefined>;

/** The most runs whose wake is remembered at once. */
const MAX_WOKEN = 256;

export interface ExtensionRuntimeOptions {
  readonly cdp: DebuggerCdp;
  readonly filler?: FillerCore;
  /** What signs the keys of a paired extension: its offers go signed, or fail. */
  readonly hostKey?: HostKeyMaker;
  /** The check of the phone's approval of a payment (browser-box spec, rule 186): without it the extension lists no payment op and a card is the person's to pay with. */
  readonly approvals?: PayApprovals;
  readonly start: string;
  readonly views: ScreencastViews;
  readonly log: BrokerLog;
  /** The page of one of Sylo's windows moved on by itself and settled `ago` ms ago: the edge is told so, with nothing of the page (the task handed it over). */
  readonly moved?: (window: string, ago: number) => void;
  /** How much longer the person's hands must stay off their views before a move of a page may be told, in ms: the page-move detector waits that long and looks at the page again. */
  readonly quiet?: () => number;
  /** How the native messaging host of the Sylo app on this computer is asked (Chrome's `sendNativeMessage` by default): a fill offer wakes the app through it. */
  readonly askHost?: AskHost;
}

/** The edge's windows word (`applyWindows`): the windows it lists and the ones this extension had when it arrived. */
interface Deferred {
  readonly listed: readonly string[];
  readonly seen: readonly string[] | undefined;
}

export class ExtensionRuntime implements BoxOps {
  readonly ops: readonly string[];
  readonly #cdp: DebuggerCdp;
  readonly #filler: Filler<FillPlace> | undefined;
  readonly #views: ScreencastViews;
  readonly #hostKey: HostKeyMaker | undefined;
  readonly #approvals: PayApprovals | undefined;
  readonly #moved: ((window: string, ago: number) => void) | undefined;
  readonly #quiet: (() => number) | undefined;
  readonly #askHost: AskHost;
  /** The runs whose fill offer has already woken the app: one wake a run, forgotten when the run's fills end. */
  readonly #woken = new Set<string>();
  readonly #pay: PayOps;
  #driver: Promise<BrowserDriver> | undefined;
  /** The driver once it has attached, for the scheduler, which can't wait for it. */
  #attached: BrowserDriver | undefined;
  readonly #silence: (() => void)[] = [];
  #upload: { readonly key: string; readonly chunks: Uint8Array[] } | undefined;
  /** The files of an upload of several to one field kept so far (change `hard-widgets`), given to the field with the last of them. */
  readonly #several = new HeldFiles<{ readonly name: string; readonly bytes: Uint8Array }>();
  readonly #log: BrokerLog;
  readonly #seen = new SeenCalls(chrome.storage.session);
  /** Whether a view call takes control back from the person, decided as it starts (rule 17): control has moved by the time it ends. */
  readonly #takeBacks = new WeakMap<RunningCall, boolean>();
  /** The task calls running now: the windows they work in are never closed under them by the edge's desired state (`applyWindows`). */
  readonly #running = new Set<RunningCall>();
  /** The edge's windows word that skipped a window a call was running in (`applyWindows`), applied again when the call ends. */
  #deferred: Deferred | undefined;
  /** The pictures `look` took in parts, which `look_part` hands out (rule 203). */
  readonly #looks = new KeptLooks();

  constructor(options: ExtensionRuntimeOptions) {
    this.#cdp = options.cdp;
    this.#views = options.views;
    this.#hostKey = options.hostKey;
    this.#approvals = options.approvals;
    this.#moved = options.moved;
    this.#quiet = options.quiet;
    this.#askHost = options.askHost ?? chromeAsk;
    this.#log = options.log;
    this.#filler = options.filler === undefined ? undefined : new Filler({ core: options.filler, start: options.start });
    // The payments and checkouts are the box's own code over this driver. A card typed into a page of the person's Chrome is paid with only once the
    // extension has checked the phone's approval of exactly this purchase itself, so a Chrome that cannot check one lists no `pay_*` op.
    this.#pay = new PayOps({
      driver: () => this.#browser(),
      personHas: async (where) => this.#views.control === "person" && this.#views.meetsHands(await this.#browser(), where),
      approve: (call, context) => this.#approve(call, context),
      strictAnswer: true,
    });
    this.ops = [...EXTENSION_OPS.filter((op) => this.#filler !== undefined || !op.startsWith("fill")), ...(this.#approvals === undefined ? [] : [...PAYING])];
  }

  async #browser(): Promise<BrowserDriver> {
    if (this.#driver === undefined) {
      const attaching: Promise<BrowserDriver> = BrowserDriver.attach(this.#listening(this.#cdp)).then((driver) => {
        // only the driver that is still the runtime's: one let go of while it attached is nobody's
        if (this.#driver === attaching) {
          this.#attached = driver;
          driver.watchMoves(this.#moved, this.#quiet);
        }
        return driver;
      });
      this.#driver = attaching;
    }
    return this.#driver;
  }

  // The driver listens to the debugger for as long as it lives and has no way to stop: the listeners are kept so that a driver let go of at the end of a
  // link can be silenced, and the next link attaches a new one that knows nothing of the old tabs.
  #listening(cdp: DebuggerCdp): CdpClient {
    let live = true;
    this.#silence.push(() => {
      live = false;
    });
    return {
      // A driver let go of can no longer send: a call it was part of fails at its next command instead of going on beside the next link's.
      send: ((...args: Parameters<DebuggerCdp["send"]>) => (live ? cdp.send(...args) : Promise.reject(new Error("the link ended")))) as DebuggerCdp["send"],
      on: (listener) => {
        const stop = cdp.on(listener);
        this.#silence.push(stop);
        return stop;
      },
      close: () => cdp.close(),
      get open() {
        return cdp.open;
      },
    };
  }

  /**
   * Rule 17: a view call runs beside a task's call (the person's live view opens while the task's `wait` runs), but not in every case. Giving the
   * person control runs only beside a call that changes nothing: this Chrome moves no window to a desktop of its own, so no call that acts in a page
   * is ever left apart from the hold. Taking it back runs beside any call, and until it ends only a call that changes nothing starts beside it. Bringing
   * a view's tab forward (`view_open`) never runs beside a call that opens or closes a window, that switches or closes a tab (they decide which tab is the
   * window's current one), nor one that decides by the views, unless the person holds control, when nothing is brought forward. It does run beside a call that
   * opens a tab (`tabs_new`, `open` with `new`): that call may take a minute (a page that loads slowly), the person who asked to watch must not wait for it, and
   * the view follows the window's front tab as it comes forward (`ScreencastViews`).
   */
  overlaps(view: RunningCall, task: RunningCall, starting: "view" | "task"): boolean {
    if (view.op === "view_control" || view.op === "view_close") {
      return this.#controlBeside(view, task, starting);
    }
    if (view.op === "view_open") {
      return this.#views.control === "person" || (!DECIDED_BY_VIEWS.has(task.op) && !windowOps.has(task.op) && !CHOOSES_TAB.has(task.op));
    }
    return true;
  }

  /** A take-back, or the close of its view, makes a hand-over to the person still waiting moot (rule 17). */
  overtakes(later: RunningCall, waiting: RunningCall): boolean {
    if (waiting.op !== "view_control" || waiting.args.control !== "person") {
      return false;
    }
    return (later.op === "view_control" && later.args.control === "sylo") || (later.op === "view_close" && later.args.view === waiting.args.view);
  }

  #controlBeside(view: RunningCall, task: RunningCall, starting: "view" | "task"): boolean {
    const givesControl = view.op === "view_control" && view.args.control === "person";
    if (!givesControl && !this.#takesBack(view)) {
      return true;
    }
    const changesNothing = classifyBoxOp(task.op)?.class === "see" && task.op !== "window_thumb";
    // A call of another window, one a Chrome window of its own that holds none of the person's tabs, goes on beside the hand-over and the take-back: the person
    // holds only their window (rule 51), and the call's own check at its start refuses it if that has changed. So watching or driving one task waits for no
    // other task's page call, and holds none of them up.
    if (!changesNothing && this.#apart(view, task)) {
      return true;
    }
    if (givesControl && starting === "view") {
      return changesNothing;
    }
    return givesControl || starting === "task" ? changesNothing : true;
  }

  /** Whether the task's call works in a window that the person's hands never reach from the window of `view`'s view (rule 51), as the windows are now. */
  #apart(view: RunningCall, task: RunningCall): boolean {
    const driver = this.#attached;
    const viewWindow = typeof view.args.view === "string" ? this.#views.windowOf(view.args.view) : undefined;
    // Only a call that opens no tab: one that does would land its tab in a window the person's hands may reach by the time it ends, which the cloud box checks
    // again once the hold is in place (rule 51) and this runtime does not, so a click, an open or a press waits for the hand-over as it did before minor 28.
    if (driver === undefined || viewWindow === undefined || !boxWindowLineOps.has(task.op) || !OPENS_NO_TAB.has(task.op) || task.args.new === true) {
      return false;
    }
    const window = typeof task.args.window === "string" ? task.args.window : driver.homeWindow();
    return window !== undefined && window !== viewWindow && !driver.reachesNow(viewWindow, { window, ...(ACTS_IN_PAGE.has(task.op) ? { inPage: true } : {}) });
  }

  /** Whether the view call takes control back from the person: `view_control` to your Sylo while they hold it, or `view_close` of the view that holds it. */
  #takesBack(view: RunningCall): boolean {
    const kept = this.#takeBacks.get(view);
    if (kept !== undefined) {
      return kept;
    }
    const target = typeof view.args.view === "string" ? view.args.view : undefined;
    if (view.op === "view_control") {
      return this.#views.control === "person" && (target === undefined || this.#views.holds(target));
    }
    return target !== undefined && this.#views.holds(target);
  }

  // A call that ends because the guard shut the tab it worked in says so, `failed` with `guard_<reason>` (the browser-box spec, rule 63), not as a page that
  // vanished: the edge logs it and the model reads it. Whatever else a call ended with, a refusal for the person's hold or a stop, is as it was.
  async run(call: RunningCall): Promise<string> {
    // The views' line is the person's looking, not the task's: its failures are not the task's tab that went.
    if (boxLineOf(call.op) === "views") {
      return this.#under(call);
    }
    try {
      return await this.#under(call);
    } catch (error) {
      throw this.#stated(error);
    }
  }

  #stated(error: unknown): unknown {
    // Only a call that ended as a tab that is gone does: a plain error from Chrome, or an end with no word of its own about why (a `failed` with a `detail` has
    // one, and a floor's or the person's refusal is theirs). A close is also told once, and a minute at most after it.
    const ended = error instanceof CallEnded ? error : undefined;
    if (ended !== undefined) {
      const wanted = ended.outcome === "refused" ? STATED_REFUSALS : STATED_FAILURES;
      // An `obscured` refusal's `at_<x>_<y>` names a point, not a reason: the guard's closing is still the word the model reads.
      const worded = ended.detail !== undefined && !(ended.code === "obscured" && coverPoint(ended.detail) !== undefined);
      if (ended.outcome === "cancelled" || worded || !wanted.has(ended.code ?? "")) {
        return error;
      }
    }
    const why = this.#cdp.closedBy();
    const detail = why === undefined ? undefined : `guard_${why}`;
    return detail !== undefined && DETAIL.test(detail) ? failed("failed", detail) : error;
  }

  // Every call runs under the guard's eye, which refuses what a floor says it must.
  async #under(call: RunningCall): Promise<string> {
    // The views' line runs beside the task's: its calls never become the guard's running call, which is the task's alone (a view call that began
    // and ended would end the task's call under it), and they act on no page as Sylo.
    if (boxLineOf(call.op) === "views") {
      // Decided before anything is awaited, as the call starts (rule 17).
      if (call.op === "view_control" || call.op === "view_close") {
        this.#takeBacks.set(call, call.args.control !== "person" && this.#takesBack(call));
      }
      return this.#run(call);
    }
    // A call this browser began before, which a worker that started again does not remember finishing: what it changed can't be told, so it is not run again.
    if (!(await this.#seen.begin(call.callId)) && !SEEING.has(call.op)) {
      // A failed call of an op that changes things reaches the person as interrupted (rule 63).
      throw failed("failed", "restarted");
    }
    // A layout change made for the viewer is applied between calls: a call begins once the one being applied is done, in the same turn it is looked for.
    for (let held = this.#cdp.applied(); held !== undefined; held = this.#cdp.applied()) {
      await held;
    }
    this.#cdp.begin(call);
    this.#running.add(call);
    try {
      return await this.#run(call);
    } finally {
      this.#running.delete(call);
      this.#cdp.end(call);
      this.#applyDeferred();
      if (!SEEING.has(call.op)) {
        this.#log("box.chrome", { op: call.op });
      }
    }
  }

  // The person holds only the window of the view they drive, and what is in its Chrome window: another task's window, a tab group of its own, goes on
  // beside them (rule 51), and a new window opens beside theirs. A call that changes something in their window, in a tab of another window that sits
  // there (a link a pop-up opened), or in one that can't be told, waits for the hand-back. A fill is decided by its pending fill's own tab.
  async #meetsHands(call: RunningCall): Promise<boolean> {
    const acts = pageActingOps.has(call.op) || windowOps.has(call.op) || call.op === "fill" || call.op === "upload" || call.op === "open_signin_link";
    if (!acts || this.#views.control !== "person" || call.op === "window_new") {
      return false;
    }
    const driver = await this.#browser();
    if (call.op === "fill") {
      // A fill names no window (rule 121): it follows its pending fill's tab (rule 122), and one whose tab can't be told waits.
      const target = this.#filler?.placeOf(String(call.args.fill ?? ""))?.field.targetId;
      return target === undefined || this.#views.meetsHands(driver, { target });
    }
    const named = typeof call.args.window === "string" ? call.args.window : undefined;
    return this.#views.meetsHands(driver, { window: named, inPage: ACTS_IN_PAGE.has(call.op) });
  }

  async #run(call: RunningCall): Promise<string> {
    if (await this.#meetsHands(call)) {
      throw refused("person_active");
    }
    if (pageActingOps.has(call.op)) {
      const driver = await this.#browser();
      return driver.act(call);
    }
    switch (call.op) {
      case "observe": {
        const find = call.args.find;
        return (await this.#browser()).observe({ ...(typeof find === "string" ? { find } : {}), minor: call.minor }, call);
      }
      // The box's one constant function in a world of its own, given the secret-class fields as nodes (rule 198): it reads the top frame and writes nothing.
      case "extract":
        if (call.minor < EXTRACT_MINOR) {
          throw refused("unsupported");
        }
        return (await this.#browser()).extract(call);
      case "tabs_list":
        return (await this.#browser()).tabs(call);
      case "wait":
        return (await this.#browser()).wait(call);
      case "look":
        return this.#look(call);
      case "look_part":
        if (call.minor < WHOLE_PAGE_MINOR) {
          throw refused("unsupported");
        }
        return this.#looks.part(call, (await this.#browser()).windowName(call));
      case "window_new":
      case "window_close":
        return this.#windows(call);
      case "health": {
        const driver = await this.#browser();
        const product = navigator.userAgent.match(/Chrome\/([\d.]+)/)?.[1] ?? "unknown";
        return JSON.stringify({
          chrome: product,
          sandbox: false,
          logins: false,
          tabs: driver.tabCount,
          views: this.#views.count,
          control: this.#views.control,
        });
      }
      case "fill_offer":
      case "fill":
      case "fill_end":
        return this.#fills(call);
      // The link a site emailed the person, opened in the run's tab (rule 190); the guard still holds the navigation to public https.
      case "open_signin_link":
        return (await this.#browser()).openSigninLink(call);
      case "upload":
        return this.#files(call);
      case "pay_offer":
      case "pay_start":
      case "pay_part":
      case "pay_fulfill":
      case "pay_end":
      case "pay_again":
      case "checkout_read":
      case "checkout_submit":
        return this.#payments(call);
      case "view_open":
      case "view_control":
      case "view_close":
        return this.#views.run(call, await this.#browser());
      default:
        throw refused("unsupported");
    }
  }

  // `look` (rules 183 and 203) by the driver's one picture path and its blackout, as the cloud box takes it: a window the person holds is theirs (rule 158), and a
  // tab with a fill, a payment or a checkout pending is never pictured (rule 181).
  async #look(call: RunningCall): Promise<string> {
    if (call.minor < POINTER_MINOR) {
      throw refused("unsupported");
    }
    const driver = await this.#browser();
    driver.checkWindow(call);
    const window = typeof call.args.window === "string" ? call.args.window : undefined;
    if (this.#views.control === "person" && (await this.#views.meetsHands(driver, { window }))) {
      throw refused("person_active");
    }
    const pending = new Set<string>([...(this.#filler?.places() ?? []).map((place) => place.field.targetId), ...this.#pay.pendingTargets()]);
    if (call.minor < WHOLE_PAGE_MINOR || call.args.parts !== true) {
      return driver.look(call, pending);
    }
    const { window: name, tab, taken } = await driver.lookTaken(call, pending);
    return this.#looks.keep(name, tab, taken);
  }

  // A payment's or a checkout's op: the box's code (pay-ops.ts). A paying op is one this extension lists only with the check of the approval, and a call
  // for one it does not list was already answered `unsupported` by the calls; this refuses the rest the same way.
  async #payments(call: RunningCall): Promise<string> {
    if (PAYING.has(call.op) && this.#approvals === undefined) {
      throw refused("unsupported");
    }
    const run = String(call.args.run ?? "");
    if (typeof call.args.window === "string" && run !== "") {
      this.#views.noteWindow(call.args.window, run);
    }
    if (call.op === "pay_offer") {
      await this.#approvals?.began();
    }
    return this.#pay.run(call);
  }

  // The phone's approval (rule 186), checked here before anything is typed or pressed. The request it was signed for is built from what this extension saw
  // itself (the merchant's page, the processor, its host, and the total the page shows right now at this very control, which is the control the checkout was
  // read at and the page of the card field that was offered) and from what the cloud says of the rest. A refusal carries the check's own code as its detail.
  async #approve(call: RunningCall, context: { readonly pay: PendingPay; readonly read: CheckoutPlaceRead | undefined }): Promise<void> {
    const { pay, read } = context;
    const args = call.args;
    const unchecked = (code: string): never => {
      throw refused("bad_seal", DETAIL.test(code) ? code : "unchecked");
    };
    const approval = typeof args.approval === "string" ? decodeBase64url(args.approval) : undefined;
    const action = typeof args.action === "string" ? decodeBase64url(args.action) : undefined;
    const heads = typeof args.heads === "string" ? readHeadsOf(args.heads) : undefined;
    const { request, merchant, amount, currency, expires } = args;
    if (
      this.#approvals === undefined ||
      approval === undefined ||
      action === undefined ||
      heads === undefined ||
      typeof request !== "string" ||
      typeof merchant !== "string" ||
      typeof amount !== "number" ||
      typeof currency !== "string" ||
      typeof expires !== "number"
    ) {
      return unchecked("no_proof");
    }
    // The merchant the phone shows the person is the cloud's word, so it is held to the page's own registrable domain, read as the edge reads it when it
    // names the merchant (`registrableDomain`): a suffix such as co.uk or appspot.com, or a page with no such domain, is never a merchant.
    const site = registrableDomain(new URL(pay.place.top.origin).hostname);
    if (site === undefined || merchant !== site) {
      return unchecked("wrong_merchant");
    }
    const here = await (await this.#browser()).checkoutPlace(call, pay.place.field.targetId);
    const now = here.read;
    const total = now.total;
    if (
      !total.ok ||
      read === undefined ||
      now.top !== pay.place.top.origin ||
      now.card.kind !== "field" ||
      now.card.key !== pay.place.field.key ||
      read.read.top !== now.top ||
      read.control !== here.control ||
      total.amount !== amount ||
      total.currency !== currency ||
      !read.read.total.ok ||
      total.from !== read.read.total.from
    ) {
      return unchecked("page_changed");
    }
    const checked = await this.#approvals.verify({
      approval,
      action,
      heads,
      request: {
        id: request,
        run: pay.run,
        merchant,
        amount,
        currency,
        top: pay.place.top.origin,
        recogniser: pay.recogniser.id,
        host: pay.recogniser.host,
        expires,
      },
    });
    if (!checked.ok) {
      return unchecked(checked.code);
    }
  }

  async #offerFill(call: RunningCall, filler: Filler<FillPlace>, run: string): Promise<string> {
    const place = await (await this.#browser()).fillPlace(call).catch((error: unknown) => {
      throw error instanceof Error && error.name === "CallEnded" ? error : failed("failed", "fill-place");
    });
    let offered: ReturnType<typeof filler.offer>;
    try {
      offered = filler.offer(run, place, place.kind);
    } catch {
      // biome-ignore lint/style/useErrorCause: a call's answer names a code, never the error behind it.
      throw failed("failed", "fill-key");
    }
    const { pending, key } = offered;
    // A paired extension's key goes to the person's phone signed by its session key, with the grant the phone checks it against: a key it can't
    // sign is no offer at all, never an unsigned one.
    const hosted = this.#hostKey === undefined ? undefined : await this.#hostKey(run, filler).catch(() => "failed" as const);
    if (hosted === "failed") {
      throw failed("failed", "fill-key");
    }
    this.#wake(run);
    const offer = {
      fill: pending.id,
      // The signed key goes in its own member with its grant, never in `key`: a plain key is the cloud box's, and a device told which it is
      // by the member that holds it.
      ...(hosted === undefined ? { key: encodeBase64url(key) } : { signed: encodeBase64url(hosted.signed), grant: hosted.grant }),
      origin: place.origin,
      top: place.top,
      field: place.kind,
      username: place.username !== undefined,
      // A sign-in step that asks for the account's email or username alone says so on a connection of minor 37 or more (rule 78); below it, never.
      ...(place.identifier === true && call.minor >= IDENTIFIER_STEP_MINOR ? { identifier: true } : {}),
    };
    return JSON.stringify(place.group === undefined ? offer : { ...offer, parts: place.group.length });
  }

  /** A fill offer is made: this computer's Sylo app is woken, once a run, beside the offer and never in its way (it opens hidden when it is not running and answers the sign-in itself). */
  #wake(run: string): void {
    if (this.#woken.has(run)) {
      return;
    }
    // a run that never ends its fills must not grow this without bound
    if (this.#woken.size >= MAX_WOKEN) {
      this.#woken.delete(this.#woken.values().next().value as string);
    }
    this.#woken.add(run);
    void wakeOf(this.#askHost);
  }

  async #fills(call: RunningCall): Promise<string> {
    const filler = this.#filler;
    if (filler === undefined || call.minor < FILL_MINOR) {
      throw refused("unsupported");
    }
    const run = String(call.args.run ?? "");
    if (typeof call.args.window === "string" && run !== "") {
      this.#views.noteWindow(call.args.window, run);
    }
    if (call.op === "fill_offer") {
      return this.#offerFill(call, filler, run);
    }
    if (call.op === "fill_end") {
      filler.end(run);
      this.#woken.delete(run);
      return JSON.stringify({ run, ended: true });
    }
    return this.#fillNow(call, filler);
  }

  // A device's sealed login typed into the field its pending fill names, as that field is now.
  async #fillNow(call: RunningCall, filler: Filler<FillPlace>): Promise<string> {
    const pending = filler.take(String(call.args.fill));
    if (pending === undefined) {
      throw refused("not_found");
    }
    const driver = await this.#browser();
    // A pending fill lapses once its field's frame or tab goes (rule 79); on a sign-in page that moved on under it, its field is found again (rule 80).
    const now = await driver.fillPlaceNow(pending.place);
    const frames = now?.frames;
    const sealed = decodeBase64url(String(call.args.sealed));
    if (frames === undefined || sealed === undefined) {
      throw refused("not_found");
    }
    if (!isOrigin(frames.frame.origin) || !isOrigin(frames.top.origin)) {
      throw refused("unsafe_frame");
    }
    const opening = filler.open(pending, { origin: frames.frame.origin, top: frames.top.origin, sealed });
    if (!opening.ok) {
      throw refused("bad_seal", DETAIL.test(opening.code) ? opening.code : undefined);
    }
    return JSON.stringify({ filled: await driver.fillIn(now?.place ?? pending.place, frames, opening.fill, call) });
  }

  async #files(call: RunningCall): Promise<string> {
    if (call.minor < DOWNLOAD_MINOR) {
      throw refused("unsupported");
    }
    return this.#uploadPart(call);
  }

  // As the box takes an upload (the browser-box spec, rule 142), with each file kept in memory until the page gets it; several to one field (change
  // `hard-widgets`) are each kept as their last part comes, and given with the last file's.
  async #uploadPart(call: RunningCall): Promise<string> {
    const { part, parts, size, file, ref, role, name, window, several } = call.args;
    const field = JSON.stringify([ref, role, name ?? null, window ?? null]);
    if (part === 1) {
      this.#several.started(several, field);
      await this.#mayGo(call, several);
    }
    const key = JSON.stringify([parts, size, file, field, several ?? null]);
    const before = part === 1 ? undefined : this.#upload;
    if (part !== 1 && (before?.key !== key || before.chunks.length !== Number(part) - 1)) {
      throw refused("out_of_order");
    }
    const upload = { key, chunks: [...(before?.chunks ?? []), decodeBase64url(String(call.args.data)) ?? new Uint8Array()] };
    // A file is kept in memory until the page gets it: never more than the box takes, and the parts must add up to the size they promised.
    const held = upload.chunks.reduce((sum, chunk) => sum + chunk.length, 0);
    if (uploadTooLarge(held, size)) {
      this.#upload = undefined;
      throw refused("too_large");
    }
    this.#upload = upload;
    if (Number(part) < Number(parts)) {
      return JSON.stringify({ part, parts });
    }
    this.#upload = undefined;
    if (typeof size === "number" && held !== size) {
      throw refused("out_of_order");
    }
    const one = { name: uploadName(String(file)), bytes: concat(upload.chunks) };
    const whole = await this.#several.whole(several, field, async () => one);
    if ("held" in whole) {
      return JSON.stringify(whole);
    }
    await this.#give(call, [...whole.before, one]);
    return JSON.stringify({ uploaded: one.bytes.length });
  }

  // From minor 46 an upload's node is looked at with its first part (rule 142), so a press not judged costs one part, not the files.
  async #mayGo(call: RunningCall, several: unknown): Promise<void> {
    if (call.minor >= HARD_WIDGETS_MINOR && (several === undefined || several === "first")) {
      await (await this.#browser()).uploadMayGo(call);
    }
  }

  // The files given to the page's field, each staged in memory for the moment the driver sets them, and dropped after.
  async #give(call: RunningCall, files: readonly { readonly name: string; readonly bytes: Uint8Array }[]): Promise<void> {
    const tokens: string[] = [];
    try {
      await (await this.#browser()).upload(call, files.length, async () => {
        for (const each of files) {
          tokens.push(this.#cdp.stageUpload(each.name, each.bytes));
        }
        return tokens;
      });
    } finally {
      for (const token of tokens) {
        this.#cdp.dropUpload(token);
      }
    }
  }

  // `window_new` and `window_close`. The box keeps its last window so that its Chrome always has one (the browser-box spec, rule 123). The person's Chrome needs
  // none, and no box parks after its tasks, so the cloud closing the last window it knows is the end of Sylo's work here: every tab group Sylo made goes, and
  // the next call starts afresh in a window of its own.
  async #windows(call: RunningCall): Promise<string> {
    if (call.minor < WINDOW_MINOR) {
      throw refused("unsupported");
    }
    const driver = await this.#browser();
    if (call.op === "window_new") {
      return driver.windowNew(call);
    }
    let closed: string;
    try {
      closed = await driver.windowClose(call);
    } catch (error) {
      if (!(error instanceof CallEnded) || error.outcome !== "refused" || error.code !== "busy") {
        throw error;
      }
      closed = await this.#finish(String(call.args.window));
    }
    this.#views.forgetWindow(String(call.args.window));
    return closed;
  }

  // Sylo's work in this Chrome is over: its tabs and windows are closed, and the driver that knew them is let go of, so a later call attaches a new one.
  async #finish(window: string): Promise<string> {
    this.#log("box.chrome", { windows: "finished" });
    // (a word kept for a window a call was running in is of the work that is over now)
    this.#deferred = undefined;
    for (const stop of this.#silence.splice(0)) {
      stop();
    }
    this.#driver = undefined;
    this.#attached = undefined;
    this.#upload = undefined;
    this.#several.clear();
    // (the driver's windows were named by it alone: a new driver names them again, and a name kept for the old run would refuse a new run's view of its window)
    await this.#views.forgetWindows();
    await this.#cdp.endAll();
    return JSON.stringify({ window, closed: true });
  }

  /**
   * The edge's desired windows, applied as written (viewer round 11): every window the driver made that is not listed is closed, `w1` included, so a window whose
   * close was lost with a link, a task's stop or an object's restart is closed by the next word of the edge. With none listed Sylo's work in this Chrome is over
   * and `#finish` runs, as when the cloud closes its last window. Never a window this driver did not make (the driver knows no other), never one a live task's call
   * is running in, and never the one the person holds or reaches (the views were told the desired state first, so a hold the edge no longer has is gone by now).
   * What is skipped is closed by the edge's next word, sent when that task ends. `seen` is the windows the driver had when the state arrived, when the link tells it:
   * a window made since (a task's `window_new` that the edge has not claimed yet) is the edge's newer word, and is not closed by this state.
   */
  async applyWindows(listed: readonly string[], seen?: readonly string[]): Promise<void> {
    const driver = this.#attached;
    if (driver === undefined) {
      // No driver has attached (the worker started again): what Sylo made and recorded is closed with the work, when nothing is listed and no call runs.
      if (listed.length === 0 && this.#running.size === 0) {
        await this.#finish("w1");
      }
      return;
    }
    const names = driver.windowNames();
    // (what is skipped now for a call running in it is closed when that call ends, with this same word: the edge sends no other once its task has ended)
    this.#deferred = undefined;
    const doomed = await this.#unlisted(driver, seen === undefined ? names : names.filter((name) => seen.includes(name)), listed, { listed, seen });
    if (doomed.length > 0 && doomed.length === names.length) {
      await this.#finish(doomed[0] ?? "w1");
      return;
    }
    for (const window of doomed) {
      if (!(await this.#closeDesired(driver, window))) {
        // The last window the driver has: nothing of Sylo's is left to keep, so the work is over.
        await this.#finish(window);
        return;
      }
    }
  }

  /** The windows of `names` the edge does not list, less those a call is running in and those the person holds or reaches. */
  async #unlisted(driver: BrowserDriver, names: readonly string[], listed: readonly string[], word: Deferred): Promise<string[]> {
    const home = driver.homeWindow();
    const busy = new Set<string | undefined>([...this.#running].map((each) => (typeof each.args.window === "string" ? each.args.window : home)));
    const doomed: string[] = [];
    for (const name of names) {
      if (listed.includes(name)) {
        continue;
      }
      if (busy.has(name)) {
        this.#deferred = word;
      } else if (!(await this.#views.meetsHands(driver, { window: name }))) {
        doomed.push(name);
      }
    }
    return doomed;
  }

  /** A call ended: the edge's word that skipped a window it was running in is applied again, if no newer word has replaced it. */
  #applyDeferred(): void {
    const word = this.#deferred;
    if (word === undefined) {
      return;
    }
    this.#deferred = undefined;
    void this.applyWindows(word.listed, word.seen).catch(() => undefined);
  }

  /** Closes one window by the desired state: false when it is the driver's last (`busy`), which a close of the work ends instead; a close that fails otherwise is left for the edge's next word. */
  async #closeDesired(driver: BrowserDriver, window: string): Promise<boolean> {
    try {
      await driver.windowClose({
        callId: `desired-${window}`,
        op: "window_close",
        args: { window },
        deadline: Date.now() + 20_000,
        cancelled: new AbortController().signal,
        connection: 0,
        minor: WINDOW_MINOR,
      });
    } catch (error) {
      if (error instanceof CallEnded && error.outcome === "refused" && error.code === "busy") {
        return false;
      }
      this.#log("box.chrome", { windows: "desired_close_failed" });
      return true;
    }
    this.#views.forgetWindow(window);
    return true;
  }

  /** The name of the window the tab with this DevTools session is in, as the driver says; none while no driver has attached (`DebuggerCdp.windowOf`). */
  windowOfSession(sessionId: string): string | undefined {
    return this.#attached?.windowOfSession(sessionId);
  }

  /** The names of the windows this Chrome's driver has now, none while no driver has attached: what the edge is told on each admission, so it rebuilds who works where from them. */
  windows(): string[] {
    return this.#attached?.windowNames() ?? [];
  }

  stop(): void {
    // Every pending payment ends and a request still held fails, begun while the driver can still send: none is left held in a tab the link let go of.
    this.#pay.forgetCheckouts();
    void this.#pay.endAll().catch(() => undefined);
    for (const stop of this.#silence.splice(0)) {
      stop();
    }
    this.#driver = undefined;
    this.#attached = undefined;
    this.#filler?.stop();
    this.#looks.forget();
    filledValues.forget();
    // The bytes of an upload that never came to its last part are let go of with the link.
    this.#upload = undefined;
    this.#several.clear();
  }
}

function readHeadsOf(text: string): Uint8Array[] | undefined {
  const bytes = decodeBase64url(text);
  return bytes === undefined ? undefined : readHeads(bytes);
}

function concat(chunks: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}
