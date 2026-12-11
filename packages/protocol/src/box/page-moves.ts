// Tells when the page of a window moved on by itself and settled: a tab of it went to another address, a tab closed, or a pop-up opened. A page
// handed to the person (a sign-in, a consent, a check) is theirs, and the task that handed it goes on when it moves, with no hand back. It holds
// nothing of any page: a window's signature is only the addresses' origin and path, compared and dropped, and what leaves is the window's name and
// how long ago it settled. Pure: the caller gives it the clock and the timers.

/** How long a window's page must stand still before it has settled on its new address: a redirect chain ends, a pop-up finishes loading. */
export const SETTLE_MS = 1_500;

/**
 * How long the person's hands must have been off a held view before a move of its page ends the hand-over: a sign-in's next step (an identifier, then its
 * password) comes seconds after a press, while they are still typing. The end of the hand-over is a page that moved on with nobody typing.
 */
export const INPUT_QUIET_MS = 5_000;

export interface PageMovesOptions {
  /** Told that `window`'s page settled on a new address `ago` ms ago. */
  readonly moved: (window: string, ago: number) => void;
  readonly now: () => number;
  /** Runs `run` after `ms`, and returns what cancels it. */
  readonly later: (ms: number, run: () => void) => () => void;
  /** How long a page must stand still before it has settled (`SETTLE_MS` when left out). */
  readonly settleMs?: number;
  /**
   * How long the person's hands must still be off the view before a move may be told, in ms (0 or none: they are off it). A sign-in's next step comes seconds after a press, while they are
   * typing: the move waits for that, and is looked at again when it does, so what is told is the page as it is then, never the page as it was when the wait began. Left out: no wait.
   */
  readonly quiet?: () => number;
  /**
   * Whether the addresses of a window that settled are still a page the person acts on (a sign-in's next step, a consent after a chooser, a password after an
   * identifier): the hand-over is not finished there, so the move is not told. Asked with the addresses and never kept. Left out: no page is one.
   */
  readonly holds?: (urls: readonly string[]) => boolean;
}

interface Watched {
  /** The signature the window's page was last said to have settled on. */
  reported: string;
  /** The signature it has now and since when, while it has not settled. */
  now: string;
  since: number;
  /** The addresses it has now (asked of `holds` when it settles; dropped with the window). */
  urls: readonly string[];
  cancel: (() => void) | undefined;
}

// An address's scheme, then for a web page its host (no user part), port and path. No URL parser, so this runs wherever the protocol does, the phones' JavaScript included.
const ADDRESS = /^([a-z][a-z0-9+.-]*):(?:\/\/(?:[^/?#@]*@)?([^/?#:]*)(?::(\d*))?([^?#]*))?/i;
const DEFAULT_PORTS: Readonly<Record<string, string>> = { http: "80", https: "443" };

/** A tab's address as the signature keeps it: the origin and path of a web page (never a query or a fragment), the scheme alone of any other. */
export function placeOf(url: string): string {
  const match = url.match(ADDRESS);
  if (match === null) {
    return "";
  }
  const scheme = (match[1] ?? "").toLowerCase();
  if (scheme !== "http" && scheme !== "https") {
    return `${scheme}:`;
  }
  const port = match[3] === undefined || match[3] === "" || match[3] === DEFAULT_PORTS[scheme] ? "" : `:${match[3]}`;
  return `${scheme}://${(match[2] ?? "").toLowerCase()}${port}${match[4] === "" ? "/" : match[4]}`;
}

/** A window's signature: the places of its tabs, in order of address, so which tab is which does not matter and a tab closing or opening does. */
export function signatureOf(urls: readonly string[]): string {
  return urls.map(placeOf).sort().join("\n");
}

export class PageMoves {
  readonly #options: PageMovesOptions;
  readonly #windows = new Map<string, Watched>();

  constructor(options: PageMovesOptions) {
    this.#options = options;
  }

  /** The window's tabs, as their addresses are now: any call that changes what a window holds says it. The first look at a window is its baseline, not a move. */
  changed(window: string, urls: readonly string[]): void {
    const signature = signatureOf(urls);
    const kept = this.#windows.get(window);
    if (kept !== undefined) {
      // (a query or a fragment is no move, but it is what the address is now: `holds` reads the addresses as they are)
      kept.urls = urls;
    }
    if (kept === undefined) {
      this.#windows.set(window, { reported: signature, now: signature, since: this.#options.now(), urls, cancel: undefined });
      return;
    }
    if (signature === kept.now) {
      return;
    }
    kept.cancel?.();
    kept.now = signature;
    kept.since = this.#options.now();
    if (signature === kept.reported) {
      // Back where it settled before: nothing moved.
      kept.cancel = undefined;
      return;
    }
    kept.cancel = this.#options.later(this.#options.settleMs ?? SETTLE_MS, () => this.#settled(window, kept));
  }

  /** The window is gone: its page is no more to watch. */
  forget(window: string): void {
    this.#windows.get(window)?.cancel?.();
    this.#windows.delete(window);
  }

  #settled(window: string, watched: Watched): void {
    watched.cancel = undefined;
    if (this.#windows.get(window) !== watched || watched.now === watched.reported) {
      return;
    }
    // A step inside a sign-in is not the end of it: the page is still the person's, and `reported` stays where the hand-over began, so the move that leaves it is told.
    if (this.#options.holds?.(watched.urls) === true) {
      return;
    }
    // Their hands are on the view: wait for them to be off it, and look again then (a `changed` in between cancels this wait and starts the settling over).
    const wait = this.#options.quiet?.() ?? 0;
    if (wait > 0) {
      watched.cancel = this.#options.later(wait, () => this.#settled(window, watched));
      return;
    }
    watched.reported = watched.now;
    this.#options.moved(window, Math.max(0, this.#options.now() - watched.since));
  }

  /** Every timer let go of. */
  stop(): void {
    for (const watched of this.#windows.values()) {
      watched.cancel?.();
    }
    this.#windows.clear();
  }
}
