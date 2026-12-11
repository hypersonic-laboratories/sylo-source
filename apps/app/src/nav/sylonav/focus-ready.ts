// The web: focus a control the moment it can take it. A panel that fades in is drawn `visibility: hidden` for its first frames, and a hidden element ignores
// focus() without saying so: the call looks like it worked and leaves focus on <body>. So the answer is asked of the page, not assumed: `attempt` returns whether
// focus landed, and it is tried again each frame until it did (or `frames` have gone by: a control that never becomes visible is left alone).

/**
 * Calls `attempt` now and then on each frame until it returns true. Returns a cancel for the frames still waiting (the panel closed first).
 * `schedule` is the frame clock (requestAnimationFrame), taking a callback and returning how to cancel it.
 */
export function focusWhenReady(attempt: () => boolean, schedule: (cb: () => void) => () => void, frames = 90): () => void {
  let cancelled = false;
  let cancelFrame: (() => void) | null = null;
  let left = frames;
  const step = () => {
    cancelFrame = null;
    if (cancelled || attempt() || --left <= 0) return;
    cancelFrame = schedule(step);
  };
  step();
  return () => {
    cancelled = true;
    cancelFrame?.();
  };
}
