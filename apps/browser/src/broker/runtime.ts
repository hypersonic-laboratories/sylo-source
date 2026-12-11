// What the box runs, op by op (the browser-box spec, rules 25 to 59, 74 to 83, 92 to 102, 111 to 125, 136 to 142 and 160 to 166): the browser
// ops on Chrome, the logins, the relay and the views on neko, health, the fills, a payment at a recognised processor, a checkout's read and
// press, the windows, the downloads and uploads, and your Sylo's computer. The steps of rule 62 after the first two, which `Calls` takes: the person in control, then what the call names, then the op.
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import {
  BOX_STILL_MINOR,
  BOX_THUMB_MINOR,
  boxHomeLineOps,
  boxLineFor,
  boxOps,
  boxStillLineOps,
  CHROME_GONE_MINOR,
  CHROME_RESTARTED,
  classifyBoxOp,
  DOWNLOAD_MINOR,
  FILL_MINOR,
  HARD_WIDGETS_MINOR,
  HOME_MINOR,
  IDENTIFIER_STEP_MINOR,
  KEEP_MINOR,
  POINTER_MINOR,
  pageActingOps,
  STILL_PART_BYTES,
  VIEW_SHOW_MINOR,
  WHOLE_PAGE_MINOR,
  WINDOW_MINOR,
  WINDOW_VIEWS_MINOR,
  windowOps,
  windowScopedOps,
} from "@sylo/protocol/box/ops";
import type { Recogniser } from "@sylo/protocol/box/recognisers";
import { KEPT_KEYS_FOLDER } from "@sylo/protocol/box/sylo-config";
import { isOrigin } from "@sylo/protocol/origin";
import { ACTS_IN_PAGE, BrowserDriver, type FillPlace, MAX_WINDOW, type WindowNumbers } from "./browser.ts";
import { type BoxOps, cancelled, failed, type RunningCall, refused } from "./calls.ts";
import type { Cdp } from "./cdp.ts";
import type { ChromeProcess } from "./chrome.ts";
import { Computer, type ComputerOptions } from "./computer.ts";
import { Desktops, type Xdotool } from "./desktops.ts";
import { Downloads } from "./downloads.ts";
import { Filler, type FillerCore } from "./filler.ts";
import { HeldFiles } from "./held-files.ts";
import { Home, type HomeOptions } from "./home.ts";
import { KEPT_REFUSAL, Kept, KeptStore } from "./kept.ts";
import { KeptLooks } from "./kept-looks.ts";
import { type Archive, Logins } from "./logins.ts";
import type { Neko } from "./neko.ts";
import { PayOps } from "./pay-ops.ts";
import type { RelayReach } from "./relay-probe.ts";
import { uploadName } from "./upload-name.ts";
import { Views } from "./views.ts";
import { WindowViews } from "./window-views.ts";
import { filledValues } from "./wipe.ts";

export { uploadName };

/** Ops that decide at their start by the views and who holds control (rules 64 and 158): no view call that could change either runs beside them. */
const DECIDED_BY_VIEWS: ReadonlySet<string> = new Set(["read", "window_thumb"]);
/** Ops that hold a fill, a payment or a checkout in a tab: a window's picture never runs beside them, as it never pictures a tab they hold (rule 181). */
const HOLDS_PENDING: ReadonlySet<string> = new Set([
  "fill_offer",
  "fill",
  "fill_end",
  "pay_offer",
  "pay_start",
  "pay_part",
  "pay_fulfill",
  "pay_end",
  "pay_again",
  "checkout_read",
  "checkout_submit",
]);
/** Ops that change a window's current tab, which bringing a window to the front reads (rule 124). */
const TAB_OPS: ReadonlySet<string> = new Set(["tabs_new", "tabs_switch", "tabs_close"]);

export interface RuntimeOptions {
  readonly chrome: ChromeProcess;
  readonly neko: Neko;
  /** Chrome's profile folder. */
  readonly profile: string;
  /** The box's start, which every fill key names. */
  readonly start: string;
  /** A file that keeps the next window number across a restart of the broker in the same container (rule 120); none keeps it in memory only. */
  readonly windowState?: string;
  /** The crypto core's filler; without one the box runs no fill op and lists none in its `hello`. */
  readonly filler?: FillerCore;
  /** The filler's clock and random bytes, which a test may give; the runtime's when absent. */
  readonly now?: () => number;
  readonly random?: (count: number) => Uint8Array;
  /** The recognisers the box knows: its build's (rule 92); a test may give its own. */
  readonly recognisers?: readonly Recogniser[];
  /** The box's own folders Chrome saves downloads into and the files of uploads are written to (rules 136 and 142); a temporary one each without. */
  readonly downloads?: string;
  readonly uploads?: string;
  /**
   * `xdotool` on the box's display, which moves the window a view's person holds to a desktop of its own (rule 51). Without it, or when that
   * fails, a person's hold refuses the page ops of every window, as it did before.
   */
  readonly desktops?: Xdotool;
  /** How the box's reach of a relay is measured at `relay_set` (rule 48); a test gives its own. */
  readonly reach?: (urls: readonly string[]) => Promise<RelayReach>;
  /** Where your Sylo's computer runs code and keeps its files (rules 160 to 166): `~/Sylo` and the home; a temporary folder of its own without. */
  readonly computer?: Pick<ComputerOptions, "folder" | "home" | "interpreters">;
  /** The home folder kept between starts (rules 171 to 180), with the core that seals and opens its backups; without it, no home op. */
  readonly home?: HomeOptions;
  /**
   * The start's logins will be loaded (rule 47, `LOGINS_COMING_ENV`): Chrome starts with them, once, rather than on a blank profile it would start again
   * for them. It starts anyway when a call needs it first, or `loginsWaitMs` after the box started with no part of them come.
   */
  readonly loginsComing?: boolean;
  readonly loginsWaitMs?: number;
}

/** How long a box whose logins are coming waits for their first part before it starts Chrome without them: the edge sends it within a few seconds. */
export const LOGINS_WAIT_MS = 20_000;
/** How long a Chrome just started is given to show a renderer, whose sandbox the box reads before it hands Chrome the person's cookies (rule 59). */
const RENDERER_WAIT_MS = 3000;

/**
 * The next window number, kept in `file` as `<start> <last number used>`, never past 999, so a broker that restarted in the same container goes on from it. A
 * file of another start, or none, starts from 1; a file that can't be written keeps the number in memory only. A file that can't be read as that (one a
 * kill cut half way) is not another start's: numbering goes on past the largest number found after the start in it, so a window of the dead Chrome that a
 * task still names is not given again to another; a file with no number to find (an empty one) starts from 1.
 */
function windowNumbers(file: string | undefined, start: string): WindowNumbers {
  let next = 1;
  if (file !== undefined) {
    try {
      next = nextAfter(readFileSync(file, "utf8"), start);
    } catch {
      // No file yet.
    }
  }
  return {
    get next() {
      return next;
    },
    set next(value: number) {
      next = value;
      if (file !== undefined) {
        // Written whole and moved over the file, so a kill between the two leaves the last whole file and never an empty one.
        const part = `${file}.${process.pid}`;
        try {
          writeFileSync(part, `${start} ${Math.min(value - 1, MAX_WINDOW)}\n`);
          renameSync(part, file);
        } catch {
          // The number stays in memory.
          rmSync(part, { force: true });
        }
      }
    },
  };
}

