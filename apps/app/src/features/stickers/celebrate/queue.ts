/**
 * The celebration's queue: which earned stickers wait to be celebrated on this device, and what the next card shows. Plain data, so every
 * rule is tested without a screen (./queue.test.ts); the store (./store) holds one and the host (./CelebrationHost) plays it.
 *
 *   q = enqueue(q, [{ id: "link-gmail", at }])      // earned and not yet seen: waits its turn (never twice in a session)
 *   const next = takeNext(q, { introduced, onboarding })   // the next card, or null: one, a fan, or the summary
 *   q = forgetSeen(q, ids)                           // another device celebrated them first: they leave the queue
 *
 * - One card per burst. Everything waiting when the store plays (it waits `SETTLE_MS` after the last arrival) is one burst: the highest
 *   sticker (./pacing `heroOf`) is the card, the rest are its fan ("+4 more"), and keeping it keeps them all. When the next burst may
 *   start is ./pacing's: a cooldown and a daily cap, and small stickers (`isDemoted`) never call one, they ride along in the next.
 * - Quiet stickers (awarded by your Sylo's sweep for what was already true) never pop one by one: alone they are summed up in one card
 *   ("You've already earned 7 stickers."); with something new in the same burst they are in its fan.
 * - Before the book is introduced, the first loud sticker is the introduction ("Your first sticker!"), and quiet ones waiting are kept with
 *   it: they are in the book when it opens, and never get a card of their own. The stickers onboarding earns before the guide (the name,
 *   the recovery words: `KEPT_UNTIL_INTRODUCED`) are kept the same way however your Sylo awarded them, and introduce nothing: the
 *   introduction is connect or import in the guide, or, where both were skipped, the first sticker after onboarding (the stickers design,
 *   decision 11). While onboarding is still going (`onboarding`), with only those, or only quiet ones, waiting, nothing plays until
 *   something introduces the book: never a summary card over the guide before connect or import.
 * - Past onboarding and not yet introduced (someone who was already here when the book arrived), quiet stickers are the introduction: one
 *   summary card ("You've already earned 7 stickers."), with the name and the recovery words and any loud ones waiting in it, and keeping
 *   it introduces the book. With no quiet ones, the first loud sticker introduces it, as above.
 * - A burst with something earned on an earlier day (stickers held back by the daily cap, or earned before a long absence) is one summary
 *   card too ("While you were busy, you earned 5 stickers."), never one by one.
 * - Ladders (`LADDERS`: a count that climbs, as notes 1, 10 and 100) celebrate their highest rung alone. Rungs of one ladder waiting at
 *   the same time are one card, the highest's; the lower ones are kept with it, unseen no longer, and the book still shows every one of
 *   them earned. One import that brings in 150 notes is "A hundred notes", never three cards in a row. The store waits a moment after the
 *   last sticker queued (`SETTLE_MS`) before it plays, so rungs that arrive a few seconds apart (an import's parts) are one card too.
 * - The queue survives navigation, never a restart: what wasn't seen comes back from your Sylo's `seen` (../live.ts).
 */
import { heroOf, isDemoted } from "./pacing";

/** An earned sticker waiting for its celebration. */
export type QueuedSticker = {
  readonly id: string;
  /** When it was earned (ms since the epoch): the queue plays in this order. */
  readonly at: number;
  /** Awarded quietly, for what was already true: summed up, never celebrated alone. */
  readonly quiet?: boolean;
  /** The look it was earned in, kept as history: the card draws the current look (../art/look.ts). */
  readonly species?: string;
};

export type CelebrationQueue = {
  /** Loud stickers waiting, in the order earned. */
  readonly waiting: readonly QueuedSticker[];
  /** Quiet stickers waiting for the summary (or the introduction). */
  readonly quiet: readonly QueuedSticker[];
  /** Every id queued this session: a sticker is celebrated once, however often a source repeats it. */
  readonly known: readonly string[];
};

/** What the next card shows. */
export type Show =
  /** One sticker. `first`: the very first, the book's introduction ("Your first sticker!"); `kept`: quiet ids kept with it. */
  | { readonly kind: "one"; readonly sticker: QueuedSticker; readonly first: boolean; readonly kept: readonly QueuedSticker[] }
  /**
   * A burst of more than one: this sticker (its hero) on a fanned stack of the rest ("+4 more"), all kept at once. `kept`: lower rungs of
   * their ladders, kept with them and never counted in the "+4".
   */
  | {
      readonly kind: "fan";
      readonly sticker: QueuedSticker;
      readonly rest: readonly QueuedSticker[];
      readonly first: boolean;
      readonly kept?: readonly QueuedSticker[];
    }
  /** Stickers summed up, the fan alone: "You've already earned 7 stickers." `busy`: a late burst, "While you were busy, you earned 5 stickers." */
  | { readonly kind: "summary"; readonly stickers: readonly QueuedSticker[]; readonly busy?: boolean };

