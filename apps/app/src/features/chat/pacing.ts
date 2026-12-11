/**
 * Beat pacing: whole messages of your Sylo's that arrive live, one right after another, are shown about a beat apart with the typing dots
 * between them, as a person's would be (client protocol, rule 287: the guided start's opening is three messages committed at once).
 *
 *   const pacer = newPacer();                                          // features/chat/link.ts, one for each linked chat
 *   const { items, holding, recheckAt, released } = pace(pacer, snapshot.items, snapshot.isSynced, now, inFront);
 *
 * - Only a message that first shows up whole, live, is held: the first shows at once, and each one after it no sooner than `BEAT_MS` after the one
 *   before. How a message arrived decides, not what the snapshot says at the draw that first sees it: a draw is live only when the connection was
 *   caught up at the draw before as well (a reconnect's replay and its end can land in one frame) and the app was in front throughout (a draw is
 *   late when the page was hidden). What a sync, a replay or a return to the app brings is history and shows at once, however many.
 *   (One edge: a chat whose first sync is held back for a reading, features/chat/first-sync-hold.ts, draws once when it ends: a delivery that lands
 *   during the hold is drawn in that first caught-up draw and shows at once.)
 * - The person's own messages never wait; and when the person writes, what is held shows at once, so their words never sit under a message
 *   that was not on screen yet.
 * - A task's answer (messages that carry the run that wrote them) is never held: it lands whole, all at once, and was written, not delivered.
 * - A reply that streams is never held, and nor are the whole messages of its turn that land with it: after a stall the paragraphs it wrote
 *   arrive together, whole, and they were being written live (a turn seen streaming here is `streamed`; the beat is for what is delivered
 *   at once, not for a reply that was written). Nothing that was shown is ever hidden again: a reply that begins while a whole message is held shows
 *   as it is written (the held one slots in above it when its beat is up). A held message holds back only the whole messages that come after
 *   it in the SAME thread, so they stay in order; other threads have their own beat.
 * - No message waits more than `MAX_BEATS` beats from when it arrived, however long the burst: the ones past that show together, in order.
 * - A held message is hidden from everything the mirror does with the thread, so a screen reader hears it when it shows, not before.
 */
import type { ThreadItem } from "@/core/chat/thread";

/** About the time a person takes to type the next line: a couple of seconds, so a burst reads as separate messages, never a wall of text. */
export const BEAT_MS = 2200;

/** The most beats a message waits from its arrival. A cap on each one's own arrival keeps the order: the times never fall behind the ones before. */
export const MAX_BEATS = 3;

export type Pacer = {
  /** Every item seen, so a message is judged once, on the snapshot it first showed in. */
  readonly known: Set<string>;
  /** When each held message shows: a message with no entry shows. */
  readonly showAt: Map<string, number>;
  /** Every message of your Sylo's that was drawn once: never hidden again. */
  readonly shown: Set<string>;
  /** When the last whole message of each thread was let through (main: null); a thread with none has no beat running. */
  readonly lastAt: Map<string | null, number>;
  /** The messages hidden at the last pace, to tell which were let through since. */
  hidden: Set<string>;
  /** The turns and runs seen writing a message here, by thread and writer: the rest of what they wrote is a reply being written, not a delivery. */
  readonly streamed: Set<string>;
  /** Whether the draw before was caught up: null before the first. A draw that is the first to be caught up brings history. */
  wasSynced: boolean | null;
  /** The app went out of sight since the last draw in front: what it brings is what arrived while nobody watched. */
  left: boolean;
};

/** The most turns remembered: the oldest go first. */
const STREAMED_KEEP = 200;

export function newPacer(): Pacer {
  return { known: new Set(), showAt: new Map(), shown: new Set(), lastAt: new Map(), hidden: new Set(), streamed: new Set(), wasSynced: null, left: false };
}

/** Who wrote a message, within its thread: the background run (a task's answer) or else the turn. */
const writerKey = (it: { thread?: string; turn?: string; runId?: string }): string => `${it.thread ?? ""}\u0000${it.runId ?? it.turn ?? ""}`;

/** The app went to the background: whatever the next draw in front first shows arrived unseen, and shows at once. */
export function leftScreen(pacer: Pacer): void {
  pacer.left = true;
}

