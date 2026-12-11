// Who holds each browser, as the views know it: the person of one view, nobody, or not known, one record for the box and one for the person's own
// Chrome, written only from the answers of the browser it is about. And which tasks were taken over and are still to be handed back. The views'
// control calls (the browser-box spec, rules 17 and 50) go through here, so that no case of them decides on its own what the other views lost.
//
//   state of a browser's record  free | view V | unknown(M): the views M, and no other, may hold control (an answer was lost, refused for its
//                                budget, or said nothing of who holds)
//   state of a task              held (taken over, to be handed back) | not held
//
//   event                                         record afterwards                                    tasks
//   take answered done, holder named              the holder it names (nobody: free)                   every held task of that browser but the holder's goes on
//   take answered done, no holder named           the view that was given control                      as above
//   take refused (no hands changed hands)         as it was                                            that view's task goes on unless a view of it may hold
//   take failed or lost                           unknown: M is the record's views and the view;       as above
//                                                  a take-back for the view is sent at once, waited
//                                                  for 10 s at most, which may say who holds; none
//                                                  to a box before minor 20 while another view may
//                                                  hold
//   take-back done, holder named                  the holder it names (nobody: free)                   as for a take
//   take-back done, no holder named               free for a box before minor 20 (it took control      as above
//                                                  from any holder); else the record less the view:
//                                                  a view V other than it stays, unknown(M) is
//                                                  unknown(M less it), and free when nothing is left
//   take-back or close refused not_found          the record less the view, as above                   as above
//   take-back or close refused otherwise, lost    unknown, M the record's views and the view           none until a later answer
//   hand back from the holder, or from a view      take-back as above                                  as above
//     in M while the record is unknown
//   hand back from a view that may not hold       nothing                                              nothing, except that a view of a task still held
//                                                                                                       when the record is free hands it back (no call
//                                                                                                       to the browser: it has nothing to give back)
//   view ends and `view_close` is answered        as for a close                                       its task stays held when its view held, else as above
//   task ends, or the person answers it in words  as before                                            that task is forgotten, never handed back here
//   box stopping, or the person's browser gone    free                                                 the tasks of that browser forgotten, no call made
//   hand-over withdrawn (holder hands back,       a take-back is sent for the withdrawn view           as for a take-back
//     closes, ends, its task ends; the view's
//     own hand-back, close or end)
//
// Invariants:
//  1. A task is handed back at most once, and a held task only when the record is known and no open view of it holds the browser. The one
//     exception is a take that failed and whose take-back found nothing out: its task goes on unless another open view of it may hold.
//  2. The edge treats a browser as free only when the browser said so, or the views that could hold it were all named and answered for.
//  3. A take-back never names a holder the browser did not name: another view's hold survives a withdrawn hand-over.
//  4. Whoever may hold (the holder, or a view in M) can always hand back, close or end and so take control back, until the record says otherwise.
//  5. A call the browser refused changes nothing, except that a view that isn't there holds nothing.
//  6. From box minor 36 each window is a record of its own (`box:<window>`), and the answers' `holders` are the whole truth of them: a window the box
//     does not name is free. A hold of one window never settles, hands back or refuses a task held in another; a task is handed back only when its own
//     window's record is known and names no view of it. In the person's Chrome the view opened on no window (its first window) keeps the record `chrome`,
//     which only that view's own answers and lease write: `holders` names windows only, so another window's answer never frees it.
// A browser (the box before minor 20, the person's Chrome before this answer member) that does not name the holder never makes a record free by
// being silent, except where its rule is known (`learn`).
import type { BrowserAnswer } from "@sylo/cli/context";

/**
 * The key of a record: `box` for the cloud box (a box before minor 36, whose views share one display), `box:<window>` for a window of a box that holds control
 * per window (change `window-views`), and `chrome` or `chrome:<window>` for the person's own Chrome: a hold of one window never touches another window's record
 * or tasks. A Chrome's window keys count only once one of its answers has carried `holders` (the extension holds per window then); until then, and for an
 * extension that never does, `chrome:<window>` is the one record `chrome`, as it always was.
 */
export type Browser = string;

/** The prefix of a box window's record. */
export const WINDOW_RECORD = "box:";
/** The prefix of a window's record in the person's own Chrome. */
export const CHROME_RECORD = "chrome:";

/** The prefix of the per-window records `browser` belongs to, if it is one. */
function prefixOf(browser: Browser): string | undefined {
  return [WINDOW_RECORD, CHROME_RECORD].find((prefix) => browser.startsWith(prefix));
}

