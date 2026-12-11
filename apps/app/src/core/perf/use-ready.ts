import { useEffect } from "react";

import { markReady } from "./marks.ts";

/** The surface holds what it will show (not its bones): the speed suite's "ready" (core/perf/marks). */
export function useMarkReady(surface: string, has: boolean): void {
  useEffect(() => {
    markReady(surface, has);
  }, [surface, has]);
}