function remember(set: Set<string>, key: string): void {
  if (set.has(key)) return;
  set.add(key);
  if (set.size > STREAMED_KEEP) for (const oldest of set) return void set.delete(oldest);
}

export type Paced = {
  /** The items to draw: those held are not in it. */
  items: readonly ThreadItem[];
  /** Keys held now, by the thread of each (main: null). */
  heldThreads: ReadonlySet<string | null>;
  /** The earliest time a held message shows, while any is held. */
  recheckAt?: number;
  /** Messages that were held and show now, in order: what a screen reader reads out. */
  released: readonly ThreadItem[];
};

/**
 * `items` as the screen draws them at `now`. `caughtUp` is the snapshot's: whether the connection has caught up with the history. `inFront` is
 * whether the app is on screen now (default: yes). A message that first shows in a draw that is not live (not caught up, the first to be caught
 * up, in the background or the first since it came back) is history, not an arrival.
 */
export function pace(pacer: Pacer, items: readonly ThreadItem[], caughtUp: boolean, now: number, inFront = true): Paced {
  const live = caughtUp && pacer.wasSynced === true && !pacer.left && inFront;
  pacer.wasSynced = caughtUp;
  pacer.left = !inFront;
  for (const it of items) if (it.kind === "sylo" && it.isStreaming && (it.runId ?? it.turn) !== undefined) remember(pacer.streamed, writerKey(it));
  const fresh = items.filter((it): it is Exclude<ThreadItem, { kind: "gap" }> => it.kind !== "gap" && !pacer.known.has(it.key));
  for (const it of fresh) pacer.known.add(it.key);
  // the person has the floor in their thread: what they wrote never waits, so nothing held there before it does, and the next of your Sylo's
  // there starts afresh
  const spoke = new Set<string | null>(caughtUp ? fresh.flatMap((it) => (it.kind === "person" ? [it.thread ?? null] : [])) : []);
  for (const thread of spoke) {
    pacer.lastAt.delete(thread);
    for (const it of items) if (it.kind !== "gap" && (it.thread ?? null) === thread) pacer.showAt.delete(it.key);
  }
  for (const it of fresh) {
    const thread = it.thread ?? null;
    // a reply that streams is shown as it is written, and a message that lands where the person has just spoken needs no beat
    if (!live || spoke.has(thread) || it.kind !== "sylo" || it.isStreaming) continue;
    // a message of a turn seen writing here is the rest of a reply, not a delivery: no beat, and none of its own to hold the ones behind it.
    // A background run's messages are its answer written whole (it speaks only once the model has finished, so its paragraphs land in one
    // tick, never seen streaming): the answer shows as it landed, not a beat per paragraph
    if (it.runId !== undefined) continue;
    if (it.turn !== undefined && pacer.streamed.has(writerKey(it))) continue;
    const last = pacer.lastAt.get(thread);
    const waiting = last !== undefined && last + BEAT_MS > now;
    const at = waiting ? Math.min(last + BEAT_MS, now + MAX_BEATS * BEAT_MS) : now;
    pacer.lastAt.set(thread, at);
    if (at > now) pacer.showAt.set(it.key, at);
  }

  const shown: ThreadItem[] = [];
  const hidden = new Set<string>();
  const heldThreads = new Set<string | null>();
  let recheckAt: number | undefined;
  // the threads where a message is held: the whole ones behind it wait too, to stay in order
  const blocked = new Set<string | null>();
  for (const it of items) {
    if (it.kind === "gap") {
      shown.push(it);
      continue;
    }
    const at = pacer.showAt.get(it.key);
    const thread = it.thread ?? null;
    const held = it.kind === "sylo" && !it.isStreaming && !pacer.shown.has(it.key) && (blocked.has(thread) || (at !== undefined && at > now));
    if (!held) {
      pacer.showAt.delete(it.key);
      if (it.kind === "sylo") pacer.shown.add(it.key);
      shown.push(it);
      continue;
    }
    blocked.add(thread);
    hidden.add(it.key);
    heldThreads.add(thread);
    if (at !== undefined) recheckAt = recheckAt === undefined ? at : Math.min(recheckAt, at);
  }
  const released = items.filter((it) => it.kind === "sylo" && pacer.hidden.has(it.key) && !hidden.has(it.key));
  pacer.hidden = hidden;
  return { items: hidden.size === 0 ? items : shown, heldThreads, ...(recheckAt === undefined ? null : { recheckAt }), released };
}
