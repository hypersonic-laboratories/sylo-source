/**
 * Asking keyboard-controller to measure the focused field again (Transcript.tsx's reveal of a card's field), apart from the screen so the
 * waiting is tested without one. The controller's `update` sends a command to its provider's native view and resolves when the view says
 * it has measured; it can throw instead (its view gone, so the command goes to `null`: GlitchTip 13) or never answer. The reveal that waits
 * on it is handed to the JS thread by a keyboard worklet that drops what it returns, so nothing awaits it: a rejection there is an unhandled
 * one. This never rejects, and never waits longer than FOCUS_SYNC_MS; whoever reads the layout afterwards reads what it has.
 */

/** ms to wait for the controller's measure before going on with the layout it has. */
export const FOCUS_SYNC_MS = 400;

/** The controller's measure, waited for at most `ms`: true once it answered, false when it failed or didn't answer in time. */
export async function syncFocusedLayout(update: () => Promise<void>, ms: number = FOCUS_SYNC_MS): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<false>((done) => {
    timer = setTimeout(() => done(false), ms);
  });
  // a throw before the controller's promise exists is the same failure as its promise rejecting
  const measured = (async () => {
    await update();
    return true as const;
  })().catch(() => false as const);
  try {
    return await Promise.race([measured, timedOut]);
  } finally {
    clearTimeout(timer);
  }
}
