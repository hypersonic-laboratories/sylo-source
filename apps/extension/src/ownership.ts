// Whose a tab is: Sylo's, or the person's hand. This module holds the facts and answers one question, `mayClose(tabId)`. It calls no `chrome.*`, so it is
// tested on its own; `DebuggerCdp` feeds it what Chrome says (a tab made, a window focused, a tab activated) and what Sylo itself did, and asks it before any tab
// is removed (`#closeOwned`, the one place a tab of Sylo's is closed).
//
// A tab leaves Sylo's hands the moment the person does something in it: a key or a press in its page, or a navigation from Chrome's own address bar (`input`), or a
// drag out of Sylo's window or group. Looking at it is not taking it: a focus of its window or its coming to the front leaves a tab whose page tells Sylo of the
// person's input (`watching`) Sylo's, so a task's window the person clicks on, or that Chrome hands the focus to, is still the task's and closes with it. Only a tab
// whose page can't tell (no debugger on it) is taken by a focus or an activation in the focused window, as the person may be typing in it unseen.
// What Sylo itself does in the same instant (it makes a window unfocused, it activates a tab for the driver, it presses or types) is Sylo's and never reads as a hand.

/** How long after Sylo itself made a window or activated a tab the event Chrome sends for it is Sylo's own, not the person's. */
export const SELF_ACT_MS = 1000;
/** How long after a command of Sylo's ended on a tab a tab that page opened is still the page's answer to it, and so Sylo's. */
export const ADOPT_MS = 2000;
/** How long after a command of Sylo's that acts on a page ended an input the page reports is still Sylo's own (its event reaches the extension after the command). */
export const SELF_INPUT_MS = 1000;
/**
 * How many spans of Sylo's own commands a tab holds before its notes should be read (`crowded`), so the spans a read has settled can go (`read`). Spans are dropped
 * by time, never by count alone: a span dropped while a note in it is unread would make Sylo's own press read as the person's.
 */
export const SPANS_BEFORE_READ = 16;
/** The most spans a tab ever holds, only so a page that can never be read can't grow them without end; far more than any read leaves. */
const SPANS_MAX = 4096;

/** What `Ownership` needs of a tab Chrome describes. */
export interface TabFacts {
  readonly id: number;
  readonly windowId: number;
  readonly active?: boolean;
}

export class Ownership {
  /** Sylo's tabs. */
  readonly #owned = new Set<number>();
  /** Tabs the person took: owned no longer in effect, kept until the tab is let go of so no path closes it in between. */
  readonly #taken = new Set<number>();
  /** Tabs the person holds on Sylo's behalf through Take control in a view: never closed, however they were reached, and handed back later. */
  readonly #held = new Set<number>();
  /** Tabs whose page tells Sylo of the person's own input (`input`): a focus or an activation alone never takes one. */
  readonly #watched = new Set<number>();
  /**
   * Whether the task of a tab is asking for the person now (the edge's word, `Desired.asking`): the tab is held for as long as it does, whatever else holds it. Answered
   * by the one that knows which window a tab is in, when asked and never kept, so a tab a window opens later is covered.
   */
  #asked: (tabId: number) => boolean = () => false;
  /** The windows Sylo made, and those of them the person has used. */
  readonly #made = new Set<number>();
  readonly #touched = new Set<number>();
  /** The tab in front in each window, as the activation events say. */
  readonly #front = new Map<number, number>();
  /** When Sylo itself last made a window or activated a tab, by id. */
  readonly #selfTab = new Map<number, number>();
  readonly #selfWindow = new Map<number, number>();
  /**
   * The tab Sylo itself brought to the front of each window (a view handing the person the browser) while the person has done nothing in that window since: the window's
   * focus and the tab's place in front are Sylo's own act, not the person's use of it. Gone the moment Chrome reports a focus or an activation that is not Sylo's.
   */
  readonly #fronted = new Map<number, number>();
  /** Commands of Sylo's under way on each tab, and when the last one ended. */
  readonly #acting = new Map<number, number>();
  readonly #endedAt = new Map<number, number>();
  /** The last spans of each tab in which a command of Sylo's acted on it (an end absent while one still does): an input noted in one is Sylo's own. */
  readonly #spans = new Map<number, { readonly from: number; to: number | undefined }[]>();
  #focused: number | undefined;

