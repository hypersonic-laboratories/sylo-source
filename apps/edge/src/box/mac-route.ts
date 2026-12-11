// Which browser a task's command goes to: the cloud box, or the person's own browser while its extension is connected. A task's current tab is in
// one of them and changes between two commands; the task code above (fill, pay, checkout, downloads, windows) is the same either way and sees only a box and a bridge.
import { CommandError } from "@sylo/cli/command";
import { THEIR_CHROME_LAB_HINT } from "@sylo/loop/chrome-gate";
import { BOX_HOSTS, type HostsPolicy, MAX_PAIRED_BROWSERS, shownName } from "@sylo/loop/hosts";
import { outsideAtHome } from "@sylo/loop/runs";
import { BOX_CHROME_VIEW_LINE_MINOR, boxStillLineOps, boxViewLineOps } from "@sylo/protocol/box/ops";
import { isComputerPlatform, type ListedHost } from "@sylo/protocol/client/frames";
import type { BoxBridge } from "../box-host.ts";
import type { Log } from "../log.ts";
import type { Kept } from "./life.ts";

/**
 * Why a task can't go to the person's own Chrome (the commands spec, rule 140): a fact about their browsers, or that the task is not one their own words
 * started (`outside`), which never uses their Chrome, whatever page it reads.
 */
export type ChromeRefusal = "outside" | "named_late" | "none" | "unknown" | "ambiguous" | "other_browser" | "declined";

/**
 * Their Chrome not connected, where your Sylo lives on their computer and has no browser of its own to go on in (the commands spec, rule 214):
 * nothing started, and nothing moves to a box.
 */
export function chromeMissingAtHome(): CommandError {
  return new CommandError({
    code: "not_connected",
    message: "Their Chrome is not connected to you right now.",
    hint: "Tell them nothing started because their Chrome isn't connected. Fix: open Chrome with the Sylo extension, or install it from Settings under Devices. Your Sylo lives on their computer, so there is no browser of your own to use instead.",
  });
}

/** What reaches for a browser of your Sylo's own where it lives on their computer, which has none (rule 214). */
export function noBrowserAtHome(): CommandError {
  return new CommandError({
    code: "unavailable",
    message: "Your Sylo lives on their computer and has no browser of its own.",
    hint: "Use their Chrome: start the task with --browser.",
  });
}

/** How long their Chrome has been away, in the words of the refusal's hint; none when it is not known. */
function awayWords(awayMs: number | undefined): string {
  if (awayMs === undefined) {
    return "";
  }
  const seconds = Math.max(1, Math.round(awayMs / 1000));
  return seconds < 90 ? ` (last connected about ${seconds} seconds ago)` : ` (last connected about ${Math.round(seconds / 60)} minutes ago)`;
}

/**
 * The error a command that names their Chrome fails with, in fixed words. `where.home` says your Sylo lives on their computer, with no browser of its
 * own to go on in: their Chrome not connected, or not theirs to use, starts nothing (rules 214 and 217).
 */
export function chromeRefusal(
  why: ChromeRefusal,
  browsers: readonly PairedBrowser[] = [],
  where: { readonly home?: boolean; readonly awayMs?: number } = {},
): CommandError {
  if (where.home === true && why === "none") {
    return chromeMissingAtHome();
  }
  if (where.home === true && why === "outside") {
    return outsideAtHome();
  }
  switch (why) {
    case "outside":
      return new CommandError({
        code: "not_allowed",
        message: "Only a task they asked for in their own words may use their Chrome.",
        hint: "Use your own browser. Use theirs only if they say so in a message of their own.",
      });
    case "named_late":
      return new CommandError({
        code: "not_allowed",
        message:
          "A task that has read a page no longer takes the name of a browser from it: only their own words, before anything is read, choose which of their browsers it works in.",
        hint: "Use --in chrome for the browser the task is in, or --in cloud, or tell them to ask again in a message of their own.",
      });
    case "other_browser":
      return new CommandError({
        code: "limit_reached",
        message: "A task is working in another of their browsers now, and a task in this one starts after it.",
        hint: "Tell them which task uses their other browser now, and offer to stop it so this starts there, or to use your own browser now. Never tell them to ask again later.",
      });
    case "none":
      return new CommandError({
        code: "not_connected",
        message: "Their Chrome is not connected to you right now.",
        hint: `Nothing opened there${awayWords(where.awayMs)}. ${THEIR_CHROME_LAB_HINT}`,
      });
    case "declined":
      return new CommandError({
        code: "not_allowed",
        message: 'Chrome ended Sylo\'s control of their Chrome for this task: its "started debugging this browser" bar was closed.',
        hint: "Go on in your own browser and say so in one short line. Don't say they cancelled it, and never ask them to press or click anything on Chrome's bar: its only button is Cancel. Use their Chrome again only for a task they ask for there in a new message.",
      });
    case "unknown":
      return browserNotFound({ kind: "none" }, browsers);
    case "ambiguous":
      return browserNotFound({ kind: "several" }, browsers);
  }
}

