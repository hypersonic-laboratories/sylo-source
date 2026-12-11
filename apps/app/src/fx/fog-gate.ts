/**
 * The frost's frame clock runs only while it has work (./Fog.native.tsx). This is its pure model, so the protocol between the two threads can be held by a test; it is
 * the same shape as the chat follower's (../features/chat/frame-gate.ts).
 *
 * The clock has work while a wiped patch is still clear or refogging (`patches`, or the clear path is still being published: `drawing`), or while the drift is allowed
 * (`drift`: the fog is in front, not lifted, and the ambient gate is open). With none of these it puts itself to sleep, and a touch (UI thread) or the drift turning on
 * (JS thread) wakes it. `awake` is the shared flag; each change of it by the UI thread sends the JS thread one message (activate or deactivate), and the JS thread handles
 * them in the order they were sent, so the last message always agrees with the last write of `awake`. The JS thread refuses a deactivate while the drift wants the clock.
 */

/** Whether the clock has anything to do. */
export function fogHasWork(patches: boolean, drawing: boolean, drift: boolean): boolean {
  "worklet";
  return patches || drawing || drift;
}

/** Work begins on the UI thread (a touch): `tell` says the JS thread is to activate the frame callback. A clock already awake needs nothing. */
export function fogWakeStep(awake: number): { awake: number; tell: boolean } {
  "worklet";
  return awake === 1 ? { awake, tell: false } : { awake: 1, tell: true };
}

/** A frame has run (UI thread): with no work left the clock goes to sleep, and the JS thread is asked to deactivate the frame callback. */
export function fogRestStep(awake: number, hasWork: boolean): { awake: number; tell: boolean } {
  "worklet";
  return hasWork || awake === 0 ? { awake, tell: false } : { awake: 0, tell: true };
}