  /** What says whether the task of a tab is asking for the person. */
  asking(asked: (tabId: number) => boolean): void {
    this.#asked = asked;
  }

  /** The tab is Sylo's: made by it, or adopted (`adopts`). */
  owned(tab: TabFacts): void {
    this.#owned.add(tab.id);
    this.#taken.delete(tab.id);
    if (tab.active === true) {
      this.#front.set(tab.windowId, tab.id);
    }
  }

  /** Sylo made the window, unfocused: the events Chrome sends for it are Sylo's own, and it is a window a task tab may be made in until the person uses it. */
  madeWindow(windowId: number, at = Date.now()): void {
    this.#made.add(windowId);
    this.#selfWindow.set(windowId, at);
  }

  /** Whether a task tab may be made in this window: Sylo made it, the person has not used it. Never a window that merely holds a tab Sylo adopted. */
  isHome(windowId: number): boolean {
    return this.#made.has(windowId) && !this.#touched.has(windowId);
  }

  /** Whether the person has used the window. */
  touched(windowId: number): boolean {
    return this.#touched.has(windowId);
  }

  /** The window has gone. */
  windowGone(windowId: number): void {
    this.#fronted.delete(windowId);
    this.#made.delete(windowId);
    this.#touched.delete(windowId);
    this.#front.delete(windowId);
    this.#selfWindow.delete(windowId);
    if (this.#focused === windowId) {
      this.#focused = undefined;
    }
  }

  /** Sylo is about to activate this tab itself (`Target.activateTarget`, bringing a view's tab forward): the activation that follows is not the person's. */
  selfActivate(tabId: number, at = Date.now()): void {
    this.#selfTab.set(tabId, at);
  }

  /** Sylo is about to focus this window itself: the focus event that follows is not the person's. */
  selfFocus(windowId: number, at = Date.now()): void {
    this.#selfWindow.set(windowId, at);
  }

  /**
   * Sylo brings the tab to the front of its window and focuses the window (a view handing the person the browser). The window stays focused with that tab in front after
   * the person hands the browser back, and that is not the person using the tab: `fronted` says so until Chrome reports something the person did.
   */
  selfFront(tabId: number, windowId: number, at = Date.now()): void {
    this.selfActivate(tabId, at);
    this.selfFocus(windowId, at);
    this.#fronted.set(windowId, tabId);
  }

  /** Whether the tab is in front of its window only because Sylo put it there and nothing the person did has been seen in the window since. */
  fronted(tabId: number, windowId: number): boolean {
    return this.#fronted.get(windowId) === tabId;
  }

  /** Chrome says a window gained focus (a negative id: none of Chrome's windows has it). Answers the tabs the person took by it. */
  focusChanged(windowId: number, at = Date.now()): number[] {
    if (windowId < 0) {
      this.#focused = undefined;
      return [];
    }
    this.#focused = windowId;
    if (this.#byUs(this.#selfWindow.get(windowId), at)) {
      return [];
    }
    // (a focus that is not Sylo's: the person is in the window now, whatever Sylo had put in front of it)
    this.#fronted.delete(windowId);
    const front = this.#front.get(windowId);
    // (a look at a tab whose page would tell of a key or a press, or at a window whose front tab no event has named yet: nothing is taken, and the window stays one a
    // task tab may be made in; the activation that names the front tab decides)
    if (front === undefined || this.#watchedOwn(front)) {
      return [];
    }
    if (this.#made.has(windowId)) {
      this.#touched.add(windowId);
    }
    return front !== undefined && this.#take(front) ? [front] : [];
  }

