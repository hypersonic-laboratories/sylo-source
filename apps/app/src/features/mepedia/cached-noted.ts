/**
 * The notes your Sylo drawn at once from what the last launch kept (./cached), until the list is read again.
 *
 *   export const liveNoted = new KeptNoted({ newId, handOver });   // ./noted/live-link: a `LiveNoted` that opens on the kept notes
 *
 * Everything on Mepedia's tab is worked out from these notes: the front's globe and chips, the index, a page and its lines. So the kept notes
 * stand in for the list while it is only on its way (`overlay` below), and the pages (./pages/noted) come out of them as they always do:
 * the same rows in the same order, with nothing in their place that says they are old.
 *
 * WHAT THE SCREENS SEE
 * While the live list is not whole (the first page of it hasn't come, or older notes are still being read in), the state is the kept one:
 * its lines, `more` false, and a status of `loading` (or what the live read reports of the wait: unreachable, offline, locked, busy). That is
 * the state the list already has "over the lines shown while the connection comes back" (./noted/source): the lines are drawn and the list
 * says it is checking, and nothing can be changed yet, since a change is asked for with the line as it was read and these were not.
 * When the live read is whole (`ready` or `checking` with no older notes to load) the live state is handed out in its place, for the rest
 * of the session. Older notes are read in by this class itself meanwhile (the pages ask for them only while the state says there are more).
 *
 * WHAT IS KEPT, AND WHEN
 * Once the live list is whole its lines are written, 800 ms after the last change: sealed, in one slot (./cached `keptNotes`). A list that is
 * only a wait never replaces a kept one, and nothing empty is ever written: a list your Sylo itself says is whole and empty (the person forgot
 * everything) drops the slot, so the forgotten notes never come back on the next launch.
 *
 * The kept notes are read when the first screen asks for the state (not when the cache opens), so a launch that never looks at Mepedia
 * pays nothing for it. A sign-out or another account lets go of them (`unlink`), and the cache is wiped by the session.
 */
import { dropCached, isCacheOpen, onCacheOpen, readCached, WRITE_AFTER_MS, writeCached } from "../../core/cache/cache";

import { isKeptNotes, type KeptNotes, keptNotes, NOTES_SLOT } from "./cached";
import { LiveNoted, type LiveOptions, type NotesLink } from "./noted/live";
import type { NotedState, NotedStatus } from "./noted/source";

/** Whether the live list is whole: read to its end and current, or said to be unavailable, so nothing kept stands in for it. */
export function isWhole(state: Pick<NotedState, "status" | "more">): boolean {
  return ((state.status === "ready" || state.status === "checking") && !state.more) || state.status === "unavailable";
}

/** What the list says while the kept notes are drawn: a wait, unless the live read has something else to say. */
export function overlayStatus(live: NotedStatus): NotedStatus {
  return live === "ready" || live === "checking" || live === "loadingMore" ? "loading" : live;
}

/** The state drawn over the kept notes: the live state's, but for the lines, the status, and that every older note is in. */
export function overlay(live: NotedState, kept: KeptNotes): NotedState {
  const { readingAll: _reading, moreHeld: _held, total: _total, ...rest } = live;
  return {
    ...rest,
    status: overlayStatus(live.status),
    lines: kept.lines,
    more: kept.truncated,
    ...(kept.total === undefined ? {} : { total: kept.total }),
  };
}

/** The live list's own state and subscription, taken before the class below covers them (a field's initializer sees the one it inherited). */
function covered(live: LiveNoted): { get: () => NotedState; subscribe: (listener: () => void) => () => void } {
  return { get: live.getState, subscribe: live.subscribe };
}

export class KeptNoted extends LiveNoted {
  /** The live list's own state and subscription, taken before they are covered below. */
  readonly #live = covered(this);
  /** The notes the last launch kept, until the live list is whole. */
  #kept: KeptNotes | undefined;
  /** The kept notes were looked for (and found or not) since the cache opened. */
  #looked = false;
  readonly #told = new Set<() => void>();
  #memo: { live: NotedState; kept: KeptNotes; state: NotedState } | undefined;
  /** The lines last written, or waiting to be. */
  #written: readonly unknown[] | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #reading = false;
  #linking = false;

