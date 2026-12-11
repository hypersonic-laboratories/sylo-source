/**
 * The celebration's store: the queue (./queue) this session, whether the book has been introduced, whether onboarding is still going, and
 * the card on show. The sticker book feeds it (./follow, the one follower); the root host (./CelebrationHost) plays it when the gate
 * (./gate) opens.
 *
 *   celebrate([{ id, at, quiet?, species? }])     // earned and unseen: queued (./follow, as the book changes; the dev triggers too)
 *   forgetCelebrated(ids)                          // seen on another device first: dropped
 *   setIntroduced(false)                           // the book's `introduced`: the next card is "Your first sticker!" (or the summary)
 *   setOnboarding(true)                            // onboarding is still going: quiet ones wait for the introduction
 *   resetCelebrations()                            // the book went away (signed out, an older Sylo): nothing of it waits
 *   onStickersSeen((ids, { introduced }) => …)     // ./follow tells the book, as the flight starts
 *   bindPacing({ read, write })                    // the cooldown and the day's count, kept on the device (a time and a count only)
 *   paceWait(now)                                  // how long until the next card may start (./pacing), or null when none waits
 *
 * - `introduced` reads true until the book says otherwise, so the sample-data build never says "first".
 * - One card is one burst (./queue); the next waits out the cooldown and the daily cap (./pacing), unless the burst is exempt. The host asks
 *   `paceWait` before it plays one; `showNext` itself paces nothing, so the onboarding walk and the tests play card after card.
 * - A card on show steps aside for a question waiting on the person (`yieldShowing`): it goes back to the queue, uncounted, and plays again later.
 * - A card is said kept once, however often Keep it is pressed; a card that was on show when the book went away is never said kept.
 */
import { create } from "zustand";

import { type Presentation, presentationOf } from "./moment";
import { endBurst, isExempt, isHello, isLate, NO_PACING, onboardingEnded, type PacingRecord, parsePacing, startsAt } from "./pacing";
import { type CelebrationQueue, EMPTY_QUEUE, enqueue, forgetSeen, type QueuedSticker, SETTLE_MS, type Show, showIds, showStickers, takeNext } from "./queue";

export type ShowingCard = {
  /** Bumped per card, so the card remounts fresh. */
  readonly key: number;
  readonly show: Show;
  /** Keeping it introduces the book. */
  readonly introduces: boolean;
  /** The book it came from (bumped by `resetCelebrations`): a card of a book gone is never said kept. */
  readonly book: number;
  /** Its burst ignored the cooldown and the cap (./pacing), so it doesn't count toward the day's. */
  readonly exempt: boolean;
  /** How it is shown (./moment): finished work is a note over the chat, the rest the card that asks for the whole screen. */
  readonly presentation: Presentation;
};

type CelebrationState = {
  queue: CelebrationQueue;
  introduced: boolean;
  /** Onboarding is still going (before the guide ends): quiet ones wait for a sticker that introduces the book, never a summary. */
  onboarding: boolean;
  showing: ShowingCard | null;
  /** When (ms since the epoch) a sticker last joined the queue: the next card waits `SETTLE_MS` after it (./queue, ladders). */
  queuedAt: number;
  /** What the device remembers of the last bursts (./pacing). */
  pacing: PacingRecord;
};

export const useCelebration = create<CelebrationState>()(() => ({
  queue: EMPTY_QUEUE,
  introduced: true,
  onboarding: false,
  showing: null,
  queuedAt: 0,
  pacing: NO_PACING,
}));

type SeenSink = (ids: string[], o: { introduced: boolean }) => void;
let seenSink: SeenSink | null = null;
let seq = 0;
let book = 0;
/** The key of the last card said kept. */
let keptKey = 0;

/** Queue earned stickers for their celebration. `again`: replay ones already celebrated this session (dev). */
export function celebrate(items: readonly QueuedSticker[], o: { again?: boolean } = {}): void {
  const { queue } = useCelebration.getState();
  const next = enqueue(queue, items, o);
  if (next !== queue) useCelebration.setState({ queue: next, queuedAt: Date.now() });
}

/**
 * How long the host waits before the next card, at `now`: the gap after the last card, or longer while stickers are still arriving
 * (`SETTLE_MS` after the last one queued), so the rungs of a ladder earned a few seconds apart are one card.
 */
export function waitBeforeNext(queuedAt: number, now: number, gap: number): number {
  return Math.max(gap, queuedAt + SETTLE_MS - now);
}

/** Another device celebrated these first: they leave the queue. */
export function forgetCelebrated(ids: readonly string[]): void {
  const { queue } = useCelebration.getState();
  const next = forgetSeen(queue, ids);
  if (next !== queue) useCelebration.setState({ queue: next });
}

/** Whether the book has been introduced (the pod's `introduced`). */
export function setIntroduced(introduced: boolean): void {
  useCelebration.setState({ introduced });
}