  /** Chrome says a tab became the front tab of a window. Whether the person took it by that. */
  activated(tabId: number, windowId: number, at = Date.now()): boolean {
    this.#front.set(windowId, tabId);
    if (this.#byUs(this.#selfTab.get(tabId), at) || this.#byUs(this.#selfWindow.get(windowId), at)) {
      // (Sylo's own switch of tabs in a window it fronted: the new front tab is Sylo's front still)
      if (this.#fronted.has(windowId)) {
        this.#fronted.set(windowId, tabId);
      }
      return false;
    }
    this.#fronted.delete(windowId);
    if (this.#focused !== windowId || this.#watchedOwn(tabId)) {
      return false;
    }
    if (this.#made.has(windowId)) {
      this.#touched.add(windowId);
    }
    return this.#take(tabId);
  }

  /** Whether the tab's page tells Sylo of the person's input now (`DebuggerCdp`'s hand watch, which lasts while the debugger is on the tab). */
  watching(tabId: number, on?: boolean): boolean {
    if (on === true && this.#owned.has(tabId)) {
      this.#watched.add(tabId);
    } else if (on === false) {
      this.#watched.delete(tabId);
    }
    return this.#watched.has(tabId);
  }

  /**
   * The page of a tab noted a key or a press of the person's own at `at` (an event the browser marks trusted), or Chrome's address bar took it somewhere. Answers whether
   * the person took the tab by it: never for one inside a span a command of Sylo's acted on the tab or just after (`SELF_INPUT_MS`), as Sylo's own presses are trusted too.
   */
  input(tabId: number, windowId: number, at = Date.now()): boolean {
    if (!this.#owned.has(tabId)) {
      return false;
    }
    if ((this.#spans.get(tabId) ?? []).some(({ from, to }) => at >= from && at <= (to ?? Number.POSITIVE_INFINITY) + SELF_INPUT_MS)) {
      return false;
    }
    this.#fronted.delete(windowId);
    if (this.#made.has(windowId)) {
      this.#touched.add(windowId);
    }
    return this.#take(tabId);
  }

  /** The window Chrome last said has the focus. */
  focusedWindow(): number | undefined {
    return this.#focused;
  }

  #watchedOwn(tabId: number): boolean {
    return this.#owned.has(tabId) && this.#watched.has(tabId);
  }

  /** A command of Sylo's that acts on the page (a press, a key, a script, a navigation) began on the tab. */
  commandBegan(tabId: number, at = Date.now()): void {
    const count = this.#acting.get(tabId) ?? 0;
    this.#acting.set(tabId, count + 1);
    if (count === 0) {
      const spans = this.#spans.get(tabId) ?? [];
      const last = spans.at(-1);
      // (a span that starts within SELF_INPUT_MS of the last one's end is the same cover as the two: one span is kept)
      if (last?.to !== undefined && at - last.to <= SELF_INPUT_MS) {
        last.to = undefined;
      } else {
        spans.push({ from: at, to: undefined });
      }
      this.#spans.set(tabId, spans.length > SPANS_MAX ? spans.slice(-SPANS_MAX) : spans);
    }
  }

