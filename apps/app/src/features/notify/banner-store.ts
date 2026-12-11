/**
 * The banner's store: the queue (./banner-queue), the banner on show, and when the last one went. The sources feed it (./watch-runs; the
 * to-do half calls `notifyTaskDone` once the backend says so); the root host (./BannerHost) shows it and keeps the arbiter's rules (./arbiter).
 *
 *   notifyTaskDone({ kind: "run_end", runId, title, outcome: "done", at })   // a completion to tell: banner, queued, or dropped
 *   notifyTaskDone({ kind: "todo_done", id, title, by: "server", at })        // the to-do half, once its protocol lands
 *   setBannerFacts(facts)                                                      // where the person is (the host reads them live)
 *   bindSeen({ read, write })                                                  // the ids already told, kept on the device
 *
 * Nothing is logged or reported from here: a title is the person's.
 */
import { create } from "zustand";
import { type BannerFacts, suppressedBecause } from "./arbiter";
import {
  BANNER,
  type Banner,
  type BannerQueue,
  type BannerSource,
  bannerFor,
  dropExpired,
  EMPTY_BANNERS,
  forget,
  isIdle,
  offer,
  parseSeen,
  takeNext,
} from "./banner-queue";

type BannerState = {
  queue: BannerQueue;
  /** The banner on screen. */
  showing: Banner | null;
  /** When the last banner went (ms since the epoch); 0 before any. */
  endedAt: number;
  /** When the app last came back to the front; 0 while it has not left since launch. */
  backAt: number;
};

export const useBanner = create<BannerState>()(() => ({ queue: EMPTY_BANNERS, showing: null, endedAt: 0, backAt: 0 }));

/** Where the person is, as the host last read it (the offers and the show-time check read it). */
let facts: BannerFacts = { foreground: true, pathname: "/", call: false, holds: [], onboarding: false };
let seq = 0;

/** The host's live reading of where the person is. */
export function setBannerFacts(next: BannerFacts): void {
  const was = facts;
  facts = next;
  if (!was.foreground && next.foreground) markBack();
}

/** The app has just come back (or its chat has just linked): completions heard in the next moments are the ones that came while it was away. */
export function markBack(now: number = Date.now()): void {
  useBanner.setState({ backAt: now });
}

/** The facts as last set (the host asks at show time). */
export function bannerFacts(): BannerFacts {
  return facts;
}

/** A completion to tell. A banner when nothing is in the way; otherwise dropped, or kept for the one that says what came while away. */
export function notifyTaskDone(source: BannerSource, now: number = Date.now()): void {
  const item = bannerFor(source);
  if (item === null) return;
  const s = useBanner.getState();
  const away = !facts.foreground || (s.backAt > 0 && now - s.backAt < BANNER.awayGraceMs);
  const queue = offer(s.queue, item, { now, suppressed: suppressedBecause(facts, [item.id]), away });
  if (queue !== s.queue) useBanner.setState({ queue });
}

/** The queue holds something to show. */
export function bannerDue(s: Pick<BannerState, "queue">): boolean {
  return !isIdle(s.queue);
}

/** Put the next banner on screen, if one waits and nothing now says no. True when it did. */
export function showBanner(now: number = Date.now()): boolean {
  const s = useBanner.getState();
  if (s.showing) return false;
  const next = takeNext(dropExpired(s.queue, now), ++seq);
  if (!next) {
    // what waited too long is gone either way
    const queue = dropExpired(s.queue, now);
    if (queue !== s.queue) useBanner.setState({ queue });
    return false;
  }
  // where the person is now: a banner that came due somewhere it must not show is dropped, not held
  if (suppressedBecause(facts, next.banner.ids) !== null) {
    useBanner.setState({ queue: forget(next.queue, next.banner.ids) });
    return false;
  }
  useBanner.setState({ queue: next.queue, showing: next.banner });
  return true;
}

/** The banner has gone (timed out, tapped, swiped away): the next may follow, after the arbiter's gap. */
export function finishBanner(now: number = Date.now()): void {
  useBanner.setState((s) => (s.showing ? { showing: null, endedAt: now } : s));
}

/** Where the ids already told are read from and written to; they load now and are written on every change. Returns the way to stop. */
export function bindSeen(storage: { read: () => string | null; write: (value: string) => void }): () => void {
  const seen = parseSeen(storage.read());
  useBanner.setState((s) => ({ queue: { ...s.queue, seen: [...new Set([...seen, ...s.queue.seen])].slice(-BANNER.seenMax) } }));
  return useBanner.subscribe((s, before) => {
    if (s.queue.seen !== before.queue.seen) storage.write(JSON.stringify(s.queue.seen));
  });
}

/** The queue and the banner on screen are let go (a sign-out): nothing of the last account is told to the next. */
export function resetBanners(): void {
  useBanner.setState({ queue: EMPTY_BANNERS, showing: null, endedAt: 0 });
}
