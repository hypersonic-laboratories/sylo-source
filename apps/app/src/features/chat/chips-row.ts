/**
 * The quick replies under a reply (the loop's `chips.ts` writes them as one message holding nothing but a `Buttons` block): how the list brings such a row in.
 *
 * A row that lands under a pinned list used to be followed by an animated `scrollToEnd`, which on Android is not an eased move: filmed on the Xiaomi, the
 * reply's text jumped up the height of the row (142 pt) in one 16 ms frame. The row now goes in on the follower's spring (./end-follow.ts), the same
 * one that brings in the typing dots, at a rate that spends about a third of a second on it: the reply moves with it, smoothly, and never in one step.
 *
 * The spring alone was still not smooth on the Xiaomi: the reply stood for three frames and jumped 30 px, over and over. The cause is not the JS thread
 * (the follower runs on the UI thread): on Android's new architecture a `scrollTo` from the UI thread is applied frame by frame only while something else
 * on the UI thread animates too (Reanimated issue 9000). A send has such a view in the row that rises with the thread; a row of quick replies has none, so
 * `./FollowCommit.tsx` is a view that animates with the spring for every move of the follower.
 */
import { stepSpring } from "./end-follow";
import type { ChatItem } from "./store";

/** The spring's rate (1/s) for a row of quick replies: critically damped, 99% of the way in about a third of a second (the send's 22 takes a quarter). */
export const CHIPS_OMEGA = 14;

/**
 * The most one frame of the glide moves the reply, in device px. The reply must not step by more than 56 px between two frames of a 60 fps film, and a frame
 * that comes late (the Xiaomi's UI thread drew the glide every one to three frames) carries the spring's speed times the wait: 73 px at the fastest. Held to
 * this, a late frame moves the reply by no more than 44 px and the spring goes on from there (`capStep` in ./end-follow.ts).
 */
export const CHIPS_STEP_PX = 44;

/** `CHIPS_STEP_PX` in pt, for the screen's pixel ratio. */
export function chipsStepPt(pixelRatio: number): number {
  return CHIPS_STEP_PX / (pixelRatio > 0 ? pixelRatio : 1);
}

/** A message that is nothing but one `sylo-ui` block of `Buttons` (what `chipsText` writes): the quick replies under a reply. */
const CHIPS_ROW = /^```sylo-ui\nroot = Stack\(\[b\]\)\nb = Buttons\(\[Button\("[^"\n]*"\)(, Button\("[^"\n]*"\))*\]\)\n```$/u;

/** Whether `text` is a row of quick replies. */
export function isChipsRow(text: string): boolean {
  return CHIPS_ROW.test(text);
}

/**
 * The thread as a person should see it: quick replies belong to the last turn only. A row of them is a suggestion for what to say next, so once anything newer is
 * in the thread (a message of theirs, a reply, another row) it has nothing left to offer, and a tap on it days later would answer a question nobody is asking. Every
 * row but the thread's last item is left out, so it is neither drawn nor tappable, on the first draw of a history and as a thread grows alike. Returns `items`
 * itself when nothing is stale, so a list that only grows by a streamed word keeps its identity.
 */
export function withoutStaleChips(items: readonly ChatItem[]): readonly ChatItem[] {
  const last = items.length - 1;
  const stale = (it: ChatItem, at: number) => at < last && it.kind === "assistant" && isChipsRow(it.text);
  return items.some(stale) ? items.filter((it, at) => !stale(it, at)) : items;
}

/** The frames (60 Hz) of the spring bringing the list `distance` pt: its offset from where it started at each frame, for a test and for the frame measurement. */
export function glideFrames(distance: number, omega: number = CHIPS_OMEGA, frames = 60): number[] {
  let pos = 0;
  let vel = 0;
  const out = [0];
  for (let f = 1; f <= frames; f++) {
    const next = stepSpring(pos, vel, distance, 1 / 60, omega);
    pos = next.pos;
    vel = next.vel;
    out.push(pos);
  }
  return out;
}
