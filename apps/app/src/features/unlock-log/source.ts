/**
 * Where the Unlock Log screen gets what it shows: one screen, two sources. A signed-in build reads the log's core (./live.ts); the
 * sample-data build reads its sample (./sample.ts). The choice is made here, once, so no designed component asks which build it is in.
 * `MOCK` is never true in a shipped app (api/config.ts), so nothing sample is reachable there.
 */
import { MOCK } from "@/api";

import { type UnlockLogSource, useLiveUnlockLog } from "./live";
import { useSampleUnlockLog } from "./sample";

/** The log as it was last read, and reading it again. */
export const useUnlockLogSource: () => UnlockLogSource = MOCK ? useSampleUnlockLog : useLiveUnlockLog;