/** Whether onboarding is still going (the host follows the walk). */
export function setOnboarding(onboarding: boolean): void {
  const s = useCelebration.getState();
  if (s.onboarding === onboarding) return;
  // onboarding ending here opens the Hello window (./pacing)
  useCelebration.setState({ onboarding, ...(onboarding ? null : { pacing: onboardingEnded(s.pacing, Date.now()) }) });
}

/** The book went away (signed out, or a Sylo older than the book): nothing of it waits, and `introduced` is back to its default. */
export function resetCelebrations(): void {
  book += 1;
  useCelebration.setState({ queue: EMPTY_QUEUE, introduced: true });
}

/** Whether a card is on show or one would be next, as the gate allows (the guide waits for one before it goes on). */
export function cardDue(s: Pick<CelebrationState, "queue" | "introduced" | "onboarding" | "showing">): boolean {
  return s.showing !== null || takeNext(s.queue, { introduced: s.introduced, onboarding: s.onboarding }) !== null;
}

/** Where kept stickers are said to be seen (the live source's `stickers_seen`). One listener; the function returned removes it. */
export function onStickersSeen(sink: SeenSink): () => void {
  seenSink = sink;
  return () => {
    if (seenSink === sink) seenSink = null;
  };
}

/** The next card at `now`, and whether its burst is exempt from the cooldown and the cap; null when none waits. */
function plan(s: CelebrationState, now: number): { show: Show; queue: CelebrationQueue; exempt: boolean } | null {
  const ctx = { introduced: s.introduced, onboarding: s.onboarding };
  const next = takeNext(s.queue, ctx);
  if (!next) return null;
  const hero = next.show.kind === "summary" ? undefined : next.show.sticker;
  const exempt = isExempt({ onboarding: s.onboarding, introduces: !s.introduced, hello: hero !== undefined && isHello(hero.id) }, s.pacing, now);
  if (exempt || !isLate([...s.queue.waiting, ...s.queue.quiet], now)) return { ...next, exempt };
  // a late burst is one summary card; it is as paced as any other
  return { ...(takeNext(s.queue, { ...ctx, late: true }) ?? next), exempt };
}

/**
 * How long until the next card may start, as ./pacing allows (0: now), or null when nothing waits that can play. The host adds the gap
 * and the settle (`waitBeforeNext`).
 */
export function paceWait(now: number): number | null {
  const s = useCelebration.getState();
  const next = plan(s, now);
  return next ? startsAt(s.pacing, { now, exempt: next.exempt }) - now : null;
}

/** The host: put the next card on show, if one waits. True when it did. */
export function showNext(now: number = Date.now()): boolean {
  const s = useCelebration.getState();
  if (s.showing) return false;
  const next = plan(s, now);
  if (!next) return false;
  useCelebration.setState({
    queue: next.queue,
    showing: { key: ++seq, show: next.show, introduces: !s.introduced, book, exempt: next.exempt, presentation: presentationOf(next.show) },
  });
  return true;
}

/** Dev: forget the cooldown and the day's count, so the next burst may start at once. */
export function resetPacing(): void {
  useCelebration.setState({ pacing: NO_PACING });
}

/** Where the device's pacing record is read from and written to; the record loads now and is written on every change. Returns the way to stop. */
export function bindPacing(storage: { read: () => string | null; write: (value: string) => void }): () => void {
  useCelebration.setState({ pacing: parsePacing(storage.read()) });
  return useCelebration.subscribe((s, before) => {
    if (s.pacing !== before.pacing) storage.write(JSON.stringify(s.pacing));
  });
}

/** The card was kept (Keep it, a tap outside, Escape): its stickers are seen from here, as the flight starts. */
export function keepShowing(): void {
  const { showing } = useCelebration.getState();
  if (!showing || showing.key === keptKey || showing.book !== book) return;
  keptKey = showing.key;
  if (showing.introduces) useCelebration.setState({ introduced: true });
  seenSink?.(showIds(showing.show), { introduced: showing.introduces });
}

/**
 * The card on show gives way to something that must never be covered: its stickers go back to the queue as they were, and no burst is counted
 * (the cooldown and the day's count are untouched), so it plays again, from its start, once the way is clear. A card already kept is flying
 * to its place, its stickers seen: it finishes instead. True when the card stepped aside.
 */
export function yieldShowing(): boolean {
  const { showing } = useCelebration.getState();
  if (!showing || showing.key === keptKey) return false;
  useCelebration.setState((s) => ({ showing: null, queue: enqueue(s.queue, showStickers(showing.show), { again: true }) }));
  return true;
}

/** The card has gone (the flight landed, or it faded): the next may follow after the gap, and the cooldown starts. */
export function finishShowing(now: number = Date.now()): void {
  useCelebration.setState((s) => ({ showing: null, ...(s.showing ? { pacing: endBurst(s.pacing, { now, exempt: s.showing.exempt }) } : null) }));
}
