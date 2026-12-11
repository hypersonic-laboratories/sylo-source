/**
 * Where the designed Things get what they show: one screen, two sources. A signed-in build reads your Sylo's background runs (./live.ts);
 * the sample-data build reads its samples (./sample.ts). The choice is made here, once, so no designed component asks which build it is
 * in. `MOCK` is never true in a shipped app (api/config.ts), so nothing sample is reachable there.
 */
import { MOCK } from "@/api";

import { useLiveThings } from "./live";
import { useWithReminders } from "./reminder-source";
import { useRuns } from "./run-link";
import { useSampleThings } from "./sample";
import type { ThingsSource } from "./shape";
import { useWithTodos } from "./todo-source";

/**
 * The sample-data build's source: its samples, or, while a dev state has stood a pretend session up (./dev-runs.ts, `?runs=`), that
 * session's runs through the signed-in build's own source, so a signed-in person's Things can be seen without signing in.
 */
function useSampleOrStandIn(): ThingsSource {
  const sample = useSampleThings();
  const standIn = useLiveThings();
  return useRuns((s) => s.linked) ? standIn : sample;
}

const useBaseSource: () => ThingsSource = MOCK ? useSampleOrStandIn : useLiveThings;

/**
 * The list, its words and what a person can do with each thing: the build's own, with the to-dos this device holds among them (./todo-source.ts)
 * and the reminders your Sylo keeps (./reminder-source.ts).
 */
export function useThingsSource(): ThingsSource {
  return useWithReminders(useWithTodos(useBaseSource()));
}