  /**
   * The tab's notes were read (and emptied) by a read sent at `at`: every note after it is at `at` or later, so a span that ended more than `SELF_INPUT_MS` before it
   * covers no note left to read, and goes.
   */
  read(tabId: number, at = Date.now()): void {
    const spans = this.#spans.get(tabId);
    if (spans !== undefined) {
      this.#spans.set(
        tabId,
        spans.filter(({ to }) => to === undefined || to + SELF_INPUT_MS >= at),
      );
    }
  }

  /** Whether the tab holds enough spans that its notes should be read now, so the spans a read settles can go. */
  crowded(tabId: number): boolean {
    return (this.#spans.get(tabId)?.length ?? 0) >= SPANS_BEFORE_READ;
  }

  /** And ended. */
  commandEnded(tabId: number, at = Date.now()): void {
    const left = (this.#acting.get(tabId) ?? 1) - 1;
    if (left > 0) {
      this.#acting.set(tabId, left);
    } else {
      this.#acting.delete(tabId);
      const last = this.#spans.get(tabId)?.at(-1);
      if (last !== undefined && last.to === undefined) {
        last.to = at;
      }
    }
    this.#endedAt.set(tabId, at);
  }

  /**
   * Whether a tab that `opener` opened is Sylo's. Only when the opener is Sylo's still, a command of Sylo's was acting on it (or ended on it within `ADOPT_MS`: the page's
   * answer to it), and the tab did not come up in front in the window the person is working in. Any other tab is the person's: opened by their hand from a page of Sylo's.
   * A tab opened through a view that holds the browser for the person comes up in front of the window they are in, and is Sylo's all the same (the view shows it).
   */
  adopts(opener: number, tab: TabFacts, at = Date.now()): boolean {
    if (!this.#owned.has(opener) || this.#taken.has(opener)) {
      return false;
    }
    const acted = (this.#acting.get(opener) ?? 0) > 0 || at - (this.#endedAt.get(opener) ?? Number.NEGATIVE_INFINITY) <= ADOPT_MS;
    if (!acted) {
      return false;
    }
    return !(tab.active === true && tab.windowId === this.#focused) || this.#held.has(opener);
  }

  /** The person holds the tab through Take control in a view: it is never closed, and a take of it by their hand is not a release. */
  hold(tabId: number): void {
    if (this.#owned.has(tabId)) {
      this.#held.add(tabId);
    }
  }

  /** The person handed the tab back. */
  unhold(tabId: number): void {
    this.#held.delete(tabId);
  }

  /** Whether the person holds the tab for the task: through Take control in a view, or because its task is asking for them. A Sylo tab only. */
  held(tabId: number): boolean {
    return this.#viewHeld(tabId) || this.#askedOf(tabId);
  }

  /** Whether the person holds the tab through Take control in a view (not because the task asks). */
  #viewHeld(tabId: number): boolean {
    return this.#held.has(tabId);
  }

  #askedOf(tabId: number): boolean {
    return this.#owned.has(tabId) && !this.#taken.has(tabId) && this.#asked(tabId);
  }

  /** Whether the tab is Sylo's and no path may close it: it is Sylo's, the person has not taken it, and does not hold it. */
  mayClose(tabId: number): boolean {
    return this.#owned.has(tabId) && !this.#taken.has(tabId) && !this.held(tabId);
  }

  /** Sylo lets go of the tab (it was taken, dragged out, or Chrome closed it): nothing of it is kept. */
  released(tabId: number): void {
    this.#owned.delete(tabId);
    this.#taken.delete(tabId);
    this.#held.delete(tabId);
    this.#watched.delete(tabId);
    this.#acting.delete(tabId);
    this.#endedAt.delete(tabId);
    this.#spans.delete(tabId);
    this.#selfTab.delete(tabId);
    for (const [window, front] of this.#fronted) {
      if (front === tabId) {
        this.#fronted.delete(window);
      }
    }
    for (const [window, front] of this.#front) {
      if (front === tabId) {
        this.#front.delete(window);
      }
    }
  }

  /** Chrome closed the tab. */
  removed(tabId: number): void {
    this.released(tabId);
  }

  // A tab the person takes is Sylo's no more. A tab they hold for the task stays Sylo's (it is held, not given up), and answers true so it is dealt with as taken.
  #take(tabId: number): boolean {
    if (!this.#owned.has(tabId) || this.#taken.has(tabId)) {
      return false;
    }
    if (!this.held(tabId)) {
      this.#taken.add(tabId);
    }
    return true;
  }

  #byUs(at: number | undefined, now: number): boolean {
    return at !== undefined && now - at <= SELF_ACT_MS;
  }
}
