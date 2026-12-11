/**
 * The follower's frame loop runs only while it has work (./useEndFollower.ts). This is its pure model, so the protocol between the two threads can be held by a test.
 *
 * The loop has work while the spring moves (`active`), or while a write of the app's is in flight (./end-follow.ts AppWrites: it ages by the frames the loop counts, so it is
 * given up only by it). A move of the list's own that it declared is not work: it expires by the clock (DECLARE_MS), whether or not a frame runs. With nothing to do it puts
 * itself to sleep, and whatever begins work wakes it.
 *
 * Two threads share it. `awake` is a shared value that only the UI thread writes (`wakeStep`, `restStep`); every change of it sends the JS thread a message (activate all,
 * or deactivate all, the frame callbacks of the followers mounted), and the JS thread handles them in the order they were sent. So the last message always agrees with the
 * last value of `awake`: a stale "deactivate" is always followed by the "activate" that came after it. The JS entry points that start work (begin, retarget, settle, bring)
 * also activate their own frame callback at once, ahead of the UI thread's message (which has to wait for a JS thread that may be busy drawing the row just sent); such an
 * activation is always followed, on the UI thread, by the worklet it came with, and every one of those wakes (`wakeStep`): so an activation that a stale deactivate undoes
 * is made again by the message that wake sends.
 */
import type { AppWrites } from "./end-follow";

/** Whether the loop has anything to do: the spring is moving, or a write of the app's is still aging. */
export function followerHasWork(active: number, w: AppWrites): boolean {
  "worklet";
  return active === 1 || w.list.length > 0;
}

/** Work begins (UI thread): `tell` says the JS thread is to be asked to activate the frame callbacks. A loop already awake needs nothing. */
export function wakeStep(awake: number): { awake: number; tell: boolean } {
  "worklet";
  return awake === 1 ? { awake, tell: false } : { awake: 1, tell: true };
}

/** A frame has run (UI thread): with no work left the loop goes to sleep, and the JS thread is asked to deactivate the frame callbacks. */
export function restStep(awake: number, hasWork: boolean): { awake: number; tell: boolean } {
  "worklet";
  return hasWork || awake === 0 ? { awake, tell: false } : { awake: 0, tell: true };
}