// The person's Chrome has the views' line and no other: its extension carries out no computer or home op and no window picture, and a connection
// of `BOX_CHROME_VIEW_LINE_MINOR` or later runs a view call beside a task's (rule 17), so a live view opens while the task's `wait` runs. A
// connection of an earlier minor takes every call in one line (`BoxBridge`'s `viewLineMinor`), whatever else it says.
const { stillLineOps: _boxStillLine, ...BOX_VIEWS_LINE } = BOX_HOSTS;
/** The second bridge's records, apart from the cloud box's. */
export const CHROME_HOSTS: HostsPolicy = Object.freeze({
  ...BOX_VIEWS_LINE,
  keyPrefix: "chrome.",
  // the view calls only: the extension runs no window picture (`boxStillLineOps`), computer op or home op
  line: (op: string) => (boxViewLineOps.has(op) && !boxStillLineOps.has(op) ? "views" : undefined),
});

/** The minor from which the person's Chrome gets the views' line: the chrome `BoxBridge`'s `viewLineMinor`. */
export const CHROME_VIEW_LINE_MINOR = BOX_CHROME_VIEW_LINE_MINOR;

export const WHERE_KEY = "browser.where";
/** The browser link a task last chose, kept: among the connected, the one a task goes to when the person's words and settings decide nothing (`pickChrome`). */
export const LAST_KEY = "browser.last";
/** The one browser link the person chose in their settings, kept with `where`: a task that names no browser goes to it, whichever connected last. A command never writes it. */
export const HOST_KEY = "browser.host";
export const WHERES = ["cloud", "chrome"] as const;
export type Where = (typeof WHERES)[number];

/** The developer route's path, which sets where browser tasks run. */
export const WHERE_DEV_PATH = "/dev/browser/where";

/** The word in a dev route's body, or undefined when it names neither place. */
export function readWhere(text: string): Where | undefined {
  try {
    const said: unknown = JSON.parse(text);
    const where = typeof said === "object" && said !== null ? (said as { where?: unknown }).where : undefined;
    return WHERES.find((each) => each === where);
  } catch {
    return undefined;
  }
}