export const EMPTY_QUEUE: CelebrationQueue = Object.freeze({ waiting: [], quiet: [], known: [] });

/**
 * Stickers earned before the book can be introduced (onboarding's recovery words, before the guide): before the introduction they
 * never introduce it, and are kept with the card that does, as quiet ones are.
 */
export const KEPT_UNTIL_INTRODUCED: readonly string[] = ["hello-kept-words"];

/**
 * The count ladders of the catalog (@sylo/protocol/client/stickers), each lowest rung first: earned together, only the highest is
 * celebrated. Every ladder is one count climbing (notes kept, subjects in use, pages, days in a row, accounts connected), never two things.
 */
export const LADDERS: readonly (readonly string[])[] = [
  ["mem-noted", "mem-ten", "mem-hundred", "mem-thousand"],
  ["mem-world-born", "mem-small-world", "mem-big-world"],
  ["mem-page-one", "mem-shelf"],
  ["beat-three", "beat-week", "beat-two-weeks", "beat-month"],
  ["hello-connected", "link-three"],
];

/** How long the store waits after the last sticker queued before the next card may play: rungs of a ladder a few seconds apart are one card. */
export const SETTLE_MS = 2500;

const RUNG: ReadonlyMap<string, { ladder: number; rung: number }> = new Map(
  LADDERS.flatMap((ladder, i) => ladder.map((id, rung) => [id, { ladder: i, rung }] as const)),
);

/**
 * `waiting` with each ladder down to its highest rung (`leads`, in the order earned), and the lower rungs each lead keeps (`under`). A
 * sticker of no ladder leads alone.
 */
export function collapseLadders(waiting: readonly QueuedSticker[]): { leads: QueuedSticker[]; under: ReadonlyMap<string, QueuedSticker[]> } {
  const top = new Map<number, QueuedSticker>();
  for (const each of waiting) {
    const at = RUNG.get(each.id);
    if (at === undefined) continue;
    const best = top.get(at.ladder);
    if (best === undefined || (RUNG.get(best.id)?.rung ?? -1) < at.rung) top.set(at.ladder, each);
  }
  const leads: QueuedSticker[] = [];
  const under = new Map<string, QueuedSticker[]>();
  for (const each of waiting) {
    const at = RUNG.get(each.id);
    const lead = at === undefined ? each : top.get(at.ladder);
    if (lead === each) leads.push(each);
    else if (lead !== undefined) under.set(lead.id, [...(under.get(lead.id) ?? []), each]);
  }
  return { leads: leads.sort(byEarned), under };
}

function byEarned(a: QueuedSticker, b: QueuedSticker): number {
  return a.at - b.at;
}

/**
 * Earned stickers join the queue in the order earned; one already queued this session is ignored. `again` replays one (dev triggers).
 */
export function enqueue(q: CelebrationQueue, items: readonly QueuedSticker[], { again = false }: { again?: boolean } = {}): CelebrationQueue {
  const known = new Set(again ? [] : q.known);
  const inQueue = new Set([...q.waiting, ...q.quiet].map((each) => each.id));
  const fresh: QueuedSticker[] = [];
  for (const item of items) {
    if (known.has(item.id) || inQueue.has(item.id)) continue;
    known.add(item.id);
    inQueue.add(item.id);
    fresh.push(item);
  }
  if (fresh.length === 0) return q;
  return {
    waiting: [...q.waiting, ...fresh.filter((each) => !each.quiet)].sort(byEarned),
    quiet: [...q.quiet, ...fresh.filter((each) => each.quiet)].sort(byEarned),
    known: [...new Set([...q.known, ...fresh.map((each) => each.id)])],
  };
}

/** What `takeNext` needs to know besides the queue. */
export type TakeContext = {
  readonly introduced: boolean;
  readonly onboarding?: boolean;
  /** The burst is a late one (./pacing `isLate`): everything waiting is one summary card, when it is more than one sticker. */
  readonly late?: boolean;
};