/** The number after the last one a state file says was used, for the box start `start`: 1 for a whole file of another start. */
export function nextAfter(text: string, start: string): number {
  const [from, ...rest] = text.trim().split(/\s+/);
  if (from === start && rest.length === 1 && /^(0|[1-9][0-9]{0,2})$/.test(rest[0] ?? "")) {
    return Math.min(Number(rest[0]), MAX_WINDOW) + 1;
  }
  // Another start's file begins with that start, 22 characters of base64url: a new start's numbering is its own.
  if (from !== undefined && from !== start && /^[A-Za-z0-9_-]{22}$/.test(from)) {
    return 1;
  }
  const found = [...rest.join(" ").matchAll(/[0-9]+/g)].map((each) => Math.min(Number(each[0]), MAX_WINDOW));
  return found.reduce((most, each) => Math.max(most, each), 0) + 1;
}

/** The ops of a fill (rules 79, 80 and 82): your Sylo's own, on a connection of minor 4 or more. */
const FILL_OPS: ReadonlySet<string> = new Set(["fill_offer", "fill", "fill_end"]);
/** How many stills `window_still` keeps for their parts, and for how long (rule 182). */
const MAX_KEPT_STILLS = 6;
const STILL_KEPT_MS = 3 * 60_000;
/** A code the core refused a seal with, as `bad_seal`'s `detail` carries it: a value token of up to 32 characters. */
const DETAIL = /^(?=.{1,32}$)[a-z0-9]+(?:[-_][a-z0-9]+)*$/;

export class BoxRuntime implements BoxOps {
  readonly ops: readonly string[];
  readonly views: Views;
  readonly #chrome: ChromeProcess;
  /** The view calls that took control back, decided as each started (rule 17). */
  readonly #takeBacks = new WeakMap<RunningCall, boolean>();
  readonly #neko: Neko;
  readonly #logins: Logins;
  readonly #filler: Filler<FillPlace> | undefined;
  readonly #random: (count: number) => Uint8Array;
  /** The payments and checkouts, which the extension carries out with the same code (pay-ops.ts): all pending ones gone with Chrome. */
  readonly #pay: PayOps;
  #cdp: Cdp | undefined;
  #driver: BrowserDriver | undefined;
  /** Kept here, not in the driver, so a Chrome started again names its windows from where the last one left off (rule 120). */
  readonly #windowNumbers: WindowNumbers;
  /** A start of Chrome after it went away, while it runs. */
  #restarting: Promise<void> | undefined;
  /** The windows of every Chrome of this start that went away by itself, and whether a first window went with one (change `chrome-went-away`). */
  readonly #goneWithChrome = new Set<string>();
  #firstGoneWithChrome = false;
  /** A Chrome went away by itself and no Chrome started since has had the kept logins put back: a start that failed leaves it owed. */
  #restorePending: boolean = false;
  /** The window each view was opened on, by view: what giving it to the person brings to the front (rule 125). */
  readonly #viewWindows = new Map<string, string>();
  /**
   * The task's calls that run now, each with its end: a hand-over that went on beside one checks, once the person's window is apart, that none
   * has met it, and waits for it to end when the hold did not take (rule 17).
   */
  readonly #taskCalls = new Map<RunningCall, Promise<unknown>>();
  readonly #downloads: Downloads;
  readonly #uploads: string;
  readonly #computer: Computer;
  /** The keys kept in the box (rules 191 to 193), in the computer's home. */
  readonly #kept: KeptStore;
  readonly #home: Home | undefined;
  /** An upload whose parts are coming (rule 142): what each later part must name as the first did, and the parts so far. */
  #upload: { readonly key: string; readonly chunks: Uint8Array[] } | undefined;
  /** The files of an upload of several to one field written so far (change `hard-widgets`), set on the field with the last of them. */
  readonly #several = new HeldFiles<string>();
  #uploaded = 0;
  readonly #desktops: Desktops | undefined;
  /** Whether the window the person holds is on their own desktop (rule 51): only then do the other windows' calls go on. */
  #apart: boolean = false;
  /** The box has not started Chrome yet, as it waits for the start's logins (rule 47); the timer that starts it without them. */
  #awaitingLogins: boolean;
  #loginsTimer: ReturnType<typeof setTimeout> | undefined;
  readonly #loginsWaitMs: number;

