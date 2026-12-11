// From sylo3-rs app/src/features/thread/useStable.ts @ fe58b765
import { useCallback, useRef } from "react";

/** A function with a fixed identity that always calls the latest `fn`: lets a memoized child take a callback without re-rendering for it. */
export function useStable<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  const latest = useRef(fn);
  latest.current = fn;
  return useCallback((...args: A) => latest.current(...args), []);
}