/** The browsers whose records settle together: every record of the box, every record of the person's Chrome. */
function familyOf(browser: Browser): string {
  const prefix = prefixOf(browser);
  return prefix === undefined ? browser : prefix.slice(0, -1);
}

/** Who holds a browser. */
export type Owner =
  | { readonly kind: "free" }
  /** An answer was lost or said nothing: any view of `maybe` may hold control, and no other. */
  | { readonly kind: "unknown"; readonly maybe: ReadonlySet<string> }
  | { readonly kind: "view"; readonly id: string };

const FREE: Owner = Object.freeze({ kind: "free" });

/** The control calls: giving a view's person control, taking it back by `view_control`, and `view_close`. */
export type ControlCall = "person" | "sylo" | "close";

/** What the browser says of who holds control after a call: the view, `null` for nobody, undefined when it says nothing (rule 50). */
export function holderOf(text: string): string | null | undefined {
  try {
    const parsed = JSON.parse(text) as { holder?: unknown } | null;
    if (parsed === null || typeof parsed !== "object" || !("holder" in parsed)) {
      return undefined;
    }
    if (typeof parsed.holder === "string" || parsed.holder === null) {
      return parsed.holder;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

/** The windows the box says are held after a call, `{<window>: <view>}` (from minor 36, change `window-views`); undefined when it says nothing of them. */
export function holdersOf(text: string): ReadonlyMap<string, string> | undefined {
  try {
    const parsed = JSON.parse(text) as { holders?: unknown } | null;
    const held = parsed === null || typeof parsed !== "object" ? undefined : parsed.holders;
    if (held === null || typeof held !== "object" || Array.isArray(held)) {
      return undefined;
    }
    const holders = new Map<string, string>();
    for (const [window, view] of Object.entries(held)) {
      if (typeof view !== "string") {
        return undefined;
      }
      holders.set(window, view);
    }
    return holders;
  } catch {
    return undefined;
  }
}

export interface Learned {
  readonly browser: Browser;
  readonly call: ControlCall;
  /** The view the call named. */
  readonly view: string;
  readonly answer: BrowserAnswer;
  /** The browser is the box, of a minor before the views' line: a take-back of it takes control from whoever held it, and it says nothing of it. */
  readonly older: boolean;
}

export class Control {
  readonly #owner = new Map<Browser, Owner>();
  /** Whether the person's Chrome has told its holders per window: its windows are records of their own from then on. */
  #chromeByWindow: boolean = false;
  /**
   * Whether the one record `chrome` was last written for a view of a window (before the Chrome told its holders per window, every window is that record). Otherwise it
   * is the record of the view opened on no window (the Chrome's first window), which an answer of per-window holders never names (`holders` lists windows only).
   */
  #chromeOfWindow: boolean = false;
  /** The tasks taken over and not handed back or forgotten yet, and the browser each is in. */
  readonly #held = new Map<string, Browser>();

  /** The record `browser` names now: a Chrome's window is its one record until the Chrome has told its holders per window. */
  #key(browser: Browser): Browser {
    return browser.startsWith(CHROME_RECORD) && !this.#chromeByWindow ? "chrome" : browser;
  }

  /** Whether two keys name the same record. */
  same(a: Browser, b: Browser): boolean {
    return this.#key(a) === this.#key(b);
  }

  owner(browser: Browser): Owner {
    return this.#owner.get(this.#key(browser)) ?? FREE;
  }

  /** The browsers that have a record now. */
  browsers(): readonly Browser[] {
    return [...this.#owner.keys()];
  }

  /** The view that holds the browser, if the record names one. */
  holder(browser: Browser): string | undefined {
    const owner = this.owner(browser);
    return owner.kind === "view" ? owner.id : undefined;
  }

  /** The task was taken over in `browser`. */
  hold(runId: string, browser: Browser): void {
    this.#held.set(runId, browser);
  }

  /** The task isn't handed back from here: it ended, the person answered it in words, or it stays held as its holder's view went. */
  forget(runId: string): void {
    this.#held.delete(runId);
  }

  /** Nobody holds the browser (every window of the box, for `box`) and none of its tasks is to be handed back: its box stopped, or the person's browser went. */
  reset(browser: Browser): void {
    const of = (each: Browser): boolean => each === browser || each.startsWith(`${browser}:`);
    if (browser === "chrome") {
      this.#chromeByWindow = false;
      this.#chromeOfWindow = false;
    }
    for (const each of [...this.#owner.keys()].filter(of)) {
      this.#owner.delete(each);
    }
    for (const [run, where] of [...this.#held]) {
      if (of(where)) {
        this.#held.delete(run);
      }
    }
  }

  /** The record of a browser after a call it answered. */
  learn(learned: Learned): void {
    const { browser, call, view, answer } = learned;
    const before = this.owner(browser);
    const possible = new Set<string>(this.candidates(browser));
    // The view can't hold control now: it is out of what may hold it, and nobody is left when it was the only one.
    const without = (): Owner => {
      possible.delete(view);
      if (before.kind === "view") {
        return before.id === view ? FREE : before;
      }
      return possible.size === 0 || before.kind === "free" ? FREE : { kind: "unknown", maybe: possible };
    };
    const refused = answer.outcome === "refused";
    if (call === "person" && refused) {
      // A hand-over refused happened before anything did.
      return;
    }
    if (refused && answer.code === "not_found") {
      // A take-back or close of a view that isn't there has nothing to take back from it.
      this.#set(browser, without());
      return;
    }
    if (answer.outcome !== "done") {
      possible.add(view);
      this.#set(browser, { kind: "unknown", maybe: possible });
      return;
    }
    // A box that holds control per window names every window held after the call: that is the whole truth of its windows' records, the call's own among them.
    const holders = holdersOf(answer.text);
    if (holders !== undefined && this.#byWindow(browser, holders)) {
      return;
    }
    const holder = holderOf(answer.text);
    if (typeof holder === "string") {
      this.#set(browser, { kind: "view", id: holder });
    } else if (holder === null) {
      this.#set(browser, FREE);
    } else if (call === "person") {
      // The browser said nothing of who holds control: the view that was given it does.
      this.#set(browser, { kind: "view", id: view });
    } else {
      this.#set(browser, learned.older && call === "sylo" ? FREE : without());
    }
  }

  /**
   * Writes the windows' records from the windows the browser says are held after a call. True when `browser` is a window's record, whose record that settles;
   * a view of a box with no window of its own (`box`) rebuilds the box's windows and is read from `holder` besides.
   */
  #byWindow(browser: Browser, holders: ReadonlyMap<string, string>): boolean {
    const prefix = prefixOf(browser) ?? (browser === "box" ? WINDOW_RECORD : undefined);
    if (prefix === undefined) {
      return false;
    }
    if (prefix === CHROME_RECORD) {
      // (the one record a window's view wrote before is that window's, and goes; the record of the view on no window stays: no window's answer speaks of it)
      if (!this.#chromeByWindow && this.#chromeOfWindow) {
        this.#owner.delete("chrome");
      }
      this.#chromeByWindow = true;
    }
    this.#rebuild(prefix, holders);
    return browser !== "box";
  }

  #set(browser: Browser, owner: Owner): void {
    const key = this.#key(browser);
    if (key === "chrome") {
      this.#chromeOfWindow = browser !== "chrome";
    }
    if (owner.kind === "free") {
      this.#owner.delete(key);
    } else {
      this.#owner.set(key, owner);
    }
  }

  /** Every window record under `prefix` from the windows the browser says are held: a window it doesn't name is free. */
  #rebuild(prefix: string, holders: ReadonlyMap<string, string>): void {
    for (const browser of [...this.#owner.keys()]) {
      if (browser.startsWith(prefix) && !holders.has(browser.slice(prefix.length))) {
        this.#owner.delete(browser);
      }
    }
    for (const [window, id] of holders) {
      this.#owner.set(`${prefix}${window}`, { kind: "view", id });
    }
  }

  /** The views that may hold the browser: the holder the record names, or those of an unknown record. */
  candidates(browser: Browser): readonly string[] {
    const owner = this.owner(browser);
    if (owner.kind === "view") {
      return [owner.id];
    }
    return owner.kind === "unknown" ? [...owner.maybe] : [];
  }

  /** The record is unknown: the browser's answer was lost, or it said nothing; the hand-back or close of a view of it may find out. */
  unsure(browser: Browser): boolean {
    return this.owner(browser).kind === "unknown";
  }

  /**
   * The tasks to hand back now: every one held in `browser`'s family (the box's windows together) that no open view holds its own record for (`runOf` names
   * the task of a view). None for a task whose record is unknown. Each is forgotten as it is named, so it is handed back once.
   */
  settle(browser: Browser, runOf: (view: string) => string | undefined): string[] {
    const settled: string[] = [];
    for (const [run, where] of [...this.#held]) {
      const owner = this.owner(where);
      if (familyOf(where) !== familyOf(browser) || owner.kind === "unknown") {
        continue;
      }
      if (run !== (owner.kind === "view" ? runOf(owner.id) : undefined)) {
        this.#held.delete(run);
        settled.push(run);
      }
    }
    return settled;
  }

  isHeld(runId: string): boolean {
    return this.#held.has(runId);
  }
}