  constructor(options: RuntimeOptions) {
    this.#chrome = options.chrome;
    this.#neko = options.neko;
    this.#windowNumbers = windowNumbers(options.windowState, options.start);
    this.#logins = new Logins({ profile: options.profile });
    this.#awaitingLogins = options.loginsComing === true;
    this.#loginsWaitMs = options.loginsWaitMs ?? LOGINS_WAIT_MS;
    this.views = new Views(
      options.neko,
      {
        focus: async () => this.#driver?.textFocus(),
        reset: () => this.#driver?.resetTextFocus(),
        moved: () => this.#driver?.textFocusMoved() ?? false,
      },
      options.reach,
      new WindowViews({
        cdp: () => (this.#cdp?.open === true ? this.#cdp : undefined),
        session: (window) => this.#driver?.streamSession(window),
        sessions: (window) => this.#driver?.tabSessions(window) ?? [],
        focus: async (window) => this.#driver?.textFocus(window),
        resetFocus: (window) => this.#driver?.resetTextFocus(window),
        focusMoved: (window) => this.#driver?.textFocusMoved(window) ?? false,
        restoreFront: async (window) => this.#driver?.restoreFrontAfter(window),
      }),
    );
    const { now, random } = options;
    this.#random = random ?? ((count) => crypto.getRandomValues(new Uint8Array(count)));
    this.#pay = new PayOps({
      driver: async () => (await this.#browser()).driver,
      personHas: (where) => this.#personHas(where),
      random: this.#random,
      ...(now === undefined ? {} : { now }),
      ...(options.recognisers === undefined ? {} : { recognisers: options.recognisers }),
    });
    const downloads = options.downloads ?? join(tmpdir(), `sylo-box-downloads-${process.pid}`);
    this.#downloads = new Downloads({ folder: downloads, reads: `${downloads}-reads` });
    this.#uploads = options.uploads ?? join(tmpdir(), `sylo-box-uploads-${process.pid}`);
    const computer = options.computer ?? { folder: join(tmpdir(), `sylo-box-computer-${process.pid}`), home: tmpdir() };
    this.#kept = new KeptStore(join(computer.home, KEPT_KEYS_FOLDER), now);
    this.#computer = new Computer({ ...computer, kept: this.#kept });
    this.#desktops = options.desktops === undefined ? undefined : new Desktops(options.desktops);
    this.#filler =
      options.filler === undefined
        ? undefined
        : new Filler({ core: options.filler, start: options.start, ...(now === undefined ? {} : { now }), ...(random === undefined ? {} : { random }) });
    this.#home = options.home === undefined ? undefined : new Home(options.home);
    // A box whose core didn't load runs no op that needs it, and lists none.
    this.ops = boxOps.filter((op) => (this.#filler !== undefined || !FILL_OPS.has(op)) && (this.#home !== undefined || !boxHomeLineOps.has(op)));
  }

  /**
   * Starts Chrome on one blank tab and neko without a relay, and the home's look at the sign-in files. Chrome and neko start side by side: neko
   * needs only the display, so the box is up when the slower of the two is, not after both.
   */
  async start(): Promise<void> {
    await this.#home?.start();
    // A start whose logins are coming starts Chrome with them (`#replace`), or for the first call that needs it, or once the wait is over.
    const chromeStart = this.#awaitingLogins ? Promise.resolve(this.#waitForLogins()) : this.#startChrome();
    const [chrome, neko] = await Promise.allSettled([chromeStart, this.#neko.start(undefined)]);
    const rejected = [chrome, neko].find((started) => started.status === "rejected");
    if (rejected?.status === "rejected") {
      // What did start goes, so the broker exits and supervisord starts it anew: a neko left running would keep the process alive with no listener.
      await Promise.allSettled([this.#chrome.stop(this.#cdp), this.#neko.stop()]);
      throw rejected.reason;
    }
  }

  async stop(): Promise<void> {
    this.#stopWaiting();
    await this.#home?.stop();
    this.#computer.stop();
    await this.#pay.endAll();
    this.#logins.forget();
    this.views.forget();
    this.#viewWindows.clear();
    await this.#release().catch(() => undefined);
    this.#filler?.stop();
    filledValues.forget();
    await this.#chrome.stop(this.#cdp);
    await this.#neko.stop();
    this.#upload = undefined;
    this.#several.clear();
    await this.#downloads.stop();
    await rm(this.#uploads, { recursive: true, force: true }).catch(() => undefined);
  }

  connectionEnded(connection: number): void {
    this.#logins.connectionEnded(connection);
  }

  /**
   * Rule 17: a view call runs beside a task's call, never beside `logins_load`, which starts Chrome again. Giving the person control runs only
   * beside a call that changes nothing or one in the page of a window the hold leaves apart, so their hands never meet a call in flight. Taking
   * it back starts beside any, as while they held it no call ran in their window and one that waited past its budget would leave their hands
   * on the page; but until it ends (their hands let go, the screen's shape back, their window back) only a call that changes nothing starts
   * beside it, as their window is still theirs.
   */
  overlaps(view: RunningCall, task: RunningCall, starting: "view" | "task"): boolean {
    if (task.op === "logins_load") {
      return false;
    }
    // A picture of a window beside a call that offers, fills or submits in it would see the page between the offer and its end.
    if (boxStillLineOps.has(view.op) && HOLDS_PENDING.has(task.op)) {
      return false;
    }
    if (view.op === "view_control" || view.op === "view_close") {
      return this.#controlBeside(view, task, starting);
    }
    // Bringing a window to the front, never while a window opens or closes or its current tab changes, nor beside a call that decided by the views.
    // While the person holds control nothing is brought to the front (rules 125 and 159), and a take-back may wait behind this call at the edge.
    if (view.op === "view_open" || view.op === "view_show") {
      const opensTab = TAB_OPS.has(task.op) || (task.op === "open" && task.args.new === true);
      return this.views.control === "person" || (!DECIDED_BY_VIEWS.has(task.op) && !windowOps.has(task.op) && !opensTab);
    }
    return true;
  }

  #waitForLogins(): void {
    this.#loginsTimer = setTimeout(() => {
      this.#loginsTimer = undefined;
      // A Chrome that can't start now is started again by the first call that needs it.
      this.#browser().catch(() => undefined);
    }, this.#loginsWaitMs);
    this.#loginsTimer.unref?.();
  }

  #stopWaiting(): void {
    clearTimeout(this.#loginsTimer);
    this.#loginsTimer = undefined;
    this.#awaitingLogins = false;
  }

  // A new Chrome has none of the pages a pending fill was offered on: each lapses (rule 79).
  async #startChrome(): Promise<void> {
    this.#stopWaiting();
    this.#filler?.lapse();
    this.#pay.forgetCheckouts();
    await this.#pay.endAll();
    // A new Chrome holds no window: a hold the last one had, or a broker before this one left, is undone.
    this.#apart = false;
    await this.#desktops?.reset();
    this.#cdp = await this.#chrome.start();
    const driver = await BrowserDriver.attach(this.#cdp, this.#windowNumbers);
    this.#driver = driver;
    // Every download of this run of Chrome goes to the box's own folder (rule 136); a Chrome that won't say so downloads nothing the box keeps.
    await this.#downloads.attach(this.#cdp, (frameId) => driver.windowOfFrame(frameId)).catch(() => undefined);
    // A page that asks to print is made a PDF, kept as a download of its window (rule 137), with the person's hands checked as a look's are (rule 51).
    driver.keepsPrints({
      pending: () => this.#pending(),
      held: (window) => this.#personHas({ window }),
      keep: (frameId, file, bytes) => this.#downloads.made(frameId, file, bytes),
    });
  }

  // A Chrome that went away is started again, as after a load: one blank tab, tabs and refs numbered from the start.
  // A view call and a task's call may both find Chrome gone (rule 17): they wait for one start.
  async #browser(): Promise<{ cdp: Cdp; driver: BrowserDriver }> {
    // a start under way has set its new connection before its driver: wait for the whole of it
    await this.#restarting;
    if (this.#cdp === undefined || this.#driver === undefined || !this.#cdp.open || !this.#chrome.running) {
      this.#restarting ??= (async () => {
        // A Chrome that went away by itself took the session's cookies with it: the logins as last saved or loaded go back in, as a load puts them (rule 47).
        this.#restorePending ||= this.#noteWentAway();
        const logins = this.#restorePending ? this.#logins.kept : undefined;
        await this.#chrome.stop(undefined);
        this.#cdp?.close();
        if (logins !== undefined) {
          await this.#logins.unpack(logins);
        }
        await this.#startChrome();
        if (logins !== undefined) {
          const { cdp } = this.#running();
          // Its sandbox is read before the cookies go back, as a load's is (rule 59): one that doesn't hold has its logins taken out and not kept.
          if (await this.#sandboxHolds()) {
            await this.#logins.restoreCookies(cdp, logins);
          } else {
            await this.#withoutLogins(cdp);
          }
        }
        this.#restorePending = false;
      })().finally(() => {
        this.#restarting = undefined;
      });
      await this.#restarting;
    }
    if (this.#cdp === undefined || this.#driver === undefined) {
      throw failed("failed");
    }
    return { cdp: this.#cdp, driver: this.#driver };
  }

  /** Whether the last Chrome went away by itself (change `chrome-went-away`): its windows are noted as gone while its driver still knows them. */
  #noteWentAway(): boolean {
    if (!this.#chrome.wentAway) {
      return false;
    }
    const driver = this.#driver;
    if (driver !== undefined) {
      for (const name of driver.windowNames()) {
        this.#goneWithChrome.add(name);
      }
      this.#firstGoneWithChrome ||= driver.homeWindow() !== undefined;
      this.#driver = undefined;
    }
    return true;
  }

  /** A call for a window that went with its Chrome (change `chrome-went-away`): `not_found` that says so, on a connection that reads it. */
  #refuseGoneWindow(call: RunningCall): void {
    if (call.minor < CHROME_GONE_MINOR || !windowScopedOps.has(call.op)) {
      return;
    }
    this.#noteWentAway();
    const named = typeof call.args.window === "string" ? call.args.window : undefined;
    if (named === undefined ? this.#firstGoneWithChrome : this.#goneWithChrome.has(named)) {
      throw refused("not_found", CHROME_RESTARTED);
    }
  }

  /**
   * Giving control, only beside a call that changes nothing or one in the page of another window than the view's, which the hold of the view's
   * window leaves apart (a load there may outlast the hand-over's budget); taking it back, beside any, and only a call that changes nothing starts
   * beside either until it ends.
   */
  #controlBeside(view: RunningCall, task: RunningCall, starting: "view" | "task"): boolean {
    const givesControl = view.op === "view_control" && view.args.control === "person";
    if (!givesControl && !this.#takesBack(view)) {
      return true;
    }
    const changesNothing = classifyBoxOp(task.op)?.class === "see" && task.op !== "window_thumb";
    const window = typeof view.args.view === "string" ? this.views.windows.windowOf(view.args.view) : undefined;
    if (window !== undefined) {
      // A window's hold is made at once, with no hand-over to wait for: it starts beside any call that changes nothing or acts in another window's page
      // (one that reaches this window would meet the person's hands), for the hold is not in place until the take has run, and a task call that
      // meets it afterwards meets the hold's own check.
      return changesNothing || this.#driver?.reachesNow(window, { window: this.#driver.windowFor(task), inPage: ACTS_IN_PAGE.has(task.op) }) === false;
    }
    if (givesControl && starting === "view") {
      return changesNothing || this.#apartFromHold(view, task);
    }
    return givesControl || starting === "task" ? changesNothing : true;
  }