/** A burst led by the highest sticker that may call one: its rest (everything else waiting, quiet ones too) and what its ladders keep. */
function burstOf(waiting: readonly QueuedSticker[], quiet: readonly QueuedSticker[]) {
  const { leads, under } = collapseLadders(waiting);
  const hero = heroOf(leads.filter((each) => !isDemoted(each.id)));
  if (!hero) return null;
  const rest = [...leads.filter((each) => each !== hero), ...quiet].sort(byEarned);
  return { hero, rest, kept: [...under.values()].flat().sort(byEarned) };
}

/**
 * The next card and the queue without it, or null when nothing waits (or, before the introduction, nothing can introduce the book, or
 * nothing waiting is big enough to call a burst). One card is one burst: everything waiting goes with it.
 */
export function takeNext(q: CelebrationQueue, { introduced, onboarding = false, late = false }: TakeContext): { show: Show; queue: CelebrationQueue } | null {
  const gone: CelebrationQueue = { ...q, waiting: [], quiet: [] };
  if (!introduced) {
    const keptBack = q.waiting.filter((each) => KEPT_UNTIL_INTRODUCED.includes(each.id));
    const loud = q.waiting.filter((each) => !KEPT_UNTIL_INTRODUCED.includes(each.id));
    // someone past onboarding with quiet ones: the summary introduces the book, the name and the words in it, and loud ones with them
    if (!onboarding && q.quiet.length > 0) {
      return { show: { kind: "summary", stickers: [...q.quiet, ...keptBack, ...loud].sort(byEarned) }, queue: gone };
    }
    // the introduction: the first sticker that may introduce the book, with everything kept quietly until then kept with it
    const burst = burstOf(loud, []);
    if (!burst) return null;
    const kept = [...q.quiet, ...keptBack, ...burst.kept].sort(byEarned);
    const show: Show =
      burst.rest.length > 0
        ? { kind: "fan", sticker: burst.hero, rest: burst.rest, first: true, ...(kept.length > 0 ? { kept } : {}) }
        : { kind: "one", sticker: burst.hero, first: true, kept };
    return { show, queue: gone };
  }
  if (late) {
    const all = [...q.waiting, ...q.quiet].sort(byEarned);
    if (all.length > 1) return { show: { kind: "summary", stickers: all, busy: true }, queue: gone };
  }
  const burst = burstOf(q.waiting, q.quiet);
  if (!burst) {
    // nothing big: quiet ones alone are the summary, with the small ones waiting riding along; with no quiet ones the small ones keep waiting
    if (q.quiet.length === 0) return null;
    return { show: { kind: "summary", stickers: [...q.quiet, ...q.waiting].sort(byEarned) }, queue: gone };
  }
  const show: Show =
    burst.rest.length > 0
      ? { kind: "fan", sticker: burst.hero, rest: burst.rest, first: false, ...(burst.kept.length > 0 ? { kept: burst.kept } : {}) }
      : { kind: "one", sticker: burst.hero, first: false, kept: burst.kept };
  return { show, queue: gone };
}

/** Stickers another device celebrated first leave the queue (and stay known, so they don't come back this session). */
export function forgetSeen(q: CelebrationQueue, ids: readonly string[]): CelebrationQueue {
  const seen = new Set(ids);
  const known = new Set(q.known);
  // nothing to change: the same queue (the book says what is seen on every change)
  if (ids.every((id) => known.has(id)) && ![...q.waiting, ...q.quiet].some((each) => seen.has(each.id))) return q;
  return {
    waiting: q.waiting.filter((each) => !seen.has(each.id)),
    quiet: q.quiet.filter((each) => !seen.has(each.id)),
    known: [...new Set([...q.known, ...ids])],
  };
}

/** Every sticker a card holds, as they were queued: what goes back to the queue when the card steps aside. */
export function showStickers(show: Show): QueuedSticker[] {
  switch (show.kind) {
    case "one":
      return [show.sticker, ...show.kept];
    case "fan":
      return [show.sticker, ...show.rest, ...(show.kept ?? [])];
    case "summary":
      return [...show.stickers];
  }
}

/** Every sticker a card keeps, in order: what `stickers_seen` sends as the card is kept. */
export function showIds(show: Show): string[] {
  switch (show.kind) {
    case "one":
      return [show.sticker.id, ...show.kept.map((each) => each.id)];
    case "fan":
      return [show.sticker.id, ...show.rest.map((each) => each.id), ...(show.kept ?? []).map((each) => each.id)];
    case "summary":
      return show.stickers.map((each) => each.id);
  }
}
