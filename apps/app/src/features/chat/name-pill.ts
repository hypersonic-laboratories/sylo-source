import { t } from "@lingui/core/macro";
/**
 * The name pill at the top of Chat: what it shows for a status, and how big its glass is.
 *
 * At rest the pill carries only your Sylo's name, compact (a Sylo on the person's computer adds the home's state in a word: `restLine`). While your Sylo is doing something (a
 * step like "Searching the web…", "Writing…", the "Done" beat after a turn, "Needs you", "Offline")
 * it grows to two lines: the name, then the status line. "Ready" is rest itself, so it never shows
 * as words: the name alone says your Sylo is there and free.
 *
 * The glass is sized from measured text, not from the layout around it, so its width and height can
 * spring between the two shapes while the words themselves never move (ChatHeader.tsx).
 */

/** The idle status: the header's status source (chat/index.tsx `useStatus`) says this when nothing is going on. */
export const READY = (): string => t`Ready`;

/** The other statuses that are no work: the beat after a turn, a wait on the person, and no connection. */
export const DONE = (): string => t`Done`;
export const NEEDS_YOU = (): string => t`Needs you`;
export const OFFLINE = (): string => t`Offline`;

/** The pill's second line for a status, or null at rest (the name alone). */
export function pillLine(status: string): string | null {
  const s = status.trim();
  return s === "" || s === READY() ? null : s;
}

/**
 * The pill's second line: the status, or at rest (no status, "Ready") the home's state word on a Sylo that lives on the person's computer.
 * Work, "Done", "Needs you" and "Offline" are statuses and take precedence; a cloud Sylo has no `rest` and shows the name alone.
 */
export function restLine(status: string, rest: string | undefined): string | null {
  return pillLine(status) ?? (rest === undefined || rest.trim() === "" ? null : rest);
}

/**
 * Whether the pill takes `next` the moment it is told, without waiting out the hold on the status it shows (useHeldValue). The changes that
 * cannot wait are those where the bust changes pose with the words: work starting or ending (a pill still at rest for up to the hold's two
 * seconds reads as a Sylo busy at its laptop with nothing to say, and one still at "Writing…" after the laptop is down reads the other way),
 * and "Needs you" coming or going (a hand up over words that say nothing, or words that say "Needs you" over a hand already down). Every
 * other change (one word of work for the next, rest for "Done") keeps the hold, so words never flicker.
 */
export function takesAtOnce(shown: string, next: string): boolean {
  return isWork(shown) !== isWork(next) || (shown === NEEDS_YOU()) !== (next === NEEDS_YOU());
}

/** Whether a status is your Sylo at work (a step, "Writing…"): anything but rest, the beat after a turn, a wait on the person, or no connection. */
export function isWork(status: string): boolean {
  const s = status.trim();
  return s !== "" && s !== READY() && s !== DONE() && s !== NEEDS_YOU() && s !== OFFLINE();
}

export type PillMeasure = {
  /** The name's drawn width and height. */
  nameW: number;
  nameH: number;
  /** The status line's natural width and height (its words, one line). */
  lineW: number;
  lineH: number;
};

/** `minH`: the closed glass's least height (hidden bust: the round buttons' size); 0 or absent: the name's own padding. */
export type PillPad = { h: number; v: number; maxW: number; minH?: number };

/**
 * The padding above and below the name: `pad.v`, or more when the glass is stretched to `pad.minH` (the circles' size, with the bust hidden), so the
 * name stays on the glass's middle. `nameH` is the name's measured height (the default line's until it is).
 */
export function pillPadV(nameH: number, pad: Pick<PillPad, "v" | "minH">): number {
  return Math.max(pad.v, ((pad.minH ?? 0) - nameH) / 2);
}

/**
 * The glass's size: the name alone at rest, the name over the line while open, padded, never wider than `maxW`. At rest it is at least `minH` tall,
 * and an open glass is that and the status line's height: the name does not move when the line comes up.
 */
export function pillSize(m: PillMeasure, open: boolean, pad: PillPad): { width: number; height: number } {
  const inner = open ? Math.max(m.nameW, m.lineW) : m.nameW;
  const width = Math.min(pad.maxW, Math.ceil(inner + pad.h * 2));
  const closed = Math.max(pad.minH ?? 0, m.nameH + pad.v * 2);
  return { width, height: Math.ceil(closed + (open ? m.lineH : 0)) };
}

export type GlassSize = { width: number; height: number };

/** The longest (ms) the glass may hold its size for a swap that never reports it is over: the swap's own length (StatusLine) with room to spare. */
export const SWAP_HOLD_MAX = 700;

/**
 * Whether the glass keeps the size it has instead of springing to `next`. Only while the pill is open and one word is swapping for another
 * is a smaller glass held, until the old word has left, so that word is never drawn over the glass's edge as it closes in on the next one.
 * A pill that is closing is never held: with no status the glass is the name's one line at once, whatever swap was last under way, and the
 * status line takes no room (a held glass would keep the empty line's room under the name).
 */
