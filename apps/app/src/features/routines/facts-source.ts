/**
 * Where a routine's page gets its runs and its signature: one page, two sources. A signed-in build reads them from the Unlock Log this device checks
 * (./facts.ts); the sample-data build reads its samples (./sample.ts). The choice is made here, once, as ./source.ts does for the routines themselves.
 * `MOCK` is never true in a shipped app (api/config.ts), so nothing sample is reachable there.
 */
import { useMemo } from "react";

import { MOCK } from "@/api";
import { useLiveUnlockLog } from "../unlock-log/live";

import { factsOf, type RoutineFacts } from "./facts";
import { useSampleFacts } from "./sample";

function useLiveFacts(routine: string, ranNow?: number): RoutineFacts {
  const { log } = useLiveUnlockLog();
  return useMemo(() => factsOf(log.entries, routine, ranNow), [log.entries, routine, ranNow]);
}

/** What the routine's page says of its runs and its signature; `ranNow` is when your Sylo lists its last run now ended (capability `routine_ran_now`). */
export const useRoutineFacts: (routine: string, ranNow?: number) => RoutineFacts = MOCK ? useSampleFacts : useLiveFacts;