/** The browser link a dev route's body names, if it names one. */
export function readHost(text: string): string | undefined {
  try {
    const said: unknown = JSON.parse(text);
    const host = typeof said === "object" && said !== null ? (said as { host?: unknown }).host : undefined;
    return typeof host === "string" && host !== "" && host.length <= 128 ? host : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The Chrome hosts linked on the computer a message was written on. `mark` is what the edge noted of the message: the desktop app's 12-character machine
 * id (rule 824), or the host id of the only computer of its kind online, a Mac or a Windows PC. The computer's id is that host's own `machine`, or the
 * mark itself, and a Chrome is on it when its `machine` is that id (or starts with a 12-character mark). It counts only when exactly one distinct machine
 * matches, so a mark two machines start with is unknown; no mark, no match or two give none. Never by label or address (client protocol, rule 825).
 * Offline hosts count: the computer has the Chrome.
 */
export function chromesOn(listed: readonly ListedHost[], mark: string | undefined): string[] {
  if (mark === undefined || mark === "") {
    return [];
  }
  const computer = listed.find((host) => isComputerPlatform(host.platform) && host.hostId === mark);
  const id = computer === undefined ? mark : computer.machine;
  if (id === undefined || id === "") {
    return [];
  }
  const fits = listed.filter(
    (host) => host.platform === "chrome" && host.machine !== undefined && (host.machine === id || (id.length === 12 && host.machine.startsWith(id))),
  );
  return new Set(fits.map((host) => host.machine)).size === 1 ? fits.map((host) => host.hostId) : [];
}

/**
 * One row for one computer's Chrome. A Chrome is listed under the id of the grant that paired it, so a Chrome paired again (its grant ran out, or the person
 * linked it a second time) is listed twice, under two labels, until the older grant ends. Hosts that say the same `machine` (client protocol, rule 825) are
 * one computer, and its Chrome is one row: the one connected, else the one seen last. A host with no `machine` is its own row, and the order is the list's.
 */
export function onePerComputer(chromes: readonly ListedHost[]): ListedHost[] {
  const best = new Map<string, ListedHost>();
  for (const host of chromes) {
    const key = host.machine === undefined || host.machine === "" ? `id:${host.hostId}` : `machine:${host.machine}`;
    const kept = best.get(key);
    const online = host.state !== "offline";
    const keptOnline = kept?.state !== "offline";
    if (kept === undefined || (online && !keptOnline) || (online === keptOnline && host.since > kept.since)) {
      best.set(key, host);
    }
  }
  const rows = new Set(best.values());
  return chromes.filter((host) => rows.has(host));
}

/** Why a link was picked (logged), in the order `pickChrome` tries them. */
export type ChromePickedBy = "named" | "own" | "here" | "saved" | "only" | "used" | "newest";

/** What `pickChrome` reads: the facts about the person's Chromes and the task, nothing else. */
export interface ChromeFacts {
  /** The host the task's `--in` name means; undefined when it named none. */
  readonly named: string | undefined;
  /** The link the task already chose. */
  readonly own: string | undefined;
  /** The browser links connected now, the most recently connected first: the only candidates, whatever else is known of them. */
  readonly connected: readonly string[];
  /** The link the person chose in Settings. */
  readonly saved: string | undefined;
  /** The link a task last chose (`LAST_KEY`): of the connected, the one a choice falls to when nothing else decides. */
  readonly used: string | undefined;
  /** The Chrome links on the computer the person wrote from, connected or not (`chromesOn`). */
  readonly here: readonly string[];
  /** Lab (rule 268): with none connected on the writing computer the choice goes on to the connected ones elsewhere, as it does for a person who wrote from none. */
  readonly anywhere?: boolean;
}

/** A choice that nothing the person said decides: the connected link a task used last, else the one connected most recently. Never none for a non-empty list. */
function recentOf(connected: readonly string[], used: string | undefined): { readonly link: string; readonly by: "used" | "newest" } | undefined {
  if (used !== undefined && connected.includes(used)) {
    return { link: used, by: "used" };
  }
  const [newest] = connected;
  return newest === undefined ? undefined : { link: newest, by: "newest" };
}

/** The Chrome on the writing computer among its connected links `near` (newest connection first): the one, else the one chosen in Settings among them, else the recent one; none connected is none. */
function pickHere(near: readonly string[], facts: ChromeFacts): { readonly link: string; readonly by: ChromePickedBy } | { readonly refusal: "none" } {
  const [first] = near;
  if (first === undefined) {
    return { refusal: "none" };
  }
  if (near.length === 1) {
    return { link: first, by: "here" };
  }
  return facts.saved !== undefined && near.includes(facts.saved) ? { link: facts.saved, by: "here" } : (recentOf(near, facts.used) ?? { refusal: "none" });
}

/**
 * The one place a Chrome is chosen for a task (the commands spec, rule 140), and it never asks. First match wins: the name the task gave (connected, else none); the link
 * the task already chose (connected, else none: never another); the Chrome on the computer the person wrote from, when it has one (one connected: it; several: the one
 * chosen in Settings among them, else the recent one among them; none connected: none, never another computer's); the one chosen in Settings while connected, which an
 * offline one lets pass; the only one connected; else the connected one a task used last, else the one connected most recently. A candidate is always a connected
 * link: what is known of a computer only orders them. Only none connected is a refusal.
 */
export function pickChrome(facts: ChromeFacts): { readonly link: string; readonly by: ChromePickedBy } | { readonly refusal: "none" } {
  const connected = new Set(facts.connected);
  if (facts.named !== undefined) {
    return connected.has(facts.named) ? { link: facts.named, by: "named" } : { refusal: "none" };
  }
  if (facts.own !== undefined) {
    return connected.has(facts.own) ? { link: facts.own, by: "own" } : { refusal: "none" };
  }
  if (facts.here.length > 0) {
    const near = pickHere(
      facts.connected.filter((link) => facts.here.includes(link)),
      facts,
    );
    if (!("refusal" in near) || facts.anywhere !== true) {
      return near;
    }
  }
  if (facts.saved !== undefined && connected.has(facts.saved)) {
    return { link: facts.saved, by: "saved" };
  }
  const [only] = facts.connected;
  if (facts.connected.length === 1 && only !== undefined) {
    return { link: only, by: "only" };
  }
  return recentOf(facts.connected, facts.used) ?? { refusal: "none" };
}

/** The most browsers a refusal lists, by their whole names (the prompt lists fewer, cut). */
const MAX_LISTED = 8;

/** A browser of the person's that is paired, by the name they gave its computer (as `hostName` shows it). */
export interface PairedBrowser {
  readonly hostId: string;
  readonly name: string;
  readonly online: boolean;
}

/** A name as it is matched: ignoring case, width and the white space in and around it. */
function nameKey(name: string): string {
  return name.normalize("NFKC").replace(/\s+/gu, " ").trim().toLowerCase();
}

/** The word the extension names a computer by when the person gave it none: it names no one computer, so it is never matched by part of it. */
const DEFAULT_NAME = "chrome";

export type BrowserFound =
  | { readonly kind: "one"; readonly hostId: string }
  | { readonly kind: "none" }
  /** `fits` are the whole names of browsers whose names the settings line showed alike, which the model can't tell apart without them. */
  | { readonly kind: "several"; readonly fits?: readonly string[] };

/** The name of the paired browser a task works in (`hostId`, the one the route chose), for the line that tells the person where it went on; none when no such browser is paired. */
export function nameOfBrowser(browsers: readonly PairedBrowser[], hostId: string | undefined): string | undefined {
  return hostId === undefined ? undefined : browsers.find((each) => each.hostId === hostId)?.name;
}

function soleOf(browsers: readonly PairedBrowser[]): PairedBrowser | undefined {
  return browsers.length === 1 ? browsers[0] : undefined;
}

/**
 * The paired browser the person named, as the model wrote the name from the settings line (both ends are `hostName`s). The browser of exactly
 * that name; of two of exactly one name, the connected one. Else, a name the model dropped or added whole words to ("Work laptop Chrome" for "Work
 * laptop", "laptop" for "Work laptop"): the one browser whose words hold the text's or are held by them, never a part of a word and never the
 * default name "Chrome". Never a guess: two that fit are `several`, and the model asks which.
 */
export function findBrowser(browsers: readonly PairedBrowser[], name: string): BrowserFound {
  const wanted = nameKey(name);
  if (wanted === "") {
    return { kind: "none" };
  }
  // The settings line shows a name cut to its token cap (`shownName`), and the model writes it back as shown. A whole name always wins; a cut
  // one counts only when no whole name is it, and then only when one browser's cut name is: two that cut alike are `several`, and the model asks.
  const whole = browsers.filter((each) => nameKey(each.name) === wanted);
  // The prompt was built when the turn began: if a browser was paired or removed since, the share of each name differs, so the other shares count too.
  const cutAs = (paired: number) => browsers.filter((each) => nameKey(shownName(each.name, paired)) === wanted);
  const cut =
    whole.length > 0
      ? []
      : [browsers.length, ...Array.from({ length: MAX_PAIRED_BROWSERS }, (_, at) => at + 1)].reduce<PairedBrowser[]>(
          (found, paired) => (found.length > 0 ? found : cutAs(paired)),
          [],
        );
  if (cut.length > 1) {
    return { kind: "several", fits: cut.map((each) => each.name) };
  }
  const exact = whole.length > 0 ? whole : cut;
  const sole = exact.length === 1 ? exact[0] : soleOf(exact.filter((each) => each.online));
  if (sole !== undefined) {
    return { kind: "one", hostId: sole.hostId };
  }
  if (exact.length > 0) {
    return { kind: "several" };
  }
  const words = new Set(wanted.split(" "));
  const near = browsers.filter((each) => {
    const key = nameKey(each.name);
    if (key === DEFAULT_NAME || wanted === DEFAULT_NAME) {
      return false;
    }
    const theirs = new Set(key.split(" "));
    const shared = [...theirs].filter((word) => words.has(word));
    // All the words of the shorter name are the longer's, and they are more than a stray letter or two.
    const held = shared.length === Math.min(theirs.size, words.size);
    return held && shared.join("").length >= 3;
  });
  const [fit] = near;
  if (fit === undefined) {
    return { kind: "none" };
  }
  return near.length === 1 ? { kind: "one", hostId: fit.hostId } : { kind: "several" };
}

/** The error a start with `--in <name>` fails with when the name finds no one browser, naming the browsers there are. */
export function browserNotFound(found: BrowserFound, browsers: readonly PairedBrowser[]): CommandError {
  const names = browsers
    .slice(0, MAX_LISTED)
    .map((each) => `"${each.name}"`)
    .join(", ");
  if (found.kind === "several") {
    return new CommandError({
      code: "unavailable",
      message: "More than one of their browsers goes by that name.",
      hint:
        found.fits === undefined
          ? "Ask them which one they mean; the names are the settings line's."
          : `Ask them which one they mean, then use its whole name: ${found.fits.map((name) => `"${name}"`).join(", ")}.`,
    });
  }
  return new CommandError({
    code: "not_found",
    message: "None of their browsers goes by that name.",
    hint:
      browsers.length === 0
        ? "They have no browser paired. Tell them in one line that their Chrome isn't connected to Sylo (opening or installing the Sylo extension in Chrome connects it) and ask whether to wait for it or to use Sylo's own browser (--in cloud); never switch on your own."
        : `Their browsers are ${names}. Use one of those names, or --in chrome for their own browser.`,
  });
}

/** What the route needs of the person's browser connection. */
export interface ChromeSide {
  /** Whether the browser link `hostId` is connected: none is, for no host. */
  connected(hostId?: string): boolean;
  /** The browser links connected now, the most recently connected first. */
  connectedHosts(): readonly string[];
  endpoint(hostId?: string): { readonly start: string } | undefined;
  /** The worker last admitted for the browser link `hostId`, connected or not, and whether it answers a repeated call id from what it kept. */
  session?(hostId: string): { readonly start: string; readonly calls: boolean } | undefined;
  /** What the browser link `hostId` said it speaks at the last hello, kept with its session: a hint while the bridge has not spoken to it since this instance woke. */
  minor?(hostId: string): number | undefined;
}

type Bridge = Pick<BoxBridge, "browser" | "ended" | "keysHeld" | "ready" | "minor" | "slots">;

export interface RouteParts {
  readonly kept: Kept;
  readonly cloud: { readonly bridge: Bridge };
  readonly chrome: {
    readonly side: ChromeSide;
    readonly bridge: Bridge;
    /** The paired browser a name means (the commands spec, rule 140); absent says none goes by any name. */
    named?(name: string): BrowserFound;
    /**
     * The browser links (connected or not) on the computer the person wrote from, for the task `runId` started on, else for the message being answered
     * now (`chromesOn`); empty when that computer is not known or has none. Missing reads as empty.
     */
    here?(runId?: string): readonly string[];
    /** Lab: their Chrome on any connected computer is a candidate, not only the one they wrote from (rule 268). */
    anywhere?(): boolean;
  };
  readonly log: Log;
}

/** The browser a task's next command works in, and the person's Chrome as a task reaches it. */
export type TaskBox = {
  /** Where a task's current tab is: the cloud box unless it went to the person's Chrome. */
  whereOf(runId: string): Where;
  /** The task's current tab is in `where` from now on (kept across a restart). */
  go(runId: string, where: Where): void;
  /** A task is gone for good: nothing is kept of where it worked. */
  released(runId: string): void;
  /** The tasks whose current tab is in the person's Chrome now. */
  chromeRuns(): readonly string[];
  /** The browser link a task works in, once it chose one: the one a command named for it, else the one the person chose or the only one connected. None for a task that chose none. */
  hostFor(runId: string): string | undefined;
  /** Whether the browser link `hostId` is the one the Chrome bridge serves now and is connected: a call for a task whose own browser is another gets nothing. */
  serving(hostId: string): boolean;
  /** A task's choice of a browser link that came to nothing (its open failed, and it has no tab there) is dropped, so it holds no browser against another task. */
  forget(runId: string): void;
  /**
   * The minor the person's Chrome speaks (the browser-box spec, rule 13): the bridge's, else the one its session record kept from the last hello. None while neither
   * is known, which is not "an old Chrome": `chromeReady` connects and learns it.
   */
  chromeMinor(): number | undefined;
  /** Connects to the person's Chrome the line serves, so its minor is learned; resolves once it said hello or the wait ended. */
  chromeReady(signal: AbortSignal): Promise<void>;
  /** The browser link the line serves now, which the session record of its windows and views is of. */
  chromeHost(): string | undefined;
  /** Whether the person's Chrome the task would use is connected now; with `on`, the one that name means. A reading only. */
  chromeLink(on?: string, runId?: string): ChromeRefusal | undefined;
  /** Why a task's call finds no Chrome of theirs to go to (`serving` says no): its browser isn't connected, or the line serves another. */
  chromeGap(runId: string): ChromeRefusal;
  /** The browser link a task asked for in their Chrome would work in, before it chose one (`on` names it); none while none would serve it. A reading only. */
  prospect(runId: string | undefined, on?: string): string | undefined;
  /**
   * Chooses the person's Chrome for one task: the one `on` names, else the one the task already works in, else the one the person chose or the only
   * one connected, else the one a task used last or connected most recently; or why it can't (it never asks which). It is the task's own choice: the person's saved choice and every other task are left as they are, and a task
   * does not start in a browser while another works in a different one, as the one Chrome line serves one browser at a time.
   */
  chooseChrome(runId: string, on?: string): Promise<ChromeRefusal | undefined>;
  /** The start of the connection to the Chrome the line serves, which names its windows; none while it is not connected. */
  chromeStart(): string | undefined;
  /** The start of the connection to the Chrome `host`, which is not the one the line serves; none while it is not connected. */
  chromeStartOf(host: string): string | undefined;
  /**
   * Whether the Chrome the task works in announced that it keeps the answer to each call by its id (`calls` in its admission): its link being away is then a
   * pause of the session, which a call waits out and asks again by its id, and only a new worker `start` ends. An older extension says nothing, and a call
   * that may have reached it is never sent a second time.
   */
  callsKept(runId: string): boolean;
  /** The worker `start` last admitted for the browser link the task works in, connected or not: the one a call made now would be answered by. None for a task with no link. */
  chromeWorker(runId: string): string | undefined;
};

export type TaskBridge = Pick<BoxBridge, "browser" | "ended" | "keysHeld" | "ready" | "minor">;

/** Where each live task's current tab is when it is in the person's Chrome, kept so a restart of the object puts a resumed task back there. */
const BOUND_KEY = "browser.bound";
const MAX_BOUND = 64;

/**
 * Which browser a task's commands go to: the cloud box, or the person's own Chrome, per command (the commands spec, rule 140). Nothing is bound to a
 * place and nothing moves: a task's current tab is in one browser, and `open --in` or a tab switch changes it between two commands.
 */
export class BrowserRoute {
  readonly #parts: RouteParts;
  /** The tasks whose current tab is in the person's Chrome, in the order they went there. */
  #inChrome: string[] | undefined;
  /** The browser link each task chose for itself (a command named it, or the task's own default was resolved): kept for the tasks in their Chrome, so a restart puts them back. */
  #hosts: Map<string, string> | undefined;
  // Choosing a link is one step at a time, so two commands that name browsers at once land on one.
  #line: Promise<unknown> = Promise.resolve();
  /** The tasks whose Chrome bar was closed (`declined`; Chrome reports a press on Cancel and a bar it closed itself alike): none of them works there again. Memory only, until the task ends. */
  readonly #declined = new Set<string>();

  constructor(parts: RouteParts) {
    this.#parts = parts;
    this.bridge = {
      browser: (work) => this.#bridgeFor(work.where ?? "cloud").browser(work),
      ended: (workId) => {
        parts.cloud.bridge.ended(workId);
        parts.chrome.bridge.ended(workId);
      },
      keysHeld: () => parts.cloud.bridge.keysHeld(),
      ready: (signal) => parts.cloud.bridge.ready(signal),
      get minor() {
        return parts.cloud.bridge.minor;
      },
    };
  }

  /** The person's choice: the cloud unless they chose their own browser. Kept for the settings route; a command names its browser itself. */
  where(): Where {
    return this.#parts.kept.get(WHERE_KEY) === "chrome" ? "chrome" : "cloud";
  }

  /** The browser link the person chose in their settings, which a task that names no browser goes to; none until they choose one. */
  host(): string | undefined {
    const kept = this.#parts.kept.get(HOST_KEY);
    return typeof kept === "string" && kept !== "" ? kept : undefined;
  }

  /** The browser link a task's current tab is in: the id the extension's link carries, which is the id of the `hands` grant. None for a tab of the cloud box. */
  hostOf(runId: string): string | undefined {
    return this.box.whereOf(runId) === "chrome" ? this.hostFor(runId) : undefined;
  }

  /** The browser link a task works in: the one it chose, else the person's choice. */
  hostFor(runId: string): string | undefined {
    return this.#chosen().get(runId) ?? this.host();
  }

  /**
   * The browser link the one Chrome line serves now: the one the tasks that chose a connected link work in (they all work in one, as a task is
   * refused another's), else the person's choice. A call for a task whose own link is another gets nothing (`serving`).
   */
  activeHost(): string | undefined {
    const links = [...this.#chosen().values()];
    return links.find((each) => this.#parts.chrome.side.connected(each)) ?? links[0] ?? this.host();
  }

  /** Whether a browser link is one the person chose or a task works in, so its connection going ends the use of it. */
  uses(hostId: string): boolean {
    return hostId === this.host() || [...this.#chosen().values()].includes(hostId);
  }

  /**
   * The person's choice in their settings: the place, and for their own browser the one link it is. A task that names one of their browsers with
   * `--in` (rule 140) uses a connected, granted link the person did not choose here, for that task only; the link's grant is what admits it.
   */
  setWhere(where: Where, host?: string): void {
    this.#parts.kept.put(WHERE_KEY, where);
    if (host !== undefined) {
      this.#parts.kept.put(HOST_KEY, host);
    }
    this.#parts.log("box.link", { result: "where", where });
  }

  /**
   * A browser link's grant is over for good (the phone ended it, the extension left, it expired, was removed or was unlinked): when it is the one
   * the person chose, the choice goes with it, so the next link is used under the usual rule (the only one connected, or one they choose). A link
   * nobody chose, or another link's ending while the chosen one stands, changes nothing. Answers whether the choice was cleared.
   */
  linkOver(hostId: string): boolean {
    for (const [runId, link] of [...this.#chosen()]) {
      if (link === hostId) {
        this.#chosen().delete(runId);
      }
    }
    this.#keepRuns();
    if (this.host() !== hostId) {
      return false;
    }
    this.#parts.kept.delete(HOST_KEY);
    this.#parts.log("box.link", { result: "chosen_over" });
    return true;
  }

  /**
   * The bar Chrome shows while Sylo works in the browser link `hostId` was closed (a press on Cancel, or Chrome itself): the tasks working there are stopped.
   * Each task that works in it or chose it may not use their Chrome again (`chooseChrome` refuses it as `declined`, a fallback and an `--in` among them),
   * and goes on in the cloud box from its next command, with nothing asked. The link, the person's choice and every other task stay. Answers those tasks.
   */
  declined(hostId: string): Promise<readonly string[]> {
    const result = this.#line.then(() => {
      const runs = [
        ...new Set([
          ...this.#chromeRuns().filter((runId) => this.hostFor(runId) === hostId),
          ...[...this.#chosen()].flatMap(([runId, link]) => (link === hostId ? [runId] : [])),
        ]),
      ];
      for (const runId of runs) {
        this.#declined.add(runId);
      }
      this.#parts.log("box.link", { result: "declined", tasks: runs.length });
      return runs;
    });
    this.#line = result.catch(() => undefined);
    return result;
  }

  /** Whether any task works in the person's browser now. */
  onChrome(): boolean {
    return this.#chromeRuns().length > 0;
  }

  /**
   * Whether a browser link's connection going ends the use of the person's browser: only the chosen link losing its last connection does. A connection of
   * another link, or of the chosen one while another of it stands, changes nothing.
   */
  losesBrowser(hostId: string, remaining: boolean): boolean {
    return this.uses(hostId) && !remaining;
  }

  /** The browser's connection went: the tasks keep their tab there, which now answers nothing, and fail with it. */
  chromeLost(): void {
    this.#parts.log("box.link", { result: "chrome_lost" });
  }

  /** How many tasks the cloud box takes at once; a task in the person's Chrome takes a place among them, as it holds a window there. */
  get slots(): number {
    return this.#parts.cloud.bridge.slots;
  }

  readonly box: TaskBox = {
    whereOf: (runId) => (this.#chromeRuns().includes(runId) ? "chrome" : "cloud"),
    go: (runId, where) => this.#go(runId, where),
    released: (runId) => this.#release(runId),
    chromeRuns: () => [...this.#chromeRuns()],
    hostFor: (runId) => this.hostFor(runId),
    serving: (hostId) => hostId === this.activeHost() && this.#parts.chrome.side.connected(hostId),
    forget: (runId) => {
      if (!this.#chromeRuns().includes(runId)) {
        this.#chosen().delete(runId);
      }
    },
    chromeMinor: () => {
      const host = this.activeHost();
      return this.#parts.chrome.bridge.minor ?? (host === undefined ? undefined : this.#parts.chrome.side.minor?.(host));
    },
    chromeReady: async (signal) => {
      await this.#parts.chrome.bridge.ready(signal);
    },
    chromeHost: () => this.activeHost(),
    chromeLink: (on, runId) => {
      const chosen = this.#resolve(runId, on);
      return "refusal" in chosen ? chosen.refusal : undefined;
    },
    chooseChrome: (runId, on) => this.#choose(runId, on),
    chromeGap: (runId) => this.#gap(runId),
    prospect: (runId, on) => {
      const chosen = this.#resolve(runId, on);
      return "host" in chosen ? chosen.host : undefined;
    },
    chromeStart: () => this.#chromeEndpoint()?.start,
    chromeStartOf: (host) => this.#parts.chrome.side.endpoint(host)?.start,
    callsKept: (runId) => {
      const host = this.hostFor(runId);
      return host !== undefined && this.#parts.chrome.side.session?.(host)?.calls === true;
    },
    chromeWorker: (runId) => {
      const host = this.hostFor(runId);
      return host === undefined ? undefined : this.#parts.chrome.side.session?.(host)?.start;
    },
  };

  readonly bridge: TaskBridge;

  #bridgeFor(where: Where): Bridge {
    return where === "chrome" ? this.#parts.chrome.bridge : this.#parts.cloud.bridge;
  }

  /**
   * Chooses the person's Chrome for one task by `pickChrome`: the browser `on` names, else the one the task already works in, else the Chrome on the
   * computer the person wrote from, else the one the person chose while it is connected, else the only one connected, else the one a task used last or
   * connected most recently. Why not, when it can't: none connected, a name that fits none or many, or another task working in another of their browsers. The choice is the task's own; the person's saved choice is never written from here.
   */
  #choose(runId: string, on: string | undefined): Promise<ChromeRefusal | undefined> {
    const result = this.#line.then((): ChromeRefusal | undefined => {
      if (this.#declined.has(runId)) {
        return "declined";
      }
      const chosen = this.#resolve(runId, on);
      if ("refusal" in chosen) {
        this.#parts.log("box.link", { result: chosen.refusal });
        return chosen.refusal;
      }
      this.#parts.log("box.link", { result: "picked", by: chosen.by });
      this.#chosen().set(runId, chosen.host);
      if (this.#last() !== chosen.host) {
        this.#parts.kept.put(LAST_KEY, chosen.host);
      }
      this.#keepRuns();
      return undefined;
    });
    this.#line = result.catch(() => undefined);
    return result;
  }

  // The link a task would use, or why it can't: `pickChrome` chooses, then a link a task works in is held against a task that wants another, so the one line serves one browser.
  #resolve(runId: string | undefined, on: string | undefined): { readonly host: string; readonly by: ChromePickedBy } | { readonly refusal: ChromeRefusal } {
    const found = this.#findNamed(on);
    if (found === "unknown" || found === "ambiguous") {
      return { refusal: found };
    }
    const side = this.#parts.chrome.side;
    // The one line serves one browser at a time, so the Chrome another task works in is the one "used" before any other.
    const busy = [...this.#chosen()].find(([other, link]) => other !== runId && side.connected(link));
    const picked = pickChrome({
      named: found,
      own: runId === undefined ? undefined : this.#chosen().get(runId),
      connected: side.connectedHosts(),
      saved: this.host(),
      used: busy?.[1] ?? this.#last(),
      here: this.#parts.chrome.here?.(runId) ?? [],
      ...(this.#parts.chrome.anywhere?.() === true ? { anywhere: true } : {}),
    });
    if ("refusal" in picked) {
      return picked;
    }
    for (const [other, theirs] of this.#chosen()) {
      if (other !== runId && theirs !== picked.link && side.connected(theirs)) {
        return { refusal: "other_browser" };
      }
    }
    return { host: picked.link, by: picked.by };
  }

  /** The browser link a task last chose, while one is kept. */
  #last(): string | undefined {
    const kept = this.#parts.kept.get(LAST_KEY);
    return typeof kept === "string" && kept !== "" ? kept : undefined;
  }

  #gap(runId: string): ChromeRefusal {
    const host = this.hostFor(runId);
    if (host === undefined) {
      return "none";
    }
    return this.#parts.chrome.side.connected(host) ? "other_browser" : "none";
  }

  // The host of the browser `on` names, none when it names none (undefined), or why it can't be used.
  #findNamed(on: string | undefined): string | undefined | "unknown" | "ambiguous" {
    if (on === undefined) {
      return undefined;
    }
    const want = this.#parts.chrome.named?.(on);
    if (want?.kind === "one") {
      return want.hostId;
    }
    return want?.kind === "several" ? "ambiguous" : "unknown";
  }

  #chromeEndpoint(): { readonly start: string } | undefined {
    const host = this.activeHost();
    return host === undefined ? undefined : this.#parts.chrome.side.endpoint(host);
  }

  // The tasks whose current tab is in the person's Chrome and the link each chose: the kept list (an older object's holds scoped entries and plain
  // places too, read as their place, in the person's chosen link).
  #load(): void {
    if (this.#inChrome !== undefined) {
      return;
    }
    const kept = this.#parts.kept.get(BOUND_KEY);
    const entries = typeof kept === "object" && kept !== null && !Array.isArray(kept) ? Object.entries(kept as Record<string, unknown>) : [];
    const chrome = entries.filter(
      ([, entry]) => entry === "chrome" || (typeof entry === "object" && entry !== null && (entry as { where?: unknown }).where === "chrome"),
    );
    this.#inChrome = chrome.map(([id]) => id);
    this.#hosts = new Map(
      chrome.flatMap(([id, entry]) => {
        const host = typeof entry === "object" && entry !== null ? (entry as { host?: unknown }).host : undefined;
        return typeof host === "string" && host !== "" ? [[id, host] as [string, string]] : [];
      }),
    );
  }

  #chromeRuns(): string[] {
    this.#load();
    return this.#inChrome as string[];
  }

  #chosen(): Map<string, string> {
    this.#load();
    return this.#hosts as Map<string, string>;
  }

  #keepRuns(): void {
    const chosen = this.#chosen();
    this.#parts.kept.put(
      BOUND_KEY,
      Object.fromEntries(this.#chromeRuns().map((id) => [id, chosen.has(id) ? { where: "chrome", host: chosen.get(id) } : "chrome"])),
    );
  }

  #go(runId: string, where: Where): void {
    const runs = this.#chromeRuns();
    const has = runs.includes(runId);
    if (where === "cloud" && !has) {
      return;
    }
    this.#inChrome = where === "chrome" ? [...runs.filter((id) => id !== runId), runId].slice(-MAX_BOUND) : runs.filter((id) => id !== runId);
    this.#keepRuns();
    this.#parts.log("box.link", { result: where === "chrome" ? "went" : "back", where });
  }

  /** A task is gone for good: its tab and the browser it chose go with it. */
  #release(runId: string): void {
    this.#declined.delete(runId);
    this.#chosen().delete(runId);
    this.#go(runId, "cloud");
  }
}