export function glassHolds(a: { open: boolean; swapping: boolean; next: GlassSize; now: GlassSize }): boolean {
  if (!a.open || !a.swapping) return false;
  return a.next.width < a.now.width || a.next.height < a.now.height;
}

/**
 * The status the pill takes, given the mood the bust is drawn from. The status comes down from the chat screen, whose render of a long thread
 * can run a second or more behind the bust (which reads the presence store itself): the bust then worked, or held its hand up, over a pill
 * with no words. The pill follows the same mood, in the same render as the bust: work with no words yet reads the last words of work, and
 * a wait on the person reads "Needs you", when something in the chat waits (`needed`).
 */
export function pillFollows(status: string, mood: string, lastWork: string, needed = true): string {
  // a mood that says "Needs you" with nothing in the chat to point at is not a status (the pill never says it over an empty chat)
  if ((mood === "needsYou" || mood === "guard") && needed) return NEEDS_YOU();
  if (mood === "working" && (status.trim() === "" || status === READY() || status === DONE())) return lastWork;
  return status;
}

/**
 * The bust's pose in the header, when the pill leads it: the pill's words and the pose are one thing, so the bust never reads calm under
 * words of work, or at its laptop under "Done", or with a hand up under words that are not there yet.
 *  - While the pill shows work, the bust works at its laptop, not after a beat of thinking: the presence store says "thinking" from a
 *    turn's start until the first step runs, and the bust would play that pose (and the way back out of it to working) while the pill
 *    already said "Working on it…".
 *  - While the pill says "Needs you" the bust has its hand up, for a guarded approval too (money or a send), whose own still is the hands
 *    folded: it read as a calm Sylo under words that ask for you.
 *  - `up`: the pill's words have come up in their glass (wordsUp). Until then the bust is at rest: the glass opens over a few hundred ms, and a
 *    bust that took its pose in the render that asked for the words stood at its laptop over a pill that was still the name alone.
 * Offline and sealed keep their own pose: the pill never overrules them.
 */
export function bustPose(held: string, mood: string, up: boolean): "working" | "needsYou" | "idle" | undefined {
  if (mood === "offline" || mood === "sealed") return undefined;
  const pose = held === NEEDS_YOU() ? "needsYou" : isWork(held) && (mood === "idle" || mood === "listening" || mood === "working") ? "working" : undefined;
  return pose === undefined ? undefined : up ? pose : "idle";
}

/**
 * How long the bust holds its pose across a swap of the words beside it (work to Done, Done to work, Needs you and back): the new words are
 * half drawn this long after the change (StatusLine: the old line fades out at once, the new one after `duration.swapGap`, over
 * `duration.quick`: 50 + 150 / 2), and the bust changes then, so the two do together. Arriving from the explicit rest "idle" is not a swap: that
 * pose is held for the words' own glass (`wordsUp`), and a pill with no words has nothing to wait for.
 */
export const POSE_SWAP_MS = 125;

/** How long the bust, showing `shown`, waits before taking `next`: the words' swap (see POSE_SWAP_MS) when a pose is going or coming under words. */
export function poseWait(shown: ReturnType<typeof bustPose>, next: ReturnType<typeof bustPose>, up: boolean): number {
  const pose = (p: ReturnType<typeof bustPose>) => p === "working" || p === "needsYou";
  return up && next !== shown && shown !== "idle" && (pose(shown) || pose(next)) ? POSE_SWAP_MS : 0;
}

export type RevealGeometry = {
  /** The glass's height with the name alone, and the status line's own height. */
  closedH: number;
  lineH: number;
  /** The glass's bottom padding: the status line's words end this far above the open glass's edge. */
  padV: number;
};

/**
 * The status row's opacity for the glass's own height, so the words and their glass run on one driver (a JS-driven spring of the glass's
 * height). The row stays unseen until the glass has grown past the foot of the words, then fades in over the glass's last padding; closing,
 * it goes the same way in reverse. A busy JS thread stalls both together, so a word is never drawn outside its glass.
 */
export function revealRange(g: RevealGeometry): { from: number; to: number } {
  const foot = g.closedH - g.padV + g.lineH;
  return { from: foot, to: foot + g.padV };
}

export function revealAt(height: number, g: RevealGeometry): number {
  const { from, to } = revealRange(g);
  if (to <= from) return height >= to ? 1 : 0;
  return Math.min(1, Math.max(0, (height - from) / (to - from)));
}

/** How far into the status row's reveal (0 unseen, 1 drawn) the words count as up, and the bust takes its pose: early, so the two are drawn together. */
export const WORDS_UP_AT = 0.05;

/** Whether the words are up in their glass, at the glass's `height` (the same driver as revealAt). */
export function wordsUp(height: number, g: RevealGeometry): boolean {
  const { from, to } = revealRange(g);
  return height >= from + (to - from) * WORDS_UP_AT && height > from;
}
