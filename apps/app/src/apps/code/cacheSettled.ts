/**
 * Whether the app's cache has had its chance to give back what it kept (the open session, ./kept.ts): it has opened, or it has not within `GIVE_UP_MS` (a page with
 * no cache keeps nothing, and never opens one). A launch where a computer's list comes before the cache opens would otherwise show the newest session for a moment
 * and then the one that was open: the default is chosen only once this is true.
 */
import { useEffect, useState } from "react";

import { isCacheOpen, onCacheOpen } from "@/core/cache/cache";

export const GIVE_UP_MS = 1500;

export function useCacheSettled(): boolean {
  const [settled, setSettled] = useState(isCacheOpen);
  useEffect(() => {
    if (settled) return;
    const stop = onCacheOpen(() => setSettled(true));
    const timer = setTimeout(() => setSettled(true), GIVE_UP_MS);
    return () => {
      stop();
      clearTimeout(timer);
    };
  }, [settled]);
  return settled;
}