  // The call already runs, so rule 51's refusal at a call's start never meets it: only a window the hold leaves alone (and one that opens no tab)
  // may be left to finish, and only on a box that moves the held window at all (the hand-over checks that it did).
  #apartFromHold(view: RunningCall, task: RunningCall): boolean {
    // Control moving from another view's person would put their window back with their hands still live, beside the call.
    if (this.#desktops === undefined || this.views.control === "person" || !ACTS_IN_PAGE.has(task.op) || task.args.new === true) {
      return false;
    }
    const held = typeof view.args.view === "string" ? this.#viewWindows.get(view.args.view) : undefined;
    return held !== undefined && this.#driver?.apartFrom(held, this.#driver.windowFor(task)) === true;
  }

  /**
   * A take-back, or the close of its view, makes a hand-over to the person still waiting moot (rule 17). A window view's take is moot only by a
   * hand-back or close of a view of that same window: another window's hand-back never touches it.
   */
  overtakes(later: RunningCall, waiting: RunningCall): boolean {
    if (waiting.op !== "view_control" || waiting.args.control !== "person") {
      return false;
    }
    const handsBack = (later.op === "view_control" && later.args.control === "sylo") || later.op === "view_close";
    const window = this.#windowOfCall(waiting);
    if (window !== undefined) {
      return handsBack && this.#windowOfCall(later) === window;
    }
    return (later.op === "view_control" && later.args.control === "sylo") || (later.op === "view_close" && later.args.view === waiting.args.view);
  }

  /** A view call of another window than a window view's waiting one starts before it: the two touch nothing in common. */
  passes(later: RunningCall, waiting: RunningCall): boolean {
    const [a, b] = [this.#windowOfCall(later), this.#windowOfCall(waiting)];
    return a !== undefined && b !== undefined && a !== b;
  }

  // The window of the window view a view call names, none for a call on a neko view or of no view.
  #windowOfCall(call: RunningCall): string | undefined {
    return typeof call.args.view === "string" ? this.views.windows.windowOf(call.args.view) : undefined;
  }

  /**
   * Whether a view call takes control back from the person: `view_control` to your Sylo while they hold it (or while a hold or a shape of
   * theirs is left), or `view_close` of the view that holds it. Decided as the call starts and kept, as control has moved by the time it
   * ends; closing a view that holds nothing isn't one.
   */
  #takesBack(view: RunningCall): boolean {
    const kept = this.#takeBacks.get(view);
    if (kept !== undefined) {
      return kept;
    }
    const target = typeof view.args.view === "string" ? view.args.view : undefined;
    // A window view's hold comes back at once, with no desktop or screen to undo: no call in flight meets anything of it.
    if (target !== undefined && this.views.isWindowView(target)) {
      return false;
    }
    // One that finds a hold or a shape a failed take-back left also undoes them, which a call in flight must not meet.
    const leftOver = this.views.reshaped || this.#apart || this.#desktops?.holding === true || this.#driver?.heldWindow() !== undefined;
    if (view.op === "view_control") {
      // Another view's person holding control is theirs to keep: a take-back for this view changes nothing there.
      return this.views.control === "person" ? target === undefined || this.views.holds(target) : leftOver;
    }
    return (target !== undefined && this.views.holds(target)) || (this.views.control === "sylo" && leftOver);
  }

  async run(call: RunningCall): Promise<string> {
    if (boxLineFor(call.op, call.minor) !== undefined) {
      return this.#carryOut(call);
    }
    const running = this.#carryOut(call);
    this.#taskCalls.set(
      call,
      running.catch(() => undefined),
    );
    try {
      return await running;
    } finally {
      this.#taskCalls.delete(call);
    }
  }

  async #openLink(call: RunningCall): Promise<string> {
    if (await this.#personHas({ window: this.#driver?.windowFor(call), inPage: true })) {
      throw refused("person_active");
    }
    return (await this.#browser()).driver.openSigninLink(call);
  }

  async #carryOut(call: RunningCall): Promise<string> {
    this.#refuseGoneWindow(call);
    if (call.op === "view_control" || call.op === "view_close") {
      this.#takeBacks.set(call, call.args.control !== "person" && this.#takesBack(call));
    }
    if (pageActingOps.has(call.op)) {
      if (await this.#personHas({ window: this.#driver?.windowFor(call), inPage: ACTS_IN_PAGE.has(call.op) })) {
        throw refused("person_active");
      }
      return (await this.#browser()).driver.act(call);
    }
    switch (call.op) {
      case "observe": {
        const find = call.args.find;
        return (await this.#browser()).driver.observe({ ...(typeof find === "string" ? { find } : {}), minor: call.minor }, call);
      }
      case "extract":
        return (await this.#browser()).driver.extract(call);
      case "tabs_list":
        return (await this.#browser()).driver.tabs(call);
      case "window_new":
      case "window_close":
        return this.#windows(call);
      case "wait":
        return (await this.#browser()).driver.wait(call);
      case "look":
        return this.#look(call);
      case "look_part":
        return this.#lookPart(call);
      case "keep":
        return this.#keep(call);
      // A read's page shows in a window only while nobody watches: never on a view or under the person's hands (rule 64).
      case "read": {
        const { driver } = await this.#browser();
        try {
          return await driver.read(call, this.views.count === 0 ? "window" : "hidden", (browserContextId) => this.#downloads.keepOutOf(browserContextId));
        } finally {
          await this.#downloads.sweep();
        }
      }
      case "health":
        return this.#health();
      case "fill_offer":
      case "fill":
      case "fill_end":
        return this.#fills(call);
      // The link a site emailed the person, opened in the task's tab (rule 190): a navigation like an `open`, so the person's hands have the page first.
      case "open_signin_link":
        return this.#openLink(call);
      case "pay_offer":
      case "pay_start":
      case "pay_part":
      case "pay_fulfill":
      case "pay_end":
      case "pay_again":
      case "checkout_read":
      case "checkout_submit":
        return this.#pay.run(call);
      case "window_thumb":
        return this.#thumb(call);
      case "window_still":
        return this.#still(call);
      case "still_part":
        return this.#stillPart(call);
      case "downloads":
      case "download_part":
      case "download_end":
      case "upload":
        return this.#files(call);
      // The computer's line (rule 160): no page, window or view of Chrome's, and so no check of the person's hands.
      case "computer_run":
      case "computer_jobs":
      case "computer_output":
      case "computer_files":
      case "computer_put":
      case "computer_file":
      case "computer_take":
        return this.#computer.call(call);
      // The home's line (rule 172): its work is the home's alone, beside every other line.
      case "home_backup":
      case "home_key":
      case "home_restore":
      case "home_status":
        if (this.#home === undefined || call.minor < HOME_MINOR) {
          throw refused("unsupported");
        }
        return this.#home.call(call);
      default:
        return this.#own(call);
    }
  }

  // `keep` (rules 191 to 193), on a connection of minor 31 or more: a node's text written to the box's folder of keys under a name. Only the name, the page's
  // origin and the length come back; a Chrome that isn't running holds no page to read, and starting one would take the call past its budget.
  async #keep(call: RunningCall): Promise<string> {
    if (call.minor < KEEP_MINOR) {
      throw refused("unsupported");
    }
    if (this.#cdp === undefined || this.#driver === undefined || !this.#cdp.open || !this.#chrome.running) {
      throw refused("not_found");
    }
    const { value, origin } = await this.#driver.keptText(call);
    const name = String(call.args.as);
    try {
      const { replaced } = await this.#kept.keep(name, value, origin);
      return JSON.stringify({ kept: name, origin, length: [...value].length, replaced });
    } catch (error) {
      if (error instanceof Kept) {
        throw refused(KEPT_REFUSAL[error.why], error.why);
      }
      throw failed("failed");
    }
  }

  // `window_new` and `window_close` (rule 123), on a connection of minor 7 or more; like an op that acts on the page, they wait for a person who
  // holds control to hand it back (rule 125).
  async #windows(call: RunningCall): Promise<string> {
    if (call.minor < WINDOW_MINOR) {
      throw refused("unsupported");
    }
    // On the person's own desktop a new window opens behind theirs, on the first desktop; only the window they hold stays open under them.
    const named = call.op === "window_close" ? String(call.args.window ?? "") : undefined;
    if (windowOps.has(call.op) && (await this.#personHas({ window: named }))) {
      throw refused("person_active");
    }
    const { driver } = await this.#browser();
    return call.op === "window_new" ? driver.windowNew(call) : driver.windowClose(call);
  }

  // `window_thumb` (rules 157 and 158), on a connection of minor 18 or more: a window the person holds is theirs (rule 51), and a tab with a fill, a
  // payment or a checkout pending in it is not pictured; the driver checks the rest of what the tab holds.
  async #thumb(call: RunningCall): Promise<string> {
    return this.#pictureCall(call, BOX_THUMB_MINOR, (driver, pending) => driver.thumb(call, pending));
  }

  // The checks both pictures of a window share: the minor, a Chrome that runs, the window checked, the person's hands, and the tabs with a fill, a
  // payment or a checkout pending, which are never pictured.
  async #pictureCall<T>(call: RunningCall, since: number, take: (driver: BrowserDriver, pending: ReadonlySet<string>) => Promise<T>): Promise<T> {
    if (call.minor < since) {
      throw refused("unsupported");
    }
    // A still only looks: a Chrome that isn't running holds no window to picture, and starting one would take the box's turn past this call's budget.
    if (this.#cdp === undefined || this.#driver === undefined || !this.#cdp.open || !this.#chrome.running) {
      throw refused("not_found");
    }
    const driver = this.#driver;
    driver.checkWindow(call);
    if (await this.#personHas({ window: driver.windowFor(call) })) {
      throw refused("person_active");
    }
    return take(driver, this.#pending());
  }

  // The tabs with a fill, a payment or a checkout pending, which are never pictured nor printed (rules 137 and 158).
  #pending(): ReadonlySet<string> {
    const pending = new Set<string>();
    for (const place of this.#filler?.places() ?? []) {
      pending.add(place.field.targetId);
    }
    for (const target of this.#pay.pendingTargets()) {
      pending.add(target);
    }
    return pending;
  }

  /** The pictures `look` took in parts (rule 203), which `look_part` hands out. */
  readonly #looks = new KeptLooks();

  // `look` (rules 183 and 203): with `parts`, on a connection of minor 42 or more, the picture is kept here and the answer says how it is taken; otherwise it
  // rides in the answer, as it always did. Either way it is the driver's one picture of a look, taken under its checks and its cover.
  async #look(call: RunningCall): Promise<string> {
    if (call.minor < WHOLE_PAGE_MINOR || call.args.parts !== true) {
      return this.#pictureCall(call, POINTER_MINOR, (driver, pending) => driver.look(call, pending));
    }
    const { window, tab, taken } = await this.#pictureCall(call, POINTER_MINOR, (driver, pending) => driver.lookTaken(call, pending));
    return this.#looks.keep(window, tab, taken);
  }

  // `look_part` (rule 203), on a connection of minor 42 or more.
  #lookPart(call: RunningCall): string {
    if (call.minor < WHOLE_PAGE_MINOR) {
      throw refused("unsupported");
    }
    return this.#looks.part(call, this.#driver?.windowName(call));
  }

  /** The stills `window_still` took, which `still_part` hands out: the newest few, each kept a few minutes, so a window may close before its still is taken. */
  readonly #stills = new Map<string, { readonly bytes: Uint8Array; readonly at: number }>();
  #stillCount = 0;

  // `window_still` (rules 181 and 182), on a connection of minor 23 or more: the checks of `window_thumb`, then the picture is kept here for its parts.
  async #still(call: RunningCall): Promise<string> {
    const { window, tab, w, h, bytes } = await this.#pictureCall(call, BOX_STILL_MINOR, (driver, pending) => driver.still(call, pending));
    const now = Date.now();
    for (const [id, each] of this.#stills) {
      if (now - each.at > STILL_KEPT_MS) {
        this.#stills.delete(id);
      }
    }
    while (this.#stills.size >= MAX_KEPT_STILLS) {
      const oldest = this.#stills.keys().next().value;
      if (oldest === undefined) {
        break;
      }
      this.#stills.delete(oldest);
    }
    this.#stillCount += 1;
    const still = `s${this.#stillCount}`;
    this.#stills.set(still, { bytes, at: now });
    return JSON.stringify({ window, tab, w, h, still, size: bytes.length, parts: Math.ceil(bytes.length / STILL_PART_BYTES) });
  }

  // `still_part` (rule 182): the part of a kept still, as base64url; `not_found` for a still never taken, let go of or past its time, or a part it has not.
  #stillPart(call: RunningCall): string {
    if (call.minor < BOX_STILL_MINOR) {
      throw refused("unsupported");
    }
    const kept = this.#stills.get(String(call.args.still));
    const part = Number(call.args.part);
    if (kept === undefined || Date.now() - kept.at > STILL_KEPT_MS || (part - 1) * STILL_PART_BYTES >= kept.bytes.length) {
      throw refused("not_found");
    }
    return encodeBase64url(kept.bytes.subarray((part - 1) * STILL_PART_BYTES, part * STILL_PART_BYTES));
  }

  // A connection of an earlier minor takes none of a fill's ops (rule 75); while the person holds control, no `fill` types (rule 51).
  async #fills(call: RunningCall): Promise<string> {
    const filler = this.#filler;
    if (filler === undefined || call.minor < FILL_MINOR) {
      throw refused("unsupported");
    }
    const run = String(call.args.run ?? "");
    switch (call.op) {
      case "fill_offer":
        return this.#offer(filler, call);
      case "fill": {
        const place = filler.placeOf(String(call.args.fill ?? ""));
        if (await this.#personHas({ target: place?.field.targetId })) {
          throw refused("person_active");
        }
        return this.#fill(filler, call);
      }
      default:
        filler.end(run);
        return JSON.stringify({ run, ended: true });
    }
  }

  // `fill_offer` (rule 79): the field checked, the run's key made if it has none, and a new pending fill. Its answer holds no secret.
  async #offer(filler: Filler<FillPlace>, call: RunningCall): Promise<string> {
    const place = await (await this.#browser()).driver.fillPlace(call);
    const { pending, key } = filler.offer(String(call.args.run), place, place.kind);
    const username = place.username !== undefined;
    // A sign-in step that asks for the account's email or username alone says so on a connection of minor 37 or more (rule 78); below it, never.
    const identifier = place.identifier === true && call.minor >= IDENTIFIER_STEP_MINOR ? { identifier: true } : {};
    // A field that takes a new password says so (rule 210); an edge that reads no such member reads it as any other password's offer.
    const fresh = place.fresh === true && place.kind === "password" && place.identifier !== true ? { new: true } : {};
    const offer = { fill: pending.id, key: encodeBase64url(key), origin: place.origin, top: place.top, field: place.kind, username, ...identifier, ...fresh };
    // A group's offer, on a connection of minor 9 or more alone, says how many fields its code goes in (rule 132).
    return JSON.stringify(place.group === undefined ? offer : { ...offer, parts: place.group.length });
  }

  /**
   * `fill` (rule 80): the pending fill taken, so its seal is tried once; the seal opened by the core with the origins read now and the box's
   * clock; then the driver's checks and its typing. What the seal held stays in this call alone.
   */
  async #fill(filler: Filler<FillPlace>, call: RunningCall): Promise<string> {
    const pending = filler.take(String(call.args.fill));
    if (pending === undefined) {
      throw refused("not_found");
    }
    const { driver } = await this.#browser();
    // A pending fill lapses once its field's frame or tab goes (rule 79); on a sign-in page that moved on under it, its field is found again (rule 80).
    const now = await driver.fillPlaceNow(pending.place);
    const frames = now?.frames;
    const sealed = decodeBase64url(String(call.args.sealed));
    if (frames === undefined || sealed === undefined) {
      throw refused("not_found");
    }
    // The core takes origins of the crypto objects spec's form alone, and a frame of any other is one rule 77 refuses.
    if (!isOrigin(frames.frame.origin) || !isOrigin(frames.top.origin)) {
      throw refused("unsafe_frame");
    }
    const opening = filler.open(pending, { origin: frames.frame.origin, top: frames.top.origin, sealed });

    if (!opening.ok) {
      throw refused("bad_seal", DETAIL.test(opening.code) ? opening.code : undefined);
    }
    return JSON.stringify({ filled: await driver.fillIn(now?.place ?? pending.place, frames, opening.fill, call) });
  }

  // The downloads' ops and `upload` (rules 139 to 142), on a connection of minor 11 or more.
  async #files(call: RunningCall): Promise<string> {
    if (call.minor < DOWNLOAD_MINOR) {
      throw refused("unsupported");
    }
    switch (call.op) {
      case "downloads": {
        const { driver } = await this.#browser();
        await this.#downloads.sweep();
        return JSON.stringify({ downloads: this.#downloads.list(driver.windowName(call)) });
      }
      case "download_part":
        return encodeBase64url(await this.#downloads.part(String(call.args.download), Number(call.args.part)));
      case "download_end":
        await this.#downloads.end(String(call.args.download));
        return JSON.stringify({ download: String(call.args.download), ended: true });
      default:
        return this.#uploadPart(call);
    }
  }

  /**
   * `upload` (rule 142): its parts in order, as `logins_load` takes an archive's, each naming the field and the file as the first did; with the
   * last, the driver's checks of the node, then the file written to a folder of its own and the field set to it. Several files to one field (`several`,
   * change `hard-widgets`) are each written as their last part comes, and the field is set to them all with the last file's: a `first` begins them
   * again, and a `next` or `last` that doesn't follow its field's files is `out_of_order`. Refused while the person holds control, every part.
   */
  async #uploadPart(call: RunningCall): Promise<string> {
    if (await this.#personHas({ window: this.#driver?.windowFor(call) })) {
      throw refused("person_active");
    }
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
    this.#upload = upload;
    if (Number(part) < Number(parts)) {
      return JSON.stringify({ part, parts });
    }
    this.#upload = undefined;
    const bytes = Buffer.concat(upload.chunks);
    const whole = await this.#several.whole(several, field, () => this.#stage(String(file), bytes));
    if ("held" in whole) {
      return JSON.stringify(whole);
    }
    const { driver } = await this.#browser();
    await driver.upload(call, whole.before.length + 1, async () => [...whole.before, await this.#stage(String(file), bytes)]);
    return JSON.stringify({ uploaded: bytes.length });
  }

  // From minor 46 an upload's node is looked at with its first part (rule 142), so a press not judged costs one part, not the files.
  async #mayGo(call: RunningCall, several: unknown): Promise<void> {
    if (call.minor >= HARD_WIDGETS_MINOR && (several === undefined || several === "first")) {
      await (await this.#browser()).driver.uploadMayGo(call);
    }
  }

  // An upload's file, in a folder of its own, so a page that still holds an earlier file of the same name keeps what it chose.
  async #stage(file: string, bytes: Uint8Array): Promise<string> {
    this.#uploaded += 1;
    const folder = join(this.#uploads, String(this.#uploaded));
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const path = join(folder, uploadName(file));
    await writeFile(path, bytes, { mode: 0o600 });
    return path;
  }

  async #own(call: RunningCall): Promise<string> {
    const text = (name: string): string => String(call.args[name] ?? "");
    const number = (name: string): number => Number(call.args[name] ?? 0);
    switch (call.op) {
      case "logins_save": {
        const { cdp, driver } = await this.#browser();
        return this.#logins.save(cdp, call.connection, driver.lastActivity);
      }
      case "logins_part":
        return this.#logins.part(text("snapshot"), number("part"));
      case "logins_load":
        return this.#load(call);
      case "relay_set":
        return this.views.setRelay({ urls: call.args.urls as string[], username: text("username"), credential: text("credential") });
      case "view_open":
        return this.#viewOpen(call);
      case "view_show":
        return this.#viewShow(text("view"), call.minor);
      case "view_control":
        return this.#withHolders(await this.#viewControl(text("view"), text("control") === "person" ? "person" : "sylo", call.cancelled), call.minor);
      case "view_close": {
        if (this.views.isWindowView(text("view"))) {
          return this.#withHolders(await this.views.close(text("view")), call.minor);
        }
        this.#viewWindows.delete(text("view"));
        try {
          return this.#withHolders(await this.views.close(text("view")), call.minor);
        } finally {
          // control is back with your Sylo even when neko would not end the session
          if (this.views.control === "sylo") {
            await this.#release();
          }
        }
      }
      default:
        throw refused("unsupported");
    }
  }

  // From minor 36 a control or close answer names every window held after the call, either kind (change `window-views`), beside `holder`.
  #withHolders(answer: string, minor: number): string {
    if (minor < WINDOW_VIEWS_MINOR) {
      return answer;
    }
    return JSON.stringify({ ...(JSON.parse(answer) as Record<string, unknown>), holders: this.views.holders() });
  }

  // `view_show` (rule 159): the view's window comes to the front of the display again, as `view_open` (rule 125) brought it, so the view that is
  // being looked at shows its own window though another view was opened since. A person's hands are not moved under: while one holds control the
  // front window is theirs and nothing changes (`person_active`).
  async #viewShow(view: string, minor: number): Promise<string> {
    if (minor < VIEW_SHOW_MINOR) {
      throw refused("unsupported");
    }
    if (this.views.state(view) === "none") {
      throw refused("not_found");
    }
    // A window view shows its own window whatever is in front: there is nothing to bring forward.
    if (this.views.isWindowView(view)) {
      return JSON.stringify({ view, shown: true });
    }
    if (this.views.control === "person") {
      throw refused("person_active");
    }
    const { driver } = await this.#browser();
    const window = this.#viewWindows.get(view);
    if (window !== undefined) {
      if (!driver.hasWindow(window)) {
        throw refused("not_found");
      }
      await driver.showWindow(window);
    }
    return JSON.stringify({ view, shown: true });
  }

  // `view_control` (rule 50): a view brings the window it was opened on to the front when it gives control to the person, so their hands never
  // land in another task's window; a window that has gone since is `not_found`, and control stays with your Sylo.
  async #viewControl(view: string, control: "person" | "sylo", stop: AbortSignal): Promise<string> {
    if (this.views.isWindowView(view)) {
      return this.#windowControl(view, control, stop);
    }
    const window = this.#viewWindows.get(view);
    let dropped = false;
    if (control === "sylo") {
      return this.#takeBack(view);
    }
    if (this.views.state(view) !== "none") {
      const { driver } = await this.#browser();
      if (window !== undefined && !driver.hasWindow(window)) {
        throw refused("not_found");
      }
      // A neko view's hold is box-wide: every window view's hold comes back first, each holder told.
      await this.views.windows.takeBackAll();
      // Control moving from one view to another moves the hold: the other person's hands go, then the window they held goes back.
      if (this.views.control === "person") {
        // Their hands are gone once the reset is: a move that fails from here on leaves nobody holding control, never the one whose hands went.
        dropped = await this.#neko.reset().then(
          () => true,
          () => false,
        );
        if (dropped) {
          this.views.dropControl();
        }
      }
      await this.#release();
      if (window !== undefined) {
        // After the first person's hands went, a window that can't be shown is a failure, not the refusal (`refused` means nothing happened, rule 20).
        await driver.showWindow(window).catch((error: unknown) => {
          throw dropped ? failed("failed") : error;
        });
      }
      await this.#apartFor(driver, window);
      await this.#waitUnheld(driver, window, stop);
    }
    // A hand-over withdrawn, or stuck past its budget, gives the person nothing: your Sylo takes control back after it.
    if (stop.aborted) {
      await this.#release();
      throw cancelled();
    }
    try {
      return await this.views.setControl(view, control, stop);
    } catch (error) {
      await this.#release();
      throw error;
    }
  }

  // A call of another window that went on beside the hand-over was left to finish on the strength of a hold that leaves it apart. When the hold
  // did not take, the display does not show the person's desktop (a window manager that took the move and did nothing), or the window's tabs
  // are no longer outside the held Chrome windows, the person's hands wait for the call to end instead: no call but one that changes nothing
  // starts beside the hand-over, so nothing else meets them. The hold is then tried again, as with nothing in flight, and a box that still
  // can't move the window holds every window. The person is never refused for another task's work: a refusal here read as a silent snap-back.
  async #waitUnheld(driver: BrowserDriver, window: string | undefined, stop: AbortSignal): Promise<void> {
    const beside = [...this.#taskCalls].filter(([each]) => ACTS_IN_PAGE.has(each.op));
    if (beside.length === 0) {
      return;
    }
    await driver.settled();
    const apart = this.#apart && window !== undefined && beside.every(([each]) => driver.apartFrom(window, driver.windowFor(each)));
    if (apart && (await this.#desktops?.intact()) === true) {
      return;
    }
    await this.#release();
    await Promise.race([Promise.all(beside.map(([, ended]) => ended)), aborted(stop)]);
    if (stop.aborted) {
      return;
    }
    if (window !== undefined && driver.hasWindow(window)) {
      await driver.showWindow(window).catch(() => undefined);
    }
    await this.#apartFor(driver, window);
  }

  // `view_control` of a window view: the view holds its window and no other, or gives it back. Nothing moves between desktops, and every other window
  // runs as with nobody watching. A neko view's hold is box-wide and comes back first; a window another view holds is taken from it, which is told.
  async #windowControl(view: string, control: "person" | "sylo", stop: AbortSignal): Promise<string> {
    const windows = this.views.windows;
    const window = windows.windowOf(view);
    if (control === "sylo") {
      await windows.giveBack(view);
    } else {
      const { driver } = await this.#browser();
      if (window === undefined || !driver.hasWindow(window)) {
        await (window === undefined ? undefined : windows.windowGone(window));
        throw refused("not_found");
      }
      if (this.views.holder !== null) {
        await this.#takeBack(this.views.holder);
      }
      if (stop.aborted) {
        throw cancelled();
      }
      await windows.take(view);
    }
    const holder = window === undefined ? undefined : windows.holderOf(window);
    return JSON.stringify({ view, control, holder: holder ?? null });
  }

  // A take-back for a view that doesn't hold control, while another view's person does, leaves them holding it: a hand-over withdrawn before it
  // began, or one of a view that has since gone, is no reason to take their hands from the page. The answer's `holder` tells your Sylo.
  async #takeBack(view: string): Promise<string> {
    if (this.views.control === "person" && !this.views.holds(view)) {
      if (this.views.state(view) === "none") {
        throw refused("not_found");
      }
      return JSON.stringify({ view, control: "sylo", holder: this.views.holder });
    }
    // The person's hands go first, then their desktop: the other windows are never on show while the hands are theirs.
    const answer = await this.views.setControl(view, "sylo");
    await this.#release();
    return answer;
  }

  // The held window goes to the person's own desktop; a box that can't (no window manager to ask, a step that failed) holds every window instead.
  async #apartFor(driver: BrowserDriver, window: string | undefined): Promise<void> {
    const desktops = this.#desktops;
    if (desktops === undefined) {
      return;
    }
    try {
      await driver.hold(window, desktops);
      this.#apart = true;
    } catch {
      await this.#release();
    }
  }

  // The hold's desktop is undone: every window back on the first desktop, and the display's window in front again.
  async #release(): Promise<void> {
    this.#apart = false;
    if (this.#desktops?.holding === true) {
      await this.#desktops.release();
    }
    await this.#driver?.unhold();
  }

  /**
   * Whether a call waits for the person (rule 51): while a view's person holds control, one in or on a page of the window they hold, one whose
   * tabs reach their Chrome windows; every call, when their window isn't on a desktop of its own or the display no longer shows that desktop.
   */
  async #personHas(where: { readonly window?: string | undefined; readonly target?: string | undefined; readonly inPage?: boolean }): Promise<boolean> {
    if (this.views.control !== "person") {
      return this.#windowHeld(where);
    }
    const driver = this.#driver;
    const held = this.#apart ? driver?.heldWindow() : undefined;
    if (driver === undefined || held === undefined || this.#desktops === undefined || !(await this.#desktops.intact())) {
      return true;
    }
    if (where.target !== undefined) {
      return driver.holdsTarget(where.target);
    }
    return where.window === held || (await driver.touchesHeld(where.window, where.inPage === true));
  }

  /**
   * Whether a call could reach a window a window view's person holds (change `window-views`, rule 51 per window): one in it, one acting in the page whose
   * tab is in a Chrome window of its own tabs' links, or one on a tab of it. Every other window runs as with nobody watching. A held window that is gone
   * is let go of here, where it would otherwise refuse every call.
   */
  async #windowHeld(where: { readonly window?: string | undefined; readonly target?: string | undefined; readonly inPage?: boolean }): Promise<boolean> {
    const held = this.views.windows.held;
    if (held.length === 0) {
      return false;
    }
    const driver = this.#driver;
    if (driver === undefined) {
      return true;
    }
    for (const window of held) {
      if (!driver.hasWindow(window)) {
        await this.views.windows.windowGone(window);
      } else if (await driver.reaches(window, where)) {
        return true;
      }
    }
    return false;
  }

  // `view_open` (rules 49 and 125): the view is for the window the call names, or for the first window when it names none; that window is brought
  // in front of the display once the view is open, so the view shows it, unless the person holds control, whose hands the front window is not to
  // change under: a call that names a window is refused then.
  async #viewOpen(call: RunningCall): Promise<string> {
    const view = String(call.args.view ?? "");
    // A window view (change `window-views`) is the window's own: no relay, no neko session, no window brought forward, and a person's hold elsewhere
    // is no reason to refuse it.
    if (call.args.screencast === true) {
      const { driver } = await this.#browser();
      driver.checkWindow(call);
      // With no window the view is of the home window (the first window is not always `w1`: window numbers keep counting across Chrome's restarts), and the answer names it.
      const window = call.args.window === undefined ? driver.homeWindow() : String(call.args.window);
      if (window === undefined) {
        throw refused("not_found");
      }
      return this.views.openWindow(view, window);
    }
    const named = call.args.window !== undefined;
    const holding = this.views.control === "person";
    if (named && holding) {
      throw refused("person_active");
    }
    const { driver } = await this.#browser();
    driver.checkWindow(call);
    const window = named ? String(call.args.window) : driver.homeWindow();
    const opened = await this.views.open(view, window);
    if (window !== undefined) {
      this.#viewWindows.set(view, window);
      if (!holding) {
        await driver.showWindow(window);
      }
    }
    return opened;
  }

  // The last part replaces the logins and starts Chrome with them (rule 47): its commit point. Every tab closes and one blank tab opens.
  async #load(call: RunningCall): Promise<string> {
    // The logins are on their way: Chrome waits for the last part, not the wait's end.
    clearTimeout(this.#loginsTimer);
    this.#loginsTimer = undefined;
    const taken = await this.#logins.take({
      part: Number(call.args.part),
      parts: Number(call.args.parts),
      size: Number(call.args.size),
      format: String(call.args.format),
      data: String(call.args.data),
    });
    if ("answer" in taken) {
      return taken.answer;
    }
    if (call.cancelled.aborted) {
      throw cancelled();
    }
    if (Date.now() >= call.deadline) {
      throw failed("budget");
    }
    await this.#replace(taken.archive);
    return JSON.stringify({ loaded: taken.archive.bytes.length });
  }

  // A box that has not started Chrome yet starts it once, with the logins in place; one that runs it stops it first, and starts it again (rule 47).
  // Chrome's sandbox is read before the cookies go in (rule 59): a Chrome started with it that runs its renderers without it has loaded no page
  // yet, and its logins are taken out again before one could.
  async #replace(archive: Archive): Promise<void> {
    await this.#restarting;
    if (!this.#awaitingLogins) {
      await this.#chrome.stop(this.#cdp);
    }
    this.#cdp?.close();
    this.#cdp = undefined;
    this.#driver = undefined;
    await this.#logins.unpack(archive);
    try {
      await this.#startChrome();
    } catch (error) {
      // A Chrome that didn't start never had its sandbox read: the profile is left without the logins, so the next start is an ordinary one.
      await this.#chrome.stop(undefined);
      await this.#logins.clear();
      throw error;
    }
    const { cdp } = this.#running();
    if (!(await this.#sandboxHolds())) {
      await this.#withoutLogins(cdp);
      throw refused("unsupported", "unsandboxed");
    }
    await this.#logins.restoreCookies(cdp, archive);
  }

  // A Chrome whose renderers run without its sandbox has loaded no page yet: it is stopped, its logins taken out, and one is started without them.
  async #withoutLogins(cdp: Cdp): Promise<void> {
    await this.#chrome.stop(cdp);
    cdp.close();
    this.#cdp = undefined;
    this.#driver = undefined;
    await this.#logins.clear();
    await this.#startChrome();
  }

  // The Chrome a start just made, read anew: a field a start sets is not narrowed by what it held before.
  #running(): { readonly cdp: Cdp } {
    const cdp = this.#cdp;
    if (cdp === undefined) {
      throw failed("failed");
    }
    return { cdp };
  }

  // Whether the person's logins may be in this Chrome (rule 59): it runs its renderers in its sandbox, or the box turned the sandbox off, as only a box in
  // Docker does (rule 10). A renderer may come a moment after Chrome answers.
  async #sandboxHolds(): Promise<boolean> {
    if (this.#chrome.sandboxOff) {
      return true;
    }
    for (const until = Date.now() + RENDERER_WAIT_MS; ; ) {
      if (await this.#chrome.sandboxed()) {
        return true;
      }
      if (Date.now() >= until) {
        return false;
      }
      await delay(100);
    }
  }

  // Health (rule 56): Chrome's version, its sandbox as the kernel reports its renderers, the logins, the tabs, the views and who has control.
  async #health(): Promise<string> {
    // While the logins are awaited no Chrome runs, and asking how the box is starts none (rule 56).
    if (this.#awaitingLogins) {
      return JSON.stringify({ chrome: null, sandbox: false, logins: false, tabs: 0, views: this.views.count, control: this.views.anyHold ? "person" : "sylo" });
    }
    const { driver } = await this.#browser();
    return JSON.stringify({
      chrome: this.#chrome.version ?? "unknown",
      sandbox: await this.#chrome.sandboxed(),
      logins: this.#logins.loaded,
      tabs: driver.tabCount,
      views: this.views.count,
      control: this.views.anyHold ? "person" : "sylo",
    });
  }
}

/** Resolves once `signal` aborts (at once when it has). */
function aborted(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    signal.addEventListener("abort", () => resolve(), { once: true });
  });
}
