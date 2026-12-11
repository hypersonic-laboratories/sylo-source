/**
 * The tab draws its first frame (the title and the skeleton, a few components) and only then builds the graph, the period and the lists: those
 * are ~330 ms of React work at 4x CPU, which before this sat ahead of the first paint of a tab's first visit.
 *
 *   const painted = useAfterPaint();
 */
import { startTransition, useEffect, useState } from "react";

/** How long a frame may take to come before the work goes anyway (a hidden window pauses frames) (ms). */
const FALLBACK_MS = 120;

type Frames = {
  frame: (run: () => void) => () => void;
  timeout: (run: () => void, ms: number) => () => void;
};

const real: Frames = {
  frame: (run) => {
    const id = requestAnimationFrame(run);
    return () => cancelAnimationFrame(id);
  },
  timeout: (run, ms) => {
    const id = setTimeout(run, ms);
    return () => clearTimeout(id);
  },
};

/**
 * Runs `run` once the frame after this one has begun, so the first frame has been handed to the compositor, or after FALLBACK_MS where no frame
 * comes. Returns what stops it.
 */
export function afterPaint(run: () => void, via: Frames = real): () => void {
  let stop: () => void = () => {};
  let fired = false;
  const go = () => {
    if (fired) return;
    fired = true;
    stop();
    run();
  };
  const first = via.frame(() => {
    stop = via.frame(go);
  });
  const late = via.timeout(go, FALLBACK_MS);
  return () => {
    fired = true;
    first();
    stop();
    late();
  };
}

/** False for the tab's first frame, true from the one after; the switch is a transition, so React yields to input while it builds the rest. */
export function useAfterPaint(): boolean {
  const [painted, setPainted] = useState(false);
  useEffect(() => afterPaint(() => startTransition(() => setPainted(true))), []);
  return painted;
}