  constructor(options: LiveOptions) {
    super(options);
    this.drawsKept = true;
    onCacheOpen(() => {
      // a cache opened is a cache of one account: what was kept for the last, or waited to be written for it, is let go, and this one is looked in
      // once; someone looking already (the cache opened after the tab did) is given it at once
      this.#let();
      this.#looked = false;
      if (this.#told.size > 0) this.#look();
    });
  }

  override readonly getState = (): NotedState => {
    this.#look();
    const live = this.#live.get();
    const kept = this.#kept;
    if (kept === undefined) return live;
    if (isWhole(live)) {
      // the live list is whole: it stands in for the kept one from here on
      this.#kept = undefined;
      return live;
    }
    if (this.#memo?.live === live && this.#memo.kept === kept) return this.#memo.state;
    const state = overlay(live, kept);
    this.#memo = { live, kept, state };
    return state;
  };

  override readonly subscribe = (listener: () => void): (() => void) => {
    this.#told.add(listener);
    const off = this.#live.subscribe(() => {
      this.#seen();
      listener();
    });
    this.#look();
    return () => {
      this.#told.delete(listener);
      off();
    };
  };

  /**
   * Lets go of the chat linked, and with it of what was kept and of what waited to be written (a sign-out, or the session's chat let go): the next
   * account's cache never gets this one's notes. Linking another chat does not (it lets go of the one linked, as a link does).
   */
  override unlink(chat?: NotesLink): void {
    super.unlink(chat);
    if (this.#linking) return;
    this.#let();
    // a sign-out (no chat named: auth/endSession) looks in no cache until one opens for the next account, so a screen drawing between this and the
    // wipe finds nothing; the session's chat let go leaves the same account's cache to be looked in again
    this.#looked = chat === undefined;
    for (const listener of [...this.#told]) listener();
  }

  /** Links `chat` (which lets go of the one linked before, as a link does: no sign-out). */
  override link(chat: NotesLink): void {
    this.#linking = true;
    try {
      super.link(chat);
    } finally {
      this.#linking = false;
    }
  }

  /** Lets go of the kept notes and of any write waiting. */
  #let(): void {
    this.#kept = undefined;
    this.#memo = undefined;
    this.#written = undefined;
    clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  /** Reads the kept notes, once the cache is open and when someone looks. */
  #look(): void {
    if (this.#looked || !isCacheOpen()) return;
    this.#looked = true;
    if (isWhole(this.#live.get())) return;
    const kept = readCached(NOTES_SLOT, isKeptNotes);
    // an empty one is a list your Sylo said was empty: nothing to draw
    if (kept === undefined || kept.lines.length === 0) return;
    this.#kept = kept;
    // the cache opened after a screen subscribed: it is told, now
    if (this.#told.size > 0) queueMicrotask(() => [...this.#told].forEach((listener) => listener()));
  }

  /** The live list moved: keep it once it is whole, and read the older notes in meanwhile. */
  #seen(): void {
    const live = this.#live.get();
    if (this.#kept !== undefined && !isWhole(live)) {
      // the pages ask for older notes only where the state says there are some, and the kept state says there are none
      if (live.status === "ready" && live.more && live.readingAll !== true && !this.#reading) {
        this.#reading = true;
        queueMicrotask(() => {
          this.#reading = false;
          this.does.readAll();
        });
      }
      return;
    }
    if (live.status === "unavailable" || !isWhole(live) || this.#written === live.lines) return;
    this.#written = live.lines;
    const total = live.total;
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      // a list your Sylo itself says is whole and empty (the person forgot everything) is not kept: what was kept goes, so it never comes back
      if (live.lines.length === 0) dropCached(NOTES_SLOT);
      else writeCached(NOTES_SLOT, keptNotes(live.lines, total));
    }, WRITE_AFTER_MS);
  }
}
